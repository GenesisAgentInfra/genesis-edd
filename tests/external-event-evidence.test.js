import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('external event evidence binds the right observation before every protected write', () => {
  const script = fileURLToPath(new URL('./test_external_event_evidence.py', import.meta.url));
  execFileSync('python3', ['-I', '-B', script], { stdio: 'pipe' });
});
