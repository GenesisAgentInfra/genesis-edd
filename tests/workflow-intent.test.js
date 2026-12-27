import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executionStatusContinuation, intentStatus, mergeIntentStatuses, routeWorkflowIntent } from '../src/continuation.js';
import { routeUserPrompt } from '../src/prompt-intent.js';
import { startRun } from '../src/run.js';
import { workflowStatusForIntent } from '../src/workflow.js';
import { CHANGE, readRecord, readyProject } from './helpers/edd.js';

test('Develop, Evaluate and Twin have explicit owning lanes; unknown intent never falls back', () => {
  assert.deepEqual(routeWorkflowIntent(' Develop ').intent, 'develop');
  assert.deepEqual(routeWorkflowIntent('EVALUATE').entry_skill, 'write-eval');
  assert.deepEqual(routeWorkflowIntent('Twin').status_source, 'twin');
  assert.equal(routeWorkflowIntent('maybe'), null);
  assert.equal(routeWorkflowIntent('constructor'), null);
  assert.equal(routeWorkflowIntent('__proto__'), null);
  const unknown = workflowStatusForIntent('/missing/project', 'no-change', 'maybe');
  assert.equal(unknown.continuation.state, 'blocked');
  assert.equal(unknown.continuation.reason, 'intent_unknown');
});

test('ordinary requests route by requested scope without requiring workflow names or granting consent', () => {
  for (const [intent, skill, inputs] of [
    ['develop', 'agent-spec', [
      '系统不能因为用户催促就自动放行。请查清楚、修好，并展示修复前后的验证结果。',
      '从零做个排队提醒助手，帮我写一个命令行就能用的 Python 程序。先定验收用例，拿模拟订单跑一遍，给我看实现前后的测试结果。',
      '帮我写个小程序，用测试数据确认验收结果。',
      '帮我用 Python 写一个扫码小程序，保留原条码，先定验收用例，再用模拟商品测试。',
      '我想从头搭建一个签到系统，先写测试，最后告诉我怎么用。',
      '用Python写一个小工具，给我看改动前后的测试结果。',
      '做个工具，先定测试，再告诉我怎么用。',
      '在空目录从零做个提醒助手，用模拟数据做验收。',
      '给我做一款排班工具并跑一遍回归测试。',
      'Write a command-line tool from scratch and test it using mock orders.',
      'Create an app and verify the new behavior.',
      '实现批量导出功能并提供验收用例。', 'Fix the assistant and show the before and after results.',
      'Please repair the existing app and run the regression tests.',
      '修复应用并验证，保留现有测试。', 'Keep existing tests but fix the app and verify it.',
      '请给这个应用加导出功能，做好验收。', 'Fix this and show before and after results',
      'Implement the feature and verify it against the existing tests, without changing them.',
      'Fix the app without changing tests, then show me the results.',
    ]],
    ['evaluate', 'evaluate-only', [
      '上线前看看这个助手的实际表现，给我证据，先不要改应用或测试。', '按当前版本实测并说明影响，别直接修改。',
      'Evaluate our existing service before launch without changing code.', 'Check whether this agent is ready to ship. Do not fix it.',
      'Evaluate-only: collect results for these scenarios.',
      '我已实现一个应用，请评估一下当前表现。', '开发之前先评估当前版本。',
      'Don’t fix the app, only test it.', '先不要用 Twin-only，帮我验证应用。',
      '这个系统现在可以上线吗？先别改。', '只跑现有测试，报告结果，不修改代码。',
      'Is this ready to ship? Show me how it behaves today', 'Does the current version pass the tests?',
      '已有程序，用模拟订单跑一遍现有测试，看看实际表现。',
      '先不要写一个新程序，只评估现有应用。',
      '不要从零写个应用，跑一遍现有测试，先看看程序的实际表现。',
      '已经从零做个程序，用模拟订单评估一下现有系统。',
      '我已经写了一个程序，请用模拟订单跑一下现有测试。',
      'Run the existing tests on the current app with simulated orders.',
      '帮我做个现有程序的验收测试。', '只评估这个功能能否正常工作。', '不要补模拟服务，只跑现有用例。',
    ]],
    ['twin', 'twin-only', [
      '应用和用例都在，模拟一下支付接口，让原测试跑通。',
      '应用和测试我都有了。请补齐测试环境缺少的外部服务，让原测试跑一遍。保留判断标准。',
      '给已有用例接入模拟服务，别动已有代码。', 'Mock the missing API for the existing test suite, keep the verifier.',
      'Wire a test double into this Harbor task.', 'Twin-only',
      '应用开发好了，现有测试缺模拟服务，请补上。', '请实现一个模拟服务，帮我跑现有测试，不要改应用。',
      'Build a mock for the existing tests. Keep the application unchanged.',
      'The tests are ready but missing a service. Make them run unchanged',
      'The integration tests need a fake payment service. Keep the application and tests intact.',
      '已有用例，只缺第三方 API，可以搭个替身吗？',
      '现有测试缺服务，帮我跑通。', 'I already have a test suite. Can you mock the network for it?',
    ]],
  ]) for (const input of inputs) {
    const answer = routeUserPrompt(input);
    assert.equal(answer.intent, intent, input);
    assert.equal(answer.entry_skill, skill);
    assert.deepEqual(answer.authorization, { intent_grants_consent: false, actions: [] });
    assert.ok(!JSON.stringify(answer).includes(input));
  }
  for (const input of [null, {}, '', 'What is Twin-only?', '请解释如何验证一个应用。', '先不要用 Evaluate-only。',
    'Stop developing and explain the test suite.', 'Cancel this task.', 'What is the status of the existing tests?',
    'Do not evaluate this app.', '不要模拟任何外部服务，先看看现有测试。', 'Check the progress on the fix and tests.',
    '帮我看一下修复和验收的进展。', 'Give me a summary of the fix and its tests.', 'Tell me about Twin-only.',
    'Show me how to test the app.', '是否可以讲一下 Twin-only 怎么用？',
    '帮我写一个现有程序的测试计划。', 'Write an existing app test report.',
    '修复错别字。', '给我写一首诗', '写一份这个程序的测试报告。', '帮我做个测试报告。', 'Write a test report for this app.', 'How does the mock test suite work?', 'A'.repeat(70000)]) {
    assert.equal(routeUserPrompt(input).status, 'unmatched', input);
  }
  for (const input of ['Evaluate-only or Twin-only?', '修复应用并验证，但这次不要改代码。', '修复并验证，保持应用代码不变。',
    'Use Evaluate-only, then fix any issues and rerun the tests.']) {
    assert.equal(routeUserPrompt(input).status, 'ambiguous');
    assert.equal(routeUserPrompt(input).intent, null);
  }
});

test('the three plugin starter prompts lead to their respective workflows', () => {
  const { defaultPrompt } = JSON.parse(readFileSync(new URL('../.codex-plugin/plugin.json', import.meta.url))).interface;
  assert.deepEqual(defaultPrompt.map(prompt => routeUserPrompt(prompt).intent), ['develop', 'evaluate', 'twin']);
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
