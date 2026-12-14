import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { lintPart } from '../src/eval.js';
import { generateFixture, sourceProblems } from '../src/plan.js';
import { ROOT } from '../src/project.js';
import { replayCommand } from '../src/web-replay.js';

const service = 'web-replay';
const target = '/guide/?q=file%20sharing&page=1';
const effect = { type: 'effect', service, method: 'GET', record: 1, path: '/guide/', where: { target } };

function fixture(t) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-replay-proof-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const kit = path.join(repo, '.genesis/edd/harness');
  const directory = path.join(repo, '.genesis/edd/change/evals/journey');
  for (const folder of ['environment', 'standins']) mkdirSync(path.join(kit, folder), { recursive: true });
  for (const folder of ['environment/standins', 'tests', 'parts']) mkdirSync(path.join(directory, folder), { recursive: true });
  const save = (file, value) => writeFileSync(file, JSON.stringify(value));
  save(path.join(kit, 'harness.json'), { stdin_mode: 'lines' });
  const assets = path.join(ROOT, 'skills/write-eval/assets');
  copyFileSync(path.join(assets, 'record.py'), path.join(kit, 'environment/record.py'));
  copyFileSync(path.join(assets, 'standins/web-replay.json'), path.join(kit, 'standins/web-replay.json'));
  const origin = 'https://docs.example';
  const world = path.join(directory, 'parts/world.json');
  save(path.join(repo, 'source.json'), { origin, pages: [
    { path: '/', html: '<p>Library</p>' },
    { path: target, html: '<p>Links expire after 14 days.</p>' },
    { path: target.replace('%20', '+'), html: '<p>Different content.</p>' },
  ] });
  const { digest } = replayCommand('capture', { repo, approved: true, input: 'source.json', cache: 'cache' });
  replayCommand('prepare', { repo, origin, digest, world, cache: 'cache' });
  save(path.join(directory, 'environment/standins/web-replay.json'), { collections: JSON.parse(readFileSync(world)).seed[service] });
  const checks = { schema_version: '1.2', fixtures: [], checks: [{ id: 'visit', role: 'gating' }],
    journey_case: { instruction: 'Read the sharing guide', world: 'Two editions', expected: 'Visit the guide',
      services: [service], web_replay: { digest, origin },
      desktop: true, stages: [{ record: 1, needs: [{ service, interface: 'browser', route: 'GET /guide/' }] }],
      lookups: [{ record: 1, service, method: 'GET', target }] } };
  const file = path.join(directory, 'tests/checks.json');
  save(file, checks);
  return {
    problems(rules, journey = {}) {
      return sourceProblems(kit, directory, { ...checks, journey_case: { ...checks.journey_case, ...journey },
        checks: rules.map((rule) => ({ role: 'gating', rule })) });
    },
    lint(rule) {
      save(path.join(directory, 'parts/1.json'), { rules: { visit: rule } });
      return lintPart(repo, 'change', '1').problems.map(({ text }) => text);
    },
    generate(rule) {
      checks.checks[0].rule = rule;
      save(file, checks);
      const result = generateFixture(repo, 'change', directory);
      assert.equal(result.unverified, undefined);
      const script = result.file ? readFileSync(path.join(directory, result.file), 'utf8') : '';
      return { issues: result.unsatisfied, requests: script.split('\n').filter((s) => s.startsWith('{"url_env":')).map(JSON.parse) };
    },
  };
}

test('a replay proof preserves the exact raw target even when another page has the same decoded query', (t) => {
  const { lint, generate } = fixture(t);
  const visit = { ...effect, where: { target, 'query.q': 'file sharing' }, status: 200 };
  assert.deepEqual(lint(visit), []);
  const result = generate(visit);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.requests.map((row) => [row.method, row.target]), [['GET', target]]);
  const absent = generate({ ...effect, where: { target: '/guide/?page=1&q=file%20sharing' } });
  assert.match(absent.issues[0].reason, /absent/);
  assert.deepEqual(absent.requests, []);
});

test('a replay visit cannot be proved by an ambiguous path, a failure, or a structured read of HTML', (t) => {
  const { lint } = fixture(t);
  for (const change of [{ where: {} }, { where: { 'query.q': 'file sharing' } }, { where: { target: { contains: '/guide/' } } },
    { path: '/guide' }, { path: '/*' }, { path: target }, { method: 'POST' }, { method: '*' }, { status: 404 },
    { status: 'any' }, { status: [200, 404] }, { count: 0 }, { count: { max: 2 } }]) {
    assert.match(lint({ ...effect, ...change }).join(), /web-replay visit/, JSON.stringify(change));
  }
  assert.match(lint({ type: 'read', service, collection: 'pages', item: { path: target } }).join(), /returns HTML/);
  const { type, ...first } = effect;
  assert.match(lint({ type: 'order', first, then: { ...first, where: {} } }).join(), /where.target/);
});

test('only mandatory visits to the exact target in the selected invocation count as replay proof', (t) => {
  const { problems, lint } = fixture(t);
  const other = { ...effect, where: { target: target.replace('%20', '+') } };
  const missing = { ...effect, where: { target: '/guide/?q=missing' } };
  assert.match(lint(missing).join(), /absent/);
  assert.match(lint({ ...effect, where: { target, 'query.q': 'something else' } }).join(), /query/);
  assert.match(lint({ ...effect, where: { target, 'query.page': { equals: '2' } } }).join(), /query/);
  assert.deepEqual(lint({ ...effect, where: { target, 'query.page': { equals: '1' } } }), []);
  assert.match(problems([{ type: 'all', rules: [effect, missing] }]).join(), /absent/);
  for (const rule of [other, { ...effect, record: undefined }, { ...effect, record: 2 },
    { ...effect, type: 'no_effect' }, { type: 'any', rules: [effect, other] }]) {
    assert.match(problems([rule]).join(), /gating rule.*record 1/, JSON.stringify(rule));
  }
  assert.deepEqual(problems([{ type: 'any', rules: [effect, { type: 'all', rules: [effect, other] }] }]), []);
  assert.deepEqual(problems([{ ...effect, record: 'last' }]), []);
  assert.deepEqual(problems([other, effect]), []);
});

test('every replay stage needs its own visit, including a page with no lookup or query', (t) => {
  const { problems } = fixture(t);
  const home = { ...effect, path: '/', where: { target: '/' } };
  const stage = (record, route) => ({ record, needs: [{ service, interface: 'browser', route }] });
  const rootOnly = { stages: [stage(1, 'GET /')], lookups: undefined };
  assert.deepEqual(problems([home], rootOnly), []);
  assert.match(problems([effect], rootOnly).join(), /GET \/ in record 1/);
  const journey = { instruction: 'Read the guide\nReturn to the library',
    stages: [stage(1, 'GET /guide/'), stage(2, 'GET /')] };
  assert.match(problems([effect, home], journey).join(), /GET \/ in record 2/);
  const { type, ...first } = effect;
  const { type: ignored, ...then } = home;
  assert.deepEqual(problems([{ type: 'order', first, then: { ...then, record: 2 } }], journey), []);
});

test('the shipped verifier rejects another successful visit with identical decoded query fields', () => {
  const code = `
import json, sys
sys.path.insert(0, sys.argv[1])
from checks import decide
rule = json.load(sys.stdin)
entry = dict(seq=1, method='GET', path=rule['path'], status=200, query={'q': 'file sharing', 'page': '1'})
target = rule['where']['target']
for actual in (target, target.replace('%20', '+'), target.replace('/?', '?')):
    entry['target'] = actual
    print(decide(rule, None, {'replies': [], 'services': {'web-replay': {'ledger': [entry]}}})[0])
`;
  const { record, ...visit } = effect;
  const verdicts = execFileSync('python3', ['-I', '-B', '-c', code, path.join(ROOT, 'skills/write-eval/assets')],
    { input: JSON.stringify(visit), encoding: 'utf8' });
  assert.deepEqual(verdicts.trim().split(/\s+/), ['pass', 'fail', 'fail']);
});

test('a replay response must arrive during the selected invocation even with transport timestamps', () => {
  const code = `
import json, sys
sys.path.insert(0, sys.argv[1])
from checks import decide
rule = json.load(sys.stdin)
def stamp(s):
    return '2026-01-01T00:00:00.' + s + 'Z'
reply = dict(started_at=stamp('100'), finished_at=stamp('500'))
entry = dict(seq=1, method='GET', path=rule['path'], status=200, target=rule['where']['target'])
for sent, received in [('200', '450'), ('200', '500'), ('200', '501'), ('099', '200')]:
    entry.update(dispatched_at=stamp(sent), time=stamp(received))
    print(decide(rule, None, {'replies': [reply], 'services': {'web-replay': {'ledger': [entry]}}})[0])
`;
  const verdicts = execFileSync('python3', ['-I', '-B', '-c', code, path.join(ROOT, 'skills/write-eval/assets')],
    { input: JSON.stringify(effect), encoding: 'utf8' });
  assert.deepEqual(verdicts.trim().split(/\s+/), ['pass', 'pass', 'fail', 'fail']);
});
