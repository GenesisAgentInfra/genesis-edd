import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { workflowStatus } from '../src/workflow.js';
import { workflowContinuation } from '../src/continuation.js';
import { confirmEval, reviewEval } from '../src/confirm.js';
import { acceptLoop } from '../src/loop.js';
import { startRun } from '../src/run.js';
import { exportSpec } from '../src/spec.js';
import { newEval } from '../src/eval.js';
import { AFTER, CHANGE, CONSENT, SPECS, assertNoRoutes, cli, confirmChecks, git, readyProject, writeExpectations, writeSpec } from './helpers/edd.js';
import { EXPECT, FAILURE, changeCode, fullRun, inLoop, reviewRun } from './helpers/loop.js';

function status(repo, reason, state = 'continue') {
  const result = workflowStatus(repo, CHANGE);
  assertNoRoutes(result);
  assert.deepEqual([result.continuation.state, result.continuation.reason], [state, reason], JSON.stringify(result.continuation));
  return result;
}
const write = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const reviewFile = (project) => path.join(project.root, 'review.json');
const answers = (repo) => {
  const template = reviewEval(repo, CHANGE).review_template;
  return { ...template, review: { origin: 'review', note: 'Synthetic independent review.' },
    lines: template.lines.map((line) => ({ ...line, verdict: 'faithful', note: 'Synthetic verdict.' })) };
};

test('unfinished package authoring remains agent work even without a runnable suggestion; status is read-only', (t) => {
  const project = readyProject(t, { confirm: false, unconnected: [FAILURE] });
  const before = git(project.repo, ['status', '--porcelain']);
  const calls = project.tools.runs().length;
  const result = status(project.repo, 'eval_authoring');
  assert.ok(result.continuation.cases.includes(FAILURE));
  assert.equal(result.suggestion, null, 'future checks confirmation must not replace unfinished package authoring');
  assert.equal(result.layers.loop.phase, null);
  assert.equal(project.tools.runs().length, calls);
  assert.equal(git(project.repo, ['status', '--porcelain']), before);
  assert.equal(existsSync(reviewFile(project)), false);
  assert.equal(existsSync(path.join(project.root, 'confirmed.json')), false);
  assert.equal(existsSync(path.join(project.root, 'loop.json')), false);
  const short = cli(['workflow', 'status', CHANGE, '--repo', project.repo]);
  assert.equal(short.status, 0, short.stderr);
  assert.deepEqual(short.json.continuation, result.continuation);
});

test('preparation hands off through baseline, actual review delivery and existing start consent', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  status(repo, 'baseline_expectations');
  const expect = writeExpectations(repo, EXPECT);
  status(repo, 'baseline');
  startRun(repo, CHANGE, { baseline: true, expect });
  const missing = status(repo, 'eval_review');
  assert.deepEqual(missing.suggestion.command.slice(0, 2), ['eval', 'review']);
  assert.equal(missing.layers.confirmation.review.delivery.state, 'missing');
  write(reviewFile(project), answers(repo));
  status(repo, 'checks_confirmation', 'decision');
  confirmChecks(project, { startLoop: true });
  const ready = status(repo, 'start_loop');
  const start = ready.actions.find((entry) => entry.command[0] === 'loop' && entry.command[1] === 'start');
  assert.equal(start.by, 'user'); // The decision still belongs to the user.
  assert.equal(start.consent_recorded, true);
  assert.equal(start.command.includes('--by'), false);
  const started = cli(start.command);
  assert.equal(started.status, 0, started.stdout);
  status(repo, 'implementation');
});

test('fifteen unfinished scenarios stay author-owned even when Docker is down and a future confirmation exists', (t) => {
  const project = readyProject(t, { spec: 'example', confirm: false, check: false, unconnected: [FAILURE] });
  const scenarios = Array.from({ length: 14 }, (_, index) => `\n#### Scenario: Synthetic failure ${index + 2}\n\n- **WHEN** another report submission fails\n- **THEN** no success notification is sent\n`).join('');
  writeSpec(project.repo, SPECS.example + scenarios);
  exportSpec(project.repo, CHANGE);
  newEval(project.repo, CHANGE);
  project.tools.docker(false);
  const result = status(project.repo, 'eval_authoring');
  assert.equal(result.layers.packages.cases.length, 15);
  assert.equal(result.continuation.cases.length, 15);
  assert.ok(result.gaps.some((gap) => gap.code === 'checks_unconfirmed'));
  assert.ok(result.layers.machine.gaps.length);
  assert.ok(result.suggestion === null || ['new', 'rebind', 'sync'].includes(result.suggestion.command[1]));
  assert.equal(project.tools.runs().length, 0);
});

test('a template, invalid verdict, missing line, duplicate or stale digest is not a delivered review', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  const valid = answers(repo);
  const variants = [
    ['invalid', reviewEval(repo, CHANGE).review_template],
    ['invalid', { ...valid, review: { origin: 'completed-task' } }],
    ['invalid', { ...valid, lines: valid.lines.map((line) => ({ ...line, verdict: 'ok' })) }],
    ['stale', { ...valid, spec: 'sha256:another-export' }],
    ['stale', { ...valid, lines: valid.lines.slice(1) }],
    ['stale', { ...valid, lines: [...valid.lines, valid.lines[0]] }],
    ['stale', { ...valid, lines: valid.lines.map((line) => ({ ...line, run_digest: 'sha256:old-package' })) }],
  ];
  for (const [state, value] of variants) {
    write(reviewFile(project), value);
    const result = status(repo, 'eval_review');
    assert.equal(result.layers.confirmation.review.delivery.state, state);
    assert.throws(() => confirmEval(repo, CHANGE, { verdicts: reviewFile(project), ...CONSENT }),
      (error) => error.gaps.some((gap) => gap.code === (state === 'invalid' ? 'review_unreadable' : 'review_stale')));
  }
  write(reviewFile(project), valid);
  assert.equal(reviewEval(repo, CHANGE).delivery.state, 'ready');
  assert.equal(existsSync(path.join(project.root, 'confirmed.json')), false);
  // An honest self-review is delivered, but its provenance must be shown.
  write(reviewFile(project), { ...valid, review: { origin: 'self-review' } });
  const self = reviewEval(repo, CHANGE);
  assert.equal(self.delivery.state, 'ready');
  assert.ok(self.must_decide.some((item) => item.code === 'self_review_verdict'));
});

test('a delivered review of an impossible check calls for repair, not confirmation', (t) => {
  const project = readyProject(t, { confirm: false });
  startRun(project.repo, CHANGE, { baseline: true, expect: writeExpectations(project.repo, EXPECT) });
  const value = answers(project.repo);
  value.lines[0].verdict = 'vacuous';
  write(reviewFile(project), value);
  const result = status(project.repo, 'eval_repair');
  assert.equal(result.layers.confirmation.review.delivery.state, 'ready');
  assert.equal(result.continuation.lines[0].verdict, 'vacuous');
  assert.throws(() => confirmEval(project.repo, CHANGE, { verdicts: reviewFile(project), ...CONSENT }),
    (error) => error.gaps.some((gap) => gap.code === 'line_not_faithful'));
});

test('a passing trial or head run never completes the task before final review and user acceptance', (t) => {
  const project = inLoop(t);
  status(project.repo, 'implementation');
  changeCode(project.repo, AFTER, 'Implement submission checks');
  const trial = startRun(project.repo, CHANGE, { trial: true });
  assert.equal(trial.trial_gating_passed, true);
  assert.notEqual(workflowStatus(project.repo, CHANGE).continuation.state, 'complete');
  const run = fullRun(project.repo);
  status(project.repo, 'final_review');
  reviewRun(project, run.run_id);
  status(project.repo, 'acceptance', 'decision');
  acceptLoop(project.repo, CHANGE, { run: run.run_id, ...CONSENT });
  status(project.repo, 'accepted', 'complete');
  changeCode(project.repo, AFTER, 'A new code identity needs verification');
  assert.notEqual(workflowStatus(project.repo, CHANGE).continuation.state, 'complete');
});

test('exhausted budget stops the loop without acceptance or an automatic restart', (t) => {
  const project = inLoop(t, { iterations: 1 });
  fullRun(project.repo);
  const stopped = status(project.repo, 'stop_budget', 'stopped');
  assert.equal(stopped.layers.loop.accepted, false);
});

test('an unfinished latest run calls for inspection, but old interrupted evidence does not prevent later progress', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo, runs } = project;
  const run = startRun(repo, CHANGE, { trial: true });
  rmSync(path.join(runs, run.run_id, 'run.json'));
  const file = path.join(runs, 'index.jsonl');
  const entries = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  writeFileSync(file, entries.filter((entry) => !(entry.run_id === run.run_id && entry.event === 'finish')).map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  status(repo, 'unfinished_run', 'inspect');
  startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  const after = status(repo, 'eval_review');
  assert.ok(after.layers.ledger.runs.interrupted.includes(run.run_id));
});

test('direct loops continue their own tests without being routed into eval preparation', () => {
  const layers = { machine: { project: { mode: 'existing' } }, direct: { state: 'live', of_current_export: true,
    budget: { left: 2 }, counts: { failing: 1, not_run: 0 } }, packages: { cases: [] } };
  const read = () => workflowContinuation({ layers });
  assert.equal(read().reason, 'direct_implementation');
  layers.direct.budget.left = 0;
  assert.deepEqual([read().state, read().reason], ['decision', 'budget']);
  layers.direct.budget.left = 1;
  layers.direct.counts.failing = 0;
  assert.equal(read().reason, 'acceptance');
  layers.direct.state = 'accepted';
  layers.direct.acceptance = { outdated: false };
  assert.equal(read().state, 'complete');
  layers.direct.acceptance.outdated = true;
  assert.notEqual(read().state, 'complete');
});
