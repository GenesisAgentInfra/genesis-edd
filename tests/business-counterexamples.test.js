import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('business counterexamples check delivery scope, exact content, approval order, replay and diagnostic roles', () => {
  const script = fileURLToPath(new URL('./test_business_counterexamples.py', import.meta.url));
  execFileSync('python3', ['-I', '-B', script], { stdio: 'pipe' });
});
