// Read-only summaries of recorded execution. A mapping, a plan, a human
// observation and an acceptance are different facts; none supplies another.
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value) => Array.isArray(value) ? value : [];
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;

// Older run records have no mode and are eval records. An explicit unknown
// mode, or conflicting copies of mode, is never silently treated as eval.
export function evalEligibility(run) {
  const given = [run?.mode, run?.environment_ref?.mode].filter((value) => value !== undefined);
  const mode = given.length ? given[0] : 'eval';
  const reasons = [];
  if (!run) reasons.push('run_missing');
  if (given.some((value) => value !== mode)) reasons.push('mode_mismatch');
  if (!['verify', 'check', 'eval'].includes(mode)) reasons.push('mode_unsupported');
  else if (mode !== 'eval') reasons.push('mode_not_eval');
  if (run?.side === 'trial' || run?.trial === true || run?.role === 'trial') reasons.push('trial');
  return { mode, source: given.length ? (run.mode !== undefined ? 'run.mode' : 'run.environment_ref.mode') : 'legacy_default',
    status: reasons.length ? 'blocked' : 'eligible', eligible: !reasons.length, reasons };
}

// A missing case in an explicit attempts map is unrecorded, never the plan's
// count. Legacy uniform counts remain visibly distinct from per-case records.
export function recordedAttempts(run, id) {
  const environment = run?.environment_ref ?? {};
  if (environment.attempts_by_case !== undefined) {
    if (!record(environment.attempts_by_case)) return { attempts: null, source: 'run.environment_ref.attempts_by_case', status: 'invalid' };
    const value = Object.hasOwn(environment.attempts_by_case, id) ? environment.attempts_by_case[id] : undefined;
    return { attempts: count(value) ? value : null, source: 'run.environment_ref.attempts_by_case',
      status: value === undefined ? 'missing' : count(value) ? 'recorded' : 'invalid' };
  }
  if (count(environment.attempts)) return { attempts: environment.attempts, source: 'run.environment_ref.attempts', status: 'legacy' };
  return { attempts: null, source: null, status: 'missing' };
}

function checkEvidence(run, row) {
  const actual = recordedAttempts(run, row.case);
  const raw = row.after_counts;
  const counts = record(raw) && ['pass', 'fail', 'unknown'].every((key) => count(raw[key]))
    ? { pass: raw.pass, fail: raw.fail, unknown: raw.unknown } : null;
  const total = counts ? counts.pass + counts.fail + counts.unknown : null;
  const reasons = [];
  if (!counts) reasons.push(raw == null ? 'evidence_missing' : 'evidence_invalid');
  if (actual.attempts === null) reasons.push('attempts_unrecorded');
  if (counts && actual.attempts !== null && total !== actual.attempts) reasons.push('attempts_evidence_mismatch');
  if (row.blocked) reasons.push('check_blocked');
  if (counts?.unknown) reasons.push('evidence_unknown');
  if (total === 0) reasons.push('not_run');
  // A blocked observation is not a business failure. Valid failures in other
  // checks remain visible even when the run as a whole is blocked.
  const failed = Boolean(counts?.fail) && (!row.blocked || counts.unknown > 0) && !reasons.includes('attempts_evidence_mismatch');
  const status = reasons.length ? 'blocked' : failed ? 'failed' : 'passed';
  return { case: row.case, check: row.check, requirement: row.intent ?? null, role: row.role ?? null,
    source: 'compare.results.after_counts', status, counts, attempts: actual.attempts,
    attempts_source: actual.source, attempts_status: actual.status,
    with_evidence: counts ? counts.pass + counts.fail : null, business_failure: failed,
    blocked: row.blocked ?? null, reasons };
}

// cases are checks.json declarations with id and optional source added by the
// caller. requirements retain their original basis/source and state/status.
// acceptance is a recorded {run_id, accepted:{by,ref,at}}, never a review.
export function confidenceOf(run, comparison = [], { cases = [], requirements = [], excluded = [], manual = [], reviews = [], acceptance = null,
  mappingStatus = 'current', mappingSource = 'checks.json', requirementSource = 'spec_handoff' } = {}) {
  const rows = list(comparison).filter(record);
  const eligibility = evalEligibility(run);
  const evalMode = eligibility.reasons.every((reason) => reason === 'trial');
  const checks = rows.map((row) => {
    const evidence = checkEvidence(run, row);
    return evalMode ? evidence : { ...evidence, business_failure: false };
  });
  const gating = checks.filter((row) => row.role === 'gating');
  const declared = list(cases).filter(record);
  const mappings = declared.flatMap((item) => list(item.journey ?? (item.scenario ? [item.scenario] : [])).map((scenario) => ({
    case: item.id, requirement: scenario.requirement, scenario: scenario.name,
    source: item.source ?? mappingSource, status: item.status ?? null, mapping_status: mappingStatus,
  })));
  const exclusions = [
    ...list(excluded).map((entry) => {
      const requirement = list(requirements).find((row) => row.id === entry.requirement);
      return { ...entry, source: entry.source ?? requirement?.source ?? requirement?.basis ?? null,
        status: entry.status ?? entry.state ?? requirement?.status ?? requirement?.state ?? null, exclusion_source: requirementSource };
    }),
    ...declared.flatMap((item) => list(item.out_of_scope).map((entry) => ({ ...entry, case: item.id,
      source: item.source ?? mappingSource, status: item.status ?? null, exclusion_source: 'checks.out_of_scope' }))),
  ];
  const ids = [...new Set([...declared.map((item) => item.id), ...list(run?.cases).map((item) => item.id),
    ...list(run?.skipped).map((item) => item.id), ...Object.keys(run?.environment_ref?.attempts_by_case ?? {}), ...rows.map((row) => row.case)])].filter(text).sort();
  const execution = ids.map((id) => {
    const actual = recordedAttempts(run, id);
    const skipped = list(run?.skipped).find((entry) => entry.id === id);
    return { case: id, ...actual, status: skipped ? 'skipped' : actual.attempts === 0 ? 'not_run' : actual.attempts > 0 ? 'recorded' : actual.status,
      attempts_status: actual.status, reason: skipped?.reason ?? null };
  });
  const blocking = [...eligibility.reasons];
  if (run?.execution_status !== 'completed') blocking.push(run?.execution_status === 'not_run' ? 'not_run' : 'execution_incomplete');
  if ((run?.scope ?? 'full') !== 'full') blocking.push('partial');
  if (run?.code_changed_during_run) blocking.push('code_changed_during_run');
  if (run?.packages_changed_during_run) blocking.push('packages_changed_during_run');
  if (run?.tier_changed) blocking.push('tier_changed');
  if (run?.blocked_checks?.gating > 0) blocking.push('check_blocked');
  if (list(run?.live_withheld).length) blocking.push('live_withheld');
  if (!gating.length) blocking.push('gating_evidence_missing');
  if (gating.some((row) => row.status === 'blocked')) blocking.push('evidence_incomplete');
  if (execution.some((row) => row.status === 'skipped')) blocking.push('cases_skipped');
  if (!['pass', 'fail'].includes(run?.verdict)) blocking.push('run_unverified');
  const failures = gating.filter((row) => row.business_failure).map(({ case: id, check }) => ({ case: id, check }));
  const evidencePassed = gating.length > 0 && gating.every((row) => row.status === 'passed');
  if (run?.verdict === 'fail' && !failures.length) blocking.push('failure_evidence_missing');
  const status = blocking.length ? 'blocked' : failures.length ? 'failed' : evidencePassed ? 'passed' : 'blocked';
  const signed = acceptance?.accepted;
  const completeSignature = record(signed) && text(signed.by) && text(signed.ref) && text(signed.at);
  const sameCode = !acceptance?.code_digest || !run?.code_snapshot?.digest || acceptance.code_digest === run.code_snapshot.digest;
  const sameSpec = !acceptance?.spec?.sha256 || !run?.spec_snapshot?.sha256 || acceptance.spec.sha256 === run.spec_snapshot.sha256;
  const matches = completeSignature && text(run?.run_id) && acceptance.run_id === run.run_id && sameCode && sameSpec;
  const signoff = { source: 'acceptance_record', status: !acceptance ? 'pending' : !completeSignature ? 'invalid' : !matches ? 'mismatched' : 'recorded',
    run_id: acceptance?.run_id ?? null, by: signed?.by ?? null, ref: signed?.ref ?? null, at: signed?.at ?? null };
  return { schema_version: 1, run_id: run?.run_id ?? null, source: 'recorded_execution', status, eligibility,
    acceptance_eligible: status === 'passed' && run?.side === 'head' && run?.role !== 'screen',
    // This is evidence eligibility only: loop gates, review and user consent
    // still decide acceptance. A signature never turns a blocked run into a pass.
    signed: matches === true, blocked_by: [...new Set(blocking)], business_failures: failures,
    baseline: { source: 'run', run_id: run?.baseline ?? null, status: run?.baseline ? 'recorded' : 'unavailable',
      reason: run?.baseline_unavailable_reason ?? null },
    requirements: list(requirements).map((entry) => ({ id: entry.id, source: entry.source ?? entry.basis ?? null,
      status: entry.status ?? entry.state ?? null, ...(entry.confirmation ? { confirmation: entry.confirmation } : {}),
      record_source: requirementSource })),
    mapping: { source: mappingSource, status: mappingStatus, entries: mappings }, exclusions,
    execution: { source: 'run', status: run?.execution_status ?? 'missing', cases: execution },
    evidence: { source: 'compare.results', status, checks },
    human: { observations: list(manual).map((entry) => ({ ...entry, source: entry.source ?? 'compare.manual',
      status: 'requires_judgment', declared_status: entry.status ?? null, automated_evidence: false,
      attempts: recordedAttempts(run, entry.case).attempts })),
    reviews: list(reviews).map((entry) => ({ id: entry.id ?? null, run_id: entry.run_id ?? null, reviewer: entry.reviewer ?? null,
      by: entry.by ?? null, at: entry.at ?? null, code_digest: entry.code_digest ?? null,
      source: 'review_record', status: 'recorded', signoff: false })), signoff } };
}

// An illustrative sampling statement, not a posterior probability that a
// requirement is true. Light/full never supplies an execution count.
export function executionStrength(run, comparison, tier = 'full', { uniform = false } = {}) {
  const confidence = confidenceOf(run, comparison);
  const all = confidence.evidence.checks.filter((row) => row.role === 'gating');
  const live = (id) => list(run?.environment_ref?.dependencies?.[id]).some((entry) => entry.mode === 'live');
  const varying = all.filter((row) => uniform || live(row.case));
  const selected = tier === 'light' || !varying.length ? all : varying;
  const known = selected.map((row) => row.with_evidence).filter((value) => value !== null);
  const k = known.length === selected.length && known.length ? Math.min(...known) : null;
  const attemptsByCase = Object.fromEntries(confidence.execution.cases.map((row) => [row.case, row.attempts]));
  const common = { attempts: k, attempts_by_case: attemptsByCase, source: 'recorded_execution', status: confidence.status,
    pass_all_chance: null, single_sample: k === 1, evidence: confidence.evidence, eligibility: confidence.eligibility };
  if (confidence.status !== 'passed') return { ...common,
    sentence: `Recorded execution is ${confidence.status}${confidence.blocked_by.length ? ` (${confidence.blocked_by.join(', ')})` : ''}; ${confidence.business_failures.length} gating checks have business failure evidence. It supplies no passing eval confidence.` };
  const exactOne = all.length && all.every((row) => row.attempts === 1 && row.with_evidence === 1);
  if (tier === 'light' && run?.tier === 'light' && exactOne && !run?.environment_ref?.model && !run?.tier_changed && !all.some((row) => live(row.case))) return { ...common,
    sentence: 'Light tier: the packages ran with the network sealed, no model was called, and each check ran once. That shows only that code whose result is fixed holds in these scenarios.' };
  if (tier === 'light' || !varying.length) {
    const made = [...new Set(all.map((row) => row.attempts))].sort((a, b) => a - b);
    return { ...common, sentence: `${tier === 'light' ? 'Light tier' : 'No package declares a live dependency'}: the recorded gating checks ran ${made.join(' or ')} time${made.length === 1 && made[0] === 1 ? '' : 's'} per check, with evidence for every attempt. That stands for later runs only while those packages give the same result every time.` };
  }
  const subject = uniform ? 'The gating checks' : 'The gating checks of packages with a live dependency';
  const percent = (value) => value < 0.01 ? 'less than 1%' : `${Math.round(value * 100)}%`;
  const chance = (value) => `${/^(8\d?|11|18)%/.test(percent(value)) ? 'an' : 'a'} ${percent(value)} chance`;
  const half = 0.5 ** k;
  const tenth = 0.9 ** k;
  const same = selected.every((row) => row.with_evidence === k);
  const sentence = k === 1 && same
    ? `${subject} each had 1 attempt with evidence: a single sample. A check that fails half the time passes it with ${chance(half)}; one that fails one time in ten, with ${chance(tenth)}. That does not show the checks always hold.`
    : `${subject} each had ${same ? '' : 'at least '}${k} attempts with evidence, and none failed. A check that fails half the time passes all ${k} with ${chance(half)}; one that fails one time in ten, with ${chance(tenth)}. That does not show the checks always hold.`;
  return { ...common, pass_all_chance: { fails_half: Number(half.toPrecision(4)), fails_one_in_ten: Number(tenth.toPrecision(4)) },
    assumptions: ['independent attempts', 'fixed failure probability'], sentence };
}
