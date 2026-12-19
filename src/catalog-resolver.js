import { randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJSON, publicServiceBinding, readCatalogMetadata, serviceId, sha256, validServiceBinding } from './catalog-metadata.js';

export * from './catalog-metadata.js';
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Metadata snapshots cannot grant execution access. Callers supply the endpoint
// and a non-secret authorization scope identity from their credential boundary.
function cacheIdentity(endpoint, authorizationScope) {
  if (typeof endpoint !== 'string' || typeof authorizationScope !== 'string' ||
      !authorizationScope.trim() || authorizationScope.length > 4096) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  } catch { return null; }
  return sha256({ endpoint, authorization_scope: authorizationScope });
}
export const catalogCacheKey = cacheIdentity;

function safeDirectory(directory, create = false) {
  if (!path.isAbsolute(directory)) throw new Error('Expected an absolute catalog cache directory.');
  if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Unsafe catalog cache directory.');
  if (create) mkdirSync(directory, { mode: 0o700, recursive: true });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe catalog cache directory.');
}

// Directory is optional: in-memory snapshots support embedding without writes.
// Persistent records contain only the hashed cache identity and public metadata.
export function createCatalogCache({ directory } = {}) {
  const entries = new Map();
  return {
    get(endpoint, authorizationScope) {
      const key = cacheIdentity(endpoint, authorizationScope);
      if (!key) return null;
      let saved = entries.get(key);
      if (directory) {
        try {
          safeDirectory(directory);
          const file = path.join(directory, key + '.json');
          if (!lstatSync(file).isFile()) return null;
          const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
          try {
            const stat = fstatSync(fd);
            if (!stat.isFile() || stat.size > 1 << 20) return null;
            saved = JSON.parse(readFileSync(fd, 'utf8'));
          } finally { closeSync(fd); }
        } catch { return null; }
      }
      if (saved?.format !== 'genesis.catalog-cache/1' || saved.key !== key) return null;
      const catalog = readCatalogMetadata(saved.catalog);
      return catalog.status === 'available' ? { ...catalog, status: 'cached', design_only: true, authorized: false,
        source: { provider: 'cloud', mode: 'cache' }, authorization: 'unverified' } : null;
    },
    set(endpoint, authorizationScope, data) {
      if (data?.source?.provider === 'custom') return false;
      const key = cacheIdentity(endpoint, authorizationScope);
      const catalog = readCatalogMetadata(data);
      if (!key || catalog.status !== 'available') return false;
      const { status, ...metadata } = catalog;
      const saved = { format: 'genesis.catalog-cache/1', key, catalog: metadata };
      if (directory) {
        let temporary;
        try {
          safeDirectory(directory, true);
          const target = path.join(directory, key + '.json');
          if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
          temporary = path.join(directory, key + '.' + randomUUID() + '.tmp');
          writeFileSync(temporary, canonicalJSON(saved) + '\n', { flag: 'wx', mode: 0o600 });
          renameSync(temporary, target);
        } catch { return false; }
        finally { if (temporary) rmSync(temporary, { force: true }); }
      }
      entries.set(key, structuredClone(saved));
      return true;
    },
    clear() { entries.clear(); },
  };
}

export function resolveCatalog({ endpoint, authorizationScope, fetchCatalog, cache, offline = false, allowCached = false } = {}) {
  if (offline) return cache?.get(endpoint, authorizationScope) ?? { status: 'unavailable' };
  let live;
  try {
    const data = typeof fetchCatalog === 'function' ? fetchCatalog({ endpoint, authorizationScope }) : { status: 'unavailable' };
    if (data?.design_only || data?.status === 'cached' || ['cache', 'frozen'].includes(data?.source?.mode) || data?.source?.provider === 'custom') {
      return { status: 'blocked', reason: 'catalog_not_authoritative' };
    }
    if (data?.status !== undefined && data.status !== 'available') {
      const failure = typeof data.status === 'string' ? data.status : 'invalid';
      if (failure === 'unavailable') live = { status: 'unavailable' };
      else if (['unconfigured', 'forbidden', 'unauthorized', 'blocked', 'invalid'].includes(failure)) return { status: failure };
      else return { status: 'invalid' };
    }
    if (live?.status === 'unavailable') {
      if (allowCached) {
        const saved = cache?.get(endpoint, authorizationScope);
        if (saved) return saved;
      }
      return live;
    }
    const wire = data?.status === 'available' && data?.version === undefined && object(data?.services)
      ? { version: 1, ...data } : data;
    live = readCatalogMetadata(wire);
  }
  catch { live = { status: 'unavailable' }; }
  if (live.status === 'available') {
    cache?.set(endpoint, authorizationScope, live);
    return { ...live, source: { provider: 'cloud', mode: 'authoritative' }, authorization: 'unverified' };
  }
  // Malformed responses and authorization failures do not silently reuse old
  // capabilities. An offline design lookup is always an explicit caller choice.
  if (allowCached && live.status === 'unavailable') {
    const saved = cache?.get(endpoint, authorizationScope);
    if (saved) return saved;
  }
  return live;
}

export function frozenServiceBindings(catalog, services = Object.keys(catalog?.services ?? {})) {
  if (!object(catalog?.services) || !Array.isArray(services) ||
      !services.every((id) => typeof id === 'string' && serviceId.test(id)) ||
      new Set(services).size !== services.length) return null;
  if (catalog.source?.provider === 'custom') return null;
  if (!services.length) return {};
  // A public wire catalog must pass its digest checks before it can be frozen.
  // The schema 3 bridge also accepts already-frozen four-field runtime rows.
  if (catalog.version === 1) {
    const parsed = readCatalogMetadata(catalog);
    if (parsed.status !== 'available') return null;
    catalog = parsed;
  }
  const result = {};
  for (const id of [...services].sort()) {
    if (!Object.hasOwn(catalog.services, id)) return null;
    const binding = publicServiceBinding(catalog.services[id]);
    if (!validServiceBinding(binding)) return null;
    result[id] = binding;
  }
  return result;
}

export function bindingDrift(frozen, current, services = Object.keys(frozen ?? {})) {
  if (current?.design_only || (current?.status !== undefined && current.status !== 'available') ||
      ['cache', 'frozen'].includes(current?.source?.mode) || current?.source?.provider === 'custom') {
    return { status: 'blocked', reason: 'catalog_not_authoritative' };
  }
  if (!object(frozen) || !object(current) || !Array.isArray(services) ||
      new Set(services).size !== services.length || Object.keys(frozen).length !== services.length ||
      Object.values(frozen).some((value) => !validServiceBinding(value))) {
    return { status: 'blocked', reason: 'binding_incomplete' };
  }
  const live = frozenServiceBindings(current.version === 1 || current.schemaVersion === 3
    ? current : { services: current }, services);
  if (!live || canonicalJSON(frozen) !== canonicalJSON(live)) return { status: 'blocked', reason: 'binding_mismatch' };
  return { status: 'checked', bindings: live };
}

export function catalogBindingDigest(bindings) {
  return object(bindings) && Object.entries(bindings).every(([id, value]) =>
    serviceId.test(id) && validServiceBinding(value)) ? sha256(bindings) : null;
}

// Bridge the public wire catalog to the portable Prepare schema. Local data may
// supply binding *names* only; never a local implementation or capability pin.
export function runtimeCatalog(catalog, { local } = {}) {
  if (catalog?.source?.provider === 'custom') return { schemaVersion: 3, source: { provider: 'custom' }, services: {} };
  const parsed = readCatalogMetadata(catalog);
  if (parsed.status !== 'available') return { schemaVersion: 3, services: {} };
  return { schemaVersion: 3, source: catalog.source ?? { provider: 'cloud', mode: 'authoritative' },
    status: catalog.status ?? 'available', authorization: 'unverified',
    design_only: catalog.design_only === true || catalog.status === 'cached' || ['cache', 'frozen'].includes(catalog.source?.mode),
    ...(parsed.revision !== undefined ? { revision: parsed.revision } : {}),
    services: Object.fromEntries(Object.entries(parsed.services).map(([id, entry]) =>
      [id, { id, ...entry, ...(local?.services?.[id]?.bindings ? { bindings: structuredClone(local.services[id].bindings) } : {}) }])) };
}
