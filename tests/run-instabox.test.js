import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { hostedCall, stageInstaBox } from '../src/instabox.js';
import { mockCatalog, runtimeStandins, standinImage } from '../src/mock-catalog.js';
import { runTools } from '../src/run.js';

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
