// Optional, local, finite consent for edits to synthetic collections only.
// A revision still has to pass current review, admission and exact-byte staging.
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { digest, listFiles, localPath, readJSON } from './project.js';
import { cloudBlocked } from './hosted-job.js';

const refuse = () => { throw cloudBlocked('seed_repair_out_of_scope'); };
const hash = value => digest(JSON.stringify(value));
const maxBytes = 65536;

// Only allow the two synthetic JSON collections in the portable task and
// their identical authoring copy. Never mask code, events, rules or fixtures.
export function seedBoundary(task, twins) {
  const mutable = new Map(), seed = {};
  for (const name of twins.filter(key => ['notion', 'slack'].includes(key))) {
    const file = `environment/standins/${name}.json`;
    const target = localPath(task, file);
    if (!existsSync(target)) continue;
    const { collections, ...fixed } = readJSON(target);
    if (!collections || typeof collections !== 'object' || Array.isArray(collections)) continue;
    if (statSync(target).size > maxBytes) refuse();
    seed[name] = collections;
    mutable.set(file, hash(fixed));
  }
  if (!mutable.size) refuse();
  const world = localPath(task, 'parts/world.json');
  if (existsSync(world)) {
    const doc = readJSON(world);
    for (const [name, data] of Object.entries(seed)) {
      if (!Object.hasOwn(doc.seed ?? {}, name)) continue;
      if (!isDeepStrictEqual(doc.seed[name], data)) refuse();
      delete doc.seed[name];
    }
    mutable.set('parts/world.json', hash(doc));
  }
  const fixed = listFiles(task).sort().map(file => {
    const name = path.relative(task, file).split(path.sep).join('/');
    return [name, statSync(file).mode & 0o777, mutable.get(name) ?? digest(readFileSync(file))];
  });
  return { fixed: hash(fixed), seed: hash(seed), services: Object.keys(seed) };
}

export function repairPolicy(root, scope, options) {
  const { seedRepairs, repairOf } = options;
  if (seedRepairs === undefined && repairOf === undefined) return {};
  if (scope.packages.length !== 1 || !scope.max_jobs || scope.packages[0].custom.length ||
      scope.recover_existing || scope.confirmed_unaccepted.length || (seedRepairs !== undefined && repairOf !== undefined)) refuse();
  const { boundary, twins, fixtures, probe, case: name } = scope.packages[0];
  const fixed = hash([scope.change, scope.adapter, scope.timeout_minutes_per_attempt, scope.max_jobs,
    name, twins, fixtures, probe, boundary.fixed, Boolean(scope.review_digest)]);
  if (seedRepairs !== undefined) {
    if (!Number.isInteger(seedRepairs) || seedRepairs < 1 || seedRepairs > 3) refuse();
    return { seed_allowance: { fixed, revisions: seedRepairs, minutes: 60, max_jobs_total: scope.max_jobs * (seedRepairs + 1),
      max_bytes_per_seed: maxBytes, mutable: boundary.services, fields: 'synthetic collections only' } };
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(repairOf)) refuse();
  const dir = localPath(root, `checks/.seed-repairs/${repairOf.slice(7)}`);
  if (!existsSync(dir)) refuse();
  const original = readJSON(localPath(dir, '0.json'));
  const { digest: approved, ...plan } = original.plan;
  const policy = plan.seed_allowance;
  if (approved !== repairOf || hash(plan) !== repairOf || policy?.fixed !== fixed ||
      !Number.isFinite(original.expires) || Date.now() >= original.expires) refuse();
  for (let i = 0; i <= policy.revisions; i++) {
    const file = localPath(dir, `${i}.json`);
    if (!existsSync(file)) return { seed_revision: { original: repairOf, index: i, expires: original.expires } };
    const previous = readJSON(file);
    if (!existsSync(localPath(dir, `${i}.failed`)) || previous.plan.packages[0].boundary.seed === boundary.seed) refuse();
  }
  refuse();
}

// Reserve with exclusive creation before any POST. A crash, uncertain job,
// successful proof or stale review cannot silently grant another revision.
export function reserveRepair(root, batch) {
  if (!batch?.seed_allowance && !batch?.seed_revision) return;
  const rev = batch.seed_revision;
  const dir = localPath(root, `checks/.seed-repairs/${(rev?.original ?? batch.digest).slice(7)}`);
  const expires = rev?.expires ?? Date.now() + 3600000;
  const index = rev?.index ?? 0;
  if (Date.now() >= expires) refuse();
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(localPath(dir, `${index}.json`), JSON.stringify({ plan: batch, expires }), { flag: 'wx', mode: 0o600, flush: true });
  } catch { refuse(); }
  return () => writeFileSync(localPath(dir, `${index}.failed`), '', { flag: 'wx', mode: 0o600 });
}
