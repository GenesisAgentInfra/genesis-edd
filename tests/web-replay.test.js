import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT } from '../src/project.js';
import { sourceProblems } from '../src/plan.js';
import { replayCommand, replayGaps } from '../src/web-replay.js';

for (const script of ['web_capture_test.py', 'web_replay_service_test.py', 'replay_client_test.py']) {
  test(script, () => {
    const result = spawnSync('python3', ['-I', '-B', path.join(ROOT, 'tests', script)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  });
}

function setup(t) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-replay-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const origin = 'https://guide.example';
  const source = { origin, pages: [
    { path: '/help', html: '<a href="/guide?q=blue">Blue</a><a href="/guide?q=red">Red</a>' },
    { path: '/guide?q=red', html: '<h2>Red thread</h2>' },
    { path: '/guide?q=blue', html: '<h2>Blue fabric</h2>' },
  ] };
  const save = (file, data) => writeFileSync(path.join(repo, file), JSON.stringify(data));
  save('source.json', source);
  const command = (action, opts) => replayCommand(action, { repo, cache:'cache', ...opts });
  const capture = () => command('capture', { approved:true, input:'source.json' });
  const { digest } = capture();
  const pin = { origin, digest };
  return { repo, command, pin, capture, save, source };
}

test('explicit offline capture, reusable immutable pins and exact request matching', (t) => {
  const { repo, command, pin, capture, save, source } = setup(t);
  assert.throws(() => command('capture', {input:'source.json'}), /approved/);
  assert.throws(() => command('fetch', { ...pin, input:'source.json' }), /Unexpected/);
  assert.equal(capture().cache, 'reused');
  assert.equal(command('fetch', pin).cache, 'reused');
  assert.throws(() => command('inspect', { ...pin, origin:'https://other.example' }), /another origin/);
  assert.throws(() => command('prepare', { ...pin, world:'out.json', path:['/guide?q=green'] }), /absent/);
  assert.deepEqual(command('find', { origin:pin.origin }).snapshots, [{ digest:pin.digest, pages:3 }]);
  source.pages.reverse();
  save('source.json', source);
  assert.equal(capture().digest, pin.digest);
  source.pages[0].html = '<p>New content</p>';
  save('source.json', source);
  assert.notEqual(capture().digest, pin.digest);
  assert.equal(command('find', { origin:pin.origin }).snapshots.length, 2);
  assert.equal(command('find', { origin:'https://other.example' }).snapshots.length, 0);
  save('cache/' + pin.digest + '.json', source);
  assert.throws(() => command('inspect', pin), /rejected|Noncanonical/);
  assert.equal(command('find', { origin:pin.origin }).invalid_entries, 1);
  symlinkSync(path.join(repo, 'source.json'), path.join(repo, 'redirect.json'));
  assert.throws(() => command('capture', { approved:true, input:'redirect.json' }), /rejected/);
});

test('find requires every exact GET in one snapshot without mixing partial captures', (t) => {
  const { command, pin, capture, save, source } = setup(t);
  const find = (...path) => command('find', { origin:pin.origin, path }).snapshots;
  const blue = source.pages.pop();
  save('source.json', source);
  const partial = capture();
  assert.deepEqual(find('/help', blue.path), [{ digest:pin.digest, pages:3 }]);
  assert.equal(find('/help', '/guide?q=red').length, 2);
  assert.deepEqual(find('/help', '/guide?q=Blue'), []);
  assert.deepEqual(find('/help/'), []);
  source.pages = [blue, { path:'/more', html:'<p>More details</p>' }];
  save('source.json', source);
  capture();
  assert.deepEqual(find('/help', '/more'), []);
  assert.ok(find('/help').some(({ digest }) => digest === partial.digest));
});

test('world compiler keeps other services intact and published package independently verifies its seed', (t) => {
  const { repo, command, pin, save } = setup(t);
  const books = { titles:[{ id:'b1' }] };
  save('initial.json', { seed:{books} });
  const opts = { ...pin, world:'world.json', base:'initial.json' };
  command('prepare', opts);
  assert.throws(() => command('prepare', opts), /exists/);
  const { seed } = JSON.parse(readFileSync(path.join(repo,'world.json')));
  assert.deepEqual(seed.books, books);
  assert.throws(() => command('prepare', { ...opts, base:'world.json', world:'new.json' }), /existing/);
  const pages = seed['web-replay'].pages;
  assert.ok(pages.every((p) => p.html.includes('Web Replay')));
  const service = 'web-replay';
  const snapshot = command('inspect', pin);
  assert.doesNotMatch(JSON.stringify(snapshot), /fabric|thread|<h2>/);
  const need = { service, interface:'browser', route:'GET /guide' };
  const journey = { instruction: 'Open a chapter', services:[service], desktop:true, web_replay:pin,
    stages:[{ record:1, needs:[need] }] };
  assert.match(replayGaps(journey, snapshot).join(), /absent/);
  const lookup = { service, method:'GET', target:'/guide?q=blue' };
  journey.lookups = [lookup];
  assert.deepEqual(replayGaps(journey, snapshot), []);
  journey.stages[0].needs.push({ service, route:'GET /absent' });
  assert.match(replayGaps(journey, snapshot).join(), /absent/);
  journey.stages[0].needs.pop();
  lookup.record = 2;
  assert.match(replayGaps(journey, snapshot).join(), /absent/);
  lookup.record = 1;
  const kit = path.join(repo, 'kit');
  mkdirSync(path.join(kit,'standins'), {recursive:true});
  const file = path.join(kit,'standins/web-replay.json');
  copyFileSync(path.join(ROOT,'skills/write-eval/assets/standins/web-replay.json'),file);
  save('kit/harness.json', { stdin_mode:'lines' });
  const supplied = [{file:'environment/standins/web-replay.json',config:{collections:seed[service]}}];
  const problems = () => sourceProblems(kit, repo, { journey_case:journey, checks:[] }, supplied);
  rmSync(path.join(repo,'cache'), {recursive:true});
  assert.deepEqual(problems(), []);
  journey.web_replay = { ...pin, digest:'c'.repeat(64) };
  assert.match(problems().join(), /pinned/);
  journey.web_replay = pin;
  lookup.target = '/guide?q=unknown';
  assert.match(problems().join(), /absent/);
  lookup.target = '/guide?q=blue';
  pages[0].html = pages[0].html.replace('Blue fabric', 'wrong');
  assert.match(problems().join(), /digest mismatch/);
  save('kit/standins/web-replay.json', { routes:[] });
  assert.match(problems().join(), /shipped/);
});
