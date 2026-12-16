// Local I/O for the runtime contract. A project remembers explicit choices,
// while each change gets an independent copy for isolated authoring workspaces.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { changeDirectory, digest, localPath, requireProject } from './project.js';
import { checkHarness, dockerRecipe, kit as kitDirectory, manifest, runtimeHarness, runtimeAgent, writeHarness, serviceFiles } from './runtime-harness.js';
import { lockFiles, pythonFiles, prepareRuntime, runtimeDigest, unboundEnv, validateDeclaration } from './runtime-contract.js';
import { catalogProvider, mockCatalog, runtimeStandins, standinImage } from './mock-catalog.js';
import { composeText } from './compose.js';
import { eventProblem } from './standin.js';
import { eventSeed } from './external-events.js';
import { isDeepStrictEqual } from 'node:util';
import { refreshPlan } from './runtime-refresh.js';
import { bindingDrift, frozenServiceBindings, runtimeCatalog } from './catalog-resolver.js';

const format = 'genesis.runtime/1';
const projectFile = '.genesis/edd/runtime.json';
const changeFile = (name) => `.genesis/edd/${name}/runtime.json`;
const binding = 'genesis-runtime.json';

// Hosted callers use these helpers at package creation and inspection time.
// They copy public metadata for a frozen design snapshot, never authorization.
// Legacy vectors without the incremental fields cannot form a Cloud binding.
export function freezeServiceBindings(catalog, services) {
  return frozenServiceBindings(catalog, services);
}

export function inspectServiceBindings(frozen, current, services) {
  return bindingDrift(frozen, current, services);
}

// A legacy kit stays on its original path until the project opts in. Once a
// project default exists, it can supply an independent snapshot to each change.
export function needsPreparation(repo, name) {
  const has = (file) => existsSync(path.join(repo, file));
  return !has(changeFile(name)) && (has(projectFile) || (!has('runtime-contract.md') && !has('.genesis/edd/harness/harness.json')));
}

// A caller that goes straight to eval new must not accidentally bypass the
// handoff for a new integration. Keep bare Spec/legacy kits usable.
export function requiresPreparation(repo, name) {
  return needsPreparation(repo, name) && [projectFile, 'package.json', 'Dockerfile', ...pythonFiles].some((file) => existsSync(path.join(repo, file)));
}

function problem(code, message, field) {
  const gap = { code, message, kind: 'technical', owner: 'agent', layer: 'kit', ...(field ? { field } : {}) };
  return Object.assign(new Error(message), { code, gaps: [gap] });
}

function json(file) {
  if (!lstatSync(file).isFile()) throw problem('runtime_invalid', `Expected a regular file: ${file}.`);
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw problem('runtime_invalid', `Cannot read JSON from ${file}.`); }
}

// Only extract public manifest facts. Never evaluate a script or retain its
// body, dependencies, private registry configuration, or environment values.
export function runtimeMetadata(repo, directory = '.', language) {
  const file = (name) => localPath(repo, path.join(directory, name));
  const manifest = file('package.json');
  if (language === 'python' || !existsSync(manifest)) {
    const files = pythonFiles.filter((key) => existsSync(file(key)) && lstatSync(file(key)).isFile());
    if (!files.length || (language && language !== 'python')) return null;
    const version = files.includes('.python-version') && lstatSync(file('.python-version')).size <= 32
      ? readFileSync(file('.python-version'), 'utf8').trim() : '';
    return { language: 'python', files, ...(/^3\.\d{1,2}(?:\.\d{1,3})?$/.test(version) ? { version } : {}) };
  }
  const pkg = json(manifest);
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw problem('runtime_invalid', 'Expected an object in package.json.');
  const script = (name) => typeof pkg.scripts?.[name] === 'string' && Boolean(pkg.scripts[name].trim());
  return {
    lockfiles: lockFiles.filter((key) => existsSync(file(key)) && lstatSync(file(key)).isFile()),
    ...(pkg.packageManager !== undefined ? { packageManager: pkg.packageManager } : {}),
    ...(pkg.engines?.node !== undefined ? { nodeVersion: pkg.engines.node } : {}),
    start: script('start'), build: script('build'),
  };
}

// Only replace our own generated records, and never expose a partial JSON file.
export function saveRuntimeRecord(file, data) {
  const bytes = `${JSON.stringify(data, null, 2)}\n`;
  if (existsSync(file)) {
    if (json(file)?.format !== data.format) throw problem('runtime_file_conflict', `Not overwriting an unrecognized file: ${file}.`);
    if (readFileSync(file, 'utf8') === bytes) return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

function readRecord(repo, relative, refreshing = false) {
  const file = localPath(repo, relative);
  if (!existsSync(file)) return null;
  const record = json(file);
  if (record?.format !== format || !record.digest || !record.declaration) throw problem('runtime_file_conflict', `Unrecognized runtime record: ${relative}.`);
  validateDeclaration(record.runtime);
  if (record.digest !== runtimeDigest(record.runtime)) throw problem('runtime_invalid', `Runtime digest mismatch in ${relative}.`);
  validateDeclaration(record.declaration);
  // Allow re-preparing an old snapshot after upgrading bundled providers.
  if (refreshing) return record;
  const result = prepareRuntime({ declaration: record.runtime, catalog: catalogFor(record.runtime, record.runtime) });
  if (record.digest !== result.digest) throw problem(record.runtime.services?.length ? 'runtime_catalog_changed' : 'runtime_invalid',
    `The frozen runtime or mock revisions in ${relative} cannot be resolved. Prepare again before rebinding.`);
  return { ...record, runtime: result.runtime };
}

// Keep unknown IDs in the declaration so the portable resolver can report
// them alongside any other missing inputs instead of throwing on lookup.
function catalogFor(declaration, frozen, selectedCatalog) {
  if (!declaration.services?.length) return;
  if (selectedCatalog) return selectedCatalog.schemaVersion === 3 ? selectedCatalog : runtimeCatalog(selectedCatalog);
  // A frozen Cloud snapshot is readable offline. It is never promoted to live
  // authorization, and explicit execution checks require a current catalog.
  if (frozen?.services?.some((service) => service.service_version)) {
    return { schemaVersion: 3, source: { provider: 'cloud', mode: 'frozen' },
      services: Object.fromEntries(frozen.services.map((service) => [service.id, structuredClone(service)])) };
  }
  const provider = catalogProvider();
  const known = new Set(provider.ids());
  const catalog = mockCatalog(declaration.services.map(({ id }) => id).filter((id) => known.has(id)), provider);
  // Recheck old receipts against today's revisions in their original shape.
  // Only explicit preparation upgrades a snapshot to capability pins.
  if (frozen?.services?.every((s) => s.revision && !s.version && !s.capabilityDigest)) {
    catalog.schemaVersion = 1;
    for (const service of Object.values(catalog.services)) {
      delete service.version;
      delete service.capabilityDigest;
    }
  }
  return catalog;
}

export function resolveRuntime(repo, declaration, candidate = false, frozen, catalog) {
  validateDeclaration(declaration);
  if (declaration.runtime?.name === 'dockerfile') {
    const file = declaration.runtime.file ?? 'Dockerfile';
    const sourceDigest = digest(dockerRecipe(repo, file));
    if (declaration.runtime.sourceDigest && declaration.runtime.sourceDigest !== sourceDigest) throw problem('runtime_stale', 'The selected Dockerfile changed. Review and prepare again.');
    declaration = { install: [], build: [], ...declaration, runtime: { version: '1', ...declaration.runtime, file, sourceDigest } };
    return prepareRuntime({ declaration, candidate, catalog: catalogFor(declaration, frozen, catalog) });
  }
  const metadata = runtimeMetadata(repo, declaration.workingDirectory, declaration.runtime?.name);
  return prepareRuntime({ metadata, declaration, candidate, catalog: catalogFor(declaration, frozen, catalog) });
}

// Evidence can name a catalog dependency without mentioning its binding. Do
// not infer from arbitrary prose, credentials or SDK imports, or promote a
// single change's evidence to a default for subsequent changes.
function withEvidence(repo, handoff, declaration, catalog) {
  const evidence = (handoff?.requirements ?? []).flatMap((req) => (req.scenarios ?? []).flatMap((scenario) =>
    scenario.path === 'branch' ? [] : scenario.evidence ?? []));
  const known = new Set(catalog ? Object.keys(catalog.services ?? {}) : catalogProvider().ids());
  const ids = [...new Set(evidence.filter((id) => known.has(id)))];
  if (!ids.length) return declaration;
  const file = localPath(repo, '.genesis/edd/harness/harness.json');
  if (!declaration.services && existsSync(file) && json(file)?.agent !== runtimeAgent) return declaration;
  const services = declaration.services ?? [];
  const added = ids.filter((id) => !services.some((service) => service.id === id));
  return added.length ? { ...declaration, services: [...services, ...added.map((id) => ({ id }))] } : declaration;
}

export function prepareProject(repo, { name, handoff, runtime, proposal, candidate = false, nodeVersion, protocol, services, harness = false, refresh = false, dryRun = false, catalog } = {}) {
  if (refresh && harness) throw problem('runtime_invalid', 'Choose either --harness or --refresh.');
  if ((harness || refresh) && !name) throw problem('runtime_spec_missing', '--harness or --refresh requires an exported change name.');
  if (name !== undefined) {
    changeDirectory(repo, name);
    if (!handoff?.id) throw problem('runtime_spec_missing', 'Export the Spec before attaching a runtime to a change.');
  }
  const declaration = proposal ?? (runtime === undefined ? readRecord(repo, projectFile, true)?.declaration ?? {} : json(localPath(repo, runtime)));
  validateDeclaration(declaration);
  if (services !== undefined) {
    const previous = declaration.services ?? [];
    declaration.services = [...previous, ...services.filter((id) => !previous.some((entry) => entry.id === id)).map((id) => ({ id }))];
    validateDeclaration(declaration);
  }
  if (nodeVersion !== undefined) declaration.runtime = { ...declaration.runtime, name: 'node', version: nodeVersion };
  if (protocol !== undefined) {
    if (protocol !== 'stdin-json') throw problem('runtime_invalid', 'Use --interface stdin-json or declare the full interface with --runtime FILE.');
    declaration.interface = { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' };
  }
  const effective = withEvidence(repo, handoff?.handoff, declaration, catalog);
  const result = resolveRuntime(repo, effective, candidate, undefined, catalog);
  if (effective !== declaration) result.inferred_services = effective.services.slice(declaration.services?.length ?? 0).map(({ id }) => id);
  const spec = name === undefined ? {} : { change: name, spec: handoff.id, handoff: path.relative(repo, handoff.file) };
  // Preflight the exact files we will write before updating either snapshot.
  const old = name !== undefined ? readRecord(repo, changeFile(name), true) : null;
  if (refresh) {
    const existing = localPath(repo, `${kitDirectory}/harness.json`);
    if (existsSync(existing) && json(existing)?.agent !== runtimeAgent) throw problem('runtime_unsupported', 'Keep the existing custom kit. Refresh only applies to generated files.');
  }
  const generated = (harness || refresh) && result.digest ? runtimeHarness(repo, result) : null;
  let plan;
  if (generated) {
    if (refresh) {
      plan = refreshPlan(repo, name, old, generated, result.runtime);
      result.refresh = plan.summary;
    } else checkHarness(repo, generated, { allowMissing: true });
    result.harness_digest = generated.digest;
  }
  if (!result.digest || dryRun) return { ...spec, ...result, saved: false };
  const defaults = effective === declaration ? result : resolveRuntime(repo, declaration, false, undefined, catalog);
  const record = { format, digest: defaults.digest, runtime: defaults.runtime, declaration };
  const project = localPath(repo, projectFile);
  if ((runtime !== undefined || proposal !== undefined) && existsSync(project) && json(project)?.format !== format) {
    throw problem('runtime_file_conflict', `Not overwriting an unrecognized file: ${projectFile}.`);
  }
  if (name !== undefined) {
    const kit = localPath(repo, '.genesis/edd/harness/harness.json');
    const verifyBeforeAuthoring = old?.verifyBeforeAuthoring ?? ((handoff.handoff?.context?.project_mode ?? requireProject(repo).mode) === 'existing'
      && (!existsSync(kit) || json(kit)?.agent === runtimeAgent));
    plan?.apply();
    saveRuntimeRecord(localPath(repo, changeFile(name)), { format, digest: result.digest, runtime: result.runtime, declaration: effective, verifyBeforeAuthoring });
    result.verifyBeforeAuthoring = verifyBeforeAuthoring;
  }
  saveRuntimeRecord(project, record);
  if (generated) result.harness = path.relative(repo, writeHarness(repo, generated));
  return { ...spec, ...result, saved: true, file: name === undefined ? projectFile : changeFile(name) };
}

// Workers can read their frozen copy without seeing the candidate. Check
// freshness only where the actual application is available, not in B's kit.
export function changeRuntime(repo, name, { check, source = repo, catalog } = {}) {
  changeDirectory(repo, name);
  const file = changeFile(name);
  const saved = readRecord(repo, file);
  if (!saved) return null;
  if (check) {
    if (saved.runtime.services?.some((service) => service.service_version) && !catalog) {
      throw problem('runtime_catalog_unavailable', 'A current Cloud catalog is required to check frozen service bindings. Offline metadata is for design only.');
    }
    if (catalog?.design_only || (catalog?.status !== undefined && catalog.status !== 'available') ||
        ['cache', 'frozen'].includes(catalog?.source?.mode) || catalog?.source?.provider === 'custom') {
      throw problem('runtime_catalog_unavailable', 'Cached service metadata cannot authorize a runtime check.');
    }
    const declaration = saved.runtime.services?.some((service) => service.service_version)
      ? { ...saved.declaration, services: saved.runtime.services } : saved.declaration;
    const current = resolveRuntime(source, declaration, check === 'candidate', saved.runtime, catalog);
    if (current.digest !== saved.digest) {
      const fault = problem('runtime_stale', `The application no longer matches ${file}. Run prepare ${name} and review the launch configuration.`);
      for (const { field, message } of [...(current.missing ?? []), ...(current.conflicts ?? [])]) {
        fault.gaps.push(...problem('runtime_stale', message, field).gaps);
      }
      throw fault;
    }
  }
  return { file, digest: saved.digest, runtime: saved.runtime, verifyBeforeAuthoring: saved.verifyBeforeAuthoring === true };
}

// Package files already participate in task, proof and execution digests. Bind
// only on creation or explicit re-binding, never at validation or run time.
export function bindRuntime(repo, directory, prepared) {
  if (!prepared) return;
  saveRuntimeRecord(localPath(repo, path.relative(repo, path.join(directory, binding))), {
    format: 'genesis.runtime-binding/1', digest: prepared.digest,
  });
}

export function checkKitRuntime(repo, prepared) {
  if (!prepared) return;
  const file = localPath(repo, `${kitDirectory}/harness.json`);
  const kit = existsSync(file) ? json(file) : null;
  if (kit?.agent !== runtimeAgent && existsSync(localPath(repo, `${kitDirectory}/${manifest}`))) {
    throw problem('runtime_harness_changed', 'The generated launch settings are missing or use another adapter. Review the kit before running.');
  }
  if (kit?.agent === runtimeAgent && kit.runtime_digest !== prepared.digest) {
    throw problem('runtime_harness_changed', 'The generated kit uses a different runtime. Preview prepare NAME --refresh --dry-run, refresh, then verify again before rebinding.');
  }
  if (kit?.agent === runtimeAgent) {
    const generated = runtimeHarness(repo, prepared, { disposable: true });
    // B can receive the generated kit without the application's .dockerignore.
    if (!existsSync(localPath(repo, '.dockerignore'))) {
      delete generated.files['environment/Dockerfile.dockerignore'];
      delete generated.files[manifest];
    }
    checkHarness(repo, generated);
  }
  if (prepared.runtime.services?.length) {
    if (kit?.standin_image !== standinImage) throw problem('runtime_harness_changed', 'The prepared service image is missing or different. Review the kit and use prepare --harness.');
    const standins = runtimeStandins(prepared.runtime.services);
    checkHarness(repo, { files: serviceFiles(standins) });
    return standins;
  }
  // A generated, service-free kit cannot pick up stale configs from another
  // change. Legacy kits and explicitly added custom images keep their flow.
  if (kit?.agent === runtimeAgent && (!kit.standin_image || prepared.runtime.dependencies?.length || kit.http)) return [];
}

// The server merges seeds over its base descriptor. In a prepared package
// only data may differ; a route/header override would invalidate the probe.
function validSeed(file, service, journey) {
  if (!existsSync(file)) return false;
  const seed = json(file);
  const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
  return record(seed) && Object.keys(seed).every((key) => key === 'collections' || key === 'events')
    && (journey?.external_events?.length ? isDeepStrictEqual(seed, eventSeed(seed, journey.external_events, service))
      : !eventProblem(service, seed.events, seed.collections, journey))
    && (!('collections' in seed) || (record(seed.collections) && Object.values(seed.collections).every(Array.isArray)));
}

export function runtimeGaps(repo, name, items) {
  try {
    const prepared = changeRuntime(repo, name);
    const standins = items.length && checkKitRuntime(repo, prepared);
    const generated = standins && json(localPath(repo, '.genesis/edd/harness/harness.json')).agent === runtimeAgent;
    const gaps = [];
    const missing = generated ? unboundEnv(prepared.runtime) : [];
    if (missing.length) gaps.push(...problem('runtime_env_unbound', `No bindings for ${missing.join(', ')}. Declare services or named dependencies before running.`).gaps);
    for (const { id, directory, checks } of items) {
      if (standins?.length || (generated && (prepared.runtime.dependencies?.length || prepared.runtime.interface.kind === 'http'))) {
        const compose = localPath(repo, path.relative(repo, path.join(directory, 'environment/docker-compose.yaml')));
        const record = existsSync(localPath(repo, '.genesis/edd/harness/environment/record.py'));
        if (!existsSync(compose) || readFileSync(compose, 'utf8') !== composeText(standins, standinImage, record, checks?.journey_case?.desktop === true, generated ? prepared.runtime : undefined)) {
          gaps.push(...problem('runtime_services_changed', `${id} must use the prepared services and bindings. Review its Compose file and regenerate it with eval plan.`).gaps);
        }
        for (const service of standins) {
          const seed = path.join(directory, 'environment/standins', `${service.name}.json`);
          if (!validSeed(localPath(repo, path.relative(repo, seed)), service.name, record && checks?.journey_case)) {
            gaps.push(...problem('runtime_seed_invalid', `${id}: ${service.name} needs a seed with only initial collections (or {}) and supported world events. Use eval plan to create missing seeds.`).gaps);
          }
        }
      }
      const file = localPath(repo, path.relative(repo, path.join(directory, binding)));
      const bound = existsSync(file) ? json(file) : undefined;
      if (!prepared && bound !== undefined) {
        gaps.push(...problem('runtime_binding_changed', `${id} needs a runtime. Restore ${changeFile(name)} or run prepare ${name} before continuing.`).gaps);
      } else if (prepared && (bound?.format !== 'genesis.runtime-binding/1' || bound.digest !== prepared.digest)) {
        gaps.push(...problem('runtime_binding_changed', `${id} does not match the change runtime. Review the adapter and environment, then run eval rebind ${name} --runtime ${prepared.digest}.`).gaps);
      }
    }
    return gaps;
  } catch (error) { return error.gaps ?? problem('runtime_invalid', error.message).gaps; }
}
