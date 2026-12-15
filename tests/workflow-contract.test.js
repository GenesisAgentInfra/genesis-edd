import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initProject, projectRoot, readJSON } from '../src/project.js';
import { confirmSpec, exportSpec, importSpec, newSpec, validateSpec } from '../src/spec.js';
import { CONSENT, CONSENT_FLAGS, SPECS, cli, useFakeTools } from './helpers/edd.js';

const CHANGE = 'reserve-book';
const RULES = ['REQ-stage-discover', 'REQ-stage-approve'];
const WORKFLOW = `# Library reservations

## Objective
Reserve the copy the reader approves.

## Initial State
- One copy of the requested book is available.
- The reader has no holds.

## Workflow

### Stage 1 [discover] Offer a copy
TRIGGER
The reader requests a book.
PRODUCES reservation
EXPECTED
- The reply identifies the available copy.
- **EVIDENCE** reply

### Stage 2 [approve] Place the hold
TRIGGER
The reader accepts the offer.
USES reservation
EXPECTED
- The library records one hold on the offered copy.
- The reply includes the pickup date.
- **EVIDENCE** reply

## Constraints
- No hold is placed before approval.
- **EVIDENCE** library
- Other readers' holds stay unchanged.
`;
const EXPLICIT = `---
genesis_spec: 2
revision: 1
sources:
  offer:
    kind: user
    ref: example:offer
    quote: Show me the available copy before reserving it.
  hold:
    kind: accepted_spec
    ref: example:holds
    quote: |
      Only after acceptance, reserve the offered copy once and give the pickup date.
      Leave other holds alone.
requirements:
  REQ-stage-discover:
    source: offer
    state: explicit
  REQ-stage-approve:
    source: hold
    state: explicit
open_questions: []
---

${WORKFLOW}`;

function project(t, content, mode = 'new') {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-workflow-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, mode, 'none');
  newSpec(repo, CHANGE);
  const file = path.join(repo, 'openspec/changes', CHANGE, 'specs/library/spec.md');
  if (content) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  function run(group, command, ...flags) {
    const result = cli([group, command, CHANGE, '--repo', repo, ...flags]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.json;
  }
  const brief = () => run('eval', 'new', '--journey', '--case-brief');
  return { repo, file, run, brief };
}

test('export and the journey brief keep the two stages in order with constraints checked on the final stage', (t) => {
  useFakeTools(t);
  const { repo, run } = project(t, EXPLICIT, 'existing');
  const exported = run('spec', 'export');
  const { specs, workflow, requirements } = readJSON(exported.file);
  assert.equal(specs[0].content, EXPLICIT);
  assert.deepEqual(exported.must_show.workflow, workflow);
  assert.equal(workflow.objective, 'Reserve the copy the reader approves.');
  assert.deepEqual(workflow.initial_state, ['One copy of the requested book is available.', 'The reader has no holds.']);
  assert.deepEqual(workflow.constraints, ['No hold is placed before approval.', "Other readers' holds stay unchanged."]);
  const [offer, hold] = workflow.stages;
  assert.deepEqual(workflow.stages.map(({ id, requirement }) => [id, requirement]), [['discover', RULES[0]], ['approve', RULES[1]]]);
  assert.deepEqual(offer.produces, ['reservation']);
  assert.deepEqual(hold.uses, ['reservation']);
  assert.equal(offer.trigger, 'The reader requests a book.');
  assert.equal(hold.trigger, 'The reader accepts the offer.');
  assert.deepEqual(offer.expected, ['The reply identifies the available copy.']);
  assert.deepEqual(hold.expected, ['The library records one hold on the offered copy.', 'The reply includes the pickup date.']);
  assert.deepEqual(requirements.map((r) => r.id), RULES);
  assert.deepEqual(requirements.map((r) => r.basis.kind), ['user', 'accepted_spec']);
  assert.deepEqual(requirements.map((r) => r.scenarios.length), [1, 1]);
  const scenarios = requirements.map((r) => r.scenarios[0]);
  assert.deepEqual(scenarios.map((s) => s.given), [workflow.initial_state, []]);
  assert.deepEqual(scenarios.map((s) => s.path), ['success', 'success']);
  assert.deepEqual(scenarios.map((s) => s.when), [[offer.trigger], [hold.trigger]]);
  assert.deepEqual(scenarios.map((s) => s.then), [offer.expected, [...hold.expected, ...workflow.constraints]]);
  assert.deepEqual(scenarios.map((s) => s.evidence), [['reply'], [null, 'reply', 'library', null]]);
  const evalPath = () => run('workflow', 'status').suggestion.options.find((entry) => entry.path === 'eval');
  assert.deepEqual(evalPath().command, ['inspect', CHANGE, '--repo', repo]);
  writeFileSync(path.join(repo, 'runtime-contract.md'), 'Use the custom library harness.');
  const { command } = evalPath();
  assert.deepEqual(command, ['eval', 'new', CHANGE, '--repo', repo, '--journey', '--case-brief']);
  const { status: exitCode, json: result, stderr } = cli(command);
  assert.equal(exitCode, 0, stderr);
  assert.equal(result.spec, exported.id);
  assert.deepEqual(result.workflow, workflow);
  assert.deepEqual(result.success_path.map((s) => s.id), ['stage-discover-s1', 'stage-approve-s1']);
  assert.deepEqual(result.success_path.map((s) => s.then), scenarios.map((s) => s.then));
  assert.equal(run('spec', 'export').unchanged, true);
});

test('a plain workflow starts proposed and confirmation covers workflow context, handoffs and constraints', (t) => {
  const { repo, file, run } = project(t, WORKFLOW);
  const draft = run('spec', 'validate');
  assert.equal(draft.valid, true);
  assert.equal(draft.openspec.items[0].valid, true);
  assert.equal(draft.ready_for_eval_design, false);
  assert.deepEqual(draft.excluded.map((r) => [r.requirement, r.reason]), RULES.map((id) => [id, 'proposed']));
  assert.throws(() => exportSpec(repo, CHANGE), (error) => error.gaps.some((g) => g.code === 'requirements_all_excluded'));
  assert.equal(readFileSync(file, 'utf8'), WORKFLOW);
  const quote = 'Yes, offer the book first and reserve it only after approval.';
  const confirm = () => run('spec', 'confirm', '--rules', RULES.join(','), ...CONSENT_FLAGS, '--quote', quote);
  const confirmation = confirm();
  assert.deepEqual(confirmation.confirmed.map((r) => r.requirement), RULES);
  const signed = readFileSync(file, 'utf8');
  assert.match(signed, /^genesis_spec: 2$/m);
  assert.ok(signed.endsWith(WORKFLOW));
  const records = path.join(repo, confirmation.file);
  const log = readFileSync(records, 'utf8');
  writeFileSync(records, '');
  assert.throws(() => exportSpec(repo, CHANGE), (error) => error.gaps.some((g) => g.code === 'confirmation_unrecorded'));
  writeFileSync(records, log);
  const first = run('spec', 'export');
  for (const requirement of readJSON(first.file).requirements) {
    assert.equal(requirement.state, 'confirmed');
    assert.equal(requirement.basis.kind, 'agent');
    assert.equal(requirement.confirmation.quote, quote);
  }
  // Changing a shared constraint also invalidates stage 1, even though
  // only stage 2 has that constraint among its projected outcomes.
  const renamed = signed.replace('PRODUCES reservation', 'PRODUCES selection').replace('USES reservation', 'USES selection');
  for (const [field, edit, gap] of [
    ['quote', signed.replaceAll(quote, 'Approved by someone else.'), 'confirmation_mismatch'],
    ['objective', signed.replace('the copy the reader approves', 'any available copy'), 'confirmation_stale'],
    ['initial state', signed.replace('no holds', 'one existing hold'), 'confirmation_stale'],
    ['constraint', signed.replace('before approval', 'before payment'), 'confirmation_stale'],
    ['handoff', renamed, 'confirmation_stale'],
  ]) {
    writeFileSync(file, edit);
    assert.throws(() => exportSpec(repo, CHANGE), (error) => {
      assert.deepEqual(error.gaps.filter((g) => g.code === gap).map((g) => g.requirement_id), RULES, field);
      return true;
    }, field);
  }
  // Only the name carried between stages changed. The projected scenarios
  // are identical, but the fresh confirmation must bind the new workflow.
  writeFileSync(file, renamed);
  confirm();
  const second = run('spec', 'export');
  assert.notEqual(second.id, first.id);
  assert.deepEqual(readJSON(second.file).requirements, readJSON(first.file).requirements);
  assert.deepEqual(readJSON(second.file).workflow.stages[1].uses, ['selection']);
  const imported = run('spec', 'import', '--handoff', second.file);
  assert.doesNotMatch(imported.warnings.join('\n'), /confirmation_unrecorded/);
});

test('two workflow documents block confirmation before either file or the log is written', (t) => {
  const { repo, file } = project(t, WORKFLOW);
  const change = path.join(repo, 'openspec/changes', CHANGE);
  const other = path.join(change, 'specs/other/spec.md');
  const second = WORKFLOW.replace('[discover]', '[find]').replace('[approve]', '[accept]');
  mkdirSync(path.dirname(other));
  writeFileSync(other, second);
  assert.throws(() => confirmSpec(repo, CHANGE, { ...CONSENT, rules: RULES.join(','), quote: 'I approve the reservation workflow.' }),
    (error) => error.code === 'SPEC_CONFIRM_BLOCKED' && error.gaps.some((g) => g.code === 'spec_invalid'));
  assert.equal(readFileSync(file, 'utf8'), WORKFLOW);
  assert.equal(readFileSync(other, 'utf8'), second);
  assert.equal(existsSync(path.join(change, 'confirmations.jsonl')), false);
});

test('missing stage provenance or an agent source presented as explicit prevents export', (t) => {
  const { repo, file } = project(t, EXPLICIT);
  for (const [edit, message] of [
    [EXPLICIT.replace('  REQ-stage-approve:\n    source: hold\n    state: explicit\n', ''), /Missing provenance for REQ-stage-approve/],
    [EXPLICIT.replace('source: hold', 'source: missing'), /REQ-stage-approve references an unknown source/],
    [EXPLICIT.replace('kind: user', 'kind: agent'), /agent suggestion cannot be an explicit user requirement/],
  ]) {
    writeFileSync(file, edit);
    assert.equal(validateSpec(repo, CHANGE).valid, false);
    assert.throws(() => exportSpec(repo, CHANGE), message);
  }
});

test('a proposal or open question holding back only one stage still blocks the whole workflow', (t) => {
  const { repo, file } = project(t, EXPLICIT);
  for (const [edit, id] of [
    [EXPLICIT.replace('state: explicit', 'state: proposed'), RULES[0]],
    [EXPLICIT.replace('open_questions: []', 'open_questions: ["When does REQ-stage-approve expire?"]'), RULES[1]],
  ]) {
    writeFileSync(file, edit);
    assert.throws(() => exportSpec(repo, CHANGE), (error) => {
      assert.deepEqual(error.gaps.find((g) => g.code === 'workflow_incomplete')?.requirement_ids, [id]);
      return true;
    });
  }
});

test('import preserves a workflow across projects and refuses disagreements with the supplied spec', (t) => {
  const source = project(t, EXPLICIT).run('spec', 'export');
  const original = readJSON(source.file);
  assert.match(original.requirements[1].basis.quote, /pickup date\.\nLeave other holds alone\.\n$/);
  const { repo, run, brief } = project(t);
  const imported = run('spec', 'import', '--handoff', source.file);
  assert.deepEqual(readJSON(imported.file).requirements, original.requirements);
  assert.deepEqual(brief().workflow, original.workflow);
  assert.equal(run('spec', 'import', '--handoff', source.file).unchanged, true);
  const handoff = path.join(repo, 'changed.json');
  for (const change of [
    (value) => { delete value.workflow; },
    (value) => { value.excluded = [{ requirement: RULES[1], reason: 'open_question' }]; },
    (value) => { value.workflow.stages[1].trigger = 'A book becomes available.'; },
    (value) => { value.requirements[1].scenarios[0].then[2] = 'A hold is allowed before approval.'; },
    (value) => { value.requirements[0].basis.ref = 'example:wrong'; },
  ]) {
    const candidate = structuredClone(original);
    delete candidate.id;
    change(candidate);
    writeFileSync(handoff, JSON.stringify(candidate));
    assert.throws(() => importSpec(repo, CHANGE, { handoff }), (error) =>
      error.code === 'SPEC_IMPORT_BLOCKED' && error.gaps.some((g) => g.code === 'workflow_invalid'));
  }
  assert.equal(brief().spec, imported.id);
});

test('legacy requirements keep their original scenario ids without an invented workflow', (t) => {
  const { run, brief } = project(t, SPECS.example);
  const handoff = readJSON(run('spec', 'export').file);
  assert.equal(Object.hasOwn(handoff, 'workflow'), false);
  const result = brief();
  assert.equal(Object.hasOwn(result, 'workflow'), false);
  assert.deepEqual(result.success_path.map((s) => s.id), ['submit-failure-s1']);
  assert.deepEqual(result.success_path[0].then, handoff.requirements[0].scenarios[0].then);
});
