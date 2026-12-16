import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { applyThrough022, withP2015IsolatedDatabase } from './helpers/p2-015-postgres-harness.mjs';
import { applyFullReleaseSchema } from './helpers/full-schema-migrations.mjs';
import { captureBackupSnapshot } from '../app/server/scripts/backup-snapshot.mjs';
import {
  buildPgConnectionArgs,
  parseBackupRestoreArgs,
  persistDrillResult,
  runBackupRestoreDrill,
} from '../app/server/scripts/p1-011-backup-restore.mjs';
import { createPilotAlertRegistry, createPilotOperationsService } from '../app/server/src/p1-011-pilot-operations-baseline.mjs';

const root = resolve(import.meta.dirname, '..');
const script = resolve(root, 'app/server/scripts/p1-011-backup-restore.mjs');

test('P1-011 parses only explicit backup drill modes and keeps credentials out of utility arguments', () => {
  assert.deepEqual(parseBackupRestoreArgs([]), { mode: 'check' });
  assert.deepEqual(parseBackupRestoreArgs(['--drill']), { mode: 'drill' });
  assert.throws(() => parseBackupRestoreArgs(['--drill', '--verbose']), /P1_011_BACKUP_ARGS/u);

  const connection = buildPgConnectionArgs('postgresql://pilot-user:database-secret@127.0.0.1:5432/pilot_ticket_core');
  const serialized = JSON.stringify(connection.args);
  assert.equal(serialized.includes('database-secret'), false);
  assert.deepEqual(connection.args, [
    '--host', '127.0.0.1',
    '--port', '5432',
    '--username', 'pilot-user',
    '--dbname', 'pilot_ticket_core',
  ]);
});

test('backup retains the caller’s IPv6 host address and native localhost resolution',()=>{
  const previous=process.env.PGHOSTADDR;
  try{
    process.env.PGHOSTADDR='::1';
    const connection=buildPgConnectionArgs('postgresql://pilot:synthetic@localhost:5432/pilot');
    for(const args of [connection.args,connection.common_args,connection.argsForDatabase('restored')])
      assert.equal(args[args.indexOf('--host')+1],'localhost');
    const env=connection.environmentFor({PGHOST:'localhost',PGHOSTADDR:'::1',PGSSLMODE:'verify-full'});
    assert.equal(env.PGHOST,'localhost');assert.equal(env.PGHOSTADDR,'::1');assert.equal(env.PGSSLMODE,'verify-full');
    assert.equal(connection.environmentFor({}).PGHOSTADDR,undefined);
    const ipv6=buildPgConnectionArgs('postgresql://pilot:synthetic@[::1]:5432/pilot');
    assert.equal(ipv6.args[1],'::1');
    assert.equal(ipv6.poolConfigFor('restored').host,'::1');
    const options=connection.poolConfigFor('restored');
    assert.equal(options.host,'localhost');assert.ok(!Object.hasOwn(options,'stream'));
  }finally{
    if(previous===undefined)delete process.env.PGHOSTADDR;else process.env.PGHOSTADDR=previous;
  }
});

test('P1-011 backup check validates controls without writing credential or encryption-key values', () => {
  const backupKey = randomBytes(32).toString('base64');
  const result = spawnSync(process.execPath, [script, '--check'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PILOT_DATABASE_URL: 'postgresql://pilot-user:database-secret@127.0.0.1:5432/pilot_ticket_core',
      PILOT_BACKUP_ENCRYPTION_KEY: backupKey,
      PILOT_BACKUP_ENCRYPTION_KEY_ID: 'pilot-backup-key-v1',
      PILOT_BACKUP_RETENTION_DAYS: '30',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const output = `${result.stdout}${result.stderr}`;
  assert.equal(output.includes('database-secret'), false);
  assert.equal(output.includes(backupKey), false);
  assert.match(output, /p1_011_backup_restore_ready/u);
});

test('P1-011 emits a fixed restore alert and failure context when a drill cannot start', async () => {
  const backupKey = randomBytes(32).toString('base64');
  const alerts = createPilotAlertRegistry();
  await assert.rejects(
    () => runBackupRestoreDrill({
      alerts,
      env: {
        ...process.env,
        PILOT_DATABASE_URL: 'postgresql://pilot-user:database-secret@127.0.0.1:5432/pilot_ticket_core',
        PILOT_BACKUP_ENCRYPTION_KEY: backupKey,
        PILOT_BACKUP_ENCRYPTION_KEY_ID: 'pilot-backup-key-v1',
        PILOT_BACKUP_RETENTION_DAYS: '30',
        PILOT_BACKUP_RESTORE_DRILL_APPROVED: 'true',
        PILOT_PG_BIN: resolve(root, 'tests', 'fixtures', 'p1-011-missing-pg-bin'),
      },
    }),
    (error) => {
      assert.equal(error.code, 'P1_011_BACKUP_COMMAND_FAILED');
      assert.equal(error.p1_011_drill.backup_checkpoint, null);
      assert.match(error.p1_011_drill.restore_id, /^restore-[a-f0-9-]+$/u);
      return true;
    },
  );
  assert.deepEqual(alerts.snapshot().map((alert) => alert.code), ['PILOT_RESTORE_DRILL_FAILED']);
  assert.equal(JSON.stringify(alerts.snapshot()).includes('database-secret'), false);
  assert.equal(JSON.stringify(alerts.snapshot()).includes(backupKey), false);
});

test('an unapproved CLI drill refuses before attempting a connection or migration', () => {
  const result = spawnSync(process.execPath, [script, '--drill'], {
    cwd: root, encoding: 'utf8',
    env: {
      ...process.env, PILOT_DATABASE_URL: 'postgresql://pilot:synthetic@127.0.0.1:1/pilot',
      PILOT_BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      PILOT_BACKUP_ENCRYPTION_KEY_ID: 'lab', PILOT_BACKUP_RETENTION_DAYS: '3',
      PILOT_BACKUP_RESTORE_DRILL_APPROVED: 'false',
    },
  });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).error_code, 'P1_011_BACKUP_RESTORE_DRILL_APPROVAL_REQUIRED');
});

test('restore records and audit events use the outcome time, even without a linked checkpoint', async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL, purpose: 'drillclock',
    run: async ({ pool }) => {
      await applyThrough022(pool);
      let clock = new Date('2030-08-29T02:00:00Z');
      const operations = createPilotOperationsService({ pool, now: () => clock });
      const checkpoint = { backup_id: 'backup-clock', occurred_at: clock.toISOString() };
      await operations.recordBackupCheckpoint({
        backupId: checkpoint.backup_id, checksumSha256: 'a'.repeat(64), sizeBytes: 1,
        encryptionKeyId: 'lab', retentionUntil: new Date('2030-09-01T02:00:00Z'),
      });

      clock = new Date('2030-08-29T02:15:00Z');
      await persistDrillResult(operations, {
        ...checkpoint, status: 'SUCCEEDED', restore_id: 'restore-ok', verified_object_count: 13,
      });
      clock = new Date('2030-08-29T02:20:00Z');
      const failed = {
        occurred_at: checkpoint.occurred_at, backup_checkpoint: checkpoint, checkpoint_persisted: true,
        restore_id: 'restore-failed', failure_code: 'P1_011_RESTORE_CLEANUP_FAILED',
      };
      await persistDrillResult(operations, failed);
      clock = new Date('2030-08-29T02:25:00Z');
      await persistDrillResult(operations, {
        ...failed, restore_id: 'restore-fallback', backup_checkpoint: { backup_id: 'backup-missing' },
      });
      clock = new Date('2030-08-29T02:30:00Z');
      await persistDrillResult(operations, {
        occurred_at: checkpoint.occurred_at, backup_checkpoint: null, checkpoint_persisted: false,
        restore_id: 'restore-dump', failure_code: 'P1_011_BACKUP_COMMAND_FAILED',
      });

      const { rows } = await pool.query(`
        SELECT a.event_key, a.occurred_at::text, r.completed_at::text
        FROM operations.audit_event a
        LEFT JOIN operations.restore_drill r ON r.restore_id = a.metadata->>'restore_id'
        ORDER BY a.occurred_at`);
      assert.deepEqual(rows, [
        { event_key: 'backup:backup-clock', occurred_at: '2030-08-29 10:00:00', completed_at: null },
        { event_key: 'restore:restore-ok', occurred_at: '2030-08-29 10:15:00', completed_at: '2030-08-29 10:15:00' },
        { event_key: 'restore:restore-failed', occurred_at: '2030-08-29 10:20:00', completed_at: '2030-08-29 10:20:00' },
        { event_key: 'restore:restore-fallback', occurred_at: '2030-08-29 10:25:00', completed_at: null },
        { event_key: 'restore:restore-dump', occurred_at: '2030-08-29 10:30:00', completed_at: null },
      ]);
    },
  });
});

test('the drill compares all tables at the exported snapshot and audits a failed CLI dump', async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL, purpose: 'backup',
    run: async ({pool, databaseConnection, databaseUrl}) => {
      await applyFullReleaseSchema(databaseUrl, {include048Receipt: true});
      const config = {...databaseConnection, max: 1};
      const {rows: [expected]} = await pool.query(`
        SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE relkind IN ('r','p') AND nspname !~ '^pg_' AND nspname <> 'information_schema'`);
      assert.ok(expected.count > 13);
      await pool.query('CREATE TABLE public."Drill sample"(body text)');
      await pool.query("INSERT INTO public.\"Drill sample\" VALUES ('before')");
      const verify = await captureBackupSnapshot(config, async snapshot => {
        assert.ok(snapshot);
        await pool.query("UPDATE public.\"Drill sample\" SET body = 'after'");
      });
      await assert.rejects(verify(config), {code: 'P1_011_RESTORE_VERIFICATION_FAILED'});
      await pool.query("UPDATE public.\"Drill sample\" SET body = 'before'");
      assert.equal(await verify(config), expected.count + 1);
      await pool.query('DROP TABLE public."Drill sample"');
      await assert.rejects(verify(config), {code: 'P1_011_RESTORE_VERIFICATION_FAILED'});

      // A trust-authenticated local fixture may omit credentials. The CLI still
      // requires a password and the same loopback transport as the fixture.
      const cliUrl = new URL(databaseUrl);
      cliUrl.hostname = databaseConnection.hostaddr==='::1' ? '[::1]' : '127.0.0.1';
      if (!cliUrl.password) cliUrl.password = process.env.PGPASSWORD || 'synthetic';
      const env = {
        ...process.env, PILOT_DATABASE_URL: cliUrl.href,
        PILOT_BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        PILOT_BACKUP_ENCRYPTION_KEY_ID: 'lab', PILOT_BACKUP_RETENTION_DAYS: '3',
        PILOT_BACKUP_RESTORE_DRILL_APPROVED: 'true',
      };
      // Only the CLI subprocess gets a synthetic dump and a failing GCM tag write.
      const hook = 'data:text/javascript,' + encodeURIComponent(`
        import cp from 'node:child_process';
        import fs from 'node:fs/promises';
        import { syncBuiltinESMExports } from 'node:module';
        const { spawn } = cp;
        cp.spawn = (command, _args, options) => {
          if (command !== 'pg_dump') throw new Error('Unexpected utility');
          return spawn(process.execPath, ['-e', 'process.stdout.write("dump")'], options);
        };
        fs.appendFile = async () => {
          throw Object.assign(new Error('private write detail'), { code: process.env.TEST_WRITE_ERROR });
        };
        syncBuiltinESMExports();
      `);
      const commandFailed = 'P1_011_BACKUP_COMMAND_FAILED';
      const missingBin = resolve(root, 'tests', 'fixtures', 'p1-011-missing-pg-bin');
      for (const [writeError, expectedCode] of [
        [null, commandFailed],
        ['ENOSPC', 'ENOSPC'],
        ['invalid code', commandFailed],
      ]) {
        const flags = writeError ? ['--import', hook] : [];
        const result = spawnSync(process.execPath, [...flags, script, '--drill'], {
          cwd: root, encoding: 'utf8',
          env: { ...env, PILOT_PG_BIN: writeError ? '' : missingBin, TEST_WRITE_ERROR: writeError ?? '' },
        });
        assert.equal(result.status, 1);
        assert.doesNotMatch(result.stdout + result.stderr, /private write detail|invalid code/u);
        const outcome = JSON.parse(result.stdout);
        assert.equal(outcome.error_code, expectedCode);
        assert.equal(outcome.operations_failure_recorded, true);
      }
      const audit = await pool.query("SELECT metadata FROM operations.audit_event WHERE event_type='backup.restore_drill_failed'");
      assert.deepEqual(audit.rows.map(row => row.metadata.failure_code).sort(), ['ENOSPC', commandFailed, commandFailed]);
    },
  });
});
