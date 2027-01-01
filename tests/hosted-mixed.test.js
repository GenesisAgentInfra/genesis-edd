import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { composeText } from '../src/compose.js';
import { stageDaytonaTask } from '../src/daytona.js';
import { hostedCall, hostedCompatibility, hostedInputDigest, stageInstaBox } from '../src/instabox.js';
import { reviewBindings, uploadPackage } from '../src/run-upload.js';
import { mockSource, standinImage } from '../src/mock-catalog.js';
import { hostedBaselineBindings, stageHostedEval } from '../src/hosted-eval.js';
import { localCatalog } from '../src/catalog.js';
import { versionedService } from '../src/catalog-resolver.js';
import { standinServer } from '../src/standin.js';

const read = (file) => readFileSync(file, 'utf8');
const json = (file, value) => writeFileSync(file, JSON.stringify(value));
const mixed = { cloudServices: ['stripe', 'slack'] };
const replies = { ...mixed, slackRecordReplies: true };
const mounts = ['./.edd-receipts:/evidence/services:ro', './.edd-bus:/opt/edd-bus:ro'];
const instruction = 'Open a discussion.\nCheck for an answer.\nFinish.';
const collections = { channels: [{ id: 'C1' }], users: [{ id: 'U1' }, { id: 'U2', is_bot: true }, { id: 'U3', deleted: true }], messages: [] };
const reply = { type: 'thread_reply', afterRecord: 1, parentRecord: 1, channel: 'C1', user: 'U1', text: 'synthetic reply', ts: '1800000000.000001' };
const later = { ...reply, afterRecord: 2, ts: '1800000001.000001' };

// Use the real generators, but only synthetic cases and distribution assets.
function portable(t, names = ['queue', 'slack', 'web', 'stripe'], { record = true, runtime } = {}) {
  const tree = mkdtempSync(path.join(tmpdir(), 'edd-mixed-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const harness = path.join(tree, '.genesis/edd/harness');
  const directory = path.join(tree, 'case');
  for (const dir of ['environment', 'standins']) mkdirSync(path.join(harness, dir), { recursive: true });
  mkdirSync(path.join(directory, 'environment/standins'), { recursive: true });
  mkdirSync(path.join(directory, 'tests'));
  writeFileSync(path.join(harness, 'environment/Dockerfile'), 'FROM scratch\n');
  writeFileSync(path.join(harness, 'environment/standin.py'), standinServer());
  if (record) writeFileSync(path.join(harness, 'environment/record.py'), read('skills/write-eval/assets/record.py'));
  if (runtime?.dependencies?.some((d) => d.provider === 'stub')) writeFileSync(path.join(harness, 'environment/model_stub.py'), read('src/harbor/model_stub.py'));
  if (runtime) writeFileSync(path.join(harness, 'environment/record_http.py'), read('src/harbor/record_http.py'));
  const standins = names.map((name) => {
    const config = mockSource(name) ? JSON.parse(read(mockSource(name))) :
      { url_env: 'QUEUE_URL', token_env: 'QUEUE_TOKEN', routes: [{ path: '/items' }] };
    json(path.join(harness, 'standins', name + '.json'), config);
    json(path.join(directory, 'environment/standins', name + '.json'), {});
    return { name, config, url: config.url_env, token: config.token_env };
  });
  const original = path.join(directory, 'environment/docker-compose.yaml');
  writeFileSync(original, composeText(standins, standinImage, record, false, runtime));
  writeFileSync(path.join(directory, 'instruction.md'), instruction + '\n');
  json(path.join(directory, 'tests/checks.json'), { journey_case: { instruction } });
  const task = stageDaytonaTask({ id: 'portable', directory }, { scratch: tree, tree, harness, files: [] });
  const env = path.join(task, 'environment');
  const file = path.join(env, 'docker-compose.yaml');
  return { task, file, original, directory, env, kit: path.join(env, '.edd-kit'), seed: path.join(env, 'standins/slack.json') };
}

test('mixed staging keeps only custom stand-ins with separate writable evidence and generated dependencies', (t) => {
  const { task, file, original } = portable(t, undefined, { runtime: { interface: { kind: 'http', port: 9000 } } });
  const source = read(original);
  const before = parse(read(file));
  const hosts = stageInstaBox(task, mixed);
  assert.deepEqual(hosts, { slack: '127.0.0.2', stripe: '127.0.0.3' });
  const doc = parse(read(file));
  assert.deepEqual(Object.keys(doc.services), ['main', 'queue', 'web']);
  const { main } = doc.services;
  assert.deepEqual(main.extra_hosts, hosts);
  assert.deepEqual(main.environment, before.services.main.environment);
  assert.deepEqual(main.configs, before.services.main.configs);
  assert.deepEqual(main.volumes, mounts);
  assert.deepEqual(main.depends_on, { queue: { condition: 'service_healthy' }, web: { condition: 'service_healthy' } });
  assert.deepEqual(doc.networks, { default: { internal: true } });
  assert.equal(doc.volumes, undefined);
  for (const name of ['queue', 'web']) {
    assert.deepEqual(doc.services[name], { ...before.services[name], volumes: [`./.edd-custom/${name}:/evidence/services`] });
  }
  for (const id of mixed.cloudServices) for (const suffix of ['config', 'seed']) delete before.configs[`${id}-${suffix}`];
  assert.deepEqual(doc.configs, before.configs);
  assert.equal(read(original), source);
});

test('explicit Cloud placement preserves the SDK loopback and cleans up when no custom service remains', (t) => {
  const { task, file } = portable(t, ['slack', 'linear']);
  assert.deepEqual(stageInstaBox(task, { cloudServices: ['linear', 'slack'] }), { slack: '127.0.0.2', linear: '127.0.0.1' });
  const doc = parse(read(file));
  assert.deepEqual(Object.keys(doc.services), ['main']);
  assert.equal(doc.services.main.depends_on, undefined);
  assert.equal(doc.services.main.network_mode, undefined);
  assert.equal(doc.configs.standin, undefined);
  assert.deepEqual(doc.services.main.volumes, mounts);
});

test('placement is exact, never implicit, and the legacy staging path still maps every service', (t) => {
  const { task, file, directory, original } = portable(t);
  const source = read(original);
  const before = read(file);
  assert.throws(() => stageInstaBox(directory, mixed), /portable/);
  for (const cloudServices of [undefined, null, 'slack', [], ['slack'], ['stripe'], ['slack', 'slack'], ['slack', 1],
    ['slack', 'queue'], ['slack', 'stripe', 'web'], ['stripe', 'slack', 'missing']]) {
    assert.throws(() => stageInstaBox(task, { cloudServices }), /cloudServices/);
  }
  assert.equal(read(original), source);
  assert.equal(read(file), before);
  assert.deepEqual(stageInstaBox(task), { queue: '127.0.0.2', slack: '127.0.0.3', web: '127.0.0.4', stripe: '127.0.0.5' });
  assert.deepEqual(Object.keys(parse(read(file)).services), ['main']);
});

test('mixed staging refuses nonstandard containers, config sources, networks or mounts without rewriting the task', (t) => {
  const { task, file, kit } = portable(t);
  const original = read(file);
  for (const edit of [
    (d) => { d.services.queue.command[0] = 'other'; },
    (d) => { d.services.queue.image = 'other'; },
    (d) => { d.services.queue.entrypoint = 'other'; },
    (d) => { d.services.queue.volumes.push('evidence:/other'); },
    (d) => { d.services.queue.volumes = []; },
    (d) => { d.configs.standin.file = './other.py'; },
    (d) => { d.configs['queue-seed'].file = './standins/slack.json'; },
    (d) => { d.networks.default.internal = false; },
    (d) => { d.services.queue.network_mode = 'host'; },
    (d) => { d.services.main.network_mode = 'service:queue'; },
    (d) => { delete d.services.main.depends_on.web; },
  ]) {
    const doc = parse(original);
    edit(doc);
    const text = stringify(doc);
    writeFileSync(file, text);
    assert.throws(() => stageInstaBox(task, mixed), /portable|loopback provider/);
    assert.equal(read(file), text);
  }
  writeFileSync(file, original);
  rmSync(path.join(kit, 'environment/standin.py'));
  assert.throws(() => stageInstaBox(task, mixed), /portable/);
  assert.equal(read(file), original);
});

test('record-based Slack replies need both opt-ins and keep the seed intact for the VM recorder', (t) => {
  const { task, file, kit, env, seed } = portable(t);
  json(seed, { collections, events: [reply, later] });
  const before = read(file);
  const data = read(seed);
  assert.match(hostedCompatibility(kit, ['slack'], env)[0].reason, /unsupported external events/);
  for (const options of [undefined, mixed, { ...mixed, slackRecordReplies: false }, { ...mixed, slackRecordReplies: 'true' }, { slackRecordReplies: true }]) {
    assert.throws(() => stageInstaBox(task, options), /external events|slackRecordReplies/);
  }
  assert.equal(read(file), before);
  assert.deepEqual(stageInstaBox(task, replies), { slack: '127.0.0.2', stripe: '127.0.0.3' });
  assert.equal(read(seed), data);
  assert.doesNotMatch(read(file), /intervals|edd-records|slack\.sock/);
  assert.deepEqual(parse(read(file)).services.main.volumes, mounts);
});

test('offline Eval diagnostics recognize scheduled Slack replies only with a generated recorder and valid journey', (t) => {
  const { original, directory, kit } = portable(t);
  const env = path.join(directory, 'environment');
  const seed = path.join(env, 'standins/slack.json');
  const evalCompose = parse(read(original));
  const diagnostics = () => hostedCompatibility(kit, ['slack'], env, { evalCompose });
  json(seed, { collections, events: [reply, later] });
  assert.deepEqual(diagnostics(), []);
  json(seed, { collections, events: [{ ...reply, afterRecord: 99 }] });
  assert.match(diagnostics()[0].reason, /invalid Slack record replies/);
  json(seed, { collections, events: [reply] });
  delete evalCompose.configs.record;
  assert.match(diagnostics()[0].reason, /unsupported external events/);
});

test('the record option cannot authorize other services, missing recorders or a trigger on a custom service', (t) => {
  const noRecorder = portable(t, ['slack', 'queue'], { record: false });
  assert.throws(() => stageInstaBox(noRecorder.task, { cloudServices: ['slack'], slackRecordReplies: true }), /recorder/);
  const { task, file, env } = portable(t, ['github', 'queue']);
  const options = { cloudServices: ['github'] };
  const seed = path.join(env, 'standins/github.json');
  const before = read(file);
  json(seed, { events: [reply] });
  assert.throws(() => stageInstaBox(task, { ...options, slackRecordReplies: true }), /slackRecordReplies/);
  assert.throws(() => stageInstaBox(task, options), /external events/);
  const when = { service: 'github', method: 'POST', path: '/issues' };
  json(seed, { events: [{ id: 'trigger', when, action: { ...when, service: 'queue' } }] });
  assert.throws(() => stageInstaBox(task, options), /external events/);
  assert.equal(read(file), before);
  json(seed, { events: [{ id: 'trigger', when, action: { ...when, path: '/comments' } }] });
  assert.deepEqual(stageInstaBox(task, options), { github: '127.0.0.2' });
});

test('Slack record replies cannot bypass event, journey, collection or shipped protocol validation', (t) => {
  const { task, file, kit, seed } = portable(t);
  const before = read(file);
  writeFileSync(seed, 'synthetic reply');
  assert.throws(() => stageInstaBox(task, replies), /^Error: Unreadable hosted seed for slack\.$/);
  const invalid = (events, patch = {}) => {
    json(seed, { collections, events, ...patch });
    assert.throws(() => stageInstaBox(task, replies), (error) => {
      assert.match(error.message, /Offline hosted check|Hosted seeds/);
      assert.doesNotMatch(error.message, /synthetic reply/);
      return true;
    });
    assert.equal(read(file), before);
  };
  for (const patch of [{ type: 'message' }, { thread_ts: reply.ts }, { afterRecord: 1.5 }, { afterRecord: 3 },
    { parentRecord: 0 }, { parentRecord: 2 }, { channel: 'missing' }, { user: 'U2' }, { user: 'U3' }, { text: ' ' }, { ts: '123' }]) {
    invalid([{ ...reply, ...patch }]);
  }
  for (const events of [null, [], [reply, null], [reply, reply], [later, { ...reply, ts: '1800000002.000001' }]]) invalid(events);
  invalid([reply], { collections: { ...collections, messages: [{ ts: reply.ts }] } });
  invalid([reply], { collections: { ...collections, unknown: [] } });
  invalid([reply], { routes: [] });
  json(path.join(task, 'tests/checks.json'), { journey_case: { instruction, external_events: [{}] } });
  invalid([reply]);
  json(path.join(task, 'tests/checks.json'), { journey_case: { instruction: 'Different input.' } });
  invalid([reply]);
  json(path.join(task, 'tests/checks.json'), { journey_case: { instruction } });
  json(path.join(kit, 'standins/slack.json'), { routes: [] });
  invalid([reply]);
});

test('formal hosted eval binds only official services and stops on stale catalog or baseline drift before staging', (t) => {
  const { task, kit, seed, file } = portable(t, ['slack', 'queue']);
  json(seed, { collections, events: [reply, later] });
  const before = read(file);
  const slack = versionedService({ ...localCatalog(kit).services.slack, kind: 'twin' });
  const live = { version: 1, status: 'available', services: { slack } };
  const options = { catalog: () => live, uploadAuthorized: true };
  assert.throws(() => stageHostedEval(task, { ...options, uploadAuthorized: false }), { code: 'upload_not_authorized' });
  for (const catalog of [{ ...live, status: 'cached' }, { ...live, design_only: true }, { ...live, services: {} }]) {
    assert.throws(() => stageHostedEval(task, { ...options, catalog: () => catalog }), /blocked/);
  }
  assert.throws(() => stageHostedEval(task, { ...options, baseline: {} }), { code: 'binding_mismatch' });
  const hosted = (cloud_bindings) => ({ is_baseline: true, environment_ref: { backend: 'instabox', cloud_bindings } });
  for (const bindings of [undefined, null, {}, { other: {} }, { portable: null }]) {
    const baseline = hostedBaselineBindings(hosted(bindings), 'portable');
    assert.throws(() => stageHostedEval(task, { ...options, baseline }), { code: 'binding_mismatch' });
  }
  assert.equal(hostedBaselineBindings(null, 'portable'), undefined);
  assert.equal(hostedBaselineBindings({ ...hosted(), is_baseline: false }, 'portable'), undefined);
  assert.equal(hostedBaselineBindings({ is_baseline: true, environment_ref: {} }, 'portable'), undefined);
  assert.equal(read(file), before);
  const result = stageHostedEval(task, options);
  assert.deepEqual(result.hosts, { slack: '127.0.0.2' });
  assert.deepEqual(result.custom, ['queue']);
  assert.equal(result.cloud.mode, 'eval');
  assert.deepEqual(Object.keys(result.cloud.service_bindings), ['slack']);
  assert.equal(result.cloud.service_bindings.slack.service_version, slack.service_version);
  const another = portable(t, ['slack', 'queue']);
  const baseline = result.cloud.service_bindings;
  assert.deepEqual(stageHostedEval(another.task, { ...options, baseline: hostedBaselineBindings(hosted({ portable: baseline }), 'portable') }).cloud, result.cloud);
  const third = portable(t, ['slack', 'queue']);
  live.services.slack = { ...slack, service_version: 'revised' };
  assert.throws(() => stageHostedEval(third.task, { ...options, baseline }), { code: 'binding_mismatch' });
});

test('a reviewed Twin inventory uses local bindings, cannot submit and matches the archive after live validation', t => {
  const first = portable(t, ['slack', 'queue']);
  const second = portable(t, ['slack', 'queue']);
  const slack = versionedService({ ...localCatalog(first.kit).services.slack, kind: 'twin' });
  const runtime = { services: [{ ...slack, id: 'slack' }] };
  const preview = stageHostedEval(first.task, { previewBindings: ids => reviewBindings(ids, runtime, () => assert.fail('read proofs')),
    catalog: () => assert.fail('queried Cloud during preview') });
  const item = { id: 'portable', directory: first.task, ...preview };
  const options = { harness: first.kit, cloud: preview.cloud, agent: 'synthetic:Agent', attempts: 1, desktop: true };
  assert.throws(() => hostedCall(item, 'target', 'logs', options, 1), { code: 'upload_not_authorized' });
  const plan = uploadPackage(item, options, 1, false);
  assert.deepEqual(plan.custom, ['queue']);
  assert.ok(plan.files.adapter.includes('kit/desktop_recorder.py'));
  assert.ok(plan.files.kit.includes('task/environment/.edd-kit/standins/slack.json'));
  const catalog = () => ({ version: 1, status: 'available', services: { slack } });
  const staged = stageHostedEval(second.task, { catalog, uploadAuthorized: true });
  assert.equal(hostedInputDigest({ ...item, directory: second.task, ...staged }, { ...options, cloud: staged.cloud, harness: second.kit }, 1), plan.input_sha256);
  const proof = { probe: { ok: true, cloud_attempts: [{ service_bindings: staged.cloud.service_bindings }] } };
  assert.deepEqual(reviewBindings(['slack'], undefined, () => proof), plan.service_bindings);
});

test('sealed synthetic runtime dependencies do not become Twin bindings, fixture ledgers or paid model access', (t) => {
  const runtime = { interface: { kind: 'cli' }, dependencies: [
    { kind: 'model', provider: 'stub', env: 'SYNTHETIC_CHAT' },
    { kind: 'infrastructure', provider: 'redis', env: 'CACHE' },
    { kind: 'infrastructure', provider: 'postgres', env: 'DATABASE' },
  ] };
  for (const services of [[], ['slack'], ['web', 'notion', 'resend', 'slack']]) {
    const { task, kit, file } = portable(t, services, { runtime });
    const twins = services.filter((name) => name !== 'web');
    const catalog = () => ({ version: 1, status: 'available', services: Object.fromEntries(twins.map((name) =>
      [name, versionedService({ ...localCatalog(kit).services[name], kind: 'twin' })])) });
    const result = stageHostedEval(task, { uploadAuthorized: true, catalog });
    assert.deepEqual(Object.keys(result.cloud.service_bindings), twins.sort());
    assert.deepEqual(result.custom, services.includes('web') ? ['web'] : []);
    const doc = parse(read(file));
    assert.equal(doc.networks.default.internal, true);
    assert.equal(doc.services.main.environment.SYNTHETIC_CHAT, 'http://edd-model:8080/v1');
    for (const name of ['edd-model', 'edd-postgres', 'edd-redis']) {
      assert.equal(doc.services.main.depends_on[name].condition, 'service_healthy');
      assert.equal(doc.services[name].volumes, undefined);
      assert.ok(!Object.hasOwn(result.hosts, name));
    }
  }
  const { task, kit, file } = portable(t, ['slack'], { runtime });
  const original = read(file);
  const doc = parse(original);
  doc.services['edd-model'].volumes = ['.:/evidence'];
  writeFileSync(file, stringify(doc));
  assert.throws(() => stageInstaBox(task, { cloudServices: ['slack'] }), /generated/);
  writeFileSync(file, original);
  writeFileSync(path.join(kit, 'environment/model_stub.py'), 'changed');
  assert.throws(() => stageInstaBox(task, { cloudServices: ['slack'] }), /synthetic model stub/);
});

test('a private stub alias survives mixed staging without replacing a Twin or opening a network', (t) => {
  const runtime = { interface: { kind: 'cli' }, dependencies: [
    { kind: 'model', provider: 'stub', env: 'WRITER_URL', alias: 'writer', basePath: '', tokenEnv: 'WRITER_TOKEN' },
  ] };
  const { file, task } = portable(t, ['slack', 'web'], { runtime });
  const document = parse(read(file));
  for (const aliases of [['slack'], ['web'], ['localhost'], ['other.name'], ['writer', 'more'], ['not-bound']]) {
    const doc = structuredClone(document);
    doc.services['edd-model'].networks.default.aliases = aliases;
    writeFileSync(file, stringify(doc));
    assert.throws(() => stageInstaBox(task, { cloudServices: ['slack'] }), /alias|generated/);
  }
  writeFileSync(file, stringify(document));
  assert.deepEqual(stageInstaBox(task, { cloudServices: ['slack'] }), { slack: '127.0.0.2' });
  const doc = parse(read(file));
  assert.deepEqual(doc.services['edd-model'].networks, { default: { aliases: ['writer'] } });
  assert.equal(doc.services.main.environment.WRITER_TOKEN, 'genesis-test-writer');
  assert.equal(doc.services.main.environment.WRITER_URL, 'http://writer:8080');
  assert.equal(doc.networks.default.internal, true);
  const cloud = process.env.GENESIS_EDD_SYNTHETIC_CLOUD_ROOT;
  if (cloud) {
    // Exercise the real VM's projection with generated bytes, not a live job.
    const script = `import json, runpy, sys
isolate = runpy.run_path(sys.argv[1])['isolate']
doc = json.load(sys.stdin)
assert isolate(doc, ['slack'], False) == ['web']
assert doc['services']['edd-model']['networks'] == {'default': {'aliases': ['writer']}}`;
    execFileSync('python3', ['-I', '-B', '-c', script, path.join(cloud, 'runner/vm/compose_services.py')], { input: JSON.stringify(doc) });
  }
});

test('a Slack post triggered by another provider checks the concrete channel roster before Cloud', t => {
  const { kit, env } = portable(t, ['notion', 'slack']);
  const roster = [{ id: 'C1', is_member: true }];
  const trigger = { service: 'notion', method: 'POST', path: '/v1/pages', body: { channel: 'C1' } };
  const action = { service: 'slack', method: 'POST', path: '/chat.postMessage', actor: 'U1', body: { channel: { $ref: 'body.channel' } } };
  json(path.join(env, 'standins/notion.json'), { events: [{ id: 'notice', when: trigger, action }] });
  const problems = () => {
    json(path.join(env, 'standins/slack.json'), { collections: { users: [{ id: 'U1' }], channels: roster } });
    return hostedCompatibility(kit, ['slack', 'notion'], env);
  };
  assert.equal(problems()[0].code, 'twin_seed_invalid');
  roster[0].members = ['U1', 'U0GENBOT01'];
  assert.deepEqual(problems(), []);
});
