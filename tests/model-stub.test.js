import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { composeText } from '../src/compose.js';
import { modelStub, observerAgent, probeVerifier } from '../src/model-stub.js';
import { prepareRuntime, unboundEnv } from '../src/runtime-contract.js';
import { mockCatalog } from '../src/mock-catalog.js';

const stub = { kind: 'model', provider: 'stub', env: 'WRITER_URL' };
const binding = { ...stub, alias: 'writer', basePath: '', tokenEnv: 'WRITER_TOKEN', recordRequests: true };
const declaration = { runtime: { name: 'python', version: '3.12' }, install: [], build: [], start: ['python', 'main.py'],
  interface: { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' } };
const prepare = (dep, extra) => prepareRuntime({ declaration: { ...declaration, dependencies: [dep], ...extra }, catalog: mockCatalog() });

test('model binding is frozen, synthetic and compatible with either URL convention', () => {
  const legacy = prepare(stub);
  const prepared = prepare(binding, { requiredEnv: [binding.env, binding.tokenEnv], probeChecks: { observed: ['edd-model'] } });
  assert.equal(prepared.status, 'declared');
  assert.deepEqual(unboundEnv(prepared.runtime), []);
  assert.notEqual(prepared.digest, legacy.digest);
  for (const key of ['alias', 'basePath', 'tokenEnv', 'recordRequests']) {
    const partial = { ...binding }; delete partial[key];
    assert.notEqual(prepare(partial).digest, prepare(binding).digest);
  }
  const render = (runtime) => parse(composeText([], undefined, true, false, runtime)).services;
  const old = render(legacy.runtime);
  assert.deepEqual(old.main.environment, { WRITER_URL: 'http://edd-model:8080/v1' });
  assert.equal(old['edd-model'].networks, undefined);
  const services = render(prepared.runtime);
  assert.deepEqual(services.main.environment, { WRITER_URL: 'http://writer:8080', WRITER_TOKEN: 'genesis-test-writer' });
  assert.deepEqual(services['edd-model'].networks, { default: { aliases: ['writer'] } });
  assert.equal(services['edd-model'].volumes, undefined);
  assert.equal(prepare(stub, { probeChecks: { observed: ['edd-model'] } }).status, 'needs_input');
});

test('model bindings reject collisions, endpoints, supplied credentials and non-stub overrides', () => {
  const service = { services: [{ id: 'slack' }] };
  const aliases = ['localhost', 'slack', 'main', 'edd-redis', '127.0.0.1', 'a.b', 'any:8080', 'a-', '', 'a'.repeat(64), null];
  for (const patch of [...aliases.map((alias) => ({ alias })), { basePath: '//host' }, { basePath: '/v2' }, { basePath: null },
    { tokenEnv: 'HOME' }, { tokenEnv: 'KEY=x' }, { token: 'NO' }, { recordRequests: 'true' }, { provider: 'remote' },
    { kind: 'infrastructure', provider: 'postgres' }]) {
    assert.throws(() => prepare({ ...binding, ...patch }, service), { code: 'runtime_invalid' });
  }
  for (const tokenEnv of ['SLACK_URL', 'SLACK_BOT_TOKEN', 'WRITER_URL']) {
    assert.equal(prepare({ ...binding, tokenEnv }, service).status, 'needs_input');
  }
  assert.equal(prepare(binding, { dependencies: [binding, { kind: 'secret', env: binding.tokenEnv }] }).status, 'needs_input');
});

test('real loopback stub: ready vs observed, redacted metadata, CLI/HTTP adapters and verifier', () => {
  const adapters = ['genesis_runtime', 'http_runtime'].map((name) => observerAgent(
    readFileSync(new URL(`../src/harbor/${name}.py`, import.meta.url), 'utf8')));
  const result = spawnSync('python3', ['-I', '-B', 'tests/helpers/model-observation.py'], {
    input: JSON.stringify({ stub: modelStub(true), verifier: probeVerifier(true), adapters }), encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'verified\n');
});
