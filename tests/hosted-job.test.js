// Offline synthetic protocol regression. This is not real cloud acceptance.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evalInterruption } from '../src/check-admission.js';
import { pythonCommand, pythonEnvironment } from '../src/python.js';

import { cloudJobCall, cloudPackageCall, cloudResumeCall, hostedCall } from '../src/instabox.js';
import { cloudJobOptions, cloudJobHeaders, cloudServiceBindings, inspectCloudResult, validateCloudReceipt } from '../src/hosted-job.js';
import { cloudVerificationStatus, verificationStatus } from '../src/runtime-receipt.js';

const [python, ...flags] = pythonCommand();
const fixture = JSON.parse(readFileSync(new URL('./fixtures/cloud-job-protocol-v1.json', import.meta.url), 'utf8'));
const bindings = JSON.parse(fixture.request.headers['X-Genesis-Service-Bindings']);
const options = (mode = 'eval') => ({ mode, source: 'cloud', runtime: 'instabox', service_bindings: bindings, upload_authorized: true });
const identity = (mode = 'eval') => ({ job: '1'.repeat(32), mode, source: 'cloud', runtime: 'instabox',
  input_sha256: fixture.request.input_sha256, service_bindings: bindings });
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const checksum = (value) => createHash('sha256').update(value).digest('hex');
function artifact(mode = 'check', changes = {}, files = { 'vm.log': Buffer.from('synthetic local result\n') }) {
  const expected = identity(mode);
  const manifest = Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) =>
    ({ path: name, bytes: bytes.length, sha256: checksum(bytes) }));
  const vm = { ...expected, runtime_ready: mode === 'check', eval_count: mode === 'check' ? 0 : 1,
    ...(mode === 'check' ? { check_steps: fixture.vm_receipt_example.check_steps } : { harbor_exit: 0 }), ...changes,
    result_sha256: checksum(JSON.stringify(canonical(manifest))) };
  const vmRaw = Buffer.from(JSON.stringify(canonical(vm)));
  const payload = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.toString('base64')]))));
  const script = `import base64, io, json, sys, tarfile
vm = sys.stdin.buffer.readline().rstrip(bytes([10]))
files = json.loads(sys.stdin.buffer.read())
output = io.BytesIO()
with tarfile.open(fileobj=output, mode='w:gz') as archive:
    entries = [('instabox.json', vm)] + [(name, base64.b64decode(data)) for name, data in files.items()]
    for name, data in entries:
        member = tarfile.TarInfo(name)
        member.size = len(data)
        archive.addfile(member, io.BytesIO(data))
sys.stdout.buffer.write(output.getvalue())`;
  const data = execFileSync(python, [...flags, '-I', '-B', '-c', script],
    { input: Buffer.concat([vmRaw, Buffer.from('\n'), payload]) });
  const receipt = { ...expected, stage: 'complete', audit: { ...expected, result_sha256: checksum(data),
    vm_receipt_sha256: checksum(vmRaw), receipt_path: 'instabox.json', machine_deleted: true, cleanup_verified: true,
    eval_count: vm.eval_count, runtime_ready: vm.runtime_ready, ...(mode === 'check' ? { check_steps: vm.check_steps } : {}) } };
  return { expected, vm, data, receipt };
}

test('Cloud synthetic gzip and three-mode header contract agree', () => {
  const payload = Buffer.from(fixture.request.body_base64, 'base64');
  assert.equal(createHash('sha256').update(payload).digest('hex'), fixture.request.input_sha256);
  for (const mode of ['verify', 'check', 'eval']) {
    const headers = cloudJobHeaders(options(mode), fixture.request.headers['Idempotency-Key']);
    const expected = { ...fixture.request.headers, 'X-Genesis-Mode': mode };
    delete expected['Content-Type'];
    expected['X-Genesis-Service-Bindings'] = headers['X-Genesis-Service-Bindings'];
    assert.deepEqual(headers, expected, 'headers bind the frozen metadata');
    assert.deepEqual(JSON.parse(headers['X-Genesis-Service-Bindings']), bindings);
  }
});

test('unknown modes, unsupported runtimes/sources, absent permission and incomplete/custom bindings block', () => {
  for (const value of [null, false, 'cloud', []]) {
    assert.throws(() => cloudJobOptions(value), { code: 'metadata_invalid' });
  }
  for (const changes of [{ mode: 'trial' }, { source: 'local' }, { runtime: 'docker' }, { upload_authorized: false },
    { service_bindings: {} }, { service_bindings: { gitlab: { ...bindings.gitlab, kind: 'custom' } } }]) {
    assert.throws(() => cloudJobOptions({ ...options(), ...changes }, ['gitlab']), { status: 'blocked' });
  }
  assert.throws(() => cloudServiceBindings({ gitlab: { ...bindings.gitlab, extra: 'secret' } }), { code: 'binding_incomplete' });
  const opaque = { gitlab: { ...bindings.gitlab, service_version: '公开 capability revision / v1' } };
  assert.equal(cloudServiceBindings(opaque).gitlab.service_version, opaque.gitlab.service_version);
  for (const key of ['short', 'contains whitespace 0001', 'x'.repeat(201)]) {
    assert.throws(() => cloudJobHeaders(options(), key), { code: 'idempotency_invalid' });
  }
});

test('every receipt field is mandatory and exact for Verify, Check and Eval', () => {
  for (const mode of ['verify', 'check', 'eval']) {
    const expected = identity(mode);
    const row = { ...expected, stage: 'complete' };
    assert.deepEqual(validateCloudReceipt(row, expected), { status: 'complete', mode, eval_eligible: false, runtime_ready: false });
    for (const key of Object.keys(expected)) {
      const missing = { ...row };
      delete missing[key];
      assert.throws(() => validateCloudReceipt(missing, expected), { code: 'receipt_binding_mismatch' });
      assert.throws(() => validateCloudReceipt({ ...row, [key]: key === 'service_bindings' ? {} : 'wrong' }, expected), { status: 'blocked' });
    }
    assert.throws(() => validateCloudReceipt(row, expected, { requireResult: true }), { code: 'result_receipt_missing' });
    assert.throws(() => validateCloudReceipt({ ...row, audit: { mode: 'wrong' } }, expected), { code: 'receipt_binding_mismatch' });
    assert.equal(cloudVerificationStatus({ ...row, runtime_ready: true }, expected).status, 'blocked');
  }
});

test('the modern call carries consent only from caller options and never task metadata', () => {
  const item = { id: 'synthetic', directory: 'task', hosts: { gitlab: '127.0.0.2' }, cloud: options() };
  assert.throws(() => cloudJobCall(item, 'target', 'logs', { timeout: 1 }), { code: 'upload_not_authorized' });
  const call = cloudJobCall(item, 'target', 'logs', { cloud: options('check'), timeout: 1, harness: 'kit' });
  const args = JSON.parse(call.command.at(-1));
  assert.equal(args.cloud.mode, 'check');
  assert.deepEqual(args.cloud.service_bindings, bindings);
  assert.equal(call.command.includes('docker'), false);
  assert.equal(call.command.includes('harbor'), false);
  const resume = cloudResumeCall('state', identity(), { upload_authorized: true });
  assert.ok(resume.includes('--resume'));
  assert.equal(JSON.parse(resume.at(-1)).input_sha256, fixture.request.input_sha256);
  assert.throws(() => cloudResumeCall('state', identity()), { code: 'upload_not_authorized' });
});

const runtimeProof = { kind: 'runtime_probe', context_sha256: 'a'.repeat(64) };
const fixtureProof = { ...runtimeProof, kind: 'package_fixture', fixture: 'good', steps: ['one', 'two'] };
const patchProof = { ...runtimeProof, kind: 'package_patch', fixture: 'bad' };

test('only caller-selected eval proofs enter options.json beside agent, never in Cloud metadata', () => {
  const item = { id: 'case', directory: 'task', hosts: { gitlab: '127.0.0.2' }, proof: runtimeProof };
  const call = (opts) => hostedCall(item, 'out', 'logs', { cloud: options(), harness: 'kit', timeout: 1, ...opts },
    opts.proof?.steps?.length || 1);
  assert.equal(Object.hasOwn(JSON.parse(call({}).command.at(-1)), 'proof'), false);
  for (const [proof, agent] of [[runtimeProof, 'genesis_runtime:RuntimeAgent'], [{ ...runtimeProof, kind: 'package_probe' }, 'nop'],
    [patchProof, 'nop'], [fixtureProof, 'genesis_fixture:FixtureAgent'], [{ ...fixtureProof, steps: [] }, 'genesis_fixture:FixtureAgent']]) {
    const job = call({ proof, agent });
    const cfg = JSON.parse(job.command.at(-1));
    assert.deepEqual(job.proof, proof);
    assert.deepEqual(cfg.proof, proof);
    assert.deepEqual(cfg.cloud, options());
    assert.equal(cfg.agent, agent);
    assert.equal(cfg.desktop, false);
    assert.equal(cfg.steps, proof.steps?.length || 1);
  }
  for (const proof of [null, [], {}, { ...runtimeProof, kind: 'check' }, { ...runtimeProof, extra: true },
    ...['A'.repeat(64), 'a'.repeat(63), 'sha256:' + 'a'.repeat(64), 1].map((context_sha256) => ({ ...runtimeProof, context_sha256 })),
    { ...runtimeProof, fixture: 'x' }, { ...runtimeProof, kind: 'package_probe', steps: [] }, { ...patchProof, steps: [] },
    { ...runtimeProof, kind: 'package_patch' }, { ...patchProof, fixture: null }, { ...patchProof, kind: 'package_fixture' },
    { ...runtimeProof, kind: 'package_fixture', steps: [] }, { ...fixtureProof, steps: 'one' }, { ...fixtureProof, steps: [1] }]) {
    assert.throws(() => call({ proof }), { code: 'proof_invalid' });
  }
  for (const changes of [{ cloud: undefined }, { cloud: options('verify') }, { cloud: options('check') },
    { cloud: { ...options(), proof: runtimeProof } }, { cloud: { ...options(), upload_authorized: false } },
    { model: 'x' }, { modelAccess: { provider: 'openai' } }, { desktop: true }, { browserOrigin: 'https://example.invalid' }]) {
    assert.throws(() => call({ proof: runtimeProof, agent: 'genesis_runtime:RuntimeAgent', ...changes }), { status: 'blocked' });
  }
});

test('the public evidence inspector validates gzip bytes and the independent VM receipt', () => {
  for (const mode of ['check', 'eval']) {
    const { data, receipt, expected, vm } = artifact(mode);
    assert.deepEqual(inspectCloudResult(data, receipt, expected), vm);
    assert.throws(() => inspectCloudResult(Buffer.concat([data, Buffer.from('changed')]), receipt, expected), { code: 'vm_receipt_invalid' });
  }
});

test('a proof binds the exact VM echo and one trial, not the job summary, static status or cached flags', () => {
  const trial = Buffer.from('{"verifier_result":{"rewards":{"reward":0}}}');
  const files = { 'harbor/result.json': Buffer.from('{}'), 'harbor/trial/result.json': trial };
  const inspect = ({ data, receipt, expected }, proof = fixtureProof) => inspectCloudResult(data, receipt, expected, proof);
  const ok = artifact('eval', { proof: fixtureProof }, files);
  assert.deepEqual(inspect(ok), ok.vm, 'fixture execution can legitimately fail a business check');
  assert.throws(() => inspectCloudResult(ok.data, ok.receipt, ok.expected), { status: 'blocked' });
  for (const proof of [patchProof, { ...fixtureProof, steps: ['two', 'one'] }, { ...fixtureProof, fixture: 'other' },
    { ...fixtureProof, context_sha256: 'b'.repeat(64) }]) {
    assert.throws(() => inspect(ok, proof), { status: 'blocked' });
  }
  for (const changes of [{}, { proof: { ...fixtureProof, extra: true } }, { proof: fixtureProof, harbor_exit: 1 },
    { proof: fixtureProof, check_steps: [] }, { proof: fixtureProof, model_access: {} }, { proof: fixtureProof, browser: true },
    { proof: fixtureProof, desktop: true }, { proof: fixtureProof, recording: {} },
    { proof: fixtureProof, job: '2'.repeat(32) }, { proof: fixtureProof, input_sha256: 'c'.repeat(64) },
    { proof: fixtureProof, service_bindings: {} }, { proof: fixtureProof, eval_count: 0 }]) {
    const row = artifact('eval', changes, files);
    Object.assign(row.receipt, { verified: true, proof: fixtureProof });
    assert.throws(() => inspect(row), { status: 'blocked' });
  }
  for (const entries of [{ 'harbor/result.json': trial }, { 'harbor/trial/steps/one/result.json': trial },
    { 'harbor/trial/result.json': Buffer.from('not JSON') }, { ...files, 'harbor/other/result.json': trial }]) {
    assert.throws(() => inspect(artifact('eval', { proof: fixtureProof }, entries)), { status: 'blocked' });
  }
  for (const mode of ['check', 'verify']) {
    assert.throws(() => inspect(artifact(mode, { proof: fixtureProof }, files)), { status: 'blocked' });
  }
  for (const changes of [{ execution: 'archive_verify_only' }, { execution: 'instabox_check' }, { cleanup_verified: false },
    { vm_receipt_sha256: 'd'.repeat(64) }, { result_sha256: 'e'.repeat(64) }]) {
    const receipt = { ...ok.receipt, audit: { ...ok.receipt.audit, ...changes } };
    assert.throws(() => inspect({ ...ok, receipt }), { status: 'blocked' });
  }
});

test('only runtime acceptance requests exact passing checks; a failed probe stays downloadable', () => {
  const checks = ['start', 'reply', 'shape', 'service-gitlab'];
  const probe = (reward) => artifact('eval', { proof: runtimeProof }, {
    'harbor/trial/result.json': Buffer.from(JSON.stringify({ exception_info: null, verifier_result: { rewards: { reward } } })),
    'harbor/trial/verifier/reward.json': Buffer.from(JSON.stringify({ reward })),
    'harbor/trial/verifier/check-results.json': Buffer.from(JSON.stringify({ results: checks.map((id) => ({ id,
      result: id === 'shape' && !reward ? 'fail' : 'pass', evidence: id === 'service-gitlab' ? 'observed' : id })) })),
  });
  const inspect = ({ data, receipt, expected }, ids) => inspectCloudResult(data, receipt, expected, runtimeProof, ids);
  const success = probe(1), failure = probe(0);
  assert.deepEqual(inspect(success, checks), success.vm);
  assert.deepEqual(inspect(failure), failure.vm);
  assert.throws(() => inspect(failure, checks), { status: 'blocked' });
  for (const ids of [null, [], checks.slice(1), [...checks, 'extra'], ['start', 'start', 'shape', 'service-gitlab']]) {
    assert.throws(() => inspect(success, ids), { status: 'blocked' });
  }
  for (const proof of [undefined, patchProof]) {
    assert.throws(() => inspectCloudResult(success.data, success.receipt, success.expected, proof, checks), { status: 'blocked' });
  }
});

test('Check readiness requires a downloaded bound proof and never becomes application verification or Eval', () => {
  const { data, receipt, expected } = artifact();
  assert.equal(cloudVerificationStatus(receipt, expected).status, 'blocked', 'status alone is insufficient');
  assert.deepEqual(cloudVerificationStatus(receipt, expected, data), { status: 'checked', execution_status: 'complete',
    mode: 'check', runtime_ready: true, eval_eligible: false, application_verified: false });
  for (const audit of [{ ...receipt.audit, cleanup_verified: false }, { ...receipt.audit, machine_deleted: false }, { ...receipt.audit, eval_count: 1 },
    { ...receipt.audit, vm_receipt_sha256: 'f'.repeat(64) }, { ...receipt.audit, check_steps: [] }]) {
    assert.equal(cloudVerificationStatus({ ...receipt, audit }, expected, data).status, 'blocked');
  }
  const incomplete = artifact('check', { check_steps: [] });
  assert.equal(cloudVerificationStatus(incomplete.receipt, incomplete.expected, incomplete.data).status, 'blocked');
  const evalRun = artifact('eval');
  assert.equal(cloudVerificationStatus(evalRun.receipt, evalRun.expected, evalRun.data).status, 'blocked');
});

test('the authoring ledger re-reads Cloud proof and never promotes checked to verified', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-cloud-ledger-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const { data, receipt, expected } = artifact();
  const dir = path.join(repo, '.genesis/edd/synthetic/verification');
  mkdirSync(dir, { recursive: true });
  const row = { format: 'genesis.runtime-verification/1', spec: 'spec', runtime_digest: 'runtime', candidate: 'candidate',
    env: 'cloud', status: 'checked', cloud_receipt: receipt, cloud_identity: expected, cloud_result_file: 'result.tgz' };
  const file = path.join(dir, 'latest.json');
  const status = () => verificationStatus(repo, 'synthetic', 'spec', { digest: 'runtime' }, 'candidate');
  writeFileSync(path.join(repo, 'result.tgz'), data);
  writeFileSync(file, JSON.stringify(row));
  assert.equal(status().status, 'checked');
  assert.equal(status().application_verified, false);
  rmSync(path.join(repo, 'result.tgz'));
  assert.equal(status().status, 'blocked');
  writeFileSync(path.join(repo, 'result.tgz'), data);
  writeFileSync(file, JSON.stringify({ ...row, cloud_identity: { ...expected, input_sha256: 'f'.repeat(64) } }));
  assert.equal(status().status, 'blocked');
});

test('cloud-only packaging uses no Docker/Harbor and strips transport consent from the archive', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-cloud-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = path.join(root, 'task'), kit = path.join(root, 'kit'), output = path.join(root, 'input.tgz');
  mkdirSync(task); mkdirSync(kit);
  writeFileSync(path.join(task, 'task.toml'), 'version = "1.0"\n');
  writeFileSync(path.join(kit, 'adapter.py'), 'print("synthetic")\n');
  const [command, ...args] = cloudPackageCall(task, kit, output, { cloud: options('verify'), services: { gitlab: '127.0.0.2' } });
  const result = JSON.parse(execFileSync(command, args, { encoding: 'utf8', env: process.platform === 'win32' ? pythonEnvironment() : { PATH: '/usr/bin:/bin' } }));
  assert.equal(result.input_sha256, createHash('sha256').update(readFileSync(output)).digest('hex'));
  assert.ok(result.bytes > 0);
});

test('Python transport and persisted recovery use offline synthetic responses only', () => {
  execFileSync(python, [...flags, '-I', '-B', 'tests/hosted_job_synthetic.py'], { stdio: 'pipe' });
});

test('Client and Runner modules agree on synthetic packages, proofs, recovery and tombstones',
  { skip: process.env.GENESIS_EDD_SYNTHETIC_CLOUD_ROOT ? false : 'Separate Cloud checkout was not supplied for this optional cross-repository test.' }, () => {
    execFileSync(python, [...flags, '-I', '-B', 'tests/hosted_cloud_cross.py', process.env.GENESIS_EDD_SYNTHETIC_CLOUD_ROOT], { stdio: 'pipe' });
  });

test('Cloud CLI packs all modes offline and refuses changed or unapproved upload bytes', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-cloud-cli-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  for (const subdir of ['task', 'kit']) mkdirSync(path.join(repo, subdir));
  writeFileSync(path.join(repo, 'task', 'task.toml'), 'version = "1.0"');
  writeFileSync(path.join(repo, 'kit', 'adapter.py'), '# synthetic');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/genesis-edd.js', import.meta.url)),
      'cloud', ...args, '--repo', repo], { encoding: 'utf8' });
    return JSON.parse(result.stdout || result.stderr);
  };
  for (const mode of ['verify', 'check', 'eval']) {
    const args = ['pack', '--mode', mode, '--task', 'task', '--kit', 'kit'];
    if (mode !== 'eval') assert.equal(run(...args, '--agent', 'nop').code, 'unsupported_cloud_configuration');
    else assert.equal(run(...args).code, 'agent_required');
    const packed = run(...args, ...(mode === 'eval' ? ['--agent', 'nop'] : []));
    assert.equal(packed.status, 'packed');
    t.after(() => rmSync(packed.state, { recursive: true, force: true }));
    const archive = path.join(packed.state, 'input.tgz');
    assert.equal(packed.input_sha256, checksum(readFileSync(archive)));
    assert.equal(run('submit', '--state', packed.state).code, 'upload_not_authorized');
    assert.equal(run('resume', '--state', packed.state).code, 'known_job_required');
    writeFileSync(archive, 'changed');
    assert.equal(run('submit', '--state', packed.state, '--approve-sha256', packed.input_sha256).code, 'input_identity_invalid');
  }
});

test('direct eval pause distinguishes preflight, unknown writes, lost status, handoff and VM failures', () => {
  const logs = mkdtempSync(path.join(os.tmpdir(), 'edd-eval-pause-'));
  const target = path.join(logs, 'attempt-1');
  mkdirSync(target);
  const reason = (status = 1) => evalInterruption({ logs, attempts: 1 }, { status }, true);
  const save = (file, row) => writeFileSync(path.join(target, file), JSON.stringify(row));
  try {
    assert.equal(reason(), 'job_record_missing');
    writeFileSync(path.join(logs, 'preflight.json'), JSON.stringify({ stage: 'health', error: 'runner_preflight_unavailable' }));
    assert.equal(reason(), 'runner_preflight_unavailable');
    save('job.json', { state: 'outcome_unknown' });
    assert.equal(reason(), 'outcome_unknown');
    const job = 'a'.repeat(32);
    save('job.json', { job, state: 'blocked', error: 'status_unavailable' });
    assert.equal(reason(), 'status_unavailable');
    save('job.json', { job, receipt: { job, stage: 'blocked' } });
    assert.equal(reason(), 'model_handoff_incomplete');
    save('model-key.json', { state: 'outcome_unknown' });
    assert.equal(reason(), 'model_handoff_unknown');
    save('model-key.json', { state: 'accepted' });
    assert.equal(reason(), 'remote_job_blocked');
    const diagnostics = {};
    save('job.json', { job, receipt: { job, stage: 'blocked', vm_failure: {
      step: 'cli_input', category: 'CliInputError', code: 'cli_input_slack_parent_missing',
      input_record: 3, expected_input_record: 2, input_record_count: 4, private: 'omit this',
    } } });
    assert.equal(evalInterruption({ logs, attempts: 1 }, { status: 1 }, true, diagnostics), 'remote_job_blocked');
    assert.deepEqual(diagnostics, {
      vm_step: 'cli_input', vm_failure_code: 'cli_input_slack_parent_missing',
      input_record: 3, expected_input_record: 2, input_record_count: 4,
    });
    save('job.json', { job, receipt: { job, stage: 'failed' } });
    assert.equal(reason(), 'remote_job_failed');
    save('job.json', { job, receipt: { job, stage: 'complete' } });
    assert.equal(reason(), 'cloud_client_error');
    assert.equal(reason(0), null);
  } finally { rmSync(logs, { recursive: true, force: true }); }
});

test('a VM failure exposes a bounded diagnostic, never VM logs or a retry instruction', t => {
  const logs = mkdtempSync(path.join(os.tmpdir(), 'edd-vm-'));
  t.after(() => rmSync(logs, { recursive: true, force: true }));
  mkdirSync(path.join(logs, 'attempt-1'));
  const receipt = { ...identity(), stage: 'blocked', vm_failure: { step: 'seal_evidence', harbor_exit: 1, debug: 'private' } };
  writeFileSync(path.join(logs, 'attempt-1/job.json'), JSON.stringify({ job: receipt.job, receipt }));
  const details = {};
  assert.equal(evalInterruption({ logs, attempts: 1 }, { status: 1 }, false, details), 'remote_job_blocked');
  assert.deepEqual(details, { vm_step: 'seal_evidence', harbor_exit: 1 });
});
