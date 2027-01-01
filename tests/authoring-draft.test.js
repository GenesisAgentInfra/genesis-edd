import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { designJourney, eddDirectory, kitDirectory, newEval } from '../src/eval.js';
import { ROOT, initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';

const change = 'compare-trains';
const spec = `---
genesis_spec: 1
revision: 1
sources:
  rider:
    kind: user
    ref: "test:rider"
    quote: "Compare the current and archived timetables, then save the earlier train for me."
requirements:
  REQ-compare:
    source: rider
    state: explicit
open_questions: []
---

# Rail timetables

## Purpose

Compare two public timetables and retain the earlier train for the rider.

## ADDED Requirements

### Requirement: REQ-compare Compare departures

The assistant MUST compare departure times and save the earlier train.

#### Scenario: Compare the departures

- **PATH** success
- **WHEN** The rider asks which train departs earlier
- **THEN** Both timetable pages are visible
- **EVIDENCE** human browser timetable archive
- **AND** The response identifies the earlier train
- **EVIDENCE** reply train.id

#### Scenario: Save the train

- **PATH** success
- **WHEN** The rider asks to save that train
- **THEN** The timetable account contains that train
- **EVIDENCE** timetable

#### Scenario: No results

- **PATH** branch
- **WHEN** Neither timetable lists a train
- **THEN** The response explains the absence
- **EVIDENCE** reply
`;

const page = { service: 'timetable', interface: 'browser', route: 'GET /departures' };
const archive = { ...page, service: 'archive' };
const api = { service: 'timetable', route: 'POST /saved', evidence: 'requests' };
const site = { path: '/departures', headers_out: { 'Content-Type': 'text/html' }, body: '<main>Rail</main>' };
const service = { routes: [{ path: '/departures', body: { train: 'P3' } }, { method: 'POST', path: '/saved' }] };
const origin = 'https://rail.example';
const journey = {
  instruction: 'Compare trains\nSave that train', world: 'P3 departs before R2', expected: 'P3 is saved',
  desktop: true, services: ['timetable', 'archive'],
  stages: [
    { record: 1, covers: ['compare-s1'], needs: [page, archive] },
    { record: 2, covers: ['compare-s2'], needs: [api] },
  ],
};

function setup(t, draft = false) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-design-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, change);
  const input = path.join(repo, 'openspec/changes', change, 'specs/rail/spec.md');
  mkdirSync(path.dirname(input), { recursive: true });
  writeFileSync(input, spec);
  const sha = draft ? null : exportSpec(repo, change).id;
  const root = eddDirectory(repo, change);
  const kit = kitDirectory(repo);
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  mkdirSync(path.join(kit, 'standins'), { recursive: true });
  const install = (name, config) => json(path.join(kit, 'standins', name + '.json'), config);
  const harness = (settings = {}) => json(path.join(kit, 'harness.json'),
    { stdin_mode: 'lines', instruction_line: '^(Compare|Save) ', ...settings });
  install('timetable', service);
  harness();
  const caseFile = path.join(repo, 'case.json');
  const design = (value, options = {}) => {
    json(caseFile, value);
    return designJourney(repo, change, { caseFile, ...options });
  };
  return { repo, root, sha, input, harness, install, design, file: path.join(root, 'design.json') };
}

test('a missing site and a JSON API allow a complete design, never a package or a recorded judgment', (t) => {
  const { repo, root, sha, install, design, file } = setup(t);
  const brief = designJourney(repo, change);
  assert.equal(brief.spec, sha);
  assert.equal(brief.status, 'environment_pending');
  assert.equal(brief.scenario_scope.independent_command, undefined);
  assert.equal(brief.scenario_scope.branches, 1);
  assert.match(brief.next, /eval design .*--case-file/);
  assert.deepEqual(brief.missing_browser_pages, [page, archive].map(({ service }) => ({ scenario: 'compare-s1', service })));
  assert.throws(() => designJourney(repo, change, { write: true }), /--case-file/);
  const sketch = design(journey);
  assert.equal(sketch.executable, false);
  assert.equal(sketch.spec, sha);
  assert.equal(sketch.records, 2);
  assert.deepEqual(sketch.journey_case, journey);
  assert.deepEqual(sketch.success_path, brief.success_path);
  assert.deepEqual(sketch.environment.gaps.map(({ scenario, service }) => ({ scenario, service })), brief.missing_browser_pages);
  assert.deepEqual(sketch.journey[0].manual.map((row) => row.then), ['Both timetable pages are visible']);
  assert.deepEqual(sketch.checks.map((row) => row.evidence), ['reply', 'timetable']);
  assert.deepEqual(sketch.checks[0].reply_fields, ['train.id']);
  assert.deepEqual(sketch.out_of_scope.map((s) => s.name), ['No results']);
  assert.deepEqual(sketch.evidence_plan, [
    { scenario: 'compare-s1', line: 1, record: 1, source: 'human', desktop: true, targets: [page, archive], outstanding: 'manual_review' },
    { scenario: 'compare-s1', line: 2, record: 1, source: 'reply', reply_fields: ['train.id'], outstanding: 'rule_and_proof' },
    { scenario: 'compare-s2', line: 1, record: 2, source: 'timetable', targets: [api], outstanding: 'rule_and_proof' },
  ]);
  assert.equal(existsSync(file), false);
  const written = design(journey, { write: true });
  assert.equal(written.file, file);
  assert.match(written.next, /edd eval environment compare-trains\./);
  const cli = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', 'design', change,
    '--case-file', file, '--repo', repo], { env: { ...process.env, GENESIS_EDD_SKIP_MAP: '1' } }));
  assert.deepEqual(cli, sketch);
  assert.deepEqual(readJSON(file), { ...sketch, next: written.next });
  assert.deepEqual(readdirSync(root), ['design.json']);
  const bind = (options = {}) => newEval(repo, change, { journey: true, caseFile: file, ...options });
  assert.equal(bind({ preflight: true }).preflight.status, 'blocked');
  assert.throws(() => bind(), { code: 'CAPABILITY_UNAVAILABLE' });
  assert.deepEqual(readdirSync(root), ['design.json']);
  install('timetable', { routes: [site, service.routes[1]] });
  install('archive', { routes: [site] });
  const updated = designJourney(repo, change, { caseFile: file, write: true });
  assert.equal(updated.status, 'design');
  assert.equal(updated.executable, false);
  assert.deepEqual(updated.environment.gaps, []);
  assert.deepEqual(bind().created, ['journey']);
  const checks = readJSON(path.join(root, 'evals/journey/tests/checks.json'));
  assert.equal(Object.hasOwn(checks, 'evidence_plan'), false);
  for (const key of ['journey', 'out_of_scope', 'checks']) assert.deepEqual(checks[key], sketch[key]);
});

test('evidence targets are recomputed for older or edited designs without inventing observations', (t) => {
  const { repo, input, design, install, file } = setup(t, true);
  writeFileSync(input, spec.replace('- **EVIDENCE** reply train.id', [
    '- **EVIDENCE** reply',
    '- **AND** The explanation is easy to follow',
    '- **EVIDENCE** human',
    '- **AND** The comparison includes a departure time',
  ].join('\n')));
  exportSpec(repo, change);
  const value = structuredClone(journey);
  value.stages[1].needs = [{ service: 'timetable', interface: 'http' }];
  const { evidence_plan } = design(value, { write: true });
  assert.deepEqual(evidence_plan.slice(1), [
    { scenario: 'compare-s1', line: 2, record: 1, source: 'reply', reply_fields: [], outstanding: 'rule_and_proof' },
    { scenario: 'compare-s1', line: 3, record: 1, source: 'human', outstanding: 'manual_review' },
    { scenario: 'compare-s1', line: 4, record: 1, source: null, outstanding: 'source_rule_and_proof' },
    { scenario: 'compare-s2', line: 1, record: 2, source: 'timetable', targets: [], outstanding: 'target_rule_and_proof' },
  ]);
  const saved = readJSON(file);
  delete saved.evidence_plan;
  const expectedScope = saved.scenario_scope;
  delete saved.scenario_scope; // Earlier designs did not include a coverage summary.
  writeFileSync(file, JSON.stringify(saved));
  const reload = () => designJourney(repo, change, { caseFile: file, write: true });
  const restored = reload();
  assert.deepEqual(restored.evidence_plan, evidence_plan);
  assert.deepEqual(restored.scenario_scope, expectedScope);
  assert.equal(restored.scenario_scope.branches, 1);
  const collection = { service: 'timetable', collection: 'saved', evidence: 'state' };
  install('timetable', { ...service, collections: { saved: [] } });
  saved.journey_case.stages[1].needs = [collection];
  writeFileSync(file, JSON.stringify({ ...saved, evidence_plan: [{ verdict: 'pass' }] }));
  assert.throws(() => newEval(repo, change, { journey: true, caseFile: file }), { code: 'CAPABILITY_UNAVAILABLE' });
  assert.deepEqual(reload().evidence_plan.at(-1), {
    scenario: 'compare-s2', line: 1, record: 2, source: 'timetable', targets: [collection], outstanding: 'rule_and_proof',
  });
  assert.doesNotMatch(JSON.stringify(readJSON(file).evidence_plan), /verdict/);
});

const openSpec = spec.replace('- **EVIDENCE** reply train.id', [
  '- **AND** The earlier departure is highlighted',
  '- **AND** The explanation reads naturally',
  '- **AND** The comparison completes within the time limit',
].join('\n')).replace('- **EVIDENCE** timetable\n', '');
const proposals = [
  { scenario: 'compare-s1', line: 2, source: 'reply', observe: 'Compare the returned train ID with the earlier departure.' },
  { scenario: 'compare-s1', line: 3, source: 'desktop', observe: 'Look for the highlight on that departure.' },
  { scenario: 'compare-s1', line: 4, source: 'human', observe: 'Read the explanation for clarity.' },
  { scenario: 'compare-s1', line: 5, source: 'runner', observe: 'Compare elapsed time with the limit.' },
  { scenario: 'compare-s2', line: 1, source: 'timetable', observe: 'Compare the saved ID to the train in the earlier reply.' },
];

test('author proposals fill unmarked lines in the design only and never relax package checks', (t) => {
  const { repo, input, root, design, install, file } = setup(t, true);
  writeFileSync(input, openSpec);
  exportSpec(repo, change);
  const before = design(journey);
  assert.equal(before.success_path[1].evidence, undefined);
  const manual = { ...proposals.at(-1), source: 'human', observe: 'Inspect the saved train in the rider account.' };
  assert.deepEqual(design({ ...journey, evidence_proposals: [manual] }).evidence_plan.at(-1),
    { ...manual, proposed: true, record: 2, outstanding: 'manual_review' });
  const result = design({ ...journey, evidence_proposals: proposals }, { write: true });
  const saved = readJSON(file);
  assert.deepEqual(saved.evidence_proposals, proposals);
  assert.deepEqual(saved.journey_case, journey);
  assert.deepEqual(saved.checks, before.checks);
  assert.deepEqual(saved.journey, before.journey);
  assert.deepEqual(saved.evidence_plan[0], before.evidence_plan[0]);
  assert.deepEqual(saved.evidence_plan.slice(1), proposals.map((p, i) => ({
    ...p, proposed: true, record: i === 4 ? 2 : 1,
    outstanding: ['desktop', 'human'].includes(p.source) ? 'manual_review' : p.source === 'reply' ? 'target_rule_and_proof' : 'rule_and_proof',
    ...(i === 0 ? { reply_fields: [] } : i === 1 ? { desktop: true, targets: [page, archive] } : i === 4 ? { targets: [api] } : {}),
  })));
  const bind = (caseFile = file) => newEval(repo, change, { journey: true, caseFile });
  assert.throws(() => bind('case.json'), /eval design --write/);
  assert.throws(() => bind(), { code: 'CAPABILITY_UNAVAILABLE' });
  install('timetable', { routes: [site, service.routes[1]] });
  install('archive', { routes: [site] });
  writeFileSync(file, JSON.stringify({ ...saved, evidence_plan: [] }));
  assert.deepEqual(designJourney(repo, change, { caseFile: file }).evidence_plan, result.evidence_plan);
  assert.deepEqual(bind().created, ['journey']);
  const checks = readJSON(path.join(root, 'evals/journey/tests/checks.json'));
  assert.deepEqual(checks.checks, before.checks);
  assert.deepEqual(checks.journey, before.journey);
  assert.equal(JSON.stringify(checks).includes('evidence_proposals'), false);
});

test('proposed reply targets are distinct, safe paths and stay outside the frozen checks', (t) => {
  const { repo, input, design, file } = setup(t, true);
  writeFileSync(input, openSpec);
  exportSpec(repo, change);
  const [reply, desktop] = proposals;
  const propose = (entry) => design({ ...journey, evidence_proposals: [entry] }, { write: true });
  for (const reply_fields of [null, [], 'id', [1], [''], ['a', 'a'], ['train..id'], ['a b'], ['trains[0].id'],
    ['trains.*.id'], ['../id'], ['__proto__.id'], ['train.constructor.id'], ['train.prototype']]) {
    assert.throws(() => propose({ ...reply, reply_fields }), /reply_fields/);
  }
  const reply_fields = ['train.id', 'departures.0.stop_name'];
  assert.throws(() => propose({ ...desktop, reply_fields }), /reply_fields/);
  const before = design(journey);
  const plan = propose({ ...reply, reply_fields });
  assert.deepEqual(plan.checks, before.checks);
  assert.deepEqual(plan.success_path, before.success_path);
  assert.deepEqual(plan.journey_case, journey);
  const reload = () => designJourney(repo, change, { caseFile: file });
  assert.deepEqual(reload().evidence_plan[1], { ...reply, reply_fields, proposed: true, record: 1, outstanding: 'rule_and_proof' });
  const saved = readJSON(file);
  saved.evidence_proposals[0].reply_fields.push('train.id');
  writeFileSync(file, JSON.stringify(saved));
  assert.throws(reload, /reply_fields/);
});

test('proposals must belong to unmarked lines and match the stage again on every load', (t) => {
  const { repo, input, design, file } = setup(t, true);
  writeFileSync(input, openSpec);
  exportSpec(repo, change);
  const [reply, desktop] = proposals;
  for (const evidence_proposals of [null, {}, [null], [reply, reply], ...[
    { scenario: 'compare-s3', line: 1 }, { scenario: 'other' }, { line: 1 }, { line: 99 }, { line: '2' }, { line: 0 },
    { observe: ' ' }, { verdict: 'pass' }, { source: 'timetable' }, { source: 'archive' }, { source: 'unknown' },
  ].map((patch) => [{ ...reply, ...patch }])]) {
    assert.throws(() => design({ ...journey, evidence_proposals }, { write: true }), /evidence_proposals/);
    assert.equal(existsSync(file), false);
  }
  assert.throws(() => design({ ...journey, desktop: false, evidence_proposals: [desktop] }), /desktop recording/);
  design({ ...journey, evidence_proposals: proposals }, { write: true });
  const saved = readJSON(file);
  const reload = () => designJourney(repo, change, { caseFile: file });
  writeFileSync(file, JSON.stringify({ ...saved, evidence_proposals: [{ ...reply, source: 'timetable' }] }));
  assert.throws(reload, /on this stage/);
  assert.throws(() => newEval(repo, change, { journey: true, caseFile: file }), /on this stage/);
  writeFileSync(file, JSON.stringify(saved));
  writeFileSync(input, openSpec.replace('revision: 1', 'revision: 2').replace('earlier train', 'later train'));
  exportSpec(repo, change);
  assert.throws(reload, /different Spec/);
});

test('a live proposal keeps the same-name simulated API separate and never supplies access', (t) => {
  const { repo, harness, install, design, file } = setup(t);
  install('archive', { routes: [site] });
  const live = structuredClone(journey);
  live.stages[0].needs[0].origin = origin;
  const result = design(live, { write: true });
  assert.equal(result.environment.gaps.length, 1);
  assert.equal(result.environment.gaps[0].origin, origin);
  assert.deepEqual(result.dependencies.filter((d) => d.name.includes('timetable')), [
    { name: 'timetable', mode: 'simulated' },
    { name: 'browser:timetable ' + origin, mode: 'live', access: 'unverified', hosted: 'unsupported' },
  ]);
  const bind = () => newEval(repo, change, { journey: true, caseFile: file });
  assert.throws(bind, { code: 'CAPABILITY_UNAVAILABLE' });
  const wrong = structuredClone(live);
  wrong.stages[0].needs.push(api); // Legitimate simulated service, bound to the wrong record.
  wrong.stages[1].needs = [{ ...page, origin }];
  assert.throws(() => design(wrong), (err) => err.gaps.some((g) => g.service === 'timetable' && g.scenario === 'compare-s2'));
  const single = { ...live, instruction: 'Compare and save', stages: [{
    record: 1, covers: ['compare-s1', 'compare-s2'], needs: [...live.stages[0].needs, api],
  }] };
  const shared = design(single);
  assert.deepEqual(shared.environment.gaps.map((g) => g.scenario), ['compare-s1']);
  assert.deepEqual(shared.evidence_plan[0].targets, [{ ...page, origin }, archive]);
  assert.deepEqual(shared.evidence_plan[2].targets, [api]);
  const access = { via: 'test_account', side_effects: 'none' };
  harness({ live_browser: { timetable: { origin, access } } });
  const declared = designJourney(repo, change, { caseFile: file });
  assert.equal(declared.status, 'environment_pending');
  assert.match(declared.environment.gaps[0].reason, /unverified/);
  assert.deepEqual(bind().created, ['journey']);
});

test('deferring pages never defers malformed bindings, missing evidence, caller order or unsupported services', (t) => {
  const { design, file } = setup(t);
  const bad = (edit) => {
    const input = structuredClone(journey);
    edit(input, ...input.stages);
    assert.throws(() => design(input, { write: true }), /case-file|instruction_line|declared success path/);
    assert.equal(existsSync(file), false);
  };
  for (const route of [undefined, 'GET /*', 'GET /{id}', 'GET /a/../b', 'POST /departures', 'GET /x?q=private']) {
    bad((_, a) => { a.needs[0].route = route; });
  }
  for (const origin of ['http://rail.example', 'https://rail.example/route', 'https://reader:private@rail.example']) {
    bad((_, a) => { a.needs[0].origin = origin; });
  }
  bad((_, a) => { a.needs[0] = { ...page, origin, evidence: 'requests' }; });
  bad((_, a) => { a.needs[0].interface = 'http'; });
  bad((_, a) => { a.needs.pop(); });
  bad((_, a, b) => { b.needs.push(a.needs.pop()); });
  bad((_, a, b) => { b.covers = a.covers; });
  bad((_, a) => { a.covers.push('compare-s3'); });
  bad((_, a, b) => { b.record = 3; });
  bad((_, a, b) => { b.needs = [page]; });
  bad((_, a, b) => { b.needs[0].route = 'DELETE /saved'; });
  bad((_, a, b) => { delete b.record; b.after = 1; b.event = { service: 'timetable', name: 'confirm' }; });
  bad((value) => { value.stages.pop(); });
  bad((value) => { value.instruction += '\nSave another'; });
  bad((value) => { value.instruction = 'Other input\nSave that train'; });
  bad((value) => { value.desktop = false; });
  bad((value) => { value.receipts = { archive: ['body.train'] }; });
  bad((value) => { value.lookups = [{ record: 1, service: 'timetable', method: 'GET', target: '/departures' }]; });
  bad((value) => { value.services.pop(); });
  bad((value) => { value.world = ' '; });
  bad((value) => { value.checks = []; });
});

test('a saved draft is tied to the change and Spec, including its manual observations', (t) => {
  const { repo, input, design, file } = setup(t, true);
  assert.throws(() => design(journey), { code: 'SPEC_INPUT_BLOCKED' });
  const written = design(journey, { write: true, draft: true });
  assert.equal(written.draft, true);
  assert.match(written.next, /edd eval environment compare-trains --draft\./);
  assert.equal(exportSpec(repo, change).id, written.spec);
  const reuse = () => designJourney(repo, change, { caseFile: file });
  assert.equal(reuse().draft, false);
  const saved = readJSON(file);
  writeFileSync(file, JSON.stringify({ ...saved, change: 'other' }));
  assert.throws(reuse, /this change/);
  writeFileSync(file, JSON.stringify({ ...saved, checks: [] }));
  assert.throws(reuse, /checks or scenarios/);
  writeFileSync(file, JSON.stringify({ ...saved, journey: [] }));
  assert.throws(reuse, /checks or scenarios/);
  writeFileSync(file, JSON.stringify(saved));
  writeFileSync(input, spec.replace('revision: 1', 'revision: 2').replace('pages are visible', 'pages are readable'));
  exportSpec(repo, change);
  assert.throws(reuse, /different Spec/);
  assert.throws(() => newEval(repo, change, { journey: true, caseFile: file }), /different Spec/);
});

test('a design cannot overwrite unrelated files or follow symlinks', (t) => {
  const { repo, root, design, file } = setup(t);
  mkdirSync(root, { recursive: true });
  const save = () => design(journey, { write: true });
  const original = '{"note":"keep me"}';
  writeFileSync(file, original);
  assert.throws(save, /unrelated/);
  assert.equal(readFileSync(file, 'utf8'), original);
  rmSync(file);
  const other = path.join(repo, 'other.json');
  symlinkSync(other, file);
  assert.throws(save);
  assert.equal(existsSync(other), false);
  writeFileSync(other, original);
  assert.throws(save, /symlink/);
  assert.equal(readFileSync(other, 'utf8'), original);
});
