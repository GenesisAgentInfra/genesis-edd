import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { cloudAccess, hostedCompatibility, hostedCall, stageInstaBox } from '../src/instabox.js';
import { mockCatalog, runtimeStandins, standinImage } from '../src/mock-catalog.js';
import { runTools } from '../src/run.js';

const assets = 'skills/write-eval/assets';
function shipped(name) {
  return JSON.parse(readFileSync(path.join(assets, 'standins', name + '.json'), 'utf8'));
}

function putConfig(kit, name, config) {
  const dir = path.join(kit, 'standins');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name + '.json');
  writeFileSync(file, JSON.stringify(config));
  return file;
}

test('offline hosted comparisons ignore project bindings, data, JSON key order and separate private services', (t) => {
  const kit = mkdtempSync(path.join(tmpdir(), 'edd-hosted-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const names = ['hosted', 'native'].flatMap((file) => JSON.parse(readFileSync(path.join(assets, file + '.json'))));
  for (const service of names) {
    const config = shipped(service);
    config.url_env = 'PROJECT_URL';
    config.collections = {};
    config.routes = config.routes.map((r) => Object.fromEntries(Object.entries(r).reverse()));
    putConfig(kit, service, config);
  }
  putConfig(kit, 'private-feed', { routes: [{ path: '/feed' }] });
  assert.deepEqual(hostedCompatibility(kit, [...names, 'private-feed', 'web']), []);
});

test('the first route difference identifies changes in precedence, behavior and added or missing paths without payloads', (t) => {
  const kit = mkdtempSync(path.join(tmpdir(), 'edd-hosted-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const added = shipped('linkedin');
  const index = added.routes.length;
  added.routes.push({ method: 'GET', path: '/private-feed?secret=hidden-value', body: { data: 'hidden-value' } });
  putConfig(kit, 'linkedin', added);
  const changed = shipped('stripe');
  changed.routes[0].headers = { custom: 'hidden-value' };
  putConfig(kit, 'stripe', changed);
  const reordered = shipped('slack');
  reordered.routes.reverse();
  putConfig(kit, 'slack', reordered);
  const removed = shipped('gmail');
  removed.routes.pop();
  putConfig(kit, 'gmail', removed);
  const gaps = hostedCompatibility(kit, ['linkedin', 'stripe', 'slack', 'gmail', 'linkedin']);
  assert.deepEqual(gaps.map((g) => g.service), ['linkedin', 'stripe', 'slack', 'gmail']);
  assert.equal(gaps[0].route_index, index);
  assert.equal(gaps[0].route, 'GET /private-feed');
  assert.equal(gaps[0].shipped_route, null);
  assert.equal(gaps[1].route, gaps[1].shipped_route);
  assert.notEqual(gaps[2].route, gaps[2].shipped_route);
  assert.equal(gaps[3].route, null);
  assert.doesNotMatch(JSON.stringify(gaps), /hidden-value|secret/);
});

test('offline hosted checks report missing or invalid definitions without exposing parser inputs', (t) => {
  const kit = mkdtempSync(path.join(tmpdir(), 'edd-hosted-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  writeFileSync(putConfig(kit, 'slack', {}), 'hidden-value');
  putConfig(kit, 'github', { routes: [null] });
  putConfig(kit, 'notion', { ...shipped('notion'), mcp: 'private' });
  const gaps = hostedCompatibility(kit, ['gmail', 'slack', 'github', 'notion']);
  assert.match(gaps[0].reason, /missing/);
  assert.match(gaps[1].reason, /JSON/);
  assert.match(gaps[2].reason, /routes array/);
  assert.match(gaps[3].reason, /MCP/);
  assert.doesNotMatch(JSON.stringify(gaps), /hidden-value/);
});

test('a hosted run requires a Genesis ticket and HTTPS, never a provider account or local Docker', (t) => {
  for (const key of ['GENESIS_EDD_RUNNER_URL','GENESIS_EDD_RUNNER_TOKEN','INSTABOX_API_KEY','DAYTONA_API_KEY']) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  process.env.GENESIS_EDD_RUNNER_URL = 'https://runner.invalid';
  assert.equal(runTools('instabox').gaps[0].code, 'runner_access_missing');
  process.env.GENESIS_EDD_RUNNER_URL = 'http://runner.invalid';
  process.env.GENESIS_EDD_RUNNER_TOKEN = 'test';
  assert.equal(runTools('instabox').gaps[0].code, 'runner_access_missing');
  process.env.GENESIS_EDD_RUNNER_URL = 'https://runner.invalid';
  const tools = runTools('instabox');
  assert.deepEqual(tools.gaps, []);
  assert.equal(tools.docker, null);
});

test('local Cloud access exposes only known status and timing, even if the client returns private or malformed data', (t) => {
  const spawn = childProcess.spawnSync;
  const reply = { status: 'authenticated', url: 'https://private.invalid', login: 'PRIVATE_ACCOUNT', ticket: 'PRIVATE_TICKET' };
  let result = { status: 0, stdout: JSON.stringify(reply) };
  const mock = t.mock.method(childProcess, 'spawnSync', (program, args, options) =>
    args.at(-1) === '--cloud-status' ? result : spawn(program, args, options));
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  assert.deepEqual(cloudAccess(), { status: 'authenticated' });
  result.stdout = JSON.stringify({ ...reply, expires_at: 1234567890 });
  const expired = cloudAccess();
  assert.equal(expired.status, 'expired');
  assert.equal(expired.remaining_seconds, 0);
  assert.doesNotMatch(JSON.stringify(expired), /PRIVATE|private\.invalid/);
  for (result of [
    { status: 0, stdout: 'PRIVATE_ERROR' },
    { status: 1, stdout: JSON.stringify(reply), stderr: 'PRIVATE_ERROR' },
    { status: 0, stdout: JSON.stringify({ ...reply, status: 'PRIVATE_STATUS' }) },
    { status: 0, stdout: JSON.stringify({ ...reply, url: 'https://PRIVATE@private.invalid' }) },
  ]) {
    const access = cloudAccess();
    assert.equal(access.status, 'unavailable');
    assert.match(access.message, /edd cloud status/);
    assert.doesNotMatch(JSON.stringify(access), /PRIVATE|private\.invalid/);
    assert.equal(runTools('instabox').gaps[0].code, 'runner_access_missing');
  }
});

test('generated stand-ins become loopback providers with separate evidence in one sealed main', (t) => {
  const task = mkdtempSync(path.join(tmpdir(),'edd-runner-'));
  t.after(() => rmSync(task,{recursive:true,force:true}));
  const env = path.join(task,'environment');
  mkdirSync(path.join(env,'standins'),{recursive:true});
  const file = path.join(env,'docker-compose.yaml');
  const doc = { services: { main: { build: {}, depends_on: { slack: {} } } }, configs: {},
    networks: { default: { internal: true } } };
  for (const name of ['slack','web']) {
    doc.services[name] = {command:['python3','/opt/standin.py']};
    doc.configs[name+'-config'] = {file:'./.edd-kit/standins/'+name+'.json'};
    doc.configs[name+'-seed'] = {file:'./standins/'+name+'.json'};
  }
  const seed = path.join(env,'standins/slack.json');
  writeFileSync(seed,'{"collections":{}}');
  writeFileSync(file,stringify(doc));
  const kit = path.join(env, '.edd-kit');
  assert.throws(() => stageInstaBox(task), /slack\.json is missing/);
  const custom = shipped('slack');
  custom.routes.unshift({ method: 'POST', path: '/alt/messages', body: 'hidden-value' });
  putConfig(kit, 'slack', custom);
  assert.throws(() => stageInstaBox(task), (error) => {
    assert.match(error.message, /Offline hosted check.*POST \/alt\/messages.*separately named.*run locally/);
    assert.doesNotMatch(error.message, /hidden-value/);
    return true;
  });
  assert.equal(readFileSync(file, 'utf8'), stringify(doc));
  putConfig(kit, 'slack', shipped('slack'));
  const hosts = stageInstaBox(task);
  assert.deepEqual(hosts, { slack: '127.0.0.2', web: '127.0.0.3' });
  const call = hostedCall({ id: 'journey', directory: task, hosts }, task, task, { timeout: 1 }, []);
  const args = JSON.parse(call.command.at(-1));
  assert.deepEqual(args.services, hosts);
  assert.deepEqual(args.hosted_required, ['slack']);
  const result = parse(readFileSync(file,'utf8'));
  assert.deepEqual(Object.keys(result.services),['main']);
  assert.equal(result.networks.default.internal,true);
  assert(result.services.main.volumes.every((v) => v.endsWith(':ro')));
  writeFileSync(file,stringify(doc));
  writeFileSync(seed,'{"routes":[]}');
  assert.throws(() => stageInstaBox(task), /collections only/);
  writeFileSync(seed,'{}');
  doc.services.web.command = ['custom'];
  writeFileSync(file,stringify(doc));
  assert.throws(() => stageInstaBox(task), /Unsupported custom/);
});

test('runner credentials, evidence sealing, cleanup and untrusted archive boundaries', () => {
  execFileSync('python3',['-B','services/runner/tests.py'],{stdio:'pipe'});
});

test('SDK loopback stays in the sealed task on Docker and InstaBox', async (t) => {
  const { composeText } = await import('../src/plan.js');
  const { sealedOf } = await import('../src/eval.js');
  const task = mkdtempSync(path.join(tmpdir(), 'edd-sdk-'));
  t.after(() => rmSync(task, { recursive: true, force: true }));
  const env = path.join(task, 'environment');
  mkdirSync(path.join(env, 'standins'), { recursive: true });
  const file = path.join(env, 'docker-compose.yaml');
  writeFileSync(path.join(task, 'task.toml'), '[environment]\nnetwork_mode = "public"\n[verifier]\nenvironment_mode = "shared"\n');
  const catalog = mockCatalog(['slack', 'linear']);
  const services = runtimeStandins([catalog.services.slack, catalog.services.linear]);
  for (const { name } of services) writeFileSync(path.join(env, 'standins', name + '.json'), '{}');
  for (const { name, config } of services) putConfig(path.join(env, '.edd-kit'), name, config);
  const text = composeText(services, standinImage, false).replaceAll('${GENESIS_EDD_HARNESS}', './.edd-kit');
  const doc = parse(text);
  assert.equal(doc.services.main.environment.LINEAR_API_URL, 'http://127.0.0.1:8080');
  assert.equal(doc.services.main.environment.SLACK_URL, 'http://slack:8080');
  assert.equal(doc.services.main.network_mode, 'service:linear');
  writeFileSync(file, text);
  assert.equal(sealedOf(task).value, true);
  assert.deepEqual(stageInstaBox(task), { slack: '127.0.0.2', linear: '127.0.0.1' });
  const remote = parse(readFileSync(file, 'utf8'));
  assert.equal(remote.services.main.network_mode, undefined);
  assert.deepEqual(remote.services.main.environment, doc.services.main.environment);
  assert.equal(remote.networks.default.internal, true);
  for (const bad of ['service:main', 'service:other', 'container:linear', 'host']) {
    writeFileSync(file, text.replace('service:linear', bad));
    assert.equal(sealedOf(task).value, false);
    assert.throws(() => stageInstaBox(task), /loopback provider/);
  }
  for (const change of [{ network_mode: 'host' }, { network_mode: 'service:main' }, { networks: ['outside'] }, { extends: 'other' }]) {
    const copy = structuredClone(doc);
    Object.assign(copy.services.linear, change);
    writeFileSync(file, stringify(copy));
    assert.equal(sealedOf(task).value, false);
  }
  assert.throws(() => composeText([...services, services[1]], 'python', false), /same loopback port/);
});

test('a new collection in a hosted seed is caught before provisioning a machine', (t) => {
  const kit = mkdtempSync(path.join(tmpdir(), 'edd-hosted-seed-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const env = path.join(kit, 'environment');
  putConfig(kit, 'slack', shipped('slack'));
  putConfig(env, 'slack', { collections: { messages: [{ id: 'm' }] } });
  assert.deepEqual(hostedCompatibility(kit, ['slack'], env), []);
  putConfig(env, 'slack', { collections: { extra: [{ secret: 'do-not-display' }] } });
  const issues = hostedCompatibility(kit, ['slack'], env);
  assert.match(issues[0].reason, /collection absent/);
  assert.doesNotMatch(JSON.stringify(issues), /do-not-display/);
});
