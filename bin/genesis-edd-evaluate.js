#!/usr/bin/env node
import { evaluateOnlyMain } from '../src/evaluate-only.js';

try {
  const result = await evaluateOnlyMain(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result?.status === 'blocked') process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${JSON.stringify({ error: error.message, code: error.code ?? 'evaluate_only_failed', gaps: error.gaps ?? [] })}\n`);
  process.exitCode = 1;
}
