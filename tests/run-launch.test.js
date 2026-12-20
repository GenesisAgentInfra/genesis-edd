import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launch, prepareLaunch, windowsLauncher } from '../src/run-launch.js';
import { CHANGE, readyProject } from './helpers/edd.js';

const options = { baseline: true, 'model-provider': 'openai', 'model-base-url': 'https://model.example.test/v1',
  'model-name': 'test-model', 'model-env': 'base=LLM_BASE_URL,key=LLM_API_KEY,model=LLM_MODEL' };

test('a local review is not an upload and cannot be confirmed twice or after ledger drift', async t => {
  const { repo, root } = readyProject(t, { layout: 'project' });
  const dir = mkdtempSync(path.join(tmpdir(), 'edd-launch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = prepareLaunch(repo, CHANGE, options, dir);
  assert.equal(plan.upload_authorized, false);
  const id = plan.command.at(-1);
  assert.equal(existsSync(path.join(dir, id, 'used')), false);
  const file = path.join(dir, id, 'plan.json');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /approvedBy|authorizeUpload|OPENAI_API_KEY/);
  const run = t.mock.fn((repo, name, params) => params);
  assert.equal((await launch(id, run, () => false, dir)).status, 'cancelled');
  assert.equal(run.mock.callCount(), 0);
  const result = await launch(id, run, summary => { assert.deepEqual(summary, plan.summary); return true; }, dir);
  assert.equal(result.modelSource, 'prompt');
  assert.equal(result.authorizeUpload, true);
  await assert.rejects(launch(id, run, () => true, dir), /already used/);
  const newer = prepareLaunch(repo, CHANGE, options, dir);
  await assert.rejects(launch(newer.command.at(-1), run, () => {
    mkdirSync(path.join(root, 'runs'), { recursive: true });
    writeFileSync(path.join(root, 'runs/index.jsonl'), '{}\n');
    return true;
  }, dir), /changed launch/);
  assert.equal(run.mock.callCount(), 1);
  assert.throws(() => prepareLaunch(repo, CHANGE, { ...options, 'model-base-url': 'https://name@host.example/v1' }, dir), /public HTTPS/);
});

test('Windows handoff has no interpolated business parameters or shell-dependent paths', () => {
  const id = '1'.repeat(64);
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const script = windowsLauncher(node, 'C:\\plugins\\edd.js', id);
  assert.ok(script.includes(`"${node}" "C:\\plugins\\edd.js" run launch ${id}\r\n`));
  assert.doesNotMatch(script, /authorize|model|key/i);
  for (const bad of ['%TEMP%', 'C:\\a&b', 'C:\\test\\我的目录', 'C:\\path\n']) assert.equal(windowsLauncher(node, bad, id), null);
  assert.throws(() => windowsLauncher(node, 'C:\\edd.js', id + 'x'));
});
