import {formalSchema} from './platform/formal-database.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {createHmac} from 'node:crypto';

/** A retained, same-account/person Leg proves a topic; a shared Ticket never does. */
export const SESSION_JOURNEY_JOIN_SQL=`
 LEFT JOIN LATERAL (SELECT count(DISTINCT l.journey_id)::integer AS count,min(l.journey_id::text) AS journey_id
   FROM intake.channel_leg l WHERE l.source_intake_id=i.id) jb ON TRUE
 LEFT JOIN intake.contact_journey j ON jb.count=1 AND j.id=jb.journey_id::uuid
   AND j.retention_until_epoch_ms>platform.physical_epoch_ms()
   AND EXISTS(SELECT 1 FROM intake.channel_leg l WHERE l.journey_id=j.id AND l.source_intake_id=i.id
     AND l.reporter_identity_hash=j.reporter_identity_hash
     AND (l.conversation_session_id=s.id OR (l.conversation_session_id IS NULL
       AND NOT EXISTS(SELECT 1 FROM conversation.session other WHERE other.service_intake_id=i.id AND other.id<>s.id)))
     AND (l.conversation_thread_id=s.thread_id OR l.conversation_thread_id IS NULL))
   AND EXISTS(SELECT 1 FROM intake.service_intake origin WHERE origin.id=j.origin_intake_id
     AND origin.source_provider=th.provider AND origin.source_bot_id=th.channel_account_id
     AND origin.reporter_wecom_userid=s.participant_key AND origin.retention_until_epoch_ms>platform.physical_epoch_ms())`;

export interface ContactIdentity {provider:string;channel_account_id:string;participant_key:string}
export function conversationReference(key:string,purpose:'contact'|'topic',identity:ContactIdentity,topic?:string):string{
  const tuple=[`WORKBENCH_CONVERSATION_${purpose.toUpperCase()}:v1`,identity.provider,identity.channel_account_id,identity.participant_key,...(topic===undefined?[]:[topic])];
  return `${purpose==='contact'?'cci':'ctp'}_v1_`+createHmac('sha256',key).update(JSON.stringify(tuple)).digest('hex');
}

// ADR-0070. A topic is shared across the provider/account/person tuple, never
// across the other participants in a group. No raw marker id leaves this query.
export const TEAM_SCOPE='WORKBENCH_TEAM_TAKEOVER';
// The validated topic is part of the command hash and retained in the private Outbox route.
export const TEAM_REPLY_ROUTE_PREFIX='TEAM_PERSON_';
export function teamTopicsSql(installed:boolean){
  return `chat_boundary AS (
    ${installed?`SELECT DISTINCT ON (th.provider,th.channel_account_id,s.participant_key)
        th.provider,th.channel_account_id,s.participant_key,
        'TOPIC_'||upper(left(encode(sha256(uuid_send(m.item_id)),'hex'),32)) AS topic_key,m.created_at
      FROM workbench_chat.topic_start m JOIN conversation.item it ON it.id=m.item_id AND it.session_id=m.session_id
      JOIN conversation.session s ON s.id=m.session_id JOIN conversation.thread th ON th.id=s.thread_id
      ORDER BY th.provider,th.channel_account_id,s.participant_key,date_trunc('second',it.occurred_at) DESC,s.id DESC,it.sequence_no DESC`
      :`SELECT NULL::text provider,NULL::text channel_account_id,NULL::text participant_key,NULL::text topic_key,NULL::timestamp created_at WHERE false`}
  ), chat_reception AS (
    SELECT DISTINCT ON (th.provider,th.channel_account_id,s.participant_key)
      th.provider,th.channel_account_id,s.participant_key,e.reason_code AS topic_key,e.actor_principal_id
    FROM conversation.control_event e JOIN conversation.session s ON s.id=e.session_id
    JOIN conversation.thread th ON th.id=s.thread_id
    LEFT JOIN chat_boundary b ON b.provider=th.provider AND b.channel_account_id=th.channel_account_id AND b.participant_key=s.participant_key
    WHERE e.idempotency_scope='${TEAM_SCOPE}' AND e.event_type IN ('ASSIGNMENT_ASSIGNED','HANDOFF_ACCEPTED')
      AND e.reason_code=COALESCE(b.topic_key,'FIRST')
    ORDER BY th.provider,th.channel_account_id,s.participant_key,e.occurred_at DESC,e.id DESC
  )`;
}

export function teamJoins(provider='th.provider',account='th.channel_account_id',participant='s.participant_key'){
  return `LEFT JOIN chat_boundary boundary ON boundary.provider=${provider} AND boundary.channel_account_id=${account} AND boundary.participant_key=${participant}
    LEFT JOIN chat_reception reception ON reception.provider=${provider} AND reception.channel_account_id=${account} AND reception.participant_key=${participant}`;
}
export async function hasTeamTopics(tx:PostgresTransaction){
  return formalSchema(tx)||(await tx.query("SELECT 1 WHERE to_regclass('workbench_chat.topic_start') IS NOT NULL")).rowCount===1;
}

// Called with the control lock and Session lock held. The current team and
// assignment are re-read after waiting. A receipt never grants session access.
export async function teamAccess(tx:PostgresTransaction,id:string,actor:string){
  return (await tx.query<{topic_key:string;taken:boolean;can_write:boolean}>(`WITH ${teamTopicsSql(await hasTeamTopics(tx))}
    SELECT COALESCE(boundary.topic_key,'FIRST') AS topic_key,
      EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role role WHERE role.principal_id=$2 AND
        (role.role='ADMIN' OR a.assigned_principal_id=$2 OR reception.actor_principal_id=$2 OR
          (role.role='HANDLER' AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_team_member tm WHERE tm.principal_id=$2 AND tm.team_id=tk.resolver_team_id)))) AS can_write,
      (reception.actor_principal_id IS NOT NULL) AS taken
    FROM conversation.session s JOIN conversation.thread th ON th.id=s.thread_id
    JOIN intake.service_intake i ON s.service_intake_id=i.id AND i.source_provider=th.provider
      AND i.source_bot_id=th.channel_account_id AND i.reporter_wecom_userid=s.participant_key
      AND i.retention_until_epoch_ms>platform.physical_epoch_ms()
    LEFT JOIN pilot_ticket.ticket tk ON tk.source_intake_id=i.id
    LEFT JOIN conversation.assignment a ON a.session_id=s.id
    ${teamJoins()}
    WHERE s.id=$1::uuid AND s.status<>'ENDED' AND EXISTS (
      SELECT 1 FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
      WHERE p.id=$2::uuid AND p.is_active AND (r.role IN ('ADMIN','DISPATCHER') OR
        (r.role='HANDLER' AND (a.assigned_principal_id=p.id OR EXISTS (
          SELECT 1 FROM pilot_ticket.pilot_team_member tm WHERE tm.principal_id=p.id AND tm.team_id=tk.resolver_team_id))))
    )`,[id,actor])).rows[0];
}
