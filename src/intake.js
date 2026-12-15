// Local transport for a framework-neutral evaluation request. An input file
// describes data, not permission to run it. Execution options come from CLI.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertOutsideRepo, digest, localPath } from './project.js';
import { managedRuntime } from './managed-runtime.js';
import { resolveRuntime } from './prepare.js';
import { runtimeProblem } from './runtime-harness.js';
import { runRuntimeTasks } from './run.js';

const invalid = (message) => { throw runtimeProblem('intake_invalid', message); };
function fields(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    invalid(`Expected ${name} object with only ${keys.join(', ')}.`);
  }
}
function request(value) {
  const text = JSON.stringify(value);
  if (!text || Buffer.byteLength(text) > 65536) invalid('Provide a synthetic JSON request of at most 64 KiB.');
  return text;
}

export function intake(root, file, { mode = 'prepare', env, timeout, allowEnv, agent, share, propose } = {}) {
  const source = localPath(root, file);
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.size > 1048576) invalid('Expected a regular request file of at most 1 MiB.');
  let data;
  try {
    data = JSON.parse(readFileSync(source, 'utf8'), (_, value) => {
      if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw new Error();
      return value;
    });
  } catch { invalid('Expected valid JSON. Encode large identifiers as strings.'); }
  fields(data, ['schemaVersion', 'spec', 'application', 'runtime'], 'intake');
  if (data.schemaVersion !== 1) invalid('Expected schemaVersion 1.');
  const { spec, application, runtime = {} } = data;
  fields(application, ['type', 'path'], 'application');
  if (application.type !== 'local' || typeof application.path !== 'string' || !application.path || path.isAbsolute(application.path)) {
    invalid('Use a local application path relative to the intake root.');
  }
  const repo = localPath(root, application.path);
  if (!lstatSync(repo).isDirectory() || source.startsWith(repo + path.sep)) invalid('Keep the request outside the application directory.');
  assertOutsideRepo(repo);
  fields(spec, ['interface', 'probe', 'cases'], 'spec');
  if (!['prepare', 'verify', 'eval'].includes(mode)) invalid('Choose prepare, verify or eval.');
  if (mode === 'prepare' ? env !== undefined || timeout !== undefined || allowEnv !== undefined : env !== 'docker') {
    invalid('Execution requires --mode verify or --mode eval and --env docker.');
  }
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) invalid('Expected a runtime declaration.');
  if ('interface' in spec && 'interface' in runtime && !isDeepStrictEqual(spec.interface, runtime.interface)) invalid('Spec and runtime interfaces disagree.');
  if ('cases' in spec && (!Array.isArray(spec.cases) || spec.cases.length > 100)) invalid('Expected at most 100 cases.');
  const ids = new Set();
  const cases = (spec.cases ?? []).map((item) => {
    fields(item, ['id', 'input', 'expect'], 'case');
    if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(item.id) || ids.has(item.id)) invalid('Use unique case ids.');
    ids.add(item.id);
    if (!Object.hasOwn(item, 'expect')) invalid('Each case needs a JSON expectation.');
    return { id: item.id, request: request(item.input), expect: item.expect };
  });
  const fixed = { ...runtime, ...('interface' in spec ? { interface: spec.interface } : {}) };
  const base = { schemaVersion: 1, mode, spec_digest: digest(JSON.stringify(spec)) };
  if (mode === 'eval' && !cases.length) invalid('Provide at least one business case for eval.');
  if (agent !== undefined || share !== undefined || propose !== undefined) {
    if (agent !== 'managed' || allowEnv !== undefined) invalid('Use --agent managed without --allow-env. Only an operator can select shared files.');
    return managedRuntime(repo, { mode, fixed, probe: 'probe' in spec ? request(spec.probe) : undefined, cases, timeout, share, propose })
      .then((result) => ({ ...base, ...result }));
  }
  const prepared = resolveRuntime(repo, fixed, mode !== 'prepare');
  if (!prepared.digest || mode === 'prepare') return { ...base, ...prepared, saved: false };
  const outcome = runRuntimeTasks(repo, prepared, { name: 'standalone', disposable: true, probe: request(spec.probe),
    cases: mode === 'eval' ? cases : [], timeout, allowEnv });
  return { ...base, runtime_digest: prepared.digest, ...outcome };
}
