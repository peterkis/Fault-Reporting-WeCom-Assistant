import { WorkbenchError } from './workbench-error.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { types as utilTypes } from 'node:util';

export const TRANSIENT_STORAGE_SQLSTATES = Object.freeze([
  '40P01',
  '55P03',
  '57014',
  '40001',
  '25P03',
] as const);

export type TransientStorageSqlState = (typeof TRANSIENT_STORAGE_SQLSTATES)[number];

export const TRANSIENT_STORAGE_MAX_DEPTH = 16;
const TRANSIENT_STORAGE_MAX_NODES = 64;
const WORKBENCH_STORAGE_FAILED_CODE = 'WORKBENCH_STORAGE_FAILED';
const TRANSIENT_SQLSTATE_SET: ReadonlySet<string> = new Set(TRANSIENT_STORAGE_SQLSTATES);

function ownDataProperty(target: object, key: string): unknown {
  try {
    if (utilTypes.isProxy(target)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor === undefined) return undefined;
    return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function isInspectableObject(value: unknown): value is object {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && !utilTypes.isProxy(value);
}

function isGenuineAggregateError(node: object): boolean {
  if (!utilTypes.isNativeError(node)) return false;
  let proto: object | null = Object.getPrototypeOf(node);
  let hops = 0;
  while (proto !== null && !utilTypes.isProxy(proto) && hops < TRANSIENT_STORAGE_MAX_DEPTH) {
    if (proto === AggregateError.prototype) return true;
    proto = Object.getPrototypeOf(proto);
    hops += 1;
  }
  return false;
}

function visitErrorGraph(root: unknown, match: (node: object) => boolean): boolean {
  if (!isInspectableObject(root)) return false;
  const shallowestDepth = new Map<object, number>();
  const causeQueue: Array<{ node: object; depth: number }> = [{ node: root, depth: 0 }];
  const aggregateQueue: Array<{ node: object; depth: number }> = [];
  let visited = 0;

  while ((causeQueue.length > 0 || aggregateQueue.length > 0) && visited < TRANSIENT_STORAGE_MAX_NODES) {
    const entry = causeQueue.length > 0 ? causeQueue.shift() : aggregateQueue.shift();
    if (!entry) break;
    const { node, depth } = entry;
    const previousDepth = shallowestDepth.get(node);
    if (previousDepth !== undefined && depth >= previousDepth) continue;
    shallowestDepth.set(node, depth);
    visited += 1;

    // A typed business decision is final, including when another adapter wraps it.
    if (isNonProxyInstance(node, WorkbenchError)) {
      if (ownDataProperty(node, 'code') === WORKBENCH_STORAGE_FAILED_CODE
        && ownDataProperty(node, 'status') === 503 && match(node)) return true;
      continue;
    }
    if (match(node)) return true;
    if (depth >= TRANSIENT_STORAGE_MAX_DEPTH) continue;

    const nextDepth = depth + 1;
    const cause = ownDataProperty(node, 'cause');
    if (isInspectableObject(cause)) {
      const prevCauseDepth = shallowestDepth.get(cause);
      if (prevCauseDepth === undefined || nextDepth < prevCauseDepth) {
        causeQueue.push({ node: cause, depth: nextDepth });
      }
    }

    if (isGenuineAggregateError(node)) {
      const errors = ownDataProperty(node, 'errors');
      if (isInspectableObject(errors) && Array.isArray(errors)) {
        const length = ownDataProperty(errors, 'length');
        if (typeof length === 'number' && Number.isInteger(length) && length > 0) {
          const limit = Math.min(length, TRANSIENT_STORAGE_MAX_NODES);
          for (let index = 0; index < limit; index += 1) {
            const item = ownDataProperty(errors, String(index));
            if (isInspectableObject(item)) {
              const prevItemDepth = shallowestDepth.get(item);
              if (prevItemDepth === undefined || nextDepth < prevItemDepth) {
                aggregateQueue.push({ node: item, depth: nextDepth });
              }
            }
          }
        }
      }
    }
  }

  return false;
}

export function isNonProxyInstance<T extends abstract new (...args: never[]) => object>(
  value: unknown,
  ctor: T,
): value is InstanceType<T> {
  if (value === null || typeof value !== 'object' || utilTypes.isProxy(value)) return false;
  const targetPrototype: unknown = ctor.prototype;
  if (targetPrototype === null || typeof targetPrototype !== 'object') return false;
  try {
    let proto: object | null = Object.getPrototypeOf(value);
    let hops = 0;
    while (proto !== null && hops < TRANSIENT_STORAGE_MAX_DEPTH) {
      if (utilTypes.isProxy(proto)) return false;
      if (proto === targetPrototype) return true;
      proto = Object.getPrototypeOf(proto);
      hops += 1;
    }
    return false;
  } catch {
    return false;
  }
}

export function hasTransientSqlState(error: unknown, sqlState: TransientStorageSqlState): boolean {
  return visitErrorGraph(error, (node) => ownDataProperty(node, 'code') === sqlState);
}

/** The authentication adapter owns the exact session and its configured expiry rules. */
export const READ_SESSION = Symbol('Workbench read-only session proof');
type SessionCheck = () => Promise<void> | void;
interface ReadSessionScope {
  check: SessionCheck;
  checkedFailure?: WorkbenchError;
}
const requestSession = new AsyncLocalStorage<ReadSessionScope>();
const requiredRead = new AsyncLocalStorage<{active:boolean}>();

export function withWorkbenchReadSession<T>(
  auth: {auth_method: string; [READ_SESSION]?: SessionCheck}, cookiePresented: boolean, readRequest: boolean, operation: () => Promise<T>,
): Promise<T> {
  if (auth.auth_method !== 'COOKIE') return operation();
  // Injected principal-only hosts can label their context COOKIE without issuing or receiving a session.
  if (!cookiePresented && !('session_id' in auth) && !auth[READ_SESSION]) return operation();
  const check = auth[READ_SESSION] ?? (() => { throw new WorkbenchError('WORKBENCH_UNAUTHENTICATED', 401); });
  const session: ReadSessionScope = {check};
  return requestSession.run(session, async () => {
    try {
      return await operation();
    } catch (error) {
      // A handler may fail before its query port. The Cookie fence still applies.
      if (!readRequest || error === session.checkedFailure || !isTransientStorageFailure(error)) throw error;
      return recheckFailure(session, async () => {});
    }
  });
}

/** The outer route owns the complete READ. Its failed transaction has unwound before either check. */
export function readBeforeTransient<T>(readOnlyOperation: () => Promise<T>): Promise<T>;
export function readBeforeTransient<T>(finalRead: () => Promise<unknown>, operation: () => Promise<T>): Promise<T>;
export function readBeforeTransient(finalRead: () => Promise<unknown>, operation = finalRead): Promise<unknown> {
  if (requiredRead.getStore()?.active) return operation();
  const scope = {active:true};
  return requiredRead.run(scope, async () => {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientStorageFailure(error)) throw error;
      return await recheckFailure(requestSession.getStore(), finalRead);
    } finally {
      scope.active = false;
    }
  });
}

async function recheckFailure(session: ReadSessionScope | undefined, finalRead: () => Promise<unknown>): Promise<never> {
  try {
    await session?.check();
    await finalRead();
  } catch (recheckError) {
    if (!isTransientStorageFailure(recheckError)) throw recheckError;
  }
  const failure = new WorkbenchError(WORKBENCH_STORAGE_FAILED_CODE, 503);
  if (session) session.checkedFailure = failure;
  throw failure;
}

export function isTransientStorageFailure(error: unknown): boolean {
  return visitErrorGraph(error, (node) => {
    const code = ownDataProperty(node, 'code');
    if (typeof code === 'string' && TRANSIENT_SQLSTATE_SET.has(code)) return true;
    if (code === WORKBENCH_STORAGE_FAILED_CODE && ownDataProperty(node, 'status') === 503) return true;
    return false;
  });
}

interface CommandTransientStorageScope {
  active: boolean;
}

const commandTransientStorage = new AsyncLocalStorage<CommandTransientStorageScope>();

export async function withCommandTransientStorage<Result>(operation: () => Promise<Result>): Promise<Result> {
  const scope: CommandTransientStorageScope = { active: true };
  return commandTransientStorage.run(scope, async () => {
    try {
      return await operation();
    } finally {
      scope.active = false;
    }
  });
}

export function propagateCommandTransientStorage(error: unknown): void {
  // The same schema probes serve readiness, commands and required business reads.
  // On a READ only a missing schema, table, column or routine establishes absence.
  if (requiredRead.getStore()?.active) {
    const code = isInspectableObject(error) ? ownDataProperty(error, 'code') : undefined;
    if (code !== '3F000' && code !== '42P01' && code !== '42703' && code !== '42883') throw error;
  }
  if (commandTransientStorage.getStore()?.active === true && isTransientStorageFailure(error)) throw error;
}
