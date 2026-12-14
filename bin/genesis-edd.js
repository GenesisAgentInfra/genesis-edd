#!/usr/bin/env node
import { main } from '../src/cli.js';
import { jsonText } from '../src/output.js';

try {
  const result = await main(process.argv.slice(2));
  // Indented on a terminal, one line otherwise.
  if (result !== undefined) console.log(jsonText(result, process.stdout));
} catch (error) {
  // A refusal names its gaps, and what the user must be shown when it is
  // theirs to decide.
  console.error(jsonText({ error: error.message,
    ...(error.code ? { code: error.code } : {}),
    ...(error.gaps ? { gaps: error.gaps } : {}),
    ...(error.must_show ? { must_show: error.must_show } : {}),
  }, process.stderr));
  process.exitCode = 1;
}
