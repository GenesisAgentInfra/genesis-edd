import { MODEL_PROVIDER_ENV, MODEL_SOURCES, modelAccess } from './model-access.js';
import { modelHints } from './model-detect.js';

export function inspectModel(repo) {
  const providers = modelHints(repo);
  return { detected: providers, advisory: true, supported: Object.keys(MODEL_PROVIDER_ENV),
    ...(providers.length ? { must_decide: { by: 'user', decision: 'model_access',
      question: 'Does the evaluated path need a model key? Choose its provider and local retention before authoring.',
      retention: ['run', '1h', '24h', 'forever'], alternatives: ['already_configured', 'not_required', 'defer'],
      cloud_retention: 'one attempt in VM memory', input: 'Local hidden prompt or existing provider environment variable. Never paste a key in chat.' } } : {}) };
}

export function modelSelection(repo, options) {
  const { modelProvider: provider, modelSource: source } = options;
  if (provider === undefined && source === undefined) return null;
  if (options.env !== 'instabox' || options.browserOrigin !== undefined || options.unavailable !== undefined) {
    throw new Error('Model access requires --env instabox without --browser-origin or --unavailable.');
  }
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider) || !MODEL_SOURCES.includes(source)) {
    throw new Error('Choose --model-provider openai|anthropic and --model-source environment|keychain|shared-keychain together.');
  }
  const withheld = [options.withoutEnv ?? []].flat().flatMap((name) => String(name).split(',')).map((s) => s.trim());
  if (withheld.includes(MODEL_PROVIDER_ENV[provider])) throw new Error('Cannot withhold the selected provider key.');
  return { provider, source };
}

export function requireModelSource(repo, { provider, source }) {
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider) || !MODEL_SOURCES.includes(source)) {
    throw new Error('Invalid model access selection.');
  }
  const status = source === 'environment'
    ? modelAccess(repo, 'set', { provider, ttl: 'run' })
    : modelAccess(repo, 'status', { provider, shared: source === 'shared-keychain' });
  if (!['saved', 'environment_ready'].includes(status.status)) {
    throw new Error(`Model access unavailable (${status.status}). Set up ${provider} locally or change the explicitly selected source.`);
  }
}
