// Portable tests run on both CI hosts. Never use the current user's profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AFTER, BEFORE, CHANGE, confirmChecks, expectationsOf, readyProject, setResults, startLoop, writeExpectations } from './helpers/edd.js';
import { offlinePool } from './helpers/hosted-pool.js';
import { checkEval, startRun } from '../src/run.js';
import { inspectModel, requireModelSource } from '../src/model-plan.js';
import { ROOT } from '../src/project.js';
import { findWindowsPython, pythonCommand, pythonEnvironment } from '../src/python.js';
import { parsePortableShell, preflightShell } from '../src/eval-shell.js';

const client = path.join(ROOT, 'src/hosted_client.py');
const cli = path.join(ROOT, 'bin/genesis-edd.js');
const root = (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'EDD 测试 '));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

test('Windows interpreter selection ignores relative PATH and probes py -3 without a shell', () => {
  const calls = [];
  const command = findWindowsPython('.;bin;"C:\\Python 太空"', (program, args, options) => {
    calls.push(program);
    assert.ok(!options.shell);
    assert.ok(args.includes('-I') && args.includes('utf8'));
    if (args[0] !== '-3') return { status: 1 };
    return { status: 0, stdout: 'C:\\工具\\python.exe\r\n' };
  }, () => true);
  assert.deepEqual(calls, ['python.exe', 'python3.exe', 'py.exe'].map((file) => `C:\\Python 太空\\${file}`));
  assert.equal(command, 'C:\\工具\\python.exe');
  assert.throws(() => findWindowsPython('.;bin'), { code: 'python_missing' });
});

test('native login, atomic ledgers, process locks and archive paths', () => {
  const [python, ...flags] = pythonCommand();
  execFileSync(python, [...flags, '-I', '-B', path.join(ROOT, 'tests/cloud_host.py')],
    { env: pythonEnvironment(), timeout: 60_000, stdio: 'pipe' });
});

test('the CLI and hosted preflight agree on a private saved login; no ticket in output', (t) => {
  const home = root(t);
  const env = { ...pythonEnvironment(), HOME: home, USERPROFILE: home };
  const options = { env, cwd: home, encoding: 'utf8' };
  const [python, ...flags] = pythonCommand();
  const status = (action) => JSON.parse(execFileSync(process.execPath, [cli, 'cloud', action], options));
  assert.equal(status('status').status, 'not_authenticated');
  const save = `import sys,runpy,pathlib
assert pathlib.Path.home() == pathlib.Path(sys.argv[2])
runpy.run_path(sys.argv[1])['save_runner_profile']('https://synthetic.invalid', 'synthetic-only-ticket', 'windows-test')`;
  execFileSync(python, [...flags, '-I', '-B', '-c', save, client, home], options);
  assert.deepEqual(status('status'), { status: 'authenticated', login: 'windows-test', expires_at: null, url: 'https://synthetic.invalid' });
  const check = `import { runnerTools } from ${JSON.stringify(new URL('../src/instabox.js', import.meta.url))}; console.log(JSON.stringify(runnerTools().gaps))`;
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', check], options)), []);
  assert.equal(status('logout').status, 'logged_out');
  assert.equal(status('status').status, 'not_authenticated');
});

test('a CLI app can select run-only model access without a key store or model request', (t) => {
  const repo = root(t);
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(path.join(repo, 'app.py'), 'from openai import OpenAI\n');
  const info = inspectModel(repo);
  assert.deepEqual(info.detected, ['openai']);
  const selected = { provider: 'openai', source: 'environment' };
  if (process.platform === 'win32') {
    assert.deepEqual(info.must_decide.retention, ['run']);
    assert.throws(() => requireModelSource(repo, { ...selected, source: 'keychain' }), /unavailable/);
  }
  const original = process.env.OPENAI_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = original;
  });
  delete process.env.OPENAI_API_KEY;
  assert.throws(() => requireModelSource(repo, selected), /environment_required/);
  process.env.OPENAI_API_KEY = 'synthetic-only';
  assert.doesNotThrow(() => requireModelSource(repo, selected));
});

test('offline syntax checker accepts shipped shell and rejects broken fixtures without executing them', (t) => {
  const folder = root(t);
  const marker = path.join(folder, 'must-not-run');
  const source = readFileSync(path.join(ROOT, 'skills/write-eval/assets/genesis.sh'));
  assert.equal(parsePortableShell(source).status, 0);
  assert.equal(parsePortableShell(Buffer.from(`echo private > '${marker}'\n`)).status, 0);
  assert.equal(parsePortableShell(Buffer.from('if then\n')).status, 2);
  const dir = path.join(folder, 'steps/one/tests/fixtures');
  mkdirSync(dir, { recursive: true });
  const fixture = path.join(dir, 'ok.sh');
  for (const [text, code] of [['if then\n', 'shell_syntax_invalid'], ['echo hi\r\n', 'shell_crlf'], ['echo \0', 'shell_syntax_invalid']]) {
    writeFileSync(fixture, text);
    assert.throws(() => preflightShell(folder), { code });
  }
  writeFileSync(fixture, `echo private > '${marker}'\n`);
  preflightShell(folder);
  assert.equal(existsSync(marker), false);
});

test('a project junction cannot add unreviewed files to a portable task', (t) => {
  const repo = root(t);
  for (const sub of ['task', 'kit', 'outside']) mkdirSync(path.join(repo, sub));
  writeFileSync(path.join(repo, 'task/task.toml'), 'version = "1.0"');
  writeFileSync(path.join(repo, 'outside/hidden'), 'must not be packaged');
  symlinkSync(path.join(repo, 'outside'), path.join(repo, 'task/linked'), 'junction');
  const [python, ...flags] = pythonCommand();
  const check = `import sys,runpy,pathlib
bundle=runpy.run_path(sys.argv[1])['bundle']
try: bundle(pathlib.Path('task'), pathlib.Path('kit'), {})
except ValueError: pass
else: raise AssertionError('unsafe input')`;
  execFileSync(python, [...flags, '-I', '-B', '-c', check, client], { cwd: repo, env: pythonEnvironment() });
});

test('Spec export, Cloud Check and a fail-to-pass implementation loop without local containers', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', parent: root(t) });
  const { repo, tools } = project;
  const vars = { GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PACKAGE_TEST_TRACE: path.join(tools.directory, 'trace'), PACKAGE_TEST_MODE: 'application' };
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  offlinePool(t, 'package-proof-runner.py');
  const preview = () => checkEval(repo, CHANGE, { env: 'instabox', planUpload: true });
  const { plan, quota } = preview();
  assert.ok(quota.required > 1 && quota.status === 'ready');
  process.env.PACKAGE_TEST_MODE = 'limit';
  const stop = checkEval(repo, CHANGE, { env: 'instabox', authorizeUpload: true, jobs: 1, approvedPlan: plan.digest });
  assert.equal(stop.reason, 'self_service_hourly_limit');
  process.env.PACKAGE_TEST_MODE = 'application';
  const remaining = preview();
  assert.ok(remaining.quota.required < quota.required);
  const result = checkEval(repo, CHANGE, { env: 'instabox', authorizeUpload: true, jobs: 2, approvedPlan: remaining.plan.digest });
  assert.equal(result.provider, 'instabox');
  assert.equal(result.passed, true, JSON.stringify(result.failed));
  assert.ok(readFileSync(vars.PACKAGE_TEST_TRACE, 'utf8').trim().split('\n').length > 1);

  confirmChecks(project);
  const cloud = { env: 'instabox', authorizeUpload: true, jobs: 1 };
  const expect = writeExpectations(repo, expectationsOf(project.packages, BEFORE));
  const baseline = startRun(repo, CHANGE, { ...cloud, baseline: true, expect });
  assert.equal(baseline.is_baseline, true);
  assert.equal(baseline.loop_baseline.usable, true);
  startLoop(repo, CHANGE);
  // The baseline records observations, not a head verdict. Exercise both
  // iterations against that same baseline with different application snapshots.
  setResults(repo, { ...BEFORE, revision: 1 });
  const first = startRun(repo, CHANGE, cloud);
  assert.equal(first.in_loop, true);
  assert.equal(first.base_run, baseline.run_id);
  assert.equal(first.verdict, 'fail');
  assert.equal(first.compare.holds, 2);
  assert.equal(first.compare.violated, 1);
  assert.equal(first.compare.unverified, 0);
  setResults(repo, AFTER);
  const head = startRun(repo, CHANGE, cloud);
  assert.equal(head.backend, 'instabox');
  assert.equal(head.in_loop, true);
  assert.equal(head.verdict, 'pass');
  assert.equal(head.acceptable, true);
  assert.equal(head.compare.holds, 3);
  assert.equal(head.compare.unverified, 0);
  assert.equal(head.base_run, baseline.run_id);
});
