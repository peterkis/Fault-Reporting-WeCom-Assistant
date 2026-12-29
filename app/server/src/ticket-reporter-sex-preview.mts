import type {PostgresPool, PostgresTransaction} from './platform/postgres-pool.mjs';
import {shanghaiLocalToEpochMs} from './platform/time-contract.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';
import {reporterIdentityHash} from './p2-015-contact-journey.mjs';
import {sha256Canonical} from './p2-007-domain-utils.mjs';
import {hashReporterProfile} from './p2-015-reporter-profile.mjs';
import {THIRD_STAFF_SOURCE} from './p2-007-staff-directory-contracts.mjs';
import {applicationMemberId} from './wecom-application-member.mjs';
import {applicationRecipientProof} from './yxx-application-member-auth.mjs';
import type {ReporterApplicationScope} from './workbench-reporter-directory.mjs';
import {normalizeReporterSex, type ReporterSexDictionary} from './reporter-directory-fields.mjs';
import {REPORTER_SEX_MIGRATION, reporterProfileVersion} from './ticket-reporter-sex.mjs';

export interface PreviewBatch {
  readonly batchId: string;
  readonly expectedDatabase: string;
  readonly ticketIds: readonly string[];
  readonly dictionaryRevision: number;
  // Approved historical dictionaries keyed by the original directory snapshot,
  // never the codes configured for today's lookup.
  readonly dictionaries: ReadonlyMap<string, ReporterSexDictionary>;
  readonly bot?: {botId: string; identityHmacKey: string} | undefined;
  readonly application?: ReporterApplicationScope | undefined;
  // Trusted maintenance caller supplies both ticket read and historical-use grants.
  readonly authorizedTickets: (ticketIds: readonly string[], tx?: PostgresTransaction) => Promise<ReadonlySet<string>>;
}

interface Row {
  id: string;
  intake_id: string;
  expires: string;
  provider: string;
  existing: boolean;
  missing: boolean;
  linked: boolean;
  retained: boolean;
  reporter: string | null;
  bot: string | null;
  identity: string;
  snapshot: Record<string, unknown> | null;
  digest: string;
  web: {corp: string; app: string; member: string; proof: string; valid: boolean} | null;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const batchLimit = 100;

export interface HistoricalValue {
  intakeId: string;
  identity: string;
  value: 'MALE' | 'FEMALE';
  captured: string | null;
  expires: string;
  fingerprint: string;
}
function classify(row: Row, batch: PreviewBatch, stamp: string, eligible: Map<string, HistoricalValue>) {
  if (row.missing) return 'noEvidence';
  if (!row.retained) return 'expired';
  if (!row.linked) return 'conflict';
  if (row.existing) return 'existing';
  if (row.provider === 'WECOM_AIBOT') {
    if (!batch.bot || batch.bot.botId !== row.bot || !row.bot || batch.bot.identityHmacKey.length < 16) return 'ineligible';
    if (!row.reporter || reporterIdentityHash({provider: row.provider, bot_id: row.bot,
      reporter_external_id: row.reporter, hmac_key: batch.bot.identityHmacKey}) !== row.identity) return 'conflict';
  } else if (row.provider === 'YIXIAOXIU_WEB') {
    const app = batch.application, binding = row.web;
    if (!app || !binding || binding.valid !== true || !app.scopeSecret || !app.corpId || !app.agentId) return 'ineligible';
    if (binding.corp !== app.corpId || binding.app !== app.agentId || !applicationMemberId(binding.member)
      || binding.proof !== applicationRecipientProof(app.scopeSecret, {
        scopeHash: row.identity, sourceCorpScope: app.corpId, sourceAppScope: app.agentId,
      }, binding.member)) return 'conflict';
  } else {
    // Legacy staff-entered contact text is not identity evidence.
    return 'noEvidence';
  }
  const profile = row.snapshot;
  if (!profile || profile.source !== THIRD_STAFF_SOURCE) return 'noEvidence';
  try {
    if (hashReporterProfile(profile) !== row.digest) return 'conflict';
    if (profile.sex == null || profile.sex === '') return 'noEvidence';
    const {version, ...original} = profile;
    if (version !== 'third-party-member-' + hashReporterProfile(original)) return 'conflict';
  } catch { return 'conflict'; }
  const key = profile.directory_snapshot_version;
  if (typeof key !== 'string' || !key.trim() || profile.account_status !== 'ACTIVE') return 'noEvidence';
  const value=normalizeReporterSex(profile.sex, batch.dictionaries.get(key));
  if (!value) return 'noEvidence';
  let captured: string | null = null;
  if (profile.fetched_at != null) {
    try { captured=shanghaiLocalToEpochMs(profile.fetched_at); } catch { return 'conflict'; }
    if (BigInt(captured)>BigInt(stamp)) return 'conflict';
  }
  const fingerprint=sha256Canonical([row.id,row.intake_id,row.identity,row.digest,row.provider,row.bot,
    row.web?.corp??null,row.web?.app??null,row.web?.member??null,value,captured]);
  eligible.set(row.id,{intakeId:row.intake_id,identity:row.identity,value,captured,expires:row.expires,fingerprint});
  return 'eligible';
}

export function snapshotHistoryRequest(request: PreviewBatch) {
  const batch = {
    ...request, bot: request.bot && {...request.bot}, application: request.application && {...request.application},
    dictionaries: new Map(Array.from(request.dictionaries, ([key, value]) => [key, {...value}] as const)),
  };
  const ids = Object.freeze([...batch.ticketIds]);
  if (!uuid.test(batch.batchId) || !batch.expectedDatabase || ids.length < 1 || ids.length > batchLimit
    || new Set(ids).size !== ids.length || ids.some(id => !uuid.test(id))
    || !Number.isSafeInteger(batch.dictionaryRevision) || batch.dictionaryRevision < 1) {
    throw Error('INVALID_REPORTER_PREVIEW_BATCH');
  }
  return {...batch, ticketIds: ids};
}

/** Internal maintenance projection. Never return this result from a user-facing endpoint. */
export async function inspectHistory(tx: PostgresTransaction, batch: PreviewBatch, selected: readonly string[]) {
    const counts = {existing: 0, eligible: 0, noEvidence: 0, conflict: 0, expired: 0, ineligible: batch.ticketIds.length - selected.length};
    const eligible = new Map<string, HistoricalValue>();
    const stamp = (await tx.query<{epoch: string}>(`SELECT platform.physical_epoch_ms()::text AS epoch
      WHERE current_database()=$1`, [batch.expectedDatabase])).rows[0];
    if (!stamp || await reporterProfileVersion(tx) !== '081') throw Error('REPORTER_PREVIEW_BASELINE_REQUIRED');
    const app = batch.application;
    const retained = 'i.retention_until_epoch_ms > $2::bigint AND j.retention_until_epoch_ms > $2::bigint';
    const web = app ? `CASE WHEN (${retained}) AND p.reporter_sex IS NULL AND b.revoked_at IS NULL
      AND b.retention_until_epoch_ms > $2::bigint THEN jsonb_build_object('corp', b.source_corp_scope, 'app', b.source_app_scope,
      'member', b.notify_recipient_id, 'proof', b.notify_proof_ref,
      'valid', b.notify_identity_namespace='APP_OPEN_USERID' AND b.canonical_reporter_binding=p.reporter_identity_hash
        AND i.canonical_reporter_binding=b.canonical_reporter_binding AND i.source_app_scope=b.source_app_scope
        AND j.source_app_scope=b.source_app_scope AND j.entry_mode='APP_WEB_SELF_SERVICE') END` : 'NULL';
    const result = await tx.query<Row>(`SELECT t.id::text, i.id::text AS intake_id, i.source_provider AS provider,
      LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms${app?',b.retention_until_epoch_ms':''})::text AS expires,
      p.ticket_id IS NULL OR j.id IS NULL AS missing, p.reporter_sex IS NOT NULL AS existing,
      p.reporter_identity_hash AS identity,
      p.source_intake_id=i.id AND p.source_provider=i.source_provider AND p.source_channel=i.source_channel
        AND p.source_bot_id IS NOT DISTINCT FROM i.source_bot_id AND j.linked_ticket_id=t.id
        AND j.origin_channel=i.source_channel AND j.reporter_identity_hash=p.reporter_identity_hash AS linked,
      (${retained}) AS retained, j.profile_snapshot_hash AS digest,
      CASE WHEN (${retained}) AND p.reporter_sex IS NULL AND j.profile_resolution_status='RESOLVED'
        AND j.profile_snapshot->>'source'='THIRD_PARTY_STAFF_DIRECTORY' THEN j.profile_snapshot END AS snapshot,
      CASE WHEN (${retained}) AND p.reporter_sex IS NULL THEN i.reporter_wecom_userid END AS reporter,
      i.source_bot_id AS bot, ${web} AS web
      FROM pilot_ticket.ticket t
      JOIN intake.service_intake i ON i.id=t.source_intake_id
      LEFT JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id
      LEFT JOIN intake.contact_journey j ON j.origin_intake_id=i.id
      ${app ? 'LEFT JOIN intake.web_request_binding b ON b.intake_id=i.id' : ''}
      WHERE t.id=ANY($1::uuid[])`, [selected, stamp.epoch]);
    const seen = new Set<string>();
    for (const row of result.rows) {
      if (seen.has(row.id)) throw Error('REPORTER_PREVIEW_DUPLICATE');
      seen.add(row.id);
      counts[classify(row, batch, stamp.epoch, eligible)]++;
    }
    counts.noEvidence += selected.length - seen.size;
    const scopeDigest = sha256Canonical([...batch.ticketIds].sort());
    const fingerprints = [...eligible.values()].map(item=>item.fingerprint).sort();
    const planDigest = sha256Canonical([batch.batchId,scopeDigest,batch.dictionaryRevision,REPORTER_SEX_MIGRATION,fingerprints]);
    const summary = {batchId: batch.batchId, scopeDigest, planDigest,
      baseline: REPORTER_SEX_MIGRATION, dictionaryRevision: batch.dictionaryRevision,
      observedAtMs: stamp.epoch, total: batch.ticketIds.length, counts, liveAuthorized: false as const};
    return {summary, eligible};
}

/** Read-only preview, not a write grant. No row keys or original values leave the batch. */
export async function previewHistoricalReporterSex(pool: PostgresPool, request: PreviewBatch) {
  const batch = snapshotHistoryRequest(request), ids = batch.ticketIds;
  const permitted = await batch.authorizedTickets(ids);
  const selected = ids.filter(id => permitted.has(id));
  const {summary} = await transactionP2016(pool, async tx => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return inspectHistory(tx, batch, selected);
  });
  const current = await batch.authorizedTickets(ids);
  if (selected.some(id => !current.has(id))) throw Error('REPORTER_PREVIEW_AUTHORITY_CHANGED');
  return summary;
}
