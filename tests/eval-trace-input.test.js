import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CHANGE, cli, readyProject } from './helpers/edd.js';

test('eval new binds a supplied trace to fresh scenarios and preserves authored checks on reruns and sync', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const packages = path.join(root, 'evals');
  rmSync(packages, { recursive: true });
  const invoke = (action, ...options) => cli(['eval', action, CHANGE, '--repo', repo, ...options]);
  for (const invalid of ['relative.json', '/logs/agent/result.json', '/logs/verifier/reward.json', '/input/../trace.json']) {
    assert.notEqual(invoke('new', '--trace-input', invalid).status, 0, invalid);
    assert.equal(existsSync(packages), false);
  }

  const fresh = invoke('new', '--trace-input', '/evidence/trusted trace.json');
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.equal(fresh.json.created.length, 2);
  const assess = 'def evaluate(trace):\n    return trace["checks"]\n';
  for (const id of fresh.json.created) {
    const pkg = path.join(packages, id);
    assert.ok(existsSync(path.join(pkg, 'environment/Dockerfile')));
    const configuration = JSON.parse(readFileSync(path.join(pkg, 'tests/trace-input.json'), 'utf8'));
    assert.equal(configuration.path, '/evidence/trusted trace.json');
    assert.match(readFileSync(path.join(pkg, 'tests/assess.py'), 'utf8'), /GENESIS_EDD_TEMPLATE/);
  }
  assert.equal(invoke('validate').json.valid, false);
  for (const id of fresh.json.created) writeFileSync(path.join(packages, id, 'tests/assess.py'), assess);
  assert.equal(invoke('validate').json.valid, true);

  const tests = path.join(packages, fresh.json.created[0], 'tests');
  const reader = readFileSync(path.join(tests, 'trace.py'), 'utf8');
  rmSync(path.join(tests, 'trace.py'));
  assert.equal(invoke('validate').json.valid, false);
  assert.equal(invoke('sync').status, 0);
  assert.equal(readFileSync(path.join(tests, 'trace.py'), 'utf8'), reader);
  const launcher = path.join(tests, 'test.sh');
  const original = readFileSync(launcher, 'utf8');
  for (const damage of [() => writeFileSync(launcher, '#!/bin/sh\nexit 0\n'), () => rmSync(launcher)]) {
    damage();
    const report = invoke('validate');
    assert.equal(report.json.valid, false);
    assert.ok(report.json.gaps.some((gap) => gap.code === 'shared_code_mismatch'));
    const repaired = invoke('sync');
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.deepEqual(repaired.json.written[0].files, ['tests/test.sh']);
    assert.equal(readFileSync(launcher, 'utf8'), original);
    assert.equal(invoke('validate').json.valid, true);
  }
  assert.deepEqual(invoke('new', '--trace-input', '/other.json').json.created, []);
  assert.equal(readFileSync(path.join(tests, 'assess.py'), 'utf8'), assess);
  assert.equal(JSON.parse(readFileSync(path.join(tests, 'trace-input.json'), 'utf8')).path, '/evidence/trusted trace.json');
});
