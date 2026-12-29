import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createThirdPartyStaffDirectoryAdapter} from '../app/server/src/p2-007-third-party-staff-directory-adapter.mjs';
import {convertWorkbenchBotUserId} from '../app/server/src/human-workbench-bot-member-admission.mjs';
import {createApplicationMemberVerifier} from '../app/server/src/wecom-application-member.mjs';
import {reportDirectoryCoverage, type CoverageBinding} from '../app/server/src/manual-report-directory-coverage.mjs';

async function fixture() {
  const person = (n: number) => ({
    user_id: 'directory-' + n, nickname: '合成同名', tuishiben_id: 'staff-' + (n === 5 ? 4 : n),
    wecom_id: 'not-authority-' + n, phone: '5550123',
  });
  const users = Array.from({length: 19}, (_, i) => i + 1);
  const tree = [
    {id: 'a', name: '合成一科', users: users.filter(n => n !== 3 && n !== 11).map(person)},
    {id: 'b', name: '合成二科', users: [person(1), person(3)]},
    {id: 'c', name: '不可见科室', users: [person(11)]},
  ];
  const requests: string[] = [];
  const accessTokenProvider = async () => 'isolated';
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    switch (url.pathname) {
      case '/8024/token/getToken': return Response.json({result: 'TRUE', data: {token: 'isolated'}});
      case '/8024/token/getOrganizationTree': return Response.json({result: 'TRUE', data: tree});
      case '/cgi-bin/batch/userid_to_openuserid':
        assert.deepEqual(JSON.parse(String(init?.body)), {userid_list: ['bot-third']});
        return Response.json({errcode: 0, open_userid_list: [{userid: 'bot-third', open_userid: 'Open-3'}]});
      case '/cgi-bin/user/get': {
        const userid = url.searchParams.get('userid');
        if (userid === 'Open-8') return Response.json({errcode: 60011});
        return Response.json({errcode: 0, userid, status: 1, name: '合成同名'});
      }
      default: throw Error('UNEXPECTED_PROVIDER_ACTION');
    }
  };
  const adapter = createThirdPartyStaffDirectoryAdapter({keyProvider: accessTokenProvider, fetchImpl});
  const snapshot = await adapter.syncOrganizationTree({source_scope: 'synthetic', root_ref: 'hospital'});
  adapter.close();
  const authority = {proofKind: 'SYNTHETIC', validationProfile: 'ISOLATED_TEST',
    mappingProofRef: 'isolated-proof', mappingConfigHash: 'a'.repeat(64)} as const;
  const scope = {
    sourceCorpScope: 'isolated-corp', sourceAppScope: 'isolated-app', directoryScope: snapshot.source_scope,
    root: 'hospital', atMs: Date.now(), authority, manualReportAllowed: true, directoryReadAllowed: true,
    allowedDepartments: new Set(['a', 'b']), allowedPeople: new Set(users.slice(0, 18).map(n => person(n).user_id)),
    sexDictionaryConfirmed: false,
  };
  const verify = createApplicationMemberVerifier({accessTokenProvider, fetchImpl});
  const bindings: CoverageBinding[] = [];
  for (const n of users) {
    if ([11, 12, 19].includes(n)) continue;
    const openUserId = n === 3 ? await convertWorkbenchBotUserId({sender: 'bot-third', token: 'isolated',
      accessTokenProvider, fetchImpl, signal: AbortSignal.timeout(2000)}) : 'Open-' + (n === 14 ? 13 : n);
    assert.ok(openUserId);
    const member = n === 18 ? 'UNKNOWN' : await verify(openUserId) ?? 'NOT_VISIBLE';
    const now = Date.now();
    const binding: CoverageBinding = {
      sourceCorpScope: n === 6 ? 'other-corp' : scope.sourceCorpScope,
      sourceAppScope: n === 7 ? 'other-app' : scope.sourceAppScope,
      directoryScope: snapshot.source_scope, snapshotVersion: snapshot.snapshot_version,
      providerUserId: person(n).user_id, employeeId: person(n).tuishiben_id, bindingState: n === 15 ? 'UNVERIFIED' : 'VERIFIED',
      mappingConfigHash: authority.mappingConfigHash, mappingProofRef: authority.mappingProofRef, proofKind: 'SYNTHETIC',
      issuedAtMs: now, validUntilMs: now + 300_000, source: n === 3 ? 'WECOM_AIBOT' : 'APP_OPEN_USERID',
      employment: n === 9 ? 'UNKNOWN' : n === 16 ? 'INACTIVE' : 'ACTIVE', openUserId, member,
      selfReadTarget: n === 2 ? null : openUserId,
      delivery: n === 1 ? {status: 'UNREACHABLE'} : {status: 'REACHABLE', target: openUserId},
    };
    if (n === 10) binding.detail = {provider_user_id: binding.providerUserId, employee_id: binding.employeeId,
      display_name: '矛盾资料', phone: null, sex: null, avatar_url: null};
    bindings.push(binding);
    if (n === 17) bindings.push({...binding, openUserId: 'another'});
  }
  scope.atMs = Date.now();
  return {snapshot, scope, bindings, requests};
}

test('read-only directory census counts people by verified source, never contacts or departments', async t => {
  const {snapshot, scope, bindings, requests} = await fixture();
  assert.equal(snapshot.counts.members, 19);
  assert.equal(snapshot.counts.memberships, 20);
  const report = reportDirectoryCoverage(snapshot, scope, bindings);
  const {APP_OPEN_USERID: app, WECOM_AIBOT: bot, UNRESOLVED: unresolved} = report.bySource;
  assert.deepEqual([app, bot, unresolved].map(c => [c.people, c.searchable, c.uniquelyBound, c.selfReadable, c.reachable, c.unknown]),
    [[14, 6, 2, 1, 1, 10], [1, 1, 1, 1, 1, 0], [2, 1, 0, 0, 0, 2]]);
  assert.deepEqual(app.reasons, {
    noBinding: 0, multipleBindings: 0, reusedEmployee: 2, reusedTarget: 2, wrongScope: 2, unverified: 1,
    staleProof: 0, conflictingProfile: 1, notVisible: 1, memberUnknown: 1, employmentUnknown: 1,
    inactive: 1, reachabilityUnknown: 0, unconfirmedDictionary: 14,
  });
  assert.equal(unresolved.reasons.noBinding, 1);
  assert.equal(unresolved.reasons.multipleBindings, 1);
  assert.equal(requests.filter(p => p.endsWith('/getOrganizationTree')).length, 1);
  assert.equal(requests.filter(p => p.endsWith('/user/get')).length, 15);
  assert.doesNotMatch(JSON.stringify(report), /合成|directory-|Open-|5550123|isolated-|staff-|not-authority-/u);
  t.diagnostic(JSON.stringify(report));
});

test('configuration, object authority and snapshot are independent from a valid member response', async () => {
  const {snapshot, scope, bindings} = await fixture();
  const {authority} = scope;
  for (const override of [{manualReportAllowed: false}, {directoryReadAllowed: false}, {root: 'other'}, {directoryScope: 'other'}]) {
    assert.throws(() => reportDirectoryCoverage(snapshot, {...scope, ...override}, bindings), /SCOPE_DENIED/);
  }
  assert.throws(() => reportDirectoryCoverage(snapshot, {...scope, authority: {...authority, validationProfile: 'DEPLOYMENT'}}, bindings));
  assert.throws(() => reportDirectoryCoverage(snapshot, {...scope, authority: {...authority, proofKind: 'LIVE', validationProfile: 'DEPLOYMENT'}}, bindings), /PROOF_DENIED/);
  const one = (n: number) => reportDirectoryCoverage(snapshot, {...scope, allowedPeople: new Set(['directory-' + n])}, bindings).bySource.APP_OPEN_USERID;
  assert.equal(one(4).reasons.reusedEmployee, 1);
  assert.equal(one(13).reasons.reusedTarget, 1);
  assert.equal(one(11).people, 0);
  assert.equal(one(1).reachable, 0);
  assert.equal(one(1).selfReadable, 1);
  assert.equal(one(2).reachable, 1);
  assert.equal(one(2).selfReadable, 0);
});

test('stale, changed or mismatched evidence never creates an equivalence or redirects delivery', async () => {
  const {snapshot, scope, bindings} = await fixture();
  const b = bindings[0];
  assert.ok(b && typeof b.member === 'object');
  const audit = (patch: Partial<CoverageBinding>) => reportDirectoryCoverage(snapshot,
    {...scope, allowedPeople: new Set([b.providerUserId]), sexDictionaryConfirmed: true}, [{...b, ...patch}]).bySource.APP_OPEN_USERID;
  for (const change of [{snapshotVersion: 'old'}, {mappingConfigHash: 'b'.repeat(64)}, {mappingProofRef: 'other'},
    {validUntilMs: scope.atMs}, {issuedAtMs: scope.atMs + 1}, {directoryScope: 'other'}, {employeeId: 'different'},
    {member: {...b.member, openUserId: b.openUserId.toLowerCase()}}, {member: {...b.member, checkedEpochMs: '0'}}]) {
    assert.equal(audit(change).uniquelyBound, 0);
  }
  const changed = audit({selfReadTarget: 'other', delivery: {status: 'REACHABLE', target: 'other'}});
  assert.equal(changed.uniquelyBound, 1);
  assert.equal(changed.selfReadable + changed.reachable + changed.reasons.unconfirmedDictionary, 0);
  assert.equal(changed.reasons.reachabilityUnknown, 1);
  assert.equal(audit({delivery: {status: 'UNKNOWN'}}).unknown, 1);
});
