import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executionStatusContinuation, intentStatus, mergeIntentStatuses, routeWorkflowIntent } from '../src/continuation.js';
import { startRun } from '../src/run.js';
import { workflowStatusForIntent } from '../src/workflow.js';
import { CHANGE, readRecord, readyProject } from './helpers/edd.js';

test('Develop, Evaluate and Twin have explicit owning lanes; unknown intent never falls back', () => {
  assert.deepEqual(routeWorkflowIntent(' Develop ').intent, 'develop');
  assert.deepEqual(routeWorkflowIntent('EVALUATE').entry_skill, 'write-eval');
  assert.deepEqual(routeWorkflowIntent('Twin').status_source, 'twin');
  assert.equal(routeWorkflowIntent('maybe'), null);
  const unknown = workflowStatusForIntent('/missing/project', 'no-change', 'maybe');
  assert.equal(unknown.continuation.state, 'blocked');
  assert.equal(unknown.continuation.reason, 'intent_unknown');
});

test('intent status keeps the real EDD continuation and recorded consent details', (t) => {
  const project = readyProject(t, { confirm: false });
  const runsBeforeStatus = project.tools.runs().length;
  const develop = workflowStatusForIntent(project.repo, CHANGE, 'Develop');
  const evaluate = workflowStatusForIntent(project.repo, CHANGE, 'Evaluate');
  assert.deepEqual(develop.continuation, evaluate.continuation);
  assert.deepEqual(develop.status.layers, evaluate.status.layers);
  assert.equal(develop.route.entry_skill, 'agent-spec');
  assert.equal(evaluate.route.entry_skill, 'write-eval');
  assert.equal(evaluate.authorization.intent_grants_consent, false);
  assert.ok(evaluate.authorization.actions.every((action) => typeof action.allowed === 'boolean'));
  assert.equal(project.tools.runs().length, runsBeforeStatus, 'reading intent state must not start a run');
});

test('Evaluate preserves development records without treating them as new implementation consent', () => {
  const workflow = { continuation: { state: 'continue', reason: 'implementation', message: 'Continue the loop.' },
    actions: [{ command: ['loop', 'start'], by: 'user', allowed: true, consent_recorded: true, needs: ['recorded checks consent'] }] };
  const evaluate = intentStatus('Evaluate', { workflow });
  assert.equal(evaluate.continuation.reason, 'intent_scope');
  assert.equal(evaluate.continuation.state, 'decision');
  assert.equal(evaluate.authorization.intent_grants_consent, false);
  assert.deepEqual(evaluate.status, workflow);
  assert.equal(evaluate.authorization.actions[0].consent_recorded, true);
  assert.equal(intentStatus('Develop', { workflow }).continuation.reason, 'implementation');
});

test('Twin requires its own current status and never inspects an EDD project', () => {
  const missing = workflowStatusForIntent('/no-such-project', 'unknown-change', 'Twin');
  assert.equal(missing.continuation.state, 'blocked');
  assert.equal(missing.continuation.reason, 'status_unavailable');
  assert.equal(missing.route.status_source, 'twin');
  assert.equal(missing.status, null);

  const twin = intentStatus('Twin', { twin: {
    continuation: { state: 'continue', reason: 'seed_setup', message: 'Prepare the existing task seed.' },
    actions: [{ command: ['twin', 'check'], by: 'user', allowed: false, blocked_by: ['consent_required'], needs: ['user approval'] }],
    gaps: [{ code: 'consent_required' }], warnings: ['A compatible synthetic seed is available.'],
  } });
  assert.equal(twin.continuation.reason, 'seed_setup');
  assert.equal(twin.authorization.actions[0].allowed, false);
  assert.deepEqual(twin.findings.warnings, ['A compatible synthetic seed is available.']);
});

test('merged status retains warnings and errors separately, and an error cannot be reported as complete', () => {
  const combined = mergeIntentStatuses('Evaluate', [
    { source: 'workflow', status: { continuation: { state: 'complete', reason: 'accepted', message: 'Recorded complete.' }, warnings: ['old warning'] } },
    { source: 'cloud', status: { continuation: { state: 'complete', reason: 'complete', message: 'Job finished.' }, warnings: ['new warning'], errors: [{ code: 'receipt_mismatch' }] } },
  ]);
  assert.equal(combined.continuation.state, 'blocked');
  assert.equal(combined.continuation.reason, 'status_errors');
  assert.deepEqual(combined.findings.warnings, ['old warning', 'new warning']);
  assert.deepEqual(combined.findings.errors, [{ code: 'receipt_mismatch' }]);
  assert.ok(!combined.findings.warnings.includes(combined.findings.errors[0]));
});

test('the shared status envelope preserves Cloud verification dimensions and action authorization facts', () => {
  const action = { command: ['run', 'check'], by: 'user', allowed: false, blocked_by: ['consent_required'],
    needs: ['explicit run consent'], effect: 'creates_remote_job', needed: true, consent_recorded: false };
  const cloud = { continuation: { state: 'blocked', reason: 'receipt_mismatch', message: 'The saved receipt does not match.' },
    mode: 'check', source: 'cloud', runtime: 'instabox', checked: true, runtime_ready: true,
    application_verified: false, eval_eligible: false, error: { code: 'receipt_mismatch' }, actions: [action] };
  const result = mergeIntentStatuses('Evaluate', [{ source: 'workflow', status: { continuation: { state: 'continue', reason: 'implementation', message: 'Keep working.' } } },
    { source: 'cloud', status: cloud }], { source: 'workflow' });
  assert.equal(result.continuation.state, 'blocked');
  assert.equal(result.findings.errors[0].code, 'receipt_mismatch');
  assert.deepEqual(result.sources.find((entry) => entry.source === 'cloud').status, cloud);
  assert.equal(result.authorization.actions[0].effect, 'creates_remote_job');
  assert.equal(result.authorization.actions[0].consent_recorded, false);
  assert.equal(result.sources[1].status.checked, true);
  assert.equal(result.sources[1].status.application_verified, false);
  assert.equal(result.sources[1].status.eval_eligible, false);
});

test('saved execution recovery separates Verify, validated Check, eligible Eval and missing evidence', () => {
  const check = { status: 'checked', execution_status: 'complete', mode: 'check', runtime_ready: true,
    eval_eligible: false, application_verified: false };
  assert.equal(executionStatusContinuation({ stage: 'complete', mode: 'verify' }).reason, 'verification_complete');
  assert.equal(executionStatusContinuation({ stage: 'complete', mode: 'verify', runtime_ready: true }).reason, 'verification_evidence_mismatch');
  assert.equal(executionStatusContinuation(check).reason, 'runtime_check_complete');
  assert.equal(executionStatusContinuation({ stage: 'complete', mode: 'check', runtime_ready: true }).state, 'blocked');
  assert.equal(executionStatusContinuation({ stage: 'complete', mode: 'eval', eval_eligible: true }).reason, 'evaluation_evidence_ready');
  assert.equal(executionStatusContinuation({ stage: 'complete', mode: 'eval', eval_eligible: false }).state, 'blocked');
  for (const status of [check, { stage: 'complete', mode: 'verify' }, { stage: 'complete', mode: 'eval', eval_eligible: true }]) {
    assert.notEqual(executionStatusContinuation(status).state, 'complete', 'the owning workflow still decides completion');
  }
  const broken = { status: 'blocked', stage: 'vm_receipt_invalid', execution_status: 'blocked', runtime_ready: false };
  assert.equal(executionStatusContinuation(broken).state, 'blocked');
});

test('execution recovery with a known job is inspect-only and an unknown submission never resends', () => {
  const job = '0123456789abcdef0123456789abcdef';
  for (const stage of ['queued', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve', 'download', 'cleanup']) {
    const result = executionStatusContinuation({ job, stage, mode: 'eval', source: 'cloud', runtime: 'instabox' });
    assert.equal(result.state, 'inspect', stage);
    assert.match(result.message, /GET/);
  }
  assert.equal(executionStatusContinuation({ stage: 'submitting', mode: 'eval' }).reason, 'execution_job_unknown');
  assert.equal(executionStatusContinuation({ stage: 'outcome_unknown_blocked', mode: 'eval' }).state, 'blocked');
  assert.equal(executionStatusContinuation({ job, stage: 'complete', mode: 'unknown' }).reason, 'unsupported_mode');
  assert.equal(executionStatusContinuation({ job, stage: 'run', mode: 'unknown' }).reason, 'unsupported_mode');
  assert.equal(executionStatusContinuation({ job, stage: 'run', mode: 'eval', runtime: 'docker' }).reason, 'unsupported_runtime');
  assert.equal(executionStatusContinuation({ job, stage: 'failed', mode: 'eval' }).reason, 'execution_failed');
});

test('mismatched execution identity stays blocked when warnings or a completed workflow are merged', () => {
  const identity = { job: '0123456789abcdef0123456789abcdef', mode: 'check', source: 'cloud', runtime: 'instabox',
    input_sha256: 'a'.repeat(64), service_bindings: {} };
  const status = { ...identity, status: 'checked', execution_status: 'complete', mode: 'check', runtime_ready: true,
    eval_eligible: false, application_verified: false, warnings: ['Synthetic warning.'] };
  for (const field of ['job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings']) {
    const wrong = { ...identity, [field]: field === 'service_bindings' ? { gitlab: {} } : 'different' };
    const result = mergeIntentStatuses('Evaluate', [
      { source: 'workflow', status: { continuation: { state: 'complete', reason: 'accepted' } } },
      { source: 'cloud', status, expectedIdentity: wrong },
    ]);
    assert.equal(result.continuation.reason, 'execution_identity_mismatch', field);
    assert.equal(result.continuation.state, 'blocked');
    assert.deepEqual(result.findings.warnings, ['Synthetic warning.']);
  }
});

test('an unfinished latest run remains inspect-only through the Evaluate route', (t) => {
  const project = readyProject(t, { confirm: false });
  const run = startRun(project.repo, CHANGE, { trial: true });
  const record = readRecord(run);
  const runsBeforeStatus = project.tools.runs().length;
  rmSync(path.join(run.directory, 'run.json'));
  const index = path.join(project.runs, 'index.jsonl');
  const entries = readFileSync(index, 'utf8').trim().split('\n').map(JSON.parse);
  writeFileSync(index, `${entries.filter((entry) => !(entry.run_id === record.run.run_id && entry.event === 'finish'))
    .map((entry) => JSON.stringify(entry)).join('\n')}\n`);

  const status = workflowStatusForIntent(project.repo, CHANGE, 'Evaluate');
  assert.deepEqual([status.continuation.state, status.continuation.reason], ['inspect', 'unfinished_run']);
  assert.equal(status.continuation.run, record.run.run_id);
  assert.equal(status.status.layers.ledger.latest.unfinished, true);
  assert.equal(project.tools.runs().length, runsBeforeStatus, 'recovery reads recorded state and does not launch a duplicate');
});

test('Cloud workflow status does not probe local Docker while an eval check is pending', (t) => {
  const project = readyProject(t, { check: false, confirm: false });
  const directory = mkdtempSync(path.join(os.tmpdir(), 'edd-intent-docker-probe-'));
  const dockerLog = path.join(directory, 'docker.log');
  const bin = path.join(directory, 'bin');
  mkdirSync(bin);
  const docker = path.join(bin, 'docker');
  writeFileSync(docker, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}\nexit 1\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  const oldURL = process.env.GENESIS_EDD_RUNNER_URL;
  const oldToken = process.env.GENESIS_EDD_RUNNER_TOKEN;
  process.env.PATH = [bin, oldPath].filter(Boolean).join(path.delimiter);
  process.env.GENESIS_EDD_RUNNER_URL = 'https://runner.invalid';
  process.env.GENESIS_EDD_RUNNER_TOKEN = 'synthetic-test-ticket';
  t.after(() => {
    process.env.PATH = oldPath;
    if (oldURL === undefined) delete process.env.GENESIS_EDD_RUNNER_URL;
    else process.env.GENESIS_EDD_RUNNER_URL = oldURL;
    if (oldToken === undefined) delete process.env.GENESIS_EDD_RUNNER_TOKEN;
    else process.env.GENESIS_EDD_RUNNER_TOKEN = oldToken;
    rmSync(directory, { recursive: true, force: true });
  });

  const status = workflowStatusForIntent(project.repo, CHANGE, 'Evaluate', { backend: 'instabox' });
  assert.equal(status.status.layers.machine.docker, null);
  const proof = status.status.actions.find((action) => action.command[0] === 'eval' && action.command[1] === 'check');
  assert.equal(proof.allowed, true, JSON.stringify(proof.blocked_by));
  assert.deepEqual(proof.command.slice(-3), ['--env', 'instabox', '--plan-upload']);
  assert.ok(!proof.needs.includes('upload_authorization'));
  assert.deepEqual(proof.satisfies, ['upload_plan']);
  assert.match(proof.note, /one approval/);
  assert.equal(existsSync(dockerLog), false, existsSync(dockerLog) ? readFileSync(dockerLog, 'utf8') : '');
});
