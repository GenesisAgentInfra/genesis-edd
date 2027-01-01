// Real CLI, portable bundle, upload ledger, receipt, artifact and trial reader.
// Only the HTTP exchange is synthetic; no local container engine or runner access.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, digest, initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { changeRuntime } from '../src/prepare.js';
import { verificationStatus } from '../src/runtime-receipt.js';
import { localCatalog } from '../src/catalog.js';
import { versionedService } from '../src/catalog-metadata.js';
import { newEval } from '../src/eval.js';
import { hostProposal, inspectProject } from '../src/runtime-host.js';
import { startRun } from '../src/run.js';
import { offlinePool } from './helpers/hosted-pool.js';
import { CHANGE, SPECS, cli, git, writeSpec } from './helpers/edd.js';

function project(t) {
  const root = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-cloud-probe-')));
  const repo = path.join(root, 'project');
  const dir = `.genesis/edd/${CHANGE}/verification`;
  const file = (key) => path.join(repo, key);
  const put = (key, value) => writeFileSync(file(key), typeof value === 'string' ? value : JSON.stringify(value));
  mkdirSync(repo);
  const py = process.platform === 'win32' ? null : execFileSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).trim();
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    rmSync(root, { recursive: true, force: true });
  });
  Object.assign(process.env, { PATH: root + path.delimiter + process.env.PATH, GENESIS_EDD_HARBOR: 'not JSON',
    GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid', GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND',
    PROBE_TEST_TRACE: path.join(root, 'sent'), PROBE_TEST_MODE: 'ok' });
  writeFileSync(path.join(root, 'docker'), `#!/bin/sh\ntouch "${root}/local"\nexit 1\n`, { mode: 0o755 });
  if (process.platform === 'win32') offlinePool(t, 'probe-runner.py');
  else writeFileSync(path.join(root, 'python3'), `#!/bin/sh
if [ "$4" = --catalog ]; then
  cat "$PROBE_TEST_CATALOG"
  exit 0
fi
if [ "$1" = -I ] && [ "$2" = "${path.join(ROOT, 'src/hosted_client.py')}" ]; then
  shift
  exec "${py}" -I -B "${ROOT}/tests/helpers/probe-runner.py" "$@"
fi
exec "${py}" "$@"\n`, { mode: 0o755 });
  git(repo, ['init', '-q', '-b', 'main']);
  put('.python-version', '3.12.12\n');
  put('main.py', 'raise RuntimeError("not on the host")\n');
  put('.dockerignore', '.genesis\n.git\n');
  put('.env', 'NO=NEVER_SEND\n');
  initProject(repo, 'existing', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example);
  const spec = exportSpec(repo, CHANGE).id;
  mkdirSync(file(dir), { recursive: true });
  const proposal = `${dir}/proposal.json`;
  const input = `${dir}/input.json`;
  put(input, { action: 'inspect' });
  put(proposal, { schemaVersion: 1, context_digest: inspectProject(repo, CHANGE).context_digest,
    runtime: { runtime: { name: 'python' }, install: [], start: ['python', 'main.py'],
      interface: { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' }, probeChecks: { fields: { '$': 'object' } } },
    probe: { action: 'inspect' }, evidence: [{ field: 'start', source: 'main.py', reason: 'public CLI' }] });
  const cloud = { env: 'instabox', authorizeUpload: true };
  const run = (opts = {}) => hostProposal(repo, CHANGE, proposal, { verify: true, ...cloud, ...opts });
  const verify = () => startRun(repo, CHANGE, { mode: 'verify', input, ...cloud });
  const status = () => verificationStatus(repo, CHANGE, spec, changeRuntime(repo, CHANGE));
  return { repo, put, run, verify, status, file, input, proposal, dir, local: path.join(root, 'local') };
}

test('hosted verification requires per-upload consent; promotes a real trial and revalidates the saved artifact', (t) => {
  const { repo, put, run, verify, status, file, input, dir, local } = project(t);
  assert.throws(() => run({ authorizeUpload: false }), { code: 'upload_not_authorized' });
  assert.throws(() => run({ allowEnv: ['SECRET'] }), { code: 'cloud_host_env_unsupported' });
  assert.ok(!existsSync(process.env.PROBE_TEST_TRACE));
  const result = run();
  assert.equal(result.status, 'verified', JSON.stringify(result));
  assert.equal(result.cloud_identity.mode, 'eval');
  assert.equal(status().application_verified, true);
  assert.equal(newEval(repo, CHANGE, { journey: true, caseBrief: true }).verification.status, 'verified');
  assert.doesNotMatch(readFileSync(file(`${dir}/latest.json`), 'utf8'), /NEVER_SEND|principal_sha256|idempotency_key|inspect/);
  const saved = verify();
  assert.equal(saved.status, 'verified', JSON.stringify(saved));
  assert.notEqual(saved.cloud_identity.job, result.cloud_identity.job);
  assert.equal(status().status, 'verified');
  put(input, {});
  assert.equal(status().status, 'stale');
  put(input, { action: 'inspect' });
  const receipt = readJSON(file(`${dir}/latest.json`));
  put(`${dir}/latest.json`, { ...receipt, cloud_identity: { ...receipt.cloud_identity, job: '0'.repeat(32) } });
  assert.notEqual(status().status, 'verified');
  put(`${dir}/latest.json`, receipt);
  put(saved.cloud_result_file, 'not a receipt');
  assert.notEqual(status().status, 'verified');
  assert.throws(() => newEval(repo, CHANGE), { code: 'runtime_verification_required' });
  assert.ok(!existsSync(local));
});

test('Cloud access is checked before approval and again on submit without consuming a blocked probe attempt', (t) => {
  const { repo, run, file, put, proposal, input, dir, status, local } = project(t);
  const verify = (...args) => cli(['run', 'verify', CHANGE, '--repo', repo, '--env', 'cloud', ...args]);
  const expired = '1234567890.NEVER_SEND';
  const history = file(`${dir}/agent.json`);
  const latest = file(`${dir}/latest.json`);
  process.env.GENESIS_EDD_RUNNER_TOKEN = expired;
  const preview = verify('--proposal', proposal, '--plan-upload');
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(preview.json.status, 'preview');
  const { plan, cloud_access: access } = preview.json;
  assert.equal(access.status, 'expired');
  assert.equal(access.remaining_seconds, 0);
  assert.match(preview.json.next, /expired.*edd cloud login.*reuse.*fresh upload approval/);
  assert.doesNotMatch(preview.stdout + preview.stderr, /NEVER_SEND|synthetic\.invalid/);
  assert.equal(existsSync(file(`${dir}/environment.json`)), false);
  const args = ['--proposal', proposal, '--approved-plan', plan.digest, '--authorize-upload'];
  const blocked = verify(...args);
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.equal(blocked.json.status, 'blocked');
  assert.equal(blocked.json.stage, 'tools');
  assert.equal(blocked.json.gaps[0].code, 'runner_access_missing');
  assert.equal(blocked.json.execution_status, 'not_run');
  assert.equal(blocked.json.submitted, false);
  assert.equal(blocked.json.cloud_job, undefined);
  assert.equal(blocked.json.approved_plan, plan.digest);
  const { feedback } = blocked.json;
  assert.equal(feedback.attempt, null);
  assert.equal(feedback.started, false);
  assert.equal(feedback.attempts_used, 0);
  assert.equal(feedback.remaining, 3);
  assert.equal(feedback.retry, false);
  assert.match(feedback.resume, /No attempt used.*fresh upload approval/);
  assert.doesNotMatch(blocked.stdout + blocked.stderr, /NEVER_SEND|synthetic\.invalid/);
  for (const log of [history, latest, process.env.PROBE_TEST_TRACE, local]) assert.ok(!existsSync(log));
  const until = Math.floor(Date.now() / 1000) + 3600;
  process.env.GENESIS_EDD_RUNNER_TOKEN = `${until}.NEVER_SEND`;
  const restored = verify('--proposal', proposal, '--plan-upload').json;
  assert.equal(restored.cloud_access.status, 'authenticated');
  assert.equal(restored.cloud_access.expires_at, until);
  assert.ok(restored.cloud_access.remaining_seconds > 0 && restored.cloud_access.remaining_seconds <= 3600);
  assert.deepEqual(restored.plan, plan);
  const result = verify(...args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.feedback.attempt, 1);
  assert.equal(result.json.feedback.attempts_used, 1);
  assert.equal(result.json.feedback.remaining, 2);
  assert.equal(result.json.feedback.started, true);
  assert.equal(status().application_verified, true);
  const records = [history, latest].map(log => readFileSync(log));
  const direct = verify('--input', input, '--plan-upload').json;
  delete process.env.GENESIS_EDD_RUNNER_TOKEN;
  const offline = verify('--input', input, '--plan-upload').json;
  assert.equal(offline.cloud_access.status, 'not_authenticated');
  assert.deepEqual(offline.plan, direct.plan);
  const missing = verify('--input', input, '--approved-plan', direct.plan.digest, '--authorize-upload').json;
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.submitted, false);
  const again = run({ approvedPlan: plan.digest });
  assert.equal(again.feedback.attempt, null);
  assert.equal(again.feedback.attempts_used, 1);
  assert.equal(again.feedback.remaining, 2);
  assert.deepEqual([history, latest].map(log => readFileSync(log)), records);
  assert.equal(status().application_verified, true);
  put(proposal, { ...readJSON(file(proposal)), probe: { changed: true } });
  assert.equal(status().status, 'stale');
});

test('a seeded probe previews both entry points offline, binds the approved package and never promotes the seed', (t) => {
  const { repo, put, file, proposal, input, dir, status, local } = project(t);
  const source = readJSON(file(proposal));
  source.runtime.services = [{ id: 'notion' }];
  source.runtime.probeChecks.observed = ['notion'];
  put(proposal, source);
  const catalog = localCatalog(path.join(ROOT, 'skills/write-eval/assets'));
  const services = { notion: versionedService({ ...catalog.services.notion, kind: 'twin' }) };
  process.env.PROBE_TEST_CATALOG = path.join(path.dirname(local), 'catalog.json');
  process.env.PROBE_TEST_MODE = 'seeded';
  const seeds = `${dir}/seeds.json`;
  const seed = { notion: { collections: { pages: [{ id: 'probe-page', label: 'PROBE_ONLY' }] } } };
  put(seeds, seed);
  const verify = (...args) => cli(['run', 'verify', CHANGE, '--repo', repo, '--env', 'cloud', '--probe-seeds', seeds, ...args]);
  const proposalArgs = ['--proposal', proposal];
  const preview = verify(...proposalArgs, '--plan-upload');
  assert.equal(preview.status, 0, preview.stderr + preview.stdout);
  assert.equal(preview.json.status, 'preview');
  assert.equal(preview.json.upload_authorized, false);
  const { plan, build_context: context } = preview.json;
  const { digest: approved, ...scope } = plan;
  assert.equal(approved, digest(JSON.stringify(scope)));
  assert.deepEqual(context.generated_files.map(row => row.path), [
    '.genesis/edd/harness/environment/Dockerfile', '.genesis/edd/harness/environment/Dockerfile.dockerignore',
  ]);
  assert.equal(context.source_bytes, plan.application_files.reduce((sum, name) => sum + readFileSync(file(name)).length, 0));
  assert.equal(context.generated_bytes, context.generated_files.reduce((sum, row) => sum + row.bytes, 0));
  assert.equal(context.total_bytes, context.source_bytes + context.generated_bytes);
  assert.equal(context.total_bytes, plan.inputs.bytes.application);
  const { files, adapter } = preview.json.inventory;
  for (const [kind, bytes] of Object.entries(plan.inputs.bytes)) {
    const selected = files.filter(entry => entry.kind === kind);
    assert.equal(selected.reduce((sum, entry) => sum + entry.bytes, 0), bytes);
  }
  assert.equal(new Set(files.map(entry => entry.path)).size, files.length);
  assert.equal(digest(JSON.stringify(files.map(entry => [entry.path, entry.mode, entry.digest]))), plan.inputs.digest);
  assert.equal(files.find(entry => entry.path === 'instruction.md').digest, plan.input_digest);
  assert.ok(files.some(entry => entry.path === 'environment/standins/notion.json'));
  assert.ok(files.some(entry => entry.path === 'tests/verify_runtime.py'));
  assert.ok(files.some(entry => entry.path === 'environment/.edd-kit/environment/record.py'));
  assert.equal(adapter.path, 'kit/genesis_runtime.py');
  assert.deepEqual(plan.probe_seeds.collections, { notion: { pages: 1 } });
  assert.equal(plan.probe_seeds.digest, digest(readFileSync(file(seeds))));
  assert.ok(plan.inputs.bytes.application && plan.inputs.bytes.kit && plan.inputs.bytes.task);
  assert.doesNotMatch(preview.stdout, /PROBE_ONLY|probe-page|NEVER_SEND/);
  for (const name of ['environment.json', 'latest.json', 'agent.json']) assert.ok(!existsSync(file(`${dir}/${name}`)));
  assert.equal(changeRuntime(repo, CHANGE), null);
  writeFileSync(process.env.PROBE_TEST_CATALOG, JSON.stringify({ version: 1, services }));
  assert.equal(verify(...proposalArgs, '--plan-upload', '--authorize-upload').json.code, 'runtime_plan_invalid');
  assert.equal(verify(...proposalArgs, '--approved-plan', plan.digest).json.code, 'upload_not_authorized');
  assert.equal(verify(...proposalArgs, '--authorize-upload').json.code, 'upload_plan_required');
  put(seeds, { notion: { collections: { pages: [{ id: 'different' }] } } });
  const submit = (args, hash) => verify(...args, '--approved-plan', hash, '--authorize-upload');
  assert.equal(submit(proposalArgs, plan.digest).json.code, 'upload_plan_changed');
  assert.ok(!existsSync(process.env.PROBE_TEST_TRACE));
  assert.ok(!existsSync(file(`${dir}/agent.json`)));
  put(seeds, seed);
  const result = submit(proposalArgs, plan.digest);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.status, 'verified');
  assert.equal(result.json.approved_plan, plan.digest);
  const runtimeAgent = readFileSync(file('.genesis/edd/harness/genesis_runtime.py'));
  assert.equal(adapter.digest, digest(runtimeAgent));
  assert.equal(adapter.bytes, runtimeAgent.length);
  for (const generated of context.generated_files) {
    const bytes = readFileSync(file(generated.path));
    assert.equal(generated.bytes, bytes.length);
    assert.equal(generated.digest, digest(bytes));
  }
  assert.equal(status().services.notion, 'observed');
  for (const key of [`${dir}/agent.json`, `${dir}/latest.json`, '.genesis/edd/harness/standins/notion.json']) {
    assert.doesNotMatch(readFileSync(file(key), 'utf8'), /PROBE_ONLY|probe-page/);
  }
  const args = ['--input', input];
  const direct = verify(...args, '--plan-upload');
  assert.equal(direct.status, 0, direct.stderr + direct.stdout);
  assert.deepEqual(direct.json.build_context, context);
  assert.deepEqual(direct.json.inventory, preview.json.inventory);
  const sent = submit(args, direct.json.plan.digest);
  assert.equal(sent.status, 0, sent.stderr + sent.stdout);
  assert.equal(status().application_verified, true);
  const latest = `${dir}/latest.json`;
  const receipt = readJSON(file(latest));
  const { probe_seeds, ...stripped } = receipt;
  put(latest, stripped);
  assert.equal(status().status, 'stale');
  put(latest, receipt);
  put(seeds, { notion: { collections: { pages: [{ id: 'changed' }] } } });
  assert.equal(status().status, 'stale');
  put(latest, { ...receipt, probe_seeds: { ...probe_seeds, digest: digest(readFileSync(file(seeds))) } });
  assert.equal(status().status, 'stale', 'editing local metadata cannot change the VM proof');
  rmSync(file(seeds));
  assert.equal(status().status, 'stale');
  assert.ok(!existsSync(local));
});

test('a missing service record can be added once during proposal repair with the same request, checks and budget', (t) => {
  const { run, put, file, proposal, dir, status, local } = project(t);
  const source = readJSON(file(proposal));
  source.runtime.services = [{ id: 'notion' }];
  source.runtime.probeChecks.observed = ['notion'];
  put(proposal, source);
  const catalog = localCatalog(path.join(ROOT, 'skills/write-eval/assets'));
  const services = { notion: versionedService({ ...catalog.services.notion, kind: 'twin' }) };
  process.env.PROBE_TEST_CATALOG = path.join(path.dirname(local), 'catalog.json');
  writeFileSync(process.env.PROBE_TEST_CATALOG, JSON.stringify({ version: 1, services }));
  const original = run();
  assert.equal(original.status, 'blocked');
  assert.equal(original.feedback.stage, 'services');
  assert.equal(original.feedback.remaining, 2);
  const seedFile = `${dir}/seed.json`;
  put(seedFile, { notion: { collections: { pages: [{ id: 'probe-page', label: 'PROBE_ONLY' }] } } });
  const preview = opts => run({ planUpload: true, authorizeUpload: false, ...opts });
  assert.throws(() => preview({}), { code: 'agent_no_progress' });
  const { plan } = preview({ seedFile });
  assert.equal(readJSON(file(`${dir}/agent.json`)).history.length, 1);
  assert.throws(() => run({ seedFile }), { code: 'upload_plan_required' });
  process.env.PROBE_TEST_MODE = 'seeded';
  const repaired = run({ seedFile, approvedPlan: plan.digest });
  assert.equal(repaired.status, 'verified');
  assert.equal(repaired.feedback.attempt, 2);
  assert.equal(repaired.feedback.remaining, 1);
  assert.equal(status().services.notion, 'observed');
  assert.throws(() => preview({}), { code: 'agent_probe_changed' });
  put(seedFile, { notion: { collections: { pages: [] } } });
  assert.throws(() => preview({ seedFile }), { code: 'agent_probe_changed' });
  assert.equal(status().status, 'stale');
});

test('probe seeds reject undeclared services, invalid records and provider changes before upload without echoing data', (t) => {
  const { run, put, file, proposal, dir } = project(t);
  const source = readJSON(file(proposal));
  source.runtime.services = [{ id: 'notion' }];
  put(proposal, source);
  const seedFile = `${dir}/seeds.json`;
  const pages = [{ id: 'DO_NOT_QUOTE' }];
  for (const value of ['', 'DO_NOT_QUOTE', null, {}, [], { slack: { collections: { pages } } }, { notion: { collections: { pages }, routes: [] } },
    { notion: { events: [], collections: { pages } } }, { notion: { collections: { unknown: pages } } },
    ...[{}, [null], [1], [{ id: 'a', api_key: 'DO_NOT_QUOTE' }], [...pages, ...pages], [{ id: 'p', parent: { database_id: 'missing' } }],
      [{ id: 'a', inner: { PROVIDER_API_KEY: 'DO_NOT_QUOTE' } }], [{ id: 'a', token: 'DO_NOT_QUOTE' }],
      [{ id: 'a', amount: 2 ** 53 }]]
      .map(records => ({ notion: { collections: { pages: records } } })), 'x'.repeat(256 * 1024 + 1)]) {
    put(seedFile, value);
    assert.throws(() => run({ seedFile }), error => error.code === 'runtime_probe_seeds_invalid' && !error.message.includes('DO_NOT_QUOTE'));
  }
  assert.throws(() => run({ seedFile: '.env' }), { code: 'runtime_probe_seeds_invalid' });
  put(seedFile, { notion: { collections: { pages } } });
  if (process.platform !== 'win32') {
    symlinkSync(file(seedFile), file(`${dir}/linked.json`));
    assert.throws(() => run({ seedFile: `${dir}/linked.json` }), { code: 'runtime_probe_seeds_invalid' });
  }
  linkSync(file(seedFile), file(`${dir}/second-name.json`));
  assert.throws(() => run({ seedFile }), { code: 'runtime_probe_seeds_invalid' });
  assert.ok(!existsSync(process.env.PROBE_TEST_TRACE));
});

for (const mode of ['shape', 'unbound', 'swapped']) test(`hosted ${mode} failure cannot promote a proposal or fall back`, (t) => {
  const { repo, run, local } = project(t);
  process.env.PROBE_TEST_MODE = mode;
  const result = run();
  assert.ok(existsSync(process.env.PROBE_TEST_TRACE), JSON.stringify(result));
  assert.equal(result.status, 'blocked');
  assert.equal(result.stage, mode === 'shape' ? 'shape' : 'cloud');
  assert.equal(result.feedback.started, true);
  assert.equal(result.feedback.attempt, 1);
  assert.equal(result.feedback.remaining, 2);
  assert.notEqual(result.submitted, false);
  assert.match(result.cloud_job.job, /^[a-f0-9]{32}$/);
  assert.equal(result.cloud_job.state, mode === 'shape' ? 'complete' : 'blocked');
  assert.equal(changeRuntime(repo, CHANGE), null);
  assert.ok(!existsSync(local));
});

test('CLI: a mixed proposal uses hosted Twins, sealed custom mock and synthetic stub; Cloud is remembered, approval is not', (t) => {
  const { repo, put, file, proposal, input, status, local } = project(t);
  const source = readJSON(file(proposal));
  const providers = ['slack', 'notion', 'resend'];
  source.runtime.services = [...providers, 'web'].map((id) => ({ id }));
  source.runtime.dependencies = [{ kind: 'model', provider: 'stub', env: 'SYNTHETIC_CHAT' }];
  put(proposal, source);
  const catalog = localCatalog(path.join(ROOT, 'skills/write-eval/assets'));
  const services = Object.fromEntries(providers.map((id) => [id, versionedService({ ...catalog.services[id], kind: 'twin' })]));
  process.env.PROBE_TEST_CATALOG = path.join(path.dirname(local), 'catalog.json');
  writeFileSync(process.env.PROBE_TEST_CATALOG, JSON.stringify({ version: 1, services }));
  const verify = (...args) => cli(['run', 'verify', CHANGE, '--repo', repo, ...args]);
  const result = verify('--env', 'instabox', '--authorize-upload', '--proposal', proposal);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(Object.keys(result.json.cloud_identity.service_bindings), providers.sort());
  assert.equal(status().services.web, 'ready');
  const latest = `.genesis/edd/${CHANGE}/verification/latest.json`;
  const saved = readJSON(file(latest));
  put(latest, { ...saved, services: { ...saved.services, web: 'observed' } });
  assert.equal(status().status, 'stale', 'metadata cannot turn readiness into a recorded service call');
  put(latest, saved);
  assert.equal(verify('--input', input).json.code, 'upload_not_authorized');
  for (const [group, action] of [['eval', 'check'], ['run', 'start']]) {
    assert.equal(cli([group, action, CHANGE, '--repo', repo]).json.code, 'upload_not_authorized');
  }
  const repeated = verify('--input', input, '--authorize-upload');
  assert.equal(repeated.status, 0, repeated.stderr + repeated.stdout);
  assert.equal(repeated.json.env, 'instabox');
  assert.ok(!existsSync(local));
});

test('refreshing the model binding keeps the original probe and package rules; traffic is receipt-bound', (t) => {
  const { repo, put, file, proposal, status, run, dir, local } = project(t);
  const source = readJSON(file(proposal));
  const dep = { kind: 'model', provider: 'stub', env: 'WRITER_URL' };
  source.runtime.dependencies = [dep];
  put(proposal, source);
  const original = run();
  assert.equal(original.status, 'verified', JSON.stringify(original));
  assert.equal(original.services, undefined);
  assert.deepEqual(original.unobserved, ['edd-model']);
  newEval(repo, CHANGE, { journey: true });
  const checks = `.genesis/edd/${CHANGE}/evals/journey/tests/checks.json`;
  const snapshot = readFileSync(file(checks));
  const revised = `${dir}/revised.json`;
  Object.assign(dep, { alias: 'writer', basePath: '', tokenEnv: 'WRITER_TOKEN', recordRequests: true });
  put(revised, source);
  const preview = hostProposal(repo, CHANGE, revised, { refresh: true });
  assert.deepEqual(preview.refresh.conflicts, []);
  assert.deepEqual(preview.refresh.rebind, ['journey']);
  assert.equal(status().status, 'verified');
  assert.equal(changeRuntime(repo, CHANGE).digest, original.runtime_digest);
  const options = { verify: true, env: 'instabox', refresh: true };
  assert.throws(() => hostProposal(repo, CHANGE, revised, options), { code: 'upload_not_authorized' });
  const verified = hostProposal(repo, CHANGE, revised, { ...options, authorizeUpload: true });
  assert.equal(verified.status, 'verified', JSON.stringify(verified));
  assert.equal(verified.input_digest, original.input_digest);
  assert.equal(verified.runtime_digest, preview.digest);
  assert.equal(verified.services['edd-model'], 'ready');
  assert.deepEqual(status().unobserved, ['edd-model']);
  assert.deepEqual(status().services, { 'edd-model': 'ready' });
  assert.ok(existsSync(file(original.cloud_result_file)));
  assert.deepEqual(readFileSync(file(checks)), snapshot);
  const row = readJSON(file(`${dir}/latest.json`));
  put(`${dir}/latest.json`, { ...row, services: { 'edd-model': 'observed' } });
  assert.equal(status().status, 'stale');
  assert.ok(!existsSync(local));
});

test('a model traffic requirement blocks promotion when only readiness is proven', (t) => {
  const { repo, put, file, proposal, run } = project(t);
  const source = readJSON(file(proposal));
  source.runtime.dependencies = [{ kind: 'model', provider: 'stub', env: 'MODEL_URL', recordRequests: true }];
  source.runtime.probeChecks.observed = ['edd-model'];
  put(proposal, source);
  const result = run();
  assert.equal(result.stage, 'services', JSON.stringify(result));
  assert.equal(result.gaps[0].code, 'runtime_service_unused');
  assert.equal(changeRuntime(repo, CHANGE), null);
});
