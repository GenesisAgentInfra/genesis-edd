import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changeEnvironment } from '../src/change-environment.js';
import { checkEval, startRun } from '../src/run.js';
import { validateEval } from '../src/eval.js';
import { evaluateOnly } from '../src/evaluate-only.js';
import { cli, readyProject } from './helpers/edd.js';

function setup(t, options) {
  const project = readyProject(t, options);
  const { repo, root, name } = project;
  const previous = process.env.GENESIS_EDD_RUNNER_URL;
  process.env.GENESIS_EDD_RUNNER_URL = 'invalid';
  t.after(() => {
    if (previous === undefined) delete process.env.GENESIS_EDD_RUNNER_URL;
    else process.env.GENESIS_EDD_RUNNER_URL = previous;
  });
  const invoke = (group, verb, ...flags) => cli([group, verb, name, '--repo', repo, ...flags]);
  const preference = path.join(root, 'verification/environment.json');
  return { ...project, preference, invoke };
}

test('status, check and evaluate-only preview a proof provider without creating or overwriting a choice', async (t) => {
  const { repo, name, root, preference, invoke } = setup(t);
  const before = readdirSync(root);
  const status = invoke('workflow', 'status', '--env', 'cloud');
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.json.layers.machine.backend, 'instabox');
  assert.equal(status.json.layers.machine.docker, null);
  assert.equal(status.json.layers.packages.ready_for_run, false);
  assert.ok(status.json.layers.packages.waiting_for_check.length);
  const proof = status.json.actions.find(({ command }) => command[1] === 'check');
  assert.deepEqual(proof.command.slice(-3), ['--env', 'instabox', '--plan-upload']);
  assert.ok(!proof.needs.includes('upload_authorization'));
  assert.deepEqual(proof.satisfies, ['upload_plan']);
  assert.match(proof.note, /one approval/);
  assert.equal(invoke('eval', 'validate', '--env', 'instabox').json.ready_for_run, false);
  const pending = (await evaluateOnly(repo, name, { env: 'cloud' })).stages.write_eval;
  assert.equal(pending.status, 'incomplete');
  assert.equal(pending.command.at(-1), '--plan-upload');
  assert.equal(pending.command.includes('--authorize-upload'), false);
  assert.deepEqual(readdirSync(root), before);
  assert.equal(existsSync(preference), false);
  assert.equal(invoke('run', 'start', '--trial').status, 2);
  assert.equal(invoke('eval', 'check', '--env', 'cloud').json.code, 'upload_not_authorized');
  assert.equal(validateEval(repo, name).ready_for_run, false);
  assert.throws(() => checkEval(repo, name), { code: 'upload_not_authorized' });
  assert.throws(() => startRun(repo, name, { trial: true }), { code: 'upload_not_authorized' });
  const stamp = statSync(preference).mtimeMs;
  const local = cli(['workflow', 'check', 'write-eval', name, '--env', 'docker', '--repo', repo]);
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.json.layers.packages.ready_for_run, true);
  assert.equal(invoke('eval', 'validate', '--env', 'docker').json.ready_for_run, true);
  assert.equal(invoke('eval', 'validate').json.ready_for_run, false);
  assert.equal(invoke('workflow', 'status').json.layers.machine.backend, 'instabox');
  assert.equal((await evaluateOnly(repo, name)).stages.write_eval.status, 'incomplete');
  assert.equal((await evaluateOnly(repo, name, { env: 'docker' })).stages.write_eval.status, 'ready');
  assert.equal(statSync(preference).mtimeMs, stamp);
  assert.equal(changeEnvironment(repo, name), 'instabox');
});

test('a change remembers the selected backend only; every inherited upload needs fresh consent', (t) => {
  const { repo, name, tools, invoke, preference } = setup(t, { check: false, layout: 'project' });
  const attempts = tools.runs().length;
  const builds = tools.dockerBuilds().length;
  assert.equal(invoke('eval', 'check', '--env', 'instabox', '--authorize-upload', '--yes').json.code, 'cloud_host_env_unsupported');
  assert.deepEqual(JSON.parse(readFileSync(preference)), { format: 'genesis.change-environment/1', env: 'instabox' });
  assert.equal(changeEnvironment(repo, 'another-change'), undefined);
  for (const args of [['eval', 'check'], ['run', 'verify', '--input', 'missing.json'], ['run', 'verify', '--proposal', 'missing.json'],
    ['run', 'start', '--trial'], ['run', 'start', '--trial', '--yes'], ['run', 'start', '--env', 'cloud', '--trial']]) {
    assert.equal(invoke(...args).json.code, 'upload_not_authorized', args.join(' '));
  }
  for (const args of [['eval', 'check'], ['run', 'start', '--trial']]) {
    const result = invoke(...args, '--authorize-upload');
    assert.ok(result.json.gaps.some((gap) => gap.code === 'runner_access_missing'), result.stderr);
  }
  assert.equal(tools.runs().length, attempts);
  assert.equal(tools.dockerBuilds().length, builds);
  const local = invoke('eval', 'check', '--env', 'docker');
  assert.equal(local.status, 0, local.stderr);
  assert.equal(changeEnvironment(repo, name), 'docker');
  assert.equal(invoke('run', 'start', '--trial').json.execution_status, 'completed');
  assert.equal(invoke('workflow', 'status').json.layers.machine.backend, 'docker');
});

test('prepare previews are inert; verify passes explicit and inherited Cloud authorization without forwarding host variables', (t) => {
  const { repo, name, tools, invoke, preference } = setup(t, { check: false });
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ engines: { node: '22' }, scripts: { start: 'node app.js' } }));
  writeFileSync(path.join(repo, 'package-lock.json'), '{}');
  const prepare = (...flags) => cli(['prepare', name, '--repo', repo, '--interface', 'stdin-json', '--env', 'cloud', ...flags]);
  assert.equal(prepare('--dry-run').status, 0);
  assert.equal(existsSync(preference), false);
  assert.equal(prepare().status, 0);
  assert.equal(changeEnvironment(repo, name), 'instabox');
  const blocked = invoke('run', 'verify', '--input', 'missing.json');
  assert.equal(blocked.json.code, 'upload_not_authorized');
  for (const flags of [[], ['--env', 'instabox']]) {
    const result = invoke('run', 'verify', ...flags, '--authorize-upload', '--allow-env', 'EXAMPLE', '--input', 'missing.json');
    assert.equal(result.json.code, 'cloud_host_env_unsupported', result.stderr);
  }
  assert.equal(invoke('run', 'verify', '--defer', 'no-safe-input').json.execution_status, 'not_run');
  assert.equal(tools.runs().length, 0);
  assert.equal(changeEnvironment(repo, name), 'instabox');
});

test('a malformed preference cannot silently select local execution', (t) => {
  const { invoke, preference, tools } = setup(t, { check: false });
  mkdirSync(path.dirname(preference), { recursive: true });
  writeFileSync(preference, '{}');
  assert.ok(invoke('workflow', 'status').json.gaps.some(({ code }) => code === 'records_unreadable'));
  assert.notEqual(invoke('eval', 'check').status, 0);
  assert.equal(tools.runs().length, 0);
  assert.equal(readFileSync(preference, 'utf8'), '{}');
});
