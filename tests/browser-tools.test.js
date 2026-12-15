import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT } from '../src/project.js';

const origin = 'https://books.example';
const request = 'a'.repeat(32);

// The CLI has only this stub on PATH. Record exactly what crosses the
// control boundary, without opening a browser or reading a runner profile.
function browser(t) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'edd-browser-control-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const log = path.join(cwd, 'calls');
  writeFileSync(path.join(cwd, 'python3'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] !== '-I' || args[1] !== '-B' || !args[2].endsWith('/hosted_client.py') || args[3] !== '--browser') process.exit(2);
fs.appendFileSync('calls', JSON.stringify([args[4], JSON.parse(fs.readFileSync(0, 'utf8'))]) + '\\n');
console.error('PRIVATE upstream diagnostic');
process.stdout.write(process.env.REPLY);
`, { mode: 0o755 });
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  function cli(action, args, reply = {}, code = 0) {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'browser', action, ...args], {
      cwd, encoding: 'utf8', env: { PATH: cwd, HOME: cwd, GENESIS_EDD_SKIP_MAP: '1',
        REPLY: typeof reply === 'string' ? reply : JSON.stringify({ origin, state: 'PRIVATE', ...reply }) },
    });
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
    assert.equal(result.status, code, result.stderr || result.stdout);
    return JSON.parse(result.stdout || result.stderr);
  }
  return { cli, calls };
}

test('browser commands send only the authorized operation, site and matching request', (t) => {
  const { cli, calls } = browser(t);
  const site = ['--origin', origin];
  const ticket = ['--request', request];
  const expires_at = Math.floor(Date.now() / 1000) + 60;
  assert.deepEqual(cli('status', site, { status: 'login_required' }), { origin, status: 'login_required' });
  const connect = cli('connect', [...site, '--consent'], { status: 'awaiting_owner', request });
  assert.equal(connect.request, request);
  assert.equal(connect.status, 'awaiting_owner');
  const saved = { status: 'saved', expires_at };
  assert.deepEqual(cli('save', [...site, ...ticket, '--consent'], saved), { origin, ...saved, access: 'recheck_at_run' });
  assert.deepEqual(cli('status', site, saved), { origin, ...saved, access: 'recheck_at_run' });
  assert.deepEqual(cli('abort', [...site, ...ticket], { status: 'aborted' }), { origin, status: 'aborted' });
  assert.deepEqual(cli('revoke', [...site, '--consent'], { status: 'revoked' }), { origin, status: 'revoked' });
  assert.deepEqual(calls(), [
    ['status', { origin }], ['connect', { origin, consent: true }], ['save', { origin, consent: true, request }],
    ['status', { origin }], ['abort', { origin, request }], ['revoke', { origin, consent: true }],
  ]);
});

test('invalid origin, consent or request cannot make a control call', (t) => {
  const { cli, calls } = browser(t);
  const site = ['--origin', origin];
  for (const [action, ...args] of [
    ['connect', ...site], ['save', ...site, '--request', request], ['revoke', ...site],
    ['status', ...site, '--consent'], ['status', ...site, '--request', request],
    ['save', ...site, '--consent'], ['abort', ...site, '--request', 'PRIVATE'],
    ['connect', '--origin', 'https://PRIVATE@books.example', '--consent'],
    ['status', '--origin', origin + '/?PRIVATE'], ['status', '--origin', 'https://localhost'],
    ['abort', ...site, '--request', request, '--consent'], ['unknown', ...site],
  ]) assert.ok(cli(action, args, {}, 1).error);
  assert.deepEqual(calls(), []);
});

test('only a launched desktop reports opened, status waits without saving or opening', (t) => {
  const { cli, calls } = browser(t);
  const site = ['--origin', origin];
  const pending = { status: 'awaiting_owner', request, expires_at: Math.floor(Date.now() / 1000) + 60 };
  const opened = cli('connect', [...site, '--consent'], { ...pending, opened: true, url: 'PRIVATE' });
  assert.deepEqual(opened, { origin, ...pending, opened: true, next: opened.next });
  assert.match(opened.next, /Finish sign-in/);
  assert.doesNotMatch(opened.next, /browser save/);
  const waiting = cli('status', site, pending);
  assert.deepEqual(waiting, { origin, ...pending, next: waiting.next });
  assert.match(waiting.next, /browser status/);
  assert.deepEqual(calls(), [['connect', { origin, consent: true }], ['status', { origin }]]);
  for (const reply of [pending, { ...pending, opened: false }, { ...pending, opened: true, claim: 'PRIVATE' },
    { ...pending, opened: true, expires_at: 1 }]) {
    assert.equal(cli('connect', [...site, '--consent'], reply, 1).status, 'unavailable');
  }
  assert.equal(cli('status', site, { ...pending, expires_at: 1 }, 1).status, 'unavailable');
});

test('desktop launch failure reports confirmed cancellation or a safe way to cancel', (t) => {
  const { cli } = browser(t);
  const connect = (aborted) => cli('connect', ['--origin', origin, '--consent'],
    { status: 'desktop_open_failed', aborted, request, error: 'PRIVATE' }, 1);
  const canceled = connect(true);
  assert.equal(canceled.status, 'unavailable');
  assert.equal(canceled.request, undefined);
  assert.match(canceled.message, /default browser/);
  const uncertain = connect(false);
  assert.equal(uncertain.status, 'unavailable');
  assert.equal(uncertain.request, request);
  assert.match(uncertain.message, /browser abort/);
});

test('expired, malformed and mismatched provider replies cannot report a usable session', (t) => {
  const { cli } = browser(t);
  const saved = { status: 'saved', expires_at: Math.floor(Date.now() / 1000) + 60 };
  for (const reply of ['PRIVATE invalid JSON', { ...saved, origin: 'https://other.example' },
    { ...saved, expires_at: 1 }, { ...saved, expires_at: 'PRIVATE' }, { status: 'revoked' }]) {
    assert.equal(cli('status', ['--origin', origin], reply, 1).status, 'unavailable');
  }
  const pending = { status: 'awaiting_owner', request: 'PRIVATE invalid request' };
  assert.equal(cli('connect', ['--origin', origin, '--consent'], pending, 1).status, 'unavailable');
});
