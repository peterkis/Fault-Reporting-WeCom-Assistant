import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,open,writeFile,lstat,realpath} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {createPostgresPool,type PostgresPool} from '../src/platform/postgres-pool.mjs';
import {databaseRelease,inspectOrApply} from '../src/platform/formal-database.mjs';
import {createYxxH5MediaPrivateStore} from '../src/yxx-h5-media-store.mjs';
import type {H5MediaObject} from '../../../contracts/yxx_h5_media_contracts.js';
import {migrationConnection} from './migration-database.mjs';

async function fingerprint(file:string){
 const hash=createHash('sha256');
 for await(const part of createReadStream(file))hash.update(part);
 return hash.digest('hex');
}

async function dump(db:URL,folder:string,snapshot:string){
 if(!/^[0-9A-F-]+$/iu.test(snapshot))throw Error('DB_SNAPSHOT');
 const dest=path.join(folder,'database.dump');
 const env:NodeJS.ProcessEnv={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LANG:'C',
  PGHOST:db.hostname.replace(/^\[|\]$/gu,''),PGPORT:db.port||'5432',PGUSER:decodeURIComponent(db.username),
  PGPASSWORD:decodeURIComponent(db.password),PGDATABASE:decodeURIComponent(db.pathname.slice(1)),
  PGSSLMODE:db.searchParams.get('sslmode')??'prefer'};
 await new Promise<void>((resolve,reject)=>{
  const child=spawn('pg_dump',['--format=custom','--no-password','--no-owner','--snapshot='+snapshot,'--file='+dest],
   {env,stdio:'ignore',windowsHide:true});
  child.on('error',()=>reject(Error('DB_DUMP_TOOL')));
  child.on('close',exit=>{if(exit===0)resolve();else reject(Error('DB_DUMP_FAILED'));});
 });
 return fingerprint(dest);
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
  const rows=await tx.query<H5MediaObject>(`SELECT media_ref::text,kind,v.variant,v.mime_type,v.size::int AS byte_size,v.sha256 FROM intake.web_media_upload
   CROSS JOIN LATERAL (VALUES
    ('ORIGINAL',mime_type,byte_size,sha256),
    ('PLAYABLE',playback_mime_type,playback_byte_size,CASE WHEN kind='VOICE' AND playback_status='READY' THEN playback_sha256 END),
    ('THUMBNAIL',thumbnail_mime_type,thumbnail_byte_size,CASE WHEN thumbnail_status='READY' THEN thumbnail_sha256 END)
   ) v(variant,mime_type,size,sha256)
   WHERE state IN ('BOUND','READY') AND v.sha256 IS NOT NULL ORDER BY media_ref,v.variant`);
  if(rows.rows.length&&(!root||!path.isAbsolute(root)||!key||!/^([0-9a-f]{2}){32}$/iu.test(key)))throw Error('DB_MEDIA_REQUIRED');
  const parent=path.dirname(path.resolve(folder));
  if(await realpath(parent)!==parent)throw Error('DB_BACKUP_DIRECTORY');
  if(root&&!path.relative(path.resolve(root),path.resolve(folder)).startsWith('..'+path.sep)
    &&!path.isAbsolute(path.relative(path.resolve(root),path.resolve(folder))))throw Error('DB_BACKUP_DIRECTORY');
  await mkdir(folder,{mode:0o700});
  const archive=await dump(db,folder,snapshot);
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
  await writeFile(path.join(folder,'backup.json'),JSON.stringify({version:status.version,archive,media},null,2)+'\n',{flag:'wx',mode:0o600});
  return {state:'BACKED_UP',version:status.version,media:media.length,archive};
 }catch(error){
  try{await tx.query('ROLLBACK');}catch{broken=true;}throw error;
 }finally{tx.release(broken);}
}

export async function main(argv:string[]){
 const [action,flag,destination,...rest]=argv;
 if(action!=='status'&&action!=='init'&&action!=='migrate'&&action!=='verify'&&action!=='backup')throw Error('DB_ARGUMENTS');
 if(action==='backup'?flag!=='--out'||!destination||!path.isAbsolute(destination)||rest.length>0:argv.length!==1)throw Error('DB_ARGUMENTS');
 const raw=process.env.PILOT_DATABASE_URL,expected=process.env.WORKBENCH_EXPECTED_DATABASE;
 if(!raw||!expected)throw Error('DB_TARGET_REQUIRED');
 const db=new URL(raw);
 if(!['postgres:','postgresql:'].includes(db.protocol)||!db.hostname||!db.username||decodeURIComponent(db.pathname.slice(1))!==expected
   ||[...db.searchParams.keys()].some(k=>k!=='sslmode')||db.searchParams.getAll('sslmode').length>1)throw Error('DB_TARGET_MISMATCH');
 databaseRelease();
 const pool=createPostgresPool({...migrationConnection(raw),max:2,connectionTimeoutMillis:5000,application_name:'yxx_formal_'+action});
 try{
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
