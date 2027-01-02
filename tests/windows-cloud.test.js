// Portable tests run on both CI hosts. Never use the current user's profile.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import childProcess, { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { main } from '../src/cli.js';
import { AFTER, BEFORE, CHANGE, confirmChecks, expectationsOf, readyProject, setResults, startLoop, writeExpectations } from './helpers/edd.js';
import { offlinePool, offlineSpawn } from './helpers/hosted-pool.js';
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

test('Cloud model approval, cancellation, private pipe, paused baseline and manifest-free reconciliation', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', parent: root(t) });
  const { repo, tools } = project;
  const vars = { GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PACKAGE_TEST_TRACE: path.join(tools.directory, 'trace'), PACKAGE_TEST_MODE: 'application', OPENAI_API_KEY: 'IGNORED' };
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  // Copy the real pool beside a transport stub. The production pool only
  // accepts its own sibling client as the recipient for prompted input.
  const dir = realpathSync(root(t));
  const pool = path.join(ROOT, 'src/pool.mjs');
  const testPool = path.join(dir, 'pool.mjs');
  const stub = path.join(dir, 'hosted_client.py');
  writeFileSync(testPool, readFileSync(pool));
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const publicOffer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const adapter = path.join(ROOT, 'tests/helpers/package-proof-runner.py');
  writeFileSync(stub, `import json,os,sys,pathlib,runpy
if os.getenv('PACKAGE_TEST_MODE') == 'application-model':
    sys.argv.insert(0, ${JSON.stringify(adapter)})
    runpy.run_path(${JSON.stringify(adapter)})
    sys.exit(0)
assert sys.stdin.buffer.read() == b'FAKE-LOCAL-KEY'
assert 'FAKE-LOCAL-KEY' not in str(sys.argv) and 'OPENAI_API_KEY' not in os.environ
state = runpy.run_path(${JSON.stringify(client)})
target = pathlib.Path(sys.argv[3])/'attempt-1'
target.mkdir()
state['save_cloud_state'](target/'job.json', dict(format='genesis.cloud-job/1',state='outcome_unknown',identity=dict(mode='eval', input_sha256='a'*64)))
sys.exit(1)`);
  const spawn = offlineSpawn('package-proof-runner.py');
  const original = childProcess.spawnSync;
  let dialogs = 0, submissions = 0, cancel = true, temp, interruptAt;
  const publicFields = [];
  const mock = t.mock.method(childProcess, 'spawnSync', (program, args, opts) => {
    if (['powershell.exe', 'zenity', 'osascript'].includes(path.basename(program))) {
      const message = JSON.stringify([args, opts.input]);
      if (publicFields.length) {
        const { step, answer } = publicFields.shift();
        assert.match(message, step === 1 ? /1\/2.*Preview only/ : /2\/2.*Preview only/);
        assert.doesNotMatch(message, /hidden answer|--hide-text|UseSystemPasswordChar = \$true/);
        assert.equal(opts.env.OPENAI_API_KEY, undefined);
        assert.equal(opts.timeout, 300000);
        if (answer === 'timeout') return { status: null, error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
        return { status: answer ? 0 : 1, stdout: Buffer.from(answer ?? '') };
      }
      dialogs++;
      assert.match(message, /relay.example/);
      assert.match(message, /hidden answer|--hide-text|UseSystemPasswordChar = \$true/);
      assert.equal(opts.env.OPENAI_API_KEY, undefined);
      temp = Buffer.from('FAKE-LOCAL-KEY');
      return { status: cancel ? 1 : 0, stdout: temp };
    }
    if (args[0] === pool && Buffer.isBuffer(opts.input)) {
      const cut = opts.input.indexOf(0);
      const plan = JSON.parse(opts.input.subarray(0, cut));
      assert.equal(opts.input.subarray(cut + 1).toString(), 'FAKE-LOCAL-KEY');
      assert.doesNotMatch(JSON.stringify(plan), /FAKE-LOCAL-KEY/);
      for (const { command } of plan.children) {
        assert.equal(command.at(-7), client);
        command[command.length - 7] = stub;
        submissions++;
      }
      const executed = original(program, [testPool], { ...opts, env: { ...opts.env, SYNTHETIC_PUBLIC_KEY: publicOffer }, input: Buffer.concat([Buffer.from(JSON.stringify(plan)), opts.input.subarray(cut)]) });
      if (submissions === interruptAt) throw new Error('simulated parent exit');
      return executed;
    }
    return spawn(program, args, opts);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const cloud = { env: 'instabox', authorizeUpload: true, jobs: 1 };
  const { plan } = checkEval(repo, CHANGE, { env: 'instabox', planUpload: true });
  assert.equal(checkEval(repo, CHANGE, { ...cloud, approvedPlan: plan.digest }).passed, true);
  confirmChecks(project);
  const expect = writeExpectations(repo, expectationsOf(project.packages, BEFORE));
  const request = { ...cloud, baseline: true, expect, modelSource: 'prompt', modelProvider: 'openai', modelBaseUrl: 'https://relay.example/v1' };
  assert.throws(() => startRun(repo, CHANGE, request), error => {
    const gap = error.gaps[0];
    assert.equal(gap.code, 'cost_unapproved');
    assert.ok(gap.cases > 1 && gap.total_attempts === gap.cases);
    return true;
  });
  assert.equal(dialogs, 0);
  const approved = { ...request, approvedBy: 'tester', ref: 'approved cases once' };
  assert.throws(() => startRun(repo, CHANGE, approved), /No run started/);
  assert.ok(temp.every(v => !v));
  assert.equal(submissions, 0);
  const runs = path.join(repo, '.genesis/edd', CHANGE, 'runs');
  assert.equal(existsSync(path.join(runs, 'index.jsonl')), false);
  cancel = false;
  process.env.PACKAGE_TEST_MODE = 'application-model';
  const args = ['run', 'start', CHANGE, '--repo', repo, '--trial', '--env', 'cloud', '--jobs', '1'];
  const mapping = 'base=LLM_BASE_URL,key=LLM_API_KEY,model=LLM_MODEL';
  const route = ['--model-config', 'prompt', '--model-env', mapping];
  function previewRoute(...answers) {
    publicFields.push(...answers.map((answer, i) => ({ step: i + 1, answer })));
    return main([...args, ...route, '--plan-upload']);
  }
  assert.throws(() => previewRoute(null), /reopen/);
  assert.throws(() => previewRoute(request.modelBaseUrl, 'timeout'), /reopen/);
  for (const answers of [['sk-NEVER_SEND'], [request.modelBaseUrl, 'sk-NEVER_SEND']]) {
    assert.throws(() => previewRoute(...answers), (error) => {
      assert.match(error.message, /API root|model identifier/);
      assert.doesNotMatch(error.message, /NEVER_SEND/);
      return true;
    });
  }
  const routePreview = previewRoute('https://relay.example/v1/', 'vendor/chat-1');
  assert.equal(routePreview.execution_status, 'not_run');
  assert.equal(routePreview.upload_authorized, false);
  assert.equal(routePreview.plan.model, 'vendor/chat-1');
  assert.equal(routePreview.plan.model_access.api_root, request.modelBaseUrl);
  assert.deepEqual(routePreview.model_args, ['--model-provider', 'openai', '--model-source', 'prompt',
    '--model-base-url', request.modelBaseUrl, '--model-name', 'vendor/chat-1', '--model-env', mapping]);
  assert.doesNotMatch(JSON.stringify(routePreview), /FAKE-LOCAL-KEY|NEVER_SEND/);
  assert.deepEqual(main([...args, ...routePreview.model_args, '--plan-upload']).plan, routePreview.plan);
  const flags = ['--authorize-upload', '--approved-plan', routePreview.plan.digest];
  const consent = ['--approved-by', 'tester', '--ref', 'approved trial'];
  assert.throws(() => main([...args, ...flags, ...route, ...consent]), /model_args/);
  assert.throws(() => main([...args, ...flags, ...routePreview.model_args]), error => error.gaps.some(g => g.code === 'cost_unapproved'));
  for (const [value, replacement] of [[request.modelBaseUrl, 'https://other.example/v1'],
    ['vendor/chat-1', 'vendor/chat-2'], [mapping, mapping.replace('LLM_MODEL', 'OTHER_MODEL')]]) {
    const changed = routePreview.model_args.map(arg => arg === value ? replacement : arg);
    assert.throws(() => main([...args, ...changed, ...flags, ...consent]), { code: 'upload_plan_changed' });
  }
  assert.equal(publicFields.length, 0);
  assert.equal(dialogs, 1, 'no new key prompt before approval and a matching plan');
  assert.equal(submissions, 0);
  assert.equal(existsSync(path.join(runs, 'index.jsonl')), false);
  const trial = main([...args, ...routePreview.model_args, ...flags, ...consent]);
  assert.equal(trial.approved_plan, routePreview.plan.digest);
  assert.equal(trial.execution_status, 'completed', JSON.stringify(trial.cloud_pause));
  assert.equal(trial.cloud_pause, undefined);
  assert.equal(trial.model_access.attempts, trial.cases.length);
  assert.equal(trial.model_access.key_accepted, trial.cases.length);
  assert.equal(trial.model_access.key_consumed, trial.cases.length);
  assert.equal(trial.model_access.results_verified, trial.cases.length);
  assert.equal(trial.model_access.model_calls, null);
  assert.equal(trial.usage.verifier_token_attempts, trial.cases.length);
  assert.equal(trial.usage.n_input_tokens, 17 * trial.cases.length);
  assert.equal(trial.usage.n_output_tokens, 6 * trial.cases.length);
  assert.equal(trial.usage.cost_usd, null);
  assert.ok(trial.cases.every(row => row.usage.verifier_token_attempts === 1 && row.usage.n_input_tokens === 17));
  assert.doesNotMatch(JSON.stringify(trial.model_access), /relay.example|FAKE-LOCAL-KEY/);
  assert.equal(dialogs, 2);
  assert.ok(temp.every(v => !v));
  assert.ok(submissions > 1 && submissions === trial.cases.length);
  submissions = 0;
  process.env.PACKAGE_TEST_MODE = 'application';
  const failed = startRun(repo, CHANGE, approved);
  assert.equal(dialogs, 3);
  assert.equal(submissions, 1);
  assert.ok(temp.every(v => !v));
  assert.equal(failed.execution_status, 'error');
  assert.equal(failed.model_access.results_verified, 0);
  assert.equal(failed.is_baseline, false);
  assert.equal(failed.cloud_pause.issues[0].reason, 'outcome_unknown');
  assert.ok(failed.skipped.some(r => r.reason === 'cloud_paused'));
  const record = path.join(runs, failed.run_id, 'run.json');
  const before = readFileSync(record, 'utf8');
  assert.doesNotMatch(before, /FAKE-LOCAL-KEY/);
  const out = execFileSync(process.execPath, [cli, ...failed.cloud_pause.reconcile, '--repo', repo], { encoding: 'utf8' });
  assert.doesNotMatch(out, /NEVER_SEND|FAKE-LOCAL-KEY|principal_sha256/);
  const report = JSON.parse(out);
  assert.equal(report.records[0].status, 'outcome_unknown');
  assert.equal(report.records[1].status, 'not_started');
  assert.equal(report.next, 'reconcile_again');
  assert.equal(report.counts.unresolved, 1);
  assert.equal(report.counts.not_submitted, report.records.length - 1);
  assert.equal(readFileSync(record, 'utf8'), before);
  assert.equal(startRun(repo, CHANGE, { resume: failed.run_id }).execution_status, 'blocked');
  assert.equal(dialogs, 3);

  // Crash the parent after the last worker finished, before run.json. Start a
  // distinct CLI process. Its only transport is the synthetic Runner, and it
  // cannot read the original prompt pipe or invoke a model.
  process.env.PACKAGE_TEST_MODE = 'application-model';
  submissions = 0;
  interruptAt = trial.cases.length;
  assert.throws(() => startRun(repo, CHANGE, approved), /simulated parent exit/);
  const last = JSON.parse(readFileSync(path.join(runs, 'index.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(last.event, 'start');
  assert.equal(existsSync(path.join(runs, last.run_id, 'run.json')), false);
  const loader = path.join(dir, 'offline.mjs');
  writeFileSync(loader, `import { offlineSpawn } from '${new URL('./helpers/hosted-pool.js', import.meta.url).href}';
    import child from 'node:child_process'; import { createRequire, syncBuiltinESMExports } from 'node:module';
    child.spawnSync = offlineSpawn('package-proof-runner.py'); syncBuiltinESMExports();`);
  const posted = readFileSync(vars.PACKAGE_TEST_TRACE, 'utf8');
  assert.throws(() => startRun(repo, CHANGE, { resume: last.run_id, modelBaseUrl: 'https://changed.example/v1' }),
    { code: 'checkpoint_input_changed' });
  // A lost handoff ACK can be reconciled only against confirmed consumption
  // and a valid model-bound VM result. The source marker remains untouched.
  const marker = path.join(runs, last.run_id, last.cases[0], 'logs/attempt-1/model-key.json');
  writeFileSync(marker, JSON.stringify({ format: 'genesis.cloud-job/1', state: 'outcome_unknown' }));
  const next = (...args) => JSON.parse(execFileSync(process.execPath, ['--import', pathToFileURL(loader).href, cli, 'run', 'resume', CHANGE,
    '--repo', repo, '--run', last.run_id, ...args], { encoding: 'utf8', timeout: 60000 }));
  const preview = next('--plan');
  assert.equal(preview.recovery.starts, 0, JSON.stringify(preview.recovery));
  assert.equal(preview.recovery.recover, trial.cases.length);
  assert.equal(preview.execution_status, 'preview');
  const completed = next();
  assert.equal(completed.execution_status, 'completed', JSON.stringify(completed.cloud_pause));
  assert.equal(completed.is_baseline, true);
  assert.equal(completed.resumed_from, last.run_id);
  assert.equal(completed.usage.attempts, 0);
  assert.equal(JSON.parse(readFileSync(marker)).state, 'outcome_unknown');
  const recoveredMarker = path.join(runs, completed.run_id, last.cases[0], 'logs/attempt-1/model-key.json');
  assert.equal(JSON.parse(readFileSync(recoveredMarker)).recovered, true);
  assert.equal(readFileSync(vars.PACKAGE_TEST_TRACE, 'utf8'), posted);
  assert.equal(existsSync(path.join(runs, last.run_id, 'run.json')), false);
  assert.doesNotMatch(JSON.stringify(completed), /FAKE-LOCAL-KEY|NEVER_SEND|principal_sha256/);
});

test('formal checkpoint verifies completed attempts, resumes once and rejects drift, lost records and a second replacement', (t) => {
  const project = readyProject(t, { check: false, layout: 'project', parent: root(t) });
  const { repo, tools } = project;
  const trace = path.join(tools.directory, 'trace');
  for (const [name, value] of Object.entries({ GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PACKAGE_TEST_TRACE: trace, PACKAGE_TEST_MODE: 'application', PACKAGE_TEST_BREAK: '', PACKAGE_TEST_USAGE: 'yes' })) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  offlinePool(t, 'package-proof-runner.py');
  const cloud = { env: 'instabox', authorizeUpload: true, jobs: 1 };
  const { plan } = checkEval(repo, CHANGE, { env: 'instabox', planUpload: true });
  assert.equal(checkEval(repo, CHANGE, { ...cloud, approvedPlan: plan.digest }).passed, true);
  confirmChecks(project);
  const posted = () => readFileSync(trace, 'utf8').trim().split('\n').map(row => JSON.parse(row)).filter(row => !row.proof);
  process.env.PACKAGE_TEST_BREAK = 'lost-status';
  const failed = startRun(repo, CHANGE, { ...cloud, trial: true, attempts: 2 });
  assert.equal(failed.execution_status, 'error');
  assert.equal(posted().length, 2);
  assert.equal(failed.cloud_pause.issues[0].reason, 'status_unavailable');
  const source = path.join(failed.directory, 'run.json');
  const original = readFileSync(source);
  const resume = (extra = {}) => startRun(repo, CHANGE, { resume: failed.run_id, ...extra });
  process.env.PACKAGE_TEST_BREAK = '';
  setResults(repo, AFTER);
  assert.throws(() => resume(), { code: 'checkpoint_input_changed' });
  setResults(repo, BEFORE);
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const lock = new DatabaseSync(path.join(failed.directory, '..', 'cloud-lock.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    assert.throws(() => resume(), { code: 'cloud_run_active' });
  } finally { lock.close(); }
  const id = failed.cloud_pause.issues[0].case;
  const checks = path.join(repo, '.genesis/edd', CHANGE, 'evals', id, 'tests/checks.json');
  const saved = readFileSync(checks);
  writeFileSync(checks, saved + '\n');
  assert.throws(() => resume(), { code: 'checkpoint_input_changed' });
  writeFileSync(checks, saved);
  const cached = path.join(failed.directory, id, 'logs/attempt-1/result.tgz');
  const originalBytes = readFileSync(cached);
  writeFileSync(cached, 'bad archive');
  const damaged = resume({ preview: true });
  assert.equal(damaged.execution_status, 'blocked');
  assert.equal(damaged.recovery.records[0].reason, 'result_digest_mismatch');
  writeFileSync(cached, originalBytes);
  const preview = resume({ preview: true });
  assert.equal(preview.execution_status, 'preview', JSON.stringify(preview.recovery));
  assert.equal(preview.recovery.recover, 2);
  assert.equal(preview.recovery.starts, failed.skipped.length * 2);
  assert.equal(preview.recovery.quota.required, preview.recovery.starts);
  assert.equal(posted().length, 2);
  assert.throws(() => resume({ authorizeUpload: true, approvedPlan: 'changed' }), { code: 'recovery_plan_changed' });
  const restored = resume({ authorizeUpload: true, approvedPlan: preview.recovery.digest });
  assert.equal(restored.execution_status, 'completed', JSON.stringify(restored.cloud_pause));
  assert.equal(restored.resumed_from, failed.run_id);
  assert.equal(failed.usage.cost_usd, 0.1);
  assert.equal(restored.usage.cost_usd, Number((0.2 + failed.skipped.length * 0.3).toFixed(2)));
  assert.equal(restored.usage.attempts, preview.recovery.starts + 1);
  assert.notEqual(restored.run_id, failed.run_id);
  assert.deepEqual(readFileSync(source), original);
  assert.equal(posted().length, 2 + preview.recovery.starts);
  assert.throws(() => resume(), { code: 'checkpoint_already_resumed' });
  assert.throws(() => startRun(repo, CHANGE, { resume: restored.run_id }), { code: 'checkpoint_not_paused' });

  process.env.PACKAGE_TEST_BREAK = 'provision';
  const expect = writeExpectations(repo, expectationsOf(project.packages, BEFORE));
  const base = startRun(repo, CHANGE, { ...cloud, baseline: true, expect });
  assert.equal(base.is_baseline, false);
  const proposed = startRun(repo, CHANGE, { resume: base.run_id });
  assert.equal(proposed.recovery.replacements, 1, JSON.stringify(proposed.recovery));
  const before = posted().length;
  const retry = startRun(repo, CHANGE, { resume: base.run_id, authorizeUpload: true, approvedPlan: proposed.recovery.digest });
  const blocked = startRun(repo, CHANGE, { resume: retry.run_id, preview: true });
  assert.equal(blocked.execution_status, 'blocked');
  assert.equal(blocked.recovery.replacements, 0);
  assert.equal(posted().length, before + 1);
  rmSync(path.join(retry.directory, proposed.recovery.records[0].case, 'logs/attempt-1/job.json'));
  assert.equal(startRun(repo, CHANGE, { resume: retry.run_id }).recovery.records[0].status, 'job_record_missing');
  assert.equal(posted().length, before + 1);
});
