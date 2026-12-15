// Runner verification is local and provisional. Never write a package proof,
// a business verdict or the probe's input and output into the run ledger.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { applicationSnapshot, digest, localPath, readJSON } from './project.js';
import { changeRuntime, saveRuntimeRecord } from './prepare.js';
import { checkHarness, runtimeHarness, runtimeProblem } from './runtime-harness.js';

const format = 'genesis.runtime-verification/1';
const recordFile = (repo, name) => localPath(repo, `.genesis/edd/${name}/verification/latest.json`);
export const deferReasons = ['needs-standins', 'no-safe-input', 'custom-runtime'];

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
  saveRuntimeRecord(recordFile(repo, name), { format, ...result, at: new Date().toISOString() });
  return result;
}

// A receipt is a local pre-authoring aid. It is neither a fixture proof nor
// a business run. A failed retry supersedes an earlier successful attempt.
export function verificationStatus(repo, name, spec, prepared, candidate) {
  if (!prepared) return null;
  const file = recordFile(repo, name);
  if (!existsSync(file)) return { status: 'pending' };
  try {
    const row = readJSON(file);
    if (row.format !== format || row.spec !== spec || row.runtime_digest !== prepared.digest) return { status: 'stale' };
    if (row.status === 'deferred' && deferReasons.includes(row.reason)) return { status: 'deferred', reason: row.reason };
    if (!row.candidate || row.candidate !== (candidate ?? applicationSnapshot(repo).digest)) return { status: 'stale' };
    if (row.status === 'blocked') return { status: 'blocked', stage: row.stage };
    const current = changeRuntime(repo, name, { check: 'candidate' });
    const harness = runtimeHarness(repo, current);
    checkHarness(repo, harness);
    if (row.status === 'verified' && row.env === 'docker' && row.harness_digest === harness.digest
        && row.input_digest === digest(probeInput(repo, row.input_file, row.input_kind))) {
      const services = Object.fromEntries(harness.standins.map(({ name }) => [name, row.services?.[name]]));
      if (Object.values(services).every((state) => ['ready', 'observed'].includes(state))) {
        return { status: 'verified', ...(harness.standins.length ? { services } : {}) };
      }
    }
  } catch { /* An unreadable record or changed input cannot authorize authoring. */ }
  return { status: 'stale' };
}
