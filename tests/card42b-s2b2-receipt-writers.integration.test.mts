import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { PostgresPool, PostgresPoolClient, PostgresTransaction } from '../app/server/src/platform/postgres-pool.mjs';
import { createPostgresPool } from '../app/server/src/platform/postgres-pool.mjs';
import {
  isCommandStorageFailure,
  createP2016CommandLedger,
} from '../app/server/src/p2-016-ticket-command-ledger.mjs';
import { createP2016TicketCommandFacade } from '../app/server/src/p2-016-ticket-command-facade.mjs';
import { createP2016TicketQuery } from '../app/server/src/p2-016-ticket-query.mjs';
import { createP2016WorkbenchHttp } from '../app/server/src/p2-016-workbench-http.mjs';
import { createP2016ManualReviewFacade } from '../app/server/src/p2-016-manual-review-facade.mjs';
import { createP2016DeliveryControl } from '../app/server/src/p2-016-delivery-control.mjs';
import { createP2012Runtime } from '../app/server/src/p2-012-workbench-assembly.mjs';
import { createPilotAccessService } from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import { createPilotWorkbenchAuthorizationAdapter } from '../app/server/src/p2-006-workbench-authorization.mjs';
import {
  CONVERSATION_CONTROL_ERROR_CODES,
  createAssignedCommunicationAuthorizer,
  createConversationControlService,
  createPilotConversationControlAuthorization,
} from '../app/server/src/p2-005-conversation-control.mjs';
import {
  COMMUNICATION_ERROR_CODES,
  createCommunicationService,
} from '../app/server/src/p2-004-communication-core.mjs';
import {
  createCommunicationDeliveryOperatorPort,
  createCommunicationReconciliationPort,
} from '../app/server/src/p2-004-communication-delivery-worker.mjs';
import { createWorkbenchDeliveryControl } from '../app/server/src/p2-006-workbench-delivery-control.mjs';
import {
  WORKBENCH_ERROR_CODES,
  WorkbenchError,
  createConversationWorkbenchQueryService,
} from '../app/server/src/p2-006-workbench-query.mjs';
import { createConversationWorkbenchCommandFacade } from '../app/server/src/p2-006-workbench-command-facade.mjs';
import {
  closeConversationWorkbenchServer,
  createConversationWorkbenchHttpServer,
  listenConversationWorkbenchServer,
} from '../app/server/src/p2-006-workbench-http.mjs';
import { appendRealtimeEvent } from '../app/server/src/p2-003-realtime-event-log.mjs';
import {
  buildConversationSessionScope,
  buildConversationThreadIdentity,
} from '../app/server/src/p2-001-conversation-contracts.mjs';
import { formatEpochMsToShanghaiLocal } from '../app/server/src/platform/time-contract.mjs';
import { selfHandlingSchemaReady } from '../app/server/src/workbench-ticket-self-handling.mjs';
import { ownerTransferSchemaReady } from '../app/server/src/p2-012-owner-transfer-schema.mjs';
import { migrateP2012 } from '../app/server/scripts/p2-012-migrate.mjs';
import { migrateIncidentInternalNotes } from '../app/server/scripts/incident-internal-notes-migrate.mjs';
import { migrateIncidentPublicProgress } from '../app/server/scripts/incident-public-progress-migrate.mjs';
import { migrateIncidentOwnerTransfer } from '../app/server/scripts/incident-owner-transfer-migrate.mjs';
import type { ManualReporterDirectoryOptions, VerifiedManualReportCommand } from '../contracts/workbench_reporter_candidates_contracts.js';
import type { WorkbenchFollowCommand } from '../contracts/workbench_item_follow_contracts.js';
import type { IncidentOwnerTransferHostOptions } from '../contracts/workbench_incident_owner_transfer_contracts.js';
import type { P2012RuntimeOptions } from '../app/server/src/p2-012-workbench-assembly.mjs';
import { assertNoP2015Residual, withP2015IsolatedDatabase, applyThrough022 } from './helpers/p2-015-postgres-harness.mjs';
import { applyThrough031, fixtureP2012 } from './helpers/p2-012-postgres-harness.mjs';
import { ensureCompletionDismissal } from './helpers/completion-dismissal.mjs';
import { createWeb01SchemaTemplate, withWeb01Fixture } from './helpers/web01-workbench-fixture.mjs';
import { observeBlockedQuery } from './helpers/card42b-parent-prelock-timeout.mjs';
import { observeWorkbenchRequest } from './helpers/card42a-sql-observer.mjs';
import { createT18Directory, applyT18ForwardCheck } from './helpers/t18-verified-fixture.mjs';

const DB_PREFIX = 'ticket_card42b_s2b2_';
const DATABASE_URL = process.env.PILOT_DATABASE_URL ?? 'postgresql://petervans@127.0.0.1:5432/postgres';
const CANONICAL_503 = { error: { code: WORKBENCH_ERROR_CODES.storageFailed, retryable: true } };

interface Web01FixtureShape {
  origin: string;
  backendOrigin: string;
  pool: PostgresPool;
  databaseUrl: string;
  databaseConnection: { host: string; port: number; user: string; password?: string; database: string };
  principals: { id: string; wecom_user_id: string; display_name: string }[];
  cookies: string[];
  tickets: { ticket: { id: string; version: number }; intake: { intakeId: string } }[];
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  assert.equal(typeof value, 'string');
  assert.ok(value);
  return value as string;
}

// Only migrations are shared. Each receipt race still owns its own fresh
// database, runtime, locks and clock, under the original scenario deadline.
let schemaTemplate: Awaited<ReturnType<typeof createWeb01SchemaTemplate>> | undefined;
before(async () => { schemaTemplate = await createWeb01SchemaTemplate(); });
after(async () => {
  await schemaTemplate?.close();
  await assertNoP2015Residual({ databaseUrl: process.env.PILOT_DATABASE_URL });
});

async function withS2b2Web01Fixture<T>(
  run: (fixture: Web01FixtureShape) => Promise<T>,
  options: Parameters<typeof withWeb01Fixture>[1] = {},
): Promise<T> {
  const previousPrefix = process.env.TICKET_TEST_DB_PREFIX;
  process.env.TICKET_TEST_DB_PREFIX = DB_PREFIX;
  try {
    return await withWeb01Fixture(run, options, schemaTemplate);
  } finally {
    if (previousPrefix === undefined) delete process.env.TICKET_TEST_DB_PREFIX;
    else process.env.TICKET_TEST_DB_PREFIX = previousPrefix;
  }
}

async function reserveLoopbackPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())));
  return address.port;
}

async function bootstrapCsrf(origin: string, cookie: string): Promise<string> {
  const response = await fetch(`${origin}/api/lifecycle/bootstrap`, { headers: { cookie } });
  assert.equal(response.status, 200);
  return asString(asRecord(await response.json()).csrf_token);
}

// ============================================================================
// Acceptance Case A: Ticket ledger (#233 r4 HIGH 3 + post-receipt 55P03/57014)
// ============================================================================

test('Case A1: add-note post-savepoint WorkbenchError(WORKBENCH_STORAGE_FAILED, 503) rolls back with zero receipts, then original UUID succeeds and replays', async () => {
  await withS2b2Web01Fixture(async (fixture) => {
    const ticketId = fixture.tickets[0]?.ticket.id;
    const actor = fixture.principals[0];
    assert.ok(ticketId && actor);
    const query = createP2016TicketQuery({ pool: fixture.pool, enabled: true });
    const reviews = createP2016ManualReviewFacade({ pool: fixture.pool, enabled: true, query });
    const deliveryControl = createP2016DeliveryControl({ pool: fixture.pool, query, enabled: true });

    let lockCalls = 0;
    let savepointObserved = false;
    let failInsideSavepoint = true;
    let injectedInsideSavepoint = 0;
    const realtimeProjector = Object.assign(
      async () => undefined,
      {
        async lock(_tx: PostgresTransaction) {
          lockCalls += 1;
          // Arm only after SAVEPOINT p2016_business is observed (first projector lock inside the business savepoint).
          if (failInsideSavepoint && savepointObserved) {
            injectedInsideSavepoint += 1;
            throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503);
          }
        },
      },
    );

    const ticketsFacade = createP2016TicketCommandFacade({
      pool: fixture.pool,
      enabled: true,
      query,
      realtimeProjector,
    });
    const p2016Handler = createP2016WorkbenchHttp({
      query,
      tickets: ticketsFacade,
      reviews,
      deliveryControl,
      enabled: true,
    });
    const authContext = Object.freeze({
      principal_id: actor.id,
      auth_method: 'BEARER' as const,
      expires_epoch_ms: String(Date.now() + 300_000),
    });
    const stubQuery = createConversationWorkbenchQueryService({
      pool: fixture.pool,
      authorize: createPilotWorkbenchAuthorizationAdapter({ pool: fixture.pool }),
      enabled: true,
    });
    const stubFacade = createConversationWorkbenchCommandFacade({
      controlService: createConversationControlService({
        pool: fixture.pool,
        enabled: true,
        authorize: createPilotConversationControlAuthorization({ pool: fixture.pool }),
        realtimeAppender: appendRealtimeEvent,
      }),
      communicationService: createCommunicationService({ pool: fixture.pool, enabled: true }),
      deliveryControl: createWorkbenchDeliveryControl({
        pool: fixture.pool,
        authorize: createPilotWorkbenchAuthorizationAdapter({ pool: fixture.pool }),
        enabled: true,
        operatorPort: createCommunicationDeliveryOperatorPort({ pool: fixture.pool }),
        reconciliationPort: createCommunicationReconciliationPort({ pool: fixture.pool }),
      }),
      authorize: createPilotWorkbenchAuthorizationAdapter({ pool: fixture.pool }),
      enabled: true,
    });

    const server = createConversationWorkbenchHttpServer({
      enabled: true,
      queryService: stubQuery,
      commandFacade: stubFacade,
      authenticate: () => authContext,
      authenticatedHandler: p2016Handler,
    });
    const { port } = await listenConversationWorkbenchServer(server);
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const detailRes = await fetch(`${baseUrl}/api/tickets/${ticketId}`, {
        headers: { authorization: 'Bearer synthetic-s2b2' },
      });
      assert.equal(detailRes.status, 200);
      const before = asRecord(await detailRes.json());
      const commandId = randomUUID();
      const body = {
        client_command_id: commandId,
        expected_version: before.version,
        reason_code: 'WORKBENCH_NOTE',
        note: '合成备注：验证 savepoint 后显式存储 503 回滚',
        external_visible: false,
      };
      const send = () =>
        fetch(`${baseUrl}/api/tickets/${ticketId}/notes`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer synthetic-s2b2',
            'content-type': 'application/json',
            'idempotency-key': commandId,
            'if-match': `"${String(before.version)}"`,
          },
          body: JSON.stringify(body),
        });

      const observed = await observeWorkbenchRequest(fixture.pool, send, async (sql) => {
        if (sql.includes('SAVEPOINT p2016_business')) savepointObserved = true;
      });
      const failed = observed.value;
      assert.equal(failed.status, 503);
      assert.deepEqual(await failed.json(), CANONICAL_503);
      assert.equal(savepointObserved, true, 'injection must arm only after SAVEPOINT p2016_business');
      assert.equal(injectedInsideSavepoint, 1);
      assert.ok(lockCalls >= 3, 'two authorize() locks plus the first lock inside SAVEPOINT p2016_business');

      const receiptsAfterFail = await fixture.pool.query(
        'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
        [commandId],
      );
      assert.equal(receiptsAfterFail.rowCount, 0, 'explicit storage 503 inside savepoint must leave zero receipts');

      failInsideSavepoint = false;
      const recovered = await send();
      assert.equal(recovered.status, 200);
      const recoveredBody = asRecord(await recovered.json());
      assert.equal(recoveredBody.ok, true);
      assert.equal(recoveredBody.replayed, false);

      const replayed = await send();
      assert.equal(replayed.status, 200);
      const replayedBody = asRecord(await replayed.json());
      assert.deepEqual(replayedBody, { ...recoveredBody, replayed: true });

      const receiptsAfterSuccess = await fixture.pool.query<{ state: string }>(
        'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
        [commandId],
      );
      assert.deepEqual(receiptsAfterSuccess.rows, [{ state: 'COMMITTED' }]);
    } finally {
      await closeConversationWorkbenchServer(server);
    }
  });
});

for (const [setting, sqlState] of [
  ['lock_timeout', '55P03'],
  ['statement_timeout', '57014'],
] as const) {
  test(`Case A2: real PG18 ${sqlState} (${setting}) after receipt row insert rolls back with zero receipts, then same UUID succeeds and replays`, async () => {
    await withS2b2Web01Fixture(async (fixture) => {
      const ticketId = fixture.tickets[0]?.ticket.id;
      const cookie = fixture.cookies[0];
      assert.ok(ticketId && cookie);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);
      const beforeRes = await fetch(`${fixture.origin}/api/tickets/${ticketId}`, { headers: { cookie } });
      assert.equal(beforeRes.status, 200);
      const before = asRecord(await beforeRes.json());

      const commandId = randomUUID();
      const body = {
        client_command_id: commandId,
        expected_version: before.version,
        reason_code: 'WORKBENCH_NOTE',
        note: `合成备注：回执后真实 ${sqlState} 回滚`,
        external_visible: false,
      };
      const send = () =>
        fetch(`${fixture.origin}/api/tickets/${ticketId}/notes`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': commandId,
            'if-match': `"${String(before.version)}"`,
          },
          body: JSON.stringify(body),
        });

      const gate = await fixture.pool.connect();
      let pending: Promise<{ value: Response; sql: string[] }> | undefined;
      try {
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE pilot_ticket.ticket_event IN SHARE MODE');
        let receiptInserted = false;
        let armed = 0;
        pending = observeWorkbenchRequest(fixture.pool, send, async (sql, owner) => {
          if (sql.includes('INSERT INTO pilot_ticket.ticket_command_receipt')) receiptInserted = true;
          if (receiptInserted && sql.includes('INSERT INTO pilot_ticket.ticket_event')) {
            armed += 1;
            await owner.query(setting === 'lock_timeout' ? 'SET LOCAL statement_timeout=0' : 'SET LOCAL lock_timeout=0');
            await owner.query(
              setting === 'lock_timeout' ? "SET LOCAL lock_timeout='300ms'" : "SET LOCAL statement_timeout='300ms'",
            );
          }
        });
        void pending.catch(() => {});
        await observeBlockedQuery(gate, /INSERT INTO pilot_ticket\.ticket_event/u);
        assert.equal(armed, 1);

        const timedOut = (await pending).value;
        assert.equal(timedOut.status, 503);
        assert.deepEqual(await timedOut.json(), CANONICAL_503);
        const receiptRows = await fixture.pool.query(
          'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [commandId],
        );
        assert.equal(receiptRows.rowCount, 0, `${sqlState} after receipt insert must commit zero receipt rows`);
      } finally {
        try {
          await gate.query('ROLLBACK');
        } finally {
          gate.release();
          await pending?.catch(() => {});
        }
      }

      const retry = await send();
      assert.equal(retry.status, 200);
      const retryBody = asRecord(await retry.json());
      assert.equal(retryBody.ok, true);
      assert.equal(retryBody.replayed, false);

      const replay = await send();
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), { ...retryBody, replayed: true });
    });
  });
}

// ============================================================================
// Acceptance Case B: Manual report late verification & adapter storage-503
// ============================================================================

test('Case B1: manual report 2s HTTP deadline while verification waits on advisory lock (real 55P03 arrives later) leaves UUID recoverable, keeps slot fenced and principal recheck', { timeout: 30_000 }, async () => {
  const source = createT18Directory();
  let mode: 'LOCK_WAIT' | 'ALLOW' = 'LOCK_WAIT';
  let advisoryPool: PostgresPool | null = null;
  let verifyEntered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    verifyEntered = resolve;
  });
  let adapterSettled!: (err: unknown) => void;
  const settledPromise = new Promise<unknown>((resolve) => {
    adapterSettled = resolve;
  });
  let verifyCalls = 0;

  const directory: ManualReporterDirectoryOptions = {
    ...source.directory,
    port: {
      searchAuthorizedCandidates: source.directory.port.searchAuthorizedCandidates,
      async verifyAuthorizedCandidate(input) {
        verifyCalls += 1;
        if (mode === 'ALLOW') {
          return source.directory.port.verifyAuthorizedCandidate(input);
        }
        assert.ok(advisoryPool);
        const client = await advisoryPool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SET LOCAL lock_timeout='3200ms'");
          verifyEntered();
          await client.query('SELECT pg_advisory_xact_lock(4262201)');
          await client.query('COMMIT');
          return source.directory.port.verifyAuthorizedCandidate(input);
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          adapterSettled(error);
          throw error;
        } finally {
          client.release();
        }
      },
    },
  };

  await withS2b2Web01Fixture(
    async (fixture) => {
      const actor = fixture.principals[0];
      const cookie = fixture.cookies[0];
      assert.ok(actor && cookie);
      source.setPrincipal(actor.id);
      await applyT18ForwardCheck(fixture.pool);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);
      advisoryPool = createPostgresPool({
        ...fixture.databaseConnection,
        max: 2,
        connectionTimeoutMillis: 5000,
        application_name: 's2b2_advisory_verifier',
      });

      const gate = await advisoryPool.connect();
      const commandId = randomUUID();
      const body: VerifiedManualReportCommand = {
        schema_version: 1,
        client_command_id: commandId,
        source: 'PHONE',
        description: '合成核实代录：2秒超时后原UUID可恢复',
        location: { text: null, unknown: true },
        reporter: {
          verification: 'VERIFIED_SELECTION',
          candidate_ref: source.candidate.candidate_ref,
          candidate_version: source.candidate.candidate_version,
        },
      };
      const post = (payload: VerifiedManualReportCommand) =>
        fetch(`${fixture.origin}/api/workbench/reports`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': payload.client_command_id,
          },
          body: JSON.stringify(payload),
        });

      try {
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock(4262201)');

        const firstPromise = post(body);
        await enteredPromise;
        await observeBlockedQuery(gate, /pg_advisory_xact_lock\(4262201\)/u);

        // 2s HTTP deadline fires before the 3.2s lock_timeout.
        const timedOut = await firstPromise;
        assert.equal(timedOut.status, 503);
        const timedOutBody = asRecord(await timedOut.json());
        assert.deepEqual(timedOutBody, { error: { code: 'P2_016_ACTION_FAILED', retryable: true } });

        // Zero receipt rows committed — never terminal FAILED.
        const receiptAfterTimeout = await fixture.pool.query(
          'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [commandId],
        );
        assert.equal(receiptAfterTimeout.rowCount, 0);

        // While the unsettled adapter is still waiting on the lock, the single-flight slot remains occupied.
        const busySearch = await fetch(`${fixture.origin}/api/workbench/reporter-candidates?q=${encodeURIComponent('合成')}&limit=2`, {
          headers: { cookie },
        });
        assert.equal(busySearch.status, 503);
        assert.equal(verifyCalls, 1, 'occupied port slot must stay fenced until unsettled adapter settles');

        // Real PG 55P03 arrives after the 2s HTTP deadline.
        const lateError = await settledPromise;
        assert.equal((lateError as { code?: unknown }).code, '55P03');

        await gate.query('COMMIT');
        // Wait one macrotask for task.finally() to clear inFlight.
        await new Promise<void>((resolve) => setImmediate(resolve));

        mode = 'ALLOW';
        const recovered = await post(body);
        assert.equal(recovered.status, 202);
        const recoveredBody = asRecord(await recovered.json());
        assert.equal(recoveredBody.ok, true);
        assert.equal(recoveredBody.replayed, false);
        assert.equal(verifyCalls, 2);

        const receiptAfterRecover = await fixture.pool.query<{ state: string }>(
          'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [commandId],
        );
        assert.deepEqual(receiptAfterRecover.rows, [{ state: 'COMMITTED' }]);
      } finally {
        try {
          await gate.query('ROLLBACK');
        } finally {
          gate.release();
          await advisoryPool.end();
        }
      }
    },
    {
      workbenchManualReportsEnabled: true,
      workbenchReporterCandidatesEnabled: true,
      workbenchDraftRecoveryEnabled: true,
      manualReporterDirectory: directory,
    },
  );
});

test('Case B2: adapter Error with {code: WORKBENCH_STORAGE_FAILED, status: 503} (no local prototype), immediate and after HTTP response, writes no FAILED receipt', { timeout: 20_000 }, async () => {
  const source = createT18Directory();
  let faultMode: 'IMMEDIATE' | 'LATE' | 'ALLOW' = 'IMMEDIATE';
  let lateEntered!: () => void;
  const lateEnteredPromise = new Promise<void>((resolve) => {
    lateEntered = resolve;
  });
  let triggerLateRejection!: () => void;
  const releaseLateRejection = new Promise<void>((resolve) => {
    triggerLateRejection = resolve;
  });
  let lateSettled!: () => void;
  const lateSettledPromise = new Promise<void>((resolve) => {
    lateSettled = resolve;
  });

  const directory: ManualReporterDirectoryOptions = {
    ...source.directory,
    port: {
      searchAuthorizedCandidates: source.directory.port.searchAuthorizedCandidates,
      async verifyAuthorizedCandidate(input) {
        if (faultMode === 'IMMEDIATE') {
          throw Object.assign(new Error('adapter storage outage'), {
            code: WORKBENCH_ERROR_CODES.storageFailed,
            status: 503,
          });
        }
        if (faultMode === 'LATE') {
          lateEntered();
          await releaseLateRejection;
          lateSettled();
          throw Object.assign(new Error('late adapter storage outage'), {
            code: WORKBENCH_ERROR_CODES.storageFailed,
            status: 503,
          });
        }
        return source.directory.port.verifyAuthorizedCandidate(input);
      },
    },
  };

  await withS2b2Web01Fixture(
    async (fixture) => {
      const actor = fixture.principals[0];
      const cookie = fixture.cookies[0];
      assert.ok(actor && cookie);
      source.setPrincipal(actor.id);
      await applyT18ForwardCheck(fixture.pool);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);

      const post = (commandId: string) => {
        const body: VerifiedManualReportCommand = {
          schema_version: 1,
          client_command_id: commandId,
          source: 'PHONE',
          description: '合成核实代录：适配器存储503不写终态',
          location: { text: null, unknown: true },
          reporter: {
            verification: 'VERIFIED_SELECTION',
            candidate_ref: source.candidate.candidate_ref,
            candidate_version: source.candidate.candidate_version,
          },
        };
        return fetch(`${fixture.origin}/api/workbench/reports`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': commandId,
          },
          body: JSON.stringify(body),
        });
      };

      // 1. Immediate adapter storage 503 without WorkbenchError prototype.
      const immediateUuid = randomUUID();
      const immediateRes = await post(immediateUuid);
      assert.equal(immediateRes.status, 503);
      assert.deepEqual(await immediateRes.json(), CANONICAL_503);
      assert.equal(
        (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [immediateUuid])).rowCount,
        0,
      );

      faultMode = 'ALLOW';
      const immediateRetry = await post(immediateUuid);
      assert.equal(immediateRetry.status, 202);

      // 2. Adapter rejects with storage 503 only AFTER the test has observed the HTTP 503 response.
      faultMode = 'LATE';
      const lateUuid = randomUUID();
      const latePending = post(lateUuid);
      await lateEnteredPromise;
      const lateRes = await latePending;
      assert.equal(lateRes.status, 503);
      const lateBody = asRecord(await lateRes.json());
      assert.equal(asRecord(lateBody.error).retryable, true);
      triggerLateRejection();
      await lateSettledPromise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(
        (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [lateUuid])).rowCount,
        0,
      );

      faultMode = 'ALLOW';
      const lateRetry = await post(lateUuid);
      assert.equal(lateRetry.status, 202);
    },
    {
      workbenchManualReportsEnabled: true,
      workbenchReporterCandidatesEnabled: true,
      workbenchDraftRecoveryEnabled: true,
      manualReporterDirectory: directory,
    },
  );
});

// ============================================================================
// Acceptance Case C: Malformed directory proof (#233 r4 HIGH 1)
// Acceptance Case D: Manual-report replay status (#232 a, #233 r4 MEDIUM)
// ============================================================================

test('Cases C & D: malformed proof.account_status leaves UUID recoverable; stored FORBIDDEN replays 403 and stored VERSION_CONFLICT replays 409', async () => {
  const source = createT18Directory();
  let mode: 'EMPTY_STATUS' | 'UNKNOWN_STATUS' | 'EMPTY_BINDING' | 'INACTIVE' | 'FORBIDDEN' | 'VALID' = 'EMPTY_STATUS';

  const directory: ManualReporterDirectoryOptions = {
    ...source.directory,
    port: {
      searchAuthorizedCandidates: source.directory.port.searchAuthorizedCandidates,
      async verifyAuthorizedCandidate(input) {
        if (mode === 'FORBIDDEN') throw new WorkbenchError('P2_016_FORBIDDEN', 403);
        const raw = asRecord(await source.directory.port.verifyAuthorizedCandidate(input));
        const proof = asRecord(raw.proof);
        if (mode === 'EMPTY_STATUS') proof.account_status = '';
        else if (mode === 'UNKNOWN_STATUS') proof.account_status = 'UNKNOWN';
        else if (mode === 'EMPTY_BINDING') proof.binding_state = '';
        else if (mode === 'INACTIVE') proof.account_status = 'INACTIVE';
        return raw;
      },
    },
  };

  await withS2b2Web01Fixture(
    async (fixture) => {
      const actor = fixture.principals[0];
      const cookie = fixture.cookies[0];
      assert.ok(actor && cookie);
      source.setPrincipal(actor.id);
      await applyT18ForwardCheck(fixture.pool);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);

      const post = (commandId: string) => {
        const body: VerifiedManualReportCommand = {
          schema_version: 1,
          client_command_id: commandId,
          source: 'PHONE',
          description: '合成核实代录：异常证明与业务拒绝重放状态验证',
          location: { text: null, unknown: true },
          reporter: {
            verification: 'VERIFIED_SELECTION',
            candidate_ref: source.candidate.candidate_ref,
            candidate_version: source.candidate.candidate_version,
          },
        };
        return fetch(`${fixture.origin}/api/workbench/reports`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': commandId,
          },
          body: JSON.stringify(body),
        });
      };

      // Case C: empty account_status, unknown account_status, and empty binding_state stay recoverable (no FAILED receipt).
      for (const badMode of ['EMPTY_STATUS', 'UNKNOWN_STATUS', 'EMPTY_BINDING'] as const) {
        mode = badMode;
        const uuid = randomUUID();
        const bad = await post(uuid);
        assert.equal(bad.status, 503, badMode);
        assert.deepEqual(await bad.json(), { error: { code: 'P2_016_ACTION_FAILED', retryable: true } });
        assert.equal(
          (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [uuid])).rowCount,
          0,
          `${badMode} must not write a terminal receipt`,
        );
        const ack = await fetch(`${fixture.origin}/api/workbench/reports/commands/${uuid}`, { headers: { cookie } });
        assert.equal(ack.status, 200);
        assert.deepEqual(await ack.json(), { client_command_id: uuid, state: 'UNKNOWN' });

        mode = 'VALID';
        const recovered = await post(uuid);
        assert.equal(recovered.status, 202, `${badMode} UUID must succeed once valid proof returns`);
      }

      // Case D1: confirmed INACTIVE -> 409 FAILED receipt -> after directory recovers, replay stays 409 (never 503).
      mode = 'INACTIVE';
      const conflictUuid = randomUUID();
      const conflictFirst = await post(conflictUuid);
      assert.equal(conflictFirst.status, 409);
      const conflictFirstBody = asRecord(await conflictFirst.json());
      assert.deepEqual(conflictFirstBody.error, { code: 'P2_016_VERSION_CONFLICT', retryable: false });

      mode = 'VALID';
      const conflictReplay = await post(conflictUuid);
      assert.equal(conflictReplay.status, 409, 'stored P2_016_VERSION_CONFLICT must replay as 409, not 503');
      assert.deepEqual(await conflictReplay.json(), {
        ok: false,
        error: { code: 'P2_016_VERSION_CONFLICT', retryable: false },
        replayed: true,
      });

      // Case D2: confirmed FORBIDDEN -> 403 FAILED receipt -> after directory recovers, replay stays 403 (never 503).
      mode = 'FORBIDDEN';
      const forbiddenUuid = randomUUID();
      const forbiddenFirst = await post(forbiddenUuid);
      assert.equal(forbiddenFirst.status, 403);
      const forbiddenFirstBody = asRecord(await forbiddenFirst.json());
      assert.deepEqual(forbiddenFirstBody.error, { code: 'P2_016_FORBIDDEN', retryable: false });

      mode = 'VALID';
      const forbiddenReplay = await post(forbiddenUuid);
      assert.equal(forbiddenReplay.status, 403, 'stored P2_016_FORBIDDEN must replay as 403, not 503');
      assert.deepEqual(await forbiddenReplay.json(), {
        ok: false,
        error: { code: 'P2_016_FORBIDDEN', retryable: false },
        replayed: true,
      });
    },
    {
      workbenchManualReportsEnabled: true,
      workbenchReporterCandidatesEnabled: true,
      workbenchDraftRecoveryEnabled: true,
      manualReporterDirectory: directory,
    },
  );
});

// ============================================================================
// Acceptance Case E: Legacy outbound reply & internal-note replay (reporterPrivateReplies=false)
// + Case H controls for 23503 FK, 22P05 invalid text, and Control/Comm port resolution
// ============================================================================

test('Cases E & H: legacy reply/internal-note replay after lost COMMIT ack and version 1->2, plus 23503/22P05=400 and Control/Comm resolve {ok:false}', async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: DATABASE_URL,
    purpose: 'legacycomm',
    namePrefix: DB_PREFIX,
    run: async ({ pool }: { pool: PostgresPool }) => {
      await applyThrough022(pool);
      const access = createPilotAccessService({ pool });
      const agent = await access.upsertPrincipal({
        wecomUserId: 's2b2_legacy_agent',
        displayName: '合成坐席甲',
        roles: ['ADMIN', 'HANDLER'],
        resolverTeamIds: ['PILOT_IT'],
      });
      const otherAdmin = await access.upsertPrincipal({
        wecomUserId: 's2b2_legacy_other_admin',
        displayName: '合成坐席乙',
        roles: ['ADMIN'],
        resolverTeamIds: ['PILOT_IT'],
      });

      const now = new Date();
      const nowLocal = formatEpochMsToShanghaiLocal(String(now.getTime()));
      const identity = buildConversationThreadIdentity({
        provider: 'WECOM_AIBOT',
        botId: 'bot-s2b2',
        chatType: 'single',
        chatId: null,
        senderUserId: 'reporter-s2b2',
      });
      const thread = await pool.query<{ id: string }>(
        `INSERT INTO conversation.thread(provider,channel_account_id,chat_type,external_thread_key,thread_key,last_activity_at)
         VALUES($1,$2,$3,$4,$5,$6::timestamp without time zone) RETURNING id::text`,
        [identity.provider, identity.channel_account_id, identity.chat_type, identity.external_thread_key, identity.thread_key, nowLocal],
      );
      const threadId = thread.rows[0]?.id;
      assert.ok(threadId);
      const scope = buildConversationSessionScope({
        threadKey: identity.thread_key,
        participantKey: identity.participant_key,
        creationIdempotencyKey: `S2B2:${randomUUID()}`,
      });
      const session = await pool.query<{ id: string; row_version: number }>(
        `INSERT INTO conversation.session(thread_id,participant_key,session_scope_key,creation_idempotency_key,status,control_mode,last_activity_at)
         VALUES($1::uuid,$2,$3,$4,'OPEN','HUMAN',$5::timestamp without time zone) RETURNING id::text,row_version::integer`,
        [threadId, scope.participant_key, scope.session_scope_key, scope.creation_idempotency_key, nowLocal],
      );
      const sessionId = session.rows[0]?.id;
      assert.ok(sessionId);
      await pool.query(
        `INSERT INTO conversation.assignment(session_id,assignment_status,assigned_principal_id,assigned_by_principal_id,assigned_at)
         VALUES($1::uuid,'ASSIGNED',$2::uuid,$2::uuid,$3::timestamp without time zone)`,
        [sessionId, agent.id, nowLocal],
      );

      // Wrap pool.connect to simulate a lost COMMIT ack AFTER PG durably commits.
      let dropNextCommitAck = false;
      const wrappedPool: PostgresPool = Object.create(pool);
      wrappedPool.connect = (async () => {
        const client = await pool.connect();
        const originalQuery = client.query.bind(client);
        const proxyClient: PostgresPoolClient = Object.create(client);
        proxyClient.query = ((first: unknown, ...rest: unknown[]) => {
          const result: unknown = Reflect.apply(originalQuery, undefined, [first, ...rest]);
          if (dropNextCommitAck && first === 'COMMIT' && result instanceof Promise) {
            dropNextCommitAck = false;
            return result.then(() => {
              throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57014' });
            });
          }
          return result;
        }) as PostgresPoolClient['query'];
        proxyClient.release = client.release.bind(client);
        return proxyClient;
      }) as PostgresPool['connect'];

      const authorize = createPilotWorkbenchAuthorizationAdapter({ pool });
      const controlAuthorization = createPilotConversationControlAuthorization({ pool });
      const controlInternalErrors: unknown[] = [];
      const controlService = createConversationControlService({
        pool,
        enabled: true,
        authorize: controlAuthorization,
        realtimeAppender: appendRealtimeEvent,
        now: () => now,
        onInternalError: (err) => controlInternalErrors.push(err),
      });
      // reporterPrivateReplies=false (legacy outbound & internal note paths)
      const communicationService = createCommunicationService({
        pool: wrappedPool,
        enabled: true,
        reporterPrivateReplies: false,
        now: () => now,
        authorizeCommand: createAssignedCommunicationAuthorizer({
          controlService,
          authorization: controlAuthorization,
          featureFlags: {},
        }),
      });
      const deliveryControl = createWorkbenchDeliveryControl({
        pool,
        authorize,
        enabled: true,
        operatorPort: createCommunicationDeliveryOperatorPort({ pool, now: () => now }),
        reconciliationPort: createCommunicationReconciliationPort({ pool, now: () => now }),
      });
      const commandFacade = createConversationWorkbenchCommandFacade({
        controlService,
        communicationService,
        deliveryControl,
        authorize,
        enabled: true,
        now: () => now,
      });
      const queryService = createConversationWorkbenchQueryService({ pool, authorize, enabled: true, now: () => now });

      let activeActorId = agent.id;
      const server = createConversationWorkbenchHttpServer({
        enabled: true,
        queryService,
        commandFacade,
        authenticate: () =>
          Object.freeze({
            principal_id: activeActorId,
            auth_method: 'BEARER' as const,
            expires_epoch_ms: String(Date.now() + 300_000),
          }),
      });
      const { port } = await listenConversationWorkbenchServer(server);
      const baseUrl = `http://127.0.0.1:${port}`;

      try {
        const postSession = (path: string, commandId: string, expectedVersion: number, body: Record<string, unknown>) =>
          fetch(`${baseUrl}/api/conversations/${sessionId}/${path}`, {
            method: 'POST',
            headers: {
              authorization: 'Bearer synthetic-s2b2',
              'content-type': 'application/json',
              'idempotency-key': commandId,
              'if-match': `"${expectedVersion}"`,
            },
            body: JSON.stringify({ client_command_id: commandId, expected_row_version: expectedVersion, ...body }),
          });

        // Case E1: Legacy outbound reply, durable message/outbox/delivery then lost COMMIT ack -> 503.
        const replyUuid = randomUUID();
        dropNextCommitAck = true;
        const firstReply = await postSession('messages', replyUuid, 1, { text: '合成对外回复：已定位网络故障' });
        assert.equal(firstReply.status, 503);
        assert.deepEqual(await firstReply.json(), CANONICAL_503);

        // Confirm message, outbox and delivery are durably committed in PG.
        const durableReply = await pool.query<{ msg_id: string; outbox_id: string; delivery_id: string }>(
          `SELECT m.id::text AS msg_id, o.id::text AS outbox_id, d.id::text AS delivery_id
             FROM communication.message m
             JOIN communication.outbox o ON o.message_id=m.id
             JOIN communication.delivery d ON d.outbox_id=o.id
            WHERE m.client_command_id=$1::uuid`,
          [replyUuid],
        );
        assert.equal(durableReply.rowCount, 1);

        // Advance active session version 1 -> 2.
        await pool.query('UPDATE conversation.session SET row_version=2 WHERE id=$1::uuid', [sessionId]);

        // Same authorized actor retries original UUID / version 1 / body -> replays original result, NOT 409.
        const replayReply = await postSession('messages', replyUuid, 1, { text: '合成对外回复：已定位网络故障' });
        assert.equal(replayReply.status, 202);
        const replayReplyBody = asRecord(await replayReply.json());
        assert.equal(replayReplyBody.replayed, true);
        assert.equal(replayReplyBody.command_status, 'REPLAYED');
        assert.equal(replayReplyBody.message_id, durableReply.rows[0]?.msg_id);
        assert.equal(replayReplyBody.outbox_id, durableReply.rows[0]?.outbox_id);
        assert.deepEqual(replayReplyBody.delivery_ids, [durableReply.rows[0]?.delivery_id]);

        // Different authorized actor with the same UUID must NOT replay another actor's message (actor-scoped -> 409).
        activeActorId = otherAdmin.id;
        const otherActorRetry = await postSession('messages', replyUuid, 1, { text: '合成对外回复：已定位网络故障' });
        assert.equal(otherActorRetry.status, 409);
        activeActorId = agent.id;

        // Genuine stale version with a fresh UUID still returns 409.
        const genuineStale = await postSession('messages', randomUUID(), 1, { text: '合成新意图冲突' });
        assert.equal(genuineStale.status, 409);

        // Case E2: Legacy internal note, durable persist then lost COMMIT ack -> 503, then replay after version 2 -> 3.
        const noteUuid = randomUUID();
        dropNextCommitAck = true;
        const firstNote = await postSession('internal-notes', noteUuid, 2, { text: '合成内部备注：待复核' });
        assert.equal(firstNote.status, 503);
        assert.deepEqual(await firstNote.json(), CANONICAL_503);

        const durableNote = await pool.query<{ id: string }>(
          'SELECT id::text FROM communication.message WHERE client_command_id=$1::uuid',
          [noteUuid],
        );
        assert.equal(durableNote.rowCount, 1);

        await pool.query('UPDATE conversation.session SET row_version=3 WHERE id=$1::uuid', [sessionId]);
        const replayNote = await postSession('internal-notes', noteUuid, 2, { text: '合成内部备注：待复核' });
        assert.equal(replayNote.status, 201);
        const replayNoteBody = asRecord(await replayNote.json());
        assert.equal(replayNoteBody.replayed, true);
        assert.equal(replayNoteBody.command_status, 'REPLAYED');
        assert.equal(replayNoteBody.message_id, durableNote.rows[0]?.id);

        // Case H Control 1: nonexistent reply_to_item_id (PG 23503 FK) on legacy reply -> 400 (NOT 503).
        const missingReplyTarget = await postSession('messages', randomUUID(), 3, {
          text: '合成引用不存在消息',
          reply_to_item_id: randomUUID(),
        });
        assert.equal(missingReplyTarget.status, 400);
        assert.equal(asRecord(asRecord(await missingReplyTarget.json()).error).code, WORKBENCH_ERROR_CODES.requestInvalid);

        // Case H Control 2: invalid text containing NUL (22P05) on internal note -> 400 (NOT 503).
        const nulText = await postSession('internal-notes', randomUUID(), 3, { text: 'a\u0000b' });
        assert.equal(nulText.status, 400);
        assert.equal(asRecord(asRecord(await nulText.json()).error).code, WORKBENCH_ERROR_CODES.requestInvalid);

        // Case H Control 3: direct callers of Control & Communication ports still resolve {ok:false,...} on transient 57014 (never reject).
        const failingPool: PostgresPool = Object.create(pool);
        failingPool.connect = (async () => {
          throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        }) as PostgresPool['connect'];
        failingPool.query = (async () => {
          throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        }) as PostgresPool['query'];

        const directControl = createConversationControlService({
          pool: failingPool,
          enabled: true,
          authorize: controlAuthorization,
          realtimeAppender: appendRealtimeEvent,
          onInternalError: (err) => controlInternalErrors.push(err),
        });
        const controlRes = await directControl.takeoverSession({
          command_type: 'TAKEOVER',
          session_id: sessionId,
          client_command_id: randomUUID(),
          idempotency_scope: 'DIRECT_CONTROL_TEST',
          expected_row_version: 3,
          actor_principal_id: agent.id,
          target_principal_id: agent.id,
          reason_code: 'TEST',
        });
        assert.deepEqual(controlRes, {
          ok: false,
          error: { code: CONVERSATION_CONTROL_ERROR_CODES.storageFailed, retryable: true },
        });
        assert.ok(controlInternalErrors.length >= 1, 'Control port must still invoke onInternalError');

        const directComm = createCommunicationService({
          pool: failingPool,
          enabled: true,
          now: () => now,
        });
        const commRes = await directComm.commitInternalNote({
          actor: { principal_id: agent.id },
          command: {
            session_id: sessionId,
            expected_row_version: 3,
            client_command_id: randomUUID(),
            text: '直接调用端口测试（合成）',
            privacy_class: 'INTERNAL',
            retention_until: formatEpochMsToShanghaiLocal(String(now.getTime() + 86_400_000)),
          },
        });
        assert.deepEqual(commRes, {
          ok: false,
          error: { code: COMMUNICATION_ERROR_CODES.storageFailed, retryable: true },
        });
      } finally {
        await closeConversationWorkbenchServer(server);
      }
    },
  });
});

// ============================================================================
// Acceptance Case F: Incident owner-transfer and internal-note transient rollback
// ============================================================================

test('Case F: Incident owner-transfer and internal-note transient PG 55P03 inside savepoint writes zero FAILED receipt, returns 503, and same UUID succeeds and replays', { timeout: 60_000 }, async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: DATABASE_URL,
    purpose: 'incwriter',
    namePrefix: DB_PREFIX,
    run: async ({ pool, databaseUrl }: { pool: PostgresPool; databaseUrl: string }) => {
      await applyThrough031({ pool, databaseUrl });
      await migrateP2012({ databaseUrl });
      await migrateIncidentInternalNotes({ databaseUrl, mode: 'apply' });
      await migrateIncidentPublicProgress({ databaseUrl, mode: 'apply' });
      await migrateIncidentOwnerTransfer({ databaseUrl, mode: 'apply' });
      await ensureCompletionDismissal(databaseUrl);

      const fixture = await fixtureP2012(pool, { reporters: 3 });
      const candidate = await fixture.newCandidate();
      const port = await reserveLoopbackPort();
      const origin = `http://127.0.0.1:${port}`;
      const options: P2012RuntimeOptions & IncidentOwnerTransferHostOptions & { flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true } } = {
        pool,
        principalIds: [fixture.admin.id, fixture.dispatcher.id, fixture.handler.id, fixture.outsider.id],
        publicOrigin: origin,
        listenPort: port,
        flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true },
        incidentFlags: { INCIDENT_CORRELATION_ENABLED: true },
        incidentBackgroundMaintenance: false,
        incidentCandidateWorkspaceEnabled: true,
        incidentInternalNotesEnabled: true,
        incidentOwnerTransferEnabled: true,
        externalSendEnabled: false,
      };
      const runtime = createP2012Runtime(options);
      try {
        const started = await runtime.start();
        assert.ok(Array.isArray(started.cookies));
        const firstCookie = asRecord(started.cookies[0]);
        const cookieHeader = `${asString(firstCookie.name)}=${asString(firstCookie.value)}`;
        const csrf = await bootstrapCsrf(origin, cookieHeader);

        const get = async (path: string) => {
          const r = await fetch(`${origin}${path}`, { headers: { cookie: cookieHeader } });
          assert.equal(r.status, 200);
          return asRecord(await r.json());
        };
        const post = async (path: string, body: Record<string, unknown>) => {
          const expected = asString(body.expected_candidate_version ?? body.expected_row_version);
          const r = await fetch(`${origin}${path}`, {
            method: 'POST',
            headers: {
              cookie: cookieHeader,
              origin,
              'content-type': 'application/json',
              'x-csrf-token': csrf,
              'idempotency-key': asString(body.client_command_id),
              'if-match': `"${expected}"`,
            },
            body: JSON.stringify(body),
          });
          return { status: r.status, body: asRecord(await r.json()) };
        };

        // Confirm an Incident to test TRANSFER_OWNER and ADD_INTERNAL_NOTE.
        const candidatePath = `/api/incident-candidates/${candidate.id}`;
        assert.equal(
          (await post(`${candidatePath}/start-review`, {
            client_command_id: randomUUID(),
            reason_code: 'OPERATOR_REVIEWED',
            expected_row_version: '1',
          })).status,
          200,
        );
        const detail = await get(candidatePath);
        const confirmed = await post(`${candidatePath}/confirm`, {
          client_command_id: randomUUID(),
          reason_code: 'CONFIRMED_SHARED_FAULT',
          expected_candidate_version: asString(detail.row_version),
          expected_material_basis: asString(detail.material_basis),
          confirmed_scope: 'LOCAL',
          owner_principal_id: fixture.handler.id,
          owner_team_id: 'PILOT_IT',
          selected_report_refs: fixture.reports.map((report) => report.decisionId),
          primary_ticket_id: null,
        });
        assert.equal(confirmed.status, 200);
        const incidentId = asString(confirmed.body.result_ref_id);
        const incidentPath = `/api/incidents/${incidentId}`;

        // F1: TRANSFER_OWNER hits real PG 55P03 inside SAVEPOINT p2012_business (target owner row lock) -> 503, zero receipts, then same UUID succeeds & replays.
        const transferUuid = randomUUID();
        const transferBody = {
          client_command_id: transferUuid,
          reason_code: 'OPERATOR_REVIEWED',
          expected_row_version: '1',
          owner_principal_id: fixture.dispatcher.id,
          owner_team_id: 'PILOT_IT',
        };
        const gate1 = await pool.connect();
        let pendingTransfer: Promise<{ value: { status: number; body: Record<string, unknown> }; sql: string[] }> | undefined;
        try {
          await gate1.query('BEGIN');
          await gate1.query('SELECT id FROM pilot_ticket.pilot_principal WHERE id=$1::uuid FOR UPDATE', [fixture.dispatcher.id]);
          let armed = 0;
          pendingTransfer = observeWorkbenchRequest(
            pool,
            () => post(`${incidentPath}/transfer-owner`, transferBody),
            async (sql, owner) => {
              if (sql.includes('SELECT id::text FROM pilot_ticket.pilot_principal WHERE id=$1::uuid AND is_active FOR SHARE')) {
                armed += 1;
                await owner.query("SET LOCAL lock_timeout='300ms'");
              }
            },
          );
          void pendingTransfer.catch(() => {});
          await observeBlockedQuery(gate1, /SELECT id::text FROM pilot_ticket\.pilot_principal WHERE id=\$1::uuid AND is_active FOR SHARE/u);
          assert.equal(armed, 1);

          const failedTransfer = (await pendingTransfer).value;
          assert.equal(failedTransfer.status, 503);
          assert.deepEqual(failedTransfer.body, CANONICAL_503);
          assert.equal(
            (await pool.query('SELECT 1 FROM incident.command_receipt WHERE client_command_id=$1::uuid', [transferUuid])).rowCount,
            0,
            'TRANSFER_OWNER transient 55P03 must commit zero incident.command_receipt rows',
          );
        } finally {
          try {
            await gate1.query('ROLLBACK');
          } finally {
            gate1.release();
            await pendingTransfer?.catch(() => {});
          }
        }
        const transferOk = await post(`${incidentPath}/transfer-owner`, transferBody);
        assert.equal(transferOk.status, 200);
        assert.equal(transferOk.body.ok, true);
        assert.equal(transferOk.body.replayed, false);
        const transferReplay = await post(`${incidentPath}/transfer-owner`, transferBody);
        assert.equal(transferReplay.status, 200);
        assert.deepEqual(transferReplay.body, { ...transferOk.body, replayed: true });

        // F2: ADD_INTERNAL_NOTE hits real PG 55P03 on incident.incident_event inside SAVEPOINT p2012_business -> 503, zero receipts, then same UUID succeeds & replays.
        const noteUuid = randomUUID();
        const noteBody = {
          client_command_id: noteUuid,
          reason_code: 'WORKBENCH_INTERNAL_DISPOSITION',
          expected_row_version: asString(transferOk.body.result_row_version),
          audience: 'INTERNAL',
          text: '合成公共故障内部处置：锁超时回滚验证',
        };
        const gate2 = await pool.connect();
        let pendingNote: Promise<{ value: { status: number; body: Record<string, unknown> }; sql: string[] }> | undefined;
        try {
          await gate2.query('BEGIN');
          await gate2.query('LOCK TABLE incident.incident_event IN SHARE MODE');
          let armed = 0;
          pendingNote = observeWorkbenchRequest(
            pool,
            () => post(`${incidentPath}/internal-notes`, noteBody),
            async (sql, owner) => {
              if (sql.includes('INSERT INTO incident.incident_event')) {
                armed += 1;
                await owner.query("SET LOCAL lock_timeout='300ms'");
              }
            },
          );
          void pendingNote.catch(() => {});
          await observeBlockedQuery(gate2, /INSERT INTO incident\.incident_event/u);
          assert.equal(armed, 1);

          const failedNote = (await pendingNote).value;
          assert.equal(failedNote.status, 503);
          assert.deepEqual(failedNote.body, CANONICAL_503);
          assert.equal(
            (await pool.query('SELECT 1 FROM incident.command_receipt WHERE client_command_id=$1::uuid', [noteUuid])).rowCount,
            0,
            'ADD_INTERNAL_NOTE transient 55P03 must commit zero incident.command_receipt rows',
          );
        } finally {
          try {
            await gate2.query('ROLLBACK');
          } finally {
            gate2.release();
            await pendingNote?.catch(() => {});
          }
        }
        const noteOk = await post(`${incidentPath}/internal-notes`, noteBody);
        assert.equal(noteOk.status, 200);
        assert.equal(noteOk.body.ok, true);
        assert.equal(noteOk.body.replayed, false);
        const noteReplay = await post(`${incidentPath}/internal-notes`, noteBody);
        assert.equal(noteReplay.status, 200);
        assert.deepEqual(noteReplay.body, { ...noteOk.body, replayed: true });
      } finally {
        await runtime.stop();
      }
    },
  });
});

// ============================================================================
// Acceptance Case G: Follow transient after receipt -> no receipt, 503, re-run & replay
// ============================================================================

test('Case G: Follow transient PG 55P03 after receipt insert writes zero receipts, returns 503, and same UUID re-runs and replays', async () => {
  await withS2b2Web01Fixture(
    async (fixture) => {
      const ticket = fixture.tickets[0]?.ticket;
      const cookie = fixture.cookies[0];
      assert.ok(ticket && cookie);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);
      const itemPath = `/api/workbench/items/ticket/${ticket.id}`;
      const detailRes = await fetch(`${fixture.origin}${itemPath}`, { headers: { cookie } });
      assert.equal(detailRes.status, 200);
      const detail = asRecord(await detailRes.json());
      const item = asRecord(detail.item);
      const attention = asRecord(item.attention);

      const commandId = randomUUID();
      const followBody: WorkbenchFollowCommand = {
        client_command_id: commandId,
        canonical_item: { kind: 'ticket', id: asString(item.id) },
        expected_follow_version: asString(attention.follow_version),
        following: true,
      };
      const sendFollow = () =>
        fetch(`${fixture.origin}${itemPath}/follow`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': commandId,
            'if-match': `"${followBody.expected_follow_version}"`,
          },
          body: JSON.stringify(followBody),
        });

      const gate = await fixture.pool.connect();
      let pending: Promise<{ value: Response; sql: string[] }> | undefined;
      try {
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE pilot_ticket.workbench_item_follow IN SHARE MODE');
        let armed = 0;
        pending = observeWorkbenchRequest(fixture.pool, sendFollow, async (sql, owner) => {
          if (sql.includes('INSERT INTO pilot_ticket.workbench_item_follow')) {
            armed += 1;
            await owner.query("SET LOCAL lock_timeout='300ms'");
          }
        });
        void pending.catch(() => {});
        await observeBlockedQuery(gate, /INSERT INTO pilot_ticket\.workbench_item_follow/u);
        assert.equal(armed, 1);

        const failed = (await pending).value;
        assert.equal(failed.status, 503);
        assert.deepEqual(await failed.json(), CANONICAL_503);
        assert.equal(
          (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [commandId])).rowCount,
          0,
          'Follow transient 55P03 after receipt must commit zero receipt rows',
        );
      } finally {
        try {
          await gate.query('ROLLBACK');
        } finally {
          gate.release();
          await pending?.catch(() => {});
        }
      }

      const retry = await sendFollow();
      assert.equal(retry.status, 200);
      const retryBody = asRecord(await retry.json());
      assert.equal(retryBody.ok, true);
      assert.equal(retryBody.following, true);
      assert.equal(retryBody.replayed, false);

      const replay = await sendFollow();
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), { ...retryBody, replayed: true });
    },
    { workbenchFollowEnabled: true, workbenchDraftRecoveryEnabled: true },
  );
});

// ============================================================================
// Acceptance Case H: Controls that must NOT change
// ============================================================================

test('Case H: genuine version conflict -> 409 terminal receipt & replays 409; genuine FORBIDDEN -> 403; lone surrogate in manual reporter name -> 400; R-A diagnostic cause ignored', async () => {
  // R-A unit check: explicit non-storage WorkbenchError with transient cause is NOT classified as command storage failure.
  const forbiddenWithCause = new WorkbenchError('P2_016_FORBIDDEN', 403);
  Object.defineProperty(forbiddenWithCause, 'cause', {
    value: Object.assign(new Error('statement timeout'), { code: '57014' }),
    configurable: true,
    writable: true,
  });
  assert.equal(isCommandStorageFailure(forbiddenWithCause), false);
  assert.equal(isCommandStorageFailure(new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503)), true);

  await withS2b2Web01Fixture(
    async (fixture) => {
      const ticketId = fixture.tickets[0]?.ticket.id;
      const cookie = fixture.cookies[0];
      const actor = fixture.principals[0];
      assert.ok(ticketId && cookie && actor);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);

      // 1. Genuine version conflict on Ticket add-note -> 409 terminal FAILED receipt, replays 409.
      const beforeRes = await fetch(`${fixture.origin}/api/tickets/${ticketId}`, { headers: { cookie } });
      assert.equal(beforeRes.status, 200);
      const before = asRecord(await beforeRes.json());
      const staleVersion = Number(before.version) + 9;
      const conflictUuid = randomUUID();
      const postStaleNote = () =>
        fetch(`${fixture.origin}/api/tickets/${ticketId}/notes`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': conflictUuid,
            'if-match': `"${staleVersion}"`,
          },
          body: JSON.stringify({
            client_command_id: conflictUuid,
            expected_version: staleVersion,
            reason_code: 'WORKBENCH_NOTE',
            note: '合成版本冲突对照',
            external_visible: false,
          }),
        });
      const conflictFirst = await postStaleNote();
      assert.equal(conflictFirst.status, 409);
      const conflictFirstBody = asRecord(await conflictFirst.json());
      assert.equal(conflictFirstBody.ok, false);
      assert.equal(conflictFirstBody.replayed, false);

      const receiptRow = (
        await fixture.pool.query<{ state: string; retryable: boolean }>(
          'SELECT state, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [conflictUuid],
        )
      ).rows[0];
      assert.deepEqual(receiptRow, { state: 'FAILED', retryable: false });

      const conflictReplay = await postStaleNote();
      assert.equal(conflictReplay.status, 409);
      assert.deepEqual(await conflictReplay.json(), { ...conflictFirstBody, replayed: true });

      // 2. Hand-entered manual report with lone surrogate in reporter name -> 400 (NOT 503).
      const surrogateUuid = randomUUID();
      const surrogateRes = await fetch(`${fixture.origin}/api/workbench/reports`, {
        method: 'POST',
        headers: {
          cookie,
          origin: fixture.origin,
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': surrogateUuid,
        },
        body: JSON.stringify({
          schema_version: 1,
          client_command_id: surrogateUuid,
          source: 'PHONE',
          description: '合成孤立代理项校验',
          location: { text: null, unknown: true },
          reporter: {
            verification: 'UNVERIFIED',
            name: '报修人\uD800非法',
            contact: '内线1001',
            department: null,
          },
        }),
      });
      assert.equal(surrogateRes.status, 400);
      assert.equal(asRecord(asRecord(await surrogateRes.json()).error).code, 'P2_016_INPUT_INVALID');
      assert.equal(
        (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [surrogateUuid])).rowCount,
        0,
      );

      // 3. Genuine FORBIDDEN (revoked creation permission) -> 403.
      await createPilotAccessService({ pool: fixture.pool }).upsertPrincipal({
        wecomUserId: actor.wecom_user_id,
        displayName: actor.display_name,
        roles: ['HANDLER'],
        resolverTeamIds: [],
      });
      const forbiddenUuid = randomUUID();
      const forbiddenRes = await fetch(`${fixture.origin}/api/workbench/reports`, {
        method: 'POST',
        headers: {
          cookie,
          origin: fixture.origin,
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': forbiddenUuid,
        },
        body: JSON.stringify({
          schema_version: 1,
          client_command_id: forbiddenUuid,
          source: 'PHONE',
          description: '合成无权限代录对照',
          location: { text: null, unknown: true },
          reporter: {
            verification: 'UNVERIFIED',
            name: '合成正常报修人',
            contact: '内线1002',
            department: null,
          },
        }),
      });
      assert.equal(forbiddenRes.status, 403);
      assert.equal(asRecord(asRecord(await forbiddenRes.json()).error).code, 'P2_016_FORBIDDEN');
    },
    { workbenchManualReportsEnabled: true, workbenchDraftRecoveryEnabled: true },
  );
});

// Sanity check: createP2016CommandLedger (orderedParents: false) rolls back on 40001/25P03 too.
test('Case A3: ledger (including orderedParents=false) rolls back on 40001 and 25P03 with zero receipts', async () => {
  await withS2b2Web01Fixture(async (fixture) => {
    const ticketId = fixture.tickets[0]?.ticket.id;
    const actor = fixture.principals[0];
    assert.ok(ticketId && actor);
    const ledger = createP2016CommandLedger({ pool: fixture.pool, orderedParents: false });

    for (const sqlState of ['40001', '25P03'] as const) {
      const commandId = randomUUID();
      await assert.rejects(
        () =>
          ledger.execute({
            command: { client_command_id: commandId, action: 'add-note', ticket_id: ticketId, expected_version: 1 },
            authorize: async () => ({ principal: { principal_id: actor.id } }),
            run: async () => {
              throw Object.assign(new Error(`synthetic ${sqlState}`), { code: sqlState });
            },
          }),
        (err: unknown) => err instanceof WorkbenchError && err.code === WORKBENCH_ERROR_CODES.storageFailed && err.status === 503,
      );
      const receipts = await fixture.pool.query(
        'SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
        [commandId],
      );
      assert.equal(receipts.rowCount, 0, `${sqlState} must roll back with zero receipts`);
    }
  });
});

// ============================================================================
// Round 2 & Round 3 focused tests (Codex R1 triaged items + R3 catch-all control)
// ============================================================================

test('Case R3-1: non-transient post-receipt failure (PG P0001 trigger) persists FAILED catch-all receipt and replays without re-executing (ledger P2_016_ACTION_FAILED and Incident P2_012_COMMAND_FAILED)', { timeout: 90_000 }, async () => {
  // Part 1: Ticket ledger (p2-016-ticket-command-ledger) persists FAILED / P2_016_ACTION_FAILED and replays.
  await withS2b2Web01Fixture(async (fixture) => {
    const ticketId = fixture.tickets[0]?.ticket.id;
    const cookie = fixture.cookies[0];
    assert.ok(ticketId && cookie);
    const csrf = await bootstrapCsrf(fixture.origin, cookie);
    const beforeRes = await fetch(`${fixture.origin}/api/tickets/${ticketId}`, { headers: { cookie } });
    assert.equal(beforeRes.status, 200);
    const before = asRecord(await beforeRes.json());
    const eventsBefore = Number(
      (await fixture.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid', [ticketId])).rows[0]?.n,
    );

    const commandId = randomUUID();
    const send = () =>
      fetch(`${fixture.origin}/api/tickets/${ticketId}/notes`, {
        method: 'POST',
        headers: {
          cookie,
          origin: fixture.origin,
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': commandId,
          'if-match': `"${String(before.version)}"`,
        },
        body: JSON.stringify({
          client_command_id: commandId,
          expected_version: before.version,
          reason_code: 'WORKBENCH_NOTE',
          note: '合成备注：验证非暂态 P0001 触发器保持基线 FAILED / P2_016_ACTION_FAILED 与重放',
          external_visible: false,
        }),
      });

    await fixture.pool.query(`
      CREATE FUNCTION pilot_ticket.s2b2_r3_fail_ticket_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'S2B2_R3_NON_TRANSIENT_TICKET_EVENT_FAILURE';
      END;
      $$;
      CREATE TRIGGER s2b2_r3_fail_ticket_event_trg
        BEFORE INSERT ON pilot_ticket.ticket_event
        FOR EACH ROW EXECUTE FUNCTION pilot_ticket.s2b2_r3_fail_ticket_event();
    `);
    try {
      const failed = await send();
      assert.equal(failed.status, 503);
      assert.deepEqual(await failed.json(), {
        ok: false,
        error: { code: 'P2_016_ACTION_FAILED', retryable: false },
        replayed: false,
      });
      const receiptRows = await fixture.pool.query<{ state: string; error_code: string; retryable: boolean }>(
        'SELECT state, error_code, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
        [commandId],
      );
      assert.deepEqual(receiptRows.rows, [{ state: 'FAILED', error_code: 'P2_016_ACTION_FAILED', retryable: false }]);
      const eventsAfterFail = Number(
        (await fixture.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid', [ticketId])).rows[0]?.n,
      );
      assert.equal(eventsAfterFail, eventsBefore, 'business savepoint must roll back ticket_event write');
    } finally {
      await fixture.pool.query(`
        DROP TRIGGER IF EXISTS s2b2_r3_fail_ticket_event_trg ON pilot_ticket.ticket_event;
        DROP FUNCTION IF EXISTS pilot_ticket.s2b2_r3_fail_ticket_event();
      `);
    }

    // Even after the fault is removed, the saved FAILED receipt replays without re-executing.
    const replayed = await send();
    assert.equal(replayed.status, 503);
    assert.deepEqual(await replayed.json(), {
      ok: false,
      error: { code: 'P2_016_ACTION_FAILED', retryable: false },
      replayed: true,
    });
    const eventsAfterReplay = Number(
      (await fixture.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid', [ticketId])).rows[0]?.n,
    );
    assert.equal(eventsAfterReplay, eventsBefore, 'replaying saved FAILED receipt must not re-execute');
  });

  // Part 2: Incident (p2-012-incident-command-service) persists FAILED / P2_012_COMMAND_FAILED and replays.
  await withP2015IsolatedDatabase({
    databaseUrl: DATABASE_URL,
    purpose: 'incp0001',
    namePrefix: DB_PREFIX,
    run: async ({ pool, databaseUrl }: { pool: PostgresPool; databaseUrl: string }) => {
      await applyThrough031({ pool, databaseUrl });
      await migrateP2012({ databaseUrl });
      await migrateIncidentInternalNotes({ databaseUrl, mode: 'apply' });
      await migrateIncidentPublicProgress({ databaseUrl, mode: 'apply' });
      await migrateIncidentOwnerTransfer({ databaseUrl, mode: 'apply' });
      await ensureCompletionDismissal(databaseUrl);

      const fixture = await fixtureP2012(pool, { reporters: 3 });
      const candidate = await fixture.newCandidate();
      const port = await reserveLoopbackPort();
      const origin = `http://127.0.0.1:${port}`;
      const options: P2012RuntimeOptions & IncidentOwnerTransferHostOptions & { flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true } } = {
        pool,
        principalIds: [fixture.admin.id, fixture.dispatcher.id, fixture.handler.id, fixture.outsider.id],
        publicOrigin: origin,
        listenPort: port,
        flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true },
        incidentFlags: { INCIDENT_CORRELATION_ENABLED: true },
        incidentBackgroundMaintenance: false,
        incidentCandidateWorkspaceEnabled: true,
        incidentInternalNotesEnabled: true,
        incidentOwnerTransferEnabled: true,
        externalSendEnabled: false,
      };
      const runtime = createP2012Runtime(options);
      try {
        const started = await runtime.start();
        assert.ok(Array.isArray(started.cookies));
        const firstCookie = asRecord(started.cookies[0]);
        const cookieHeader = `${asString(firstCookie.name)}=${asString(firstCookie.value)}`;
        const csrf = await bootstrapCsrf(origin, cookieHeader);

        const get = async (path: string) => {
          const r = await fetch(`${origin}${path}`, { headers: { cookie: cookieHeader } });
          assert.equal(r.status, 200);
          return asRecord(await r.json());
        };
        const post = async (path: string, body: Record<string, unknown>) => {
          const expected = asString(body.expected_candidate_version ?? body.expected_row_version);
          const r = await fetch(`${origin}${path}`, {
            method: 'POST',
            headers: {
              cookie: cookieHeader,
              origin,
              'content-type': 'application/json',
              'x-csrf-token': csrf,
              'idempotency-key': asString(body.client_command_id),
              'if-match': `"${expected}"`,
            },
            body: JSON.stringify(body),
          });
          return { status: r.status, body: asRecord(await r.json()) };
        };

        const candidatePath = `/api/incident-candidates/${candidate.id}`;
        assert.equal(
          (await post(`${candidatePath}/start-review`, {
            client_command_id: randomUUID(),
            reason_code: 'OPERATOR_REVIEWED',
            expected_row_version: '1',
          })).status,
          200,
        );
        const detail = await get(candidatePath);
        const confirmed = await post(`${candidatePath}/confirm`, {
          client_command_id: randomUUID(),
          reason_code: 'CONFIRMED_SHARED_FAULT',
          expected_candidate_version: asString(detail.row_version),
          expected_material_basis: asString(detail.material_basis),
          confirmed_scope: 'LOCAL',
          owner_principal_id: fixture.handler.id,
          owner_team_id: 'PILOT_IT',
          selected_report_refs: fixture.reports.map((report) => report.decisionId),
          primary_ticket_id: null,
        });
        assert.equal(confirmed.status, 200);
        const incidentId = asString(confirmed.body.result_ref_id);
        const incidentPath = `/api/incidents/${incidentId}`;
        const eventsBefore = Number(
          (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM incident.incident_event WHERE incident_id=$1::uuid', [incidentId])).rows[0]?.n,
        );

        const noteUuid = randomUUID();
        const noteBody = {
          client_command_id: noteUuid,
          reason_code: 'WORKBENCH_INTERNAL_DISPOSITION',
          expected_row_version: '1',
          audience: 'INTERNAL',
          text: '合成公共故障内部备注：非暂态 P0001 触发器保持基线 FAILED / P2_012_COMMAND_FAILED',
        };
        await pool.query(`
          CREATE FUNCTION incident.s2b2_r3_fail_incident_event() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'S2B2_R3_NON_TRANSIENT_INCIDENT_EVENT_FAILURE';
          END;
          $$;
          CREATE TRIGGER s2b2_r3_fail_incident_event_trg
            BEFORE INSERT ON incident.incident_event
            FOR EACH ROW EXECUTE FUNCTION incident.s2b2_r3_fail_incident_event();
        `);
        try {
          const failed = await post(`${incidentPath}/internal-notes`, noteBody);
          assert.equal(failed.status, 503);
          assert.deepEqual(failed.body, {
            ok: false,
            error: { code: 'P2_012_COMMAND_FAILED', retryable: false },
            replayed: false,
          });
          assert.deepEqual(
            (await pool.query<{ state: string; error_code: string; retryable: boolean }>(
              'SELECT state, error_code, retryable FROM incident.command_receipt WHERE client_command_id=$1::uuid',
              [noteUuid],
            )).rows,
            [{ state: 'FAILED', error_code: 'P2_012_COMMAND_FAILED', retryable: false }],
          );
          const eventsAfterFail = Number(
            (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM incident.incident_event WHERE incident_id=$1::uuid', [incidentId])).rows[0]?.n,
          );
          assert.equal(eventsAfterFail, eventsBefore, 'business savepoint must roll back incident_event write');
        } finally {
          await pool.query(`
            DROP TRIGGER IF EXISTS s2b2_r3_fail_incident_event_trg ON incident.incident_event;
            DROP FUNCTION IF EXISTS incident.s2b2_r3_fail_incident_event();
          `);
        }

        // After dropping the trigger, retrying the same UUID replays FAILED without executing again.
        const replayed = await post(`${incidentPath}/internal-notes`, noteBody);
        assert.equal(replayed.status, 503);
        assert.deepEqual(replayed.body, {
          ok: false,
          error: { code: 'P2_012_COMMAND_FAILED', retryable: false },
          replayed: true,
        });
        const eventsAfterReplay = Number(
          (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM incident.incident_event WHERE incident_id=$1::uuid', [incidentId])).rows[0]?.n,
        );
        assert.equal(eventsAfterReplay, eventsBefore, 'replaying saved FAILED Incident receipt must not re-execute');

        // Genuine version conflict still persists FAILED / P2_012_VERSION_CONFLICT and replays 409.
        const conflictUuid = randomUUID();
        const staleBody = {
          client_command_id: conflictUuid,
          reason_code: 'WORKBENCH_INTERNAL_DISPOSITION',
          expected_row_version: '99',
          audience: 'INTERNAL',
          text: '合成公共故障版本冲突对照',
        };
        const conflictFirst = await post(`${incidentPath}/internal-notes`, staleBody);
        assert.equal(conflictFirst.status, 409);
        assert.deepEqual(conflictFirst.body, { ok: false, error: { code: 'P2_012_VERSION_CONFLICT', retryable: false }, replayed: false });
        assert.deepEqual(
          (await pool.query<{ state: string; error_code: string }>('SELECT state, error_code FROM incident.command_receipt WHERE client_command_id=$1::uuid', [conflictUuid])).rows,
          [{ state: 'FAILED', error_code: 'P2_012_VERSION_CONFLICT' }],
        );
        const conflictReplay = await post(`${incidentPath}/internal-notes`, staleBody);
        assert.equal(conflictReplay.status, 409);
        assert.deepEqual(conflictReplay.body, { ok: false, error: { code: 'P2_012_VERSION_CONFLICT', retryable: false }, replayed: true });
      } finally {
        await runtime.stop();
      }
    },
  });
});

test('Cases R2-2, R2-3 & R2-6: incomplete negative proof, retryable 403 SCOPE_SNAPSHOT_CHANGED, INPUT_INVALID & SELF_HANDLING_STATE_CONFLICT replay statuses, and GET candidate search 55P03', async () => {
  const source = createT18Directory();
  let verifyMode: 'INACTIVE_BAD_CLOCK' | 'UNVERIFIED_BAD_CLOCK' | 'SCOPE_CHANGED' | 'INPUT_INVALID' | 'VALID' = 'VALID';
  let searchMode: 'LOCK_TIMEOUT' | 'VALID' = 'VALID';

  const directory: ManualReporterDirectoryOptions = {
    ...source.directory,
    port: {
      async searchAuthorizedCandidates(input) {
        if (searchMode === 'LOCK_TIMEOUT') {
          throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
        }
        return source.directory.port.searchAuthorizedCandidates(input);
      },
      async verifyAuthorizedCandidate(input) {
        if (verifyMode === 'SCOPE_CHANGED') {
          throw new WorkbenchError('P2_016_SCOPE_SNAPSHOT_CHANGED', 403);
        }
        if (verifyMode === 'INPUT_INVALID') {
          throw new WorkbenchError('P2_016_INPUT_INVALID', 400);
        }
        const raw = asRecord(await source.directory.port.verifyAuthorizedCandidate(input));
        const proof = asRecord(raw.proof);
        if (verifyMode === 'INACTIVE_BAD_CLOCK') {
          proof.account_status = 'INACTIVE';
          proof.verified_at_epoch_ms = 'invalid';
        } else if (verifyMode === 'UNVERIFIED_BAD_CLOCK') {
          proof.binding_state = 'UNVERIFIED';
          proof.verified_at_epoch_ms = 'invalid';
        }
        return raw;
      },
    },
  };

  await withS2b2Web01Fixture(
    async (fixture) => {
      const actor = fixture.principals[0];
      const cookie = fixture.cookies[0];
      assert.ok(actor && cookie);
      source.setPrincipal(actor.id);
      await applyT18ForwardCheck(fixture.pool);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);

      const postVerified = (commandId: string) =>
        fetch(`${fixture.origin}/api/workbench/reports`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': commandId,
          },
          body: JSON.stringify({
            schema_version: 1,
            client_command_id: commandId,
            source: 'PHONE',
            description: '合成核实代录：负证明完整校验与状态重放验证',
            location: { text: null, unknown: true },
            reporter: {
              verification: 'VERIFIED_SELECTION',
              candidate_ref: source.candidate.candidate_ref,
              candidate_version: source.candidate.candidate_version,
            },
          }),
        });

      // Item 2a: INACTIVE / UNVERIFIED proof with invalid verified_at_epoch_ms -> directory-unavailable 503, zero receipts, UUID recoverable.
      for (const badMode of ['INACTIVE_BAD_CLOCK', 'UNVERIFIED_BAD_CLOCK'] as const) {
        verifyMode = badMode;
        const uuid = randomUUID();
        const bad = await postVerified(uuid);
        assert.equal(bad.status, 503, badMode);
        assert.deepEqual(await bad.json(), { error: { code: 'P2_016_ACTION_FAILED', retryable: true } });
        assert.equal(
          (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [uuid])).rowCount,
          0,
          `${badMode} must leave zero receipt rows`,
        );
        verifyMode = 'VALID';
        const recovered = await postVerified(uuid);
        assert.equal(recovered.status, 202, `${badMode} UUID must recover to 202`);
      }

      // Item 2b: 403 P2_016_SCOPE_SNAPSHOT_CHANGED (retryable) must NOT write FAILED; same UUID recovers to 202.
      verifyMode = 'SCOPE_CHANGED';
      const scopeUuid = randomUUID();
      const scopeRes = await postVerified(scopeUuid);
      assert.equal(scopeRes.status, 403);
      assert.deepEqual(await scopeRes.json(), { error: { code: 'P2_016_SCOPE_SNAPSHOT_CHANGED', retryable: true } });
      assert.equal(
        (await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [scopeUuid])).rowCount,
        0,
        'retryable 403 P2_016_SCOPE_SNAPSHOT_CHANGED must not persist FAILED',
      );
      verifyMode = 'VALID';
      assert.equal((await postVerified(scopeUuid)).status, 202);

      // Item 3a: Confirmed P2_016_INPUT_INVALID -> initial 400 + stored FAILED -> replay 400.
      verifyMode = 'INPUT_INVALID';
      const inputUuid = randomUUID();
      const inputFirst = await postVerified(inputUuid);
      assert.equal(inputFirst.status, 400);
      assert.deepEqual(asRecord(await inputFirst.json()).error, { code: 'P2_016_INPUT_INVALID', retryable: false });
      verifyMode = 'VALID';
      const inputReplay = await postVerified(inputUuid);
      assert.equal(inputReplay.status, 400, 'stored P2_016_INPUT_INVALID must replay as 400, not 503');
      assert.deepEqual(await inputReplay.json(), {
        ok: false,
        error: { code: 'P2_016_INPUT_INVALID', retryable: false },
        replayed: true,
      });

      // Item 3b: T19 P2_016_SELF_HANDLING_STATE_CONFLICT -> initial 409 + stored FAILED -> replay 409.
      const selfUuid = randomUUID();
      const selfBody = {
        schema_version: 1,
        client_command_id: selfUuid,
        source: 'ON_SITE',
        description: '合成材料尚不能说明发生了什么，请协助判断',
        location: { text: '合成值班室', unknown: false },
        reporter: { verification: 'UNVERIFIED', name: '合成报修人R2', contact: '合成内线2026', department: '合成科室' },
        resolver_team_id: 'PILOT_IT',
      };
      const postSelf = () =>
        fetch(`${fixture.origin}/api/workbench/reports/take-and-start`, {
          method: 'POST',
          headers: {
            cookie,
            origin: fixture.origin,
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': selfUuid,
          },
          body: JSON.stringify(selfBody),
        });
      const selfFirst = await postSelf();
      assert.equal(selfFirst.status, 409);
      assert.deepEqual(await selfFirst.json(), {
        ok: false,
        error: { code: 'P2_016_SELF_HANDLING_STATE_CONFLICT', retryable: false },
        replayed: false,
      });
      const selfReplay = await postSelf();
      assert.equal(selfReplay.status, 409, 'stored P2_016_SELF_HANDLING_STATE_CONFLICT must replay as 409, not 503');
      assert.deepEqual(await selfReplay.json(), {
        ok: false,
        error: { code: 'P2_016_SELF_HANDLING_STATE_CONFLICT', retryable: false },
        replayed: true,
      });

      // Item 6: Read-only GET /api/workbench/reporter-candidates keeps base 503 P2_016_ACTION_FAILED on directory 55P03.
      searchMode = 'LOCK_TIMEOUT';
      const searchRes = await fetch(
        `${fixture.origin}/api/workbench/reporter-candidates?q=${encodeURIComponent('合成')}&limit=2`,
        { headers: { cookie } },
      );
      assert.equal(searchRes.status, 503);
      assert.deepEqual(await searchRes.json(), { error: { code: 'P2_016_ACTION_FAILED', retryable: true } });
    },
    {
      workbenchManualReportsEnabled: true,
      ticketSelfHandlingEnabled: true,
      workbenchReporterCandidatesEnabled: true,
      workbenchDraftRecoveryEnabled: true,
      manualReporterDirectory: directory,
    },
  );
});

test('Case R2-4: communication authorizer returns identical 403 for WorkbenchError(WORKBENCH_FORBIDDEN, 403) with and without diagnostic 57014 cause on reply and internal-note', async () => {
  await withP2015IsolatedDatabase({
    databaseUrl: DATABASE_URL,
    purpose: 'authra',
    namePrefix: DB_PREFIX,
    run: async ({ pool }: { pool: PostgresPool }) => {
      await applyThrough022(pool);
      const access = createPilotAccessService({ pool });
      const unassignedAdmin = await access.upsertPrincipal({
        wecomUserId: 's2b2_r2_unassigned_admin',
        displayName: '合成未指派管理员',
        roles: ['ADMIN'],
        resolverTeamIds: ['PILOT_IT'],
      });
      const assignedAgent = await access.upsertPrincipal({
        wecomUserId: 's2b2_r2_assigned_agent',
        displayName: '合成已指派坐席',
        roles: ['HANDLER'],
        resolverTeamIds: ['PILOT_IT'],
      });

      const now = new Date();
      const nowLocal = formatEpochMsToShanghaiLocal(String(now.getTime()));
      const identity = buildConversationThreadIdentity({
        provider: 'WECOM_AIBOT',
        botId: 'bot-s2b2-r2',
        chatType: 'single',
        chatId: null,
        senderUserId: 'reporter-s2b2-r2',
      });
      const threadId = (
        await pool.query<{ id: string }>(
          `INSERT INTO conversation.thread(provider,channel_account_id,chat_type,external_thread_key,thread_key,last_activity_at)
           VALUES($1,$2,$3,$4,$5,$6::timestamp without time zone) RETURNING id::text`,
          [identity.provider, identity.channel_account_id, identity.chat_type, identity.external_thread_key, identity.thread_key, nowLocal],
        )
      ).rows[0]?.id;
      assert.ok(threadId);
      const scope = buildConversationSessionScope({
        threadKey: identity.thread_key,
        participantKey: identity.participant_key,
        creationIdempotencyKey: `S2B2R2:${randomUUID()}`,
      });
      const sessionId = (
        await pool.query<{ id: string }>(
          `INSERT INTO conversation.session(thread_id,participant_key,session_scope_key,creation_idempotency_key,status,control_mode,last_activity_at)
           VALUES($1::uuid,$2,$3,$4,'OPEN','HUMAN',$5::timestamp without time zone) RETURNING id::text`,
          [threadId, scope.participant_key, scope.session_scope_key, scope.creation_idempotency_key, nowLocal],
        )
      ).rows[0]?.id;
      assert.ok(sessionId);
      await pool.query(
        `INSERT INTO conversation.assignment(session_id,assignment_status,assigned_principal_id,assigned_by_principal_id,assigned_at)
         VALUES($1::uuid,'ASSIGNED',$2::uuid,$2::uuid,$3::timestamp without time zone)`,
        [sessionId, assignedAgent.id, nowLocal],
      );

      let attachCause = false;
      let authorizeCalls = 0;
      const baseAuth = createPilotConversationControlAuthorization({ pool });
      const throwingAuth = {
        ...baseAuth,
        async authorizeCommunication(): Promise<boolean> {
          authorizeCalls += 1;
          const err = new WorkbenchError(WORKBENCH_ERROR_CODES.forbidden, 403);
          if (attachCause) {
            Object.defineProperty(err, 'cause', {
              value: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
              configurable: true,
              writable: true,
            });
          }
          throw err;
        },
      };

      const authorize = createPilotWorkbenchAuthorizationAdapter({ pool });
      const controlService = createConversationControlService({
        pool,
        enabled: true,
        authorize: throwingAuth,
        realtimeAppender: appendRealtimeEvent,
        now: () => now,
      });
      const communicationService = createCommunicationService({
        pool,
        enabled: true,
        reporterPrivateReplies: false,
        now: () => now,
        authorizeCommand: createAssignedCommunicationAuthorizer({
          controlService,
          authorization: throwingAuth,
          featureFlags: {},
        }),
      });
      const deliveryControl = createWorkbenchDeliveryControl({
        pool,
        authorize,
        enabled: true,
        operatorPort: createCommunicationDeliveryOperatorPort({ pool, now: () => now }),
        reconciliationPort: createCommunicationReconciliationPort({ pool, now: () => now }),
      });
      const commandFacade = createConversationWorkbenchCommandFacade({
        controlService,
        communicationService,
        deliveryControl,
        authorize,
        enabled: true,
        now: () => now,
      });
      const queryService = createConversationWorkbenchQueryService({ pool, authorize, enabled: true, now: () => now });

      const server = createConversationWorkbenchHttpServer({
        enabled: true,
        queryService,
        commandFacade,
        authenticate: () =>
          Object.freeze({
            principal_id: unassignedAdmin.id,
            auth_method: 'BEARER' as const,
            expires_epoch_ms: String(Date.now() + 300_000),
          }),
      });
      const { port } = await listenConversationWorkbenchServer(server);
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        for (const withCause of [false, true]) {
          attachCause = withCause;
          for (const endpoint of ['messages', 'internal-notes'] as const) {
            const commandId = randomUUID();
            const res = await fetch(`${baseUrl}/api/conversations/${sessionId}/${endpoint}`, {
              method: 'POST',
              headers: {
                authorization: 'Bearer synthetic-s2b2-r2',
                'content-type': 'application/json',
                'idempotency-key': commandId,
                'if-match': '"1"',
              },
              body: JSON.stringify({
                client_command_id: commandId,
                expected_row_version: 1,
                text: `合成授权拒绝对照(${endpoint},${String(withCause)})`,
              }),
            });
            assert.equal(res.status, 403, `${endpoint} withCause=${String(withCause)} must return 403`);
            assert.deepEqual(await res.json(), {
              error: { code: WORKBENCH_ERROR_CODES.forbidden, retryable: false },
            });
          }
        }
        assert.equal(authorizeCalls, 4, 'authorizeCommunication must execute for both reply and internal-note with and without cause');
      } finally {
        await closeConversationWorkbenchServer(server);
      }
    },
  });
});

test('Case R2-5: detached adapter work outliving HTTP 503 response sees inactive command scope (readiness helpers return false, do not throw)', { timeout: 20_000 }, async () => {
  const source = createT18Directory();
  let adapterEntered!: () => void;
  const adapterEnteredPromise = new Promise<void>((resolve) => {
    adapterEntered = resolve;
  });
  let releaseAfterResponse!: () => void;
  const waitAfterResponse = new Promise<void>((resolve) => {
    releaseAfterResponse = resolve;
  });
  let detachedReadinessResult!: (value: { selfHandling: boolean; ownerTransfer: boolean }) => void;
  let detachedReadinessError!: (error: unknown) => void;
  const detachedReadinessPromise = new Promise<{ selfHandling: boolean; ownerTransfer: boolean }>((resolve, reject) => {
    detachedReadinessResult = resolve;
    detachedReadinessError = reject;
  });

  const lockTimeoutTx: PostgresTransaction = {
    async query() {
      throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    },
  };

  const directory: ManualReporterDirectoryOptions = {
    ...source.directory,
    port: {
      searchAuthorizedCandidates: source.directory.port.searchAuthorizedCandidates,
      async verifyAuthorizedCandidate() {
        adapterEntered();
        // Deliberately ignore input.signal abort and resume AFTER the HTTP 503 response.
        await waitAfterResponse;
        try {
          const selfHandling = await selfHandlingSchemaReady(lockTimeoutTx);
          const ownerTransfer = await ownerTransferSchemaReady(lockTimeoutTx);
          detachedReadinessResult({ selfHandling, ownerTransfer });
        } catch (error) {
          detachedReadinessError(error);
        }
        throw Object.assign(new Error('post-response adapter failure'), { code: '55P03' });
      },
    },
  };

  await withS2b2Web01Fixture(
    async (fixture) => {
      const actor = fixture.principals[0];
      const cookie = fixture.cookies[0];
      assert.ok(actor && cookie);
      source.setPrincipal(actor.id);
      await applyT18ForwardCheck(fixture.pool);
      const csrf = await bootstrapCsrf(fixture.origin, cookie);

      const commandId = randomUUID();
      const pending = fetch(`${fixture.origin}/api/workbench/reports`, {
        method: 'POST',
        headers: {
          cookie,
          origin: fixture.origin,
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': commandId,
        },
        body: JSON.stringify({
          schema_version: 1,
          client_command_id: commandId,
          source: 'PHONE',
          description: '合成核实代录：脱离响应后命令上下文失效验证',
          location: { text: null, unknown: true },
          reporter: {
            verification: 'VERIFIED_SELECTION',
            candidate_ref: source.candidate.candidate_ref,
            candidate_version: source.candidate.candidate_version,
          },
        }),
      });

      await adapterEnteredPromise;
      const response = await pending;
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: { code: 'P2_016_ACTION_FAILED', retryable: true } });

      // Release detached work AFTER observing the HTTP 503 response.
      releaseAfterResponse();
      const detached = await detachedReadinessPromise;
      assert.deepEqual(detached, { selfHandling: false, ownerTransfer: false });
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    {
      workbenchManualReportsEnabled: true,
      workbenchReporterCandidatesEnabled: true,
      workbenchDraftRecoveryEnabled: true,
      manualReporterDirectory: directory,
    },
  );
});
