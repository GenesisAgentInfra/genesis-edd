// An explicit partition of a frozen Workflow. Numbers refer to the original
// EXPECTED bullets, never to a newly generated check ID. The last stage also
// carries the global constraints; those are mandatory in every package.
import { isDeepStrictEqual } from 'node:util';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = (message) => { throw new Error(`Workflow scenario set: ${message}`); };

export function scenarioView(handoff, row) {
  if (!row) return handoff;
  const { id, outcomes, trigger } = row;
  if (!handoff.workflow || typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
      typeof trigger !== 'string' || !trigger.trim() || !object(outcomes) || !Object.keys(outcomes).length) {
    fail('each scenario needs an id, trigger and outcomes by stage id.');
  }
  const stages = handoff.workflow.stages;
  for (const key of Object.keys(outcomes)) if (!stages.some((s) => s.id === key)) fail(`unknown stage ${key}.`);
  const selected = [];
  const requirements = [];
  const produced = new Set();
  for (const stage of stages) {
    const numbers = Object.hasOwn(outcomes, stage.id) ? outcomes[stage.id] : [];
    if (!Array.isArray(numbers) || numbers.some((n, i) => !Number.isInteger(n) || n < 1 || n > stage.expected.length ||
        (i > 0 && n <= numbers[i-1]))) fail(`${id}: use distinct, ascending 1-based outcomes of ${stage.id}.`);
    if (numbers.length) {
      for (const ref of stage.uses) {
        if (!produced.has(ref)) fail(`${id}: ${stage.id} uses ${ref}; include the earlier producing stage.`);
      }
      for (const ref of stage.produces) produced.add(ref);
    }
    const req = handoff.requirements.find((r) => r.id === stage.requirement);
    const original = req.scenarios[0];
    const indices = numbers.map((n) => n - 1);
    if (stage === stages.at(-1)) {
      for (let i = stage.expected.length; i < original.then.length; i++) indices.push(i);
    }
    if (!indices.length) continue;
    selected.push({ ...stage, expected: numbers.map((n) => stage.expected[n-1]),
      ...(stage.evidence ? { evidence: numbers.map((n) => stage.evidence[n-1]) } : {}) });
    requirements.push({ ...req, scenarios: [{ ...original, then: indices.map((i) => original.then[i]),
      ...(original.evidence ? { evidence: indices.map((i) => original.evidence[i]) } : {}) }] });
  }
  if (!selected.some((stage) => stage.expected.length)) fail(`${id}: select at least one outcome.`);
  return { ...handoff, requirements, workflow: { ...handoff.workflow, stages: selected } };
}

// A different label or expected result alone cannot cause a different run.
export function checkScenarioInputs(cases) {
  const seen = [];
  for (const input of cases) {
    if (typeof input?.instruction !== 'string' || typeof input.world !== 'string') fail('missing caller input or world.');
    const identity = [input.instruction.trim(), input.world.trim(), input.external_events ?? []];
    if (seen.some((previous) => isDeepStrictEqual(identity, previous))) {
      fail('Independent scenarios need distinct caller inputs, worlds or external events.');
    }
    seen.push(identity);
  }
}

// No package gets to decide on its own what the change can leave untested.
// Rebuild every view on each read and compare the full set before using any.
export function scenarioViews(handoff, rows) {
  if (!Array.isArray(rows) || rows.length < 2) fail('provide at least two independent scenarios.');
  const views = new Map();
  for (const row of rows) {
    if (!object(row) || views.has(row.id)) fail('duplicate or invalid scenario id.');
    views.set(row.id, scenarioView(handoff, row));
  }
  const missing = handoff.workflow.stages.flatMap((stage) => stage.expected.flatMap((_, i) =>
    rows.some(({ outcomes }) => Object.hasOwn(outcomes, stage.id) && outcomes[stage.id].includes(i+1)) ? [] : [`${stage.id}:${i+1}`]));
  if (missing.length) fail(`uncovered outcomes: ${missing.join(', ')}.`);
  return views;
}

export function packageViews(handoff, items) {
  const first = items.find((item) => item.checks?.scenario_set !== undefined);
  if (!first) return new Map();
  const rows = first.checks.scenario_set;
  const views = scenarioViews(handoff, rows);
  if (items.length !== rows.length) fail('missing or extra packages.');
  const result = new Map();
  for (const item of items) {
    const row = rows.find((r) => `journey-${r.id}` === item.id);
    if (!row || !isDeepStrictEqual(rows, item.checks?.scenario_set)) fail(`${item.id}: inconsistent package set.`);
    result.set(item.id, views.get(row.id));
  }
  checkScenarioInputs(items.map((item) => item.checks.journey_case));
  return result;
}
