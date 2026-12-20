// Formal eval checkpoints. The local index pins the immutable plan, not an
// authorization. Only a live Runner receipt can resolve a submitted attempt.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { digest, localPath, readJSON } from './project.js';
import { readRunIndex } from './records.js';
import { cloudBlocked } from './hosted-job.js';
import { inspectAttempt } from './check-admission.js';
import { runnerQuota } from './instabox.js';

const runId = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
const savedKeys = ['baseline', 'trial', 'attempts', 'case', 'agent', 'model', 'allPackages', 'atStart', 'jobs', 'timeout',
  'modelProvider', 'modelSource', 'modelBaseUrl', 'modelEnv', 'modelName', 'expect', 'withoutEnv'];

// Never persist key material, environment values or permission to spend.
export function checkpointOptions(repo, options) {
  const saved = Object.fromEntries(savedKeys.filter(key => options[key] !== undefined).map(key => [key, options[key]]));
  if (saved.expect) saved.expect = path.relative(repo, path.resolve(repo, saved.expect));
  return saved;
}

export function resumeSource(repo, runs, id) {
  if (typeof id !== 'string' || !runId.test(id)) throw cloudBlocked('checkpoint_invalid');
  const index = readRunIndex(runs);
  if (index.broken.length) throw cloudBlocked('checkpoint_index_damaged');
  const { start, finish } = index.runs.get(id) ?? {};
  if (start?.backend !== 'instabox' || start.checkpoint?.version !== 1 || !start.code?.identity || start.parallel) {
    throw cloudBlocked('checkpoint_unavailable');
  }
  const successor = [...index.runs.values()].find(entry => entry.start?.resumed_from === id);
  if (successor) {
    const error = cloudBlocked('checkpoint_already_resumed');
    error.gaps[0].successor = successor.start.run_id;
    throw error;
  }
  const file = localPath(runs, `${id}/run.json`);
  if (finish) {
    if (!existsSync(file) || digest(readFileSync(file)) !== finish.run_json) throw cloudBlocked('checkpoint_record_changed');
    const record = readJSON(file);
    if (record.execution_status !== 'error' || !record.cloud_pause || record.code_changed_during_run || record.packages_changed_during_run) {
      throw cloudBlocked('checkpoint_not_paused');
    }
  } else if (existsSync(file)) throw cloudBlocked('checkpoint_record_incomplete');
  const saved = checkpointOptions(repo, start.checkpoint.options);
  if (saved.expect) localPath(repo, saved.expect);
  return { start, saved };
}

const pendingPath = (runs, owner, id, n) => localPath(runs, `${owner}/slots/${id}/attempt-${n}`);

export function checkpointAttempt(runs, start, id, n) {
  const slot = start.checkpoint?.cases?.[id]?.slots?.[n - 1];
  if (!slot || !runId.test(slot.run)) throw cloudBlocked('checkpoint_invalid');
  const source = slot.job ? slot.run : start.run_id;
  const dir = localPath(runs, `${source}/${id}/logs/attempt-${n}`);
  if (existsSync(localPath(dir, 'job.json'))) return { dir, slot, source };
  if (!slot.job) {
    const pending = pendingPath(runs, slot.run, id, n);
    if (existsSync(pending) && readFileSync(pending, 'utf8') === start.checkpoint.cases[id].input_sha256) {
      return { slot, pending: true };
    }
  }
  return { slot, missing: true };
}

// Only a positive assertion from the Runner, made before the VM exec boundary,
// can authorize a *proposal* for a replacement. Never retry the replacement.
function compensable(row, slot) {
  return !slot.replacement_for && !slot.job && row.accepted === true && row.status === 'failed'
    && row.failure_stage === 'provision' && row.execution_excluded === true && row.eval_count === 0
    && row.cleanup_verified === true && row.machine_deleted === true && !row.local_model_handoff && !row.remote_model_handoff;
}

export function planResume(runs, start, binding, inputs, attempts, hasProvider, accounted) {
  const frozen = start.checkpoint;
  if (binding !== frozen.binding || JSON.stringify(Object.keys(inputs)) !== JSON.stringify(start.cases)) {
    throw cloudBlocked('checkpoint_input_changed');
  }
  const cases = {}, records = [], seen = new Set();
  for (const id of start.cases) {
    const prior = frozen.cases[id];
    if (!prior || prior.input_sha256 !== inputs[id] || !Array.isArray(prior.slots)
        || prior.slots.length !== attempts[id] || prior.slots.length !== start.attempts[id]) throw cloudBlocked('checkpoint_invalid');
    const slots = [];
    cases[id] = { input_sha256: prior.input_sha256, slots };
    for (let n = 1; n <= prior.slots.length; n++) {
      const { dir, slot, source, pending } = checkpointAttempt(runs, start, id, n);
      const row = pending ? { status: 'not_started' } : dir ? inspectAttempt(dir, true) : { status: 'job_record_missing' };
      const record = { case: id, attempt: n, status: row.status, action: 'blocked' };
      records.push(record);
      if (pending) {
        slots.push(slot);
        record.action = 'start';
        continue;
      }
      if (row.input_sha256 !== prior.input_sha256 || (slot.job && row.job !== slot.job)) {
        record.reason = 'checkpoint_receipt_mismatch';
        continue;
      }
      if (row.vm_failure) record.vm_failure = row.vm_failure;
      if (row.accepted === false && !slot.job && !row.job && !row.local_model_handoff &&
          ['not_accepted', 'self_service_hourly_limit', 'runner_preflight_unavailable'].includes(row.status)) {
        slots.push(slot.replacement_for ? { replacement_for: slot.replacement_for } : {});
        record.action = 'start';
        continue;
      }
      if (!/^[a-f0-9]{32}$/.test(row.job ?? '') || seen.has(row.job)) continue;
      seen.add(row.job);
      record.job = row.job;
      const handoff = row.local_model_handoff === 'accepted' || (row.remote_model_handoff === 'consumed'
        && ['outcome_unknown', 'submitting'].includes(row.local_model_handoff));
      if (row.status === 'complete' && row.accepted && row.result === 'verified_cache' && row.cleanup_verified && row.machine_deleted
          && (!hasProvider || handoff)) {
        slots.push({ run: source, job: row.job, accounted: slot.accounted || accounted(id, n) });
        record.action = 'recover';
      } else if (compensable(row, slot)) {
        slots.push({ replacement_for: row.job });
        record.action = 'replace';
        record.account_start_credited = row.account_start_credited;
      } else if (row.status === 'complete' && hasProvider && !handoff) record.reason = 'model_handoff_unconfirmed';
      else if (row.result || row.error) record.reason = row.result ?? row.error;
    }
  }
  const remaining = records.filter(r => ['start', 'replace'].includes(r.action));
  const blocked = records.some(r => r.action === 'blocked');
  const quota = blocked ? null : runnerQuota(remaining.length);
  const plan = { source: start.run_id, binding, records };
  return { cases, remaining, summary: { ...plan, digest: digest(JSON.stringify(plan)), quota,
    recover: records.filter(r => r.action === 'recover').length, starts: remaining.length,
    replacements: remaining.filter(r => r.action === 'replace').length,
    status: blocked ? 'blocked' : quota.status !== 'ready' ? 'quota_' + quota.status : 'ready' } };
}

// Write pending slots before flushing the start index. Python consumes each
// slot once, just before admission. Absence alone is never proof of a skip.
export function initializeCheckpoint(runs, run, options, binding, inputs, attempts, resume) {
  const cases = resume?.cases ?? Object.fromEntries(Object.entries(inputs).map(([id, input_sha256]) =>
    [id, { input_sha256, slots: Array.from({ length: attempts[id] }, () => ({})) }]));
  for (const [id, item] of Object.entries(cases)) {
    for (const [i, slot] of item.slots.entries()) {
      if (slot.run) continue;
      slot.run = run;
      const file = pendingPath(runs, run, id, i + 1);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, item.input_sha256, { flag: 'wx', mode: 0o600, flush: true });
    }
  }
  return { version: 1, binding, options, cases };
}
