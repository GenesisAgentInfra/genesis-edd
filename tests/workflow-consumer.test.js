import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { designJourney, eddDirectory, newEval, rebindEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';

const change = 'pick-book';
const spec = `---
genesis_spec: 2
revision: 1
sources:
  search: {kind: user, ref: "test/search", quote: "Find the available books."}
  pick: {kind: user, ref: "test/pick", quote: "Recommend the shortest one without duplicates."}
requirements:
  REQ-stage-find: {source: search, state: explicit}
  REQ-stage-pick: {source: pick, state: explicit}
open_questions: []
---
# Find a book

## Objective
Recommend the shortest available book.

## Initial State
- Two books are available

## Workflow
### Stage 1 [find] Find candidates
TRIGGER
The reader asks for a recommendation
PRODUCES candidates
EXPECTED
- The response lists both books
- **EVIDENCE** reply titles

### Stage 2 [pick] Select a book
TRIGGER
The list is complete
USES candidates
EXPECTED
- The recommendation identifies the shorter book
- **EVIDENCE** reply choice

## Constraints
- No title occurs twice in the list
- **EVIDENCE** reply titles
`;

const journey = {
  instruction: 'Recommend a short book', world: 'One novella and one long novel', expected: 'The novella is recommended',
  stages: ['stage-find-s1', 'stage-pick-s1'].map((id) => ({ record: 1, covers: [id], needs: [] })),
};
const write = (file, value) => writeFileSync(file, JSON.stringify(value));
function setup(t, source = spec) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-workflow-consumer-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, change);
  const input = path.join(repo, 'openspec/changes', change, 'specs/books/spec.md');
  mkdirSync(path.dirname(input), { recursive: true });
  writeFileSync(input, source);
  exportSpec(repo, change);
  const caseFile = path.join(repo, 'case.json');
  write(caseFile, journey);
  const root = eddDirectory(repo, change);
  const create = (options = {}) => newEval(repo, change, { journey: true, caseFile, ...options });
  return { repo, input, create, caseFile, checks: path.join(root, 'evals/journey/tests/checks.json') };
}

test('one invocation can exercise two distinct Workflow stages, with constraints across both', (t) => {
  const { repo, caseFile, create, checks } = setup(t);
  const brief = newEval(repo, change, { journey: true, caseBrief: true });
  assert.deepEqual(brief.workflow.stages.map((s) => s.requirement), brief.success_path.map((s) => s.requirement));
  assert.deepEqual(brief.workflow.constraints, ['No title occurs twice in the list']);
  assert.deepEqual(designJourney(repo, change).workflow, brief.workflow);
  const design = designJourney(repo, change, { caseFile, write: true });
  assert.equal(design.records, 1);
  assert.equal(design.journey.length, 2);
  assert.deepEqual(design.checks.map((c) => c.intent), ['REQ-stage-find', 'REQ-stage-pick', 'REQ-stage-pick']);
  assert.equal(design.checks.at(-1).then, brief.workflow.constraints[0]);
  assert.equal(design.evidence_plan.at(-1).scope, 'workflow');
  assert.deepEqual(design.evidence_plan.at(-1).records, [1]);
  const saved = readJSON(design.file);
  assert.deepEqual(saved.workflow, brief.workflow);
  for (const workflow of [undefined, { ...saved.workflow, constraints: [] }]) {
    write(design.file, { ...saved, workflow });
    assert.throws(() => create({ caseFile: design.file }), /differ from the Spec/);
  }
  write(design.file, saved);
  const { preflight } = create({ caseFile: design.file, preflight: true });
  assert.equal(preflight.status, 'checked');
  assert.equal(preflight.stages, 2);
  assert.equal(existsSync(checks), false);
  assert.deepEqual(create({ caseFile: design.file }).created, ['journey']);
  assert.deepEqual(create().kept, ['journey']);
  assert.deepEqual(readJSON(checks).journey_case.stages, journey.stages);
  const plan = planEval(repo, change, { groupSize: 1 });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.groups.length, 2);
  assert.equal(plan.briefs.length, 4);
  for (const brief of plan.briefs) {
    const text = readFileSync(path.join(repo, brief), 'utf8');
    assert.match(text, /Two books are available[\s\S]+Stage 1 \[find\][\s\S]+PRODUCES candidates[\s\S]+Stage 2 \[pick\]/);
    assert.match(text, /TRIGGER The list is complete\nUSES candidates/);
    assert.match(text, /No title occurs twice in the list/);
  }
  assert.equal(readFileSync(path.join(path.dirname(checks), '../instruction.md'), 'utf8'), journey.instruction + '\n');
});

test('Workflow creation, preflight and design reject missing, merged and reordered bindings', (t) => {
  const { repo, create, caseFile, checks } = setup(t);
  for (const options of [{}, { journey: true }, { traceInput: '/evidence/transcript' }]) {
    assert.throws(() => newEval(repo, change, options), /Workflow.*--journey/);
  }
  const [first, second] = journey.stages;
  for (const stages of [undefined, [first], [second, first], [{ ...first, covers: [...first.covers, ...second.covers] }]]) {
    write(caseFile, { ...journey, stages });
    const { preflight } = create({ preflight: true });
    assert.equal(preflight.status, 'blocked');
    assert.equal(preflight.local.status, 'blocked');
    assert.ok(preflight.gaps.some((g) => /Workflow/.test(g.reason)));
    assert.throws(() => create(), { code: 'CAPABILITY_UNAVAILABLE' });
    assert.throws(() => designJourney(repo, change, { caseFile, write: true }), { code: 'CAPABILITY_UNAVAILABLE' });
    assert.equal(existsSync(checks), false);
  }
});

test('edits to either journey list cannot bypass the Workflow through an old package', (t) => {
  const { repo, input, create, caseFile, checks } = setup(t);
  create();
  const saved = readJSON(checks);
  write(caseFile, { ...journey, stages: undefined });
  assert.throws(() => create(), { code: 'CAPABILITY_UNAVAILABLE' });
  write(caseFile, journey);
  for (const mutate of [
    (c) => { c.schema_version = '1.1'; },
    (c) => c.journey.reverse(),
    (c) => c.out_of_scope.push({ ...c.journey.pop(), reason: 'branch' }),
    (c) => c.journey_case.stages.reverse(),
    (c) => { delete c.capability_version; delete c.journey_case.stages; },
    (c) => { delete c.capability_version; delete c.journey_case; },
  ]) {
    const edited = structuredClone(saved);
    mutate(edited);
    write(checks, edited);
    assert.throws(() => create(), /Workflow/);
    assert.ok(planEval(repo, change).errors.some((error) => /Workflow/.test(error)));
    assert.ok(validateEval(repo, change).gaps.some((gap) => /Workflow/.test(gap.message)));
    assert.equal(rebindEval(repo, change).stale.length, 1);
  }
  write(checks, saved);
  const extra = path.join(path.dirname(checks), '../../extra/tests');
  mkdirSync(extra, { recursive: true });
  write(path.join(extra, 'checks.json'), saved);
  assert.throws(() => create(), /extra.*Workflow/);
  assert.ok(planEval(repo, change).errors.some((error) => /one shared package/.test(error)));
  assert.ok(validateEval(repo, change).gaps.some((gap) => /extra.*Workflow/.test(gap.message)));
  rmSync(path.dirname(extra), { recursive: true });
  writeFileSync(input, spec.replace('PRODUCES candidates', 'PRODUCES shortlist').replace('USES candidates', 'USES shortlist'));
  exportSpec(repo, change);
  assert.throws(() => create(), /Stale Workflow/);
  assert.ok(planEval(repo, change).errors.some((text) => text.includes('Stale Workflow')));
  assert.deepEqual(rebindEval(repo, change).stale[0].reasons, ['the frozen Workflow has changed']);
});

test('constraints can observe an earlier service across records and repeated outcomes stay separate', (t) => {
  const { repo, input, caseFile } = setup(t);
  writeFileSync(input, spec.replace('The recommendation identifies the shorter book', 'The response lists both books')
    .replace('No title occurs twice in the list\n- **EVIDENCE** reply titles', 'No early notifications\n- **EVIDENCE** slack'));
  exportSpec(repo, change);
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  write(path.join(kit, 'harness.json'), { stdin_mode: 'lines' });
  const entry = { service: 'slack', route: 'POST /chat.postMessage', evidence: 'requests' };
  const stages = [{ ...journey.stages[0], needs: [entry] }, { ...journey.stages[1], record: 2 }];
  write(caseFile, { ...journey, services: ['slack'], instruction: 'List titles\nChoose one', stages });
  const design = designJourney(repo, change, { caseFile });
  assert.equal(new Set(design.checks.map((c) => c.then)).size, 3);
  assert.deepEqual(design.evidence_plan.slice(0, 2).map((row) => row.record), [1, 2]);
  const constraint = design.evidence_plan.at(-1);
  assert.equal(constraint.scope, 'workflow');
  assert.deepEqual(constraint.records, [1, 2]);
  assert.deepEqual(constraint.targets, [entry]);
});

test('a proposed source can use a previous stage only for whole-workflow constraints', (t) => {
  const { repo, input, caseFile } = setup(t);
  writeFileSync(input, spec.replace('- **EVIDENCE** reply choice\n', '')
    .replace('No title occurs twice in the list\n- **EVIDENCE** reply titles', 'No early notifications'));
  exportSpec(repo, change);
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  write(path.join(kit, 'harness.json'), { stdin_mode: 'lines' });
  const entry = { service: 'slack', route: 'POST /chat.postMessage', evidence: 'requests' };
  const stages = [{ ...journey.stages[0], needs: [entry] }, { ...journey.stages[1], record: 2 }];
  function propose(line, source) {
    write(caseFile, { ...journey, services: ['slack'], instruction: 'List titles\nChoose one', stages,
      evidence_proposals: [{ scenario: 'stage-pick-s1', line, source, observe: 'Check the entire request log.' }] });
    return designJourney(repo, change, { caseFile, write: true });
  }
  assert.throws(() => propose(1, 'slack'), /needs a service route/);
  assert.throws(() => propose(2, 'unknown'), /needs a service route/);
  const saved = propose(2, 'slack');
  const reviewed = designJourney(repo, change, { caseFile: saved.file });
  const constraint = reviewed.evidence_plan.at(-1);
  assert.equal(constraint.proposed, true);
  assert.equal(constraint.scope, 'workflow');
  assert.deepEqual(constraint.records, [1, 2]);
  assert.deepEqual(constraint.targets, [entry]);
});

test('a Workflow checks its frozen evidence even if the rule and the declared fields change together', (t) => {
  const { repo, create, checks } = setup(t);
  create();
  const saved = readJSON(checks);
  for (const mutate of [
    (c) => { c.checks[0].reply_fields = ['unrelated']; c.checks[0].rule = { type: 'reply', where: { 'stdout.json.unrelated': true } }; },
    (c) => { delete c.checks[1].reply_fields; },
    (c) => { c.checks[2].evidence = 'other'; delete c.checks[2].reply_fields; },
    (c) => { const a = c.checks[0]; a.then_group = [a.then]; delete a.then; a.reply_fields = ['other']; },
  ]) {
    const edited = structuredClone(saved);
    mutate(edited);
    write(checks, edited);
    assert.throws(() => create(), /Workflow.*frozen/);
    assert.ok(planEval(repo, change).errors.some((error) => /Workflow.*frozen/.test(error)));
    assert.ok(validateEval(repo, change).gaps.some((gap) => /Workflow.*frozen/.test(gap.message)));
    assert.equal(rebindEval(repo, change).stale.length, 1);
  }
});

test('a Workflow keeps the shared input when Harbor declares its own step instructions', (t) => {
  const { repo, create, checks } = setup(t);
  create();
  const directory = path.dirname(path.dirname(checks));
  const task = path.join(directory, 'task.toml');
  const original = readFileSync(task, 'utf8');
  for (const name of ['one', 'two']) {
    const folder = path.join(directory, 'steps', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'instruction.md'), 'Run a different task\n');
  }
  for (const body of [original, original + '\n[[steps]]\nname = "one"\n[[steps]]\nname = "two"\n']) {
    writeFileSync(task, body);
    assert.throws(() => create(), /Workflow.*Harbor steps/);
    assert.ok(planEval(repo, change).errors.some((error) => /Workflow.*Harbor steps/.test(error)));
    assert.ok(validateEval(repo, change).gaps.some((gap) => /Workflow.*Harbor steps/.test(gap.message)));
    assert.equal(rebindEval(repo, change).stale.length, 1);
  }
});

test('a frozen Workflow can have distinct triggers, projected outcomes and mandatory cross-case constraints', (t) => {
  const { repo, input, create, caseFile, checks } = setup(t);
  const specDigest = designJourney(repo, change, { caseFile }).spec;
  const matrix = { scenario_version: 1, spec: specDigest, scenarios: [
    { id: 'find-only', trigger: 'Only the lookup is requested', outcomes: { find: [1] }, case_file: 'lookup.json' },
    { id: 'choose', trigger: 'The reader asks for a recommendation', outcomes: { pick: [1] }, case_file: 'choice.json' },
  ] };
  write(path.join(repo, 'lookup.json'), { ...journey, instruction: 'List books', expected: 'The list is returned' });
  write(path.join(repo, 'choice.json'), journey);
  write(caseFile, matrix);
  assert.throws(() => create({ preflight: true }), /uses candidates/);
  matrix.scenarios[1].outcomes.find = [1];
  const root = path.resolve(checks, '../../..');
  write(caseFile, matrix);
  const preview = create({ preflight: true });
  assert.equal(preview.preflight.status, 'checked', JSON.stringify(preview));
  assert.equal(existsSync(path.join(root, 'journey-choose')), false);
  assert.deepEqual(create().created, ['journey-find-only', 'journey-choose']);
  assert.throws(() => create(), /Preserve existing/);
  const file = (id) => path.join(root, 'journey-' + id, 'tests/checks.json');
  assert.deepEqual(readJSON(file('find-only')).checks.map((c) => c.reply_fields), [['titles'], ['titles']]);
  assert.deepEqual(readJSON(file('choose')).checks.map((c) => c.reply_fields), [['titles'], ['choice'], ['titles']]);
  const plan = planEval(repo, change);
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.groups.length, 2);
  const validated = validateEval(repo, change);
  assert.equal(validated.coverage?.lines.total, 3, JSON.stringify(validated.gaps).slice(0,1200));
  assert.equal(validated.coverage.lines.uncovered, 0);
  assert.equal(validated.then_lines.length, 5);
  assert.equal(readFileSync(input, 'utf8'), spec);
  assert.equal(readJSON(file('choose')).spec_ref.sha256, specDigest);
  rmSync(path.dirname(path.dirname(file('choose'))), { recursive: true });
  assert.ok(validateEval(repo, change).gaps.some((g) => g.code === 'scenario_set_invalid'));
  assert.match(planEval(repo, change).errors[0], /missing or extra/);
});

test('scenario sets cannot drop an outcome or change the Spec digest', (t) => {
  const { repo, caseFile, create } = setup(t);
  const digest = designJourney(repo, change, { caseFile }).spec;
  const scenarios = ['first', 'second'].map((id) => ({ id, trigger: id, outcomes: { find: [1] } }));
  write(caseFile, { scenario_version: 1, spec: digest, scenarios });
  assert.throws(() => create(), /uncovered outcomes: pick:1/);
  write(caseFile, { scenario_version: 1, spec: 'stale', scenarios });
  assert.throws(() => create(), /current Workflow Spec digest/);
});

test('one send stage: success and timeout split without dropping any of 28 frozen acceptance lines', (t) => {
  const common = Array.from({ length: 25 }, (_, i) => `- Preserve draft field ${i+1}\n- **EVIDENCE** reply field${i+1}`);
  const source = `---
genesis_spec: 2
revision: 1
sources:
  mail: {kind: user, ref: "test/mail", quote: "Send an approved campaign and keep the draft when delivery times out."}
requirements:
  REQ-stage-send: {source: mail, state: explicit}
open_questions: []
---
# Send an approved campaign

## Objective
Send the approved campaign.

## Initial State
- The draft is approved

## Workflow
### Stage 1 [send] Send campaign
TRIGGER
The user sends the approved campaign
EXPECTED
- Return a delivery receipt on success
- **EVIDENCE** reply receipt
- Keep the draft pending on a timeout
- **EVIDENCE** reply pending
${common.join('\n')}

## Constraints
- Keep the original recipient
- **EVIDENCE** reply recipient
`;
  const { repo, input, caseFile, create, checks } = setup(t, source);
  const brief = newEval(repo, change, { journey: true, caseBrief: true });
  const shared = Array.from({ length: 25 }, (_, i) => i + 3);
  const scenarios = ['delivered', 'timeout'].map((id, i) => {
    const case_file = id + '.json';
    write(path.join(repo, case_file), { instruction: '{"action":"send"}', world: `Mail provider: ${id}`,
      expected: i ? 'Draft remains pending' : 'Sent with a receipt', stages: [{ record: 1, covers: ['stage-send-s1'], needs: [] }] });
    return { id, trigger: `Mail provider: ${id}`, outcomes: { send: [i+1, ...shared] }, case_file };
  });
  write(caseFile, { scenario_version: 1, spec: brief.spec, scenarios });
  assert.equal(create({ preflight: true }).preflight.status, 'checked');
  assert.equal(create().created.length, 2);
  assert.deepEqual(planEval(repo, change).errors, []);
  assert.equal(rebindEval(repo, change).stale.length, 0);
  const result = validateEval(repo, change);
  assert.equal(result.coverage.lines.total, 28);
  assert.equal(result.coverage.lines.uncovered, 0);
  assert.equal(result.then_lines.length, 54);
  assert.equal(readFileSync(input, 'utf8'), source);
  const file = (id) => path.resolve(checks, '../../../journey-' + id, 'tests/checks.json');
  const delivered = readJSON(file('delivered'));
  const timeout = readJSON(file('timeout'));
  assert.deepEqual(delivered.checks[0].reply_fields, ['receipt']);
  assert.deepEqual(timeout.checks[0].reply_fields, ['pending']);
  assert.deepEqual(timeout.checks.at(-1).reply_fields, ['recipient']);
  const shortened = structuredClone(timeout);
  shortened.checks.pop();
  write(file('timeout'), shortened);
  const incomplete = validateEval(repo, change);
  assert.equal(incomplete.coverage.lines.uncovered, 1);
  assert.ok(incomplete.gaps.some((g) => g.code === 'then_uncovered' && g.case === 'journey-timeout'));
  timeout.journey_case.world = delivered.journey_case.world;
  write(file('timeout'), timeout);
  assert.match(planEval(repo, change).errors[0], /distinct caller inputs/);
  assert.ok(validateEval(repo, change).gaps.some((g) => g.code === 'scenario_set_invalid'));
});

test('a short scenario rebinds across metadata edits but still checks the entire frozen Workflow', (t) => {
  const source = spec.replace('PRODUCES candidates\n', '').replace('USES candidates\n', '');
  const { repo, input, caseFile, create } = setup(t, source);
  const brief = newEval(repo, change, { journey: true, caseBrief: true });
  write(path.join(repo, 'lookup.json'), { ...journey, instruction: 'List books', expected: 'The list is returned' });
  write(path.join(repo, 'pick.json'), { ...journey, stages: journey.stages.slice(1) });
  write(caseFile, { scenario_version: 1, spec: brief.spec, scenarios: [
    { id: 'list', trigger: 'Just list titles', outcomes: { find: [1] }, case_file: 'lookup.json' },
    { id: 'pick', trigger: 'Choose from the titles supplied', outcomes: { pick: [1] }, case_file: 'pick.json' },
  ] });
  create();
  const revision = source.replace('revision: 1', 'revision: 2');
  writeFileSync(input, revision);
  exportSpec(repo, change);
  const changed = rebindEval(repo, change);
  assert.deepEqual(changed.stale, []);
  assert.equal(changed.rebound.length, 2);
  writeFileSync(input, revision.replace('The reader asks for a recommendation', 'The reader requests every title'));
  exportSpec(repo, change);
  const edited = rebindEval(repo, change);
  assert.equal(edited.rebound.length, 0);
  assert.ok(edited.stale.find(({ case: id }) => id === 'journey-pick').reasons.includes('the frozen Workflow has changed'));
});
