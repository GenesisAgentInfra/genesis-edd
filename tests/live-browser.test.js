import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkStages, readCloudCatalog } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { newEval, validateEval } from '../src/eval.js';
import { planEval } from '../src/plan.js';
import { initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { CHANGE, SPECS, writeSpec } from './helpers/edd.js';

const origin = 'https://books.example';
const access = { via: 'test_account', side_effects: 'none' };
const source = { origin, access };
const page = { service: 'library', interface: 'browser', route: 'GET /books', origin };
const api = { service: 'library', interface: 'http', route: 'GET /books' };
const scenario = { case: 'find-s1', evidence: ['human browser library'] };

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-live-browser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function journey(id, needs = [page], services = []) {
  return { instruction: 'Find the library report', expected: 'Report the submission result',
    world: 'The latest report failed', desktop: true, services, stages: [{ record: 1, covers: [id], needs }] };
}

function fixture(t, withApi = false) {
  const kit = scratch(t);
  if (withApi) {
    mkdirSync(path.join(kit, 'standins'));
    const routes = [{ method: 'GET', path: '/books', body: { title: 'Dune' } }];
    writeFileSync(path.join(kit, 'standins/library.json'), JSON.stringify({ routes }));
  }
  const local = localCatalog(kit, { hashes: false });
  assert.deepEqual(local.issues, []);
  return ({ declaration = source, needs, services, changes, cloud } = {}) => {
    const harness = declaration ? { live_browser: { library: declaration } } : {};
    writeFileSync(path.join(kit, 'harness.json'), JSON.stringify(harness));
    return checkStages(kit, [scenario], { ...journey(scenario.case, needs, services), ...changes }, local, cloud, true);
  };
}

test('a named HTTPS page binds locally but a matching cloud browser cannot authorize live access', (t) => {
  const inspect = fixture(t);
  // Exercise the metadata reader without contacting a provider.
  const cloud = readCloudCatalog({ version: 1, services: { library: {
    kind: 'twin', routes_sha256: 'a'.repeat(64), interfaces: ['http', 'browser'],
    routes: [page.route], browser_routes: [page.route], operations: [], collections: [],
    events: [], evidence: ['requests'], compatible_client_routes_sha256: [],
  } } });
  assert.equal(cloud.status, 'available');
  const result = inspect({ cloud });
  assert.deepEqual(result.gaps, []);
  assert.equal(result.local.status, 'checked');
  assert.deepEqual(result.live_browser, { access: 'unverified', hosted: 'unsupported' });
  assert.equal(result.cloud.status, 'blocked');
  assert.ok(result.cloud.gaps.length);
  assert.equal(inspect({ changes: { desktop: false } }).status, 'blocked');
});

test('a live browser binding requires an exact declared origin and read-only access', (t) => {
  const inspect = fixture(t);
  for (const declaration of [null, { origin }, { origin, access: {} }, { origin, access: { via: 'test_account' } },
    { origin, access: { ...access, via: 'stand_in' } }, { origin, access: { ...access, side_effects: 'reserve books' } },
    { ...source, origin: 'https://other.example' }]) {
    assert.equal(inspect({ declaration }).status, 'blocked', JSON.stringify(declaration));
  }
  // An invalid origin must fail even when both the kit and the case repeat it.
  for (const bad of ['http://books.example', origin + '/books', origin + '?q=books', origin + '#books',
    'https://reader:invalid@books.example']) {
    const result = inspect({ declaration: { ...source, origin: bad }, needs: [{ ...page, origin: bad }] });
    assert.equal(result.status, 'blocked', bad);
  }
  for (const route of [undefined, 'POST /books', 'GET /*', 'GET /books/{id}', 'GET /books/../admin']) {
    assert.equal(inspect({ needs: [{ ...page, route }] }).status, 'blocked', String(route));
  }
});

test('an authorized page and a simulated API with the same name have separate bindings', (t) => {
  const inspect = fixture(t, true);
  const services = ['library'];
  assert.equal(inspect({ services, needs: [page, api] }).local.status, 'checked');
  for (const needs of [[api], [{ ...api, origin }], [{ ...page, origin: undefined }], [page]]) {
    assert.equal(inspect({ services, needs }).status, 'blocked', JSON.stringify(needs));
  }
  assert.equal(inspect({ declaration: null, services, needs: [page, api] }).status, 'blocked');
  const lookups = [{ service: 'library', method: 'GET', target: '/books' }];
  assert.equal(inspect({ changes: { lookups } }).status, 'blocked');
  assert.equal(inspect({ services, needs: [page, api], changes: { lookups } }).status, 'checked');
  assert.equal(inspect({ needs: [{ ...page, evidence: 'requests' }] }).status, 'blocked');
});

test('newEval records the live dependency without opening the sealed package network', (t) => {
  const repo = projectRoot(scratch(t));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  const spec = SPECS.example.replace('- **WHEN**', '- **PATH** success\n- **WHEN**');
  writeSpec(repo, spec.trimEnd() + '\n- **EVIDENCE** human browser library\n');
  exportSpec(repo, CHANGE);
  const root = path.join(repo, '.genesis/edd');
  const harness = path.join(root, 'harness/harness.json');
  mkdirSync(path.dirname(harness), { recursive: true });
  const folder = path.join(root, CHANGE, 'evals/journey');
  const options = { journey: true, caseFile: 'case.json' };
  const brief = () => newEval(repo, CHANGE, { journey: true, caseBrief: true });
  const [scenario] = brief().success_path;
  writeFileSync(path.join(repo, options.caseFile), JSON.stringify(journey(scenario.id)));
  assert.throws(() => newEval(repo, CHANGE, options), { code: 'CAPABILITY_UNAVAILABLE' });
  const original = existsSync(harness) ? readJSON(harness) : {};
  const invalid = { origin: 'https://user:PRIVATE@books.example', access };
  writeFileSync(harness, JSON.stringify({ ...original, live_browser: { library: invalid } }));
  assert.doesNotMatch(JSON.stringify(brief()), /PRIVATE/);
  assert.equal(brief().missing_browser_pages.length, 1);
  writeFileSync(harness, JSON.stringify({ ...original, live_browser: { library: source } }));
  const bound = brief();
  assert.deepEqual(bound.missing_browser_pages, []);
  assert.deepEqual(bound.live_browser_pages, [{ scenario: scenario.id, service: 'library', origin,
    access: 'unverified', hosted: 'unsupported' }]);
  const { preflight } = newEval(repo, CHANGE, { ...options, preflight: true });
  assert.equal(preflight.local.status, 'checked');
  assert.equal(existsSync(folder), false);
  assert.deepEqual(newEval(repo, CHANGE, options).created, ['journey']);
  const file = path.join(folder, 'tests/checks.json');
  const checks = readJSON(file);
  assert.deepEqual(checks.journey_case.services, []);
  assert.deepEqual(checks.journey_case.stages[0].needs, [page]);
  assert.deepEqual(checks.dependencies, [{ name: 'browser:library https://books.example', mode: 'live', access }]);
  assert.deepEqual(checks.journey[0].manual.map((line) => line.then), scenario.then);
  const compose = path.join(folder, 'environment/docker-compose.yaml');
  assert.match(readFileSync(compose, 'utf8'), /network_mode: none/);
  const plan = planEval(repo, CHANGE);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.standins, []);
  const task = readFileSync(path.join(folder, 'Task.md'), 'utf8');
  assert.ok(task.includes(origin));
  assert.doesNotMatch(task, /Nothing is live/);
  const generated = readFileSync(compose, 'utf8');
  assert.match(generated, /network_mode: none/);
  const custom = '# Project-owned Compose\n' + generated;
  writeFileSync(compose, custom);
  assert.deepEqual(planEval(repo, CHANGE).errors, []);
  assert.equal(readFileSync(compose, 'utf8'), custom);
  const gaps = () => validateEval(repo, CHANGE).gaps;
  const sealed = gaps();
  assert.ok(sealed.some((gap) => gap.code === 'live_browser_unreachable'));
  assert.ok(!sealed.some((gap) => gap.code === 'capability_unavailable'));
  // A different container with public networking does not give main access.
  writeFileSync(compose, 'services:\n  main: {network_mode: none}\n  unrelated: {image: example}\n');
  assert.ok(gaps().some((gap) => gap.code === 'live_browser_unreachable'));
  writeFileSync(compose, 'services:\n  main: {build: .}\n');
  assert.ok(!gaps().some((gap) => gap.code === 'live_browser_unreachable'));
  for (const dependencies of [[], [...checks.dependencies, { ...checks.dependencies[0], name: 'browser:old https://old.example' }],
    [{ ...checks.dependencies[0], mode: 'simulated' }]]) {
    writeFileSync(file, JSON.stringify({ ...checks, dependencies }));
    assert.ok(gaps().some((gap) => gap.code === 'capability_unavailable'));
    assert.ok(planEval(repo, CHANGE).errors.length);
  }
});
