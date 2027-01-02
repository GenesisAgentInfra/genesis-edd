import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reportedModelUse } from '../src/eval.js';
import { readCase, usageOfRuns } from '../src/run.js';

const counters = { prompt_tokens: 13, completion_tokens: 4, total_tokens: 17 };

// Exercise the production Harbor result reader with per-trial files. No
// application, provider, process runner or real access is needed.
function measured(t, rows, { enabled = true, proof, checkpoint, attempts = rows.length } = {}) {
  const target = mkdtempSync(path.join(os.tmpdir(), 'edd-usage-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const logs = path.join(target, 'logs');
  for (const [i, row] of rows.entries()) {
    const trial = path.join(logs, 'harbor', 'case-' + i);
    const verifier = path.join(trial, 'verifier');
    mkdirSync(verifier, { recursive: true });
    writeFileSync(path.join(trial, 'result.json'), JSON.stringify(row.result ?? {}));
    writeFileSync(path.join(verifier, 'check-results.json'), JSON.stringify({ results: [{ id: 'c1', result: 'pass' }] }));
    const file = path.join(verifier, 'behavior.json');
    const data = row.raw ?? JSON.stringify({ observed: { text: 'PRIVATE', usage: row.usage, ...row.observed } });
    if (row.link) {
      const other = path.join(target, 'other.json');
      writeFileSync(other, data);
      symlinkSync(other, file);
    } else writeFileSync(file, data);
  }
  const result = readCase({ target, logs, attempts, proof, checkpoint }, { id: 'sample' },
    [{ id: 'c1', role: 'gating' }], { status: 0 }, { modelUsage: enabled });
  assert.doesNotMatch(readFileSync(path.join(target, 'attempts.json'), 'utf8'), /PRIVATE/);
  return result;
}

test('a run counts both supported response shapes once, and reports no charge or model call estimate', t => {
  const actual = measured(t, [
    { usage: { ...counters, cost_usd: 99, model_calls: 42, prompt_tokens_details: { cached_tokens: 8 } } },
    { usage: { input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 2 } } },
  ]);
  assert.equal(actual.execution.status, 'completed');
  assert.deepEqual(actual.attempts[0].usage, { token_source: 'verifier.observed.usage', n_input_tokens: 13, n_output_tokens: 4, n_cache_tokens: 8 });
  assert.deepEqual(actual.usage, { minutes: null, attempts: 2, reported: 2, verifier_token_attempts: 2,
    n_input_tokens: 23, n_output_tokens: 5, n_cache_tokens: 10, cost_usd: null });
  assert.equal(reportedModelUse(actual.attempts[0]), false);
  assert.deepEqual(actual.summary.gating, { pass: 1, fail: 0, unknown: 0 });
});

test('adapter counters and charges take precedence, including actual zero cost and stepped trials', t => {
  const actual = measured(t, [
    { usage: counters, result: { agent_result: { n_input_tokens: 1, n_output_tokens: 2, cost_usd: 0 },
      step_results: [{ agent_result: { n_input_tokens: 10, n_output_tokens: 20, cost_usd: 15 } }] } },
    { usage: counters, result: { step_results: [{ agent_result: { n_input_tokens: 8, cost_usd: 0.75 } },
      { agent_result: { n_input_tokens: 6, cost_usd: 0.25 } }] } },
    { usage: { ...counters, cost_usd: 9 }, result: { agent_result: { cost_usd: 0.5, n_input_tokens: null } } },
  ]);
  assert.deepEqual(actual.attempts[0].usage, { n_input_tokens: 1, n_output_tokens: 2, cost_usd: 0 });
  assert.deepEqual(actual.attempts[1].usage, { n_input_tokens: 14, cost_usd: 1 });
  assert.equal(actual.attempts[2].usage.cost_usd, 0.5);
  assert.equal(reportedModelUse(actual.attempts[2]), true);
  assert.equal(actual.usage.cost_usd, 1.5);
  assert.equal(actual.usage.n_input_tokens, 28);
  assert.equal(actual.usage.n_output_tokens, 6);
  assert.deepEqual(actual.usage.partial_fields, ['n_output_tokens']);
});

test('malformed, incomplete or ambiguous counters never create utilization records', t => {
  const cases = [null, { prompt_tokens: 1 }, { input_tokens: 7, output_tokens: null },
    ...[true, -1, '13', 1.5, Number.MAX_SAFE_INTEGER].map(prompt_tokens => ({ prompt_tokens, completion_tokens: 2 })),
    { ...counters, total_tokens: 16 }, { ...counters, input_tokens: 9, output_tokens: 1 },
    { ...counters, prompt_tokens_details: { cached_tokens: 14 } }, { cost_usd: 0, total_tokens: 1 },
    { ...counters, prompt_tokens_details: false }, { ...counters, n_input_tokens: 100 },
  ].map(usage => ({ usage }));
  const result = measured(t, [...cases, { raw: '{' }, { raw: JSON.stringify({ usage: counters }) },
    { raw: ' '.repeat(512 * 1024) + JSON.stringify({ observed: { usage: counters } }) },
    { usage: counters, observed: { error: 'invalid' } },
    { usage: counters, result: { agent_result: { n_input_tokens: false } } },
    { usage: counters, result: { step_results: [{ agent_result: {} }] } },
    { usage: counters, result: { exception_info: { exception_type: 'Cancelled', exception_message: 'cancelled' } } },
    { result: { agent_result: { n_input_tokens: true, n_output_tokens: '4', cost_usd: -1 } } },
  ]);
  assert.equal(result.usage.reported, 0);
  assert.equal(result.usage.n_input_tokens, null);
  assert.equal(result.usage.cost_usd, null);
});

test('proofs, no-model attempts and symlinked logs cannot supply application usage', t => {
  assert.equal(measured(t, [{ usage: counters }], { enabled: false }).usage.reported, 0);
  assert.equal(measured(t, [{ usage: counters }], { proof: { kind: 'package_fixture' } }).usage.reported, 0);
  if (process.platform !== 'win32') assert.equal(measured(t, [{ usage: counters, link: true }]).usage.reported, 0);
});

test('incomplete runs label subtotals, and resumed slots already accounted for do not contribute twice', t => {
  const prior = measured(t, [{ usage: counters, result: { agent_result: { cost_usd: 0 } } }], { attempts: 2 });
  assert.equal(prior.usage.cost_usd, 0);
  assert.deepEqual(prior.usage.partial_fields, ['cost_usd', 'n_input_tokens', 'n_output_tokens']);
  const current = measured(t, [{ usage: counters }, { usage: counters }], { checkpoint: { slots: [{ accounted: true }, {}] } });
  assert.equal(current.usage.attempts, 1);
  const total = usageOfRuns('', [prior, current]);
  assert.equal(total.verifier_token_attempts, 2);
  assert.equal(total.n_input_tokens, 26);
  assert.equal(total.n_output_tokens, 8);
  assert.deepEqual(total.partial_fields, ['cost_usd', 'n_input_tokens', 'n_output_tokens']);
});
