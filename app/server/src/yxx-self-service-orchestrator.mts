import {isPostgresDeadlock} from './platform/postgres-pool.mjs';
import {withRealtimeTail} from './workbench-realtime-tail.mjs';
import {lockP2016Realtime} from './p2-016-realtime-appender.mjs';
import {lockCommandTicket,lockIntakeCommandParents} from './workbench-command-parents.mjs';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {YxxProfile} from './p2-g2-yixiaoxiu-contract.mjs';
import type {YxxMemberFlags} from './yxx-self-service-authorization.mjs';
import type {LocalDateTime} from '../../../contracts/time_contracts.js';
import type {DecisionStore,DecisionRecord} from './p2-015-decision-store.mjs';
import type {ManualReviewStore} from './p2-015-manual-review.mjs';
import type {PilotTicketCore,PilotTicketCreateResult,TicketStatus} from './p1-005-pilot-ticket-core.mjs';
import type {createP2016RealtimeProjector} from './p2-016-realtime-projector.mjs';
import type {createYxxSelfServiceStore} from './yxx-self-service-store.mjs';
type RealtimePort=Pick<ReturnType<typeof createP2016RealtimeProjector>,'lock'|'ticket'|'review'>;
type RuleEnginePort=Pick<ReturnType<typeof createRuleEngine>,'evaluate'> & {catalog_version?:string;rule_set_version?:string;getServiceCatalog?:()=>import('./p2-007-service-catalog.mjs').ServiceCatalog};
type IntakeDecisionPort=ReturnType<typeof createServiceIntakeDecisionPort>;
export interface YxxOrchestratorOptions {pool:PostgresPool;ruleEngine?:RuleEnginePort|null|undefined;ticketCore?:Pick<PilotTicketCore,'createForIntakeInTransaction'>|null;decisionStore?:Pick<DecisionStore,'record'|'markAction'>;manualReviewStore?:Pick<ManualReviewStore,'enqueue'>;intakeDecisionPort?:IntakeDecisionPort;realtimeProjector?:RealtimePort|null|undefined;profile?:YxxProfile;featureFlags?:Partial<YxxMemberFlags>}
export interface YxxPendingInput {batchSize?:number;nowEpochMs?:string;signal?:AbortSignal|null|undefined}
export type YxxSelfServiceOrchestrator=ReturnType<typeof createYxxSelfServiceOrchestrator>;
interface WebRoot {intake_id:string;request_ref:string;source_app_scope:string;canonical_reporter_binding:string;input_revision:string;processed_revision:string;retry_count:number;retention_until:string;intake_no:string;status:string;summary:string|null;pilot_ticket_id:string|null;version:number;created_at:LocalDateTime;updated_at:LocalDateTime;intake_retention_until:LocalDateTime}
interface WebSubmission {id:string;kind:'SUBMIT'|'SUPPLEMENT';input_revision:string;canonical_content_hash:string;safe_content:{schema_version?:number;intent?:'FAULT'|'CONTACT_REQUEST';media_refs?:string[];description?:string|null;text?:string;service_code?:string|null;impact_scope?:string;location?:{unknown?:boolean};reported_department_text?:string|null};received_at:LocalDateTime}
interface WebJourney {id:string;reporter_identity_hash:string;source_app_scope:string;status:string;row_version:string}
interface WebLeg {id:string;journey_id:string;leg_ordinal:number;leg_type:string;web_submission_id:string;status:string;row_version:string}
interface SupplementTicket {id:string;status:TicketStatus;version:number;intake_id:string}
interface ProcessActionsInput {transaction:PostgresTransaction;decision:DecisionRecord;root:WebRoot;journey:WebJourney;observedAt:LocalDateTime;decisionStore:Pick<DecisionStore,'record'|'markAction'>;manualReviewStore:Pick<ManualReviewStore,'enqueue'>;ticketCore:Pick<PilotTicketCore,'createForIntakeInTransaction'>;intakeDecisionPort:IntakeDecisionPort;realtimeProjector:RealtimePort|null|undefined}
interface SupplementTicketInput {transaction:PostgresTransaction;ticketId:string|null;traceId:string;realtimeProjector?:RealtimePort|null|undefined}
import { createPilotTicketCore } from './p1-005-pilot-ticket-core.mjs';
import { createRuleEngine } from './p2-007-rule-engine.mjs';
import { routeP2007Decision, routeRuleFailure } from './p2-015-decision-router.mjs';
import { createDecisionStore } from './p2-015-decision-store.mjs';
import { createManualReviewStore } from './p2-015-manual-review.mjs';
import { createServiceIntakeDecisionPort } from './p2-015-service-intake-decision-port.mjs';
import { appendTicketEvent, createTicketActionService } from './p1-006-ticket-state-actions.mjs';
import { safeHash } from './p2-015-domain-contracts.mjs';
import { shanghaiLocalToEpochMs } from './platform/time-contract.mjs';
import type {ClosureRecord} from './service-closure-records.mjs';
import {restoreIntakeClosure,systemRestorableIntakeClosure} from './service-closure-records.mjs';
import {projectServiceClosureNotification} from './service-closure-notifications.mjs';

const MAX_BATCH = 20;
const DEFAULT_BATCH = 10;
const MAX_RULE_TEXT = 20_000;
const WEB_REF = /^[A-Za-z0-9_-]{32}$/u;
const COMMUNICATION_ACTIONS = new Set(['REQUEST_ONE_DESCRIPTION', 'SEND_FIXED_ACKNOWLEDGEMENT', 'SEND_FIXED_SCOPE_NOTICE']);
const PROFILES = new Set(['OAUTH_ONLY', 'MEMBER_TICKET_READONLY', 'MEMBER_SELF_SERVICE', 'FULL_SERVICE_LOOP']);

/** A submitted fault/contact intention is a user assertion, independent of transcription. */
export function routeH5DeclaredRequest(context:NonNullable<Parameters<typeof routeRuleFailure>[0]>,intent:'FAULT'|'CONTACT_REQUEST'){
  return routeP2007Decision({rule_output:{catalog_version:'H5_DECLARED_V2',rule_set_version:'h5-explicit-intent/2',
    result_hash:safeHash({schema_version:2,intent}),domain_intent:'INCIDENT_REPORT',clinical_impact:'UNKNOWN',
    symptom_codes:[],facts:[],missing_fields:[],clarification_needed:false,requires_human_review:false},context});
}

function boundedTicketTitle(value:unknown) {
  if (typeof value !== 'string' || value.length === 0) return null;
  let title = '';
  for (const character of value) {
    if (title.length + character.length > 200) break;
    title += character;
  }
  return title || null;
}

function inputError(code = 'YXX_SELF_SERVICE_INPUT_INVALID') {
  const error = new Error(code) as Error & {code:string};
  (error as {code:string}).code = code;
  return error;
}

function assertPool(pool:PostgresPool) {
  if (!pool?.connect || typeof pool.query !== 'function') throw inputError('YXX_SELF_SERVICE_POOL_REQUIRED');
}

function assertRef(value:unknown) {
  if (typeof value !== 'string' || !WEB_REF.test(value)) throw inputError('YXX_REQUEST_REF_INVALID');
  return value;
}

function sourceText(submissions:WebSubmission[]) {
  const first = submissions.find((row) => row.kind === 'SUBMIT');
  const parts = [];
  if (first?.safe_content?.description) parts.push(first.safe_content.description);
  for (const row of submissions.filter((item) => item.kind === 'SUPPLEMENT')) {
    if (row.safe_content?.text) parts.push(row.safe_content.text);
  }
  return parts.join('\n');
}

function codeForFailure(error:unknown) {
  const code = typeof (error as {code?:unknown}|null)?.code === 'string' ? (error as {code:string}).code : 'YXX_PROCESSING_FAILED';
  return /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'YXX_PROCESSING_FAILED';
}

function configFlag(value:unknown) {
  if (value === undefined || value === null || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw inputError('YXX_SELF_SERVICE_CONFIG_INVALID');
}

async function withTransaction<T>(pool:PostgresPool,operation:(transaction:PostgresTransaction)=>Promise<T>):Promise<T> {
  const transaction = await pool.connect();
  let destroy = false;
  try {
    await transaction.query('BEGIN');
    const result = await operation(transaction);
    await transaction.query('COMMIT');
    return result;
  } catch (error) {
    try { await transaction.query('ROLLBACK'); } catch { destroy = true; }
    throw error;
  } finally {
    transaction.release(destroy);
  }
}

async function loadWebRoot(transaction:PostgresTransaction,requestRef:unknown) {
  const intake=(await transaction.query<{id:string}>('SELECT intake_id::text AS id FROM intake.web_request_binding WHERE request_ref=$1',[requestRef])).rows[0];
  if(!intake)throw inputError('YXX_NOT_FOUND');
  await lockIntakeCommandParents(transaction,[intake.id]);
  const ticket=(await transaction.query<{id:string|null}>('SELECT pilot_ticket_id::text AS id FROM intake.service_intake WHERE id=$1::uuid',[intake.id])).rows[0];
  if(ticket?.id)await lockCommandTicket(transaction,ticket.id);
  await transaction.query('SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1 AND intake_id=$2::uuid FOR NO KEY UPDATE',[requestRef,intake.id]);
  const root = await transaction.query<WebRoot>(
    `SELECT b.intake_id::text,b.request_ref,b.source_app_scope,b.canonical_reporter_binding,
            b.input_revision,b.processed_revision,b.retry_count,b.retention_until,
            i.intake_no,i.status,i.summary,i.pilot_ticket_id::text,i.version,
            to_char(i.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at,
            to_char(i.updated_at,'YYYY-MM-DD HH24:MI:SS') AS updated_at,
            to_char(i.retention_until,'YYYY-MM-DD HH24:MI:SS') AS intake_retention_until
       FROM intake.web_request_binding b
       JOIN intake.service_intake i ON i.id=b.intake_id
      WHERE b.request_ref=$1 AND b.intake_id=$2::uuid AND b.revoked_at IS NULL
        AND b.retention_until>platform.local_from_epoch_ms(platform.physical_epoch_ms()) AND i.retention_until>platform.local_from_epoch_ms(platform.physical_epoch_ms())`, [requestRef,intake.id],
  );
  if (root.rowCount !== 1) throw inputError('YXX_NOT_FOUND');
  const row = (root.rows[0] as WebRoot);
  const submissions = await transaction.query<WebSubmission>(
    `SELECT id::text,kind,input_revision,canonical_content_hash,safe_content,
            to_char(received_at,'YYYY-MM-DD HH24:MI:SS') AS received_at
       FROM intake.web_submission
      WHERE intake_id=$1::uuid AND retention_until>platform.local_from_epoch_ms(platform.physical_epoch_ms()) ORDER BY input_revision FOR SHARE`, [row.intake_id],
  );
  if (submissions.rows.length === 0 || submissions.rows.length !== Number(row.input_revision)
      || submissions.rows.some((item,index)=>Number(item.input_revision)!==index+1 || item.kind!==(index===0?'SUBMIT':'SUPPLEMENT'))) {
    throw inputError('YXX_WEB_INPUT_SNAPSHOT_MISSING');
  }
  return { row, submissions: submissions.rows };
}

async function ensureWebJourney(transaction:PostgresTransaction,root:WebRoot) {
  const existing = await transaction.query<WebJourney>(
    `SELECT id::text,reporter_identity_hash,source_app_scope,status,row_version::text
       FROM intake.contact_journey WHERE origin_intake_id=$1::uuid FOR NO KEY UPDATE`, [root.intake_id],
  );
  if (existing.rowCount === 1) {
    if ((existing.rows[0] as WebJourney).reporter_identity_hash !== root.canonical_reporter_binding
      || (existing.rows[0] as WebJourney).source_app_scope !== root.source_app_scope) throw inputError('YXX_SCOPE_CONFLICT');
    return (existing.rows[0] as WebJourney);
  }
  const epoch = shanghaiLocalToEpochMs(root.created_at);
  const profile = { source: 'YIXIAOXIU_WEB', version: 'v1', account_status: 'ACTIVE' };
  const inserted = await transaction.query<WebJourney>(
    `INSERT INTO intake.contact_journey (
       creation_key,origin_intake_id,entry_mode,origin_channel,current_channel,source_app_scope,
       reporter_identity_hash,profile_resolution_status,profile_snapshot,profile_snapshot_hash,status,
       evaluation_due_at,evaluation_due_epoch_ms,reported_at,last_activity_at,privacy_class,
       retention_until,retention_until_epoch_ms
     ) VALUES ($1,$2::uuid,'APP_WEB_SELF_SERVICE','PORTAL','PORTAL',$3,$4,'NOT_REQUIRED',$5::jsonb,$6,
       'OPEN',$7::timestamp without time zone,$8::bigint,$7::timestamp without time zone,
       $7::timestamp without time zone,'PERSONAL',$9::timestamp without time zone,$10::bigint)
     RETURNING id::text,reporter_identity_hash,source_app_scope,status,row_version::text`,
    [`web:${root.intake_id}`, root.intake_id, root.source_app_scope, root.canonical_reporter_binding,
      JSON.stringify(profile), safeHash(profile), root.created_at, epoch, root.intake_retention_until,
      shanghaiLocalToEpochMs(root.intake_retention_until)],
  );
  return (inserted.rows[0] as WebJourney);
}

async function ensureWebLeg(transaction:PostgresTransaction,root:WebRoot,journey:WebJourney,submissionId:string) {
  const existing = await transaction.query<WebLeg>(
    `SELECT id::text,journey_id::text,leg_ordinal,leg_type,web_submission_id::text,status,row_version::text
       FROM intake.channel_leg WHERE source_intake_id=$1::uuid FOR UPDATE`, [root.intake_id],
  );
  if (existing.rowCount === 1) {
    if ((existing.rows[0] as WebLeg).journey_id !== journey.id || (existing.rows[0] as WebLeg).leg_type !== 'WEB_FORM') throw inputError('YXX_WEB_LEG_CONFLICT');
    return (existing.rows[0] as WebLeg);
  }
  const inserted = await transaction.query<WebLeg>(
    `INSERT INTO intake.channel_leg (
       journey_id,leg_ordinal,leg_type,source_intake_id,web_submission_id,
       provider_context_hash,channel_identity_hash,reporter_identity_hash,status,opened_at
     ) VALUES ($1::uuid,1,'WEB_FORM',$2::uuid,$3::uuid,$4,$5,$6,'OPEN',$7::timestamp without time zone)
     RETURNING id::text,journey_id::text,leg_ordinal,leg_type,web_submission_id::text,status,row_version::text`,
    [journey.id, root.intake_id, submissionId, safeHash({ provider: 'YIXIAOXIU_WEB' }),
      safeHash({ source_app_scope: root.source_app_scope }), root.canonical_reporter_binding, root.created_at],
  );
  return (inserted.rows[0] as WebLeg);
}

function classificationCode(decision:DecisionRecord) {
  if (decision.result_code === 'INCIDENT_REVIEW_CANDIDATE'
    || (decision.result_code === 'MANUAL_REVIEW_REQUIRED' && decision.ticket_creation_recommended)) return 'TICKET_ELIGIBLE';
  return decision.result_code;
}

function ticketId(result:PilotTicketCreateResult) {
  return result?.ticket?.id ?? (result as {ticket_id?:string})?.ticket_id ?? (result as {id?:string})?.id ?? null;
}

async function resumeWaitingRequesterTicket({ transaction, ticketId: id, traceId }:SupplementTicketInput) {
  if (!id) return null;
  const current = await transaction.query<Pick<SupplementTicket,'id'|'version'|'status'>>(
    'SELECT id::text,version,status FROM pilot_ticket.ticket WHERE id=$1::uuid FOR NO KEY UPDATE', [id],
  );
  if (current.rowCount !== 1 || (current.rows[0] as Pick<SupplementTicket,'id'|'version'|'status'>).status !== 'WAITING_REQUESTER') return null;
  return createTicketActionService().performInTransaction({
    ticketId: id,
    action: 'resume',
    expectedVersion: (current.rows[0] as SupplementTicket).version,
    actor: { type: 'SYSTEM', id: null },
    reasonCode: 'WEB_SUPPLEMENT_RECEIVED',
    traceId,
  }, transaction);
}

async function recordWebSupplement({ transaction, ticketId: id, traceId, realtimeProjector }:SupplementTicketInput) {
  const resumed = await resumeWaitingRequesterTicket({ transaction, ticketId: id, traceId });
  if (resumed) {
    await realtimeProjector?.ticket?.({ transaction, ticket: resumed.ticket, event: resumed.event });
    return resumed;
  }
  const current = await transaction.query<SupplementTicket>(
    `SELECT id::text,status,version,source_intake_id::text AS intake_id
       FROM pilot_ticket.ticket WHERE id=$1::uuid FOR NO KEY UPDATE`, [id],
  );
  if (current.rowCount !== 1 || ['COMPLETED', 'DISMISSED'].includes((current.rows[0] as Pick<SupplementTicket,'id'|'version'|'status'>).status)) return null;
  const updated = await transaction.query<SupplementTicket>(
    `UPDATE pilot_ticket.ticket
        SET version=version+1,updated_at=GREATEST(created_at,platform.local_now())
      WHERE id=$1::uuid AND status NOT IN ('COMPLETED','DISMISSED')
      RETURNING id::text,status,version,source_intake_id::text AS intake_id`, [id],
  );
  if (updated.rowCount !== 1) return null;
  const ticket = (updated.rows[0] as SupplementTicket);
  const event = await appendTicketEvent({ transaction, ticket, eventType: 'ticket.information_added',
    oldStatus: (current.rows[0] as Pick<SupplementTicket,'id'|'version'|'status'>).status, newStatus: ticket.status, actor: { type: 'SYSTEM', id: null },
    reasonCode: 'WEB_SUPPLEMENT_RECEIVED', traceId });
  await realtimeProjector?.ticket?.({ transaction, ticket, event });
  return { ticket, event };
}

async function processActions({ transaction, decision, root, journey, observedAt, decisionStore, manualReviewStore, ticketCore, intakeDecisionPort, realtimeProjector }:ProcessActionsInput) {
  let linkedTicketId = decision.linked_ticket_id ?? null;
  const results = [];
  for (const action of decision.actions) {
    if (action.state !== 'PROPOSED') {
      results.push({ action_id: action.id, replayed: true });
      continue;
    }
    const commandHash = safeHash({ action_key: action.action_key, payload_hash: action.payload_hash });
    let resultRefType = 'INTAKE';
    let resultRefId = root.intake_id;
    if (action.action_type === 'APPLY_INTAKE_CLASSIFICATION') {
      await intakeDecisionPort.apply({ transaction, input: {
        intake_id: root.intake_id, decision_id: decision.id, result_code: classificationCode(decision),
        catalog_version: decision.catalog_version, rule_set_version: decision.rule_set_version,
        occurred_at: observedAt, trace_id: `yxx:${root.request_ref}`,
      } });
    } else if (action.action_type === 'CREATE_MINIMAL_TICKET' || action.action_type === 'ROUTE_SERVICE_REQUEST') {
      const created = await ticketCore.createForIntakeInTransaction({
        intakeId: root.intake_id, transaction, occurredAt: observedAt, traceId: `yxx:${root.request_ref}`,
        title: boundedTicketTitle(root.summary),
      });
      linkedTicketId = ticketId(created);
      if (!linkedTicketId) throw inputError('YXX_TICKET_CORE_NO_RESULT');
      if (created.created === true) {
        const event = await appendTicketEvent({ transaction, ticket: created.ticket,
          eventType: 'ticket.created', actor: { type: 'SYSTEM', id: null }, traceId: `yxx:${root.request_ref}` });
        // Web tickets have no WeCom leg, but still belong to the existing
        // workbench realtime stream. Keep projection in this transaction so
        // a committed Ticket cannot be invisible until a full refresh.
        await realtimeProjector?.ticket?.({ transaction, ticket: created.ticket, event });
      }
      resultRefType = 'TICKET'; resultRefId = linkedTicketId;
      await transaction.query(
        `UPDATE intake.contact_journey SET linked_ticket_id=$2::uuid,status='TICKET_LINKED',ended_at=NULL,
           row_version=row_version+1,updated_at=GREATEST(created_at,platform.local_now()) WHERE id=$1::uuid`,
        [journey.id, linkedTicketId],
      );
      await transaction.query('UPDATE intake.deterministic_decision SET linked_ticket_id=$2::uuid WHERE id=$1::uuid', [decision.id, linkedTicketId]);
    } else if (['ENQUEUE_MANUAL_REVIEW', 'ENQUEUE_INCIDENT_REVIEW', 'QUERY_AUTHORIZED_STATUS', 'ROUTE_BUSINESS_CONSULTATION'].includes(action.action_type)) {
      const review = await manualReviewStore.enqueue({ transaction, input: {
        journey_id: journey.id, decision_id: decision.id, service_intake_id: root.intake_id,
        linked_ticket_id: linkedTicketId, basis_input_revision: Number(decision.basis_input_revision),
        review_reason_code: action.action_type === 'ENQUEUE_INCIDENT_REVIEW' ? 'INCIDENT_CANDIDATE_HUMAN_CONFIRMATION' : decision.reason_code,
        priority: decision.safe_result?.clinical_safety_risk === 'CRITICAL_REVIEW_REQUIRED' ? 'URGENT' : 'NORMAL',
      } });
      await realtimeProjector?.review?.({ transaction, reviewId: review.id });
      resultRefType = 'MANUAL_REVIEW'; resultRefId = review.id;
      await transaction.query(
        `UPDATE intake.contact_journey SET status='WAITING_REVIEW',row_version=row_version+1,
           updated_at=GREATEST(created_at,platform.local_now()) WHERE id=$1::uuid`, [journey.id],
      );
    } else if (action.action_type === 'APPEND_RELATED_FOLLOW_UP') {
      resultRefType = 'JOURNEY'; resultRefId = journey.id;
    } else if (COMMUNICATION_ACTIONS.has(action.action_type)) {
      // APP_ONLY is a hard boundary. A future route must never turn this into a
      // Message/Outbox/Delivery call by accident.
      await decisionStore.markAction({ transaction, action_id: action.id, state: 'CANCELLED',
        command_id: action.id, command_hash: commandHash, error_code: 'APP_ONLY', executed_at: observedAt });
      results.push({ action_id: action.id, cancelled: true, reason: 'APP_ONLY' });
      continue;
    } else {
      throw inputError('YXX_ACTION_UNSUPPORTED');
    }
    await decisionStore.markAction({ transaction, action_id: action.id, state: 'EXECUTED',
      command_id: action.id, command_hash: commandHash, result_ref_type: resultRefType,
      result_ref_id: String(resultRefId), executed_at: observedAt });
    results.push({ action_id: action.id, action_type: action.action_type, result_ref_type: resultRefType, result_ref_id: String(resultRefId) });
  }
  if (decision.result_code === 'NEEDS_DESCRIPTION') {
    await transaction.query(`UPDATE intake.contact_journey SET status='WAITING_DESCRIPTION',ended_at=NULL,
      row_version=row_version+1,updated_at=GREATEST(created_at,platform.local_now())
      WHERE id=$1::uuid AND status<>'WAITING_DESCRIPTION'`, [journey.id]);
  }
  if (root.pilot_ticket_id) {
    const supplement = await recordWebSupplement({ transaction, ticketId: root.pilot_ticket_id,
      traceId: `yxx:${root.request_ref}:supplement`, realtimeProjector });
    if (supplement) results.push({ action_type: 'RECORD_WEB_SUPPLEMENT', result_ref_type: 'TICKET', result_ref_id: root.pilot_ticket_id });
  }
  return { results, linkedTicketId };
}

/**
 * ADR-0056 supplement: a reporter supplement after the system closed the Intake as outside IT scope restores it, so the
 * supplement is judged again together with the earlier material. Manual closures, other system closures and linked Intakes stay
 * closed (INTAKE_CLOSED). The caller holds the Web binding and Intake row locks; the closure record lock makes it happen once.
 */
async function restoreSystemOutOfScopeClosure(transaction:PostgresTransaction,root:WebRoot,realtimeProjector:RealtimePort|null|undefined):Promise<boolean>{
  if(root.pilot_ticket_id!==null)return false;
  const record=(await transaction.query<ClosureRecord>(
    'SELECT * FROM pilot_ticket.closure_record WHERE intake_id=$1::uuid AND restored_at IS NULL FOR UPDATE',[root.intake_id])).rows[0];
  if(!record||!systemRestorableIntakeClosure(record))return false;
  const intake=(await transaction.query<{request_type:string;linked_ticket:boolean}>(
    `SELECT i.request_type,(EXISTS(SELECT 1 FROM pilot_ticket.ticket direct WHERE direct.source_intake_id=i.id)
      OR EXISTS(SELECT 1 FROM intake.channel_leg own JOIN intake.contact_journey j ON j.id=own.journey_id
        WHERE own.source_intake_id=i.id AND j.linked_ticket_id IS NOT NULL)) AS linked_ticket
       FROM intake.service_intake i WHERE i.id=$1::uuid`,[root.intake_id])).rows[0];
  if(!intake||intake.linked_ticket)return false;
  await restoreIntakeClosure(transaction,{intakeId:root.intake_id,version:Number(root.version),requestType:intake.request_type,record,actor:null,
    traceId:`yxx:${root.request_ref}:restore:${root.input_revision}`,
    detail:{restore_source:'SYSTEM',trigger:'REPORTER_SUPPLEMENT',closure_id:record.id,input_revision:String(root.input_revision)},
    reviewRestored:async reviewId=>{await realtimeProjector?.review?.({transaction,reviewId});}});
  // Web closures and restorations are shown only in the App (WEB_APP_ONLY); this settles the restoration notification without a message.
  await projectServiceClosureNotification({transaction,recordId:record.id,restoring:true});
  return true;
}

export function createYxxSelfServiceOrchestrator({ pool, ruleEngine = null, ticketCore = null,
  decisionStore = createDecisionStore({ webSource: true }), manualReviewStore = createManualReviewStore({ webSource: true }),
  intakeDecisionPort = createServiceIntakeDecisionPort(), realtimeProjector = null,
  profile = 'OAUTH_ONLY', featureFlags = {} }:YxxOrchestratorOptions={} as YxxOrchestratorOptions) {
  assertPool(pool);
  if (!PROFILES.has(profile) || !featureFlags || typeof featureFlags !== 'object' || Array.isArray(featureFlags)
    || Object.keys(featureFlags).some((key) => !['YIXIAOXIU_SELF_SERVICE_ENABLED', 'YIXIAOXIU_MY_REPORTS_ENABLED'].includes(key))) {
    throw inputError('YXX_SELF_SERVICE_CONFIG_INVALID');
  }
  const configuredFlags = Object.freeze({
    YIXIAOXIU_SELF_SERVICE_ENABLED: configFlag(featureFlags.YIXIAOXIU_SELF_SERVICE_ENABLED),
    YIXIAOXIU_MY_REPORTS_ENABLED: configFlag(featureFlags.YIXIAOXIU_MY_REPORTS_ENABLED),
  });
  const canProcess = profile === 'FULL_SERVICE_LOOP'
    ? configuredFlags.YIXIAOXIU_SELF_SERVICE_ENABLED === true
    : profile === 'MEMBER_SELF_SERVICE'
      && configuredFlags.YIXIAOXIU_SELF_SERVICE_ENABLED === true
      && configuredFlags.YIXIAOXIU_MY_REPORTS_ENABLED === true;
  const engine:RuleEnginePort = ruleEngine ?? createRuleEngine();
  const core = ticketCore ?? createPilotTicketCore({ pool });
  let pumpRunning = false;

  async function processOne({ requestRef }:{requestRef:unknown}={} as {requestRef:unknown}) {
    assertRef(requestRef);
    if (!canProcess) return Object.freeze({ processed: false, reason: 'FEATURE_DISABLED', profile, flags: configuredFlags });
    try {
      return await withTransaction(pool,async transaction=>{
        const finalChecks:(()=>Promise<void>)[]=[];
        const result=await withRealtimeTail(transaction,async()=>{
        await (realtimeProjector?.lock??lockP2016Realtime)(transaction);
        let { row: root, submissions } = await loadWebRoot(transaction, requestRef);
        if(root.status==='DISMISSED'){
          if(Number(root.processed_revision)>=Number(root.input_revision)
            ||!await restoreSystemOutOfScopeClosure(transaction,root,realtimeProjector))return {processed:false,reason:'INTAKE_CLOSED',request_ref:requestRef};
          ({ row: root, submissions } = await loadWebRoot(transaction, requestRef));
        }
        if (Number(root.processed_revision) >= Number(root.input_revision)) return { processed: false, replayed: true, request_ref: requestRef };
        const latest = (submissions.at(-1) as WebSubmission);
        const text = sourceText(submissions);
        const sourceHash = safeHash(submissions.map((item) => ({ id: item.id, revision: item.input_revision, hash: item.canonical_content_hash })));
        const revision = Number(root.input_revision);
        const windowStart = Number((submissions[0] as WebSubmission).input_revision);
        const windowCount = submissions.length;
        const initial = submissions.find((item) => item.kind === 'SUBMIT')?.safe_content ?? {};
        const webFields = { service_code: initial.service_code ?? null, impact_scope: initial.impact_scope ?? 'UNKNOWN',
          location_unknown: initial.location?.unknown === true, reported_department_present: Boolean(initial.reported_department_text) };
        const journey = await ensureWebJourney(transaction, root);
        const leg = await ensureWebLeg(transaction, root, journey, latest.id);
        const verifyInputs=async()=>{
          const retained=await transaction.query(`SELECT 1 FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id
            JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.id=$3
            WHERE b.intake_id=$1 AND b.request_ref=$2 AND b.revoked_at IS NULL AND b.input_revision=$4
            AND LEAST(i.retention_until_epoch_ms,b.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()
            AND (SELECT count(*) FROM intake.web_submission s WHERE s.intake_id=i.id AND s.id=ANY($5::uuid[])
              AND s.retention_until_epoch_ms>platform.physical_epoch_ms())=$4`,[root.intake_id,requestRef,journey.id,revision,submissions.map(item=>item.id)]);
          if(retained.rowCount!==1)throw inputError('YXX_WEB_INPUT_SNAPSHOT_MISSING');
        };
        await verifyInputs();finalChecks.push(verifyInputs);
        const sourceRefs = submissions.map((item) => `web:${item.id}`);
        const routeContext = {
          service_intake_id: root.intake_id, journey_ref: journey.id, delivery_mode: 'APP_ONLY',
          source_refs: sourceRefs, message_sequence_window: { start: windowStart, end: revision, count: windowCount },
          safe_normalized_text: text.length <= MAX_RULE_TEXT ? text : '',
          input_hash: safeHash({ source_hash: sourceHash, input_revision: revision, web_fields: webFields }), web_fields: webFields,
          conflicts: [], reliable_follow_up: false,
        };
        let routed:ReturnType<typeof routeP2007Decision>;
        await transaction.query('SAVEPOINT yxx_rule_evaluation');
        try {
          if(initial.schema_version===2&&(initial.intent==='FAULT'||initial.intent==='CONTACT_REQUEST')){
            routed=routeH5DeclaredRequest(routeContext,initial.intent);
          }else{
            if (text.length > MAX_RULE_TEXT) throw inputError('YXX_RULE_WINDOW_LIMIT_EXCEEDED');
            const output = engine.evaluate({ text, source_ref: `web:${root.intake_id}:${revision}`, observed_at: latest.received_at,
              source_kind: 'WEB', service_code:webFields.service_code, context: { existing_ticket: root.pilot_ticket_id !== null, web_fields: webFields } });
            routed = routeP2007Decision({ rule_output: output, context: routeContext });
          }
          await transaction.query('RELEASE SAVEPOINT yxx_rule_evaluation');
        } catch (error) {
          if(isPostgresDeadlock(error))throw error;
          await transaction.query('ROLLBACK TO SAVEPOINT yxx_rule_evaluation');
          await transaction.query('RELEASE SAVEPOINT yxx_rule_evaluation');
          routed = routeRuleFailure({ ...routeContext, catalog_version: engine.catalog_version ?? 'UNAVAILABLE', rule_set_version: engine.rule_set_version ?? 'UNAVAILABLE' });
        }
        const decision = await decisionStore.record({ transaction, input: {
          journey_id: journey.id, channel_leg_id: leg.id, service_intake_id: root.intake_id,
          conversation_session_id: null, linked_ticket_id: root.pilot_ticket_id,
          source_window_start_sequence: windowStart, source_window_end_sequence: revision, source_message_count: windowCount,
          source_hash: sourceHash, catalog_version: routed.catalog_version, rule_set_version: routed.rule_set_version,
          engine_version: routed.engine_version, decision_policy_version: routed.decision_policy_version,
          result_code: routed.result_code, reason_code: routed.reason_code, input_hash: routed.input_hash,
          result_hash: routed.result_hash, safe_result: routed, requires_manual_review: routed.manual_review_required,
          ticket_creation_recommended: routed.ticket_creation_recommended, incident_review_candidate: routed.incident_review_candidate,
          observed_at: latest.received_at, safe_action_suggestions: routed.safe_action_suggestions,
          source_kind: 'WEB', primary_web_submission_id: leg.web_submission_id, basis_input_revision: revision,
        } });
        const actions = await processActions({ transaction, decision, root, journey, observedAt: latest.received_at,
          decisionStore, manualReviewStore, ticketCore: core, intakeDecisionPort, realtimeProjector });
        if (decision.result_code === 'ACKNOWLEDGEMENT') {
          const [requestType, intakeStatus] = ['CHATTER', 'COMPLETED'];
          const terminal = await transaction.query<{version:number;status:string;request_type:string}>(
            `UPDATE intake.service_intake SET request_type=$2,status=$3,version=version+1,
                updated_at=GREATEST(created_at,platform.local_now())
              WHERE id=$1::uuid AND pilot_ticket_id IS NULL
              RETURNING version,status,request_type`, [root.intake_id, requestType, intakeStatus],
          );
          if (terminal.rowCount === 1) {
            const ordinal = ((await transaction.query<{ordinal:number}>(
              'SELECT COALESCE(max(event_ordinal),0)::integer+1 AS ordinal FROM intake.service_intake_event WHERE intake_id=$1::uuid', [root.intake_id],
            )).rows[0] as { ordinal: number; }).ordinal;
            await transaction.query(
              `INSERT INTO intake.service_intake_event(event_type,aggregate_type,intake_id,aggregate_version,event_ordinal,occurred_at,trace_id,payload)
                VALUES('intake.rule_decision_applied','intake',$1::uuid,$2,$3,$4::timestamp without time zone,$5,$6::jsonb)`,
              [root.intake_id, (terminal.rows[0] as { version: number; status: string; request_type: string; }).version, ordinal, latest.received_at, `yxx:${root.request_ref}`,
                JSON.stringify({ intake_id: root.intake_id, decision_id: decision.id, new_status: (terminal.rows[0] as { version: number; status: string; request_type: string; }).status,
                  new_request_type: (terminal.rows[0] as { version: number; status: string; request_type: string; }).request_type, reason_code: decision.reason_code })],
            );
            await transaction.query(`UPDATE intake.contact_journey
              SET status='ENDED',ended_at=GREATEST(last_activity_at,$2::timestamp without time zone),
                  last_activity_at=GREATEST(last_activity_at,$2::timestamp without time zone),row_version=row_version+1,
                  updated_at=GREATEST(created_at,$2::timestamp without time zone)
              WHERE id=$1::uuid AND status<>'ENDED'`, [journey.id, latest.received_at]);
          }
        }
        const cursor = await transaction.query(
          `UPDATE intake.web_request_binding
              SET processed_revision=$2,next_attempt_epoch_ms=NULL,last_safe_error_code=NULL,updated_at=platform.local_now()
            WHERE intake_id=$1::uuid AND input_revision=$3
            RETURNING processed_revision`, [root.intake_id, revision, revision],
        );
        if (cursor.rowCount !== 1) throw inputError('YXX_INPUT_CHANGED');
        return { processed: true, replayed: decision.replayed === true, request_ref: requestRef,
          intake_no: root.intake_no, input_revision: String(revision), result_code: decision.result_code,
          decision_id: decision.id, ticket_id: actions.linkedTicketId, action_results: actions.results };
        });
        for(const check of finalChecks)await check();return result;
      });
    } catch (error) {
      const safeCode = codeForFailure(error);
      try {
        await withTransaction(pool, async (transaction) => {
          await transaction.query(
            `UPDATE intake.web_request_binding
                SET retry_count=LEAST(retry_count+1,1000),last_safe_error_code=$2,
                    next_attempt_epoch_ms=platform.physical_epoch_ms()+LEAST(300000,1000*(retry_count+1)),updated_at=platform.local_now()
              WHERE request_ref=$1 AND revoked_at IS NULL AND processed_revision<input_revision`, [requestRef, safeCode],
          );
        });
      } catch { /* preserve the original failure; the committed input remains pending */ }
      return { processed: false, pending: true, request_ref: requestRef, error_code: safeCode };
    }
  }

  async function runPending({ batchSize = DEFAULT_BATCH, nowEpochMs = String(Date.now()), signal = null }:YxxPendingInput={}) {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) throw inputError('YXX_BATCH_INVALID');
    if (signal?.aborted) return Object.freeze({ processed: 0, claimed: 0, reason: 'ABORTED', profile, flags: configuredFlags });
    if (pumpRunning) return Object.freeze({ processed: 0, claimed: 0, reason: 'BUSY', profile, flags: configuredFlags });
    pumpRunning = true;
    try {
      const candidates = await pool.query<{request_ref:string}>(
        `SELECT b.request_ref FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id
          WHERE b.input_revision>b.processed_revision AND b.revoked_at IS NULL
            AND b.retention_until>platform.local_from_epoch_ms(platform.physical_epoch_ms())
            AND (i.status<>'DISMISSED' OR EXISTS(SELECT 1 FROM pilot_ticket.closure_record c WHERE c.intake_id=i.id AND c.restored_at IS NULL
              AND c.subject_type='INTAKE' AND c.source='SYSTEM' AND c.reason_code='NOT_IT_SCOPE' AND c.secondary_reason_code='OUT_OF_SCOPE_CONFIRMED'))
            AND (b.next_attempt_epoch_ms IS NULL OR b.next_attempt_epoch_ms<=$1::bigint)
          ORDER BY COALESCE(b.next_attempt_epoch_ms,0),b.intake_id LIMIT $2`, [nowEpochMs, batchSize],
      );
      const results = [];
      for (const candidate of candidates.rows) {
        if (signal?.aborted) break;
        results.push(await processOne({ requestRef: candidate.request_ref }));
      }
      return Object.freeze({ processed: results.filter((item) => item.processed).length, claimed: results.length, results, profile, flags: configuredFlags });
    } finally { pumpRunning = false; }
  }

  async function processPending(options:YxxPendingInput={}) {
    if (!canProcess) return Object.freeze({ processed: 0, claimed: 0, reason: 'FEATURE_DISABLED', profile, flags: configuredFlags });
    if (profile === 'FULL_SERVICE_LOOP') return Object.freeze({ processed: 0, claimed: 0, reason: 'WORKER_OWNER', profile, flags: configuredFlags });
    return runPending(options);
  }

  async function processPendingFromWorker(options:YxxPendingInput={}) {
    if (!canProcess) return Object.freeze({ processed: 0, claimed: 0, reason: 'FEATURE_DISABLED', profile, flags: configuredFlags });
    if (profile !== 'FULL_SERVICE_LOOP') return Object.freeze({ processed: 0, claimed: 0, reason: 'PROFILE_NOT_WORKER', profile, flags: configuredFlags });
    return runPending(options);
  }

  return Object.freeze({ profile, flags: configuredFlags, processOne, processPending, processPendingFromWorker });
}

export function createYxxSelfServiceWorker({ orchestrator, pollMilliseconds = 5_000 }:{orchestrator:YxxSelfServiceOrchestrator;pollMilliseconds?:number}={} as {orchestrator:YxxSelfServiceOrchestrator;pollMilliseconds?:number}) {
  if (!orchestrator?.processPending || orchestrator.profile !== 'MEMBER_SELF_SERVICE'
    || !Number.isInteger(pollMilliseconds) || pollMilliseconds < 100 || pollMilliseconds > 60_000) {
    throw inputError('YXX_SELF_SERVICE_WORKER_CONFIG_INVALID');
  }
  let stopped = true;
  let running = false;
  let timer:ReturnType<typeof setTimeout>|null=null;
  const schedule: (signal?:AbortSignal|null)=>void = (signal) => {
    if (stopped || signal?.aborted) return;
    timer = setTimeout(async () => {
      timer = null;
      if (running) return schedule(signal);
      running = true;
      try { await orchestrator.processPending({ signal }); } catch { /* leave the durable pending cursor for the next bounded poll */ }
      finally { running = false; schedule(signal); }
    }, pollMilliseconds);
    timer.unref?.();
  };
  return Object.freeze({
    runOnce(input:YxxPendingInput={}) { return orchestrator.processPending(input); },
    start({ signal }:{signal?:AbortSignal|null|undefined}={}) { if (!stopped) return false; stopped = false; schedule(signal); return true; },
    async stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null; } while (running) await new Promise((resolve) => setTimeout(resolve, 10)); return Object.freeze({ stopped: true, running: false }); },
  });
}
