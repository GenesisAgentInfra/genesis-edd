// A reaction belongs to the environment. Only the verifier sees the required
// observation and effect order. Never include either in the caller input.
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const fields = (o, keys) => object(o) && Object.keys(o).every((k) => keys.includes(k));
const ref = /^(body|response)(\.[A-Za-z0-9_-]+){1,12}$/;
const dot = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,11}$/;
const safe = (x) => typeof x === 'string' && /^[A-Za-z0-9_~:@+-][A-Za-z0-9_~.:@+-]{0,255}$/.test(x);

function values(value, refs, depth = 0) {
  if (depth > 16) return false;
  if (value == null || typeof value !== 'object') return true;
  if (Object.hasOwn(value, '$ref')) return refs && Object.keys(value).length === 1 &&
    typeof value.$ref === 'string' && ref.test(value.$ref);
  return Object.values(value).every((x) => values(x, refs, depth + 1));
}

function operationPath(path, dynamic = false) {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('/__standin') &&
    path.length <= 1024 && path.slice(1).split('/').every((part) => safe(part) ||
      (dynamic && part.startsWith('{') && part.endsWith('}') && ref.test(part.slice(1, -1))));
}

function operation(op, services, extra = [], dynamic = false) {
  return fields(op, ['service', 'method', 'path', ...extra]) && services.includes(op.service) &&
    ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(op.method) && operationPath(op.path, dynamic);
}

function observedOperation(op, services, extra = []) {
  return operation(op, services, ['query', 'body', ...extra], true) && values(op, true) &&
    (!('query' in op) || (object(op.query) && Object.values(op.query).every((x) =>
      typeof x === 'string' || Number.isSafeInteger(x) || (object(x) && Object.hasOwn(x, '$ref')))));
}

export function providerRule({ id, when, action, delay_ms }) {
  return { id, when, action, ...(delay_ms === undefined ? {} : { delay_ms }) };
}

export function eventProblem(rules, services, { provider = false } = {}) {
  if (rules === undefined) return;
  if (!Array.isArray(rules) || !rules.length || rules.length > 32 || !Array.isArray(services)) {
    return 'external_events needs 1–32 rules and declared services';
  }
  const ids = new Set();
  for (const [index, r] of rules.entries()) {
    const here = 'external_events[' + index + '] ';
    if (!fields(r, ['id','when','action','delay_ms', ...(provider ? [] : ['observe','before','check'])]) ||
        typeof r.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(r.id) || ids.has(r.id)) {
      return here + 'needs a unique ID and supported fields';
    }
    ids.add(r.id);
    if ('delay_ms' in r && (!Number.isSafeInteger(r.delay_ms) || r.delay_ms < 0 || r.delay_ms > 86400000)) {
      return here + 'delay_ms must be an integer between 0 and 86400000';
    }
    if (!operation(r.when, services, ['body','response']) || !values(r.when, false) ||
        !operation(r.action, services, ['body','actor'], true) || r.action.method === 'GET' ||
        ('actor' in r.action && !safe(r.action.actor)) || !values(r.action.body, true) ||
        Buffer.byteLength(JSON.stringify(r.action.body ?? {})) > 16384) {
      return here + 'needs a concrete trigger and a bound service write. References use body.field or response.field';
    }
    if (provider) continue;
    const read = r.observe;
    if (typeof r.check !== 'string' || !/^c[1-9]\d*$/.test(r.check) ||
        !observedOperation(read, services, ['at','equals']) ||
        !['GET','POST'].includes(read.method) || read.service !== r.action.service ||
        typeof read.at !== 'string' || !dot.test(read.at) || typeof read.equals !== 'string' ||
        !ref.test(read.equals) || !Array.isArray(r.before) || !r.before.length ||
        !r.before.every((x) => observedOperation(x, services, ['path_aliases']))) {
      return here + 'bind a gating check, observation (at and equals) and all protected downstream routes';
    }
    for (const op of r.before) {
      if (!Object.hasOwn(op, 'path_aliases')) continue;
      const aliases = op.path_aliases;
      if (!Array.isArray(aliases) || !aliases.length || aliases.length > 8 ||
          !operationPath(op.path) || !aliases.every((path) => operationPath(path)) ||
          new Set([op.path, ...aliases]).size !== aliases.length + 1) {
        return here + 'before.path_aliases needs 1–8 distinct literal paths different from the literal primary path';
      }
    }
  }
}

// Expand for capability and fixture lookup only. The verifier keeps one
// required operation per before entry, regardless of its accepted spellings.
export function protectedRoutes(before) {
  return before.flatMap(({ path_aliases = [], ...op }) =>
    [op, ...path_aliases.map((path) => ({ ...op, path }))]);
}

// Regenerate reactions from the bound case, leaving unrelated collections intact.
export function eventSeed(config, rules, name) {
  const matching = (rules ?? []).filter((r) => r.when.service === name).map(providerRule);
  const { events, ...data } = config;
  return matching.length ? { ...data, events: matching } : data;
}
