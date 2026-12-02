import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { fileURLToPath } from 'node:url';
import { parseRoleTimeoutArgs } from '../app/server/scripts/db-role-timeouts.mjs';
import { migrationConnection, type LocalMigrationDatabase } from '../app/server/scripts/migration-database.mjs';
import { maintenanceLocalSql } from '../app/server/src/platform/postgres-maintenance.mjs';
import { createPostgresPool, type PostgresPool, type PostgresTransaction } from '../app/server/src/platform/postgres-pool.mjs';
import { reprojectArch005TimeHashes } from '../app/server/scripts/arch-005-reproject-time-hashes.mjs';
import { G2_ROOT } from '../app/server/src/p2-g2-candidate.mjs';
import { addInboxSession } from './helpers/conversation-inbox-fixture.mjs';
import { appendT22Item } from './helpers/wbint-t22-fixture.mjs';
import { insertP2003MinimalEvents } from './helpers/p2-003-realtime-fixtures.mjs';
import { applyThrough022, withP2015IsolatedDatabase } from './helpers/p2-015-postgres-harness.mjs';

const names = ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout'];
const targets = ['5s', '3s', '30s'];
const prefix = 'ticket_card42b_s2a';

interface Fixture {
  pool: PostgresPool;
  databaseName: string;
  databaseUrl: string;
  databaseConnection: LocalMigrationDatabase;
}

async function withRole(run: (fixture: Fixture, role: string, password: string) => Promise<void>) {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL, namePrefix: prefix + '_', purpose: 'role', max: 1,
    run: async (fixture: Fixture) => {
      assert.ok(fixture.databaseName.startsWith(prefix + '_role_'));
      const version = await fixture.pool.query<{ version: number }>("SELECT current_setting('server_version_num')::int AS version");
      assert.equal(Math.floor(Number(version.rows[0]?.version) / 10_000), 18);
      const role = prefix + '_"（合成）' + randomUUID().slice(0, 12);
      const quoted = '"' + role.replaceAll('"', '""') + '"';
      const password = randomBytes(24).toString('hex');
      await fixture.pool.query(`CREATE ROLE ${quoted} LOGIN PASSWORD '${password}'`);
      try {
        await run(fixture, role, password);
      } finally {
        await fixture.pool.query(`DROP ROLE ${quoted}`);
        assert.equal((await fixture.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount, 0);
      }
    },
  });
}

function cli(databaseUrl: string, role: string, args: string[], expected?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, PILOT_DATABASE_URL: databaseUrl };
  if (expected === undefined) delete env.WORKBENCH_EXPECTED_DATABASE;
  else env.WORKBENCH_EXPECTED_DATABASE = expected;
  const script = fileURLToPath(new URL('../app/server/scripts/db-role-timeouts.mjs', import.meta.url));
  return spawnSync(process.execPath, [script, '--role', role, ...args], { env, encoding: 'utf8' });
}

function assertReport(result: ReturnType<typeof cli>, fixture: Fixture, role: string, mode: 'check' | 'apply',
                      current: readonly (string | null)[], matches: readonly boolean[]) {
  const ok = matches.every(Boolean);
  assert.equal(result.status, ok ? 0 : 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { mode, role, database: fixture.databaseName, ok,
    settings: names.map((name, index) => ({ name, target: targets[index], current: current[index], matches: matches[index] })),
  });
}

test('role CLI requires one role and accepts at most one mode', () => {
  assert.deepEqual(parseRoleTimeoutArgs(['--role', 'app']), { role: 'app', mode: 'check' });
  for (const args of [[], ['--apply'], ['--role'], ['--role', '--check'], ['--role', 'app', '--role', 'staff'],
    ['--role', 'app', '--apply', '--check'], ['--role', 'app', '--reset'], ['--role', 'line\nbreak'],
    ['--role', 'x'.repeat(64)], ['--role', '库'.repeat(22)]]) {
    assert.throws(() => parseRoleTimeoutArgs(args), /DB_ROLE_TIMEOUT_/u);
  }
});

test('role CLI checks read-only, guards apply, and compares PostgreSQL timeout units', async () => {
  await withRole(async (fixture, role) => {
    const { pool, databaseName, databaseUrl } = fixture;
    const readOnly = new URL(databaseUrl);
    readOnly.searchParams.set('options', '-c default_transaction_read_only=on');
    const alter = `ALTER ROLE "${role.replaceAll('"', '""')}" IN DATABASE "${databaseName}" SET`;
    await pool.query(`${alter} work_mem = '8MB'`);
    const catalog = async () => (await pool.query(
      `SELECT d.datname, s.setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole
        LEFT JOIN pg_database d ON d.oid=s.setdatabase WHERE r.rolname::text=$1`, [role])).rows;
    const before = [{ datname: databaseName, setconfig: ['work_mem=8MB'] }];
    assertReport(cli(readOnly.href, role, []), fixture, role, 'check', [null, null, null], [false, false, false]);
    for (const [expected, error] of [[undefined, 'REQUIRED'], [databaseName + '_wrong', 'MISMATCH']] as const) {
      const refused = cli(databaseUrl, role, ['--apply'], expected);
      assert.equal(refused.status, 1);
      assert.equal(refused.stderr.trim(), 'WORKBENCH_EXPECTED_DATABASE_' + error);
    }
    assert.deepEqual(await catalog(), before);
    const absent = cli(readOnly.href, role + '_absent', []);
    assert.equal(absent.status, 1);
    assert.equal(absent.stderr.trim(), 'DB_ROLE_NOT_FOUND');

    const all = [true, true, true];
    assertReport(cli(databaseUrl, role, ['--apply'], databaseName), fixture, role, 'apply', targets, all);
    assertReport(cli(readOnly.href, role, ['--check']), fixture, role, 'check', targets, all);
    assert.deepEqual(await catalog(), [{ datname: databaseName,
      setconfig: ['work_mem=8MB', ...names.map((name, index) => name + '=' + targets[index])],
    }]);
    for (const [values, matches] of [
      [['5000', '3000ms', '30 s'], all],
      [['5000ms', '3 s', '30000'], all],
      [['5 s', '3000', '30000ms'], all],
      [['4999ms', '0', '3s'], [false, false, false]],
    ] as const) {
      for (const [index, value] of values.entries()) await pool.query(`${alter} ${names[index]} = '${value}'`);
      const original = await catalog();
      assertReport(cli(readOnly.href, role, []), fixture, role, 'check', values, matches);
      assert.deepEqual(await catalog(), original);
    }
  });
});

async function budgets(tx: PostgresTransaction) {
  return (await tx.query(`SELECT session_user AS login, current_setting('statement_timeout') AS statement,
    current_setting('lock_timeout') AS lock, current_setting('idle_in_transaction_session_timeout') AS idle`)).rows[0];
}

test('new application and maintenance logins use their own budgets on the same configured role', async () => {
  await withRole(async (fixture, role, password) => {
    assertReport(cli(fixture.databaseUrl, role, ['--apply'], fixture.databaseName), fixture, role, 'apply', targets, [true, true, true]);
    const login = { ...fixture.databaseConnection, user: role, password };
    const loginUrl = new URL(fixture.databaseUrl);
    loginUrl.username = role;
    loginUrl.password = password;
    const normal = { login: role, statement: '5s', lock: '3s', idle: '30s' };
    const maintenance = { ...normal, statement: '0', lock: '30s' };
    for (const config of [migrationConnection(login), migrationConnection(loginUrl.href)]) {
      const pool = createPostgresPool({ ...config, max: 1 });
      try {
        assert.deepEqual(await budgets(pool), maintenance);
        const client = await pool.connect();
        try {
          await client.query("BEGIN; SET LOCAL statement_timeout = '60s'; SET LOCAL lock_timeout = '5s'");
          assert.deepEqual(await budgets(client), { ...maintenance, statement: '1min', lock: '5s' });
          await client.query('ROLLBACK');
          assert.deepEqual(await budgets(client), maintenance);
        } finally {
          client.release(true);
        }
      } finally {
        await pool.end();
      }
    }
    const application = createPostgresPool({ ...login, max: 1 });
    try {
      const client = await application.connect();
      try {
        assert.deepEqual(await budgets(client), normal);
        await client.query('BEGIN READ ONLY');
        await client.query(maintenanceLocalSql);
        assert.deepEqual(await budgets(client), maintenance);
        await client.query('COMMIT');
        assert.deepEqual(await budgets(client), normal);
      } finally {
        client.release(true);
      }
    } finally {
      await application.end();
    }
  });
});

test('ARCH-005 reads matching timeline and realtime hashes in batches under a shortened idle guard', async t => {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL, namePrefix: prefix + '_', purpose: 'hash', max: 1,
    run: async ({ pool, databaseUrl }: Fixture) => {
      await applyThrough022(pool);
      const text = '投影哈希复核（合成）';
      const session = await addInboxSession(pool, { reporter: 's2a-hash-fixture', group: null, text });
      const count = 513;
      for (let sequence = 2; sequence <= count; sequence++) await appendT22Item(pool, session.id, sequence, text);
      await pool.query(`INSERT INTO conversation.item_source_binding (
        projector_name, projector_version, source_stream, source_type, source_id, projection_variant,
        session_id, item_id, source_hash, canonical_order_key)
        SELECT 'CONVERSATION_TIMELINE', 'P2-G1.1', 'CHANNEL_MESSAGE_INBOX', source_type, source_id, projection_variant,
               session_id, id, content_hash, canonical_order_key FROM conversation.item WHERE session_id=$1`, [session.id]);
      await insertP2003MinimalEvents({ pool, count, sessionId: session.id });

      const target = new URL(databaseUrl);
      target.searchParams.set('options', '-c idle_in_transaction_session_timeout=500ms');
      const run = async () => {
        const options = { databaseUrl: target.href, approved: true };
        const report = await reprojectArch005TimeHashes(options);
        await unlink(join(G2_ROOT, 'evidence', `arch-005-time-reprojection-${report.run_id}.json`));
        assert.equal(report.timeline_projection_rows, count);
        assert.equal(report.realtime_projection_rows, count);
        return report;
      };
      const repaired = await run();
      assert.equal(repaired.timeline_projection_rows_rehashed, count);
      assert.equal(repaired.realtime_projection_rows_rehashed, count);

      // Observe the real driver results on the all-matching pass. The test must
      // still catch an unbounded scan on machines fast enough to beat the guard.
      const queries = t.mock.method(Client.prototype, 'query');
      const replay = await run();
      const calls = queries.mock.calls;
      queries.mock.restore();
      assert.equal(replay.timeline_projection_rows_rehashed, 0);
      assert.equal(replay.realtime_projection_rows_rehashed, 0);
      assert.equal(replay.realtime_events_resequenced, 0);
      assert.equal(replay.timeline_hash_digest_before, repaired.timeline_hash_digest_after);
      assert.equal(replay.timeline_hash_digest_after, repaired.timeline_hash_digest_after);
      assert.equal(replay.realtime_hash_digest_before, repaired.realtime_hash_digest_after);
      assert.equal(replay.realtime_hash_digest_after, repaired.realtime_hash_digest_after);
      const batches: Record<'timeline' | 'realtime', number[]> = { timeline: [], realtime: [] };
      for (const call of calls) {
        const result: unknown = await call.result;
        if (!result || typeof result !== 'object' || !('rows' in result) || !Array.isArray(result.rows)) continue;
        const first: unknown = result.rows[0];
        if (!first || typeof first !== 'object') continue;
        if ('content_hash' in first) batches.timeline.push(result.rows.length);
        if ('event_hash' in first) batches.realtime.push(result.rows.length);
      }
      for (const [scan, sizes] of Object.entries(batches)) {
        assert.equal(sizes.reduce((sum, size) => sum + size, 0), count, scan);
        assert.ok(sizes.length > 1 && Math.max(...sizes) <= 64, scan + ' must fetch bounded batches');
      }
    },
  });
});
