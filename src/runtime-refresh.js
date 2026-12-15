// Regenerate owned launch files only. Paths come from the generators, never
// from a manifest. Check the whole batch before replacing even one file.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { composeText, sealedCompose } from './compose.js';
import { digest, localPath, readJSON } from './project.js';
import { runtimeDigest, validateDeclaration } from './runtime-contract.js';
import { kit, manifest, runtimeHarness, runtimeProblem } from './runtime-harness.js';
import { catalogProvider, standinImage } from './mock-catalog.js';

// The previous generator shipped these exact bytes. Reconstruct only for
// ownership checks. Execution still requires current provider revisions.
const oldRecorder = 'sha256:0a5f053724d5188a314331f363bd4888aa02c862a4fba51b0d70aff8214c20cb';
const oldServer = 'sha256:65f72111a4f29a3386ea8927b65908ae36da9129ac06956e5ed0a092e7e4d6e0';

// The recorder-aware kit before request-triggered local events. Only this
// shipped engine may be refreshed without treating the server as a user edit.
const intervalServer = 'sha256:9e24b45373b773ef8f114efbce9cd260c47a362b1201bca614437b56944112ac';

function reconstruct(repo, data) {
  const legacy = data.hashes['environment/record.py'] === oldRecorder;
  if (!legacy && data.hashes['environment/standin.py'] !== intervalServer) return runtimeHarness(repo, data);
  const server = legacy ? oldServer : intervalServer;
  const current = structuredClone(data);
  const provider = catalogProvider();
  for (const service of current.runtime.services ?? []) {
    const next = provider.get(service.id);
    const bytes = next && provider.artifact(service.id, next.revision)?.bytes;
    if (!bytes || service.revision !== digest(JSON.stringify([standinImage, server, digest(bytes)]))) throw new Error();
    service.revision = next.revision;
    if (next.version) service.version = next.version;
    if (next.capabilityDigest) service.capabilityDigest = next.capabilityDigest;
  }
  const prior = runtimeHarness(repo, current);
  const expected = JSON.parse(prior.files[manifest]);
  expected.runtime = data.runtime;
  if (legacy) expected.hashes['environment/record.py'] = oldRecorder;
  if (prior.standins.length) expected.hashes['environment/standin.py'] = server;
  prior.files[manifest] = JSON.stringify(expected);
  return { ...prior, intervals: !legacy };
}

function previousKit(repo, fallback) {
  const file = localPath(repo, `${kit}/${manifest}`);
  if (!existsSync(file)) {
    // Older kits have no file hashes. Only an exact reconstruction counts.
    if (!fallback) return null;
    const prior = runtimeHarness(repo, fallback);
    return { ...prior, runtime: fallback.runtime, hashes: JSON.parse(prior.files[manifest]).hashes };
  }
  try {
    const data = readJSON(file);
    if (data.format === 'genesis.generated/1' && data.digest === runtimeDigest(data.runtime) && data.hashes) {
      validateDeclaration(data.runtime);
      const prior = reconstruct(repo, data);
      // An edited hash must not turn a custom adapter into an owned file.
      // Only the ignore file depends on mutable project-local inputs.
      const expected = JSON.parse(prior.files[manifest]);
      const ignore = 'environment/Dockerfile.dockerignore';
      if (/^sha256:[a-f0-9]{64}$/.test(data.hashes[ignore])) expected.hashes[ignore] = data.hashes[ignore];
      if (!isDeepStrictEqual(data, expected)) throw new Error();
      return { ...prior, runtime: data.runtime, hashes: { ...data.hashes, [manifest]: digest(readFileSync(file)) } };
    }
  } catch { /* Never expose malformed project data. */ }
  throw runtimeProblem('runtime_harness_changed', `Cannot establish ownership of ${kit}/${manifest}. Review the generated kit.`);
}

export function refreshPlan(repo, name, previous, next, runtime) {
  const old = previousKit(repo, previous);
  const pending = [];
  const conflicts = [];
  function consider(file, expected, bytes) {
    const target = localPath(repo, file);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) { conflicts.push(file); return; }
    const current = stat ? readFileSync(target, 'utf8') : undefined;
    if (current === bytes) return;
    if (stat && digest(current) !== expected) { conflicts.push(file); return; }
    pending.push({ file, target, bytes, action: stat ? (bytes === undefined ? 'remove' : 'update') : 'create' });
  }
  for (const file of new Set([...Object.keys(old?.files ?? {}), ...Object.keys(next.files)])) {
    consider(`${kit}/${file}`, old?.hashes[file], next.files[file]);
  }
  const root = `.genesis/edd/${name}/evals`;
  const packages = localPath(repo, root);
  const rebind = [];
  if (existsSync(packages)) for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = `${root}/${entry.name}`;
    const checks = localPath(repo, `${dir}/tests/checks.json`);
    if (!existsSync(checks)) continue;
    const desktop = readJSON(checks)?.journey_case?.desktop === true;
    const render = (harness, contract) => composeText(harness.standins, harness.launch.standin_image, true, desktop, contract, { intervals: harness.intervals });
    const compose = `${dir}/environment/docker-compose.yaml`;
    const file = localPath(repo, compose);
    const placeholder = existsSync(file) && readFileSync(file, 'utf8') === sealedCompose;
    const prior = placeholder ? sealedCompose : old && render(old, old.runtime);
    consider(compose, prior && digest(prior), render(next, runtime));
    for (const { name: id } of next.standins) {
      const seed = `${dir}/environment/standins/${id}.json`;
      if (!existsSync(localPath(repo, seed))) consider(seed, null, '{}\n');
    }
    const binding = localPath(repo, `${dir}/genesis-runtime.json`);
    if (!existsSync(binding) || readJSON(binding)?.digest !== next.launch.runtime_digest) rebind.push(entry.name);
  }
  const changes = pending.map(({ file, action }) => ({ file, action }));
  return { summary: { changes, conflicts, rebind }, apply() {
    if (conflicts.length) throw runtimeProblem('runtime_harness_changed', `Preserved modified or unowned files: ${conflicts.join(', ')}. Nothing was refreshed.`);
    for (const { target, bytes, action } of pending) {
      if (action === 'remove') { rmSync(target); continue; }
      mkdirSync(path.dirname(target), { recursive: true });
      if (action === 'create') { writeFileSync(target, bytes, { flag: 'wx' }); continue; }
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, bytes, { flag: 'wx' });
        renameSync(temp, target);
      } finally { rmSync(temp, { force: true }); }
    }
  } };
}
