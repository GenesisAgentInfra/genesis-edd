import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkStages, designStages, instructionSlotGaps } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { inputBindingPlan } from '../src/input-bindings.js';

const slots = (gaps) => gaps.filter((v) => v.slot).map(({ slot, locations }) => [slot, locations]);

test('decoded JSON whitespace, escaped braces and dynamic keys cannot hide slots', () => {
  const json = '{"\\u007b\\u007b\\towner\\r}}":[{"text":"private {{\\nitem\\n}} {{item}}"}]}';
  const gaps = instructionSlotGaps(json);
  assert.deepEqual(slots(gaps), [['owner', ['input 1']], ['item', ['input 1']]]);
  assert.ok(gaps.every((g) => g.reason && !JSON.stringify(g).includes('private')));
  assert.deepEqual(slots(instructionSlotGaps(JSON.stringify(JSON.parse(json), null, 2))), slots(gaps));
  assert.deepEqual(instructionSlotGaps('{"title":"{book}","delivery":false,"priority":3}'), []);
});

test('legacy text and JSON lines are scanned even without a declared adapter mode', () => {
  const text = 'Read {{topic}}\n\n{"item":"\\u007b\\u007b\\titem}}"}\n{"subject":"{{topic}}"}\n';
  assert.deepEqual(slots(instructionSlotGaps(text)), [['topic', ['input 1']], ['item', ['input 1']]]);
  assert.deepEqual(slots(instructionSlotGaps(text, true)), [
    ['topic', ['input 1', 'input 3']], ['item', ['input 2']],
  ]);
  // A verbatim adapter can still receive text discarded by JSON.parse.
  assert.deepEqual(slots(instructionSlotGaps('{"x":"{{raw}}","x":"literal"}')), [['raw', ['input 1']]]);
});

test('declaring an escaped slot cannot make either backend ready to execute it', (t) => {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'edd-inputs-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const origin = 'https://library.example';
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({
    stdin_mode: 'lines', browser_transport: 'genesis-screen-v1',
    live_browser: { library: { origin, access: { via: 'test_account', side_effects: 'none' } } },
  }));
  const scenarios = [{ case: 'select' }, { case: 'reserve' }];
  const page = { service: 'library', interface: 'browser', route: 'GET /books', origin };
  const journey = { desktop: true, services: [], stages: [
    { record: 1, covers: ['select'], needs: [page] }, { record: 2, covers: ['reserve'], needs: [] },
  ] };
  const binding = { record: 2, path: ['item'], field: 'item', type: 'string',
    from: { record: 1, channel: 'browser', source: 'library', action: 'GET /books' } };
  const check = () => checkStages(kit, scenarios, journey, localCatalog(kit), { status: 'available', services: {} });
  for (const space of ['\t', '\n', '\r']) {
    journey.instruction = '{"task":"select"}\n' + JSON.stringify({ item: '{{' + space + 'item' + space + '}}' });
    const design = designStages(kit, scenarios, journey);
    assert.deepEqual(slots(design.environment.gaps), [['item', ['input 2']]]);
    const plan = inputBindingPlan(journey, [binding], design.records, design.environment.gaps);
    assert.equal(plan[0].status, 'observation_required');
    const result = check();
    assert.deepEqual(slots(result.gaps), [['item', ['input 2']]]);
    assert.equal(result.local.status, 'blocked');
    assert.equal(result.cloud.status, 'blocked');
  }
  journey.instruction = '{"task":"select"}\n{"item":"B7"}';
  const concrete = check();
  assert.deepEqual(concrete.gaps, []);
  assert.equal(concrete.local.status, 'checked');
  assert.equal(concrete.cloud.status, 'checked');
});

test('lookup bodies retain slot detection for escaped keys and nested values', (t) => {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'edd-lookups-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  const journey = { instruction: 'Select', services: ['books'],
    stages: [{ record: 1, covers: ['select'], needs: [{ service: 'books', route: 'POST /search' }] }],
    lookups: [{ service: 'books', method: 'POST', target: '/search',
      body: { '{{\nfilter}}': ['{{\titem}}'] } }] };
  const local = { issues: [], services: { books: { kind: 'kit', routes: ['POST /search'] } } };
  const result = checkStages(kit, [{ case: 'select' }], journey, local, null);
  assert.deepEqual(slots(result.gaps), [['filter', ['lookups']], ['item', ['lookups']]]);
});
