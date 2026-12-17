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
