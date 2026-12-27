import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { localPath, projectRoot } from './project.js';
import { cloudBlocked, cloudServiceBindings } from './hosted-job.js';
import { catalogBindingDigest } from './catalog-resolver.js';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const serviceName = /^[a-z0-9][a-z0-9_-]*$/;
const envName = /^[A-Z_][A-Z0-9_]{0,127}$/;
const SIDECAR = 'genesis-twin.json';
const FORMAT = 'genesis.twin-only/1';
const MANAGED = 'genesis-edd/twin-only';
const CLOUD_ONLY = new Set(['gitlab']);

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
};
const digest = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');

function blocked(code, message, facts = {}) {
  return { status: 'blocked', code, gaps: [{ code, kind: 'technical', owner: 'agent', layer: 'twin', message, ...facts }] };
}

function regular(file, max = 1 << 20) {
  try {
    const stat = lstatSync(file);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size <= max;
  } catch { return false; }
}

function safeTask(repo, given) {
  if (typeof given !== 'string' || !given.trim()) throw new Error('Twin-only requires --task with an existing Harbor task directory.');
  const root = projectRoot(repo);
  const resolved = path.resolve(root, given);
  const task = resolved === root ? root : localPath(root, given);
  const relative = path.relative(root, task);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Twin-only task must stay inside --repo.');
  const stat = lstatSync(task, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('Twin-only requires an existing regular Harbor task directory.');
  const taskFile = path.join(task, 'task.toml');
  if (!regular(taskFile)) throw new Error('Twin-only requires the existing Harbor task to contain a regular task.toml.');
  return { root, task, taskFile, relative: relative.split(path.sep).join('/') || '.' };
}

function readExisting(file) {
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  if (!regular(file)) throw new Error('Existing genesis-twin.json must be a regular file no larger than 1 MiB.');
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error('Existing genesis-twin.json is not readable JSON; it was left unchanged.'); }
  if (!object(value)) throw new Error('Existing genesis-twin.json must be an object; it was left unchanged.');
  return value;
}

function normalizeEnvironment(value) {
  if (value === undefined) return {};
  if (!object(value)) throw new Error('Each Twin service environment must be an object.');
  const result = {};
  for (const [key, row] of Object.entries(value)) {
    if (!envName.test(key) || typeof row !== 'string' || row.length > 4096 || row.includes('\0')) {
      throw new Error('Twin service environment contains an invalid variable name or value.');
    }
    result[key] = row;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeSeed(value) {
  if (value === undefined) return null;
  let text;
  try { text = JSON.stringify(value); } catch { throw new Error('Twin service seed must be JSON serializable.'); }
  if (text === undefined || Buffer.byteLength(text) > 256 * 1024) throw new Error('Twin service seed must be JSON and at most 256 KiB.');
  return structuredClone(value);
}

export function normalizeTwinRequest(value) {
  if (!object(value) || !Array.isArray(value.services) || !value.services.length) {
    throw new Error('Twin-only request requires a non-empty services array.');
  }
  const seen = new Set();
  const services = value.services.map((row) => {
    if (!object(row) || typeof row.id !== 'string' || !serviceName.test(row.id) || seen.has(row.id)) {
      throw new Error('Twin-only service ids must be unique lowercase service names.');
    }
    seen.add(row.id);
    const allowed = new Set(['id', 'environment', 'seed']);
    if (Object.keys(row).some((key) => !allowed.has(key))) throw new Error(`Twin-only service ${row.id} contains unsupported fields.`);
    return { id: row.id, environment: normalizeEnvironment(row.environment), seed: normalizeSeed(row.seed) };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { services };
}

function authority(catalog) {
  if (!object(catalog)) return { official: false, reason: 'catalog_unavailable' };
  if (catalog.source?.provider === 'custom') return { official: false, custom: true, reason: 'custom_catalog' };
  if (catalog.design_only === true || catalog.status === 'cached' || ['cache', 'frozen'].includes(catalog.source?.mode)) {
    return { official: false, reason: 'catalog_not_authoritative' };
  }
  if (catalog.status !== 'available') return { official: false, reason: `catalog_${catalog.status ?? 'unavailable'}` };
  if (catalog.source?.provider !== 'cloud') return { official: false, reason: 'catalog_not_cloud' };
  return { official: true };
}

export function inspectTwinTask(repo, taskPath) {
  const task = safeTask(repo, taskPath);
  const sidecar = path.join(task.task, SIDECAR);
  const current = readExisting(sidecar);
  return {
    status: 'ready', mode: 'twin-only', task: task.relative, sidecar: path.relative(task.root, sidecar).split(path.sep).join('/'),
    task_sha256: digest(readFileSync(task.taskFile, 'utf8')),
    existing: current ? { managed: current.managed_by === MANAGED, format: current.format ?? null, digest: digest(current) } : null,
    preserves: ['task.toml', 'verifier', 'spec', 'task content'],
  };
}

function mergeExisting(existing, generated) {
  if (!existing) return generated;
  if (existing.managed_by !== MANAGED || existing.format !== FORMAT) {
    throw new Error('Existing genesis-twin.json is user/custom owned; Twin-only will not overwrite or impersonate it.');
  }
  const oldServices = object(existing.services) ? existing.services : {};
  const merged = { ...existing, ...generated, services: { ...oldServices } };
  for (const [id, next] of Object.entries(generated.services)) {
    const old = oldServices[id];
    if (old && JSON.stringify(canonical(old)) !== JSON.stringify(canonical(next))) {
      throw new Error(`Existing Twin configuration for ${id} differs; it was preserved instead of overwritten.`);
    }
    merged.services[id] = next;
  }
  merged.services = Object.fromEntries(Object.entries(merged.services).sort(([a], [b]) => a.localeCompare(b)));
  return merged;
}

function atomicWrite(file, value) {
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true });
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Refusing to replace a symlinked genesis-twin.json.');
  const temporary = path.join(directory, `.${SIDECAR}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const fd = openSync(temporary, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { if (!fstatSync(fd).isFile()) throw new Error('Twin sidecar temporary file is not regular.'); } finally { closeSync(fd); }
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

export function configureTwinTask(repo, taskPath, request, {
  catalog,
  catalogAdapter,
  hostedAdapter,
  write = false,
  uploadAuthorized = false,
} = {}) {
  const task = safeTask(repo, taskPath);
  const desired = normalizeTwinRequest(request);
  const ids = desired.services.map(({ id }) => id);
  const sidecar = path.join(task.task, SIDECAR);
  const current = readExisting(sidecar);
  const auth = authority(catalog);

  if (auth.custom) {
    return {
      ...blocked('custom_catalog_not_official', 'A custom kit can be preserved and used as custom configuration, but it is not Genesis Twin Cloud authority.'),
      mode: 'twin-only', task: task.relative, custom: true, official: false, existing_preserved: Boolean(current),
    };
  }
  if (!auth.official) {
    return {
      ...blocked(auth.reason, 'Twin-only needs a live authoritative Genesis Twin Cloud catalog before it can lock official service bindings.'),
      mode: 'twin-only', task: task.relative, official: false, existing_preserved: Boolean(current),
    };
  }
  const unavailable = ids.filter((id) => !Object.hasOwn(catalog.services ?? {}, id));
  for (const id of ids) {
    if (CLOUD_ONLY.has(id) && catalog.source?.provider !== 'cloud') {
      return { ...blocked('cloud_only_service', `${id} is Cloud-only and cannot be configured from a local/custom catalog.`, { service: id }), mode: 'twin-only', task: task.relative };
    }
  }
  if (unavailable.length) {
    return { status: 'blocked', code: 'service_unavailable', mode: 'twin-only', task: task.relative,
      existing_preserved: Boolean(current), available: ids.filter((id) => !unavailable.includes(id)),
      gaps: unavailable.map((service) => blocked('service_unavailable',
        `Genesis Twin Cloud catalog does not expose ${service} in the current scope.`, { service }).gaps[0]),
      recovery: { missing: unavailable, automatic_fallback: false,
        official: 'Verify service names and catalog access, or request official coverage.',
        alternative: 'Only if the user accepts a project mock, reuse or separately validate its documented contract. Never relabel it as an official Twin.' } };
  }
  if (typeof catalogAdapter?.frozenServiceBindings !== 'function' || typeof catalogAdapter?.catalogBindingDigest !== 'function') {
    return { ...blocked('catalog_binding_adapter_missing', 'Twin-only requires the shared EDD Catalog resolver before it can freeze service versions.'), mode: 'twin-only', task: task.relative };
  }
  const bindings = catalogAdapter.frozenServiceBindings(catalog, ids);
  if (!bindings || !catalogAdapter.catalogBindingDigest(bindings)) {
    return { ...blocked('binding_incomplete', 'Twin-only could not freeze complete service bindings from the authoritative catalog.'), mode: 'twin-only', task: task.relative };
  }

  const services = Object.fromEntries(desired.services.map((row) => [row.id, {
    binding: bindings[row.id],
    environment: row.environment,
    ...(row.seed !== null ? { seed: row.seed } : {}),
  }]));
  const generated = {
    format: FORMAT,
    managed_by: MANAGED,
    mode: 'twin-only',
    task: { path: task.relative, task_sha256: digest(readFileSync(task.taskFile, 'utf8')) },
    catalog: {
      provider: 'cloud',
      ...(catalog.revision !== undefined ? { revision: catalog.revision } : {}),
      binding_digest: catalogAdapter.catalogBindingDigest(bindings),
    },
    services,
  };
  const merged = mergeExisting(current, generated);
  if (current && (current.task?.path !== generated.task.path || current.task?.task_sha256 !== generated.task.task_sha256)) {
    return { ...blocked('twin_task_changed', 'The existing sidecar is bound to different task metadata.'), mode: 'twin-only', task: task.relative };
  }
  const mergedBindings = catalogAdapter.frozenServiceBindings(catalog, Object.keys(merged.services));
  if (!mergedBindings || Object.entries(merged.services).some(([id, row]) =>
    JSON.stringify(canonical(row.binding)) !== JSON.stringify(canonical(mergedBindings[id])))) {
    return { ...blocked('twin_binding_stale', 'A configured service binding no longer matches the authoritative catalog.'), mode: 'twin-only', task: task.relative };
  }
  merged.catalog.binding_digest = catalogAdapter.catalogBindingDigest(mergedBindings);

  let hosted;
  if (!uploadAuthorized) {
    hosted = { status: 'authorization_required', upload_authorized: false };
  } else if (typeof hostedAdapter?.cloudJobOptions !== 'function') {
    hosted = { status: 'blocked', code: 'hosted_transport_adapter_missing', upload_authorized: true };
  } else {
    try {
      const options = hostedAdapter.cloudJobOptions({ mode: 'check', source: 'cloud', runtime: 'instabox', service_bindings: mergedBindings, upload_authorized: true }, Object.keys(merged.services));
      hosted = { status: 'ready', upload_authorized: true, options };
    } catch (error) {
      hosted = { status: 'blocked', code: error?.code ?? 'hosted_transport_invalid', upload_authorized: true };
    }
  }
  const result = {
    status: hosted.status === 'blocked' ? 'blocked' : 'configured',
    mode: 'twin-only', task: task.relative,
    sidecar: path.relative(task.root, sidecar).split(path.sep).join('/'),
    official: true,
    catalog: merged.catalog,
    services: Object.keys(merged.services),
    hosted,
    preserves: ['task.toml', 'verifier', 'spec', 'task content'],
    wrote: false,
  };
  if (hosted.status === 'blocked') result.gaps = [{ code: hosted.code, kind: 'technical', owner: 'agent', layer: 'cloud', message: `Twin-only hosted handoff is blocked: ${hosted.code}.` }];
  if (write) {
    atomicWrite(sidecar, merged);
    result.wrote = true;
  }
  return result;
}

// The sidecar supplies frozen bindings. Existing Harbor runtime files supply
// the seed and environment, so packing does not edit or overlay them.
function frozenTwinTask(repo, taskPath) {
  const task = safeTask(repo, taskPath);
  const sidecar = readExisting(localPath(task.root, path.join(task.task, SIDECAR)));
  if (sidecar?.format !== FORMAT || sidecar.managed_by !== MANAGED || sidecar.catalog?.provider !== 'cloud' ||
      sidecar.task?.path !== task.relative || sidecar.task?.task_sha256 !== digest(readFileSync(task.taskFile, 'utf8')) ||
      !object(sidecar.services) || !Object.keys(sidecar.services).length) throw cloudBlocked('twin_sidecar_invalid');
  const entries = Object.entries(sidecar.services);
  const bindings = cloudServiceBindings(Object.fromEntries(entries.map(([id, row]) => [id, row?.binding])));
  if (catalogBindingDigest(bindings) !== sidecar.catalog.binding_digest) throw cloudBlocked('twin_binding_digest_mismatch');
  return { task, entries, bindings };
}

export function frozenTwinServices(repo, taskPath) {
  return Object.keys(frozenTwinTask(repo, taskPath).bindings);
}

export function portableTwinBindings(repo, taskPath, { stagedTask } = {}) {
  const { task, entries, bindings } = frozenTwinTask(repo, taskPath);
  const portableTask = stagedTask === undefined ? task.task : path.resolve(stagedTask);
  const portableStat = lstatSync(portableTask, { throwIfNoEntry: false });
  if (!portableStat?.isDirectory() || portableStat.isSymbolicLink()) throw cloudBlocked('twin_task_not_portable');
  const ready = (relative) => regular(path.join(portableTask, 'environment', relative));
  for (const [id, row] of entries) {
    if (!ready('.edd-kit/environment/standin.py') || !ready(`.edd-kit/standins/${id}.json`) || !ready(`standins/${id}.json`)) {
      throw cloudBlocked('twin_task_not_portable');
    }
    if (Object.hasOwn(row, 'seed')) {
      const file = path.join(portableTask, 'environment', 'standins', `${id}.json`);
      const staged = JSON.parse(readFileSync(file, 'utf8'));
      const seed = object(row.seed) && (Object.hasOwn(row.seed, 'collections') || Object.hasOwn(row.seed, 'events'))
        ? row.seed : { collections: row.seed };
      if (digest(staged) !== digest(seed)) throw cloudBlocked('twin_seed_mismatch');
    }
  }
  return bindings;
}
