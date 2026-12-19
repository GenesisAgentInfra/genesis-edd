// Cloud Check admission: only public status and input identities may be
// returned to the caller. Never return local account, ticket or job state.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { digest, localPath, readJSON } from './project.js';
import { cloudBlocked } from './hosted-job.js';
import { reviewEval } from './confirm.js';
import { combineReview } from './plan.js';

const numbered = (dir, pattern) => existsSync(dir) ? readdirSync(dir).filter((file) => pattern.test(file)).sort() : [];

// Grouped authoring has an independent assertion review. This is separate
// from testing counterexamples, which can require an actual proof first.
export function reviewStamp(root) {
  const groups = numbered(localPath(root, 'review'), /^\d+\.json$/);
  const briefs = numbered(localPath(root, 'briefs'), /^review-\d+\.md$/);
  if (!groups.length && !briefs.length) return null;
  if (!groups.length || briefs.some((file) => !groups.includes(file.slice(7, -3) + '.json'))) throw cloudBlocked('independent_review_required');
  const names = ['review.json', ...groups.map((file) => `review/${file}`)];
  for (const file of groups) {
    const group = readJSON(localPath(root, `review/${file}`));
    if (!group.review?.inputs) continue;
    const id = group.lines?.[0]?.package;
    if (typeof id !== 'string' || path.basename(id) !== id || id === '..' || id === '.') throw cloudBlocked('independent_review_required');
    names.push(`evals/${id}/parts/${file}`, `evals/${id}/parts/world.json`);
  }
  return digest(JSON.stringify(names.map((name) => [name, digest(readFileSync(localPath(root, name)))])));
}

export function reviewedInputs(repo, name, root) {
  try {
    const stamp = reviewStamp(root);
    if (!stamp) return null;
    const review = reviewEval(repo, name);
    const combined = combineReview(repo, name, review, { inspect: true });
    const delivered = readJSON(localPath(root, 'review.json'));
    if (review.delivery.state === 'ready' && combined.review.origin === 'review' && delivered.review.origin === 'review'
        && isDeepStrictEqual(delivered.lines, combined.lines) && stamp === reviewStamp(root)) return stamp;
  } catch { /* missing, malformed, incomplete or stale independent review */ }
  throw cloudBlocked('independent_review_required');
}

const limit = 'self_service_hourly_limit';
export function submissionState(logs) {
  const entries = [];
  for (const attempt of numbered(logs, /^attempt-\d+$/)) {
    const file = localPath(logs, `${attempt}/job.json`);
    if (!existsSync(file)) continue;
    let row;
    try { row = readJSON(file); } catch { throw cloudBlocked('job_state_invalid'); }
    if (row?.job && ['complete', 'failed', 'blocked'].includes(row.receipt?.stage) && row.receipt.job === row.job) continue;
    if (!row?.job && row?.state === 'rejected' && row.error === limit) continue;
    const input = row?.identity?.input_sha256;
    if (row?.job) throw cloudBlocked('known_job_requires_recovery');
    if (!['outcome_unknown', 'submitting'].includes(row?.state) || typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) throw cloudBlocked('outcome_unknown');
    entries.push({ attempt, input });
  }
  return entries;
}

// A fresh upload approval alone cannot resolve a lost POST. The operator
// must first confirm the specific case, step and input were never accepted.
export function reconciliations(root, cases, confirmed) {
  const entries = [];
  for (const { id } of cases) {
    const dir = localPath(root, `checks/${id}`);
    for (const step of numbered(dir, /./)) {
      if (step === 'check.json') continue;
      for (const { attempt, input } of submissionState(localPath(dir, `${step}/logs`))) {
        entries.push({ case: id, step, attempt, input_sha256: input });
      }
    }
  }
  const expected = entries.map((row) => row.input_sha256);
  if (expected.length !== confirmed.length || new Set(expected).size !== expected.length || new Set(confirmed).size !== confirmed.length || expected.some((id) => !confirmed.includes(id))) {
    throw cloudBlocked('outcome_unknown');
  }
  return entries;
}

export function archiveConfirmed(root, id, step, confirmed) {
  const directory = localPath(root, `checks/${id}/${step}`);
  const unresolved = submissionState(localPath(directory, 'logs'));
  if (!unresolved.length) return false;
  if (!unresolved.every(({ attempt, input }) => confirmed.some((row) => row.case === id && row.step === step
      && row.attempt === attempt && row.input_sha256 === input))) throw cloudBlocked('outcome_unknown');
  const archive = localPath(root, 'checks/.reconciled');
  mkdirSync(archive, { recursive: true, mode: 0o700 });
  renameSync(directory, path.join(mkdtempSync(path.join(archive, `${id}-`)), step));
  return true;
}

export function interruption(call) {
  try {
    if (submissionState(call.logs).length) return 'outcome_unknown';
    for (let i = 1; i <= call.attempts; i++) {
      const file = localPath(call.logs, `attempt-${i}/job.json`);
      if (!existsSync(file)) continue;
      const row = readJSON(file);
      if (!row.job && row.state === 'rejected' && row.error === limit) return limit;
    }
  } catch (error) { return error.code && error.status === 'blocked' ? error.code : 'job_state_invalid'; }
  return null;
}

export function missingJobReason(logs) {
  const file = localPath(logs, 'preflight.json');
  if (existsSync(file)) {
    const record = readJSON(file);
    if (record.stage === 'health' && record.error === 'runner_preflight_unavailable') return record.error;
  }
  return 'job_record_missing';
}

// Official eval jobs have a durable receipt per attempt. Do not infer a
// submission, a charge or a business failure from a missing worker result.
export function evalInterruption(call, ended, checkModel) {
  try {
    for (let i = 1; i <= call.attempts; i++) {
      const file = localPath(call.logs, `attempt-${i}/job.json`);
      if (!existsSync(file)) return i === 1 ? missingJobReason(call.logs) : 'job_record_missing';
      const row = readJSON(file);
      if (!row?.job) return row?.state === 'rejected' && row.error === limit ? limit : 'outcome_unknown';
      if (row.error === 'status_unavailable') return 'status_unavailable';
      if (row.receipt?.job !== row.job || !['blocked', 'failed', 'complete'].includes(row.receipt.stage)) {
        return 'known_job_requires_recovery';
      }
      if (checkModel) {
        const marker = localPath(call.logs, `attempt-${i}/model-key.json`);
        const state = existsSync(marker) ? readJSON(marker).state : null;
        if (state === 'submitting' || state === 'outcome_unknown') return 'model_handoff_unknown';
        if (state !== 'accepted') return 'model_handoff_incomplete';
      }
      if (row.receipt.stage !== 'complete') return row.receipt.stage === 'blocked' ? 'remote_job_blocked' : 'remote_job_failed';
      if (row.error) return 'result_unavailable';
    }
    if (ended.status !== 0 || ended.timed_out) return 'cloud_client_error';
  } catch (error) { return error.code && error.status === 'blocked' ? error.code : 'job_state_invalid'; }
  return null;
}

export function paused(reason, quota) {
  const next = reason === limit ? (quota?.status === 'split' ? 'Split the batch with --case and preview each smaller selection.'
    : 'Wait for quota, then preview remaining proofs without --case and approve the new plan. No automatic retry.')
    : reason === 'cloud_quota_unavailable' ? 'Check Cloud login and runner quota support. Preview again before uploading.'
      : reason === 'upload_plan_changed' ? 'Finish independent review, sync and validate again, then preview a new plan.'
        : 'Stop. Reconcile saved job records with the runner before any new upload. Never retry an unknown POST.';
  return { status: 'paused', passed: false, reason, ...(quota ? { quota } : {}), next };
}
