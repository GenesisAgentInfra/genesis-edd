import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './project.js';
import { catalogProvider } from './mock-catalog.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// These protocol handlers are placeholders for hosted sandboxes. A project
// can rename a service, but cannot enable the missing handler locally.
const hostedOnly = new Set(JSON.parse(readFileSync(path.join(assets, 'hosted-only.json'), 'utf8')));
const identifier = /^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/;
const parameter = /^\{[A-Za-z_]\w*\}$/;

// Public selectors describe only the path shape. The lookup probe separately
// checks query filters, headers and actual responses in the seeded world.
function selector(label) {
  if (typeof label !== 'string') return null;
  const match = /^(GET|POST|PUT|PATCH|DELETE|\*) (\/[a-zA-Z0-9_.@:/{}*$-]{0,512})$/.exec(label);
  if (!match) return null;
  const [, method, url] = match;
  if (url.includes('//') || /^\/__standin(?:\/|$)/.test(url)) return null;
  const parts = url.slice(1).split('/');
  const seen = new Set();
  for (const [i, part] of parts.entries()) {
    if (part === '.' || part === '..') return null;
    if (part === '*' && i === parts.length - 1 && !seen.has('{_rest}')) continue;
    if (parameter.test(part) && !seen.has(part)) seen.add(part);
    else if (/[{}*]/.test(part)) return null;
  }
  return { method, parts };
}

// A request may be concrete or a template. A literal route cannot promise
// every member of a requested template. standin.py binds one segment per
// parameter and a final * consumes the remaining path.
export function supportsRoute(routes, target) {
  const wanted = selector(target);
  if (!wanted || !Array.isArray(routes)) return false;
  return routes.some((label) => {
    const route = selector(label);
    if (!route || (route.method !== '*' && route.method !== wanted.method)) return false;
    const have = [...route.parts], need = [...wanted.parts];
    if (have.at(-1) === '') have.pop();
    if (need.at(-1) === '' && have.at(-1) !== '*') need.pop();
    for (const [i, part] of have.entries()) {
      if (part === '*') return i < need.length;
      if (parameter.test(part) && need[i] && need[i] !== '*') continue;
      if (part !== need[i]) return false;
    }
    return have.length === need.length;
  });
}

// The stand-in dispatches the first matching route, including '*' methods.
// Looking only at browser_routes would let a page catch-all claim an API.
export function supportsBrowserRoute(entry, target) {
  if (selector(target)?.method !== 'GET' || !Array.isArray(entry?.routes)
      || !Array.isArray(entry.interfaces) || !entry.interfaces.includes('browser')
      || !Array.isArray(entry.browser_routes)) return false;
  if (target === 'GET /mcp' && entry.interfaces.includes('mcp')) return false;
  const first = entry.routes.find((label) => supportsRoute([label], target));
  return first?.startsWith('GET ') === true && entry.browser_routes.includes(first);
}

function htmlResponse(step) {
  if (!object(step) || !object(step.headers_out)) return false;
  const status = step.status ?? 200;
  if (!Number.isInteger(status) || status < 200 || status >= 300 || [204, 205].includes(status)) return false;
  const headers = Object.entries(step.headers_out);
  const types = headers.filter(([key]) => key.toLowerCase() === 'content-type');
  if (types.length !== 1 || typeof types[0][1] !== 'string'
      || !['text/html', 'application/xhtml+xml'].includes(types[0][1].split(';')[0].trim().toLowerCase())) return false;
  if (headers.some(([key, value]) => key.toLowerCase() === 'content-disposition' && /^\s*attachment\b/i.test(value))) return false;
  // Without an explicit body, a collection get can serve a page field.
  // Other missing or structured bodies are JSON-serialized by standin.py.
  return typeof step.body === 'string' ? Boolean(step.body.trim())
    : step.body === undefined && step.action === 'get' && typeof step.answer_field === 'string' && !!step.answer_field;
}

function htmlRoute(route) {
  if (route.protocol !== undefined) return false; // Protocol handlers provide their own response headers.
  if (route.sequence !== undefined) {
    return Array.isArray(route.sequence) && route.sequence.length > 0 && route.sequence.every(htmlResponse);
  }
  return (!route.action || ['list', 'get'].includes(route.action)) && htmlResponse(route);
}

// A run may inspect the same catalog for several stages or packages. Re-read
// and validate every file. Keep only the last batch's hashes in this process.
let lastBatch;

// Use the VM's exact json.dumps encoding (including ASCII escapes, numeric
// keys and 1.0 vs 1). Batch raw JSON in one isolated interpreter. Nothing in
// a project is imported or executed, and only route digests come back.
function fingerprints(texts) {
  if (!texts.length) return [];
  const input = JSON.stringify(texts);
  const key = createHash('sha256').update(input).digest('hex');
  if (key === lastBatch?.key) return lastBatch.digests;
  const code = `
import hashlib, json, sys
def digest(text):
    routes = json.loads(text).get('routes', [])
    return hashlib.sha256(json.dumps(routes, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
print(json.dumps([digest(text) for text in json.load(sys.stdin)]))
`;
  // A busy host can time out starting Python. This is a pure local calculation
  // over the same bytes; never retry a provider call or reuse a stale digest.
  const compute = () => spawnSync('python3', ['-I', '-B', '-c', code], {
    input, encoding: 'utf8', timeout: 5000,
  });
  let run = compute();
  if (run.error?.code === 'ETIMEDOUT') run = compute();
  let digests;
  if (run.status === 0) {
    try { digests = JSON.parse(run.stdout); } catch { /* never echo potentially private interpreter output */ }
  }
  if (!Array.isArray(digests) || digests.length !== texts.length ||
      !digests.every((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))) {
    throw new Error('Cannot fingerprint service routes with python3.' + (run.error?.code === 'ETIMEDOUT' ? ' Python timed out.' : ''));
  }
  lastBatch = { key, digests };
  return digests;
}

function describe(service, kind, config, protocols) {
  if (!object(config) || !Array.isArray(config.routes) || !config.routes.length
      || (config.headers !== undefined && !object(config.headers))
      || (config.operations !== undefined && !object(config.operations))
      || (config.collections !== undefined && !object(config.collections))) return null;
  const collections = Object.keys(config.collections ?? {}).sort();
  if (!collections.every((key) => identifier.test(key) && Array.isArray(config.collections[key])
      && config.collections[key].every(object))) return null;
  if (config.mcp !== undefined && !protocols.has(config.mcp)) return null;
  if (config.seed_protocol !== undefined && !protocols.has(config.seed_protocol)) return null;
  const labels = new Set();
  const browserRoutes = [];
  for (const route of config.routes) {
    if (!object(route) || typeof route.path !== 'string'
        || (route.method !== undefined && typeof route.method !== 'string')
        || (route.protocol !== undefined && !protocols.has(route.protocol))) return null;
    const label = (route.method ?? 'GET').toUpperCase() + ' ' + route.path;
    if (!selector(label)) return null;
    if (label.startsWith('GET ') && !(config.mcp && label === 'GET /mcp')
        && htmlRoute(route) && !supportsRoute([...labels], label)) browserRoutes.push(label);
    labels.add(label);
  }
  // Keep dispatch order across a JSON round trip for mixed page/API services.
  const routes = [...labels];
  const interfaces = config.mcp ? ['http', 'mcp'] : ['http'];
  if (browserRoutes.length) interfaces.push('browser');
  else routes.sort();
  const operations = Object.keys(config.operations ?? {}).filter((name) => {
    const { request, rule } = config.operations[name] ?? {};
    if (!identifier.test(name) || !object(request) || rule?.type !== 'effect' || rule.service !== service
        || (rule.where !== undefined && !object(rule.where))
        || (config.operations[name].params !== undefined && !object(config.operations[name].params))
        || typeof request.method !== 'string' || typeof request.path !== 'string') return false;
    const target = request.method + ' ' + request.path;
    return supportsRoute(routes, target)
      && supportsRoute([(rule.method ?? '*') + ' ' + (rule.path ?? '/*')], target);
  }).sort();
  const restricted = [config.mcp, config.seed_protocol, ...config.routes.map((r) => r.protocol)]
    .some((protocol) => hostedOnly.has(protocol));
  return { kind, hosted_only: restricted, interfaces, routes, operations, collections,
    ...(browserRoutes.length ? { browser_routes: browserRoutes } : {}),
    events: [], evidence: ['requests', 'state'], compatible_client_routes_sha256: [] };
}

export function localCatalog(kit, { hashes = true } = {}) {
  const folder = path.join(kit, 'standins');
  const result = { version: 1, services: {}, issues: [] };
  const provider = catalogProvider();
  const files = new Map(provider.ids().map((id) => [`${id}.json`, null]));
  const protocols = new Set(readdirSync(path.join(assets, 'protocols')).filter((file) => file.endsWith('.py'))
    .map((file) => file.slice(0, -3).replaceAll('_', '-')));
  // Do not fall back to stock definitions when a project override is broken.
  try {
    for (const dir of [kit, folder]) {
      const info = lstatSync(dir, { throwIfNoEntry: false });
      if (!info) break;
      if (!info.isDirectory()) throw new Error();
      if (dir === folder) {
        for (const file of readdirSync(dir)) if (file.endsWith('.json')) files.set(file, dir);
      }
    }
  } catch {
    result.issues.push({ service: '*', reason: 'Cannot read the kit stand-ins directory safely.' });
    return result;
  }
  const definitions = [];
  for (const file of [...files.keys()].sort()) {
    const service = file.slice(0, -5);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(service)) {
      result.issues.push({ service: '*', reason: 'Invalid stand-in file name.' });
      continue;
    }
    if (service === 'gitlab') {
      result.issues.push({ service, reason: 'GitLab is available only from the Cloud catalog; a local definition cannot claim this service.' });
      continue;
    }
    const directory = files.get(file);
    try {
      let raw;
      if (directory === folder) {
        const location = path.join(folder, file);
        if (!lstatSync(location).isFile()) throw new Error();
        raw = readFileSync(location, 'utf8');
      } else {
        raw = provider.artifact(service, provider.get(service).revision).bytes;
      }
      const entry = describe(service, directory === folder ? 'kit' : 'library', JSON.parse(raw), protocols);
      if (!entry) throw new Error();
      definitions.push({ service, entry, raw });
    } catch {
      result.issues.push({ service, reason: 'Invalid or unreadable stand-in definition. Use a regular JSON file with public routes.' });
    }
  }
  const digests = hashes ? fingerprints(definitions.map((row) => row.raw)) : [];
  definitions.forEach(({ service, entry }, i) => {
    result.services[service] = hashes ? { ...entry, routes_sha256: digests[i] } : entry;
  });
  return result;
}
