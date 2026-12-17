import { browserControl, ownerLoginSteps } from './browser-tools.js';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { designJourney, eddDirectory, kitDirectory, newEval } from './eval.js';
import { liveBrowserNeeds, liveBrowserSource, screenCompatible, screenOrigin } from './capabilities.js';
import { localPath, readJSON } from './project.js';
import { runEnvironmentChoice } from './run-environment.js';
import { inspectReplay, replayGaps } from './web-replay.js';

function inputReview(inputs) {
  const unsupported = [], selections = new Map();
  for (const { slot, location, record, status, from } of inputs) {
    if (status === 'unsupported') {
      unsupported.push(record ? { slot, location: 'input', record } : { slot, location });
    }
    if (status !== 'observation_required' || from?.channel !== 'browser') continue;
    // Distinct pages on one site may supply different selections. Use the
    // route to group references without exposing its path in the summary.
    const key = JSON.stringify([from.record, from.source, from.action]);
    if (!selections.has(key)) selections.set(key, {
      record: from.record, service: from.source, fields: new Set(), used_by: new Set(),
    });
    const selection = selections.get(key);
    selection.fields.add(slot);
    selection.used_by.add(record);
  }
  return {
    ...(unsupported.length ? { unsupported_inputs: unsupported } : {}),
    ...(selections.size ? { browser_selections: [...selections.values()].map(({ record, service, fields, used_by }) => ({
      record, service, fields: [...fields], used_by: [...used_by],
      needs: 'Independently observe the selected item and these fields together. A page request alone cannot establish selection.',
    })) } : {}),
  };
}

// Surface missing observation targets separately from provider availability.
// This summary contains no caller input, lookup arguments or proposed prose.
export function observationReview({ evidence_plan: plan, journey_case: journey, input_plan: inputs = [] }) {
  const missing = [];
  let manual = 0;
  for (const row of plan) {
    if (row.outstanding === 'manual_review') manual++;
    const at = { scenario: row.scenario, line: row.line, ...(row.scope === 'workflow'
      ? { scope: row.scope, records: row.records } : row.record ? { record: row.record } : { after: row.after }) };
    if (!row.source) missing.push({ ...at, needs: 'evidence_source' });
    else if (row.desktop && !row.targets?.length) missing.push({ ...at, needs: 'desktop_target' });
    else if (row.proposed && row.source === 'reply' && !row.reply_fields?.length) {
      missing.push({ ...at, needs: 'reply_fields' });
    } else if (row.outstanding === 'target_rule_and_proof') missing.push({ ...at, needs: 'service_target' });
  }
  const handoffs = [], effects = [];
  const requests = new Set(), state = new Set();
  for (const { record, needs, handoff, event } of journey.stages) {
    if (handoff) {
      const link = { trigger_record: record, effect_record: handoff.record, service: handoff.service };
      handoffs.push({ ...link, required: handoff.required === true });
      // A state declaration on the trigger or a later record cannot cover
      // the effect. A request on another route cannot witness this write.
      const targets = journey.stages.filter((s) => s.record === handoff.record).flatMap((s) => s.needs)
        .filter((n) => n.service === handoff.service && n.interface !== 'browser');
      const writes = targets.some((n) => n.evidence === 'requests' &&
        (!n.route || n.route === handoff.method + ' ' + handoff.path));
      const stored = targets.some((n) => n.evidence === 'state');
      effects.push({ ...link, ...(event?.service ? { trigger_service: event.service } : {}),
        declared: [...(writes ? ['requests'] : []), ...(stored ? ['state'] : [])],
        needs: 'Match the action to its trigger and verify the service outcome at the effect record.',
        ...(writes && !stored ? { warning: 'Only requests are declared for this effect. Check the resulting state independently.' } : {}),
      });
    }
    for (const need of needs) {
      if (need.interface === 'browser') continue;
      if (need.evidence === 'requests') requests.add(need.service);
      if (need.evidence === 'state') state.add(need.service);
    }
  }
  return { outcomes: plan.length, proposals: plan.filter((item) => item.proposed).length,
    manual_review: manual, rules_unproved: plan.length - manual, missing_targets: missing,
    requests_without_state: [...requests].filter((key) => !state.has(key)), handoffs,
    ...(effects.length ? { effect_evidence: effects } : {}), ...inputReview(inputs) };
}

// Explain screenCompatible's decision without granting access or reading candidate
// code. Only the private provider can check its own profile. A kit declaration
// cannot prove that the candidate uses that screen.
function browserGuide(kit, journey, needs, screen, env, profile) {
  const scope = { candidate_access: 'unverified',
    session_scope: 'The saved profile applies only to the provider worker. A fresh isolated CDP context does not inherit it.' };
  if (!screen) {
    const reasons = [];
    const add = (code, reason) => reasons.push({ code, reason });
    if (new Set(needs.map((n) => n.origin)).size > 1) {
      add('multiple_origins', 'One private screen supports only one exact HTTPS origin per run.');
    }
    if (journey.stages.some((s) => s.needs.some((n) => n.interface === 'browser' && !Object.hasOwn(n, 'origin')))) {
      add('mixed_pages', 'A private worker and a sealed local browser cannot share one desktop recording.');
    }
    const sources = needs.map(({ service }) => liveBrowserSource(kit, service));
    if (sources.some((source, i) => source?.origin !== needs[i].origin)) {
      add('missing_binding', 'Each live page needs a matching project-declared read-only HTTPS origin.');
    }
    if (needs.some(({ origin }) => !screenOrigin(origin))) {
      add('unsupported_origin', 'The private worker requires a canonical HTTPS DNS origin.');
    }
    if (sources.some((source) => source && (source.access.via !== 'test_account' ||
        source.access.credentials?.length || source.access.browser_state))) {
      add('incompatible_account', 'The screen requires a dedicated test account without project credentials or a browser state file.');
    }
    if (kit?.browser_transport !== 'genesis-screen-v1') {
      add('unsupported_transport', 'The adapter must implement and declare genesis-screen-v1 to use the private screen.');
    }
    if (!reasons.length) add('unsupported_page', 'A recorded desktop and concrete GET pages are required.');
    return { ...scope, status: 'unsupported', reasons,
      next: 'Review the browser requirements and adapter with the owner. Preserve all required pages.' };
  }
  if (!profile) return { ...scope, status: env ? 'unsupported' : 'selection_required',
    next: env ? 'The sealed Docker runner cannot use the private screen.' : 'Choose the environment before checking the provider.' };
  if (profile.status === 'login_required') return { ...scope, status: 'login_required', origin: screen,
    next: 'Ask the owner to approve the dedicated test account and sharing its visible data with the candidate and recording audience.',
    owner_steps: ownerLoginSteps(screen) };
  if (profile.status === 'awaiting_owner') return { ...scope, status: profile.status, origin: screen,
    next: 'Wait for the owner to finish the pending sign-in in the existing tab.',
    owner_steps: ownerLoginSteps(screen, profile.status) };
  if (profile.status === 'saved') return { ...scope, status: 'recheck_at_run', origin: screen,
    next: 'Get run-specific approval for --browser-origin. Verify the account again at run time and confirm the candidate used the approved screen and saw the required content.' };
  return { ...scope, status: 'unavailable',
    next: 'Sign in with `edd cloud login`, then check the runner connection, private desktop and site policy.' };
}

// A named live origin is never a request to substitute a recorded page.
// Inspect the pinned cache locally and expose only the snapshot metadata.
function replayReview(repo, journey, { replay, origin, cache }) {
  const service = 'web-replay';
  const declared = journey.services?.includes(service);
  const requested = declared && journey.stages.some((stage) => stage.needs.some((need) =>
    need.service === service && need.interface === 'browser' && !Object.hasOwn(need, 'origin')));
  const missing = 'Declare web-replay as a service with an offline browser GET in the saved design.';
  if (!requested && [replay, origin, cache].some((value) => value !== undefined)) throw new Error(missing);
  if (!declared) return { gaps: [], flags: [] };
  const scope = { live: false, candidate_access: 'unverified' };
  if (!requested || !journey.web_replay) {
    const reason = requested ? 'Pin web_replay in the case before inspection. Optional --replay and --origin must match it.' : missing;
    return { summary: { ...scope, status: 'snapshot_required' }, gaps: [{ service, reason }], flags: [] };
  }
  if (cache === '') throw new Error('Expected a non-empty replay cache directory.');
  const pin = journey.web_replay;
  if ((replay !== undefined && replay !== pin.digest) || (origin !== undefined && origin !== pin.origin)) {
    throw new Error('The requested replay differs from the frozen journey. Review the case before changing the origin or snapshot.');
  }
  const snapshot = inspectReplay({ ...pin, cache: cache && path.resolve(repo, cache) });
  const gaps = replayGaps(journey, snapshot).map((reason) => ({ service, reason }));
  // The base URL alone gives no entry when the root was not captured.
  // An adapter can already know the path. Never guess one from the answers.
  const entry = snapshot.paths.includes('/') ? {} : {
    entry_notice: 'GET / returns 404. Verify that the launch contract or the caller supplies the starting path under WEB_REPLAY_URL. Keep discovery targets out of the instruction.',
  };
  return { summary: { ...scope, status: gaps.length ? 'pages_missing' : 'snapshot_checked',
    digest: snapshot.digest, origin: snapshot.origin, pages: snapshot.paths.length, ...entry }, gaps,
    flags: ['--replay', snapshot.digest, '--origin', snapshot.origin, ...(cache ? ['--cache', cache] : [])] };
}

// A design records the question. Recompute the answers from the current kit
// and the selected provider. No project-supplied status can grant access.
export function inspectEnvironment(repo, name, { env, draft = false, replay, origin, cache } = {}) {
  if (env !== undefined && !['docker', 'instabox'].includes(env)) throw new Error('--env takes docker or instabox.');
  const folder = eddDirectory(repo, name);
  const file = localPath(repo, path.relative(repo, path.join(folder, 'design.json')));
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1) throw new Error('Save a single journey with eval design --case-file FILE --write first.');
  const saved = readFileSync(file, 'utf8');
  if (JSON.parse(saved)?.design_version !== 1) throw new Error('Expected a versioned journey design.');
  const options = { caseFile: file, draft };
  const design = designJourney(repo, name, options);
  const frozen = replayReview(repo, design.journey_case, { replay, origin, cache });
  const needs = liveBrowserNeeds(design.journey_case);
  let kit;
  if (needs.length) {
    const harness = localPath(repo, path.relative(repo, path.join(kitDirectory(repo), 'harness.json')));
    if (lstatSync(harness, { throwIfNoEntry: false })?.isFile()) kit = readJSON(harness);
  }
  const screen = screenCompatible(kit, design.journey_case);
  const profile = screen && env === 'instabox' ? browserControl('status', { origin: screen }) : null;
  const guide = needs.length ? browserGuide(kit, design.journey_case, needs, screen, env, profile) : null;
  const browser = needs.map(({ service, origin, route }) => {
    const binding = liveBrowserSource(kit, service);
    const declared = binding?.origin === origin;
    return { service, origin, route, binding: declared ? 'declared' : 'missing',
      ...(declared ? { via: binding.access.via } : {}),
      access: 'unverified', transport: screen ? 'genesis-screen-v1' : 'unavailable', recording_required: true,
      ...(profile ? { profile: profile.status } : {}),
      next: declared ? guide.next
        : 'Confirm the required read-only origin with the project owner before connecting.' };
  });
  const report = { change: name, spec: design.spec, draft: design.draft, executable: false, browser,
    ...(frozen.summary ? { web_replay: frozen.summary } : {}),
    ...(guide ? { browser_guide: guide } : {}), input_plan: design.input_plan, observations: observationReview(design),
    evidence: { access: 'unchecked', initial_world: 'unchecked', proof: 'unchecked' } };
  if (env === undefined) return { ...report, status: 'selection_required', gaps: [...design.environment.gaps, ...frozen.gaps],
    choice: runEnvironmentChoice(['eval', 'environment', name, ...(draft ? ['--draft'] : []), ...frozen.flags, '--repo', repo]) };
  const { preflight, spec } = newEval(repo, name, { ...options, journey: true, preflight: true, cloud: env === 'instabox' });
  if (design.spec !== spec || readFileSync(file, 'utf8') !== saved) throw new Error('Design changed during inspection. Repeat the environment check.');
  const backend = env === 'instabox' ? preflight.cloud : preflight.local;
  const gaps = [...preflight.gaps, ...backend.gaps, ...frozen.gaps];
  if (env === 'instabox' && !['checked', 'blocked'].includes(backend.status)) {
    gaps.push({ reason: 'Hosted catalog could not be checked. Sign in with `edd cloud login` and verify the runner connection.' });
  }
  if (profile && profile.status !== 'saved') {
    gaps.push({ origin: screen, reason: profile.status === 'awaiting_owner' ? guide.next
      : profile.status === 'login_required' ? 'Connect a dedicated test account on the private desktop.'
        : 'Private browser service is unavailable for this owner.' });
  }
  for (const page of browser) if (!profile && page.binding === 'declared' && !backend.gaps.some((gap) => gap.service === page.service)) gaps.push({ service: page.service, origin: page.origin,
    reason: 'A live browser needs a separately authorized connection. This runner is sealed.' });
  const checked = !gaps.length && preflight.status === 'checked' && backend.status === 'checked';
  return { ...report, env, status: checked ? 'bindings_checked' : 'environment_pending',
    provider_status: backend.status, gaps,
    next: checked ? 'Create the package from the saved design. Prove the initial world and review before running.'
      : 'Resolve the missing capabilities and repeat this inspection. Preserve the design and the chosen backend.' };
}
