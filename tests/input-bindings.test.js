import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkStages, designStages } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { inputBindingPlan } from '../src/input-bindings.js';

const view = { record: 1, channel: 'browser', source: 'library', action: 'GET /books' };
const title = { record: 2, path: ['book'], field: 'title', type: 'string', from: view };
const ticket = { record: 2, path: ['id'], field: 'ticket', type: 'integer', from: 'initial' };
const hold = { book: '{{title}}', id: '{{ticket}}' };

function library(input = hold) {
  const page = (route) => ({ service: 'library', interface: 'browser', route, origin: 'https://library.example' });
  return { desktop: true, services: [], instruction: '{"ask":"Find a book"}\n' + JSON.stringify(input),
    stages: [{ record: 1, covers: ['find'], needs: [page('GET /books')] },
      { record: 2, covers: ['hold'], needs: [page('GET /holds')] }] };
}

test('planning every slot leaves the original strict preflight blocked', (t) => {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'edd-slot-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  mkdirSync(path.join(kit, 'standins'));
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({ stdin_mode: 'lines',
    live_browser: { library: { origin: 'https://library.example', access: { via: 'test_account', side_effects: 'none' } } } }));
  const scenarios = [{ case: 'find' }, { case: 'hold' }];
  const journey = library();
  const original = structuredClone(journey);
  const { records, environment, gaps } = designStages(kit, scenarios, journey);
  assert.deepEqual(gaps, []);
  const plan = inputBindingPlan(journey, [ticket, title], records, environment.gaps);
  assert.deepEqual(plan, [
    { slot: 'title', record: 2, path: ['book'], status: 'observation_required', type: 'string', from: view },
    { slot: 'ticket', record: 2, path: ['id'], status: 'initial_required', type: 'integer', from: 'initial' },
  ]);
  assert.deepEqual(journey, original);
  const strict = checkStages(kit, scenarios, journey, localCatalog(kit, { hashes: false }), null);
  assert.equal(strict.status, 'blocked');
  assert.deepEqual(strict.gaps.map((gap) => gap.slot), ['title', 'ticket']);
});

test('the same JSON binds only the uniquely observed book with a pre-run ticket', () => {
  const journey = library();
  const input_bindings = [title, ticket];
  assert.equal(inputBindingPlan(journey, input_bindings, 2).length, 2);
  const observer = { ...view, actor: 'reader' };
  const trial = { key: 'book', discover: true, existing: 'ticket', initial: [{ book: 'B7', ticket: 31 }],
    stages: [{ ...observer, name: 'view', many: true, fields: ['book', 'title'] },
      { ...observer, name: 'use', record: 2, action: 'GET /holds', existing: 'ticket', fields: ['book', 'title', 'ticket'] }],
    receipts: ['B4', 'B7'].map((book, i) => ({ ...observer, event_id: book, success: true, sequence: i + 1,
      fields: { book, title: i ? 'Atlas' : 'Index' } })) };
  const render = () => JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sys
from observed_inputs import bind_record, BindingError
try:
    print(json.dumps(bind_record(2, **json.load(sys.stdin))))
except BindingError:
    print('null')
`], { cwd: new URL('../services/runner/', import.meta.url),
    input: JSON.stringify({ input_bindings, template: JSON.parse(journey.instruction.split('\n')[1]), ...trial }) }));
  assert.deepEqual(render(), { book: 'Atlas', id: 31 });
  trial.receipts[1].channel = 'service';
  assert.equal(render(), null);
  trial.receipts[1].channel = 'browser';
  trial.initial.push({ book: 'B4', ticket: 45 });
  assert.equal(render(), null);
  trial.initial.shift();
  assert.deepEqual(render(), { book: 'Index', id: 45 });
  trial.initial = [];
  assert.equal(render(), null);
});

test('unbound slots are located without leaking literals, silently choosing a field or inventing approval', () => {
  const journey = library({ details: ['Ref: {{ title }} / {{title}}', '{{title}}'], password: '{{opaque}}',
    approved: '{{decision}}', description: 'private', '{{key}}': 'private' });
  journey.instruction = journey.instruction.replace('Find a book', '\\u007b\\u007bregion}}');
  const gaps = [{ slot: 'filter', locations: ['lookups', 'stages', 'receipts'] }];
  const binding = { ...title, path: ['details', 0] };
  assert.deepEqual(inputBindingPlan(journey, [binding], 2, gaps), [
    { slot: 'region', record: 1, path: ['ask'], status: 'initial_required' },
    { slot: 'title', record: 2, path: ['details', 0], status: 'observation_required', type: 'string', from: view },
    { slot: 'title', record: 2, path: ['details', 1], status: 'unbound' },
    ...['opaque', 'decision', 'key'].map((slot) => ({ slot, record: 2, status: 'unsupported' })),
    ...gaps[0].locations.map((location) => ({ slot: 'filter', location, status: 'unsupported' })),
  ]);
  assert.throws(() => inputBindingPlan(journey, [{ ...binding, type: 'integer' }], 2), /embedded/);
  assert.throws(() => inputBindingPlan(journey, [{ ...binding, path: ['details', '0'] }], 2), /input_bindings/);
});

test('reject stale, duplicate, unsafe and contradictory declarations without echoing them', () => {
  for (const entries of [null, {}, [null], [title, title], [title, { ...ticket, from: view }, ticket],
    [ticket, { ...title, from: 'initial' }], [{ ...ticket, type: 'boolean' }],
    ...[{ value: 'private' }, { record: 1 }, { record: 3 }, { path: [] }, { field: 'missing' }, { type: 'object' },
      { from: null }, { from: 'reply' }, { from: { ...view, credentials: 'private' } }, { from: { ...view, record: 2 } },
      { from: { ...view, source: 'other' } }, { from: { ...view, action: 'GET /holds' } },
      { from: { ...view, channel: 'service' } }].map((changes) => [{ ...title, ...changes }])]) {
    assert.throws(() => inputBindingPlan(library(), entries, 2), (e) =>
      e.message.includes('input_bindings') && !e.message.includes('private'));
  }
  for (const key of ['__proto__', 'constructor', 'access_token', 'apiKey', 'Auth', 'credential',
    'runCommand', 'args', 'url', 'file_path', 'headers', 'approved', 'actor', 'action_id', 'consent']) {
    assert.throws(() => inputBindingPlan(library({ [key]: '{{title}}' }), [{ ...title, path: [key] }], 2), /input_bindings/);
    assert.throws(() => inputBindingPlan(library({ book: '{{' + key + '}}' }), [{ ...title, field: key }], 2), /input_bindings/);
  }
  for (const book of ['https://private/{{title}}', 'docs/{{title}}', '{{title}}/view', '{{title}} {{', '{{nested.title}}', '{{{title}}}']) {
    assert.throws(() => inputBindingPlan(library({ book }), [title], 2), /input_bindings/);
  }
  const repeated = library({ book: '{{title}}', label: '{{title}}' });
  const another = { ...title, path: ['label'] };
  assert.throws(() => inputBindingPlan(repeated, [title, { ...another, type: 'integer' }], 2), /conflicts/);
  assert.throws(() => inputBindingPlan(repeated, [title, { ...another, from: 'initial' }], 2), /pre-existing/);
  const noObservation = library();
  noObservation.stages[0].needs = [];
  assert.throws(() => inputBindingPlan(noObservation, [ticket], 2), /browser/);
});

test('events accept only string matching data and service or interaction sources must be declared separately', () => {
  const journey = library({ callback: { $event: { contains: ['{{title}}'], actor: '{{title}}' } } });
  const selector = { ...title, path: ['callback', '$event', 'contains', 0] };
  const plan = (entry) => inputBindingPlan(journey, [entry], 2);
  assert.throws(() => plan(selector), /input_bindings/);
  journey.stages[1].event = { service: 'approvals', name: 'accept' };
  assert.equal(plan(selector)[0].status, 'observation_required');
  assert.throws(() => plan({ ...selector, path: ['callback', '$event', 'actor'] }), /input_bindings/);
  assert.throws(() => plan({ ...selector, type: 'integer' }), /input_bindings/);
  const from = { record: 1, source: 'orders', channel: 'service', action: 'create' };
  journey.stages[0].needs.push({ service: 'orders', operation: 'create' });
  assert.throws(() => plan({ ...selector, from }), /input_bindings/);
  journey.services.push('orders', 'approvals');
  assert.equal(plan({ ...selector, from })[0].status, 'observation_required');
  assert.throws(() => plan({ ...selector, from: { ...from, channel: 'browser' } }), /input_bindings/);
  journey.instruction += '\n{"book":"{{title}}"}';
  journey.stages.push({ record: 3, needs: [] });
  const approval = { record: 2, source: 'approvals', channel: 'interaction', action: 'accept' };
  assert.equal(inputBindingPlan(journey, [{ ...title, record: 3, from: approval }], 3).at(-1).status, 'observation_required');
});
