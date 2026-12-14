// Local provider for the portable service catalog. Publish capabilities, not
// request bodies, headers, example rows or executable provider definitions.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT, digest, readJSON } from './project.js';
import { standinServer } from './standin.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const library = path.join(assets, 'standins');
// Python 3.12.12 multi-platform image index, not a machine's image ID.
export const standinImage = 'python@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c';
const hosted = new Set(readJSON(path.join(assets, 'hosted.json')));
const native = new Set(readJSON(path.join(assets, 'native.json')));
export const usesHostedProvider = (id) => hosted.has(id) || native.has(id);

// Only a distributed file can supply a provider, never an id used as a path.
const sources = new Map(readdirSync(library).filter((file) => /^[a-z][a-z0-9-]*\.json$/.test(file)).sort()
  .map((file) => [file.slice(0, -5), path.join(library, file)]));
export const mockSource = (id) => sources.get(id);
let bundled;
function entries() {
  if (bundled) return bundled;
  const engine = digest(standinServer());
  bundled = new Map();
  for (const [id, file] of sources) {
    const bytes = readFileSync(file, 'utf8');
    const config = JSON.parse(bytes);
    const info = {
      id, revision: digest(JSON.stringify([standinImage, engine, digest(bytes)])),
      bindings: { baseUrl: config.url_env, token: config.token_env },
      loopback: config.sdk_loopback === true,
      providers: { local: 'standin', cloud: native.has(id) ? 'native' : hosted.has(id) ? 'twins' : 'standin' },
      routes: [...new Set(config.routes.map((route) => `${route.method ?? 'GET'} ${route.path}`))].sort(),
      ...(config.mcp ? { mcp: config.mcp } : {}),
      operations: Object.keys(config.operations ?? {}).sort(), collections: Object.keys(config.collections ?? {}).sort(),
      observations: ['requests', 'initial_state', 'final_state'],
    };
    bundled.set(id, { info, config, bytes });
  }
  return bundled;
}

export function mockCatalog(ids = [...sources.keys()]) {
  return { schemaVersion: 1, services: Object.fromEntries(ids.map((id) => {
    const entry = entries().get(id);
    if (!entry) throw Object.assign(new Error(`No bundled mock for ${id}. See catalog for available services.`), { code: 'mock_unknown' });
    return [id, structuredClone(entry.info)];
  })) };
}

// This is the same model composeText takes for legacy project configs. Only
// binding names vary by application. Scenario data stays in package seeds.
export function runtimeStandins(services = []) {
  return services.map(({ id, revision, bindings: { baseUrl: url, token } }) => {
    const entry = entries().get(id);
    if (!entry || revision !== entry.info.revision) throw Object.assign(new Error(`The local ${id} mock changed. Prepare the runtime again.`), { code: 'runtime_catalog_changed' });
    const config = { ...structuredClone(entry.config), url_env: url, token_env: token };
    // A legacy plan may already have copied the unmodified provider verbatim.
    const configText = url === entry.config.url_env && token === entry.config.token_env
      ? entry.bytes : `${JSON.stringify(config, null, 2)}\n`;
    return { name: id, url, token, config, configText };
  });
}
