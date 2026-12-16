import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { confidenceOf, evalEligibility, executionStrength, recordedAttempts } from '../src/confidence.js';

const run = (attempts = { a: 3 }, extra = {}) => ({ run_id: 'synthetic-run', side: 'head', mode: 'eval', execution_status: 'completed',
  scope: 'full', verdict: 'pass', environment_ref: { attempts_by_case: attempts, run_plan: { attempts: 99 },
    dependencies: { a: [{ name: 'synthetic-service', mode: 'live' }] } }, ...extra });
const row = (id = 'a', counts = { pass: 3, fail: 0, unknown: 0 }, extra = {}) => ({ case: id, check: 'c1', intent: 'REQ-one',
  role: 'gating', after: 'pass', after_counts: counts, ...extra });

test('light reports actual repeated or mixed attempts instead of a tier constant', () => {
  const once = executionStrength(run({ a: 1 }), [row('a', { pass: 1, fail: 0, unknown: 0 })], 'light');
  assert.equal(once.attempts, 1);
  assert.equal(once.single_sample, true);
  const many = executionStrength(run(), [row()], 'light');
  assert.equal(many.attempts, 3);
  assert.equal(many.single_sample, false);
  assert.deepEqual(many.attempts_by_case, { a: 3 });
  assert.match(many.sentence, /ran 3 times per check/);
  assert.doesNotMatch(many.sentence, /each check ran once/);
  const mixed = executionStrength(run({ a: 3, b: 1 }), [row(), row('b', { pass: 1, fail: 0, unknown: 0 })], 'light');
  assert.equal(mixed.attempts, 1);
  assert.match(mixed.sentence, /ran 1 or 3 times/);
});

test('a plan and an aggregate verdict never replace missing execution or evidence', () => {
  const missing = executionStrength(run({}), [row()], 'light');
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.attempts_by_case.a, null);
  assert.equal(missing.pass_all_chance, null);
  assert.deepEqual(recordedAttempts({ environment_ref: { run_plan: { attempts: 99 } } }, 'a'), { attempts: null, source: null, status: 'missing' });
  assert.deepEqual(recordedAttempts({ environment_ref: { attempts: 99, attempts_by_case: [] } }, 'a'),
    { attempts: null, source: 'run.environment_ref.attempts_by_case', status: 'invalid' });
  const empty = executionStrength(run(), [row('a', undefined, { after_counts: null })]);
  assert.equal(empty.attempts, null);
  assert.equal(empty.status, 'blocked');
  assert.equal(empty.pass_all_chance, null);
  assert.equal(confidenceOf(run(), []).status, 'blocked');
});

test('unknown, invalid and conflicting evidence cannot claim a passing sample', () => {
  for (const counts of [{ pass: 2, fail: 0, unknown: 1 }, { pass: 2, fail: 0, unknown: 0 },
    { pass: 4, fail: 0, unknown: 0 }, { pass: -1, fail: 0, unknown: 0 }, { pass: 3, fail: 0 }]) {
    const strength = executionStrength(run(), [row('a', counts)]);
    assert.equal(strength.status, 'blocked');
    assert.equal(strength.pass_all_chance, null);
    assert.doesNotMatch(strength.sentence, /and none failed/);
  }
  const zero = confidenceOf(run({ a: 0 }), [row('a', { pass: 0, fail: 0, unknown: 0 })]);
  assert.equal(zero.execution.cases[0].status, 'not_run');
  assert.equal(zero.status, 'blocked');
});

test('full sampling uses the minimum actual evidence and names its assumptions', () => {
  const strength = executionStrength(run({ a: 3, b: 5 }), [row(), row('b', { pass: 5, fail: 0, unknown: 0 })], 'full', { uniform: true });
  assert.equal(strength.attempts, 3);
  assert.deepEqual(strength.pass_all_chance, { fails_half: 0.125, fails_one_in_ten: 0.729 });
  assert.match(strength.sentence, /each had at least 3 attempts/);
  assert.deepEqual(strength.assumptions, ['independent attempts', 'fixed failure probability']);
  const failure = executionStrength(run(), [row('a', { pass: 2, fail: 1, unknown: 0 })]);
  assert.equal(failure.status, 'failed');
  assert.equal(failure.pass_all_chance, null);
});

test('verify, check, trial and conflicting or unsupported modes are not eval acceptance', () => {
  for (const extra of [{ mode: 'verify' }, { mode: 'check' }, { side: 'trial' }, { mode: 'trial' }, { trial: true }, { role: 'trial' },
    { mode: 'future' }, { mode: null }, { environment_ref: { mode: 'check', attempts_by_case: { a: 3 } } }]) {
    const facts = confidenceOf(run({ a: 3 }, extra), [row()]);
    assert.equal(facts.eligibility.eligible, false);
    assert.equal(facts.acceptance_eligible, false);
    assert.equal(facts.status, 'blocked');
    assert.equal(executionStrength(run({ a: 3 }, extra), [row()]).pass_all_chance, null);
  }
  assert.deepEqual(confidenceOf(run({ a: 3 }, { mode: 'check' }), [row('a', { pass: 2, fail: 1, unknown: 0 })]).business_failures, []);
  assert.deepEqual(evalEligibility({ side: 'head' }), { mode: 'eval', source: 'legacy_default', status: 'eligible', eligible: true, reasons: [] });
  assert.ok(evalEligibility(run({ a: 3 }, { environment_ref: { mode: 'check' } })).reasons.includes('mode_mismatch'));
});

test('mapping, explicit exclusions and actual execution are separate with provenance intact', () => {
  const requirements = [{ id: 'REQ-one', state: 'explicit', basis: { source: 'request', kind: 'user', ref: 'synthetic request' } },
    { id: 'REQ-suggested', state: 'proposed', basis: { source: 'draft', kind: 'agent' } }];
  const facts = confidenceOf(run({ a: 3 }), [row()], { requirements,
    cases: [{ id: 'a', status: 'confirmed', source: 'synthetic-checks', journey: [{ requirement: 'REQ-one', name: 'main' }],
      out_of_scope: [{ requirement: 'REQ-one', name: 'branch', reason: 'branch' }] },
    { id: 'b', status: 'draft', scenario: { requirement: 'REQ-suggested', name: 'suggested' } }],
    excluded: [{ requirement: 'REQ-held', reason: 'open question', source: 'user', status: 'deferred' }] });
  assert.deepEqual(facts.requirements.map(({ status, source }) => [status, source.kind]), [['explicit', 'user'], ['proposed', 'agent']]);
  assert.equal(facts.mapping.entries.length, 2);
  assert.equal(facts.exclusions.length, 2);
  assert.equal(facts.exclusions[0].status, 'deferred');
  assert.equal(facts.mapping.entries[1].status, 'draft');
  assert.deepEqual(facts.execution.cases.map(({ case: id, attempts }) => [id, attempts]), [['a', 3], ['b', null]]);
  assert.equal(facts.evidence.checks.length, 1);
  const excluded = confidenceOf(run(), [row()], { requirements,
    excluded: [{ requirement: 'REQ-suggested', state: 'proposed', reason: 'proposed' }] }).exclusions[0];
  assert.equal(excluded.status, 'proposed');
  assert.equal(excluded.source.kind, 'agent');
});

test('manual clues and human reviews are not signatures, even when labeled accepted by a caller', () => {
  const options = { manual: [{ case: 'a', then: 'looks correct', status: 'accepted', source: 'synthetic note' }],
    reviews: [{ reviewer: 'human', by: 'Synthetic Reviewer', status: 'accepted' }] };
  const pending = confidenceOf(run(), [row()], options);
  assert.equal(pending.human.observations[0].status, 'requires_judgment');
  assert.equal(pending.human.observations[0].declared_status, 'accepted');
  assert.equal(pending.human.observations[0].attempts, 3);
  assert.equal(pending.human.reviews[0].signoff, false);
  assert.equal(pending.human.signoff.status, 'pending');
  assert.equal(pending.signed, false);
  const accepted = { run_id: 'synthetic-run', accepted: { by: 'Synthetic User', ref: 'synthetic decision', at: '2026-12-15T00:00:00Z' } };
  assert.equal(confidenceOf(run(), [row()], { ...options, acceptance: accepted }).human.signoff.status, 'recorded');
  assert.equal(confidenceOf(run(), [row()], { acceptance: { ...accepted, run_id: 'another-run' } }).human.signoff.status, 'mismatched');
  assert.equal(confidenceOf(run({ a: 3 }, { code_snapshot: { digest: 'new' } }), [row()],
    { acceptance: { ...accepted, code_digest: 'old' } }).human.signoff.status, 'mismatched');
  assert.equal(confidenceOf(run(), [row()], { acceptance: { run_id: 'synthetic-run', accepted: { by: 'Synthetic User' } } }).human.signoff.status, 'invalid');
  const blocked = confidenceOf(run({ a: 3 }, { mode: 'verify' }), [row()], { acceptance: accepted });
  assert.equal(blocked.signed, true);
  assert.equal(blocked.acceptance_eligible, false);
});

test('blocked execution and unavailable baseline are not business failures', () => {
  const facts = confidenceOf(run({ a: 3 }, { verdict: 'unverified', baseline_unavailable_reason: 'no_implementation' }),
    [row('a', { pass: 0, fail: 0, unknown: 3 }, { blocked: { reason: 'synthetic service unavailable' } })]);
  assert.equal(facts.status, 'blocked');
  assert.deepEqual(facts.business_failures, []);
  assert.deepEqual(facts.baseline, { source: 'run', run_id: null, status: 'unavailable', reason: 'no_implementation' });
  const mixed = confidenceOf(run({ a: 3, b: 1 }, { verdict: 'unverified' }), [row('a', { pass: 2, fail: 1, unknown: 0 }),
    row('b', { pass: 0, fail: 0, unknown: 1 }, { blocked: { reason: 'synthetic service unavailable' } })]);
  assert.equal(mixed.status, 'blocked');
  assert.deepEqual(mixed.business_failures, [{ case: 'a', check: 'c1' }]);
  const sameCheck = confidenceOf(run(), [row('a', { pass: 1, fail: 1, unknown: 1 }, { blocked: { reason: 'one attempt blocked' } })]);
  assert.equal(sameCheck.status, 'blocked');
  assert.deepEqual(sameCheck.business_failures, [{ case: 'a', check: 'c1' }]);
});

test('partial, skipped, incomplete and changed execution cannot qualify for acceptance', () => {
  for (const extra of [{ scope: 'partial' }, { skipped: [{ id: 'b', reason: 'unaffected' }] }, { execution_status: 'interrupted' },
    { execution_status: 'not_run' }, { code_changed_during_run: true }, { packages_changed_during_run: true },
    { live_withheld: [{ case: 'a' }] }, { blocked_checks: { gating: 1 } }, { tier_changed: { reason: 'model_use' } }]) {
    const facts = confidenceOf(run({ a: 3 }, extra), [row()]);
    assert.equal(facts.status, 'blocked');
    assert.equal(facts.acceptance_eligible, false);
    assert.deepEqual(facts.business_failures, []);
  }
  assert.equal(confidenceOf(run({ a: 3 }, { role: 'screen' }), [row()]).acceptance_eligible, false);
  assert.equal(confidenceOf(run({ a: 3 }, { side: 'base' }), [row()]).acceptance_eligible, false);
});

test('legacy attempts remain labeled and inputs are not changed', () => {
  const legacy = run({ a: 3 }, { environment_ref: { attempts: 3 } });
  const comparison = [row()];
  const before = JSON.stringify([legacy, comparison]);
  const facts = confidenceOf(legacy, comparison);
  assert.equal(facts.execution.cases[0].attempts_status, 'legacy');
  assert.equal(facts.evidence.checks[0].attempts_source, 'run.environment_ref.attempts');
  assert.equal(JSON.stringify([legacy, comparison]), before);
});

// A cached score cannot stand in for a business verdict, measured results,
// execution mode or human signoff. Exercise the same projection as loop status.
const scenarios = JSON.parse(readFileSync(new URL('./fixtures/cloud-evidence-v1.json', import.meta.url)));
for (const scenario of scenarios) {
  test(`Cloud evidence: ${scenario.id}`, () => {
    const facts = confidenceOf(scenario.run, scenario.checks);
    assert.equal(facts.status, scenario.expected_status);
    assert.equal(facts.acceptance_eligible, scenario.expected_status === 'passed');
    assert.equal(facts.signed, false);
  });
}

test('otherwise passing evidence cannot replace an absent or unknown business verdict', () => {
  for (const verdict of [undefined, null, 'pending', 'unknown']) {
    const facts = confidenceOf(run({ a: 3 }, { verdict }), [row()]);
    assert.equal(facts.status, 'blocked');
    assert.equal(facts.acceptance_eligible, false);
  }
});
