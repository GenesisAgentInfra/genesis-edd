#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep dependency failures actionable even for a checkout whose npm install was
// skipped or removed. Static imports would otherwise fail before the CLI can
// return its normal structured refusal.
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function missingDependencies() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return Object.keys(manifest.dependencies ?? {}).filter((name) => !existsSync(path.join(ROOT, 'node_modules', name, 'package.json')));
}

const missing = missingDependencies();
if (missing.length) {
  console.error(JSON.stringify({
    error: `Genesis EDD dependencies are not installed: ${missing.join(', ')}. Run npm ci in ${ROOT}, or reinstall/update the plugin so its launcher can install the pinned dependencies.`,
    code: 'DEPENDENCIES_MISSING',
    gaps: [{
      code: 'dependencies_missing', kind: 'technical', owner: 'user', layer: 'machine',
      message: 'Install the pinned Genesis EDD dependencies before running the CLI.', path: ROOT, missing,
    }],
  }));
  process.exitCode = 1;
} else {
  const [{ main }, { jsonText }] = await Promise.all([import('../src/cli.js'), import('../src/output.js')]);
  try {
    const result = await main(process.argv.slice(2));
    if (result !== undefined) console.log(jsonText(result, process.stdout));
  } catch (error) {
    console.error(jsonText({ error: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.gaps ? { gaps: error.gaps } : {}),
      ...(error.must_show ? { must_show: error.must_show } : {}),
    }, process.stderr));
    process.exitCode = 1;
  }
}
