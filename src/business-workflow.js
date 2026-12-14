import { createHash } from 'node:crypto';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BULLET = /^[-*+]\s+(.+)$/;
const DIRECTIVE = /^[*_`~]*(?:TRIGGER|USES|PRODUCES|EXPECTED|EVIDENCE)\b/;
const STAGE = /^### Stage (\d+)\s+(?:\[([^\]]+)\]\s+)?((?!\[)\S.*)$/;

// A stage can move without changing the identity of its requirement. An
// explicit id also lets the author change its title without changing that id.
function stageId(name) {
  const normalized = name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

// Read the complete Markdown body in order. Keep original line numbers for
// diagnostics even when authors put blank lines between fields.
export function parseWorkflow(body) {
  const raw = body.split('\n');
  const rows = raw.map((text, i) => ({ text: text.trim(), line: i + 1 })).filter(row => row.text);
  let cursor = 0;
  const peek = () => rows[cursor]?.text ?? '';
  const fail = (message) => {
    const line = rows[cursor]?.line ?? raw.length;
    throw Object.assign(new Error(`Workflow line ${line}: ${message}`), { line });
  };
  function expect(text) {
    if (peek() !== text) fail(`Expected "${text}".`);
    cursor++;
  }
  function prose(label) {
    const parts = [];
    while (peek() && !/^(?:#|[-*+](?:\s|$))/.test(peek()) && !DIRECTIVE.test(peek())) {
      parts.push(peek());
      cursor++;
    }
    if (!parts.length) fail(`${label} needs text.`);
    return parts.join(' ');
  }
  function bullets(label) {
    const items = [];
    const evidence = [];
    let bullet;
    while ((bullet = BULLET.exec(peek()))) {
      const text = bullet[1];
      if (/^EVIDENCE\b/.test(text) || /^[*_`~]+EVIDENCE\b/i.test(text)) {
        const marker = /^-\s+\*\*EVIDENCE\*\*\s+(.+)$/.exec(peek());
        if (!marker || label === 'Initial State' || evidence.at(-1) !== null) {
          fail('Write "- **EVIDENCE** value" once directly after an EXPECTED or Constraints bullet.');
        }
        evidence[items.length - 1] = marker[1].replace(/\s+/g, ' ');
      } else {
        if (DIRECTIVE.test(text)) fail('Workflow fields must be on their own lines outside the bullet list.');
        items.push(text);
        evidence.push(null);
      }
      cursor++;
    }
    if (!items.length) fail(`${label} needs at least one nonempty bullet.`);
    return { items, evidence: evidence.some(Boolean) ? evidence : undefined };
  }

  const produced = new Set();
  function references(keyword) {
    if (peek().split(/\s/, 1)[0] !== keyword) return [];
    const ids = peek().slice(keyword.length).split(',').map(id => id.trim());
    if (!ids.every(id => SLUG.test(id)) || new Set(ids).size !== ids.length) {
      fail(`${keyword} needs distinct, comma-separated lowercase slugs.`);
    }
    for (const id of ids) {
      if (keyword === 'USES') {
        if (!produced.has(id)) fail(`USES "${id}" needs an earlier stage that produces it.`);
      } else {
        if (produced.has(id)) fail(`PRODUCES "${id}" duplicates an earlier output.`);
        produced.add(id);
      }
    }
    cursor++;
    return ids;
  }

  if (/^#\s+.+/.test(peek())) cursor++;
  expect('## Objective');
  const objective = prose('Objective');
  expect('## Initial State');
  const initial_state = bullets('Initial State').items;
  expect('## Workflow');
  const stages = [];
  const stageIds = new Set();
  while (peek().startsWith('###')) {
    const number = stages.length + 1;
    const heading = STAGE.exec(peek());
    if (!heading || heading[1] !== String(number)) fail(`Expected "### Stage ${number} [id] Name". The id is optional.`);
    const [, , explicit, name] = heading;
    const id = explicit ?? stageId(name);
    if (!SLUG.test(id)) fail('Stage id must be a lowercase slug.');
    if (stageIds.has(id)) fail(`Duplicate stage id "${id}". Give each stage a distinct [id].`);
    stageIds.add(id);
    cursor++;

    expect('TRIGGER');
    const trigger = prose('TRIGGER');
    const uses = references('USES');
    const produces = references('PRODUCES');
    expect('EXPECTED');
    const { items: expected, evidence } = bullets('EXPECTED');
    stages.push({ id, name, requirement: `REQ-stage-${id}`, trigger, expected, uses, produces,
      ...(evidence && { evidence }) });
  }
  if (!stages.length) fail('Workflow needs at least one stage.');
  expect('## Constraints');
  const { items: constraints, evidence } = bullets('Constraints');
  if (peek()) fail('Unexpected content after Constraints.');
  return { version: 2, objective, initial_state, constraints, stages,
    ...(evidence && { constraint_evidence: evidence }) };
}
