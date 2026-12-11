import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { presentRunSuggestion, runEnvironmentChoice } from '../src/run-environment.js';
import { CHANGE, cli, readyProject } from './helpers/edd.js';
import { SUCCESS, runIds } from './helpers/run.js';

test('an unselected run presents two resumable choices and leaves both backends idle', (t) => {
  const { repo, runs, tools } = readyProject(t, { layout: 'project', check: false });
  const args = ['run', 'start', CHANGE, '--repo', repo, '--trial', '--case', SUCCESS, '--result'];
  const attempts = tools.runs().length;
  const builds = tools.dockerBuilds().length;
  const prompt = cli(args);
  assert.equal(prompt.status, 2);
  assert.equal(prompt.json.execution_status, 'awaiting_environment');
  assert.equal(prompt.json.by, 'user');
  assert.deepEqual(prompt.json.options.map((item) => item.env), ['docker', 'instabox']);
  assert.deepEqual(prompt.json.options.map((item) => item.command), ['docker','instabox'].map((env) => [...args, '--env', env]));
  assert.deepEqual(runIds(runs), []);
  assert.equal(existsSync(path.join(runs, 'index.jsonl')), false);
  assert.equal(tools.dockerBuilds().length, builds);
  assert.equal(tools.runs().length, attempts);
  // No operator profile can be used; this cloud selection must never fall back to Docker.
  const saved = process.env.GENESIS_EDD_RUNNER_URL;
  process.env.GENESIS_EDD_RUNNER_URL = 'invalid';
  t.after(() => { if (saved === undefined) delete process.env.GENESIS_EDD_RUNNER_URL; else process.env.GENESIS_EDD_RUNNER_URL = saved; });
  const cloud = cli(prompt.json.options[1].command);
  assert.ok(cloud.json.gaps.some((gap) => gap.code === 'runner_access_missing'));
  assert.deepEqual(runIds(runs), []);
  assert.equal(tools.runs().length, attempts);
  const local = cli(prompt.json.options[0].command);
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.json.execution_status, 'completed');
  assert.equal(local.json.cases[0].id, SUCCESS);
  assert.equal(runIds(runs).length, 1);
});

test('a ready workflow asks for its environment only when none was selected', () => {
  const command = ['run','start','change','--trial','--jobs','1'];
  const s = { suggestion: {command}, continuation: {state:'continue'} };
  assert.deepEqual(presentRunSuggestion(s).suggestion, runEnvironmentChoice(command));
  assert.equal(presentRunSuggestion(s).continuation.state, 'decision');
  assert.deepEqual(presentRunSuggestion(s, 'docker').suggestion.command, [...command,'--env','docker']);
  assert.deepEqual(presentRunSuggestion(s, 'instabox').suggestion.command, [...command,'--env','instabox']);
  assert.equal(presentRunSuggestion({ ...s, continuation: {state:'inspect'} }).suggestion, s.suggestion);
});

test('when the candidate and reviewed eval meet, the host receives the choice before run-eval', (t) => {
  const { repo, name, runs } = readyProject(t, { mode: 'new', spec: 'example' });
  const call = (args) => {
    const result = cli([...args, '--repo', repo]);
    assert.equal(result.status, 0, result.stderr);
    return result.json;
  };
  const { spec } = call(['parallel', 'start', name]);
  const candidate = call(['parallel', 'candidate', name, '--spec', spec]);
  assert.equal(candidate.next_run, undefined);
  const sealed = call(['parallel', 'seal', name, '--spec', spec]);
  assert.equal(sealed.state, 'ready_to_run');
  assert.deepEqual(sealed.next_run.options.map(({ env }) => env), ['docker', 'instabox']);
  const visible = call(['workflow','status',name]);
  assert.deepEqual(visible.suggestion, sealed.next_run);
  const local = call(['workflow','status',name,'--env','docker']);
  assert.deepEqual(local.suggestion.command, sealed.next_run.options[0].command);
  assert.deepEqual(runIds(runs), []);
});
