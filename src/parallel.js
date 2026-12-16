import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { applicationSnapshot, digest, localPath, readJSON, requireProject } from './project.js';
import { checksConfirmation, eddDirectory, evalSnapshot, validateEval } from './eval.js';
import { frozenSpec } from './spec.js';
import { changeRuntime, needsPreparation, prepareProject } from './prepare.js';
import { readDirect } from './direct.js';
import { readDecisions } from './records.js';
import { acceptedRecord, ignoreRecords, parallelDisposition, readRuns } from './run.js';

const sha = /^sha256:[a-f0-9]{64}$/;
const roles = { candidate: 'A', eval: 'B' };

function refusal(code, message, gaps) {
  return Object.assign(new Error(message), { code, gaps: gaps ?? [{ code, kind: 'artifact', owner: 'agent', layer: 'parallel', message }] });
}

function receiptPath(repo, name, spec, file, runtime) {
  if (!sha.test(spec)) throw refusal('invalid_spec', 'Expected a content-addressed Spec export.');
  if (runtime !== undefined && !sha.test(runtime)) throw refusal('runtime_invalid', 'Expected a runtime digest.');
  const dir = path.relative(repo, eddDirectory(repo, name));
  return localPath(repo, path.join(dir, 'parallel', spec.slice(7), runtime ? runtime.slice(7) : '', file));
}

// Publish complete JSON with create-if-absent semantics even when two hosts
// submit the same result at once or a host exits while writing the file.
function publish(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    try { linkSync(temp, file); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return readJSON(file);
  } finally { rmSync(temp, { force: true }); }
}

function currentSpec(repo, name, expected) {
  const { handoff, gaps } = frozenSpec(repo, name);
  if (!handoff) throw refusal('parallel_spec_missing', 'The parallel path needs the current exported Spec.', gaps);
  if (expected && expected !== handoff.id) throw refusal('parallel_spec_changed', 'The worker used another Spec. Dispatch the current export before submitting its work.');
  return handoff;
}

export function parallelActive(repo, name, spec) {
  if (!spec) return false;
  const file = receiptPath(repo, name, spec, 'started.json');
  if (!existsSync(file)) return false;
  if (readJSON(file).spec !== spec) throw refusal('parallel_record_invalid', 'The parallel start record names a different Spec.');
  return true;
}

// Both entry points publish their choice under the same short transaction.
// A killed process releases the lock. Each route keeps its existing record.
export function withPathChoice(repo, name, choose) {
  const folder = localPath(repo, path.relative(repo, path.join(eddDirectory(repo, name), 'runs')));
  mkdirSync(folder, { recursive: true });
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(localPath(repo, path.relative(repo, path.join(folder, 'route-lock.sqlite'))));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    ignoreRecords(repo);
    return choose();
  } finally { db.close(); }
}

export function previouslyParallel(repo, name, current) {
  const root = localPath(repo, path.relative(repo, path.join(eddDirectory(repo, name), 'parallel')));
  return existsSync(root) && readdirSync(root).some((entry) => /^[a-f0-9]{64}$/.test(entry)
    && current !== `sha256:${entry}` && parallelActive(repo, name, `sha256:${entry}`));
}

function latest(repo, name, spec, branch, runtime) {
  let previous = null;
  for (let revision = 1; ; revision += 1) {
    const file = receiptPath(repo, name, spec, `${branch}-${revision}.json`, runtime);
    if (!existsSync(file)) return previous;
    const row = readJSON(file);
    if (row.revision !== revision || row.spec !== spec || row.runtime !== runtime || row.branch !== branch || !sha.test(row.digest) || row.replaces !== (previous?.digest ?? null)) {
      throw refusal('parallel_record_invalid', `The ${branch} version history is inconsistent at revision ${revision}.`);
    }
    previous = row;
  }
}

function artifact(repo, name, spec, branch) {
  if (branch === 'candidate') return applicationSnapshot(repo).digest;
  const snapshot = evalSnapshot(repo, name);
  const plan = checksConfirmation(repo, name, spec, snapshot).current?.id;
  return plan ? digest(JSON.stringify({ snapshot, plan })) : null;
}

function branchStatus(repo, name, spec, branch, runtime) {
  const receipt = latest(repo, name, spec, branch, runtime);
  if (!receipt) return { state: 'pending', role: roles[branch] };
  const current = artifact(repo, name, spec, branch);
  return { state: current === receipt.digest ? 'ready' : 'changed', role: roles[branch], ...receipt };
}

function frozenStart(repo, name, spec, prepared) {
  const file = receiptPath(repo, name, spec, 'started.json', prepared?.digest);
  if (!existsSync(file)) return null;
  const start = readJSON(file);
  if (start.spec !== spec || start.runtime !== prepared?.digest || !isDeepStrictEqual(start.contract, prepared?.runtime)) {
    throw refusal('parallel_runtime_changed', 'Restore the frozen change runtime and dispatch record before continuing.');
  }
  return start;
}

export function parallelStatus(repo, name, knownSpec) {
  const handoff = knownSpec ?? currentSpec(repo, name);
  const spec = handoff.id;
  if (!parallelActive(repo, name, spec)) return { active: false, spec };
  const prepared = changeRuntime(repo, name);
  const runtime = prepared?.digest;
  const start = frozenStart(repo, name, spec, prepared);
  if (!start) return { active: true, spec, state: 'runtime_changed', join: null, run: null };
  const candidate = branchStatus(repo, name, spec, 'candidate', runtime);
  const evaluation = branchStatus(repo, name, spec, 'eval', runtime);
  const result = { active: true, spec, started_at: start.at, candidate, eval: evaluation, join: null, run: null, state: 'authoring',
    ...(prepared ? { runtime_digest: runtime, runtime_file: prepared.file } : {}) };
  if (candidate.state !== 'ready' || evaluation.state !== 'ready') return result;
  result.join = digest(JSON.stringify([spec, ...(runtime ? [runtime] : []), candidate.digest, evaluation.digest]));
  result.state = 'ready_to_run';
  const runs = readRuns(path.join(eddDirectory(repo, name), 'runs'));
  const run = runs.findLast((item) => item.parallel?.join === result.join && item.side === 'head' && item.scope === 'full');
  if (run) {
    result.state = parallelDisposition(run);
    const accepted = acceptedRecord(repo, name);
    if (result.state === 'review' && accepted?.run_id === run.run_id) result.state = 'accepted';
    result.review_recorded = result.state === 'review' && readDecisions(eddDirectory(repo, name)).entries.some(
      (entry) => entry.type === 'candidate_review' && entry.run_id === run.run_id && entry.join === result.join);
    result.run = { id: run.run_id, started_at: run.started_at, finished_at: run.finished_at, verdict: run.verdict, execution_status: run.execution_status };
  }
  return result;
}

export function startParallel(repo, name) {
  const handoff = currentSpec(repo, name);
  const spec = handoff.id;
  if (!parallelActive(repo, name, spec)) {
    if (requireProject(repo).mode !== 'new' || handoff.handoff.context.project_mode !== 'new') throw refusal('parallel_project_mode', 'The parallel entry is for a new project.');
    withPathChoice(repo, name, () => {
      if (parallelActive(repo, name, spec)) return;
      const direct = readDirect(repo, name);
      if (direct?.state === 'live' || (direct?.state === 'accepted' && direct.export?.id === spec)) throw refusal('direct_path_active', 'The direct path already owns this change.');
      if (readRuns(path.join(eddDirectory(repo, name), 'runs')).some((run) => run.spec_snapshot?.sha256 === spec)) {
        throw refusal('parallel_already_evaluated', 'This export has an existing run. Continue its recorded workflow.');
      }
      let prepared = changeRuntime(repo, name, { check: 'dispatch' });
      // Keep already authored kits and legacy launch contracts usable. A new
      // project without either cannot dispatch workers against a guessed API.
      if (!prepared && needsPreparation(repo, name)) {
        prepared = prepareProject(repo, { name, handoff });
        if (!prepared.digest) throw refusal('runtime_needs_input', `Run prepare ${name} with the missing runtime information before dispatch.`,
          [...prepared.missing, ...prepared.conflicts].map((gap) => ({ ...gap, code: 'runtime_needs_input', kind: 'technical', owner: 'agent', layer: 'kit' })));
      }
      publish(receiptPath(repo, name, spec, 'started.json'), { spec, runtime: prepared?.digest, at: new Date().toISOString() });
    });
  }
  // The spec-level marker owns the route. Each runtime revision gets its
  // own immutable start and receipts, without changing the business export.
  const prepared = changeRuntime(repo, name, { check: 'dispatch' });
  if (prepared) publish(receiptPath(repo, name, spec, 'started.json', prepared.digest),
    { spec, runtime: prepared.digest, contract: prepared.runtime, at: new Date().toISOString() });
  const status = parallelStatus(repo, name, handoff);
  if (status.state === 'runtime_changed' || status.runtime_digest !== prepared?.digest) throw refusal('parallel_runtime_changed', 'Runtime changed during dispatch. Retry parallel start.');
  return { ...status, dispatch: Object.entries(roles).filter(([branch]) => status[branch].state === 'pending').map(([branch, role]) => ({
    role, dispatch_id: digest(JSON.stringify([name, spec, role, ...(prepared ? [prepared.digest] : [])])), skill: branch === 'candidate' ? 'loop-and-implement' : 'write-eval',
    handoff: path.relative(repo, handoff.file), spec,
    ...(prepared ? { runtime_file: prepared.file, runtime_digest: prepared.digest, runtime: prepared.runtime } : {}),
    ...(prepared ? { verification: branch === 'candidate'
      ? 'Optional once runnable: the coordinator can request run verify in the selected environment with a safe input and separate Cloud upload approval. Do not wait for the eval branch.'
      : 'Reuse the launch files from prepare --harness when provided. Author from the frozen runtime without waiting for candidate code or a probe.' } : {}),
    submit: ['parallel', branch === 'candidate' ? 'candidate' : 'seal', name, '--spec', spec, ...(prepared ? ['--runtime', prepared.digest] : [])],
  })) };
}

export function submitParallel(repo, name, branch, { spec, replaces, runtime } = {}) {
  if (!sha.test(spec)) throw refusal('parallel_spec_required', 'Submit with --spec and the Spec digest supplied to this worker.');
  const handoff = currentSpec(repo, name, spec);
  if (!Object.hasOwn(roles, branch) || !parallelActive(repo, name, spec)) throw refusal('parallel_inactive', 'Start both branches for this export with parallel start.');
  const prepared = changeRuntime(repo, name);
  if (runtime !== prepared?.digest || !frozenStart(repo, name, spec, prepared)) {
    throw refusal('parallel_runtime_changed', 'Submit with --runtime and the exact digest from parallel start. Redispatch both roles if the contract changed.');
  }
  if (branch === 'candidate' && prepared) changeRuntime(repo, name, { check: 'candidate' });
  if (branch === 'eval') {
    const evals = validateEval(repo, name);
    if (!evals.ready_for_run || !evals.valid) throw refusal('parallel_eval_incomplete', 'Seal a valid native EDD eval package with runnable checks.', evals.gaps);
  }
  const value = artifact(repo, name, spec, branch);
  if (!value) throw refusal('parallel_artifact_missing', branch === 'candidate' ? 'Git could not pin the candidate contents.' : 'Record the evaluator-reviewed checks and run plan before sealing.');
  const previous = latest(repo, name, spec, branch, runtime);
  if (previous?.digest !== value) {
    if ((previous?.digest ?? null) !== (replaces ?? null)) throw refusal('parallel_revision_changed', 'To publish a revision, pass --replaces with the digest currently recorded for that branch.');
    const revision = (previous?.revision ?? 0) + 1;
    const record = { branch, spec, runtime, revision, digest: value, replaces: previous?.digest ?? null, at: new Date().toISOString() };
    const written = publish(receiptPath(repo, name, spec, `${branch}-${revision}.json`, runtime), record);
    if (written.digest !== value) throw refusal('parallel_revision_changed', 'Another worker published a different revision. Check parallel status before replacing it.');
  }
  return parallelStatus(repo, name, handoff);
}

// The native run calls this after the two authoring workspaces have been
// assembled. No receipt by itself can authorize a run of different bytes.
export function parallelRunInputs(repo, name, expectedSpec) {
  if (!existsSync(path.join(eddDirectory(repo, name), 'parallel'))) return null;
  const handoff = currentSpec(repo, name, expectedSpec);
  if (!parallelActive(repo, name, handoff.id)) return null;
  const status = parallelStatus(repo, name, handoff);
  if (status.state === 'runtime_changed') throw refusal('parallel_runtime_changed', 'Dispatch both roles with parallel start for the new runtime.');
  if (!status.join) throw refusal('parallel_not_ready', `Candidate is ${status.candidate.state} and eval is ${status.eval.state}. Both need current receipts.`);
  return { spec: status.spec, candidate: status.candidate.digest, eval: status.eval.digest, join: status.join,
    ...(status.runtime_digest ? { runtime: status.runtime_digest } : {}) };
}
