import {backupInventoryDigest} from './backup-snapshot.mjs';
import {encryptBackupStream,decryptBackupStream} from '../src/p1-011-encrypted-backup.mjs';
import {requireEmptyDatabase} from '../src/platform/database-catalog.mjs';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {mkdir,open,writeFile,lstat,realpath,readFile,copyFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {createPostgresPool,type PostgresPool} from '../src/platform/postgres-pool.mjs';
import {databaseRelease,inspectOrApply,verifyDatabaseTarget} from '../src/platform/formal-database.mjs';
import {createYxxH5MediaPrivateStore} from '../src/yxx-h5-media-store.mjs';
import type {H5MediaObject} from '../../../contracts/yxx_h5_media_contracts.js';
import {migrationConnection} from './migration-database.mjs';

async function fingerprint(file:string){
 const hash=createHash('sha256');
 for await(const part of createReadStream(file))hash.update(part);
 return hash.digest('hex');
}

function backupKey(){
 const keyText=process.env.PILOT_BACKUP_ENCRYPTION_KEY??'',id=process.env.PILOT_BACKUP_ENCRYPTION_KEY_ID??'';
 const key=Buffer.from(keyText,'base64');
 if(!/^[A-Za-z0-9_.:-]{1,128}$/u.test(id)||key.length!==32||key.toString('base64')!==keyText)throw Error('DB_BACKUP_KEY_REQUIRED');
 return {key,id};
}

function backupSignature(key:Buffer,body:string){
 return createHmac('sha256',key).update('yxx-backup/1\n').update(body).digest('hex');
}

async function transfer(db:URL,folder:string,key:Buffer,snapshot?:string){
 if(snapshot!==undefined&&!/^[0-9A-F-]+$/iu.test(snapshot))throw Error('DB_SNAPSHOT');
 const artifactPath=path.join(folder,'database.enc');
 const env:NodeJS.ProcessEnv={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LANG:'C',
  PGHOST:db.hostname.replace(/^\[|\]$/gu,''),PGPORT:db.port||'5432',PGUSER:decodeURIComponent(db.username),
  PGPASSWORD:decodeURIComponent(db.password),PGDATABASE:decodeURIComponent(db.pathname.slice(1)),
  PGSSLMODE:db.searchParams.get('sslmode')??'prefer'};
 const bin=process.env.PILOT_PG_BIN;
 if(bin&&!path.isAbsolute(bin))throw Error('DB_TOOLS_PATH');
 const tool=snapshot?'pg_dump':'pg_restore',exe=bin?path.join(bin,tool+(process.platform==='win32'?'.exe':'')):tool;
 const args=['--format=custom','--no-password','--no-owner',...(snapshot?['--snapshot='+snapshot]:
   ['--single-transaction','--exit-on-error','--dbname',env.PGDATABASE??''])];
 const child=spawn(exe,args,{env,stdio:['pipe','pipe','ignore'],windowsHide:true});
 const exit=new Promise<void>((resolve,reject)=>{
  child.once('error',()=>reject(Error('DB_BACKUP_TOOL')));
  child.once('close',status=>status===0?resolve():reject(Error('DB_BACKUP_FAILED')));
 });
 const stream=snapshot?encryptBackupStream({input:child.stdout,artifactPath,encryptionKey:key,iv:randomBytes(12)}):
   decryptBackupStream({output:child.stdin,artifactPath,encryptionKey:key});
 if(snapshot)child.stdin.end();else child.stdout.resume();
 try{await Promise.all([exit,stream]);}
 catch{
  child.stdin.destroy();child.stdout.destroy();if(child.exitCode===null)child.kill();
  await Promise.allSettled([exit,stream]);throw Error('DB_TRANSFER_FAILED');
 }
 return fingerprint(artifactPath);
}

// Expiry schedules cleanup. Only the purge marker confirms that the files were removed.
export function backupMediaInventory(db:Pick<PostgresPool,'query'>){
 return db.query<H5MediaObject>(`SELECT media_ref::text,kind,v.variant,v.mime_type,v.size::int AS byte_size,v.sha256 FROM intake.web_media_upload
   CROSS JOIN LATERAL (VALUES
    ('ORIGINAL',mime_type,byte_size,sha256),
    ('PLAYABLE',playback_mime_type,playback_byte_size,CASE WHEN kind='VOICE' AND playback_status='READY' THEN playback_sha256 END),
    ('THUMBNAIL',thumbnail_mime_type,thumbnail_byte_size,CASE WHEN thumbnail_status='READY' THEN thumbnail_sha256 END)
   ) v(variant,mime_type,size,sha256)
   WHERE state IN ('BOUND','READY') AND purged_epoch_ms IS NULL AND v.sha256 IS NOT NULL ORDER BY media_ref,v.variant`);
}

async function backup(pool:PostgresPool,db:URL,expected:string,folder:string){
 if(!path.isAbsolute(folder)||path.resolve(folder)===path.parse(folder).root)throw Error('DB_BACKUP_DIRECTORY');
 const root=process.env.YIXIAOXIU_H5_PRIVATE_ROOT,key=process.env.YIXIAOXIU_H5_MEDIA_KEY_HEX;
 const tx=await pool.connect();let broken=false;
 try{
  // Hold the shared migration lock across the verified snapshot and the dump.
  await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await tx.query("SET LOCAL lock_timeout='15s'; SET LOCAL idle_in_transaction_session_timeout='10min'");
  const lock=await tx.query<{ok:boolean}>('SELECT pg_try_advisory_xact_lock_shared(1648117,1) AS ok');
  if(!lock.rows[0]?.ok)throw Error('DB_MIGRATION_BUSY');
  const status=await inspectOrApply(pool,expected,'verify');
  const snapshot=(await tx.query<{token:string}>('SELECT pg_export_snapshot() AS token')).rows[0]?.token;
  if(!snapshot)throw Error('DB_SNAPSHOT');
  const rows=await backupMediaInventory(tx);
  if(rows.rows.length&&(!root||!path.isAbsolute(root)||!key||!/^([0-9a-f]{2}){32}$/iu.test(key)))throw Error('DB_MEDIA_REQUIRED');
  const parent=path.dirname(path.resolve(folder));
  if(await realpath(parent)!==parent)throw Error('DB_BACKUP_DIRECTORY');
  if(root&&!path.relative(path.resolve(root),path.resolve(folder)).startsWith('..'+path.sep)
    &&!path.isAbsolute(path.relative(path.resolve(root),path.resolve(folder))))throw Error('DB_BACKUP_DIRECTORY');
  const identity=backupKey();
  await mkdir(folder,{mode:0o700});
  const archive=await transfer(db,folder,identity.key,snapshot);
  const inventory=await backupInventoryDigest(tx);
  const media:{file:string;sha256:string}[]=[];
  if(rows.rows.length&&root&&key){
   const mediaDir=path.join(folder,'media');
   await mkdir(mediaDir,{mode:0o700});
   const bytes=Buffer.from(key,'hex'),store=createYxxH5MediaPrivateStore({root:mediaDir,key:bytes});bytes.fill(0);
   try{
    for(const asset of rows.rows){
     // Only copy the registered ciphertext, never adjacent files, originals in memory or key material.
     const name=asset.media_ref+'.'+asset.variant.toLowerCase()+'.asset';
     if(!/^[a-f0-9-]{36}\.(original|thumbnail|playable)\.asset$/u.test(name))throw Error('DB_MEDIA_INVALID');
     const source=path.join(root,name),to=path.join(mediaDir,name);
     const stat=await lstat(source);
     if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1||await realpath(source)!==source||stat.size!==asset.byte_size+28)throw Error('DB_MEDIA_INVALID');
     const file=await open(source,'r');
     try{
      const after=await file.stat();
      if(stat.dev!==after.dev||stat.ino!==after.ino||after.nlink!==1||stat.size!==after.size)throw Error('DB_MEDIA_CHANGED');
      await writeFile(to,await file.readFile(),{flag:'wx',mode:0o600});
     }finally{await file.close();}
     const plain=await store.read(asset,new AbortController().signal);plain.fill(0);
     media.push({file:name,sha256:await fingerprint(to)});
    }
   }finally{await store.close();}
  }
  await tx.query('COMMIT');
  const descriptor={version:status.version,keyId:identity.id,archive,inventory,media};
  const tag=backupSignature(identity.key,JSON.stringify(descriptor));identity.key.fill(0);
  await writeFile(path.join(folder,'backup.json'),JSON.stringify({descriptor,tag},null,2)+'\n',{flag:'wx',mode:0o600});
  return {state:'BACKED_UP',version:status.version,media:media.length,archive,objects:inventory.objects};
 }catch(error){
  try{await tx.query('ROLLBACK');}catch{broken=true;}throw error;
 }finally{tx.release(broken);}
}

async function rehearseRestore(pool:PostgresPool,db:URL,expected:string,folder:string){
 if(!['127.0.0.1','localhost','[::1]'].includes(db.hostname)||!/^p2_015_b0001_[a-z0-9_]+$/u.test(expected))
  throw Error('DB_RESTORE_LOCAL_ONLY');
 const trusted=async (name:string)=>{
  const item=path.join(folder,name),s=await lstat(item);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||await realpath(item)!==item)throw Error('DB_BACKUP_FILE');
  return item;
 };
 const {key,id}=backupKey();
 const meta:unknown=JSON.parse(await readFile(await trusted('backup.json'),'utf8'));
 if(!meta||typeof meta!=='object'||!('descriptor' in meta)||!('tag' in meta)
   ||backupSignature(key,JSON.stringify(meta.descriptor))!==meta.tag)throw Error('DB_BACKUP_AUTH');
 const info=meta.descriptor;
 if(!info||typeof info!=='object'||!('keyId' in info)||info.keyId!==id||!('inventory' in info)||
   !('archive' in info)||!('media' in info)||!Array.isArray(info.media)||
   await fingerprint(await trusted('database.enc'))!==info.archive)throw Error('DB_BACKUP_DRIFT');
 const destination=process.env.YIXIAOXIU_H5_PRIVATE_ROOT;
 const mediaKey=process.env.YIXIAOXIU_H5_MEDIA_KEY_HEX;
 if(info.media.length&&(!destination||!path.isAbsolute(destination)||!mediaKey||!/^[a-f0-9]{64}$/iu.test(mediaKey)))throw Error('DB_MEDIA_REQUIRED');
 const tx=await pool.connect();let failed=true;
 try{
  await tx.query('BEGIN');
  await tx.query("SET LOCAL search_path=pg_catalog;SET LOCAL lock_timeout='15s';SET LOCAL idle_in_transaction_session_timeout='10min'");
  await verifyDatabaseTarget(tx,expected,true);
  await tx.query('SELECT pg_advisory_xact_lock(1648117,1)');
  await requireEmptyDatabase(tx);
  if(info.media.length&&destination){
   if(await realpath(path.dirname(destination))!==path.dirname(destination))throw Error('DB_BACKUP_DIRECTORY');
   await mkdir(destination,{mode:0o700});
   for(const file of info.media){
    if(typeof file.file!=='string'||!/^[a-f0-9-]{36}\.(original|thumbnail|playable)\.asset$/u.test(file.file))throw Error('DB_MEDIA_INVALID');
    const source=await trusted(path.join('media',file.file)),target=path.join(destination,file.file);
    await copyFile(source,target,constants.COPYFILE_EXCL);
    if(await fingerprint(target)!==file.sha256)throw Error('DB_MEDIA_INVALID');
   }
  }
  if(await transfer(db,folder,key)!==info.archive)throw Error('DB_BACKUP_DRIFT');
  if(JSON.stringify(await backupInventoryDigest(tx))!==JSON.stringify(info.inventory))throw Error('DB_RECOVERY_MISMATCH');
  await tx.query('COMMIT');failed=false;
 }finally{key.fill(0);tx.release(failed);}
 const status=await inspectOrApply(pool,expected,'status');
 if(status.state==='EMPTY')throw Error('DB_RECOVERY_MISMATCH');
 if(destination&&mediaKey&&info.media.length){
  const bytes=Buffer.from(mediaKey,'hex'),store=createYxxH5MediaPrivateStore({root:destination,key:bytes});bytes.fill(0);
  try{
   const assets=await backupMediaInventory(pool);
   if(assets.rowCount!==info.media.length)throw Error('DB_MEDIA_INVALID');
   for(const asset of assets.rows){const plain=await store.read(asset,new AbortController().signal);plain.fill(0);}
  }finally{await store.close();}
 }
 return {state:'RESTORE_VERIFIED',version:status.version,media:info.media.length,inventory:info.inventory};
}

export async function main(argv:string[]){
 const [action,flag,destination,...rest]=argv;
 if(action!=='status'&&action!=='init'&&action!=='migrate'&&action!=='verify'&&action!=='backup'&&action!=='restore-check')throw Error('DB_ARGUMENTS');
 if(action==='backup'||action==='restore-check'?flag!==(action==='backup'?'--out':'--from')||!destination||!path.isAbsolute(destination)||rest.length>0:argv.length!==1)throw Error('DB_ARGUMENTS');
 const raw=process.env.PILOT_DATABASE_URL,expected=process.env.WORKBENCH_EXPECTED_DATABASE;
 if(!raw||!expected)throw Error('DB_TARGET_REQUIRED');
 const db=new URL(raw);
 if(!['postgres:','postgresql:'].includes(db.protocol)||!db.hostname||!db.username||decodeURIComponent(db.pathname.slice(1))!==expected
   ||[...db.searchParams.keys()].some(k=>k!=='sslmode')||db.searchParams.getAll('sslmode').length>1)throw Error('DB_TARGET_MISMATCH');
 databaseRelease();
 const pool=createPostgresPool({...migrationConnection(raw),max:2,connectionTimeoutMillis:5000,application_name:'yxx_formal_'+action});
 try{
  if(action==='restore-check')return await rehearseRestore(pool,db,expected,path.resolve(destination??''));
  return action==='backup'?await backup(pool,db,expected,path.resolve(destination??'')):await inspectOrApply(pool,expected,action);
 }finally{await pool.end();}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch((error:unknown)=>{
  const code=error instanceof Error&&/^DB_[A-Z_]{1,64}$/u.test(error.message)?error.message:
    error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&/^[A-Z0-9]{5}$/u.test(error.code)?'DB_SQL_'+error.code:'DB_FAILED';
  console.error(JSON.stringify({state:'REFUSED',code}));process.exitCode=1;
 });
}
