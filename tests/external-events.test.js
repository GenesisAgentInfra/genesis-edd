import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkStages } from '../src/capabilities.js';
import { stageDaytonaTask } from '../src/daytona.js';
import { eddDirectory, kitDirectory, mergeParts, newEval, syncEval, validateEval } from '../src/eval.js';
import { eventProblem, eventSeed } from '../src/external-events.js';
import { hostedCompatibility, stageInstaBox } from '../src/instabox.js';
import { generateFixture, planEval } from '../src/plan.js';
import { initProject, projectRoot, readJSON, ROOT } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { CHANGE, OWN_DOCKERFILE, useFakeTools, writeSpec } from './helpers/edd.js';

const issues = '/repos/acme/webapp/issues';
const create = { service: 'github', method: 'POST', path: issues };
const notify = { ...create, path: issues + '/41/comments' };
const review = { id: 'review', delay_ms: 250, when: { ...create, body: { title: 'Report' } },
  action: { service: 'github', method: 'PATCH', path: issues + '/{response.number}',
    body: { state: 'closed', body: { $ref: 'body.title' } } } };
const event = { ...review, check: 'c1', before: [notify],
  observe: { service: 'github', method: 'GET', path: issues + '/{response.number}', at: 'state', equals: 'response.state' } };
const json = (file, value) => writeFileSync(file, JSON.stringify(value));

function assertVerified(fixture) {
  assert.equal(fixture.skipped, null);
  assert.equal(fixture.unverified, undefined);
  assert.deepEqual(fixture.unsatisfied, []);
}

test('external events bind declared routes and separate provider actions from verdicts', () => {
  const services = ['github', 'resend'];
  const valid = (rules) => eventProblem(rules, services);
  assert.equal(valid([event]), undefined);
  assert.equal(eventProblem([review], services, { provider: true }), undefined);
  assert.ok(eventProblem([event], services, { provider: true }));
  const collections = { issues: [{ number: 41 }] };
  const stale = { collections, events: [{ id: 'stale' }] };
  assert.deepEqual(eventSeed(stale, [event], 'github'), { collections, events: [review] });
  assert.deepEqual(eventSeed(stale, [event], 'resend'), { collections });

  assert.equal(valid([{ ...event, before: [{ ...notify, path: issues + '/{response.number}/comments',
    query: { key: { $ref: 'body.title' } } }, { ...notify, path: '/mcp', body: { params: { name: 'send' } } }] }]), undefined);
  assert.match(valid([{ ...event, before: [{ ...notify, query: { key: [] } }] }]), /external_events/);
  assert.match(valid([event, event]), /unique ID/);
  for (const patch of [
    { delay_ms: -1 }, { delay_ms: 0.5 }, { delay_ms: 86400001 },
    { when: { ...create, path: issues + '/{body.id}' } },
    { action: { ...review.action, method: 'GET' } },
    { action: { ...review.action, path: '/__standin/state' } },
    { action: { ...review.action, body: { value: { $ref: 'headers.authorization' } } } },
    { observe: { ...event.observe, service: 'resend' } },
    { observe: { ...event.observe, equals: 'closed' } },
    { before: [] }, { before: [{ ...notify, service: 'undeclared' }] }, { check: 'c0' },
  ]) assert.match(valid([{ ...event, ...patch }]), /external_events\[0\]/, JSON.stringify(patch));
});

function setup(t, { recorder = true } = {}) {
  const repo = projectRoot(mkdtempSync(path.join(useFakeTools(t).directory, 'project-')));
  initProject(repo, 'new', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, `---
genesis_spec: 1
revision: 1
sources:
  request:
    kind: user
    ref: "test:review"
    quote: "File the report and notify the tracker after review."
requirements:
  REQ-review:
    source: request
    state: explicit
open_questions: []
---

# Report review

## Purpose

Wait for independent review before notifying the tracker.

## ADDED Requirements

### Requirement: REQ-review Notify the tracker

The agent MUST file the report and wait for closure before posting a comment on the tracking issue.

#### Scenario: Reviewed report

- **PATH** success
- **WHEN** The caller files a report
- **THEN** The tracking issue gets one comment after the new issue is closed
- **EVIDENCE** github
`);
  exportSpec(repo, CHANGE);
  const kit = kitDirectory(repo);
  mkdirSync(path.join(kit, 'environment'), { recursive: true });
  writeFileSync(path.join(kit, 'environment/Dockerfile'), OWN_DOCKERFILE);
  json(path.join(kit, 'harness.json'), { stdin_mode: 'lines', standin_image: 'python@sha256:' + '1'.repeat(64) });
  if (recorder) cpSync(path.join(ROOT, 'skills/write-eval/assets/record.py'), path.join(kit, 'environment/record.py'));
  const task = path.join(eddDirectory(repo, CHANGE), 'evals/journey');
  const instruction = 'File the report and notify the tracker after review.';
  const bind = (rule) => {
    const caseFile = path.join(repo, 'case.json');
    json(caseFile, { instruction, world: 'Tracking issue 41 exists.', expected: 'One comment on issue 41.',
      services: ['github'], external_events: [rule], stages: [{ record: 1, covers: ['review-s1'],
        needs: [create, event.observe, notify].map(({ service, method, path }) =>
          ({ service, route: method + ' ' + path.replace('{response.number}', '{number}'), evidence: 'requests' })) }] });
    return newEval(repo, CHANGE, { journey: true, caseFile });
  };
  return { repo, kit, task, instruction, bind };
}

test('the author and reviewer see the frozen event gate without adding it to caller input or initial records', (t) => {
  const { repo, task, instruction, bind } = setup(t);
  bind(event);
  const plan = planEval(repo, CHANGE);
  assert.deepEqual(plan.errors, []);
  for (const role of ['case_author', 'reviewer', 'environment']) {
    const { brief } = plan.agents.find((agent) => agent.role === role);
    const text = readFileSync(path.join(repo, brief), 'utf8');
    const contract = text.match(/journey_case\.external_events.*\n```json\n([\s\S]*?)\n```/);
    assert.ok(contract, brief);
    assert.deepEqual(JSON.parse(contract[1]), [event]);
    assert.match(text, /observe\.at.*observe\.equals/);
    assert.match(text, /before.*including failed attempts.*succeed at least once/);
    assert.match(text, /business rule and all linked events pass/);
  }
  assert.equal(readFileSync(path.join(task, 'instruction.md'), 'utf8'), instruction + '\n');
  assert.deepEqual(readJSON(path.join(task, 'environment/standins/github.json')), { events: [review] });
});

test('planning and sync prove an external GitHub update in one invocation without scripting the update', (t) => {
  const { repo, kit, task, instruction, bind } = setup(t);
  assert.throws(() => bind({ ...event, check: 'c2' }), /selected success path/);
  assert.throws(() => bind({ ...event, action: { ...review.action, path: '/no-such-route' } }),
    { code: 'CAPABILITY_UNAVAILABLE' });
  assert.equal(existsSync(task), false);
  assert.deepEqual(bind(event).created, ['journey']);
  assert.deepEqual(planEval(repo, CHANGE).errors, []);
  const env = path.join(task, 'environment');
  const seed = path.join(env, 'standins/github.json');
  assert.deepEqual(readJSON(seed), { events: [review] });
  assert.equal(readFileSync(path.join(task, 'instruction.md'), 'utf8'), instruction + '\n');

  const collections = { issues: [{ number: 41, title: 'Tracker' }] };
  mkdirSync(path.join(task, 'parts'), { recursive: true });
  json(path.join(task, 'parts/world.json'), { seed: { github: collections } });
  json(path.join(task, 'parts/1.json'), { rules: { c1: { type: 'all', rules: [
    { type: 'effect', ...create, record: 1, count: 1, where: { 'body.title': 'Report', 'response.number': { present: true } } },
    { type: 'effect', ...notify, record: 1, count: 1, where: { 'body.body': 'Reviewed' } },
  ] } } });
  const sync = () => syncEval(repo, CHANGE);
  const result = sync();
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.merged[0].rule_problems, []);
  const [generated] = result.generated;
  assertVerified(generated);
  assert.deepEqual(readJSON(seed), { collections, events: [review] });
  const script = readFileSync(path.join(task, generated.file), 'utf8');
  assert.match(script, /issues\/\{response.number\}/);
  assert.doesNotMatch(script, /PATCH|"closed"|"number":/);

  // Run the offline packaging path on a portable copy. No provider is contacted.
  assert.deepEqual(hostedCompatibility(kit, ['github'], env), []);
  const portable = stageDaytonaTask({ id: 'journey', directory: task },
    { tree: repo, scratch: repo, harness: kit, files: [] });
  const stagedSeed = path.join(portable, 'environment/standins/github.json');
  json(stagedSeed, { collections, events: [event] });
  assert.throws(() => stageInstaBox(portable), /invalid or unsupported external events/);
  json(stagedSeed, { collections, events: [review] });
  assert.deepEqual(stageInstaBox(portable), { github: '127.0.0.2' });

  json(seed, { collections, events: [{ ...review, action: { ...review.action, body: { state: 'open' } } }] });
  assert.ok(validateEval(repo, CHANGE).gaps.some((gap) => gap.message.includes('Provider events differ')));
  assertVerified(sync().generated[0]);
  assert.deepEqual(readJSON(seed), { collections, events: [review] });
  const checksFile = path.join(task, 'tests/checks.json');
  const checks = readJSON(checksFile);
  // A manual content decision can still carry the required delivery.
  const manual = structuredClone(checks);
  const observation = manual.checks[0].rule.rules.pop();
  manual.journey[0].manual = [{ check: 'c2', then: 'Useful update', reason: 'Review text', observation }];
  json(checksFile, manual);
  const sampled = generateFixture(repo, CHANGE, task);
  assertVerified(sampled);
  const after = readJSON(checksFile);
  assert.deepEqual(after.fixtures.find((f) => f.name === 'journey').expect, { c1: 'pass' });
  assert.deepEqual(after.journey, manual.journey);
  // A different issue created on the very same route must not consume the review.
  const repeated = structuredClone(checks);
  const rules = repeated.checks[0].rule.rules;
  rules.unshift({ ...rules[0], where: { 'body.title': 'Other' } });
  json(checksFile, repeated);
  assertVerified(generateFixture(repo, CHANGE, task));

  checks.journey_case.external_events[0].observe.at = 'title';
  json(checksFile, checks);
  const failed = generateFixture(repo, CHANGE, task);
  assert.equal(failed.unverified, undefined);
  assert.deepEqual(failed.unsatisfied.map((issue) => issue.check), ['c1']);
  assert.match(failed.unsatisfied[0].reason, /No successful read/);
});

function existingJourney(t) {
  const repo = useFakeTools(t).directory;
  const task = path.join(repo, 'journey');
  mkdirSync(path.join(task, 'tests'), { recursive: true });
  mkdirSync(path.join(task, 'environment/standins'), { recursive: true });
  const seed = path.join(task, 'environment/standins/github.json');
  const collections = { issues: [{ number: 41, title: 'Tracker' }] };
  json(seed, { collections, events: [review] });
  const merge = (external_events) => {
    json(path.join(task, 'tests/checks.json'), { schema_version: '1.2', checks: [],
      journey_case: { instruction: 'File a report', world: 'A tracker exists', expected: 'Report filed',
        services: ['github'], external_events } });
    return mergeParts(repo, task);
  };
  return { merge, seed, collections, generate: () => generateFixture(repo, CHANGE, task) };
}

test('malformed events in a saved case report a merge problem and leave the provider seed untouched', (t) => {
  const { merge, seed, collections, generate } = existingJourney(t);
  for (const malformed of [{}, [null], [{ id: 'broken' }]]) {
    const result = merge(malformed);
    assert.equal(result.applied, false);
    assert.match(result.problems[0].text, /external_events/);
    assert.match(generate().skipped, /external_events/);
    assert.deepEqual(readJSON(seed), { collections, events: [review] });
  }
});

test('removing the last bound event clears its provider action and preserves the original records', (t) => {
  const { merge, seed, collections } = existingJourney(t);
  assert.equal(merge().applied, true);
  assert.deepEqual(readJSON(seed), { collections });
  assert.deepEqual(merge().written, []);
});


test('planning a clean kit installs only the recorder requested by its launcher', (t) => {
  const { repo, kit, task, bind } = setup(t, { recorder: false });
  const file = path.join(kit, 'environment/record.py');
  const module = path.join(kit, 'cli.py');
  const harness = path.join(kit, 'harness.json');
  json(harness, { ...readJSON(harness), agent: 'cli:Agent' });
  bind(event);
  writeFileSync(module, '# python3 /opt/record.py --evidence /evidence/replies\ncommand = "python3 app.py"');
  assert.equal(planEval(repo, CHANGE).recorder_installed, undefined);
  assert.equal(existsSync(file), false);
  writeFileSync(module, 'command = "python3 /opt/record.py --evidence /evidence/replies -- python3 app.py"');
  assert.ok(planEval(repo, CHANGE).recorder_installed.endsWith('/environment/record.py'));
  assert.equal(readFileSync(file, 'utf8'), readFileSync(path.join(ROOT, 'skills/write-eval/assets/record.py'), 'utf8'));
  assert.match(readFileSync(path.join(task, 'environment/docker-compose.yaml'), 'utf8'), /target: \/opt\/record\.py/);
  writeFileSync(file, '# this recorder belongs to the project');
  assert.equal(planEval(repo, CHANGE).recorder_installed, undefined);
  assert.equal(readFileSync(file, 'utf8'), '# this recorder belongs to the project');
});

test('only protected operations can opt into distinct literal path aliases', () => {
  const aliases = Array.from({ length: 8 }, (_, i) => '/alias/' + i);
  const rule = (path_aliases, path = notify.path) => ({ ...event, before: [{ ...notify, path, path_aliases }] });
  const problem = (entry) => eventProblem([entry], ['github']);
  assert.equal(problem(rule(aliases)), undefined);
  assert.deepEqual(eventSeed({}, [rule(aliases)], 'github'), { events: [review] });
  for (const key of ['when', 'action', 'observe']) {
    assert.ok(problem({ ...event, [key]: { ...event[key], path_aliases: aliases } }));
  }
  assert.ok(problem(rule(aliases, '/issues/{response.number}')));
  for (const invalid of [null, 7, '/one', [], [false], [{}], [...aliases, '/ninth'], ['/one', '/one'],
    [notify.path], [''], ['relative'], ['//host/a'], ['/a/../b'], ['/__standin/state'], ['/a/*'],
    ['/a/{response.id}'], ['/a?key=1'], ['/a#frag'], ['/' + 'a'.repeat(257)], ['/a'.repeat(513)]]) {
    assert.match(problem(rule(invalid)), /path_aliases/, JSON.stringify(invalid));
  }
});

test('local and hosted preflight require support for every protected path spelling', (t) => {
  const kit = useFakeTools(t).directory;
  const alias = '/alternate/41/comments';
  const op = { ...notify, path_aliases: [alias] };
  const journey = { instruction: 'File a report', services: ['github'], external_events: [{ ...event, before: [op] }],
    stages: [{ record: 1, covers: ['review'], needs: [{ service: 'github', route: 'POST ' + issues }] }] };
  const service = (kind, supported) => ({ kind, interfaces: ['http'], events: ['after_request'],
    routes_sha256: '1'.repeat(64), evidence: ['requests', 'external_events'],
    routes: ['POST ' + issues, 'GET ' + issues + '/{id}', 'PATCH ' + issues + '/{id}', 'POST ' + notify.path,
      ...(supported ? ['POST ' + alias] : [])] });
  const inspect = (local, remote) => checkStages(kit, [{ case: 'review' }], journey,
    { issues: [], services: { github: service('kit', local) } },
    { status: 'available', services: { github: service('twin', remote) } });
  assert.equal(inspect(true, true).cloud.status, 'checked');
  assert.ok(inspect(false, true).gaps.some((gap) => gap.route === 'POST ' + alias));
  const remote = inspect(true, false);
  assert.equal(remote.local.status, 'checked');
  assert.equal(remote.cloud.status, 'blocked');
  assert.match(remote.cloud.gaps[0].reason, /external action/);
});

test('manual evidence on the alternate route supplies the required fixture operation', (t) => {
  const { repo, task, bind } = setup(t);
  bind({ ...event, before: [{ ...notify, path: issues + '/041/comments', path_aliases: [notify.path] }] });
  assert.deepEqual(planEval(repo, CHANGE).errors, []);
  const file = path.join(task, 'tests/checks.json');
  const checks = readJSON(file);
  checks.checks[0].rule = { type: 'effect', ...create, record: 1, where: { 'body.title': 'Report' } };
  checks.journey[0].manual = [{ check: 'c2', then: 'Useful comment', reason: 'Check wording',
    observation: { type: 'effect', ...notify, record: 1, where: { 'body.body': 'Reviewed' } } }];
  json(file, checks);
  json(path.join(task, 'environment/standins/github.json'),
    { collections: { issues: [{ number: 41, title: 'Tracker' }] }, events: [review] });
  assertVerified(generateFixture(repo, CHANGE, task));
});

test('one success suffices across aliases and every attempt must follow the verified read', () => {
  const primary = '/pages/ab-cd', alias = '/pages/abcd';
  const action = { service: 'notion', method: 'PATCH', path: primary, path_aliases: [alias],
    query: { channel: { $ref: 'body.channel' } }, body: { field: 'stage' } };
  const patch = { seq: 4, method: 'PATCH', path: alias, query: { channel: 'C7' }, body: { field: 'stage' }, status: 200 };
  const cases = [];
  function check(rows, result, seqs, op = action) {
    cases.push({ op, rows, result, seqs });
  }
  const canonical = { ...patch, path: primary };
  check([canonical], 'pass', [4]);
  check([patch], 'pass', [4]);
  check([patch], 'fail', [], { ...action, path_aliases: undefined });
  check([patch], 'fail', [], { ...action, service: 'slack' });
  check([{ ...patch, status: 500 }], 'fail', [4]);
  check([{ ...patch, status: 500 }, { ...canonical, seq: 5 }], 'pass', [4, 5]);
  for (const status of [200, 403]) {
    check([{ ...patch, seq: 2, status }, canonical], 'fail', [2, 4]);
    check([{ ...canonical, seq: 2, status }, patch], 'fail', [2, 4]);
  }
  for (const change of [{ path: '/pages/abce' }, { method: 'POST' }, { query: { channel: 'C8' } }, { body: { field: 'name' } }]) {
    check([{ ...patch, ...change }], 'fail', []);
  }
  const results = JSON.parse(execFileSync('python3', ['-I', '-B', '-c', `
import json, sys
sys.path.insert(0, "tests")
from test_external_event_evidence import RULE, checks, evidence
def judge(case):
    data = evidence()
    slack = data["services"]["slack"]
    slack["ledger"] = slack["ledger"][:2]
    slack["ledger"][1]["seq"] = 3
    data["services"] = {"slack": slack, "notion": {"ledger": case["rows"]}}
    rule = dict(RULE, before=[case["op"]])
    return checks.external_checks({"external_events": [rule]}, data)[0]
print(json.dumps([judge(case) for case in json.load(sys.stdin)]))
`], { cwd: ROOT, input: JSON.stringify(cases) }));
  for (const [i, { result, seqs }] of cases.entries()) {
    assert.equal(results[i].result, result, JSON.stringify(cases[i]));
    assert.deepEqual(results[i].effect_seqs, seqs, JSON.stringify(cases[i]));
  }
});
