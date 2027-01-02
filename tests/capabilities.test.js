import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkStages, cloudPlan, readCloudCatalog } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { newEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { ROOT } from '../src/project.js';
import { CHANGE, readyProject } from './helpers/edd.js';

const hash = 'd'.repeat(64);
const library = { kind: 'kit', routes: ['POST /requests','GET /requests/{id}'], operations: ['request'],
  interfaces: ['http'], evidence: ['requests','state'], events: [], collections: ['requests'], routes_sha256: hash, compatible_client_routes_sha256: [] };
const cloud = (override = {}) => readCloudCatalog({ version: 1, services: { library: { ...library, kind: 'twin', ...override } } });
const scenarios = [{ case: 'borrow-s1' }, { case: 'notify-s1', evidence: ['human'] }];
const request = { service: 'library', route: 'POST /requests', evidence: 'requests' };
const first = { covers: ['borrow-s1'], record: 1, needs: [request] };
const second = { covers: ['notify-s1'], record: 2, needs: [{ service: 'library', route: 'GET /requests/{id}', collection: 'requests' }] };
function setup(t) {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'capabilities-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({ stdin_mode: 'lines' }));
  const journey = { services: ['library'], instruction: 'Request a book\nAsk for status', stages: [first, second] };
  const local = { services: { library }, issues: [] };
  return { kit, local, journey, inspect: (value, remote) => checkStages(kit, scenarios, { ...journey, ...value }, local, remote) };
}

test('live metadata excludes upstream data and rejects partial or private names', () => {
  const result = cloud({ headers: { authorization: 'secret' }, seed: { title: 'secret' } });
  assert.equal(result.status, 'available');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  for (const malformed of [{ routes: [] }, { routes: ['GET /__standin/state'] }, { events: null }, { interfaces: ['http','unknown'] },
    { routes: ['GET /a?key=secret'] }, { evidence: [true] }, { routes_sha256: 'X' }]) {
    assert.deepEqual(cloud(malformed), { status: 'invalid' });
  }
  assert.equal(readCloudCatalog({ version: 2, services: {} }).status, 'invalid');
});

test('a literal $value path preserves the cloud catalog and resolves in both stage checks', (t) => {
  const { inspect, local } = setup(t);
  const routes = [...library.routes, 'GET /messages/{id}/$value'];
  const remote = cloud({ routes });
  assert.equal(remote.status, 'available');
  assert.deepEqual(remote.services.library.routes, routes);
  local.services.library = { ...library, routes };
  const need = { service: 'library', route: 'GET /messages/42/$value' };
  const result = inspect({ stages: [first, { ...second, needs: [need] }] }, remote);
  assert.equal(result.local.status, 'checked');
  assert.equal(result.cloud.status, 'checked');
  for (const invalid of ['GET /messages/$value?key=secret', 'GET /messages/$value#part',
    'GET /__standin/$value', 'GET //example/$value', 'GET /messages/$value\n']) {
    assert.deepEqual(cloud({ routes: [...routes, invalid] }), { status: 'invalid' });
  }
});

test('two caller records can drive a journey, an outbound request cannot drive an external user event', (t) => {
  const { inspect } = setup(t);
  assert.equal(inspect({}, cloud()).cloud.status, 'checked');
  const event = { covers: ['notify-s1'], after: 1, event: { service: 'library', name: 'ready' }, needs: [] };
  const result = inspect({ instruction: 'Request a book', stages: [first, event] }, cloud());
  assert.equal(result.local.status, 'blocked');
  assert.equal(result.cloud.status, 'blocked');
  assert.deepEqual(result.gaps, [{ stage: 2, covers: ['notify-s1'], reason: 'unsupported inbound event',
    service: 'library', event: 'ready', after: 1 }]);
  const advertised = inspect({ instruction: 'Request a book', stages: [first, event] }, cloud({ events: ['ready'] }));
  assert.match(advertised.cloud.gaps[0].reason, /driver/);
});

test('no stage may disappear through human review, record numbers, invented evidence or invalid lookups', (t) => {
  const { inspect, kit, local, journey } = setup(t);
  for (const stages of [null, [], [first], [first,first], [second,first], [first, { ...second, record: 3 }],
    [first, { ...second, covers: ['absent'] }], [first, { ...second, needs: [{ service: 'library' }] }]]) {
    assert.equal(inspect({ stages }).status, 'blocked');
  }
  for (const need of [{ operation: 'missing' }, { route: 'GET /made-up' }, { interface: 'mcp' }, { collection: 'no' },
    { ...request, evidence: 'screen' }, { route: 'POST /requests?token=secret' }, { ...request, service: 'elsewhere' }]) {
    const result = inspect({ stages: [first, { ...second, needs: [{ service: 'library', ...need }] }] });
    assert.equal(result.status, 'blocked');
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  }
  for (const lookup of [{ record: 3, target: '/requests/1' }, { target: '/missing' }]) {
    assert.equal(inspect({ lookups: [{ ...lookup, method: 'GET', service: 'library' }] }).status, 'blocked');
  }
  assert.equal(checkStages(kit, [...scenarios, scenarios[0]], journey, local).status, 'blocked');
  assert.equal(checkStages(kit, [{ ...scenarios[0], evidence: ['elsewhere'] },scenarios[1]], journey, local).status,'blocked');
});

test('cloud compatibility, reviewed aliases, VM fallback, placeholders and local access are independent', (t) => {
  const { local, inspect, kit } = setup(t);
  const stale = { routes_sha256: 'a'.repeat(64) };
  const rejected = inspect({}, cloud(stale));
  assert.equal(rejected.status, 'checked');
  assert.equal(rejected.cloud.status, 'blocked');
  assert.equal(rejected.local.status, 'checked');
  const alias = { ...stale, compatible_client_routes_sha256: [hash] };
  assert.equal(inspect({}, cloud(alias)).cloud.status, 'checked');
  assert.equal(inspect({}, cloud({ ...alias, kind:'native' })).cloud.status,'blocked');
  assert.equal(inspect({}, { status:'unavailable' }).local.status,'checked');
  assert.equal(inspect({}, { status:'unavailable' }).cloud.status,'unavailable');
  const absent = { status: 'available', services: {} };
  assert.equal(inspect({}, absent).cloud.providers.library, 'vm');
  local.services.library = { ...library, hosted_only: true };
  assert.equal(inspect({}, absent).local.status,'blocked');
  assert.equal(inspect({}, absent).cloud.status,'blocked');
  const compiled = localCatalog(kit);
  const sandbox = { ...compiled.services.supabase, kind:'native' };
  assert.equal(cloudPlan(compiled, {status:'available',services:{supabase:sandbox}}, ['supabase'],kit).status,'checked');
  assert.equal(cloudPlan(compiled, absent, ['slack'],kit).status,'blocked');
  local.services.extra = { ...library, hosted_only: true };
  assert.equal(inspect({}, cloud()).cloud.status, 'blocked');
});

test('a blocked plan writes nothing, valid stages persist, and loss of an installed service blocks replanning and validation', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const options = { journey: true, caseFile: 'case.json' };
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  assert.match(brief.authoring.evidence_review, /extra effect or recipient/);
  assert.match(brief.authoring.evidence_review, /recommendation, user decision, attempted action and final effect/);
  const covers = brief.success_path.map((s) => s.id);
  const file = path.join(repo, 'case.json');
  const spec = { instruction: 'Look up the hours', world: 'A page for the library', expected: 'Return its hours', services: ['web'] };
  const folder = path.join(root,'evals/journey');
  const need = { service: 'web', route: 'GET /hours', evidence: 'requests' };
  const propose = (stages) => writeFileSync(file, JSON.stringify({ ...spec, stages }));
  for (const invalid of [undefined, [{ covers, record:1, needs:[{...need, route:'DELETE /hours'}] }]]) {
    propose(invalid);
    assert.throws(() => newEval(repo, CHANGE, options), { code: 'CAPABILITY_UNAVAILABLE' });
    assert.equal(existsSync(folder), false);
  }
  propose([{ covers, record: 1, needs:[need] }]);
  const cli = path.join(ROOT,'bin/genesis-edd.js');
  const invoke = (...args) => JSON.parse(execFileSync(process.execPath, [cli,'eval',...args,'--repo',repo]));
  assert.equal(invoke('new', CHANGE,'--journey','--case-file',file,'--preflight').preflight.local.status,'checked');
  assert.equal(invoke('catalog','--service','web').services.web.kind,'library');
  assert.equal(existsSync(folder), false);
  const result = newEval(repo, CHANGE, options);
  assert.deepEqual(result.created, ['journey']);
  const kit = path.join(repo,'.genesis/edd/harness');
  const setup = path.join(kit,'harness.json');
  writeFileSync(setup, JSON.stringify({ ...JSON.parse(readFileSync(setup)), standin_image: 'python@sha256:' + '1'.repeat(64) }));
  assert.deepEqual(planEval(repo,CHANGE).errors, []);
  const pathToChecks = path.join(folder, 'tests/checks.json');
  const saved = JSON.parse(readFileSync(pathToChecks));
  assert.deepEqual(saved.journey_case.stages[0].covers,covers);
  assert.equal(saved.capability_version, 1);
  rmSync(path.join(kit,'standins/web.json'));
  assert.ok(validateEval(repo, CHANGE).gaps.some((g) => g.code === 'capability_unavailable'));
  const standins = path.join(kit, 'standins');
  mkdirSync(standins,{recursive:true});
  writeFileSync(path.join(standins,'web.json'), JSON.stringify({ url_env: 'WEB_URL', collections: {}, routes:[{ method:'POST',path:'/new' }] }));
  assert.ok(planEval(repo, CHANGE).errors.some((e) => e.includes('unsupported HTTP route')));
  delete saved.journey_case.stages;
  writeFileSync(pathToChecks,JSON.stringify(saved));
  assert.ok(validateEval(repo, CHANGE).gaps.some((g) => g.code === 'capability_unavailable'));
  delete saved.capability_version;
  writeFileSync(pathToChecks,JSON.stringify(saved));
  assert.ok(validateEval(repo, CHANGE).warnings.some((line) => line.includes('unassessed')));
});

test('a configured interaction binds one posted card to a subsequent scoped write', (t) => {
  const { kit, local } = setup(t);
  const event = { service: 'slack', name: 'block_actions' };
  const capabilities = { ...library, routes: ['POST /chat.postMessage'] };
  local.services.slack = capabilities;
  const spec = { ...event, actor: 'U1', channel: 'C1', action_id: 'renew', contains: ['Dune'] };
  const trigger = { record: 2, covers: ['notify-s1'], event, needs: [],
    handoff: { record: 3, service: 'library', method: 'POST', path: '/requests',
      where: { 'body.to': 'reader' }, equals: { 'body.title': 'blocks.1.text.text' } } };
  const stages = [
    { record: 1, covers: ['borrow-s1'], needs: [{ service: 'slack', route: 'POST /chat.postMessage' }] },
    trigger, { record: 3, covers: ['renew-s1'], needs: [request] },
  ];
  const inspect = (v, steps = stages) => checkStages(kit, [...scenarios, { case: 'renew-s1' }], {
    instruction: [{}, v, {}].map((r) => JSON.stringify(r)).join('\n'), services: ['slack','library'], stages: steps,
  }, local);
  const input = { args: { $event: spec } };
  const file = path.join(kit, 'harness.json');
  writeFileSync(file, JSON.stringify({ stdin_mode: 'lines', event_drivers: [event] }));
  assert.equal(inspect(input).status, 'blocked');
  for (const module of ['slack_events.py','service_relay.py']) {
    writeFileSync(path.join(kit,module), readFileSync(path.join(ROOT,'skills/write-eval/assets',module)));
  }
  assert.deepEqual(inspect(input).gaps, []);
  for (const v of [{}, [input,input], { $event: { ...spec, actor: '' } }, { $event: { ...spec, value: 'preapproved' } }]) {
    assert.equal(inspect(v).status, 'blocked');
  }
  const gate = (changes) => [stages[0], { ...trigger, handoff: { ...trigger.handoff, required: true, ...changes } }, stages[2]];
  assert.deepEqual(inspect(input, gate({})).gaps, []);
  assert.deepEqual(inspect(input, gate({ required: false })).gaps, []);
  for (const update of [{ required: 'true' }, { where: { 'body.to': true } },
    { where: { 'body.to': '  ' } }, { where: { 'body.title': 'conflict' } }]) {
    assert.equal(inspect(input, gate(update)).status, 'blocked');
  }
  for (const update of [{ record: 1 }, { record: 4 }, { service: 'absent' },
    { path: '/unbound' }, { where: {} }, { equals: {} }, { equals: { 'body.x': 'token' } }]) {
    assert.equal(inspect(input, [stages[0], { ...trigger, handoff: { ...trigger.handoff, ...update } }, stages[2]]).status, 'blocked');
  }
  assert.equal(inspect(input, [stages[0], { record: 2, covers: ['notify-s1'], needs: [] }, stages[2]]).status, 'blocked');
  writeFileSync(path.join(kit,'slack_events.py'), '');
  assert.equal(inspect(input).status, 'blocked');
});

test('new shared journeys record a display-capable kit by default and preserve explicit opt-outs', (t) => {
  for (const opt of [undefined, false]) {
    const { repo, root } = readyProject(t, { check: false });
    const file = path.join(repo,'.genesis/edd/harness/harness.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), desktop: true }));
    const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
    assert.equal(brief.desktop_default, true);
    const covers = brief.success_path.map((s) => s.id);
    const spec = { desktop: opt, instruction: 'Find a title', world: 'Library', expected: 'Book',
      stages: [{ covers, record: 1, needs: [] }] };
    writeFileSync(path.join(repo,'case.json'), JSON.stringify(spec));
    newEval(repo, CHANGE, { journey: true, caseFile: 'case.json' });
    assert.equal(JSON.parse(readFileSync(path.join(root, 'evals/journey/tests/checks.json'))).journey_case.desktop, opt ?? true);
  }
});

test('sealed Slack, handoff, local transport and clock checks use synthetic receipts', () => {
  execFileSync('python3', ['-B', '-m', 'unittest', 'test_slack_events', 'test_interactions'], {
    cwd: path.join(ROOT,'tests'), env: { ...process.env, PYTHONPATH: path.join(ROOT,'skills/write-eval/assets') },
  });
});

test('a saved CLI design keeps an exact Cloud Slack projection through packaging and validation', async (t) => {
  const { designJourney } = await import('../src/eval.js');
  const { hostedCall } = await import('../src/instabox.js');
  const { repo, root } = readyProject(t, { check: false });
  const kit = path.join(repo, '.genesis/edd/harness');
  const agent = 'genesis_runtime:RuntimeAgent';
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({ agent, stdin_mode: 'lines', standin_image: 'python@sha256:' + '1'.repeat(64) }));
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  const ids = brief.success_path.map((s) => s.id);
  const from = { record: 1, channel: 'service', source: 'slack', action: 'POST /chat.postMessage' };
  const binding = { record: 2, path: ['approval_thread_ts'], field: 'ts', type: 'string', from };
  const input = { instruction: '{"action":"prepare"}\n{"action":"send","approval_thread_ts":"{{ts}}"}',
    world: 'A draft', expected: 'Check the new thread', services: ['slack'], desktop: false,
    stages: [{ record: 1, covers: ids.slice(0, 1), needs: [{ service: 'slack', route: from.action }] },
      { record: 2, covers: ids.slice(1), needs: [{ service: 'slack', route: 'GET /conversations.replies' }] }], input_bindings: [binding] };
  writeFileSync(path.join(repo, 'case.json'), JSON.stringify(input));
  const design = designJourney(repo, CHANGE, { caseFile: 'case.json', write: true });
  assert.equal(design.input_plan[0].status, 'service_receipt_required');
  const options = { caseFile: path.join(root, 'design.json'), journey: true };
  const { preflight } = newEval(repo, CHANGE, { ...options, preflight: true });
  assert.deepEqual(preflight.gaps, []);
  assert.equal(preflight.local.status, 'blocked');
  assert.deepEqual(newEval(repo, CHANGE, options).created, ['journey']);
  assert.deepEqual(planEval(repo, CHANGE).errors, []);
  const file = path.join(root, 'evals/journey/tests/checks.json');
  const saved = JSON.parse(readFileSync(file));
  assert.deepEqual(saved.journey_case.input_bindings, [binding]);
  const item = { id: 'journey', directory: root, journey_case: saved.journey_case, hosts: { slack: {} } };
  const call = hostedCall(item, root, root, { agent, timeout: 1 }, 1);
  assert.deepEqual(JSON.parse(call.command.at(-1)).input_bindings, [binding]);
  assert.deepEqual(validateEval(repo, CHANGE).gaps.filter((g) => g.code === 'capability_unavailable'), []);
  saved.journey_case.input_bindings[0].from.record = 2;
  writeFileSync(file, JSON.stringify(saved));
  assert.ok(validateEval(repo, CHANGE).gaps.some((g) => g.code === 'capability_unavailable'));
});
