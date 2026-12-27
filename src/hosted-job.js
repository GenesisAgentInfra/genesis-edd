import { pythonCommand, pythonEnvironment } from './python.js';
// Public Cloud protocol checks. A cached receipt never authorizes another upload.
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const cloudModes = Object.freeze(['verify', 'check', 'eval']);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hex = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bindingKeys = ['kind', 'service_version', 'capability_sha256', 'routes_sha256'];
const identityKeys = ['job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings'];

export function cloudBlocked(code) {
  let message = `Cloud execution blocked: ${code}.`;
  if (code === 'twin_kit_required') message += ' Review the launch command and recorder. Supply --kit DIR and, for Eval, --agent module:Class.';
  if (code === 'upload_plan_required' || code === 'upload_plan_changed') {
    message += ' Preview with --plan-upload. After approval replace it with --approved-plan <plan.digest> --authorize-upload.';
  }
  return Object.assign(new Error(message), { code, status: 'blocked',
    gaps: [{ code, kind: 'technical', owner: 'agent', layer: 'cloud', message }] });
}

export function cloudServiceBindings(value, services = Object.keys(value ?? {})) {
  if (!object(value) || !Array.isArray(services) || services.some((name) => typeof name !== 'string') ||
      !isDeepStrictEqual(Object.keys(value).sort(), [...new Set(services)].sort())) throw cloudBlocked('binding_incomplete');
  for (const [name, row] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) || !object(row) ||
        !isDeepStrictEqual(Object.keys(row).sort(), [...bindingKeys].sort()) ||
        !['native', 'twin'].includes(row.kind) || typeof row.service_version !== 'string' ||
        !row.service_version.length || !hex(row.capability_sha256) || !hex(row.routes_sha256)) {
      throw cloudBlocked('binding_incomplete');
    }
  }
  return Object.fromEntries(Object.keys(value).sort().map((name) => [name,
    Object.fromEntries([...bindingKeys].sort().map((key) => [key, value[name][key]]))]));
}

// Header names and binding shape follow the shared v1 protocol. The caller must
// pass the user's current upload decision; a prior job or catalog cannot grant it.
export function cloudJobOptions(options = {}, services) {
  if (!object(options) || Object.hasOwn(options, 'proof')) throw cloudBlocked('metadata_invalid');
  const { mode = 'eval', source = 'cloud', runtime = 'instabox',
    service_bindings = {}, upload_authorized = false } = options;
  if (!cloudModes.includes(mode)) throw cloudBlocked('unsupported_mode');
  if (source !== 'cloud') throw cloudBlocked('unsupported_source');
  if (runtime !== 'instabox') throw cloudBlocked('unsupported_runtime');
  if (upload_authorized !== true) throw cloudBlocked('upload_not_authorized');
  return { mode, source, runtime, service_bindings: cloudServiceBindings(service_bindings, services), upload_authorized: true };
}

// Part of the hashed eval input, not a fourth mode or a Cloud header. A
// single-step fixture still supplies steps: []; a patch never supplies it.
export function cloudProof(value, mode) {
  if (mode !== 'eval') throw cloudBlocked('unsupported_cloud_configuration');
  if (!object(value) || !['runtime_probe', 'package_probe', 'package_patch', 'package_fixture'].includes(value.kind)
      || !hex(value.context_sha256)) throw cloudBlocked('proof_invalid');
  const proof = { kind: value.kind, context_sha256: value.context_sha256 };
  if (value.kind === 'package_patch' || value.kind === 'package_fixture') {
    if (typeof value.fixture !== 'string' || !value.fixture.length) throw cloudBlocked('proof_invalid');
    proof.fixture = value.fixture;
  }
  if (value.kind === 'package_fixture') {
    if (!Array.isArray(value.steps) || value.steps.some((step) => typeof step !== 'string' || !step.length)) {
      throw cloudBlocked('proof_invalid');
    }
    proof.steps = [...value.steps];
  }
  if (!isDeepStrictEqual(value, proof)) throw cloudBlocked('proof_invalid');
  return proof;
}

export function cloudJobHeaders(options, idempotencyKey) {
  const row = cloudJobOptions(options);
  if (typeof idempotencyKey !== 'string' || !/^[!-~]{16,200}$/.test(idempotencyKey)) throw cloudBlocked('idempotency_invalid');
  return { 'X-Genesis-Mode': row.mode, 'X-Genesis-Source': row.source, 'X-Genesis-Runtime': row.runtime,
    'X-Genesis-Service-Bindings': JSON.stringify(row.service_bindings), 'Idempotency-Key': idempotencyKey };
}

// A status cannot prove execution. Check/Eval require the downloaded artifact
// and its independent VM receipt, inspected with inspectCloudResult below.
export function validateCloudReceipt(receipt, expected, { requireResult = false } = {}) {
  if (!object(expected) || !/^[a-f0-9]{32}$/.test(expected.job ?? '') || !hex(expected.input_sha256)) throw cloudBlocked('receipt_identity_invalid');
  cloudJobOptions({ ...expected, upload_authorized: true });
  if (!object(receipt) || identityKeys.some((key) => !Object.hasOwn(receipt, key) || !isDeepStrictEqual(receipt[key], expected[key]))) {
    throw cloudBlocked('receipt_binding_mismatch');
  }
  if (!['queued', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve', 'download', 'cleanup', 'complete', 'failed', 'blocked'].includes(receipt.stage)) {
    throw cloudBlocked('unsupported_job_status');
  }
  if (Object.hasOwn(receipt, 'audit') && !object(receipt.audit)) throw cloudBlocked('receipt_invalid');
  if (receipt.audit && identityKeys.some((key) => Object.hasOwn(receipt.audit, key) &&
      !isDeepStrictEqual(receipt.audit[key], expected[key]))) throw cloudBlocked('receipt_binding_mismatch');
  if (requireResult && (!['check', 'eval'].includes(receipt.mode) || receipt.stage !== 'complete' || !hex(receipt.audit?.result_sha256))) throw cloudBlocked('result_receipt_missing');
  return { status: receipt.stage, mode: receipt.mode, eval_eligible: false, runtime_ready: false };
}

// Inspect bytes, never execute archive content. The stdlib-only reader checks
// traversal/duplicates/limits, exact gzip digest and all six VM identity fields.
// Only a caller accepting a successful runtime probe supplies verifiedChecks;
// ordinary downloads must also preserve unsuccessful trials for readCase.
export function inspectCloudResult(data, receipt, expected, proof, verifiedChecks, serviceStates) {
  validateCloudReceipt(receipt, expected, { requireResult: true });
  if (!(data instanceof Uint8Array) || data.byteLength > 128 * 1024 * 1024) throw cloudBlocked('invalid_job_result');
  const args = [];
  if (proof !== undefined) args.push(JSON.stringify(cloudProof(proof, expected.mode)));
  if (verifiedChecks !== undefined) {
    if (proof?.kind !== 'runtime_probe' || !Array.isArray(verifiedChecks)) throw cloudBlocked('proof_invalid');
    args.push(JSON.stringify(verifiedChecks));
  }
  if (serviceStates !== undefined) {
    if (!verifiedChecks || !object(serviceStates)) throw cloudBlocked('proof_invalid');
    args.push(JSON.stringify(serviceStates));
  }
  try {
    const [command, ...flags] = pythonCommand();
    return JSON.parse(execFileSync(command, [...flags, '-I', '-B', fileURLToPath(new URL('./hosted_client.py', import.meta.url)),
      '--inspect-result', JSON.stringify(receipt), JSON.stringify(expected), ...args],
    { input: data, encoding: 'utf8', maxBuffer: 128 * 1024, timeout: 30_000, env: pythonEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] }));
  } catch { throw cloudBlocked('vm_receipt_invalid'); }
}
