import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('hosted twins use the shipped provider rules and isolate their initial state', () => {
  const script = fileURLToPath(new URL('../services/twins/tests/test_catalog.py', import.meta.url));
  execFileSync('python3', [script], { stdio: 'pipe' });
});
