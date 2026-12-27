// Synthetic, reviewable input for one technical probe. Never change the
// reusable provider definitions or forward this data to business cases.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runtimeStandins } from './mock-catalog.js';
import { digest, localPath } from './project.js';
import { runtimeProblem } from './runtime-harness.js';
import { seedProblems } from './seed-preflight.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const credential = /(?:^|[_-])(?:authorization|passw(?:or)?d|(?:api|private)[_-]?key|(?:access|refresh|api|auth)?[_-]?token|(?:client[_-]?)?secret|credentials?|cookies?)$/i;
const invalid = () => { throw runtimeProblem('runtime_probe_seeds_invalid',
  'Use --probe-seeds with a regular JSON file under .genesis/ (up to 256 KiB). Supply synthetic collections for declared services only. Keep credentials, routes and events out.'); };

function load(repo, file) {
  try {
    const source = localPath(repo, file);
    if (!source.startsWith(path.join(repo, '.genesis') + path.sep)) invalid();
    const info = lstatSync(source);
    if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024) invalid();
    const bytes = readFileSync(source);
    if (bytes.length > 256 * 1024) invalid();
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (key, value) => {
      if (/^(?:__proto__|prototype|constructor)$/i.test(key) || credential.test(key) ||
          typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) invalid();
      return value;
    });
    if (!object(data) || !Object.keys(data).length) invalid();
    return { data, file: path.relative(repo, source), hash: digest(bytes) };
  } catch { invalid(); } // Never quote JSON parser diagnostics or data.
}

export function probeSeeds(repo, file, runtime) {
  if (file === undefined) return {};
  const seed = load(repo, file);
  const standins = new Map(runtimeStandins(runtime.services).map(({ name, config }) => [name, config.collections]));
  const counts = {}, world = {};
  for (const [name, service] of Object.entries(seed.data)) {
    const defaults = standins.get(name);
    if (!defaults || !object(service) || Object.keys(service).length !== 1 ||
        !object(service.collections) || !Object.keys(service.collections).length) invalid();
    counts[name] = {};
    for (const [key, rows] of Object.entries(service.collections)) {
      if (!Object.hasOwn(defaults, key) || !Array.isArray(rows) || !rows.every(object)) invalid();
      counts[name][key] = rows.length;
    }
    world[name] = { ...defaults, ...service.collections };
  }
  const [problem] = seedProblems(world, []);
  if (problem) throw runtimeProblem('runtime_probe_seeds_invalid', problem.reason);
  return { data: seed.data, metadata: { file: seed.file, digest: seed.hash, collections: counts } };
}

// Use the same binding when staging a probe and checking a saved receipt.
// Callers cannot supply unreviewed rows separately from the input digest.
export function boundProbeSeeds(repo, runtime, receipt) {
  if (!Object.hasOwn(receipt ?? {}, 'probe_seeds')) return;
  const { data, metadata } = probeSeeds(repo, receipt.probe_seeds?.file, runtime);
  if (!metadata || !isDeepStrictEqual(metadata, receipt.probe_seeds)) invalid();
  return data;
}

export function currentProbeSeeds(repo, runtime, receipt) {
  try { boundProbeSeeds(repo, runtime, receipt); return true; }
  catch { return false; }
}
