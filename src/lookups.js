// Public request examples exercise the initial world in memory. They are never
// candidate evidence, never make network calls and never execute project code.
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './project.js';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function lookupProblem({ lookups, services }) {
  if (lookups === undefined) return null; // Packages authored before request examples.
  if (!Array.isArray(lookups)) return 'lookups must be a list of public source requests';
  for (const [index, row] of lookups.entries()) {
    const at = 'lookups[' + index + ']';
    if (!object(row) || Object.keys(row).some((key) => !['service','record','method','target','body','returns'].includes(key))) {
      return at + ' accepts service, record, method, target, body and returns only. Credentials come from the test kit.';
    }
    if (!Array.isArray(services) || !services.includes(row.service)) return at + ' needs a service listed in services';
    if (!['GET','POST'].includes(row.method) || (row.method === 'GET' && row.body !== undefined)) return at + ' needs GET without a body or a POST lookup';
    if (typeof row.target !== 'string' || !/^\/(?!\/|__standin)[^#\s\\\x00-\x1f\x7f]*$/.test(row.target)) return at + ' needs a relative service path and optional encoded query';
    if (row.record !== undefined && !(Number.isSafeInteger(row.record) && row.record > 0)) return at + ' needs a positive invocation number';
    if (row.returns !== undefined && !(Array.isArray(row.returns) && row.returns.length &&
        row.returns.every((v) => object(v) && Object.keys(v).length &&
          Object.values(v).every((field) => field === null || ['number','string','boolean'].includes(typeof field))))) {
      return at + ' returns lists flat partial rows such as [{"id":"B4"}], without the response envelope. Omit returns for rows already checked by read rules.';
    }
  }
  return null;
}

const probe = `
import json, sys
sys.path.insert(0, sys.argv[1])
import standin
from checks import contains_record, returned_item
job = json.load(sys.stdin)
# The lookup probe tests the starting collections. Its sample reads must
# never schedule the live provider's one-shot actions.
services = {}
for name, files in job["services"].items():
    config = standin.merge(files)
    config.pop("events", None)
    services[name] = standin.Service(config)
results = []
for r in job['requests']:
    service = services[r['service']]
    raw = json.dumps(r['body']).encode() if 'body' in r else b''
    status, answer, _ = service.handle(r['method'], r['target'], r['headers'], raw)
    entry = service.ledger[-1]
    ok = 200 <= status < 300
    action = entry.get('operation')
    rows = [i for i, row in enumerate(r.get('returns', [])) if not contains_record(answer, row)]
    matches = [i for i, rule in enumerate(job['reads'])
               if ok and action in ('get', 'list') and r['service'] == rule['service']
               and returned_item(entry, rule['collection'], rule['item'])]
    unsafe = action not in ('get','list') and (r['method'] != 'GET' or action is not None)
    results.append(dict(status=status, unsafe=unsafe, missing=rows, matches=matches))
print(json.dumps(results))
`;

// Avoid blocking on a full stdin pipe when a service catalog and its
// initial records exceed the pipe buffer. Only the child sees this descriptor.
function probeSources(job) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'genesis-lookup-'));
  const file = path.join(folder, 'input.json');
  let input;
  try {
    writeFileSync(file, JSON.stringify(job), { mode: 0o600 });
    input = openSync(file, 'r');
    if (process.platform !== 'win32') unlinkSync(file);
    return spawnSync('python3', ['-I', '-B', '-c', probe, path.join(ROOT, 'skills/write-eval/assets')], {
      stdio: [input, 'pipe', 'pipe'], encoding: 'utf8', timeout: 10000,
    });
  } finally {
    if (input !== undefined) closeSync(input);
    rmSync(folder, { recursive: true, force: true });
  }
}

// Use checks.py's exact returned-item semantics (including projected and joined
// rows). A seed row alone, or two fields on different objects, proves nothing.
export function checkLookups({ lookups, services, requests, checks, position, witnesses }) {
  const problems = [];
  const reads = [];
  function collect(rule) {
    if (rule?.type === 'read' && object(rule.item) && rule.service && rule.collection) reads.push(rule);
    if (Array.isArray(rule?.rules)) rule.rules.forEach(collect);
  }
  checks.forEach(({ rule }) => collect(rule));
  let results = [];
  if (requests.length) {
    const run = probeSources({ services, requests, reads });
    if (run.status !== 0) {
      const cause = run.error?.code ?? run.signal ?? ('exit ' + run.status);
      return ['Cannot simulate the declared lookups (' + cause + '). Check the local probe before changing the example requests.'];
    }
    results = JSON.parse(run.stdout);
    results.forEach(({ status, unsafe, missing }, i) => {
      const { service, method, target } = lookups[i];
      const label = 'lookups[' + i + '] ' + service + ' ' + method + ' ' + target.split('?')[0];
      if (status < 200 || status >= 300) problems.push(label + ' returned HTTP ' + status + '. Check the route and test credentials.');
      else if (unsafe) problems.push(label + ' is not a read route. Use get or list for a POST search.');
      else if (missing.length) problems.push(label + ' did not return required rows at returns indexes ' + missing.join(', ') + '.');
    });
  }
  // Like checks.py, a single answer bounds every supporting read in all.
  function answers(rule, bindings) {
    if (rule?.type === 'reply') return new Set([position(rule.record ?? 'last')]);
    if (bindings && rule?.type === 'binding') {
      const left = rule.left?.record, right = rule.right?.record;
      if (Number.isSafeInteger(left) && Number.isSafeInteger(right) && (left === right || bindings === 'cross')) {
        return new Set([position(Math.max(left, right))]);
      }
    }
    if (!Array.isArray(rule?.rules)) return new Set();
    const parts = rule.rules.map((part) => answers(part, bindings));
    const union = new Set(parts.flatMap((values) => [...values]));
    return rule.type === 'any' ? new Set([...union].filter((v) => parts.every((part) => part.has(v)))) : union;
  }
  function missingReads(rule, deadline = Infinity) {
    if (Array.isArray(rule?.rules)) {
      let selectors = rule.type === 'all' ? answers(rule) : new Set();
      if (rule.type === 'all' && !selectors.size && deadline === Infinity) {
        selectors = answers(rule, 'single');
        if (!selectors.size) selectors = answers(rule, 'cross');
      }
      const [limit] = selectors;
      if (selectors.size === 1 && Number.isInteger(limit)) deadline = Math.min(deadline, limit);
      const children = rule.rules.map((child) => missingReads(child, deadline));
      if (rule.type === 'any' && children.some((rows) => !rows.length)) return [];
      return children.flat();
    }
    const index = reads.indexOf(rule);
    if (index < 0) return [];
    const record = position(rule.record);
    const matches = (r) => r.service === rule.service && (r.record ?? 1) <= deadline && (record == null || (r.record ?? 1) === record);
    const found = results.findIndex((result, i) => matches(lookups[i]) && result.matches.includes(index));
    if (found !== -1) {
      witnesses.set(rule, lookups[found]);
      return [];
    }
    const subject = rule.service + '.' + rule.collection + (record == null ? '' : ' for invocation ' + record);
    return [lookups.some(matches)
      ? subject + ' did not return read.item (' + Object.keys(rule.item).join(', ') + '). Check filters, identifiers and projections against the initial world.'
      : subject + ' needs a public request in journey_case.lookups. Do not substitute an unfiltered fixture read.'];
  }
  for (const { id, rule } of checks) {
    missingReads(rule).forEach((reason) => problems.push(id + ': ' + reason));
  }
  return problems;
}
