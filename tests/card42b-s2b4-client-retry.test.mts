import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as searchContracts from '../shared/workbench-search-contracts.mjs';
import * as webReportContracts from '../shared/workbench-web-report-browser-contracts.mjs';
import * as deliveryAuthority from '../shared/workbench-incident-delivery-authority.mjs';
import * as followContracts from '../app/pc-admin/src/contracts/workbench-follow-browser-contracts.mjs';
import * as assignmentHistoryContracts from '../app/pc-admin/src/contracts/workbench-assignment-history-browser-contracts.mjs';
import * as reporterSelectionContracts from '../app/pc-admin/src/contracts/workbench-reporter-selection-browser-contracts.mjs';
import * as manualReportContracts from '../app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs';
import * as manualSelfHandlingContracts from '../app/pc-admin/src/contracts/workbench-manual-self-handling-browser-contracts.mjs';
import * as incidentDeliveryContracts from '../app/pc-admin/src/contracts/workbench-incident-delivery-browser-contracts.mjs';

const SOURCE_ROOT = resolve(process.env.TS_MIGRATION_TEST_SOURCE_ROOT ?? process.cwd(), 'app/pc-admin/src');

const CANONICAL_503_BODY = Object.freeze({
  error: Object.freeze({ code: 'WORKBENCH_STORAGE_FAILED', retryable: true }),
});

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function textResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
  });
}

type FetchStub = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface ClientModule {
  ApiError: new (status: number, code: string, requestId?: string, retryableStorage?: boolean) => Error & {
    status: number;
    code: string;
    requestId: string;
    requestIdSource: 'response' | 'local';
    retryableStorage: boolean;
  };
  UnknownCommandOutcome: new () => Error;
  RetryableStorageOutcome: new () => Error;
  RETRYABLE_STORAGE_READ_MESSAGE: string;
  isRetryableStorage503: (response: Response, body: unknown) => boolean;
  unknownCommandMessage: (error: unknown, fallback: string, action?: 'check' | 'resubmit' | 'hold' | 'undo' | 'open-item') => string;
  errorMessage: (error: unknown) => string;
  decodePrincipal: (value: unknown) => Record<string, unknown>;
  readWorkbench: <T>(path: string, signal: AbortSignal, decode: (value: unknown, response: Response) => T) => Promise<T>;
  api: {
    bootstrap: (signal: AbortSignal) => Promise<Record<string, unknown>>;
    ticketCommandContext: (ticketId: string, signal: AbortSignal) => Promise<unknown>;
    completeTicket: (ticketId: string, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
    addInternalNote: (ticketId: string, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
    selfHandle: (ticketId: string, action: string, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal, checking?: boolean) => Promise<unknown>;
    follow: (requested: { kind: string; id: string }, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
    recordSupplementDisposition: (ticketId: string, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
    submitManualReport: (command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
    saveGroupName: (ref: string, command: Record<string, unknown>, csrfToken: string | null, signal: AbortSignal) => Promise<unknown>;
  };
}

interface FeatureClients {
  client: ClientModule;
  closureApi: {
    closeIntake: (id: string, input: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  conversations: {
    send: (id: string, purpose: string, command: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  candidateApi: {
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
    detail: (id: string, signal: AbortSignal) => Promise<unknown>;
  };
  incidentApi: {
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  ownerTransferApi: {
    targets: (id: string, cursor: string | null, signal: AbortSignal) => Promise<unknown>;
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  internalNoteApi: {
    page: (id: string, cursor: string | null, signal: AbortSignal) => Promise<unknown>;
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  publicProgressApi: {
    page: (id: string, cursor: string | null, signal: AbortSignal) => Promise<unknown>;
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  incidentDeliveryApi: {
    perform: (op: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  manualSelfHandlingApi: {
    context: (signal: AbortSignal) => Promise<unknown>;
    submit: (cmd: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  reviewApi: {
    detail: (id: string, signal: AbortSignal) => Promise<unknown>;
    resolve: (id: string, cmd: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  reviewStartApi: {
    context: (id: string, signal: AbortSignal) => Promise<unknown>;
    perform: (id: string, cmd: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
  };
  webReportApi: {
    publish: (ticketId: string, input: Record<string, unknown>, csrf: string | null, signal: AbortSignal) => Promise<unknown>;
    media: (kind: string, id: string, item: Record<string, unknown>, variant: string, signal: AbortSignal) => Promise<unknown>;
  };
  attachmentApi: {
    thumbnail: (kind: string, id: string, item:{ref:string},signal: AbortSignal) => Promise<unknown>;
  };
}

function createHarness(fetchImpl: FetchStub): FeatureClients {
  const cache = new Map<string, Record<string, unknown>>();
  const externalModules: Readonly<Record<string, unknown>> = {
    'shared/workbench-search-contracts.mjs': searchContracts,
    'shared/workbench-web-report-browser-contracts.mjs': webReportContracts,
    'shared/workbench-incident-delivery-authority.mjs': deliveryAuthority,
    'app/pc-admin/src/contracts/workbench-follow-browser-contracts.mjs': followContracts,
    'app/pc-admin/src/contracts/workbench-assignment-history-browser-contracts.mjs': assignmentHistoryContracts,
    'app/pc-admin/src/contracts/workbench-reporter-selection-browser-contracts.mjs': reporterSelectionContracts,
    'app/pc-admin/src/contracts/workbench-manual-report-browser-contracts.mjs': manualReportContracts,
    'app/pc-admin/src/contracts/workbench-manual-self-handling-browser-contracts.mjs': manualSelfHandlingContracts,
    'app/pc-admin/src/contracts/workbench-incident-delivery-browser-contracts.mjs': incidentDeliveryContracts,
  };
  const repoRoot = resolve(SOURCE_ROOT, '../../..');

  function loadTs(relPath: string): unknown {
    const absPath = resolve(SOURCE_ROOT, relPath);
    const cached = cache.get(absPath);
    if (cached) return cached;
    const sourceText = readFileSync(absPath, 'utf8');
    const transpiled = transpileModule(sourceText, {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
    }).outputText;
    const moduleExports: Record<string, unknown> = {};
    cache.set(absPath, moduleExports);
    const baseDir = dirname(absPath);
    runInNewContext(transpiled, {
      exports: moduleExports,
      module: { exports: moduleExports },
      fetch: fetchImpl,
      Response,
      Headers,
      URL,
      URLSearchParams,
      AbortController,
      AbortSignal,
      DOMException,
      TextDecoder,
      TextEncoder,
      Blob,
      crypto: globalThis.crypto,
      setTimeout,
      clearTimeout,
      require: (specifier: string) => {
        if (!specifier.startsWith('.')) {
          throw new Error(`unexpected external dependency ${specifier}`);
        }
        const resolved = resolve(baseDir, specifier);
        const relFromRepo = relative(repoRoot, resolved).split(sep).join('/');
        if (Object.hasOwn(externalModules, relFromRepo)) {
          return externalModules[relFromRepo];
        }
        const tsCandidate = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
        return loadTs(relative(SOURCE_ROOT, tsCandidate));
      },
    });
    return moduleExports;
  }

  const client = loadTs('api/client.ts') as ClientModule;
  const closure = loadTs('features/closure/client.ts') as Record<string, unknown>;
  const conv = loadTs('features/conversations/client.ts') as Record<string, unknown>;
  const incident = loadTs('features/incident-candidates/client.ts') as Record<string, unknown>;
  const ownerTransfer = loadTs('features/incident-candidates/owner-transfer-client.ts') as Record<string, unknown>;
  const internalNote = loadTs('features/incident-candidates/internal-note-client.ts') as Record<string, unknown>;
  const publicProgress = loadTs('features/incident-candidates/public-progress-client.ts') as Record<string, unknown>;
  const deliveryControl = loadTs('features/incident-candidates/delivery-control-client.ts') as Record<string, unknown>;
  const selfHandling = loadTs('features/manual-report/self-handling-client.ts') as Record<string, unknown>;
  const review = loadTs('features/manual-review/client.ts') as Record<string, unknown>;
  const reviewStart = loadTs('features/manual-review/start-client.ts') as Record<string, unknown>;
  const webReport = loadTs('features/web-report/client.ts') as Record<string, unknown>;
  const attachment = loadTs('features/attachments/client.ts') as Record<string, unknown>;

  return {
    client,
    closureApi: closure.closureApi as FeatureClients['closureApi'],
    conversations: conv.conversations as FeatureClients['conversations'],
    candidateApi: incident.candidateApi as FeatureClients['candidateApi'],
    incidentApi: incident.incidentApi as FeatureClients['incidentApi'],
    ownerTransferApi: ownerTransfer.ownerTransferApi as FeatureClients['ownerTransferApi'],
    internalNoteApi: internalNote.internalNoteApi as FeatureClients['internalNoteApi'],
    publicProgressApi: publicProgress.publicProgressApi as FeatureClients['publicProgressApi'],
    incidentDeliveryApi: deliveryControl.incidentDeliveryApi as FeatureClients['incidentDeliveryApi'],
    manualSelfHandlingApi: selfHandling.manualSelfHandlingApi as FeatureClients['manualSelfHandlingApi'],
    reviewApi: review.reviewApi as FeatureClients['reviewApi'],
    reviewStartApi: reviewStart.reviewStartApi as FeatureClients['reviewStartApi'],
    webReportApi: webReport.webReportApi as FeatureClients['webReportApi'],
    attachmentApi: attachment.attachmentApi as FeatureClients['attachmentApi'],
  };
}

function minimalPrincipalPayload(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    principal_id: '11111111-1111-4111-8111-111111111111',
    display_name: '工作人员（合成）',
    roles: ['ADMIN', 'DISPATCHER', 'HANDLER'],
    csrf_token: 'synthetic-csrf-token',
    expires_epoch_ms: '1800000000000',
    authorization_revision: null,
    polling_interval_ms: 5000,
    realtime_sse_enabled: false,
    realtime_sse_available: false,
    sse_endpoint: null,
    source_group_directory_enabled: false,
    internal_notes_enabled: false,
    ticket_self_handling_enabled: false,
    ticket_conversation_self_handling_enabled: false,
    ticket_conversation_draft_recovery_enabled: false,
    ticket_staff_completion_enabled: false,
    draft_recovery_enabled: false,
    staff_completion_draft_recovery_enabled: false,
    conversation_workspace_enabled: false,
    conversation_draft_recovery_enabled: false,
    incident_candidate_workspace_enabled: false,
    incident_candidate_draft_recovery_enabled: false,
    logout_enabled: false,
    ...extra,
  };
}

test('isRetryableStorage503 matches only the exact canonical 503 storage-failure body', () => {
  const { client } = createHarness(async () => jsonResponse(200, {}));
  assert.equal(client.isRetryableStorage503(jsonResponse(503, CANONICAL_503_BODY), CANONICAL_503_BODY), true);

  const nearMisses: Array<[number, unknown]> = [
    [500, CANONICAL_503_BODY],
    [502, CANONICAL_503_BODY],
    [504, CANONICAL_503_BODY],
    [200, CANONICAL_503_BODY],
    [503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: false } }],
    [503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: 'true' } }],
    [503, { error: { code: 'WORKBENCH_AUTH_BUSY', retryable: true } }],
    [503, { error: { code: 'P2_016_STORAGE_FAILED', retryable: true } }],
    [503, { error: { code: 'WORKBENCH_STORAGE_FAILED' } }],
    [503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true, detail: 'extra（合成）' } }],
    [503, { ok: false, error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true } }],
    [503, { error: null }],
    [503, null],
    [503, []],
    [503, 'WORKBENCH_STORAGE_FAILED'],
  ];
  for (const [status, body] of nearMisses) {
    assert.equal(client.isRetryableStorage503(jsonResponse(status, body), body), false, `expected false for ${status} ${JSON.stringify(body)}`);
  }
});

test('unknownCommandMessage maps RetryableStorageOutcome to a single 稍后重试 message and keeps fallback for other outcomes', () => {
  const { client } = createHarness(async () => jsonResponse(200, {}));
  const retryable = new client.RetryableStorageOutcome();
  const preflight = new client.ApiError(503, 'WORKBENCH_STORAGE_FAILED', undefined, true);
  const plainUnknown = new client.UnknownCommandOutcome();
  const networkError = new TypeError('Failed to fetch');

  assert.ok(retryable instanceof client.UnknownCommandOutcome);
  assert.ok(!(retryable instanceof client.ApiError));

  const fallback = '结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。';
  for (const action of ['check', 'resubmit', 'hold', 'undo', 'open-item'] as const) {
    const mapped = client.unknownCommandMessage(retryable, fallback, action);
    assert.equal(client.unknownCommandMessage(preflight, fallback, action), mapped);
    assert.equal(mapped.split('稍后重试').length, 2);
    assert.ok(mapped.includes('稍后重试'), `expected 稍后重试 for ${action}: ${mapped}`);
    assert.ok(!mapped.includes('网络中断'), `must not say 网络中断 for ${action}: ${mapped}`);
    assert.ok(!mapped.includes('连接中断'), `must not say 连接中断 for ${action}: ${mapped}`);
    assert.ok(!mapped.includes('未提交成功') && !mapped.includes('没有提交'), `must not claim command did not commit for ${action}: ${mapped}`);
    assert.equal(client.unknownCommandMessage(plainUnknown, fallback, action), fallback);
    assert.equal(client.unknownCommandMessage(networkError, fallback, action), fallback);
  }
  assert.ok(client.unknownCommandMessage(retryable, fallback, 'check').includes('核对结果'));
  assert.ok(client.unknownCommandMessage(retryable, fallback, 'resubmit').includes('重新提交'));
  assert.match(client.unknownCommandMessage(retryable, fallback, 'open-item'), /打开事项.*「核对结果」/u);
});

test('command senders throw RetryableStorageOutcome on canonical 503 and preserve existing behavior on near-miss 503', async () => {
  const idA = '11111111-1111-4111-8111-111111111111';
  const idB = '22222222-2222-4222-8222-222222222222';
  const idC = '33333333-3333-4333-8333-333333333333';
  const hash64 = 'a'.repeat(64);
  const csrf = 'synthetic-csrf';
  const signal = new AbortController().signal;

  const modes: Array<{
    name: string;
    respond: () => Response;
    expectRetryable: boolean;
  }> = [
    { name: 'canonical 503', respond: () => jsonResponse(503, CANONICAL_503_BODY), expectRetryable: true },
    { name: 'mixed-case JSON with parameters', respond: () => jsonResponse(503, CANONICAL_503_BODY, { 'content-type': 'Application/JSON; charset=UTF-8' }), expectRetryable: true },
    { name: 'JSONP with canonical bytes', respond: () => jsonResponse(503, CANONICAL_503_BODY, { 'content-type': 'application/jsonp' }), expectRetryable: false },
    { name: 'near-miss retryable:false', respond: () => jsonResponse(503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: false } }), expectRetryable: false },
    { name: 'near-miss different code', respond: () => jsonResponse(503, { error: { code: 'WORKBENCH_AUTH_BUSY', retryable: true } }), expectRetryable: false },
    { name: 'near-miss missing retryable', respond: () => jsonResponse(503, { error: { code: 'WORKBENCH_STORAGE_FAILED' } }), expectRetryable: false },
    { name: 'near-miss extra field on error', respond: () => jsonResponse(503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true, extra: 1 } }), expectRetryable: false },
    { name: 'near-miss extra top-level field', respond: () => jsonResponse(503, { ok: false, error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true } }), expectRetryable: false },
    { name: 'near-miss non-JSON 503', respond: () => textResponse(503, JSON.stringify(CANONICAL_503_BODY)), expectRetryable: false },
    { name: 'near-miss status 500', respond: () => jsonResponse(500, CANONICAL_503_BODY), expectRetryable: false },
  ];

  for (const mode of modes) {
    const h = createHarness(async () => mode.respond());
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['api.completeTicket', () => h.client.api.completeTicket(idA, {
        client_command_id: idB, expected_version: 2, reason_code: 'STAFF_COMPLETED',
        handling_cycle_id: idC, internal_process: '内部排查（合成）', external_summary: '已恢复（合成）', external_summary_confirmed: true,
      }, csrf, signal)],
      ['api.addInternalNote', () => h.client.api.addInternalNote(idA, {
        client_command_id: idB, expected_version: 2, note: '内部备注（合成）',
      }, csrf, signal)],
      ['api.selfHandle', () => h.client.api.selfHandle(idA, 'take-and-start', {
        client_command_id: idB, expected_version: 2, reason_code: 'WORKBENCH_SELF_HANDLING', resolver_team_id: 'PILOT_IT',
      }, csrf, signal)],
      ['api.follow', () => h.client.api.follow({ kind: 'ticket', id: idA }, {
        client_command_id: idB, canonical_item: { kind: 'ticket', id: idA }, expected_follow_version: '1', following: true,
      }, csrf, signal)],
      ['api.recordSupplementDisposition', () => h.client.api.recordSupplementDisposition(idA, {
        client_command_id: idB, action: 'RECORD_DISPOSITION', source_ref: 'channel:1', revision: '1', disposition_note: '已跟进（合成）', mark_followed_up: true,
      }, csrf, signal)],
      ['api.submitManualReport', () => h.client.api.submitManualReport({
        schema_version: 1, client_command_id: idB, source: 'PHONE', description: '打印故障（合成）',
        location: { text: null, unknown: true },
        reporter: { verification: 'UNVERIFIED', name: '报修人（合成）', contact: '联系方式（合成）', department: null },
      }, csrf, signal)],
      ['api.saveGroupName', () => h.client.api.saveGroupName('grp-1', {
        client_command_id: idB, expected_row_version: '1', display_name: '急诊群（合成）',
      }, csrf, signal)],
      ['closureApi.closeIntake', () => h.closureApi.closeIntake(idA, {
        client_command_id: idB, expected_version: 1, reason_code: 'OTHER', note: '测试关闭（合成）',
      }, csrf, signal)],
      ['conversations.send', () => h.conversations.send(idA, 'messages', {
        client_command_id: idB, expected_row_version: 1, text: '你好（合成）',
      }, csrf, signal)],
      ['candidateApi.perform', () => h.candidateApi.perform({
        candidateId: idA, action: 'START_REVIEW', body: { client_command_id: idB, expected_row_version: '1', reason_code: 'OPERATOR_REVIEWED' },
      }, csrf, signal)],
      ['incidentApi.perform', () => h.incidentApi.perform({
        incidentId: idA, action: 'START_INVESTIGATING', body: { client_command_id: idB, expected_row_version: '1', reason_code: 'OPERATOR_REVIEWED' },
      }, csrf, signal)],
      ['ownerTransferApi.perform', () => h.ownerTransferApi.perform({
        incidentId: idA, body: {
          client_command_id: idB, expected_row_version: '1', reason_code: 'OPERATOR_REVIEWED',
          owner_principal_id: idC, owner_team_id: 'PILOT_IT',
        },
      }, csrf, signal)],
      ['internalNoteApi.perform', () => h.internalNoteApi.perform({
        incidentId: idA, body: {
          client_command_id: idB, expected_row_version: '1', reason_code: 'WORKBENCH_INTERNAL_DISPOSITION',
          audience: 'INTERNAL', text: '内部处置（合成）',
        },
      }, csrf, signal)],
      ['publicProgressApi.perform', () => h.publicProgressApi.perform({
        incidentId: idA, body: {
          client_command_id: idB, expected_row_version: '1', reason_code: 'WORKBENCH_PUBLIC_PROGRESS',
          summary: '正在排查（合成）', preview_confirmed: true,
        },
      }, csrf, signal)],
      ['incidentDeliveryApi.perform', () => h.incidentDeliveryApi.perform({
        incidentId: idA, deliveryId: idC, purpose: 'INCIDENT_LIFECYCLE', action: 'RETRY',
        body: {
          client_command_id: idB, expected_row_version: '1', expected_status: 'DEAD_LETTER', expected_side_effect_state: 'NOT_ATTEMPTED', expected_delivery_attempt_count: 1,
          reason_code: 'OPERATOR_CONFIRMED_NOT_ATTEMPTED',
        },
      }, csrf, signal)],
      ['manualSelfHandlingApi.submit', () => h.manualSelfHandlingApi.submit({
        client_command_id: idB,
      }, csrf, signal)],
      ['reviewApi.resolve', () => h.reviewApi.resolve(idA, {
        client_command_id: idB, expected_row_version: '1', resolution_code: 'CONFIRM_TICKET_ELIGIBLE', resolution_reason_code: 'HUMAN_CONFIRMED',
      }, csrf, signal)],
      ['reviewStartApi.perform', () => h.reviewStartApi.perform(idA, {
        client_command_id: idB, expected_row_version: '1', expected_material_basis: hash64,
        resolution_code: 'CONFIRM_TICKET_ELIGIBLE', resolution_reason_code: 'HUMAN_CONFIRMED',
        expected_ticket: null, resolver_team_id: 'PILOT_IT', communication_choice: 'RETAIN_CURRENT', sessions: [],
      }, csrf, signal)],
      ['webReportApi.publish', () => h.webReportApi.publish(idA, {
        client_command_id: idB, expected_version: 2, summary: '排查中（合成）', estimated_at: null,
      }, csrf, signal)],
    ];

    for (const [label, invoke] of calls) {
      let caught: unknown = null;
      try {
        await invoke();
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof h.client.UnknownCommandOutcome, `${mode.name} ${label}: expected UnknownCommandOutcome, got ${String(caught)}`);
      assert.equal(
        caught instanceof h.client.RetryableStorageOutcome,
        mode.expectRetryable,
        `${mode.name} ${label}: expected RetryableStorageOutcome=${String(mode.expectRetryable)}`,
      );
      assert.ok(!(caught instanceof h.client.ApiError), `${mode.name} ${label}: command must not throw ApiError on 5xx`);
    }
  }
});

test('read paths map canonical 503 to ApiError(retryableStorage=true) -> 服务暂时繁忙，请稍后重试。 and keep near-miss 503 unchanged', async () => {
  const idA = '11111111-1111-4111-8111-111111111111';
  const signal = new AbortController().signal;

  let mediaType = 'application/json';
  const hCanonical = createHarness(async () => jsonResponse(503, CANONICAL_503_BODY, { 'content-type': mediaType, 'x-request-id': 'req-s2b4-1' }));
  const readCalls: Array<[string, () => Promise<unknown>]> = [
    ['api.bootstrap', () => hCanonical.client.api.bootstrap(signal)],
    ['api.ticketCommandContext', () => hCanonical.client.api.ticketCommandContext(idA, signal)],
    ['candidateApi.detail', () => hCanonical.candidateApi.detail(idA, signal)],
    ['ownerTransferApi.targets', () => hCanonical.ownerTransferApi.targets(idA, null, signal)],
    ['internalNoteApi.page', () => hCanonical.internalNoteApi.page(idA, null, signal)],
    ['publicProgressApi.page', () => hCanonical.publicProgressApi.page(idA, null, signal)],
    ['manualSelfHandlingApi.context', () => hCanonical.manualSelfHandlingApi.context(signal)],
    ['reviewApi.detail', () => hCanonical.reviewApi.detail(idA, signal)],
    ['reviewStartApi.context', () => hCanonical.reviewStartApi.context(idA, signal)],
    ['webReportApi.media', () => hCanonical.webReportApi.media('ticket', idA, {
      media_ref: 'm1', mime_type: 'image/png', byte_size: 100, playback_status: 'READY', playback_mime_type: 'image/png',
    }, 'ORIGINAL', signal)],
    ['attachmentApi.thumbnail', () => hCanonical.attachmentApi.thumbnail('ticket', idA, {ref:idA}, signal)],
  ];

  for (mediaType of ['application/json', 'Application/JSON; charset=UTF-8', 'application/jsonp']) {
    for (const [label, invoke] of readCalls) {
      await assert.rejects(invoke(), (error: unknown) => {
        if (mediaType === 'application/jsonp' && label === 'reviewStartApi.context') {
          assert.ok(error instanceof hCanonical.client.UnknownCommandOutcome, label);
          assert.ok(!(error instanceof hCanonical.client.RetryableStorageOutcome), label);
          return true;
        }
        assert.ok(error instanceof hCanonical.client.ApiError, label);
        assert.equal(error.status, 503, label);
        if (mediaType === 'application/jsonp') {
          assert.equal(error.retryableStorage, false, label);
          assert.notEqual(hCanonical.client.errorMessage(error), '服务暂时繁忙，请稍后重试。', label);
        } else {
          assert.equal(error.code, 'WORKBENCH_STORAGE_FAILED', label);
          assert.equal(error.retryableStorage, true, label);
          assert.equal(hCanonical.client.errorMessage(error), '服务暂时繁忙，请稍后重试。', label);
        }
        return true;
      }, label + ' ' + mediaType);
    }
  }

  // Near-miss 503 (retryable: false) and non-JSON 503 must NOT trigger retryableStorage=true.
  for (const responseFactory of [
    () => jsonResponse(503, { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: false } }),
    () => jsonResponse(503, { error: { code: 'WORKBENCH_AUTH_BUSY', retryable: true } }),
    () => textResponse(503, JSON.stringify(CANONICAL_503_BODY)),
  ]) {
    const hNear = createHarness(async () => responseFactory());
    let caught: unknown = null;
    try {
      await hNear.client.api.ticketCommandContext(idA, signal);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof hNear.client.ApiError);
    assert.equal(caught.retryableStorage, false);
    assert.notEqual(hNear.client.errorMessage(caught), '服务暂时繁忙，请稍后重试。');
  }
});

test('a noncanonical mixed-case 503 preserves the original media refusal and a legacy JSONP ledger refusal stays definitive（合成）', async () => {
  let mediaType = 'Application/JSON; charset=UTF-8';
  const refusal = {ok: false, replayed: true, error: {code: 'P2_016_VERSION_CONFLICT', retryable: false}};
  const {client} = createHarness(async () => jsonResponse(503, refusal, {'content-type': mediaType}));
  const signal = new AbortController().signal;
  const ticketId = '11111111-1111-4111-8111-111111111111';
  const command = {client_command_id: '22222222-2222-4222-8222-222222222222', expected_version: 1, note: '核对媒体类型（合成）'};
  const send = () => client.api.addInternalNote(ticketId, command, null, signal);
  await assert.rejects(client.api.bootstrap(signal), (error: unknown) =>
    error instanceof client.ApiError && error.status === 503 && error.code === 'INVALID_RESPONSE' && !error.retryableStorage);
  await assert.rejects(send(), (error: unknown) =>
    error instanceof client.UnknownCommandOutcome && !(error instanceof client.RetryableStorageOutcome));
  mediaType = 'application/jsonp';
  await assert.rejects(send(), (error: unknown) =>
    error instanceof client.ApiError && error.status === 503 && error.code === refusal.error.code && !error.retryableStorage);
});

test('decodePrincipal requires a lowercase hex login_ref or explicit null（合成）', () => {
  const { client } = createHarness(async () => jsonResponse(200, {}));
  const validHex = '0123456789abcdef'.repeat(4);

  const withRef = client.decodePrincipal(minimalPrincipalPayload({ login_ref: validHex }));
  assert.equal(withRef.login_ref, validHex);

  const withNull = client.decodePrincipal(minimalPrincipalPayload({ login_ref: null }));
  assert.equal(withNull.login_ref, null);

  assert.throws(() => client.decodePrincipal(minimalPrincipalPayload()),
    (error: unknown) => error instanceof client.ApiError && error.status === 502 && error.code === 'INVALID_RESPONSE');

  const invalidRefs: unknown[] = [
    '11111111-1111-4111-8111-111111111111',
    'A'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    '',
    12345,
    {},
    ['a'.repeat(64)],
  ];
  for (const bad of invalidRefs) {
    assert.throws(
      () => client.decodePrincipal(minimalPrincipalPayload({ login_ref: bad })),
      (error: unknown) => error instanceof client.ApiError && error.status === 502 && error.code === 'INVALID_RESPONSE',
      `expected INVALID_RESPONSE for login_ref=${JSON.stringify(bad)}`,
    );
  }
});

test('#280 direct reads repeat an explicit retryable scope drift once, never a write or a true denial',async()=>{
  const signal=new AbortController().signal;
  const changed={error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:true}};
  for(const path of ['/api/workbench/search?q=abc','/api/lifecycle/bootstrap','/api/tickets/example','/api/workbench/items/ticket/example']){
    let calls=0;
    const {client}=createHarness(async()=>++calls===1?jsonResponse(403,changed):jsonResponse(200,{latest:true}));
    assert.deepEqual(await client.readWorkbench(path,signal,value=>value),{latest:true});
    assert.equal(calls,2);
  }
  for(const status of [401,403,404]){
    let calls=0;
    const {client}=createHarness(async()=>++calls===1?jsonResponse(403,changed):jsonResponse(status,{error:{code:'P2_016_FORBIDDEN'}}));
    await assert.rejects(client.readWorkbench('/api/workbench/search',signal,value=>value),{status});
    assert.equal(calls,2);
  }
  let drift=0;
  const {client}=createHarness(async()=>{drift++;return jsonResponse(403,changed);});
  await assert.rejects(client.readWorkbench('/api/workbench/search',signal,value=>value),{status:409,code:'SCOPE_REFRESH_REQUIRED'});
  assert.equal(drift,2);
  const denied=createHarness(async()=>jsonResponse(403,{error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:false}}));
  await assert.rejects(denied.client.readWorkbench('/api/tickets/example',signal,value=>value),{status:403,code:'AUTHORIZATION_REJECTED'});
});
