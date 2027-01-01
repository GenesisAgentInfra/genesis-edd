// A local inventory, not a token. Consent is still explicit on the executing
// command. Nothing from this preview is persisted or sent to a provider.
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from './dependencies.js';
import { ROOT, digest, isGenerated, listFiles, readJSON } from './project.js';
import { stageDaytonaTask } from './daytona.js';
import { cloudBlocked } from './hosted-job.js';
import { hostedService, runtimeSidecar } from './instabox.js';
import { repairPolicy, seedBoundary } from './seed-repairs.js';

const SOURCE = 'environment/.edd-source/';

function manifest(directory, prefix = '') {
  return listFiles(directory).map(file => {
    const relative = path.join(prefix, path.relative(directory, file));
    const input = readFileSync(file);
    return [relative, statSync(file).mode & 0o777, digest(input), input.length];
  });
}

// Hash the portable copy, not the checkout. Merge a shared inventory in the
// original platform path order before normalizing names for the approval hash.
export function proofInputs(directory, { shared = [], applicationFiles, checkedSource, inventory } = {}) {
  const bytes = { task: 0, kit: 0, application: 0 };
  const entries = manifest(directory).concat(shared).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const files = entries.map(([relative, mode, hash, length]) => {
    const name = relative.split(path.sep).join('/');
    const kind = name.startsWith(SOURCE) ? 'application'
      : name.startsWith('environment/.edd-kit/') ? 'kit' : 'task';
    bytes[kind] += length;
    inventory?.push({ path: name, kind, mode, bytes: length, digest: hash });
    if (kind === 'application') checkedSource?.set(relative, hash);
    return [name, mode, hash];
  });
  const id = digest(JSON.stringify(files));
  if (applicationFiles && bytes.application) {
    applicationFiles.set(id, shared.length ? shared : entries.filter(([name]) => name.split(path.sep).join('/').startsWith(SOURCE)));
  }
  return { bytes, digest: id };
}

// Verify lists the original application files before writing the launch kit.
// Docker also receives generated build files, even under ignored directories.
// Explain those bytes from the same inventory used by the approval digest.
export function probeBuildContext(inputs, applicationFiles) {
  const generated_files = [];
  let generated_bytes = 0;
  for (const [relative, , hash, bytes] of applicationFiles.get(inputs.digest) ?? []) {
    const file = relative.split(path.sep).join('/').slice(SOURCE.length);
    if (!isGenerated(file)) continue;
    generated_files.push({ path: file, bytes, digest: hash });
    generated_bytes += bytes;
  }
  const total_bytes = inputs.bytes.application;
  return { source_bytes: total_bytes - generated_bytes, generated_bytes, total_bytes, generated_files };
}

export function proofBatch(repo, change, root, harness, cases, options) {
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'edd-review-')));
  try {
    // Only this synchronous inventory shares a snapshot. Nothing survives a
    // preview, goes into a worker's staging area or crosses a patch boundary.
    const snapshots = new Map();
    const { applicationFiles } = options;
    const repair = options.seedRepairs !== undefined || options.repairOf !== undefined;
    const packages = cases.map((item) => {
      const original = { id: item.id, directory: path.join(root, 'evals', item.id) };
      let shared;
      const reviewSource = (key, destination, copy) => {
        if (!snapshots.has(key)) {
          copy();
          snapshots.set(key, manifest(destination, SOURCE));
          rmSync(destination, { recursive: true });
        }
        shared = snapshots.get(key);
      };
      // A seed boundary walks the entire staged tree and needs its own copy.
      const task = stageDaytonaTask(original, { scratch, tree: repo, harness, reviewSource: repair ? undefined : reviewSource });
      const doc = parse(readFileSync(path.join(task, 'environment/docker-compose.yaml'), 'utf8'), { merge: true });
      const services = Object.keys(doc.services).filter((key) => key !== 'main' && !runtimeSidecar(key)).sort();
      const pending = options.pending.get(item.id);
      const selected = (readJSON(path.join(task, 'tests/checks.json')).fixtures ?? []).filter(f => pending.fixtures.has(f.name));
      const isPatch = f => item.code_patches?.includes(f.name);
      const fixtures = selected.filter(f => !isPatch(f)).map(f => f.name);
      // Each counterexample has a distinct build, not the unmodified probe's
      // context. Reuse execution's scratch-only patcher and pin each result.
      const patches = selected.filter(isPatch).map(f => {
        if (repair) throw cloudBlocked('seed_repair_out_of_scope');
        if (typeof options.patchSource !== 'function') throw cloudBlocked('patch_staging_unavailable');
        const temp = mkdtempSync(path.join(scratch, 'patch-'));
        const source = options.patchSource(original, f, temp);
        if (!source || source.reason || !source.tree) throw cloudBlocked('patch_not_applicable');
        const staged = stageDaytonaTask(original, { ...source, harness, scratch: mkdtempSync(path.join(temp, 'stage-')) });
        return { fixture: f.name, ...proofInputs(staged, { applicationFiles }) };
      });
      const probe = pending.probe;
      const twins = services.filter(hostedService);
      return { case: item.id, ...proofInputs(task, { shared, applicationFiles }), twins,
        ...(repair ? { boundary: seedBoundary(task, twins) } : {}),
        custom: services.filter((key) => !hostedService(key)), fixtures, ...(patches.length ? { patches } : {}), probe,
        max_jobs: pending.starts - options.recovering.filter(row => row.case === item.id).length };
    });
    const adapter = readFileSync(path.join(ROOT, 'src/harbor/genesis_fixture.py'));
    const scope = { change, purpose: 'eval_check', provider: 'instabox', models: false,
      timeout_minutes_per_attempt: options.timeout ?? 30, adapter: { bytes: adapter.length, digest: digest(adapter) },
      review_digest: options.reviewDigest, confirmed_unaccepted: options.reconciled,
      ...(options.recovering.length ? { recover_existing: options.recovering } : {}),
      packages, max_jobs: packages.reduce((n, item) => n + item.max_jobs, 0) };
    Object.assign(scope, repairPolicy(root, scope, options));
    return { ...scope, digest: digest(JSON.stringify(scope)) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Follow the actual call order and wave barriers. Stability attempts are
// sequential inside one worker. Recovery uses a worker but no POST or quota.
// Concurrency is scheduling advice and has never been part of upload consent.
export function proofCost(batch, pending, jobs, aloneReasons, nextWave, applicationFiles) {
  const queue = [], applications = new Map();
  const bytes = { task: 0, kit: 0, application: 0, adapter: 0 };
  const starts = { fixture: 0, patch: 0, probe: 0 };
  let generated = 0;
  for (const item of batch.packages) {
    const entry = pending.get(item.case);
    const alone = jobs.value > 1 && aloneReasons(entry.directory, entry.declared.dependencies, jobs).length > 0;
    const add = (kind, step, attempts, input) => {
      queue.push({ alone, attempts });
      const recovered = (batch.recover_existing ?? []).filter(r => r.case === item.case && r.step === step).length;
      const count = attempts - recovered;
      if (!count) return;
      starts[kind] += count;
      for (const key of ['task', 'kit', 'application']) bytes[key] += input.bytes[key] * count;
      if (kind === 'fixture') bytes.adapter += batch.adapter.bytes * count;
      if (input.bytes.application) {
        const files = applicationFiles.get(input.digest);
        if (!applications.has(files)) applications.set(files, probeBuildContext(input, applicationFiles).generated_bytes);
        generated += applications.get(files) * count;
      }
    };
    for (const fixture of entry.toRun) {
      const patch = item.patches?.find(p => p.fixture === fixture.name);
      add(patch ? 'patch' : 'fixture', fixture.name, entry.attempts(fixture), patch ?? item);
    }
    if (item.probe) add('probe', '_probe', 1, item);
  }
  // Patches and package-specific Dockerfiles can differ while most source
  // files are identical. Count the first copy of each path, mode and content.
  const seen = new Set();
  let repeated = bytes.application;
  for (const files of applications.keys()) for (const [name, mode, hash, size] of files) {
    const key = JSON.stringify([name, mode, hash]);
    if (!seen.has(key)) repeated -= size;
    seen.add(key);
  }
  const calls = queue.length;
  let waves = 0, peak = 0, timeoutMs = 0;
  while (queue.length) {
    const wave = nextWave(queue, jobs.value, call => call.alone);
    waves++;
    peak = Math.max(peak, wave.length);
    // pool.mjs caps each worker's timer at the largest Node timer delay.
    const longest = wave.reduce((n, call) => Math.max(n, call.attempts), 0);
    timeoutMs += Math.min(2 ** 31 - 1, longest * batch.timeout_minutes_per_attempt * 60_000);
  }
  return { max_new_jobs: batch.max_jobs, new_jobs_by_kind: starts, recover_jobs: batch.recover_existing?.length ?? 0,
    worker_calls: calls, jobs: jobs.value, peak_concurrent_calls: peak, waves,
    timeout_minutes_per_attempt: batch.timeout_minutes_per_attempt, worker_timeout_budget_minutes: timeoutMs / 60_000,
    timing_basis: 'Sum of the longest worker timeout per wave. Excludes local preparation, admission, shutdown and evidence checks. Actual duration varies.',
    input_bytes: { ...bytes, total: Object.values(bytes).reduce((n, value) => n + value, 0),
      repeated_application: repeated },
    build_context: { source_bytes: bytes.application - generated, generated_bytes: generated, total_bytes: bytes.application },
    input_basis: 'Portable inputs per new job before Cloud Compose rewriting, archive metadata and compression. Repeated application bytes are included in the total.' };
}

// Enforce the reviewed bytes again on each private copy immediately before
// staging. An application edit between waves must not widen approval.
export function checkProofInputs(batch, id, directory, proof, attempts, checkedSource) {
  const item = batch.packages.find((entry) => entry.case === id);
  const probe = proof.kind === 'package_probe';
  const recovered = (batch.recover_existing ?? []).filter(row => row.case === id && row.step === (probe ? '_probe' : proof.fixture));
  const starts = attempts - recovered.length;
  const expected = proof.kind === 'package_patch' ? item?.patches?.find(p => p.fixture === proof.fixture)
    : (probe ? item?.probe : proof.kind === 'package_fixture' && item?.fixtures.includes(proof.fixture)) ? item : null;
  if (!expected || expected.digest !== proofInputs(directory, { checkedSource }).digest ||
      !Number.isSafeInteger(attempts) || attempts < 1 || starts < 0 || starts > item.max_jobs) throw cloudBlocked('upload_plan_changed');
  item.max_jobs -= starts;
  if (recovered.length) return Object.fromEntries(recovered.map(row => [row.attempt, row.job]));
}
