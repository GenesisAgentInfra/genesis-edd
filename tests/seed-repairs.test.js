import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { digest } from '../src/project.js';
import { seedProblems } from '../src/seed-preflight.js';
import { repairPolicy, reserveRepair, seedBoundary } from '../src/seed-repairs.js';

test('preflight checks linked Notion seeds and real Slack actor membership without disclosing data', () => {
  const world = { slack: { channels: [{ id: 'C', members: ['bot', 'someone'] }], users: [{ id: 'someone' }], identity: [{ user_id: 'bot' }] },
    notion: { pages: [{ id: 'p', parent: { database_id: 'd', data_source_id: 's' } }],
      databases: [{ id: 'd', data_sources: [{ id: 's' }] }], data_sources: [{ id: 's', parent: { database_id: 'd' } }] } };
  const actions = [{ service: 'slack', actor: 'someone', path: '/chat.postMessage', body: { channel: 'C' } }];
  assert.deepEqual(seedProblems(world, actions), []);
  delete world.slack.channels[0].members;
  world.notion.data_sources[0].parent.database_id = 'unrelated';
  const errors = seedProblems(world, actions);
  assert.match(JSON.stringify(errors), /members/);
  assert.match(JSON.stringify(errors), /different databases/);
  assert.doesNotMatch(JSON.stringify(errors), /someone|unrelated/);
});

test('optional seed allowance binds all executable inputs, expires and burns a slot before starting', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'edd-seeds-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = path.join(root, 'task');
  mkdirSync(path.join(task, 'environment/standins'), { recursive: true });
  mkdirSync(path.join(task, 'parts'));
  const input = (n, event = 'fixed') => {
    const collections = { channels: [{ id: 'C', num_members: n }] };
    writeFileSync(path.join(task, 'environment/standins/slack.json'), JSON.stringify({ collections, events: [event] }));
    writeFileSync(path.join(task, 'parts/world.json'), JSON.stringify({ seed: { slack: collections } }));
  };
  const plan = options => {
    const scope = { change: 'x', packages: [{ case: 'one', twins: ['slack'], custom: [], fixtures: ['ok'], probe: true,
      boundary: seedBoundary(task, ['slack']) }], timeout_minutes_per_attempt: 30, max_jobs: 2, confirmed_unaccepted: [] };
    Object.assign(scope, repairPolicy(root, scope, options));
    return { ...scope, digest: digest(JSON.stringify(scope)) };
  };
  input(1);
  const first = plan({ seedRepairs: 1 });
  assert.equal(first.seed_allowance.max_jobs_total, 4);
  const next = () => plan({ repairOf: first.digest });
  const done = reserveRepair(root, first);
  assert.throws(() => reserveRepair(root, first), /out_of_scope/);
  input(2);
  assert.throws(next, /out_of_scope/); // incomplete or uncertain
  done();
  input(1);
  assert.throws(next, /out_of_scope/);
  input(2, 'other');
  assert.throws(next, /out_of_scope/);
  input(2);
  writeFileSync(path.join(task, 'checks.json'), 'changed');
  assert.throws(next, /out_of_scope/);
  rmSync(path.join(task, 'checks.json'));
  const revision = next();
  assert.equal(revision.seed_revision.index, 1);
  t.mock.method(Date, 'now', () => revision.seed_revision.expires);
  assert.throws(next, /out_of_scope/);
  t.mock.restoreAll();
  reserveRepair(root, revision)();
  input(3);
  assert.throws(next, /out_of_scope/);
});

test('portable Cloud proof plans bind the staged kit and fixtures across an independently reviewed seed correction', async t => {
  const { proofBatch, checkProofInputs } = await import('../src/proof-batch.js');
  const { stageDaytonaTask } = await import('../src/daytona.js');
  const root = mkdtempSync(path.join(tmpdir(), 'edd-staged-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const harness = path.join(root, 'kit'), directory = path.join(root, 'evals/one');
  for (const dir of ['kit/environment', 'evals/one/environment/standins', 'evals/one/tests', 'evals/one/parts']) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  const kitFile = path.join(harness, 'environment/Dockerfile');
  writeFileSync(kitFile, 'FROM scratch\n');
  writeFileSync(path.join(directory, 'environment/docker-compose.yaml'),
    'services:\n  main:\n    build: ${GENESIS_EDD_HARNESS}/environment\n  slack: {}\n');
  writeFileSync(path.join(directory, 'tests/checks.json'), JSON.stringify({ fixtures: [{ name: 'valid' }] }));
  const setSeed = value => {
    const collections = { channels: [{ id: value }] };
    writeFileSync(path.join(directory, 'environment/standins/slack.json'), JSON.stringify({ collections }));
    writeFileSync(path.join(directory, 'parts/world.json'), JSON.stringify({ seed: { slack: collections } }));
  };
  const pending = new Map([['one', { fixtures: new Set(['valid']), probe: true, starts: 2 }]]);
  const plan = options => proofBatch(root, 'x', root, harness, [{ id: 'one' }],
    { pending, recovering: [], reconciled: [], ...options });
  const patchPending = new Map([['one', { fixtures: new Set(['valid']), probe: false, starts: 1 }]]);
  assert.throws(() => proofBatch(root, 'x', root, harness, [{ id: 'one', code_patches: ['valid'] }],
    { pending: patchPending, recovering: [], reconciled: [] }), { code: 'patch_staging_unavailable' });
  setSeed('first');
  const first = plan({ seedRepairs: 1, reviewDigest: 'initial' });
  const failed = reserveRepair(root, first);
  const staged = stageDaytonaTask({ id: 'one', directory }, { scratch: root, tree: root, harness });
  checkProofInputs(first, 'one', staged, { kind: 'package_fixture', fixture: 'valid' }, 1);
  checkProofInputs(first, 'one', staged, { kind: 'package_probe' }, 1);
  failed();
  setSeed('fixed');
  const next = () => plan({ repairOf: first.digest, reviewDigest: 'updated' });
  assert.equal(next().seed_revision.index, 1);
  assert.notEqual(next().packages[0].digest, first.packages[0].digest);
  assert.throws(() => plan({ repairOf: first.digest }), /out_of_scope/);
  writeFileSync(kitFile, 'FROM another\n');
  assert.throws(next, /out_of_scope/);
});
