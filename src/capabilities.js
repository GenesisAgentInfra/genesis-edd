// Only service metadata crosses the discovery boundary. The CLI never sends
// the case, kit, names or seed to a provider to decide whether a plan fits.
import { cliInputPlan } from './input-bindings.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readJSON } from './project.js';
import { eventProblem, protectedRoutes } from './external-events.js';
import { localCatalog, supportsBrowserRoute, supportsRoute } from './catalog.js';
import { hostedCompatibility, hostedService, runnerTools } from './instabox.js';
import { bindingDrift, frozenServiceBindings, readCatalogMetadata, resolveCatalog } from './catalog-resolver.js';

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => Array.isArray(v) ? v : [];
const own = (obj, key) => Object.hasOwn(obj, key) ? obj[key] : undefined;
const name = /^[a-z0-9][a-z0-9_-]*$/;
const label = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;
const sha = /^[a-f0-9]{64}$/;
const signatures = /^(GET|PATCH|PUT|POST|DELETE|\*) \/(?!\/|__standin)[a-zA-Z0-9_@.:/*{}$-]{0,512}$/;
const matches = (pattern, v) => typeof v === 'string' && pattern.test(v);

// Project only the published v1 fields, including on a newer server. In
// particular never echo an upstream error page or a run ticket in a brief.
export function readCloudCatalog(data) {
  const result = readCatalogMetadata(data);
  if (result.status !== 'available') return result;
  // The public reader intentionally omits source-only implementation fields.
  return result;
}

// The exact four-field binding sent to the hosted job protocol. A missing
// entry is represented by null so callers can fail closed without inventing a
// service version from an old cached record.
export const serviceBindings = frozenServiceBindings;
export const checkServiceBindings = bindingDrift;

function fetchCloudCatalog() {
  if (runnerTools().gaps.length) return { status: 'unconfigured' };
  const r = spawnSync('python3', ['-I', '-B', path.join(ROOT,'src/hosted_client.py'), '--catalog'], {
    // Allow one bounded retry for a transient catalog GET, never a job POST.
    encoding: 'utf8', timeout: 12_000, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (r.status !== 0) return { status: 'unavailable' };
  try { return readCloudCatalog(JSON.parse(r.stdout)); } catch { return { status: 'invalid' }; }
}

// The plain CLI call needs the same authoritative source as scoped callers.
// Raw metadata is not an authority until it passes the shared resolver.
export function cloudCatalog(options = {}) {
  // A caller-scoped cache needs a transport bound to that same endpoint and
  // scope. The legacy credential-separated subprocess does not expose them.
  if (!options.offline && (options.endpoint !== undefined || options.authorizationScope !== undefined) &&
      typeof options.fetchCatalog !== 'function') return { status: 'blocked', reason: 'catalog_scope_unverified' };
  return resolveCatalog({ ...options, fetchCatalog: options.fetchCatalog ?? (() => fetchCloudCatalog()) });
}

export function catalogBrief(local, cloud) {
  // Full routes and recipes are available on demand via eval catalog.
  const summary = ({ services }) => Object.fromEntries(Object.entries(services).map(([key, entry]) =>
    [key, { kind: entry.kind, ...(entry.hosted_only ? { hosted_only: true } : {}), interfaces: entry.interfaces, routes: entry.routes.length,
      operations: entry.operations.length, events: entry.events, evidence: entry.evidence }]));
  return {
    version: 1, local: summary(local), issues: local.issues,
    cloud: ['available', 'cached'].includes(cloud?.status) ? { status: cloud.status, services: summary(cloud),
      ...(cloud.revision !== undefined ? { revision: cloud.revision } : {}),
      ...(cloud.status === 'cached' || cloud.design_only ? { design_only: true, authorization: 'unverified' } : {}) }
      : { status: cloud?.status ?? 'not_requested' },
  };
}

// This mirrors the VM's resolution order. A non-hosted service that the
// runner does not claim uses the sealed VM's copy of the local definition.
export function cloudPlan(local, cloud, services, kit) {
  if (cloud.status === 'cached' || cloud.design_only || ['cache', 'frozen'].includes(cloud.source?.mode) || cloud.source?.provider === 'custom') return { status: 'blocked', gaps: [{ service: '*', reason: 'A current Cloud catalog is required. Cached or custom metadata cannot authorize execution.' }] };
  if (cloud.status !== 'available') return { status: cloud.status, gaps: [] };
  const resolved = {};
  const gaps = [];
  const issue = (service, reason) => gaps.push({ service, reason });
  const configured = services.filter((key) => existsSync(path.join(kit, 'standins', key + '.json')));
  for (const { service, reason } of hostedCompatibility(kit, configured)) issue(service, reason);
  for (const key of services) {
    const remote = own(cloud.services, key);
    const config = own(local.services, key);
    if (remote?.service_version && (!config || config.kind === 'library')) {
      resolved[key] = remote;
    } else if (!config) {
      issue(key, 'missing client definition');
    } else if (!remote) {
      if (hostedService(key)) issue(key, 'required provider missing from live catalog');
      else if (config.hosted_only) issue(key, 'VM fallback has no implementation for this protocol');
      else resolved[key] = { ...config, kind: 'vm' };
    } else if (remote.kind === 'native' && !hostedService(key)) {
      issue(key, 'native provider requires client support');
    } else if (remote.routes_sha256 !== config.routes_sha256 &&
        !(remote.kind === 'twin' && remote.compatible_client_routes_sha256.includes(config.routes_sha256))) {
      issue(key, 'client route fingerprint is incompatible with the live provider');
    } else if (config.interfaces.includes('mcp') && !remote.interfaces.includes('mcp')) {
      issue(key, 'client requires MCP but provider lacks it');
    } else resolved[key] = remote;
  }
  const bindings = frozenServiceBindings({ services: resolved }, services);
  return { status: gaps.length ? 'blocked' : 'checked', services: resolved, gaps,
    ...(bindings ? { service_bindings: bindings } : {}) };
}

function missing(entry, need) {
  if (!entry) return 'service definition unavailable';
  if (need.interface === 'browser' && (!need.route || /[{}*]/.test(need.route) ||
      !supportsBrowserRoute(entry, need.route))) return 'browser needs a concrete GET route serving an HTML page';
  if (need.route && !supportsRoute(entry.routes, need.route)) return 'unsupported HTTP route';
  for (const [key, field] of [['operation','operations'],['collection','collections'],['interface','interfaces'],['evidence','evidence']]) {
    if (need[key] && !entry[field].includes(need[key])) return 'unsupported ' + key + ' ' + need[key];
  }
  return null;
}

const keysOnly = (value, fields) => record(value) && Object.keys(value).every((field) => fields.includes(field));
function validNeed(need) {
  return keysOnly(need, ['service','route','operation','collection','interface','evidence']) &&
    matches(name, need.service) && Object.keys(need).some((key) => !['service','evidence'].includes(key)) &&
    Object.entries(need).every(([k,v]) => matches(k === 'route' ? signatures : k === 'service' ? name : label, v));
}

const nonempty = (v) => typeof v === 'string' && v.trim().length > 0;
// How a dependency is reached, as the user confirms it (access in an entry
// of dependencies): via says whether a live one reaches the real service or
// a test account the user owns for this, a frozen one a recording or a
// stand-in, a simulated one a stand-in; credentials are the host variables
// that carry its key or token; browser_state the host variable that names a
// logged-in browser state file, or null; side_effects what a run may change
// there, required for a live one ("none" for read-only access); terms what
// the service's terms say of automated access, when that is a risk.
const ACCESS_VIA = { live: ['real_service', 'test_account'], frozen: ['recorded', 'stand_in'], simulated: ['stand_in'] };
const ACCESS_KEYS = ['via', 'credentials', 'browser_state', 'side_effects', 'terms'];
const HOST_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Why an entry's access is not valid, or null.
export function accessProblem(entry) {
  const { access } = entry;
  if (access === undefined) return null;
  if (!record(access)) return 'has an access that is not an object.';
  const unknown = Object.keys(access).filter((key) => !ACCESS_KEYS.includes(key));
  if (unknown.length) return `has access fields this version does not know: ${unknown.join(', ')} (it knows ${ACCESS_KEYS.join(', ')}).`;
  if (!ACCESS_VIA[entry.mode].includes(access.via)) return `is ${entry.mode}, so access.via is ${ACCESS_VIA[entry.mode].join(' or ')}.`;
  if (access.credentials !== undefined && (!Array.isArray(access.credentials) || access.credentials.some((name) => typeof name !== 'string' || !HOST_NAME.test(name))
    || new Set(access.credentials).size !== access.credentials.length)) return 'has access.credentials that are not a list of distinct host variable names.';
  if (access.browser_state !== undefined && access.browser_state !== null && (typeof access.browser_state !== 'string' || !HOST_NAME.test(access.browser_state))) {
    return 'has an access.browser_state that is neither null nor the name of the host variable that holds the path of the state file.';
  }
  if (access.side_effects !== undefined && !nonempty(access.side_effects)) return 'has an empty access.side_effects.';
  if (entry.mode === 'live' && !nonempty(access.side_effects)) return 'is live, so access.side_effects says what a run may change there ("none" for read-only access).';
  if (access.terms !== undefined && access.terms !== null && !nonempty(access.terms)) return 'has an empty access.terms.';
  return null;
}

function httpsOrigin(origin) {
  if (typeof origin !== 'string') return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin;
  } catch { return false; }
}

// This declaration is controlled by the project, independent of a proposed
// case. It does not grant access, transfer state, or change any network.
export function liveBrowserSource(harness, service) {
  if (!record(harness?.live_browser) || !matches(name, service)) return null;
  const source = own(harness.live_browser, service);
  if (!keysOnly(source, ['origin', 'access']) || !httpsOrigin(source.origin) ||
      source.access?.side_effects !== 'none' || accessProblem({ mode: 'live', access: source.access })) return null;
  return source;
}

export function liveBrowserNeeds(journey) {
  return list(journey?.stages).flatMap((s) => list(s?.needs))
    .filter((n) => n?.interface === 'browser' && Object.hasOwn(n, 'origin'));
}

// The runner's vault accepts canonical HTTPS DNS origins only. A valid
// local declaration (for example, a loopback IP) may still be ineligible.
export function screenOrigin(origin) {
  if (!httpsOrigin(origin)) return false;
  const { hostname, port } = new URL(origin);
  const labels = hostname.split('.');
  return port !== '0' && hostname.length <= 253 && labels.length > 1 && /^[a-z]/.test(labels.at(-1)) &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

// Capability only. The caller must separately authorize the selected origin
// and the runner must check its own session before it starts the job.
export function screenServices(harness, services) {
  if (harness?.browser_transport !== 'genesis-screen-v1' || !services.length) return null;
  const origin = liveBrowserSource(harness, services[0])?.origin;
  if (!screenOrigin(origin)) return null;
  for (const service of services) {
    const source = liveBrowserSource(harness, service);
    if (source?.origin !== origin || source.access.via !== 'test_account' ||
        source.access.credentials?.length || source.access.browser_state) return null;
  }
  return origin;
}

export function screenCompatible(harness, journey) {
  if (journey?.desktop !== true) return null;
  // A single remote display cannot also document a visit on the sealed
  // container's desktop. All required pages must be visible in one movie.
  const pages = list(journey.stages).flatMap((s) => list(s?.needs)).filter((n) => n?.interface === 'browser');
  const origin = screenServices(harness, pages.map((page) => page.service));
  return origin && pages.every((page) => page.origin === origin && pageRoute(page.route) &&
    keysOnly(page, ['interface', 'service', 'origin', 'route'])) ? origin : null;
}

function pageRoute(route) {
  return matches(signatures, route) && route.startsWith('GET ') &&
    !/[{}*]/.test(route) && supportsRoute([route], route);
}

const slackButton = { service: 'slack', name: 'block_actions' };
const isButton = (event) => event?.service === slackButton.service && event?.name === slackButton.name;

// This is a client-side capability. Provider POST support alone cannot
// deliver an interaction. Re-check the pinned helpers even at run time.
export function adapterEvents(kit, harness) {
  if (harness?.stdin_mode !== 'lines' || !list(harness.event_drivers).some(isButton)) return [];
  try {
    for (const file of ['slack_events.py', 'service_relay.py']) {
      if (!readFileSync(path.join(kit, file)).equals(readFileSync(path.join(ROOT, 'skills/write-eval/assets', file)))) return [];
    }
    return [slackButton];
  } catch { return []; }
}

function markers(input) {
  const found = [];
  function visit(v) {
    if (Array.isArray(v)) v.forEach(visit);
    else if (record(v)) {
      if (Object.hasOwn(v, '$event')) found.push(Object.keys(v).length === 1 ? v.$event : null);
      else Object.values(v).forEach(visit);
    }
  }
  try { visit(JSON.parse(input)); } catch { /* a non-JSON caller is literal */ }
  return found;
}

function validButton(spec) {
  const text = (s) => typeof s === 'string' && s.trim().length > 0;
  return isButton(spec) && keysOnly(spec, ['service','name','actor','action_id','channel','contains','team','block_id']) &&
    ['actor','action_id','channel'].every((k) => text(spec[k])) &&
    ['team','block_id'].every((k) => !(k in spec) || text(spec[k])) &&
    (text(spec.contains) || (list(spec.contains).length && spec.contains.every(text)));
}

export function checkStages(kit, scenarios, journey, local, cloud, requireKit = false) {
  return assessStages(kit, scenarios, journey, local, cloud, requireKit);
}

// Only a design can leave HTML providers and live access unresolved. Return
// no preflight verdict here. Package creation and execution always use the
// strict check above, even when the input comes from a saved design.
export function designStages(kit, scenarios, journey) {
  const pending = [];
  const local = localCatalog(kit, { hashes: false });
  const result = assessStages(kit, scenarios, journey, local, null, false, pending);
  for (const gap of result.local.gaps) {
    for (const stage of list(journey.stages)) {
      if (list(stage?.needs).some((n) => n?.service === gap.service && !Object.hasOwn(n, 'origin'))) {
        for (const scenario of list(stage.covers)) pending.push({ scenario, ...gap, scope: 'local' });
      }
    }
  }
  return { records: result.records, gaps: result.gaps, environment: { gaps: pending } };
}

// Named double-brace references in executable fields are reserved design
// slots. Never expand these by textual substitution or hand them to a caller.
// A trusted binding must produce a concrete case and pass preflight again.
export function instructionSlotGaps(instruction, lines = false) {
  return unboundInputs({ instruction }, lines);
}

function unboundInputs(journey, lines) {
  const uses = new Map();
  function inspect(value, location) {
    // Stringifying decoded JSON would turn whitespace inside a slot back
    // into escapes. Inspect the keys and values the adapter actually sees.
    if (Array.isArray(value)) return value.forEach((item) => inspect(item, location));
    if (record(value)) {
      for (const [key, item] of Object.entries(value)) {
        inspect(key, location);
        inspect(item, location);
      }
      return;
    }
    if (typeof value !== 'string') return;
    for (const match of value.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*\}\}/g)) {
      const name = match[1];
      if (!uses.has(name)) uses.set(name, new Set());
      uses.get(name).add(location);
    }
  }
  function inspectJSON(text, location) {
    let value;
    try { value = JSON.parse(text); } catch { return false; }
    inspect(value, location);
    return true;
  }
  const records = lines ? journey.instruction.split('\n').filter((v) => v.trim()) : [journey.instruction];
  records.forEach((text, i) => {
    const location = 'input ' + (i + 1);
    // Legacy instructions may contain JSON lines without a declared mode.
    if (!inspectJSON(text, location) && /[\r\n]/.test(text)) {
      for (const line of text.split(/\r\n?|\n/)) {
        if (line.trim() && !inspectJSON(line, location)) inspect(line, location);
      }
    }
    inspect(text, location);
  });
  for (const key of ['lookups', 'stages', 'receipts']) {
    if (journey[key] !== undefined) inspect(journey[key], key);
  }
  // The Python authoring helper encodes query strings before validation.
  for (const { target } of list(journey.lookups).filter(record)) {
    if (typeof target !== 'string') continue;
    const query = target.indexOf('?');
    if (query === -1) continue;
    for (const [key, value] of new URLSearchParams(target.slice(query + 1))) {
      inspect(key, 'lookups');
      inspect(value, 'lookups');
    }
  }
  return [...uses].map(([slot, locations]) => ({ slot, locations: [...locations],
    reason: 'Unresolved design input. Bind it to an independently verified prerequisite or observed subject before execution.' }));
}

function assessStages(kit, scenarios, journey, local, cloud, requireKit, pending = null) {
  const gaps = [];
  const deferredPages = new Set();
  const defer = (stage, need, reason) => {
    deferredPages.add(need);
    const { service, route, origin } = need;
    // A shared caller input can cover unrelated outcomes. Prefer the exact
    // scenario(s) that required this site over the rest of the stage.
    const required = scenarios.filter((s) => stage.covers.includes(s.case) && list(s.evidence).some((mark) =>
      mark?.startsWith('human browser ') && mark.split(' ').slice(2).includes(service))).map((s) => s.case);
    for (const scenario of required.length ? required : stage.covers) {
      pending.push({ scenario, service, route, ...(origin ? { origin } : {}), reason });
    }
  };
  const gap = (stage, reason, facts = {}) => gaps.push({ stage, reason, ...facts });
  const ids = new Set(scenarios.map((s) => s.case));
  const services = new Set(list(journey.services));
  const used = new Set();
  const seen = new Set();
  let harness = {};
  try { harness = readJSON(path.join(kit, 'harness.json')); } catch { /* default to one input */ }
  const screen = screenCompatible(harness, journey);
  const slots = unboundInputs(journey, harness?.stdin_mode === 'lines');
  const bound = !pending && journey.input_bindings !== undefined && cliInputPlan(journey, harness, slots);
  if (!pending && journey.input_bindings !== undefined && !bound) gap(null, 'Invalid CLI bindings. Use a generated stdin-json CLI and exact, fully bound Slack thread inputs.');
  for (const item of bound ? [] : slots) {
    if (pending) pending.push(item);
    else gaps.push({ stage: null, ...item });
  }
  const records = harness?.stdin_mode === 'lines' ? journey.instruction.split('\n').filter((v) => v.trim()).length : 1;
  const stages = list(journey.stages);
  const drivers = adapterEvents(kit, harness);
  const callbacks = new Set();
  const inputs = journey.instruction.split('\n').filter((v) => v.trim()).map(markers);
  // Compose starts all services already installed in the kit.
  const configured = Object.keys(local.services).filter((key) => local.services[key].kind === 'kit');
  const all = [...new Set([...configured, ...services])];
  const plan = cloud ? cloudPlan(local, cloud, all, kit) : null;
  if (ids.size !== scenarios.length) gap(null, 'ambiguous scenario identifiers');
  for (const problem of local.issues) gap(null, problem.reason, { service: problem.service });
  if (requireKit) {
    for (const service of services) if (own(local.services, service)?.kind !== 'kit') {
      gap(null, 'missing installed service. Run eval plan to bind the kit', { service });
    }
  }
  let previous = 0;
  if (!stages.length) gap(null, 'stages must bind every success scenario, including manual checks');
  for (const [i, stage] of stages.entries()) {
    const at = i + 1;
    if (!keysOnly(stage, ['record','after','event','covers','needs','handoff']) || !list(stage.covers).length ||
        !Array.isArray(stage.needs) || stage.covers.some((id) => typeof id !== 'string')) {
      gap(at, 'expected covers, needs and either a record or an external event after a record');
      continue;
    }
    for (const id of stage.covers) {
      if (!ids.has(id) || seen.has(id)) gap(at, 'unknown or duplicate scenario', { scenario: id });
      seen.add(id);
    }
    const facts = { covers: stage.covers };
    if ('handoff' in stage) {
      const h = stage.handoff;
      const body = /^body(?:\.[a-zA-Z0-9_-]+)+$/;
      const message = /^(?:blocks\.[a-zA-Z0-9_.-]+|text)$/;
      if (!isButton(stage.event) || !keysOnly(h, ['service','method','path','record','where','equals','required']) ||
          ('required' in h && typeof h.required !== 'boolean') ||
          (h.required === true && (typeof h.path !== 'string' || /[*{}]/.test(h.path) ||
            !record(h.where) || !record(h.equals) ||
            !Object.values(h.where).some((v) => (typeof v === 'string' && v.trim()) || Number.isSafeInteger(v)) ||
            Object.entries(h.where).some(([key, value]) => Object.hasOwn(h.equals, key) ||
              (typeof value === 'string' && !value.trim()) || (typeof value === 'number' && !Number.isSafeInteger(value))))) ||
          !services.has(h.service) || !Number.isInteger(h.record) || h.record < stage.record || h.record > records ||
          !matches(signatures, h.method + ' ' + h.path) || !['POST','PUT','PATCH'].includes(h.method) ||
          !record(h.equals) || !Object.keys(h.equals).length ||
          !Object.entries(h.equals).every(([k,v]) => body.test(k) && matches(message, v)) ||
          !record(h.where) || !Object.keys(h.where).length || !Object.entries(h.where).every(([k,v]) => body.test(k) && ['string','number','boolean'].includes(typeof v)) ||
          !stages.some((s) => s?.record === h.record && list(s.needs).some((n) =>
            n?.service === h.service && n?.route === h.method + ' ' + h.path))) {
        gap(at, 'handoff needs a bound downstream write, message fields and literal recipient criteria', facts);
      }
    }
    if ('record' in stage && isButton(stage.event) && !('after' in stage)) {
      const slot = stage.record;
      const spec = inputs[slot - 1];
      if (!Number.isInteger(slot) || slot !== previous + 1 || !previous || slot > records ||
          !keysOnly(stage.event, ['service','name']) || !services.has('slack') ||
          !stages.slice(0, i).some((s) => s?.record < slot && list(s.needs).some((n) =>
            n?.service === 'slack' && n?.route === 'POST /chat.postMessage'))) {
        gap(at, 'a button callback requires a preceding Slack post and the next caller input', facts);
      } else if (!drivers.some(isButton)) {
        gap(at, 'missing adapter event driver', facts);
      } else if (spec?.length !== 1 || !validButton(spec[0])) {
        gap(at, 'expected one complete Slack button selector in the bound JSON input', facts);
      } else {
        callbacks.add(slot);
        previous = slot;
      }
    } else if ('event' in stage || 'after' in stage) {
      const event = stage.event;
      if ('record' in stage || !keysOnly(event, ['service','name']) || !matches(name, event.service) ||
          !matches(label, event.name) || !services.has(event.service) || !previous || stage.after !== previous) {
        gap(at, 'external event needs a declared service, name and the preceding input number in after', facts);
      } else {
        used.add(event.service);
        const entry = own(local.services, event.service);
        // An outbound API or a preloaded row cannot generate a user callback.
        // No driver exists in the literal-input adapter. Fail closed even if a
        // future provider advertises the event before the client supports it.
        const reason = entry?.events.includes(event.name) ? 'missing adapter event driver' : 'unsupported inbound event';
        gap(at, reason, { ...facts, service: event.service, event: event.name, after: stage.after });
        if (plan?.services) plan.gaps.push({ stage: at, service: event.service, event: event.name,
          reason: own(plan.services, event.service)?.events.includes(event.name) ? 'missing adapter event driver' : 'unsupported inbound event' });
      }
    } else if (!Number.isInteger(stage.record) || stage.record < 1 || stage.record > records ||
        stage.record < previous || stage.record > previous + 1) gap(at, 'missing or out-of-order caller input', facts);
    else previous = stage.record;
    for (const need of stage.needs) {
      // Page traffic must be distinct from a simulated API of the same
      // name. A live page cannot supply a ledger, lookup or callback.
      if (record(need) && (Object.hasOwn(need, 'origin') ||
          (need.interface === 'browser' && record(harness?.live_browser) && Object.hasOwn(harness.live_browser, need.service)))) {
        const source = liveBrowserSource(harness, need.service);
        if (!keysOnly(need, ['interface','service','origin','route']) || !matches(name, need.service) ||
            need.interface !== 'browser' || !httpsOrigin(need.origin) || !pageRoute(need.route) ||
            (!pending && source?.origin !== need.origin)) {
          gap(at, 'live browser needs the exact project-declared read-only HTTPS origin and a concrete GET page',
            matches(name, need.service) ? { ...facts, service: need.service } : facts);
        } else if (journey.desktop !== true) {
          gap(at, 'browser interaction needs desktop recording', { ...facts, service: need.service });
        } else if (pending) {
          defer(stage, need, screen ? 'The selected origin needs an authorized browser session and access verification.' : source?.origin === need.origin
            ? 'Live browser access is unverified. Sealed environments cannot reach this origin.'
            : 'The project has no matching read-only live browser binding. The proposed origin grants no access.');
        } else if (plan && !screen) {
          plan.gaps.push({ stage: at, service: need.service, reason: 'Hosted runs are sealed and cannot reach a live browser origin' });
        }
        continue;
      }
      if (!validNeed(need) || !services.has(need.service)) {
        gap(at, 'declare a service and at least one route, operation, collection or interface', facts);
        continue;
      }
      if (need.interface === 'browser' && journey.desktop !== true) {
        gap(at, 'browser interaction needs desktop recording', { ...facts, service: need.service });
      }
      const reason = missing(own(local.services, need.service), need);
      if (pending && reason && need.interface === 'browser' && pageRoute(need.route) &&
          keysOnly(need, ['service', 'interface', 'route'])) {
        defer(stage, need, 'No available HTML page matches this GET route.');
        continue;
      }
      used.add(need.service);
      if (reason) gap(at, reason, { ...facts, service: need.service, ...(need.route ? { route: need.route } : {}) });
      if (plan?.services) {
        const remote = missing(own(plan.services, need.service), need);
        if (remote) plan.gaps.push({ stage: at, service: need.service, reason: remote });
      }
    }
  }
  for (const lookup of list(journey.lookups)) {
    const input = lookup?.record ?? 1;
    const route = lookup?.method + ' ' + String(lookup?.target).split('?')[0];
    if (!stages.some((s) => s?.record === input && list(s.needs).some((n) => record(n) && n.service === lookup?.service &&
        !Object.hasOwn(n, 'origin') && !deferredPages.has(n))) ||
        !supportsRoute(own(local.services, lookup?.service)?.routes, route)) {
      gap(null, 'lookup needs a reachable route and service bound to its input', { service: lookup?.service, record: input });
    }
  }
  if (list(harness?.event_drivers).length) inputs.forEach((row, index) => {
    if (row.length && !callbacks.has(index + 1)) gap(null, 'unbound callback input', { record: index + 1 });
  });
  if (previous !== records) gap(null, 'unbound caller input', { records, bound: previous });
  for (const id of ids) if (!seen.has(id)) gap(null, 'unbound success scenario', { scenario: id });
  const pendingServices = new Set([...deferredPages].filter((need) => !Object.hasOwn(need, 'origin')).map((need) => need.service));
  for (const key of services) if (!used.has(key) && !pendingServices.has(key)) gap(null, 'service has no bound capability', { service: key });
  for (const key of Object.keys(journey.receipts ?? {})) {
    if (!used.has(key)) gap(null, 'receipt source has no bound capability', { service: key });
  }
  for (const s of scenarios) {
    for (const [index, evidence] of list(s.evidence).entries()) {
      const [source, method, ...sites] = evidence?.split?.(/\s+/) ?? [];
      // Constraints are stored once at the end of the journey. Their evidence
      // may come from an earlier operation, even when the last stage uses no service.
      const covering = index >= s.constraintStart ? stages : stages.filter((step) => list(step?.covers).includes(s.case));
      // Read this independently of the proposed bindings. Otherwise dropping
      // the browser need or substituting an API could pass as manual review.
      if (source === 'human' && method === 'browser') {
        if (!sites.length) gap(null, 'browser review needs a named service', { scenario: s.case });
        for (const service of sites) {
          if (!covering.some((step) => list(step?.needs).some((need) => need?.service === service && need.interface === 'browser'))) {
            gap(null, 'missing required browser page on the covering stage', { scenario: s.case, service });
          }
        }
      }
      if (source && !['reply','human'].includes(source) &&
          !covering.some((step) => list(step?.needs).some((need) =>
            need?.service === source && !Object.hasOwn(need, 'origin') && !deferredPages.has(need)))) {
        gap(null, 'required evidence source is missing from stage', { scenario: s.case, service: source });
      }
    }
  }
  const localGaps = [...services].filter((key) => own(local.services, key)?.hosted_only)
    .map((service) => ({ service, reason: 'local protocol is a placeholder that requires a hosted sandbox' }));
  if (bound) localGaps.push({ service: 'slack', reason: 'CLI thread input bindings require the Cloud Slack Twin.' });
  const eventError = eventProblem(journey.external_events, journey.services);
  if (eventError) gap(null, eventError);
  for (const event of eventError ? [] : list(journey.external_events)) {
    const { when, action, observe, before } = event;
    for (const op of [when, action, observe, ...protectedRoutes(before)]) {
      const service = op.service;
      const route = op.method + ' ' + op.path.replace(/\{(?:response|body)\.[^/]+?\}/g, 'bound');
      const entry = own(local.services, service);
      if (!entry || !supportsRoute(entry.routes, route)) gap(null, 'unsupported external event route', { service, route });
      if (plan?.status === 'checked') {
        const remote = own(plan.services, service);
        if (remote?.kind !== 'twin' || !remote.events?.includes('after_request') ||
            !remote.evidence?.includes('external_events') || !supportsRoute(remote.routes, route)) {
          plan.gaps.push({ service, reason: 'hosted external action or receipt unavailable' });
        }
      }
    }
    if (when.service !== action.service) {
      localGaps.push({ service: when.service, reason: 'cross-service external actions require hosted twins' });
    }
  }
  if (plan && (plan.gaps.length || (plan.status === 'checked' && gaps.length))) plan.status = 'blocked';
  const live = liveBrowserNeeds(journey);
  const recovery = [...gaps, ...(plan?.gaps ?? [])].filter((g) => g.service && g.service !== '*').map((g) => {
    const absent = ['service definition unavailable', 'missing client definition', 'required provider missing from live catalog'].includes(g.reason);
    return { service: g.service, stage: g.stage ?? null, reason: g.reason,
      kind: absent ? 'missing_service' : 'missing_capability', automatic_fallback: false,
      next: absent ? 'Check catalog scope, then review the project HTTP contract if a custom stand-in is acceptable.'
        : 'Check the required operation, route, events and evidence. Do not weaken the requirement or edit a pinned provider.' };
  });
  return { ...(recovery.length ? { recovery } : {}), ...(live.length ? { live_browser: { access: 'unverified', hosted: screen ? 'requires_session' : 'unsupported' } } : {}),
    status: gaps.length ? 'blocked' : 'checked', stages: stages.length, records, gaps,
    local: { status: gaps.length || localGaps.length ? 'blocked' : 'checked', gaps: localGaps }, ...(plan ? {
    cloud: { status: plan.status, gaps: plan.gaps, providers: Object.fromEntries(Object.entries(plan.services ?? {}).map(([k,v]) => [k,v.kind])) },
  } : {}) };
}
