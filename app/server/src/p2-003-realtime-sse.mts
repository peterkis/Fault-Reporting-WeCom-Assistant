import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RealtimeAuthorization, RealtimeFallbackReason, RealtimeFallbackStrategy, RealtimePublicEventView, RealtimeErrorCode } from '../../../contracts/conversation_realtime_contracts.js';
import type { PostgresPool } from './platform/postgres-pool.mjs';
type RawRecord = Readonly<Record<string, unknown>>;
type Callable = (...args: unknown[]) => unknown;
type Listener = (event: string, listener: (() => unknown) | null) => unknown;
type SseCode = (typeof REALTIME_SSE_ERROR_CODES)[keyof typeof REALTIME_SSE_ERROR_CODES];
interface FallbackOptions { reason?: RealtimeFallbackReason | undefined; strategy?: RealtimeFallbackStrategy | undefined; pollAfterMs?: number | undefined; latestEventId?: string | null; retentionFloorEventId?: string | null }
interface ReplayRequest { streamName: string; signal?: AbortSignal }
interface ReplayListRequest extends ReplayRequest { afterEventId: string; limit: number; authorization: NormalizedAuthorization }
type NormalizedAuthorization = RealtimeAuthorization & { readonly allowed_system_ticket_ids?: readonly string[] };
export interface RealtimeReplayStore {
  getRealtimeReplayWindow?: (options: ReplayRequest & { pool?: unknown }) => unknown | Promise<unknown>;
  getReplayWindow?: (options: ReplayRequest & { pool?: unknown }) => unknown | Promise<unknown>;
  replayWindow?: (options: ReplayRequest & { pool?: unknown }) => unknown | Promise<unknown>;
  listAuthorizedRealtimeEvents?: (options: ReplayListRequest & { pool?: unknown }) => unknown | Promise<unknown>;
  listAuthorizedEvents?: (options: ReplayListRequest & { pool?: unknown }) => unknown | Promise<unknown>;
  listRealtimeEvents?: (options: ReplayListRequest & { pool?: unknown }) => unknown | Promise<unknown>;
}
export interface RealtimeSseOptions<P = unknown> {
  enabled?: boolean; refreshAuthorization?: boolean; pool?: PostgresPool; eventStore?: RealtimeReplayStore;
  authenticate?: (request: IncomingMessage) => P | null | Promise<P | null>;
  authorize?: (principal: P, options: { request: IncomingMessage; scope: string }) => unknown | Promise<unknown>;
  wakeupHub?: ReturnType<typeof createRealtimeWakeupHub>;
  maxClients?: number; heartbeatMs?: number; recoveryPollMs?: number; replayBatchSize?: number; maxWritableBufferBytes?: number; drainTimeoutMs?: number;
  onMetric?: (metric: RawRecord) => unknown; recordMetric?: (metric: RawRecord) => unknown;
  setIntervalFn?: typeof setInterval; clearIntervalFn?: typeof clearInterval;
  setTimeoutFn?: typeof setTimeout; clearTimeoutFn?: typeof clearTimeout; queueMicrotaskFn?: typeof queueMicrotask;
  /** Clock for the ADR-0057 per-connection activity hint throttle only. */
  nowFn?: () => number;
}
type Metrics = ReturnType<typeof createMetrics>;
type Configuration = ReturnType<typeof normalizeHandlerConfiguration>;
interface StreamState {
  request: IncomingMessage; response: ServerResponse; principal: unknown; authorization: NormalizedAuthorization;
  configuration: Configuration; metrics: Metrics; lease: unknown; resolveClosed: () => void;
  responseOff: Listener | null; requestOff: Listener | null; abortController: AbortController;
  activitySignature: string | null; activityPrimed: boolean; activityHintAt: number | null;
  scanCursor: string | null; closed: boolean; streaming: boolean; running: boolean; scheduled: boolean; eventsDue: boolean; heartbeatDue: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | null; recoveryTimer: ReturnType<typeof setInterval> | null;
  heartbeatTimerActive: boolean; recoveryTimerActive: boolean; onResponseClose: (() => void) | null; onRequestAborted: (() => void) | null; cancelDrain: (() => void) | null;
}
export interface RealtimeSseHandler {
  (request: IncomingMessage, response: ServerResponse): Promise<void>;
  handle: RealtimeSseHandler; close(): Promise<Readonly<Metrics>>; getMetrics(): Readonly<Metrics>; metrics(): Readonly<Metrics>;
  setWorkbenchActivity?(hook: ((authContext: unknown) => Promise<string | null>) | null): void;
  /** Card 31: accounts with an open workbench stream, or whose last stream closed within the grace period. */
  onlinePrincipals?(): readonly string[];
  setOnlineChange?(callback: (() => void) | null): void;
  wakeup(): unknown; notify(): unknown; disconnectPrincipal(principalId: string): Readonly<{ disconnected_count: number }>;
  wakeupHub: unknown; hubSnapshot(): unknown;
}
import { types as utilTypes } from 'node:util';

import * as realtimeEventLog from './p2-003-realtime-event-log.mjs';
import {RealtimeScopeUnavailable} from './p2-006-workbench-authorization.mjs';
import { WorkbenchError } from './p2-006-workbench-query.mjs';
import { isNonProxyInstance, isTransientStorageFailure } from './platform/transient-storage-failure.mjs';

const MAX_POSTGRES_BIGINT = '9223372036854775807';
const REALTIME_PATH = '/api/realtime/events';
const REALTIME_SCOPE = 'workbench';
const ACTIVITY_HINT_INTERVAL_MS = 1_000;
const REALTIME_STREAM_NAME = 'CONVERSATION_WORKBENCH';
const SAFE_JSON_MAX_BYTES = realtimeEventLog.REALTIME_SAFE_JSON_LIMITS.maximum_canonical_bytes;

export const REALTIME_SSE_EVENT_TYPES = realtimeEventLog.REALTIME_EVENT_TYPES;

export const REALTIME_SSE_AGGREGATE_TYPES = realtimeEventLog.REALTIME_AGGREGATE_TYPES;

export const REALTIME_SSE_DEFAULTS = Object.freeze({
  maxClients: 32,
  heartbeatMs: 20_000,
  recoveryPollMs: 5_000,
  replayBatchSize: 50,
  maxWritableBufferBytes: 65_536,
  drainTimeoutMs: 5_000,
});

export const REALTIME_SSE_ERROR_CODES = Object.freeze({
  disabled: 'CONVERSATION_REALTIME_DISABLED',
  eventInvalid: 'CONVERSATION_REALTIME_EVENT_INVALID',
  cursorInvalid: 'CONVERSATION_REALTIME_CURSOR_INVALID',
  cursorAhead: 'CONVERSATION_REALTIME_CURSOR_AHEAD',
  replayGap: 'CONVERSATION_REALTIME_REPLAY_GAP',
  unauthenticated: 'CONVERSATION_REALTIME_UNAUTHENTICATED',
  forbidden: 'CONVERSATION_REALTIME_FORBIDDEN',
  capacityReached: 'CONVERSATION_REALTIME_CAPACITY_REACHED',
  slowClient: 'CONVERSATION_REALTIME_SLOW_CLIENT',
  storageFailed: 'CONVERSATION_REALTIME_STORAGE_FAILED',
});

const ERROR_CODE_SET: ReadonlySet<string> = new Set(Object.values(REALTIME_SSE_ERROR_CODES));
const FALLBACK_REASONS = new Set([
  'SSE_DISABLED',
  'CAPACITY_REACHED',
  'REPLAY_GAP',
  'TEMPORARY_UNAVAILABLE',
]);
const FALLBACK_STRATEGIES = new Set([
  'REFETCH_CONVERSATION_LIST_AND_TIMELINE',
  'POLL_UNTIL_SSE_AVAILABLE',
]);

export class RealtimeSseError extends Error {
  declare readonly code: SseCode;
  constructor(code: unknown) {
    const stableCode = ERROR_CODE_SET.has(code as string)
      ? code as SseCode
      : REALTIME_SSE_ERROR_CODES.eventInvalid;
    super(stableCode);
    this.name = 'RealtimeSseError';
    this.code = stableCode as SseCode;
  }
}

function isSseTemporaryUnavailable(error: unknown): boolean {
  if (isNonProxyInstance(error, WorkbenchError)) {
    return error.status === 503;
  }
  if (isNonProxyInstance(error, RealtimeSseError)) {
    return error.code === REALTIME_SSE_ERROR_CODES.storageFailed;
  }
  return isTransientStorageFailure(error);
}

function fail(code: SseCode): never {
  throw new RealtimeSseError(code);
}

function isPlainRecord(value: unknown): value is RawRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  try {
    if (utilTypes.isProxy(value)) {
      return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function ownData(value: unknown, key: string): unknown {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : undefined;
  } catch {
    return undefined;
  }
}

function methodOf(value: unknown, names: readonly string[]): Callable | null {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return null;
  }
  for (const name of names) {
    try {
      let current = value;
      for (let depth = 0; current !== null && depth < 8; depth += 1) {
        if (utilTypes.isProxy(current)) {
          return null;
        }
        const descriptor = Object.getOwnPropertyDescriptor(current, name);
        if (descriptor !== undefined) {
          return Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'function'
            ? descriptor.value
            : null;
        }
        current = Object.getPrototypeOf(current);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function boundedInteger(value: unknown, fallback: number, { minimum = 1, maximum }: { minimum?: number; maximum?: number } = {}) {
  const candidate = value === undefined ? fallback : value;
  if (
    !Number.isSafeInteger(candidate)
    || (candidate as number) < minimum
    || (candidate as number) > (maximum as number)
  ) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  return candidate as number;
}

function compareCanonicalBigints(left: string, right: string) {
  if (left.length !== right.length) {
    return left.length < right.length ? -1 : 1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalEventId(value: unknown, code: SseCode = REALTIME_SSE_ERROR_CODES.cursorInvalid) {
  if (
    typeof value !== 'string'
    || !/^(0|[1-9][0-9]*)$/u.test(value)
    || value.length > MAX_POSTGRES_BIGINT.length
    || (value.length === MAX_POSTGRES_BIGINT.length && value > MAX_POSTGRES_BIGINT)
  ) {
    fail(code);
  }
  return value;
}

export function parseRealtimeLastEventId(value: unknown) {
  if (value === undefined || value === null) {
    return null;
  }
  if (Array.isArray(value)) {
    fail(REALTIME_SSE_ERROR_CODES.cursorInvalid);
  }
  return canonicalEventId(value);
}

export const parseLastEventId = parseRealtimeLastEventId;

export function normalizeRealtimeAuthorization(value: unknown) {
  if (!isPlainRecord(value)) {
    fail(REALTIME_SSE_ERROR_CODES.forbidden);
  }
  let descriptors: Record<string, PropertyDescriptor>;
  try {
    descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    const allowedKeys = new Set([
      'allowed_session_ids',
      'allowedSessionIds',
      'allowed_thread_ids',
      'allowed_system_ticket_ids',
      'allowedSystemTicketIds',
      'allowedThreadIds',
      'allow_system_events',
      'allowSystemEvents',
      'allow_restricted_admin',
      'allowRestrictedAdmin',
    ]);
    if (
      keys.some((key) => typeof key !== 'string' || !allowedKeys.has(key))
      || keys.some((key) => {
        const descriptor = descriptors[key as string] as PropertyDescriptor;
        return !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true;
      })
    ) {
      fail(REALTIME_SSE_ERROR_CODES.forbidden);
    }
  } catch (error) {
    if (error instanceof RealtimeSseError) {
      throw error;
    }
    fail(REALTIME_SSE_ERROR_CODES.forbidden);
  }

  function aliasedValue(snakeName: string, camelName: string) {
    const hasSnake = Object.hasOwn(descriptors, snakeName);
    const hasCamel = Object.hasOwn(descriptors, camelName);
    if (hasSnake && hasCamel) {
      fail(REALTIME_SSE_ERROR_CODES.forbidden);
    }
    return hasSnake
      ? (descriptors[snakeName] as PropertyDescriptor).value
      : hasCamel
        ? (descriptors[camelName] as PropertyDescriptor).value
        : undefined;
  }

  try {
    return realtimeEventLog.normalizeRealtimeAuthorization({
      allowed_session_ids: aliasedValue('allowed_session_ids', 'allowedSessionIds'),
      allowed_thread_ids: aliasedValue('allowed_thread_ids', 'allowedThreadIds'),
      allowed_system_ticket_ids: aliasedValue('allowed_system_ticket_ids', 'allowedSystemTicketIds'),
      allow_system_events: aliasedValue('allow_system_events', 'allowSystemEvents'),
      allow_restricted_admin: aliasedValue('allow_restricted_admin', 'allowRestrictedAdmin'),
    });
  } catch {
    fail(REALTIME_SSE_ERROR_CODES.forbidden);
  }
}

export function buildRealtimeFallback({
  reason,
  pollAfterMs,
  strategy,
  latestEventId = null,
  retentionFloorEventId = null,
}: FallbackOptions = {}) {
  if (!FALLBACK_REASONS.has(reason as string) || !FALLBACK_STRATEGIES.has(strategy as string)) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  const normalizedPollAfterMs = boundedInteger(
    pollAfterMs,
    REALTIME_SSE_DEFAULTS.recoveryPollMs,
    { minimum: 1_000, maximum: 300_000 },
  );
  return Object.freeze({
    fallback_required: true,
    reason,
    poll_after_ms: normalizedPollAfterMs,
    strategy,
    latest_event_id: latestEventId === null ? null : canonicalEventId(latestEventId),
    retention_floor_event_id: retentionFloorEventId === null
      ? null
      : canonicalEventId(retentionFloorEventId),
  });
}

function publicEventView(value: unknown) {
  if (!isPlainRecord(value)) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  let event;
  try {
    event = realtimeEventLog.publicRealtimeEventFromRow({
      event_id: ownData(value, 'event_id') ?? ownData(value, 'eventId'),
      event_type: ownData(value, 'event_type') ?? ownData(value, 'eventType'),
      aggregate_type: ownData(value, 'aggregate_type') ?? ownData(value, 'aggregateType'),
      aggregate_id: ownData(value, 'aggregate_id') ?? ownData(value, 'aggregateId'),
      aggregate_version: ownData(value, 'aggregate_version')
        ?? ownData(value, 'aggregateVersion')
        ?? null,
      visibility_scope: ownData(value, 'visibility_scope')
        ?? ownData(value, 'visibilityScope'),
      payload: ownData(value, 'payload'),
      occurred_at: ownData(value, 'occurred_at') ?? ownData(value, 'occurredAt'),
      created_at: ownData(value, 'created_at') ?? ownData(value, 'createdAt'),
    });
  } catch {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  const canonicalPayload = JSON.stringify(event.payload);
  if (Buffer.byteLength(canonicalPayload, 'utf8') > SAFE_JSON_MAX_BYTES) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  return event;
}

export function encodeRealtimeSseEvent(value: unknown) {
  const event = publicEventView(value);
  const data = JSON.stringify(event);
  if (/[\r\n]/u.test(data)) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  return `id: ${event.event_id}\nevent: ${event.event_type}\ndata: ${data}\n\n`;
}

export const encodeRealtimeSseFrame = encodeRealtimeSseEvent;

export function encodeRealtimeHeartbeat() {
  return ': heartbeat\n\n';
}

export const encodeRealtimeSseHeartbeat = encodeRealtimeHeartbeat;

export function createRealtimeWakeupHub({ maxClients = REALTIME_SSE_DEFAULTS.maxClients }: { maxClients?: number } = {}) {
  const configuredMaxClients = boundedInteger(
    maxClients,
    REALTIME_SSE_DEFAULTS.maxClients,
    { maximum: REALTIME_SSE_DEFAULTS.maxClients },
  );
  const subscribers = new Map<number, () => unknown>();
  let nextSubscriberId = 1;
  let peakClients = 0;
  let closed = false;

  function trySubscribe(onWakeup: unknown) {
    if (closed || typeof onWakeup !== 'function' || subscribers.size >= configuredMaxClients) {
      return null;
    }
    const subscriberId = nextSubscriberId;
    nextSubscriberId += 1;
    subscribers.set(subscriberId, onWakeup as () => unknown);
    peakClients = Math.max(peakClients, subscribers.size);
    let released = false;
    return Object.freeze({
      release() {
        if (!released) {
          released = true;
          subscribers.delete(subscriberId);
        }
      },
    });
  }

  function subscribe(onWakeup: unknown) {
    const lease = trySubscribe(onWakeup);
    if (lease === null) {
      fail(REALTIME_SSE_ERROR_CODES.capacityReached);
    }
    return lease;
  }

  function wakeup() {
    if (closed) {
      return Object.freeze({ notified_count: 0, active_clients: 0 });
    }
    let notified = 0;
    for (const listener of [...subscribers.values()]) {
      try {
        listener();
        notified += 1;
      } catch {
        // A wakeup is an optimization. One faulty subscriber cannot block peers.
      }
    }
    return Object.freeze({ notified_count: notified, active_clients: subscribers.size });
  }

  function snapshot() {
    return Object.freeze({
      max_clients: configuredMaxClients,
      active_clients: subscribers.size,
      peak_clients: peakClients,
      closed,
    });
  }

  function close() {
    closed = true;
    subscribers.clear();
    return snapshot();
  }

  return Object.freeze({
    maxClients: configuredMaxClients,
    trySubscribe,
    subscribe,
    wakeup,
    notify: wakeup,
    publish: wakeup,
    snapshot,
    close,
  });
}

function stableErrorCode(error: unknown, fallback: SseCode = REALTIME_SSE_ERROR_CODES.storageFailed): SseCode {
  if (error instanceof RealtimeSseError && ERROR_CODE_SET.has(error.code)) {
    return error.code;
  }
  try {
    if (
      error === null
      || (typeof error !== 'object' && typeof error !== 'function')
      || utilTypes.isProxy(error)
    ) {
      return fallback;
    }
    let current = error;
    for (let depth = 0; current !== null && depth < 8; depth += 1) {
      if (utilTypes.isProxy(current)) {
        return fallback;
      }
      const descriptor = Object.getOwnPropertyDescriptor(current, 'code');
      if (descriptor !== undefined) {
        const code = Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
        return typeof code === 'string' && ERROR_CODE_SET.has(code) ? code as SseCode : fallback;
      }
      current = Object.getPrototypeOf(current);
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function errorEnvelope(code: string, { retryable = false, fallback = undefined }: { retryable?: boolean; fallback?: ReturnType<typeof buildRealtimeFallback> } = {}) {
  const body: { ok: boolean; error: Readonly<{ code: string; retryable: boolean }>; fallback?: ReturnType<typeof buildRealtimeFallback> } = {
    ok: false,
    error: Object.freeze({ code, retryable }),
  };
  if (fallback !== undefined) {
    body.fallback = fallback;
  }
  return Object.freeze(body);
}

function writeJsonResponse(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  try {
    if (response.destroyed || response.writableEnded || response.headersSent) {
      return false;
    }
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    });
    response.end(JSON.stringify(body));
    return true;
  } catch {
    try {
      response.destroy();
    } catch {
      // The peer is already gone.
    }
    return false;
  }
}

function writeErrorResponse(response: ServerResponse, status: number, code: SseCode, retryable = false, headers: Record<string, string> = {}) {
  return writeJsonResponse(response, status, errorEnvelope(code, { retryable }), headers);
}

function writeFallbackResponse(response: ServerResponse, {
  status,
  code,
  reason,
  strategy,
  pollAfterMs,
  latestEventId = null,
  retentionFloorEventId = null,
}: FallbackOptions & { status: number; code: SseCode }) {
  const fallback = buildRealtimeFallback({
    reason,
    pollAfterMs,
    strategy,
    latestEventId,
    retentionFloorEventId,
  });
  return writeJsonResponse(
    response,
    status,
    errorEnvelope(code, { retryable: status >= 500, fallback }),
  );
}

function normalizeReplayWindow(value: unknown) {
  if (!isPlainRecord(value)) {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  const retentionFloorEventId = canonicalEventId(
    ownData(value, 'retention_floor_event_id')
      ?? ownData(value, 'retentionFloorEventId')
      ?? '0',
    REALTIME_SSE_ERROR_CODES.storageFailed,
  );
  const highWatermarkEventId = canonicalEventId(
    ownData(value, 'high_watermark_event_id')
      ?? ownData(value, 'highWatermarkEventId')
      ?? ownData(value, 'event_id')
      ?? retentionFloorEventId,
    REALTIME_SSE_ERROR_CODES.storageFailed,
  );
  if (compareCanonicalBigints(highWatermarkEventId, retentionFloorEventId) < 0) {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  return Object.freeze({
    retention_floor_event_id: retentionFloorEventId,
    high_watermark_event_id: highWatermarkEventId,
  });
}

function normalizeReplayPage(value: unknown, afterEventId: string, limit: number) {
  if (!isPlainRecord(value)) {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  const rawEvents = ownData(value, 'events');
  if (!Array.isArray(rawEvents) || rawEvents.length > limit) {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  const events = [];
  let previousEventId = afterEventId;
  for (const rawEvent of rawEvents) {
    const event = publicEventView(rawEvent);
    if (compareCanonicalBigints(event.event_id, previousEventId) <= 0) {
      fail(REALTIME_SSE_ERROR_CODES.storageFailed);
    }
    previousEventId = event.event_id;
    events.push(event);
  }
  let nextAfterEventId: unknown = ownData(value, 'next_after_event_id')
    ?? ownData(value, 'nextAfterEventId')
    ?? (events.at(-1)?.event_id ?? afterEventId);
  nextAfterEventId = canonicalEventId(
    nextAfterEventId,
    REALTIME_SSE_ERROR_CODES.storageFailed,
  );
  if (
    compareCanonicalBigints(nextAfterEventId as string, afterEventId) < 0
    || (events.length > 0 && compareCanonicalBigints(nextAfterEventId as string, (events.at(-1) as RealtimePublicEventView).event_id) < 0)
  ) {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  const floor = ownData(value, 'retention_floor_event_id')
    ?? ownData(value, 'retentionFloorEventId')
    ?? null;
  if (
    floor !== null
    && compareCanonicalBigints(
      afterEventId,
      canonicalEventId(floor, REALTIME_SSE_ERROR_CODES.storageFailed),
    ) < 0
  ) {
    fail(REALTIME_SSE_ERROR_CODES.replayGap);
  }
  return Object.freeze({
    events: Object.freeze(events),
    next_after_event_id: nextAfterEventId as string,
  });
}

function createReplayReader({ eventStore, pool }: { eventStore: unknown; pool: unknown }) {
  const store = eventStore ?? realtimeEventLog;
  const getWindow = methodOf(store, [
    'getRealtimeReplayWindow',
    'getReplayWindow',
    'replayWindow',
  ]) ?? methodOf(realtimeEventLog, ['getRealtimeReplayWindow']);
  const listEvents = methodOf(store, [
    'listAuthorizedRealtimeEvents',
    'listAuthorizedEvents',
    'listRealtimeEvents',
  ]) ?? methodOf(realtimeEventLog, ['listAuthorizedRealtimeEvents']);
  if (typeof getWindow !== 'function' || typeof listEvents !== 'function') {
    fail(REALTIME_SSE_ERROR_CODES.storageFailed);
  }
  return Object.freeze({
    async getWindow({ streamName, signal }: ReplayRequest) {
      try {
        const value = await getWindow.call(store, { pool, streamName, signal });
        return normalizeReplayWindow(value);
      } catch (error) {
        throw new RealtimeSseError(stableErrorCode(error));
      }
    },
    async listEvents({ streamName, afterEventId, limit, authorization, signal }: ReplayListRequest) {
      try {
        const value = await listEvents.call(store, {
          pool,
          streamName,
          afterEventId,
          limit,
          authorization,
          signal,
        });
        return normalizeReplayPage(value, afterEventId, limit);
      } catch (error) {
        throw new RealtimeSseError(stableErrorCode(error));
      }
    },
  });
}

function safeWritableLength(response: ServerResponse) {
  try {
    const length = response.writableLength;
    return Number.isSafeInteger(length) && length >= 0 ? length : 0;
  } catch {
    return 0;
  }
}

function listenerMethod(target: unknown, name: string): Listener | null {
  const method = methodOf(target, [name]);
  return typeof method === 'function' ? method.bind(target) as Listener : null;
}

function connectionIsClosed(request: IncomingMessage, response: ServerResponse) {
  try {
    return request?.aborted === true
      || request?.destroyed === true
      || response?.destroyed === true
      || response?.writableEnded === true;
  } catch {
    return true;
  }
}

function ignoreFailure(operation: () => unknown) {
  try {
    operation();
  } catch {
    // Cleanup and observability paths must remain failure-isolated.
  }
}

function waitForDrain(state: StreamState): Promise<boolean> {
  const { response, configuration, metrics } = state;
  const once = listenerMethod(response, 'once');
  const off = listenerMethod(response, 'off') ?? listenerMethod(response, 'removeListener');
  if (once === null || off === null) {
    return Promise.reject(new RealtimeSseError(REALTIME_SSE_ERROR_CODES.slowClient));
  }
  metrics.active_drain_waiters += 1;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timerActive = false;
    const settle = (outcome: boolean, error?: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timerActive) {
        timerActive = false;
        ignoreFailure(() => configuration.clearTimeoutFn(timer));
      }
      ignoreFailure(() => off('drain', onDrain));
      ignoreFailure(() => off('close', onClose));
      ignoreFailure(() => off('error', onClose));
      metrics.active_drain_waiters -= 1;
      state.cancelDrain = null;
      if (error) {
        reject(error);
      } else {
        resolve(outcome);
      }
    };
    const onDrain = () => settle(true);
    const onClose = () => settle(false);
    state.cancelDrain = () => settle(false);
    try {
      once('drain', onDrain);
      if (settled) return;
      once('close', onClose);
      if (settled) return;
      once('error', onClose);
      if (settled) return;
      timer = configuration.setTimeoutFn(
        () => settle(false, new RealtimeSseError(REALTIME_SSE_ERROR_CODES.slowClient)),
        configuration.drainTimeoutMs,
      );
      timerActive = true;
      if (settled) {
        timerActive = false;
        ignoreFailure(() => configuration.clearTimeoutFn(timer));
        return;
      }
      const unref = methodOf(timer, ['unref']);
      if (unref) {
        ignoreFailure(() => unref.call(timer));
      }
    } catch {
      settle(false, new RealtimeSseError(REALTIME_SSE_ERROR_CODES.slowClient));
    }
  });
}

async function writeSseFrame(state: StreamState, frame: string) {
  if (
    state.closed
    || state.response.destroyed
    || state.response.writableEnded
  ) {
    return false;
  }
  let accepted;
  try {
    accepted = state.response.write(frame);
  } catch {
    return false;
  }
  const writableLength = safeWritableLength(state.response);
  state.metrics.max_writable_length = Math.max(
    state.metrics.max_writable_length,
    writableLength,
  );
  if (writableLength > state.configuration.maxWritableBufferBytes) {
    throw new RealtimeSseError(REALTIME_SSE_ERROR_CODES.slowClient);
  }
  if (accepted !== false) {
    return true;
  }
  const drained = await waitForDrain(state);
  if (!drained || state.closed) {
    return false;
  }
  const afterDrainLength = safeWritableLength(state.response);
  state.metrics.max_writable_length = Math.max(
    state.metrics.max_writable_length,
    afterDrainLength,
  );
  if (afterDrainLength > state.configuration.maxWritableBufferBytes) {
    throw new RealtimeSseError(REALTIME_SSE_ERROR_CODES.slowClient);
  }
  return true;
}

function createMetrics(maxClients: number) {
  return {
    max_clients: maxClients,
    active_clients: 0,
    peak_clients: 0,
    accepted_client_count: 0,
    capacity_rejection_count: 0,
    replay_query_batch_count: 0,
    delivered_event_count: 0,
    heartbeat_count: 0,
    max_writable_length: 0,
    slow_client_disconnect_count: 0,
    storage_disconnect_count: 0,
    active_heartbeat_timers: 0,
    active_recovery_timers: 0,
    active_drain_waiters: 0,
    open_streams: 0,
  };
}

function frozenMetrics(metrics: Metrics) {
  return Object.freeze({
    max_clients: metrics.max_clients,
    active_clients: metrics.active_clients,
    peak_clients: metrics.peak_clients,
    accepted_client_count: metrics.accepted_client_count,
    capacity_rejection_count: metrics.capacity_rejection_count,
    replay_query_batch_count: metrics.replay_query_batch_count,
    delivered_event_count: metrics.delivered_event_count,
    heartbeat_count: metrics.heartbeat_count,
    max_writable_length: metrics.max_writable_length,
    slow_client_disconnect_count: metrics.slow_client_disconnect_count,
    storage_disconnect_count: metrics.storage_disconnect_count,
    active_heartbeat_timers: metrics.active_heartbeat_timers,
    active_recovery_timers: metrics.active_recovery_timers,
    active_drain_waiters: metrics.active_drain_waiters,
    open_streams: metrics.open_streams,
  });
}

function safeMetric(onMetric: unknown, event: string, metrics: Metrics, errorCode: SseCode | null = null) {
  if (typeof onMetric !== 'function') {
    return;
  }
  try {
    onMetric(Object.freeze({
      event,
      error_code: errorCode,
      ...frozenMetrics(metrics),
    }));
  } catch {
    // Operational metrics cannot affect a realtime stream.
  }
}

function timerFunction<T extends (...args: never[]) => unknown>(options: unknown, key: string, fallback: T): T {
  const candidate = ownData(options, key);
  if (candidate === undefined) {
    return fallback;
  }
  if (typeof candidate !== 'function') {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  return candidate as T;
}

function normalizeHandlerConfiguration(options: unknown) {
  if (!isPlainRecord(options)) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  const enabled = ownData(options, 'enabled') ?? false;
  const refreshAuthorization = ownData(options, 'refreshAuthorization') ?? false;
  if (typeof enabled !== 'boolean' || typeof refreshAuthorization !== 'boolean') {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  return Object.freeze({
    enabled,
    refreshAuthorization,
    maxClients: boundedInteger(
      ownData(options, 'maxClients'),
      REALTIME_SSE_DEFAULTS.maxClients,
      { maximum: REALTIME_SSE_DEFAULTS.maxClients },
    ),
    heartbeatMs: boundedInteger(
      ownData(options, 'heartbeatMs'),
      REALTIME_SSE_DEFAULTS.heartbeatMs,
      { maximum: 300_000 },
    ),
    recoveryPollMs: boundedInteger(
      ownData(options, 'recoveryPollMs'),
      REALTIME_SSE_DEFAULTS.recoveryPollMs,
      { maximum: 300_000 },
    ),
    replayBatchSize: boundedInteger(
      ownData(options, 'replayBatchSize'),
      REALTIME_SSE_DEFAULTS.replayBatchSize,
      { maximum: 200 },
    ),
    maxWritableBufferBytes: boundedInteger(
      ownData(options, 'maxWritableBufferBytes'),
      REALTIME_SSE_DEFAULTS.maxWritableBufferBytes,
      { maximum: 1_048_576 },
    ),
    drainTimeoutMs: boundedInteger(
      ownData(options, 'drainTimeoutMs'),
      REALTIME_SSE_DEFAULTS.drainTimeoutMs,
      { maximum: 300_000 },
    ),
    setIntervalFn: timerFunction(options, 'setIntervalFn', setInterval),
    clearIntervalFn: timerFunction(options, 'clearIntervalFn', clearInterval),
    setTimeoutFn: timerFunction(options, 'setTimeoutFn', setTimeout),
    clearTimeoutFn: timerFunction(options, 'clearTimeoutFn', clearTimeout),
    queueMicrotaskFn: timerFunction(options, 'queueMicrotaskFn', queueMicrotask),
    nowFn: timerFunction(options, 'nowFn', Date.now),
  });
}

function requestHeader(request: IncomingMessage, name: string) {
  try {
    const headers = request.headers;
    if (headers === null || typeof headers !== 'object' || utilTypes.isProxy(headers)) {
      return undefined;
    }
    const descriptor = Object.getOwnPropertyDescriptor(headers, name);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : undefined;
  } catch {
    return undefined;
  }
}

function principalIsPresent(value: unknown) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && !utilTypes.isProxy(value);
}

function configureSseHeaders(response: ServerResponse) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof response.flushHeaders === 'function') {
    response.flushHeaders();
  }
}

/** Card 31 O2: matches the presence lease (15 s). */
export const ONLINE_GRACE_MS = 15000;

export function createRealtimeSseHandler<P = unknown>(options: RealtimeSseOptions<P> = {}): RealtimeSseHandler {
  let activityHook: ((authContext: unknown) => Promise<string | null>) | null = null;
  const configuration = normalizeHandlerConfiguration(options);
  const pool = ownData(options, 'pool');
  const eventStore = ownData(options, 'eventStore');
  const authenticate = ownData(options, 'authenticate');
  const authorize = ownData(options, 'authorize');
  const suppliedHub = ownData(options, 'wakeupHub');
  const onMetric = ownData(options, 'onMetric') ?? ownData(options, 'recordMetric') ?? null;
  if (
    authenticate !== undefined && typeof authenticate !== 'function'
    || authorize !== undefined && typeof authorize !== 'function'
    || onMetric !== null && typeof onMetric !== 'function'
  ) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  const authenticateRequest = authenticate as RealtimeSseOptions["authenticate"] ?? (async () => null);
  const authorizePrincipal = authorize as RealtimeSseOptions["authorize"] ?? (async () => null);
  const wakeupHub = suppliedHub ?? createRealtimeWakeupHub({
    maxClients: configuration.maxClients,
  });
  const ownsWakeupHub = suppliedHub === undefined;
  const hubTrySubscribe = methodOf(wakeupHub, ['trySubscribe']);
  const hubWakeup = methodOf(wakeupHub, ['wakeup', 'notify', 'publish']);
  const hubSnapshot = methodOf(wakeupHub, ['snapshot']);
  const hubClose = methodOf(wakeupHub, ['close']);
  const hubMaximum = ownData(wakeupHub, 'maxClients')
    ?? ownData(wakeupHub, 'max_clients')
    ?? methodOf(wakeupHub, ['getMaxClients'])?.call(wakeupHub);
  if (
    typeof hubTrySubscribe !== 'function'
    || typeof hubWakeup !== 'function'
    || hubMaximum !== configuration.maxClients
  ) {
    fail(REALTIME_SSE_ERROR_CODES.eventInvalid);
  }
  const replayReader = configuration.enabled
    ? createReplayReader({ eventStore, pool })
    : null;
  const metrics = createMetrics(configuration.maxClients);
  const streams = new Set<StreamState>();
  // Card 31 O1/O2: an account is online while it has an open stream, and for ONLINE_GRACE_MS after its last stream
  // closes, so a reload or short drop does not flicker. The grace is judged when read; no timer is created.
  const online = new Map<string, { open: number; closedAt: number | null }>();
  let onlineChange: (() => void) | null = null;
  const onlinePrincipalId = (authContext: unknown) => {
    const value = authContext && typeof authContext === 'object' ? Object.getOwnPropertyDescriptor(authContext, 'principal_id')?.value : undefined;
    return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : null;
  };
  const inGrace = (entry: { open: number; closedAt: number | null }, now: number) => entry.open > 0 || entry.closedAt !== null && now - entry.closedAt < ONLINE_GRACE_MS;
  function onlineOpened(state: StreamState) {
    const id = onlinePrincipalId(state.principal);
    if (!id) return;
    const now = configuration.nowFn(), entry = online.get(id), was = entry ? inGrace(entry, now) : false;
    if (entry) { entry.open += 1; entry.closedAt = null; } else online.set(id, { open: 1, closedAt: null });
    if (!was) ignoreFailure(() => onlineChange?.());
  }
  function onlineClosed(state: StreamState) {
    const id = onlinePrincipalId(state.principal), entry = id ? online.get(id) : undefined;
    if (!entry) return;
    entry.open = Math.max(0, entry.open - 1);
    if (entry.open === 0) entry.closedAt = configuration.nowFn();
  }
  function onlinePrincipals(): readonly string[] {
    const now = configuration.nowFn(), result: string[] = [];
    for (const [id, entry] of online) { if (inGrace(entry, now)) result.push(id); else online.delete(id); }
    return Object.freeze(result);
  }
  let handlerClosed = false;

  function getMetrics() {
    return frozenMetrics(metrics);
  }

  function emitMetric(event: string, errorCode: SseCode | null = null) {
    safeMetric(onMetric, event, metrics, errorCode);
  }

  function cleanupStream(state: StreamState, { destroy = false, errorCode = null }: { destroy?: boolean; errorCode?: SseCode | null } = {}) {
    if (state.closed) {
      return;
    }
    state.closed = true;
    state.streaming = false;
    ignoreFailure(() => state.abortController.abort());
    if (state.cancelDrain) {
      ignoreFailure(() => (state.cancelDrain as () => void)());
    }
    if (state.heartbeatTimerActive) {
      state.heartbeatTimerActive = false;
      metrics.active_heartbeat_timers -= 1;
      ignoreFailure(() => configuration.clearIntervalFn(state.heartbeatTimer as ReturnType<typeof setInterval>));
    }
    if (state.recoveryTimerActive) {
      state.recoveryTimerActive = false;
      metrics.active_recovery_timers -= 1;
      ignoreFailure(() => configuration.clearIntervalFn(state.recoveryTimer as ReturnType<typeof setInterval>));
    }
    if (state.responseOff) {
      ignoreFailure(() => (state.responseOff as Listener)('close', state.onResponseClose));
      ignoreFailure(() => (state.responseOff as Listener)('error', state.onResponseClose));
    }
    if (state.requestOff) {
      ignoreFailure(() => (state.requestOff as Listener)('aborted', state.onRequestAborted));
    }
    const release = methodOf(state.lease, ['release']);
    if (release) {
      ignoreFailure(() => release.call(state.lease));
    }
    if (streams.has(state)) onlineClosed(state);
    streams.delete(state);
    metrics.active_clients -= 1;
    metrics.open_streams -= 1;
    if (destroy) {
      ignoreFailure(() => {
        if (!state.response.destroyed) {
          state.response.destroy();
        }
      });
    }
    ignoreFailure(() => state.resolveClosed());
    emitMetric('realtime_client_closed', errorCode);
  }

  async function replayAvailable(state: StreamState) {
    if (state.configuration.refreshAuthorization) {
      try {
        state.authorization = normalizeRealtimeAuthorization(await authorizePrincipal(state.principal, {
          request: state.request,
          scope: REALTIME_SCOPE,
        }));
      } catch (error) {
        if (error instanceof RealtimeSseError) throw error;
        throw new RealtimeSseError(REALTIME_SSE_ERROR_CODES.storageFailed);
      }
    }
    while (!state.closed) {
      const afterEventId = state.scanCursor as string;
      const page = await (replayReader as NonNullable<typeof replayReader>).listEvents({
        streamName: REALTIME_STREAM_NAME,
        afterEventId,
        limit: configuration.replayBatchSize,
        authorization: state.authorization,
        signal: state.abortController.signal,
      });
      metrics.replay_query_batch_count += 1;
      if (state.closed) {
        return;
      }
      for (const event of page.events) {
        if (
          event.visibility_scope === 'RESTRICTED_ADMIN'
          && state.authorization.allow_restricted_admin !== true
        ) {
          throw new RealtimeSseError(REALTIME_SSE_ERROR_CODES.storageFailed);
        }
        const written = await writeSseFrame(state, encodeRealtimeSseEvent(event));
        if (!written) {
          cleanupStream(state);
          return;
        }
        metrics.delivered_event_count += 1;
      }
      if (compareCanonicalBigints(page.next_after_event_id, afterEventId) <= 0) {
        return;
      }
      state.scanCursor = page.next_after_event_id;
    }
  }

  async function pump(state: StreamState) {
    if (state.running || state.closed) {
      return;
    }
    state.running = true;
    try {
      while (!state.closed && (state.eventsDue || state.heartbeatDue)) {
        if (state.eventsDue) {
          state.eventsDue = false;
          await replayAvailable(state);
          if (!state.closed && activityHook) {
            const signature = await activityHook(state.principal);
            // ADR-0057 A3: the first observation primes the connection; later changes emit at most one
            // contentless hint per second. A throttled change keeps the old signature so the next
            // existing wakeup/recovery pass delivers it; no extra timer is created.
            const at = configuration.nowFn();
            const throttled = state.activityHintAt !== null && at - state.activityHintAt < ACTIVITY_HINT_INTERVAL_MS;
            const changed = state.activityPrimed && signature !== state.activitySignature && signature !== null;
            if (!state.closed && changed && !throttled) {
              if (!await writeSseFrame(state, 'event: workbench.activity.changed\ndata: {"schema_version":1}\n\n')) { cleanupStream(state); return; }
              state.activityHintAt = at;
            }
            if (!changed || !throttled) {
              state.activityPrimed = true;
              state.activitySignature = signature;
            }
          }
        }
        if (!state.closed && state.heartbeatDue) {
          state.heartbeatDue = false;
          const written = await writeSseFrame(state, encodeRealtimeHeartbeat());
          if (!written) {
            cleanupStream(state);
            return;
          }
          metrics.heartbeat_count += 1;
        }
      }
    } finally {
      state.running = false;
    }
  }

  function handlePumpFailure(state: StreamState, error: unknown) {
    if (state.closed) {
      return;
    }
    const code = stableErrorCode(error);
    if (code === REALTIME_SSE_ERROR_CODES.slowClient) {
      metrics.slow_client_disconnect_count += 1;
    } else {
      metrics.storage_disconnect_count += 1;
    }
    cleanupStream(state, { destroy: true, errorCode: code });
  }

  function schedulePump(state: StreamState) {
    if (state.closed || !state.streaming || state.scheduled || state.running) {
      return;
    }
    state.scheduled = true;
    try {
      configuration.queueMicrotaskFn(() => {
        state.scheduled = false;
        void pump(state).catch((error) => handlePumpFailure(state, error));
      });
    } catch (error) {
      state.scheduled = false;
      handlePumpFailure(state, error);
    }
  }

  function startStreamTimers(state: StreamState) {
    state.heartbeatTimer = configuration.setIntervalFn(() => {
      if (!state.closed) {
        state.heartbeatDue = true;
        schedulePump(state);
      }
    }, configuration.heartbeatMs);
    state.heartbeatTimerActive = true;
    metrics.active_heartbeat_timers += 1;
    const heartbeatUnref = methodOf(state.heartbeatTimer, ['unref']);
    if (heartbeatUnref) {
      ignoreFailure(() => heartbeatUnref.call(state.heartbeatTimer));
    }
    state.recoveryTimer = configuration.setIntervalFn(() => {
      if (!state.closed) {
        state.eventsDue = true;
        schedulePump(state);
      }
    }, configuration.recoveryPollMs);
    state.recoveryTimerActive = true;
    metrics.active_recovery_timers += 1;
    const recoveryUnref = methodOf(state.recoveryTimer, ['unref']);
    if (recoveryUnref) {
      ignoreFailure(() => recoveryUnref.call(state.recoveryTimer));
    }
  }

  async function serveRealtime(request: IncomingMessage, response: ServerResponse, url: URL) {
    let disconnectedDuringAuthorization = connectionIsClosed(request, response);
    const onEarlyDisconnect = () => {
      disconnectedDuringAuthorization = true;
    };
    const earlyResponseOff = listenerMethod(response, 'off')
      ?? listenerMethod(response, 'removeListener');
    const earlyRequestOff = listenerMethod(request, 'off')
      ?? listenerMethod(request, 'removeListener');
    listenerMethod(response, 'once')?.('close', onEarlyDisconnect);
    listenerMethod(response, 'once')?.('error', onEarlyDisconnect);
    listenerMethod(request, 'once')?.('aborted', onEarlyDisconnect);
    const stopEarlyDisconnectWatch = () => {
      if (earlyResponseOff) {
        ignoreFailure(() => earlyResponseOff('close', onEarlyDisconnect));
        ignoreFailure(() => earlyResponseOff('error', onEarlyDisconnect));
      }
      if (earlyRequestOff) {
        ignoreFailure(() => earlyRequestOff('aborted', onEarlyDisconnect));
      }
    };
    const authorizationConnectionClosed = () => (
      disconnectedDuringAuthorization || connectionIsClosed(request, response)
    );

    let principal;
    try {
      principal = await authenticateRequest(request);
    } catch (error) {
      if (authorizationConnectionClosed()) {
        stopEarlyDisconnectWatch();
        return;
      }
      if (isSseTemporaryUnavailable(error)) {
        stopEarlyDisconnectWatch();
        writeFallbackResponse(response, {
          status: 503,
          code: REALTIME_SSE_ERROR_CODES.storageFailed,
          reason: 'TEMPORARY_UNAVAILABLE',
          strategy: 'POLL_UNTIL_SSE_AVAILABLE',
          pollAfterMs: Math.max(1000, configuration.recoveryPollMs),
        });
        return;
      }
      principal = null;
    }
    if (authorizationConnectionClosed()) {
      stopEarlyDisconnectWatch();
      return;
    }
    if (!principalIsPresent(principal)) {
      stopEarlyDisconnectWatch();
      writeErrorResponse(response, 401, REALTIME_SSE_ERROR_CODES.unauthenticated);
      return;
    }
    const scopes = url.searchParams.getAll('scope');
    if (scopes.length > 1 || (scopes.length === 1 && scopes[0] !== REALTIME_SCOPE)) {
      stopEarlyDisconnectWatch();
      writeErrorResponse(response, 400, REALTIME_SSE_ERROR_CODES.eventInvalid);
      return;
    }
    let authorization;
    try {
      authorization = normalizeRealtimeAuthorization(await authorizePrincipal(principal, {
        request,
        scope: REALTIME_SCOPE,
      }));
    } catch (error) {
      if (authorizationConnectionClosed()) {
        stopEarlyDisconnectWatch();
        return;
      }
      stopEarlyDisconnectWatch();
      if(error instanceof RealtimeScopeUnavailable || isSseTemporaryUnavailable(error)){
        writeFallbackResponse(response,{status:503,code:REALTIME_SSE_ERROR_CODES.storageFailed,reason:'TEMPORARY_UNAVAILABLE',strategy:'POLL_UNTIL_SSE_AVAILABLE',pollAfterMs:Math.max(1000,configuration.recoveryPollMs)});
        return;
      }
      writeErrorResponse(response, 403, REALTIME_SSE_ERROR_CODES.forbidden);
      return;
    }
    if (authorizationConnectionClosed()) {
      stopEarlyDisconnectWatch();
      return;
    }
    stopEarlyDisconnectWatch();
    let requestedCursor;
    try {
      requestedCursor = parseRealtimeLastEventId(requestHeader(request, 'last-event-id'));
    } catch {
      writeErrorResponse(response, 400, REALTIME_SSE_ERROR_CODES.cursorInvalid);
      return;
    }
    const fallbackPollMs = Math.max(1_000, configuration.recoveryPollMs);
    if (!configuration.enabled || handlerClosed) {
      writeFallbackResponse(response, {
        status: 503,
        code: REALTIME_SSE_ERROR_CODES.disabled,
        reason: 'SSE_DISABLED',
        strategy: 'POLL_UNTIL_SSE_AVAILABLE',
        pollAfterMs: fallbackPollMs,
      });
      return;
    }

    if (connectionIsClosed(request, response)) {
      return;
    }

    let state: StreamState | undefined;
    const lease = (hubTrySubscribe as Callable).call(wakeupHub, () => {
      if (state && !state.closed) {
        state.eventsDue = true;
        schedulePump(state);
      }
    });
    if (lease === null) {
      metrics.capacity_rejection_count += 1;
      emitMetric('realtime_capacity_reached', REALTIME_SSE_ERROR_CODES.capacityReached);
      writeFallbackResponse(response, {
        status: 503,
        code: REALTIME_SSE_ERROR_CODES.capacityReached,
        reason: 'CAPACITY_REACHED',
        strategy: 'POLL_UNTIL_SSE_AVAILABLE',
        pollAfterMs: fallbackPollMs,
      });
      return;
    }
    let resolveClosed: unknown;
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const responseOff = listenerMethod(response, 'off')
      ?? listenerMethod(response, 'removeListener');
    const requestOff = listenerMethod(request, 'off')
      ?? listenerMethod(request, 'removeListener');
    state = {
      request,
      response,
      principal,
      authorization,
      configuration,
      metrics,
      lease,
      resolveClosed,
      responseOff,
      requestOff,
      abortController: new AbortController(),
      activitySignature: null,
      activityPrimed: false,
      activityHintAt: null,
      scanCursor: requestedCursor,
      closed: false,
      streaming: false,
      running: false,
      scheduled: false,
      eventsDue: true,
      heartbeatDue: false,
      heartbeatTimer: null,
      recoveryTimer: null,
      heartbeatTimerActive: false,
      recoveryTimerActive: false,
      onResponseClose: null,
      onRequestAborted: null,
      cancelDrain: null,
    } as StreamState;
    state.onResponseClose = () => cleanupStream(state);
    state.onRequestAborted = () => cleanupStream(state, { destroy: true });
    listenerMethod(response, 'once')?.('close', state.onResponseClose);
    listenerMethod(response, 'once')?.('error', state.onResponseClose);
    listenerMethod(request, 'once')?.('aborted', state.onRequestAborted);
    streams.add(state);
    onlineOpened(state);
    metrics.active_clients += 1;
    metrics.open_streams += 1;
    metrics.accepted_client_count += 1;
    metrics.peak_clients = Math.max(metrics.peak_clients, metrics.active_clients);

    let window;
    try {
      window = await (replayReader as NonNullable<typeof replayReader>).getWindow({
        streamName: REALTIME_STREAM_NAME,
        signal: state.abortController.signal,
      });
    } catch {
      writeFallbackResponse(response, {
        status: 503,
        code: REALTIME_SSE_ERROR_CODES.storageFailed,
        reason: 'TEMPORARY_UNAVAILABLE',
        strategy: 'POLL_UNTIL_SSE_AVAILABLE',
        pollAfterMs: fallbackPollMs,
      });
      cleanupStream(state, { errorCode: REALTIME_SSE_ERROR_CODES.storageFailed });
      return;
    }
    if (state.closed) {
      return;
    }
    const cursor = requestedCursor ?? window.retention_floor_event_id;
    if (compareCanonicalBigints(cursor, window.high_watermark_event_id) > 0) {
      writeErrorResponse(response, 409, REALTIME_SSE_ERROR_CODES.cursorAhead);
      cleanupStream(state, { errorCode: REALTIME_SSE_ERROR_CODES.cursorAhead });
      return;
    }
    if (compareCanonicalBigints(cursor, window.retention_floor_event_id) < 0) {
      writeFallbackResponse(response, {
        status: 410,
        code: REALTIME_SSE_ERROR_CODES.replayGap,
        reason: 'REPLAY_GAP',
        strategy: 'REFETCH_CONVERSATION_LIST_AND_TIMELINE',
        pollAfterMs: fallbackPollMs,
        latestEventId: window.high_watermark_event_id,
        retentionFloorEventId: window.retention_floor_event_id,
      });
      cleanupStream(state, { errorCode: REALTIME_SSE_ERROR_CODES.replayGap });
      return;
    }
    state.scanCursor = cursor;
    try {
      configureSseHeaders(response);
      state.streaming = true;
      startStreamTimers(state);
      emitMetric('realtime_client_opened');
      schedulePump(state);
    } catch {
      cleanupStream(state, { destroy: true, errorCode: REALTIME_SSE_ERROR_CODES.storageFailed });
      return;
    }
    await closedPromise;
  }

  async function handler(request: IncomingMessage, response: ServerResponse) {
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      writeErrorResponse(response, 400, REALTIME_SSE_ERROR_CODES.eventInvalid);
      return;
    }
    if (url.pathname !== REALTIME_PATH) {
      writeJsonResponse(response, 404, errorEnvelope('NOT_FOUND'));
      return;
    }
    if (request.method !== 'GET') {
      writeErrorResponse(
        response,
        405,
        REALTIME_SSE_ERROR_CODES.eventInvalid,
        false,
        { allow: 'GET' },
      );
      return;
    }
    try {
      await serveRealtime(request, response, url);
    } catch {
      if (!response.headersSent) {
        writeFallbackResponse(response, {
          status: 503,
          code: REALTIME_SSE_ERROR_CODES.storageFailed,
          reason: 'TEMPORARY_UNAVAILABLE',
          strategy: 'POLL_UNTIL_SSE_AVAILABLE',
          pollAfterMs: Math.max(1_000, configuration.recoveryPollMs),
        });
      } else {
        try {
          response.destroy();
        } catch {
          // The connection already ended.
        }
      }
    }
  }

  async function close() {
    handlerClosed = true;
    activityHook = null;
    for (const state of [...streams]) {
      cleanupStream(state, { destroy: true });
    }
    if (ownsWakeupHub && hubClose) {
      ignoreFailure(() => hubClose.call(wakeupHub));
    }
    return getMetrics();
  }

  function wakeup() {
    return (hubWakeup as Callable).call(wakeupHub);
  }

  function disconnectPrincipal(principalId: unknown) {
    if (typeof principalId !== 'string' || principalId.length < 1 || principalId.length > 128) {
      throw new TypeError('Realtime SSE principal disconnect configuration is invalid.');
    }
    let disconnectedCount = 0;
    for (const state of [...streams]) {
      let candidate = null;
      try {
        const descriptor = Object.getOwnPropertyDescriptor(state.principal, 'principal_id');
        candidate = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : null;
      } catch { candidate = null; }
      if (candidate !== principalId) continue;
      cleanupStream(state, { destroy: true });
      disconnectedCount += 1;
    }
    return Object.freeze({ disconnected_count: disconnectedCount });
  }

  Object.defineProperties(handler, {
    handle: { value: handler, enumerable: true },
    close: { value: close, enumerable: true },
    getMetrics: { value: getMetrics, enumerable: true },
    metrics: { value: getMetrics, enumerable: true },
    wakeup: { value: wakeup, enumerable: true },
    notify: { value: wakeup, enumerable: true },
    disconnectPrincipal: { value: disconnectPrincipal, enumerable: true },
    setWorkbenchActivity: { value: (hook: ((authContext: unknown) => Promise<string | null>) | null) => { activityHook = hook; }, enumerable: true },
    onlinePrincipals: { value: onlinePrincipals, enumerable: true },
    setOnlineChange: { value: (callback: (() => void) | null) => { onlineChange = callback; }, enumerable: true },
    wakeupHub: { value: wakeupHub, enumerable: true },
    hubSnapshot: {
      value: () => (hubSnapshot ? hubSnapshot.call(wakeupHub) : null),
      enumerable: true,
    },
  });
  return Object.freeze(handler) as RealtimeSseHandler;
}
