import {createHash} from 'node:crypto';
import {readFileSync,lstatSync,readdirSync} from 'node:fs';
import {physicalDigest,requireEmptyDatabase} from './database-catalog.mjs';
import type {PostgresPool,PostgresTransaction} from './postgres-pool.mjs';

const manifestPin='5d0e5aaf5089c5139086e28a9051ae4d36de61013dd9843cf1c16ade8f80eac1';
const directory=new URL('../../../../database/formal/',import.meta.url);
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const hex=/^[0-9a-f]{64}$/u;
export type DatabaseStep=Readonly<{version:string;sha256:string;structure:string;sql:string}>;
export type DatabaseAction='status'|'init'|'migrate'|'verify';
type Version={ordinal:number;version:string;script_sha256:string;structure_sha256:string;time_ok:boolean};
// Certification belongs to a specific, already verified pool and a currently
// checked-out client. A schema drift failure cannot turn into legacy admission.
type Certification={expected:string;valid:boolean;refresh:()=>Promise<boolean>};
const certified=new WeakMap<object,Certification>();
export function formalSchema(db:object){
 const proof=certified.get(db);
 if(proof&&!proof.valid)throw Error('DB_CERTIFICATE_INVALID');
 return !!proof;
}
export async function currentFormalStructure(pool:object){
 const proof=certified.get(pool);if(!proof)return false;
 return proof.refresh();
}
function ensure(test:unknown,code:string):asserts test {if(!test)throw new Error('DB_'+code);}
function versionAt(index:number){return index===0?'B0001':'V'+String(index+1).padStart(4,'0');}
function asset(name:string){
 const path=new URL(name,directory);
 const stat=lstatSync(path);
 ensure(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<16*1024*1024,'BAD_ASSET');
 return readFileSync(path);
}

export function databaseRelease():readonly DatabaseStep[]{
 ensure(!lstatSync(directory).isSymbolicLink(),'BAD_ROOT');
 const raw=asset('manifest.json');
 ensure(sha(raw)===manifestPin,'MANIFEST_DRIFT');
 const manifest:unknown=JSON.parse(raw.toString('utf8'));
 ensure(manifest&&typeof manifest==='object'&&'format' in manifest&&manifest.format===1&&'postgres' in manifest
   &&manifest.postgres===18&&'versions' in manifest&&Array.isArray(manifest.versions),'MANIFEST_INVALID');
 const versions:unknown[]=manifest.versions;
 ensure(versions.length>0&&versions.length<10000,'VERSION_COUNT');
 const release=versions.map((row,i)=>{
  ensure(row&&typeof row==='object'&&'version' in row&&row.version===versionAt(i)
    &&'sha256' in row&&typeof row.sha256==='string'&&hex.test(row.sha256)
    &&'structure' in row&&typeof row.structure==='string'&&hex.test(row.structure),'INVALID_VERSION');
  const bytes=asset(row.version+'.sql');
  ensure(sha(bytes)===row.sha256,'SCRIPT_DRIFT');
  const sql=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  return Object.freeze({version:row.version,sha256:row.sha256,structure:row.structure,sql});
 });
 ensure(readdirSync(directory).sort().join('|')===['manifest.json',...release.map(r=>r.version+'.sql')].sort().join('|'),'UNDECLARED_SCRIPT');
 return Object.freeze(release);
}

export async function verifyDatabaseTarget(tx:PostgresTransaction,expected:string,write:boolean){
 ensure(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/u.test(expected)&&!['postgres','template0','template1'].includes(expected),'TARGET_REQUIRED');
 const row=(await tx.query<{db:string;owner:boolean;major:number;encoding:string;readonly:boolean;zone:string;jit:string}>(`SELECT
    current_database() AS db,datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS owner,
    current_setting('server_version_num')::integer/10000 AS major,current_setting('server_encoding') AS encoding,
    pg_is_in_recovery() OR current_setting('transaction_read_only')='on' AS readonly,
    current_setting('TimeZone') AS zone,current_setting('jit') AS jit
    FROM pg_database WHERE datname=current_database() AND NOT datistemplate`)).rows[0];
 ensure(row?.db===expected,'TARGET_MISMATCH');
 ensure(row.major===18&&row.encoding==='UTF8'&&row.zone==='Asia/Shanghai','PLATFORM_MISMATCH');
 ensure(!write||(row.owner&&!row.readonly),'MAINTAINER_REQUIRED');
 return {major:row.major,encoding:row.encoding,timezone:row.zone,jit:row.jit};
}

async function physical(tx:PostgresTransaction,step:DatabaseStep){
 const digest=await physicalDigest(tx);
 ensure(digest===step.structure,'OBJECT_DRIFT');
 await tx.query('SELECT platform.assert_time_contract()');
 const contract=await tx.query(`SELECT 1 FROM platform.time_contract WHERE contract_version='ARCH-005/v1'
   AND activated_at=platform.local_from_epoch_ms(activated_epoch_ms)
   AND local_date_pattern='YYYY-MM-DD' AND local_time_pattern='HH:mm' AND local_datetime_pattern='YYYY-MM-DD HH:mm:ss'
   AND epoch_ms_pattern='^(0|[1-9][0-9]*)$' AND precision='second' AND business_timezone='Asia/Shanghai'`);
 ensure(contract.rowCount===1,'TIME_CONTRACT');
 ensure((await tx.query("SELECT 1 FROM pilot_ticket.resolver_team WHERE team_id='PILOT_IT'")).rowCount===1,'DEFAULT_TEAM_MISSING');
}

async function audit(tx:PostgresTransaction,release:readonly DatabaseStep[]){
 const present=(await tx.query("SELECT 1 WHERE to_regclass('platform.release_version') IS NOT NULL")).rowCount===1;
 if(!present){await requireEmptyDatabase(tx);return 0;}
 const rows=(await tx.query<Version>(`SELECT ordinal,version,script_sha256,structure_sha256,
    applied_at=platform.local_from_epoch_ms(applied_epoch_ms) AND
    applied_epoch_ms>=coalesce(lag(applied_epoch_ms) OVER(ORDER BY ordinal),0) AS time_ok
    FROM platform.release_version ORDER BY ordinal LIMIT 10000`)).rows;
 ensure(rows.length>0,'PARTIAL_INSTALL');
 ensure(rows.length<=release.length,'VERSION_TOO_NEW');
 for(const [n,r] of rows.entries()){
  const step=release[n];
  ensure(step&&r.ordinal===n+1&&r.version===step.version,'VERSION_GAP');
  ensure(r.time_ok&&r.script_sha256===step.sha256&&r.structure_sha256===step.structure,'RECEIPT_DRIFT');
 }
 const last=release[rows.length-1];ensure(last,'VERSION_GAP');
 await physical(tx,last);
 return rows.length;
}

// Only the installer and isolated rehearsal call this transaction owner.
// Runtime admission below always loads the pinned release and never applies SQL.
export async function inspectOrApply(pool:PostgresPool,expected:string,action:DatabaseAction,
  release:readonly DatabaseStep[]=databaseRelease()){
 ensure(['status','init','migrate','verify'].includes(action),'ACTION_INVALID');
 ensure(release.length>0&&release.length<10000,'INVALID_RELEASE');
 for(const [idx,s] of release.entries()){
  ensure(s.version===versionAt(idx)&&s.sql.trim()&&sha(s.sql)===s.sha256&&hex.test(s.structure),'INVALID_RELEASE');
 }
 const write=action==='init'||action==='migrate';
 const tx=await pool.connect();let destroy=false;
 try{
  await tx.query(write?'BEGIN':'BEGIN READ ONLY');
  await tx.query("SET LOCAL search_path = pg_catalog; SET LOCAL quote_all_identifiers = off; SET LOCAL lock_timeout='15s'; SET LOCAL statement_timeout='90s'");
  const server=await verifyDatabaseTarget(tx,expected,write);
  await tx.query('SET LOCAL jit=off');
  await tx.query(write?"SELECT pg_advisory_xact_lock(1648117,1)":"SELECT pg_advisory_xact_lock_shared(1648117,1)");
  const count=await audit(tx,release);
  if(!count&&action!=='status'&&action!=='init')throw Error('DB_INITIALIZE_REQUIRED');
  if(count&&count<release.length&&action==='init')throw Error('DB_USE_MIGRATE');
  if(action==='verify'&&count!==release.length)throw Error('DB_UPGRADE_REQUIRED');
  const applied:string[]=[];
  if(write){
   for(let i=count;i<release.length;i++){
    const step=release[i];ensure(step,'VERSION_GAP');
    await tx.query(step.sql);
    await tx.query("SET LOCAL search_path=pg_catalog;SET LOCAL quote_all_identifiers=off");
    await physical(tx,step);
    await tx.query(`INSERT INTO platform.release_version
      (ordinal,version,script_sha256,structure_sha256,applied_epoch_ms,applied_at)
      SELECT $1,$2,$3,$4,ms,platform.local_from_epoch_ms(ms) FROM (SELECT platform.physical_epoch_ms() AS ms) t`,
      [i+1,step.version,step.sha256,step.structure]);
    applied.push(step.version);
   }
   if(applied.length)ensure(await audit(tx,release)===release.length,'PARTIAL_INSTALL');
  }
  const now=count+applied.length;
  await tx.query('COMMIT');
  return {state:!now?'EMPTY':now<release.length?'PENDING':'CURRENT',version:release[now-1]?.version??null,
    target:release.at(-1)?.version,applied,pending:release.slice(now).map(v=>v.version),server};
 }catch(error){
  try{await tx.query('ROLLBACK');}catch{destroy=true;}
  throw error;
 }finally{tx.release(destroy);}
}

export async function requireFormalDatabase(pool:PostgresPool,expected:string){
 const old=certified.get(pool);
 if(old){if(old.expected!==expected)throw Error('DB_TARGET_MISMATCH');if(!await old.refresh())throw Error('DB_CERTIFICATE_INVALID');return;}
 await inspectOrApply(pool,expected,'verify');
 const certificate:Certification={expected,valid:true,async refresh(){
  try{await inspectOrApply(pool,expected,'verify');return certificate.valid=true;}
  catch{certificate.valid=false;return false;}
 }};
 certified.set(pool,certificate);
 pool.on('acquire',client=>certified.set(client,certificate));
 pool.on('release',(_error,client)=>{certified.delete(client);});
}

export async function onCurrentDatabase(pool:PostgresPool,isolatedFixture:boolean){
 const db=new URL(process.env.PILOT_DATABASE_URL??'');
 const name=decodeURIComponent(db.pathname.slice(1));
 if(isolatedFixture&&['127.0.0.1','localhost','[::1]'].includes(db.hostname)&&/^p2_015_[a-z0-9_]+$/u.test(name)){
  const result=await pool.query("SELECT 1 WHERE to_regclass('platform.release_version') IS NOT NULL");
  if(!result.rowCount)return false;
 }
 await requireFormalDatabase(pool,name);
 return true;
}
