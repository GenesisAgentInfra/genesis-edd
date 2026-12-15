import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { initProject, projectRoot, ROOT } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { CHANGE, SPECS, writeSpec } from './helpers/edd.js';
import { FAILURE, SUCCESS, scratch } from './helpers/run.js';

function project(t) {
  const repo = projectRoot(scratch(t, 'edd-audit-'));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.two.replace('数量为零\n', '数量为零\n- **EVIDENCE** human\n'));
  exportSpec(repo, CHANGE);
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  const put = (f, obj) => writeFileSync(path.resolve(repo, f), JSON.stringify(obj));
  put(path.join(kit, 'harness.json'), { stdin_mode: 'lines' });
  const journey = {
    instruction: '{"task":"Submit reports"}', world: 'Open queue', expected: 'Submission results',
    services: [], stages: [{ record: 1, covers: [FAILURE, SUCCESS], needs: [] }],
    evidence_proposals: [1, 2].map((line) => ({ scenario: SUCCESS, line, source: 'reply',
      reply_fields: ['count'], observe: 'Inspect the final counters' })),
  };
  put('case.json', journey);
  function audit(...args) {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', 'audit', CHANGE,
      '--repo', repo, '--case-file', 'case.json', ...args], { encoding: 'utf8' });
    return { exit: result.status, ...JSON.parse(result.stdout || result.stderr) };
  }
  return { audit, journey, put, repo };
}

test('audit checks every outcome including manual lines without running a subject or changing workflow state', (t) => {
  const { audit, put, repo, journey } = project(t);
  const plan = audit();
  assert.equal(plan.status, 'controls_required', JSON.stringify(plan));
  assert.equal(plan.lines, 3);
  assert.equal(plan.targets.filter((e) => e.manual).length, 1);
  const positive = plan.targets.map(({ scenario, line, manual }) => ({
    scenario, line, status: manual ? 'manual' : 'pass', reason: 'Independent observations',
  }));
  const negatives = positive.slice(1).map(({ scenario, line }) => ({ name: 'counter-' + line, scenario, line,
    checks: positive.map((c) => c.scenario === scenario && c.line === line ? { ...c, status: 'fail' } : c),
  }));
  const run = (patch) => {
    put('proof.json', { design_digest: plan.design_digest, positive, negatives, ...patch });
    return audit('--controls', 'proof.json');
  };
  const result = run({ trial: [...negatives[0].checks].reverse() });
  const manual = { scenario: FAILURE, line: 1, source: 'human', status: 'manual' };
  const target = { scenario: SUCCESS, line: 1, source: 'reply' };
  assert.deepEqual(result.follow_up, { controls: [], trial: [manual, { ...target, status: 'fail' }] });
  const missing = run({ trial: positive.map((item) => item.scenario === SUCCESS && item.line === 1
    ? { ...item, status: 'unknown', reason: 'private trial detail' } : item) });
  const withManual = run({ negatives: [...negatives, { name: 'manual review',
    scenario: FAILURE, line: 1, checks: positive }] });
  assert.deepEqual(withManual.follow_up, { controls: [], trial: null });
  assert.equal(missing.status, 'controls_covered');
  assert.equal(missing.verdict, null);
  assert.deepEqual(missing.follow_up, { controls: [], trial: [manual, { ...target, status: 'unknown' }] });
  assert(!JSON.stringify(missing).includes('private trial detail'));
  assert.equal(result.status, 'controls_covered', JSON.stringify(result));
  assert.equal(result.verdict, null);
  assert.equal(result.analysis.trial.fail, 1);
  assert.equal(result.analysis.counts.covered, 2);
  const partial = run({ negatives: negatives.slice(0, 1) });
  assert.equal(partial.exit, 1);
  assert.deepEqual(partial.analysis.uncovered, [SUCCESS + ':2']);
  assert.deepEqual(partial.follow_up, { controls: [
    { ...target, line: 2, uncovered: true, unknown_only: false, missed: [] },
  ], trial: null });
  const blind = run({ negatives: [...negatives, { ...negatives[0], name: 'extra recipient', checks: positive }] });
  assert.equal(blind.exit, 1);
  assert.deepEqual(blind.analysis.missed, ['extra recipient']);
  assert.deepEqual(blind.follow_up.controls, [
    { ...target, uncovered: false, unknown_only: false, missed: ['extra recipient'] },
  ]);
  const opaque = run({ negatives: negatives.map((n) => ({ ...n,
    checks: n.checks.map((c) => c.status === 'fail' ? { ...c, status: 'unknown' } : c) })) });
  assert.equal(opaque.status, 'controls_pending');
  assert.deepEqual(opaque.follow_up.controls, [1, 2].map((line) =>
    ({ ...target, line, uncovered: false, unknown_only: true, missed: [] })));
  assert.deepEqual(opaque.analysis.unknown_only, [SUCCESS + ':1', SUCCESS + ':2']);
  assert.equal(run({ positive: positive.slice(1) }).exit, 1);
  assert.equal(run({ trial: positive.map((v) => ({ ...v, status: 'pass' })) }).exit, 1);
  put('case.json', { ...journey, world: 'Other queue' });
  assert.match(run().error, /different design/);
  put('case.json', { ...journey, evidence_proposals: journey.evidence_proposals.slice(1) });
  assert.equal(audit().status, 'evidence_pending');
  for (const file of ['evals', 'checks', 'runs', 'confirmed.json', 'design.json']) {
    assert.equal(existsSync(path.join(repo, '.genesis/edd', CHANGE, file)), false);
  }
  assert(!readFileSync(path.join(repo, 'case.json'), 'utf8').includes('proof.json'));
});
