import {formalSchema} from './platform/formal-database.mjs';
import {reservedStaffAccounts} from './workbench-staff-access.mjs';
import {isTransientStorageFailure,READ_SESSION} from './platform/transient-storage-failure.mjs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PostgresTransaction } from './platform/postgres-pool.mjs';
import type {ApplicationMemberVerifier} from './wecom-application-member.mjs';
type AuthRequest = Pick<IncomingMessage, 'headers' | 'method'>;
interface AuthHttpInput { request: AuthRequest; response: ServerResponse; url: URL }
type TokenProvider = ((input?: { signal?: AbortSignal }) => Promise<string>) & { invalidate?: (token: string) => void };
import type {createStaffAccess} from './workbench-staff-access.mjs';
import {reporterDirectoryStatus} from './manual-reporter-directory.mjs';
import type {createReporterSyncAdmin} from './manual-reporter-sync.mjs';
interface AuthOptions { reporterSyncAdmin?:ReturnType<typeof createReporterSyncAdmin>; reporterDirectoryScope?:string|null; staff?:ReturnType<typeof createStaffAccess>;pool: PostgresTransaction; publicOrigin: string; corpId: string; agentId: string; appSecret?: string; identityHashKey: string; accessTokenProvider?: TokenProvider | null; profileReader?:ApplicationMemberVerifier; fetchImpl?: typeof fetch; now?: () => number; absoluteTtlMs?: number; idleTtlMs?: number; maxAllowlist?: number; loginRequestsPerMinute?: number }
interface AuthSessionRow { session_id: string; principal_id: string; csrf_token_hash: string; last_seen_epoch_ms: string; expires_epoch_ms: string; expires_at: string; is_active: boolean; can_work: boolean }
interface MappingResponse { errcode?: unknown; open_userid_list?: { userid?: unknown; open_userid?: unknown }[]; invalid_userid_list?: unknown }
interface AuditInput { sessionId?: string | null; principalId?: string | null; identityHash?: string | null; eventType: string; reasonCode: string; providerErrcode?: number | null }
export interface WorkbenchSessionPredicate {sql:string;values:unknown[]}

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { types as utilTypes } from 'node:util';
import { createWeComAppTokenProvider } from './p2-g2-wecom-app-token.mjs';
import { createWeComOAuthCodeResolver } from './p2-g2-wecom-oauth-provider.mjs';
import { readWeComResponse } from './p2-g2-wecom-oauth-provider.mjs';
import { validYxxUserId } from './p2-g2-yixiaoxiu-contract.mjs';
import {EMBEDDED_LOGIN_PATH,embeddedLoginHeaders,renderEmbeddedLogin,serveEmbeddedLoginAsset} from './workbench-embedded-login.mjs';
import { WorkbenchError, WORKBENCH_ERROR_CODES } from './p2-006-workbench-query.mjs';

const STAFF_ROLES = Object.freeze(['HANDLER', 'DISPATCHER', 'ADMIN']);
const ROOT = '/workbench';
const LOGIN_PATH = `${ROOT}/login`;
const DESKTOP_PATH = `${ROOT}/desktop`;
const DESKTOP_RETURN_PATH = `${ROOT}/app/`;
const CALLBACK_PATH = `${ROOT}/callback`;
const LOGOUT_PATH = `${ROOT}/logout`;
const SESSION_COOKIE = '__Host-wecom_workbench_session';
const CSRF_COOKIE = '__Host-wecom_workbench_csrf';
const INTENT_COOKIE = '__Host-wecom_workbench_intent';
const STATE_TTL_MS = 5 * 60_000;
const DEFAULT_ABSOLUTE_TTL_MS = 10 * 60 * 60_000;
const MAX_ALLOWLIST = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PAGE_PATHS = new Set([ROOT, `${ROOT}/`, `${ROOT}/lifecycle`, `${ROOT}/incidents`]);

const hash: (value: string) => string = value => createHash('sha256').update(value, 'utf8').digest('hex');
const random = () => randomBytes(32).toString('base64url');
const nowMs: (now: () => number) => string = now => String(Math.trunc(now()));

function secureEqual(left: unknown, right: unknown) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8'); const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function fail(code: string, status = 400): never { throw new WorkbenchError(code, status); }

function readCookie(request: AuthRequest, name: string) {
  const values = (request?.headers?.cookie ?? '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(`${name}=`)).map(part => part.slice(name.length + 1));
  return values.length === 1 ? values[0] : null;
}

function cookie(name: string, value: string, maxAge: number, { httpOnly = true } = {}) {
  return `${name}=${value}; Path=/; ${httpOnly ? 'HttpOnly; ' : ''}Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookie(name: string, options?: { httpOnly?: boolean }) { return cookie(name, '', 0, options); }

function validPath(value: string) { return PAGE_PATHS.has(value); }

function requireConfig({ pool, publicOrigin, corpId, agentId, absoluteTtlMs, idleTtlMs }: Pick<AuthOptions, 'pool' | 'publicOrigin' | 'corpId' | 'agentId'> & { absoluteTtlMs: number; idleTtlMs: number }) {
  if (!pool || typeof pool.query !== 'function' || typeof publicOrigin !== 'string'
    || !/^https:\/\/[^/?#]+$/u.test(publicOrigin) || typeof corpId !== 'string' || !corpId
    || typeof agentId !== 'string' || !/^\d{1,20}$/u.test(agentId)
    || !Number.isSafeInteger(absoluteTtlMs) || absoluteTtlMs < 10 * 60_000 || absoluteTtlMs > 24 * 60 * 60_000
    || !Number.isSafeInteger(idleTtlMs) || idleTtlMs < 60_000 || idleTtlMs > absoluteTtlMs) {
    throw new TypeError('WORKBENCH_AUTH_CONFIGURATION_INVALID');
  }
}

function endpoint(path: string, token: string) {
  const url = new URL(`https://qyapi.weixin.qq.com/cgi-bin/${path}`);
  url.searchParams.set('access_token', token);
  return url;
}

async function fetchJson(fetchImpl: typeof fetch, url: URL, init: RequestInit = {}, timeoutMs = 5_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    return await readWeComResponse(response, controller.signal) as MappingResponse;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function createWeComWorkbenchAuthentication({
  pool,
  publicOrigin,
  corpId,
  agentId,
  appSecret,
  identityHashKey,
  accessTokenProvider = null,
  profileReader,
  fetchImpl = fetch,
  now = Date.now,
  absoluteTtlMs = DEFAULT_ABSOLUTE_TTL_MS,
  // A quiet shift lasts until the same fixed deadline as an active one.
  idleTtlMs = absoluteTtlMs,
  staff,reporterDirectoryScope,reporterSyncAdmin,
  maxAllowlist = MAX_ALLOWLIST,
  loginRequestsPerMinute = 30,
}: AuthOptions = {} as AuthOptions) {
  requireConfig({ pool, publicOrigin, corpId, agentId, absoluteTtlMs, idleTtlMs });
  if (!Number.isSafeInteger(loginRequestsPerMinute) || loginRequestsPerMinute<1 || loginRequestsPerMinute>60
    || typeof identityHashKey !== 'string' || Buffer.byteLength(identityHashKey)<16
    || typeof fetchImpl !== 'function' || (profileReader!==undefined&&typeof profileReader!=='function') || !Number.isSafeInteger(maxAllowlist) || maxAllowlist < 1 || maxAllowlist > 256) {
    throw new TypeError('WORKBENCH_AUTH_CONFIGURATION_INVALID');
  }
  const tokenProvider: TokenProvider = accessTokenProvider ?? (createWeComAppTokenProvider as (options: { corpId: string; appSecret: string | undefined; fetchImpl: typeof fetch }) => TokenProvider)({ corpId, appSecret, fetchImpl });
  if (typeof tokenProvider !== 'function') throw new TypeError('WORKBENCH_AUTH_TOKEN_PROVIDER_REQUIRED');
  const resolveCode = (createWeComOAuthCodeResolver as (options: { accessTokenProvider: TokenProvider; fetchImpl: typeof fetch }) => ((code: string) => Promise<{ userid: string }>) & { isBusy: () => boolean })({ accessTokenProvider: tokenProvider, fetchImpl });
  let closed = false;
  let initialized = false;
  let mappingDigest: string | null = null;
  let callbackBusy = false;
  let maintenanceTimer: ReturnType<typeof setInterval> | null=null;
  let maintenanceTask: Promise<{ intents: number | null; events: number | null; sessions: number | null }> | null=null;
  function runMaintenance() {
    ensureReady();
    if(maintenanceTask)return maintenanceTask;
    const epoch=Number(now());
    maintenanceTask=(async()=>{
      const intents=await pool.query(`DELETE FROM pilot_ticket.workbench_login_intent WHERE intent_id IN
        (SELECT intent_id FROM pilot_ticket.workbench_login_intent WHERE expires_epoch_ms<=$1 ORDER BY expires_epoch_ms LIMIT 200)`,[epoch]);
      const events=await pool.query(`DELETE FROM pilot_ticket.workbench_auth_event WHERE id IN
        (SELECT id FROM pilot_ticket.workbench_auth_event WHERE occurred_at<platform.local_from_epoch_ms($1) ORDER BY occurred_at,id LIMIT 200)`,[epoch-30*86400000]);
      const sessions=await pool.query(`DELETE FROM pilot_ticket.workbench_auth_session s WHERE s.session_id IN
        (SELECT x.session_id FROM pilot_ticket.workbench_auth_session x WHERE x.expires_epoch_ms<=$1
          AND NOT EXISTS(SELECT 1 FROM pilot_ticket.workbench_auth_event e WHERE e.session_id=x.session_id)
          ORDER BY x.expires_epoch_ms LIMIT 200)`,[epoch]);
      return {intents:intents.rowCount,events:events.rowCount,sessions:sessions.rowCount};
    })().finally(()=>{maintenanceTask=null;});
    return maintenanceTask;
  }
  const budgets=new Map<string, { start: number; count: number }>();
  function admit(kind: string) {
    const epoch=Number(now());let budget=budgets.get(kind);
    if(!budget || epoch-budget.start>=60000){budget={start:epoch,count:0};budgets.set(kind,budget);}
    if(budget.count>=loginRequestsPerMinute)fail(WORKBENCH_ERROR_CODES.authRateLimited,429);
    budget.count++;
  }
  const managed = new Set<string>();
  const principalByUserId = new Map<string, string>();
  const rawUserIdByPrincipal = new Map<string, string>();

  async function audit({ sessionId = null, principalId = null, identityHash = null, eventType, reasonCode, providerErrcode = null }: AuditInput) {
    await pool.query(`INSERT INTO pilot_ticket.workbench_auth_event
      (session_id,principal_id,identity_hash,event_type,reason_code,provider_errcode)
      VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6)`,
    [sessionId, principalId, identityHash, eventType, reasonCode, providerErrcode]);
  }

  const SAFE_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/u;

  async function auditAfterSessionTermination(input: AuditInput) {
    try {
      await audit(input);
    } catch (error) {
      let errorCode = 'UNKNOWN';
      if (error !== null && typeof error === 'object' && !utilTypes.isProxy(error)) {
        const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
        if (descriptor && Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'string' && SAFE_SQLSTATE_PATTERN.test(descriptor.value)) {
          errorCode = descriptor.value;
        }
      }
      console.error(JSON.stringify({
        event: 'WORKBENCH_AUTH_AUDIT_FAILED',
        event_type: input.eventType,
        reason_code: input.reasonCode,
        error_code: errorCode,
      }));
    }
  }

  async function refreshIdentityMapping() {
    if (closed) fail(WORKBENCH_ERROR_CODES.authNotReady, 503);
    initialized = false;
    mappingDigest = null;
    principalByUserId.clear();
    rawUserIdByPrincipal.clear();
    if(!formalSchema(pool)){
    const schema = await pool.query("SELECT 1 FROM platform.schema_migration WHERE migration_id='035_p2_016_workbench_wecom_auth'");
    if (schema.rowCount !== 1) throw new Error('WORKBENCH_AUTH_SCHEMA_NOT_READY');
    }
    const result = await pool.query<{ principal_id: string; wecom_user_id: string; directory_installed:boolean }>(`SELECT DISTINCT p.id::text AS principal_id,p.wecom_user_id,
      to_regclass('directory.identity_binding') IS NOT NULL AS directory_installed
      FROM pilot_ticket.pilot_principal p
      JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
      WHERE p.is_active AND r.role=ANY($1::text[])
      ORDER BY p.id::text`, [STAFF_ROLES]);
    // The legacy fixed allowlist applies only to unmanaged profiles. A staged
    // employee has no staff role and never participates in the startup mapping.
    if (!result.rowCount) throw new Error('WORKBENCH_AUTH_ALLOWLIST_INVALID');
    const rows = result.rows;
    const next = new Map<string, string>();
    managed.clear();
    const direct=staff?await staff.mappings():rows[0]?.directory_installed?await reservedStaffAccounts(pool):undefined;
    const legacy=rows.filter(row=>!direct?.has(row.principal_id));
    if(!staff&&legacy.length>maxAllowlist)throw new Error('WORKBENCH_AUTH_ALLOWLIST_INVALID');
    const token = legacy.length?await tokenProvider():'';
    for (let offset = 0; offset < legacy.length; offset += 32) {
      const chunk = legacy.slice(offset, offset + 32);
      const body = await fetchJson(fetchImpl, endpoint('batch/userid_to_openuserid', token), {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userid_list: chunk.map(row => row.wecom_user_id) }),
      });
      if (body?.errcode !== 0 || !Array.isArray(body.open_userid_list)
        || body.open_userid_list.length !== chunk.length
        || (body.invalid_userid_list !== undefined && (!Array.isArray(body.invalid_userid_list) || body.invalid_userid_list.length))) {
        throw new Error('WORKBENCH_AUTH_IDENTITY_MAPPING_FAILED');
      }
      const byRaw = new Map(chunk.map(row => [row.wecom_user_id.toLowerCase(), row]));
      for (const mapped of body.open_userid_list) {
        const raw = byRaw.get(String(mapped?.userid ?? '').toLowerCase());
        const open = mapped?.open_userid;
        if (!raw || !validYxxUserId(open) || next.has(open as string)) throw new Error('WORKBENCH_AUTH_IDENTITY_MAPPING_AMBIGUOUS');
        byRaw.delete(raw.wecom_user_id.toLowerCase());
        next.set(open as string, raw.principal_id);
      }
    }
    for(const row of rows){
      const binding=direct?.get(row.principal_id);
      if(!binding)continue;
      if(next.has(binding.open))throw new Error('WORKBENCH_AUTH_IDENTITY_MAPPING_AMBIGUOUS');
      managed.add(row.principal_id);
      next.set(binding.open,row.principal_id);
    }
    if(!next.size)throw new Error('WORKBENCH_AUTH_ALLOWLIST_INVALID');
    principalByUserId.clear();
    for (const [key, value] of next) principalByUserId.set(key, value);
    for (const row of rows) if(!direct?.has(row.principal_id)||managed.has(row.principal_id))rawUserIdByPrincipal.set(row.principal_id,row.wecom_user_id);
    mappingDigest = hash(JSON.stringify([...principalByUserId.entries()].sort(([a], [b]) => a.localeCompare(b))));
    initialized = true;
    if(!maintenanceTimer){
      maintenanceTimer=setInterval(()=>{void runMaintenance().catch(()=>{
        console.error(JSON.stringify({event:'WORKBENCH_AUTH_MAINTENANCE_FAILED'}));
      });},60000);
      maintenanceTimer.unref?.();
    }
    return Object.freeze({ principal_count: next.size, mapping_digest: mappingDigest });
  }

  function ensureReady() {
    if (closed || !initialized || !mappingDigest) fail(WORKBENCH_ERROR_CODES.authNotReady, 503);
  }

  async function begin({ request, response, returnPath = ROOT, desktop = false, embedded = false }: Omit<AuthHttpInput, 'url'> & { returnPath?: string; desktop?: boolean; embedded?:boolean } = {} as AuthHttpInput) {
    ensureReady();
    if (!validPath(returnPath) || desktop && returnPath !== ROOT) fail(WORKBENCH_ERROR_CODES.authStateInvalid, 400);
    admit('start');
    // Purpose is part of the one-use state hash, not an untrusted return URL. Keep migration 035's
    // existing return_path vocabulary; only a successfully consumed desktop intent returns to the SPA.
    const state = (desktop ? 'desktop.' : '') + random();
    const browserBinding = random();
    const created = Number(now());
    const expires = created + STATE_TTL_MS;
    await pool.query(`INSERT INTO pilot_ticket.workbench_login_intent
      (state_hash,browser_binding_hash,return_path,created_epoch_ms,created_at,expires_epoch_ms,expires_at)
      VALUES ($1,$2,$3,$4,platform.local_from_epoch_ms($4),$5,platform.local_from_epoch_ms($5))`,
    [hash(state), hash(browserBinding), returnPath, created, expires]);
    await audit({ eventType: 'LOGIN_STARTED', reasonCode: 'LOGIN_REDIRECT' });
    if(embedded){
      const html=await renderEmbeddedLogin({corpId,agentId,state,issuedEpochMs:created,expiresEpochMs:expires,publicOrigin});
      response.writeHead(200,{...embeddedLoginHeaders(),'set-cookie':[cookie(INTENT_COOKIE,browserBinding,300)]});response.end(html);return;
    }
    const location = new URL('https://login.work.weixin.qq.com/wwlogin/sso/login');
    for (const [key, value] of Object.entries({ login_type: 'CorpApp', appid: corpId, agentid: agentId,
      redirect_uri: `${publicOrigin}${CALLBACK_PATH}`, state, lang: 'zh' })) location.searchParams.set(key, value);
    response.writeHead(302, { location: location.href, 'cache-control': 'no-store', 'set-cookie': [
      cookie(INTENT_COOKIE, browserBinding, 300),
    ] });
    response.end();
  }

  async function complete({ request, response, url }: AuthHttpInput = {} as AuthHttpInput) {
    ensureReady();
    const keys = [...url.searchParams.keys()];
    if (keys.some(key => !['code', 'state'].includes(key)) || url.searchParams.getAll('code').length !== 1
      || url.searchParams.getAll('state').length !== 1) fail(WORKBENCH_ERROR_CODES.authStateInvalid, 400);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const browserBinding = readCookie(request, INTENT_COOKIE);
    if (typeof code !== 'string' || !code || typeof state !== 'string' || !state || !browserBinding) {
      fail(WORKBENCH_ERROR_CODES.authStateInvalid, 400);
    }
    const consumed = await pool.query<{ return_path: string }>(`UPDATE pilot_ticket.workbench_login_intent
      SET consumed_epoch_ms=$3,consumed_at=platform.local_from_epoch_ms($3)
      WHERE state_hash=$1 AND browser_binding_hash=$2 AND consumed_epoch_ms IS NULL AND expires_epoch_ms>$3
      RETURNING return_path`, [hash(state), hash(browserBinding), Number(now())]);
    if (consumed.rowCount !== 1) {
      await audit({ eventType: 'LOGIN_REJECTED', reasonCode: 'STATE_INVALID' });
      fail(WORKBENCH_ERROR_CODES.authStateInvalid, 400);
    }
    let identity;
    try {
      identity = await resolveCode(code);
    } catch {
      await audit({ eventType: 'OAUTH_FAILED', reasonCode: 'OAUTH_PROVIDER_FAILED' });
      fail(WORKBENCH_ERROR_CODES.authFailed, 502);
    }
    const userid = identity?.userid;
    let principalId = typeof userid === 'string' ? principalByUserId.get(userid) : null;
    if(staff&&typeof userid==='string'){
      if(principalId){
        const active=await pool.query(`SELECT 1 FROM pilot_ticket.pilot_principal p WHERE p.id=$1 AND p.is_active AND p.wecom_user_id=$2
          AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role=ANY($3::text[]))`,
          [principalId,rawUserIdByPrincipal.get(principalId),STAFF_ROLES]);
        if(!active.rowCount){
          managed.delete(principalId);
          rawUserIdByPrincipal.delete(principalId);principalByUserId.delete(userid);principalId=null;
          mappingDigest=hash(JSON.stringify([...principalByUserId.entries()].sort(([a],[b])=>a.localeCompare(b))));
        }else if(managed.has(principalId)&&!await staff.confirm(principalId,userid)){
          principalId=null;
        }
      }
      if(!principalId){
        const activated=await staff.activate(userid).catch(()=>fail('P2_016_PROVIDER_UNAVAILABLE',503));
        if(activated&&!closed){
          principalId=activated.id;
          if(activated.direct)managed.add(principalId);
          principalByUserId.set(userid,principalId);
          rawUserIdByPrincipal.set(principalId,activated.employee);
          mappingDigest=hash(JSON.stringify([...principalByUserId.entries()].sort(([a],[b])=>a.localeCompare(b))));
        }
      }
    }
    const identityHash = typeof userid === 'string'
      ? createHmac('sha256',identityHashKey).update(JSON.stringify(['workbench-identity-v1',corpId,agentId,userid])).digest('hex') : null;
    if (!principalId || !UUID.test(principalId)) {
      await audit({ identityHash, eventType: 'LOGIN_REJECTED', reasonCode: 'PRINCIPAL_NOT_ALLOWED' });
      fail(WORKBENCH_ERROR_CODES.forbidden, 403);
    }
    const sessionToken = random();
    const csrfToken = random();
    const issued = Number(now());
    const expires = issued + absoluteTtlMs;
    const sessionSource=staff?`SELECT $1,$2,$3::uuid,$4,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($5),$5,$6,platform.local_from_epoch_ms($6)
      FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
      WHERE p.id=$3 AND p.is_active AND p.wecom_user_id=$7 AND r.role=ANY($8::text[])
      ORDER BY r.role LIMIT 1 FOR SHARE OF p,r`:
      'VALUES ($1,$2,$3::uuid,$4,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($5),$5,$6,platform.local_from_epoch_ms($6))';
    const session = await pool.query<{ session_id: string }>(`INSERT INTO pilot_ticket.workbench_auth_session
      (session_token_hash,csrf_token_hash,principal_id,identity_hash,created_at,created_epoch_ms,last_seen_at,last_seen_epoch_ms,expires_epoch_ms,expires_at)
      ${sessionSource} RETURNING session_id::text`,
    [hash(sessionToken), hash(csrfToken), principalId, identityHash, issued, expires,...(staff?[rawUserIdByPrincipal.get(principalId),STAFF_ROLES]:[])]);
    if(!session.rows[0])fail(WORKBENCH_ERROR_CODES.forbidden,403);
    await audit({ sessionId: (session.rows[0] as (typeof session.rows)[number]).session_id, principalId, identityHash,
      eventType: 'LOGIN_SUCCEEDED', reasonCode: 'OAUTH_LOGIN' });
    const savedReturnPath = (consumed.rows[0] as (typeof consumed.rows)[number]).return_path;
    const returnPath = state.startsWith('desktop.') && savedReturnPath === ROOT ? DESKTOP_RETURN_PATH : savedReturnPath;
    response.writeHead(303, { location: returnPath, 'cache-control': 'no-store', 'set-cookie': [
      clearCookie(INTENT_COOKIE), cookie(SESSION_COOKIE, sessionToken, Math.floor(absoluteTtlMs / 1000)),
      cookie(CSRF_COOKIE, csrfToken, Math.floor(absoluteTtlMs / 1000), { httpOnly: false }),
    ] });
    response.end();
  }

  async function authenticate(request: AuthRequest) {
    ensureReady();
    const sessionToken = readCookie(request, SESSION_COOKIE);
    if (!sessionToken) return null;
    const currentEpoch = Number(nowMs(now));
    const result = await pool.query<AuthSessionRow>(`SELECT s.session_id::text,s.principal_id::text,s.csrf_token_hash,
        s.last_seen_epoch_ms::text,s.expires_epoch_ms::text,s.expires_at,p.is_active,
        COALESCE(bool_or(r.role=ANY($2::text[])),false) AS can_work
      FROM pilot_ticket.workbench_auth_session s
      JOIN pilot_ticket.pilot_principal p ON p.id=s.principal_id
      LEFT JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
      WHERE s.session_token_hash=$1 AND s.state='ACTIVE'
      GROUP BY s.session_id,s.principal_id,s.csrf_token_hash,s.last_seen_epoch_ms,s.expires_epoch_ms,s.expires_at,p.is_active`,
    [hash(sessionToken), STAFF_ROLES]);
    if (result.rowCount !== 1) return null;
    const row = (result.rows[0] as (typeof result.rows)[number]);
    const expires = Number(row.expires_epoch_ms);
    const lastSeen = Number(row.last_seen_epoch_ms);
    if (!row.is_active || row.can_work !== true) {
      const revokedEpoch = Number(nowMs(now));
      await pool.query(`UPDATE pilot_ticket.workbench_auth_session
        SET state='REVOKED',revoked_epoch_ms=$2,revoked_at=platform.local_from_epoch_ms($2)
        WHERE session_id=$1::uuid AND state='ACTIVE'`, [row.session_id, revokedEpoch]);
      await auditAfterSessionTermination({ sessionId: row.session_id, principalId: row.principal_id,
        eventType: 'SESSION_REVOKED', reasonCode: row.is_active ? 'ROLE_REMOVED' : 'PRINCIPAL_DISABLED' });
      return null;
    }
    if (currentEpoch >= expires) {
      await pool.query(`UPDATE pilot_ticket.workbench_auth_session
        SET state='EXPIRED',last_seen_epoch_ms=$2,last_seen_at=platform.local_from_epoch_ms($2)
        WHERE session_id=$1::uuid AND state='ACTIVE'`, [row.session_id, currentEpoch]);
      await auditAfterSessionTermination({ sessionId: row.session_id, principalId: row.principal_id, eventType: 'SESSION_EXPIRED', reasonCode: 'ABSOLUTE_TTL' });
      return null;
    }
    if (currentEpoch - lastSeen > idleTtlMs) {
      await pool.query(`UPDATE pilot_ticket.workbench_auth_session
        SET state='EXPIRED',last_seen_epoch_ms=$2,last_seen_at=platform.local_from_epoch_ms($2)
        WHERE session_id=$1::uuid AND state='ACTIVE'`, [row.session_id, currentEpoch]);
      await auditAfterSessionTermination({ sessionId: row.session_id, principalId: row.principal_id, eventType: 'SESSION_EXPIRED', reasonCode: 'IDLE_TTL' });
      return null;
    }
    await pool.query(`UPDATE pilot_ticket.workbench_auth_session
      SET last_seen_epoch_ms=$2,last_seen_at=platform.local_from_epoch_ms($2)
      WHERE session_id=$1::uuid AND state='ACTIVE'`, [row.session_id, currentEpoch]);
    const csrf = readCookie(request, CSRF_COOKIE);
    const identity = Object.freeze({ principal_id: row.principal_id, auth_method: 'COOKIE' as const, expires_at: row.expires_at,
      expires_epoch_ms: row.expires_epoch_ms, csrf_token: secureEqual(hash(csrf ?? ''), row.csrf_token_hash) ? csrf : null,
      public_origin: publicOrigin, session_id: row.session_id });
    return Object.freeze({...identity, async [READ_SESSION]() {
      const proof = currentSessionPredicate(identity, identity.principal_id, 1, 'card');
      const result = await pool.query<{current:boolean}>('SELECT '+proof.sql+' AS current', proof.values);
      if (result.rows[0]?.current !== true) fail(WORKBENCH_ERROR_CODES.unauthenticated, 401);
    }});
  }

  function currentSessionPredicate(authContext:unknown,principalId:string,start=1,proof?:'card'):WorkbenchSessionPredicate {
    ensureReady();
    if(!authContext||typeof authContext!=='object'||Array.isArray(authContext)||!Number.isInteger(start)||start<1||start>100)fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    const auth=authContext as Record<string,unknown>;
    if(auth.auth_method!=='COOKIE'||typeof auth.session_id!=='string'||!UUID.test(auth.session_id)
      ||auth.principal_id!==principalId||typeof auth.expires_epoch_ms!=='string'||!/^[1-9][0-9]{0,15}$/u.test(auth.expires_epoch_ms))fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    // The same stored session and configured idle lifetime remain authoritative.
    // A caller can include this read predicate in its final data statement, so a
    // pool or projection wait cannot turn the entry authContext into authority.
    const table = 'pilot_ticket.workbench_auth_session session_guard';
    const matches = `session_guard.session_id=$${start}::uuid AND session_guard.principal_id=$${start+1}::uuid
        AND session_guard.state='ACTIVE' AND session_guard.expires_epoch_ms=$${start+2}::bigint
        AND session_guard.expires_epoch_ms>platform.physical_epoch_ms()
        AND session_guard.last_seen_epoch_ms+$${start+3}::bigint>=platform.physical_epoch_ms()`;
    const values = [auth.session_id,principalId,auth.expires_epoch_ms,idleTtlMs];
    // The final card statement checks principal and staff admission in separate columns.
    if(proof==='card')return {sql:`EXISTS(SELECT 1 FROM ${table} WHERE ${matches})`,values};
    return {sql:`EXISTS(SELECT 1 FROM ${table}
      JOIN pilot_ticket.pilot_principal session_principal ON session_principal.id=session_guard.principal_id
      WHERE ${matches} AND session_principal.is_active AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role session_role
          WHERE session_role.principal_id=session_principal.id AND session_role.role=ANY($${start+4}::text[])))`,values:[...values,STAFF_ROLES]};
  }

  async function logout({ request, response }: Omit<AuthHttpInput, 'url'> = {} as AuthHttpInput) {
    if (request.headers.origin !== publicOrigin || request.headers['sec-fetch-site'] === 'cross-site') {
      fail(WORKBENCH_ERROR_CODES.originInvalid, 403);
    }
    const sessionToken = readCookie(request, SESSION_COOKIE);
    if (sessionToken) {
      const current = await pool.query<Pick<AuthSessionRow, 'session_id' | 'principal_id' | 'csrf_token_hash'>>(`SELECT session_id::text,principal_id::text,csrf_token_hash FROM pilot_ticket.workbench_auth_session
        WHERE session_token_hash=$1 AND state='ACTIVE'`, [hash(sessionToken)]);
      if (current.rowCount === 1) {
        const csrfCookie = readCookie(request, CSRF_COOKIE);
        if (!secureEqual(request.headers['x-csrf-token'], csrfCookie)
          || !secureEqual(hash(csrfCookie ?? ''), (current.rows[0] as (typeof current.rows)[number]).csrf_token_hash)) {
          fail(WORKBENCH_ERROR_CODES.csrfInvalid, 403);
        }
        const currentEpoch = Number(nowMs(now));
        await pool.query(`UPDATE pilot_ticket.workbench_auth_session
          SET state='REVOKED',revoked_epoch_ms=$2,revoked_at=platform.local_from_epoch_ms($2)
          WHERE session_id=$1::uuid AND state='ACTIVE'`, [(current.rows[0] as (typeof current.rows)[number]).session_id, currentEpoch]);
        await audit({ sessionId: (current.rows[0] as (typeof current.rows)[number]).session_id, principalId: (current.rows[0] as (typeof current.rows)[number]).principal_id,
          eventType: 'LOGOUT', reasonCode: 'USER_LOGOUT' });
      }
    }
    response.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', 'set-cookie': [
      clearCookie(SESSION_COOKIE), clearCookie(CSRF_COOKIE, { httpOnly: false }), clearCookie(INTENT_COOKIE),
    ] });
    response.end(JSON.stringify({ logged_out: true }));
  }

  async function handler({ request, response, url }: AuthHttpInput) {
    if(url.pathname.startsWith('/workbench/desktop/assets/')){ensureReady();return serveEmbeddedLoginAsset(request,response,url);}
    if (url.pathname === DESKTOP_PATH || url.pathname === EMBEDDED_LOGIN_PATH) {
      if (request.method !== 'GET' || url.search) fail(WORKBENCH_ERROR_CODES.requestInvalid, 400);
      if (await authenticate(request)) {
        response.writeHead(303, { location: DESKTOP_RETURN_PATH, 'cache-control': 'no-store' });
        response.end();
      } else await begin({ request, response, desktop: true, embedded:url.pathname===EMBEDDED_LOGIN_PATH });
      return true;
    }
    if (url.pathname === LOGIN_PATH && request.method === 'GET' && !url.search) { await begin({ request, response }); return true; }
    if (url.pathname === CALLBACK_PATH && request.method === 'GET') {
      admit('callback');
      // Reserve before the first database await; a busy callback must retain its state.
      // The resolver also fences providers that remain in flight after a timeout.
      if (callbackBusy || resolveCode.isBusy()) fail(WORKBENCH_ERROR_CODES.authBusy,503);
      callbackBusy=true;
      try { await complete({request,response,url}); return true; }
      finally { callbackBusy=false; }
    }
    if (url.pathname === LOGOUT_PATH && request.method === 'POST' && !url.search) { await logout({ request, response }); return true; }
    if (PAGE_PATHS.has(url.pathname) && request.method === 'GET') {
      if (await authenticate(request)) return false;
      await begin({ request, response, returnPath: url.pathname }); return true;
    }
    return false;
  }

  async function currentDisplay(authContext:unknown,refreshName=true){
    ensureReady();
    if(!profileReader)fail(WORKBENCH_ERROR_CODES.authNotReady,503);
    const principalId=authContext&&typeof authContext==='object'?Reflect.get(authContext,'principal_id'):null;
    if(typeof principalId!=='string')fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    const current=async()=>{const guard=currentSessionPredicate(authContext,principalId);const row=(await pool.query<{current:boolean}>('SELECT '+guard.sql+' AS current',guard.values)).rows[0];if(row?.current!==true)fail(WORKBENCH_ERROR_CODES.unauthenticated,401);};
    await current();
    const entry=[...principalByUserId].find(([,id])=>id===principalId);
    const rawUserId=rawUserIdByPrincipal.get(principalId);
    if(!entry||!rawUserId)fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    const member=await profileReader(entry[0]).catch(error=>{
      if(isTransientStorageFailure(error))throw error;
      fail(WORKBENCH_ERROR_CODES.authNotReady,503);
    });
    await current();ensureReady();
    if(principalByUserId.get(entry[0])!==principalId||rawUserIdByPrincipal.get(principalId)!==rawUserId||!member||member.openUserId!==entry[0])fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    const name=member.displayName;
    if(refreshName&&typeof name==='string'&&name.trim()&&[...name].length<=128&&!/[\x00-\x1f\x7f<>]/u.test(name)){
      // Refresh display metadata for this verified employee only. Assignment and authorization stay ID-based.
      const guard=currentSessionPredicate(authContext,principalId,4);
      const updated=await pool.query(`UPDATE pilot_ticket.pilot_principal SET display_name=$2,
        updated_at=CASE WHEN display_name IS DISTINCT FROM $2 THEN platform.local_now() ELSE updated_at END
        WHERE id=$1::uuid AND wecom_user_id=$3 AND ${guard.sql} RETURNING id`,[principalId,name.trim(),rawUserId,...guard.values]);
      if(updated.rowCount!==1)fail(WORKBENCH_ERROR_CODES.unauthenticated,401);
    }
    return {name:member.displayName,department:member.departmentName??null};
  }

  async function colleagueDepartment(principalId:string):Promise<string|null>{
    ensureReady();
    if(!profileReader)fail('P2_016_DISABLED',503);
    const entry=[...principalByUserId].find(([,id])=>id===principalId);
    const rawUserId=rawUserIdByPrincipal.get(principalId);
    if(!entry||!rawUserId)fail(WORKBENCH_ERROR_CODES.notFound,404);
    const member=await profileReader(entry[0]).catch(()=>fail('P2_016_PROVIDER_UNAVAILABLE',503));
    ensureReady();
    if(principalByUserId.get(entry[0])!==principalId||rawUserIdByPrincipal.get(principalId)!==rawUserId)fail(WORKBENCH_ERROR_CODES.notFound,404);
    if(!member||member.openUserId!==entry[0])fail('P2_016_PROVIDER_UNAVAILABLE',503);
    return member.departmentName??null;
  }

  return Object.freeze({
    ...(profileReader?{currentDisplay:Object.assign((auth:unknown)=>currentDisplay(auth),{
      verify:async(auth:unknown)=>{await currentDisplay(auth,false);},
    }),colleagueDepartment}:{}),
    ...(reporterSyncAdmin?{directorySync:{
      read:(auth:unknown,actor:string,query:URLSearchParams)=>reporterSyncAdmin.read(auth,actor,currentSessionPredicate,query),
      request:(auth:unknown,actor:string,body:unknown)=>reporterSyncAdmin.request(auth,actor,currentSessionPredicate,idleTtlMs,body),
    }}:{}),
    ...(reporterDirectoryScope?{directoryStatus:(auth:unknown,actor:string)=>
      reporterDirectoryStatus(pool,reporterDirectoryScope,actor,currentSessionPredicate(auth,actor,3))}:{}),
    ...(staff?{manageStaff:(auth:unknown,actor:string,input?:unknown)=>staff.manage(auth,actor,currentSessionPredicate,input)}:{}),
    supportsLogout:true,
    embeddedLoginPath:EMBEDDED_LOGIN_PATH,
    initialize: refreshIdentityMapping,
    mappingDigest: () => mappingDigest,
    authenticate,
    currentSessionPredicate,
    runMaintenance,
    unauthenticatedHandler: handler,
    close: async () => { closed = true; clearInterval(maintenanceTimer as ReturnType<typeof setInterval>); principalByUserId.clear();rawUserIdByPrincipal.clear(); await maintenanceTask?.catch(()=>{}); },
  });
}
