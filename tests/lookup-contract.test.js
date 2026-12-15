import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/project.js';
import { generateFixture, sourceProblems } from '../src/plan.js';
import { lookupProblem } from '../src/lookups.js';
import { lintPart } from '../src/eval.js';

const read = (id, record = 1) => ({ type: 'read', service: 'catalog', collection: 'books', item: { id }, record });
const reply = (id) => ({ type: 'reply', record: 1, where: { 'stdout.json.book': id } });
const lookup = { service: 'catalog', method: 'GET', target: '/books?topic=science&topic=art', record: 1 };
const single = (id) => ({ type: 'all', rules: [read(id), reply(id)] });

function kit(t) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-lookup-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const harness = path.join(repo, '.genesis/edd/harness');
  const directory = path.join(repo, '.genesis/edd/change/evals/journey');
  for (const dir of ['environment', 'standins']) mkdirSync(path.join(harness, dir), { recursive: true });
  for (const dir of ['environment/standins','tests']) mkdirSync(path.join(directory, dir), { recursive: true });
  const json = (base, name, value) => writeFileSync(path.join(base, name), JSON.stringify(value));
  json(harness, 'harness.json', { stdin_mode: 'lines' });
  writeFileSync(path.join(harness, 'environment/record.py'), readFileSync(path.join(ROOT, 'skills/write-eval/assets/record.py')));
  json(harness, 'standins/catalog.json', { collections: { books: [] }, routes: [
    { method: 'GET', path: '/books', action: 'list', collection: 'books', match: { topic: 'query.topic' }, when: { 'query.topic': 'science' }, headers: { 'x-test': 'one' } },
    { method: 'GET', path: '/books', action: 'list', collection: 'books', match: { topic: 'query.topic' } },
    { method: 'GET', path: '/books/{id}', action: 'get', collection: 'books' },
    { method: 'PATCH', path: '/books/{id}', action: 'update', collection: 'books' },
    { method: 'POST', path: '/find', action: 'list', collection: 'books', match: { topic: 'body.topic' } },
    { method: 'POST', path: '/orders', status: 201, body: { ok: true } },
    { method: 'POST', path: '/acquisitions', action: 'create', collection: 'books' },
  ] });
  const seed = { file: 'environment/standins/catalog.json', config: { collections: { books: [
    { id: 'A', topic: 'art', editor: 'Lee' }, { id: 'B', topic: 'science', editor: 'Chen' },
  ] } } };
  json(directory, seed.file, seed.config);
  const checks = { schema_version: '1.2', journey_case: { instruction: 'Search\nConfirm', services: ['catalog'], lookups: [lookup] },
    checks: [{ id: 'c1', role: 'gating', rule: single('B') }], fixtures: [] };
  return { repo, directory, checks, seed, problems: (seeds) => sourceProblems(harness, directory, checks, seeds), generate() {
    json(directory, 'tests/checks.json', checks);
    const generated = generateFixture(repo, 'change', directory);
    return { ...generated, script: readFileSync(path.join(directory, generated.file), 'utf8') };
  } };
}

test('real filters, row identity and invocation determine whether a discovery is possible', (t) => {
  const { checks, problems, seed } = kit(t);
  const item = checks.checks[0];
  assert.deepEqual(problems(), []);
  assert.match(problems([{ file: seed.file, config: { collections: { books: [] } } }])[0], /did not return/);
  item.rule = single('A');
  assert.match(problems()[0], /c1: catalog.books.*did not return/);
  item.rule = single('B');
  checks.journey_case.lookups = [{ ...lookup, returns: [{ id: 'B', editor: 'Lee' }] }];
  assert.match(problems()[0], /required rows/);
  checks.journey_case.lookups = [{ ...lookup, record: 2 }];
  delete item.rule.rules[0].record;
  assert.match(problems()[0], /needs a public request/);
  checks.journey_case.lookups = [];
  assert.match(problems()[0], /needs a public request/);
  delete checks.journey_case.lookups;
  assert.deepEqual(problems(), []);
});

test('source lookups always probe the initial world, even when a read triggers a live event', (t) => {
  const { checks, problems, seed } = kit(t);
  seed.config.events = [{ id: 'buy', when: { service: 'catalog', method: 'GET', path: '/books' },
    action: { service: 'catalog', method: 'PATCH', path: '/books/B', body: { topic: 'sold' } } }];
  checks.journey_case.lookups = [lookup, { ...lookup, returns: [{ id: 'B', topic: 'science' }] }];
  assert.deepEqual(problems([seed]), []);
});

test('unreachable routes, unclassified POSTs and private endpoints cannot be discovery witnesses', (t) => {
  const { checks, problems } = kit(t);
  checks.journey_case.lookups = [{ ...lookup, target: '/unserved?test=do-not-print' }];
  assert.match(problems()[0], /HTTP 404/);
  assert.doesNotMatch(problems().join(' '), /do-not-print/);
  checks.journey_case.lookups = [{ ...lookup, method: 'POST', target: '/orders' }];
  assert.match(problems()[0], /not a read route/);
  checks.journey_case.lookups = [{ ...lookup, method: 'POST', target: '/find', body: { topic: 'science' } }];
  assert.deepEqual(problems(), []);
  for (const target of ['//example.org','https://example.org','/__standin/state','/books#fragment','/books\n']) {
    assert.ok(lookupProblem({ services: ['catalog'], lookups: [{ ...lookup, target }] }));
  }
  assert.ok(lookupProblem({ services: ['catalog'], lookups: [{ ...lookup, headers: {} }] }));
  assert.ok(lookupProblem({ services: ['catalog'], lookups: [{ ...lookup, returns: [{ results: [{ id: 'B' }] }] }] }));
});

test('a failed lookup probe never replaces the previous fixture with a script missing reads', (t) => {
  const { checks, generate, directory, repo } = kit(t);
  const first = generate();
  const fixture = path.join(directory, first.file);
  const config = path.join(directory, 'tests/checks.json');
  const before = readFileSync(config, 'utf8');
  const searchPath = process.env.PATH;
  try {
    process.env.PATH = directory;
    const failed = generateFixture(repo, 'change', directory);
    assert.match(failed.source_problems[0], /Cannot simulate the declared lookups.*ENOENT/);
    assert.deepEqual(failed.written, []);
    assert.equal(readFileSync(fixture, 'utf8'), first.script);
    assert.equal(readFileSync(config, 'utf8'), before);
  } finally {
    process.env.PATH = searchPath;
  }
  checks.journey_case.lookups = [{ ...lookup, target: '/books?topic=art' }];
  writeFileSync(config, JSON.stringify(checks));
  const mismatch = generateFixture(repo, 'change', directory);
  assert.match(mismatch.source_problems[0], /catalog.books.*did not return/);
  assert.equal(readFileSync(fixture, 'utf8'), first.script);
});

test('an oversized source record stays available during lookup validation', (t) => {
  const { directory, seed, generate } = kit(t);
  seed.config.collections.books[1].description = 'b'.repeat(160000);
  writeFileSync(path.join(directory, seed.file), JSON.stringify(seed.config));
  const generated = generate();
  assert.deepEqual(generated.unsatisfied, []);
  assert.match(generated.script, /books\?topic=science/);
  assert.doesNotMatch(generated.script, /b{100}/);
});

test('fixture tries a reachable alternative and reuses one real filtered lookup for repeated row checks', (t) => {
  const { checks, problems, generate } = kit(t);
  checks.checks[0].rule = { type: 'any', rules: [single('A'),single('B')] };
  checks.checks.push({ id: 'c2', role: 'gating', rule: single('B') });
  assert.deepEqual(problems(), []);
  const generated = generate();
  assert.deepEqual(generated.unsatisfied, []);
  assert.equal(generated.unverified, undefined);
  assert.equal(generated.script.split('/books?topic=science&topic=art').length, 2);
  assert.doesNotMatch(generated.script, /\/books\/[AB]/);
});

test('normalized labels still bind a single row and enforce relative order in observed replies', (t) => {
  const { checks, generate } = kit(t);
  const field = 'stdout.json.results';
  const selector = (equals, compare) => ({ equals, compare });
  const condition = { row: { library: selector('North','casefold'), member: selector('lee','handle') },
    before: { member: selector('kim','handle') } };
  checks.checks[0].rule = { type: 'reply', record: 1, where: { [field]: condition } };
  const generated = generate();
  assert.deepEqual(generated.unsatisfied, []);
  assert.equal(generated.unverified, undefined);
  const source = `
import json,sys
sys.path.insert(0,sys.argv[1])
from checks import holds
cond=json.load(sys.stdin)
a={"library":"NORTH","member":"@LEE"}
b={"library":"south","member":"u/kim"}
assert holds([a,b],cond)
assert not holds([b,a],cond)
assert not holds([{"library":"north"},{"member":"@lee"}],cond)
assert not holds([a],{"row":{"member":"lee"}})
`;
  execFileSync('python3', ['-I','-B','-c',source,path.join(ROOT,'skills/write-eval/assets')], { input: JSON.stringify(condition) });
});

test('effects count only in the selected invocation and missing timing evidence cannot prove absence', () => {
  const source = `
import sys
sys.path.insert(0, sys.argv[1])
from checks import decide, near_misses
def at(second):
    return f"2030-01-01T00:00:{second:02d}Z"
first = dict(stdin="Search", started_at=at(1), finished_at=at(3))
second = dict(stdin="Confirm", started_at=at(5), finished_at=at(7))
request = dict(method="POST", path="/orders", status=201)
write = dict(type="effect", service="catalog", method="POST", path="/orders", count=1)
absent = dict(type="no_effect", service="catalog", method="POST", path="/orders")
def check(rule, expected, rows, replies=(first, second)):
    evidence = dict(services={"catalog": {"ledger": rows}}, replies=replies)
    result, text = decide(rule, None, evidence)
    assert result == expected, (rule, result, text)
    if result == "pass":
        for m in near_misses(rule, None, evidence):
            assert m["expect"] == m["got"], m
early = dict(request, time=at(2))
late = dict(request, time=at(8))
for selector in (2, "last", {"where": {"stdin": "Confirm"}}):
    scoped = dict(write, record=selector)
    prohibited = dict(absent, record=selector)
    for outside in (early, late):
        check(scoped, "fail", [outside])
        check(prohibited, "pass", [outside])
    for inside in (at(5), "2030-01-01T01:00:06+01:00", at(7)):
        rows = [early, dict(request, time=inside), late]
        check(scoped, "pass", rows)
        check(prohibited, "fail", rows)
        check(scoped, "fail", rows + [rows[1]])
    check(prohibited, "pass", [])
    check(dict(scoped, count=0), "pass", [])
    for rule in (scoped, prohibited):
        check(rule, "unknown", [early], [])
        for bad in (None, "", "wrong", "2030-01-01T00:00:06"):
            check(rule, "unknown", [dict(request, time=bad)])
            check(rule, "unknown", [], [first, dict(second, started_at=bad)])
            check(rule, "unknown", [], [first, dict(second, finished_at=bad)])
        check(rule, "unknown", [request])
        check(rule, "unknown", [], [first, dict(second, finished_at=at(4))])
check(write, "pass", [request])
check(absent, "fail", [request])
`;
  execFileSync('python3', ['-I', '-B', '-c', source, path.join(ROOT, 'skills/write-eval/assets')]);
});

test('positive fixture issues a write inside the selected call without leaking it into another call', (t) => {
  const { checks, generate } = kit(t);
  const matcher = { service: 'catalog', method: 'POST', path: '/orders', where: { 'body.book': 'B' } };
  const place = { type: 'effect', ...matcher, count: 1, record: { where: { stdin: 'Confirm' } } };
  const wait = { type: 'no_effect', ...matcher, record: 1 };
  checks.happened = [matcher];
  checks.checks[0].rule = { type: 'all', rules: [wait, place] };
  const generated = generate();
  assert.deepEqual(generated.unsatisfied, []);
  assert.equal(generated.unverified, undefined);
  const parts = generated.script.split('python3 /opt/record.py');
  assert.equal(parts.length, 3);
  assert.doesNotMatch(parts[0] + parts[1], /\/orders/);
  assert.equal(parts[2].split('/orders').length, 2);
  for (const rule of [wait, place]) {
    checks.checks[0].rule = { ...rule, record: 3 };
    assert.match(generate().unsatisfied[0].reason, /record does not select/);
  }
  delete checks.happened;
  delete checks.journey_case;
  checks.checks[0].rule = { ...wait, record: { where: { stdin: 'Pause' } } };
  const empty = generate();
  assert.deepEqual(empty.unsatisfied, []);
  assert.equal(empty.unverified, undefined);
  assert.match(empty.script, /Pause/);
  assert.doesNotMatch(empty.script, /\/orders/);
});

test('order reuses scoped writes in either authoring order without pre-run or duplicate deliveries', (t) => {
  const { checks, generate } = kit(t);
  const write = (book, record) => ({ service: 'catalog', method: 'POST', path: '/orders', record, where: { 'body.book': book } });
  const a = write('A', 1);
  const b = write('B', 2);
  const order = { type: 'order', first: { ...a, record: { where: { stdin: 'Search' } } }, then: { ...b, record: 'last' } };
  const effect = (matcher) => ({ type: 'effect', ...matcher, count: 1 });
  const run = (rules) => {
    checks.checks = rules.map((rule, i) => ({ id: 'c' + i, role: 'gating', rule }));
    return generate();
  };
  const unscoped = { type: 'order', first: write('A'), then: write('B') };
  for (const rules of [[order, effect(b), effect(a)], [effect(b), effect(a), order],
    [order], [{ ...order, every_then: true }], [effect(a), order], [order, order], [unscoped, effect(a), effect(b)]]) {
    const result = run(rules);
    assert.deepEqual(result.unsatisfied, []);
    assert.equal(result.unverified, undefined);
    const [initial, search, confirm] = result.script.split('python3 /opt/record.py');
    assert.doesNotMatch(initial, /\/orders/);
    for (const [part, expected] of [[search, 'A'], [confirm, 'B']]) {
      assert.equal(part.split('/orders').length, 2);
      assert.ok(part.includes(JSON.stringify({ book: expected })));
    }
  }
  const same = { ...b, record: 1 };
  const inOne = run([effect(same), effect(a), { ...order, then: same }]);
  assert.deepEqual(inOne.unsatisfied, []);
  assert.equal(inOne.script.split('/orders').length, 3);
  const reversed = run([{ ...order, first: b, then: a }, effect(a), effect(b)]);
  assert.deepEqual(reversed.unsatisfied.map((r) => r.check), ['c0']);
  assert.equal(reversed.script.split('/orders').length, 3);
  const invalid = run([{ ...order, then: { ...b, record: { where: { stdin: 'Missing' } } } }]);
  assert.match(invalid.unsatisfied[0].reason, /order.then.record does not select/);
  const rollback = run([{ type: 'any', rules: [
    { type: 'all', rules: [order, { type: 'reply', record: 9, where: { exit_status: 0 } }] }, effect(b),
  ] }]);
  assert.deepEqual(rollback.unsatisfied, []);
  assert.equal(rollback.script.split('/orders').length, 2);
});

test('order rejects misplaced or untimed requests, including cross-service timestamps with offsets', () => {
  const source = `
import sys
sys.path.insert(0, sys.argv[1])
from checks import decide, near_misses
def t(s):
    return f"2030-01-01T00:00:{s:02d}Z"
calls = [dict(stdin="Search", started_at=t(1), finished_at=t(3)), dict(stdin="Confirm", started_at=t(4), finished_at=t(7))]
first = dict(service="books", path="/reserve", record={"where":{"stdin":"Search"}})
then = dict(service="pay", path="/charge", record="last")
order = dict(type="order", first=first, then=then)
def row(path, time):
    return dict(path=path, status=200, time=time)
def check(rule, expected, a, b):
    ev = dict(services={"books":dict(ledger=a), "pay":dict(ledger=b)}, replies=calls)
    result = decide(rule, None, ev)
    assert result[0] == expected, result
    if expected == "pass":
        assert all(m["expect"] == m["got"] for m in near_misses(rule, None, ev))
a = row("/reserve", "2030-01-01T01:00:02+01:00")
b = row("/charge", t(6))
check(order,"pass",[a],[b])
check(order,"fail",[dict(a, time=t(5))],[b])
check(order,"fail",[a],[dict(b, time=t(3))])
check(order,"unknown",[dict(a, time="")],[b])
check(order,"unknown",[a],[dict(b, time=None)])
check(dict(order, first=dict(first, record=9)),"unknown",[a],[b])
same = dict(order, then=dict(then, service="books"))
check(same, "pass", [a,b], [])
check(same, "fail", [b,a], [])
check(dict(order, then=first), "fail", [a], [])
check(dict(order, then=first), "pass", [a,a], [])
`;
  execFileSync('python3', ['-I', '-B', '-c', source, path.join(ROOT, 'skills/write-eval/assets')]);
});

test('a text condition and a wildcard in the same container produce a real array in either order', (t) => {
  for (const flip of [false,true]) {
    const { checks, generate } = kit(t);
    const pairs = [['body.results',{ mentions:'Library' }],['body.results.*.detail',{ mentions:'Dune' }]];
    checks.checks[0].rule = { type:'effect', service:'catalog', path:'/orders', method:'POST', record:2,
      where:Object.fromEntries(flip ? pairs.reverse() : pairs) };
    assert.deepEqual(generate().unsatisfied, []);
  }
});

test('repeated invocation and whole-run counts reuse a receipt and keep explicit multiplicity', (t) => {
  for (const count of [1, 2]) {
    const { checks, generate } = kit(t);
    const write = { type:'effect', service:'catalog', path:'/orders', method:'POST', count };
    checks.checks[0].rule = { type: 'all', rules: [write, { ...write, record: 2 }, { ...write, record: 2, count: { min: 1 } }] };
    const built = generate();
    assert.deepEqual(built.unsatisfied, []);
    assert.equal(built.script.split('/orders').length - 1, count);
  }
});

test('an identity selector can enumerate explicit aliases inside one ranked row', (t) => {
  const { checks, generate } = kit(t);
  checks.checks[0].rule = { type:'reply', record:1, where:{ 'stdout.json.items': {
    row: { title: { in: ['Dune','DUNE'], compare: 'casefold' } }, before: { title: { in:['Far Shore','The Shore'] } },
  } } };
  assert.deepEqual(generate().unsatisfied, []);
});

test('the kit can bind an unambiguous capture alias from the response key', (t) => {
  const { checks, generate } = kit(t);
  const update = { type: 'effect', method: 'PATCH', path: '/books/{volume}', service: 'catalog',
    record: 2, where: { 'response.id': 'B', 'response.editor': 'Kim' } };
  checks.checks[0].rule = update;
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.match(built.script, /books\/B/);
  checks.checks[0].rule = { ...update, where: { 'response.editor': 'Kim' } };
  assert.match(generate().unsatisfied[0].reason, /nothing in the rule/);
});

test('a total and per-item assertions reuse matching receipts without hiding a wrong count', (t) => {
  for (const reverse of [true, false]) {
    const { checks, generate } = kit(t);
    const post = { type: 'effect', method: 'POST', path: '/orders', service: 'catalog', count: 1 };
    const common = { 'body.counter': 7, 'response.ok': true };
    const total = { ...post, count: 2 };
    const scoped = { ...total, record: 2, where: common };
    const writes = ['ISBN-3512', 'ISBN-7750'].flatMap((id) => [
      { ...post, record: 2, where: { ...common, 'body.lines': { mentions: id }, 'body.lines.2.kind': 'paper' } },
      { ...post, record: 2, where: { ...common, 'body.lines.1.code': id, 'body.lines.3.name': 'Book ' + id } },
    ]);
    const rules = [total, scoped, ...writes];
    checks.checks[0].rule = { type: 'all', rules: reverse ? rules.reverse() : rules };
    const built = generate();
    assert.deepEqual(built.unsatisfied, []);
    assert.equal(built.script.split('/orders').length - 1, 2);
    total.count = 1;
    assert.ok(generate().unsatisfied.length);
  }
});

test('increasing the required minimum keeps both identical requests in that invocation', (t) => {
  const { checks, generate } = kit(t);
  const rule = { type: 'effect', method: 'POST', path: '/orders', service: 'catalog', record: 2 };
  checks.checks[0].rule = { type: 'all', rules: [rule, { ...rule, count: 2 }, { ...rule, count: 2, record: undefined }] };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/orders').length - 1, 2);
});

test('a receipt mentioning several phrases counts once towards any subset of them', (t) => {
  for (const flip of [true, false]) {
    const { checks, generate } = kit(t);
    const post = { type: 'effect', method: 'POST', path: '/orders', service: 'catalog', record: 2 };
    const match = (mentions, count) => ({ ...post, count, where: { 'body.notes': { mentions } } });
    const rules = [match('Reserved', 3), match(['Dune', 'Reserved'], 1), match(['Reserved', 'Dune'], 1)];
    checks.checks[0].rule = { type: 'all', rules: flip ? rules.reverse() : rules };
    const built = generate();
    assert.deepEqual(built.unsatisfied, []);
    assert.equal(built.script.split('/orders').length - 1, 3);
  }
});

test('recorded key comparisons reject collisions, wrong links and missing proof', () => {
  execFileSync('python3', ['-B', '-m', 'unittest', 'test_bindings'], {
    cwd: path.join(ROOT, 'tests'),
    env: { ...process.env, PYTHONPATH: path.join(ROOT, 'skills/write-eval/assets') },
  });
});

test('a cross-record binding cannot rely on a lookup after both replies', (t) => {
  const { checks, problems } = kit(t);
  checks.journey_case.instruction += '\nFinish';
  const source = read('B');
  delete source.record;
  const left = { field: 'stdout.json.books', record: 1, row: { title: 'Dune' }, key: 'id' };
  const right = { field: 'stdout.json.book_id', record: 2 };
  const link = { type: 'binding', compare: 'same', left, right };
  const reversed = { ...link, left: right, right: left };
  for (const outcome of [link, reversed, { type: 'any', rules: [link, reversed] }]) {
    checks.checks[0].rule = { type: 'all', rules: [source, outcome] };
    checks.journey_case.lookups = [{ ...lookup, record: 3 }];
    assert.match(problems()[0], /needs a public request/);
    checks.journey_case.lookups = [{ ...lookup, record: 2 }];
    assert.deepEqual(problems(), []);
  }
  const separate = { ...link, compare: 'different', right: { ...left, row: { title: 'Index' } } };
  for (const early of [reply('B'), separate]) {
    checks.checks[0].rule = { type: 'all', rules: [source, early, link] };
    assert.match(problems()[0], /needs a public request/);
  }
});

test('binding requires two distinct, typed and safe reply references', async () => {
  const { bindingProblem, bindFixtureKeys } = await import('../src/bindings.js');
  const left = { field: 'stdout.json.books', row: { title: 'Dune' }, key: 'id', record: 1 };
  const right = { field: 'stdout.json.book_id', record: 2 };
  const rule = { type: 'binding', compare: 'same', left, right };
  assert.equal(bindingProblem(rule), null);
  for (const change of [{ compare: 'contains' }, { right: left }, { left: { ...left, row: {} } },
    ...[{ record: -1 }, { key: 'id' }, { row: { code: 'R' } }, { field: 'stdin.json.key' },
      { field: 'stdout.json.__proto__.value' }, { field: 'stdout.json.ids.0' }, { record: 1.5 },
      { key: 'id', row: { id: 'x' } }, { key: 'id', row: { val: true } }, { field: 'stdout.json.' },
    ].map((extra) => ({ right: { ...right, ...extra } }))]) {
    assert.ok(bindingProblem({ ...rule, ...change }));
  }
  const another = { ...right, record: 3 };
  const different = { ...rule, left: { ...left, row: { title: 'Ficciones' } }, compare: 'different' };
  const third = { ...rule, left: right, right: another };
  for (const set of [[rule, different, third], [third, different, rule]]) {
    const replies = [{ json: { books: [{ title: 'Dune', id: 42, language: 'en' }] } }, {}, {}];
    assert.equal(bindFixtureKeys(replies, set.map((r) => ({ rule: r, check: 'b' }))), null);
    assert.equal(replies[0].json.books.length, 2);
    assert.equal(replies[0].json.books[0].language, 'en');
    assert.equal(replies[1].json.book_id, 42);
    assert.equal(replies[2].json.book_id, 42);
    assert.notEqual(replies[0].json.books[1].id, 42);
    assert.equal(typeof replies[0].json.books[1].id, 'number');
  }
});

test('a fixture reuses selected rows and binds only the designated replies', (t) => {
  const { checks, generate } = kit(t);
  const ref = (id) => ({ field: 'stdout.json.rows', record: 1, row: { code: id }, key: 'id' });
  const separate = { type: 'binding', compare: 'different', left: ref('A'), right: ref('B') };
  const later = { type: 'binding', compare: 'same', left: ref('A'), right: { field: 'stdout.json.id', record: 2 } };
  const useRow = { type: 'reply', record: 1, where: { 'stdout.json.rows': { row: { code: 'A', title: 'Book' } } } };
  const rules = [separate, later, useRow, { type: 'reply', record: 2, where: { 'stdout.json.id': 'generated-key' } }];
  checks.checks[0].rule = { type: 'all', rules };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('generated-key').length - 1, 2);
  assert.equal(built.script.split('"code":"A"').length - 1, 1);
  rules.push({ ...separate, compare: 'same' });
  assert.match(generate().unsatisfied[0].reason, /different keys/);
  rules.pop();
  rules.push({ ...later, right: { ...later.right, record: 3 } });
  assert.match(generate().unsatisfied[0].reason, /numbered inputs/);
});

test('a per-call creation also witnesses final state for that same entity without replaying the write', (t) => {
  const { checks, generate } = kit(t);
  const post = { type: 'effect', service: 'catalog', method: 'POST', path: '/acquisitions', count: 1 };
  const write = { ...post, record: 2, where: { 'body.isbn': 'item-4' } };
  const state = { type: 'state', service: 'catalog', collection: 'books', key_field: 'isbn',
    key: 'item-4', where: { title: 'Birds' } };
  for (const rules of [[write, post, state], [state, post, write]]) {
    checks.checks[0].rule = { type: 'all', rules };
    const built = generate();
    assert.deepEqual(built.unsatisfied, []);
    assert.equal(built.script.split('/acquisitions').length - 1, 1);
  }
  state.key = 'item-5';
  assert.ok(generate().unsatisfied.length);
  state.key = 'item-4';
  write.where['body.title'] = 'Plants';
  assert.ok(generate().unsatisfied.length);
});

test('overlapping text requirements on one identified receipt respect the explicit total', (t) => {
  for (const reverse of [true, false]) {
    const { checks, generate } = kit(t);
    const post = { type: 'effect', service: 'catalog', method: 'POST', path: '/orders', record: 2, count: 1 };
    const fields = { 'body.counter': 7, 'response.ok': true };
    const effect = (...mentions) => ({ ...post, where: { ...fields, 'body.items': { mentions } } });
    const total = { ...post, where: fields, count: 2 };
    const rules = [effect('book-4', 'author'), effect('book-4', 'published'), effect('book-7', 'published'), total];
    checks.checks[0].rule = { type: 'all', rules: reverse ? rules.reverse() : rules };
    const built = generate();
    assert.deepEqual(built.unsatisfied, []);
    assert.equal(built.script.split('/orders').length - 1, 2);
    total.count = 1;
    assert.ok(generate().unsatisfied.length);
  }
});

test('a required handoff can identify a response-only create without merging other recipients or calls', (t) => {
  const { checks, generate } = kit(t);
  const route = { service: 'catalog', method: 'POST', path: '/acquisitions' };
  const transfer = { ...route, required: true, record: 2, where: { 'body.isbn': 'vol-2' }, equals: { 'body.title': 'text' } };
  checks.journey_case.stages = [{ record: 1, handoff: transfer }];
  const post = { type: 'effect', ...route, count: 1 };
  const accepted = { ...post, record: 2, where: {}, status: '2xx' };
  const state = { type: 'state', service: 'catalog', collection: 'books', key_field: 'isbn', key: 'vol-2', where: { title: { present: true } } };
  checks.checks[0].rule = { type: 'all', rules: [accepted, post, state] };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/acquisitions').length - 1, 1);
  transfer.record = 1;
  assert.ok(generate().unsatisfied.length);
  transfer.record = 2;
  transfer.where['body.isbn'] = 'vol-7';
  assert.ok(generate().unsatisfied.length);
  transfer.where['body.isbn'] = 'vol-2';
  accepted.where['body.isbn'] = 'vol-7';
  assert.ok(generate().unsatisfied.length);
});


test('a detailed receipt also meets a subset with the same explicit comparison mode', (t) => {
  const { checks, generate } = kit(t);
  const request = { type: 'effect', service: 'catalog', method: 'POST', path: '/orders', record: 2 };
  const fields = { 'body.counter': 7, 'response.ok': true };
  const effect = (...mentions) => ({ ...request, where: { ...fields, 'body.items': { mentions, compare: 'casefold' } } });
  const total = { ...request, count: 2, where: fields };
  const rules = [effect('North', 'read'), effect('North', 'read', 'A4'), effect('South', 'read'), total];
  checks.checks[0].rule = { type: 'all', rules };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/orders').length - 1, 2);
  rules[0].where['body.items'].compare = 'exact';
  assert.ok(generate().unsatisfied.length);
});

test('a structured receipt matches a row inside a list alongside other conditions', (t) => {
  const { checks, generate } = kit(t);
  checks.checks[0].rule = { type: 'effect', method: 'POST', service: 'catalog', path: '/orders', record: 2,
    where: { 'body.sections': { mentions: 'A4' }, 'body.sections.*.title.text': { mentions: 'checkout' },
      'body.sections.*.controls': { row: { kind: 'button', action: { equals: 'reserve', compare: 'casefold' }, value: { present: true } } },
      'response.ok': true } };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.match(built.script, /"controls":\s*\[\{"kind":\s*"button",\s*"action":\s*"reserve"/);
});

test('nonblank is limited to an identified receipt row and produces a string in the fixture', (t) => {
  const { repo, directory, checks, generate } = kit(t);
  const field = 'body.sections.*.controls';
  const selector = { row: { action: 'reserve', value: { nonblank: true } } };
  Object.assign(checks.journey_case, { world: 'Book A', expected: 'An actionable reservation request' });
  const rule = { type: 'effect', method: 'POST', service: 'catalog', path: '/orders', record: 2,
    where: { [field]: selector, 'response.ok': true } };
  checks.checks[0].rule = rule;
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.unverified, undefined);
  assert.match(built.script, /"value":\s*"[^"]*\w[^"]*"/);
  mkdirSync(path.join(directory, 'parts'));
  const lint = (condition, key = field) => {
    const c1 = { ...rule, where: { [key]: condition } };
    writeFileSync(path.join(directory, 'parts/1.json'), JSON.stringify({ rules: { c1 } }));
    return lintPart(repo, 'change', '1').problems;
  };
  assert.deepEqual(lint(selector), []);
  assert.deepEqual(lint(selector, 'response.controls'), []);
  for (const invalid of [{ nonblank: true }, { row: { value: { nonblank: true } } },
    { ...selector, before: { action: 'cancel' } }, ...[false, 1, 'true'].map((nonblank) =>
      ({ row: { action: 'reserve', value: { nonblank } } })),
    { row: { action: 'reserve', value: { nonblank: true, present: true } } }]) {
    assert.ok(lint(invalid).some(({ text }) => text.includes('a condition is')), JSON.stringify(invalid));
  }
});

test('order accepts an explicit prerequisite only as a boolean', (t) => {
  const { checks, directory, repo, generate } = kit(t);
  const first = { method: 'GET', service: 'catalog', path: '/books', record: 1 };
  const then = { method: 'POST', service: 'catalog', path: '/orders', record: 2 };
  const order = { type: 'order', first, then, every_then: true };
  Object.assign(checks.journey_case, { world: 'Library', expected: 'Reserve after checking availability' });
  checks.checks[0].rule = order;
  assert.deepEqual(generate().unsatisfied, []);
  mkdirSync(path.join(directory, 'parts'));
  function lint(every_then) {
    writeFileSync(path.join(directory, 'parts/1.json'), JSON.stringify({ rules: { c1: { ...order, every_then } } }));
    return lintPart(repo, 'change', '1').problems;
  }
  for (const value of [true, false, undefined]) assert.deepEqual(lint(value), []);
  for (const value of [1, 'true', null]) assert.ok(lint(value).some(({ text }) => text.includes('every_then')));
});

test('ordering an identified paired update reuses its receipt without a second empty write', (t) => {
  const { checks, generate } = kit(t);
  const first = { service: 'catalog', method: 'POST', path: '/orders', record: 1, where: { 'body.reference': 'A' } };
  const then = { service: 'catalog', method: 'PATCH', path: '/books/{id}', record: 2, where: { 'response.id': 'A' } };
  const update = { ...then, type: 'effect', where: { ...then.where, 'body.status': 'open', 'response.status': 'open' },
    review_missing: { field: 'status', reason: 'Check an alternate annotation' } };
  checks.checks[0].rule = { type: 'all', rules: [update, { type: 'order', first, then }] };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/books/A').length - 1, 1);
  then.where = { 'response.id': 'B' };
  const other = generate();
  assert.deepEqual(other.unsatisfied, []);
  assert.match(other.script, /\/books\/B/);
  assert.match(other.script, /\/books\/A/);
});

test('an ordered reviewable update requires one receipt with its full payload', (t) => {
  const { repo, directory, checks, generate } = kit(t);
  Object.assign(checks.journey_case, { world: 'Book A', expected: 'Open A after ordering' });
  const first = { service: 'catalog', method: 'POST', path: '/orders', record: 1, where: { 'body.reference': 'A' } };
  const then = { service: 'catalog', method: 'PATCH', path: '/books/{id}', record: 2,
    where: { 'response.id': 'A', 'body.status': 'open', 'response.status': 'open' },
    review_missing: { field: 'status', reason: 'Check an alternate annotation' } };
  checks.checks[0].rule = { type: 'order', first, then };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/books/A').length - 1, 1);
  assert.match(built.script, /"status":\s*"open"/);
  mkdirSync(path.join(directory, 'parts'));
  const lint = (a, b) => {
    const c1 = { type: 'order', first: a, then: b };
    writeFileSync(path.join(directory, 'parts/1.json'), JSON.stringify({ rules: { c1 } }));
    return lintPart(repo, 'change', '1').problems;
  };
  assert.deepEqual(lint(first, then), []);
  assert.ok(lint(first, { ...then, review_missing: {} }).some(({ text }) => text.includes('review_missing')));
  assert.ok(lint(then, first).some(({ text }) => text.includes('review_missing')));
});

test('an order can supply the payload for a unique same-call response receipt', (t) => {
  const { checks, generate } = kit(t);
  const route = { service: 'catalog', method: 'POST', path: '/orders' };
  const success = { type: 'effect', ...route, record: 1, where: { 'response.ok': true } };
  const total = { type: 'effect', ...route, count: 1 };
  const first = { ...route, record: 1, where: { 'response.ok': true, 'body.book': 'B' } };
  const then = { service: 'catalog', method: 'PATCH', path: '/books/{id}', record: 2,
    where: { 'path.id': 'B', 'body.status': 'ordered' } };
  checks.checks[0].rule = { type: 'all', rules: [success, total, { type: 'order', first, then }] };
  const built = generate();
  assert.deepEqual(built.unsatisfied, []);
  assert.equal(built.script.split('/orders').length - 1, 1);
  assert.match(built.script, /"book":\s*"B"/);
  success.where['body.book'] = 'A';
  assert.ok(generate().unsatisfied.length);
  delete success.where['body.book'];
  success.record = 2;
  assert.ok(generate().unsatisfied.length);
  success.record = 1;
  success.count = 2;
  assert.ok(generate().unsatisfied.length);
});
