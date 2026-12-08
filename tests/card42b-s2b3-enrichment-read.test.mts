import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PostgresTransaction, PostgresQueryResult, PostgresQueryRow } from '../app/server/src/platform/postgres-pool.mjs';
import {
  TRANSIENT_STORAGE_SQLSTATES,
  withCommandTransientStorage,
} from '../app/server/src/platform/transient-storage-failure.mjs';
import { WORKBENCH_ERROR_CODES, WorkbenchError } from '../app/server/src/p2-006-workbench-query.mjs';
import { createReporterDirectoryPort } from '../app/server/src/p2-015-contact-journey.mjs';
import { P2_015_ERROR_CODES, failP2015 } from '../app/server/src/p2-015-domain-contracts.mjs';
import { createWeComMemberDirectory } from '../app/server/src/p2-015-wecom-member-directory.mjs';
import { createApplicationMemberVerifier } from '../app/server/src/wecom-application-member.mjs';
import { createP2016TicketQuery } from '../app/server/src/p2-016-ticket-query.mjs';

function queryResult<R extends PostgresQueryRow>(rows: readonly PostgresQueryRow[]): PostgresQueryResult<R> {
  return {
    command: 'SELECT',
    rowCount: rows.length,
    oid: 0,
    fields: [],
    rows: rows.map((row) => ({ ...row }) as R),
  };
}

function makeSqlStateError(sqlState: string): Error & { code: string } {
  const err = new Error(`synthetic pg error ${sqlState}`) as Error & { code: string };
  err.code = sqlState;
  return err;
}

function makeAdapterStorage503(): Error & { code: string; status: number } {
  const err = new Error('synthetic adapter storage 503') as Error & { code: string; status: number };
  err.code = WORKBENCH_ERROR_CODES.storageFailed;
  err.status = 503;
  return err;
}

function allTransientShapes(): ReadonlyArray<{ label: string; create: () => unknown }> {
  return [
    ...TRANSIENT_STORAGE_SQLSTATES.map((sqlState) => ({
      label: `SQLSTATE ${sqlState}`,
      create: () => makeSqlStateError(sqlState),
    })),
    {
      label: 'nested cause SQLSTATE 55P03',
      create: () => new Error('wrapper', { cause: makeSqlStateError('55P03') }),
    },
    {
      label: 'adapter storage-503 shape',
      create: () => makeAdapterStorage503(),
    },
    {
      label: 'plain object storage-503 shape',
      create: () => ({ code: WORKBENCH_ERROR_CODES.storageFailed, status: 503 }),
    },
    {
      label: 'explicit WorkbenchError storage 503',
      create: () => new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503),
    },
  ];
}

test('2a: createReporterDirectoryPort.resolve degrades every transient SQLSTATE and storage-503 shape to DEFERRED (including inside active command scope)', async () => {
  for (const shape of allTransientShapes()) {
    const port = createReporterDirectoryPort({
      resolveProfile: async () => { throw shape.create(); },
    });
    const outside = await port.resolve({ source: 'THIRD_PARTY_STAFF_DIRECTORY', reporter_identity_hash: 'a'.repeat(64) });
    assert.deepEqual(outside, { status: 'DEFERRED', snapshot: {} }, `${shape.label} outside command scope`);

    const inside = await withCommandTransientStorage(() => port.resolve({
      source: 'THIRD_PARTY_STAFF_DIRECTORY',
      reporter_identity_hash: 'b'.repeat(64),
    }));
    assert.deepEqual(inside, { status: 'DEFERRED', snapshot: {} }, `${shape.label} inside active command scope`);
  }

  const invalidPort = createReporterDirectoryPort({
    resolveProfile: async () => { failP2015(P2_015_ERROR_CODES.inputInvalid); },
  });
  await assert.rejects(
    invalidPort.resolve({ source: 'THIRD_PARTY_STAFF_DIRECTORY' }),
    { code: P2_015_ERROR_CODES.inputInvalid },
  );
});

test('2b: wecom-application-member profileRead retains qualified member without departmentName on transient department failures (and stays immune to command scope)', async () => {
  for (const shape of allTransientShapes()) {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/cgi-bin/user/get') {
        return Response.json({
          errcode: 0,
          userid: 'open-synthetic-s2b3',
          name: '合成成员（合成）',
          status: 1,
          enable: 1,
          department: [7, 9],
          main_department: 9,
        });
      }
      assert.equal(url.pathname, '/cgi-bin/department/get');
      throw shape.create();
    };
    const verifier = createApplicationMemberVerifier({
      accessTokenProvider: async () => 'synthetic-s2b3-token',
      fetchImpl,
    });
    const profileRead = verifier.profileRead;
    assert.ok(profileRead);

    const outside = await profileRead('open-synthetic-s2b3');
    assert.ok(outside, `${shape.label} must not discard qualified member`);
    assert.equal(outside.openUserId, 'open-synthetic-s2b3');
    assert.equal(outside.displayName, '合成成员（合成）');
    assert.equal(outside.departmentName, null);

    const inside = await withCommandTransientStorage(() => profileRead('open-synthetic-s2b3'));
    assert.ok(inside, `${shape.label} inside command scope must not discard qualified member`);
    assert.equal(inside.openUserId, 'open-synthetic-s2b3');
    assert.equal(inside.displayName, '合成成员（合成）');
    assert.equal(inside.departmentName, null);
  }

  // Control: caller abort during department lookup still rejects with ApplicationMemberUnavailableError.
  const controller = new AbortController();
  const abortedVerifier = createApplicationMemberVerifier({
    accessTokenProvider: async () => 'synthetic-s2b3-token',
    fetchImpl: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/cgi-bin/user/get') {
        return Response.json({ errcode: 0, userid: 'open-synthetic-abort', name: '合成成员（合成）', status: 1, department: [7] });
      }
      controller.abort();
      throw makeSqlStateError('55P03');
    },
  });
  assert.ok(abortedVerifier.profileRead);
  await assert.rejects(
    abortedVerifier.profileRead('open-synthetic-abort', controller.signal),
    { name: 'ApplicationMemberUnavailableError' },
  );
});

test('2c: G2 member directory retains membership with name:null when department lookup fails with transient or generic errors (and stays immune to command scope)', async () => {
  const input = { source: 'WECOM_DIRECTORY', bot_id: 'synthetic-s2b3-bot', reporter_external_id: 'synthetic-s2b3-member' };

  for (const mode of ['fetchImpl', 'beforeRequest'] as const) {
    for (const shape of [...allTransientShapes(), { label: 'generic Error', create: () => new Error('department timeout') }]) {
      const port = createWeComMemberDirectory({
        enabled: true,
        botId: input.bot_id,
        memberIdsConfirmed: true,
        accessTokenProvider: async () => 'synthetic-s2b3-token',
        now: () => '2026-12-08 10:00:00',
        beforeRequest: async ({ path }) => {
          if (mode === 'beforeRequest' && path === 'department/get') throw shape.create();
        },
        fetchImpl: async (url) => {
          const parsed = new URL(url instanceof Request ? url.url : String(url));
          if (parsed.pathname.endsWith('/user/get')) {
            return Response.json({
              errcode: 0,
              userid: input.reporter_external_id,
              name: '合成报修人（合成）',
              department: [7, 8],
              main_department: 8,
              status: 1,
            });
          }
          if (mode === 'fetchImpl' && parsed.searchParams.get('id') === '8') throw shape.create();
          return Response.json({ errcode: 0, department: { id: 7, name: '合成信息科（合成）' } });
        },
      });

      const expectedMemberships = mode === 'beforeRequest'
        ? [
          { department_ref: '7', name: null, role: 'SECONDARY' },
          { department_ref: '8', name: null, role: 'PRIMARY' },
        ]
        : [
          { department_ref: '7', name: '合成信息科（合成）', role: 'SECONDARY' },
          { department_ref: '8', name: null, role: 'PRIMARY' },
        ];

      const outside = await port.resolve(input);
      assert.equal(outside.status, 'RESOLVED', `${mode}/${shape.label} must remain RESOLVED`);
      assert.deepEqual(outside.snapshot.memberships, expectedMemberships);

      const inside = await withCommandTransientStorage(() => port.resolve(input));
      assert.equal(inside.status, 'RESOLVED', `${mode}/${shape.label} inside command scope must remain RESOLVED`);
      assert.deepEqual(inside.snapshot.memberships, expectedMemberships);
    }
  }

  // Control: user/get transient failure degrades the whole lookup to DEFERRED (never throws).
  const failingUserPort = createWeComMemberDirectory({
    enabled: true,
    botId: input.bot_id,
    memberIdsConfirmed: true,
    accessTokenProvider: async () => 'synthetic-s2b3-token',
    fetchImpl: async () => { throw makeSqlStateError('55P03'); },
  });
  assert.deepEqual(await failingUserPort.resolve(input), { status: 'DEFERRED', snapshot: {} });
});

function currentProfileStatus(result: unknown): unknown {
  if (!result || typeof result !== 'object' || !('current_profile' in result)) return undefined;
  const profile = result.current_profile;
  return profile && typeof profile === 'object' && 'status' in profile ? profile.status : undefined;
}

test('1 (unit matrix): reporterContact and deliveries enforce final READ before propagating transient storage failures and preserve R-A / non-transient behaviour', async (t) => {
  const ticketId = randomUUID();
  const intakeId = randomUUID();
  const principalId = randomUUID();
  const reporterHash = 'f'.repeat(64);

  const ticketRow = {
    id: ticketId,
    ticket_no: 'T-SYNTH-0001',
    request_type: 'INCIDENT',
    status: 'QUEUED',
    priority: 'NORMAL',
    resolver_team_id: 'PILOT_IT',
    assignee_id: null,
    version: 1,
    created_at: '2026-12-08 09:00:00',
    updated_at: '2026-12-08 09:00:00',
    intake_id: intakeId,
  };
  const journeyRow = {
    profile_resolution_status: 'DEFERRED',
    profile_snapshot: {},
    reporter_identity_hash: reporterHash,
  };

  for (const shape of allTransientShapes()) {
    // 1a. directoryStore.findByReporterHash transient + revoked principal -> 403 (best-effort -> current=null -> final READ runs).
    let authCalls = 0;
    let active = true;
    const pool: PostgresTransaction = {
      async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
        if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
        return queryResult<R>([journeyRow]);
      },
    };
    const query = createP2016TicketQuery({
      pool,
      enabled: true,
      authorization: {
        resolvePrincipal: async () => {
          authCalls += 1;
          return active ? { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' } : null;
        },
      },
      directoryStore: {
        findByReporterHash: async () => {
          active = false;
          throw shape.create();
        },
      },
    });
    await assert.rejects(
      query.reporterContact({ authContext: {}, ticketId }),
      (error: unknown) => error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
      `directoryStore ${shape.label} with revoked principal must return 403`,
    );
    assert.equal(authCalls, 2);

    // 1b. directoryStore.findByReporterHash transient + authorized reader -> 200 with current_profile STALE (best-effort enrichment never propagates transients).
    authCalls = 0;
    active = true;
    const authorizedQuery = createP2016TicketQuery({
      pool,
      enabled: true,
      authorization: {
        resolvePrincipal: async () => {
          authCalls += 1;
          return { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' };
        },
      },
      directoryStore: {
        findByReporterHash: async () => { throw shape.create(); },
      },
    });
    const staleResult = await authorizedQuery.reporterContact({ authContext: {}, ticketId });
    assert.equal(
      currentProfileStatus(staleResult),
      'STALE',
      `directoryStore ${shape.label} with authorized reader must degrade to STALE`,
    );
    assert.equal(authCalls, 2);
  }

  // Directory control: a typed WorkbenchError(403) with a diagnostic 55P03 cause from the optional directory
  // is still best-effort: an authorized reader gets 200 with current_profile STALE after the final READ.
  {
    const directoryTypedError = new WorkbenchError('P2_016_FORBIDDEN', 403);
    Object.defineProperty(directoryTypedError, 'cause', { value: makeSqlStateError('55P03'), configurable: true });
    let typedAuthCalls = 0;
    const typedDirectoryQuery = createP2016TicketQuery({
      pool: {
        async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
          if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
          return queryResult<R>([journeyRow]);
        },
      },
      enabled: true,
      authorization: {
        resolvePrincipal: async () => {
          typedAuthCalls += 1;
          return { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' };
        },
      },
      directoryStore: {
        findByReporterHash: async () => { throw directoryTypedError; },
      },
    });
    const typedResult = await typedDirectoryQuery.reporterContact({ authContext: {}, ticketId });
    assert.equal(currentProfileStatus(typedResult), 'STALE', 'typed directory 403 must degrade to STALE for an authorized reader');
    assert.equal(typedAuthCalls, 2);
  }

  // R-A control on all three readBeforeTransient paths:
  // A typed WorkbenchError(403 P2_016_FORBIDDEN) carrying a diagnostic 55P03 cause must be rethrown unchanged
  // without running the final READ (exactly one principal check).
  const makeRaError = () => {
    const err = new WorkbenchError('P2_016_FORBIDDEN', 403);
    Object.defineProperty(err, 'cause', { value: makeSqlStateError('55P03'), configurable: true });
    return err;
  };

  // R-A (1): reporterContact journey query.
  await t.test('R-A (1): reporterContact journey query returns original 403 unchanged with 1 principal check', async () => {
    const raError = makeRaError();
    let raAuthCalls = 0;
    const raJourneyQuery = createP2016TicketQuery({
      pool: {
        async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
          if (sql.includes('FROM intake.channel_leg')) throw raError;
          if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
          return queryResult<R>([]);
        },
      },
      enabled: true,
      authorization: {
        resolvePrincipal: async () => {
          raAuthCalls += 1;
          return { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' };
        },
      },
    });
    await assert.rejects(
      raJourneyQuery.reporterContact({ authContext: {}, ticketId }),
      (error: unknown) => error === raError && error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
      'journey query R-A error must return original 403 unchanged',
    );
    assert.equal(raAuthCalls, 1, 'journey query R-A error must not run final READ');
  });

  // R-A (2): reporterContact readTicketReporterProfiles query.
  await t.test('R-A (2): reporterContact readTicketReporterProfiles returns original 403 unchanged with 1 principal check', async () => {
    const raError = makeRaError();
    let raAuthCalls = 0;
    const raProfilesQuery = createP2016TicketQuery({
      pool: {
        async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
          if (sql.includes('FROM intake.ticket_reporter_profile')) throw raError;
          if (sql.includes('FROM intake.channel_leg')) return queryResult<R>([journeyRow]);
          if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
          return queryResult<R>([]);
        },
      },
      enabled: true,
      workbenchReporterProfilesEnabled: true,
      authorization: {
        resolvePrincipal: async () => {
          raAuthCalls += 1;
          return { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' };
        },
      },
    });
    await assert.rejects(
      raProfilesQuery.reporterContact({ authContext: {}, ticketId }),
      (error: unknown) => error === raError && error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
      'readTicketReporterProfiles R-A error must return original 403 unchanged',
    );
    assert.equal(raAuthCalls, 1, 'readTicketReporterProfiles R-A error must not run final READ');
  });

  // R-A (3): deliveries query.
  await t.test('R-A (3): deliveries query returns original 403 unchanged with 1 principal check', async () => {
    const raError = makeRaError();
    let raAuthCalls = 0;
    const raDeliveriesQuery = createP2016TicketQuery({
      pool: {
        async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
          if (sql.includes('FROM communication.ticket_notification_binding')) throw raError;
          if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
          return queryResult<R>([]);
        },
      },
      enabled: true,
      authorization: {
        resolvePrincipal: async () => {
          raAuthCalls += 1;
          return { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' };
        },
      },
    });
    await assert.rejects(
      raDeliveriesQuery.deliveries({ authContext: {}, ticketId }),
      (error: unknown) => error === raError && error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
      'deliveries query R-A error must return original 403 unchanged',
    );
    assert.equal(raAuthCalls, 1, 'deliveries query R-A error must not run final READ');
  });

  // Generic failure on directoryStore -> unchanged STALE for authorized reader, 403 for revoked reader.
  const poolForControls: PostgresTransaction = {
    async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
      if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
      return queryResult<R>([journeyRow]);
    },
  };
  let genericActive = true;
  const genericQuery = createP2016TicketQuery({
    pool: poolForControls,
    enabled: true,
    authorization: {
      resolvePrincipal: async () => (genericActive ? { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' } : null),
    },
    directoryStore: {
      findByReporterHash: async () => { throw new Error('generic directory failure'); },
    },
  });
  const genericOk = await genericQuery.reporterContact({ authContext: {}, ticketId });
  assert.equal(currentProfileStatus(genericOk), 'STALE');

  const genericRevokedQuery = createP2016TicketQuery({
    pool: poolForControls,
    enabled: true,
    authorization: {
      resolvePrincipal: async () => (genericActive ? { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' } : null),
    },
    directoryStore: {
      findByReporterHash: async () => {
        genericActive = false;
        throw new Error('generic directory failure');
      },
    },
  });
  await assert.rejects(
    genericRevokedQuery.reporterContact({ authContext: {}, ticketId }),
    (error: unknown) => error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
  );

  // deliveries: transient + revoked -> 403, transient + authorized -> 503, non-transient -> rethrows original error without extra auth check.
  let deliveryAuthCalls = 0;
  let deliveryActive = true;
  let deliveryFault: unknown = makeSqlStateError('55P03');
  const deliveryPool: PostgresTransaction = {
    async query<R extends PostgresQueryRow = Record<string, unknown>>(sql: string) {
      if (sql.includes('FROM pilot_ticket.ticket')) return queryResult<R>([ticketRow]);
      if (sql.includes('FROM communication.ticket_notification_binding')) {
        if (deliveryFault === 'revoke_and_55P03') {
          deliveryActive = false;
          throw makeSqlStateError('55P03');
        }
        throw deliveryFault;
      }
      return queryResult<R>([]);
    },
  };
  const deliveryQuery = createP2016TicketQuery({
    pool: deliveryPool,
    enabled: true,
    authorization: {
      resolvePrincipal: async () => {
        deliveryAuthCalls += 1;
        return deliveryActive ? { principal_id: principalId, roles: ['ADMIN'], team_ids: [], is_active: true, display_name: '合成管理员（合成）' } : null;
      },
    },
  });

  deliveryFault = 'revoke_and_55P03';
  await assert.rejects(
    deliveryQuery.deliveries({ authContext: {}, ticketId }),
    (error: unknown) => error instanceof WorkbenchError && error.code === 'P2_016_FORBIDDEN' && error.status === 403,
  );
  assert.equal(deliveryAuthCalls, 2);

  deliveryAuthCalls = 0;
  deliveryActive = true;
  deliveryFault = makeSqlStateError('57014');
  await assert.rejects(
    deliveryQuery.deliveries({ authContext: {}, ticketId }),
    (error: unknown) => error instanceof WorkbenchError && error.code === WORKBENCH_ERROR_CODES.storageFailed && error.status === 503,
  );
  assert.equal(deliveryAuthCalls, 2);

  deliveryAuthCalls = 0;
  const nonTransient = new Error('unexpected non-transient delivery error');
  deliveryFault = nonTransient;
  await assert.rejects(
    deliveryQuery.deliveries({ authContext: {}, ticketId }),
    (error: unknown) => error === nonTransient,
  );
  assert.equal(deliveryAuthCalls, 1);
});
