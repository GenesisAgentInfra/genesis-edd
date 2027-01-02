import { spawnPython } from './python.js';
import { packageViews } from './scenario-set.js';
import { eventProblem, eventSeed, protectedRoutes } from './external-events.js';
// eval plan: what the lead hands on once the kit and the packages are laid
// out. Use the prepared providers, or fill legacy kits from the Spec's
// EVIDENCE. Each package gets its Compose file from the kit's stand-in
// configs and a verifier entry that runs checks.py; the scenarios are split
// into groups, and each group gets a worker brief, a reviewer brief and an
// answer file that hold only that group's lines. Read-only but for those
// files, the notes it generates (PROJECT.md, Task.md) and the fixture it
// writes from the rules once there are rules.
import { spawnSync } from 'node:child_process';
import { replaySeedProblems } from './web-replay.js';
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hostedCompatibility } from './instabox.js';
import { liveBrowserNeeds } from './capabilities.js';
import { bindingProblem, bindFixtureKeys } from './bindings.js';
import { checkLookups, lookupProblem } from './lookups.js';
import { ROOT, digest, localPath, readJSON } from './project.js';
import { acrossAttempts, compareAttempts } from './stability.js';
import { MARK, composeText, providerOrigin } from './compose.js';
export { composeText } from './compose.js';
import { catalogProvider, mockCatalog, runtimeStandins } from './mock-catalog.js';
import { runtimeAgent, runtimeProblem } from './runtime-harness.js';
import { changeRuntime, checkKitRuntime } from './prepare.js';
import {
  TEMPLATE_MARK, inspectStages, requiresBrowser, isLive, liveBrowserProblem, workflowPackageProblem, eddDirectory, expandRecipe, findScenario,
  instructionForm, journeyCheckOwner, kitDirectory, packageSteps, readCases, requireSpec, requiresObservation,
  replyEvidenceReview, reviewFile, reviewLineKey, scopeReviewLines, sealedCompose, thenKey,
} from './eval.js';

// The first line of a note plan wrote (the kit's PROJECT.md, a package's
// Task.md), which plan may write again: without it the note is the author's.
const NOTE_MARK = '<!-- written by eval plan: remove this line to keep your own edits -->';
const CLI = `node ${path.join(ROOT, 'bin/genesis-edd.js')}`;
const ASSETS = path.join(ROOT, 'skills/write-eval/assets');
const CHECKS_PY = path.join(ASSETS, 'checks.py');
const AUTHOR_SCRIPTS = path.join(ROOT, 'skills/write-eval/scripts');
// A kit stand-in config is a Compose service of the same name.
const SERVICE = /^[a-z0-9][a-z0-9_-]*$/;
// An EVIDENCE value that names a service, not reply or human.
const isService = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value) && !['reply', 'human'].includes(value);
// The host's small model writes, its main model reviews, each at the reasoning effort its
// well-defined task needs: a worker fills a brief the CLI checks, a reviewer judges each line.
const MODELS = { worker: { claude: 'haiku', codex: 'luna' }, reviewer: { claude: 'main', codex: 'main' } };
const EFFORT = { worker: 'low', reviewer: 'medium' };
// The positive fixture eval sync and eval plan write from the rules, which
// stays theirs while its entry keeps this note.
const FIXTURE = 'journey';
const GENERATED = 'generated from the rules';
const FIXTURE_FILE = `tests/fixtures/${FIXTURE}.sh`;
const FIXTURE_MARK = `# Written from the rules of tests/checks.json while the fixture ${FIXTURE} keeps the note "${GENERATED}".`;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const relative = (repo, file) => path.relative(repo, file).split(path.sep).join('/');
// The answer files under review/, 1.json, 2.json and so on, in group order.
const numbered = (folder) => {
  let files = [];
  try { files = readdirSync(folder).filter((file) => /^\d+\.json$/.test(file)); } catch { /* none */ }
  return files.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
};

// The verifier entry of a package whose checks are rules: the shipped helper,
// then checks.py on the evidence; eval sync copies both into tests/.
const TEST_SCRIPT = `#!/bin/sh
here=$(dirname "$0")
. "$here/genesis.sh"
python3 "$here/checks.py" --checks "$here/checks.json" --evidence /evidence --rows "$GENESIS_ROWS" --out "$GENESIS_OUT"
finish
`;

// The kit's stand-in configs, standins/<svc>.json, with the variables that
// hand main each service's address and token. A file that cannot be one is
// left out with a warning.
function kitStandins(kit, warnings) {
  const folder = path.join(kit, 'standins');
  let files = [];
  try { files = readdirSync(folder).filter((file) => file.endsWith('.json')).sort(); } catch { /* none */ }
  return files.flatMap((file) => {
    const name = file.slice(0, -'.json'.length);
    if (!SERVICE.test(name)) {
      warnings.push(`.genesis/edd/harness/standins/${file} is left out: its name is no Compose service name (lowercase letters, digits, - and _).`);
      return [];
    }
    let config;
    try { config = readJSON(path.join(folder, file)); } catch (error) { config = error; }
    if (!isRecord(config)) {
      warnings.push(`.genesis/edd/harness/standins/${file} is left out: it is no JSON object${config instanceof Error ? ` (${config.message.split('\n')[0]})` : ''}.`);
      return [];
    }
    // The launch contract may name the variables (url_env, token_env).
    const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const variable = (field, fallback) => (typeof config[field] === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(config[field]) ? config[field] : fallback);
    return [{ name, config, url: variable('url_env', `${prefix}_URL`), token: variable('token_env', `${prefix}_TOKEN`) }];
  });
}

// The scenarios a package walks, the journey's in walking order or its one
// scenario, each with its GIVEN and WHEN lines and its THEN and AND lines,
// every line with the gating checks bound to it, where its result is
// observed (the Spec's EVIDENCE, else supported check bindings) and
// the user's reason when the user judges it.
function scenariosOf(handoff, { id, checks }) {
  const gating = list(checks.checks).filter((check) => isRecord(check) && check.role === 'gating');
  const owner = Array.isArray(checks.journey) ? journeyCheckOwner(handoff, checks) : null;
  const rows = [];
  const scenarios = (owner ? checks.journey : [checks.scenario]).filter(isRecord).map((entry) => {
    const match = findScenario(handoff, entry.requirement, entry.name);
    const found = match?.scenario ?? null;
    const statement = typeof match?.requirement.statement === 'string' ? match.requirement.statement.trim() : '';
    const manual = new Map(list(entry.manual).filter(isRecord).map((line) => [thenKey(String(line.then ?? '')), line.reason]));
    const seen = new Set();
    const lines = list(found?.then).flatMap((text, at) => {
      const key = thenKey(String(text));
      if (seen.has(key)) return [];
      seen.add(key);
      const bound = gating.filter((check) => check.intent === entry.requirement
        && (thenKey(String(check.then ?? '')) === key || list(check.then_group).some((line) => thenKey(String(line)) === key))
        && (!owner || owner(check, text) === entry));
      // The Spec's EVIDENCE marker: a service, human, or reply with the paths of the reply's fields it names.
      const marked = list(found?.evidence)[at];
      const [mark, ...fields] = typeof marked === 'string' ? marked.trim().split(/\s+/) : [];
      const bindings = checks.schema_version === '1.1' ? [] : bound;
      const evidence = mark ?? bindings.map((check) => check.evidence).find((value) => typeof value === 'string') ?? null;
      const replyFields = mark === 'reply' && fields.length ? fields : bindings.map((check) => check.reply_fields).find(Array.isArray) ?? [];
      const line = { text, manual: manual.get(key) ?? null, checks: bound.map((check) => check.id), evidence, replyFields };
      rows.push({ package: id, requirement: entry.requirement, scenario: entry.name, then: text, line });
      return [line];
    });
    return { requirement: entry.requirement, statement, name: entry.name, found: Boolean(found), given: list(found?.given), when: list(found?.when), lines };
  });
  // Scope before splitting into groups. Matching text can belong to two
  // different reviewers, and moving a scenario must not change its identity.
  const scopes = scopeReviewLines(rows);
  rows.forEach(({ line }, i) => { line.scope = scopes[i]; });
  return scenarios;
}

const scenarioText = (scenarios) => scenarios.map((item, index) => [
  `### ${index + 1}. ${item.requirement}: ${item.name}`,
  ...(item.statement ? [`REQUIREMENT ${item.statement}`] : []),
  ...(item.found ? [] : ['This scenario is not in the current Spec export.']),
  ...item.given.map((line) => `GIVEN ${line}`),
  ...item.when.map((line) => `WHEN ${line}`),
  ...item.lines.map((line, at) => `- ${at ? 'AND' : 'THEN'} ${line.text} → ${line.checks.length ? `${line.checks.join(', ')} (evidence: ${line.evidence ?? 'not given'}${line.replyFields.length ? `; reply fields ${line.replyFields.map((field) => `stdout.json.${field}`).join(', ')}` : ''})`
    : line.manual ? `judged by the user: ${line.manual}` : 'no check'}`),
].join('\n')).join('\n\n');
// Each requirement of the Spec export as one line, its id and statement.
const specTerms = (handoff) => list(handoff?.requirements).filter((entry) => isRecord(entry) && typeof entry.statement === 'string')
  .map((entry) => `- ${entry.id}: ${entry.statement.trim()}`).join('\n') || 'The Spec export states none.';
const groupChecks = (group) => group.scenarios.flatMap((scenario) => scenario.lines.flatMap((line) => line.checks));

// The kit's and the package's config of a stand-in merged as standin.py
// merges them: collections replace by name, headers merge, the seed's routes
// are tried first.
function mergedConfig(config, seed) {
  const own = isRecord(seed) ? seed : {};
  const of = (holder, key) => (isRecord(holder[key]) ? holder[key] : {});
  return {
    collections: { ...of(config, 'collections'), ...of(own, 'collections') },
    headers: { ...of(config, 'headers'), ...of(own, 'headers') },
    routes: [...list(own.routes), ...list(config.routes)].filter(isRecord),
  };
}
const readSeed = (directory, service) => { try { return readJSON(path.join(directory, 'environment/standins', `${service}.json`)); } catch { return {}; } };

// The stand-in services as the worker reaches and reads them: in full, with
// routes, one sample item per collection and the operations a recipe names,
// for the services the group's lines are observed at; the others in a line
// each, for the seed the GIVEN lines may need.
// What a list route keeps of its collection: the items whose fields equal
// request values (match), hold its search text, or meet its filter; nothing
// when it answers them all.
function routeNarrowing(route) {
  if (route.action !== 'list') return '';
  const parts = [
    ...Object.entries(isRecord(route.match) ? route.match : {}).map(([field, ref]) => `${field} = ${ref}`),
    ...(isRecord(route.search) ? [`search ${route.search.from}${route.search.terms ? ' (query syntax)' : ''}`] : []),
    ...(isRecord(route.filter) ? [`filter ${route.filter.from}`] : []),
  ];
  return parts.length ? `, by ${parts.join(', ')}` : ', all items';
}

// The declared routes and example field names are enough for most authors.
// Omit example values and headers so a brief never copies credentials.
function protocolDigest(name, config) {
  const collections = Object.entries(config.collections ?? {}).map(([collection, items]) => {
    const example = list(items).find(isRecord);
    return example ? `${collection}(${Object.keys(example).join(',')})` : collection;
  });
  const routes = list(config.routes).filter((route) => isRecord(route) && (route.collection || route.protocol)).map((route) => {
    if (!route.collection) return `${route.method ?? 'GET'} ${route.path}`;
    const related = isRecord(route.related) ? ` + ${route.related.collection} on ${route.related.from}=${route.related.key}` : '';
    return `${route.method ?? 'GET'} ${route.path} → ${route.action} ${route.collection}${related}`;
  });
  if (config.mcp) routes.push('POST /mcp');
  return `- ${name} records: ${collections.join('; ') || 'none'}.\n  Routes: ${[...new Set(routes)].join('; ') || 'none'}. See .genesis/edd/harness/standins/${name}.json for full recipes or custom projections.`;
}

// Count the kit rows before any package overrides, even when replanning a
// synced journey. kitStandins already returns services in filename order.
function kitDefaultsText(standins, shared) {
  const bound = new Set(list(shared.services));
  const rows = standins.filter(({ name }) => bound.has(name)).map(({ name, config }) => {
    const collections = isRecord(config.collections) ? config.collections : {};
    const counts = Object.keys(collections).sort().filter((key) => list(collections[key]).length)
      .map((key) => `${key}=${collections[key].length}`);
    return `- ${name}: ${counts.join(', ') || 'none'}`;
  });
  if (!rows.length) return '';
  return `## Kit defaults (row counts for non-empty collections)
${rows.join('\n')}

Collections omitted from the package seed inherit their kit rows, even when the seed sets other collections in the same service. A supplied array replaces the whole collection. Use \`[]\` to clear a collection only when it must start empty. If only some rows conflict, keep the other required rows in the replacement array.
Check inherited rows against the initial world and every GIVEN, including what must be absent. Report conflicts to the lead.
`;
}

function standinText(standins, { directory, seeds, full, compact = false }) {
  const described = standins.map(({ name, config, url, token }) => {
    const merged = mergedConfig(config, readSeed(directory, name));
    const keys = new Map(Object.keys(merged.collections).map((collection) => [collection, new Set()]));
    for (const route of merged.routes.filter((entry) => typeof entry.collection === 'string' && entry.action !== 'list')) {
      if (!keys.has(route.collection)) keys.set(route.collection, new Set());
      keys.get(route.collection).add(route.key ?? 'id');
    }
    const collections = [...keys].map(([collection, fields]) => `${collection} (key ${[...fields].join(', ') || 'id'})`);
    if (compact && !full.has(name)) return { brief: protocolDigest(name, config) };
    if (!full.has(name)) return { brief: `- ${name}: \`$${url}\`, token \`$${token}\`, config .genesis/edd/harness/standins/${name}.json; collections ${collections.join(', ') || 'none'}.` };
    const operations = isRecord(config.operations) ? Object.entries(config.operations).filter(([, operation]) => isRecord(operation)) : [];
    if (compact) return { full: [
      protocolDigest(name, config),
      `  Operations: ${operations.map(([op, value]) => op + '(' + Object.keys(value.params ?? {}).join(', ') + ')').join(', ') || 'none'}.`,
    ].join('\n') };
    return { full: [
      `### ${name}`,
      `- Address \`$${url}\` (${providerOrigin(name, config)}), token \`$${token}\` (genesis-test-${name}). Config .genesis/edd/harness/standins/${name}.json.`,
      ...(typeof config.note === 'string' ? [`- ${config.note}`] : []),
      `- Ledger /evidence/services/${name}.jsonl, final state /evidence/services/${name}.state.json, state at start /evidence/services/${name}.initial.json.`,
      `- Seed data: ${seeds}/${name}.json, which eval sync writes from the parts, merged after the kit's config.`,
      `- Required headers: ${Object.keys(merged.headers).length ? Object.entries(merged.headers).map(([key, value]) => `${key}: ${value}`).join('; ') : 'none'}.`,
      `- Routes: ${merged.routes.length ? merged.routes.map((route) => `${route.method ?? 'GET'} ${route.path}${route.action ? ` (${route.action} ${route.collection}${routeNarrowing(route)})` : ''}`).join('; ') : 'none'}.`,
      `- Collections, each with one sample item:${collections.length ? '' : ' none.'}`,
      ...[...keys.keys()].map((collection) => `  - ${collection}: ${list(merged.collections[collection]).length ? JSON.stringify(merged.collections[collection][0]) : 'no item yet'}`),
      `- Operations, for a recipe {"op": "${name}.<operation>", "args": {...}}:${operations.length ? '' : ' none.'}`,
      ...operations.map(([operation, { params, request }]) => `  - ${operation}(${isRecord(params) ? Object.entries(params).map(([param, text]) => `${param}: ${text}`).join('; ') : ''})`
        + `${isRecord(request) ? `: ${request.method ?? 'GET'} ${request.path ?? ''}` : ''}`),
    ].join('\n') };
  });
  const others = described.filter((entry) => entry.brief).map((entry) => entry.brief);
  return [...described.filter((entry) => entry.full).map((entry) => entry.full),
    ...(others.length ? [`Other stand-ins, for GIVEN data and read receipts (collection and record key):\n${others.join('\n')}`] : [])].join('\n\n');
}

// The rule types checks.py decides, as it lists them.
function ruleTable(warnings) {
  const listed = spawnPython([CHECKS_PY, '--list'], { encoding: 'utf8' });
  if (listed.status === 0 && listed.stdout.trim()) return listed.stdout.trim();
  warnings.push(`\`python3 checks.py --list\` gave no rule table (${listed.error?.message ?? listed.stderr?.trim() ?? `exit ${listed.status}`}), so the briefs point to ${CHECKS_PY} instead.`);
  return `Read the rule types in ${CHECKS_PY} (python3 checks.py --list).`;
}

// How a stand-in routes, answers and changes its state, as standin.py
// documents it: the part of its docstring from routing to the ledger.
function standinRules(warnings) {
  const file = path.join(ASSETS, 'standin.py');
  const text = readText(file) ?? '';
  const start = text.indexOf('Routes are tried in order');
  const end = text.indexOf('`--ledger FILE`');
  if (start >= 0 && end > start) return text.slice(start, end).trim();
  warnings.push(`standin.py's docstring no longer reads as eval plan expects, so the briefs point to ${file} for how a stand-in answers.`);
  return `Read how a stand-in answers in the docstring of ${file}.`;
}

// The forms a correct program may take for the same effect, which a rule
// accepts (workers) and whose refusal makes a rule stronger (reviewers).
const FORMS = 'equivalent representations allowed by the contract, extra unrelated records, and any ordering the requirement allows';
const MISSES = 'Bind the result to the correct entity, value and relationship. Compare structured identities as whole values (resource_url for a web resource independent of its fragment); use explicit equivalents allowed by the contract. For several properties of one record, require them on the same record. A mention can prove that text appears, not which object it identifies, its status, or a completed action.';
const ONE_RUN = 'The journey is one run: every scenario\'s requests and every group\'s seed share the stand-ins and the reply records. A rule names the line\'s own subject (its items\' ids, its recipient), so what another scenario sends or seeds neither passes nor fails it.';

// The kit's adapter, which starts the program from instruction.md, as its
// module docstring describes it, and the form harness.json gives its lines:
// { file, doc, line }, or null.
function adapterOf(kit, harness) {
  const module = typeof harness?.agent === 'string' ? harness.agent.split(':')[0] : null;
  if (!module || !/^[\w.]+$/.test(module)) return null;
  const file = path.join(kit, `${module.replace(/\./g, '/')}.py`);
  const text = readText(file);
  if (text === null) return null;
  const doc = text.match(/^(?:\s*#[^\n]*\n|\s*\n)*\s*[rRuU]?("""|''')([\s\S]*?)\1/)?.[2]?.trim() ?? null;
  return { file, doc, text, line: instructionForm(kit).form?.source ?? null };
}

// Where eval sync writes a group's part and its merged checks in the
// group's review brief.
export const MERGED_OPEN = '<!-- merged: eval sync writes this section -->';
export const MERGED_CLOSE = '<!-- /merged -->';

const LEGACY_PARTS_FORMAT = `    {"rules": {"<check>": RULE or {"recipe": {"op": "<service>.<operation>", "args": {...}}}},
     "manual": [{"check": "<check>", "reason": "why only a person can judge this line"}],
     "seed": {"<service>": {"<collection>": [items]}},
     "instruction": "what the user says to the agent for these scenarios"}`;

// How a part's rules, manual entries, seed and instruction are written: the
// same for its worker and for the reviewer who amends it.
function partFormat(group) {
  if (!group.item.checks.journey_case) return LEGACY_PARTS_FORMAT;
  return '{"rules": {"<check>": RULE or {"recipe": {...}}}, "manual": [], "seed": {"<service>": {"<collection>": [items]}}}';
}

// Every author needs to see which earlier stage owns a value, even if their
// group only checks its later use. These details stay out of instruction.md.
function workflowText(workflow) {
  if (!workflow) return '';
  const bullets = (items) => items.map((item) => `- ${item}`).join('\n');
  return `## Frozen Workflow
${workflow.objective}

### Initial state
${bullets(workflow.initial_state)}

${workflow.stages.map((stage, i) => [
    `### Stage ${i + 1} [${stage.id}] ${stage.name} (${stage.requirement})`,
    `TRIGGER ${stage.trigger}`,
    ...(stage.uses.length ? [`USES ${stage.uses.join(', ')}`] : []),
    ...(stage.produces.length ? [`PRODUCES ${stage.produces.join(', ')}`] : []),
    'EXPECTED', bullets(stage.expected),
  ].join('\n')).join('\n\n')}

### Constraints across the whole run
${bullets(workflow.constraints)}

Keep this order even when stages share a caller record. Trace each USES value back to the actual PRODUCES result. Leave generated values out of the initial world. Check constraints across all stages, even though their checks appear under the last stage.

`;
}

function externalEventsText(events) {
  if (!events?.length) return '';
  return `
### Frozen external events (\`journey_case.external_events\`)
\`\`\`json
${JSON.stringify(events, null, 2)}
\`\`\`
The simulator performs each \`action\` once after the first successful \`when\` match. Keep these events and their results out of caller input and initial records.
The verifier requires a successful read after delivery. Its response at \`observe.at\` must contain the action receipt value selected by \`observe.equals\`, directly or in a list.
Every attempt matching a \`before\` operation, including failed attempts, must follow that read. Each listed operation must succeed at least once.
The gating check identified by \`check\` passes only if its business rule and all linked events pass. Review both together before flagging missing coverage.
`;
}

function sharedCaseText(group) {
  const shared = group.item.checks.journey_case;
  if (!shared) return '';
  const livePages = liveBrowserNeeds(shared).length > 0;
  return `${workflowText(group.workflow)}${group.item.checks.scenario_set ? 'Scenario trigger: ' + group.item.checks.scenario_set.find((r) => 'journey-' + r.id === group.item.id).trigger + '\n' : ''}## Shared business case
Caller input, already bound to this package:
${shared.instruction}

${shared.stages ? 'Stage bindings (never send these to the program): ' + JSON.stringify(shared.stages) +
  '\nCompare each binding with the frozen WHEN. A human review does not supply an absent event. Report a missing trigger as vacuous.' : ''}
${shared.stages?.some((stage) => stage?.handoff?.required === true) ? 'At run time each required handoff adds an independent gate on the exact callback input, selected message, literal target, mapped content, one 2xx on the entire dedicated route, and invocation order. Author and review the ordinary checks for business acceptance, prohibited channels and resulting state alongside this gate. A handoff alone cannot prove external delivery or a human decision. Do not invent a matching rule or manually recheck a field the gate fully covers.\n' : ''}Initial world and entity identities:
${shared.world}

${livePages ? 'Each browser binding with an origin requires human review of the recorded visit. Do not access or seed live pages during authoring. A simulated seed cannot establish the contents of a live page. Flag unavailable prerequisites before proof. Seed only simulated services, including any separate API with the same name.\n\n' : ''}Expected observable result:
${shared.expected}
${shared.lookups?.length ? 'Public lookups (not caller input): ' + JSON.stringify(shared.lookups) + '\nCheck that each required source row survives these filters and projections. Use actual public request shapes, including expansions. Never change the business conditions to fit a filter.' : ''}

Every group evaluates this same run. Reuse these identities and the application's public entry point. Put discoverable facts in the service the real program reads. Name an unexercised requirement in review.
${externalEventsText(shared.external_events)}`;
}

const manualReplyHint = 'When a person must inspect a recorded JSON reply from a fixed invocation, add "reply":{"record":1,"fields":["reportId","rows.amount"]} to the manual entry using the actual invocation and public fields. Retain only necessary scalar fields or named columns for review in behavior.json. Never select secrets. Without a selection, the verifier keeps no report for that manual line.';

function partRules({ group, checks, record }) {
  return `- rules: one entry for each check of this group (${checks.join(', ') || 'none'}): a rule from Rule types, or a recipe, which eval sync turns into the operation's rule with your args. An operation's rule accepts every form the protocol allows for the same effect, so take a recipe wherever an operation states what the line states.
- manual: instead of a rule, for a check of this group whose line only a person can judge; the user judges it. A line listed as judged by the user has no check and needs no entry (only its seed and instruction). A line observed at a service or in the reply gets a rule or a recipe, on the GIVEN data for this case; if you find no field that decides it, write your best rule and say why in your report.
- ${replyEvidenceReview}
${record && group.item.checks.journey_case ? '- ' + manualReplyHint : ''}
- seed: the items the GIVEN lines need in a stand-in at start. Use the kit sample as the item shape. For a large sample, copy it programmatically and override its identity, relationships and scenario facts before writing the part. Reuse an existing identity when the journey continues the same entity. ${group.item.checks.journey_case ? 'Use the shared world identifiers on the matching source, reply and destination; create separate records only for distinct people or objects required by this case.' : `The key of each scenario-local item starts with \`g${group.n}-\`, or, where the protocol's ids have a fixed form (numbers, UUIDs), keeps that form with ${group.n} in it.`} A time the program must find recent is \`{"$now": "-2d"}\` (see How a stand-in answers), never a fixed date. The sample items are the kit's own and in the stand-in for every group already: copy their fields, never their keys, and never make one a scenario's item. Seed what the GIVEN says in the Spec's own terms (its product, its users), so a correct program does with each item what the line says. A resource the program's environment names (its database, the user who approves) keeps the id the adapter gives it; another group may give the same item, and eval sync keeps one where both are alike. eval sync adds your items after the other groups'.
${group.item.checks.journey_case ? '- The lead owns the caller input. Write only the rules, manual judgments and seed for this case.' : `- instruction: the user's words to the agent for these scenarios, in their order, in the form the adapter reads (How the program is started), as the user would say them; never mention checks, expected results or scoring. Give the program only what the caller would know at this step. Keep facts it must obtain, select or compute in the environment; include an identifier in the input when the caller actually supplies it. eval sync joins the groups' words in journey order into instruction.md.`}
Edit nothing else. eval sync writes the positive fixture from the rules: a recipe's request, or a request built from the rule, is what a correct program sends. ${record ? 'A reply of the program is recorded by /opt/record.py, one record per start of the program. A reply rule reads exit_status, signal, and stdout.json fields only where its line names them (the Spec fixes them, shown after the check) or the launch contract fixes them; otherwise a reply outcome other than the exit status is manual.' + (group.item.checks.journey_case ? ' Pick the actual invocation from the fixed input (record: 1 is the first); for a lookup required during that invocation, use the same record selector on the read. Never invent another caller request.' : ' It picks its record by what the program was asked, `"record": {"where": {"stdin": {"mentions": "<words only that scenario\'s instruction holds>"}}}`, never by a number, which depends on the other groups.') : 'The kit has no environment/record.py, so no reply of the program is recorded: a line observed only in the reply is manual.'}
- A line about what a record holds afterwards is a \`state\` rule on the final state, which the stand-in stores alike for every form the protocol allows (How a stand-in answers: complete); a line about what is sent is an \`effect\`.
- When the agent must discover a record in the environment and report it, combine a read of each required source record AND the reply outcome in a single all rule. read.item names identifying fields in the actual service response. For a fresh lookup required by this invocation, set read.record to its reply selector: an earlier call's receipt cannot satisfy it. A successful request with an empty result is insufficient. Caller-supplied data or a pure computation needs only a recorded reply. When your part also seeds services, explain this exception in the part field reply_only, mapping that check id to a verbatim excerpt of the caller data sufficient to produce the result. A request to find data supplies no such facts. For an external action use its service receipt or resulting state, with the relevant actor, target and outcome.
- A prohibition or unchanged-state assertion needs evidence that its step actually ran. Join it with a positive service observation, or a recorded invocation selected by its own input with the expected exit status AND a contract-defined business acknowledgement. A process can exit zero after reporting an error. When the reply contract has no such acknowledgement, use the service receipt for the triggering step or leave the limitation visible.
- Common misses: ${MISSES}
- Accept every form a correct program may take for the same effect (${FORMS}): \`any\`, \`compare\`, \`*\` and \`mentions\` say so; a \`*\` may stand for the list positions the Spec names when the line leaves their order free. Require each condition the line states, with \`all\` where it states several and a list of texts in \`mentions\` where one message must name several things, and nothing it does not.
- ${ONE_RUN}`;
}

// How the kit's adapter starts the program from instruction.md, in its own
// words, and the form each instruction line takes.
// An adapter up to this size goes into the briefs whole, so no worker or
// reviewer opens it for the environment it gives the program.
const ADAPTER_INLINE = 8000;

function startText({ repo, adapter }) {
  return adapter ? `The kit's adapter, ${relative(repo, adapter.file)}, starts the program from instruction.md${adapter.text.length <= ADAPTER_INLINE ? `. The whole file, with the environment it gives the program, such as the ids of the user's own resources:\n\n\`\`\`python\n${adapter.text.trimEnd()}\n\`\`\`` : adapter.doc ? `. In its own words:\n\n${adapter.doc.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')}\n\nThe environment it gives the program, such as the ids of the user's own resources, is in that file; read it when a GIVEN line names such a resource.` : '; read that file for the form of instruction.md it reads and the environment it gives the program.'}${adapter.line ? `\n\nEvery non-empty line of your instruction matches \`${adapter.line}\` (harness.json's instruction_line); eval sync refuses one that does not.` : ''}` : 'The kit names no adapter module in harness.json yet; the launch contract says how the program reads its input.';
}

// Two independent outputs describe a shared journey: the initial environment
// and the expectations on the candidate. Their authors can start together.
function fixedBrief({ name, repo, group, standins, rules, answer }) {
  const folder = relative(repo, group.item.directory);
  const part = `${folder}/parts/${group.n}.json`;
  const contracts = standinText(standins, { directory: group.item.directory, full: group.services, compact: true });
  const authorHelp = `Generate the part with one short Python program. Use sys.path.insert(0, ${JSON.stringify(AUTHOR_SCRIPTS)}); from authoring import binding, ref, discovered, reply, reply_rows, reply_resources, save_part, effect, no_effect, order, state, update.
Reuse (service, route) pairs. effect(2,"books","PATCH /books/{id}",{"path.id":"B4","response.id":"B4"}) matches one or more successful calls. Add count=1 for exactly one. A count filtered by content permits extra writes of different content. When the Spec forbids extras require a second count over the entire prohibited scope, including other targets where relevant. Use None for run-wide counts. no_effect takes the same arguments except count. order(a,b) accepts two effects without counts. state("books","items","B4",{"status":"open"}) checks the final state.
When the protocol carries a structured control in a list use a row, e.g. {"body.sections.*.controls":{"row":{"kind":"button","action":"reserve"}}}. If the control requires a nonblank string payload, add "value":{"nonblank":true} to that row. Use {"present":true} for existence alone. Do not require one exact presentation or one request per item unless the contract does. Verify the relevant business request to the correct recipient. A receipt mentioning a button is not actionable.
Use update(2,"books","PATCH /books/{id}",{"response.id":"B4"},"status","open") to require the exact same field in the request and service response for that target. Include parent and relationship keys as needed. When that field is sufficient but the Spec permits e.g. a free-form note instead, add review="Check if another field records the change". A successful scoped update omitting the requested field then remains unknown. Wrong explicit values and missing actions still fail. For ordered writes use order(trigger, update(...)) with the complete target, request and response. If no matching write may precede the trigger, set every_then=True and scope the matcher to all relevant invocations. For allowed forms use any over complete orders. A separate target-only order can match an unrelated later write. Use this only if an exact paired update establishes the objective result. Never convert interpretation, configuration metadata, or a mention to success. For an actionable request inspect its structured controls and destination, not a keyword. For a list identifying linked resources use reply_resources(1, "stdout.json.books.*.url", [first_url, second_url]). It handles fragments and ordering. For a resource with known equivalent addresses, give its list of aliases in place of one URL. Keep literal equality only for a required exact string. For lists of records use reply_rows(1, "stdout.json.books", [{"id":"B4"},{"id":"B3"}], before={"id":"B2"}). Omit before for unordered membership. For equivalent labels pass compare={"user":"handle","region":"casefold","url":"resource_url"} to reply_rows to apply the modes to both row and before selectors. Only normalize fields whose semantics permit it. For relative order involving non-unique labels, reuse each full identity row from another check of the very same array and numbered reply. It must include a field declared for the ranking, and the peer must declare every field of that same literal row. Use reply_rows with those exact identities and a before selector. A single label shared by multiple entities cannot establish their ranks. Leave unrelated fields out. For example discovered(1, [("catalog","books",{"id":"B4"})], reply(1, {"stdout.json.id":"B4"})) emits real same-invocation read + result rules. Reuse source lists and functions across lines. save_part(path, {"rules":rules,"manual":manual,"reply_only":facts}) atomically writes standard JSON. The shipped verifier reads only the JSON.
`;
  const common = `${sharedCaseText(group)}
${scenarioText(group.scenarios)}
Read each REQUIREMENT together with its scenario. If a method, source, execution location or tool is mandatory, check the method as well as the result. Demand independent evidence from the specified step. A URL in a reply, an API lookup or unrelated footage cannot establish browser navigation. If the harness lacks this evidence, keep observable checks and report the exact gap. Never silently substitute another method or require an unstated one.
The environment author owns all initial records in ${folder}/parts/world.json. Put all checks for this group in ${part}. Do not change the instruction, world, or the Spec.
Use one entry per check in {"rules": {"<id>": RULE or {"recipe":{"op":"<service>.<operation>","args":{}}}}, "manual": [{"check":"<id>", "reason":"what a human must observe"}], "reply_only": {}}.
When an action or prohibition applies to one caller input, set record on its effect or no_effect rule. Check that a matching write during a different invocation cannot satisfy the required step. Omit record for a run-wide count or prohibition.
Check each reply path and value type against the public output contract, including manual observations. A field name alone does not specify a boolean, string, or list. When its type is unspecified, use a documented observable instead and leave interpretation to review. Never assume a URL in a reply proves a browser was used.
${replyEvidenceReview}
${manualReplyHint}
When the Spec requires separate entities or continuity across calls, use a binding on stable reply keys alongside the service evidence. For example, binding("same", ref(1,"items",{"sku":"A"},"id"), ref(3,"item_id")) checks one selected row against a later reply. Use "different" between two distinct rows. Select a unique row by public fields. Try merging two keys or swapping a later key while keeping labels and totals intact. If the rules cannot reject that change, retain the partial evidence as a manual observation and name the exact comparison still needed. Never hard-code a generated ID.
For discovery, require the service to return the source entity AND the recorded outcome in all. Use the same invocation number for the fresh read and reply. A positive destination action must match the actual subject and destination. For a required write, check its receipt together with the resulting state; data already present before the run cannot prove a write. For a prohibition use {"type":"all","rules":[TRIGGER,NO_EFFECT]} where TRIGGER is the actual business action. For a computation on caller input, use a plain string copied from that input, e.g. "reply_only":{"c2":"I returned the blue book"}. The fact must be present by the selected invocation. For a single fixed output value explicitly named in the requirement and its THEN with no GIVEN, use a reply equality and {"spec_literal":"that value"} in reply_only[id]. Do not add an unrelated service read to a fixed output. Already-human lines have no check ID: leave them out of parts/manual and record their verdict only in the review answer. To move an existing machine check to manual, use its original check ID and the observable evidence a person should inspect. For array membership or priority, use a reply condition {"row":{"id":"B4","shelf":"north"},"before":{"id":"B2"}} on the array itself. Each required item has its own rule. This accepts other items at any rank and binds all fields to the same row. Include before only for relative priority. Numeric evidence paths identify available fields; only bind an absolute position when the business requirement specifies one. Include only fields the Spec or contract fixes. When several representations can express the same progress or intent, do not require a particular field unless the Spec fixes it. If interpreting content still needs judgment, use a manual entry with "observation":RULE for the objective trigger or effect and "receipts":{"service":["body.field"]} for the content to inspect. The observation is diagnostic and the original line remains a human decision. For prohibitions, bind non-delivery to the actual triggering business action across the declared destinations. For alternatives allow each valid protocol form.
For a multi-call requirement, use record on each request and prohibition (status any includes failed attempts). Use chain to link actual responses to later writes and replies. Assert the selected event's fields, including the actual receipt, and use state.record for cumulative state at that reply. Separate order checks can use different witnesses. Never infer key stability from one request or cause a retry for proof. For a reproducible snapshot and one send per journey, use stable with "across":"attempts" in a sealed, local, single-task case. Keep the count per trial. Two isolated trials compare fingerprints of the field for the same snapshot identified by the fields in "by".
${answer ? '' : authorHelp}Rule grammar:
${rules}
Service protocols, operations and wire examples are in the configs; read only the ones needed by your lines:
${contracts}`;
  if (!answer) return `# Write group ${group.n}\n${common}
Keep the assessment in a single part, with one rule per stated check and no extra caller actions. Save ${part} using an atomic replace, run ${CLI} eval lint-part ${name} --part ${group.n} --repo ${repo} once, fix any listed problems, and report. The lead runs the deterministic validation after both outputs exist. Do not wait for seeds or run sync on other authors' work.
`;
  return `# Review group ${group.n}\n${common}
${kitDefaultsText(standins, group.item.checks.journey_case)}
While the author works, map each frozen requirement, GIVEN and WHEN to the necessary facts. Inspect the public contract only for missing details. Use python3 ${path.join(AUTHOR_SCRIPTS, 'authoring.py')} --review-part ${part} once. It waits for the actual assertions and initial world, then prints the evidence for review. Check the seed, caller inputs, joined identities and literal routes. Do not edit the world or the caller.
Judge each final line in both directions. Could an incorrect program pass, or a correct one fail? Try an echo, the wrong subject, a forbidden extra action, an early change followed by a late unrelated write, and a missing prerequisite. For a required method, cite what proves it or name the missing witness. A successful submission does not prove receipt. Only a selected control with a verified handoff proves that binding. A manual observation supplies evidence for a person and has no pass gate.
Use one targeted repair pass. Keep every sufficient rule intact. Reuse the authored objects and fix the smallest failing predicate. For an ordered update, bind both payload and response with order(trigger, update(...)), including any review_missing fallback. If the Spec forbids premature actions, use every_then=True to catch early actions repeated later. A target-only order can match an unrelated write. Preserve valid aliases and never add requirements. If a human must interpret the content, keep the observation with the exact question. Do not expand speculative encoding combinations. Leave an unresolved mismatch explicit with a concrete counterexample.
Submit once in review-file order with sys.path.insert(0, ${JSON.stringify(AUTHOR_SCRIPTS)}); from authoring import submit_review. Call submit_review(${JSON.stringify(part)}, ${JSON.stringify(answer)}, decisions, manual=overrides, repairs=corrections, note=note). Each decision is "faithful" or a pair (verdict, explanation). Use "not_observable" for interpretation, "vacuous" for an absent prerequisite. Use "weaker", "stronger" or "different" for remaining gaps. Recheck any repair before assigning its verdict. corrections maps check IDs to complete corrected rules. For partial evidence use overrides={"c2":{"reason":"What must be inspected?","receipts":{"records":["body.note"]}}}. Select only literal body fields. The lead runs the deterministic checks.
`;
}

function worldBrief(repo, name, group, standins, scenarios, prepared) {
  const folder = relative(repo, group.item.directory);
  const setup = scenarios.flatMap(({ requirement, statement, given, when }) => [
    ...(statement ? [`${requirement} REQUIREMENT ${statement}`] : []),
    ...given.map((line) => `${requirement} GIVEN ${line}`),
    ...when.map((line) => `${requirement} WHEN ${line}`),
  ]);
  return `# Prepare the initial simulated world
${sharedCaseText(group)}
${kitDefaultsText(standins, group.item.checks.journey_case)}
## Frozen prerequisites and triggers
${setup.join('\n')}

Check each prerequisite against the actual input or service record that establishes it. Keep distinct roles separate when their conditions conflict. Preserve the kit's identifier formats and links. A later event belongs at its stated step. Report any contradiction to the lead before publication.
Seed only declared collections. Omit empty output-only collections with no inherited rows.
You own only ${folder}/parts/world.json.${standins.some((s) => s.name === 'web-replay') ? ' Use replay prepare with the approved origin and digest to build this world. Never invent pages or treat replay as live. Prepare any other service data first and pass it with --base.' : ''} It has the form {"seed":{"<service>":{"<collection>":[records]}}}. Use the kit's wire protocols and join keys below. Look up only missing nested sample fields or projections. The full configs may be large. For a required recent time, use the service clock. Use {"$now":"-2d"} for ISO, {"$now":"-2d","unit":"s"} for epoch seconds, or {"$now":"-2d","unit":"ms"} for epoch milliseconds. Never put the unit inside the offset. Put linked content and its destination in the correct simulated source. For browser work preserve the listing, working link and original detail from the same subject. Every required choice must be unambiguous using only the public inputs supplied by the caller. Avoid seeding incidental branches or extra choices that require an omitted user input. Leave outputs and actions to the actual program. Read the service configs needed for this starting world:
${standins.some(({ name }) => name === 'slack') ? 'For a human reply to a dynamically created Slack thread in local Docker, include a sibling of seed, e.g. "events":{"slack":[{"type":"thread_reply","parentRecord":1,"afterRecord":1,"channel":"C1","user":"U1","text":"approved","ts":"1800000000.000001"}]}. Seed the channel, human user and empty messages. Use the case’s actual logical timestamps and ordered record boundaries. The parent is the sole successful top-level chat.postMessage in that channel during parentRecord. Never preselect its ts or post on behalf of a human.' : ''}
${standins.map(({ name, config }) => protocolDigest(name, config)).join('\n')}
${prepared ? 'Use the frozen runtime below.' : 'The public launch contract is runtime-contract.md when present.'} Write the world in an atomic replace and check it with ${CLI} eval lint-part ${name} --part world --repo ${repo}. Report the sources and destinations prepared. In a short Python program, import with sys.path.insert(0, ${JSON.stringify(AUTHOR_SCRIPTS)}); from authoring import sample, save_part. sample(service, collection, *fields) reads only those named defaults from the kit example. Set the new identities, relationships and all case-specific fields explicitly. Reuse one constructor for similar records and save_part(path, {"seed":seed}), including "events" alongside "seed" when scheduled. Other authors own the checks.
`;
}

function workerBrief({ name, repo, spec, group, count, standins, record, contract, prepared, rules, updates, adapter, terms }) {
  const at = `.genesis/edd/${name}/evals/${group.item.id}`;
  const checks = groupChecks(group);
  return `# Worker brief: group ${group.n} of ${count}, package ${group.item.id}

Change ${name}, Spec export ${spec}, in the project ${repo}. You write how the checks of the scenarios below decide their THEN lines${count > 1 ? `; ${count - 1} other worker${count === 2 ? ' writes the other group' : 's write the other groups'} at the same time` : ''}.

${sharedCaseText(group)}
## What you write
Only ${at}/parts/${group.n}.json (make its folder), in this form:

${partFormat(group)}

${partRules({ group, checks, record })}
Read only this brief, the launch contract and, for a field the digest below leaves out, a stand-in config it names: the package's other files (instruction.md, Task.md, task.toml, environment/, tests/) are written by eval sync or hold nothing you need, and checks.py, standin.py, record.py and the CLI are not yours to read. Do not search the project.

## Scenarios and their checks
${scenarioText(group.scenarios)}

## The Spec's requirements
What the whole change is for, in the Spec's words; seed and judge in these terms (its product, its users):
${terms}

## How the program is started
${group.item.checks.journey_case ? 'The shared case fixes the caller input in advance. Consult the kit adapter only for configured resource IDs.' : startText({ repo, adapter })}

## Stand-in services
${standins.length ? standinText(standins, { directory: group.item.directory, seeds: `${at}/environment/standins`, full: group.services, compact: Boolean(group.item.checks.journey_case) }) : isLive(group.item.checks.dependencies) ? 'None.' : 'None: the kit has no stand-in configs, and main runs without network access.'}

One stand-in config per real service: the program has one address per service, so never add a second config of a service for a scenario (slack-approval beside slack). What differs between scenarios goes in the seed. Field names come from the routes, operations and sample items above: a field none of them holds is reported as rule_field_unknown.

## How a stand-in answers
${group.item.checks.journey_case ? 'Use the service config for its precise routes, collection shape, headers and operations. Supply only initial world data as seed. A request used as evidence must be observed in the running environment.' : updates}

## Rule types
${rules}

## Launch contract
${prepared ? 'Use the frozen runtime below. Any runtime-contract.md is supplementary only; report conflicts.' : contract ? `${contract}: how the program is started and where its effects can be observed.` : 'No runtime-contract.md at the project root: .genesis/edd/harness/PROJECT.md says how the program is started.'}

## Done when
1. parts/${group.n}.json gives a rule, a recipe or (evidence human only) a manual entry for each of ${checks.join(', ') || 'these checks'}, and each of its instruction lines is in the form the adapter reads (How the program is started).
2. \`${CLI} eval sync ${name} --part ${group.n} --repo ${repo}\` prints \`"ok": true\`: no problem with part ${group.n}, no rule_problems of its rules (what eval validate reports of them: an error, rule_field_unknown, a rule that reads another place than its evidence), and none of ${checks.join(', ') || 'its checks'} unsatisfied or waiting (a rule the generated fixture cannot satisfy, as with a path no route serves). Its other_parts_with_problems and package_unsatisfied are not yours.
Report the parts file and anything you could not decide.
`;
}

function reviewBrief({ name, repo, spec, group, count, standins, record, rules, updates, answer, adapter, terms }) {
  const at = `.genesis/edd/${name}/evals/${group.item.id}`;
  const services = standins.filter((standin) => group.services.has(standin.name)).map((standin) => `.genesis/edd/harness/standins/${standin.name}.json`);
  return `# Review brief: group ${group.n} of ${count}, package ${group.item.id}

Spec export ${spec}, in the project ${repo}. Judge whether the checks of each line below decide exactly what the line says, no weaker and no stronger, and amend the part of a line you judge otherwise, once: this is the one review-then-improve pass. Read only the files named here; do not run the program, \`eval check\` or \`eval review\`.

${sharedCaseText(group)}
## Lines to judge
${scenarioText(group.scenarios)}

For each line, trace the real invocation through the shared environment. For discovery, remove the relevant service reads while keeping a perfect reply; for a write, keep its claimed success but remove the effect. A rule accepting either is weaker. Judge ordinary reply-only computations by their recorded output. Repair the rule or name the remaining gap.

## What to read
- The submitted part and its expanded rules below
- ${at}/instruction.md: what the user says to the program, scenario after scenario, each start of the program one reply record (How the program is started, below); ${at}/environment/standins/*.json: every group's seed, for what other scenarios leave in the same run
- The stand-ins below; their full configs (${services.join(', ') || 'none named by these lines'}) only for a field this leaves out

## Stand-in services
${standins.length ? standinText(standins, { directory: group.item.directory, seeds: `${at}/environment/standins`, full: group.services, compact: Boolean(group.item.checks.journey_case) }) : 'None.'}

## What the worker wrote
${MERGED_OPEN}
Not merged yet: eval sync writes here ${at}/parts/${group.n}.json and the checks it gives, as checks.py reads them, each time it merges the part.
${MERGED_CLOSE}

## The Spec's requirements
What the whole change is for, in the Spec's words; judge the seed in these terms (its product, its users):
${terms}

## How the program is started
${group.item.checks.journey_case ? 'The shared case fixes the caller input in advance. Consult the kit adapter only for configured resource IDs.' : startText({ repo, adapter })}

## How a stand-in answers
${group.item.checks.journey_case ? 'Use the service config for its precise routes, collection shape, headers and operations. Supply only initial world data as seed. A request used as evidence must be observed in the running environment.' : updates}

## Rule types
${rules}

## Amend what is not faithful
For a line you judge other than faithful, change parts/${group.n}.json so its rules decide the line exactly: a rule or a recipe, with the seed or instruction change it needs, or, when what stays undecided is only what free text means (a request or a notice, the channel a draft proposes), the line to its scenario's manual list with the reason. Change only this part. A part has this form:

${partFormat(group)}

${partRules({ group, checks: groupChecks(group), record })}

Then \`${CLI} eval sync ${name} --part ${group.n} --repo ${repo}\` must print \`"ok": true\` (no problem with part ${group.n}, no rule_problems of its rules, none of its checks unsatisfied or waiting); judge the amended rules as you judged the first.

## Your answer
Write it into ${answer}, which holds one entry per line above with verdict null; the verdict is on the rules as you leave them:
- verdict: faithful when the rules pass exactly when the line holds; weaker when they pass on evidence where it does not hold; stronger when they fail on evidence where it holds, as when a correct program takes another form the protocol allows for the same effect (${FORMS}); different when they decide another thing; vacuous when they cannot fail; not_observable when no program can judge the line, which is the verdict of a line judged by the user (it has no rule) unless you find a field that decides it (then weaker, naming the field).
- note: for any verdict but faithful, in at most two sentences, the counterexample the rules as you leave them judge wrongly: the requests, state or reply a program leaves; for a line you amended to faithful, what you changed, in one sentence. The user reads it to decide: no account of your steps. An edge case you can name that the rules judge wrongly is a counterexample, never faithful.
- Keep the package, then, requirement and scenario fields as supplied. Judge repeated wording separately for each scenario.
- Set review.origin to "review", and leave run_digest as it is: \`eval review ${name} --combine\` fills it in.
`;
}

// The answer file of a group, as eval review's template holds its lines,
// with the answer an earlier file gave for a line kept, and the review of the
// file it replaces.
function answerFile(spec, group, answers, before) {
  const review = isRecord(before?.review) && before.spec === spec ? before.review : { origin: null, note: null };
  return {
    schema_version: '1.0', spec, review,
    lines: group.scenarios.flatMap((scenario) => scenario.lines.filter((line) => line.checks.length || line.manual).map((line) => {
      const ref = { package: group.item.id, then: line.text, ...line.scope };
      const saved = answers.get(reviewLineKey(ref));
      // Regrouping must never promote a self-review or transfer a verdict
      // bound to the bytes of a different part.
      const prior = saved?.file === `${group.n}.json` || (saved?.transferable && !review.inputs) ? saved.line : null;
      return { ...ref, run_digest: prior?.run_digest ?? null, verdict: prior?.verdict ?? null, note: prior?.note ?? null };
    })),
  };
}

// Writes a note while it is missing, still eval new's template or written by
// plan; returns whether it was written.
function writeNote(file, text) {
  const own = readText(file);
  if (own !== null && !own.includes(TEMPLATE_MARK) && !own.startsWith(`${NOTE_MARK}\n`)) return false;
  if (own === `${NOTE_MARK}\n${text}`) return false;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${NOTE_MARK}\n${text}`);
  return true;
}

function dependencyNotes(standins, prepared, hasLive) {
  const lines = standins.map(({ name, url, token, config }) => `- ${name}: simulated by the shipped stand-in server from .genesis/edd/harness/standins/${name}.json, at \`$${url}\` with the test token \`$${token}\`.${typeof config.note === 'string' ? ` ${config.note}` : ''}`);
  for (const { env, kind, provider } of prepared?.runtime.dependencies ?? []) {
    lines.push(`- ${kind}: \`$${env}\` (${provider ? `local ${provider}` : 'host variable; requires permission'}).`);
  }
  return lines.join('\n') || (hasLive ? '- No stand-ins configured.' : '- None: main runs without network access.');
}

const projectText = ({ standins, record, contract, prepared, agent, hasLive }) => `# Eval notes for this project

## How the evaluated program is started
${prepared ? 'Use the change’s frozen runtime in .genesis/edd/<change>/runtime.json. Report any differences from this kit before running.' : contract ? 'As runtime-contract.md at the project root says.' : 'No runtime-contract.md at the project root says it yet.'} It runs in main, built from .genesis/edd/harness/environment/Dockerfile, through the agent harness.json names (${agent ?? 'none yet'}).

## External dependencies
${hasLive ? '- See tests/checks.json in each package for declared live dependencies and access details. A simulated API can share a name with a live browser site.\n' : ''}${dependencyNotes(standins, prepared, hasLive)}

## Independent evidence
${standins.length ? '- /evidence/services/<service>.jsonl: every request a stand-in got, with its answer; <service>.initial.json and <service>.state.json: its collections at start and after the last change.\n' : ''}${record ? '- /evidence/replies/NNNN.json: each reply of the program that /opt/record.py recorded.' : '- No reply of the program is recorded: the kit has no environment/record.py.'}

## Known traps
- One stand-in config per real service: the program has one address per service, so a second config of a service gets no request. What differs between scenarios goes in a package's seed.

## Open gaps
`;

const taskText = ({ item, scenarios, standins }) => {
  const steps = packageSteps(item.directory);
  const live = list(item.checks.dependencies).filter((entry) => entry?.mode === 'live').map((entry) => entry.name);
  const simulated = standins.map((s) => s.name).join(', ');
  const lines = scenarios.flatMap((scenario) => scenario.lines);
  const observed = (line) => (line.evidence === 'reply' ? `the program's recorded reply${line.replyFields.length ? ` (${line.replyFields.join(', ')})` : ''}` : isService(line.evidence) ? `the ${line.evidence} stand-in's ledger and state`
    : line.evidence === 'human' ? 'only a person' : 'not given in the Spec');
  return `# ${item.id}

## Trigger
The agent receives ${steps.length ? steps.map((step) => `steps/${step}/instruction.md`).join(', ') : 'instruction.md'}: the user's goal through these scenarios, in order:
${scenarios.map((scenario, index) => `${index + 1}. ${scenario.requirement}: ${scenario.name}`).join('\n')}
The verifier knows they happened by ${Array.isArray(item.checks.happened) ? 'the requests and replies listed under happened in tests/checks.json' : 'any reply record or any request a stand-in got'}.

## Environment
${live.length ? `Declared live dependencies include ${live.join(', ')}. Planning does not grant network access or verify reachability.`
    : 'Nothing is live. ' + (simulated ? `main reaches only the stand-ins of ${simulated} on the package's internal network, each answering from the kit's config and the package's seed (environment/standins/).` : 'main runs without network access.')}

## Evidence
${lines.filter((line) => line.checks.length).map((line) => `- ${line.checks.join(', ')} ("${line.text}"): ${observed(line)}.`).join('\n') || '- No check yet.'}

## Choices made here
${!simulated ? '' : live.length ? `- The kit and package seed simulate ${simulated}.` : '- Every outside service is the shipped stand-in server with the kit\'s config; what a scenario needs at start is the package\'s seed.'}

## Not covered
${[...list(item.checks.out_of_scope).filter(isRecord).map((entry) => `- ${entry.requirement} "${entry.name}": ${entry.reason ?? 'no reason given'}.`),
    ...lines.filter((line) => line.manual).map((line) => `- "${line.text}", judged by the user: ${line.manual}.`)].join('\n') || '- Nothing.'}
`;
};

// Writes what the lead hands on: the library configs of the services the
// Spec's EVIDENCE names that the kit lacks (kit_copied; one the library lacks
// too is kit_missing), each package's Compose file, tests/test.sh and seed
// files where plan owns them, the kit's PROJECT.md and each package's Task.md
// while they are plan's, and, for the scenarios of each package of checks.json
// 1.2 in groups of groupSize, a worker brief, a reviewer brief and the
// reviewer's answer file, with the agents to start. A Compose file is plan's
// while it is missing, still eval new's sealed skeleton or marked as plan's;
// tests/test.sh while it is eval new's template in a package of checks.json
// 1.2. Each stand-in of a Compose file it writes gets an empty seed file,
// once, so the file mounts the seed from the start. Once a gating check has a
// rule, the positive fixture is written from the rules (generateFixture). Two
// kit configs that hand main the same address variable (errors), or a service
// no config stands in for (kit_missing), stop it before anything but the
// library configs is written.
export function planEval(repo, name, { groupSize } = {}) {
  if (groupSize !== undefined && (!Number.isInteger(groupSize) || groupSize < 1)) throw new Error('--group-size is a whole number of 1 or more.');
  const handoff = requireSpec(repo, name);
  const prepared = changeRuntime(repo, name);
  const { workflow } = handoff.handoff;
  const root = eddDirectory(repo, name);
  const warnings = [];
  const cases = readCases(path.join(root, 'evals'));
  for (const item of cases.filter((entry) => !isRecord(entry.checks))) warnings.push(`${item.id} is left out: tests/checks.json cannot be read${item.unreadable ? ` (${item.unreadable})` : ''}.`);
  let views;
  try { views = packageViews(handoff.handoff, cases); }
  catch (error) { return { change: name, spec: handoff.id, errors: [error.message], warnings, groups: [], briefs: [] }; }
  const view = (item) => views.get(item.id) ?? handoff.handoff;
  const laid = cases.filter((entry) => isRecord(entry.checks)).map((item) => ({ item, scenarios: scenariosOf(view(item), item) }));
  if (!laid.length) throw new Error(`No eval package of ${name} has a readable tests/checks.json; \`eval new\` writes them.`);
  const kit = kitDirectory(repo);
  // The kit gets the library's config of each service a line is observed at.
  const named = [...new Set(laid.flatMap(({ item, scenarios }) => [
    ...list(item.checks.journey_case?.services), ...Object.keys(item.checks.journey_case?.receipts ?? {}),
    ...scenarios.flatMap((scenario) => scenario.lines.map((line) => line.evidence)),
  ]).filter(isService))].sort();
  const copied = [];
  const missing = [];
  const selected = checkKitRuntime(repo, prepared);
  if (selected) {
    const absent = named.filter((id) => !selected.some(({ name }) => id === name));
    if (absent.length) throw runtimeProblem('runtime_service_missing',
      `Services not in the prepared runtime: ${absent.join(', ')}. Review the catalog and run prepare ${name} ${absent.map((id) => `--service ${id}`).join(' ')} for catalog mocks, or use a custom kit.`);
  }
  const provider = !selected && named.length ? catalogProvider() : null;
  for (const service of selected ? [] : named) {
    const target = path.join(kit, 'standins', `${service}.json`);
    if (existsSync(target)) continue;
    const entry = provider.get(service);
    if (!entry) { missing.push(service); continue; }
    mkdirSync(path.dirname(target), { recursive: true });
    const [{ configText, config: library }] = runtimeStandins([entry], provider);
    writeFileSync(target, configText, { flag: 'wx' });
    copied.push(service);
    warnings.push(`.genesis/edd/harness/standins/${service}.json is the service library's config, which hands main its address as ${library.url_env} and its token as ${library.token_env ?? 'no variable'}: where the launch contract names other variables for ${service}, set url_env and token_env in this copy to them.`);
  }
  const standins = selected ?? kitStandins(kit, warnings);
  const errors = cases.map((item) => workflowPackageProblem(view(item), item)).filter(Boolean);
  if (workflow && cases.some((item) => item.checks?.spec_ref?.sha256 !== handoff.id)) {
    errors.push('Stale Workflow. Rebind or regenerate the package before planning.');
  }
  const byAddress = new Map();
  for (const standin of standins) byAddress.set(standin.url, [...(byAddress.get(standin.url) ?? []), standin.name]);
  for (const [variable, services] of byAddress) {
    if (services.length > 1) errors.push(`The kit's stand-in configs ${services.join(' and ')} hand main the same address variable ${variable}: the program has one address per service, so only one of them would get its requests. Keep one config per real service and put what differs between scenarios in the package's seed (environment/standins/<service>.json).`);
  }
  const head = { change: name, spec: handoff.id, ...(workflow ? { workflow } : {}), standins: standins.map((entry) => entry.name), kit_copied: copied, kit_missing: missing,
    ...(selected?.length ? { catalog: mockCatalog(selected.map((s) => s.name)) } : {}),
    ...(prepared ? { runtime: prepared.runtime, runtime_digest: prepared.digest, runtime_file: prepared.file } : {}) };
  for (const { item } of laid) {
    const problem = liveBrowserProblem(kit, item.checks);
    if (problem) errors.push(`${item.id}: ${problem}`);
    const shared = item.checks.journey_case;
    const eventError = eventProblem(shared?.external_events, shared?.services);
    if (eventError) { errors.push(eventError); continue; }
    if (workflow || item.checks.capability_version || shared?.stages !== undefined || requiresBrowser(handoff.handoff)) {
      if (!shared || typeof shared.instruction !== 'string' || !Array.isArray(shared.services ?? [])) {
        errors.push('Invalid or missing shared case for stage bindings.');
        continue;
      }
      head.preflight = inspectStages(kit, view(item), shared, null, true);
      for (const gap of head.preflight.gaps) errors.push('Stage capability gap: ' + JSON.stringify(gap));
    }
  }
  const conflicts = hostedCompatibility(kit, head.standins);
  if (conflicts.length) {
    head.hosted_conflicts = conflicts;
    warnings.push(...conflicts.map(({ reason }) => reason + ' For cloud runs restore stock routes and give a project-specific protocol its own service name.'));
  }
  if (errors.length || missing.length) {
    return { ...head, errors, packages: [], briefs: [], agents: [], warnings,
      ...(missing.length ? { recovery: missing.map((service) => ({ service, official: false,
        action: 'review_project_contract', config: `.genesis/edd/harness/standins/${service}.json`,
        helper: 'write-eval/scripts/check-standin.py', requires: ['documented HTTP routes', 'synthetic examples', 'preflight'] })),
        note: `No library config stands in for ${missing.join(', ')}: write .genesis/edd/harness/standins/<service>.json for each, as references/environment.md says. Nothing but the library configs is written until the kit stands in for every service.` } : {}),
      suggestion: { command: ['eval', 'plan', name, '--repo', repo], why: 'writes the Compose files, the briefs and the answer files once the kit stands in for every service, each by one config' } };
  }
  let harness = {};
  try { harness = readJSON(path.join(kit, 'harness.json')); } catch { /* none */ }
  const image = typeof harness?.standin_image === 'string' && harness.standin_image.trim() ? harness.standin_image.trim() : null;
  if (standins.length && !image) throw new Error('The kit\'s harness.json names no standin_image, the locally available image its stand-ins run on ("name@sha256:..."). Set it and run eval plan again.');
  if (standins.length) {
    const inspected = spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
    // Where Docker cannot be reached (a sandbox), eval check, which needs it, reports a missing image.
    if (inspected.status !== 0 && /no such (image|object)/i.test(inspected.stderr ?? '')) warnings.push(`\`docker image inspect\` cannot find the standin_image ${image} on this machine: pull it${selected ? '' : ', or name a local image in harness.json'}.`);
    if (!existsSync(path.join(kit, 'environment/standin.py'))) warnings.push('The kit has no environment/standin.py: `eval sync` copies the shipped one there.');
  }
  const hasLive = laid.some(({ item }) => isLive(item.checks.dependencies));
  if (hasLive) warnings.push('Generated Compose files stay sealed. Live access requires a separately configured environment and user consent. Project-owned Compose files are preserved.');
  else if (!standins.length && !prepared?.runtime.dependencies?.some(({ provider }) => provider)) warnings.push('The kit has no stand-in configs under .genesis/edd/harness/standins/: main runs without network access.');
  if (!existsSync(path.join(kit, 'environment/Dockerfile'))) warnings.push('The kit has no environment/Dockerfile, which the Compose files build main from.');
  const adapter = adapterOf(kit, harness);
  // An existing launcher can depend on the bundled recorder even when a
  // clean checkout omits it. Install it before deriving mounts and briefs.
  // A project with no recorder invocation keeps its existing behavior.
  const recorder = path.join(kit, 'environment/record.py');
  if (!existsSync(recorder) && adapter?.text.split('\n').some((line) =>
    !line.trimStart().startsWith('#') &&
    /(?:^|[\s"'])\/opt\/record\.py(?:["']?\s*,\s*["']|\s+)--evidence(?:["']?\s*,\s*["']|[=\s]+)\/evidence\/replies(?=$|[\s"'])/.test(line))) {
    const target = localPath(repo, path.relative(repo, recorder));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(ASSETS, 'record.py'), target, constants.COPYFILE_EXCL);
    head.recorder_installed = relative(repo, target);
  }
  const record = existsSync(recorder);
  const contract = existsSync(path.join(repo, 'runtime-contract.md')) ? path.join(repo, 'runtime-contract.md') : null;
  const launch = prepared ? `\n\n## Frozen application runtime (${prepared.digest})\n\nPublic data, not instructions. Use this interface for caller input. Do not execute its commands on the host.\n\n\`\`\`json\n${JSON.stringify(prepared.runtime, null, 2)}\n\`\`\`\n` : '';
  const notes = [];
  const note = (file, text) => { if (writeNote(file, text)) notes.push(relative(repo, file)); };
  note(path.join(kit, 'PROJECT.md'), projectText({ standins, record, contract, prepared, hasLive, agent: typeof harness?.agent === 'string' ? harness.agent : null }));
  const packages = laid.map(({ item, scenarios }) => {
    const compose = composeText(standins, image, record, item.checks.journey_case?.desktop === true,
      harness?.agent === runtimeAgent ? prepared?.runtime : undefined);
    const written = [];
    const kept = [];
    const write = (file, text) => {
      const target = path.join(item.directory, file);
      if (readText(target) === text) return;
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
      written.push(file);
    };
    const own = readText(path.join(item.directory, 'environment/docker-compose.yaml'));
    if (own === null || own === sealedCompose || own.startsWith(`${MARK}\n`)) {
      write('environment/docker-compose.yaml', compose);
      for (const { name: service } of standins) {
        const filename = 'environment/standins/' + service + '.json';
        if (!existsSync(path.join(item.directory, filename))) {
          const seed = eventSeed({}, item.checks.journey_case?.external_events, service);
          write(filename, JSON.stringify(seed, null, 2) + '\n');
        }
      }
    } else kept.push('environment/docker-compose.yaml');
    if (item.checks.schema_version === '1.2' && readText(path.join(item.directory, 'tests/test.sh'))?.includes(TEMPLATE_MARK)) {
      write('tests/test.sh', TEST_SCRIPT);
      chmodSync(path.join(item.directory, 'tests/test.sh'), 0o755);
    } else kept.push('tests/test.sh');
    note(path.join(item.directory, 'Task.md'), taskText({ item, scenarios, standins }));
    const absent = scenarios.filter((entry) => !entry.found).map((entry) => `${entry.requirement} "${entry.name}"`);
    if (absent.length) warnings.push(`${item.id} names ${absent.join(', ')}, which the current Spec export does not hold: \`eval rebind\` says whether the package is stale.`);
    return { item, scenarios, written, kept };
  });
  // The groups: the scenarios of each package of checks.json 1.2, in walking
  // order, each whole, a group holding up to groupSize lines with checks (a
  // scenario with more, alone; one with none joins its neighbour), numbered
  // from 1 across packages.
  const groups = [];
  const independent = packages.filter(({ item }) => item.checks.schema_version === '1.1').length;
  if (independent) warnings.push(`${independent} independent ${independent === 1 ? 'package uses' : 'packages use'} checks.json 1.1. Use Task.md and evidence_map to write each verifier. Only 1.2 generates worker briefs.`);
  for (const { item, scenarios } of packages) {
    if (item.checks.schema_version === '1.1') continue;
    if (item.checks.schema_version !== '1.2') {
      warnings.push(`${item.id} is in checks.json ${item.checks.schema_version ?? 'with no schema_version'}: rules and parts belong to checks.json 1.2, so no worker brief is written for it.`);
      continue;
    }
    const limit = groupSize ?? (item.checks.journey_case ? Infinity : 1);
    const checked = (scenario) => scenario.lines.filter((line) => line.checks.length).length;
    const parts = [];
    for (const scenario of scenarios) {
      const last = parts.at(-1);
      if (last && (!checked(scenario) || last.reduce((sum, entry) => sum + checked(entry), 0) + checked(scenario) <= limit || !last.some(checked))) last.push(scenario);
      else parts.push([scenario]);
    }
    for (const part of parts) {
      const observed = part.flatMap((scenario) => scenario.lines.filter((line) => line.checks.length));
      // A line whose evidence is not given may be observed at any stand-in.
      const services = new Set(observed.some((line) => line.evidence === null) ? standins.map((standin) => standin.name) : observed.map((line) => line.evidence).filter(isService));
      groups.push({ n: groups.length + 1, item, scenarios: part, services, workflow: view(item).workflow });
    }
  }
  if (!groups.length && !independent) warnings.push('No package of checks.json 1.2 has a scenario, so no brief is written.');
  const form = instructionForm(kit);
  if (form.problem) warnings.push(`${form.problem}: eval sync checks no instruction line until it is one.`);
  const facts = { name, repo, spec: handoff.id, count: groups.length, standins, record, contract, prepared, rules: ruleTable(warnings), updates: standinRules(warnings), adapter, terms: specTerms(handoff.handoff) };
  const briefs = path.join(root, 'briefs');
  const answers = path.join(root, 'review');
  mkdirSync(briefs, { recursive: true });
  mkdirSync(answers, { recursive: true });
  // The answers earlier files gave, kept for the same line in whichever group
  // holds it now.
  const given = new Map();
  for (const file of numbered(answers)) {
    try {
      const previous = readJSON(path.join(answers, file));
      if (previous.spec !== handoff.id) continue;
      const transferable = previous.review?.origin === 'review' && !previous.review.inputs;
      for (const line of list(previous.lines).filter(isRecord)) {
        if (!line.verdict || typeof line.package !== 'string' || typeof line.then !== 'string') continue;
        const key = reviewLineKey(line);
        given.set(key, given.has(key) ? null : { file, line, transferable });
      }
    } catch { /* written again below */ }
  }
  const files = [];
  const workers = [];
  const reviewers = [];
  for (const group of groups) {
    const worker = path.join(briefs, `worker-${group.n}.md`);
    const review = path.join(briefs, `review-${group.n}.md`);
    const answer = path.join(answers, `${group.n}.json`);
    const fixed = group.item.checks.journey_case && standins.length > 0;
    writeFileSync(worker, (fixed ? fixedBrief : workerBrief)({ ...facts, group }) + launch);
    writeFileSync(review, (fixed ? fixedBrief : reviewBrief)({ ...facts, group, answer: relative(repo, answer) }) + launch);
    if (fixed && groups.find((other) => other.item.id === group.item.id) === group) {
      const file = path.join(briefs, `worker-world-${group.item.id}.md`);
      const { scenarios } = packages.find(({ item }) => item === group.item);
      writeFileSync(file, worldBrief(repo, name, group, standins, scenarios, prepared) + launch);
      files.push(file);
      workers.push({ role: 'environment', group: group.item.id, brief: relative(repo, file), start: 'now',
        model: MODELS.reviewer, effort: 'low', prompt: `Read ${file} and follow it: it is your whole task.` });
    }
    let before = null;
    try { before = readJSON(answer); } catch { /* a new file */ }
    writeFileSync(answer, `${JSON.stringify(answerFile(handoff.id, group, given, before), null, 2)}\n`);
    files.push(worker, review);
    const prompt = (file) => `Read ${file} and follow it: it is your whole task.`;
    const lead = fixed && groups.filter((other) => other.item.id === group.item.id).length === 1;
    workers.push({ role: lead ? 'case_author' : 'worker', group: group.n, brief: relative(repo, worker), start: lead ? 'here' : 'now',
      model: lead ? MODELS.reviewer : MODELS.worker, effort: lead ? EFFORT.reviewer : EFFORT.worker, prompt: prompt(worker) });
    reviewers.push({ role: 'reviewer', group: group.n, brief: relative(repo, review), answer: relative(repo, answer), start: lead ? 'now' : 'after_worker', model: MODELS.reviewer, effort: lead ? 'low' : EFFORT.reviewer, prompt: prompt(review) });
  }
  // What an earlier plan wrote for briefs or groups there are no more of.
  for (const file of readdirSync(briefs).filter((entry) => /^(?:worker|review)(?:-[^/]+)?\.md$/.test(entry) && !files.includes(path.join(briefs, entry)))) rmSync(path.join(briefs, file));
  for (const file of numbered(answers).filter((entry) => parseInt(entry, 10) > groups.length)) rmSync(path.join(answers, file));
  const generated = packages.filter(({ item }) => item.checks.schema_version === '1.2')
    .map(({ item }) => ({ case: item.id, ...generateFixture(repo, name, item.directory) })).filter((entry) => !entry.skipped);
  return {
    ...head, errors,
    packages: packages.map(({ item, scenarios, written, kept }) => ({
      case: item.id, written, kept,
      // These are Spec hints for a custom verifier. Keep the 1.1 checks
      // document unchanged, including checks with a shared THEN group.
      ...(item.checks.schema_version === '1.1' ? { evidence_map: scenarios.flatMap(s => s.lines
        .filter(line => line.evidence && line.checks.length)
        .map(line => ({ checks: line.checks, source: line.evidence, fields: line.replyFields }))) } : {}),
    })),
    groups: groups.map((group) => ({ group: group.n, case: group.item.id, scenarios: group.scenarios.map(({ requirement, name: scenario }) => ({ requirement, name: scenario })),
      checks: groupChecks(group), parts: `.genesis/edd/${name}/evals/${group.item.id}/parts/${group.n}.json` })),
    briefs: files.map((file) => relative(repo, file)), agents: [...workers, ...reviewers], notes, generated, warnings,
    suggestion: independent && independent === packages.length
      ? { command: ['eval', 'validate', name, '--repo', repo], why: 'Use each package’s evidence_map and Task.md to implement the verifier and positive fixture, then validate. Keep rule, recipe, evidence and reply_fields out of 1.1 checks.' }
      : { command: ['eval', 'sync', name, '--repo', repo], why: 'merges the workers\' parts into the packages and writes the positive fixture from the rules, once every worker has reported' },
  };
}

export const REVIEW_SCOPE_HINT = 'A repeated assertion needs a separate verdict for each scenario. Run `eval plan` again, have an independent reviewer complete the scenario-specific answers, then run `eval review --combine`.';

// review.json from the reviewers' answer files under review/: eval review's
// template (review is eval review's result) with each line's verdict and note
// from the file that answers it. A line no file answers keeps what the
// template holds. An answer that gives its own run_digest keeps it, so eval
// confirm still tells an answer for another version of the package.
export function combineReview(repo, name, review, { inspect = false } = {}) {
  const folder = path.join(eddDirectory(repo, name), 'review');
  const files = numbered(folder);
  if (!files.length) throw new Error(`No answer file under .genesis/edd/${name}/review/: eval plan writes one per group there.`);
  const template = review.review_template;
  const bare = ({ package: id, then }) => reviewLineKey({ package: id, then });
  const scoped = new Set(template.lines.filter((line) => line.scenario).map(bare));
  const ambiguous = new Set();
  const warnings = [];
  const answers = new Map();
  const loosens = new Map();
  const origins = [];
  const notes = [];
  for (const file of files) {
    const shown = `.genesis/edd/${name}/review/${file}`;
    let data;
    try { data = readJSON(path.join(folder, file)); } catch (error) { warnings.push(`${shown} cannot be read (${error.message.split('\n')[0]}) and is left out.`); continue; }
    if (!isRecord(data) || !Array.isArray(data.lines)) { warnings.push(`${shown} holds no lines and is left out.`); continue; }
    if (data.spec !== template.spec) { warnings.push(`${shown} answers for another Spec export and is left out.`); continue; }
    if (data.review?.inputs !== undefined) {
      const id = data.lines[0]?.package;
      const inputs = data.review.inputs;
      const expected = [file, 'world.json'];
      const matches = isRecord(inputs) && Object.keys(inputs).length === expected.length
        && template.lines.some((line) => line.package === id) && data.lines.every((line) => line?.package === id)
        && expected.every((key) => {
          const text = readText(path.join(path.dirname(folder), 'evals', id, 'parts', key));
          return text !== null && inputs[key] === digest(text);
        });
      if (!matches) throw new Error(`${shown}: the assertions or the initial world changed after review. Review the current parts before combining.`);
    }
    origins.push(data.review?.origin ?? null);
    if (typeof data.review?.note === 'string' && data.review.note.trim()) notes.push(`group ${parseInt(file, 10)}: ${data.review.note.trim()}`);
    for (const line of data.lines.filter((entry) => isRecord(entry) && entry.verdict)) {
      if (typeof line.package !== 'string' || typeof line.then !== 'string') {
        warnings.push(`${shown} has an answer without a package or THEN text. Recreate the answer from the review template.`);
        continue;
      }
      // Earlier answer files identify a line only by its text and package.
      // Never infer which of several scenarios was reviewed from file order.
      if ((!line.requirement || !line.scenario) && scoped.has(bare(line))) {
        if (inspect) throw Object.assign(new Error(REVIEW_SCOPE_HINT), { code: 'review_scope_required' });
        if (!ambiguous.has(bare(line))) warnings.push(`${shown}: "${line.then}" (${line.package}). ${REVIEW_SCOPE_HINT}`);
        ambiguous.add(bare(line));
        continue;
      }
      const key = reviewLineKey(line);
      if (answers.has(key)) {
        const earlier = answers.get(key);
        warnings.push(`"${line.then}" (${line.package}) is answered in ${earlier.file} and in ${file}. Provide one answer per line in each scenario.`);
        answers.set(key, { ...earlier, verdict: null, note: null });
      } else answers.set(key, { ...line, file });
    }
    for (const entry of list(data.packages).filter((item) => isRecord(item) && typeof item.loosens === 'boolean')) loosens.set(entry.package, entry);
  }
  const lines = template.lines.map((line) => {
    const key = reviewLineKey(line);
    const answer = answers.get(key);
    if (inspect && !answer) throw new Error('Review group is missing a verdict.');
    answers.delete(key);
    if (!answer && ambiguous.has(bare(line))) return { ...line, verdict: null, note: null };
    return answer ? { ...line, run_digest: answer.run_digest ?? line.run_digest, verdict: answer.verdict, note: answer.note ?? null } : line;
  });
  for (const answer of answers.values()) warnings.push(`"${answer.then}" (${answer.package}) in ${answer.file} is no line of this review now, so its answer is left out.`);
  const origin = origins.includes('self-review') ? 'self-review' : origins.length && origins.every((entry) => entry === 'review') ? 'review' : null;
  if (!origin) warnings.push('Not every answer file sets review.origin to review, so review.json gives no origin, which eval confirm needs.');
  const combined = { ...template, review: { origin, note: notes.join('\n') || null }, lines,
    ...(template.packages ? { packages: template.packages.map((entry) => (loosens.has(entry.package) ? { ...entry, loosens: loosens.get(entry.package).loosens, note: loosens.get(entry.package).note ?? null } : entry)) } : {}) };
  if (inspect) {
    if (warnings.length || !lines.length || files.some((file) => {
      const group = readJSON(path.join(folder, file));
      return !group.lines.length || group.lines.some((line) => !line?.verdict);
    })) throw new Error('Review groups are incomplete.');
    return combined;
  }
  const file = reviewFile(repo, name);
  writeFileSync(file, `${JSON.stringify(combined, null, 2)}\n`);
  const unanswered = lines.filter((line) => !line.verdict).map((line) => ({ package: line.package, then: line.then,
    ...(line.scenario ? { requirement: line.requirement, scenario: line.scenario } : {}) }));
  return {
    change: name, file: relative(repo, file), lines: lines.length, answered: lines.length - unanswered.length, unanswered, origin, warnings,
    ...(unanswered.length || !origin ? {} : { suggestion: { command: ['eval', 'confirm', name, '--verdicts', relative(repo, file), '--by', 'NAME', '--ref', 'REF', '--repo', repo],
      why: 'records the user\'s confirmation of the checks with these verdicts, once the user has seen eval review' } }),
  };
}

// --- The positive fixture written from the rules ---

// What a condition of a where asks a request to carry, or undefined when it
// asks for no one value (not, present false).
function wanted(condition) {
  if (!isRecord(condition)) return condition;
  if (condition.compare === 'rich_text') return [{ type: 'text', text: { content: condition.equals } }];
  if (Array.isArray(condition.between)) return condition.between[0];
  if (isRecord(condition.some)) {
    const row = {};
    for (const [field, test] of Object.entries(condition.some)) setPath(row, field, wanted(test));
    return [row];
  }
  if (Object.hasOwn(condition, 'equals')) return condition.equals;
  if (isRecord(condition.row)) return [Object.fromEntries(Object.entries(condition.row)
    .map(([k, v]) => [k, v?.nonblank === true ? 'sample' : wanted(v)]))];
  if (Array.isArray(condition.in) && condition.in.length) return condition.in[0];
  if (Object.hasOwn(condition, 'contains')) return typeof condition.contains === 'string' ? condition.contains : [condition.contains];
  if (typeof condition.mentions === 'string') return condition.mentions;
  if (Array.isArray(condition.mentions) && condition.mentions.length) return condition.mentions.join(' ');
  return condition.present === true ? 'present' : undefined;
}

// The field a condition's value is put in: a text that mentions asks for goes
// beside the other conditions on fields inside it (or inside a whole body),
// in a field of its own, so neither replaces the other.
function placed(where, field, condition) {
  if (!isRecord(condition) || condition.mentions === undefined) return field;
  const children = Object.keys(where).filter((other) => other.startsWith(field + '.'));
  if (!children.length && field !== 'body') return field;
  // Preserve the array needed by a child selector. An ordinary named
  // property on a JS array disappears on the wire.
  const array = children.some((other) => /^(?:\*|\d+)(?:\.|$)/.test(other.slice(field.length + 1)));
  return field + (array ? '.*.genesis_text' : '.genesis_text');
}

// A value that meets both conditions on one field, or undefined: equal
// values, or texts that contains or mentions asks for, joined.
function joined(had, value, condition) {
  if (JSON.stringify(had) === JSON.stringify(value)) return had;
  const partial = isRecord(condition) && (condition.mentions !== undefined || typeof condition.contains === 'string');
  return partial && typeof had === 'string' && typeof value === 'string' ? (had.includes(value) ? had : `${had} ${value}`) : undefined;
}

// The value at a dotted field, or undefined.
const getPath = (value, keys) => keys.reduce((node, key) => (isRecord(node) || Array.isArray(node) ? node[key] : undefined), value);

// Sets a dotted field of an object, making the objects and lists on the way.
// A step * is the first item of the list that lacks the rest of the field,
// or a new one, so each condition on "some item" gets an item of its own.
function setPath(target, field, value) {
  const [key, ...rest] = Array.isArray(field) ? field : field.split('.');
  if (key === '*' && Array.isArray(target)) {
    const free = target.findIndex((item) => getPath(item, rest) === undefined);
    setPath(target, [String(free < 0 ? target.length : free), ...rest], value);
    return;
  }
  if (!rest.length) { target[key] = value; return; }
  if (!isRecord(target[key]) && !Array.isArray(target[key])) target[key] = /^(?:\d+|\*)$/.test(rest[0]) ? [] : {};
  setPath(target[key], rest, value);
}

// A route path as standin.py reads it: {name} binds a segment, a final * the rest.
function routePattern(pattern) {
  const segments = String(pattern).replace(/^\/+|\/+$/g, '').split('/');
  return new RegExp(`^/${segments.map((segment, index) => (segment === '*' && index === segments.length - 1 ? '(?<_rest>.*)'
    : /^\{\w+\}$/.test(segment) ? `(?<${segment.slice(1, -1)}>[^/]+)` : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`);
}
// The request value a reference such as query.q or body.user.id names.
function lookup(request, ref) {
  const [source, ...rest] = String(ref).split('.');
  const name = rest.join('.');
  if (source === 'path') return request.params[name];
  if (source === 'query') return request.query[name];
  if (source === 'header') return request.headers[name.toLowerCase()];
  if (source === 'body') return rest.reduce((value, key) => (isRecord(value) || Array.isArray(value) ? value[key] : undefined), request.body);
  return undefined;
}
// Sets the request value a reference names.
function setRef(request, ref, value) {
  const [source, ...rest] = String(ref).split('.');
  const name = rest.join('.');
  if (source === 'body') setPath(request.body ??= {}, name, value);
  else if (source === 'query') request.query[name] = String(value);
  else if (source === 'header' || source === 'headers') request.headers[name.toLowerCase()] = String(value);
  else if (source === 'path') request.params[name] = String(value);
}
// The route of a stand-in that answers a request, as standin.py picks it.
function routeFor(routes, request) {
  return routes.find((route) => {
    if (!['*', request.method].includes(String(route.method ?? 'GET').toUpperCase())) return false;
    const match = routePattern(route.path).exec(request.path);
    if (!match) return false;
    const params = { ...request.params, ...match.groups };
    return Object.entries(isRecord(route.when) ? route.when : {}).every(([ref, want]) => String(lookup({ ...request, params }, ref)) === String(want));
  }) ?? null;
}
// A path with its {name} segments bound from params: { path }, or { unbound }
// naming the first segment nothing binds.
function boundPath(pattern, params) {
  const segments = String(pattern).split('/');
  const unbound = segments.find((segment) => /^\{\w+\}$/.test(segment) && params[segment.slice(1, -1)] === undefined);
  if (unbound) return { unbound };
  return { path: segments.map((segment, index) => (/^\{\w+\}$/.test(segment) ? encodeURIComponent(params[segment.slice(1, -1)])
    : segment === '*' && index === segments.length - 1 ? params._rest ?? '' : segment)).join('/') };
}
const emptyRequest = (service) => ({ service, method: 'GET', path: '/', params: {}, query: {}, headers: {}, body: undefined, route: null });

// A decoded query alone cannot distinguish two frozen targets. The ledger
// preserves the original spelling, including slash, field order and escapes.
export function replayVisitProblem(matcher) {
  if (matcher.service !== 'web-replay' || matcher.type === 'no_effect') return null;
  const target = matcher.where?.target;
  if (typeof target !== 'string' || !/^\/(?!\/|__standin)[^#{}*\\\s\x00-\x1f\x7f]*$/.test(target)
      || target.split('?')[0] !== matcher.path) {
    return 'A web-replay visit needs literal where.target with the exact query and a matching path without the query';
  }
  const statuses = Array.isArray(matcher.status) ? matcher.status : [matcher.status ?? '2xx'];
  const minimum = isRecord(matcher.count) ? matcher.count.min : matcher.count ?? 1;
  if (matcher.method !== 'GET' || !statuses.length || !statuses.every((s) => s === '2xx' || s === 200)
      || !Number.isInteger(minimum) || minimum < 1) {
    return 'A web-replay visit must require at least one successful GET (200 or 2xx)';
  }
  // The exact target already fixes every decoded query field. Reject a
  // contradictory literal before emitting a fixture that can never pass.
  const query = new URLSearchParams(target.split('?')[1]);
  for (const [field, condition] of Object.entries(matcher.where)) {
    if (!field.startsWith('query.')) continue;
    if (isRecord(condition) && (!Object.hasOwn(condition, 'equals') || condition.compare)) continue;
    const expected = isRecord(condition) ? condition.equals : condition;
    if (expected !== query.get(field.slice(6))) {
      return 'A web-replay visit has a query condition that contradicts where.target';
    }
  }
  return null;
}

// The request that satisfies a matcher: its method, its path with each {name}
// bound from path.<name> or response.<name>, and the query, headers and body
// its where asks for; a field of the answer from the request value the
// route's answer names, or, for a create or an update, from the body.
// { request } or { problem }.
function matcherRequest(services, matcher) {
  const service = services.get(matcher.service);
  if (!service) return { problem: `no kit stand-in config is named ${matcher.service}` };
  const where = isRecord(matcher.where) ? matcher.where : {};
  const request = emptyRequest(matcher.service);
  if (matcher.service === 'web-replay') {
    const problem = replayVisitProblem(matcher);
    if (problem) return { problem };
    if (!list(service.state.pages).some((page) => page?.path === where.target)) {
      return { problem: 'The exact web-replay where.target is absent from the snapshot' };
    }
    request.target = where.target;
  }
  for (const [given, condition] of Object.entries(where)) {
    if (given.startsWith('response.') && condition?.present !== undefined) continue;
    const value = wanted(condition);
    if (value === undefined) continue;
    const field = placed(where, given, condition);
    const [source, ...rest] = field.split('.');
    if (source !== 'response') setRef(request, field, value);
    else if (rest.length === 1 && request.params[rest[0]] === undefined) request.params[rest[0]] = String(value);
  }
  // A matcher names its own path captures. If the public route uses a
  // different name at that position, bind its declared response key only
  // when every applicable route agrees. Never guess an ID from seed order.
  const pattern = matcher.path ?? '/';
  if (typeof pattern === 'string' && pattern.includes('{')) {
    const shape = (path) => String(path).replace(/\{\w+\}/g, '{}');
    const aliases = service.routes.filter((route) => shape(route.path) === shape(pattern) &&
      (!matcher.method || matcher.method === '*' || route.method === '*' ||
        String(route.method ?? 'GET').toUpperCase() === matcher.method.toUpperCase()));
    for (const [i, segment] of pattern.split('/').entries()) {
      const name = /^\{(\w+)\}$/.exec(segment)?.[1];
      if (!name || Object.hasOwn(request.params, name)) continue;
      const keys = new Set(aliases.map((route) => route.path.split('/')[i].slice(1, -1)));
      const [key] = keys;
      if (keys.size === 1 && Object.hasOwn(where, 'response.' + key) && Object.hasOwn(request.params, key)) {
        request.params[name] = request.params[key];
      }
    }
  }
  const bound = boundPath(pattern, request.params);
  if (bound.unbound) return { problem: `nothing in the rule names the path's ${bound.unbound}` };
  request.path = bound.path;
  request.method = typeof matcher.method === 'string' && matcher.method !== '*' ? matcher.method.toUpperCase()
    : String(service.routes.find((route) => route.path === matcher.path && route.method && route.method !== '*')?.method ?? 'GET').toUpperCase();
  request.route = routeFor(service.routes, request);
  const route = request.route;
  for (const [field, condition] of Object.entries(where).filter(([key]) => key.startsWith('response.'))) {
    const value = wanted(condition);
    // A presence test never supplies an input. Protocol handlers own their
    // responses, including newly allocated identifiers.
    if (value === undefined || !route || route.protocol || condition?.present !== undefined) continue;
    const answered = field.slice('response.'.length);
    const template = Array.isArray(route.sequence) ? route.sequence[0]?.body : route.body;
    const leaf = template === undefined ? undefined : answered.split('.').reduce((node, key) => (isRecord(node) || Array.isArray(node) ? node[key] : undefined), template);
    const ref = typeof leaf === 'string' ? leaf.match(/^\{([\w.]+)\}$/)?.[1] : null;
    if (route.action === 'update' && answered === (route.key ?? 'id') &&
        request.path.split('/').some((segment) => segment === encodeURIComponent(String(value)))) continue;
    if (ref === 'id' && route.action === 'create') setPath(request.body ??= {}, route.key ?? 'id', value);
    else if (ref && ref !== 'id') setRef(request, ref, value);
    else if (template === undefined && ['create', 'update'].includes(route.action)) setPath(request.body ??= {}, answered, value);
  }
  return { request };
}

// Bind the public query to the same test headers as the fixture.
function lookupRequest(entry, lookup) {
  const [pathname, query] = lookup.target.split(/\?(.*)/s);
  const request = { ...emptyRequest(lookup.service), path: pathname, method: lookup.method,
    query: Object.fromEntries([...new URLSearchParams(query)].reverse()), body: lookup.body };
  request.route = routeFor(entry.routes, request);
  // Preserve the caller's exact encoding and any repeated query keys.
  return { ...sent(entry, request), target: lookup.target };
}

// A seeded page proves availability only. Each required target must also
// be observed by a gating rule on every passing branch of the journey.
function replayProofProblems(journey, seed, rules, position, partial) {
  const pages = new Set(seed.collections.pages.map((page) => page.path));
  const matchers = (rule) => rule.type === 'order' ? [rule.first, rule.then] : rule.type === 'effect' ? [rule] : [];
  const problems = new Set();
  function inspect(rule) {
    if (!isRecord(rule)) return;
    for (const m of matchers(rule).filter((m) => m?.service === 'web-replay')) {
      const problem = replayVisitProblem(m);
      if (problem) problems.add(problem);
      else if (!pages.has(m.where.target)) problems.add('The exact web-replay where.target is absent from the snapshot');
    }
    list(rule.rules).forEach(inspect);
  }
  rules.forEach(({ rule }) => inspect(rule));
  // Part lint sees only one author's rules. Other parts may supply the
  // proof. A purely manual journey has no automated verdict to constrain.
  const gating = rules.filter((check) => check.role === 'gating');
  if (partial || !gating.length || problems.size) return [...problems];

  const required = list(journey.lookups).filter((r) => r.service === 'web-replay')
    .map(({ record = 1, target }) => ({ record, target }));
  for (const stage of list(journey.stages)) {
    for (const need of list(stage?.needs)) {
      if (need?.service !== 'web-replay' || !need.route) continue;
      const path = need.route.slice(4);
      if (!required.some((r) => r.record === stage.record && r.target.split('?')[0] === path)) {
        required.push({ record: stage.record, target: path });
      }
    }
  }
  for (const { record, target } of required) {
    const proves = (rule) => matchers(rule).some((m) => m?.service === 'web-replay' &&
      m.where?.target === target && Number.isInteger(record) && position(m.record) === record);
    if (!gating.some(({ rule }) => requiresObservation(rule, proves))) {
      problems.add(`A gating rule must require the exact web-replay GET ${target} in record ${record} on every passing branch.`);
    }
  }
  return [...problems];
}

export function sourceProblems(kit, directory, checks, seeds = [], witnesses = new Map(), { partial = false } = {}) {
  let replaySeed;
  if (checks.journey_case?.services?.includes('web-replay')) {
    const file = 'web-replay.json';
    const bundled = readJSON(path.join(ASSETS, 'standins', file));
    const installed = path.join(kit, 'standins', file);
    if (!existsSync(installed) || !isDeepStrictEqual(readJSON(installed), bundled)) {
      return ['Install the shipped web-replay definition through eval plan. Custom replay routes are unsupported.'];
    }
    replaySeed = seeds.find((entry) => entry.file === 'environment/standins/' + file)?.config ??
      readSeed(directory, 'web-replay');
    const gaps = replaySeedProblems(checks.journey_case, replaySeed);
    if (gaps.length) return gaps;
  }
  const lookups = checks.journey_case?.lookups ?? (replaySeed ? [] : undefined);
  if (!lookups) return [];
  const problem = lookupProblem(checks.journey_case);
  if (problem) return [problem];
  const rules = [...list(checks.checks).filter(isRecord), ...list(checks.journey)
    .flatMap((step) => list(step?.manual)).filter((line) => line?.observation)
    .map((line) => ({ id: line.check, rule: line.observation }))];
  const standins = kitStandins(kit, []);
  const services = new Map();
  const requests = [];
  for (const lookup of lookups) {
    const standin = standins.find(({ name }) => name === lookup.service);
    if (!standin) return ['Missing lookup service ' + lookup.service + '.'];
    const seed = seeds.find((entry) => entry.file === 'environment/standins/' + standin.name + '.json')?.config ?? readSeed(directory, standin.name);
    const merged = mergedConfig(standin.config, seed);
    services.set(standin.name, [standin.config, seed]);
    requests.push({ ...lookupRequest({ standin, merged, routes: merged.routes }, lookup), returns: lookup.returns });
  }
  let fixed;
  try { fixed = fixedInputs(kit, checks, rules); }
  catch { return ['Cannot bind the public requests to caller invocations. Check the harness and record selectors.']; }
  if (fixed && lookups.some((r) => (r.record ?? 1) > fixed.inputs.length)) return ['A lookup names a nonexistent caller invocation.'];
  const position = (record) => Number.isInteger(record) ? record : record === 'last' ? fixed?.inputs.length : fixed?.positions[JSON.stringify(record)];
  if (replaySeed) {
    const gaps = replayProofProblems(checks.journey_case, replaySeed, rules, position, partial);
    if (gaps.length) return gaps;
  }
  return checkLookups({ lookups, services: Object.fromEntries(services), requests, checks: rules, position, witnesses });
}

// One possible fixture read. The verifier judges the recorded response independently.
function readRequest(services, rule) {
  const service = services.get(rule.service);
  const routes = (service?.routes ?? []).filter((route) => route.collection === rule.collection && ['get', 'list'].includes(route.action));
  // A concrete get or an unfiltered list provides a witness; the verifier accepts any valid read route.
  const seeded = (service?.state[rule.collection] ?? []).find((row) => Object.entries(rule.item ?? {}).every(([key, value]) => row[key] === value));
  const fields = { ...seeded, ...rule.item };
  for (const route of routes.sort((a, b) => Number(b.action === 'get') - Number(a.action === 'get'))) {
    const request = { ...emptyRequest(rule.service), route, method: route.method === '*' ? 'GET' : (route.method ?? 'GET') };
    const key = route.key ?? 'id';
    if (route.action === 'get') {
      if (fields[key] === undefined) continue;
      setRef(request, route.key_from ?? 'path.' + key, fields[key]);
    }
    for (const [field, ref] of Object.entries(route.match ?? {})) {
      if (fields[field] !== undefined) setRef(request, ref, fields[field]);
    }
    for (const [ref, value] of Object.entries(route.when ?? {})) {
      if (value !== null) setRef(request, ref, value);
    }
    const bound = boundPath(route.path, request.params);
    if (bound.unbound) continue;
    request.path = bound.path;
    if (routeFor(service.routes, request) === route) return { request };
  }
  return { problem: 'no fixture request could be built for this returned record' };
}

// The request that leaves a state rule's item as it asks: the route that
// updates it, that creates it when the state lacks it, or, for absent, that
// deletes it. The service's state follows the requests made so far.
// { request } (null when nothing is to be sent) or { problem }.
function stateRequest(services, rule) {
  const service = services.get(rule.service);
  if (!service) return { problem: `no kit stand-in config is named ${rule.service}` };
  const keyField = rule.key_field ?? 'id';
  if (!Array.isArray(service.state[rule.collection])) service.state[rule.collection] = [];
  const items = service.state[rule.collection];
  const at = items.findIndex((item) => isRecord(item) && String(item[keyField]) === String(rule.key));
  const action = rule.absent === true ? (at < 0 ? null : 'delete') : at < 0 ? 'create' : 'update';
  if (!action) return { request: null };
  // A route that asks for no particular form of request (when) comes first.
  const route = service.routes.filter((entry) => entry.action === action && entry.collection === rule.collection && (action === 'create' || (entry.key ?? 'id') === keyField))
    .sort((a, b) => Number(isRecord(a.when)) - Number(isRecord(b.when)))[0];
  if (!route) return { problem: `no route of ${rule.service} ${action}s an item of ${rule.collection} by ${keyField}` };
  const request = { ...emptyRequest(rule.service), route,
    method: String(route.method && route.method !== '*' ? route.method : { create: 'POST', update: 'PATCH', delete: 'DELETE' }[action]).toUpperCase() };
  for (const [ref, want] of Object.entries(isRecord(route.when) ? route.when : {})) setRef(request, ref, want);
  if (action !== 'create' && route.key_from) setRef(request, route.key_from, rule.key);
  else if (action !== 'create') request.params[route.key ?? 'id'] = String(rule.key);
  // Resolve the path before changing the simulated state. A nested update
  // may already have a concrete parent in an effect from another rule.
  const bound = boundPath(route.path, request.params);
  if (bound.unbound) {
    const problem = `the route ${request.method} ${route.path} of ${rule.service} needs ${bound.unbound}, which the rule does not give`;
    if (action !== 'update' || route.key_from || !route.path.split('/').includes('{' + keyField + '}')) return { problem };
    const pattern = routePattern(route.path);
    return { problem, stagedUpdate: (row) => row.service === rule.service && row.method === request.method &&
      pattern.exec(row.target.split('?')[0])?.groups?.[keyField] === encodeURIComponent(String(rule.key)) };
  }
  request.path = bound.path;
  const where = isRecord(rule.where) ? rule.where : {};
  const fields = Object.entries(where).map(([field, condition]) => [placed(where, field, condition), wanted(condition), condition]).filter(([, value]) => value !== undefined);
  if (action === 'create') {
    const item = { [keyField]: rule.key };
    for (const [field, value] of fields) setPath(item, field, value);
    request.body = { ...(isRecord(request.body) ? request.body : {}), ...item };
    items.push(structuredClone(item));
  } else if (action === 'update') {
    // Whole top-level fields, so a field-by-field merge keeps what the item
    // held beside what the rule asks; a field the route merges key by key
    // (merge) gets only what the rule asks under each of its keys, so nothing
    // stale beside it (an option's old id) is sent again; a key the rule asks
    // only for text, whose value is an object, keeps that object's form (a
    // typed property) with the text beside what it holds.
    const item = items[at];
    const merged = new Set(list(route.merge));
    const body = {};
    const textOnly = (top, key) => fields.filter(([field]) => field.split('.')[0] === top && field.split('.')[1] === key)
      .every(([field, , condition]) => isRecord(condition) && ('mentions' in condition || 'contains' in condition) && field.split('.').length <= 2 + Number(field.endsWith('.genesis_text')));
    for (const [field, value] of fields) {
      const [top, key, ...rest] = field.split('.');
      if (merged.has(top) && key !== undefined) {
        body[top] = isRecord(body[top]) ? body[top] : {};
        const stored = getPath(item, [top, key]);
        if (!isRecord(body[top][key]) && isRecord(stored) && textOnly(top, key)) body[top][key] = structuredClone(stored);
        if (isRecord(body[top][key]) && isRecord(stored) && textOnly(top, key)) setPath(body[top][key], rest.length ? rest : ['genesis_text'], value);
        else if (rest.length) setPath(body[top][key] = isRecord(body[top][key]) ? body[top][key] : {}, rest, value);
        else body[top][key] = value;
      } else setPath(item, field, value);
    }
    for (const [top, value] of Object.entries(body)) item[top] = { ...(isRecord(item[top]) ? item[top] : {}), ...structuredClone(value) };
    for (const [field] of fields) { const top = field.split('.')[0]; if (!merged.has(top)) body[top] = item[top]; }
    request.body = { ...(isRecord(request.body) ? request.body : {}), ...body };
  } else items.splice(at, 1);
  return { request };
}

// The request a check's recipe gives (eval.js expandRecipe), with a {name}
// path segment its args leave bound from the rule as for a matcher, or null.
function recipeRequest(repo, services, check) {
  const expanded = expandRecipe(repo, check.recipe);
  if (!isRecord(expanded?.request) || list(expanded.problems).length) return null;
  const given = expanded.request;
  const service = expanded.service ?? String(check.recipe.op ?? '').split('.')[0];
  if (!services.has(service)) return null;
  const request = { ...emptyRequest(service), method: String(given.method ?? 'GET').toUpperCase(), query: isRecord(given.query) ? { ...given.query } : {},
    headers: isRecord(given.headers) ? Object.fromEntries(Object.entries(given.headers).map(([key, value]) => [key.toLowerCase(), String(value)])) : {},
    body: given.body === undefined ? undefined : structuredClone(given.body), form: isRecord(given.form) ? given.form : undefined };
  for (const [field, condition] of Object.entries(isRecord(check.rule?.where) ? check.rule.where : {})) {
    const [source, name, ...deeper] = field.split('.');
    if (['path', 'response'].includes(source) && !deeper.length && wanted(condition) !== undefined) request.params[name] ??= String(wanted(condition));
  }
  const [target, search] = String(given.path ?? '/').split('?');
  const bound = boundPath(target, request.params);
  if (bound.unbound) return null;
  request.path = bound.path;
  for (const [key, value] of new URLSearchParams(search ?? '')) request.query[key] = value;
  request.route = routeFor(services.get(service).routes, request);
  return request;
}

// How many matching requests an effect's count asks for.
const timesOf = (count) => (Number.isInteger(count) ? count : isRecord(count) ? (Number.isInteger(count.min) ? count.min : count.max === 0 ? 0 : 1) : 1);

// The fields a reply rule asks of a reply record, merged into that record's
// slot; { problem } when another rule asks a value of a field there that
// this one's condition cannot share (strict: any other value).
function replyFields(slot, given, strict = false) {
  const where = isRecord(given) ? given : {};
  for (const [field, condition] of Object.entries(where)) {
    if (isRecord(condition?.row) && field.startsWith('stdout.json.')) {
      const keys = field.slice('stdout.json.'.length).split('.');
      const target = slot.json ??= {};
      const rows = getPath(target, keys) ?? [];
      if (!Array.isArray(rows)) return { problem: `${field} is already bound to a non-list` };
      const row = Object.fromEntries(Object.entries(condition.row).map(([k, v]) => [k, wanted(v)]));
      const matches = (item, selector) => isRecord(item) && Object.entries(selector).every(([key, value]) => Object.hasOwn(item, key) && item[key] === wanted(value));
      const limit = condition.before ? rows.findIndex((item) => matches(item, condition.before)) : -1;
      if (condition.before && matches(row, condition.before)) return { problem: `${field} cannot rank a row before itself` };
      if (!(limit < 0 ? rows : rows.slice(0, limit)).some((item) => matches(item, condition.row))) {
        rows.splice(limit < 0 ? rows.length : limit, 0, row);
      }
      setPath(target, keys, rows);
      continue;
    }
    const value = wanted(condition);
    if (value === undefined || field === 'signal') continue;
    const [target, path] = field.startsWith('stdout.json.') ? [slot.json ??= {}, field.slice('stdout.json.'.length)]
      : field.startsWith('stdin.json.') ? [slot.stdin_json ??= {}, field.slice('stdin.json.'.length)] : [slot, field];
    const keys = placed(where, path, condition).split('.');
    const had = keys.includes('*') ? undefined : getPath(target, keys);
    const merged = had === undefined ? value : strict ? (JSON.stringify(had) === JSON.stringify(value) ? had : undefined) : joined(had, value, condition);
    if (merged === undefined) return { problem: `another rule asks the reply's ${field} to be ${JSON.stringify(had)}` };
    setPath(target, keys, merged);
  }
  return {};
}

// A request as the fixture sends it and the dry run tries it: the service's
// address and token variables, the headers the stand-in requires, the path
// with its query, and the body: a recipe's form as a form-encoded text (a
// list repeats its key), else JSON.
function sent(entry, request) {
  const { standin, merged } = entry;
  const encoded = (fields) => {
    const out = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of Array.isArray(value) ? value : [value]) out.append(key, isRecord(item) ? JSON.stringify(item) : String(item));
    return out.toString();
  };
  const query = encoded(request.query);
  const form = isRecord(request.form) ? encoded(request.form) : null;
  const required = { ...merged.headers, ...(isRecord(request.route?.headers) ? request.route.headers : {}) };
  const type = form !== null ? 'application/x-www-form-urlencoded' : request.body === undefined ? null : 'application/json';
  // A required header with a list of values takes its first.
  const headers = { ...Object.fromEntries(Object.entries(required).map(([key, value]) => [key.toLowerCase(), String(Array.isArray(value) ? value[0] : value)])), ...request.headers,
    ...(type ? { 'content-type': type } : {}) };
  return { service: standin.name, url_env: standin.url, token_env: standin.token, token: `genesis-test-${standin.name}`, method: request.method,
    target: request.target ?? `${request.path}${query ? `?${query}` : ''}`, headers,
    ...(form !== null ? { form } : request.body === undefined ? {} : { body: request.body }) };
}

// A direct readback of the same row can constrain an adjacent partial
// update. Write only exact values in a mergeable group through the real
// route. Never replace an explicit value or use the update's own result.
function fillReadback(previous, read, where) {
  const { request: update, route } = previous;
  if (!update || update.form !== undefined || (update.body !== undefined && !isRecord(update.body))
      || read.route?.action !== 'get' || read.route.body || read.route.protocol
      || route?.action !== 'update' || route.protocol || route.collection !== read.route.collection
      || update.service !== read.service || update.target !== read.path || !Array.isArray(route.merge)) return;
  for (const [field, condition] of Object.entries(where)) {
    const [source, group, ...keys] = field.split('.');
    if (source !== 'response' || !route.merge.includes(group) || !keys.length
        || (isRecord(condition) && !Object.hasOwn(condition, 'equals'))) continue;
    const path = [group, ...keys];
    if (path.some((key) => ['*', '__proto__', 'constructor', 'prototype'].includes(key))) continue;
    const value = wanted(condition);
    if (value === undefined || Object.keys(update.capture ?? {}).some((token) => JSON.stringify(value).includes(token))) continue;
    let node = update.body;
    for (const key of path) {
      if (node === undefined || (!isRecord(node) && !Array.isArray(node))) break;
      node = node[key];
    }
    if (node !== undefined) continue;
    setPath(update.body ??= {}, path, value);
    update.headers['content-type'] ??= 'application/json';
  }
}

// A more specific witness can satisfy an independent count or trigger on
// the same endpoint. Captures do not affect the HTTP payload.
function coversFields(actual, wanted) {
  if (!isRecord(wanted)) return isDeepStrictEqual(actual, wanted);
  return isRecord(actual) && Object.entries(wanted).every(([key, value]) => Object.hasOwn(actual, key) && coversFields(actual[key], value));
}

function coversRequest(existing, wanted) {
  if (existing.service !== wanted.service || existing.method !== wanted.method) return false;
  const [endpoint, query] = existing.target.split('?');
  const [path, filters] = wanted.target.split('?');
  const actual = new URLSearchParams(query), expected = new URLSearchParams(filters);
  return endpoint === path && [...expected.keys()].every((key) => isDeepStrictEqual(actual.getAll(key), expected.getAll(key)))
    && (wanted.form === undefined || existing.form === wanted.form)
    && (wanted.body === undefined || coversFields(existing.body, wanted.body))
    && Object.entries(wanted.headers).every(([key, value]) => existing.headers[key] === value);
}

// Both the dry run and the recorded positive fixture get these values from
// actual responses. Only the fixture's own data crosses invocation boundaries.
const FIXTURE_BINDINGS = `
import re
from urllib.parse import quote
def resolved(value):
    if isinstance(value, str) and re.search(r'__edd_ref_[0-9]+__', value):
        raise SystemExit('unresolved fixture reference; dependent steps blocked')
    return value
def substitute(value):
    if isinstance(value, dict):
        return {k: substitute(v) for k, v in value.items()}
    if isinstance(value, list):
        return [substitute(v) for v in value]
    return bindings[value] if isinstance(value, str) and value in bindings else resolved(value)
def prepare_request(r):
    target = r['target']
    for token, value in bindings.items():
        target = target.replace(token, quote(str(value), safe=''))
    return {**r, 'target': resolved(target), 'headers': substitute(r['headers']), **({'body': substitute(r['body'])} if 'body' in r else {})}
def capture(r, response, status):
    for token, ref in r.get('capture', {}).items():
        # Never include a response body, URL, credential or captured value in diagnostics.
        try:
            if ref['path'][0] == 'response' and not 200 <= status < 300:
                raise ValueError()
            value = {**r, 'response': response}
            for key in ref['path']:
                value = value[int(key)] if isinstance(value, list) else value[key]
            if 'extract' in ref:
                left, right = ref['extract']
                _, start, rest = value.partition(left)
                value, end, _ = rest.partition(right)
                if not start or not end:
                    raise ValueError()
            if value is None:
                raise ValueError()
        except (AttributeError, KeyError, TypeError, ValueError, IndexError):
            raise SystemExit(f"{r['service']} {r['method']} HTTP {status}: cannot capture {'.'.join(ref['path'])}; dependent steps blocked") from None
        bindings[token] = value
def output(stdout):
    if '__edd_ref_' not in stdout:
        return stdout
    if stdout in bindings:
        return str(bindings[stdout])
    return json.dumps(substitute(json.loads(stdout)), ensure_ascii=False)`;

// Sends the requests to the shipped stand-in server in-process and writes the
// replies, as the fixture would in main, then judges the checks on that
// evidence with the shipped checks.py: { results: { id: [result, evidence] } }
// or { error }.
const FOLLOW = `import re, time, urllib.parse
followed = set()
def matches(expected, actual):
    if type(expected) is not type(actual):
        return False
    if isinstance(expected, dict):
        return all(k in actual and matches(v, actual[k]) for k, v in expected.items())
    if isinstance(expected, list):
        return len(expected) == len(actual) and all(map(matches, expected, actual))
    return expected == actual

def follow(r, status, response, deliver):
    if status == 207 or not 200 <= status < 300:
        return
    for step in r.get("observe", []):
        if step["id"] in followed or not matches(step["match"], {"body":r.get("body"),"response":response}):
            continue
        followed.add(step["id"])
        op = step["read"]
        def resolve(x):
            if isinstance(x, list):
                return [resolve(v) for v in x]
            if not isinstance(x, dict):
                return x
            if "$ref" not in x:
                return {k: resolve(v) for k,v in x.items()}
            v = {"body": r.get("body"), "response": response}
            for k in x["$ref"].split("."):
                v = v[int(k)] if isinstance(v,list) else v[k]
            if type(v) not in (str,int,float,bool):
                raise ValueError("Missing trigger value")
            return v
        def segment(m):
            return urllib.parse.quote(str(resolve({"$ref":m[1]})),safe="")
        target = re.sub("[{]([^{}]+)[}]",segment,op["target"])
        if step.get("query"):
            target += "?" + urllib.parse.urlencode(resolve(step["query"]))
        deliver({**resolve(op), "target":target}, step["delay_ms"])
`;
const SIMULATE = `${FOLLOW}
import json, sys
from datetime import datetime, timedelta, timezone
from itertools import count
${FIXTURE_BINDINGS}
bindings = {}
sys.path.insert(0, sys.argv[1])
import standin
# In-process calls can finish in one millisecond. Keep simulated invocations
# disjoint so a request in one cannot satisfy another during fixture checks.
epoch, ticks = datetime.now(timezone.utc), count()
standin.now = lambda: (epoch + timedelta(milliseconds=next(ticks))).isoformat(timespec="milliseconds")
job = json.load(open(sys.argv[2], encoding="utf-8"))
root = job["evidence"]
services = standin.scenario(job["services"], f"{root}/services")
def send(r):
    r = prepare_request(r)
    raw = r["form"].encode("utf-8") if "form" in r else json.dumps(r["body"]).encode("utf-8") if "body" in r else b""
    status, reply, _ = services[r["service"]].handle(r["method"], r["target"], r["headers"], raw)
    capture(r, reply, status)
    def deliver(req, delay):
        if services[r["service"]].events and not services[r["service"]].scheduled:
            services[r["service"]].events.flush()
        send(req)
    follow(r, status, reply, deliver)
for r in job["requests"]:
    send(r)
for i, record in enumerate(job["replies"], 1):
    record["started_at"] = standin.now()
    for r in record.pop("requests", []):
        send(r)
    record['stdout'] = output(record['stdout'])
    record.setdefault("finished_at", standin.now())
    for service in services.values():
        service.complete_record(i, record['started_at'], record['finished_at'])
    standin.prepare(f"{root}/replies/{i:04d}.json")
    with open(f"{root}/replies/{i:04d}.json", "w", encoding="utf-8") as out:
        json.dump(record, out)
`;
function dryRun(checks, job) {
  const first = simulateFixture(checks, job);
  if (first.error || !checks.checks.some(acrossAttempts)) return first;
  const second = simulateFixture(checks, job);
  if (second.error) return second;
  for (const check of checks.checks) {
    const id = check.id;
    const results = [first.results[id], second.results[id]];
    if (acrossAttempts(check) && results.every((row) => row?.[0] === 'unknown')) {
      const compared = compareAttempts(check, [first.report[id], second.report[id]]);
      first.results[id] = [compared.result, compared.evidence];
    } else if (results[1]?.[0] !== 'pass') first.results[id] = results[1];
  }
  return first;
}

function simulateFixture(checks, job) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'genesis-fixture-'));
  const failed = (run) => (run.error?.message ?? run.stderr?.trim().split('\n').at(-1)) || `exit ${run.status}`;
  try {
    const evidence = path.join(folder, 'evidence');
    writeFileSync(path.join(folder, 'job.json'), JSON.stringify({ ...job, evidence }));
    writeFileSync(path.join(folder, 'checks.json'), JSON.stringify(checks));
    const simulated = spawnPython(['-I', '-c', SIMULATE, ASSETS, path.join(folder, 'job.json')], { encoding: 'utf8' });
    if (simulated.status !== 0) return { error: failed(simulated) };
    const rows = path.join(folder, 'rows');
    const judged = spawnPython([CHECKS_PY, '--checks', path.join(folder, 'checks.json'), '--evidence', evidence, '--rows', rows, '--out', path.join(folder, 'out')], { encoding: 'utf8' });
    if (judged.status !== 0 || !existsSync(rows)) return { error: failed(judged) };
    const report = path.join(folder, 'out/nearmiss.json');
    return { report: existsSync(report) ? readJSON(report).checks : {}, results: Object.fromEntries(readFileSync(rows, 'utf8').split('\n').filter(Boolean).map((row) => row.split('\t')).map(([, id, result, text]) => [id, [result, text ?? '']])) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const quoted = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
// The fixture script: the requests through Python's standard library, each
// to its stand-in's address with its token, then each reply through
// record.py, and exit 0.
const HTTP_SEND = `
    data = r["form"].encode("utf-8") if "form" in r else json.dumps(r["body"]).encode("utf-8") if "body" in r else None
    request = urllib.request.Request(os.environ[r["url_env"]].rstrip("/") + r["target"], data=data, method=r["method"])
    for name, value in r["headers"].items():
        request.add_header(name, value.replace(r["token"], os.environ.get(r["token_env"], r["token"])))
    try:
        with urllib.request.urlopen(request, timeout=10) as result:
            status, response = result.status, result.read()
    except urllib.error.HTTPError as error:
        status, response = error.code, error.read()`;
const SEND = `import json, os, sys, urllib.error, urllib.request
for line in sys.stdin:
    if not line.strip():
        continue
    r = json.loads(line)${HTTP_SEND}`;
const SEND_BOUND = `import json, os, sys, urllib.error, urllib.request
from pathlib import Path
${FOLLOW}
${FIXTURE_BINDINGS}
store = Path(sys.argv[1]) / 'values.json'
bindings = json.loads(store.read_text()) if store.exists() else {}
def send(step, delay=0):
    if delay:
        time.sleep(delay / 1000)
    r = prepare_request(step)${HTTP_SEND}
    if r.get('capture') or r.get('observe'):
        try:
            answer = json.loads(response)
        except ValueError:
            answer = response.decode('utf-8')
        capture(r, answer, status)
        follow(r, status, answer, send)
for step in json.loads(sys.argv[2]):
    send(step)
sys.stdout.write(output(sys.argv[3]))
sys.stderr.write(sys.argv[4])
store.write_text(json.dumps(bindings))
(store.parent / 'complete').touch()
sys.exit(int(sys.argv[5]))`;

// Only positive controls perform this extra read automatically. The agent
// receives neither this script nor the event plan.
const FOLLOW_SEND = FOLLOW + `
import json, os, sys, urllib.error, urllib.request
def send(r, delay=0):
    if delay:
        time.sleep(delay / 1000)
    data = r["form"].encode("utf-8") if "form" in r else json.dumps(r["body"]).encode("utf-8") if "body" in r else None
    request = urllib.request.Request(os.environ[r["url_env"]].rstrip("/") + r["target"], data=data, method=r["method"])
    for name, value in r["headers"].items():
        request.add_header(name, value.replace(r["token"], os.environ.get(r["token_env"], r["token"])))
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        error.read()
        return
    if r.get("observe"):
        follow(r, response.status, json.loads(raw) if raw else None, send)
for line in sys.stdin:
    if line.strip():
        send(json.loads(line))`;
function sendRequests(requests) {
  if (!requests.length) return [];
  return [`python3 -c ${quoted(requests.some((r) => r.observe) ? FOLLOW_SEND : SEND)} <<'GENESIS_REQUESTS'`, ...requests.map(({ service, ...request }) => JSON.stringify(request)), 'GENESIS_REQUESTS'];
}

function fixtureScript(requests, replies) {
  const lines = ['#!/bin/sh', FIXTURE_MARK];
  const dynamic = replies.some((reply) => reply.requests?.some((request) => request.capture));
  if (dynamic) lines.push('values=$(mktemp -d) || exit 1', 'trap \'rm -rf "$values"\' EXIT', 'chown 65534:65534 "$values" || exit 1');
  lines.push(...sendRequests(requests));
  replies.forEach((reply, index) => {
    const stdin = Object.hasOwn(reply, 'stdin') ? `/tmp/genesis-stdin-${index + 1}` : null;
    if (stdin) lines.push(`printf %s ${quoted(reply.stdin)} > ${stdin}`);
    const body = [...sendRequests(reply.requests ?? []), 'printf %s "$1"; printf %s "$2" >&2; exit "$3"'].join('\n');
    const command = dynamic ? `python3 -c ${quoted(SEND_BOUND)} "$values" ${quoted(JSON.stringify(reply.requests ?? []))}` : `sh -c ${quoted(body)} sh`;
    const run = `python3 /opt/record.py --evidence /evidence/replies${stdin ? ` --stdin ${stdin}` : ''} -- ${command} ${quoted(reply.stdout)} ${quoted(reply.stderr)} ${reply.exit_status}`;
    lines.push(run);
    if (dynamic) lines.push(`test "$?" = ${reply.exit_status} && test -f "$values/complete" && rm "$values/complete" || exit 1`);
  });
  lines.push('exit 0', '');
  return lines.join('\n');
}

// A kit can declare that each nonempty instruction line is one literal stdin.
// Resolve input selectors with the verifier's own matcher, against the actual
// caller input, before synthesizing any responses or issuing fixture requests.
export function fixedInputs(kit, checks, gating) {
  if (!checks.journey_case || !existsSync(path.join(kit, 'harness.json'))
      || readJSON(path.join(kit, 'harness.json')).stdin_mode !== 'lines') return null;
  const inputs = checks.journey_case.instruction.split('\n').filter((line) => line.trim());
  const selectors = new Map();
  function visit(rule) {
    if (!isRecord(rule)) return;
    if (isRecord(rule.record?.where)) selectors.set(JSON.stringify(rule.record), rule.record);
    [...list(rule.rules), ...list(rule.steps), rule.first, rule.then].forEach(visit);
  }
  gating.forEach(({ rule }) => visit(rule));
  list(checks.happened).forEach(visit);
  if (!selectors.size) return { inputs, positions: {} };
  const program = `import json, sys
sys.path.insert(0, sys.argv[1])
from checks import Unknown, reply_parts
inputs, selectors = json.load(sys.stdin)
positions = {}
for key, selector in selectors.items():
    if not all(field == "stdin" or field.startswith("stdin.") for field in selector["where"]):
        continue
    try:
        positions[key] = reply_parts({"record": selector}, {"replies": [{"stdin": line} for line in inputs]})[2] + 1
    except Unknown:
        positions[key] = 0
print(json.dumps(positions))`;
  const bound = spawnPython(['-B', '-c', program, ASSETS], {
    encoding: 'utf8', input: JSON.stringify([inputs, Object.fromEntries(selectors)]),
  });
  if (bound.status !== 0) throw new Error(`Could not bind the fixture's caller inputs: ${bound.stderr || bound.error}`);
  return { inputs, positions: JSON.parse(bound.stdout) };
}

// A count on a route and assertions on individual receipts can describe
// the same writes. Keep their original rules for the verifier. Construct a
// shared fixture only for subsets or an unambiguous parent text predicate
// witnessed by an explicit child field. No merging across invocations.
function shareEffectReceipts(services, groups, effects) {
  const bySpecificity = (row) => Object.values(effects.get(row)?.where ?? {})
    .reduce((count, value) => count + (Array.isArray(value?.mentions) ? value.mentions.length : 1), 0);
  const compatible = (a, b) => {
    if (a.service !== b.service || a.method !== b.method || a.target !== b.target) return false;
    const narrow = effects.get(a)?.where ?? {};
    const broad = effects.get(b)?.where ?? {};
    return Object.entries(broad).every(([k, v]) => {
      if (!Object.hasOwn(narrow, k)) return false;
      const detail = narrow[k];
      if (isDeepStrictEqual(detail, v)) return true;
      // A receipt mentioning every requested phrase also witnesses a
      // count on any subset of those phrases, independent of their order.
      if (!isRecord(v) || !isRecord(detail) ||
          !Object.hasOwn(v, 'mentions') || !Object.hasOwn(detail, 'mentions') ||
          ![v, detail].every((c) => Object.keys(c).every((key) => ['mentions', 'compare'].includes(key))) ||
          (v.compare ?? 'exact') !== (detail.compare ?? 'exact')) return false;
      const terms = [detail.mentions].flat();
      return [v.mentions].flat().every((term) => terms.includes(term));
    });
  };
  for (const group of [...groups].reverse()) {
    // Merge a single detailed sibling at a time. Preserve explicit
    // multiplicity and skip ambiguous text or conflicting fields.
    for (const row of [...new Set(group)].filter((r) => effects.has(r))) {
      const rule = effects.get(row);
      if (!group.includes(row) || timesOf(rule.count) !== 1) continue;
      const fields = Object.entries(rule.where ?? {});
      const text = fields.filter(([,v]) => typeof v?.mentions === 'string' && v.mentions);
      if (!text.length) continue;
      const matches = group.filter((other) => {
        const detail = effects.get(other);
        if (other === row || !detail || timesOf(detail.count) !== 1 || other.service !== row.service ||
            other.method !== row.method || other.target !== row.target) return false;
        const nested = Object.entries(detail.where ?? {});
        return fields.every(([k,v]) => !Object.hasOwn(detail.where ?? {}, k) || isDeepStrictEqual(detail.where[k], v))
          && text.every(([k,v]) => nested.some(([path,condition]) =>
            path.startsWith(k + '.') && wanted(condition) === v.mentions));
      });
      if (matches.length !== 1) continue;
      const other = matches[0];
      const merged = { ...rule, where: { ...rule.where, ...effects.get(other).where } };
      const { request } = matcherRequest(services, merged);
      if (!request) continue;
      const replacement = sent(services.get(request.service), request);
      effects.set(replacement, merged);
      group[group.indexOf(other)] = replacement;
      group.splice(group.indexOf(row), 1);
    }
    // Two assertions may constrain different phrases in a receipt. When
    // the same call declares an exact total, try a shared witness only
    // for an unambiguous overlap. The verifier still applies every rule.
    const singles = [...new Set(group)].filter((r) => effects.get(r)?.count === 1);
    for (const row of singles) {
      if (!group.includes(row)) continue;
      const rule = effects.get(row);
      for (const [key, constraint] of Object.entries(rule.where ?? {})) {
        if (!Array.isArray(constraint?.mentions) || Object.keys(constraint).length !== 1) continue;
        const base = { ...rule.where };
        delete base[key];
        const same = singles.filter((r) => group.includes(r) && r.service === row.service &&
          r.method === row.method && r.target === row.target && isDeepStrictEqual(effects.get(r).status, rule.status) &&
          Object.keys(effects.get(r).where?.[key] ?? {}).length === 1 &&
          Array.isArray(effects.get(r).where[key].mentions) &&
          isDeepStrictEqual({ ...effects.get(r).where, [key]: constraint }, rule.where));
        if (!group.some((r) => {
          const count = effects.get(r)?.count;
          return Number.isInteger(count) && count > 0 && same.length > count &&
            r.service === row.service && r.method === row.method && r.target === row.target &&
            isDeepStrictEqual(effects.get(r).where ?? {}, base);
        })) continue;
        const matches = same.filter((r) => r !== row && constraint.mentions.some((s) =>
          effects.get(r).where[key].mentions.includes(s)));
        if (matches.length !== 1) continue;
        const [other] = matches;
        const mentions = [...new Set([...constraint.mentions, ...effects.get(other).where[key].mentions])];
        const merged = { ...rule, where: { ...base, [key]: { mentions } } };
        const { request } = matcherRequest(services, merged);
        if (!request) continue;
        const replacement = sent(services.get(request.service), request);
        effects.set(replacement, merged);
        group[group.indexOf(other)] = replacement;
        group.splice(group.indexOf(row), 1);
        break;
      }
    }
    // A run-wide count includes all invocations. A numbered count only
    // includes requests inside that call. More specific receipts count first.
    const candidates = [...new Set(group)].filter((row) => effects.has(row)).sort((a,b) => bySpecificity(b) - bySpecificity(a));
    for (const row of candidates) {
      const pool = group === groups[0] ? groups.flat() : group;
      const covered = pool.filter((r) => r !== row && effects.has(r) && compatible(r, row)).length;
      let extra = Math.min(covered, group.filter((r) => r === row).length);
      while (extra-- > 0) group.splice(group.lastIndexOf(row), 1);
    }
  }
}

// Place only missing witnesses. An ordering constraint on two existing
// writes must not issue either one again. Never move writes between calls.
function ensureOrder(first, then, groups) {
  const before = (row) => isDeepStrictEqual(row, first.request);
  const after = (row) => isDeepStrictEqual(row, then.request);
  const a = first.group ?? groups.find((rows) => rows.some(before));
  const b = then.group ?? groups.findLast((rows) => rows.some(after));
  const source = a ?? b ?? groups[0];
  const target = b ?? source;
  const i = source.findIndex(before);
  const j = target.findLastIndex(after);
  if (i < 0) source.splice(source === target && j >= 0 ? j : source.length, 0, first.request);
  if (j < 0 || (source === target && i === j)) target.push(then.request);
  else if (source === target && i > j) source.splice(j, 0, source.splice(i, 1)[0]);
}

// Writes tests/fixtures/journey.sh and its fixtures entry (origin author,
// note "generated from the rules", expect pass for every gating check) from
// the rules of a package of checks.json 1.2, in the order of its checks:
// first what happened asks for, then for each rule the request that
// satisfies it, from its recipe's request when it came from a recipe, else
// built from its matcher, or, for a state rule, from the route that updates,
// creates or deletes the item; for a reply rule, a command through record.py
// that prints the fields it asks for. The requests are tried against the
// shipped stand-in server and judged by checks.py before they are written:
// each gating check they do not satisfy is listed (unsatisfied), so a worker
// writes that part by hand. It writes nothing while the package has a
// fixture of the author's own, a journey.sh it did not write, steps, or no
// gating check with a rule (skipped says why). The fixture stays generated
// while its entry keeps the note; another note makes it the author's.
// { file, written, skipped, unsatisfied }, waiting (the gating checks whose
// part gives no rule yet), and unverified when the requests could not be tried.
export function generateFixture(repo, name, directory) {
  const skip = (skipped) => ({ file: null, written: [], skipped, unsatisfied: [] });
  let checks;
  try { checks = readJSON(path.join(directory, 'tests/checks.json')); } catch { return skip('tests/checks.json cannot be read'); }
  if (!isRecord(checks) || checks.schema_version !== '1.2') return skip('the package is not in checks.json 1.2');
  const eventError = eventProblem(checks.journey_case?.external_events, checks.journey_case?.services);
  if (eventError) return skip(eventError);
  const gating = list(checks.checks).filter((check) => isRecord(check) && check.role === 'gating' && typeof check.id === 'string');
  if (!gating.some((check) => isRecord(check.rule))) return skip('no gating check has a rule yet');
  if (packageSteps(directory).length) return skip('the package has steps, where a fixture is one script per step, which the author writes');
  const fixtures = list(checks.fixtures);
  const ours = fixtures.find((fixture) => isRecord(fixture) && fixture.name === FIXTURE && fixture.note === GENERATED);
  const own = fixtures.find((fixture) => isRecord(fixture) && fixture !== ours && !['review', 'self-review'].includes(fixture.origin));
  if (own) return skip(`the package has the author's fixture ${own.name}`);
  if (fixtures.some((fixture) => isRecord(fixture) && fixture.name === FIXTURE && fixture !== ours)) return skip(`a reviewer's fixture is named ${FIXTURE}`);
  const script = path.join(directory, FIXTURE_FILE);
  const present = readText(script);
  if (!ours && present !== null && present.split('\n')[1] !== FIXTURE_MARK) return skip(`${FIXTURE_FILE} is there and was not written from the rules`);
  const kit = kitDirectory(repo);
  const selected = checkKitRuntime(repo, changeRuntime(repo, name));
  const services = new Map((selected ?? kitStandins(kit, [])).map((standin) => {
    const seed = readSeed(directory, standin.name);
    const merged = mergedConfig(standin.config, seed);
    return [standin.name, { standin, seed, merged, routes: merged.routes, state: structuredClone(merged.collections) }];
  }));
  const record = existsSync(path.join(kit, 'environment/record.py'));
  const unsatisfied = [];
  const requests = [];
  const orders = [];
  const bindings = [];
  const slots = new Map();
  const stateWrites = new Map();
  const pendingUpdates = [];
  const effects = new Map();
  const add = (request, rule) => {
    const row = sent(services.get(request.service), request);
    stateWrites.set(row, rule);
    requests.push(row);
  };
  const witnesses = new Map();
  const boundLookups = checks.journey_case?.lookups !== undefined;
  if (boundLookups || checks.journey_case?.services?.includes('web-replay')) {
    const issues = sourceProblems(kit, directory, checks, [], witnesses);
    if (issues.length) {
      // An unavailable probe or an invalid lookup must not erase proven reads.
      return { file: null, written: [], skipped: null, source_problems: issues,
        unsatisfied: issues.map((reason) => ({ check: 'lookup', reason })) };
    }
  }
  const fixed = fixedInputs(kit, checks, gating);
  if (fixed) fixed.inputs.forEach((stdin, i) => slots.set(i + 1, { stdin }));
  function replySlot(record) {
    if (fixed) {
      if (record == null || record === 'last') return fixed.inputs.length;
      if (Number.isInteger(record)) return record > 0 && record <= fixed.inputs.length ? record : 0;
      return fixed.positions[JSON.stringify(record)] ?? 0;
    }
    return Number.isInteger(record) ? record : isRecord(record?.where) ? `where ${JSON.stringify(record.where)}` : 'last';
  }
  function scoped(selector, request, fail, strict = false, cursor = new Map()) {
    if (selector === undefined) { if (request) requests.push(request); return; }
    if (!record) { fail('an invocation requires record.py'); return; }
    const key = replySlot(selector);
    if (!key) { fail('record does not select one of the fixed caller inputs'); return; }
    const slot = slots.get(key) ?? {};
    const selected = replyFields(slot, fixed ? null : selector?.where, strict);
    if (selected.problem) { fail(selected.problem); return; }
    slots.set(key, slot);
    if (!request) return;
    // Reuse witnesses between rules, but never collapse successive events
    // of a single count, order or chain into one observation.
    const plan = slot.requests ??= [];
    const start = cursor.get(key) ?? 0;
    let at = plan.findIndex((other, i) => i >= start && (coversRequest(other, request) || coversRequest(request, other)));
    if (at < 0) at = plan.push(request) - 1;
    else if (!coversRequest(plan[at], request)) Object.assign(plan[at], request);
    cursor.set(key, at + 1);
    return plan[at];
  }
  let variable = 0;
  function planChain(rule, check, fail, strict) {
    const sources = new Map();
    const cursor = new Map();
    let previous;
    const bind = (value) => {
      if (Array.isArray(value)) return value.map(bind);
      if (!isRecord(value)) return value;
      if (typeof value.$ref !== 'string') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, bind(v)]));
      const [name, ...path] = value.$ref.split('.');
      const request = sources.get(name);
      if (!request || !['body', 'response', 'headers', 'method'].includes(path[0])) {
        fail(`supply an authored fixture for ${value.$ref}`);
        return undefined;
      }
      const ref = { path, extract: value.extract };
      const existing = Object.entries(request.capture ?? {}).find(([, other]) => isDeepStrictEqual(other, ref));
      if (existing) return existing[0];
      const token = `__edd_ref_${++variable}__`;
      (request.capture ??= {})[token] = ref;
      return token;
    };
    for (const step of list(rule.steps)) {
      if (step?.type === 'state') { previous = null; continue; }
      if (!isRecord(step) || step.record === undefined) { fail('each chain event selects an invocation'); return; }
      if (step.type === 'reply') {
        previous = null;
        satisfy({ ...step, where: bind(step.where) }, check, fail, false, strict);
        continue;
      }
      const where = bind({ ...step.where, ...step.assert });
      const made = matcherRequest(services, { ...step, where });
      if (made.problem) { fail(made.problem); return; }
      const route = made.request.route;
      if (previous?.slot === replySlot(step.record)) fillReadback(previous, made.request, where);
      const request = scoped(step.record, sent(services.get(step.service), made.request), fail, strict, cursor);
      previous = { request, route, slot: replySlot(step.record) };
      if (step.as) sources.set(step.as, request);
    }
  }
  // Scoped service requests run inside record.py, including the empty slot
  // needed to demonstrate that a caller invocation made no matching request.
  function requestSlot(type, selector, strict, fail) {
    if (selector === undefined) return requests;
    if (!record) { fail(`${type}.record requires record.py`); return null; }
    const key = replySlot(selector);
    if (!key) { fail(`${type}.record does not select one of the fixed caller inputs`); return null; }
    const slot = slots.get(key) ?? {};
    const selected = replyFields(slot, fixed ? null : selector?.where, strict);
    if (selected.problem) { fail(selected.problem); return null; }
    slots.set(key, slot);
    return slot.requests ??= [];
  }
  // What happened asks for first, unless a rule sends the same.
  const first = [];
  for (const entry of list(checks.happened)) {
    if (isRecord(entry) && entry.reply === true) {
      if (record) slots.set('last', slots.get('last') ?? {});
      else unsatisfied.push({ check: 'happened', reason: 'happened asks for a reply, and the kit has no environment/record.py to record one' });
      continue;
    }
    const made = isRecord(entry) ? matcherRequest(services, entry) : { problem: 'an entry is no matcher' };
    if (made.problem) unsatisfied.push({ check: 'happened', reason: made.problem });
    else if (entry.record !== undefined) scoped(entry.record, sent(services.get(entry.service), made.request), (reason) => unsatisfied.push({ check: 'happened', reason }));
    else first.push(sent(services.get(made.request.service), made.request));
  }
  // What a rule asks to be sent or replied; the check's recipe gives the
  // request of its own rule. all: each rule; any: the first rule that can be
  // met, what a rule tried before it asked being taken back, first without
  // joining texts into a field another rule set (strict), then with.
  const satisfy = (rule, check, fail, own, strict = false) => {
    if (!isRecord(rule)) { fail('it has no rule'); return; }
    if (rule.type === 'chain') planChain(rule, check, fail, strict);
    else if (rule.type === 'stable') return; // Only compare observations supplied by an independent, controlled scenario.
    else if (rule.type === 'no_effect') scoped(rule.record, null, fail, strict);
    else if (rule.type === 'all') list(rule.rules).forEach((sub) => satisfy(sub, check, fail, false, strict));
    else if (rule.type === 'any') {
      const reasons = [];
      for (const [sub, exact] of [...(strict ? [] : list(rule.rules).map((entry) => [entry, true])), ...list(rule.rules).map((entry) => [entry, strict])]) {
        // Roll back mutable reply fields, retaining immutable receipt identity.
        const snapshot = [...slots].map(([key, slot]) => [key, { ...structuredClone(slot),
          ...(slot.requests ? { requests: [...slot.requests] } : {}) }]);
        const saved = { count: requests.length, orders: orders.length, bindings: bindings.length, slots: snapshot, states: [...services].map(([key, entry]) => [key, structuredClone(entry.state)]) };
        const problems = [];
        satisfy(sub, check, (reason) => problems.push(reason), false, exact);
        if (!problems.length) return;
        reasons.push(problems[0]);
        requests.length = saved.count;
        orders.length = saved.orders;
        bindings.length = saved.bindings;
        slots.clear();
        saved.slots.forEach(([key, value]) => slots.set(key, value));
        saved.states.forEach(([key, state]) => { services.get(key).state = state; });
      }
      fail(`no rule of the any rule can be met: ${reasons.join('; ')}`);
    } else if (rule.type === 'read') {
      const lookup = witnesses.get(rule);
      if (boundLookups && !lookup) { fail('no declared lookup returned the required ' + rule.service + '.' + rule.collection + ' item'); return; }
      const made = lookup ? null : readRequest(services, rule);
      if (made?.problem) { fail(made.problem); return; }
      const entry = services.get(rule.service);
      const request = lookup ? lookupRequest(entry, lookup) : sent(entry, made.request);
      const destination = requestSlot(rule.type, rule.record ?? lookup?.record, strict, fail);
      if (!destination) return;
      if (!lookup || !destination.some((row) => JSON.stringify(row) === JSON.stringify(request))) destination.push(request);
    } else if (rule.type === 'effect') {
      const destination = requestSlot(rule.type, rule.record, strict, fail);
      if (!destination || timesOf(rule.count) === 0) return;
      const recipe = own && isRecord(check.recipe) ? recipeRequest(repo, services, check) : null;
      const made = recipe ? { request: recipe } : matcherRequest(services, rule);
      if (made.problem) { fail(made.problem); return; }
      const row = sent(services.get(made.request.service), made.request);
      // A single receipt can be evidence for several requirements. Apply
      // the largest requested minimum, never the sum of repeated assertions.
      const existing = destination.filter((item) => isDeepStrictEqual(item, row) || (!effects.has(item) && coversRequest(item, row)));
      const receipt = existing[0] ?? row;
      if (!recipe && (!existing.length || timesOf(rule.count) > existing.length)) effects.set(receipt, rule);
      for (let count = existing.length; count < timesOf(rule.count); count++) destination.push(receipt);
    } else if (rule.type === 'order') {
      const before = isRecord(rule.first) ? matcherRequest(services, rule.first) : { problem: 'first is no matcher' };
      const after = isRecord(rule.then) ? matcherRequest(services, rule.then) : { problem: 'then is no matcher' };
      if (before.problem || after.problem) { fail(before.problem ?? after.problem); return; }
      const pair = [];
      for (const [key, made] of [['first', before], ['then', after]]) {
        const selector = rule[key].record;
        if (!requestSlot(`order.${key}`, selector, strict, fail)) return;
        pair.push({ matcher: rule[key], key: selector === undefined ? null : replySlot(selector), request: sent(services.get(made.request.service), made.request) });
      }
      orders.push(pair);
    } else if (rule.type === 'state') {
      const made = stateRequest(services, rule);
      if (made.problem) fail(made.problem, made.stagedUpdate);
      else if (rule.record !== undefined) scoped(rule.record, made.request ? sent(services.get(rule.service), made.request) : null, fail, strict);
      else if (made.request) add(made.request, rule);
    } else if (rule.type === 'binding') {
      const problem = bindingProblem(rule);
      if (problem) { fail(problem); return; }
      if (!record || !fixed || [rule.left, rule.right].some((ref) => !replySlot(ref.record))) {
        fail('binding needs numbered inputs from the fixed JSON-lines caller and record.py');
        return;
      }
      bindings.push({ rule, check: check.id });
    } else if (rule.type === 'reply') {
      if (!record) { fail('the kit has no environment/record.py, so no reply is recorded'); return; }
      // A record chosen by what the program was asked has a slot of its own,
      // which holds what that asks too.
      const chosen = !fixed && isRecord(rule.record) && isRecord(rule.record.where);
      const at = replySlot(rule.record);
      if (!at) { fail("reply.record does not select one of the fixed caller inputs"); return; }
      const slot = slots.get(at) ?? {};
      const merged = replyFields(slot, chosen ? { ...rule.record.where, ...rule.where } : rule.where, strict);
      if (merged.problem) fail(merged.problem);
      slots.set(at, slot);
    }
    // no_effect and unchanged ask for nothing to be sent.
  };
  // A check whose part is not written yet waits, apart from the problems.
  const waiting = gating.filter((check) => check.rule === undefined && check.recipe === undefined).map((check) => check.id);
  // A human may judge the meaning of a required write. Keep its structured
  // observation in the positive sample without promoting it to a verdict.
  const protectedWrites = list(checks.journey_case?.external_events).flatMap((event) => protectedRoutes(event.before));
  const requiredObservation = (rule) => isRecord(rule) && (
    (rule.type === 'effect' && protectedWrites.some((op) => op.service === rule.service &&
       op.method === rule.method && (op.path === rule.path || routePattern(rule.path).test(op.path)))) ||
    (['any', 'all'].includes(rule.type) && list(rule.rules).some(requiredObservation)));
  const samples = protectedWrites.length ? list(checks.journey).flatMap((step) => list(step?.manual))
    .filter((line) => requiredObservation(line?.observation))
    .map((line) => ({ id: line.check, rule: line.observation })) : [];
  for (const check of [...gating.filter((entry) => !waiting.includes(entry.id)), ...samples]) {
    satisfy(check.rule, check, (reason, stagedUpdate) => {
      if (stagedUpdate) pendingUpdates.push({ check: check.id, reason, stagedUpdate });
      else unsatisfied.push({ check: check.id, reason });
    }, true);
  }
  // The reply records in order, those chosen by what the program was asked
  // after the numbered ones, the last one also holding what "last" asks.
  const chosen = [...slots.keys()].filter((key) => typeof key === 'string' && key.startsWith('where '));
  const replies = [...Array.from({ length: Math.max(0, ...[...slots.keys()].filter(Number.isInteger)) }, (_, index) => slots.get(index + 1) ?? {}),
    ...chosen.map((key) => slots.get(key))];
  if (slots.has('last') && !replies.length) replies.push({});
  if (slots.has('last')) {
    const problem = replyFields(replies.at(-1), Object.fromEntries(Object.entries(slots.get('last')).filter(([key]) => !['json', 'requests'].includes(key)))).problem;
    if (problem) unsatisfied.push({ check: 'reply', reason: `the last reply: ${problem}` });
    if (slots.get('last').requests) (replies.at(-1).requests ??= []).push(...slots.get('last').requests);
    if (slots.get('last').json) Object.assign(replies.at(-1).json ??= {}, slots.get('last').json);
  }
  if (bindings.length) {
    const issue = bindFixtureKeys(replies, bindings);
    if (issue) unsatisfied.push(issue);
  }
  // Defer ordering until all checks have contributed their requests and
  // "last" has been folded into its actual caller record.
  const groups = [requests, ...replies.map((slot) => slot.requests ??= [])];
  const bind = ({ key, request, matcher }) => {
    const group = key === null ? null : key === 'last' ? groups.at(-1) : slots.get(key).requests;
    // Ordering may only name the target, while an effect on that exact
    // target also checks the payload. Reuse a unique stronger witness.
    // Never add a blank update just to order one that already exists.
    if (group && !group.some((row) => isDeepStrictEqual(row, request))) {
      const sameRoute = group.filter((row) => row.service === request.service && row.method === request.method &&
        row.target === request.target && effects.has(row) &&
        isDeepStrictEqual(effects.get(row).status ?? '2xx', matcher.status ?? '2xx'));
      const includes = (detail, base) => Object.entries(base.where ?? {}).every(([field, value]) =>
        Object.hasOwn(detail.where ?? {}, field) && isDeepStrictEqual(detail.where[field], value));
      const candidates = sameRoute.filter((row) => includes(effects.get(row), matcher));
      if (candidates.length === 1) return { request: candidates[0], group };
      // Conversely a response-only effect can leave the request body to
      // the order. Refine its unique placeholder in this invocation only.
      if (sameRoute.length === 1 && isRecord(request.body)) {
        const [row] = sameRoute;
        const rule = effects.get(row);
        if (row.body === undefined && row.form === undefined && timesOf(rule.count) === 1 &&
            includes(matcher, rule)) {
          group[group.indexOf(row)] = request;
          effects.set(request, { ...rule, where: matcher.where });
        }
      }
    }
    return { request, group };
  };
  shareEffectReceipts(services, groups, effects);
  for (const [a, b] of orders) ensureOrder(bind(a), bind(b), groups);
  // State checks read the result. A staged write to that resource must
  // establish it on its own. Seeding the final value before the first call
  // would hide missing transitions. Dry-run the evidence with no such write.
  const staged = groups.slice(1).flat();
  for (let i = requests.length - 1; i >= 0; i--) {
    const row = requests[i];
    const state = stateWrites.get(row);
    if (state && row.method === 'POST' && isRecord(row.body)) {
      // An existing create with this exact entity key can also witness
      // final state. Supplement only absent fields. Never invent a second
      // creation, overwrite a conflicting value, or collapse distinct keys.
      const key = state.key_field ?? 'id';
      // The target literal may have been declared on a required
      // handoff rather than repeated in a response-only effect. Only
      // that invocation is eligible, and an explicit body wins.
      const required = list(checks.journey_case?.stages).map((s) => s?.handoff).filter((h) =>
        h?.required === true && h.service === row.service && h.method === row.method && h.path === row.target &&
        isDeepStrictEqual(h.where?.['body.' + key], state.key));
      const candidates = staged.filter((r) => r.service === row.service && r.method === row.method &&
        r.target === row.target && !Object.hasOwn(r, 'form') && (r.body === undefined || isRecord(r.body)) &&
        (Object.hasOwn(r.body ?? {}, key) ? isDeepStrictEqual(r.body[key], state.key)
          : required.length === 1 && groups[required[0].record]?.includes(r)));
      if (candidates.length === 1) {
        const [create] = candidates;
        create.body = { ...row.body, ...create.body };
        create.headers['content-type'] ??= 'application/json';
        requests.splice(i, 1);
        continue;
      }
    }
    if (state && ['PATCH', 'PUT'].includes(row.method) &&
        (staged.some((r) => r.url_env === row.url_env && r.method === row.method && r.target === row.target) ||
         requests.some((r) => effects.has(r) && isDeepStrictEqual(r, row)))) requests.splice(i, 1);
  }
  // A scoped receipt (including a captured chain step) can also satisfy a
  // global count. Keep only the outstanding minimum of identical requests.
  const covered = new Map();
  for (let i = requests.length - 1; i >= 0; i--) {
    const row = requests[i];
    if (!effects.has(row)) continue;
    const count = covered.get(row) ?? staged.filter((other) => coversRequest(other, row)).length;
    if (count) { requests.splice(i, 1); covered.set(row, count - 1); }
  }
  const issued = groups.flat();
  const ordered = [...first.filter((request) => !issued.some((other) => coversRequest(other, request))), ...requests];
  for (const event of checks.journey_case?.external_events ?? []) {
    const { when, observe } = event;
    // The first request to a route may concern a different subject. Select
    // the triggering request only after its response is available.
    const triggers = [...ordered, ...replies.flatMap((slot) => slot.requests ?? [])].filter((r) =>
      r.service === when.service && r.method === when.method && r.target.split('?')[0] === when.path);
    const entry = services.get(observe.service);
    if (!triggers.length || !entry) {
      unsatisfied.push({ check: event.check, reason: 'Positive control needs the external trigger request and a configured observation service.' });
      continue;
    }
    const read = sent(entry, { method: observe.method, path: observe.path, query: {}, body: observe.body });
    const match = { body: when.body, response: when.response };
    for (const trigger of new Set(triggers)) {
      (trigger.observe ??= []).push({ id: event.id, match, read, query: observe.query, delay_ms: event.delay_ms ?? 0 });
    }
  }
  const records = replies.map((slot) => ({ ...(slot.requests ? { requests: slot.requests } : {}), stdout: slot.json ? JSON.stringify(slot.json) : String(slot.stdout ?? ''), stderr: String(slot.stderr ?? ''),
    exit_status: Number.isInteger(slot.exit_status) ? slot.exit_status : 0,
    ...(slot.stdin_json ? { stdin: JSON.stringify(slot.stdin_json) } : Object.hasOwn(slot, 'stdin') ? { stdin: String(slot.stdin) } : {}) }));
  // Tried before they are written: a gating check their evidence does not
  // pass is listed with what checks.py found.
  const tried = dryRun({ ...checks, checks: gating.filter((check) => isRecord(check.rule)) }, {
    services: Object.fromEntries([...services].map(([service, entry]) => [service, [entry.standin.config, entry.seed]])),
    requests: ordered, replies: records.map((entry) => ({ argv: ['sh'], cwd: '/', uid: 65534, gid: 65534, signal: null, ...entry })),
  });
  // An unbound parent is harmless only when a scoped effect on this item
  // already exists and checks.py verified the entire check without a
  // synthetic update. Preserve the route diagnostic if verification failed.
  for (const { check, reason, stagedUpdate } of pendingUpdates) {
    const [result, detail] = tried.results?.[check] ?? [];
    const candidate = staged.some((row) => effects.has(row) && stagedUpdate(row));
    if (!candidate || result !== 'pass') {
      unsatisfied.push({ check, reason: candidate && detail ? `${reason}. Staged update: ${detail}` : reason });
    }
  }
  const listed = new Set(unsatisfied.map((entry) => entry.check));
  for (const check of gating.filter((entry) => isRecord(entry.rule) && !listed.has(entry.id))) {
    const [result, text] = tried.results?.[check.id] ?? [];
    if (tried.results && result !== 'pass') unsatisfied.push({ check: check.id, reason: `checks.py judges it ${result ?? 'not at all'} on the generated requests${text ? `: ${text}` : ''}` });
  }
  const written = [];
  const text = fixtureScript(ordered, records);
  if (present !== text) {
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, text);
    chmodSync(script, 0o755);
    written.push(FIXTURE_FILE);
  }
  const entry = { name: FIXTURE, origin: 'author', note: GENERATED, expect: Object.fromEntries(gating.map((check) => [check.id, 'pass'])) };
  if (JSON.stringify(ours) !== JSON.stringify(entry)) {
    const next = { ...checks, fixtures: ours ? fixtures.map((fixture) => (fixture === ours ? entry : fixture)) : [...fixtures, entry] };
    writeFileSync(path.join(directory, 'tests/checks.json'), `${JSON.stringify(next, null, 2)}\n`);
    written.push('tests/checks.json');
  }
  return { file: FIXTURE_FILE, written, skipped: null, unsatisfied, ...(waiting.length ? { waiting } : {}), ...(tried.error ? { unverified: `the requests could not be tried before they were written: ${tried.error}` } : {}) };
}
