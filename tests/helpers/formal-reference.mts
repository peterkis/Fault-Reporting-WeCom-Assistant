import assert from 'node:assert/strict';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {readPhysicalCatalog,type CatalogEntry} from '../../app/server/src/platform/database-catalog.mjs';
import {applyFullV4Schema} from './full-schema-migrations.mjs';
import {conversationTopicsSchema} from '../../app/server/scripts/conversation-topics-migrate.mjs';
import {migrateTicketReporterSex} from '../../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {migrateBotReporterSex} from '../../app/server/scripts/bot-reporter-sex-migrate.mjs';
import {migrateReporterSync} from '../../app/server/scripts/manual-reporter-sync-migrate.mjs';
import {migrateReporterSearch} from '../../app/server/scripts/manual-reporter-search-migrate.mjs';
import {migrateManualReporterContact} from '../../app/server/scripts/manual-reporter-contact-migrate.mjs';
import {migrateManualSupplement} from '../../app/server/scripts/manual-supplement-migrate.mjs';
import {migrateManualReporterFeedback} from '../../app/server/scripts/manual-reporter-feedback-migrate.mjs';
import {migrateReporterContacts} from '../../app/server/scripts/manual-reporter-contacts-migrate.mjs';
import {migrateReporterIdentity} from '../../app/server/scripts/manual-reporter-identity-migrate.mjs';
import {workbenchReadIndexesSchemaReady} from '../../app/server/scripts/workbench-read-indexes-migrate.mjs';
import {releaseMigrationReceipts} from '../../app/server/src/yxx-current-migration-catalog.mjs';
import {transactionP2016} from '../../app/server/src/p2-016-domain-contracts.mjs';
import type {FormalFixture} from './formal-database.mjs';

const retired=[
 'bot_reporter.migration','pilot_ticket.closure_migration_baseline','pilot_ticket.completion_dismissal_baseline',
 'pilot_ticket.manual_feedback_migration','pilot_ticket.notification_vocabulary_baseline','platform.schema_migration',
 'reporter_private.identity_migration','reporter_private.migration','reporter_search.migration','reporter_sync.migration',
 'workbench_reporter.contact_migration','workbench_reporter.schema_migration','workbench_reporter.supplement_migration',
] as const;

export async function installReference({pool,databaseUrl,databaseName}:FormalFixture){
 const db=new URL(databaseUrl);
 assert.ok(['127.0.0.1','[::1]','localhost'].includes(db.hostname));
 assert.equal(db.pathname,'/'+databaseName);assert.match(databaseName,/^p2_015_firstinstall_/u);
 await applyFullV4Schema(databaseUrl);
 const receipts=releaseMigrationReceipts('CURRENT_V4_63');
 const rows=await pool.query<{migration_id:string;checksum_sha256:string}>('SELECT migration_id,checksum_sha256 FROM platform.schema_migration');
 assert.equal(rows.rowCount,49);
 for(const row of rows.rows)assert.equal(receipts.get(row.migration_id),row.checksum_sha256);
 assert.ok(await workbenchReadIndexesSchemaReady(pool));
 await transactionP2016(pool,tx=>conversationTopicsSchema(tx,true));
 for(const step of [migrateTicketReporterSex,migrateBotReporterSex,migrateReporterSync,migrateReporterSearch,
    migrateManualReporterContact,migrateManualSupplement,migrateManualReporterFeedback,migrateReporterContacts,migrateReporterIdentity]){
  const base={databaseUrl,expectedDatabase:databaseName};
  assert.equal((await step({...base,mode:'apply'})).status,'APPLIED');
  assert.equal((await step({...base,mode:'check'})).status,'NOOP_ALREADY_APPLIED');
 }
}

const read=async(pool:PostgresPool)=>transactionP2016(pool,async tx=>{
 await tx.query('SET TRANSACTION READ ONLY;SET LOCAL search_path=pg_catalog; SET LOCAL quote_all_identifiers=off; SET LOCAL jit=off');
 const {rows}=await readPhysicalCatalog(tx);
 const seeds=(await tx.query(`SELECT team_id,display_name,is_active FROM pilot_ticket.resolver_team ORDER BY team_id`)).rows;
 const time=(await tx.query(`SELECT contract_version,business_timezone,local_date_pattern,local_time_pattern,local_datetime_pattern,
    epoch_ms_pattern,precision,owned_schemas,activated_at=platform.local_from_epoch_ms(activated_epoch_ms) AS matched
    FROM platform.time_contract`)).rows;
 const sequences=(await tx.query<{name:string}>(`SELECT format('%I.%I',n.nspname,c.relname) AS name FROM pg_class c
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE relkind='S' AND n.nspname !~ '^pg_' ORDER BY 1`)).rows;
 const positions=[];
 for(const {name} of sequences)positions.push({name,position:(await tx.query('SELECT last_value::text,is_called FROM '+name)).rows});
 return {rows,seeds,time,positions};
});

export async function compareFresh(reference:PostgresPool,candidate:PostgresPool){
 const a=await read(reference),b=await read(candidate);
 function comparable(rows:CatalogEntry[],omit:readonly string[]){
  const tables=new Set(omit);
  const omittedKeys=new Set(omit.map(t=>t+'_pkey'));
  if(tables.has('platform.release_version'))omittedKeys.add('platform.release_version_version_key');
  return rows.filter(r=>{
   const ref=r.namespace+'.'+r.object_name;
   if((r.kind==='relation'||r.kind==='index')&&(tables.has(ref)||omittedKeys.has(ref)))return false;
   if((r.kind==='column'||r.kind==='constraint')&&tables.has(ref.split('.').slice(0,2).join('.')))return false;
   return !(r.kind==='constraint'&&ref==='intake.ticket_reporter_profile.ticket_reporter_profile_sex');
  });
 }
 assert.deepEqual(b.seeds,a.seeds);assert.deepEqual(b.positions,a.positions);assert.deepEqual(b.time,a.time);
 assert.deepEqual(comparable(b.rows,['platform.release_version']),comparable(a.rows,retired));
 const guard=(await candidate.query<{def:string}>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
   WHERE conrelid='intake.ticket_reporter_profile'::regclass AND conname='ticket_reporter_profile_sex'`)).rows[0];
 assert.ok(guard);assert.doesNotMatch(guard.def,/HISTORICAL_EVIDENCE/u);assert.match(guard.def,/REPORT_SNAPSHOT/);assert.match(guard.def,/LATER_LOOKUP/);
 return {reference:a.rows.length,baseline:b.rows.length,retired:retired.length,unexplained:0};
}
