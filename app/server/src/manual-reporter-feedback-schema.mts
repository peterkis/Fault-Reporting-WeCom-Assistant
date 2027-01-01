import {formalSchema} from './platform/formal-database.mjs';
import {createHash} from 'node:crypto';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';

export const feedbackMigration='pilot_ticket/090_manual_reporter_feedback';
export const originalFeedbackChecksum='e29123e818918913279e71957c98a9f0d2e5d30d8ceb66df894ac6eaf7ce8fcd';
export const manualFeedbackChecksum='78379db3dde5741068828678c925ff3d97564b9701d72cef089ea1208dff788a';
const predecessorActor='99d948d0651d3c36becad9ab459a8664bf8c6e9752364186b01be3af996eefeb';
const installedActor='19634ca0fedd8e78879429d795c0524ee73e7cfa6253ddc46853c162cb081c67';
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const baseline='10a285ff1b445b7c510634f6d3102aa5a353b2bd79f4fb724eb90abf278b7d15';
const installed='572080f0314601ea01faeb96e08beba65cf122d31e7b0eb8fe3458b8f1d0f85f';

// The two original constraints are the only objects replaced. Their catalog
// definitions and the migration's own receipt must agree in both directions.
async function verifiedActor(tx:PostgresTransaction){
  const row=await readCatalogRow<{digest:string;registered:boolean;owned:boolean;receipt:boolean}>(tx,
    `SELECT encode(sha256(convert_to(string_agg(pg_get_constraintdef(oid),E'\\n' ORDER BY conname COLLATE "C"),'UTF8')),'hex') AS digest,
        to_regclass('pilot_ticket.manual_feedback_migration') IS NOT NULL AS registered,
        EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('pilot_ticket.manual_feedback_migration')
          AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND NOT c.relhassubclass
          AND NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
          AND (SELECT array_agg(a.attname::text||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull::text ORDER BY a.attnum)
            FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=
            ARRAY['migration_id:text:true','checksum_sha256:text:true','catalog_sha256:text:true','applied_epoch_ms:bigint:true','original_actor_check:text:true']
          AND EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p'
            AND k.convalidated AND k.conenforced AND pg_get_constraintdef(k.oid)='PRIMARY KEY (migration_id)')) AS owned,
        EXISTS(SELECT 1 FROM platform.schema_migration WHERE migration_id='050_bot_reporter_feedback'
          AND checksum_sha256=$1) AS receipt
     FROM pg_constraint
     WHERE (conname='bot_feedback_actor_purpose' AND conrelid=to_regclass('pilot_ticket.ticket_command_receipt')
         OR conname='ticket_cycle_reopen_origin_check' AND conrelid=to_regclass('pilot_ticket.ticket_cycle_reopen'))
       AND contype='c' AND convalidated AND conenforced AND NOT condeferrable HAVING count(*)=2`,[originalFeedbackChecksum]);
  if(!row?.receipt)throw Error('MANUAL_FEEDBACK_BASELINE_REQUIRED');
  if(row.digest===baseline&&!row.registered)return null;
  if(row.digest!==installed||!row.owned)throw Error('MANUAL_FEEDBACK_SCHEMA_DRIFT');

  const receipt=await tx.query<{original_actor_check:string}>(`SELECT original_actor_check FROM pilot_ticket.manual_feedback_migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
      AND (SELECT count(*) FROM pilot_ticket.manual_feedback_migration)=1`,[feedbackMigration,manualFeedbackChecksum,installed]);
  const prior=receipt.rows[0]?.original_actor_check;
  if(receipt.rowCount!==1||typeof prior!=='string'||digest(prior)!==predecessorActor)throw Error('MANUAL_FEEDBACK_SCHEMA_DRIFT');
  return prior;
}

export async function manualFeedbackSchema(tx:PostgresTransaction){
  if(formalSchema(tx))return 'NOOP_ALREADY_APPLIED';

  return await verifiedActor(tx)===null?'PENDING':'NOOP_ALREADY_APPLIED';
}

// Project only the verified 090 guard back onto the original inventory.
// The downstream 047/050/061/071/076 whole-catalog checks stay unchanged.
export async function feedbackPredecessor(tx:PostgresTransaction,catalog:Record<string,unknown>){
  const constraints:unknown=catalog.constraints;
  if(!Array.isArray(constraints))return catalog;
  const guard:unknown=constraints.find((row:unknown)=>row&&typeof row==='object'&&'name' in row&&row.name==='bot_feedback_actor_purpose');
  if(!guard||typeof guard!=='object'||!('definition' in guard)||typeof guard.definition!=='string'||digest(guard.definition)!==installedActor)return catalog;
  try{
    const original=await verifiedActor(tx);
    if(!original)return null;
    return {...catalog,constraints:constraints.map((row:unknown)=>row===guard?{...guard,definition:original}:row)};
  }catch(error){
    if(error instanceof Error&&/^MANUAL_FEEDBACK_(?:BASELINE_REQUIRED|SCHEMA_DRIFT)$/u.test(error.message))return null;
    throw error;
  }
}

export const manualFeedbackCatalog=installed;
