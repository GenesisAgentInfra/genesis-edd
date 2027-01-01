// Use the actual CLI parser, OpenSpec, portable staging, Python bundle and
// worker. Only the remote exchange is synthetic.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { main } from '../src/cli.js';
import { ROOT, digest, readJSON } from '../src/project.js';
import { checkEval, startRun } from '../src/run.js';
import { AFTER, BEFORE, CHANGE, cli, confirmChecks, expectationsOf, readyProject, setResults, startLoop, writeExpectations } from './helpers/edd.js';
import { offlineSpawn } from './helpers/hosted-pool.js';
import { FAILURE, SUCCESS, tree } from './helpers/run.js';

const cloud = { env: 'instabox', authorizeUpload: true };
function offline(t) {
  const project = readyProject(t, { check: false, layout: 'project', authorFixtures: false });
  const { repo, tools } = project;
  const adapter = path.join(repo, '.genesis/edd/harness/app_agent.py');
  writeFileSync(adapter, '# synthetic adapter body\n');
  const trace = path.join(tools.directory, 'sent');
  for (const [key, value] of Object.entries({ GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PACKAGE_TEST_TRACE: trace, PACKAGE_TEST_MODE: 'application', OPENAI_API_KEY: 'NEVER_SEND' })) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const work = { calls: [], inspecting: false };
  const spawn = offlineSpawn('package-proof-runner.py');
  const mock = t.mock.method(childProcess, 'spawnSync', (program, args, options) => {
    assert.ok(!['powershell.exe', 'osascript', 'zenity'].includes(path.basename(program)));
    if (work.inspecting && args.includes(path.join(ROOT, 'src/hosted_client.py'))) {
      assert.ok(args.some(arg => ['--input-manifest', '--cloud-status', '--inspect-result'].includes(arg)));
      if (args.includes('--input-manifest')) {
        assert.equal(options.env.GENESIS_EDD_RUNNER_TOKEN, undefined);
        assert.equal(options.env.OPENAI_API_KEY, undefined);
        assert.equal(JSON.parse(args.at(-1)).cloud.upload_authorized, undefined);
      }
    }
    if (args[0] === path.join(ROOT, 'src/pool.mjs')) {
      assert.ok(!work.inspecting, 'preview started the worker');
      work.calls.push(JSON.parse(options.input).children.length);
      work.beforeWorker?.();
    }
    return spawn(program, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const posted = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => !row.proof) : [];
  return { ...project, work, posted, adapter };
}

test('run start inventories a full Cloud baseline without side effects and enforces the exact files and limits before submission', t => {
  const project = offline(t);
  const { repo, runs, work, posted, adapter } = project;
  writeFileSync(path.join(repo, '.env'), 'NEVER_SEND');
  writeFileSync(path.join(repo, 'private.txt'), 'NEVER_SEND');
  appendFileSync(path.join(repo, '.dockerignore'), 'private.txt\n');
  const check = checkEval(repo, CHANGE, { ...cloud, jobs: 2 });
  assert.equal(check.passed, true, JSON.stringify(check.failed));
  confirmChecks(project, { attempts: 1, tier: 'full' });
  const expect = writeExpectations(repo, expectationsOf(project.packages, BEFORE));
  const args = ['run', 'start', CHANGE, '--repo', repo, '--baseline', '--expect', expect, '--attempts', '1', '--jobs', '2'];
  const before = tree(path.join(repo, '.genesis'));
  const indexBefore = readFileSync(path.join(repo, '.git/index'));
  const preview = (...flags) => main([...args, ...flags, '--plan-upload']);
  work.inspecting = true;
  work.calls.length = 0;
  const result = preview('--env', 'instabox');
  assert.equal(result.status, 'preview');
  assert.equal(result.execution_status, 'not_run');
  assert.equal(result.upload_authorized, false);
  assert.equal(result.cloud_access.status, 'authenticated');
  assert.equal(result.quota.status, 'not_checked');
  const { plan } = result;
  const { digest: hash, ...scope } = plan;
  assert.equal(hash, digest(JSON.stringify(scope)));
  assert.equal(plan.side, 'base');
  assert.equal(plan.scope, 'full');
  assert.equal(plan.jobs, 2);
  assert.equal(plan.timeout_minutes_per_attempt, 30);
  assert.equal(plan.max_jobs, 2);
  assert.deepEqual(plan.packages.map(row => row.case), [FAILURE, SUCCESS]);
  assert.equal(plan.max_upload_bytes, plan.packages.reduce((total, row) => total + row.upload_bytes, 0));
  for (const row of plan.packages) {
    assert.equal(row.attempts, 1);
    assert.match(row.input_sha256, /^[0-9a-f]{64}$/);
    assert.ok(row.files.application.includes('task/environment/.edd-source/app/results.json'));
    assert.ok(row.files.generated.includes('options.json'));
    assert.ok(row.files.generated.some(file => file.endsWith('/environment/Dockerfile')));
    assert.ok(row.files.task.includes('task/tests/checks.json'));
    assert.ok(row.files.adapter.includes('kit/app_agent.py'));
    assert.ok(row.bytes.adapter && row.bytes.generated && row.bytes.application && row.bytes.task);
    assert.equal(row.file_count, row.inventory.length);
    assert.deepEqual(row.inventory.map(file => file.path).sort(), Object.values(row.files).flat().sort());
    assert.ok(row.inventory.every(file => !file.path.endsWith('/') && /^[0-9a-f]{64}$/.test(file.sha256)));
    assert.equal(row.inventory.reduce((size, file) => size + file.bytes, 0), Object.values(row.bytes).reduce((a, b) => a + b));
    const content = readFileSync(adapter);
    assert.deepEqual(row.inventory.find(file => file.path === 'kit/app_agent.py'),
      { path: 'kit/app_agent.py', bytes: content.length, sha256: digest(content).slice(7) });
  }
  assert.doesNotMatch(JSON.stringify(result), /NEVER_SEND|synthetic.invalid|synthetic adapter body|\.env"|private\.txt|PROJECT\.md/);
  assert.ok(!JSON.stringify(result).includes(repo));
  assert.deepEqual(preview('--env', 'cloud').plan, plan);
  process.env.GENESIS_EDD_RUNNER_URL = 'invalid';
  const offlinePlan = preview();
  assert.equal(offlinePlan.plan.digest, hash);
  assert.match(offlinePlan.next, /cloud login/);
  process.env.GENESIS_EDD_RUNNER_URL = 'https://synthetic.invalid';
  assert.deepEqual(tree(path.join(repo, '.genesis')), before);
  assert.deepEqual(readFileSync(path.join(repo, '.git/index')), indexBefore);
  assert.equal(existsSync(runs), false);
  assert.deepEqual(posted(), []);
  const submit = (options = args) => main([...options, '--env', 'instabox', '--authorize-upload', '--approved-plan', hash]);
  assert.throws(() => main([...args, '--env', 'instabox', '--approved-plan', hash]), { code: 'upload_not_authorized' });
  assert.throws(() => preview('--authorize-upload'), /read-only/);
  assert.throws(() => preview('--approved-plan', hash), /read-only/);
  for (const env of ['docker', 'daytona']) assert.throws(() => preview('--env', env), /sealed Cloud/);
  for (const changed of [[...args, '--case', FAILURE], [...args, '--timeout', '5'], [...args.slice(0, -1), '1']]) {
    assert.throws(() => submit(changed), { code: 'upload_plan_changed' });
  }
  const bytes = readFileSync(adapter);
  appendFileSync(adapter, '# changed\n');
  assert.throws(() => submit(), { code: 'upload_plan_changed' });
  writeFileSync(adapter, bytes);
  setResults(repo, AFTER);
  assert.throws(() => submit(), { code: 'upload_plan_changed' });
  setResults(repo, BEFORE);
  const expected = readFileSync(expect);
  writeFileSync(expect, expected.toString().replace('Synthetic expectation', 'Another expectation'));
  assert.throws(() => submit(), { code: 'upload_plan_changed' });
  writeFileSync(expect, expected);
  assert.equal(existsSync(path.join(runs, 'index.jsonl')), false);
  assert.deepEqual(posted(), []);
  work.inspecting = false;
  const base = submit();
  assert.equal(base.is_baseline, true, JSON.stringify(base.cloud_pause));
  assert.equal(base.approved_plan, hash);
  assert.deepEqual(work.calls, [2]);
  assert.equal(posted().length, 2);
  for (const row of plan.packages) {
    const receipt = readJSON(path.join(base.directory, row.case, 'logs/attempt-1/receipt.json'));
    assert.equal(receipt.input_sha256, row.input_sha256);
  }
  startLoop(repo, CHANGE);
  setResults(repo, AFTER);
  const previous = tree(runs);
  const head = startRun(repo, CHANGE, { planUpload: true });
  assert.equal(head.plan.side, 'head');
  assert.equal(head.plan.base_run, base.run_id);
  assert.deepEqual(tree(runs), previous);
  assert.throws(() => startRun(repo, CHANGE, { ...cloud, approvedPlan: hash }), { code: 'upload_plan_changed' });
  const run = startRun(repo, CHANGE, { ...cloud, approvedPlan: head.plan.digest });
  assert.equal(run.in_loop, true);
  assert.equal(run.verdict, 'pass');
  assert.equal(run.approved_plan, head.plan.digest);
});

test('trial preview does not request credentials or grant consent, and the worker rejects a late adapter edit', t => {
  const { repo, runs, work, adapter, posted } = offline(t);
  const request = { env: 'instabox', trial: true, case: [FAILURE], attempts: 2 };
  const provider = { ...request, modelProvider: 'openai', modelSource: 'prompt', modelBaseUrl: 'https://relay.example/v1' };
  work.inspecting = true;
  const preview = startRun(repo, CHANGE, { ...provider, planUpload: true });
  assert.equal(preview.plan.scope, 'partial');
  assert.equal(preview.plan.max_jobs, 2);
  assert.equal(preview.plan.cost_approval_required, true);
  assert.doesNotMatch(JSON.stringify(preview), /NEVER_SEND/);
  const submit = { ...provider, authorizeUpload: true, approvedPlan: preview.plan.digest };
  assert.throws(() => startRun(repo, CHANGE, submit), error => error.gaps.some(gap => gap.code === 'cost_unapproved'));
  assert.throws(() => startRun(repo, CHANGE, { ...submit, attempts: 1 }), { code: 'upload_plan_changed' });
  assert.throws(() => startRun(repo, CHANGE, { ...submit, modelBaseUrl: 'https://different.example' }), { code: 'upload_plan_changed' });
  assert.throws(() => startRun(repo, CHANGE, { ...request, planUpload: true, browserOrigin: 'https://example.org' }), /browser-origin/);
  assert.throws(() => startRun(repo, CHANGE, { ...request, planUpload: true, modelConfig: 'prompt' }), /model-config/);
  assert.throws(() => startRun(repo, CHANGE, { ...request, planUpload: true, allowEnv: ['SYNTHETIC'] }), { code: 'cloud_host_env_unsupported' });
  const args = ['run', 'start', CHANGE, '--repo', repo, '--env', 'cloud', '--trial', '--case', FAILURE, '--attempts', '2', '--plan-upload'];
  const output = cli(args);
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.json.execution_status, 'not_run');
  const command = [...args.slice(0, -1), '--authorize-upload', '--approved-plan', output.json.plan.digest];
  const instruction = path.join(repo, '.genesis/edd', CHANGE, 'evals', FAILURE, 'instruction.md');
  const previous = readFileSync(instruction);
  appendFileSync(instruction, 'Another instruction.\n');
  assert.throws(() => main(command), { code: 'upload_plan_changed' });
  writeFileSync(instruction, previous);
  assert.equal(existsSync(path.join(runs, 'index.jsonl')), false);
  assert.deepEqual(posted(), []);
  work.inspecting = false;
  work.beforeWorker = () => appendFileSync(adapter, '# changed after admission\n');
  const previousExit = process.exitCode;
  const result = main(command);
  process.exitCode = previousExit;
  assert.equal(result.execution_status, 'error');
  assert.deepEqual(work.calls, [1]);
  assert.deepEqual(posted(), []);
});
