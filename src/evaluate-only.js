import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { assertOutsideRepo, applicationSnapshot, projectRoot, requireProject, ROOT } from './project.js';
import { frozenSpec } from './spec.js';
import { changeRuntime } from './prepare.js';
import { verificationStatus } from './runtime-receipt.js';
import { changeEnvironment } from './change-environment.js';
import { validateEval } from './eval.js';
import { cloudCatalog } from './capabilities.js';
import { publicServiceBinding } from './catalog-metadata.js';

const optionalModule = async (root, file) => {
  const target = path.join(root, 'src', file);
  if (!existsSync(target)) return null;
  try { return await import(pathToFileURL(target).href); } catch (error) {
    return { error: { code: 'optional_api_invalid', message: `${file} could not be loaded: ${error.message}` } };
  }
};

const gap = (code, message, layer = 'artifact') => ({ code, kind: 'technical', owner: 'agent', layer, message });
const blocked = (code, message, layer = 'artifact', facts = {}) => blockedResult({ status: 'blocked', code, gaps: [gap(code, message, layer), ...(facts.gaps ?? [])], ...facts });
const command = (...words) => words;
const policy = { modifies_business_code: false, requires_baseline: false, requires_loop: false, silent_fallback: false };
const blockedResult = (value) => ({ ...value, policy, constraints: policy });

function mapProjection(handoff, api) {
  if (api?.mapContextFromHandoff) return api.mapContextFromHandoff(handoff);
  return {
    schema_version: 1,
    source: 'unavailable',
    role: 'design_context',
    status: 'unavailable',
    authority: { informs_requirements: false, acceptance_evidence: false },
    blocked_reason: 'map_context_api_unavailable',
  };
}

function runtimeProjection(repo, name, handoff, getCatalog) {
  let saved;
  try { saved = changeRuntime(repo, name); } catch (error) {
    return { status: 'blocked', ...errorFacts(error, 'runtime_stale') };
  }
  if (!saved) return { status: 'missing', command: command('prepare', name, '--repo', repo) };
  let current;
  try {
    const catalog = saved.runtime.services?.some((service) => service.service_version) ? getCatalog?.() : undefined;
    current = changeRuntime(repo, name, { check: 'candidate', catalog });
  } catch (error) {
    if (error.code === 'runtime_catalog_unavailable') return { status: 'blocked', digest: saved.digest, ...errorFacts(error) };
    return { status: 'stale', digest: saved.digest, ...errorFacts(error, 'runtime_stale'), command: command('prepare', name, '--repo', repo) };
  }
  const candidate = applicationSnapshot(repo).digest;
  let verification = { status: 'pending' };
  try { verification = verificationStatus(repo, name, handoff.id, current, candidate, getCatalog ? 'instabox' : 'docker'); } catch (error) {
    verification = { status: 'stale', ...errorFacts(error, 'runtime_verification_stale') };
  }
  return { status: 'ready', freshness: 'current', digest: current.digest, runtime: current.runtime, verification,
    verify_before_authoring: current.verifyBeforeAuthoring };
}

function errorFacts(error, fallback) {
  return {
    code: error?.code ?? fallback,
    message: error?.message ?? `Runtime state is unavailable: ${fallback}.`,
    ...(Array.isArray(error?.gaps) ? { gaps: error.gaps } : {}),
  };
}

function packageProjection(repo, name, proofProvider) {
  try {
    const result = validateEval(repo, name, { proofProvider });
    return { ...result, status: result.ready_for_run ? 'ready' : 'incomplete' };
  } catch (error) {
    return { status: 'blocked', ...errorFacts(error, 'eval_package_invalid') };
  }
}

function cloudProjection(repo, name, packages, runtime, hostedApi, serviceBindings, uploadAuthorized) {
  if (!hostedApi || hostedApi.error || typeof hostedApi.cloudJobOptions !== 'function') {
    return blocked('cloud_api_unavailable', 'Cloud evaluation needs the hosted runner client API. Install or update the EDD hosted integration before selecting Cloud.', 'cloud', {
      provider: 'hosted_runner',
      feature: 'cloudJobOptions',
      ...(hostedApi?.error ? { detail: hostedApi.error.message } : {}),
    });
  }
  if (packages.status !== 'ready') return blocked('eval_not_ready', 'Cloud evaluation needs at least one valid, confirmed eval package.', 'package', { package: packages });
  if (uploadAuthorized !== true) return blocked('upload_not_authorized', 'Cloud evaluation requires explicit upload authorization for this request.', 'cloud', { needs: 'upload_authorization' });
  if (runtime.status !== 'ready') return blocked('runtime_not_ready', 'Cloud evaluation needs a current prepared runtime.', 'kit', { runtime });
  if (['stale', 'blocked'].includes(runtime.verification?.status)) {
    return blocked('runtime_verification_stale', 'Resolve the reported runtime verification issue before submitting an eval.', 'kit');
  }
  const pinned = Object.fromEntries((runtime.runtime.services ?? []).filter((row) => row.service_version)
    .map((row) => [row.id, publicServiceBinding(row)]));
  if (serviceBindings && Object.entries(pinned).some(([id, row]) => !isDeepStrictEqual(serviceBindings[id], row))) {
    return blocked('binding_mismatch', 'Cloud bindings must retain the prepared runtime service versions.', 'cloud');
  }
  const bindings = serviceBindings ?? pinned;
  const services = Object.keys(bindings);
  let cloud;
  try {
    cloud = hostedApi.cloudJobOptions({ mode: 'eval', source: 'cloud', runtime: 'instabox', service_bindings: bindings, upload_authorized: true }, services);
  } catch (error) {
    return blocked(error.code ?? 'cloud_request_invalid', error.message, 'cloud', { gaps: error.gaps });
  }
  const first = packages.cases.find((item) => item.integration?.state === 'ready' && item.status === 'confirmed');
  return {
    status: 'ready',
    mode: 'eval',
    runtime: 'instabox',
    cloud,
    package: first?.id ?? null,
    execution: 'hosted_runner',
    next: 'Submit this sealed request through the hosted runner transport after explicit upload authorization.',
  };
}

/**
 * Read the independent evaluate-only path. It never edits application files,
 * starts a local runtime or submits a hosted job.
 */
export async function evaluateOnly(repo, name, { env: requested, serviceBindings, authorizeUpload = false, uploadAuthorized = authorizeUpload, apiRoot = ROOT, getCatalog = cloudCatalog } = {}) {
  if (requested !== undefined && !['cloud', 'instabox', 'docker'].includes(requested)) return blocked('unsupported_environment', `Evaluate-only supports cloud, instabox or docker, not ${requested}.`, 'runtime');
  const root = projectRoot(repo);
  try { requireProject(root); } catch (error) { return blocked(error.code ?? 'project_uninitialized', error.message, 'machine'); }
  if (!name || typeof name !== 'string') return blocked('change_required', 'Evaluate-only requires the exported Spec change name.', 'spec');
  const frozen = frozenSpec(root, name);
  if (!frozen.handoff || frozen.gaps?.length) {
    return blocked('spec_not_ready', 'Evaluate-only requires a current exported Spec with no unresolved Spec gaps.', 'spec', { spec: frozen });
  }
  // Inspection is read-only, including an explicit one-off --env preview.
  // Even the default Cloud projection requires Cloud proof, not a legacy local record.
  const proofProvider = changeEnvironment(root, name, requested) ?? 'instabox';
  const env = proofProvider === 'docker' ? 'docker' : 'cloud';
  const handoff = frozen.handoff;
  const mapApi = await optionalModule(apiRoot, 'map-context.js');
  const hostedApi = await optionalModule(apiRoot, 'hosted-job.js');
  const runtime = runtimeProjection(root, name, handoff, env === 'cloud' ? getCatalog : null);
  const packages = packageProjection(root, name, proofProvider);
  const flags = env === 'cloud' ? ['--env', 'instabox', '--authorize-upload'] : ['--env', 'docker'];
  const proofCommand = (group, verb, ...args) => ({ command: command(group, verb, name, '--repo', root, ...args, ...flags),
    ...(env === 'cloud' ? { needs: ['upload_authorization'] } : {}) });
  if (packages.cases?.some((item) => item.integration?.missing?.includes('check'))) {
    Object.assign(packages, env === 'cloud' ? {
      command: command('eval', 'check', name, '--repo', root, '--env', 'instabox', '--plan-upload'),
      note: 'Preview only. Ask once for the exact batch, then replace --plan-upload with --approved-plan <plan.digest> --authorize-upload.',
    } : proofCommand('eval', 'check'));
  }
  const map = mapProjection(handoff, mapApi);
  const stages = {
    spec: { status: 'ready', digest: handoff.id, command: command('spec', 'export', name, '--repo', root) },
    prepare: runtime,
    verify: runtime.verification ?? { status: runtime.status === 'ready' ? 'pending' : 'blocked', code: 'runtime_verification_unavailable' },
    write_eval: packages,
    cloud_eval: env === 'cloud' ? cloudProjection(root, name, packages, runtime, hostedApi, serviceBindings, uploadAuthorized) : {
      status: 'explicit_local_only',
      command: command('run', 'start', name, '--env', 'docker', '--trial', '--repo', root),
      note: 'Local execution must be selected explicitly. This no-baseline trial is diagnostic only, not a formal eval or an acceptance.',
    },
  };
  // Give the agent one actionable handoff. A later upload decision never
  // takes precedence over missing preparation or an unresolved probe.
  const verifyNeeded = runtime.verify_before_authoring && !packages.cases?.length && !['verified', 'deferred'].includes(stages.verify.status);
  if (verifyNeeded) stages.verify = { ...stages.verify, ...proofCommand('run', 'verify', '--input', '<safe-request.json>') };
  const first = Object.entries(stages).find(([key, stage]) => ['blocked', 'missing', 'stale', 'incomplete'].includes(stage.status)
    || (key === 'verify' && verifyNeeded))?.[0];
  const next = {
    prepare: runtime.code === 'runtime_catalog_unavailable' ? 'Restore access to the live Twin catalog, then recheck the frozen runtime.'
      : 'Prepare or refresh the runtime for this change before authoring eval packages.',
    verify: 'Resolve runtime verification or record an explicit supported deferral. Cloud Check is not an application probe.',
    write_eval: 'Complete or repair the eval packages, then run evaluate-only again.',
    cloud_eval: stages.cloud_eval.code === 'upload_not_authorized' ? 'Review the upload scope and obtain authorization before Cloud execution.'
      : 'Resolve the listed Cloud execution blocker before submission.',
  };
  return {
    schema: 'genesis-edd/evaluate-only/1',
    status: first ? 'blocked' : 'ready',
    mode: 'evaluate_only',
    env,
    backend: proofProvider,
    change: name,
    spec: { digest: handoff.id, source: handoff.file ?? null },
    map_context: map,
    stages,
    policy,
    constraints: policy,
    next: next[first] ?? (env === 'cloud' ? 'Package the task and submit only the approved bytes through the hosted runner.'
      : 'Use the explicitly selected local compatibility path. This inspection has not run the evaluation.'),
  };
}

export async function evaluateOnlyFromOptions(repo, name, options = {}) {
  return evaluateOnly(repo, name, options);
}

export function readEvaluateOnlyInput(file, repo = '.') {
  const target = path.resolve(repo, file);
  return JSON.parse(readFileSync(target, 'utf8'));
}

export function evaluateOnlyMain(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
    repo: { type: 'string' }, env: { type: 'string' }, 'authorize-upload': { type: 'boolean' },
  } });
  if (positionals.length !== 1) throw new Error('evaluate-only requires exactly one change name.');
  const repo = projectRoot(values.repo ?? '.');
  assertOutsideRepo(repo);
  return evaluateOnly(repo, positionals[0], { env: values.env, uploadAuthorized: values['authorize-upload'] === true });
}
