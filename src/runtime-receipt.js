// Runner verification is provisional. Never write a package proof,
// a business verdict or the probe's input and output into the run ledger.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applicationSnapshot, digest, localPath, readJSON } from './project.js';
import { changeRuntime, saveRuntimeRecord } from './prepare.js';
import { checkHarness, runtimeHarness, runtimeProblem } from './runtime-harness.js';
import { recordedModel } from './runtime-contract.js';
import { currentProbeSeeds } from './probe-seeds.js';
import { inspectCloudResult, validateCloudReceipt } from './hosted-job.js';

const format = 'genesis.runtime-verification/1';
const recordFile = (repo, name) => localPath(repo, `.genesis/edd/${name}/verification/latest.json`);
export const deferReasons = ['needs-standins', 'no-safe-input', 'custom-runtime'];

// The model is an isolated runtime dependency, not a Twin. It participates
// in probe receipts only when its own independent observation is enabled.
export function probeServices(harness, runtime) {
  const ids = harness.standins.map(({ name }) => name);
  if (recordedModel(runtime)) ids.push('edd-model');
  return ids;
}

// Recompute this summary from checked states, not cached coverage claims.
export function probeCoverage(runtime, services = {}) {
  const unobserved = Object.keys(services).filter((id) => services[id] !== 'observed');
  const notRecorded = runtime.dependencies?.some((dep) => dep.kind === 'model') && !recordedModel(runtime);
  if (notRecorded) unobserved.push('edd-model');
  return unobserved.length ? { unobserved } : {};
}

export function verifyEnvironment(env, authorizeUpload, allowEnv, planUpload, approvedPlan) {
  if ((planUpload || approvedPlan !== undefined) && env !== 'instabox' || planUpload && (authorizeUpload || approvedPlan !== undefined)) {
    throw runtimeProblem('runtime_plan_invalid', 'Use --plan-upload for a read-only Cloud preview. Supply --approved-plan and --authorize-upload only when submitting.');
  }
  if (!['docker', 'instabox'].includes(env)) throw runtimeProblem('runtime_environment_required',
    'Select Genesis Cloud (--env instabox) or explicitly choose local Docker (--env docker).');
  if (env === 'instabox') {
    if (!planUpload && authorizeUpload !== true) throw runtimeProblem('upload_not_authorized',
      'Review the application build context, launch kit and synthetic request. Obtain upload approval before adding --authorize-upload.');
    if (allowEnv !== undefined) throw runtimeProblem('cloud_host_env_unsupported', 'Cloud probes cannot forward host environment variables.');
  } else if (authorizeUpload) throw runtimeProblem('runtime_environment_required', 'Upload approval only applies to Genesis Cloud.');
}

// Bind the VM's technical receipt to this change, not just to the fact that
// some Harbor task ran successfully. The exact service bindings and submitted
// archive digest are independently checked against the job and VM identities.
export function runtimeProof({ change, spec, candidate, runtime_digest, harness_digest, input_digest, probe_seeds }) {
  return { kind: 'runtime_probe', context_sha256: digest(JSON.stringify([
    change, spec, candidate, runtime_digest, harness_digest, input_digest,
    ...(probe_seeds ? [probe_seeds.digest] : []),
  ])).slice(7) };
}

// Keep a lookup handle for a blocked or interrupted probe. The disposable
// task and potentially sensitive provider messages are not diagnostics.
export function probeJob(call) {
  try {
    const { job, state } = readJSON(localPath(call.logs, 'attempt-1/job.json'));
    if (typeof job === 'string' && /^[a-f0-9]{32}$/.test(job) &&
        ['accepted', 'queued', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve',
          'download', 'cleanup', 'complete', 'failed', 'blocked'].includes(state)) return { job, state };
  } catch { /* No acknowledged Cloud job. */ }
  return undefined;
}

// Persist only the bound artifact and public receipt fields. No runner ticket,
// local job scope, probe text or raw log is copied into latest.json.
export function saveProbeEvidence(repo, name, call, checks, services = {}) {
  const folder = path.join(call.logs, 'attempt-1');
  const state = readJSON(localPath(folder, 'job.json'));
  if (state.state !== 'complete') throw new Error('Incomplete Cloud probe.');
  const { input_sha256, service_bindings } = state.identity;
  const identity = { mode: 'eval', source: 'cloud', runtime: 'instabox', job: state.job, input_sha256, service_bindings };
  const { audit, ...status } = readJSON(localPath(folder, 'receipt.json'));
  const data = readFileSync(localPath(folder, 'result.tgz'));
  inspectCloudResult(data, { ...status, audit }, identity, call.proof, checks, services);
  const receipt = { ...identity, stage: 'complete', audit: Object.fromEntries([
    'result_sha256', 'vm_receipt_sha256', 'receipt_path', 'cleanup_verified', 'machine_deleted', 'eval_count', 'runtime_ready', 'execution',
  ].map((key) => [key, audit[key]])) };
  const file = `.genesis/edd/${name}/verification/cloud/${state.job}.tgz`;
  const output = localPath(repo, file);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, data, { flag: 'wx', mode: 0o600 });
  return { cloud_identity: identity, cloud_receipt: receipt, cloud_result_file: file };
}

export function probeInput(repo, file, kind) {
  if (!file) throw runtimeProblem('runtime_input_required', 'Provide --input FILE: one safe synthetic JSON request, not a business assertion.');
  const source = localPath(repo, file);
  try {
    const info = lstatSync(source);
    if (info.isFile() && info.size <= 65536) {
      const text = readFileSync(source, 'utf8');
      const data = JSON.parse(text);
      if (kind === 'proposal') {
        if (!Object.hasOwn(data, 'probe')) throw new Error();
        return JSON.stringify(data.probe);
      }
      // A literal newline in a JSON string is invalid. Fold layout only,
      // without rounding large identifiers through JS numbers.
      return text.trim().replace(/[\r\n]/g, ' ');
    }
  } catch { /* Never quote input bytes in a diagnostic. */ }
  throw runtimeProblem('runtime_input_invalid', 'Expected one valid JSON request in a regular project file of at most 64 KiB.');
}

export function recordVerification(repo, name, result) {
  // A local Cloud access check reports its own blocker to the caller, but
  // cannot supersede the last probe's evidence or count as a new probe.
  if (result.submitted === false) return result;
  saveRuntimeRecord(recordFile(repo, name), { format, ...result, at: new Date().toISOString() });
  return result;
}

// Check proves the disposable Cloud environment and requested synthetic service
// setup. It does not run the application probe required by the authoring gate.
// Re-read the downloaded artifact; a cached boolean never becomes evidence.
export function cloudVerificationStatus(receipt, expected, result) {
  try {
    const checked = validateCloudReceipt(receipt, expected);
    if (checked.status === 'complete' && checked.mode === 'check' && result instanceof Uint8Array) {
      inspectCloudResult(result, receipt, expected);
      return { status: 'checked', execution_status: 'complete', mode: 'check',
        runtime_ready: true, eval_eligible: false, application_verified: false };
    }
    return { status: 'blocked', stage: checked.status === 'blocked' ? 'cloud_blocked' : 'cloud_runtime_check_required',
      execution_status: 'blocked', mode: checked.mode, runtime_ready: false, eval_eligible: false };
  } catch (error) {
    return { status: 'blocked', stage: error.code ?? 'cloud_receipt_invalid', execution_status: 'blocked', runtime_ready: false };
  }
}

// A receipt is a local pre-authoring aid. It is neither a fixture proof nor
// a business run. A failed retry supersedes an earlier successful attempt.
export function verificationStatus(repo, name, spec, prepared, candidate, proofProvider) {
  if (!prepared) return null;
  const file = recordFile(repo, name);
  if (!existsSync(file)) return { status: 'pending' };
  try {
    const row = readJSON(file);
    if (row.format !== format || row.spec !== spec || row.runtime_digest !== prepared.digest) return { status: 'stale' };
    if (row.status === 'deferred' && deferReasons.includes(row.reason)) return { status: 'deferred', reason: row.reason };
    if (!row.candidate || row.candidate !== (candidate ?? applicationSnapshot(repo).digest)) return { status: 'stale' };
    if (row.status === 'blocked') return { status: 'blocked', stage: row.stage };
    const cloud = ['cloud', 'instabox'].includes(row.env);
    if (row.status === 'verified' && proofProvider && (cloud ? 'instabox' : row.env) !== proofProvider) return { status: 'stale' };
    if (cloud && row.status !== 'verified') {
      let result;
      if (row.cloud_result_file) {
        try {
          const artifact = localPath(repo, row.cloud_result_file);
          const info = lstatSync(artifact);
          if (info.isFile() && !info.isSymbolicLink() && info.size <= 128 * 1024 * 1024) result = readFileSync(artifact);
        } catch { /* Missing or unsafe evidence remains blocked below. */ }
      }
      return cloudVerificationStatus(row.cloud_receipt, row.cloud_identity, result);
    }
    const current = changeRuntime(repo, name, { check: 'candidate' });
    if (!currentProbeSeeds(repo, current.runtime, row)) return { status: 'stale' };
    const harness = runtimeHarness(repo, current);
    checkHarness(repo, harness);
    if (row.status === 'verified' && (cloud || row.env === 'docker') && row.harness_digest === harness.digest
        && row.input_digest === digest(probeInput(repo, row.input_file, row.input_kind))) {
      const ids = probeServices(harness, current.runtime);
      const services = Object.fromEntries(ids.map((name) => [name, row.services?.[name]]));
      if (Object.values(services).every((state) => ['ready', 'observed'].includes(state))) {
        if (cloud) {
          const file = `.genesis/edd/${name}/verification/cloud/${row.cloud_identity?.job}.tgz`;
          if (row.cloud_result_file !== file || row.execution_status !== 'completed') return { status: 'stale' };
          const artifact = localPath(repo, file);
          const info = lstatSync(artifact);
          if (!info.isFile() || info.size > 128 * 1024 * 1024) return { status: 'stale' };
          const checks = ['start', 'reply', ...(current.runtime.probeChecks ? ['shape'] : []),
            ...ids.map((name) => `service-${name}`)];
          inspectCloudResult(readFileSync(artifact), row.cloud_receipt, row.cloud_identity, runtimeProof({ ...row, change: name }), checks, services);
        }
        if (current.runtime.probeChecks?.observed?.some((id) => services[id] !== 'observed')) return { status: 'stale' };
        return { status: 'verified', ...(cloud ? { env: 'instabox', application_verified: true } : {}), ...(ids.length ? { services } : {}),
          ...probeCoverage(current.runtime, services) };
      }
    }
  } catch { /* An unreadable record or changed input cannot authorize authoring. */ }
  return { status: 'stale' };
}
