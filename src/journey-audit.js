// A diagnostic for authoring. Never run arbitrary verifier code from the
// project, confer a workflow confirmation or infer a real service connection.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { designJourney } from './eval.js';
import { digest, ROOT } from './project.js';

function readControls(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Expected a controls JSON file up to 8 MiB.');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some((key) => !['design_digest', 'positive', 'negatives', 'trial'].includes(key)) ||
      !Array.isArray(data.positive) || !Array.isArray(data.negatives) ||
      ('trial' in data && !Array.isArray(data.trial))) throw new Error('Expected positive, negatives and optional trial lists.');
  return data;
}

// Keep the small actionable part before the complete control matrix. Join by
// frozen outcome, never by the order of a provider's grades. Do not echo raw
// reasons, which may include private trial data.
function followUp(plan, analysis, trial) {
  const uncovered = new Set(analysis.uncovered);
  const unknownOnly = new Set(analysis.unknown_only);
  const names = new Set(analysis.missed);
  const missed = new Map();
  for (const { target, name } of analysis.controls) {
    if (!names.has(name)) continue;
    if (!missed.has(target)) missed.set(target, []);
    missed.get(target).push(name);
  }
  const observed = new Map(trial?.map(({ scenario, line, status }) => [`${scenario}:${line}`, status]));
  const controls = [];
  const open = trial ? [] : null;
  for (const { scenario, line, source } of plan) {
    const key = `${scenario}:${line}`;
    const target = { scenario, line, source };
    if (uncovered.has(key) || unknownOnly.has(key) || missed.has(key)) {
      controls.push({ ...target, uncovered: uncovered.has(key), unknown_only: unknownOnly.has(key),
        missed: missed.get(key) ?? [] });
    }
    if (open && observed.get(key) !== 'pass') open.push({ ...target, status: observed.get(key) });
  }
  return { controls, trial: open };
}

export function auditJourney(repo, name, { caseFile, draft = false, controls } = {}) {
  if (!caseFile) throw new Error('eval audit requires --case-file FILE.');
  // Rebuild the outline, source and evidence plan from the current export.
  // Never adopt a cached report, connectivity flag, or verdict from the caller.
  const design = designJourney(repo, name, { caseFile, draft });
  const { spec, journey_case, input_bindings, checks, evidence_plan, success_path, out_of_scope } = design;
  const pinned = { name, spec, draft, journey_case, input_bindings, checks, evidence_plan, success_path, out_of_scope };
  const hash = digest(JSON.stringify(pinned, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v));
  const summary = { advisory: true, verdict: null, design_digest: hash, spec, draft,
    records: design.records, scenarios: success_path.length, lines: evidence_plan.length,
    environment: design.status, environment_gaps: design.environment.gaps.length };
  const missing = evidence_plan.filter((r) => !['manual_review', 'rule_and_proof'].includes(r.outstanding))
    .map(({ scenario, line, outstanding }) => ({ scenario, line, outstanding }));
  if (missing.length) return { ...summary, status: 'evidence_pending', missing };
  if (!controls) return { ...summary, status: 'controls_required',
    targets: evidence_plan.map(({ scenario, line, source, outstanding }) =>
      ({ scenario, line, source, manual: outstanding === 'manual_review' })) };
  const { design_digest, ...runs } = readControls(path.resolve(repo, controls));
  if (design_digest !== hash) throw new Error('Controls belong to a different design. Regenerate them against the current plan.');
  const result = spawnSync('python3', ['-I', '-B', path.join(ROOT, 'services/runner/journey_audit.py')], {
    input: JSON.stringify({ design, ...runs }), encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw new Error('Could not run the isolated audit helper. Check python3 and input size.');
  if (result.status !== 0) throw new Error('Invalid control results. Check each scenario, line, source, status and reason.');
  const analysis = JSON.parse(result.stdout);
  // A verifier that can notice absent evidence may still accept a wrong value.
  // A second, easier mutation must not hide a known miss on the same outcome.
  const complete = analysis.counts.automated > 0 && !analysis.uncovered.length
    && !analysis.unknown_only.length && !analysis.missed.length;
  return { ...summary, status: complete ? 'controls_covered' : 'controls_pending',
    follow_up: followUp(evidence_plan, analysis, runs.trial), analysis };
}
