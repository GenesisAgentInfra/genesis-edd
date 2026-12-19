// Real pinned OpenSpec, staging, Python client, receipt verification and
// trial reader. Only the Cloud HTTP exchange is synthetic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ROOT, readJSON } from '../src/project.js';
import { readCheckRecord, syncEval, validateEval } from '../src/eval.js';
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
  const { check } = offline(t, project);
  const result = check();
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
