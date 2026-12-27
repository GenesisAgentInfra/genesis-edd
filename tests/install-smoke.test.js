import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, SKILLS, initProject, projectRoot, readJSON } from '../src/project.js';

const CLI = path.join(ROOT, 'bin/genesis-edd.js');
const run = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', ...options });

function scratch(t, prefix = 'genesis-edd-install-smoke-') {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('plugin manifests expose every core skill and every skill has discoverable metadata plus a runnable launcher', () => {
  const codex = readJSON(path.join(ROOT, '.codex-plugin/plugin.json'));
  const claude = readJSON(path.join(ROOT, '.claude-plugin/plugin.json'));
  assert.equal(codex.skills, './skills/');
  assert.equal(claude.skills, './skills/');
  assert.equal(codex.version, readJSON(path.join(ROOT, 'package.json')).version);
  assert.equal(claude.version, codex.version);

  for (const skill of SKILLS) {
    const directory = path.join(ROOT, 'skills', skill);
    assert.ok(existsSync(path.join(directory, 'SKILL.md')), `${skill}: SKILL.md`);
    assert.ok(existsSync(path.join(directory, 'agents/openai.yaml')), `${skill}: agents/openai.yaml`);
    const launcher = path.join(directory, 'scripts/run.mjs');
    assert.ok(existsSync(launcher), `${skill}: launcher`);
    assert.match(readFileSync(path.join(directory, 'scripts/.gitignore'), 'utf8'), /^runtime\.json$/m);
    const result = spawnSync(process.execPath, [launcher, '--version'], { encoding: 'utf8', env: { ...process.env, GENESIS_EDD_SKIP_MAP: '1' } });
    assert.equal(result.status, 0, `${skill}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).version, codex.version);
  }
});

test('project install smoke works for Codex and Claude and upgrade preserves user-owned skill notes and existing spec data', (t) => {
  const repo = projectRoot(scratch(t));
  const first = initProject(repo, 'existing', 'both');
  assert.equal(first.mode, 'existing');
  for (const agent of ['.agents', '.claude']) {
    for (const skill of SKILLS) {
      const root = path.join(repo, agent, 'skills', skill);
      assert.ok(existsSync(path.join(root, 'SKILL.md')), `${agent}/${skill}`);
      const result = spawnSync(process.execPath, [path.join(root, 'scripts/run.mjs'), '--version'], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
  }

  const legacySpec = path.join(repo, 'openspec/specs/existing/spec.md');
  mkdirSync(path.dirname(legacySpec), { recursive: true });
  writeFileSync(legacySpec, '# Existing capability\n\nThis is user-owned data.\n');
  const local = path.join(repo, '.agents/skills/agent-spec/LOCAL.md');
  writeFileSync(local, 'Team-specific instructions.\n');

  const second = initProject(repo, 'existing', 'both');
  assert.deepEqual(second.created, []);
  assert.equal(readFileSync(legacySpec, 'utf8'), '# Existing capability\n\nThis is user-owned data.\n');
  assert.equal(readFileSync(local, 'utf8'), 'Team-specific instructions.\n');
});

test('missing project configuration fails clearly instead of falling back to another mode', (t) => {
  const repo = scratch(t);
  const result = run(['spec', 'status', 'missing-change', '--repo', repo]);
  assert.equal(result.status, 1);
  const refusal = JSON.parse(result.stderr);
  assert.match(refusal.error, /not initialized here \(genesis-edd init\)/);
  assert.equal(result.stdout, '');
});

test('a checkout with missing dependencies fails with an actionable structured refusal and no module-resolution stack', (t) => {
  const copy = scratch(t, 'genesis-edd-missing-deps-');
  cpSync(path.join(ROOT, 'bin'), path.join(copy, 'bin'), { recursive: true });
  cpSync(path.join(ROOT, 'src/installation.cjs'), path.join(copy, 'src/installation.cjs'));
  writeFileSync(path.join(copy, 'package.json'), JSON.stringify({
    name: '@genesis-agent-infra/edd-test-copy', type: 'module', dependencies: { yaml: '2.8.3', semver: '7.8.6' },
  }));
  const result = spawnSync(process.execPath, [path.join(copy, 'bin/genesis-edd.js'), '--version'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const refusal = JSON.parse(result.stderr);
  assert.equal(refusal.code, 'DEPENDENCIES_MISSING');
  assert.deepEqual(refusal.gaps[0].missing, ['yaml', 'semver']);
  assert.match(refusal.error, /Run npm ci/);
  assert.doesNotMatch(result.stderr, /ERR_MODULE_NOT_FOUND|node:internal|at Module/);
  assert.equal(result.stdout, '');
});
