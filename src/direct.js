import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { baseLine } from './base.js';
import { digest, localPath, readJSON, uncommittedArtifacts } from './project.js';
import { frozenSpec } from './spec.js';
import { parallelActive, withPathChoice } from './parallel.js';
import { eddDirectory, scenarioDigest } from './eval.js';
import { codeIdentity, codeSnapshot, ignoreRecords } from './run.js';
import { loopPhase, loopStatus } from './loop.js';
import { appendDecision } from './records.js';

// The direct path: the exported Spec, the implementation, the project's own
// tests run by the CLI, a result for every THEN line, and the user's
// acceptance. No eval package, Docker or Harbor takes part.
//
// Records of a change under .genesis/edd/NAME/:
//   direct.json           the current direct loop, committed with the change:
//                         { kind: 'direct', id, export, started_at, start_code,
//                         base, runners, runners_digest, shown, consent,
//                         budget, budget_revisions?, state, ended?, earlier }
//   direct-accepted.json  the user's acceptance of a direct loop, committed
//   direct/               this machine only (its .gitignore holds *):
//                         runs.jsonl, one entry per test run the CLI made
//
// direct.json and runs.jsonl are files anyone on the machine can write. The
// loop's id is the digest of its start record (with the budget it started
// with), runners_digest that of its runners, and each run's id the digest of
// its other fields; a record that does not match is refused or left out, so
// a change made by hand shows instead of counting.
//
// A line is a THEN or AND line of a scenario of the export. Its short id is
// REQ-x:<scenario>:<line>, both counted from 1 in the order of the export;
// its key is the digest of its scenario (the one eval packages are bound
// with) and its place, so a line keeps its key while its scenario reads the
// same. Either one names it in --lines and --judge.

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (value) => (typeof value === 'string' ? value.replace(/^sha256:/, '').slice(0, 12) : null);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export const DIRECT_FILE = 'direct.json';
export const DIRECT_ACCEPTED_FILE = 'direct-accepted.json';
const LOCAL_FOLDER = 'direct';
const RUNS_FILE = 'runs.jsonl';
const DEFAULT_BUDGET = 20;
const DEFAULT_TIMEOUT = 900;
const ENV_KEPT = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'];
const REPORT = '{report}';
export const STATIC_LABEL = 'static analysis, not run';
const CLASSES = ['test_evidence', 'needs_judgment', 'failing', 'not_run'];
const DELEGATED = "agent's choice, authorised by the user";
// What a test seen failing does not show.
const SEEN_FAILING_NOTE = 'A test seen failing failed on other code of this loop or at the base. That code may differ from this one in the test itself as well as in the application, so seen failing shows that the test can fail, not that the change made it pass.';

// A refusal or an open point, in the shape every module gives one.
const gap = (code, owner, message, facts = {}, layer = 'loop') => ({
  code, kind: owner === 'user' ? 'business' : layer === 'machine' ? 'technical' : 'artifact', owner, layer, message, ...facts,
});
function refuse(message, gaps, mustShow = null) {
  return Object.assign(new Error(message), { code: 'DIRECT_LOOP_BLOCKED', gaps, ...(mustShow ? { must_show: mustShow } : {}) });
}
const refuseOne = (entry) => refuse(entry.message, [entry]);

// Where the records are.
const directFile = (repo, name) => path.join(eddDirectory(repo, name), DIRECT_FILE);
const acceptedFile = (repo, name) => path.join(eddDirectory(repo, name), DIRECT_ACCEPTED_FILE);
const localFolder = (repo, name) => path.join(eddDirectory(repo, name), LOCAL_FOLDER);
const runsFile = (repo, name) => path.join(localFolder(repo, name), RUNS_FILE);
const shownPath = (repo, file) => path.relative(repo, file).split(path.sep).join('/');

// The change's direct loop as direct.json keeps it, or null.
export function readDirect(repo, name) {
  let file;
  try { file = directFile(repo, name); } catch { return null; }
  if (!existsSync(file)) return null;
  try {
    const value = readJSON(file);
    return isRecord(value) && value.kind === 'direct' ? value : null;
  } catch { return null; }
}

// Whether the change has a direct loop that is live now.
export const directLive = (repo, name) => readDirect(repo, name)?.state === 'live';

function saveDirect(repo, name, loop) {
  const file = directFile(repo, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(loop, null, 2)}\n`);
}

// The local folder, kept out of Git by its own .gitignore.
function localRecords(repo, name) {
  const folder = localFolder(repo, name);
  mkdirSync(folder, { recursive: true });
  const ignore = path.join(folder, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
  return folder;
}

// Every test run of the given direct loop, oldest first, and the lines of
// runs.jsonl that are not a run as the CLI records one (broken, by line
// number): one that cannot be read, whose id is not the digest of its other
// fields, whose argv is not one of the loop's runners with its test ids, or
// that names neither a report digest nor a missing report. Those count for
// nothing but the budget (spent: every line of this loop). Runs of other
// loops are left out.
function readRunRecords(repo, name, loop) {
  let file;
  try { file = runsFile(repo, name); } catch { return { runs: [], broken: [], spent: 0 }; }
  if (!existsSync(file)) return { runs: [], broken: [], spent: 0 };
  const runs = [];
  const broken = [];
  let spent = 0;
  readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    let entry;
    try { entry = JSON.parse(line); } catch { broken.push(index + 1); return; }
    if (!isRecord(entry) || entry.loop !== loop.id) { if (!isRecord(entry)) broken.push(index + 1); return; }
    spent += 1;
    const { id, ...fields } = entry;
    const runner = loop.runners?.[entry.runner];
    const tests = isRecord(entry.tests) ? Object.keys(entry.tests) : null;
    const argv = Array.isArray(entry.argv) ? entry.argv : null;
    const sameArgv = Array.isArray(runner) && tests && argv && argv.length === runner.length + tests.length
      && runner.every((word, at) => argv[at] === word) && JSON.stringify(argv.slice(runner.length).sort()) === JSON.stringify([...tests].sort());
    const reported = /^sha256:[0-9a-f]{64}$/.test(entry.report_digest ?? '') || (entry.report_digest === null && entry.report_missing === true);
    if (id === digest(JSON.stringify(fields)) && sameArgv && reported && Array.isArray(entry.lines)) runs.push(entry);
    else broken.push(index + 1);
  });
  return { runs, broken, spent };
}

// What does not match in direct.json: its runners against runners_digest,
// its start record against its id, and its budget against the one it
// started with and the user's revisions, each with who and where. [] when
// it all matches.
function recordProblems(loop) {
  const problems = [];
  if (digest(JSON.stringify(loop.runners ?? null)) !== loop.runners_digest) problems.push('its runners are not the ones the loop started with (runners_digest)');
  const revisions = Array.isArray(loop.budget_revisions) ? loop.budget_revisions : [];
  const started = revisions.length ? revisions[0]?.from : loop.budget?.runs;
  const body = { kind: loop.kind, export: loop.export, started_at: loop.started_at, start_code: loop.start_code, base: loop.base, runners: loop.runners,
    runners_digest: loop.runners_digest, shown: loop.shown, consent: loop.consent, budget: { runs: started } };
  if (digest(JSON.stringify(body)) !== loop.id) problems.push('its start record is not the one its id was made of');
  let budget = started;
  for (const revision of revisions) {
    if (!isRecord(revision) || revision.from !== budget || !Number.isInteger(revision.to) || !nonempty(revision.by) || !nonempty(revision.ref)) {
      problems.push('a budget revision does not follow from the one before it or does not name who set it and where');
      break;
    }
    budget = revision.to;
  }
  if (loop.budget?.runs !== budget) problems.push('its budget is not the one it started with or the user last set (loop budget --direct)');
  return problems;
}
// A refusal when direct.json does not match itself.
function assertRecord(loop) {
  const problems = recordProblems(loop);
  if (problems.length) {
    throw refuseOne(gap('direct_record_changed', 'user', `direct.json was changed outside the CLI: ${problems.join('; ')}. Nothing more is recorded for this loop. The user ends it (\`loop end\`, \`loop decline\`) and starts a new one with \`loop start --direct\` and their consent.`, { problems }));
  }
}

// Whether the change's eval loop is live: from loop status, or, when that
// cannot be read, from loop.json alone (live while it records no end).
export function evalLoopLive(repo, name) {
  try {
    const status = loopStatus(repo, name);
    if (!status?.loop) return false;
    return ['live', 'closing'].includes(loopPhase(status));
  } catch (error) {
    if (Array.isArray(error?.gaps) && error.gaps.length && error.gaps.every((entry) => entry?.code === 'loop_missing')) return false;
  }
  try {
    const loop = readJSON(path.join(eddDirectory(repo, name), 'loop.json'));
    return isRecord(loop) && !loop.closed && !loop.abandoned;
  } catch { return false; }
}

// Whether a loop command goes to the direct loop rather than the eval loop:
// --direct says so; otherwise the change's latest loop decides, the direct
// one when it is live, or when it started after the eval loop (or, without
// loop.json, after the eval acceptance accepted.json records) or there is no
// eval loop.
export function routesToDirect(repo, name, explicit = false) {
  if (explicit) return true;
  const loop = readDirect(repo, name);
  if (!loop) return false;
  if (loop.state === 'live') return true;
  let evalLoop = null;
  try { evalLoop = readJSON(path.join(eddDirectory(repo, name), 'loop.json')); } catch { /* none */ }
  if (isRecord(evalLoop) && nonempty(evalLoop.started_at)) return Date.parse(loop.started_at) > Date.parse(evalLoop.started_at);
  // loop.json stays on the machine where the eval loop ran; the committed
  // eval acceptance says when it was accepted.
  let accepted = null;
  try { accepted = readJSON(path.join(eddDirectory(repo, name), 'accepted.json')); } catch { /* none */ }
  if (isRecord(accepted?.accepted) && nonempty(accepted.accepted.at)) return Date.parse(loop.started_at) > Date.parse(accepted.accepted.at);
  return true;
}

// The lines of a handoff: every THEN and AND line of every scenario.
export function linesOf(handoff) {
  const lines = [];
  for (const requirement of Array.isArray(handoff?.requirements) ? handoff.requirements : []) {
    (Array.isArray(requirement.scenarios) ? requirement.scenarios : []).forEach((scenario, s) => {
      const scenarioKey = scenarioDigest(requirement, scenario);
      (Array.isArray(scenario.then) ? scenario.then : []).forEach((text, t) => {
        lines.push({ line: `${requirement.id}:${s + 1}:${t + 1}`, key: `${scenarioKey}#${t + 1}`, requirement: requirement.id, requirement_name: requirement.name,
          scenario: scenario.name, then: text, ...(requirement.confirmation?.delegated === true ? { delegated: true } : {}) });
      });
    });
  }
  return lines;
}

// The requirements an export left out, as the direct loop lists them: in
// the change, not in the Spec, unchecked.
const outsideOf = (handoff) => (Array.isArray(handoff?.excluded) ? handoff.excluded : [])
  .map((entry) => ({ requirement: entry.requirement, name: entry.name ?? null, reason: entry.reason ?? null }));

// What static analysis of the change says, named only: the impact entries of
// the export and the Map copy, under a fixed label. Nothing of it ran.
function staticOf(repo, name, handoff) {
  const entries = Array.isArray(handoff?.impact?.entries) ? handoff.impact.entries : [];
  let map = null;
  try { map = existsSync(localPath(repo, `openspec/changes/${name}/business-map.json`)) ? `openspec/changes/${name}/business-map.json` : null; } catch { /* none */ }
  if (!entries.length && !map) return null;
  return { label: STATIC_LABEL, ...(entries.length ? { impact: `openspec/changes/${name}/impact.md`, entries: entries.length,
    may_affect: entries.filter((entry) => entry.effect === 'may_affect').length } : {}), ...(map ? { map } : {}) };
}

// Line ids given on the command line, resolved against the lines: { found, unknown }.
function resolveLines(lines, given) {
  const ids = (Array.isArray(given) ? given : [given]).flatMap((entry) => String(entry ?? '').split(',')).map((entry) => entry.trim()).filter(Boolean);
  const found = [];
  const unknown = [];
  for (const id of ids) {
    const line = lines.find((entry) => entry.line === id || entry.key === id);
    if (!line) unknown.push(id);
    else if (!found.includes(line)) found.push(line);
  }
  return { found, unknown, given: ids };
}

// The handoff a direct loop runs on, read by its digest.
function handoffOf(repo, name, id) {
  const frozen = frozenSpec(repo, name);
  if (frozen.handoff?.id === id) return frozen.handoff.handoff;
  try {
    const stored = readJSON(localPath(repo, `openspec/changes/${name}/handoffs/${String(id).replace(/^sha256:/, '')}.json`));
    const { id: own, ...payload } = stored;
    return own === id && digest(JSON.stringify(payload)) === id ? stored : null;
  } catch { return null; }
}

const codeNow = (repo) => {
  const snapshot = codeSnapshot(repo).snapshot;
  return { snapshot, digest: codeIdentity(snapshot, repo) };
};

// A runner as --runner gives it: NAME=JSON array of strings, holding {report}
// exactly once. No shell runs it.
function parseRunner(text) {
  const at = String(text ?? '').indexOf('=');
  const label = at > 0 ? text.slice(0, at).trim() : '';
  if (!/^[A-Za-z0-9_.-]+$/.test(label)) return { error: `--runner ${text}: write NAME=["program", "arg", "${REPORT}"], with a name of letters, digits, '.', '_' or '-'.` };
  let argv;
  try { argv = JSON.parse(text.slice(at + 1)); } catch { return { error: `--runner ${label}: the command is not a JSON array of strings.` }; }
  if (!Array.isArray(argv) || !argv.length || argv.some((entry) => typeof entry !== 'string' || !entry.length)) {
    return { error: `--runner ${label}: the command is a non-empty JSON array of non-empty strings, the program first; no shell runs it.` };
  }
  const count = argv.reduce((total, entry) => total + entry.split(REPORT).length - 1, 0);
  if (count !== 1) return { error: `--runner ${label}: the command holds ${REPORT} ${count} times; it holds it once, where the runner writes its JUnit XML report.` };
  return { name: label, argv };
}

// The JUnit XML of a report: every testcase with its classname, name, file
// (its own, else its testsuite's) and outcome: failed (a failure or error
// element), skipped, or passed. CDATA, comments and processing instructions
// are dropped first, so text in them is never read as an element.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const unescapeXml = (text) => text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => (entity[0] === '#'
  ? String.fromCodePoint(entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10)) : ENTITIES[entity]));
function attributesOf(text) {
  const values = {};
  for (const [, key, , double, single] of text.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) values[key] = unescapeXml(double ?? single);
  return values;
}
export function parseJUnit(xml) {
  const text = String(xml).replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  const cases = [];
  const suites = [];
  let current = null;
  let suitesSeen = false;
  for (const [, closing, tag, attributes, selfClosing] of text.matchAll(/<(\/?)(testsuites|testsuite|testcase|failure|error|skipped)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    if (tag === 'testsuites') { suitesSeen = true; continue; }
    if (tag === 'testsuite') {
      suitesSeen = true;
      if (closing) suites.pop();
      else if (!selfClosing) suites.push(attributesOf(attributes));
      continue;
    }
    if (tag === 'testcase') {
      if (closing) { current = null; continue; }
      const values = attributesOf(attributes);
      const entry = { classname: values.classname ?? '', name: values.name ?? '', file: values.file ?? suites.at(-1)?.file ?? '', outcome: 'passed' };
      cases.push(entry);
      current = selfClosing ? null : entry;
      continue;
    }
    if (!current || closing) continue;
    if (tag === 'skipped') { if (current.outcome === 'passed') current.outcome = 'skipped'; } else current.outcome = 'failed';
  }
  return { readable: suitesSeen || cases.length > 0, cases };
}

// The result of a test id in a report. The id matches a testcase exactly as
// CLASSNAME::NAME, CLASSNAME.NAME or FILE::NAME; failing that, a pytest id
// (path/to/test_file.py::Class::test) matches the testcase whose
// CLASSNAME.NAME is the same path in dots, without .py; failing that, NAME
// alone. Several testcases that match: failed when one failed, passed when
// one passed, else not_run. No match, or only skipped ones: not_run.
function pytestDotted(id) {
  const [file, ...rest] = id.split('::');
  return [file.replace(/\.py$/, '').split('/').filter(Boolean).join('.'), ...rest].join('.');
}
// failed, passed, skipped, or unmatched when no testcase matched.
function testOutcome(cases, id) {
  const exact = (entry) => [entry.classname && `${entry.classname}::${entry.name}`, entry.classname && `${entry.classname}.${entry.name}`, entry.file && `${entry.file}::${entry.name}`]
    .filter(Boolean);
  let found = cases.filter((entry) => exact(entry).includes(id));
  if (!found.length && id.includes('::')) {
    const dotted = pytestDotted(id);
    found = cases.filter((entry) => entry.classname && `${entry.classname}.${entry.name}` === dotted);
  }
  if (!found.length) found = cases.filter((entry) => entry.name === id);
  if (!found.length) return 'unmatched';
  if (found.some((entry) => entry.outcome === 'failed')) return 'failed';
  if (found.some((entry) => entry.outcome === 'passed')) return 'passed';
  return 'skipped';
}
export function testResult(cases, id) {
  const outcome = testOutcome(cases, id);
  return outcome === 'failed' || outcome === 'passed' ? outcome : 'not_run';
}

// What every line stands at on the code as it is now (current), from the
// runs of the loop, oldest first. A test is bound to the lines a run named
// with it (a run with bindings names each test's own lines; an older run
// without them binds every test it ran to every line it named), unless no testcase of any readable report ever matched it (a
// mistyped id): such a test is listed as unmatched and binds nothing. On the
// current code a test failed when any run failed it (a later pass does not
// take that back), passed when every run that included it passed it, else
// not_run. A test was seen failing when a run at the base failed it, or a
// run on other code of this loop failed it before a run on the current code
// included it. Runs whose code changed while they ran count for nothing but
// the budget.
function lineStates(lines, runs, current) {
  const usable = runs.filter((run) => !run.discarded);
  const head = usable.filter((run) => !run.base_commit && run.code_digest === current);
  const neverMatched = (id) => {
    const including = usable.filter((run) => Object.hasOwn(run.tests, id));
    return including.length > 0 && including.every((run) => !run.report_missing && Array.isArray(run.unmatched) && run.unmatched.includes(id));
  };
  return lines.map((line) => {
    const named = [...new Set(usable.flatMap((run) => testsForLine(run, line.key)))].sort();
    const unmatched = named.filter(neverMatched);
    const bound = named.filter((id) => !unmatched.includes(id));
    const tests = bound.map((id) => {
      const now = head.filter((run) => Object.hasOwn(run.tests, id)).map((run) => run.tests[id]);
      const result = now.includes('failed') ? 'failed' : now.length && now.every((value) => value === 'passed') ? 'passed' : 'not_run';
      const lastNow = usable.findLastIndex((run) => head.includes(run) && Object.hasOwn(run.tests, id));
      const seen = usable.some((run, at) => run.tests[id] === 'failed' && (run.base_commit || (run.code_digest !== current && (lastNow < 0 || at < lastNow))));
      return { id, result, seen_failing: seen, runs_now: now.length };
    });
    const result = !tests.length ? 'unbound' : tests.some((entry) => entry.result === 'failed') ? 'failed'
      : tests.every((entry) => entry.result === 'passed') ? 'passed' : 'not_run';
    const classification = result === 'failed' ? 'failing' : result === 'not_run' ? 'not_run'
      : result === 'passed' && tests.every((entry) => entry.seen_failing) ? 'test_evidence' : 'needs_judgment';
    return { line: line.line, key: line.key, requirement: line.requirement, scenario: line.scenario, then: line.then, ...(line.delegated ? { delegated: true, shown_as: DELEGATED } : {}),
      result, classification, tests, ...(unmatched.length ? { unmatched } : {}) };
  });
}

// The tests a run binds to a line (by key): with bindings, the tests whose
// own lines include it; without, every test of a run that named the line.
function testsForLine(run, key) {
  if (isRecord(run.bindings)) return Object.entries(run.bindings).filter(([, keys]) => Array.isArray(keys) && keys.includes(key)).map(([id]) => id);
  return Array.isArray(run.lines) && run.lines.includes(key) ? Object.keys(run.tests) : [];
}

// Bindings given on the command line as LINE[,LINE]=TEST, resolved against
// the lines: { bindings: Map(test -> lines), unknown, invalid }.
function resolveBindings(lines, given) {
  const bindings = new Map();
  const unknown = [];
  const invalid = [];
  for (const text of (Array.isArray(given) ? given : given ? [given] : []).map((entry) => String(entry))) {
    const at = text.indexOf('=');
    const test = at < 0 ? '' : text.slice(at + 1).trim();
    const chosen = at < 0 ? { found: [], unknown: [], given: [] } : resolveLines(lines, text.slice(0, at));
    if (at < 0 || !test || !chosen.given.length) { invalid.push(text); continue; }
    unknown.push(...chosen.unknown);
    const bound = bindings.get(test) ?? [];
    for (const line of chosen.found) if (!bound.includes(line)) bound.push(line);
    bindings.set(test, bound);
  }
  return { bindings, unknown, invalid };
}

// Why a line stands where it does, in one sentence.
function whyOf(entry) {
  if (entry.classification === 'failing') return `A test bound to it failed on this code: ${entry.tests.filter((test) => test.result === 'failed').map((test) => test.id).join(', ')}.`;
  if (entry.classification === 'not_run') return `A test bound to it has no result on this code: ${entry.tests.filter((test) => test.result === 'not_run').map((test) => test.id).join(', ')}.`;
  if (entry.result === 'unbound') {
    return entry.unmatched?.length ? `No test is bound to it: ${entry.unmatched.join(', ')} matched no testcase of any report, so the user judges it.` : 'No test is bound to it: the user judges it.';
  }
  if (entry.classification === 'needs_judgment') return `Its tests pass, and ${entry.tests.filter((test) => !test.seen_failing).map((test) => test.id).join(', ')} never failed in a run of this loop before they passed on this code, so the pass may say nothing of the change: the user judges it.`;
  return 'Its tests pass on this code, and each failed before that, on other code of this loop or at the base.';
}

// The view the user accepts on: the lines with what holds each, what the
// change leaves outside the Spec, and the code. Its digest is the `shown`
// an acceptance records.
function acceptanceView(loop, states, outside, current, runs = []) {
  const taken = keptAtBase(runs);
  return { export: loop.export?.id ?? null, code_digest: current,
    lines: states.map((entry) => ({ line: entry.line, then: entry.then, classification: entry.classification, tests: entry.tests.map((test) => test.id),
      ...(entry.delegated ? { shown_as: DELEGATED } : {}) })), outside_spec: outside, ...(taken.length ? { taken_at_base: taken } : {}) };
}

// What runs at the base took from the project beyond their test files: the
// --keep paths, and the runner program when the checkout lacked it.
function keptAtBase(runs) {
  const usable = runs.filter((run) => run.base_commit && !run.discarded);
  return [...new Set(usable.flatMap((run) => (run.from_project ?? []).filter((entry) => entry.from === 'keep').map((entry) => entry.path))
    .concat(usable.some((run) => run.program_from_project) ? ['the runner program'] : []))];
}

// The sentence that says what an acceptance rests on. Never more.
function strengthOf(states, judged) {
  const tested = states.filter((entry) => entry.classification === 'test_evidence' && !judged.has(entry.line)).length;
  const byUser = states.filter((entry) => judged.has(entry.line));
  const against = byUser.filter((entry) => ['failing', 'not_run'].includes(entry.classification)).length;
  return `No eval run. Evidence: the project's own tests, run by the CLI on this machine without isolation, for ${plural(tested, 'line')}, each with tests that failed before they passed; ${plural(byUser.length, 'line')} judged by the user${against ? `, ${against} of them against a failing or missing test result` : ''}.`;
}

// The state of a direct loop now: the export it runs on, its lines, its
// runs and its acceptance. Throws when it cannot be read.
function stateOf(repo, name, loop) {
  const handoff = handoffOf(repo, name, loop.export?.id);
  if (!handoff) throw refuseOne(gap('export_unreadable', 'agent', `The export ${short(loop.export?.id)} this direct loop runs on cannot be read from its handoff.`, {}, 'spec'));
  const lines = linesOf(handoff);
  const { runs, broken, spent } = readRunRecords(repo, name, loop);
  const code = codeNow(repo);
  const states = lineStates(lines, runs, code.digest);
  const outside = outsideOf(handoff);
  let accepted = null;
  try {
    const record = existsSync(acceptedFile(repo, name)) ? readJSON(acceptedFile(repo, name)) : null;
    if (isRecord(record) && record.loop === loop.id) accepted = record;
  } catch { /* none */ }
  return { handoff, lines, runs, broken, spent, problems: recordProblems(loop), code, states, outside, accepted, static: staticOf(repo, name, handoff) };
}

// spent: the number of runs.jsonl lines of the loop, broken ones included.
const budgetFacts = (loop, spent) => ({ runs: loop.budget?.runs ?? DEFAULT_BUDGET, used: spent, left: Math.max(0, (loop.budget?.runs ?? DEFAULT_BUDGET) - spent) });

// A run's bindings with short line ids: { test: [REQ-x:1:1, ...] }.
function boundIds(run) {
  const byKey = new Map((run.lines ?? []).map((key, at) => [key, run.line_ids?.[at] ?? key]));
  return Object.fromEntries(Object.entries(run.bindings).map(([id, keys]) => [id, (keys ?? []).map((key) => byKey.get(key) ?? key)]));
}

// A short summary of a run, as results list it.
const runSummary = (run) => ({ id: run.id, at: run.at, runner: run.runner, ...(run.base_commit ? { base_commit: run.base_commit } : { code_digest: run.code_digest }),
  ...(Array.isArray(run.from_project) ? { from_project: run.from_project.map((entry) => entry.path ?? entry), ...(run.program_from_project ? { program_from_project: true } : {}) } : {}),
  exit_code: run.exit_code, tests: run.tests, lines: run.line_ids ?? [], ...(isRecord(run.bindings) ? { bound: boundIds(run) } : {}), ...(run.discarded ? { discarded: run.discarded } : {}), ...(run.report_missing ? { report_missing: true } : {}),
  ...(run.timed_out ? { timed_out: true } : {}) });

// loop start --direct: the user's consent to a direct loop on the current
// export, with the runners that run the project's tests and a budget of
// runs. options: { by, ref, runners: ['NAME=[...]'], budgetRuns }.
export function startDirect(repo, name, options = {}) {
  const gaps = [];
  if (!nonempty(options.by) || !nonempty(options.ref)) {
    gaps.push(gap('loop_consent_missing', 'user', 'A direct loop starts on the user\'s consent: --by names who agreed and --ref where they said so. Ask the user, showing the export, the runners and the budget.'));
  }
  const runners = {};
  for (const text of Array.isArray(options.runners) ? options.runners : []) {
    const parsed = parseRunner(text);
    if (parsed.error) gaps.push(gap('runner_invalid', 'agent', parsed.error));
    else if (Object.hasOwn(runners, parsed.name)) gaps.push(gap('runner_invalid', 'agent', `--runner ${parsed.name} is given twice.`));
    else runners[parsed.name] = parsed.argv;
  }
  if (!Object.keys(runners).length && !gaps.some((entry) => entry.code === 'runner_invalid')) {
    gaps.push(gap('runner_missing', 'agent', `A direct loop needs at least one --runner NAME='["program", "arg", "${REPORT}"]': the command that runs the project's tests and writes a JUnit XML report to ${REPORT}.`));
  }
  let budget = DEFAULT_BUDGET;
  if (options.budgetRuns !== undefined) {
    budget = Number(options.budgetRuns);
    if (!Number.isInteger(budget) || budget < 1) gaps.push(gap('budget_invalid', 'agent', '--budget-runs is a whole number of test runs, at least 1.'));
  }
  const code = codeNow(repo);
  if (code.snapshot.changed_files === null || !code.digest) {
    gaps.push(gap('git_missing', 'user', 'Direct needs a readable Git work tree to pin the tested code. For a fresh folder, offer local git init with the test plan and wait for permission. No initial commit is needed. Preserve existing repositories and staged files.', {}, 'machine'));
  }
  const frozen = frozenSpec(repo, name);
  if (!frozen.handoff) {
    gaps.push(...(frozen.gaps.length ? frozen.gaps : [gap('handoff_missing', 'agent', 'The change has no current export.', {}, 'spec')])
      .map(({ route, resume, ...rest }) => rest));
  }
  if (frozen.handoff && parallelActive(repo, name, frozen.handoff.id)) {
    gaps.push(gap('parallel_path_active', 'agent', 'The parallel eval path already owns this Spec. Continue with parallel status.'));
  }
  if (evalLoopLive(repo, name)) {
    gaps.push(gap('eval_loop_live', 'user', 'An eval loop of this change is live. A direct loop starts once the user ends or declines it (`loop end`, `loop decline`).'));
  }
  const previous = readDirect(repo, name);
  if (previous?.state === 'live') {
    gaps.push(gap('direct_loop_live', 'user', `The direct loop started at ${previous.started_at} is live. End or decline it first (\`loop end\`, \`loop decline\`).`));
  }
  if (gaps.length) throw refuse(`The direct loop cannot start: ${gaps.map((entry) => entry.message).join(' ')}`, gaps);

  const handoff = frozen.handoff.handoff;
  const lines = linesOf(handoff);
  let adoption = null;
  try { adoption = readJSON(path.join(repo, 'openspec/changes', name, 'genesis.json')).adoption ?? null; } catch { /* none */ }
  adoption = isRecord(adoption) ? adoption : isRecord(handoff.context?.adoption) ? handoff.context.adoption : null;
  const outside = outsideOf(handoff);
  const delegated = lines.filter((line) => line.delegated).length;
  const view = { export: frozen.handoff.id, lines: lines.length, requirements: handoff.requirements.length, runners, budget: { runs: budget },
    base: baseLine(adoption), outside_spec: outside.length, ...(delegated ? { delegated_lines: delegated } : {}) };
  const shown = digest(JSON.stringify(view));
  const startedAt = new Date().toISOString();
  const earlier = previous ? [...(Array.isArray(previous.earlier) ? previous.earlier : []), Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'earlier'))] : [];
  const body = {
    kind: 'direct', export: { id: frozen.handoff.id, file: shownPath(repo, frozen.handoff.file) }, started_at: startedAt,
    start_code: { digest: code.digest, commit: code.snapshot.commit ?? null, uncommitted_files: code.snapshot.changed_files ?? [] },
    base: adoption ? { base_commit: adoption.base_commit ?? null, base_by: adoption.base_by ?? null } : null,
    runners, runners_digest: digest(JSON.stringify(runners)), shown, consent: { by: options.by.trim(), ref: options.ref.trim() }, budget: { runs: budget },
  };
  const loop = { ...body, id: digest(JSON.stringify(body)), state: 'live', earlier };
  if (handoff.context.project_mode === 'new') {
    withPathChoice(repo, name, () => {
      if (parallelActive(repo, name, frozen.handoff.id)) throw refuse('The parallel eval path already owns this Spec.',
        [gap('parallel_path_active', 'agent', 'Continue the selected eval path with parallel status.')]);
      if (readDirect(repo, name)?.state === 'live') throw refuse('Another direct loop already started.',
        [gap('direct_loop_live', 'user', 'Continue the active direct loop.')]);
      saveDirect(repo, name, loop);
    });
  } else {
    saveDirect(repo, name, loop);
  }
  localRecords(repo, name);
  ignoreRecords(repo);
  appendDecision(eddDirectory(repo, name), { type: 'direct_start', loop: loop.id, export: loop.export.id, by: loop.consent.by, ref: loop.consent.ref, shown, budget: loop.budget, runners: Object.keys(runners) });
  return {
    file: shownPath(repo, directFile(repo, name)), direct_loop: { id: loop.id, state: loop.state, started_at: startedAt, export: loop.export.id, consent: loop.consent },
    lines: lines.map((line) => ({ line: line.line, requirement: line.requirement, scenario: line.scenario, then: line.then, key: line.key, ...(line.delegated ? { shown_as: DELEGATED } : {}) })),
    must_show: { start: [view], ...(view.base ? { base: view.base } : {}), ...(outside.length ? { outside_spec: outside } : {}) }, shown,
    ...(previous ? { replaced: { id: previous.id ?? null, state: previous.state ?? null } } : {}),
    warnings: [], suggestion: null,
  };
}

// The live direct loop, or a refusal.
function liveLoop(repo, name, what) {
  const loop = readDirect(repo, name);
  if (!loop) throw refuseOne(gap('loop_missing', 'agent', `${what}: this change has no direct loop (direct.json).`));
  if (loop.state !== 'live') {
    throw refuseOne(gap(loop.state === 'accepted' ? 'already_accepted' : 'loop_not_running', 'user', `${what}: the direct loop started at ${loop.started_at} is ${loop.state}${loop.ended?.reason ? ` (${loop.ended.reason})` : ''}. A new one starts with \`loop start --direct\` and the user's consent.`));
  }
  return loop;
}

// The environment a runner gets: PATH, HOME, LANG, LC_ALL and TMPDIR, and
// the names the user allowed.
function runnerEnvironment(allowed) {
  const names = [...ENV_KEPT, ...allowed];
  return Object.fromEntries(names.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
}

// A checkout of a commit outside the project, removed by the returned
// function.
function checkoutOf(repo, commit) {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-base-'));
  const folder = path.join(parent, 'tree');
  const added = spawnSync('git', ['-C', repo, 'worktree', 'add', '--detach', '--quiet', folder, commit], { encoding: 'utf8', timeout: 120_000 });
  const remove = () => {
    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', folder], { encoding: 'utf8', timeout: 60_000 });
    rmSync(parent, { recursive: true, force: true });
    spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8', timeout: 60_000 });
  };
  if (added.status !== 0) {
    remove();
    throw refuseOne(gap('base_checkout_failed', 'agent', `The base commit ${commit.slice(0, 7)} could not be checked out outside the project: ${added.stderr.trim()}`, {}, 'machine'));
  }
  return { folder, remove };
}

// The project files a run at the base takes from the project as it is now,
// so the tests written for the change run against the base's application
// code: the file of every test id that names one (the part before the first
// ::, when it is a file of the project) and every path given with keep
// (a file or a folder, for test helpers such as conftest.py). A path is
// relative to the project, normalised with / and taken only when it stays
// inside the project once symbolic links are followed; no segment may be
// empty, . or .., or .git in any case, and a folder may hold no symbolic
// link that is absolute or leaves the project.
// { paths: [{ path, from: 'test'|'keep' }], missing, invalid }.
function overlayPaths(repo, tests, keep) {
  const root = realpathSync(repo);
  const within = (full) => full === root || full.startsWith(`${root}${path.sep}`);
  const normal = (text) => {
    const slashed = String(text).trim().split('\\').join('/').replace(/\/+$/, '');
    if (!slashed || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
    const parts = slashed.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return null;
    return parts.join('/');
  };
  const linksStay = (full) => {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(full);
      if (path.isAbsolute(target)) return false;
      try { return within(realpathSync(full)); } catch { return false; }
    }
    if (!stat.isDirectory()) return true;
    return readdirSync(full).every((child) => child.toLowerCase() !== '.git' && linksStay(path.join(full, child)));
  };
  // { full } of a path inside the project, { missing: true }, or null (invalid).
  const resolve = (relative) => {
    if (!relative) return null;
    const full = path.join(root, relative);
    if (!existsSync(full)) {
      let parent = path.dirname(full);
      while (!existsSync(parent)) parent = path.dirname(parent);
      return within(realpathSync(parent)) ? { missing: true } : null;
    }
    return within(realpathSync(full)) && linksStay(full) ? { full } : null;
  };
  const paths = [];
  const missing = [];
  const invalid = [];
  const add = (relative, from) => { if (!paths.some((entry) => entry.path === relative)) paths.push({ path: relative, from }); };
  for (const id of tests) {
    const relative = id.includes('::') ? normal(id.slice(0, id.indexOf('::'))) : null;
    const found = relative ? resolve(relative) : null;
    if (found?.full && lstatSync(found.full).isFile()) add(relative, 'test');
  }
  for (const entry of keep) {
    const relative = normal(entry);
    const found = resolve(relative);
    if (!found) invalid.push(entry);
    else if (found.missing) missing.push(entry);
    else add(relative, 'keep');
  }
  return { paths: paths.sort((a, b) => a.path.localeCompare(b.path)), missing, invalid };
}

// What a base run took from the project: each path with the digest of what
// it held (a file's content; a folder's files, by path and content).
function overlayDigests(repo, paths) {
  const contentOf = (full, relative) => {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) return [`${relative} -> ${readlinkSync(full)}`];
    if (stat.isDirectory()) return readdirSync(full).sort().flatMap((child) => contentOf(path.join(full, child), `${relative}/${child}`));
    return [`${relative} ${digest(readFileSync(full))}`];
  };
  return paths.map((entry) => ({ path: entry.path, from: entry.from, digest: digest(contentOf(path.join(repo, entry.path), entry.path).join('\n')) }));
}

// Copies the overlay paths from the project into the base checkout, symbolic
// links as they are written (relative links then point into the checkout).
function overlay(repo, folder, paths) {
  for (const { path: relative } of paths) {
    const target = path.join(folder, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(path.join(repo, relative), target, { recursive: true, force: true, verbatimSymlinks: true });
  }
}

// The runner's program, as spawned: a relative path with a folder in it
// (.venv/bin/python) that the folder the run happens in lacks is the
// project's, so a run in the base checkout, which lacks ignored folders such
// as .venv, still finds it; one the checkout has (a tracked script) is the
// base's. The recorded argv keeps it as written. { program, fromProject }.
function programOf(repo, program, cwd) {
  if (path.isAbsolute(program) || !/[\\/]/.test(program)) return { program, fromProject: false };
  if (cwd !== repo && existsSync(path.join(cwd, program))) return { program: path.join(cwd, program), fromProject: false };
  return { program: path.join(repo, program), fromProject: cwd !== repo };
}

const tail = (text) => (typeof text === 'string' && text.length > 2000 ? `…${text.slice(-2000)}` : text ?? '');

// The runner runs in a process group of its own, under a small Node process
// that stays in the CLI's group: on a timeout, an interrupt (Ctrl-C) or the
// runner's end it stops the whole group, so no process the runner started
// (workers of pytest-xdist, vitest or npm) keeps running and writing to the
// project. It writes what came of the runner to the status file.
const RUNNER_WRAPPER = `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const [statusFile, ms, command, ...args] = process.argv.slice(1);
let child = null;
let timedOut = false;
const done = (fields) => { try { writeFileSync(statusFile, JSON.stringify(fields)); } catch {} };
const stopGroup = () => { if (child && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } };
try { child = spawn(command, args, { stdio: 'inherit', detached: true }); } catch (error) { done({ start_error: error.message }); process.exit(127); }
const timer = setTimeout(() => { timedOut = true; stopGroup(); }, Number(ms));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { stopGroup(); done({ status: null, signal, interrupted: true }); process.exit(130); });
child.on('error', (error) => { clearTimeout(timer); stopGroup(); done({ start_error: error.message }); process.exit(127); });
child.on('exit', (status, signal) => { clearTimeout(timer); stopGroup(); done({ status, signal, timed_out: timedOut }); process.exit(timedOut ? 124 : status ?? 1); });
`;

// Runs argv in cwd with env for at most seconds: { status, signal,
// timed_out, start_error, stdout, stderr }.
function runRunner(argv, { cwd, env, seconds }) {
  const options = { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' };
  if (process.platform === 'win32') {
    const spawned = spawnSync(argv[0], argv.slice(1), { ...options, timeout: seconds * 1000 });
    const timedOut = spawned.error?.code === 'ETIMEDOUT';
    return { status: spawned.status ?? null, signal: spawned.signal ?? null, timed_out: timedOut, start_error: spawned.error && !timedOut ? spawned.error.message : null,
      stdout: spawned.stdout, stderr: spawned.stderr };
  }
  const folder = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-runner-'));
  const statusFile = path.join(folder, 'status.json');
  try {
    const spawned = spawnSync(process.execPath, ['-e', RUNNER_WRAPPER, '--', statusFile, String(seconds * 1000), ...argv], { ...options, timeout: seconds * 1000 + 30_000 });
    let status = null;
    try { status = JSON.parse(readFileSync(statusFile, 'utf8')); } catch { /* the wrapper did not finish */ }
    if (!status) {
      const timedOut = spawned.error?.code === 'ETIMEDOUT';
      return { status: null, signal: spawned.signal ?? null, timed_out: timedOut, start_error: timedOut ? null : spawned.error?.message ?? 'The runner ended without a status.',
        stdout: spawned.stdout, stderr: spawned.stderr };
    }
    return { status: status.status ?? null, signal: status.signal ?? null, timed_out: status.timed_out === true, start_error: status.start_error ?? null,
      ...(status.interrupted ? { interrupted: true } : {}), stdout: spawned.stdout, stderr: spawned.stderr };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// loop tests (direct): runs the project's tests with a runner of the loop,
// on the code now or, with atBase, on a checkout of the base, and records
// what each test id came to. options: { run, bind, lines, tests, atBase,
// keep, allowEnv, timeout (seconds) }. At the base the run takes the test
// files (and keep's paths) from the project as it is now, so the change's
// tests run against the base's application code. bind (LINE[,LINE]=TEST, repeatable) binds
// each test to its own lines; lines binds the tests given after -- to every
// line it names. One run can do both.
export function runDirectTests(repo, name, options = {}) {
  const loop = liveLoop(repo, name, 'No test run is recorded');
  assertRecord(loop);
  const gaps = [];
  const frozen = frozenSpec(repo, name);
  if (frozen.handoff?.id !== loop.export?.id) {
    gaps.push(gap('export_changed', 'user', `The current export is not ${short(loop.export?.id)}, the one this direct loop runs on. End the loop and start a new one on the current export.`, {}, 'spec'));
  }
  const runner = nonempty(options.run) ? loop.runners?.[options.run.trim()] : null;
  if (!runner) gaps.push(gap('runner_unknown', 'agent', `--run names a runner of this loop: ${Object.keys(loop.runners ?? {}).join(', ') || 'none'}.`));
  const listed = (Array.isArray(options.tests) ? options.tests : []).map((entry) => String(entry));
  if (new Set(listed).size !== listed.length) gaps.push(gap('test_id_invalid', 'agent', 'A test id is given twice.'));
  const handoff = handoffOf(repo, name, loop.export?.id);
  const lines = handoff ? linesOf(handoff) : [];
  const chosen = resolveLines(lines, options.lines);
  const bound = resolveBindings(lines, options.bind);
  if (bound.invalid.length) gaps.push(gap('bind_invalid', 'agent', `--bind takes LINE[,LINE]=TEST: ${bound.invalid.join(', ')}.`));
  if (listed.length && !chosen.given.length) gaps.push(gap('lines_missing', 'agent', '--lines names the lines the tests after -- are for, by id (REQ-x:1:1) or key, separated by commas. To bind each test to its own lines, use --bind LINE[,LINE]=TEST instead.'));
  if (chosen.given.length && !listed.length) gaps.push(gap('tests_missing', 'agent', '--lines binds the tests given after --, and none are given.'));
  const unknownLines = [...new Set([...chosen.unknown, ...bound.unknown])];
  if (unknownLines.length) gaps.push(gap('line_unknown', 'agent', `No line of the export is named ${unknownLines.join(', ')}. loop status --full lists them.`, { lines: unknownLines }));
  // test -> its lines: the bound ones, plus every --lines line for a test after --.
  const binding = new Map([...bound.bindings].map(([id, found]) => [id, [...found]]));
  for (const id of listed) {
    const own = binding.get(id) ?? [];
    for (const line of chosen.found) if (!own.includes(line)) own.push(line);
    binding.set(id, own);
  }
  const tests = [...binding.keys()];
  if (!tests.length && !bound.invalid.length) gaps.push(gap('tests_missing', 'agent', 'Give the tests to run: `loop tests NAME --run RUNNER --bind LINE[,LINE]=TEST ...`, or `--lines LINE[,LINE] -- TEST [TEST ...]`.'));
  const dashed = tests.filter((entry) => !entry.length || entry.startsWith('-'));
  if (dashed.length) gaps.push(gap('test_id_invalid', 'agent', `Test ids are appended to the runner's command and must not be empty or start with -: ${dashed.join(', ')}.`));
  const runLines = [...new Set([...binding.values()].flat())].sort((a, b) => lines.indexOf(a) - lines.indexOf(b));
  const allowed = (Array.isArray(options.allowEnv) ? options.allowEnv : options.allowEnv ? [options.allowEnv] : []).flatMap((entry) => String(entry).split(',')).map((entry) => entry.trim()).filter(Boolean);
  const badNames = allowed.filter((entry) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry));
  if (badNames.length) gaps.push(gap('env_invalid', 'agent', `--allow-env takes variable names: ${badNames.join(', ')}.`));
  const timeout = options.timeout === undefined ? DEFAULT_TIMEOUT : Number(options.timeout);
  if (!(timeout > 0)) gaps.push(gap('timeout_invalid', 'agent', '--timeout is a number of seconds.'));
  const base = loop.base?.base_commit ?? null;
  if (options.atBase && !base) gaps.push(gap('base_missing', 'agent', 'This change records no base (genesis.json adoption), so there is no base to run the tests at.', {}, 'code'));
  const keep = (Array.isArray(options.keep) ? options.keep : options.keep ? [options.keep] : []).map((entry) => String(entry)).filter((entry) => entry.trim());
  if (keep.length && !options.atBase) gaps.push(gap('keep_without_base', 'agent', '--keep names project files a run at the base takes from the project as it is now; it goes with --at-base.'));
  const overlaid = options.atBase ? overlayPaths(repo, tests, keep) : { paths: [], missing: [], invalid: [] };
  if (overlaid.invalid.length) gaps.push(gap('keep_invalid', 'agent', `--keep takes paths inside the project, relative to it, outside .git: ${overlaid.invalid.join(', ')}.`));
  if (overlaid.missing.length) gaps.push(gap('keep_missing', 'agent', `--keep names paths the project does not have: ${overlaid.missing.join(', ')}.`));
  const { spent } = readRunRecords(repo, name, loop);
  const budget = budgetFacts(loop, spent);
  if (budget.used >= budget.runs) {
    gaps.push(gap('budget_spent', 'user', `The direct loop has used its ${plural(budget.runs, 'test run')}. Only the user raises the budget: \`loop budget --direct --runs N --by --ref\`.`, { budget }));
  }
  if (gaps.length) throw refuse(`The tests are not run: ${gaps.map((entry) => entry.message).join(' ')}`, gaps);

  localRecords(repo, name);
  const reportFolder = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-report-'));
  const report = path.join(reportFolder, 'report.xml');
  const filled = [...runner.map((entry) => entry.split(REPORT).join(report)), ...tests];
  let checkout = null;
  const before = options.atBase ? null : codeNow(repo);
  const taken = options.atBase ? overlayDigests(repo, overlaid.paths) : [];
  const started = Date.now();
  let spawned;
  let program = { program: filled[0], fromProject: false };
  let xml = null;
  try {
    if (options.atBase) {
      checkout = checkoutOf(repo, base);
      try {
        overlay(repo, checkout.folder, overlaid.paths);
      } catch (error) {
        throw refuseOne(gap('base_overlay_failed', 'agent', `The base checkout could not take ${overlaid.paths.map((entry) => entry.path).join(', ')} from the project: ${error.message}. Nothing ran and no run is counted.`, {}, 'machine'));
      }
    }
    const cwd = checkout ? checkout.folder : repo;
    program = programOf(repo, filled[0], cwd);
    spawned = runRunner([program.program, ...filled.slice(1)], { cwd, env: runnerEnvironment(allowed), seconds: timeout });
    try { xml = readFileSync(report, 'utf8'); } catch { /* no report */ }
  } finally {
    checkout?.remove();
    rmSync(reportFolder, { recursive: true, force: true });
  }
  const duration = Math.round((Date.now() - started) / 100) / 10;
  const after = options.atBase ? null : codeNow(repo);
  const parsed = xml === null ? null : parseJUnit(xml);
  const reportMissing = xml === null || !parsed.readable;
  const outcomes = Object.fromEntries(tests.map((id) => [id, reportMissing ? 'not_run' : testOutcome(parsed.cases, id)]));
  const results = Object.fromEntries(Object.entries(outcomes).map(([id, outcome]) => [id, outcome === 'failed' || outcome === 'passed' ? outcome : 'not_run']));
  const unmatchedIds = Object.entries(outcomes).filter(([, outcome]) => outcome === 'unmatched').map(([id]) => id);
  const changed = !options.atBase && (before.digest !== after.digest);
  const timedOut = spawned.timed_out;
  const fields = {
    loop: loop.id, at: new Date(started).toISOString(),
    ...(options.atBase ? { base_commit: base } : { code_digest: before.digest, commit: before.snapshot.commit ?? null }),
    runner: options.run.trim(), argv: [...runner, ...tests], cwd: options.atBase ? 'base checkout' : 'project',
    ...(options.atBase ? { from_project: taken, ...(program.fromProject ? { program_from_project: true } : {}) } : {}), exit_code: spawned.status ?? null,
    ...(spawned.signal ? { signal: spawned.signal } : {}), ...(timedOut ? { timed_out: true } : {}), ...(spawned.interrupted ? { interrupted: true } : {}),
    ...(spawned.start_error ? { start_error: spawned.start_error } : {}),
    duration_s: duration, report_digest: xml === null ? null : digest(xml), tests: results, ...(unmatchedIds.length ? { unmatched: unmatchedIds } : {}),
    lines: runLines.map((line) => line.key), line_ids: runLines.map((line) => line.line),
    bindings: Object.fromEntries([...binding].map(([id, found]) => [id, found.map((line) => line.key)])),
    ...(reportMissing ? { report_missing: true } : {}), ...(changed ? { discarded: 'code_changed_during_run', code_after: after.digest } : {}),
    ...(allowed.length ? { allowed_env: allowed } : {}),
  };
  const entry = { id: digest(JSON.stringify(fields)), ...fields };
  appendFileSync(runsFile(repo, name), `${JSON.stringify(entry)}\n`);
  appendDecision(eddDirectory(repo, name), { type: 'direct_tests', loop: loop.id, run: entry.id, runner: entry.runner, tests: results, lines: entry.line_ids,
    ...(changed ? { discarded: entry.discarded } : {}), ...(options.atBase ? { at_base: base } : {}) });
  const warnings = [];
  if (changed) warnings.push('The code changed while the tests ran, so this run counts for nothing but the budget (code_changed_during_run). Run the tests again without changing the code.');
  if (reportMissing) warnings.push(`The runner left no readable JUnit XML report at ${REPORT}, so every test of this run is not_run.`);
  if (timedOut) warnings.push(`The runner did not finish in ${timeout} seconds and was stopped, with every process it started.`);
  if (spawned.interrupted) warnings.push('The run was interrupted and stopped, with every process the runner started.');
  if (spawned.start_error) warnings.push(`The runner could not be started: ${spawned.start_error}`);
  const unmatched = Object.entries(results).filter(([, value]) => value === 'not_run').map(([id]) => id);
  if (!reportMissing && unmatched.length) warnings.push(`No testcase of the report matched, or only skipped ones did: ${unmatched.join(', ')}. They are not_run.`);
  return { run: runSummary(entry), budget: budgetFacts(loop, spent + 1), output: { stdout: tail(spawned.stdout), stderr: tail(spawned.stderr) }, warnings, suggestion: null };
}

// loop status (direct): every line on the code as it is now. By default the
// counts and the lines that are not test_evidence; full lists every line.
export function directStatus(repo, name, { full = false } = {}) {
  const loop = readDirect(repo, name);
  if (!loop) throw refuseOne(gap('loop_missing', 'agent', 'This change has no direct loop (direct.json).'));
  const state = stateOf(repo, name, loop);
  const counts = Object.fromEntries(CLASSES.map((key) => [key, state.states.filter((entry) => entry.classification === key).length]));
  const exceptions = state.states.filter((entry) => entry.classification !== 'test_evidence').map((entry) => ({ ...entry, why: whyOf(entry) }));
  const view = acceptanceView(loop, state.states, state.outside, state.code.digest, state.runs);
  const outdated = state.accepted ? state.accepted.code_digest !== state.code.digest : false;
  const frozen = frozenSpec(repo, name);
  const warnings = [];
  if (frozen.handoff?.id !== loop.export?.id) warnings.push(`The current export is not ${short(loop.export?.id)}, the one this direct loop runs on.`);
  const discarded = state.runs.filter((run) => run.discarded).length;
  if (discarded) warnings.push(`${plural(discarded, 'run')} of this loop counted for nothing: the code changed while they ran.`);
  const taken = keptAtBase(state.runs);
  if (taken.length) warnings.push(`Runs at the base took more than their test files from the project as it is now: ${taken.join(', ')}. A failure there counts as seen failing; if one of these is application code, that failure says little.`);
  if (state.broken.length) warnings.push(`direct/${RUNS_FILE} has lines that are not runs as the CLI records them (${state.broken.join(', ')}): they count for nothing.`);
  if (state.problems.length) warnings.push(`direct.json was changed outside the CLI: ${state.problems.join('; ')}. No more runs or an acceptance are recorded for this loop (direct_record_changed); the user ends it and starts a new one.`);
  const judgment = state.states.filter((entry) => entry.classification === 'needs_judgment');
  return {
    kind: 'direct', direct_loop: { id: loop.id, state: loop.state, started_at: loop.started_at, export: loop.export?.id ?? null, consent: loop.consent ?? null,
      ...(loop.ended ? { ended: loop.ended } : {}), base: loop.base ?? null },
    code: { digest: state.code.digest, commit: state.code.snapshot.commit ?? null, uncommitted: state.code.snapshot.changed_files?.length ?? null },
    counts, lines_total: state.states.length,
    ...(full ? { lines: state.states.map((entry) => ({ ...entry, why: whyOf(entry) })) } : { exceptions }),
    runs: { ...budgetFacts(loop, state.spent), discarded, ...(state.broken.length ? { broken: state.broken } : {}), ...(full ? { list: state.runs.map(runSummary) } : {}) },
    ...(state.problems.length ? { record_changed: state.problems } : {}),
    outside_spec: { label: 'in the change but not in the spec, unchecked', requirements: state.outside },
    ...(state.static ? { static_analysis: state.static } : {}),
    acceptance: state.accepted ? { by: state.accepted.by, ref: state.accepted.ref, at: state.accepted.at, code_digest: state.accepted.code_digest, outdated } : null,
    ...(outdated ? { accepted_outdated: true } : {}),
    must_show: { ...(judgment.length ? { lines_to_judge: judgment.map((entry) => ({ line: entry.line, then: entry.then, tests: entry.tests.map((test) => test.id), why: whyOf(entry),
      ...(entry.delegated ? { shown_as: DELEGATED } : {}) })) } : {}),
      ...(state.outside.length ? { outside_spec: state.outside } : {}),
      ...(outdated ? { accepted_outdated: [{ accepted_code: state.accepted.code_digest, code_now: state.code.digest }] } : {}) },
    shown: digest(JSON.stringify(view)), warnings, suggestion: null,
  };
}

// The --judge values: LINE=pass|fail.
function judgmentsOf(lines, given) {
  const judged = new Map();
  const gaps = [];
  for (const text of Array.isArray(given) ? given : given ? [given] : []) {
    const at = String(text).lastIndexOf('=');
    const id = at > 0 ? text.slice(0, at).trim() : '';
    const verdict = at > 0 ? text.slice(at + 1).trim() : '';
    const line = lines.find((entry) => entry.line === id || entry.key === id);
    if (!['pass', 'fail'].includes(verdict) || !id) gaps.push(gap('judge_invalid', 'agent', `--judge ${text}: write LINE=pass or LINE=fail.`));
    else if (!line) gaps.push(gap('line_unknown', 'agent', `--judge ${text}: no line of the export is named ${id}.`, { lines: [id] }));
    else judged.set(line.line, verdict);
  }
  return { judged, gaps };
}

// loop accept (direct): the user's acceptance of the code as it is now.
// Every line holds by test evidence or by the user's pass judgment.
// options: { by, ref, judge: ['LINE=pass|fail'] }.
export function acceptDirect(repo, name, options = {}) {
  if (!nonempty(options.by) || !nonempty(options.ref)) throw new Error('--by and --ref name who accepted and where they said so. Acceptance is the user\'s decision.');
  const loop = liveLoop(repo, name, 'The acceptance cannot be recorded');
  assertRecord(loop);
  const state = stateOf(repo, name, loop);
  const { judged, gaps } = judgmentsOf(state.lines, options.judge);
  if (!state.code.digest) gaps.push(gap('git_missing', 'user', 'The code has no content digest here, so an acceptance cannot name it.', {}, 'machine'));
  const frozen = frozenSpec(repo, name);
  if (frozen.handoff?.id !== loop.export?.id) gaps.push(gap('export_changed', 'user', `The current export is not ${short(loop.export?.id)}, the one this direct loop runs on.`, {}, 'spec'));
  for (const entry of state.states) {
    const verdict = judged.get(entry.line);
    if (verdict === 'fail') gaps.push(gap('line_judged_failing', 'user', `The user judged ${entry.line} as failing: ${entry.then}`, { line: entry.line }));
    else if (verdict === 'pass') continue;
    else if (entry.classification === 'failing' || entry.classification === 'not_run') gaps.push(gap(entry.classification === 'failing' ? 'line_failing' : 'line_not_run', 'agent', `${entry.line}: ${whyOf(entry)}`, { line: entry.line }));
    else if (entry.classification === 'needs_judgment') gaps.push(gap('line_unjudged', 'user', `${entry.line} needs the user's judgment (--judge ${entry.line}=pass|fail): ${whyOf(entry)}`, { line: entry.line }));
  }
  if (gaps.length) {
    throw refuse(`The acceptance cannot be recorded: ${gaps.map((entry) => entry.message).join(' ')}`, gaps, {
      lines: state.states.filter((entry) => entry.classification !== 'test_evidence' || judged.has(entry.line))
        .map((entry) => ({ line: entry.line, then: entry.then, classification: entry.classification, ...(judged.has(entry.line) ? { judged: judged.get(entry.line) } : {}), why: whyOf(entry),
          ...(entry.delegated ? { shown_as: DELEGATED } : {}) })),
      ...(state.outside.length ? { outside_spec: state.outside } : {}),
    });
  }
  const current = state.code.digest;
  const usable = state.runs.filter((run) => !run.discarded);
  const evidenceTests = new Set(state.states.filter((entry) => entry.classification === 'test_evidence').flatMap((entry) => entry.tests.map((test) => test.id)));
  const usedRuns = usable.filter((run) => Object.keys(run.tests).some((id) => evidenceTests.has(id)
    && ((!run.base_commit && run.code_digest === current) || run.tests[id] === 'failed')));
  const view = acceptanceView(loop, state.states, state.outside, current, state.runs);
  let earlier = [];
  try {
    const previous = existsSync(acceptedFile(repo, name)) ? readJSON(acceptedFile(repo, name)) : null;
    if (isRecord(previous)) earlier = [...(Array.isArray(previous.earlier) ? previous.earlier : []), Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'earlier'))];
  } catch { /* an unreadable record is replaced */ }
  const at = new Date().toISOString();
  const body = {
    kind: 'direct', loop: loop.id, export: loop.export?.id ?? null, code_digest: current, commit: state.code.snapshot.commit ?? null,
    uncommitted_files: state.code.snapshot.changed_files ?? [],
    lines: state.states.map((entry) => ({ line: entry.line, key: entry.key, text: entry.then, evidence: entry.classification === 'test_evidence' && judged.get(entry.line) !== 'pass' ? 'test' : 'judged',
      classification: entry.classification, tests: entry.tests.map((test) => test.id), seen_failing: entry.tests.filter((test) => test.seen_failing).map((test) => test.id),
      ...(judged.has(entry.line) ? { judged: judged.get(entry.line) } : {}),
      ...(judged.has(entry.line) && ['failing', 'not_run'].includes(entry.classification) ? { overrode: entry.classification } : {}),
      ...(entry.delegated ? { shown_as: DELEGATED } : {}) })),
    runs: usedRuns.map((run) => ({ id: run.id, runner: run.runner, argv: run.argv, report_digest: run.report_digest, tests: run.tests,
      ...(run.base_commit ? { base_commit: run.base_commit, from_project: run.from_project ?? [], ...(run.program_from_project ? { program_from_project: true } : {}) } : { code_digest: run.code_digest }) })),
    outside_spec: state.outside, shown: digest(JSON.stringify(view)), by: options.by.trim(), ref: options.ref.trim(), at,
    strength: { sentence: strengthOf(state.states, new Set([...judged].filter(([, verdict]) => verdict === 'pass').map(([line]) => line))), note: SEEN_FAILING_NOTE },
  };
  const record = { id: digest(JSON.stringify(body)), ...body, earlier };
  writeFileSync(acceptedFile(repo, name), `${JSON.stringify(record, null, 2)}\n`);
  saveDirect(repo, name, { ...loop, state: 'accepted', ended: { reason: 'accepted', at, by: record.by, ref: record.ref } });
  appendDecision(eddDirectory(repo, name), { type: 'direct_accept', loop: loop.id, accepted: record.id, by: record.by, ref: record.ref, code_digest: current,
    judged: Object.fromEntries(judged) });
  const code = [...(state.code.snapshot.changed_files ?? [])].sort();
  const records = (uncommittedArtifacts(repo, name) ?? []).filter((file) => !code.includes(file));
  const uncommitted = [...new Set([...code, ...records])].sort();
  const committed = !code.length && !uncommitted.length && Boolean(state.code.snapshot.commit);
  const judgedLines = record.lines.filter((entry) => entry.judged);
  return {
    file: shownPath(repo, acceptedFile(repo, name)),
    accepted: options.full ? record : { id: record.id, export: record.export, code_digest: record.code_digest, commit: record.commit,
      lines: { test: record.lines.filter((entry) => entry.evidence === 'test').length, judged: judgedLines.length }, runs: record.runs.length, by: record.by, ref: record.ref, at },
    ...(uncommitted.length ? { uncommitted, uncommitted_code: code, uncommitted_records: records } : {}), committed,
    needs_user: [committed ? { decision: 'merge or pull request', why: `The accepted change is committed in ${String(state.code.snapshot.commit).slice(0, 7)}; the user decides whether to merge it or open a pull request.` }
      : { decision: 'commit, merge or pull request', why: 'The user decides whether and how the accepted change goes into Git.' }],
    must_show: { strength: [{ sentence: record.strength.sentence, note: record.strength.note }],
      ...(judgedLines.length ? { judged: judgedLines.map((entry) => ({ line: entry.line, text: entry.text, judged: entry.judged, classification: entry.classification,
        ...(entry.overrode ? { overrode: entry.overrode } : {}), ...(entry.shown_as ? { shown_as: entry.shown_as } : {}) })) } : {}),
      ...(record.lines.some((entry) => entry.shown_as && !entry.judged) ? { delegated: record.lines.filter((entry) => entry.shown_as && !entry.judged).map((entry) => ({ line: entry.line, text: entry.text, shown_as: entry.shown_as })) } : {}),
      ...(state.outside.length ? { outside_spec: state.outside } : {}) },
    warnings: [], suggestion: null,
  };
}

// Ends the live direct loop. kind: loop_end (the agent's or, with by and
// ref, the user's call), loop_decline (the user's), export_changed or
// change_abandon. Returns what ended, or null when no direct loop was live.
export function endDirect(repo, name, { kind = 'loop_end', reason = null, by = null, ref = null } = {}) {
  const loop = readDirect(repo, name);
  if (!loop || loop.state !== 'live') return null;
  const at = new Date().toISOString();
  const state = kind === 'loop_decline' ? 'declined' : kind === 'change_abandon' ? 'abandoned' : 'ended';
  const ended = { reason: kind, at, ...(nonempty(reason) ? { text: reason.trim() } : {}), ...(nonempty(by) ? { by: by.trim(), ref: ref?.trim() ?? null } : {}),
    ended_by: nonempty(by) ? 'user' : kind === 'loop_end' ? 'agent' : 'cli' };
  saveDirect(repo, name, { ...loop, state, ended_reason: kind, ended });
  appendDecision(eddDirectory(repo, name), { type: kind === 'loop_decline' ? 'direct_decline' : 'direct_end', loop: loop.id, ...ended });
  return { id: loop.id, started_at: loop.started_at, export: loop.export?.id ?? null, state, ...ended };
}

// loop end (direct).
export function endDirectLoop(repo, name, options = {}) {
  const by = nonempty(options.by) ? options.by : null;
  const ref = nonempty(options.ref) ? options.ref : null;
  if ((by === null) !== (ref === null)) throw new Error('--by and --ref go together: who ended the loop, and where they said so.');
  liveLoop(repo, name, 'The direct loop cannot be ended');
  const ended = endDirect(repo, name, { kind: 'loop_end', reason: options.reason, by, ref });
  return { loop_ended: ended, warnings: [], suggestion: null };
}

// loop decline (direct): the user's refusal; it ends the loop.
export function declineDirect(repo, name, options = {}) {
  if (!nonempty(options.by) || !nonempty(options.ref)) throw new Error('--by and --ref name who declined and where they said so. Declining is the user\'s decision.');
  liveLoop(repo, name, 'The decline cannot be recorded');
  const ended = endDirect(repo, name, { kind: 'loop_decline', reason: options.reason, by: options.by, ref: options.ref });
  return { declined: { by: ended.by, ref: ended.ref, at: ended.at, reason: ended.text ?? null }, loop_ended: ended, warnings: [], suggestion: null };
}

// loop budget --direct --runs N: the user's new budget of test runs.
export function budgetDirect(repo, name, options = {}) {
  if (!nonempty(options.by) || !nonempty(options.ref)) throw new Error('--by and --ref name who set the budget and where they said so. The budget is the user\'s decision.');
  const runsWanted = Number(options.runs);
  if (!Number.isInteger(runsWanted) || runsWanted < 1) throw new Error('--runs is the whole number of test runs the direct loop may make, at least 1.');
  const loop = liveLoop(repo, name, 'The budget cannot be revised');
  assertRecord(loop);
  const { spent } = readRunRecords(repo, name, loop);
  const revision = { from: loop.budget?.runs ?? DEFAULT_BUDGET, to: runsWanted, by: options.by.trim(), ref: options.ref.trim(), at: new Date().toISOString() };
  saveDirect(repo, name, { ...loop, budget: { runs: runsWanted }, budget_revisions: [...(Array.isArray(loop.budget_revisions) ? loop.budget_revisions : []), revision] });
  appendDecision(eddDirectory(repo, name), { type: 'direct_budget', loop: loop.id, ...revision });
  const warnings = runsWanted <= spent ? [`The loop has used ${plural(spent, 'test run')}, so a budget of ${runsWanted} allows no more.`] : [];
  return { budget: budgetFacts({ ...loop, budget: { runs: runsWanted } }, spent), revision, warnings, suggestion: null };
}

// What workflow status says of the direct loop: the facts of direct.json,
// the runs and, while it can be read, the count of each class of line.
export function directFacts(repo, name, currentExport) {
  const loop = readDirect(repo, name);
  if (!loop) return null;
  let counts = null;
  let accepted = null;
  let spent = readRunRecords(repo, name, loop).spent;
  try {
    const state = stateOf(repo, name, loop);
    counts = Object.fromEntries(CLASSES.map((key) => [key, state.states.filter((entry) => entry.classification === key).length]));
    spent = state.spent;
    if (state.accepted) accepted = { by: state.accepted.by, ref: state.accepted.ref, at: state.accepted.at, outdated: state.accepted.code_digest !== state.code.digest };
  } catch { /* counts stay null */ }
  return { id: loop.id, state: loop.state, started_at: loop.started_at, export: loop.export?.id ?? null, of_current_export: Boolean(currentExport) && loop.export?.id === currentExport,
    consent: loop.consent ?? null, base: loop.base ?? null, runners: Object.keys(loop.runners ?? {}), budget: budgetFacts(loop, spent), counts, acceptance: accepted,
    ...(loop.ended ? { ended: loop.ended } : {}), ...(recordProblems(loop).length ? { record_changed: recordProblems(loop) } : {}) };
}
