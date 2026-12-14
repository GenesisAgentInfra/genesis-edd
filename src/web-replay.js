// A frozen browser source is an explicit dependency. Never reclassify live
// bindings, use a route signature as evidence, or take a URL from a project.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './project.js';

const service = 'web-replay';
const list = (value) => Array.isArray(value) ? value : [];

function client(action, options) {
  const call = spawnSync('python3', ['-I', '-B', path.join(ROOT, 'src/replay_client.py')], {
    input: JSON.stringify({ action, ...options }), encoding: 'utf8', timeout: action === 'capture' ? 45000 : 12000,
    maxBuffer: 1 << 20,
  });
  let reply;
  try { reply = JSON.parse(call.stdout); } catch { /* never expose child stderr or an HTML body */ }
  if (call.status !== 0 || !reply?.ok) throw new Error(reply?.error || 'Web Replay unavailable. Check Python, input and cache permissions.');
  return reply.result;
}

export function replayCommand(action, options) {
  const keys = {
    capture: ['approved', 'input', 'origin', 'path'],
    find: ['origin', 'path'],
    fetch: ['digest', 'origin'],
    inspect: ['digest', 'origin', 'path'],
    prepare: ['digest', 'origin', 'path', 'world', 'base'],
  };
  if (!Object.hasOwn(keys, action)) throw new Error('Use replay capture, find, fetch, inspect or prepare.');
  if (Object.keys(options).some((k) => !['cache', 'repo', ...keys[action]].includes(k))) {
    throw new Error('Unexpected replay option.');
  }
  const { repo, ...args } = options;
  for (const k of ['input', 'cache', 'world', 'base']) {
    if (Object.hasOwn(args, k)) {
      if (!args[k]) throw new Error('Expected a non-empty replay file or directory.');
      args[k] = path.resolve(repo ?? '.', args[k]);
    }
  }
  return client(action, args);
}

export const inspectReplay = ({ digest, origin, cache }) => client('inspect', { digest, origin, cache });

export function replayGaps(journey, snapshot) {
  const selected = list(journey?.stages).flatMap((stage) => list(stage?.needs)
    .filter((need) => need?.service === service).map((need) => ({ ...need, record: stage.record })));
  const gaps = new Set();
  if (!journey?.services?.includes(service) || !selected.some((need) => need.interface === 'browser')) {
    gaps.add('Declare web-replay and the read-only browser GET routes in the journey.');
  }
  if (journey?.web_replay?.digest !== snapshot.digest || journey?.web_replay?.origin !== snapshot.origin) {
    gaps.add('The snapshot does not match the origin and digest pinned in the shared case.');
  }
  const documents = new Set(snapshot.paths);
  const lookups = list(journey?.lookups).filter((item) => item?.service === service);
  for (const need of selected) {
    if ('origin' in need || need.operation || (need.route && !need.route.startsWith('GET '))) {
      gaps.add('Web Replay cannot supply a live binding or a write.');
    }
    const page = need.route?.slice(4);
    const exactQuery = lookups.some((request) => request.method === 'GET' && (request.record ?? 1) === need.record &&
      documents.has(request.target) && request.target.split('?')[0] === page);
    if ((need.interface === 'browser' || need.route) && !documents.has(page) && !exactQuery) {
      gaps.add('A required browser page is absent from this snapshot.');
    }
  }
  for (const lookup of lookups) {
    if (!documents.has(lookup.target) || lookup.method !== 'GET') {
      gaps.add('A required GET lookup including its exact query is absent from this snapshot.');
    }
  }
  return [...gaps];
}

// Reconstruct the same immutable snapshot from the actual package. This check
// runs offline on the frozen seed, independently of local cache retention.
export function replaySeedProblems(journey, seed) {
  if (!journey?.services?.includes(service)) return [];
  try {
    const info = client('verify-seed', { seed });
    return replayGaps(journey, info);
  } catch (error) { return [error.message]; }
}
