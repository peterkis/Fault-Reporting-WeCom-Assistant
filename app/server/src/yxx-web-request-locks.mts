import type {PostgresTransaction} from './platform/postgres-pool.mjs';

export const bindingScope='b.request_ref=$1 AND b.canonical_reporter_binding=$2 AND b.source_corp_scope=$3 AND b.source_app_scope=$4 AND b.revoked_at IS NULL';

type WebRowLock='SHARE'|'NO KEY UPDATE'|'UPDATE';

export async function lockWebRequest(tx:PostgresTransaction,owner:unknown[],mode:WebRowLock,parents:'source'|'journey'|'ticket'|'nonterminal-ticket'=mode==='SHARE'?'source':'journey',bindingMode:WebRowLock=mode){
  const target=(await tx.query<{id:string}>(`SELECT i.id FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id
      ${parents==='nonterminal-ticket'?'LEFT JOIN pilot_ticket.ticket t ON t.id=i.pilot_ticket_id':''}
      WHERE ${bindingScope} AND ${parents==='nonterminal-ticket'
        ?"b.retention_until>platform.local_now() AND i.retention_until>platform.local_now() AND (t.status IS NULL OR t.status NOT IN ('COMPLETED','DISMISSED'))"
        :'b.retention_until_epoch_ms>platform.physical_epoch_ms() AND i.retention_until_epoch_ms>platform.physical_epoch_ms()'} FOR ${mode} OF i`,owner)).rows[0];
  if(!target)return null;
  if(parents!=='source')await tx.query('SELECT id FROM intake.contact_journey WHERE origin_intake_id=$1::uuid ORDER BY id FOR NO KEY UPDATE',[target.id]);
  if(parents==='ticket'||parents==='nonterminal-ticket'){
    const ticket=(await tx.query<{id:string|null}>('SELECT pilot_ticket_id AS id FROM intake.service_intake WHERE id=$1::uuid',[target.id])).rows[0];
    if(ticket?.id)await tx.query(`SELECT id FROM pilot_ticket.ticket WHERE id=$1::uuid FOR ${mode}`,[ticket.id]);
  }
  const binding=await tx.query(`SELECT b.intake_id FROM intake.web_request_binding b WHERE ${bindingScope} AND b.intake_id=$5::uuid FOR ${bindingMode}`,[...owner,target.id]);
  return binding.rowCount===1?target.id:null;
}
