import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  TRANSIENT_STORAGE_MAX_DEPTH,
  TRANSIENT_STORAGE_SQLSTATES,
  hasTransientSqlState,
  isNonProxyInstance,
  isTransientStorageFailure,
} from '../app/server/src/platform/transient-storage-failure.mjs';
import {
  isPostgresDeadlock,
  propagateCommandDeadlock,
  withCommandDeadlocks,
} from '../app/server/src/platform/postgres-pool.mjs';
import { WORKBENCH_ERROR_CODES, WorkbenchError } from '../app/server/src/p2-006-workbench-query.mjs';

test('classifier recognises exactly the five transient PostgreSQL SQLSTATEs and adapter 503 shape', () => {
  assert.deepEqual([...TRANSIENT_STORAGE_SQLSTATES], ['40P01', '55P03', '57014', '40001', '25P03']);
  for (const sqlState of TRANSIENT_STORAGE_SQLSTATES) {
    const pgError = Object.assign(new Error('pg ' + sqlState), { code: sqlState });
    assert.equal(isTransientStorageFailure(pgError), true, sqlState);
    assert.equal(isTransientStorageFailure({ code: sqlState }), true, 'plain ' + sqlState);
    assert.equal(hasTransientSqlState(pgError, sqlState), true, 'has ' + sqlState);
  }

  assert.equal(
    isTransientStorageFailure(new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503)),
    true,
  );
  assert.equal(
    isTransientStorageFailure(Object.assign(new Error('adapter outage'), {
      code: WORKBENCH_ERROR_CODES.storageFailed,
      status: 503,
    })),
    true,
  );
  assert.equal(
    isTransientStorageFailure({ code: WORKBENCH_ERROR_CODES.storageFailed, status: 503 }),
    true,
  );
});

test('classifier rejects non-transient SQLSTATEs, plain errors, wrong statuses and primitives', () => {
  const nonTransient: unknown[] = [
    null,
    undefined,
    '57014',
    503,
    true,
    Symbol('57014'),
    new Error('plain failure'),
    Object.assign(new Error('fk violation'), { code: '23503' }),
    Object.assign(new Error('invalid text representation'), { code: '22P02' }),
    Object.assign(new Error('undefined table'), { code: '42P01' }),
    Object.assign(new Error('unique violation'), { code: '23505' }),
    new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 500),
    new WorkbenchError(WORKBENCH_ERROR_CODES.disabled, 503),
    new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401),
    new WorkbenchError('P2_016_FORBIDDEN', 403),
    { code: WORKBENCH_ERROR_CODES.storageFailed, status: 500 },
    { code: 'OTHER_CODE', status: 503 },
  ];
  for (const candidate of nonTransient) {
    assert.equal(isTransientStorageFailure(candidate), false);
  }
});

test('classifier walks nested causes and AggregateError.errors while guarding cycles and depth bound', () => {
  const leaf = Object.assign(new Error('lock wait'), { code: '55P03' });
  const nested = new Error('outer', { cause: new Error('middle', { cause: leaf }) });
  assert.equal(isTransientStorageFailure(nested), true);
  assert.equal(hasTransientSqlState(nested, '55P03'), true);
  assert.equal(hasTransientSqlState(nested, '57014'), false);

  const aggregated = new AggregateError(
    [new Error('non-transient'), new Error('wrapped', { cause: { code: '40001' } })],
    'batch',
  );
  assert.equal(isTransientStorageFailure(aggregated), true);

  // Cycle in cause chain terminates cleanly.
  const cycleA: Record<string, unknown> = { message: 'a' };
  const cycleB: Record<string, unknown> = { message: 'b', cause: cycleA };
  cycleA.cause = cycleB;
  assert.equal(isTransientStorageFailure(cycleA), false);

  // Cycle in AggregateError.errors terminates cleanly.
  const cyclicAggregate = new AggregateError([], 'agg');
  cyclicAggregate.errors.push(cyclicAggregate);
  assert.equal(isTransientStorageFailure(cyclicAggregate), false);

  // Plain Error or object carrying an own `errors` data property is NOT an AggregateError.
  const plainErrorWithErrors = Object.assign(new Error('diagnostic carrier'), {
    errors: [Object.assign(new Error('timeout'), { code: '57014' })],
  });
  assert.equal(isTransientStorageFailure(plainErrorWithErrors), false);
  assert.equal(isTransientStorageFailure({ errors: [{ code: '57014' }] }), false);

  // Primary cause chain is traversed within depth bound before spending node budget on aggregate children.
  const primaryCause = new Error('middle', {
    cause: Object.assign(new Error('statement timeout'), { code: '57014' }),
  });
  for (const childCount of [8, 64, 100]) {
    const unrelated = Array.from({ length: childCount }, (_, index) => new Error(`child-${index}`));
    const withPrimaryCause = new AggregateError(unrelated, `agg-${childCount}`, { cause: primaryCause });
    assert.equal(isTransientStorageFailure(withPrimaryCause), true, `childCount=${childCount}`);
  }

  // Same-realm AggregateError subclass is traversed.
  class SubAggregateError extends AggregateError {}
  const subAgg = new SubAggregateError(
    [Object.assign(new Error('timeout'), { code: '57014' })],
    'sub-agg',
  );
  assert.equal(isTransientStorageFailure(subAgg), true);

  // Error subclass impersonating AggregateError via prototype.name is NOT traversed (R-C).
  class FakeAggregateError extends Error {}
  Object.defineProperty(FakeAggregateError.prototype, 'name', {
    value: 'AggregateError',
    configurable: true,
  });
  const fakeAgg = Object.assign(new FakeAggregateError('impersonator'), {
    errors: [Object.assign(new Error('timeout'), { code: '57014' })],
  });
  assert.equal(isTransientStorageFailure(fakeAgg), false);

  // Cross-realm AggregateError (vm) is intentionally NOT traversed (R-C: same-realm prototype identity only).
  const crossRealmAggregate = vm.runInNewContext(
    "new AggregateError([Object.assign(new Error('timeout'), { code: '57014' })], 'cross-realm')",
  );
  assert.equal(isTransientStorageFailure(crossRealmAggregate), false);
  const crossRealmPlainError = vm.runInNewContext(
    "Object.assign(new Error('plain'), { errors: [{ code: '57014' }] })",
  );
  assert.equal(isTransientStorageFailure(crossRealmPlainError), false);

  // Shared child reached at depth 16 via primary cause chain and again at depth 1 via AggregateError.errors
  // is re-visited at the shallower depth within node budget (R-C).
  const sharedChild = new Error('shared-child', {
    cause: Object.assign(new Error('statement timeout'), { code: '57014' }),
  });
  let deepChain: Error = sharedChild;
  for (let link = 1; link < TRANSIENT_STORAGE_MAX_DEPTH; link += 1) {
    deepChain = new Error(`chain-${link}`, { cause: deepChain });
  }
  const convergentAggregate = new AggregateError([sharedChild], 'convergent', { cause: deepChain });
  assert.equal(isTransientStorageFailure(convergentAggregate), true);

  // Depth bound: leaf at exact max depth matches; one level deeper stops.
  let atBound: Record<string, unknown> = { code: '57014' };
  for (let depth = 0; depth < TRANSIENT_STORAGE_MAX_DEPTH; depth += 1) {
    atBound = { cause: atBound };
  }
  assert.equal(isTransientStorageFailure(atBound), true);

  const beyondBound: Record<string, unknown> = { cause: atBound };
  assert.equal(isTransientStorageFailure(beyondBound), false);
});

test('classifier reads only own data properties and never invokes getters or Proxy traps', () => {
  let invocations = 0;

  const ownGetterError = {};
  Object.defineProperty(ownGetterError, 'code', {
    get() {
      invocations += 1;
      return '57014';
    },
  });
  Object.defineProperty(ownGetterError, 'status', {
    get() {
      invocations += 1;
      return 503;
    },
  });
  Object.defineProperty(ownGetterError, 'cause', {
    get() {
      invocations += 1;
      return { code: '57014' };
    },
  });
  Object.defineProperty(ownGetterError, 'errors', {
    get() {
      invocations += 1;
      return [{ code: '57014' }];
    },
  });
  assert.equal(isTransientStorageFailure(ownGetterError), false);

  const protoWithGetter = {};
  Object.defineProperty(protoWithGetter, 'code', {
    get() {
      invocations += 1;
      return '40P01';
    },
  });
  const inheritedGetter = Object.create(protoWithGetter) as Record<string, unknown>;
  assert.equal(isTransientStorageFailure(inheritedGetter), false);

  // Even a data property on a prototype is ignored (own data properties only).
  const inheritedData = Object.create({ code: '40P01' }) as Record<string, unknown>;
  assert.equal(isTransientStorageFailure(inheritedData), false);

  // Proxy directly, inside cause, and inside errors must never trigger any trap.
  const trappingHandler: ProxyHandler<Record<string, unknown>> = {
    get() { invocations += 1; return '57014'; },
    has() { invocations += 1; return true; },
    getOwnPropertyDescriptor() { invocations += 1; return { value: '57014', configurable: true }; },
    getPrototypeOf() { invocations += 1; return Object.prototype; },
    ownKeys() { invocations += 1; return ['code']; },
  };
  const proxyError = new Proxy({ code: '57014' }, trappingHandler);
  assert.equal(isTransientStorageFailure(proxyError), false);
  assert.equal(isTransientStorageFailure(new Error('wrap', { cause: proxyError })), false);
  assert.equal(isTransientStorageFailure(new AggregateError([proxyError], 'agg')), false);

  // Proxy errors array on a genuine AggregateError must never trigger traps.
  const proxyArray = new Proxy([{ code: '57014' }], {
    get() { invocations += 1; return undefined; },
    getOwnPropertyDescriptor() { invocations += 1; return undefined; },
    getPrototypeOf() { invocations += 1; return Array.prototype; },
  });
  const aggWithProxyArray = new AggregateError([], 'agg-proxy-array');
  Object.defineProperty(aggWithProxyArray, 'errors', { value: proxyArray, configurable: true, writable: true });
  assert.equal(isTransientStorageFailure(aggWithProxyArray), false);

  // Accessor element inside a real AggregateError.errors array must never invoke its getter.
  const getterArray: unknown[] = [];
  Object.defineProperty(getterArray, '0', {
    configurable: true,
    enumerable: true,
    get() {
      invocations += 1;
      return { code: '57014' };
    },
  });
  const aggWithGetterArray = new AggregateError([], 'agg-getter-array');
  Object.defineProperty(aggWithGetterArray, 'errors', { value: getterArray, configurable: true, writable: true });
  assert.equal(isTransientStorageFailure(aggWithGetterArray), false);

  assert.equal(invocations, 0, 'classifier must never trigger getters or Proxy traps');
});

test('S4 deadlock helpers keep their exact 40P01-only behaviour', async () => {
  assert.equal(isPostgresDeadlock({ code: '40P01' }), true);
  for (const other of ['55P03', '57014', '40001', '25P03'] as const) {
    assert.equal(isPostgresDeadlock({ code: other }), false, other);
  }
  assert.equal(isPostgresDeadlock(new Error('wrapped', { cause: { code: '40P01' } })), false);

  await assert.rejects(
    () => withCommandDeadlocks(async () => { propagateCommandDeadlock({ code: '40P01' }); }),
    { code: '40P01' },
  );
  await assert.doesNotReject(
    () => withCommandDeadlocks(async () => {
      for (const other of ['55P03', '57014', '40001', '25P03'] as const) {
        propagateCommandDeadlock({ code: other });
      }
    }),
  );
});

test('isNonProxyInstance identifies real instances while treating transparent and revoked Proxies as untyped with zero traps', () => {
  class SubWorkbenchError extends WorkbenchError {}
  assert.equal(isNonProxyInstance(new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401), WorkbenchError), true);
  assert.equal(isNonProxyInstance(new SubWorkbenchError(WORKBENCH_ERROR_CODES.forbidden, 403), WorkbenchError), true);
  assert.equal(isNonProxyInstance(new Error('plain'), WorkbenchError), false);
  assert.equal(isNonProxyInstance(null, WorkbenchError), false);
  assert.equal(isNonProxyInstance(undefined, WorkbenchError), false);
  assert.equal(isNonProxyInstance('string', WorkbenchError), false);

  let traps = 0;
  const transparentProxy = new Proxy(new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401), {
    getPrototypeOf() {
      traps += 1;
      return WorkbenchError.prototype;
    },
    get() {
      traps += 1;
      return undefined;
    },
  });
  assert.equal(isNonProxyInstance(transparentProxy, WorkbenchError), false);

  const protoProxy = new Proxy(WorkbenchError.prototype, {
    getPrototypeOf() {
      traps += 1;
      return Error.prototype;
    },
  });
  const childOfProtoProxy = Object.create(protoProxy) as object;
  assert.equal(isNonProxyInstance(childOfProtoProxy, WorkbenchError), false);
  assert.equal(traps, 0, 'isNonProxyInstance must invoke zero Proxy traps');

  const revoked = Proxy.revocable(new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401), {});
  revoked.revoke();
  assert.equal(isNonProxyInstance(revoked.proxy, WorkbenchError), false);
});

test('a typed denial closes its diagnostic cause branch at the root and inside a wrapper',()=>{
  const denial=Object.assign(new WorkbenchError('P2_016_FORBIDDEN',403),{cause:{code:'57014'}});
  for(const error of [denial,new Error('（合成）',{cause:denial}),new AggregateError([denial])]){
    assert.equal(isTransientStorageFailure(error),false);
    assert.equal(hasTransientSqlState(error,'57014'),false);
  }
  assert.equal(isTransientStorageFailure(new AggregateError([denial,{code:'55P03'}])),true);
});
