import { isDeepStrictEqual } from 'node:util';

// Read-only guidance for the coding agent's ongoing task. This neither runs
// commands nor grants consent. A missing suggestion says nothing about
// completion; authoring and review often have no executable CLI command.
export function workflowContinuation({ layers, gaps = [], actions = [], suggestion }) {
  const { spec, packages, confirmation, baseline, loop, direct, ledger, machine } = layers;
  const result = (state, reason, message, facts = {}) => ({ state, reason, message, ...facts });
  const work = (reason, message, facts) => result('continue', reason, message, facts);
  const decision = (reason, message, facts) => result('decision', reason, message, facts);
  const blocked = (entries) => result('blocked', 'prerequisites', 'Resolve the listed causes before the dependent work; keep unrelated authorized work moving.',
    { gaps: [...new Set(entries.map((entry) => entry.code))] });
  const action = (group, verb, flag = null) => actions.find((entry) => entry.command[0] === group && entry.command[1] === verb
    && (flag ? entry.command.includes(flag) : true) && entry.needed !== false);

  if (direct?.state === 'accepted' && direct.of_current_export && direct.acceptance && !direct.acceptance.outdated) {
    return result('complete', 'accepted', 'The user accepted the direct loop on this code and export.');
  }
  if (direct?.state === 'accepted' && direct.of_current_export) {
    return decision('direct_acceptance_outdated', 'The recorded direct acceptance does not cover this code. Show what changed and agree on further verification; do not switch to the eval path automatically.');
  }
  if (loop?.phase === 'done' && loop.of_current_export && loop.accepted && !loop.acceptance?.outdated) {
    return result('complete', 'accepted', 'The user accepted this loop on this code and export.');
  }
  if (loop?.phase === 'ended' && loop.of_current_export) {
    return result('stopped', loop.ended?.reason ?? 'loop_ended', 'The loop ended without a current acceptance. Show its cause and the decisions needed to go on; do not start another loop automatically.');
  }
  if (direct?.of_current_export && ['ended', 'declined'].includes(direct.state)) {
    return result('stopped', 'direct_loop_ended', 'The direct loop ended. Continuing needs the user’s decision.');
  }

  // A ledger does not know whether a host process is alive. Older unfinished
  // runs stay visible as evidence, but must not hold every future run here.
  if (ledger?.latest?.unfinished && ledger.latest.of_current_export && direct?.state !== 'live') {
    return result('inspect', 'unfinished_run', 'The latest run has no finish record. Inspect its original host task and logs: wait if it is active; if interrupted, diagnose it before a recorded retry. Do not launch a duplicate or edit its inputs.',
      { run: ledger.latest.run_id });
  }
  const unreadable = gaps.filter((entry) => ['records_unreadable', 'ledger_index_missing'].includes(entry.code));
  if (unreadable.length) return blocked(unreadable);
  if (!machine?.project) return work('project_setup', 'Initialize the project using the user’s requested scope.');

  if (direct?.state === 'live') {
    if (direct.record_changed || !direct.counts) return result('blocked', 'direct_records', 'Read loop status and resolve its record gaps before running tests.');
    if (direct.budget.left === 0) return decision('budget', 'The direct test budget is spent. Only the user can increase it.');
    if (direct.counts.failing || direct.counts.not_run) return work('direct_implementation', 'Continue implementing and running the project’s tests within the authorized direct loop.');
    return decision('acceptance', 'Show the direct loop’s evidence and any lines needing judgment for the user’s acceptance.');
  }

  const live = loop?.of_current_export && ['live', 'closing'].includes(loop.phase);
  if (live) {
    if (loop.situation?.code === 'acceptable') {
      if (!loop.review?.satisfied) return work('final_review', 'Obtain and record the final review for this code before asking for acceptance.');
      return decision('acceptance', 'Show the passing run and final review, including every must_show item, for the user’s acceptance.');
    }
    const gate = loop.gates?.head_run;
    if (gate) return gate.owner === 'user' ? decision(gate.code, gate.message) : blocked([gate]);
    if (loop.situation?.code === 'final_run_due') return work('final_run', 'Run the required final run within the confirmed plan and budget.');
    if (suggestion?.command?.[0] === 'eval') return work('eval_proof', 'Finish the outstanding package proofs without changing the confirmed checks.');
    if (loop.situation?.no_package_connected) return work('eval_authoring', 'No package is connected. Diagnose the missing integration; disclose package changes and their effect on the loop before repairing them.');
    return work('implementation', 'Read the evidence, fix the responsible layer, and continue the authorized loop within its budget. A status question or a finished run does not end that task.');
  }

  if (!spec?.export_holds) {
    if (spec?.draft?.ready_for_export && machine?.direct_setup) {
      return decision('path', machine.direct_setup.message, { setup: machine.direct_setup.decision });
    }
    const owned = (spec?.gaps ?? []).filter((entry) => entry.owner === 'user');
    if (owned.length && !(spec?.gaps ?? []).some((entry) => entry.owner === 'agent')) {
      return decision('spec_decision', 'Show the unresolved Spec decisions; record only the user’s actual answers.', { gaps: owned.map((entry) => entry.code) });
    }
    return work('spec_authoring', 'Finish or repair the Spec and its export, preserving the user’s sources and decisions.');
  }
  if (suggestion?.command?.[0] === 'parallel' && suggestion.command[1] === 'start') {
    return work('parallel_dispatch', suggestion.why);
  }
  if (suggestion?.decision === 'path' && machine?.direct_setup) {
    return decision('path', machine.direct_setup.message, { setup: machine.direct_setup.decision });
  }
  if (suggestion?.decision === 'path') return decision('path', 'Use the user’s chosen path from the conversation; ask only if they have not chosen it. The CLI does not record an eval path choice before packages exist.');

  const unfinished = (packages?.cases ?? []).filter((entry) => entry.errors || (entry.integration?.missing ?? []).some((item) => !['check', 'review'].includes(item)));
  const packageEdits = ['new', 'rebind', 'sync'].some((verb) => action('eval', verb)?.allowed);
  if (unfinished.length || packageEdits || !packages?.cases?.length) {
    return work('eval_authoring', 'Complete the packages’ inputs, environments, verifiers and independent evidence before handing off to runs.', { cases: unfinished.map((entry) => entry.id) });
  }
  const check = action('eval', 'check');
  if (check?.allowed && check.command.includes('--plan-upload')) return work('eval_proof', 'Preview pending Cloud proofs together. Ask once for the exact batch; only after approval replace --plan-upload with --approved-plan <plan.digest> --authorize-upload. This proves the verifier, not the application.');
  if (check?.allowed) return work('eval_proof', 'Run the outstanding package proofs and wait for completion; reuse valid proofs. These test the verifier, not the application.');
  if (check && !check.allowed) return blocked(check.blocked_by.map((code) => ({ code })));

  // Light-tier baseline evidence can prove lines before a reviewer is needed.
  // In the full tier, readiness/plan gates may require review and confirmation first.
  const base = actions.find((entry) => entry.command[0] === 'run' && entry.command.includes('--baseline')
    && !entry.command.includes('--unavailable') && entry.allowed && entry.needed !== false);
  if (base) {
    if (baseline?.recorded && !baseline.start_code && baseline.recorded.on_code_now === false) {
      return result('blocked', 'baseline_candidate_moved', 'The baseline needs replacing, but the working directory contains candidate edits. Preserve them and restore the original comparison code separately before recording a new baseline.');
    }
    if (!baseline?.expectations_file) return work('baseline_expectations', 'Write expected baseline results from the change before observing a baseline run.');
    if (base.needs.length) return decision('baseline_consent', 'Use existing approval for this run if it covers the plan and access; otherwise obtain the missing approval before running.');
    return work('baseline', 'Record the baseline on the start code with the declared expectations and authorized access.');
  }
  if (!confirmation?.current && confirmation?.review?.delivery?.state !== 'ready') {
    return work('eval_review', 'Obtain the reviewer’s actual counterexamples and current verdict file. A finished reviewer task or a blank template is not delivery.',
      { delivery: confirmation?.review?.delivery?.state ?? 'missing' });
  }
  if (!confirmation?.current) {
    if (confirmation?.review?.delivery?.repair?.length) return work('eval_repair', 'The delivered review identifies checks that cannot be confirmed. Repair the evidenced problem and obtain a current review; do not ask the user to accept an impossible check.',
      { lines: confirmation.review.delivery.repair });
    const confirm = action('eval', 'confirm');
    if (confirm && !confirm.allowed) return blocked(confirm.blocked_by.map((code) => ({ code })));
    return decision('checks_confirmation', 'Show the review and run plan. Record the user’s confirmation and whether implementation starts immediately; reuse a decision already given for these exact checks.');
  }
  const start = actions.find((entry) => entry.command[0] === 'loop' && entry.command[1] === 'start' && !entry.command.includes('--direct') && entry.needed !== false);
  if (start?.allowed) {
    return start.consent_recorded ? work('start_loop', 'The checks confirmation already authorizes starting this loop. Start it and continue implementation in the same task.')
      : decision('loop_start', 'Record the user’s authorization to start the loop; use it if already given in the conversation.');
  }
  if (gaps.length) return blocked(gaps);
  return work('inspect_workflow', 'Inspect the records and remaining work in the user’s scope. No executable suggestion is not a completion record.');
}

// A runnable command is only a suggestion for the current continuation. In
// particular, eval confirm may be allowed while the packages are still being
// authored; that future decision must not replace the author's current work.
export function continuationSuggestion(continuation, actions, candidate) {
  const find = (group, verbs) => actions.find((entry) => entry.allowed && entry.needed !== false
    && entry.command[0] === group && verbs.includes(entry.command[1]));
  let selected;
  switch (continuation.reason) {
    case 'path':
      if (continuation.setup && candidate?.decision !== 'path') return { decision: 'path', by: 'user', why: continuation.message };
      return candidate;
    case 'eval_authoring': selected = find('eval', ['new', 'rebind', 'sync']); break;
    case 'baseline_candidate_moved': return null; // Never rebaseline the candidate.
    case 'baseline_expectations':
    case 'eval_repair': return null; // File authoring has no CLI command.
    case 'eval_review':
    case 'checks_confirmation': selected = find('eval', ['review']); break;
    case 'eval_proof': selected = find('eval', ['check']); break;
    case 'unfinished_run': return null; // Inspect the original process first.
    default: return candidate;
  }
  return selected ? { command: selected.command, why: continuation.message,
    ...(selected.host_env ? { host_env: selected.host_env } : {}) } : null;
}

// The entry skill uses the request to choose a lane, while this route table
// identifies which existing workflow owns its records. The route never grants
// permission and it does not infer a request from the project's files.
const INTENT_ROUTES = Object.freeze({
  develop: Object.freeze({ lane: 'development', entry_skill: 'agent-spec', skills: ['agent-spec', 'write-eval', 'run-eval', 'loop-and-implement'], status_source: 'workflow' }),
  evaluate: Object.freeze({ lane: 'evaluation', entry_skill: 'write-eval', skills: ['write-eval', 'run-eval'], status_source: 'workflow' }),
  twin: Object.freeze({ lane: 'twin', entry_skill: 'twin-only', skills: ['twin-only'], status_source: 'twin' }),
});

const intentKey = (intent) => typeof intent === 'string' ? intent.trim().toLowerCase() : '';
const knownStates = new Set(['continue', 'inspect', 'decision', 'blocked', 'stopped', 'complete']);
const diagnosticList = (value) => Array.isArray(value) ? value : value == null ? [] : [value];
const uniqueValues = (values) => {
  const seen = new Set();
  return values.filter((value) => {
    let key;
    try { key = JSON.stringify(value); } catch { key = String(value); }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function routeWorkflowIntent(intent) {
  const key = intentKey(intent);
  const route = Object.hasOwn(INTENT_ROUTES, key) ? INTENT_ROUTES[key] : null;
  return route ? { schema: 'genesis-edd.intent-route/1', intent: key, ...route, skills: [...route.skills] } : null;
}

// Interpret a saved execution without conflating setup, application evidence
// and evaluation. This adapter has no side effects: recover a known job by
// GET only, and never retry a submission. Supply the owning receipt validator's
// result; this adapter does not validate downloaded artifacts or grant consent.
export function executionStatusContinuation(status, { expectedIdentity } = {}) {
  const error = status?.error;
  const errorCode = typeof error === 'string' ? error : error?.code;
  const errorMessage = typeof error === 'string' ? error : error?.message;
  const blocked = (reason, message = status?.message ?? errorMessage ?? 'The saved execution status is blocked. Inspect its owning records before further work.') =>
    ({ state: 'blocked', reason, message });
  if (!status || typeof status !== 'object' || Array.isArray(status)) return blocked('status_unavailable');
  if (expectedIdentity !== undefined && (!expectedIdentity || typeof expectedIdentity !== 'object' || Array.isArray(expectedIdentity))) {
    return blocked('execution_identity_invalid');
  }
  if (expectedIdentity && typeof expectedIdentity === 'object') {
    const fields = ['job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings'];
    const mismatches = fields.filter((key) => !Object.hasOwn(expectedIdentity, key) || !Object.hasOwn(status, key)
      || !isDeepStrictEqual(status[key], expectedIdentity[key]));
    if (mismatches.length) return blocked('execution_identity_mismatch', `Saved execution evidence does not match: ${mismatches.join(', ')}.`);
  }
  const stage = status.execution_status ?? status.stage ?? status.status;
  if (status.error || (Array.isArray(status.errors) && status.errors.length)
    || status.status === 'blocked' || status.stage === 'blocked' || stage === 'blocked' || status.blocked === true || stage === 'outcome_unknown_blocked') {
    return blocked(errorCode ?? 'execution_blocked');
  }
  if ([status.status, status.stage, stage].includes('failed')) return blocked('execution_failed', 'The execution failed before eligible business evidence was available. Inspect the failure; do not submit again automatically.');
  if (!['verify', 'check', 'eval'].includes(status.mode)) return blocked('unsupported_mode', 'The saved execution has no supported mode. Do not infer a default mode during recovery.');
  if (status.source !== undefined && status.source !== 'cloud') return blocked('unsupported_source');
  if (status.runtime !== undefined && status.runtime !== 'instabox') return blocked('unsupported_runtime');
  if (['queued', 'submitting', 'running', 'pending', 'validate', 'provision', 'boot', 'upload', 'run', 'retrieve', 'download', 'cleanup'].includes(stage)) {
    if (typeof status.job !== 'string' || !status.job) return blocked('execution_job_unknown', 'No job ID is recorded. Inspect the original submission outcome; do not automatically submit it again.');
    return { state: 'inspect', reason: 'execution_in_progress', message: 'Recover the known execution by reading its current status with GET. Do not submit another job.' };
  }
  if (stage !== 'complete') {
    return blocked(errorCode ?? 'execution_status_unsupported', 'The saved execution status is missing or unsupported. Keep the work blocked until its owning status provider can read it.');
  }
  if (status.mode === 'verify') {
    if (status.runtime_ready === true || status.application_verified === true || status.eval_eligible === true) {
      return blocked('verification_evidence_mismatch', 'Static Verify cannot report runtime readiness, application verification or evaluation eligibility.');
    }
    return { state: 'continue', reason: 'verification_complete', message: 'Static verification completed. It does not prove application behavior or count as an evaluation.' };
  }
  if (status.mode === 'check') {
    if (status.status !== 'checked' || status.runtime_ready !== true || status.application_verified !== false || status.eval_eligible !== false) {
      return blocked('check_evidence_incomplete', 'Check did not provide a complete runtime-ready receipt. It cannot count as application verification or evaluation.');
    }
    return { state: 'continue', reason: 'runtime_check_complete', message: 'Runtime and requested service setup completed. This does not prove application behavior or count as an evaluation.' };
  }
  if (status.mode === 'eval') {
    if (status.eval_eligible !== true) return blocked('eval_evidence_ineligible', 'Eval did not produce eligible evaluation evidence. Do not report it as a business result.');
    return { state: 'continue', reason: 'evaluation_evidence_ready', message: 'Eligible evaluation evidence is available. Read its business results and the owning workflow before deciding whether work is complete.' };
  }
  return blocked('unsupported_mode', 'The saved execution has no supported mode. Do not infer a default mode during recovery.');
}

function statusFindings(status) {
  const warnings = [...diagnosticList(status?.warnings), ...diagnosticList(status?.warning)];
  const errors = [...diagnosticList(status?.errors), ...diagnosticList(status?.error)];
  const gaps = [...diagnosticList(status?.gaps)];
  const blockedBy = [];
  for (const layer of Object.values(status?.layers ?? {})) {
    warnings.push(...diagnosticList(layer?.warnings));
    errors.push(...diagnosticList(layer?.errors));
    gaps.push(...diagnosticList(layer?.gaps));
  }
  for (const action of status?.actions ?? []) blockedBy.push(...diagnosticList(action?.blocked_by));
  return {
    warnings: uniqueValues(warnings),
    errors: uniqueValues(errors),
    gaps: uniqueValues(gaps),
    blocked_by: uniqueValues(blockedBy),
  };
}

const nextContinuation = (statuses, findings) => {
  const continuations = statuses.map((entry) => {
    const status = entry?.status;
    if (status && (status.mode !== undefined || status.stage !== undefined || status.execution_status !== undefined)) {
      return executionStatusContinuation(status, { expectedIdentity: entry.expectedIdentity });
    }
    return status?.continuation;
  }).filter((entry) => entry && knownStates.has(entry.state));
  if (!continuations.length) return { state: 'blocked', reason: 'status_unavailable', message: 'Read the owning workflow records before reporting progress or taking an action.' };
  const states = continuations.map((entry) => entry.state);
  // A user stop or a refusal remains authoritative across composed sources.
  if (states.includes('blocked')) return continuations.find((entry) => entry.state === 'blocked');
  if (states.includes('stopped')) return continuations.find((entry) => entry.state === 'stopped');
  if (states.includes('inspect')) return continuations.find((entry) => entry.state === 'inspect');
  if (findings.errors.length) return { state: 'blocked', reason: 'status_errors', message: 'The recorded status contains errors. Resolve them before treating the work as complete or taking a dependent action.' };
  if (states.includes('decision')) return continuations.find((entry) => entry.state === 'decision');
  if (states.includes('continue')) return continuations.find((entry) => entry.state === 'continue');
  return continuations.find((entry) => entry.state === 'complete');
};

// Compose status sources without flattening errors into warnings. The source
// records remain attached verbatim, and the most restrictive recorded state
// wins so a successful auxiliary check cannot hide an interrupted or blocked
// run. `source` names the lane that owns the authoritative task records.
export function mergeIntentStatuses(intent, sources, { source } = {}) {
  const route = routeWorkflowIntent(intent);
  const requested = Array.isArray(sources) ? sources : [];
  const entries = requested.filter((entry) => entry && entry.status && typeof entry.status === 'object')
    .map((entry) => ({ source: String(entry.source ?? 'workflow'), status: entry.status, expectedIdentity: entry.expectedIdentity }));
  const owner = source ?? route?.status_source;
  const primary = entries.find((entry) => entry.source === owner) ?? entries[0] ?? null;
  const findings = statusFindings({
    warnings: entries.flatMap(({ status }) => statusFindings(status).warnings),
    errors: entries.flatMap(({ status }) => statusFindings(status).errors),
    gaps: entries.flatMap(({ status }) => statusFindings(status).gaps),
    actions: entries.flatMap(({ status }) => status.actions ?? []),
  });
  let continuation = route ? nextContinuation(entries, findings)
    : { state: 'blocked', reason: 'intent_unknown', message: 'Choose Develop, Evaluate or Twin explicitly.' };
  if (route?.intent === 'evaluate' && ['implementation', 'direct_implementation', 'parallel_dispatch', 'parallel_authoring', 'parallel_repair', 'start_loop', 'loop_start'].includes(continuation.reason)) {
    continuation = { state: 'decision', reason: 'intent_scope', message: 'The recorded development workflow requires implementation or a new loop. The Evaluate request does not authorize that work; preserve the records and ask only if the user wants to expand the scope.' };
  }
  const actions = entries.flatMap(({ source: actionSource, status }) => (status.actions ?? []).map((action) => ({
    ...action, source: actionSource,
  })));
  return {
    schema: 'genesis-edd.intent-status/1',
    intent: route?.intent ?? null,
    route,
    continuation,
    authorization: { intent_grants_consent: false, actions },
    findings,
    sources: entries.map(({ source: sourceName, status }) => ({ source: sourceName, status })),
    status: primary?.status ?? null,
  };
}

// Shared adapter for EDD and Twin status providers. Develop and Evaluate read
// workflowStatus records; Twin reads its own task ledger and never probes the
// EDD project's local Harbor or Docker setup.
export function intentStatus(intent, { workflow, twin, additional = [] } = {}) {
  const route = routeWorkflowIntent(intent);
  if (!route) {
    const input = typeof intent === 'string' ? intent.trim() : '';
    return {
      schema: 'genesis-edd.intent-status/1', intent: null, route: null,
      continuation: { state: 'blocked', reason: 'intent_unknown', message: 'Choose Develop, Evaluate or Twin explicitly.' },
      authorization: { intent_grants_consent: false, actions: [] },
      findings: { warnings: [], errors: [], gaps: [{ code: 'intent_unknown', kind: 'technical', owner: 'user', layer: 'machine', message: `Unsupported workflow intent: ${input || '(empty)'}.` }], blocked_by: [] },
      sources: [], status: null,
    };
  }
  const selected = route.status_source === 'twin' ? twin : workflow;
  if (!selected) {
    return {
      schema: 'genesis-edd.intent-status/1', intent: route.intent, route,
      continuation: { state: 'blocked', reason: 'status_unavailable', message: `Read the ${route.status_source} task records before reporting progress or taking an action.` },
      authorization: { intent_grants_consent: false, actions: [] },
      findings: { warnings: [], errors: [], gaps: [{ code: 'intent_status_unavailable', kind: 'technical', owner: 'agent', layer: 'machine', message: `No ${route.status_source} status was supplied for the ${route.intent} intent.` }], blocked_by: [] },
      sources: [], status: null,
    };
  }
  const sources = [
    { source: route.status_source, status: selected },
    ...additional,
  ];
  return mergeIntentStatuses(intent, sources, { source: route.status_source });
}
