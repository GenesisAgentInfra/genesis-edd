// Host-local task tracking, never an EDD approval or application evidence.
// An explicit development binding is scoped to a host session and prompt.
// Every new user prompt disarms it until the agent reconciles the new scope.
import { presentRunSuggestion } from './run-environment.js';
import { routeUserPrompt } from './prompt-intent.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_CORRECTIONS = 3;
const MAX_AGE = 24 * 60 * 60 * 1000;
const LAUNCHER = fileURLToPath(new URL('../skills/agent-spec/scripts/run.mjs', import.meta.url));
const skillFile = name => fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));
const scope = {
  develop: 'Develop. Carry the requested change through before/after verification. In a fresh folder, include any local Git setup decision with the test plan. A first commit is unnecessary. Use the recorded loop and present its evidence for acceptance.',
  evaluate: 'Evaluate-only. Report the existing behavior and evidence. Preserve application code and do not start a development loop.',
  twin: 'Twin-only. Inspect the existing task and supply its missing services. Preserve the application, inputs and verifier.',
};

function promptHint(route) {
  if (route.status === 'unmatched') return '';
  if (route.status === 'ambiguous') return 'Genesis EDD found conflicting scope signals. Clarify the intended scope if it changes the work. No execution, upload, cost or edits are authorized by routing.';
  return `Genesis EDD suggested workflow: ${scope[route.intent]} Read ${JSON.stringify(skillFile('edd-entry'))} and ${JSON.stringify(skillFile(route.entry_skill))} from this installation. Check the user’s actual scope first. Routing grants no execution, upload, cost, retry or acceptance consent.`;
}
const hash = (value) => createHash('sha256').update(value).digest('hex');
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const canonical = (value) => realpathSync(path.resolve(value));
const contains = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

function location(session, home) {
  if (!nonempty(session) || session.length > 200) throw new Error('A host-provided --session ID is required.');
  const root = path.resolve(home ?? process.env.GENESIS_EDD_SESSION_HOME ?? path.join(os.homedir(), '.cache', 'genesis-edd', 'sessions'));
  // State must never be redirected by a symlink. Do not create anything on reads.
  for (let at = root; ; at = path.dirname(at)) {
    if (existsSync(at) && lstatSync(at).isSymbolicLink()) throw new Error('The continuation state directory contains a symlink.');
    if (path.dirname(at) === at) break;
  }
  return { root, file: path.join(root, `${hash(session)}.json`) };
}

export function readSession(session, { home, now = Date.now() } = {}) {
  const { file } = location(session, home);
  if (!existsSync(file)) return null;
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink() || lstatSync(file).size > 64 * 1024) throw new Error('Invalid continuation state file.');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (state.schema !== 'genesis-edd.session/1' || state.session !== session || !Number.isFinite(state.at)
    || !Number.isInteger(state.corrections) || state.corrections < 0) throw new Error('Invalid continuation state.');
  return now - state.at > MAX_AGE || state.at > now + 60_000 ? null : state;
}

function save(state, { home } = {}) {
  state = { ...state, revision: randomUUID() };
  const { root, file } = location(state.session, home);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Invalid continuation state file.');
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
  return state;
}

export function followTask(repo, change, { session, scope, ref, home, now = Date.now() } = {}) {
  if (scope !== 'development') throw new Error('--scope development is required; do not bind a standalone Spec, package, run or question.');
  if (!nonempty(ref)) throw new Error('--ref must identify the user request authorizing this development task.');
  const state = readSession(session, { home, now });
  if (!state) return { active: false, reason: 'hook_not_seen', message: 'No current host hook context exists for this session. Continue using workflow status; do not claim a stop guard is active.' };
  const project = canonical(repo);
  if (!contains(state.cwd, project)) throw new Error('The project is outside this host session workspace.');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(change) || change === 'archive') throw new Error('Invalid change name.');
  if (state.corrections >= MAX_CORRECTIONS) return { active: false, reason: 'correction_limit', message: 'The continuation correction limit was reached. Show the remaining work and actual failure evidence; do not re-arm in this prompt.' };
  if (state.active && (state.repo !== project || state.change !== change)) throw new Error('Pause the current task before binding another change.');
  save({ ...state, active: true, repo: project, change, scope, ref, pause: null, at: now }, { home });
  return { active: true, session, change, scope, corrections_remaining: MAX_CORRECTIONS - state.corrections,
    message: 'Tracks this development request only. It grants no consent to run, spend, contact services or accept results.' };
}

export function pauseTask(repo, change, { session, reason, ref, question, evidence, home, now = Date.now() } = {}) {
  if (!['user_stop', 'scope_changed', 'awaiting_user', 'external_block'].includes(reason) || !nonempty(ref)) throw new Error('Pause needs --reason user_stop|scope_changed|awaiting_user|external_block and --ref to the actual request, question or failure.');
  const state = readSession(session, { home, now });
  if (!state || state.repo !== canonical(repo) || state.change !== change) throw new Error('No matching tracked task.');
  if (reason === 'awaiting_user' && !nonempty(question)) throw new Error('--question must name the concrete question delivered to the user, not a future confirmation.');
  let failure = null;
  if (reason === 'external_block') {
    if (!evidence) throw new Error('An external block needs --evidence FILE with observed failure and bounded recovery.');
    const info = lstatSync(evidence);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 32 * 1024) throw new Error('Failure evidence must be a regular JSON file under 32 KiB.');
    const raw = readFileSync(evidence, 'utf8');
    const item = JSON.parse(raw);
    if (!['access_denied', 'service_unavailable', 'host_unavailable'].includes(item.category)
      || !['operation', 'observed_error', 'recovery_attempt', 'blocked_work'].every((key) => nonempty(item[key]))
      || !Array.isArray(item.independent_work) || item.independent_work.length !== 0) {
      throw new Error('Record category, operation, observed_error, recovery_attempt, blocked_work and independent_work: []. Continue any independent work first. Invocation errors and missing generated files require repair.');
    }
    // This is a reported observation, not proof that the host disconnected.
    // Keep raw tool output (and possible secrets) out of the task record.
    failure = { file: path.resolve(evidence), digest: `sha256:${hash(raw)}`, category: item.category, verification: 'agent_reported' };
  }
  save({ ...state, active: false, pause: { reason, ref, ...(reason === 'awaiting_user' ? { question } : {}), failure }, at: now }, { home });
  return { active: false, reason, failure, message: 'Tracking paused; EDD approvals, budget and acceptance records were not changed.' };
}

export async function continuationHook(input, { home, now = Date.now(), status } = {}) {
  if (!input || !nonempty(input.session_id) || !nonempty(input.cwd)) return {};
  const event = input.hook_event_name;
  if (!['SessionStart', 'UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd'].includes(event)) return {};
  const session = input.session_id;
  const cwd = canonical(input.cwd);
  let state = readSession(session, { home, now });
  if (event === 'SessionEnd') {
    rmSync(location(session, home).file, { force: true });
    return {};
  }
  if (event === 'Interrupt') {
    if (state) save({ ...state, active: false, pause: { reason: 'host_interrupt' }, at: now }, { home });
    return {};
  }
  if (event === 'SessionStart' || event === 'UserPromptSubmit') {
    // Compaction is not a new request. Keep a live binding and its bounded
    // retry count; a real new prompt always requires scope reconciliation.
    const preserve = event === 'SessionStart' && input.source === 'compact' && state?.cwd === cwd;
    const wasActive = state?.active && state.cwd === cwd;
    if (!preserve) state = save({ schema: 'genesis-edd.session/1', session, cwd, active: false,
      corrections: 0, at: now, prompt: input.turn_id ?? randomUUID() }, { home });
    const route = event === 'UserPromptSubmit' && routeUserPrompt(input.prompt);
    if (route?.status === 'unmatched' && nonempty(input.prompt) && !wasActive) return {};
    const hint = route && promptHint(route);
    if (hint && route.intent !== 'develop') return { hookSpecificOutput: { hookEventName: event, additionalContext: hint } };
    const context = `Genesis EDD host session: ${session}. This plugin's launcher is node ${JSON.stringify(LAUNCHER)}; use it instead of an older project copy for these commands. For a multi-stage EDD development request, after reading this plugin's continuation contract, run workflow follow <change> --repo <app> --session ${JSON.stringify(session)} --scope development --ref <user-request>. Reconcile this prompt with the existing task first; do not bind standalone questions, single-stage work, cancelled or replaced tasks. A status question during ongoing development preserves its scope. No command here grants run or cost consent.${preserve ? ' Compaction preserved the active binding; inspect actual files and task handles before resuming.' : ''}`;
    return { hookSpecificOutput: { hookEventName: event, additionalContext: hint ? hint + ' ' + context : context } };
  }
  if (!state?.active || state.cwd !== cwd || (input.turn_id && state.prompt !== input.turn_id)) return {};
  const read = status ?? (await import('./workflow.js')).workflowStatus;
  const workflow = presentRunSuggestion(await read(state.repo, state.change));
  // A user prompt or interrupt can arrive while workflow inspection runs.
  // Never restore the old active binding or block that newer prompt.
  if (readSession(session, { home, now })?.revision !== state.revision) return {};
  const next = workflow.continuation;
  if (!next || !['continue', 'inspect'].includes(next.state)) return {};
  if (state.corrections >= MAX_CORRECTIONS) {
    save({ ...state, active: false, pause: { reason: 'correction_limit' }, at: now }, { home });
    return { systemMessage: `Genesis EDD could not keep ${state.change} progressing after ${MAX_CORRECTIONS} corrections. Work remains; this is not completion or proof of a client disconnection. Inspect the actual tool errors before retrying.` };
  }
  save({ ...state, corrections: state.corrections + 1, at: now }, { home });
  return { decision: 'block', reason: `Genesis EDD still has authorized work for ${state.change}: ${next.reason}. ${next.message} Continue with the owning skill and actual file/tool operations, not another next-steps-only final answer. Reconcile this with the latest user request; never override a stop, changed scope, pending decision, access requirement or budget. Before reporting a tool block, inspect the exact failed call and result, correct invocation errors, and verify promised files exist. If all remaining work is externally blocked after bounded recovery, record workflow pause with observed failure evidence. Do not claim the client disconnected without an observed host failure. This reminder grants no new authorization. Correction ${state.corrections + 1}/${MAX_CORRECTIONS}.` };
}
