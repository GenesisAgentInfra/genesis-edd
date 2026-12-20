// A locally reviewed, one-shot launch. No command text, env values, credentials,
// approval or application bytes are written to the handoff. A terminal user
// must explicitly approve before normal run admission and the masked prompt.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ROOT, applicationSnapshot, assertOutsideRepo, digest, localPath, projectRoot } from './project.js';
import { eddDirectory, evalSnapshot, requireSpec } from './eval.js';
import { modelSelection } from './model-plan.js';

const store = () => path.join(homedir(), '.genesis', 'edd-launches');
const invalid = () => { throw new Error('Invalid, expired, already used or changed launch. Review the ledger before preparing another.'); };
const checkId = id => { if (!/^[a-f0-9]{64}$/.test(id)) invalid(); };
const safe = value => typeof value === 'string' && !/[\p{Cc}\p{Cf}]/u.test(value);

function review(repo, name, request) {
  assertOutsideRepo(repo);
  const root = eddDirectory(repo, name);
  const { baseline, expect, attempts, timeout, modelProvider, modelBaseUrl, modelName, modelEnv } = request;
  if (!safe(repo) || !safe(name) || typeof baseline !== 'boolean' || !Number.isSafeInteger(attempts) || attempts < 1 ||
      !Number.isSafeInteger(timeout) || timeout < 1 || (expect !== undefined && (!baseline || !safe(expect) || path.isAbsolute(expect)))) invalid();
  const options = { baseline, expect, attempts, timeout, env: 'instabox', modelSource: 'prompt', modelProvider, modelBaseUrl, modelName, modelEnv, result: true };
  const model = modelSelection(repo, options);
  const code = applicationSnapshot(repo);
  if (!code.digest) throw new Error('A launch needs a Git project with a stable code snapshot.');
  const spec = requireSpec(repo, name);
  const snapshot = evalSnapshot(repo, name);
  const cases = Object.keys(snapshot.packages);
  if (!cases.length || !cases.every(safe)) invalid();
  const hashFile = file => existsSync(file) ? digest(readFileSync(file)) : null;
  const pin = digest(JSON.stringify([ROOT, code, spec, snapshot, expect === undefined ? null : digest(readFileSync(localPath(repo, expect))),
    ...['runs/index.jsonl', 'loop.json', 'confirmed.json', 'accepted.json'].map(file => hashFile(localPath(root, file)))]));
  return { pin, options, summary: { project: repo, change: name, stage: baseline ? 'baseline' : 'candidate', cases,
    attempts_per_case: attempts, timeout_minutes: timeout, provider: model.provider, api_root: model.baseUrl ?? 'provider default',
    model: model.mapping?.name ?? 'application configuration', source: 'masked prompt for this run only' } };
}

// Only trusted absolute install paths and a fixed-length plan ID enter cmd.
// No user data or arbitrary model flags are interpolated. For non-ASCII paths
// use the installed CLI instead of relying on the system cmd code page.
export function windowsLauncher(node, cli, id) {
  checkId(id);
  if (![node, cli].every(p => path.win32.isAbsolute(p) && /^[A-Za-z]:\\[a-zA-Z0-9 ._()\\-]+$/.test(p))) return null;
  return `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"${node}" "${cli}" run launch ${id}\r\npause\r\n`;
}

export function prepareLaunch(repo, name, values, directory = store()) {
  const request = { baseline: values.baseline === true, expect: values.expect, attempts: Number(values.attempts ?? 1),
    timeout: Number(values.timeout ?? 30), modelProvider: values['model-provider'], modelBaseUrl: values['model-base-url'],
    modelName: values['model-name'], modelEnv: values['model-env'] };
  const { pin, summary } = review(repo, name, request);
  const expires = Date.now() + 30 * 60_000;
  const body = JSON.stringify({ repo, name, request, pin, expires, nonce: randomUUID() });
  const id = digest(body).slice(7);
  const dir = localPath(directory, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(localPath(dir, 'plan.json'), body, { flag: 'wx', mode: 0o600 });
  const cli = path.join(ROOT, 'cli/genesis-edd.js');
  const script = process.platform === 'win32' && windowsLauncher(process.execPath, cli, id);
  const launcher = script ? localPath(dir, 'Review Genesis Eval.cmd') : null;
  if (launcher) writeFileSync(launcher, script, { flag: 'wx' });
  return { status: 'awaiting_local_review', upload_authorized: false, summary, expires_at: new Date(expires).toISOString(),
    launcher, command: [process.execPath, cli, 'run', 'launch', id] };
}

async function confirm(summary) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Launch requires an interactive local terminal.');
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await terminal.question(`Genesis Cloud Eval\n${JSON.stringify(summary, null, 2)}\nUpload the application build, kit and tasks to Cloud; share model inputs and a run key with the selected API. Model charges may apply.\nType RUN to authorize once, or Enter to cancel: `)) === 'RUN';
  } finally { terminal.close(); }
}

export async function launch(id, execute, approve = confirm, directory = store()) {
  checkId(id);
  const dir = localPath(directory, id);
  const used = localPath(dir, 'used');
  const body = readFileSync(localPath(dir, 'plan.json'), 'utf8');
  if (digest(body).slice(7) !== id || existsSync(used)) invalid();
  const { repo, name, request, pin, expires } = JSON.parse(body);
  const verify = () => {
    if (!Number.isSafeInteger(expires) || Date.now() >= expires || projectRoot(repo) !== repo) invalid();
    const reviewed = review(repo, name, request);
    if (pin !== reviewed.pin) invalid();
    return reviewed;
  };
  if (!await approve(verify().summary)) return { status: 'cancelled', upload_authorized: false };
  const { options, summary } = verify();
  writeFileSync(used, '', { flag: 'wx', mode: 0o600 });
  return execute(repo, name, { ...options, launchCases: summary.cases, authorizeUpload: true, approvedBy: 'local-user', ref: `interactive-launch:${id}` });
}
