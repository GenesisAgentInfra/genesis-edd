import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { ROOT, initProject, projectRoot, readJSON } from '../src/project.js';
import { confirmSpec, exportSpec, importSpec, newSpec, readConfirmations, validateSpec } from '../src/spec.js';
import { CHANGE, CONSENT, SPECS, writeSpec } from './helpers/edd.js';

function project(t) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-browser-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  return repo;
}

const spec = SPECS.example.replace('- **WHEN**', '- **PATH** success\n- **WHEN**');
const marked = (value) => spec.trimEnd() + '\n- **EVIDENCE** ' + value + '\n';

test('browser evidence survives export and import in service order, separately from plain human', (t) => {
  const repo = project(t);
  writeSpec(repo, marked('human  browser  supplier-2\tarchive') +
    '- **AND** The report reads naturally\n- **EVIDENCE** human\n');
  const exported = readJSON(exportSpec(repo, CHANGE).file);
  const evidence = (handoff) => handoff.requirements[0].scenarios[0].evidence;
  assert.deepEqual(evidence(exported), ['human browser supplier-2 archive', 'human']);
  const file = path.join(repo, 'import.json');
  const { id, context, ...external } = exported;
  writeFileSync(file, JSON.stringify(external));
  assert.deepEqual(evidence(readJSON(importSpec(repo, CHANGE, { handoff: file }).file)), evidence(exported));
  evidence(external)[0] = 'human browser archive archive';
  writeFileSync(file, JSON.stringify(external));
  assert.throws(() => importSpec(repo, CHANGE, { handoff: file }),
    (err) => err.gaps.some((gap) => gap.code === 'marker_malformed'));
});

test('a browser marker alone changes the export without invalidating the recorded confirmation', (t) => {
  const repo = project(t);
  const file = writeSpec(repo, marked('human').replace('state: explicit', 'state: proposed'));
  confirmSpec(repo, CHANGE, { ...CONSENT, rules: 'REQ-submit-failure', quote: 'Yes, as written.' });
  const before = exportSpec(repo, CHANGE);
  const records = readConfirmations(repo, CHANGE).entries;
  writeSpec(repo, readFileSync(file, 'utf8').replace('revision: 1', 'revision: 2')
    .replace('**EVIDENCE** human', '**EVIDENCE** human browser archive'));
  const after = exportSpec(repo, CHANGE);
  assert.notEqual(after.id, before.id);
  assert.deepEqual(readJSON(after.file).requirements[0].scenarios[0].evidence, ['human browser archive']);
  assert.deepEqual(readConfirmations(repo, CHANGE).entries, records);
  writeSpec(repo, readFileSync(file, 'utf8').replace('revision: 2', 'revision: 3')
    .replace('- **THEN**', '- **THEN** After a retry,'));
  assert.ok(validateSpec(repo, CHANGE).gaps.some((gap) => gap.code === 'confirmation_stale'));
});

test('browser evidence needs at least one distinct, non-reserved service id', (t) => {
  const repo = project(t);
  for (const value of ['human browser', 'human catalog', 'human browser Archive', 'human browser my_site',
    'human browser my--site', 'human browser a b a', 'human browser human', 'human browser a reply',
    'human browser browser']) {
    writeSpec(repo, marked(value));
    assert.ok(validateSpec(repo, CHANGE).gaps.some((gap) => gap.code === 'marker_malformed'), value);
  }
});

test('case brief preflight reports missing pages before a case exists and never writes a package', (t) => {
  const repo = project(t);
  writeSpec(repo, marked('human browser portal archive'));
  exportSpec(repo, CHANGE);
  const root = path.join(repo, '.genesis/edd');
  const kit = path.join(root, 'harness/standins');
  mkdirSync(kit, { recursive: true });
  const page = JSON.stringify({ routes: [
    { path: '/reports', headers_out: { 'Content-Type': 'text/html' }, body: '<main>Reports</main>' },
  ] });
  writeFileSync(path.join(kit, 'portal.json'), page);
  const archive = path.join(kit, 'archive.json');
  writeFileSync(archive, JSON.stringify({ routes: [{ path: '/reports', body: { count: 3 } }] }));
  const brief = (...flags) => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', 'new', CHANGE,
      '--journey', '--case-brief', ...flags, '--repo', repo], { encoding: 'utf8' });
    assert.equal(existsSync(path.join(root, CHANGE, 'evals')), false);
    return result;
  };
  const ordinary = brief();
  assert.equal(ordinary.status, 0, ordinary.stderr);
  const { success_path, missing_browser_pages } = JSON.parse(ordinary.stdout);
  const missing = [{ scenario: success_path[0].id, service: 'archive' }];
  assert.deepEqual(missing_browser_pages, missing);
  const blocked = brief('--preflight');
  assert.equal(blocked.status, 1, blocked.stdout);
  const refusal = JSON.parse(blocked.stderr);
  assert.equal(refusal.code, 'CAPABILITY_UNAVAILABLE');
  assert.deepEqual(refusal.gaps.map(({ scenario, service }) => ({ scenario, service })), missing);

  writeFileSync(archive, page);
  const ready = brief();
  const checked = brief('--preflight');
  assert.equal(ready.status, 0, ready.stderr);
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout).missing_browser_pages, []);
  assert.deepEqual(JSON.parse(checked.stdout), JSON.parse(ready.stdout));
});

test('a frozen browser observation requires both sites from case binding through validation', (t) => {
  const repo = project(t);
  const root = path.join(repo, '.genesis/edd');
  const kit = path.join(root, 'harness/standins');
  mkdirSync(kit, { recursive: true });
  const pages = ['portal', 'archive'].map((service) => {
    const routes = [{ path: '/reports', headers_out: { 'Content-Type': 'text/html' }, body: '<main>Reports</main>' }];
    writeFileSync(path.join(kit, service + '.json'), JSON.stringify({ routes }));
    return { service, interface: 'browser', route: 'GET /reports' };
  });
  writeSpec(repo, marked('human browser portal archive'));
  const frozen = exportSpec(repo, CHANGE);
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  const [scenario] = brief.success_path;
  assert.equal(brief.spec, frozen.id);
  assert.match(brief.browser, /browser/);
  assert.deepEqual(brief.missing_browser_pages, []);
  const source = path.join(kit, 'portal.json');
  const original = readFileSync(source);
  writeFileSync(source, JSON.stringify({ routes: [{ path: '/reports', body: { id: 1 } }] }));
  assert.deepEqual(newEval(repo, CHANGE, { journey: true, caseBrief: true }).missing_browser_pages,
    [{ scenario: scenario.id, service: 'portal' }]);
  writeFileSync(source, original);
  assert.deepEqual(scenario.evidence, ['human browser portal archive']);
  assert.ok(brief.catalog.local.portal.interfaces.includes('browser'));
  const folder = path.join(root, CHANGE, 'evals/journey');
  const file = path.join(repo, 'case.json');
  const bind = (needs) => {
    writeFileSync(file, JSON.stringify({
      instruction: 'Check the submission', world: 'Failed report', expected: 'No success notification',
      desktop: true, services: needs.map((n) => n.service), stages: [{ record: 1, covers: [scenario.id], needs }],
    }));
    return spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', 'new', CHANGE,
      '--journey', '--case-file', file, '--repo', repo], { encoding: 'utf8' });
  };
  for (const needs of [pages.map((p) => ({ ...p, interface: 'http' })), [pages[0]]]) {
    const result = bind(needs);
    assert.equal(result.status, 1, result.stdout);
    const refusal = JSON.parse(result.stderr);
    assert.equal(refusal.code, 'CAPABILITY_UNAVAILABLE');
    assert.ok(refusal.gaps.some((g) => g.service === 'archive' && g.scenario === scenario.id));
    assert.equal(existsSync(folder), false);
  }
  const result = bind(pages);
  assert.equal(result.status, 0, result.stderr);
  const checksFile = path.join(folder, 'tests/checks.json');
  const saved = readJSON(checksFile);
  assert.deepEqual(saved.journey[0].manual.map((line) => line.then), scenario.then);
  assert.deepEqual(saved.checks, []);
  const blocked = () => validateEval(repo, CHANGE).gaps.some((g) => g.code === 'capability_unavailable');
  assert.equal(blocked(), false);
  const removed = structuredClone(saved);
  removed.journey[0].manual = [];
  writeFileSync(checksFile, JSON.stringify(removed));
  assert.match(JSON.stringify(validateEval(repo, CHANGE).gaps), /retain its browser observation/);
  delete saved.capability_version;
  delete saved.journey_case.stages;
  writeFileSync(checksFile, JSON.stringify(saved));
  assert.equal(blocked(), true);
  assert.ok(planEval(repo, CHANGE).errors.some((message) => /stage/i.test(message)));
  writeFileSync(file, JSON.stringify(saved.journey_case));
  assert.throws(() => newEval(repo, CHANGE, { journey: true, caseFile: file }), { code: 'CAPABILITY_UNAVAILABLE' });
  delete saved.journey_case;
  writeFileSync(checksFile, JSON.stringify(saved));
  assert.equal(blocked(), true);
  assert.ok(planEval(repo, CHANGE).errors.some((message) => /shared case/i.test(message)));
});
