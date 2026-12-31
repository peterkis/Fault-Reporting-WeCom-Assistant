import {formalSchema} from './platform/formal-database.mjs';
import {createHash,randomUUID} from 'node:crypto';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ReporterDirectoryResult} from '../../../contracts/p2_015_contracts.js';
import type {IntakeDirectoryPort} from './p2-015-rule-first-orchestrator.mjs';
import {reporterIdentityHash} from './p2-015-contact-journey.mjs';
import {hmacIdentity} from './p2-015-domain-contracts.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';
import {assertEpochMsString} from './platform/time-contract.mjs';
import {fillTicketReporterSex,reporterProfileVersion} from './ticket-reporter-sex.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';

export const botReporterMigration='083_bot_reporter_sex';
export const botReporterSql=`CREATE SCHEMA bot_reporter;
CREATE TABLE bot_reporter.migration (
  id text PRIMARY KEY,
  checksum text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE bot_reporter.pending (
  intake_id uuid PRIMARY KEY,
  app_scope text NOT NULL,
  origin_digest text NOT NULL,
  target_digest text,
  captured_sex text,
  captured_epoch_ms bigint,
  deadline_ms bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  due_ms bigint NOT NULL,
  lease_token uuid,
  CONSTRAINT bot_pending_attempts CHECK (attempts BETWEEN 1 AND 8),
  CONSTRAINT bot_pending_fields CHECK (
    (captured_sex IS NULL AND captured_epoch_ms IS NULL)
    OR (target_digest IS NOT NULL AND captured_sex IS NOT NULL AND captured_sex IN ('MALE','FEMALE')
      AND captured_epoch_ms IS NOT NULL AND captured_epoch_ms BETWEEN 0 AND deadline_ms))
);
CREATE INDEX pending_bot_due ON bot_reporter.pending(app_scope,due_ms,intake_id);
CREATE INDEX pending_bot_expiry ON bot_reporter.pending(deadline_ms);`;
export const botReporterChecksum='b703e4c3036bd266c5bd175f3267d0791fc137c64bd0ef8530d2bbca1de68f04';

export async function botReporterSexReady(tx:PostgresTransaction) {
  if(formalSchema(tx))return true;

  if(createHash('sha256').update(botReporterSql).digest('hex')!==botReporterChecksum||await reporterProfileVersion(tx)!=='081')return false;
  const shape=await readCatalogRow(tx,String.raw`SELECT c.oid FROM pg_class c
    WHERE c.oid=to_regclass('bot_reporter.pending') AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
      AND EXISTS(SELECT 1 FROM pg_class m WHERE m.oid=to_regclass('bot_reporter.migration')
        AND m.relkind='r' AND m.relpersistence='p' AND NOT m.relrowsecurity
        AND (SELECT string_agg(attname||':'||format_type(atttypid,atttypmod),',' ORDER BY attnum)
          FROM pg_attribute WHERE attrelid=m.oid AND attnum>0 AND NOT attisdropped AND attnotnull)='id:text,checksum:text,applied_epoch_ms:bigint'
        AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=m.oid AND contype='p' AND conkey='{1}' AND NOT condeferrable))
      AND (SELECT string_agg(attname||':'||format_type(atttypid,atttypmod)||CASE WHEN attnotnull THEN '!' ELSE '' END,',' ORDER BY attnum)
        FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)=
        'intake_id:uuid!,app_scope:text!,origin_digest:text!,target_digest:text,captured_sex:text,captured_epoch_ms:bigint,deadline_ms:bigint!,attempts:integer!,due_ms:bigint!,lease_token:uuid'
      AND NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=c.oid AND (NOT convalidated OR NOT conenforced OR condeferrable))
      AND (SELECT encode(sha256(convert_to(string_agg(conname||':'||pg_get_constraintdef(oid),E'\n' ORDER BY conname COLLATE "C"),'UTF8')),'hex')
        FROM pg_constraint WHERE conrelid=c.oid AND contype<>'n')='c275197e2aeb9959da95a7dbfb58ee8c1da2ba7bdc77fa2ff8b00efaea7dcf1f'
      AND (SELECT count(*) FROM pg_index WHERE indrelid=c.oid AND indisvalid AND indisready AND indislive
         AND pg_get_indexdef(indexrelid) IN ('CREATE INDEX pending_bot_due ON bot_reporter.pending USING btree (app_scope, due_ms, intake_id)',
           'CREATE INDEX pending_bot_expiry ON bot_reporter.pending USING btree (deadline_ms)'))=2`,[]);
  if(!shape)return false;
  const marker=await tx.query(`SELECT 1 FROM bot_reporter.migration
    WHERE id=$1 AND checksum=$2 AND applied_epoch_ms >=
      (SELECT applied_epoch_ms FROM workbench_reporter.schema_migration WHERE migration_id='workbench_reporter/081_ticket_reporter_sex')`,
  [botReporterMigration,botReporterChecksum]);
  return marker.rowCount===1;
}

interface Origin {
  intake_id:string; bot_id:string; sender:string; chat_type:string; chat_id:string|null;
  message_id:string; expiry:string; received:string;
}
interface Pending extends Origin {
  target_digest:string|null; origin_digest:string; captured_sex:'MALE'|'FEMALE'|null;
  captured_epoch_ms:string|null; ticket_id:string; reporter_identity_hash:string; attempts:number;
  journey_id:string; channel_identity_hash:string;
}
interface Capture {
  target:string|null;
  value:'MALE'|'FEMALE'|null;
  epoch:string|null;
}
interface BotLookup extends Capture {profile:ReporterDirectoryResult}
type Lookup=(input:Readonly<Record<string,unknown>>,expectedTarget:string|null)=>Promise<BotLookup>;
export interface BotIntakeDirectory extends IntakeDirectoryPort {
  botFields?:{botId:string;sinceEpochMs:string;run:(pool:PostgresPool,permitLookup:boolean)=>Promise<boolean>};
}

// Require the immutable primary inbox row, not the current conversation, handler
// or final speaker. The same predicate guards acquisition and the post-wait write.
const original=`JOIN channel.message_inbox m ON m.id=i.primary_message_id AND m.provider=i.source_provider
  AND m.bot_id=i.source_bot_id AND m.sender_user_id=i.reporter_wecom_userid
  AND m.chat_type=i.source_chat_type AND m.chat_id IS NOT DISTINCT FROM i.source_chat_id
  JOIN intake.service_intake_message r ON r.intake_id=i.id AND r.channel_message_id=m.id AND r.sequence_no=1 AND r.relation_type='PRIMARY'`;
const permitted=`i.source_provider='WECOM_AIBOT' AND i.source_bot_id=$1
  AND ((i.source_channel='WECOM_DIRECT' AND m.chat_type='single') OR
       (i.source_channel='WECOM_GROUP' AND m.chat_type='group' AND m.chat_id IS NOT NULL))
  AND m.received_epoch_ms >= $2::bigint AND m.received_epoch_ms<=platform.physical_epoch_ms()
  AND LEAST(i.retention_until_epoch_ms,m.retention_until_epoch_ms)>platform.physical_epoch_ms()`;
const originColumns=`i.id::text AS intake_id, m.id::text AS message_id,m.bot_id,m.sender_user_id AS sender,m.chat_type,m.chat_id,
   LEAST(i.retention_until_epoch_ms,m.retention_until_epoch_ms)::text AS expiry,m.received_epoch_ms::text AS received`;
const journey=`JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.origin_channel=i.source_channel
   JOIN intake.channel_leg l ON l.journey_id=j.id AND l.leg_ordinal=1 AND l.source_intake_id=i.id
    AND l.origin_channel_message_id=m.id AND l.reporter_identity_hash=j.reporter_identity_hash
    AND l.leg_type=CASE WHEN m.chat_type='group' THEN 'GROUP_ORIGIN' ELSE 'DIRECT_ORGANIC' END`;
const pending=`SELECT ${originColumns},j.id::text AS journey_id,j.reporter_identity_hash,l.channel_identity_hash,
    p.ticket_id::text,q.origin_digest,q.target_digest,
    q.captured_sex,q.captured_epoch_ms::text,q.attempts
  FROM bot_reporter.pending q JOIN intake.service_intake i ON i.id=q.intake_id
  ${original} ${journey}
  JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id AND t.id=j.linked_ticket_id
  JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id AND p.source_intake_id=i.id
   AND p.reporter_identity_hash=j.reporter_identity_hash AND p.source_provider=i.source_provider
   AND p.source_channel=i.source_channel AND p.source_bot_id=i.source_bot_id
  WHERE ${permitted} AND q.app_scope=$3 AND p.reporter_sex IS NULL
   AND LEAST(j.retention_until_epoch_ms,q.deadline_ms)>platform.physical_epoch_ms()`;

export function botReporterFields(options:{
  botId:string;identityHmacKey:string;corpId:string;agentId:string;sinceEpochMs:string;
  lookup:Lookup;ordinary:IntakeDirectoryPort;
}): BotIntakeDirectory {
  const {botId,identityHmacKey,corpId,agentId,lookup,ordinary}=options;
  const sinceEpochMs=assertEpochMsString(options.sinceEpochMs);
  const appScope=hmacIdentity(JSON.stringify([botId,corpId,agentId]),identityHmacKey);
  const sourceArgs=[botId,sinceEpochMs];
  const args=[...sourceArgs,appScope];
  const reporter=(o:Origin)=>reporterIdentityHash({provider:'WECOM_AIBOT',bot_id:o.bot_id,reporter_external_id:o.sender,hmac_key:identityHmacKey});
  const channel=(o:Origin)=>hmacIdentity(o.bot_id+'\0'+o.chat_type+'\0'+(o.chat_id??reporter(o)),identityHmacKey);
  const digest=(o:Origin)=>hmacIdentity(JSON.stringify([o.intake_id,o.message_id,o.received,channel(o),reporter(o)]),identityHmacKey);
  const valid=(row:Pending)=>row.origin_digest===digest(row)&&row.reporter_identity_hash===reporter(row)
    &&row.channel_identity_hash===channel(row);

  // Eligibility is recorded only when creating the first origin. No scan of
  // historical, manually entered or previously accepted tickets may add jobs.
  const prepareForIntake:NonNullable<IntakeDirectoryPort['prepareForIntake']>=async(pool,intakeId,input)=>{
    const unavailable={profile:{status:'DEFERRED' as const,snapshot:{}}};
    const readOrigin=async()=>(await pool.query<Origin>(`SELECT ${originColumns} FROM intake.service_intake i
      ${original} WHERE ${permitted} AND i.id=$3`,[botId,'0',intakeId])).rows[0];
    const origin=await readOrigin();
    if(!origin||reporter(origin)!==input.reporter_identity_hash)return unavailable;
    if(BigInt(origin.received)<BigInt(sinceEpochMs))return {profile:await ordinary.resolve(input)};
    const {profile,target,value,epoch}=await lookup(input,null);
    const current=await readOrigin();
    if(!current||digest(current)!==digest(origin))return unavailable;
    const captured=target&&value&&epoch&&BigInt(epoch)>=BigInt(origin.received)&&BigInt(epoch)<BigInt(current.expiry);
    return {profile,onFirstJourney:async tx=>{
      await tx.query(`INSERT INTO bot_reporter.pending (intake_id,app_scope,origin_digest,target_digest,
        captured_sex,captured_epoch_ms,deadline_ms,due_ms)
        SELECT i.id,$3,$4,$5,$6,$7,LEAST(i.retention_until_epoch_ms,m.retention_until_epoch_ms,j.retention_until_epoch_ms),
          platform.physical_epoch_ms()+CASE WHEN $6::text IS NULL THEN 60000 ELSE 0 END
        FROM intake.service_intake i ${original} ${journey}
        WHERE ${permitted} AND i.id=$8 AND m.id=$9 AND m.chat_id IS NOT DISTINCT FROM $10
          AND m.sender_user_id=$11 AND j.reporter_identity_hash=$12 AND l.channel_identity_hash=$13
          AND j.retention_until_epoch_ms>platform.physical_epoch_ms() AND ($7::bigint IS NULL OR $7::bigint<j.retention_until_epoch_ms)
        ON CONFLICT DO NOTHING`,[...args,digest(origin),target,captured?value:null,captured?epoch:null,origin.intake_id,origin.message_id,
        origin.chat_id,origin.sender,reporter(origin),channel(origin)]);
    }};
  };
  async function run(pool:PostgresPool,permitLookup:boolean) {
    await pool.query(`DELETE FROM bot_reporter.pending WHERE intake_id IN
      (SELECT intake_id FROM bot_reporter.pending WHERE app_scope=$1 AND deadline_ms<=platform.physical_epoch_ms() ORDER BY deadline_ms LIMIT 20)`,[appScope]);
    const token=randomUUID();
    const job=await transactionP2016(pool,async tx=>{
      const row=(await tx.query<Pending>(pending+` AND q.due_ms<=platform.physical_epoch_ms() AND q.attempts<8
        AND ($4::boolean OR q.captured_sex IS NOT NULL)
        ORDER BY q.due_ms,q.intake_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED`,[...args,permitLookup])).rows[0];
      if(!row)return null;
      const delay=[60_000,300_000,900_000,3_600_000,21_600_000,86_400_000,86_400_000][row.attempts-1];
      if(!delay)throw Error('BOT_REPORTER_ATTEMPT_INVALID');
      await tx.query(`UPDATE bot_reporter.pending SET attempts=attempts+1,lease_token=$2,
        due_ms=platform.physical_epoch_ms()+$3::bigint WHERE intake_id=$1`,[row.intake_id,token,delay]);
      return row;
    });
    if(!job||!valid(job))return false;
    let evidence:Capture={value:job.captured_sex,epoch:job.captured_epoch_ms,target:job.target_digest};
    if(!job.captured_sex){
      evidence=await lookup({source:'WECOM_DIRECTORY',source_provider:'WECOM_AIBOT',source_namespace:'WECOM_AIBOT',
        bot_id:botId,reporter_identity_hash:reporter(job),reporter_external_id:job.sender},job.target_digest);
    }
    if(!evidence.target||!evidence.value||!evidence.epoch||BigInt(evidence.epoch)<BigInt(job.received)
       ||BigInt(evidence.epoch)>=BigInt(job.expiry)||(job.target_digest&&job.target_digest!==evidence.target))return false;
    const {value,epoch}=evidence;
    return transactionP2016(pool,async tx=>{
      // Lock parents in ADR-0062 order. No lock or pool slot spans a provider wait.
      await tx.query('SELECT 1 FROM intake.service_intake WHERE id=$1 FOR SHARE',[job.intake_id]);
      await tx.query('SELECT 1 FROM intake.contact_journey WHERE id=$1 FOR SHARE',[job.journey_id]);
      await tx.query('SELECT 1 FROM pilot_ticket.ticket WHERE id=$1 FOR SHARE',[job.ticket_id]);
      await tx.query('SELECT 1 FROM channel.message_inbox WHERE id=$1 FOR SHARE',[job.message_id]);
      await tx.query('SELECT 1 FROM intake.channel_leg WHERE journey_id=$1 AND leg_ordinal=1 FOR SHARE',[job.journey_id]);
      await tx.query('SELECT 1 FROM intake.ticket_reporter_profile WHERE ticket_id=$1 FOR NO KEY UPDATE',[job.ticket_id]);
      await tx.query('SELECT 1 FROM bot_reporter.pending WHERE intake_id=$1 FOR UPDATE',[job.intake_id]);
      const locked=(await tx.query<Pending>(pending+` AND q.intake_id=$4 AND q.lease_token=$5
        AND q.due_ms>platform.physical_epoch_ms() AND j.id=$6 AND p.ticket_id=$7`,
        [...args,job.intake_id,token,job.journey_id,job.ticket_id])).rows[0];
      if(!locked||!valid(locked)||locked.origin_digest!==job.origin_digest||locked.target_digest!==job.target_digest
         ||locked.captured_sex!==job.captured_sex||locked.captured_epoch_ms!==job.captured_epoch_ms)return false;
      if(await fillTicketReporterSex(tx,{ticketId:job.ticket_id,intakeId:job.intake_id,identityHash:reporter(job),
        value,source:job.captured_sex?'REPORT_SNAPSHOT':'LATER_LOOKUP',capturedEpochMs:epoch},true)!=='FILLED')return false;
      const consumed=await tx.query(`DELETE FROM bot_reporter.pending q
        USING intake.service_intake i, intake.contact_journey j, channel.message_inbox m
        WHERE q.intake_id=$1 AND q.lease_token=$2 AND i.id=q.intake_id AND j.id=$3 AND m.id=i.primary_message_id
        AND LEAST(q.due_ms,q.deadline_ms,i.retention_until_epoch_ms,j.retention_until_epoch_ms,m.retention_until_epoch_ms)>platform.physical_epoch_ms()`,
        [job.intake_id,token,job.journey_id]);
      if(consumed.rowCount!==1)throw Error('BOT_REPORTER_EXPIRED_DURING_WRITE');
      return true;
    });
  }
  return {...ordinary,prepareForIntake,botFields:{botId,sinceEpochMs,run}};
}
