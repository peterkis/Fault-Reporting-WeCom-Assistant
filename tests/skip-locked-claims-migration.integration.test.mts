import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {migrateYxxH5} from '../app/server/scripts/yxx-h5-migrate.mjs';
import {migrateFkIndexes, FK_INDEXES_MIGRATION_ID} from '../app/server/scripts/fk-indexes-migrate.mjs';
import {migrateRetentionTimeContract, RETENTION_TIME_CONTRACT_MIGRATION_ID} from '../app/server/scripts/retention-and-time-contract-migrate.mjs';
import {migrateWorkbenchDisplayMedia} from '../app/server/scripts/workbench-display-media-migrate.mjs';
import {claimIndexesSchemaReady, CLAIM_INDEX_MIGRATION, migrateClaimIndexes} from '../app/server/scripts/skip-locked-claims-migrate.mjs';
import {verifyLimitedCatalog} from '../app/server/src/yxx-limited-write-catalog.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {applyFullSchemaThrough077} from './helpers/full-schema-migrations.mjs';
import {withP2015IsolatedDatabase} from './helpers/p2-015-postgres-harness.mjs';

test('079 owns only exact marked claim indexes; reapply, readiness, rollback and drift fail closed', {timeout:120_000}, async () => {
  await withP2015IsolatedDatabase({databaseUrl:process.env.PILOT_DATABASE_URL, purpose:'contract', namePrefix:'ticket_card42b_s5_',
    run:async ({databaseUrl,pool}:{databaseUrl:string; pool:PostgresPool}) => {
      await applyFullSchemaThrough077(databaseUrl);
      const migrate = (mode:'apply'|'rollback'|'check') => migrateClaimIndexes({databaseUrl,mode});
      const verifyLimited = async () => {
        const client = await pool.connect();
        try { await verifyLimitedCatalog(client); } finally { client.release(); }
      };
      assert.equal(await claimIndexesSchemaReady(pool),false);
      assert.equal((await migrate('check')).status,'PENDING');
      await pool.query('CREATE INDEX channel_leg_missing_binding_idx ON intake.channel_leg(id)');
      await assert.rejects(migrate('apply'),/TARGET_NAME_OCCUPIED/u);
      assert.equal((await migrate('rollback')).status,'NOT_APPLIED');
      await pool.query('DROP INDEX intake.channel_leg_missing_binding_idx');
      assert.equal((await migrate('apply')).status,'APPLIED');
      const oid = async () => (await pool.query("SELECT 'communication.delivery_claim_priority_epoch_idx'::regclass::oid AS oid")).rows[0]?.oid;
      const original = await oid();
      assert.equal((await migrate('apply')).status,'NOOP_ALREADY_APPLIED');
      assert.equal(await oid(),original);
      assert.equal(await claimIndexesSchemaReady(pool),true);
      await verifyLimited();
      assert.equal((await migrate('rollback')).status,'ROLLED_BACK');
      assert.equal((await migrate('rollback')).status,'NOT_APPLIED');
      await verifyLimited();
      assert.equal((await migrate('apply')).status,'APPLIED');
      const marker = (await pool.query<{checksum_sha256:string}>('SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1',[CLAIM_INDEX_MIGRATION])).rows[0];
      assert.ok(marker);
      const replaceChecksum = (value:string) => pool.query('UPDATE platform.schema_migration SET checksum_sha256=$2 WHERE migration_id=$1',[CLAIM_INDEX_MIGRATION,value]);
      await replaceChecksum('0'.repeat(64));
      assert.equal(await claimIndexesSchemaReady(pool),false);
      for (const mode of ['apply','check','rollback'] as const) await assert.rejects(migrate(mode),/SCHEMA_DRIFT/u);
      await assert.rejects(verifyLimited());
      await replaceChecksum(marker.checksum_sha256);
      await pool.query('DROP INDEX intake.channel_leg_missing_binding_idx; CREATE INDEX channel_leg_missing_binding_idx ON intake.channel_leg(id) WHERE conversation_session_id IS NULL');
      assert.equal(await claimIndexesSchemaReady(pool),false);
      for (const mode of ['apply','check','rollback'] as const) await assert.rejects(migrate(mode),/SCHEMA_DRIFT/u);
      assert.equal((await pool.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1',[CLAIM_INDEX_MIGRATION])).rowCount,1);
      await assert.rejects(verifyLimited());
    }});
});

type Fixture = {databaseUrl:string;databaseName:string;pool:PostgresPool};
function isolated(purpose:string, run:(fixture:Fixture)=>Promise<void>) {
  return withP2015IsolatedDatabase({databaseUrl:process.env.PILOT_DATABASE_URL, namePrefix:'ticket_card42b_s5_', purpose, run});
}

async function waitForBlock(pool:PostgresPool, waiter:string, blocker:number) {
  const deadline = Date.now()+5000;
  while (true) {
    const result = await pool.query<{pid:number}>(`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND application_name=$1 AND $2=ANY(pg_blocking_pids(pid))`,[waiter,blocker]);
    if (result.rows[0]) return;
    assert.ok(Date.now()<deadline,waiter+' never waited on the blocker');
    await delay(10);
  }
}

test('077 rollback wins the table-lock wait: 079 cannot install any index or receipt', () =>
  isolated('priorwins', async ({databaseUrl,pool}) => {
    await applyFullSchemaThrough077(databaseUrl);
    const blocker = await pool.connect();
    let apply:Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE communication.delivery IN ROW EXCLUSIVE MODE');
      const pid = (await blocker.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      assert.ok(pid);
      apply = migrateClaimIndexes({databaseUrl,mode:'apply'}).catch((error:unknown)=>error);
      await waitForBlock(pool,'claim_index_migrator',pid);
      assert.equal((await migrateRetentionTimeContract({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await apply; }
    const failure = await apply;
    assert.ok(failure instanceof Error && /CLAIM_INDEX_PREREQUISITE_MISSING/u.test(failure.message),
      '079 should reject the missing prerequisite, got '+JSON.stringify(failure));
    assert.equal((await pool.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=ANY($1)',[[CLAIM_INDEX_MIGRATION,RETENTION_TIME_CONTRACT_MIGRATION_ID]])).rowCount,0);
    assert.equal((await pool.query(`SELECT 1 FROM unnest($1::text[]) name WHERE to_regclass(name) IS NOT NULL`,[[
      'communication.delivery_claim_priority_epoch_idx','communication.delivery_sending_recovery_epoch_idx',
      'intake.channel_leg_missing_binding_idx','intake.web_media_pending_playback_claim_idx','intake.web_media_pending_derivative_idx',
    ]])).rowCount,0);
    assert.equal(await claimIndexesSchemaReady(pool),false);
    const client = await pool.connect();
    try { await verifyLimitedCatalog(client); } finally { client.release(); }
  }));

test('079 wins receipt serialization: both predecessor rollbacks refuse until 079 is removed', () =>
  isolated('claimwins', async ({databaseUrl,databaseName,pool}) => {
    await applyFullSchemaThrough077(databaseUrl);
    await pool.query(`ALTER DATABASE "${databaseName}" SET default_transaction_isolation TO 'repeatable read'`);
    const blocker = await pool.connect();
    let apply:Promise<string> | undefined;
    let rollback:Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE platform.schema_migration IN SHARE MODE');
      const pid = (await blocker.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      assert.ok(pid);
      apply = migrateClaimIndexes({databaseUrl,mode:'apply'}).then(result=>result.status,(error:unknown)=>String(error));
      await waitForBlock(pool,'claim_index_migrator',pid);
      rollback = migrateRetentionTimeContract({databaseUrl,mode:'rollback'}).catch((error:unknown)=>error);
      await waitForBlock(pool,'retention_time_contract_migrator',pid);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await Promise.allSettled([apply,rollback]); }
    assert.equal(await apply,'APPLIED');
    const failure = await rollback;
    assert.ok(failure instanceof Error && /CLAIM_INDEX_ROLLBACK_REQUIRED/u.test(failure.message));
    await assert.rejects(migrateFkIndexes({databaseUrl,mode:'rollback'}),/CLAIM_INDEX_ROLLBACK_REQUIRED/u);
    assert.equal((await migrateRetentionTimeContract({databaseUrl,mode:'check'})).status,'NOOP_ALREADY_APPLIED');
    assert.equal((await migrateFkIndexes({databaseUrl,mode:'check'})).status,'NOOP_ALREADY_APPLIED');
    assert.equal(await claimIndexesSchemaReady(pool),true);
    const client = await pool.connect();
    try { await verifyLimitedCatalog(client); } finally { client.release(); }
    assert.equal((await migrateClaimIndexes({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
    assert.equal((await migrateRetentionTimeContract({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
    assert.equal((await migrateFkIndexes({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
  }));

for (const id of [FK_INDEXES_MIGRATION_ID,RETENTION_TIME_CONTRACT_MIGRATION_ID]) {
  test('079 rejects missing '+id+' but can roll back its own verified indexes', () =>
    isolated('orphan', async ({databaseUrl,pool}) => {
      await applyFullSchemaThrough077(databaseUrl);
      assert.equal((await migrateClaimIndexes({databaseUrl,mode:'apply'})).status,'APPLIED');
      await pool.query('DELETE FROM platform.schema_migration WHERE migration_id=$1',[id]);
      assert.equal(await claimIndexesSchemaReady(pool),false);
      for (const mode of ['check','apply'] as const) await assert.rejects(migrateClaimIndexes({databaseUrl,mode}),/CLAIM_INDEX_PREREQUISITE_MISSING/u);
      assert.equal((await migrateClaimIndexes({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
    }));
}

test('065 without preview columns is ready; installing 066 later requires only the media index upgrade', () =>
  isolated('preview', async ({databaseUrl,databaseName,pool}) => {
    await applyFullSchemaThrough077(databaseUrl,{includeMediaPreviews:false});
    const migrate = (mode:'apply'|'check'|'rollback') => migrateClaimIndexes({databaseUrl,mode});
    const oid = async (name:string) => (await pool.query<{oid:number|null}>('SELECT to_regclass($1)::oid AS oid',[name])).rows[0]?.oid;
    const playback = 'intake.web_media_pending_playback_claim_idx', previews = 'intake.web_media_pending_derivative_idx';
    const limited = async () => {
      const client = await pool.connect();
      try { await verifyLimitedCatalog(client); } finally { client.release(); }
    };
    assert.equal((await pool.query("SELECT 1 FROM pg_attribute WHERE attrelid='intake.web_media_upload'::regclass AND attname='thumbnail_status' AND NOT attisdropped")).rowCount,0);
    assert.equal((await migrate('apply')).status,'APPLIED');
    assert.equal((await migrate('check')).status,'NOOP_ALREADY_APPLIED');
    assert.equal(await claimIndexesSchemaReady(pool),true);
    await limited();
    assert.ok(await oid(playback));
    assert.equal(await oid(previews),null);
    assert.equal((await migrate('rollback')).status,'ROLLED_BACK');
    assert.equal(await oid(playback),null);
    assert.equal((await migrate('apply')).status,'APPLIED');
    const common = await oid('communication.delivery_claim_priority_epoch_idx');
    await migrateYxxH5({databaseUrl,expectedDatabase:databaseName,includePreviews:true,mode:'apply'});
    assert.equal((await migrate('check')).status,'PENDING');
    assert.equal(await claimIndexesSchemaReady(pool),false);
    await assert.rejects(limited());
    assert.equal((await migrate('apply')).status,'APPLIED');
    assert.equal(await oid(playback),null);
    const previewOid = await oid(previews);
    assert.ok(previewOid);
    assert.equal(await oid('communication.delivery_claim_priority_epoch_idx'),common);
    assert.equal(await claimIndexesSchemaReady(pool),true);
    await limited();
    await migrateWorkbenchDisplayMedia({databaseUrl,expectedDatabase:databaseName,target:'previews',mode:'apply'});
    assert.equal((await migrate('apply')).status,'NOOP_ALREADY_APPLIED');
    assert.equal(await oid(previews),previewOid);
    assert.equal((await migrate('rollback')).status,'ROLLED_BACK');
    assert.equal(await oid(previews),null);
    assert.ok(await oid('intake.web_media_pending_thumbnail'));
  }));

test('079 rollback revalidates after a DDL wait and preserves the replacement and receipt', () =>
  isolated('replacement', async ({databaseUrl,pool}) => {
    await applyFullSchemaThrough077(databaseUrl);
    await migrateClaimIndexes({databaseUrl,mode:'apply'});
    const blocker = await pool.connect();
    let rollback:Promise<unknown> | undefined;
    let replacement:number | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE communication.delivery IN ROW EXCLUSIVE MODE');
      const pid = (await blocker.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      assert.ok(pid);
      rollback = migrateClaimIndexes({databaseUrl,mode:'rollback'}).catch((error:unknown) => error);
      await waitForBlock(pool,'claim_index_migrator',pid);
      await blocker.query('DROP INDEX intake.channel_leg_missing_binding_idx; CREATE INDEX channel_leg_missing_binding_idx ON intake.channel_leg(id) WHERE conversation_thread_id IS NULL');
      replacement = (await blocker.query<{oid:number}>("SELECT 'intake.channel_leg_missing_binding_idx'::regclass::oid AS oid")).rows[0]?.oid;
      await blocker.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await rollback;
    }
    const failure = await rollback;
    assert.ok(failure instanceof Error && /CLAIM_INDEX_SCHEMA_DRIFT/u.test(failure.message),'rollback accepted a foreign replacement');
    assert.ok(replacement);
    assert.equal((await pool.query("SELECT to_regclass('intake.channel_leg_missing_binding_idx')::oid AS oid")).rows[0]?.oid,replacement);
    assert.equal((await pool.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1',[CLAIM_INDEX_MIGRATION])).rowCount,1);
    assert.ok((await pool.query("SELECT to_regclass('communication.delivery_claim_priority_epoch_idx') AS original")).rows[0]?.original);
  }));

test('079 check and readiness agree with quoted and unquoted identifiers and preserve caller settings', () =>
  isolated('quoting', async ({databaseUrl,databaseName,pool}) => {
    await applyFullSchemaThrough077(databaseUrl);
    await migrateClaimIndexes({databaseUrl,mode:'apply'});
    const client = await pool.connect();
    try {
      for (const setting of ['on','off'] as const) {
        await pool.query(`ALTER DATABASE "${databaseName}" SET quote_all_identifiers TO ${setting}`);
        await client.query('BEGIN');
        await client.query(`SET LOCAL quote_all_identifiers TO ${setting}; SET LOCAL search_path TO intake, communication, public`);
        const settings = () => client.query<{path:string;quoting:string}>("SELECT current_setting('search_path') AS path,current_setting('quote_all_identifiers') AS quoting");
        const before = (await settings()).rows[0];
        assert.equal(before?.quoting,setting);
        assert.equal(await claimIndexesSchemaReady(client),true);
        assert.deepEqual((await settings()).rows[0],before);
        await client.query('COMMIT');
        assert.equal((await migrateClaimIndexes({databaseUrl,mode:'check'})).status,'NOOP_ALREADY_APPLIED');
      }
    } finally { await client.query('ROLLBACK'); client.release(); }
  }));
