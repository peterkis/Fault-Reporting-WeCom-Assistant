import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {PostgresPool, PostgresTransaction} from '../app/server/src/platform/postgres-pool.mjs';
import {migrateRealtimeStreamTail, realtimeStreamTailSchemaReady, REALTIME_STREAM_TAIL_MIGRATION_ID} from '../app/server/scripts/realtime-stream-tail-migrate.mjs';
import {appendRealtimeEvent, applyRealtimeEventLogMigration, cleanupRealtimeRetention, getRealtimeReplayWindow, REALTIME_STREAM_NAME, REALTIME_STREAM_TAIL_SQL} from '../app/server/src/p2-003-realtime-event-log.mjs';
import {requireWorkbenchSchemas, workbenchReleaseSchemaChecks} from '../app/server/src/workbench-schema-readiness.mjs';
import {appendP2016Realtime} from '../app/server/src/p2-016-realtime-appender.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {fixtureCommand, insertWriter, isolated, tail, writers} from './helpers/card42b-realtime-stream-fixture.mjs';

const indexName = 'conversation.conversation_realtime_stream_tail_idx';
const createTailIndex = 'CREATE INDEX conversation_realtime_stream_tail_idx ON conversation.realtime_event(stream_name,occurred_at DESC,event_id DESC)';
const readIndexOid = async (pool: PostgresPool) => (await pool.query<{oid:number|null}>('SELECT to_regclass($1)::oid AS oid',[indexName])).rows[0]?.oid;
const readChecksums = async (pool: PostgresPool) => (await pool.query<{checksum_sha256:string}>(
  'SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1 ORDER BY ctid',[REALTIME_STREAM_TAIL_MIGRATION_ID])).rows.map(row=>row.checksum_sha256);

test('078 functional: migration checksum survives autocrlf checkout（合成）', async () => {
  const root = execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();
  const directory = await mkdtemp(join(tmpdir(),'ticket_card42b_s1_git_'));
  const relative = 'database/migrations/' + REALTIME_STREAM_TAIL_MIGRATION_ID + '.sql';
  const git = (...args:string[]) => execFileSync('git', args, {cwd:directory, encoding:'utf8'});
  const digest = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
  try {
    git('init','--quiet');
    await mkdir(join(directory,'database/migrations'),{recursive:true});
    await copyFile(join(root,'.gitattributes'),join(directory,'.gitattributes'));
    await copyFile(join(root,relative),join(directory,relative));
    const expected = digest(await readFile(new URL('../'+relative,import.meta.url)));
    git('-c','core.autocrlf=false','add','--','.gitattributes',relative);
    assert.equal(git('check-attr','text','eol','--',relative).trim(),relative+': text: set\n'+relative+': eol: lf');
    for (const autoCrlf of ['true','false']) {
      await rm(join(directory,relative));
      git('-c','core.autocrlf='+autoCrlf,'checkout-index','--',relative);
      const bytes = await readFile(join(directory,relative));
      assert.equal(bytes.includes(13),false);
      assert.equal(digest(bytes),expected);
    }
  } finally { await rm(directory,{recursive:true,force:true}); }
});

async function assertReleaseReady(pool: PostgresPool, expected: boolean) {
  await transactionP2016(pool, async transaction => {
    await transaction.query('SET TRANSACTION READ ONLY');
    const checks = await workbenchReleaseSchemaChecks(transaction);
    assert.deepEqual(checks, {fk_indexes_schema:true, retention_time_contract_schema:true, realtime_stream_tail_schema:expected, workbench_read_indexes_schema:true});
    for (const profile of ['HUMAN_WORKBENCH','P2_016'] as const) {
      if (expected) requireWorkbenchSchemas(checks,profile);
      else assert.throws(()=>requireWorkbenchSchemas(checks,profile), {message:profile+'_SCHEMA_REQUIRED:realtime_stream_tail_schema'});
    }
  });
}

async function interleaveMigration(pool: PostgresPool, databaseUrl: string, mode: 'apply'|'check'|'rollback', prefix: string,
  prepare: (owner: PostgresTransaction) => Promise<unknown>, advance: (owner: PostgresTransaction) => Promise<unknown>) {
  let attempt: Promise<unknown> | undefined;
  try {
    await transactionP2016(pool, async owner => {
      await prepare(owner);
      const {rows:[blocker]} = await owner.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
      assert.ok(blocker);
      attempt = migrateRealtimeStreamTail({databaseUrl,mode}).catch((error:unknown) => error);
      const deadline = Date.now() + 5000;
      while (!(await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND application_name='realtime_stream_tail_migrator' AND $1=ANY(pg_blocking_pids(pid))
        AND starts_with(query,$2)`,[blocker.pid,prefix])).rowCount) {
        assert.ok(Date.now() < deadline, '078 did not reach the expected fixture barrier: '+prefix);
        await delay(10);
      }
      await advance(owner);
    });
    return await attempt;
  } finally { await attempt; }
}

async function assertConcurrentCollision(pool: PostgresPool, databaseUrl: string) {
  let oid: number | undefined;
  const result = await interleaveMigration(pool,databaseUrl,'apply','LOCK TABLE conversation.realtime_event',
    owner => owner.query('LOCK TABLE conversation.realtime_event IN ACCESS EXCLUSIVE MODE'), async owner => {
      await owner.query(createTailIndex);
      oid = (await owner.query<{oid:number}>('SELECT $1::regclass::oid AS oid',[indexName])).rows[0]?.oid;
    });
  assert.ok(result instanceof Error && result.message === 'REALTIME_STREAM_TAIL_TARGET_NAME_OCCUPIED');
  await assert.rejects(migrateRealtimeStreamTail({databaseUrl,mode:'rollback'}), /REALTIME_STREAM_TAIL_TARGET_NAME_OCCUPIED/u);
  assert.deepEqual(await readChecksums(pool), []);
  assert.ok(oid);
  assert.equal(await readIndexOid(pool), oid);
  await pool.query(`DROP INDEX ${indexName}`);
}

async function assertApplyPrerequisite(pool: PostgresPool, databaseUrl: string) {
  const prerequisite = '022_arch_005_asia_shanghai_time_contract';
  const message = 'REALTIME_STREAM_TAIL_PREREQUISITE_MISSING:'+prerequisite;
  await transactionP2016(pool, async writer => {
    await writer.query('LOCK TABLE conversation.realtime_event IN ROW EXCLUSIVE MODE');
    const result = await interleaveMigration(pool,databaseUrl,'apply','LOCK TABLE platform.schema_migration', async owner => {
      assert.equal((await owner.query('DELETE FROM platform.schema_migration WHERE migration_id=$1',[prerequisite])).rowCount,1);
    }, async () => {});
    assert.ok(result instanceof Error && result.message === message);
    await writer.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[REALTIME_STREAM_TAIL_MIGRATION_ID]);
    await assert.rejects(migrateRealtimeStreamTail({databaseUrl,mode:'apply'}), {message});
  });
  assert.equal(await readIndexOid(pool),null);
  assert.deepEqual(await readChecksums(pool),[]);
}

async function assertRollbackIdentity(pool: PostgresPool, databaseUrl: string) {
  await migrateRealtimeStreamTail({databaseUrl,mode:'apply'});
  const receipts = await readChecksums(pool);
  const original = await readIndexOid(pool);
  assert.ok(original && receipts.length === 1);
  await pool.query(`CREATE TABLE conversation.fixture_078_keys (key text NOT NULL);
    CREATE UNIQUE INDEX fixture_078_unique ON conversation.fixture_078_keys (key);
    INSERT INTO conversation.fixture_078_keys VALUES ('（合成）')`);
  const foreign = (await pool.query<{oid:number}>("SELECT 'conversation.fixture_078_unique'::regclass::oid AS oid")).rows[0]?.oid;
  assert.ok(foreign && foreign !== original);
  const result = await interleaveMigration(pool,databaseUrl,'rollback',`ALTER INDEX ${indexName} RENAME TO rollback_078_`,
    owner => owner.query(`ALTER INDEX ${indexName} RENAME TO fixture_078_original;
      ALTER INDEX conversation.fixture_078_unique RENAME TO conversation_realtime_stream_tail_idx`), async () => {});
  assert.ok(result instanceof Error && result.message === 'REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
  assert.equal(await readIndexOid(pool),foreign);
  assert.equal((await pool.query("SELECT 'conversation.fixture_078_original'::regclass::oid AS oid")).rows[0]?.oid,original);
  await assert.rejects(pool.query("INSERT INTO conversation.fixture_078_keys VALUES ('（合成）')"),{code:'23505'});
  assert.deepEqual(await readChecksums(pool),receipts);
  await assertReleaseReady(pool,false);
}

async function assertSnapshotTransition(pool: PostgresPool, databaseUrl: string, mode: 'check'|'apply') {
  await migrateRealtimeStreamTail({databaseUrl,mode:'apply'});
  await pool.query(`DROP INDEX ${indexName};
    ALTER TABLE platform.schema_migration RENAME TO fixture_078_receipts;
    CREATE VIEW platform.schema_migration AS SELECT receipt.* FROM platform.fixture_078_receipts receipt
      WHERE CASE WHEN receipt.migration_id='078_realtime_stream_tail'
        THEN (SELECT count(*) FROM pg_advisory_xact_lock(780042))=1 ELSE true END`);
  const receiptCount = async () => (await pool.query('SELECT 1 FROM platform.fixture_078_receipts WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID])).rowCount;
  assert.equal(await receiptCount(),1);
  await assertReleaseReady(pool,false);
  const result = await interleaveMigration(pool,databaseUrl,mode,'SELECT checksum_sha256,',
    owner => owner.query('SELECT pg_advisory_xact_lock(780042)'), async owner => {
      await owner.query(createTailIndex);
      assert.equal((await owner.query('DELETE FROM platform.fixture_078_receipts WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID])).rowCount,1);
    });
  assert.ok(result instanceof Error && result.message === 'REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
  assert.ok(await readIndexOid(pool));
  assert.equal(await receiptCount(),0);
  await assertReleaseReady(pool,false);
}

async function assertDuplicateReceipts(pool: PostgresPool, databaseUrl: string, valid: string) {
  const oid = await readIndexOid(pool);
  assert.ok(oid);
  await pool.query('ALTER TABLE platform.schema_migration DROP CONSTRAINT schema_migration_pkey');
  const replaceReceipts = (checksums:string[]) => transactionP2016(pool, async tx => {
    await tx.query('DELETE FROM platform.schema_migration WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID]);
    await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch)
      INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms)
      SELECT $1,checksum,platform.local_from_epoch_ms(epoch),epoch FROM unnest($2::text[]) WITH ORDINALITY AS copies(checksum,pos),stamp ORDER BY pos`,
    [REALTIME_STREAM_TAIL_MIGRATION_ID,checksums]);
  });
  const bad = '0'.repeat(64);
  for (const copies of [[valid,bad], [bad,valid], [valid,valid]]) {
    await replaceReceipts(copies);
    await assertReleaseReady(pool,false);
    for (const mode of ['check','apply','rollback'] as const) {
      await assert.rejects(migrateRealtimeStreamTail({databaseUrl,mode}), /REALTIME_STREAM_TAIL_SCHEMA_DRIFT/u);
    }
    assert.deepEqual(await readChecksums(pool), copies);
    assert.equal(await readIndexOid(pool), oid);
  }
  await replaceReceipts([valid]);
  await pool.query('ALTER TABLE platform.schema_migration ADD PRIMARY KEY (migration_id)');
}

test('078 functional: populated predecessor, exact index, replay, rollback and retention floor（合成）', context => isolated(async (pool, databaseUrl) => {
  const migrate = (mode: 'apply' | 'rollback' | 'check') => migrateRealtimeStreamTail({databaseUrl, mode});
  const append = (ordinal: number) => transactionP2016(pool, transaction => appendRealtimeEvent({transaction, command: fixtureCommand(ordinal)}));
  assert.equal((await migrate('check')).status, 'PENDING');
  await assertReleaseReady(pool,false);
  await assertConcurrentCollision(pool, databaseUrl);
  await append(1);
  const original = await tail(pool);
  assert.ok(original);
  await context.test('first apply captures receipt time after the event SHARE wait and before CREATE INDEX（合成）', async () => {
    await transactionP2016(pool, async nameBlocker => {
      await nameBlocker.query(`CREATE TABLE ${indexName} ()`);
      const result = await interleaveMigration(pool,databaseUrl,'apply','LOCK TABLE conversation.realtime_event IN SHARE MODE',
        owner => owner.query('LOCK TABLE conversation.realtime_event IN ROW EXCLUSIVE MODE'),
        owner => owner.query('ALTER FUNCTION platform.physical_epoch_ms() RENAME TO fixture_078_epoch_ms'));
      try {
        assert.ok(result instanceof Error);
        assert.equal('code' in result && result.code,'42883',result.message);
        assert.match(result.message,/platform\.physical_epoch_ms\(\)/u);
      } finally {
        await pool.query('ALTER FUNCTION platform.fixture_078_epoch_ms() RENAME TO physical_epoch_ms');
      }
      await nameBlocker.query(`DROP TABLE ${indexName}`);
    });
    assert.equal(await readIndexOid(pool),null);
    assert.deepEqual(await readChecksums(pool),[]);
  });
  assert.equal((await migrate('apply')).status, 'APPLIED');
  assert.deepEqual(await tail(pool), original);
  await context.test('repeat apply rejects a prerequisite removed during the advisory wait（合成）', async () => {
    const result = await interleaveMigration(pool,databaseUrl,'apply','SELECT pg_advisory_xact_lock(',
      owner => owner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[REALTIME_STREAM_TAIL_MIGRATION_ID]),
      owner => owner.query('ALTER FUNCTION platform.physical_epoch_ms() RENAME TO fixture_078_epoch_ms'));
    try {
      assert.ok(result instanceof Error, 'expected prerequisite error, got '+JSON.stringify(result));
      assert.equal(result.message,'REALTIME_STREAM_TAIL_PREREQUISITE_MISSING:platform.physical_epoch_ms()');
    } finally {
      await pool.query('ALTER FUNCTION platform.fixture_078_epoch_ms() RENAME TO physical_epoch_ms');
    }
  });
  assert.equal((await migrate('apply')).status, 'NOOP_ALREADY_APPLIED');
  assert.equal((await migrate('check')).status, 'NOOP_ALREADY_APPLIED');
  assert.deepEqual(await applyRealtimeEventLogMigration({pool}), {status:'LEGACY_MIGRATION_SUPERSEDED'});
  await assertReleaseReady(pool,true);
  await transactionP2016(pool, async transaction => {
    await transaction.query('SET LOCAL enable_seqscan=off');
    const plan = JSON.stringify((await transaction.query('EXPLAIN (COSTS OFF, FORMAT JSON) ' + REALTIME_STREAM_TAIL_SQL, [REALTIME_STREAM_NAME])).rows);
    assert.match(plan, /"Index Name":"conversation_realtime_stream_tail_idx"/u);
    assert.doesNotMatch(plan, /"Node Type":"(?:Incremental )?Sort"/u);
  });
  assert.deepEqual((await Promise.all([append(1), append(1)])).map(result => [result.status, result.event_id]),
    [['REPLAYED', original.event_id], ['REPLAYED', original.event_id]]);
  assert.deepEqual(await tail(pool), original);
  const publish = (ordinal: number) => transactionP2016(pool, transaction => appendP2016Realtime({transaction, command: fixtureCommand(ordinal)}));
  const race = await Promise.all([publish(2), publish(2)]);
  assert.deepEqual(race.map(result => result.status).sort(), ['INSERTED','REPLAYED']);
  const head = await tail(pool);
  assert.ok(head && BigInt(head.event_id) > BigInt(original.event_id));
  assert.equal(head.occurred_at, original.occurred_at);
  assert.ok(race.every(result => 'event_id' in result && result.event_id === head.event_id));
  assert.deepEqual((await Promise.all([publish(1), publish(1)])).map(result => 'event_id' in result && [result.status, result.event_id]),
    [['REPLAYED', original.event_id], ['REPLAYED', original.event_id]]);
  assert.deepEqual(await tail(pool), head);
  await assert.rejects(transactionP2016(pool, transaction => appendP2016Realtime({transaction,
    command: {...fixtureCommand(2), payload: {state:'（合成）冲突', ordinal:2}}})), {code:'P2_016_REALTIME_SOURCE_CONFLICT'});
  const old = fixtureCommand(3, '2089-01-01 00:00:00', '2089-01-02 00:00:00');
  await assert.rejects(transactionP2016(pool, transaction => appendRealtimeEvent({transaction, command: old})), {code:'CONVERSATION_REALTIME_EVENT_INVALID'});
  assert.equal((await transactionP2016(pool, transaction => appendP2016Realtime({transaction, command: old}))).status, 'EXPIRED_SOURCE');
  await assert.rejects(transactionP2016(pool, async transaction => {
    assert.equal((await appendRealtimeEvent({transaction, command: fixtureCommand(4)})).status, 'INSERTED');
    throw Error('SYNTHETIC_ROLLBACK');
  }), /SYNTHETIC_ROLLBACK/u);
  assert.deepEqual(await tail(pool), head);
  const cleanup = () => cleanupRealtimeRetention({pool, authorized:true, limit:1, now_epoch_ms:'4000000000000'});
  await cleanup();
  assert.deepEqual(await tail(pool), head);
  await cleanup();
  assert.equal(await tail(pool), undefined);
  const window = await getRealtimeReplayWindow({pool});
  assert.equal(window.retention_floor_event_id, head.event_id);
  assert.equal(window.high_watermark_event_id, head.event_id);
  const next = await transactionP2016(pool, transaction => appendRealtimeEvent({transaction,
    command:fixtureCommand(5, '2089-01-01 00:00:00', '2089-01-02 00:00:00')}));
  assert.ok(BigInt(next.event_id) > BigInt(head.event_id));
  assert.equal((await tail(pool))?.occurred_at, '2089-01-01 00:00:00');
  await pool.query(`DROP INDEX ${indexName}`);
  await assert.rejects(migrate('check'), /REALTIME_STREAM_TAIL_SCHEMA_DRIFT/u);
  await assertReleaseReady(pool,false);
  await pool.query('CREATE INDEX conversation_realtime_stream_tail_idx ON conversation.realtime_event(stream_name,occurred_at DESC,event_id ASC)');
  await assert.rejects(migrate('apply'), /REALTIME_STREAM_TAIL_SCHEMA_DRIFT/u);
  await assertReleaseReady(pool,false);
  await pool.query(`DROP INDEX ${indexName}`);
  await pool.query(createTailIndex);
  await assertReleaseReady(pool,true);
  const hiddenId = REALTIME_STREAM_TAIL_MIGRATION_ID + '_synthetic';
  await pool.query('UPDATE platform.schema_migration SET migration_id=$2 WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID,hiddenId]);
  await assertReleaseReady(pool,false);
  await pool.query('UPDATE platform.schema_migration SET migration_id=$2 WHERE migration_id=$1',[hiddenId,REALTIME_STREAM_TAIL_MIGRATION_ID]);
  const marker = (await pool.query<{checksum_sha256:string}>('SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID])).rows[0];
  assert.ok(marker);
  await pool.query("UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id=$1",[REALTIME_STREAM_TAIL_MIGRATION_ID]);
  await assertReleaseReady(pool,false);
  await pool.query('UPDATE platform.schema_migration SET checksum_sha256=$2 WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID,marker.checksum_sha256]);
  await assertDuplicateReceipts(pool, databaseUrl, marker.checksum_sha256);
  await assertReleaseReady(pool,true);
  assert.equal((await migrate('rollback')).status, 'ROLLED_BACK');
  assert.equal((await migrate('check')).status, 'PENDING');
  await context.test('missing 022 before apply or during ledger wait never locks out event writers（合成）', () => isolated(assertApplyPrerequisite));
  await context.test('rollback verifies the locked index OID after a concurrent rename（合成）', () => isolated(assertRollbackIdentity));
  await context.test('check and apply cannot combine a former receipt with a later index（合成）', async () => {
    for (const mode of ['check','apply'] as const) await isolated((testPool,url) => assertSnapshotTransition(testPool,url,mode));
  });
  await context.test('read-only repeatable read does not combine a former receipt with a renamed index（合成）', async () => {
    assert.equal((await migrate('apply')).status,'APPLIED');
    const original = await readIndexOid(pool);
    assert.ok(original);
    await pool.query(`ALTER INDEX ${indexName} RENAME TO fixture_078_spare`);
    assert.equal(await realtimeStreamTailSchemaReady(pool),false);
    await transactionP2016(pool, async reader => {
      await reader.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const receipt = () => reader.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID]);
      assert.equal((await receipt()).rowCount,1);
      await transactionP2016(pool, async writer => {
        await writer.query('ALTER INDEX conversation.fixture_078_spare RENAME TO conversation_realtime_stream_tail_idx');
        assert.equal((await writer.query('DELETE FROM platform.schema_migration WHERE migration_id=$1',[REALTIME_STREAM_TAIL_MIGRATION_ID])).rowCount,1);
      });
      assert.equal((await receipt()).rowCount,1);
      assert.equal(await realtimeStreamTailSchemaReady(reader),false);
    });
    assert.equal(await readIndexOid(pool),original);
    assert.deepEqual(await readChecksums(pool),[]);
    assert.equal(await realtimeStreamTailSchemaReady(pool),false);
  });
}));

test('078 functional: replay follows current stored source fields, not a stale digest（合成）', () => isolated(async (pool, databaseUrl) => {
  await migrateRealtimeStreamTail({databaseUrl,mode:'apply'});
  const command = {...fixtureCommand(1), payload:{nested:[{state:'（合成）',count:2}]}};
  const publish = (input:unknown) => transactionP2016(pool, transaction => appendP2016Realtime({transaction,command:input}));
  const inserted = await publish(command);
  assert.equal(inserted.status,'INSERTED');
  const head = await tail(pool);
  assert.ok(head);
  const conflict = {code:'P2_016_REALTIME_SOURCE_CONFLICT',status:409};
  await pool.query("UPDATE conversation.realtime_event SET publisher_version='2' WHERE event_id=$1",[head.event_id]);
  await assert.rejects(publish(command),conflict);
  const matching = {...command,publisher_version:'2',payload:{nested:[{count:2,state:'（合成）'}]}};
  const replay = await publish({...matching,occurred_at:'2089-01-01 00:00:00',expires_at:'2089-01-02 00:00:00'});
  assert.ok(replay.status==='REPLAYED' && replay.event_id===head.event_id);
  for (const change of [{payload:{nested:[{count:3,state:'（合成）'}]}}, {aggregate_version:'42'}, {visibility_scope:'RESTRICTED_ADMIN'}]) {
    await assert.rejects(publish({...matching,...change}),conflict);
  }
  assert.deepEqual(await tail(pool),head);
  assert.equal((await pool.query('SELECT count(*)::int AS total FROM conversation.realtime_event')).rows[0]?.total,1);
}));

test('078 functional: 20 independent writers serialize gap-free distinct inserts（合成）', () => isolated(async (pool,url) => {
  await writers(pool, url, insertWriter);
}));
