import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { initProject, projectRoot, readJSON, ROOT } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { CHANGE, SPECS, writeSpec } from './helpers/edd.js';
import { FAILURE, SUCCESS, scratch } from './helpers/run.js';

const origin = 'https://books.example';
const source = { record: 1, channel: 'browser', source: 'reports', action: 'GET /reports' };
const binding = { record: 2, path: ['report'], field: 'title', type: 'string', from: source };

function project(t) {
  const repo = projectRoot(scratch(t, 'edd-connected-'));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.two.replace('数量为零\n', '数量为零\n- **EVIDENCE** human browser reports\n'));
  exportSpec(repo, CHANGE);
  const root = path.join(repo, '.genesis/edd', CHANGE);
  const file = path.join(root, 'design.json');
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  const harness = path.join(kit, 'harness.json');
  writeFileSync(harness, JSON.stringify({ stdin_mode: 'lines', browser_transport: 'genesis-screen-v1',
    live_browser: { reports: { origin, access: { via: 'test_account', side_effects: 'none' } } } }));
  const input = {
    instruction: '{"task":"Check reports"}\n{"report":"{{title}}"}', world: 'Two reports', expected: 'Report notification status',
    desktop: true, services: [], stages: [
      { record: 1, covers: [FAILURE], needs: [{ service: 'reports', interface: 'browser', origin, route: source.action }] },
      { record: 2, covers: [SUCCESS], needs: [] },
    ],
    input_bindings: [binding],
    evidence_proposals: [{ scenario: SUCCESS, line: 1, source: 'reply', reply_fields: ['count'], observe: 'Check count' }],
  };
  // No simulated service is selected. Stub its unused route digests here.
  // catalog-cache.test.js exercises the actual Python fingerprints.
  const bin = scratch(t, 'edd-design-client-');
  const log = path.join(bin, 'requests');
  writeFileSync(path.join(bin, 'python3'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
// Local preflight is not a request to the browser or catalog provider.
if (args.at(-1) === '--cloud-status') {
  console.log(JSON.stringify({ status: 'authenticated', url: process.env.GENESIS_EDD_RUNNER_URL }));
  process.exit(0);
}
if (args[2] === '-c') {
  const { createHash } = require('node:crypto');
  const rows = JSON.parse(fs.readFileSync(0, 'utf8'));
  console.log(JSON.stringify(rows.map((row) => createHash('sha256').update(JSON.stringify(JSON.parse(row).routes)).digest('hex'))));
  process.exit(0);
}
fs.appendFileSync(process.env.PATH + '/requests', args.at(-1) + '\\n');
if (args.at(-1) === '--catalog') {
  console.log(JSON.stringify({ version: 1, services: { other: { kind: 'twin', routes_sha256: 'a'.repeat(64),
    interfaces: ['http'], routes: ['GET /'], collections: [], operations: [], events: [], evidence: [], compatible_client_routes_sha256: [] } } }));
} else if (args.slice(-2).join(' ') === '--browser status') {
  console.log(JSON.stringify({ origin: '${origin}', status: process.env.PROFILE, request: 'a'.repeat(32), expires_at: Math.floor(Date.now()/1000)+60 }));
} else process.exit(2);
`, { mode: 0o755 });
  const env = { PATH: bin, HOME: repo, GENESIS_EDD_SKIP_MAP: '1',
    GENESIS_EDD_RUNNER_URL: 'https://runner.invalid', GENESIS_EDD_RUNNER_TOKEN: 'fake-ticket', PROFILE: 'saved' };
  function command(group, action, ...args) {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), group, action, CHANGE, '--repo', repo, ...args],
      { encoding: 'utf8', env });
    assert.doesNotMatch(result.stdout + result.stderr, /fake-ticket|PRIVATE/);
    return { exit: result.status, ...JSON.parse(result.stdout || result.stderr) };
  }
  const cli = (...args) => command('eval', ...args);
  function save() {
    writeFileSync(path.join(repo, 'case.json'), JSON.stringify(input));
    return cli('design', '--case-file', 'case.json', '--write');
  }
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { cli, command, input, root, save, file, harness, calls, env };
}

test('a saved input plan remains advisory and is recomputed for both design and package reads', (t) => {
  const { cli, command, input, root, save, file, calls } = project(t);
  const brief = cli('design');
  assert.match(brief.case_format.input_bindings, /record, path, field/);
  assert.equal(brief.live_browser_pages[0].hosted, 'requires_session');
  for (const args of [[], ['--env', 'docker']]) {
    const result = command('run', 'start', '--browser-origin', 'https://PRIVATE@books.example', ...args);
    assert.match(result.error, /--env instabox/);
    assert.equal(result.exit, 1);
  }
  const design = save();
  assert.equal(design.exit, 0, JSON.stringify(design));
  assert.equal(design.executable, false);
  assert.equal(design.status, 'environment_pending');
  assert.deepEqual(design.input_bindings, [binding]);
  assert.deepEqual(design.evidence_proposals, input.evidence_proposals);
  assert.equal(design.journey_case.input_bindings, undefined);
  assert.equal(design.input_plan[0].status, 'observation_required');
  assert.equal(design.dependencies[0].hosted, 'requires_session');
  const submit = (name) => cli('new', '--journey', '--case-file', name);
  assert.match(submit('case.json').error, /eval design/);
  assert.equal(submit(file).code, 'CAPABILITY_UNAVAILABLE');
  const saved = readJSON(file);
  writeFileSync(file, JSON.stringify({ ...saved, input_plan: [{ status: 'ready', value: 'PRIVATE' }], environment: { gaps: [] } }));
  assert.deepEqual(cli('design', '--case-file', file).input_plan, design.input_plan);
  assert.equal(submit(file).code, 'CAPABILITY_UNAVAILABLE');
  const invalid = { ...binding, from: { ...source, channel: 'service' } };
  writeFileSync(file, JSON.stringify({ ...saved, input_bindings: [invalid] }));
  for (const rejected of [cli('design', '--case-file', file), cli('environment'), submit(file)]) {
    assert.equal(rejected.exit, 1);
    assert.match(rejected.error, /input_bindings/);
  }
  assert.deepEqual(calls(), []);
  assert.ok(!existsSync(path.join(root, 'evals')));
});

test('only an explicit hosted inspection reads session status, which cannot clear an unresolved slot or prove access', (t) => {
  const { cli, input, root, save, file, harness, calls, env } = project(t);
  const design = save();
  const hosted = () => cli('environment', '--env', 'instabox');
  const choice = cli('environment');
  assert.deepEqual(choice.input_plan, design.input_plan);
  assert.equal(choice.browser_guide.status, 'selection_required');
  assert.equal(choice.browser_guide.owner_steps, undefined);
  const local = cli('environment', '--env', 'docker');
  assert.equal(local.status, 'environment_pending');
  assert.equal(local.browser_guide.status, 'unsupported');
  assert.equal(local.browser_guide.owner_steps, undefined);
  assert.deepEqual(calls(), []);
  const pending = hosted();
  assert.equal(pending.browser[0].profile, 'saved');
  assert.equal(pending.browser_guide.status, 'recheck_at_run');
  assert.equal(pending.status, 'environment_pending');
  assert.equal(pending.exit, 1);
  assert.equal(pending.gaps[0].slot, 'title');
  assert.deepEqual(calls(), ['status', '--catalog']);
  input.instruction = '{"task":"Check reports"}\n{"task":"Summarize"}';
  delete input.input_bindings;
  assert.deepEqual(save().input_plan, []);
  const before = readFileSync(file);
  env.PROFILE = 'unavailable';
  const unavailable = hosted();
  assert.equal(unavailable.status, 'environment_pending');
  assert.equal(unavailable.browser_guide.status, 'unavailable');
  assert.equal(unavailable.browser_guide.owner_steps, undefined);
  env.PROFILE = 'login_required';
  const missing = hosted();
  assert.equal(missing.status, 'environment_pending');
  assert.equal(missing.browser_guide.status, 'login_required');
  assert.equal(missing.browser_guide.origin, origin);
  const [connect, signIn, saveProfile, abort, check, repeat] = missing.browser_guide.owner_steps;
  assert.ok(connect.includes('edd browser connect --origin ' + origin + ' --consent'));
  assert.match(signIn, /private sign-in desktop/);
  assert.match(signIn, /Finish sign-in/);
  assert.match(saveProfile, /legacy/);
  assert.ok(saveProfile.includes('edd browser save --origin ' + origin + ' --request ID --consent'));
  assert.ok(abort.includes('edd browser abort --origin ' + origin + ' --request ID'));
  assert.ok(check.includes('edd browser status --origin ' + origin));
  assert.match(repeat, /separate authorization/);
  assert.equal(missing.browser_guide.candidate_access, 'unverified');
  env.PROFILE = 'awaiting_owner';
  const waiting = hosted();
  assert.equal(waiting.status, 'environment_pending');
  assert.equal(waiting.browser_guide.status, 'awaiting_owner');
  assert.ok(waiting.gaps.some((g) => g.reason.includes('pending sign-in')));
  assert.doesNotMatch(JSON.stringify(waiting.browser_guide), /browser connect|browser save|--consent/);
  env.PROFILE = 'saved';
  const result = hosted();
  assert.equal(result.status, 'bindings_checked', JSON.stringify(result));
  assert.equal(result.executable, false);
  assert.equal(result.browser[0].transport, 'genesis-screen-v1');
  assert.equal(result.browser[0].access, 'unverified');
  assert.equal(result.evidence.proof, 'unchecked');
  assert.equal(result.browser_guide.status, 'recheck_at_run');
  assert.equal(result.browser_guide.candidate_access, 'unverified');
  assert.match(result.browser_guide.session_scope, /fresh isolated CDP context/);
  assert.match(result.browser_guide.next, /candidate used the approved screen/);
  assert.equal(result.browser_guide.owner_steps, undefined);
  assert.deepEqual(readFileSync(file), before);
  const kit = readJSON(harness);
  delete kit.browser_transport;
  writeFileSync(harness, JSON.stringify(kit));
  const legacy = hosted();
  assert.equal(legacy.status, 'environment_pending', JSON.stringify(legacy));
  assert.equal(legacy.browser[0].profile, undefined);
  assert.deepEqual(legacy.browser_guide.reasons.map((r) => r.code), ['unsupported_transport']);
  assert.equal(legacy.browser_guide.owner_steps, undefined);
  assert.deepEqual(calls(), [...Array(5).fill(['status', '--catalog']).flat(), '--catalog']);
  for (const folder of ['evals', 'checks', 'runs', 'confirmed.json']) assert.ok(!existsSync(path.join(root, folder)));
});

test('incompatible journeys explain screen scope without requesting sign-in or exposing credential names', (t) => {
  const { cli, input, save, harness, calls, env } = project(t);
  env.PROFILE = 'login_required';
  const kit = readJSON(harness);
  const page = input.stages[0].needs[0];
  const other = { ...page, origin: 'https://other.example', service: 'other' };
  kit.live_browser.other = { ...kit.live_browser.reports, origin: other.origin };
  const inspect = (reason) => {
    writeFileSync(harness, JSON.stringify(kit));
    const design = save();
    assert.equal(design.exit, 0, JSON.stringify(design));
    const result = cli('environment', '--env', 'instabox');
    assert.equal(result.status, 'environment_pending', JSON.stringify(result));
    assert.equal(result.browser_guide.status, 'unsupported');
    assert.ok(result.browser_guide.reasons.some((r) => r.code === reason), JSON.stringify(result.browser_guide));
    assert.doesNotMatch(JSON.stringify(result), /browser connect|browser save|--consent|PRIVATE/);
    assert.ok(calls().every((call) => call === '--catalog'));
  };
  input.stages[0].needs.push(other);
  inspect('multiple_origins');
  input.stages[0].needs.pop();
  kit.live_browser.reports.access.credentials = ['PRIVATE_KEY'];
  inspect('incompatible_account');
  delete kit.live_browser.reports.access.credentials;
  input.services = ['library'];
  input.stages[0].needs.push({ service: 'library', interface: 'browser', route: 'GET /index' });
  inspect('mixed_pages');
});
