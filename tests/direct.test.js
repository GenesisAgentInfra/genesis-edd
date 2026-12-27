// The direct loop: loop start --direct and its refusals, test runs the CLI
// makes with a runner of the project and records per test id, what loop
// status makes of every line, acceptance, and what ends a direct loop or is
// refused while one is live. The project's "tests" are a Node script in the
// synthetic project that writes a JUnit XML report: app/outcomes.json says
// what each test id comes to, so changing it changes the code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { digest, directSetup, initProject, projectRoot, readJSON } from '../src/project.js';
import { confirmSpec, exportSpec, newSpec } from '../src/spec.js';
import { codeIdentity, codeSnapshot } from '../src/run.js';
import { readDecisions } from '../src/records.js';
import { workflowStatus } from '../src/workflow.js';
import {
  acceptDirect, budgetDirect, directStatus, endDirectLoop, parseJUnit, readDirect, routesToDirect, runDirectTests, startDirect, testResult,
} from '../src/direct.js';
import {
  CHANGE, CONSENT, REF, SPECS, USER, actionOf, assertGapShape, assertNoRoutes, cli, commit, git, readyProject, useFakeTools, writeSpec,
} from './helpers/edd.js';
import { inLoop } from './helpers/loop.js';

const RUNNER_SCRIPT = String.raw`import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const [report, ...ids] = process.argv.slice(2);
const outcomes = JSON.parse(readFileSync('app/outcomes.json', 'utf8'));
if (outcomes.$hang) {
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', outcomes.$hang], { stdio: 'ignore' });
  setInterval(() => {}, 1000);
} else {
if (outcomes.$touch) writeFileSync(outcomes.$touch, String(Date.now()));
if (outcomes.$no_report) process.exit(3);
const esc = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const inner = { fail: '<failure message="expected"><![CDATA[<testcase name="ghost"/>]]></failure>', error: '<error message="boom"/>', skip: '<skipped/>' };
const cases = [];
let failed = false;
for (const id of ids) {
  let outcome = outcomes[id] ?? 'pass';
  if (id.startsWith('env:')) outcome = process.env[id.slice(4)] === undefined ? 'fail' : 'pass';
  if (id.startsWith('flaky:')) outcome = process.env.FLAKY === 'fail' ? 'fail' : 'pass';
  if (outcome === 'absent') continue;
  // A test whose file the folder lacks is not collected, as a real runner would not.
  if (outcomes.$require_files && id.includes('::') && !existsSync(id.split('::')[0])) continue;
  if (outcome === 'fail' || outcome === 'error') failed = true;
  const parts = id.includes('::') ? id.split('::') : ['', id];
  const file = parts[0];
  const classname = file.replace(/\.py$/, '').split('/').join('.');
  cases.push('<testcase classname="' + esc(classname) + '" name="' + esc(parts[1]) + '"' + (file ? ' file="' + esc(file) + '"' : '') + '>' + (inner[outcome] ?? '') + '</testcase>');
}
writeFileSync(report, '<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="synthetic">' + cases.join('') + '</testsuite></testsuites>\n');
process.exit(failed ? 1 : 0);
}
`;
const RUNNER = `unit=${JSON.stringify([process.execPath, 'tools/junit-runner.mjs', '{report}'])}`;
const [L1, L2, L3] = ['REQ-submit-failure:1:1', 'REQ-submit-success:1:1', 'REQ-submit-success:1:2'];
const T_FAILURE = 'tests/test_notify.py::test_failure';
const T_SUCCESS = 'tests/test_notify.py::test_success_one';
const T_NEW = 'tests/test_new.py::test_overdue';
const REVISED = SPECS.two.replace('revision: 1', 'revision: 2');
const codes = (gaps) => (gaps ?? []).map((entry) => entry.code);
const gapOf = (error, code) => error.gaps.find((entry) => entry.code === code);
const refused = (fn, code, owner) => {
  let thrown;
  assert.throws(fn, (error) => { thrown = error; return true; });
  assert.ok(codes(thrown.gaps).includes(code), `expected ${code}: ${thrown.message} ${JSON.stringify(thrown.gaps)}`);
  const entry = assertGapShape(gapOf(thrown, code));
  if (owner) assert.equal(entry.owner, owner, JSON.stringify(entry));
  return thrown;
};

function setOutcomes(repo, outcomes) {
  mkdirSync(path.join(repo, 'app'), { recursive: true });
  writeFileSync(path.join(repo, 'app/outcomes.json'), `${JSON.stringify(outcomes, null, 2)}\n`);
}

// A project in Git with the runner and outcomes committed on main, and the
// change exported. With branch, the change starts on a feature branch with a
// commit of its own, so spec new records a base (the tip of main), where
// outcomes are baseOutcomes.
function directProject(t, { branch = false, baseOutcomes = {}, outcomes = {} } = {}) {
  const tools = useFakeTools(t);
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-direct-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Genesis Test']);
  git(repo, ['config', 'user.email', 'test@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  initProject(repo, 'new', 'none');
  mkdirSync(path.join(repo, 'tools'), { recursive: true });
  writeFileSync(path.join(repo, 'tools/junit-runner.mjs'), RUNNER_SCRIPT);
  setOutcomes(repo, branch ? baseOutcomes : outcomes);
  const base = commit(repo, 'Add the application and its tests');
  if (branch) {
    git(repo, ['checkout', '-q', '-b', 'feature']);
    setOutcomes(repo, outcomes);
    commit(repo, 'Start the change');
  }
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.two);
  const exported = exportSpec(repo, CHANGE);
  return { repo, tools, exported, base, root: path.join(repo, '.genesis/edd', CHANGE) };
}

const start = (repo, options = {}) => startDirect(repo, CHANGE, { ...CONSENT, runners: [RUNNER], ...options });
const run = (repo, lines, tests, options = {}) => runDirectTests(repo, CHANGE, { run: 'unit', lines, tests, ...options });
const codeNow = (repo) => codeIdentity(codeSnapshot(repo).snapshot, repo);
const lineOf = (status, line) => (status.lines ?? status.exceptions).find((entry) => entry.line === line);
const decisions = (root) => readDecisions(root).entries.map((entry) => entry.type);

test('a new folder offers one Git decision with the plan and records Direct before any commit', (t) => {
  useFakeTools(t);
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-first-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const command = (...args) => {
    const result = cli([...args, '--repo', repo]);
    assert.equal(result.status, 0, result.stderr);
    return result.json;
  };
  const setup = command('init', '--mode', 'new', '--agent', 'none', '--no-map').direct_setup;
  assert.equal(setup.decision, 'initialize_git');
  assert.deepEqual(setup.after_approval, ['git', '-C', repo, 'init']);
  assert.deepEqual(command('spec', 'new', CHANGE).direct_setup, setup);
  writeSpec(repo, SPECS.two);
  assert.deepEqual(command('spec', 'validate', CHANGE).must_show.direct_setup, setup);
  const draft = workflowStatus(repo, CHANGE);
  assert.deepEqual(draft.must_show.direct_setup, setup);
  assert.deepEqual([draft.continuation.state, draft.continuation.reason, draft.continuation.setup],
    ['decision', 'path', 'initialize_git']);
  assert.equal(draft.suggestion.decision, 'path');
  assert.equal(existsSync(path.join(repo, '.git')), false);

  // Only the user-authorized setup changes the work tree. Git identity,
  // staging and an initial commit are all unnecessary.
  git(repo, ['init', '-q']);
  assert.equal(directSetup(repo, 'new'), null);
  exportSpec(repo, CHANGE);
  mkdirSync(path.join(repo, 'tools'), { recursive: true });
  writeFileSync(path.join(repo, 'tools/junit-runner.mjs'), RUNNER_SCRIPT);
  setOutcomes(repo, { [T_SUCCESS]: 'fail' });
  start(repo);
  run(repo, [L1, L2, L3], [T_SUCCESS]);
  assert.equal(workflowStatus(repo, CHANGE).continuation.reason, 'direct_implementation');
  setOutcomes(repo, {});
  run(repo, [L1, L2, L3], [T_SUCCESS]);
  const review = workflowStatus(repo, CHANGE);
  assert.equal(review.continuation.reason, 'acceptance');
  assert.equal(review.layers.direct.counts.test_evidence, 3);
  assert.equal(review.gaps.some(gap => ['git_missing', 'cases_missing', 'baseline_missing'].includes(gap.code)), false);
  assert.equal(existsSync(path.join(repo, '.genesis/edd', CHANGE, 'direct-accepted.json')), false);
  acceptDirect(repo, CHANGE, CONSENT);
  const done = workflowStatus(repo, CHANGE);
  assert.deepEqual([done.continuation.state, done.continuation.reason], ['complete', 'accepted']);
  assert.equal(git(repo, ['ls-files', '--cached']), '');
  assert.notEqual(spawnSync('git', ['-C', repo, 'rev-parse', '--verify', 'HEAD']).status, 0);
});

test('Git setup respects parent work trees, staged files, unusable metadata and existing-project scope', (t) => {
  const parent = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-parent-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'app');
  mkdirSync(repo);
  assert.equal(directSetup(repo, 'existing'), null);
  git(parent, ['init', '-q']);
  writeFileSync(path.join(parent, 'note.txt'), 'keep');
  git(parent, ['add', 'note.txt']);
  const staged = git(parent, ['ls-files', '--stage']);
  assert.equal(directSetup(repo, 'new'), null);
  assert.equal(existsSync(path.join(repo, '.git')), false);
  writeFileSync(path.join(repo, '.git'), 'gitdir: missing\n');
  const blocked = directSetup(repo, 'new');
  assert.equal(blocked.decision, 'git_unavailable');
  assert.equal(blocked.after_approval, undefined);
  assert.equal(git(parent, ['ls-files', '--stage']), staged);
});

test('loop start --direct needs the user\'s consent, runners that write a report, an export and Git, and records the start view', (t) => {
  const { repo, exported, root } = directProject(t);
  refused(() => start(repo, { by: undefined, ref: undefined }), 'loop_consent_missing', 'user');
  refused(() => start(repo, { runners: [] }), 'runner_missing', 'agent');
  for (const runner of ['unit=["node", "run.js"]', 'unit=["node", "{report}", "{report}"]', 'unit=node run.js {report}', 'bad name=["node", "{report}"]', 'unit=[]']) {
    refused(() => start(repo, { runners: [runner] }), 'runner_invalid', 'agent');
  }
  refused(() => start(repo, { runners: [RUNNER, RUNNER] }), 'runner_invalid');
  refused(() => start(repo, { budgetRuns: '0' }), 'budget_invalid');
  newSpec(repo, 'unexported');
  refused(() => startDirect(repo, 'unexported', { ...CONSENT, runners: [RUNNER] }), 'handoff_missing');
  assert.equal(existsSync(path.join(root, 'direct.json')), false);

  const result = start(repo);
  assertNoRoutes(result);
  assert.equal(result.direct_loop.state, 'live');
  assert.deepEqual(result.lines.map((entry) => entry.line), [L1, L2, L3]);
  const [view] = result.must_show.start;
  assert.deepEqual(view, { export: exported.id, lines: 3, requirements: 2, runners: { unit: [process.execPath, 'tools/junit-runner.mjs', '{report}'] }, budget: { runs: 20 },
    base: null, outside_spec: 0 });
  const loop = readDirect(repo, CHANGE);
  assert.equal(loop.kind, 'direct');
  assert.equal(loop.shown, digest(JSON.stringify(view)));
  assert.equal(result.shown, loop.shown);
  assert.deepEqual(loop.consent, CONSENT);
  assert.deepEqual(loop.export, { id: exported.id, file: path.relative(repo, exported.file) });
  assert.equal(loop.start_code.digest, codeNow(repo));
  assert.equal(loop.runners_digest, digest(JSON.stringify(loop.runners)));
  assert.deepEqual(loop.earlier, []);
  // direct.json goes to Git; the run records stay on this machine.
  assert.equal(readFileSync(path.join(root, 'direct/.gitignore'), 'utf8'), '*\n');
  const untracked = git(repo, ['status', '--porcelain', '--untracked-files=all']);
  assert.match(untracked, new RegExp(`\\.genesis/edd/${CHANGE}/direct\\.json`));
  assert.doesNotMatch(untracked, /direct\/|decisions\.jsonl/);
  assert.deepEqual(decisions(root), ['direct_start']);
  refused(() => start(repo), 'direct_loop_live', 'user');

  // Outside Git the code a run ran on cannot be pinned.
  const plain = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-direct-')));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  initProject(plain, 'new', 'none');
  newSpec(plain, CHANGE);
  writeSpec(plain, SPECS.two);
  exportSpec(plain, CHANGE);
  refused(() => start(plain), 'git_missing', 'user');
});

test('loop tests runs the runner without a shell and records each test id: failed, passed, or not_run when unmatched, skipped or without a report', (t) => {
  const { repo, root } = directProject(t, { outcomes: { [T_FAILURE]: 'fail', 'tests/test_notify.py::test_absent': 'absent', test_skipped: 'skip' } });
  start(repo);
  const result = run(repo, L1, [T_FAILURE, 'tests/test_notify.py::test_absent', 'test_skipped']);
  assertNoRoutes(result);
  assert.deepEqual(result.run.tests, { [T_FAILURE]: 'failed', 'tests/test_notify.py::test_absent': 'not_run', test_skipped: 'not_run' });
  assert.equal(result.run.exit_code, 1);
  assert.deepEqual(result.budget, { runs: 20, used: 1, left: 19 });
  assert.ok(result.warnings.some((warning) => warning.includes('tests/test_notify.py::test_absent, test_skipped')));
  const [entry] = readFileSync(path.join(root, 'direct/runs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const { id, ...fields } = entry;
  assert.equal(id, digest(JSON.stringify(fields)));
  assert.deepEqual(entry.argv, [process.execPath, 'tools/junit-runner.mjs', '{report}', T_FAILURE, 'tests/test_notify.py::test_absent', 'test_skipped']);
  assert.equal(entry.code_digest, codeNow(repo));
  assert.match(entry.report_digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(entry.line_ids, [L1]);
  assert.equal(entry.lines.length, 1);
  assert.equal(entry.loop, readDirect(repo, CHANGE).id);
  assert.ok(decisions(root).includes('direct_tests'));

  // What the CLI refuses before it runs anything.
  refused(() => run(repo, L1, [T_FAILURE], { run: 'other' }), 'runner_unknown');
  refused(() => run(repo, 'REQ-submit-failure:9:1', [T_FAILURE]), 'line_unknown');
  refused(() => run(repo, '', [T_FAILURE]), 'lines_missing');
  refused(() => run(repo, L1, []), 'tests_missing');
  refused(() => run(repo, L1, ['--collect-only']), 'test_id_invalid');
  refused(() => run(repo, L1, [T_FAILURE], { atBase: true }), 'base_missing');

  // A runner that leaves no report: every test of the run is not_run.
  setOutcomes(repo, { $no_report: true });
  const missing = run(repo, L2, [T_SUCCESS]);
  assert.deepEqual([missing.run.tests, missing.run.report_missing, missing.run.exit_code], [{ [T_SUCCESS]: 'not_run' }, true, 3]);

  // Only PATH, HOME, LANG, LC_ALL, TMPDIR and the variables the user allowed reach the runner.
  setOutcomes(repo, {});
  process.env.GENESIS_DIRECT_TEST_SECRET = 'secret';
  t.after(() => { delete process.env.GENESIS_DIRECT_TEST_SECRET; });
  assert.equal(run(repo, L2, ['env:GENESIS_DIRECT_TEST_SECRET']).run.tests['env:GENESIS_DIRECT_TEST_SECRET'], 'failed');
  assert.equal(run(repo, L2, ['env:GENESIS_DIRECT_TEST_SECRET'], { allowEnv: ['GENESIS_DIRECT_TEST_SECRET'] }).run.tests['env:GENESIS_DIRECT_TEST_SECRET'], 'passed');

  // The CLI takes the test ids after --.
  const response = cli(['loop', 'tests', CHANGE, '--run', 'unit', '--lines', L2, '--repo', repo, '--', T_SUCCESS]);
  assert.equal(response.status, 0, response.stderr);
  assert.deepEqual(response.json.run.tests, { [T_SUCCESS]: 'passed' });
  // The eval loop's self-reported form is not taken by a direct loop.
  const selfReport = cli(['loop', 'tests', CHANGE, '--command', 'npm test', '--exit-code', '0', '--repo', repo]);
  assert.equal(selfReport.status, 1);
  assert.match(selfReport.json.error, /--command, --exit-code are not taken by the direct loop/);
});

test('loop status: a failure on the code now is not cancelled by a later pass, a pass counts as test evidence only for tests seen failing, and lines without tests need the user', (t) => {
  const { repo } = directProject(t, { outcomes: { [T_FAILURE]: 'fail' } });
  start(repo);
  run(repo, L1, [T_FAILURE]);
  let status = directStatus(repo, CHANGE);
  assertNoRoutes(status);
  assert.deepEqual(status.counts, { test_evidence: 0, needs_judgment: 2, failing: 1, not_run: 0 });
  assert.equal(lineOf(status, L1).classification, 'failing');
  assert.equal(lineOf(status, L3).result, 'unbound');

  // The code changes and the test passes: it failed on earlier code of this loop.
  setOutcomes(repo, {});
  status = directStatus(repo, CHANGE);
  assert.equal(lineOf(status, L1).classification, 'not_run');
  run(repo, L1, [T_FAILURE]);
  run(repo, L2, [T_SUCCESS]);
  status = directStatus(repo, CHANGE);
  assert.deepEqual(status.counts, { test_evidence: 1, needs_judgment: 2, failing: 0, not_run: 0 });
  assert.equal(lineOf(status, L1), undefined, 'test_evidence lines are not exceptions');
  assert.deepEqual(lineOf(status, L2).tests, [{ id: T_SUCCESS, result: 'passed', seen_failing: false, runs_now: 1 }]);
  assert.match(lineOf(status, L2).why, /never failed in a run of this loop/);
  assert.deepEqual(status.must_show.lines_to_judge.map((entry) => entry.line), [L2, L3]);
  assert.deepEqual([status.runs.used, status.runs.runs], [3, 20]);
  const full = directStatus(repo, CHANGE, { full: true });
  assert.deepEqual(full.lines.map((entry) => [entry.line, entry.classification]), [[L1, 'test_evidence'], [L2, 'needs_judgment'], [L3, 'needs_judgment']]);
  assert.equal(full.runs.list.length, 3);
  assert.equal(full.shown, status.shown);

  // On the same code a failure stays, whatever passes after it.
  process.env.FLAKY = 'fail';
  t.after(() => { delete process.env.FLAKY; });
  run(repo, L3, ['flaky:one'], { allowEnv: ['FLAKY'] });
  process.env.FLAKY = 'pass';
  run(repo, L3, ['flaky:one'], { allowEnv: ['FLAKY'] });
  assert.equal(lineOf(directStatus(repo, CHANGE), L3).classification, 'failing');

  // A run during which the code changed counts for nothing but the budget.
  setOutcomes(repo, { $touch: 'app/touched.txt' });
  const discarded = run(repo, L2, [T_SUCCESS]);
  assert.equal(discarded.run.discarded, 'code_changed_during_run');
  assert.ok(discarded.warnings.some((warning) => warning.includes('code_changed_during_run')));
  status = directStatus(repo, CHANGE);
  assert.equal(status.runs.discarded, 1);
  assert.equal(status.runs.used, 6);
  assert.equal(lineOf(status, L2).classification, 'not_run');
});

test('a test seen failing at the base counts, the base checkout is removed, and a spent budget refuses runs until the user raises it', (t) => {
  const { repo, base, root } = directProject(t, { branch: true, baseOutcomes: { [T_FAILURE]: 'fail' } });
  const started = start(repo, { budgetRuns: '3' });
  assert.equal(readDirect(repo, CHANGE).base.base_commit, base);
  assert.match(started.must_show.base, new RegExp(`^Base ${base.slice(0, 7)} `));
  const atBase = run(repo, L1, [T_FAILURE], { atBase: true });
  assert.deepEqual([atBase.run.base_commit, atBase.run.tests[T_FAILURE]], [base, 'failed']);
  assert.equal(git(repo, ['worktree', 'list']).split('\n').length, 1);
  run(repo, L1, [T_FAILURE]);
  const status = directStatus(repo, CHANGE, { full: true });
  assert.equal(lineOf(status, L1).classification, 'test_evidence');
  assert.equal(lineOf(status, L1).tests[0].seen_failing, true);

  run(repo, L2, [T_SUCCESS]);
  const spent = refused(() => run(repo, L2, [T_SUCCESS]), 'budget_spent', 'user');
  assert.deepEqual(gapOf(spent, 'budget_spent').budget, { runs: 3, used: 3, left: 0 });
  assert.equal(actionOf(workflowStatus(repo, CHANGE), 'loop', 'tests').allowed, false);
  assert.throws(() => budgetDirect(repo, CHANGE, { runs: '4' }), /--by and --ref/);
  const raised = budgetDirect(repo, CHANGE, { runs: '4', ...CONSENT });
  assert.deepEqual(raised.budget, { runs: 4, used: 3, left: 1 });
  assert.deepEqual(readDirect(repo, CHANGE).budget_revisions.map(({ from, to, by, ref }) => ({ from, to, by, ref })), [{ from: 3, to: 4, by: USER, ref: REF }]);
  assert.ok(decisions(root).includes('direct_budget'));
  assert.equal(run(repo, L2, [T_SUCCESS]).budget.left, 0);
});

test('loop accept takes every line by test evidence or the user\'s pass judgment, records direct-accepted.json, and loop status says when the code moved on', (t) => {
  const { repo, root, exported } = directProject(t, { outcomes: { [T_FAILURE]: 'fail' } });
  start(repo);
  run(repo, L1, [T_FAILURE]);
  run(repo, L2, [T_SUCCESS]);
  // A failing line is the agent's to fix; one that needs judgment is the user's to judge.
  let error = refused(() => acceptDirect(repo, CHANGE, CONSENT), 'line_failing', 'agent');
  assert.equal(gapOf(error, 'line_unjudged').owner, 'user');
  assert.deepEqual(error.gaps.filter((entry) => entry.code === 'line_unjudged').map((entry) => entry.line), [L2, L3]);
  assert.deepEqual(error.must_show.lines.map((entry) => entry.line), [L1, L2, L3]);
  setOutcomes(repo, {});
  run(repo, L1, [T_FAILURE]);
  run(repo, L2, [T_SUCCESS]);
  error = refused(() => acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L2}=pass`] }), 'line_unjudged', 'user');
  assert.deepEqual(error.gaps.map((entry) => entry.line), [L3]);
  refused(() => acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L2}=pass`, `${L3}=fail`] }), 'line_judged_failing', 'user');
  refused(() => acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L3}=maybe`] }), 'judge_invalid');
  assert.throws(() => acceptDirect(repo, CHANGE, { judge: [`${L2}=pass`, `${L3}=pass`] }), /--by and --ref/);
  // A line that was not run on this code is the agent's to run.
  writeFileSync(path.join(repo, 'app/handler.txt'), 'edited\n');
  refused(() => acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L2}=pass`, `${L3}=pass`] }), 'line_not_run', 'agent');
  rmSync(path.join(repo, 'app/handler.txt'));

  const shown = directStatus(repo, CHANGE).shown;
  const result = acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L2}=pass`, `${L3}=pass`] });
  assertNoRoutes(result);
  assert.equal(result.file, `.genesis/edd/${CHANGE}/direct-accepted.json`);
  const record = readJSON(path.join(root, 'direct-accepted.json'));
  const { id, earlier, ...body } = record;
  assert.equal(id, digest(JSON.stringify(body)));
  assert.equal(record.kind, 'direct');
  assert.equal('run_id' in record, false);
  assert.equal(existsSync(path.join(root, 'accepted.json')), false, 'never the eval acceptance');
  assert.equal(record.export, exported.id);
  assert.equal(record.code_digest, codeNow(repo));
  assert.equal(record.shown, shown);
  assert.deepEqual(record.lines.map((entry) => [entry.line, entry.evidence, entry.judged ?? null]), [[L1, 'test', null], [L2, 'judged', 'pass'], [L3, 'judged', 'pass']]);
  assert.deepEqual(record.lines[0].seen_failing, [T_FAILURE]);
  assert.ok(record.runs.length >= 2 && record.runs.every((entry) => Array.isArray(entry.argv) && entry.report_digest));
  assert.equal(record.strength.sentence, 'No eval run. Evidence: the project\'s own tests, run by the CLI on this machine without isolation, for 1 line, each with tests that failed before they passed; 2 lines judged by the user.');
  assert.match(record.strength.note, /shows that the test can fail, not that the change made it pass/);
  assert.doesNotMatch(JSON.stringify(record), /verified/i);
  assert.deepEqual(result.must_show.strength, [{ sentence: record.strength.sentence, note: record.strength.note }]);
  assert.deepEqual(record.lines.map((entry) => entry.classification), ['test_evidence', 'needs_judgment', 'needs_judgment']);
  assert.equal(record.lines.some((entry) => 'overrode' in entry), false);
  assert.ok(result.uncommitted_code.includes('app/outcomes.json'));
  assert.ok(result.uncommitted_records.some((file) => file.startsWith(`.genesis/edd/${CHANGE}/`)));
  assert.equal(result.committed, false);
  assert.equal(readDirect(repo, CHANGE).state, 'accepted');
  assert.ok(decisions(root).includes('direct_accept'));
  refused(() => acceptDirect(repo, CHANGE, CONSENT), 'already_accepted');

  // loop status goes to the direct loop, the latest of the change.
  let response = cli(['loop', 'status', CHANGE, '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.deepEqual([response.json.kind, response.json.acceptance.outdated, response.json.accepted_outdated], ['direct', false, undefined]);
  writeFileSync(path.join(repo, 'app/handler.txt'), 'changed after acceptance\n');
  response = cli(['loop', 'status', CHANGE, '--repo', repo]);
  assert.equal(response.json.accepted_outdated, true);
  assert.ok(response.json.must_show.accepted_outdated);
});

test('a new export and an abandoned change end a live direct loop; eval confirm and the eval loop start are refused while one is live, and a direct loop while an eval loop is', (t) => {
  const { repo, root } = directProject(t);
  start(repo);
  // Exporting the same draft again changes nothing.
  let response = cli(['spec', 'export', CHANGE, '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.equal(response.json.ends_loop, false);
  assert.equal(readDirect(repo, CHANGE).state, 'live');
  assert.equal(actionOf(workflowStatus(repo, CHANGE), 'change', 'abandon').effect, 'ends_loop');
  writeSpec(repo, REVISED);
  assert.equal(actionOf(workflowStatus(repo, CHANGE), 'spec', 'export').effect, 'ends_loop');
  response = cli(['spec', 'export', CHANGE, '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.equal(response.json.ends_loop, true);
  assert.equal(response.json.direct_loop_ended.reason, 'export_changed');
  assert.deepEqual(response.json.must_show.loop_ended.map((entry) => entry.kind), ['direct']);
  assert.deepEqual([readDirect(repo, CHANGE).state, readDirect(repo, CHANGE).ended_reason], ['ended', 'export_changed']);
  assert.ok(decisions(root).includes('direct_end'));

  // A new loop on the new export keeps the earlier one.
  start(repo);
  assert.equal(readDirect(repo, CHANGE).earlier.length, 1);
  response = cli(['change', 'abandon', CHANGE, '--by', USER, '--ref', REF, '--reason', 'Not needed', '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.equal(response.json.direct_loop_ended.reason, 'change_abandon');
  assert.equal(readDirect(repo, CHANGE).state, 'abandoned');

  // The eval path's confirmation and loop start wait for the direct loop.
  const project = readyProject(t);
  start(project.repo);
  response = cli(['eval', 'confirm', CHANGE, '--verdicts', 'review.json', '--by', USER, '--ref', REF, '--repo', project.repo]);
  assert.equal(response.status, 1);
  assertGapShape(response.json.gaps[0], { code: 'direct_loop_live', owner: 'user', layer: 'loop' });
  response = cli(['loop', 'start', CHANGE, '--by', USER, '--ref', REF, '--repo', project.repo]);
  assert.equal(response.status, 1);
  assert.equal(response.json.gaps[0].code, 'direct_loop_live');
  const flow = workflowStatus(project.repo, CHANGE);
  const evalConfirm = actionOf(flow, 'eval', 'confirm');
  assert.ok(evalConfirm, 'the project has eval packages, so eval confirm is listed');
  assert.deepEqual([evalConfirm.allowed, evalConfirm.blocked_by.includes('direct_loop_live')], [false, true]);
  assert.ok(flow.actions.filter((entry) => ['eval', 'run'].includes(entry.command[0])).every((entry) => entry.needed === false));
  // loop end goes to the live direct loop.
  response = cli(['loop', 'end', CHANGE, '--reason', 'Taking the eval path', '--repo', project.repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.deepEqual([response.json.loop_ended.reason, response.json.loop_ended.ended_by], ['loop_end', 'agent']);

  const looping = inLoop(t);
  refused(() => start(looping.repo), 'eval_loop_live', 'user');
});

test('workflow status offers the direct path on an export with no eval package, suggests the user\'s choice of path, and shows a live direct loop without Docker or Harbor', (t) => {
  const { repo, tools } = directProject(t);
  tools.harbor(false);
  tools.docker(false);
  let flow = workflowStatus(repo, CHANGE);
  assertNoRoutes(flow);
  const offered = actionOf(flow, 'loop', 'start', '--direct');
  assert.deepEqual([offered.by, offered.allowed, offered.needed], ['user', true, true]);
  assert.match(offered.needs[0], /user consent/);
  assert.equal(actionOf(flow, 'eval', 'new').allowed, true);
  assert.equal(flow.layers.direct, null);
  assert.equal(flow.suggestion.decision, 'path');
  assert.equal(flow.suggestion.by, 'user');
  assert.deepEqual(flow.suggestion.options.map((entry) => entry.path), ['direct', 'eval']);
  assert.ok(flow.layers.machine.gaps.length > 0, 'Docker and Harbor are missing for the eval path');

  start(repo);
  flow = workflowStatus(repo, CHANGE);
  assert.equal(flow.layers.direct.state, 'live');
  assert.deepEqual(flow.layers.direct.counts, { test_evidence: 0, needs_judgment: 3, failing: 0, not_run: 0 });
  assert.equal(flow.layers.direct.of_current_export, true);
  assert.deepEqual(flow.layers.machine.gaps, []);
  assert.equal(flow.gaps.some((entry) => entry.layer === 'machine'), false);
  assert.equal(actionOf(flow, 'eval', 'new').needed, false);
  assert.equal(actionOf(flow, 'loop', 'start', '--direct'), undefined);
  assert.equal(actionOf(flow, 'loop', 'accept').by, 'user');
  assert.deepEqual(flow.suggestion.command, ['loop', 'status', CHANGE, '--repo', repo]);
});

test('the JUnit reader skips CDATA and comments, reads entities and a suite\'s file, and test ids match as documented', () => {
  const xml = `<?xml version="1.0"?>
<!-- <testcase name="commented"/> -->
<testsuites>
  <testsuite name="a" file="spec/notify.test.js">
    <testcase classname="Notify" name="sends &quot;one&quot; &amp; only one"/>
    <testcase classname="Notify" name="fails"><failure><![CDATA[<testcase name="inside"/>]]></failure></testcase>
    <testcase classname="tests.test_notify.TestSubmit" name="test_timeout[slow]"><error message="x > y"/></testcase>
    <testcase name="skipped one"><skipped/></testcase>
    <testcase classname="tests.test_notify" name="test_plain" time="0.1"></testcase>
  </testsuite>
</testsuites>`;
  const { readable, cases } = parseJUnit(xml);
  assert.equal(readable, true);
  assert.deepEqual(cases.map((entry) => [entry.name, entry.outcome, entry.file]), [
    ['sends "one" & only one', 'passed', 'spec/notify.test.js'], ['fails', 'failed', 'spec/notify.test.js'],
    ['test_timeout[slow]', 'failed', 'spec/notify.test.js'], ['skipped one', 'skipped', 'spec/notify.test.js'], ['test_plain', 'passed', 'spec/notify.test.js']]);
  assert.equal(testResult(cases, 'Notify::fails'), 'failed');
  assert.equal(testResult(cases, 'Notify.sends "one" & only one'), 'passed');
  assert.equal(testResult(cases, 'spec/notify.test.js::fails'), 'failed');
  assert.equal(testResult(cases, 'tests/test_notify.py::TestSubmit::test_timeout[slow]'), 'failed');
  assert.equal(testResult(cases, 'tests/test_notify.py::test_plain'), 'passed');
  assert.equal(testResult(cases, 'test_plain'), 'passed');
  assert.equal(testResult(cases, 'skipped one'), 'not_run');
  assert.equal(testResult(cases, 'inside'), 'not_run');
  assert.equal(testResult(cases, 'commented'), 'not_run');
  assert.equal(parseJUnit('not xml at all').readable, false);
});

test('a test id no report ever matched binds nothing, and a failure counts as seen only before a pass on the code now', (t) => {
  const TYPO = 'tests/test_notify.py::test_failur';
  const { repo } = directProject(t, { outcomes: { [T_FAILURE]: 'fail', [TYPO]: 'absent' } });
  start(repo);
  const typo = run(repo, L1, [TYPO]);
  assert.deepEqual(typo.run.tests, { [TYPO]: 'not_run' });
  let line = lineOf(directStatus(repo, CHANGE), L1);
  assert.deepEqual([line.result, line.classification, line.unmatched], ['unbound', 'needs_judgment', [TYPO]]);
  assert.match(line.why, /matched no testcase of any report/);
  run(repo, L1, [T_FAILURE]);
  setOutcomes(repo, { [TYPO]: 'absent' });
  run(repo, L1, [T_FAILURE]);
  line = lineOf(directStatus(repo, CHANGE, { full: true }), L1);
  assert.deepEqual([line.classification, line.tests.map((test) => test.id), line.unmatched], ['test_evidence', [T_FAILURE], [TYPO]]);
  // A skipped test matched a testcase, so it stays bound and is not_run.
  setOutcomes(repo, { [TYPO]: 'absent', test_skipped: 'skip' });
  run(repo, L2, ['test_skipped']);
  assert.equal(lineOf(directStatus(repo, CHANGE), L2).classification, 'not_run');

  // Passed on code C, failed on D, back to C without a new run: the failure
  // came after the pass, so the pass is not test evidence yet.
  const ordered = directProject(t);
  start(ordered.repo);
  run(ordered.repo, L1, [T_FAILURE]);
  setOutcomes(ordered.repo, { [T_FAILURE]: 'fail' });
  run(ordered.repo, L1, [T_FAILURE]);
  setOutcomes(ordered.repo, {});
  line = lineOf(directStatus(ordered.repo, CHANGE, { full: true }), L1);
  assert.deepEqual([line.result, line.tests[0].seen_failing, line.classification], ['passed', false, 'needs_judgment']);
  run(ordered.repo, L1, [T_FAILURE]);
  assert.equal(lineOf(directStatus(ordered.repo, CHANGE, { full: true }), L1).classification, 'test_evidence');
});

test('runs and a direct.json changed by hand do not count: forged runs are left out, and changed runners or budget refuse runs and acceptance', (t) => {
  const { repo, root } = directProject(t);
  start(repo, { budgetRuns: '2' });
  run(repo, L1, [T_FAILURE]);
  const loop = readDirect(repo, CHANGE);
  // A run line written by hand: no id that matches, no argv, no report.
  const forged = { loop: loop.id, code_digest: 'sha256:'.padEnd(71, '0'), tests: { [T_FAILURE]: 'failed' }, lines: [lineOf(directStatus(repo, CHANGE, { full: true }), L1).key] };
  appendFileSync(path.join(root, 'direct/runs.jsonl'), `${JSON.stringify(forged)}\n`);
  const status = directStatus(repo, CHANGE, { full: true });
  assert.deepEqual(status.runs.broken, [2]);
  assert.equal(status.runs.used, 2, 'a broken line of the loop still counts against the budget');
  assert.equal(lineOf(status, L1).tests[0].seen_failing, false);
  assert.ok(status.warnings.some((warning) => warning.includes('not runs as the CLI records them')));
  refused(() => run(repo, L1, [T_FAILURE]), 'budget_spent', 'user');

  const file = path.join(root, 'direct.json');
  const saved = readFileSync(file, 'utf8');
  for (const changed of [{ ...loop, runners: { unit: [process.execPath, '-e', 'process.exit(0)', '{report}'] } }, { ...loop, budget: { runs: 50 } }]) {
    writeFileSync(file, `${JSON.stringify(changed, null, 2)}\n`);
    refused(() => run(repo, L1, [T_FAILURE]), 'direct_record_changed', 'user');
    refused(() => acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L1}=pass`, `${L2}=pass`, `${L3}=pass`] }), 'direct_record_changed', 'user');
    refused(() => budgetDirect(repo, CHANGE, { runs: '60', ...CONSENT }), 'direct_record_changed', 'user');
    assert.ok(directStatus(repo, CHANGE).record_changed.length > 0);
    assert.deepEqual(actionOf(workflowStatus(repo, CHANGE), 'loop', 'tests').blocked_by.includes('direct_record_changed'), true);
  }
  // The user's own revision keeps the record whole.
  writeFileSync(file, saved);
  budgetDirect(repo, CHANGE, { runs: '3', ...CONSENT });
  assert.equal(run(repo, L2, [T_SUCCESS]).budget.used, 3);
  // The user can still end a loop whose record was changed.
  writeFileSync(file, `${JSON.stringify({ ...readDirect(repo, CHANGE), budget: { runs: 99 } }, null, 2)}\n`);
  assert.equal(endDirectLoop(repo, CHANGE, CONSENT).loop_ended.state, 'ended');
});

test('a timed-out runner is stopped with every process it started', (t) => {
  const marker = `genesis-edd-hang-${process.pid}-${Date.now()}`;
  const { repo } = directProject(t, { outcomes: { $hang: marker } });
  start(repo);
  const result = run(repo, L1, [T_FAILURE], { timeout: 1 });
  assert.equal(result.run.timed_out, true);
  assert.equal(result.run.tests[T_FAILURE], 'not_run');
  let left = true;
  for (let tries = 0; left && tries < 20; tries += 1) {
    left = spawnSync('pgrep', ['-f', marker]).status === 0;
    if (left) spawnSync('sleep', ['0.1']);
  }
  assert.equal(left, false, 'the process the runner started was stopped');
});

test('a judgment against a failing or missing result and a delegated requirement show in the acceptance', (t) => {
  const { repo, root } = directProject(t);
  writeSpec(repo, SPECS.two.replace('revision: 1', 'revision: 2').replace('  REQ-submit-success:\n    source: success\n    state: explicit', '  REQ-submit-success:\n    source: success\n    state: proposed'));
  confirmSpec(repo, CHANGE, { rules: 'REQ-submit-success', by: USER, ref: REF, quote: '你决定', delegated: true });
  exportSpec(repo, CHANGE);
  const started = start(repo);
  assert.equal(started.must_show.start[0].delegated_lines, 2);
  assert.deepEqual(started.lines.filter((entry) => entry.shown_as).map((entry) => entry.line), [L2, L3]);
  const status = directStatus(repo, CHANGE);
  assert.deepEqual(status.must_show.lines_to_judge.map((entry) => [entry.line, entry.shown_as ?? null]),
    [[L1, null], [L2, "agent's choice, authorised by the user"], [L3, "agent's choice, authorised by the user"]]);
  // The user passes a line whose test has no result on this code.
  setOutcomes(repo, { 'tests/test_notify.py::test_gone': 'absent', test_skipped: 'skip' });
  run(repo, L1, ['test_skipped']);
  const result = acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L1}=pass`, `${L2}=pass`, `${L3}=pass`] });
  const record = readJSON(path.join(root, 'direct-accepted.json'));
  assert.deepEqual([record.lines[0].classification, record.lines[0].overrode, record.lines[1].shown_as], ['not_run', 'not_run', "agent's choice, authorised by the user"]);
  assert.match(record.strength.sentence, /3 lines judged by the user, 1 of them against a failing or missing test result\.$/);
  assert.deepEqual(result.must_show.judged.map((entry) => [entry.line, entry.overrode ?? null, entry.shown_as ?? null]),
    [[L1, 'not_run', null], [L2, null, "agent's choice, authorised by the user"], [L3, null, "agent's choice, authorised by the user"]]);
});

test('after a direct loop ends without acceptance the path is the user\'s choice again; a spec import ends a live direct loop; loop status follows a later eval acceptance', (t) => {
  const { repo, root, exported } = directProject(t);
  start(repo);
  endDirectLoop(repo, CHANGE, {});
  const flow = workflowStatus(repo, CHANGE);
  assert.equal(flow.suggestion.decision, 'path', JSON.stringify(flow.suggestion));
  assert.ok(actionOf(flow, 'loop', 'start', '--direct').allowed);

  start(repo);
  const handoff = readJSON(exported.file);
  const { id, context, source, ...rest } = handoff;
  rest.requirements[0].statement = `${rest.requirements[0].statement} Imported.`;
  writeFileSync(path.join(repo, 'imported.json'), JSON.stringify(rest));
  const response = cli(['spec', 'import', CHANGE, '--handoff', 'imported.json', '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  assert.equal(response.json.ends_loop, true);
  assert.equal(response.json.direct_loop_ended.reason, 'export_changed');
  assert.equal(readDirect(repo, CHANGE).state, 'ended');

  // Without loop.json, the committed eval acceptance says which loop is later.
  assert.equal(routesToDirect(repo, CHANGE), true);
  writeFileSync(path.join(root, 'accepted.json'), JSON.stringify({ accepted: { by: USER, ref: REF, at: new Date(Date.now() + 60_000).toISOString() } }));
  assert.equal(routesToDirect(repo, CHANGE), false);
  writeFileSync(path.join(root, 'accepted.json'), JSON.stringify({ accepted: { by: USER, ref: REF, at: '2000-01-01T00:00:00.000Z' } }));
  assert.equal(routesToDirect(repo, CHANGE), true);
});

test('one run binds each test to its own lines with --bind: two runs, before and after the change, give every line its test evidence', (t) => {
  const { repo } = directProject(t, { outcomes: { [T_FAILURE]: 'fail', [T_SUCCESS]: 'fail' } });
  start(repo);
  const before = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_FAILURE}`, `${L2},${L3}=${T_SUCCESS}`] });
  assert.deepEqual(before.run.bound, { [T_FAILURE]: [L1], [T_SUCCESS]: [L2, L3] });
  assert.deepEqual(before.run.tests, { [T_FAILURE]: 'failed', [T_SUCCESS]: 'failed' });
  setOutcomes(repo, {});
  runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_FAILURE}`, `${L2},${L3}=${T_SUCCESS}`] });
  const status = directStatus(repo, CHANGE, { full: true });
  assert.deepEqual(status.counts, { test_evidence: 3, needs_judgment: 0, failing: 0, not_run: 0 });
  assert.deepEqual(lineOf(status, L1).tests.map((entry) => entry.id), [T_FAILURE], 'a test binds only to its own lines');
  assert.deepEqual(lineOf(status, L2).tests.map((entry) => entry.id), [T_SUCCESS]);
  assert.deepEqual([status.runs.used, status.runs.runs], [2, 20]);

  // --lines and --bind together: the tests after -- take every --lines line.
  const both = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_FAILURE}`], lines: [L3], tests: ['tests/test_notify.py::test_extra'] });
  assert.deepEqual(both.run.bound, { [T_FAILURE]: [L1], 'tests/test_notify.py::test_extra': [L3] });

  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: ['no-equals-sign'] }), 'bind_invalid', 'agent');
  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: [`REQ-nope:1:1=${T_FAILURE}`] }), 'line_unknown', 'agent');
  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', lines: [L1] }), 'tests_missing', 'agent');
  refused(() => runDirectTests(repo, CHANGE, { run: 'unit' }), 'tests_missing', 'agent');
  const viaCli = cli(['loop', 'tests', CHANGE, '--run', 'unit', '--bind', `${L1}=${T_FAILURE}`, '--repo', repo]);
  assert.equal(viaCli.status, 0, viaCli.stderr || viaCli.stdout);
  assert.deepEqual(JSON.parse(viaCli.stdout).run.bound, { [T_FAILURE]: [L1] });
});

test('at the base, the change\'s test files and --keep paths come from the project as it is now, and a relative runner program is the project\'s', (t) => {
  const { repo, base } = directProject(t, { branch: true, baseOutcomes: { $require_files: true, [T_NEW]: 'fail' }, outcomes: { $require_files: true } });
  // The change's test file and helper exist only on the branch; the runner's
  // program sits in an ignored folder, as a virtual environment does.
  mkdirSync(path.join(repo, 'tests'), { recursive: true });
  writeFileSync(path.join(repo, 'tests/test_new.py'), 'test file of the change\n');
  writeFileSync(path.join(repo, 'tests/helper.txt'), 'helper\n');
  writeFileSync(path.join(repo, '.gitignore'), '.venv/\n');
  commit(repo, 'Write the change tests');
  mkdirSync(path.join(repo, '.venv/bin'), { recursive: true });
  symlinkSync(process.execPath, path.join(repo, '.venv/bin/node'));
  startDirect(repo, CHANGE, { ...CONSENT, runners: [`unit=${JSON.stringify(['.venv/bin/node', 'tools/junit-runner.mjs', '{report}'])}`] });
  assert.equal(readDirect(repo, CHANGE).base.base_commit, base);

  // The base lacks tests/test_new.py; the run takes it from the project, so the
  // test is collected and fails on the base's code.
  const atBase = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true });
  assert.equal(atBase.run.start_error, undefined, JSON.stringify(atBase.run));
  assert.deepEqual(atBase.run.from_project, ['tests/test_new.py']);
  const recorded = JSON.parse(readFileSync(path.join(repo, '.genesis/edd', CHANGE, 'direct/runs.jsonl'), 'utf8').trim().split('\n')[0]).from_project;
  assert.deepEqual(recorded.map(({ path: file, from }) => [file, from]), [['tests/test_new.py', 'test']]);
  assert.match(recorded[0].digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(atBase.run.program_from_project, true, 'the checkout has no .venv, so the program is the project\'s');
  assert.equal(atBase.run.tests[T_NEW], 'failed');
  // --keep takes a helper the tests need from the project too.
  const kept = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true, keep: ['tests/helper.txt'] });
  assert.equal(kept.run.tests[T_NEW], 'failed');
  assert.deepEqual(kept.run.from_project, ['tests/helper.txt', 'tests/test_new.py']);
  assert.equal(git(repo, ['worktree', 'list']).split('\n').length, 1);
  runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`] });
  const status = directStatus(repo, CHANGE, { full: true });
  assert.equal(lineOf(status, L1).classification, 'test_evidence');
  assert.equal(lineOf(status, L1).tests[0].seen_failing, true);
  // The recorded argv keeps the program as written, so the run is not counted as forged.
  assert.equal(status.runs.used, 3);
  assert.deepEqual(status.runs.broken ?? [], []);
  // What the base runs took beyond their test files is shown, and is part of what the user accepts on.
  assert.ok(status.warnings.some((warning) => warning.includes('tests/helper.txt') && warning.includes('the runner program')), JSON.stringify(status.warnings));

  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], keep: ['tests/helper.txt'] }), 'keep_without_base', 'agent');
  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true, keep: ['../outside'] }), 'keep_invalid', 'agent');
  refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true, keep: ['tests/nope.txt'] }), 'keep_missing', 'agent');
  const accepted = acceptDirect(repo, CHANGE, { ...CONSENT, judge: [`${L2}=pass`, `${L3}=pass`] });
  const record = readJSON(path.join(repo, '.genesis/edd', CHANGE, 'direct-accepted.json'));
  assert.ok(record.runs.some((entry) => entry.base_commit && entry.from_project.some((taken) => taken.path === 'tests/helper.txt' && taken.from === 'keep')), JSON.stringify(record.runs));
  assert.ok(accepted);
});

test('a base run refuses paths that leave the project or name .git, copies relative links as written, prefers a program the base has, and refuses a failed copy without counting it', (t) => {
  const { repo, base } = directProject(t, { branch: true, baseOutcomes: { $require_files: true, [T_NEW]: 'fail' }, outcomes: { $require_files: true } });
  const outside = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, 'secret.txt'), 'secret\n');
  mkdirSync(path.join(repo, 'tests/fix'), { recursive: true });
  writeFileSync(path.join(repo, 'tests/test_new.py'), 'test file of the change\n');
  writeFileSync(path.join(repo, 'app/data.txt'), 'NEW app data\n');
  symlinkSync('../../app/data.txt', path.join(repo, 'tests/fix/data.txt'));
  symlinkSync(outside, path.join(repo, 'outlink'));
  commit(repo, 'Write the change tests');
  start(repo);
  const refusedKeep = (keep, code) => refused(() => runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true, keep: [keep] }), code, 'agent');
  for (const keep of ['outlink/secret.txt', './.git', '.GIT', '.git/hooks', 'tests/../app', '/etc/hosts', 'C:\\x']) refusedKeep(keep, 'keep_invalid');
  // A test id naming a file through a link that leaves the project takes nothing.
  const throughLink = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=outlink/secret.txt::t`], atBase: true });
  assert.deepEqual(throughLink.run.from_project, []);

  // A folder with a relative link is copied with the link as written, so it reads the base's file.
  const folder = runDirectTests(repo, CHANGE, { run: 'unit', bind: [`${L1}=${T_NEW}`], atBase: true, keep: ['tests/fix/'] });
  assert.deepEqual(folder.run.from_project, ['tests/fix', 'tests/test_new.py']);
  // The runner (node, absolute) needed nothing from the project.
  assert.equal(folder.run.program_from_project, undefined);
  assert.equal(git(repo, ['worktree', 'list']).split('\n').length, 1);

  // A path that is a file at the base and a folder now cannot be copied: refused, nothing counted or left behind.
  const used = directStatus(repo, CHANGE).runs.used;
  const reports = () => readdirSync(os.tmpdir()).filter((entry) => entry.startsWith('genesis-edd-report-')).length;
  const reportsBefore = reports();
  rmSync(path.join(repo, 'app/outcomes.json'));
  mkdirSync(path.join(repo, 'app/outcomes.json'));
  writeFileSync(path.join(repo, 'app/outcomes.json/inner.txt'), 'x\n');
  refusedKeep('app/outcomes.json', 'base_overlay_failed');
  assert.equal(directStatus(repo, CHANGE).runs.used, used);
  assert.equal(git(repo, ['worktree', 'list']).split('\n').length, 1);
  assert.equal(reports(), reportsBefore);
  assert.equal(base.length, 40);
});
