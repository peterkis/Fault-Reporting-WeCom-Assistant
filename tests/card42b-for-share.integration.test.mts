import {reserveTeamMaintenance} from '../app/server/src/team-maintenance.mjs';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {test} from 'node:test';
import {createPostgresPool, type PostgresPool, type PostgresPoolClient, type PostgresQueryResult} from '../app/server/src/platform/postgres-pool.mjs';
import {loopbackFixtureTarget, withFixtureMigrations} from '../app/server/src/platform/loopback-database.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {createPilotTicketCore, type TicketStatus} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import {appendTicketEvent} from '../app/server/src/p1-006-ticket-state-actions.mjs';
import {createP2016TicketQuery} from '../app/server/src/p2-016-ticket-query.mjs';
import {createP2016TicketCommandFacade} from '../app/server/src/p2-016-ticket-command-facade.mjs';
import {createP2016RealtimeProjector} from '../app/server/src/p2-016-realtime-projector.mjs';
import {createP2016TicketNotificationProjector} from '../app/server/src/p2-016-ticket-notification-projector.mjs';
import {createP2016ManualReviewFacade} from '../app/server/src/p2-016-manual-review-facade.mjs';
import {createWorkbenchIntakeClosure} from '../app/server/src/workbench-intake-closure.mjs';
import {createWorkbenchManualReports} from '../app/server/src/workbench-manual-reports.mjs';
import {createTicketAssignmentService} from '../app/server/src/workbench-ticket-assignment.mjs';
import {createTicketStaffCompletionService} from '../app/server/src/workbench-ticket-completion.mjs';
import {createTicketReturnToDispatchService} from '../app/server/src/workbench-ticket-return-to-dispatch.mjs';
import {createTicketSelfHandlingService} from '../app/server/src/workbench-ticket-self-handling.mjs';
import {createTicketUnassignService} from '../app/server/src/workbench-ticket-unassign.mjs';
import {insertClosureRecord, normalizeClosureInput} from '../app/server/src/service-closure-records.mjs';
import {WORKBENCH_ERROR_CODES, WorkbenchError} from '../app/server/src/p2-006-workbench-query.mjs';
import {
  closeConversationWorkbenchServer,
  listenConversationWorkbenchServer,
  type WorkbenchHttpAuthContext,
} from '../app/server/src/p2-006-workbench-http.mjs';
import {createP2016Runtime} from './helpers/isolated-workbench-runtime.mjs';
import {buildConversationSessionScope, buildConversationThreadIdentity} from '../app/server/src/p2-001-conversation-contracts.mjs';
import {applyFullSchemaThrough078} from './helpers/full-schema-migrations.mjs';
import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {seedPersistedIntake} from './helpers/p2-015-postgres-harness.mjs';

type S3bHttpAuthContext = WorkbenchHttpAuthContext & {session_id: string};

interface Harness {
  pool: PostgresPool;
  adminId: string;
  dispatcherId: string;
  handlerAId: string;
  handlerBId: string;
  teamA: string;
  teamB: string;
  query: ReturnType<typeof createP2016TicketQuery>;
  facade: ReturnType<typeof createP2016TicketCommandFacade>;
  intakeClosure: ReturnType<typeof createWorkbenchIntakeClosure>;
  manualReports: ReturnType<typeof createWorkbenchManualReports>;
  assignment: ReturnType<typeof createTicketAssignmentService>;
  completion: ReturnType<typeof createTicketStaffCompletionService>;
  returnToDispatch: ReturnType<typeof createTicketReturnToDispatchService>;
  selfHandling: ReturnType<typeof createTicketSelfHandlingService>;
  unassign: ReturnType<typeof createTicketUnassignService>;
  createTicket(options?: {
    team?: string;
    assigneeId?: string | null;
    status?: 'NEW' | 'QUEUED' | 'ACCEPTED' | 'IN_PROGRESS' | 'DISMISSED';
    withCycle?: boolean;
    withOpenSession?: boolean;
    beforeClosure?: {status: TicketStatus; assigneeId: string | null; teamId: string};
    textPrefix?: string;
  }): Promise<{ticketId: string; intakeId: string; version: number; cycleId: string | null; sessionId: string | null}>;
  createIntake(): Promise<{intakeId: string; version: number}>;
  createAuthSession(principalId: string): Promise<{sessionId: string; expiresEpochMs: string; authContext: S3bHttpAuthContext}>;
  createRuntimePool(): PostgresPool;
  resetAuthority(): Promise<void>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function withS3bDatabase(run: (harness: Harness) => Promise<void>) {
  const raw = process.env.PILOT_DATABASE_URL;
  assert.ok(raw, 'PILOT_DATABASE_URL must identify a loopback PostgreSQL server');
  const {connection, databaseUrl} = loopbackFixtureTarget(raw);
  const dbName = 'ticket_card42b_s3b_' + randomUUID().replaceAll('-', '');
  const url = new URL(databaseUrl);
  url.pathname = '/' + dbName;
  const admin = createPostgresPool({...connection, database: 'postgres', max: 1});
  let created = false;
  try {
    assert.equal((await admin.query('SHOW server_version_num')).rows[0]?.server_version_num?.toString().slice(0, 2), '18');
    await admin.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    created = true;
    const pool = createPostgresPool({...connection, database: dbName, max: 8});
    try {
      await withFixtureMigrations(url.href, async () => {
        await applyFullSchemaThrough078(url.href);
        const teamA = 'TEAM_S3B_A';
        const teamB = 'TEAM_S3B_B';
        await pool.query(
          `INSERT INTO pilot_ticket.resolver_team(team_id, display_name, is_active)
           VALUES ($1, 'S3b 源处理组（合成）', TRUE), ($2, 'S3b 目标处理组（合成）', TRUE)`,
          [teamA, teamB],
        );
        const access = createPilotAccessService({pool});
        const adminPrincipal = await access.upsertPrincipal({
          wecomUserId: 's3b-admin',
          displayName: 'S3b 管理员（合成）',
          roles: ['ADMIN'],
          resolverTeamIds: [teamA, teamB],
        });
        const dispatcherPrincipal = await access.upsertPrincipal({
          wecomUserId: 's3b-dispatcher',
          displayName: 'S3b 调度员（合成）',
          roles: ['DISPATCHER'],
          resolverTeamIds: [teamA, teamB],
        });
        const handlerAPrincipal = await access.upsertPrincipal({
          wecomUserId: 's3b-handler-a',
          displayName: 'S3b 处理人甲（合成）',
          roles: ['HANDLER'],
          resolverTeamIds: [teamA, teamB],
        });
        const handlerBPrincipal = await access.upsertPrincipal({
          wecomUserId: 's3b-handler-b',
          displayName: 'S3b 处理人乙（合成）',
          roles: ['HANDLER'],
          resolverTeamIds: [teamA, teamB],
        });

        const currentSessionPredicate = (authContext: unknown, principalId: string, start = 1) => {
          const auth = authContext as {session_id: string; expires_epoch_ms: string};
          return {
            sql: `EXISTS(SELECT 1 FROM pilot_ticket.workbench_auth_session sg
              WHERE sg.session_id=$${start}::uuid AND sg.principal_id=$${start + 1}::uuid
                AND sg.state='ACTIVE' AND sg.expires_epoch_ms=$${start + 2}::bigint
                AND sg.expires_epoch_ms>platform.physical_epoch_ms())`,
            values: [auth.session_id, principalId, auth.expires_epoch_ms],
          };
        };

        const query = createP2016TicketQuery({
          pool,
          enabled: true,
          ticketSelfHandlingEnabled: true,
          ticketStaffCompletionEnabled: true,
          ticketAssignmentEnabled: true,
          ticketWaitingActionsEnabled: true,
          ticketReturnToDispatchEnabled: true,
          ticketUnassignEnabled: true,
          ticketReopenRoundsEnabled: true,
        });
        const realtime = createP2016RealtimeProjector({pool, enabled: true});
        const notifications = createP2016TicketNotificationProjector({enabled: true});
        const reviews = createP2016ManualReviewFacade({pool, enabled: true, query, realtimeProjector: realtime});
        const facade = createP2016TicketCommandFacade({
          pool,
          enabled: true,
          query,
          ticketWaitingActionsEnabled: true,
          ticketStaffCompletionEnabled: true,
          ticketReopenRoundsEnabled: true,
          realtimeProjector: realtime.ticket,
        });
        const intakeClosure = createWorkbenchIntakeClosure({
          pool,
          query,
          enabled: true,
          realtime,
          notifications,
          reviews,
        });
        const manualReports = createWorkbenchManualReports({
          pool,
          query,
          enabled: true,
          selfHandlingEnabled: true,
          realtimeProjector: realtime,
          currentSessionPredicate,
        });
        const assignment = createTicketAssignmentService({pool, query, enabled: true, realtimeProjector: realtime.ticket});
        const completion = createTicketStaffCompletionService({pool, query, enabled: true, realtimeProjector: realtime.ticket});
        const returnToDispatch = createTicketReturnToDispatchService({pool, query, enabled: true, realtimeProjector: realtime.ticket});
        const selfHandling = createTicketSelfHandlingService({pool, query, enabled: true, realtimeProjector: realtime.ticket});
        const unassign = createTicketUnassignService({pool, query, enabled: true, realtimeProjector: realtime.ticket});
        const core = createPilotTicketCore({pool});

        async function resetAuthority() {
          await pool.query(
            `UPDATE pilot_ticket.resolver_team SET is_active = TRUE, display_name = CASE WHEN team_id=$1 THEN 'S3b 源处理组（合成）' ELSE 'S3b 目标处理组（合成）' END WHERE team_id IN ($1, $2)`,
            [teamA, teamB],
          );
          await access.upsertPrincipal({wecomUserId: 's3b-admin', displayName: 'S3b 管理员（合成）', roles: ['ADMIN'], resolverTeamIds: [teamA, teamB]});
          await access.upsertPrincipal({wecomUserId: 's3b-dispatcher', displayName: 'S3b 调度员（合成）', roles: ['DISPATCHER'], resolverTeamIds: [teamA, teamB]});
          await access.upsertPrincipal({wecomUserId: 's3b-handler-a', displayName: 'S3b 处理人甲（合成）', roles: ['HANDLER'], resolverTeamIds: [teamA, teamB]});
          await access.upsertPrincipal({wecomUserId: 's3b-handler-b', displayName: 'S3b 处理人乙（合成）', roles: ['HANDLER'], resolverTeamIds: [teamA, teamB]});
          await pool.query(`UPDATE pilot_ticket.pilot_principal SET is_active = TRUE WHERE id = ANY($1::uuid[])`, [
            [adminPrincipal.id, dispatcherPrincipal.id, handlerAPrincipal.id, handlerBPrincipal.id],
          ]);
        }

        async function createIntake() {
          const seeded = await seedPersistedIntake({
            pool,
            text: 'S3b 合成报修材料 ' + randomUUID(),
            requestType: 'INCIDENT',
            status: 'RECEIVED',
          });
          return {intakeId: seeded.intakeId, version: 1};
        }

        async function createTicket({
          team = teamA,
          assigneeId = null,
          status = 'QUEUED',
          withCycle = false,
          withOpenSession = false,
          beforeClosure,
          textPrefix = 'S3b 合成工单',
        }: Parameters<Harness['createTicket']>[0] = {}) {
          const seeded = await seedPersistedIntake({
            pool,
            text: `${textPrefix} ${randomUUID()}`,
            requestType: 'INCIDENT',
            status: 'RECEIVED',
          });
          const created = await core.createForIntake({
            intakeId: seeded.intakeId,
            occurredAt: seeded.receivedAt,
            traceId: 's3b:' + randomUUID(),
            resolverTeamId: team,
          });
          assert.ok(created.ticket);
          const ticketId = created.ticket.id;
          let version = created.ticket.version;
          let cycleId: string | null = null;
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            if (status !== 'NEW') {
              const queueEvent = await appendTicketEvent({
                transaction: client,
                ticket: {id: ticketId, status: 'QUEUED', version: version + 1},
                eventType: 'ticket.queued',
                oldStatus: 'NEW',
                actor: {type: 'PILOT_USER', id: adminPrincipal.id},
                traceId: 's3b:queue:' + randomUUID(),
              });
              version = queueEvent.aggregate_version;
              let lastEventId = queueEvent.event_id;
              let currentStatus: TicketStatus = 'QUEUED';
              if (status === 'ACCEPTED' || status === 'IN_PROGRESS') {
                assert.ok(assigneeId, 'assigneeId required for ACCEPTED/IN_PROGRESS');
                const acceptEvent = await appendTicketEvent({
                  transaction: client,
                  ticket: {id: ticketId, status: 'ACCEPTED', version: version + 1},
                  eventType: 'ticket.accepted',
                  oldStatus: currentStatus,
                  actor: {type: 'PILOT_USER', id: assigneeId},
                  traceId: 's3b:accept:' + randomUUID(),
                });
                version = acceptEvent.aggregate_version;
                lastEventId = acceptEvent.event_id;
                currentStatus = 'ACCEPTED';
                if (withCycle) {
                  const insertedCycle = await client.query<{id: string}>(
                    `INSERT INTO pilot_ticket.ticket_handling_cycle(
                       ticket_id, cycle_no, source_intake_id, cycle_start_event_id,
                       first_responsibility_event_id, first_responsibility_principal_id,
                       first_responsibility_team_id, client_command_id
                     ) VALUES ($1::uuid, 1, $2::uuid, $3::uuid, $3::uuid, $4::uuid, $5, $6::uuid)
                     RETURNING id::text`,
                    [ticketId, seeded.intakeId, acceptEvent.event_id, assigneeId, team, randomUUID()],
                  );
                  cycleId = insertedCycle.rows[0]?.id ?? null;
                  assert.ok(cycleId);
                  await client.query(
                    'INSERT INTO pilot_ticket.ticket_handling_cycle_event(ticket_id, cycle_id, ticket_event_id) VALUES ($1::uuid, $2::uuid, $3::uuid)',
                    [ticketId, cycleId, acceptEvent.event_id],
                  );
                }
              }
              if (status === 'IN_PROGRESS') {
                assert.ok(assigneeId);
                const startEvent = await appendTicketEvent({
                  transaction: client,
                  ticket: {id: ticketId, status: 'IN_PROGRESS', version: version + 1},
                  eventType: 'ticket.started',
                  oldStatus: currentStatus,
                  actor: {type: 'PILOT_USER', id: assigneeId},
                  traceId: 's3b:start:' + randomUUID(),
                });
                version = startEvent.aggregate_version;
                lastEventId = startEvent.event_id;
                currentStatus = 'IN_PROGRESS';
                if (cycleId) {
                  await client.query(
                    'INSERT INTO pilot_ticket.ticket_handling_cycle_event(ticket_id, cycle_id, ticket_event_id) VALUES ($1::uuid, $2::uuid, $3::uuid)',
                    [ticketId, cycleId, startEvent.event_id],
                  );
                }
              }
              if (status === 'DISMISSED') {
                const dismissEvent = await appendTicketEvent({
                  transaction: client,
                  ticket: {id: ticketId, status: 'DISMISSED', version: version + 1},
                  eventType: 'ticket.dismissed',
                  oldStatus: beforeClosure?.status ?? currentStatus,
                  actor: {type: 'PILOT_USER', id: adminPrincipal.id},
                  traceId: 's3b:dismiss:' + randomUUID(),
                });
                version = dismissEvent.aggregate_version;
                lastEventId = dismissEvent.event_id;
                currentStatus = 'DISMISSED';
                await insertClosureRecord({
                  transaction: client,
                  subjectType: 'TICKET',
                  subjectId: ticketId,
                  beforeStatus: beforeClosure?.status ?? 'IN_PROGRESS',
                  beforeAssignee: beforeClosure?.assigneeId ?? null,
                  beforeTeam: beforeClosure?.teamId ?? team,
                  beforeVersion: version - 1,
                  beforeSnapshot: {},
                  actor: adminPrincipal.id,
                  source: 'MANUAL',
                  input: normalizeClosureInput({reason_code: 'FALSE_REPORT_OR_TEST'}),
                  ticketEventId: dismissEvent.event_id,
                });
              }
              assert.ok(lastEventId);
              await client.query(
                `UPDATE pilot_ticket.ticket
                    SET status = $2, assignee_id = $3::uuid, resolver_team_id = $4,
                        version = $5, current_handling_cycle_id = $6::uuid,
                        terminal_at = CASE WHEN $2 IN ('RESOLVED', 'COMPLETED', 'DISMISSED') THEN platform.local_now() ELSE NULL END
                  WHERE id = $1::uuid`,
                [ticketId, currentStatus, status === 'DISMISSED' ? null : assigneeId, team, version, cycleId],
              );
            }
            let sessionId: string | null = null;
            if (withOpenSession) {
              const identity = buildConversationThreadIdentity({
                provider: 'WECOM_AIBOT',
                botId: 's3b-bot-' + randomUUID(),
                chatType: 'group',
                chatId: 's3b-chat-' + randomUUID(),
                senderUserId: 's3b-reporter-' + randomUUID(),
              });
              const thread = (
                await client.query<{id: string}>(
                  `INSERT INTO conversation.thread(provider, channel_account_id, chat_type, external_thread_key, thread_key)
                   VALUES ($1, $2, $3, $4, $5) RETURNING id::text`,
                  [identity.provider, identity.channel_account_id, identity.chat_type, identity.external_thread_key, identity.thread_key],
                )
              ).rows[0];
              assert.ok(thread);
              const scope = buildConversationSessionScope({
                threadKey: identity.thread_key,
                participantKey: identity.participant_key,
                serviceIntakeId: seeded.intakeId,
                creationIdempotencyKey: 's3b:session:' + randomUUID(),
              });
              const session = (
                await client.query<{id: string}>(
                  `INSERT INTO conversation.session(thread_id, participant_key, service_intake_id, session_scope_key, creation_idempotency_key, status, control_mode, last_activity_at)
                   VALUES ($1::uuid, $2, $3::uuid, $4, $5, 'OPEN', 'HUMAN', platform.local_now()) RETURNING id::text`,
                  [thread.id, scope.participant_key, seeded.intakeId, scope.session_scope_key, scope.creation_idempotency_key],
                )
              ).rows[0];
              assert.ok(session);
              sessionId = session.id;
            }
            await client.query('COMMIT');
            return {ticketId, intakeId: seeded.intakeId, version, cycleId, sessionId};
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          } finally {
            client.release();
          }
        }

        async function createAuthSession(principalId: string) {
          const issued = Date.now();
          const expiresEpochMs = String(issued + 3600_000);
          const session = (
            await pool.query<{session_id: string}>(
              `INSERT INTO pilot_ticket.workbench_auth_session
                 (session_token_hash, csrf_token_hash, principal_id, identity_hash, created_at, created_epoch_ms, last_seen_at, last_seen_epoch_ms, expires_epoch_ms, expires_at)
               VALUES ($1, $2, $3::uuid, $4, platform.local_from_epoch_ms($5), $5, platform.local_from_epoch_ms($5), $5, $6, platform.local_from_epoch_ms($6))
               RETURNING session_id::text`,
              [sha256('tok:' + randomUUID()), sha256('csrf:' + randomUUID()), principalId, sha256('id:' + principalId), String(issued), expiresEpochMs],
            )
          ).rows[0];
          assert.ok(session);
          const authContext: S3bHttpAuthContext = {
            principal_id: principalId,
            auth_method: 'COOKIE',
            session_id: session.session_id,
            expires_epoch_ms: expiresEpochMs,
          };
          return {
            sessionId: session.session_id,
            expiresEpochMs,
            authContext,
          };
        }

        await run({
          pool,
          adminId: adminPrincipal.id,
          dispatcherId: dispatcherPrincipal.id,
          handlerAId: handlerAPrincipal.id,
          handlerBId: handlerBPrincipal.id,
          teamA,
          teamB,
          query,
          facade,
          intakeClosure,
          manualReports,
          assignment,
          completion,
          returnToDispatch,
          selfHandling,
          unassign,
          createTicket,
          createIntake,
          createAuthSession,
          createRuntimePool: () => createPostgresPool({...connection, database: dbName, max: 4}),
          resetAuthority,
        });
      });
    } finally {
      await pool.end();
    }
  } finally {
    try {
      if (created) await admin.query(`DROP DATABASE "${dbName}"`);
    } finally {
      await admin.end();
    }
  }
}

/**
 * Observe SQL on a pool without wrapping clients in a Proxy (appendRealtimeEvent
 * intentionally rejects Proxy transaction handles via util.types.isProxy).
 */
async function observePoolSql<T>(
  pool: PostgresPool,
  command: () => Promise<T>,
  afterQuery?: (sql: string, rawQuery: PostgresPoolClient['query']) => Promise<void>,
): Promise<{value: T; sql: string[]}> {
  const sqlLog: string[] = [];
  const origConnect = pool.connect;
  pool.connect = new Proxy(origConnect, {
    apply(fn, _receiver, args) {
      const acquired = Reflect.apply(fn, pool, args);
      if (args.length) return acquired;
      return Promise.resolve(acquired).then((client: PostgresPoolClient) => {
        const origQuery = client.query;
        const origRelease = client.release;
        const rawQuery: PostgresPoolClient['query'] = ((...qArgs: Parameters<PostgresPoolClient['query']>) =>
          Reflect.apply(origQuery, client, qArgs)) as PostgresPoolClient['query'];
        client.query = ((...qArgs: Parameters<PostgresPoolClient['query']>) => {
          const text = typeof qArgs[0] === 'string' ? qArgs[0] : undefined;
          const pending = Reflect.apply(origQuery, client, qArgs);
          if (text !== undefined) {
            sqlLog.push(text);
            if (afterQuery) {
              return Promise.resolve(pending).then(async result => {
                await afterQuery(text, rawQuery);
                return result;
              });
            }
          }
          return pending;
        }) as PostgresPoolClient['query'];
        client.release = ((err?: Error | boolean) => {
          client.query = origQuery;
          client.release = origRelease;
          return Reflect.apply(origRelease, client, [err]);
        }) as PostgresPoolClient['release'];
        return client;
      });
    },
  });
  try {
    return {value: await command(), sql: sqlLog};
  } finally {
    pool.connect = origConnect;
  }
}

/**
 * Hold non-key locks in `gate` until AFTER `command()` commits.
 * Arms bounded lock_timeout and statement_timeout immediately after every BEGIN
 * on the command connection, independent of whether the SQL matches `expectedClause`,
 * so a regression to an old blocking clause fails fast instead of hanging.
 */
async function assertDoesNotBlockOnNonKeyLock<T>(
  pool: PostgresPool,
  holdNonKey: (gate: PostgresPoolClient) => Promise<void>,
  expectedClause: RegExp,
  command: () => Promise<T>,
): Promise<T> {
  const gate = await pool.connect();
  let gateOpen = false;
  try {
    await gate.query('BEGIN');
    gateOpen = true;
    await holdNonKey(gate);
    let armedTransactions = 0;
    const observed = await observePoolSql(pool, command, async (sql, rawQuery) => {
      if (/^\s*BEGIN\b/iu.test(sql)) {
        await rawQuery("SET LOCAL lock_timeout='1500ms'");
        await rawQuery("SET LOCAL statement_timeout='5000ms'");
        armedTransactions += 1;
      }
    });
    assert.ok(armedTransactions > 0, 'expected command to BEGIN a transaction and arm lock_timeout/statement_timeout');
    assert.ok(
      observed.sql.some(sql => expectedClause.test(sql)),
      `expected SQL matching ${expectedClause} to execute during command`,
    );
    return observed.value;
  } finally {
    if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
    gate.release();
  }
}

async function readDatabaseDeadlocks(pool: PostgresPool): Promise<number> {
  await pool.query('SELECT pg_stat_clear_snapshot()');
  const row = (
    await pool.query<{deadlocks: string}>('SELECT deadlocks::text FROM pg_stat_database WHERE datname = current_database()')
  ).rows[0];
  return Number(row?.deadlocks ?? '0');
}

async function waitForDatabaseDeadlocksAtLeast(pool: PostgresPool, target: number): Promise<number> {
  const deadline = performance.now() + 2000;
  let current = await readDatabaseDeadlocks(pool);
  while (current < target && performance.now() < deadline) {
    current = await readDatabaseDeadlocks(pool);
  }
  return current;
}

/**
 * Verify alias lock order: while an uncommitted DELETE on `pilot_team_member`
 * blocks `command()` at `waitingSql`, a third connection must still be able to
 * acquire `FOR UPDATE NOWAIT` on `resolver_team` (proving NO lock—not even
 * `FOR KEY SHARE`—is held on `rt` yet), and the same maintenance transaction
 * can deactivate `rt` and commit without deadlocking.
 */
async function assertMembershipLockedBeforeTeam<T>(
  pool: PostgresPool,
  target: {principalId: string; teamId: string},
  waitingSql: RegExp,
  command: () => Promise<T>,
): Promise<T> {
  const deadlocksBefore = await readDatabaseDeadlocks(pool);
  const maint = await pool.connect();
  const probe = await pool.connect();
  let maintOpen = false;
  let probeOpen = false;
  let pending: Promise<T> | undefined;
  try {
    await maint.query('BEGIN');
    maintOpen = true;
    const deleted = await maint.query(
      'DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2',
      [target.principalId, target.teamId],
    );
    assert.equal(deleted.rowCount, 1);

    pending = command();
    void pending.catch(() => undefined);
    await observeBlockedQuery(maint, waitingSql);

    // Third connection: verify NO lock (not even KEY SHARE) is held on resolver_team yet (would fail 55P03 if rt were locked before m).
    await probe.query('BEGIN');
    probeOpen = true;
    const probed = await probe.query<{team_id: string}>(
      'SELECT team_id FROM pilot_ticket.resolver_team WHERE team_id=$1 FOR UPDATE NOWAIT',
      [target.teamId],
    );
    assert.equal(probed.rowCount, 1);
    await probe.query('ROLLBACK');
    probeOpen = false;

    // Same maintenance transaction deactivates the team while command still waits on membership.
    await maint.query("SET LOCAL lock_timeout='1500ms'");
    const deactivated = await maint.query(
      'UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1',
      [target.teamId],
    );
    assert.equal(deactivated.rowCount, 1);
    await maint.query('COMMIT');
    maintOpen = false;

    const result = await pending;
    const deadlocksAfter = await readDatabaseDeadlocks(pool);
    assert.equal(deadlocksAfter, deadlocksBefore, 'expected zero PostgreSQL deadlocks during membership-then-team maintenance');
    return result;
  } finally {
    if (probeOpen) await probe.query('ROLLBACK').catch(() => undefined);
    probe.release();
    if (maintOpen) await maint.query('ROLLBACK').catch(() => undefined);
    maint.release();
    await pending?.catch(() => undefined);
  }
}

async function observeBlockedWhilePending<T>(
  gate: PostgresPoolClient,
  waitingSql: RegExp,
  pending: Promise<T>,
): Promise<number> {
  let settled = false;
  let detail = '';
  void pending.then(
    value => {
      settled = true;
      detail = `resolved with ${JSON.stringify(value)}`;
    },
    error => {
      settled = true;
      detail = `rejected with ${String(error)}`;
    },
  );
  const until = Date.now() + 5000;
  for (;;) {
    assert.equal(settled, false, `command settled before waiting on ${waitingSql}: ${detail}`);
    await gate.query('SELECT pg_stat_clear_snapshot()');
    const waiting = await gate.query<{pid: number; query: string}>(
      `SELECT pid,query FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'
          AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`,
    );
    const blocked = waiting.rows.find(row => waitingSql.test(row.query));
    if (blocked) {
      assert.equal(settled, false, `command settled while observing ${waitingSql}: ${detail}`);
      return blocked.pid;
    }
    assert.ok(Date.now() < until, `expected PostgreSQL lock wait at ${waitingSql}`);
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
}

/**
 * Hold an uncommitted mutation (is_active=false / DELETE / state change) in `gate`,
 * deterministically observe the command waiting on `gate` in pg_stat_activity, then commit `gate`.
 */
async function assertBlocksAndObservesCommit<T>(
  pool: PostgresPool,
  mutate: (gate: PostgresPoolClient) => Promise<void>,
  waitingSql: RegExp,
  command: () => Promise<T>,
): Promise<T> {
  const gate = await pool.connect();
  let gateOpen = false;
  let pending: Promise<T> | undefined;
  try {
    await gate.query('BEGIN');
    gateOpen = true;
    await mutate(gate);
    pending = command();
    void pending.catch(() => undefined);
    await observeBlockedQuery(gate, waitingSql);
    await gate.query('COMMIT');
    gateOpen = false;
    return await pending;
  } finally {
    if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
    gate.release();
    await pending?.catch(() => undefined);
  }
}

async function expectRejected(promise: Promise<unknown>, expectedCode: string, expectedStatus: number) {
  try {
    const value = await promise;
    assert.ok(value && typeof value === 'object' && 'ok' in value, `expected rejection ${expectedCode}, got ${JSON.stringify(value)}`);
    const result = value as {ok: unknown; error?: {code?: unknown}};
    assert.equal(result.ok, false, `expected ok=false (${expectedCode}), got ${JSON.stringify(value)}`);
    assert.equal(result.error?.code, expectedCode, `expected error.code=${expectedCode}, got ${JSON.stringify(value)}`);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    assert.ok(error instanceof WorkbenchError, `expected WorkbenchError (${expectedCode}), got ${String(error)}`);
    assert.equal(error.code, expectedCode);
    assert.equal(error.status, expectedStatus);
  }
}

async function postManualReport(
  manualReports: Harness['manualReports'],
  pathname: '/api/workbench/reports' | '/api/workbench/reports/take-and-start',
  authContext: S3bHttpAuthContext,
  body: Record<string, unknown>,
): Promise<{status: number; payload: unknown}> {
  let capturedStatus = 0;
  let capturedPayload: unknown = null;
  const handled = await manualReports.handler({
    request: {method: 'POST', headers: {}} as IncomingMessage,
    response: {} as ServerResponse,
    url: new URL('http://127.0.0.1' + pathname),
    authContext,
    readJson: async () => body,
    validateWriteRequest: () => undefined,
    json: (_res, status, payload) => {
      capturedStatus = status;
      capturedPayload = payload;
    },
  });
  assert.equal(handled, true);
  return {status: capturedStatus, payload: capturedPayload};
}

test('own-403 assignment keeps the failed UUID across lost and restored Ticket READ',()=>withS3bDatabase(async h=>{
  const target=await h.createTicket({team:h.teamA,status:'QUEUED',assigneeId:null});
  const authContext={principal_id:h.handlerAId},id=randomUUID();
  const assign=(commandId:string)=>h.assignment.perform({authContext,command:{
    ticket_id:target.ticketId,action:'assign',expected_version:target.version,client_command_id:commandId,
    reason_code:'WORKBENCH_ASSIGN',target_principal_id:h.handlerBId,resolver_team_id:h.teamA,communication_choice:'RETAIN_CURRENT',sessions:[],
  }});
  const gate=await h.pool.connect();
  let pending:ReturnType<typeof assign>|undefined;
  try{
    await gate.query('BEGIN');
    assert.equal((await gate.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id=$2',[h.handlerAId,h.teamA])).rowCount,1);
    pending=assign(id);void pending.catch(()=>{});
    await observeBlockedQuery(gate,/SELECT m\.principal_id FROM pilot_ticket\.pilot_team_member m [\s\S]*FOR KEY SHARE OF m,rt/u);
    await gate.query('COMMIT');
    const refusal={ok:false,error:{code:'P2_016_FORBIDDEN',retryable:false},replayed:false};
    assert.deepEqual(await pending,refusal);
    const receipt=()=>h.assignment.acknowledgement({authContext,ticketId:target.ticketId,commandId:id});
    await assert.rejects(receipt(),{status:404,code:'P2_016_NOT_FOUND'});
    assert.deepEqual((await gate.query('SELECT state,error_code,retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[id])).rows,
      [{state:'FAILED',error_code:'P2_016_FORBIDDEN',retryable:false}]);
    await h.resetAuthority();
    assert.deepEqual(await receipt(),{state:'FAILED',error:refusal.error});
    assert.deepEqual(await assign(id),{...refusal,replayed:true});
    assert.deepEqual((await gate.query('SELECT assignee_id,version FROM pilot_ticket.ticket WHERE id=$1',[target.ticketId])).rows,
      [{assignee_id:null,version:target.version}]);
    assert.equal((await assign(randomUUID())).ok,true);
  }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
}));

test('#258 #259 #260 team maintenance fences same-team and cross-team assignment in either write order',()=>withS3bDatabase(async h=>{
 for(const cross of [false,true])for(const renameFirst of [true,false]){
  const team=cross?h.teamB:h.teamA;
  const target=await h.createTicket({team:h.teamA,status:'QUEUED',assigneeId:null});
  const gate=await h.pool.connect(),before=await readDatabaseDeadlocks(h.pool);
  const id=randomUUID();
  const assign=()=>h.assignment.perform({authContext:{principal_id:h.adminId},command:{
   action:'assign',ticket_id:target.ticketId,expected_version:target.version,client_command_id:id,
   reason_code:'WORKBENCH_ASSIGN',target_principal_id:h.handlerBId,resolver_team_id:team,communication_choice:'RETAIN_CURRENT',sessions:[],
  }});
  try{
   await gate.query('BEGIN');
   await reserveTeamMaintenance(gate,team);
   const rename=()=>gate.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'合成改名' WHERE team_id=$1",[team]);
   const remove=()=>gate.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id=$2',[h.handlerBId,team]);
   assert.equal((await (renameFirst?rename():remove())).rowCount,1);
   await assert.rejects(assign(),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
   assert.equal((await gate.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[id])).rowCount,0);
   assert.equal((await gate.query('SELECT 1 FROM pilot_ticket.ticket WHERE id=$1 AND version=$2 AND assignee_id IS NULL',[target.ticketId,target.version])).rowCount,1);
   if(renameFirst)assert.equal((await remove()).rowCount,1);
   else assert.equal((await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=false WHERE team_id=$1',[team])).rowCount,1);
   await gate.query('COMMIT');
   assert.deepEqual(await assign(),{ok:false,error:{code:'P2_016_TARGET_INVALID',retryable:false},replayed:false});
   assert.equal(await readDatabaseDeadlocks(h.pool),before);
  }finally{await gate.query('ROLLBACK');gate.release();await h.resetAuthority();}
 }
}));

test('split team maintenance commits the first change before conflicting assignment can wait on the second',()=>withS3bDatabase(async h=>{
  for(const cross of [true,false]){
    const target=await h.createTicket({team:h.teamA,status:'QUEUED',assigneeId:null});
    const team=cross?h.teamB:h.teamA,initial=await readDatabaseDeadlocks(h.pool);
    const gate=await h.pool.connect();let pending:ReturnType<typeof h.assignment.perform>|undefined;
    try{
      await gate.query('BEGIN');
      const step=cross
        ?await gate.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（合成改名）' WHERE team_id=$1",[team])
        :await gate.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id=$2',[h.handlerBId,team]);
      assert.equal(step.rowCount,1);
      pending=h.assignment.perform({authContext:{principal_id:h.adminId},command:{
        action:'assign',ticket_id:target.ticketId,expected_version:target.version,client_command_id:randomUUID(),
        reason_code:'WORKBENCH_ASSIGN',target_principal_id:h.handlerBId,resolver_team_id:team,communication_choice:'RETAIN_CURRENT',sessions:[],
      }});
      void pending.catch(()=>{});
      await observeBlockedQuery(gate,/FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u);
      await gate.query('COMMIT');
      const result=await pending;
      if(cross)assert.equal(result.ok,true);
      else assert.deepEqual(result,{ok:false,error:{code:'P2_016_TARGET_INVALID',retryable:false},replayed:false});
      const after=await gate.query('SELECT assignee_id,resolver_team_id,version FROM pilot_ticket.ticket WHERE id=$1',[target.ticketId]);
      assert.deepEqual(after.rows,[{assignee_id:cross?h.handlerBId:null,resolver_team_id:team,version:target.version+(cross?1:0)}]);
      // A successful cross-team assignment must be handed over before removing that member.
      if(!cross)assert.equal((await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=false WHERE team_id=$1',[team])).rowCount,1);
      assert.equal(await readDatabaseDeadlocks(h.pool),initial);
    }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});await h.resetAuthority();}
  }
}));

test('Card 42B S3b: all 16 MVP FOR SHARE / FOR KEY SHARE sites enforce exact lock strength on PG18', async () => {
  await withS3bDatabase(async h => {
    // -------------------------------------------------------------------------
    // Site 33: p2-016-ticket-assignment.mts:transferTicketAssignmentP2016
    // FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r
    // -------------------------------------------------------------------------
    {
      const t1 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      const ok = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerBId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerBId, h.teamB]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'transfer-assignment',
              ticket_id: t1.ticketId,
              client_command_id: randomUUID(),
              expected_version: t1.version,
              reason_code: 'S3B_TRANSFER',
              target_principal_id: h.handlerBId,
              resolver_team_id: h.teamB,
            },
          }),
      );
      assert.equal(ok.ok, true, JSON.stringify(ok));
      const after = (await h.pool.query<{assignee_id: string; resolver_team_id: string}>('SELECT assignee_id::text, resolver_team_id FROM pilot_ticket.ticket WHERE id=$1::uuid', [t1.ticketId])).rows[0];
      assert.deepEqual(after, {assignee_id: h.handlerBId, resolver_team_id: h.teamB});

      // Site 33 S on target p.is_active
      const t2 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerBId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.adminId},
              command: {
                action: 'transfer-assignment',
                ticket_id: t2.ticketId,
                client_command_id: randomUUID(),
                expected_version: t2.version,
                reason_code: 'S3B_TRANSFER_P_OFF',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamB,
              },
            }),
        ),
        'P2_016_TARGET_INVALID',
        403,
      );
      await h.resetAuthority();

      // Site 33 S on destination rt.is_active
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamB]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.adminId},
              command: {
                action: 'transfer-assignment',
                ticket_id: t2.ticketId,
                client_command_id: randomUUID(),
                expected_version: t2.version,
                reason_code: 'S3B_TRANSFER_RT_OFF',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamB,
              },
            }),
        ),
        'P2_016_TARGET_INVALID',
        403,
      );
      await h.resetAuthority();

      // Site 33 K on m still blocks DELETE and preserves m-before-rt lock order (no rt lock held while waiting on m)
      await expectRejected(
        assertMembershipLockedBeforeTeam(
          h.pool,
          {principalId: h.handlerBId, teamId: h.teamB},
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.adminId},
              command: {
                action: 'transfer-assignment',
                ticket_id: t2.ticketId,
                client_command_id: randomUUID(),
                expected_version: t2.version,
                reason_code: 'S3B_TRANSFER_M_DEL',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamB,
              },
            }),
        ),
        'P2_016_TARGET_INVALID',
        403,
      );
      await h.resetAuthority();

      // Site 33 same-team pre-lock via facade (order a): ADMIN transfers assignment within teamA while maintenance
      // renames teamA then revokes B's teamA membership -> blocks on pre-lock before site 33, zero deadlocks, TARGET_INVALID.
      {
        const tSameFacade = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
        const cmdId = randomUUID();
        const deadlocksBefore = await readDatabaseDeadlocks(h.pool);
        const maint = await h.pool.connect();
        let maintOpen = false;
        let pending: ReturnType<typeof h.facade.perform> | undefined;
        try {
          await maint.query('BEGIN');
          maintOpen = true;
          await maint.query("SET LOCAL lock_timeout='1500ms'");
          const renamed = await maint.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（同组维护）' WHERE team_id=$1", [h.teamA]);
          assert.equal(renamed.rowCount, 1);
          pending = h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'transfer-assignment',
              ticket_id: tSameFacade.ticketId,
              client_command_id: cmdId,
              expected_version: tSameFacade.version,
              reason_code: 'S3B_SAME_TEAM_ORDER_A',
              target_principal_id: h.handlerBId,
              resolver_team_id: h.teamA,
            },
          });
          void pending.catch(() => undefined);
          await observeBlockedQuery(maint, /SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u);
          const revoked = await maint.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerBId, h.teamA]);
          assert.equal(revoked.rowCount, 1);
          await maint.query('COMMIT');
          maintOpen = false;
          const outcome = await pending;
          assert.deepEqual(outcome, {ok: false, error: {code: 'P2_016_TARGET_INVALID', retryable: false}, replayed: false});
        } finally {
          if (maintOpen) await maint.query('ROLLBACK').catch(() => undefined);
          maint.release();
          await pending?.catch(() => undefined);
          await h.resetAuthority();
        }
        assert.equal(
          await readDatabaseDeadlocks(h.pool),
          deadlocksBefore,
          'expected zero PostgreSQL deadlocks for facade same-team transfer order (a)',
        );
        const sameRow = (
          await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
            'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
            [tSameFacade.ticketId],
          )
        ).rows[0];
        assert.deepEqual(sameRow, {assignee_id: h.handlerAId, resolver_team_id: h.teamA, version: tSameFacade.version});
        const receipts = await h.pool.query<{state: string; error_code: string | null; retryable: boolean | null}>(
          'SELECT state, error_code, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [cmdId],
        );
        assert.equal(receipts.rows.some(r => r.state === 'COMMITTED'), false);
        assert.deepEqual(receipts.rows, [{state: 'FAILED', error_code: 'P2_016_TARGET_INVALID', retryable: false}]);
      }

      // Site 33 pending team reactivation via facade: team is inactive with an uncommitted reactivation, target is an
      // eligible handler -> unconditional same-team pre-lock waits on the team row, then commits version +1 after
      // reactivation and replays the same COMMITTED success for the same UUID.
      {
        const tReactTeam = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true, textPrefix: 'S3b 工单（合成）'});
        const cmdId = randomUUID();
        const gate = await h.pool.connect();
        let gateOpen = false;
        let pending: Promise<{value: Awaited<ReturnType<typeof h.facade.perform>>; sql: string[]}> | undefined;
        try {
          const deactivated = await h.pool.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          assert.equal(deactivated.rowCount, 1);

          await gate.query('BEGIN');
          gateOpen = true;
          const reactivated = await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=TRUE WHERE team_id=$1', [h.teamA]);
          assert.equal(reactivated.rowCount, 1);

          const command = {
            action: 'transfer-assignment' as const,
            ticket_id: tReactTeam.ticketId,
            client_command_id: cmdId,
            expected_version: tReactTeam.version,
            reason_code: 'S3B_FACADE_TEAM_REACTIVATE',
            target_principal_id: h.handlerBId,
            resolver_team_id: h.teamA,
          };
          let armedTransactions = 0;
          pending = observePoolSql(
            h.pool,
            () => h.facade.perform({authContext: {principal_id: h.adminId}, command}),
            async (sql, rawQuery) => {
              if (/^\s*BEGIN\b/iu.test(sql)) {
                await rawQuery("SET LOCAL lock_timeout='1500ms'");
                await rawQuery("SET LOCAL statement_timeout='5000ms'");
                armedTransactions += 1;
              }
            },
          );
          void pending.catch(() => undefined);
          await observeBlockedWhilePending(gate, /SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u, pending);

          await gate.query('COMMIT');
          gateOpen = false;

          const observed = await pending;
          assert.ok(armedTransactions > 0, 'expected facade team-reactivation command to BEGIN a transaction and arm timeouts');
          const outcome = observed.value;
          assert.equal(outcome.ok, true, JSON.stringify(outcome));
          assert.equal(outcome.replayed, false);
          assert.equal(outcome.ticket_version, tReactTeam.version + 1);

          const row = (
            await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
              'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
              [tReactTeam.ticketId],
            )
          ).rows[0];
          assert.deepEqual(row, {assignee_id: h.handlerBId, resolver_team_id: h.teamA, version: tReactTeam.version + 1});
          const receipts = await h.pool.query<{state: string; error_code: string | null}>(
            'SELECT state, error_code FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
            [cmdId],
          );
          assert.deepEqual(receipts.rows, [{state: 'COMMITTED', error_code: null}]);

          const replay = await h.facade.perform({authContext: {principal_id: h.adminId}, command});
          assert.equal(replay.ok, true, JSON.stringify(replay));
          assert.equal(replay.replayed, true);
          assert.equal(replay.ticket_version, tReactTeam.version + 1);
          assert.equal(replay.ticket_event_id, outcome.ticket_event_id);
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
          gate.release();
          await pending?.catch(() => undefined);
          await h.resetAuthority();
        }
      }

      // Site 33 same-team pending principal deactivation (rolled back) via facade: target principal is active with an
      // uncommitted deactivation -> waits at site 33 on FOR SHARE OF p, then commits version +1 and replays success.
      {
        const tDeactPrincipal = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true, textPrefix: 'S3b 工单（合成）'});
        const cmdId = randomUUID();
        const gate = await h.pool.connect();
        let gateOpen = false;
        let pending: Promise<{value: Awaited<ReturnType<typeof h.facade.perform>>; sql: string[]}> | undefined;
        try {
          await gate.query('BEGIN');
          gateOpen = true;
          const deactivated = await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerBId]);
          assert.equal(deactivated.rowCount, 1);

          const command = {
            action: 'transfer-assignment' as const,
            ticket_id: tDeactPrincipal.ticketId,
            client_command_id: cmdId,
            expected_version: tDeactPrincipal.version,
            reason_code: 'S3B_FACADE_PRINCIPAL_WAIT',
            target_principal_id: h.handlerBId,
            resolver_team_id: h.teamA,
          };
          let armedTransactions = 0;
          pending = observePoolSql(
            h.pool,
            () => h.facade.perform({authContext: {principal_id: h.adminId}, command}),
            async (sql, rawQuery) => {
              if (/^\s*BEGIN\b/iu.test(sql)) {
                await rawQuery("SET LOCAL lock_timeout='1500ms'");
                await rawQuery("SET LOCAL statement_timeout='5000ms'");
                armedTransactions += 1;
              }
            },
          );
          void pending.catch(() => undefined);
          await observeBlockedWhilePending(gate, /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u, pending);

          await gate.query('ROLLBACK');
          gateOpen = false;

          const observed = await pending;
          assert.ok(armedTransactions > 0, 'expected facade principal-deactivation command to BEGIN a transaction and arm timeouts');
          const outcome = observed.value;
          assert.equal(outcome.ok, true, JSON.stringify(outcome));
          assert.equal(outcome.replayed, false);
          assert.equal(outcome.ticket_version, tDeactPrincipal.version + 1);

          const replay = await h.facade.perform({authContext: {principal_id: h.adminId}, command});
          assert.equal(replay.ok, true, JSON.stringify(replay));
          assert.equal(replay.replayed, true);
          assert.equal(replay.ticket_version, tDeactPrincipal.version + 1);
          assert.equal(replay.ticket_event_id, outcome.ticket_event_id);
        } finally {
          if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
          gate.release();
          await pending?.catch(() => undefined);
          await h.resetAuthority();
        }
      }
    }

    // -------------------------------------------------------------------------
    // Sites 34 & 35: p2-016-ticket-command-facade.mts:perform
    // Site 34: FOR SHARE OF p FOR KEY SHARE OF r
    // Site 35: non-reopen FOR KEY SHARE OF m FOR SHARE OF rt; reopen FOR KEY SHARE OF m,rt
    // -------------------------------------------------------------------------
    {
      const tWait = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      const waitOk = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
        },
        /FOR KEY SHARE OF m FOR SHARE OF rt/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'request-information',
              ticket_id: tWait.ticketId,
              client_command_id: randomUUID(),
              expected_version: tWait.version,
              reason_code: 'WAITING_REPORTER',
              note: 'S3b 合成等待补充说明',
              external_visible: false,
            },
          }),
      );
      assert.equal(waitOk.ok, true);

      // Site 34 S on actor p.is_active
      const tWait2 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'request-information',
                ticket_id: tWait2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tWait2.version,
                reason_code: 'WAITING_REPORTER',
                note: 'S3b 停用主体阻断',
                external_visible: false,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 35 (non-reopen) S on rt.is_active
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          },
          /FOR KEY SHARE OF m FOR SHARE OF rt/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'request-information',
                ticket_id: tWait2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tWait2.version,
                reason_code: 'WAITING_REPORTER',
                note: 'S3b 停用处理组阻断',
                external_visible: false,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 35 (active-team branch): m locked before rt (no rt lock held while waiting on m DELETE)
      await expectRejected(
        assertMembershipLockedBeforeTeam(
          h.pool,
          {principalId: h.handlerAId, teamId: h.teamA},
          /FOR KEY SHARE OF m FOR SHARE OF rt/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'request-information',
                ticket_id: tWait2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tWait2.version,
                reason_code: 'WAITING_REPORTER',
                note: 'S3b 锁顺序验证（m 先于 rt）',
                external_visible: false,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Reopen fixtures complete through the formal staff completion service, which also writes
      // staff_completion_notification_commitment; completedTicketRound() needs it to take the round-reopen branch.
      const completeThroughService = async () => {
        const started = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
        assert.ok(started.cycleId);
        const completed = await h.completion.perform({
          authContext: {principal_id: h.handlerAId},
          command: {
            action: 'complete',
            ticket_id: started.ticketId,
            client_command_id: randomUUID(),
            expected_version: started.version,
            reason_code: 'STAFF_COMPLETED',
            handling_cycle_id: started.cycleId,
            internal_process: 'S3b 重开前内部处理记录（合成）',
            external_summary: 'S3b 重开前对外摘要（合成）。',
            external_summary_confirmed: true,
          },
        });
        assert.equal(completed.ok, true, JSON.stringify(completed));
        assert.ok('ticket_version' in completed);
        return {ticketId: started.ticketId, version: completed.ticket_version};
      };
      const assertReopenedNewRound = async (ticketId: string) => {
        const row = (
          await h.pool.query<{status: string; assignee_id: string | null; cycle_no: number; reopened: boolean}>(
            `SELECT t.status, t.assignee_id::text, c.cycle_no,
                    EXISTS(SELECT 1 FROM pilot_ticket.ticket_cycle_reopen r WHERE r.ticket_id=t.id AND r.new_cycle_id=c.id) AS reopened
               FROM pilot_ticket.ticket t JOIN pilot_ticket.ticket_handling_cycle c ON c.id=t.current_handling_cycle_id
              WHERE t.id=$1::uuid`,
            [ticketId],
          )
        ).rows[0];
        assert.deepEqual(row, {status: 'REOPENED', assignee_id: null, cycle_no: 2, reopened: true});
      };

      // Site 35 (reopen branch): FOR KEY SHARE OF m,rt — non-key rt update (including display_name / is_active=false) does NOT block
      const tReopen = await completeThroughService();
      const reopenOk = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
          await gate.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（并发）', is_active=FALSE WHERE team_id=$1", [h.teamA]);
        },
        /FOR KEY SHARE OF m,rt/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'reopen',
              ticket_id: tReopen.ticketId,
              client_command_id: randomUUID(),
              expected_version: tReopen.version,
              reason_code: 'STILL_UNRESOLVED',
              note: 'S3b 重开不锁组非键更新',
            },
          }),
      );
      assert.equal(reopenOk.ok, true);
      await assertReopenedNewRound(tReopen.ticketId);

      // Reopen still succeeds when rt.is_active is already FALSE (no active-team requirement added)
      const tReopenInactive = await completeThroughService();
      await h.pool.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
      const reopenInactiveOk = await h.facade.perform({
        authContext: {principal_id: h.handlerAId},
        command: {
          action: 'reopen',
          ticket_id: tReopenInactive.ticketId,
          client_command_id: randomUUID(),
          expected_version: tReopenInactive.version,
          reason_code: 'STILL_UNRESOLVED',
          note: 'S3b 停用组仍允许重开',
        },
      });
      assert.equal(reopenInactiveOk.ok, true);
      await assertReopenedNewRound(tReopenInactive.ticketId);
      await h.resetAuthority();

      // Site 35 (reopen branch): DELETE on m STILL blocks
      const tReopenDel = await completeThroughService();
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
          },
          /FOR KEY SHARE OF m,rt/u,
          () =>
            h.facade.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'reopen',
                ticket_id: tReopenDel.ticketId,
                client_command_id: randomUUID(),
                expected_version: tReopenDel.version,
                reason_code: 'STILL_UNRESOLVED',
                note: 'S3b 重开仍阻断删除成员关系',
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();
    }

    // -------------------------------------------------------------------------
    // Sites 38 & 39: service-closure-records.mts:effectiveClosureAssignee
    // Site 38: FOR SHARE OF p FOR KEY SHARE OF r
    // Site 39: FOR KEY SHARE OF m FOR SHARE OF rt
    // -------------------------------------------------------------------------
    {
      const tRestore1 = await h.createTicket({
        team: h.teamB,
        status: 'DISMISSED',
        beforeClosure: {status: 'IN_PROGRESS', assigneeId: h.handlerBId, teamId: h.teamB},
      });
      const restored = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerBId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerBId, h.teamB]);
        },
        /FOR KEY SHARE OF m FOR SHARE OF rt/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'restore',
              ticket_id: tRestore1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tRestore1.version,
              reason_code: 'RESTORE_CLOSED',
            },
          }),
      );
      assert.equal(restored.ok, true);
      const row1 = (await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tRestore1.ticketId])).rows[0];
      assert.deepEqual(row1, {status: 'IN_PROGRESS', assignee_id: h.handlerBId});

      // Site 38 S on former assignee p.is_active -> falls back to QUEUED / null
      const tRestore2 = await h.createTicket({
        team: h.teamB,
        status: 'DISMISSED',
        beforeClosure: {status: 'IN_PROGRESS', assigneeId: h.handlerBId, teamId: h.teamB},
      });
      const restoredNoPrincipal = await assertBlocksAndObservesCommit(
        h.pool,
        async gate => {
          await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerBId]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF r/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'restore',
              ticket_id: tRestore2.ticketId,
              client_command_id: randomUUID(),
              expected_version: tRestore2.version,
              reason_code: 'RESTORE_CLOSED',
            },
          }),
      );
      assert.equal(restoredNoPrincipal.ok, true);
      const row2 = (await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tRestore2.ticketId])).rows[0];
      assert.deepEqual(row2, {status: 'QUEUED', assignee_id: null});
      await h.resetAuthority();

      // Site 39 S on former team rt.is_active -> falls back to QUEUED / null.
      // Current team teamA differs from former team teamB, so site 35 locks teamA and the only wait on teamB is site 39.
      const tRestore3 = await h.createTicket({
        team: h.teamA,
        status: 'DISMISSED',
        beforeClosure: {status: 'IN_PROGRESS', assigneeId: h.handlerBId, teamId: h.teamB},
      });
      const restoredNoTeam = await assertBlocksAndObservesCommit(
        h.pool,
        async gate => {
          await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamB]);
        },
        /FOR KEY SHARE OF m FOR SHARE OF rt/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'restore',
              ticket_id: tRestore3.ticketId,
              client_command_id: randomUUID(),
              expected_version: tRestore3.version,
              reason_code: 'RESTORE_CLOSED',
            },
          }),
      );
      assert.equal(restoredNoTeam.ok, true);
      const row3 = (await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tRestore3.ticketId])).rows[0];
      assert.deepEqual(row3, {status: 'QUEUED', assignee_id: null});
      await h.resetAuthority();

      // Site 39: m locked before rt (no rt lock held while waiting on m DELETE).
      // Ticket is currently on teamA so Site 35 locks teamA, leaving Site 39's beforeClosure teamB untouched beforehand.
      const tRestore4 = await h.createTicket({
        team: h.teamA,
        status: 'DISMISSED',
        beforeClosure: {status: 'IN_PROGRESS', assigneeId: h.handlerBId, teamId: h.teamB},
      });
      const restoredOrder = await assertMembershipLockedBeforeTeam(
        h.pool,
        {principalId: h.handlerBId, teamId: h.teamB},
        /FOR KEY SHARE OF m FOR SHARE OF rt/u,
        () =>
          h.facade.perform({
            authContext: {principal_id: h.adminId},
            command: {
              action: 'restore',
              ticket_id: tRestore4.ticketId,
              client_command_id: randomUUID(),
              expected_version: tRestore4.version,
              reason_code: 'RESTORE_CLOSED',
            },
          }),
      );
      assert.equal(restoredOrder.ok, true);
      const row4 = (await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tRestore4.ticketId])).rows[0];
      assert.deepEqual(row4, {status: 'QUEUED', assignee_id: null});
      await h.resetAuthority();
    }

    // -------------------------------------------------------------------------
    // Site 48: workbench-intake-closure.mts:perform
    // FOR SHARE OF p FOR KEY SHARE OF r
    // -------------------------------------------------------------------------
    {
      const intake1 = await h.createIntake();
      const closed = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.adminId]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF r/u,
        () =>
          h.intakeClosure.perform({
            authContext: {principal_id: h.adminId},
            intakeId: intake1.intakeId,
            body: {
              client_command_id: randomUUID(),
              expected_version: intake1.version,
              reason_code: 'FALSE_REPORT_OR_TEST',
            },
          }),
      );
      assert.equal(closed.ok, true);

      // Site 48 S on actor p.is_active
      const intake2 = await h.createIntake();
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.adminId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r/u,
          () =>
            h.intakeClosure.perform({
              authContext: {principal_id: h.adminId},
              intakeId: intake2.intakeId,
              body: {
                client_command_id: randomUUID(),
                expected_version: intake2.version,
                reason_code: 'FALSE_REPORT_OR_TEST',
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      const stillOpen = (await h.pool.query<{status: string}>('SELECT status FROM intake.service_intake WHERE id=$1::uuid', [intake2.intakeId])).rows[0];
      assert.equal(stillOpen?.status, 'RECEIVED');
      await h.resetAuthority();
    }

    // -------------------------------------------------------------------------
    // Sites 49 & 50: workbench-manual-reports.mts
    // Site 49: currentAuthentication FOR SHARE (comment only, kept S)
    // Site 50: authorizeSelfHandling FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt
    // -------------------------------------------------------------------------
    {
      const auth1 = await h.createAuthSession(h.handlerAId);
      const cmdId1 = randomUUID();
      const created = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt/u,
        () =>
          postManualReport(h.manualReports, '/api/workbench/reports/take-and-start', auth1.authContext, {
            schema_version: 1,
            client_command_id: cmdId1,
            source: 'PHONE',
            description: 'S3b 代录自接：门诊打印机无法打印处方（合成）',
            location: {text: '门诊一楼（合成）', unknown: false},
            reporter: {verification: 'UNVERIFIED', name: '报修人（合成）', contact: '内线4201', department: null},
            resolver_team_id: h.teamA,
          }),
      );
      assert.equal(created.status, 202);

      // Site 50 S on p.is_active (principal-only deactivation, team remains active)
      const cmdId2p = randomUUID();
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt/u,
          () =>
            postManualReport(h.manualReports, '/api/workbench/reports/take-and-start', auth1.authContext, {
              schema_version: 1,
              client_command_id: cmdId2p,
              source: 'PHONE',
              description: 'S3b 停用主体阻断代录自接（合成）',
              location: {text: '门诊一楼（合成）', unknown: false},
              reporter: {verification: 'UNVERIFIED', name: '报修人（合成）', contact: '内线4202', department: null},
              resolver_team_id: h.teamA,
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      assert.equal(
        (await h.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [cmdId2p])).rowCount,
        0,
      );
      await h.resetAuthority();

      // Site 50 S on rt.is_active
      const cmdId2 = randomUUID();
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt/u,
          () =>
            postManualReport(h.manualReports, '/api/workbench/reports/take-and-start', auth1.authContext, {
              schema_version: 1,
              client_command_id: cmdId2,
              source: 'PHONE',
              description: 'S3b 停用组阻断代录自接（合成）',
              location: {text: '门诊一楼（合成）', unknown: false},
              reporter: {verification: 'UNVERIFIED', name: '报修人（合成）', contact: '内线4202', department: null},
              resolver_team_id: h.teamA,
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 50: m locked before rt (no rt lock held while waiting on m DELETE)
      const cmdId2m = randomUUID();
      await expectRejected(
        assertMembershipLockedBeforeTeam(
          h.pool,
          {principalId: h.handlerAId, teamId: h.teamA},
          /FOR SHARE OF p FOR KEY SHARE OF r,m FOR SHARE OF rt/u,
          () =>
            postManualReport(h.manualReports, '/api/workbench/reports/take-and-start', auth1.authContext, {
              schema_version: 1,
              client_command_id: cmdId2m,
              source: 'PHONE',
              description: 'S3b 锁顺序验证代录自接（合成）',
              location: {text: '门诊一楼（合成）', unknown: false},
              reporter: {verification: 'UNVERIFIED', name: '报修人（合成）', contact: '内线4204', department: null},
              resolver_team_id: h.teamA,
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      assert.equal(
        (await h.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [cmdId2m])).rowCount,
        0,
      );
      await h.resetAuthority();

      // Site 49 S on workbench_auth_session (session revocation blocks and rejects)
      const auth2 = await h.createAuthSession(h.handlerAId);
      const cmdId3 = randomUUID();
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query(
              "UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED', revoked_epoch_ms=platform.physical_epoch_ms(), revoked_at=platform.local_from_epoch_ms(platform.physical_epoch_ms()) WHERE session_id=$1::uuid",
              [auth2.sessionId],
            );
          },
          /FROM pilot_ticket\.workbench_auth_session[\s\S]*FOR SHARE/u,
          () =>
            postManualReport(h.manualReports, '/api/workbench/reports', auth2.authContext, {
              schema_version: 1,
              client_command_id: cmdId3,
              source: 'PHONE',
              description: 'S3b 会话撤销阻断代录（合成）',
              location: {text: '门诊一楼（合成）', unknown: false},
              reporter: {verification: 'UNVERIFIED', name: '报修人（合成）', contact: '内线4203', department: null},
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      assert.equal(
        (await h.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [cmdId3])).rowCount,
        0,
      );
    }

    // -------------------------------------------------------------------------
    // Sites 73 & 74: workbench-ticket-assignment.mts:perform
    // Site 73: FOR SHARE OF p FOR KEY SHARE OF r
    // Site 74: FOR KEY SHARE OF m,rt (proves membership and team existence only; same-team pre-lock is taken in transferTicketAssignmentP2016)
    // -------------------------------------------------------------------------
    {
      const tAssign1 = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      const assigned = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
          // Whole-clause downgrade on site 74: non-key update (including is_active=false) on SOURCE team rt does NOT block assignment to active target teamB
          await gate.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（源组并发）', is_active=FALSE WHERE team_id=$1", [h.teamA]);
        },
        /FOR KEY SHARE OF m,rt/u,
        () =>
          h.assignment.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'assign',
              ticket_id: tAssign1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tAssign1.version,
              reason_code: 'WORKBENCH_ASSIGN',
              target_principal_id: h.handlerBId,
              resolver_team_id: h.teamB,
              communication_choice: 'RETAIN_CURRENT',
              sessions: [],
            },
          }),
      );
      assert.equal(assigned.ok, true);
      const assignedRow = (await h.pool.query<{assignee_id: string; resolver_team_id: string}>('SELECT assignee_id::text, resolver_team_id FROM pilot_ticket.ticket WHERE id=$1::uuid', [tAssign1.ticketId])).rows[0];
      assert.deepEqual(assignedRow, {assignee_id: h.handlerBId, resolver_team_id: h.teamB});

      // Site 73 S on caller p.is_active
      const tAssign2 = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r/u,
          () =>
            h.assignment.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'assign',
                ticket_id: tAssign2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tAssign2.version,
                reason_code: 'WORKBENCH_ASSIGN',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamB,
                communication_choice: 'RETAIN_CURRENT',
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 74 K on m,rt still blocks DELETE of caller's source-team membership
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
          },
          /FOR KEY SHARE OF m,rt/u,
          () =>
            h.assignment.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'assign',
                ticket_id: tAssign2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tAssign2.version,
                reason_code: 'WORKBENCH_ASSIGN',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamB,
                communication_choice: 'RETAIN_CURRENT',
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();
    }

    // Unified same-team pre-lock via workbench assignment — Order (a): rename teamA -> revoke target's teamA membership.
    // Covers member HANDLER, non-member DISPATCHER (#258), and member DISPATCHER self-assignment (PR #257 round 5):
    // all wait on the workbench pre-lock BEFORE site 74 or site 33 locks any membership row.
    for (const variant of [
      {label: 'member HANDLER', actorId: h.handlerAId, targetId: h.handlerBId, removeActorTeamA: false},
      {label: 'non-member DISPATCHER', actorId: h.dispatcherId, targetId: h.handlerBId, removeActorTeamA: true},
      {label: 'member DISPATCHER self-assignment', actorId: h.dispatcherId, targetId: h.dispatcherId, removeActorTeamA: false},
    ] as const) {
      const tSame = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      const cmdId = randomUUID();
      const deadlocksBefore = await readDatabaseDeadlocks(h.pool);
      const maint = await h.pool.connect();
      let maintOpen = false;
      let pending: ReturnType<typeof h.assignment.perform> | undefined;
      try {
        if (variant.removeActorTeamA) {
          const removed = await h.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [
            variant.actorId,
            h.teamA,
          ]);
          assert.equal(removed.rowCount, 1);
        }
        await maint.query('BEGIN');
        maintOpen = true;
        await maint.query("SET LOCAL lock_timeout='1500ms'");
        const renamed = await maint.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（同组维护）' WHERE team_id=$1", [h.teamA]);
        assert.equal(renamed.rowCount, 1);
        pending = h.assignment.perform({
          authContext: {principal_id: variant.actorId},
          command: {
            action: 'assign',
            ticket_id: tSame.ticketId,
            client_command_id: cmdId,
            expected_version: tSame.version,
            reason_code: 'WORKBENCH_ASSIGN',
            target_principal_id: variant.targetId,
            resolver_team_id: h.teamA,
            communication_choice: 'RETAIN_CURRENT',
            sessions: [],
          },
        });
        void pending.catch(() => undefined);
        // Must block specifically on the same-team pre-lock before site 74 and site 33.
        await observeBlockedQuery(maint, /SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u);
        // Must not wait on the assignment (lock_timeout would raise 55P03 if site 74 or site 33 already held the target's member row).
        const revoked = await maint.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [variant.targetId, h.teamA]);
        assert.equal(revoked.rowCount, 1);
        await maint.query('COMMIT');
        maintOpen = false;
        const outcome = await pending;
        assert.deepEqual(outcome, {ok: false, error: {code: 'P2_016_TARGET_INVALID', retryable: false}, replayed: false});
      } finally {
        if (maintOpen) await maint.query('ROLLBACK').catch(() => undefined);
        maint.release();
        await pending?.catch(() => undefined);
        await h.resetAuthority();
      }
      assert.equal(
        await readDatabaseDeadlocks(h.pool),
        deadlocksBefore,
        `expected zero PostgreSQL deadlocks for same-team assignment order (a) (${variant.label})`,
      );
      const sameRow = (
        await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
          'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
          [tSame.ticketId],
        )
      ).rows[0];
      assert.deepEqual(sameRow, {assignee_id: null, resolver_team_id: h.teamA, version: tSame.version});
      const receipts = await h.pool.query<{state: string; error_code: string | null; retryable: boolean | null}>(
        'SELECT state, error_code, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
        [cmdId],
      );
      assert.equal(receipts.rows.some(r => r.state === 'COMMITTED'), false, `expected no COMMITTED receipt (${variant.label})`);
      assert.deepEqual(receipts.rows, [{state: 'FAILED', error_code: 'P2_016_TARGET_INVALID', retryable: false}]);
      const ack = await h.assignment.acknowledgement({
        authContext: {principal_id: variant.actorId},
        ticketId: tSame.ticketId,
        commandId: cmdId,
      });
      assert.deepEqual(ack, {state: 'FAILED', error: {code: 'P2_016_TARGET_INVALID', retryable: false}});
    }

    // Stale-version same-team workbench assignment (PR #257 round 7 P2-a):
    // Non-member DISPATCHER with a stale expected_version must NOT take the same-team pre-lock or wait on a concurrent
    // uncommitted team rename (nor hold the realtime stream mutex while waiting); it returns P2_016_VERSION_CONFLICT promptly.
    {
      const tStale = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      assert.ok(tStale.version >= 2, `expected QUEUED ticket version >= 2, got ${tStale.version}`);
      const staleVersion = tStale.version - 1;
      const cmdId = randomUUID();
      const maint = await h.pool.connect();
      const mutexProbe = await h.pool.connect();
      let maintOpen = false;
      let probeOpen = false;
      try {
        const removed = await h.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [
          h.dispatcherId,
          h.teamA,
        ]);
        assert.equal(removed.rowCount, 1);

        await maint.query('BEGIN');
        maintOpen = true;
        const renamed = await maint.query("UPDATE pilot_ticket.resolver_team SET display_name=display_name||'（过期版本改名）' WHERE team_id=$1", [h.teamA]);
        assert.equal(renamed.rowCount, 1);

        let armedTransactions = 0;
        const observed = await observePoolSql(
          h.pool,
          () =>
            h.assignment.perform({
              authContext: {principal_id: h.dispatcherId},
              command: {
                action: 'assign',
                ticket_id: tStale.ticketId,
                client_command_id: cmdId,
                expected_version: staleVersion,
                reason_code: 'WORKBENCH_ASSIGN',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamA,
                communication_choice: 'RETAIN_CURRENT',
                sessions: [],
              },
            }),
          async (sql, rawQuery) => {
            if (/^\s*BEGIN\b/iu.test(sql)) {
              await rawQuery("SET LOCAL lock_timeout='1500ms'");
              await rawQuery("SET LOCAL statement_timeout='5000ms'");
              armedTransactions += 1;
            }
          },
        );
        assert.ok(armedTransactions > 0, 'expected stale-version command to BEGIN a transaction and arm lock_timeout');
        assert.equal(
          observed.sql.some(sql => /SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u.test(sql)),
          false,
          'stale-version same-team assignment must not run or wait on the resolver_team FOR SHARE pre-lock',
        );
        assert.deepEqual(observed.value, {ok: false, error: {code: 'P2_016_VERSION_CONFLICT', retryable: false}, replayed: false});

        // While the maintenance rename is STILL uncommitted, the command has already completed and released the realtime stream mutex.
        await mutexProbe.query('BEGIN');
        probeOpen = true;
        const streamLock = (
          await mutexProbe.query<{acquired: boolean}>(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('P2_003_REALTIME_STREAM:CONVERSATION_WORKBENCH',0)) AS acquired",
          )
        ).rows[0];
        assert.equal(streamLock?.acquired, true, 'realtime stream mutex must be free while uncommitted team rename is still open');
        await mutexProbe.query('ROLLBACK');
        probeOpen = false;

        await maint.query('COMMIT');
        maintOpen = false;

        const staleRow = (
          await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
            'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
            [tStale.ticketId],
          )
        ).rows[0];
        assert.deepEqual(staleRow, {assignee_id: null, resolver_team_id: h.teamA, version: tStale.version});
        const receipts = await h.pool.query<{state: string; error_code: string | null; retryable: boolean | null}>(
          'SELECT state, error_code, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [cmdId],
        );
        assert.deepEqual(receipts.rows, [{state: 'FAILED', error_code: 'P2_016_VERSION_CONFLICT', retryable: false}]);
        const ack = await h.assignment.acknowledgement({
          authContext: {principal_id: h.dispatcherId},
          ticketId: tStale.ticketId,
          commandId: cmdId,
        });
        assert.deepEqual(ack, {state: 'FAILED', error: {code: 'P2_016_VERSION_CONFLICT', retryable: false}});
      } finally {
        if (probeOpen) await mutexProbe.query('ROLLBACK').catch(() => undefined);
        mutexProbe.release();
        if (maintOpen) await maint.query('ROLLBACK').catch(() => undefined);
        maint.release();
        await h.resetAuthority();
      }
    }

    // Workbench pending team reactivation: team is inactive with an uncommitted reactivation, target is an eligible
    // handler -> matching-version same-team pre-lock waits on the team row, then commits version +1 and replays the
    // same COMMITTED success for the same UUID.
    {
      const tWbReactTeam = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true, textPrefix: 'S3b 工单（合成）'});
      const cmdId = randomUUID();
      const gate = await h.pool.connect();
      const probe = await h.pool.connect();
      let gateOpen = false;
      let probeOpen = false;
      let pending: Promise<{value: Awaited<ReturnType<typeof h.assignment.perform>>; sql: string[]}> | undefined;
      try {
        const deactivated = await h.pool.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
        assert.equal(deactivated.rowCount, 1);

        await gate.query('BEGIN');
        gateOpen = true;
        const reactivated = await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=TRUE WHERE team_id=$1', [h.teamA]);
        assert.equal(reactivated.rowCount, 1);

        const command = {
          action: 'transfer-assignment' as const,
          ticket_id: tWbReactTeam.ticketId,
          client_command_id: cmdId,
          expected_version: tWbReactTeam.version,
          reason_code: 'WORKBENCH_TEAM_REACTIVATE',
          target_principal_id: h.handlerBId,
          resolver_team_id: h.teamA,
          communication_choice: 'RETAIN_CURRENT' as const,
          sessions: [],
        };
        let armedTransactions = 0;
        pending = observePoolSql(
          h.pool,
          () => h.assignment.perform({authContext: {principal_id: h.dispatcherId}, command}),
          async (sql, rawQuery) => {
            if (/^\s*BEGIN\b/iu.test(sql)) {
              await rawQuery("SET LOCAL lock_timeout='1500ms'");
              await rawQuery("SET LOCAL statement_timeout='5000ms'");
              armedTransactions += 1;
            }
          },
        );
        void pending.catch(() => undefined);
        await observeBlockedWhilePending(gate, /SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u, pending);

        // Prove the workbench pre-lock (before site 74) is the statement waiting, not the shared pre-lock after site 74:
        // while the reactivation gate is still open, the caller's membership row must remain unlocked.
        await probe.query('BEGIN');
        probeOpen = true;
        const callerMembership = await probe.query<{principal_id: string}>(
          'SELECT principal_id::text FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2 FOR UPDATE NOWAIT',
          [h.dispatcherId, h.teamA],
        );
        assert.equal(callerMembership.rowCount, 1);
        await probe.query('ROLLBACK');
        probeOpen = false;

        await gate.query('COMMIT');
        gateOpen = false;

        const observed = await pending;
        assert.ok(armedTransactions > 0, 'expected workbench team-reactivation command to BEGIN a transaction and arm timeouts');
        const outcome = observed.value;
        assert.equal(outcome.ok, true, JSON.stringify(outcome));
        assert.equal(outcome.replayed, false);
        assert.equal(outcome.ticket_version, tWbReactTeam.version + 1);

        const row = (
          await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
            'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
            [tWbReactTeam.ticketId],
          )
        ).rows[0];
        assert.deepEqual(row, {assignee_id: h.handlerBId, resolver_team_id: h.teamA, version: tWbReactTeam.version + 1});
        const receipts = await h.pool.query<{state: string; error_code: string | null}>(
          'SELECT state, error_code FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [cmdId],
        );
        assert.deepEqual(receipts.rows, [{state: 'COMMITTED', error_code: null}]);
        const ack = await h.assignment.acknowledgement({
          authContext: {principal_id: h.dispatcherId},
          ticketId: tWbReactTeam.ticketId,
          commandId: cmdId,
        });
        assert.deepEqual(ack, {
          state: 'COMMITTED',
          ticket_id: tWbReactTeam.ticketId,
          ticket_version: tWbReactTeam.version + 1,
          ticket_event_id: outcome.ticket_event_id,
        });

        const replay = await h.assignment.perform({authContext: {principal_id: h.dispatcherId}, command});
        assert.equal(replay.ok, true, JSON.stringify(replay));
        assert.equal(replay.replayed, true);
        assert.equal(replay.ticket_version, tWbReactTeam.version + 1);
        assert.equal(replay.ticket_event_id, outcome.ticket_event_id);
      } finally {
        if (probeOpen) await probe.query('ROLLBACK').catch(() => undefined);
        probe.release();
        if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
        gate.release();
        await pending?.catch(() => undefined);
        await h.resetAuthority();
      }
    }

    // Workbench same-team pending principal deactivation (rolled back): target principal is active with an
    // uncommitted deactivation -> waits at site 33 on FOR SHARE OF p, then commits version +1 and replays success.
    {
      const tWbDeactPrincipal = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true, textPrefix: 'S3b 工单（合成）'});
      const cmdId = randomUUID();
      const gate = await h.pool.connect();
      let gateOpen = false;
      let pending: Promise<{value: Awaited<ReturnType<typeof h.assignment.perform>>; sql: string[]}> | undefined;
      try {
        await gate.query('BEGIN');
        gateOpen = true;
        const deactivated = await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerBId]);
        assert.equal(deactivated.rowCount, 1);

        const command = {
          action: 'transfer-assignment' as const,
          ticket_id: tWbDeactPrincipal.ticketId,
          client_command_id: cmdId,
          expected_version: tWbDeactPrincipal.version,
          reason_code: 'WORKBENCH_PRINCIPAL_WAIT',
          target_principal_id: h.handlerBId,
          resolver_team_id: h.teamA,
          communication_choice: 'RETAIN_CURRENT' as const,
          sessions: [],
        };
        let armedTransactions = 0;
        pending = observePoolSql(
          h.pool,
          () => h.assignment.perform({authContext: {principal_id: h.dispatcherId}, command}),
          async (sql, rawQuery) => {
            if (/^\s*BEGIN\b/iu.test(sql)) {
              await rawQuery("SET LOCAL lock_timeout='1500ms'");
              await rawQuery("SET LOCAL statement_timeout='5000ms'");
              armedTransactions += 1;
            }
          },
        );
        void pending.catch(() => undefined);
        await observeBlockedWhilePending(gate, /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u, pending);

        await gate.query('ROLLBACK');
        gateOpen = false;

        const observed = await pending;
        assert.ok(armedTransactions > 0, 'expected workbench principal-deactivation command to BEGIN a transaction and arm timeouts');
        const outcome = observed.value;
        assert.equal(outcome.ok, true, JSON.stringify(outcome));
        assert.equal(outcome.replayed, false);
        assert.equal(outcome.ticket_version, tWbDeactPrincipal.version + 1);

        const replay = await h.assignment.perform({authContext: {principal_id: h.dispatcherId}, command});
        assert.equal(replay.ok, true, JSON.stringify(replay));
        assert.equal(replay.replayed, true);
        assert.equal(replay.ticket_version, tWbDeactPrincipal.version + 1);
        assert.equal(replay.ticket_event_id, outcome.ticket_event_id);
      } finally {
        if (gateOpen) await gate.query('ROLLBACK').catch(() => undefined);
        gate.release();
        await pending?.catch(() => undefined);
        await h.resetAuthority();
      }
    }

    // Unified same-team pre-lock via workbench assignment — Order (b): revoke B's teamA membership -> deactivate teamA in one tx.
    // Accepted deadlock contract (ADR-0062): when the assignment gets 40P01, it rolls back the whole command ->
    // WorkbenchError(WORKBENCH_STORAGE_FAILED, 503) (mapped at HTTP to 503 retryable:true), no receipt, ticket unchanged,
    // deadlocks +1, and the same UUID executes freshly.
    {
      const tOrderB = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      const cmdId = randomUUID();
      const deadlocksBefore = await readDatabaseDeadlocks(h.pool);
      const maint = await h.pool.connect();
      const observer = await h.pool.connect();
      let maintPid: number | undefined;
      let maintOpen = false;
      let maintUpdateSettled = false;
      let pending: Promise<{value: Awaited<ReturnType<typeof h.assignment.perform>>; sql: string[]}> | undefined;
      let maintUpdate: Promise<PostgresQueryResult> | undefined;
      let releaseAssignment!: () => void;
      const waitForRelease = new Promise<void>(resolve => {
        releaseAssignment = resolve;
      });
      let signalPrelock!: () => void;
      let rejectPrelock!: (error: unknown) => void;
      const prelockAcquired = new Promise<void>((resolve, reject) => {
        signalPrelock = resolve;
        rejectPrelock = reject;
      });
      void prelockAcquired.catch(() => undefined);
      try {
        maintPid = (await maint.query<{pid: number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
        assert.ok(typeof maintPid === 'number');
        await maint.query('BEGIN');
        maintOpen = true;
        // Arm a long deadlock_timeout on maintenance (30s) and a short explicit deadlock_timeout on the assignment (200ms)
        // so PostgreSQL deterministically lets the assignment detect the cycle after both wait edges are present.
        await maint.query("SET LOCAL deadlock_timeout='30s'");
        await maint.query("SET LOCAL lock_timeout='15000ms'");
        const revoked = await maint.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerBId, h.teamA]);
        assert.equal(revoked.rowCount, 1);

        let assignmentPid: number | undefined;
        let prelockCount = 0;
        pending = observePoolSql(
          h.pool,
          () =>
            h.assignment.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'assign',
                ticket_id: tOrderB.ticketId,
                client_command_id: cmdId,
                expected_version: tOrderB.version,
                reason_code: 'WORKBENCH_ASSIGN',
                target_principal_id: h.handlerBId,
                resolver_team_id: h.teamA,
                communication_choice: 'RETAIN_CURRENT',
                sessions: [],
              },
            }),
          async (sql, rawQuery) => {
            if (/^\s*BEGIN\b/iu.test(sql)) {
              await rawQuery("SET LOCAL deadlock_timeout='200ms'");
              const pidRow = (await rawQuery<{pid: number}>('SELECT pg_backend_pid() AS pid')).rows[0];
              assignmentPid = pidRow?.pid;
              return;
            }
            if (/SELECT team_id FROM pilot_ticket\.resolver_team WHERE team_id=\$1 FOR SHARE/u.test(sql)) {
              prelockCount += 1;
              // Pause after the second pre-lock (transferTicketAssignmentP2016), immediately before site 33,
              // so site 74 has already completed and releasing enters site 33 directly.
              if (prelockCount === 2) {
                signalPrelock();
                await waitForRelease;
              }
            }
          },
        );
        void pending.then(
          () => rejectPrelock(new Error('expected assignment to pause at same-team pre-lock before completing')),
          error => rejectPrelock(error),
        );

        const prelockTimeoutMs = 5000;
        let prelockTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            prelockAcquired,
            new Promise<never>((_, reject) => {
              prelockTimer = setTimeout(() => {
                reject(
                  new assert.AssertionError({
                    message: `timed out after ${prelockTimeoutMs}ms waiting for second same-team resolver_team FOR SHARE pre-lock before site 33 (observed prelockCount=${prelockCount})`,
                  }),
                );
              }, prelockTimeoutMs);
            }),
          ]);
        } finally {
          if (prelockTimer !== undefined) clearTimeout(prelockTimer);
        }
        assert.ok(typeof assignmentPid === 'number');
        assert.equal(prelockCount, 2);

        // Start maintenance's UPDATE while assignment holds rt FOR SHARE and has not yet sent site 33.
        maintUpdate = maint.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
        void maintUpdate.then(
          () => {
            maintUpdateSettled = true;
          },
          () => {
            maintUpdateSettled = true;
          },
        );

        // From a third connection, observe maintenance waiting on the assignment's team lock before releasing site 33.
        const blockedMaintPid = await observeBlockedQuery(
          observer,
          /UPDATE pilot_ticket\.resolver_team SET is_active=FALSE/u,
          assignmentPid,
        );
        assert.equal(blockedMaintPid, maintPid);

        // Release assignment into site 33 so its 200ms deadlock timer starts with both wait edges already present.
        releaseAssignment();

        const deactivated = await maintUpdate;
        assert.equal(deactivated.rowCount, 1);
        await maint.query('COMMIT');
        maintOpen = false;

        await assert.rejects(
          pending,
          (error: unknown) =>
            error instanceof WorkbenchError && error.code === WORKBENCH_ERROR_CODES.storageFailed && error.status === 503,
        );

        assert.equal(
          (await h.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [cmdId])).rowCount,
          0,
        );
        const ackAfterDeadlock = await h.assignment.acknowledgement({
          authContext: {principal_id: h.handlerAId},
          ticketId: tOrderB.ticketId,
          commandId: cmdId,
        });
        assert.deepEqual(ackAfterDeadlock, {state: 'UNKNOWN'});
        const unchanged = (
          await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
            'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
            [tOrderB.ticketId],
          )
        ).rows[0];
        assert.deepEqual(unchanged, {assignee_id: null, resolver_team_id: h.teamA, version: tOrderB.version});

        const deadlocksAfter = await waitForDatabaseDeadlocksAtLeast(h.pool, deadlocksBefore + 1);
        assert.equal(deadlocksAfter, deadlocksBefore + 1, 'expected exactly 1 PostgreSQL deadlock for order (b) maintenance');

        // Re-run the SAME command UUID after maintenance committed: executes freshly and returns the post-maintenance business result.
        const retried = await h.assignment.perform({
          authContext: {principal_id: h.handlerAId},
          command: {
            action: 'assign',
            ticket_id: tOrderB.ticketId,
            client_command_id: cmdId,
            expected_version: tOrderB.version,
            reason_code: 'WORKBENCH_ASSIGN',
            target_principal_id: h.handlerBId,
            resolver_team_id: h.teamA,
            communication_choice: 'RETAIN_CURRENT',
            sessions: [],
          },
        });
        assert.deepEqual(retried, {ok: false, error: {code: 'P2_016_TARGET_INVALID', retryable: false}, replayed: false});
        const receiptsAfterRetry = await h.pool.query<{state: string; error_code: string | null; retryable: boolean | null}>(
          'SELECT state, error_code, retryable FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',
          [cmdId],
        );
        assert.deepEqual(receiptsAfterRetry.rows, [{state: 'FAILED', error_code: 'P2_016_TARGET_INVALID', retryable: false}]);
        const ticketAfterRetry = (
          await h.pool.query<{assignee_id: string | null; resolver_team_id: string; version: number}>(
            'SELECT assignee_id::text, resolver_team_id, version FROM pilot_ticket.ticket WHERE id=$1::uuid',
            [tOrderB.ticketId],
          )
        ).rows[0];
        assert.deepEqual(ticketAfterRetry, {assignee_id: null, resolver_team_id: h.teamA, version: tOrderB.version});
      } finally {
        releaseAssignment();
        try {
          await observer.query('ROLLBACK').catch(() => undefined);
          if (maintOpen && maintUpdate && !maintUpdateSettled && typeof maintPid === 'number') {
            await observer.query('SELECT pg_cancel_backend($1)', [maintPid]).catch(() => undefined);
          }
          await maintUpdate?.catch(() => undefined);
          if (maintOpen) {
            await maint.query('ROLLBACK').catch(() => undefined);
            maintOpen = false;
          }
        } finally {
          maint.release();
          observer.release();
        }
        await pending?.catch(() => undefined);
        await h.resetAuthority();
      }
    }

    // -------------------------------------------------------------------------
    // Site 75: workbench-ticket-completion.mts:staffCompletionEligibility
    // FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r
    // -------------------------------------------------------------------------
    {
      const tComp1 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      assert.ok(tComp1.cycleId);
      const completed = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
        () =>
          h.completion.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'complete',
              ticket_id: tComp1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tComp1.version,
              reason_code: 'STAFF_COMPLETED',
              handling_cycle_id: tComp1.cycleId,
              internal_process: 'S3b 内部处理记录（合成）',
              external_summary: 'S3b 对外摘要：问题已处理完成。',
              external_summary_confirmed: true,
            },
          }),
      );
      assert.equal(completed.ok, true);

      // Site 75 S on p.is_active (principal-only deactivation, team remains active)
      const tComp2 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      assert.ok(tComp2.cycleId);
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.completion.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'complete',
                ticket_id: tComp2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tComp2.version,
                reason_code: 'STAFF_COMPLETED',
                handling_cycle_id: tComp2.cycleId,
                internal_process: 'S3b 停用主体阻断完工',
                external_summary: 'S3b 不应提交',
                external_summary_confirmed: true,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      assert.equal(
        (await h.pool.query<{status: string}>('SELECT status FROM pilot_ticket.ticket WHERE id=$1::uuid', [tComp2.ticketId])).rows[0]?.status,
        'IN_PROGRESS',
      );
      await h.resetAuthority();

      // Site 75 S on rt.is_active
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.completion.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'complete',
                ticket_id: tComp2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tComp2.version,
                reason_code: 'STAFF_COMPLETED',
                handling_cycle_id: tComp2.cycleId,
                internal_process: 'S3b 停用组阻断完工',
                external_summary: 'S3b 不应提交',
                external_summary_confirmed: true,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 75: m locked before rt (no rt lock held while waiting on m DELETE)
      await expectRejected(
        assertMembershipLockedBeforeTeam(
          h.pool,
          {principalId: h.handlerAId, teamId: h.teamA},
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.completion.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'complete',
                ticket_id: tComp2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tComp2.version,
                reason_code: 'STAFF_COMPLETED',
                handling_cycle_id: tComp2.cycleId,
                internal_process: 'S3b 锁顺序验证完工',
                external_summary: 'S3b 不应提交',
                external_summary_confirmed: true,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();
    }

    // -------------------------------------------------------------------------
    // Sites 76 & 77: workbench-ticket-return-to-dispatch.mts:perform
    // Site 76: FOR SHARE OF p FOR KEY SHARE OF r
    // Site 77: FOR KEY SHARE OF m FOR SHARE OF rt
    // -------------------------------------------------------------------------
    {
      const tRet1 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      const returned = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
        },
        /FOR KEY SHARE OF m FOR SHARE OF rt/u,
        () =>
          h.returnToDispatch.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'return-to-dispatch',
              ticket_id: tRet1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tRet1.version,
              reason_code: 'NEED_REASSIGN',
              reason: 'S3b 退回调度原因（合成）',
              unfinished_work: 'S3b 待继续排查项（合成）',
              communication_choice: 'RETAIN_CURRENT',
              communication_target_principal_id: null,
              sessions: [],
            },
          }),
      );
      assert.equal(returned.ok, true);

      // Site 76 S on actor p.is_active
      const tRet2 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'IN_PROGRESS', withCycle: true});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r/u,
          () =>
            h.returnToDispatch.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'return-to-dispatch',
                ticket_id: tRet2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tRet2.version,
                reason_code: 'NEED_REASSIGN',
                reason: 'S3b 停用主体阻断退回',
                unfinished_work: 'S3b 未完成项',
                communication_choice: 'RETAIN_CURRENT',
                communication_target_principal_id: null,
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 77 S on current rt.is_active
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          },
          /FOR KEY SHARE OF m FOR SHARE OF rt/u,
          () =>
            h.returnToDispatch.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'return-to-dispatch',
                ticket_id: tRet2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tRet2.version,
                reason_code: 'NEED_REASSIGN',
                reason: 'S3b 停用组阻断退回',
                unfinished_work: 'S3b 未完成项',
                communication_choice: 'RETAIN_CURRENT',
                communication_target_principal_id: null,
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 77: m locked before rt (no rt lock held while waiting on m DELETE)
      await expectRejected(
        assertMembershipLockedBeforeTeam(
          h.pool,
          {principalId: h.handlerAId, teamId: h.teamA},
          /FOR KEY SHARE OF m FOR SHARE OF rt/u,
          () =>
            h.returnToDispatch.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'return-to-dispatch',
                ticket_id: tRet2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tRet2.version,
                reason_code: 'NEED_REASSIGN',
                reason: 'S3b 锁顺序验证退回',
                unfinished_work: 'S3b 未完成项',
                communication_choice: 'RETAIN_CURRENT',
                communication_target_principal_id: null,
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();
    }

    // -------------------------------------------------------------------------
    // Sites 79 & 80: workbench-ticket-self-handling.mts
    // Site 79: selfHandlingResponsibilityEligibility FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r
    // Site 80: selfHandlingEligibility FOR SHARE OF s (comment only, kept S)
    // -------------------------------------------------------------------------
    {
      const tSelf1 = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      const selfOk = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.handlerAId]);
          await gate.query('UPDATE pilot_ticket.pilot_team_member SET created_at=created_at WHERE principal_id=$1::uuid AND team_id=$2', [h.handlerAId, h.teamA]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
        () =>
          h.selfHandling.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'take-and-start',
              ticket_id: tSelf1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tSelf1.version,
              reason_code: 'SELF_HANDLE',
              resolver_team_id: h.teamA,
            },
          }),
      );
      assert.equal(selfOk.ok, true);

      // Site 79 S on p.is_active (principal-only deactivation, team remains active)
      const tSelf2 = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED'});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.handlerAId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.selfHandling.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'take-and-start',
                ticket_id: tSelf2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tSelf2.version,
                reason_code: 'SELF_HANDLE',
                resolver_team_id: h.teamA,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      const tSelf2Row = (
        await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tSelf2.ticketId])
      ).rows[0];
      assert.deepEqual(tSelf2Row, {status: 'QUEUED', assignee_id: null});
      await h.resetAuthority();

      // Site 79 S on rt.is_active
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.resolver_team SET is_active=FALSE WHERE team_id=$1', [h.teamA]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
          () =>
            h.selfHandling.perform({
              authContext: {principal_id: h.handlerAId},
              command: {
                action: 'take-and-start',
                ticket_id: tSelf2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tSelf2.version,
                reason_code: 'SELF_HANDLE',
                resolver_team_id: h.teamA,
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();

      // Site 79 end-to-end HTTP regression (POST /api/tickets/{id}/take-and-start):
      // Handler membership deleted while take-and-start waits on m; third connection confirms no rt lock is held;
      // same maintenance transaction deactivates rt and commits -> zero deadlocks, HTTP 404 P2_016_NOT_FOUND, no receipt.
      {
        const publicOrigin = 'http://127.0.0.1';
        const runtimePool = h.createRuntimePool();
        const runtime = createP2016Runtime({
          pool: runtimePool,
          flags: {TICKET_LIFECYCLE_WORKBENCH_ENABLED: true},
          publicOrigin,
          listenPort: 0,
          principalIds: [h.handlerAId],
          externalSendEnabled: false,
          ticketSelfHandlingEnabled: true,
          closePoolOnStop: false,
        });
        try {
          const address = await listenConversationWorkbenchServer(runtime.server, {port: 0});
          const origin = `http://127.0.0.1:${address.port}`;
          const cookies = runtime.authenticate.browserCookies?.();
          assert.ok(Array.isArray(cookies) && cookies.length === 1);
          const cookie = `${cookies[0]?.name}=${cookies[0]?.value}`;
          const bootstrapRes = await fetch(origin + '/api/lifecycle/bootstrap', {headers: {cookie}});
          assert.equal(bootstrapRes.status, 200);
          const bootstrap = (await bootstrapRes.json()) as {csrf_token: string};
          const cmdId = randomUUID();
          const response = await assertMembershipLockedBeforeTeam(
            h.pool,
            {principalId: h.handlerAId, teamId: h.teamA},
            /FOR SHARE OF p FOR KEY SHARE OF m FOR SHARE OF rt FOR KEY SHARE OF r/u,
            async () => {
              const res = await fetch(`${origin}/api/tickets/${tSelf2.ticketId}/take-and-start`, {
                method: 'POST',
                headers: {
                  cookie,
                  origin: publicOrigin,
                  'content-type': 'application/json',
                  'x-csrf-token': bootstrap.csrf_token,
                  'idempotency-key': cmdId,
                  'if-match': `"${tSelf2.version}"`,
                },
                body: JSON.stringify({
                  client_command_id: cmdId,
                  expected_version: tSelf2.version,
                  reason_code: 'SELF_HANDLE',
                  resolver_team_id: h.teamA,
                }),
              });
              return {status: res.status, payload: await res.json()};
            },
          );
          assert.equal(response.status, 404, JSON.stringify(response));
          assert.deepEqual(response.payload, {error: {code: 'P2_016_NOT_FOUND', retryable: false}});
          assert.equal(
            (await h.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid', [cmdId])).rowCount,
            0,
          );
          const unchanged = (
            await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tSelf2.ticketId])
          ).rows[0];
          assert.deepEqual(unchanged, {status: 'QUEUED', assignee_id: null});
        } finally {
          await closeConversationWorkbenchServer(runtime.server);
          await runtimePool.end();
          await h.resetAuthority();
        }
      }

      // Site 80 S on conversation.session s.status: concurrent session END waits, then self-handling succeeds
      const tSelf3 = await h.createTicket({team: h.teamA, assigneeId: null, status: 'QUEUED', withOpenSession: true});
      assert.ok(tSelf3.sessionId);
      const selfAfterEnd = await assertBlocksAndObservesCommit(
        h.pool,
        async gate => {
          await gate.query(
            "UPDATE conversation.session SET status='ENDED', ended_at=platform.local_now(), close_reason='S3B_SYNTHETIC_END' WHERE id=$1::uuid",
            [tSelf3.sessionId],
          );
        },
        /FROM conversation\.session s[\s\S]*FOR SHARE OF s/u,
        () =>
          h.selfHandling.perform({
            authContext: {principal_id: h.handlerAId},
            command: {
              action: 'take-and-start',
              ticket_id: tSelf3.ticketId,
              client_command_id: randomUUID(),
              expected_version: tSelf3.version,
              reason_code: 'SELF_HANDLE',
              resolver_team_id: h.teamA,
            },
          }),
      );
      assert.equal(selfAfterEnd.ok, true);
    }

    // -------------------------------------------------------------------------
    // Site 85: workbench-ticket-unassign.mts:perform
    // FOR SHARE OF p FOR KEY SHARE OF r
    // -------------------------------------------------------------------------
    {
      const tUn1 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'ACCEPTED', withCycle: true});
      const unassigned = await assertDoesNotBlockOnNonKeyLock(
        h.pool,
        async gate => {
          await gate.query('SELECT * FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR NO KEY UPDATE', [h.dispatcherId]);
        },
        /FOR SHARE OF p FOR KEY SHARE OF r/u,
        () =>
          h.unassign.perform({
            authContext: {principal_id: h.dispatcherId},
            command: {
              action: 'unassign',
              ticket_id: tUn1.ticketId,
              client_command_id: randomUUID(),
              expected_version: tUn1.version,
              reason_code: 'UNASSIGN_QUEUE',
              reason: 'S3b 合成撤销派单',
              communication_choice: 'RETAIN_CURRENT',
              communication_target_principal_id: null,
              sessions: [],
            },
          }),
      );
      assert.equal(unassigned.ok, true);
      const unRow = (await h.pool.query<{status: string; assignee_id: string | null}>('SELECT status, assignee_id::text FROM pilot_ticket.ticket WHERE id=$1::uuid', [tUn1.ticketId])).rows[0];
      assert.deepEqual(unRow, {status: 'QUEUED', assignee_id: null});

      // Site 85 S on dispatcher p.is_active
      const tUn2 = await h.createTicket({team: h.teamA, assigneeId: h.handlerAId, status: 'ACCEPTED', withCycle: true});
      await expectRejected(
        assertBlocksAndObservesCommit(
          h.pool,
          async gate => {
            await gate.query('UPDATE pilot_ticket.pilot_principal SET is_active=FALSE WHERE id=$1::uuid', [h.dispatcherId]);
          },
          /FOR SHARE OF p FOR KEY SHARE OF r/u,
          () =>
            h.unassign.perform({
              authContext: {principal_id: h.dispatcherId},
              command: {
                action: 'unassign',
                ticket_id: tUn2.ticketId,
                client_command_id: randomUUID(),
                expected_version: tUn2.version,
                reason_code: 'UNASSIGN_QUEUE',
                reason: 'S3b 停用调度员阻断撤销派单',
                communication_choice: 'RETAIN_CURRENT',
                communication_target_principal_id: null,
                sessions: [],
              },
            }),
        ),
        'P2_016_FORBIDDEN',
        403,
      );
      await h.resetAuthority();
    }
  });
});
