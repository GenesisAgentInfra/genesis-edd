import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { lintPart, mergeParts, newEval } from '../src/eval.js';
import { generateFixture, planEval } from '../src/plan.js';
import { CHANGE, readyProject, SPECS, writeSpec } from './helpers/edd.js';
import { exportSpec } from '../src/spec.js';

function oneInput(repo, needs = []) {
  const brief = newEval(repo, CHANGE, { journey: true, caseBrief: true });
  return { covers: brief.success_path.map((s) => s.id), record: 1, needs };
}

const assets = fileURLToPath(new URL('../skills/write-eval/assets/', import.meta.url));

test('a reply about a catalog lookup needs the record returned by the service on the same journey', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checker = path.join(assets, 'checks.py');
  const rule = { type: 'all', rules: [
    { type: 'read', service: 'catalog', collection: 'volumes', item: { id: 'B4', shelf: 'north' } },
    { type: 'reply', where: { 'stdout.json.ref': { equals: 'https://library.example/B4', compare: 'resource_url' } } },
  ] };
  writeFileSync(path.join(root, 'checks.json'), JSON.stringify({ checks: [{ id: 'located', role: 'gating', rule }] }));
  const prepare = [
    'import json, pathlib, sys',
    'sys.path.insert(0, sys.argv[1])',
    'from standin import Service',
    'p=pathlib.Path(sys.argv[2]); (p/"replies").mkdir()',
    '(p/"replies/0001.json").write_text(json.dumps({"finished_at":"2099-01-01T00:00:00Z","stdout":json.dumps({"ref":"https://library.example/B4#page"})}))',
    's=Service({"collections":{"volumes":[{"id":"B4","shelf":"north"},{"id":"B5","shelf":"south"}]},',
    ' "routes":[{"method":"GET","path":"/books/{id}","action":"get","collection":"volumes"},',
    ' {"method":"POST","path":"/find","action":"list","collection":"volumes","wrap":"results"}]},str(p/"services/catalog.jsonl"))',
    's.handle("GET","/books/B5",{},b""); s.handle("GET","/missing",{},b""); s.handle("POST","/find",{},b"")',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', prepare, assets, root]);
  const run = () => {
    execFileSync('python3', [checker, '--checks', path.join(root, 'checks.json'), '--evidence', root,
      '--out', root, '--rows', path.join(root, 'rows')]);
    return JSON.parse(readFileSync(path.join(root, 'nearmiss.json'))).checks.located;
  };
  const proved = run();
  assert.equal(proved.real, 'pass');
  assert.ok(proved.mutations.length > 0 && proved.mutations.every((m) => m.expect === m.got));
  const timeline = JSON.parse(readFileSync(path.join(root, 'behavior.json')));
  assert.deepEqual(timeline.services.catalog.map((r) => r.status), [200, 404, 200]);
  assert.equal(timeline.invocations.length, 1);
  const ledger = path.join(root, 'services/catalog.jsonl');
  const records = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const replace = (items) => writeFileSync(ledger, items.map((r) => JSON.stringify(r) + '\n').join(''));
  for (const altered of [[], records.slice(0, 2), [{ ...records[2], time: '2100-01-01T00:00:00Z' }], [{ ...records[2], operation: 'create' }],
    [{ ...records[2], response: [{ id: 'B4', shelf: 'south' }, { id: 'B5', shelf: 'north' }] }]]) {
    replace(altered);
    assert.equal(run().real, 'fail');
  }
  // A worker may express acceptable outputs as alternatives over the same recorded answer.
  const expected = rule.rules[1];
  const nested = { type: 'all', rules: [rule.rules[0], { type: 'any', rules: [expected,
    { ...expected, where: { 'stdout.json.ref': 'alternate edition' } }] }] };
  writeFileSync(path.join(root, 'checks.json'), JSON.stringify({ checks: [{ id: 'located', role: 'gating', rule: nested }] }));
  replace(records);
  assert.equal(run().real, 'pass');
  replace([{ ...records[2], time: '2100-01-01T00:00:00Z' }]);
  assert.equal(run().real, 'fail');
  rmSync(ledger);
  assert.equal(run().real, 'unknown');
});

test('absence needs evidence of the selected business step on every passing alternative', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-absence-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const journey = path.join(repo, 'journey');
  for (const subdir of ['tests', 'parts']) mkdirSync(path.join(journey, subdir), { recursive: true });
  const check = { id: 'reserved', role: 'gating', intent: 'reserve' };
  const absence = { type: 'no_effect', service: 'catalog', method: 'DELETE' };
  const reply = { type: 'reply', record: { where: { stdin: { mentions: 'reserve' } } }, where: { exit_status: 0 } };
  const accepted = { ...reply, where: { ...reply.where, 'stdout.json.state': { equals: 'reserved' } } };
  const merge = (observation, current = true) => {
    writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify({
      schema_version: '1.2', behavior_evidence: current, checks: [check], fixtures: [],
    }));
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({
      rules: { reserved: { type: 'all', rules: [absence, observation] } },
    }));
    return mergeParts(repo, journey).problems;
  };
  assert.match(merge(reply)[0].text, /absence alone/);
  assert.match(merge({ type: 'any', rules: [accepted, reply] })[0].text, /absence alone/);
  assert.deepEqual(merge(accepted), []);
  assert.deepEqual(merge(reply, false), []);
});

test('a fresh read belongs to the selected invocation, including its time boundaries', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-invocation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const evidence = { seq: 1, status: 200, operation: 'list', collection: 'books', response: [{ id: 'r7' }] };
  const when = (seconds) => `2030-01-01T00:00:${seconds}.000Z`;
  for (const sub of ['replies', 'services']) mkdirSync(path.join(root, sub));
  for (const [i, start, end] of [[1, '01', '03'], [2, '05', '07']]) {
    writeFileSync(path.join(root, 'replies', `000${i}.json`), JSON.stringify({ started_at: when(start), finished_at: when(end) }));
  }
  const rule = { type: 'read', record: 2, service: 'library', collection: 'books', item: { id: 'r7' } };
  const file = path.join(root, 'checks.json');
  writeFileSync(file, JSON.stringify({ checks: [{ id: 'lookup', role: 'gating', rule }] }));
  for (const [at, expected] of [['02', 'fail'], ['05', 'pass'], ['07', 'pass'], ['08', 'fail']]) {
    writeFileSync(path.join(root, 'services/library.jsonl'), JSON.stringify({ ...evidence, time: when(at) }) + '\n');
    execFileSync('python3', [path.join(assets, 'checks.py'), '--checks', file, '--evidence', root, '--out', root, '--rows', path.join(root, 'rows')]);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'nearmiss.json'))).checks.lookup.real, expected);
  }
});

test('a fixed caller case survives planning and its proof cannot invent another invocation', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const journey = path.join(root, 'evals', 'journey');
  const kit = path.join(repo, '.genesis', 'edd', 'harness');
  const format = { stages: [oneInput(repo)], instruction: 'lookup R7', world: 'R7 is reserved', expected: 'return its status', desktop: true };
  const file = path.join(repo, 'case.json');
  writeFileSync(file, JSON.stringify(format));
  const options = { journey: true, caseFile: 'case.json' };
  assert.ok(newEval(repo, CHANGE, { journey: true, caseBrief: true }).success_path.length);
  newEval(repo, CHANGE, options);
  newEval(repo, CHANGE, options);
  assert.equal(readFileSync(path.join(journey, 'instruction.md'), 'utf8'), 'lookup R7\n');
  writeFileSync(file, JSON.stringify({ ...format, instruction: 'lookup other' }));
  assert.throws(() => newEval(repo, CHANGE, options), /different case/);
  const manifest = path.join(kit, 'harness.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest)), stdin_mode: 'lines' }));
  mkdirSync(path.join(kit, 'environment'), { recursive: true });
  writeFileSync(path.join(kit, 'environment/record.py'), readFileSync(path.join(assets, 'record.py')));
  planEval(repo, CHANGE);
  assert.match(readFileSync(path.join(journey, 'environment/docker-compose.yaml'), 'utf8'), /DISPLAY:/);
  mkdirSync(path.join(journey, 'parts'), { recursive: true });
  writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ instruction: 'lookup R8' }));
  assert.ok(mergeParts(repo, journey).problems.some((issue) => issue.text.includes('complete caller input')));
  const checksFile = path.join(journey, 'tests/checks.json');
  const checks = JSON.parse(readFileSync(checksFile));
  checks.checks = [{ id: 'status', role: 'gating', rule: { type: 'reply', record: { where: { stdin: { mentions: 'R8' } } }, where: { exit_status: 0 } } }];
  writeFileSync(checksFile, JSON.stringify(checks));
  assert.deepEqual(generateFixture(repo, CHANGE, journey).unsatisfied.map((issue) => issue.check), ['status']);
  checks.checks[0].rule.record.where.stdin.mentions = 'R7';
  writeFileSync(checksFile, JSON.stringify(checks));
  assert.deepEqual(generateFixture(repo, CHANGE, journey).unsatisfied, []);
  assert.match(readFileSync(path.join(journey, 'tests/fixtures/journey.sh'), 'utf8'), /lookup R7/);
});

test('the environment brief preserves the frozen prerequisites of every group in a shared journey', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  writeSpec(repo, SPECS.two.replace('revision: 1', 'revision: 2')
    .replace('- **WHEN** 报告提交返回失败', '- **GIVEN** Report A has an invalid attachment\n- **WHEN** 报告提交返回失败')
    .replace('- **WHEN** 报告提交返回成功', '- **GIVEN** Report B has a valid attachment\n- **WHEN** 报告提交返回成功'));
  exportSpec(repo, CHANGE);
  writeFileSync(path.join(repo, 'case.json'), JSON.stringify({
    stages: [oneInput(repo, [{ service: 'web', route: 'GET /requests' }])],
    instruction: 'Submit the batch', world: 'Two reports', expected: 'Report submission results', services: ['web'],
  }));
  newEval(repo, CHANGE, { journey: true, caseFile: 'case.json' });
  const kit = path.join(repo, '.genesis/edd/harness/harness.json');
  const harness = JSON.parse(readFileSync(kit, 'utf8'));
  writeFileSync(kit, JSON.stringify({ ...harness, standin_image: 'python@sha256:' + '1'.repeat(64) }));
  planEval(repo, CHANGE, { groupSize: 1 });
  const world = readFileSync(path.join(root, 'briefs/worker-world-journey.md'), 'utf8');
  assert.match(world, /REQUIREMENT .*在报告提交失败时不发送成功通知/);
  assert.match(world, /REQUIREMENT .*在报告提交成功时只发送一条成功通知/);
  assert.match(world, /GIVEN Report A has an invalid attachment/);
  assert.match(world, /GIVEN Report B has a valid attachment/);
  assert.match(world, /Omit empty output-only collections/);
  for (const role of ['worker', 'review']) {
    const brief = readFileSync(path.join(root, 'briefs', role + '-1.md'), 'utf8');
    assert.match(brief, /REQUIREMENT .*在报告提交失败时不发送成功通知/);
    assert.match(brief, /check the method as well as the result/);
    assert.equal(brief.includes('Generate the part with one short Python program'), role === 'worker');
    assert.match(brief, /swapping a later key while keeping labels and totals intact/);
    assert.match(brief, /retain the partial evidence as a manual observation/);
  }
});

test('a separately authored world cannot let another part pass discovery from an echo', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-shared-lookup-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const journey = path.join(repo, 'journey');
  for (const folder of ['tests', 'parts']) mkdirSync(path.join(journey, folder), { recursive: true });
  const checks = { schema_version: '1.2', behavior_evidence: true,
    journey_case: { instruction: 'Locate volume R7', world: 'The library has R7', expected: 'Return its shelf' },
    checks: [{ id: 'shelf', role: 'gating', evidence: 'reply' }], fixtures: [] };
  writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify(checks));
  const standins = path.join(repo, '.genesis', 'edd', 'harness', 'standins');
  mkdirSync(standins, { recursive: true });
  writeFileSync(path.join(standins, 'library.json'), JSON.stringify({ collections: { volumes: [] }, routes: [] }));
  writeFileSync(path.join(journey, 'parts/world.json'), JSON.stringify({ seed: { library: { volumes: [{ id: 'R7' }] } } }));
  const file = path.join(journey, 'parts/1.json');
  const reply = { type: 'reply', record: 1, where: { 'stdout.json.shelf': 'north' } };
  writeFileSync(file, JSON.stringify({ rules: { shelf: reply } }));
  assert.ok(mergeParts(repo, journey).problems.some((entry) => entry.text.includes('positive service observation')));
  writeFileSync(path.join(repo, '.genesis/edd/harness/harness.json'), JSON.stringify({ stdin_mode: 'lines' }));
  const bound = { ...checks, journey_case: { ...checks.journey_case, instruction: 'Locate R7\nThe shelf is north' } };
  writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify(bound));
  writeFileSync(file, JSON.stringify({ rules: { shelf: reply }, reply_only: { shelf: 'The shelf is north' } }));
  assert.ok(mergeParts(repo, journey).problems.some((entry) => entry.text.includes('positive service observation')));
  writeFileSync(file, JSON.stringify({ rules: { shelf: { ...reply, record: 2 } }, reply_only: { shelf: 'The shelf is north' } }));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify(checks));
  const preloaded = { type: 'state', service: 'library', collection: 'volumes', key: 'R7' };
  writeFileSync(file, JSON.stringify({ rules: { shelf: { type: 'all', rules: [preloaded, reply] } } }));
  assert.ok(mergeParts(repo, journey).problems.some((entry) => entry.text.includes('positive service observation')));
  writeFileSync(file, JSON.stringify({ rules: { shelf: { type: 'all', rules: [
    { type: 'read', service: 'library', collection: 'volumes', item: { id: 'R7' }, record: 1 }, reply,
  ] } } }));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  writeFileSync(path.join(journey, 'parts/world.json'), JSON.stringify({ seed: {}, rules: { shelf: reply } }));
  assert.ok(mergeParts(repo, journey).problems.some((entry) => entry.text.includes('initial service seed')));
});

test('a simulated reading list can expand the authors of its returned books', () => {
  const program = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'from standin import Service',
    'from checks import judge_read, misses_read',
    'route = {"action":"list","method":"GET","path":"/books","collection":"books","match":{"shelf":"query.shelf"},',
    '         "related":{"collection":"authors","from":"author_id"},"each":{"title":"{item.title}"},"body":{"books":"{items}","authors":"{related}"}}',
    'service = Service({"routes":[route],"collections":{"books":[{"title":"A","author_id":"a","shelf":"north"},{"title":"B","author_id":"b","shelf":"south"}],',
    '                  "authors":[{"id":"a","name":"Ali"},{"id":"b","name":"Bo"}]}}, None)',
    'status, answer, headers = service.handle("GET","/books?shelf=north",{},b"")',
    'assert status == 200 and answer == {"books":[{"title":"A"}],"authors":[{"id":"a","name":"Ali"}]}, answer',
    'assert service.ledger[-1]["primary_response"] == {"books":[{"title":"A"}],"authors":[]}',
    'evidence = {"services":{"library":{"ledger":service.ledger}}}',
    'author = {"service":"library","collection":"authors","item":{"id":"a","name":"Ali"}}',
    'assert judge_read(author, evidence)[0] == "pass"',
    'assert judge_read(author, misses_read(author, evidence)[0][2])[0] == "fail"',
    'assert judge_read({**author,"collection":"books"}, evidence)[0] == "fail"',
    'assert judge_read({**author,"item":{"id":"b"}}, evidence)[0] == "fail"',
    'route["body"] = {"books":"{items}"}',
    'service.handle("GET","/books?shelf=north",{},b"")',
    'evidence["services"]["library"]["ledger"] = service.ledger[-1:]',
    'assert judge_read(author, evidence)[0] == "fail"',
    'route = {"action":"get","path":"/books/{id}","collection":"books","related":route["related"],',
    '         "body":{"book":"{item}","includes":{"writers":"{related}"}}}',
    'service = Service({"routes":[route],"collections":{"books":[{"id":"A","author_id":"a"}],"authors":[{"id":"a","name":"Ali"}]}})',
    'service.handle("GET","/books/A",{},b"")',
    'evidence["services"]["library"]["ledger"] = service.ledger',
    'assert judge_read(author, evidence)[0] == "pass"',
    'assert judge_read({**author,"collection":"books"}, evidence)[0] == "fail"',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', program, assets]);
});

test('a later service update does not retroactively alter a recorded read', () => {
  const program = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'from standin import Service',
    'routes = [{"action":action,"method":method,"path":"/books/{id}","collection":"books"} for action,method in [("get","GET"),("update","PATCH")]]',
    'service = Service({"routes":routes,"collections":{"books":[{"id":"B1","status":"reserved"}]}})',
    'service.handle("GET","/books/B1",{},b"")',
    'service.handle("PATCH","/books/B1",{"content-type":"application/json"},b\'{"status":"returned"}\')',
    'assert service.state["books"][0]["status"] == "returned"',
    'assert service.ledger[0]["response"]["status"] == "reserved"',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', program, assets]);
});

test('manual review sees only explicitly selected service body fields', () => {
  const program = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'from checks import behavior_log',
    'request = {"seq":4,"status":200,"headers":{"authorization":"hidden"},"body":{"message":{"text":"review item R7"},"other":"private"}}',
    'e = {"services":{"messaging":{"ledger":[request]}},"replies":[]}',
    'plain = behavior_log(e)["services"]["messaging"][0]',
    'assert "observed" not in plain and "headers" not in plain and "body" not in plain',
    'row = behavior_log(e, {"messaging":["body.message.text","headers.authorization","body"]})["services"]["messaging"][0]',
    'assert row["observed"] == {"body.message.text":"review item R7"} and row["seq"] == 4',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', program, assets]);
});

test('partial observations retain the actual message for a human verdict and never become a business pass', () => {
  const program = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'from checks import journey_behavior',
    'rule = {"type":"effect","method":"POST","service":"desk","path":"/messages","where":{"body.to":"operator"}}',
    'manual = {"then":"The request explains the delay","reason":"Read the operator message","observation":rule,"receipts":{"desk":["body.text"]}}',
    'spec = {"journey":[{"manual":[manual]}]}',
    'msg = {"seq":1,"method":"POST","path":"/messages","status":200,"body":{"to":"operator","text":"Update","private":"secret"}}',
    'e = {"services":{"desk":{"ledger":[msg]}},"replies":[]}',
    'result = journey_behavior(spec,e,None)',
    'assert result["manual_observations"][0]["observation"] == "matched", result',
    'assert result["services"]["desk"][0]["observed"] == {"body.text":"Update"}',
    'msg["body"]["to"]="elsewhere"',
    'assert journey_behavior(spec,e,None)["manual_observations"][0]["observation"] == "not_matched"',
    'assert journey_behavior(spec,e,"missing")["manual_observations"][0]["observation"] == "unknown"',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', program, assets]);
});

test('authoring helpers select protocol defaults and materialize scoped observations atomically', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-author-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const kit = path.join(repo, '.genesis/edd/harness/standins');
  mkdirSync(kit, { recursive: true });
  writeFileSync(path.join(kit, 'library.json'), JSON.stringify({ collections: {
    books: [{ id: 'sample', binding: 'cloth', title: 'sample title' }],
  } }));
  const script = [
    'import pathlib, sys',
    'sys.path.insert(0, sys.argv[1])',
    'from authoring import discovered, reply, sample, save_part',
    'row = dict(sample("library", "books", "binding"), id="B4")',
    'rule = discovered(2, [("library", "books", row)], reply(2, {"stdout.json.id": "B4"}))',
    'p = pathlib.Path("parts/1.json"); save_part(p, {"rules": {"c1": rule}})',
    'try: save_part(p, {"invalid": float("nan")})',
    'except ValueError: pass',
    'assert list(p.parent.iterdir()) == [p]',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', script, path.resolve(assets, '../scripts')], { cwd: repo });
  const { rules } = JSON.parse(readFileSync(path.join(repo, 'parts/1.json')));
  assert.deepEqual(rules.c1, { type: 'all', rules: [
    { type: 'read', service: 'library', collection: 'books', item: { id: 'B4', binding: 'cloth' }, record: 2 },
    { type: 'reply', record: 2, where: { 'stdout.json.id': 'B4' } },
  ] });
});

test('a fixed format named in the frozen requirement needs only its recorded output', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const statement = 'Reports MUST use the ATLAS format.';
  const result = 'The format is ATLAS';
  writeSpec(repo, SPECS.example.replace('revision: 1', 'revision: 2')
    .replace(/^.* MUST .*$/m, statement).replace(/(- \*\*THEN\*\* ).+/, '$1' + result));
  exportSpec(repo, CHANGE);
  writeFileSync(path.join(repo, 'case.json'), JSON.stringify({
    stages: [oneInput(repo)], instruction: 'Export a report', world: 'A catalog contains books', expected: 'Report the format',
  }));
  newEval(repo, CHANGE, { journey: true, caseFile: 'case.json' });
  const journey = path.join(root, 'evals/journey');
  const checksFile = path.join(journey, 'tests/checks.json');
  const checks = JSON.parse(readFileSync(checksFile));
  const check = checks.checks.find((entry) => entry.then === result);
  Object.assign(check, { evidence: 'reply', reply_fields: ['format'] });
  writeFileSync(checksFile, JSON.stringify(checks));
  const kit = path.join(repo, '.genesis/edd/harness/standins');
  mkdirSync(kit, { recursive: true });
  writeFileSync(path.join(kit, 'catalog.json'), JSON.stringify({ collections: { books: [] }, routes: [] }));
  mkdirSync(path.join(journey, 'parts'), { recursive: true });
  writeFileSync(path.join(journey, 'parts/world.json'), JSON.stringify({ seed: { catalog: { books: [{ id: 'B4' }] } } }));
  const attempt = (value) => {
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({
      rules: { [check.id]: { type: 'reply', record: 1, where: { 'stdout.json.format': value } } },
      reply_only: { [check.id]: { spec_literal: value } },
    }));
    return mergeParts(repo, journey).problems;
  };
  assert.deepEqual(attempt('ATLAS'), []);
  assert.ok(attempt('B4').some((entry) => entry.text.includes('positive service observation')));
  const observation = { type: 'reply', record: 1, where: { 'stdout.json.format': 'ATLAS' } };
  const partial = { check: check.id, reason: 'Inspect the report presented to the reader.', observation,
    receipts: { catalog: ['body.title'] } };
  const part = path.join(journey, 'parts/1.json');
  writeFileSync(part, JSON.stringify({ manual: [partial] }));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  const retainedRule = { ...partial, observation: 'rule' };
  writeFileSync(part, JSON.stringify({ rules: { [check.id]: observation }, manual: [retainedRule] }));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  const saved = JSON.parse(readFileSync(checksFile));
  assert.ok(!saved.checks.some((entry) => entry.id === check.id));
  assert.deepEqual(saved.journey.flatMap((step) => step.manual ?? []).find((line) => line.check === check.id),
    { then: result, ...partial });
  writeFileSync(part, JSON.stringify({ manual: [{ check: check.id, reason: 'Inspect the delivered report.' }] }));
  assert.deepEqual(mergeParts(repo, journey).problems, []);
  const replaced = JSON.parse(readFileSync(checksFile)).journey.flatMap((step) => step.manual ?? []);
  assert.ok(!Object.hasOwn(replaced.find((line) => line.check === check.id), 'observation'));
  assert.deepEqual(attempt('ATLAS'), []);
});

test('review submission retains the original rule and detects a changed initial world', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-reviewed-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const script = [
    'import pathlib, sys',
    'sys.path.insert(0, sys.argv[1])',
    'from authoring import review_parts, submit_review, save_part',
    'import json',
    'part=pathlib.Path("change/evals/journey/parts/1.json"); world=part.with_name("world.json")',
    'answer=pathlib.Path("change/review/1.json")',
    'save_part(part, {"rules":{"c1":{"type":"reply","where":{"exit_status":0}}}})',
    'save_part(world, {"seed":{}}); save_part(answer, {"spec":"unchanged","lines":[{"then":"Explain the fee","verdict":None}]})',
    'review_parts(part,world); save_part(world, {"seed":{},"changed":True})',
    'try: submit_review(part, answer, ["faithful"])',
    'except ValueError: pass',
    'else: raise AssertionError("stale materials accepted")',
    'review_parts(part,world)',
    'submit_review(part,answer,[("not_observable","Read the explanation")], {"c1":{"reason":"Read the explanation"}})',
    'assert json.loads(part.read_text())["manual"][0]["observation"]=="rule"',
    'review=json.loads(answer.read_text()); assert review["review"]["origin"]=="review" and len(review["review"]["inputs"])==2',
    'assert review["lines"][0]["verdict"]=="not_observable"',
    'try: submit_review(part, answer, ["faithful"])',
    'except ValueError: pass',
    'else: raise AssertionError("reused review packet")',
    'review_parts(part,world)',
    'submit_review(part,answer,[("not_observable","Read the same explanation")])',
    'assert json.loads(answer.read_text())["lines"][0]["note"]=="Read the same explanation"',
  ].join('\n');
  execFileSync('python3', ['-B', '-c', script, path.resolve(assets, '../scripts')], { cwd: repo });
});

test('relative priority and identity inspect a single returned row regardless of unrelated items', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-book-order-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = [
    'import json,sys',
    'sys.path.insert(0,sys.argv[1])',
    'from checks import holds, judge_reply, misses_reply',
    'a={"id":"A","shelf":"new"}; b={"id":"B","shelf":"used"}; extra={"id":"C"}',
    'cond={"row":a,"before":{"id":"B"}}',
    'assert holds([extra,a,b],cond) and holds([extra,a],cond)',
    'assert not holds([extra,b,a],cond) and not holds([{"id":"A"},{"shelf":"new"}],cond)',
    'assert not holds(None,cond) and not holds([],cond)',
    'rule={"type":"reply","where":{"stdout.json.books":cond}}',
    'evidence={"replies":[{"stdout":{"json":{"books":[extra,a,b]}}}]}',
    'assert judge_reply(rule,evidence)[0]=="pass"',
    'for name, expected, changed in misses_reply(rule,evidence): assert judge_reply(rule,changed)[0]==expected, name',
  ].join('\n');
  execFileSync('python3', ['-c', script, assets], { cwd: root });
});

function journeyHandoff(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-handoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const folder = path.join(project, '.genesis/edd/library');
  const parts = path.join(folder, 'evals/journey/parts');
  mkdirSync(path.join(folder, 'review'), { recursive: true });
  mkdirSync(parts, { recursive: true });
  for (const file of ['1.json', 'world.json']) writeFileSync(path.join(parts, file), '{}');
  const source = fileURLToPath(new URL('../skills/write-eval/scripts/finish.mjs', import.meta.url));
  const finish = path.join(root, 'finish.mjs');
  writeFileSync(finish, readFileSync(source));
  return { root, project, folder, finish };
}

test('the shared journey handoff runs the pinned proof once and preserves a refused confirmation', (t) => {
  const { root, project, folder, finish } = journeyHandoff(t);
  const hash = 'sha256:' + createHash('sha256').update('{}').digest('hex');
  writeFileSync(path.join(folder, 'review/1.json'), JSON.stringify({
    review: { origin: 'review', inputs: { '1.json': hash, 'world.json': hash } }, lines: [{ verdict: 'faithful' }],
  }));
  writeFileSync(path.join(root, 'run.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    "const [, , , step] = process.argv; appendFileSync('commands', step + '\\n');",
    "const replies = {sync:{problems:[]},validate:{valid:true},review:{origin:'review',lines:1,answered:1,parallel:true},check:{passed:true,proved:['journey'],already_proved:[]},confirm:{error:'owner decision'}};",
    "if (process.env.CONFLICT) replies.sync.merged = [{rule_problems:[{code:'stable_count_conflict',check:'c1'}]}];",
    "if (process.env.BAD_CAPTURE) replies.sync.generated = [{unverified:'missing response.id'}];",
    "console.log(JSON.stringify(replies[step])); if (step === 'confirm') process.exitCode = 2;",
  ].join('\n'));
  writeFileSync(path.join(project, 'check.out'), 'application data');
  assert.throws(() => execFileSync(process.execPath, [finish, 'library', '--repo', project],
    { stdio: 'pipe', env: { ...process.env, BAD_CAPTURE: '1' } }), /missing response.id/);
  assert.equal(readFileSync(path.join(project, 'commands'), 'utf8'), 'sync\n');
  writeFileSync(path.join(project, 'commands'), '');
  assert.throws(() => execFileSync(process.execPath, [finish, 'library', '--repo', project],
    { stdio: 'pipe', env: { ...process.env, CONFLICT: '1' } }), /stable_count_conflict/);
  assert.equal(readFileSync(path.join(project, 'commands'), 'utf8'), 'sync\n');
  writeFileSync(path.join(project, 'commands'), '');
  assert.throws(() => execFileSync(process.execPath, [finish, 'library', '--repo', project], { stdio: 'pipe' }), /owner decision/);
  assert.equal(readFileSync(path.join(project, 'commands'), 'utf8'), 'sync\nvalidate\ncheck\nreview\nconfirm\n');
  assert.equal(readFileSync(path.join(project, 'check.out'), 'utf8'), 'application data');
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'check.out'))), { passed: true, proved: ['journey'], already_proved: [] });
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'confirm.out'))), { error: 'owner decision' });
  const launcher = path.join(root, 'run.mjs');
  writeFileSync(launcher, readFileSync(launcher, 'utf8').replace('parallel:true', "parallel:false,next_run:{decision:'run_environment'}"));
  writeFileSync(path.join(project, 'commands'), '');
  const result = JSON.parse(execFileSync(process.execPath, [finish, 'library', '--repo', project]));
  assert.equal(result.confirmed, null);
  assert.equal(result.next_run.decision, 'run_environment');
  assert.equal(readFileSync(path.join(project, 'commands'), 'utf8'), 'sync\nvalidate\ncheck\nreview\n');
  writeFileSync(launcher, readFileSync(launcher, 'utf8').replace('parallel:false', "parallel:true,repair:[{verdict:'vacuous',note:'Missing second event'}]"));
  writeFileSync(path.join(project, 'commands'), '');
  assert.throws(() => execFileSync(process.execPath, [finish, 'library', '--repo', project], { stdio: 'pipe' }), (error) => {
    assert.equal(error.status, 1);
    assert.deepEqual(JSON.parse(error.stderr), { status: 'needs_repair', proved: ['journey'], already_proved: [], reviewed: 1, confirmed: null,
      report: '.genesis/edd/library/review.json', proof_report: '.genesis/edd/library/check.out',
      repair: [{ verdict: 'vacuous', note: 'Missing second event' }] });
    return true;
  });
  assert.equal(readFileSync(path.join(project, 'commands'), 'utf8'), 'sync\nvalidate\ncheck\nreview\n');
});

test('the shared journey handoff proves an independently reviewed revision at most once', async (t) => {
  for (const scenario of ['success', 'sync', 'validate', 'check', 'stale', 'world', 'again', 'failed', 'unchanged', 'cloud']) {
    await t.test(scenario, (t) => {
      const { root, project, finish } = journeyHandoff(t);
      // Publish at a deterministic point inside the pinned CLI command, without timers.
      writeFileSync(path.join(root, 'run.mjs'), `
        import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
        import { createHash } from 'node:crypto';
        const scenario = ${JSON.stringify(scenario)};
        const step = process.argv[3];
        if (scenario === 'cloud') {
          const flags = process.argv.slice(5, process.argv.indexOf('--repo'));
          const expected = step === 'check' ? ['--env', 'instabox', '--authorize-upload'] : [];
          if (JSON.stringify(flags) !== JSON.stringify(expected)) throw new Error('Unexpected proof flags: ' + flags);
        }
        appendFileSync('commands', step + '\\n');
        const base = '.genesis/edd/library/';
        const parts = base + 'evals/journey/parts/';
        const review = base + 'review/1.json';
        const second = existsSync(review);
        const trigger = ['sync','validate'].includes(scenario) ? scenario : 'check';
        const hash = name => 'sha256:' + createHash('sha256').update(readFileSync(parts + name)).digest('hex');
        if (!second && step === trigger && scenario !== 'unchanged') {
          const old = hash('1.json');
          writeFileSync(parts + '1.json', '{"revision":1}');
          if (scenario === 'world') writeFileSync(parts + 'world.json', '{"seed":{}}');
          const inputs = { '1.json': scenario === 'stale' ? old : hash('1.json'), 'world.json': hash('world.json') };
          writeFileSync(review, JSON.stringify({ review: { origin: 'review', inputs }, lines: [{ verdict: 'faithful' }] }));
        }
        if (second && step === 'check' && scenario === 'again') writeFileSync(parts + '1.json', '{"revision":2}');
        const replies = { sync:{problems:[]}, validate:{valid:true}, check:{passed:true,proved:[second ? 'new' : 'old']},
          review:{origin:'review',lines:1,answered:1,parallel:true}, confirm:{confirmed:true} };
        if ((!second && (scenario === step || (scenario === 'unchanged' && step === 'check')))
           || (second && scenario === 'failed' && step === 'check')) {
          console.log(JSON.stringify({error:'proof failure'}));
          process.exitCode = 1;
        } else console.log(JSON.stringify(replies[step]));
      `);
      const flags = scenario === 'cloud' ? ['--env', 'instabox', '--authorize-upload'] : [];
      const run = () => execFileSync(process.execPath, [finish, 'library', '--repo', project, ...flags], { stdio: 'pipe' });
      const first = ['sync', 'validate', 'check'];
      const commands = () => readFileSync(path.join(project, 'commands'), 'utf8').trim().split('\n');
      if (scenario === 'cloud') {
        assert.throws(run, /Complete independent review/);
        assert.equal(existsSync(path.join(project, 'commands')), false);
        return;
      }
      if (['stale', 'world', 'again', 'failed', 'unchanged'].includes(scenario)) {
        assert.throws(run, ['failed', 'unchanged'].includes(scenario) ? /proof failure/ : /changed during proof/);
        assert.deepEqual(commands(), ['again', 'failed'].includes(scenario) ? [...first, ...first] : first);
        return;
      }
      const result = JSON.parse(run());
      assert.deepEqual(result.proved, ['new']);
      assert.equal(result.reproved, true);
      assert.equal(result.confirmed.confirmed, true);
      const count = scenario === 'success' ? first.length : first.indexOf(scenario) + 1;
      assert.deepEqual(commands(), [...first.slice(0, count), ...first, 'review', 'confirm']);
    });
  }
});

test('the read receipt for a projected feed includes only the source fields sent in filtered results', () => {
  execFileSync('python3', ['-c', `
import sys
sys.path.insert(0, sys.argv[1])
from standin import Service
from checks import judge_read, misses_read
route = {"path":"/feed", "action":"list", "collection":"books", "match":{"shelf":"query.shelf"},
         "each":{"url":"/book/{item.id}", "title":"{item.label}"}, "body":{"results":"{items}"}}
for publish in (True, False):
    if not publish:
        route["body"]={"results":[]}
    service=Service({"routes":[route],"collections":{"books":[
        {"id":"a","label":"A","shelf":"east","unseen":1},{"id":"b","label":"B","shelf":"west"}]}})
    service.handle("GET","/feed?shelf=east",{},b"")
    evidence={"services":{"catalog":{"ledger":service.ledger}}}
    rule={"type":"read","service":"catalog","collection":"books","item":{"id":"a","label":"A"}}
    assert judge_read(rule,evidence)[0]==("pass" if publish else "fail")
    for wrong in [{"id":"b"},{"unseen":1},{"id":"a","label":"B"}]:
        assert judge_read({**rule,"item":wrong},evidence)[0]=="fail"
    if publish:
        assert judge_read(rule,misses_read(rule,evidence)[0][2])[0]=="fail"
`, assets]);
});

test('review flags a priority selector shared by two different entities in the same reply', () => {
  const scripts = fileURLToPath(new URL('../skills/write-eval/scripts/', import.meta.url));
  execFileSync('python3', ['-c', `
import sys
sys.path.insert(0, sys.argv[1])
from authoring import ambiguous_rows, reply_rows
ranks=reply_rows(1,"stdout.json.books",[{"title":"Atlas"}],before={"title":"Index"})
identities=reply_rows(1,"stdout.json.books",[{"title":"Atlas","edition":"UK"},{"title":"Atlas","edition":"US"}])
assert [row["check"] for row in ambiguous_rows({"priority":ranks, "editions":identities})]==["priority"]
ranks["rules"][0]["record"]=2
assert not list(ambiguous_rows({"priority":ranks,"editions":identities}))
`, scripts]);
});

test('authoring a set of linked resources accepts fragments and explicit aliases, without ignoring a changed query or missing source', () => {
  const scripts = fileURLToPath(new URL('../skills/write-eval/scripts/', import.meta.url));
  execFileSync('python3', ['-c', `
import sys
sys.path[:0]=sys.argv[1:]
from authoring import reply_resources
from checks import judge_all, misses_all
a="https://library.example/catalog?edition=2"
b="https://library.example/reservations"
rule=reply_resources(1,"stdout.json.items.*.url",[a,[b,b+"/"]])
def evidence(urls):
    return {"replies":[{"stdout":{"json":{"items":[{"url":url} for url in urls]}}}]}
correct=evidence([b+"/",a+"#details"])
assert judge_all(rule,correct)[0]=="pass"
assert judge_all(rule,evidence([b,a+"0"]))[0]=="fail"
assert judge_all(rule,evidence([a]))[0]=="fail"
for name,expected,changed in misses_all(rule,correct):
    assert judge_all(rule,changed)[0]==expected, name
`, scripts, assets]);
});

test('lint-part warns about public JSON paths only for a reply without named fields', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  writeSpec(repo, SPECS.example.replace('revision: 1', 'revision: 2').trimEnd()
    + '\n- **EVIDENCE** reply\n- **AND** The status is failed\n- **EVIDENCE** reply status\n');
  exportSpec(repo, CHANGE);
  newEval(repo, CHANGE, { journey: true });
  const dir = path.join(root, 'evals/journey');
  const file = path.join(dir, 'tests/checks.json');
  const checks = JSON.parse(readFileSync(file));
  const [bare, named] = checks.checks;
  mkdirSync(path.join(dir, 'parts'), { recursive: true });
  const lint = (check, where) => {
    const rule = { type: 'reply', record: { where: { stdin: 'Submit' } }, where };
    writeFileSync(path.join(dir, 'parts/1.json'), JSON.stringify({ rules: { [check.id]: rule } }));
    return lintPart(repo, CHANGE, '1');
  };
  const draft = lint(bare, { 'stdout.json.items.*.status': 'failed', exit_status: 0 });
  assert.equal(draft.ok, true);
  assert.deepEqual(draft.problems, []);
  assert.equal(draft.warnings.length, 1);
  assert.equal(draft.warnings[0].check, bare.id);
  assert.match(draft.warnings[0].text, /stdout\.json\.items\.\*\.status.*public.*contract/i);
  for (const field of ['stdin', 'stderr', 'stdout', 'stdout.json.', 'stdout.json..status', 'stdout.json.bad path']) {
    assert.equal(lint(bare, { [field]: 'failed' }).ok, false, field);
  }
  assert.equal(lint(bare, { 'stdout.json.status': { imaginary: true } }).ok, false);
  assert.equal(lint(named, { 'stdout.json.status': 'failed' }).ok, true);
  assert.equal(lint(named, { 'stdout.json.other': 'failed' }).ok, false);
  delete named.reply_fields;
  writeFileSync(file, JSON.stringify(checks));
  assert.equal(lint(named, { 'stdout.json.other': 'failed' }).ok, false);
});

test('relative order can disambiguate a label only with identities checked on the same declared array and invocation', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-ranked-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const journey = path.join(root, '.genesis/edd/library/evals/journey');
  for (const folder of ['tests', 'parts']) mkdirSync(path.join(journey, folder), { recursive: true });
  const title = 'Atlas';
  const row = { title, edition: 'West' };
  const rank = { type: 'reply', record: 1, where: { 'stdout.json.books': { row, before: { title: 'Map' } } } };
  const check = (id, fields) => ({ id, role: 'gating', evidence: 'reply', reply_fields: fields });
  const verify = (record, identity, keys = ['books.0.title', 'books.0.edition']) => {
    const checks = [check('rank', ['books.0.title']), check('identify', keys)];
    writeFileSync(path.join(journey, 'tests/checks.json'), JSON.stringify({ schema_version: '1.2', checks, fixtures: [] }));
    const identify = { type: 'reply', record, where: { 'stdout.json.books': { row: identity } } };
    writeFileSync(path.join(journey, 'parts/1.json'), JSON.stringify({ rules: { rank, identify } }));
    return lintPart(root, 'library', '1').problems.filter((p) => p.check === 'rank');
  };
  assert.deepEqual(verify(1, row), []);
  assert.match(verify(2, row)[0].text, /rule_field_unknown/);
  assert.match(verify(1, { title, edition: 'East' })[0].text, /rule_field_unknown/);
  assert.match(verify(1, row, ['books.0.title'])[0].text, /rule_field_unknown/);
});

test('shared seeds omit only empty unused hosted collection placeholders', (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-shared-seeds-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const dir = path.join(repo, 'journey');
  const kit = path.join(repo, '.genesis/edd/harness/standins');
  for (const folder of [kit, ...['tests', 'parts', 'environment/standins'].map((k) => path.join(dir, k))]) {
    mkdirSync(folder, { recursive: true });
  }
  const config = { collections: { inbox: [{ id: 'A' }] }, routes: [
    { method: 'GET', path: '/log', action: 'list', collection: 'log' },
    { method: 'POST', path: '/send', action: 'create', collection: 'outbox' },
  ] };
  const seed = { inbox: [], log: [], unused: [], outbox: [], extra: [{ id: 'keep' }] };
  for (const service of ['gmail', 'custom']) writeFileSync(path.join(kit, service + '.json'), JSON.stringify(config));
  writeFileSync(path.join(dir, 'tests/checks.json'), JSON.stringify({
    schema_version: '1.2', behavior_evidence: true, checks: [], fixtures: [],
    journey_case: { instruction: 'Check the inbox', world: 'No messages', expected: 'None' },
  }));
  const world = JSON.stringify({ seed: { gmail: seed, custom: seed } });
  writeFileSync(path.join(dir, 'parts/world.json'), world);
  const target = (svc) => path.join(dir, 'environment/standins', svc + '.json');
  writeFileSync(target('gmail'), JSON.stringify({ collections: { unused: [] } }));
  assert.deepEqual(mergeParts(repo, dir).problems, []);
  assert.deepEqual(JSON.parse(readFileSync(target('gmail'))).collections, { inbox: [], log: [], extra: seed.extra });
  assert.deepEqual(JSON.parse(readFileSync(target('custom'))).collections, seed);
  assert.equal(readFileSync(path.join(dir, 'parts/world.json'), 'utf8'), world);
  assert.deepEqual(mergeParts(repo, dir).written, []);
});
