import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {requireManualContact} from '../src/manual-reporter-contact-schema.mjs';
import {manualSupplementMigration as id,manualSupplementChecksum,requireManualSupplements} from '../src/manual-supplement-schema.mjs';
import {migrationConnection} from './migration-database.mjs';

const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const previous='84098cc3aa30dc57a0d51232728b85f29b92ca345bfca7445ef23bcd7cb35242';
// A supplement is a Web material submitted on a manual ticket. It is neither
// a Web request nor a new intake. Keep every existing Web FK and guard.
const ddl=`CREATE TABLE workbench_reporter.supplement_migration (
  migration_id text PRIMARY KEY,checksum_sha256 text NOT NULL,guard_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE workbench_reporter.manual_supplement (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  ticket_id uuid NOT NULL REFERENCES pilot_ticket.ticket(id) ON DELETE RESTRICT,
  intake_id uuid NOT NULL REFERENCES intake.service_intake(id) ON DELETE RESTRICT,
  journey_id uuid NOT NULL REFERENCES intake.contact_journey(id) ON DELETE RESTRICT,
  ticket_version integer NOT NULL CHECK(ticket_version>=1),
  owner_hash text NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
  source_corp_scope text NOT NULL,source_app_scope text NOT NULL,
  client_command_id uuid NOT NULL,command_hash text NOT NULL CHECK(command_hash ~ '^[a-f0-9]{64}$'),
  input_revision bigint NOT NULL CHECK(input_revision BETWEEN 2 AND 50),
  content text NOT NULL CHECK(char_length(content)<=2000),
  media_refs uuid[] NOT NULL CHECK(cardinality(media_refs)<=8 AND (length(btrim(content))>0 OR cardinality(media_refs)>0)),
  received_epoch_ms bigint NOT NULL,retention_until_epoch_ms bigint NOT NULL CHECK(retention_until_epoch_ms>received_epoch_ms),
  CONSTRAINT manual_supplement_command UNIQUE(owner_hash,client_command_id),
  UNIQUE(intake_id,input_revision),UNIQUE(id,ticket_id,ticket_version)
);
CREATE INDEX manual_supplement_ticket ON workbench_reporter.manual_supplement(ticket_id,input_revision);
CREATE INDEX manual_supplement_journey ON workbench_reporter.manual_supplement(journey_id);
CREATE INDEX manual_supplement_expiry ON workbench_reporter.manual_supplement(retention_until_epoch_ms,id);
ALTER TABLE intake.web_media_upload
  ADD COLUMN manual_ticket_id uuid,
  ADD COLUMN manual_ticket_version integer,
  ADD COLUMN manual_supplement_id uuid,
  ADD CONSTRAINT manual_media_ticket_fk FOREIGN KEY(manual_ticket_id) REFERENCES pilot_ticket.ticket(id) ON DELETE RESTRICT,
  ADD CONSTRAINT manual_media_submission_fk FOREIGN KEY(manual_supplement_id,manual_ticket_id,manual_ticket_version)
    REFERENCES workbench_reporter.manual_supplement(id,ticket_id,ticket_version) ON DELETE RESTRICT,
  ADD CONSTRAINT manual_media_target CHECK((manual_ticket_id IS NULL AND manual_ticket_version IS NULL AND manual_supplement_id IS NULL)
    OR (manual_ticket_id IS NOT NULL AND manual_ticket_version IS NOT NULL AND manual_ticket_version>=1
      AND intake_id IS NULL AND submission_id IS NULL AND request_ref IS NULL)),
  DROP CONSTRAINT web_media_binding_state,
  ADD CONSTRAINT web_media_binding_state CHECK(
    (state='BOUND' AND ((intake_id IS NOT NULL AND submission_id IS NOT NULL AND request_ref IS NOT NULL)
      OR manual_supplement_id IS NOT NULL))
    OR (state<>'BOUND' AND intake_id IS NULL AND submission_id IS NULL AND request_ref IS NULL AND manual_supplement_id IS NULL));
CREATE INDEX manual_media_ticket ON intake.web_media_upload(manual_ticket_id,manual_ticket_version) WHERE manual_ticket_id IS NOT NULL;
CREATE INDEX manual_media_submission ON intake.web_media_upload(manual_supplement_id) WHERE manual_supplement_id IS NOT NULL;`;

const guard=` IF TG_OP='UPDATE' AND (ROW(OLD.manual_ticket_id,OLD.manual_ticket_version)
      IS DISTINCT FROM ROW(NEW.manual_ticket_id,NEW.manual_ticket_version)
    OR OLD.state='BOUND' AND NEW.manual_supplement_id IS DISTINCT FROM OLD.manual_supplement_id)
 THEN RAISE EXCEPTION 'MANUAL_MEDIA_TARGET_IMMUTABLE'; END IF;
 IF NEW.manual_supplement_id IS NOT NULL AND (TG_OP='INSERT' OR OLD.state<>'BOUND' OR NEW.expires_epoch_ms IS DISTINCT FROM OLD.expires_epoch_ms) AND (
   TG_OP='INSERT' OR OLD.state NOT IN ('READY','BOUND') OR OLD.expires_epoch_ms<=platform.physical_epoch_ms() OR
   NOT EXISTS(SELECT FROM workbench_reporter.manual_supplement s JOIN intake.service_intake i ON i.id=s.intake_id
    JOIN intake.contact_journey j ON j.id=s.journey_id AND j.origin_intake_id=i.id AND j.linked_ticket_id=s.ticket_id
    JOIN pilot_ticket.ticket t ON t.id=s.ticket_id AND t.source_intake_id=i.id
    WHERE s.id=NEW.manual_supplement_id AND NEW.media_ref=ANY(s.media_refs)
      AND i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
      AND j.reporter_identity_hash=NEW.scope_hash AND s.owner_hash=NEW.scope_hash
      AND s.source_corp_scope=NEW.source_corp_scope AND s.source_app_scope=NEW.source_app_scope
      AND NEW.expires_epoch_ms<=LEAST(s.retention_until_epoch_ms,i.retention_until_epoch_ms,j.retention_until_epoch_ms)))
 THEN RAISE EXCEPTION 'MANUAL_MEDIA_BINDING_INVALID'; END IF;
 IF NEW.manual_supplement_id IS NULL AND NEW.state='BOUND' AND (TG_OP='INSERT'`;
async function source(){
  const original=await readFile(new URL('../../../database/migrations/065_yixiaoxiu_h5_web_media.sql',import.meta.url),'utf8');
  const fn=/CREATE FUNCTION intake\.guard_web_media_identity\(\)[\s\S]*?END \$\$;/u.exec(original)?.[0];
  const marker=" IF NEW.state='BOUND' AND (TG_OP='INSERT'";
  if(!fn||!fn.includes(marker)||sha(original)!==previous)throw Error('MANUAL_SUPPLEMENT_SOURCE_INVALID');
  const sql=ddl+'\n'+fn.replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION').replace(marker,()=>guard);
  if(sha(sql)!==manualSupplementChecksum)throw Error('MANUAL_SUPPLEMENT_SOURCE_INVALID');
  const priorBody=fn.split('$$')[1];
  if(!priorBody)throw Error('MANUAL_SUPPLEMENT_SOURCE_INVALID');
  return {sql,priorBody};
}

export async function migrateManualSupplement({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('MANUAL_SUPPLEMENT_INPUT_INVALID');
  const {sql,priorBody}=await source();
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)throw Error('MANUAL_SUPPLEMENT_WRONG_DATABASE');
      if(mode==='apply'){
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
        await tx.query('LOCK TABLE intake.web_media_upload IN ACCESS EXCLUSIVE MODE');
      }
      await requireManualContact(tx);
      if(!(await tx.query(`SELECT 1 FROM platform.schema_migration WHERE migration_id='065_yixiaoxiu_h5_web_media'
           AND checksum_sha256=$1`,[previous])).rowCount)throw Error('MANUAL_SUPPLEMENT_BASELINE_REQUIRED');
      if((await tx.query(`SELECT 1 WHERE to_regclass('workbench_reporter.manual_supplement') IS NOT NULL
        OR to_regclass('workbench_reporter.supplement_migration') IS NOT NULL`)).rowCount){
        await requireManualSupplements(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      const baseline=await tx.query(`SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
        WHERE t.tgrelid='intake.web_media_upload'::regclass AND t.tgname='web_media_identity_guard'
          AND t.tgenabled='O' AND p.oid='intake.guard_web_media_identity()'::regprocedure
          AND p.prosrc=$1 AND NOT p.prosecdef AND p.proconfig IS NULL AND t.tgtype=23
          AND EXISTS (SELECT FROM pg_constraint WHERE conrelid=t.tgrelid AND conname='web_media_binding_state'
            AND convalidated AND conenforced)`,[priorBody]);
      if(baseline.rowCount!==1)throw Error('MANUAL_SUPPLEMENT_SCHEMA_DRIFT');
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query(`INSERT INTO workbench_reporter.supplement_migration SELECT $1,$2,
         encode(sha256(convert_to(pg_get_functiondef('intake.guard_web_media_identity()'::regprocedure),'UTF8')),'hex'),
         platform.physical_epoch_ms()`,[id,manualSupplementChecksum]);
      await requireManualSupplements(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('MANUAL_SUPPLEMENT_INPUT_INVALID');
    console.log(JSON.stringify(await migrateManualSupplement({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^MANUAL_SUPPLEMENT_[A-Z_]+$/u.test(error.message)?error.message:'MANUAL_SUPPLEMENT_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
