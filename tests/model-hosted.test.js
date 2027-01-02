import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { hostedCall, stageInstaBox } from '../src/instabox.js';
import { modelAccess } from '../src/model-access.js';
import { inspectModel, interactiveModelOptions, modelSelection, requireModelSource } from '../src/model-plan.js';
import { promptModelKey } from '../src/model-prompt.js';
import { ROOT } from '../src/project.js';

const synthetic = { OPENAI_API_KEY: 'SYNTHETIC-openai', ANTHROPIC_API_KEY: 'SYNTHETIC-anthropic' };
const selected = { env: 'instabox', modelProvider: 'openai', modelSource: 'environment' };
function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-model-hosted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(cwd, args, status) {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), ...args], {
    cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd, GENESIS_EDD_SKIP_MAP: '1', ...synthetic }, encoding: 'utf8',
  });
  assert.doesNotMatch(result.stdout + result.stderr, /SYNTHETIC/);
  assert.equal(result.status, status, result.stderr || result.stdout);
  return JSON.parse(result.stdout || result.stderr);
}

test('model inspect asks about detected providers without selecting either for a run', (t) => {
  const repo = scratch(t);
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: repo }).status, 0);
  assert.deepEqual(cli(repo, ['model', 'inspect'], 0).detected, []);
  writeFileSync(path.join(repo, 'agent.py'), 'from anthropic import Anthropic\n');
  const report = cli(repo, ['model', 'inspect'], 0);
  assert.deepEqual(report.detected, ['anthropic']);
  assert.deepEqual(report.must_decide, inspectModel(repo).must_decide);
  assert.equal(report.must_decide.decision, 'model_access');
  assert.equal(report.advisory, true);
  assert.equal(modelSelection(repo, { env: 'instabox', ...report }), null);
  writeFileSync(path.join(repo, 'client.py'), 'root = os.getenv("LLM_BASE_URL")\nsecret = os.getenv("LLM_API_KEY")\nurl = root + "/chat/completions"\n');
  assert.deepEqual(inspectModel(repo).detected, ['openai', 'anthropic']);
});

test('local custom routing collects only a reviewed root and model before a separate masked key confirmation', (t) => {
  const repo = scratch(t);
  const base = { env: 'instabox', authorizeUpload: true, modelConfig: 'prompt', approvedBy: 'tester', ref: 'one case',
    modelEnv: 'base=LLM_BASE_URL,key=LLM_API_KEY,model=LLM_MODEL' };
  const dialogs = [], answers = [];
  t.mock.method(childProcess, 'spawnSync', (bin, args, opts) => {
    assert.ok(['osascript', 'zenity', 'powershell.exe'].includes(path.basename(bin)));
    const display = JSON.stringify([args, opts.input]);
    assert.doesNotMatch(display, /FAKE-RUN-KEY/);
    assert.equal(opts.env.OPENAI_API_KEY, undefined);
    dialogs.push(display);
    const answer = answers.shift();
    return { status: answer ? 0 : 1, stdout: Buffer.from(answer ?? '') };
  });
  for (const change of [{ env: 'docker' }, { authorizeUpload: false }, { approvedBy: '' }, { ref: undefined },
    { modelEnv: undefined }, { modelEnv: 'base=LLM_BASE_URL,key=LLM_API_KEY' }, { modelSource: 'environment' },
    { modelBaseUrl: 'https://other.example' }, { modelName: 'preset' }, { modelProvider: 'anthropic' }]) {
    assert.throws(() => interactiveModelOptions({ ...base, ...change }));
  }
  const preview = { ...base, planUpload: true, authorizeUpload: false, approvedBy: undefined, ref: undefined };
  for (const change of [{ authorizeUpload: true }, { approvedPlan: 'fake' }, { modelSource: 'keychain' },
    { modelProvider: 'anthropic' }, { modelBaseUrl: 'https://relay.example' }, { modelEnv: 'base=A_BASE_URL,key=A_API_KEY' }]) {
    assert.throws(() => interactiveModelOptions({ ...preview, ...change }));
  }
  assert.equal(dialogs.length, 0);
  for (const root of [null, 'http://private.local', 'https://relay.example/chat/completions', 'https://relay.example/?token=x']) {
    answers.push(root);
    assert.throws(() => interactiveModelOptions(base));
  }
  assert.equal(dialogs.length, 4);
  answers.push('https://relay.example/v2', null);
  assert.throws(() => interactiveModelOptions(base), /No run started/);
  answers.push('https://relay.example/tenant/v2/\n', 'vendor/chat-1\n', 'FAKE-RUN-KEY\n');
  const options = interactiveModelOptions(base);
  const access = modelSelection(repo, options);
  assert.equal(access.baseUrl, 'https://relay.example/tenant/v2');
  assert.equal(access.mapping.name, 'vendor/chat-1');
  assert.equal(access.source, 'prompt');
  assert.equal(answers.length, 1);
  const key = promptModelKey(access, 1, 1);
  assert.equal(key.toString(), 'FAKE-RUN-KEY');
  key.fill(0);
  assert.match(dialogs.at(-1), /relay.example.*vendor\/chat-1/s);
  assert.match(dialogs.at(-1), /hidden answer|--hide-text|UseSystemPasswordChar = \$true/);
  assert.doesNotMatch(JSON.stringify(options), /FAKE-RUN-KEY|modelConfig/);
});

test('run start refuses implicit hosting, incomplete authorization and conflicting options before staging', (t) => {
  const repo = scratch(t);
  const access = ['--model-provider', 'openai', '--model-source', 'environment'];
  const hosted = ['--env', 'instabox'];
  for (const [args, message] of [
    [access, /--env instabox/],
    [['--env', 'docker', ...access], /--env instabox/],
    [[...hosted, '--model-provider', 'openai'], /--model-source/],
    [[...hosted, '--model-source', 'environment'], /--model-provider/],
    [[...hosted, ...access, '--browser-origin', 'https://books.example'], /--browser-origin/],
    [[...hosted, ...access, '--unavailable', 'no-base'], /--unavailable/],
    [[...hosted, ...access, '--without-env', 'OPENAI_API_KEY'], /withhold/],
    [[...hosted, ...access, '--without-env', 'OTHER, OPENAI_API_KEY'], /withhold/],
    [[...hosted, '--model-provider', 'openai', '--model-source', 'shared-keychain', '--without-env', 'OPENAI_API_KEY'], /withhold/],
  ]) {
    const refusal = cli(repo, ['run', 'start', 'books', '--trial', ...args], 1);
    assert.match(refusal.error, message);
  }
});

test('an explicit local source must be ready and never falls back to another source', (t) => {
  const repo = scratch(t);
  const original = process.env;
  process.env = { OPENAI_API_KEY: synthetic.OPENAI_API_KEY };
  t.after(() => { process.env = original; });
  const fake = t.mock.method(childProcess, 'spawnSync', (_, args, options) => {
    assert.equal(args[4], 'status');
    assert.equal(args[6], 'openai');
    assert.doesNotMatch(JSON.stringify([args, options]), /SYNTHETIC/);
    return { status: 0, stdout: Buffer.from('missing') };
  });
  assert.doesNotThrow(() => requireModelSource(repo, modelSelection(repo, selected)));
  assert.throws(() => requireModelSource(repo, modelSelection(repo, { ...selected, modelProvider: 'anthropic' })), /environment_required/);
  assert.equal(fake.mock.callCount(), 0);
  assert.throws(() => requireModelSource(repo, modelSelection(repo, { ...selected, modelSource: 'keychain' })), /missing/);
  assert.equal(fake.mock.callCount(), 1);
  for (const values of [{ modelProvider: 'toString' }, { modelProvider: ['openai'] }, { modelSource: 'automatic' }]) {
    assert.throws(() => modelSelection(repo, { ...selected, ...values }), /--model-provider/);
  }
});

test('hosted readiness checks only the explicitly selected keychain scope', (t) => {
  const repo = scratch(t);
  const original = process.env;
  process.env = { ...synthetic };
  t.after(() => { process.env = original; });
  const project = modelSelection(repo, { ...selected, modelSource: 'keychain' });
  const shared = modelSelection(repo, { ...selected, modelSource: 'shared-keychain' });
  assert.deepEqual(shared, { provider: 'openai', source: 'shared-keychain' });
  let saved;
  const fake = t.mock.method(childProcess, 'spawnSync', (_, args, options) => {
    const [action, scope, provider] = args.slice(4);
    assert.equal(provider, 'openai');
    assert.doesNotMatch(JSON.stringify([args, options]), /SYNTHETIC/);
    assert.ok(['status', 'set'].includes(action));
    if (action === 'set') saved = scope;
    return { status: 0, stdout: Buffer.from(scope === saved ? 'saved forever 0' : 'missing') };
  });
  for (const [chosen, other] of [[shared, project], [project, shared]]) {
    modelAccess(repo, 'set', { provider: 'openai', ttl: 'forever', shared: chosen === shared, stdin: true });
    assert.doesNotThrow(() => requireModelSource(repo, chosen));
    assert.throws(() => requireModelSource(repo, other), /missing/);
  }
  assert.equal(fake.mock.callCount(), 6);
});

function compose(task, environment = {}, network_mode = 'none') {
  const file = path.join(task, 'environment', 'docker-compose.yaml');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, stringify({ services: { main: { build: '.', network_mode, environment } } }));
  return () => readFileSync(file, 'utf8');
}

test('staging uses the VM loopback, and local source selection stays out of the task and upload options', (t) => {
  const task = scratch(t);
  const repo = scratch(t);
  const original = process.env;
  process.env = { ...synthetic };
  t.after(() => { process.env = original; });
  for (const [provider, source, prefix, suffix] of [
    ['openai', 'environment', 'OPENAI', '/v1'], ['anthropic', 'keychain', 'ANTHROPIC', ''],
    ['openai', 'shared-keychain', 'OPENAI', '/v1'], ['openai', 'prompt', 'OPENAI', '/v1'],
  ]) {
    const read = compose(task, { KEEP: 'original' });
    const access = modelSelection(repo, { env: 'instabox', modelProvider: provider, modelSource: source });
    const hosts = stageInstaBox(task, { modelProvider: access.provider });
    const main = parse(read()).services.main;
    assert.deepEqual(hosts, {});
    assert.equal(main.network_mode, 'none');
    assert.deepEqual(main.environment, { KEEP: 'original', [prefix + '_API_KEY']: 'genesis-vm-only',
      [prefix + '_BASE_URL']: 'http://127.0.0.1:18127' + suffix });
    assert.ok(main.volumes.includes('./.edd-bus:/opt/edd-bus:ro'));
    const options = { harness: 'kit', agent: 'app:Agent', desktop: false, timeout: 2, modelAccess: access, modelRepo: repo };
    const call = hostedCall({ id: 'case', directory: task, hosts }, task, task, options, 1);
    const upload = JSON.parse(call.command.at(-2));
    const local = JSON.parse(call.command.at(-1));
    assert.deepEqual(upload, { steps: 1, agent: 'app:Agent', desktop: false, services: {}, hosted_required: [], model_provider: provider });
    assert.deepEqual(local, { source, repo, node: process.execPath });
    assert.deepEqual(call.env, {});
    assert.doesNotMatch(JSON.stringify({ ...call, command: call.command.slice(0, -1), task: read() }), /shared-keychain/);
    assert.doesNotMatch(JSON.stringify({ call, options, task: read() }), /SYNTHETIC/);
    assert.ok(!read().includes(repo));
  }
});

test('ordinary jobs ignore task-supplied grants and conflicting routes leave the original Compose file intact', (t) => {
  const task = scratch(t);
  const read = compose(task);
  const hosts = stageInstaBox(task);
  assert.deepEqual(parse(read()).services.main.environment, {});
  const forged = { modelProvider: 'openai', model_provider: 'openai', modelAccess: { provider: 'openai', source: 'environment' } };
  const job = hostedCall({ id: 'case', directory: task, hosts, ...forged }, task, task, { timeout: 1 }, 1);
  assert.equal(Object.hasOwn(JSON.parse(job.command.at(-1)), 'model_provider'), false);
  for (const [provider, conflicts] of [
    ['openai', ['OPENAI_API_KEY', 'OPENAI_API_BASE', 'OPENAI_BASE_URL']],
    ['anthropic', ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']],
  ]) {
    for (const field of conflicts) {
      compose(task, { [field]: 'existing' });
      const before = read();
      assert.throws(() => stageInstaBox(task, { modelProvider: provider }), /conflicts/);
      assert.equal(read(), before);
    }
  }
  compose(task);
  assert.throws(() => stageInstaBox(task, { modelProvider: 'openai', screen: true }), /Unsupported/);
  for (const modelProvider of ['unknown', ['openai']]) assert.throws(() => stageInstaBox(task, { modelProvider }), /Unsupported/);
  compose(task, {}, 'host');
  assert.throws(() => stageInstaBox(task, { modelProvider: 'anthropic' }), /disable public networking/);
});

// The private key lives only in this test. The actual wrapper receives an
// ephemeral public key and synthetic environment values, with no OS backend.
test('RSA-3072 wrapping binds the selected key to this job, archive digest and provider', (t) => {
  const repo = scratch(t);
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const encode = key => key.export({ format: 'der', type: 'spki' }).toString('base64');
  const input = { repo, source: 'environment', provider: 'openai', job: 'a'.repeat(32), digest: 'b'.repeat(64), public_key: encode(publicKey) };
  function wrap(fields, env, status, args = [], suffix = '') {
    const request = JSON.stringify({ ...input, ...fields });
    const argv = [...args, path.join(ROOT, 'src/model-wrap.mjs')];
    const result = spawnSync(process.execPath, argv, { cwd: '/', input: request + suffix, env, encoding: 'utf8' });
    assert.doesNotMatch(JSON.stringify([argv, request, result.stdout, result.stderr]), /SYNTHETIC/);
    assert.equal(result.status, status);
    assert.equal(result.stderr, '');
    if (status) assert.equal(result.stdout, '');
    else assert.match(result.stdout, /^[A-Za-z0-9+/]{512}$/);
    return Buffer.from(result.stdout, 'base64');
  }
  const decrypt = (cipher, { job, digest, provider }) => privateDecrypt({
    key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
    oaepLabel: Buffer.from(`genesis-model-v1:${job}:${digest}:${provider}`),
  }, cipher);
  for (const provider of ['openai', 'anthropic']) {
    const cipher = wrap({ provider }, synthetic, 0);
    const context = { ...input, provider };
    assert.equal(decrypt(cipher, context).toString(), synthetic[provider.toUpperCase() + '_API_KEY']);
    for (const change of [{ job: 'c'.repeat(32) }, { digest: 'd'.repeat(64) }, { provider: provider === 'openai' ? 'anthropic' : 'openai' }]) {
      assert.throws(() => decrypt(cipher, { ...context, ...change }));
    }
  }
  const prompted = wrap({ source: 'prompt' }, synthetic, 0, [], '\0SYNTHETIC-once');
  assert.equal(decrypt(prompted, input).toString(), 'SYNTHETIC-once');
  wrap({ source: 'prompt' }, synthetic, 1);
  wrap({ source: 'environment' }, synthetic, 1, [], '\0SYNTHETIC-once');
  // Exercise actual wrap selection with two isolated, in-memory OS items.
  const stub = path.join(repo, 'mock-store.mjs');
  writeFileSync(stub, `
    import child from 'node:child_process';
    import { createHash } from 'node:crypto';
    import { realpathSync } from 'node:fs';
    const id = s => createHash('sha256').update(s).digest('hex');
    const project = id(realpathSync(${JSON.stringify(repo)}));
    const shared = id('genesis-edd\\0user-model-key-v1');
    child.spawnSync = (_, args) => {
      const [action, scope, provider] = args.slice(4);
      if (action !== 'read' || provider !== 'openai' || ![project, shared].includes(scope))
        return { status: 1 };
      return { status: 0, stdout: Buffer.from(scope === shared ? 'test-shared' : 'test-project') };
    };
  `);
  for (const [source, value] of [['keychain', 'test-project'], ['shared-keychain', 'test-shared']]) {
    const cipher = wrap({ source }, synthetic, 0, ['--import', stub]);
    assert.equal(decrypt(cipher, input).toString(), value);
    wrap({ source, provider: 'anthropic' }, synthetic, 1, ['--import', stub]);
  }
  const weak = generateKeyPairSync('rsa', { modulusLength: 2048 });
  for (const change of [{ provider: 'other' }, { provider: ['openai'] }, { source: 'automatic' }, { source: ['environment'] },
    { job: '' }, { digest: 'invalid' },
    { public_key: encode(weak.publicKey) }, { public_key: input.public_key + '\n' }]) wrap(change, synthetic, 1);
  wrap({ provider: 'anthropic' }, { OPENAI_API_KEY: synthetic.OPENAI_API_KEY }, 1);
  for (const value of ['', 'x'.repeat(319), 'spaced key', 'multi\nline']) wrap({}, { OPENAI_API_KEY: value }, 1);
  const maximum = 'm'.repeat(318);
  assert.equal(decrypt(wrap({}, { OPENAI_API_KEY: maximum }, 0), input).toString(), maximum);
});

test('an approved compatible API root is bound to the upload; aliases get only loopback values', (t) => {
  const repo = scratch(t);
  const read = compose(repo);
  const options = { ...selected, modelBaseUrl: 'https://relay.example/team/v1/',
    modelEnv: 'base=LLM_BASE_URL,key=LLM_API_KEY,mode=LLM_MODE,model=LLM_MODEL', modelName: 'test/chat-v2' };
  const access = modelSelection(repo, options);
  const hosts = stageInstaBox(repo, { modelProvider: access.provider, modelMapping: access.mapping });
  const env = parse(read()).services.main.environment;
  assert.equal(env.LLM_BASE_URL, 'http://127.0.0.1:18127/v1');
  assert.equal(env.LLM_MODE, 'http');
  assert.equal(env.LLM_MODEL, 'test/chat-v2');
  assert.equal(env.LLM_API_KEY, 'genesis-vm-only');
  assert.doesNotMatch(read(), /relay\.example/);
  const call = hostedCall({ id: 'case', directory: repo, hosts }, repo, repo, { modelAccess: access, modelRepo: repo, timeout: 1 }, 1);
  assert.equal(JSON.parse(call.command.at(-2)).model_base_url, 'https://relay.example/team/v1');
  compose(repo, { LLM_MODE: 'fixture' });
  const before = read();
  assert.throws(() => stageInstaBox(repo, { modelProvider: access.provider, modelMapping: access.mapping }), /conflicts/);
  assert.equal(read(), before);
  for (const modelBaseUrl of ['http://api.example', 'https://127.0.0.1', 'https://api.internal', 'https://foo.local',
    'https://api.example:8000', 'https://key@api.example', 'https://api.example/../v1', 'https://api.example/v1?key=test',
    'https://api.example/#test', 'https://api.example/%2f', 'https://api.example//v1']) {
    assert.throws(() => modelSelection(repo, { ...options, modelBaseUrl }), /model-base-url/);
  }
  for (const change of [{ modelProvider: 'anthropic' }, { modelSource: 'shared-keychain' }, { modelName: undefined },
    { withoutEnv: 'LLM_API_KEY' }, ...['base=PATH,key=LLM_KEY', 'key=LLM_API_KEY', 'base=APP_BASE_URL,key=AWS_TOKEN',
      'base=APP_BASE_URL,key=APP_TOKEN,mode=NODE_MODE', 'base=LLM_BASE_URL,key=APP_TOKEN,key=LLM_TOKEN',
      'base=APP_BASE_URL,key=APP_KEY,exec=PATH'].map((modelEnv) => ({ modelEnv, modelName: undefined }))]) {
    assert.throws(() => modelSelection(repo, { ...options, ...change }));
  }
});
