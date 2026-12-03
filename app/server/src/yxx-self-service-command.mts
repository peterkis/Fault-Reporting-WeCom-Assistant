import {isPostgresDeadlock} from './platform/postgres-pool.mjs';
import type {IncomingMessage} from 'node:http';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {YxxProfile} from './p2-g2-yixiaoxiu-contract.mjs';
import type {YxxMemberScope,YxxMemberFlags,LocalOnly} from './yxx-self-service-authorization.mjs';
import type {YxxSelfServiceStore,YxxInitialRequestInput,YxxSupplementInput} from './yxx-self-service-store.mjs';
import type {H5UrgeInput,H5EvaluationInput} from '../../../contracts/yxx_h5_v2_contracts.js';
import type {YxxH5Lifecycle} from './yxx-h5-v2-lifecycle.mjs';
import type {YxxFeedbackInput} from '../../../contracts/yxx_self_service_feedback_contracts.js';
import type {YxxFeedbackStore} from './yxx-self-service-feedback.mjs';
type RawAuth = Record<string,unknown>;
import type {BoundApplicationRecipient} from './yxx-application-member-auth.mjs';
import {boundApplicationRecipient} from './yxx-application-member-auth.mjs';
export interface YxxCommandContext {readonly notification_recipient?:BoundApplicationRecipient;readonly profile:YxxProfile;readonly flags:YxxMemberFlags;readonly write_flag:boolean;readonly csrf_token?:string;readonly session_generation:string|null;readonly scope:YxxMemberScope}
export type YxxVerifiedWriteContext=YxxCommandContext & {profile:'MEMBER_SELF_SERVICE'|'FULL_SERVICE_LOOP';write_flag:true;csrf_token:string};
export interface YxxHttpCommandInput {request:IncomingMessage;input:unknown;kind?:'SUBMIT'|'SUPPLEMENT'|'FEEDBACK'|'URGE'|'EVALUATION';requestRef?:string|undefined;transaction?:PostgresTransaction}
export interface YxxQuotaInput {profile:YxxProfile;scope:YxxMemberScope;kind:'SUBMIT'|'SUPPLEMENT'|'FEEDBACK'|'URGE'|'EVALUATION';client_command_id:string;transaction:PostgresTransaction}
export type YxxQuota = LocalOnly<YxxQuotaInput,boolean>;
export interface YxxCommandOptions {h5Lifecycle?:YxxH5Lifecycle|null;feedbackStore?:YxxFeedbackStore|null;store:Pick<YxxSelfServiceStore,'accept'|'acceptInTransaction'|'command'>;authenticate:(request:IncomingMessage)=>unknown|Promise<unknown>;recheck:LocalOnly<{request:IncomingMessage;context:YxxCommandContext;transaction?:PostgresTransaction}>;profile?:YxxProfile;flags?:unknown;quota:YxxQuota}
export type YxxSelfServiceCommand=ReturnType<typeof createYxxMemberCommandContext>;
import { timingSafeEqual } from 'node:crypto';
import { snapshotP2015Json } from './p2-015-domain-contracts.mjs';

const HASH = /^[a-f0-9]{64}$/u;
const PROFILES = new Set(['OAUTH_ONLY', 'MEMBER_TICKET_READONLY', 'MEMBER_SELF_SERVICE', 'FULL_SERVICE_LOOP']);

function fail(code:string):never {
  const error = new Error(code) as Error & {code:string};
  error.code = code;
  throw error;
}

function preserveUnavailable(error:unknown):void{
  if(error&&typeof error==='object'&&('status' in error&&(error.status===403||Number(error.status)>=500)||'code' in error&&['YXX_ENTRY_UNAVAILABLE','YXX_UNAVAILABLE','APPLICATION_MEMBER_UNAVAILABLE'].includes(String(error.code))))throw error;
}

function text(value:unknown, code:string, maximum = 128) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum) fail(code);
  return value;
}

function flag(value:unknown) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false' || value === undefined || value === null) return false;
  fail('YXX_COMMAND_FLAGS_INVALID');
}

function equalSecret(left:unknown,right:unknown) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function header(request:IncomingMessage,name:string) {
  const headers = request?.headers;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? null : typeof value === 'string' ? value : null;
}

function configFlags(input:unknown) {
  const value = snapshotP2015Json(input ?? {}) as RawAuth;
  if (Object.keys(value).some((key) => !['YIXIAOXIU_SELF_SERVICE_ENABLED', 'YIXIAOXIU_MY_REPORTS_ENABLED'].includes(key))) {
    fail('YXX_COMMAND_FLAGS_INVALID');
  }
  return Object.freeze({
    YIXIAOXIU_SELF_SERVICE_ENABLED: flag(value.YIXIAOXIU_SELF_SERVICE_ENABLED),
    YIXIAOXIU_MY_REPORTS_ENABLED: flag(value.YIXIAOXIU_MY_REPORTS_ENABLED),
  });
}

function validatedAuth(auth:RawAuth|null,fallbackProfile:YxxProfile,fallbackFlags:YxxMemberFlags):YxxVerifiedWriteContext {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) fail('YXX_AUTH_REQUIRED');
  const selectedProfile = auth.profile ?? fallbackProfile;
  const selectedFlags = auth.flags === undefined ? fallbackFlags : configFlags(auth.flags);
  if (selectedProfile !== fallbackProfile
    || selectedFlags.YIXIAOXIU_SELF_SERVICE_ENABLED !== fallbackFlags.YIXIAOXIU_SELF_SERVICE_ENABLED
    || selectedFlags.YIXIAOXIU_MY_REPORTS_ENABLED !== fallbackFlags.YIXIAOXIU_MY_REPORTS_ENABLED) {
    fail('YXX_MEMBER_WRITE_DISABLED');
  }
  if (selectedProfile === 'MEMBER_TICKET_READONLY' || selectedProfile === 'OAUTH_ONLY'
    || !['MEMBER_SELF_SERVICE', 'FULL_SERVICE_LOOP'].includes(selectedProfile as string)
    || auth.write_flag !== true || selectedFlags.YIXIAOXIU_SELF_SERVICE_ENABLED !== true
    || selectedProfile === 'MEMBER_SELF_SERVICE' && selectedFlags.YIXIAOXIU_MY_REPORTS_ENABLED !== true) {
    fail('YXX_MEMBER_WRITE_DISABLED');
  }
  const csrf = text(auth.csrf_token, 'YXX_COMMAND_AUTH_INVALID', 512);
  const binding = text(auth.canonical_reporter_binding, 'YXX_COMMAND_AUTH_INVALID', 128);
  if (!HASH.test(binding)) fail('YXX_COMMAND_AUTH_INVALID');
  const generationValue = auth.session_generation ?? auth.generation ?? null;
  const sessionGeneration = generationValue === null ? null : text(generationValue, 'YXX_COMMAND_AUTH_INVALID', 256);
  const trusted = {
    scopeHash: binding as YxxMemberScope['scopeHash'],
    sourceCorpScope: text(auth.source_corp_scope, 'YXX_COMMAND_AUTH_INVALID'),
    sourceAppScope: text(auth.source_app_scope, 'YXX_COMMAND_AUTH_INVALID'),
    proofRef: text(auth.proof_ref, 'YXX_COMMAND_AUTH_INVALID', 256),
  };
  return Object.freeze({ profile: selectedProfile as 'MEMBER_SELF_SERVICE'|'FULL_SERVICE_LOOP', flags: selectedFlags, write_flag: true as const,
    csrf_token: csrf, session_generation: sessionGeneration, scope: Object.freeze(trusted),
    ...(auth.notification_recipient===undefined?{}:{notification_recipient:boundApplicationRecipient(auth.notification_recipient)}) });
}

function validatedReadAuth(auth:RawAuth|null,fallbackProfile:YxxProfile,fallbackFlags:YxxMemberFlags):YxxCommandContext {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) fail('YXX_AUTH_REQUIRED');
  const selectedProfile = auth.profile ?? fallbackProfile;
  const selectedFlags = auth.flags === undefined ? fallbackFlags : configFlags(auth.flags);
  if (selectedProfile !== fallbackProfile
    || selectedFlags.YIXIAOXIU_SELF_SERVICE_ENABLED !== fallbackFlags.YIXIAOXIU_SELF_SERVICE_ENABLED
    || selectedFlags.YIXIAOXIU_MY_REPORTS_ENABLED !== fallbackFlags.YIXIAOXIU_MY_REPORTS_ENABLED
    || !['MEMBER_SELF_SERVICE', 'FULL_SERVICE_LOOP'].includes(selectedProfile as string)
    || selectedFlags.YIXIAOXIU_MY_REPORTS_ENABLED !== true) {
    fail('YXX_MEMBER_READ_DISABLED');
  }
  const binding = text(auth.canonical_reporter_binding, 'YXX_COMMAND_AUTH_INVALID', 128);
  if (!HASH.test(binding)) fail('YXX_COMMAND_AUTH_INVALID');
  const generationValue = auth.session_generation ?? auth.generation ?? null;
  const sessionGeneration = generationValue === null ? null : text(generationValue, 'YXX_COMMAND_AUTH_INVALID', 256);
  return Object.freeze({ profile: selectedProfile as YxxProfile, flags: selectedFlags, write_flag: auth.write_flag === true,
    session_generation: sessionGeneration, scope: Object.freeze({ scopeHash: binding as YxxMemberScope['scopeHash'],
      sourceCorpScope: text(auth.source_corp_scope, 'YXX_COMMAND_AUTH_INVALID'),
      sourceAppScope: text(auth.source_app_scope, 'YXX_COMMAND_AUTH_INVALID'),
      proofRef: text(auth.proof_ref, 'YXX_COMMAND_AUTH_INVALID', 256) }) });
}

function sameReadAuthContext(left:YxxCommandContext,right:YxxCommandContext) {
  return left.profile === right.profile
    && left.write_flag === right.write_flag
    && left.flags.YIXIAOXIU_SELF_SERVICE_ENABLED === right.flags.YIXIAOXIU_SELF_SERVICE_ENABLED
    && left.flags.YIXIAOXIU_MY_REPORTS_ENABLED === right.flags.YIXIAOXIU_MY_REPORTS_ENABLED
    && left.session_generation === right.session_generation
    && left.scope.scopeHash === right.scope.scopeHash
    && left.scope.sourceCorpScope === right.scope.sourceCorpScope
    && left.scope.sourceAppScope === right.scope.sourceAppScope
    && left.scope.proofRef === right.scope.proofRef
    && JSON.stringify(left.notification_recipient??null)===JSON.stringify(right.notification_recipient??null);
}

function sameAuthContext(left:YxxCommandContext,right:YxxCommandContext) {
  return left.profile === right.profile
    && left.write_flag === right.write_flag
    && left.flags.YIXIAOXIU_SELF_SERVICE_ENABLED === right.flags.YIXIAOXIU_SELF_SERVICE_ENABLED
    && left.flags.YIXIAOXIU_MY_REPORTS_ENABLED === right.flags.YIXIAOXIU_MY_REPORTS_ENABLED
    && left.session_generation === right.session_generation
    && left.scope.scopeHash === right.scope.scopeHash
    && left.scope.sourceCorpScope === right.scope.sourceCorpScope
    && left.scope.sourceAppScope === right.scope.sourceAppScope
    && left.scope.proofRef === right.scope.proofRef
    && JSON.stringify(left.notification_recipient??null)===JSON.stringify(right.notification_recipient??null);
}

// This adapter is the only command boundary allowed to turn an authenticated
// member request into a Web acceptance. Identity, scope, flags, CSRF and quota
// come from protected server dependencies; none can be supplied by the form.
// `quota.localOnly` is an explicit contract: its callback may use only the
// supplied transaction/local state and must never call OAuth or a network API.
export function createYxxMemberCommandContext({ store, feedbackStore = null,h5Lifecycle=null, authenticate, recheck, profile = 'OAUTH_ONLY', flags = {}, quota }:YxxCommandOptions={} as YxxCommandOptions) {
  if (!store?.accept || typeof authenticate !== 'function' || !PROFILES.has(profile)
    || typeof recheck !== 'function' || recheck.localOnly !== true
    || typeof quota !== 'function' || quota.localOnly !== true) {
    fail('YXX_COMMAND_CONFIG_INVALID');
  }
  const configuredFlags = configFlags(flags);

  async function authorize({ request, input, kind = 'SUBMIT' }:YxxHttpCommandInput={} as YxxHttpCommandInput) {
    if (!['SUBMIT', 'SUPPLEMENT','FEEDBACK','URGE','EVALUATION'].includes(kind)) fail('YXX_COMMAND_INPUT_INVALID');
    const safeInput = snapshotP2015Json(input) as RawAuth | null;
    let auth:RawAuth|null;
    try { auth = snapshotP2015Json(await authenticate(request)) as RawAuth | null; } catch(error) { if(isPostgresDeadlock(error))throw error;preserveUnavailable(error);fail('YXX_AUTH_REQUIRED'); }
    const context = validatedAuth(auth, profile, configuredFlags);
    if (!equalSecret(header(request, 'x-csrf-token'), context.csrf_token)) fail('YXX_CSRF_INVALID');
    const commandId = safeInput?.client_command_id;
    if (header(request, 'idempotency-key') !== commandId) fail('YXX_IDEMPOTENCY_KEY_INVALID');
    return context;
  }

  async function checkQuota(context:YxxCommandContext,value:YxxInitialRequestInput|YxxSupplementInput|YxxFeedbackInput|H5UrgeInput|H5EvaluationInput,kind:YxxQuotaInput['kind'],transaction:PostgresTransaction) {
    try { return await quota({ profile: context.profile, scope: context.scope, kind, client_command_id: value.client_command_id, transaction }) === true; }
    catch(error) { if(isPostgresDeadlock(error))throw error;return false; }
  }

  async function verifyBeforeCommit(context:YxxCommandContext,request:IncomingMessage,transaction?:PostgresTransaction) {
    let latest:RawAuth|null;
    try { latest = snapshotP2015Json(await recheck({ request, context, ...(transaction?{transaction}:{}) })) as RawAuth|null; }
    catch (error) {
      if(isPostgresDeadlock(error))throw error;
      if ((error as {code?:string}|null)?.code === 'YXX_MEMBER_WRITE_DISABLED' || (error as {code?:string}|null)?.code === 'YXX_COMMAND_AUTH_INVALID') throw error;
      fail('YXX_AUTH_RECHECK_FAILED');
    }
    const checked = validatedAuth(latest, context.profile, context.flags);
    if (!sameAuthContext(context, checked)) fail('YXX_AUTH_RECHECK_FAILED');
    return true;
  }

  async function accept({ request, input, kind = 'SUBMIT', requestRef }:YxxHttpCommandInput={} as YxxHttpCommandInput) {
    if(kind!=='SUBMIT'&&kind!=='SUPPLEMENT')fail('YXX_COMMAND_INPUT_INVALID');
    const context = await authorize({ request, input, kind });
    return store.accept({ scope: context.scope, input, kind, requestRef,...(context.notification_recipient?{notificationRecipient:context.notification_recipient}:{}),
      onNewCommand: ({ value, kind: commandKind, transaction }) => checkQuota(context, value, commandKind, transaction),
      onBeforeCommit: ({ transaction }) => verifyBeforeCommit(context, request, transaction) });
  }

  async function acceptInTransaction({ request, input, kind = 'SUBMIT', requestRef, transaction }:YxxHttpCommandInput & {transaction:PostgresTransaction}={} as YxxHttpCommandInput & {transaction:PostgresTransaction}) {
    if(kind!=='SUBMIT'&&kind!=='SUPPLEMENT')fail('YXX_COMMAND_INPUT_INVALID');
    const context = await authorize({ request, input, kind });
    return store.acceptInTransaction({ scope: context.scope, input, kind, requestRef,...(context.notification_recipient?{notificationRecipient:context.notification_recipient}:{}), transaction,
      onNewCommand: ({ value, kind: commandKind, transaction: current }) => checkQuota(context, value, commandKind, current),
      onBeforeCommit: ({ transaction: current }) => verifyBeforeCommit(context, request, current) });
  }

  async function commandStatus({ request, clientCommandId }:{request:IncomingMessage;clientCommandId:unknown}={} as {request:IncomingMessage;clientCommandId:unknown}) {
    let auth:RawAuth|null;
    try { auth = snapshotP2015Json(await authenticate(request)) as RawAuth | null; } catch(error) { preserveUnavailable(error);fail('YXX_AUTH_REQUIRED'); }
    const context = validatedReadAuth(auth, profile, configuredFlags);
    const result = await store.command({ scope: context.scope, clientCommandId });
    let latest:RawAuth|null;
    try { latest = snapshotP2015Json(await recheck({ request, context })) as RawAuth|null; }
    catch { fail('YXX_AUTH_RECHECK_FAILED'); }
    if (!sameReadAuthContext(context, validatedReadAuth(latest, context.profile, context.flags))) {
      fail('YXX_AUTH_RECHECK_FAILED');
    }
    return result;
  }

  async function feedback({request,input,requestRef,transaction}:YxxHttpCommandInput){
    if(!feedbackStore)fail('YXX_MEMBER_WRITE_DISABLED');if(!requestRef)fail('YXX_COMMAND_INPUT_INVALID');
    const context=await authorize({request,input,kind:'FEEDBACK'});
    const options={scope:context.scope,input,requestRef,
      onNewCommand:({value,transaction:tx}:{value:YxxFeedbackInput;transaction:PostgresTransaction})=>checkQuota(context,value,'FEEDBACK',tx),
      onBeforeCommit:({transaction:tx}:{transaction:PostgresTransaction})=>verifyBeforeCommit(context,request,tx)};
    return transaction?feedbackStore.acceptInTransaction({...options,transaction}):feedbackStore.accept(options);
  }
  async function lifecycle({request,input,requestRef,transaction}:YxxHttpCommandInput,purpose:'URGE'|'EVALUATION'){
    if(!h5Lifecycle)fail('YXX_MEMBER_WRITE_DISABLED');if(!requestRef)fail('YXX_COMMAND_INPUT_INVALID');
    const context=await authorize({request,input,kind:purpose});
    const options={scope:context.scope,input,requestRef,
      onNewCommand:({value,transaction:tx}:{value:H5UrgeInput|H5EvaluationInput;transaction:PostgresTransaction})=>checkQuota(context,value,purpose,tx),
      onBeforeCommit:({transaction:tx}:{transaction:PostgresTransaction})=>verifyBeforeCommit(context,request,tx)};
    return purpose==='URGE'?(transaction?h5Lifecycle.urgeInTransaction({...options,transaction}):h5Lifecycle.urge(options))
      :(transaction?h5Lifecycle.evaluateInTransaction({...options,transaction}):h5Lifecycle.evaluate(options));
  }
  return Object.freeze({ authorize, accept, acceptInTransaction, commandStatus, feedback,
    async revalidateWrite({request,context,transaction}:{request:IncomingMessage;context:YxxVerifiedWriteContext;transaction?:PostgresTransaction}):Promise<void>{await verifyBeforeCommit(context,request,transaction);},
    urge:(input:YxxHttpCommandInput)=>lifecycle(input,'URGE'),evaluate:(input:YxxHttpCommandInput)=>lifecycle(input,'EVALUATION') });
}

export const createYxxSelfServiceCommand = createYxxMemberCommandContext;
