import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ignoredArtifacts, readJSON } from '../src/project.js';
import { exportSpec } from '../src/spec.js';
import { confirmationFile, confirmationId, evalSnapshot, readConfirmation, reviewFile } from '../src/eval.js';
import { checkEval, startRun } from '../src/run.js';
import { acceptLoop, loopStatus } from '../src/loop.js';
import { confirmEval, reviewEval } from '../src/confirm.js';
import {
  AFTER, AGENT, BEFORE, CHANGE, LIVE_DEPENDENCY, SPECS, assertGapShape, assertNoRoutes, assertSuggestion, cli, commit, confirmChecks, connect, dropCheck, editChecks, git, readRecord,
  readyProject, reviewFixtures, startLoop, toLegacy, writeExpectations, writeFixtureScripts, writeSpec,
} from './helpers/edd.js';
import { assertStopBudget, changeCode, fullRun, inLoop, reviewRun } from './helpers/loop.js';

const FAILURE = 'submit-failure-s1';
const SUCCESS = 'submit-success-s1';
const LINE_FAILURE = '本次提交发送的成功通知数量为零';
const LINE_ONE = '本次提交发送的成功通知数量为一';
const LINE_NONE = '本次提交发送的失败通知数量为零';
const EXPECT = { [`${FAILURE}/c1`]: 'fail', [`${SUCCESS}/c1`]: 'pass', [`${SUCCESS}/c2`]: 'pass' };
// What eval review's estimate leaves out, as run_plan.not_counted names it.
const NOT_COUNTED = [
  'the reviewer\'s passes in eval review and in the final review, which run in your coding agent',
  'provider charges; fixtures make no model calls and a baseline may not report cost',
];
// Where a cost in a run plan comes from, as run_plan.cost_basis says it.
const COST_BASIS = 'Approve cases and attempts, not a guessed dollar amount. One attempt can make multiple model calls. No USD estimate: missing cost_usd is unknown, not zero. Optional --max-cost is a Loop stop after runs on adapter-reported cost only. It can overshoot and excludes a separate baseline and the coding agent. Use the provider for a hard spending cap.';

const codes = (gaps) => (gaps ?? []).map((entry) => entry.code);
const refusedWith = (code) => (error) => {
  assert.equal(error.code, 'CONFIRM_INPUT_BLOCKED', error.message);
  assert.ok(codes(error.gaps).includes(code), `expected ${code} in ${JSON.stringify(error.gaps)}`);
  return true;
};

// Writes review.json from the review_template of eval review, with change
// applied to the answers, and returns its path.
function writeReview(repo, change = () => {}) {
  const answers = structuredClone(reviewEval(repo, CHANGE).review_template);
  answers.review = { origin: 'review', note: 'A fresh reviewer read the scenario, then the verifier.' };
  for (const line of answers.lines) {
    line.verdict ??= 'faithful';
    line.note ??= 'Says what the line says.';
  }
  for (const item of answers.packages ?? []) Object.assign(item, { loosens: false, note: 'The diff only adds a build step.' });
  change(answers);
  const file = reviewFile(repo, CHANGE);
  writeFileSync(file, `${JSON.stringify(answers, null, 2)}\n`);
  return file;
}

const confirm = (repo, options = {}) => confirmEval(repo, CHANGE, { verdicts: reviewFile(repo, CHANGE), by: 'Dana', ref: 'thread 1', ...options });

// Changes what a package executes, then proves it again unless check is false.
function changePackage(project, id, { check = true } = {}) {
  const file = path.join(project.root, 'evals', id, 'environment/Dockerfile');
  writeFileSync(file, `${readFileSync(file, 'utf8')}RUN true\n`);
  if (check) assert.equal(checkEval(project.repo, CHANGE).passed, true);
}

// Sets values in the project kit's harness.json.
function setKit(repo, values) {
  const file = path.join(repo, '.genesis/edd/harness/harness.json');
  writeFileSync(file, `${JSON.stringify({ ...readJSON(file), ...values }, null, 2)}\n`);
}

test('eval review lists every THEN line with its checks, counterexamples and proof, the reviewer\'s questions and brief, a template, what the user must see and a run plan', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  const review = reviewEval(repo, CHANGE);
  assert.equal(review.confirmation, null);
  assert.equal(review.current, false);
  assert.deepEqual(review.lines.map((line) => [line.package, line.then, line.status]), [[FAILURE, LINE_FAILURE, 'gating'], [SUCCESS, LINE_ONE, 'gating'], [SUCCESS, LINE_NONE, 'gating']]);
  assert.deepEqual(review.lines[2], {
    requirement: 'REQ-submit-success', scenario: '提交成功', package: SUCCESS, then: LINE_NONE, status: 'gating',
    checks: [{ id: 'c2', expect: LINE_NONE, role: 'gating' }], diagnostic: [],
    fixtures: { author: ['pass', 'fail', 'unknown'], review: ['review-c1', 'review-c2'], 'self-review': [] },
    counterexamples: [{ fixture: 'review-c2', origin: 'review' }],
    baseline: [{ check: 'c2', expected: null, result: null }],
    // The counterexample eval check proved shows that the line's checks can fail.
    proof: { sources: ['counterexample'], baseline: null, counterexamples: ['review-c2'] },
    review: null,
  });
  assert.deepEqual(review.must_decide, []);
  assert.equal(review.questions.length, 3);
  assert.ok(review.questions.every((question) => question.package && question.then && question.ask.includes('faithful')));
  assert.equal(review.review_template.schema_version, '1.0');
  assert.equal(review.review_template.spec, review.spec);
  assert.deepEqual(review.review_template.review, { origin: null, note: null });
  assert.deepEqual(review.review_template.lines.map((line) => [line.package, line.then, line.verdict, line.note]),
    [[FAILURE, LINE_FAILURE, null, null], [SUCCESS, LINE_ONE, null, null], [SUCCESS, LINE_NONE, null, null]]);
  // Each answer names its package by what a run executes of it.
  assert.deepEqual(review.review_template.lines.map((line) => line.run_digest), [FAILURE, SUCCESS, SUCCESS].map((id) => evalSnapshot(repo, CHANGE).run_digest[id]));
  assert.equal(review.review_template.packages, undefined);
  // Sealed packages, no live dependency and no model: the light tier, each package once.
  assert.deepEqual(review.run_plan, { tier: { eligible: true, proposed: 'light', reasons: [], signals: [] }, live: [], undeclared: [], agent: AGENT, model: null,
    attempts_needed: false,
    // Each fixture of the fake Harbor takes a second, well under a tenth of a minute.
    estimate: [{ attempts: 1, baseline_minutes: 0, screen_minutes: 0, final_minutes: 0, cost_usd: null }],
    basis: 'eval_check', estimate_missing: [], not_counted: NOT_COUNTED,
    budget: { iterations: 5, minutes: null, run_minutes: 30 }, confirmed: null });
  // What the user must see before confirming is data; its digest is shown.
  assert.deepEqual(Object.keys(review.must_show), ['lines', 'must_decide', 'run_plan', 'adapters', 'rebound', 'dependencies', 'code_checks', 'judge_checks',
    'then_groups', 'recorded_choices', 'ledger']);
  assert.match(review.shown, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(review.must_show.lines.map((line) => [line.package, line.then, line.verdict, line.proof.sources]),
    [[FAILURE, LINE_FAILURE, null, ['counterexample']], [SUCCESS, LINE_ONE, null, ['counterexample']], [SUCCESS, LINE_NONE, null, ['counterexample']]]);
  // Each line the user is shown comes with what it is true of: the GIVEN and WHEN of its scenario.
  assert.deepEqual(review.must_show.lines.map((line) => [line.scenario, line.given, line.when]),
    [['提交失败', [], ['报告提交返回失败']], ['提交成功', [], ['报告提交返回成功']], ['提交成功', [], ['报告提交返回成功']]]);
  assert.deepEqual(review.confirm.needs, ['--by', '--ref', '--verdicts']);
  assert.deepEqual([review.confirm.owner, review.confirm.reason, review.confirm.refused_in_tier], ['user', 'optional', ['--agent', '--model']]);
  // The reviewer gets the scenario, the bindings, what replays the scenario
  // (each package's input, the environment and the adapter) and the author's
  // pass fixtures, not the verifier.
  const brief = review.reviewer_brief;
  assert.match(brief.evidence_review, /compliant variant/);
  assert.match(brief.evidence_review, /contradict it in the prose, then reverse the mismatch/);
  const at = (id, file) => `.genesis/edd/${CHANGE}/evals/${id}/${file}`;
  assert.ok(brief.give.includes(`openspec/changes/${CHANGE}/specs`));
  for (const file of ['tests/checks.json', 'tests/fixtures/pass.sh', 'instruction.md', 'task.toml']) assert.ok(brief.give.includes(at(FAILURE, file)), `${file}: ${JSON.stringify(brief.give)}`);
  assert.ok(brief.give.some((file) => file.startsWith(at(SUCCESS, 'environment/'))), JSON.stringify(brief.give));
  for (const file of ['PROJECT.md', 'harness.json']) assert.ok(brief.give.includes(`.genesis/edd/harness/${file}`), `${file}: ${JSON.stringify(brief.give)}`);
  // Nothing given says how a check judges, and nothing is in both lists.
  assert.ok(!brief.give.some((file) => file.endsWith('test.sh') || file.includes('/shared/') || file.includes('fail.sh') || file.includes('/verifier/')), JSON.stringify(brief.give));
  assert.deepEqual(brief.give.filter((file) => brief.withhold.includes(file)), []);
  for (const file of ['tests/test.sh', 'tests/fixtures/fail.sh', 'tests/fixtures/unknown.sh', 'Task.md']) assert.ok(brief.withhold.includes(at(SUCCESS, file)), `${file}: ${JSON.stringify(brief.withhold)}`);
  assert.ok(brief.withhold.includes('.genesis/edd/harness/verifier/'));
  // What eval check recorded holds the verifier's results, the probe's included.
  assert.ok(brief.withhold.includes(`.genesis/edd/${CHANGE}/checks/`), JSON.stringify(brief.withhold));
  // A reviewer's counterexample holds nothing of the verifier, and the shipped helper nothing of these checks.
  assert.ok(![...brief.give, ...brief.withhold].some((file) => file.includes('review-c') || file.endsWith('genesis.sh')), JSON.stringify(brief.withhold));
  // Every line has a counterexample already, so none is asked for.
  assert.deepEqual(brief.lines, []);
  assert.match(brief.first, /^No line needs a new counterexample/);
  assert.match(brief.then, /^Then read the verifier/);
  assert.equal(review.spec_diff, null);
  assertNoRoutes(review);
  assert.equal(review.suggestion, null);
  // The CLI only reads, and exits 0.
  const shown = cli(['eval', 'review', CHANGE, '--repo', repo]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.json.lines.length, 3);
  assert.equal(existsSync(confirmationFile(repo, CHANGE)), false);
});

test('eval confirm records the reviewer\'s verdicts and the run plan in confirmed.json, under an id that recomputes', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  writeExpectations(repo, EXPECT);
  writeReview(repo);
  const before = evalSnapshot(repo, CHANGE);
  // What the user was shown, with these answers, just before they confirmed.
  const shown = reviewEval(repo, CHANGE);
  const result = confirm(repo);
  assert.equal(result.file, confirmationFile(repo, CHANGE));
  const stored = readJSON(result.file);
  assert.deepEqual(stored, result.confirmation);
  assert.equal(stored.schema_version, '1.1');
  assert.equal(stored.change, CHANGE);
  assert.equal(stored.id, confirmationId(stored));
  assert.deepEqual(Object.keys(stored).slice(0, 3), ['schema_version', 'change', 'id']);
  assert.equal(stored.spec.id, CHANGE);
  assert.deepEqual(Object.fromEntries(Object.entries(stored.packages).map(([id, item]) => [id, item.task_digest])), before.task_digest);
  assert.deepEqual(Object.fromEntries(Object.entries(stored.packages).map(([id, item]) => [id, item.run_digest])), before.run_digest);
  assert.deepEqual(Object.fromEntries(Object.entries(stored.packages).map(([id, item]) => [id, item.check_digest])), before.check_digest);
  assert.deepEqual(stored.packages[FAILURE].files, before.packages[FAILURE]);
  assert.equal(stored.packages[FAILURE].ready, true);
  assert.deepEqual(stored.kit.files, before.kit);
  assert.deepEqual(stored.lines.map((line) => [line.package, line.then, line.status, line.checks, line.verdict]),
    [[FAILURE, LINE_FAILURE, 'gating', ['c1'], 'faithful'], [SUCCESS, LINE_ONE, 'gating', ['c1'], 'faithful'], [SUCCESS, LINE_NONE, 'gating', ['c2'], 'faithful']]);
  assert.deepEqual(stored.lines[0].counterexamples, [{ fixture: 'review-c1', origin: 'review' }]);
  // What proved, as the user saw it, that each line's checks can fail.
  assert.deepEqual(stored.lines.map((line) => line.proof), [['review-c1'], ['review-c1'], ['review-c2']].map((names) => ({ sources: ['counterexample'], baseline: null, counterexamples: names })));
  assert.deepEqual(stored.review, { origin: 'review', note: 'A fresh reviewer read the scenario, then the verifier.' });
  assert.deepEqual(stored.baseline_expectations.map((entry) => [entry.case, entry.check, entry.expected]), [[FAILURE, 'c1', 'fail'], [SUCCESS, 'c1', 'pass'], [SUCCESS, 'c2', 'pass']]);
  assert.deepEqual(stored.run_plan, { attempts: null, pass_rule: 'all', agent: AGENT, model: null, tier: 'light', tier_by: 'proposal',
    budget: { iterations: 5, minutes: null, run_minutes: 30 }, max_cost: null, stop_on_stuck: false });
  assert.deepEqual(stored.tier_basis, { eligible: true, reasons: [], signals: [] });
  // The user's decisions on this confirmation: none was pending, no flag gave more.
  assert.deepEqual([stored.must_decide, stored.start_loop, stored.stop_on_stuck, stored.judge_gating, stored.accepted_verdicts], [[], false, false, [], []]);
  assert.equal(stored.shown, shown.shown);
  assert.deepEqual(stored.shown_source, { verdicts: `.genesis/edd/${CHANGE}/review.json`, review_file: true });
  assert.deepEqual(Object.keys(stored.confirmed), ['by', 'ref', 'at', 'kind']);
  assert.deepEqual([stored.confirmed.by, stored.confirmed.ref, stored.confirmed.kind], ['Dana', 'thread 1', 'initial']);
  assert.equal(stored.earlier, undefined);
  // Outside a loop: no baseline holds these checks yet, and a new loop needs one and the user's consent.
  assert.deepEqual(result.baseline, { recorded: null, kept: false, on: 'working_directory', at_start: false });
  assert.deepEqual(result.new_loop_needs, { baseline: true, user_consent: true });
  assertSuggestion(result, ['run', 'start', CHANGE, '--baseline']);
  assertNoRoutes(result);
  const read = readConfirmation(repo, CHANGE);
  assert.equal(read.gap, null);
  assert.deepEqual(read.entries.map((entry) => entry.id), [stored.id]);
  // eval review now names it as current.
  const review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.confirmation, { id: stored.id, at: stored.confirmed.at, by: 'Dana', kind: 'initial' });
  assert.equal(review.current, true);
  assert.deepEqual(review.lines[0].baseline, [{ check: 'c1', expected: 'fail', result: null }]);
});

test('eval confirm refuses lines a reviewer did not judge faithful, disputed manual lines, stale answers and a missing --by or --ref', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  const file = confirmationFile(repo, CHANGE);
  assert.throws(() => confirmEval(repo, CHANGE, { verdicts: writeReview(repo), by: 'Dana' }), (error) => !error.code && /--by and --ref/.test(error.message));
  assert.throws(() => confirmEval(repo, CHANGE, { verdicts: writeReview(repo), ref: 'thread 1' }), /--by and --ref/);

  writeReview(repo, (answers) => { Object.assign(answers.lines[1], { verdict: 'weaker', note: 'It counts any notice.' }); });
  assert.throws(() => confirm(repo), (error) => {
    refusedWith('line_not_faithful')(error);
    assertGapShape(error.gaps[0], { code: 'line_not_faithful', owner: 'agent', layer: 'package', cases: [SUCCESS] });
    assert.ok(error.gaps[0].message.startsWith(`The reviewer judged these lines not faithful: ${SUCCESS} "${LINE_ONE}": weaker (It counts any notice.). `), error.gaps[0].message);
    assertNoRoutes(error.gaps);
    return true;
  });
  assert.equal(existsSync(file), false);

  // A changed run digest is another version of the package.
  writeReview(repo, (answers) => { answers.lines[0].run_digest = 'sha256:other'; });
  assert.throws(() => confirm(repo), (error) => refusedWith('review_stale')(error) && error.gaps[0].message.includes('was answered for another version of the package'));
  writeReview(repo, (answers) => { answers.lines.pop(); });
  assert.throws(() => confirm(repo), (error) => refusedWith('review_stale')(error) && error.gaps[0].message.includes(`"${LINE_NONE}" (${SUCCESS}) has no answer`));
  writeReview(repo, (answers) => { answers.lines[0].verdict = null; });
  assert.throws(() => confirm(repo), refusedWith('review_unreadable'));
  writeFileSync(reviewFile(repo, CHANGE), '{ not json');
  assert.throws(() => confirm(repo), refusedWith('review_unreadable'));
  assert.equal(existsSync(file), false);

  // A line the user judges must be one no program can judge.
  editChecks(repo, SUCCESS, (declared) => {
    dropCheck(declared, 'c2');
    declared.fixtures = declared.fixtures.filter((fixture) => fixture.name !== 'review-c2');
    declared.scenario.manual = [{ then: LINE_NONE, reason: 'synthetic: judged by a person' }];
  });
  // The light tier asks each gating line for a proof that its checks can fail
  // for the package as it is, so the changed package is proved again first.
  assert.equal(checkEval(repo, CHANGE).passed, true);
  writeReview(repo);
  assert.throws(() => confirm(repo), (error) => refusedWith('manual_disputed')(error)
    && error.gaps[0].message.startsWith(`The reviewer thinks a program can judge these scenario.manual lines: ${SUCCESS} "${LINE_NONE}": faithful.`));
  writeReview(repo, (answers) => { answers.lines.find((line) => line.then === LINE_NONE).verdict = 'not_observable'; });
  const result = confirm(repo);
  assert.deepEqual(result.confirmation.lines.at(-1), { package: SUCCESS, requirement: 'REQ-submit-success', scenario: '提交成功', then: LINE_NONE, status: 'manual',
    checks: [], expect: [], counterexamples: [], verdict: 'not_observable', note: 'Says what the line says.', reason: 'synthetic: judged by a person' });
});

test('a second confirmation of the same export is a revision, with the reason when one is given, and the earlier ones are kept under earlier', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  writeReview(repo);
  const first = confirm(repo).confirmation;
  assert.equal(reviewEval(repo, CHANGE).confirm.revision, true);
  writeReview(repo);
  // The reason of a revision is optional.
  const second = confirm(repo).confirmation;
  assert.deepEqual([second.confirmed.kind, second.confirmed.reason], ['revision', undefined]);
  assert.deepEqual(readJSON(confirmationFile(repo, CHANGE)).earlier, [first]);
  const third = confirm(repo, { reason: 'Nothing changed; confirmed again for the record.', by: 'Lee' });
  assert.equal(third.confirmation.confirmed.kind, 'revision');
  assert.deepEqual([third.confirmation.confirmed.by, third.confirmation.confirmed.reason], ['Lee', 'Nothing changed; confirmed again for the record.']);
  const stored = readJSON(confirmationFile(repo, CHANGE));
  assert.deepEqual(stored.earlier, [first, second]);
  assert.deepEqual(readConfirmation(repo, CHANGE).entries.map((entry) => entry.id), [third.confirmation.id, second.id, first.id]);
  // A revision outside a loop still needs a baseline of these checks for a new loop.
  assert.deepEqual(third.new_loop_needs, { baseline: true, user_consent: true });
  assertSuggestion(third, ['run', 'start', CHANGE, '--baseline']);
});

test('confirmed.json edited by hand is confirmation_invalid: loop start refuses it, and eval confirm records the confirmation again', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  const file = confirmationFile(repo, CHANGE);
  const stored = readJSON(file);
  writeFileSync(file, `${JSON.stringify({ ...stored, run_plan: { ...stored.run_plan, budget: { iterations: 50, minutes: 600 } } }, null, 2)}\n`);
  const read = readConfirmation(repo, CHANGE);
  assert.equal(read.gap.code, 'confirmation_invalid');
  assertGapShape(read.gap, { code: 'confirmation_invalid', layer: 'confirmation',
    message: `.genesis/edd/${CHANGE}/confirmed.json was edited by hand: the id of the entry of ${stored.confirmed.at} no longer matches its content.` });
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.throws(() => startLoop(repo, CHANGE), (error) => {
    assert.equal(error.code, 'LOOP_INPUT_BLOCKED');
    assert.deepEqual(codes(error.gaps), ['confirmation_invalid']);
    return true;
  });
  writeFileSync(file, '{ not json');
  assert.equal(readConfirmation(repo, CHANGE).gap.code, 'confirmation_unreadable');
  assert.throws(() => startLoop(repo, CHANGE), (error) => codes(error.gaps).includes('confirmation_unreadable'));
  writeReview(repo);
  assert.throws(() => confirm(repo), refusedWith('confirmation_unreadable'));
  // An invalid file is replaced by a new confirmation, which keeps no history.
  writeFileSync(file, `${JSON.stringify({ ...stored, run_plan: { ...stored.run_plan, budget: { iterations: 50, minutes: 600 } } }, null, 2)}\n`);
  const again = confirm(repo);
  assert.equal(again.confirmation.confirmed.kind, 'initial');
  assert.ok(again.warnings.some((warning) => warning.includes('was edited by hand, so its earlier confirmations are not kept')), JSON.stringify(again.warnings));
  assert.equal(readConfirmation(repo, CHANGE).gap, null);
  assert.equal(startLoop(repo, CHANGE).loop.checks_confirmation.id, again.confirmation.id);
});

test('the user fixes the number of attempts when a package is live, and inside a loop a confirmation of another plan ends it, while a new budget does not', (t) => {
  const project = readyProject(t, { live: [FAILURE], confirm: false });
  const { repo } = project;
  const review = reviewEval(repo, CHANGE);
  assert.deepEqual([review.run_plan.tier.proposed, review.run_plan.live, review.run_plan.attempts_needed], ['full', [FAILURE], true]);
  assert.deepEqual(review.run_plan.tier.reasons.map((entry) => [entry.condition, entry.package]), [['live', FAILURE]]);
  writeReview(repo);
  assert.throws(() => confirm(repo), (error) => {
    refusedWith('attempts_undecided')(error);
    assertGapShape(error.gaps.find((entry) => entry.code === 'attempts_undecided'), { owner: 'user' });
    return true;
  });
  // The light tier is refused: a live package can vary from one attempt to the next.
  assert.throws(() => confirm(repo, { attempts: 3, tier: 'light' }), refusedWith('tier_light_unfit'));
  const confirmed = confirm(repo, { attempts: 3, minutes: 90 });
  assert.deepEqual(confirmed.confirmation.run_plan, { attempts: 3, pass_rule: 'all', agent: AGENT, model: null, tier: 'full', tier_by: 'proposal',
    budget: { iterations: 5, minutes: null, run_minutes: 90 }, max_cost: null, stop_on_stuck: false });
  // The baseline runs the confirmed plan.
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual(base.run_plan, { attempts: 3, pass_rule: 'all', agent: AGENT, model: null, source: 'confirmation', confirmation: confirmed.confirmation.id, tier: 'full' });
  const { loop } = startLoop(repo, CHANGE);
  writeReview(repo);
  // A new budget leaves the loop as it is, with its own budget.
  const budget = confirm(repo, { minutes: 120, reason: 'More time.' });
  assert.deepEqual(budget.confirmation.run_plan.budget, { iterations: 5, minutes: null, run_minutes: 120 });
  assert.deepEqual(budget.loop, { started_at: loop.started_at, phase: 'live', ended: false });
  assertSuggestion(budget, ['loop', 'status', CHANGE]);
  let status = loopStatus(repo, CHANGE);
  assert.equal(status.ended, null);
  assert.deepEqual(status.loop.budget, loop.budget);
  // Another number of attempts ends it.
  const five = confirm(repo, { attempts: 5, reason: 'The user chose 5 attempts.' });
  assert.equal(five.confirmation.run_plan.attempts, 5);
  assert.deepEqual(five.loop, { started_at: loop.started_at, phase: 'ended', ended: true, reason: 'confirmation_changed' });
  assert.deepEqual(five.new_loop_needs, { baseline: true, user_consent: true });
  assertSuggestion(five, ['run', 'start', CHANGE, '--baseline']);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.ended.reason, status.ended.plan], ['ended', 'confirmation_changed', ['attempts']]);
  // A new loop, once the user agrees, starts on a baseline of that plan on the start code.
  assert.throws(() => startLoop(repo, CHANGE), (error) => codes(error.gaps).includes('baseline_plan_differs'));
  const again = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([again.run_plan.attempts, again.run_plan.source], [5, 'confirmation']);
  assert.equal(startLoop(repo, CHANGE).loop.baseline, again.run_id);
});

test('eval review estimates the baseline, a screen run and the final run for 1, 3 and 5 attempts from eval check, and names what it does not count', (t) => {
  const project = readyProject(t, { live: [FAILURE], check: false });
  const { repo } = project;
  // Before eval check there is nothing to go by.
  let review = reviewEval(repo, CHANGE);
  assert.equal(review.run_plan.basis, null);
  // With nothing estimated there is no estimate to qualify; where a cost comes from is said all the same.
  assert.deepEqual([review.run_plan.live_unmeasured, review.run_plan.cost_basis], [undefined, COST_BASIS]);
  assert.deepEqual(review.run_plan.estimate[1], { attempts: 3, baseline_minutes: null, screen_minutes: null, final_minutes: null, cost_usd: null });
  assert.deepEqual(review.run_plan.estimate_missing, [FAILURE, SUCCESS]);
  // What 1, 3 and 5 attempts rule out comes with the estimate.
  assert.deepEqual(review.run_plan.proposal, { attempts: 5, tight: 3 });
  assert.deepEqual(review.run_plan.strength, [{ attempts: 1, fails_half: 0.5, fails_one_in_ten: 0.9 }, { attempts: 3, fails_half: 0.125, fails_one_in_ten: 0.729 },
    { attempts: 5, fails_half: 0.03125, fails_one_in_ten: 0.5905 }]);
  // A live package and no cost cap: the user is told the cap is theirs.
  assert.ok(review.warnings.some((warning) => warning.startsWith(`${FAILURE} declares a live dependency, and no cost cap is set.`)), JSON.stringify(review.warnings));
  // A fixture of the live package takes 30 seconds, one of the other 6, and
  // so does the empty-run probe of each (app/probe.json gives the probe's seconds).
  for (const [id, seconds] of [[FAILURE, 30], [SUCCESS, 6]]) {
    editChecks(repo, id, (declared) => { for (const fixture of declared.fixtures) fixture.$seconds = seconds; });
  }
  writeFileSync(path.join(repo, 'app/probe.json'), `${JSON.stringify({ [FAILURE]: { $seconds: 30 }, [SUCCESS]: { $seconds: 6 } }, null, 2)}\n`);
  assert.equal(checkEval(repo, CHANGE).passed, true);
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.run_plan.estimate, [
    { attempts: 1, baseline_minutes: 0.6, screen_minutes: 0.6, final_minutes: 0.6, cost_usd: null },
    { attempts: 3, baseline_minutes: 1.6, screen_minutes: 0.6, final_minutes: 1.6, cost_usd: null },
    { attempts: 5, baseline_minutes: 2.6, screen_minutes: 0.6, final_minutes: 2.6, cost_usd: null },
  ]);
  assert.equal(review.run_plan.basis, 'eval_check');
  assert.deepEqual(review.run_plan.estimate_missing, []);
  assert.deepEqual(review.run_plan.not_counted, NOT_COUNTED);
  // must_show carries the same estimate, and what it does not count, for the user.
  assert.deepEqual([review.must_show.run_plan[0].estimate, review.must_show.run_plan[0].not_counted, review.must_show.run_plan[0].cost_cap],
    [review.run_plan.estimate, NOT_COUNTED, null]);
  // The live package's minutes come from proofs, which never call its
  // dependency: the estimate says that it leaves that time out, and that a
  // cost is only what an adapter reports.
  assert.deepEqual(review.run_plan.live_unmeasured, { packages: [FAILURE], basis: 'eval_check',
    message: `The minutes of ${FAILURE} come from \`eval check\` alone, whose fixtures and probe never call the live dependency it declares. The estimate leaves out the time of every call to it, which is known only after a run that makes them, such as the baseline: a run takes these minutes and what the dependency takes on top.` });
  assert.equal(review.run_plan.cost_basis, COST_BASIS);
  assert.deepEqual([review.must_show.run_plan[0].live_unmeasured, review.must_show.run_plan[0].cost_basis], [review.run_plan.live_unmeasured, COST_BASIS]);

  // A package changed since its eval check is left out of every row, and named.
  const verifier = path.join(project.root, 'evals', FAILURE, 'tests/test.sh');
  writeFileSync(verifier, `${readFileSync(verifier, 'utf8')}# Reworded.\n`);
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.run_plan.live, [FAILURE]);
  assert.deepEqual(review.run_plan.estimate.map((row) => [row.attempts, row.baseline_minutes, row.screen_minutes, row.final_minutes]), [[1, 0.1, 0.1, 0.1], [3, 0.1, 0.1, 0.1], [5, 0.1, 0.1, 0.1]]);
  assert.deepEqual([review.run_plan.basis, review.run_plan.estimate_missing], ['eval_check', [FAILURE]]);

  // Once a baseline called the dependency, the estimate rests on its attempts and leaves nothing out.
  const measured = readyProject(t, { live: [FAILURE] });
  assert.deepEqual(reviewEval(measured.repo, CHANGE).run_plan.live_unmeasured.packages, [FAILURE]);
  startRun(measured.repo, CHANGE, { baseline: true, expect: writeExpectations(measured.repo, EXPECT) });
  review = reviewEval(measured.repo, CHANGE);
  assert.deepEqual([review.run_plan.basis, review.run_plan.live_unmeasured, review.run_plan.live_withheld, review.run_plan.cost_basis], ['baseline_attempts', undefined, undefined, COST_BASIS]);

  // In a new project no package runs before the loop connects it, so the CLI has no estimate.
  const fresh = readyProject(t, { mode: 'new', unconnected: [FAILURE, SUCCESS], live: [FAILURE], confirm: false, results: {} });
  review = reviewEval(fresh.repo, CHANGE);
  assert.deepEqual([review.run_plan.basis, review.run_plan.estimate_missing], [null, [FAILURE, SUCCESS]]);
  assert.ok(review.warnings.includes('The CLI has no estimate of a run yet: in a new project nothing gives minutes until the packages are connected and `eval check` has run them.'), JSON.stringify(review.warnings));
});

test('a run in which a package with a live dependency went without a host variable it declares says so, and the plan that rests on such a baseline repeats it', (t) => {
  // The failed submission calls a live dependency and asks the host for its
  // key, with an empty default; the machine has the key.
  const project = readyProject(t, { live: [FAILURE], check: false, confirm: false });
  const { repo } = project;
  const file = path.join(project.root, 'evals', FAILURE, 'task.toml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n[environment.env]\nMODEL_API_KEY = "\${MODEL_API_KEY:-}"\n`);
  commit(repo, 'Ask the host for the key of the dependency');
  process.env.MODEL_API_KEY = 'synthetic-key';
  t.after(() => { delete process.env.MODEL_API_KEY; });
  // Proofs need no key, and the plan says its minutes leave the dependency out.
  assert.equal(checkEval(repo, CHANGE).passed, true);
  assert.deepEqual(reviewEval(repo, CHANGE).run_plan.live_unmeasured.packages, [FAILURE]);
  confirmChecks(project, { attempts: 1 });
  const expect = writeExpectations(repo, EXPECT);
  // A baseline given no allowance would leave the key out: it is refused before anything starts.
  assert.throws(() => startRun(repo, CHANGE, { baseline: true, expect }), (error) => error.code === 'RUN_INPUT_BLOCKED'
    && error.gaps.map((gap) => gap.code).join() === 'live_env_withheld'
    && JSON.stringify(error.gaps[0].variables) === JSON.stringify([{ name: 'MODEL_API_KEY', cases: [FAILURE] }]) && error.gaps[0].owner === 'user');
  // Naming the key with --without-env runs with the default in its place, and says which package went without what.
  assert.throws(() => startRun(repo, CHANGE, { baseline: true, expect, withoutEnv: 'MODEL_API_KEY', allowEnv: 'MODEL_API_KEY' }), /both name MODEL_API_KEY/);
  const keyless = startRun(repo, CHANGE, { baseline: true, expect, withoutEnv: 'MODEL_API_KEY' });
  const left = [{ case: FAILURE, names: ['MODEL_API_KEY'] }];
  assert.deepEqual([keyless.execution_status, keyless.is_baseline, keyless.host_env.withheld, keyless.host_env.without, keyless.live_withheld], ['completed', true, ['MODEL_API_KEY'], ['MODEL_API_KEY'], left]);
  assert.deepEqual(keyless.warnings.filter((warning) => warning.includes('MODEL_API_KEY')), [`Packages with a live dependency ran without credentials the user chose to run without (--without-env): ${FAILURE} (MODEL_API_KEY). If a dependency needs one of them, this run did not reach that dependency, and the results and minutes of its package are those of a program without it. Such a run is never a pass and cannot be accepted (live_withheld).`]);
  assert.deepEqual(readJSON(path.join(keyless.directory, 'run.json')).live_withheld, left);
  assert.deepEqual(readJSON(path.join(keyless.directory, 'run.json')).host_env.without, ['MODEL_API_KEY']);
  // The estimate now rests on that baseline, and the plan the user is shown says what it left out.
  let review = reviewEval(repo, CHANGE);
  const said = { packages: [FAILURE], variables: { [FAILURE]: ['MODEL_API_KEY'] }, baseline: keyless.run_id,
    message: `The baseline ${keyless.run_id} ran ${FAILURE} without MODEL_API_KEY: host variables the package declares, which the user did not allow for that run, so each took its default. If the live dependency needs one of them, the baseline did not reach it, and its minutes and results, which this estimate and a loop rest on, are those of a program without the dependency. A baseline given the user's allowance (\`--allow-env\`) measures it.` };
  assert.deepEqual([review.run_plan.basis, review.run_plan.live_unmeasured, review.run_plan.live_withheld, review.must_show.run_plan[0].live_withheld], ['baseline_attempts', undefined, said, said]);
  // A baseline given the allowance says nothing of the kind, and neither does the plan after it.
  const keyed = startRun(repo, CHANGE, { baseline: true, expect, allowEnv: 'MODEL_API_KEY' });
  assert.deepEqual([keyed.is_baseline, keyed.live_withheld, keyed.warnings.filter((warning) => warning.includes('MODEL_API_KEY'))], [true, undefined, []]);
  review = reviewEval(repo, CHANGE);
  assert.deepEqual([review.run_plan.basis, review.run_plan.live_withheld], ['baseline_attempts', undefined]);
});

test('must_decide ranks what the user decides: a reworded expect, a manual line, a self-review, a changed package, a changed Spec and a failure with an old package', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  const first = readJSON(confirmationFile(repo, CHANGE));
  // What the reviewer brief says of verdicts kept from the last confirmation, and of the diff of a changed package.
  const KEPT = (count) => `${count} line${count === 1 ? ' keeps its' : 's keep their'} verdict from the last confirmation in the template (must_show.lines[].carried), since what ${count === 1 ? 'its package checks' : 'their packages check'} did not change: checks.json without fixtures, the rest of tests/ and the kit's verifier/.`;
  const DIFF = (count) => ` For ${count === 1 ? 'it' : 'them'}, the question left is whether the diff of a changed package loosens a THEN line.`;
  // Right after the confirmation review.json still answers every line: no
  // line is carried, and the brief does not say that any is.
  let review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.lines.map((line) => line.review?.carried ?? null), [false, false, false]);
  assert.ok(!review.reviewer_brief.then.includes('from the last confirmation') && !review.reviewer_brief.then.includes('the diff of a changed package'), review.reviewer_brief.then);
  // Without review.json every line carries its confirmed verdict; no package
  // changed, so nothing is said of a diff.
  const answered = readFileSync(reviewFile(repo, CHANGE));
  rmSync(reviewFile(repo, CHANGE));
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.lines.map((line) => line.review?.carried ?? null), [true, true, true]);
  assert.ok(review.reviewer_brief.then.includes(` ${KEPT(3)}`) && !review.reviewer_brief.then.includes('the diff of a changed package'), review.reviewer_brief.then);
  writeFileSync(reviewFile(repo, CHANGE), answered);
  // A changed package. What it checks is as it was (the Dockerfile is no
  // part of it), so every line keeps its verdict, and the reviewer answers
  // only whether the diff loosens a line.
  changePackage(project, FAILURE);
  review = reviewEval(repo, CHANGE);
  assert.equal(review.current, false);
  assert.deepEqual(review.must_decide.map((entry) => [entry.code, entry.package, entry.files]), [['changed_since_confirmation', FAILURE, [`${FAILURE}/environment/Dockerfile`]]]);
  assert.deepEqual(review.review_template.lines.map((line) => [line.package, line.verdict]), [[FAILURE, 'faithful'], [SUCCESS, 'faithful'], [SUCCESS, 'faithful']]);
  assert.deepEqual(review.review_template.packages.map((item) => [item.package, item.loosens]), [[FAILURE, null]]);
  // review.json still answers the unchanged packages; the changed one carries the confirmed verdict.
  assert.deepEqual(review.lines.map((line) => line.review?.carried ?? null), [true, false, false]);
  // The brief counts the lines this result shows as carried, and no others.
  assert.ok(review.reviewer_brief.then.includes(` ${KEPT(1)}${DIFF(1)}`), review.reviewer_brief.then);
  const answersBefore = readFileSync(reviewFile(repo, CHANGE));
  rmSync(reviewFile(repo, CHANGE));
  assert.deepEqual(reviewEval(repo, CHANGE).lines.map((line) => line.review), [FAILURE, SUCCESS, SUCCESS].map(() => ({ verdict: 'faithful', note: 'Synthetic verdict.', carried: true, origin: 'review' })));
  assert.ok(reviewEval(repo, CHANGE).reviewer_brief.then.includes(` ${KEPT(3)}${DIFF(3)}`));
  writeFileSync(reviewFile(repo, CHANGE), answersBefore);
  assert.deepEqual(review.questions.map((question) => [question.package, question.then ?? null]), [[FAILURE, null]]);
  // A revision needs the answer about the diff.
  writeReview(repo, (answers) => { delete answers.packages; });
  assert.throws(() => confirm(repo, { reason: 'The Dockerfile gained a build step.' }), (error) => refusedWith('review_stale')(error)
    && error.gaps[0].message.includes(`${FAILURE} changed since the checks were confirmed, and no answer says whether its diff loosens a THEN line`));
  writeReview(repo, (answers) => { Object.assign(answers.packages[0], { loosens: true, note: 'It drops a stand-in.' }); });
  assert.throws(() => confirm(repo, { reason: 'The Dockerfile gained a build step.' }), refusedWith('package_loosens'));
  confirmChecks(project, { reason: 'The Dockerfile gained a build step.' });

  // A reworded expect, a manual line and a self-review counterexample.
  editChecks(repo, SUCCESS, (declared) => {
    declared.checks[0].expect = '本次提交只发出一条成功通知';
    dropCheck(declared, 'c2');
    declared.fixtures = declared.fixtures.filter((fixture) => fixture.name !== 'review-c2');
    declared.fixtures.find((fixture) => fixture.name === 'review-c1').origin = 'self-review';
    declared.scenario.manual = [{ then: LINE_NONE, reason: 'synthetic: judged by a person' }];
  });
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.must_decide.map((entry) => [entry.code, entry.package]), [['manual_line', SUCCESS], ['expect_differs', undefined], ['self_review_only', SUCCESS],
    ['changed_since_confirmation', SUCCESS]]);
  assert.deepEqual(review.must_decide[1].lines, [{ package: SUCCESS, then: LINE_ONE, check: 'c1', expect: '本次提交只发出一条成功通知' }]);
  assert.ok(review.must_decide[1].message.includes(`${SUCCESS}/c1 expects "本次提交只发出一条成功通知" for "${LINE_ONE}"`), review.must_decide[1].message);
  assert.deepEqual(review.lines.find((line) => line.then === LINE_ONE).counterexamples, [{ fixture: 'review-c1', origin: 'self-review' }]);

  // A new export: the lines added and removed since the last confirmation.
  writeSpec(repo, SPECS.two.replace('revision: 1', 'revision: 2').replace(`- **AND** ${LINE_NONE}`, '- **AND** 本次提交没有发出失败通知'));
  const exported = exportSpec(repo, CHANGE);
  for (const id of [FAILURE, SUCCESS]) {
    editChecks(repo, id, (declared) => {
      declared.spec_ref.sha256 = exported.id;
      if (id === SUCCESS) declared.scenario.manual = [{ then: '本次提交没有发出失败通知', reason: 'synthetic: judged by a person' }];
    });
  }
  review = reviewEval(repo, CHANGE);
  assert.equal(review.confirmation, null);
  assert.deepEqual(review.spec_diff, { from: first.spec.sha256, added: [{ requirement: 'REQ-submit-success', scenario: '提交成功', then: '本次提交没有发出失败通知' }],
    removed: [{ requirement: 'REQ-submit-success', scenario: '提交成功', then: LINE_NONE }] });
  assert.ok(review.must_decide.some((entry) => entry.code === 'spec_changed_since_confirmation'), JSON.stringify(review.must_decide));
  assert.equal(review.must_decide.at(-1).code, 'spec_changed_since_confirmation');
  // No verdict carries over to another export.
  assert.ok(review.review_template.lines.every((line) => line.verdict === null));
});

test('must_decide names a check that failed with an earlier version of its package and passed with this one on the same code', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo, runs } = project;
  // The code before the change fails submit-failure-s1 c1 with the package as it was.
  const old = startRun(repo, CHANGE, { baseline: true });
  changePackage(project, FAILURE);
  const again = startRun(repo, CHANGE, { baseline: true });
  // On the same code, the changed package passes: what a loosened check would show.
  const file = path.join(runs, again.run_id, FAILURE, 'attempts.json');
  const attempts = readJSON(file);
  attempts.attempts[0].results.c1 = 'pass';
  writeFileSync(file, `${JSON.stringify(attempts, null, 2)}\n`);
  const review = reviewEval(repo, CHANGE);
  // The synthetic project writes its application after `spec new`, so its
  // base records also show code_changed_before_baseline (tested on its own).
  const decided = review.must_decide.filter((entry) => entry.code !== 'code_changed_before_baseline');
  assert.deepEqual(decided.map((entry) => [entry.code, entry.package, entry.check, entry.failed, entry.passed]), [['failed_with_old_package', FAILURE, 'c1', [old.run_id], [again.run_id]]]);
  assert.equal(decided[0].message, `${FAILURE}/c1 failed with an earlier version of its package (${old.run_id}) and passed with the package as it is now on the same code (${again.run_id}). The user decides whether the change to the package fixed the check or hid a failure.`);
  assert.deepEqual(readJSON(path.join(runs, again.run_id, 'run.json')).checks_confirmation, null);
});

test('eval confirm on the command line exits 1 with its gaps, and a .gitignore rule that keeps confirmed.json out of Git is named', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  writeReview(repo, (answers) => { answers.lines[0].verdict = 'vacuous'; });
  const refused = cli(['eval', 'confirm', CHANGE, '--repo', repo, '--verdicts', reviewFile(repo, CHANGE), '--by', 'Dana', '--ref', 'thread 1']);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.code, 'CONFIRM_INPUT_BLOCKED');
  assert.deepEqual(codes(refused.json.gaps), ['line_not_faithful']);
  // The template keeps an answer review.json holds, so the reviewer changes it.
  writeReview(repo, (answers) => { answers.lines[0].verdict = 'faithful'; });
  const done = cli(['eval', 'confirm', CHANGE, '--repo', repo, '--verdicts', reviewFile(repo, CHANGE), '--by', 'Dana', '--ref', 'thread 1', '--max-iterations', '3', '--max-minutes', '20']);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.json.next_run.by, 'user');
  assert.deepEqual(done.json.next_run.options.map(({ env }) => env), ['docker', 'instabox']);
  assert.equal(refused.json.next_run, undefined);
  // --max-minutes counts run minutes: the Docker time of the runs.
  assert.deepEqual(done.json.summary.run_plan.budget, { iterations: 3, minutes: null, run_minutes: 20 });
  assertNoRoutes(refused.json.gaps, 'gaps');
  writeFileSync(path.join(repo, '.gitignore'), 'confirmed.json\nreview.json\n');
  const { paths, warning } = ignoredArtifacts(repo, CHANGE);
  assert.deepEqual(paths, [`.genesis/edd/${CHANGE}/review.json`, `.genesis/edd/${CHANGE}/confirmed.json`]);
  assert.ok(warning.includes('Without them a clone has no reviewer verdicts or checks confirmation.'), warning);
});

test('a revision takes the model of a harness.json changed since the confirmation, eval review says so, and the model needs the user\'s number', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  assert.equal(project.confirmation.confirmation.run_plan.model, null);
  setKit(repo, { model: 'synthetic/model-m' });
  commit(repo, 'The kit names a model');
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const review = reviewEval(repo, CHANGE);
  assert.deepEqual([review.run_plan.model, review.run_plan.attempts_needed, review.run_plan.undeclared], ['synthetic/model-m', true, [FAILURE, SUCCESS]]);
  const item = review.must_decide.find((entry) => entry.code === 'plan_changed_since_confirmation');
  assert.deepEqual(item.changed, [{ key: 'model', confirmed: null, kit: 'synthetic/model-m' }]);
  assert.equal(item.message, 'harness.json changed since the user confirmed the checks: it names model synthetic/model-m where they confirmed model none. Without --model, `eval confirm` records what run_plan shows. The user decides which one runs.');
  // A model takes the change out of the light tier.
  assert.deepEqual([review.run_plan.tier.proposed, review.run_plan.tier.reasons.map((entry) => entry.condition)], ['full', ['model']]);
  // With a model, the packages that declare no live dependency need the user's number.
  assert.throws(() => confirmChecks(project, { reason: 'The kit names a model.' }), refusedWith('attempts_undecided'));
  const revision = confirmChecks(project, { reason: 'The kit names a model.', attempts: 1 });
  assert.equal(revision.confirmation.run_plan.model, 'synthetic/model-m');
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([base.run_plan.model, base.run_plan.source, base.run_plan.confirmation], ['synthetic/model-m', 'confirmation', revision.confirmation.id]);
  assert.equal(startLoop(repo, CHANGE).loop.baseline, base.run_id);
});

test('a revision keeps a confirmed model while harness.json is as it was, and takes the one a changed harness.json names', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  // The user confirmed a model harness.json does not name.
  confirmChecks(project, { model: 'synthetic/model-a', attempts: 1 });
  changePackage(project, SUCCESS);
  assert.deepEqual(reviewEval(repo, CHANGE).must_decide.filter((entry) => entry.code === 'plan_changed_since_confirmation'), []);
  assert.equal(reviewEval(repo, CHANGE).run_plan.model, 'synthetic/model-a');
  assert.equal(confirmChecks(project, { reason: 'A build step.' }).confirmation.run_plan.model, 'synthetic/model-a');
  setKit(repo, { model: 'synthetic/model-b' });
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const review = reviewEval(repo, CHANGE);
  assert.equal(review.run_plan.model, 'synthetic/model-b');
  assert.deepEqual(review.must_decide.find((entry) => entry.code === 'plan_changed_since_confirmation').changed, [{ key: 'model', confirmed: 'synthetic/model-a', kit: 'synthetic/model-b' }]);
  const changed = confirmChecks(project, { reason: 'The kit names model b.' });
  assert.equal(changed.confirmation.run_plan.model, 'synthetic/model-b');
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.run_plan.model, 'synthetic/model-b');
  startLoop(repo, CHANGE);
  // Every run of the loop runs the model harness.json names, so none is refused.
  const head = startRun(repo, CHANGE);
  assert.equal(readRecord(head).run.environment_ref.model, 'synthetic/model-b');
});

test('a model written into harness.json ends a running loop, and the revision and the baseline after it take that model', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  startLoop(repo, CHANGE);
  setKit(repo, { model: 'synthetic/model-m' });
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.ended.reason], ['ended', 'packages_changed']);
  assert.ok(status.ended.files.includes('kit/harness.json'), JSON.stringify(status.ended));
  const review = reviewEval(repo, CHANGE);
  assert.equal(review.run_plan.model, 'synthetic/model-m');
  assert.ok(review.must_decide.some((entry) => entry.code === 'plan_changed_since_confirmation'), JSON.stringify(review.must_decide));
  const revision = confirmChecks(project, { reason: 'The kit names a model.', attempts: 1 });
  assert.equal(revision.confirmation.run_plan.model, 'synthetic/model-m');
  const again = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([again.run_plan.model, again.run_plan.source], ['synthetic/model-m', 'confirmation']);
  assert.equal(readRecord(again).run.environment_ref.model, 'synthetic/model-m');
  assert.equal(startLoop(repo, CHANGE).loop.baseline, again.run_id);
});

test('inside a loop, a package that declares a live dependency ends the loop, and its confirmation needs the user\'s number', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  startLoop(repo, CHANGE);
  editChecks(repo, FAILURE, (declared) => { declared.dependencies = [LIVE_DEPENDENCY]; });
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.ended.reason, status.ended.packages], ['ended', 'packages_changed', [FAILURE]]);
  const reason = `${FAILURE} calls the model.`;
  // Without the number, the confirmation is refused.
  assert.throws(() => confirmChecks(project, { reason }), (error) => {
    refusedWith('attempts_undecided')(error);
    const entry = error.gaps.find((gap) => gap.code === 'attempts_undecided');
    assert.deepEqual([entry.owner, entry.kind], ['user', 'business']);
    assert.doesNotMatch(entry.message, /--restart|in this loop/);
    return true;
  });
  const confirmed = confirmChecks(project, { reason, attempts: 3 });
  assert.deepEqual([confirmed.confirmation.run_plan.attempts, confirmed.confirmation.run_plan.tier], [3, 'full']);
  // Its confirmation covers other packages than the loop's, which ends it too;
  // a new loop needs a baseline of this plan and the user's consent.
  assert.deepEqual([confirmed.loop.ended, confirmed.loop.reason], [true, 'confirmation_changed']);
  assert.deepEqual(confirmed.new_loop_needs, { baseline: true, user_consent: true });
  const again = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(again.run_plan.attempts, 3);
  assert.equal(startLoop(repo, CHANGE).loop.baseline, again.run_id);
});

test('the documented review order: counterexamples written without the verifier and proved with eval check, then answers into the template of the same eval review, which a counterexample leaves current', (t) => {
  const project = readyProject(t, { confirm: false, check: false });
  const { repo } = project;
  for (const id of Object.keys(project.packages)) editChecks(repo, id, (declared) => { declared.fixtures = declared.fixtures.filter((fixture) => fixture.origin !== 'review'); });
  // In the light tier the probe proves a package ready without a counterexample.
  const probed = checkEval(repo, CHANGE);
  assert.deepEqual([probed.passed, probed.proved], [true, [FAILURE, SUCCESS]]);
  assert.ok(probed.cases.every((item) => item.probe?.ok === true), JSON.stringify(probed.cases.map((item) => item.probe)));
  const first = reviewEval(repo, CHANGE);
  // No baseline and no counterexample: no line has a proof that its checks can fail yet.
  assert.deepEqual(first.reviewer_brief.lines, [{ package: FAILURE, then: LINE_FAILURE }, { package: SUCCESS, then: LINE_ONE }, { package: SUCCESS, then: LINE_NONE }]);
  assert.ok(first.reviewer_brief.first.startsWith('Without reading what reviewer_brief.withhold lists, which says how the checks judge, write a counterexample for each line in reviewer_brief.lines'), first.reviewer_brief.first);
  // The kit's notes are given, and the brief says whose text they are.
  assert.ok(first.reviewer_brief.give.includes('.genesis/edd/harness/PROJECT.md') && first.reviewer_brief.first.includes('The kit\'s PROJECT.md in reviewer_brief.give is the author\'s own text, given for how the program is started and what it writes where.'), first.reviewer_brief.first);
  // Without the file, nothing in the brief speaks of it as if it were there.
  const notes = path.join(repo, '.genesis/edd/harness/PROJECT.md');
  const notesText = readFileSync(notes, 'utf8');
  rmSync(notes);
  assert.equal(reviewEval(repo, CHANGE).reviewer_brief.first.includes('PROJECT.md'), false);
  writeFileSync(notes, notesText);
  // The questions and the template come after the counterexamples: both parts of the brief say so.
  assert.ok(first.reviewer_brief.first.includes('The questions and the review_template of this review are not given to the reviewer before `eval check` has proved the counterexamples'), first.reviewer_brief.first);
  assert.ok(first.reviewer_brief.then.startsWith('Then read the verifier and answer each question into review.json, from the review_template of this review (`eval review --template FILE` writes it to FILE, outside the project), which the reviewer gets with the questions once the counterexamples are proved:'), first.reviewer_brief.then);
  // No package changed since a confirmation, so no diff is asked about; no review is recorded yet.
  assert.ok(!first.reviewer_brief.then.includes('changed package') && !first.reviewer_brief.first.includes('A review of this change is recorded'), JSON.stringify(first.reviewer_brief));
  // A review.json that holds no verdict, such as the template saved as it came, is no review.
  writeFileSync(reviewFile(repo, CHANGE), `${JSON.stringify(first.review_template, null, 2)}\n`);
  assert.ok(!reviewEval(repo, CHANGE).reviewer_brief.first.includes('A review of this change is recorded'));
  rmSync(reviewFile(repo, CHANGE));
  assert.deepEqual(first.lines.map((line) => line.proof.sources), [[], [], []]);
  for (const id of Object.keys(project.packages)) {
    const written = editChecks(repo, id, (declared) => { declared.fixtures.push(...reviewFixtures(declared)); });
    writeFixtureScripts(repo, id, written.fixtures.map((fixture) => fixture.name));
  }
  // eval check runs only the new fixtures, and keeps the probe.
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true);
  assert.deepEqual(checked.cases.map((item) => [item.case, item.ran_fixtures]), [[FAILURE, ['review-c1']], [SUCCESS, ['review-c1', 'review-c2']]]);
  assert.deepEqual(reviewEval(repo, CHANGE).lines.map((line) => line.proof.sources), [['counterexample'], ['counterexample'], ['counterexample']]);
  // Answers written into the first template still answer for the packages:
  // a fixture leaves what a run executes as it was.
  const answers = structuredClone(first.review_template);
  answers.review = { origin: 'review', note: 'A fresh reviewer.' };
  for (const line of answers.lines) Object.assign(line, { verdict: 'faithful', note: 'Says what the line says.' });
  writeFileSync(reviewFile(repo, CHANGE), `${JSON.stringify(answers, null, 2)}\n`);
  // A fix to the verifier does change the package, and the answers go stale.
  const verifier = path.join(project.root, 'evals', FAILURE, 'tests/test.sh');
  const kept = readFileSync(verifier, 'utf8');
  writeFileSync(verifier, `${kept}# Reworded.\n`);
  assert.throws(() => confirm(repo), (error) => {
    refusedWith('review_stale')(error);
    assert.ok(error.gaps.find((gap) => gap.code === 'review_stale').message.includes(`"${LINE_FAILURE}" (${FAILURE}) was answered for another version of the package`));
    return true;
  });
  writeFileSync(verifier, kept);
  assert.equal(confirm(repo).confirmation.confirmed.kind, 'initial');
});

test('in the light tier eval confirm refuses a line whose counterexample is not proved for the package as it is, and in the full tier it names the package changed since its last eval check', (t) => {
  const light = readyProject(t);
  changePackage(light, FAILURE, { check: false });
  assert.throws(() => confirmChecks(light, { reason: 'A build step.' }), (error) => {
    refusedWith('line_unproven')(error);
    const entry = assertGapShape(error.gaps.find((gap) => gap.code === 'line_unproven'), { owner: 'agent', layer: 'package', cases: [FAILURE] });
    assert.ok(entry.message.includes(`${FAILURE} "${LINE_FAILURE}" (no baseline is recorded for this Spec export; review-c1 is not proved by the last \`eval check\` of ${FAILURE} as it is)`), entry.message);
    return true;
  });
  // Proved again, the same revision is taken.
  assert.equal(checkEval(light.repo, CHANGE).passed, true);
  assert.equal(confirmChecks(light, { reason: 'A build step.' }).confirmation.confirmed.kind, 'revision');

  const full = readyProject(t, { tier: 'full' });
  changePackage(full, FAILURE, { check: false });
  const revision = confirmChecks(full, { reason: 'A build step.' });
  assert.equal(revision.confirmation.run_plan.tier, 'full');
  assert.ok(revision.warnings.includes(`${FAILURE} changed since its last \`eval check\`: a run skips a package whose verifier is not proved for it as it is.`), JSON.stringify(revision.warnings));
  assert.ok(!revision.warnings.some((warning) => warning.includes('not ready yet')), JSON.stringify(revision.warnings));
  assert.deepEqual(revision.unchecked, [FAILURE]);
});

test('eval review and eval confirm refuse a package in checks.json 1.0', (t) => {
  const project = readyProject(t);
  const { repo } = project;
  editChecks(repo, SUCCESS, toLegacy);
  const review = reviewEval(repo, CHANGE);
  const unbound = review.gaps.filter((gap) => gap.code === 'then_unbound');
  assert.deepEqual(unbound.map((gap) => gap.cases), [[SUCCESS]]);
  assertGapShape(unbound[0], { owner: 'agent', layer: 'package' });
  assert.throws(() => confirmChecks(project, { reason: 'Back to 1.0.' }), refusedWith('then_unbound'));
});

test('in a new project with no package to run yet, eval review has the reviewer judge the checks now and write the counterexamples once the packages are connected', (t) => {
  const project = readyProject(t, { mode: 'new', unconnected: [FAILURE, SUCCESS], confirm: false, results: {} });
  const review = reviewEval(project.repo, CHANGE);
  assert.ok(review.reviewer_brief.first.startsWith('No package can run yet: in a new project the packages are connected to an entry of the program first.'), review.reviewer_brief.first);
  assert.ok(!review.reviewer_brief.then.includes('the verifier'), review.reviewer_brief.then);
  assert.deepEqual(review.reviewer_brief.lines, []);
  assertNoRoutes(review);
});

test('in a new project, once a loop connects a package that still has no counterexample, eval review gives the brief of an existing project', (t) => {
  const project = readyProject(t, { mode: 'new', unconnected: [FAILURE, SUCCESS], confirm: false, results: {} });
  const { repo, root } = project;
  for (const id of [FAILURE, SUCCESS]) {
    editChecks(repo, id, (declared) => { declared.fixtures = declared.fixtures.filter((fixture) => fixture.origin !== 'review'); });
  }
  // The light tier cannot prove a line before its package is connected: a new
  // project runs its first loop in the full tier.
  assert.throws(() => confirmChecks(project), (error) => refusedWith('line_unproven')(error)
    && error.gaps.find((gap) => gap.code === 'line_unproven').message.includes('this is a new project, whose baseline runs on code with no behavior yet'));
  confirmChecks(project, { tier: 'full' });
  startRun(repo, CHANGE, { baseline: true, unavailable: 'no_implementation' });
  startLoop(repo, CHANGE);
  for (const id of [FAILURE, SUCCESS]) connect(repo, id);
  // Connecting the packages ends the loop.
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.ended.reason], ['ended', 'packages_changed']);
  const review = reviewEval(repo, CHANGE);
  assert.equal(review.run_plan.tier.proposed, 'full');
  assert.ok(review.reviewer_brief.first.startsWith('Without reading what reviewer_brief.withhold lists, which says how the checks judge, write a counterexample for each line in reviewer_brief.lines, every line a program checks that has none yet'), review.reviewer_brief.first);
  // The reviewer of the first confirmation has read the verifier.
  assert.ok(review.reviewer_brief.first.endsWith('A review of this change is recorded already, and whoever gave it has read the verifier: a counterexample of theirs for these lines is a self-review.'), review.reviewer_brief.first);
  assert.ok(review.reviewer_brief.then.startsWith('Then read the verifier'), review.reviewer_brief.then);
  assert.equal(review.reviewer_brief.lines.length, 3);
  // Following that brief, the answers confirm the revision.
  for (const id of [FAILURE, SUCCESS]) {
    const extra = reviewFixtures(readJSON(path.join(root, 'evals', id, 'tests/checks.json')));
    editChecks(repo, id, (declared) => { declared.fixtures.push(...extra); });
    writeFixtureScripts(repo, id, extra.map((fixture) => fixture.name));
  }
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const revision = confirmChecks(project, { reason: 'The reviewer wrote the counterexamples once the packages were connected.' });
  assert.deepEqual([revision.confirmation.confirmed.kind, revision.confirmation.run_plan.tier], ['revision', 'full']);
});

// What a reviewer is given and when, the answers a template keeps, the budget
// of a loop after earlier ones, and a review read in a clone.

test('the reviewer\'s brief gives what replays a scenario and keeps back whatever says how the checks judge: a step\'s tests, code tests, judges, Task.md, what eval check and the runs recorded, and earlier answers and confirmations', (t) => {
  // Confirmed in the light tier, with a baseline that proves the line the change fixes.
  const project = readyProject(t, { proof: 'baseline' });
  const { repo, root } = project;
  const at = (id, file) => `.genesis/edd/${CHANGE}/evals/${id}/${file}`;
  const record = (file) => `.genesis/edd/${CHANGE}/${file}`;
  // The evaluated program left a log in an attempt of the baseline, beside what the verifier wrote there.
  const job = path.join(project.runs, project.base.run_id, FAILURE, 'logs/harbor');
  const [trial] = readdirSync(job, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  mkdirSync(path.join(job, trial, 'agent'), { recursive: true });
  writeFileSync(path.join(job, trial, 'agent/program.log'), 'submit -> rejected\n');
  let brief = reviewEval(repo, CHANGE).reviewer_brief;
  // Of the run records only what the program wrote is given: the verifier's results and evidence stay withheld.
  const logs = `${record(`runs/${project.base.run_id}/${FAILURE}/logs/harbor/${trial}`)}/agent/`;
  assert.deepEqual(brief.give.filter((file) => file.includes('/runs/')), [logs]);
  // An earlier review's answers and the confirmation describe the verifier in their notes.
  for (const file of ['checks/', 'runs/', 'review.json', 'confirmed.json']) assert.ok(brief.withhold.includes(record(file)), `${file}: ${JSON.stringify(brief.withhold)}`);
  assert.deepEqual(brief.lines, []);

  // A multi-step package, a code test, a judge and design notes: each says how a check judges.
  const add = (file, text = '#!/bin/sh\nexit 0\n') => {
    mkdirSync(path.dirname(path.join(root, 'evals', FAILURE, file)), { recursive: true });
    writeFileSync(path.join(root, 'evals', FAILURE, file), text);
  };
  for (const file of ['steps/ask/tests/test.sh', 'steps/ask/tests/helper.py', 'tests/code/no_notice.sh', 'tests/judges/tone.py', 'tests/shared/observe.py', 'tests/shared/read.py', 'tests/fixtures/multi/ask.sh']) add(file);
  add('steps/ask/instruction.md', 'Submit the report.\n');
  add('Task.md', '# Task\n\nc1 reads the notices the stand-in recorded.\n');
  // The adapter is a module at the kit's root.
  writeFileSync(path.join(repo, '.genesis/edd/harness', `${AGENT.split(':')[0]}.py`), '# Synthetic adapter.\n');
  brief = reviewEval(repo, CHANGE).reviewer_brief;
  // The changed package lost the proof its baseline gave, so its line needs a counterexample.
  assert.deepEqual(brief.lines, [{ package: FAILURE, then: LINE_FAILURE }]);
  assert.ok(brief.first.includes('Of the run records, reviewer_brief.give lists what the evaluated program wrote at the baseline; the rest holds what the verifier wrote.'), brief.first);
  for (const file of ['instruction.md', 'steps/ask/instruction.md', 'task.toml', 'tests/checks.json']) assert.ok(brief.give.includes(at(FAILURE, file)), `${file}: ${JSON.stringify(brief.give)}`);
  assert.ok(brief.give.includes(`.genesis/edd/harness/${AGENT.split(':')[0]}.py`), JSON.stringify(brief.give));
  // A folder is named once; a fixture checks.json does not list as the author's pass fixture is withheld.
  for (const file of ['steps/ask/tests/', 'tests/code/', 'tests/judges/', 'tests/shared/', 'tests/test.sh', 'tests/fixtures/multi/', 'Task.md']) {
    assert.equal(brief.withhold.filter((entry) => entry === at(FAILURE, file)).length, 1, `${file}: ${JSON.stringify(brief.withhold)}`);
  }
  assert.deepEqual(brief.give.filter((file) => brief.withhold.includes(file) || /\/(?:steps\/[^/]+\/)?tests\/(?!checks\.json$|fixtures\/pass\.sh$)/.test(file)), []);
});

test('before the first confirmation the template keeps the answers a second reader gave in review.json and only what is unanswered is asked; an author\'s own answers stay questions, and so does a package edited since', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  const file = writeReview(repo, (given) => { Object.assign(given.lines[1], { verdict: 'weaker', note: 'It counts any notice.' }); });
  let review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.questions, []);
  assert.deepEqual(review.review_template.lines.map((line) => [line.then, line.verdict, line.note]),
    [[LINE_FAILURE, 'faithful', 'Says what the line says.'], [LINE_ONE, 'weaker', 'It counts any notice.'], [LINE_NONE, 'faithful', 'Says what the line says.']]);
  // Who reviewed is stated anew with every review.
  assert.deepEqual(review.review_template.review, { origin: null, note: null });
  // A line without an answer is the one question left.
  const answers = readJSON(file);
  writeFileSync(file, `${JSON.stringify({ ...answers, lines: answers.lines.slice(0, 2) }, null, 2)}\n`);
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.questions.map((question) => [question.package, question.then]), [[SUCCESS, LINE_NONE]]);
  assert.deepEqual(review.review_template.lines.map((line) => line.verdict), ['faithful', 'weaker', null]);
  // The author's own verdicts are shown as theirs, and stay questions for a second reader.
  writeFileSync(file, `${JSON.stringify({ ...answers, review: { origin: 'self-review', note: 'The author, alone.' } }, null, 2)}\n`);
  review = reviewEval(repo, CHANGE);
  assert.equal(review.questions.length, 3);
  assert.deepEqual(review.review_template.lines.map((line) => [line.verdict, line.note]), [[null, null], [null, null], [null, null]]);
  assert.deepEqual(review.lines.map((line) => [line.review.verdict, line.review.origin]), [['faithful', 'self-review'], ['weaker', 'self-review'], ['faithful', 'self-review']]);
  // Before a confirmation an edit to what a run executes of a package, its
  // environment alone included, asks its answers again: no one has read that diff.
  writeFileSync(file, `${JSON.stringify(answers, null, 2)}\n`);
  changePackage(project, FAILURE, { check: false });
  review = reviewEval(repo, CHANGE);
  assert.deepEqual(review.questions.map((question) => [question.package, question.then]), [[FAILURE, LINE_FAILURE]]);
  assert.deepEqual(review.review_template.lines.map((line) => line.verdict), [null, 'weaker', 'faithful']);
});

test('after earlier loops of the change, the run plan the user is shown says the budget is the next loop\'s own and what those loops used', (t) => {
  const project = inLoop(t, { iterations: 2 });
  const { repo } = project;
  // A confirmation leaves a live loop its budget, so nothing is said of earlier loops.
  let review = reviewEval(repo, CHANGE);
  assert.deepEqual([review.run_plan.budget_scope, review.run_plan.earlier_loops, review.must_show.run_plan[0].earlier_loops], [undefined, undefined, undefined]);
  changeCode(repo, BEFORE, 'first attempt');
  fullRun(repo);
  changeCode(repo, { ...AFTER, [FAILURE]: { c1: 'unknown' } }, 'second attempt');
  fullRun(repo);
  assertStopBudget(loopStatus(repo, CHANGE), 'budget_used_up');
  review = reviewEval(repo, CHANGE);
  assert.equal(review.run_plan.budget_scope, 'new_loop');
  assert.deepEqual(Object.keys(review.run_plan.earlier_loops), ['loops', 'iterations', 'run_minutes', 'cost_usd']);
  assert.deepEqual([review.run_plan.earlier_loops.loops, review.run_plan.earlier_loops.iterations, review.run_plan.earlier_loops.cost_usd], [1, 2, null]);
  // The budget shown is the one a confirmation records, not what the earlier loop has left.
  assert.deepEqual(review.run_plan.budget, { iterations: 5, minutes: null, run_minutes: 30 });
  assert.deepEqual([review.must_show.run_plan[0].budget_scope, review.must_show.run_plan[0].earlier_loops], ['new_loop', review.run_plan.earlier_loops]);
  // `loop start` counts the earlier loops the same way.
  const { total } = startLoop(repo, CHANGE, { iterations: 4 }).earlier_loops;
  assert.deepEqual(review.run_plan.earlier_loops, { loops: total.loops, iterations: total.iterations, run_minutes: total.run_minutes, cost_usd: total.cost_usd });
});

test('in a clone of an accepted change, which holds no record of eval check or of a run, eval review gives the sentence loop status gives and asks for no counterexample', (t) => {
  const project = inLoop(t, {}, { proof: 'baseline' });
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  reviewRun(project, run.run_id);
  acceptLoop(repo, CHANGE, { run: run.run_id, by: 'Dana', ref: 'thread 1' });
  commit(repo, 'Commit the acceptance');
  // Where the records are, the review reads them and says nothing of another machine.
  const here = reviewEval(repo, CHANGE);
  assert.ok(!here.warnings.some((warning) => warning.includes('no run records')), JSON.stringify(here.warnings));
  assert.deepEqual(here.lines.map((line) => line.proof.sources.length > 0), [true, true, true]);
  const parent = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-clone-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const clone = path.join(parent, 'app');
  git(parent, ['clone', '-q', repo, clone]);
  const review = reviewEval(clone, CHANGE);
  const [sentence] = loopStatus(clone, CHANGE).warnings;
  assert.ok(sentence.startsWith('This machine has no loop.json and no run records of this change'), sentence);
  assert.deepEqual(review.warnings.filter((warning) => warning.includes('no run records')), [sentence]);
  // The line the baseline proved has no proof here, and no counterexample is asked for it.
  assert.deepEqual(review.lines.find((line) => line.then === LINE_FAILURE).proof.sources, []);
  assert.deepEqual(review.reviewer_brief.lines, []);
  assert.ok(review.reviewer_brief.first.startsWith('No counterexample is asked for: the user accepted this change'), review.reviewer_brief.first);
  assertNoRoutes(review);
  // Once eval check has run here, its records are here, and the review asks as anywhere.
  mkdirSync(path.join(clone, '.genesis/edd', CHANGE, 'checks'));
  const proving = reviewEval(clone, CHANGE);
  assert.deepEqual([proving.warnings.filter((warning) => warning.includes('no run records')), proving.reviewer_brief.lines], [[], [{ package: FAILURE, then: LINE_FAILURE }]]);
  // A verifier edited here is not the change the user accepted: the sentence
  // stays, and the counterexample is asked for before anyone reads the verifier.
  rmSync(path.join(clone, '.genesis/edd', CHANGE, 'checks'), { recursive: true });
  const verifier = path.join(clone, '.genesis/edd', CHANGE, 'evals', SUCCESS, 'tests/test.sh');
  writeFileSync(verifier, `${readFileSync(verifier, 'utf8')}# Reads the notices another way.\n`);
  const edited = reviewEval(clone, CHANGE);
  assert.deepEqual([edited.warnings.filter((warning) => warning.includes('no run records')), edited.reviewer_brief.lines], [[sentence], [{ package: FAILURE, then: LINE_FAILURE }]]);
  assert.ok(edited.reviewer_brief.first.startsWith('Without reading what reviewer_brief.withhold lists'), edited.reviewer_brief.first);
});
