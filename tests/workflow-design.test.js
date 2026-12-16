import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, projectRoot } from '../src/project.js';
import { CHANGE, SPECS, assertNoRoutes, writeSpec } from './helpers/edd.js';

function setup(t, { live = true, draft = false, mode = 'existing' } = {}) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-workflow-design-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), ...args],
    { env: { PATH: path.join(repo, 'empty'), HOME: repo, GENESIS_EDD_SKIP_MAP: '1' } }));
  cli('init', '--repo', repo, '--mode', mode, '--agent', 'none', '--no-map');
  const run = (group, verb, ...args) => cli(group, verb, CHANGE, '--repo', repo, ...args);
  run('spec', 'new');
  writeSpec(repo, SPECS.example.trimEnd() + '\n- **EVIDENCE** human browser news\n');
  if (!draft) run('spec', 'export');
  const root = path.join(repo, '.genesis/edd', CHANGE);
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  const origin = 'https://reader.example';
  const page = { service: 'news', interface: 'browser', route: 'GET /private-page', ...(live ? { origin } : {}) };
  writeFileSync(path.join(repo, 'case.json'), JSON.stringify({
    instruction: 'private-input', world: 'private-world', expected: 'private-outcome', desktop: true,
    services: live ? [] : ['news'], stages: [{ record: 1, covers: ['submit-failure-s1'], needs: [page] }],
  }));
  const save = () => run('eval', 'design', '--case-file', 'case.json', '--write', ...(draft ? ['--draft'] : []));
  const status = (...args) => run('workflow', 'status', ...args);
  return { repo, root, kit, origin, file: path.join(root, 'design.json'), cli, run, save, status };
}

test('existing projects resume a saved browser design without choosing an environment or granting access', (t) => {
  const { root, kit, origin, file, cli, save, status } = setup(t);
  const original = status();
  const saved = save();
  const contents = readFileSync(file);
  const result = status();
  assertNoRoutes(result);
  assert.doesNotMatch(JSON.stringify(result), /private-|reader\.example|journey_case/);
  const design = result.layers.design;
  assert.equal(design.evaluator, undefined);
  assert.equal(design.spec, saved.spec);
  assert.equal(design.status, 'environment_pending');
  assert.equal(design.executable, false);
  assert.equal(design.browser[0].binding, 'missing');
  assert.match(design.browser[0].needs, /read-only/);
  assert.equal(design.gaps[0].service, 'news');
  assert.equal(design.gaps[0].scenario, 'submit-failure-s1');
  assert.deepEqual(result.layers.packages, original.layers.packages);
  assert.deepEqual(result.layers.confirmation, original.layers.confirmation);
  assert.deepEqual(result.gaps, original.gaps);
  assert.equal(result.continuation.state, 'decision');
  assert.match(result.continuation.message, /saved eval design/);
  assert.equal(result.suggestion.decision, 'path');
  const [direct, evaluation] = result.suggestion.options;
  assert.deepEqual(direct, original.suggestion.options[0]);
  assert.deepEqual(evaluation.command.slice(0, 2), ['eval', 'environment']);
  assert.deepEqual(result.actions.filter((entry) => entry.command[0] === 'eval').map((entry) => entry.command), [evaluation.command]);
  assert.deepEqual(cli(...evaluation.command).choice, design.choice);
  assert.deepEqual(design.choice.options.map((item) => item.env), ['docker', 'instabox']);
  assert.ok(design.choice.options.every((item) => item.command[1] === 'environment'));
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify({
    live_browser: { news: { origin, access: { via: 'test_account', side_effects: 'none' } } },
  }));
  const refreshed = status('--full', '--env', 'instabox').layers.design;
  assert.equal(refreshed.env, 'instabox');
  assert.equal(refreshed.choice, undefined);
  assert.equal(refreshed.browser[0].binding, 'declared');
  assert.equal(refreshed.browser[0].access, 'unverified');
  assert.equal(refreshed.evidence.proof, 'unchecked');
  assert.equal(refreshed.status, 'environment_pending');
  assert.deepEqual(readFileSync(file), contents);
  assert.deepEqual(readdirSync(root), ['design.json']);
});

function bindPage(kit) {
  mkdirSync(path.join(kit, 'standins'));
  writeFileSync(path.join(kit, 'standins/news.json'), JSON.stringify({
    routes: [{ path: '/private-page', headers_out: { 'Content-Type': 'text/html' }, body: '<main>Report</main>' }],
  }));
}

test('new projects retain parallel dispatch and keep saved design guidance separate for the evaluator', (t) => {
  const { repo, kit, save, status, cli } = setup(t, { live: false, mode: 'new' });
  assert.equal(status().suggestion.options.find((entry) => entry.path === 'eval').command[0], 'prepare');
  writeFileSync(path.join(repo, 'runtime-contract.md'), 'Use the custom browser harness.');
  const original = status();
  const { command } = original.suggestion.options.find((entry) => entry.path === 'eval');
  assert.deepEqual(command.slice(0, 2), ['parallel', 'start']);
  save();
  for (const verb of ['environment', 'new']) {
    if (verb === 'new') bindPage(kit);
    const result = status();
    assert.deepEqual(result.suggestion, original.suggestion);
    assert.deepEqual(result.continuation, original.continuation);
    assert.deepEqual(result.actions, original.actions);
    const { evaluator } = result.layers.design;
    assert.equal(evaluator.role, 'B');
    assert.deepEqual(evaluator.command.slice(0, 2), ['eval', verb]);
    assert.doesNotMatch(JSON.stringify(result), /private-|journey_case/);
  }
  const { dispatch } = cli(...command);
  assert.deepEqual(dispatch.map((worker) => worker.role), ['A', 'B']);
  assert.doesNotMatch(JSON.stringify(dispatch[0]), /design\.json|private-|journey_case/);
  assert.equal(status().continuation.reason, 'parallel_authoring');
});

test('a missing page can be bound after saving and the package then owns workflow status', (t) => {
  const { kit, save, status, cli } = setup(t, { live: false });
  save();
  const pending = status().layers.design;
  assert.match(pending.gaps[0].needs, /HTML page/);
  bindPage(kit);
  const prepared = status();
  assert.equal(prepared.layers.design.status, 'design');
  const { command } = prepared.suggestion.options.find((entry) => entry.path === 'eval');
  assert.ok(command.includes('--journey'));
  assert.deepEqual(cli(...command).created, ['journey']);
  const packaged = status();
  assert.equal(packaged.layers.design, undefined);
  assert.equal(packaged.layers.packages.cases[0].id, 'journey');
});

test('missing, stale, modified and unsafe design files never change workflow decisions', (t) => {
  const { file, save, status } = setup(t);
  const original = status();
  save();
  const saved = JSON.parse(readFileSync(file));
  writeFileSync(file, JSON.stringify({ ...saved, status: 'design', environment: { gaps: [] }, next: 'private-fake-guidance' }));
  const inspected = status();
  assert.equal(inspected.layers.design.status, 'environment_pending');
  assert.equal(inspected.layers.design.browser[0].access, 'unverified');
  assert.doesNotMatch(JSON.stringify(inspected), /private-fake-guidance/);
  for (const value of [{ ...saved, spec: 'sha256:' + '0'.repeat(64) }, { ...saved, journey: [] }, saved.journey_case]) {
    writeFileSync(file, JSON.stringify(value));
    assert.deepEqual(status(), original);
  }
  writeFileSync(file, '{private-broken');
  assert.deepEqual(status(), original);
  rmSync(file);
  symlinkSync('other.json', file);
  writeFileSync(path.join(path.dirname(file), 'other.json'), JSON.stringify(saved));
  assert.deepEqual(status(), original);
});

test('a draft design stays subordinate to the Spec until export', (t) => {
  const { save, status, run } = setup(t, { draft: true });
  const original = status();
  save();
  const draft = status();
  assert.equal(draft.layers.design.draft, true);
  assert.deepEqual(draft.suggestion, original.suggestion);
  assert.deepEqual(draft.continuation, original.continuation);
  assert.ok(draft.layers.design.choice.options.every((item) => item.command.includes('--draft')));
  run('spec', 'export');
  assert.equal(status().layers.design.draft, false);
});
