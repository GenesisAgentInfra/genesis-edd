import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initProject, projectRoot, ROOT } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { CHANGE, SPECS, writeSpec } from './helpers/edd.js';

function setup(t, site = '') {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-inspect-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example.trimEnd() + (site ? `\n- **EVIDENCE** human browser ${site}\n` : '\n- **EVIDENCE** reply\n'));
  const spec = exportSpec(repo, CHANGE);
  const dir = path.join(repo, '.genesis/edd', CHANGE);
  const file = path.join(dir, 'design.json');
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(kit, { recursive: true });
  const harness = path.join(kit, 'harness.json');
  writeFileSync(harness, '{}');
  function cli(action, ...flags) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'eval', action, CHANGE, '--repo', repo, ...flags],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: repo, GENESIS_EDD_SKIP_MAP: '1' } });
    assert.ok(!r.error, String(r.error));
    return { code: r.status, ...JSON.parse(r.stdout || r.stderr) };
  }
  const brief = cli('design');
  assert.equal(brief.spec, spec.id, JSON.stringify(brief).slice(0, 260));
  const origin = 'https://news.example';
  const replay = site === 'web-replay';
  const needs = site ? [{ service: site, interface: 'browser', route: 'GET /reports', ...(replay ? {} : { origin }) }] : [];
  writeFileSync(path.join(repo, 'case.json'), JSON.stringify({ instruction: 'Check the submission', desktop: !!site,
    world: 'Submission failed', expected: 'Report failure', services: replay ? [site] : [],
    stages: [{ covers: [brief.success_path[0].id], record: 1, needs }] }));
  const save = () => cli('design', '--case-file', 'case.json', '--write');
  return { cli, save, file, dir, harness, origin, repo };
}

test('environment asks for the backend once and inspects only the selected bindings', (t) => {
  const { cli, save, file, dir } = setup(t);
  assert.equal(cli('environment').code === 0, false);
  assert.equal(save().status, 'design');
  const bytes = readFileSync(file);
  const choice = cli('environment');
  assert.equal(choice.status, 'selection_required');
  assert.equal(choice.browser_guide, undefined);
  assert.deepEqual(choice.choice.options.map((v) => v.env), ['docker', 'instabox']);
  assert.ok(choice.choice.options.every((v) => v.command[1] === 'environment'));
  const result = cli('environment', '--env', 'docker');
  assert.equal(result.status, 'bindings_checked', JSON.stringify(result));
  assert.equal(result.executable, false);
  assert.equal(result.evidence.proof, 'unchecked');
  for (const key of ['unsupported_inputs', 'browser_selections', 'effect_evidence']) {
    assert.ok(!Object.hasOwn(result.observations, key));
  }
  assert.equal(cli('environment', '--env', 'instabox').status, 'environment_pending');
  assert.equal(cli('environment', '--env', 'automatic').status, undefined);
  assert.deepEqual(readFileSync(file), bytes);
  for (const name of ['evals','checks','runs','confirmed.json']) assert.ok(!existsSync(path.join(dir, name)));
});

test('same design sees a newly declared site but cannot certify login or a sealed browser', (t) => {
  const { cli, save, file, harness, origin } = setup(t, 'news');
  assert.equal(save().status, 'environment_pending');
  const check = () => cli('environment', '--env', 'docker');
  const missing = check();
  assert.equal(missing.browser[0].binding, 'missing');
  assert.deepEqual(missing.browser_guide.reasons.map((r) => r.code), ['missing_binding', 'unsupported_transport']);
  assert.equal(missing.browser_guide.owner_steps, undefined);
  writeFileSync(harness, JSON.stringify({ live_browser: { news: { origin, access: { via: 'test_account', side_effects: 'none' } } } }));
  const result = check();
  assert.equal(result.status, 'environment_pending');
  assert.equal(result.browser[0].binding, 'declared');
  assert.deepEqual(result.browser_guide.reasons.map((r) => r.code), ['unsupported_transport']);
  assert.equal(result.browser_guide.owner_steps, undefined);
  assert.equal(result.browser[0].access, 'unverified');
  assert.equal(result.executable, false);
  const input = JSON.parse(readFileSync(file, 'utf8'));
  input.spec = 'sha256:' + '0'.repeat(64);
  writeFileSync(file, JSON.stringify(input));
  assert.match(check().error, /different Spec/);
  writeFileSync(file, JSON.stringify(input.journey_case));
  assert.match(check().error, /versioned/);
  rmSync(file);
  symlinkSync(harness, file);
  assert.match(check().error, /symlink/);
});

test('Web Replay requires an explicit offline browser dependency and both pins', (t) => {
  const { cli, save, origin } = setup(t, 'web-replay');
  save();
  const choice = cli('environment');
  assert.equal(choice.status, 'selection_required');
  assert.equal(choice.web_replay.status, 'snapshot_required');
  for (const flags of [[], ['--origin', origin], ['--replay', '0'.repeat(64)]]) {
    const result = cli('environment', '--env', 'docker', ...flags);
    assert.equal(result.status, 'environment_pending');
    assert.ok(result.gaps.some((g) => g.service === 'web-replay' && /--replay.*--origin/.test(g.reason)));
    assert.equal(result.web_replay.candidate_access, 'unverified');
    assert.equal(result.web_replay.live, false);
    assert.equal(result.executable, false);
  }
});

test('replay flags cannot replace live visits or add a browser to another design', (t) => {
  for (const site of ['news', '']) {
    const { cli, save, file, origin } = setup(t, site);
    save();
    const bytes = readFileSync(file);
    for (const flags of [['--replay', '0'.repeat(64), '--origin', origin], ['--cache', 'unused']]) {
      const refused = cli('environment', '--env', 'docker', ...flags);
      assert.match(refused.error, /web-replay.*browser/);
      assert.equal(refused.web_replay, undefined);
    }
    assert.deepEqual(readFileSync(file), bytes);
  }
});

for (const index of ['/', '/start']) test(`a two-page replay starting at ${index} is checked offline without claiming access or changing the design`, (t) => {
  const { cli, save, file, repo, origin } = setup(t, 'web-replay');
  save();
  const source = path.join(repo, 'source.json');
  writeFileSync(source, JSON.stringify({ origin, pages: [
    { path: index, html: '<a href="/reports">View reports</a>' },
    { path: '/reports', html: '<main>Visible only in the snapshot</main>' },
  ] }));
  const capture = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'replay', 'capture',
    '--approved', '--input', source, '--cache', path.join(repo, 'cache')], {
    encoding: 'utf8', env: { PATH: process.env.PATH, HOME: repo, GENESIS_EDD_SKIP_MAP: '1' },
  });
  assert.equal(capture.status, 0, capture.stderr || capture.stdout);
  const { digest } = JSON.parse(capture.stdout);
  const pins = ['--replay', digest, '--origin', origin, '--cache', 'cache'];
  assert.equal(cli('environment', ...pins).web_replay.status, 'snapshot_required');
  const raw = path.join(repo, 'case.json');
  writeFileSync(raw, JSON.stringify({ ...JSON.parse(readFileSync(raw)), web_replay: { origin, digest } }));
  assert.equal(save().dependencies[0].mode, 'frozen');
  const before = readFileSync(file);
  const selection = cli('environment', ...pins);
  assert.equal(selection.status, 'selection_required');
  for (const { command } of selection.choice.options) {
    for (const flag of ['--origin', '--replay', '--cache']) {
      assert.equal(command[command.indexOf(flag) + 1], pins[pins.indexOf(flag) + 1]);
    }
  }
  assert.equal(cli('environment', '--env', 'docker', '--cache', 'cache').status, 'bindings_checked');
  const result = cli('environment', ...pins);
  assert.equal(result.env, 'docker');
  assert.equal(result.status, 'bindings_checked', JSON.stringify(result));
  assert.equal(result.executable, false);
  assert.deepEqual(result.browser, []);
  const { entry_notice: notice, ...summary } = result.web_replay;
  if (index === '/') assert.equal(notice, undefined);
  else assert.match(notice, /GET \/ returns 404.*starting path/);
  assert.deepEqual(summary, { status: 'snapshot_checked', digest, origin, pages: 2,
    candidate_access: 'unverified', live: false });
  assert.doesNotMatch(JSON.stringify(result), /Visible only|View reports|<main>/);
  assert.deepEqual(readFileSync(file), before);
  const wrongOrigin = cli('environment', '--env', 'docker', '--replay', digest, '--origin', 'https://other.example', '--cache', 'cache');
  assert.ok(wrongOrigin.error);
  const input = path.join(repo, 'case.json');
  const journey = JSON.parse(readFileSync(input, 'utf8'));
  journey.stages[0].needs[0].route = 'GET /uncaptured';
  writeFileSync(input, JSON.stringify(journey));
  save();
  const missing = cli('environment', '--env', 'docker', ...pins);
  assert.equal(missing.status, 'environment_pending');
  assert.equal(missing.web_replay.status, 'pages_missing');
  assert.ok(missing.gaps.some((gap) => gap.service === 'web-replay' && /absent/.test(gap.reason)));
});

test('unknown subjects survive design and never become literal caller input or instructions for a run', (t) => {
  const { cli, file, dir } = setup(t);
  const input = path.resolve(dir, '../../../case.json');
  const data = JSON.parse(readFileSync(input, 'utf8'));
  data.instruction = '{"item":"\\u007b\\u007bselected_id}}","url":"https://books.example/{{ slug }}","also":"{{selected_id}}"}';
  data.expected = 'Do not forward a template like {{literal}} to the user.';
  writeFileSync(input, JSON.stringify(data));
  const design = cli('design', '--case-file', input, '--write');
  assert.equal(design.status, 'environment_pending');
  assert.deepEqual(design.environment.gaps.map((v) => v.slot), ['selected_id', 'slug']);
  const report = cli('environment', '--env', 'docker');
  assert.deepEqual(report.gaps.map((v) => v.slot), ['selected_id', 'slug']);
  assert.deepEqual(report.observations.unsupported_inputs, [{ slot: 'slug', location: 'input', record: 1 }]);
  assert.ok(!JSON.stringify(report.observations).includes('books.example'));
  for (const name of [file, input]) {
    const rejected = cli('new', '--journey', '--case-file', name);
    assert.equal(rejected.code, 'CAPABILITY_UNAVAILABLE');
    assert.ok(!existsSync(path.join(dir, 'evals')));
  }
  data.instruction = '{"item":"A-1"}';
  writeFileSync(input, JSON.stringify(data));
  assert.equal(cli('design', '--case-file', input).status, 'design');
});

test('query encoding in the lookup authoring helper preserves both keys and unresolved values', async (t) => {
  const { checkStages, designStages } = await import('../src/capabilities.js');
  const { localCatalog } = await import('../src/catalog.js');
  const kit = mkdtempSync(path.join(os.tmpdir(), 'encoded-selection-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  mkdirSync(path.join(kit, 'standins'));
  writeFileSync(path.join(kit, 'standins', 'books.json'), JSON.stringify({ routes: [{ path: '/search' }] }));
  const target = '/search?' + new URLSearchParams({ '{{filter}}': '{{selected_id}}' });
  const scenario = [{ case: 'library-s1', evidence: ['books'] }];
  const journey = { instruction: 'Find the book', services: ['books'],
    stages: [{ covers: ['library-s1'], record: 1, needs: [{ service: 'books', route: 'GET /search' }] }],
    lookups: [{ service: 'books', method: 'GET', target }] };
  const expected = ['filter', 'selected_id'];
  assert.deepEqual(designStages(kit, scenario, journey).environment.gaps.map((v) => v.slot), expected);
  const strict = checkStages(kit, scenario, journey, localCatalog(kit), null);
  assert.equal(strict.status, 'blocked');
  assert.deepEqual(strict.gaps.map((v) => v.slot), expected);
});

test('observation review keeps triggers separate from effects and discloses missing evidence targets', async () => {
  const { observationReview } = await import('../src/eval-environment.js');
  const plan = [
    { scenario: 'list', line: 1, record: 1, proposed: true, source: 'reply', reply_fields: [] },
    { scenario: 'list', line: 2, record: 1, proposed: true, source: 'reply', reply_fields: ['books'] },
    { scenario: 'compare', line: 1, record: 2, source: 'desktop', desktop: true, outstanding: 'manual_review', targets: [] },
    { scenario: 'stock', line: 1, record: 3, source: null },
  ];
  const journey = { stages: [{ record: 2, needs: [{ service: 'warehouse', evidence: 'requests' }],
    handoff: { service: 'inventory', record: 3, required: true, where: { user: 'private' } } },
  { record: 3, needs: [{ service: 'inventory', evidence: 'state' }, { service: 'inventory', evidence: 'requests' }] }] };
  const report = observationReview({ evidence_plan: plan, journey_case: journey });
  assert.deepEqual(report.handoffs, [{ trigger_record: 2, effect_record: 3, service: 'inventory', required: true }]);
  assert.deepEqual(report.requests_without_state, ['warehouse']);
  assert.deepEqual(report.missing_targets.map((item) => item.needs), ['reply_fields', 'desktop_target', 'evidence_source']);
  assert.deepEqual([report.outcomes, report.proposals, report.manual_review, report.rules_unproved], [4, 2, 1, 3]);
  assert.ok(!JSON.stringify(report).includes('private'));
});

test('observation review groups independent browser selections and reports unsupported uses without caller data', async () => {
  const { observationReview } = await import('../src/eval-environment.js');
  const from = { record: 1, channel: 'browser', source: 'catalog', action: 'GET /private-search' };
  const use = (slot, record, origin = from) => ({
    slot, record, status: 'observation_required', path: ['private-input'], from: origin,
  });
  const design = { evidence_plan: [], journey_case: { stages: [], instruction: 'private' }, input_plan: [
    use('item', 2), use('title', 2), use('item', 3),
    use('vendor', 3, { ...from, action: 'GET /private-vendors' }),
    use('receipt', 4, { ...from, channel: 'service' }),
    { slot: 'ticket', record: 3, from: 'initial', status: 'initial_required' },
    { slot: 'item', location: 'lookups', status: 'unsupported' },
    { slot: 'item', location: 'stages', status: 'unsupported' },
    { slot: 'title', location: 'receipts', status: 'unsupported' },
  ] };
  const before = structuredClone(design);
  const report = observationReview(design);
  assert.deepEqual(report.unsupported_inputs, [
    { slot: 'item', location: 'lookups' }, { slot: 'item', location: 'stages' },
    { slot: 'title', location: 'receipts' },
  ]);
  assert.deepEqual(report.browser_selections.map(({ needs, ...selection }) => selection), [
    { record: 1, service: 'catalog', fields: ['item', 'title'], used_by: [2, 3] },
    { record: 1, service: 'catalog', fields: ['vendor'], used_by: [3] },
  ]);
  assert.match(report.browser_selections[0].needs, /page request alone cannot establish selection/);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.deepEqual(design, before);
});

test('effect evidence is scoped to its service and invocation even when the trigger already declares state', async () => {
  const { observationReview } = await import('../src/eval-environment.js');
  const state = { service: 'inventory', evidence: 'state' };
  const effect = { record: 3, needs: [
    { service: 'inventory', route: 'POST /private', evidence: 'requests' },
    { service: 'catalog', evidence: 'state' }, { ...state, interface: 'browser' },
  ] };
  const journey = { stages: [
    { record: 2, event: { service: 'reviews' }, needs: [state],
      handoff: { service: 'inventory', record: 3, method: 'POST', path: '/private', required: true } },
    effect, { record: 4, needs: [state] },
  ] };
  const review = () => observationReview({ evidence_plan: [], journey_case: journey });
  const report = review();
  assert.deepEqual(report.requests_without_state, []);
  const [{ warning, needs, ...summary }] = report.effect_evidence;
  assert.deepEqual(summary, { trigger_service: 'reviews', trigger_record: 2, effect_record: 3,
    service: 'inventory', declared: ['requests'] });
  assert.match(needs, /effect record/);
  assert.match(warning, /Only requests/);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  effect.needs.push(state);
  const [both] = review().effect_evidence;
  assert.deepEqual(both.declared, ['requests', 'state']);
  assert.ok(!Object.hasOwn(both, 'warning'));
  effect.needs[0].route = 'POST /another';
  assert.deepEqual(review().effect_evidence[0].declared, ['state']);
});
