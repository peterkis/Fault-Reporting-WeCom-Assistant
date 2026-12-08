import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {propagateCommandTransientStorage} from './platform/transient-storage-failure.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {ownerTransferMigrationInputs} from './p2-012-owner-transfer-schema.mjs';
import {FK_INDEXES_MIGRATION_ID} from '../scripts/fk-indexes-migrate.mjs';
import {RETENTION_TIME_CONTRACT_MIGRATION_ID} from '../scripts/retention-and-time-contract-migrate.mjs';
export const INCIDENT_DELIVERY_CONTROL_MIGRATION_ID='060_workbench_incident_delivery_control';
const successorIds = [FK_INDEXES_MIGRATION_ID, RETENTION_TIME_CONTRACT_MIGRATION_ID];
// Frozen catalogs.p2012 in 060 inventory order, plus the registered successors' index rows.
const catalogHashes = new Map([
  ['060', '68f45974fef29d706aac306d879c0a604289662ba1423f9a35d77559d96f7f89'],
  ['060+076', '4043e62ab518b5bbb4fb63ff41aa4d4c83dd00f5d0fbe062f127db6c343cdbf9'],
  ['060+077', '6010d415268b551a1d4291b2b71845854ac71f8f8dd87ae7e3ba0abb83febde9'],
  ['060+076+077', 'ba42c6cb54e787684b102efd941725b9e028d6d3cd57ad5034999b9d7eab11e6'],
]);
const relations=['incident.candidate_review','incident.incident','incident.incident_report','incident.reporter_subscription','incident.incident_event','incident.command_receipt','communication.incident_notification_binding'];
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
export async function incidentDeliveryControlMigrationInputs(){
 const old=await ownerTransferMigrationInputs(),sql=await readFile(new URL('../../../database/migrations/'+INCIDENT_DELIVERY_CONTROL_MIGRATION_ID+'.sql',import.meta.url),'utf8');
 return [...old,{id:INCIDENT_DELIVERY_CONTROL_MIGRATION_ID,sql,checksum_sha256:sha(sql)}];
}
/** All seven original relations, including every old column, check, FK, index and no custom trigger. */
export async function incidentDeliveryControlSchemaInventory(tx:PostgresTransaction){
 const tables=await tx.query("SELECT n.nspname||'.'||c.relname AS relation,c.relkind,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname='incident' AND c.relkind IN ('r','p','v','m','f')) OR n.nspname||'.'||c.relname=$1 ORDER BY relation",[relations[6]]);
 const columns=await tx.query("SELECT n.nspname||'.'||c.relname AS relation,a.attname AS name,a.attnum AS ordinal,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,a.attidentity AS identity,a.attgenerated AS generated,pg_get_expr(d.adbin,d.adrelid) AS default_expression FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname||'.'||c.relname=ANY($1::text[]) ORDER BY relation,ordinal",[relations]);
 const constraints=await tx.query("SELECT n.nspname||'.'||r.relname AS relation,c.conname AS name,c.contype AS type,c.convalidated AS validated,c.condeferrable AS deferrable,c.condeferred AS deferred,pg_get_constraintdef(c.oid,true) AS definition FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname||'.'||r.relname=ANY($1::text[]) ORDER BY relation,name",[relations]);
 const indexes=await tx.query("SELECT n.nspname||'.'||r.relname AS relation,c.relname AS name,i.indisvalid AS valid,i.indisready AS ready,pg_get_indexdef(c.oid) AS definition FROM pg_index i JOIN pg_class r ON r.oid=i.indrelid JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname||'.'||r.relname=ANY($1::text[]) ORDER BY relation,name",[relations]);
 const triggers=await tx.query("SELECT n.nspname||'.'||r.relname AS relation,t.tgname AS name FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE NOT t.tgisinternal AND n.nspname||'.'||r.relname=ANY($1::text[]) ORDER BY relation,name",[relations]);
 const routines=await tx.query("SELECT n.nspname AS schema,p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='incident' ORDER BY name");
 return {tables:tables.rows,columns:columns.rows,constraints:constraints.rows,indexes:indexes.rows,triggers:triggers.rows,routines:routines.rows};
}
export const incidentDeliveryControlSchemaHash=(value:Awaited<ReturnType<typeof incidentDeliveryControlSchemaInventory>>)=>sha(JSON.stringify(value));
export async function incidentDeliveryControlCatalogReady(tx: PostgresTransaction) {
  try {
    const markers = await tx.query<{migration_id: string; checksum_sha256: string}>(
      'SELECT migration_id, checksum_sha256 FROM platform.schema_migration WHERE migration_id = ANY($1::text[])',
      [successorIds],
    );
    const profile = ['060'];
    for (const id of successorIds) {
      const marker = markers.rows.find(row => row.migration_id === id);
      if (!marker) continue;
      const sql = await readFile(new URL('../../../database/migrations/' + id + '.sql', import.meta.url), 'utf8');
      if (marker.checksum_sha256 !== sha(sql)) return false;
      profile.push(id.slice(0, 3));
    }
    const expected = catalogHashes.get(profile.join('+'));
    return incidentDeliveryControlSchemaHash(await incidentDeliveryControlSchemaInventory(tx)) === expected;
  } catch (error) {
    propagateCommandTransientStorage(error);
    return false;
  }
}
export async function incidentDeliveryControlSchemaReady(tx:PostgresTransaction){
 try{const inputs=await incidentDeliveryControlMigrationInputs(),markers=await tx.query<{migration_id:string;checksum_sha256:string}>('SELECT migration_id,checksum_sha256 FROM platform.schema_migration WHERE migration_id=ANY($1::text[])',[inputs.map(i=>i.id)]);
  return markers.rowCount===inputs.length&&inputs.every(input=>markers.rows.some(m=>m.migration_id===input.id&&m.checksum_sha256===input.checksum_sha256))&&await incidentDeliveryControlCatalogReady(tx);
 }catch(error){propagateCommandTransientStorage(error);return false;}
}
