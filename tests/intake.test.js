import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cli, git, useFakeTools } from './helpers/edd.js';

const protocol = { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' };
const pass = { start: 'pass', reply: 'pass' };
const request = { schemaVersion: 1, application: { type: 'local', path: 'candidate' }, spec: {
  interface: protocol, probe: { synthetic: 'PROBE_ONLY' }, cases: [
    { id: 'a', input: { id: 1 }, expect: { ok: true } }, { id: 'b', input: {}, expect: false },
  ],
} };
const flags = ['--mode', 'eval', '--env', 'docker'];
function setup(t) {
  const tools = useFakeTools(t);
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-intake-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'candidate');
  mkdirSync(path.join(app, 'app'), { recursive: true });
  git(app, ['init', '-q', '-b', 'main']);
  const put = (file, obj) => writeFileSync(path.join(app, file), JSON.stringify(obj));
  put('package.json', { scripts: { start: 'touch HOST_RAN' }, engines: { node: '22' } });
  put('package-lock.json', {});
  function run(input, ...args) {
    writeFileSync(path.join(root, 'request.json'), JSON.stringify(input));
    return cli(['intake', 'request.json', '--repo', root, ...args]);
  }
  const results = (values) => put('app/results.json', values);
  return { tools, app, root, run, results };
}

test('intake prepares without EDD, then runs the probe and each expectation in separate tasks', (t) => {
  const { tools, app, root, run, results } = setup(t);
  const preview = run(request);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.json.status, 'detected');
  assert.equal(preview.json.saved, false);
  assert.deepEqual(preview.json.runtime.install, [['npm', 'ci']]);
  assert.equal(run({ ...request, spec: {} }).json.status, 'needs_input');
  assert.equal(tools.runs().length, 0);
  const outcomes = { 'runtime-probe': pass, 'runtime-case-1': { ...pass, expect: 'pass' }, 'runtime-case-2': { ...pass, expect: 'fail' } };
  results(outcomes);
  const verified = run(request, '--mode', 'verify', '--env', 'docker');
  assert.equal(verified.json.status, 'verified', verified.stderr + verified.stdout);
  assert.equal(verified.json.runtime_digest, preview.json.digest);
  assert.match(verified.json.source_digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(verified.json.verdict, undefined);
  assert.equal(tools.runs().length, 1);
  const failed = run(request, ...flags);
  assert.equal(failed.status, 1);
  assert.equal(failed.json.verdict, 'fail', failed.stderr + failed.stdout);
  assert.equal(failed.json.source_digest, verified.json.source_digest);
  assert.deepEqual(failed.json.cases, [{ id: 'a', result: 'pass' }, { id: 'b', result: 'fail' }]);
  assert.doesNotMatch(failed.stdout, /PROBE_ONLY/);
  results({ ...outcomes, 'runtime-case-2': outcomes['runtime-case-1'] });
  const passed = run(request, ...flags);
  assert.equal(passed.json.verdict, 'pass');
  assert.notEqual(passed.json.source_digest, failed.json.source_digest);
  assert.equal(tools.runs().length, 7);
  for (const dir of [app, root]) for (const f of ['.genesis', 'HOST_RAN', '.dockerignore']) assert.ok(!existsSync(path.join(dir, f)));
});

test('intake stops on a technical failure without a business verdict', (t) => {
  const { tools, run, results } = setup(t);
  for (const [id, count] of [['runtime-probe', 1], ['runtime-case-1', 3]]) {
    results({ 'runtime-probe': pass, [id]: { ...pass, reply: 'fail' } });
    const result = run(request, ...flags);
    assert.equal(result.status, 1);
    assert.equal(result.json.stage, 'reply');
    assert.equal(result.json.status, 'blocked');
    assert.equal(result.json.verdict, undefined);
    assert.equal(result.json.blocked_case, count === 1 ? undefined : 'a');
    assert.equal(tools.runs().length, count);
  }
});

test('intake rejects escaping paths, implicit execution, conflicting interfaces and unsafe cases before launch', (t) => {
  const { tools, app, root, run } = setup(t);
  symlinkSync(app, path.join(root, 'link'), 'dir');
  for (const path of ['.', '../', app, 'link']) assert.notEqual(run({ ...request, application: { type: 'local', path } }, ...flags).status, 0);
  for (const args of [['--mode', 'verify'], ['--env', 'docker'], ['--mode', 'eval', '--env', 'instabox']]) {
    assert.equal(run(request, ...args).json.code, 'intake_invalid');
  }
  const one = request.spec.cases[0];
  for (const spec of [{ interface: protocol }, { ...request.spec, probe: undefined }, ...[[], [one, one], [{ ...one, expect: undefined }],
    [{ ...one, input: 2 ** 54 }], [{ ...one, id: '../escape' }]].map((cases) => ({ ...request.spec, cases }))]) {
    assert.equal(run({ ...request, spec }, ...flags).json.code, 'intake_invalid');
  }
  for (const extra of [{ env: 'docker' }, { schemaVersion: 2 }, { runtime: { interface: { kind: 'http' } } }]) {
    assert.equal(run({ ...request, ...extra }, ...flags).json.code, 'intake_invalid');
  }
  const api = { kind: 'http', input: 'json', output: 'json', lifecycle: 'persistent', port: 3000, method: 'GET', path: '/q', readyPath: '/' };
  assert.equal(run({ ...request, spec: { ...request.spec, interface: api, probe: [] } }, ...flags).json.code, 'runtime_input_invalid');
  rmSync(path.join(app, '.git'), { recursive: true });
  const missing = run(request, ...flags);
  assert.equal(missing.json.stage, 'context');
  assert.equal(missing.json.verdict, undefined);
  assert.equal(tools.runs().length, 0);
});
