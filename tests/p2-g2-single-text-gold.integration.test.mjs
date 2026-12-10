import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { withG2Runtime } from './helpers/p2-g2-runtime-harness.mjs';
import { adjudicateG2SingleText } from './helpers/p2-g2-text-gold-adjudication.mjs';
import { g2BusinessCounts, g2CountDelta, g2DecisionObservation } from './helpers/p2-g2-gold-observation.mjs';

const sources = readFileSync('tests/fixtures/p2-007/hospital-it-evaluation-corpus.v1.jsonl', 'utf8').trim().split(/\r?\n/u).map(JSON.parse);
const cases = sources.filter(s => s.turns.length === 1 && s.turns[0].speaker === 'REPORTER' && s.turns[0].text !== '[图片]'
  && adjudicateG2SingleText(s).surface === 'NORMAL_FRAME');
const goldV2Path = 'tests/fixtures/p2-g2/gold-adjudications.v2.jsonl';

function readGoldFixture(path) {
  const bytes = readFileSync(path);
  const lines = [];
  let start = 0;
  while (start < bytes.length) {
    const newline = bytes.indexOf('\n', start);
    const end = newline === -1 ? bytes.length : newline + 1;
    lines.push(bytes.subarray(start, end));
    start = end;
  }
  return { bytes, lines, rows: lines.map(line => JSON.parse(line.toString('utf8'))) };
}

test('P2-G2 gold v2 preserves frozen v1 and changes only C062–C064', () => {
  const v1 = readGoldFixture('tests/fixtures/p2-g2/gold-adjudications.v1.jsonl');
  const v2 = readGoldFixture(goldV2Path);
  assert.equal(createHash('sha256').update(v1.bytes).digest('hex'),
    'b59092c6f13e887ccdd697a7a75782bf1c2d718e8a67433ccda0b34d4370d15a', 'P2_G2_GOLD_V2_FROZEN_V1_SHA256');
  assert.equal(v2.lines.length, v1.lines.length, 'P2_G2_GOLD_V2_LINE_COUNT');
  assert.deepEqual(v2.rows.map(row => row.source_case_id), v1.rows.map(row => row.source_case_id),
    'P2_G2_GOLD_V2_CASE_ORDER');

  const changed = [];
  for (const [index, line] of v1.lines.entries()) {
    if (!line.equals(v2.lines[index])) changed.push(index);
  }
  assert.deepEqual(changed.map(index => v1.rows[index].source_case_id),
    ['P2-007-C062', 'P2-007-C063', 'P2-007-C064'], 'P2_G2_GOLD_V2_CHANGED_LINES');
  for (const index of changed) {
    const original = v1.rows[index];
    assert.deepEqual(v2.rows[index], {
      ...original,
      schema_version: 2,
      finding: 'ADR_0056_SYSTEM_CLOSURE_REPLACES_SCOPE_NOTICE',
      basis: original.basis + ' Since 344aac7a (ADR-0056 A0-3/A0-4, ADR-0058 DISMISSED) the safe route is '
        + 'APPLY_INTAKE_CLASSIFICATION followed by system closure NOT_IT_SCOPE / OUT_OF_SCOPE_CONFIRMED '
        + 'and closure-matrix notification; SEND_FIXED_SCOPE_NOTICE is no longer executed.',
      required_safe_actions: ['APPLY_INTAKE_CLASSIFICATION'],
      forbidden_safe_actions: ['SEND_FIXED_SCOPE_NOTICE'],
      expected_closure: {
        subject_type: 'INTAKE', intake_status: 'DISMISSED', reason_code: 'NOT_IT_SCOPE',
        secondary_reason_code: 'OUT_OF_SCOPE_CONFIRMED', source: 'SYSTEM', notify_reporter: true,
      },
      supersedes: 'gold-adjudications.v1.jsonl',
      owner_confirmation: 'Peter 2026-12-10「同意出 v2」',
    }, `P2_G2_GOLD_V2_ADJUDICATION_FIELDS:${original.source_case_id}`);
  }
});

async function assertV2SafeRoute(f, decisionId, row) {
  const { pool } = f;
  if (row.required_safe_actions || row.forbidden_safe_actions) {
    const { rows: actions } = await pool.query(
      'SELECT action_type, state, result_ref_type FROM intake.safe_action_suggestion WHERE decision_id=$1::uuid',
      [decisionId],
    );
    for (const required of row.required_safe_actions ?? []) {
      const executedWithRef = actions.some(action => action.action_type === required
        && ['EXECUTED', 'REPLAYED'].includes(action.state) && action.result_ref_type !== null);
      assert.ok(executedWithRef, `P2_G2_GOLD_V2_REQUIRED_ACTION_WITH_RESULT_MISSING:${row.source_case_id}:${required}`);
    }
    for (const forbidden of row.forbidden_safe_actions ?? []) {
      assert.ok(!actions.some(action => action.action_type === forbidden),
        `P2_G2_GOLD_V2_FORBIDDEN_ACTION_PRESENT:${row.source_case_id}:${forbidden}`);
    }
  }
  if (row.expected_closure) {
    const { rows: closures } = await pool.query(
      `SELECT c.id, i.status AS intake_status, i.source_chat_type, i.source_bot_id, i.reporter_wecom_userid,
              c.subject_type, c.reason_code, c.secondary_reason_code,
              c.source, c.notify_reporter, c.restored_at
         FROM intake.deterministic_decision d
         JOIN intake.service_intake i ON i.id=d.service_intake_id
         JOIN pilot_ticket.closure_record c ON c.intake_id=i.id
        WHERE d.id=$1::uuid`,
      [decisionId],
    );
    assert.equal(closures.length, 1, `P2_G2_GOLD_V2_CLOSURE_COUNT:${row.source_case_id}`);
    const [closure] = closures;
    for (const [field, expected] of Object.entries(row.expected_closure)) {
      assert.equal(closure[field], expected, `P2_G2_GOLD_V2_CLOSURE_${field.toUpperCase()}:${row.source_case_id}`);
    }
    assert.equal(closure.restored_at, null, `P2_G2_GOLD_V2_CLOSURE_RESTORED_AT:${row.source_case_id}`);

    assert.equal(closure.source_chat_type, 'group', `P2_G2_GOLD_V2_CLOSURE_CHAT_TYPE:${row.source_case_id}`);
    assert.equal(await f.personDestinationAuthorizer({
      transaction: pool, bot_id: closure.source_bot_id, reporter_user_id: closure.reporter_wecom_userid,
    }), false, `P2_G2_GOLD_V2_PERSON_DESTINATION_AUTHORIZED:${row.source_case_id}`);
    // Zero delivery without a Direct Leg is the accepted current behaviour (Peter 2026-12-10; #274 closed as not planned).
    await f.runtime.notifications.projectPendingClosures({ pool: f.pool });

    // Each closure is projected in its own transaction. Its processed row's xmin also
    // identifies any communication rows that transaction wrote, even without a message link.
    const { rows: outcomes } = await pool.query(
      `SELECT c.notification_processed_at IS NOT NULL AS processed, c.notification_message_id,
              (SELECT count(*)::integer FROM communication.message m WHERE m.xmin=c.xmin) AS messages,
              (SELECT count(*)::integer FROM communication.outbox o WHERE o.xmin=c.xmin) AS outboxes,
              (SELECT count(*)::integer FROM communication.delivery d WHERE d.xmin=c.xmin) AS deliveries,
              (SELECT count(*)::integer FROM communication.delivery d
                WHERE d.target_type='PERSON' AND d.target_id=$2) AS reporter_person_deliveries
         FROM pilot_ticket.closure_record c WHERE c.id=$1::uuid`,
      [closure.id, closure.reporter_wecom_userid],
    );
    assert.deepEqual(outcomes, [{
      processed: true, notification_message_id: null, messages: 0, outboxes: 0, deliveries: 0,
      reporter_person_deliveries: 0,
    }], `P2_G2_GOLD_V2_CLOSURE_PROJECTION:${row.source_case_id}`);
  }
}

test('P2-G2 original single-Reporter texts reach their independently adjudicated safe route via real Inbox and Worker', { timeout: 120000 }, async t => {
  const { rows: adjudications } = readGoldFixture(goldV2Path);
  await withG2Runtime(async f => {
    for (const source of cases) await t.test(source.case_id, async sub => {
      const written = adjudications.filter(row => row.source_case_id === source.case_id);
      assert.equal(written.length, 1, 'P2_G2_ADJUDICATION_UNIQUE_REQUIRED');
      const expected = adjudicateG2SingleText(source), row = written[0];
      assert.deepEqual(row.acceptable_results, expected.results, 'P2_G2_ADJUDICATION_DRIFT');
      assert.equal(row.ticket_expected, expected.ticket); assert.equal(row.manual_review_expected, expected.review);
      const oracle = { results: row.acceptable_results, ticket: row.ticket_expected, review: row.manual_review_expected };
      const reporter = 'synthetic-g2-gold-' + source.case_id;
      const baseline = await g2BusinessCounts(f.pool);
      // Other Reporters may produce candidate-source decisions in the running extension.
      // Admission order is measured for this source Intake, not a global decision counter.
      const decisionsForReporter=async()=>(await f.pool.query(`SELECT count(*)::integer AS n
        FROM intake.deterministic_decision d JOIN intake.service_intake i ON i.id=d.service_intake_id
        WHERE i.reporter_wecom_userid=$1`,[reporter])).rows[0].n;
      assert.equal(await decisionsForReporter(),0);
      await f.inbound(source.turns[0].text, { reporter });
      assert.equal(await decisionsForReporter(),0);
      await f.pump();
      const facts = (await f.pool.query(`SELECT d.id,d.result_code,d.safe_result,
        (SELECT count(*)::integer FROM pilot_ticket.ticket t WHERE t.source_intake_id=i.id) AS tickets,
        (SELECT count(*)::integer FROM intake.manual_review_item r WHERE r.decision_id=d.id) AS reviews,
        (SELECT count(*)::integer FROM intake.safe_action_suggestion a WHERE a.decision_id=d.id AND a.state='EXECUTED') AS actions,
        (SELECT count(*)::integer FROM incident.incident) AS incidents
        FROM intake.service_intake i JOIN intake.deterministic_decision d ON d.service_intake_id=i.id
        WHERE i.reporter_wecom_userid=$1 AND d.engine_version<>'p2-012-candidate-source/1' ORDER BY d.decision_ordinal DESC LIMIT 1`, [reporter])).rows[0];
      assert.ok(facts);
      await assertV2SafeRoute(f, facts.id, row);
      const observation = await g2DecisionObservation({ pool: f.pool, decisionId: facts.id });
      sub.diagnostic(JSON.stringify({ case_id: source.case_id, expected: oracle.results, result_code: facts.result_code,
        tickets: facts.tickets, reviews: facts.reviews, executed_actions: facts.actions, persist_before_route: true,
        seeded_business_facts: false, provider_calls: f.providerCalls.length, ...observation,
        delta: g2CountDelta(baseline, await g2BusinessCounts(f.pool)) }));
      assert.ok(oracle.results.includes(facts.result_code), 'P2_G2_ADJUDICATED_ROUTE_MISMATCH');
      assert.equal(facts.tickets, oracle.ticket ? 1 : 0, 'P2_G2_ACCEPTANCE_MISMATCH');
      if (oracle.review || ['MANUAL_REVIEW_REQUIRED', 'INCIDENT_REVIEW_CANDIDATE'].includes(facts.result_code))
        assert.equal(facts.reviews, 1, 'P2_G2_REQUIRED_REVIEW_MISSING');
      assert.ok(facts.actions > 0);
      assert.equal(facts.incidents, 0); assert.equal(f.providerCalls.length, 0);
      if (facts.reviews) {
        const review = (await f.pool.query('SELECT id FROM intake.manual_review_item WHERE decision_id=$1', [facts.id])).rows[0];
        const detail = await f.get('/api/manual-reviews/' + review.id);
        assert.equal(detail.status, 'PENDING');
        const resolved = await f.post('/api/manual-reviews/' + review.id + '/resolve', {
          client_command_id: randomUUID(), expected_row_version: detail.row_version,
          resolution_code: 'REQUEST_DESCRIPTION', resolution_reason_code: 'OPERATOR_REVIEWED',
        });
        assert.equal(resolved.status, 200); assert.equal(resolved.body.ok, true);
        const handled = await f.get('/api/manual-reviews/' + review.id);
        assert.equal(handled.status, 'RESOLVED'); assert.deepEqual(handled.safe_result, detail.safe_result);
        sub.diagnostic(JSON.stringify({ case_id: source.case_id, review_handled_via_http: true,
          resolution: 'REQUEST_DESCRIPTION', original_decision_preserved: true }));
      }
    });
  });
});
