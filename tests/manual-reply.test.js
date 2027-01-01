import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { reviewEval } from '../src/confirm.js';
import { mergeParts, syncEval, validateEval } from '../src/eval.js';
import { digest } from '../src/project.js';
import { showRun, startRun } from '../src/run.js';
import { CHANGE, dropCheck, editChecks, harborThen, readyProject } from './helpers/edd.js';
import { SUCCESS } from './helpers/run.js';

const assets = fileURLToPath(new URL('../skills/write-eval/assets/', import.meta.url));
const fields = ['reportId', 'rows.code', 'rows.amount', 'explanation'];
const manual = (record) => ({ check: 'c' + record, reason: 'Inspect the report', reply: { record, fields } });

test('the verifier retains only the requested replies and columns, even on a failed business check', (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'edd-reply-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(path.join(folder, 'replies'));
  const record = (n, value) => writeFileSync(path.join(folder, 'replies/000' + n + '.json'), JSON.stringify({
    stdin: 'private request', stderr: 'private stack', argv: ['private argv'], exit_status: 0, stdout: JSON.stringify(value),
  }));
  record(1, { reportId: 'R1', rows: [{ code: 'A', amount: 4 }], explanation: null });
  record(2, { reportId: 'private unrelated report' });
  record(3, { reportId: 'R3', rows: [{ code: 'B', amount: 0, password: 'private' }], secret: 'private' });
  const verify = (lines) => {
    const spec = { checks: [{ id: 'total', role: 'gating', rule: { type: 'reply', record: 1, where: { 'stdout.json.reportId': 'R4' } } }],
      journey: [{ manual: lines }] };
    writeFileSync(path.join(folder, 'checks.json'), JSON.stringify(spec));
    execFileSync('python3', ['-B', path.join(assets, 'checks.py'), '--checks', path.join(folder, 'checks.json'), '--evidence', folder,
      '--out', folder, '--rows', path.join(folder, 'rows')]);
    assert.equal(JSON.parse(readFileSync(path.join(folder, 'nearmiss.json'))).checks.total.real, 'fail');
    const raw = readFileSync(path.join(folder, 'behavior.json'), 'utf8');
    assert.doesNotMatch(raw, /private|password|secret/);
    return JSON.parse(raw).manual_replies;
  };
  assert.equal(verify([{ reason: 'Inspect the page' }]), undefined);
  const lines = [manual(1), manual(3), manual(4)];
  assert.deepEqual(verify(lines), [
    { check: 'c1', record: 1, status: 'complete', observed: { reportId: 'R1', rows: [{ code: 'A', amount: 4 }], explanation: null }, missing: [], omitted: 0 },
    { check: 'c3', record: 3, status: 'partial', observed: { reportId: 'R3', rows: [{ code: 'B', amount: 0 }] }, missing: ['explanation'], omitted: 2 },
    { check: 'c4', record: 4, status: 'unavailable' },
  ]);
  record(3, { reportId: 'R3', rows: [] });
  assert.deepEqual(verify(lines)[1], { check: 'c3', record: 3, status: 'complete',
    observed: { reportId: 'R3', rows: [] }, missing: ['explanation'], omitted: 0 });
});

test('malformed, private, ambiguous or oversized replies cannot establish absence', () => {
  const program = `
import sys, json
sys.path.insert(0, sys.argv[1])
from checks import journey_behavior
line = {"check": "c1", "reply": {"record": 1, "fields": ["message"]}}
def run(text, count=1):
    spec = {"scenario": {"manual": [line] * count}}
    evidence = {"services": {}, "replies": [{"stdout": text}]}
    return journey_behavior(spec, evidence, None)["manual_replies"]
for doc in ['{"message":"x"', '{"message":"a","message":"b"}', '{"message":NaN}', '{"message":1e9999}', '{"message":"�"}', "[" * 2000]:
    assert run(doc)[0]["status"] == "invalid_json"
for doc in ['[]', 'false', 'null', '2', '"text"']:
    assert run(doc)[0]["status"] == "non_object"
for value in [{"private":"text"}, [{"private":"text"}], "Bearer private"]:
    answer = run(json.dumps({"message":value}))
    assert answer[0]["status"] == "partial" and "private" not in json.dumps(answer)
assert run(json.dumps({"message":"字"*25000}, ensure_ascii=False))[0]["status"] == "too_large"
replies = run(json.dumps({"message":"x"*62000}), 5)
assert [entry["status"] for entry in replies] == ["complete"] * 4 + ["too_large"]
assert "observed" not in replies[-1]
line["reply"]["fields"] = ["api_key"]
assert run('{"api_key":"private"}') == [{"status":"invalid_selection"}]
`;
  execFileSync('python3', ['-B', '-c', program, assets]);
});

test('manual reply selections are validated and can be withdrawn during sync', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  editChecks(repo, SUCCESS, (checks) => { checks.schema_version = '1.2'; });
  const dir = path.join(root, 'evals', SUCCESS);
  const part = path.join(dir, 'parts/1.json');
  mkdirSync(path.dirname(part), { recursive: true });
  const checks = () => JSON.parse(readFileSync(path.join(dir, 'tests/checks.json')));
  const save = (entry) => {
    writeFileSync(part, JSON.stringify({ manual: [entry] }));
    return mergeParts(repo, dir);
  };
  const bad = [{ record: true, fields }, { record: 0, fields }, { record: 1.5, fields }, { record: 1, fields, all: true },
    ...[[], ['*'], ['rows.*'], ['stdin'], ['accessToken'], ['rows.api_key'], ['id', 'id'], ['rows', 'rows.amount'],
      ['a.b.c'], ['id', 12], Array.from({ length: 65 }, (_, i) => 'key' + i)].map((fields) => ({ record: 1, fields }))];
  for (const reply of bad) assert.match(save({ ...manual(1), reply }).problems[0].text, /manual reply/);
  assert.deepEqual(save(manual(1)).problems, []);
  assert.deepEqual(checks().scenario.manual[0].reply, manual(1).reply);
  assert.deepEqual(save({ check: 'c1', reason: 'Inspect another source' }).problems, []);
  assert.equal(checks().scenario.manual[0].reply, undefined);
});

test('the reviewed selection identifies a verifier file per trial, without granting a business pass', (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const { reply } = manual(1);
  editChecks(repo, SUCCESS, (checks) => {
    checks.schema_version = '1.2';
    const { then, id } = checks.checks[1];
    checks.scenario.manual = [{ then, check: id, reason: 'Read the report', reply }];
    dropCheck(checks, id);
    checks.fixtures = checks.fixtures.filter((fixture) => fixture.name !== 'review-' + id);
  });
  syncEval(repo, CHANGE);
  const snapshot = () => validateEval(repo, CHANGE).cases.find((p) => p.id === SUCCESS).run_digest;
  const before = snapshot();
  const decision = reviewEval(repo, CHANGE).must_show.must_decide.find((line) => line.code === 'manual_line');
  assert.deepEqual(decision.reply, reply);
  assert.match(decision.message, /rows.amount.*reply 1/);
  const noReport = startRun(repo, CHANGE, { trial: true, case: [SUCCESS], result: true });
  assert.deepEqual(noReport.cases[0].trials[0].manual_reply_evidence, []);
  assert.equal(noReport.cases[0].business_verdict, 'unknown');
  assert.match(noReport.warnings.join(' '), /no manual reply evidence was returned/);
  const payload = JSON.stringify({ manual_replies: [{ record: 1, check: 'c2', status: 'complete', observed: { reportId: 'synthetic-output' } }] });
  harborThen(t, `writeFileSync(path.join(logs,'harbor/trial-1/verifier/behavior.json'), ${JSON.stringify(payload)});`);
  const run = startRun(repo, CHANGE, { trial: true, case: [SUCCESS], result: true });
  const item = run.cases[0];
  assert.deepEqual(item.gating, { pass: 1, fail: 0, unknown: 0 });
  assert.equal(item.business_verdict, 'unknown');
  assert.deepEqual(item.pending_manual[0].reply, reply);
  const [{ file, digest: sha }] = item.trials[0].manual_reply_evidence;
  assert.equal(readFileSync(file, 'utf8'), payload);
  assert.equal(sha, digest(payload));
  assert.doesNotMatch(JSON.stringify(run), /synthetic-output/);
  const record = showRun(repo, CHANGE, { run: run.run_id });
  assert.deepEqual(record.attempts[SUCCESS][0].manual_reply_evidence,
    [{ file: path.relative(path.join(root, 'runs', run.run_id, SUCCESS), file), digest: sha }]);
  assert.deepEqual(showRun(repo, CHANGE, { run: noReport.run_id }).attempts[SUCCESS][0].manual_reply_evidence, []);
  editChecks(repo, SUCCESS, (checks) => { checks.scenario.manual[0].reply.record = 2; });
  assert.notEqual(snapshot(), before);
  editChecks(repo, SUCCESS, (checks) => { checks.scenario.manual[0].reply.fields = ['password']; });
  assert.match(JSON.stringify(validateEval(repo, CHANGE).gaps), /manual reply/);
});
