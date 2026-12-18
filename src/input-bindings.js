// A CLI projection is executable only after strict package validation. A declaration describes where to look, never a value or
// permission to act. Keep these restrictions in sync with observed_inputs.py.
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (v, fields) => object(v) && Object.keys(v).every((k) => fields.includes(k));
const slot = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*\}\}/g;
const unsafeText = /^\s*([./~\\]|[A-Za-z][A-Za-z0-9+.-]*:\S)|:\/\/|\/\{\{|\}\}\//;
const control = /^(url|uri|path|endpoint|origin|host|href|route|command|cmd|argv|script|shell|password|passwd|credential|credentials|secret|token|apikey|authorization|cookie|headers?|privatekey|accesskey|auth|args|exec|env|session|approved|consent|approve|authorized|actor|action|service|channel|source|driver)$/;
const suffix = /(apikey|privatekey|accesskey|actionid|password|secret|token|credential|authorization|cookie|command|endpoint|url|path)$/;

function dataField(name) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) ||
      ['__proto__', 'constructor', 'prototype'].includes(name)) return false;
  const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/);
  return !parts.some((part) => control.test(part)) && !suffix.test(parts.join(''));
}

function dataPath(path) {
  const event = path.indexOf('$event');
  if (event !== -1 && !(path[event + 1] === 'contains' &&
      (path.length === event + 2 || (path.length === event + 3 && Number.isSafeInteger(path[event + 2]))))) return false;
  return path.length > 0 && path.every((p) => p === '$event' || dataField(p) || (Number.isSafeInteger(p) && p >= 0));
}

function declaredSource(journey, from, target) {
  if (!only(from, ['record', 'channel', 'source', 'action']) || !Number.isSafeInteger(from.record) ||
      from.record < 1 || from.record >= target || typeof from.action !== 'string' || !from.action ||
      typeof from.source !== 'string' || !from.source) return false;
  const { channel, source, action } = from;
  return journey.stages.some((stage) => {
    if (stage.record !== from.record) return false;
    if (channel === 'interaction') return journey.services?.includes(source) && stage.event?.service === source && stage.event.name === action;
    return stage.needs.some((need) => {
      if (need.service !== source) return false;
      if (channel === 'browser') return journey.desktop === true && need.interface === 'browser' && need.route === action;
      return channel === 'service' && need.interface !== 'browser' && !Object.hasOwn(need, 'origin') &&
        journey.services?.includes(source) && (need.route === action || need.operation === action);
    });
  });
}

const targetKey = (record, path, field) => JSON.stringify([record, path, field]);

// The strict capability check blocks all but fully declared CLI slots. We need
// distinct typed JSON paths within a record, including repeated uses of the
// same projection. Keys, free text and unsupported paths stay unbindable.
function targets({ instruction, stages }, records) {
  const rows = new Map();
  function scan(value, record, path) {
    if (typeof value === 'string') {
      if (!value.includes('{{')) return;
      const valid = path && dataPath(path) && !unsafeText.test(value) && !/\{\{\{|\}\}\}/.test(value) &&
        !/\{\{|\}\}/.test(value.replace(slot, '')) &&
        (!path.includes('$event') || stages.some((stage) => stage.record === record && stage.event));
      for (const [match, field] of value.matchAll(slot)) {
        const supported = valid && dataField(field);
        const row = { slot: field, record, ...(supported ? { path } : {}),
          status: !supported ? 'unsupported' : record === 1 ? 'initial_required' : 'unbound' };
        rows.set(targetKey(record, row.path, field), { row, whole: value === match });
      }
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => scan(item, record, path && [...path, index]));
    } else if (object(value)) {
      for (const [key, item] of Object.entries(value)) {
        scan(key, record, null);
        scan(item, record, path && [...path, key]);
      }
    }
  }
  const inputs = records === 1 ? [instruction] : instruction.split('\n').filter((v) => v.trim());
  inputs.forEach((text, index) => {
    let value = text;
    try { value = JSON.parse(text); } catch { /* literal */ }
    scan(value, index + 1, object(value) ? [] : null);
  });
  return rows;
}

export function inputBindingPlan(journey, entries = [], records, gaps = []) {
  if (!Array.isArray(entries)) throw new Error('--case-file: input_bindings must be a list.');
  const rows = targets(journey, records);
  const types = new Map();
  const observed = new Set();
  const browser = journey.desktop && journey.stages.find((stage) =>
    stage.needs.some((need) => need.interface === 'browser' && need.route?.startsWith('GET ')));
  let existing;
  for (const [i, entry] of entries.entries()) {
    const at = '--case-file: input_bindings[' + i + ']';
    if (!only(entry, ['record', 'path', 'field', 'type', 'from']) ||
        !Number.isSafeInteger(entry.record) || entry.record < 2 || entry.record > records ||
        !Array.isArray(entry.path) || !dataPath(entry.path) || !dataField(entry.field) ||
        !['string', 'integer', 'boolean'].includes(entry.type)) {
      throw new Error(at + ' needs a later input record, a JSON data path, a projected field, its scalar type and a source in from.');
    }
    const { record, path, field, type, from } = entry;
    const target = rows.get(targetKey(record, path, field));
    if (!target) throw new Error(at + ' must match a supported {{field}} at this exact input path.');
    const { row, whole } = target;
    if (row.type) throw new Error(at + ' duplicates a slot on this input path.');
    if (types.has(field) && types.get(field) !== type) throw new Error(at + ' conflicts with another type for the same field.');
    if (type !== 'string' && (!whole || path.includes('$event'))) {
      throw new Error(at + ' must use string for embedded text and event selectors.');
    }
    const cli = journey.desktop !== true && !journey.stages.some((stage) =>
      stage.event || stage.needs.some((need) => need.interface === 'browser')) &&
      from?.channel === 'service' && from.source === 'slack' && from.action === 'POST /chat.postMessage' &&
      field === 'ts' && type === 'string' && whole && path.length === 1 &&
      ['ts', 'thread_ts', 'approval_thread_ts', 'thread_id'].includes(path[0]);
    if (!cli && (!browser || browser.record >= record || browser.record > from?.record)) {
      throw new Error(at + ' needs a browser observation before the target and no later than its source.');
    }
    if (from === 'initial') {
      if (type === 'boolean' || (existing && field !== existing) || observed.has(field)) {
        throw new Error(at + ' must name a single independent pre-existing string or integer ID.');
      }
      existing = field;
    } else if (existing === field || !declaredSource(journey, from, record)) {
      throw new Error(at + ' needs initial or an earlier declared record, channel, source and action.');
    } else observed.add(field);
    types.set(field, type);
    Object.assign(row, { type, from, status: cli ? 'service_receipt_required' : from === 'initial' ? 'initial_required' : 'observation_required' });
  }
  // Reuse the capability scanner for non-caller locations, including query
  // parameters encoded by the authoring helper. None can be interpolated.
  const plan = [...rows.values()].map(({ row }) => row);
  for (const { slot, locations } of gaps) {
    if (slot) for (const location of locations) {
      if (!location.startsWith('input ')) plan.push({ slot, location, status: 'unsupported' });
    }
  }
  return plan;
}

// Re-derive from actual templates, never trust a saved design's input_plan.
export function cliInputPlan(journey, harness, gaps) {
  if (harness?.agent !== 'genesis_runtime:RuntimeAgent' || harness.http || harness.stdin_mode !== 'lines' ||
      !Array.isArray(journey.input_bindings) || !journey.input_bindings.length || journey.input_bindings.length > 64) return false;
  try {
    const rows = journey.instruction.split('\n').filter((v) => v.trim()).map((line) => JSON.parse(line));
    const plan = inputBindingPlan(journey, journey.input_bindings, rows.length, gaps);
    if (!rows.every(object) || plan.length !== journey.input_bindings.length ||
        !plan.every((row) => row.status === 'service_receipt_required')) return false;
    for (const { record, path } of plan) rows[record - 1][path[0]] = null;
    return !JSON.stringify(rows).includes('{{');
  } catch { return false; }
}
