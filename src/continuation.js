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
    const owned = (spec?.gaps ?? []).filter((entry) => entry.owner === 'user');
    if (owned.length && !(spec?.gaps ?? []).some((entry) => entry.owner === 'agent')) {
      return decision('spec_decision', 'Show the unresolved Spec decisions; record only the user’s actual answers.', { gaps: owned.map((entry) => entry.code) });
    }
    return work('spec_authoring', 'Finish or repair the Spec and its export, preserving the user’s sources and decisions.');
  }
  if (suggestion?.command?.[0] === 'parallel' && suggestion.command[1] === 'start') {
    return work('parallel_dispatch', suggestion.why);
  }
  if (suggestion?.decision === 'path') return decision('path', 'Use the user’s chosen path from the conversation; ask only if they have not chosen it. The CLI does not record an eval path choice before packages exist.');

  const unfinished = (packages?.cases ?? []).filter((entry) => entry.errors || (entry.integration?.missing ?? []).some((item) => !['check', 'review'].includes(item)));
  const packageEdits = ['new', 'rebind', 'sync'].some((verb) => action('eval', verb)?.allowed);
  if (unfinished.length || packageEdits || !packages?.cases?.length) {
    return work('eval_authoring', 'Complete the packages’ inputs, environments, verifiers and independent evidence before handing off to runs.', { cases: unfinished.map((entry) => entry.id) });
  }
  const check = action('eval', 'check');
  if (check?.allowed) return work('eval_proof', 'Run the outstanding package proofs and wait for completion; reuse valid proofs. These test the verifier, not the application.');
  if (check && !check.allowed) return blocked(check.blocked_by.map((code) => ({ code })));

  // Light-tier baseline evidence can prove lines before a reviewer is needed.
  // In the full tier, readiness/plan gates may require review and confirmation first.
  const base = actions.find((entry) => entry.command[0] === 'run' && entry.command.includes('--baseline')
    && !entry.command.includes('--unavailable') && entry.allowed && entry.needed !== false);
  if (base) {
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
    case 'eval_authoring': selected = find('eval', ['new', 'rebind', 'sync']); break;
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
