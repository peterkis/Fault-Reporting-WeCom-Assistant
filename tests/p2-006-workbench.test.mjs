import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { encodeConversationCursor, decodeConversationCursor, createConversationWorkbenchQueryService, WORKBENCH_ERROR_CODES } from '../app/server/src/p2-006-workbench-query.mjs';
import { createConversationWorkbenchHttpServer, listenConversationWorkbenchServer, closeConversationWorkbenchServer } from '../app/server/src/p2-006-workbench-http.mjs';
import { createConversationWorkbenchCommandFacade } from '../app/server/src/p2-006-workbench-command-facade.mjs';

const root = process.cwd();
const sessionId = '00000000-0000-4000-8000-000000000111';
const principalId = '00000000-0000-4000-8000-000000000001';
const expiresEpochMs = () => String(Date.now() + 60_000);
const expiresAt = (epochMs = expiresEpochMs()) => {
  const date = new Date(Number(epochMs));
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).filter((part) => part.type !== 'literal');
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
};

function fakeAuthorize() {
  const principal = Object.freeze({ principal_id: principalId, display_name: 'Synthetic', is_active: true, roles: ['ADMIN'], team_ids: [] });
  return Object.freeze({
    resolvePrincipal: async () => principal, safePrincipal: () => ({ principal_id: principalId, display_name: 'Synthetic', capabilities: ['VIEW'] }),
    actionsFor: () => Object.freeze(['VIEW']), sessionAccessPredicate: () => ({ sql: 'TRUE', values: [] }),
    authorizeSession: async () => true, isAdmin: () => true, listEligiblePrincipals: async () => Object.freeze([]),
  });
}

function fakeHttpServices() {
  return {
    queryService: Object.freeze({
      getBootstrap: async ({ authContext }) => ({ authenticated: true, principal: { principal_id: principalId, display_name: 'Synthetic', capabilities: [] }, expires_at: authContext.expires_at, expires_epoch_ms: authContext.expires_epoch_ms, csrf_token: authContext.csrf_token, capabilities: [], feature_status: {}, polling_interval_ms: 5000, sse_endpoint: '/api/realtime/events?scope=workbench', max_page_sizes: { conversations: 100, timeline: 200 } }),
      listConversations: async () => ({ items: [], next_cursor: null }),
      getConversationDetail: async () => ({ session: { session_id: sessionId, row_version: 1 }, assignment: {}, handoff: null, read_cursor: {}, unread_count: 0, ticket: null, incident: { available: false, reason: 'INCIDENT_NOT_IMPLEMENTED' }, attachments: { available: false, reason: 'ATTACHMENT_NOT_IMPLEMENTED' }, delivery_summary: null, capabilities: [], etag: '"1"' }),
      listConversationItems: async () => ({ items: [], before_sequence: null, after_sequence: null, has_more: false }),
      listEligiblePrincipals: async () => ({ items: [] }), listConversationDeliveries: async () => ({ items: [] }),
    }),
    commandFacade: new Proxy({}, { get: () => async () => ({ ok: true }) }),
  };
}

async function withServer(authenticate, run, options = {}) {
  const services = fakeHttpServices();
  const server = createConversationWorkbenchHttpServer({ enabled: options.enabled ?? true, ...services, authenticate, authenticatedHandler:options.authenticatedHandler, publicOrigin: 'http://127.0.0.1' });
  const address = await listenConversationWorkbenchServer(server);
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await closeConversationWorkbenchServer(server); }
}

test('workbench schemas parse and OpenAPI 3.1 exposes every implemented route', () => {
  for (const file of ['workbench_bootstrap.schema.json', 'workbench_conversation_page.schema.json', 'workbench_conversation_detail.schema.json', 'workbench_delivery_action.schema.json', 'workbench_error.schema.json']) {
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(root, 'contracts', file), 'utf8')), file);
  }
  const openapi = fs.readFileSync(path.join(root, 'contracts/conversation_center.openapi.yaml'), 'utf8');
  assert.match(openapi, /^openapi: 3\.1\.0$/mu);
  for (const route of ['/workbench/bootstrap:', '/conversations/{sessionId}/handoff/request:', '/conversations/{sessionId}/transfer:', '/conversations/{sessionId}/read-cursor:', '/deliveries/{deliveryId}/retry:', '/deliveries/{deliveryId}/reconcile:', '/realtime/events:']) assert.match(openapi, new RegExp(route.replace(/[{}]/gu, '\\$&')));
});

test('opaque cursor round-trips normalized timestamp and session id', () => {
  const encoded = encodeConversationCursor({ last_activity_at: '2026-09-01 00:00:00', session_id: sessionId });
  assert.deepEqual(decodeConversationCursor(encoded), { last_activity_at: '2026-09-01 00:00:00', session_id: sessionId });
  assert.doesNotMatch(encoded, /userid|chatid|participant/iu);
});

test('opaque cursor rejects malformed, oversized, and structurally extended values', () => {
  for (const value of ['abc', 'A'.repeat(1025), Buffer.from(JSON.stringify({ v: 1, t: new Date().toISOString(), s: sessionId, x: 1 })).toString('base64url')]) {
    assert.throws(() => decodeConversationCursor(value), (error) => error.code === WORKBENCH_ERROR_CODES.cursorInvalid);
  }
});

test('disabled query service performs zero database and authorization calls', async () => {
  let calls = 0;
  const service = createConversationWorkbenchQueryService({ enabled: false, pool: { query: async () => { calls += 1; } }, authorize: { resolvePrincipal: async () => { calls += 1; } } });
  await assert.rejects(service.listConversations({}), (error) => error.code === WORKBENCH_ERROR_CODES.disabled);
  assert.equal(calls, 0);
});

test('list SQL applies authorization in WHERE before keyset ORDER BY and LIMIT', async () => {
  let statement = '';
  const pool = { query: async (sql) => { statement = sql; return { rows: [], rowCount: 0 }; } };
  const service = createConversationWorkbenchQueryService({ enabled: true, pool, authorize: fakeAuthorize() });
  await service.listConversations({ authContext: {}, state: 'open', limit: 30 });
  assert.ok(statement.indexOf('WHERE TRUE') >= 0);
  assert.ok(statement.indexOf('WHERE TRUE') < statement.indexOf('ORDER BY s.last_activity_at'));
  assert.ok(statement.indexOf('ORDER BY s.last_activity_at') < statement.lastIndexOf('LIMIT'));
  assert.doesNotMatch(statement, /\bOFFSET\b/iu);
});

test('query page limit and state filters fail closed', async () => {
  const service = createConversationWorkbenchQueryService({ enabled: true, pool: { query: async () => ({ rows: [] }) }, authorize: fakeAuthorize() });
  await assert.rejects(service.listConversations({ authContext: {}, limit: 101 }), (error) => error.code === WORKBENCH_ERROR_CODES.pageLimitInvalid);
  await assert.rejects(service.listConversations({ authContext: {}, state: 'ai_processing' }), (error) => error.code === WORKBENCH_ERROR_CODES.requestInvalid);
});

test('real item query construction preserves normal time ordering and safe sequence ordering in both directions',async()=>{
  for(const safeTimeline of [false,true])for(const page of [{},{before_sequence:'3'},{after_sequence:'1'}]){
    const statements=[];const pool={query:async(sql)=>{statements.push(sql);return {rows:statements.length===1?[{session_id:sessionId}]:[],rowCount:statements.length===1?1:0};}};
    const service=createConversationWorkbenchQueryService({enabled:true,pool,authorize:fakeAuthorize(),safeTimeline});
    await service.listConversationItems({authContext:{},sessionId,...page});assert.equal(statements.length,2);
    const direction=page.after_sequence?'ASC':'DESC',order=safeTimeline?`sequence_no ${direction}`:`occurred_at ${direction}, sequence_no ${direction}`;
    assert.ok(statements[1].includes('ORDER BY '+order+' LIMIT'));
    assert.equal(statements[1].includes('retention_until>platform.local_now()'),safeTimeline);
  }
});

test('HTTP server construction fails when authentication port is absent', () => {
  const services = fakeHttpServices();
  assert.throws(() => createConversationWorkbenchHttpServer({ enabled: true, ...services }), /AuthenticationPort/u);
});

test('HTTP API rejects unauthenticated and expired contexts without fallback', async () => {
  await withServer(async () => null, async (base) => {
    const response = await fetch(`${base}/api/workbench/bootstrap`); assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, WORKBENCH_ERROR_CODES.unauthenticated);
  });
  const expiredEpoch = String(Date.now() - 1);
  await withServer(async () => ({ principal_id: principalId, auth_method: 'COOKIE', expires_at: expiresAt(expiredEpoch), expires_epoch_ms: expiredEpoch, csrf_token: '0123456789abcdef' }), async (base) => {
    const response = await fetch(`${base}/api/realtime/events`); assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, WORKBENCH_ERROR_CODES.authExpired);
  });
});

test('catalog serializes final proof and principal lookup outcomes at the public HTTP boundary',async () => {
  const {createP2016TicketQuery} = await import('../app/server/src/p2-016-ticket-query.mjs');
  const {createWeb01WorkbenchQuery} = await import('../app/server/src/web01-workbench-query.mjs');
  const {createWeb01WorkbenchHttp} = await import('../app/server/src/web01-workbench-http.mjs');
  let mode;
  const pool = {async query(sql) {
    if (sql.includes('AS scope_valid')) {
      if (mode==='final lookup failure') throw new Error('private final SQL diagnostic');
      assert.equal(mode,'drift');
      return {rows:[{principal_valid:true,staff_admitted:true,session_valid:true,scope_valid:false}]};
    }
    assert.match(sql,/FROM pilot_ticket\.pilot_principal AS p/u);
    if (mode==='principal lookup failure') throw new Error('private principal diagnostic');
    if (mode==='missing') return {rowCount:0,rows:[]};
    return {rowCount:1,rows:[{id:principalId,display_name:'Synthetic',is_active:mode!=='inactive',
      roles:mode==='nonstaff'?['REPORTER']:['HANDLER'],team_ids:[]}]};
  }};
  const query = createWeb01WorkbenchQuery({pool,query:createP2016TicketQuery({pool,enabled:true})});
  const authenticate = async () => ({principal_id:principalId,auth_method:'COOKIE',expires_epoch_ms:expiresEpochMs()});
  await withServer(authenticate,async base => {
    for (const [outcome,status,code,retryable] of [
      ['drift',403,'P2_016_SCOPE_SNAPSHOT_CHANGED',true],
      ['principal lookup failure',503,'WORKBENCH_STORAGE_FAILED',true],
      ['final lookup failure',503,'WORKBENCH_STORAGE_FAILED',true],
      ['missing',403,'P2_016_FORBIDDEN',false],
      ['inactive',403,'P2_016_FORBIDDEN',false],
      ['nonstaff',403,'P2_016_FORBIDDEN',false],
    ]) {
      mode = outcome;
      const response = await fetch(base+'/api/workbench/service-catalog');
      assert.equal(response.status,status,outcome);
      assert.deepEqual(await response.json(),{error:{code,retryable}},outcome);
    }
  },{authenticatedHandler:createWeb01WorkbenchHttp(query)});
});

test('Cookie writes require exact origin, same-site context, constant-time CSRF and matching idempotency', async () => {
  const authenticate = async () => { const epoch = expiresEpochMs(); return { principal_id: principalId, auth_method: 'COOKIE', expires_at: expiresAt(epoch), expires_epoch_ms: epoch, csrf_token: '0123456789abcdef' }; };
  await withServer(authenticate, async (base) => {
    const id = crypto.randomUUID(); const body = JSON.stringify({ client_command_id: id, expected_row_version: 1, text: 'synthetic' });
    const headers = { 'content-type': 'application/json', 'idempotency-key': id, 'if-match': '"1"', origin: 'http://wrong.invalid', 'sec-fetch-site': 'same-origin', 'x-csrf-token': '0123456789abcdef' };
    let response = await fetch(`${base}/api/conversations/${sessionId}/messages`, { method: 'POST', headers, body });
    assert.equal(response.status, 403); assert.equal((await response.json()).error.code, WORKBENCH_ERROR_CODES.originInvalid);
    headers.origin = 'http://127.0.0.1'; headers['sec-fetch-site'] = 'cross-site';
    response = await fetch(`${base}/api/conversations/${sessionId}/messages`, { method: 'POST', headers, body }); assert.equal(response.status, 403);
    headers['sec-fetch-site'] = 'same-origin'; headers['x-csrf-token'] = 'bad';
    response = await fetch(`${base}/api/conversations/${sessionId}/messages`, { method: 'POST', headers, body }); assert.equal(response.status, 403);
    headers['x-csrf-token'] = '0123456789abcdef';
    response = await fetch(`${base}/api/conversations/${sessionId}/messages`, { method: 'POST', headers, body }); assert.equal(response.status, 202);
  });
});

test('Bearer mode requires Authorization header and tokens in query are forbidden', async () => {
  const authenticate = async () => { const epoch = expiresEpochMs(); return { principal_id: principalId, auth_method: 'BEARER', expires_at: expiresAt(epoch), expires_epoch_ms: epoch }; };
  await withServer(authenticate, async (base) => {
    let response = await fetch(`${base}/api/workbench/bootstrap?token=secret`); assert.equal(response.status, 401);
    const id = crypto.randomUUID(); response = await fetch(`${base}/api/conversations/${sessionId}/release`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': id, 'if-match': '"1"' }, body: JSON.stringify({ client_command_id: id, expected_row_version: 1 }) });
    assert.equal(response.status, 401);
  });
});

test('HTTP security headers contain strict CSP without inline or eval and no wildcard CORS', async () => {
  await withServer(async () => { const epoch = expiresEpochMs(); return { principal_id: principalId, auth_method: 'COOKIE', expires_at: expiresAt(epoch), expires_epoch_ms: epoch, csrf_token: '0123456789abcdef' }; }, async (base) => {
    const response = await fetch(`${base}/api/workbench/bootstrap`); assert.equal(response.status, 200);
    const csp = response.headers.get('content-security-policy'); assert.match(csp, /default-src 'self'/u); assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/u);
    assert.equal(response.headers.get('x-frame-options'), 'DENY'); assert.equal(response.headers.get('access-control-allow-origin'), null);
  });
});

test('non-JSON and oversized write bodies are rejected with stable public errors', async () => {
  const authenticate = async () => { const epoch = expiresEpochMs(); return { principal_id: principalId, auth_method: 'COOKIE', expires_at: expiresAt(epoch), expires_epoch_ms: epoch, csrf_token: '0123456789abcdef' }; };
  await withServer(authenticate, async (base) => {
    let response = await fetch(`${base}/api/conversations/${sessionId}/release`, { method: 'POST', body: 'x' }); assert.equal(response.status, 415);
    const id = crypto.randomUUID(); response = await fetch(`${base}/api/conversations/${sessionId}/release`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'x-csrf-token': '0123456789abcdef', 'idempotency-key': id, 'if-match': '"1"' }, body: JSON.stringify({ client_command_id: id, expected_row_version: 1, reason_code: 'X'.repeat(40_000) }) });
    assert.equal(response.status, 413);
  });
});

test('command facade delegates frozen control and communication ports without sender access', async () => {
  const calls = [];
  const facade = createConversationWorkbenchCommandFacade({ enabled: true, authorize: { ...fakeAuthorize(), isAdmin: () => true },
    controlService: { takeoverSession: async (command) => { calls.push(['takeover', command]); return { ok: true }; } },
    communicationService: { commitExternalMessage: async (command) => { calls.push(['reply', command]); return { command_status: 'COMMITTED' }; } },
    deliveryControl: { retry: async () => ({}), reconcile: async () => ({}) }, now: () => new Date('2026-09-01 08:00:00') });
  await facade.takeover({ authContext: {}, sessionId, body: { client_command_id: crypto.randomUUID(), expected_row_version: 1 } });
  await facade.reply({ authContext: {}, sessionId, body: { client_command_id: crypto.randomUUID(), expected_row_version: 2, text: 'reply' } });
  assert.equal(calls[0][0], 'takeover'); assert.equal(calls[1][0], 'reply');
  assert.equal(calls[1][1].command.destination_policy, 'SESSION_THREAD'); assert.equal(Object.hasOwn(calls[1][1].command, 'target_id'), false);
});

test('retiring the reference UI creates no Workbench database migration or preview command',()=>{
  assert.equal(fs.existsSync(path.join(root,'database/migrations/022_p2_006_workbench.sql')),false);
  const source=process.env.TS_MIGRATION_TEST_SOURCE_ROOT;assert.ok(source);
  assert.equal(fs.existsSync(path.join(source,'web/p2-workbench')),false);
  const scripts=JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8')).scripts;
  assert.equal(Object.hasOwn(scripts,'p2:006:preview'),false);assert.equal(Object.hasOwn(scripts,'p2:006:preview:check'),false);
});


test('authentication storage failure is retryable on the shell, REST and outer SSE handshake', async () => {
  let calls = 0;
  const {workbenchQuery} = await import('../app/server/src/workbench-errors.mjs');
  const pool = {query(){calls++;throw new Error('private session query');}};
  await withServer(() => workbenchQuery(pool,'session'), async base => {
    for (const route of ['/workbench/app/', '/api/workbench/bootstrap', '/api/realtime/events']) {
      const response = await fetch(base + route);
      assert.equal(response.status, 503, route);
      assert.deepEqual(await response.json(), { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true } });
      assert.equal(response.headers.get('set-cookie'), null);
    }
  });
  assert.equal(calls, 3);
});

test('conversation list distinguishes a failed query from an authorized empty page', async () => {
  let offline = true;
  const pool = { async query() {
    if (offline) throw new Error('private query diagnostic');
    return { rows: [], rowCount: 0 };
  } };
  const service = createConversationWorkbenchQueryService({ enabled: true, pool, authorize: fakeAuthorize() });
  await assert.rejects(service.listConversations({authContext:{}}), {code:'WORKBENCH_STORAGE_FAILED',status:503});
  offline = false;
  assert.deepEqual(await service.listConversations({authContext:{}}), {items:[], next_cursor:null});
});

test('search returns a retryable storage error when it cannot acquire a transaction', async () => {
  const {createWorkbenchSearch} = await import('../app/server/src/workbench-search.mjs');
  const {parseSearchRequest} = await import('../shared/workbench-search-contracts.mjs');
  const search = createWorkbenchSearch({enabled:true,features:{},cards:{},
    pool:{connect:async()=>{throw new Error('private connection diagnostic');}},
    query:{principal:async()=>({principal_id:principalId,roles:['ADMIN'],team_ids:[]})}});
  await assert.rejects(search.search({authContext:{principal_id:principalId},request:parseSearchRequest(new URLSearchParams())}),
    {status:503,code:'WORKBENCH_STORAGE_FAILED'});
});

test('a late reminder session query failure rolls back before any reminder is returned', async () => {
  const {createWorkbenchReminders} = await import('../app/server/src/workbench-reminders.mjs');
  const statements = [];
  const tx = {release(){}, async query(sql) {
    statements.push(sql);
    if (sql.includes('FROM pilot_ticket.workbench_auth_session')) throw new Error('private session query');
    if (sql.includes('AS high')) return {rows:[{high:'0',floor:'0',now:'2026-11-30 12:00:00.000000'}]};
    return {rows:[]};
  }};
  const reminders = createWorkbenchReminders({enabled:true,pool:{connect:async()=>tx},
    query:{principal:async()=>({principal_id:principalId,roles:['ADMIN'],team_ids:[]})}});
  await assert.rejects(reminders.page({authContext:{principal_id:principalId,session_id:sessionId,
    auth_method:'COOKIE',expires_epoch_ms:expiresEpochMs()},parameters:new URLSearchParams()}),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  assert.ok(statements.some(sql=>sql.includes('FROM pilot_ticket.workbench_auth_session')));
  assert.equal(statements.at(-1),'ROLLBACK');
});

test('an invalid bearer signature remains a non-retryable 401 across protected entry points',async()=>{
  await withServer(()=>{throw new Error('private signature diagnostic');},async base=>{
    for(const path of ['/workbench/app/','/api/workbench/bootstrap','/api/realtime/events']){
      const response=await fetch(base+path,{headers:{authorization:'Bearer synthetic'}});
      assert.equal(response.status,401);
      assert.deepEqual(await response.json(),{error:{code:'WORKBENCH_UNAUTHENTICATED',retryable:false}});
    }
  });
});

test('delivery binding and web-report cookie reads propagate SQL faults after admission',async()=>{
  const {createConversationDeliveryCommandPort}=await import('../app/server/src/p2-006-delivery-command-port.mjs');
  const {createWorkbenchWebReport}=await import('../app/server/src/workbench-web-report.mjs');
  const storage={status:503,code:'WORKBENCH_STORAGE_FAILED'},principal={principal_id:principalId};
  let offline=true,bindings=0,sessions=0;
  const pool={connect(){throw new Error('unexpected checkout');},async query(sql){
    if(sql.includes('AS delivery_id'))bindings++;
    else if(sql.includes(' AS current')) sessions++;
    else return {rows:[],rowCount:0};
    if(offline)throw new Error('private SQL diagnostic');
    return {rows:[],rowCount:0};
  }};
  const port=createConversationDeliveryCommandPort({pool,enabled:true,authorize:{resolvePrincipal:async()=>principal}});
  const delivery=()=>port.execute({authContext:principal,deliveryId:sessionId,clientCommandId:crypto.randomUUID(),action:'retry',reasonCode:'OPERATOR_RETRY',resolution:null});
  const reports=createWorkbenchWebReport({pool,enabled:true,ticketQuery:{principal:async()=>principal},
    query:{authorizedItem:async()=>({id:sessionId,kind:'ticket',intake_id:sessionId})},currentSessionPredicate:()=>({sql:'TRUE',values:[]})});
  const report=()=>reports.readView({...principal,auth_method:'COOKIE',expires_epoch_ms:expiresEpochMs()},'ticket',sessionId);
  await assert.rejects(delivery,storage);
  await assert.rejects(report,storage);
  offline=false;
  await assert.rejects(delivery,{status:404,code:'WORKBENCH_NOT_FOUND'});
  await assert.rejects(report,{status:401,code:'WORKBENCH_UNAUTHENTICATED'});
  assert.equal(bindings,2);assert.equal(sessions,2);
});

test('wait-vendor and return-to-dispatch distinguish a missing migration from a failed lookup',async()=>{
  const {createP2016TicketCommandFacade}=await import('../app/server/src/p2-016-ticket-command-facade.mjs');
  const {returnToDispatchMigrationReady}=await import('../app/server/scripts/ticket-return-to-dispatch-migrate.mjs');
  const {workbenchReader}=await import('../app/server/src/workbench-errors.mjs');
  let offline=true;
  const pool={connect(){throw new Error('unexpected checkout');},async query(){
    if(offline)throw new Error('private migration diagnostic');return {rows:[],rowCount:0};
  }};
  const facade=createP2016TicketCommandFacade({pool,enabled:true,ticketWaitingActionsEnabled:true,query:{}});
  const wait=()=>facade.perform({authContext:{principal_id:principalId},command:{action:'wait-vendor',ticket_id:sessionId,
    expected_version:1,client_command_id:crypto.randomUUID(),reason_code:'TEST',note:'internal',external_visible:false}});
  await assert.rejects(wait,{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  await assert.rejects(returnToDispatchMigrationReady(workbenchReader(pool)),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  offline=false;
  await assert.rejects(wait,{status:503,code:'P2_016_SELF_HANDLING_UNAVAILABLE'});
  assert.equal(await returnToDispatchMigrationReady(workbenchReader(pool)),false);
});

test('employee media metadata lookup distinguishes SQL failure, missing media and unready media',async()=>{
  const {createYxxH5Media}=await import('../app/server/src/yxx-h5-media.mjs');
  let row,offline=true;
  const media=createYxxH5Media({enabled:true,employeeReadEnabled:true,store:{close(){}},pool:{async query(){
    if(offline)throw new Error('private media diagnostic');return {rows:row?[row]:[]};
  }}});
  try {
    const read=()=>media.prepareEmployeeRead({ref:sessionId,variant:'PLAYABLE'});
    await assert.rejects(read,{status:503,code:'WORKBENCH_STORAGE_FAILED'});
    offline=false;await assert.rejects(read,{status:404,code:'YXX_MEDIA_NOT_FOUND'});
    row={kind:'VIDEO',playback_status:'PENDING'};
    await assert.rejects(read,{status:503,code:'YXX_MEDIA_PLAYBACK_UNAVAILABLE'});
    await assert.rejects(media.prepareEmployeeRead({ref:sessionId,variant:'ORIGINAL'}),{status:409,code:'YXX_MEDIA_NOT_READY'});
    const {createWorkbenchMediaHttp}=await import('../app/server/src/workbench-media-http.mjs');
    const http=createWorkbenchMediaHttp({enabled:true,media});
    const session=()=>({principal_id:principalId,auth_method:'COOKIE',employee_authenticated:true,expires_epoch_ms:expiresEpochMs()});
    try {
      await withServer(session,async base=>{
        const get=()=>fetch(base+'/api/workbench/media/web/'+sessionId);
        offline=true;
        const outage=await get();
        assert.equal(outage.status,503);
        assert.deepEqual(await outage.json(),{error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}});
        offline=false;
        const unready=await get();
        assert.equal(unready.status,503);
        assert.deepEqual(await unready.json(),{error:{code:'YXX_MEDIA_PLAYBACK_UNAVAILABLE',retryable:true}});
      },{authenticatedHandler:http.handler});
    } finally { await http.close(); }
  } finally { await media.close(); }
});

test('board and search preserve a database outage while decorating a ticket with H5 urgency',async()=>{
  const {createYxxH5Lifecycle}=await import('../app/server/src/yxx-h5-v2-lifecycle.mjs');
  const {createWeb01WorkbenchQuery}=await import('../app/server/src/web01-workbench-query.mjs');
  const {createWorkbenchSearch}=await import('../app/server/src/workbench-search.mjs');
  const {parseSearchRequest}=await import('../shared/workbench-search-contracts.mjs');
  let checkouts=0;
  const lifecycle=createYxxH5Lifecycle({scopeSecret:'s'.repeat(32),enabled:true,pool:{async connect(){
    checkouts++;throw new Error('private urgency diagnostic');
  }}});
  const item={id:sessionId,kind:'ticket'},actor={principal_id:principalId,roles:['ADMIN'],team_ids:[]};
  const tx={release(){},async query(sql){
    if(sql.includes(' AS valid'))return {rows:[{valid:true}]};
    if(sql.includes(' AS "from"'))return {rows:[{from:'2026-11-29 00:00:00',until:'2026-12-01 00:00:00'}]};
    if(sql.includes('AS web'))return {rows:[{web:true}]};
    if(sql.includes(' AS safety_signature FROM matched'))return {rows:[item]};
    return {rows:[]};
  }};
  const pool={connect:async()=>tx},query={principal:async()=>actor};
  const board=createWeb01WorkbenchQuery({pool,query,webReports:lifecycle});
  const storage={code:'WORKBENCH_STORAGE_FAILED',status:503};
  await assert.rejects(board.decorateWebReportUrgency([item]),storage);
  const search=createWorkbenchSearch({pool,query,enabled:true,features:{},currentSessionPredicate:()=>({sql:'TRUE',values:[]}),
    cards:{authorizedItem:async()=>item,projectSearchItems:async(_auth,items)=>items,decorateWebReportUrgency:board.decorateWebReportUrgency}});
  await assert.rejects(search.search({authContext:{principal_id:principalId,session_id:sessionId},
    request:parseSearchRequest(new URLSearchParams())}),storage);
  assert.equal(checkouts,2);
});

test('verified reporter search and admission propagate a storage outage without writing a FAILED receipt',async t=>{
  const {createWorkbenchReporterCandidates}=await import('../app/server/src/workbench-reporter-candidates.mjs');
  const {createWorkbenchManualReports}=await import('../app/server/src/workbench-manual-reports.mjs');
  const {workbenchQuery,WorkbenchError,WorkbenchStorageError}=await import('../app/server/src/workbench-errors.mjs');
  let faults=0,mode='query';
  const entered=Promise.withResolvers(),late=Promise.withResolvers();
  const lookup=({signal})=>{
    faults++;
    if(mode==='local')throw new WorkbenchError('WORKBENCH_STORAGE_FAILED',503);
    if(mode==='public')throw Object.assign(new Error('adapter unavailable'),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
    if(mode==='unknown')throw new Error('inconclusive verification');
    if(mode==='late'){entered.resolve(signal);return late.promise;}
    return workbenchQuery({query(){throw new Error('private directory diagnostic');}},'SELECT staff');
  };
  const directory={
    application:{sourceCorpScope:'corp',sourceAppScope:'app'},directorySourceScope:'DIRECTORY',
    verificationAuthority:{mappingConfigHash:'c'.repeat(64),mappingProofRef:'SYNTHETIC_MAPPING',proofKind:'SYNTHETIC',validationProfile:'ISOLATED_TEST'},
    port:{searchAuthorizedCandidates:lookup,verifyAuthorizedCandidate:lookup},
  };
  const candidates=createWorkbenchReporterCandidates({enabled:true,directory});
  const storage={status:503,code:'WORKBENCH_STORAGE_FAILED'};
  await assert.rejects(candidates.search(principalId,new URLSearchParams({q:'test'})),storage);
  const statements=[];
  const pool={connect:async()=>({release(){},async query(sql){
    statements.push(sql);
    return {rows:[],rowCount:sql.includes('FROM platform.schema_migration')?2:1};
  }})};
  const authContext={principal_id:principalId,expires_epoch_ms:expiresEpochMs()};
  const reports=createWorkbenchManualReports({enabled:true,reporterCandidatesEnabled:true,pool,
    reporterDirectory:directory,query:{principal:async()=>({principal_id:principalId,is_active:true,roles:['ADMIN'],team_ids:[]})}});
  const command={schema_version:1,client_command_id:crypto.randomUUID(),source:'PHONE',description:'synthetic',location:{unknown:true,text:null},
    reporter:{verification:'VERIFIED_SELECTION',candidate_ref:'synthetic_reporter_candidate_ref_01',candidate_version:'f'.repeat(64)}};
  const submit=()=>reports.handler({authContext,url:new URL('https://internal.invalid/api/workbench/reports'),request:{method:'POST'},
    readJson:async()=>command,validateWriteRequest(){},json(){assert.fail('unexpected business receipt');}});
  t.mock.timers.enable({apis:['setTimeout']});
  for(mode of ['query','local','public','unknown','late']){
    statements.length=0;
    const expected=mode==='unknown'?{status:503,code:'P2_016_ACTION_FAILED'}:storage;
    const rejected=assert.rejects(submit,expected);
    if(mode==='late'){
      const signal=await entered.promise;
      t.mock.timers.tick(1999);assert.equal(signal.aborted,false);
      t.mock.timers.tick(1);assert.equal(signal.aborted,true);
      try {
        await rejected;
        await assert.rejects(submit,{status:503,code:'P2_016_ACTION_FAILED'});
        assert.equal(faults,6,'the pending adapter still holds the single slot');
      } finally {late.reject(new WorkbenchStorageError());}
    }
    await rejected;
    assert.ok(statements.some(sql=>sql.includes('AS hash,i.manual_reporter_verification')), 'original target lookup ran');
    assert.ok(statements.some(sql=>sql.includes('p.is_active AND $2::bigint')), 'post-adapter creation authority checked');
    assert.ok(!statements.some(sql=>/^(INSERT|UPDATE|SAVEPOINT)/u.test(sql)), 'no failed receipt or business write');
  }
  assert.equal(faults,6);
});

test('single-item follow attention and save fail at the classified preflight before any receipt',async()=>{
  const {createWorkbenchFollow}=await import('../app/server/src/workbench-follow.mjs');
  let reads=0,checkouts=0;
  const pool={async query(){reads++;throw new Error('private follow schema');},connect(){checkouts++;throw new Error('unexpected ledger');}};
  const follow=createWorkbenchFollow({pool,query:{},reviews:{},enabled:true});
  const item={kind:'ticket',id:sessionId},input={authContext:{principal_id:principalId},...item};
  const storage={status:503,code:'WORKBENCH_STORAGE_FAILED'};
  await assert.rejects(follow.attention(input,item,[]),storage);
  await assert.rejects(follow.save({...input,body:{client_command_id:crypto.randomUUID(),canonical_item:item,following:true,expected_follow_version:'c'.repeat(64)}}),storage);
  assert.equal(reads,2);assert.equal(checkouts,0);
});

test('conversation sequence bounds accept signed bigint max and reject overflow before SQL',async()=>{
  const queries=[];
  const pool={async query(sql,values){queries.push(values);return {rows:[{session_id:sessionId}],rowCount:1};}};
  const service=createConversationWorkbenchQueryService({enabled:true,pool,authorize:fakeAuthorize()});
  const base={authContext:{principal_id:principalId},sessionId};
  for(const field of ['before_sequence','after_sequence']){
    queries.length=0;
    for(const invalid of ['9223372036854775808','9999999999999999999','01','-1']){
      await assert.rejects(service.listConversationItems({...base,[field]:invalid}),{status:400,code:'WORKBENCH_REQUEST_INVALID'});
    }
    assert.equal(queries.length,0);
    for(const value of ['0','9223372036854775807']){
      const reader={async query(sql,values){queries.push(values);return sql.includes('FROM conversation.item\n')?{rows:[],rowCount:0}:{rows:[{session_id:sessionId}],rowCount:1};}};
      await createConversationWorkbenchQueryService({enabled:true,pool:reader,authorize:fakeAuthorize()}).listConversationItems({...base,[field]:value});
      assert.equal(queries.at(-1)[2],value);
    }
  }
});

test('manual review detail propagates a failed second snapshot read after material succeeded',async()=>{
  const {createP2016ManualReviewFacade}=await import('../app/server/src/p2-016-manual-review-facade.mjs');
  let reads=0;
  const pool={connect(){throw new Error('unexpected checkout');},async query(sql){
    const rows=sql.includes('manual_report_snapshot AS snapshot') ? snapshot()
      : sql.includes('SELECT review.id::text') ? [{id:sessionId,service_intake_id:sessionId,status:'PENDING'}]
      : sql.includes('SELECT d.source_hash') ? [{service_intake_id:sessionId,journey_id:sessionId,channel_leg_id:null,source_kind:'MANUAL',
        source_hash:'a'.repeat(64),source_window_start_sequence:1,source_window_end_sequence:1,source_message_count:1}]
      : sql.includes('FROM information_schema.columns') ? [{count:3}]
      : sql.includes('SELECT j.id::text') ? [{id:sessionId}] : [];
    return {rows,rowCount:rows.length};
  }};
  function snapshot(){
    if(++reads===2)throw new Error('private final snapshot failure');
    return [{id:sessionId,actor:principalId,snapshot:{source:'PHONE',description:'synthetic',location:{unknown:true,text:null},
      reporter:{verification:'UNVERIFIED',name:'a',contact:'123',department:null},identity_source:'HAND_ENTERED',manual_contact_required:true,external_notification:false}}];
  }
  const reviews=createP2016ManualReviewFacade({pool,enabled:true,workspaceEnabled:true,manualSourceEnabled:true,
    query:{principal:async()=>({principal_id:principalId,roles:['ADMIN'],team_ids:[]})}});
  await assert.rejects(reviews.getManualReviewDetail({authContext:{},reviewId:sessionId}),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  assert.equal(reads,2);
});

test('attachment metadata preserves a classified store outage and its ordinary unavailable-files response',async()=>{
  const {createWorkbenchAttachments}=await import('../app/server/src/workbench-attachments.mjs');
  const {WorkbenchStorageError}=await import('../app/server/src/workbench-errors.mjs');
  let fault=new WorkbenchStorageError();
  const attachments=createWorkbenchAttachments({enabled:true,pool:{query:async()=>({rows:[]})},query:{authorizedItem:async()=>({id:sessionId})},
    store:{entries:async()=>{throw fault;},close(){}}});
  const session=()=>({principal_id:principalId,auth_method:'COOKIE',expires_epoch_ms:expiresEpochMs()});
  try{
    await withServer(session,async base=>{
      const url=base+'/api/workbench/items/ticket/'+sessionId+'/attachments';
      const outage=await fetch(url);assert.equal(outage.status,503);assert.deepEqual(await outage.json(),{error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}});
      fault=new Error('manifest unavailable');const missing=await fetch(url);
      assert.equal(missing.status,200);assert.deepEqual(await missing.json(),{available:false,reason:'STORAGE_UNAVAILABLE',items:[],truncated:false});
    },{authenticatedHandler:attachments.handler});
  }finally{await attachments.close();}
});

test('web reporter profile rechecks its binding and READ after either provider or storage failure',async()=>{
  const {createWorkbenchWebReport}=await import('../app/server/src/workbench-web-report.mjs');
  const {applicationRecipientProof}=await import('../app/server/src/yxx-application-member-auth.mjs');
  const {WorkbenchStorageError}=await import('../app/server/src/workbench-errors.mjs');
  const scope={scopeHash:'b'.repeat(64),sourceCorpScope:'corp',sourceAppScope:'app'},recipient='synthetic-member',secret='s'.repeat(32);
  const binding={recipient,binding:scope.scopeHash,proof:applicationRecipientProof(secret,scope,recipient)};
  let fault=new WorkbenchStorageError(),bindings=0,proofs=0;
  const pool={async query(sql){
    if(sql.includes('AS recipient')){bindings++;return {rows:[binding]};}
    assert.match(sql,/AS readable/u);proofs++;return {rows:[{current:true,readable:true}]};
  }};
  const reports=createWorkbenchWebReport({pool,enabled:true,localTestProfile:true,query:{authorizedItem:async()=>({kind:'ticket',id:sessionId,intake_id:sessionId})},
    ticketQuery:{principal:async()=>({principal_id:principalId,roles:['ADMIN'],team_ids:[]})},
    reporterProfile:{corpId:'corp',agentId:'app',secret,read:async()=>{throw fault;}}});
  const read=()=>reports.readReporterProfile({principal_id:principalId,expires_epoch_ms:expiresEpochMs()},'ticket',sessionId);
  await assert.rejects(read,{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  fault=new Error('external provider unavailable');assert.deepEqual(await read(),{name:null,department:null,source:'UNAVAILABLE'});
  assert.equal(bindings,4);assert.equal(proofs,4);
});

test('legacy internal note replays its actor-scoped receipt after commit acknowledgement loss and a version change',async()=>{
  const {createCommunicationService}=await import('../app/server/src/p2-004-communication-core.mjs');
  let durable,pending,version=1,actor=principalId,allowed=true,inserts=0;
  const steps=[],messageId=crypto.randomUUID(),empty={rowCount:0,rows:[]};
  const pool={async connect(){return {release(){},async query(sql,values){
    if(sql==='BEGIN'){pending=undefined;return empty;}
    if(sql==='ROLLBACK'){pending=undefined;return empty;}
    if(sql==='COMMIT'){
      if(pending){durable=pending;pending=undefined;throw new Error('commit acknowledgement lost');}
      return empty;
    }
    if(sql.includes('WITH locked_thread'))return {rowCount:1,rows:[{session_id:sessionId,session_status:'ACTIVE',row_version:version}]};
    if(sql.includes('FROM communication.message')){
      steps.push('receipt');return durable&&values[1]===durable.uuid?{rowCount:1,rows:[durable]}:empty;
    }
    if(sql.includes('FROM communication.outbox'))return empty;
    assert.match(sql,/INSERT INTO communication\.message/u);
    inserts++;pending={id:messageId,created_at:'2026-11-28 12:00:00',sender_principal_id:values[2],uuid:values[8],command_hash:values[9]};
    return {rowCount:1,rows:[pending]};
  }}}};
  const communicationService=createCommunicationService({enabled:true,pool,reporterPrivateReplies:false,
    authorizeCommand:async()=>{steps.push('authorize');return allowed;}});
  const authorize={...fakeAuthorize(),resolvePrincipal:async()=>({principal_id:actor})};
  const facade=createConversationWorkbenchCommandFacade({enabled:true,authorize,communicationService,controlService:{},deliveryControl:{}});
  const body={text:'internal note',client_command_id:crypto.randomUUID(),expected_row_version:1};
  const send=(overrides={})=>facade.internalNote({authContext:{},sessionId,body:{...body,...overrides}});
  await assert.rejects(send(),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  assert.equal(durable.id,messageId);version=2;
  steps.length=0;allowed=false;
  await assert.rejects(send(),{status:403,code:'WORKBENCH_FORBIDDEN'});assert.deepEqual(steps,['authorize']);
  allowed=true;steps.length=0;
  const replay=await send();assert.deepEqual(steps,['authorize','receipt']);
  assert.equal(replay.message_id,messageId);assert.equal(replay.replayed,true);assert.equal(replay.command_status,'REPLAYED');
  for(const change of [{text:'changed'},{client_command_id:crypto.randomUUID()}]){
    await assert.rejects(send(change),{status:409,code:'WORKBENCH_VERSION_CONFLICT'});
  }
  actor=crypto.randomUUID();
  await assert.rejects(send(),{status:409,code:'WORKBENCH_VERSION_CONFLICT'});
  assert.equal(inserts,1);
});

test('invalid message text and supplement targets return 400 before the Communication transaction',async()=>{
  const {createCommunicationService}=await import('../app/server/src/p2-004-communication-core.mjs');
  let checkouts=0;
  const communicationService=createCommunicationService({enabled:true,reporterPrivateReplies:true,
    pool:{async connect(){checkouts++;throw new Error('unexpected checkout');}}});
  const facade=createConversationWorkbenchCommandFacade({enabled:true,authorize:fakeAuthorize(),communicationService,controlService:{},deliveryControl:{}});
  const base={client_command_id:crypto.randomUUID(),expected_row_version:1,text:'reply'};
  const invalid={status:400,code:'WORKBENCH_REQUEST_INVALID'};
  for(const text of ['a\u0000b','\ud800']){
    const input={authContext:{},sessionId,body:{...base,text}};
    await assert.rejects(facade.internalNote(input),invalid);
    await assert.rejects(facade.reply(input),invalid);
    await assert.rejects(facade.reply({...input,body:{...input.body,message_type:'template_card'}}),invalid);
  }
  await assert.rejects(facade.reply({authContext:{},sessionId,body:{...base,follow_up_target:{}}}),invalid);
  assert.equal(checkouts,0);
});

test('list cursors reject invalid local timestamps and ticket event ordinals fit PostgreSQL integer',async()=>{
  const {createP2016TicketQuery}=await import('../app/server/src/p2-016-ticket-query.mjs');
  const {createP2016ManualReviewFacade}=await import('../app/server/src/p2-016-manual-review-facade.mjs');
  const {createP2012IncidentQuery}=await import('../app/server/src/p2-012-incident-query.mjs');
  const {cursorP2016}=await import('../app/server/src/p2-016-domain-contracts.mjs');
  const {cursor}=await import('../app/server/src/p2-012-domain-contracts.mjs');
  const statements=[],pool={async connect(){assert.fail('unexpected checkout');},async query(sql,values){
    statements.push({sql,values});
    return sql.includes('FROM pilot_ticket.ticket t WHERE t.id=')?{rowCount:1,rows:[{id:sessionId}]}:{rowCount:0,rows:[]};
  }};
  const authContext={},authorization=fakeAuthorize();
  const tickets=createP2016TicketQuery({enabled:true,pool,authorization});
  const reviews=createP2016ManualReviewFacade({enabled:true,pool,query:tickets});
  const incidents=createP2012IncidentQuery({enabled:true,pool,authorization});
  const conversations=createConversationWorkbenchQueryService({enabled:true,pool,authorize:authorization});
  for(const at of ['bad','2026-02-30 00:00:00']){
    const conv=Buffer.from(JSON.stringify({v:1,t:at,s:sessionId})).toString('base64url');
    await assert.rejects(conversations.listConversations({authContext,cursor:conv}),{status:400,code:'WORKBENCH_CURSOR_INVALID'});
    await assert.rejects(tickets.list({authContext,cursor:cursorP2016({v:1,state:'queued',at,id:sessionId})}),{status:400,code:'P2_016_CURSOR_INVALID'});
    await assert.rejects(reviews.listManualReviews({authContext,cursor:cursorP2016({priority:null,page:{priority_rank:1,created_at:at,id:sessionId}})}),{status:400,code:'P2_016_CURSOR_INVALID'});
    for(const kind of ['incident','candidate']){
      await assert.rejects(incidents.list({authContext,kind,after:cursor({kind,state:null,at,id:sessionId})}),{status:400,code:'P2_012_CURSOR_INVALID'});
    }
  }
  const events=(ordinal)=>tickets.events({authContext,ticketId:sessionId,cursor:cursorP2016({ticket:sessionId,ordinal})});
  for(const overflow of [2147483648,Number.MAX_SAFE_INTEGER])await assert.rejects(events(overflow),{status:400,code:'P2_016_CURSOR_INVALID'});
  assert.deepEqual(statements,[]);
  for(const ordinal of [0,2147483647]){
    assert.deepEqual(await events(ordinal),{items:[],next_cursor:null});
    assert.match(statements.at(-1).sql,/event_ordinal>\$2/u);assert.equal(statements.at(-1).values[1],ordinal);
  }
});

test('standalone Control and Communication return their storage failures and the workbench maps each to 503',async()=>{
  const {createPilotConversationControlAuthorization,createConversationControlService,createAssignedCommunicationAuthorizer}=await import('../app/server/src/p2-005-conversation-control.mjs');
  const {createCommunicationService}=await import('../app/server/src/p2-004-communication-core.mjs');
  let faults=0,rollbacks=0;
  const observed=[],pool={async connect(){return {query:pool.query,release(){}};},async query(sql){
    if(sql.includes('FROM pilot_ticket.pilot_principal p')){faults++;throw new Error('principal query timed out');}
    if(sql.includes('FROM conversation.session'))return {rowCount:1,rows:[{id:sessionId,session_id:sessionId,status:'ACTIVE',session_status:'ACTIVE',row_version:1}]};
    if(sql==='ROLLBACK')rollbacks++;
    return {rowCount:0,rows:[]};
  }};
  const control=createConversationControlService({pool,enabled:true,authorize:createPilotConversationControlAuthorization({pool}),
    realtimeAppender(){assert.fail('unexpected write');},onInternalError:error=>observed.push(error)});
  const communication=createCommunicationService({enabled:true,pool,authorizeCommand:createAssignedCommunicationAuthorizer({controlService:control})});
  const command={session_id:sessionId,expected_row_version:1,client_command_id:crypto.randomUUID(),text:'message',privacy_class:'INTERNAL',retention_until:'2099-01-01 08:00:00'};
  const actor={principal_id:principalId};
  const controlFailure={ok:false,error:{code:'CONVERSATION_CONTROL_STORAGE_FAILED',retryable:true}};
  const communicationFailure={ok:false,error:{code:'COMMUNICATION_DELIVERY_STORAGE_FAILED',retryable:true}};
  assert.deepEqual(await control.getAssignment({sessionId,actor}),controlFailure);
  assert.deepEqual(await control.getHandoff({sessionId,actor}),controlFailure);
  assert.deepEqual(await communication.commitInternalNote({command,actor}),communicationFailure);
  assert.deepEqual(await communication.commitExternalMessage({command,actor}),communicationFailure);

  const facade=createConversationWorkbenchCommandFacade({enabled:true,authorize:fakeAuthorize(),controlService:control,communicationService:communication,deliveryControl:{}});
  const body={...command,expected_cursor_row_version:0,last_read_sequence:0};
  for(const method of ['advanceReadCursor','internalNote','reply']){
    await assert.rejects(facade[method]({authContext:{},sessionId,body}),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  }
  assert.equal(faults,7);assert.equal(rollbacks,7);assert.equal(observed.length,3);
  assert.ok(observed.every(error=>error instanceof Error));
});

test('a verified report rolls back a started receipt when its directory proof expires inside admission',async t=>{
  const {createT18Directory}=await import('./helpers/t18-verified-fixture.mjs');
  const {createWorkbenchManualReports}=await import('../app/server/src/workbench-manual-reports.mjs');
  const now=Date.now();t.mock.timers.enable({apis:['Date'],now});
  const directory=createT18Directory();directory.setPrincipal(principalId);
  const statements=[];let receipt;
  const pool={async connect(){return {release(){},async query(sql,values){
    statements.push(sql);
    if(sql.startsWith('INSERT INTO pilot_ticket.ticket_command_receipt')){
      receipt={id:crypto.randomUUID(),command_hash:values[2],state:'STARTED'};
    }
    if(sql.includes('WHERE command_scope=$1 AND client_command_id=$2::uuid FOR UPDATE')){
      assert.ok(receipt);return {rowCount:1,rows:[receipt]};
    }
    if(sql==='SAVEPOINT p2016_business')t.mock.timers.setTime(now+300_000);
    if(sql==='ROLLBACK')receipt=undefined;
    return {rows:[],rowCount:sql.includes('FROM platform.schema_migration')?2:1};
  }}}};
  const reports=createWorkbenchManualReports({enabled:true,reporterCandidatesEnabled:true,pool,
    reporterDirectory:directory.directory,query:{principal:fakeAuthorize().resolvePrincipal}});
  const {candidate_ref,candidate_version}=directory.candidate;
  const input={schema_version:1,client_command_id:crypto.randomUUID(),source:'PHONE',description:'synthetic',location:{unknown:true,text:null},
    reporter:{verification:'VERIFIED_SELECTION',candidate_ref,candidate_version}};
  await assert.rejects(reports.handler({authContext:{principal_id:principalId,expires_epoch_ms:String(now+600_000)},
    url:new URL('https://internal.invalid/api/workbench/reports'),request:{method:'POST'},
    readJson:async()=>input,validateWriteRequest(){},json(){assert.fail('unexpected receipt');}}),{status:503,code:'P2_016_ACTION_FAILED'});
  assert.equal(directory.calls.verify,1);assert.ok(statements.includes('SAVEPOINT p2016_business'));
  assert.equal(statements.at(-1),'ROLLBACK');assert.equal(receipt,undefined);
  assert.ok(!statements.some(sql=>sql.includes("SET state='FAILED'")));
});
