import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from './project.js';
import { cloudBlocked } from './hosted-job.js';

// Only normalize shipped templates. Never repair a user's reviewed bytes at upload.
export const shellTemplate = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

const parser = fileURLToPath(new URL('./parse-shell.cjs', import.meta.url));
export function parsePortableShell(input) {
  return spawnSync(process.execPath, [parser], { input, timeout: 5000, windowsHide: true,
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, USERPROFILE: os.homedir() } : { HOME: os.homedir() } });
}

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
    const result = process.platform === 'win32' ? parsePortableShell(input) : spawnSync('/bin/sh', ['-n'], { input, env: {}, timeout: 5000 });
    if (result.error || (process.platform === 'win32' && ![0, 2].includes(result.status))) {
      reject('shell_preflight_unavailable', 'Cannot start the POSIX syntax checker. Check the plugin installation.');
    }
    if (input.includes(0) || result.status !== 0) reject('shell_syntax_invalid', 'Invalid sh script; check locally with sh -n.');
  }
}
