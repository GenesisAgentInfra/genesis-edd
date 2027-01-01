// The host coding agent supplies one reviewed proposal per invocation. Only
// a successful Runner probe promotes it into the project's reusable kit.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { changeEnvironment } from './change-environment.js';
import { requireSpec } from './eval.js';
import { applicationSnapshot, digest, localPath, readJSON } from './project.js';
import { prepareProject, saveRuntimeRecord } from './prepare.js';
import { beginAttempt, feedback, instructions, maxAttempts, parseAgentJSON, proposalFor } from './runtime-agent.js';
import { mapContextFromHandoff } from './map-context.js';
import { inspectRuntime } from './runtime-inspect.js';
import { runtimeProblem } from './runtime-harness.js';
import { recordVerification, verifyEnvironment } from './runtime-receipt.js';
import { currentProbeSeeds, probeSeeds } from './probe-seeds.js';
import { ignoreRecords, runRuntimeTasks } from './run.js';

const stateFile = (repo, name) => localPath(repo, `.genesis/edd/${name}/verification/agent.json`);
const format = 'genesis.runtime-agent/1';
function readState(repo, name, spec) {
  const file = stateFile(repo, name);
  if (!existsSync(file)) return null;
  const row = readJSON(file);
  if (row.format !== format || !Array.isArray(row.history) || row.history.length > maxAttempts ||
      row.history.some((item) => !item?.guard || !Array.isArray(item.required))) throw runtimeProblem('agent_state_invalid', 'Review the local verification history.');
  return row.spec === spec ? row : null;
}

export function inspectProject(repo, name) {
  const handoff = name ? requireSpec(repo, name) : undefined;
  const context = inspectRuntime(repo, { name, handoff, project: true });
  const state = name && readState(repo, name, handoff.id);
  return { ...context, ...(handoff ? { map_context: mapContextFromHandoff(handoff) } : {}), instructions, maxAttempts,
    ...(state && state.candidate === applicationSnapshot(repo).digest ? { previousVerification: state.history } : {}) };
}

function readProposal(repo, file) {
  const source = localPath(repo, file);
  if (!source.startsWith(path.join(repo, '.genesis') + path.sep)) {
    throw runtimeProblem('agent_proposal_invalid', 'Keep proposals under .genesis/ so repairs never modify the candidate.');
  }
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.size > 65536) throw runtimeProblem('agent_proposal_invalid', 'Provide a regular JSON proposal file up to 64 KiB.');
  return parseAgentJSON(readFileSync(source, 'utf8'));
}

export function hostProposal(repo, name, file, { verify = false, env, authorizeUpload, timeout, allowEnv, harness, refresh, seedFile, planUpload, approvedPlan } = {}) {
  const handoff = requireSpec(repo, name);
  const proposal = readProposal(repo, file);
  const review = proposalFor(inspectRuntime(repo, { name, handoff }), proposal);
  if (review.status) return review;
  const analysis = { evidence: review.evidence, analysis: review.analysis };
  const options = { name, handoff, proposal: review.declaration, candidate: verify, harness: verify ? !refresh : harness, refresh };
  // A proposal has no authority to update the project, even if --dry-run was omitted.
  if (!verify) return { ...prepareProject(repo, { ...options, dryRun: true }), ...analysis };
  env ??= changeEnvironment(repo, name);
  verifyEnvironment(env, authorizeUpload, allowEnv, planUpload, approvedPlan);
  const prepared = prepareProject(repo, { ...options, dryRun: true });
  if (!prepared.digest) return prepared;
  if (prepared.refresh?.conflicts.length) throw runtimeProblem('runtime_harness_changed', 'Resolve the conflicts in the refresh preview first.');
  const candidate = applicationSnapshot(repo).digest;
  if (!candidate) throw runtimeProblem('runtime_candidate_missing', 'Verify requires a readable Git candidate.');
  if (!review.probe) throw runtimeProblem('runtime_input_required', 'Supply a safe synthetic probe in the proposal.');
  const spec = handoff.id;
  const seeds = probeSeeds(repo, seedFile, prepared.runtime);
  const receipt = { mode: 'verify', change: name, spec, candidate, env, runtime_digest: prepared.digest,
    input_file: path.relative(repo, localPath(repo, file)), input_kind: 'proposal', input_digest: digest(review.probe),
    ...(seeds.metadata ? { probe_seeds: seeds.metadata } : {}) };
  const task = { name, timeout, allowEnv, env, authorizeUpload, receipt, probe: review.probe, disposable: true,
    planUpload, approvedPlan };
  const attempt = () => {
    const previous = readState(repo, name, spec);
    const history = previous?.candidate === candidate ? previous.history : [];
    return { history, current: beginAttempt(history, prepared, review.probe, seeds.metadata?.digest) };
  };
  if (planUpload) {
    attempt(); // Check the same guard and budget without consuming an attempt.
    return runRuntimeTasks(repo, prepared, task);
  }
  const state = stateFile(repo, name);
  mkdirSync(path.dirname(state), { recursive: true });
  ignoreRecords(repo, true);
  const lock = `${state}.lock`;
  try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
  catch { throw runtimeProblem('agent_busy', 'Check for an active proposal verification before retrying.'); }
  try {
    const { history, current } = attempt();
    const save = (entry) => saveRuntimeRecord(state, { format, spec, candidate, history: [...history, entry] });
    const record = (outcome) => recordVerification(repo, name, { ...receipt, ...outcome });
    let started = false;
    let outcome = runRuntimeTasks(repo, prepared, { ...task,
      beforeRun() { started = true; save(current); record({ status: 'blocked', stage: 'incomplete', execution_status: 'blocked' }); } });
    if (outcome.status === 'verified') {
      const preview = prepareProject(repo, { ...options, dryRun: true });
      if (requireSpec(repo, name).id !== spec || applicationSnapshot(repo).digest !== candidate ||
          JSON.stringify(readProposal(repo, file)) !== JSON.stringify(proposal) || preview.digest !== prepared.digest ||
          preview.harness_digest !== outcome.harness_digest || !currentProbeSeeds(repo, prepared.runtime, receipt)) {
        outcome = { status: 'blocked', stage: 'stale', execution_status: 'blocked' };
      } else prepareProject(repo, options);
    }
    // beginAttempt reserves the next number for validation. Only beforeRun
    // commits it. A local blocker must report the existing history unchanged.
    const entry = started ? feedback(current, outcome) : {
      ...current, attempt: null, stage: outcome.stage, remaining: maxAttempts - history.length,
      ...(outcome.hint ? { hint: outcome.hint } : {}),
      ...(outcome.submitted === false ? { resume: 'No attempt used. `retry` only controls proposal changes. After sign-in, obtain fresh upload approval to run the same configuration.' } : {}),
    };
    if (started) save(entry);
    return { ...record(outcome), feedback: { ...entry, started, attempts_used: history.length + Number(started) }, ...analysis };
  } finally { rmSync(lock, { force: true }); }
}
