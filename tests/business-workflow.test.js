import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorkflow } from '../src/business-workflow.js';

const body = `# 退票助手

## Objective

确认退票费用，
并按用户决定处理订单。

## Initial State

- 用户已购票
- 同名乘客持有另一张票

## Workflow

### Stage 1 [find-order] 查询订单

TRIGGER
用户提供订单号，
要求查询退票费用。

PRODUCES order, ticket

EXPECTED
- 显示费用
- 显示对应票号
- **EVIDENCE** reply   ticket.number

### Stage 2 [cancel] 退票

TRIGGER
用户确认退票。
USES order, ticket
PRODUCES receipt

EXPECTED
- 该订单已退票
- **EVIDENCE** bookings
- 退票收据已送达

## Constraints

- 不得重复退款
- **EVIDENCE** payments
- 不得更改其他人的订单
`;

test('workflow preserves ordered outcomes, references and evidence per bullet', () => {
  assert.deepEqual(parseWorkflow(body), {
    version: 2,
    objective: '确认退票费用， 并按用户决定处理订单。',
    initial_state: ['用户已购票', '同名乘客持有另一张票'],
    constraints: ['不得重复退款', '不得更改其他人的订单'],
    constraint_evidence: ['payments', null],
    stages: [
      {
        id: 'find-order', name: '查询订单', requirement: 'REQ-stage-find-order',
        trigger: '用户提供订单号， 要求查询退票费用。',
        expected: ['显示费用', '显示对应票号'], evidence: [null, 'reply ticket.number'],
        uses: [], produces: ['order', 'ticket'],
      },
      {
        id: 'cancel', name: '退票', requirement: 'REQ-stage-cancel',
        trigger: '用户确认退票。', expected: ['该订单已退票', '退票收据已送达'],
        evidence: ['bookings', null], uses: ['order', 'ticket'], produces: ['receipt'],
      },
    ],
  });
});

test('a plain workflow needs no title, ids, references or evidence and keeps ids when reordered', () => {
  const plain = body.replace(/^# .+|^(?:USES|PRODUCES|- \*\*EVIDENCE\*\*).+/gm, '')
    .replace('[find-order] ', '').replace('[cancel] 退票', 'Cancel ticket');
  const workflow = parseWorkflow(plain);
  assert.equal('constraint_evidence' in workflow, false);
  const [first, last] = workflow.stages;
  assert.match(first.id, /^[a-z0-9]+$/);
  assert.notEqual(first.id, last.id);
  assert.deepEqual(first, {
    id: first.id, name: '查询订单', requirement: `REQ-stage-${first.id}`,
    trigger: '用户提供订单号， 要求查询退票费用。',
    expected: ['显示费用', '显示对应票号'], uses: [], produces: [],
  });
  const moved = parseWorkflow(plain.replace('查询订单', 'CANCEL   ticket').replace('Cancel ticket', '查询订单'));
  assert.deepEqual(moved.stages.map(stage => stage.requirement), [last.requirement, first.requirement]);
  assert.throws(() => parseWorkflow(plain.replace('查询订单', 'CANCEL   ticket')), /Duplicate stage id/);
});

function rejects(changes) {
  for (const [from, to, reason] of changes) {
    const input = body.replace(from, to);
    assert.notEqual(input, body);
    assert.throws(() => parseWorkflow(input), reason, `Replacing "${from}" with "${to}" should fail`);
  }
}

test('each required section and field must occur in order with content', () => {
  rejects([
    ['# 退票助手', 'Extra paragraph', /Objective/],
    ['## Objective', '## Introduction', /Objective/],
    [/确认退票费用，[\s\S]*?订单。/, '', /Objective needs/],
    ['## Initial State', '## Workflow', /Initial State/],
    ['- 用户已购票', '用户已购票', /Initial State needs/],
    ['## Workflow', '## Other', /Workflow/],
    [/### Stage 1[\s\S]*?## Constraints/, '## Constraints', /at least one stage/],
    ['### Stage 1', '### Stage 0', /Stage 1/],
    ['### Stage 2', '### Stage 3', /Stage 2/],
    ['[cancel] 退票', '[cancel]', /Stage 2/],
    ['[cancel]', '[Bad_id]', /lowercase slug/],
    ['[cancel]', '[find-order]', /Duplicate stage id/],
    ['TRIGGER', '', /TRIGGER/],
    ['用户确认退票。', '', /TRIGGER needs/],
    ['EXPECTED', 'TRIGGER', /EXPECTED/],
    ['- 显示费用', '-', /EXPECTED needs/],
    ['- 退票收据已送达', '- 退票收据已送达\nUnexpected line', /Constraints/],
    ['## Constraints', '', /Constraints/],
    [/## Constraints[\s\S]*/, '## Constraints', /Constraints needs/],
    ['不得更改其他人的订单', '不得更改其他人的订单\n## Other', /Unexpected content/],
  ]);
});

test('references must name earlier, unique outputs and use the declared row format', () => {
  rejects([
    ['PRODUCES order, ticket', 'USES receipt\nPRODUCES order, ticket', /earlier stage/],
    ['USES order, ticket', 'USES order, unknown', /unknown/],
    ['USES order, ticket', 'USES receipt', /earlier stage/],
    ['USES order, ticket', 'USES ticket, ticket', /distinct/],
    ['USES order, ticket', 'USES', /slugs/],
    ['USES order, ticket', 'USES ticket\nUSES order', /EXPECTED/],
    ['PRODUCES receipt', 'PRODUCES receipt\nUSES ticket', /EXPECTED/],
    ['PRODUCES receipt', 'PRODUCES ticket', /duplicates/],
    ['PRODUCES receipt', 'PRODUCES receipt, receipt', /distinct/],
    ['PRODUCES receipt', 'PRODUCES Receipt', /slugs/],
    ['PRODUCES receipt', 'PRODUCES receipt,', /slugs/],
    ['PRODUCES receipt', 'PRODUCES receipt ticket', /slugs/],
    ['USES order, ticket', '**USES** unknown', /EXPECTED/],
    ['- 显示费用', '- PRODUCES order', /outside the bullet list/],
  ]);
});

test('misplaced, partial and duplicate evidence fails at the source line', () => {
  rejects([
    ['- 用户已购票', '- 用户已购票\n- **EVIDENCE** bookings', /EVIDENCE/],
    ['- 显示费用', '- **EVIDENCE** reply', /EVIDENCE/],
    ['- 不得重复退款', '- **EVIDENCE** payments', /EVIDENCE/],
    ['- **EVIDENCE** bookings', '- **EVIDENCE**', /EVIDENCE/],
    ['- **EVIDENCE** bookings', '- EVIDENCE bookings', /EVIDENCE/],
    ['- **EVIDENCE** bookings', '- **Evidence** bookings', /EVIDENCE/],
    ['- **EVIDENCE** bookings', '- **EVIDENCE** bookings\n- **EVIDENCE** reply', /EVIDENCE/],
  ]);
  const line = body.split('\n').indexOf('- **EVIDENCE** payments') + 1;
  assert.throws(() => parseWorkflow(body.replace('**EVIDENCE** payments', '**EVIDENCE**')), { line });
});
