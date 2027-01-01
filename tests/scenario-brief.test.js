import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { designJourney, eddDirectory, newEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';

const name = 'review-orders';
function examples(t, { draft = false, paths = ['success', 'branch'] } = {}) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-brief-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, name);
  const file = path.join(repo, 'openspec/changes', name, 'specs/orders/spec.md');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `---
genesis_spec: 1
revision: 1
sources:
  buyer:
    kind: user
    ref: "test:request"
    quote: "Display the status of each order or its cancellation reason."
requirements:
  REQ-orders: {source: buyer, state: explicit}
open_questions: []
---

# Order status

## Purpose

Report each order's status.

## ADDED Requirements

### Requirement: REQ-orders Read an order

The service MUST display the order status or its cancellation reason.
${paths.map((kind, index) => `
#### Scenario: Order ${index + 1}

- **PATH** ${kind}
- **WHEN** The buyer requests order ${index + 1}
- **THEN** Display the ${kind === 'branch' ? 'cancellation reason' : 'status'}
- **EVIDENCE** reply order.${kind === 'branch' ? 'reason' : 'status'}
`).join('')}`);
  if (!draft) exportSpec(repo, name);
  return { repo, root: eddDirectory(repo, name) };
}

test('the design brief distinguishes independent branch coverage from the journey it would build', (t) => {
  const paths = [...Array(4).fill('success'), ...Array(8).fill('branch')];
  const { repo, root } = examples(t, { paths });
  const design = designJourney(repo, name);
  assert.equal(design.success_path.length, 4);
  const scope = design.scenario_scope;
  assert.equal(scope.total, 12);
  assert.equal(scope.success_path, 4);
  assert.equal(scope.branches, 8);
  assert.deepEqual(scope.branch_scenarios.map(s => s.id), paths.slice(4).map((_, i) => 'orders-s' + (i + 5)));
  assert.deepEqual(scope.branch_scenarios[0].evidence, ['reply order.reason']);
  assert.deepEqual(scope.independent_command, ['eval', 'new', name]);
  assert.match(design.next, /4 of 12/);
  assert.match(design.next, /eval new review-orders/);
  assert.equal(existsSync(path.join(root, 'evals')), false);
  const created = newEval(repo, name);
  assert.equal(created.created.length, 12);
  assert.equal(created.package_format.schema_version, '1.1');
  assert.deepEqual(created.package_format.unsupported_check_fields, ['rule', 'recipe', 'evidence', 'reply_fields']);
  assert.match(created.package_format.guidance, /eval plan/);
});

test('single-scenario planning exposes marked evidence separately and gives a version-specific repair', (t) => {
  const { repo, root } = examples(t);
  newEval(repo, name);
  const file = path.join(root, 'evals/orders-s2/tests/checks.json');
  const original = readFileSync(file, 'utf8');
  const plan = planEval(repo, name);
  const branch = plan.packages.find(item => item.case === 'orders-s2');
  assert.deepEqual(branch.evidence_map, [{ checks: ['c1'], source: 'reply', fields: ['order.reason'] }]);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.match(readFileSync(path.join(root, 'evals/orders-s2/Task.md'), 'utf8'), /order.reason/);
  assert.match(plan.suggestion.why, /verifier/);
  assert.equal(plan.warnings.filter(s => s.includes('checks.json 1.1')).length, 1);
  const data = readJSON(file);
  Object.assign(data.checks[0], { evidence: 'reply', reply_fields: ['order.other'] });
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(planEval(repo, name).packages.find(item => item.case === branch.case).evidence_map, branch.evidence_map);
  const errors = validateEval(repo, name).gaps.filter(g => g.code === 'case_invalid');
  assert.ok(errors.some(g => /1\.1.*c1.*evidence.*reply_fields.*eval plan/.test(g.message)), JSON.stringify(errors));
  assert.equal(readJSON(file).checks[0].evidence, 'reply');
});

test('branch-only drafts suggest independent packages and preserve the draft option', (t) => {
  const { repo } = examples(t, { paths: ['branch'], draft: true });
  const brief = designJourney(repo, name, { draft: true });
  assert.equal(brief.success_path.length, 0);
  assert.deepEqual(brief.scenario_scope.independent_command, ['eval', 'new', name, '--draft']);
  assert.match(brief.next, /eval new review-orders --draft/);
  assert.doesNotMatch(brief.next, /--case-file/);
});

test('a shared journey keeps its excluded branch and does not suggest a second owner', (t) => {
  const { repo } = examples(t);
  const created = newEval(repo, name, { journey: true });
  assert.deepEqual(created.created, ['journey']);
  assert.equal(created.package_format, undefined);
  const brief = designJourney(repo, name);
  assert.equal(brief.scenario_scope.independent_command, undefined);
  assert.match(brief.next, /1 excluded branch scenario in/);
  assert.doesNotMatch(brief.next, /eval new/);
});
