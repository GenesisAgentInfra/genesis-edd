import { pythonCommand, pythonEnvironment, spawnPython } from './python.js';
import { MODEL_PROVIDER_ENV } from './model-access.js';
import { eventProblem } from './external-events.js';
import { seedProblems } from './seed-preflight.js';
import { eventProblem as scheduledEventProblem } from './standin.js';
import { composeText } from './compose.js';
import { modelStub } from './model-stub.js';
import { validModelAlias } from './runtime-contract.js';
import { existsSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from './dependencies.js';
import { usesHostedProvider, serviceExecution, standinImage } from './mock-catalog.js';
import { ROOT, localPath } from './project.js';
import { cloudBlocked, cloudJobOptions, cloudProof } from './hosted-job.js';

const assets = path.join(ROOT, 'skills/write-eval/assets');
const usesTwin = (name) => serviceExecution(name).cloud.provider === 'twins';

// A new empty collection outside a hosted protocol has no records to
// seed. Create-only outputs materialize on their first write. Declared
// empty lists still matter because they clear defaults.
export function unusedHostedCollection(service, config, collection) {
  return usesTwin(service) && !Object.hasOwn(config?.collections ?? {}, collection)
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
export function hostedCompatibility(kit, names, environment, { evalCompose } = {}) {
  // Only the formal Eval path can route record-bound replies to a Twin. This
  // is a diagnostic, not authorization: staging still checks the full copy.
  const replies = Boolean(evalCompose?.services?.slack && evalCompose.configs?.record?.file ===
    '${GENESIS_EDD_HARNESS}/environment/record.py');
  return checkHosted(kit, names, environment, replies);
}

// Record boundaries belong to the shared caller input, not to the seed. Use
// the same schedule checks as eval sync, without exposing case or seed data.
function recordReplyProblem(environment, seed) {
  const task = path.dirname(environment);
  try {
    const { journey_case: journey } = JSON.parse(readFileSync(localPath(task, 'tests/checks.json'), 'utf8'));
    if (readFileSync(localPath(task, 'instruction.md'), 'utf8') !== journey.instruction.trim() + '\n') {
      return 'requires the generated shared instruction.md.';
    }
    return scheduledEventProblem('slack', seed.events, seed.collections, journey);
  } catch {
    return 'requires a readable shared journey and instruction.md.';
  }
}

function checkHosted(kit, names, environment, slackRecordReplies) {
  const gaps = [];
  const world = Object.create(null), actions = [];
  for (const service of new Set(names)) {
    if (!usesHostedProvider(service)) continue;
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
    if (usesTwin(service)) {
      let seed;
      try {
        if (environment && existsSync(path.join(environment, relative))) seed = JSON.parse(readFileSync(localPath(environment, relative), 'utf8'));
      } catch {
        issue('has an unreadable seed.');
        continue;
      }
      if (seed && Object.keys(seed).some((key) => !['collections','events'].includes(key))) issue('needs a seed with collections only or declared external events.');
      if (slackRecordReplies && service === 'slack' && Array.isArray(seed?.events) &&
          seed.events.some((rule) => rule?.type === 'thread_reply')) {
        const problem = recordReplyProblem(environment, seed);
        if (problem) issue('has invalid Slack record replies. ' + problem);
      } else if (seed?.events !== undefined && (eventProblem(seed.events, [...names].filter((n) => usesTwin(n)), { provider: true }) ||
          seed.events.some((rule) => rule.when.service !== service))) issue('has invalid or unsupported external events.');
      const collections = { ...config.collections, ...seed?.collections };
      if (environment) {
        world[service] = collections;
        if (Array.isArray(seed?.events)) for (const event of seed.events) {
          const action = event?.action;
          // A reference to a concrete trigger field is already known locally.
          const ref = action?.body?.channel?.$ref;
          const channel = ref === 'body.channel' ? event.when?.body?.channel
            : ref === 'response.channel' ? event.when?.response?.channel : null;
          actions.push(typeof channel === 'string' ? { ...action, body: { ...action.body, channel } } : action);
        }
      }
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
  return [...gaps, ...seedProblems(world, actions)];
}

export const hostedService = (name) => usesHostedProvider(name);

// Read-only advice, never a reservation. The runner still admits each POST.
export function runnerQuota(required) {
  if (!required) return { required, status: 'ready' };
  const result = spawnPython(['-I', path.join(ROOT, 'src/hosted_client.py'), '--cloud-quota', String(required)],
    { encoding: 'utf8', timeout: 12_000, maxBuffer: 4096 });
  try {
    if (result.status === 0) {
      const { limited, limit, remaining, retry_at: retry } = JSON.parse(result.stdout);
      if (limited === false) return { required, status: 'ready', limited };
      if (limited === true && Number.isSafeInteger(limit) && Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= limit) {
        return { required, limited, limit, remaining, retry_at: retry ? new Date(retry * 1000).toISOString() : null,
          status: required > limit ? 'split' : required > remaining ? 'wait' : 'ready' };
      }
    }
  } catch { /* never echo a runner response or credentials */ }
  return { required, status: 'unavailable' };
}

// Read only the local ticket state, including Windows DPAPI. The public
// preview must never contain the account, origin, ticket or subprocess output.
function runnerStatus() {
  const unavailable = { status: 'unavailable' };
  try {
    const result = spawnPython(['-I', '-B', path.join(ROOT, 'src/hosted_client.py'), '--cloud-status'],
      { encoding: 'utf8', timeout: 10_000, maxBuffer: 4096 });
    if (result.status !== 0) return unavailable;
    const { status, url, expires_at } = JSON.parse(result.stdout);
    if (status === 'not_authenticated') return { status };
    if (!['authenticated', 'expired'].includes(status)) return unavailable;
    const origin = new URL(url);
    if (origin.protocol !== 'https:' || url !== origin.origin) return unavailable;
    if (expires_at == null) return { status }; // Operator tickets can omit expiry.
    if (!Number.isSafeInteger(expires_at) || expires_at < 0) return unavailable;
    const left = expires_at - Math.floor(Date.now() / 1000);
    if (status === 'expired' || left <= 0) return { status: 'expired', expires_at, remaining_seconds: 0 };
    return { status, expires_at, remaining_seconds: left };
  } catch { return unavailable; }
}

export function cloudAccess() {
  const access = runnerStatus();
  const { status } = access;
  if (status === 'authenticated') return access;
  const reason = status === 'expired' ? 'Your Genesis Cloud session has expired.'
    : status === 'not_authenticated' ? 'Genesis Cloud requires sign-in.'
      : 'Could not check your local Genesis Cloud session.';
  const login = status === 'unavailable' ? 'Check Python 3.10+ and run `edd cloud status` locally.'
    : process.env.GENESIS_EDD_RUNNER_URL || process.env.GENESIS_EDD_RUNNER_TOKEN
      ? 'Refresh the runner credentials or unset GENESIS_EDD_RUNNER_URL and GENESIS_EDD_RUNNER_TOKEN before `edd cloud login`.'
      : 'Sign in with `edd cloud login`.';
  return { ...access, message: `${reason} ${login} This command uploaded nothing and submitted no new job. If inputs are unchanged, reuse the preview digest with fresh upload approval.` };
}

export function runnerTools(access = cloudAccess()) {
  const gaps = [];
  if (access.status !== 'authenticated') {
    gaps.push({ code: 'runner_access_missing', kind: 'technical', owner: 'user', layer: 'machine',
      cloud_status: access.status, submitted: false, message: access.message });
  }
  return { harbor: 'harbor 0.27.0', docker: null, cpus: 1, gaps, cloud_access: access };
}

// Generated infrastructure is neither a Twin binding nor a custom service
// ledger. Recover only these reserved identifiers, then match the entire
// portable Compose document to the generator before retaining anything.
const dependencies = new Map([['edd-model', 'stub'], ['edd-postgres', 'postgres'], ['edd-redis', 'redis']]);
export const runtimeSidecar = (name) => dependencies.has(name);

// Retaining containers is opt-in. Compare the portable Compose structure with
// the generator rather than trusting a command prefix or a service label.
function mixedProviders(dir, doc, names, cloudServices, loopback, sidecars) {
  const official = names.filter(usesHostedProvider);
  if (!Array.isArray(cloudServices) || (!official.length && (names.length || !sidecars.length)) || cloudServices.length !== official.length ||
      !official.every((name) => cloudServices.includes(name))) {
    throw new Error('cloudServices must explicitly select all and only the official Cloud services, once each.');
  }
  if (loopback && !official.includes(loopback)) throw new Error('A mixed loopback provider must be a Cloud service.');
  if (names.some((name) => !/^[a-z][a-z0-9_-]*$/.test(name))) throw new Error('Invalid stand-in service name.');
  const main = doc.services.main;
  const standins = names.map((name) => ({ name, config: { sdk_loopback: name === loopback } }));
  const alias = doc.services['edd-model']?.networks?.default?.aliases?.[0];
  if (alias !== undefined && (!validModelAlias(alias, names) || !Object.values(main.environment ?? {}).some((url) =>
    url === `http://${alias}:8080` || url === `http://${alias}:8080/v1`))) throw new Error('Invalid internal model alias.');
  const runtime = { interface: doc.configs?.http ? { kind: 'http', port: main.environment?.PORT } : { kind: 'cli' },
    dependencies: sidecars.map((name) => ({ kind: name === 'edd-model' ? 'model' : 'infrastructure',
      provider: dependencies.get(name), env: 'BOUND_BY_PROJECT', ...(name === 'edd-model' ? { alias } : {}) })) };
  const expected = parse(composeText(standins, standinImage, Boolean(doc.configs?.record), false, runtime,
    { intervals: Boolean(doc.volumes?.intervals) })
    .replaceAll('${GENESIS_EDD_REPO}', './.edd-source').replaceAll('${GENESIS_EDD_HARNESS}', './.edd-kit'));
  // Project bindings and runtime variables are already frozen by the caller.
  expected.services.main.environment = main.environment;
  if (!isDeepStrictEqual(doc, expected) || !main.environment || Array.isArray(main.environment) ||
      typeof main.environment !== 'object' || Object.values(main.environment).some((value) => typeof value !== 'string')) {
    throw new Error('Mixed staging requires a generated portable Compose copy with standard standin.py services and a sealed network.');
  }
  const inputs = Object.values(doc.configs).map(({ file }) => file);
  inputs.push(path.join(main.build.context, main.build.dockerfile));
  if (!inputs.every((input) => lstatSync(localPath(dir, input), { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Mixed staging requires a portable copy with its generated build and stand-in files.');
  }
  if (sidecars.includes('edd-model')) {
    const stub = readFileSync(localPath(dir, doc.configs.model.file), 'utf8');
    if (stub !== modelStub(false) && stub !== modelStub(true)) throw new Error('Expected the generated synthetic model stub.');
  }
  return official;
}

// Only transform the portable copy. Keep the kit and original checks intact.
export function stageInstaBox(task, options = {}) {
  const { screen = false, modelProvider, cloudServices, serviceHosts, slackRecordReplies = false } = options;
  const mixed = Object.hasOwn(options, 'cloudServices');
  const file = mixed ? localPath(path.resolve(task), 'environment/docker-compose.yaml') : path.join(task, 'environment/docker-compose.yaml');
  const dir = path.dirname(file);
  if (!existsSync(file)) throw new Error('The hosted runner needs a generated Compose task.');
  const doc = parse(readFileSync(file, 'utf8'), { merge: true });
  const main = doc.services?.main;
  if (!main || !main.build) throw new Error('Expected the generated main build.');
  const sidecars = Object.keys(doc.services).filter(runtimeSidecar);
  const names = Object.keys(doc.services).filter((key) => key !== 'main' && !runtimeSidecar(key));
  if (sidecars.length && !mixed) throw new Error('Generated dependencies require explicit Cloud placement.');
  if (names.length > 100) throw new Error('Too many services for one trial.');
  const hosts = {};
  const loopback = /^service:([a-z][a-z0-9_-]*)$/.exec(main.network_mode)?.[1];
  if (names.length && main.network_mode !== undefined && !names.includes(loopback)) {
    throw new Error('A loopback provider must reference a generated service.');
  }
  const providers = mixed ? mixedProviders(dir, doc, names, cloudServices, loopback, sidecars) : names;
  if (serviceHosts !== undefined) {
    if (!mixed || !serviceHosts || typeof serviceHosts !== 'object' || Array.isArray(serviceHosts) ||
        Object.keys(serviceHosts).length !== providers.length || providers.some((name) =>
          typeof serviceHosts[name] !== 'string' || !/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(serviceHosts[name]) ||
          serviceHosts[name].split('.').some((part) => Number(part) > 255 || String(Number(part)) !== part)) ||
        new Set(Object.values(serviceHosts)).size !== providers.length) {
      throw new Error('Cloud service hosts must map each official service to one unique loopback address.');
    }
  }
  if (typeof slackRecordReplies !== 'boolean' || (slackRecordReplies && (!mixed || !providers.includes('slack') || !doc.configs.record))) {
    throw new Error('slackRecordReplies must be a boolean. Enabling it requires explicit cloudServices including Slack and a generated recorder.');
  }
  for (const name of names) {
    const service = doc.services[name];
    if (!/^[a-z][a-z0-9_-]*$/.test(name) || service.command?.[1] !== '/opt/standin.py' ||
        doc.configs?.[name+'-config']?.file !== './.edd-kit/standins/'+name+'.json' ||
        doc.configs?.[name+'-seed']?.file !== './standins/'+name+'.json') {
      throw new Error('Unsupported custom service '+name+'. Use the standard stand-in kit.');
    }
    if (!providers.includes(name)) {
      service.volumes = [`./.edd-custom/${name}:/evidence/services`];
      continue;
    }
    if (usesHostedProvider(name)) {
      let seed;
      try {
        seed = JSON.parse(readFileSync(path.join(dir, 'standins', name+'.json')));
      } catch (error) {
        if (!mixed) throw error;
        throw new Error('Unreadable hosted seed for ' + name + '.');
      }
      if ((mixed && (!seed || typeof seed !== 'object' || Array.isArray(seed))) ||
          Object.keys(seed).some((key) => key !== 'collections' && !(key === 'events' && usesTwin(name)))) {
        throw new Error('Hosted seeds must contain collections only or validated twin events.');
      }
    }
    hosts[name] = serviceHosts?.[name] ?? (name === loopback ? '127.0.0.1' : '127.0.0.' + (Object.keys(hosts).length+2));
    delete doc.services[name];
    if (mixed) delete main.depends_on[name];
    delete doc.configs[name+'-config'];
    delete doc.configs[name+'-seed'];
  }
  if (names.length) {
    const conflicts = checkHosted(path.join(dir, '.edd-kit'), providers, dir, slackRecordReplies);
    if (conflicts.length) throw new Error(conflicts.map(({ reason }) => reason).join(' ') +
      ' Restore the shipped service definitions. For a project-specific protocol, use a separately named stand-in or run locally with Docker.');
    if (providers.length === names.length) {
      delete doc.configs.standin;
      if (!sidecars.length) delete main.depends_on;
    }
    delete main.network_mode;
    delete doc.volumes;
    main.extra_hosts = hosts;
    if (!doc.networks?.default?.internal) throw new Error('Hosted stand-ins require a sealed network.');
  } else if (!sidecars.length && main.network_mode !== 'none') throw new Error('Hosted tasks must disable public networking.');
  if (modelProvider !== undefined) {
    if (typeof modelProvider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, modelProvider) || screen) throw new Error('Unsupported hosted model configuration.');
    const mapping = options.modelMapping;
    if (mapping && (modelProvider !== 'openai' || doc.services['edd-model'])) throw new Error('Cannot combine a model mapping with a model stub or a non-OpenAI provider.');
    const variable = MODEL_PROVIDER_ENV[modelProvider];
    const base = modelProvider === 'openai' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL';
    main.environment ??= {};
    if (Array.isArray(main.environment) || typeof main.environment !== 'object'
        || [base, variable, ...Object.values(mapping?.env ?? {}), ...(modelProvider === 'openai' ? ['OPENAI_API_BASE'] : ['ANTHROPIC_AUTH_TOKEN'])]
          .some((key) => Object.hasOwn(main.environment, key))) {
      throw new Error('Existing provider configuration conflicts with hosted model access. Keep the project route or explicitly resolve it before running.');
    }
    main.environment[variable] = 'genesis-vm-only';
    main.environment[base] = 'http://127.0.0.1:18127' + (modelProvider === 'openai' ? '/v1' : '');
    if (mapping) {
      const { env, name } = mapping;
      main.environment[env.base] = main.environment[base];
      main.environment[env.key] = main.environment[variable];
      if (env.mode) main.environment[env.mode] = 'http';
      if (env.model) main.environment[env.model] = name;
    }
  }
  if (names.length || screen || modelProvider) main.volumes = ['./.edd-receipts:/evidence/services:ro', './.edd-bus:/opt/edd-bus:ro'];
  main.stop_grace_period ??= '0s';
  writeFileSync(file, stringify(doc, { lineWidth: 0 }));
  return hosts;
}

function proofOptions(options, cloud) {
  if (options.proof === undefined) return {};
  if (options.model !== undefined || options.modelAccess || options.modelProvider || options.model_provider ||
      options.desktop !== undefined && options.desktop !== false || options.browserOrigin || options.browser_origin ||
      options.browser || options.screen) throw cloudBlocked('unsupported_cloud_configuration');
  return { proof: cloudProof(options.proof, cloud?.mode), desktop: false };
}

function hostedArgs(item, options, steps) {
  const access = options.modelAccess;
  const cloud = options.cloud === undefined ? undefined : cloudJobOptions(options.cloud, Object.keys(item.hosts));
  return { steps, agent: options.agent, desktop: options.desktop, model: options.model, services: item.hosts,
    ...(cloud ? { cloud } : {}),
    ...proofOptions(options, cloud),
    ...(options.recoverJobs ? { recover_jobs: options.recoverJobs } : {}),
    ...(options.browserOrigin ? { browser_origin: options.browserOrigin } : {}),
    ...(item.journey_case?.input_bindings ? { input_bindings: item.journey_case.input_bindings } : {}),
    ...(access ? { model_provider: access.provider, ...(access.baseUrl ? { model_base_url: access.baseUrl } : {}) } : {}),
    hosted_required: Object.keys(item.hosts).filter((name) => usesHostedProvider(name)) };
}

// Use exactly the worker's deterministic archive, without writing an archive
// to the project or putting checkpoint/credential metadata inside the bundle.
export function hostedInputDigest(item, options, steps) {
  const result = spawnPython(['-I', '-B', path.join(ROOT, 'src/hosted_client.py'), '--input-digest', item.directory,
    options.harness, JSON.stringify(hostedArgs(item, options, steps))], { encoding: 'utf8', timeout: 60000, maxBuffer: 4096 });
  if (result.status !== 0 || !/^[0-9a-f]{64}$/.test(result.stdout.trim())) throw cloudBlocked('checkpoint_pack_failed');
  return result.stdout.trim();
}

// The read-only packer reports the archive's relative paths and sizes. It
// needs neither credentials nor permission to submit the resulting bytes.
export function hostedInputManifest(item, options, steps) {
  const args = hostedArgs(item, { ...options, cloud: undefined }, steps);
  args.cloud = { mode: 'eval', service_bindings: options.cloud.service_bindings };
  const result = spawnPython(['-I', '-B', path.join(ROOT, 'src/hosted_client.py'), '--input-manifest', item.directory,
    options.harness, JSON.stringify(args)], { encoding: 'utf8', timeout: 60000, maxBuffer: 32 << 20, env: pythonEnvironment() });
  try {
    const info = JSON.parse(result.stdout);
    if (result.status === 0 && /^[0-9a-f]{64}$/.test(info.input_sha256) && Number.isSafeInteger(info.upload_bytes) &&
        info.upload_bytes > 0 && Array.isArray(info.files) && info.files.length) return info;
  } catch { /* do not echo paths or subprocess output */ }
  throw cloudBlocked('upload_plan_pack_failed');
}

export function hostedCall(item, target, logs, options, steps) {
  const attempts = options.attempts ?? 1;
  const access = options.modelAccess;
  const args = hostedArgs(item, options, steps);
  if (options.checkpoint) args.checkpoint = options.checkpoint;
  else if (options.approvedInput) args.approved_input_sha256 = options.approvedInput;
  return { id: item.id, target, logs, attempts, timeout: options.timeout, overlay: { services: ['main'], kept: [] },
    ...(args.proof ? { proof: args.proof } : {}),
    log: path.join(logs,'harbor.log'), cwd: target, timeout_ms: options.timeout * attempts * 60_000,
    command: [...pythonCommand(),'-I',path.join(ROOT,'src/hosted_client.py'),item.directory,options.harness,logs,String(attempts),JSON.stringify(args),
      ...(access ? [JSON.stringify({ source: access.source, repo: options.modelRepo, node: process.execPath })] : [])],
    env: {}, unset: options.withheld ?? [] };
}

// Modern three-mode entry. No Docker or Harbor binary is needed on the
// client: packaging only reads the already reviewed portable task and kit.
export function cloudJobCall(item, target, logs, options = {}, steps = 1) {
  if (options.browserOrigin || options.modelAccess && options.cloud?.mode !== 'eval') throw cloudBlocked('unsupported_cloud_configuration');
  const cloud = cloudJobOptions(options.cloud, Object.keys(item.hosts ?? {}));
  return hostedCall({ ...item, hosts: item.hosts ?? {} }, target, logs,
    { timeout: 5, desktop: false, ...options, cloud }, steps);
}

export function cloudPackageCall(task, kit, output, options = {}) {
  const cloud = cloudJobOptions(options.cloud, Object.keys(options.services ?? {}));
  return [...pythonCommand(), '-I', path.join(ROOT, 'src/hosted_client.py'), '--pack', task, kit, output,
    JSON.stringify({ desktop: false, ...options, cloud, ...proofOptions(options, cloud) })];
}

// Query-only recovery. The caller supplies the frozen input identity; this
// entry cannot construct a payload or issue POST, even if no ledger exists.
export function cloudResumeCall(stateDirectory, identity, { upload_authorized = false } = {}) {
  const cloud = cloudJobOptions({ ...identity, upload_authorized });
  if (!/^[a-f0-9]{32}$/.test(identity?.job ?? '')) throw cloudBlocked('receipt_identity_invalid');
  if (!/^[a-f0-9]{64}$/.test(identity?.input_sha256 ?? '')) throw cloudBlocked('input_identity_invalid');
  return [...pythonCommand(), '-I', path.join(ROOT, 'src/hosted_client.py'), '--resume', stateDirectory,
    JSON.stringify({ ...cloud, job: identity.job, input_sha256: identity.input_sha256 })];
}
