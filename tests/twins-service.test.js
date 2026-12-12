import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('hosted twins use the shipped provider rules and isolate their initial state', () => {
  const script = fileURLToPath(new URL('../services/twins/tests/test_catalog.py', import.meta.url));
  execFileSync('python3', [script], { stdio: 'pipe' });
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { standinServer } from '../src/standin.js';

test('the standalone Docker kit shares Calendar, Discord, offline Stripe and Slack MCP behavior', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'edd-protocols-'));
  try {
    const script = fileURLToPath(new URL('../services/twins/tests/standalone_contract.py', import.meta.url));
    const kit = path.join(dir, 'standin.py');
    writeFileSync(kit, standinServer());
    execFileSync('python3', ['-B', script, kit], { stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
