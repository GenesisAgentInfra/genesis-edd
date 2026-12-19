import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { localCatalog } from '../src/catalog.js';

function bookstore(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-bookstore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'standins'));
  const file = path.join(root, 'standins/bookstore.json');
  function write(title) {
    // Sorted ASCII keys make this digest independent of the Python invocation.
    const routes = [{ body: { title, url: 'https://books.example/books' }, method: 'GET', path: '/books' }];
    writeFileSync(file, JSON.stringify({ routes }));
    utimesSync(file, 1700000000, 1700000000);
    return createHash('sha256').update(JSON.stringify(routes)).digest('hex');
  }

  // Count real interpreter calls without modifying PATH or running a server.
  const spawn = childProcess.spawnSync;
  const probe = { calls: 0, failure: null };
  const wrapper = t.mock.method(childProcess, 'spawnSync', (command, ...args) => {
    if (command === 'python3') {
      probe.calls++;
      if (Array.isArray(probe.failure) && probe.failure.length) return probe.failure.shift();
      if (probe.failure && !Array.isArray(probe.failure)) return probe.failure;
    }
    return spawn(command, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    wrapper.mock.restore();
    syncBuiltinESMExports();
  });
  return { write, probe, read: (options) => localCatalog(root, options).services.bookstore };
}

test('unchanged catalog fingerprints survive hash-free reads and caller mutations', (t) => {
  const { write, probe, read } = bookstore(t);
  const hash = write('Dune');
  assert.ok(!Object.hasOwn(read({ hashes: false }), 'routes_sha256'));
  assert.equal(probe.calls, 0);
  const entry = read();
  assert.equal(entry.routes_sha256, hash);
  assert.equal(probe.calls, 1);
  const expected = structuredClone(entry);
  entry.routes_sha256 = 'edited';
  entry.routes.push('POST /orders');
  assert.deepEqual(read(), expected);
  assert.equal(probe.calls, 1);
  assert.ok(!Object.hasOwn(read({ hashes: false }), 'routes_sha256'));
  assert.deepEqual(read(), expected);
  assert.equal(probe.calls, 1);
});

test('same file, size, timestamp and route label still detect a changed response', (t) => {
  const { write, probe, read } = bookstore(t);
  const old = write('Emma');
  assert.equal(read().routes_sha256, old);
  const current = write('Jaws');
  assert.notEqual(current, old);
  assert.ok(!Object.hasOwn(read({ hashes: false }), 'routes_sha256'));
  assert.equal(probe.calls, 1);
  assert.equal(read().routes_sha256, current);
  assert.equal(probe.calls, 2);
  assert.equal(read().routes_sha256, current);
  assert.equal(probe.calls, 2);
});

test('failed fingerprint computation is retried before any result is reused', (t) => {
  const { write, probe, read } = bookstore(t);
  const hash = write('Persuasion');
  const failures = [{ status: 1, stdout: '' }, { status: 0, stdout: 'unreadable' }, { status: 0, stdout: '[]' }];
  for (const failure of failures) {
    probe.failure = failure;
    assert.throws(() => read(), /fingerprint/i);
  }
  assert.equal(probe.calls, failures.length);
  probe.failure = null;
  assert.equal(read().routes_sha256, hash);
  assert.equal(read().routes_sha256, hash);
  assert.equal(probe.calls, failures.length + 1);
});


test('only a local interpreter timeout retries once, and a second timeout leaves no cached result', (t) => {
  const { write, probe, read } = bookstore(t);
  const expected = write('Middlemarch');
  const timeout = { status: null, error: { code: 'ETIMEDOUT' } };
  probe.failure = timeout;
  assert.throws(() => read(), /Python timed out/);
  assert.equal(probe.calls, 2);
  probe.failure = [timeout];
  assert.equal(read().routes_sha256, expected);
  assert.equal(read().routes_sha256, expected);
  assert.equal(probe.calls, 4);
});
