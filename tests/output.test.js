// Output tests: the short shapes the CLI prints by default, one-line JSON when
// stdout is not a terminal, and --full, which prints the shape of the
// functions of src/ (that of 0.6.3). Nothing of must_show or must_decide is
// left out of a short shape.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { digest, readJSON } from '../src/project.js';
import { reviewFile } from '../src/eval.js';
import { reviewEval } from '../src/confirm.js';
import { loopStatus } from '../src/loop.js';
import { workflowStatus } from '../src/workflow.js';
import { jsonText, shortCheck } from '../src/output.js';
import { codeSnapshot } from '../src/run.js';
import { AFTER, CHANGE, CONSENT_FLAGS, cli, confirmChecks, readyProject } from './helpers/edd.js';
import { changeCode, fullRun, inLoop, reviewRun, FAILURE, SUCCESS } from './helpers/loop.js';

// Runs the CLI, expects exit 0, and returns its JSON; stdout is one line.
function ran(args) {
  const result = cli(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 1, 'stdout is not a terminal, so the JSON is on one line');
  return result.json;
}

// The paths a file list of a short reviewer brief stands for.
const expand = (list) => [...list.files, ...list.packages.flatMap((id) => list.each_package.map((entry) => entry.replace('/*/', `/${id}/`)))].sort();

test('jsonText indents for a terminal and writes one line otherwise', () => {
  const value = { a: [1, { b: null }] };
  assert.equal(jsonText(value, { isTTY: true }), JSON.stringify(value, null, 2));
  assert.equal(jsonText(value, { isTTY: false }), JSON.stringify(value));
  assert.equal(jsonText(value, undefined), JSON.stringify(value));
});

test('eval review prints each line once, must_decide once, the template as a file and the reviewer\'s files by package; --full prints the whole result', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  const full = ran(['eval', 'review', CHANGE, '--repo', repo, '--full']);
  assert.deepEqual(full, JSON.parse(JSON.stringify(reviewEval(repo, CHANGE))));
  const short = ran(['eval', 'review', CHANGE, '--repo', repo]);
  // must_show is whole, and its digest is the one a confirmation records.
  assert.deepEqual(short.must_show, full.must_show);
  assert.equal(short.shown, full.shown);
  assert.equal(digest(JSON.stringify(short.must_show)), short.shown);
  assert.deepEqual(short.must_show.must_decide, full.must_decide);
  assert.equal(short.must_decide, undefined);
  // lines keeps, in the order of must_show.lines, what must_show.lines does not hold.
  assert.deepEqual(short.lines.map((line) => line.package), full.must_show.lines.map((line) => line.package));
  assert.deepEqual(short.lines.map((line) => line.counterexamples), full.lines.map((line) => line.counterexamples));
  assert.ok(short.lines.every((line) => line.then === undefined && line.checks === undefined), JSON.stringify(short.lines));
  assert.deepEqual(short.fixtures[FAILURE], { author: ['pass', 'fail', 'unknown'], review: ['review-c1'] });
  assert.deepEqual(Object.keys(short.fixtures), [FAILURE, SUCCESS]);
  // Without --template nothing is written, and the size of the template is given.
  assert.deepEqual(short.review_template, { file: null, lines: full.review_template.lines.length });
  // The reviewer's files: the same paths, the files of every package once.
  for (const key of ['give', 'withhold']) {
    assert.deepEqual(short.reviewer_brief[key].packages, [FAILURE, SUCCESS]);
    assert.deepEqual(expand(short.reviewer_brief[key]), [...full.reviewer_brief[key]].sort(), key);
    assert.ok(short.reviewer_brief[key].each_package.includes(`.genesis/edd/${CHANGE}/evals/*/tests/checks.json`) || key === 'withhold');
  }
  assert.deepEqual(short.reviewer_brief.lines, full.reviewer_brief.lines);
  assert.deepEqual([short.reviewer_brief.first, short.reviewer_brief.then], [full.reviewer_brief.first, full.reviewer_brief.then]);
  // Everything else is as --full prints it.
  const changed = ['lines', 'fixtures', 'must_decide', 'reviewer_brief', 'review_template'];
  for (const key of Object.keys(full).filter((entry) => !changed.includes(entry))) assert.deepEqual(short[key], full[key], key);
  assert.deepEqual(Object.keys(short).filter((key) => !(key in full)), ['fixtures']);
  assert.ok(JSON.stringify(short).length < JSON.stringify(full).length);
});

test('eval review --template writes the review template, as --full shows it, to the file named, and never to a file inside the project', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  const file = path.join(project.tools.directory, 'template', 'review-template.json');
  const short = ran(['eval', 'review', CHANGE, '--repo', repo, '--template', file]);
  assert.deepEqual(short.review_template, { file, lines: 3 });
  const full = ran(['eval', 'review', CHANGE, '--repo', repo, '--full']);
  assert.deepEqual(readJSON(file), full.review_template);
  // The answers are written from it, and confirmed as before.
  const answers = { ...readJSON(file), review: { origin: 'review', note: 'Synthetic review.' } };
  answers.lines = answers.lines.map((line) => ({ ...line, verdict: 'faithful', note: 'Synthetic verdict.' }));
  writeFileSync(reviewFile(repo, CHANGE), `${JSON.stringify(answers, null, 2)}\n`);
  const confirmed = ran(['eval', 'confirm', CHANGE, '--repo', repo, '--verdicts', reviewFile(repo, CHANGE), ...CONSENT_FLAGS]);
  assert.deepEqual(confirmed.summary.verdicts, { faithful: 3 });
  // Nothing inside the project is written to: not review.json, the
  // confirmation, a proof record, a package, the kit, nor the working tree,
  // where the template would change the code the runs see.
  const root = path.join(repo, '.genesis/edd', CHANGE);
  const records = [reviewFile(repo, CHANGE), path.join(root, 'confirmed.json'), path.join(root, 'checks', FAILURE, 'check.json')];
  const before = records.map((file) => readFileSync(file, 'utf8'));
  const code = codeSnapshot(repo).snapshot.digest;
  const created = [path.join(root, `evals/${FAILURE}/template.json`), path.join(repo, '.genesis/edd/harness/template.json'), path.join(repo, 'review-template.json'),
    path.join(root, 'template.json')];
  for (const target of [...records, ...created]) {
    const refused = cli(['eval', 'review', CHANGE, '--repo', repo, '--template', target]);
    assert.equal(refused.status, 1, target);
    assert.match(refused.json.error, /^--template .* is inside the project/, target);
  }
  assert.deepEqual(records.map((file) => readFileSync(file, 'utf8')), before);
  assert.deepEqual(created.filter((file) => existsSync(file)), []);
  assert.equal(codeSnapshot(repo).snapshot.digest, code);
});

test('the reviewer\'s brief says how to get the review template it tells the reviewer to answer from', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  const short = ran(['eval', 'review', CHANGE, '--repo', repo]);
  assert.equal(short.review_template.file, null);
  assert.match(short.reviewer_brief.then, /from the review_template of this review \(`eval review --template FILE` writes it to FILE, outside the project\)/);
});

test('eval confirm prints the record\'s file and a summary, with must_decide and every other field; --full echoes the record', (t) => {
  const project = readyProject(t, { confirm: false });
  const { repo } = project;
  confirmChecks(project);
  const args = ['eval', 'confirm', CHANGE, '--repo', repo, '--verdicts', reviewFile(repo, CHANGE), '--by', 'Dana', '--ref', 'thread 2'];
  const short = ran(args);
  const record = readJSON(short.file);
  assert.equal(short.confirmation, undefined);
  assert.deepEqual(short.summary, {
    id: record.id, spec: record.spec, shown: record.shown, confirmed: record.confirmed, packages: [FAILURE, SUCCESS], lines: 3, verdicts: { faithful: 3 },
    run_plan: { tier: 'light', attempts: record.run_plan.attempts, agent: record.run_plan.agent, model: null, budget: record.run_plan.budget, max_cost: record.run_plan.max_cost },
  });
  assert.equal(short.summary.confirmed.kind, 'revision');
  assert.deepEqual(short.must_decide, record.must_decide);
  const full = ran([...args, '--full']);
  const again = readJSON(full.file);
  const { earlier, ...entry } = again;
  assert.deepEqual(full.confirmation, entry);
  assert.ok(Array.isArray(earlier) && earlier.length === 2);
  // The rest is the same in both shapes.
  const keys = Object.keys(full).filter((key) => key !== 'confirmation');
  assert.deepEqual(Object.keys(short).filter((key) => key !== 'summary'), keys);
  for (const key of keys.filter((entry) => !['file', 'must_decide', 'suggestion'].includes(entry))) assert.deepEqual(short[key], full[key], key);
});

test('eval check prints one entry per package without digests, times or empty usage fields; --full prints check.json\'s shape', (t) => {
  const first = readyProject(t, { check: false });
  const short = ran(['eval', 'check', CHANGE, '--repo', first.repo]);
  assert.equal(short.passed, true);
  assert.deepEqual(short.proved, [FAILURE, SUCCESS]);
  assert.deepEqual(short.cases.map((item) => item.case), [FAILURE, SUCCESS]);
  for (const item of short.cases) {
    assert.deepEqual(Object.keys(item), ['case', 'passed', 'recorded', 'ran', 'probe', 'usage'], JSON.stringify(item));
    assert.deepEqual(item.probe, { ok: true });
    assert.ok(Object.values(item.usage).every((value) => value !== null), JSON.stringify(item.usage));
  }
  assert.deepEqual(short.cases[0].ran, ['pass', 'fail', 'unknown', 'review-c1']);
  const second = readyProject(t, { check: false });
  const full = ran(['eval', 'check', CHANGE, '--repo', second.repo, '--full']);
  const record = readJSON(path.join(second.root, 'checks', FAILURE, 'check.json'));
  const { kept_fixtures: kept, ran_fixtures: ranFixtures, recorded, ...summary } = full.cases[0];
  assert.deepEqual([kept, ranFixtures, recorded], [[], ['pass', 'fail', 'unknown', 'review-c1'], true]);
  assert.deepEqual(Object.keys(summary), Object.keys(record));
  assert.equal(full.cases[0].usage.cost_usd, null);
  for (const key of ['passed', 'proved', 'already_proved', 'skipped', 'failed', 'host_env', 'jobs', 'suggestion']) assert.deepEqual(short[key], full[key], key);
});

test('a short eval check keeps what did not hold: the fixtures that failed, a probe that judged, and a package that changed while it was checked', () => {
  const usage = { minutes: 0.1, attempts: 2, reported: 0, cost_usd: null, n_input_tokens: null, n_cache_tokens: null, n_output_tokens: null };
  const result = { change: CHANGE, passed: false, cases: [{
    schema_version: '1.1', case: FAILURE, checked_at: 'now', task_digest: 'sha256:t', run_digest: 'sha256:r', proof_digest: null, passed: false,
    fixtures: [{ name: 'pass', expect: { c1: 'pass' }, got: { c1: 'pass' }, execution: { status: 'completed' }, ok: true, fixture_digest: 'sha256:a', package_digest: 'sha256:p' },
      { name: 'patch', expect: { c1: 'fail' }, got: { c1: 'pass' }, execution: { status: 'completed' }, ok: false, fixture_digest: 'sha256:b', package_digest: 'sha256:p', kind: 'code_patch' }],
    usage, probe: { run_digest: 'sha256:r', agent: 'nop', execution: { status: 'completed' }, results: { c1: 'fail' }, unexpected: ['c1'], ok: false, usage },
    host_env: { mode: 'none', names: [] }, jobs: 2, ran_alone: ['live dependency'], stop_grace: { period: '0s', kept: ['db'] },
    package_changed_during_check: true, changed_files: [`${FAILURE}/tests/test.sh`], recorded: false,
  }], already_proved: [], skipped: [], proved: [], failed: { probe_judged: [FAILURE], probe_errored: [], fixture_failed: [FAILURE], package_changed_during_check: [FAILURE] },
  host_env: { mode: 'none', names: [], declared: [], withheld: [], declared_in: {} }, jobs: 2, suggestion: null };
  assert.deepEqual(shortCheck(result).cases, [{
    case: FAILURE, passed: false, recorded: false, ran: ['pass', 'patch'],
    failed: [{ name: 'patch', expect: { c1: 'fail' }, got: { c1: 'pass' }, execution: { status: 'completed' }, kind: 'code_patch' }],
    probe: { ok: false, execution: { status: 'completed' }, results: { c1: 'fail' }, unexpected: ['c1'] },
    usage: { minutes: 0.1, attempts: 2, reported: 0 }, stop_grace: { period: '0s', kept: ['db'] },
    ran_alone: ['live dependency'], package_changed_during_check: true, changed_files: [`${FAILURE}/tests/test.sh`],
  }]);
  assert.deepEqual(shortCheck(result).failed, result.failed);
});

test('loop status lists by default only the checks that did not pass in a run or at the baseline; --all and --full list every check', (t) => {
  const project = inLoop(t);
  const { repo } = project;
  // FAILURE/c1 is fixed, SUCCESS/c1 breaks, SUCCESS/c2 passes throughout.
  changeCode(repo, { [FAILURE]: { c1: 'pass' }, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'half way');
  fullRun(repo);
  const full = ran(['loop', 'status', CHANGE, '--repo', repo, '--full']);
  assert.deepEqual(full, JSON.parse(JSON.stringify(loopStatus(repo, CHANGE))));
  assert.deepEqual(ran(['loop', 'status', CHANGE, '--repo', repo, '--all']), full);
  const short = ran(['loop', 'status', CHANGE, '--repo', repo]);
  assert.deepEqual(short.checks.map((entry) => `${entry.case}/${entry.check}`), [`${FAILURE}/c1`, `${SUCCESS}/c1`]);
  assert.deepEqual(short.checks, full.checks.filter((entry) => !(entry.case === SUCCESS && entry.check === 'c2')));
  assert.equal(short.checks_omitted, 1);
  assert.deepEqual(Object.keys(short), Object.keys(full).flatMap((key) => (key === 'checks' ? ['checks', 'checks_omitted'] : [key])));
  for (const key of Object.keys(full).filter((entry) => entry !== 'checks')) assert.deepEqual(short[key], full[key], key);
});

test('workflow status leaves out the rules text by default and keeps it with --full, in every form of the command', (t) => {
  const { repo } = readyProject(t, { confirm: false });
  const full = ran(['workflow', 'status', CHANGE, '--repo', repo, '--full']);
  assert.deepEqual(full, JSON.parse(JSON.stringify(workflowStatus(repo, CHANGE))));
  assert.ok(full.rules.user_confirms_checks);
  const { rules, ...rest } = full;
  assert.deepEqual(ran(['workflow', 'status', CHANGE, '--repo', repo]), rest);
  // The forms that name a stage say that it is ignored.
  const checked = ran(['workflow', 'check', 'run-eval', CHANGE, '--repo', repo]);
  assert.deepEqual([checked.rules, checked.stage_ignored], [undefined, 'run-eval']);
  assert.deepEqual(ran(['run-eval', CHANGE, '--repo', repo, '--full']).rules, full.rules);
  // must_show of the decisions pending now is whole.
  assert.deepEqual(rest.must_show, full.must_show);
});

test('loop accept prints the record\'s file, a summary and must_show; --full echoes the record; eval review keeps must_decide whole once there is one', (t) => {
  const project = inLoop(t);
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  reviewRun(project, run.run_id);
  const full = ran(['loop', 'accept', CHANGE, '--repo', repo, '--run', run.run_id, '--by', 'Dana', '--ref', 'review thread 12', '--full']);
  assert.deepEqual(full.accepted, readJSON(full.file));
  assert.equal(full.summary, undefined);
  // A second acceptance is refused in either shape; a refusal keeps its shape.
  const again = cli(['loop', 'accept', CHANGE, '--repo', repo, '--run', run.run_id, '--by', 'Dana', '--ref', 'review thread 13']);
  assert.equal(again.status, 1);
  assert.ok(again.json.gaps.some((gap) => gap.code === 'already_accepted'));
  // After an acceptance the review has decisions to show: they are whole in must_show.
  const review = ran(['eval', 'review', CHANGE, '--repo', repo, '--full']);
  const short = ran(['eval', 'review', CHANGE, '--repo', repo]);
  assert.ok(review.must_decide.length > 0, JSON.stringify(review.must_decide));
  assert.deepEqual(short.must_show.must_decide, review.must_decide);
  assert.deepEqual(short.must_show, review.must_show);
  assert.equal(short.must_decide, undefined);
});

test('Windows native JSON pipes are ASCII-safe and round-trip Unicode keys, paths and emoji', () => {
  const data = { '中文路径': 'C:\\项目\\草稿 📬', text: 'quote " and \\u3042' };
  const pipe = jsonText(data, { isTTY: false }, 'win32');
  assert.doesNotMatch(pipe, /[^\x00-\x7f]/);
  assert.deepEqual(JSON.parse(pipe), data);
  assert.match(jsonText(data, { isTTY: true }, 'win32'), /草稿/);
  assert.match(jsonText(data, {}, 'linux'), /草稿/);
});
