import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { acceptLoop, startLoop } from '../src/loop.js';
import { parallelStatus, startParallel, submitParallel } from '../src/parallel.js';
import { startRun } from '../src/run.js';
import { AFTER, BEFORE, CHANGE, confirmChecks, readyProject, setResults } from './helpers/edd.js';
import { SUCCESS } from './helpers/run.js';
import { reviewRun } from './helpers/loop.js';

function joined(t, results, settings = {}, plan = {}) {
  const project = readyProject(t, { mode: 'new', results, confirm: false, ...settings });
  const { repo } = project;
  const { spec } = startParallel(repo, CHANGE);
  const result = confirmChecks(project, { evaluator: true, by: 'evaluator', ref: 'independent authored plan', ...plan });
  assert.equal(result.confirmation.confirmed.actor, 'evaluator');
  submitParallel(repo, CHANGE, 'eval', { spec });
  const { candidate } = submitParallel(repo, CHANGE, 'candidate', { spec });
  return { ...project, spec, candidate };
}

test('a reviewed first candidate can be accepted with no baseline or repair loop', (t) => {
  const project = joined(t, AFTER);
  const run = startRun(project.repo, CHANGE);
  assert.deepEqual([run.verdict, run.disposition, run.baseline], ['pass', 'review', null]);
  assert.equal(startRun(project.repo, CHANGE).run_id, run.run_id);
  const accept = () => acceptLoop(project.repo, CHANGE, { run: run.run_id, by: 'owner', ref: 'confirmed after review' });
  assert.throws(accept, /final review/i);
  reviewRun(project, run.run_id);
  assert.equal(accept().accepted.run_id, run.run_id);
  assert.ok(!existsSync(path.join(project.root, 'loop.json')));
  writeFileSync(path.join(run.directory, 'compare.json'), '{}');
  assert.throws(accept, /evidence/);
});

test('a verified first candidate failure can anchor a native repair loop', (t) => {
  const project = joined(t, BEFORE);
  const first = startRun(project.repo, CHANGE);
  assert.equal(first.disposition, 'repair');
  startLoop(project.repo, CHANGE, { by: 'owner', ref: 'repair request' });
  setResults(project.repo, AFTER);
  submitParallel(project.repo, CHANGE, 'candidate', { spec: project.spec, replaces: project.candidate.digest });
  const next = startRun(project.repo, CHANGE);
  assert.equal(next.verdict, 'pass', JSON.stringify(next));
  assert.equal(next.in_loop, true);
  reviewRun(project, next.run_id);
  assert.equal(acceptLoop(project.repo, CHANGE, { run: next.run_id, by: 'owner', ref: 'confirmed after repair' }).accepted.run_id, next.run_id);
});

test("the evaluator's seal does not authorize live services or open a repair loop on missing access", (t) => {
  const project = joined(t, AFTER, { live: [SUCCESS] }, { attempts: 1 });
  assert.throws(() => startRun(project.repo, CHANGE), (error) => error.gaps.some((gap) => gap.code === 'cost_unapproved'));
  assert.throws(() => startLoop(project.repo, CHANGE, { by: 'owner', ref: 'repair request' }),
    (error) => error.gaps.some((gap) => gap.code === 'parallel_repair_unproved'));
  const run = startRun(project.repo, CHANGE, { approvedBy: 'owner', ref: 'approved this live test' });
  assert.equal(run.verdict, 'pass');
  assert.equal(run.cost_approval.by, 'owner');
});

test('a live run with an unfinished receipt requires reconciliation; its retry points to the original run', (t) => {
  const project = joined(t, AFTER, { live: [SUCCESS] }, { attempts: 1 });
  const options = { approvedBy: 'owner', ref: 'original live access' };
  const first = startRun(project.repo, CHANGE, options);
  const indexFile = path.join(project.runs, 'index.jsonl');
  const index = readFileSync(indexFile, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  const start = index.find((entry) => entry.event === 'start' && entry.run_id === first.run_id);
  assert.equal(start.parallel.join, first.parallel.join);
  assert.deepEqual(start.parallel.live_cases, [SUCCESS]);

  // The host dies after run.json, before the append that commits its digest.
  writeFileSync(indexFile, index.filter((entry) => entry.event !== 'finish').map((entry) => JSON.stringify(entry) + '\n').join(''));
  assert.equal(parallelStatus(project.repo, CHANGE).state, 'interrupted');
  assert.throws(() => acceptLoop(project.repo, CHANGE, { run: first.run_id, by: 'owner', ref: 'review' }),
    (error) => error.gaps.some((gap) => gap.code === 'candidate_record_invalid'));
  const calls = project.tools.runs().length;
  assert.throws(() => startRun(project.repo, CHANGE, options), /may have produced external effects/);

  // Only the durable start record survives. Losing the directory does not
  // erase the join, downgrade the risk or authorize a duplicate live call.
  rmSync(first.directory, { recursive: true, force: true });
  assert.equal(parallelStatus(project.repo, CHANGE).state, 'lost');
  assert.throws(() => startRun(project.repo, CHANGE, options), /may have produced external effects/);
  assert.throws(() => startRun(project.repo, CHANGE, { retryAfter: first.run_id }), /reconciliation/);
  assert.equal(project.tools.runs().length, calls);
  const retry = startRun(project.repo, CHANGE, { retryAfter: first.run_id, approvedBy: 'owner', ref: 'checked external fixture IDs' });
  assert.notEqual(retry.run_id, first.run_id);
  assert.equal(retry.parallel.retry_after, first.run_id);
  assert.equal(retry.cost_approval.ref, 'checked external fixture IDs');
  assert.equal(startRun(project.repo, CHANGE, options).run_id, retry.run_id);
});

test('an altered candidate record cannot hide its joined live run', (t) => {
  const project = joined(t, AFTER, { live: [SUCCESS] }, { attempts: 1 });
  const options = { approvedBy: 'owner', ref: 'live consent' };
  const first = startRun(project.repo, CHANGE, options);
  const record = path.join(first.directory, 'run.json');
  const edited = JSON.parse(readFileSync(record, 'utf8'));
  delete edited.parallel;
  writeFileSync(record, JSON.stringify(edited));
  assert.equal(parallelStatus(project.repo, CHANGE).state, 'lost');
  assert.throws(() => startRun(project.repo, CHANGE, options), /may have produced external effects/);
  assert.throws(() => acceptLoop(project.repo, CHANGE, { run: first.run_id, by: 'owner', ref: 'review' }),
    (error) => error.gaps.some((gap) => gap.code === 'candidate_record_invalid'));
});
