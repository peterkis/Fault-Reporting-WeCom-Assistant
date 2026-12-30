import {withCommandDeadlocks} from './platform/postgres-pool.mjs';
import {isNonProxyInstance,isTransientStorageFailure,READ_SESSION,withWorkbenchReadSession} from './platform/transient-storage-failure.mjs';
import type { IncomingMessage, ServerResponse, Server, OutgoingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { createConversationWorkbenchQueryService, WorkbenchAuthContext, WorkbenchListState, WorkbenchListInput, WorkbenchItemsInput } from './p2-006-workbench-query.mjs';
import type { createConversationWorkbenchCommandFacade } from './p2-006-workbench-command-facade.mjs';
import type { DeliveryResolution } from './p2-006-workbench-delivery-control.mjs';
export interface WorkbenchHttpAuthContext extends WorkbenchAuthContext { auth_method: 'COOKIE' | 'BEARER'; expires_epoch_ms: string; public_origin?: string; employee_authenticated?:true; [READ_SESSION]?:()=>Promise<void>|void }
export type WorkbenchAuthenticate = (request: IncomingMessage) => WorkbenchHttpAuthContext | null | Promise<WorkbenchHttpAuthContext | null>;
type QueryService = ReturnType<typeof createConversationWorkbenchQueryService>;
type CommandFacade = ReturnType<typeof createConversationWorkbenchCommandFacade>;
type RequestContext = { request: IncomingMessage; response: ServerResponse; url: URL };
type AuthenticatedContext = RequestContext & { authContext: WorkbenchHttpAuthContext; readJson: typeof readJson; validateWriteRequest: typeof validateWriteRequest; json: typeof json };
export interface WorkbenchHttpOptions {
  embeddedLoginPath?: '/workbench/desktop/embedded';
  enabled?: boolean; queryService?: QueryService; commandFacade?: CommandFacade; authenticate?: WorkbenchAuthenticate;
  sseHandler?: ((request: IncomingMessage, response: ServerResponse, url: URL) => unknown | Promise<unknown>) | null;
  healthProvider?: { live: () => { ok: boolean } | Promise<{ ok: boolean }>; ready: () => { ok: boolean } | Promise<{ ok: boolean }>; metrics?: () => unknown | Promise<unknown> } | null;
  publicOrigin?: string | undefined; staticHandler?: ReturnType<typeof createWorkbenchStaticHandler>;
  unauthenticatedHandler?: ((context: RequestContext) => boolean | Promise<boolean>) | null;
  authenticatedHandler?: ((context: AuthenticatedContext) => boolean | Promise<boolean>) | null;
}

import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { createWorkbenchStaticHandler } from './p2-006-workbench-static.mjs';
import { WORKBENCH_ERROR_CODES, WorkbenchError } from './p2-006-workbench-query.mjs';
import { assertEpochMsString } from './platform/time-contract.mjs';
import {createReporterSearchQueue,ReporterSearchBusy} from './manual-reporter-search-budget.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_URL_BYTES = 2048;
const CSP = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'";

function securityHeaders(api = true) {
  return {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...(api ? { 'cache-control': 'no-store' } : {}),
  };
}

function json(response: ServerResponse, status: number, body: unknown, extra: OutgoingHttpHeaders = {}) {
  response.writeHead(status, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8', ...extra });
  response.end(JSON.stringify(body));
}

export const workbenchReadPosts=Object.freeze({reporterContact:'/api/workbench/reporter-directory/contact',reporterDraftAccess:'/api/workbench/reporter-directory/draft-access',reporterRecentTickets:'/api/workbench/reporter-directory/recent-tickets',reporterSelection:'/api/workbench/reporter-directory/selection',reporterSuggestions:'/api/workbench/reporter-directory/suggestions',search:'/api/workbench/search',batchView:'/api/workbench/activity/batch-view',peopleProfile:'/api/workbench/people/profile'});
type DispatchRoute={method:'GET'|'HEAD'|'POST'|'*';path:string;exemption?:string;ordered?:boolean};
function commands(parent:string,actions:readonly string[],exemption:string,ordered=false):DispatchRoute[]{
  return actions.map(action=>({method:'POST',path:'/api/'+parent+(action?'/'+action:''),exemption,ordered}));
}
const ledger='Mutation: preserve command authorization and receipt recovery';
const conversationActions=['handoff/request','handoff/cancel','takeover','transfer','release','messages','internal-notes'];
const defaultRoute:DispatchRoute={method:'*',path:'/api/*'};
export const authenticatedWorkbenchRoutes=Object.freeze(([
  {method:'GET',path:'/api/*'},{method:'HEAD',path:'/api/*'},
  ...Object.values(workbenchReadPosts).map(path=>({method:'POST' as const,path})),
  ...commands('tickets/:id',['queue','accept','start','request-information','wait-vendor','resume','resolve','confirm','reopen','dismiss','restore','notes','internal-notes','transfer','take-and-start','accept-for-later','take-and-start-with-conversations','accept-for-later-with-conversations','assign','transfer-assignment','unassign','return-to-dispatch','complete','follow-up-schedule','takeover','takeover-and-start','takeover-and-complete'],ledger,true),
  ...commands('conversations/:id',['takeover-and-accept-ticket'],ledger,true),...commands('manual-reviews/:id',['resolve','resolve-and-start'],ledger,true),
  ...commands('intakes/:id',['close','restore'],ledger,true),...commands('workbench/reports',['','take-and-start'],ledger,true),
  ...['ticket','review','intake'].flatMap(kind=>commands('workbench/items/'+kind+'/:id',['follow'],ledger,true)),
  ...commands('conversations/:legacyId',[...conversationActions,'read-cursor'],ledger),...commands('workbench/conversations/:id',conversationActions,ledger),
  ...commands('deliveries/:legacyId',['retry','reconcile'],ledger),...commands('tickets/:id/deliveries/:id',['retry','reconcile'],ledger),
  ...commands('tickets/:id',['supplement-follow-up'],ledger,true),
  ...commands('tickets/:id',['member-progress'],ledger),
  ...['ticket','review','intake'].flatMap(kind=>commands('workbench/items/'+kind+'/:id',['read-position'],ledger)),
  ...commands('incident-candidates/:id',['start-review','reject','confirm'],ledger),
  ...commands('incidents/:id',['start-investigating','correct-scope','primary-ticket','reports/link','resolve','close','transfer-owner','internal-notes','publish-update','reports/:id/unlink','reports/:id/mark-recovered','subscriptions/:id/pause','subscriptions/:id/resume','notifications/:id/retry','notifications/:id/reconcile'],ledger),
  ...commands('workbench',['staff'],'Mutation: maintain staff access and teams'),
  ...commands('workbench/source-groups/:hash',['name'],'Mutation: update the source group name'),
  ...commands('workbench',['activity'],'Mutation: update an activity lease'),defaultRoute,
] satisfies DispatchRoute[]).map(route=>Object.freeze(route)));
const dispatchRoutes=authenticatedWorkbenchRoutes.map(route=>({route,match:new RegExp('^'+route.path.replaceAll(':id','[0-9a-f-]{36}')
  .replaceAll(':legacyId','[0-9a-f-]+').replaceAll(':hash','[0-9a-f]{64}').replace('*','.*')+'$','iu')}));
function authenticatedRoute(method:string|undefined,path:string):Readonly<DispatchRoute>{
  return dispatchRoutes.find(({route,match})=>(route.method===method||route.method==='*')&&match.test(path))?.route??defaultRoute;
}

function publicError(response: ServerResponse, error: unknown) {
  if(isNonProxyInstance(error,ReporterSearchBusy)){
    json(response,429,{error:{code:error.code,retryable:true}},{'retry-after':String(error.retrySeconds)});
    return;
  }
  if (isNonProxyInstance(error, WorkbenchError)) {
    json(response, error.status, {
      error: {
        code: error.code,
        retryable: error.status >= 500 || (error.status === 403 && error.code === 'P2_016_SCOPE_SNAPSHOT_CHANGED'),
      },
    });
    return;
  }
  if (isTransientStorageFailure(error)) {
    json(response, 503, { error: { code: WORKBENCH_ERROR_CODES.storageFailed, retryable: true } });
    return;
  }
  json(response, 500, { error: { code: WORKBENCH_ERROR_CODES.storageFailed, retryable: true } });
}

function secureEqual(left: unknown, right: unknown) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8'); const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (((request.headers['content-type'] ?? '').split(';', 1)[0] as string).trim().toLowerCase() !== 'application/json') {
    throw new WorkbenchError(WORKBENCH_ERROR_CODES.contentTypeInvalid, 415);
  }
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new WorkbenchError(WORKBENCH_ERROR_CODES.requestTooLarge, 413);
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape');
    return value as Record<string, unknown>;
  } catch { throw new WorkbenchError(WORKBENCH_ERROR_CODES.requestInvalid, 400); }
}

function exactKeys(body: Record<string, unknown>, allowed: readonly string[], required: readonly string[]) {
  if (Object.keys(body).some((key) => !allowed.includes(key)) || required.some((key) => !Object.hasOwn(body, key))) {
    throw new WorkbenchError(WORKBENCH_ERROR_CODES.requestInvalid, 400);
  }
}

export function validateWorkbenchReadRequest(request:IncomingMessage,authContext:WorkbenchHttpAuthContext) {
  if (authContext.auth_method === 'COOKIE') {
    if (request.headers.origin !== authContext.public_origin) throw new WorkbenchError(WORKBENCH_ERROR_CODES.originInvalid, 403);
    if (request.headers['sec-fetch-site'] === 'cross-site') throw new WorkbenchError(WORKBENCH_ERROR_CODES.originInvalid, 403);
    if (!secureEqual(request.headers['x-csrf-token'], authContext.csrf_token)) throw new WorkbenchError(WORKBENCH_ERROR_CODES.csrfInvalid, 403);
  } else if (authContext.auth_method === 'BEARER') {
    if (typeof request.headers.authorization !== 'string' || !request.headers.authorization.startsWith('Bearer ')) {
      throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401);
    }
  } else throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401);
}

function validateWriteRequest(request: IncomingMessage, authContext: WorkbenchHttpAuthContext, body: Record<string, unknown>, { sessionMutation = true } = {}) {
  const commandId = request.headers['idempotency-key'];
  if (typeof commandId !== 'string' || !UUID_PATTERN.test(commandId) || typeof body.client_command_id !== 'string' || commandId.toLowerCase() !== body.client_command_id.toLowerCase()) {
    throw new WorkbenchError(WORKBENCH_ERROR_CODES.idempotencyMismatch, 400);
  }
  if (sessionMutation) {
    const ifMatch = request.headers['if-match'];
    const normalized = typeof ifMatch === 'string' ? ifMatch.replace(/^W\//u, '').replace(/^"|"$/gu, '') : '';
    if (!/^[1-9][0-9]*$/u.test(normalized) || Number(normalized) !== body.expected_row_version) {
      throw new WorkbenchError(WORKBENCH_ERROR_CODES.versionConflict, 409);
    }
  }
  validateWorkbenchReadRequest(request,authContext);
}

function authExpired(authContext: WorkbenchHttpAuthContext | null | undefined) {
  try {
    return BigInt(assertEpochMsString(authContext?.expires_epoch_ms)) <= BigInt(String(Date.now()));
  } catch {
    return true;
  }
}

function authExpiryDelay(authContext: WorkbenchHttpAuthContext) {
  const remaining = BigInt(assertEpochMsString(authContext.expires_epoch_ms)) - BigInt(String(Date.now()));
  if (remaining <= 0n) return 1;
  return Number(remaining > 2_147_483_647n ? 2_147_483_647n : remaining);
}

export function createWorkbenchAuthenticationPort({ authenticate }: { authenticate?: WorkbenchAuthenticate } = {}) {
  if (typeof authenticate !== 'function') throw new TypeError('WorkbenchAuthenticationPort authenticate is required.');
  return Object.freeze({ authenticate });
}

export function createConversationWorkbenchHttpServer({ enabled = false, queryService, commandFacade, authenticate, embeddedLoginPath,
  sseHandler = null, healthProvider = null, publicOrigin = 'http://127.0.0.1', staticHandler = createWorkbenchStaticHandler({ enabled }),
  unauthenticatedHandler = null, authenticatedHandler = null }: WorkbenchHttpOptions = {}) {
  if (typeof authenticate !== 'function') throw new TypeError('WorkbenchAuthenticationPort authenticate is required.');
  if (!queryService || !commandFacade || typeof enabled !== 'boolean' || (sseHandler !== null && typeof sseHandler !== 'function')
    || (unauthenticatedHandler !== null && typeof unauthenticatedHandler !== 'function')
    || (authenticatedHandler !== null && typeof authenticatedHandler !== 'function')
    || (healthProvider !== null && (typeof healthProvider.live !== 'function' || typeof healthProvider.ready !== 'function'
      || (healthProvider.metrics !== undefined && typeof healthProvider.metrics !== 'function')))) {
    throw new TypeError('Workbench HTTP server configuration is invalid.');
  }

  const enterReporterSearch=createReporterSearchQueue();
  return createServer(async (request, response) => {
    let releaseSearch:(()=>void)|null=null;
    for (const [name, value] of Object.entries(securityHeaders(false))) response.setHeader(name, value);
    try {
      if (Buffer.byteLength(request.url ?? '', 'utf8') > MAX_URL_BYTES) throw new WorkbenchError(WORKBENCH_ERROR_CODES.requestInvalid, 414);
      const url = new URL(request.url ?? '/', publicOrigin);
      if (unauthenticatedHandler && await unauthenticatedHandler({ request, response, url })) return;
      if (request.method === 'GET' && url.pathname === '/health/live' && healthProvider !== null) {
        const result = await healthProvider.live(); json(response, result.ok ? 200 : 503, result); return;
      }
      if (request.method === 'GET' && url.pathname === '/health/ready' && healthProvider !== null) {
        const result = await healthProvider.ready(); json(response, result.ok ? 200 : 503, result); return;
      }
      if (request.method === 'GET' && url.pathname === '/health/metrics' && typeof healthProvider?.metrics === 'function') {
        json(response, 200, await healthProvider.metrics()); return;
      }
      // The new internal SPA is protected before its shell or resources are served.
      // Existing static/member routes keep their original authentication handlers.
      if (url.pathname==='/workbench/app'||url.pathname.startsWith('/workbench/app/')) {
        if (!enabled) throw new WorkbenchError(WORKBENCH_ERROR_CODES.disabled, 503);
        let pageAuth;
        try { pageAuth = await authenticate(request); }
        catch (error) {
          if (isNonProxyInstance(error, WorkbenchError)) throw error;
          if (isTransientStorageFailure(error)) {
            throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed, 503);
          }
          pageAuth = null;
        }
        if (!pageAuth || authExpired(pageAuth)) {
          // Only a top-level browser navigation can leave the SPA. Assets and fetches keep their 401.
          if (embeddedLoginPath && request.method === 'GET' && request.headers['sec-fetch-mode'] === 'navigate'
            && request.headers['sec-fetch-dest'] === 'document' && !url.pathname.startsWith('/workbench/app/assets/')) {
            response.writeHead(303, { location: embeddedLoginPath, 'cache-control': 'no-store' });
            response.end(); return;
          }
          throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401);
        }
        const session = pageAuth;
        await withWorkbenchReadSession(session, Boolean(request.headers.cookie), true, () => queryService.getBootstrap({ authContext: session }));
      }
      if (await staticHandler(url.pathname, response)) return;
      if (!url.pathname.startsWith('/api/')) { json(response, 404, { error: { code: WORKBENCH_ERROR_CODES.notFound, retryable: false } }); return; }
      if (!enabled) throw new WorkbenchError(WORKBENCH_ERROR_CODES.disabled, 503);
      if (url.searchParams.has('access_token') || url.searchParams.has('token') || url.searchParams.has('authorization')) {
        throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401);
      }
      let authContext;
      const route=authenticatedRoute(request.method,url.pathname);
      if(route.path===workbenchReadPosts.reporterSuggestions||route.path===workbenchReadPosts.reporterContact){
        releaseSearch=await enterReporterSearch(response);
        if(!releaseSearch||response.destroyed)return;
      }
      const identify=async()=>(authenticate as WorkbenchAuthenticate)(request);
      try { authContext = route.ordered?await withCommandDeadlocks(identify):await identify(); }
      catch(error){if(isNonProxyInstance(error,WorkbenchError))throw error;if(isTransientStorageFailure(error))throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed,503);authContext=null;}
      if (!authContext) throw new WorkbenchError(WORKBENCH_ERROR_CODES.unauthenticated, 401);
      if (authExpired(authContext)) throw new WorkbenchError(WORKBENCH_ERROR_CODES.authExpired, 401);
      if(releaseSearch&&response.destroyed)return;
      const session = Object.freeze({ ...authContext, public_origin: publicOrigin });
      await withWorkbenchReadSession(session, Boolean(request.headers.cookie), !route.exemption, () => dispatch(session));

      async function dispatch(authContext: WorkbenchHttpAuthContext) {
        if (authenticatedHandler && await authenticatedHandler({ request, response, url, authContext,
          readJson, validateWriteRequest, json })) return;

        if (request.method === 'GET' && url.pathname === '/api/realtime/events') {
          if (sseHandler === null) throw new WorkbenchError(WORKBENCH_ERROR_CODES.sseUnavailable, 503);
          const delay = authExpiryDelay(authContext);
          const timer = setTimeout(() => { if (!response.destroyed) response.destroy(); }, delay);
          timer.unref?.(); response.once('close', () => clearTimeout(timer));
          await sseHandler(request, response, url); return;
        }
        if (request.method === 'GET' && url.pathname === '/api/workbench/bootstrap') {
          json(response, 200, await (queryService as QueryService).getBootstrap({ authContext })); return;
        }
        if (request.method === 'GET' && url.pathname === '/api/conversations') {
          const allowed = new Set(['state', 'cursor', 'limit']);
          if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) throw new WorkbenchError(WORKBENCH_ERROR_CODES.requestInvalid, 400);
          json(response, 200, await (queryService as QueryService).listConversations({ authContext, state: url.searchParams.get('state') as WorkbenchListState | null ?? 'open',
            cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit') ?? undefined } as WorkbenchListInput)); return;
        }
        const sessionMatch = url.pathname.match(/^\/api\/conversations\/([0-9a-f-]+)(?:\/(items|eligible-principals|deliveries))?$/iu);
        if (request.method === 'GET' && sessionMatch) {
          const sessionId = sessionMatch[1] as string; const child = sessionMatch[2];
          if (!child) { const detail = await (queryService as QueryService).getConversationDetail({ authContext, sessionId }); json(response, 200, detail, { etag: detail.etag }); return; }
          if (child === 'items') { json(response, 200, await (queryService as QueryService).listConversationItems({ authContext, sessionId,
            before_sequence: url.searchParams.get('before_sequence') ?? undefined, after_sequence: url.searchParams.get('after_sequence') ?? undefined,
            limit: url.searchParams.get('limit') ?? undefined } as WorkbenchItemsInput)); return; }
          if (child === 'eligible-principals') { json(response, 200, await (queryService as QueryService).listEligiblePrincipals({ authContext, sessionId })); return; }
          if (child === 'deliveries') { json(response, 200, await (queryService as QueryService).listConversationDeliveries({ authContext, sessionId })); return; }
        }
        const actionMatch = url.pathname.match(/^\/api\/conversations\/([0-9a-f-]+)\/(handoff\/request|handoff\/cancel|takeover|transfer|release|read-cursor|messages|internal-notes)$/iu);
        if (request.method === 'POST' && actionMatch) {
          const body = await readJson(request); const sessionId = actionMatch[1] as string; const action = (actionMatch[2] as string).toLowerCase();
          const common = ['client_command_id', 'expected_row_version', 'reason_code'];
          if (action === 'handoff/request') exactKeys(body, [...common], ['client_command_id', 'expected_row_version']);
          else if (action === 'handoff/cancel') exactKeys(body, [...common, 'handoff_id'], ['client_command_id', 'expected_row_version']);
          else if (action === 'takeover') exactKeys(body, [...common, 'target_principal_id', 'handoff_id'], ['client_command_id', 'expected_row_version']);
          else if (action === 'transfer') exactKeys(body, [...common, 'target_principal_id', 'force'], ['client_command_id', 'expected_row_version', 'target_principal_id']);
          else if (action === 'release') exactKeys(body, [...common], ['client_command_id', 'expected_row_version']);
          else if (action === 'read-cursor') exactKeys(body, ['client_command_id', 'expected_cursor_row_version', 'last_read_sequence', 'reason_code'], ['client_command_id', 'expected_cursor_row_version', 'last_read_sequence']);
          else if (action === 'messages') exactKeys(body, [...common, 'message_type', 'text', 'reply_to_item_id'], ['client_command_id', 'expected_row_version', 'text']);
          else exactKeys(body, [...common, 'text'], ['client_command_id', 'expected_row_version', 'text']);
          validateWriteRequest(request, authContext, body, { sessionMutation: action !== 'read-cursor' });
          const method = action === 'handoff/request' ? 'requestHandoff' : action === 'handoff/cancel' ? 'cancelHandoff'
            : action === 'read-cursor' ? 'advanceReadCursor' : action === 'messages' ? 'reply'
              : action === 'internal-notes' ? 'internalNote' : action;
          const result = await (commandFacade as CommandFacade)[method as 'requestHandoff' | 'cancelHandoff' | 'advanceReadCursor' | 'reply' | 'internalNote' | 'takeover' | 'transfer' | 'release']({ authContext, sessionId, body });
          json(response, action === 'messages' ? 202 : action === 'internal-notes' ? 201 : 200, result); return;
        }
        const deliveryMatch = url.pathname.match(/^\/api\/deliveries\/([0-9a-f-]+)\/(retry|reconcile)$/iu);
        if (request.method === 'POST' && deliveryMatch) {
          const body = await readJson(request);
          if ((deliveryMatch[2] as string).toLowerCase() === 'retry') exactKeys(body, ['client_command_id', 'reason_code', 'expected_delivery_attempt_count'], ['client_command_id']);
          else exactKeys(body, ['client_command_id', 'resolution', 'reason_code', 'expected_delivery_attempt_count'], ['client_command_id', 'resolution', 'reason_code']);
          validateWriteRequest(request, authContext, body, { sessionMutation: false });
          const result = (deliveryMatch[2] as string).toLowerCase() === 'retry'
            ? await (commandFacade as CommandFacade).retryDelivery({ authContext, deliveryId: deliveryMatch[1] as string, client_command_id:body.client_command_id as string, expected_delivery_attempt_count:body.expected_delivery_attempt_count as number|undefined, reason_code: body.reason_code as string })
            : await (commandFacade as CommandFacade).reconcileDelivery({ authContext, deliveryId: deliveryMatch[1] as string, client_command_id:body.client_command_id as string, expected_delivery_attempt_count:body.expected_delivery_attempt_count as number|undefined, resolution: body.resolution as DeliveryResolution, reason_code: body.reason_code as string });
          json(response, 200, result); return;
        }
        if (request.method === 'GET' && /^\/api\/attachments\//u.test(url.pathname)) {
          throw new WorkbenchError(WORKBENCH_ERROR_CODES.attachmentNotAvailable, 404);
        }
        json(response, 404, { error: { code: WORKBENCH_ERROR_CODES.notFound, retryable: false } });
      }
    } catch (error) { if (!response.headersSent) publicError(response, error); else response.destroy(); }
    finally {
      // A disconnected client cannot free a slot still occupied by SQL.
      releaseSearch?.();
    }
  });
}

export function listenConversationWorkbenchServer(server: Server, { host = '127.0.0.1', port = 0 } = {}): Promise<AddressInfo> {
  if (!server || typeof server.listen !== 'function' || host !== '127.0.0.1') throw new TypeError('Workbench server must bind to loopback.');
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(server.address() as AddressInfo); };
    server.once('error', onError); server.once('listening', onListening); server.listen(port, host);
  });
}

export function closeConversationWorkbenchServer(server: Server | null | undefined): Promise<void> {
  if (!server?.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
