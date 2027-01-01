import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/genesis-edd.js', import.meta.url));

test('cloud login passes through exactly one result and the client exit code outside a repo', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'edd-login-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (args, env) => spawnSync(process.execPath, [cli, 'cloud', ...args], {
    encoding: 'utf8', cwd: home, env: { HOME: home, PATH: process.env.PATH, ...env },
  });
  const denied = run(['login', '--url', 'http://invalid.test']);
  assert.equal(denied.status, 1);
  assert.equal(JSON.parse(denied.stdout).code, 'cloud_auth_failed');
  assert.equal(denied.stderr, '');
  writeFileSync(path.join(home, 'python3'), `#!/bin/sh
[ "$3" = '--cloud-login' ] || exit 2
printf '%s\\n' '{"status":"authenticated"}'
`, { mode: 0o700 });
  const signedIn = run(['login'], { PATH: `${home}${path.delimiter}${process.env.PATH}` });
  assert.equal(signedIn.status, 0, signedIn.stderr);
  assert.deepEqual(JSON.parse(signedIn.stdout), { status: 'authenticated' });
  assert.equal(signedIn.stderr, '');
});

test('cloud status accepts a project flag without deriving or passing account details from it', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'edd-status-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const status = (...args) => spawnSync(process.execPath, [cli, 'cloud', 'status', ...args], {
    encoding: 'utf8', cwd: home, env: { HOME: home, PATH: home + path.delimiter + process.env.PATH },
  });
  writeFileSync(path.join(home, 'python3'), `#!/bin/sh
[ "$#" = 3 ] && [ "$3" = '--cloud-status' ] || exit 2
printf '%s\\n' '{"status":"authenticated"}'
`, { mode: 0o700 });
  for (const args of [[], ['--repo', path.join(home, 'missing project')], ['--repo=.']]) {
    const result = status(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { status: 'authenticated' });
  }
  assert.notEqual(status('--url', 'https://example.invalid').status, 0);
  assert.notEqual(status('--repo').status, 0);
});
