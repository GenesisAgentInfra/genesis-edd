import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { kitDirectory, syncEval } from '../src/eval.js';
import { callbackObservations, handoffChecks, showRun, startRun } from '../src/run.js';
import { CHANGE, dropCheck, editChecks, harborThen, readyProject } from './helpers/edd.js';
import { measurements, movie, writeCapture } from './helpers/desktop-fixture.js';
import { FAILURE, SUCCESS } from './helpers/run.js';

test('Harbor capture spans setup, calls and exceptions, and rejects unreadable streams', () => {
  execFileSync('python3', ['-B', 'tests/helpers/desktop_recording.py'], { stdio: 'pipe' });
});

test('Slack observations require exactly the callback bytes generated for that invocation', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-callbacks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'agent'));
  mkdirSync(path.join(root, 'verifier'));
  const generated = path.join(root, 'agent/callbacks.jsonl');
  const observed = path.join(root, 'verifier/behavior.json');
  const stage = { record: 2, event: { service: 'slack', name: 'block_actions' }, handoff: { record: 3 } };
  const stdin = JSON.stringify({ raw_body: 'private • 借阅' });
  const line = JSON.stringify({ record: 2, stdin }) + '\n';
  const row = { record: 2, handoff_record: 3, observation: 'matched', reason: 'private' };
  const invocation = { record: 2, stdin_sha256: createHash('sha256').update(stdin).digest('hex') };
  const behavior = (invocations = [invocation], interactions = [row]) =>
    writeFileSync(observed, JSON.stringify({ invocations, interactions }));
  const expect = (observation) => assert.deepEqual(callbackObservations(root, [stage]),
    [{ record: 2, handoff_record: 3, observation }]);
  behavior();
  expect('unknown');
  for (const invalid of [line + line, line.slice(0, -1), line + '{\n', '{"record":2}\n',
    '{"record":2,"stdin":""}\n', '{"record":2,"stdin":"{"}\n']) {
    writeFileSync(generated, invalid);
    expect('unknown');
  }
  writeFileSync(generated, line);
  expect('matched');
  behavior([invocation], [{ ...row, possible_crossed_controls: 2 }]);
  assert.deepEqual(callbackObservations(root, [stage]), [
    { record: 2, handoff_record: 3, observation: 'matched', possible_crossed_controls: 2 },
  ]);
  for (const count of ['private', 0, -2, 3, 2.25]) {
    behavior([invocation], [{ ...row, possible_crossed_controls: count }]);
    expect('matched');
  }
  behavior([invocation], [{ ...row, possible_crossed_controls: 2 }]);
  assert.deepEqual(callbackObservations(root, [{ ...stage, event: { service: 'other', name: 'block_actions' } },
    { ...stage, event: { service: 'slack', name: 'other' } }]), []);
  writeFileSync(generated, JSON.stringify({ record: 2, stdin: stdin + ' ' }) + '\n');
  expect('not_matched');
  writeFileSync(generated, line);
  for (const calls of [[], [invocation, invocation], [{ ...invocation, record: 3 }], [{ record: 2, stdin_sha256: 'short' }]]) {
    behavior(calls);
    expect('unknown');
  }
  behavior([invocation], [row, row]);
  expect('unknown');
  behavior([invocation], [{ ...row, handoff_record: 4 }]);
  expect('unknown');
  behavior([], [{ ...row, observation: 'not_matched' }]);
  expect('not_matched');
});

test('a callback belongs to one trial and the invocation in the observing verifier', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-callback-steps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const steps = ['start', 'finish'].map((name) => path.join(root, 'steps', name));
  const verifiers = steps.map((step) => path.join(step, 'verifier'));
  const stage = { record: 2, event: { service: 'slack', name: 'block_actions' } };
  const line = JSON.stringify({ record: 2, stdin: '{}' }) + '\n';
  const invocations = [{ record: 2, stdin_sha256: createHash('sha256').update('{}').digest('hex') }];
  const interactions = [{ record: 2, observation: 'matched' }];
  const expect = (observation) => assert.deepEqual(callbackObservations(root, [stage], verifiers),
    [{ record: 2, observation }]);
  for (const folder of verifiers) mkdirSync(folder, { recursive: true });
  mkdirSync(path.join(steps[1], 'agent'));
  writeFileSync(path.join(steps[1], 'agent/callbacks.jsonl'), line);
  writeFileSync(path.join(verifiers[0], 'behavior.json'), JSON.stringify({ invocations, interactions: [] }));
  writeFileSync(path.join(verifiers[1], 'behavior.json'), JSON.stringify({ interactions }));
  expect('unknown');
  writeFileSync(path.join(verifiers[1], 'behavior.json'), JSON.stringify({ invocations, interactions }));
  expect('matched');
  mkdirSync(path.join(root, 'agent'));
  writeFileSync(path.join(root, 'agent/callbacks.jsonl'), line);
  expect('unknown');
});

function desktopProject(t) {
  const { root, repo } = readyProject(t, { check: false });
  const instruction = readFileSync(path.join(root, 'evals', SUCCESS, 'instruction.md'), 'utf8').trim();
  editChecks(repo, SUCCESS, (checks) => {
    checks.journey_case = { instruction, desktop: true, world: 'Customer reporting', expected: 'Confirmation' };
  });
  return repo;
}

const metadata = measurements();

function trial(repo) {
  return startRun(repo, CHANGE, { trial: true, case: [SUCCESS], result: true });
}

function capturedTrial(t, repo, receipt, bytes = movie) {
  harborThen(t, `
    const dir = path.join(logs, 'harbor/trial-1/agent');
    (await import('node:fs')).mkdirSync(dir);
    ${writeCapture(receipt, bytes)}
  `);
  return trial(repo).cases[0];
}

test('browser evidence requires a complete, measured, visible recording for a passing attempt', (t) => {
  const repo = desktopProject(t);
  const standins = path.join(kitDirectory(repo), 'standins');
  mkdirSync(standins, { recursive: true });
  writeFileSync(path.join(standins, 'reports.json'), JSON.stringify({
    routes: [{ path: '/reports', headers_out: { 'Content-Type': 'text/html' }, body: '<main>Reports</main>' }],
  }));
  syncEval(repo, CHANGE);
  editChecks(repo, SUCCESS, (checks) => {
    checks.journey_case.services = ['reports'];
    checks.journey_case.stages = [{ record: 1, covers: [FAILURE, SUCCESS],
      needs: [{ service: 'reports', interface: 'browser', route: 'GET /reports' }] }];
    const { id, then } = checks.checks[1];
    checks.scenario.manual = [{ then, reason: 'Inspect the report page in the recording.' }];
    dropCheck(checks, id);
  });
  const missing = trial(repo).cases[0];
  assert.equal(missing.business_verdict, 'unknown');
  assert.match(missing.trials[0].desktop_recording_error, /Expected one/);
  for (const [receipt, reason] of [
    [null, /receipt/], [{ ...metadata, interrupted: true }, /complete/],
    [{ ...metadata, capture_seconds: 4 }, /duration/], [{ ...metadata, black_display: true }, /black/],
    [{ ...metadata, capture_seconds: 0 }, /complete/],
  ]) {
    const result = capturedTrial(t, repo, receipt);
    assert.equal(result.business_verdict, 'unknown');
    assert.equal(result.execution.status, 'error');
    assert.deepEqual(result.gating, { pass: 0, fail: 0, unknown: 1 });
    assert.equal(result.trials[0].desktop_recording_status, 'diagnostic');
    assert.match(result.trials[0].desktop_recording_error, reason);
  }
  const valid = capturedTrial(t, repo, metadata);
  assert.equal(valid.execution.status, 'completed');
  assert.deepEqual(valid.gating, { pass: 1, fail: 0, unknown: 0 });
  assert.equal(valid.pending_manual.length, 1);
  assert.equal(valid.business_verdict, 'unknown');
});

test('desktop-only cases still accept legacy recordings without measurements', (t) => {
  const result = capturedTrial(t, desktopProject(t), null);
  assert.equal(result.trials[0].desktop_recording_status, 'legacy');
  assert.equal(result.execution.status, 'completed');
  assert.equal(result.business_verdict, 'pass');
});

test('the run returns the local recording and stores its measurements for run show', (t) => {
  const repo = desktopProject(t);
  harborThen(t, `
    if (!argv.includes('genesis_desktop:DesktopAgent')) throw Error('Missing wrapper');
    const dir = path.join(logs, 'harbor/trial-1/agent');
    (await import('node:fs')).mkdirSync(dir);
    ${writeCapture(metadata)}
  `);
  const run = trial(repo);
  const [entry] = run.cases[0].trials;
  assert.equal(entry.status, 'completed', entry.reason);
  assert.equal(entry.desktop_recording_status, 'complete');
  assert.deepEqual(readFileSync(entry.desktop_recording), movie);
  assert.deepEqual(entry.desktop_metadata, metadata);
  const record = showRun(repo, CHANGE, { run: run.run_id }).attempts[SUCCESS][0];
  assert.equal(record.desktop_recording, 'logs/harbor/trial-1/agent/desktop.mp4');
  assert.deepEqual(record.desktop_metadata, metadata);
});

test('a requested missing or mismatched recording invalidates otherwise passing trial evidence', (t) => {
  const repo = desktopProject(t);
  const missing = trial(repo).cases[0];
  assert.equal(missing.business_verdict, 'unknown');
  assert.match(missing.trials[0].desktop_recording_error, /Expected one/);
  const changed = Buffer.from(movie);
  changed[changed.length - 1] ^= 1;
  const rejected = capturedTrial(t, repo, metadata, changed);
  assert.equal(rejected.business_verdict, 'unknown');
  assert.match(rejected.trials[0].desktop_recording_error, /checksum/);
  assert.equal(rejected.trials[0].desktop_recording, undefined);
});

for (const [description, bytes] of [
  ['a five-byte non-video', Buffer.from('movie')],
  ['an MP4 missing the last byte of its media data', movie.subarray(0, -1)],
]) {
  test(description + ' is rejected even when its size and checksum match the receipt', (t) => {
    const result = capturedTrial(t, desktopProject(t), measurements(bytes), bytes);
    assert.equal(result.business_verdict, 'unknown');
    assert.equal(result.execution.status, 'error');
    assert.equal(result.trials[0].desktop_recording_status, 'diagnostic');
    assert.match(result.trials[0].desktop_recording_error, /MP4/i);
  });
}

test('the MP4 dimensions, duration and frame count must match the receipt even with the correct digest', (t) => {
  const repo = desktopProject(t);
  for (const changed of [{ width: 128 }, { frames: 44 }, { duration_seconds: 1 }]) {
    const result = capturedTrial(t, repo, { ...metadata, ...changed });
    assert.equal(result.business_verdict, 'unknown');
    assert.equal(result.execution.status, 'error');
    assert.equal(result.trials[0].desktop_recording_status, 'diagnostic');
    assert.match(result.trials[0].desktop_recording_error, /MP4/i);
  }
  const valid = capturedTrial(t, repo, metadata);
  assert.equal(valid.trials[0].desktop_recording_status, 'complete');
  assert.equal(valid.business_verdict, 'pass');
});

test('a failed hosted attempt can expose a local diagnostic recording without publishing grades', (t) => {
  const repo = desktopProject(t);
  harborThen(t, `
    const fs = await import('node:fs');
    const dir = path.join(logs, 'attempt-1');
    fs.mkdirSync(dir);
    fs.renameSync(path.join(logs, 'harbor'), path.join(dir, 'unpublished'));
    ${writeCapture({ ...metadata, black_display: true })}
  `);
  const run = trial(repo);
  const [entry] = run.cases[0].trials;
  assert.equal(entry.status, 'missing');
  assert.equal(entry.trial_result, null);
  assert.equal(entry.desktop_recording_status, 'diagnostic');
  assert.deepEqual(readFileSync(entry.desktop_recording), movie);
  assert.equal(run.cases[0].business_verdict, 'unknown');
  assert.ok(run.warnings.some((warning) => warning.includes('stayed black')));
});

test('required transfers only grade trusted callbacks, complete calls and a consistent verifier', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-transfers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'agent'));
  mkdirSync(path.join(root, 'verifier'));
  const stage = { record: 2, event: { service: 'slack', name: 'block_actions' }, handoff: { record: 3, required: true } };
  assert.deepEqual(handoffChecks([{}, { ...stage, handoff: { record: 3 } },
    { ...stage, handoff: { record: 3, required: false } }]), []);
  assert.deepEqual(handoffChecks([stage]).map(({id, role, record}) => [id, role, record]), [['handoff.2', 'gating', 2]]);
  const stdin = JSON.stringify({ test: 'synthetic' });
  const stdin_sha256 = createHash('sha256').update(stdin).digest('hex');
  const invocations = [1, 2, 3].map((record) => ({ record, exit_status: 0, ...(record === 2 ? { stdin_sha256 } : {}) }));
  const matched = { record: 2, handoff_record: 3, observation: 'matched', handoff_result: 'pass', fields_sha256: 'b'.repeat(64) };
  const rejected = { record: 2, handoff_record: 3, observation: 'not_matched', handoff_result: 'fail' };
  const observe = (row, calls = invocations) => {
    writeFileSync(path.join(root, 'verifier/behavior.json'), JSON.stringify({ invocations: calls, interactions: [row] }));
    const [item] = callbackObservations(root, [stage]);
    assert.equal(item.fields_sha256, undefined);
    return item.handoff_result;
  };
  assert.equal(observe(matched), 'unknown');
  assert.equal(observe(rejected), 'unknown');
  writeFileSync(path.join(root, 'agent/callbacks.jsonl'), JSON.stringify({ record: 2, stdin }) + '\n');
  assert.equal(observe(matched), 'pass');
  assert.equal(observe(rejected), 'fail');
  for (const row of [matched, rejected]) {
    for (const fields of [{ exit_status: 2 }, { signal: 9 }, { stdin_sha256: 'f'.repeat(64) }]) {
      assert.equal(observe(row, invocations.map((x) => x.record === 2 ? { ...x, ...fields } : x)), 'unknown');
    }
    assert.equal(observe(row, invocations.slice(0, 2)), 'unknown');
    assert.equal(observe(row, [invocations[1], ...invocations]), 'unknown');
    assert.equal(observe({ ...row, handoff_result: 'unknown' }), 'unknown');
  }
  assert.equal(observe({ ...matched, fields_sha256: '' }), 'unknown');
  assert.equal(observe({ ...rejected, handoff_result: 'pass' }), 'unknown');
});
