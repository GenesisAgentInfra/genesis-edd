import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { ROOT } from '../../src/project.js';

// Cross-platform alternative to a POSIX PATH shim. Only replace the HTTP
// adapter in the synthetic trial; keep pool, interpreters, files and receipts.
export function offlineSpawn(adapter) {
  const original = childProcess.spawnSync;
  const client = path.join(ROOT, 'src/hosted_client.py');
  const pool = path.join(ROOT, 'src/pool.mjs');
  const replacement = path.join(ROOT, 'tests/helpers', adapter);
  return (program, args, options) => {
    assert.notEqual(program, 'docker');
    assert.notEqual(program, 'harbor');
    if (args.includes(client) && args.includes('--reconcile-attempt') && adapter === 'package-proof-runner.py') {
      const cmd = [...args];
      cmd.splice(cmd.indexOf(client), 0, replacement);
      return original(program, cmd, options);
    }
    if (args.includes(client) && args.includes('--cloud-quota')) {
      return { status: 0, stdout: JSON.stringify({ limited: false }) };
    }
    if (program === process.execPath && args[0] === pool) {
      const input = JSON.parse(options.input);
      for (const { command } of input.children) {
        const position = command.indexOf(client);
        assert.ok(position > 0, 'trial must use the Cloud client');
        command.splice(position, 0, '-B', replacement);
      }
      return original(program, args, { ...options, input: JSON.stringify(input) });
    }
    return original(program, args, options);
  };
}

export function offlinePool(t, adapter) {
  const mock = t.mock.method(childProcess, 'spawnSync', offlineSpawn(adapter));
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}
