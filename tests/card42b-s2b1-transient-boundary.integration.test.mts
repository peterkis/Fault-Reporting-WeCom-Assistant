import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Query, type Submittable } from 'pg';
import {
  createPostgresPool,
  type PostgresPool,
  type PostgresPoolClient,
  type PostgresQueryResult,
} from '../app/server/src/platform/postgres-pool.mjs';
import { hasTransientSqlState, isTransientStorageFailure } from '../app/server/src/platform/transient-storage-failure.mjs';
import { createPilotWorkbenchAuthorizationAdapter } from '../app/server/src/p2-006-workbench-authorization.mjs';
import { WORKBENCH_ERROR_CODES, WorkbenchError } from '../app/server/src/p2-006-workbench-query.mjs';
import {
  REALTIME_SSE_ERROR_CODES,
  RealtimeSseError,
  createRealtimeSseHandler,
} from '../app/server/src/p2-003-realtime-sse.mjs';
import {
  closeConversationWorkbenchServer,
  listenConversationWorkbenchServer,
} from '../app/server/src/p2-006-workbench-http.mjs';
import { createWeComWorkbenchAuthentication } from '../app/server/src/p2-016-workbench-wecom-auth.mjs';
import { createP2016Runtime, createSS010LimitedRuntime } from '../app/server/src/p2-016-runtime.mjs';
import { createP2012Runtime } from '../app/server/src/p2-012-workbench-assembly.mjs';
import { cursorP2016, decodeCursorP2016, transactionP2016 } from '../app/server/src/p2-016-domain-contracts.mjs';
import { requireWorkbenchSchemas } from '../app/server/src/workbench-schema-readiness.mjs';
import { withP2015IsolatedDatabase } from './helpers/p2-015-postgres-harness.mjs';
import { applyFullSchemaThrough078 } from './helpers/full-schema-migrations.mjs';
import { observeBlockedQuery } from './helpers/card42b-parent-prelock-timeout.mjs';

const DB_PREFIX = 'ticket_card42b_s2b1_';
const PUBLIC_ORIGIN = 'https://s2b1.local.invalid';
const CANONICAL_503 = { error: { code: WORKBENCH_ERROR_CODES.storageFailed, retryable: true } };

interface IsolatedFixture {
  pool: PostgresPool;
  databaseName: string;
  databaseUrl: string;
  databaseConnection: {
    host: string;
    port: number;
    user: string;
    password?: string;
    database: string;
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function readConnectionListenerCount(client: object, event: string): number {
  const connection: unknown = Reflect.get(client, 'connection');
  if (connection === null || typeof connection !== 'object') return 0;
  const listenerCount: unknown = Reflect.get(connection, 'listenerCount');
  if (typeof listenerCount !== 'function') return 0;
  const count: unknown = Reflect.apply(listenerCount, connection, [event]);
  return typeof count === 'number' ? count : 0;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function readSetCookie(headers: Headers, name: string): string {
  const cookies = headers.getSetCookie();
  const match = cookies.find((item) => item.startsWith(`${name}=`));
  assert.ok(match, `expected set-cookie ${name}`);
  return match.slice(name.length + 1).split(';', 1)[0] ?? '';
}

async function triggerReal57014(pool: PostgresPool): Promise<never> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '50ms'");
    await client.query('SELECT pg_sleep(1)');
    await client.query('COMMIT');
    throw new Error('EXPECTED_REAL_57014');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function runWithLockTimeout(pool: PostgresPool, sql: string, values: unknown[] | undefined, timeout: string): Promise<unknown> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${timeout}'`);
    const result = await client.query(sql, values);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

function installQueryInterceptor(
  pool: PostgresPool,
  intercept: (sql: string, values: unknown[] | undefined) => Promise<unknown> | undefined,
): () => void {
  const originalQuery = pool.query;
  const proxy = new Proxy(originalQuery, {
    apply(fn, _thisArg, args: unknown[]) {
      const first = args[0];
      const sql = typeof first === 'string'
        ? first
        : (first !== null && typeof first === 'object' && 'text' in first && typeof (first as { text?: unknown }).text === 'string'
          ? (first as { text: string }).text
          : null);
      const values = Array.isArray(args[1])
        ? args[1]
        : (first !== null && typeof first === 'object' && 'values' in first && Array.isArray((first as { values?: unknown }).values)
          ? (first as { values: unknown[] }).values
          : undefined);
      if (sql !== null && typeof args[1] !== 'function' && typeof args[2] !== 'function') {
        const replacement = intercept(sql, values);
        if (replacement !== undefined) return replacement;
      }
      return Reflect.apply(fn, pool, args);
    },
  });
  pool.query = proxy;
  return () => {
    pool.query = originalQuery;
  };
}

type SearchTxPhase = 'PHASE_1' | 'PHASE_2' | null;

function installClientQueryInterceptor(
  pool: PostgresPool,
  intercept: (sql: string, values: unknown[] | undefined, txPhase: SearchTxPhase) => Promise<unknown> | undefined,
): () => void {
  const originalConnect = pool.connect;
  pool.connect = (async (...args: unknown[]) => {
    const client = await Reflect.apply(originalConnect, pool, args) as PostgresPoolClient;
    if (client && typeof client.query === 'function') {
      const originalClientQuery = client.query;
      const originalClientRelease = client.release;
      let pendingMode: 'PHASE_1' | 'PHASE_2' | null = null;
      let txPhase: SearchTxPhase = null;
      client.query = new Proxy(originalClientQuery, {
        apply(fn, thisArg, queryArgs: unknown[]) {
          const first = queryArgs[0];
          const sql = typeof first === 'string'
            ? first
            : (first !== null && typeof first === 'object' && 'text' in first && typeof (first as { text?: unknown }).text === 'string'
              ? (first as { text: string }).text
              : null);
          const values = Array.isArray(queryArgs[1])
            ? queryArgs[1]
            : (first !== null && typeof first === 'object' && 'values' in first && Array.isArray((first as { values?: unknown }).values)
              ? (first as { values: unknown[] }).values
              : undefined);
          if (sql !== null && typeof queryArgs[1] !== 'function' && typeof queryArgs[2] !== 'function') {
            const trimmed = sql.trim().toUpperCase();
            if (trimmed === 'BEGIN' || trimmed.startsWith('BEGIN ') || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
              pendingMode = null;
              txPhase = null;
            } else if (trimmed === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') {
              pendingMode = 'PHASE_1';
            } else if (trimmed === 'SET TRANSACTION READ ONLY') {
              pendingMode = 'PHASE_2';
            } else if (trimmed === 'SET LOCAL JIT=OFF' && pendingMode !== null) {
              txPhase = pendingMode;
            }
            const replacement = intercept(sql, values, txPhase);
            if (replacement !== undefined) return replacement;
          }
          return Reflect.apply(fn, thisArg, queryArgs);
        },
      });
      if (typeof originalClientRelease === 'function') {
        client.release = ((...releaseArgs: unknown[]) => {
          client.query = originalClientQuery;
          client.release = originalClientRelease;
          return Reflect.apply(originalClientRelease, client, releaseArgs);
        }) as PostgresPoolClient['release'];
      }
    }
    return client;
  }) as PostgresPool['connect'];
  return () => {
    pool.connect = originalConnect;
  };
}

async function drainProjectionCoordinator(
  coordinator: { backlog(): Promise<Readonly<{ total: number }>>; runOnce(): Promise<unknown> },
): Promise<void> {
  for (let attempt = 0; attempt < 10 && (await coordinator.backlog()).total > 0; attempt += 1) {
    await coordinator.runOnce();
  }
  assert.equal((await coordinator.backlog()).total, 0, 'projection coordinator backlog must drain before healthy readiness check');
}

async function withFixtureIdleTimeoutRole(
  fixture: IsolatedFixture,
  run: (rolePool: PostgresPool) => Promise<void>,
): Promise<string> {
  const roleName = `${DB_PREFIX}role_${randomUUID().replaceAll('-', '_').slice(0, 12)}`;
  const quotedRole = `"${roleName}"`;
  const quotedDb = `"${fixture.databaseName}"`;
  const password = randomBytes(24).toString('hex');
  await fixture.pool.query(`CREATE ROLE ${quotedRole} LOGIN PASSWORD '${password}'`);
  let rolePool: PostgresPool | null = null;
  try {
    await fixture.pool.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${quotedRole}`);
    await fixture.pool.query(`ALTER ROLE ${quotedRole} IN DATABASE ${quotedDb} SET idle_in_transaction_session_timeout = '80ms'`);
    rolePool = createPostgresPool({
      ...fixture.databaseConnection,
      user: roleName,
      password,
      max: 1,
      connectionTimeoutMillis: 5_000,
      application_name: 's2b1_25p03_guard',
    });
    await run(rolePool);
    return roleName;
  } finally {
    await rolePool?.end();
    await fixture.pool.query(`REVOKE ALL PRIVILEGES ON DATABASE ${quotedDb} FROM ${quotedRole}`);
    await fixture.pool.query(`DROP ROLE IF EXISTS ${quotedRole}`);
    assert.equal((await fixture.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [roleName])).rowCount, 0);
  }
}

test('pool guard destroys checked-out clients on real PG18 25P03 and on direct 25P03 query failure', async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL,
    namePrefix: DB_PREFIX,
    purpose: 'pool25p03',
    max: 1,
    run: async (fixture: IsolatedFixture) => {
      assert.ok(fixture.databaseName.startsWith(DB_PREFIX));
      const version = await fixture.pool.query<{ version: number }>("SELECT current_setting('server_version_num')::int AS version");
      assert.equal(Math.floor(Number(version.rows[0]?.version) / 10_000), 18);

      // Setup failure at GRANT CONNECT must still drop the newly created login role cleanly.
      let grantFailedRole: string | null = null;
      const restoreGrant = installQueryInterceptor(fixture.pool, (sql) => {
        if (sql.startsWith('GRANT CONNECT ON DATABASE')) {
          const match = sql.match(/TO "([^"]+)"/u);
          grantFailedRole = match?.[1] ?? null;
          return Promise.reject(new Error('SYNTHETIC_GRANT_FAILURE'));
        }
        return undefined;
      });
      try {
        await assert.rejects(
          () => withFixtureIdleTimeoutRole(fixture, async () => { throw new Error('SHOULD_NOT_RUN'); }),
          /SYNTHETIC_GRANT_FAILURE/u,
        );
      } finally {
        restoreGrant();
      }
      assert.ok(grantFailedRole, 'expected GRANT CONNECT interceptor to observe created role');
      assert.equal((await fixture.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [grantFailedRole])).rowCount, 0);

      await withFixtureIdleTimeoutRole(fixture, async (rolePool) => {

        // 0. Healthy clients retain the same backend PID across all no-error release forms.
        let baselinePid: number;
        const healthyFirst = await rolePool.connect();
        try {
          const pid = (await healthyFirst.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          baselinePid = pid;
        } finally {
          healthyFirst.release();
        }
        for (const releaseArg of [undefined, false, null] as unknown[]) {
          const healthyNext = await rolePool.connect();
          try {
            const pid = (await healthyNext.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.equal(pid, baselinePid, `healthy client must retain backend PID across release(${String(releaseArg)})`);
          } finally {
            (healthyNext.release as (arg?: unknown) => void)(releaseArg);
          }
        }

        // 1. Real PG18 idle_in_transaction_session_timeout (25P03) terminates backend while checked out.
        let pid1: number;
        const first = await rolePool.connect();
        try {
          const pid = (await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          pid1 = pid;
          const terminated = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('EXPECTED_25P03_END_EVENT')), 5_000);
            timer.unref?.();
            first.once('end', () => {
              clearTimeout(timer);
              resolve();
            });
          });
          await first.query('BEGIN');
          await terminated;

          let caught: unknown;
          try {
            await first.query('SELECT 1');
          } catch (error) {
            caught = error;
          }
          assert.ok(caught, 'query on 25P03-terminated client must reject');
          assert.equal(isTransientStorageFailure(caught), true);
          assert.equal(hasTransientSqlState(caught, '25P03'), true);
        } finally {
          // Plain release() with no error argument must still destroy the poisoned client.
          first.release();
        }

        const second = await rolePool.connect();
        try {
          const healthy = await second.query<{ pid: number; ok: number }>('SELECT pg_backend_pid() AS pid, 1 AS ok');
          assert.equal(healthy.rows[0]?.ok, 1);
          assert.notEqual(healthy.rows[0]?.pid, pid1, 'next checkout must receive a fresh healthy backend');
        } finally {
          second.release();
        }

        // 2. Direct 25P03 rejection via Promise form destroys client on release(false), release(null), release(undefined).
        const raise25P03Sql = "DO $$ BEGIN RAISE EXCEPTION 'synthetic idle tx timeout' USING ERRCODE = '25P03'; END $$";
        for (const releaseArg of [false, null, undefined] as unknown[]) {
          let poisonedPid: number;
          const poisoned = await rolePool.connect();
          try {
            const pid = (await poisoned.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.ok(typeof pid === 'number');
            poisonedPid = pid;
            await assert.rejects(
              () => poisoned.query(raise25P03Sql),
              (error: unknown) => hasTransientSqlState(error, '25P03'),
            );
          } finally {
            (poisoned.release as (arg?: unknown) => void)(releaseArg);
          }

          const replacement = await rolePool.connect();
          try {
            const healthy = await replacement.query<{ pid: number; ok: number }>('SELECT pg_backend_pid() AS pid, 2 AS ok');
            assert.equal(healthy.rows[0]?.ok, 2);
            assert.notEqual(
              healthy.rows[0]?.pid,
              poisonedPid,
              `25P03 promise failure must destroy client on release(${String(releaseArg)})`,
            );
          } finally {
            replacement.release();
          }
        }

        // 3. Submittable event style (new pg.Query(sql)) destroys client on release() and release(false).
        for (const releaseArg of [undefined, false] as unknown[]) {
          let oldPid: number;
          const client = await rolePool.connect();
          try {
            const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.ok(typeof pid === 'number');
            oldPid = pid;
            const submittable = new Query(raise25P03Sql);
            const observedError = await new Promise<unknown>((resolve, reject) => {
              submittable.once('error', (error: unknown) => resolve(error));
              submittable.once('end', () => reject(new Error('EXPECTED_SUBMITTABLE_EVENT_25P03')));
              client.query(submittable);
            });
            assert.equal(hasTransientSqlState(observedError, '25P03'), true);
          } finally {
            if (releaseArg === undefined) client.release();
            else (client.release as (arg?: unknown) => void)(releaseArg);
          }

          const fresh = await rolePool.connect();
          try {
            const healthy = await fresh.query<{ pid: number; ok: number }>('SELECT pg_backend_pid() AS pid, 3 AS ok');
            assert.equal(healthy.rows[0]?.ok, 3);
            assert.notEqual(healthy.rows[0]?.pid, oldPid, 'Submittable event-style 25P03 must destroy client');
          } finally {
            fresh.release();
          }
        }

        // 4. Submittable preconfigured-callback style (new pg.Query(sql, cb)) destroys client on release(null).
        let cbOldPid: number;
        const cbClient = await rolePool.connect();
        try {
          const pid = (await cbClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          cbOldPid = pid;
          const cbError = await new Promise<unknown>((resolve, reject) => {
            const queryWithCallback = new Query(raise25P03Sql, (error: unknown) => {
              if (error) resolve(error);
              else reject(new Error('EXPECTED_SUBMITTABLE_CALLBACK_25P03'));
            });
            cbClient.query(queryWithCallback);
          });
          assert.equal(hasTransientSqlState(cbError, '25P03'), true);
        } finally {
          (cbClient.release as (arg?: unknown) => void)(null);
        }

        const cbFresh = await rolePool.connect();
        try {
          const healthy = await cbFresh.query<{ pid: number; ok: number }>('SELECT pg_backend_pid() AS pid, 4 AS ok');
          assert.equal(healthy.rows[0]?.ok, 4);
          assert.notEqual(healthy.rows[0]?.pid, cbOldPid, 'Submittable callback-style 25P03 must destroy client on release(null)');
        } finally {
          cbFresh.release();
        }

        // 5. Synchronous release() inside Submittable 'error' listener still destroys the backend (prependListener ordering).
        let syncRelPid: number;
        let syncReleased = false;
        const syncRelClient = await rolePool.connect();
        try {
          const pid = (await syncRelClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          syncRelPid = pid;
          const syncRelErr = await new Promise<unknown>((resolve, reject) => {
            const q = new Query(raise25P03Sql);
            q.once('error', (error: unknown) => {
              syncReleased = true;
              syncRelClient.release();
              resolve(error);
            });
            q.once('end', () => reject(new Error('EXPECTED_SYNC_RELEASE_25P03')));
            syncRelClient.query(q);
          });
          assert.equal(hasTransientSqlState(syncRelErr, '25P03'), true);
        } finally {
          if (!syncReleased) syncRelClient.release();
        }
        const syncRelFresh = await rolePool.connect();
        try {
          const healthy = await syncRelFresh.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          assert.notEqual(healthy.rows[0]?.pid, syncRelPid, 'sync release inside error event must still destroy client');
        } finally {
          syncRelFresh.release();
        }

        // 6. R-B: Submittable with read-only handleError returns its rows without TypeError or mutation.
        const roClient = await rolePool.connect();
        try {
          const roQuery = new Query('SELECT 7 AS value');
          const origHandleError: unknown = Reflect.get(roQuery, 'handleError');
          assert.equal(typeof origHandleError, 'function');
          Object.defineProperty(roQuery, 'handleError', {
            value: origHandleError,
            writable: false,
            configurable: false,
          });
          const roRows: unknown[] = [];
          await new Promise<void>((resolve, reject) => {
            roQuery.on('row', (row: unknown) => roRows.push(row));
            roQuery.once('error', reject);
            roQuery.once('end', () => resolve());
            roClient.query(roQuery);
          });
          assert.deepEqual(roRows, [{ value: 7 }]);
          assert.equal(Reflect.get(roQuery, 'handleError'), origHandleError);
        } finally {
          roClient.release();
        }

        // 7. R-B: Inherited QueryConfig (text + rowMode on prototype) returns [[7]] in both own-callback and positional-callback forms.
        const inheritedProto = { text: 'SELECT 7 AS value', rowMode: 'array' as const };
        const inheritedClient = await rolePool.connect();
        try {
          const inheritedPositional = Object.create(inheritedProto) as { text: string; rowMode: 'array' };
          const positionalRows = await new Promise<unknown[][]>((resolve, reject) => {
            inheritedClient.query(inheritedPositional, (error, res) => {
              if (error) reject(error);
              else resolve(res.rows);
            });
          });
          assert.deepEqual(positionalRows, [[7]]);

          const inheritedOwnCb = Object.create(inheritedProto) as {
            text: string;
            rowMode: 'array';
            callback?: (error: Error | null, res: { rows: unknown[][] }) => void;
          };
          const ownCbRows = await new Promise<unknown[][]>((resolve, reject) => {
            inheritedOwnCb.callback = (error, res) => {
              if (error) reject(error);
              else resolve(res.rows);
            };
            (inheritedClient.query as (cfg: unknown) => void)(inheritedOwnCb);
          });
          assert.deepEqual(ownCbRows, [[7]]);
        } finally {
          inheritedClient.release();
        }

        // 8. R-B: Same pg.Query Submittable reused on two checkouts (25P03 then 23503) delivers driver's own 23503 with no foreign cause.
        const raise23503Sql = "DO $$ BEGIN RAISE EXCEPTION 'synthetic fk violation' USING ERRCODE = '23503'; END $$";
        const reusedSubmittable = new Query(raise25P03Sql);
        const origSubmittableHandler: unknown = Reflect.get(reusedSubmittable, 'handleError');

        let reusePid1: number;
        const reuse1 = await rolePool.connect();
        try {
          const pid = (await reuse1.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          reusePid1 = pid;
          const firstReuseErr = await new Promise<unknown>((resolve, reject) => {
            reusedSubmittable.once('error', (error: unknown) => resolve(error));
            reusedSubmittable.once('end', () => reject(new Error('EXPECTED_REUSED_SUBMITTABLE_25P03')));
            reuse1.query(reusedSubmittable);
          });
          assert.equal((firstReuseErr as { code?: unknown }).code, '25P03');
          assert.equal(Reflect.get(reusedSubmittable, 'handleError'), origSubmittableHandler, 'guard must not mutate Submittable.handleError');
        } finally {
          reuse1.release();
        }

        assert.equal(Reflect.set(reusedSubmittable, 'text', raise23503Sql), true);
        let reusePid2: number;
        const reuse2 = await rolePool.connect();
        try {
          const pid = (await reuse2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          reusePid2 = pid;
          assert.notEqual(reusePid2, reusePid1, 'first 25P03 checkout must have destroyed its backend');
          const secondReuseErr = await new Promise<unknown>((resolve, reject) => {
            reusedSubmittable.once('error', (error: unknown) => resolve(error));
            reusedSubmittable.once('end', () => reject(new Error('EXPECTED_REUSED_SUBMITTABLE_23503')));
            reuse2.query(reusedSubmittable);
          });
          assert.equal((secondReuseErr as { code?: unknown }).code, '23503');
          assert.equal((secondReuseErr as { cause?: unknown }).cause, undefined);
          assert.equal(isTransientStorageFailure(secondReuseErr), false);
          assert.equal(Reflect.get(reusedSubmittable, 'handleError'), origSubmittableHandler);
        } finally {
          reuse2.release();
        }

        // 9. R-B: Same QueryConfig with positional callback reused on two checkouts (25P03 then 23503) + stable listener counts.
        const reusedConfig: { text: string } = { text: raise25P03Sql };
        let cfgPid1: number;
        const cfgClient1 = await rolePool.connect();
        try {
          const pid = (await cfgClient1.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          cfgPid1 = pid;
          assert.equal(cfgPid1, reusePid2, 'non-transient 23503 must keep its healthy backend PID');
          const cfgErr1 = await new Promise<unknown>((resolve, reject) => {
            cfgClient1.query(reusedConfig, (error: unknown) => {
              if (error) resolve(error);
              else reject(new Error('EXPECTED_REUSED_CONFIG_25P03'));
            });
          });
          assert.equal((cfgErr1 as { code?: unknown }).code, '25P03');
        } finally {
          cfgClient1.release();
        }

        reusedConfig.text = raise23503Sql;
        const cfgClient2 = await rolePool.connect();
        try {
          const cfgPid2 = (await cfgClient2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.notEqual(cfgPid2, cfgPid1, '25P03 via QueryConfig + positional callback must destroy backend');
          const cfgErr2 = await new Promise<unknown>((resolve, reject) => {
            cfgClient2.query(reusedConfig, (error: unknown) => {
              if (error) resolve(error);
              else reject(new Error('EXPECTED_REUSED_CONFIG_23503'));
            });
          });
          assert.equal((cfgErr2 as { code?: unknown }).code, '23503');
          assert.equal((cfgErr2 as { cause?: unknown }).cause, undefined);
          assert.equal(isTransientStorageFailure(cfgErr2), false);
        } finally {
          cfgClient2.release();
        }

        // 10. R4 #1: Foreign 25P03 diagnostic cause on healthy connection B must NOT poison B's 23503 or discard B.
        await fixture.pool.query('CREATE TABLE s2b1_fk_parent(id int PRIMARY KEY)');
        await fixture.pool.query('CREATE TABLE s2b1_fk_child(parent_id int NOT NULL REFERENCES s2b1_fk_parent(id))');

        let realA25P03: unknown = null;
        let connAPid: number;
        const connA = await rolePool.connect();
        try {
          const pidA = (await connA.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pidA === 'number');
          connAPid = pidA;
          const connATerminated = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('EXPECTED_CONNA_25P03')), 5_000);
            timer.unref?.();
            connA.once('error', (error: unknown) => {
              realA25P03 = error;
            });
            connA.once('end', () => {
              clearTimeout(timer);
              resolve();
            });
          });
          await connA.query('BEGIN');
          await connATerminated;
          assert.ok(realA25P03, 'connection A must observe real FATAL 25P03');
          assert.equal((realA25P03 as { code?: unknown }).code, '25P03');

          // On healthy connection B (checked out concurrently while A is dead), throw an application error
          // carrying A's real 25P03 as diagnostic cause from a row decoder; B must stay healthy and keep its PID.
          let connBPid: number;
          const connB = await fixture.pool.connect();
          try {
            const pidB = (await connB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.ok(typeof pidB === 'number');
            connBPid = pidB;

            const appErrorWithForeignCause = new Error('row decoder diagnostic failure', { cause: realA25P03 });
            await assert.rejects(
              () => connB.query({
                text: 'SELECT 1 AS n',
                types: {
                  getTypeParser: () => () => {
                    throw appErrorWithForeignCause;
                  },
                },
              }),
              (error: unknown) => error === appErrorWithForeignCause,
            );

            // Even if a decoder throws A's 25P03 object directly, B's own connection never saw 25P03.
            await assert.rejects(
              () => connB.query({
                text: 'SELECT 2 AS n',
                types: {
                  getTypeParser: () => () => {
                    throw realA25P03;
                  },
                },
              }),
              (error: unknown) => error === realA25P03,
            );

            // B still answers queries on the same backend PID and delivers a genuine 23503 unchanged.
            const stillSamePid = (await connB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.equal(stillSamePid, connBPid, 'healthy connection B must retain its PID after foreign decoder error');

            let fkError: unknown = null;
            try {
              await connB.query('INSERT INTO s2b1_fk_child(parent_id) VALUES (999999)');
            } catch (error) {
              fkError = error;
            }
            assert.ok(fkError, 'FK violation on B must reject');
            assert.equal((fkError as { code?: unknown }).code, '23503');
            assert.equal((fkError as { cause?: unknown }).cause, undefined);
            assert.equal(isTransientStorageFailure(fkError), false);
            assert.equal(hasTransientSqlState(fkError, '25P03'), false);
          } finally {
            connB.release();
          }

          // Re-checking out from fixture.pool (max: 1) proves B was NOT destroyed on ordinary release.
          const connBAfter = await fixture.pool.connect();
          try {
            const pidBAfter = (await connBAfter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
            assert.equal(pidBAfter, connBPid, 'healthy connection B must NOT be destroyed on release');
          } finally {
            connBAfter.release();
          }
        } finally {
          connA.release();
        }
        const connAAfter = await rolePool.connect();
        try {
          const pidAAfter = (await connAAfter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.notEqual(pidAAfter, connAPid, 'dead connection A must still be destroyed on release');
        } finally {
          connAAfter.release();
        }

        // 11. R4 #2: A Promise-backed Submittable is returned unchanged (identical object), .on('row') gets 7, awaiting yields rows.
        function callQueryMethod(target: object, method: string, args: unknown[]): void {
          const fn: unknown = Reflect.get(target, method);
          if (typeof fn === 'function') {
            Reflect.apply(fn, target, args);
          }
        }
        class AwaitableSubmittable extends Promise<PostgresQueryResult<{ value: number }>> implements Submittable {
          readonly #inner: Query<{ value: number }>;
          constructor(
            executor: (
              resolve: (value: PostgresQueryResult<{ value: number }>) => void,
              reject: (reason?: unknown) => void,
            ) => void,
            inner?: Query<{ value: number }>,
          ) {
            super(executor);
            this.#inner = inner ?? new Query<{ value: number }>('SELECT 7 AS value');
          }
          static create(sql: string): AwaitableSubmittable {
            let resolveFn: (value: PostgresQueryResult<{ value: number }>) => void = () => {};
            let rejectFn: (reason?: unknown) => void = () => {};
            const inner = new Query<{ value: number }>(sql, (error: Error, result: PostgresQueryResult<{ value: number }>) => {
              if (error) rejectFn(error);
              else resolveFn(result);
            });
            return new AwaitableSubmittable((resolve, reject) => {
              resolveFn = resolve;
              rejectFn = reject;
            }, inner);
          }
          static override get [Symbol.species]() {
            return Promise;
          }
          get _result(): unknown {
            return Reflect.get(this.#inner, '_result');
          }
          get callback(): unknown {
            return Reflect.get(this.#inner, 'callback');
          }
          submit(connection: unknown): void {
            callQueryMethod(this.#inner, 'submit', [connection]);
          }
          on(event: 'row' | 'end' | 'error', listener: (...args: unknown[]) => void): this {
            callQueryMethod(this.#inner, 'on', [event, listener]);
            return this;
          }
          handleRowDescription(msg: unknown): void {
            callQueryMethod(this.#inner, 'handleRowDescription', [msg]);
          }
          handleDataRow(msg: unknown): void {
            callQueryMethod(this.#inner, 'handleDataRow', [msg]);
          }
          handleCommandComplete(msg: unknown, connection: unknown): void {
            callQueryMethod(this.#inner, 'handleCommandComplete', [msg, connection]);
          }
          handleReadyForQuery(connection: unknown): void {
            callQueryMethod(this.#inner, 'handleReadyForQuery', [connection]);
          }
          handleError(err: unknown, connection: unknown): void {
            callQueryMethod(this.#inner, 'handleError', [err, connection]);
          }
          handleEmptyQuery(connection: unknown): void {
            callQueryMethod(this.#inner, 'handleEmptyQuery', [connection]);
          }
        }
        let awaitablePid: number;
        const awaitableClient = await rolePool.connect();
        try {
          const pid = (await awaitableClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.ok(typeof pid === 'number');
          awaitablePid = pid;
          const submitted = AwaitableSubmittable.create('SELECT 7 AS value');
          assert.equal(submitted instanceof Promise, true);
          const returned = awaitableClient.query(submitted);
          assert.equal(returned, submitted, 'Promise-backed Submittable must be returned as the identical object');
          const receivedRows: unknown[] = [];
          returned.on('row', (row: unknown) => receivedRows.push(row));
          const awaited = await returned;
          assert.deepEqual(receivedRows, [{ value: 7 }]);
          assert.deepEqual(awaited.rows, [{ value: 7 }]);
        } finally {
          awaitableClient.release();
        }
        const awaitableAfter = await rolePool.connect();
        try {
          const pidAfter = (await awaitableAfter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
          assert.equal(pidAfter, awaitablePid, 'Promise-backed Submittable on healthy client must retain PID');
        } finally {
          awaitableAfter.release();
        }

        // Verify listener counts on client and client.connection stay stable across repeated checkouts.
        let initialErrorListeners: number;
        let initialEndListeners: number;
        let initialConnMsgListeners: number;
        const listenerCheck1 = await rolePool.connect();
        try {
          initialErrorListeners = listenerCheck1.listenerCount('error');
          initialEndListeners = listenerCheck1.listenerCount('end');
          initialConnMsgListeners = readConnectionListenerCount(listenerCheck1, 'errorMessage');
        } finally {
          listenerCheck1.release();
        }
        for (let cycle = 0; cycle < 3; cycle += 1) {
          const next = await rolePool.connect();
          try {
            assert.equal(next.listenerCount('error'), initialErrorListeners);
            assert.equal(next.listenerCount('end'), initialEndListeners);
            assert.equal(readConnectionListenerCount(next, 'errorMessage'), initialConnMsgListeners);
          } finally {
            next.release();
          }
        }
      });
    },
  });
});

test('HTTP boundary, WeCom cookie auth bootstrap, malformed 400 inputs, and readiness diagnostics on PG18', async (t) => {
  await withP2015IsolatedDatabase({
    databaseUrl: process.env.PILOT_DATABASE_URL,
    namePrefix: DB_PREFIX,
    purpose: 'boundary',
    max: 4,
    run: async (fixture: IsolatedFixture) => {
      assert.ok(fixture.databaseName.startsWith(DB_PREFIX));
      await applyFullSchemaThrough078(fixture.databaseUrl, { includeWorkbenchAuth: true });

      const principalId = (await fixture.pool.query<{ id: string }>(
        "INSERT INTO pilot_ticket.pilot_principal(wecom_user_id, display_name) VALUES ('s2b1-raw-staff', '信息科工作人员（合成）') RETURNING id::text",
      )).rows[0]?.id;
      assert.ok(principalId);
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_principal_role(principal_id, role) VALUES ($1::uuid, 'ADMIN')",
        [principalId],
      );
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_team_member(principal_id, team_id) VALUES ($1::uuid, 'PILOT_IT')",
        [principalId],
      );

      // Second synthetic employee for the committed-revocation + audit-timeout regression.
      const deactivatedPrincipalId = (await fixture.pool.query<{ id: string }>(
        "INSERT INTO pilot_ticket.pilot_principal(wecom_user_id, display_name) VALUES ('s2b1-raw-revoked', '停用工作人员（合成）') RETURNING id::text",
      )).rows[0]?.id;
      assert.ok(deactivatedPrincipalId);
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_principal_role(principal_id, role) VALUES ($1::uuid, 'HANDLER')",
        [deactivatedPrincipalId],
      );
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_team_member(principal_id, team_id) VALUES ($1::uuid, 'PILOT_IT')",
        [deactivatedPrincipalId],
      );

      // Third synthetic employee for R-D unsafe audit error_code redaction and SSE between-cookie revocation.
      const auditRedactionPrincipalId = (await fixture.pool.query<{ id: string }>(
        "INSERT INTO pilot_ticket.pilot_principal(wecom_user_id, display_name) VALUES ('s2b1-raw-audit-redact', '审计脱敏工作人员（合成）') RETURNING id::text",
      )).rows[0]?.id;
      assert.ok(auditRedactionPrincipalId);
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_principal_role(principal_id, role) VALUES ($1::uuid, 'HANDLER')",
        [auditRedactionPrincipalId],
      );
      await fixture.pool.query(
        "INSERT INTO pilot_ticket.pilot_team_member(principal_id, team_id) VALUES ($1::uuid, 'PILOT_IT')",
        [auditRedactionPrincipalId],
      );

      // Seed two minimal synthetic intakes + tickets so board limit=1 issues a real next_cursor.
      const ticketId = randomUUID();
      const intakeId = randomUUID();
      const ticketId2 = randomUUID();
      const intakeId2 = randomUUID();
      for (const [idx, tId, iId, tNo, iNo] of [
        [1, ticketId, intakeId, 'IT-20261208-0001', 'INT-20261208-0001'],
        [2, ticketId2, intakeId2, 'IT-20261208-0002', 'INT-20261208-0002'],
      ] as const) {
        const messageRow = (await fixture.pool.query<{ id: string }>(
          `INSERT INTO channel.message_inbox(
             schema_version, provider, msg_id, idempotency_key, req_id, bot_id, chat_type, chat_id,
             sender_user_id, msg_type, received_at, raw_text, clean_text, normalized_message,
             processing_status, response_snapshot, privacy_class, trace_id, retention_until, completed_at
           ) VALUES (
             1, 'WECOM_AIBOT', $1, $2, $3, 's2b1-bot', 'single', NULL,
             's2b1-reporter', 'text', platform.local_now(), $4, $4, '{}'::jsonb,
             'COMPLETED', '{}'::jsonb, 'INTERNAL', $5, platform.local_now() + interval '7 days', platform.local_now()
           ) RETURNING id::text`,
          [`s2b1-msg-${idx}`, `WECOM_AIBOT:s2b1-msg-${idx}`, `s2b1-req-${idx}`, `打印机无法打印 ${idx}（合成）`, `s2b1-trace-${idx}`],
        )).rows[0];
        assert.ok(messageRow);
        await fixture.pool.query(
          `INSERT INTO intake.service_intake(
             id, intake_no, source_channel, source_provider, source_bot_id, source_chat_type, source_chat_id,
             reporter_wecom_userid, privacy_class, retention_until, request_type, summary, reported_location_text,
             status, primary_message_id, last_message_at, version, created_at, updated_at
           ) VALUES (
             $1::uuid, $2, 'WECOM_DIRECT', 'WECOM_AIBOT', 's2b1-bot', 'single', NULL,
             's2b1-reporter', 'INTERNAL', platform.local_now() + interval '7 days', 'INCIDENT', $3, '合成门诊一楼',
             'RECEIVED', $4::bigint, platform.local_now(), 1, platform.local_now(), platform.local_now()
           )`,
          [iId, iNo, `打印机无法打印 ${idx}（合成）`, messageRow.id],
        );
        await transactionP2016(fixture.pool, async (tx) => {
          await tx.query(
            `INSERT INTO pilot_ticket.ticket(
               id, ticket_no, source_intake_id, title, request_type, status, priority,
               resolver_team_id, assignee_id, version, created_at, updated_at
             ) VALUES (
               $1::uuid, $2, $3::uuid, $4, 'INCIDENT', 'QUEUED', 'NORMAL',
               'PILOT_IT', $5::uuid, 1, platform.local_now(), platform.local_now()
             )`,
            [tId, tNo, iId, `打印机无法打印 ${idx}（合成）`, principalId],
          );
          await tx.query(
            "UPDATE intake.service_intake SET status = 'TICKET_CREATED', pilot_ticket_id = $2::uuid, version = 2 WHERE id = $1::uuid",
            [iId, tId],
          );
        });
      }

      const rawToOpenUserId: Readonly<Record<string, string>> = {
        's2b1-raw-staff': 's2b1-open-staff',
        's2b1-raw-revoked': 's2b1-open-revoked',
        's2b1-raw-audit-redact': 's2b1-open-audit-redact',
      };
      let mappingRefreshGate: Promise<void> | null = null;
      const auth = createWeComWorkbenchAuthentication({
        pool: fixture.pool,
        publicOrigin: PUBLIC_ORIGIN,
        corpId: 'ww-s2b1-synthetic',
        agentId: '1000001',
        identityHashKey: 's2b1-synthetic-identity-key-1234567890',
        accessTokenProvider: async () => 'synthetic-token',
        fetchImpl: async (url, init) => {
          const parsed = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
          if (parsed.pathname.endsWith('/batch/userid_to_openuserid')) {
            if (mappingRefreshGate !== null) {
              await mappingRefreshGate;
            }
            const requestBody = typeof init?.body === 'string'
              ? JSON.parse(init.body) as { userid_list?: string[] }
              : { userid_list: Object.keys(rawToOpenUserId) };
            const requested = Array.isArray(requestBody.userid_list)
              ? requestBody.userid_list
              : Object.keys(rawToOpenUserId);
            return jsonResponse({
              errcode: 0,
              open_userid_list: requested.map((userid) => ({
                userid,
                open_userid: rawToOpenUserId[userid] ?? `s2b1-open-${userid}`,
              })),
            });
          }
          const code = parsed.searchParams.get('code');
          return jsonResponse({
            errcode: 0,
            userid: code === 's2b1-revoked-code'
              ? 's2b1-open-revoked'
              : code === 's2b1-audit-redact-code'
                ? 's2b1-open-audit-redact'
                : 's2b1-open-staff',
          });
        },
      });
      await auth.initialize();

      const runtime = createP2016Runtime({
        pool: fixture.pool,
        operationalIntake: { accept: async () => ({ ok: true, duplicate: false, channelMessageId: randomUUID(), result: {} }) },
        publicOrigin: PUBLIC_ORIGIN,
        reporterHmacSecret: 's2b1-synthetic-reporter-hmac-secret-1234567890',
        identityHmacKey: 's2b1-synthetic-identity-key-1234567890',
        authentication: auth,
        workbenchAuthentication: auth,
        workbenchInternalNotesEnabled: true,
        workbenchRealtimeEnabled: true,
        workbenchSearchEnabled: true,
        flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true, REPORTER_TIMELINE_ENABLED: false, WECOM_TEMPLATE_CARD_ENABLED: false },
      });

      const started = await runtime.start();
      assert.ok('address' in started);
      const baseUrl = `http://127.0.0.1:${started.address.port}`;

      // Perform synthetic WeCom login over the mounted HTTP server to obtain real cookie & CSRF tokens.
      async function loginWithCode(code: string): Promise<{ sessionCookie: string; csrfCookie: string; cookieHeader: string }> {
        const loginStart = await fetch(`${baseUrl}/workbench/login`, { redirect: 'manual' });
        assert.equal(loginStart.status, 302);
        const location = loginStart.headers.get('location');
        assert.ok(location);
        const state = new URL(location).searchParams.get('state');
        const intentCookie = readSetCookie(loginStart.headers, '__Host-wecom_workbench_intent');
        assert.ok(state && intentCookie);

        const callbackResp = await fetch(`${baseUrl}/workbench/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
          redirect: 'manual',
          headers: { cookie: `__Host-wecom_workbench_intent=${intentCookie}` },
        });
        assert.equal(callbackResp.status, 303);
        const sessionCookie = readSetCookie(callbackResp.headers, '__Host-wecom_workbench_session');
        const csrfCookie = readSetCookie(callbackResp.headers, '__Host-wecom_workbench_csrf');
        return {
          sessionCookie,
          csrfCookie,
          cookieHeader: `__Host-wecom_workbench_session=${sessionCookie}; __Host-wecom_workbench_csrf=${csrfCookie}`,
        };
      }

      const { csrfCookie, cookieHeader } = await loginWithCode('s2b1-code');
      const revokedLogin = await loginWithCode('s2b1-revoked-code');
      const auditRedactLogin = await loginWithCode('s2b1-audit-redact-code');
      const sseBetweenCookieLogin = await loginWithCode('s2b1-audit-redact-code');

      try {
        await t.test('bootstrap cookie-session and staff-principal transient timeouts return 503 retryable while genuine denials stay 401/403', async () => {
          const ok = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
          assert.equal(ok.status, 200);
          assert.equal(asRecord(await ok.json()).principal_id, principalId);

          // 1. Real PG18 57014 at cookie-session lookup -> 503 retryable (not 401).
          let restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.workbench_auth_session')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const bootstrapTimeout = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
            assert.equal(bootstrapTimeout.status, 503);
            assert.deepEqual(await bootstrapTimeout.json(), CANONICAL_503);

            // Also verify /workbench/app/ auth catch (line 164) returns 503 retryable, not 401.
            const appShellTimeout = await fetch(`${baseUrl}/workbench/app/`, { headers: { cookie: cookieHeader } });
            assert.equal(appShellTimeout.status, 503);
            assert.deepEqual(await appShellTimeout.json(), CANONICAL_503);
          } finally {
            restore();
          }

          // 2. Real PG18 57014 at staff-principal lookup -> 503 retryable (not 403).
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const principalTimeout = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
            assert.equal(principalTimeout.status, 503);
            assert.deepEqual(await principalTimeout.json(), CANONICAL_503);
          } finally {
            restore();
          }

          // 3. Real PG18 55P03 via SET LOCAL lock_timeout against a row held by another connection.
          const gate: PostgresPoolClient = await fixture.pool.connect();
          try {
            await gate.query('BEGIN');
            await gate.query('SELECT session_id FROM pilot_ticket.workbench_auth_session FOR UPDATE');
            restore = installQueryInterceptor(fixture.pool, (sql, values) => {
              if (sql.includes('UPDATE pilot_ticket.workbench_auth_session') && sql.includes('SET last_seen_epoch_ms')) {
                return runWithLockTimeout(fixture.pool, sql, values, '150ms');
              }
              return undefined;
            });
            try {
              const pendingResponse = fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
              await observeBlockedQuery(gate, /UPDATE pilot_ticket\.workbench_auth_session/u);
              const lockTimeoutResp = await pendingResponse;
              assert.equal(lockTimeoutResp.status, 503);
              assert.deepEqual(await lockTimeoutResp.json(), CANONICAL_503);
            } finally {
              restore();
            }
          } finally {
            try { await gate.query('ROLLBACK'); } catch { /* ignore */ }
            gate.release();
          }

          // 4. Fault-injected 40P01 and 40001 (direct and nested cause) at principal lookup -> 503 retryable.
          for (const fault of [
            Object.assign(new Error('synthetic deadlock'), { code: '40P01' }),
            new Error('wrapped serialization', { cause: Object.assign(new Error('serialization'), { code: '40001' }) }),
          ]) {
            restore = installQueryInterceptor(fixture.pool, (sql) => {
              if (sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
                return Promise.reject(fault);
              }
              return undefined;
            });
            try {
              const resp = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
              assert.equal(resp.status, 503);
              assert.deepEqual(await resp.json(), CANONICAL_503);
            } finally {
              restore();
            }
          }

          // 5. Genuinely invalid session -> still 401 WORKBENCH_UNAUTHENTICATED.
          const invalidSession = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, {
            headers: { cookie: '__Host-wecom_workbench_session=invalid-synthetic-session-token' },
          });
          assert.equal(invalidSession.status, 401);
          assert.deepEqual(await invalidSession.json(), {
            error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
          });

          // 6. Genuinely inactive principal at staff-principal check -> still 403 P2_016_FORBIDDEN.
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
              return Promise.resolve({
                rowCount: 1,
                rows: [{ id: principalId, display_name: '信息科工作人员（合成）', is_active: false, roles: ['ADMIN'], team_ids: ['PILOT_IT'] }],
              });
            }
            return undefined;
          });
          try {
            const inactive = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: cookieHeader } });
            assert.equal(inactive.status, 403);
            assert.deepEqual(await inactive.json(), {
              error: { code: 'P2_016_FORBIDDEN', retryable: false },
            });
          } finally {
            restore();
          }

          // 7. Committed session revocation stays definitive 401 even when the follow-up audit INSERT hits 57014.
          await fixture.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active = FALSE WHERE id = $1::uuid', [deactivatedPrincipalId]);
          const auditFailureLogs: string[] = [];
          const originalConsoleError = console.error;
          console.error = (...args: unknown[]) => {
            auditFailureLogs.push(args.map((item) => String(item)).join(' '));
          };
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('INSERT INTO pilot_ticket.workbench_auth_event')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const revokedResp = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: revokedLogin.cookieHeader } });
            assert.equal(revokedResp.status, 401, 'committed revocation must stay definitive 401, not 503');
            assert.deepEqual(await revokedResp.json(), {
              error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
            });
          } finally {
            restore();
            console.error = originalConsoleError;
          }
          const revokedSessionState = (await fixture.pool.query<{ state: string }>(
            'SELECT state FROM pilot_ticket.workbench_auth_session WHERE principal_id = $1::uuid',
            [deactivatedPrincipalId],
          )).rows[0]?.state;
          assert.equal(revokedSessionState, 'REVOKED');
          const parsedAuditLog = auditFailureLogs
            .map((line) => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
            .find((entry) => entry?.event === 'WORKBENCH_AUTH_AUDIT_FAILED');
          assert.ok(parsedAuditLog, 'audit failure must be logged separately');
          assert.equal(parsedAuditLog.event_type, 'SESSION_REVOKED');
          assert.equal(parsedAuditLog.reason_code, 'PRINCIPAL_DISABLED');
          assert.equal(parsedAuditLog.error_code, '57014');
          const followUpRevoked = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: revokedLogin.cookieHeader } });
          assert.equal(followUpRevoked.status, 401);
          assert.deepEqual(await followUpRevoked.json(), {
            error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
          });

          // 8. R-D: Audit failure logger emits UNKNOWN (never raw unrestricted adapter error_code containing an email marker).
          const syntheticEmailMarker = 'synthetic-audit-leak@example.invalid';
          await fixture.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active = FALSE WHERE id = $1::uuid', [auditRedactionPrincipalId]);
          const redactedAuditLogs: string[] = [];
          console.error = (...args: unknown[]) => {
            redactedAuditLogs.push(args.map((item) => String(item)).join(' '));
          };
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('INSERT INTO pilot_ticket.workbench_auth_event')) {
              return Promise.reject(Object.assign(new Error('unsafe adapter code'), { code: syntheticEmailMarker }));
            }
            return undefined;
          });
          try {
            const redactResp = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, { headers: { cookie: auditRedactLogin.cookieHeader } });
            assert.equal(redactResp.status, 401);
            assert.deepEqual(await redactResp.json(), {
              error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
            });
          } finally {
            restore();
            console.error = originalConsoleError;
          }
          assert.equal(
            redactedAuditLogs.some((line) => line.includes(syntheticEmailMarker)),
            false,
            'stderr must never contain unrestricted adapter error code markers',
          );
          const parsedRedactedLog = redactedAuditLogs
            .map((line) => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
            .find((entry) => entry?.event === 'WORKBENCH_AUTH_AUDIT_FAILED');
          assert.ok(parsedRedactedLog, 'expected WORKBENCH_AUTH_AUDIT_FAILED log entry');
          assert.equal(parsedRedactedLog.error_code, 'UNKNOWN');

          // Re-activate auditRedactionPrincipalId for the SSE between-cookie-reads test below.
          await fixture.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active = TRUE WHERE id = $1::uuid', [auditRedactionPrincipalId]);
        });

        await t.test('SSE pre-stream checks return retryable storage 503 on second cookie lookup and staff lookup transients while keeping genuine 401/403', async () => {
          // 1. Transient 57014 at the FIRST cookie lookup -> 503 WORKBENCH_STORAGE_FAILED retryable:true.
          let restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.workbench_auth_session')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const firstCookieFail = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, { headers: { cookie: cookieHeader } });
            assert.equal(firstCookieFail.status, 503);
            assert.deepEqual(await firstCookieFail.json(), CANONICAL_503);
          } finally {
            restore();
          }

          // 2. Transient 57014 at the SECOND cookie lookup (inside SSE serveRealtime) -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true.
          let cookieLookupCount = 0;
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.workbench_auth_session')) {
              cookieLookupCount += 1;
              if (cookieLookupCount === 2) {
                return triggerReal57014(fixture.pool);
              }
            }
            return undefined;
          });
          try {
            const secondCookieFail = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, { headers: { cookie: cookieHeader } });
            assert.equal(cookieLookupCount, 2);
            assert.equal(secondCookieFail.status, 503);
            const body = asRecord(await secondCookieFail.json());
            assert.deepEqual(body.error, {
              code: REALTIME_SSE_ERROR_CODES.storageFailed,
              retryable: true,
            });
            const fallback = asRecord(body.fallback);
            assert.equal(fallback.fallback_required, true);
            assert.equal(fallback.reason, 'TEMPORARY_UNAVAILABLE');
            assert.equal(fallback.strategy, 'POLL_UNTIL_SSE_AVAILABLE');
          } finally {
            restore();
          }

          // 3. Transient 57014 at the staff lookup (inside SSE authorizePrincipal) -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true.
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const staffLookupFail = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, { headers: { cookie: cookieHeader } });
            assert.equal(staffLookupFail.status, 503);
            const body = asRecord(await staffLookupFail.json());
            assert.deepEqual(body.error, {
              code: REALTIME_SSE_ERROR_CODES.storageFailed,
              retryable: true,
            });
            assert.equal(asRecord(body.fallback).reason, 'TEMPORARY_UNAVAILABLE');
          } finally {
            restore();
          }

          // 4. Genuine invalid session -> 401 WORKBENCH_UNAUTHENTICATED retryable:false.
          const sseInvalid = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, {
            headers: { cookie: '__Host-wecom_workbench_session=invalid-sse-session-token' },
          });
          assert.equal(sseInvalid.status, 401);
          assert.deepEqual(await sseInvalid.json(), {
            error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
          });

          // 5. Genuine inactive principal after second cookie lookup -> 403 CONVERSATION_REALTIME_FORBIDDEN retryable:false.
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
              return Promise.resolve({
                rowCount: 1,
                rows: [{ id: principalId, display_name: '信息科工作人员（合成）', is_active: false, roles: ['ADMIN'], team_ids: ['PILOT_IT'] }],
              });
            }
            return undefined;
          });
          try {
            const sseForbidden = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, { headers: { cookie: cookieHeader } });
            assert.equal(sseForbidden.status, 403);
            assert.deepEqual(await sseForbidden.json(), {
              ok: false,
              error: { code: REALTIME_SSE_ERROR_CODES.forbidden, retryable: false },
            });
          } finally {
            restore();
          }

          // 6. R-F: Deactivation between the outer cookie read and the SSE-internal second cookie read commits revocation and returns 401.
          let betweenCookieSelects = 0;
          const origPoolQuery = fixture.pool.query.bind(fixture.pool);
          restore = installQueryInterceptor(fixture.pool, (sql, values) => {
            if (sql.includes('FROM pilot_ticket.workbench_auth_session')) {
              betweenCookieSelects += 1;
              if (betweenCookieSelects === 2) {
                return (async () => {
                  await origPoolQuery('UPDATE pilot_ticket.pilot_principal SET is_active = FALSE WHERE id = $1::uuid', [auditRedactionPrincipalId]);
                  return origPoolQuery(sql, values);
                })();
              }
            }
            return undefined;
          });
          try {
            const betweenResp = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, {
              headers: { cookie: sseBetweenCookieLogin.cookieHeader },
            });
            assert.equal(betweenCookieSelects, 2);
            assert.equal(betweenResp.status, 401);
            assert.deepEqual(await betweenResp.json(), {
              ok: false,
              error: { code: REALTIME_SSE_ERROR_CODES.unauthenticated, retryable: false },
            });
          } finally {
            restore();
          }
          const sseRevokedStates = (await fixture.pool.query<{ state: string }>(
            'SELECT state FROM pilot_ticket.workbench_auth_session WHERE principal_id = $1::uuid',
            [auditRedactionPrincipalId],
          )).rows.map((row) => row.state);
          assert.ok(sseRevokedStates.length >= 2 && sseRevokedStates.every((state) => state === 'REVOKED'));

          // 7. R-A + R4 #4/#5: SSE inner catches preserve pre-existing per-stage mappings for non-503 typed errors
          // (without inspecting diagnostic cause), map typed 503 (e.g. WORKBENCH_AUTH_NOT_READY) and untyped 57014
          // to SSE's retryable fallback, and handle revoked/transparent Proxies safely with zero traps.
          const pg57014 = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
          let sseInnerAuthError: unknown = null;
          let sseAuthorizeError: unknown = null;
          const isolatedSse = createRealtimeSseHandler({
            enabled: true,
            authenticate: async () => {
              if (sseInnerAuthError !== null) throw sseInnerAuthError;
              return { principal_id: principalId };
            },
            authorize: async () => {
              if (sseAuthorizeError !== null) throw sseAuthorizeError;
              return {
                allowed_session_ids: [],
                allowed_thread_ids: [],
                allow_system_events: true,
                allow_restricted_admin: true,
              };
            },
            eventStore: {
              getRealtimeReplayWindow: async () => ({
                stream_name: 'CONVERSATION_WORKBENCH',
                latest_event_id: null,
                retention_floor_event_id: null,
              }),
              listAuthorizedRealtimeEvents: async () => ({ items: [] }),
            },
          });
          const sseTestServer = createServer((req, res) => {
            void isolatedSse(req, res);
          });
          const sseAddr = await listenConversationWorkbenchServer(sseTestServer);
          const sseBase = `http://127.0.0.1:${sseAddr.port}`;
          try {
            // Catch #1 (inner authenticate): typed 401 and 403 (with/without nested 57014) -> 401 CONVERSATION_REALTIME_UNAUTHENTICATED retryable:false.
            for (const makeErr of [
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.forbidden, 403),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.unauthenticated),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.forbidden),
            ]) {
              sseAuthorizeError = null;
              sseInnerAuthError = makeErr();
              const withoutCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withoutBody = await withoutCause.json();

              const withNested = makeErr();
              Object.assign(withNested, { cause: new Error('diagnostic', { cause: pg57014 }) });
              sseInnerAuthError = withNested;
              const withCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withBody = await withCause.json();

              assert.equal(withoutCause.status, 401);
              assert.equal(withCause.status, 401);
              assert.deepEqual(withBody, withoutBody);
              assert.deepEqual(withBody, {
                ok: false,
                error: { code: REALTIME_SSE_ERROR_CODES.unauthenticated, retryable: false },
              });
            }
            // Catch #1: typed 503 (e.g. WORKBENCH_AUTH_NOT_READY, WORKBENCH_AUTH_BUSY, WORKBENCH_STORAGE_FAILED, CONVERSATION_REALTIME_STORAGE_FAILED)
            // with/without diagnostic cause -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true with TEMPORARY_UNAVAILABLE fallback.
            for (const makeErr of [
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.authNotReady, 503),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.authBusy, 503),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.storageFailed),
            ]) {
              sseAuthorizeError = null;
              sseInnerAuthError = makeErr();
              const withoutCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withoutBody = asRecord(await withoutCause.json());

              const withNested = makeErr();
              Object.assign(withNested, { cause: new Error('diagnostic', { cause: pg57014 }) });
              sseInnerAuthError = withNested;
              const withCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withBody = asRecord(await withCause.json());

              assert.equal(withoutCause.status, 503);
              assert.equal(withCause.status, 503);
              assert.deepEqual(withBody, withoutBody);
              assert.equal(withBody.ok, false);
              assert.deepEqual(withBody.error, {
                code: REALTIME_SSE_ERROR_CODES.storageFailed,
                retryable: true,
              });
              const fb = asRecord(withBody.fallback);
              assert.equal(fb.fallback_required, true);
              assert.equal(fb.reason, 'TEMPORARY_UNAVAILABLE');
              assert.equal(fb.strategy, 'POLL_UNTIL_SSE_AVAILABLE');
            }
            // Catch #1: plain Error wrapping 57014 -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true with fallback.
            sseInnerAuthError = new Error('cookie lookup wrapped', { cause: pg57014 });
            const sseCatch1Transient = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
            assert.equal(sseCatch1Transient.status, 503);
            const sseCatch1Body = asRecord(await sseCatch1Transient.json());
            assert.equal(sseCatch1Body.ok, false);
            assert.deepEqual(sseCatch1Body.error, {
              code: REALTIME_SSE_ERROR_CODES.storageFailed,
              retryable: true,
            });
            assert.equal(asRecord(sseCatch1Body.fallback).reason, 'TEMPORARY_UNAVAILABLE');

            // Catch #1 (R4 #5): revoked Proxy and trap-counting transparent Proxy -> base 401 with zero traps.
            const revokedSseAuth = Proxy.revocable({}, {});
            revokedSseAuth.revoke();
            sseInnerAuthError = revokedSseAuth.proxy;
            const sseRevokedResp = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
            assert.equal(sseRevokedResp.status, 401);
            assert.deepEqual(await sseRevokedResp.json(), {
              ok: false,
              error: { code: REALTIME_SSE_ERROR_CODES.unauthenticated, retryable: false },
            });
            let sseProxyTraps = 0;
            sseInnerAuthError = new Proxy(new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503), {
              getPrototypeOf() { sseProxyTraps += 1; return WorkbenchError.prototype; },
              get() { sseProxyTraps += 1; return undefined; },
            });
            const sseTransparentResp = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
            assert.equal(sseTransparentResp.status, 401);
            assert.equal(sseProxyTraps, 0, 'SSE inner cookie catch must invoke zero Proxy traps');

            // Catch #2 (authorizePrincipal): typed 401 and 403 (with/without nested 57014) -> 403 CONVERSATION_REALTIME_FORBIDDEN retryable:false.
            sseInnerAuthError = null;
            for (const makeErr of [
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.forbidden, 403),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.forbidden),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.unauthenticated),
            ]) {
              sseAuthorizeError = makeErr();
              const withoutCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withoutBody = await withoutCause.json();

              const withNested = makeErr();
              Object.assign(withNested, { cause: new Error('diagnostic', { cause: pg57014 }) });
              sseAuthorizeError = withNested;
              const withCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withBody = await withCause.json();

              assert.equal(withoutCause.status, 403);
              assert.equal(withCause.status, 403);
              assert.deepEqual(withBody, withoutBody);
              assert.deepEqual(withBody, {
                ok: false,
                error: { code: REALTIME_SSE_ERROR_CODES.forbidden, retryable: false },
              });
            }
            // Catch #2: typed 503 (with/without diagnostic cause) -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true with fallback.
            for (const makeErr of [
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.authNotReady, 503),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.authBusy, 503),
              () => new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503),
              () => new RealtimeSseError(REALTIME_SSE_ERROR_CODES.storageFailed),
            ]) {
              sseAuthorizeError = makeErr();
              const withoutCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withoutBody = asRecord(await withoutCause.json());

              const withNested = makeErr();
              Object.assign(withNested, { cause: new Error('diagnostic', { cause: pg57014 }) });
              sseAuthorizeError = withNested;
              const withCause = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
              const withBody = asRecord(await withCause.json());

              assert.equal(withoutCause.status, 503);
              assert.equal(withCause.status, 503);
              assert.deepEqual(withBody, withoutBody);
              assert.equal(withBody.ok, false);
              assert.deepEqual(withBody.error, {
                code: REALTIME_SSE_ERROR_CODES.storageFailed,
                retryable: true,
              });
              const fb = asRecord(withBody.fallback);
              assert.equal(fb.fallback_required, true);
              assert.equal(fb.reason, 'TEMPORARY_UNAVAILABLE');
              assert.equal(fb.strategy, 'POLL_UNTIL_SSE_AVAILABLE');
            }
            // Catch #2: plain Error wrapping 57014 -> 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true with fallback.
            sseAuthorizeError = new Error('staff lookup wrapped', { cause: pg57014 });
            const sseCatch2Transient = await fetch(`${sseBase}/api/realtime/events?scope=workbench`);
            assert.equal(sseCatch2Transient.status, 503);
            const sseCatch2Body = asRecord(await sseCatch2Transient.json());
            assert.equal(sseCatch2Body.ok, false);
            assert.deepEqual(sseCatch2Body.error, {
              code: REALTIME_SSE_ERROR_CODES.storageFailed,
              retryable: true,
            });
            assert.equal(asRecord(sseCatch2Body.fallback).reason, 'TEMPORARY_UNAVAILABLE');
          } finally {
            await isolatedSse.close();
            await closeConversationWorkbenchServer(sseTestServer);
          }

          // 8. R4 #4 (codex refresh probe): During a real WeCom identity-mapping refresh started between the two SSE cookie reads,
          // SSE returns 503 CONVERSATION_REALTIME_STORAGE_FAILED retryable:true with TEMPORARY_UNAVAILABLE fallback (never 401),
          // bootstrap returns 503 WORKBENCH_AUTH_NOT_READY retryable:true, and the same cookie succeeds afterwards.
          let releaseMappingRefresh: () => void = () => {};
          mappingRefreshGate = new Promise<void>((resolve) => {
            releaseMappingRefresh = resolve;
          });
          let refreshPromise: Promise<unknown> | null = null;
          let refreshTriggered = false;
          const origPoolQueryForRefresh = fixture.pool.query.bind(fixture.pool);
          restore = installQueryInterceptor(fixture.pool, (sql, values) => {
            if (!refreshTriggered && sql.includes('UPDATE pilot_ticket.workbench_auth_session') && sql.includes('SET last_seen_epoch_ms')) {
              refreshTriggered = true;
              return (async () => {
                const updated = await origPoolQueryForRefresh(sql, values);
                refreshPromise = auth.initialize();
                return updated;
              })();
            }
            return undefined;
          });
          try {
            const sseDuringRefresh = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, {
              headers: { cookie: cookieHeader },
            });
            assert.equal(refreshTriggered, true, 'expected mapping refresh to start between SSE cookie reads');
            assert.ok(refreshPromise, 'expected active refreshIdentityMapping promise');
            assert.equal(sseDuringRefresh.status, 503, 'SSE during mapping refresh must return 503 retryable fallback, not 401');
            const sseRefreshBody = asRecord(await sseDuringRefresh.json());
            assert.equal(sseRefreshBody.ok, false);
            assert.deepEqual(sseRefreshBody.error, {
              code: REALTIME_SSE_ERROR_CODES.storageFailed,
              retryable: true,
            });
            const sseRefreshFallback = asRecord(sseRefreshBody.fallback);
            assert.equal(sseRefreshFallback.fallback_required, true);
            assert.equal(sseRefreshFallback.reason, 'TEMPORARY_UNAVAILABLE');
            assert.equal(sseRefreshFallback.strategy, 'POLL_UNTIL_SSE_AVAILABLE');

            const bootstrapDuringRefresh = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, {
              headers: { cookie: cookieHeader },
            });
            assert.equal(bootstrapDuringRefresh.status, 503);
            assert.deepEqual(await bootstrapDuringRefresh.json(), {
              error: { code: WORKBENCH_ERROR_CODES.authNotReady, retryable: true },
            });
          } finally {
            restore();
            releaseMappingRefresh();
            mappingRefreshGate = null;
            if (refreshPromise !== null) {
              await refreshPromise;
            }
          }

          // After the refresh finishes, the exact same cookie succeeds on both bootstrap and SSE.
          const bootstrapAfterRefresh = await fetch(`${baseUrl}/api/lifecycle/bootstrap`, {
            headers: { cookie: cookieHeader },
          });
          assert.equal(bootstrapAfterRefresh.status, 200);
          assert.equal(asRecord(await bootstrapAfterRefresh.json()).principal_id, principalId);

          const sseAbort = new AbortController();
          const sseAfterRefresh = await fetch(`${baseUrl}/api/realtime/events?scope=workbench`, {
            headers: { cookie: cookieHeader },
            signal: sseAbort.signal,
          });
          try {
            assert.equal(sseAfterRefresh.status, 200, 'same cookie must open SSE stream after mapping refresh completes');
            assert.ok((sseAfterRefresh.headers.get('content-type') ?? '').startsWith('text/event-stream'));
          } finally {
            sseAbort.abort();
            await sseAfterRefresh.body?.cancel().catch(() => {});
          }
        });

        await t.test('T41 search principal rechecks propagate classified transient 503 WORKBENCH_STORAGE_FAILED in both phases', async () => {
          // Baseline: healthy search succeeds and performs both transactional principal READ checks.
          const observedPhases: SearchTxPhase[] = [];
          let restoreClient = installClientQueryInterceptor(fixture.pool, (sql, _values, txPhase) => {
            if (txPhase !== null && sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
              observedPhases.push(txPhase);
            }
            return undefined;
          });
          try {
            const healthySearch = await fetch(`${baseUrl}/api/workbench/search?column=pending&range=recent`, {
              headers: { cookie: cookieHeader },
            });
            assert.equal(healthySearch.status, 200);
            assert.deepEqual(observedPhases, ['PHASE_1', 'PHASE_2'], 'both search phases must retain their transactional principal READ check');
          } finally {
            restoreClient();
          }

          // Phase 1 and Phase 2 transactional principal READ timeouts -> 503 WORKBENCH_STORAGE_FAILED retryable:true (not P2_016_ACTION_FAILED).
          for (const targetPhase of ['PHASE_1', 'PHASE_2'] as const) {
            let triggered = false;
            restoreClient = installClientQueryInterceptor(fixture.pool, (sql, _values, txPhase) => {
              if (txPhase === targetPhase && sql.includes('FROM pilot_ticket.pilot_principal AS p')) {
                triggered = true;
                return triggerReal57014(fixture.pool);
              }
              return undefined;
            });
            try {
              const resp = await fetch(`${baseUrl}/api/workbench/search?column=pending&range=recent`, {
                headers: { cookie: cookieHeader },
              });
              assert.equal(triggered, true, `expected fault at search ${targetPhase}`);
              assert.equal(resp.status, 503, `search ${targetPhase} transient must return 503`);
              assert.deepEqual(await resp.json(), CANONICAL_503, `search ${targetPhase} must return WORKBENCH_STORAGE_FAILED`);
            } finally {
              restoreClient();
            }
          }

          // R4 #5: Revoked Proxy and trap-counting transparent Proxy inside search outer catch produce P2_016_ACTION_FAILED (not 500 TypeError) with zero traps.
          const revokedSearch = Proxy.revocable({}, {});
          revokedSearch.revoke();
          let searchProxyTraps = 0;
          const transparentSearchProxy = new Proxy(new WorkbenchError(WORKBENCH_ERROR_CODES.forbidden, 403), {
            getPrototypeOf() { searchProxyTraps += 1; return WorkbenchError.prototype; },
            get() { searchProxyTraps += 1; return undefined; },
          });
          for (const proxyErr of [revokedSearch.proxy, transparentSearchProxy]) {
            let injected = false;
            restoreClient = installClientQueryInterceptor(fixture.pool, (sql, _values, txPhase) => {
              if (txPhase === 'PHASE_1' && sql.includes('platform.physical_epoch_ms')) {
                injected = true;
                return Promise.reject(proxyErr);
              }
              return undefined;
            });
            try {
              const resp = await fetch(`${baseUrl}/api/workbench/search?column=pending&range=recent`, {
                headers: { cookie: cookieHeader },
              });
              assert.equal(injected, true);
              assert.equal(resp.status, 503);
              assert.deepEqual(await resp.json(), {
                error: { code: 'P2_016_ACTION_FAILED', retryable: true },
              });
            } finally {
              restoreClient();
            }
          }
          assert.equal(searchProxyTraps, 0, 'search catch must invoke zero Proxy traps');
        });

        await t.test('ordinary Error with WORKBENCH_STORAGE_FAILED/503 from auth port gives 503, typed WorkbenchErrors keep status/code with or without nested 57014, and R-C aggregate cases map to 503/500', async () => {
          let authMode: 'adapter-503' | 'plain-error' | 'custom-error' | 'ok' = 'adapter-503';
          let customAuthError: unknown = null;
          const customRuntime = createP2016Runtime({
            pool: fixture.pool,
            operationalIntake: { accept: async () => ({ ok: true, duplicate: false, channelMessageId: randomUUID(), result: {} }) },
            publicOrigin: PUBLIC_ORIGIN,
            reporterHmacSecret: 's2b1-synthetic-reporter-hmac-secret-1234567890',
            identityHmacKey: 's2b1-synthetic-identity-key-1234567890',
            workbenchAuthentication: {
              authenticate: async () => {
                if (authMode === 'adapter-503') {
                  throw Object.assign(new Error('auth storage outage'), {
                    code: WORKBENCH_ERROR_CODES.storageFailed,
                    status: 503,
                  });
                }
                if (authMode === 'plain-error') {
                  throw new Error('malformed cookie');
                }
                if (authMode === 'custom-error') {
                  throw customAuthError;
                }
                return {
                  principal_id: principalId,
                  auth_method: 'COOKIE',
                  expires_epoch_ms: String(Date.now() + 60_000),
                  csrf_token: 'synthetic-csrf',
                  public_origin: PUBLIC_ORIGIN,
                };
              },
            },
            flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true, REPORTER_TIMELINE_ENABLED: false, WECOM_TEMPLATE_CARD_ENABLED: false },
          });
          const customStarted = await customRuntime.start();
          assert.ok('address' in customStarted);
          const customBase = `http://127.0.0.1:${customStarted.address.port}`;
          try {
            const apiOutage = await fetch(`${customBase}/api/workbench/bootstrap`);
            assert.equal(apiOutage.status, 503);
            assert.deepEqual(await apiOutage.json(), CANONICAL_503);

            const pageOutage = await fetch(`${customBase}/workbench/app/`);
            assert.equal(pageOutage.status, 503);
            assert.deepEqual(await pageOutage.json(), CANONICAL_503);

            authMode = 'plain-error';
            const plainAuth = await fetch(`${customBase}/api/workbench/bootstrap`);
            assert.equal(plainAuth.status, 401);
            assert.deepEqual(await plainAuth.json(), {
              error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
            });

            // R-A at both HTTP auth catches (/api/ and /workbench/app/): typed WorkbenchError keeps its own status/code
            // with and without a nested 57014 cause, while plain Error wrapping 57014 gives canonical storage 503.
            const pg57014 = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
            authMode = 'custom-error';
            for (const path of ['/api/workbench/bootstrap', '/workbench/app/']) {
              for (const [code, status, retryable] of [
                [WORKBENCH_ERROR_CODES.unauthenticated, 401, false],
                [WORKBENCH_ERROR_CODES.authBusy, 503, true],
              ] as const) {
                customAuthError = new WorkbenchError(code, status);
                const withoutCause = await fetch(`${customBase}${path}`);
                const withoutBody = await withoutCause.json();

                customAuthError = Object.assign(new WorkbenchError(code, status), {
                  cause: new Error('diagnostic', { cause: pg57014 }),
                });
                const withCause = await fetch(`${customBase}${path}`);
                const withBody = await withCause.json();

                assert.equal(withoutCause.status, status);
                assert.equal(withCause.status, status);
                assert.deepEqual(withBody, withoutBody);
                assert.deepEqual(withBody, { error: { code, retryable } });
              }
              customAuthError = new Error('wrapped auth timeout', { cause: pg57014 });
              const plainWrappedAuth = await fetch(`${customBase}${path}`);
              assert.equal(plainWrappedAuth.status, 503);
              assert.deepEqual(await plainWrappedAuth.json(), CANONICAL_503);
            }

            // R4 #5: Revoked Proxy and trap-counting transparent Proxy at HTTP auth catches (/api/lifecycle/bootstrap,
            // /api/workbench/bootstrap, /workbench/app/), publicError, and principal adapter resolvePrincipal.
            let httpAuthProxyTraps = 0;
            const transparentAuthProxy = new Proxy(new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503), {
              getPrototypeOf() { httpAuthProxyTraps += 1; return WorkbenchError.prototype; },
              get() { httpAuthProxyTraps += 1; return undefined; },
            });
            const revokedAuth = Proxy.revocable({}, {});
            revokedAuth.revoke();
            for (const path of ['/api/lifecycle/bootstrap', '/api/workbench/bootstrap', '/workbench/app/']) {
              for (const proxyErr of [revokedAuth.proxy, transparentAuthProxy]) {
                customAuthError = proxyErr;
                const resp = await fetch(`${customBase}${path}`);
                assert.equal(resp.status, 401, `${path} must return base 401 for opaque/revoked Proxy`);
                assert.deepEqual(await resp.json(), {
                  error: { code: WORKBENCH_ERROR_CODES.unauthenticated, retryable: false },
                });
              }
            }
            assert.equal(httpAuthProxyTraps, 0, 'HTTP auth catches must invoke zero Proxy traps');

            // Principal adapter resolvePrincipal returns null (not TypeError) on revoked/transparent Proxy with zero traps.
            let principalProxyTraps = 0;
            const transparentPrincipalProxy = new Proxy(new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503), {
              getPrototypeOf() { principalProxyTraps += 1; return WorkbenchError.prototype; },
              get() { principalProxyTraps += 1; return undefined; },
            });
            const revokedPrincipal = Proxy.revocable({}, {});
            revokedPrincipal.revoke();
            const authAdapter = createPilotWorkbenchAuthorizationAdapter({ pool: fixture.pool });
            for (const proxyErr of [revokedPrincipal.proxy, transparentPrincipalProxy]) {
              const resolved = await authAdapter.resolvePrincipal(
                { principal_id: principalId },
                {
                  queryable: {
                    query: async () => {
                      throw proxyErr;
                    },
                  },
                },
              );
              assert.equal(resolved, null, 'resolvePrincipal must return null for revoked/opaque Proxy');
            }
            assert.equal(principalProxyTraps, 0, 'resolvePrincipal must invoke zero Proxy traps');

            // publicError handles a revoked Proxy cleanly as HTTP 500 without crashing.
            authMode = 'ok';
            const revokedPublic = Proxy.revocable({}, {});
            revokedPublic.revoke();
            const restoreRevokedPublic = installQueryInterceptor(fixture.pool, (sql) => {
              if (sql.includes('FROM pilot_ticket.ticket t WHERE t.id=$1::uuid')) {
                return Promise.reject(revokedPublic.proxy);
              }
              return undefined;
            });
            try {
              const resp = await fetch(`${customBase}/api/tickets/${ticketId}`);
              assert.equal(resp.status, 500);
              assert.deepEqual(await resp.json(), CANONICAL_503);
            } finally {
              restoreRevokedPublic();
            }

            // Non-transient query failures (including plain Error with `errors:[{code:'57014'}]` and impersonating AggregateError subclass) keep HTTP 500.
            class ImpersonatingAggregateError extends Error {}
            Object.defineProperty(ImpersonatingAggregateError.prototype, 'name', {
              value: 'AggregateError',
              configurable: true,
            });
            const impersonatingAggregate = Object.assign(new ImpersonatingAggregateError('fake agg'), {
              errors: [pg57014],
            });
            authMode = 'ok';
            for (const nonTransient of [
              new Error('unexpected failure'),
              Object.assign(new Error('fk'), { code: '23503' }),
              Object.assign(new Error('bad syntax'), { code: '22P02' }),
              Object.assign(new Error('missing table'), { code: '42P01' }),
              Object.assign(new Error('diagnostic errors bag'), { errors: [{ code: '57014' }] }),
              impersonatingAggregate,
            ]) {
              const restore = installQueryInterceptor(fixture.pool, (sql) => {
                if (sql.includes('FROM pilot_ticket.ticket t WHERE t.id=$1::uuid')) {
                  return Promise.reject(nonTransient);
                }
                return undefined;
              });
              try {
                const resp = await fetch(`${customBase}/api/tickets/${ticketId}`);
                assert.equal(resp.status, 500);
                assert.deepEqual(await resp.json(), CANONICAL_503);
              } finally {
                restore();
              }
            }

            // R-C: Shared child reached at depth 16 via primary cause chain and at depth 1 via AggregateError.errors -> HTTP 503.
            const sharedChild = new Error('shared-child', { cause: pg57014 });
            let depth16Chain: Error = sharedChild;
            for (let link = 1; link < 16; link += 1) {
              depth16Chain = new Error(`chain-${link}`, { cause: depth16Chain });
            }
            const convergentAggregate = new AggregateError([sharedChild], 'convergent', { cause: depth16Chain });
            for (const transientWrapper of [
              new Error('wrapped read failure', { cause: pg57014 }),
              convergentAggregate,
            ]) {
              const restoreWrapper = installQueryInterceptor(fixture.pool, (sql) => {
                if (sql.includes('FROM pilot_ticket.ticket t WHERE t.id=$1::uuid')) {
                  return Promise.reject(transientWrapper);
                }
                return undefined;
              });
              try {
                const wrappedResp = await fetch(`${customBase}/api/tickets/${ticketId}`);
                assert.equal(wrappedResp.status, 503);
                assert.deepEqual(await wrappedResp.json(), CANONICAL_503);
              } finally {
                restoreWrapper();
              }
            }

            // R-A: Explicit typed WorkbenchErrors (400, 401, 403, 404, 409, 413, 429, 503 WORKBENCH_AUTH_BUSY, 503 WORKBENCH_STORAGE_FAILED)
            // return identical responses with and without a nested 57014 cause.
            const typedCases: ReadonlyArray<[string, number, boolean]> = [
              [WORKBENCH_ERROR_CODES.requestInvalid, 400, false],
              [WORKBENCH_ERROR_CODES.unauthenticated, 401, false],
              ['P2_016_FORBIDDEN', 403, false],
              ['P2_016_SCOPE_SNAPSHOT_CHANGED', 403, true],
              [WORKBENCH_ERROR_CODES.notFound, 404, false],
              [WORKBENCH_ERROR_CODES.versionConflict, 409, false],
              [WORKBENCH_ERROR_CODES.requestTooLarge, 413, false],
              ['P2_016_SEARCH_RATE_LIMITED', 429, false],
              [WORKBENCH_ERROR_CODES.authBusy, 503, true],
              [WORKBENCH_ERROR_CODES.storageFailed, 503, true],
            ];
            for (const [code, status, retryable] of typedCases) {
              const plainTyped = new WorkbenchError(code, status);
              const withTransientCause = Object.assign(new WorkbenchError(code, status), {
                cause: new Error('diagnostic wrapper', { cause: pg57014 }),
              });
              let injectedError: unknown = plainTyped;
              const restoreTyped = installQueryInterceptor(fixture.pool, (sql) => {
                if (sql.includes('FROM pilot_ticket.ticket t WHERE t.id=$1::uuid')) {
                  return Promise.reject(injectedError);
                }
                return undefined;
              });
              try {
                const withoutResp = await fetch(`${customBase}/api/tickets/${ticketId}`);
                const withoutBody = await withoutResp.json();

                injectedError = withTransientCause;
                const withResp = await fetch(`${customBase}/api/tickets/${ticketId}`);
                const withBody = await withResp.json();

                assert.equal(withoutResp.status, status, `${status} ${code} baseline status`);
                assert.equal(withResp.status, status, `${status} ${code} must not be overridden by nested 57014`);
                assert.deepEqual(withBody, withoutBody, `${status} ${code} must match identically with/without cause`);
                assert.deepEqual(withBody, { error: { code, retryable } });
              } finally {
                restoreTyped();
              }
            }
          } finally {
            await customRuntime.stop();
          }
        });

        await t.test('malformed board/detail cursor timestamp and numeric client_command_id return 400 instead of 500/503', async () => {
          // 1. Board cursor: obtain a real API-issued next_cursor, verify valid replay returns 200 first,
          // then change ONLY `at` to "bad" and verify 400 P2_016_CURSOR_INVALID.
          const boardPage1 = await fetch(`${baseUrl}/api/workbench/board?column=pending&range=recent&limit=1`, {
            headers: { cookie: cookieHeader },
          });
          assert.equal(boardPage1.status, 200);
          const boardBody = asRecord(await boardPage1.json());
          const issuedBoardCursor = boardBody.next_cursor;
          assert.equal(typeof issuedBoardCursor, 'string', 'board limit=1 with two seeded tickets must issue next_cursor');

          const boardReplayOk = await fetch(
            `${baseUrl}/api/workbench/board?column=pending&range=recent&limit=1&cursor=${encodeURIComponent(issuedBoardCursor as string)}`,
            { headers: { cookie: cookieHeader } },
          );
          assert.equal(boardReplayOk.status, 200, 'replaying the unmodified API-issued board cursor must succeed');

          const decodedBoard = decodeCursorP2016(issuedBoardCursor, [
            'v', 'principal', 'scope', 'column', 'range', 'from', 'at', 'kind', 'id', 'order_group',
          ]);
          const badBoardCursor = cursorP2016({ ...decodedBoard, at: 'bad' });
          const boardBad = await fetch(
            `${baseUrl}/api/workbench/board?column=pending&range=recent&limit=1&cursor=${encodeURIComponent(badBoardCursor)}`,
            { headers: { cookie: cookieHeader } },
          );
          assert.equal(boardBad.status, 400);
          assert.deepEqual(await boardBad.json(), {
            error: { code: 'P2_016_CURSOR_INVALID', retryable: false },
          });

          // 2. Detail cursor: add two valid internal notes so detail limit=1 issues a real next_cursor,
          // verify valid replay returns 200 first, then change ONLY `at` to "bad".
          for (const version of [1, 2] as const) {
            const validNoteCommandId = randomUUID();
            const noteSeed = await fetch(`${baseUrl}/api/tickets/${ticketId}/internal-notes`, {
              method: 'POST',
              headers: {
                cookie: cookieHeader,
                origin: PUBLIC_ORIGIN,
                'content-type': 'application/json',
                'x-csrf-token': csrfCookie,
                'idempotency-key': validNoteCommandId,
                'if-match': `"${version}"`,
              },
              body: JSON.stringify({
                client_command_id: validNoteCommandId,
                expected_version: version,
                reason_code: 'WORKBENCH_INTERNAL_NOTE',
                note: `用于生成真实详情游标的合成内部备注 ${version}`,
                external_visible: false,
              }),
            });
            assert.equal(noteSeed.status, 200);
          }

          const detailPage1 = await fetch(`${baseUrl}/api/workbench/items/ticket/${ticketId}?limit=1`, {
            headers: { cookie: cookieHeader },
          });
          assert.equal(detailPage1.status, 200);
          const detailBody = asRecord(await detailPage1.json());
          const issuedDetailCursor = detailBody.next_cursor;
          assert.equal(typeof issuedDetailCursor, 'string', 'detail limit=1 with two internal notes must issue next_cursor');

          const detailReplayOk = await fetch(
            `${baseUrl}/api/workbench/items/ticket/${ticketId}?limit=1&cursor=${encodeURIComponent(issuedDetailCursor as string)}`,
            { headers: { cookie: cookieHeader } },
          );
          assert.equal(detailReplayOk.status, 200, 'replaying the unmodified API-issued detail cursor must succeed');

          const decodedDetail = decodeCursorP2016(issuedDetailCursor, ['kind', 'id', 'at', 'record_id']);
          const badDetailCursor = cursorP2016({ ...decodedDetail, at: 'bad' });
          const detailBad = await fetch(
            `${baseUrl}/api/workbench/items/ticket/${ticketId}?limit=1&cursor=${encodeURIComponent(badDetailCursor)}`,
            { headers: { cookie: cookieHeader } },
          );
          assert.equal(detailBad.status, 400);
          assert.deepEqual(await detailBad.json(), {
            error: { code: 'P2_016_CURSOR_INVALID', retryable: false },
          });

          const commandId = randomUUID();
          const ticketNoteBad = await fetch(`${baseUrl}/api/tickets/${ticketId}/internal-notes`, {
            method: 'POST',
            headers: {
              cookie: cookieHeader,
              origin: PUBLIC_ORIGIN,
              'content-type': 'application/json',
              'x-csrf-token': csrfCookie,
              'idempotency-key': commandId,
              'if-match': '"3"',
            },
            body: JSON.stringify({
              client_command_id: 12345,
              expected_version: 3,
              reason_code: 'WORKBENCH_INTERNAL_NOTE',
              note: '合成备注',
              external_visible: false,
            }),
          });
          assert.equal(ticketNoteBad.status, 400);
          assert.deepEqual(await ticketNoteBad.json(), {
            error: { code: WORKBENCH_ERROR_CODES.idempotencyMismatch, retryable: false },
          });

          const conversationNoteBad = await fetch(`${baseUrl}/api/conversations/${randomUUID()}/internal-notes`, {
            method: 'POST',
            headers: {
              cookie: cookieHeader,
              origin: PUBLIC_ORIGIN,
              'content-type': 'application/json',
              'x-csrf-token': csrfCookie,
              'idempotency-key': commandId,
              'if-match': '"1"',
            },
            body: JSON.stringify({
              client_command_id: 12345,
              expected_row_version: 1,
              text: '合成会话备注',
            }),
          });
          assert.equal(conversationNoteBad.status, 400);
          assert.deepEqual(await conversationNoteBad.json(), {
            error: { code: WORKBENCH_ERROR_CODES.idempotencyMismatch, retryable: false },
          });
        });

        await t.test('GET /health/ready preserves full readiness object and checks.* on transient failure, SS-010 checkout, Incident 032, and 42P01 control', async () => {
          // Establish projection_backlog_drained=true deterministically before the healthy GET.
          assert.ok('coordinator' in runtime);
          await drainProjectionCoordinator(runtime.coordinator);
          const healthyResp = await fetch(`${baseUrl}/health/ready`);
          assert.equal(healthyResp.status, 200);
          const healthyBody = asRecord(await healthyResp.json());
          assert.equal(healthyBody.ok, true);
          const healthyChecks = asRecord(healthyBody.checks);
          assert.equal(healthyChecks.projection_backlog_drained, true);
          assert.equal(healthyChecks.p2_016_schema, true);
          assert.equal(healthyChecks.service_closure_schema, true);
          assert.equal(healthyChecks.fk_indexes_schema, true);

          // 1. Transient 55P03 on marker 031 keeps full readiness object with p2_016_schema=false.
          let restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes("migration_id='031_p2_016_ticket_lifecycle_workbench_notifications'")) {
              return Promise.reject(Object.assign(new Error('lock timeout'), { code: '55P03' }));
            }
            return undefined;
          });
          try {
            const resp = await fetch(`${baseUrl}/health/ready`);
            assert.equal(resp.status, 503);
            const body = asRecord(await resp.json());
            assert.equal(Object.hasOwn(body, 'error'), false, 'readiness must not escape as bare workbench error');
            assert.equal(body.ok, false);
            assert.equal(body.base_service_ready, false);
            const checks = asRecord(body.checks);
            assert.equal(checks.p2_016_schema, false);
            assert.equal(checks.service_closure_schema, true);
            assert.equal(checks.fk_indexes_schema, true);
            assert.throws(
              () => requireWorkbenchSchemas(checks, 'HUMAN_WORKBENCH'),
              /HUMAN_WORKBENCH_SCHEMA_REQUIRED:p2_016_schema/u,
            );
          } finally {
            restore();
          }

          // 2. Real PG18 57014 inside release schema probe (076_fk_indexes) marks only fk_indexes_schema=false.
          restore = installQueryInterceptor(fixture.pool, (sql, values) => {
            if (sql.includes('platform.schema_migration') && Array.isArray(values) && values.includes('076_fk_indexes')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const resp = await fetch(`${baseUrl}/health/ready`);
            assert.equal(resp.status, 503);
            const body = asRecord(await resp.json());
            assert.equal(Object.hasOwn(body, 'error'), false);
            assert.equal(body.ok, false);
            const checks = asRecord(body.checks);
            assert.equal(checks.fk_indexes_schema, false);
            assert.equal(checks.p2_016_schema, true);
            assert.equal(checks.retention_time_contract_schema, true);
            assert.equal(checks.realtime_stream_tail_schema, true);
            assert.throws(
              () => requireWorkbenchSchemas(checks, 'HUMAN_WORKBENCH'),
              /HUMAN_WORKBENCH_SCHEMA_REQUIRED:fk_indexes_schema/u,
            );
          } finally {
            restore();
          }

          // 3. Real PG18 57014 inside closure schema probe marks only service_closure_schema=false.
          restore = installQueryInterceptor(fixture.pool, (sql, values) => {
            if (sql.includes('platform.schema_migration') && Array.isArray(values) && values.includes('071_unified_service_closure')) {
              return triggerReal57014(fixture.pool);
            }
            return undefined;
          });
          try {
            const resp = await fetch(`${baseUrl}/health/ready`);
            assert.equal(resp.status, 503);
            const body = asRecord(await resp.json());
            assert.equal(Object.hasOwn(body, 'error'), false);
            assert.equal(body.ok, false);
            const checks = asRecord(body.checks);
            assert.equal(checks.service_closure_schema, false);
            assert.equal(checks.p2_016_schema, true);
            assert.equal(checks.fk_indexes_schema, true);
            assert.throws(
              () => requireWorkbenchSchemas(checks, 'HUMAN_WORKBENCH'),
              /HUMAN_WORKBENCH_SCHEMA_REQUIRED:service_closure_schema/u,
            );
          } finally {
            restore();
          }

          // 4. 42P01 control on marker 031 keeps today’s exact readiness result.
          restore = installQueryInterceptor(fixture.pool, (sql) => {
            if (sql.includes("migration_id='031_p2_016_ticket_lifecycle_workbench_notifications'")) {
              return Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
            }
            return undefined;
          });
          try {
            const resp = await fetch(`${baseUrl}/health/ready`);
            assert.equal(resp.status, 503);
            const body = asRecord(await resp.json());
            assert.equal(body.ok, false);
            const checks = asRecord(body.checks);
            assert.equal(checks.p2_016_schema, false);
            assert.equal(checks.fk_indexes_schema, true);
            assert.throws(
              () => requireWorkbenchSchemas(checks, 'HUMAN_WORKBENCH'),
              /HUMAN_WORKBENCH_SCHEMA_REQUIRED:p2_016_schema/u,
            );
          } finally {
            restore();
          }

          // 5. R-E: SS-010 checkout marks ss010_catalog=false ONLY on classified transient failures;
          // plain Error, 28P01, and 42P01 at checkout behave as on cce86c3b (HTTP 500 mapper).
          let ss010CheckoutError: unknown = null;
          const ss010PoolProxy = new Proxy(fixture.pool, {
            get(target, prop, receiver) {
              if (prop === 'connect') {
                return async (...args: unknown[]) => {
                  if (ss010CheckoutError !== null) {
                    throw ss010CheckoutError;
                  }
                  return Reflect.apply(target.connect, target, args);
                };
              }
              const value: unknown = Reflect.get(target, prop, receiver);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          const ss010Runtime = createSS010LimitedRuntime({
            pool: ss010PoolProxy,
            operationalIntake: { accept: async () => ({ ok: true, duplicate: false, channelMessageId: randomUUID(), result: {} }) },
            publicOrigin: PUBLIC_ORIGIN,
            reporterHmacSecret: 's2b1-synthetic-reporter-hmac-secret-1234567890',
            identityHmacKey: 's2b1-synthetic-identity-key-1234567890',
            workbenchAuthentication: auth,
            limitedRequestGuard: async () => false,
            flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true },
          }, (pool) => pool);
          const ss010Started = await ss010Runtime.start();
          assert.ok('address' in ss010Started);
          const ss010Base = `http://127.0.0.1:${ss010Started.address.port}`;
          try {
            ss010CheckoutError = Object.assign(new Error('checkout timeout'), { code: '57014' });
            const resp = await fetch(`${ss010Base}/health/ready`);
            assert.equal(resp.status, 503);
            const body = asRecord(await resp.json());
            assert.equal(Object.hasOwn(body, 'error'), false, 'SS-010 checkout transient must not escape as bare error');
            assert.equal(body.ok, false);
            assert.equal(body.base_service_ready, false);
            const checks = asRecord(body.checks);
            assert.equal(checks.ss010_catalog, false);
            assert.equal(checks.p2_016_schema, true);

            for (const nonTransientCheckoutError of [
              new Error('plain checkout failure'),
              Object.assign(new Error('invalid password'), { code: '28P01' }),
              Object.assign(new Error('undefined table'), { code: '42P01' }),
            ]) {
              ss010CheckoutError = nonTransientCheckoutError;
              const nonTransientResp = await fetch(`${ss010Base}/health/ready`);
              assert.equal(nonTransientResp.status, 500, `SS-010 non-transient checkout error must reach HTTP 500 mapper`);
              assert.deepEqual(await nonTransientResp.json(), CANONICAL_503);
            }
          } finally {
            ss010CheckoutError = null;
            await ss010Runtime.stop();
          }

          // 6. Incident runtime exposes enabled p2_012_incident_schema check; transient at migration 032 marks it false and fails startup gate.
          const incidentRuntime = createP2012Runtime({
            pool: fixture.pool,
            operationalIntake: { accept: async () => ({ ok: true, duplicate: false, channelMessageId: randomUUID(), result: {} }) },
            publicOrigin: PUBLIC_ORIGIN,
            reporterHmacSecret: 's2b1-synthetic-reporter-hmac-secret-1234567890',
            identityHmacKey: 's2b1-synthetic-identity-key-1234567890',
            workbenchAuthentication: auth,
            flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true, REPORTER_TIMELINE_ENABLED: false, WECOM_TEMPLATE_CARD_ENABLED: false },
            incidentFlags: { INCIDENT_CORRELATION_ENABLED: true },
          });
          const incidentStarted = await incidentRuntime.start();
          assert.ok('address' in incidentStarted);
          const incidentBase = `http://127.0.0.1:${incidentStarted.address.port}`;
          try {
            assert.ok('coordinator' in incidentRuntime);
            await drainProjectionCoordinator(incidentRuntime.coordinator);
            const incidentHealthy = await fetch(`${incidentBase}/health/ready`);
            assert.equal(incidentHealthy.status, 200);
            const incidentHealthyBody = asRecord(await incidentHealthy.json());
            assert.equal(incidentHealthyBody.ok, true);
            assert.equal(asRecord(incidentHealthyBody.checks).p2_012_incident_schema, true);

            const restore032 = installQueryInterceptor(fixture.pool, (sql) => {
              if (sql.includes("migration_id='032_p2_012_human_confirmed_incident'")) {
                return triggerReal57014(fixture.pool);
              }
              return undefined;
            });
            try {
              const resp = await fetch(`${incidentBase}/health/ready`);
              assert.equal(resp.status, 503);
              const body = asRecord(await resp.json());
              assert.equal(Object.hasOwn(body, 'error'), false);
              assert.equal(body.ok, false);
              assert.equal(body.base_service_ready, false);
              const checks = asRecord(body.checks);
              assert.equal(checks.p2_012_incident_schema, false);
              assert.equal(checks.p2_016_schema, true);
              assert.throws(
                () => requireWorkbenchSchemas(checks, 'HUMAN_WORKBENCH'),
                /HUMAN_WORKBENCH_SCHEMA_REQUIRED:p2_012_incident_schema/u,
              );
              assert.throws(
                () => requireWorkbenchSchemas(checks, 'P2_016'),
                /P2_016_SCHEMA_REQUIRED:p2_012_incident_schema/u,
              );
            } finally {
              restore032();
            }
          } finally {
            await incidentRuntime.stop();
          }
        });
      } finally {
        await runtime.stop();
        await auth.close();
      }
    },
  });
});
