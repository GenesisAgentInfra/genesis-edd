import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { exportSpec, newSpec } from '../src/spec.js';
import { initProject, projectRoot, ROOT } from '../src/project.js';
import { prepareProject } from '../src/prepare.js';
import { requireSpec } from '../src/eval.js';
import { evaluateOnly } from '../src/evaluate-only.js';
import { cli, confirmChecks, readyProject } from './helpers/edd.js';

const fixture = readFileSync(path.join(ROOT, 'examples/report-notifications/spec.md'), 'utf8');
const CLI = path.join(ROOT, 'bin/genesis-edd-evaluate.js');

function project(t, withSpec = false) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-evaluate-only-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'existing', 'codex');
  if (withSpec) {
    newSpec(repo, 'existing-app');
    const file = path.join(repo, 'openspec/changes/existing-app/specs/app/spec.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, fixture);
    exportSpec(repo, 'existing-app');
  }
  return repo;
}

test('evaluate-only is independently callable and blocks an app without an exported Spec', async (t) => {
  const repo = project(t);
  const result = await evaluateOnly(repo, 'existing-app');
  assert.equal(result.status, 'blocked');
  assert.equal(result.code, 'spec_not_ready');
  assert.equal(result.policy.modifies_business_code, false);
});

test('evaluate-only reports every stage and keeps Cloud as an explicit trust boundary', async (t) => {
  const repo = project(t, true);
  const result = await evaluateOnly(repo, 'existing-app');
  assert.equal(result.mode, 'evaluate_only');
  assert.equal(result.stages.spec.status, 'ready');
  assert.equal(result.stages.prepare.status, 'missing');
  assert.match(result.next, /Prepare or refresh/);
  assert.equal(result.stages.write_eval.status, 'incomplete');
  assert.equal(result.stages.cloud_eval.status, 'blocked');
  assert.equal(result.stages.cloud_eval.code, 'eval_not_ready');
  assert.equal(result.map_context.authority.acceptance_evidence, false);
  assert.equal(result.constraints.requires_baseline, false);
  assert.equal(result.constraints.requires_loop, false);
});

test('local compatibility is explicit and never a silent Cloud fallback', async (t) => {
  const repo = project(t, true);
  const result = await evaluateOnly(repo, 'existing-app', { env: 'docker' });
  assert.equal(result.env, 'docker');
  assert.equal(result.stages.cloud_eval.status, 'explicit_local_only');
  assert.deepEqual(result.stages.cloud_eval.command.slice(0, 4), ['run', 'start', 'existing-app', '--env']);
  assert.match(result.stages.cloud_eval.note, /explicitly/);
});

// Only the exchange is synthetic. Generate real provider-bound proofs using
// the CLI; default Cloud readiness must never be satisfied by Docker fixtures.
function cloudProof({ repo, name, tools }) {
  const dir = tools.directory;
  const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
  writeFileSync(path.join(dir, 'python3'), `#!/bin/sh
if [ "$1" = -I ] && [ "$2" = "${path.join(ROOT, 'src/hosted_client.py')}" ]; then
  shift
  exec "${python}" -I -B "${path.join(ROOT, 'tests/helpers/package-proof-runner.py')}" "$@"
fi
exec "${python}" "$@"
`, { mode: 0o755 });
  const proof = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', 'check', name, '--repo', repo,
    '--env', 'instabox', '--authorize-upload', '--full'], { encoding: 'utf8', env: { ...process.env,
      PATH: dir + path.delimiter + process.env.PATH, GENESIS_EDD_RUNNER_URL: 'https://synthetic.invalid',
      GENESIS_EDD_RUNNER_TOKEN: 'NEVER_SEND', PACKAGE_TEST_TRACE: path.join(dir, 'sent'), PACKAGE_TEST_MODE: 'ok' } });
  assert.equal(proof.status, 0, proof.stderr + proof.stdout);
  assert.equal(JSON.parse(proof.stdout).provider, 'instabox');
}

test('a confirmed package needs current upload authorization before preparing a Cloud request', async (t) => {
  const project = readyProject(t, { layout: 'project' });
  const { repo, name } = project;
  assert.equal((await evaluateOnly(repo, name)).stages.write_eval.status, 'incomplete');
  assert.equal((await evaluateOnly(repo, name, { env: 'docker' })).stages.write_eval.status, 'ready');
  cloudProof(project);
  const result = await evaluateOnly(repo, name);
  assert.equal(result.stages.write_eval.status, 'ready');
  assert.equal(result.stages.cloud_eval.code, 'upload_not_authorized');
  const authorized = await evaluateOnly(repo, name, { uploadAuthorized: true });
  assert.equal(authorized.stages.cloud_eval.code, 'runtime_not_ready');
});

test('evaluate-only rechecks pinned services with the current catalog and never treats a cache as authority', async (t) => {
  const repo = project(t, true);
  const name = 'existing-app';
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ engines: { node: '22' }, scripts: { start: 'node app.js' } }));
  writeFileSync(path.join(repo, 'package-lock.json'), '{}');
  const { catalog } = JSON.parse(readFileSync(new URL('./fixtures/catalog-authority-v1.json', import.meta.url)));
  const proposal = { services: [{ id: 'gitlab', bindings: { baseUrl: 'GITLAB_URL', token: 'GITLAB_TOKEN' } }] };
  const saved = prepareProject(repo, { name, handoff: requireSpec(repo, name), proposal, protocol: 'stdin-json', catalog });
  assert.equal(saved.saved, true, JSON.stringify(saved));
  let reads = 0;
  const live = await evaluateOnly(repo, name, { getCatalog() { reads++; return { ...catalog, status: 'available' }; } });
  assert.equal(reads, 1);
  assert.equal(live.stages.prepare.status, 'ready', JSON.stringify(live.stages.prepare));
  assert.equal(live.stages.verify.status, 'pending');
  assert.match(live.next, /runtime verification/);
  const cached = await evaluateOnly(repo, name, { getCatalog: () => ({ ...catalog, status: 'cached' }) });
  assert.equal(cached.stages.prepare.code, 'runtime_catalog_unavailable');
  assert.match(cached.next, /live Twin catalog/);
});

test('a prepared and proved existing app reaches a Cloud handoff without a baseline, loop or upload', async (t) => {
  const project = readyProject(t, { check: false, layout: 'project' });
  const { repo, name, root, tools } = project;
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ engines: { node: '22' }, scripts: { start: 'node app.js' } }));
  writeFileSync(path.join(repo, 'package-lock.json'), '{}');
  const prep = cli(['prepare', name, '--interface', 'stdin-json', '--repo', repo]);
  assert.equal(prep.status, 0, prep.stderr);
  const bind = cli(['eval', 'rebind', name, '--runtime', prep.json.digest, '--repo', repo]);
  assert.equal(bind.status, 0, bind.stderr);
  cloudProof(project);
  confirmChecks(project);
  const calls = tools.runs().length;
  const before = await evaluateOnly(repo, name);
  assert.equal(before.stages.cloud_eval.code, 'upload_not_authorized');
  const result = await evaluateOnly(repo, name, { uploadAuthorized: true });
  assert.equal(result.status, 'ready', JSON.stringify(result.stages.prepare));
  assert.equal(result.stages.cloud_eval.cloud.mode, 'eval');
  assert.equal(result.stages.cloud_eval.runtime, 'instabox');
  assert.equal(tools.runs().length, calls);
  assert.equal(existsSync(path.join(root, 'loop.json')), false);
  assert.equal(existsSync(path.join(root, 'runs/index.jsonl')), false);
});

test('the standalone entry returns JSON and does not edit business files', (t) => {
  const repo = project(t, true);
  const before = readFileSync(path.join(repo, 'openspec/changes/existing-app/specs/app/spec.md'), 'utf8');
  const run = spawnSync(process.execPath, [CLI, 'existing-app', '--repo', repo], { encoding: 'utf8' });
  assert.ok(run.status > 0);
  const result = JSON.parse(run.stdout);
  assert.equal(result.mode, 'evaluate_only');
  assert.equal(readFileSync(path.join(repo, 'openspec/changes/existing-app/specs/app/spec.md'), 'utf8'), before);
});

test('project installation includes an evaluate-only launcher', (t) => {
  const repo = project(t);
  const launcher = path.join(repo, '.agents/skills/evaluate-only/scripts/run.mjs');
  assert.equal(existsSync(launcher), true);
  const runtime = JSON.parse(readFileSync(path.join(repo, '.agents/skills/evaluate-only/scripts/runtime.json'), 'utf8'));
  assert.equal(runtime.cli, path.join(ROOT, 'bin/genesis-edd.js'));
});

test('evaluate-only uses the installed hosted API by default and rejects unknown environments', async (t) => {
  const repo = project(t, true);
  const result = await evaluateOnly(repo, 'existing-app');
  assert.notEqual(result.stages.cloud_eval.code, 'cloud_api_unavailable');
  const invalid = await evaluateOnly(repo, 'existing-app', { env: 'banana' });
  assert.equal(invalid.code, 'unsupported_environment');
});

test('installed and standalone entry use strict argument parsing', (t) => {
  const repo = project(t, true);
  for (const [entry, prefix] of [[CLI, []], [path.join(repo, '.agents/skills/edd-entry/scripts/run.mjs'), ['evaluate-only']]]) {
    const invoke = (...args) => spawnSync(process.execPath, [entry, ...prefix, 'existing-app', ...args], { encoding: 'utf8', cwd: repo });
    const run = invoke('--repo', repo, '--env=banana');
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(run.stdout).code, 'unsupported_environment');
    const missing = invoke('--repo');
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stderr).code, 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE');
  }
});
