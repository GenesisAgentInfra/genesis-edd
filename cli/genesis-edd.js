#!/usr/bin/env node
import installation from '../src/installation.cjs';

// Keep dependency failures actionable even for a checkout whose npm install was
// skipped or removed. Static imports would otherwise fail before the CLI can
// return its normal structured refusal.
const missing = installation.missing();
if (missing.length) {
  const remedy = installation.external ? 'Start the installed plugin through its skill launcher to install pinned dependencies.' : `Run npm ci in ${installation.directory}.`;
  console.error(JSON.stringify({
    error: `Genesis EDD dependencies are not installed: ${missing.join(', ')}. ${remedy}`,
    code: 'DEPENDENCIES_MISSING',
    gaps: [{
      code: 'dependencies_missing', kind: 'technical', owner: 'user', layer: 'machine',
      message: 'Install the pinned Genesis EDD dependencies before running the CLI.', path: installation.directory, missing,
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
