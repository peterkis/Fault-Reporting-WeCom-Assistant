import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import { Pool, Client } from 'pg';
import { types as utilTypes } from 'node:util';
import { stringPreservingPgTypes } from './postgres-types.mjs';
import { isNonProxyInstance } from './transient-storage-failure.mjs';
import type { PoolConfig, ClientBase, ClientConfig, PoolClient, QueryConfig, QueryArrayConfig, QueryResult, QueryArrayResult, QueryResultRow, Submittable } from 'pg';

// Defaults are deliberately unknown: PG row values have not been schema-validated.
export interface PostgresQuery {
  <T extends Submittable>(stream: T): T;
  <R extends unknown[] = unknown[], I extends unknown[] = unknown[]>(config: QueryArrayConfig<I>, values?: I): Promise<QueryArrayResult<R>>;
  <R extends QueryResultRow = Record<string, unknown>, I extends unknown[] = unknown[]>(text: string | QueryConfig<I>, values?: I): Promise<QueryResult<R>>;
  <R extends unknown[] = unknown[], I extends unknown[] = unknown[]>(config: QueryArrayConfig<I>, callback: (error: Error, result: QueryArrayResult<R>) => void): void;
  <R extends QueryResultRow = Record<string, unknown>, I extends unknown[] = unknown[]>(text: string | QueryConfig<I>, callback: (error: Error, result: QueryResult<R>) => void): void;
  <R extends unknown[] = unknown[], I extends unknown[] = unknown[]>(config: QueryArrayConfig<I>, values: I, callback: (error: Error, result: QueryArrayResult<R>) => void): void;
  <R extends QueryResultRow = Record<string, unknown>, I extends unknown[] = unknown[]>(text: string | QueryConfig<I>, values: I, callback: (error: Error, result: QueryResult<R>) => void): void;
}
type Callable = ((...args: never[]) => unknown) & { __arch005Guarded?: boolean };
interface SessionClient { query(text: string): unknown }
interface PoolTarget { query: Callable; connect?: Callable }
interface ClientTarget extends SessionClient { connect: Callable }
export type PostgresPoolClient = Omit<PoolClient, 'query'> & { query: PostgresQuery };
export type PostgresQueryRow = QueryResultRow;
export type PostgresQueryResult<R extends QueryResultRow = Record<string, unknown>> = QueryResult<R>;
/**
 * A transaction capability intentionally limited to parameterized SQL queries.
 * It is safe to pass this view to domain callbacks because it cannot commit,
 * roll back, release, or acquire another connection.
 */
export interface PostgresTransaction {
  query<R extends QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}
export type PostgresPool<T extends PoolTarget = Pool> = Omit<T, 'query' | 'connect' | (T extends Pool ? 'on' : never)> & {
  query: T extends Pool ? PostgresQuery : T['query'];
} & (T extends Pool ? {
  on<K extends 'error' | 'release' | 'connect' | 'acquire' | 'remove'>(event: K, listener: K extends 'error' | 'release' ? (error: Error, client: PostgresPoolClient) => void : (client: PostgresPoolClient) => void): PostgresPool<T>;
  connect(): Promise<PostgresPoolClient>;
  // The existing async wrapper resolves undefined for native callback acquisition.
  connect(callback: (error: Error | undefined, client: PostgresPoolClient | undefined, release: (error?: Error | boolean) => void) => void): Promise<void>;
} : T extends { connect: Callable } ? {
  connect(...args: Parameters<T['connect']>): Promise<Awaited<ReturnType<T['connect']>>>;
} : {});
export type PostgresClient<T extends ClientTarget = Client> = Omit<T, 'query' | 'connect'> & {
  query: T extends Client ? PostgresQuery : T['query'];
  // Client callback timing is retained at runtime, but is not certified by this API.
  connect(): Promise<T extends Client ? PostgresClient<T> : Awaited<ReturnType<T['connect']>>>;
};

export const POSTGRES_TIME_SESSION_OPTIONS = '-c timezone=Asia/Shanghai -c datestyle=ISO,YMD';

export function isPostgresDeadlock(error:unknown):boolean {
  return typeof error==='object'&&error!==null&&'code' in error&&error.code==='40P01';
}

const commandDeadlocks=new AsyncLocalStorage<boolean>();
export function withCommandDeadlocks<Result>(operation:()=>Promise<Result>){
  return commandDeadlocks.run(true,operation);
}
export function propagateCommandDeadlock(error:unknown){
  if(commandDeadlocks.getStore()&&isPostgresDeadlock(error))throw error;
}

export class PostgresBoundaryError extends TypeError {
  declare code: string;
  constructor(code: string) {
    super(code);
    this.name = 'PostgresBoundaryError';
    this.code = code;
  }
}

function fail(code: string): never {
  throw new PostgresBoundaryError(code);
}

function assertSafeParameter(value: unknown, ancestors: Set<object>): void {
  if (value === null || value === undefined) return;
  if (value instanceof Date) fail('POSTGRES_DATE_PARAMETER_FORBIDDEN');
  if (typeof value !== 'object') return;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return;
  if (utilTypes.isProxy(value) || ancestors.has(value)) fail('POSTGRES_PARAMETER_OBJECT_INVALID');

  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    fail('POSTGRES_PARAMETER_OBJECT_INVALID');
  }
  if (Object.hasOwn(value, 'toJSON')) fail('POSTGRES_PARAMETER_TO_JSON_FORBIDDEN');

  ancestors.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) {
      fail('POSTGRES_PARAMETER_KEY_FORBIDDEN');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('POSTGRES_PARAMETER_GETTER_FORBIDDEN');
    assertSafeParameter(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

export function assertNoDateQueryParameters(values: unknown): unknown[] | undefined {
  if (values === undefined) return values;
  if (!Array.isArray(values)) fail('POSTGRES_QUERY_VALUES_ARRAY_REQUIRED');
  assertSafeParameter(values, new Set());
  return values;
}

function valuesFromQueryArguments(first: unknown, second: unknown): unknown {
  if (first && typeof first === 'object' && !Array.isArray(first) && Object.hasOwn(first, 'values')) {
    return (first as { values: unknown }).values;
  }
  return Array.isArray(second) ? second : undefined;
}

interface CheckoutGuardState {
  destroyReason: Error | boolean | null;
  idleTimeoutError: unknown;
  connectionTerminated: boolean;
  hasConnectionObserver: boolean;
}
interface EventEmitterLike {
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  prependListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}
interface CheckedOutClientShape extends EventEmitterLike {
  release?: (err?: Error | boolean) => void;
  connection?: EventEmitterLike | null;
  _queryable?: boolean;
  _ended?: boolean;
  _ending?: boolean;
}

const activeCheckouts = new WeakMap<object, CheckoutGuardState>();
const PG_CONNECTION_TERMINATION_MESSAGES: ReadonlySet<string> = new Set([
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
  'Connection terminated unexpectedly',
  'Connection terminated',
]);

function hasDirectSqlState(error: unknown, sqlState: string): boolean {
  if (error === null || typeof error !== 'object' || utilTypes.isProxy(error)) return false;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
    return descriptor !== undefined && Object.hasOwn(descriptor, 'value') && descriptor.value === sqlState;
  } catch {
    return false;
  }
}

function isClientTerminated(client: CheckedOutClientShape, state: CheckoutGuardState): boolean {
  return state.connectionTerminated
    || client._queryable === false
    || client._ended === true
    || client._ending === true;
}

function isDriverConnectionTerminationError(error: unknown): boolean {
  if (!isNonProxyInstance(error, Error)) return false;
  try {
    const codeDescriptor = Object.getOwnPropertyDescriptor(error, 'code');
    if (codeDescriptor !== undefined) return false;
    const msgDescriptor = Object.getOwnPropertyDescriptor(error, 'message');
    const message = msgDescriptor && Object.hasOwn(msgDescriptor, 'value') ? msgDescriptor.value : undefined;
    return typeof message === 'string' && PG_CONNECTION_TERMINATION_MESSAGES.has(message);
  } catch {
    return false;
  }
}

function attachIdleTimeoutCause(error: unknown, idleTimeoutError: unknown): unknown {
  if (!idleTimeoutError || hasDirectSqlState(error, '25P03')) return error;
  const message = isNonProxyInstance(error, Error)
    ? error.message
    : 'PostgreSQL connection terminated due to idle-in-transaction timeout';
  return new Error(message, { cause: idleTimeoutError });
}

function recordCheckoutQueryFailure(
  state: CheckoutGuardState,
  client: CheckedOutClientShape,
  error: unknown,
): unknown {
  if (!state.hasConnectionObserver && hasDirectSqlState(error, '25P03')) {
    state.idleTimeoutError ??= error;
    state.destroyReason ??= isNonProxyInstance(error, Error) ? error : true;
    return error;
  }
  if (isClientTerminated(client, state) && isDriverConnectionTerminationError(error)) {
    state.destroyReason ??= isNonProxyInstance(error, Error) ? error : true;
    return attachIdleTimeoutCause(error, state.idleTimeoutError);
  }
  return error;
}

function detachListener(
  target: EventEmitterLike | null | undefined,
  event: string,
  listener: (...args: unknown[]) => void,
): void {
  if (!target) return;
  if (typeof target.off === 'function') {
    target.off(event, listener);
  } else if (typeof target.removeListener === 'function') {
    target.removeListener(event, listener);
  }
}

// The tag travels with the SQL through query observers. Name only parameterized
// reads explicitly opted in by their author, and only on a real checked-out pg client.
// Only statement definitions are retained. Every execution binds fresh values.
const reusableReadTag = ' /* reuse-read-plan */ ';
const priorityReadTag = '/* priority-read */ ';
const readStart = /^(WITH [a-z_]+ AS (?:MATERIALIZED )?\(|SELECT )/u;
export function reusableRead(sql: string, priority = false): string {
  // Only mark the opening of our static CTEs and SELECT lists, never a literal.
  return sql.replace(readStart, '$1' + reusableReadTag + (priority ? priorityReadTag : ''));
}
export function isReusableRead(sql: string): boolean {
  const start = readStart.exec(sql);
  return start !== null && sql.startsWith(reusableReadTag, start[0].length);
}

const maxReadPlans = 24;
const clientPlans = new WeakMap<ClientBase, { names: Map<string, string>; reserved: number }>();

/** Use on a new connection only. Never evict statements known to the driver's protocol cache. */
export function reserveReadPlans(client: ClientBase, count: number): void {
  if (clientPlans.has(client) || !Number.isInteger(count) || count < 0 || count > maxReadPlans) {
    fail('POSTGRES_READ_PLAN_RESERVE_INVALID');
  }
  clientPlans.set(client, {names: new Map(), reserved: count});
}

function statementFor(client: Client, text: string): string | { name: string; text: string } {
  let plans = clientPlans.get(client);
  if (!plans) {
    plans = {names: new Map(), reserved: 0};
    clientPlans.set(client, plans);
  }
  let name = plans.names.get(text);
  if (!name) {
    const priority = plans.reserved > 0 && text.startsWith(
      reusableReadTag + priorityReadTag, readStart.exec(text)?.[0].length,
    );
    if (plans.names.size >= maxReadPlans - (priority ? 0 : plans.reserved)) return text;
    if (priority) plans.reserved--;
    name = 'read_' + createHash('sha256').update(text).digest('hex').slice(0, 40);
    plans.names.set(text, name);
  }
  return { name, text };
}

function guardQuery<T>(target: T): T {
  // Preserve this dynamic adapter's pass-through for absent/non-query targets.
  const candidate = target as { query?: Callable } | null | undefined;
  if (!candidate || typeof candidate.query !== 'function' || candidate.query.__arch005Guarded === true) return target;
  const original = candidate.query.bind(target);
  const guarded = function guardedPostgresQuery(first: unknown, second: unknown, third: unknown): unknown {
    assertNoDateQueryParameters(valuesFromQueryArguments(first, second));
    const checkout = activeCheckouts.get(candidate);
    const statement = checkout && typeof first === 'string' && isReusableRead(first)
      && Array.isArray(second) && isNonProxyInstance(candidate, Client)
      ? statementFor(candidate, first) : first;
    const result: unknown = Reflect.apply(original, undefined, [statement, second, third]);
    if (!checkout || result === first) return result;
    if (isNonProxyInstance(result, Promise)) {
      return result.catch((error: unknown) => {
        throw recordCheckoutQueryFailure(checkout, candidate as CheckedOutClientShape, error);
      });
    }
    return result;
  };
  Object.defineProperty(guarded, '__arch005Guarded', { value: true });
  candidate.query = guarded;
  return target;
}

function guardCheckedOutClient<T>(client: T): { client: T; originalRelease?: unknown; guardedRelease?: unknown } {
  guardQuery(client);
  if (client === null || typeof client !== 'object') return { client };
  const candidate = client as CheckedOutClientShape;
  if (typeof candidate.release !== 'function') return { client };

  const originalRelease = candidate.release;
  const connection = candidate.connection && typeof candidate.connection === 'object' ? candidate.connection : null;
  const hasConnectionObserver = Boolean(
    connection && (typeof connection.prependListener === 'function' || typeof connection.on === 'function'),
  );
  const state: CheckoutGuardState = {
    destroyReason: null,
    idleTimeoutError: null,
    connectionTerminated: false,
    hasConnectionObserver,
  };
  activeCheckouts.set(client, state);

  const onError = (error: unknown) => {
    state.connectionTerminated = true;
    if (hasDirectSqlState(error, '25P03')) {
      state.idleTimeoutError ??= error;
      state.destroyReason ??= isNonProxyInstance(error, Error) ? error : true;
      return;
    }
    state.destroyReason ??= isNonProxyInstance(error, Error) ? error : true;
  };
  const onEnd = () => {
    state.connectionTerminated = true;
    state.destroyReason ??= true;
  };
  const onConnectionErrorMessage = (error: unknown) => {
    if (hasDirectSqlState(error, '25P03')) {
      state.idleTimeoutError ??= error;
      state.destroyReason ??= isNonProxyInstance(error, Error) ? error : true;
    }
  };

  if (typeof candidate.on === 'function') {
    candidate.on('error', onError);
    candidate.on('end', onEnd);
  }
  if (connection && typeof connection.prependListener === 'function') {
    connection.prependListener('errorMessage', onConnectionErrorMessage);
  } else if (connection && typeof connection.on === 'function') {
    connection.on('errorMessage', onConnectionErrorMessage);
  }

  let cleaned = false;
  const detach = () => {
    if (cleaned) return;
    cleaned = true;
    activeCheckouts.delete(client);
    state.destroyReason = null;
    state.idleTimeoutError = null;
    state.connectionTerminated = false;
    detachListener(candidate, 'error', onError);
    detachListener(candidate, 'end', onEnd);
    detachListener(connection, 'errorMessage', onConnectionErrorMessage);
  };

  const guardedRelease = function guardedClientRelease(this: unknown, err?: Error | boolean): void {
    const destroyReason = state.destroyReason;
    detach();
    const effective = err ? err : (destroyReason ?? err);
    Reflect.apply(originalRelease, this ?? client, effective === undefined ? [] : [effective]);
  };
  candidate.release = guardedRelease;
  return { client, originalRelease, guardedRelease };
}

async function initializeSession(client: SessionClient): Promise<void> {
  await client.query("SET TIME ZONE 'Asia/Shanghai'");
  await client.query("SET DateStyle = 'ISO, YMD'");
}

function poolConfig(config: PoolConfig, onConnect: PoolConfig['onConnect']): PoolConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('POSTGRES_POOL_CONFIG_INVALID');
  const maximum = config.max ?? 8;
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 8) fail('POSTGRES_POOL_MAX_INVALID');
  return {
    ...config,
    max: maximum,
    options: config.options ?? POSTGRES_TIME_SESSION_OPTIONS,
    types: config.types ?? stringPreservingPgTypes,
    async onConnect(client) {
      await initializeSession(client);
      if (typeof onConnect === 'function') await onConnect(client);
    },
  };
}

export function createPostgresPool(config: PoolConfig): PostgresPool;
export function createPostgresPool<T extends PoolTarget>(config: PoolConfig, injection: { PoolClass: new (config: PoolConfig) => T }): PostgresPool<T>;
export function createPostgresPool(config: PoolConfig, { PoolClass = Pool }: { PoolClass?: new (config: PoolConfig) => PoolTarget } = {}) {
  if (typeof PoolClass !== 'function') fail('POSTGRES_POOL_CLASS_INVALID');
  const pool = new PoolClass(poolConfig(config, config?.onConnect));
  guardQuery(pool);
  if (typeof pool.connect === 'function') {
    const originalConnect = pool.connect.bind(pool);
    pool.connect = async function guardedConnect(...args: unknown[]): Promise<unknown> {
      const callback = args[0];
      if (typeof callback === 'function') {
        args[0] = function guardedConnectCallback(this: unknown, ...callbackArgs: unknown[]): unknown {
          if (callbackArgs.length > 1 && !callbackArgs[0]) {
            const guarded = guardCheckedOutClient(callbackArgs[1]);
            callbackArgs[1] = guarded.client;
            if (callbackArgs.length > 2 && guarded.guardedRelease && callbackArgs[2] === guarded.originalRelease) {
              callbackArgs[2] = guarded.guardedRelease;
            }
          } else if (callbackArgs.length > 1) {
            callbackArgs[1] = guardQuery(callbackArgs[1]);
          }
          return Reflect.apply(callback, this, callbackArgs);
        };
      }
      const client: unknown = await Reflect.apply(originalConnect, undefined, args);
      return typeof callback === 'function' ? client : guardCheckedOutClient(client).client;
    };
  }
  return pool;
}

export function createPostgresClient(config?: ClientConfig): PostgresClient;
export function createPostgresClient<T extends ClientTarget>(config: ClientConfig | undefined, injection: { ClientClass: new (config: ClientConfig) => T }): PostgresClient<T>;
export function createPostgresClient(config?: ClientConfig, { ClientClass = Client }: { ClientClass?: new (config: ClientConfig) => ClientTarget } = {}) {
  if (typeof ClientClass !== 'function') fail('POSTGRES_CLIENT_CLASS_INVALID');
  const client = new ClientClass({
    ...config,
    options: config?.options ?? POSTGRES_TIME_SESSION_OPTIONS,
    types: config?.types ?? stringPreservingPgTypes,
  });
  const originalConnect = client.connect.bind(client);
  client.connect = async function guardedClientConnect(...args: unknown[]): Promise<unknown> {
    const result: unknown = await Reflect.apply(originalConnect, undefined, args);
    await initializeSession(client);
    return result;
  };
  return guardQuery(client);
}

export function guardPostgresQueryClient<T>(client: T): T {
  return guardQuery(client);
}
