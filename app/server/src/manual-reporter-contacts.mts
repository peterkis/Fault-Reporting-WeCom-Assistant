import {formalSchema} from './platform/formal-database.mjs';
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import {transactionP2016,failP2016} from './p2-016-domain-contracts.mjs';
import {createThirdPartyStaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import {reporterEmployeeResolver,employeeNamespace} from './workbench-reporter-phones.mjs';
import {normalizeReporterSex,type ReporterSexDictionary} from './reporter-directory-fields.mjs';
import {fillTicketReporterSex} from './ticket-reporter-sex.mjs';

export const reporterContactsMigration='reporter_private/091_contact_cache';
export const reporterContactsChecksum='20af2cfe098ab4a684154a0f844781404a7f6c4bed972b62f50862609c82e3d9';
export async function reporterContactsSignature(tx:PostgresTransaction){
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to(
    jsonb_agg(jsonb_build_array(c.relname,(
      SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        a.attcollation::regcollation::text,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    ),(
      SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
      FROM pg_constraint k WHERE k.conrelid=c.oid
    ),(
      SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid) COLLATE "C")
      FROM pg_index i WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready
    )) ORDER BY c.relname COLLATE "C")::text,'UTF8')),'hex') AS digest
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('reporter_private')
      AND c.relname IN ('migration','contact','gender','intake_hint') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid=c.oid AND (NOT k.convalidated OR NOT k.conenforced OR k.condeferrable))
    HAVING count(*)=4`,[]);
  if(!row?.digest)throw Error('REPORTER_PRIVATE_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireReporterContacts(tx:PostgresTransaction){
  if(formalSchema(tx))return;

  const signature=await reporterContactsSignature(tx);
  const valid=await tx.query(`SELECT 1 FROM reporter_private.migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
      AND (SELECT count(*) FROM reporter_private.migration)=1`,[reporterContactsMigration,reporterContactsChecksum,signature]);
  if(valid.rowCount!==1)throw Error('REPORTER_PRIVATE_SCHEMA_DRIFT');
}


type ContactRow={person:string;employee:string;version:string};
type Field='phone'|'sex'|'identity';
const mobile=/^(?:\+?86)?1[3-9]\d{9}$/u;
const clock='platform.physical_epoch_ms()';
export function dictionaryId(d:ReporterSexDictionary){
  return createHash('sha256').update(JSON.stringify([d.male,d.female])).digest('hex');
}
export function contactKey(file:string){
  const key=readFileSync(file);
  if(key.length!==32)throw Error('REPORTER_PRIVATE_KEY_INVALID');
  return key;
}
function binding(scope:string,row:ContactRow,field:Field){
  return Buffer.from(JSON.stringify(['contact/1',scope,row.version,row.person,row.employee,field]));
}
export function seal(key:Buffer,scope:string,row:ContactRow,field:Field,value:string){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(binding(scope,row,field));
  return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
export function open(key:Buffer,scope:string,row:ContactRow,field:Field,box:string){
  const bytes=Buffer.from(box,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  cipher.setAAD(binding(scope,row,field));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString('utf8');
}

// Phones do not participate in the public directory digest. Refresh even when
// only the number changed. No plaintext phone is bound to a SQL parameter.
export async function publishContacts(tx:PostgresTransaction,scope:string,version:string,
  people:readonly {provider_user_id:string;employee_id:string;account_status:string}[],phones:ReadonlyMap<string,string>,file:string,dictionary:ReporterSexDictionary){
  const key=contactKey(file);
  const entries=people.filter(m=>m.account_status!=='INACTIVE').map(m=>{
    const row={person:m.provider_user_id,employee:m.employee_id,version};
    const phone=phones.get(row.person);
    return {person:row.person,box:phone&&mobile.test(phone)?seal(key,scope,row,'phone',phone):null};
  });
  // Revoke by stable origin and person, independently of the phone snapshot.
  // Department moves, phone changes and unrelated roster edits preserve trusted values.
  await tx.query(`DELETE FROM reporter_private.gender g WHERE g.source_scope=$1
    AND (dictionary<>$2 OR NOT EXISTS(SELECT FROM directory.member_current m
      WHERE m.source_scope=g.source_scope AND m.provider_user_id=g.person AND m.employee_id=g.employee
        AND m.snapshot_version=$3 AND m.account_status<>'INACTIVE'))`,[scope,dictionaryId(dictionary),version]);
  await tx.query(`DELETE FROM reporter_private.contact WHERE source_scope=$1
    AND (snapshot_version<>$2 OR NOT (person=ANY($3::text[])))`,[scope,version,entries.map(e=>e.person)]);
  await tx.query(`INSERT INTO reporter_private.contact(source_scope,snapshot_version,person,phone_box)
    SELECT $1,$2,person,box FROM jsonb_to_recordset($3) AS m(person text,box text)
    ON CONFLICT(source_scope,person) DO UPDATE SET phone_box=excluded.phone_box`,
    [scope,version,JSON.stringify(entries)]);
}


type Owner=Pick<ContactRow,'person'|'employee'>;
type SexValue='MALE'|'FEMALE';
type GenderEntry=Owner&{box:string|null;state:string;due:boolean};
function decodeSex(key:Buffer,scope:string,revision:string,row:Owner,box:string):SexValue{
  // Gender AAD includes the approved dictionary, not the changing directory version.
  const v=open(key,scope,{...row,version:revision},'sex',box);
  if(v!=='MALE'&&v!=='FEMALE')failP2016('ACTION_FAILED',503);
  return v;
}
const eligible=`EXISTS(SELECT 1 FROM directory.member_current m
  JOIN directory.current_snapshot s USING(source_scope,snapshot_version)
  WHERE m.source_scope=g.source_scope AND m.provider_user_id=g.person AND m.employee_id=g.employee
    AND m.account_status IN ('ACTIVE','UNKNOWN')
    AND NOT EXISTS (SELECT FROM directory.member_current x WHERE x.source_scope=m.source_scope
      AND x.snapshot_version=m.snapshot_version AND x.provider_user_id<>m.provider_user_id
      AND lower(trim(x.employee_id))=lower(trim(m.employee_id))))`;

export async function candidateGenders(tx:PostgresTransaction,scope:string,version:string,people:string[],
  file:string,dictionary:ReporterSexDictionary){
  const result=new Map<string,SexValue>();
  if(!people.length)return result;
  const revision=dictionaryId(dictionary);
  const rows=await tx.query<Owner&{box:string}>(`SELECT g.person,g.employee,g.box
    FROM reporter_private.gender g JOIN directory.current_snapshot s USING(source_scope)
    WHERE g.source_scope=$1 AND s.snapshot_version=$2 AND g.dictionary=$3
      AND g.person=ANY($4::text[]) AND g.state='KNOWN' AND ${eligible}`,[scope,version,revision,people]);
  const key=contactKey(file);
  for(const r of rows.rows)result.set(r.person,decodeSex(key,scope,revision,r,r.box));
  return result;
}

export async function localContact(tx:PostgresTransaction,scope:string,row:ContactRow,file:string,
  dictionary:ReporterSexDictionary,fields:readonly string[],mode:'fill'|'poll'|'draft'){
  const phoneAllowed=fields.includes('PHONE'),sexAllowed=fields.includes('SEX')&&mode!=='draft';
  const revision=dictionaryId(dictionary),key=contactKey(file);
  const r=(await tx.query<{phone_box:string|null;sex_box:string|null;due:boolean}>(`
    SELECT CASE WHEN $4 THEN c.phone_box END phone_box,CASE WHEN $5 THEN g.box END sex_box,
      g.state IS NULL OR g.state='PENDING' OR COALESCE(g.retry_ms<=${clock},false) AS due
    FROM reporter_private.contact c JOIN directory.current_snapshot s USING(source_scope,snapshot_version)
    JOIN directory.member_current m ON m.source_scope=c.source_scope AND m.snapshot_version=c.snapshot_version
      AND m.provider_user_id=c.person AND m.employee_id=$6 AND m.account_status<>'INACTIVE'
    LEFT JOIN reporter_private.gender g ON g.source_scope=c.source_scope AND g.person=c.person
      AND g.employee=m.employee_id AND g.dictionary=$7
    WHERE c.source_scope=$1 AND c.snapshot_version=$2 AND c.person=$3`,
    [scope,row.version,row.person,phoneAllowed&&mode==='fill',sexAllowed,row.employee,revision])).rows[0];
  if(!r)return {phone:null,sex:null,pending:false,phone_allowed:false};
  const phone=r.phone_box?open(key,scope,row,'phone',r.phone_box):null;
  if(phone&&!mobile.test(phone))failP2016('ACTION_FAILED',503);
  const sex=r.sex_box?decodeSex(key,scope,revision,row,r.sex_box):null;
  if(mode==='fill'&&sexAllowed&&r.due){
    await tx.query(`INSERT INTO reporter_private.gender AS g(source_scope,person,employee,dictionary,state,requested_ms)
      VALUES($1,$2,$3,$4,'PENDING',${clock})
      ON CONFLICT(source_scope,person) DO UPDATE SET requested_ms=${clock}
      WHERE g.employee=$3 AND g.dictionary=$4 AND (g.state='PENDING' OR g.retry_ms<=${clock})
        AND (g.requested_ms IS NULL OR g.requested_ms<${clock}-60000)`,[scope,row.person,row.employee,revision]);
  }
  return {phone,sex,pending:sexAllowed&&r.due,phone_allowed:phoneAllowed};
}

export async function keepIntakeHint(tx:PostgresTransaction,scope:string,match:ContactRow,intake:string){
  await tx.query(`INSERT INTO reporter_private.intake_hint(intake_id,source_scope,person,employee,expires_ms)
    SELECT $4,source_scope,person,employee,${clock}+3600000
    FROM reporter_private.gender WHERE source_scope=$1 AND employee=$2 AND person=$3
      AND (requested_ms IS NOT NULL OR state='KNOWN')`,[scope,match.employee,match.person,intake]);
}

async function applyHints(pool:PostgresPool,scope:string,key:Buffer,revision:string){
  await transactionP2016(pool,async tx=>{
    const proof=formalSchema(tx)?'i.manual_reporter_verification':`to_jsonb(i)->'manual_reporter_verification'`;
    const hints=await tx.query<Owner&{intake:string;ticket:string;identity:string;box:string;observed:string;created:string}>(`
      SELECT h.intake_id::text intake,h.person,h.employee,g.box,g.observed_ms::text observed,
        p.ticket_id::text ticket,p.reporter_identity_hash identity,p.created_epoch_ms::text created
      FROM reporter_private.intake_hint h JOIN reporter_private.gender g USING(source_scope,person,employee)
      JOIN directory.current_snapshot s USING(source_scope)
      JOIN directory.member_current m ON m.source_scope=h.source_scope AND m.snapshot_version=s.snapshot_version AND m.provider_user_id=h.person
      JOIN intake.ticket_reporter_profile p ON p.source_intake_id=h.intake_id
      JOIN intake.service_intake i ON i.id=p.source_intake_id
      WHERE h.source_scope=$1 AND h.expires_ms>${clock} AND g.state='KNOWN' AND g.dictionary=$2
        AND i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
        AND (i.manual_report_snapshot->'reporter'->>'verification'='UNVERIFIED'
          OR (i.manual_report_snapshot->'reporter'->>'verification'='VERIFIED'
            AND ${proof}->'schema_version'='2'::jsonb
            AND ${proof}->'proof'->'scope'->>'scopeHash'=p.reporter_identity_hash
            AND ${proof}->>'directory_source_scope'=h.source_scope))
        AND i.manual_report_snapshot->'reporter'->>'name'=m.nickname AND ${eligible}
      LIMIT 12 FOR UPDATE OF h SKIP LOCKED`,[scope,revision]);
    for(const h of hints.rows){
      const value=decodeSex(key,scope,revision,h,h.box);
      await fillTicketReporterSex(tx,{ticketId:h.ticket,intakeId:h.intake,identityHash:h.identity,
        value,source:Number(h.observed)<=Number(h.created)?'REPORT_SNAPSHOT':'LATER_LOOKUP',capturedEpochMs:h.observed},true);
      await tx.query('DELETE FROM reporter_private.intake_hint WHERE intake_id=$1',[h.intake]);
    }
  });
}

type Member={provider_user_id:string;employee_id:string;nickname:string|null};
type Observation={kind:'detail';raw:string|null}|{kind:'failure'}|{kind:'conflict'};
export function sharedReporterFields(pool:PostgresPool,scope:string,file:string,dictionary:ReporterSexDictionary){
  const key=contactKey(file),revision=dictionaryId(dictionary);
  async function read(member:Member){
    const row=(await pool.query<GenderEntry&{phone_box:string|null;version:string}>(`SELECT g.person,g.employee,g.state,g.box,
        c.phone_box,c.snapshot_version version,g.state='PENDING' OR COALESCE(g.retry_ms<=${clock},false) AS due
      FROM reporter_private.gender g JOIN directory.current_snapshot s USING(source_scope)
      JOIN directory.member_current m USING(source_scope,snapshot_version)
      JOIN reporter_private.contact c ON c.source_scope=g.source_scope AND c.person=g.person AND c.snapshot_version=m.snapshot_version
      WHERE g.source_scope=$1 AND g.person=$2 AND g.employee=$3 AND g.dictionary=$4
        AND m.provider_user_id=g.person AND m.nickname=$5 AND ${eligible}`,
      [scope,member.provider_user_id,member.employee_id,revision,member.nickname])).rows[0];
    if(!row||row.due)return null;
    return {sex:row.box?decodeSex(key,scope,revision,row,row.box):null,
      phone:row.phone_box?open(key,scope,row,'phone',row.phone_box):null};
  }
  async function record(member:Member,obs:Observation,lease?:string){
    const person=member.provider_user_id,employee=member.employee_id;
    if(obs.kind==='conflict'){
      await pool.query('DELETE FROM reporter_private.gender WHERE source_scope=$1 AND person=$2 AND employee=$3 AND dictionary=$4',
        [scope,person,employee,revision]);
      return;
    }
    const sex=obs.kind==='detail'?normalizeReporterSex(obs.raw,dictionary):null;
    const state=sex?'KNOWN':obs.kind==='failure'?'ERROR':obs.raw?'UNKNOWN_CODE':'EMPTY';
    const box=sex?seal(key,scope,{person,employee,version:revision},'sex',sex):null;
    // Recheck stable source at write time. A late error must never replace a
    // verified observation, and a late worker cannot overwrite a correction.
    await pool.query(`INSERT INTO reporter_private.gender AS g
      (source_scope,person,employee,dictionary,state,box,observed_ms,retry_ms,attempts)
      SELECT $1,$2,$3,$4,$5,$6,${clock},CASE WHEN $5='EMPTY' THEN ${clock}+604800000
        WHEN $5='ERROR' THEN ${clock}+300000 END,CASE WHEN $5='ERROR' THEN 1 ELSE 0 END
      FROM directory.member_current m JOIN directory.current_snapshot s USING(source_scope,snapshot_version)
      WHERE m.source_scope=$1 AND m.provider_user_id=$2 AND m.employee_id=$3 AND m.nickname=$7
        AND m.account_status<>'INACTIVE'
        AND NOT EXISTS(SELECT FROM directory.member_current x WHERE x.source_scope=m.source_scope
          AND x.snapshot_version=m.snapshot_version AND x.provider_user_id<>m.provider_user_id
          AND lower(trim(x.employee_id))=lower(trim(m.employee_id)))
        AND ($8::bigint IS NULL OR EXISTS(SELECT FROM reporter_private.gender a WHERE a.source_scope=$1
          AND a.person=$2 AND a.lease_ms=$8 AND a.lease_ms>${clock}))
      ON CONFLICT(source_scope,person) DO UPDATE SET state=excluded.state,box=excluded.box,
        requested_ms=NULL,lease_ms=NULL,observed_ms=excluded.observed_ms,
        attempts=CASE WHEN $5='ERROR' THEN least(10,g.attempts+1) ELSE 0 END,
        retry_ms=CASE WHEN $5='ERROR' THEN ${clock}+300000::bigint*(1<<least(g.attempts,6)) ELSE excluded.retry_ms END
      WHERE g.employee=$3 AND g.dictionary=$4 AND (g.state<>'KNOWN' OR $5='KNOWN')
        AND ($8 IS NULL OR (g.lease_ms=$8 AND g.lease_ms>${clock}))`,
      [scope,person,employee,revision,state,box,member.nickname,lease??null]);
  }
  return {read,record};
}
export type SharedReporterFields=ReturnType<typeof sharedReporterFields>;

export function createContactWorker(pool:PostgresPool,scope:string,file:string,dictionary:ReporterSexDictionary,fetchImpl:typeof fetch){
  const key=contactKey(file),revision=dictionaryId(dictionary),stop=new AbortController();
  const shared=sharedReporterFields(pool,scope,file,dictionary);
  const adapter=createThirdPartyStaffDirectoryAdapter({keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY,
    uidResolver:reporterEmployeeResolver,reporterFields:{mobile:false,sex:true},fetchImpl,timeoutMs:5000});
  let task:Promise<void>|null=null,next=0,cleanup=0;
  async function runOnce(){
    if(performance.now()>=cleanup){
      cleanup=performance.now()+60_000;
      await pool.query(`DELETE FROM reporter_private.intake_hint WHERE source_scope=$1 AND expires_ms<=${clock}`,[scope]);
      await pool.query(`DELETE FROM reporter_private.gender g WHERE source_scope=$1 AND (dictionary<>$2 OR NOT ${eligible})`,[scope,revision]);
    }
    const row=(await pool.query<Owner&{name:string;lease:string}>(`WITH due AS (
      SELECT g.person,g.employee,m.nickname FROM reporter_private.gender g
      JOIN directory.current_snapshot s USING(source_scope)
      JOIN directory.member_current m ON m.source_scope=g.source_scope AND m.snapshot_version=s.snapshot_version AND m.provider_user_id=g.person
      WHERE g.source_scope=$1 AND g.dictionary=$2 AND g.requested_ms>${clock}-60000
        AND (g.lease_ms IS NULL OR g.lease_ms<${clock}) AND ${eligible}
      ORDER BY requested_ms LIMIT 1 FOR UPDATE OF g SKIP LOCKED)
      UPDATE reporter_private.gender g SET lease_ms=${clock}+20000 FROM due
        WHERE g.source_scope=$1 AND g.person=due.person AND g.employee=due.employee AND g.dictionary=$2
      RETURNING g.person,g.employee,due.nickname name,g.lease_ms::text lease`,[scope,revision])).rows[0];
    if(row){
      const member={provider_user_id:row.person,employee_id:row.employee,nickname:row.name};
      let obs:Observation={kind:'failure'};
      try{
        const result=await adapter.getPersonProfile({source_identity:{namespace:employeeNamespace,value:row.employee},
          expected_member:{...member,phone:null,provider_wecom_id:null},signal:stop.signal});
        if(result.status==='RESOLVED'&&result.profile.display_name===row.name)obs={kind:'detail',raw:result.profile.sex};
        else if(result.status==='AMBIGUOUS')obs={kind:'conflict'};
      }catch{if(stop.signal.aborted)return;}
      await shared.record(member,obs,row.lease);
    }
    await applyHints(pool,scope,key,revision);
  }
  return {runOnce,tick(){
    if(task||stop.signal.aborted||performance.now()<next)return;
    next=performance.now()+1000;
    task=runOnce().catch(()=>console.warn('REPORTER_PRIVATE_REFRESH_FAILED')).finally(()=>{task=null;});
  },async close(){stop.abort();await task;adapter.close();}};
}
