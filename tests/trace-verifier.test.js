import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const helper = new URL('../skills/write-eval/assets/trace.py', import.meta.url);
const checks = [
  { id: 'c1', then: 'first condition', role: 'gating' },
  { id: 'c2', then: 'second condition', role: 'gating' },
  { id: 'd1', role: 'diagnostic' },
];

function project(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'edd-verify-trace-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tests = path.join(directory, 'tests');
  const out = path.join(directory, 'out');
  const trace = path.join(directory, 'input.json');
  mkdirSync(tests);
  copyFileSync(helper, path.join(tests, 'trace.py'));
  writeFileSync(path.join(tests, 'checks.json'), JSON.stringify({ checks }));
  writeFileSync(path.join(tests, 'trace-input.json'), JSON.stringify({ path: trace }));
  writeFileSync(path.join(tests, 'assess.py'), 'def evaluate(trace):\n    return trace["answers"]\n');

  return {
    tests, trace,
    run() {
      execFileSync('python3', ['-I', path.join(tests, 'trace.py')], {
        cwd: directory, env: { ...process.env, GENESIS_OUT: out }, stdio: 'pipe',
      });
      const read = (name) => JSON.parse(readFileSync(path.join(out, name), 'utf8'));
      const business = read('business.json');
      const native = read('check-results.json').results;
      assert.deepEqual(native, business.checks.map(({ name, ...row }) => row));
      assert.equal(read('reward.json').reward, Number(business.verdict === 'pass'));
      assert.equal(read('reward.txt'), Number(business.verdict === 'pass'));
      return business;
    },
  };
}

test('frozen assessor reads the supplied trace and both output contracts preserve text and gating roles', (t) => {
  const { trace, run } = project(t);
  const evidence = 'a quote " and a tab\tnewline\n\\ 雪\u0000';
  writeFileSync(trace, JSON.stringify({ answers: {
    c2: ['pass', 'checked'], c1: ['pass', evidence], d1: ['fail', 'for observation only'],
  } }));
  const result = run();
  assert.equal(result.verdict, 'pass');
  assert.deepEqual(result.checks.map((c) => c.name), ['first condition', 'second condition', 'd1']);
  assert.deepEqual(result.checks.map((c) => c.id), ['c1', 'c2', 'd1']);
  assert.equal(result.checks[0].evidence, evidence);
});

test('a missing or malformed required answer stays unknown; an observed failure still has priority', (t) => {
  const { trace, run } = project(t);
  writeFileSync(trace, JSON.stringify({ answers: { c1: ['pass', 'checked'] } }));
  assert.deepEqual(run().checks.map((c) => c.result), ['pass', 'unknown', 'unknown']);
  assert.equal(run().verdict, 'unknown');
  writeFileSync(trace, JSON.stringify({ answers: { c1: ['fail', 'unchanged state'], c2: ['pass', ' '] } }));
  const result = run();
  assert.equal(result.verdict, 'fail');
  assert.deepEqual(result.checks.map((c) => c.result), ['fail', 'unknown', 'unknown']);
});

test('absent or invalid input, an unknown ID, or a broken assessor cannot award credit', (t) => {
  const { tests, trace, run } = project(t);
  function assertUnknown() {
    const result = run();
    assert.equal(result.verdict, 'unknown');
    assert.deepEqual(result.checks.map((c) => c.result), ['unknown', 'unknown', 'unknown']);
  }
  assertUnknown();
  writeFileSync(trace, 'broken json');
  assertUnknown();
  writeFileSync(trace, JSON.stringify({ answers: { c1: ['pass', 'ok'], c2: ['pass', 'ok'], bad: ['pass', 'ok'] } }));
  assertUnknown();
  writeFileSync(path.join(tests, 'assess.py'), 'def evaluate(trace):\n    raise SystemExit(0)\n');
  assertUnknown();
  rmSync(path.join(tests, 'assess.py'));
  assertUnknown();
});

test('malformed or diagnostic-only check declarations cannot produce a passing verdict', (t) => {
  const { tests, trace, run } = project(t);
  writeFileSync(trace, JSON.stringify({ answers: { d1: ['pass', 'observed'] } }));
  writeFileSync(path.join(tests, 'checks.json'), JSON.stringify({ checks: [checks[2]] }));
  assert.equal(run().verdict, 'unknown');
  writeFileSync(path.join(tests, 'checks.json'), JSON.stringify({ checks: [checks[2], checks[2]] }));
  assert.equal(run().verdict, 'unknown');
});
