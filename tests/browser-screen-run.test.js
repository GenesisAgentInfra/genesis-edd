import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { checkStages, screenCompatible, screenOrigin } from '../src/capabilities.js';
import { localCatalog } from '../src/catalog.js';
import { kitDirectory } from '../src/eval.js';
import { hostedCall, stageInstaBox } from '../src/instabox.js';
import { showRun, startRun } from '../src/run.js';
import { measurements, movie } from './helpers/desktop-fixture.js';
import { AGENT, APPROVAL, CHANGE, editChecks, readyProject } from './helpers/edd.js';
import { FAILURE, SUCCESS, refused, runIds, scratch } from './helpers/run.js';

const origin = 'https://books.example';
const access = { via: 'test_account', side_effects: 'none' };
const page = { service: 'library', interface: 'browser', origin, route: 'GET /books' };
function harness(site = origin, overrides = {}) {
  return { agent: AGENT, browser_transport: 'genesis-screen-v1',
    live_browser: { library: { origin: site, access: { ...access, ...overrides } } } };
}
function journey(needs = [page]) {
  return { instruction: 'Find a book', world: 'Books available', expected: 'Report availability', desktop: true, services: [],
    stages: [{ record: 1, covers: [FAILURE, SUCCESS], needs }] };
}

test('only one canonical DNS origin with a read-only, credential-free test account is eligible', () => {
  assert.equal(screenCompatible(harness(), journey([page, { ...page, route: 'GET /books/detail' }])), origin);
  assert.equal(screenOrigin(origin + ':8443'), true);
  for (const site of ['https://localhost', 'http://books.example', 'https://127.0.0.1', 'https://-books.example',
    'https://books..example', 'https://user@books.example', 'https://books.example.', 'https://Books.example',
    origin + ':0', origin + ':443', origin + ':65536', origin + '/', origin + '?q=foo', origin + '#fragment']) {
    assert.equal(screenCompatible(harness(site), journey([{ ...page, origin: site }])), null, site);
  }
  for (const change of [{ via: 'real_service' }, { credentials: ['KEY'] }, { browser_state: 'FILE' }, { side_effects: 'write' }]) {
    assert.equal(screenCompatible(harness(origin, change), journey()), null);
  }
  assert.equal(screenCompatible(harness(), journey([page, {
    service: 'offline', interface: 'browser', route: 'GET /list',
  }])), null);
  const two = harness();
  const other = 'https://other.example';
  two.live_browser.other = { origin: other, access };
  assert.equal(screenCompatible(two, journey([page, { ...page, origin: other, service: 'other' }])), null);
  assert.equal(screenCompatible({ ...harness(), browser_transport: undefined }, journey()), null);
  assert.equal(screenCompatible(harness(), { ...journey(), desktop: false }), null);
  for (const changes of [{ origin: other }, { route: 'POST /books' }, { route: 'GET /*' }, { interface: 'http' }]) {
    assert.equal(screenCompatible(harness(), journey([{ ...page, ...changes }])), null);
  }
});

test('screen preflight leaves access unverified and preserves other gaps', (t) => {
  const kit = scratch(t, 'edd-screen-');
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify(harness()));
  const inspect = (input) => checkStages(kit, [{ case: FAILURE }, { case: SUCCESS }], input,
    localCatalog(kit, { hashes: false }), { status: 'available', services: {} });
  const result = inspect(journey());
  assert.equal(result.cloud.status, 'checked');
  assert.deepEqual(result.live_browser, { access: 'unverified', hosted: 'requires_session' });
  assert.equal(inspect({ ...journey(), instruction: '{{subject}}' }).cloud.status, 'blocked');
  assert.equal(inspect({ ...journey(), services: ['missing'] }).cloud.status, 'blocked');
  writeFileSync(path.join(kit, 'harness.json'), JSON.stringify(harness(origin, { credentials: ['KEY'] })));
  assert.equal(inspect(journey()).cloud.status, 'blocked');
});

test('a screen without stand-ins uses only read-only mounts in a network-disabled main', (t) => {
  const task = scratch(t, 'edd-screen-');
  const file = path.join(task, 'environment/docker-compose.yaml');
  mkdirSync(path.dirname(file));
  const sealed = 'services:\n  main: { build: ., network_mode: none }\n';
  writeFileSync(file, sealed);
  assert.deepEqual(stageInstaBox(task), {});
  assert.equal(parse(readFileSync(file, 'utf8')).services.main.volumes, undefined);
  assert.deepEqual(stageInstaBox(task, { screen: true }), {});
  const main = parse(readFileSync(file, 'utf8')).services.main;
  assert.equal(main.network_mode, 'none');
  assert.deepEqual(main.volumes, ['./.edd-receipts:/evidence/services:ro', './.edd-bus:/opt/edd-bus:ro']);
  writeFileSync(file, sealed.replace('none', 'host'));
  assert.throws(() => stageInstaBox(task, { screen: true }), /disable public networking/);
  // Untrusted package fields cannot activate a browser on an ordinary job.
  const call = hostedCall({ id: 'case', directory: task, hosts: {}, browserOrigin: origin, browser_origin: origin },
    task, task, { desktop: true, timeout: 10 }, 1);
  assert.equal(Object.hasOwn(JSON.parse(call.command.at(-1)), 'browser_origin'), false);
});

// Intercept both the Python client and the process pool. No runner profile,
// host account, browser, network or real upload is involved.
function fakeRunner(t) {
  for (const [key, value] of Object.entries({ GENESIS_EDD_RUNNER_URL: 'https://runner.invalid', GENESIS_EDD_RUNNER_TOKEN: 'fake-ticket' })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const provider = { calls: [], status: 'login_required' };
  const spawn = childProcess.spawnSync;
  const json = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const mock = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (args.some((word) => word.endsWith('/hosted_client.py'))) {
      if (args.at(-1) === '--cloud-status') return spawn(command, args, options);
      if (args.at(-1) === '--catalog') {
        provider.calls.push('catalog');
        return json({ version: 1, services: { unused: { kind: 'twin', routes_sha256: 'a'.repeat(64), interfaces: ['http'],
          routes: ['GET /books'], operations: [], collections: [], evidence: [], events: [], compatible_client_routes_sha256: [] } } });
      }
      assert.deepEqual(args.slice(-2), ['--browser', 'status']);
      assert.deepEqual(JSON.parse(options.input), { origin });
      provider.calls.push('status');
      return json({ status: provider.status, origin, request: 'a'.repeat(32), expires_at: Math.ceil(Date.now() / 1000) + 60, unexpected: 'private-state' });
    }
    if (args[0]?.endsWith('/pool.mjs')) {
      const { children } = JSON.parse(options.input);
      assert.equal(children.length, 1);
      const [job] = children;
      provider.calls.push('job');
      assert.deepEqual(job.env, {});
      assert.doesNotMatch(options.input, /fake-ticket|private-state/);
      const payload = JSON.parse(job.command.at(-1));
      assert.equal(payload.browser_origin, origin);
      assert.equal(payload.desktop, true);
      const main = parse(readFileSync(path.join(job.command[3], 'environment/docker-compose.yaml'), 'utf8')).services.main;
      assert.equal(main.network_mode, 'none');
      assert.ok(main.volumes.includes('./.edd-bus:/opt/edd-bus:ro'));
      const status = provider.publish?.(job.command[5], Number(job.command[6])) ?? 1;
      return json([{ started: true, status }]);
    }
    return spawn(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return provider;
}

function connectedProject(t) {
  const { repo, root, runs } = readyProject(t, { check: false });
  const provider = fakeRunner(t);
  const folder = path.join(root, 'evals', SUCCESS);
  const instruction = readFileSync(path.join(folder, 'instruction.md'), 'utf8').trim();
  const compose = path.join(folder, 'environment/docker-compose.yaml');
  const original = 'services:\n  main:\n    build: .\n    network_mode: none\n';
  writeFileSync(compose, original);
  writeFileSync(path.join(kitDirectory(repo), 'harness.json'), JSON.stringify(harness()));
  editChecks(repo, SUCCESS, (checks) => {
    checks.journey_case = { ...journey(), instruction };
    checks.dependencies = [{ name: 'browser:library ' + origin, mode: 'live', access }];
  });
  const run = (changes) => startRun(repo, CHANGE, { env: 'instabox', trial: true, case: [SUCCESS],
    browserOrigin: origin, ...APPROVAL, ...changes });
  return { repo, runs, provider, run, folder, compose, original };
}

test('only the approved single case can query a saved session and send its origin to the job', (t) => {
  const { runs, provider, run, compose, original } = connectedProject(t);
  assert.throws(() => run({ approvedBy: undefined, ref: undefined }), refused('cost_unapproved'));
  for (const changes of [{ browserOrigin: undefined }, { browserOrigin: 'https://other.example' }, { browserOrigin: null },
    { case: [FAILURE] }, { case: [SUCCESS, FAILURE] }, { case: [] }]) {
    assert.throws(() => run(changes), refused('capability_unavailable'));
  }
  for (const env of ['daytona', 'docker']) {
    assert.throws(() => run({ env }), /--browser-origin/);
    assert.throws(() => run({ env, browserOrigin: undefined }), refused('live_browser_unreachable'));
  }
  writeFileSync(compose, original + '    environment:\n      EXTRA: "${HOST_KEY}"\n');
  assert.throws(() => run({ yes: true }), refused('instabox_host_variable'));
  writeFileSync(compose, original);
  assert.deepEqual(provider.calls, []);
  assert.throws(() => run(), (error) => {
    refused('browser_login_required')(error);
    const [gap] = error.gaps;
    assert.equal(gap.origin, origin);
    assert.equal(gap.simulation_fallback, false);
    assert.equal(gap.candidate_access, 'unverified');
    assert.ok(gap.owner_steps[0].includes('browser connect --origin ' + origin));
    assert.match(gap.owner_steps[1], /recording off/);
    assert.match(gap.owner_steps.at(-1), /actual worker context/);
    return true;
  });
  provider.status = 'unavailable';
  assert.throws(() => run(), (error) => {
    refused('browser_unavailable')(error);
    assert.equal(error.gaps[0].simulation_fallback, false);
    assert.equal(error.gaps[0].owner_steps, undefined);
    return true;
  });
  assert.deepEqual(provider.calls, ['status', 'status']);
  assert.deepEqual(runIds(runs), []);
  provider.status = 'saved';
  const result = run();
  assert.deepEqual(provider.calls, ['status', 'status', 'status', 'catalog', 'job', 'status']);
  assert.equal(result.browser_recovery, undefined);
  assert.equal(result.execution_status, 'error');
  assert.doesNotMatch(JSON.stringify(result), /private-state|fake-ticket/);
  assert.equal(readFileSync(compose, 'utf8'), original);
});

test('a pending sign-in blocks upload and points back to the existing tab', (t) => {
  const { runs, provider, run } = connectedProject(t);
  provider.status = 'awaiting_owner';
  assert.throws(() => run(), (error) => {
    refused('browser_awaiting_owner')(error);
    const [gap] = error.gaps;
    assert.match(gap.message, /existing tab/);
    assert.match(gap.owner_steps.join(' '), /Finish sign-in/);
    assert.doesNotMatch(JSON.stringify(gap), /browser connect|browser save|--consent/);
    return true;
  });
  assert.deepEqual(provider.calls, ['status']);
  assert.deepEqual(runIds(runs), []);
});

for (const status of ['login_required', 'awaiting_owner', 'unavailable']) {
  test('after a worker error, recheck ' + status + ' without retrying or inferring why it failed', (t) => {
    const { repo, run, provider } = connectedProject(t);
    provider.status = 'saved';
    provider.publish = () => {
      provider.status = status;
      return 1;
    };
    const result = run();
    assert.deepEqual(provider.calls, ['status', 'catalog', 'job', 'status']);
    assert.equal(result.execution_status, 'error');
    assert.doesNotMatch(JSON.stringify(result), /private-state|fake-ticket/);
    const recovery = result.browser_recovery;
    assert.deepEqual(showRun(repo, CHANGE, { run: result.run_id }).run.browser_recovery, recovery);
    if (status === 'unavailable') return assert.equal(recovery, undefined);
    assert.equal(recovery.code, 'browser_' + status);
    if (status === 'awaiting_owner') assert.doesNotMatch(JSON.stringify(recovery), /browser connect|browser save|--consent/);
    assert.equal(recovery.origin, origin);
    assert.equal(recovery.checked, 'after_error');
    assert.equal(recovery.candidate_access, 'unverified');
    assert.equal(recovery.automatic_retry, false);
    assert.equal(recovery.simulation_fallback, false);
    assert.match(recovery.owner_steps[1], /recording off/);
    assert.ok(result.warnings.some((w) => w.includes('cause of the run error is unconfirmed')));
  });
}

// Publish the same per-attempt layout as the client. Leave an unrelated but
// fully measured VM movie in place to catch accidental fallbacks.
function recordedBrowser(t) {
  const { repo, run, provider, folder } = connectedProject(t);
  const { checks } = JSON.parse(readFileSync(path.join(folder, 'tests/checks.json'), 'utf8'));
  const results = checks.map(({ id }) => ({ id, result: 'pass', evidence: 'Recorded by the fixture.' }));
  provider.status = 'saved';
  return { repo, record: (...plans) => {
    provider.publish = (logs, attempts) => {
      assert.equal(attempts, plans.length);
      for (const [i, plan] of plans.entries()) {
        const trial = 'trial-' + (i + 1);
        const attempt = path.join(logs, 'attempt-' + (i + 1));
        mkdirSync(attempt);
        const vm = plan.failed ? attempt : path.join(logs, 'harbor', trial, 'agent');
        if (!plan.failed) {
          const verifier = path.join(vm, '../verifier');
          mkdirSync(vm, { recursive: true });
          mkdirSync(verifier);
          writeFileSync(path.join(vm, '../result.json'), JSON.stringify({ started_at: new Date(10000 - i * 1000).toISOString() }));
          writeFileSync(path.join(verifier, 'check-results.json'), JSON.stringify({ results }));
          writeFileSync(path.join(verifier, 'reward.json'), JSON.stringify({ reward: 1 }));
        }
        writeFileSync(path.join(vm, 'desktop.mp4'), movie);
        writeFileSync(path.join(vm, 'desktop.json'), JSON.stringify(measurements()));
        const file = path.join(attempt, 'browser.mp4');
        if (plan.link) symlinkSync(path.join(vm, 'desktop.mp4'), file);
        else if (!plan.noMovie) writeFileSync(file, plan.bytes ?? movie);
        if (!plan.noReceipt) writeFileSync(path.join(attempt, 'browser.json'),
          JSON.stringify({ ...measurements(plan.bytes), trial, ...plan.metadata }));
      }
      return plans.some((plan) => plan.failed || plan.cleanupFailed) ? 1 : 0;
    };
    return run({ result: true, attempts: plans.length });
  } };
}

test('connected reviews pair verified browser movies with Harbor results in job order, never timestamp order', (t) => {
  const { repo, record } = recordedBrowser(t);
  const run = record({}, {});
  const [result] = run.cases;
  assert.equal(result.execution.status, 'completed');
  assert.equal(result.business_verdict, 'unknown');
  assert.equal(result.pending_manual.length, 1);
  const attempts = showRun(repo, CHANGE, { run: run.run_id }).attempts[SUCCESS];
  for (const [i, trial] of result.trials.entries()) {
    assert.equal(trial.attempt, i + 1);
    const relative = 'logs/attempt-' + trial.attempt + '/browser.mp4';
    assert.equal(attempts[i].desktop_recording, relative);
    assert.ok(trial.desktop_recording.endsWith(relative));
    assert.ok(trial.trial_result.endsWith('logs/harbor/trial-' + trial.attempt + '/result.json'));
    assert.equal(trial.desktop_recording_status, 'complete');
    assert.deepEqual(trial.desktop_metadata, measurements());
  }
});

test('connected reviews reject mismatched, missing or invalid browser evidence despite a valid VM recording', (t) => {
  const { record } = recordedBrowser(t);
  for (const [plan, reason] of [
    [{ noMovie: true }, /Expected one browser/], [{ noReceipt: true }, /receipt/],
    [{ link: true }, /Invalid/], [{ metadata: { trial: 'wrong' } }, /unique Harbor/],
    [{ metadata: { sha256: '0'.repeat(64) } }, /checksum/], [{ bytes: Buffer.from('bad') }, /MP4/],
    [{ metadata: { interrupted: true } }, /complete/], [{ metadata: { capture_seconds: 4 } }, /duration/],
    [{ metadata: { black_display: true } }, /black/],
  ]) {
    const [result] = record(plan).cases;
    assert.equal(result.execution.status, 'error');
    assert.equal(result.business_verdict, 'unknown');
    const [trial] = result.trials;
    assert.match(trial.desktop_recording_error, reason);
    assert.ok(Object.values(trial.results).every((value) => value === 'unknown'));
    if (trial.desktop_recording) {
      assert.ok(trial.desktop_recording.endsWith('logs/attempt-1/browser.mp4'));
      assert.equal(trial.desktop_recording_status, 'diagnostic');
    }
  }
  for (const trial of record({}, { metadata: { trial: 'trial-1' } }).cases[0].trials) {
    assert.match(trial.desktop_recording_error, /unique Harbor/);
    assert.equal(trial.desktop_recording, undefined);
  }
});

test('an interrupted private browser retains its diagnostic recording without attaching it to another trial', (t) => {
  const { record } = recordedBrowser(t);
  const [complete, missing] = record({}, { failed: true, metadata: { interrupted: true, trial: undefined } }).cases[0].trials;
  assert.equal(missing.trial_result, null);
  assert.ok(missing.desktop_recording.endsWith('logs/attempt-2/browser.mp4'));
  assert.equal(missing.desktop_recording_status, 'diagnostic');
  assert.ok(complete.trial_result.endsWith('logs/harbor/trial-1/result.json'));
  assert.equal(complete.desktop_recording_status, 'complete');
});

test('a client error after publishing a connected result leaves only diagnostic evidence for that attempt', (t) => {
  const { record } = recordedBrowser(t);
  const [result] = record({}, { cleanupFailed: true }).cases;
  assert.equal(result.execution.status, 'error');
  assert.equal(result.business_verdict, 'unknown');
  const [first, last] = result.trials;
  assert.equal(first.desktop_recording_status, 'complete');
  assert.equal(first.status, 'completed');
  assert.match(last.desktop_recording_error, /cleanup/);
  assert.equal(last.desktop_recording_status, 'diagnostic');
  assert.ok(last.desktop_recording.endsWith('logs/attempt-2/browser.mp4'));
  assert.equal(last.status, 'error');
  assert.ok(Object.values(last.results).every((value) => value === 'unknown'));
});
