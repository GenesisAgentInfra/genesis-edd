// Real CLI, portable bundle, upload ledger, receipt, artifact and trial reader.
// Only the HTTP exchange is synthetic; no local container engine or runner access.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, initProject, projectRoot, readJSON } from '../src/project.js';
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

for (const mode of ['shape', 'unbound', 'swapped']) test(`hosted ${mode} failure cannot promote a proposal or fall back`, (t) => {
  const { repo, run, local } = project(t);
  process.env.PROBE_TEST_MODE = mode;
  const result = run();
  assert.ok(existsSync(process.env.PROBE_TEST_TRACE), JSON.stringify(result));
  assert.equal(result.status, 'blocked');
  assert.equal(result.stage, mode === 'shape' ? 'shape' : 'cloud');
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
