// Real pinned OpenSpec, staging, Python client, receipt verification and
// trial reader. Only the Cloud HTTP exchange is synthetic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ROOT, readJSON } from '../src/project.js';
import { readCheckRecord, syncEval, validateEval } from '../src/eval.js';
import { reviewEval } from '../src/confirm.js';
import { combineReview } from '../src/plan.js';
import { checkEval } from '../src/run.js';
import { CHANGE, commit, editChecks, git, readyProject } from './helpers/edd.js';
import { FAILURE, SUCCESS } from './helpers/run.js';

const cloud = { env: 'instabox', authorizeUpload: true, jobs: 3 };
const hosted = { proofProvider: 'instabox' };
const docker = { proofProvider: 'docker' };

function offline(t, { repo, tools, root }) {
  const py = execFileSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).trim();
  const dir = tools.directory;
  const trace = path.join(dir, 'sent');
  const vars = { GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PACKAGE_TEST_TRACE: trace, PACKAGE_TEST_MODE: 'ok', TMPDIR: dir };
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(vars)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  Object.assign(process.env, vars, { GENESIS_EDD_HARBOR: 'not JSON', PATH: dir + path.delimiter + previous.PATH });
  writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\ntouch "${dir}/local"\nexit 1\n`, { mode: 0o755 });
  writeFileSync(path.join(dir, 'python3'), `#!/bin/sh
if [ "$1" = -I ] && [ "$2" = -B ] && [ "$4" = --reconcile-attempt ]; then
  shift 2
  set -- -I "$@"
fi
if [ "$1" = -I ] && [ "$2" = "${path.join(ROOT, 'src/hosted_client.py')}" ]; then
  shift
  exec "${py}" -I -B "${path.join(ROOT, 'tests/helpers/package-proof-runner.py')}" "$@"
fi
if [ "$1" = -I ] && [ "$2" != -B ]; then exit 91; fi
exec "${py}" "$@"\n`, { mode: 0o755 });
  const check = (extra = {}) => {
    try { return checkEval(repo, CHANGE, { ...cloud, ...extra }); }
    finally {
      assert.equal(existsSync(path.join(dir, 'local')), false, 'no local Docker probe or fallback');
      assert.deepEqual(readdirSync(dir).filter((name) => /^(edd-cloud-proof-|genesis-edd-fixture-)/.test(name)), []);
    }
  };
  const calls = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const record = (id, file = 'check.json') => path.join(root, 'checks', id, file);
  const restore = () => { process.env.PATH = previous.PATH; tools.harbor(true); };
  return { check, calls, record, restore };
}

test('Cloud package checks require explicit upload and runner access and reject host variables without local fallback', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { check, calls } = offline(t, project);
  for (const authorizeUpload of [false, undefined, 'true']) assert.throws(() => check({ authorizeUpload }), { code: 'upload_not_authorized' });
  assert.throws(() => check({ env: 'docker' }), /requires --env instabox/);
  assert.throws(() => check({ env: 'other' }), /docker or instabox/);
  for (const options of [{ yes: true }, { allowEnv: ['SECRET'] }]) assert.throws(() => check(options), { code: 'cloud_host_env_unsupported' });
  process.env.GENESIS_EDD_RUNNER_URL = 'invalid';
  assert.throws(() => check(), (error) => error.gaps.some((gap) => gap.code === 'runner_access_missing'));
  appendFileSync(path.join(project.root, 'evals', FAILURE, 'task.toml'), '\n[environment.env]\nX="${SYNTHETIC:-default}"\n');
  assert.throws(() => check({ case: FAILURE }), { code: 'cloud_host_env_unsupported' });
  assert.deepEqual(calls(), []);
});

test('Cloud checks isolate both caches, retain auditable proofs without logs and reuse only unchanged fixtures', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { repo, root } = project;
  assert.equal(checkEval(repo, CHANGE).passed, true);
  const { check, calls, record, restore } = offline(t, project);
  const read = () => readCheckRecord(repo, CHANGE, FAILURE, hosted);
  const file = record(FAILURE);
  assert.equal(read(), null);
  const local = readJSON(file);
  writeFileSync(file, JSON.stringify({ ...local, provider: 'instabox' }));
  assert.equal(read(), null);
  writeFileSync(file, JSON.stringify(local));
  const result = check();
  assert.equal(result.provider, 'instabox');
  assert.deepEqual(result.already_proved, []);
  assert.equal(result.passed, true, result.passed ? '' : JSON.stringify(result.failed) + readFileSync(record(FAILURE, '_probe/logs/harbor.log'), 'utf8'));
  assert.equal(readCheckRecord(repo, CHANGE, FAILURE, docker), null);
  const saved = read();
  assert.equal(saved.provider, 'instabox');
  assert.deepEqual(saved.probe.results, { c1: 'unknown' });
  assert.deepEqual(saved.fixtures.map((f) => f.got.c1).sort(), ['fail', 'fail', 'pass', 'unknown']);
  assert.doesNotMatch(JSON.stringify(saved), /NEVER_SEND|principal_sha256|synthetic.invalid/);
  for (const row of [saved.probe, ...saved.fixtures]) {
    const name = row.name ?? '_probe';
    assert.equal(existsSync(record(FAILURE, `${name}/logs`)), false);
    assert.equal(existsSync(record(FAILURE, `${name}/cloud-1.tgz`)), true);
    assert.match(row.proof.context_sha256, /^[0-9a-f]{64}$/);
    const [receipt] = row.cloud_attempts;
    assert.match(receipt.job, /^[0-9a-f]{32}$/);
    assert.match(receipt.input_sha256, /^[0-9a-f]{64}$/);
    assert.match(receipt.audit.result_sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(calls().find((post) => post.job === receipt.job).proof, row.proof);
  }
  const count = calls().length;
  assert.deepEqual(check().already_proved.sort(), [FAILURE, SUCCESS]);
  assert.equal(calls().length, count);
  writeFileSync(file, JSON.stringify({ ...saved, fixtures: [] }));
  assert.ok(validateEval(repo, CHANGE, hosted).cases.find((c) => c.id === FAILURE).integration.missing.includes('check'));
  for (const change of [
    (v) => { v.probe.proof.context_sha256 = '0'.repeat(64); },
    (v) => { v.fixtures[0].cloud_attempts[0].input_sha256 = '0'.repeat(64); },
    (v) => { v.probe.cloud_attempts[0].audit.cleanup_verified = false; },
    (v) => { v.fixtures[0].cloud_attempts[0].job = '1'.repeat(32); },
    (v) => { v.fixtures[0].cloud_attempts[0].audit.result_sha256 = '0'.repeat(64); },
  ]) {
    const copy = structuredClone(saved);
    change(copy);
    writeFileSync(file, JSON.stringify(copy));
    assert.equal(read(), null);
  }
  writeFileSync(file, JSON.stringify(saved));
  appendFileSync(path.join(root, 'evals', FAILURE, 'tests/fixtures/pass.sh'), '\n# changed\n');
  const partial = check();
  assert.deepEqual(partial.cases[0].ran_fixtures, ['pass']);
  assert.deepEqual(partial.cases[0].probe, saved.probe);
  assert.equal(calls().length, count + 1);
  appendFileSync(record(FAILURE, 'pass/cloud-1.tgz'), 'changed');
  assert.equal(read(), null);
  restore();
  const again = checkEval(repo, CHANGE);
  assert.equal(again.passed, true);
  assert.deepEqual(again.already_proved, []);
  assert.ok(again.cases.every((c) => !c.kept_fixtures.length));
});

test('nonzero hosted status rejects even an already published fixture and probe', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { check, record } = offline(t, project);
  process.env.PACKAGE_TEST_MODE = 'nonzero';
  const result = check({ case: FAILURE });
  assert.deepEqual(result.failed.probe_errored, [FAILURE]);
  assert.deepEqual(result.failed.fixture_failed, [FAILURE]);
  assert.deepEqual(result.cases[0].fixtures[0].got, { c1: 'unknown' });
  for (const name of ['review-c1', '_probe']) {
    assert.equal(existsSync(record(FAILURE, `${name}/logs/attempt-1/result.tgz`)), true, readFileSync(record(FAILURE, `${name}/logs/harbor.log`), 'utf8'));
    assert.equal(existsSync(record(FAILURE, `${name}/check-results.json`)), false);
  }
});

test('Cloud fixtures keep TOML step order and a code patch stages only the copied application', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { repo, root } = project;
  const task = path.join(root, 'evals', FAILURE);
  const steps = ['start', 'finish'];
  for (const step of steps) {
    appendFileSync(path.join(task, 'task.toml'), `\n[[steps]]\nname = "${step}"\n`);
    const dir = path.join(task, 'steps', step);
    mkdirSync(path.join(dir, 'tests'), { recursive: true });
    writeFileSync(path.join(dir, 'instruction.md'), `Turn ${step} of the weekly report conversation.\n`);
    writeFileSync(path.join(dir, 'tests/test.sh'), `#!/bin/sh\n. "$(dirname "$0")/genesis.sh"\n${step === 'finish' ? 'gate c1 unknown "synthetic"' : ''}\nfinish\n`, { mode: 0o755 });
  }
  rmSync(path.join(task, 'instruction.md'));
  rmSync(path.join(task, 'tests/test.sh'));
  editChecks(repo, FAILURE, (d) => { d.checks[0].at = 'finish'; });
  rmSync(path.join(task, 'tests/fixtures/review-c1.sh'));
  mkdirSync(path.join(task, 'tests/fixtures/review-c1'));
  writeFileSync(path.join(task, 'tests/fixtures/review-c1/finish.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const tests = path.join(root, 'evals', SUCCESS, 'tests');
  editChecks(repo, SUCCESS, (d) => {
    Object.assign(d.checks[1], { kind: 'code_test', command: 'code/check.sh' });
    Object.assign(d.fixtures.find((f) => f.name === 'review-c2'), { kind: 'code_patch', expect: { c1: 'unknown', c2: 'fail' } });
  });
  mkdirSync(path.join(tests, 'code'));
  writeFileSync(path.join(tests, 'code/check.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(path.join(tests, 'test.sh'), '#!/bin/sh\n. "$(dirname "$0")/genesis.sh"\ngate c1 unknown "synthetic"\ngate_code c2 code/check.sh\nfinish\n');
  rmSync(path.join(tests, 'fixtures/review-c2.sh'));
  const code = path.join(repo, 'app/probe.json');
  writeFileSync(code, JSON.stringify({ [SUCCESS]: { c2: 'pass' } }) + '\n');
  commit(repo, 'Synthetic proof inputs');
  writeFileSync(code, JSON.stringify({ [SUCCESS]: { c2: 'fail' } }) + '\n');
  writeFileSync(path.join(tests, 'fixtures/review-c2.patch'), git(repo, ['diff', '--', 'app/probe.json']) + '\n');
  git(repo, ['checkout', '--', 'app/probe.json']);
  const { check, calls } = offline(t, project);
  const { plan } = check(previewOnly);
  const row = plan.packages.find(p => p.case === SUCCESS);
  assert.deepEqual(row.patches.map(p => p.fixture), ['review-c2']);
  assert.notEqual(row.patches[0].digest, row.digest);
  assert.ok(row.patches[0].bytes.application > 0);
  assert.ok(!row.fixtures.includes('review-c2'));
  assert.equal(check(previewOnly).plan.digest, plan.digest);
  const file = path.join(tests, 'fixtures/review-c2.patch');
  const patch = readFileSync(file, 'utf8');
  writeFileSync(file, patch.replace('"fail"', '"other"'));
  assert.throws(() => check({ approvedPlan: plan.digest }), { code: 'upload_plan_changed' });
  writeFileSync(file, patch);
  assert.equal(calls().length, 0);
  const result = check({ approvedPlan: plan.digest });
  assert.deepEqual(result.proved, [FAILURE, SUCCESS], JSON.stringify([result.skipped, result.failed]));
  const multi = readCheckRecord(repo, CHANGE, FAILURE, hosted);
  assert.deepEqual(multi.fixtures[0].proof.steps, steps);
  const patched = readCheckRecord(repo, CHANGE, SUCCESS, hosted);
  assert.equal(patched.probe.results.c2, 'pass');
  assert.deepEqual(patched.probe.exempt, ['c2']);
  assert.equal(patched.fixtures[1].proof.kind, 'package_patch');
  assert.equal(patched.fixtures[1].got.c2, 'fail');
  assert.equal(readJSON(code)[SUCCESS].c2, 'pass');
});

test('Cloud stability checks bind both attempts, reject a swapped VM receipt and count near misses', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { repo } = project;
  const standins = path.join(repo, '.genesis/edd/harness/standins');
  mkdirSync(standins, { recursive: true });
  writeFileSync(path.join(standins, 'desk.json'), JSON.stringify({ collections: { drafts: [] }, routes: [
    { method: 'POST', path: '/drafts', action: 'create', collection: 'drafts', id_prefix: 'generated-' },
  ] }));
  const request = { service: 'desk', method: 'POST', path: '/drafts', record: 1 };
  editChecks(repo, FAILURE, (d) => {
    d.schema_version = '1.2';
    d.checks[0].rule = { type: 'all', rules: [
      { ...request, type: 'stable', across: 'attempts', by: ['body.snapshot'], field: 'headers.idempotency-key' },
      { ...request, type: 'effect', count: 1, status: 'any' },
      { ...request, type: 'effect', where: { 'body.snapshot': 'item', 'headers.idempotency-key': { present: true } } },
    ] };
  });
  syncEval(repo, CHANGE);
  assert.deepEqual(validateEval(repo, CHANGE).cases.find((c) => c.id === FAILURE).errors, []);
  const { check, calls, record } = offline(t, project);
  process.env.PACKAGE_TEST_MODE = 'swap';
  const checked = check({ case: FAILURE });
  assert.equal(checked.cases.length, 1, JSON.stringify([checked.skipped, checked.gaps]));
  const first = checked.cases[0];
  assert.equal(first.fixtures[0].execution.status, 'error');
  assert.equal(existsSync(record(FAILURE, 'pass/check-results.json')), false);
  assert.deepEqual(calls().filter((c) => c.attempt === 2).map((c) => c.proof.fixture), ['pass']);
  process.env.PACKAGE_TEST_MODE = 'near';
  const next = check();
  assert.deepEqual(next.cases[0].ran_fixtures, ['pass']);
  assert.equal(next.cases[0].fixtures[0].got.c1, 'pass');
  assert.equal(next.gaps[0].code, 'near_miss_failed');
  process.env.PACKAGE_TEST_MODE = 'ok';
  assert.deepEqual(check().proved, [FAILURE]);
  const saved = readCheckRecord(repo, CHANGE, FAILURE, hosted);
  assert.deepEqual(saved.near_misses, { c1: 2 });
  const rows = saved.fixtures[0].cloud_attempts;
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].job, rows[1].job);
  assert.equal(rows[0].input_sha256, rows[1].input_sha256);
  rmSync(record(FAILURE, 'pass/cloud-2.tgz'));
  assert.equal(readCheckRecord(repo, CHANGE, FAILURE, hosted), null);
});

test('CRLF distribution is normalized; a broken sibling blocks the entire Cloud batch before upload', async (t) => {
  const project = readyProject(t, { check: false });
  const { check, calls } = offline(t, project);
  const { shellTemplate } = await import('../src/eval-shell.js');
  const tests = path.join(project.root, 'evals', SUCCESS, 'tests');
  const file = path.join(tests, 'genesis.sh');
  const lf = readFileSync(file, 'utf8');
  writeFileSync(file, lf.replaceAll('\n', '\r\n'));
  assert.equal(shellTemplate(file), lf);
  assert.throws(() => check(), { code: 'shell_crlf' });
  syncEval(project.repo, CHANGE);
  assert.equal(readFileSync(file, 'utf8'), lf);
  appendFileSync(path.join(tests, 'test.sh'), '\nif then\n');
  assert.throws(() => check(), { code: 'shell_syntax_invalid' });
  assert.deepEqual(calls(), []);
});

test('one reviewed batch binds all selected Cloud fixtures, kit and staged build inputs without granting reusable consent', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { check, calls } = offline(t, project);
  const preview = () => check({ authorizeUpload: false, planUpload: true });
  const { plan } = preview();
  assert.deepEqual(plan.packages.map((item) => item.case).sort(), [FAILURE, SUCCESS].sort());
  assert.ok(plan.packages.every((item) => item.probe && item.bytes.task > 0));
  assert.deepEqual(plan, preview().plan);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'),
    'eval', 'check', CHANGE, '--repo', project.repo, '--env', 'cloud', '--plan-upload', ...args], { encoding: 'utf8' }));
  assert.equal(cli('--case', SUCCESS, '--case', FAILURE).plan.digest, plan.digest);
  assert.equal(cli('--case', FAILURE).plan.packages.length, 1);
  assert.ok(plan.packages.every((item) => item.bytes.application > 0));
  const approvedPlan = plan.digest;
  assert.throws(() => check({ approvedPlan, authorizeUpload: false }), { code: 'upload_not_authorized' });
  assert.throws(() => check({ approvedPlan, case: FAILURE }), { code: 'upload_plan_changed' });
  assert.throws(() => check({ approvedPlan, timeout: 60 }), { code: 'upload_plan_changed' });
  const app = path.join(project.repo, 'app', 'results.json');
  const saved = readFileSync(app);
  appendFileSync(app, '\n');
  assert.throws(() => check({ approvedPlan }), { code: 'upload_plan_changed' });
  writeFileSync(app, saved);
  const input = path.join(project.root, 'evals', FAILURE, 'instruction.md');
  const original = readFileSync(input);
  appendFileSync(input, '\nOne more instruction\n');
  assert.throws(() => check({ approvedPlan }), { code: 'upload_plan_changed' });
  writeFileSync(input, original);
  assert.deepEqual(calls(), []);
  const result = check({ approvedPlan });
  assert.ok(result.passed, JSON.stringify(result.failed));
  assert.equal(calls().length, plan.max_jobs);
});

const previewOnly = { authorizeUpload: false, planUpload: true };

test('quota is fresh, outside the approval digest and blocks the whole batch before any upload', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { check, calls } = offline(t, project);
  const { plan, quota } = check(previewOnly);
  assert.equal(quota.status, 'ready');
  assert.equal(quota.required, plan.max_jobs);
  process.env.PACKAGE_TEST_MODE = 'short';
  const short = check(previewOnly);
  assert.equal(short.plan.digest, plan.digest);
  assert.equal(short.quota.status, 'wait');
  assert.ok(short.quota.retry_at.endsWith('Z'));
  assert.equal(check({ approvedPlan: plan.digest }).reason, 'self_service_hourly_limit');
  assert.equal(check().status, 'paused');
  process.env.PACKAGE_TEST_MODE = 'unavailable';
  assert.equal(check().reason, 'cloud_quota_unavailable');
  assert.deepEqual(calls(), []);
});

test('a rejected probe pauses later waves but keeps a successful sibling and only budgets the remainder', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { check, calls, record } = offline(t, project);
  const { plan } = check(previewOnly);
  process.env.PACKAGE_TEST_MODE = 'limit';
  const stop = check({ jobs: 2, approvedPlan: plan.digest });
  assert.equal(stop.reason, 'self_service_hourly_limit');
  assert.equal(stop.passed, false);
  assert.deepEqual(stop.failed.fixture_failed, []);
  assert.deepEqual(stop.failed.probe_errored, []);
  assert.equal(calls().length, 2);
  assert.equal(readJSON(record(FAILURE, '_probe/logs/attempt-1/job.json')).state, 'rejected');
  assert.equal(readJSON(record(FAILURE)).fixtures[0].ok, true);
  process.env.PACKAGE_TEST_MODE = 'ok';
  const next = check(previewOnly);
  assert.equal(next.quota.required, plan.max_jobs - 1);
  assert.equal(next.plan.max_jobs, next.quota.required);
  assert.deepEqual(next.plan.packages.find((p) => p.case === FAILURE).fixtures, []);
  assert.throws(() => check({ approvedPlan: plan.digest }), { code: 'upload_plan_changed' });
  assert.equal(check({ approvedPlan: next.plan.digest }).passed, true);
  assert.equal(calls().length, plan.max_jobs + 1);
});

test('a lost reply stops the batch and survives fresh approval until specifically reconciled', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { check, calls, record } = offline(t, project);
  process.env.PACKAGE_TEST_MODE = 'lost';
  assert.equal(check({ jobs: 1 }).reason, 'outcome_unknown');
  const file = record(FAILURE, 'review-c1/logs/attempt-1/job.json');
  const confirmedUnaccepted = [readJSON(file).identity.input_sha256];
  process.env.PACKAGE_TEST_MODE = 'ok';
  assert.throws(() => check(), { code: 'outcome_unknown' });
  assert.throws(() => check({ ...previewOnly, confirmedUnaccepted: ['0'.repeat(64)] }), { code: 'outcome_unknown' });
  assert.throws(() => check({ confirmedUnaccepted }), { code: 'upload_plan_required' });
  const { plan } = check({ ...previewOnly, confirmedUnaccepted });
  assert.equal(plan.confirmed_unaccepted.length, 1);
  assert.equal(calls().length, 1);
  assert.equal(readJSON(file).state, 'outcome_unknown');
  assert.equal(check({ approvedPlan: plan.digest, confirmedUnaccepted }).passed, true);
  assert.equal(readdirSync(path.join(project.root, 'checks/.reconciled')).length, 1);
});

test('lost Cloud Check reply recovers the original proof, never budgeting or posting it twice', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { check, calls, record } = offline(t, project);
  const { plan } = check(previewOnly);
  process.env.PACKAGE_TEST_MODE = 'detached';
  assert.equal(check({ jobs: 1, approvedPlan: plan.digest }).reason, 'outcome_unknown');
  const file = record(FAILURE, 'review-c1/logs/attempt-1/job.json');
  const saved = readJSON(file);
  assert.equal(saved.job, undefined);
  assert.equal(calls().length, 1);
  process.env.PACKAGE_TEST_MODE = 'rejoin';
  const next = check(previewOnly);
  assert.equal(next.plan.recover_existing[0].job, calls()[0].job);
  assert.equal(next.quota.required, plan.max_jobs - 1);
  assert.equal(next.plan.max_jobs, next.quota.required);
  assert.equal(JSON.stringify(next).includes(saved.idempotency_key), false);
  assert.deepEqual(readJSON(file), saved);
  assert.throws(() => check({ approvedPlan: plan.digest }), { code: 'upload_plan_changed' });
  assert.equal(check({ approvedPlan: next.plan.digest, jobs: 1 }).passed, true);
  assert.equal(readJSON(record(FAILURE)).fixtures[0].cloud_attempts[0].job, calls()[0].job);
  assert.equal(calls().length, plan.max_jobs);
});

test('a guarded miss is not a manual override; closed admission automatically archives the old attempt', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { check, calls, record } = offline(t, project);
  process.env.PACKAGE_TEST_MODE = 'detached';
  assert.equal(check({ jobs: 1 }).reason, 'outcome_unknown');
  const file = record(FAILURE, 'review-c1/logs/attempt-1/job.json');
  const saved = readJSON(file);
  process.env.PACKAGE_TEST_MODE = 'pending';
  assert.throws(() => check({ ...previewOnly, confirmedUnaccepted: [saved.identity.input_sha256] }), { code: 'admission_pending' });
  process.env.PACKAGE_TEST_MODE = 'not_accepted';
  const next = check(previewOnly);
  assert.equal(next.plan.confirmed_unaccepted[0].source, 'cloud');
  assert.equal(calls().length, 1);
  assert.equal(check({ approvedPlan: next.plan.digest }).passed, true);
  assert.equal(calls().length, next.plan.max_jobs + 1);
  assert.equal(readdirSync(path.join(project.root, 'checks/.reconciled')).length, 1);
});

test('grouped reviews must be complete, current and frozen through all Cloud waves', (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { check, calls } = offline(t, project);
  const folder = path.join(project.root, 'review');
  mkdirSync(folder, { recursive: true });
  const review = reviewEval(project.repo, CHANGE);
  const group = structuredClone(review.review_template);
  const file = path.join(folder, '1.json');
  writeFileSync(file, JSON.stringify(group));
  assert.throws(() => check(previewOnly), { code: 'independent_review_required' });
  group.review.origin = 'review';
  for (const line of group.lines) line.verdict = 'faithful';
  writeFileSync(file, JSON.stringify(group));
  combineReview(project.repo, CHANGE, review);
  const { plan } = check(previewOnly);
  appendFileSync(file, '\n');
  assert.throws(() => check({ approvedPlan: plan.digest }), { code: 'upload_plan_changed' });
  assert.equal(calls().length, 0);
  process.env.PACKAGE_TEST_MODE = 'review-edit';
  const stop = check({ approvedPlan: check(previewOnly).plan.digest, jobs: 1 });
  assert.equal(stop.reason, 'upload_plan_changed');
  assert.equal(calls().length, 1);
});
