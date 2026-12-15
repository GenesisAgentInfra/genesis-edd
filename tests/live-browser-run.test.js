import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { kitDirectory } from '../src/eval.js';
import { showRun, startRun } from '../src/run.js';
import { APPROVAL, CHANGE, editChecks, harborThen, readyProject } from './helpers/edd.js';
import { measurements, writeCapture } from './helpers/desktop-fixture.js';
import { FAILURE, SUCCESS, runIds } from './helpers/run.js';

test('InstaBox refuses a selected live browser page before approval, credentials or a hosted job', (t) => {
  // Never consult a real runner profile, even if the capability check regresses.
  const saved = process.env.GENESIS_EDD_RUNNER_URL;
  process.env.GENESIS_EDD_RUNNER_URL = 'invalid';
  t.after(() => {
    if (saved === undefined) delete process.env.GENESIS_EDD_RUNNER_URL;
    else process.env.GENESIS_EDD_RUNNER_URL = saved;
  });
  const { repo, root, runs, tools } = readyProject(t, { check: false });
  const prior = startRun(repo, CHANGE, { trial: true, case: [SUCCESS], env: 'docker' });
  const previous = showRun(repo, CHANGE, { run: prior.run_id }).attempts[SUCCESS];
  const folder = path.join(root, 'evals', SUCCESS);
  const instruction = readFileSync(path.join(folder, 'instruction.md'), 'utf8').trim();
  const harness = path.join(kitDirectory(repo), 'harness.json');
  const origin = 'https://books.example';
  const access = { via: 'real_service', side_effects: 'none' };
  writeFileSync(harness, JSON.stringify({ ...JSON.parse(readFileSync(harness, 'utf8')),
    live_browser: { library: { origin, access } } }));
  // The synthetic package has a live page and no host credentials. No build
  // or attempt should be made after adding this dependency.
  writeFileSync(path.join(folder, 'environment/docker-compose.yaml'), 'services:\n  main:\n    build: .\n');
  editChecks(repo, SUCCESS, (checks) => {
    checks.journey_case = {
      instruction, world: 'Public reports', expected: 'Confirmation', desktop: true, services: [],
      stages: [{ record: 1, covers: [FAILURE, SUCCESS], needs: [
        { service: 'library', interface: 'browser', route: 'GET /books', origin },
      ] }],
    };
    checks.dependencies = [{ name: 'browser:library ' + origin, mode: 'live', access }];
  });
  const builds = tools.dockerBuilds().length;
  const attempts = tools.runs().length;
  const hosted = (options) => startRun(repo, CHANGE, { trial: true, env: 'instabox', ...options });
  for (const options of [{ case: [SUCCESS] }, APPROVAL]) {
    assert.throws(() => hosted(options), (error) => {
      assert.equal(error.code, 'RUN_INPUT_BLOCKED');
      assert.match(error.message, /InstaBox.*live browser/, JSON.stringify(error.gaps));
      assert.deepEqual(error.gaps.map(({ code, case: id, service }) => [code, id, service]),
        [['capability_unavailable', SUCCESS, 'library']]);
      return true;
    });
  }
  // An unrelated selection still takes the ordinary hosted path.
  assert.throws(() => hosted({ case: [FAILURE] }), (error) => error.gaps?.[0]?.code === 'runner_access_missing');
  assert.equal(tools.runs().length, attempts);
  assert.equal(tools.dockerBuilds().length, builds);
  assert.deepEqual(runIds(runs), [prior.run_id]);
  assert.deepEqual(showRun(repo, CHANGE, { run: prior.run_id }).attempts[SUCCESS], previous);

  // Offline fake Harbor. A complete desktop recording plus all other checks
  // passing cannot certify that an anonymous page displayed the right content.
  harborThen(t, `
    const dir = path.join(logs, 'harbor/trial-1/agent');
    (await import('node:fs')).mkdirSync(dir);
    ${writeCapture(measurements())}
  `);
  const local = startRun(repo, CHANGE, { trial: true, case: [SUCCESS], env: 'docker', result: true, ...APPROVAL }).cases[0];
  assert.equal(local.execution.status, 'completed');
  assert.equal(local.trials[0].desktop_recording_status, 'complete');
  assert.equal(local.gating.pass, 2);
  assert.equal(local.pending_manual.length, 1);
  assert.ok(local.pending_manual[0].then.includes(origin));
  assert.equal(local.business_verdict, 'unknown');
});
