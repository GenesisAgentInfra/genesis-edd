// Preload only in a synthetic CLI subprocess. Keep Python discovery and
// login checks real; never resolve a live catalog or submit a real job.
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { offlineSpawn } from './hosted-pool.js';

const spawn = offlineSpawn('package-proof-runner.py');
childProcess.spawnSync = (command, args, options) => {
  if (args.at(-1) === '--catalog') {
    const fixture = new URL('../fixtures/catalog-authority-v1.json', import.meta.url);
    return { status: 0, stdout: JSON.stringify(JSON.parse(readFileSync(fixture, 'utf8')).catalog) };
  }
  return spawn(command, args, options);
};
syncBuiltinESMExports();
