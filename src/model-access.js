// Public commands return only projected metadata. A saved key is read afresh
// for an explicitly selected provider and passed to the runner on a private pipe.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MODEL_PROVIDER_ENV = Object.freeze({ openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' });
export const MODEL_SOURCES = Object.freeze(['prompt', 'environment', 'keychain', 'shared-keychain']);
const helper = fileURLToPath(new URL('model-keychain.py', import.meta.url));
const durations = ['1h', '24h', 'forever'];
const unavailable = process.platform === 'win32'
  ? 'Use --model-source prompt or environment for a single run on Windows; saved model keys require macOS or Linux.'
  : 'Could not access the local system keychain. Check Python 3 and your unlocked macOS Keychain or Linux Secret Service with secret-tool.';

function providerName(provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider)) {
    throw new Error('Select --provider openai or anthropic.');
  }
  return MODEL_PROVIDER_ENV[provider];
}

function invoke(repo, action, provider, ttl, stdin, shared = false) {
  if (typeof shared !== 'boolean') throw new Error('--shared takes no value.');
  if (process.platform === 'win32') return { status: null };
  const root = realpathSync(repo);
  if (!statSync(root).isDirectory()) throw new Error('Project path must be a directory.');
  // A canonical directory cannot contain a NUL. Preserve all existing project IDs.
  const namespace = shared ? 'genesis-edd\0user-model-key-v1' : root;
  const project = createHash('sha256').update(namespace).digest('hex');
  const env = { PATH: '/usr/bin:/bin' };
  for (const field of ['HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[field]) env[field] = process.env[field];
  }
  // Only the helper reads stdin. Keep the project, provider credentials, and
  // the host's Python/Node startup settings out of the subprocess environment.
  return childProcess.spawnSync('/usr/bin/python3', ['-I', '-B', '-S', helper,
    action, project, provider, ttl ?? '-', stdin ? 'stdin' : 'tty'], {
    cwd: '/', env, maxBuffer: 8192, stdio: [action === 'set' ? 'inherit' : 'ignore', 'pipe', 'ignore'],
    // An interactive prompt must have time to restore the terminal's echo.
    timeout: action === 'set' && !stdin ? 0 : 60000,
  });
}

export function modelAccess(repo, action, { provider, ttl, stdin, shared = false } = {}) {
  const variable = providerName(provider);
  if (typeof shared !== 'boolean') throw new Error('--shared takes no value.');
  if (shared && ttl === 'run') throw new Error('--shared requires saved Keychain access. Remove --shared to use --ttl run.');
  if (!['status', 'set', 'forget'].includes(action)) throw new Error('Use model status, set or forget.');
  if (action !== 'set' && (ttl !== undefined || stdin)) throw new Error('Only model set takes --ttl or --stdin.');
  if (action === 'set') {
    if (ttl === 'run') {
      if (stdin) throw new Error('For one run, supply the provider environment variable at run start. Omit --stdin.');
      const ready = /^[!-~]{1,318}$/.test(process.env[variable] ?? '');
      return { provider, source: 'environment', ttl, status: ready ? 'environment_ready' : 'environment_required',
        variable, next: `Supply ${variable} to run start with --model-provider ${provider} --model-source environment. Nothing was stored.` };
    }
    if (!durations.includes(ttl)) throw new Error('Choose --ttl run, 1h, 24h or forever before providing a model key.');
    if (stdin !== undefined && typeof stdin !== 'boolean') throw new Error('--stdin takes no value.');
  }

  const result = invoke(repo, action, provider, ttl, stdin, shared);
  const base = { provider, source: shared ? 'shared-keychain' : 'keychain' };
  if (action === 'set' && result.status === 2) {
    throw new Error('Enter one model key at the hidden local terminal prompt or use --stdin with a private pipe.');
  }
  if (result.status === 0) {
    const reply = result.stdout.toString('utf8');
    if (action === 'forget' && reply === 'forgotten') return { ...base, status: 'forgotten' };
    if (action === 'status' && reply === 'missing') return { ...base, status: 'missing' };
    if (action === 'status' && ['expired', 'expired_pending'].includes(reply)) {
      return { ...base, status: 'expired', cleanup: reply === 'expired' ? 'removed' : 'retry_forget' };
    }
    const saved = /^saved (1h|24h|forever) (0|[1-9]\d{0,11})$/.exec(reply);
    if (saved && (action === 'status' || (action === 'set' && ttl === saved[1]))) {
      const expires = Number(saved[2]);
      if (saved[1] === 'forever' && expires === 0) return { ...base, status: 'saved', ttl: saved[1], expires_at: null };
      if (saved[1] !== 'forever' && expires > Date.now() / 1000) {
        return { ...base, status: 'saved', ttl: saved[1], expires_at: expires, cleanup: 'on_next_status_or_use_after_expiry' };
      }
    }
  }
  if (action === 'status') return { ...base, status: 'unavailable', message: unavailable };
  throw new Error(unavailable);
}

// Internal runner integration only. Never return this buffer to the CLI.
export function readModelKey(repo, provider, shared = false) {
  providerName(provider);
  const { status, stdout } = invoke(repo, 'read', provider, undefined, undefined, shared);
  if (status !== 0 || !stdout?.length || stdout.length > 318 || stdout.some(byte => byte < 33 || byte > 126)) {
    stdout?.fill(0);
    throw new Error('No usable saved model key. Check model status for the selected scope and provider.');
  }
  return stdout;
}
