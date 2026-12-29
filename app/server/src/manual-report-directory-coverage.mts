import type {ManualReporterApplicationScope, ManualReporterVerificationAuthority} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {PersonProfile} from './p2-007-staff-directory-contracts.mjs';
import type {StaffDirectoryAdapter} from './p2-007-third-party-staff-directory-adapter.mjs';
import {matchDirectoryProfile, THIRD_STAFF_SOURCE} from './p2-007-staff-directory-contracts.mjs';
import {applicationMemberId, type VerifiedApplicationMember} from './wecom-application-member.mjs';
import {reporterVerificationAuthority} from './workbench-reporter-verification.mjs';

// Offline, read-only census. Only the controlled directory and mapping authorities supply
// observations. A count is never a candidate, an admission proof or permission to send.
type Snapshot = Awaited<ReturnType<StaffDirectoryAdapter['syncOrganizationTree']>>;
export interface CoverageBinding extends ManualReporterApplicationScope {
  directoryScope: string;
  snapshotVersion: string;
  providerUserId: string;
  employeeId: string;
  proofKind: ManualReporterVerificationAuthority['proofKind'];
  mappingConfigHash: string;
  mappingProofRef: string;
  bindingState: 'VERIFIED' | 'UNVERIFIED';
  issuedAtMs: number;
  validUntilMs: number;
  // Bot observations carry the RESULT of official conversion, never the raw sender ID.
  source: 'WECOM_AIBOT' | 'APP_OPEN_USERID';
  openUserId: string;
  member: VerifiedApplicationMember | 'NOT_VISIBLE' | 'UNKNOWN';
  employment: 'ACTIVE' | 'INACTIVE' | 'UNKNOWN';
  detail?: PersonProfile;
  selfReadTarget: string | null;
  delivery: {status: 'REACHABLE'; target: string} | {status: 'UNKNOWN' | 'UNREACHABLE'};
}
interface CoverageScope extends ManualReporterApplicationScope {
  directoryScope: string;
  root: string;
  authority: ManualReporterVerificationAuthority;
  atMs: number;
  manualReportAllowed: boolean;
  directoryReadAllowed: boolean;
  allowedDepartments: ReadonlySet<string>;
  allowedPeople: ReadonlySet<string>;
  sexDictionaryConfirmed: boolean;
}

function counters() {
  return {
    people: 0, searchable: 0, uniquelyBound: 0, selfReadable: 0, reachable: 0, unknown: 0,
    reasons: {
      noBinding: 0, multipleBindings: 0, reusedEmployee: 0, reusedTarget: 0, wrongScope: 0, unverified: 0,
      staleProof: 0, conflictingProfile: 0, notVisible: 0, memberUnknown: 0,
      employmentUnknown: 0, inactive: 0, reachabilityUnknown: 0, unconfirmedDictionary: 0,
    },
  };
}
function duplicates(keys: Iterable<string>) {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return repeated;
}

export function reportDirectoryCoverage(snapshot: Snapshot, scope: CoverageScope, bindings: readonly CoverageBinding[]) {
  const authority = reporterVerificationAuthority(scope.authority);
  if (!scope.sourceCorpScope.trim() || !scope.sourceAppScope.trim() || !scope.directoryScope.trim()
    || !scope.root.trim() || !Number.isSafeInteger(scope.atMs) || scope.atMs <= 0
    || snapshot.source_scope !== scope.directoryScope || snapshot.root_ref !== scope.root
    || !snapshot.snapshot_version || scope.manualReportAllowed !== true || scope.directoryReadAllowed !== true) {
    throw new Error('DIRECTORY_COVERAGE_SCOPE_DENIED');
  }
  const bySource = {WECOM_AIBOT: counters(), APP_OPEN_USERID: counters(), UNRESOLVED: counters()};
  const eligible = new Set(snapshot.memberships
    .filter(m => scope.allowedDepartments.has(m.provider_department_id) && scope.allowedPeople.has(m.provider_user_id))
    .map(m => m.provider_user_id));
  const byPerson = new Map<string, CoverageBinding[]>();
  const targets: string[] = [];
  for (const binding of bindings) {
    if (binding.proofKind !== authority.proofKind) throw new Error('DIRECTORY_COVERAGE_PROOF_DENIED');
    const group = byPerson.get(binding.providerUserId) ?? [];
    group.push(binding);
    byPerson.set(binding.providerUserId, group);
    if (binding.sourceCorpScope === scope.sourceCorpScope && binding.sourceAppScope === scope.sourceAppScope) {
      targets.push(binding.openUserId);
    }
  }
  // Check collisions across the entire approved snapshot before reducing the output
  // to the operator's readable subset. Hidden duplicates cannot make visible IDs unique.
  const reusedEmployees = duplicates(snapshot.members.map(m => m.employee_id));
  const reusedTargets = duplicates(targets);
  for (const person of snapshot.members) {
    if (!eligible.has(person.provider_user_id)) continue;
    const matches = byPerson.get(person.provider_user_id);
    const binding = matches?.length === 1 ? matches[0] : undefined;
    const source = binding?.source;
    const counts = source === 'WECOM_AIBOT' || source === 'APP_OPEN_USERID' ? bySource[source] : bySource.UNRESOLVED;
    counts.people++;
    const reasons = counts.reasons;
    if (scope.sexDictionaryConfirmed !== true) reasons.unconfirmedDictionary++;
    const searchable = Boolean(person.nickname?.trim());
    if (!binding) {
      if (matches) reasons.multipleBindings++;
      else reasons.noBinding++;
      counts.unknown++;
      if (!matches && searchable) counts.searchable++;
      continue;
    }
    if (counts === bySource.UNRESOLVED || binding.sourceCorpScope !== scope.sourceCorpScope
      || binding.sourceAppScope !== scope.sourceAppScope || binding.directoryScope !== scope.directoryScope) {
      reasons.wrongScope++; counts.unknown++; continue;
    }
    if (binding.snapshotVersion !== snapshot.snapshot_version || binding.mappingConfigHash !== authority.mappingConfigHash
      || binding.mappingProofRef !== authority.mappingProofRef || !Number.isSafeInteger(binding.validUntilMs)
      || !Number.isSafeInteger(binding.issuedAtMs) || binding.issuedAtMs > scope.atMs
      || binding.validUntilMs <= scope.atMs || binding.validUntilMs - binding.issuedAtMs > 300_000) {
      reasons.staleProof++; counts.unknown++; continue;
    }
    if (reusedEmployees.has(person.employee_id)) { reasons.reusedEmployee++; counts.unknown++; continue; }
    if (reusedTargets.has(binding.openUserId)) { reasons.reusedTarget++; counts.unknown++; continue; }
    const member = binding.member;
    if (!applicationMemberId(binding.openUserId) || !person.employee_id.trim() || !person.provider_user_id.trim()
      || binding.employeeId !== person.employee_id || (binding.detail && !matchDirectoryProfile(binding.detail, person).matched)
      || (typeof member === 'object' && member?.openUserId !== binding.openUserId)) {
      reasons.conflictingProfile++; counts.unknown++; continue;
    }
    if (binding.employment === 'INACTIVE') { reasons.inactive++; continue; }
    if (searchable) counts.searchable++;
    if (binding.bindingState !== 'VERIFIED') { reasons.unverified++; counts.unknown++; continue; }
    if (binding.employment !== 'ACTIVE') { reasons.employmentUnknown++; counts.unknown++; continue; }
    if (member === 'NOT_VISIBLE') { reasons.notVisible++; continue; }
    if (!member || typeof member !== 'object' || !/^\d{1,16}$/u.test(member.checkedEpochMs)
      || Number(member.checkedEpochMs) > binding.issuedAtMs || binding.issuedAtMs - Number(member.checkedEpochMs) > 300_000) {
      reasons.memberUnknown++; counts.unknown++; continue;
    }
    counts.uniquelyBound++;
    if (binding.selfReadTarget === binding.openUserId) counts.selfReadable++;
    if (binding.delivery.status === 'REACHABLE' && binding.delivery.target === binding.openUserId) counts.reachable++;
    else if (binding.delivery.status !== 'UNREACHABLE') { reasons.reachabilityUnknown++; counts.unknown++; }
  }
  return {directory: THIRD_STAFF_SOURCE, proofKind: authority.proofKind, bySource};
}
