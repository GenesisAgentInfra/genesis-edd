import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { acceptLoop, loopStatus, strengthOf } from '../src/loop.js';
import { AFTER, CHANGE, readRecord } from './helpers/edd.js';
import { CONSENT, changeCode, fullRun, inLoop, reviewRun } from './helpers/loop.js';

test('loop report, status and acceptance retain actual evidence and separate formal signoff', (t) => {
  const project = inLoop(t);
  changeCode(project.repo, AFTER, 'Synthetic confidence case');
  const result = fullRun(project.repo);
  let status = loopStatus(project.repo, CHANGE);
  assert.equal(status.confidence.status, 'passed');
  assert.equal(status.confidence.human.signoff.status, 'pending');
  assert.equal(status.confidence.mapping.status, 'current');
  assert.equal(status.confidence.mapping.entries.length, 2);
  assert.equal(status.strength.attempts, 1);
  assert.equal(status.strength.single_sample, true);
  assert.ok(status.confidence.requirements.every((entry) => entry.source.kind === 'user' && entry.status === 'explicit'));
  const report = readFileSync(result.report.file, 'utf8');
  assert.match(report, /## Confidence/);
  assert.match(report, /Recorded attempts \| Source \| Execution/);
  assert.match(report, /Manual observations and final reviews are not formal signoff/);
  reviewRun(project, result.run_id, { reviewer: 'human', by: 'Synthetic Reviewer' });
  status = loopStatus(project.repo, CHANGE);
  assert.equal(status.confidence.human.reviews[0].signoff, false);
  assert.equal(status.confidence.human.signoff.status, 'pending');
  const accepted = acceptLoop(project.repo, CHANGE, { run: result.run_id, ...CONSENT }).accepted;
  assert.equal(accepted.confidence.human.signoff.status, 'recorded');
  assert.equal(accepted.confidence.human.signoff.by, CONSENT.by);
  assert.equal(accepted.confidence.signed, true);
  assert.equal(loopStatus(project.repo, CHANGE).confidence.human.signoff.status, 'recorded');
  assert.deepEqual(accepted.strength.attempts_by_case, readRecord(result).run.environment_ref.attempts_by_case);
});

test('technical modes and trial cannot be reviewed or accepted as a loop eval', (t) => {
  const project = inLoop(t);
  changeCode(project.repo, AFTER, 'Synthetic mode eligibility case');
  const result = fullRun(project.repo);
  const file = path.join(project.runs, result.run_id, 'run.json');
  const original = JSON.parse(readFileSync(file, 'utf8'));
  for (const mode of ['verify', 'check', 'trial', 'unsupported']) {
    writeFileSync(file, JSON.stringify({ ...original, mode }));
    const status = loopStatus(project.repo, CHANGE);
    assert.equal(status.runs.some((entry) => entry.run_id === result.run_id), false);
    assert.equal(status.confidence.status, 'blocked');
    assert.equal(status.confidence.eligibility.mode, mode);
    assert.equal(status.confidence.acceptance_eligible, false);
    assert.throws(() => reviewRun(project, result.run_id), (error) => error.gaps?.some((entry) => entry.code === 'run_not_eval'));
    assert.throws(() => acceptLoop(project.repo, CHANGE, { run: result.run_id, ...CONSENT }), (error) => error.gaps?.some((entry) => entry.code === 'run_not_eval'));
  }
  writeFileSync(file, JSON.stringify({ ...original, side: 'trial' }));
  assert.throws(() => acceptLoop(project.repo, CHANGE, { run: result.run_id, ...CONSENT }), (error) => error.gaps?.some((entry) => entry.code === 'trial_not_acceptable'));
});

test('strengthOf preserves actual counts for light runs and blocks missing evidence', () => {
  const run = { run_id: 'synthetic-repeat', side: 'head', execution_status: 'completed', verdict: 'pass',
    environment_ref: { attempts_by_case: { repeated: 4 }, run_plan: { tier: 'light', attempts: 1 } } };
  const comparison = [{ case: 'repeated', check: 'c1', role: 'gating', after_counts: { pass: 4, fail: 0, unknown: 0 } }];
  const strength = strengthOf(run, comparison, 'light');
  assert.equal(strength.attempts, 4);
  assert.match(strength.sentence, /ran 4 times/);
  assert.equal(strengthOf(run, [], 'light').status, 'blocked');
});

test('a passing aggregate with inconsistent actual attempt evidence blocks acceptance', (t) => {
  const project = inLoop(t);
  changeCode(project.repo, AFTER, 'Synthetic evidence conflict');
  const result = fullRun(project.repo);
  reviewRun(project, result.run_id);
  const file = path.join(project.runs, result.run_id, 'run.json');
  const recorded = JSON.parse(readFileSync(file, 'utf8'));
  const id = Object.keys(recorded.environment_ref.attempts_by_case)[0];
  recorded.environment_ref.attempts_by_case[id] = 4;
  writeFileSync(file, JSON.stringify(recorded));
  const status = loopStatus(project.repo, CHANGE);
  assert.equal(status.confidence.status, 'blocked');
  assert.equal(status.suggestion, null);
  assert.ok(status.gates.accept.some((entry) => entry.code === 'eval_evidence_incomplete'));
  assert.throws(() => acceptLoop(project.repo, CHANGE, { run: result.run_id, ...CONSENT }),
    (error) => error.gaps?.some((entry) => entry.code === 'eval_evidence_incomplete'));
});
