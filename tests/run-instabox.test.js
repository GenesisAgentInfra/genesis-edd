import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { stageInstaBox } from '../src/instabox.js';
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
  assert.deepEqual(stageInstaBox(task),{slack:'127.0.0.2',web:'127.0.0.3'});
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

