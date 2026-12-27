import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { continuationHook, followTask, pauseTask, readSession } from '../src/continuation-session.js';
import { CHANGE, git, readyProject } from './helpers/edd.js';
import { ROOT } from '../src/project.js';

const ongoing = { continuation: { state: 'continue', reason: 'eval_authoring', message: 'Finish the adapter and verifier.' } };
function host(t) {
  const cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'edd-host-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const home = path.join(cwd, 'state');
  const input = { session_id: 'test-session', cwd, turn_id: 'prompt-1' };
  const hook = (hook_event_name, extra = {}, status = () => ongoing) => continuationHook({ ...input, hook_event_name, ...extra }, { home, status });
  const follow = (repo = cwd, change = 'test-change') => followTask(repo, change, { session: input.session_id, scope: 'development', ref: 'user asked to develop', home });
  return { cwd, home, input, hook, follow };
}

test('an unbound chat and standalone question are untouched; a development binding catches a next-steps-only final', async (t) => {
  const h = host(t);
  assert.equal(h.follow().reason, 'hook_not_seen');
  const startup = await h.hook('SessionStart');
  assert.ok(startup.hookSpecificOutput.additionalContext.includes(path.join(ROOT, 'skills/agent-spec/scripts/run.mjs')));
  await h.hook('UserPromptSubmit');
  const unexpected = () => { throw new Error('Unbound work must not inspect the workflow.'); };
  assert.deepEqual(await h.hook('Stop', {}, unexpected), {});
  assert.throws(() => followTask(h.cwd, 'test-change', { home: h.home, session: h.input.session_id, scope: 'spec', ref: 'just write a spec' }), /standalone/);
  assert.equal(h.follow().active, true);
  const result = await h.hook('Stop', { last_assistant_message: 'Next I should finish the adapter.' });
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /eval_authoring/);
  assert.match(result.reason, /exact failed call/);
  assert.deepEqual(await h.hook('Stop', { session_id: 'another-session' }, unexpected), {});
  assert.deepEqual(await h.hook('Stop', { turn_id: 'another-prompt' }, unexpected), {});
});

test('fresh prompt hook and route CLI agree without a project, stored prompts or an automatic binding', (t) => {
  const { cwd, home, input } = host(t);
  const env = { ...process.env, GENESIS_EDD_SKIP_MAP: '1', GENESIS_EDD_SESSION_HOME: home };
  for (const [prompt, entry] of [
    ['请修复这个缺陷并提供回归验证结果', 'agent-spec'],
    ['从零做个排队助手，先写验收用例，再拿模拟订单跑一遍测试。', 'agent-spec'],
    ['请评估现有程序的表现，只看结果，先不改代码', 'evaluate-only'],
    ['请帮我的测试补齐缺少的服务，保留判断标准', 'twin-only'],
  ]) {
    const request = prompt + ' PRIVATE_REQUEST';
    const route = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'workflow', 'route', '--stdin'],
      { cwd, env, encoding: 'utf8', input: request });
    assert.equal(route.status, 0, route.stderr);
    assert.equal(JSON.parse(route.stdout).entry_skill, entry);
    const hook = spawnSync(process.execPath, [path.join(ROOT, 'hooks/continuation.mjs')], {
      cwd, env, encoding: 'utf8', input: JSON.stringify({ ...input, hook_event_name: 'UserPromptSubmit', prompt: request }),
    });
    assert.equal(hook.status, 0, hook.stderr);
    const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
    assert.ok(context.includes(JSON.stringify(path.join(ROOT, 'skills', entry, 'SKILL.md'))), context);
    assert.match(context, /Routing grants no/);
    if (entry !== 'agent-spec') assert.doesNotMatch(context, /workflow follow/);
    const session = readSession(input.session_id, { home });
    assert.equal(session.active, false);
    assert.doesNotMatch(route.stdout + hook.stdout + JSON.stringify(session), /PRIVATE_REQUEST/);
    assert.deepEqual(readdirSync(cwd), ['state']);
  }
});

test('unrelated prompts stay quiet and conflicting requests never suggest binding a development task', async (t) => {
  const h = host(t);
  assert.deepEqual(await h.hook('UserPromptSubmit', { prompt: '先不要用 Evaluate-only。' }), {});
  const result = await h.hook('UserPromptSubmit', { prompt: 'Evaluate-only or Twin-only?' });
  assert.match(result.hookSpecificOutput.additionalContext, /conflicting scope/);
  assert.doesNotMatch(result.hookSpecificOutput.additionalContext, /workflow follow/);
  assert.equal(readSession(h.input.session_id, { home: h.home }).active, false);
});

test('user prompts, interruptions, workspace switches and ended sessions cannot inherit a stale active task', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  await h.hook('UserPromptSubmit', { turn_id: 'prompt-2', prompt: 'Stop developing and explain the design.' });
  assert.deepEqual(await h.hook('Stop', { turn_id: 'prompt-2' }), {});
  h.follow();
  await h.hook('Interrupt');
  assert.deepEqual(await h.hook('Stop', { turn_id: 'prompt-2' }), {});
  h.follow();
  assert.deepEqual(await h.hook('Stop', { cwd: os.homedir(), turn_id: 'prompt-2' }), {});
  await h.hook('SessionEnd');
  assert.equal(readSession(h.input.session_id, { home: h.home }), null);
});

test('compaction preserves tracking; automatic corrections are bounded and cannot be reset by following again', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  assert.equal((await h.hook('Stop')).decision, 'block');
  await h.hook('SessionStart', { source: 'compact' });
  h.follow();
  assert.equal((await h.hook('Stop', { stop_hook_active: true })).decision, 'block');
  assert.equal((await h.hook('Stop', { stop_hook_active: true })).decision, 'block');
  assert.equal(h.follow().reason, 'correction_limit');
  // A real decision reached on the last correction must still pass normally.
  assert.deepEqual(await h.hook('Stop', {}, () => ({ continuation: { state: 'decision', reason: 'checks_confirmation' } })), {});
  const capped = await h.hook('Stop', { stop_hook_active: true });
  assert.equal(capped.decision, undefined);
  assert.match(capped.systemMessage, /not completion/);
  assert.deepEqual(await h.hook('Stop'), {});
  await h.hook('UserPromptSubmit');
  assert.equal(h.follow().corrections_remaining, 3);
});

test('actual decisions, exhausted budgets, stopped loops and acceptance are never overridden', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  for (const [state, reason] of [['decision', 'checks_confirmation'], ['decision', 'budget'], ['decision', 'acceptance'], ['blocked', 'prerequisites'], ['stopped', 'loop_ended'], ['complete', 'accepted']]) {
    assert.deepEqual(await h.hook('Stop', {}, () => ({ continuation: { state, reason } })), {});
  }
  assert.equal(readSession(h.input.session_id, { home: h.home }).corrections, 0);
  assert.equal((await h.hook('Stop', {}, () => ({ continuation: { state: 'inspect', reason: 'unfinished_run', message: 'Inspect the original process.' } }))).decision, 'block');
});

test('a new user prompt arriving during status inspection wins over an older stop check', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  let finish;
  const pending = h.hook('Stop', {}, () => new Promise((resolve) => { finish = resolve; }));
  await h.hook('UserPromptSubmit', { turn_id: 'prompt-2', prompt: 'Cancel this task.' });
  finish(ongoing);
  assert.deepEqual(await pending, {});
  assert.equal(readSession(h.input.session_id, { home: h.home }).active, false);
});

test('an actual unanswered question can pause tracking without recording user consent', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  const options = { session: h.input.session_id, reason: 'awaiting_user', ref: 'delivered access question', home: h.home };
  assert.throws(() => pauseTask(h.cwd, 'test-change', options), /concrete question/);
  const result = pauseTask(h.cwd, 'test-change', { ...options, question: 'May the smoke test use the named test workspace?' });
  assert.equal(result.active, false);
  assert.deepEqual(await h.hook('Stop'), {});
  assert.equal(readSession(h.input.session_id, { home: h.home }).pause.reason, 'awaiting_user');
});

test('external pause needs failure and recovery evidence and cannot abandon independent work', async (t) => {
  const h = host(t);
  await h.hook('UserPromptSubmit'); h.follow();
  const options = { session: h.input.session_id, reason: 'external_block', ref: 'observed tool failure', home: h.home };
  assert.throws(() => pauseTask(h.cwd, 'test-change', options), /--evidence/);
  const evidence = path.join(h.cwd, 'failure.json');
  const failure = { category: 'access_denied', operation: 'deployment access probe', observed_error: '403', recovery_attempt: 'Checked the authorized account; access is absent.', blocked_work: 'Deployment', independent_work: ['finish local verifier'] };
  writeFileSync(evidence, JSON.stringify(failure));
  assert.throws(() => pauseTask(h.cwd, 'test-change', { ...options, evidence }), /independent work/);
  writeFileSync(evidence, JSON.stringify({ ...failure, category: 'invocation_error', independent_work: [] }));
  assert.throws(() => pauseTask(h.cwd, 'test-change', { ...options, evidence }), /Invocation errors/);
  writeFileSync(evidence, JSON.stringify({ ...failure, independent_work: [] }));
  const paused = pauseTask(h.cwd, 'test-change', { ...options, evidence });
  assert.equal(paused.active, false);
  assert.equal(paused.failure.verification, 'agent_reported');
  assert.deepEqual(await h.hook('Stop'), {});
  h.follow();
  assert.equal(pauseTask(h.cwd, 'test-change', { ...options, reason: 'user_stop', ref: 'user said stop' }).active, false);
});

test('hook command and CLI use the same session record and real workflow without changing application or approvals', (t) => {
  const project = readyProject(t, { confirm: false, check: false, unconnected: ['submit-failure-s1', 'submit-success-s1'] });
  const { home } = host(t);
  const env = { ...process.env, GENESIS_EDD_SESSION_HOME: home, CLAUDE_PLUGIN_ROOT: ROOT };
  const input = { session_id: 'integration-session', cwd: project.repo, turn_id: 'integration-prompt' };
  const before = git(project.repo, ['status', '--porcelain']);
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'hooks/codex.json'), 'utf8'));
  const runHook = (event, malformed = null) => {
    const command = manifest.hooks[event][0].hooks[0].command;
    const result = spawnSync(command, { shell: true, input: malformed ?? JSON.stringify({ ...input, hook_event_name: event }), encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  runHook('UserPromptSubmit');
  const followed = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'workflow', 'follow', CHANGE, '--repo', project.repo,
    '--session', input.session_id, '--scope', 'development', '--ref', 'synthetic development request'], { encoding: 'utf8', env });
  assert.equal(followed.status, 0, followed.stderr);
  assert.equal(JSON.parse(followed.stdout).active, true);
  assert.equal(runHook('Stop').decision, 'block');
  assert.match(runHook('Stop', '{invalid').systemMessage, /check unavailable/);
  assert.equal(git(project.repo, ['status', '--porcelain']), before);
  assert.equal(project.tools.runs().length, 0);
  runHook('Interrupt');
  assert.deepEqual(runHook('Stop'), {});
});
