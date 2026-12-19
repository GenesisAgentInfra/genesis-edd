import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const host = fileURLToPath(new URL('.', import.meta.url));
const probe = 'import sys; sys.exit(1) if sys.version_info < (3,10) else print(sys.executable)';
let executable;

// Only probe interpreters, never retry the actual command: it may submit a job.
// Avoid Windows' implicit search in the project cwd and never invoke cmd.exe.
export function findWindowsPython(search, run = spawnSync, exists = existsSync) {
  const dirs = search.split(';').map((dir) => dir.replace(/^"(.*)"$/, '$1'))
    .filter((dir) => /^[a-z]:[\\/]/i.test(dir));
  for (const name of ['python.exe', 'python3.exe', 'py.exe']) {
    for (const dir of dirs) {
      const entry = path.win32.join(dir, name);
      if (!exists(entry)) continue;
      const args = [...(name === 'py.exe' ? ['-3'] : []), '-I', '-S', '-X', 'utf8', '-c', probe];
      const result = run(entry, args, { cwd: host, encoding: 'utf8', windowsHide: true, timeout: 4000,
        env: pythonEnvironment() });
      const actual = result.stdout?.trim();
      if (result.status === 0 && /^[a-z]:[\\/][^\r\n\0]+\.exe$/i.test(actual) && exists(actual)) return actual;
    }
  }
  throw Object.assign(new Error('Install Python 3.10+ on PATH (python, python3 or py -3).'), { code: 'python_missing' });
}

// For isolated probes and receipt inspection. No provider or runner credentials.
export function pythonEnvironment() {
  const env = { PATH: process.env.PATH };
  if (windows) for (const key of ['SystemRoot', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function pythonCommand() {
  if (!windows) return ['python3'];
  executable ??= findWindowsPython(process.env.PATH ?? '');
  return [executable, '-X', 'utf8'];
}

export function spawnPython(args, options) {
  const [command, ...flags] = pythonCommand();
  return spawnSync(command, [...flags, ...args], { windowsHide: true, ...options });
}
