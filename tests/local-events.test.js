import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT } from '../src/project.js';
import { standinServer } from '../src/standin.js';

for (const source of ['probe', 'sealed kit']) {
  test('external provider events in the local ' + source, (t) => {
    const assets = path.join(ROOT, 'skills/write-eval/assets');
    let directory = assets;
    if (source === 'sealed kit') {
      directory = mkdtempSync(path.join(os.tmpdir(), 'edd-events-'));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      writeFileSync(path.join(directory, 'standin.py'), standinServer());
    }
    execFileSync('python3', ['-I', '-B', path.join(ROOT, 'tests/local_events_test.py'), directory, assets], { stdio: 'pipe' });
  });
}
