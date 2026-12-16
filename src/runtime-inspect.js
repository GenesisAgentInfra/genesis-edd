// The index is data, not instructions. Do not run project tools, resolve
// imports, load .env, or send file bodies as an implicit part of inspection.
import { existsSync, lstatSync, opendirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { localPath, readJSON } from './project.js';
import { prepareProject, runtimeMetadata } from './prepare.js';
import { mockCatalog } from './mock-catalog.js';
import { pythonFiles, runtimeDigest } from './runtime-contract.js';
import { kit, runtimeAgent, runtimeProblem } from './runtime-harness.js';
import { bindingDrift, frozenServiceBindings, runtimeCatalog } from './catalog-resolver.js';

export { bindingDrift, frozenServiceBindings };

const excluded = new Set(['openspec', 'node_modules', 'venv', 'dist', 'build', 'vendor', 'target', '__pycache__', 'coverage']);
const candidate = /^(?:readme(?:\.\w+)*|makefile|procfile|dockerfile(?:\.[\w.-]+)?|compose\.ya?ml|package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|go\.mod|cargo\.toml|.*\.(?:[cm]?[jt]sx?|py|rs|go|java|sh))$/i;
const privateName = /(?:secret|credentials?|private[-_]?key|password|token|auth\.json)/i;
const regular = (file, limit) => {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= limit;
};

function index(repo) {
  const files = [];
  const names = new Set();
  const queue = [''];
  let scanned = 0, truncated = false;
  while (queue.length && !truncated) {
    const dir = queue.shift();
    const handle = opendirSync(path.join(repo, dir));
    try {
      let item;
      while ((item = handle.readSync())) {
        if (++scanned > 8000 || files.length >= 512) { truncated = true; break; }
        const name = item.name;
        const file = dir ? `${dir}/${name}` : name;
        if (item.isSymbolicLink() || excluded.has(name) || privateName.test(name) || file.length > 200 || /[\x00-\x1f\\]/.test(file)) continue;
        if (item.isDirectory()) {
          if ((!name.startsWith('.') || file === '.github') && file.split('/').length <= 6) queue.push(file);
          continue;
        }
        if (!item.isFile()) continue;
        if (name === '.env.example') {
          const source = localPath(repo, file);
          if (regular(source, 32768)) {
            for (const [, key] of readFileSync(source, 'utf8').matchAll(/^\s*(?:export\s+)?([a-zA-Z_][\w]{0,79})\s*=/gm)) {
              if (names.size < 100) names.add(key);
            }
          }
        } else if (pythonFiles.includes(name) || name === '.dockerignore' || (!name.startsWith('.') &&
          (candidate.test(name) || (dir === '.github/workflows' && /\.ya?ml$/.test(name))))) files.push(file);
      }
    } finally { handle.closeSync(); }
  }
  return { files: files.sort(), bindingNames: [...names].sort(), truncated };
}

function manifests(repo, files) {
  const result = [];
  const seen = new Set();
  for (const file of files) {
    const name = path.posix.basename(file);
    if (name !== 'package.json' && !pythonFiles.includes(name)) continue;
    const directory = path.posix.dirname(file);
    const language = name === 'package.json' ? 'node' : 'python';
    if (seen.has(`${directory}:${language}`)) continue;
    seen.add(`${directory}:${language}`);
    const entry = { directory, language };
    try {
      if (language === 'node' && !regular(localPath(repo, file), 1048576)) throw new Error();
      const data = runtimeMetadata(repo, directory, language);
      if (language === 'python') Object.assign(entry, data);
      else {
        const { start, build, nodeVersion, packageManager, lockfiles } = data;
        Object.assign(entry, { start, build, lockfiles });
        if (typeof nodeVersion === 'string' && /^[\d.<>|~^= x*-]{1,64}$/.test(nodeVersion)) entry.nodeVersion = nodeVersion;
        if (typeof packageManager === 'string' && /^(npm|pnpm|yarn)(@\d+(\.\d+){0,2})?$/.test(packageManager)) entry.packageManager = packageManager;
      }
    } catch { entry.unreadable = true; }
    result.push(entry);
    if (result.length === 24) break;
  }
  return result;
}

function excerpts(repo, files, share) {
  if (!Array.isArray(share) || share.length > 8) throw runtimeProblem('agent_share_invalid', 'Select at most eight public files.');
  return share.map((file) => {
    if (!files.includes(file) || !regular(localPath(repo, file), 65536)) {
      throw runtimeProblem('agent_share_invalid', 'Share only indexed, reviewed text files up to 64 KiB each.');
    }
    const source = readFileSync(localPath(repo, file), 'utf8');
    if (source.includes('\0')) throw runtimeProblem('agent_share_invalid', 'Cannot share binary data.');
    return { file, text: source.slice(0, 4096), truncated: source.length > 4096 };
  });
}

export function inspectRuntime(repo, { name, handoff, project = false, share = [], fixed = [], fixedProbe = false, catalog } = {}) {
  const facts = index(repo);
  const selected = catalog ? runtimeCatalog(catalog) : mockCatalog();
  const services = Object.values(selected.services).map(({ id, bindings, operations, routes, loopback, kind, service_version, capability_sha256, routes_sha256 }) =>
    ({ id, bindings, loopback, ...(service_version ? { kind, service_version, capability_sha256, routes_sha256 } : {}), operations: operations.slice(0, 8), routes: routes.slice(0, 8) }));
  const context = { schemaVersion: 1, ...facts, manifests: manifests(repo, facts.files), services,
    excerpts: excerpts(repo, facts.files, share), fixed, fixedProbe,
    ...(catalog ? { catalog: { source: selected.source, status: catalog.status ?? 'available', authorization: 'unverified', design_only: catalog.status === 'cached' || catalog.design_only === true } } : {}) };
  // Never read an EDD handoff, kit or previous commands for a standalone client.
  if (project || name) {
    if (name) context.spec = handoff.id;
    const file = localPath(repo, `${kit}/harness.json`);
    context.kit = !existsSync(file) ? 'none' : readJSON(file)?.agent === runtimeAgent ? 'generated' : 'custom';
    context.local = { previous: existsSync(localPath(repo, '.genesis/edd/runtime.json')) };
    // A stale project default may be the reason for asking an agent to
    // inspect a new entry. Keep the index usable without accepting the old kit.
    try { context.local.detected = prepareProject(repo, { name, handoff, dryRun: true, catalog }); }
    catch (error) {
      if (!['runtime_invalid', 'runtime_dockerfile_missing', 'runtime_stale', 'runtime_unsupported'].includes(error.code)) throw error;
      context.local.detected = { status: 'needs_input', code: error.code };
    }
  }
  // A saved declaration changes the local hints, not the facts the agent saw.
  const { local, kit: kind, ...stable } = context;
  // Include index revisions without exposing timestamps or hashing unshared file bodies.
  const revisions = facts.files.map((file) => {
    const { size, mtimeMs } = lstatSync(localPath(repo, file));
    return [size, mtimeMs];
  });
  return { ...context, context_digest: runtimeDigest({ ...stable, revisions }) };
}
