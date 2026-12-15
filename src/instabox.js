import { MODEL_PROVIDER_ENV } from './model-access.js';
import { eventProblem } from './external-events.js';
import { existsSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { ROOT, localPath } from './project.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const providers = (name) => JSON.parse(readFileSync(path.join(assets, name + '.json'), 'utf8'));
const twins = new Set(providers('hosted'));
const hosted = new Set([...twins, ...providers('native')]);

// A new empty collection outside a hosted protocol has no records to
// seed. Create-only outputs materialize on their first write. Declared
// empty lists still matter because they clear defaults.
export function unusedHostedCollection(service, config, collection) {
  return twins.has(service) && !Object.hasOwn(config?.collections ?? {}, collection)
    && Array.isArray(config?.routes)
    && !config.routes.some((route) => route?.collection === collection && route.action !== 'create');
}

// Diagnostics identify only the route, never a query, header, response or seed.
function routeLabel(route) {
  if (!route) return null;
  const name = route.method ?? 'GET';
  const method = /^(GET|HEAD|PUT|POST|DELETE|OPTIONS|PATCH|\*)$/.test(name) ? name : '?';
  const pathname = route.path.split(/[?#]/, 1)[0];
  return method + ' ' + (/^\/(?!\/)[^\s\x00-\x1f\x7f]*$/.test(pathname) ? pathname.slice(0, 160) : '[invalid path]');
}

// Offline comparison only. The VM separately checks its live catalog. Like its
// routes_sha256 check, ignore object key order but preserve route precedence.
export function hostedCompatibility(kit, names, environment) {
  const gaps = [];
  for (const service of new Set(names)) {
    if (!hosted.has(service)) continue;
    const relative = 'standins/' + service + '.json';
    const issue = (reason, detail) => gaps.push({ service, reason: 'Offline hosted check: ' + relative + ' ' + reason, ...detail });
    let config, shipped;
    try {
      config = JSON.parse(readFileSync(localPath(kit, relative), 'utf8'));
    } catch (error) {
      issue(error.code === 'ENOENT' ? 'is missing.' : 'cannot be read as JSON.');
      continue;
    }
    try {
      shipped = JSON.parse(readFileSync(path.join(assets, relative), 'utf8'));
    } catch {
      issue('has no readable shipped definition.');
      continue;
    }
    if (![config, shipped].every((c) => Array.isArray(c?.routes) && c.routes.every((r) =>
      typeof r?.path === 'string' && (r.method === undefined || typeof r.method === 'string')))) {
      issue('needs a valid routes array.');
      continue;
    }
    if (twins.has(service)) {
      let seed;
      try {
        if (environment && existsSync(path.join(environment, relative))) seed = JSON.parse(readFileSync(localPath(environment, relative), 'utf8'));
      } catch {
        issue('has an unreadable seed.');
        continue;
      }
      if (seed && Object.keys(seed).some((key) => !['collections','events'].includes(key))) issue('needs a seed with collections only or declared external events.');
      if (seed?.events !== undefined && (eventProblem(seed.events, [...names].filter((n) => twins.has(n)), { provider: true }) ||
          seed.events.some((rule) => rule.when.service !== service))) issue('has invalid or unsupported external events.');
      const collections = { ...config.collections, ...seed?.collections };
      for (const [name, items] of Object.entries(collections)) {
        if (!Object.hasOwn(shipped.collections, name)) issue('uses a collection absent from the shipped definition.');
        else if (!Array.isArray(items) || !items.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
          issue('needs collections containing arrays of records.');
        }
      }
    }
    const longer = config.routes.length > shipped.routes.length ? config.routes : shipped.routes;
    const index = longer.findIndex((_, i) => !isDeepStrictEqual(config.routes[i], shipped.routes[i]));
    if (index !== -1) {
      const route = routeLabel(config.routes[index]);
      const stock = routeLabel(shipped.routes[index]);
      issue(`differs at routes[${index}] (kit: ${route ?? 'missing'}, shipped: ${stock ?? 'missing'}).`,
        { route_index: index, route, shipped_route: stock });
    } else if (config.mcp && config.mcp !== shipped.mcp) {
      issue('requests an MCP transport unavailable in the shipped definition.');
    }
  }
  return gaps;
}

export const hostedService = (name) => hosted.has(name);

function access() {
  const url = process.env.GENESIS_EDD_RUNNER_URL;
  const ticket = process.env.GENESIS_EDD_RUNNER_TOKEN;
  if (url || ticket) return { url, ticket };
  const config = path.join(os.homedir(), '.config/genesis-edd/runner.json');
  try {
    const info = lstatSync(config);
    if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid()) return {};
    return JSON.parse(readFileSync(config, 'utf8'));
  } catch { return {}; }
}

export function runnerTools() {
  const gaps = [];
  const { url, ticket } = access() ?? {};
  let valid = false;
  try {
    const origin = new URL(url);
    valid = origin.protocol === 'https:' && url === origin.origin;
  } catch { /* report configuration without echoing credentials */ }
  if (!valid || typeof ticket !== 'string' || !ticket.trim()) {
    gaps.push({ code: 'runner_access_missing', kind: 'technical', owner: 'user', layer: 'machine',
      message: 'Configure GENESIS_EDD_RUNNER_URL (HTTPS origin) and a Genesis run ticket in GENESIS_EDD_RUNNER_TOKEN. No provider login is required.' });
  }
  return { harbor: 'harbor 0.27.0', docker: null, cpus: 1, gaps };
}

// Only transform the portable copy. Keep the kit and original checks intact.
export function stageInstaBox(task, { screen = false, modelProvider } = {}) {
  const dir = path.join(task, 'environment');
  const file = path.join(dir, 'docker-compose.yaml');
  if (!existsSync(file)) throw new Error('The hosted runner needs a generated Compose task.');
  const doc = parse(readFileSync(file, 'utf8'), { merge: true });
  const main = doc.services?.main;
  if (!main || !main.build) throw new Error('Expected the generated main build.');
  const names = Object.keys(doc.services).filter((key) => key !== 'main');
  if (names.length > 100) throw new Error('Too many services for one trial.');
  const hosts = {};
  const loopback = /^service:([a-z][a-z0-9_-]*)$/.exec(main.network_mode)?.[1];
  if (names.length && main.network_mode !== undefined && !names.includes(loopback)) {
    throw new Error('A loopback provider must reference a generated service.');
  }
  for (const name of names) {
    const service = doc.services[name];
    if (!/^[a-z][a-z0-9_-]*$/.test(name) || service.command?.[1] !== '/opt/standin.py' ||
        doc.configs?.[name+'-config']?.file !== './.edd-kit/standins/'+name+'.json' ||
        doc.configs?.[name+'-seed']?.file !== './standins/'+name+'.json') {
      throw new Error('Unsupported custom service '+name+'. Use the standard stand-in kit.');
    }
    if (hosted.has(name)) {
      const seed = JSON.parse(readFileSync(path.join(dir, 'standins', name+'.json')));
      if (Object.keys(seed).some((key) => key !== 'collections' && !(key === 'events' && twins.has(name)))) {
        throw new Error('Hosted seeds must contain collections only or validated twin events.');
      }
    }
    hosts[name] = name === loopback ? '127.0.0.1' : '127.0.0.' + (Object.keys(hosts).length+2);
    delete doc.services[name];
    delete doc.configs[name+'-config'];
    delete doc.configs[name+'-seed'];
  }
  if (names.length) {
    const conflicts = hostedCompatibility(path.join(dir, '.edd-kit'), names, dir);
    if (conflicts.length) throw new Error(conflicts.map(({ reason }) => reason).join(' ') +
      ' Restore the shipped service definitions. For a project-specific protocol, use a separately named stand-in or run locally with Docker.');
    delete doc.configs.standin;
    delete main.depends_on;
    delete main.network_mode;
    delete doc.volumes;
    main.extra_hosts = hosts;
    if (!doc.networks?.default?.internal) throw new Error('Hosted stand-ins require a sealed network.');
  } else if (main.network_mode !== 'none') throw new Error('Hosted tasks must disable public networking.');
  if (modelProvider !== undefined) {
    if (typeof modelProvider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, modelProvider) || screen) throw new Error('Unsupported hosted model configuration.');
    const variable = MODEL_PROVIDER_ENV[modelProvider];
    const base = modelProvider === 'openai' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL';
    main.environment ??= {};
    if (Array.isArray(main.environment) || typeof main.environment !== 'object'
        || [base, variable, ...(modelProvider === 'openai' ? ['OPENAI_API_BASE'] : ['ANTHROPIC_AUTH_TOKEN'])]
          .some((key) => Object.hasOwn(main.environment, key))) {
      throw new Error('Existing provider configuration conflicts with hosted model access. Keep the project route or explicitly resolve it before running.');
    }
    main.environment[variable] = 'genesis-vm-only';
    main.environment[base] = 'http://127.0.0.1:18127' + (modelProvider === 'openai' ? '/v1' : '');
  }
  if (names.length || screen || modelProvider) main.volumes = ['./.edd-receipts:/evidence/services:ro', './.edd-bus:/opt/edd-bus:ro'];
  main.stop_grace_period ??= '0s';
  writeFileSync(file, stringify(doc, { lineWidth: 0 }));
  return hosts;
}

export function hostedCall(item, target, logs, options, steps) {
  const attempts = options.attempts ?? 1;
  const access = options.modelAccess;
  const args = { steps, agent: options.agent, desktop: options.desktop, model: options.model, services: item.hosts,
    ...(options.browserOrigin ? { browser_origin: options.browserOrigin } : {}),
    ...(access ? { model_provider: access.provider } : {}),
    hosted_required: Object.keys(item.hosts).filter((name) => hosted.has(name)) };
  return { id: item.id, target, logs, attempts, timeout: options.timeout, overlay: { services: ['main'], kept: [] },
    log: path.join(logs,'harbor.log'), cwd: target, timeout_ms: options.timeout * attempts * 60_000,
    command: ['python3','-I',path.join(ROOT,'src/hosted_client.py'),item.directory,options.harness,logs,String(attempts),JSON.stringify(args),
      ...(access ? [JSON.stringify({ source: access.source, repo: options.modelRepo, node: process.execPath })] : [])],
    env: {}, unset: options.withheld ?? [] };
}
