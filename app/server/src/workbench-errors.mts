import type { WorkbenchStorageFailureCode } from '../../../contracts/web01_workbench_contracts.js';
import type { PostgresQueryRow, PostgresTransaction } from './platform/postgres-pool.mjs';

export const WORKBENCH_ERROR_CODES = Object.freeze({
  disabled: 'WORKBENCH_DISABLED', unauthenticated: 'WORKBENCH_UNAUTHENTICATED', authExpired: 'WORKBENCH_AUTH_EXPIRED',
  forbidden: 'WORKBENCH_FORBIDDEN', notFound: 'WORKBENCH_NOT_FOUND', csrfInvalid: 'WORKBENCH_CSRF_INVALID',
  authStateInvalid: 'WORKBENCH_AUTH_STATE_INVALID', authFailed: 'WORKBENCH_AUTH_FAILED', authNotReady: 'WORKBENCH_AUTH_NOT_READY',
  authBusy: 'WORKBENCH_AUTH_BUSY',
  authRateLimited: 'WORKBENCH_AUTH_RATE_LIMITED',
  originInvalid: 'WORKBENCH_ORIGIN_INVALID', contentTypeInvalid: 'WORKBENCH_CONTENT_TYPE_INVALID',
  requestTooLarge: 'WORKBENCH_REQUEST_TOO_LARGE', requestInvalid: 'WORKBENCH_REQUEST_INVALID',
  cursorInvalid: 'WORKBENCH_CURSOR_INVALID', pageLimitInvalid: 'WORKBENCH_PAGE_LIMIT_INVALID',
  versionConflict: 'WORKBENCH_VERSION_CONFLICT', idempotencyMismatch: 'WORKBENCH_IDEMPOTENCY_MISMATCH',
  attachmentNotAvailable: 'WORKBENCH_ATTACHMENT_NOT_AVAILABLE', incidentNotAvailable: 'WORKBENCH_INCIDENT_NOT_AVAILABLE',
  externalSendDisabled: 'WORKBENCH_EXTERNAL_SEND_DISABLED',
  deliveryRetryForbidden: 'WORKBENCH_DELIVERY_RETRY_FORBIDDEN',
  deliveryReconciliationRequired: 'WORKBENCH_DELIVERY_RECONCILIATION_REQUIRED',
  sseUnavailable: 'WORKBENCH_SSE_UNAVAILABLE', storageFailed: 'WORKBENCH_STORAGE_FAILED' satisfies WorkbenchStorageFailureCode,
  readIndexGap: 'P2_006_READ_INDEX_GAP',
});

export class WorkbenchError extends Error {
  declare code: string;
  declare status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.name = 'WorkbenchError';
    this.code = code;
    this.status = status;
  }
}

const classifiedStorageFailures = new WeakSet<object>();

// Only failures from a storage operation can bypass a command's business receipt.
export class WorkbenchStorageError extends WorkbenchError {
  constructor() {
    super(WORKBENCH_ERROR_CODES.storageFailed, 503);
    classifiedStorageFailures.add(this);
  }
}

export function isWorkbenchStorageUnavailable(error: unknown): error is WorkbenchError {
  return error instanceof WorkbenchError && error.status === 503 && error.code === WORKBENCH_ERROR_CODES.storageFailed;
}

export async function workbenchStorage<T>(operation: () => Promise<T> | T): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof WorkbenchStorageError) throw error;
    if (error instanceof WorkbenchError && !isWorkbenchStorageUnavailable(error)) throw error;
    throw new WorkbenchStorageError();
  }
}

export function workbenchQuery<Row extends PostgresQueryRow = Record<string, unknown>>(
  db: PostgresTransaction, sql: string, values?: unknown[],
) {
  return workbenchStorage(() => db.query<Row>(sql, values));
}

/** A query-only view for projections and nested reads using the same connection. */
export function workbenchReader(db: PostgresTransaction): PostgresTransaction {
  return { query: (sql, values) => workbenchQuery(db, sql, values) };
}

// Nested domain ports inspect SQLSTATE for specific business outcomes (for example
// a duplicate command). Keep that exception intact until it leaves the operation.
const queryFailures = new WeakSet<object>();

export interface WorkbenchConnection extends PostgresTransaction { release(destroy?: boolean): void }
export interface WorkbenchConnectionPool { connect(): Promise<WorkbenchConnection> }

export async function workbenchTransaction<T>(
  pool: WorkbenchConnectionPool, run: (tx: PostgresTransaction) => Promise<T>,
  transact: (pool: WorkbenchConnectionPool, run: (tx: PostgresTransaction) => Promise<T>) => Promise<T>,
): Promise<T> {
  const connectionPool = {
    async connect(): Promise<WorkbenchConnection> {
      const client = await workbenchStorage(() => pool.connect());
      return {
        async query<Row extends PostgresQueryRow>(sql: string, values?: unknown[]) {
          try { return await client.query<Row>(sql, values); }
          catch (error) {
            if (error instanceof WorkbenchError) throw error;
            if (!error || typeof error !== 'object') throw new WorkbenchStorageError();
            queryFailures.add(error);
            throw error;
          }
        },
        release: destroy => client.release(destroy),
      };
    },
  };
  try { return await transact(connectionPool, run); }
  catch (error) { rethrowWorkbenchStorageFailure(error); throw error; }
}

export function rethrowWorkbenchStorageFailure(error: unknown): void {
  if (!error || typeof error !== 'object') return;
  if (classifiedStorageFailures.has(error)) throw error;
  if (queryFailures.has(error)) throw new WorkbenchStorageError();
}

/** A delegated port may return the public storage error without the local transaction tag. */
export function rethrowWorkbenchPortStorageFailure(error: unknown): void {
  rethrowWorkbenchStorageFailure(error);
  if (error instanceof Error && 'code' in error && error.code === WORKBENCH_ERROR_CODES.storageFailed
    && 'status' in error && error.status === 503) throw new WorkbenchStorageError();
}

export function workbenchHttpFailure(error: unknown) {
  const status = error instanceof WorkbenchError ? error.status : 500;
  const code = error instanceof WorkbenchError ? error.code : WORKBENCH_ERROR_CODES.storageFailed;
  return { status, error: { code, retryable: status >= 500 || (status === 403 && code === 'P2_016_SCOPE_SNAPSHOT_CHANGED') } };
}
