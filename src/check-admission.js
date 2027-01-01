// Cloud Check admission: only public status and input identities may be
// returned to the caller. Never return local account, ticket or job state.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ROOT, digest, localPath, readJSON } from './project.js';
import { spawnPython } from './python.js';
import { cloudBlocked } from './hosted-job.js';
import { reviewEval } from './confirm.js';
import { combineReview, REVIEW_SCOPE_HINT } from './plan.js';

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
  } catch (error) {
    // Only report a static remediation. Review contents and file paths are local.
    if (error?.code === 'review_scope_required') {
      const blocked = cloudBlocked('independent_review_required');
      blocked.message += ` ${REVIEW_SCOPE_HINT}`;
      blocked.gaps[0].message = blocked.message;
      throw blocked;
    }
  }
  throw cloudBlocked('independent_review_required');
}

const limit = 'self_service_hourly_limit';
const refused = new Set([limit, 'runner_preflight_unavailable', 'not_accepted']);
const cliInputFailureCodes = new Set(['cli_input_state_missing', 'cli_input_after_seal', 'cli_input_transport_broken',
  'cli_input_sequence_invalid', 'cli_input_slack_parent_missing', 'cli_input_slack_parent_ambiguous',
  'cli_input_slack_parent_invalid']);

export function inspectAttempt(dir, recover = false) {
  const result = spawnPython(['-I', '-B', path.join(ROOT, 'src/hosted_client.py'), '--reconcile-attempt', dir,
    recover ? 'recover' : 'inspect'], { encoding: 'utf8', timeout: recover ? 240000 : 60000, maxBuffer: 8192 });
  try {
    if (result.status === 0) {
      const row = JSON.parse(result.stdout);
      if (typeof row?.status === 'string') return row;
    }
  } catch { /* interrupted local reader */ }
  return { status: 'reconciliation_unavailable' };
}

export function submissionState(logs, includeKnown = false) {
  const attempts = [];
  for (const attempt of numbered(logs, /^attempt-\d+$/)) {
    const file = localPath(logs, `${attempt}/job.json`);
    if (!existsSync(file)) continue;
    let row;
    try { row = readJSON(file); } catch { throw cloudBlocked('job_state_invalid'); }
    const stage = row?.job && row.receipt?.job === row.job ? row.receipt.stage : null;
    if (stage === 'failed' || stage === 'blocked') continue;
    if (!row?.job && row?.state === 'rejected' && refused.has(row.error)) continue;
    // Cloud completion precedes GET /result. Older clients left no error on
    // download failure. A rejected artifact, however, is a failed proof.
    let reason;
    if (stage === 'complete') {
      if (row.error && !['result_unavailable', 'status_unavailable'].includes(row.error)) continue;
      if (row.error) reason = row.error;
      else if (!existsSync(localPath(logs, `${attempt}/result.tgz`))
          && !existsSync(localPath(path.dirname(logs), `cloud-${attempt.slice(8)}.tgz`))) reason = 'result_unavailable';
    }
    attempts.push({ attempt, row, stage, reason });
  }
  // A stability worker replays all attempts in order. Bind its cached first
  // result too when the second job was interrupted, at zero new starts.
  const recoverStep = attempts.some(({ row, stage, reason }) => reason || (row?.job && stage !== 'complete'));
  const entries = [];
  for (const { attempt, row, stage, reason } of attempts) {
    if (stage === 'complete' && !recoverStep) continue;
    const input = row?.identity?.input_sha256;
    if (row?.job && !includeKnown) throw cloudBlocked('known_job_requires_recovery');
    if ((!row?.job && !['outcome_unknown', 'submitting'].includes(row?.state)) || typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) throw cloudBlocked('outcome_unknown');
    entries.push({ attempt, input, known: row?.job, guarded: row?.idempotency_key?.startsWith('g1.'), reason });
  }
  return entries;
}

// A preview only reads remote admission. Freeze its disposition in the plan
// and repeat the lookup before execution. A missing row never grants a retry.
export function reconciliations(root, cases, confirmed, pending, beforeLookup) {
  const entries = [], recovering = [], manual = [];
  for (const { id } of cases) {
    const dir = localPath(root, `checks/${id}`);
    for (const step of numbered(dir, /./)) {
      if (step === 'check.json') continue;
      const logs = localPath(dir, `${step}/logs`);
      for (const { attempt, input, known, guarded } of submissionState(logs, !!pending)) {
        const entry = { case: id, step, attempt, input_sha256: input };
        if (pending) beforeLookup?.();
        const report = pending ? inspectAttempt(localPath(logs, attempt)) : null;
        if (report?.input_sha256 === input && report.accepted === true && /^[0-9a-f]{32}$/.test(report.job)) {
          const plan = pending.get(id);
          const fixture = plan.toRun.find(f => f.name === step);
          const count = step === '_probe' ? Number(plan.probe) : fixture ? plan.attempts(fixture) : 0;
          if ((known && known !== report.job) || !Number.isSafeInteger(count)
              || !/^attempt-[1-9]\d*$/.test(attempt) || Number(attempt.slice(8)) > count
              || !['complete', 'queued', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve', 'download', 'cleanup'].includes(report.status)) {
            throw cloudBlocked('known_job_requires_recovery');
          }
          recovering.push({ ...entry, job: report.job });
          continue;
        }
        if (known || report?.job) throw cloudBlocked('known_job_requires_recovery');
        if (report?.status === 'not_accepted' && report.accepted === false && report.input_sha256 === input) {
          entries.push({ ...entry, source: 'cloud' });
          continue;
        }
        if (guarded) throw cloudBlocked(report?.status === 'admission_pending' ? 'admission_pending' : 'outcome_unknown');
        manual.push(input);
        entries.push(entry);
      }
    }
  }
  if (manual.length !== confirmed.length || new Set(manual).size !== manual.length || new Set(confirmed).size !== confirmed.length || manual.some(id => !confirmed.includes(id))) {
    throw cloudBlocked('outcome_unknown');
  }
  // Never rename a step out from under a job that still needs to be read.
  if (entries.some(e => recovering.some(r => r.case === e.case && r.step === e.step))) throw cloudBlocked('known_job_requires_recovery');
  return { entries, recovering };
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
    const pending = submissionState(call.logs, true);
    const interrupted = pending.find(entry => entry.reason);
    if (interrupted) return interrupted.reason;
    if (pending.length) return pending.some(entry => entry.known) ? 'known_job_requires_recovery' : 'outcome_unknown';
    for (let i = 1; i <= call.attempts; i++) {
      const file = localPath(call.logs, `attempt-${i}/job.json`);
      if (!existsSync(file)) continue;
      const row = readJSON(file);
      if (!row.job && row.state === 'rejected' && refused.has(row.error)) return row.error;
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
export function evalInterruption(call, ended, checkModel, details = {}) {
  try {
    for (let i = 1; i <= call.attempts; i++) {
      const file = localPath(call.logs, `attempt-${i}/job.json`);
      if (!existsSync(file)) return i === 1 ? missingJobReason(call.logs) : 'job_record_missing';
      const row = readJSON(file);
      if (!row?.job) return row?.state === 'rejected' && refused.has(row.error) ? row.error : 'outcome_unknown';
      if (row.error === 'status_unavailable') return 'status_unavailable';
      if (row.receipt?.job !== row.job || !['blocked', 'failed', 'complete'].includes(row.receipt.stage)) {
        return 'known_job_requires_recovery';
      }
      const vm = row.receipt.vm_failure;
      if (row.receipt.stage !== 'complete' && vm && ['package', 'runtime_setup', 'prepare_twins', 'configure_agent',
        'model_setup', 'harbor_run', 'cli_input', 'seal_evidence', 'verify_proof'].includes(vm.step)) {
        details.vm_step = vm.step;
        if (typeof vm.code === 'string' && (/^compose_[a-z_]+$/.test(vm.code) || cliInputFailureCodes.has(vm.code))) {
          details.vm_failure_code = vm.code;
        }
        for (const key of ['input_record', 'expected_input_record', 'input_record_count']) {
          if (Number.isInteger(vm[key]) && vm[key] >= 0 && vm[key] <= 100000) details[key] = vm[key];
        }
        if (Number.isInteger(vm.harbor_exit) && vm.harbor_exit >= 0 && vm.harbor_exit <= 100000) details.harbor_exit = vm.harbor_exit;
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
        : 'Preserve the check directory. Run --plan-upload again to reconcile automatically before any new upload.';
  return { status: 'paused', passed: false, reason, ...(quota ? { quota } : {}), next };
}
