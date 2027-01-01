import {formalSchema,currentFormalStructure} from './platform/formal-database.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import {fkIndexesSchemaReady} from '../scripts/fk-indexes-migrate.mjs';
import {retentionTimeContractSchemaReady} from '../scripts/retention-and-time-contract-migrate.mjs';
import {realtimeStreamTailSchemaReady} from '../scripts/realtime-stream-tail-migrate.mjs';
import {workbenchReadIndexesCompatible} from '../scripts/workbench-read-indexes-migrate.mjs';

async function releaseSchemaReady(check:()=>Promise<boolean>):Promise<boolean>{
 try{return await check();}
 catch(error){if(isTransientStorageFailure(error))return false;throw error;}
}

export async function workbenchReleaseSchemaChecks(pool:Pick<PostgresTransaction,'query'>){
 if(formalSchema(pool)){
  const verified=await currentFormalStructure(pool);
  return {formal_database_schema:verified,fk_indexes_schema:verified,retention_time_contract_schema:verified,
    realtime_stream_tail_schema:verified,workbench_read_indexes_schema:verified};
 }
 return {
  fk_indexes_schema:await releaseSchemaReady(()=>fkIndexesSchemaReady(pool)),
  retention_time_contract_schema:await releaseSchemaReady(()=>retentionTimeContractSchemaReady(pool)),
  realtime_stream_tail_schema:await releaseSchemaReady(()=>realtimeStreamTailSchemaReady(pool)),
  workbench_read_indexes_schema:await releaseSchemaReady(()=>workbenchReadIndexesCompatible(pool)),
 };
}

export function requireWorkbenchSchemas(checks:Readonly<Record<string,unknown>>,profile:'HUMAN_WORKBENCH'|'P2_016'){
 const missing=Object.entries(checks)
  .filter(([name,ready])=>ready===false&&(name.includes('schema')||name==='workbench_wecom_auth'))
  .map(([name])=>name);
 if(missing.length)throw new Error(profile+'_SCHEMA_REQUIRED:'+missing.join(','));
}
