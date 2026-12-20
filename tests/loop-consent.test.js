// Loop tests: the user's consent to a loop and to its budget, budget
// revisions, the estimates a budget is checked against, the host variables a
// run passes, and stuck as a warning.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readJSON } from '../src/project.js';
import { composeDemands, composeHostVariables } from '../src/eval.js';
import { checkEval, runTools, startRun } from '../src/run.js';
import { acceptLoop, budgetLoop, endLoop, loopStatus, startLoop as startLoopBare } from '../src/loop.js';
import { workflowStatus } from '../src/workflow.js';
import { AFTER, AGENT, BEFORE, CHANGE, FAKE_HARBOR, FAKE_HARBOR_VERSION, cli, commit, confirmChecks, harborThen, readyProject, writeExpectations } from './helpers/edd.js';
import {
  CONSENT, CONSENT_FLAGS, EXPECT, REF, USER, actionOf, assertEnded, assertGapShape, assertStopBudget, changeCode, codes, completeReport, FAILURE, SUCCESS,
  fullRun, gapOf, inLoop, loopPath, loopRecord, refusedBeforeRun, reviewRun, startLoop, withBaseline,
} from './helpers/loop.js';

const decisionsOf = (project, type) => {
  const file = path.join(project.root, 'decisions.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.type === type);
};

// The refusal of a loop start, with its gaps.
function refusedStart(repo, options, ...expected) {
  let gaps = null;
  assert.throws(() => startLoopBare(repo, CHANGE, options), (error) => {
    assert.equal(error.code, 'LOOP_INPUT_BLOCKED', error.message);
    gaps = error.gaps;
    for (const code of expected) assert.ok(codes(gaps).includes(code), `expected ${code} in ${JSON.stringify(gaps)}`);
    return true;
  });
  return gaps;
}

// Sets what a run record says the run took and its attempts took, in
// minutes, as if Docker had spent the difference building and starting.
function setRunUsage(project, runId, minutes, attemptMinutes) {
  const file = path.join(project.runs, runId, 'run.json');
  const record = readJSON(file);
  record.usage = { ...record.usage, minutes, attempt_minutes: attemptMinutes };
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
}

// --- The user's consent to a loop ---

test('loop start without --by and --ref is refused as the user\'s decision, and writes nothing', (t) => {
  const project = withBaseline(t);
  const { repo } = project;
  const gaps = refusedStart(repo, {}, 'loop_consent_missing');
  assertGapShape(gapOf({ gaps }, 'loop_consent_missing'), { owner: 'user', layer: 'loop', kind: 'business', start_loop: false, loop_started_since: false });
  assert.equal(existsSync(loopPath(project)), false);
  assert.deepEqual(decisionsOf(project, 'loop_start'), []);
  // Who agreed and where go together.
  assert.throws(() => startLoopBare(repo, CHANGE, { by: USER }), /--by and --ref go together/);
  assert.throws(() => startLoopBare(repo, CHANGE, { ref: REF }), /--by and --ref go together/);
  assert.equal(existsSync(loopPath(project)), false);
  // The same through the CLI, and then with the user's words.
  const refused = cli(['loop', 'start', CHANGE, '--repo', repo]);
  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(refused.json.code, 'LOOP_INPUT_BLOCKED');
  assert.ok(codes(refused.json.gaps).includes('loop_consent_missing'), JSON.stringify(refused.json.gaps));
  const started = cli(['loop', 'start', CHANGE, '--repo', repo, ...CONSENT_FLAGS]);
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual([started.json.consent.by, started.json.consent.ref], [USER, REF]);
  const [decision] = decisionsOf(project, 'loop_start');
  assert.deepEqual([decision.by, decision.ref, decision.loop_started_at], [USER, REF, started.json.loop.started_at]);
});

test('a confirmation made with --start-loop is the consent to the loop that directly follows it, and to no later one', (t) => {
  const project = withBaseline(t, { startLoop: true });
  const { repo } = project;
  const { confirmation } = project.confirmation;
  assert.equal(confirmation.start_loop, true);
  // workflow status names that consent, and asks for no --by and --ref.
  const start = actionOf(workflowStatus(repo, CHANGE), 'loop', 'start');
  assert.ok(!start.command.includes('--by'), JSON.stringify(start.command));
  assert.ok(start.needs.includes(`user consent: recorded by checks confirmation ${confirmation.id}`), JSON.stringify(start.needs));
  const started = startLoopBare(repo, CHANGE);
  assert.deepEqual(started.consent, { via: 'confirmation', confirmation: confirmation.id, by: USER, ref: REF, at: confirmation.confirmed.at });
  assert.deepEqual(loopRecord(project).consent, started.consent);
  const [decision] = decisionsOf(project, 'loop_start');
  assert.deepEqual([decision.via, decision.confirmation, decision.by], ['confirmation', confirmation.id, undefined]);
  // Once a loop started after it, that confirmation agrees to no other.
  endLoop(repo, CHANGE, { reason: 'synthetic: the agent ends the loop' });
  const gaps = refusedStart(repo, {}, 'loop_consent_missing');
  assertGapShape(gapOf({ gaps }, 'loop_consent_missing'), { owner: 'user', layer: 'loop', confirmation: confirmation.id, start_loop: true, loop_started_since: true });
  assert.ok(actionOf(workflowStatus(repo, CHANGE), 'loop', 'start').command.includes('--by'));
  // The user's own words start the next one.
  assert.deepEqual(startLoopBare(repo, CHANGE, CONSENT).consent.by, USER);
});

// --- Budgets and their revisions are the user's decisions ---

test('a budget above the confirmed one needs the user\'s consent at loop start, which is kept with the loop and as a decision', (t) => {
  // The confirmation's --start-loop agrees to the loop, not to a bigger budget.
  const project = withBaseline(t, { startLoop: true });
  const { repo } = project;
  const confirmed = project.confirmation.confirmation.run_plan.budget;
  const gaps = refusedStart(repo, { iterations: confirmed.iterations + 1 }, 'budget_over_confirmed');
  assert.deepEqual(codes(gaps), ['budget_over_confirmed']);
  assertGapShape(gaps[0], { owner: 'user', layer: 'loop', kind: 'business', confirmed_budget: confirmed });
  assert.equal(gaps[0].budget.iterations, confirmed.iterations + 1);
  assert.equal(existsSync(loopPath(project)), false);
  // A smaller budget is no bigger decision than the user made.
  const smaller = withBaseline(t, { startLoop: true });
  assert.equal(startLoopBare(smaller.repo, CHANGE, { iterations: 2 }).loop.budget.iterations, 2);
  assert.equal(loopRecord(smaller).budget_consent, undefined);
  // With the user's words the bigger budget starts, and both are kept.
  const started = startLoopBare(repo, CHANGE, { ...CONSENT, iterations: confirmed.iterations + 1 });
  assert.deepEqual(started.loop.budget_consent, { by: USER, ref: REF, at: started.loop.started_at });
  assert.deepEqual(started.loop.confirmed_budget, confirmed);
  const [decision] = decisionsOf(project, 'loop_start');
  assert.deepEqual([decision.by, decision.budget_over_confirmed, decision.budget.iterations], [USER, true, confirmed.iterations + 1]);
});

test('loop budget revises a running loop\'s budget only with the user\'s words, and every revision is kept and shown at acceptance', (t) => {
  const project = inLoop(t, { iterations: 2 });
  const { repo } = project;
  const original = project.loop.budget;
  assert.throws(() => budgetLoop(repo, CHANGE, { iterations: 4 }), /--by and --ref name who agreed to the budget/);
  assert.throws(() => budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 3' }), /Give at least one of --max-iterations/);
  assert.deepEqual(loopRecord(project).budget_revisions, []);
  changeCode(repo, BEFORE, 'first attempt');
  const first = fullRun(repo);
  const revised = budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 3', iterations: 4 });
  assert.deepEqual(revised.budget, { ...original, iterations: 4 });
  assert.deepEqual([revised.phase, revised.resumed, revised.exhausted], ['live', false, false]);
  const { revision } = revised;
  assert.deepEqual([revision.by, revision.ref, revision.from, revision.to, revision.after_runs, revision.resumed], ['Dana', 'thread 3', original, { ...original, iterations: 4 }, 1, false]);
  assert.equal(revision.used.iterations, 1);
  // loop.json keeps the original and the revision, and so does the decisions record.
  const loop = loopRecord(project);
  assert.deepEqual([loop.budget, loop.budget_original, loop.budget_revisions], [revised.budget, original, [revision]]);
  const [decision] = decisionsOf(project, 'loop_budget');
  assert.deepEqual([decision.loop_started_at, decision.by, decision.ref, decision.to], [loop.started_at, 'Dana', 'thread 3', revised.budget]);
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.loop.budget, status.loop.budget_original, status.loop.budget_revisions], [revised.budget, original, [revision]]);
  // The acceptance shows the budget the loop started with, each revision and
  // the budget each run fell under.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  reviewRun(project, run.run_id);
  assert.deepEqual(loopStatus(repo, CHANGE).must_show.budget, [{ original, revisions: [revision], current: revised.budget, used: loopStatus(repo, CHANGE).loop.used }]);
  const { accepted } = acceptLoop(repo, CHANGE, { run: run.run_id, by: 'Dana', ref: 'thread 4' });
  assert.deepEqual([accepted.budget, accepted.budget_original, accepted.budget_revisions], [revised.budget, original, [revision]]);
  assert.deepEqual(accepted.budget_by_run.map((entry) => [entry.run_id, entry.revision, entry.budget]), [[first.run_id, 0, original], [run.run_id, 1, revised.budget]]);
});

// --- A loop that ended only on its budget goes on with loop budget ---

test('a loop that ended only because its budget ran out goes on once the user revises the budget', (t) => {
  const project = inLoop(t, { iterations: 1 });
  const { repo } = project;
  changeCode(repo, BEFORE, 'first attempt');
  fullRun(repo);
  let status = loopStatus(repo, CHANGE);
  assertStopBudget(status, 'budget_used_up');
  assert.ok(actionOf(workflowStatus(repo, CHANGE), 'loop', 'budget'), 'workflow status lists loop budget for a loop that ended on its budget');
  refusedBeforeRun(project, {}, 'change_locked');
  // A revision that leaves the budget used up keeps the loop ended.
  const short = budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 5', minutes: 45 });
  assert.deepEqual([short.phase, short.resumed, short.exhausted], ['ended', false, true]);
  assert.ok(short.warnings.some((warning) => warning.startsWith('The revised budget,')), JSON.stringify(short.warnings));
  const revised = budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 6', iterations: 3 });
  assert.deepEqual([revised.phase, revised.resumed, revised.exhausted, revised.ended], ['live', true, false, null]);
  assert.equal(revised.revision.resumed, true);
  assert.deepEqual(loopRecord(project).budget_revisions.map((entry) => entry.ref), ['thread 5', 'thread 6']);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.ended, status.loop.started_at], ['live', null, project.loop.started_at]);
  // The same loop takes head runs again, within the new budget.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.equal(run.verdict, 'pass');
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.loop.used.iterations, status.situation.code], [2, 'acceptable']);
});

test('loop budget does not reopen a loop that ended for another reason or that the user accepted', (t) => {
  const project = inLoop(t);
  const { repo } = project;
  endLoop(repo, CHANGE, { reason: 'synthetic: the agent ends the loop', by: 'Dana', ref: 'thread 7' });
  assert.throws(() => budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 8', iterations: 9 }), (error) => {
    assert.equal(error.code, 'LOOP_INPUT_BLOCKED', error.message);
    const entry = assertGapShape(gapOf(error, 'loop_ended'), { owner: 'user', layer: 'loop' });
    assert.ok(entry.message.endsWith('Only a loop that ended because its budget ran out goes on with a revised budget.'), entry.message);
    return true;
  });
  assert.deepEqual(loopRecord(project).budget_revisions, []);
  assert.deepEqual(decisionsOf(project, 'loop_budget'), []);

  const accepted = inLoop(t);
  changeCode(accepted.repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(accepted.repo);
  reviewRun(accepted, run.run_id);
  acceptLoop(accepted.repo, CHANGE, { run: run.run_id, by: 'Dana', ref: 'thread 9' });
  assert.throws(() => budgetLoop(accepted.repo, CHANGE, { by: 'Dana', ref: 'thread 10', iterations: 9 }), (error) => {
    assertGapShape(gapOf(error, 'already_accepted'), { owner: 'user', layer: 'loop' });
    // The refusal says when a revision is taken, as the warning of a run in an accepted loop does.
    assert.equal(error.message, `The budget cannot be revised: The user accepted run ${run.run_id} of this loop already. \`loop budget\` takes a revision once that acceptance no longer covers the loop, as after a change to the code: a loop whose budget is used up has then ended on it, and the revision lets it go on. Until then runs still count in the budget and warn.`);
    return true;
  });
});

test('a run refused after a loop ended on its budget names the budget revision among what lets it go on', (t) => {
  const project = inLoop(t, { iterations: 1 });
  const { repo } = project;
  changeCode(repo, BEFORE, 'first attempt');
  fullRun(repo);
  assertStopBudget(loopStatus(repo, CHANGE), 'budget_used_up');
  const refusal = refusedBeforeRun(project, {}, 'change_locked');
  assert.equal(refusal.reason, 'stop_budget');
  assert.ok(refusal.unlocks.some((entry) => entry.includes('loop budget')), JSON.stringify(refusal.unlocks));
});

test('once the code moves past the run the user accepted and the loop ends, the change is locked and the gap names the outdated acceptance', (t) => {
  const project = inLoop(t, { iterations: 1 });
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  reviewRun(project, run.run_id);
  acceptLoop(repo, CHANGE, { run: run.run_id, by: 'Dana', ref: 'thread 11' });
  // The code moves on with the budget used up: the loop ends on its budget.
  changeCode(repo, { ...AFTER, [SUCCESS]: 'error' }, 'an edit after the acceptance');
  const status = loopStatus(repo, CHANGE);
  assertStopBudget(status, 'budget_used_up');
  assert.equal(status.acceptance.outdated, true);
  // The acceptance no longer covers this code, so the change is locked as
  // after any end the user did not accept; the refusal names the accepted
  // run as outdated, gives the loop's own end beside the lock, and never
  // says the user did not accept.
  assert.throws(() => startRun(repo, CHANGE), (error) => {
    const codes = error.gaps.map((gap) => gap.code);
    assert.deepEqual(codes, ['change_locked', 'stop_budget'], JSON.stringify(error.gaps));
    const lock = error.gaps[0];
    assert.deepEqual([lock.acceptance?.run_id, lock.acceptance?.outdated], [run.run_id, true], JSON.stringify(lock));
    assert.doesNotMatch(lock.message, /without the user's acceptance/);
    assert.equal(error.gaps[1].budget_reason, 'budget_used_up');
    return true;
  });
});

// --- The estimates a budget is checked against include each run's overhead ---

test('loop start checks the budget against estimates that add the baseline\'s overhead beyond its attempts to each run', (t) => {
  const project = withBaseline(t);
  const { repo, base } = project;
  // Its attempts took a second each, and the run 10 minutes more than they did.
  const usage = readJSON(path.join(project.runs, base.run_id, 'run.json')).usage;
  setRunUsage(project, base.run_id, 10 + usage.attempt_minutes, usage.attempt_minutes);
  const started = startLoop(repo, CHANGE);
  assert.deepEqual(started.loop.budget, { iterations: 5, minutes: null, run_minutes: 30 });
  assert.deepEqual([started.budget_fit.needed_minutes, started.budget_fit.fits, started.budget_fit.basis], [50, false, 'baseline_attempts'], JSON.stringify(started.budget_fit));
  assert.ok(started.warnings.some((warning) => warning.startsWith('budget_unfit: the budget is 5 full runs and 30 run minutes, but 5 runs of about 10 minutes each need about 50 run minutes')), JSON.stringify(started.warnings));
  const { estimate } = loopStatus(repo, CHANGE).loop;
  assert.deepEqual(estimate.run_overhead, { minutes: 10, baseline: base.run_id });
  assert.deepEqual([estimate.screen.minutes, estimate.full.minutes], [10, 10]);
  // Without the overhead the same attempts fit easily.
  assert.ok(Object.values(estimate.per_attempt).every((entry) => entry.minutes < 0.1), JSON.stringify(estimate.per_attempt));
});

test('the final run that cannot fit what is left of the budget, its overhead included, ends the loop on its budget, and loop budget lets it go on', (t) => {
  const project = readyProject(t, { live: [FAILURE], attempts: 3 });
  const { repo } = project;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  setRunUsage(project, base.run_id, 10 + base.usage.attempt_minutes, base.usage.attempt_minutes);
  startLoop(repo, CHANGE, { minutes: 8 });
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const screen = fullRun(repo);
  assert.deepEqual([screen.role, screen.verdict], ['screen', 'pass']);
  let status = loopStatus(repo, CHANGE);
  assertStopBudget(status, 'final_run_does_not_fit');
  assert.equal(status.ended.screen_run, screen.run_id);
  // A final run of 3 and 1 attempts of a second each takes 10 minutes with the overhead.
  assert.ok(status.ended.estimate.minutes >= 10 && status.ended.estimate.minutes < 10.2, JSON.stringify(status.ended.estimate));
  assert.match(status.ended.message, new RegExp(`^Screen run ${screen.run_id} passed, but the final run \\(${FAILURE} runs 3 times and every other package once\\) takes about 10(\\.1)? minutes`));
  // The user gives the run minutes the final run needs: it is due again.
  const revised = budgetLoop(repo, CHANGE, { by: 'Dana', ref: 'thread 12', minutes: 30 });
  assert.equal(revised.resumed, true);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.phase, status.situation.code, status.situation.candidate], ['live', 'final_run_due', screen.run_id]);
  const final = fullRun(repo);
  assert.deepEqual([final.role, final.verdict], ['final', 'pass']);
});

// --- Host variables a run passes ---

const HOST = { API_TOKEN: 'synthetic-token', REGION: 'synthetic-region' };
const DECLARED = ['API_TOKEN', 'REGION'];
// Where a record says these names are declared, for packages that declare
// them in task.toml alone.
const inTask = (names) => Object.fromEntries(names.map((name) => [name, ['task.toml']]));

// Sets the host variables the packages ask for, until the test ends.
function hostVariables(t) {
  const saved = Object.fromEntries(Object.keys(HOST).map((key) => [key, process.env[key]]));
  Object.assign(process.env, HOST);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

// A project whose FAILURE package asks the host for API_TOKEN, declared as
// token says, and for REGION with a default, in task.toml, on a machine
// that has both. Nothing is proved yet.
function hostVariablesProject(t, token = '${API_TOKEN:-}') {
  const project = readyProject(t, { check: false, confirm: false });
  const file = path.join(project.root, 'evals', FAILURE, 'task.toml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n[environment.env]\nAPI_TOKEN = "${token}"\nREGION = "\${REGION:-eu-west}"\n`);
  commit(project.repo, 'Ask the host for two variables');
  hostVariables(t);
  return project;
}

// What the fake Harbor says of the host variables in its calls since `from`:
// which ones were in its environment, and whether it stopped for them.
const harborSaw = (project, from = 0) => project.tools.runs().slice(from).filter((call) => call.host?.declared.length)
  .map((call) => ({ yes: call.argv.includes('--yes'), set: call.host.set, stopped: call.host.stopped }));

// A loop on that project, proved, confirmed and with a baseline, none of
// which the user allowed a host variable for, and a Harbor that records, for
// each package it runs, which of the two it was given.
function hostVariablesLoop(t) {
  const project = hostVariablesProject(t);
  const { repo } = project;
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  confirmChecks(project);
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual(base.host_env, { mode: 'none', names: [], declared: DECLARED, withheld: DECLARED, declared_in: inTask(DECLARED) });
  startLoop(repo, CHANGE);
  harborThen(t, `appendFileSync(path.join(logs, '..', '..', 'host-env.json'), JSON.stringify({ case: path.basename(path.dirname(logs)), yes: argv.includes('--yes'),
    API_TOKEN: process.env.API_TOKEN ?? null, REGION: process.env.REGION ?? null }) + '\\n');`);
  return { ...project, checked, base };
}

const passedTo = (project, run, id) => readFileSync(path.join(project.runs, run.run_id, 'host-env.json'), 'utf8').split('\n').filter(Boolean)
  .map((line) => JSON.parse(line)).find((entry) => entry.case === id);

// Harbor asks before a run whose packages declare host variables, set or
// not, and with no terminal it stops. The fake does the same.
test('proofs and runs of a package that declares its host variables with defaults need no consent: Harbor is never left to ask, and gets none of them', (t) => {
  const project = hostVariablesLoop(t);
  const { checked, base } = project;
  // Every fixture and the probe ran, with the variables left out of Harbor's environment.
  assert.deepEqual(checked.host_env, { mode: 'none', names: [], declared: DECLARED, withheld: DECLARED, declared_in: inTask(DECLARED) });
  assert.deepEqual(checked.failed, { probe_judged: [], probe_errored: [], fixture_failed: [], package_changed_during_check: [] });
  const proof = checked.cases.find((item) => item.case === FAILURE);
  assert.ok(proof.fixtures.length > 0 && proof.fixtures.every((fixture) => fixture.execution.status === 'completed'), JSON.stringify(proof.fixtures));
  assert.equal(proof.probe.execution.status, 'completed');
  assert.deepEqual([base.execution_status, base.is_baseline], ['completed', true]);
  // Harbor was told not to ask in every call of that package, and none stopped.
  const saw = harborSaw(project);
  assert.ok(saw.length >= proof.fixtures.length + 2, JSON.stringify(saw));
  for (const call of saw) assert.deepEqual(call, { yes: true, set: [], stopped: null });
});

test('--allow-env and --yes pass the host variables the user agreed to, a withheld one takes its default, and the run records which', (t) => {
  const project = hostVariablesLoop(t);
  const { repo } = project;
  changeCode(repo, BEFORE, 'first attempt');
  // Neither flag passes none.
  const none = startRun(repo, CHANGE);
  assert.deepEqual(none.host_env, { mode: 'none', names: [], declared: DECLARED, withheld: DECLARED, declared_in: inTask(DECLARED) });
  assert.deepEqual(passedTo(project, none, FAILURE), { case: FAILURE, yes: true, API_TOKEN: null, REGION: null });
  // --allow-env names the ones passed; the others stay out of Harbor's environment.
  const listed = startRun(repo, CHANGE, { allowEnv: 'API_TOKEN' });
  assert.deepEqual(listed.host_env, { mode: 'listed', names: ['API_TOKEN'], declared: DECLARED, withheld: ['REGION'], declared_in: inTask(DECLARED) });
  assert.deepEqual(readJSON(path.join(listed.directory, 'run.json')).host_env, listed.host_env);
  assert.deepEqual(passedTo(project, listed, FAILURE), { case: FAILURE, yes: true, API_TOKEN: HOST.API_TOKEN, REGION: null });
  // --yes passes every declared one, and names them.
  const all = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--yes']);
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(all.json.host_env, { mode: 'all', names: DECLARED, declared: DECLARED, withheld: [], declared_in: inTask(DECLARED) });
  assert.deepEqual(passedTo(project, all.json, FAILURE), { case: FAILURE, yes: true, API_TOKEN: HOST.API_TOKEN, REGION: HOST.REGION });
  // The two flags say different things: one of them, before anything runs.
  const calls = project.tools.runs().length;
  assert.throws(() => startRun(repo, CHANGE, { allowEnv: 'API_TOKEN', yes: true }), /give one of them/);
  assert.throws(() => startRun(repo, CHANGE, { allowEnv: 'API-TOKEN' }), /--allow-env names host variables/);
  assert.equal(project.tools.runs().length, calls);
});

// The refusal of an eval check, with the gap of that code, before Harbor ran.
function refusedCheck(project, options, code) {
  const calls = project.tools.runs().length;
  let refusal = null;
  assert.throws(() => checkEval(project.repo, CHANGE, options), (error) => {
    assert.equal(error.code, 'RUN_INPUT_BLOCKED', error.message);
    refusal = (error.gaps ?? []).find((entry) => entry.code === code) ?? null;
    assert.ok(refusal, `expected ${code} in ${JSON.stringify(error.gaps)}`);
    return true;
  });
  assert.equal(project.tools.runs().length, calls, 'Harbor ran');
  return refusal;
}

test('a declared host variable without a default that the user did not allow is refused before Harbor starts, by eval check and by a run', (t) => {
  const project = hostVariablesProject(t, '${API_TOKEN}');
  const { repo, tools } = project;
  // Harbor could not resolve API_TOKEN: the gap names it, its package and the two ways on.
  const unresolved = [{ name: 'API_TOKEN', cases: [FAILURE] }];
  const gap = refusedCheck(project, {}, 'host_env_withheld');
  assertGapShape(gap, { owner: 'agent', layer: 'package', kind: 'artifact', variables: unresolved, cases: [FAILURE],
    host_env: { mode: 'none', names: [], declared: DECLARED, withheld: DECLARED, declared_in: inTask(DECLARED) } });
  for (const part of ['API_TOKEN (submit-failure-s1)', 'There are two ways on', '--allow-env NAME[,NAME]', 'Or the package declares it with a default, `${NAME:-default}`', 'nothing was started']) assert.ok(gap.message.includes(part), gap.message);
  // Allowing another variable leaves it withheld; REGION, with its default, is never named.
  assert.deepEqual(refusedCheck(project, { allowEnv: 'REGION' }, 'host_env_withheld').variables, unresolved);
  // Allowed, it reaches Harbor, and REGION takes its default.
  const from = tools.runs().length;
  const checked = checkEval(repo, CHANGE, { allowEnv: 'API_TOKEN' });
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'listed', names: ['API_TOKEN'], declared: DECLARED, withheld: ['REGION'], declared_in: inTask(DECLARED) });
  const saw = harborSaw(project, from);
  assert.ok(saw.length > 0);
  for (const call of saw) assert.deepEqual(call, { yes: true, set: ['API_TOKEN'], stopped: null });
  confirmChecks(project);
  const expect = writeExpectations(repo, EXPECT);
  // A run is refused the same way: no folder, no index entry, no Harbor call.
  const index = path.join(project.runs, 'index.jsonl');
  const indexed = () => (existsSync(index) ? readFileSync(index, 'utf8') : '');
  const before = indexed();
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect }, 'host_env_withheld').variables, unresolved);
  const refused = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--baseline', '--expect', expect]);
  assert.equal(refused.status, 1, refused.stdout);
  assert.deepEqual([refused.json.code, codes(refused.json.gaps)], ['RUN_INPUT_BLOCKED', ['host_env_withheld']]);
  assert.equal(indexed(), before);
  const base = startRun(repo, CHANGE, { baseline: true, expect, allowEnv: 'API_TOKEN' });
  assert.deepEqual([base.execution_status, base.host_env], ['completed', { mode: 'listed', names: ['API_TOKEN'], declared: DECLARED, withheld: ['REGION'], declared_in: inTask(DECLARED) }]);
  // Inside a loop the refusal is no run of it: nothing is counted.
  startLoop(repo, CHANGE);
  changeCode(repo, BEFORE, 'first attempt');
  const inside = refusedBeforeRun(project, {}, 'host_env_withheld');
  assert.equal(loopStatus(repo, CHANGE).loop.used.iterations, 0);
  // There the gap is the user's and names their allowance as the way on: a
  // default in the package is named as what ends the loop, not as a way on.
  assertGapShape(inside, { owner: 'user', layer: 'package', kind: 'artifact', variables: unresolved, cases: [FAILURE] });
  for (const part of ['The way on inside this loop is the user\'s allowance: `--allow-env NAME[,NAME]`', 'the loop ends (packages_changed)']) assert.ok(inside.message.includes(part), inside.message);
  for (const part of ['There are two ways on', 'Or the package declares it']) assert.ok(!inside.message.includes(part), inside.message);
  assert.equal(startRun(repo, CHANGE, { yes: true }).host_env.mode, 'all');
  // The default does end the loop, as the gap says.
  const file = path.join(project.root, 'evals', FAILURE, 'task.toml');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"${API_TOKEN}"', '"${API_TOKEN:-}"'));
  assertEnded(loopStatus(repo, CHANGE), 'packages_changed');
});

test('a host variable Harbor asks for only where the template is the whole value, and a form it reads as another name is refused whatever is allowed', (t) => {
  const project = hostVariablesProject(t);
  const { repo } = project;
  const file = path.join(project.root, 'evals', FAILURE, 'task.toml');
  const declared = readFileSync(file, 'utf8');
  // Text around a template and a comment ask Harbor for nothing, so neither needs a default.
  writeFileSync(file, `${declared}NOTE = "see \${NOTED}"\n# OLDER = "\${OLDER}"\nPORT = "8080" # was \${PORT}\n`);
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  for (const call of harborSaw(project)) assert.deepEqual(call, { yes: true, set: [], stopped: null });
  // Harbor writes the text of this table into a Compose file as it stands, where Compose fills it: that name is declared, the commented ones are not.
  assert.deepEqual(checked.host_env.declared, ['API_TOKEN', 'NOTED', 'REGION']);
  // Harbor reads a default only after ":-". Compose's other form is to it a
  // variable named with the word, which it stops for with or without --yes.
  writeFileSync(file, `${declared}ZONE = "\${ZONE-a}"\n`);
  for (const options of [{}, { yes: true }, { allowEnv: 'ZONE' }]) {
    const gap = refusedCheck(project, options, 'host_env_unread');
    assertGapShape(gap, { owner: 'agent', layer: 'package', kind: 'artifact', declarations: [{ text: '${ZONE-a}', name: 'ZONE-a', cases: [FAILURE] }], cases: [FAILURE] });
    assert.ok(gap.message.includes('${NAME:-default}'), gap.message);
  }
});

// A project whose FAILURE package, or the package `id`, has the task.toml
// `write` makes of the one it had, and nothing proved yet. `held` are host variables the machine
// has until the test ends.
function taskTomlProject(t, write, held = {}, options = {}, id = FAILURE) {
  const project = readyProject(t, { check: false, confirm: false, ...options });
  const file = path.join(project.root, 'evals', id, 'task.toml');
  writeFileSync(file, write(readFileSync(file, 'utf8')));
  commit(project.repo, 'Ask the host for a variable');
  const saved = Object.fromEntries(Object.keys(held).map((key) => [key, process.env[key]]));
  Object.assign(process.env, held);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return { ...project, file };
}

// Makes every Harbor call of the FAILURE package say whether `name` was in
// its environment and whether it was told not to ask. Returns what they said.
function harborHeld(t, name) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-held-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const seen = path.join(directory, 'seen.jsonl');
  harborThen(t, `if (argv[argv.indexOf('-p') + 1].endsWith(${JSON.stringify(FAILURE)})) appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ yes: argv.includes('--yes'), held: process.env[${JSON.stringify(name)}] !== undefined }) + '\\n');`);
  return () => (existsSync(seen) ? readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
}

// The [verifier] table a package's task.toml has, as readyProject writes it.
const VERIFIER_TABLE = '[verifier]\ntimeout_sec = 600.0\nenvironment_mode = "shared"\n';

// Harbor reads task.toml as TOML and is told not to ask, so the CLI alone
// keeps a variable from it: its reader must see every spelling Harbor reads.
// The fake Harbor reads the file line by line and sees none of these, so
// each case looks at the environment the Harbor process was started with.
const SPELLINGS = {
  'an env table inside an inline table of its parent': (text) => {
    assert.ok(text.includes(VERIFIER_TABLE), text);
    return text.replace(VERIFIER_TABLE, '').replace('schema_version = "1.4"\n', 'schema_version = "1.4"\nverifier = { timeout_sec = 600.0, environment_mode = "shared", env = { TOKEN = "${FORM_TOKEN:-}" } }\n');
  },
  'a dollar sign written as a TOML escape': (text) => `${text}\n[environment.env]\nTOKEN = "\\u0024{FORM_TOKEN:-}"\n`,
  'a declaration after a multi-line string that holds a bracketed line': (text) => `${text}\n[environment.env]\nNOTE = """\n[notes]\n"""\nTOKEN = "\${FORM_TOKEN:-}"\n`,
  'a quoted table name and a literal string': (text) => `${text}\n["verifier".'env']\n"TOKEN" = '\${FORM_TOKEN:-}'\n`,
};
for (const [label, write] of Object.entries(SPELLINGS)) {
  test(`a host variable the user did not allow stays out of Harbor's environment and is recorded as withheld, however task.toml spells it: ${label}`, (t) => {
    const project = taskTomlProject(t, write, { FORM_TOKEN: 'synthetic-token' });
    const calls = harborHeld(t, 'FORM_TOKEN');
    const checked = checkEval(project.repo, CHANGE);
    assert.ok(calls().length > 0);
    assert.deepEqual(calls().filter((call) => !call.yes || call.held), [], 'Harbor was started with the variable, or left to ask');
    assert.deepEqual(checked.host_env, { mode: 'none', names: [], declared: ['FORM_TOKEN'], withheld: ['FORM_TOKEN'], declared_in: inTask(['FORM_TOKEN']) });
    // Allowed, the same declaration passes it.
    const from = calls().length;
    assert.deepEqual(checkEval(project.repo, CHANGE, { allowEnv: 'FORM_TOKEN', case: [FAILURE] }).host_env, { mode: 'listed', names: ['FORM_TOKEN'], declared: ['FORM_TOKEN'], withheld: [], declared_in: inTask(['FORM_TOKEN']) });
    assert.ok(calls().length > from && calls().slice(from).every((call) => call.held), JSON.stringify(calls().slice(from)));
  });
}

test('a declaration without a default is refused before Harbor starts in every spelling Harbor reads, and a task.toml that cannot be read for what it declares is refused too', (t) => {
  const unresolved = [{ name: 'FORM_TOKEN', cases: [FAILURE] }];
  const forms = {
    // A header of an MCP server, written as an inline array: a fixture's agent is handed the server.
    'an MCP server in an inline array': (text) => `${text}mcp_servers = [{ name = "docs", transport = "sse", url = "http://docs.invalid/sse", headers = { Authorization = "Bearer \${FORM_TOKEN}" } }]\n`,
    // A backslash that ends a line drops the line break and the blanks after it: the value is the template alone.
    'a whole value that goes on after a line-ending backslash': (text) => `${text}\n[environment.env]\nTOKEN = """\\\n  \${FORM_TOKEN}"""\n`,
    'a dotted key of the verifier\'s own environment': (text) => `${text.replace('environment_mode = "shared"\n', '')}\n[verifier.environment]\nenv.TOKEN = "\${FORM_TOKEN}"\n`,
  };
  for (const [label, write] of Object.entries(forms)) {
    const project = taskTomlProject(t, write, { FORM_TOKEN: 'synthetic-token' });
    assert.deepEqual(refusedCheck(project, {}, 'host_env_withheld').variables, unresolved, label);
  }
  // A file that is no TOML and holds a dollar sign may declare anything.
  const broken = taskTomlProject(t, (text) => `${text}\n[environment.env]\nTOKEN = "\${FORM_TOKEN:-}\n`, { FORM_TOKEN: 'synthetic-token' });
  for (const options of [{}, { yes: true }, { allowEnv: 'FORM_TOKEN' }]) {
    const gap = refusedCheck(broken, options, 'host_env_unparsed');
    assertGapShape(gap, { owner: 'agent', layer: 'package', kind: 'artifact', cases: [FAILURE] });
    assert.ok(gap.message.includes('cannot be read as TOML') && gap.message.includes('nothing was started'), gap.message);
  }
});

test('a name task.toml only mentions, or gives a table Harbor does not hand the evaluated agent, is no declared host variable: nothing is refused, withheld or said of it', (t) => {
  // A comment, a trailing comment, a template inside a longer text of a
  // table Harbor hands a command and writes into no Compose file, and the
  // table of the reference solution, which Harbor reads under its oracle agent alone.
  const project = taskTomlProject(t, (text) => `${text}\n[environment.env]\n# OLD_KEY = "\${OLD_KEY}"\nPORT = "8080" # was \${PORT}\n\n[verifier.env]\nNOTE = "see \${NOTED}"\n\n[solution.env]\nORACLE_KEY = "\${ORACLE_KEY}"\n`);
  const { repo } = project;
  for (const name of ['OLD_KEY', 'PORT', 'NOTED', 'ORACLE_KEY']) assert.equal(process.env[name], undefined);
  const none = { mode: 'none', names: [], declared: [], withheld: [], declared_in: inTask([]) };
  const checked = checkEval(repo, CHANGE);
  assert.deepEqual([checked.passed, checked.host_env], [true, none], JSON.stringify(checked, null, 2));
  // The fake Harbor, like the real one, found nothing to ask about.
  for (const call of project.tools.runs()) assert.deepEqual([call.host.declared, call.host.stopped], [[], null]);
  // A suggested run says nothing of them, and the baseline runs with no allowance.
  const confirmed = confirmChecks(project);
  assert.ok(!('host_env' in confirmed.suggestion), JSON.stringify(confirmed.suggestion));
  assert.ok(workflowStatus(repo, CHANGE).actions.every((entry) => !('host_env' in entry)));
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([base.execution_status, base.is_baseline, base.host_env], ['completed', true, none]);
  // Under the oracle agent Harbor does read the solution's table, so a run with that agent is refused for it.
  assert.deepEqual(refusedBeforeRun(project, { trial: true, agent: 'oracle' }, 'host_env_withheld').variables, [{ name: 'ORACLE_KEY', cases: [FAILURE] }]);
});

test('a host variable the user allowed that the machine does not hold is refused before Harbor starts when it has no default, and takes its default when it has one', (t) => {
  const project = taskTomlProject(t, (text) => `${text}\n[environment.env]\nTOKEN = "\${UNSET_TOKEN}"\nREGION = "\${UNSET_REGION:-eu-west}"\n`);
  const { repo } = project;
  for (const name of ['UNSET_TOKEN', 'UNSET_REGION']) assert.equal(process.env[name], undefined);
  const declared = ['UNSET_REGION', 'UNSET_TOKEN'];
  // Harbor would list UNSET_TOKEN as missing and stop, once for every fixture and the probe.
  for (const options of [{ allowEnv: 'UNSET_TOKEN' }, { yes: true }]) {
    const gap = refusedCheck(project, options, 'host_env_unset');
    assertGapShape(gap, { owner: 'user', layer: 'machine', kind: 'technical', variables: [{ name: 'UNSET_TOKEN', cases: [FAILURE] }], cases: [FAILURE] });
    assert.ok(gap.message.includes('UNSET_TOKEN (submit-failure-s1)') && gap.message.includes('not set') && gap.message.includes('nothing was started'), gap.message);
    assert.ok(!gap.message.includes('UNSET_REGION'), gap.message);
  }
  // Once the machine holds it, the same command goes on. REGION, allowed and
  // not set, takes its default; names says what the user allowed.
  process.env.UNSET_TOKEN = 'synthetic-token';
  t.after(() => { delete process.env.UNSET_TOKEN; });
  const checked = checkEval(repo, CHANGE, { yes: true });
  assert.deepEqual([checked.passed, checked.host_env], [true, { mode: 'all', names: declared, declared, withheld: [], declared_in: inTask(declared) }]);
  for (const call of harborSaw(project)) assert.deepEqual(call, { yes: true, set: ['UNSET_TOKEN'], stopped: null });
  // A run is refused the same way, and inside a loop it is no run of it.
  confirmChecks(project);
  const expect = writeExpectations(repo, EXPECT);
  delete process.env.UNSET_TOKEN;
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect, allowEnv: 'UNSET_TOKEN' }, 'host_env_unset').variables, [{ name: 'UNSET_TOKEN', cases: [FAILURE] }]);
  process.env.UNSET_TOKEN = 'synthetic-token';
  startRun(repo, CHANGE, { baseline: true, expect, allowEnv: 'UNSET_TOKEN' });
  startLoop(repo, CHANGE);
  changeCode(repo, BEFORE, 'first attempt');
  delete process.env.UNSET_TOKEN;
  refusedBeforeRun(project, { allowEnv: 'UNSET_TOKEN' }, 'host_env_unset');
  assert.equal(loopStatus(repo, CHANGE).loop.used.iterations, 0);
});

// The words said with a suggested run of packages that declare host variables.
const HOST_NOTE = 'The packages declare host variables in task.toml: API_TOKEN, REGION. Harbor gets only the ones the user allowed, so the command is given `--allow-env NAME[,NAME]` with the names the user allowed, or `--yes` when the user allowed all of them, and neither otherwise.';
const NOTE_DEFAULTS = { declared: DECLARED, without_default: [], declared_in: inTask(DECLARED), message: `${HOST_NOTE} One that is left out takes the default its declaration gives.` };
const carriesNone = (command) => assert.ok(!command.includes('--allow-env') && !command.includes('--yes'), command.join(' '));

test('a suggested run names the host variables its packages declare and never carries an allowance, and a suggested baseline carries the expectations file', (t) => {
  const project = hostVariablesProject(t);
  const { repo } = project;
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const expectations = `.genesis/edd/${CHANGE}/baseline-expectations.json`;
  // Without an expectations file the suggested baseline names none.
  let confirmed = confirmChecks(project);
  assert.deepEqual(confirmed.suggestion, { command: ['run', 'start', CHANGE, '--baseline', '--repo', repo],
    why: 'records a baseline of this plan, which a loop on these checks starts from', host_env: NOTE_DEFAULTS });
  // Nor does the refusal of a head run that has no baseline to compare with.
  const pointsAt = () => refusedBeforeRun(project, {}, 'baseline_missing').message;
  assert.ok(pointsAt().includes('`run start --baseline` records one, or'), pointsAt());
  // With one, the command reads it: a baseline takes the expected results from --expect alone.
  const expect = writeExpectations(repo, EXPECT);
  confirmed = confirmChecks(project, { reason: 'The expected results are written now.' });
  assert.deepEqual(confirmed.suggestion, { command: ['run', 'start', CHANGE, '--baseline', '--expect', expectations, '--repo', repo],
    why: 'records a baseline of this plan, which a loop on these checks starts from, with the expected results the file declares', host_env: NOTE_DEFAULTS });
  assert.ok(pointsAt().includes(`\`run start --baseline --expect ${expectations}\` records one, with the expected results that file declares, or`), pointsAt());
  // workflow status lists the same baseline, with the same words, and suggests it.
  let flow = workflowStatus(repo, CHANGE);
  const baseline = actionOf(flow, 'run', 'start', '--baseline', '--expect');
  assert.deepEqual([baseline.command.slice(-2), baseline.host_env, flow.suggestion.command, flow.suggestion.host_env], [['--expect', expectations], NOTE_DEFAULTS, baseline.command, NOTE_DEFAULTS]);
  // An allowance the user gave one command is in no command suggested after it.
  startRun(repo, CHANGE, { baseline: true, expect, allowEnv: 'API_TOKEN' });
  const started = startLoop(repo, CHANGE);
  assert.deepEqual([started.suggestion.command, started.suggestion.host_env], [['run', 'start', CHANGE, '--repo', repo], NOTE_DEFAULTS]);
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.suggestion.command, status.suggestion.host_env], [['run', 'start', CHANGE, '--repo', repo], NOTE_DEFAULTS]);
  flow = workflowStatus(repo, CHANGE);
  assert.deepEqual([flow.suggestion.command, flow.suggestion.host_env], [status.suggestion.command, NOTE_DEFAULTS]);
  const runs = flow.actions.filter((entry) => entry.command[0] === 'run' && entry.command[1] === 'start' && !entry.command.includes('--unavailable'));
  assert.ok(runs.length >= 3 && runs.some((entry) => entry.command.includes('--affected')) && runs.some((entry) => entry.command.includes('--trial')), JSON.stringify(runs.map((entry) => entry.command)));
  for (const entry of runs) {
    assert.deepEqual(entry.host_env, NOTE_DEFAULTS, entry.command.join(' '));
    carriesNone(entry.command);
  }
  for (const command of [confirmed.suggestion.command, started.suggestion.command, status.suggestion.command]) carriesNone(command);
  // After --affected found every package affected, the run it points at says the same.
  changeCode(repo, BEFORE, 'first attempt');
  const affected = startRun(repo, CHANGE, { affected: true, allowEnv: 'API_TOKEN' });
  assert.deepEqual([affected.outcome, affected.suggestion.command, affected.suggestion.host_env], ['all_affected', ['run', 'start', CHANGE, '--repo', repo], NOTE_DEFAULTS]);

  // A variable without a default is named as one a run cannot leave out; one of a package's own stays out of it.
  const bare = hostVariablesProject(t, '${API_TOKEN}');
  const note = actionOf(workflowStatus(bare.repo, CHANGE), 'run', 'start', '--trial').host_env;
  assert.deepEqual(note, { declared: DECLARED, without_default: ['API_TOKEN'], declared_in: inTask(DECLARED),
    message: `${HOST_NOTE} API_TOKEN has no default, so a run that leaves it out is refused; the others take their default when left out.` });
  // A project whose packages declare none says nothing.
  const plain = readyProject(t);
  assert.ok(workflowStatus(plain.repo, CHANGE).actions.every((entry) => !('host_env' in entry)));
  assert.ok(!('host_env' in plain.confirmation.suggestion), JSON.stringify(plain.confirmation.suggestion));
});

test('a suggested run says nothing of a host variable that only a package it would not start declares', (t) => {
  // The successful submission is not connected yet, so no baseline and no run
  // of a loop starts it. It alone declares a host variable, without a default.
  const project = taskTomlProject(t, (text) => `${text}\n[environment.env]\nAPI_TOKEN = "\${API_TOKEN}"\n`, {}, { unconnected: [SUCCESS] }, SUCCESS);
  const { repo } = project;
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const none = { mode: 'none', names: [], declared: [], withheld: [], declared_in: inTask([]) };
  const quiet = (...suggestions) => { for (const entry of suggestions) assert.ok(entry && !('host_env' in entry), JSON.stringify(entry)); };
  const confirmed = confirmChecks(project, { tier: 'full' });
  let flow = workflowStatus(repo, CHANGE);
  quiet(confirmed.suggestion, actionOf(flow, 'run', 'start', '--baseline'));
  // The command remains allowed, but unfinished packages are the author's
  // current work, not a reason to jump ahead to a run or confirmation.
  assert.equal(flow.continuation.reason, 'eval_authoring');
  assert.equal(flow.suggestion, null);
  // A trial runs every structurally valid package, that one among them, and says so.
  assert.deepEqual(actionOf(flow, 'run', 'start', '--trial').host_env, { declared: ['API_TOKEN'], without_default: ['API_TOKEN'], declared_in: inTask(['API_TOKEN']),
    message: 'The packages declare host variables in task.toml: API_TOKEN. Harbor gets only the ones the user allowed, so the command is given `--allow-env NAME[,NAME]` with the names the user allowed, or `--yes` when the user allowed all of them, and neither otherwise. API_TOKEN has no default, so a run that leaves it out is refused.' });
  refusedBeforeRun(project, { trial: true }, 'host_env_withheld');
  // The baseline and the loop's runs are given no allowance, and run: nothing they start declares a variable.
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, { [`${FAILURE}/c1`]: 'fail' }) });
  assert.deepEqual([base.execution_status, base.is_baseline, base.host_env], ['completed', true, none]);
  const started = startLoop(repo, CHANGE);
  flow = workflowStatus(repo, CHANGE);
  quiet(started.suggestion, loopStatus(repo, CHANGE).suggestion, flow.suggestion);
  const head = startRun(repo, CHANGE);
  assert.deepEqual([head.execution_status, head.host_env], ['completed', none]);
});

// --- Host variables a package's own Compose file names ---

// Harbor runs Compose with its own environment, and Compose fills from it
// every variable a file it reads names, whatever task.toml declares for
// Harbor to resolve. The fake Harbor runs no Compose, so these tests look
// at the environment the Harbor process itself was started with: a
// variable that is not there cannot reach a container.
const IN_COMPOSE = 'environment/docker-compose.yaml';
const inCompose = (names) => Object.fromEntries(names.map((name) => [name, [IN_COMPOSE]]));

// A project whose FAILURE package has the Compose file `compose` makes of the
// one it had and the task.toml `task` makes of its own, with other files of
// the package in `files` (paths from its folder), on a machine that holds
// `held`; a name given as undefined is one it does not hold. `ready` goes
// to readyProject with the rest. Nothing is proved yet.
function composeProject(t, compose, held = {}, { task = (text) => text, files = {}, ready = {} } = {}) {
  const project = readyProject(t, { check: false, confirm: false, ...ready });
  const directory = path.join(project.root, 'evals', FAILURE);
  const rewrite = (file, write) => writeFileSync(file, write(readFileSync(file, 'utf8')));
  rewrite(path.join(directory, 'task.toml'), task);
  rewrite(path.join(directory, 'environment/docker-compose.yaml'), compose);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), text);
  }
  commit(project.repo, 'Name host variables in the Compose file');
  const put = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  const saved = Object.fromEntries(Object.keys(held).map((key) => [key, process.env[key]]));
  put(held);
  t.after(() => put(saved));
  return project;
}

// Makes every Harbor call of the FAILURE package say which of `names` were
// in its environment (held) and what it held under each (values, null for
// none), which agent it ran and whether it was told not to ask. Returns
// what they said.
function harborEnvironment(t, names) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-held-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const seen = path.join(directory, 'seen.jsonl');
  harborThen(t, `if (argv[argv.indexOf('-p') + 1].endsWith(${JSON.stringify(FAILURE)})) appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ agent: argv[argv.indexOf('-a') + 1], yes: argv.includes('--yes'), held: ${JSON.stringify(names)}.filter((name) => process.env[name] !== undefined), values: Object.fromEntries(${JSON.stringify(names)}.map((name) => [name, process.env[name] ?? null])) }) + '\\n');`);
  return () => (existsSync(seen) ? readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
}

// The services of the sealed Compose file a package starts with, and more.
const withMain = (lines) => (text) => {
  assert.ok(text.includes('  main:\n'), text);
  return `${text.trimEnd()}\n${lines.map((line) => `    ${line}\n`).join('')}`;
};

test('a host variable only the package\'s Compose file names stays out of Harbor\'s environment without the user\'s consent and reaches it with --allow-env, in eval check and in a run', (t) => {
  // Every way Compose takes a value from the host: a plain variable, one
  // with a default, one inside the braces of another, a name alone, a
  // config filled from the environment, and a value and a bare name of an
  // env file a service reads. task.toml declares nothing.
  const held = { COMPOSE_SECRET: 'synthetic-secret', COMPOSE_REGION: 'synthetic-region', NESTED_SECRET: 'synthetic-nested', PASSED_ALONE: 'synthetic-alone',
    CONFIG_SECRET: 'synthetic-config', FILE_SECRET: 'synthetic-file', FILE_ALONE: 'synthetic-file-alone' };
  const names = Object.keys(held).sort();
  const project = composeProject(t, (text) => `${withMain(['environment:', '  TOKEN: ${COMPOSE_SECRET}', '  REGION: ${COMPOSE_REGION:-eu-west}', '  NESTED: ${COMPOSE_REGION:+${NESTED_SECRET}}', '  PASSED_ALONE:', '  PRICE: $$5 # ${COMMENTED}',
    'env_file:', '  - service.env'])(text)}configs:\n  settings:\n    environment: CONFIG_SECRET\n`, held, { files: { 'environment/service.env': 'FROM_FILE=${FILE_SECRET}\nFILE_ALONE\n' } });
  const { repo } = project;
  assert.equal(process.env.COMMENTED, undefined);
  const calls = harborEnvironment(t, names);
  const since = (from) => calls().slice(from);
  // eval check: its fixtures and its probe get none of them, Harbor is not left to ask, and the proof goes on.
  const none = { mode: 'none', names: [], declared: names, withheld: names, declared_in: inCompose(names) };
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, none);
  assert.deepEqual([...new Set(calls().map((call) => call.agent))].sort(), ['genesis_fixture:FixtureAgent', 'nop']);
  for (const call of calls()) assert.deepEqual([call.yes, call.held], [true, []], JSON.stringify(call));
  // Allowed by name, that one alone reaches Harbor, and so Compose.
  let from = calls().length;
  const allowed = checkEval(repo, CHANGE, { allowEnv: 'COMPOSE_SECRET', case: [FAILURE] });
  assert.deepEqual(allowed.host_env, { mode: 'listed', names: ['COMPOSE_SECRET'], declared: names, withheld: names.filter((name) => name !== 'COMPOSE_SECRET'), declared_in: inCompose(names) });
  assert.ok(since(from).length > 0);
  for (const call of since(from)) assert.deepEqual(call.held, ['COMPOSE_SECRET'], JSON.stringify(call));
  // A suggested run names them and where they are declared, and carries no allowance.
  const confirmed = confirmChecks(project);
  const note = confirmed.suggestion.host_env;
  assert.deepEqual([note.declared, note.without_default, note.declared_in], [names, [], inCompose(names)]);
  for (const part of [`The packages declare host variables in ${IN_COMPOSE}: ${names.join(', ')}.`, '`--allow-env NAME[,NAME]`', 'is empty or unset in the container when left out']) assert.ok(note.message.includes(part), note.message);
  carriesNone(confirmed.suggestion.command);
  // A run: none without consent, the named ones with --allow-env, all with --yes; the record says which and where.
  from = calls().length;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([base.execution_status, base.is_baseline, base.host_env], ['completed', true, none]);
  assert.deepEqual(readJSON(path.join(base.directory, 'run.json')).host_env, none);
  assert.deepEqual(since(from).map((call) => [call.agent, call.yes, call.held]), [[AGENT, true, []]]);
  startLoop(repo, CHANGE);
  changeCode(repo, BEFORE, 'first attempt');
  from = calls().length;
  const listed = startRun(repo, CHANGE, { allowEnv: 'COMPOSE_SECRET,FILE_SECRET' });
  assert.deepEqual(listed.host_env, { mode: 'listed', names: ['COMPOSE_SECRET', 'FILE_SECRET'], declared: names, withheld: names.filter((name) => !['COMPOSE_SECRET', 'FILE_SECRET'].includes(name)), declared_in: inCompose(names) });
  assert.deepEqual(since(from).map((call) => call.held), [['COMPOSE_SECRET', 'FILE_SECRET']]);
  from = calls().length;
  const all = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--yes']);
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(all.json.host_env, { mode: 'all', names, declared: names, withheld: [], declared_in: inCompose(names) });
  assert.deepEqual(since(from).map((call) => call.held), [names]);
});

test('a host variable the Compose file names as ${NAME:?message} is refused before Harbor starts when the user did not allow it or the machine does not hold it', (t) => {
  const project = composeProject(t, withMain(['environment:', '  TOKEN: ${REQUIRED_SECRET:?set the token}', '  REGION: ${PLAIN_REGION}']), { REQUIRED_SECRET: 'synthetic-secret', PLAIN_REGION: 'synthetic-region' });
  const { repo } = project;
  const names = ['PLAIN_REGION', 'REQUIRED_SECRET'];
  const calls = harborEnvironment(t, names);
  // Left out, Compose would stop for it: the gap names the variable, its package, the file and the two ways on.
  const unresolved = [{ name: 'REQUIRED_SECRET', cases: [FAILURE] }];
  const gap = refusedCheck(project, {}, 'host_env_withheld');
  assertGapShape(gap, { owner: 'agent', layer: 'package', kind: 'artifact', variables: unresolved, cases: [FAILURE],
    host_env: { mode: 'none', names: [], declared: names, withheld: names, declared_in: inCompose(names) } });
  for (const part of [`REQUIRED_SECRET in ${IN_COMPOSE} (${FAILURE})`, '`${NAME:?message}`', 'Compose stops', 'There are two ways on', '--allow-env NAME[,NAME]', 'nothing was started']) assert.ok(gap.message.includes(part), gap.message);
  // The plain form beside it is no refusal: allowing it changes nothing.
  assert.ok(!gap.message.includes('PLAIN_REGION'), gap.message);
  assert.deepEqual(refusedCheck(project, { allowEnv: 'PLAIN_REGION' }, 'host_env_withheld').variables, unresolved);
  assert.deepEqual(calls(), []);
  // Allowed, it reaches Harbor, and the plain one stays out.
  const checked = checkEval(repo, CHANGE, { allowEnv: 'REQUIRED_SECRET' });
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'listed', names: ['REQUIRED_SECRET'], declared: names, withheld: ['PLAIN_REGION'], declared_in: inCompose(names) });
  assert.ok(calls().length > 0);
  for (const call of calls()) assert.deepEqual([call.yes, call.held], [true, ['REQUIRED_SECRET']], JSON.stringify(call));
  // A suggested run says a run cannot leave it out.
  const confirmed = confirmChecks(project);
  assert.deepEqual(confirmed.suggestion.host_env.without_default, ['REQUIRED_SECRET']);
  assert.ok(confirmed.suggestion.host_env.message.includes('REQUIRED_SECRET has no default, so a run that leaves it out is refused'), confirmed.suggestion.host_env.message);
  // A run is refused the same way, and one the user allowed that is not set too.
  const expect = writeExpectations(repo, EXPECT);
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect }, 'host_env_withheld').variables, unresolved);
  delete process.env.REQUIRED_SECRET;
  const unset = refusedBeforeRun(project, { baseline: true, expect, allowEnv: 'REQUIRED_SECRET' }, 'host_env_unset');
  assertGapShape(unset, { owner: 'user', layer: 'machine', kind: 'technical', variables: unresolved, cases: [FAILURE] });
  assert.ok(unset.message.includes('Compose for a variable its file names as `${NAME:?message}`'), unset.message);
  process.env.REQUIRED_SECRET = 'synthetic-secret';
  const base = startRun(repo, CHANGE, { baseline: true, expect, allowEnv: 'REQUIRED_SECRET' });
  assert.deepEqual([base.execution_status, base.host_env.withheld], ['completed', ['PLAIN_REGION']]);
});

test('a name task.toml gives Compose a value for, and one Genesis or Harbor sets, is not withheld on the Compose file\'s account, and a name both files declare says so', (t) => {
  // task.toml gives Compose FIXED and MAPPED itself, so the host's values of
  // those two are not what Compose reads; MAPPED takes SOURCE_KEY from the
  // host, which task.toml declares. BOTH_KEY is declared by task.toml for the
  // verifier and named by the Compose file.
  const held = { FIXED: 'host-fixed', MAPPED: 'host-mapped', SOURCE_KEY: 'synthetic-source', BOTH_KEY: 'synthetic-both', ONLY_COMPOSE: 'synthetic-only' };
  const project = composeProject(t, withMain(['environment:', '  A: ${FIXED}', '  B: ${MAPPED}', '  C: ${BOTH_KEY}', '  D: ${ONLY_COMPOSE:-}', '  E: ${HOME}', '  F: ${GENESIS_EDD_HARNESS}', '  G: ${CONTEXT_DIR}', '  H: ${MAIN_IMAGE_NAME}']), held,
    { task: (text) => `${text}\n[environment.env]\nFIXED = "literal"\nMAPPED = "\${SOURCE_KEY:-}"\n\n[verifier.env]\nBOTH = "\${BOTH_KEY:-}"\n` });
  const { repo } = project;
  const watched = [...Object.keys(held), 'HOME'].sort();
  const calls = harborEnvironment(t, watched);
  const declared = ['BOTH_KEY', 'ONLY_COMPOSE', 'SOURCE_KEY'];
  const where = { BOTH_KEY: ['task.toml', IN_COMPOSE], ONLY_COMPOSE: [IN_COMPOSE], SOURCE_KEY: ['task.toml'] };
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'none', names: [], declared, withheld: declared, declared_in: where });
  // What task.toml sets for Compose and what the machine sets for itself stay in Harbor's environment.
  assert.ok(calls().length > 0);
  for (const call of calls()) assert.deepEqual(call.held, ['FIXED', 'HOME', 'MAPPED'], JSON.stringify(call));
  const from = calls().length;
  const allowed = checkEval(repo, CHANGE, { allowEnv: 'BOTH_KEY', case: [FAILURE] });
  assert.deepEqual(allowed.host_env, { mode: 'listed', names: ['BOTH_KEY'], declared, withheld: ['ONLY_COMPOSE', 'SOURCE_KEY'], declared_in: where });
  for (const call of calls().slice(from)) assert.deepEqual(call.held, ['BOTH_KEY', 'FIXED', 'HOME', 'MAPPED'], JSON.stringify(call));
  // The note of a suggested run names each place with its names.
  const note = confirmChecks(project).suggestion.host_env;
  assert.deepEqual([note.declared, note.declared_in], [declared, where]);
  assert.ok(note.message.startsWith(`The packages declare host variables in task.toml (BOTH_KEY, SOURCE_KEY) and in ${IN_COMPOSE} (BOTH_KEY, ONLY_COMPOSE).`), note.message);
});

// The other ways a host variable reaches Compose than through the package's
// own environment/docker-compose.yaml. Each names SOME_SECRET where the
// record says (`where`), and nothing else of the package asks for it.
const SEPARATE_VERIFIER = (text) => {
  assert.ok(text.includes('environment_mode = "shared"'), text);
  return text.replace('environment_mode = "shared"', 'environment_mode = "separate"');
};
const OTHER_WAYS = {
  // Compose reads the .env of its project directory, the package's
  // environment/ folder, for the variables the host does not hold, and
  // fills the values of that file from the host.
  'the .env of environment/, whose values Compose fills from the host': {
    compose: withMain(['environment:', '  TOKEN: ${TOKEN}']), files: { 'environment/.env': 'TOKEN=${SOME_SECRET}\n' },
    where: { SOME_SECRET: ['environment/.env'], TOKEN: [IN_COMPOSE] } },
  // ENV_FILE is left out too, so Compose reads the file its default names.
  'an env file whose path names a variable with a default': {
    compose: withMain(['env_file:', '  - ${ENV_FILE:-./app.env}']), files: { 'environment/app.env': 'FROM_FILE=${SOME_SECRET}\n' },
    where: inCompose(['ENV_FILE', 'SOME_SECRET']) },
  // Harbor resolves only a whole-value template, and writes every value of
  // the table as it stands into a Compose file of its own, which Compose fills.
  'a value of [environment.env] that holds the variable inside a longer text': {
    task: (text) => `${text}\n[environment.env]\nAPP_TOKEN = "Bearer \${SOME_SECRET}"\n`, where: inTask(['SOME_SECRET']) },
  'the default of a whole-value template of [environment.env], which Compose fills when the template\'s own variable is left out': {
    task: (text) => `${text}\n[environment.env]\nAPP_TOKEN = "\${APP_TOKEN:-$SOME_SECRET}"\n`, where: inTask(['APP_TOKEN', 'SOME_SECRET']) },
  // Harbor builds such a verifier's containers from tests/, with the same environment for Compose.
  'the Compose file of a verifier with an environment of its own, tests/docker-compose.yaml': {
    task: SEPARATE_VERIFIER, files: { 'tests/docker-compose.yaml': 'services:\n  main:\n    build:\n      context: .\n    network_mode: none\n    environment:\n      A: ${SOME_SECRET}\n' },
    where: { SOME_SECRET: ['tests/docker-compose.yaml'] } },
  // [verifier.environment] is that verifier's whole environment table. With
  // no env of its own, its Compose call reads the host's value for the same
  // environment/docker-compose.yaml, whatever [environment.env] gives the agent's.
  'a name [environment.env] gives a value for, in the Compose call of a verifier whose own environment table gives none': {
    compose: withMain(['environment:', '  TOKEN: ${SOME_SECRET}']),
    task: (text) => `${text.replace('environment_mode = "shared"\n', '')}\n[environment.env]\nSOME_SECRET = "stand-in"\n\n[verifier.environment]\ncpus = 1\n`, where: inCompose(['SOME_SECRET']) },
};
for (const [way, given] of Object.entries(OTHER_WAYS)) {
  test(`a host variable stays out of Harbor's environment without the user's consent, and reaches it with --allow-env, when Compose reads it through ${way}`, (t) => {
    const project = composeProject(t, given.compose ?? ((text) => text), { SOME_SECRET: 'synthetic-secret' }, { task: given.task, files: given.files });
    const { repo } = project;
    const calls = harborEnvironment(t, ['SOME_SECRET']);
    const declared = Object.keys(given.where).sort();
    // The package is proved, not turned away: it is declared, withheld and recorded, and no Harbor call holds it.
    const checked = checkEval(repo, CHANGE);
    assert.ok(checked.cases.some((entry) => entry.case === FAILURE), JSON.stringify(checked.skipped));
    assert.deepEqual(checked.host_env, { mode: 'none', names: [], declared, withheld: declared, declared_in: given.where });
    assert.ok(calls().length > 0);
    for (const call of calls()) assert.deepEqual([call.yes, call.held], [true, []], JSON.stringify(call));
    // Allowed by name, it reaches Harbor, and so Compose.
    const from = calls().length;
    const allowed = checkEval(repo, CHANGE, { allowEnv: 'SOME_SECRET', case: [FAILURE] });
    assert.deepEqual([allowed.host_env.names, allowed.host_env.withheld], [['SOME_SECRET'], declared.filter((name) => name !== 'SOME_SECRET')]);
    assert.ok(calls().length > from);
    for (const call of calls().slice(from)) assert.deepEqual(call.held, ['SOME_SECRET'], JSON.stringify(call));
  });
}

test('Compose stops only where it takes the form: an empty value under ${NAME:?message}, a secret a service mounts, and a branch it reaches are refused before Harbor starts, and nothing else is', (t) => {
  // REQUIRED_SECRET must hold something and LOOSE_SECRET must be set;
  // FEATURE_KEY is asked for only where FEATURE holds something; main
  // mounts a secret filled from SECRET_SOURCE, and no service mounts the
  // one filled from SPARE_SOURCE.
  const held = { REQUIRED_SECRET: '', LOOSE_SECRET: '', FEATURE: 'on', FEATURE_KEY: 'synthetic-key', SECRET_SOURCE: 'synthetic-secret', SPARE_SOURCE: 'synthetic-spare' };
  const project = composeProject(t, (text) => `${withMain(['environment:', '  TOKEN: ${REQUIRED_SECRET:?set the token}', '  LOOSE: ${LOOSE_SECRET?set it}', '  KEY: ${FEATURE:+${FEATURE_KEY:?set the key when FEATURE is on}}',
    'secrets:', '  - token'])(text)}secrets:\n  token:\n    environment: SECRET_SOURCE\n  spare:\n    environment: SPARE_SOURCE\n`, held);
  const { repo } = project;
  const names = Object.keys(held).sort();
  const calls = harborEnvironment(t, names);
  const stopsFor = (...list) => list.map((name) => ({ name, cases: [FAILURE] }));
  const needed = ['LOOSE_SECRET', 'REQUIRED_SECRET', 'SECRET_SOURCE'];
  // Nothing allowed: Compose would stop for the two forms it reaches and for the mounted secret. FEATURE is left
  // out, so its branch is not taken and FEATURE_KEY is not asked for; nothing mounts the spare secret.
  const withheld = refusedCheck(project, {}, 'host_env_withheld');
  assert.deepEqual(withheld.variables, stopsFor(...needed));
  for (const part of [`SECRET_SOURCE in ${IN_COMPOSE} (${FAILURE})`, 'filling a secret or a config a service mounts', 'Compose stops']) assert.ok(withheld.message.includes(part), withheld.message);
  // Allowed, the one Compose wants a value under is refused while the machine holds it empty; the form without a colon takes an empty one.
  const unset = refusedCheck(project, { allowEnv: needed.join(',') }, 'host_env_unset');
  assert.deepEqual(unset.variables, stopsFor('REQUIRED_SECRET'));
  assert.ok(unset.message.includes('asks for a value that is not empty'), unset.message);
  process.env.REQUIRED_SECRET = 'synthetic-required';
  // With FEATURE passed, Compose takes its branch and stops for the key that is left out.
  assert.deepEqual(refusedCheck(project, { allowEnv: [...needed, 'FEATURE'].join(',') }, 'host_env_withheld').variables, stopsFor('FEATURE_KEY'));
  assert.deepEqual(calls(), []);
  // Without it the proof goes on, and the three others stay out of Harbor's environment.
  const checked = checkEval(repo, CHANGE, { allowEnv: needed.join(',') });
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'listed', names: needed, declared: names, withheld: ['FEATURE', 'FEATURE_KEY', 'SPARE_SOURCE'], declared_in: inCompose(names) });
  assert.ok(calls().length > 0);
  for (const call of calls()) assert.deepEqual(call.held, needed, JSON.stringify(call));
  // A suggested run names the ones a run with no allowance cannot leave out.
  assert.deepEqual(confirmChecks(project).suggestion.host_env.without_default, needed);
});

test('a declared host variable that Harbor and Docker themselves run with is neither left out of Harbor\'s environment nor passed unasked: the command is refused before Harbor starts, and the user\'s allowance lets it run', (t) => {
  // The machine holds PATH and no NO_PROXY: leaving out a variable it does not hold changes nothing for the tools.
  const project = composeProject(t, withMain(['environment:', '  PATH: /opt/tools/bin:${PATH}', '  PROXY: ${NO_PROXY:-}']), { NO_PROXY: undefined });
  const { repo } = project;
  const names = ['NO_PROXY', 'PATH'];
  const calls = harborEnvironment(t, names);
  const gap = refusedCheck(project, {}, 'host_env_in_use');
  assertGapShape(gap, { owner: 'agent', layer: 'package', kind: 'artifact', variables: [{ name: 'PATH', cases: [FAILURE] }], cases: [FAILURE],
    host_env: { mode: 'none', names: [], declared: names, withheld: names, declared_in: inCompose(names) } });
  for (const part of [`PATH in ${IN_COMPOSE} (${FAILURE})`, 'Harbor and Docker themselves run with', 'without PATH it finds neither', 'There are two ways on', '--allow-env NAME[,NAME]', 'the package stops naming it', 'nothing was started']) assert.ok(gap.message.includes(part), gap.message);
  assert.ok(!gap.message.includes('NO_PROXY'), gap.message);
  assert.deepEqual(calls(), []);
  // Allowed, Harbor starts with the PATH it finds Docker with, and the record says it was passed.
  const checked = checkEval(repo, CHANGE, { allowEnv: 'PATH' });
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'listed', names: ['PATH'], declared: names, withheld: ['NO_PROXY'], declared_in: inCompose(names) });
  assert.ok(calls().length > 0);
  for (const call of calls()) assert.deepEqual(call.held, ['PATH'], JSON.stringify(call));
  // A run is refused the same way, and names every such variable the machine holds.
  confirmChecks(project);
  const expect = writeExpectations(repo, EXPECT);
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect }, 'host_env_in_use').variables, [{ name: 'PATH', cases: [FAILURE] }]);
  process.env.NO_PROXY = 'localhost';
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect }, 'host_env_in_use').variables, [{ name: 'NO_PROXY', cases: [FAILURE] }, { name: 'PATH', cases: [FAILURE] }]);
  assert.deepEqual(refusedBeforeRun(project, { baseline: true, expect, allowEnv: 'PATH' }, 'host_env_in_use').variables, [{ name: 'NO_PROXY', cases: [FAILURE] }]);
  const base = startRun(repo, CHANGE, { baseline: true, expect, yes: true });
  assert.deepEqual([base.execution_status, base.host_env], ['completed', { mode: 'all', names, declared: names, withheld: [], declared_in: inCompose(names) }]);
  // Inside a loop the gap is the user's, counts as no run, and names a changed package as what ends the loop.
  startLoop(repo, CHANGE);
  changeCode(repo, BEFORE, 'first attempt');
  const inside = refusedBeforeRun(project, { allowEnv: 'NO_PROXY' }, 'host_env_in_use');
  assertGapShape(inside, { owner: 'user', layer: 'package', kind: 'artifact', variables: [{ name: 'PATH', cases: [FAILURE] }], cases: [FAILURE] });
  assert.equal(loopStatus(repo, CHANGE).loop.used.iterations, 0);
  for (const part of ['The way on inside this loop is the user\'s allowance: `--allow-env NAME[,NAME]`', 'the loop ends (packages_changed)']) assert.ok(inside.message.includes(part), inside.message);
  assert.ok(!inside.message.includes('There are two ways on'), inside.message);
});

test('Harbor gets the user\'s PYTHONPATH and the machine\'s COMPOSE_ENV_FILES only with the user\'s allowance, and the record says what it was given', (t) => {
  // Genesis sets PYTHONPATH for Harbor, with the modules a run loads, and
  // puts the entries the CLI was called with after them. COMPOSE_ENV_FILES
  // names files Compose would take variables from in place of the .env of
  // the package's own folder.
  const entry = path.join(os.tmpdir(), 'synthetic-user-modules');
  const files = path.join(os.tmpdir(), 'synthetic-user.env');
  const project = composeProject(t, withMain(['environment:', '  MODULES: ${PYTHONPATH}']), { PYTHONPATH: entry, COMPOSE_ENV_FILES: files });
  const { repo } = project;
  const calls = harborEnvironment(t, ['PYTHONPATH', 'COMPOSE_ENV_FILES']);
  const entries = (call) => call.values.PYTHONPATH.split(path.delimiter);
  // Left out, Harbor still has the modules Genesis gives it, without the user's entries, and no COMPOSE_ENV_FILES.
  const checked = checkEval(repo, CHANGE);
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  assert.deepEqual(checked.host_env, { mode: 'none', names: [], declared: ['PYTHONPATH'], withheld: ['PYTHONPATH'], declared_in: inCompose(['PYTHONPATH']) });
  assert.ok(calls().length > 0);
  for (const call of calls()) assert.deepEqual([entries(call).includes(entry), entries(call).length > 0, call.values.COMPOSE_ENV_FILES], [false, true, null], JSON.stringify(call));
  // Each is passed when the user names it; --yes passes what a package declares, which COMPOSE_ENV_FILES is not here.
  for (const [options, modules, given] of [[{ allowEnv: 'PYTHONPATH' }, true, null], [{ allowEnv: 'COMPOSE_ENV_FILES' }, false, files], [{ yes: true }, true, null]]) {
    const from = calls().length;
    const again = checkEval(repo, CHANGE, { ...options, case: [FAILURE] });
    assert.deepEqual(again.host_env.withheld, modules ? [] : ['PYTHONPATH'], JSON.stringify(options));
    assert.ok(calls().length > from);
    for (const call of calls().slice(from)) assert.deepEqual([entries(call).includes(entry), call.values.COMPOSE_ENV_FILES], [modules, given], JSON.stringify([options, call]));
  }
});

test('a run in which a package with a live dependency went without a host variable only a file Compose fills names says so, and where such a name is declared', (t) => {
  const project = composeProject(t, withMain(['environment:', '  MODEL_API_KEY: ${MODEL_API_KEY:-}']), { MODEL_API_KEY: 'synthetic-key' }, { ready: { live: [FAILURE] } });
  const { repo } = project;
  assert.equal(checkEval(repo, CHANGE).passed, true);
  confirmChecks(project, { attempts: 1 });
  // A live package whose Compose file names the key is refused without it, as one whose task.toml does.
  assert.throws(() => startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) }), (error) => error.gaps?.[0]?.code === 'live_env_withheld');
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT), withoutEnv: 'MODEL_API_KEY' });
  assert.deepEqual([base.execution_status, base.host_env.declared_in, base.live_withheld], ['completed', inCompose(['MODEL_API_KEY']), [{ case: FAILURE, names: ['MODEL_API_KEY'] }]]);
  const warning = base.warnings.find((entry) => entry.includes('MODEL_API_KEY')) ?? '';
  for (const part of ['chose to run without (--without-env)', `${FAILURE} (MODEL_API_KEY)`, 'cannot be accepted']) assert.ok(warning.includes(part), warning);
});

test('the reader of a Compose file\'s host variables takes a build argument and an env file line by name alone, follows include and extends, reads a file it cannot parse as text, and leaves out a comment and an escaped dollar sign', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-compose-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const environment = path.join(directory, 'environment');
  mkdirSync(environment, { recursive: true });
  const read = (compose, task = '') => {
    writeFileSync(path.join(directory, 'task.toml'), task);
    writeFileSync(path.join(environment, 'docker-compose.yaml'), compose);
    return composeHostVariables(directory, directory);
  };
  const named = (...names) => names.map((name) => ({ name, required: false }));
  // No Compose file names nothing.
  assert.deepEqual(composeHostVariables(directory, directory), []);
  // Build arguments without a value, as a list and as a mapping; one with a value names what its value names.
  assert.deepEqual(read('services:\n  main:\n    build:\n      context: .\n      args:\n        - LISTED_ARG\n        - SET_ARG=${ARG_SOURCE}\n  side:\n    build:\n      context: .\n      args:\n        MAPPED_ARG:\n        FIXED_ARG: "1"\n'),
    named('ARG_SOURCE', 'LISTED_ARG', 'MAPPED_ARG'));
  // An env file: a value's variable, a bare name, an exported bare name; a file that is not there is skipped.
  writeFileSync(path.join(environment, 'service.env'), '# NOTE=1\nA=${FILE_VALUE}\nBARE_NAME\nexport EXPORTED_NAME\nB=plain\n');
  assert.deepEqual(read('services:\n  main:\n    image: synthetic\n    env_file:\n      - service.env\n      - path: missing.env\n        required: false\n'), named('BARE_NAME', 'EXPORTED_NAME', 'FILE_VALUE'));
  // A comment names nothing, $$ is a dollar sign, and both required forms are told from the others.
  assert.deepEqual(read('services:\n  main:\n    image: synthetic\n    # ${COMMENTED}\n    environment:\n      A: $${ESCAPED}\n      B: ${NEEDED:?set it}\n      C: ${ALSO_NEEDED?set it}\n      D: ${OUTER:-${INNER:?set it}}\n      E: ${WITH_DEFAULT-word}\n'),
    [{ name: 'ALSO_NEEDED', required: true }, { name: 'INNER', required: true }, { name: 'NEEDED', required: true }, { name: 'OUTER', required: false }, { name: 'WITH_DEFAULT', required: false }]);
  // What Genesis and Harbor set, HOME, what Harbor sets for this package, and what task.toml gives Compose a value for.
  assert.deepEqual(read('services:\n  main:\n    image: ${PREBUILT_IMAGE_NAME}\n    cpus: ${CPUS}\n    environment:\n      A: ${GENESIS_EDD_REPO}${GENESIS_EDD_HARNESS}${HOME}${CONTEXT_DIR}${MAIN_IMAGE_NAME}\n      B: ${GIVEN:?by task.toml}\n      C: ${MEMORY}\n',
    '[environment]\ncpus = 2\ndocker_image = "synthetic:1"\n\n[environment.env]\nGIVEN = "value"\n'), named('MEMORY'));
  // A file it takes in with include or extends is read too, and the files that one takes in, each from its own folder.
  mkdirSync(path.join(directory, 'shared/deeper'), { recursive: true });
  writeFileSync(path.join(directory, 'shared/base.yaml'), 'include:\n  - path: deeper/more.yaml\nservices:\n  helper:\n    image: synthetic\n    environment:\n      A: ${INCLUDED_NAME}\n');
  writeFileSync(path.join(directory, 'shared/deeper/more.yaml'), 'include:\n  - ../base.yaml\nservices:\n  deeper:\n    image: synthetic\n    environment:\n      - DEEPER_ALONE\n');
  writeFileSync(path.join(directory, 'shared/parent.yaml'), 'services:\n  parent:\n    image: synthetic\n    environment:\n      A: ${EXTENDED_NAME:?set it}\n');
  assert.deepEqual(read('include:\n  - ../shared/base.yaml\n  - ${ELSEWHERE}/unknown.yaml\nservices:\n  main:\n    extends:\n      file: ../shared/parent.yaml\n      service: parent\n'),
    [{ name: 'DEEPER_ALONE', required: false }, { name: 'ELSEWHERE', required: false }, { name: 'EXTENDED_NAME', required: true }, { name: 'INCLUDED_NAME', required: false }]);
  // The project name Harbor passes Compose is no host variable, whatever the form.
  assert.deepEqual(read('services:\n  main:\n    image: synthetic\n    environment:\n      A: ${COMPOSE_PROJECT_NAME:?the project has a name}\n'), []);
  // The .env of the folder: its values name host variables, and a name it gives a value is set where the host leaves it out,
  // so Compose does not stop for it; a value in single quotes is taken as it stands.
  writeFileSync(path.join(environment, '.env'), 'FROM_DOTENV=${DOTENV_SOURCE:-word}\nQUOTED=\'${NOT_FILLED:?never read}\'\n# NOTE=${COMMENTED:?x}\n');
  assert.deepEqual(read('services:\n  main:\n    image: synthetic\n    environment:\n      A: ${FROM_DOTENV:?given by .env}\n      B: ${NOT_IN_DOTENV:?set it}\n'),
    [{ name: 'COMMENTED', required: false }, { name: 'DOTENV_SOURCE', required: false }, { name: 'FROM_DOTENV', required: false }, { name: 'NOT_FILLED', required: false }, { name: 'NOT_IN_DOTENV', required: true }]);
  rmSync(path.join(environment, '.env'));
  // Where each is named, and what Compose stops for as the host is: a form in a branch it does not take is not read.
  const demands = (compose) => { read(compose); return composeDemands(directory, directory); };
  const branches = demands('services:\n  main:\n    image: synthetic\n    environment:\n      A: ${OUTER:-${INNER:?set it}}\n      B: ${FEATURE:+${FEATURE_KEY:?set it}}\n      C: ${STRICT:?value}${LOOSE?set}\n');
  assert.deepEqual(branches.variables.map((entry) => [entry.name, entry.in, entry.needs]), [['FEATURE', [IN_COMPOSE], []], ['FEATURE_KEY', [IN_COMPOSE], []], ['INNER', [IN_COMPOSE], [IN_COMPOSE]],
    ['LOOSE', [IN_COMPOSE], [IN_COMPOSE]], ['OUTER', [IN_COMPOSE], []], ['STRICT', [IN_COMPOSE], [IN_COMPOSE]]]);
  const stopped = (state) => branches.stops((name) => state[name]).map((entry) => entry.name);
  assert.deepEqual(stopped({}), ['INNER', 'LOOSE', 'STRICT']);
  assert.deepEqual(stopped({ OUTER: null, FEATURE: null, STRICT: '', LOOSE: '' }), ['FEATURE_KEY', 'STRICT']);
  assert.deepEqual(stopped({ OUTER: '', FEATURE: '', INNER: null, STRICT: null, LOOSE: null }), []);
  // A file the YAML parser cannot read is read as text, so that it is not taken to name nothing.
  assert.deepEqual(read('services:\n  main:\n    environment:\n      A: ${TEXT_NAMED}\n     B: [${TEXT_REQUIRED:?x}\n'), [{ name: 'TEXT_NAMED', required: false }, { name: 'TEXT_REQUIRED', required: true }]);
});

// Harbor loads a .env.local of its working directory into its environment,
// so a variable the user withheld would come back from that file, and every
// other key of it with it.
test('every Harbor call starts in a folder made for it that holds no .env.local, wherever the CLI was called, and every path it is given is absolute', (t) => {
  const project = readyProject(t, { check: false, confirm: false });
  const { tools } = project;
  const repo = realpathSync(project.repo);
  const file = path.join(project.root, 'evals', FAILURE, 'task.toml');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n[environment.env]\nAPI_TOKEN = "\${API_TOKEN:-none}"\nREGION = "\${REGION:-eu-west}"\n`);
  // The file a web project keeps beside its code, with a variable the package declares and one it does not.
  writeFileSync(path.join(repo, '.env.local'), 'REGION=from-env-local\nOTHER=from-env-local\n');
  commit(repo, 'Ask the host for two variables, beside a .env.local');
  // The CLI is called from the project, with a Harbor command and a Python path given from there.
  const from = process.cwd();
  const saved = { harbor: process.env.GENESIS_EDD_HARBOR, python: process.env.PYTHONPATH, path: process.env.PATH };
  process.chdir(repo);
  t.after(() => {
    process.chdir(from);
    process.env.GENESIS_EDD_HARBOR = saved.harbor;
    process.env.PATH = saved.path;
    if (saved.python === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = saved.python;
  });
  // The command has a name of its own, so that nothing else on PATH answers to it.
  const command = path.join(tools.directory, 'fake-harbor-by-path');
  writeFileSync(command, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_HARBOR)} "$@"\n`);
  chmodSync(command, 0o755);
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([path.relative(repo, command)]);
  process.env.PYTHONPATH = ['lib', path.join(tools.directory, 'modules')].join(path.delimiter);
  const before = tools.calls().length;
  const checked = checkEval(repo, CHANGE, { allowEnv: 'API_TOKEN' });
  assert.equal(checked.passed, true, JSON.stringify(checked, null, 2));
  confirmChecks(project);
  // The same command found by its name, through an entry of PATH given from the project.
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([path.basename(command)]);
  process.env.PATH = [process.env.PATH, path.relative(repo, tools.directory)].join(path.delimiter);
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT), allowEnv: 'API_TOKEN' });
  assert.deepEqual([base.execution_status, base.host_env], ['completed', { mode: 'listed', names: ['API_TOKEN'], declared: ['API_TOKEN', 'REGION'], withheld: ['REGION'], declared_in: inTask(['API_TOKEN', 'REGION']) }]);
  const calls = tools.calls().slice(before);
  const agentOf = (call) => call.argv[call.argv.indexOf('-a') + 1];
  // The version probe, the fixtures and the empty-run probe of eval check, and the run.
  const kinds = new Set(calls.map((call) => (call.argv[0] === 'run' ? agentOf(call) : call.argv[0])));
  assert.deepEqual([...kinds].sort(), ['--version', AGENT, 'genesis_fixture:FixtureAgent', 'nop'].sort());
  for (const call of calls) {
    const said = JSON.stringify(call);
    assert.notEqual(call.cwd, repo, said);
    assert.equal(call.env_local, false, said);
    // The version probe too: a Harbor found through a relative entry of
    // PYTHONPATH is found from wherever it starts.
    const entries = call.env.PYTHONPATH.split(path.delimiter);
    assert.ok(entries.every((entry) => path.isAbsolute(entry)), said);
    // A relative entry still names the folder it named where the CLI was called.
    assert.deepEqual(entries.slice(-2), [path.join(repo, 'lib'), path.join(tools.directory, 'modules')], said);
    if (call.argv[0] !== 'run') {
      // The probe's folder is outside the project, and is gone after it.
      assert.ok(!call.cwd.startsWith(`${repo}${path.sep}`) && !existsSync(call.cwd), said);
      continue;
    }
    // A call of a package starts in the folder the CLI made for it, which holds its logs.
    const value = (flag) => (call.argv.includes(flag) ? call.argv[call.argv.indexOf(flag) + 1] : null);
    assert.equal(call.cwd, path.dirname(value('-o')), said);
    for (const flag of ['-p', '-o', '--extra-docker-compose']) assert.ok(value(flag) === null || path.isAbsolute(value(flag)), said);
    for (const name of ['GENESIS_EDD_REPO', 'GENESIS_EDD_HARNESS']) assert.ok(path.isAbsolute(call.env[name]), said);
  }
});

// GENESIS_EDD_HARBOR may name a script or a project by a path given from
// where the CLI is called, as ["node", "tools/harbor.mjs"] does. Harbor
// starts elsewhere, where such a path would name nothing.
test('a later word of the Harbor command that is a path given from where the CLI was called is made absolute, and a command that cannot be found from elsewhere is told why', (t) => {
  const project = readyProject(t, { check: false, confirm: false });
  const { tools } = project;
  const repo = realpathSync(project.repo);
  mkdirSync(path.join(repo, 'tools'));
  writeFileSync(path.join(repo, 'tools/harbor.mjs'), `import { spawnSync } from 'node:child_process';
process.exit(spawnSync(process.execPath, [${JSON.stringify(FAKE_HARBOR)}, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1);\n`);
  writeFileSync(path.join(repo, 'tools/setup.cjs'), '');
  const from = process.cwd();
  const saved = process.env.GENESIS_EDD_HARBOR;
  process.chdir(repo);
  t.after(() => {
    process.chdir(from);
    process.env.GENESIS_EDD_HARBOR = saved;
  });
  // A word that is a path, and one after the = of an option.
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([process.execPath, '--require=./tools/setup.cjs', 'tools/harbor.mjs']);
  const before = tools.calls().length;
  const found = runTools();
  assert.deepEqual([found.harbor, found.gaps], [FAKE_HARBOR_VERSION, []]);
  assert.equal(checkEval(repo, CHANGE).passed, true);
  for (const call of tools.calls().slice(before)) assert.notEqual(call.cwd, repo, JSON.stringify(call));
  // A word that names nothing from there stays as it is written, and the
  // refusal says where Harbor starts.
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([process.execPath, 'tools/absent.mjs']);
  const missing = runTools();
  assert.deepEqual([missing.harbor, missing.gaps.map((gap) => gap.code)], [null, ['harbor_missing']]);
  assert.match(missing.gaps[0].message, /^Harbor could not be run as `\S+ tools\/absent\.mjs`: .*Harbor is not started in the folder genesis-edd was called in, so a command that finds Harbor from its working directory, .* has to name that place by an absolute path\.$/s);
});

// --- Stuck is a warning ---

// Two full runs of the loop on different code that fail the same checks.
function stuckRuns(repo) {
  changeCode(repo, BEFORE, 'first attempt');
  completeReport(repo, fullRun(repo).run_id);
  changeCode(repo, BEFORE, 'second attempt');
  completeReport(repo, fullRun(repo).run_id);
}

test('the same failure on different code is a warning: the loop goes on and takes another run', (t) => {
  const project = inLoop(t);
  const { repo } = project;
  stuckRuns(repo);
  const status = loopStatus(repo, CHANGE);
  assert.equal(status.stuck, true);
  assert.deepEqual([status.phase, status.ended, status.stop, status.situation.code], ['live', null, null, 'open'], JSON.stringify(status.situation));
  assert.ok(status.warnings.includes(`stuck: the same gating checks failed in the last two runs on different code: ${FAILURE}/c1=fail.`), JSON.stringify(status.warnings));
  assert.equal(status.gates.head_run, null);
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  assert.equal(fullRun(repo).verdict, 'pass');
});

test('a stuck loop stops only when the user asked for that with the plan', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  const { confirmation } = confirmChecks(project, { stopOnStuck: true });
  assert.equal(confirmation.stop_on_stuck, true);
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  const { loop } = startLoop(repo, CHANGE);
  assert.equal(loop.stop_on_stuck, true);
  stuckRuns(repo);
  const status = loopStatus(repo, CHANGE);
  assert.equal(status.stuck, true);
  assertEnded(status, 'stop_stuck');
  assert.equal(status.stop.code, 'stop_stuck');
  assert.deepEqual(status.ended.failing, [`${FAILURE}/c1=fail`]);
  assert.ok(status.ended.message.endsWith('The user\'s run plan asks to stop when that happens.'), status.ended.message);
  assert.ok(!status.warnings.some((warning) => warning.startsWith('stuck: ')), JSON.stringify(status.warnings));
  assertGapShape(refusedBeforeRun(project, {}, 'change_locked'), { reason: 'stop_stuck' });
});

test('total technical limit is recorded and cannot silently enlarge a confirmed budget', t => {
  const { repo } = withBaseline(t, { startLoop: true, budget: { iterations: 1 } });
  const flags = ['loop', 'start', CHANGE, '--repo', repo, '--max-iterations', '1', '--max-technical-runs', '2'];
  const refused = cli(flags);
  assert.equal(refused.status, 1);
  assert.ok(codes(refused.json.gaps).includes('budget_over_confirmed'));
  const accepted = cli([...flags, ...CONSENT_FLAGS]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.json.loop.budget.technical_runs, 2);
  const revised = cli(['loop', 'budget', CHANGE, '--repo', repo, '--max-technical-runs', '3', ...CONSENT_FLAGS]);
  assert.equal(revised.status, 0, revised.stderr);
  assert.deepEqual([revised.json.budget.iterations, revised.json.budget.technical_runs], [1, 3]);
});
