import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { kitDirectory, mergeParts, newEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { readJSON } from '../src/project.js';
import { CHANGE, readyProject } from './helpers/edd.js';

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
    for (const { brief } of briefs) {
      const text = readFileSync(path.join(repo, brief), 'utf8');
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
