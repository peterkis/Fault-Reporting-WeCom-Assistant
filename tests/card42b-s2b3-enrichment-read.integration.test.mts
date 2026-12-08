import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PostgresPool, PostgresQueryResult, PostgresQueryRow, PostgresTransaction } from '../app/server/src/platform/postgres-pool.mjs';
import { createPostgresPool } from '../app/server/src/platform/postgres-pool.mjs';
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
import { createPilotWorkbenchAuthorizationAdapter } from '../app/server/src/p2-006-workbench-authorization.mjs';
import {
  createConversationControlService,
  createPilotConversationControlAuthorization,
} from '../app/server/src/p2-005-conversation-control.mjs';
import { createCommunicationService } from '../app/server/src/p2-004-communication-core.mjs';
import {
  createCommunicationDeliveryOperatorPort,
  createCommunicationReconciliationPort,
} from '../app/server/src/p2-004-communication-delivery-worker.mjs';
import { createWorkbenchDeliveryControl } from '../app/server/src/p2-006-workbench-delivery-control.mjs';
import { appendRealtimeEvent } from '../app/server/src/p2-003-realtime-event-log.mjs';
import { createThirdPartyStaffDirectoryStore } from '../app/server/src/p2-007-staff-directory-store.mjs';
import { createThirdPartyReporterDirectory } from '../app/server/src/p2-007-third-party-reporter-directory.mjs';
import { THIRD_STAFF_SOURCE } from '../app/server/src/p2-007-staff-directory-contracts.mjs';
import { createPilotTicketCore } from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import { createDecisionStore } from '../app/server/src/p2-015-decision-store.mjs';
import { createManualReviewStore } from '../app/server/src/p2-015-manual-review.mjs';
import { createServiceIntakeDecisionPort } from '../app/server/src/p2-015-service-intake-decision-port.mjs';
import {
  createExistingTicketCommandPort,
  createP2004FixedCommunicationPort,
  createSafeActionExecutor,
} from '../app/server/src/p2-015-safe-action-executor.mjs';
import { createRuleFirstOrchestrator } from '../app/server/src/p2-015-rule-first-orchestrator.mjs';
import { createP2015Worker } from '../app/server/src/p2-015-worker.mjs';
import { reporterIdentityHash } from '../app/server/src/p2-015-contact-journey.mjs';
import { createP2016GuidedJourneyStore } from '../app/server/src/p2-016-guided-journey.mjs';
import { createP2016TicketQuery } from '../app/server/src/p2-016-ticket-query.mjs';
import { createP2016WorkbenchHttp } from '../app/server/src/p2-016-workbench-http.mjs';
import { migrateWorkbenchAuth } from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import { migrateThirdPartyStaffDirectory } from '../app/server/scripts/p2-007-migrate.mjs';
import { migrateTicketReporterProfiles } from '../app/server/scripts/ticket-reporter-profiles-migrate.mjs';
import {
  withP2015IsolatedDatabase,
  seedPersistedIntake,
  assertNoP2015Residual,
} from './helpers/p2-015-postgres-harness.mjs';
import { applyThrough031 } from './helpers/p2-012-postgres-harness.mjs';

const DB_PREFIX = 'ticket_card42b_s2b3_';
const DATABASE_URL = process.env.PILOT_DATABASE_URL?.trim() ?? '';
const IDENTITY_HMAC_KEY = 's2b3-synthetic-identity-hmac-key-32-chars';
const CANONICAL_503 = { error: { code: WORKBENCH_ERROR_CODES.storageFailed, retryable: true } };

function requireDatabaseUrl(): string {
  assert.ok(DATABASE_URL.length > 0, 'PILOT_DATABASE_URL is required; database tests must not be skipped');
  return DATABASE_URL;
}

interface LockFaultController {
  matcher: RegExp | null;
  onBeforeTarget: (() => Promise<void>) | null;
  observedSqlState: string | null;
}

function createLockTimeoutQueryable(pool: PostgresPool, controller: LockFaultController): PostgresTransaction {
  return {
    async query<R extends PostgresQueryRow = Record<string, unknown>>(
      sql: string,
      values?: unknown[],
    ): Promise<PostgresQueryResult<R>> {
      if (controller.matcher?.test(sql)) {
        const hook = controller.onBeforeTarget;
        controller.onBeforeTarget = null;
        if (hook) await hook();
        const client = await pool.connect();
        let destroy = false;
        try {
          await client.query('BEGIN');
          await client.query("SET LOCAL lock_timeout = '50ms'");
          const result = await client.query<R>(sql, values);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
            controller.observedSqlState = error.code;
          }
          try { await client.query('ROLLBACK'); } catch { destroy = true; }
          throw error;
        } finally {
          client.release(destroy);
        }
      }
      return pool.query<R>(sql, values);
    },
  };
}

async function withTableAccessExclusiveLock<T>(
  pool: PostgresPool,
  qualifiedTable: string,
  run: () => Promise<T>,
): Promise<T> {
  const gate = await pool.connect();
  let destroy = false;
  try {
    await gate.query('BEGIN');
    await gate.query(`LOCK TABLE ${qualifiedTable} IN ACCESS EXCLUSIVE MODE`);
    return await run();
  } finally {
    try { await gate.query('ROLLBACK'); } catch { destroy = true; }
    gate.release(destroy);
  }
}

interface IsolatedDbContext {
  pool: PostgresPool;
  databaseConnection: { host: string; port: number; user: string; password?: string; database: string };
  databaseUrl: string;
  databaseName: string;
}

async function migrateThrough036(pool: PostgresPool, databaseUrl: string) {
  await applyThrough031({ pool, databaseUrl });
  const apply = { databaseUrl, mode: 'apply' as const };
  await migrateWorkbenchAuth(apply);
  await migrateThirdPartyStaffDirectory(apply);
}

async function samplePhysicalEpochMs(pool: PostgresPool): Promise<bigint> {
  const row = await pool.query<{ epoch: string }>('SELECT platform.physical_epoch_ms()::text AS epoch');
  const raw = row.rows[0]?.epoch;
  assert.ok(raw, 'platform.physical_epoch_ms() must return an epoch value');
  return BigInt(raw);
}

async function extendIntakeRetention(pool: PostgresPool, intakeId: string): Promise<void> {
  const retentionEpoch = String((await samplePhysicalEpochMs(pool)) + 86_400_000n);
  await pool.query(
    `UPDATE intake.service_intake
        SET retention_until = platform.local_from_epoch_ms($2::bigint),
            retention_until_epoch_ms = $2::bigint
      WHERE id = $1::uuid`,
    [intakeId, retentionEpoch],
  );
}

test('S2b-3 (1): reporterContact and deliveries enforce final READ (403/404) before real PG18 55P03 and keep staff directory best-effort', async () => {
  const configuredDatabaseUrl = requireDatabaseUrl();
  await withP2015IsolatedDatabase({
    databaseUrl: configuredDatabaseUrl,
    purpose: 's2b3read',
    namePrefix: DB_PREFIX,
    max: 4,
    run: async ({ pool, databaseConnection, databaseUrl, databaseName }: IsolatedDbContext) => {
      await migrateThrough036(pool, databaseUrl);
      await migrateTicketReporterProfiles({ databaseUrl, expectedDatabase: databaseName, mode: 'apply' });

      await pool.query(
        `INSERT INTO pilot_ticket.resolver_team(team_id, display_name, is_active)
         VALUES ('S2B3_OTHER_TEAM', '其他合成组（合成）', true)
         ON CONFLICT (team_id) DO NOTHING`,
      );
      const principalRow = await pool.query<{ id: string }>(
        `INSERT INTO pilot_ticket.pilot_principal(wecom_user_id, display_name, is_active)
         VALUES ('s2b3-handler', '合成处理人（合成）', true)
         RETURNING id::text`,
      );
      const principalId = principalRow.rows[0]?.id;
      assert.ok(principalId);
      await pool.query(
        `INSERT INTO pilot_ticket.pilot_principal_role(principal_id, role) VALUES ($1::uuid, 'HANDLER')`,
        [principalId],
      );
      await pool.query(
        `INSERT INTO pilot_ticket.pilot_team_member(team_id, principal_id) VALUES ('PILOT_IT', $1::uuid)`,
        [principalId],
      );

      const seeded = await seedPersistedIntake({
        pool,
        text: '处方提交不了（合成）',
        chatType: 'single',
        requestType: 'INCIDENT',
        status: 'RECEIVED',
        tag: 's2b3-read',
      });
      await extendIntakeRetention(pool, seeded.intakeId);

      const ticketCore = createPilotTicketCore({ pool });
      const created = await ticketCore.createForIntake({
        intakeId: seeded.intakeId,
        occurredAt: seeded.receivedAt,
        traceId: 'trace-s2b3-read',
      });
      assert.ok(created.ticket);
      const ticketId = created.ticket.id;

      const reporterHash = reporterIdentityHash({
        provider: 'WECOM_AIBOT',
        bot_id: 'bot-test',
        reporter_external_id: 'user-test',
        hmac_key: IDENTITY_HMAC_KEY,
      });
      const nowEpoch = await samplePhysicalEpochMs(pool);
      const evaluationDueEpoch = String(nowEpoch);
      const futureEpoch = String(nowEpoch + 86_400_000n);
      const journeyRow = await pool.query<{ id: string }>(
        `INSERT INTO intake.contact_journey(
           creation_key, origin_intake_id, linked_ticket_id, entry_mode, origin_channel, current_channel,
           reporter_identity_hash, profile_resolution_status, profile_snapshot, profile_snapshot_hash,
           status, evaluation_due_at, evaluation_due_epoch_ms, reported_at, last_activity_at,
           privacy_class, retention_until, retention_until_epoch_ms
         ) VALUES (
           $1, $2::uuid, $3::uuid, 'DIRECT_ORGANIC', 'WECOM_DIRECT', 'WECOM_DIRECT',
           $4, 'DEFERRED', '{}'::jsonb, repeat('0', 64),
           'TICKET_LINKED', platform.local_from_epoch_ms($5::bigint), $5::bigint,
           platform.local_from_epoch_ms($5::bigint), platform.local_from_epoch_ms($5::bigint),
           'INTERNAL', platform.local_from_epoch_ms($6::bigint), $6::bigint
         ) RETURNING id::text`,
        [`journey-s2b3-${randomUUID()}`, seeded.intakeId, ticketId, reporterHash, evaluationDueEpoch, futureEpoch],
      );
      const journeyId = journeyRow.rows[0]?.id;
      assert.ok(journeyId);
      await pool.query(
        `INSERT INTO intake.channel_leg(
           journey_id, leg_ordinal, leg_type, source_intake_id, origin_channel_message_id,
           provider_context_hash, channel_identity_hash, reporter_identity_hash, status, opened_at
         ) VALUES ($1::uuid, 1, 'DIRECT_ORGANIC', $2::uuid, $3::bigint, repeat('a', 64), repeat('b', 64), $4, 'OPEN', platform.local_now())`,
        [journeyId, seeded.intakeId, seeded.messageId, reporterHash],
      );
      await pool.query(
        `INSERT INTO intake.ticket_reporter_profile(
           ticket_id, source_intake_id, source_provider, source_channel, source_label, source_bot_id,
           reporter_identity_hash, state, reporter_name, reporter_department, profile_source,
           captured_epoch_ms, attempts, next_attempt_epoch_ms, created_epoch_ms, updated_epoch_ms
         ) VALUES (
           $1::uuid, $2::uuid, 'WECOM_AIBOT', 'WECOM_DIRECT', '企业微信单聊', 'bot-test',
           $3, 'RESOLVED', '合成报修人（合成）', '合成信息科（合成）', 'LATER_LOOKUP',
           platform.physical_epoch_ms(), 1, NULL, platform.physical_epoch_ms(), platform.physical_epoch_ms()
         )`,
        [ticketId, seeded.intakeId, reporterHash],
      );

      const directoryStore = createThirdPartyStaffDirectoryStore({ pool });
      await directoryStore.publishSnapshot({
        source_scope: 'FORMAL',
        root_ref: 'root-s2b3',
        snapshot: {
          snapshot_version: 'a'.repeat(64),
          departments: [
            { provider_department_id: 'root', parent_provider_department_id: null, name: '医院（合成）', provider_gid: '1', provider_gid_type: 'number', depth: 0 },
            { provider_department_id: 'dept-1', parent_provider_department_id: 'root', name: '合成信息科（合成）', provider_gid: '2', provider_gid_type: 'number', depth: 1 },
          ],
          members: [{
            provider_user_id: 'provider-s2b3-1',
            employee_id: 'EMP-S2B3-1',
            nickname: '当前合成报修人（合成）',
            phone: '13800001234',
            provider_wecom_id: 'wecom-s2b3-1',
          }],
          memberships: [{ provider_user_id: 'provider-s2b3-1', provider_department_id: 'dept-1' }],
          protocol_warnings: [],
          counts: { departments: 2, members: 1, memberships: 1, max_depth: 1 },
        },
      });
      const storedMember = await directoryStore.findMemberByProviderUserId({
        source_scope: 'FORMAL',
        provider_user_id: 'provider-s2b3-1',
      });
      assert.ok(storedMember);
      await directoryStore.saveResolvedProfile({
        source_scope: 'FORMAL',
        reporter_identity_hash: reporterHash,
        source_namespace: 'WECOM_AIBOT',
        resolution_method: 'EXPLICIT_UID_RESOLVER',
        member: storedMember,
        profile: {
          provider_user_id: 'provider-s2b3-1',
          employee_id: 'EMP-S2B3-1',
          display_name: '当前合成报修人（合成）',
          phone: '13800001234',
          sex: '1',
          avatar_url: 'https://avatar.example.test/s2b3',
        },
      });

      const controller: LockFaultController = { matcher: null, onBeforeTarget: null, observedSqlState: null };
      const faultPool = createLockTimeoutQueryable(pool, controller);
      const directoryFaultPool = createPostgresPool({
        ...databaseConnection,
        max: 1,
        connectionTimeoutMillis: 5_000,
        options: '-c lock_timeout=50ms',
        application_name: 's2b3_dir_lock',
      });
      const faultDirectoryStore = createThirdPartyStaffDirectoryStore({ pool: directoryFaultPool });

      let directoryMode: 'real' | 'generic-error' = 'real';
      let onDirectoryLookup: (() => Promise<void>) | null = null;
      const wrappedDirectoryStore = {
        async findByReporterHash(input: { source_scope: string; reporter_identity_hash: string }) {
          const hook = onDirectoryLookup;
          onDirectoryLookup = null;
          if (hook) await hook();
          if (directoryMode === 'generic-error') {
            throw new Error('synthetic non-transient directory failure');
          }
          try {
            return await faultDirectoryStore.findByReporterHash(input);
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
              controller.observedSqlState = error.code;
            }
            throw error;
          }
        },
      };

      const authorization = createPilotWorkbenchAuthorizationAdapter({ pool });
      const queryWithDirectoryOnly = createP2016TicketQuery({
        pool: faultPool,
        enabled: true,
        authorization,
        directoryStore: wrappedDirectoryStore,
        workbenchReporterProfilesEnabled: false,
      });
      const queryWithRetainedProfile = createP2016TicketQuery({
        pool: faultPool,
        enabled: true,
        authorization,
        directoryStore: wrappedDirectoryStore,
        workbenchReporterProfilesEnabled: true,
      });

      let activeQuery = queryWithDirectoryOnly;
      const authContext = {
        principal_id: principalId,
        auth_method: 'BEARER' as const,
        expires_epoch_ms: futureEpoch,
      };
      const stubQuery = createConversationWorkbenchQueryService({
        pool,
        authorize: authorization,
        enabled: true,
      });
      const stubFacade = createConversationWorkbenchCommandFacade({
        controlService: createConversationControlService({
          pool,
          enabled: true,
          authorize: createPilotConversationControlAuthorization({ pool }),
          realtimeAppender: appendRealtimeEvent,
        }),
        communicationService: createCommunicationService({ pool, enabled: true }),
        deliveryControl: createWorkbenchDeliveryControl({
          pool,
          authorize: authorization,
          enabled: true,
          operatorPort: createCommunicationDeliveryOperatorPort({ pool }),
          reconciliationPort: createCommunicationReconciliationPort({ pool }),
        }),
        authorize: authorization,
        enabled: true,
      });
      const server = createConversationWorkbenchHttpServer({
        enabled: true,
        queryService: stubQuery,
        commandFacade: stubFacade,
        authenticate: () => authContext,
        authenticatedHandler: async (context) => {
          const handler = createP2016WorkbenchHttp({
            enabled: true,
            query: activeQuery,
            tickets: {
              perform: async () => { throw new Error('unused'); },
              internalNoteReceipt: async () => { throw new Error('unused'); },
            },
            reviews: {
              manualReviewReceipt: async () => { throw new Error('unused'); },
              listManualReviews: async () => { throw new Error('unused'); },
              getManualReviewDetail: async () => { throw new Error('unused'); },
              journey: async () => { throw new Error('unused'); },
              resolveManualReview: async () => { throw new Error('unused'); },
            },
            deliveryControl: {
              perform: async () => { throw new Error('unused'); },
            },
          });
          return handler(context);
        },
      });
      const { port } = await listenConversationWorkbenchServer(server, { host: '127.0.0.1', port: 0 });
      const origin = `http://127.0.0.1:${port}`;

      const getJson = async (path: string) => {
        const res = await fetch(`${origin}${path}`, { headers: { authorization: 'Bearer synthetic-s2b3' } });
        const body: unknown = await res.json();
        return { status: res.status, body };
      };
      const setPrincipalActive = async (isActive: boolean) => {
        await pool.query('UPDATE pilot_ticket.pilot_principal SET is_active = $2 WHERE id = $1::uuid', [principalId, isActive]);
      };
      const setTicketTeam = async (teamId: string) => {
        await pool.query('UPDATE pilot_ticket.ticket SET resolver_team_id = $2 WHERE id = $1::uuid', [ticketId, teamId]);
      };

      try {
        // --- A. directoryStore.findByReporterHash under real PG18 55P03 ---
        activeQuery = queryWithDirectoryOnly;
        controller.matcher = null;

        await withTableAccessExclusiveLock(pool, 'directory.identity_binding', async () => {
          // A1: Revoke principal during lookup -> 403 even with real 55P03.
          controller.observedSqlState = null;
          onDirectoryLookup = () => setPrincipalActive(false);
          const revoked = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(revoked.status, 403);
          assert.deepEqual(revoked.body, { error: { code: 'P2_016_FORBIDDEN', retryable: false } });
          await setPrincipalActive(true);

          // A2: Lose ticket access (team reassigned) during lookup -> 404 even with real 55P03.
          controller.observedSqlState = null;
          onDirectoryLookup = () => setTicketTeam('S2B3_OTHER_TEAM');
          const lostTicket = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(lostTicket.status, 404);
          assert.deepEqual(lostTicket.body, { error: { code: 'P2_016_NOT_FOUND', retryable: false } });
          await setTicketTeam('PILOT_IT');

          // A3: Authorized reader + real 55P03 on optional staff directory -> 200 with STALE (best-effort enrichment never propagates transients).
          controller.observedSqlState = null;
          const authorizedStale = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(authorizedStale.status, 200);
          assert.equal((authorizedStale.body as { current_profile?: { status?: string } }).current_profile?.status, 'STALE');
        });

        // A4: Generic non-transient directory failure -> unchanged STALE (200) for authorized, 403 for revoked.
        controller.matcher = null;
        directoryMode = 'generic-error';
        const stale = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
        assert.equal(stale.status, 200);
        assert.equal((stale.body as { current_profile?: { status?: string } }).current_profile?.status, 'STALE');

        onDirectoryLookup = () => setPrincipalActive(false);
        const staleRevoked = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
        assert.equal(staleRevoked.status, 403);
        assert.deepEqual(staleRevoked.body, { error: { code: 'P2_016_FORBIDDEN', retryable: false } });
        await setPrincipalActive(true);
        directoryMode = 'real';

        // Positive control unlocked: current_profile RESOLVED.
        const resolvedDirectory = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
        assert.equal(resolvedDirectory.status, 200);
        assert.equal((resolvedDirectory.body as { current_profile?: { status?: string } }).current_profile?.status, 'RESOLVED');

        // --- B. readTicketReporterProfiles under real PG18 55P03 ---
        activeQuery = queryWithRetainedProfile;
        controller.matcher = /FROM intake\.ticket_reporter_profile/u;

        await withTableAccessExclusiveLock(pool, 'intake.ticket_reporter_profile', async () => {
          controller.observedSqlState = null;
          controller.onBeforeTarget = () => setPrincipalActive(false);
          const revoked = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(revoked.status, 403);
          assert.deepEqual(revoked.body, { error: { code: 'P2_016_FORBIDDEN', retryable: false } });
          await setPrincipalActive(true);

          controller.observedSqlState = null;
          controller.onBeforeTarget = () => setTicketTeam('S2B3_OTHER_TEAM');
          const lostTicket = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(lostTicket.status, 404);
          assert.deepEqual(lostTicket.body, { error: { code: 'P2_016_NOT_FOUND', retryable: false } });
          await setTicketTeam('PILOT_IT');

          controller.observedSqlState = null;
          const authorized503 = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(authorized503.status, 503);
          assert.deepEqual(authorized503.body, CANONICAL_503);
        });

        // Positive control unlocked: retained_profile returned.
        controller.matcher = null;
        const retainedOk = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
        assert.equal(retainedOk.status, 200);
        assert.equal((retainedOk.body as { retained_profile?: { name?: string } }).retained_profile?.name, '合成报修人（合成）');

        // --- C. reporterContact journey query under real PG18 55P03 ---
        controller.matcher = /FROM intake\.channel_leg/u;
        await withTableAccessExclusiveLock(pool, 'intake.contact_journey', async () => {
          controller.observedSqlState = null;
          controller.onBeforeTarget = () => setPrincipalActive(false);
          const revoked = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(revoked.status, 403);
          assert.deepEqual(revoked.body, { error: { code: 'P2_016_FORBIDDEN', retryable: false } });
          await setPrincipalActive(true);

          controller.observedSqlState = null;
          const authorized503 = await getJson(`/api/tickets/${ticketId}/reporter-contact`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(authorized503.status, 503);
          assert.deepEqual(authorized503.body, CANONICAL_503);
        });

        // --- D. deliveries under real PG18 55P03 ---
        controller.matcher = /FROM communication\.ticket_notification_binding/u;
        await withTableAccessExclusiveLock(pool, 'communication.delivery', async () => {
          controller.observedSqlState = null;
          controller.onBeforeTarget = () => setPrincipalActive(false);
          const revoked = await getJson(`/api/tickets/${ticketId}/deliveries`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(revoked.status, 403);
          assert.deepEqual(revoked.body, { error: { code: 'P2_016_FORBIDDEN', retryable: false } });
          await setPrincipalActive(true);

          controller.observedSqlState = null;
          controller.onBeforeTarget = () => setTicketTeam('S2B3_OTHER_TEAM');
          const lostTicket = await getJson(`/api/tickets/${ticketId}/deliveries`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(lostTicket.status, 404);
          assert.deepEqual(lostTicket.body, { error: { code: 'P2_016_NOT_FOUND', retryable: false } });
          await setTicketTeam('PILOT_IT');

          controller.observedSqlState = null;
          const authorized503 = await getJson(`/api/tickets/${ticketId}/deliveries`);
          assert.equal(controller.observedSqlState, '55P03');
          assert.equal(authorized503.status, 503);
          assert.deepEqual(authorized503.body, CANONICAL_503);
        });

        controller.matcher = null;
        const deliveriesOk = await getJson(`/api/tickets/${ticketId}/deliveries`);
        assert.equal(deliveriesOk.status, 200);
        assert.deepEqual(deliveriesOk.body, { items: [] });
      } finally {
        await closeConversationWorkbenchServer(server);
        await directoryFaultPool.end();
      }
    },
  });
});

test('S2b-3 (2a): Bot intake Worker degrades transient directory failures to DEFERRED and creates both synthetic tickets in one batch', async () => {
  const configuredDatabaseUrl = requireDatabaseUrl();
  await withP2015IsolatedDatabase({
    databaseUrl: configuredDatabaseUrl,
    purpose: 's2b3work',
    namePrefix: DB_PREFIX,
    max: 4,
    run: async ({ pool, databaseConnection, databaseUrl }: IsolatedDbContext) => {
      await migrateThrough036(pool, databaseUrl);

      const firstIntake = await seedPersistedIntake({
        pool,
        text: '处方提交不了（合成）',
        chatType: 'single',
        tag: 's2b3-bot-1',
      });
      const secondIntake = await seedPersistedIntake({
        pool,
        text: '处方提交不了，请尽快处理（合成）',
        chatType: 'single',
        tag: 's2b3-bot-2',
      });
      await extendIntakeRetention(pool, firstIntake.intakeId);
      await extendIntakeRetention(pool, secondIntake.intakeId);

      // Part 1: Real PostgreSQL 18 55P03 lock_timeout inside third-party staff directory lookup.
      let observedSqlState: string | null = null;
      const directoryPool = createPostgresPool({
        ...databaseConnection,
        max: 1,
        connectionTimeoutMillis: 5_000,
        options: '-c lock_timeout=50ms',
        application_name: 's2b3_worker_dir',
      });
      const baseStore = createThirdPartyStaffDirectoryStore({ pool: directoryPool });
      const store = {
        ...baseStore,
        async findByReporterHash(input: { source_scope: string; reporter_identity_hash: string }) {
          try {
            return await baseStore.findByReporterHash(input);
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
              observedSqlState = error.code;
            }
            throw error;
          }
        },
      };
      try {
      let providerCalls = 0;
      const reporterDirectory = createThirdPartyReporterDirectory({
        enabled: true,
        store,
        provider: {
          getPersonProfile: async () => {
            providerCalls += 1;
            return { status: 'NOT_FOUND' };
          },
        },
        sourceScope: 'FORMAL',
        timeoutMs: 2_000,
      });

      const decisions = createDecisionStore();
      const reviews = createManualReviewStore({ authorizer: { authorizedJourneyIds: async () => [] } });
      const executor = createSafeActionExecutor({
        decisionStore: decisions,
        manualReviewStore: reviews,
        intakeDecisionPort: createServiceIntakeDecisionPort(),
        ticketCommandPort: createExistingTicketCommandPort({ ticketCore: createPilotTicketCore({ pool }) }),
        communicationPort: createP2004FixedCommunicationPort(),
      });
      const orchestrator = createRuleFirstOrchestrator({
        pool,
        identityHmacKey: IDENTITY_HMAC_KEY,
        directoryPort: reporterDirectory,
        directorySource: THIRD_STAFF_SOURCE,
        journeyStore: createP2016GuidedJourneyStore(),
        decisionStore: decisions,
        safeActionExecutor: executor,
      });
      const worker = createP2015Worker({ pool, orchestrator });

      const batch1 = await withTableAccessExclusiveLock(pool, 'directory.identity_binding', () => worker.processDueBatch({
        batch_size: 2,
        feature_flags: { RULE_FIRST_ORCHESTRATION_ENABLED: true, MANUAL_REVIEW_QUEUE_ENABLED: true },
      }));

      assert.equal(observedSqlState, '55P03');
      assert.equal(providerCalls, 0);
      assert.equal(batch1.disabled, false);
      assert.equal(batch1.claimed, 2);
      assert.equal(batch1.processed, 2);

      const batch1Journeys = await pool.query<{ origin_intake_id: string; profile_resolution_status: string; linked_ticket_id: string | null }>(
        `SELECT origin_intake_id::text, profile_resolution_status, linked_ticket_id::text
           FROM intake.contact_journey
          WHERE origin_intake_id = ANY($1::uuid[])
          ORDER BY origin_intake_id`,
        [[firstIntake.intakeId, secondIntake.intakeId]],
      );
      assert.equal(batch1Journeys.rowCount, 2);
      for (const row of batch1Journeys.rows) {
        assert.equal(row.profile_resolution_status, 'DEFERRED');
        assert.ok(row.linked_ticket_id, 'ticket must be created despite directory 55P03');
      }
      const batch1Tickets = await pool.query(
        'SELECT id::text FROM pilot_ticket.ticket WHERE source_intake_id = ANY($1::uuid[])',
        [[firstIntake.intakeId, secondIntake.intakeId]],
      );
      assert.equal(batch1Tickets.rowCount, 2);

      // Part 2: Two more synthetic Bot candidates hitting storage-503 adapter shape and SQLSTATE 40P01.
      const thirdIntake = await seedPersistedIntake({
        pool,
        text: '处方提交不了，窗口无法打印（合成）',
        chatType: 'single',
        tag: 's2b3-bot-3',
      });
      const fourthIntake = await seedPersistedIntake({
        pool,
        text: '处方提交不了，系统报错（合成）',
        chatType: 'single',
        tag: 's2b3-bot-4',
      });
      await extendIntakeRetention(pool, thirdIntake.intakeId);
      await extendIntakeRetention(pool, fourthIntake.intakeId);

      let lookupCount = 0;
      const syntheticFaultDirectory = createThirdPartyReporterDirectory({
        enabled: true,
        store: {
          ...store,
          findByReporterHash: async () => {
            lookupCount += 1;
            if (lookupCount === 1) throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503);
            const deadlock = new Error('synthetic deadlock 40P01') as Error & { code: string };
            deadlock.code = '40P01';
            throw deadlock;
          },
        },
        provider: { getPersonProfile: async () => ({ status: 'NOT_FOUND' }) },
        sourceScope: 'FORMAL',
        timeoutMs: 2_000,
      });
      const orchestrator2 = createRuleFirstOrchestrator({
        pool,
        identityHmacKey: IDENTITY_HMAC_KEY,
        directoryPort: syntheticFaultDirectory,
        directorySource: THIRD_STAFF_SOURCE,
        journeyStore: createP2016GuidedJourneyStore(),
        decisionStore: decisions,
        safeActionExecutor: executor,
      });
      const worker2 = createP2015Worker({ pool, orchestrator: orchestrator2 });
      const batch2 = await worker2.processDueBatch({
        batch_size: 2,
        feature_flags: { RULE_FIRST_ORCHESTRATION_ENABLED: true, MANUAL_REVIEW_QUEUE_ENABLED: true },
      });

      assert.equal(lookupCount, 2);
      assert.equal(batch2.disabled, false);
      assert.equal(batch2.claimed, 2);
      assert.equal(batch2.processed, 2);

      const batch2Tickets = await pool.query(
        'SELECT id::text FROM pilot_ticket.ticket WHERE source_intake_id = ANY($1::uuid[])',
        [[thirdIntake.intakeId, fourthIntake.intakeId]],
      );
      assert.equal(batch2Tickets.rowCount, 2);
      } finally {
        await directoryPool.end();
      }
    },
  });
});

test('S2b-3 residual check: zero databases or active backends remain', async () => {
  await assertNoP2015Residual({ databaseUrl: requireDatabaseUrl() });
});
