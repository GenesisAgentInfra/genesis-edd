import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkServiceBindings, readCloudCatalog, serviceBindings } from '../src/capabilities.js';
import { capabilitySha256, catalogRevision, createCatalogCache, frozenServiceBindings, resolveCatalog } from '../src/catalog-resolver.js';
import { freezeServiceBindings, inspectServiceBindings } from '../src/prepare.js';
import { bindingDrift } from '../src/runtime-inspect.js';

const hash = (char) => char.repeat(64);
const gitlab = {
  kind: 'twin',
  interfaces: ['http', 'mcp'],
  routes: ['POST /api/v4/projects/{id}/issues', 'GET /api/v4/projects'],
  operations: ['list_projects', 'create_issue', 'list_projects'],
  collections: ['projects', 'issues'],
  events: ['after_request'],
  evidence: ['state', 'requests', 'external_events'],
  routes_sha256: hash('a'),
  compatible_client_routes_sha256: [hash('c'), hash('c')],
};
const service = { ...gitlab, service_version: `cap-v1-${capabilitySha256(gitlab)}`, capability_sha256: capabilitySha256(gitlab) };
const catalog = { version: 1, revision: catalogRevision({ gitlab: service }), services: { gitlab: service } };

test('cloud v1 metadata verifies capability identity, preserves opaque version, and strips private fields', () => {
  const result = readCloudCatalog({ ...catalog, services: {
    gitlab: { ...catalog.services.gitlab, service_version: 'opaque-next-capability-version', backend: 'private', token_env: 'SECRET' },
  } });
  assert.equal(result.status, 'available');
  assert.equal(result.services.gitlab.capability_sha256, capabilitySha256(gitlab));
  assert.equal(result.services.gitlab.service_version, 'opaque-next-capability-version');
  assert.equal(Object.hasOwn(result.services.gitlab, 'backend'), false);
  assert.equal(Object.hasOwn(result.services.gitlab, 'token_env'), false);
});

test('modern public rows normalize lists but reject mismatched identity claims', () => {
  const normalizedOperations = ['create_issue', 'list_projects'];
  const projected = { ...gitlab, routes: [...new Set(gitlab.routes)].sort(), operations: normalizedOperations,
    compatible_client_routes_sha256: [hash('c')] };
  const digest = capabilitySha256(projected);
  const normalized = readCloudCatalog({ version: 1, services: {
    gitlab: {
      ...gitlab,
      routes: [...gitlab.routes].reverse(),
      operations: [...gitlab.operations, 'create_issue'],
      service_version: 'opaque-next-capability-version',
      capability_sha256: digest,
    },
  } });
  assert.equal(normalized.status, 'available');
  assert.deepEqual(normalized.services.gitlab.routes, [...new Set(gitlab.routes)].sort());
  assert.deepEqual(normalized.services.gitlab.operations, ['create_issue', 'list_projects']);
  assert.equal(normalized.services.gitlab.capability_sha256, digest);
  assert.equal(normalized.services.gitlab.service_version, 'opaque-next-capability-version');
  assert.equal(readCloudCatalog({ version: 1, services: {
    gitlab: { ...service, capability_sha256: hash('0') },
  } }).status, 'invalid');
  const { capability_sha256, ...missingDigest } = service;
  assert.equal(readCloudCatalog({ version: 1, services: { gitlab: missingDigest } }).status, 'invalid');
});

test('a catalog subset preserves its opaque server revision', () => {
  const protocol = { version: 1, revision: '4492eab7337a9b00c79a56c9352ff46a93a9a5f54ce403f7f2b973d9dfd03b25', services: { gitlab: service } };
  const result = readCloudCatalog(protocol);
  assert.equal(result.status, 'available');
  assert.equal(result.revision, protocol.revision);
  assert.equal(result.services.gitlab.capability_sha256, capabilitySha256(gitlab));
});

test('binding helper copies exactly the four public frozen fields and rejects legacy rows', () => {
  const bindings = serviceBindings(catalog, ['gitlab']);
  assert.deepEqual(Object.keys(bindings.gitlab), ['kind', 'service_version', 'capability_sha256', 'routes_sha256']);
  assert.deepEqual(freezeServiceBindings(catalog, ['gitlab']), bindings);
  assert.deepEqual(checkServiceBindings(bindings, catalog.services, ['gitlab']).status, 'checked');
  assert.equal(checkServiceBindings({ gitlab: { kind: 'twin', routes_sha256: hash('a') } }, catalog.services, ['gitlab']).reason, 'binding_incomplete');
  const drift = { ...catalog.services.gitlab, capability_sha256: hash('d') };
  assert.equal(bindingDrift(bindings, { gitlab: drift }, ['gitlab']).reason, 'binding_mismatch');
  assert.equal(inspectServiceBindings(bindings, { gitlab: drift }, ['gitlab']).status, 'blocked');
  const legacy = { version: 1, services: { gitlab } };
  assert.equal(readCloudCatalog(legacy).status, 'available');
  assert.equal(Object.hasOwn(readCloudCatalog(legacy).services.gitlab, 'service_version'), false);
  assert.equal(frozenServiceBindings(legacy, ['gitlab']), null);
});

test('cache is isolated by endpoint and authorization scope and never authorizes offline design', () => {
  const cache = createCatalogCache();
  const endpoint = 'https://runner.example';
  assert.equal(cache.set(endpoint, 'scope-a', catalog), true);
  assert.equal(cache.get(endpoint, 'scope-b'), null);
  const cached = resolveCatalog({ endpoint, authorizationScope: 'scope-a', cache, offline: true });
  assert.equal(cached.status, 'cached');
  assert.equal(cached.authorized, false);
  assert.equal(cached.design_only, true);
  assert.equal(resolveCatalog({ endpoint, authorizationScope: 'scope-a', cache, offline: true }).services.gitlab.service_version, `cap-v1-${capabilitySha256(gitlab)}`);
  const live = resolveCatalog({ endpoint, authorizationScope: 'scope-a', cache, fetchCatalog: () => catalog });
  assert.equal(live.status, 'available');
  assert.deepEqual(live.source, { provider: 'cloud', mode: 'authoritative' });
  assert.equal(JSON.stringify(cached).includes('SECRET'), false);
});

test('authorization failure cannot be bypassed by attached services or cached as authoritative', () => {
  const cache = createCatalogCache();
  const endpoint = 'https://runner.example';
  const denied = resolveCatalog({
    endpoint,
    authorizationScope: 'scope-a',
    cache,
    fetchCatalog: () => ({ ...catalog, status: 'unauthorized' }),
  });
  assert.deepEqual(denied, { status: 'unauthorized' });
  assert.equal(cache.get(endpoint, 'scope-a'), null);
});

test('only unavailable may use an explicitly allowed same-scope design cache', () => {
  const cache = createCatalogCache();
  const endpoint = 'https://runner.example';
  assert.equal(cache.set(endpoint, 'scope-a', catalog), true);
  const unavailable = resolveCatalog({
    endpoint, authorizationScope: 'scope-a', cache, allowCached: false,
    fetchCatalog: () => ({ ...catalog, status: 'unavailable' }),
  });
  assert.deepEqual(unavailable, { status: 'unavailable' });
  const cached = resolveCatalog({
    endpoint, authorizationScope: 'scope-a', cache, allowCached: true,
    fetchCatalog: () => ({ ...catalog, status: 'unavailable' }),
  });
  assert.equal(cached.status, 'cached');
  assert.equal(cached.design_only, true);
  assert.equal(cached.authorized, false);
  assert.deepEqual(cached.source, { provider: 'cloud', mode: 'cache' });
  assert.equal(bindingDrift(frozenServiceBindings(catalog, ['gitlab']), cached, ['gitlab']).reason, 'catalog_not_authoritative');
  for (const status of ['forbidden', 'unauthorized', 'blocked', 'invalid', 'unexpected-state']) {
    const result = resolveCatalog({
      endpoint, authorizationScope: 'scope-a', cache, allowCached: true,
      fetchCatalog: () => ({ ...catalog, status }),
    });
    assert.equal(result.status, status === 'unexpected-state' ? 'invalid' : status);
    assert.notEqual(result.source?.mode, 'authoritative');
    assert.notEqual(result.status, 'cached');
  }
});

test('catalog revision preserves validated opaque service versions', () => {
  const opaque = { ...service, service_version: 'opaque-next-capability-version' };
  assert.equal(catalogRevision({ gitlab: opaque }), catalogRevision({ gitlab: { ...opaque } }));
  assert.notEqual(catalogRevision({ gitlab: opaque }), catalogRevision({ gitlab: service }));
});

test('directory cache persists only public metadata and refuses unsafe links', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-catalog-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = createCatalogCache({ directory: dir });
  assert.equal(cache.set('https://runner.example', 'scope-a', catalog), true);
  const [name] = readdirSync(dir);
  const files = readFileSync(path.join(dir, name), 'utf8');
  assert.match(files, /capability_sha256/);
  assert.doesNotMatch(files, /SECRET|token|ticket|authorization/i);
  const loaded = createCatalogCache({ directory: dir }).get('https://runner.example', 'scope-a');
  assert.equal(loaded.status, 'cached');
  const file = path.join(dir, name);
  rmSync(file);
  symlinkSync(path.join(dir, 'missing.json'), file);
  assert.equal(cache.get('https://runner.example', 'scope-a'), null);
  assert.equal(cache.set('https://runner.example', 'scope-a', catalog), false);
});
