// Only mandatory conjuncts can depend on the other trials in a Harbor job.
// Each trial still runs its own count, order and response assertions.
export function requiredRules(rule) {
  return rule?.type === 'all' && Array.isArray(rule.rules) ? rule.rules.flatMap(requiredRules) : [rule];
}

export function acrossAttempts(check) {
  return requiredRules(check?.rule).filter((rule) => rule?.type === 'stable' && rule.across === 'attempts').length;
}

// The caller supplies one row per distinct trial from a single execution.
// A verifier exports fingerprints only if every local obligation passed.
export function compareAttempts(check, trials) {
  const size = acrossAttempts(check);
  const unknown = (evidence) => ({ result: 'unknown', evidence });
  if (!size || trials.length < 2) return unknown('Stability needs at least two isolated attempts.');
  const hash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const samples = trials.map((trial) => trial?.real === 'unknown' && trial.stability);
  if (!samples.every((rows) => Array.isArray(rows) && rows.length === size
      && rows.every((row) => hash(row?.snapshot) && hash(row?.value)))) {
    return unknown('Incomplete observations across attempts.');
  }
  let comparable = true;
  for (let i = 0; i < size; i++) {
    const seen = new Map();
    for (const rows of samples) {
      const { snapshot, value } = rows[i];
      if (seen.has(snapshot) && seen.get(snapshot) !== value) {
        return { result: 'fail', evidence: 'Comparison field changed for the same snapshot across attempts.' };
      }
      seen.set(snapshot, value);
    }
    if (seen.size !== 1) comparable = false;
  }
  return comparable ? { result: 'pass', evidence: `Local checks passed and the comparison field matched for the same snapshot across ${trials.length} attempts.` }
    : unknown('The attempts concern different snapshots.');
}
