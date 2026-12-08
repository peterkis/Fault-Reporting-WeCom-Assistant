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
  if (commandTransientStorage.getStore()?.active === true && isTransientStorageFailure(error)) throw error;
}
