import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const closureChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/071_unified_service_closure.sql',import.meta.url))).digest('hex');
const vocabularyChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/073_notification_vocabulary.sql',import.meta.url))).digest('hex');
const restoreChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/074_system_closure_restore.sql',import.meta.url))).digest('hex');
const terminalChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/075_ticket_terminal_at.sql',import.meta.url))).digest('hex');
const completionChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/072_ticket_completion_dismissal.sql',import.meta.url))).digest('hex');
let terminal='ready';
const fkChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/076_fk_indexes.sql',import.meta.url))).digest('hex');
const retentionChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/077_retention_and_time_contract.sql',import.meta.url))).digest('hex');
const tailChecksum=createHash('sha256').update(readFileSync(new URL('../database/migrations/078_realtime_stream_tail.sql',import.meta.url))).digest('hex');
const pool = { query: async (_sql,values=[]) => values[0]==='071_unified_service_closure'
  ? {rows:[{checksum_sha256:closureChecksum,record:true,termination:true}],rowCount:1}
  : values[0]==='072_ticket_completion_dismissal'
  ? {rows:[{checksum_sha256:completionChecksum,baseline:true}],rowCount:1}
  : values[0]==='073_notification_vocabulary'
  ? {rows:[{checksum_sha256:vocabularyChecksum,baseline:true}],rowCount:1}
  : values[0]==='074_system_closure_restore'
  ? {rows:[{checksum_sha256:restoreChecksum,column:true}],rowCount:1}
  : values[0]==='075_ticket_terminal_at'
  ? {rows:[{snapshot:terminal==='missing'?null:{checksum_sha256:terminalChecksum,ready:terminal==='ready'}}],rowCount:1}
  : values[1]==='076_fk_indexes'
  ? {rows:[{checksum_sha256:fkChecksum,structural_match_count:74}],rowCount:1}
  : values[0]==='080_workbench_read_indexes'
  ? {rows:[{snapshot:{receipts:null,objects:[]}}],rowCount:1}
  : values[0]==='078_realtime_stream_tail'
  ? {rows:[{checksum_sha256:tailChecksum,ready:true}],rowCount:1}
  : values[2]==='077_retention_and_time_contract'
  ? {rows:[{checksum_sha256:retentionChecksum,retention_index_count:11,local_now_ok:true,physical_epoch_ok:true,legacy_expiry_absent:true,epoch_expiry_valid:true}],rowCount:1}
  : { rows: [], rowCount: 1 }, connect: async () => { throw new Error('unexpected database call'); } };
let appOptions, workerOptions;
mock.module('../app/server/scripts/p2-g1-process-role.mjs', { namedExports: {
  runApp: options => options.runtimeFactory({ pool, publicOrigin: 'https://example.test' }),
  runWorker: async options => { await options.beforeReady?.({pool}); return options.extensionFactory({ pool }); },
  runGateway: () => 'gateway',
} });
mock.module('../app/server/src/p2-016-runtime.mjs', { namedExports: {
  createP2016Runtime: options => { appOptions = options; return {}; },
} });
mock.module('../app/server/src/p2-012-workbench-assembly.mjs', { namedExports: {
  createP2012Runtime: options => { appOptions = options; return {}; },
  createP2012WorkbenchExtension: () => ({ runOnce: async () => ({}) }),
} });
mock.module('../app/server/src/p2-016-orchestration-adapters.mjs', { namedExports: {
  createP2016OrchestrationWorker: options => { workerOptions = options; return {}; },
} });
const launchers = [
  (await import('../app/server/scripts/p2-016-process-role.mjs')).main,
  (await import('../app/server/scripts/p2-012-process-role.mjs')).main,
];

test('both deployed launchers forward enabled directory options only to the owning roles', async t => {
  const saved = { ...process.env }, send = process.send;
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved);
    if (send === undefined) delete process.send; else process.send = send; });
  process.send = () => {};
  Object.assign(process.env, { THIRD_STAFF_DIRECTORY_ENABLED: 'true', THIRD_STAFF_DIRECTORY_ROOT_ID: 'synthetic-root',
    THIRD_STAFF_INFO_SYNC_KEY: 'synthetic-key', P2_G1_SENDER_ENABLED: 'false', P2_G1_GATEWAY_ENABLED: 'false',
    WORKBENCH_WECOM_LOGIN_ENABLED: 'false', PILOT_LOG_IDENTITY_HASH_KEY: 'synthetic-identity-key-with-32-characters',
    P2_016_REPORTER_HMAC_SECRET: 'synthetic-reporter-secret-with-32-characters',
    P2_012_REPORTER_HMAC_SECRET: 'synthetic-reporter-secret-with-32-characters',
    P2_016_REPORTER_ALLOWED_HOSTS: 'example.test', P2_012_REPORTER_ALLOWED_HOSTS: 'example.test',
    P2_012_SCOPE_BOT_ID: 'synthetic-bot', P2_012_TEST_GROUP_TARGET_HASHES: 'a'.repeat(64),
  });
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected live request'); });
  for (const main of launchers) {
    await main(['--role=app']);
    assert.equal(typeof appOptions.directoryStore.findByReporterHash, 'function');
    assert.equal(appOptions.directorySourceScope, 'FORMAL');
    assert.equal(appOptions.directorySyncJob, undefined);
    assert.equal(appOptions.directoryPort, undefined);
    for(const state of ['missing','drift']){
      terminal=state;
      try{await assert.rejects(main(['--role=worker']),/TICKET_TERMINAL_AT_SCHEMA_REQUIRED/u);}finally{terminal='ready';}
    }
    await main(['--role=worker']);
    assert.equal(workerOptions.directorySource, 'THIRD_PARTY_STAFF_DIRECTORY');
    assert.equal(typeof workerOptions.directoryPort.resolve, 'function');
    assert.equal(typeof workerOptions.directorySyncJob.runIfDue, 'function');
    assert.equal(await main(['--role=gateway']), 'gateway');
  }
  process.env.THIRD_STAFF_DIRECTORY_ENABLED = 'false';
  for (const main of launchers) {
    await main(['--role=app']); assert.equal(appOptions.directoryStore, undefined);
    await main(['--role=worker']); assert.ok(!workerOptions.directorySyncJob); assert.ok(!workerOptions.directoryPort);
    assert.ok(workerOptions.directorySource === undefined || workerOptions.directorySource === 'WECOM_DIRECTORY');
  }
});
