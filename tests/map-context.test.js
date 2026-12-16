import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initProject, projectRoot, ROOT } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { inspectProject } from '../src/runtime-host.js';
import { mapContextFromHandoff } from '../src/map-context.js';

test('projects frozen Map identity, impact flows, source locations, and freshness as design context', () => {
  const handoff = {
    context: { map: { status: 'available', path: 'openspec/changes/example/business-map.json',
      sha256: 'sha256:map', snapshot_id: 'sha256:snapshot', analysis_status: 'partial',
      mode: 'change', freshness: 'stale', coverage_scope: 'partial' } },
    impact: { path: 'impact.md', sha256: 'sha256:impact', entries: [
      { flow: 'flow_submit', flow_name: 'Submit a report', entry: 'POST /reports', effect: 'changes', evidence: 'app/submit.py:12' },
      { flow: 'flow_submit', flow_name: 'Submit a report', entry: 'notify()', effect: 'may_affect', evidence: 'app/notify.py' },
      { entry: 'read config', effect: 'may_affect', evidence: 'config/settings.json:4' },
    ] },
  };

  const before = structuredClone(handoff);
  const result = mapContextFromHandoff(handoff);

  assert.deepEqual(handoff, before, 'consumption does not mutate the frozen handoff');
  assert.equal(result.source, 'frozen_handoff');
  assert.equal(result.role, 'design_context');
  assert.equal(result.map.freshness, 'stale');
  assert.deepEqual(result.flows, [{ id: 'flow_submit', name: 'Submit a report', entries: [0, 1] }]);
  assert.deepEqual(result.sources.map(({ path: file, line }) => [file, line]), [
    ['app/submit.py', 12], ['app/notify.py', null], ['config/settings.json', 4],
  ]);
  assert.deepEqual(result.dependencies, { status: 'not_recorded', items: [] });
  assert.deepEqual(result.authority, { informs_requirements: false, acceptance_evidence: false });
});

test('missing and not-applicable Maps degrade while retaining frozen impact hints', () => {
  const result = mapContextFromHandoff({
    context: { map: { status: 'missing', reason: 'not_provided' } },
    impact: { entries: [{ flow: 'flow_unchecked', entry: 'POST /reports', effect: 'changes', evidence: 'app/submit.py:3' }] },
  });
  assert.equal(result.status, 'missing');
  assert.equal(result.map.freshness, 'unknown');
  assert.deepEqual(result.flows, [{ id: 'flow_unchecked', entries: [0] }]);
  assert.equal(result.sources[0].path, 'app/submit.py');

  const newProject = mapContextFromHandoff({ context: { map: { status: 'not_applicable' } }, impact: null });
  assert.equal(newProject.status, 'not_applicable');
  assert.equal(newProject.impact.status, 'not_recorded');
  assert.deepEqual(newProject.flows, []);
});

test('unsafe evidence paths stay visible as references but cannot be used as source paths', () => {
  const result = mapContextFromHandoff({ impact: { entries: [
    { entry: 'external data', effect: 'may_affect', evidence: '../outside.py:8' },
    { entry: 'absolute data', effect: 'changes', evidence: '/tmp/private.py' },
    { entry: 'windows path', effect: 'changes', evidence: 'C:\\private\\file.py:2' },
  ] } });

  assert.deepEqual(result.sources.map(({ path: file, line, usable }) => [file, line, usable]), [
    [null, 8, false], [null, null, false], [null, 2, false],
  ]);
});

test('host project inspection exposes the frozen Map projection without requiring a Map', (t) => {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-map-context-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  const change = 'map-context-inspection';
  newSpec(repo, change);
  mkdirSync(path.join(repo, 'openspec/changes', change, 'specs', 'notifications'), { recursive: true });
  writeFileSync(path.join(repo, 'openspec/changes', change, 'specs', 'notifications', 'spec.md'),
    readFileSync(path.join(ROOT, 'examples/report-notifications/spec.md')));
  mkdirSync(path.join(repo, 'app'), { recursive: true });
  writeFileSync(path.join(repo, 'app/submit.py'), 'def submit():\n    return None\n');
  const impactFile = path.join(repo, 'openspec/changes', change, 'impact.md');
  writeFileSync(impactFile, '---\ngenesis_impact: 1\nentries:\n  - flow: flow_submit\n    entry: POST /reports\n    effect: changes\n    evidence: app/submit.py:1\n---\n');
  exportSpec(repo, change);

  const inspected = inspectProject(repo, change);
  assert.equal(inspected.map_context.source, 'frozen_handoff');
  assert.equal(inspected.map_context.status, 'not_applicable');
  assert.equal(inspected.map_context.sources[0].path, 'app/submit.py');
});
