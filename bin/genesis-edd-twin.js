#!/usr/bin/env node
import { twinOnlyMain } from '../src/twin-only-cli.js';
import { jsonText } from '../src/output.js';

try {
  const result = await twinOnlyMain(process.argv.slice(2));
  if (result !== undefined) console.log(jsonText(result, process.stdout));
  if (result?.status === 'blocked') process.exitCode = 1;
} catch (error) {
  console.error(jsonText({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.gaps ? { gaps: error.gaps } : {}) }, process.stderr));
  process.exitCode = 1;
}
