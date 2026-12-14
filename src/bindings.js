// Contract-defined identity across recorded JSON replies. No agent-specific
// field names, generated identifiers or service credentials belong in a rule.
import { isDeepStrictEqual } from 'node:util';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const segment = (s) => typeof s === 'string' && /^[\p{L}_][\p{L}0-9_-]*$/u.test(s)
  && !['__proto__', 'constructor', 'prototype'].includes(s);
const identifier = (v) => typeof v === 'string' ? !!v.trim() : Number.isSafeInteger(v);

export function bindingProblem(rule) {
  if (!['same', 'different'].includes(rule.compare)) return 'binding.compare must be same or different';
  for (const side of ['left', 'right']) {
    const ref = rule[side];
    if (!object(ref) || !Number.isSafeInteger(ref.record) || ref.record < 1 ||
        typeof ref.field !== 'string' || !ref.field.startsWith('stdout.json.') ||
        !ref.field.slice(12).split('.').every(segment) ||
        Object.keys(ref).some((key) => !['record', 'field', 'row', 'key'].includes(key))) {
      return 'binding.' + side + ' needs a numbered reply and a named stdout.json field';
    }
    if ('row' in ref || 'key' in ref) {
      if (!object(ref.row) || !Object.keys(ref.row).length || !segment(ref.key) || Object.hasOwn(ref.row, ref.key)
          || !Object.entries(ref.row).every(([k, v]) => segment(k) && identifier(v))) {
        return 'binding.' + side + ' needs literal row selectors and a separate key';
      }
    }
  }
  const { left, right } = rule;
  if (left.record === right.record && (left.row && right.row
    ? left.field === right.field && isDeepStrictEqual(left.row, right.row)
    : !left.row && !right.row && left.field.split('.').slice(0, -1).join('.') === right.field.split('.').slice(0, -1).join('.'))) {
    return 'binding must select separate entities or invocations';
  }
  return null;
}

// Only the positive verifier fixture needs invented key values. Build it
// after ordinary assertions have contributed their rows and literal fields.
// Equivalent keys form a set, so chained comparisons work in any rule order.
export function bindFixtureKeys(replies, bindings) {
  const cells = new Map();
  function cell(ref) {
    const reply = replies[ref.record - 1];
    if (!reply) throw new Error('binding selects a missing caller input');
    const path = ref.field.slice(12).split('.');
    const leaf = path.pop();
    let parent = reply.json ??= {};
    for (const step of path) {
      if (!Object.hasOwn(parent, step)) parent[step] = {};
      parent = parent[step];
      if (!object(parent)) throw new Error('binding expects an object on its field path');
    }
    if (ref.row) {
      if (!Object.hasOwn(parent, leaf)) parent[leaf] = [];
      const rows = parent[leaf];
      if (!Array.isArray(rows)) throw new Error('binding row requires an array');
      const matches = rows.filter((row) => object(row) && Object.entries(ref.row)
        .every(([k, v]) => Object.hasOwn(row, k) && row[k] === v));
      if (matches.length > 1) throw new Error('binding row is ambiguous');
      if (!matches.length) rows.push({ ...ref.row });
      parent = matches[0] ?? rows.at(-1);
    }
    const key = ref.key ?? leaf;
    if (!cells.has(parent)) cells.set(parent, new Map());
    const keys = cells.get(parent);
    if (!keys.has(key)) keys.set(key, { parent, key });
    return keys.get(key);
  }
  const root = (c, link) => {
    while (c[link]) c = c[link];
    return c;
  };
  const unite = (a, b, link) => {
    const x = root(a, link), y = root(b, link);
    if (x !== y) x[link] = y;
  };
  let check;
  try {
    const edges = bindings.map((entry) => {
      check = entry.check;
      const { left, right, compare } = entry.rule;
      const a = cell(left), b = cell(right);
      if (a.parent === b.parent) throw new Error('binding refers to the same object twice');
      unite(a, b, 'domain');
      if (compare === 'same') unite(a, b, 'equal');
      return { a, b, compare, check };
    });
    const used = new Set();
    const endpoints = edges.flatMap((edge) => [edge.a, edge.b]);
    for (const c of endpoints) {
      if (!Object.hasOwn(c.parent, c.key)) continue;
      const value = c.parent[c.key];
      const domain = root(c, 'domain'), group = root(c, 'equal');
      if (!identifier(value) || (domain.kind && domain.kind !== typeof value)
          || ('value' in group && group.value !== value)) throw new Error('binding conflicts with an existing value');
      domain.kind = typeof value;
      group.value = value;
      used.add(value);
    }
    let next = 0;
    for (const c of endpoints) {
      const group = root(c, 'equal');
      if (!('value' in group)) {
        do {
          next++;
          group.value = root(c, 'domain').kind === 'number' ? next : 'fixture-key-' + next;
        } while (used.has(group.value));
        used.add(group.value);
      }
      c.parent[c.key] = group.value;
    }
    for (const edge of edges) {
      check = edge.check;
      if (edge.compare === 'different' && edge.a.parent[edge.a.key] === edge.b.parent[edge.b.key]) {
        throw new Error('binding needs different keys but the fixture equates them');
      }
    }
  } catch (error) {
    return { check, reason: error.message };
  }
  return null;
}
