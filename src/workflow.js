import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { changeDirectory, directSetup, readJSON, requireProject } from './project.js';
import { exportFacts, frozenSpec, validateSpec } from './spec.js';
import {
  checksConfirmation, eddDirectory, kitDirectory, kitSettings, legacyPackages, manualLines, unnamedMessage, unnamedPackages, unpackagedScenarios, validateEval,
} from './eval.js';
import { reviewEval } from './confirm.js';
import { changeEnvironment, normalizeEnvironment } from './change-environment.js';
import { inspectEnvironment } from './eval-environment.js';
import {
  acceptedBudgetFacts, acceptedHolding, budgetLimits, changeLock, codeIdentity, codeSnapshot, isLost, isTrial, latestValidBaseline, ledgerState, ledgerText, liveCase, pinnedStart, planNeeds, readRuns,
  referenceCandidate, restoreHint, runTools, sameCode, sameCodeResults, undecidedLive, usableRun, withHostNote,
} from './run.js';
import { HEAD_RUN_SITUATIONS, baselinePackagesDiffer, baselinePlanDiffers, loopInputs, loopStatus } from './loop.js';
import { readDecisions } from './records.js';
import { directFacts } from './direct.js';
import { parallelActive, parallelStatus, previouslyParallel } from './parallel.js';
import { changeRuntime, needsPreparation, requiresPreparation } from './prepare.js';
import { deferReasons, verificationStatus } from './runtime-receipt.js';
import { mapFacts as mapToolFacts } from './maptool.js';
import { continuationSuggestion, intentStatus, routeWorkflowIntent, workflowContinuation } from './continuation.js';

// The rules an action keeps or establishes, by name. Each command enforces
// its own; these names only say which one an action is about.
const RULES = {
  frozen_spec: 'later stages read one exported Spec, checked by digest',
  shared_code_matches_kit: 'every package runs the shipped helper and the kit\'s verifier code',
  checks_proved: 'every gating check comes out unknown when nothing is done, and can fail',
  expectations_before_results: 'expected baseline results are written before a baseline shows any',
  user_confirms_checks: 'only the user confirms the checks and the run plan',
  attempts_from_user: 'the number of attempts comes from the user\'s confirmation',
  network_sealed_or_live: 'a package that can reach outside networks declares a live dependency',
  baseline_on_start_code: 'a loop compares with a baseline on its start code, run with the confirmed plan',
  packages_fixed_in_loop: 'the confirmed packages and kit do not change while a loop runs',
  failures_count_on_same_code: 'a failure on the same code and packages always counts',
  final_run_when_results_vary: 'only a passing final run is accepted when results can vary',
  budget_stops_loop: 'a loop stops once its budget is used up',
  user_accepts: 'only the user accepts, declines or abandons',
  review_before_acceptance: 'an accepted run\'s code has a recorded final review',
  direct_tests_by_cli: 'in a direct loop only tests the CLI ran count, and a failure on the same code always counts',
  direct_seen_failing: 'a line holds by test evidence only when its tests failed before they passed; otherwise the user judges it',
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const codes = (gaps) => [...new Set((gaps ?? []).map((gap) => gap?.code).filter(Boolean))];
// A gap of another module without the pointers earlier releases attached.
const clean = (gap) => {
  if (!isRecord(gap)) return gap;
  const { route, resume, ...rest } = gap;
  return rest;
};
// A refusal another module threw, as gaps of the layer it came from.
const thrown = (error, layer) => (Array.isArray(error?.gaps) && error.gaps.length ? error.gaps.map(clean)
  : [{ code: error?.code ? String(error.code).toLowerCase() : 'unreadable', kind: 'technical', owner: 'agent', layer, message: error?.message ?? String(error) }]);
const nonEmpty = (entries) => Array.isArray(entries) ? entries.length > 0 : isRecord(entries) ? Object.keys(entries).length > 0 : Boolean(entries);

// Revalidate a saved design against the current Spec and kit without selecting
// a provider. Keep case content and project-supplied status out of the report.
function savedDesign(repo, name, records, source, draft, env) {
  if (!records || !source || !existsSync(path.join(records, 'design.json'))) return null;
  try {
    const { spec, browser, gaps, evidence, choice, input_plan } = inspectEnvironment(repo, name, { draft });
    if (spec !== source) return null;
    return {
      file: `.genesis/edd/${name}/design.json`, spec, draft, executable: false, evidence,
      status: gaps.length ? 'environment_pending' : 'design',
      ...(input_plan?.length ? { input_plan: input_plan.map(({ slot, record, status, type }) =>
        ({ slot, record, status, ...(type ? { type } : {}) })) } : {}),
      gaps: gaps.map(({ scenario, service, slot, scope, reason, origin, route }) => ({
        scenario, service, slot, scope, reason,
        ...(route && !origin ? { needs: 'Provide the required HTML page for this GET request.' } : {}),
      })),
      browser: browser.map(({ service, binding, access, transport, recording_required, next }) =>
        ({ service, binding, access, transport, recording_required, needs: next })),
      ...(env ? { env } : gaps.length ? { choice } : {}),
    };
  } catch (error) {
    if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
    // An invalid or stale design cannot change the available workflow.
    return null;
  }
}

// What the project, the change and its records say now, layer by layer, and
// every action the CLI would take now: who takes it, the rules it is about,
// the consent it needs, whether it ends a running loop, and the gaps that
// make the CLI refuse it. Read-only: nothing is written, and no stage or
// order is assumed. Each command still checks its own gates when it runs;
// blocked_by lists the gaps visible from here.
export function workflowStatus(repo, name, requested) {
  const directory = changeDirectory(repo, name);
  let backend = requested === 'daytona' ? requested : normalizeEnvironment(requested);
  const execution = (words) => {
    if (!backend || words.includes('--env') || words.includes('--unavailable') || words.includes('--defer')) return words;
    if (words[0] === 'run' && words[1] === 'start') {
      // Replaying an inherited Cloud suggestion must not turn the saved
      // preference into the legacy explicit --env instabox upload grant.
      return [...words, ...(backend === 'instabox' && !requested ? ['--authorize-upload'] : ['--env', backend])];
    }
    if (backend === 'instabox' && words[0] === 'eval' && words[1] === 'check') {
      return [...words, '--env', backend, '--plan-upload'];
    }
    if (backend !== 'daytona' && ((words[0] === 'run' && words[1] === 'verify') || (words[0] === 'eval' && words[1] === 'check'))) {
      return [...words, '--env', backend, ...(backend === 'instabox' ? ['--authorize-upload'] : [])];
    }
    return words;
  };
  const uploadNeeds = (command) => backend === 'instabox' && (command.includes('--authorize-upload') ||
    (command[0] === 'run' && command[1] === 'start' && !command.includes('--unavailable'))) ? ['upload_authorization'] : [];
  const cmd = (...words) => [...words.slice(0, 2), name, '--repo', repo, ...words.slice(2)];
  const actions = [];
  const action = (command, { by = 'agent', satisfies = [], needs = [], effect = null, blocked_by: blockedBy = [], ...facts } = {}) => {
    command = execution(command);
    actions.push({ command, by, satisfies, needs: [...needs, ...uploadNeeds(command)], effect, blocked_by: [...new Set(blockedBy)], allowed: blockedBy.length === 0, ...facts });
  };

  // The project itself.
  let project = null;
  const machineGaps = [];
  // Genesis Map, the tool, as files show it: a fact, and never a gap. EDD
  // works without it. (spec.map below is the Map a change recorded.)
  const map = mapToolFacts();
  try { project = requireProject(repo); } catch (error) {
    if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
    machineGaps.push({ code: 'project_uninitialized', kind: 'technical', owner: 'agent', layer: 'machine', message: error.message, path: 'openspec/' });
  }
  if (!project) {
    action(['init', '--repo', repo, '--mode', '<new|existing>'], { satisfies: [], needs: ['the project mode: new or existing'] });
    return { schema: 'genesis-edd.workflow-status/1', change: name,
      layers: { spec: null, packages: null, confirmation: null, baseline: null, loop: null, ledger: null, direct: null, machine: { project: null, map, gaps: machineGaps } },
      gaps: machineGaps, must_show: {}, actions, continuation: { state: 'continue', reason: 'project_setup', message: 'Initialize the project using the user’s requested scope.' },
      suggestion: { command: actions[0].command, why: 'Genesis EDD is not initialized in this project.' } };
  }

  // Spec: the change folder, its current export by digest, and, when the
  // draft is not that export, the draft as `spec export` would read it.
  const folder = `openspec/changes/${name}/`;
  const exists = existsSync(directory);
  const hasOpenspec = exists && existsSync(path.join(directory, '.openspec.yaml'));
  const hasRecord = exists && existsSync(path.join(directory, 'genesis.json'));
  let context = null;
  if (hasRecord) {
    try { context = readJSON(path.join(directory, 'genesis.json')); } catch { /* spec validate names it */ }
  }
  const current = exists ? exportFacts(repo, name) : { id: null, file: null, source: null, at: null, drift: null, requirements: null, excluded: [], gaps: [], warnings: [] };
  const frozen = exists ? frozenSpec(repo, name) : { gaps: [], handoff: undefined };
  const handoff = frozen.handoff ?? null;
  const exportedBefore = exists && (existsSync(path.join(directory, 'exports.jsonl'))
    || (existsSync(path.join(directory, 'handoffs')) && readdirSync(path.join(directory, 'handoffs')).some((file) => file.endsWith('.json'))));
  let draft = null;
  const specGaps = [];
  if (!exists) {
    specGaps.push({ code: 'change_missing', kind: 'artifact', owner: 'agent', layer: 'spec', message: `${folder} does not exist.`, path: folder });
  } else if (!handoff) {
    specGaps.push(...frozen.gaps.map(clean));
    if (hasOpenspec && hasRecord) {
      try {
        const validation = validateSpec(repo, name);
        draft = { valid: validation.valid, ready_for_export: validation.ready_for_eval_design, errors: validation.errors ?? [], blockers: validation.blockers ?? [],
          ...(validation.workflow && { workflow_version: validation.workflow.version }),
          excluded: validation.excluded ?? [], map_differs: validation.map_differs ?? [], gaps: (validation.gaps ?? []).map(clean), warnings: validation.warnings ?? [] };
        specGaps.push(...draft.gaps);
      } catch (error) {
        if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
        specGaps.push(...thrown(error, 'spec'));
      }
    }
  }
  const mapFacts = handoff?.handoff?.context?.map ?? context?.map ?? null;
  const spec = {
    change_folder: exists ? folder : null, openspec_change: hasOpenspec, genesis_record: hasRecord,
    adopted: Boolean(context?.adopted ?? handoff?.handoff?.context?.adopted),
    export: current.id ? { id: current.id, file: current.file ? path.relative(repo, current.file).split(path.sep).join('/') : null, source: current.source, at: current.at } : null,
    export_holds: Boolean(handoff), drift: current.drift ?? null,
    requirements: handoff ? handoff.handoff.requirements.map((requirement) => requirement.id) : null,
    excluded: handoff ? handoff.handoff.excluded ?? [] : draft?.excluded ?? [],
    map: isRecord(mapFacts) && mapFacts.status === 'available'
      ? { freshness: mapFacts.freshness ?? null, mode: mapFacts.mode ?? null, analysis_status: mapFacts.analysis_status ?? null, coverage_scope: mapFacts.coverage_scope ?? null }
      : null,
    draft, warnings: current.warnings ?? [], gaps: specGaps,
  };

  // The change's records and the project kit under .genesis/ are read only
  // inside the project. Through a symbolic link nothing there is read: that
  // is a gap, and the layers those records make stay empty.
  let records = null;
  try {
    records = eddDirectory(repo, name);
    kitDirectory(repo);
    backend ??= changeEnvironment(repo, name);
  } catch (error) {
    if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
    records = null;
    machineGaps.push({ code: 'records_unreadable', kind: 'technical', owner: 'user', layer: 'machine', path: '.genesis/',
      message: `${error?.message ?? String(error)}. The eval packages, the kit and the run, loop and confirmation records of this change are not read through it, so those layers are empty.` });
  }

  // The direct loop: what direct.json and its runs say. While one is live,
  // or accepted for this export, the eval path is not what the change waits
  // on, and Docker and Harbor are not missing for it.
  let direct = null;
  if (records) {
    try { direct = directFacts(repo, name, handoff?.id ?? null); } catch (error) {
      if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
    }
  }
  const directRunning = direct?.state === 'live';
  const directDone = direct?.state === 'accepted' && direct.of_current_export;

  // Machine: Docker and Harbor, Git, and the project's mode.
  const onDirectPath = directRunning || directDone;
  const tools = !onDirectPath && (records || backend) ? runTools(backend) : { docker: null, gaps: [] };
  machineGaps.push(...tools.gaps.map(clean));
  const code = codeSnapshot(repo).snapshot;
  const setup = !onDirectPath && directSetup(repo, context?.project_mode ?? project.mode, code);
  if (!code.digest) machineGaps.push({ code: 'git_missing', kind: 'technical', owner: 'user', layer: 'machine',
    message: setup?.message ?? 'Git cannot pin the code in this work tree. Check the repository and project path.' });
  const machine = { project: { mode: project.mode }, harbor: tools.harbor ?? null, docker: tools.docker, git: code.changed_files !== null, map, gaps: machineGaps };
  if (setup) machine.direct_setup = setup;
  const toolCodes = codes(tools.gaps);
  if (backend) machine.backend = backend;
  const proofProvider = backend === 'daytona' ? undefined : backend;

  // Loop: the latest loop of the change, whatever export it ran for.
  let status = null;
  const loopGaps = [];
  if (records) {
    try { status = loopStatus(repo, name); } catch (error) {
      if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
      // No loop has started: that is a fact, not a gap.
      const noLoop = Array.isArray(error?.gaps) && error.gaps.length > 0 && error.gaps.every((gap) => gap?.code === 'loop_missing');
      if (!noLoop) loopGaps.push(...thrown(error, 'loop'));
    }
  }
  const phase = status?.phase ?? null;
  const running = phase === 'live' || phase === 'closing';
  // The change is accepted and its loop ran on another machine: only the
  // committed acceptance is here, so the proofs and the baseline it rests on
  // are not wanted again.
  const acceptedElsewhere = status?.situation?.local_records === false;
  const ofExport = Boolean(status && handoff && status.loop?.spec === handoff.id);
  let lock = null;
  if (records) {
    try { lock = changeLock(repo, name, { spec: handoff?.id ?? null }); } catch { /* run start reports it */ }
  }
  if (lock) loopGaps.push(clean(lock));
  if (status?.gates?.head_run && running) loopGaps.push(clean(status.gates.head_run));
  const loop = status ? {
    phase, situation: status.situation ?? null, of_current_export: ofExport, started_at: status.loop?.started_at ?? null, spec: status.loop?.spec ?? null,
    baseline: status.loop?.baseline ?? null, start_code: status.loop?.start_code ?? null, worktree_moved: status.loop?.worktree_moved ?? null,
    moved_files: status.loop?.moved_files ?? [], pre_loop: status.loop?.pre_loop ?? null, consent: status.loop?.consent ?? null, tier: status.loop?.tier ?? null,
    run_plan: status.loop?.run_plan ?? null, budget: status.loop?.budget ?? null, budget_original: status.loop?.budget_original ?? null,
    budget_revisions: status.loop?.budget_revisions ?? [], used: status.loop?.used ?? null, exhausted: status.loop?.exhausted ?? null,
    final: status.final ?? null, partial_runs: status.partial_runs ?? 0, partial_since_full: status.partial_since_full ?? [],
    selection: status.selection ?? { misses: [], blocked_by: [] }, ended: status.ended ?? null, stop: status.stop ?? null, accepted: status.accepted ?? false, acceptance: status.acceptance ?? null,
    declined: status.declined ?? null, abandoned: status.abandoned ?? null, review: status.review ?? null, map_scope: status.map_scope ?? null, disputes: status.disputes ?? [], tests: status.tests ?? [],
    gates: status.gates ?? null, obligations: status.obligations ?? [], warnings: status.warnings ?? [], change_lock: lock, gaps: loopGaps,
  } : { phase: null, change_lock: lock, gaps: loopGaps };

  // Packages: what validateEval reads against the export, or the draft.
  let evals = null;
  const packageGaps = [];
  if (exists && records) {
    try { evals = validateEval(repo, name, { proofProvider }); } catch (error) {
      if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
      packageGaps.push(...thrown(error, 'package'));
    }
  }
  const cases = evals?.cases ?? [];
  let prepared, verification;
  if (handoff && records && !directRunning && !directDone) {
    try {
      prepared = changeRuntime(repo, name);
      verification = verificationStatus(repo, name, handoff.id, prepared, code.digest, proofProvider);
    } catch (error) { packageGaps.push(...thrown(error, 'kit')); }
  }
  const needsVerify = !cases.length && prepared?.verifyBeforeAuthoring && !['verified', 'deferred'].includes(verification?.status);
  const verify = execution(cmd('run', 'verify', '--input', '<safe-request.json>'));
  const caseGaps = (code) => (evals?.gaps ?? []).filter((gap) => gap.code === code).map((gap) => gap.case).filter(Boolean);
  if (evals) packageGaps.push(...evals.gaps.filter((gap) => gap.layer !== 'spec' || gap.case).map(clean));
  const unnamed = exists && evals ? unnamedPackages(repo, name) : [];
  const unpackaged = handoff && evals ? unpackagedScenarios(repo, name, handoff.handoff) : [];
  const checkable = cases.filter((item) => !item.errors?.length && item.integration?.state !== 'ready' && Array.isArray(item.integration?.missing)
    && item.integration.missing.includes('check') && item.integration.missing.every((entry) => ['check', 'review'].includes(entry))).map((item) => item.id);
  const ready = cases.filter((item) => item.integration?.state === 'ready' && !item.draft_bound && !item.errors?.length);
  const editingEndsLoop = running && ofExport;
  const packages = evals ? {
    read_against: evals.spec ? 'export' : evals.draft ? 'draft' : null, spec: evals.spec, draft: evals.draft ?? null,
    valid: evals.valid, business_ready: evals.business_ready, ready_for_run: evals.ready_for_run,
    cases: cases.map((item) => ({ id: item.id, status: item.status ?? null, integration: item.integration ? { state: item.integration.state, missing: item.integration.missing ?? [] } : null,
      live: Boolean(item.live), sealed: item.sealed?.value ?? null, draft_bound: item.draft_bound === true, adapter: item.adapter ?? null, errors: item.errors?.length ?? 0,
      ...(item.steps?.length ? { steps: item.steps } : {}) })),
    coverage: evals.coverage ?? null, tier: evals.tier ? { eligible: evals.tier.eligible, readiness: evals.tier.readiness, reasons: evals.tier.reasons ?? [] } : null,
    unpackaged_scenarios: unpackaged, unnamed_folders: unnamed, ...(unnamed.length ? { unnamed_note: unnamedMessage(unnamed).problem } : {}),
    waiting_for_check: checkable, stale: caseGaps('case_stale'), draft_bound: caseGaps('draft_bound'), shared_code_mismatch: caseGaps('shared_code_mismatch'),
    then_conflict: [...new Set(caseGaps('then_conflict'))], expected_results_exposed: [...new Set(caseGaps('expected_results_exposed'))],
    legacy: legacyPackages(evals), manual_lines: manualLines(evals).map((row) => ({ case: row.case, then: row.then })),
    // Editing a package or the kit while a loop of this export runs ends it.
    editing_ends_loop: editingEndsLoop,
    warnings: evals.warnings ?? [], gaps: packageGaps,
  } : { gaps: packageGaps };

  // Confirmation: the user's checks confirmation of this export, and what
  // eval review would show before the next one.
  const confirmations = handoff && records ? checksConfirmation(repo, name, handoff.id) : null;
  const latest = confirmations?.latest ?? null;
  const confirmationGaps = [];
  if (confirmations?.gap) confirmationGaps.push(clean(confirmations.gap));
  if (handoff && cases.length && confirmations?.unconfirmed) confirmationGaps.push(clean(confirmations.unconfirmed));
  let review = null;
  if (handoff && cases.length) {
    try { review = reviewEval(repo, name); } catch (error) {
      if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
      confirmationGaps.push(...thrown(error, 'confirmation'));
    }
  }
  const confirmation = handoff ? {
    latest: latest ? { id: latest.id, at: latest.confirmed?.at ?? null, by: latest.confirmed?.by ?? null, kind: latest.confirmed?.kind ?? null,
      tier: latest.run_plan?.tier ?? 'full', attempts: latest.run_plan?.attempts ?? null, agent: latest.run_plan?.agent ?? null, model: latest.run_plan?.model ?? null,
      budget: latest.run_plan?.budget ?? null, start_loop: latest.start_loop === true, stop_on_stuck: latest.stop_on_stuck === true, judge_gating: latest.judge_gating ?? [] } : null,
    current: Boolean(confirmations?.current),
    changed_since: confirmations?.match && !confirmations.match.matches ? confirmations.match.packages.map((entry) => entry.id) : [],
    review: review ? { must_decide: review.must_decide.map((item) => item.code), shown: review.shown, confirm: review.confirm, run_plan_tier: review.run_plan?.tier ?? null,
      delivery: review.delivery, gaps: codes(review.gaps) } : null,
    gaps: confirmationGaps,
  } : null;

  // Baseline: the latest base record of this export, how it stands against
  // the packages, the plan and the code, and the start code a new loop keeps.
  const runsDirectory = records ? path.join(records, 'runs') : null;
  const runs = records ? readRuns(runsDirectory) : [];
  const pin = handoff && records ? pinnedStart(repo, name) : null;
  const baselineGaps = [];
  let baseline = null;
  if (handoff && records) {
    const { base, later } = latestValidBaseline(runs.filter(usableRun), handoff.id);
    const differ = base?.is_baseline && !base.baseline_mismatch?.length ? baselinePackagesDiffer(base, cases) : null;
    const planDiffers = base && latest && !base.baseline_mismatch?.length && evals ? baselinePlanDiffers(evals, base, latest, { undecided: undecidedLive(base, cases.filter((item) => item.integration?.state === 'ready')).length > 0 }) : null;
    if (!base) baselineGaps.push({ code: 'baseline_missing', kind: 'artifact', owner: 'agent', layer: 'baseline', message: 'No baseline of this Spec export is recorded.' });
    if (base?.baseline_mismatch?.length) baselineGaps.push({ code: 'baseline_mismatch', kind: 'artifact', owner: 'agent', layer: 'baseline', run: base.run_id, mismatch: base.baseline_mismatch,
      message: `The baseline ${base.run_id} did not behave as declared.` });
    if (differ) baselineGaps.push(clean(differ));
    if (planDiffers) baselineGaps.push(clean(planDiffers));
    const onCode = base ? sameCode(base.code_snapshot, code, repo) : null;
    const onPin = base && pin ? sameCode(base.code_snapshot, pin.start, repo) : null;
    baseline = {
      recorded: base ? { run_id: base.run_id, started_at: base.started_at ?? null, is_baseline: Boolean(base.is_baseline), unavailable_reason: base.baseline_unavailable_reason ?? null,
        code: { commit: base.code_snapshot?.commit ?? null, digest: codeIdentity(base.code_snapshot, repo) }, on_code_now: onCode, on_start_code: onPin,
        packages_differ: Boolean(differ), plan_differs: Boolean(planDiffers), mismatch: base.baseline_mismatch ?? [] } : null,
      later_attempts: later.map((run) => run.run_id),
      start_code: pin ? { loop_started_at: pin.loop?.started_at ?? null, commit: pin.start?.commit ?? null, digest: pin.start?.digest ?? null, restore: restoreHint(name, pin.loop, null),
        code_is_start: sameCode(code, pin.start, repo) === true } : null,
      code_now: { commit: code.commit ?? null, digest: code.digest ?? null, uncommitted: code.changed_files?.length ?? null },
      expectations_file: existsSync(path.join(records, 'baseline-expectations.json')),
      gaps: baselineGaps,
    };
  }

  // Ledger: every run the run index or a folder keeps, and the failures on
  // the code as it is now, which always count.
  const ledgerRead = records ? ledgerState(runsDirectory) : null;
  const ledgerGaps = ledgerRead?.index_missing ? [{ code: 'ledger_index_missing', kind: 'business', owner: 'user', layer: 'ledger', message: ledgerText(ledgerRead) }] : [];
  const nowCode = codeIdentity(code, repo);
  const failuresNow = new Map();
  if (handoff && records && nowCode) {
    for (const entry of sameCodeResults(repo, runsDirectory, handoff.id, runs).filter((item) => item.code === nowCode && item.result === 'fail')) {
      const key = `${entry.case}\n${entry.check}`;
      const held = failuresNow.get(key) ?? { case: entry.case, check: entry.check, failures: 0, runs: new Set() };
      held.failures += 1;
      held.runs.add(entry.run_id);
      failuresNow.set(key, held);
    }
  }
  const sides = (side) => runs.filter((run) => (side === 'trial' ? isTrial(run) : run.side === side)).length;
  const ledger = !ledgerRead ? { gaps: ledgerGaps } : {
    latest: runs.length ? { run_id: runs.at(-1).run_id, side: runs.at(-1).side,
      of_current_export: runs.at(-1).spec_snapshot?.sha256 === handoff?.id,
      unfinished: ledgerRead.interrupted.some((entry) => entry.run_id === runs.at(-1).run_id) } : null,
    runs: { base: sides('base'), head: sides('head'), trial: sides('trial'), lost: runs.filter(isLost).map((run) => run.run_id),
      interrupted: runs.filter((run) => !usableRun(run) && !isLost(run)).map((run) => run.run_id) },
    index_exists: ledgerRead.index_exists, index_missing: ledgerRead.index_missing, unindexed: ledgerRead.unindexed, altered: ledgerRead.altered,
    broken_lines: ledgerRead.broken_lines, text: ledgerText(ledgerRead),
    failures_on_code_now: [...failuresNow.values()].map((entry) => ({ case: entry.case, check: entry.check, failures: entry.failures, runs: [...entry.runs].sort() })),
    gaps: ledgerGaps,
  };

  // The actions, each with the gaps that refuse it now.
  const specCodes = codes(specGaps);
  const exportBlocked = handoff ? [] : specCodes.filter((entry) => entry !== 'handoff_missing');
  const endsLoop = running && !status?.accepted;
  const ordered = handoff?.handoff.workflow || draft?.workflow_version;
  const author = ordered ? cmd('eval', 'new', '--journey', '--case-brief') : cmd('eval', 'new');
  if (!exists) {
    action(cmd('spec', 'new'), { satisfies: [], needs: [] });
    action([...cmd('spec', 'import'), '--handoff', '<file>'], { satisfies: ['frozen_spec'] });
  } else {
    if (hasOpenspec && !hasRecord) action([...cmd('spec', 'new'), '--adopt'], { satisfies: [], note: 'records Genesis state for an existing OpenSpec change; its requirements stay proposed until the user confirms them in the Spec' });
    if (hasRecord && !exportedBefore) action([...cmd('spec', 'remap'), '--map', '<business-map.json>'], { satisfies: [] });
    if (hasOpenspec && hasRecord && !handoff) {
      action(cmd('spec', 'export'), { satisfies: ['frozen_spec'], effect: endsLoop || directRunning ? 'ends_loop' : null,
        blocked_by: draft ? codes(draft.gaps) : exportBlocked });
    }
    action([...cmd('spec', 'import'), '--handoff', '<file>'], { satisfies: ['frozen_spec'], effect: (endsLoop || directRunning) && handoff ? 'ends_loop' : null });
  }
  if (exists && evals) {
    if (handoff && unpackaged.length) {
      action(author, { satisfies: [], effect: ordered ? null : editingEndsLoop ? 'ends_loop' : null, scenarios: unpackaged.length,
        blocked_by: needsVerify ? ['runtime_verification_required'] : !cases.length && requiresPreparation(repo, name) ? ['runtime_missing'] : [] });
    }
    if (!handoff && draft?.valid && (!ordered || draft.ready_for_export)) action([...author, '--draft'], { satisfies: [], note: 'packages bound to a draft can be validated and proved, not confirmed, baselined or run' });
    if (handoff && (packages.stale.length || packages.draft_bound.length)) {
      action(cmd('eval', 'rebind'), { satisfies: ['frozen_spec'], effect: editingEndsLoop ? 'ends_loop' : null, cases: [...new Set([...packages.stale, ...packages.draft_bound])] });
    }
    if (packages.shared_code_mismatch.length) {
      action(cmd('eval', 'sync'), { satisfies: ['shared_code_matches_kit'], effect: editingEndsLoop ? 'ends_loop' : null, cases: packages.shared_code_mismatch });
    }
    if (checkable.length) {
      const probeCodes = backend === 'daytona' ? ['proof_environment_required'] : toolCodes;
      if (backend === 'daytona') packageGaps.push({ code: 'proof_environment_required', kind: 'technical', owner: 'user', layer: 'package',
        message: 'Select Cloud or Docker to prove packages. Daytona supports run start only.' });
      const preview = backend === 'instabox';
      action(cmd('eval', 'check'), { satisfies: [preview ? 'upload_plan' : 'checks_proved'],
        blocked_by: [...(preview ? [] : probeCodes), ...(handoff || evals.draft ? [] : exportBlocked)], cases: checkable,
        ...(preview ? { note: 'Preview only. Complete independent reviews and combine grouped answers first. Check remaining quota. Obtain one approval for the exact batch, then replace --plan-upload with --approved-plan <plan.digest> --authorize-upload.' } : {}),
        ...(acceptedElsewhere ? { needed: false, note: 'the change is accepted, and its proofs were recorded where the loop ran; proving the packages here is optional' } : {}) });
    }
  }
  if (handoff && cases.length) {
    action(cmd('eval', 'review'), { satisfies: [], note: 'read-only: the lines, must_decide and must_show a confirmation is made on' });
    const confirmBlocked = codes(review?.gaps ?? packageGaps.filter((gap) => gap.code !== 'integration_pending'));
    action([...cmd('eval', 'confirm'), '--verdicts', '<review.json>', '--by', '<user>', '--ref', '<where they said so>'], {
      by: 'user', satisfies: ['user_confirms_checks', 'attempts_from_user', 'network_sealed_or_live', 'checks_proved'],
      needs: ['user consent: the checks, their verdicts and the run plan, as must_show lists them',
        ...(running && ofExport && confirmation?.current ? ['a confirmation with another plan or tier ends the running loop'] : [])],
      flags: review?.confirm?.flags ?? ['--start-loop', '--stop-on-stuck', '--judge-gating CASE:THEN'],
      effect: running && ofExport && !confirmation?.current ? 'ends_loop' : null, blocked_by: confirmBlocked, needed: !confirmation?.current });
  }

  // Runs. A model-calling run before any confirmation of the export needs
  // the user's cost approval.
  const kitModel = records ? kitSettings(repo).model ?? null : null;
  const modelCalling = ready.some(liveCase) || Boolean(kitModel);
  const costNeeds = modelCalling && !latest ? ['user cost approval: --approved-by NAME --ref REF'] : [];
  const runGaps = codes((evals?.gaps ?? []).filter((gap) => gap.code !== 'integration_pending'));
  const noReady = evals && !ready.length ? ['no_runnable_case'] : [];
  const needs = evals ? planNeeds(cases, ready, latest?.run_plan?.model ?? kitModel) : { needed: false };
  const undecided = needs.needed && (latest?.run_plan?.attempts ?? null) === null ? ['attempts_undecided'] : [];
  // Said with every action that runs packages: the host variables the
  // packages a run would start declare, and that the user's allowance, never
  // part of a command listed here, goes in --allow-env.
  const hosts = evals ? withHostNote(repo, name, ready.map((item) => item.id)) : {};
  if (handoff && evals && !running) {
    const offCode = Boolean(pin) && sameCode(code, pin.start, repo) !== true;
    const lightExisting = evals.tier?.readiness === 'light' && project.mode === 'existing';
    // A baseline is wanted while none stands for the packages, the plan and
    // the start code as they are now, unless the change was accepted on
    // another machine.
    const needed = !acceptedElsewhere && (baselineGaps.length > 0 || (Boolean(pin) && baseline?.recorded?.on_start_code === false));
    // Code the user accepted for this export holds the change: a base record
    // on it would describe the change, not the code before it. `run start`
    // refuses it the same way, outside --at-start.
    const holdsAccepted = Boolean(acceptedHolding(repo, name, handoff.id));
    // A baseline that runs reads the expected results only from --expect.
    const expects = baseline?.expectations_file ? ['--expect', `.genesis/edd/${name}/baseline-expectations.json`] : [];
    action([...cmd('run', 'start'), '--baseline', ...expects], {
      satisfies: ['baseline_on_start_code', 'expectations_before_results'], needs: costNeeds, ...hosts,
      blocked_by: [...runGaps, ...noReady, ...toolCodes, ...undecided, ...(offCode ? ['baseline_after_change'] : []), ...(holdsAccepted ? ['code_holds_accepted_change'] : [])], needed });
    if (pin && offCode) {
      action([...cmd('run', 'start'), '--baseline', '--at-start', ...expects], { satisfies: ['baseline_on_start_code', 'expectations_before_results'], needs: costNeeds, ...hosts,
        blocked_by: [...runGaps, ...noReady, ...toolCodes, ...undecided], needed });
    }
    if (!ready.length || project.mode === 'new') {
      action([...cmd('run', 'start'), '--baseline', '--unavailable', 'no_implementation'], { satisfies: ['baseline_on_start_code'],
        blocked_by: [...runGaps, ...(lightExisting ? ['light_baseline_required'] : []), ...(offCode ? ['baseline_after_change'] : []), ...(holdsAccepted ? ['code_holds_accepted_change'] : [])], needed });
    }
  }
  if (handoff && evals) {
    const trialGaps = codes((evals.gaps ?? []).filter((gap) => !gap.case && !['integration_pending', 'scenario_uncovered', 'requirement_uncovered', 'then_uncovered', 'case_draft', 'cases_missing'].includes(gap.code)));
    const fit = cases.filter((item) => !item.errors?.length && !item.draft_bound);
    // The loop of this export once the user accepted it, while that
    // acceptance covers it: it is no running loop (in_loop stays false), but
    // `run start` still records head runs and trials in it, and its budget
    // counts them. The note of each run action says so, with what the loop
    // has used and what a used-up budget leads to.
    const acceptedLoop = phase === 'done' && ofExport && !acceptedElsewhere && !status.abandoned && !status.loop?.recovered_from && Boolean(status.loop?.budget);
    const budgetFacts = acceptedLoop ? acceptedBudgetFacts(status.loop.budget, status.loop.used) : null;
    const budgetNote = (what, partial = false) => `the user accepted this loop, and ${what} still counts in its budget (${budgetLimits(status.loop.budget)})${partial
      ? `: it is no full run${typeof status.loop.budget.run_minutes === 'number' ? ', and its run minutes count' : ''}` : ''}. The loop has used ${budgetFacts.used}${budgetFacts.reached
      ? ', so the budget is used up' : `, which leaves ${budgetFacts.left}`}. ${budgetFacts.end}`;
    // A trial runs every structurally valid package, ready or not.
    const trialHosts = withHostNote(repo, name, fit.map((item) => item.id));
    action([...cmd('run', 'start'), '--trial'], { satisfies: ['failures_count_on_same_code'], needs: costNeeds, ...trialHosts,
      blocked_by: [...trialGaps, ...(fit.length ? [] : ['no_trial_case']), ...toolCodes, ...(lock ? ['change_locked'] : []),
        ...(running && ofExport && status.gates?.head_run ? [status.gates.head_run.code] : [])],
      ...((running && ofExport) || acceptedLoop ? { spends: 'loop_budget' } : {}), never: ['baseline', 'loop run', 'accepted run', 'proof'],
      ...(acceptedLoop ? { note: budgetNote('a trial made now') } : {}) });
    if (pin && lock) action([...cmd('run', 'start'), '--trial', '--at-start'], { satisfies: ['failures_count_on_same_code'], needs: costNeeds, ...trialHosts, blocked_by: [...trialGaps, ...toolCodes] });
    const inLoop = running && ofExport;
    const headBlocked = inLoop
      ? [...(status.gates?.head_run ? [status.gates.head_run.code] : []), ...runGaps, ...noReady, ...toolCodes]
      : [...(lock ? ['change_locked'] : []), ...(baseline?.recorded ? [] : ['baseline_missing']), ...runGaps, ...noReady, ...toolCodes];
    // needed says the workflow waits for this action. In a loop that is so
    // while its situation leads to another head run, and no longer once a
    // full run passed on this code and the review and the acceptance are
    // what is left: another run of that code would only add to its count.
    action(cmd('run', 'start'), { satisfies: inLoop ? ['failures_count_on_same_code', 'budget_stops_loop', 'final_run_when_results_vary'] : ['failures_count_on_same_code'],
      needs: inLoop ? [] : costNeeds, ...hosts, blocked_by: headBlocked, in_loop: inLoop, needed: inLoop && HEAD_RUN_SITUATIONS.includes(status.situation?.code),
      ...(inLoop ? { spends: 'loop_budget', role: status.situation?.code === 'final_run_due' ? 'final' : null }
        : acceptedLoop ? { acceptance: false, spends: 'loop_budget', note: budgetNote('a run made now') }
          : { acceptance: false, note: 'a pass outside a loop is a comparison, not acceptance' }) });
    // The same run of the affected packages only: never needed and never
    // the suggestion. It is offered when the head run is, once a run of this
    // export could serve as a reference, until a full run of the loop shows
    // a result that changed although the build identity did not, and not for
    // the final run. Those two are what loop status says of the loop of this
    // export, as `run start --affected` reads them: also after the loop's
    // acceptance and when it is known from its runs only, until the user
    // abandons the change. Which packages it would run only the command
    // says: it builds the images, and this status builds nothing.
    const ofExportRuns = runs.filter((run) => run.spec_snapshot?.sha256 === handoff.id);
    const selecting = ofExport && !status.abandoned ? status : null;
    if (!backend || backend === 'docker') action([...cmd('run', 'start'), '--affected'], { satisfies: ['failures_count_on_same_code'], needs: inLoop ? [] : costNeeds, ...hosts,
      blocked_by: [...headBlocked, ...(ofExportRuns.some(referenceCandidate) ? [] : ['no_reference']), ...(selecting?.selection?.blocked_by ?? []),
        ...(selecting?.final?.needed && selecting.final.pending ? ['affected_final_run'] : [])],
      in_loop: inLoop, needed: false, ...(inLoop ? { spends: 'loop_budget' } : { acceptance: false, ...(acceptedLoop ? { spends: 'loop_budget' } : {}) }), never: ['pass', 'accepted run', 'iteration'],
      note: `runs the packages the CLI cannot show to be out of the change's reach: those whose build identity does not decide (one with a live dependency, for example, runs every time) and those with no earlier run that holds complete results under it. It never passes, and a package it leaves out gets no result from it. The command itself reports which packages it would run.${acceptedLoop
        ? ` Here ${budgetNote('this run', true)}` : ''}` });
  }

  // The loop: starting one, and what a running one allows.
  if (handoff && evals && !(running && ofExport)) {
    let inputs = null;
    try { inputs = loopInputs(repo, name, { latest: true }); } catch (error) {
      if (error?.code === 'RUNTIME_INSIDE_PROJECT') throw error;
    }
    const startGaps = [...codes(inputs?.gaps ?? []), ...(ledgerRead?.index_missing ? ['ledger_index_missing'] : [])];
    // The user's consent comes with --by and --ref, or from the latest
    // confirmation when it covers the packages as they are, recorded
    // --start-loop, and no loop started since.
    const covering = confirmations?.current ?? null;
    const confirmedAt = Date.parse(covering?.confirmed?.at);
    let startedSince = false;
    if (Number.isFinite(confirmedAt)) {
      const chain = status?.loop?.started_at ? [status.loop.started_at] : [];
      const decisions = readDecisions(records).entries;
      startedSince = chain.some((at) => Date.parse(at) > confirmedAt) || decisions.some((entry) => entry.type === 'loop_start' && Date.parse(entry.at) > confirmedAt);
    }
    const viaConfirmation = covering?.start_loop === true && !startedSince;
    action([...cmd('loop', 'start'), ...(viaConfirmation ? [] : ['--by', '<user>', '--ref', '<where they said so>'])], {
      by: 'user', satisfies: ['baseline_on_start_code', 'packages_fixed_in_loop', 'budget_stops_loop'],
      needs: [viaConfirmation ? `user consent: recorded by checks confirmation ${covering.id}` : 'user consent: starting a loop, recorded with --by and --ref',
        'user consent with --by and --ref for a budget above the confirmed one'],
      blocked_by: startGaps, start_code: pin ? 'pinned' : 'baseline', consent_recorded: viaConfirmation, needed: !(ofExport && phase === 'done') });
  }
  if (status) {
    const loopCmd = (...words) => cmd('loop', ...words);
    if (running) {
      if (status.review?.run_id) {
        action([...loopCmd('review'), '--run', status.review.run_id, '--answers', '<file>', '--reviewer', '<subagent|human|genesis|self>'], {
          satisfies: ['review_before_acceptance'], needs: status.review.flips?.length ? ['an explanation for every check that went from not passing to passing'] : [] });
      }
      const candidate = (status.obligations ?? []).find((entry) => entry.kind === 'consent' && entry.decision === 'acceptance');
      if (candidate) {
        action([...loopCmd('accept'), '--run', candidate.run_id, '--by', '<user>', '--ref', '<where they said so>'], { by: 'user',
          satisfies: ['user_accepts', 'review_before_acceptance', 'final_run_when_results_vary'], needs: ['user consent: acceptance, after must_show'],
          blocked_by: codes(status.gates?.accept ?? []) });
      }
      action([...loopCmd('end'), '--reason', '<text>'], { satisfies: [], effect: 'ends_loop', needed: false });
      action([...loopCmd('decline'), '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['user_accepts'], needs: ['user consent: declining this loop'], effect: 'ends_loop', needed: false });
      action([...loopCmd('budget'), '--max-iterations', '<n>', '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['budget_stops_loop'], needs: ['user consent: a new budget'],
        needed: Boolean(status.loop?.exhausted) });
      action([...loopCmd('dispute'), '--check', '<case:check>', '--evidence', '<file>'], { satisfies: [], needs: ['the user rules on it'], needed: false });
      for (const dispute of (status.disputes ?? []).filter((entry) => !entry.ruling)) {
        action([...loopCmd('dispute'), '--resolve', dispute.id, '--ruling', '<accept|reject>', '--by', '<user>', '--ref', '<where they said so>'], { by: 'user',
          satisfies: ['packages_fixed_in_loop'], needs: ['user consent: the ruling'], note: 'an accepted dispute agrees to a package change; the change itself ends the loop' });
      }
      const unreported = (status.runs ?? []).filter((run) => run.report === 'missing').at(-1);
      if (unreported) action([...loopCmd('report'), '--run', unreported.run_id], { satisfies: [] });
    } else if (phase === 'ended' && status.ended?.reason === 'stop_budget') {
      action([...loopCmd('budget'), '--max-iterations', '<n>', '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['budget_stops_loop'],
        needs: ['user consent: a new budget, which lets this loop go on'] });
    }
    // A loop that ended without an acceptance that covered it still takes the
    // user's refusal, while none is recorded for it and loop.json can keep it.
    if (phase === 'ended' && (!status.accepted || status.acceptance?.outdated) && !status.declined && !status.loop?.recovered_from) {
      action([...loopCmd('decline'), '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['user_accepts'], needs: ['user consent: declining this loop'], needed: false,
        note: 'records the refusal and the run it is of; the loop has ended already' });
    }
    action([...loopCmd('tests'), '--command', '<text>', '--exit-code', '<n>'], { satisfies: [], note: 'records the project\'s own test run as the agent\'s record', needed: false });
  }
  // The direct path. Offered on an export with no eval package, no checks
  // confirmation and no loop running; while a direct loop is live, its own
  // commands, and the eval path's are not needed.
  const parallel = handoff && records && parallelActive(repo, name, handoff.id) ? parallelStatus(repo, name, handoff) : null;
  const parallelEligible = project.mode === 'new' && handoff?.handoff.context.project_mode === 'new';
  const redispatch = records && parallelEligible && !parallel && !running && !lock && !directRunning && !directDone
    && !runs.some((run) => run.spec_snapshot?.sha256 === handoff.id) && previouslyParallel(repo, name, handoff.id);
  if (redispatch) action(cmd('parallel', 'start'), { note: 'Dispatch both roles again using the updated Spec.' });
  const pathOpen = Boolean(handoff) && !redispatch && !parallel && !running && !directRunning && !latest && !cases.length;
  const needsRuntime = pathOpen && needsPreparation(repo, name);
  if (pathOpen) {
    if (needsRuntime) {
      action(cmd('inspect'), { note: 'Use the prepare skill to review the entry point and propose a runtime before authoring evals.', needed: false });
      action(cmd('prepare'), { note: 'Preview the reviewed proposal with --proposal FILE --dry-run, or supply an explicit declaration.', needed: false });
    }
    if (needsVerify) {
      action(verify, { by: 'user', needs: ['approval for execution in the selected environment and a safe synthetic request'], needed: false });
      action(cmd('run', 'verify', '--defer', `<${deferReasons.join('|')}>`), { note: 'Record why the runtime remains unverified. Runs nothing.', needed: false });
    }
    if (parallelEligible) action(cmd('parallel', 'start'), { note: 'Dispatch implementation and write-eval against this Spec concurrently.' });
    action([...cmd('loop', 'start'), '--direct', '--by', '<user>', '--ref', '<where they said so>', '--runner', '<name>=["program", "arg", "{report}"]'], {
      by: 'user', satisfies: ['direct_tests_by_cli', 'direct_seen_failing', 'user_accepts'],
      needs: ['user consent: the direct path, the runners that run the project\'s tests and the budget of test runs, recorded with --by and --ref'],
      blocked_by: !code.digest ? ['git_missing'] : [], needed: !directDone,
      note: 'the project\'s own tests, run by the CLI on this machine without isolation, decide each line; no eval package, Docker or Harbor takes part, and the acceptance is not an eval run' });
  }
  if (directRunning) {
    const directCmd = (...words) => [...cmd('loop', ...words)];
    action(directCmd('status'), { satisfies: ['direct_seen_failing'], note: 'read-only: each line on the code as it is now', needed: false });
    const recordChanged = direct.record_changed ? ['direct_record_changed'] : [];
    action([...directCmd('tests'), '--run', '<runner>', '--lines', '<line,...>', '--', '<test id>'], { satisfies: ['direct_tests_by_cli'],
      blocked_by: [...(direct.budget.left > 0 ? [] : ['budget_spent']), ...recordChanged], spends: 'direct_budget', runners: direct.runners,
      needed: Boolean(direct.counts) && (direct.counts.failing > 0 || direct.counts.not_run > 0) });
    action([...directCmd('accept'), '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['user_accepts', 'direct_seen_failing'],
      needs: ['user consent: acceptance, after loop status must_show; one message may also judge the lines that need judgment (--judge LINE=pass|fail)'],
      blocked_by: [...(direct.counts && (direct.counts.failing || direct.counts.not_run) ? ['lines_not_passing'] : []), ...recordChanged] });
    action([...directCmd('end')], { satisfies: [], effect: 'ends_loop', needed: false });
    action([...directCmd('decline'), '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['user_accepts'], needs: ['user consent: declining this loop'], effect: 'ends_loop', needed: false });
    action([...directCmd('budget'), '--direct', '--runs', '<n>', '--by', '<user>', '--ref', '<where they said so>'], { by: 'user', satisfies: ['user_accepts'],
      needs: ['user consent: a new budget of test runs'], needed: direct.budget.left === 0, blocked_by: recordChanged });
  }
  if (directRunning || directDone) {
    for (const entry of actions) {
      const evalLoopStart = entry.command[0] === 'loop' && entry.command[1] === 'start' && !entry.command.includes('--direct');
      if (['eval', 'run'].includes(entry.command[0]) || evalLoopStart) entry.needed = false;
      if (directRunning && ((entry.command[0] === 'eval' && entry.command[1] === 'confirm') || evalLoopStart)) {
        entry.blocked_by = [...new Set([...entry.blocked_by, 'direct_loop_live'])];
        entry.allowed = false;
      }
    }
  }
  if (exists && (running || lock || pin || directRunning)) {
    action([...cmd('change', 'abandon'), '--by', '<user>', '--ref', '<where they said so>', '--reason', '<text>'], { by: 'user', satisfies: ['user_accepts'],
      needs: ['user consent: abandoning this change; the pinned start code is released'], effect: running || directRunning ? 'ends_loop' : null, needed: false });
  }

  // What the user must see before a decision that is pending now: the review
  // before a confirmation, the loop's before an acceptance or a new loop,
  // and the lock.
  const mustShow = {};
  if (setup && (pathOpen || (!handoff && !running && !parallel))) mustShow.direct_setup = setup;
  const merge = (source, prefix) => {
    for (const [key, entries] of Object.entries(source ?? {})) {
      if (!nonEmpty(entries)) continue;
      const target = key in mustShow ? `${prefix}_${key}` : key;
      mustShow[target] = Array.isArray(entries) ? entries : [entries];
    }
  };
  if (review && !confirmation?.current) merge(review.must_show, 'confirmation');
  if (status?.must_show) merge(status.must_show, 'loop');
  if (lock) mustShow.change_lock = [{ reason: lock.reason, loop: lock.loop, ended_at: lock.ended_at, unlocks: lock.unlocks }];
  if (spec.excluded.length && !handoff) mustShow.excluded_requirements = spec.excluded;

  // At most one suggestion, always an action allowed now; which path to take
  // is the agent's. A running loop's own suggestion comes first. When the
  // action it names is refused now, or is not one listed here, it is not
  // passed on and nothing takes its place: blocked_by and the gaps say what
  // the loop's next step waits on. Otherwise the first action allowed and
  // wanted now, the agent's before the user's. A pending checks confirmation
  // is suggested as the review the user decides on.
  const sameCommand = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((word, index) => word === b[index]);
  let fromLoop = running && Array.isArray(status?.suggestion?.command) ? status.suggestion : null;
  if (fromLoop) fromLoop = { ...fromLoop, command: execution(fromLoop.command) };
  const loopAllowed = fromLoop ? actions.some((entry) => entry.allowed && sameCommand(entry.command, fromLoop.command)) : false;
  const loopSuggestion = loopAllowed ? fromLoop : null;
  const optional = ['review', 'import', 'remap', 'tests', 'dispute', 'end', 'report', 'adopt'];
  const wanted = actions.filter((entry) => entry.allowed && entry.needed !== false && entry.command[0] !== 'change' && !optional.includes(entry.command[1])
    && !entry.command.includes('--unavailable') && !entry.command.includes('--trial') && !entry.command.includes('--adopt'));
  const preferred = fromLoop ? null : wanted.find((entry) => entry.by === 'agent') ?? wanted.find((entry) => entry.by === 'user') ?? null;
  // The choice of path is the user's: on an export with no eval package, no
  // confirmation and no loop, the one suggestion is that decision, with the
  // command each path starts with, also after a direct loop on it ended or
  // was declined. Only its acceptance settles it.
  const pathChoice = pathOpen && !status && !directDone ? {
    decision: 'path', by: 'user',
    why: 'The export has no eval package, no checks confirmation and no loop. The user picks the direct path (the project\'s tests, run by the CLI, then the user\'s acceptance) or the eval path (eval packages run with Harbor in the selected environment).',
    options: [
      { path: 'direct', command: actions.find((entry) => entry.command[1] === 'start' && entry.command.includes('--direct')).command, needs: 'user consent with --by and --ref', ...(setup ? { setup } : {}) },
      ...(actions.some((entry) => entry.command[0] === 'eval' && entry.command[1] === 'new') ? [{ path: 'eval', command: needsRuntime ? cmd(parallelEligible ? 'prepare' : 'inspect') : parallelEligible ? cmd('parallel', 'start') : needsVerify ? verify : author,
        ...(needsVerify ? { needs: 'separate execution approval (including upload for Cloud) and safe JSON input, or an explicit deferral' } : {}) }] : []),
    ],
  } : null;
  const directSuggestion = directRunning ? (direct.budget.left === 0
    ? { command: [...cmd('loop', 'budget'), '--direct', '--runs', '<n>', '--by', '<user>', '--ref', '<where they said so>'], why: 'The direct loop has used its budget of test runs; only the user raises it.' }
    : { command: cmd('loop', 'status'), why: 'A direct loop is live; loop status gives each line on the code as it is now, and what the user sees before accepting (must_show).' }) : null;
  const suggestion = redispatch ? { command: cmd('parallel', 'start'), why: 'The Spec changed. Dispatch implementation and eval authoring against the new export.' }
    : pathChoice ?? directSuggestion ?? loopSuggestion ?? (directDone ? null : !preferred ? null
    : preferred.command[0] === 'eval' && preferred.command[1] === 'confirm'
      ? { command: cmd('eval', 'review'), why: 'The user\'s confirmation of the checks is pending; eval review gives what they decide on (must_show).' }
      : { command: preferred.command, why: `${preferred.by === 'user' ? 'The user\'s decision, allowed now' : 'Allowed now'}${preferred.satisfies.length ? `; about ${preferred.satisfies.join(', ')}` : ''}.`,
        ...(preferred.host_env ? { host_env: preferred.host_env } : {}) });

  if (suggestion?.command && uploadNeeds(suggestion.command).length) suggestion.needs = [...(suggestion.needs ?? []), 'upload_authorization'];
  const layers = { spec, packages, confirmation, baseline, loop, ledger, direct, machine };
  if (verification) layers.runtime = { digest: prepared.digest, verification };
  const seen = new Set();
  const gaps = [...specGaps, ...packageGaps, ...confirmationGaps, ...baselineGaps, ...loopGaps, ...ledgerGaps, ...machineGaps].map(clean).filter((gap) => {
    if (onDirectPath && ['cases_missing', 'baseline_missing'].includes(gap.code)) return false;
    const key = `${gap?.code}\n${gap?.case ?? ''}\n${gap?.message ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (parallel) {
    layers.parallel = parallel;
    if (!running && !lock && !directRunning && !directDone) {
      const branches = [];
      const propose = (words, why) => {
        const command = execution(words);
        const needs = uploadNeeds(command);
        branches.push({ command, why, ...(needs.length ? { needs } : {}) });
      };
      if (parallel.state === 'runtime_changed') {
        propose(cmd('parallel', 'start'), 'The runtime changed. Dispatch both roles with the updated launch contract.');
      } else if (parallel.state === 'authoring') {
        for (const [branch, submit] of [['candidate', 'candidate'], ['eval', 'seal']]) {
          const receipt = parallel[branch];
          if (receipt.state === 'ready') continue;
          const change = receipt.state === 'changed' ? ['--replaces', receipt.digest] : [];
          const runtime = parallel.runtime_digest ? ['--runtime', parallel.runtime_digest] : [];
          propose([...cmd('parallel', submit), '--spec', parallel.spec, ...runtime, ...change], `Role ${receipt.role} publishes the ${branch} when ready.`);
        }
      } else if (parallel.state === 'ready_to_run' || parallel.state === 'blocked') {
        propose(cmd('run', 'start'), parallel.state === 'blocked' ? 'Restore the blocked dependency before retrying.' : 'Both branches are ready. B runs the sealed eval on the candidate.');
      } else if (['interrupted', 'lost'].includes(parallel.state)) {
        propose([...cmd('run', 'start'), '--retry-after', parallel.run.id, '--approved-by', '<user>', '--ref', '<decision>'],
          'Inspect the recorded run, reconcile any external effects, and retry only after approval.');
      } else if (parallel.state === 'repair') {
        propose([...cmd('loop', 'start'), '--by', '<user>', '--ref', '<decision>'], 'Start the repair loop from the observed failure.');
      } else if (parallel.state === 'review') {
        if (parallel.review_recorded) {
          propose([...cmd('loop', 'accept'), '--run', parallel.run.id, '--by', '<user>', '--ref', '<decision>'], 'The user can accept the reviewed candidate.');
        } else {
          propose([...cmd('loop', 'review'), '--run', parallel.run.id, '--reviewer', 'subagent', '--answers', '<answers.json>'], 'B reviews evidence for the first passing candidate before acceptance.');
        }
      }
      const parallelActions = branches.map((item) => ({ ...item, by: item.command.includes('--approved-by') || (item.command[0] === 'loop' && ['start', 'accept'].includes(item.command[1])) ? 'user' : 'agent',
        allowed: true, blocked_by: [], satisfies: [], needs: item.needs ?? [], effect: null }));
      const state = parallel.state === 'accepted' ? 'complete' : parallel.state === 'blocked' ? 'blocked'
        : ['interrupted', 'lost'].includes(parallel.state) ? 'inspect'
        : parallelActions.length && parallelActions.every((entry) => entry.by === 'user') ? 'decision' : 'continue';
      const message = parallel.state === 'accepted' ? 'The user accepted the evaluated candidate.'
        : branches.map((branch) => branch.why).join(' ') || 'Inspect the current parallel run.';
      const continuation = { state, reason: 'parallel_' + parallel.state, message };
      return { continuation, schema: 'genesis-edd.workflow-status/1', change: name, layers: { ...layers, baseline: null }, gaps: gaps.filter((gap) => gap.layer !== 'baseline'),
        must_show: mustShow, actions: parallelActions, rules: RULES,
        suggestion: branches.length > 1 ? { parallel: branches, why: 'Each worker can proceed now.' } : branches[0] ?? null };
    }
  }
  const continuation = workflowContinuation({ layers, gaps, actions, suggestion });
  // A design can guide the eval option, but never chooses a path, starts a
  // provider check or replaces a package, confirmation or active workflow.
  const canResume = continuation.reason === 'path' || (continuation.reason === 'spec_authoring' && !cases.length && !running && !lock);
  const design = canResume ? savedDesign(repo, name, records, handoff?.id ?? evals?.draft?.id, !handoff, proofProvider) : null;
  if (design) layers.design = design;
  const evalOption = design && pathChoice?.options.find((entry) => entry.path === 'eval');
  if (evalOption) {
    const pending = design.status === 'environment_pending';
    const note = pending
      ? 'Reuse the saved eval design. Resolve the gaps in layers.design and check only the backend the user selects.'
      : 'Reuse the saved eval design to prepare the journey package. Proof and review are still required.';
    const command = pending ? cmd('eval', 'environment', ...(proofProvider ? ['--env', proofProvider] : []))
      : cmd('eval', 'new', '--journey', '--case-file', design.file, ...(proofProvider === 'instabox' ? ['--cloud'] : []));
    if (parallelEligible) {
      // The coordinator still starts both workers. Only B gets design guidance.
      design.evaluator = { role: 'B', command, note };
    } else if (!needsVerify && !requiresPreparation(repo, name)) {
      evalOption.command = command;
      const authoring = actions.find((entry) => entry.command[0] === 'eval' && entry.command[1] === 'new');
      authoring.command = command;
      authoring.note = note;
      pathChoice.why = note;
      continuation.message = `Use the user’s chosen path or ask if undecided. ${note}`;
    }
  }
  return { schema: 'genesis-edd.workflow-status/1', change: name, continuation,
    suggestion: continuationSuggestion(continuation, actions, suggestion),
    layers, gaps, must_show: mustShow, actions, rules: RULES };
}

// The earlier stage-by-stage check, kept as a name for workflowStatus: the
// stage is no longer read.
export function checkWorkflow(repo, stage, name, backend) {
  return { ...workflowStatus(repo, name, backend), ...(stage ? { stage_ignored: stage } : {}) };
}

// Common entry point for the Develop, Evaluate and Twin request lanes.
// Develop/Evaluate use the real EDD workflow records. Twin receives its own
// owning status provider and deliberately skips local EDD/Docker inspection.
export function workflowStatusForIntent(repo, name, intent, { backend, twinStatus, additional = [] } = {}) {
  const route = routeWorkflowIntent(intent);
  if (!route) return intentStatus(intent);
  if (route.status_source === 'twin') return intentStatus(intent, { twin: twinStatus, additional });
  return intentStatus(intent, { workflow: workflowStatus(repo, name, backend), additional });
}
