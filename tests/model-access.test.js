import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';
import { MODEL_PROVIDER_ENV, modelAccess, readModelKey } from '../src/model-access.js';
import { modelHints } from '../src/model-detect.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const helper = path.join(root, 'src/model-keychain.py');
const provider = 'openai';
const privateValue = 'PRIVATE-FAKE-VALUE';

function temp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-model-test-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test('only an explicit provider and duration can request local storage', (t) => {
  const fake = t.mock.method(childProcess, 'spawnSync', () => assert.fail('must not launch a helper'));
  for (const [action, options] of [
    ['read', { provider }], ['status', {}], ['forget', { provider: '__proto__' }],
    ['status', { provider, ttl: '1h' }], ['set', { provider }], ['set', { provider, ttl: 'run', stdin: true }],
    ['set', { provider, ttl: privateValue }], ['set', { provider, ttl: '1h', stdin: privateValue }],
    ['forget', { provider, stdin: true }], ['set', { provider: privateValue, ttl: 'forever' }],
  ]) assert.throws(() => modelAccess(root, action, options), error => !error.message.includes(privateValue));
  assert.throws(() => readModelKey(root, 'constructor'), /provider/);
  assert.equal(fake.mock.callCount(), 0);
});

test('sharing requires a boolean flag and a saved duration before any helper access', (t) => {
  const original = process.env;
  process.env = { OPENAI_API_KEY: privateValue };
  t.after(() => { process.env = original; });
  const fake = t.mock.method(childProcess, 'spawnSync', () => assert.fail('unexpected helper access'));
  for (const shared of [null, 0, 1, 'false', 'true', [true], {}]) {
    for (const action of ['set', 'status', 'forget']) {
      const options = action === 'set' ? { provider, shared, ttl: '1h' } : { provider, shared };
      assert.throws(() => modelAccess(root, action, options), /--shared/);
    }
    assert.throws(() => readModelKey(root, provider, shared), /--shared/);
  }
  assert.throws(() => modelAccess(root, 'set', { provider, shared: true, ttl: 'run' }), /shared/i);
  assert.throws(() => main(['model', 'status', '--provider', provider, '--shared=false']), /Invalid model command/);
  assert.equal(fake.mock.callCount(), 0);
});

test('one run checks only the chosen environment variable and never invokes a keychain', () => {
  assert.deepEqual(MODEL_PROVIDER_ENV, { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' });
  const program = `
    import childProcess from 'node:child_process';
    import { modelAccess } from './src/model-access.js';
    childProcess.spawnSync = () => { throw new Error('unexpected access'); };
    const status = (provider) => modelAccess('.', 'set', { provider, ttl: 'run' });
    console.log(JSON.stringify([status('openai'), status('anthropic')]));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: root, env: { OPENAI_API_KEY: privateValue, ANTHROPIC_API_KEY: 'a'.repeat(319) }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE|a{319}/);
  const [ready, absent] = JSON.parse(result.stdout);
  assert.equal(ready.status, 'environment_ready');
  assert.equal(absent.status, 'environment_required');
  assert.match(ready.next, /--model-provider openai --model-source environment/);
});

function fakeKeychain(t, ...inputs) {
  const records = new Map();
  const expires = Math.floor(Date.now() / 1000) + 3600;
  t.mock.method(childProcess, 'spawnSync', (command, args, opts) => {
    assert.equal(command, '/usr/bin/python3');
    assert.deepEqual(args.slice(0, 4), ['-I', '-B', '-S', helper]);
    const [action, project, name, ttl, mode] = args.slice(4);
    assert.match(project, /^[0-9a-f]{64}$/);
    assert.equal(opts.cwd, '/');
    assert.equal(opts.input, undefined);
    assert.equal(opts.env.OPENAI_API_KEY, undefined);
    assert.equal(opts.env.NODE_OPTIONS, undefined);
    assert.equal(opts.env.PYTHONPATH, undefined);
    assert.equal(opts.env.PATH, '/usr/bin:/bin');
    assert.doesNotMatch(JSON.stringify(args), /PRIVATE/);
    const id = project + name;
    const reply = (text, status = 0) => ({ status, stdout: Buffer.from(text), stderr: Buffer.from(privateValue) });
    if (action === 'set') {
      assert.equal(mode, 'stdin');
      assert.equal(opts.stdio[0], 'inherit');
      assert.equal(ttl, '1h');
      assert.ok(inputs.length, 'unexpected keychain write');
      records.set(id, inputs.shift());
    }
    if (action === 'read') return records.has(id) ? reply(records.get(id)) : reply(privateValue, 1);
    if (action === 'forget') {
      records.delete(id);
      return reply('forgotten');
    }
    return reply(records.has(id) ? `saved 1h ${expires}` : 'missing');
  });
  return expires;
}

test('saved keys are scoped by canonical project and provider, never reprinted or written locally', (t) => {
  const repo = temp(t);
  const other = temp(t);
  const alias = path.join(other, 'alias');
  symlinkSync(repo, alias);
  const expires = fakeKeychain(t, privateValue);
  const stored = modelAccess(repo, 'set', { provider, ttl: '1h', stdin: true });
  assert.equal(stored.status, 'saved');
  assert.equal(stored.expires_at, expires);
  assert.match(stored.cleanup, /after_expiry/);
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE/);
  assert.deepEqual(modelAccess(alias, 'status', { provider }), stored);
  assert.equal(modelAccess(other, 'status', { provider }).status, 'missing');
  assert.equal(modelAccess(repo, 'status', { provider: 'anthropic' }).status, 'missing');
  assert.deepEqual(readModelKey(alias, provider), Buffer.from(privateValue));
  assert.equal(modelAccess(repo, 'forget', { provider }).status, 'forgotten');
  assert.throws(() => readModelKey(repo, provider), /No usable saved model key/);
  assert.deepEqual(readdirSync(repo), []);
});

test('explicitly shared keys work across projects without fallback or cross-provider deletion', (t) => {
  const repo = temp(t);
  const other = temp(t);
  const shared = 'PRIVATE-FAKE-SHARED';
  const second = 'PRIVATE-FAKE-SECOND';
  fakeKeychain(t, privateValue, shared, second);
  const options = { provider, ttl: '1h', stdin: true };
  const command = (directory, action, ...flags) => {
    const result = main(['model', action, '--provider', provider, '--repo', directory, '--shared', ...flags]);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
    assert.equal(result.source, 'shared-keychain');
    return result.status;
  };

  assert.equal(modelAccess(repo, 'set', options).source, 'keychain');
  assert.equal(command(repo, 'status'), 'missing');
  assert.throws(() => readModelKey(repo, provider, true), /No usable/);
  assert.equal(command(repo, 'set', '--ttl', '1h', '--stdin'), 'saved');
  assert.equal(command(other, 'status'), 'saved');
  assert.deepEqual(readModelKey(other, provider, true), Buffer.from(shared));
  assert.equal(modelAccess(other, 'status', { provider }).status, 'missing');
  assert.throws(() => readModelKey(other, provider), /No usable/);
  assert.equal(modelAccess(other, 'forget', { provider }).status, 'forgotten');
  assert.deepEqual(readModelKey(repo, provider, true), Buffer.from(shared));
  assert.deepEqual(readModelKey(repo, provider, false), Buffer.from(privateValue));

  assert.equal(modelAccess(repo, 'status', { provider: 'anthropic', shared: true }).status, 'missing');
  assert.throws(() => readModelKey(repo, 'anthropic', true), /No usable/);
  modelAccess(other, 'set', { ...options, provider: 'anthropic', shared: true });
  assert.equal(command(other, 'forget'), 'forgotten');
  assert.equal(command(repo, 'status'), 'missing');
  assert.throws(() => readModelKey(repo, provider, true), /No usable/);
  assert.deepEqual(readModelKey(repo, provider), Buffer.from(privateValue));
  assert.deepEqual(readModelKey(repo, 'anthropic', true), Buffer.from(second));
  for (const directory of [repo, other]) assert.deepEqual(readdirSync(directory), []);
});

test('unavailable keychain, malformed replies and interrupted input fail closed', (t) => {
  let reply;
  t.mock.method(childProcess, 'spawnSync', () => reply);
  for (const [status, data] of [[1, privateValue], [0, privateValue + '\n'], [0, 'a'.repeat(319)], [0, 'saved forever 12345'], [0, 'saved 1h 0']]) {
    reply = { status, stdout: Buffer.from(data), stderr: Buffer.from(privateValue) };
    assert.equal(modelAccess(root, 'status', { provider }).status, 'unavailable');
    assert.throws(() => modelAccess(root, 'forget', { provider }), /system keychain/);
    assert.throws(() => readModelKey(root, provider), /No usable/);
  }
  reply = { status: 2, stdout: Buffer.from(privateValue) };
  assert.throws(() => modelAccess(root, 'set', { provider, ttl: 'forever' }), /hidden local terminal/);
  reply = { status: 0, stdout: Buffer.from('expired_pending') };
  assert.equal(modelAccess(root, 'status', { provider }).cleanup, 'retry_forget');
  reply = { status: 0, stdout: Buffer.from('saved forever 0') };
  assert.equal(modelAccess(root, 'status', { provider }).expires_at, null);
});

// Load the isolated helper as a library so no OS backend can be selected.
// Python receives synthetic values via a pipe and an in-memory store.
function python(script, input = privateValue) {
  const result = spawnSync('python3', ['-I', '-B', '-S', '-c', `
import runpy, sys
mod = runpy.run_path(sys.argv[1])
${script}
`, helper], { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, '');
}

test('a timed key expires exactly on time and cannot be read even if lazy deletion fails', () => {
  python(`
records = {}
def fake(action, scope, name, value=None):
    identity = (scope, name)
    if action == 'put':
        records[identity] = value
    if action == 'delete':
        if locked:
            raise RuntimeError()
        records.pop(identity, None)
    if action == 'get':
        return records.get(identity)

def call(action, ttl='-'):
    return mod['access'](fake, action, 'a' * 64, 'openai', ttl, 'stdin')

def blocked():
    try:
        call('read')
    except RuntimeError:
        return
    assert False

now, locked = 1000, False
mod['time'].time = lambda: now
assert call('status') == b'missing'
blocked()
assert call('set', '1h') == b'saved 1h 4600'
now = 4599
assert call('read') == b'PRIVATE-FAKE-VALUE'
now, locked = 4600, True
blocked()
assert call('status') == b'expired_pending'
locked = False
assert call('status') == b'expired'
assert not records
mod['access'].__globals__['prompt'] = lambda *args: b'fake'
assert call('set', '24h') == b'saved 24h 91000'
now = 91000
blocked()
assert not records
assert call('set', 'forever') == b'saved forever 0'
now += 10**9
assert call('read') == b'fake'
assert call('forget') == b'forgotten'
blocked()
for corrupt in (b'v1 1h 0 fake', b'v1 forever 1 fake', b'v1 24h 99999999999 fake', b'v1 forever 0 a b'):
    records['a' * 64, 'openai'] = corrupt
    blocked()
`);
});

test('a pipe requires explicit selection and an echoing terminal fallback is refused', () => {
  python(`
import warnings
prompt = mod['prompt']
try:
    prompt('openai', 'tty')
    assert False
except ValueError:
    pass
assert prompt('openai', 'stdin') == b'private'
mod['os'].isatty = lambda fd: True
def echoing(*args):
    warnings.warn('fallback', mod['getpass'].GetPassWarning)
    assert False
mod['getpass'].getpass = echoing
try:
    prompt('openai', 'tty')
    assert False
except mod['getpass'].GetPassWarning:
    pass
`, 'private\r\n');
  for (const invalid of ['', 'first\nsecond', 'x'.repeat(319), 'a\0b']) {
    python(`
try:
    mod['prompt']('anthropic', 'stdin')
    assert False
except ValueError:
    pass
`, invalid);
  }
});

test('Linux passes only the record on stdin and the operation and scope on argv', () => {
  python(`
data = sys.stdin.buffer.read()
def fake(args, input, capture_output, timeout):
    assert args[:2] == ['/usr/bin/secret-tool', 'store']
    assert args[-4:] == ['project', 'a'*64, 'provider', 'openai']
    assert data.decode() not in str(args) and input == data
    return mod['subprocess'].CompletedProcess(args, 0, b'', b'')
mod['subprocess'].run = fake
mod['secret_service']('put', 'a'*64, 'openai', data)
`);
});

test('hints inspect bounded app source while skipping ignored paths, local config and tests', (t) => {
  const dir = temp(t);
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir }).status, 0);
  git('init', '--quiet');
  const write = (file, contents = 'from openai import OpenAI') => {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), contents);
  };
  for (const file of ['.env', '.env.py', 'src/settings.py', 'docs/run.py', 'src/secrets.py',
    'config.py', 'vendor/client.py', 'app.test.ts', 'src/__tests__/client.ts']) write(file);
  write('.gitignore', 'ignore-me/\n');
  write('ignore-me/worker.py');
  write('main.py', 'print("hello")');
  write('src/big.ts', ' '.repeat(65536) + 'new OpenAI()');
  symlinkSync('config.py', path.join(dir, 'linked.py'));
  assert.deepEqual(modelHints(dir), []);
  // A new project has no tracked files yet. Ignore rules still apply.
  write('main.py', 'import anthropic');
  assert.deepEqual(modelHints(dir), ['anthropic']);
  git('add', '--all');
  assert.deepEqual(modelHints(dir), ['anthropic']);
  write('main.py', 'from anthropic import Anthropic\nimport openai');
  assert.deepEqual(modelHints(dir), ['openai', 'anthropic']);
});

test('macOS stores, rotates and forgets one local item through a fake Security framework', () => {
  python(`
import ctypes as ct

class FakeFramework:
    value = None
    def SecKeychainCopyDefault(self, keychain):
        keychain._obj.value = 1
        return 0
    def check(self, chain, size, service, length, account):
        assert chain.value == 1 and size == len(service) and length == len(account)
        assert service == b'Genesis EDD model key' and account == b'a'*64 + b'/anthropic'
    def SecKeychainFindGenericPassword(self, *args):
        self.check(*args[:5])
        if self.value is None:
            return -25300
        length, data, item = args[5:]
        item._obj.value = 2
        if data is not None:
            self.buffer = ct.create_string_buffer(self.value)
            length._obj.value = len(self.value)
            data._obj.value = ct.addressof(self.buffer)
        return 0
    def SecKeychainAddGenericPassword(self, *args):
        self.check(*args[:5])
        length, self.value, item = args[5:]
        assert item is None and length == len(self.value)
        return 0
    def SecKeychainItemModifyAttributesAndData(self, item, attr, length, value):
        assert item.value == 2 and attr is None and length == len(value)
        self.value = value
        return 0
    def SecKeychainItemDelete(self, item):
        assert item.value == 2
        self.value = None
        return 0
    def SecKeychainItemFreeContent(self, attr, data):
        self.buffer = None
    def CFRelease(self, pointer):
        assert pointer.value in (1, 2)

framework = FakeFramework()
ct.CDLL = lambda path: framework
def call(action, value=None):
    return mod['mac_keychain'](action, 'a'*64, 'anthropic', value)
value = sys.stdin.buffer.read()
assert call('get') is None
call('put', value)
assert call('get') == value and framework.buffer is None
call('put', b'changed')
assert call('get') == b'changed'
call('delete')
assert call('get') is None
framework.SecKeychainFindGenericPassword = lambda *args: -25293
try:
    call('put', value)
    assert False
except RuntimeError:
    assert framework.value is None
`);
});

test('model inspect offers the retention choice before authoring on a fresh Git repository', (t) => {
  const cwd = temp(t);
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd }).status, 0);
  writeFileSync(path.join(cwd, 'app.ts'), "import OpenAI from 'openai';\n");
  writeFileSync(path.join(cwd, '.env'), 'ANTHROPIC_API_KEY=' + privateValue);
  const result = spawnSync(process.execPath, [path.join(root, 'bin/genesis-edd.js'), 'model', 'inspect'], {
    cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd, GENESIS_EDD_SKIP_MAP: '1' }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.detected, ['openai']);
  assert.equal(output.advisory, true);
  assert.equal(output.must_decide.by, 'user');
  assert.deepEqual(output.must_decide.retention, ['run', '1h', '24h', 'forever']);
});

test('the real local prompt hides input and restores echo on a private pseudo-terminal', { skip: process.platform === 'win32' }, () => {
  python(`
import os, pty, signal, termios
value = sys.stdin.buffer.read()
pid, master = pty.fork()
if not pid:
    signal.alarm(4)
    result = mod['prompt']('openai', 'tty')
    restored = termios.tcgetattr(0)[3] & termios.ECHO
    print('DONE', flush=True)
    os._exit(0 if result == value and restored else 1)
try:
    transcript = b''
    while b'hidden' not in transcript:
        transcript += os.read(master, 512)
    os.write(master, value + b'\\n')
    while b'DONE' not in transcript:
        transcript += os.read(master, 512)
    assert value not in transcript
finally:
    status = os.waitpid(pid, 0)[1]
    os.close(master)
    assert status == 0
`);
});
