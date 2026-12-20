import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { lintPart, mergeParts } from '../src/eval.js';
import { generateFixture } from '../src/plan.js';
import { compareAttempts } from '../src/stability.js';
import { attemptsFor } from '../src/run.js';

const assets = fileURLToPath(new URL('../skills/write-eval/assets/', import.meta.url));
const python = (code, input, ...args) => execFileSync('python3', ['-B', '-c', `import sys, json
sys.path.insert(0, sys.argv[1])
${code}`, assets, ...args], { input: JSON.stringify(input), encoding: 'utf8' });
function verify(rule, examples) {
  const results = JSON.parse(python(`from checks import decide, near_misses
rule, examples = json.load(sys.stdin)
results = []
for evidence in examples:
    result, why = decide(rule, None, evidence)
    proofs = near_misses(rule, None, evidence) if result == 'pass' else []
    results.append([result, why, proofs])
print(json.dumps(results))`, [rule, examples.map(([, e]) => e)]));
  results.forEach(([got, why, proofs], i) => {
    assert.equal(got, examples[i][0], `example ${i}: ${why}`);
    assert.doesNotMatch(why, /could not judge/);
    if (got === 'pass') {
      assert.deepEqual(proofs.filter((p) => p.expect !== p.got), [], `example ${i}: ${JSON.stringify(proofs.filter((p) => p.expect !== p.got))}`);
      assert.ok(proofs.some((p) => p.expect === 'fail'));
    }
  });
}
const when = (sec) => `2031-04-05T08:00:${String(sec).padStart(2, '0')}Z`;
const event = (seq, sec, method, path, response, body = {}) => ({ seq, time: when(sec), method, path, status: 200, response, body, state_changes: {} });
const call = (start, data) => ({ started_at: when(start), finished_at: when(start + 8), stdin: JSON.stringify({ step: start / 10 + 1 }), stdout: JSON.stringify(data) });
const ref = ($ref) => ({ equals: { $ref } });
const changed = (source, update) => { const copy = structuredClone(source); update(copy); return copy; };
const effect = (service, record, method, path, extra = {}) => ({ type: 'effect', service, record, method, path, ...extra });
const reply = (record, where) => ({ type: 'reply', record, where });
const chain = (...steps) => ({ type: 'chain', steps });
const segment = (content) => ({ type: 'text', text: { content } });

test('raw returned text, the next link and the result all belong to the selected invocation', () => {
  const rule = chain(effect('feed', 1, 'GET', '/list', { as: 'first' }),
    effect('feed', 1, 'GET', '/more', { select: 'last', assert: {
      'query.cursor': { equals: { $ref: 'first.response', extract: ['cursor=', '"'] } }, response: { contains: 'solar' },
    } }), reply(1, { 'stdout.json.title': 'solar' }));
  const page = { ...event(2, 2, 'GET', '/more', '<p>solar</p>'), query: { cursor: 'v7' } };
  const data = { services: { feed: { ledger: [event(1, 1, 'GET', '/list', '<a href="/more?cursor=v7">'), page] } }, replies: [call(0, { title: 'solar' }), call(10, {})] };
  verify(rule, [['pass', data], ['fail', changed(data, (e) => { e.services.feed.ledger[0].time = when(11); e.services.feed.ledger[1].time = when(12); })],
    ['fail', changed(data, (e) => { e.services.feed.ledger[1].query.cursor = 'v8'; })],
    ['fail', changed(data, (e) => e.services.feed.ledger.push({ ...page, seq: 3, response: 'other' }))],
    ['unknown', changed(data, (e) => { delete e.services.feed.ledger[1].response; })]]);
});

test('a scoped prohibition includes rejected attempts, requires a real invocation, and supports stdin selectors', () => {
  const rule = { type: 'no_effect', service: 'post', record: { where: { 'stdin.json.step': 1 } }, status: 'any' };
  const data = { services: { post: { ledger: [{ ...event(1, 11, 'POST', '/send', {}), status: 422 }] } }, replies: [call(0, {}), call(10, {})] };
  verify(rule, [['pass', data], ['fail', changed(data, (e) => { e.services.post.ledger[0].time = when(3); })],
    ['unknown', changed(data, (e) => { delete e.services.post.ledger[0].time; })],
    ['unknown', changed(data, (e) => { e.replies = []; })], ['unknown', changed(data, (e) => { e.replies[1].started_at = when(7); })],
    ['unknown', changed(data, (e) => { e.replies[1].started_at = e.services.post.ledger[0].time = when(8); })]]);
});

const approval = { 'response.decisions': { some: { thread: ref('draft.response.thread'), version: ref('draft.body.version'),
  decision: 'yes', ts: { between: ['1900000000.000000001', '1900000000.000000003'], compare: 'decimal' } } } };
const flow = chain(
  effect('desk', 1, 'POST', '/drafts', { as: 'draft' }),
  { type: 'state', service: 'desk', collection: 'drafts', key: { $ref: 'draft.response.id' }, record: 1, where: { phase: 'pending' } },
  reply(1, { 'stdout.json.id': ref('draft.response.id') }),
  effect('review', 2, 'GET', '/decisions', { select: 'last', assert: approval }),
  effect('post', 2, 'POST', '/send', { as: 'sent', assert: { 'body.subject': ref('draft.body.subject'), 'body.version': ref('draft.body.version') } }),
  effect('desk', 2, 'PATCH', '/drafts/{key}', { as: 'update', select: 'last', where: { 'path.key': ref('draft.response.id') } }),
  { type: 'state', service: 'desk', collection: 'drafts', key: { $ref: 'draft.response.id' }, after: 'update', where: { phase: 'sent', receipt: ref('sent.response.id') } },
  effect('desk', 2, 'GET', '/drafts/{key}', { select: 'last', assert: { 'path.key': ref('draft.response.id'), 'response.receipt': ref('sent.response.id') } }),
  ...[2, 3, 4].map((i) => reply(i, { 'stdout.json.receipt': ref('sent.response.id') })),
  { type: 'state', service: 'desk', collection: 'drafts', key: { $ref: 'draft.response.id' }, where: { receipt: ref('sent.response.id') } },
);
function example() {
  const id = randomUUID(), receipt = randomUUID(), thread = randomUUID();
  const version = 'v3', subject = 'Hello';
  const pending = { id, phase: 'pending', thread }, sent = { ...pending, phase: 'sent', receipt };
  const write = (seq, sec, row) => ({ ...event(seq, sec, seq === 1 ? 'POST' : 'PATCH', seq === 1 ? '/drafts' : `/drafts/${id}`, row, { subject, version }),
    state_changes: { drafts: { size: 1, rows: { 0: row } } } });
  const allowed = { thread, decision: 'yes', version, ts: '1900000000.000000002' };
  return { services: {
    desk: { initial: { drafts: [] }, state: { drafts: [sent] }, ledger: [write(1, 2, pending), write(2, 13, { ...pending, receipt }), write(3, 14, sent), event(4, 15, 'GET', `/drafts/${id}`, { ...sent })] },
    review: { ledger: [event(1, 3, 'GET', '/decisions', { decisions: [allowed] }), event(2, 11, 'GET', '/decisions', { decisions: [{ ...allowed, decision: 'no' }, { ...allowed }] })] },
    post: { ledger: [event(1, 12, 'POST', '/send', { id: receipt }, { subject, version })] },
  }, replies: [call(0, { id }), call(10, { receipt }), call(20, { receipt }), call(30, { receipt })] };
}

test('each random receipt connects one approval, exact version, merged row, readback and every later reply', () => {
  const data = example();
  const wrong = (change) => ['fail', changed(data, ({ services: { desk, post, review }, replies }) => change(desk.ledger, post.ledger[0], review.ledger, replies, desk))];
  verify(flow, [['pass', data], ['pass', example()],
    wrong(([create]) => { create.body.subject += '!'; }), wrong((d, send) => { send.body.version = 'v2'; }),
    wrong((d, send) => { send.response.id = randomUUID(); }), wrong((d, send) => { send.time = when(4); }),
    wrong((d, send, review) => { review[1].response.decisions[1].version = 'v2'; }),
    wrong((d, send, review) => { review[1].response.decisions[1].ts = '1900000000.000000004'; }),
    wrong((d, send, review) => { review[1].time = when(13); }),
    wrong(([create]) => { create.time = when(11); }), wrong(([create]) => { create.state_changes.drafts.rows[0].phase = 'sent'; }),
    wrong((d) => { d[3].response.receipt = 'other'; }), wrong((d) => { d[3].path = '/drafts/other'; }),
    wrong((d) => {
      d[3].time = when(35);
      d.splice(1, 0, { ...d[3], time: when(11), response: d[0].response });
      d.forEach((row, i) => { row.seq = i + 1; });
    }),
    wrong((d, s, r, replies) => { replies[3].stdout = '{"receipt":"fake"}'; }),
    wrong((d, s, r, replies, desk) => { desk.state = { drafts: [{ ...desk.state.drafts[0], receipt: 'other' }] }; }),
    wrong((d, s) => { s.status = 400; }),
    ['fail', changed(data, (e) => e.services.post.ledger.push({ ...e.services.post.ledger[0], seq: 2 }))],
    ['unknown', changed(data, (e) => { delete e.services.post.ledger[0].response.id; })],
    ['unknown', changed(data, (e) => { delete e.services.desk.ledger[0].state_changes; })],
    ['unknown', changed(data, (e) => { delete e.services.desk.ledger[3].time; })],
  ]);
});

test('incomplete identities, journals and contradictory clocks cannot prove a chain', () => {
  const data = example();
  const incomplete = (fn) => ['unknown', changed(data, ({ services, replies }) => fn(services.desk.ledger, services, replies))];
  verify(flow, [
    incomplete((d) => { delete d[0].seq; }), incomplete((d) => { d[2].time = when(12); }),
    incomplete((d) => { delete d[0].state_changes.drafts.rows[0]; }),
    incomplete((d) => { delete d[0].state_changes.drafts.rows[0].id; }),
    incomplete((d) => { delete d[2].state_changes.drafts.rows[0].receipt; }),
    incomplete((d) => { delete d[3].response.receipt; }),
    incomplete((d, services) => { services.desk.state.drafts.push({ ...services.desk.state.drafts[0] }); }),
    incomplete((d, services, replies) => { replies[3].stdout = '{"receipt":null}'; }),
  ]);
  const selected = changed(flow, (r) => { r.steps[4].where = { 'response.id': { present: true } }; });
  verify(selected, [incomplete((d, services) => { delete services.post.ledger[0].response; })]);
});

test('a decision needs one qualifying row and ignores an unrelated, incomplete row', () => {
  const data = example();
  const rows = (fn) => changed(data, (e) => fn(e.services.review.ledger[1].response.decisions));
  verify(flow, [['pass', rows((list) => list.unshift({ decision: 'yes', ts: 'bad' }))],
    ['fail', rows((list) => { list[1].thread = 'other'; })],
    ['unknown', rows((list) => { delete list[1].ts; })]]);
});

test('the private journal records deletion, shifting rows and changes of JSON type', () => {
  const result = JSON.parse(python(`import tempfile, standin, checks
with tempfile.TemporaryDirectory() as root:
    config = {'collections': {'items': [{'id':'a'}, {'id':'b', 'flag':1}]}, 'routes': [
        {'method': verb, 'path': '/{id}', 'action': act, 'collection':'items'}
        for verb, act in [('DELETE', 'delete'), ('PATCH', 'update')]]}
    service = standin.Service(config, root+'/services/store.jsonl', root+'/services/store.state.json')
    service.handle('DELETE', '/a', {}, b'')
    service.handle('PATCH', '/b', {}, b'{"flag":true}')
    service.handle('GET', '/missing', {}, b'')
    evidence = checks.load(root)
    public = service.handle('GET', '/__standin/ledger', {}, b'')[1]
    snapshots = [checks.state_at({'service':'store','_position': i}, evidence)[0]['items'] for i in range(3)]
    print(json.dumps([snapshots, any('state_changes' in r for r in public)]))`, {}));
  assert.deepEqual(result, [[[{ id: 'b', flag: 1 }], [{ id: 'b', flag: true }], [{ id: 'b', flag: true }]], false]);
});

test('time is compared as an instant, including offset and sub-microsecond precision', () => {
  const a = event(1, 1, 'GET', '/', {}), b = event(1, 2, 'POST', '/', {});
  a.time = '2031-04-05T09:00:01.123456001+01:00';
  const at = (stamp) => ({ services: { a: { ledger: [a] }, b: { ledger: [{ ...b, time: stamp }] } }, replies: [call(0, {})] });
  const order = { type: 'order', first: { service: 'a', record: 1 }, then: { service: 'b', record: 1 } };
  verify(order, [['pass', at('2031-04-05T08:00:01.123456002Z')], ['fail', at(when(1))], ['unknown', at(a.time)], ['unknown', at(null)], ['unknown', at('bad')]]);
  const rule = reply(1, { 'stdout.json.at': { equals: a.time, compare: 'instant' } });
  const output = (stamp) => ({ services: {}, replies: [call(0, { at: stamp })] });
  verify(rule, [['pass', output('2031-04-05T08:00:01.1234560010Z')], ['fail', output('2031-04-05T08:00:02.123456001Z')],
    ['unknown', output('2031-04-05T08:00:01.123456001')], ['unknown', output('2031-04-05T08:00:01+00:99')]]);
});

test('rich text preserves exact order, content and segment types', () => {
  const rule = reply(1, { 'stdout.json.label': { equals: 'sent', compare: 'rich_text' } });
  const output = (...label) => ({ services: {}, replies: [call(0, { label })] });
  verify(rule, [['pass', output(segment('sent'))], ['pass', output(segment('se'), segment('nt'))], ['fail', output(segment('nt'), segment('se'))],
    ['fail', output(segment('sent!'))], ['fail', output({ ...segment('sent'), type: 'mention' })], ['fail', output({ ...segment('sent'), plain_text: 'other' })]]);
});

test('stability needs distinct comparable observations and never infers a repeat from one key', () => {
  const rule = { type: 'stable', service: 'post', by: ['body.version', 'body.to'], field: 'headers.idempotency-key' };
  const observation = (seq, key, version = 'v2') => ({ ...event(seq, seq, 'POST', '/', {}, { to: 'x', version }), status: 503, headers: { 'idempotency-key': key } });
  const observed = (...ledger) => ({ services: { post: { ledger } }, replies: [call(0, {})] });
  const first = observation(1, 'key');
  verify(rule, [['unknown', observed(first)], ['unknown', observed(first, first)], ['pass', observed(first, observation(2, 'key'))],
    ['fail', observed(first, observation(2, 'another'))], ['unknown', observed(first, observation(2, 'key', 'v3'))], ['unknown', observed(first, observation(2))],
    ['unknown', observed(first, observation(2, ' '))], ['unknown', observed(first, observation(3, 'key'))]]);
  verify({ type: 'all', rules: [rule, { type: 'effect', service: 'post', status: 'any', count: 2 }] }, [['pass', observed(first, observation(2, 'key'))]]);
});

function project(t) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-chain-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const kit = path.join(repo, '.genesis/edd/harness');
  const journey = path.join(repo, '.genesis/edd/approval/evals/journey');
  for (const directory of [path.join(kit, 'standins'), path.join(kit, 'environment'), path.join(journey, 'tests'), path.join(journey, 'parts')]) mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(kit, 'environment/record.py'), readFileSync(path.join(assets, 'record.py')));
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({ stdin_mode: 'lines' }));
  for (const name of ['desk', 'post', 'review']) writeFileSync(path.join(kit, `standins/${name}.json`), JSON.stringify({
    collections: { drafts: [] }, routes: [
      { method: 'POST', path: '/drafts', action: 'create', collection: 'drafts', id_prefix: 'generated-' },
      { method: 'PATCH', path: '/drafts/{id}', action: 'update', collection: 'drafts', merge: ['properties'] },
      { method: 'GET', path: '/drafts/{id}', action: 'get', collection: 'drafts' },
    ],
  }));
  const write = (rule) => writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify({
    schema_version: '1.2', behavior_evidence: true, journey_case: { instruction: 'create\nupdate', world: 'empty', expected: 'updated' },
    checks: [{ id: 'result', role: 'gating', ...(rule && { rule }) }], fixtures: [],
  }));
  write();
  return { repo, journey, kit, write };
}

test('authoring rejects forward references, ambiguous fields, invalid selectors and unbound comparison fields', (t) => {
  const { repo, journey } = project(t);
  const lint = (rule) => {
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ rules: { result: rule } }));
    return lintPart(repo, 'approval', '1').problems;
  };
  assert.deepEqual(lint(flow), []);
  for (const bad of [changed(flow, (r) => { r.steps[0].where = { 'body.id': ref('sent.response.id') }; }),
    changed(flow, (r) => { r.steps[0].record = 0; }), changed(flow, (r) => { r.steps[0].select = 'any'; }),
    changed(flow, (r) => { r.steps[4].as = 'draft'; }), changed(flow, (r) => { r.steps[6].after = 'sent'; }),
    changed(flow, (r) => { r.steps[8].where = { stdout: ref('sent.response.*.id') }; }),
    { type: 'effect', service: 'desk', where: { 'body.key': ref('sent.response.id') } },
    { type: 'stable', service: 'desk', field: 'headers.key', by: ['headers.key'] },
    { type: 'stable', service: 'desk', field: 'headers.Key', by: ['body.version'], where: { 'headers.key': 'fixed' } },
    { type: 'stable', service: 'desk', field: 'body.key', by: ['body'] },
  ]) assert.ok(lint(bad).length, JSON.stringify(bad));
});

test('fixture dry run carries a generated identifier across calls and reconstructs partial updates at each cutoff', (t) => {
  const { repo, journey, write } = project(t);
  const create = effect('desk', 1, 'POST', '/drafts', { as: 'create', where: { 'body.properties.label': 'item', 'body.properties.stage': 'new' } });
  const id = ref('create.response.id');
  const state = (record, stage) => ({ type: 'state', record, service: 'desk', collection: 'drafts', key: id.equals,
    where: { 'properties.stage': stage, 'properties.label': 'item' } });
  const rule = chain(create, state(1, 'new'), reply(1, { 'stdout.json.id': id }),
    effect('desk', 2, 'PATCH', '/drafts/{id}', { where: { 'path.id': id, 'body.properties.stage': 'done' } }),
    effect('desk', 2, 'GET', '/drafts/{id}', { where: { 'path.id': id }, assert: { 'response.id': id, 'response.properties.stage': 'done' } }),
    state(2, 'done'), reply(2, { 'stdout.json.id': id }));
  write(rule);
  const run = () => generateFixture(repo, 'approval', journey);
  const generated = run();
  assert.equal(generated.unverified, undefined);
  assert.deepEqual(generated.unsatisfied, []);
  const script = path.join(journey, 'tests/fixtures/journey.sh');
  execFileSync('sh', ['-n', script]);
  const text = readFileSync(script, 'utf8');
  assert.match(text, /capture\(r, answer, status\)/);
  assert.doesNotMatch(text, /generated-1/);
  if (process.env.EDD_FIXTURE_TEST_IMAGE) {
    // Run record.py only inside its own PID namespace, with a local loopback service.
    const result = execFileSync('docker', ['run', '--pull=never', '--rm', '--network=none',
      '-v', `${assets}:/opt:ro`, '-v', `${path.join(repo, '.genesis/edd')}:/case:ro`,
      '-e', 'DESK_URL=http://127.0.0.1:8080', process.env.EDD_FIXTURE_TEST_IMAGE, 'sh', '-ec', `
        mkdir -p /evidence/services
        python3 -B /opt/standin.py --config /case/harness/standins/desk.json \\
          --ledger /evidence/services/desk.jsonl --state /evidence/services/desk.state.json &
        python3 -c 'import socket, time
for i in range(100):
    try:
        socket.create_connection(("127.0.0.1",8080), timeout=1).close()
        break
    except OSError:
        time.sleep(.05)
else:
    raise SystemExit("stand-in did not start")'
        cd /case/approval/evals/journey/tests
        sh fixtures/journey.sh >/dev/null
        python3 /opt/checks.py --checks checks.json --evidence /evidence --rows /tmp/rows --out /tmp
        cat /tmp/nearmiss.json`], { encoding: 'utf8', timeout: 30000 });
    const proof = JSON.parse(result).checks.result;
    assert.equal(proof.real, 'pass');
    assert.ok(proof.mutations.length && proof.mutations.every((p) => p.got === p.expect));
  }
  write(changed(rule, (r) => { r.steps[1].where['properties.stage'] = 'done'; }));
  assert.match(run().unsatisfied[0].reason, /judges it fail/);
  write({ type: 'stable', service: 'desk', method: 'POST', path: '/drafts', by: ['body.version'], field: 'headers.key' });
  assert.match(run().unsatisfied[0].reason, /insufficient evidence/);
  assert.doesNotMatch(readFileSync(script, 'utf8'), /\/drafts/);
});

test('generated effect and order requests stay within the two fixed caller inputs', (t) => {
  const { repo, journey, write } = project(t);
  const first = { service: 'desk', method: 'POST', path: '/drafts', record: { where: { stdin: 'create' } } };
  const then = { ...first, record: 2 };
  write({ type: 'order', first, then });
  assert.deepEqual(generateFixture(repo, 'approval', journey).unsatisfied, []);
  write({ type: 'all', rules: [{ ...first, type: 'effect', count: 1 }, { ...then, type: 'no_effect', status: 'any' }] });
  assert.deepEqual(generateFixture(repo, 'approval', journey).unsatisfied, []);
  write({ ...then, type: 'effect', record: 3 });
  assert.match(generateFixture(repo, 'approval', journey).unsatisfied[0].reason, /fixed caller inputs/);
});

test('only a direct readback can complete missing fields of a partial update', (t) => {
  const { repo, journey, write } = project(t);
  const create = effect('desk', 1, 'POST', '/drafts', { as: 'doc', assert: { 'body.properties.stage': 'new' } });
  const where = { 'path.id': ref('doc.response.id') };
  const read = effect('desk', 2, 'GET', '/drafts/{id}', { where, assert: { 'response.properties.stage': 'done' } });
  const run = (fields = {}, ...between) => {
    write(chain(create, effect('desk', 2, 'PATCH', '/drafts/{id}', { where: { ...where, ...fields } }), ...between, read));
    return generateFixture(repo, 'approval', journey);
  };
  const completed = run();
  assert.equal(completed.unverified, undefined);
  assert.deepEqual(completed.unsatisfied, []);
  assert.ok(run({ 'body.properties.stage': 'pending' }).unsatisfied.length);
  assert.ok(run({}, reply(2, { stdout: 'intermediate' })).unsatisfied.length);
});

test('independent checks share scoped witnesses without collapsing an explicit count or order', (t) => {
  const { repo, journey, write } = project(t);
  const create = effect('desk', 1, 'POST', '/drafts');
  const post = { service: 'desk', method: 'POST', path: '/drafts', record: 1 };
  const publication = chain({ ...create, as: 'doc', where: { 'body.title': 'Index' } },
    reply(1, { 'stdout.json.id': ref('doc.response.id') }),
    effect('desk', 2, 'GET', '/drafts/{id}', { where: { 'path.id': ref('doc.response.id') } }));
  for (const rules of [[{ ...create, count: 1 }, publication, publication], [publication, { ...create, count: 1 }],
    [publication, { ...create, record: undefined, count: 1 }],
    [{ ...create, count: 2 }, { type: 'order', first: post, then: post }]]) {
    write({ type: 'all', rules });
    const result = generateFixture(repo, 'approval', journey);
    assert.equal(result.unverified, undefined);
    assert.deepEqual(result.unsatisfied, []);
  }
  verify({ type: 'order', first: post, then: post }, [['pass', { services: { desk: { ledger: [1, 2].map((i) => event(i, i, 'POST', '/drafts', {})) } },
    replies: [call(0, {})] }]]);
});

function sharedWorld(t) {
  const projectFiles = project(t);
  const { kit, journey } = projectFiles;
  for (const service of ['slack', 'resend']) {
    const config = `standins/${service}.json`;
    writeFileSync(path.join(kit, config), readFileSync(path.join(assets, config)));
  }
  const seed = { slack: { messages: [], channels: [{ id: 'C1' }], users: [{ id: 'U1', is_bot: false }] } };
  const event = { type: 'thread_reply', parentRecord: 1, afterRecord: 1, channel: 'C1', user: 'U1', text: 'approved', ts: '1800000000.000001' };
  const world = (body) => writeFileSync(path.join(journey, 'parts/world.json'), JSON.stringify(body));
  world({ seed, events: { slack: [event] } });
  return { ...projectFiles, seed, event, world };
}

test('only a shared world can schedule ordered Slack replies to a real parent, and re-sync removes old events', (t) => {
  const { repo, journey, seed, event, world } = sharedWorld(t);
  const lint = () => lintPart(repo, 'approval', 'world');
  assert.deepEqual(lint().problems, []);
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  const read = () => JSON.parse(readFileSync(path.join(journey, 'environment/standins/slack.json')));
  assert.deepEqual(read().events, [event]);
  for (const bad of [{ user: 'U0GENBOT01' }, { user: 'unknown' }, { channel: 'missing' }, { ts: '123' }, { afterRecord: 2 },
    { parentRecord: 0 }, { parentRecord: 2 }, { thread_ts: 'guessed' }, { type: 'request' }, { text: ' ' }]) {
    world({ seed, events: { slack: [{ ...event, ...bad }] } });
    assert.equal(lint().ok, false, JSON.stringify(bad));
  }
  world({ seed, events: { slack: [event, event] } });
  assert.equal(lint().ok, false);
  world({ seed: {} });
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  assert.equal(read().events, undefined);
});

test('a dynamic approval and email share their witnesses with count rules in either order, with one real response ID', (t) => {
  const { repo, journey, write, event } = sharedWorld(t);
  const post = effect('slack', 1, 'POST', '/chat.postMessage', { as: 'parent', assert: { 'body.channel': 'C1', 'response.ts': { present: true } } });
  const ts = ref('parent.response.ts');
  const get = effect('slack', 2, 'GET', '/conversations.replies');
  const mail = effect('resend', 2, 'POST', '/emails');
  const detail = chain(post, { ...get, assert: { 'query.channel': 'C1', 'query.ts': ts,
    'response.messages': { some: { user: 'U1', text: event.text, ts: event.ts, thread_ts: ts } } } },
  { ...mail, assert: { 'headers.idempotency-key': { present: true }, 'body.from': 'onboarding@resend.dev',
    'body.to': { equals: ['test@example.test'] }, 'body.subject': 'Test', 'body.text': 'ok' } });
  const capture = chain({ ...mail, as: 'sent', assert: { 'response.id': { present: true } } }, reply(2, { 'stdout.json.id': ref('sent.response.id') }));
  const count = (step) => ({ ...step, count: 1, status: 'any' });
  for (const rules of [[count(get), count(mail), capture, detail], [detail, capture, count(get), count(mail)]]) {
    write({ type: 'all', rules });
    assert.deepEqual(mergeParts(repo, journey).problems, []);
    const result = generateFixture(repo, 'approval', journey);
    assert.equal(result.unverified, undefined);
    assert.deepEqual(result.unsatisfied, []);
    const script = readFileSync(path.join(journey, 'tests/fixtures/journey.sh'), 'utf8');
    assert.doesNotMatch(script, /"id":"present"/);
    assert.equal(script.match(/"target":"\/emails"/g)?.length, 1);
    assert.equal(script.match(/"target":"\/conversations.replies/g)?.length, 1);
  }
});

test('failed or incomplete captures return a redacted diagnostic before dependent requests', (t) => {
  const { repo, journey, write } = sharedWorld(t);
  for (const [service, endpoint, status] of [['resend', '/emails', 422], ['slack', '/chat.postMessage', 200]]) {
    write(chain(effect(service, 1, 'POST', endpoint, { as: 'created', where: { 'body.text': 'PRIVATE' } }),
      reply(2, { 'stdout.json.id': ref('created.response.id') })));
    const result = generateFixture(repo, 'approval', journey);
    assert.match(result.unverified, new RegExp(`${service} POST HTTP ${status}: cannot capture response.id; dependent steps blocked`));
    assert.doesNotMatch(result.unverified, /PRIVATE|__edd_ref_|KeyError|Traceback/);
  }
});

test('stable detects unconditional count conflicts within and between checks without assuming retries', (t) => {
  const { repo, journey } = project(t);
  const stable = { type: 'stable', record: 2, service: 'desk', method: 'POST', path: '/drafts', field: 'headers.key', by: ['body.version'] };
  const once = effect('desk', 2, 'POST', '/drafts', { status: 'any', count: 1 });
  const lint = (rule) => {
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ rules: { result: rule } }));
    return lintPart(repo, 'approval', '1').problems.filter(({ text }) => text.includes('stable needs two'));
  };
  assert.equal(lint({ type: 'all', rules: [stable, once] }).length, 1);
  assert.ok(mergeParts(repo, journey).rule_problems.some(({ code }) => code === 'stable_count_conflict'));
  for (const other of [{ count: 2 }, { status: '2xx' }, { record: 1 }, { where: { 'body.version': 'a' } }]) {
    assert.deepEqual(lint({ type: 'all', rules: [stable, { ...once, ...other }] }), []);
  }
  assert.deepEqual(lint({ type: 'any', rules: [stable, once] }), []);
  const file = path.join(journey, 'tests/checks.json');
  const checks = JSON.parse(readFileSync(file));
  checks.checks.push({ id: 'global', role: 'gating', rule: { ...once, record: undefined, count: { max: 1 } } });
  writeFileSync(file, JSON.stringify(checks));
  assert.match(lint(stable)[0].text, /global permits at most 1/);
});

test('only recorder intervals release human replies; ambiguous or missing parents never receive an approval', (t) => {
  const { seed, event } = sharedWorld(t);
  const events = [event, { ...event, afterRecord: 3, ts: '1800000002.000001' }];
  python(`from standin import Service, merge, now
from checks import behavior_log, state_at
from pathlib import Path
from tempfile import TemporaryDirectory
seed = json.load(sys.stdin)
with open(Path(sys.argv[1]) / 'standins/slack.json') as f:
    config = merge([json.load(f), seed])
for count in [0, 1, 2]:
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        ledger = folder / 'slack.jsonl'
        service = Service(config, str(ledger), str(folder / 'slack.state.json'))
        def post(**data):
            return service.handle('POST','/chat.postMessage',config['headers'],json.dumps(dict(channel='C1',text='review',**data)).encode())
        def replies():
            return service.handle('GET','/conversations.replies?channel=C1&ts='+ts,config['headers'],b'')[1]['messages']
        start = now()
        assert post(user='U1')[0] == 400
        assert post(ts='forged')[0] == 400
        ts = 'none'
        for _ in range(count):
            ts = post()[1]['ts']
        assert not replies()
        calls = []
        for i in range(1, 4):
            end = now()
            calls.append(dict(started_at=start, finished_at=end))
            service.complete_record(i, start, end)
            receipts = json.loads((folder / 'slack.events.json').read_text())
            assert len(receipts) == len(service.events) == (2 if i == 3 else 1)
            start = now()
            messages = replies()
            assert len(messages) == ((2 if i == 3 else 1) if count == 1 else 0)
            assert all(m['user'] == 'U1' and m['thread_ts'] == ts for m in messages)
        assert len(replies()) == len(messages)
        rows = [json.loads(line) for line in ledger.read_text().splitlines()]
        assert len(rows) == count + 7
        assert not any('external_events' in row for row in service.ledger)
        calls.append(dict(started_at=start, finished_at=now()))
        evidence = {'services': {'slack': {'ledger': rows, 'events': service.events,
                    'initial': json.loads((folder / 'slack.initial.json').read_text())}}, 'replies': calls}
        receipts = behavior_log(evidence)['external_events']['slack']
        assert all('message' not in r and 'text' not in r for r in receipts)
        if count == 1:
            for i, length in enumerate([1, 2, 2, 3], 1):
                assert len(state_at(dict(service='slack', record=i), evidence)[0]['messages']) == length
        assert [r['afterRecord'] for r in receipts] == [1, 3]
        assert all(r['outcome'] == ['missing_parent', 'delivered', 'ambiguous_parent'][count] for r in receipts)
        if count == 1:
            assert all(r['parent_seq'] == 3 and r['thread_ts'] == ts for r in receipts)
            assert not service.handle('GET','/conversations.replies?channel=C2&ts='+ts,config['headers'],b'')[1]['messages']
            assert service.handle('POST','/chat.update',config['headers'],json.dumps(dict(ts=messages[0]['ts'],text='edit')).encode())[0] == 403`,
  { collections: seed.slack, events });
});

test('Docker records four calls, releasing the second human reply only for the last call', { skip: !process.env.EDD_FIXTURE_TEST_IMAGE }, (t) => {
  const { repo, journey, event, world, seed, write } = sharedWorld(t);
  const events = [event, { ...event, afterRecord: 3, ts: '1800000002.000001' }];
  world({ seed, events: { slack: events } });
  const parent = effect('slack', 1, 'POST', '/chat.postMessage', { as: 'post', where: { 'body.channel': 'C1', 'body.text': 'review' } });
  const ts = ref('post.response.ts');
  const read = (record) => effect('slack', record, 'GET', '/conversations.replies', { assert: { 'query.channel': 'C1', 'query.ts': ts,
    'response.messages': { some: { user: 'U1', ts: events[record === 4 ? 1 : 0].ts, thread_ts: ts } } } });
  write(chain(parent, read(2), read(3), read(4)));
  const file = path.join(journey, 'tests/checks.json');
  const data = JSON.parse(readFileSync(file));
  data.journey_case.instruction = 'create\nread\nagain\nlast';
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  const result = generateFixture(repo, 'approval', journey);
  assert.equal(result.unverified, undefined);
  assert.deepEqual(result.unsatisfied, []);
  const output = execFileSync('docker', ['run', '--pull=never', '--rm', '--network=none', '--tmpfs', '/run/edd-records:mode=0755',
    '-v', `${assets}:/opt:ro`, '-v', `${path.join(repo, '.genesis/edd')}:/case:ro`,
    '-e', 'SLACK_URL=http://127.0.0.1:8080', process.env.EDD_FIXTURE_TEST_IMAGE, 'sh', '-ec', `
      cd /case/approval/evals/journey
      mkdir -p /evidence/services
      python3 -B /opt/standin.py --config /case/harness/standins/slack.json --config environment/standins/slack.json \\
        --ledger /evidence/services/slack.jsonl --state /evidence/services/slack.state.json &
      python3 -c 'import time, urllib.request
for _ in range(100):
    try:
        urllib.request.urlopen("http://127.0.0.1:8080/__standin/state", timeout=1).close()
        break
    except OSError:
        time.sleep(.05)
else:
    raise SystemExit("service not ready")'
      test "$(stat -c %a /run/edd-records/slack.sock)" = 600
      sh tests/fixtures/journey.sh >/dev/null
      python3 -c 'import json
rows = [json.loads(line) for line in open("/evidence/services/slack.jsonl")]
assert len(rows) == 4
print([len(row["response"]["messages"]) for row in rows[1:]])'`], { encoding: 'utf8', timeout: 30000 });
  assert.deepEqual(JSON.parse(output), [1, 1, 2]);
});

test('Resend retains only the retry fingerprint and compares it across controlled observations', () => {
  python(`from standin import Service
from checks import decide
from pathlib import Path
with open(Path(sys.argv[1]) / 'standins/resend.json') as f:
    config = json.load(f)
service = Service(config)
body = json.dumps(dict(to=['test@example.test'], subject='Test', text='ok', **{'from':'onboarding@resend.dev'})).encode()
rule = {'type':'stable', 'service':'resend', 'method':'POST', 'path':'/emails', 'field':'headers.idempotency-key', 'by':['body.to','body.subject']}
for key, expected in [('raw-a','unknown'),('raw-a','pass'),('raw-b','fail')]:
    assert service.handle('POST','/emails',{**config['headers'], 'idempotency-key':key},body)[0] == 200
    assert decide(rule, None, {'services':{'resend':{'ledger':service.ledger}}, 'replies':[]})[0] == expected
    assert 'raw-' not in json.dumps(service.ledger) and 'Bearer' not in json.dumps(service.ledger)`, {});
});

test('explicit cross-attempt stability preserves a one-call gate and checks independent trial fingerprints', (t) => {
  const { repo, journey, write } = project(t);
  const stable = { type: 'stable', across: 'attempts', service: 'desk', method: 'POST', path: '/drafts',
    by: ['body.snapshot'], field: 'headers.idempotency-key', record: 1 };
  const once = effect('desk', 1, 'POST', '/drafts', { status: 'any', count: 1 });
  const submit = effect('desk', 1, 'POST', '/drafts', { where: { 'body.snapshot': 'item', 'headers.idempotency-key': { present: true } } });
  const rule = { type: 'all', rules: [stable, once, submit] };
  const check = { id: 'result', role: 'gating', rule };
  write(rule);
  const lint = (value) => {
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ rules: { result: value } }));
    return lintPart(repo, 'approval', '1');
  };
  assert.equal(lint({ ...rule, type: 'any' }).ok, false);
  assert.equal(lint({ ...stable, across: 'runs' }).ok, false);
  assert.equal(lint({ type: 'all', rules: [stable, { ...once, count: 0 }] }).ok, false);
  assert.equal(lint(rule).ok, true);
  const result = generateFixture(repo, 'approval', journey);
  assert.equal(result.unverified, undefined);
  assert.deepEqual(result.unsatisfied, []);
  assert.equal(readFileSync(path.join(journey, 'tests/fixtures/journey.sh'), 'utf8').match(/"target":"\/drafts"/g)?.length, 1);
  const sample = (key, snapshot = 'item', count = 1) => {
    const ledger = Array.from({ length: count }, (_, i) => ({ ...event(i + 1, i + 1, 'POST', '/drafts', {}, { snapshot }), headers: { 'idempotency-key': key } }));
    const report = python(`from checks import main, decide
from pathlib import Path
from tempfile import TemporaryDirectory
check, ledger, replies = json.load(sys.stdin)
assert decide(check['rule'], None, dict(services={'desk':{'ledger':ledger}}, replies=replies))[0] != 'pass'
with TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root/'services').mkdir()
    (root/'replies').mkdir()
    (root/'services/desk.jsonl').write_text('\\n'.join(map(json.dumps, ledger)))
    (root/'replies/0001.json').write_text(json.dumps(replies[0]))
    (root/'checks.json').write_text(json.dumps({'checks':[check]}))
    main(['--checks', tmp+'/checks.json', '--evidence',tmp, '--out',tmp, '--rows',tmp+'/rows'])
    print((root/'nearmiss.json').read_text())`, [check, ledger, [call(0, {})]]);
    assert.ok(!report.includes('raw-key'));
    return JSON.parse(report).checks.result;
  };
  const first = sample('raw-key-1');
  const compare = (...trials) => compareAttempts(check, trials).result;
  assert.equal(first.real, 'unknown');
  assert.equal(compare(first), 'unknown');
  assert.equal(compare(first, sample('raw-key-1')), 'pass');
  assert.equal(compare(first, sample('raw-key-2')), 'fail');
  assert.equal(compare(first, sample('raw-key-1', 'other')), 'unknown');
  assert.equal(compare(first, null), 'unknown');
  assert.equal(compare(first, sample('')), 'unknown');
  const duplicate = sample('raw-key-1', 'item', 2);
  assert.equal(duplicate.real, 'fail');
  assert.equal(duplicate.stability, undefined);
  const item = { stability_attempts: 2, sealed: { value: true } };
  assert.equal(attemptsFor(item, {}), 2);
  assert.equal(attemptsFor(item, {}, { partial: true }), 1);
  assert.equal(attemptsFor({ ...item, live: true }, {}), 1);
  assert.equal(attemptsFor({ ...item, sealed: { value: false } }, {}), 1);
  assert.equal(attemptsFor(item, { model: 'hosted' }), 1);
});

test('receipt binding rejects presence-only echoes and unrelated writes before upload', (t) => {
  const { repo, journey } = project(t);
  const lint = (rule) => {
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ rules: { result: rule } }));
    return lintPart(repo, 'approval', '1').problems.map(p => p.text).join(' ');
  };
  const first = { service: 'post', record: 1, method: 'POST', path: '/drafts', where: { 'response.id': { present: true } } };
  const then = { service: 'desk', method: 'PATCH', path: '/drafts/{id}', where: {
    'body.receipt': { present: true }, 'response.receipt': { present: true } } };
  const weak = { type: 'order', first, then, every_then: true };
  assert.match(lint({ type: 'all', rules: [weak, weak] }), /receipt_binding_required/);
  assert.match(lint(weak), /receipt_scope_required/);
  const asserted = { 'body.receipt': ref('sent.response.id'), 'response.receipt': ref('sent.response.id') };
  const rule = chain({ type: 'effect', ...first, as: 'sent' },
    { type: 'effect', ...then, record: 1, where: { 'path.id': 'target' }, assert: asserted },
    { type: 'effect', ...then, record: 2, where: { 'path.id': 'target' }, assert: asserted });
  assert.equal(lint(rule), '');
  const write = (seq, at, id, receipt) => event(seq, at, 'PATCH', '/drafts/' + id, { receipt }, { receipt });
  const data = { services: { post: { ledger: [event(1, 2, 'POST', '/drafts', { id: 'one' })] },
    desk: { ledger: [write(1, 1, 'other', 'other'), write(2, 3, 'target', 'one'), write(3, 12, 'target', 'one')] } },
  replies: [call(0, {}), call(10, {})] };
  verify(rule, [['pass', data], ['fail', changed(data, e => { e.services.desk.ledger[1] = write(2, 3, 'target', 'wrong'); })],
    ['fail', changed(data, e => { e.services.desk.ledger[2].response.receipt = 'wrong'; })],
    ['fail', changed(data, e => { e.services.desk.ledger[1].path = '/drafts/other'; })]]);
});

test('interleaved VM receipts keep global event IDs but compare retries on service-local sequences', () => {
  const rule = chain(effect('post', 1, 'POST', '/send', { as: 'original' }),
    effect('post', 2, 'POST', '/send', { assert: { 'response.id': ref('original.response.id') } }));
  const row = (seq, local, id) => ({ ...event(seq, seq < 3 ? seq : seq + 10, 'POST', '/send', { id }),
    dispatched_at: when(seq), provider_time: when(seq), global_seq: seq, global_count: 4, service_seq: local });
  const services = { desk: { ledger: [row(1, 1, 'a'), row(3, 2, 'b')], events: [] },
    post: { ledger: [row(2, 1, 'same'), row(4, 2, 'same')], events: [] } };
  const legacy = changed(services, e => Object.values(e).forEach(s => s.ledger.forEach(r => {
    delete r.global_count; delete r.global_seq; delete r.service_seq;
  })));
  const different = e => { e.post.ledger[1].response.id = 'another'; };
  const cases = [services, changed(services, different), legacy, changed(legacy, different),
    changed(services, e => e.desk.ledger.pop()), changed(services, e => { e.post.ledger[1].service_seq = 3; }),
    changed(services, e => { e.post.ledger[1].global_seq = 3; }), changed(legacy, e => e.desk.ledger.shift())];
  const result = JSON.parse(python(`from checks import decide, validate_ordinals
rule, cases, replies = json.load(sys.stdin)
out=[]
for services in cases:
    validate_ordinals(services)
    out.append(decide(rule, None, dict(services=services, replies=replies))[0])
print(json.dumps(out))`, [rule, cases, [call(0, {}), call(10, {})]]));
  assert.deepEqual(result, ['pass', 'fail', 'pass', 'fail', 'unknown', 'unknown', 'unknown', 'unknown']);
});
