import {inspectOrApply} from '../src/platform/formal-database.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {releaseMigrationReceipts} from '../src/yxx-current-migration-catalog.mjs';
import {migrationConnection} from './migration-database.mjs';

type Receipt = {migration_id:string;checksum_sha256:string};
type Mode = 'applied'|'complete-v3'|'complete-v4';

function expectedReceipts(mode:Mode){
  if(mode==='complete-v3')return releaseMigrationReceipts('CURRENT_V3_62');
  if(mode==='applied'||mode==='complete-v4')return releaseMigrationReceipts('CURRENT_V4_63');
  throw Error('RECEIPT_ARGUMENT_INVALID');
}

// Report only known migration IDs. A CRLF match explains the mismatch but never authorizes reuse.
export function compareMigrationReceipts(rows:readonly Receipt[],mode:Mode){
  return compare(rows,mode,expectedReceipts(mode));
}

function compare(rows:readonly Receipt[],mode:Mode,expected:ReadonlyMap<string,string>){
  const pending=new Set(expected.keys());
  const crlf:string[]=[],different:string[]=[];
  let unexpected=0;
  for(const {migration_id:id,checksum_sha256:actual} of rows){
    if(!pending.delete(id)){unexpected++;continue;}
    if(expected.get(id)===actual)continue;
    const bytes=readFileSync(new URL('../../../database/migrations/'+id+'.sql',import.meta.url));
    const windows=createHash('sha256').update(bytes.toString('utf8').replaceAll('\n','\r\n')).digest('hex');
    (actual===windows?crlf:different).push(id);
  }
  const ok=unexpected===0&&!different.length&&!crlf.length&&!pending.has('022_arch_005_asia_shanghai_time_contract')
    &&(mode==='applied'||pending.size===0);
  return {ok,mode,registered:rows.length,unexpected,crlf,different,pending:[...pending],write_performed:false,readiness:false};
}

export async function checkMigrationReceipts(databaseUrl:string,expectedDatabase:string,mode:Mode){
  if(!databaseUrl||!expectedDatabase)throw Error('RECEIPT_ARGUMENT_INVALID');
  const expected=expectedReceipts(mode);
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    const tx=await pool.connect();
    try{
      await tx.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL statement_timeout='5s'");
      const {rows:[db]}=await tx.query<{name:string}>('SELECT current_database() AS name');
      if(db?.name!==expectedDatabase)throw Error('RECEIPT_DATABASE_MISMATCH');
      const {rows}=await tx.query<Receipt>('SELECT migration_id,checksum_sha256 FROM platform.schema_migration ORDER BY migration_id LIMIT $1::integer',[expected.size+1]);
      return compare(rows,mode,expected);
    }finally{
      try{await tx.query('ROLLBACK');}finally{tx.release(true);}
    }
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg,...extra]=process.argv.slice(2);
    const url=process.env.PILOT_DATABASE_URL,db=process.env.WORKBENCH_EXPECTED_DATABASE;
    const mode=arg==='--check-applied'?'applied':arg==='--check-complete-v3'?'complete-v3':arg==='--check-complete-v4'?'complete-v4':null;
    if(!url||!db||extra.length||!mode&&arg!=='--check-release')throw Error('RECEIPT_ARGUMENT_INVALID');
    const checkRelease=async()=>{
      const pool=createPostgresPool({...migrationConnection(url),max:1,connectionTimeoutMillis:5000});
      try{
        const checked=await inspectOrApply(pool,db,'verify');
        return {ok:true,version:checked.version,integrity:checked.state,readiness:false};
      }finally{await pool.end();}
    };
    const result=mode?await checkMigrationReceipts(url,db,mode):await checkRelease();
    console.log(JSON.stringify(result));
    if(!result.ok)process.exitCode=1;
  }catch(error){
    const code=error instanceof Error&&['RECEIPT_DATABASE_MISMATCH','RECEIPT_ARGUMENT_INVALID','NON_CANONICAL_MIGRATION_BYTES'].includes(error.message)
      ?error.message:'RECEIPT_CHECK_FAILED';
    console.error(JSON.stringify({ok:false,code,readiness:false}));process.exitCode=1;
  }
}
