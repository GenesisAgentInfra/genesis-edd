import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import path from 'node:path';
import test from 'node:test';
import { parallelRunInputs, parallelStatus, startParallel, submitParallel } from '../src/parallel.js';
import { workflowStatus } from '../src/workflow.js';
import { startDirect } from '../src/direct.js';
import { acceptLoop } from '../src/loop.js';
import { startRun } from '../src/run.js';
import { exportSpec } from '../src/spec.js';
import { reviewRun } from './helpers/loop.js';
import { AFTER, CONSENT, SPECS, readyProject, writeSpec } from './helpers/edd.js';

for (const order of [['candidate', 'eval'], ['eval', 'candidate']]) {
  test(`parallel roles can finish in order ${order.join(', ')} and retries keep the first receipts`, (t) => {
    const { repo, name } = readyProject(t, { mode: 'new', spec: 'example' });
    assert.equal(parallelRunInputs(repo, name), null);
    const plan = startParallel(repo, name);
    const { spec } = plan;
    assert.deepEqual(plan.dispatch.map((entry) => entry.role), ['A', 'B']);
    assert.ok(plan.dispatch.every((entry) => entry.spec === spec));
    const status = workflowStatus(repo, name);
    assert.equal(status.suggestion.parallel.length, 2);
    assert.equal(status.continuation.state, 'continue');
    assert.equal(status.continuation.reason, 'parallel_authoring');
    const first = submitParallel(repo, name, order[0], { spec });
    assert.equal(first.state, 'authoring');
    assert.equal(first[order[1]].state, 'pending');
    assert.throws(() => parallelRunInputs(repo, name), { code: 'parallel_not_ready' });
    assert.equal(submitParallel(repo, name, order[0], { spec })[order[0]].at, first[order[0]].at);
    assert.deepEqual(startParallel(repo, name).dispatch.map((entry) => entry.role), [first[order[1]].role]);
    const joined = submitParallel(repo, name, order[1], { spec });
    assert.equal(joined.state, 'ready_to_run');
    assert.equal(parallelRunInputs(repo, name).join, joined.join);
    assert.equal(submitParallel(repo, name, order[1], { spec }).join, joined.join);
    const localRun = workflowStatus(repo, name);
    assert.deepEqual(localRun.suggestion.command.slice(0, 2), ['run', 'start']);
    assert.ok(!localRun.suggestion.command.includes('--env'));
    const hostedRun = workflowStatus(repo, name, 'instabox');
    assert.deepEqual(hostedRun.suggestion.command.slice(-2), ['--env', 'instabox']);
    assert.equal(hostedRun.continuation.state, 'continue');
    assert.throws(() => submitParallel(repo, name, 'candidate', { spec: 'sha256:' + '0'.repeat(64) }), { code: 'parallel_spec_changed' });
    const file = path.join(repo, 'app', 'results.json');
    writeFileSync(file, readFileSync(file, 'utf8') + '\n');
    assert.equal(parallelStatus(repo, name).candidate.state, 'changed');
    assert.throws(() => parallelRunInputs(repo, name), { code: 'parallel_not_ready' });
    assert.throws(() => submitParallel(repo, name, 'candidate', { spec }), { code: 'parallel_revision_changed' });
    const revised = submitParallel(repo, name, 'candidate', { spec, replaces: joined.candidate.digest });
    assert.notEqual(revised.join, joined.join);
    assert.equal(revised.eval.digest, joined.eval.digest);
    assert.equal(revised.candidate.revision, 2);
  });
}

test('existing projects keep their current eval path', (t) => {
  const { repo, name } = readyProject(t, { check: false, spec: 'example' });
  assert.throws(() => startParallel(repo, name), { code: 'parallel_project_mode' });
  assert.equal(parallelStatus(repo, name).active, false);
});

test('two hosts can publish simultaneously and repeat a delivery', async (t) => {
  const { repo, name } = readyProject(t, { mode: 'new', spec: 'example' });
  const { spec } = startParallel(repo, name);
  const cli = fileURLToPath(new URL('../bin/genesis-edd.js', import.meta.url));
  const submit = async (kind) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'parallel', kind, name, '--repo', repo, '--spec', spec]);
    return JSON.parse(stdout);
  };
  const results = await Promise.all([submit('candidate'), submit('seal'), submit('candidate')]);
  assert.ok(results.some((row) => row.join));
  const current = parallelStatus(repo, name);
  assert.equal(current.candidate.revision, 1);
  assert.equal(current.eval.revision, 1);
  assert.ok(results.every((row) => !row.join || row.join === current.join));
  const pkg = path.join(repo, '.genesis/edd', name, 'evals', 'submit-failure-s1', 'tests/checks.json');
  writeFileSync(pkg, readFileSync(pkg, 'utf8') + '\n');
  assert.equal(parallelStatus(repo, name).eval.state, 'changed');
  assert.throws(() => parallelRunInputs(repo, name), { code: 'parallel_not_ready' });
});

test('a later partial head run preserves the full candidate review and acceptance', (t) => {
  const project = readyProject(t, { mode: 'new', results: AFTER });
  const { repo, name } = project;
  const { spec } = startParallel(repo, name);
  submitParallel(repo, name, 'eval', { spec });
  submitParallel(repo, name, 'candidate', { spec });
  const full = startRun(repo, name);
  const partial = startRun(repo, name, { case: ['submit-success-s1'] });
  assert.equal(partial.scope, 'partial');
  assert.notEqual(partial.run_id, full.run_id);
  assert.equal(parallelStatus(repo, name).run.id, full.run_id);
  assert.equal(workflowStatus(repo, name).layers.parallel.state, 'review');
  reviewRun(project, full.run_id);
  acceptLoop(repo, name, { run: full.run_id, ...CONSENT });
  assert.equal(parallelStatus(repo, name).state, 'accepted');
});

test('the direct entry refuses a Spec already dispatched to parallel workers', (t) => {
  const { repo, name } = readyProject(t, { mode: 'new', spec: 'example', check: false });
  startParallel(repo, name);
  assert.throws(() => startDirect(repo, name, { ...CONSENT, runners: ['unit=["node","test.mjs","{report}"]'] }),
    (error) => error.gaps.some((gap) => gap.code === 'parallel_path_active'));
  assert.equal(workflowStatus(repo, name).layers.direct, null);
});

test('a change selected for parallel eval dispatches both workers on a new Spec with old packages present', (t) => {
  const { repo, name } = readyProject(t, { mode: 'new', spec: 'example' });
  const previous = startParallel(repo, name);
  submitParallel(repo, name, 'eval', { spec: previous.spec });
  writeSpec(repo, SPECS.two.replace('revision: 1', 'revision: 2'));
  const updated = exportSpec(repo, name);
  assert.notEqual(updated.id, previous.spec);
  const status = workflowStatus(repo, name);
  assert.equal(status.continuation.reason, 'parallel_dispatch');
  assert.deepEqual(status.suggestion.command.slice(0, 2), ['parallel', 'start']);
  const plan = startParallel(repo, name);
  assert.deepEqual(plan.dispatch.map((job) => job.spec), [updated.id, updated.id]);
  assert.equal(plan.eval.state, 'pending');
});

test('two hosts choosing different paths at once can activate only one', async (t) => {
  const { repo, name } = readyProject(t, { mode: 'new', spec: 'example', check: false });
  const cli = fileURLToPath(new URL('../bin/genesis-edd.js', import.meta.url));
  const call = (...args) => promisify(execFile)(process.execPath, [cli, ...args, '--repo', repo]);
  const both = await Promise.allSettled([call('parallel', 'start', name), call('loop', 'start', name, '--direct',
    '--by', CONSENT.by, '--ref', CONSENT.ref, '--runner', 'unit=["node","test.mjs","{report}"]')]);
  assert.equal(both.filter((result) => result.status === 'fulfilled').length, 1);
  const conflict = both.find((result) => result.status === 'rejected');
  assert.match(conflict.reason.stderr, /parallel_path_active|direct_path_active/);
});

test('a newer blocked full run after a passing run requires fresh evidence when the original environment returns', (t) => {
  const project = readyProject(t, { mode: 'new', results: AFTER });
  const { repo, name } = project;
  const { spec } = startParallel(repo, name);
  submitParallel(repo, name, 'eval', { spec });
  submitParallel(repo, name, 'candidate', { spec });
  const original = startRun(repo, name);
  assert.equal(original.disposition, 'review');
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([process.execPath, '-e',
    "if (process.argv.includes('--version')) console.log('harbor 0.0.1 (test)'); else process.exit(1)", '--']);
  const blocked = startRun(repo, name);
  assert.equal(blocked.disposition, 'blocked');
  assert.equal(parallelStatus(repo, name).run.id, blocked.run_id);
  project.tools.harbor(true);
  const restored = startRun(repo, name);
  assert.equal(restored.disposition, 'review');
  assert.notEqual(restored.run_id, original.run_id);
  assert.equal(parallelStatus(repo, name).run.id, restored.run_id);
});
