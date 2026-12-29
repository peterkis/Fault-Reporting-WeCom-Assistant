import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';
import {sha256Canonical} from './p2-007-domain-utils.mjs';
import {REPORTER_SEX_MIGRATION,reporterProfileVersion} from './ticket-reporter-sex.mjs';
import {inspectHistory,snapshotHistoryRequest,type PreviewBatch,type HistoricalValue} from './ticket-reporter-sex-preview.mjs';
import {requireHistorySchema} from './ticket-reporter-history-schema.mjs';

type Action='REGISTER'|'APPLY'|'ROLLBACK';
interface Authorization {
  readonly action:Action;
  readonly actorId:string;
  readonly approvalId:string;
  readonly batchId:string;
  readonly planDigest:string;
}
export interface HistoryStep extends Omit<Authorization,'batchId'> {
  readonly batch:PreviewBatch;
  readonly limit:number;
  /** Trusted maintenance permission, checked on this connection. Never call a provider while locked. */
  readonly authorize:(tx:PostgresTransaction,request:Authorization)=>Promise<boolean>;
}
interface Item {
  ticket_id:string;
  source_intake_id:string;
  evidence_digest:string;
}
interface BatchRecord {
  actor_id:string;
  approval_id:string;
  plan_digest:string;
  scope_digest:string;
  dictionary_revision:string;
  baseline:string;
  rollback_actor_id:string|null;
  rollback_approval_id:string|null;
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

async function register(tx:PostgresTransaction,batch:PreviewBatch,grant:Authorization) {
  const allowed=await batch.authorizedTickets(batch.ticketIds,tx);
  const selected=batch.ticketIds.filter(id=>allowed.has(id));
  const {eligible,summary}=await inspectHistory(tx,batch,selected);
  if(summary.planDigest!==grant.planDigest)throw Error('REPORTER_HISTORY_PREVIEW_STALE');
  await tx.query(`INSERT INTO reporter_history.batch
    (batch_id,actor_id,approval_id,baseline,scope_digest,plan_digest,dictionary_revision,total,eligible,created_epoch_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,platform.physical_epoch_ms())`,
    [batch.batchId,grant.actorId,grant.approvalId,summary.baseline,summary.scopeDigest,grant.planDigest,
      batch.dictionaryRevision,summary.total,eligible.size]);
  const items=[...eligible].map(([ticketId,e])=>({ticket:ticketId,intake:e.intakeId,digest:e.fingerprint}));
  await tx.query(`INSERT INTO reporter_history.item(batch_id,ticket_id,source_intake_id,evidence_digest)
    SELECT $1,ticket,intake,digest FROM jsonb_to_recordset($2::jsonb) AS r(ticket uuid,intake uuid,digest text)`,
    [batch.batchId,JSON.stringify(items)]);
  return selected;
}

// ADR-0062: discover first, then lock each parent class in primary-key order.
// A changed origin never extends the approved lock set or becomes a new target.
async function lockTargets(tx:PostgresTransaction,items:Item[],web:boolean){
  if(!items.length)return;
  const tickets=items.map(i=>i.ticket_id),intakes=items.map(i=>i.source_intake_id);
  await tx.query('SELECT id FROM intake.service_intake WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[intakes]);
  await tx.query('SELECT id FROM intake.contact_journey WHERE origin_intake_id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[intakes]);
  await tx.query('SELECT id FROM pilot_ticket.ticket WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[tickets]);
  if(web)await tx.query('SELECT intake_id FROM intake.web_request_binding WHERE intake_id=ANY($1::uuid[]) ORDER BY intake_id FOR NO KEY UPDATE',[intakes]);
  await tx.query('SELECT ticket_id FROM intake.ticket_reporter_profile WHERE ticket_id=ANY($1::uuid[]) ORDER BY ticket_id FOR NO KEY UPDATE',[tickets]);
}

async function fill(tx:PostgresTransaction,batchId:string,item:Item,evidence:HistoricalValue){
  // One conditional write and one audit transition, or neither. No event or outbox write.
  const changed=await tx.query(`WITH filled AS (
    UPDATE intake.ticket_reporter_profile p SET reporter_sex=$4,sex_source='HISTORICAL_EVIDENCE',
      sex_captured_epoch_ms=$5,updated_epoch_ms=GREATEST(p.updated_epoch_ms,platform.physical_epoch_ms())
    WHERE ticket_id=$1 AND source_intake_id=$2 AND reporter_identity_hash=$3
      AND reporter_sex IS NULL AND sex_source IS NULL AND sex_captured_epoch_ms IS NULL
      AND platform.physical_epoch_ms()<$6::bigint
    RETURNING p.ticket_id,p.updated_epoch_ms
  ) UPDATE reporter_history.item a SET outcome='APPLIED',processed_epoch_ms=platform.physical_epoch_ms(),
      write_transaction=pg_current_xact_id(),write_epoch_ms=filled.updated_epoch_ms
    FROM filled WHERE a.batch_id=$7 AND a.ticket_id=filled.ticket_id AND a.outcome='PENDING'`,
    [item.ticket_id,item.source_intake_id,evidence.identity,evidence.value,evidence.captured,evidence.expires,batchId]);
  return changed.rowCount===1;
}

async function revert(tx:PostgresTransaction,batchId:string,item:Item){
  // xmin detects even a same-millisecond correction followed by restoration of
  // the old value. A different row version, or an ambiguous XID age, is skipped.
  const changed=await tx.query(`UPDATE intake.ticket_reporter_profile p SET reporter_sex=NULL,sex_source=NULL,
    sex_captured_epoch_ms=NULL,updated_epoch_ms=GREATEST(p.updated_epoch_ms,platform.physical_epoch_ms())
    FROM reporter_history.item a JOIN pilot_ticket.ticket t ON t.id=a.ticket_id AND t.source_intake_id=a.source_intake_id
    WHERE a.batch_id=$1 AND a.ticket_id=$2 AND a.outcome='APPLIED' AND a.rollback_result IS NULL
      AND p.ticket_id=t.id AND p.source_intake_id=t.source_intake_id AND p.sex_source='HISTORICAL_EVIDENCE'
      AND p.updated_epoch_ms=a.write_epoch_ms AND p.xmin=a.write_transaction::xid
      AND pg_current_xact_id()::text::numeric-a.write_transaction::text::numeric BETWEEN 0 AND 2147483647`,
    [batchId,item.ticket_id]);
  const result=await tx.query(`UPDATE reporter_history.item SET rollback_result=$3,rollback_epoch_ms=platform.physical_epoch_ms()
    WHERE batch_id=$1 AND ticket_id=$2 AND outcome='APPLIED' AND rollback_result IS NULL`,
    [batchId,item.ticket_id,changed.rowCount===1?'REVERTED':'PRESERVED']);
  if(result.rowCount!==1)throw Error('REPORTER_HISTORY_AUDIT_CONFLICT');
}

async function processPage(tx:PostgresTransaction,batch:PreviewBatch,rollback:boolean,limit:number,check:()=>Promise<void>){
  const items=(await tx.query<Item>(`SELECT ticket_id::text,source_intake_id::text,evidence_digest
    FROM reporter_history.item WHERE batch_id=$1 AND ${rollback?"outcome='APPLIED' AND rollback_result IS NULL":"outcome='PENDING'"}
    ORDER BY ticket_id LIMIT $2`,[batch.batchId,limit])).rows;
  if(!items.length)return [];
  const ids=items.map(row=>row.ticket_id);
  const before=await batch.authorizedTickets(ids,tx);
  const approved=items.filter(row=>before.has(row.ticket_id));
  await lockTargets(tx,approved,Boolean(batch.application)&&!rollback);
  await check();
  const current=await batch.authorizedTickets(ids,tx);
  const allowed=approved.map(row=>row.ticket_id).filter(id=>current.has(id));
  if(rollback){
    if(allowed.length!==ids.length)throw Error('REPORTER_HISTORY_AUTHORITY_CHANGED');
    for(const row of items)await revert(tx,batch.batchId,row);
    return allowed;
  }
  const {eligible}=await inspectHistory(tx,batch,allowed);
  for(const item of items){
    const evidence=eligible.get(item.ticket_id);
    if(evidence&&evidence.intakeId===item.source_intake_id&&evidence.fingerprint===item.evidence_digest
      &&await fill(tx,batch.batchId,item,evidence))continue;
    const reason=allowed.includes(item.ticket_id)?'CONFLICT':'INELIGIBLE';
    const updated=await tx.query(`UPDATE reporter_history.item SET outcome=$3,processed_epoch_ms=platform.physical_epoch_ms()
      WHERE batch_id=$1 AND ticket_id=$2 AND outcome='PENDING'`,[batch.batchId,item.ticket_id,reason]);
    if(updated.rowCount!==1)throw Error('REPORTER_HISTORY_AUDIT_CONFLICT');
  }
  return allowed;
}

interface Progress {
  planned:number; pending:number; applied:number; conflicts:number; ineligible:number;
  reverted:number; preserved:number; remaining:number;
}
async function progress(tx:PostgresTransaction,id:string) {
  const row=(await tx.query<Progress>(`SELECT b.eligible AS planned,
      count(*) FILTER(WHERE i.outcome='PENDING')::int AS pending,
      count(*) FILTER(WHERE i.outcome='APPLIED')::int AS applied,
      count(*) FILTER(WHERE i.outcome='CONFLICT')::int AS conflicts,
      count(*) FILTER(WHERE i.outcome='INELIGIBLE')::int AS ineligible,
      count(*) FILTER(WHERE i.rollback_result='REVERTED')::int AS reverted,
      count(*) FILTER(WHERE i.rollback_result='PRESERVED')::int AS preserved,
      count(*) FILTER(WHERE CASE WHEN b.rollback_approval_id IS NULL THEN i.outcome='PENDING'
        ELSE i.outcome='APPLIED' AND i.rollback_result IS NULL END)::int AS remaining
    FROM reporter_history.batch b LEFT JOIN reporter_history.item i USING(batch_id)
    WHERE b.batch_id=$1 GROUP BY b.batch_id`,[id])).rows[0];
  if(!row||row.pending+row.applied+row.conflicts+row.ineligible!==row.planned)throw Error('REPORTER_HISTORY_AUDIT_CONFLICT');
  return {batchId:id,...row};
}

/** Each call commits at most one bounded page. Reuse the same batch after an
 * interruption. This is a maintenance-only entry point, never an HTTP action. */
export async function runReporterHistoryStep(pool:PostgresPool,request:HistoryStep){
  const batch=snapshotHistoryRequest(request.batch);
  const {action,actorId,approvalId,planDigest,authorize,limit}=request;
  const {batchId}=batch;
  if(!uuid.test(actorId)||!uuid.test(approvalId)||!['REGISTER','APPLY','ROLLBACK'].includes(action)
      ||!/^[0-9a-f]{64}$/u.test(planDigest)||!Number.isInteger(limit)||limit<1||limit>25||typeof authorize!=='function')
    throw Error('REPORTER_HISTORY_INPUT_INVALID');
  const grant=Object.freeze({action,actorId,approvalId,batchId,planDigest});
  return transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
    if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[batch.expectedDatabase])).rowCount
      ||await reporterProfileVersion(tx)!=='081')throw Error('REPORTER_HISTORY_BASELINE_REQUIRED');
    await requireHistorySchema(tx);
    const check=async()=>{if(await authorize(tx,grant)!==true)throw Error('REPORTER_HISTORY_DENIED');};
    await check();
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['reporter-history:'+batchId]);
    await check();
    const existing=(await tx.query<BatchRecord>('SELECT * FROM reporter_history.batch WHERE batch_id=$1',[batchId])).rows[0];
    let accessed:string[]=[];
    if(!existing){
      if(action!=='REGISTER')throw Error('REPORTER_HISTORY_NOT_REGISTERED');
      accessed=await register(tx,batch,grant);
    }else{
      if(existing.plan_digest!==planDigest||existing.scope_digest!==sha256Canonical([...batch.ticketIds].sort())
        ||existing.baseline!==REPORTER_SEX_MIGRATION||existing.dictionary_revision!==String(batch.dictionaryRevision))
        throw Error('REPORTER_HISTORY_SCOPE_CHANGED');
      if(action==='ROLLBACK'){
        if(approvalId===existing.approval_id||existing.rollback_approval_id&&
          (existing.rollback_approval_id!==approvalId||existing.rollback_actor_id!==actorId))throw Error('REPORTER_HISTORY_DENIED');
        if(!existing.rollback_approval_id)await tx.query(`UPDATE reporter_history.batch SET rollback_actor_id=$2,
          rollback_approval_id=$3,rollback_epoch_ms=platform.physical_epoch_ms() WHERE batch_id=$1`,[batchId,actorId,approvalId]);
      }else if(existing.rollback_approval_id||existing.actor_id!==actorId||existing.approval_id!==approvalId){
        throw Error('REPORTER_HISTORY_DENIED');
      }
      if(action!=='REGISTER')accessed=await processPage(tx,batch,action==='ROLLBACK',limit,check);
    }
    const result=await progress(tx,batchId);
    const stillAllowed=await batch.authorizedTickets(accessed,tx);
    if(accessed.some(id=>!stillAllowed.has(id)))throw Error('REPORTER_HISTORY_AUTHORITY_CHANGED');
    await check();
    return result;
  });
}
