import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import yaml from 'js-yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import {createRealtimeSseHandler, createRealtimeWakeupHub} from '../app/server/src/p2-003-realtime-sse.mjs';
import path from 'node:path';
import { encodeConversationCursor, decodeConversationCursor, createConversationWorkbenchQueryService, WorkbenchError, WORKBENCH_ERROR_CODES } from '../app/server/src/p2-006-workbench-query.mjs';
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
  const server = createConversationWorkbenchHttpServer({ enabled: options.enabled ?? true, ...services, authenticate, sseHandler:options.sseHandler, authenticatedHandler:options.authenticatedHandler, publicOrigin: 'http://127.0.0.1' });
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
      assert.equal(mode,'drift');
      return {rows:[{principal_valid:true,staff_admitted:true,session_valid:true,scope_valid:false}]};
    }
    assert.match(sql,/FROM pilot_ticket\.pilot_principal AS p/u);
    if (mode==='missing') return {rowCount:0,rows:[]};
    return {rowCount:1,rows:[{id:principalId,display_name:'Synthetic',is_active:mode!=='inactive',
      roles:mode==='nonstaff'?['REPORTER']:['HANDLER'],team_ids:[]}]};
  }};
  const query = createWeb01WorkbenchQuery({pool,query:createP2016TicketQuery({pool,enabled:true})});
  const authenticate = async () => ({principal_id:principalId,auth_method:'COOKIE',expires_epoch_ms:expiresEpochMs()});
  await withServer(authenticate,async base => {
    for (const [outcome,status,code,retryable] of [
      ['drift',403,'P2_016_SCOPE_SNAPSHOT_CHANGED',true],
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


test('SSE pre-stream HTTP 503 bodies validate against the route OpenAPI response', async () => {
  const read = name => fs.readFileSync(path.join(root, 'contracts', name), 'utf8');
  const spec = yaml.load(read('conversation_center.openapi.yaml'));
  const response = spec.paths['/realtime/events'].get.responses['503'].content['application/json'].schema;
  const ajv = new Ajv2020({strict:false});
  for (const file of ['conversation_realtime_fallback.schema.json','workbench_error.schema.json']) {
    ajv.addSchema(JSON.parse(read(file)), file);
  }
  const validate = ajv.compile({...response, components:spec.components});
  assert.equal(validate({error:{code:'UNDECLARED_503',retryable:true}}),false);
  const auth = () => ({principal_id:principalId, auth_method:'COOKIE', expires_epoch_ms:expiresEpochMs()});
  const scope = () => ({allowed_session_ids:[],allowed_thread_ids:[],allow_system_events:true,allow_restricted_admin:false});
  const hub = createRealtimeWakeupHub({maxClients:1});
  const lease = hub.trySubscribe(()=>{});
  assert.ok(lease);
  const handler = options => createRealtimeSseHandler({authenticate:auth,authorize:scope,...options});
  const revoked = Proxy.revocable({},{}); revoked.revoke();
  const cases = [
    [503,'WORKBENCH_DISABLED', {enabled:false}],
    [503,'WORKBENCH_SSE_UNAVAILABLE', {}],
    ...['WORKBENCH_AUTH_NOT_READY','WORKBENCH_AUTH_BUSY'].map(code =>
      [503,code,{authenticate:()=>{throw new WorkbenchError(code,503);}}]),
    [503,'WORKBENCH_STORAGE_FAILED',{authenticate:()=>{throw Object.assign(new Error('（合成）'),{code:'57014'});}}],
    [503,'CONVERSATION_REALTIME_DISABLED',{sseHandler:handler({enabled:false})}],
    [503,'CONVERSATION_REALTIME_DISABLED',{sseHandler:handler({enabled:false}),query:'?cursor=9'}],
    [503,'CONVERSATION_REALTIME_CAPACITY_REACHED',{sseHandler:handler({enabled:true,wakeupHub:hub,maxClients:1})}],
    [503,'CONVERSATION_REALTIME_STORAGE_FAILED',{sseHandler:handler({enabled:true,eventStore:{getReplayWindow(){throw Error('（合成）');}}})}],
    [400,'CONVERSATION_REALTIME_EVENT_INVALID',{sseHandler:handler({}),query:'?scope=invalid'}],
    [400,'CONVERSATION_REALTIME_CURSOR_INVALID',{sseHandler:handler({}),headers:{'last-event-id':'9223372036854775808'}}],
    [403,'CONVERSATION_REALTIME_FORBIDDEN',{sseHandler:handler({authorize:()=>{throw revoked.proxy;}})}],
  ];
  try {
    for (const [status,code,options] of cases) {
      await withServer(options.authenticate??auth, async origin => {
        const result = await fetch(origin+'/api/realtime/events'+(options.query??''),{headers:options.headers});
        const body = await result.json();
        assert.equal(result.status,status,code);
        assert.equal(body.error.code,code);
        if (status===503) {
          assert.ok(validate(body),JSON.stringify(validate.errors));
          assert.equal(validate({...body,error:{...body.error,code:'UNDECLARED_503'}}),false);
        }
      }, options);
      await options.sseHandler?.close();
    }
  } finally { lease.release(); hub.close(); }
});

test('conversation list SQL preserves a typed denial, maps storage timeouts to 503 and other failures to 500',async()=>{
  const denial=Object.assign(new WorkbenchError(WORKBENCH_ERROR_CODES.forbidden,403),{cause:{code:'57014'}});
  for(const [failure,status,code] of [[denial,403,denial.code],[{code:'57014'},503,WORKBENCH_ERROR_CODES.storageFailed],
    [new Error('（合成）'),500,WORKBENCH_ERROR_CODES.storageFailed]]){
    const service=createConversationWorkbenchQueryService({enabled:true,pool:{query:async()=>{throw failure;}},authorize:fakeAuthorize()});
    await assert.rejects(service.listConversations({authContext:{}}),{status,code});
  }
});

test('employee media verification keeps typed denials and reports database timeouts before headers',async()=>{
  const {createWorkbenchMediaHttp}=await import('../app/server/src/workbench-media-http.mjs');
  for(const [failure,status,code] of [[{code:'55P03'},503,'WORKBENCH_STORAGE_FAILED'],
    [Object.assign(new WorkbenchError('P2_016_FORBIDDEN',403),{cause:{code:'55P03'}}),403,'P2_016_FORBIDDEN'],
    [Object.assign(new Error('（合成）',{cause:{code:'57014'}}),{status:403,code:'P2_016_FORBIDDEN'}),403,'P2_016_FORBIDDEN']]){
    const media=createWorkbenchMediaHttp({enabled:true,verifyLocalEmployee:async()=>{throw failure;}});
    try{
      await withServer(()=>({auth_method:'COOKIE',principal_id:principalId,expires_epoch_ms:expiresEpochMs()}),async origin=>{
        const response=await fetch(origin+'/api/workbench/media/web/'+sessionId);
        assert.equal(response.status,status);
        assert.deepEqual(await response.json(),{error:{code,retryable:status===503}});
      },{authenticatedHandler:media.handler});
    }finally{await media.close();}
  }
});

test('every authenticated dispatcher rule binds the original Cookie unless it names a specific mutation and reason',async()=>{
  const {authenticatedWorkbenchRoutes,workbenchReadPosts}=await import('../app/server/src/p2-006-workbench-http.mjs');
  const {READ_SESSION}=await import('../app/server/src/platform/transient-storage-failure.mjs');
  let proofs=0,dispatches=0;
  const authenticate=()=>({auth_method:'COOKIE',principal_id:principalId,expires_epoch_ms:expiresEpochMs(),
    [READ_SESSION]:()=>{proofs++;throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated,401);}});
  await withServer(authenticate,async origin=>{
    const rules=new Set();
    for(const {method,path,exemption} of authenticatedWorkbenchRoutes){
      const key=method+' '+path;
      assert.ok(!rules.has(key),key);rules.add(key);
      if(exemption!==undefined){assert.equal(method,'POST',key);assert.ok(!path.includes('*'),key);assert.match(exemption,/^Mutation: \S/u,key);assert.ok(!Object.values(workbenchReadPosts).includes(path),key);}
      const concrete=path.replaceAll(':legacyId',sessionId).replaceAll(':id',sessionId).replaceAll(':hash','a'.repeat(64)).replace('*','future/read');
      for(const verb of method==='*'?['POST','PATCH']:[method]){
        const startProofs=proofs,startDispatches=dispatches;
        const response=await fetch(origin+concrete,{method:verb,headers:{cookie:'session=synthetic'}});
        assert.equal(dispatches,startDispatches+1,key);assert.equal(proofs,startProofs+(exemption?0:1),key);
        assert.equal(response.status,exemption?503:401,key);
        if(verb==='HEAD')assert.equal(await response.text(),'');
        else assert.deepEqual(await response.json(),{error:{code:exemption?'WORKBENCH_STORAGE_FAILED':'WORKBENCH_UNAUTHENTICATED',retryable:Boolean(exemption)}},key);
      }
    }
    for(const method of ['GET','HEAD','*'])assert.ok(rules.has(method+' /api/*'),method);
    for(const path of Object.values(workbenchReadPosts))assert.ok(rules.has('POST '+path),path);
  },{authenticatedHandler:async()=>{dispatches++;throw {code:'57014'};}});
});

test('employee media GET and HEAD recheck the bound Cookie before a pre-header storage response',async t=>{
  const {createWorkbenchMediaHttp}=await import('../app/server/src/workbench-media-http.mjs');
  const {READ_SESSION}=await import('../app/server/src/platform/transient-storage-failure.mjs');
  for(const method of ['GET','HEAD'])for(const revoked of [false,true])await t.test(`${method} ${revoked?'revoked':'active'}`,async()=>{
    const trace=[];
    const media=createWorkbenchMediaHttp({enabled:true,media:{prepareEmployeeRead:async()=>{trace.push('read');throw {code:'57014'};}}});
    try{
      await withServer(()=>({auth_method:'COOKIE',principal_id:principalId,employee_authenticated:true,expires_epoch_ms:expiresEpochMs(),
        [READ_SESSION]:()=>{trace.push('original Cookie');if(revoked)throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated,401);}}),async origin=>{
        const response=await fetch(origin+'/api/workbench/media/web/'+sessionId,{method,headers:{cookie:'session=synthetic'}});
        assert.equal(response.status,revoked?401:503);
        if(method==='HEAD')assert.equal(await response.text(),'');
        else assert.deepEqual(await response.json(),{error:{code:revoked?'WORKBENCH_UNAUTHENTICATED':'WORKBENCH_STORAGE_FAILED',retryable:!revoked}});
        assert.deepEqual(trace,['read','original Cookie']);
      },{authenticatedHandler:media.handler});
    }finally{await media.close();}
  });
});

test('legacy list limits bind the same SQL page size for all accepted integer spellings',async()=>{
  let bound;
  const pool={query:async(_sql,values)=>{bound=values.at(-1);return {rows:[]};}};
  const service=createConversationWorkbenchQueryService({enabled:true,pool,authorize:fakeAuthorize()});
  for(const [value,limit] of [['1',1],['01',1],['1.0',1],[' 1 ',1],['+1',1],['1e1',10],['0x10',16],['',30],[undefined,30],['100.0',100]]){
    assert.deepEqual(await service.listConversations({authContext:{},limit:value}),{items:[],next_cursor:null});
    assert.equal(bound,limit+1);
  }
  assert.deepEqual(await service.listConversations({authContext:{},cursor:''}),{items:[],next_cursor:null});
  for(const value of ['1.5','0','101','bad','Infinity',' '])
    await assert.rejects(service.listConversations({authContext:{},limit:value}),{status:400,code:'WORKBENCH_PAGE_LIMIT_INVALID'});
});

test('legacy reporter timeline rejects either order of a repeated cursor or limit before calling the timeline',async()=>{
  const {createP2016ReporterHttp}=await import('../app/server/src/p2-016-reporter-http.mjs');
  let calls=0;
  const handler=createP2016ReporterHttp({enabled:true,publicOrigin:'https://example.invalid',access:{},
    timeline:{timeline:async()=>{calls++;return {items:[]};}}});
  await withServer(()=>({auth_method:'COOKIE',principal_id:principalId,expires_epoch_ms:expiresEpochMs()}),async origin=>{
    const path=origin+'/api/reporter/tickets/'+'a'.repeat(32)+'/timeline?',headers={cookie:'p2016_reporter=synthetic'};
    assert.equal((await fetch(path+'limit=1',{headers})).status,200);
    for(const query of ['limit=1&limit=2147483648','limit=2147483648&limit=1','cursor=good&cursor=bad','cursor=bad&cursor=good']){
      const response=await fetch(path+query,{headers});
      assert.equal(response.status,400,query);
      assert.deepEqual(await response.json(),{error:{code:'P2_016_INPUT_INVALID',retryable:false}});
    }
    assert.equal(calls,1);
  },{authenticatedHandler:handler});
});

test('source-group list rechecks ADMIN before returning a failed required lookup',async()=>{
  const {createWorkbenchSourceGroups}=await import('../app/server/src/workbench-source-groups.mjs');
  const {createWeb01WorkbenchHttp}=await import('../app/server/src/web01-workbench-http.mjs');
  let admin=true,checks=0;
  const query={principal:async()=>{checks++;return {principal_id:principalId,roles:[admin?'ADMIN':'HANDLER']};}};
  const pool={query:async()=>{admin=false;throw Object.assign(new Error('（合成）'),{code:'57014'});}};
  const groups=createWorkbenchSourceGroups({pool,query});
  await withServer(()=>({auth_method:'COOKIE',principal_id:principalId,expires_epoch_ms:expiresEpochMs()}),async origin=>{
    const response=await fetch(origin+'/api/workbench/source-groups');
    assert.equal(response.status,403);
    assert.deepEqual(await response.json(),{error:{code:'P2_016_FORBIDDEN',retryable:false}});
    assert.equal(checks,2);
  },{authenticatedHandler:createWeb01WorkbenchHttp({},groups)});
});

test('concrete staff HTTP reads recheck the very Cookie revoked at the query port',async t=>{
  const {authenticatedWorkbenchRoutes,workbenchReadPosts}=await import('../app/server/src/p2-006-workbench-http.mjs');
  const {createWorkbenchManualReports}=await import('../app/server/src/workbench-manual-reports.mjs');
  const {READ_SESSION}=await import('../app/server/src/platform/transient-storage-failure.mjs');
  const {createWorkbenchSearchHttp}=await import('../app/server/src/workbench-search-http.mjs');
  const {createWorkbenchActivityHttp}=await import('../app/server/src/workbench-activity-http.mjs');
  const {createP2016WorkbenchHttp}=await import('../app/server/src/p2-016-workbench-http.mjs');
  const {parseSearchRequest}=await import('../shared/workbench-search-contracts.mjs');
  const {createWorkbenchNotificationOptions}=await import('../app/server/src/human-workbench-configuration.mjs');
  const {createYxxDelegatedIdentityMapping}=await import('../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs');
  const entry={enabled:true,corpId:'test',agentId:'1',botId:'test',identityMode:'VERIFIED_APP_OPENID',memberIdsConfirmed:true,
    proofRef:'tests/approved',proofKind:'SYNTHETIC',validationProfile:'ISOLATED_TEST'};
  const mapping=await createYxxDelegatedIdentityMapping({config:entry,accessTokenProvider:async()=>assert.fail('no member reads')});
  const notifications=createWorkbenchNotificationOptions({memberEntry:entry,appChannelAccountId:'test'},'test-key');
  const selection={settings:{bindingsFile:'unused',phoneEnabled:false},entry,mapping,notifications,verifyMember:async()=>assert.fail('not reached')};

  // These are end-user requests. Their verb, path and expected access are independent of
  // the dispatch classifier. A new read POST requires a working request and fault site.
  const reads=[
    ['GET','/api/workbench/search','search'],
    ['GET','/api/workbench/online','online'],
    ['GET','/api/workbench/items/ticket/'+sessionId+'/activity','view'],
    ['GET','/api/tickets','list'],
    ['POST','/api/workbench/search','search',parseSearchRequest(new URLSearchParams('column=pending&limit=1'))],
    ['POST','/api/workbench/activity/batch-view','batchView',{schema_version:1,targets:[{kind:'ticket',id:sessionId}]}],
    ['POST','/api/workbench/people/profile','lookup',{display_name:'Synthetic'}],
    ['POST','/api/workbench/reporter-directory/suggestions','suggestions',{q:'张'}],
    ['POST','/api/workbench/reporter-directory/draft-access','draftAccess',{directory_version:'A'.repeat(43),department_ref:'B'.repeat(43),
      person_ref:'C'.repeat(43),relationship_ref:'D'.repeat(43),selection_ref:'E'.repeat(43)}],
    ['POST','/api/workbench/reporter-directory/recent-tickets','recentTickets',{directory_version:'A'.repeat(43),
      department_ref:'B'.repeat(43),person_ref:'C'.repeat(43),relationship_ref:'D'.repeat(43),selection_ref:'E'.repeat(43)}],
    ['POST','/api/workbench/reporter-directory/contact','contact',{mode:'fill',choice:{directory_version:'A'.repeat(43),
      department_ref:'B'.repeat(43),person_ref:'C'.repeat(43),relationship_ref:'D'.repeat(43)}}],
    ['POST','/api/workbench/reporter-directory/selection','selection',{directory_version:'A'.repeat(43),department_ref:'B'.repeat(43),
      person_ref:'C'.repeat(43),relationship_ref:'D'.repeat(43)}],
  ];
  const posts=reads.filter(([method])=>method==='POST').map(([,path])=>path).sort();

  // Only the downstream ports fail. Body validation, CSRF checks, local catches
  // and serialization all run inside the concrete production HTTP handlers.
  for(const [method,path,port,body] of reads)for(const revoke of [false,true]){
    await t.test(method+' '+path+(revoke?' revoked':' active'),async()=>{
      const events=[];
      let active=true;
      const fault=name=>async()=>{
        events.push(name);
        if(revoke)active=false;
        throw Object.assign(new Error('storage interrupted'),{code:'57014'});
      };
      const search=createWorkbenchSearchHttp({search:fault('search')},true);
      const activity=createWorkbenchActivityHttp({batchView:fault('batchView'),view:fault('view'),online:fault('online')});
      const tickets=createP2016WorkbenchHttp({enabled:true,query:{list:fault('list')},peopleProfile:{lookup:fault('lookup')}});
      const reports=createWorkbenchManualReports({enabled:true,draftRecoveryEnabled:true,pool:{connect:fault(['selection','contact','recentTickets','draftAccess'].includes(port)?port:'suggestions')},
        reporterSuggestions:{scope:'synthetic',file:'unused',secret:'synthetic-test-secret',contactCacheKeyFile:'unused',selection}});
      const authenticate=request=>{
        events.push(request.headers.cookie);
        return {auth_method:'COOKIE',principal_id:principalId,expires_epoch_ms:expiresEpochMs(),csrf_token:'synthetic',
          [READ_SESSION]:()=>{
            events.push('original Cookie');
            if(!active)throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated,401);
          }};
      };
      await withServer(authenticate,async origin=>{
        const response=await fetch(origin+path,{method,headers:{cookie:'session=synthetic',origin:'http://127.0.0.1',
          'content-type':'application/json','x-csrf-token':'synthetic'},body:JSON.stringify(body)});
        assert.deepEqual(events,['session=synthetic',port,'original Cookie']);
        assert.equal(response.status,revoke?401:503);
        assert.deepEqual(await response.json(),{error:{code:revoke?'WORKBENCH_UNAUTHENTICATED':'WORKBENCH_STORAGE_FAILED',retryable:!revoke}});
      },{authenticatedHandler:async context=>(await search(context))||(await activity(context))||(await reports.handler(context))||tickets(context)});
    });
  }
  assert.deepEqual(Object.values(workbenchReadPosts).sort(),posts);
  assert.deepEqual(authenticatedWorkbenchRoutes.filter(r=>r.method==='POST'&&!r.exemption).map(r=>r.path).sort(),posts);
});
