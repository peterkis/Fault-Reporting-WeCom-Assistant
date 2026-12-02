import type { PostgresTransaction, PostgresPool } from './platform/postgres-pool.mjs';
interface BindingIdentity { reporter_identity_hash: string; channel_identity_hash: string; source_provider: string; source_bot_id: string; source_chat_type: string; source_chat_id: string | null; reporter_wecom_userid: string }
interface BindingRow extends BindingIdentity { id: string; journey_id: string; source_intake_id: string; leg_ordinal: number; session_id: string; thread_id: string }
import { reporterIdentityHash } from './p2-015-contact-journey.mjs';
import { hmacIdentity } from './p2-015-domain-contracts.mjs';

export function matchesP2016ConversationBindingIdentity(row:BindingIdentity,identityHmacKey:string){
  const reporterHash=reporterIdentityHash({provider:row.source_provider,bot_id:row.source_bot_id,reporter_external_id:row.reporter_wecom_userid,hmac_key:identityHmacKey});
  const channelHash=hmacIdentity(row.source_bot_id+'\u0000'+row.source_chat_type+'\u0000'+(row.source_chat_id??reporterHash),identityHmacKey);
  return reporterHash===row.reporter_identity_hash&&channelHash===row.channel_identity_hash;
}

// Conversation projection and rule evaluation have independent owners. A late
// projection may fill a previously unavailable reference, never rebind a Leg.
export async function reconcileP2016ConversationBindings({pool,identityHmacKey,beforeTransaction,afterLegId=null}: { pool: PostgresPool; identityHmacKey: string; beforeTransaction?: (transaction: PostgresTransaction) => Promise<unknown>; afterLegId?: string | null }){
  const tx=await pool.connect();let filled=0;
  try{
    await tx.query('BEGIN');if(beforeTransaction)await beforeTransaction(tx);
    const candidates=(locked:boolean)=>`SELECT leg.id::text,leg.journey_id::text,leg.source_intake_id::text,leg.leg_ordinal,
      leg.reporter_identity_hash,leg.channel_identity_hash,i.source_provider,i.source_bot_id,i.source_chat_type,i.source_chat_id,i.reporter_wecom_userid,
      s.id::text AS session_id,t.id::text AS thread_id
      FROM intake.channel_leg leg JOIN intake.contact_journey journey ON journey.id=leg.journey_id AND journey.reporter_identity_hash=leg.reporter_identity_hash
      JOIN intake.service_intake i ON i.id=leg.source_intake_id AND i.primary_message_id=leg.origin_channel_message_id
      JOIN intake.service_intake origin ON origin.id=journey.origin_intake_id AND origin.source_provider=i.source_provider
        AND origin.source_bot_id=i.source_bot_id AND origin.reporter_wecom_userid=i.reporter_wecom_userid
      JOIN conversation.session s ON s.service_intake_id=i.id AND s.participant_key=i.reporter_wecom_userid
        AND s.creation_idempotency_key='P2-G1:CHANNEL_MESSAGE:'||i.primary_message_id::text
      JOIN conversation.thread t ON t.id=s.thread_id AND t.provider=i.source_provider AND t.channel_account_id=i.source_bot_id
        AND t.chat_type=i.source_chat_type AND t.external_thread_key=CASE WHEN i.source_chat_type='single' THEN i.reporter_wecom_userid ELSE i.source_chat_id END
      WHERE ${locked?'leg.id=ANY($2::uuid[]) AND journey.id=ANY($3::uuid[]) AND ':''}(leg.conversation_session_id IS NULL OR leg.conversation_thread_id IS NULL)
        AND ($1::uuid IS NULL OR leg.id>$1::uuid)
        AND (leg.conversation_session_id IS NULL OR leg.conversation_session_id=s.id)
        AND (leg.conversation_thread_id IS NULL OR leg.conversation_thread_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM conversation.session other WHERE other.service_intake_id=i.id AND other.id<>s.id)
      ORDER BY leg.id LIMIT 20`;
    const page=(await tx.query<BindingRow>(candidates(false),[afterLegId])).rows;
    const parents=await tx.query<{id:string}>('SELECT id FROM intake.contact_journey WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE SKIP LOCKED',[page.map(row=>row.journey_id)]);
    const rows=(await tx.query<BindingRow>(candidates(true)+' FOR NO KEY UPDATE OF leg SKIP LOCKED',[afterLegId,page.map(row=>row.id),parents.rows.map(row=>row.id)])).rows;
    for(const r of rows){
      if(!matchesP2016ConversationBindingIdentity(r,identityHmacKey))continue;
      await tx.query(`UPDATE intake.channel_leg SET conversation_session_id=COALESCE(conversation_session_id,$2::uuid),
        conversation_thread_id=COALESCE(conversation_thread_id,$3::uuid),row_version=row_version+1,updated_at=GREATEST(created_at,platform.local_now()) WHERE id=$1::uuid`,[r.id,r.session_id,r.thread_id]);
      await tx.query(`UPDATE intake.contact_journey SET
        origin_session_id=CASE WHEN origin_intake_id=$2::uuid AND origin_session_id IS NULL THEN $3::uuid ELSE origin_session_id END,
        current_session_id=CASE WHEN current_session_id IS NULL AND NOT EXISTS(SELECT 1 FROM intake.channel_leg newer WHERE newer.journey_id=$1::uuid AND newer.leg_ordinal>$4)
          THEN $3::uuid ELSE current_session_id END,row_version=row_version+1,updated_at=GREATEST(created_at,platform.local_now())
        WHERE id=$1::uuid AND ((origin_intake_id=$2::uuid AND origin_session_id IS NULL) OR
          (current_session_id IS NULL AND NOT EXISTS(SELECT 1 FROM intake.channel_leg newer WHERE newer.journey_id=$1::uuid AND newer.leg_ordinal>$4)))`,
      [r.journey_id,r.source_intake_id,r.session_id,r.leg_ordinal]);filled++;
    }
    await tx.query('COMMIT');return {filled,last_examined_id:page.at(-1)?.id??null,scan_exhausted:page.length<20};
  }catch(error){await tx.query('ROLLBACK').catch(()=>{});throw error;}
  finally{tx.release();}
}
