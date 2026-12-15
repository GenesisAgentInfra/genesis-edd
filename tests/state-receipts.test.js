import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { generateFixture } from '../src/plan.js';
import { ROOT } from '../src/project.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const calendar = {
  service: 'google-calendar', collection: 'events', field: 'id', parent: '/calendar/v3/calendars/primary/events',
  item: { id: 'evt01', calendarId: 'primary', summary: 'Review',
    start: { dateTime: '2031-02-03T10:00:00Z' }, end: { dateTime: '2031-02-03T10:30:00Z' } },
  change: { 'start.dateTime': '2031-02-03T11:00:00Z', 'end.dateTime': '2031-02-03T11:30:00Z' },
};
const issues = {
  service: 'github', collection: 'issues', field: 'number', parent: '/repos/acme/webapp/issues',
  item: { id: 1777071, number: 71, title: 'Login failed', state: 'open' }, change: { state: 'closed' },
};

function fixture(t, example) {
  const { service, collection, field, parent, item, change } = example;
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-state-receipts-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const harness = path.join(repo, '.genesis/edd/harness');
  const directory = path.join(repo, '.genesis/edd/change/evals/journey');
  for (const folder of ['environment', 'standins']) mkdirSync(path.join(harness, folder), { recursive: true });
  for (const folder of ['environment/standins', 'tests']) mkdirSync(path.join(directory, folder), { recursive: true });
  const save = (base, file, value) => writeFileSync(path.join(base, file), JSON.stringify(value));
  save(harness, 'harness.json', { stdin_mode: 'lines' });
  for (const file of ['record.py', 'standins/' + service + '.json']) {
    copyFileSync(path.join(assets, file), path.join(harness, file === 'record.py' ? 'environment/record.py' : file));
  }
  const other = { ...item, id: service === 'github' ? 1777072 : 'evt02', ...(field === 'number' ? { number: 72 } : {}) };
  save(directory, 'environment/standins/' + service + '.json', { collections: { [collection]: [item, other] } });
  const effect = { type: 'effect', service, method: 'PATCH', path: parent + '/' + item[field], record: 2, count: 1,
    where: Object.fromEntries(Object.entries(change).map(([key, value]) => ['body.' + key, value])) };
  const state = { type: 'state', service, collection, key_field: field, key: item[field], where: change };
  return { effect, state, generate(...rules) {
    save(directory, 'tests/checks.json', { schema_version: '1.2', fixtures: [],
      journey_case: { services: [service], instruction: 'Inspect\nUpdate' },
      checks: [{ id: 'update', role: 'gating', rule: { type: 'all', rules } }] });
    const result = generateFixture(repo, 'change', directory);
    assert.equal(result.unverified, undefined);
    const script = readFileSync(path.join(directory, result.file), 'utf8');
    return { issues: result.unsatisfied, requests: script.split('\n').filter((row) => row.startsWith('{"url_env":')).map(JSON.parse) };
  } };
}

for (const example of [calendar, issues]) {
  test(example.service + ' uses one scoped receipt to prove a nested update and its final state', (t) => {
    const { effect, state, generate } = fixture(t, example);
    const unchanged = { type: 'unchanged', service: example.service, except: [{ collection: example.collection, key: example.item.id }] };
    for (const pair of [[effect, state], [state, effect]]) {
      const generated = generate(...pair, unchanged);
      assert.deepEqual(generated.issues, []);
      assert.deepEqual(generated.requests.map(({ method, target }) => [method, target]), [['PATCH', effect.path]]);
    }
  });
}

test('unbound parent still needs an actual scoped update of the same item and a passing dry run', (t) => {
  const { effect, state, generate } = fixture(t, issues);
  const already = { ...state, where: { state: 'open' } };
  for (const rules of [[state], [already, { ...effect, path: issues.parent + '/72' }]]) {
    const generated = generate(...rules);
    assert.match(generated.issues[0].reason, /needs \{owner\}/);
    assert.equal(generated.requests.length, rules.length - 1);
  }
  const conflict = generate({ ...effect, where: { 'body.state': 'open' } }, state);
  assert.deepEqual(conflict.issues.map((entry) => entry.check), ['update']);
  assert.deepEqual(conflict.requests.map(({ body }) => body), [{ state: 'open' }]);
});


test('authoring helpers preserve the public contracts and evidence boundaries', () => {
  execFileSync('python3', ['-B', '-m', 'unittest', 'test_authoring_helpers'], { cwd: path.join(ROOT, 'tests') });
});
