import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkStages, readCloudCatalog } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { ROOT } from '../src/project.js';

const library = { service: 'library', interface: 'browser', route: 'GET /books' };
const archive = { service: 'archive', interface: 'browser', route: 'GET /editions' };
const compare = { case: 'compare-s1', evidence: ['human browser library archive'] };
const stage = { record: 1, covers: [compare.case], needs: [library, archive] };
const journey = {
  desktop: true, services: ['library', 'archive'], instruction: 'Compare editions of Dune', stages: [stage],
};

function setup(t, apiOnly = false) {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'browser-stages-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  mkdirSync(path.join(kit, 'standins'));
  const web = JSON.parse(readFileSync(path.join(ROOT, 'skills/write-eval/assets/standins/web.json'), 'utf8'));
  for (const [service, page] of [['library', 'books'], ['archive', 'editions']]) {
    const definition = apiOnly && service === 'library'
      ? { routes: [{ method: 'GET', path: '/books', body: { title: 'Dune' } }] }
      : { routes: web.routes, collections: { pages: [{ path: page, html: '<main>Dune</main>' }] } };
    writeFileSync(path.join(kit, 'standins', service + '.json'), JSON.stringify(definition));
  }
  const local = localCatalog(kit);
  assert.deepEqual(local.issues, []);
  function inspect(changes = {}, scenarios = [compare], cloud) {
    return checkStages(kit, scenarios, { ...journey, ...changes }, local, cloud, true);
  }
  return { inspect, local };
}

test('a browser comparison needs a desktop and a GET page on both services', (t) => {
  const { inspect } = setup(t);
  const result = inspect();
  assert.deepEqual(result.gaps, []);
  assert.equal(result.local.status, 'checked');
  assert.equal(inspect({}, [compare], { status: 'available', services: {} }).cloud.status, 'checked');
  for (const desktop of [false, undefined]) {
    assert.equal(inspect({ desktop }).status, 'blocked', 'desktop = ' + desktop);
  }
  for (const [name, needs] of [
    ['HTTP instead of browser', [library, { ...archive, interface: 'http' }]],
    ['route without interface', [{ service: 'library', route: library.route }, archive]],
    ['interface without route', [library, { service: 'archive', interface: 'browser' }]],
    ['split route and interface', [library, { service: 'archive', interface: 'browser' },
      { service: 'archive', route: archive.route }]],
    ['POST to a form', [library, { ...archive, route: 'POST /editions' }]],
    ['wildcard', [{ ...library, route: 'GET /*' }, archive]],
    ['template', [{ ...library, route: 'GET /{id}' }, archive]],
  ]) {
    assert.equal(inspect({ stages: [{ ...stage, needs }] }).status, 'blocked', name);
  }
});

test('each frozen source belongs to the covering stage, even for the same caller input', (t) => {
  const { inspect } = setup(t);
  const later = { case: 'summarize-s1', evidence: ['human'] };
  const stages = [{ ...stage, needs: [library] }, { record: 1, covers: [later.case], needs: [archive] }];
  assert.equal(inspect({ stages }, [compare, later]).status, 'blocked');
  const one = { services: ['library'], stages: [{ ...stage, needs: [library] }] };
  assert.equal(inspect(one).status, 'blocked');
  assert.equal(inspect({}, [{ ...compare, evidence: ['human browser'] }]).status, 'blocked');
});

test('manual review alone still works for legacy human evidence only', (t) => {
  const { inspect } = setup(t);
  const manual = { desktop: false, services: [], stages: [{ ...stage, needs: [] }] };
  assert.equal(inspect(manual, [{ ...compare, evidence: ['human'] }]).status, 'checked');
  assert.equal(inspect({ ...manual, desktop: true }).status, 'blocked');
});

test('an API with the precise GET route cannot supply a browser page', (t) => {
  const { local, inspect } = setup(t, true);
  assert.deepEqual(local.services.library.routes, ['GET /books']);
  assert.equal(inspect().local.status, 'blocked');
  const http = { ...library, interface: 'http' };
  const ordinary = { stages: [{ ...stage, needs: [http, archive] }] };
  assert.equal(inspect(ordinary, [{ ...compare, evidence: ['human'] }]).status, 'checked');
});

test('an HTTP-only cloud provider blocks only the cloud browser journey', (t) => {
  const { local, inspect } = setup(t);
  // The provider has matching route fingerprints. The archive uses the VM fallback.
  const provider = { ...local.services.library, kind: 'twin', interfaces: ['http'] };
  delete provider.browser_routes;
  const cloud = readCloudCatalog({ version: 1, services: { library: provider } });
  assert.equal(cloud.status, 'available');
  const result = inspect({}, [compare], cloud);
  assert.equal(result.status, 'checked');
  assert.equal(result.local.status, 'checked');
  assert.equal(result.cloud.status, 'blocked');
  assert.deepEqual(result.cloud.gaps.map((gap) => gap.service), ['library']);
});

test('a cloud page on a different route cannot stand in for the book list', (t) => {
  const { local, inspect } = setup(t);
  const provider = { ...local.services.library, kind: 'twin', routes: ['GET /hours', 'GET /books'],
    routes_sha256: 'a'.repeat(64), compatible_client_routes_sha256: [local.services.library.routes_sha256] };
  for (const [page, expected] of [['GET /hours', 'blocked'], ['GET /books', 'checked']]) {
    const cloud = readCloudCatalog({ version: 1, services: {
      library: { ...provider, browser_routes: [page] },
    } });
    assert.equal(cloud.status, 'available');
    const result = inspect({}, [compare], cloud);
    assert.equal(result.local.status, 'checked');
    assert.equal(result.cloud.status, expected);
  }
});
