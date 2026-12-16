// Local provider for the portable service catalog. Publish capabilities, not
// request bodies, headers, example rows or executable provider definitions.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateDeclaration } from './runtime-contract.js';
import { ROOT, digest, readJSON } from './project.js';
import { standinServer } from './standin.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const library = path.join(assets, 'standins');
// Python 3.12.12 multi-platform image index, not a machine's image ID.
export const standinImage = 'python@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c';
const hosted = new Set(readJSON(path.join(assets, 'hosted.json')));
const native = new Set(readJSON(path.join(assets, 'native.json')));

// Execution placement is intentionally separate from the service capability
// contract. Local Docker and hosted/Instabox execution may choose different
// implementations while consuming the same pinned service semantics.
export function serviceExecution(id) {
  return {
    local: { provider: id === 'gitlab' ? null : 'standin' },
    cloud: { provider: id === 'gitlab' ? 'twins' : native.has(id) ? 'native' : hosted.has(id) ? 'twins' : 'standin' },
  };
}
export const usesHostedProvider = (id) => serviceExecution(id).cloud.provider !== 'standin';

const fileName = /^[a-z][a-z0-9-]*\.json$/;
const sources = new Map(readdirSync(library).filter((file) => fileName.test(file) && file !== 'gitlab.json').sort()
  .map((file) => [file.slice(0, -5), path.join(library, file)]));
export const mockSource = (id) => sources.get(id);
let engine;
function describe(id, bytes) {
  const config = JSON.parse(bytes);
  const bindings = { baseUrl: config.url_env, token: config.token_env };
  validateDeclaration({ services: [{ id, bindings }] });
  if (bindings.baseUrl === bindings.token || !Array.isArray(config.routes)
      || config.routes.some(({ method = 'GET', path }) => typeof method !== 'string' || !/^(?:[A-Z]+|\*)$/.test(method)
        || typeof path !== 'string' || !path.startsWith('/'))
      || [config.operations, config.collections].some((v) => v !== undefined && (!v || typeof v !== 'object' || Array.isArray(v)))
      || (config.mcp !== undefined && typeof config.mcp !== 'string')) throw new Error('Invalid stand-in metadata.');
  const capabilities = {
    routes: [...new Set(config.routes.map((route) => `${route.method ?? 'GET'} ${route.path}`))].sort(),
    ...(config.mcp ? { mcp: config.mcp } : {}),
    operations: Object.keys(config.operations ?? {}).sort(),
    collections: Object.keys(config.collections ?? {}).sort(),
    observations: ['requests', 'initial_state', 'final_state'],
  };
  const capabilityDigest = digest(JSON.stringify(capabilities));
  engine ??= digest(standinServer());
  const revision = digest(JSON.stringify([standinImage, engine, digest(bytes)]));
  const info = {
    id, version: digest(JSON.stringify([id, capabilityDigest])), revision, capabilityDigest,
    bindings, loopback: config.sdk_loopback === true, capabilities,
    // Flat aliases for existing Write Eval consumers.
    ...capabilities,
  };
  return { info, config, bytes };
}

function localProvider(id, mode, entries) {
  return {
    id, mode,
    ids: () => [...entries.keys()],
    get: (name) => structuredClone(entries.get(name)?.info ?? null),
    artifact(name, revision) {
      const entry = entries.get(name);
      if (!entry || entry.info.revision !== revision) return null;
      return { kind: 'standin', digest: revision, bytes: entry.bytes };
    },
  };
}

let bundled;
function bundledEntries() {
  return bundled ??= new Map([...sources].map(([id, file]) => [id, describe(id, readFileSync(file, 'utf8'))]));
}
export function bundledCatalogProvider() {
  return localProvider('bundled', 'offline-fallback', bundledEntries());
}

// Only the host selects the directory. Never interpret an application service
// id as a file path, follow a linked entry, or shadow a distributed service.
export function catalogProvider() {
  const dir = process.env.GENESIS_EDD_CATALOG_DIR;
  if (!dir) return bundledCatalogProvider();
  const entries = new Map(bundledEntries());
  let current;
  try {
    if (!path.isAbsolute(dir) || !lstatSync(dir).isDirectory()) throw new Error();
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -5);
      const source = path.join(dir, file);
      if (!fileName.test(file)) throw new Error();
      current = file;
      if (id === 'gitlab' || entries.has(id) || id.startsWith('edd-') || !lstatSync(source).isFile()) throw new Error();
      entries.set(id, describe(id, readFileSync(source, 'utf8')));
      current = undefined;
    }
  } catch {
    const hint = current ? `Check ${current}: use a regular stand-in file with a unique, non-reserved id.`
      : 'Use an absolute directory of stand-in files named <service-id>.json.';
    throw Object.assign(new Error(`Invalid GENESIS_EDD_CATALOG_DIR. ${hint}`), { code: 'mock_catalog_invalid' });
  }
  return localProvider('local', 'extended', entries);
}

// Discovery needs only ids/get. Do not request artifacts until execution
// or kit generation, or include file paths and config bytes in a brief.
export function mockCatalog(ids, provider = catalogProvider()) {
  const selected = ids ?? provider.ids();
  return { schemaVersion: 2, source: { provider: provider.id, mode: provider.mode }, services: Object.fromEntries(selected.map((id) => {
    if (id === 'gitlab') throw Object.assign(new Error('GitLab is available only from the Cloud catalog.'), { code: 'runtime_cloud_only' });
    const info = provider.get(id);
    if (!info) throw Object.assign(new Error(`No mock catalog entry for ${id}. See catalog for available services.`), { code: 'mock_unknown' });
    return [id, info];
  })) };
}

// This is the same model composeText takes for legacy project configs. Only
// binding names vary by application. Scenario data stays in package seeds.
export function runtimeStandins(services = [], provider = catalogProvider()) {
  return services.map((service) => {
    const { id, revision, version, capabilityDigest } = service;
    if (id === 'gitlab' || service.service_version || service.capability_sha256) {
      throw Object.assign(new Error(`The ${id} service is bound to Cloud metadata and has no local artifact. Select Cloud explicitly.`), { code: 'runtime_cloud_only' });
    }
    const { baseUrl: url, token } = service.bindings;
    const catalog = provider.get(id);
    const artifact = provider.artifact?.(id, revision);
    let entry;
    if (artifact?.kind === 'standin' && artifact.digest === revision && typeof artifact.bytes === 'string') {
      try { entry = describe(id, artifact.bytes); } catch { /* Invalid or corrupt artifact. */ }
    }
    if (!entry || !catalog || entry.info.revision !== revision || catalog.revision !== revision || catalog.id !== id
        || catalog.version !== entry.info.version || catalog.capabilityDigest !== entry.info.capabilityDigest
        || !isDeepStrictEqual(catalog.capabilities, entry.info.capabilities) || !isDeepStrictEqual(catalog.bindings, entry.info.bindings)
        || catalog.loopback !== entry.info.loopback || (version && version !== catalog.version)
        || (capabilityDigest && capabilityDigest !== catalog.capabilityDigest)) {
      throw Object.assign(new Error(`The local ${id} mock or capability contract changed. Prepare the runtime again.`), { code: 'runtime_catalog_changed' });
    }
    const config = { ...entry.config, url_env: url, token_env: token };
    // A legacy plan may already have copied the unmodified provider verbatim.
    const configText = url === entry.config.url_env && token === entry.config.token_env
      ? entry.bytes : `${JSON.stringify(config, null, 2)}\n`;
    return { name: id, url, token, config, configText };
  });
}
