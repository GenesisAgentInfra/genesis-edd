import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { ROOT, digest, initProject, projectRoot, readJSON } from '../src/project.js';
import { changeRuntime } from '../src/prepare.js';
import { runtimeAgent } from '../src/runtime-harness.js';
import { probeInput, verificationStatus } from '../src/runtime-receipt.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { newEval, rebindEval, validateEval } from '../src/eval.js';
import { generateFixture, planEval } from '../src/plan.js';
import { startRun } from '../src/run.js';
import { workflowStatus } from '../src/workflow.js';
import { CHANGE, SPECS, cli, git, useFakeTools, writeSpec } from './helpers/edd.js';

const input = '.genesis/inputs/probe.json';
const harness = '.genesis/edd/harness';
const change = `.genesis/edd/${CHANGE}`;
const pass = { start: 'pass', reply: 'pass' };
const flags = ['--env', 'docker', '--input', input];
function setup(t, { prepared = true } = {}) {
  const tools = useFakeTools(t);
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-runtime-test-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const file = (f) => path.join(repo, f);
  const put = (f, data) => writeFileSync(file(f), typeof data === 'string' ? data : JSON.stringify(data));
  const results = (entry) => put('app/results.json', { 'runtime-probe': entry });
  git(repo, ['init', '-q', '-b', 'main']);
  mkdirSync(file('app'));
  put('package.json', { engines: { node: '22' }, scripts: { start: 'touch HOST_RAN', build: 'touch HOST_RAN' } });
  put('package-lock.json', {});
  put('.dockerignore', '.genesis\n.git\n');
  put('.env', 'UNAVAILABLE=SECRET_VALUE\n');
  results(pass);
  initProject(repo, 'existing', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example);
  const spec = exportSpec(repo, CHANGE).id;
  mkdirSync(file('.genesis/inputs'), { recursive: true });
  put(input, '{\n  "request":"SAFE_PROBE", "id":9007199254740993\n}\n');
  const prepare = (...args) => cli(['prepare', CHANGE, '--repo', repo, ...args]);
  if (prepared) {
    const result = prepare('--interface', 'stdin-json');
    assert.equal(result.status, 0, result.stderr);
  }
  const run = (...args) => cli(['run', 'verify', CHANGE, '--repo', repo, ...args]);
  const verify = () => startRun(repo, CHANGE, { mode: 'verify', input, env: 'docker' });
  const status = () => verificationStatus(repo, CHANGE, spec, changeRuntime(repo, CHANGE)).status;
  return { repo, tools, file, put, results, spec, run, verify, status, prepare };
}

test('static preparation previews and writes a reusable kit without executing or bypassing verification', (t) => {
  const { repo, file, tools, prepare, verify, put, status } = setup(t, { prepared: false });
  assert.throws(() => newEval(repo, CHANGE), { code: 'runtime_missing' });
  const preview = prepare('--interface', 'stdin-json', '--harness', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.json.harness_digest);
  assert.equal(changeRuntime(repo, CHANGE), null);
  assert.ok(!existsSync(file(harness)));
  const result = prepare('--interface', 'stdin-json', '--harness');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.harness_digest, preview.json.harness_digest);
  assert.equal(result.json.harness, harness);
  assert.ok(existsSync(file(`${harness}/environment/Dockerfile`)));
  assert.equal(status(), 'pending');
  assert.throws(() => newEval(repo, CHANGE), { code: 'runtime_verification_required' });
  put('.genesis/inputs/revised.json', { start: ['node', 'new.js'] });
  const conflict = prepare('--runtime', '.genesis/inputs/revised.json', '--interface', 'stdin-json', '--harness');
  assert.equal(conflict.json.code, 'runtime_harness_changed');
  assert.equal(changeRuntime(repo, CHANGE).digest, result.json.digest);
  assert.equal(readJSON(file('.genesis/edd/runtime.json')).digest, result.json.digest);
  assert.equal(tools.runs().length, 0);
  assert.equal(verify().status, 'verified');
});

test('existing app: verify uses a disposable Runner task before the first package, then reuses the launch kit', (t) => {
  const { repo, tools, file, spec, run, status } = setup(t);
  const brief = () => newEval(repo, CHANGE, { journey: true, caseBrief: true });
  const option = () => workflowStatus(repo, CHANGE).suggestion.options.find(({ path }) => path === 'eval').command;
  assert.equal(status(), 'pending');
  assert.deepEqual(option().slice(0, 3), ['run', 'verify', CHANGE]);
  assert.throws(brief, { code: 'runtime_verification_required' });
  assert.throws(() => newEval(repo, CHANGE), { code: 'runtime_verification_required' });
  assert.equal(tools.runs().length, 0);
  assert.match(probeInput(repo, input), /9007199254740993/);
  const result = run(...flags);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.json.spec, spec);
  assert.equal(result.json.status, 'verified');
  assert.equal(result.json.verdict, undefined);
  assert.equal(result.json.input_digest, digest(probeInput(repo, input)));
  assert.equal(tools.runs().length, 1);
  const [call] = tools.runs();
  assert.ok(call.argv.includes(runtimeAgent));
  assert.notEqual(call.env.GENESIS_EDD_REPO, repo);
  assert.ok(!existsSync(call.env.GENESIS_EDD_REPO));
  assert.ok(!existsSync(file('HOST_RAN')));
  const receipt = file(`${change}/verification/latest.json`);
  assert.doesNotMatch(readFileSync(receipt, 'utf8'), /SAFE_PROBE|SECRET_VALUE/);
  assert.match(readFileSync(file('.genesis/edd/.gitignore'), 'utf8'), /\/verification\//);
  for (const folder of ['evals', 'runs', 'checks']) assert.ok(!existsSync(file(`${change}/${folder}`)), folder);
  assert.equal(status(), 'verified');
  assert.deepEqual(option().slice(0, 3), ['eval', 'new', CHANGE]);
  assert.throws(() => newEval(repo, CHANGE, { journey: true, caseBrief: true, cloud: true }), { code: 'runtime_verification_required' });
  const kit = brief();
  assert.equal(kit.verification.status, 'verified');
  assert.equal(kit.harness.agent, runtimeAgent);
  assert.equal(kit.harness.runtime_digest, result.json.runtime_digest);
  const dockerfile = readFileSync(file(`${harness}/environment/Dockerfile`), 'utf8');
  assert.match(dockerfile, /FROM node:22-bookworm-slim/);
  assert.match(dockerfile, /RUN \["npm","ci"\][\s\S]*RUN \["npm","run","build"\]/);
  const adapter = readFileSync(file(`${harness}/genesis_runtime.py`), 'utf8');
  assert.ok(adapter.includes(JSON.stringify(kit.harness.start)), 'portable adapter contains launch argv, not a dependency on a local JSON file');
  newEval(repo, CHANGE, { journey: true });
  assert.equal(planEval(repo, CHANGE).runtime_digest, result.json.runtime_digest);
  assert.deepEqual(readJSON(file(`${harness}/harness.json`)), kit.harness);
  assert.ok(!validateEval(repo, CHANGE).gaps.some((gap) => gap.code.startsWith('runtime_')));
});

test('verification is bound to input, code and generated files, and never overwrites a custom adapter', (t) => {
  const { repo, put, tools, file, verify, status } = setup(t);
  const original = readFileSync(file(input), 'utf8');
  assert.equal(verify().status, 'verified');
  put(input, {});
  assert.equal(status(), 'stale');
  put(input, original);
  put('app/new.js', 'a change');
  assert.equal(status(), 'stale');
  rmSync(file('app/new.js'));
  const kit = `${harness}/harness.json`;
  put(kit, { standin_image: 'example:local', ...readJSON(file(kit)) });
  assert.equal(status(), 'verified');
  put(`${harness}/genesis_runtime.py`, 'custom');
  assert.equal(status(), 'stale');
  assert.throws(verify, { code: 'runtime_harness_changed' });
  assert.equal(readFileSync(file(`${harness}/genesis_runtime.py`), 'utf8'), 'custom');
  assert.equal(tools.runs().length, 1);
  assert.throws(() => newEval(repo, CHANGE), { code: 'runtime_verification_required' });
});

test('changing the runtime does not silently rebind the generated environment', (t) => {
  const { repo, put, verify, prepare } = setup(t);
  assert.equal(verify().status, 'verified');
  newEval(repo, CHANGE);
  put('.genesis/inputs/launch.json', { start: ['node', 'different.js'], interface: changeRuntime(repo, CHANGE).runtime.interface });
  const revised = prepare('--runtime', '.genesis/inputs/launch.json').json;
  assert.ok(validateEval(repo, CHANGE).gaps.some(({ code }) => code === 'runtime_harness_changed'));
  assert.throws(() => rebindEval(repo, CHANGE, revised.digest), { code: 'runtime_harness_changed' });
});

test('explicit docker and a safe file are mandatory; deferring performs no execution and is not verification', (t) => {
  const { repo, tools, run, status, put } = setup(t);
  for (const args of [[], ['--env', 'instabox', '--input', input], ['--env', 'docker'],
    ['--env', 'docker', '--input', '../outside'], ['--defer', 'unknown'], ['--defer', 'needs-standins', ...flags]]) {
    assert.notEqual(run(...args).status, 0);
  }
  put(input, 'SECRET_INPUT');
  const bad = run(...flags);
  assert.equal(bad.json.code, 'runtime_input_invalid');
  assert.doesNotMatch(bad.stderr, /SECRET_INPUT/);
  const deferred = run('--defer', 'needs-standins');
  assert.equal(deferred.json.execution_status, 'not_run');
  assert.equal(status(), 'deferred');
  assert.equal(tools.runs().length, 0);
  assert.deepEqual(newEval(repo, CHANGE, { journey: true, caseBrief: true }).verification,
    { status: 'deferred', reason: 'needs-standins' });
});

test('no proof or business failure for missing tools, unbound variables, invalid build context or failed probes', (t) => {
  const { tools, put, results, file, run, verify, status, prepare } = setup(t);
  put('.dockerignore', 'node_modules\n');
  assert.equal(verify().gaps[0].code, 'dockerignore_missing');
  put('.dockerignore', '.genesis\n.git\n');
  tools.docker(false);
  const blocked = run(...flags);
  assert.equal(blocked.status, 1);
  assert.equal(blocked.json.stage, 'tools');
  tools.docker(true);
  assert.equal(verify().status, 'verified');
  for (const [value, stage] of [[{ ...pass, reply: 'fail' }, 'reply'], [{ ...pass, start: 'fail' }, 'start'],
    [{ ...pass, $reward: 0 }, 'evidence'], ['exception', 'harbor']]) {
    results(value);
    const result = verify();
    assert.equal(result.status, 'blocked');
    assert.equal(result.stage, stage);
    assert.equal(result.verdict, undefined);
    assert.equal(status(), 'blocked');
  }
  put('.genesis/inputs/launch.json', { requiredEnv: ['UNAVAILABLE'] });
  assert.equal(prepare('--interface', 'stdin-json', '--runtime', '.genesis/inputs/launch.json').status, 0);
  const unbound = verify();
  assert.equal(unbound.gaps[0].code, 'runtime_env_unbound');
  assert.doesNotMatch(JSON.stringify(unbound), /SECRET_VALUE/);
  assert.equal(tools.runs().length, 5);
  for (const folder of ['runs', 'checks']) assert.ok(!existsSync(file(`${change}/${folder}`)));
});

test('technical verifier checks invocation and strict JSON, not the business answer', () => {
  const script = `import hashlib, runpy, sys
check = runpy.run_path(sys.argv[1])['check']
reply = dict(argv=['node', 'app.js'], cwd='/app', stdin='{}', exit_status=0, signal=None, stdout='{"success":false}')
expected = dict(start=reply['argv'], cwd='/app', input=hashlib.sha256(b'{}').hexdigest())
assert check(reply, expected) == (True, True)
for invalid in ('', 'log\\n{}', 'NaN', '{} {}'):
    assert check(dict(reply, stdout=invalid), expected) == (True, False)
for wrong in (dict(exit_status=1), dict(signal=9), dict(argv=[]), dict(cwd='/'), dict(stdin='[]')):
    assert check({**reply, **wrong}, expected) == (False, False)`;
  const out = spawnSync('python3', ['-I', '-c', script, path.join(ROOT, 'src/harbor/verify_runtime.py')], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
});

test('a host-only service flows through prepare, verify, case brief and plan without a bundled file', (t) => {
  const { repo, file, results, prepare, verify } = setup(t, { prepared: false });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-catalog-'));
  const key = 'GENESIS_EDD_CATALOG_DIR';
  const prior = process.env[key];
  t.after(() => {
    if (prior === undefined) delete process.env[key]; else process.env[key] = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env[key] = dir;
  const descriptor = path.join(dir, 'calendar-local.json');
  const bytes = JSON.stringify({ url_env: 'ROOM_URL', token_env: 'ROOM_TOKEN', collections: {},
    routes: [{ method: 'POST', path: '/rooms', status: 200, body: { message: 'PRIVATE_FIXTURE' } }] }) + '\n';
  writeFileSync(descriptor, bytes);
  const catalog = cli(['catalog', 'calendar-local']);
  assert.equal(catalog.status, 0, catalog.stderr);
  assert.doesNotMatch(catalog.stdout, /PRIVATE_FIXTURE/);
  assert.deepEqual(catalog.json.source, { provider: 'local', mode: 'extended' });
  const prepared = prepare('--interface', 'stdin-json', '--service', 'calendar-local');
  assert.equal(prepared.status, 0, prepared.stderr);
  results({ ...pass, 'service-calendar-local': 'pass', $evidence: { 'service-calendar-local': 'observed' } });
  const checked = verify();
  assert.equal(checked.status, 'verified');
  assert.equal(checked.services['calendar-local'], 'observed');
  assert.equal(readFileSync(file(`${harness}/standins/calendar-local.json`), 'utf8'), bytes);
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  assert.deepEqual(brief.catalog, catalog.json);
  newEval(repo, CHANGE, { journey: true });
  const plan = planEval(repo, CHANGE);
  assert.deepEqual(plan.catalog, brief.catalog);
  assert.equal(plan.runtime_digest, checked.runtime_digest);
  writeFileSync(descriptor, bytes + ' ');
  assert.throws(() => changeRuntime(repo, CHANGE), { code: 'runtime_catalog_changed' });
  rmSync(descriptor);
  assert.throws(() => changeRuntime(repo, CHANGE), { code: 'runtime_catalog_changed' });
});

test('verify, case brief and plan share the pinned services, isolating seeds and detecting drift before execution', (t) => {
  const { repo, file, put, results, prepare, verify, status, tools } = setup(t, { prepared: false });
  const declaration = '.genesis/inputs/launch.json';
  put(declaration, {
    services: [{ id: 'slack', bindings: { baseUrl: 'CHAT_URL', token: 'BOT_KEY' } }],
    requiredEnv: ['CHAT_URL', 'BOT_KEY', 'GMAIL_URL'],
  });
  const prepared = prepare('--runtime', declaration, '--interface', 'stdin-json', '--service', 'gmail');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.ok(!existsSync(file(harness)));
  const servicePass = { ...pass, 'service-gmail': 'pass', 'service-slack': 'pass',
    $evidence: { 'service-gmail': 'ready', 'service-slack': 'observed' } };
  results(servicePass);
  const checked = verify();
  assert.equal(checked.status, 'verified');
  assert.equal(checked.runtime_digest, prepared.json.digest);
  assert.deepEqual(checked.services, { gmail: 'ready', slack: 'observed' });
  assert.doesNotMatch(readFileSync(file(`${change}/verification/latest.json`), 'utf8'), /genesis-test-|SAFE_PROBE|SECRET_VALUE/);
  const config = `${harness}/standins/slack.json`;
  assert.equal(readJSON(file(config)).url_env, 'CHAT_URL');
  put(`${harness}/standins/notion.json`, {}); // Not selected by this change.
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  assert.deepEqual(brief.services, ['gmail', 'slack']);
  assert.deepEqual(brief.verification.services, checked.services);
  assert.deepEqual(brief.runtime.services, prepared.json.runtime.services);
  assert.deepEqual(Object.keys(brief.catalog.services).sort(), brief.services);
  for (const service of brief.runtime.services) {
    const entry = brief.catalog.services[service.id];
    assert.equal(service.version, entry.version);
    assert.equal(service.capabilityDigest, entry.capabilityDigest);
    assert.equal(service.revision, entry.revision);
  }
  newEval(repo, CHANGE, { journey: true });
  const plan = planEval(repo, CHANGE);
  assert.deepEqual(plan.standins, brief.services);
  assert.deepEqual(plan.catalog, brief.catalog);
  assert.equal(plan.runtime_digest, checked.runtime_digest);
  assert.equal(readJSON(file(`${change}/evals/journey/genesis-runtime.json`)).digest, checked.runtime_digest);
  assert.deepEqual(plan.kit_copied, []);
  const env = `${change}/evals/journey/environment`;
  const compose = `${env}/docker-compose.yaml`;
  const text = readFileSync(file(compose), 'utf8');
  assert.match(text, /CHAT_URL: http:\/\/slack:8080/);
  assert.match(text, /BOT_KEY: genesis-test-slack/);
  assert.deepEqual(parse(text).services.main.volumes, ['evidence:/evidence/services:ro', 'intervals:/run/edd-records:ro']);
  assert.ok(parse(text).services.slack.volumes.includes('intervals:/run/edd-records'));
  assert.deepEqual(parse(text).services.gmail.volumes, ['evidence:/evidence/services']);
  assert.match(text, /internal: true/);
  assert.doesNotMatch(text, /notion|SECRET_VALUE/);
  const seed = `${env}/standins/slack.json`;
  assert.deepEqual(readJSON(file(seed)), {});
  const gaps = () => validateEval(repo, CHANGE).gaps.filter(({ code }) => code.startsWith('runtime_'));
  put(seed, { collections: { channels: [] } });
  assert.deepEqual(gaps(), []);
  put(seed, { headers: { authorization: 'different' } });
  assert.equal(gaps()[0].code, 'runtime_seed_invalid');
  put(seed, {});
  put(compose, text.replace('CHAT_URL:', 'DIFFERENT_URL:'));
  assert.equal(gaps()[0].code, 'runtime_services_changed');
  assert.throws(() => startRun(repo, CHANGE, { trial: true, env: 'docker' }), /prepared services/);
  planEval(repo, CHANGE);
  assert.deepEqual(gaps(), []);
  const checks = `${change}/evals/journey/tests/checks.json`;
  const data = readJSON(file(checks));
  const unselected = structuredClone(data);
  unselected.checks[0].rule = { type: 'effect', service: 'notion', path: '/v1/pages', method: 'POST' };
  put(checks, unselected);
  const fixture = generateFixture(repo, CHANGE, file(`${change}/evals/journey`));
  assert.ok(fixture.unsatisfied.some(({ reason }) => reason.includes('no kit stand-in config is named notion')));
  data.checks[0].evidence = 'github';
  put(checks, data);
  assert.throws(() => planEval(repo, CHANGE), { code: 'runtime_service_missing' });
  assert.ok(!existsSync(file(`${harness}/standins/github.json`)));
  put(config, { custom: true });
  assert.equal(status(), 'stale');
  assert.equal(gaps()[0].code, 'runtime_harness_changed');
  assert.throws(verify, { code: 'runtime_harness_changed' });
  assert.deepEqual(readJSON(file(config)), { custom: true });
  assert.equal(tools.runs().length, 1);
});

test('bad auth, unknown paths and missing mock evidence block even a valid JSON reply; no host fallback', (t) => {
  const { prepare, results, verify, put, tools, status } = setup(t, { prepared: false });
  const args = ['--interface', 'stdin-json', '--service', 'slack'];
  put('.genesis/inputs/launch.json', { requiredEnv: ['SLACK_URL', 'UNAVAILABLE'] });
  assert.equal(prepare(...args, '--runtime', '.genesis/inputs/launch.json').status, 0);
  const blocked = verify();
  assert.equal(blocked.stage, 'environment');
  assert.match(blocked.gaps[0].message, /UNAVAILABLE/);
  assert.doesNotMatch(blocked.gaps[0].message, /SLACK_URL|SECRET_VALUE/);
  assert.equal(tools.runs().length, 0);
  put('.genesis/inputs/launch.json', {});
  assert.equal(prepare(...args, '--runtime', '.genesis/inputs/launch.json').status, 0);
  for (const [value, state, expected] of [['fail', 'auth', 'auth'], ['fail', 'route', 'route'], ['fail', 'provider', 'provider'],
    ['missing', 'observed', 'evidence'], ['pass', 'SECRET_VALUE', 'evidence']]) {
    results({ ...pass, 'service-slack': value, $evidence: { 'service-slack': state } });
    const result = verify();
    assert.equal(result.stage, 'services');
    assert.equal(result.gaps[0].code, `runtime_service_${expected}`);
    assert.equal(status(), 'blocked');
    assert.doesNotMatch(JSON.stringify(result), /SECRET_VALUE/);
  }
});

test('technical mock diagnostics distinguish readiness from traffic and do not judge business 404s', () => {
  const script = `import json, runpy, sys, tempfile
from pathlib import Path
status = runpy.run_path(sys.argv[1])['service_status']
with tempfile.TemporaryDirectory() as tmp:
    ledger = Path(tmp) / 'service.jsonl'
    assert status(ledger) == 'evidence'
    ledger.touch()
    assert status(ledger) == 'ready'
    for code, route, body, wanted in [(404, 0, {'error':'not found'}, 'observed'), (200, None, {}, 'observed'),
          (404, None, {'error':'no stand-in route'}, 'route'), (401, 1, {}, 'auth'), (403, 1, {}, 'auth'), (501, 1, {}, 'provider')]:
        ledger.write_text(json.dumps({'status':200}) + '\\n' + json.dumps(dict(status=code, route=route, response=body)))
        assert status(ledger) == wanted
    ledger.write_text('bad data')
    assert status(ledger) == 'evidence'`;
  const out = spawnSync('python3', ['-I', '-c', script, path.join(ROOT, 'src/harbor/verify_runtime.py')], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
});

const http = { kind: 'http', input: 'json', output: 'json', lifecycle: 'persistent', port: 3300, method: 'POST', path: '/chat', readyPath: '/health' };
const launch = '.genesis/inputs/launch.json';
test('Verify and plan share HTTP wiring and isolated providers; passing a variable requires explicit permission', (t) => {
  const { repo, file, put, results, prepare, run, tools, status } = setup(t, { prepared: false });
  const key = 'EDD_TEST_RUNTIME_SECRET';
  const prior = process.env[key];
  t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  put(launch, { interface: http, dependencies: [
    { kind: 'model', provider: 'stub', env: 'MODEL_URL' }, { kind: 'infrastructure', provider: 'postgres', env: 'DATABASE_URL' },
    { kind: 'infrastructure', provider: 'redis', env: 'CACHE_URL' }, { kind: 'secret', env: key },
  ], requiredEnv: ['PORT', 'MODEL_URL', key, 'DATABASE_URL', 'CACHE_URL'] });
  const prepared = prepare('--runtime', launch, '--harness');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.deepEqual(readJSON(file(`${harness}/harness.json`)).http, http);
  delete process.env[key];
  const args = [...flags, '--allow-env', key];
  assert.equal(run(...args).json.stage, 'environment');
  process.env[key] = 'PRIVATE_SYNTHETIC_TEST';
  assert.equal(run(...flags).json.stage, 'environment');
  assert.equal(tools.runs().length, 0);
  results({ ...pass, reply: 'fail' });
  assert.equal(run(...args).json.stage, 'response');
  results(pass);
  const verified = run(...args);
  assert.equal(verified.json.status, 'verified', verified.stderr + verified.stdout);
  assert.equal(status(), 'verified');
  assert.deepEqual(verified.json.host_env, [key]);
  newEval(repo, CHANGE, { journey: true });
  planEval(repo, CHANGE);
  const text = readFileSync(file(`${change}/evals/journey/environment/docker-compose.yaml`), 'utf8');
  assert.doesNotMatch(text + verified.stdout + readFileSync(file(`${change}/verification/latest.json`), 'utf8'), /PRIVATE_SYNTHETIC_TEST/);
  const { services, networks } = parse(text);
  assert.equal(networks.default.internal, true);
  assert.equal(services.main.environment.PORT, '3300');
  assert.equal(services.main.environment.MODEL_URL, 'http://edd-model:8080/v1');
  assert.match(services.main.environment[key], /\$\{EDD_TEST_RUNTIME_SECRET:\?/);
  assert.ok(services.main.configs.some(({ target }) => target === '/opt/record_http.py'));
  for (const dep of ['edd-model', 'edd-redis', 'edd-postgres']) {
    assert.equal(services.main.depends_on[dep].condition, 'service_healthy');
    assert.ok(services[dep].healthcheck);
    assert.equal(services[dep].ports, undefined);
  }
  assert.ok(!validateEval(repo, CHANGE).gaps.some((gap) => gap.code.startsWith('runtime_')));
});

test('refresh previews, protects local edits, updates generated wiring and makes the prior proof and binding stale', (t) => {
  const { repo, put, file, prepare, verify, status, results } = setup(t);
  assert.equal(verify().status, 'verified');
  newEval(repo, CHANGE, { journey: true });
  planEval(repo, CHANGE);
  const dir = `${change}/evals/journey`;
  const compose = `${dir}/environment/docker-compose.yaml`;
  const seed = `${dir}/environment/standins/slack.json`;
  const rules = `${dir}/tests/checks.json`;
  const adapter = `${harness}/genesis_runtime.py`;
  const read = (f) => readFileSync(file(f), 'utf8');
  const original = [rules, compose, adapter].map(read);
  const digestBefore = changeRuntime(repo, CHANGE).digest;
  const next = { interface: http, start: ['node', 'server.js'], services: [{ id: 'slack' }] };
  put(launch, next);
  const refresh = (...args) => prepare('--runtime', launch, '--refresh', ...args);
  const preview = refresh('--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.json.saved, false);
  assert.deepEqual(preview.json.refresh.rebind, ['journey']);
  assert.ok(preview.json.refresh.changes.some(({ file, action }) => file === seed && action === 'create'));
  assert.deepEqual([rules, compose, adapter].map(read), original);
  for (const [index, target] of [[1, compose], [2, adapter]]) {
    put(target, 'hand edited');
    assert.deepEqual(refresh('--dry-run').json.refresh.conflicts, [target]);
    assert.equal(refresh().json.code, 'runtime_harness_changed');
    assert.equal(read(target), 'hand edited');
    assert.equal(changeRuntime(repo, CHANGE).digest, digestBefore);
    assert.ok(!existsSync(file(seed)));
    put(target, original[index]);
  }
  const result = refresh();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.digest, preview.json.digest);
  assert.equal(read(rules), original[0]);
  assert.equal(status(), 'stale');
  assert.ok(validateEval(repo, CHANGE).gaps.some(({ code }) => code === 'runtime_binding_changed'));
  results({ ...pass, 'service-slack': 'pass', $evidence: { 'service-slack': 'ready' } });
  assert.equal(verify().status, 'verified');
  rebindEval(repo, CHANGE, result.json.digest);
  put(seed, { collections: { channels: [] } });
  assert.deepEqual(refresh().json.refresh, { changes: [], rebind: [], conflicts: [] });
  put(launch, { ...next, services: [] });
  assert.equal(refresh().status, 0);
  assert.deepEqual(readJSON(file(seed)), { collections: { channels: [] } });
  assert.ok(!existsSync(file(`${harness}/standins/slack.json`)));
  assert.equal(read(rules), original[0]);
});

test('HTTP receipts need matching method, path, 2xx and JSON; case matching distinguishes booleans and exact arrays', () => {
  const script = `import hashlib, runpy, sys
v = runpy.run_path(sys.argv[1]); check, matches = v['check'], v['matches']
reply = dict(argv=['node'], cwd='/app', stdin='{}', exit_status=0, signal=None, stdout='{}', http_method='GET', http_path='/api', http_status=200)
expected = dict(start=['node'], cwd='/app', input=hashlib.sha256(b'{}').hexdigest(), http=dict(method='GET', path='/api'))
assert check(reply, expected) == (True, True)
for change in [dict(http_method='POST'), dict(http_status=302), dict(http_status=401), dict(http_path='/'), dict(stdout='bad')]:
    assert check({**reply, **change}, expected) == (True, False)
assert matches({'x':[{'a': True, 'b': 0}], 'y':1}, {'x':[{'a':True}]})
assert not matches(True, 1) and not matches(0, False) and not matches([1, 2], [2, 1])
assert not matches([1,2], [1]) and not matches({}, {'missing':None})`;
  const out = spawnSync('python3', ['-I', '-c', script, path.join(ROOT, 'src/harbor/verify_runtime.py')], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
});

test('a changed generator manifest cannot authorize overwriting a custom recorder; deferred runs still need bindings', (t) => {
  const { file, repo, put, prepare, run } = setup(t, { prepared: false });
  put(launch, { interface: http, requiredEnv: ['NO_PROVIDER'] });
  assert.equal(prepare('--runtime', launch, '--harness').status, 0);
  assert.equal(run('--defer', 'needs-standins').status, 0);
  newEval(repo, CHANGE, { journey: true });
  planEval(repo, CHANGE);
  const gap = (code) => validateEval(repo, CHANGE).gaps.some((gap) => gap.code === code);
  assert.ok(gap('runtime_env_unbound'));
  const manifest = `${harness}/genesis-generated.json`;
  const data = readJSON(file(manifest));
  const recorder = 'environment/record_http.py';
  put(`${harness}/${recorder}`, 'custom');
  data.hashes[recorder] = digest('custom');
  put(manifest, data);
  assert.equal(prepare('--refresh').json.code, 'runtime_harness_changed');
  assert.equal(readFileSync(file(`${harness}/${recorder}`), 'utf8'), 'custom');
  put(`${harness}/harness.json`, { agent: 'custom:Agent' });
  assert.ok(gap('runtime_harness_changed'));
});
