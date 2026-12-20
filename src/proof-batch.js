// A local inventory, not a token. Consent is still explicit on the executing
// command. Nothing from this preview is persisted or sent to a provider.
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { ROOT, digest, listFiles, readJSON } from './project.js';
import { stageDaytonaTask } from './daytona.js';
import { cloudBlocked } from './hosted-job.js';
import { hostedService, runtimeSidecar } from './instabox.js';
import { repairPolicy, seedBoundary } from './seed-repairs.js';

// Hash the portable copy, not the checkout: Docker exclusions, the selected
// build context, and kit contents must be identical at preview and execution.
export function proofInputs(directory) {
  const bytes = { task: 0, kit: 0, application: 0 };
  const files = listFiles(directory).sort().map((file) => {
    const name = path.relative(directory, file).split(path.sep).join('/');
    const input = readFileSync(file);
    const kind = name.startsWith('environment/.edd-source/') ? 'application'
      : name.startsWith('environment/.edd-kit/') ? 'kit' : 'task';
    bytes[kind] += input.length;
    return [name, statSync(file).mode & 0o777, digest(input)];
  });
  return { bytes, digest: digest(JSON.stringify(files)) };
}

export function proofBatch(repo, change, root, harness, cases, options) {
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'edd-review-')));
  try {
    const packages = cases.map((item) => {
      // A patched application is not the application in this preview.
      if (item.code_patches?.length) throw cloudBlocked('patch_requires_individual_review');
      const task = stageDaytonaTask({ id: item.id, directory: path.join(root, 'evals', item.id) },
        { scratch, tree: repo, harness });
      const doc = parse(readFileSync(path.join(task, 'environment/docker-compose.yaml'), 'utf8'), { merge: true });
      const services = Object.keys(doc.services).filter((key) => key !== 'main' && !runtimeSidecar(key)).sort();
      const pending = options.pending.get(item.id);
      const fixtures = (readJSON(path.join(task, 'tests/checks.json')).fixtures ?? []).map((f) => f.name).filter((id) => pending.fixtures.has(id));
      const probe = pending.probe;
      const twins = services.filter(hostedService);
      return { case: item.id, ...proofInputs(task), twins,
        ...(options.seedRepairs !== undefined || options.repairOf !== undefined ? { boundary: seedBoundary(task, twins) } : {}),
        custom: services.filter((key) => !hostedService(key)), fixtures, probe,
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

// Enforce the reviewed bytes again on each private copy immediately before
// staging. An application edit between waves must not widen approval.
export function checkProofInputs(batch, id, directory, proof, attempts) {
  const item = batch.packages.find((entry) => entry.case === id);
  const probe = proof.kind === 'package_probe';
  const recovered = (batch.recover_existing ?? []).filter(row => row.case === id && row.step === (probe ? '_probe' : proof.fixture));
  const starts = attempts - recovered.length;
  if (!item || item.digest !== proofInputs(directory).digest ||
      !(probe ? item.probe : proof.kind === 'package_fixture' && item.fixtures.includes(proof.fixture)) ||
      !Number.isSafeInteger(attempts) || attempts < 1 || starts < 0 || starts > item.max_jobs) throw cloudBlocked('upload_plan_changed');
  item.max_jobs -= starts;
  if (recovered.length) return Object.fromEntries(recovered.map(row => [row.attempt, row.job]));
}
