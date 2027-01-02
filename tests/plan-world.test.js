import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { kitDirectory, mergeParts, newEval } from '../src/eval.js';
import { reviewEval } from '../src/confirm.js';
import { combineReview, planEval } from '../src/plan.js';
import { readJSON } from '../src/project.js';
import { exportSpec } from '../src/spec.js';
import { CHANGE, SPECS, editChecks, readyProject, writeSpec } from './helpers/edd.js';

test('planning keeps repeated outcomes with their own checks, manual decisions and reviewers across group sizes', (t) => {
  const { repo, root } = readyProject(t, { check: false, commit: false });
  rmSync(path.join(root, 'evals'), { recursive: true });
  writeSpec(repo, SPECS.example.replace('revision: 1', 'revision: 2').trimEnd() + `
- **AND** 本次提交发送的成功通知数量为零

#### Scenario: 报告超时

- **WHEN** 报告提交超时
- **THEN** 本次提交发送的成功通知数量为零
- **AND** 错误原因为超时

#### Scenario: 用户取消

- **WHEN** 用户取消提交
- **THEN** 本次提交发送的成功通知数量为零
- **EVIDENCE** human
`);
  exportSpec(repo, CHANGE);
  newEval(repo, CHANGE, { journey: true });
  // A legacy package has only the generated cN slots to identify the two machine checks.
  editChecks(repo, 'journey', ({ checks }) => { for (const check of checks) delete check.scenario; });
  const plan = (groupSize) => planEval(repo, CHANGE, { groupSize });
  const answer = (n) => path.join(root, 'review', n + '.json');
  const { groups } = plan(2);
  assert.deepEqual(groups.map((group) => group.checks), [['c1', 'c2'], ['c3', 'c4']]);
  const rows = groups.map(({ group }) => {
    const draft = readJSON(answer(group));
    draft.review.origin = 'review';
    for (const line of draft.lines) {
      line.verdict = line.scenario === '用户取消' ? 'not_observable' : 'faithful';
      line.note = line.scenario ?? 'Unambiguous outcome';
    }
    writeFileSync(answer(group), JSON.stringify(draft));
    return draft.lines;
  });
  // Two copies within the first scenario have one answer. The same text in
  // the next two scenarios needs two further answers, including the manual one.
  assert.deepEqual(rows.map((lines) => lines.map((row) => row.scenario)), [['提交失败'], ['报告超时', undefined, '用户取消']]);
  assert.equal(Object.hasOwn(rows[1][1], 'requirement'), false);
  const merged = combineReview(repo, CHANGE, reviewEval(repo, CHANGE));
  assert.equal(merged.answered, 4);
  assert.deepEqual(merged.warnings, []);
  assert.equal(plan(4).groups.length, 1);
  assert.deepEqual(readJSON(answer(1)).lines, rows.flat());
  // A self-review cannot become an independent review by joining another group.
  plan(2);
  const second = readJSON(answer(2));
  second.review.origin = 'self-review';
  writeFileSync(answer(2), JSON.stringify(second));
  plan(4);
  assert.deepEqual(readJSON(answer(1)).lines.map((line) => line.verdict), ['faithful', null, null, null]);
  assert.throws(() => combineReview(repo, CHANGE, reviewEval(repo, CHANGE), { inspect: true }), /missing a verdict/);
});

test('legacy check slots follow frozen scenario order when one identical outcome moves to manual review', (t) => {
  const { repo, root } = readyProject(t, { check: false, commit: false });
  rmSync(path.join(root, 'evals'), { recursive: true });
  writeSpec(repo, SPECS.example.replace('revision: 1', 'revision: 2').trimEnd() + `

#### Scenario: 报告超时

- **WHEN** 报告提交超时
- **THEN** 本次提交发送的成功通知数量为零
`);
  exportSpec(repo, CHANGE);
  newEval(repo, CHANGE, { journey: true });
  const directory = path.join(root, 'evals/journey');
  const part = path.join(directory, 'parts/1.json');
  mkdirSync(path.dirname(part), { recursive: true });
  editChecks(repo, 'journey', (data) => {
    for (const check of data.checks) delete check.scenario;
    data.journey.reverse();
  });
  const sync = (instructions) => {
    writeFileSync(part, JSON.stringify(instructions));
    assert.deepEqual(mergeParts(repo, directory).problems, []);
    return readJSON(path.join(directory, 'tests/checks.json'));
  };
  const moved = sync({ manual: [{ check: 'c2', reason: 'Inspect the timeout report.' }] });
  assert.deepEqual(moved.journey.map((item) => [item.name, item.manual.map((line) => line.check)]),
    [['报告超时', ['c2']], ['提交失败', []]]);
  assert.deepEqual(reviewEval(repo, CHANGE).lines.map((row) => [row.scenario, row.status]), [['报告超时', 'manual'], ['提交失败', 'gating']]);
  const restored = sync({ rules: { c2: { type: 'reply', record: 2, where: { exit_status: 0 } } } });
  assert.equal(restored.checks.find((check) => check.id === 'c2').scenario, '报告超时');
  assert.deepEqual(restored.journey.map((item) => item.manual), [[], []]);
});

test('shared world and review briefs show only bound kit defaults without seeding them or changing caller input', (t) => {
  const { repo, root } = readyProject(t, { check: false, commit: false });
  const kit = kitDirectory(repo);
  const journey = path.join(root, 'evals/journey');
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  const manifest = path.join(kit, 'harness.json');
  json(manifest, { ...readJSON(manifest), standin_image: 'python@sha256:' + '1'.repeat(64) });
  mkdirSync(path.join(kit, 'standins'), { recursive: true });
  const service = (name, collections) => json(path.join(kit, 'standins', name + '.json'), { collections,
    routes: Object.keys(collections).map((collection) => ({ method: 'GET', path: '/' + collection, action: 'list', collection })) });
  service('reports', { pending: [{ id: 'kit-only-a' }, { id: 'kit-only-b' }], sent: [], drafts: [{ id: 'kit-only-c' }] });
  service('archive', { records: [] });
  service('unrelated', { other: [{ id: 'kit-only-d' }] });
  const { success_path } = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  const instruction = 'Submit the batch';
  json(path.join(repo, 'case.json'), { instruction, world: 'One draft and no pending reports.', expected: 'Submission results.',
    services: ['reports', 'archive'], stages: [{ record: 1, covers: success_path.map((s) => s.id),
      needs: [{ service: 'reports', collection: 'pending' }, { service: 'archive', collection: 'records' }] }] });
  newEval(repo, CHANGE, { journey: true, caseFile: 'case.json' });

  function checkBriefs() {
    const plan = planEval(repo, CHANGE, { groupSize: 1 });
    assert.deepEqual(plan.errors, []);
    const groups = plan.groups.filter((group) => group.case === 'journey').map((group) => group.group);
    const briefs = plan.agents.filter((agent) => (agent.role === 'environment' && agent.group === 'journey')
      || (agent.role === 'reviewer' && groups.includes(agent.group)));
    assert.equal(briefs.length, 3);
    for (const { brief, role } of briefs) {
      const text = readFileSync(path.join(repo, brief), 'utf8');
      if (role === 'reviewer') {
        assert.match(text, /valid recommendation followed by deferral/);
        assert.match(text, /judge or human review for free-text meaning/);
      }
      assert.match(text, /## Kit defaults .*\n- archive: none\n- reports: drafts=1, pending=2\n\n/);
      assert.match(text, /omitted.*inherit/i);
      assert.match(text, /\[\].*clear.*collection.*only when/i);
      assert.doesNotMatch(text, /kit-only-|Omit empty output-only collections\./);
    }
    assert.equal(readFileSync(path.join(journey, 'instruction.md'), 'utf8'), instruction + '\n');
  }
  checkBriefs();
  const seed = path.join(journey, 'environment/standins/reports.json');
  assert.deepEqual(readJSON(seed), {});

  // Replanning still describes the kit and keeps the explicit clear intact.
  mkdirSync(path.join(journey, 'parts'), { recursive: true });
  json(path.join(journey, 'parts/world.json'), { seed: { reports: { pending: [] } } });
  const merged = mergeParts(repo, journey);
  assert.deepEqual(merged.problems, []);
  checkBriefs();
  assert.deepEqual(readJSON(seed), { collections: { pending: [] } });
});
