import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from './project.js';
import { cloudBlocked } from './hosted-job.js';

// Only normalize shipped templates. Never repair a user's reviewed bytes at upload.
export const shellTemplate = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

export function preflightShell(task) {
  // The verifier and FixtureAgent invoke these files with sh, even if a fixture
  // has a different shebang. Do not parse application sources or test data.
  for (const file of listFiles(task)) {
    const relative = path.relative(task, file).split(path.sep).join('/');
    if (!/^(?:steps\/[^/]+\/)?tests\/(?:(?:test|genesis)|fixtures\/[^/]+(?:\/[^/]+)?)\.sh$/.test(relative)) continue;
    const input = readFileSync(file);
    const reject = (code, reason) => {
      const error = cloudBlocked(code);
      error.message = error.gaps[0].message = `${relative}: ${reason} No upload started for this task.`;
      error.gaps[0].file = relative;
      throw error;
    };
    if (input.includes('\r\n')) reject('shell_crlf', 'Expected LF line endings. Run eval sync for shared helpers.');
    const result = spawnSync('/bin/sh', ['-n'], { input, env: {}, timeout: 5000 });
    if (result.error) reject('shell_preflight_unavailable', 'Cannot check syntax with /bin/sh -n. Use Linux or WSL.');
    if (input.includes(0) || result.status !== 0) reject('shell_syntax_invalid', 'Invalid sh script; check locally with sh -n.');
  }
}
