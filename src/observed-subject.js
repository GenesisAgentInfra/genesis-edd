// Inspect one trial of independently projected receipts. This checks consistency,
// not authenticity or completeness. A caller must supply the whole scoped action
// stream (including unexpected attempts), with a common clock and unique IDs.
// A snapshot constrains joins. It can never stand in for a receipt.
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (v, names) => object(v) && Object.keys(v).every((k) => names.includes(k));
// Both runtimes reject the union of Python and JS whitespace. Never trim IDs before joining.
const text = (v) => typeof v === 'string' && /[^\s\u001c-\u001f\u0085]/u.test(v);
const field = (v) => text(v) && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(v)
  && !['__proto__', 'constructor', 'prototype'].includes(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const identifier = (v) => text(v) || Number.isSafeInteger(v);
const missing = (v) => !identifier(v) && typeof v !== 'boolean';
const projection = (v, allowed) => object(v) && Object.entries(v).every(([k, x]) =>
  field(k) && (!allowed || allowed.includes(k))
  && (x === null || typeof x === 'string' || typeof x === 'boolean' || Number.isSafeInteger(x)));
const channels = ['browser', 'service', 'interaction'];
const selector = ['channel', 'source', 'action', 'actor', 'record', 'fields'];
const route = (v) => JSON.stringify([v.source, v.action]);

export function validateObservedSubject(input) {
  if (!only(input, ['key', 'initial', 'stages', 'receipts', 'discover']) || !field(input.key)) return 'Expected a subject key and initial, stages and receipts lists.';
  const { key, initial, stages, receipts } = input;
  if (!Array.isArray(initial) || !initial.every((row) => projection(row))) return 'initial needs flat projected rows.';
  if (!Array.isArray(stages) || stages.length < 2) return 'Expected at least two ordered stages.';
  if ((input.discover !== undefined && typeof input.discover !== 'boolean')
      || (input.discover && stages[0]?.channel !== 'browser')) return 'discover must be boolean and requires a first browser stage when enabled.';
  const names = new Set(), routes = new Map(), bound = new Set([key]);
  let single = false, record = 0;
  for (const [i, stage] of stages.entries()) {
    const at = 'stages[' + i + ']';
    if (!only(stage, [...selector, 'name', 'key', 'existing', 'many']) || !field(stage.name) || names.has(stage.name)
        || !channels.includes(stage.channel) || !text(stage.source) || !text(stage.action) || routes.has(route(stage))
        || !text(stage.actor) || !positive(stage.record) || stage.record < record) {
      return at + ' needs a unique name and source/action, channel, actor and ordered positive record.';
    }
    if ((stage.many !== undefined && typeof stage.many !== 'boolean') || (stage.many && single)) {
      return at + ' allows many=true only before a single selection.';
    }
    const join = stage.key ?? key;
    if (!Array.isArray(stage.fields) || !stage.fields.every(field) || new Set(stage.fields).size !== stage.fields.length
        || !stage.fields.includes(join) || (stage.key !== undefined && !field(stage.key))
        || (!bound.has(join) && !(i && join === stage.existing))
        || (stage.existing !== undefined && !stage.fields.includes(stage.existing))) {
      return at + ' must project distinct named fields including a previously bound key and any existing record ID.';
    }
    names.add(stage.name);
    routes.set(route(stage), stage);
    single ||= !stage.many;
    record = stage.record;
    stage.fields.forEach((k) => bound.add(k));
  }
  if (!single) return 'The last stage must select a single result.';
  if (!Array.isArray(receipts)) return 'receipts must be a list.';
  for (const [i, row] of receipts.entries()) {
    if (!only(row, [...selector, 'event_id', 'sequence', 'success'])
        || (row.channel != null && !channels.includes(row.channel))
        || ['source', 'action', 'actor', 'event_id'].some((k) => row[k] != null && !text(row[k]))
        || ['record', 'sequence'].some((k) => row[k] != null && !positive(row[k]))
        || (row.success != null && typeof row.success !== 'boolean')
        || (row.fields != null && !projection(row.fields, routes.get(route(row))?.fields))) {
      return 'receipts[' + i + '] needs a browser, service or interaction receipt with declared flat fields and boolean or null success.';
    }
  }
  return null;
}

// A many-stage extends each observed branch separately. A single stage must
// identify exactly one prior branch *before* any later action is considered.
// Reusing a canonical field requires exact, type-sensitive equality.
export function inspectObservedSubject(input) {
  const problem = validateObservedSubject(input);
  if (problem) throw new TypeError(problem);
  const { key, initial, stages, receipts, discover } = input;
  const unknown = (stage, reason) => ({ status: 'unknown', stage, reason, events: [] });
  const failed = (stage, reason, row) => ({ status: 'failed', stage, reason, events: [row.event_id] });
  const groups = new Map(stages.map((stage) => [route(stage), { stage, rows: [] }]));
  const ids = new Set(), times = new Set();
  for (const row of receipts) {
    const group = groups.get(route(row));
    if (!group) return unknown(null, 'unidentified_action');
    const { name } = group.stage;
    if (!row.event_id || !row.sequence) return unknown(name, 'missing_event_reference');
    if (ids.has(row.event_id) || times.has(row.sequence)) return unknown(null, 'ambiguous_event_reference');
    ids.add(row.event_id);
    times.add(row.sequence);
    group.rows.push(row);
  }

  if ((!initial.length && !discover) || initial.some((row) => !identifier(row[key]))) return unknown(null, 'missing_initial_key');
  if (new Set(initial.map((row) => row[key])).size !== initial.length) return unknown(null, 'ambiguous_initial_key');
  // Check the full snapshot before selection can hide an ambiguous destination.
  const checked = new Set();
  for (const { name, existing } of stages) {
    if (!existing || checked.has(existing)) continue;
    checked.add(existing);
    const seen = new Set();
    for (const row of initial) {
      if (!Object.hasOwn(row, existing)) continue;
      const id = row[existing];
      if (!identifier(id)) return unknown(name, 'missing_existing_record');
      if (seen.has(id)) return unknown(name, 'ambiguous_existing_record');
      seen.add(id);
    }
  }
  const columns = new Set(initial.flatMap(Object.keys));
  let branches = initial.map((seed) => ({ seed, values: seed, events: [], sequence: 0 }));
  let latest = 0, record = 0, boundary = 0;
  for (const { stage, rows } of groups.values()) {
    const { name, fields, existing } = stage;
    if (!rows.length) return unknown(name, 'missing_receipt');
    // Independent branches may interleave within an invocation. A new
    // invocation or a single selection follows the whole preceding batch.
    if (record !== stage.record || !stage.many) boundary = latest;
    record = stage.record;
    const join = stage.key ?? key;
    const byKey = Map.groupBy(branches, ({ values }) => values[join]);
    const discovered = discover && stage === stages[0] ? new Set() : null;
    const next = [];
    for (const row of rows.toSorted((a, b) => a.sequence - b.sequence)) {
      if (row.success === false) return failed(name, 'unsuccessful_action', row);
      if (row.success == null) return unknown(name, 'unknown_success');
      for (const k of ['channel', 'actor', 'record']) {
        if (row[k] == null) return unknown(name, 'missing_' + k);
        if (row[k] !== stage[k]) return failed(name, 'wrong_' + k, row);
      }
      const data = row.fields;
      if (!identifier(data?.[join]) || fields.some((k) => missing(data[k]))) {
        return unknown(name, 'missing_projection');
      }
      const options = byKey.get(data[join]) ?? [];
      if (discovered) {
        if (discovered.has(data[key])) return unknown(name, 'ambiguous_discovery');
        discovered.add(data[key]);
        // Only a successful first browser observation may introduce a new
        // subject. Its fields can never supply a pre-run record.
        if (!options.length) options.push({ seed: null, values: {}, events: [], sequence: 0 });
      }
      if (existing) {
        const possible = join === existing && (!discover || !options.length) ? branches : options;
        if (possible.some(({ seed }) => !identifier(seed?.[existing]))) return unknown(name, 'missing_existing_record');
      }
      if (options.some(({ seed }) => seed && fields.some((k) => columns.has(k) && missing(seed[k])))) return unknown(name, 'missing_initial_value');
      const candidates = options.filter(({ values }) => fields.every((k) => !Object.hasOwn(values, k) || values[k] === data[k]));
      if (!candidates.length) return failed(name, 'field_mismatch', row);
      if (candidates.length !== 1) return unknown(name, 'ambiguous_predecessor');
      const [prior] = candidates;
      if (row.sequence <= Math.max(boundary, prior.sequence)) return failed(name, 'out_of_order', row);
      if (!stage.many && next.length) return failed(name, 'extra_action', row);
      latest = Math.max(latest, row.sequence);
      next.push({ seed: prior.seed, values: { ...prior.values, ...data },
        events: [...prior.events, row.event_id], sequence: row.sequence });
    }
    branches = next;
  }
  return { status: 'matched', stage: stages.at(-1).name, reason: null, events: branches[0].events };
}
