import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareRuntime, runtimeDigest } from '../src/runtime-contract.js';
import { bundledCatalogProvider, mockCatalog, mockSource, runtimeStandins, serviceExecution } from '../src/mock-catalog.js';
import { changeRuntime, runtimeMetadata } from '../src/prepare.js';
import { applicationSnapshot, digest, ignoredArtifacts, initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { evalSnapshot, newEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { parallelRunInputs, parallelStatus, startParallel, submitParallel } from '../src/parallel.js';
import { checkEval, startRun } from '../src/run.js';
import { workflowStatus } from '../src/workflow.js';
import { AFTER, CHANGE, SPECS, cli, confirmChecks, git, readyProject, useFakeTools, writeSpec } from './helpers/edd.js';

const protocol = { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' };
const declared = { schemaVersion: 1, workingDirectory: '.', runtime: { name: 'node', version: '22' },
  install: [['npm', 'ci']], build: [], start: ['node', 'app.js'], interface: protocol, requiredEnv: [] };
const save = (repo, file, data) => writeFileSync(path.join(repo, file), JSON.stringify(data));
const prepare = (repo, ...args) => cli(['prepare', ...args, '--repo', repo]);
function temporary(t) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-prepare-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  return repo;
}
function nodeProject(repo) {
  save(repo, 'package.json', { engines: { node: '22' }, scripts: {
    start: 'touch should-not-run', build: 'echo PRIVATE_SCRIPT', postinstall: 'touch should-not-run',
  }, dependencies: { local: 'PRIVATE_DEPENDENCY' } });
  save(repo, 'package-lock.json', {});
}

test('standalone, offline prepare uses portable metadata, never runs scripts, and never guesses the protocol', (t) => {
  const repo = temporary(t);
  nodeProject(repo);
  writeFileSync(path.join(repo, '.env'), 'API_KEY=PRIVATE_ENV\n');
  const partial = prepare(repo);
  assert.equal(partial.status, 1);
  assert.equal(partial.json.status, 'needs_input');
  assert.deepEqual(partial.json.missing.map((gap) => gap.field), ['interface.kind']);
  assert.deepEqual(partial.json.runtime.install, [['npm', 'ci']]);
  assert.deepEqual(partial.json.runtime.start, ['npm', 'run', '--silent', 'start']);
  assert.deepEqual(partial.json.runtime.build, [['npm', 'run', 'build']]);
  const dry = prepare(repo, '--interface', 'stdin-json', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.json.saved, false);
  assert.ok(!existsSync(path.join(repo, '.genesis')));
  const { json, status } = prepare(repo, '--interface', 'stdin-json');
  assert.equal(status, 0);
  assert.equal(json.status, 'detected');
  const metadata = runtimeMetadata(repo);
  assert.deepEqual(metadata, { nodeVersion: '22', start: true, build: true, lockfiles: ['package-lock.json'] });
  const portable = prepareRuntime(JSON.parse(JSON.stringify({ metadata, declaration: { interface: protocol } })));
  assert.equal(json.digest, portable.digest);
  assert.deepEqual(json.runtime, portable.runtime);
  assert.equal(prepare(repo).json.digest, json.digest);
  assert.doesNotMatch(JSON.stringify([json, readJSON(path.join(repo, json.file)), metadata]), /PRIVATE_|should-not-run|verified/);
  assert.ok(!existsSync(path.join(repo, 'should-not-run')));
});

test('package managers, versions, absent scripts and conflicting evidence produce explicit results', () => {
  const declaration = { interface: protocol, runtime: { version: '22' } };
  const detect = (extra) => prepareRuntime({ metadata: { start: true, build: false, ...extra }, declaration });
  assert.deepEqual(detect({ lockfiles: ['pnpm-lock.yaml'] }).runtime.install, [['pnpm', 'install', '--frozen-lockfile']]);
  assert.deepEqual(detect({ packageManager: 'yarn@4.0.0', lockfiles: ['yarn.lock'] }).runtime.install, [['yarn', 'install', '--immutable']]);
  assert.deepEqual(detect({ lockfiles: ['yarn.lock'] }).runtime.install, [['yarn', 'install', '--frozen-lockfile']]);
  assert.deepEqual(detect({ packageManager: 'npm@11.0.0' }).runtime.install, [['npm', 'install']]);
  assert.deepEqual(detect({ packageManager: 'npm@11.0.0' }).runtime.build, []);
  assert.ok(detect({}).missing.some(({ field }) => field === 'install'));
  assert.ok(detect({ start: false, lockfiles: ['package-lock.json'] }).missing.some(({ field }) => field === 'start'));
  assert.equal(detect({ nodeVersion: '^20 || >=22.2.0', packageManager: 'npm' }).status, 'detected');
  for (const metadata of [{ lockfiles: ['yarn.lock', 'package-lock.json'] }, { lockfiles: ['pnpm-lock.yaml'], packageManager: 'npm@11' },
    { nodeVersion: '18', packageManager: 'npm' }, { nodeVersion: '>=24', packageManager: 'npm' }]) {
    const result = detect(metadata);
    assert.equal(result.status, 'needs_input');
    assert.ok(result.conflicts.length);
    assert.equal(result.digest, undefined);
  }
});

test('candidate metadata must support declared commands even if the project has no packageManager', () => {
  const declaration = { ...declared, start: ['npm', 'run', '--silent', 'start'], build: [['npm', 'run', 'build']] };
  assert.equal(prepareRuntime({ declaration }).status, 'declared');
  assert.equal(prepareRuntime({ declaration, candidate: true }).status, 'needs_input');
  const missing = prepareRuntime({ declaration, metadata: { start: false, build: false } });
  assert.deepEqual(missing.conflicts.map((gap) => gap.field), ['install', 'build', 'start']);
  const matching = { start: true, build: true, lockfiles: ['package-lock.json'] };
  const result = prepareRuntime({ declaration, metadata: matching, candidate: true });
  assert.deepEqual(result, prepareRuntime({ declaration }));
  assert.equal(prepareRuntime({ declaration: { ...declared, install: [] }, candidate: true }).status, 'declared');
});

test('portable declarations are canonical, validated, and cannot include secret fields or shell strings', () => {
  const contract = { ...declared, requiredEnv: ['TOKEN', 'DATABASE_URL', 'TOKEN'] };
  const first = prepareRuntime({ declaration: contract });
  assert.equal(first.status, 'declared');
  assert.deepEqual(first.runtime.requiredEnv, ['DATABASE_URL', 'TOKEN']);
  const reversed = { ...Object.fromEntries(Object.entries(contract).reverse()), requiredEnv: ['DATABASE_URL', 'TOKEN'] };
  assert.equal(prepareRuntime({ declaration: reversed }).digest, first.digest);
  assert.notEqual(prepareRuntime({ declaration: { ...contract, start: ['node', 'b.js'] } }).digest, first.digest);
  for (const invalid of [{ start: 'npm start' }, { install: ['npm', 'ci'] }, { schemaVersion: 2 }, { env: { TOKEN: 'secret' } },
    { requiredEnv: ['TOKEN=secret'] }, { workingDirectory: '../app' }, { workingDirectory: '/app' }, { interface: { kind: 'cli', port: 80 } },
    { runtime: { name: 'node', version: 'not-a-version' } }]) {
    assert.throws(() => prepareRuntime({ declaration: { ...contract, ...invalid } }), { code: 'runtime_invalid' });
  }
  assert.deepEqual(prepareRuntime({ declaration: { ...contract, interface: { kind: 'http', lifecycle: 'persistent', input: 'json', output: 'json', port: 3000, method: 'POST', path: '/query' } } }).missing.map((g) => g.field), ['interface.readyPath']);
});

test('offline catalog exposes provider capabilities and binding names, not implementations or data', () => {
  const all = cli(['catalog']);
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.json.schemaVersion, 2);
  assert.deepEqual(all.json.source, { provider: 'bundled', mode: 'offline-fallback' });
  const services = all.json.services;
  assert.equal(Object.keys(services).length, 29);
  assert.ok(services['web-replay']);
  assert.deepEqual(serviceExecution('slack'), { local: { provider: 'standin' }, cloud: { provider: 'twins' } });
  assert.equal(serviceExecution('stripe').cloud.provider, 'native');
  assert.equal(serviceExecution('web').cloud.provider, 'standin');
  assert.ok(services.slack.routes.includes('* /auth.test'));
  assert.ok(services.slack.operations.includes('post_message'));
  assert.ok(services.gmail.collections.includes('messages'));
  for (const [id, entry] of Object.entries(services)) {
    const config = readJSON(mockSource(id));
    assert.deepEqual(entry.bindings, { baseUrl: config.url_env, token: config.token_env });
    assert.match(entry.version, /^sha256:[a-f0-9]{64}$/);
    assert.match(entry.revision, /^sha256:[a-f0-9]{64}$/);
    assert.equal(entry.capabilityDigest, digest(JSON.stringify(entry.capabilities)));
    for (const key of ['routes', 'operations', 'collections', 'observations', 'mcp']) {
      assert.deepEqual(entry.capabilities[key], entry[key]);
    }
    assert.equal(runtimeStandins([entry])[0].configText, readFileSync(mockSource(id), 'utf8'));
  }
  assert.doesNotMatch(all.stdout, /genesis-test-|C0LAUNCH01|"headers":|"request":|"body":/);
  assert.deepEqual(cli(['catalog', 'slack']).json, mockCatalog(['slack']));
  assert.equal(cli(['catalog', '../package']).json.code, 'mock_unknown');
  assert.equal(mockSource('../package'), undefined);
});

test('cloud and cached metadata resolve the same pins without consulting local artifacts', () => {
  const slack = bundledCatalogProvider().get('slack');
  slack.version = digest('published service version');
  const cloud = { id: 'cloud', mode: 'authoritative', ids: () => ['slack'], get: (id) => id === 'slack' ? slack : null };
  const published = mockCatalog(undefined, cloud);
  assert.deepEqual(published.source, { provider: 'cloud', mode: 'authoritative' });
  assert.deepEqual(Object.keys(published.services), ['slack']);
  assert.throws(() => mockCatalog(['gmail'], cloud), { code: 'mock_unknown' });
  const snapshot = JSON.parse(JSON.stringify(published.services));
  const cached = mockCatalog(['slack'], { id: 'local', mode: 'cache', get: (id) => snapshot[id] });
  const resolve = (catalog) => prepareRuntime({ declaration: { ...declared, services: [{ id: 'slack' }] }, catalog });
  const first = resolve(published);
  assert.equal(first.runtime.services[0].version, slack.version);
  assert.equal(resolve(cached).digest, first.digest);
  assert.notEqual(resolve(mockCatalog(['slack'])).digest, first.digest);
});

test('service pins separate capabilities, local artifacts and execution placement', () => {
  const catalog = mockCatalog(['slack']);
  const resolve = (services) => prepareRuntime({ declaration: { ...declared, services }, catalog });
  const request = [{ id: 'slack', bindings: { baseUrl: 'CHAT_URL' } }];
  const first = resolve(request);
  const [pin] = first.runtime.services;
  const { id, version, capabilityDigest, revision } = catalog.services.slack;
  assert.deepEqual(pin, { id, version, capabilityDigest, revision, bindings: { baseUrl: 'CHAT_URL', token: 'SLACK_BOT_TOKEN' } });
  const provider = bundledCatalogProvider();
  assert.equal(provider.artifact(id, revision).digest, revision);
  assert.equal(provider.artifact(id, digest('other artifact')), null);
  assert.deepEqual(runtimeStandins([pin])[0].config, { ...readJSON(mockSource(id)), url_env: 'CHAT_URL' });
  assert.throws(() => runtimeStandins([pin], { ...provider, artifact: () => null }), { code: 'runtime_catalog_changed' });
  for (const key of ['version', 'capabilityDigest']) {
    catalog.services.slack[key] = digest('changed ' + key);
    const next = resolve(request);
    assert.equal(next.status, 'declared');
    assert.notEqual(next.digest, first.digest);
    assert.throws(() => runtimeStandins(next.runtime.services), { code: 'runtime_catalog_changed' });
    const stale = resolve([pin]);
    assert.equal(stale.status, 'needs_input');
    assert.equal(stale.conflicts[0].field, `services.0.${key}`);
    assert.throws(() => resolve([{ ...pin, [key]: 'invalid' }]), { code: 'runtime_invalid' });
    catalog.services.slack[key] = pin[key];
  }
});

test('local execution verifies provider bytes and metadata, not just claimed digests', () => {
  const provider = bundledCatalogProvider();
  const pin = provider.get('slack');
  const real = provider.artifact(pin.id, pin.revision);
  for (const artifact of [undefined, () => ({ ...real, bytes: real.bytes + ' ' }),
    () => ({ ...real, bytes: '{' }), () => ({ ...real, kind: 'other' })]) {
    assert.throws(() => runtimeStandins([pin], { ...provider, artifact }), { code: 'runtime_catalog_changed' });
  }
  for (const patch of [{ id: 'other' }, { capabilities: {} }, { bindings: {} }, { loopback: !pin.loopback }]) {
    assert.throws(() => runtimeStandins([pin], { ...provider, get: () => ({ ...pin, ...patch }) }), { code: 'runtime_catalog_changed' });
  }
  for (const key of ['version', 'capabilityDigest']) {
    const catalog = mockCatalog(['slack']);
    delete catalog.services.slack[key];
    assert.equal(prepareRuntime({ declaration: { ...declared, services: [{ id: 'slack' }] }, catalog }).status, 'needs_input');
  }
});

test('local catalog rejects shadowing, linked files, unsafe bindings and invalid descriptors without leaking data', (t) => {
  const dir = temporary(t);
  const key = 'GENESIS_EDD_CATALOG_DIR';
  const prior = process.env[key];
  t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  process.env[key] = './catalog';
  const reject = () => assert.throws(() => mockCatalog(), { code: 'mock_catalog_invalid' });
  reject();
  process.env[key] = dir;
  const config = { url_env: 'ROOM_URL', token_env: 'ROOM_TOKEN', routes: [] };
  for (const [file, patch] of [['slack', {}], ['main', {}], ['edd-model', {}], ['room', { token_env: 'PATH' }],
    ['room', { routes: [{ path: 'PRIVATE_ROUTE' }] }], ['room', { mcp: { secret: 'PRIVATE_DATA' } }]]) {
    save(dir, `${file}.json`, { ...config, ...patch });
    reject();
    rmSync(path.join(dir, `${file}.json`));
  }
  symlinkSync(mockSource('slack'), path.join(dir, 'room.json'));
  reject();
});

test('frozen v1 records keep their digest on read, dispatch and candidate checks without accepting drift', (t) => {
  const repo = temporary(t);
  nodeProject(repo);
  const { id, revision, bindings } = mockCatalog(['slack']).services.slack;
  const declaration = { ...declared, services: [{ id }] };
  const catalog = { schemaVersion: 1, services: { slack: { id, revision, bindings } } };
  const { runtime, digest: original } = prepareRuntime({ declaration, catalog });
  const file = `.genesis/edd/${CHANGE}/runtime.json`;
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  const snapshot = () => save(repo, file, { format: 'genesis.runtime/1', digest: runtimeDigest(runtime), declaration, runtime });
  snapshot();
  for (const check of [undefined, 'dispatch', 'candidate']) {
    const saved = changeRuntime(repo, CHANGE, { check });
    assert.equal(saved.digest, original);
    assert.deepEqual(saved.runtime.services, [{ id, revision, bindings }]);
  }
  runtime.services[0].revision = digest('other bytes');
  snapshot();
  assert.throws(() => changeRuntime(repo, CHANGE), { code: 'runtime_catalog_changed' });
});

test('revision-only catalog snapshots still resolve without inventing service pins', () => {
  const { id, bindings, revision } = mockCatalog(['slack']).services.slack;
  const legacy = { id, bindings, revision };
  const catalog = { schemaVersion: 1, services: { slack: legacy } };
  const result = prepareRuntime({ declaration: { ...declared, services: [{ id }] }, catalog });
  assert.equal(result.status, 'declared');
  assert.deepEqual(result.runtime.services, [legacy]);
  assert.equal(runtimeStandins(result.runtime.services)[0].configText, readFileSync(mockSource(id), 'utf8'));
});

test('portable resolver freezes only selected mocks, rejects invalid bindings, missing IDs and provider conflicts', () => {
  const catalog = mockCatalog(['slack', 'gmail', 'linear']);
  const slack = { id: 'slack', bindings: { baseUrl: 'SLACK_API' } };
  const gmail = { id: 'gmail' };
  const resolve = (services) => prepareRuntime({ declaration: { ...declared, services }, catalog });
  const first = resolve([slack, gmail]);
  assert.equal(first.status, 'declared');
  assert.deepEqual(first.runtime.services.map(({ id }) => id), ['gmail', 'slack']);
  assert.deepEqual(first.runtime.services[1].bindings, { baseUrl: 'SLACK_API', token: 'SLACK_BOT_TOKEN' });
  assert.equal(resolve([gmail, slack]).digest, first.digest);
  assert.equal(resolve(first.runtime.services).digest, first.digest);
  assert.equal(resolve([{ id: 'other' }]).missing[0].field, 'services.0.id');
  assert.equal(resolve([slack, slack]).status, 'needs_input');
  assert.equal(resolve([slack, { id: 'gmail', bindings: { token: 'SLACK_API' } }]).status, 'needs_input');
  for (const service of [{ id: '../app' }, { id: 'main' }, { id: 'slack', token: 'secret' },
    { id: 'slack', bindings: { token: 'KEY=secret' } }, { id: 'slack', bindings: { baseUrl: 'http://example.test' } }]) {
    assert.throws(() => resolve([service]), { code: 'runtime_invalid' });
  }
  catalog.services.linear.revision = 'sha256:' + 'a'.repeat(64);
  assert.equal(resolve([slack, gmail]).digest, first.digest);
  catalog.services.slack.revision = 'sha256:' + 'b'.repeat(64);
  assert.notEqual(resolve([slack, gmail]).digest, first.digest);
  assert.equal(resolve(first.runtime.services).status, 'needs_input');
  catalog.services.slack.loopback = true;
  assert.match(resolve([slack, { id: 'linear' }]).conflicts[0].message, /loopback/);
  assert.deepEqual(mockCatalog(['slack']).services.slack.revision, first.runtime.services[1].revision);
});

test('new project: evidence adds change-only services to explicit defaults before parallel dispatch', (t) => {
  const repo = temporary(t);
  const tools = useFakeTools(t);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, '.dockerignore'), '.genesis\n.git\n');
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, `${SPECS.example.trimEnd()}\n- **EVIDENCE** slack\n\n#### Scenario: other\n\n- **PATH** branch\n- **WHEN** other\n- **THEN** other\n- **EVIDENCE** notion\n`);
  exportSpec(repo, CHANGE);
  save(repo, 'launch.json', declared);
  const result = prepare(repo, CHANGE, '--runtime', 'launch.json', '--service', 'gmail', '--service', 'linear', '--harness');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.json.inferred_services, ['slack']);
  const { dispatch } = startParallel(repo, CHANGE);
  assert.deepEqual(dispatch[0].runtime, dispatch[1].runtime);
  assert.deepEqual(dispatch[1].runtime.services.map(({ id }) => id), ['gmail', 'linear', 'slack']);
  assert.deepEqual(newEval(repo, CHANGE, { journey: true, caseBrief: true }).services, ['gmail', 'linear', 'slack']);
  assert.deepEqual(prepare(repo, '--dry-run').json.runtime.services.map(({ id }) => id), ['gmail', 'linear']);
  const refused = prepare(repo, CHANGE, '--service', 'unknown');
  assert.equal(refused.json.status, 'needs_input');
  assert.equal(changeRuntime(repo, CHANGE).digest, result.json.digest);
  assert.equal(tools.runs().length, 0);
});

test('failed preparation preserves the last usable contract and refuses symlinks and foreign output files', (t) => {
  const repo = temporary(t);
  nodeProject(repo);
  const previous = prepare(repo, '--interface', 'stdin-json').json;
  const output = path.join(repo, previous.file);
  const bytes = readFileSync(output, 'utf8');
  save(repo, 'pnpm-lock.yaml', {});
  assert.equal(prepare(repo).json.status, 'needs_input');
  assert.equal(readFileSync(output, 'utf8'), bytes);
  save(repo, 'unsafe.json', { requiredEnv: ['TOKEN=PRIVATE_VALUE'] });
  const refused = prepare(repo, '--runtime', 'unsafe.json');
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stderr, /PRIVATE_VALUE/);
  symlinkSync(path.join(repo, 'package.json'), path.join(repo, 'link.json'));
  assert.match(prepare(repo, '--runtime', 'link.json').json.error, /symlink/);
  assert.match(prepare(repo, '--runtime', '../elsewhere').json.error, /escapes/);
  save(repo, previous.file, { custom: true });
  assert.equal(prepare(repo).json.code, 'runtime_file_conflict');
  assert.deepEqual(readJSON(output), { custom: true });
});

test('a new project can hand B a generated launch kit before A has a runnable application', (t) => {
  const repo = temporary(t);
  const tools = useFakeTools(t);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, '.dockerignore'), '.genesis\n.git\n');
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example);
  exportSpec(repo, CHANGE);
  save(repo, 'launch.json', declared);
  const kit = prepare(repo, CHANGE, '--runtime', 'launch.json', '--harness');
  assert.equal(kit.status, 0, kit.stderr);
  assert.equal(kit.json.verifyBeforeAuthoring, false);
  const { dispatch } = startParallel(repo, CHANGE);
  assert.deepEqual(dispatch.map(({ role }) => role), ['A', 'B']);
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  assert.equal(brief.harness.runtime_digest, dispatch[1].runtime_digest);
  assert.equal(brief.verification, undefined);
  assert.equal(tools.runs().length, 0);
  assert.ok(!existsSync(path.join(repo, 'app.js')));
});

test('empty new project: prepare before dispatch, identical A/B handoff, isolated B briefs and stale receipt rejection', (t) => {
  const repo = temporary(t);
  useFakeTools(t);
  git(repo, ['init', '-q', '-b', 'main']);
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example);
  const spec = exportSpec(repo, CHANGE).id;
  const choice = workflowStatus(repo, CHANGE).suggestion.options.find((item) => item.path === 'eval');
  assert.deepEqual(choice.command, ['prepare', CHANGE, '--repo', repo]);
  assert.throws(() => startParallel(repo, CHANGE), { code: 'runtime_needs_input' });
  assert.equal(parallelStatus(repo, CHANGE).active, false);
  mkdirSync(path.join(repo, '.genesis/inputs'), { recursive: true });
  save(repo, '.genesis/inputs/launch.json', declared);
  const first = prepare(repo, CHANGE, '--runtime', '.genesis/inputs/launch.json');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.json.status, 'declared');
  assert.equal(first.json.spec, spec);
  assert.equal(exportSpec(repo, CHANGE).id, spec);
  const plan = startParallel(repo, CHANGE);
  assert.equal(plan.dispatch.length, 2);
  for (const entry of plan.dispatch) {
    assert.equal(entry.runtime_digest, first.json.digest);
    assert.deepEqual(entry.runtime, declared);
    assert.deepEqual(entry.submit.slice(-2), ['--runtime', first.json.digest]);
    assert.deepEqual(readJSON(path.join(repo, entry.runtime_file)).runtime, declared);
  }
  assert.ok(workflowStatus(repo, CHANGE).suggestion.parallel.every((entry) => entry.command.includes(first.json.digest)));
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  assert.deepEqual(brief.runtime, declared);
  assert.equal(brief.runtime_digest, first.json.digest);
  assert.equal(brief.launch, null);
  const created = newEval(repo, CHANGE, { journey: true });
  assert.equal(readJSON(path.join(created.directory, 'journey/genesis-runtime.json')).digest, first.json.digest);
  const planned = planEval(repo, CHANGE);
  assert.equal(planned.runtime_digest, first.json.digest);
  assert.ok(planned.briefs.length >= 2);
  for (const file of planned.briefs) {
    const text = readFileSync(path.join(repo, file), 'utf8');
    assert.ok(text.includes(first.json.digest));
    assert.doesNotMatch(text, /No runtime-contract.md/);
  }
  assert.throws(() => submitParallel(repo, CHANGE, 'candidate', { spec }), { code: 'parallel_runtime_changed' });
  const candidate = () => submitParallel(repo, CHANGE, 'candidate', { spec, runtime: first.json.digest });
  assert.throws(candidate, { code: 'runtime_stale' });
  save(repo, 'package.json', {});
  assert.throws(candidate, { code: 'runtime_stale' });
  save(repo, 'package-lock.json', {});
  assert.equal(candidate().candidate.state, 'ready');
  const receipt = `.genesis/edd/${CHANGE}/parallel/${spec.slice(7)}/${first.json.digest.slice(7)}/started.json`;
  const frozen = readJSON(path.join(repo, receipt));
  save(repo, receipt, { ...frozen, contract: { ...declared, install: [] } });
  assert.throws(() => parallelStatus(repo, CHANGE), { code: 'parallel_runtime_changed' });
  save(repo, receipt, frozen);
  const changed = prepare(repo, CHANGE, '--node-version', '24').json;
  assert.notEqual(changed.digest, first.json.digest);
  assert.equal(changed.spec, spec);
  assert.equal(parallelStatus(repo, CHANGE).state, 'runtime_changed');
  assert.throws(() => parallelRunInputs(repo, CHANGE), { code: 'parallel_runtime_changed' });
  assert.throws(() => submitParallel(repo, CHANGE, 'eval', { spec, runtime: first.json.digest }), { code: 'parallel_runtime_changed' });
  const next = startParallel(repo, CHANGE);
  assert.notEqual(next.dispatch[0].dispatch_id, plan.dispatch[0].dispatch_id);
  assert.ok(validateEval(repo, CHANGE).gaps.some((g) => g.code === 'runtime_binding_changed'));
  assert.equal(cli(['eval', 'rebind', CHANGE, '--runtime', first.json.digest, '--repo', repo]).status, 1);
  assert.equal(cli(['eval', 'rebind', CHANGE, '--runtime', changed.digest, '--repo', repo]).status, 0);
  assert.ok(!validateEval(repo, CHANGE).gaps.some((g) => g.code.startsWith('runtime_')));
});

test('existing project: reuse defaults, freeze a subdirectory independently of the kit, block stale trials', (t) => {
  const { repo, name } = readyProject(t, { mode: 'existing', spec: 'example', check: false });
  nodeProject(path.join(repo, 'app'));
  writeFileSync(path.join(repo, 'runtime-contract.md'), 'Legacy launch notes.\n');
  const publicFiles = ['runtime-contract.md', '.genesis/edd/harness/harness.json', '.genesis/edd/harness/PROJECT.md'];
  const contents = () => publicFiles.map((file) => readFileSync(path.join(repo, file), 'utf8'));
  const before = contents();
  save(repo, 'launch.json', { workingDirectory: 'app', interface: protocol });
  const defaults = prepare(repo, '--runtime', 'launch.json').json;
  assert.equal(defaults.runtime.workingDirectory, 'app');
  assert.equal(changeRuntime(repo, name), null);
  const frozen = prepare(repo, name).json;
  assert.equal(frozen.digest, defaults.digest);
  const bind = cli(['eval', 'rebind', name, '--runtime', frozen.digest, '--repo', repo]);
  assert.equal(bind.status, 0, bind.stderr);
  assert.ok(!validateEval(repo, name).gaps.some((gap) => gap.code.startsWith('runtime_')));
  const brief = newEval(repo, name, { journey: true, caseBrief: true });
  assert.equal(brief.launch, before[0]);
  assert.equal(brief.runtime_digest, defaults.digest);
  save(repo, 'launch.json', { workingDirectory: 'app', interface: protocol, requiredEnv: ['API_KEY'] });
  assert.notEqual(prepare(repo, '--runtime', 'launch.json').json.digest, frozen.digest);
  assert.equal(changeRuntime(repo, name, { check: 'candidate' }).digest, frozen.digest);
  rmSync(path.join(repo, 'app/package-lock.json'));
  assert.throws(() => startRun(repo, name, { trial: true }), { code: 'runtime_stale' });
  writeFileSync(path.join(repo, '.gitignore'), 'runtime.json\n');
  assert.deepEqual(ignoredArtifacts(repo, name).paths, [defaults.file, frozen.file]);
  const record = readJSON(path.join(repo, frozen.file));
  save(repo, frozen.file, { ...record, runtime: { ...record.runtime, start: ['other'] } });
  assert.throws(() => changeRuntime(repo, name), { code: 'runtime_invalid' });
  rmSync(path.join(repo, frozen.file));
  assert.ok(validateEval(repo, name).gaps.some((gap) => gap.code === 'runtime_binding_changed' && gap.message.includes('Restore')));
  assert.deepEqual(contents(), before);
});

test('a reviewed legacy kit can opt in without being rewritten; joined runs pin the prepared version', (t) => {
  const project = readyProject(t, { mode: 'new', results: AFTER, check: false });
  const { repo, name } = project;
  nodeProject(repo);
  const code = applicationSnapshot(repo).digest;
  const kit = path.join(repo, '.genesis/edd/harness/harness.json');
  const bytes = readFileSync(kit, 'utf8');
  const old = evalSnapshot(repo, name);
  const result = prepare(repo, name, '--interface', 'stdin-json');
  assert.equal(result.status, 0, result.stderr);
  const { digest, spec } = result.json;
  assert.equal(applicationSnapshot(repo).digest, code);
  assert.deepEqual(evalSnapshot(repo, name), old);
  assert.ok(validateEval(repo, name).gaps.some((g) => g.code === 'runtime_binding_changed'));
  const plan = startParallel(repo, name);
  assert.equal(cli(['eval', 'rebind', name, '--runtime', digest, '--repo', repo]).status, 0);
  assert.notDeepEqual(evalSnapshot(repo, name).run_digest, old.run_digest);
  assert.equal(readFileSync(kit, 'utf8'), bytes);
  const proof = checkEval(repo, name);
  assert.equal(proof.passed, true, JSON.stringify(proof));
  confirmChecks(project, { evaluator: true, by: 'evaluator', ref: 'prepared test' });
  for (const entry of plan.dispatch) {
    const submitted = cli([...entry.submit, '--repo', repo]);
    assert.equal(submitted.status, 0, submitted.stderr);
  }
  assert.equal(parallelRunInputs(repo, name).runtime, digest);
  const run = startRun(repo, name);
  assert.equal(run.runtime_digest, digest);
  assert.equal(run.parallel.runtime, digest);
  rmSync(path.join(repo, 'package-lock.json'));
  save(repo, 'pnpm-lock.yaml', {});
  assert.throws(() => changeRuntime(repo, name, { check: 'candidate' }), { code: 'runtime_stale' });
  assert.throws(() => submitParallel(repo, name, 'candidate', { spec, runtime: digest }), { code: 'runtime_stale' });
  const revised = prepare(repo, name).json;
  assert.deepEqual(revised.runtime.install, [['pnpm', 'install', '--frozen-lockfile']]);
  assert.equal(revised.spec, spec);
  assert.equal(startParallel(repo, name).dispatch.length, 2);
});

test('HTTP and typed dependencies are canonical, explicit and conflict-checked across providers', () => {
  const api = { kind: 'http', input: 'json', output: 'json', lifecycle: 'persistent', port: 3000, method: 'POST', path: '/message', readyPath: '/health' };
  const dependencies = [{ kind: 'infrastructure', provider: 'redis', env: 'REDIS_URL' }, { kind: 'secret', env: 'APP_KEY' }];
  const prepare = (extra) => prepareRuntime({ declaration: { ...declared, interface: api, dependencies, ...extra }, catalog: mockCatalog() });
  const original = prepare();
  assert.equal(original.status, 'declared');
  assert.equal(prepare({ dependencies: [...dependencies].reverse() }).digest, original.digest);
  assert.notEqual(prepare({ interface: { ...api, port: 3030 } }).digest, original.digest);
  assert.equal(prepare({ interface: { kind: 'http' } }).missing.some(({ field }) => field === 'interface.readyPath'), true);
  for (const props of [{ port: 0 }, { method: 'CONNECT' }, { path: '//host/' }, { readyPath: 'https://host/' }, { requestTimeoutSeconds: 0 }]) {
    assert.throws(() => prepare({ interface: { ...api, ...props } }), { code: 'runtime_invalid' });
  }
  for (const dep of [{ kind: 'secret', env: 'APP_KEY', value: 'not-permitted' }, { kind: 'env', env: 'LD_PRELOAD' },
    { kind: 'env', env: 'KEY=value' }, { kind: 'model', provider: 'stub', env: 'HOME' }, { kind: 'other', env: 'APP_KEY' }]) {
    assert.throws(() => prepare({ dependencies: [dep] }), { code: 'runtime_invalid' });
  }
  for (const env of ['PORT', 'APP_KEY', 'SLACK_URL']) {
    assert.equal(prepare({ dependencies: [...dependencies, { kind: 'env', env }], services: [{ id: 'slack' }] }).status, 'needs_input');
  }
  assert.equal(prepare({ dependencies: [{ kind: 'model', provider: 'unknown', env: 'URL' }] }).status, 'needs_input');
});

test('A Python project with a custom kit keeps its explicit entry and launch files', (t) => {
  const { repo, name } = readyProject(t, { mode: 'existing', spec: 'example', check: false });
  writeFileSync(path.join(repo, 'requirements.txt'), 'example-package\n');
  writeFileSync(path.join(repo, 'pyproject.toml'), '[project]\nname = "example"\n');
  const kit = path.join(repo, '.genesis/edd/harness/harness.json');
  const before = readFileSync(kit, 'utf8');
  assert.equal(prepare(repo).json.status, 'needs_input');
  save(repo, 'launch.json', { runtime: { name: 'python', version: '3.12' }, interface: protocol,
    install: [['python', '-m', 'pip', 'install', '-r', 'requirements.txt']], build: [], start: ['python', '-m', 'app'] });
  const frozen = prepare(repo, name, '--runtime', 'launch.json');
  assert.equal(frozen.json.status, 'declared', frozen.stderr);
  assert.equal(frozen.json.verifyBeforeAuthoring, false);
  assert.deepEqual(changeRuntime(repo, name).runtime.start, ['python', '-m', 'app']);
  assert.equal(prepare(repo, name, '--refresh').json.code, 'runtime_unsupported');
  assert.equal(readFileSync(kit, 'utf8'), before);
});
