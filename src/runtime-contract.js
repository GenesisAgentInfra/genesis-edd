// The portable Prepare boundary: plain JSON in and out. No project files,
// environment, network, clock or execution of the commands being described.
import { createHash } from 'node:crypto';
import { semver } from './dependencies.js';
import { publicServiceBinding, validServiceBinding } from './catalog-metadata.js';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (s) => typeof s === 'string' && s.trim() && !/[\x00-\x1f]/.test(s);
const argv = (args) => Array.isArray(args) && args.length > 0 && args.every(text);
const envName = (s) => typeof s === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
// Generated bindings must not change how the recorder, shell or runner loads code.
const safeBinding = (s) => envName(s) && !/^(?:PATH$|HOME$|USER$|ENV$|BASH_ENV$|SHELLOPTS$|IFS$|DISPLAY$|LD_|DYLD_|PYTHON|GENESIS_|COMPOSE_|DOCKER_|HARBOR_|CONTEXT_DIR$|MAIN_IMAGE_NAME$|NODE_OPTIONS$|NODE_PATH$|__proto__$)/i.test(s);
const revision = (s) => typeof s === 'string' && /^sha256:[a-f0-9]{64}$/.test(s);
const capabilitySha = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const serviceVersion = (s) => typeof s === 'string' && /^[\x21-\x7e]{1,256}$/.test(s);
const managers = ['npm', 'pnpm', 'yarn'];
const locks = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn' };
export const lockFiles = Object.keys(locks);

// One private network label, never a URL, external name or another service.
export function validModelAlias(alias, services = []) {
  return typeof alias === 'string' && /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(alias)
    && !['main', 'localhost', 'localhost6', 'gateway', 'host', 'docker', 'edd'].includes(alias)
    && !alias.startsWith('edd-') && !services.includes(alias);
}

function invalid(field, reason) {
  const message = `Invalid runtime input at ${field}: ${reason}.`;
  const code = 'runtime_invalid';
  throw Object.assign(new Error(message), { code, gaps: [{ code, field, message, layer: 'kit', kind: 'technical', owner: 'agent' }] });
}

function fields(value, name, allowed) {
  if (!object(value)) invalid(name, 'expected an object');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(`${name}.${key}`, 'unknown field');
}

// Partial declarations and complete contracts use the same schema. In
// particular, [] is an explicit choice to skip install or build, not a gap.
export function validateDeclaration(value) {
  fields(value, 'declaration', ['schemaVersion', 'workingDirectory', 'runtime', 'install', 'build', 'start', 'interface', 'requiredEnv', 'services', 'dependencies', 'probeChecks']);
  if ('schemaVersion' in value && value.schemaVersion !== 1) invalid('schemaVersion', 'expected 1');
  if ('workingDirectory' in value) {
    const dir = value.workingDirectory;
    if (!text(dir) || dir.includes('\\') || /^[A-Za-z]:/.test(dir) || (dir !== '.' && dir.split('/').some((s) => !s || s === '.' || s === '..'))) {
      invalid('workingDirectory', 'use . or a normalized project-relative directory');
    }
  }
  if ('runtime' in value) {
    fields(value.runtime, 'runtime', value.runtime?.name === 'dockerfile' ? ['name', 'version', 'file', 'sourceDigest'] : ['name', 'version']);
    const { name, version, file, sourceDigest } = value.runtime;
    if (name === 'dockerfile') {
      if (version !== undefined && version !== '1') invalid('runtime.version', 'use artifact adapter version 1');
      if (file !== undefined && (typeof file !== 'string' || !/^(?:[a-zA-Z0-9_@-]+\/)*Dockerfile(?:\.[a-zA-Z0-9_-]+)?$/.test(file))) invalid('runtime.file', 'expected a project Dockerfile');
      if (sourceDigest !== undefined && !revision(sourceDigest)) invalid('runtime.sourceDigest', 'expected a sha256 digest');
      if (value.install?.length || value.build?.length) invalid('runtime', 'use the Dockerfile for installation and build steps');
    }
    if (name === 'python' && version !== undefined && !/^3\.\d{1,2}(?:\.\d{1,3})?$/.test(version)) invalid('runtime.version', 'choose a concrete Python 3 version');
    for (const key of Object.keys(value.runtime)) if (!text(value.runtime[key])) invalid(`runtime.${key}`, 'expected a nonempty string');
  }
  for (const key of ['install', 'build']) {
    if (key in value && (!Array.isArray(value[key]) || !value[key].every(argv))) invalid(key, 'expected a list of argument arrays');
  }
  if ('start' in value && !argv(value.start)) invalid('start', 'expected a nonempty argument array');
  if ('requiredEnv' in value && (!Array.isArray(value.requiredEnv) || !value.requiredEnv.every(envName))) {
    invalid('requiredEnv', 'use environment variable names only, never assignments or values');
  }
  if ('services' in value) {
    if (!Array.isArray(value.services)) invalid('services', 'expected a list of service declarations');
    for (const [index, service] of value.services.entries()) {
      const field = `services.${index}`;
      fields(service, field, ['id', 'bindings', 'revision', 'version', 'capabilityDigest', 'service_version', 'capability_sha256', 'routes_sha256', 'kind']);
      if (typeof service.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(service.id) || ['main', 'edd-model', 'edd-postgres', 'edd-redis'].includes(service.id)) invalid(`${field}.id`, 'expected a catalog service id');
      if ('revision' in service && !revision(service.revision)) invalid(`${field}.revision`, 'expected a sha256 digest');
      if ('version' in service && !revision(service.version)) invalid(`${field}.version`, 'expected a sha256 digest');
      if ('capabilityDigest' in service && !revision(service.capabilityDigest)) invalid(`${field}.capabilityDigest`, 'expected a sha256 digest');
      if ('service_version' in service && !serviceVersion(service.service_version)) invalid(`${field}.service_version`, 'expected an opaque service capability version');
      if ('capability_sha256' in service && !capabilitySha(service.capability_sha256)) invalid(`${field}.capability_sha256`, 'expected a lowercase sha256 digest');
      if ('routes_sha256' in service && !capabilitySha(service.routes_sha256)) invalid(`${field}.routes_sha256`, 'expected a lowercase sha256 digest');
      if ('kind' in service && !['native', 'twin', 'vm', 'kit'].includes(service.kind)) invalid(`${field}.kind`, 'expected a public catalog kind');
      if ('bindings' in service) {
        fields(service.bindings, `${field}.bindings`, ['baseUrl', 'token']);
        if (!Object.values(service.bindings).every(safeBinding)) invalid(`${field}.bindings`, 'use application variable names only, not URLs or credentials');
      }
    }
  }
  if ('dependencies' in value) {
    if (!Array.isArray(value.dependencies)) invalid('dependencies', 'expected a list');
    for (const [index, dep] of value.dependencies.entries()) {
      const field = `dependencies.${index}`;
      const provided = ['infrastructure', 'model'].includes(dep?.kind);
      const stub = dep?.kind === 'model' && dep.provider === 'stub';
      fields(dep, field, stub ? ['kind', 'provider', 'env', 'alias', 'basePath', 'tokenEnv', 'recordRequests']
        : provided ? ['kind', 'provider', 'env'] : ['kind', 'env']);
      if (stub) {
        if ('alias' in dep && !validModelAlias(dep.alias, (value.services ?? []).map(({ id }) => id))) {
          invalid(`${field}.alias`, 'use a distinct internal service label');
        }
        if ('basePath' in dep && !['', '/v1'].includes(dep.basePath)) invalid(`${field}.basePath`, 'use an empty path or /v1');
        if ('tokenEnv' in dep && !safeBinding(dep.tokenEnv)) invalid(`${field}.tokenEnv`, 'use a variable name, never a token');
        if ('recordRequests' in dep && typeof dep.recordRequests !== 'boolean') invalid(`${field}.recordRequests`, 'expected a boolean');
      }
      if (!provided && !['env', 'secret'].includes(dep.kind)) invalid(`${field}.kind`, 'choose env, secret, infrastructure or model; use services for mocks');
      if (!safeBinding(dep.env)) invalid(`${field}.env`, 'expected an application variable name, never a value');
      if (provided && (typeof dep.provider !== 'string' || !/^[a-z][a-z0-9-]*$/.test(dep.provider))) invalid(`${field}.provider`, 'expected a provider id');
    }
  }
  if ('probeChecks' in value) validateProbeChecks(value.probeChecks);
  if ('interface' in value) {
    const api = value.interface;
    const http = ['port', 'path', 'method', 'readyPath', 'readyTimeoutSeconds', 'requestTimeoutSeconds'];
    fields(api, 'interface', ['kind', 'input', 'output', 'lifecycle', ...http]);
    if ('kind' in api && !['cli', 'http'].includes(api.kind)) invalid('interface.kind', 'choose cli or http');
    for (const key of Object.keys(api)) {
      if (key === 'port') {
        if (!Number.isInteger(api.port) || api.port < 1 || api.port > 65535) invalid('interface.port', 'expected a port number');
      } else if (key.endsWith('TimeoutSeconds')) {
        if (!Number.isInteger(api[key]) || api[key] < 1 || api[key] > 300) invalid(`interface.${key}`, 'expected 1-300 seconds');
      } else if (!text(api[key])) invalid(`interface.${key}`, 'expected a nonempty string');
      if (['path', 'readyPath'].includes(key) && (!/^\/(?!\/)[\x21-\x7e]*$/.test(api[key]) || /[#\\]/.test(api[key]))) invalid(`interface.${key}`, 'expected a local absolute request path');
      if (key === 'method' && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(api.method)) invalid('interface.method', 'unsupported JSON request method');
      if (api.kind === 'cli' && http.includes(key)) invalid(`interface.${key}`, 'only valid for HTTP');
    }
    if ('lifecycle' in api && !['per-case', 'persistent'].includes(api.lifecycle)) invalid('interface.lifecycle', 'choose per-case or persistent');
  }
}

// Technical response shape only: no arbitrary predicates, expected answers or code.
function validateProbeChecks(checks) {
  fields(checks, 'probeChecks', ['fields', 'absent', 'ready', 'observed']);
  const path = (s) => typeof s === 'string' && s.length <= 160 && /^(?:\$|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*)$/.test(s);
  if ('fields' in checks) {
    if (!object(checks.fields) || Object.keys(checks.fields).length > 32) invalid('probeChecks.fields', 'expected up to 32 JSON field types');
    for (const [key, type] of Object.entries(checks.fields)) {
      if (!path(key) || !['string', 'number', 'boolean', 'object', 'array', 'null'].includes(type)) invalid('probeChecks.fields', 'expected a JSON path and type');
    }
  }
  for (const key of ['absent', 'ready', 'observed']) {
    if (!(key in checks)) continue;
    const list = checks[key];
    if (!Array.isArray(list) || list.length > 32 || new Set(list).size !== list.length || !list.every((v) => key === 'observed'
      ? typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v) : path(v) && v !== '$')) invalid(`probeChecks.${key}`, 'expected unique field paths or mock ids');
  }
  if (!Object.keys(checks.fields ?? {}).length && !checks.ready?.length && !checks.observed?.length && !checks.absent?.length) invalid('probeChecks', 'provide a technical check');
}

function detectPython(metadata, declaration, conflicts) {
  fields(metadata, 'metadata', ['language', 'files', 'version']);
  const { files, version } = metadata;
  if (!Array.isArray(files) || !files.every((key) => pythonFiles.includes(key))) invalid('metadata.files', 'unknown Python file');
  if (version !== undefined && (typeof version !== 'string' || !/^3\.\d{1,2}(?:\.\d{1,3})?$/.test(version))) invalid('metadata.version', 'expected a Python 3 version');
  const selected = declaration.runtime?.version;
  if (declaration.runtime?.name && declaration.runtime.name !== 'python') conflicts.push({ field: 'runtime.name', message: 'Check the Python working directory.' });
  if (version && selected && !(version + '.').startsWith(selected + '.') && !(selected + '.').startsWith(version + '.')) {
    conflicts.push({ field: 'runtime.version', message: 'The selected Python version conflicts with .python-version.' });
  }
  const result = { runtime: { name: 'python', ...(version ? { version } : {}) }, build: [] };
  const has = (file) => files.includes(file);
  // A lock identifies a tool, not a CLI or an ASGI application. Let the
  // agent supply ambiguous packaging choices and the actual public entry.
  if (has('uv.lock') && has('pyproject.toml') && !has('poetry.lock') && !has('Pipfile.lock')) result.install = [['uv', 'sync', '--frozen']];
  else if (has('requirements.txt') && !has('uv.lock') && !has('poetry.lock') && !has('Pipfile.lock')) {
    result.install = [['python', '-m', 'pip', 'install', '-r', 'requirements.txt']];
  }
  return result;
}
export const pythonFiles = ['pyproject.toml', 'requirements.txt', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'setup.py', '.python-version'];

function managerCommands(declaration) {
  return [['install', declaration.install ?? []], ['build', declaration.build ?? []], ['start', declaration.start ? [declaration.start] : []]]
    .flatMap(([field, commands]) => commands.filter(([program]) => managers.includes(program)).map((command) => ({ field, command })));
}

function detectNode(metadata, declaration, conflicts) {
  fields(metadata, 'metadata', ['lockfiles', 'packageManager', 'nodeVersion', 'start', 'build']);
  const { lockfiles = [], packageManager, nodeVersion, start, build } = metadata;
  if (!Array.isArray(lockfiles) || !lockfiles.every((key) => lockFiles.includes(key))) invalid('metadata.lockfiles', 'unknown lockfile');
  for (const key of ['start', 'build']) if (typeof metadata[key] !== 'boolean') invalid(`metadata.${key}`, 'expected a script presence flag');
  for (const key of ['packageManager', 'nodeVersion']) if (key in metadata && !text(metadata[key])) invalid(`metadata.${key}`, 'expected a string');
  const identified = [...new Set(lockfiles.map((key) => locks[key]))];
  const commands = managerCommands(declaration);
  const manager = packageManager?.split('@')[0] ?? identified[0] ?? commands.find(({ field }) => field === 'install')?.command[0];
  const conflict = (field, message) => conflicts.push({ field, message });
  if (identified.some((m) => m !== manager)) conflict('install', 'The lockfiles and package manager disagree. Select one manager in the project.');
  if (declaration.runtime?.name && declaration.runtime.name !== 'node') conflict('runtime.name', 'A Node.js manifest is present in the selected directory.');
  const version = declaration.runtime?.version;
  if (nodeVersion && !semver.validRange(nodeVersion)) invalid('metadata.nodeVersion', 'expected a Node version or range');
  if (version && nodeVersion && semver.validRange(version) && !semver.intersects(version, nodeVersion)) {
    conflict('runtime.version', 'The declared Node version does not overlap engines.node.');
  }
  const detected = { runtime: { name: 'node', ...(nodeVersion ? { version: nodeVersion } : {}) } };
  if (!build) detected.build = [];
  for (const { field, command } of commands) {
    const [program, action] = command;
    if (manager && program !== manager) conflict(field, `The project uses ${manager}, not ${program}.`);
    if (program === 'npm' && action === 'ci' && !identified.includes('npm')) conflict(field, 'npm ci needs an npm lockfile.');
    if (action === 'install' && command.some((arg) => ['--frozen-lockfile', '--immutable'].includes(arg)) && !identified.includes(program)) {
      conflict(field, 'A frozen install needs a matching lockfile.');
    }
    const script = action === 'run' ? command.slice(2).find((arg) => !arg.startsWith('-')) : action;
    if (['start', 'build'].includes(script) && !metadata[script]) conflict(field, `No ${script} script in package.json.`);
  }
  if (!managers.includes(manager)) return detected;
  const modernYarn = manager === 'yarn' && /^yarn@\d+/.test(packageManager) && !/^yarn@1(?:\.|$)/.test(packageManager);
  const install = manager === 'npm' ? ['npm', identified.length ? 'ci' : 'install']
    : [manager, 'install', ...(identified.length ? [modernYarn ? '--immutable' : '--frozen-lockfile'] : [])];
  detected.install = [install];
  if (build) detected.build = [[manager, 'run', 'build']];
  if (start) detected.start = manager === 'npm' ? ['npm', 'run', '--silent', 'start'] : [manager, 'run', 'start'];
  return detected;
}

// Sort object keys and environment names, but never reorder commands or argv.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

// The catalog is data supplied by the platform, never by application code.
// Freeze just the selected revisions and bindings, not every provider or seed.
function resolveServices(services, catalog, missing, conflicts) {
  const ids = new Set();
  const variables = new Map();
  let loopback;
  return services.map((service, index) => {
    const { id } = service;
    const field = `services.${index}`;
    if (ids.has(id)) conflicts.push({ field, message: `Declare ${id} only once.` });
    ids.add(id);
    const entry = [1, 2, 3].includes(catalog?.schemaVersion) && Object.hasOwn(catalog.services ?? {}, id) && catalog.services[id];
    const cloud = catalog?.schemaVersion === 3;
    const pinned = catalog?.schemaVersion === 2 || entry?.version !== undefined || entry?.capabilityDigest !== undefined;
    if (!entry || entry.id !== id || (cloud ? catalog.source?.provider === 'custom' || !validServiceBinding(publicServiceBinding(entry)) :
        !revision(entry.revision) || (pinned && (!revision(entry.version) || !revision(entry.capabilityDigest))))) {
      missing.push({ field: `${field}.id`, message: `No complete catalog entry for ${id}. Check the service id and the available capabilities.` });
      return service;
    }
    if (service.revision && service.revision !== entry.revision) conflicts.push({ field: `${field}.revision`, message: `The ${id} provider revision is unavailable.` });
    if (service.version && service.version !== entry.version) conflicts.push({ field: `${field}.version`, message: `The ${id} service version is unavailable.` });
    if (service.capabilityDigest && service.capabilityDigest !== entry.capabilityDigest) conflicts.push({ field: `${field}.capabilityDigest`, message: `The ${id} capability contract changed.` });
    if (service.service_version && service.service_version !== entry.service_version) conflicts.push({ field: `${field}.service_version`, message: `The ${id} service capability version changed.` });
    if (service.capability_sha256 && service.capability_sha256 !== entry.capability_sha256) conflicts.push({ field: `${field}.capability_sha256`, message: `The ${id} capability digest changed.` });
    for (const key of ['kind', 'routes_sha256']) {
      if (service[key] && service[key] !== entry[key]) conflicts.push({ field: `${field}.${key}`, message: `The ${id} ${key} binding changed.` });
    }
    if (entry.loopback && loopback) conflicts.push({ field, message: `${loopback} and ${id} cannot share the loopback port.` });
    if (entry.loopback) loopback = id;
    const bindings = {};
    for (const key of ['baseUrl', 'token']) {
      const variable = service.bindings?.[key] ?? entry.bindings?.[key];
      const at = `${field}.bindings.${key}`;
      if (!safeBinding(variable)) {
        if (cloud && variable === undefined) { missing.push({ field: at, message: `Declare the application variable for ${id}.${key}.` }); continue; }
        invalid(at, 'expected an application variable name');
      }
      if (variables.has(variable)) conflicts.push({ field: at, message: `${variable} already binds ${variables.get(variable)}.` });
      variables.set(variable, `${id}.${key}`);
      bindings[key] = variable;
    }
    return { id, bindings, ...(entry.revision ? { revision: entry.revision } : {}), ...(entry.version ? { version: entry.version } : {}), ...(entry.capabilityDigest ? { capabilityDigest: entry.capabilityDigest } : {}),
      ...(entry.kind ? { kind: entry.kind } : {}), ...(entry.service_version ? { service_version: entry.service_version } : {}),
      ...(entry.capability_sha256 ? { capability_sha256: entry.capability_sha256 } : {}), ...(entry.routes_sha256 ? { routes_sha256: entry.routes_sha256 } : {}) };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function recordedModel(runtime) {
  return !!runtime.dependencies?.some((dep) => dep.kind === 'model' && dep.provider === 'stub' && dep.recordRequests === true);
}

// Mock bindings are supplied by the catalog. Other providers are selected by
// id, never by image, connection string, or a caller-provided Compose fragment.
export function runtimeBindings(runtime) {
  return [
    ...(runtime.services ?? []).flatMap(({ id, bindings }) => Object.values(bindings ?? {}).map((env) => ({ kind: 'mock', provider: id, env }))),
    ...(runtime.interface.kind === 'http' ? [{ kind: 'port', env: 'PORT' }] : []),
    ...(runtime.dependencies ?? []).flatMap((dep) => dep.kind === 'model' && dep.tokenEnv
      ? [dep, { kind: 'synthetic', env: dep.tokenEnv, alias: dep.alias }] : [dep]),
  ];
}

export function unboundEnv(runtime) {
  const bound = new Set(runtimeBindings(runtime).map(({ env }) => env));
  return runtime.requiredEnv.filter((key) => !bound.has(key));
}

export function runtimeDigest(runtime) {
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical(runtime))).digest('hex')}`;
}

export function prepareRuntime({ metadata = null, declaration = {}, candidate = false, catalog } = {}) {
  validateDeclaration(declaration);
  const conflicts = [];
  const missing = [];
  const detected = metadata === null ? {} : metadata.language === 'python'
    ? detectPython(metadata, declaration, conflicts) : detectNode(metadata, declaration, conflicts);
  const runtime = canonical({ schemaVersion: 1, workingDirectory: '.', ...detected, ...declaration,
    ...(declaration.services ? { services: resolveServices(declaration.services, catalog, missing, conflicts) } : {}),
    ...(declaration.dependencies ? { dependencies: [...declaration.dependencies].sort((a, b) => a.env < b.env ? -1 : a.env > b.env ? 1 : 0) } : {}),
    runtime: { ...detected.runtime, ...declaration.runtime }, interface: declaration.interface ?? {},
    requiredEnv: [...new Set(declaration.requiredEnv ?? [])].sort() });
  const names = new Set();
  const providers = new Set();
  for (const { kind, env, provider } of runtimeBindings(runtime)) {
    if (names.has(env) && kind !== 'mock') conflicts.push({ field: 'dependencies', message: `${env} has more than one binding.` });
    names.add(env);
    if (kind !== 'infrastructure' && kind !== 'model') continue;
    if (!(kind === 'model' ? ['stub'] : ['postgres', 'redis']).includes(provider)) {
      missing.push({ field: 'dependencies', message: `No local ${kind} provider for ${provider}.` });
    }
    if (providers.has(provider)) conflicts.push({ field: 'dependencies', message: `Declare ${provider} only once.` });
    providers.add(provider);
  }
  for (const id of runtime.probeChecks?.observed ?? []) {
    if (id === 'edd-model') {
      if (!recordedModel(runtime)) conflicts.push({ field: 'probeChecks.observed', message: 'Enable recordRequests on a model stub before requiring its traffic.' });
      continue;
    }
    if (!runtime.services?.some((service) => service.id === id)) conflicts.push({ field: 'probeChecks.observed', message: `Declare the ${id} mock before requiring traffic.` });
  }
  if (runtime.interface.port === 8080 && runtime.services?.some(({ id }) => catalog?.services?.[id]?.loopback)) {
    conflicts.push({ field: 'interface.port', message: 'A loopback mock already uses port 8080.' });
  }
  if (runtime.runtime.name === 'python') validateDeclaration({ runtime: runtime.runtime });
  if (runtime.runtime.name === 'node' && runtime.runtime.version && !semver.validRange(runtime.runtime.version)) {
    invalid('runtime.version', 'expected a Node version or range');
  }
  // A declaration can precede implementation. A submitted candidate cannot
  // rely on package-manager commands without supplying the manifest.
  if (candidate && metadata === null && managerCommands(runtime).length) {
    conflicts.push({ field: 'workingDirectory', message: 'The candidate is missing package.json in the declared directory.' });
  }
  const require = (field, message) => {
    if (field.split('.').reduce((o, key) => o?.[key], runtime) === undefined) missing.push({ field, message });
  };
  require('runtime.name', 'Declare the runtime, e.g. node.');
  require('runtime.version', 'Declare the runtime version or version constraint.');
  if (runtime.runtime.name === 'dockerfile') {
    require('runtime.file', 'Provide a project Dockerfile.');
    require('runtime.sourceDigest', 'Provide the digest of the selected Dockerfile.');
  }
  require('install', 'Specify installation commands, or [] for none. A known package manager or lockfile can supply these.');
  require('build', 'Specify build commands, or [] for none.');
  require('start', 'Specify the program and its arguments.');
  require('interface.kind', 'How does the caller reach the application: cli or http?');
  if (runtime.interface.kind) {
    for (const field of ['input', 'output', 'lifecycle', ...(runtime.interface.kind === 'http' ? ['port', 'method', 'path', 'readyPath'] : [])]) {
      require(`interface.${field}`, `Declare the ${runtime.interface.kind} ${field}.`);
    }
  }
  if (missing.length || conflicts.length) return { status: 'needs_input', runtime, missing, conflicts };
  const digest = runtimeDigest(runtime);
  const inferred = !declaration.runtime?.name || !declaration.runtime.version || !declaration.install || !declaration.build || !declaration.start;
  return { status: inferred ? 'detected' : 'declared', runtime, digest };
}
