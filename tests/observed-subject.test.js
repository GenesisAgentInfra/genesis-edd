import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectObservedSubject, validateObservedSubject } from '../src/observed-subject.js';

// Two parts with identical display names. The supervisor can authorize either
// work order. The machine and the repair log do not receive catalog IDs.
function workshop(chosen = 1) {
  const initial = [
    { part: 'p1', title: 'Wheel', machine: 'm1', ticket: 101 },
    { part: 'p2', title: 'Wheel', machine: 'm2', ticket: 102 },
  ];
  const stages = [
    { name: 'inspect', channel: 'browser', source: 'catalog', action: 'open', record: 1, actor: 'planner',
      many: true, fields: ['part', 'title', 'machine'] },
    { name: 'plan', channel: 'service', source: 'orders', action: 'post', record: 1, actor: 'planner',
      many: true, fields: ['part', 'machine', 'order', 'revision', 'instruction'] },
    { name: 'select', channel: 'interaction', source: 'orders', action: 'authorize', record: 2, actor: 'supervisor',
      key: 'order', fields: ['order', 'revision'] },
    { name: 'execute', channel: 'service', source: 'machine', action: 'start', record: 2, actor: 'planner',
      key: 'machine', fields: ['machine', 'instruction', 'job'] },
    { name: 'log', channel: 'service', source: 'repairs', action: 'update', record: 2, actor: 'planner',
      key: 'job', existing: 'ticket', fields: ['ticket', 'job', 'instruction'] },
  ];
  const orders = [
    { part: 'p1', machine: 'm1', order: 'A', revision: 3, instruction: 'Polish' },
    { part: 'p2', machine: 'm2', order: 'B', revision: 2, instruction: 'Clean' },
  ];
  const { order, revision, machine, instruction } = orders[chosen];
  const receipts = [];
  function add(index, fields) {
    const { channel, source, action, actor, record } = stages[index];
    const sequence = (receipts.length + 1) * 10;
    receipts.push({ channel, source, action, actor, record, sequence, event_id: 'e' + sequence, success: true, fields });
  }
  for (const { part, machine, title } of initial) add(0, { part, machine, title });
  for (const proposal of orders) add(1, proposal);
  add(2, { order, revision });
  add(3, { machine, instruction, job: 'j1' });
  add(4, { ticket: initial[chosen].ticket, job: 'j1', instruction });
  return { key: 'part', initial, stages, receipts };
}

test('either observed subject can be chosen and traced across changing identifiers', () => {
  for (const chosen of [0, 1]) {
    const input = workshop(chosen);
    input.receipts.reverse();
    const copy = structuredClone(input);
    assert.equal(validateObservedSubject(input), null);
    assert.deepEqual(inspectObservedSubject(input), {
      status: 'matched', stage: 'log', reason: null,
      events: [chosen ? 'e20' : 'e10', chosen ? 'e40' : 'e30', 'e50', 'e60', 'e70'],
    });
    assert.deepEqual(input, copy);
  }
});

test('browser discovery can start without a snapshot row when the task requires no existing record', () => {
  const input = workshop();
  input.initial = [];
  input.stages.pop();
  input.receipts.pop();
  assert.equal(inspectObservedSubject(input).status, 'unknown');
  input.discover = true;
  assert.deepEqual(inspectObservedSubject(input), {
    status: 'matched', stage: 'execute', reason: null, events: ['e20', 'e40', 'e50', 'e60'],
  });
  assert.deepEqual(input.initial, []);
  input.receipts.splice(4, 1);
  assert.equal(inspectObservedSubject(input).reason, 'missing_receipt');
});

test('an unselected discovery does not weaken the selected existing record check', () => {
  for (const key of ['ticket', 'job']) {
    const input = workshop();
    input.initial.shift();
    input.stages.at(-1).key = key;
    assert.equal(inspectObservedSubject(input).status, 'failed');
    input.discover = true;
    assert.equal(inspectObservedSubject(input).status, 'matched');
    input.receipts.at(-1).fields.ticket = 101;
    assert.equal(inspectObservedSubject(input).status, 'failed');
    input.receipts.at(-1).fields.ticket = 102;
    input.initial[0].machine = 'other';
    assert.equal(inspectObservedSubject(input).status, 'failed');
  }
});

test('neither a discovered field nor a proposed field can manufacture an existing record', () => {
  for (const source of [0, 1]) {
    const input = workshop();
    input.discover = true;
    input.initial.pop();
    input.stages[source].fields.push('ticket');
    input.receipts[2 * source].fields.ticket = 101;
    input.receipts[2 * source + 1].fields.ticket = 102;
    for (const key of ['ticket', 'job']) {
      input.stages.at(-1).key = key;
      assert.equal(inspectObservedSubject(input).reason, 'missing_existing_record');
    }
  }
});

test('only a successful and unambiguous first browser observation can introduce a subject', () => {
  for (const [change, status] of [
    [(v) => { v.receipts[1].success = false; }, 'failed'],
    [(v) => { v.receipts[1].success = null; }, 'unknown'],
    [(v) => { v.receipts[1].actor = 'observer'; }, 'failed'],
    [(v) => { v.receipts[1].channel = 'service'; }, 'failed'],
    [(v) => { v.receipts[1].fields.part = 'p1'; }, 'unknown'],
    [(v) => { delete v.receipts[1].fields.part; }, 'unknown'],
    [(v) => { v.receipts.splice(1, 1); }, 'failed'],
    [(v) => { v.receipts[3].fields.part = 'invented'; }, 'failed'],
    [(v) => { v.receipts[4].fields.revision = 1; }, 'failed'],
    [(v) => { v.receipts[5].sequence = 45; }, 'failed'],
  ]) {
    const input = workshop();
    input.discover = true;
    input.initial = [];
    input.stages.pop();
    input.receipts.pop();
    change(input);
    assert.equal(inspectObservedSubject(input).status, status, String(change));
  }
});

test('no seed, display name or later effect can replace a missing independent observation', () => {
  for (const change of [
    (v) => { v.receipts = []; },
    (v) => { v.initial = []; },
    (v) => { delete v.initial[1].ticket; },
    (v) => { v.initial[0].title = null; },
    (v) => { delete v.initial[1].machine; },
    (v) => { v.receipts.splice(4, 1); },
    (v) => { delete v.receipts[1].fields.part; },
    (v) => { delete v.receipts[3].fields.instruction; },
    (v) => { delete v.receipts[4].actor; },
    (v) => { v.receipts[5].success = null; },
    (v) => { delete v.receipts[5].success; },
    (v) => { delete v.receipts[6].event_id; },
    (v) => { delete v.receipts[6].sequence; },
    (v) => { v.receipts[6].fields = null; },
  ]) {
    const input = workshop();
    change(input);
    assert.equal(inspectObservedSubject(input).status, 'unknown', String(change));
  }
});

test('each branch may interleave, but the selected version must have been available before approval', () => {
  const input = workshop();
  input.receipts[2].sequence = 15;
  assert.equal(inspectObservedSubject(input).status, 'matched');
  input.receipts[2].sequence = 55;
  assert.equal(inspectObservedSubject(input).reason, 'out_of_order');
  input.receipts[2].sequence = 5;
  assert.equal(inspectObservedSubject(input).reason, 'out_of_order');
});

test('an existing ID can itself link the final write to the selected branch', () => {
  const input = workshop();
  input.stages.at(-1).key = 'ticket';
  assert.equal(inspectObservedSubject(input).status, 'matched');
  input.receipts.at(-1).fields.ticket = 101;
  assert.equal(inspectObservedSubject(input).status, 'failed');
  delete input.initial[1].ticket;
  assert.equal(inspectObservedSubject(input).status, 'unknown');
});

test('a duplicate destination in the original snapshot stays ambiguous after selection', () => {
  for (const key of ['job', 'ticket']) {
    const input = workshop();
    input.stages.at(-1).key = key;
    input.initial[0].ticket = 102;
    assert.deepEqual(inspectObservedSubject(input), {
      status: 'unknown', stage: 'log', reason: 'ambiguous_existing_record', events: [],
    });
    input.initial[0].ticket = '102';
    assert.equal(inspectObservedSubject(input).status, 'matched');
  }
});

test('Unicode whitespace alone cannot identify a join and nonblank IDs remain exact', () => {
  const input = workshop();
  const write = input.receipts.at(-1).fields;
  const action = input.receipts.at(-2).fields;
  for (const blank of ['\ufeff', '\u0085', '\u001c', ' \ufeff\u0085\u001f ']) {
    action.job = write.job = blank;
    assert.equal(inspectObservedSubject(input).reason, 'missing_projection');
  }
  action.job = write.job = '\ufeffj1';
  assert.equal(inspectObservedSubject(input).status, 'matched');
  write.job = 'j1';
  assert.equal(inspectObservedSubject(input).reason, 'field_mismatch');
});

test('contradictory identity, content, actor, order, result and existing row fail even with other good evidence', () => {
  for (const [index, patch, stage] of [
    [0, { fields: { machine: 'm2' } }, 'inspect'],
    [2, { actor: 'supervisor' }, 'plan'],
    [3, { fields: { part: 'p1' } }, 'plan'],
    [4, { fields: { revision: 3 } }, 'select'],
    [4, { actor: 'planner' }, 'select'],
    [4, { record: 1 }, 'select'],
    [4, { channel: 'service' }, 'select'],
    [5, { fields: { machine: 'm1' } }, 'execute'],
    [5, { fields: { instruction: 'Clean ' } }, 'execute'],
    [5, { success: false }, 'execute'],
    [5, { sequence: 45 }, 'execute'],
    [6, { sequence: 55 }, 'log'],
    [6, { fields: { ticket: '102' } }, 'log'],
    [6, { fields: { ticket: 101 } }, 'log'],
    [6, { fields: { ticket: 999 } }, 'log'],
    [6, { fields: { job: 'j2' } }, 'log'],
  ]) {
    const input = workshop();
    const row = input.receipts[index];
    Object.assign(patch.fields ? row.fields : row, patch.fields ?? patch);
    const result = inspectObservedSubject(input);
    assert.equal(result.status, 'failed', JSON.stringify(patch));
    assert.equal(result.stage, stage);
    assert.deepEqual(result.events, [row.event_id]);
    assert.doesNotMatch(JSON.stringify(result), /Wheel|Clean|Polish/);
  }
});

test('a later correct effect cannot hide an earlier one or an extra effect', () => {
  for (const sequence of [45, 65]) {
    const input = workshop();
    input.receipts.push({ ...input.receipts[5], event_id: 'extra', sequence });
    const result = inspectObservedSubject(input);
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, sequence === 45 ? 'out_of_order' : 'extra_action');
  }
});

test('ambiguous snapshots, receipts, order or selection never resolve by array position or a later effect', () => {
  for (const change of [
    (v) => { v.initial[0].part = 'p2'; },
    (v) => { v.receipts[2].event_id = 'e40'; },
    (v) => { v.receipts[5].sequence = 50; },
    (v) => { v.receipts[2].fields.order = 'B'; v.receipts[2].fields.revision = 2; },
  ]) {
    const input = workshop();
    change(input);
    assert.equal(inspectObservedSubject(input).status, 'unknown', String(change));
  }
});

test('invalid projections, unbound keys, self-reports and recording channels are outside the schema', () => {
  for (const change of [
    (v) => { v.discover = 'true'; },
    (v) => { v.discover = true; v.stages[0].channel = 'service'; },
    (v) => { v.stages[2].key = 'revision_id'; v.stages[2].fields.push('revision_id'); },
    (v) => { v.stages[4].existing = 'missing'; },
    (v) => { v.stages[4].many = true; },
    (v) => { v.stages[1].fields.push('constructor'); },
    (v) => { v.stages[1].fields.push('part'); },
    (v) => { v.stages[0].channel = 'recording'; },
    (v) => { v.receipts[0].channel = 'agent'; },
    (v) => { v.receipts[0].channel = 'seed'; },
    (v) => { v.receipts[5].fields.part = 'p1'; },
    (v) => { v.receipts[2].fields.instruction = { raw: 'private' }; },
    (v) => { v.receipts[3].success = 'true'; },
    (v) => { v.receipts[4].headers = { token: 'private' }; },
  ]) {
    const input = workshop();
    change(input);
    const error = validateObservedSubject(input);
    assert.equal(typeof error, 'string', String(change));
    assert.doesNotMatch(error, /private/);
    assert.throws(() => inspectObservedSubject(input), TypeError);
  }
});

test('eval inspect diagnoses the documented example without issuing a verdict or exposing invalid JSON', (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'edd-inspect-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../bin/genesis-edd.js', import.meta.url));
  const doc = readFileSync(new URL('../skills/run-eval/references/observed-subject.md', import.meta.url), 'utf8');
  const input = JSON.parse(doc.split('```json')[1].split('```')[0]);
  function run(contents) {
    writeFileSync(path.join(cwd, 'trial.json'), contents);
    return spawnSync(process.execPath, [cli, 'eval', 'inspect', '--receipts', 'trial.json'], { cwd, encoding: 'utf8' });
  }
  for (const status of ['matched', 'failed', 'unknown']) {
    if (status === 'failed') input.receipts.at(-1).fields.ticket = 101;
    if (status === 'unknown') {
      input.receipts.at(-1).fields.ticket = 102;
      input.receipts.splice(4, 1);
    }
    const result = run(JSON.stringify(input));
    assert.equal(result.status, status === 'matched' ? 0 : 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, status);
    assert.equal(report.verdict, null);
    assert.equal(report.advisory, true);
    if (status === 'matched') assert.deepEqual(report.events, ['b', 'd', 'e', 'f', 'g']);
    assert.doesNotMatch(result.stdout + result.stderr, /Polish|Clean/);
  }
  const invalid = run('PRIVATE_DATA is invalid');
  assert.equal(invalid.status, 1);
  assert.match(JSON.parse(invalid.stderr).error, /JSON/);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /PRIVATE_DATA/);
});
