import type { PostgresTransaction } from './platform/postgres-pool.mjs';
import type { RealtimeEventRow } from '../../../contracts/conversation_realtime_contracts.js';

import { appendRealtimeEvent,canonicalRealtimeJson,computeRealtimeEventKey,normalizeRealtimeEventCommand,REALTIME_PUBLICATION_CLOCK_SQL,REALTIME_STREAM_NAME } from './p2-003-realtime-event-log.mjs';
import { failP2016 } from './p2-016-domain-contracts.mjs';
import { shanghaiLocalToEpochMs } from './platform/time-contract.mjs';

const sourceFields = ['publisher_name','publisher_version','source_type','source_id','event_variant','event_type',
  'aggregate_type','aggregate_id','aggregate_version','authorization_scope_type','authorization_scope_id','visibility_scope'] as const;

export function lockP2016Realtime(transaction: PostgresTransaction){
  return transaction.query("SELECT pg_advisory_xact_lock(hashtextextended('P2_003_REALTIME_STREAM:CONVERSATION_WORKBENCH',0))");
}

// P2-016 assembly seam: source facts retain their own time. The shared stream envelope uses publication time.
export async function appendP2016Realtime({transaction:tx,command:input}: { transaction: PostgresTransaction; command: unknown }) {
  const command=normalizeRealtimeEventCommand(input),key=computeRealtimeEventKey(command);
  await lockP2016Realtime(tx);
  const old=(await tx.query<Pick<RealtimeEventRow,'event_id'|'payload'|typeof sourceFields[number]>>(
    `SELECT event_id,${sourceFields.join(',')},payload FROM conversation.realtime_event WHERE event_key=$1`,[key])).rows[0];
  if(old){
    if(sourceFields.some(field=>old[field]!==command[field]) || canonicalRealtimeJson(old.payload)!==canonicalRealtimeJson(command.payload))
      failP2016('REALTIME_SOURCE_CONFLICT',409);
    return Object.freeze({event_id:String(old.event_id),status:'REPLAYED',inserted_count:0,replayed_count:1,conflict_count:0});
  }
  const stamp=((await tx.query<{ at: string }>(REALTIME_PUBLICATION_CLOCK_SQL,[REALTIME_STREAM_NAME])).rows[0] as { at: string }).at;
  // No extension of source retention: an expired advisory event is omitted, while the source binding still commits.
  if(BigInt(command.expires_epoch_ms)<=BigInt(shanghaiLocalToEpochMs(stamp)))return Object.freeze({status:'EXPIRED_SOURCE',inserted_count:0,replayed_count:0,conflict_count:0});
  return appendRealtimeEvent({transaction:tx,command:{...command,occurred_at:stamp}});
}
