
import type { PostgresPool, PostgresTransaction } from './platform/postgres-pool.mjs';
import type { CommunicationDeliveryStatus, CommunicationMessageType, CommunicationSenderRequest, ProviderSideEffectState } from '../../../contracts/communication_contracts.js';
import type { CommunicationSenderResult } from './p2-004-communication-sender-port.mjs';
export interface DeliveryViewRow { id: string; outbox_id: string; status: CommunicationDeliveryStatus; provider: string; attempt_count: number; last_error_code: string | null; side_effect_state: ProviderSideEffectState; sent_at: unknown; sent_epoch_ms?: unknown }
interface ClaimRow { id: string; outbox_id: string; provider: string; channel_account_id: string; target_type: 'PERSON' | 'GROUP'; target_id: string; target_hash: string; idempotency_key: string; attempt_count: number; message_type: CommunicationMessageType; sender_system_code:string|null; content: Record<string, unknown> }
type ClaimedDelivery = Readonly<ClaimRow & { lease_token: string; lease_expires_epoch_ms: string }>;
type StartedDelivery = Readonly<ClaimedDelivery & { attempt_no: number; started_at: string; started_epoch_ms: string }>;
type RecoveryRow = { id: string; outbox_id: string; attempt_count: number };
type AttemptRow = { attempt_count: number };
type IdRow = { id: string };
type Failure = ReturnType<typeof publicError>;
export type CommunicationDeliveryView = ReturnType<typeof deliveryView>;
type TxExecutor = <T>(operation: (transaction: PostgresTransaction) => Promise<T>) => Promise<T>;
type ClockOptions = { pool?: PostgresPool; now?: () => Date; nowEpochMs?: (() => unknown) | null };
export interface CommunicationWorkerOptions extends ClockOptions {
  attemptAdmission?:((input:{transaction:PostgresTransaction;deliveryId:string})=>Promise<boolean>)|null;
  sender?: { send(request: CommunicationSenderRequest): Promise<CommunicationSenderResult> }; enabled?: boolean; batchSize?: number; leaseMs?: number; sendTimeoutMs?: number; retryBaseMs?: number; maxAttempts?: number; maxDeliveriesPerTargetWindow?: number; rateLimitWindowMs?: number;
}
export interface ReconciliationInput { deliveryId: string; expectedStatus: 'RECONCILIATION_REQUIRED'; resolution: 'CONFIRMED_SENT' | 'CONFIRMED_NOT_SENT_REQUEUE' | 'CANCEL'; reasonCode: string; authorized?: boolean; transaction?: PostgresTransaction | null }
export interface DeliveryRetryInput { deliveryId: string; authorized?: boolean; reasonCode?: string; transaction?: PostgresTransaction | null }
type ErrorObservation = { code?: unknown } | null | undefined;

import { randomUUID } from 'node:crypto';

import { COMMUNICATION_ERROR_CODES } from './p2-004-communication-core.mjs';
import {
  addEpochMilliseconds,
  assertEpochMsString,
  assertLocalDateTime,
  formatEpochMsToShanghaiLocal,
} from './platform/time-contract.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const RESOLUTIONS = new Set(['CONFIRMED_SENT', 'CONFIRMED_NOT_SENT_REQUEUE', 'CANCEL']);

function publicError(code: string, retryable = false) {
  return Object.freeze({ ok: false as const, error: Object.freeze({ code, retryable }) });
}

function safeCode(value: unknown, fallback: string) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,128}$/u.test(value) ? value : fallback;
}

/** The existing cancellation transition and audit, also usable for proven unsent legacy dead letters. */
export async function cancelUnattemptedDeliveryInTransaction({transaction,deliveryId,expected,reasonCode,occurredEpochMs}:{transaction:PostgresTransaction;deliveryId:string;expected:{status:'LEASED';leaseToken:string}|{status:'DEAD_LETTER'|'PENDING'};reasonCode:string;occurredEpochMs:string}):Promise<boolean>{
  const epoch=assertEpochMsString(occurredEpochMs),local=formatEpochMsToShanghaiLocal(epoch);
  const cancelled=await transaction.query<AttemptRow>(`UPDATE communication.delivery SET status='CANCELLED',side_effect_state='NOT_ATTEMPTED',attempt_count=attempt_count+1,
    lease_token=NULL,lease_expires_at=NULL,lease_expires_epoch_ms=NULL,send_started_at=NULL,send_started_epoch_ms=NULL,last_error_code=$4,updated_at=$5::timestamp without time zone
    WHERE id=$1::uuid AND status=$2 AND side_effect_state='NOT_ATTEMPTED' AND ($2<>'LEASED' OR lease_token=$3::uuid) RETURNING attempt_count`,
    [deliveryId,expected.status,expected.status==='LEASED'?expected.leaseToken:null,safeCode(reasonCode,'COMMUNICATION_CANCELLED'),local]);
  const count=cancelled.rows[0]?.attempt_count;if(count===undefined)return false;
  await transaction.query(`INSERT INTO communication.delivery_attempt(delivery_id,attempt_no,outcome,side_effect_state,error_code,started_at,started_epoch_ms,completed_at,completed_epoch_ms)
    VALUES($1::uuid,$2,'CANCELLED','NOT_ATTEMPTED',$3,$4::timestamp without time zone,$5::bigint,$4::timestamp without time zone,$5::bigint)`,[deliveryId,count,safeCode(reasonCode,'COMMUNICATION_CANCELLED'),local,epoch]);
  return true;
}

function validClock(nowEpochMs: (() => unknown) | null, legacyNow: () => Date) {
  let epochMs;
  if (typeof nowEpochMs === 'function') {
    epochMs = assertEpochMsString(nowEpochMs());
  } else {
    const value = legacyNow();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getTime() < 0) {
      throw new TypeError('clock must return non-negative epoch milliseconds.');
    }
    epochMs = String(Math.trunc(value.getTime()));
  }
  return Object.freeze({ epoch_ms: epochMs, local_datetime: formatEpochMsToShanghaiLocal(epochMs) });
}

function deliveryView(row: DeliveryViewRow) {
  return Object.freeze({
    source_kind: 'COMMUNICATION',
    delivery_id: row.id,
    outbox_id: row.outbox_id,
    status: row.status,
    channel: row.provider,
    attempt_count: Number(row.attempt_count),
    last_error_code: row.last_error_code,
    side_effect_state: row.side_effect_state,
    sent_at: row.sent_at === null ? null : assertLocalDateTime(row.sent_at),
    sent_epoch_ms: row.sent_epoch_ms === null || row.sent_epoch_ms === undefined
      ? null : assertEpochMsString(row.sent_epoch_ms),
  });
}

async function withTransaction<T>(pool: PostgresPool | undefined, operation: (transaction: PostgresTransaction) => Promise<T>): Promise<T> {
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { destroy = true; }
    throw error;
  } finally {
    client.release(destroy);
  }
}

function validatePositiveIntegers(values: Record<string, number>) {
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer.`);
  }
}

export function createCommunicationDeliveryWorker({
  pool,
  sender,
  enabled = false,
  now = () => new Date(),
  nowEpochMs = null,
  batchSize = 20,
  leaseMs = 30_000,
  sendTimeoutMs = 5_000,
  retryBaseMs = 1_000,
  maxAttempts = 5,
  maxDeliveriesPerTargetWindow = 20,
  rateLimitWindowMs = 60_000,
  attemptAdmission=null,
}: CommunicationWorkerOptions = {}) {
  if (typeof enabled !== 'boolean' || !sender || typeof sender.send !== 'function'
    || (attemptAdmission!==null&&typeof attemptAdmission!=='function')
    || (nowEpochMs !== null && typeof nowEpochMs !== 'function') || typeof now !== 'function') throw new TypeError('Communication worker configuration is invalid.');
  validatePositiveIntegers({ batchSize, leaseMs, sendTimeoutMs, retryBaseMs, maxAttempts, maxDeliveriesPerTargetWindow, rateLimitWindowMs });
  if (batchSize > 20 || sendTimeoutMs > leaseMs) throw new TypeError('Communication worker limits are invalid.');

  async function recoverExpiredSending(limit = batchSize) {
    if (!enabled) return Object.freeze({ recovered: 0, delivery_ids: Object.freeze([]) });
    const recoveredAt = validClock(nowEpochMs, now);
    return withTransaction(pool, async (transaction) => {
      const selected = await transaction.query<RecoveryRow>(
        `SELECT id::text, outbox_id::text, attempt_count
           FROM communication.delivery
          WHERE status = 'SENDING' AND lease_expires_epoch_ms <= $1::bigint
          ORDER BY lease_expires_epoch_ms, delivery.id
          FOR UPDATE SKIP LOCKED LIMIT $2::integer`,
        [recoveredAt.epoch_ms, limit],
      );
      for (const delivery of selected.rows) {
        await transaction.query(
          `UPDATE communication.delivery
              SET status = 'RECONCILIATION_REQUIRED', side_effect_state = 'UNKNOWN',
                  lease_token = NULL, lease_expires_at = NULL, lease_expires_epoch_ms = NULL,
                  last_error_code = $2, updated_at = $3::timestamp without time zone
            WHERE id = $1::uuid`,
          [delivery.id, COMMUNICATION_ERROR_CODES.reconciliationRequired, recoveredAt.local_datetime],
        );
        await transaction.query(
          `UPDATE communication.delivery_attempt
              SET outcome = 'RECONCILIATION_REQUIRED', side_effect_state = 'UNKNOWN',
                  error_code = $3, completed_at = $4::timestamp without time zone,
                  completed_epoch_ms = $5::bigint
            WHERE delivery_id = $1::uuid AND attempt_no = $2 AND outcome = 'STARTED'`,
          [delivery.id, Number(delivery.attempt_count), COMMUNICATION_ERROR_CODES.reconciliationRequired,
            recoveredAt.local_datetime, recoveredAt.epoch_ms],
        );
      }
      return Object.freeze({ recovered: selected.rowCount, delivery_ids: Object.freeze(selected.rows.map((row) => row.id)) });
    });
  }

  async function claimOne(deliveryId: string | null = null) {
    const claimedAt = validClock(nowEpochMs, now);
    const leaseToken = randomUUID();
    const leaseExpiresEpochMs = addEpochMilliseconds(claimedAt.epoch_ms, leaseMs);
    const rateLimitStartEpochMs = BigInt(claimedAt.epoch_ms) > BigInt(rateLimitWindowMs)
      ? String(BigInt(claimedAt.epoch_ms) - BigInt(rateLimitWindowMs)) : '0';
    return withTransaction(pool, async (transaction) => {
      const parameters = deliveryId === null
        ? [claimedAt.epoch_ms, rateLimitStartEpochMs, maxDeliveriesPerTargetWindow]
        : [claimedAt.epoch_ms, rateLimitStartEpochMs, maxDeliveriesPerTargetWindow, deliveryId];
      const selected = await transaction.query<ClaimRow>(
        `SELECT delivery.id::text, delivery.outbox_id::text, delivery.provider,
                delivery.channel_account_id, delivery.target_type, delivery.target_id,
                delivery.target_hash, delivery.idempotency_key, delivery.attempt_count,
                message.message_type, message.sender_system_code, message.content
           FROM communication.delivery AS delivery
           JOIN communication.outbox AS outbox ON outbox.id = delivery.outbox_id
           JOIN communication.message AS message ON message.id = outbox.message_id
          WHERE (($4::uuid IS NULL) OR delivery.id = $4::uuid)
            AND ((delivery.status = 'PENDING' AND delivery.next_attempt_epoch_ms <= $1::bigint)
              OR (delivery.status = 'LEASED' AND delivery.lease_expires_epoch_ms <= $1::bigint))
            AND pg_try_advisory_xact_lock(hashtext(delivery.provider), hashtext(delivery.target_hash))
            AND (SELECT count(*) FROM communication.delivery AS rate_delivery
                  WHERE rate_delivery.provider = delivery.provider
                    AND rate_delivery.target_hash = delivery.target_hash
                    AND ((rate_delivery.status = 'SENT' AND rate_delivery.sent_epoch_ms > $2::bigint)
                      OR (rate_delivery.status = 'SENDING' AND rate_delivery.lease_expires_epoch_ms > $1::bigint))) < $3::integer
          ORDER BY delivery.priority, delivery.next_attempt_epoch_ms, delivery.created_at, delivery.id
          FOR UPDATE OF delivery SKIP LOCKED LIMIT 1`,
        deliveryId === null ? [...parameters, null] : parameters,
      );
      if (selected.rowCount !== 1) return null;
      const claim = selected.rows[0] as ClaimRow;
      const updated = await transaction.query<IdRow>(
        `UPDATE communication.delivery
            SET status = 'LEASED', lease_token = $2::uuid, lease_expires_epoch_ms = $3::bigint,
                send_started_at = NULL, send_started_epoch_ms = NULL,
                side_effect_state = 'NOT_ATTEMPTED', updated_at = $4::timestamp without time zone
          WHERE id = $1::uuid AND status IN ('PENDING','LEASED')
          RETURNING id::text`,
        [claim.id, leaseToken, leaseExpiresEpochMs, claimedAt.local_datetime],
      );
      if (updated.rowCount !== 1) return null;
      return Object.freeze({ ...claim, lease_token: leaseToken, lease_expires_epoch_ms: leaseExpiresEpochMs });
    });
  }

  async function startClaim(claim: ClaimedDelivery) {
    const startedAt = validClock(nowEpochMs, now);
    return withTransaction(pool, async (transaction) => {
      // Every consumer, including the split-process Worker, must fail closed
      // for this purpose when its current-eligibility admission is not mounted.
      // Old purposes keep their existing no-hook behavior and need no Incident DDL.
      if(['INCIDENT_PUBLIC_PROGRESS','RULE_FIRST_ORCHESTRATOR'].includes(claim.sender_system_code??'')&&!attemptAdmission||attemptAdmission&&!await attemptAdmission({transaction,deliveryId:claim.id})){
        const cancellationCode=claim.sender_system_code==='RULE_FIRST_ORCHESTRATOR'?'COMMUNICATION_RULE_REPLY_SUPPRESSED':'COMMUNICATION_DESTINATION_NO_LONGER_ELIGIBLE';
        await cancelUnattemptedDeliveryInTransaction({transaction,deliveryId:claim.id,expected:{status:'LEASED',leaseToken:claim.lease_token},reasonCode:cancellationCode,occurredEpochMs:startedAt.epoch_ms});return null;
      }
      const updated = await transaction.query<AttemptRow>(
        `UPDATE communication.delivery
            SET status = 'SENDING', attempt_count = attempt_count + 1,
                send_started_epoch_ms = $3::bigint, updated_at = $4::timestamp without time zone
          WHERE id = $1::uuid AND status = 'LEASED' AND lease_token = $2::uuid
            AND lease_expires_epoch_ms > $3::bigint
          RETURNING attempt_count`,
        [claim.id, claim.lease_token, startedAt.epoch_ms, startedAt.local_datetime],
      );
      if (updated.rowCount !== 1) return null;
      const attemptNo = Number((updated.rows[0] as AttemptRow).attempt_count);
      await transaction.query(
        `INSERT INTO communication.delivery_attempt (
           delivery_id, attempt_no, outcome, side_effect_state, lease_token, request_id,
           started_at, started_epoch_ms
         ) VALUES ($1::uuid,$2,'STARTED','NOT_ATTEMPTED',$3::uuid,$4,$5::timestamp without time zone,$6::bigint)`,
        [claim.id, attemptNo, claim.lease_token, `comm-attempt-${claim.lease_token}`,
          startedAt.local_datetime, startedAt.epoch_ms],
      );
      return Object.freeze({ ...claim, attempt_no: attemptNo, started_at: startedAt.local_datetime,
        started_epoch_ms: startedAt.epoch_ms });
    });
  }

  async function finalize(started: StartedDelivery, result: CommunicationSenderResult) {
    const completedAt = validClock(nowEpochMs, now);
    return withTransaction(pool, async (transaction) => {
      const locked = await transaction.query<DeliveryViewRow>(
        `SELECT id::text, outbox_id::text, status, attempt_count, side_effect_state,
                last_error_code, sent_at, sent_epoch_ms::text
           FROM communication.delivery
          WHERE id = $1::uuid AND status = 'SENDING' AND lease_token = $2::uuid
          FOR UPDATE`,
        [started.id, started.lease_token],
      );
      if (locked.rowCount !== 1 || Number((locked.rows[0] as DeliveryViewRow).attempt_count) !== started.attempt_no) return null;
      let status;
      let sideEffectState;
      let attemptOutcome;
      let errorCode = null;
      let sentEpochMs = null;
      let nextAttemptEpochMs = completedAt.epoch_ms;
      let providerMessageId = null;
      if (result.outcome === 'ACKNOWLEDGED') {
        status = 'SENT';
        sideEffectState = 'ACKNOWLEDGED';
        attemptOutcome = 'SENT';
        sentEpochMs = completedAt.epoch_ms;
        providerMessageId = result.provider_message_id;
      } else if (result.outcome === 'UNKNOWN') {
        status = 'RECONCILIATION_REQUIRED';
        sideEffectState = 'UNKNOWN';
        attemptOutcome = 'RECONCILIATION_REQUIRED';
        errorCode = safeCode(result.error_code, COMMUNICATION_ERROR_CODES.reconciliationRequired);
      } else {
        sideEffectState = 'NOT_ATTEMPTED';
        errorCode = safeCode(result.error_code, COMMUNICATION_ERROR_CODES.sendRejected);
        const terminal = result.retryable === false || started.attempt_no >= maxAttempts;
        status = terminal ? 'DEAD_LETTER' : 'PENDING';
        attemptOutcome = terminal ? 'DEAD_LETTER' : 'RETRY_SCHEDULED';
        nextAttemptEpochMs = addEpochMilliseconds(
          completedAt.epoch_ms,
          retryBaseMs * (2 ** Math.max(0, started.attempt_no - 1)),
        );
      }
      const updated = await transaction.query<DeliveryViewRow>(
          `UPDATE communication.delivery
            SET status = $3, side_effect_state = $4, next_attempt_epoch_ms = $5::bigint,
                lease_token = NULL, lease_expires_at = NULL, lease_expires_epoch_ms = NULL,
                send_started_at = CASE WHEN $3 = 'PENDING' THEN NULL ELSE send_started_at END,
                send_started_epoch_ms = CASE WHEN $3 = 'PENDING' THEN NULL ELSE send_started_epoch_ms END,
                last_error_code = $6, provider_message_id = $7,
                sent_epoch_ms = $8::bigint, updated_at = $9::timestamp without time zone
          WHERE id = $1::uuid AND lease_token = $2::uuid AND status = 'SENDING'
          RETURNING id::text, outbox_id::text, status, provider, attempt_count,
                    last_error_code, side_effect_state, sent_at, sent_epoch_ms::text`,
        [started.id, started.lease_token, status, sideEffectState, nextAttemptEpochMs,
          errorCode, providerMessageId, sentEpochMs, completedAt.local_datetime],
      );
      await transaction.query(
        `UPDATE communication.delivery_attempt
            SET outcome = $3, side_effect_state = $4, error_code = $5,
                provider_message_id = $6, completed_at = $7::timestamp without time zone,
                completed_epoch_ms = $8::bigint
          WHERE delivery_id = $1::uuid AND attempt_no = $2 AND outcome = 'STARTED'`,
        [started.id, started.attempt_no, attemptOutcome, sideEffectState, errorCode,
          providerMessageId, completedAt.local_datetime, completedAt.epoch_ms],
      );
      return deliveryView(updated.rows[0] as DeliveryViewRow);
    });
  }

  async function sendOutsideTransaction(started: StartedDelivery) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutResult = new Promise<CommunicationSenderResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ outcome: 'UNKNOWN', provider_message_id: null, error_code: COMMUNICATION_ERROR_CODES.sendTimeout, retryable: false });
      }, sendTimeoutMs);
    });
    let result: CommunicationSenderResult;
    try {
      result = await Promise.race([
        Promise.resolve((sender as NonNullable<CommunicationWorkerOptions['sender']>).send({
          provider: started.provider,
          channel_account_id: started.channel_account_id,
          target_type: started.target_type,
          target_id: started.target_id,
          delivery_id: started.id,
          idempotency_key: started.idempotency_key,
          message: Object.freeze({ message_type: started.message_type, content: started.content }),
          signal: controller.signal,
        })),
        timeoutResult,
      ]);
    } catch (error) {
      result = (error as ErrorObservation)?.code === 'GATEWAY_UNAVAILABLE_BEFORE_SEND'
        ? { outcome: 'REJECTED_NOT_APPLIED', provider_message_id: null, error_code: 'GATEWAY_UNAVAILABLE', retryable: true }
        : { outcome: 'UNKNOWN', provider_message_id: null, error_code: COMMUNICATION_ERROR_CODES.reconciliationRequired, retryable: false };
    } finally {
      clearTimeout(timer);
    }
    if (!result || !['ACKNOWLEDGED', 'REJECTED_NOT_APPLIED', 'UNKNOWN'].includes(result.outcome)) {
      result = { outcome: 'UNKNOWN', provider_message_id: null, error_code: COMMUNICATION_ERROR_CODES.reconciliationRequired, retryable: false };
    }
    return finalize(started, result);
  }

  async function deliverClaim(claim: ClaimedDelivery) {
    const started = await startClaim(claim);
    return started === null ? null : sendOutsideTransaction(started);
  }

  async function deliver({ deliveryId }: { deliveryId: string }) {
    if (!enabled) return publicError(COMMUNICATION_ERROR_CODES.disabled);
    if (typeof deliveryId !== 'string' || !UUID_PATTERN.test(deliveryId)) return publicError(COMMUNICATION_ERROR_CODES.deliveryNotFound);
    await recoverExpiredSending();
    const claim = await claimOne(deliveryId);
    return claim === null ? null : deliverClaim(claim);
  }

  async function getDelivery({ deliveryId }: { deliveryId: string }) {
    if (!enabled) return publicError(COMMUNICATION_ERROR_CODES.disabled);
    if (typeof deliveryId !== 'string' || !UUID_PATTERN.test(deliveryId)) return publicError(COMMUNICATION_ERROR_CODES.deliveryNotFound);
    const result = await (pool as PostgresPool).query<DeliveryViewRow>(
      `SELECT id::text, outbox_id::text, status, provider, attempt_count,
              last_error_code, side_effect_state, sent_at, sent_epoch_ms::text
         FROM communication.delivery WHERE id = $1::uuid`, [deliveryId],
    );
    return result.rowCount === 1 ? deliveryView(result.rows[0] as DeliveryViewRow) : null;
  }

  async function runOnce({ limit = batchSize }: { limit?: number } = {}) {
    if (!enabled) return Object.freeze({ processed: 0, results: Object.freeze([]), disabled: true });
    if (!Number.isInteger(limit) || limit < 1 || limit > batchSize) throw new TypeError('Worker limit exceeds bounded batch size.');
    await recoverExpiredSending(limit);
    const results = [];
    for (let index = 0; index < limit; index += 1) {
      const claim = await claimOne();
      if (claim === null) break;
      const result = await deliverClaim(claim);
      if (result !== null) results.push(result);
    }
    return Object.freeze({ processed: results.length, results: Object.freeze(results), disabled: false });
  }

  return Object.freeze({ runOnce, deliver, getDelivery, recoverExpiredSending });
}

export function createCommunicationReconciliationPort({ pool, now = () => new Date(), nowEpochMs = null }: ClockOptions = {}) {
  if (!pool || typeof pool.connect !== 'function' || typeof now !== 'function'
    || (nowEpochMs !== null && typeof nowEpochMs !== 'function')) throw new TypeError('Reconciliation port configuration is invalid.');
  return Object.freeze({
    async reconcileUnknownDelivery({ deliveryId, expectedStatus, resolution, reasonCode, authorized = false, transaction = null }: ReconciliationInput) {
      if (authorized !== true) return publicError(COMMUNICATION_ERROR_CODES.reconciliationUnauthorized);
      if (expectedStatus !== 'RECONCILIATION_REQUIRED' || !RESOLUTIONS.has(resolution)
        || typeof deliveryId !== 'string' || !UUID_PATTERN.test(deliveryId)
        || typeof reasonCode !== 'string' || !/^[A-Z0-9_]{1,128}$/u.test(reasonCode)) {
        return publicError(COMMUNICATION_ERROR_CODES.commandInvalid);
      }
      const reconciledAt = validClock(nowEpochMs, now);
      const execute: TxExecutor=transaction===null?operation=>withTransaction(pool,operation):operation=>operation(transaction as PostgresTransaction);
      return execute(async (transaction) => {
        const selected = await transaction.query<DeliveryViewRow>(
          `SELECT id::text, outbox_id::text, status, provider, attempt_count,
                  last_error_code, side_effect_state, sent_at, sent_epoch_ms::text
             FROM communication.delivery WHERE id = $1::uuid FOR UPDATE`,
          [deliveryId],
        );
        if (selected.rowCount !== 1) return publicError(COMMUNICATION_ERROR_CODES.deliveryNotFound);
        if ((selected.rows[0] as DeliveryViewRow).status !== expectedStatus) return publicError(COMMUNICATION_ERROR_CODES.leaseConflict);
        const attemptNo = Number((selected.rows[0] as DeliveryViewRow).attempt_count) + 1;
        const target = resolution === 'CONFIRMED_SENT'
          ? { status: 'SENT', side: 'ACKNOWLEDGED', outcome: 'SENT', sentEpochMs: reconciledAt.epoch_ms, sendStarted: 'KEEP' }
          : resolution === 'CONFIRMED_NOT_SENT_REQUEUE'
            ? { status: 'PENDING', side: 'NOT_ATTEMPTED', outcome: 'RETRY_SCHEDULED', sentEpochMs: null, sendStarted: null }
            : { status: 'CANCELLED', side: 'UNKNOWN', outcome: 'CANCELLED', sentEpochMs: null, sendStarted: 'KEEP' };
        const updated = await transaction.query<DeliveryViewRow>(
          `UPDATE communication.delivery
              SET status = $2, side_effect_state = $3, attempt_count = $4,
                   next_attempt_epoch_ms = $5::bigint, lease_token = NULL,
                   lease_expires_at = NULL, lease_expires_epoch_ms = NULL,
                   send_started_at = CASE WHEN $6::boolean THEN send_started_at ELSE NULL END,
                   send_started_epoch_ms = CASE WHEN $6::boolean THEN send_started_epoch_ms ELSE NULL END,
                   last_error_code = $7,
                   sent_at = CASE WHEN $8::bigint IS NULL THEN NULL ELSE sent_at END,
                   sent_epoch_ms = $8::bigint, updated_at = $9::timestamp without time zone
            WHERE id = $1::uuid
            RETURNING id::text, outbox_id::text, status, provider, attempt_count,
                      last_error_code, side_effect_state, sent_at, sent_epoch_ms::text`,
          [deliveryId, target.status, target.side, attemptNo, reconciledAt.epoch_ms,
            target.sendStarted === 'KEEP', reasonCode, target.sentEpochMs, reconciledAt.local_datetime],
        );
        await transaction.query(
          `INSERT INTO communication.delivery_attempt (
             delivery_id, attempt_no, outcome, side_effect_state, error_code,
             started_at, started_epoch_ms, completed_at, completed_epoch_ms
           ) VALUES ($1::uuid,$2,$3,$4,$5,$6::timestamp without time zone,$7::bigint,$6::timestamp without time zone,$7::bigint)`,
          [deliveryId, attemptNo, target.outcome, target.side, reasonCode,
            reconciledAt.local_datetime, reconciledAt.epoch_ms],
        );
        return deliveryView(updated.rows[0] as DeliveryViewRow);
      });
    },
  });
}

export function createCommunicationDeliveryOperatorPort({ pool, now = () => new Date(), nowEpochMs = null }: ClockOptions = {}) {
  if (!pool || typeof pool.connect !== 'function' || typeof now !== 'function'
    || (nowEpochMs !== null && typeof nowEpochMs !== 'function')) throw new TypeError('Delivery operator port configuration is invalid.');
  return Object.freeze({
    async scheduleRetry({ deliveryId, authorized = false, reasonCode = 'OPERATOR_RETRY', transaction = null }: DeliveryRetryInput) {
      if (authorized !== true) return publicError(COMMUNICATION_ERROR_CODES.senderUnauthorized);
      if (typeof deliveryId !== 'string' || !UUID_PATTERN.test(deliveryId)
        || typeof reasonCode !== 'string' || !/^[A-Z0-9_]{1,128}$/u.test(reasonCode)) {
        return publicError(COMMUNICATION_ERROR_CODES.commandInvalid);
      }
      const occurredAt = validClock(nowEpochMs, now);
      const execute: TxExecutor=transaction===null?operation=>withTransaction(pool,operation):operation=>operation(transaction as PostgresTransaction);
      return execute(async (transaction) => {
        const selected = await transaction.query<DeliveryViewRow>(
          `SELECT id::text,outbox_id::text,status,provider,attempt_count,last_error_code,side_effect_state,sent_at,sent_epoch_ms::text
             FROM communication.delivery WHERE id=$1::uuid FOR UPDATE`, [deliveryId]);
        if (selected.rowCount !== 1) return publicError(COMMUNICATION_ERROR_CODES.deliveryNotFound);
        const row = selected.rows[0] as DeliveryViewRow;
        if (row.status === 'PENDING') return deliveryView(row);
        if (row.status === 'RECONCILIATION_REQUIRED') return publicError(COMMUNICATION_ERROR_CODES.reconciliationRequired);
        if (row.status !== 'DEAD_LETTER' || row.side_effect_state !== 'NOT_ATTEMPTED') {
          return publicError(COMMUNICATION_ERROR_CODES.leaseConflict);
        }
        const attemptNo = Number(row.attempt_count) + 1;
        const updated = await transaction.query<DeliveryViewRow>(
          `UPDATE communication.delivery
              SET status='PENDING',side_effect_state='NOT_ATTEMPTED',attempt_count=$2,
                  next_attempt_epoch_ms=$3::bigint,lease_token=NULL,lease_expires_at=NULL,lease_expires_epoch_ms=NULL,
                  send_started_at=NULL,send_started_epoch_ms=NULL,last_error_code=$4,updated_at=$5::timestamp without time zone
            WHERE id=$1::uuid
            RETURNING id::text,outbox_id::text,status,provider,attempt_count,last_error_code,side_effect_state,sent_at,sent_epoch_ms::text`,
          [deliveryId, attemptNo, occurredAt.epoch_ms, reasonCode, occurredAt.local_datetime],
        );
        await transaction.query(
          `INSERT INTO communication.delivery_attempt
             (delivery_id,attempt_no,outcome,side_effect_state,error_code,
              started_at,started_epoch_ms,completed_at,completed_epoch_ms)
           VALUES ($1::uuid,$2,'RETRY_SCHEDULED','NOT_ATTEMPTED',$3,$4::timestamp without time zone,$5::bigint,$4::timestamp without time zone,$5::bigint)`,
          [deliveryId, attemptNo, reasonCode, occurredAt.local_datetime, occurredAt.epoch_ms],
        );
        return deliveryView(updated.rows[0] as DeliveryViewRow);
      });
    },
  });
}
