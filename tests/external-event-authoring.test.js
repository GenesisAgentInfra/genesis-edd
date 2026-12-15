import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { eventProblem } from '../src/external-events.js';

test('the documented external event stays in the case and preserves a single caller record', () => {
  const skill = new URL('../skills/write-eval/', import.meta.url);
  const doc = readFileSync(new URL('references/external-events.md', skill), 'utf8');
  const fragment = JSON.parse(doc.match(/```json\n([\s\S]*?)\n```/)[1]);
  assert.equal(fragment.external_events.length, 1);
  const result = JSON.parse(execFileSync('python3', ['-I', '-B', '-c', `
import json, sys
sys.path.insert(0, "scripts")
from authoring import case, stage

request = {"task": "Send the follow-up only after approval."}
needs = [("slack", "POST /chat.postMessage"), ("slack", "GET /conversations.replies"), ("resend", "POST /emails")]
args = ([request], "C1 is empty", "One approved follow-up", [stage(1, ["send-s1"], needs)])
assert "external_events" not in case(*args)
for invalid in (None, {}, [], [{}] * 33):
    try:
        case(*args, external_events=invalid)
    except ValueError:
        continue
    raise AssertionError(invalid)
print(json.dumps(case(*args, **json.load(sys.stdin))))
`], { cwd: skill, input: JSON.stringify(fragment), encoding: 'utf8' }));
  assert.deepEqual(result.external_events, fragment.external_events);
  assert.equal(eventProblem(result.external_events, result.services), undefined);
  assert.equal(result.instruction, '{"task":"Send the follow-up only after approval."}');
  assert.deepEqual(result.stages.map((stage) => stage.record), [1]);
});
