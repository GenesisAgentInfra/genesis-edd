import { lstatSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { digest, localPath, readJSON } from './project.js';
import { inspectCloudResult } from './hosted-job.js';
import { MODEL_PROVIDER_ENV, MODEL_SOURCES, modelAccess } from './model-access.js';
import { modelHints } from './model-detect.js';
import { promptModelName, promptModelRoot } from './model-prompt.js';

export function inspectModel(repo) {
  const providers = modelHints(repo);
  return { detected: providers, advisory: true, supported: Object.keys(MODEL_PROVIDER_ENV),
    ...(providers.length ? { must_decide: { by: 'user', decision: 'model_access',
      question: 'Does the evaluated path need a model key? Choose the protocol, API root, model and local retention before authoring.',
      retention: process.platform === 'win32' ? ['run'] : ['run', '1h', '24h', 'forever'], alternatives: ['already_configured', 'not_required', 'defer'],
      cloud_retention: 'one attempt in VM memory', input: 'Use --model-config prompt --plan-upload with a reviewed --model-env mapping to enter the OpenAI-compatible API root and model locally. Use the preview’s model_args for the approved run. Only then enter the masked key. Never paste a key in chat.' } } : {}) };
}

// The API root is a run argument, never inferred from the application, its
// .env, or the packaged case. The VM additionally checks and pins DNS.
function upstream(value) {
  const match = typeof value === 'string' && value.length <= 512 &&
    /^https:\/\/([a-z0-9.-]+)((?:\/[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*)*)\/?$/.exec(value);
  const host = match?.[1];
  if (!host || host.length > 253 || !/\.[a-z]{2,63}$/.test(host) || /\.(localhost|internal|local|home\.arpa)$/.test(host) ||
      !host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new Error('--model-base-url needs a public HTTPS API root without credentials, port, query or fragment.');
  }
  return 'https://' + host + match[2];
}

function mapping(value, name) {
  const env = {};
  const keys = { base: /_(?:BASE_URL|API_BASE|ENDPOINT)$/, key: /_(?:API_KEY|TOKEN|KEY)$/, mode: /_MODE$/, model: /_(?:MODEL|MODEL_NAME)$/ };
  for (const entry of typeof value === 'string' ? value.split(',') : []) {
    const [role, variable, extra] = entry.split('=');
    if (extra !== undefined || !Object.hasOwn(keys, role) || Object.hasOwn(env, role) || !variable ||
        !/^[A-Z][A-Z0-9_]{1,63}$/.test(variable) || !keys[role].test(variable) ||
        /^(?:OPENAI|ANTHROPIC|GENESIS|EDD|HARBOR|LD|DYLD|PYTHON|NODE|DOCKER|COMPOSE|AWS|GIT|SSH|CI)_/.test(variable)) {
      throw new Error('Invalid or reserved --model-env mapping. Use separate application model variables.');
    }
    env[role] = variable;
  }
  if (!env.base || !env.key || Boolean(env.model) !== (name !== undefined) ||
      (env.model && (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(name)))) {
    throw new Error('--model-env requires base=VAR,key=VAR and an optional mode=VAR or model=VAR paired with --model-name.');
  }
  return { env, ...(env.model ? { name } : {}) };
}

export function modelSelection(repo, options) {
  const { modelProvider: provider, modelSource: source } = options;
  const { modelBaseUrl, modelEnv, modelName } = options;
  const custom = modelBaseUrl !== undefined || modelEnv !== undefined || modelName !== undefined;
  if (!custom && provider === undefined && source === undefined) return null;
  if (custom && provider !== 'openai') throw new Error('Custom model routing requires --model-provider openai.');
  if (options.env !== 'instabox' || options.browserOrigin !== undefined || options.unavailable !== undefined) {
    throw new Error('Model access requires --env instabox without --browser-origin or --unavailable.');
  }
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider) || !MODEL_SOURCES.includes(source)) {
    throw new Error('Choose --model-provider openai|anthropic and --model-source prompt|environment|keychain|shared-keychain together.');
  }
  const withheld = [options.withoutEnv ?? []].flat().flatMap((name) => String(name).split(',')).map((s) => s.trim());
  if (withheld.includes(MODEL_PROVIDER_ENV[provider])) throw new Error('Cannot withhold the selected provider key.');
  const access = { provider, source };
  if (modelBaseUrl !== undefined) {
    if (!['prompt', 'environment'].includes(source)) throw new Error('For a custom upstream, supply a dedicated run key with --model-source prompt or environment.');
    access.baseUrl = upstream(modelBaseUrl);
  }
  if (modelEnv !== undefined || modelName !== undefined) {
    access.mapping = mapping(modelEnv, modelName);
    if (Object.values(access.mapping.env).some((v) => withheld.includes(v))) throw new Error('Cannot withhold a mapped model variable.');
  }
  return access;
}

export function requireModelSource(repo, { provider, source }) {
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider) || !MODEL_SOURCES.includes(source)) {
    throw new Error('Invalid model access selection.');
  }
  if (source === 'prompt') return; // Open only after the approved tasks have staged.
  const status = source === 'environment'
    ? modelAccess(repo, 'set', { provider, ttl: 'run' })
    : modelAccess(repo, 'status', { provider, shared: source === 'shared-keychain' });
  if (!['saved', 'environment_ready'].includes(status.status)) {
    throw new Error(`Model access unavailable (${status.status}). Set up ${provider} locally or change the explicitly selected source.`);
  }
}

// Resolve the two non-secret fields before staging, so normal routing,
// admission, result binding and recovery all see the same immutable plan.
// The separate final key dialog still runs only after admission and staging.
export function interactiveModelOptions(options) {
  const preview = options.planUpload === true;
  if (options.modelConfig !== 'prompt' || options.env !== 'instabox' || options.approvedPlan !== undefined ||
      (preview ? options.authorizeUpload : options.authorizeUpload !== true) || options.modelEnv === undefined ||
      options.resume !== undefined || options.mode !== undefined || options.browserOrigin !== undefined || options.unavailable !== undefined ||
      options.modelBaseUrl !== undefined || options.modelName !== undefined ||
      ![undefined, 'openai'].includes(options.modelProvider) || ![undefined, 'prompt'].includes(options.modelSource)) {
    throw new Error('--model-config prompt requires --model-env and either --plan-upload or a directly approved OpenAI-compatible Cloud run without preset URL, name or other key source.');
  }
  if (!preview && ![options.approvedBy, options.ref].every(value => typeof value === 'string' && value.trim())) {
    throw new Error('Approve the run and possible provider charges with --approved-by and --ref before opening local configuration.');
  }
  mapping(options.modelEnv, 'validation');
  const modelBaseUrl = upstream(promptModelRoot(preview));
  if (/\/(?:chat\/completions|responses)$/i.test(modelBaseUrl)) throw new Error('Enter the API root without the operation path. No run started.');
  const modelName = promptModelName(preview);
  if (/^(?:sk-|Bearer|https?:)/i.test(modelName)) throw new Error('Enter a model identifier only. No run started.');
  mapping(options.modelEnv, modelName);
  const { modelConfig, ...rest } = options;
  return { ...rest, modelProvider: 'openai', modelSource: 'prompt', modelBaseUrl, modelName };
}

// Count only acknowledgements and result bytes from the corresponding jobs.
// Neither an accepted key nor a completed sandbox proves an inference call.
export function modelAccessEvidence(access, calls, inputs) {
  const expected = { provider: access.provider, scope: 'attempt',
    ...(access.baseUrl ? { upstream_sha256: digest(access.baseUrl).slice(7) } : {}) };
  const summary = { ...expected, source: access.source, model_name: access.mapping?.name ?? null,
    attempts: 0, key_accepted: 0, key_consumed: 0, results_verified: 0, model_calls: null };
  for (const { id, logs, attempts } of calls) {
    for (let i = 1; i <= attempts; i++) {
      summary.attempts++;
      try {
        const file = name => localPath(logs, `attempt-${i}/${name}`);
        const { job, identity } = readJSON(file('job.json'));
        if (!/^[a-f0-9]{32}$/.test(job) || identity?.mode !== 'eval' ||
            (inputs && inputs[id] !== identity.input_sha256) || readJSON(file('model-key.json')).state !== 'accepted') continue;
        summary.key_accepted++;
        const receipt = readJSON(file('receipt.json'));
        if (receipt.job === job && receipt.input_sha256 === identity.input_sha256 && receipt.audit?.model_handoff === 'consumed') summary.key_consumed++;
        const archive = file('result.tgz');
        const info = lstatSync(archive);
        if (!info.isFile() || info.size > 128 * 1024 * 1024) continue;
        const vm = inspectCloudResult(readFileSync(archive), receipt, { ...identity, job });
        if (isDeepStrictEqual(vm.model_access, expected)) summary.results_verified++;
      } catch { /* Partial handoffs remain visible. Do not retry or turn them into usage. */ }
    }
  }
  return summary;
}
