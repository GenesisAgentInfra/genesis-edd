import { checkScenarioInputs, packageViews, scenarioViews } from './scenario-set.js';
import { acrossAttempts, requiredRules } from './stability.js';
import { sealedCompose } from './compose.js';
export { sealedCompose } from './compose.js';
import { eventProblem as scheduledEventProblem } from './standin.js';
import { mockCatalog } from './mock-catalog.js';
import { eventProblem, eventSeed } from './external-events.js';
import { inputBindingPlan } from './input-bindings.js';
import { localCatalog } from './catalog.js';
import { accessProblem, adapterEvents, catalogBrief, checkStages, cloudCatalog, designStages, instructionSlotGaps, liveBrowserNeeds, liveBrowserSource, screenCompatible, screenOrigin, screenServices } from './capabilities.js';
import { hostedCompatibility, unusedHostedCollection } from './instabox.js';
import { cloudProof, inspectCloudResult, validateCloudReceipt } from './hosted-job.js';
import { bindingProblem } from './bindings.js';
import { lookupProblem } from './lookups.js';
import { standinServer } from './standin.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAlias, isMap, isPair, isScalar, parse, parseDocument, visit } from './dependencies.js';
import { ROOT, changeDirectory, digest, genesisRuleGap, ignoredArtifacts, isLeftover, listFiles, localPath, readJSON, writeJSON } from './project.js';
import { readRunIndex } from './records.js';
import { bindRuntime, changeRuntime, checkKitRuntime, requiresPreparation, runtimeGaps } from './prepare.js';
import { runtimeProblem } from './runtime-harness.js';
import { changeEnvironment } from './change-environment.js';
import { verificationStatus } from './runtime-receipt.js';
import { frozenSpec, specHandoff, validateSpec } from './spec.js';
// eval sync writes the positive fixture plan.js generates from the rules.
import * as planner from './plan.js';

import { shellTemplate } from './eval-shell.js';

const HELPER = shellTemplate(path.join(ROOT, 'skills/write-eval/assets/genesis.sh'));
export const TEMPLATE_MARK = 'GENESIS_EDD_TEMPLATE';
const TRACE_HELPER = 'tests/trace.py';
const TRACE_CONFIG = 'tests/trace-input.json';
const TRACE_ENTRY = '#!/bin/sh\nexec python3 -I "$(dirname "$0")/trace.py"\n';
const traceHelper = () => readFileSync(path.join(ROOT, 'skills/write-eval/assets/trace.py'), 'utf8');
// The shipped check library, which a package of checks.json 1.2 holds beside
// the helper and which judges its checks' rules.
const CHECKS_HELPER = 'tests/checks.py';
function checksHelper(directory) {
  const source = (file) => readFileSync(path.join(ROOT, 'skills/write-eval/assets', file), 'utf8');
  const base = source('checks.py');
  let stages;
  try { stages = readJSON(path.join(directory, 'tests/checks.json')).journey_case?.stages; } catch { return base; }
  if (!Array.isArray(stages) || !stages.some((stage) => stage?.event)) return base;
  // Use only bundled, unsigned protocol code, never a project's adapter.
  const marker = '# BEGIN interaction observer';
  const unsigned = source('slack_events.py').split('\ndef block_actions(');
  const observer = source('interactions.py').replace(/^from slack_events import .+$/m, '');
  if (!base.includes(marker) || unsigned.length !== 2) throw new Error('Missing interaction library marker.');
  const lib = [unsigned[0], observer, 'return observe'].join('\n').replace(/^(.+)$/gm, '    $1');
  return base.replace(/# BEGIN interaction observer[\s\S]+?# END interaction observer/,
    () => 'def _interaction_library():\n' + lib + '\nobserve_interactions = _interaction_library()');
}
// The shipped stand-in server, which the kit holds once it has stand-in
// configs, one per service, under standins/.
const STANDIN_SERVER = 'environment/standin.py';
const STANDIN_SHOWN = `.genesis/edd/harness/${STANDIN_SERVER}`;
const MODES = ['live', 'frozen', 'simulated'];
const RESULTS = ['pass', 'fail', 'unknown'];
// checks.json 1.1 binds each check to the THEN or AND line it verifies; 1.0
// is still read, under its own rules. 1.2 adds rules, which the shipped check
// library judges, and the journey package, one for the user's whole goal.
const VERSIONS = ['1.0', '1.1', '1.2'];
// The versions whose checks bind THEN lines.
const LINE_VERSIONS = ['1.1', '1.2'];
// The folder of the journey package, and why a scenario may be out of its
// scope: a branch (a failure, an alternative path, error handling) is not
// walked by the happy path.
const JOURNEY = 'journey';
const OUT_OF_SCOPE_REASONS = ['branch'];
// Where the Spec observes a THEN or AND line (its EVIDENCE marker): a
// service, reply (only the program's answer) or human (only a person can
// judge it). A human line is the user's, never a check.
const EVIDENCE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// A field of the program's JSON reply an EVIDENCE reply names: a dotted path,
// digits for list positions.
const REPLY_FIELD = /^[^\s.]+(?:\.[^\s.]+)*$/;
const HUMAN = 'human';
const HUMAN_REASON = 'only a person can judge this (Spec EVIDENCE human)';
// Who wrote a fixture: the package's author, a reviewer who wrote it from the
// scenario without reading the verifier, or the author doing that review alone.
const ORIGINS = ['author', 'review', 'self-review'];
// The origins of a counterexample: a fixture the author wrote does not count.
const REVIEWERS = ['review', 'self-review'];
// The kinds of check checks.json 1.1 knows. A verifier check reads what the
// evaluated program left. A code test runs a command frozen in the package
// against the application code in the container, through the shipped helper.
// A judge runs a judging program frozen in the package or the kit for a line
// the user judges; it is diagnostic unless the user makes that line gating.
const CODE_TEST = 'code_test';
const JUDGE = 'judge';
const KINDS = ['verifier', CODE_TEST, JUDGE];
// The kinds of fixture: a script that stands in for the evaluated agent, or a
// patch to the application code that a code test must fail on.
const FIXTURE_KINDS = ['script', 'code_patch'];
// How many lines a then_group may name: a few lines that can only fail
// together. More than that is more than one outcome.
const GROUP_LIMIT = 4;
// How long a code test or a judge may run when its check gives no
// timeout_sec, in seconds. The shipped helper uses the same default.
const PROGRAM_SECONDS = 300;
// A package's own harness.json, which may name the adapter it runs with.
const PACKAGE_HARNESS = 'harness.json';
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFile = (file) => { try { return statSync(file).isFile(); } catch { return false; } };
const isDirectory = (file) => { try { return statSync(file).isDirectory(); } catch { return false; } };
const relativeOf = (directory, file) => path.relative(directory, file).split(path.sep).join('/');
// The short form of a digest, for a message.
const short = (sha) => String(sha ?? '').replace(/^sha256:/, '').slice(0, 12);

// A gap: what is wrong, the layer it is in (spec, package, kit, confirmation,
// baseline, loop, ledger, machine or code), whose decision it is, and where.
const gapOf = (code, layer, owner, kind, message, facts = {}) => ({ code, kind, owner, layer, message, ...facts });
// A gap another module reported, as this one passes it on: in its layer,
// without fields that named a skill or a command to go back to.
const passedOn = (gap, layer = 'spec') => {
  const { route, resume, ...rest } = record(gap) ? gap : {};
  return { layer, ...rest };
};

// The form of a THEN or AND line that checks bind: every run of whitespace,
// full-width spaces and line breaks included, is one space, and the ends are
// trimmed. Otherwise the text must match character for character.
export const thenKey = (text) => text.replace(/\s+/g, ' ').trim();

// Existing review files identify a line by package and text. Only a text
// shared by distinct scenarios in one package needs the two extra fields.
export const reviewLineKey = (row) => JSON.stringify([row.package ?? row.case, thenKey(String(row.then)), row.requirement, row.scenario]);
export function scopeReviewLines(lines) {
  const owners = new Map();
  const keys = lines.map((row) => {
    const key = reviewLineKey({ package: row.package ?? row.case, then: row.then });
    const owner = reviewLineKey(row);
    if (!owners.has(key)) owners.set(key, owner);
    else if (owners.get(key) !== owner) owners.set(key, null);
    return key;
  });
  return lines.map(({ requirement, scenario }, i) => owners.get(keys[i]) === null ? { requirement, scenario } : {});
}

// The packages that still use checks.json 1.0, from validateEval: ids in order.
export const legacyPackages = (evals) => (evals?.cases ?? []).filter((item) => item.schema_version === '1.0').map((item) => item.id);

// The THEN lines the user judges at acceptance, from validateEval.
export const manualLines = (evals) => (evals?.then_lines ?? []).filter((row) => row.status === 'manual');

// Whether a package, as eval validate lists it, is bound to a Spec draft
// rather than to an export: it can be validated and proved, and nothing
// confirms, baselines or runs it until `eval rebind` binds it to an export.
export const draftBound = (summary) => summary?.draft_bound === true;

// Eval packages and run records live beside the Map output, one folder per change.
export function eddDirectory(repo, name) {
  changeDirectory(repo, name);
  return localPath(repo, `.genesis/edd/${name}`);
}

// The project kit: what every package of this project shares. The adapter, shared
// environment files and shared verifier code live here once; a package keeps only
// what is particular to its scenario.
export const kitDirectory = (repo) => localPath(repo, '.genesis/edd/harness');

// Finder and Explorer metadata, swap files and backups never take part in a run.
const ownFiles = (directory) => listFiles(directory).filter((file) => !isLeftover(file));
// Files that take part in a run. Notes, Python caches and leftovers do not.
const executed = (directory, notes) => ownFiles(directory).filter((file) =>
  !file.split(path.sep).includes('__pycache__') && path.relative(directory, file) !== notes);
const lines = (directory, files, prefix = '') => files
  .map((file) => `${prefix}${path.relative(directory, file).split(path.sep).join('/')}\n${digest(readFileSync(file))}`);
const filled = (file) => existsSync(file) && !readFileSync(file, 'utf8').includes(TEMPLATE_MARK) && nonempty(readFileSync(file, 'utf8'));

// A JSON value written with the keys of every object in order, so the same
// content always gives the same text.
const canonical = (value) => JSON.stringify(value, (key, item) => (record(item) ? Object.fromEntries(Object.keys(item).sort().map((entry) => [entry, item[entry]])) : item));

// checks.json as a run reads it: its content without fixtures, which only
// `eval check` runs, or null when it is no JSON object.
function runForm(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!record(parsed)) return null;
  const { fixtures, ...rest } = parsed;
  return canonical(rest);
}

// checks.json as a proof and a reviewer read it: its content without the Spec
// export it is bound to (spec_ref) and the record of its earlier bindings
// (rebound), and, with fixtures false, without its fixtures too. A package
// re-bound to a new export whose scenario says the same keeps what its
// fixtures and its probe proved and what a reviewer read. null when it is no
// JSON object.
function boundFree(text, { fixtures = true } = {}) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!record(parsed)) return null;
  const { spec_ref: ref, rebound, fixtures: list, ...rest } = parsed;
  return canonical(fixtures ? { ...rest, fixtures: list } : rest);
}

// The files of a package by their digests, each line its path, a newline and
// its digest. With fixtures false, tests/fixtures/ is left out. form says how
// checks.json is read: 'run' (runForm) or 'proof' (boundFree), which also
// leaves out the package's own harness.json, as no fixture or probe runs the
// adapter it names.
function packageLines(directory, { fixtures, form }) {
  const folder = `tests${path.sep}fixtures${path.sep}`;
  return executed(directory, 'Task.md').filter((file) => fixtures || !path.relative(directory, file).startsWith(folder)).flatMap((file) => {
    const relative = relativeOf(directory, file);
    if (form === 'proof' && relative === PACKAGE_HARNESS) return [];
    const content = readFileSync(file);
    const shaped = relative !== 'tests/checks.json' ? null
      : form === 'run' ? runForm(content.toString('utf8')) : boundFree(content.toString('utf8'), { fixtures });
    return [`${relative}\n${digest(shaped ?? content)}`];
  });
}

// The files of a package a run executes, each by its digest: every file the
// task digest covers but tests/fixtures/, and checks.json without its
// fixtures. A fixture only stands in for the evaluated agent in `eval check`;
// a real run never executes one.
const runLines = (directory) => packageLines(directory, { fixtures: false, form: 'run' });

// Whether two records hold the same package. Each side is { task, run }, its
// task digest and its run digest, either null when it has none. Two records
// that both have a run digest compare it, so a fixture added or changed keeps
// the package; otherwise their task digests, which cover every file, decide.
export function samePackage(a, b) {
  if (a?.run && b?.run) return a.run === b.run;
  return Boolean(a?.task) && a.task === b?.task;
}

// The digests one package has in a record that keeps them by package, such as
// a run, loop.json, an eval snapshot or the case list of eval validate:
// { task, run }.
export const digestsAt = (holder, id) => ({ task: holder?.task_digest?.[id] ?? null, run: holder?.run_digest?.[id] ?? null });

// The digests of one result of sameCodeResults: { task, run }.
export const entryDigests = (entry) => ({ task: entry?.task_digest ?? null, run: entry?.run_digest ?? null });

// The digests of the packages of a confirmation entry, as a record that keeps
// them by package: { task_digest, run_digest }.
export const confirmedDigests = (entry) => ({
  task_digest: Object.fromEntries(Object.entries(entry?.packages ?? {}).map(([id, item]) => [id, item?.task_digest ?? null])),
  run_digest: Object.fromEntries(Object.entries(entry?.packages ?? {}).filter(([, item]) => item?.run_digest).map(([id, item]) => [id, item.run_digest])),
});

// The digests of the packages eval validate lists, as a record that keeps
// them by package.
export const casesDigests = (cases) => ({
  task_digest: Object.fromEntries((cases ?? []).map((item) => [item.id, item.task_digest ?? null])),
  run_digest: Object.fromEntries((cases ?? []).filter((item) => item.run_digest).map((item) => [item.id, item.run_digest])),
});

// The packages that are not the same between two records that keep their
// digests by package (samePackage): ids in order, a package on one side only
// included.
export function packagesBetween(a, b) {
  const ids = new Set([a?.task_digest, a?.run_digest, b?.task_digest, b?.run_digest].flatMap((map) => Object.keys(map ?? {})));
  return [...ids].filter((id) => !samePackage(digestsAt(a, id), digestsAt(b, id))).sort();
}

// The adapter and the model harness.json names, each null when it names none
// or cannot be read.
function harnessSettings(directory) {
  let harness = null;
  try { harness = readJSON(path.join(directory, 'harness.json')); } catch { /* reported as missing */ }
  return { agent: nonempty(harness?.agent) ? harness.agent : null, model: nonempty(harness?.model) ? harness.model : null };
}

// The form every non-empty line of instruction.md takes for the kit's
// adapter: harness.json's instruction_line, a regular expression.
// { form } (null when it names none), or { problem } when it is no valid one.
export function instructionForm(kit) {
  let harness = null;
  try { harness = readJSON(path.join(kit, 'harness.json')); } catch { return { form: null }; }
  if (harness?.instruction_line === undefined) return { form: null };
  try {
    if (typeof harness.instruction_line !== 'string' || !harness.instruction_line) throw new Error('it is no text');
    return { form: new RegExp(harness.instruction_line) };
  } catch (error) {
    return { form: null, problem: `the kit's harness.json instruction_line is no regular expression (${error.message})` };
  }
}

// The kit files no `eval check` proof rests on: harness.json, which names the
// evaluated agent and its model, and the adapter modules at the kit's root
// that Harbor imports for that agent. Fixtures and the probe run agents of
// their own in its place, so an edit to these alone keeps their proofs. A
// module in a folder of the kit is not one of them, and neither is a module
// at the root that an environment file of the package or the kit copies or
// mounts into a container (environmentKeeps): a stand-in may run it.
const adapterOnly = (relative) => relative === 'harness.json' || (!relative.includes('/') && relative.endsWith('.py'));

function readKit(repo) {
  const directory = kitDirectory(repo);
  const { agent, model } = harnessSettings(directory);
  const verifier = path.join(directory, 'verifier');
  const kitLines = lines(directory, executed(directory, 'PROJECT.md'), 'kit/');
  return {
    directory, agent, model, notes: filled(path.join(directory, 'PROJECT.md')),
    lines: kitLines,
    // Each line is kit/<file>, a newline and its digest.
    entries: kitLines.map((line) => ({ line, relative: line.slice('kit/'.length, line.lastIndexOf('\n')) })),
    // What a package checks rests on this code; Python caches are no part of it.
    verifier: lines(verifier, executed(verifier)),
    environment: listFiles(path.join(directory, 'environment')),
  };
}

// The kit's lines a proof of one package rests on: every one but harness.json
// and the adapter modules at the kit's root, unless kept names a module the
// package's environment reaches.
const kitProofLines = (kit, kept) => kit.entries.filter(({ relative }) => !adapterOnly(relative) || kept.has(relative)).map(({ line }) => line);

// A path checks.json may give in shared: a file or a folder of the kit's
// verifier/, relative to it, with no `.` or `..` part.
const sharedPath = (entry) => nonempty(entry) && !entry.startsWith('/') && !entry.includes('\\')
  && entry.replace(/\/+$/, '').split('/').every((part) => part && part !== '.' && part !== '..');

// The shared verifier modules a package uses, as its checks.json lists them
// in shared: files or folders of the kit's verifier/, each by its path
// there. null when checks.json has no such list, or one that is not a list of
// such paths: the package then uses the whole verifier/ folder, as every
// package did before the field. [] uses none.
export function sharedOf(checks) {
  const list = record(checks) ? checks.shared : undefined;
  if (!Array.isArray(list) || !list.every(sharedPath)) return null;
  return [...new Set(list.map((entry) => entry.replace(/\/+$/, '')))].sort();
}
const sharedIn = (directory) => {
  try { return sharedOf(readJSON(path.join(directory, 'tests/checks.json'))); } catch { return null; }
};
// Whether a file of verifier/, by its path there, is one a package uses.
const sharedCovers = (shared, relative) => shared === null || shared.some((entry) => relative === entry || relative.startsWith(`${entry}/`));

// Whether a file of the kit, by its path there, is one a package rests on:
// every file but the modules of verifier/ its shared list leaves out. A
// module it does not list is not copied into the package (writeShared), so
// the package cannot run it, and an edit to it changes nothing the package
// rests on.
export function kitScope(directory) {
  const shared = sharedIn(directory);
  return (relative) => !relative.startsWith('verifier/') || sharedCovers(shared, relative.slice('verifier/'.length));
}

// The kit as one package's digests count it: the whole kit for a package
// that lists no shared modules; for one that does, the kit without the files
// of verifier/ it does not list (kitScope).
function kitOf(kit, directory) {
  const shared = sharedIn(directory);
  if (shared === null) return kit;
  const rests = kitScope(directory);
  const entries = kit.entries.filter(({ relative }) => rests(relative));
  return { ...kit, lines: entries.map(({ line }) => line), entries,
    verifier: kit.verifier.filter((line) => sharedCovers(shared, line.slice(0, line.lastIndexOf('\n')))) };
}

// Model SDKs, by the names Python imports them under.
const MODEL_SDKS = ['openai', 'anthropic', 'google.generativeai', 'google.genai', 'vertexai', 'mistralai', 'cohere', 'ollama', 'litellm', 'langchain',
  'langchain_core', 'langchain_openai', 'langchain_anthropic', 'langchain_community', 'llama_index', 'groq', 'together', 'replicate', 'huggingface_hub',
  'transformers', 'dashscope', 'zhipuai', 'qianfan'];
// General HTTP and RPC clients: an adapter that imports one can call a model
// over the network itself.
const HTTP_CLIENTS = ['requests', 'httpx', 'aiohttp', 'urllib3', 'urllib.request', 'http.client', 'httplib2', 'pycurl', 'treq', 'grpc', 'websocket',
  'websockets', 'boto3', 'botocore'];
const importsName = (module, names) => names.some((entry) => module === entry || module.startsWith(`${entry}.`));

// The modules a Python file imports, each dotted name as written, and for
// `from a import b` both a and a.b. Relative imports are left out. A line
// inside a string can match too: the scan only decides a tier, so a false
// match costs a full-tier run, never a refusal.
function importsOf(text) {
  const found = new Set();
  const names = (list) => list.split(',').map((item) => item.trim().split(/\s+/)[0]).filter((word) => word && word !== '*' && word !== '(');
  for (const line of text.split('\n')) {
    const from = line.match(/^\s*from\s+([A-Za-z_][\w.]*)\s+import\s+\(?\s*([\w\s,*]*)/);
    if (from) {
      found.add(from[1]);
      for (const word of names(from[2])) found.add(`${from[1]}.${word}`);
      continue;
    }
    const plain = line.match(/^\s*import\s+([\w.,\s]+)/);
    if (plain) for (const word of names(plain[1])) found.add(word);
    for (const dynamic of line.matchAll(/(?:__import__|import_module)\(\s*["']([A-Za-z_][\w.]*)["']/g)) found.add(dynamic[1]);
  }
  return [...found];
}

// The kit's own Python files outside environment/ and verifier/: the adapter
// Harbor imports and the modules beside it, which run on the host.
const adapterFiles = (directory) => ownFiles(directory).filter((file) => file.endsWith('.py')
  && !['environment', 'verifier'].includes(path.relative(directory, file).split(path.sep)[0]) && !file.split(path.sep).includes('__pycache__'));

// What these Python files import of model SDKs and HTTP clients: [{ file,
// module }], file relative to the kit.
function importsIn(directory, files) {
  return files.flatMap((file) => {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { return []; }
    return importsOf(text).filter((module) => importsName(module, [...MODEL_SDKS, ...HTTP_CLIENTS]))
      .map((module) => ({ file: relativeOf(directory, file), module }));
  });
}

// The kit module an agent given as module:Class is imported from, or null
// when the kit holds none, such as for an agent Harbor ships.
function moduleFile(kit, agent) {
  const module = String(agent ?? '').split(':')[0];
  if (!/^[A-Za-z_][\w.]*$/.test(module)) return null;
  const parts = module.split('.');
  return [`${path.join(kit, ...parts)}.py`, path.join(kit, ...parts, '__init__.py')].find(isFile) ?? null;
}

// The adapter a package runs with: the agent its own harness.json names, or
// the kit's. A package's harness.json names only the agent, as module:Class;
// the model is the kit's or the confirmed run plan's. { agent, from: 'package'
// or 'kit', file }, file the kit module the agent is imported from, relative
// to the project, or null when the kit holds none; null when neither names an
// agent. fail reports what is wrong with the package's harness.json.
function packageAdapter(repo, directory, kit, fail = () => {}) {
  const file = path.join(directory, PACKAGE_HARNESS);
  const shown = (agent, from) => {
    const found = moduleFile(kit.directory, agent);
    return { agent, from, file: found ? relativeOf(repo, found) : null };
  };
  if (!existsSync(file)) return kit.agent ? shown(kit.agent, 'kit') : null;
  let own;
  try { own = readJSON(file); } catch (error) {
    fail(`harness.json cannot be read (${error.message}).`);
    return null;
  }
  if (!record(own) || !nonempty(own.agent) || Object.keys(own).some((key) => key !== 'agent')) {
    fail('harness.json of a package names only agent: the module:Class of the adapter this package runs with. The model is the kit\'s or the confirmed run plan\'s.');
  }
  if (!record(own) || !nonempty(own.agent)) return kit.agent ? shown(kit.agent, 'kit') : null;
  if (!/^[A-Za-z_][\w.]*:[A-Za-z_]\w*$/.test(own.agent.trim())) fail(`harness.json: agent ${own.agent} is not module:Class, as Harbor imports an adapter.`);
  return shown(own.agent.trim(), 'package');
}

// A value of TOML that is none of the kinds read here: a date or a time.
class Other { constructor(text) { this.text = text; } }

// A task.toml as TOML reads it, the way Harbor's parser does: its tables as
// objects, an array of tables ([[steps]]) as an array of them, a string as
// its text with its escapes resolved, a number as a number, true and false,
// and a date or a time as an Other that holds its text. Every spelling of a
// key or a table reads the same: bare or quoted, with an escape, dotted, as
// a table header or in an inline table. Throws for a text it cannot read
// as TOML: nothing is guessed from one.
export function parseToml(given) {
  // Harbor reads the file with every line break as a line feed.
  const text = given.replace(/\r\n/g, '\n');
  const root = {};
  // The tables and arrays a value wrote in full (an inline table, an
  // array): a header or a dotted key adds nothing to them.
  const closed = new WeakSet();
  const fail = () => { throw new Error('task.toml is not TOML that is read here'); };
  let at = text.startsWith('﻿') ? 1 : 0;
  const blank = () => { while (text[at] === ' ' || text[at] === '\t') at += 1; };
  const comment = () => { if (text[at] === '#') while (at < text.length && text[at] !== '\n') at += 1; };
  const newline = () => (text[at] === '\n' ? 1 : text.startsWith('\r\n', at) ? 2 : 0);
  // What may stand between the values of an array: blanks, comments, lines.
  const space = () => {
    for (;;) {
      blank();
      comment();
      const width = newline();
      if (!width) return;
      at += width;
    }
  };
  const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  const escaped = () => {
    const char = text[at + 1];
    if (Object.hasOwn(escapes, char)) { at += 2; return escapes[char]; }
    const digits = char === 'u' ? 4 : char === 'U' ? 8 : 0;
    const code = text.slice(at + 2, at + 2 + digits);
    if (!digits || !new RegExp(`^[0-9A-Fa-f]{${digits}}$`).test(code) || parseInt(code, 16) > 0x10ffff) fail();
    at += 2 + digits;
    return String.fromCodePoint(parseInt(code, 16));
  };
  const string = () => {
    const quote = text[at];
    const basic = quote === '"';
    let out = '';
    if (text.startsWith(quote.repeat(3), at)) {
      at += 3;
      // A line break right after the opening quotes is not part of the string.
      at += newline();
      for (;;) {
        if (at >= text.length) fail();
        if (text.startsWith(quote.repeat(3), at)) {
          // Up to two quotes may stand right before the three that close it.
          let extra = 0;
          while (extra < 2 && text[at + 3 + extra] === quote) extra += 1;
          at += 3 + extra;
          return out + quote.repeat(extra);
        }
        if (basic && text[at] === '\\') {
          // A backslash that ends a line takes the line break and every
          // blank up to the next character with it.
          const rest = text.slice(at + 1).match(/^[ \t]*\r?\n[ \t\r\n]*/);
          if (rest) at += 1 + rest[0].length;
          else out += escaped();
        } else { out += text[at]; at += 1; }
      }
    }
    at += 1;
    for (;;) {
      if (at >= text.length || text[at] === '\n' || text[at] === '\r') fail();
      if (text[at] === quote) { at += 1; return out; }
      if (basic && text[at] === '\\') out += escaped();
      else { out += text[at]; at += 1; }
    }
  };
  // The parts of a key: a.b, "a".'b', a . b.
  const key = () => {
    const parts = [];
    for (;;) {
      blank();
      if (text[at] === '"' || text[at] === '\'') {
        if (text.startsWith(text[at].repeat(3), at)) fail();
        parts.push(string());
      } else {
        const bare = text.slice(at).match(/^[A-Za-z0-9_-]+/);
        if (!bare) fail();
        parts.push(bare[0]);
        at += bare[0].length;
      }
      blank();
      if (text[at] !== '.') return parts;
      at += 1;
    }
  };
  const table = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Other);
  // The table a dotted key leads to from another, made on the way.
  const child = (from, name) => {
    if (from[name] === undefined) from[name] = {};
    if (!table(from[name]) || closed.has(from[name])) fail();
    return from[name];
  };
  const assign = (into, parts, given) => {
    const last = parts.at(-1);
    const owner = parts.slice(0, -1).reduce(child, into);
    if (owner[last] !== undefined) fail();
    owner[last] = given;
  };
  const value = () => {
    const char = text[at];
    if (char === '"' || char === '\'') return string();
    if (char === '[') {
      at += 1;
      const items = [];
      for (;;) {
        space();
        if (text[at] === ']') break;
        items.push(value());
        space();
        if (text[at] === ',') at += 1;
        else if (text[at] !== ']') fail();
      }
      at += 1;
      closed.add(items);
      return items;
    }
    if (char === '{') {
      at += 1;
      const made = {};
      blank();
      while (text[at] !== '}') {
        const parts = key();
        if (text[at] !== '=') fail();
        at += 1;
        blank();
        assign(made, parts, value());
        blank();
        if (text[at] === ',') { at += 1; blank(); if (text[at] === '}') fail(); } else if (text[at] !== '}') fail();
      }
      at += 1;
      const close = (entry) => { if (table(entry)) { closed.add(entry); Object.values(entry).forEach(close); } };
      close(made);
      return made;
    }
    const [written] = text.slice(at).match(/^[^,\]}#\r\n]*/);
    const word = written.trim();
    if (!word) fail();
    at += written.length;
    if (word === 'true' || word === 'false') return word === 'true';
    const plain = word.replaceAll('_', '');
    if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(plain) || /^0(?:x[0-9A-Fa-f]+|o[0-7]+|b[01]+)$/.test(plain)) return Number(plain);
    if (/^[+-]?(?:inf|nan)$/.test(word)) return Number(word.replace('inf', 'Infinity').replace('nan', 'NaN'));
    // A date or a time; anything else is no value of TOML.
    if (!/^\d{4}-\d{2}-\d{2}|^\d{2}:\d{2}/.test(word)) fail();
    return new Other(word);
  };
  let current = root;
  for (;;) {
    space();
    if (at >= text.length) return root;
    if (text[at] === '[') {
      const array = text[at + 1] === '[';
      at += array ? 2 : 1;
      const parts = key();
      if (!text.startsWith(array ? ']]' : ']', at)) fail();
      at += array ? 2 : 1;
      // A name on the way that is an array of tables is its latest table.
      const step = (from, name) => {
        if (from[name] === undefined) from[name] = {};
        const next = Array.isArray(from[name]) && !closed.has(from[name]) ? from[name].at(-1) : from[name];
        if (!table(next) || closed.has(next)) fail();
        return next;
      };
      const owner = parts.slice(0, -1).reduce(step, root);
      const last = parts.at(-1);
      if (array) {
        if (owner[last] === undefined) owner[last] = [];
        if (!Array.isArray(owner[last]) || closed.has(owner[last])) fail();
        owner[last].push({});
        current = owner[last].at(-1);
      } else {
        if (owner[last] === undefined) owner[last] = {};
        if (!table(owner[last]) || closed.has(owner[last])) fail();
        current = owner[last];
      }
    } else {
      const parts = key();
      if (text[at] !== '=') fail();
      at += 1;
      blank();
      assign(current, parts, value());
    }
    blank();
    comment();
    if (at < text.length && !newline()) fail();
  }
}

// Whether a table of task.toml that holds a verifier's settings gives it an
// environment of its own: environment_mode is anything but "shared", or it
// has an environment. Harbor then runs the verifier in containers of their
// own, built from tests/ where that folder holds a Dockerfile or a
// docker-compose.yaml.
const separateVerifier = (verifier) => record(verifier) && ((verifier.environment_mode !== undefined && verifier.environment_mode !== 'shared') || verifier.environment !== undefined);

// The Compose variables Harbor sets for a Compose call because the
// environment table the call is made with gives it the value
// (taskContainers): CPUS, MEMORY and PREBUILT_IMAGE_NAME. image is the image
// the call runs in place of a build, or null.
function harborSets(environment, image) {
  // Harbor reads the older memory = "2G" as megabytes, rounded down.
  const megabytes = (value) => {
    const [, amount, unit] = (typeof value === 'string' ? value.trim().toUpperCase().match(/^(.*)([GMK])$/) : null) ?? [];
    return unit ? Math.trunc(Number(amount) * { G: 1024, M: 1, K: 1 / 1024 }[unit]) : null;
  };
  const memory = typeof environment.memory_mb === 'number' ? environment.memory_mb : megabytes(environment.memory);
  return [...(typeof environment.cpus === 'number' ? ['CPUS'] : []), ...(memory > 0 ? ['MEMORY'] : []), ...(image ? ['PREBUILT_IMAGE_NAME'] : [])];
}

// What task.toml says of the containers of a package, for its build
// identity and for whether it is sealed: { image, unread, verifier, sets,
// env }. The file is read as TOML (parseToml), so a text that only mentions
// a key, in a description or a note, says nothing here.
//
// image is the image task.toml names for main (docker_image of its
// environment table), or null: Harbor runs it in place of a build of
// environment/Dockerfile. An empty name is none, and the docker_image of
// another table is not main's. unread says task.toml is there and cannot
// be read as TOML, or names for main something that is no text: what main
// runs, and everything else the file says, is then not known, and main is
// not taken to be built.
//
// verifier says the verifier has an environment of its own
// (separateVerifier): that of the task, that of a step task.toml declares,
// or by the task.toml of a step's folder.
//
// sets are the Compose variables Harbor sets for this package because
// task.toml gives it the value, so that they are no host variables here:
// CPUS with cpus in the environment table, MEMORY with memory_mb, or
// memory in its place, when that comes to a megabyte or more, and
// PREBUILT_IMAGE_NAME with the image named for main. Without the value in
// task.toml, Compose takes such a name from the host.
//
// env are the names task.toml gives Compose a value for itself (the env
// table of its environment table). Harbor hands Compose these over the
// host's and over the variables Genesis sets, so GENESIS_EDD_REPO,
// GENESIS_EDD_HARNESS or HOME named there is not the folder the CLI passes
// (composeOf).
export function taskContainers(directory) {
  const read = (file) => {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { return {}; }
    try { return parseToml(text); } catch { return null; }
  };
  const task = read(path.join(directory, 'task.toml'));
  const environment = record(task?.environment) ? task.environment : {};
  const named = environment.docker_image;
  const image = typeof named === 'string' ? named.trim() || null : null;
  const steps = Array.isArray(task?.steps) ? task.steps : [];
  return {
    image, unread: task === null || (named !== undefined && typeof named !== 'string'),
    verifier: separateVerifier(task?.verifier) || steps.some((step) => separateVerifier(step?.verifier))
      || stepFolders(directory).some((step) => separateVerifier(read(path.join(directory, 'steps', step, 'task.toml'))?.verifier)),
    sets: harborSets(environment, image),
    env: record(environment.env) ? Object.keys(environment.env) : [],
  };
}

// The network_mode task.toml sets in its [environment] table, or null.
function taskNetwork(text) {
  let section = '';
  for (const line of text.split('\n')) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) { section = header[1].trim(); continue; }
    const match = section === 'environment' ? line.match(/^\s*network_mode\s*=\s*["']([^"']*)["']/) : null;
    if (match) return match[1];
  }
  return null;
}

// The steps task.toml declares, in the order Harbor runs them: the name of
// each [[steps]] entry, or of each table of an inline `steps = [...]`, null
// for an entry without a name. [] when it declares none.
function tomlSteps(text) {
  const names = [];
  // Where the line is: 'top' before any table, 'step' in a [[steps]] entry,
  // 'other' anywhere else, such as in [steps.agent] or [task].
  let place = 'top';
  const all = text.split(/\r?\n/);
  for (let index = 0; index < all.length; index += 1) {
    const line = all[index];
    const array = line.match(/^\s*\[\[\s*([^\]]+?)\s*\]\]\s*(?:#.*)?$/);
    if (array) {
      place = array[1] === 'steps' ? 'step' : 'other';
      if (place === 'step') names.push(null);
      continue;
    }
    if (/^\s*\[[^\]]+\]\s*(?:#.*)?$/.test(line)) { place = 'other'; continue; }
    if (place === 'step') {
      const match = line.match(/^\s*name\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/);
      if (match && names.at(-1) === null) names[names.length - 1] = match[1] ?? match[2];
      continue;
    }
    if (place !== 'top') continue;
    const inline = line.match(/^\s*steps\s*=\s*\[(.*)$/);
    if (!inline) continue;
    let body = inline[1];
    let depth = 1 + (body.match(/\[/g) ?? []).length - (body.match(/\]/g) ?? []).length;
    while (depth > 0 && index + 1 < all.length) {
      index += 1;
      body += `\n${all[index]}`;
      depth += (all[index].match(/\[/g) ?? []).length - (all[index].match(/\]/g) ?? []).length;
    }
    for (const table of body.matchAll(/\{([^{}]*)\}/g)) {
      const match = table[1].match(/(?:^|[\s,])name\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/);
      names.push(match ? match[1] ?? match[2] : null);
    }
  }
  return names;
}

// The folders under a package's steps/, in name order.
const stepFolders = (directory) => {
  try {
    return readdirSync(path.join(directory, 'steps'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch { return []; }
};

// The steps of a package in the order Harbor runs them: those task.toml
// declares, or else the folders under steps/. [] for a package of one step.
// A run of a fixture passes them to the fixture agent as GENESIS_EDD_STEPS.
export function packageSteps(directory) {
  let text = '';
  try { text = readFileSync(path.join(directory, 'task.toml'), 'utf8'); } catch { /* none declared */ }
  const declared = tomlSteps(text).filter(Boolean);
  return declared.length ? [...new Set(declared)] : stepFolders(directory);
}

// A package's docker-compose.yaml, parsed as Compose reads it, merge keys
// included, or { error }. Compose's own tags, such as !reset, are not YAML's,
// so the parser's warnings about them are not shown.
function readCompose(file) {
  try { return { compose: parse(readFileSync(file, 'utf8'), { merge: true, logLevel: 'error' }) }; } catch (error) { return { error: error.message.split('\n')[0] }; }
}

// The whole package may be open because of an unrelated service, verifier
// or task-level allowlist while the browser itself has no network at all.
// Do not infer access from any other configuration (including proxies).
export function browserNetworkDisabled(directory) {
  const { compose } = readCompose(path.join(directory, 'environment/docker-compose.yaml'));
  const main = compose?.services?.main;
  const peer = /^service:([a-z][a-z0-9_-]*)$/.exec(main?.network_mode)?.[1];
  return (peer ? compose.services[peer] : main)?.network_mode === 'none';
}

// Whether a package is sealed: the evaluated program and every stand-in
// service run without access to outside networks, as Harbor 0.27 runs them.
// { value, reason, warning?, allowlist? }; allowlist is true when task.toml
// leaves the hosts to Harbor's allowlist. Harbor merges the package's
// environment/docker-compose.yaml over its own and keeps the network settings
// written there. With network_mode no-network or allowlist in task.toml it
// puts every service that sets no network of its own behind its egress
// sidecar. Anything that cannot be read is not sealed, a task.toml that is
// no TOML among it, and so is a package whose verifier has an environment
// of its own (taskContainers): those containers are made from tests/,
// which is not read here. The network only
// applies at run time: an image still builds with network access.
export function sealedOf(directory) {
  const open = (reason) => ({ value: false, reason });
  let mode;
  try { mode = taskNetwork(readFileSync(path.join(directory, 'task.toml'), 'utf8')); } catch { return open('task.toml cannot be read'); }
  const task = taskContainers(directory);
  if (task.unread) return open('task.toml cannot be read as TOML, so what it says of the verifier and of the image main runs is not known');
  if (task.verifier) {
    return open('the verifier has an environment of its own (environment_mode other than "shared", or a [verifier.environment] table, in task.toml or in a step\'s), whose containers and network settings are not read here');
  }
  if (mode === 'allowlist') return { ...open('task.toml sets network_mode = "allowlist", so the package reaches the hosts it allows'), allowlist: true };
  const sidecar = mode === 'no-network';
  const file = path.join(directory, 'environment/docker-compose.yaml');
  if (!existsSync(file)) {
    return sidecar
      ? { value: true, reason: 'task.toml sets network_mode = "no-network", so Harbor blocks outbound traffic with its egress sidecar, which needs kernel support Harbor checks when the run starts. An environment/docker-compose.yaml with `services: main: network_mode: none` seals the package without it' }
      : open(`there is no environment/docker-compose.yaml and task.toml sets network_mode = "${mode ?? 'public'}", so the program can reach outside networks`);
  }
  const { compose, error } = readCompose(file);
  if (error) return open(`environment/docker-compose.yaml cannot be parsed (${error})`);
  if (!record(compose)) return open('environment/docker-compose.yaml is not a YAML mapping');
  if (compose.include !== undefined) return open('environment/docker-compose.yaml includes other Compose files, whose network settings are not read here');
  const services = record(compose.services) ? compose.services : {};
  const networks = record(compose.networks) ? compose.networks : {};
  const internal = (id) => record(networks[id]) && networks[id].internal === true && !networks[id].external;
  // Harbor's own main service joins the default network unless the package
  // gives it settings of its own.
  const all = { ...(Object.hasOwn(services, 'main') ? {} : { main: {} }), ...services };
  // Services left to the egress sidecar, which then shares their network.
  const bare = [];
  for (const [id, service] of Object.entries(all)) {
    const own = record(service) ? service : {};
    if (own.network_mode !== undefined && own.network_mode !== null) {
      // The peer is checked independently in this loop. Do not follow
      // arbitrary container names, inherited networks or chains of peers.
      const peer = /^service:([a-z][a-z0-9_-]*)$/.exec(own.network_mode)?.[1];
      if (id === 'main' && peer && peer !== id && !sidecar && internal('default')
          && Object.hasOwn(services, peer) && record(services[peer])
          && [own, services[peer]].every((item) => item.extends === undefined && item.networks === undefined)
          && services[peer].network_mode === undefined) continue;
      if (own.network_mode !== 'none') return open(`service ${id} has network_mode ${own.network_mode}`);
      continue;
    }
    const joined = Array.isArray(own.networks) ? own.networks.map(String) : record(own.networks) ? Object.keys(own.networks) : [];
    if (!joined.length) {
      if (own.extends !== undefined) return open(`service ${id} extends another service, whose network settings are not read here`);
      if (sidecar) { bare.push(id); continue; }
      if (!internal('default')) return open(`service ${id} sets no network, so it joins the default network, which is not declared internal: true`);
      continue;
    }
    const outside = joined.find((entry) => !internal(entry));
    if (outside !== undefined) return open(`service ${id} joins network ${outside}, which is not declared internal: true`);
  }
  const stands = bare.filter((id) => id !== 'main');
  return { value: true, reason: bare.length
    ? 'task.toml sets network_mode = "no-network", so Harbor blocks outbound traffic of the services that set no network of their own with its egress sidecar, and every other service has network_mode: none or joins only networks declared internal: true'
    : 'environment/docker-compose.yaml gives every service network_mode: none or only networks declared internal: true',
  ...(stands.length ? { warning: `task.toml sets network_mode = "no-network", so Harbor puts ${stands.join(', ')}, which ${stands.length === 1 ? 'sets' : 'set'} no network of ${stands.length === 1 ? 'its' : 'their'} own, behind its egress sidecar, and main cannot reach ${stands.length === 1 ? 'it' : 'them'} by name: the run most likely errors. A package sealed in environment/docker-compose.yaml keeps network_mode = "public" in task.toml` } : {}) };
}

// What a package's own environment/docker-compose.yaml says of two things a
// run needs to know: which services it may stop without a grace period, and
// what in the file belongs to the host or carries a fixed name, so that two
// packages running at the same time could not each have their own.
// { services, graceful, shared }. services are main, which Harbor always
// declares, and the services of the file. graceful are those that set a
// stop_grace_period of their own or take one from a service they extend; one
// that extends a service of another file may take one, so it counts too.
// shared lists host_ports, container_name, image_name (a fixed image name on
// a service the file builds, or on main, which Harbor builds from
// environment/Dockerfile), host_network (the host's network, the network of
// a container named outside the project, or a network_mode a variable
// fills), host_mount (a host path mounted writable, as a mount or as the
// device of a volume), volume_name and network_name (a fixed name, or an
// external one), and compose_include, compose_extends (a service of another
// file) or compose_unreadable where the settings cannot all be read. Read-only.
export function composeFacts(directory) {
  const file = path.join(directory, 'environment/docker-compose.yaml');
  if (!existsSync(file)) return { services: ['main'], graceful: [], shared: [] };
  const { compose, error } = readCompose(file);
  if (error || !record(compose)) return { services: ['main'], graceful: [], shared: ['compose_unreadable'] };
  const services = record(compose.services) ? compose.services : {};
  const set = (value) => value !== undefined && value !== null;
  const hostPath = (value) => typeof value === 'string' && /^[./~$]/.test(value);
  // HOST:CONTAINER publishes a host port; CONTAINER alone takes a free one.
  const publishes = (port) => (typeof port === 'string' ? /[:$]/.test(port) : record(port) && set(port.published));
  const writable = (volume) => {
    if (typeof volume === 'string') {
      const parts = volume.split(':');
      return parts.length > 1 && hostPath(parts[0]) && !(parts.length > 2 && parts.at(-1).split(',').includes('ro'));
    }
    return record(volume) && (volume.type === 'bind' || (volume.type === undefined && hostPath(volume.source))) && volume.read_only !== true;
  };
  const shared = new Set(compose.include !== undefined ? ['compose_include'] : []);
  // The service of this file a service extends, by name; false when it
  // extends a service of another file, null when it extends none.
  const parentOf = (service) => (!set(service.extends) ? null : typeof service.extends === 'string' ? service.extends
    : record(service.extends) && !set(service.extends.file) && typeof service.extends.service === 'string' ? service.extends.service : false);
  // Whether a service has a stop_grace_period: its own, or one of a service
  // it extends, as far as this file says. Unknown counts as yes.
  const keepsGrace = (id, seen = new Set()) => {
    const service = record(services[id]) ? services[id] : {};
    if (set(service.stop_grace_period)) return true;
    const parent = parentOf(service);
    if (parent === null) return false;
    return parent === false || seen.has(id) || keepsGrace(parent, new Set([...seen, id]));
  };
  const graceful = [];
  for (const [id, given] of Object.entries(services)) {
    const service = record(given) ? given : {};
    if (parentOf(service) === false) shared.add('compose_extends');
    if (keepsGrace(id)) graceful.push(id);
    if (Array.isArray(service.ports) && service.ports.some(publishes)) shared.add('host_ports');
    if (set(service.container_name)) shared.add('container_name');
    // Harbor builds main from environment/Dockerfile whatever the file says.
    if (set(service.image) && (set(service.build) || id === 'main')) shared.add('image_name');
    if (typeof service.network_mode === 'string' && (service.network_mode === 'host' || service.network_mode.startsWith('container:') || service.network_mode.includes('$'))) shared.add('host_network');
    if (Array.isArray(service.volumes) && service.volumes.some(writable)) shared.add('host_mount');
  }
  if (Object.values(record(compose.volumes) ? compose.volumes : {}).some((entry) => record(entry) && record(entry.driver_opts) && set(entry.driver_opts.device))) shared.add('host_mount');
  for (const [key, reason] of [['volumes', 'volume_name'], ['networks', 'network_name']]) {
    if (Object.values(record(compose[key]) ? compose[key] : {}).some((entry) => record(entry) && (set(entry.name) || Boolean(entry.external)))) shared.add(reason);
  }
  return { services: [...new Set(['main', ...Object.keys(services)])], graceful, shared: [...shared] };
}

// The packages that can reach outside networks but declare no live
// dependency, of those whose environment is written: rule V, which every
// checks confirmation holds them to. A package without a finished
// environment cannot run yet.
export const networkUndeclared = (cases) => cases.filter((item) => item.sealed?.value === false && !item.live
  && !(item.integration?.missing ?? []).includes('environment'));

// The network_undeclared message for those packages.
export function networkUndeclaredText(items) {
  const one = items.length === 1;
  return `${items.map((item) => `${item.id} (${item.sealed.reason})`).join('; ')}: ${one ? 'this package' : 'these packages'} can reach outside networks but ${one ? 'declares' : 'declare'} no live dependency, so a remote call nobody declared, a model's included, could pass by chance in a single attempt. A package holds to this rule when it is sealed, every service having network_mode: none or joining only networks declared internal: true, or when it declares the dependency live in tests/checks.json, which runs the user's number of attempts in the full tier. A judge that calls a model over the network falls under the same rule.`;
}

// Whether the adapter reported that an attempt used a model: any tokens or
// cost above zero. The light tier holds only for code that calls no model.
export const reportedModelUse = (attempt) => record(attempt?.usage)
  // A candidate's diagnostic token counts cannot decide the tier or verdict.
  && (attempt.usage.token_source === 'verifier.observed.usage' ? ['cost_usd'] : ['cost_usd', 'n_input_tokens', 'n_cache_tokens', 'n_output_tokens'])
    .some((key) => typeof attempt.usage[key] === 'number' && attempt.usage[key] > 0);

// The runs of a change as this machine's ledger knows them: every run.json
// under runs/, and for every run the run index lists whose run.json is gone
// or cannot be read, what its start entry recorded, marked lost when its
// folder is gone too and interrupted when the folder is still there.
function ledgerRuns(runsRoot) {
  if (!existsSync(runsRoot)) return [];
  const runs = new Map();
  for (const entry of readdirSync(runsRoot, { withFileTypes: true }).filter((item) => item.isDirectory())) {
    try {
      const run = readJSON(path.join(runsRoot, entry.name, 'run.json'));
      if (record(run) && nonempty(run.run_id)) runs.set(run.run_id, run);
    } catch { /* an index entry may stand in for it */ }
  }
  let index = { runs: new Map() };
  try { index = readRunIndex(runsRoot); } catch { /* no index */ }
  for (const [id, { start }] of index.runs) {
    if (runs.has(id) || !record(start)) continue;
    const present = existsSync(path.join(runsRoot, id));
    const code = record(start.code) ? (record(start.code.snapshot) ? start.code.snapshot : start.code) : null;
    runs.set(id, {
      run_id: id, started_at: start.at ?? null,
      spec_snapshot: { sha256: typeof start.spec === 'string' ? start.spec : start.spec?.sha256 ?? null },
      cases: (Array.isArray(start.cases) ? start.cases : []).map((item) => (typeof item === 'string' ? { id: item } : record(item) ? { id: item.id } : null)).filter((item) => nonempty(item?.id)),
      task_digest: record(start.task_digest) ? start.task_digest : {}, run_digest: record(start.run_digest) ? start.run_digest : {},
      ...(record(start.build_digest) ? { build_digest: start.build_digest } : {}),
      code_snapshot: code, environment_ref: { agent: start.agent ?? null, model: start.model ?? null },
      execution_status: present ? 'interrupted' : 'lost', ...(present ? { interrupted: true } : { lost: true }),
    });
  }
  return [...runs.values()];
}

// What this machine's runs of a Spec export show of each package as it is
// now (samePackage): a gating check that passed in one run and failed in
// another on the same code, agent and model, a judge check counting as gating
// when the newest confirmation of this export made its line gating, as a run
// counts it; the runs whose adapter reported model use; and the runs the run
// index lists whose records are gone, which
// could have shown either. Any of these keeps the change out of the light
// tier until the package changes. Only attempts that completed count for the
// first, as for the failures of the same code; a run whose code or packages
// changed while it ran counts for neither. runs/ is not in Git, so this
// covers this machine only. [{ condition, package, ... , message }].
function ledgerReasons(repo, name, spec, cases) {
  const root = path.join(eddDirectory(repo, name), 'runs');
  if (!spec || !existsSync(root)) return [];
  const runs = ledgerRuns(root).filter((run) => run?.spec_snapshot?.sha256 === spec)
    .sort((a, b) => `${a.started_at}${a.run_id}`.localeCompare(`${b.started_at}${b.run_id}`));
  const reasons = [];
  // The judge lines the user made gating (judge_gating, `case:then` entries).
  // This key must stay equal to judgeKey in run.js: the package id, a colon
  // and the line folded by thenKey.
  const judgeKey = (id, then) => `${id}:${thenKey(String(then ?? ''))}`;
  const read = readConfirmation(repo, name);
  const latest = read.gap ? null : latestConfirmation(read.entries, spec);
  const judgeGating = new Set((Array.isArray(latest?.judge_gating) ? latest.judge_gating : []).map((entry) => {
    const at = String(entry).indexOf(':');
    return at > 0 ? judgeKey(String(entry).slice(0, at), String(entry).slice(at + 1)) : String(entry);
  }));
  for (const item of cases) {
    let declared = null;
    try { declared = readJSON(path.join(eddDirectory(repo, name), 'evals', item.id, 'tests/checks.json')); } catch { continue; }
    // A judge check is gating only when its line is in judge_gating; any other check by its role.
    const counted = (check) => (check.kind === JUDGE ? judgeGating.has(judgeKey(item.id, check.then)) : check.role === 'gating');
    const gating = new Set((Array.isArray(declared?.checks) ? declared.checks : []).filter((check) => record(check) && counted(check)).map((check) => check.id));
    const now = { task: item.task_digest ?? null, run: item.run_digest ?? null };
    const groups = new Map();
    const used = [];
    const lost = [];
    for (const run of runs) {
      if (!(run.cases ?? []).some((entry) => entry?.id === item.id)) continue;
      const recorded = digestsAt(run, item.id);
      // A lost run whose start entry kept no digests could have run this package.
      if (run.lost) {
        if (samePackage(recorded, now) || (!recorded.task && !recorded.run)) lost.push(run.run_id);
        continue;
      }
      if (!samePackage(recorded, now)) continue;
      const folder = path.join(root, run.run_id, item.id);
      let attempts = null;
      try { attempts = readJSON(path.join(folder, 'attempts.json')).attempts; } catch { /* a run recorded before attempts.json */ }
      if (Array.isArray(attempts) && attempts.some(reportedModelUse)) used.push(run.run_id);
      const settled = run.code_changed_during_run !== true && run.packages_changed_during_run !== true && ['completed', 'error'].includes(run.execution_status);
      const code = run.code_snapshot?.digest_of === 'content' ? run.code_snapshot.digest : null;
      if (!settled || !code) continue;
      let results = [];
      if (Array.isArray(attempts)) {
        results = attempts.filter((attempt) => attempt?.status === 'completed').flatMap((attempt) => Object.entries(attempt.results ?? {}));
      } else if ((run.cases ?? []).find((entry) => entry?.id === item.id)?.execution?.status === 'completed') {
        try { results = (readJSON(path.join(folder, 'check-results.json')).results ?? []).map((entry) => [entry?.id, entry?.result]); } catch { /* no evidence */ }
      }
      for (const [check, result] of results) {
        if (!gating.has(check) || !['pass', 'fail'].includes(result)) continue;
        const key = JSON.stringify([code, check, run.environment_ref?.agent ?? null, run.environment_ref?.model ?? null]);
        const group = groups.get(key) ?? { check, pass: new Set(), fail: new Set() };
        group[result].add(run.run_id);
        groups.set(key, group);
      }
    }
    const varied = [...groups.values()].filter((group) => group.pass.size && group.fail.size);
    if (varied.length) {
      const checks = [...new Set(varied.map((group) => group.check))].sort();
      const ran = [...new Set(varied.flatMap((group) => [...group.pass, ...group.fail]))].sort();
      reasons.push({ condition: 'unstable', package: item.id, checks, runs: ran,
        message: `${item.id}: ${checks.join(', ')} passed and failed on the same code with the package as it is now (${ran.join(', ')}), so its result is not fixed. This reads the runs of this machine; a changed package is judged again.` });
    }
    if (used.length) {
      reasons.push({ condition: 'model_use', package: item.id, runs: used,
        message: `${item.id}: the adapter reported model use (tokens or cost) in ${used.join(', ')} with the package as it is now, so its result can depend on a model. This reads the runs of this machine; a changed package is judged again.` });
    }
    if (lost.length) {
      reasons.push({ condition: 'lost_run', package: item.id, runs: lost,
        message: `${item.id}: the run index lists ${lost.join(', ')} with the package as it is now, and ${lost.length === 1 ? 'its folder is' : 'their folders are'} gone, so whether ${lost.length === 1 ? 'it' : 'they'} varied or reported model use cannot be read. This reads the runs of this machine; a changed package is judged again.` });
    }
  }
  return reasons;
}

// Whether the change can run in the light tier: { eligible, reasons }, with
// one reason for each condition it misses. The light tier holds no package
// with a live dependency, no model in harness.json or the run plan, only
// sealed packages, adapters that import no model SDK or HTTP client (the
// kit's modules, and the module a package's own harness.json names, which
// must be in the kit to be read), and, given the change's name and Spec
// export, no package as it is now that passed and failed on the same code,
// reported model use or lost its records in this machine's runs. One tier
// holds the whole change. model is the model the run plan names.
export function changeTier(repo, cases, model, { name = null, spec = null } = {}) {
  const reasons = [];
  if (!cases.length) reasons.push({ condition: 'packages', message: 'No eval packages yet.' });
  for (const item of cases.filter((entry) => entry.live)) {
    reasons.push({ condition: 'live', package: item.id, message: `${item.id} declares a live dependency, so its results can differ from one attempt to the next.` });
  }
  if (model) reasons.push({ condition: 'model', message: `The evaluated agent runs with model ${model}.` });
  for (const item of cases.filter((entry) => entry.sealed?.value === false)) {
    reasons.push({ condition: 'sealed', package: item.id, message: `${item.id} is not sealed: ${item.sealed.reason}.` });
  }
  const kit = kitDirectory(repo);
  const scanned = adapterFiles(kit);
  const imports = importsIn(kit, scanned);
  // A package's own adapter module, when it lies where the kit's scan does not reach.
  for (const item of cases.filter((entry) => entry.adapter?.from === 'package')) {
    if (!item.adapter.file) {
      reasons.push({ condition: 'adapter_unscanned', package: item.id, agent: item.adapter.agent,
        message: `${item.id} runs with adapter ${item.adapter.agent}, which its harness.json names and whose module is not in the kit, so what it imports cannot be read.` });
      continue;
    }
    const file = path.resolve(repo, item.adapter.file);
    if (!scanned.includes(file)) imports.push(...importsIn(kit, [file]));
  }
  const seen = new Set();
  for (const entry of imports) {
    const key = `${entry.file}\n${entry.module}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reasons.push({ condition: 'adapter_import', file: `.genesis/edd/harness/${entry.file}`, module: entry.module,
      message: `.genesis/edd/harness/${entry.file} imports ${entry.module}, a model SDK or HTTP client, so the adapter could call a model from the host, where the sealed network does not reach.` });
  }
  if (name && spec) reasons.push(...ledgerReasons(repo, name, spec, cases));
  return { eligible: !reasons.length, reasons };
}

// Whether a confirmed run plan holds the full tier because the user asked for
// it: with --tier full on that confirmation (tier_by flag), or on an earlier
// one of the same Spec export, kept since without another --tier (kept).
export const fullTierByUser = (plan) => plan?.tier === 'full' && (plan.tier_by === 'flag' || plan.tier_by === 'kept');

// The tier a change is proposed for: light when it qualifies, unless the user
// confirmed the full tier for this Spec export with --tier full, which stands
// until they say otherwise. latest is the newest confirmation of the export.
export const proposedTier = (eligible, latest) => (eligible && !fullTierByUser(latest?.run_plan) ? 'light' : 'full');

// The tier whose rules decide whether a package is ready: light only while the
// change qualifies for it, and then that of the newest confirmation of this
// Spec export while it covers the packages as they are, else the proposed one.
// Everything else is held to the full tier, whose rules are the stricter.
function readinessTier(repo, name, spec, cases, eligible) {
  if (!eligible) return 'full';
  const read = readConfirmation(repo, name);
  const latest = read.gap ? null : latestConfirmation(read.entries, spec);
  if (latest && samePackages(latest.packages, casesDigests(cases))) return latest.run_plan?.tier ?? 'full';
  return proposedTier(true, latest);
}

// An access as the summary of a package gives it.
const accessOf = (access) => ({ via: access.via, credentials: Array.isArray(access.credentials) ? [...access.credentials] : [],
  browser_state: nonempty(access.browser_state) ? access.browser_state : null, side_effects: nonempty(access.side_effects) ? access.side_effects.trim() : null,
  terms: nonempty(access.terms) ? access.terms.trim() : null });

// Dependency manifests at the project root, and the model SDKs they may name.
const MANIFEST = /^(?:pyproject\.toml|setup\.cfg|setup\.py|Pipfile|package\.json|requirements[\w.-]*\.txt)$/;
const MANIFEST_SDKS = ['openai', 'anthropic', 'google-generativeai', 'google-genai', 'google-cloud-aiplatform', 'mistralai', 'cohere', 'ollama', 'litellm',
  'langchain', 'langchain-core', 'langchain-openai', 'langchain-anthropic', 'langchain-community', 'llama-index', 'llama-index-core', 'groq', 'together',
  'replicate', 'huggingface-hub', 'transformers', 'dashscope', 'zhipuai', 'qianfan'];
const NPM_SDKS = ['openai', '@anthropic-ai/sdk', '@google/generative-ai', '@google/genai', '@mistralai/mistralai', 'cohere-ai', 'ollama', 'groq-sdk',
  'together-ai', 'replicate', 'langchain', 'llamaindex', 'ai'];
const NPM_PREFIXES = ['@langchain/', '@ai-sdk/'];
// Hosts of model APIs.
const MODEL_HOSTS = ['api.openai.com', 'openai.azure.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'aiplatform.googleapis.com',
  'bedrock-runtime', 'api.mistral.ai', 'api.cohere.ai', 'api.cohere.com', 'api.groq.com', 'openrouter.ai', 'api.together.xyz', 'api.together.ai',
  'api.deepseek.com', 'dashscope.aliyuncs.com', 'open.bigmodel.cn', 'api.moonshot.cn'];
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Hosts of outside services a program may reach with a credential or a
// logged-in browser, matched as whole host names, subdomains included.
const SERVICE_HOSTS = ['slack.com', 'notion.com', 'notion.so', 'reddit.com', 'x.com', 'twitter.com', 'linkedin.com'];
const hostPattern = (host) => new RegExp(`(?<![A-Za-z0-9.-])(?:[A-Za-z0-9-]+\\.)*${escaped(host)}(?![A-Za-z0-9-])`);
// Names of a credential, and those a stand-in database of a package takes,
// which are no outside service's.
const CREDENTIAL_NAME = /\b([A-Z][A-Z0-9_]*_(?:TOKEN|SECRET|PASSWORD))\b/g;
const STAND_IN_PASSWORDS = ['POSTGRES_PASSWORD', 'MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'MARIADB_PASSWORD', 'MARIADB_ROOT_PASSWORD', 'MONGO_INITDB_ROOT_PASSWORD', 'REDIS_PASSWORD'];
// Names of a logged-in browser's state: a storage state, a user data folder
// (as a name, an option such as --user-data-dir or a host variable), cookies.
const BROWSER_STATE = /(?<![A-Za-z0-9])((?:[A-Za-z0-9]+_)*(?:storage[_-]?state|user[_-]?data[_-]?dir)|[A-Z][A-Z0-9_]*_COOKIES?|cookies?\.(?:json|txt))(?![A-Za-z0-9])/gi;

function manifestSdks(file, text) {
  if (file === 'package.json') {
    let manifest = null;
    try { manifest = JSON.parse(text); } catch { return []; }
    const names = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
      .flatMap((key) => (record(manifest?.[key]) ? Object.keys(manifest[key]) : []));
    return [...new Set(names.filter((entry) => NPM_SDKS.includes(entry) || NPM_PREFIXES.some((prefix) => entry.startsWith(prefix))))];
  }
  return MANIFEST_SDKS.filter((entry) => new RegExp(`(?:^|[\\s"'\\[,(])${escaped(entry)}(?=\\s*(?:$|[\\s"'=<>~!\\[\\],;:(]))`, 'im').test(text));
}

// Hints that a scenario's result could depend on a model or an outside
// service, which never decide a tier or refuse anything: model SDKs in the
// project's dependency manifests, *_API_KEY names and model API hosts in the
// packages and the kit, model SDKs the kit's Python files import, names of
// a token, a secret or a password (credential), names of a logged-in
// browser's state (browser_state), and hosts of common outside services
// (service_host). Each thing is named once, with where it was found:
// [{ kind (dependency, api_key, api_host, import, credential, browser_state
// or service_host), name, files, packages }]. files are the manifests and
// the kit files that name it, packages the eval packages with a file that
// does. Read-only.
export function variabilitySignals(repo, name) {
  const signals = new Map();
  const add = (kind, value, where) => {
    const key = `${kind}\n${value}`;
    if (!signals.has(key)) signals.set(key, { kind, name: value, files: [], packages: [] });
    const list = signals.get(key)[where.package ? 'packages' : 'files'];
    const entry = where.package ?? where.file;
    if (!list.includes(entry)) list.push(entry);
  };
  const shown = (file) => path.relative(repo, file).split(path.sep).join('/');
  let entries = [];
  try { entries = readdirSync(repo).filter((entry) => MANIFEST.test(entry)).sort(); } catch { /* no manifests */ }
  for (const entry of entries) {
    let text = '';
    try { text = readFileSync(path.join(repo, entry), 'utf8'); } catch { continue; }
    for (const sdk of manifestSdks(entry, text)) add('dependency', sdk, { file: entry });
  }
  const kit = kitDirectory(repo);
  const evals = path.join(eddDirectory(repo, name), 'evals');
  for (const file of [...ownFiles(kit), ...ownFiles(evals)]) {
    if (file.split(path.sep).includes('__pycache__')) continue;
    let content;
    try { content = readFileSync(file); } catch { continue; }
    if (content.length > 512 * 1024 || content.includes(0)) continue;
    const text = content.toString('utf8');
    // A file of a package is named by its package, any other by its path:
    // a file that lies beside the package folders belongs to none.
    const inside = within(evals, file) ? path.relative(evals, file).split(path.sep) : [];
    const where = inside.length > 1 ? { package: inside[0] } : { file: shown(file) };
    for (const match of text.matchAll(/\b([A-Z][A-Z0-9_]*_API_KEY)\b/g)) add('api_key', match[1], where);
    for (const host of MODEL_HOSTS.filter((entry) => text.includes(entry))) add('api_host', host, where);
    for (const match of text.matchAll(CREDENTIAL_NAME)) if (!STAND_IN_PASSWORDS.includes(match[1])) add('credential', match[1], where);
    for (const match of text.matchAll(BROWSER_STATE)) add('browser_state', match[1], where);
    for (const host of SERVICE_HOSTS.filter((entry) => hostPattern(entry).test(text))) add('service_host', host, where);
    if (file.endsWith('.py') && within(kit, file)) for (const module of importsOf(text).filter((entry) => importsName(entry, MODEL_SDKS))) add('import', module, where);
  }
  return [...signals.values()];
}

// The evaluated agent and model the project kit names: { agent, model }, each
// null when harness.json names none or cannot be read. Read-only.
export const kitSettings = (repo) => harnessSettings(kitDirectory(repo));

// The digest of harness.json, as a run's eval_snapshot keeps it under kit, or
// null when there is none. Read-only.
export function harnessDigest(repo) {
  try { return digest(readFileSync(path.join(kitDirectory(repo), 'harness.json'))); } catch { return null; }
}

// Whether a package declares a live dependency, such as a model call: its
// results can differ from one attempt to the next, so it runs the number of
// attempts the user fixed before the baseline.
export const isLive = (dependencies) => Array.isArray(dependencies) && dependencies.some((entry) => entry?.mode === 'live');

const stemOf = (id) => id.replace(/^REQ-/, '').toLowerCase();
const scenariosOf = (handoff) => handoff.requirements.flatMap((requirement) =>
  requirement.scenarios.map((scenario, index) => ({
    case: `${stemOf(requirement.id)}-s${index + 1}`,
    requirement: requirement.id, requirement_name: requirement.name, statement: requirement.statement ?? '', state: requirement.state ?? null, ...scenario,
    ...(handoff.workflow?.stages.at(-1).requirement === requirement.id &&
      { constraintStart: handoff.workflow.stages.at(-1).expected.length }),
  })));
const browserEvidence = (value) => /^human browser /.test(value);
export const requiresBrowser = (handoff) => scenariosOf(handoff).some((scenario) =>
  scenario.path !== 'branch' && scenario.evidence?.some(browserEvidence));
const scenarioKey = (scenario) => `${scenario?.requirement}\n${scenario?.name}`;
const namedEntry = (entry) => record(entry) && nonempty(entry.requirement) && nonempty(entry.name);
const nameOf = ({ requirement, name }) => ({ requirement, name });
// The scenarios a package is written for, by the requirement and name its
// checks.json gives: its scenario, or, in a journey package, those on its
// journey, in the order the user walks them. [{ requirement, name }].
export function scenariosNamed(checks) {
  if (Array.isArray(checks?.journey)) return checks.journey.filter(namedEntry).map(nameOf);
  return namedEntry(checks?.scenario) ? [nameOf(checks.scenario)] : [];
}
// The scenarios a journey package leaves out of its scope by design: never
// packaged, never a gap. [{ requirement, name }].
const outOfScope = (checks) => (Array.isArray(checks?.journey) && Array.isArray(checks.out_of_scope) ? checks.out_of_scope.filter(namedEntry).map(nameOf) : []);
const namesScenario = (checks) => scenariosNamed(checks).length > 0;
// The lines a package leaves to the user, each { then, reason }: those of
// scenario.manual, or of each journey entry's manual.
export const manualEntries = (checks) => (Array.isArray(checks?.journey) ? checks.journey : [checks?.scenario])
  .flatMap((entry) => (record(entry) && Array.isArray(entry.manual) ? entry.manual : []));
// The digest of the scenarios a journey walks, in order, from each one's
// scenarioDigest: two exports that give it the same ask the same of the
// journey. found gives { requirement, scenario } for each.
const journeyDigest = (found) => digest(canonical(found.map((entry) => scenarioDigest(entry.requirement, entry.scenario))));

// The text of a scenario as a package is bound to it: its requirement's id,
// name and statement, and the scenario's name and every GIVEN, WHEN and THEN
// or AND line, each with its whitespace folded (thenKey), in order. Two Specs
// that give a scenario the same digest ask the same of it, so a package
// written for one holds for the other.
export function scenarioDigest(requirement, scenario) {
  const fold = (list) => (Array.isArray(list) ? list : []).map((line) => thenKey(String(line)));
  return digest(canonical({
    requirement: { id: requirement?.id ?? null, name: thenKey(String(requirement?.name ?? '')), statement: thenKey(String(requirement?.statement ?? '')) },
    scenario: { name: thenKey(String(scenario?.name ?? '')), given: fold(scenario?.given), when: fold(scenario?.when), then: fold(scenario?.then) },
  }));
}

// A scenario of a handoff by its requirement and name: { requirement,
// scenario } or null.
export function findScenario(handoff, requirementId, name) {
  const requirement = (Array.isArray(handoff?.requirements) ? handoff.requirements : []).find((entry) => entry?.id === requirementId);
  const scenario = (Array.isArray(requirement?.scenarios) ? requirement.scenarios : []).find((entry) => entry?.name === name);
  return requirement && scenario ? { requirement, scenario } : null;
}

// The current Spec draft: a Spec that validates but is not exported, as the
// handoff its export would write, by the digest that export would have.
// { id, handoff, draft: true }, or null when the Spec is exported, its export
// was edited, or it does not validate.
function draftHandoff(repo, name, frozen) {
  if (frozen.handoff || frozen.gaps.some((gap) => gap?.code === 'handoff_invalid')) return null;
  // frozenSpec checks the export by digest only; the draft itself is read
  // and validated here.
  let validation = frozen.validation;
  if (!record(validation) || validation.checked === 'digest') {
    try { validation = validateSpec(repo, name); } catch { return null; }
  }
  const valid = validation?.valid ?? !(validation?.errors ?? ['unknown']).length;
  if (valid !== true || !Array.isArray(validation.specs) || !validation.specs.length) return null;
  try {
    const { id, handoff } = specHandoff(repo, name, validation);
    return Array.isArray(handoff?.requirements) ? { id, handoff, draft: true } : null;
  } catch { return null; }
}

// The Spec drafts packages were bound to, kept beside the change's packages
// under the digest their export would have, so `eval rebind` can read what a
// draft said once the Spec has moved on.
const draftFile = (repo, name, id) => path.join(eddDirectory(repo, name), 'spec-drafts', `${String(id).replace(/^sha256:/, '')}.json`);

// The handoff a binding names, read from the Spec's exports or the kept
// drafts, and only when its content still has that digest; or null.
function boundHandoff(repo, name, sha, draft) {
  const hex = String(sha ?? '').replace(/^sha256:/, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  let exported = null;
  try { exported = localPath(repo, `openspec/changes/${name}/handoffs/${hex}.json`); } catch { /* not readable here */ }
  const files = [exported, draftFile(repo, name, sha)].filter(Boolean);
  for (const file of draft ? files.reverse() : files) {
    let stored;
    try { stored = readJSON(file); } catch { continue; }
    if (!record(stored)) continue;
    const { id, ...payload } = stored;
    if (id === sha && digest(JSON.stringify(payload)) === sha && Array.isArray(payload.requirements)) return payload;
  }
  return null;
}

// The digest of a scenario (scenarioDigest) as the Spec export with this
// digest gives it, or null when that export cannot be read here or has no
// such scenario.
export function exportScenarioDigest(repo, name, sha, requirementId, scenarioName) {
  const found = findScenario(boundHandoff(repo, name, sha, false), requirementId, scenarioName);
  return found ? scenarioDigest(found.requirement, found.scenario) : null;
}

// A package's tests/checks.json without its binding to a Spec export
// (boundFree, fixtures kept), by its digest, or null when it cannot be read.
// A confirmation records it, so a later export can tell whether the package
// is the one confirmed but for that binding.
export function unboundDigest(directory) {
  let text;
  try { text = readFileSync(path.join(directory, 'tests/checks.json'), 'utf8'); } catch { return null; }
  const shaped = boundFree(text);
  return shaped === null ? null : digest(shaped);
}

// The error a command throws when the Spec it needs is not there: the gaps
// of the Spec, passed on without fields that named a skill or a command.
function specBlocked(gaps, needs = 'the current exported Spec') {
  const shown = gaps.map((gap) => passedOn(gap));
  return Object.assign(new Error(`This needs ${needs}: ${shown.map((gap) => gap.message).join('; ') || 'there is none'}`), { code: 'SPEC_INPUT_BLOCKED', gaps: shown });
}

// Each scenario of the Spec with the folders of the packages whose
// checks.json names it: as its scenario, on its journey, or out of its
// journey's scope.
function packagesOf(root, handoff) {
  const scenarios = scenariosOf(handoff);
  const owners = new Map(scenarios.map((item) => [scenarioKey(item), []]));
  for (const item of readCases(root)) {
    for (const named of [...scenariosNamed(item.checks), ...outOfScope(item.checks)]) {
      const owner = owners.get(scenarioKey(named));
      if (owner && !owner.includes(item.id)) owner.push(item.id);
    }
  }
  return scenarios.map((item) => ({ ...item, packages: owners.get(scenarioKey(item)) }));
}

// Folders under evals/ whose tests/checks.json cannot be read or names no
// scenario. Which scenario such a folder was written for cannot be told: its
// place may now belong to a scenario inserted before that one.
export function unnamedPackages(repo, name) {
  return readCases(path.join(eddDirectory(repo, name), 'evals')).filter((item) => !namesScenario(item.checks)).map((item) => item.id);
}

// What is wrong with those folders: { problem, repair }, both facts.
export function unnamedMessage(ids) {
  const one = ids.length === 1;
  return {
    problem: `${ids.join(', ')}: tests/checks.json cannot be read or names no scenario, so which scenario ${one ? 'this folder was' : 'these folders were'} written for cannot be told, and \`eval new\` writes no package for a scenario of the same requirement, which could duplicate ${one ? 'it' : 'one'}.`,
    repair: `A tests/checks.json that names its scenario's requirement and name makes ${one ? 'the folder' : 'a folder'} a package again; a folder that is not a package can be deleted. \`eval validate\` reports what is wrong with ${one ? 'it' : 'each one'} as case_invalid.`,
  };
}

// The folder of a new package: the scenario's place in its requirement, or the
// next free number when another package already holds that name, such as after
// a scenario was inserted before it. Existing folders are never renamed.
function freeCase(root, id) {
  const [, stem, number] = id.match(/^(.*)-s(\d+)$/);
  let index = Number(number);
  while (existsSync(path.join(root, `${stem}-s${index}`))) index += 1;
  return `${stem}-s${index}`;
}

// The scenarios of the frozen Spec that no package names yet, on a journey or
// out of its scope included: what `eval new` writes, unless a folder whose
// checks.json names no scenario may be theirs.
export function unpackagedScenarios(repo, name, handoff) {
  return packagesOf(path.join(eddDirectory(repo, name), 'evals'), handoff).filter((item) => !item.packages.length)
    .map((item) => ({ requirement: item.requirement, name: item.name }));
}

// The current frozen Spec, or the error whose gaps keep later stages from
// using it. stage is no longer read; it is kept for callers that pass it.
export function requireSpec(repo, name, stage = null) {
  const { gaps, handoff } = frozenSpec(repo, name);
  if (gaps.length) throw specBlocked(gaps);
  return handoff;
}

export const taskToml = (name, folder, description) => `schema_version = "1.4"

[task]
name = "genesis-edd/${name}--${folder}"
description = ${JSON.stringify(description)}

[verifier]
timeout_sec = 600.0
environment_mode = "shared"

[agent]
timeout_sec = 600.0

[environment]
network_mode = "public"
build_timeout_sec = 600.0
`;

const setupLines = (item) => [...item.given.map((line) => `GIVEN ${line}`), ...item.when.map((line) => `WHEN ${line}`)].join('\n');
const instruction = (item) => `<!-- ${TEMPLATE_MARK}: replace this file with the exact input the evaluated agent receives.
Trigger this scenario; do not mention checks, expected results or scoring.

${setupLines(item)}
-->
`;
// The journey package's input: the user's whole goal, walked through every
// scenario on the journey in order.
const journeyInstruction = (items) => `<!-- ${TEMPLATE_MARK}: replace this file with the exact input the evaluated agent receives.
Give the user's whole goal, so that the agent walks every scenario below in this order; do not mention checks, expected results or scoring.

${items.map((item) => `${item.requirement} "${item.name}":\n${setupLines(item)}`).join('\n\n')}
-->
`;

// This path is supplied by the caller inside the verifier's container. Never
// infer a host file, bake the trace into an image, or invoke an application.
function validTracePath(value) {
  return typeof value === 'string' && path.posix.isAbsolute(value)
    && !value.endsWith('/') && path.posix.normalize(value) === value
    && !/[\u0000-\u001f\u007f]/.test(value)
    && !/^\/logs\/(?:agent|verifier)(?:\/|$)/.test(value);
}

function tracePackage(directory) {
  try {
    if (readJSON(path.join(directory, TRACE_CONFIG)).kind === 'external-json-trace') return true;
  } catch { /* The generated entry still identifies a missing or malformed descriptor. */ }
  try { return readFileSync(path.join(directory, 'tests/test.sh'), 'utf8') === TRACE_ENTRY; }
  catch { return false; }
}

function writeTracePackage(directory, traceInput, checks) {
  writeFileSync(path.join(directory, 'environment/Dockerfile'), 'FROM python:3.12-slim\nWORKDIR /app\n', { flag: 'wx' });
  writeJSON(path.join(directory, TRACE_CONFIG), { kind: 'external-json-trace', path: traceInput });
  writeFileSync(path.join(directory, TRACE_HELPER), traceHelper(), { flag: 'wx' });
  const assess = [
    'def evaluate(trace):',
    '    """Return {check_id: (status, evidence)} for this scenario."""',
    ...checks.map((check) => `    # ${check.id}: ${thenKey(check.then)}`),
    `    raise NotImplementedError("${TEMPLATE_MARK}: implement the Spec checks here")`, '',
  ].join('\n');
  writeFileSync(path.join(directory, 'tests/assess.py'), assess, { flag: 'wx' });
}

// The headings of a package's Task.md, which eval validate names when a
// package that declares a dependency has none: eval new writes none.
const TASK_HEADINGS = [
  'Trigger (how this package makes the scenario happen, and how the verifier knows it did)',
  'Environment (what is live, frozen or simulated here, and how that differs from production)',
  'Evidence (what each check reads; never the agent\'s own claim of an effect other than its reply)',
  'Choices made here (technical choices the Spec does not state; a choice that changes what the business accepts belongs in the Spec)',
  'Not covered',
];

const projectNotes = `<!-- ${TEMPLATE_MARK}: notes for writing and running evals in this project. Keep what another
package can reuse. One package's exact input and expected results stay in that package. -->
# Eval notes for this project

## How the evaluated program is started

## External dependencies
For each one: live, frozen or simulated, and where its shared stand-in lives.

## Independent evidence
Which records prove an effect, where they are and in what form. Not how a check judges them:
the reviewer reads this file before writing counterexamples.

## Known traps
Shortcuts, leaks, and exit codes or errors that look like failures but are not.

## Open gaps
`;

const testScript = (checks) => `#!/bin/sh
# ${TEMPLATE_MARK}: replace the lines between the markers with checks that read
# independent evidence (final state, service records, a recorded reply), never
# the agent's own claim of another effect.
. "$(dirname "$0")/genesis.sh"

# --- project checks ---
${checks.map((check) => `gate ${check.id} unknown "not implemented: ${check.expect.replace(/["\\$`]/g, '')}"`).join('\n')}
# --- end project checks ---

finish
`;

// Whether a package holds the shipped check library: one of checks.json 1.2.
function shipsChecks(directory) {
  try { return readJSON(path.join(directory, 'tests/checks.json'))?.schema_version === '1.2'; } catch { return false; }
}

// Writes the shipped helper, the shipped check library for a package of
// checks.json 1.2, and a copy of the kit's verifier/ folder into a package's
// tests/: of the modules its checks.json lists in shared, when it lists them
// (sharedOf), else of the whole folder.
function writeShared(directory, kit) {
  const tests = path.join(directory, 'tests');
  mkdirSync(tests, { recursive: true });
  writeFileSync(path.join(tests, 'genesis.sh'), HELPER);
  if (shipsChecks(directory)) writeFileSync(path.join(directory, CHECKS_HELPER), checksHelper(directory));
  const target = path.join(tests, 'shared');
  rmSync(target, { recursive: true, force: true });
  const shared = path.join(kit, 'verifier');
  if (!existsSync(shared)) return;
  const listed = sharedIn(directory);
  if (listed === null) { cpSync(shared, target, { recursive: true }); return; }
  for (const file of ownFiles(shared)) {
    const relative = relativeOf(shared, file);
    if (!sharedCovers(listed, relative)) continue;
    mkdirSync(path.dirname(path.join(target, relative)), { recursive: true });
    cpSync(file, path.join(target, relative));
  }
}

// Writes a new package: task.toml, the sealed docker-compose.yaml, the input,
// tests/checks.json, the shared code and the skeleton tests/test.sh, with one
// gating check per THEN or AND line: then names the line, and expect starts as
// its text until the author makes it concrete.
function writePackage(directory, { task, input, declared, kit, traceInput }) {
  mkdirSync(path.join(directory, 'tests'), { recursive: true });
  mkdirSync(path.join(directory, 'environment'), { recursive: true });
  writeFileSync(path.join(directory, 'task.toml'), task, { flag: 'wx' });
  writeFileSync(path.join(directory, 'environment/docker-compose.yaml'), sealedCompose, { flag: 'wx' });
  writeFileSync(path.join(directory, 'instruction.md'), input, { flag: 'wx' });
  writeJSON(path.join(directory, 'tests/checks.json'), declared);
  writeShared(directory, kit);
  if (traceInput) writeTracePackage(directory, traceInput, declared.checks);
  writeFileSync(path.join(directory, 'tests/test.sh'), traceInput ? TRACE_ENTRY : testScript(declared.checks), { flag: 'wx' });
  chmodSync(path.join(directory, 'tests/test.sh'), 0o755);
}

function receiptSelection(receipts) {
  return record(receipts) && Object.entries(receipts).every(([service, fields]) =>
    /^[a-z0-9][a-z0-9-]*$/.test(service) && Array.isArray(fields) && fields.length
    && fields.every((field) => typeof field === 'string' && /^body(?:\.[^.*\s]+)+$/u.test(field)));
}

// A manual line can request scalar output fields of one recorded invocation.
// Keep in sync with manual_reply in the shipped verifier. Never select a whole
// dynamic object, a recorder field, or all replies of the program.
const REPLY_SELECTION_ERROR = 'manual reply needs {record: 1, fields: ["id", "items.name"]} with one positive record number and 1–64 distinct public JSON fields. Select only scalars or named columns, without wildcards or credentials.';
function replySelection(value) {
  if (!record(value) || Object.keys(value).length !== 2 || !Number.isInteger(value.record) || value.record < 1 || value.record > 9999
    || !Array.isArray(value.fields) || !value.fields.length || value.fields.length > 64) return false;
  const fields = new Set(value.fields);
  const privateKey = /(?:password|passwd|secret|authorization|credential|cookie|apikey|privatekey|accesskey|sessionid|token$|^key$|^stdin$|^stderr$|^stdout$)/i;
  return fields.size === value.fields.length && value.fields.every((field) => {
    if (typeof field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}(?:\.[a-zA-Z][a-zA-Z0-9_-]{0,63})?$/.test(field)) return false;
    const names = field.split('.');
    return !(names.length > 1 && fields.has(names[0])) && !names.some((name) => privateKey.test(name.replace(/[-_]/g, '')));
  });
}

// Enable display capture for new journeys in display-capable kits only.
// Existing packages and explicit opt-outs retain their original plan.
function desktopAvailable(kit) {
  try {
    const config = readJSON(path.join(kit, 'harness.json'));
    if (typeof config.desktop === 'boolean') return config.desktop;
    const dockerfile = readFileSync(path.join(kit, 'environment/Dockerfile'), 'utf8')
      .split('\n').filter((line) => !line.trimStart().startsWith('#')).join(' ');
    return /\bxvfb\b/i.test(dockerfile) && /\bffmpeg\b/i.test(dockerfile);
  } catch { return false; }
}

function journeyCaseProblem(value) {
  if (!record(value) || !['instruction', 'world', 'expected'].every((key) => nonempty(value[key]))) {
    return 'a shared case needs non-empty instruction, world and expected strings';
  }
  if (Object.keys(value).some((key) => !['instruction', 'world', 'expected', 'services', 'desktop', 'receipts', 'lookups', 'stages', 'web_replay', 'external_events', 'input_bindings'].includes(key))) return 'unknown shared case field';
  if (value.services !== undefined && !(Array.isArray(value.services) && value.services.every((name) => typeof name === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(name)))) return 'services lists stand-in service names';
  if (value.input_bindings !== undefined && (!Array.isArray(value.stages) || !Array.isArray(value.input_bindings) || !value.input_bindings.length)) return 'CLI bindings require stages and nonempty declarations';
  const pin = value.web_replay;
  if (pin !== undefined && (!value.services?.includes('web-replay') || !record(pin) || Object.keys(pin).length !== 2 ||
      !screenOrigin(pin.origin) || new URL(pin.origin).port || typeof pin.digest !== 'string' || !/^[0-9a-f]{64}$/.test(pin.digest))) {
    return 'web_replay needs the declared web-replay service, its HTTPS origin and an exact SHA-256 digest';
  }
  if (value.desktop !== undefined && typeof value.desktop !== 'boolean') return 'desktop is true or false';
  if (value.receipts !== undefined && !receiptSelection(value.receipts)) return 'receipts maps a service to named request body fields, for example ["body.text"].';
  return eventProblem(value.external_events, value.services) || lookupProblem(value);
}

function authoringSource(repo, name, draft) {
  const frozen = frozenSpec(repo, name);
  if (frozen.handoff) return { id: frozen.handoff.id, handoff: frozen.handoff.handoff, draft: false };
  if (!draft) throw specBlocked(frozen.gaps);
  const source = draftHandoff(repo, name, frozen);
  if (source) return source;
  const structural = frozen.gaps.filter((gap) => gap?.kind !== 'business' && gap?.code !== 'handoff_missing');
  throw specBlocked(structural.length ? structural : frozen.gaps, 'a Spec that validates');
}

function evidenceOf(item, index) {
  const given = Array.isArray(item.evidence) ? item.evidence[index] : null;
  const [evidence, ...fields] = nonempty(given) ? given.trim().split(/\s+/) : [];
  return evidence ? { evidence, ...(evidence === 'reply' && fields.length ? { reply_fields: fields } : {}) } : {};
}

// Resolve a journey check to the actual entry in checks.journey. A package
// generated before checks carried a scenario can still be read when the
// original generated cN agrees with both its intent and its frozen line.
export function journeyCheckOwner(handoff, checks) {
  const lines = new Map();
  const generated = new Map();
  const keyOf = (intent, text) => JSON.stringify([intent, thenKey(String(text))]);
  const entries = new Map((Array.isArray(checks.journey) ? checks.journey : []).filter(namedEntry).map((entry) => [scenarioKey(entry), entry]));
  // cN was assigned in frozen Spec order. The author may have reordered
  // journey or moved a check to manual since the package was generated.
  for (const scenario of handoff ? scenariosOf(handoff) : []) {
    const entry = entries.get(scenarioKey(scenario));
    for (const [index, text] of (scenario.then ?? []).entries()) {
      const key = keyOf(scenario.requirement, text);
      if (scenario.path !== 'branch' && evidenceOf(scenario, index).evidence !== HUMAN) {
        generated.set(`c${generated.size + 1}`, { key, entry });
      }
      if (!entry) continue;
      if (!lines.has(key)) lines.set(key, new Set());
      lines.get(key).add(entry);
    }
  }
  return (check, text) => {
    const key = keyOf(check.intent, text);
    const candidates = lines.get(key);
    if (!candidates) return null;
    if (check.scenario !== undefined) return [...candidates].find((entry) => entry.name === check.scenario) ?? null;
    if (candidates.size === 1) return candidates.values().next().value;
    const slot = generated.get(check.id);
    return slot?.key === key && slot.entry ? slot.entry : null;
  };
}

// Derive exactly the same THEN lines and manual review obligations for a
// design and a package. A design never supplies rules, verdicts or consent.
function journeyOutline(plan) {
  const walked = plan.filter((item) => item.path !== 'branch');
  const lines = walked.flatMap((item) => item.then.map((then, i) => ({
    requirement: item.requirement, scenario: item.name, then, ...evidenceOf(item, i),
  })));
  const scope = scopeReviewLines(lines);
  const checks = lines.flatMap(({ requirement, scenario, then, ...marks }, i) => marks.evidence === HUMAN ? []
    : [{ intent: requirement, ...(scope[i].scenario ? { scenario } : {}), then, expect: then, role: 'gating', ...marks }])
    .map((check, index) => ({ id: `c${index + 1}`, ...check }));
  return {
    journey: walked.map((item) => ({ requirement: item.requirement, name: item.name,
      manual: item.then.flatMap((line, index) => (evidenceOf(item, index).evidence === HUMAN ? [{ then: line, reason: HUMAN_REASON }] : [])) })),
    out_of_scope: plan.filter((item) => item.path === 'branch').map((item) => ({ requirement: item.requirement, name: item.name, reason: 'branch' })),
    checks,
  };
}

const scenarioDetails = ({ case: id, requirement, statement, name, given, when, then, evidence }) =>
  ({ id, requirement, statement, name, given, when, then, evidence });

const successPath = (walked, workflow) => ({
  ...(workflow ? { workflow } : {}),
  success_path: walked.map(scenarioDetails),
});

// Keep branches visible to the author without changing the journey, stage
// bindings, or the frozen list of checks. A branch may be the actual target.
function scenarioScope(plan) {
  const branches = plan.filter(s => s.path === 'branch').map(scenarioDetails);
  return { total: plan.length, success_path: plan.length - branches.length,
    branches: branches.length, branch_scenarios: branches };
}

function designNext(brief, name, draft) {
  const scope = brief.scenario_scope;
  const steps = [];
  if (scope.branches) {
    steps.push(`A journey covers ${scope.success_path} of ${scope.total} scenarios. Review the ${scope.branches} excluded branch ${scope.branches === 1 ? 'scenario' : 'scenarios'} in scenario_scope.branch_scenarios.`);
    if (scope.independent_command) {
      steps.push(`To test each scenario independently, run edd ${scope.independent_command.join(' ')} before creating a journey.`);
    }
    if (!scope.success_path) return steps.join(' ');
  }
  if (brief.workflow) steps.push('For mutually exclusive Workflow outcomes, use a scenario set per references/commands.md.');
  steps.push(`For a shared journey, write one case covering the success path. Run edd eval design ${name} --case-file case.json${draft ? ' --draft' : ''} --write.`);
  return steps.join(' ');
}

const journeyCheckFields = ['rule', 'recipe', 'evidence', 'reply_fields'];
const independentFormat = () => ({
  schema_version: '1.1', unsupported_check_fields: [...journeyCheckFields],
  guidance: 'After Spec export, run eval plan for the evidence_map and Task.md of each package. Read marked fields in your verifier. Leave 1.2-only fields out of tests/checks.json.',
});

function designOutline(plan, workflow) {
  return { ...successPath(plan.filter((item) => item.path !== 'branch'), workflow), ...journeyOutline(plan) };
}

// Workflow stages are business steps. Several can happen in one invocation,
// but each has its own trigger, dependencies and outcomes to account for.
function workflowStageProblem(handoff, journeyCase) {
  if (!handoff.workflow) return null;
  const scenarios = scenariosOf(handoff);
  const stages = journeyCase?.stages;
  if (!Array.isArray(stages) || stages.length !== handoff.workflow.stages.length) {
    return 'Bind every Workflow stage separately in stages, in the frozen order. Internal stages may share a caller record.';
  }
  for (const [i, stage] of handoff.workflow.stages.entries()) {
    const covers = stages[i]?.covers;
    const scenario = scenarios[i];
    if (scenario?.requirement !== stage.requirement || !Array.isArray(covers) || covers.length !== 1 || covers[0] !== scenario.case) {
      return `Workflow stage ${i + 1} [${stage.id}] must cover only ${scenario?.case} in the frozen order.`;
    }
  }
  return null;
}

// The editable journey and the stage bindings are independent projections.
// Validate both against the Spec so an edit to one cannot hide a lost step.
export function workflowPackageProblem(handoff, { id, directory, checks }) {
  if (!handoff.workflow) return null;
  if ((id !== JOURNEY && !checks?.scenario_set) || checks?.schema_version !== '1.2' || !record(checks.journey_case) ||
      !Array.isArray(checks.journey) || checks.scenario !== undefined) {
    return 'A Workflow needs one shared package in evals/journey with checks.json 1.2, journey and journey_case.';
  }
  const scenarios = scenariosOf(handoff);
  if (checks.journey.length !== scenarios.length || scenarios.some((s, i) => scenarioKey(checks.journey[i]) !== scenarioKey(s)) ||
      !Array.isArray(checks.out_of_scope) || checks.out_of_scope.length) {
    return 'The journey must list every Workflow stage in the frozen order, with no stages out of scope.';
  }
  // Harbor reads per-step instructions in place of the shared input. A
  // Workflow binds records within that one input, never a second script.
  if (packageSteps(directory).length) {
    return 'A Workflow uses one instruction.md. Keep all caller records in the shared case instead of separate Harbor steps.';
  }
  // A rule and its editable declaration may agree with one another while
  // both read a different field from the one the user specified.
  const byIntent = new Map(scenarios.map((s) => [s.requirement, s]));
  for (const check of Array.isArray(checks.checks) ? checks.checks : []) {
    if (check?.role !== 'gating') continue;
    const scenario = byIntent.get(check.intent);
    if (!scenario) continue; // Unknown intents are diagnosed by validation.
    const lines = Array.isArray(check.then_group) ? check.then_group : [check.then];
    for (const line of lines) {
      if (!nonempty(line)) continue;
      const at = scenario.then.findIndex((text) => thenKey(text) === thenKey(line));
      const { evidence, reply_fields: fields } = evidenceOf(scenario, at);
      if (!evidence) continue; // The author chooses the source of an unmarked outcome.
      if (evidence === HUMAN || check.evidence !== evidence) {
        return `Workflow ${check.intent} outcome ${at + 1} requires the frozen evidence source ${evidence}.`;
      }
      if (fields && (!Array.isArray(check.reply_fields) ||
          canonical([...check.reply_fields].sort()) !== canonical([...fields].sort()))) {
        return `Workflow ${check.intent} outcome ${at + 1} must retain the frozen reply fields: ${fields.join(', ')}.`;
      }
    }
  }
  return null;
}

const serviceTargets = (needs, service) => needs.filter((n) => n?.service === service && n.interface !== 'browser' &&
  !Object.hasOwn(n, 'origin') && (n.route || n.operation || n.collection));

const proposalField = (field) => typeof field === 'string' && REPLY_FIELD.test(field) &&
  field.split('.').every((part) => /^(?:[\p{L}_][\p{L}\p{M}\p{N}_-]*|\d+)$/u.test(part) &&
    !['__proto__', 'prototype', 'constructor'].includes(part));

// Suggestions remain separate from frozen markers and package checks. Read
// these again even for a saved design, as the author may have edited stages.
function evidenceProposals(handoff, journey, entries) {
  if (entries === undefined) return undefined;
  if (!Array.isArray(entries)) throw new Error('--case-file: evidence_proposals must be a list.');
  const walked = scenariosOf(handoff).filter((s) => s.path !== 'branch');
  const proposals = new Map();
  for (const [i, entry] of entries.entries()) {
    const label = `--case-file: evidence_proposals[${i}]`;
    if (!record(entry) || Object.keys(entry).some((key) => !['scenario', 'line', 'source', 'observe', 'reply_fields'].includes(key)) ||
        !nonempty(entry.scenario) || !Number.isSafeInteger(entry.line) || entry.line < 1 || !nonempty(entry.source) || !nonempty(entry.observe)) {
      throw new Error(`${label} needs scenario, a one-based line, source and an observation in observe.`);
    }
    const { scenario, line, source, reply_fields } = entry;
    if (reply_fields !== undefined && (source !== 'reply' || !Array.isArray(reply_fields) || !reply_fields.length ||
        !reply_fields.every(proposalField) || new Set(reply_fields).size !== reply_fields.length)) {
      throw new Error(`${label}.reply_fields requires source reply and distinct JSON field paths such as trains.0.id.`);
    }
    const key = `${scenario}:${line}`;
    const item = walked.find((s) => s.case === scenario);
    if (!item || line > item.then.length) throw new Error(`${label} must name a success scenario and one of its outcome lines.`);
    if (evidenceOf(item, line - 1).evidence) throw new Error(`${label} cannot replace the Spec's EVIDENCE.`);
    if (proposals.has(key)) throw new Error(`${label} duplicates a proposal for the same outcome.`);
    const stage = Array.isArray(journey.stages) && journey.stages.find((s) => Array.isArray(s?.covers) && s.covers.includes(scenario));
    if (!Array.isArray(stage?.needs)) throw new Error(`${label} requires a stage covering this scenario.`);
    if (source === 'desktop' && journey.desktop !== true) throw new Error(`${label} needs desktop recording.`);
    const needs = line - 1 >= item.constraintStart ? journey.stages.flatMap((s) => Array.isArray(s?.needs) ? s.needs : []).filter(record) : stage.needs;
    if (![HUMAN, 'desktop', 'reply', 'runner'].includes(source) && !serviceTargets(needs, source).length) {
      throw new Error(`${label} needs a service route, operation or collection on this stage.`);
    }
    proposals.set(key, entry);
  }
  return proposals;
}

// Each line indexes a THEN or AND within the named success scenario.
// Targets are declared places to look, never observations or rules. Derive
// them after stage validation on every design read, outside the saved outline
// that binds a v1 case to its Spec.
function evidencePlan(scenarios, stages, proposals) {
  const bindings = new Map(stages.flatMap((stage) => stage.covers.map((id) => [id, stage])));
  const allNeeds = stages.flatMap((stage) => stage.needs);
  const records = [...new Set(stages.map((stage) => stage.record).filter(Boolean))];
  return scenarios.flatMap((item) => {
    const { record, event, after, needs: local } = bindings.get(item.case);
    const binding = { scenario: item.case, ...(record ? { record } : { after }), ...(event ? { event } : {}) };
    return item.then.map((_, index) => {
      const proposal = proposals?.get(`${item.case}:${index + 1}`);
      const global = index >= item.constraintStart;
      const needs = global ? allNeeds : local;
      const scope = global ? { scenario: item.case, scope: 'workflow', records } : binding;
      const row = { ...scope, line: index + 1, ...(proposal ? { proposed: true, observe: proposal.observe } : {}) };
      const { evidence = proposal?.source, reply_fields = proposal?.reply_fields } = evidenceOf(item, index);
      if (!evidence) return { ...row, source: null, outstanding: 'source_rule_and_proof' };
      if (proposal?.source === 'desktop') return { ...row, source: evidence, desktop: true,
        targets: needs.filter((n) => n.interface === 'browser'), outstanding: 'manual_review' };
      if (proposal?.source === 'runner') return { ...row, source: evidence, outstanding: 'rule_and_proof' };
      if (evidence === HUMAN) {
        const manual = { ...row, source: HUMAN, outstanding: 'manual_review' };
        if (!browserEvidence(item.evidence?.[index])) return manual;
        const sites = item.evidence[index].split(' ').slice(2);
        return { ...manual, desktop: true, targets: needs.filter((n) => n.interface === 'browser' && sites.includes(n.service)) };
      }
      if (evidence === 'reply') return { ...row, source: evidence, reply_fields: reply_fields ?? [],
        outstanding: proposal && !reply_fields ? 'target_rule_and_proof' : 'rule_and_proof' };
      const targets = serviceTargets(needs, evidence);
      return { ...row, source: evidence, targets, outstanding: targets.length ? 'rule_and_proof' : 'target_rule_and_proof' };
    });
  });
}

function isDesign(value, name) {
  return value?.design_version === 1 && value.change === name && value.executable === false &&
    ['design', 'environment_pending'].includes(value.status) && /^sha256:[a-f0-9]{64}$/.test(value.spec) &&
    Number.isSafeInteger(value.records) && value.records > 0 && typeof value.draft === 'boolean' &&
    Array.isArray(value.journey_case?.stages) && value.journey_case.stages.length > 0 &&
    Array.isArray(value.environment?.gaps) && Array.isArray(value.dependencies) &&
    ['journey', 'success_path', 'checks', 'out_of_scope'].every((key) => Array.isArray(value[key])) &&
    !journeyCaseProblem(value.journey_case);
}

function loadJourneyCase(repo, name, caseFile, source, { design = false, value = readJSON(path.resolve(repo, caseFile)) } = {}) {
  let journeyCase = value;
  if (record(value) && 'design_version' in value) {
    if (!isDesign(value, name)) throw new Error('--case-file: expected a journey design for this change.');
    if (value.spec !== source.id) throw new Error('--case-file: this journey design belongs to a different Spec. Review the current success path and redesign the case.');
    const outline = designOutline(scenariosOf(source.handoff), source.handoff.workflow);
    if (Object.keys(outline).some((key) => canonical(outline[key]) !== canonical(value[key]))) {
      throw new Error('--case-file: the design checks or scenarios differ from the Spec.');
    }
    // The environment is rediscovered. In particular an old origin or its
    // supposed access status cannot grant a new package live access.
    if (Object.hasOwn(value.journey_case, 'input_bindings')) throw new Error('--case-file: keep input_bindings at the design root.');
    journeyCase = value.journey_case;
  } else if (record(value) && ('evidence_proposals' in value || 'input_bindings' in value)) {
    if (!design) throw new Error('--case-file: use eval design --write to keep evidence_proposals and input_bindings, then supply the saved design to eval new.');
    const { evidence_proposals, input_bindings, ...input } = value;
    journeyCase = input;
  }
  const error = journeyCaseProblem(journeyCase);
  if (error) throw new Error(`--case-file: ${error}`);
  const kit = kitDirectory(repo);
  if (journeyCase.desktop === undefined && desktopAvailable(kit)) journeyCase.desktop = true;
  const { form, problem } = instructionForm(kit);
  if (problem) throw new Error(problem);
  if (form && journeyCase.instruction.split('\n').some((line) => line.trim() && !form.test(line.trim()))) {
    throw new Error('The shared case instruction does not match the kit adapter instruction_line.');
  }
  if (journeyCase.external_events) {
    const { checks } = journeyOutline(scenariosOf(source.handoff));
    if (journeyCase.external_events.some((r) => !checks.some((c) => c.id === r.check))) {
      throw new Error('--case-file: external event needs a check on the selected success path.');
    }
  }
  const proposals = evidenceProposals(source.handoff, journeyCase, value.evidence_proposals);
  return { journeyCase, proposals, bindings: value.input_bindings };
}

function saveDesign(repo, name, result) {
  const directory = eddDirectory(repo, name);
  const file = localPath(repo, path.relative(repo, path.join(directory, 'design.json')));
  const info = lstatSync(file, { throwIfNoEntry: false });
  const text = JSON.stringify(result, null, 2) + '\n';
  mkdirSync(directory, { recursive: true });
  if (!info) writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
  else {
    let previous;
    if (info.isFile() && info.nlink === 1) {
      try { previous = readJSON(file); } catch { /* never replace unrelated files */ }
    }
    if (!isDesign(previous, name) || Object.keys(previous).some((key) => !Object.hasOwn(result, key))) {
      throw new Error('Refusing to replace an unrelated design.json. Keep it elsewhere before saving a design.');
    }
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
    try { renameSync(temporary, file); } finally { rmSync(temporary, { force: true }); }
  }
  return file;
}

function capabilityError(gaps) {
  const error = new Error('Cannot exercise the declared success path. Preserve the Spec and resolve the missing triggers or capabilities.');
  error.code = 'CAPABILITY_UNAVAILABLE';
  error.gaps = gaps.map(({ reason, ...facts }) => gapOf('capability_unavailable', 'kit', 'agent', 'technical', reason, facts));
  return error;
}

// Offline authoring only. Neither a design nor a missing page is a package,
// an execution preflight, or evidence that a candidate passed a check.
export function designJourney(repo, name, { caseFile, draft = false, write = false } = {}) {
  if (caseFile === undefined) {
    if (write) throw new Error('--write requires --case-file.');
    const brief = newEval(repo, name, { journey: true, caseBrief: true, draft });
    const gaps = [
      ...(brief.missing_browser_pages ?? []).map((item) => ({ ...item, reason: 'Missing browser page binding.' })),
      ...(brief.live_browser_pages ?? []).map((item) => ({ ...item, reason: 'Live browser access is unverified.' })),
    ];
    return { ...brief, change: name, executable: false, status: gaps.length ? 'environment_pending' : 'design',
      case_format: { ...brief.case_format,
        external_events: 'For an external change during one invocation, bind {id, when, action, delay_ms, observe, before, check}. Use dynamic response references. See references/external-events.md. Only the simulator performs the external action.',
        input_bindings: 'For a later JSON input, declare {record, path, field, type, from}. Use a typed path to a data value, and a prior independent {record, channel, source, action} or initial for an existing ID. A plan does not grant access or prove the value.',
        evidence_proposals: 'Optional list of {scenario, line, source, observe} for outcomes without Spec EVIDENCE. Count THEN and AND from 1 per scenario. Choose human, desktop, reply, runner or a service bound on that stage. Only reply can add reply_fields, e.g. ["trains.0.id"]. Describe the observation and any cross-check. Proposals remain pending review or proof.' },
      environment: { gaps },
      ...(brief.browser ? { browser: 'Bind each named site on its stage with interface browser, a concrete GET page route and desktop true. A missing page can stay pending in a design. Never infer live access.' } : {}),
      next: designNext(brief, name, draft) };
  }
  const source = authoringSource(repo, name, draft);
  const { journeyCase, proposals, bindings } = loadJourneyCase(repo, name, caseFile, source, { design: true });
  const plan = scenariosOf(source.handoff);
  const walked = plan.filter((s) => s.path !== 'branch');
  const { environment, gaps, records } = designStages(kitDirectory(repo), walked, journeyCase);
  const problem = workflowStageProblem(source.handoff, journeyCase);
  if (problem) gaps.push({ reason: problem });
  if (gaps.length) throw capabilityError(gaps);
  const live = new Set(liveBrowserNeeds(journeyCase).map(({ service, origin }) => `browser:${service} ${origin}`));
  const next = `Run edd eval environment ${name}${source.draft ? ' --draft' : ''}. Add --env docker or --env instabox only after the user selects a backend.`;
  const result = {
    design_version: 1, change: name, spec: source.id, draft: source.draft,
    status: environment.gaps.length ? 'environment_pending' : 'design', executable: false,
    journey_case: journeyCase, records, scenario_scope: scenarioScope(plan), ...designOutline(plan, source.handoff.workflow),
    input_bindings: bindings === undefined ? [] : bindings,
    input_plan: inputBindingPlan(journeyCase, bindings, records, environment.gaps),
    ...(proposals ? { evidence_proposals: [...proposals.values()] } : {}),
    evidence_plan: evidencePlan(walked, journeyCase.stages, proposals),
    dependencies: [
      ...(journeyCase.services ?? []).map((name) => ({ name, mode: name === 'web-replay' ? 'frozen' : 'simulated' })),
      ...[...live].map((name) => ({ name, mode: 'live', access: 'unverified',
        hosted: screenForKit(kitDirectory(repo), journeyCase) ? 'requires_session' : 'unsupported' })),
    ],
    environment,
    next: write ? next : `Save the design with --write. ${next}`,
  };
  return write ? { ...result, file: saveDesign(repo, name, result) } : result;
}

// One package per scenario of the Spec that has none yet, or, with journey,
// the journey package: one end-to-end package for the user's whole goal, in
// evals/journey, with every scenario of the Spec on its journey, in the
// Spec's order, and one gating check per THEN or AND line of each. The lead
// orders the journey as the user walks it and moves each branch scenario
// (a failure, an alternative path, error handling) and its checks to
// out_of_scope. When the Spec marks its scenarios, those marked PATH branch
// start out of scope, a line marked EVIDENCE human starts on its scenario's
// manual list, and each check carries its line's EVIDENCE (and, for reply,
// the reply fields it names as reply_fields). What an existing
// package owns is never rewritten, the shipped helper and the kit's shared
// verifier code included: `eval sync` brings those in line, and out_of_line
// names the packages where they differ. A folder whose checks.json names no
// scenario may be the package of a scenario of the requirement its name
// starts with, so no package is written for that requirement's scenarios;
// skipped lists them with the folders, and every other scenario gets its
// package. With draft, when the Spec validates but is not exported, the new
// packages are bound to the draft by the digest its export would have, and
// the draft is kept under spec-drafts/: such a package can be validated and
// proved, never confirmed, baselined or run, until `eval rebind` binds it to
// an export. When the Spec is exported, draft changes nothing.
// Use the frozen Spec here and in plan/validate. Deriving coverage from the
// submitted check list would let a missing or human-judged stage disappear.
function screenForKit(kit, journey) {
  if (!liveBrowserNeeds(journey).length) return null;
  try { return screenCompatible(readJSON(path.join(kit, 'harness.json')), journey); }
  catch { return null; }
}

function liveBrowserDependencies(kit, journey) {
  const needs = liveBrowserNeeds(journey);
  if (!needs.length) return [];
  let harness;
  try { harness = readJSON(path.join(kit, 'harness.json')); } catch { return null; }
  const sources = new Map();
  for (const { service, origin } of needs) {
    const source = liveBrowserSource(harness, service);
    if (!source || origin !== source.origin) return null;
    sources.set(service, { name: `browser:${service} ${origin}`, mode: 'live', access: source.access });
  }
  return [...sources.values()];
}

export function liveBrowserProblem(kit, checks) {
  const required = liveBrowserDependencies(kit, checks?.journey_case);
  const declared = Array.isArray(checks?.dependencies) ? checks.dependencies : [];
  // Compare both ways so dropping a stage cannot silently turn a live
  // dependency into a simulated page. Leave unrelated legacy entries alone.
  const bound = declared.filter((entry) => typeof entry?.name === 'string' && /^browser:[a-z0-9_-]+ https:\/\//.test(entry.name));
  if (!required || bound.length !== required.length || required.some((entry) => {
    const matching = bound.filter((d) => d?.name === entry.name);
    return matching.length !== 1 || canonical(matching[0]) !== canonical(entry);
  })) return 'The live browser dependencies must match the project source and read-only access declaration.';
  return null;
}

export function inspectStages(kit, handoff, journeyCase, cloud, requireKit = false) {
  const result = checkStages(kit, scenariosOf(handoff).filter((s) => s.path !== 'branch'), journeyCase, localCatalog(kit, { hashes: cloud?.status === 'available' }), cloud, requireKit);
  const problem = workflowStageProblem(handoff, journeyCase);
  if (problem) {
    result.gaps.push({ reason: problem });
    result.status = result.local.status = 'blocked';
    if (result.cloud?.status === 'checked') result.cloud.status = 'blocked';
  }
  if (journeyCase.services?.includes('web-replay') && !journeyCase.web_replay) {
    result.status = 'blocked';
    result.gaps.push({ service: 'web-replay', reason: 'Pin the approved origin and digest in the shared case web_replay field before creating a package.' });
  }
  return result;
}

// Advice for both agents, not extra business requirements or scoring rules.
export const replyEvidenceReview = 'For handoffs, distinguish the recommendation, user decision, attempted action and final effect. Try a valid recommendation followed by deferral. If user-facing advice matters, keep the structured value correct and contradict it in the prose, then reverse the mismatch. Use a judge or human review for free-text meaning.';
export const evidenceReview = 'For each THEN, try both a violation the check might miss and a compliant variant it might reject. Where relevant, pair a correct action with an extra effect or recipient, change the rest of a required full payload, or reverse the required order. Use observed events for timing, not an exit code. ' + replyEvidenceReview + ' Keep unrelated constraints out of the gate.';

const journeyDependencies = (kit, journeyCase) => [...liveBrowserDependencies(kit, journeyCase),
          ...(journeyCase?.web_replay ? [{ name: 'web-replay', mode: 'frozen',
            access: { via: 'recorded', side_effects: 'none' },
            stand_in: `Read-only snapshot of ${journeyCase.web_replay.origin} at SHA-256 ${journeyCase.web_replay.digest}.` }] : [])];

// Keep one immutable Spec and separate caller inputs, worlds, and gating rules.
// Stage the entire set alongside evals/ so a bad later case cannot leave a
// partial set. Do not repurpose an existing journey or replace a design.
function newScenarioSet(repo, name, options, source, matrix, prepared) {
  if (!source.handoff.workflow || matrix.spec !== source.id || matrix.scenario_version !== 1 || !Array.isArray(matrix.scenarios)) {
    throw new Error('A scenario set requires scenario_version 1 and the current Workflow Spec digest.');
  }
  const rows = matrix.scenarios.map((row) => ({ id: row?.id, trigger: row?.trigger, outcomes: row?.outcomes }));
  const views = scenarioViews(source.handoff, rows);
  const kit = kitDirectory(repo);
  const base = eddDirectory(repo, name);
  const root = path.join(base, 'evals');
  const cloud = options.cloud ? cloudCatalog() : null;
  const cases = matrix.scenarios.map(({ id, case_file }) => {
    if (!nonempty(case_file)) throw new Error(`Missing case_file for ${id}.`);
    const handoff = views.get(id);
    const { journeyCase, bindings, proposals } = loadJourneyCase(repo, name, case_file, { ...source, handoff }, { design: true });
    if (proposals?.size) throw new Error('Keep unresolved evidence proposals in design, not in an executable scenario set.');
    if (bindings?.length && !journeyCase.desktop) journeyCase.input_bindings = bindings;
    const preflight = inspectStages(kit, handoff, journeyCase, cloud);
    if (bindings !== undefined) inputBindingPlan(journeyCase, bindings, preflight.records, preflight.gaps);
    const { checks, ...outline } = journeyOutline(scenariosOf(handoff));
    return { id: `journey-${id}`, journeyCase, preflight, checks, outline };
  });
  checkScenarioInputs(cases.map(({ journeyCase }) => journeyCase));
  const gaps = cases.flatMap(({ id, preflight }) => [...preflight.gaps, ...(cloud ? preflight.cloud : preflight.local).gaps]
    .map((gap) => ({ ...gap, case: id })));
  const ok = !gaps.length && cases.every(({ preflight: p }) => p.status === 'checked' && (cloud ? p.cloud : p.local).status === 'checked');
  const preflight = { status: ok ? 'checked' : 'blocked', gaps, [cloud ? 'cloud' : 'local']: { status: ok ? 'checked' : 'blocked' },
    cases: cases.map(({ id, preflight }) => ({ id, ...preflight })) };
  const result = { change: name, draft: source.draft, spec: source.id, scenarios: rows, preflight };
  if (options.preflight) return result;
  if (!ok) throw capabilityError(gaps.length ? gaps : [{ reason: 'Scenario backend unavailable.' }]);
  if (existsSync(root)) throw new Error('Preserve existing evals. Create a scenario set only in a fresh evals directory.');
  mkdirSync(base, { recursive: true });
  const pending = mkdtempSync(path.join(base, '.scenarios-'));
  try {
    for (const { id, journeyCase, checks, outline } of cases) {
      const directory = path.join(pending, id);
      writePackage(directory, { task: taskToml(name, id, `Workflow scenario: ${id}`), kit,
        input: journeyCase.instruction.trim() + '\n', declared: {
          schema_version: '1.2', status: 'confirmed', behavior_evidence: true, capability_version: 1,
          journey_case: { lookups: [], ...journeyCase }, scenario_set: rows,
          spec_ref: { id: name, sha256: source.id, ...(source.draft ? { draft: true } : {}) },
          ...outline, checks, fixtures: [], dependencies: journeyDependencies(kit, journeyCase),
        } });
      bindRuntime(repo, directory, prepared);
    }
    if (source.draft && !existsSync(draftFile(repo, name, source.id))) writeJSON(draftFile(repo, name, source.id), source.handoff);
    mkdirSync(kit, { recursive: true });
    if (!existsSync(path.join(kit, 'PROJECT.md'))) writeFileSync(path.join(kit, 'PROJECT.md'), projectNotes, { flag: 'wx' });
    renameSync(pending, root);
  } finally { rmSync(pending, { recursive: true, force: true }); }
  return { ...result, directory: root, kit, created: cases.map(({ id }) => id), kept: [], skipped: [], warnings: [] };
}

export function newEval(repo, name, options = {}) {
  if (options.preflight && !options.caseFile && !options.caseBrief) throw new Error('--preflight requires --journey with --case-brief or --case-file.');
  if (options.cloud && !options.caseFile && !options.caseBrief) throw new Error('--cloud requires --case-brief or --case-file.');
  const traceInput = options.traceInput;
  const journey = options.journey === true;
  if (traceInput !== undefined && !validTracePath(traceInput)) {
    throw new Error('--trace-input requires an absolute normalized container file path for trusted evidence, outside the agent and verifier log directories.');
  }
  if (traceInput !== undefined && journey) throw new Error('--trace-input writes one trace package per scenario, and --journey one package for the whole journey: give one of them.');
  if (options.caseFile !== undefined && !journey) throw new Error('--case-file requires --journey.');
  const source = authoringSource(repo, name, options.draft === true);
  const { workflow } = source.handoff;
  if (workflow && (!journey || (!options.caseBrief && !options.caseFile))) {
    throw new Error('A Workflow needs one shared journey. Use --journey --case-brief to inspect it, then --journey --case-file to bind every stage.');
  }
  const input = options.caseFile === undefined ? null : readJSON(path.resolve(repo, options.caseFile));
  const matrix = input?.scenario_version !== undefined;
  if (matrix && options.caseBrief) throw new Error('Choose the scenario set or --case-brief.');
  const { journeyCase, proposals, bindings } = options.caseFile === undefined || matrix ? {} : loadJourneyCase(repo, name, options.caseFile, source, { value: input });
  const warnings = [];
  if (proposals?.size) warnings.push('Evidence proposals remain in design.json. Review them separately when authoring package rules and manual checks.');
  if (requiresBrowser(source.handoff) && !options.caseBrief && !matrix && !journeyCase) {
    throw new Error('A browser observation requires a shared journey with bound page routes. Use --journey --case-file.');
  }
  const prepared = changeRuntime(repo, name);
  const first = !source.draft && !traceInput && !readCases(path.join(eddDirectory(repo, name), 'evals')).length;
  if (first && !prepared && requiresPreparation(repo, name)) {
    throw runtimeProblem('runtime_missing', `Run prepare ${name} before writing the first application eval.`);
  }
  const verification = first && prepared?.verifyBeforeAuthoring ? verificationStatus(repo, name, source.id, prepared, undefined, options.cloud ? 'instabox' : changeEnvironment(repo, name)) : null;
  if (verification && !['verified', 'deferred'].includes(verification.status)) {
    throw runtimeProblem('runtime_verification_required', `Runtime verification is ${verification.status}. Before authoring, run verify ${name} --input FILE using the selected environment. For Genesis Cloud, add --env instabox --authorize-upload only after upload approval; local Docker is opt-in.`);
  }
  const standins = (first || options.caseBrief || prepared?.runtime.services?.length) ? checkKitRuntime(repo, prepared) : null;
  if (matrix) return newScenarioSet(repo, name, options, source, input, prepared);
  const launch = prepared ? { runtime: prepared.runtime, runtime_digest: prepared.digest, runtime_file: prepared.file, ...(verification ? { verification } : {}) } : {};
  if (options.caseBrief) {
    if (!journey || journeyCase) throw new Error('--case-brief requires --journey without --case-file.');
    const kit = kitDirectory(repo);
    const contract = path.join(repo, 'runtime-contract.md');
    const harness = path.join(kit, 'harness.json');
    const selected = standins?.map(({ name }) => name);
    const local = localCatalog(kit, { hashes: false });
    const settings = existsSync(harness) ? readJSON(harness) : null;
    // Project only checked origins below. Malformed entries may contain raw
    // login material. Do not echo them, even as part of the harness.
    const publicSettings = record(settings) ? { ...settings } : settings;
    if (record(publicSettings)) delete publicSettings.live_browser;
    const services = Object.keys(local.services).filter((key) => local.services[key].kind === 'kit');
    const all = scenariosOf(source.handoff);
    const pathItems = all.filter((item) => item.path !== 'branch');
    const scope = scenarioScope(all);
    if (!workflow && !requiresBrowser(source.handoff) && !existsSync(path.join(eddDirectory(repo, name), 'evals', JOURNEY))) {
      scope.independent_command = ['eval', 'new', name, ...(source.draft ? ['--draft'] : [])];
    }
    const pages = pathItems.flatMap((item) => (item.evidence ?? []).filter(browserEvidence)
      .flatMap((mark) => mark.split(' ').slice(2).map((service) => ({ scenario: item.case, service }))));
    const connectedOrigin = screenServices(settings, pages.map(({ service }) => service));
    const missingPages = pages.filter(({ service }) => record(settings?.live_browser) && Object.hasOwn(settings.live_browser, service)
          ? !liveBrowserSource(settings, service) : !local.services[service]?.browser_routes?.length);
    // No remote API can supply a missing client browser binding. A strict
    // brief can stop before cloud discovery or any large authoring output.
    if (options.preflight && missingPages.length) {
      const error = new Error('Required browser pages are unavailable. Resolve the project bindings before writing the case. API calls cannot replace recorded visits.');
      error.code = 'CAPABILITY_UNAVAILABLE';
      error.gaps = missingPages.map((facts) => gapOf('capability_unavailable', 'kit', 'agent', 'technical',
        'Missing browser page. Provide a compatible page or an authorized read-only browser origin for this scenario.', facts));
      throw error;
    }
    return {
      spec: source.id, scenario_scope: scope, ...launch, ...successPath(pathItems, workflow),
      ...(selected?.length ? { catalog: mockCatalog(selected), environment_catalog: catalogBrief(local, options.cloud ? cloudCatalog() : null) }
        : { catalog: catalogBrief(local, options.cloud ? cloudCatalog() : null) }),
      desktop_default: desktopAvailable(kit),
      ...(pages.length ? {
        browser: 'Bind each named service on its stage with interface browser, a concrete GET page route, and desktop true. Resolve missing pages before writing a case.',
        missing_browser_pages: missingPages,
        live_browser_pages: pages.filter(({ service }) => liveBrowserSource(settings, service))
          .map(({ scenario, service }) => ({ scenario, service, origin: settings.live_browser[service].origin,
            access: 'unverified', hosted: connectedOrigin ? 'requires_session' : 'unsupported' })),
      } : {}),
      adapter_events: adapterEvents(kit, settings),
      launch: existsSync(contract) ? readFileSync(contract, 'utf8') : null,
      harness: publicSettings,
      services: selected ?? services,
      lookup_contract: 'Bind a public GET or POST request for each source read. Use service, method, target (path with real filters), optional body, record (1-based invocation) and returns (optional flat partial rows such as [{"id":"B4"}], no envelope, omit for rows already required by read rules). Never include secrets.',
      hosted_conflicts: hostedCompatibility(kit, services),
      authoring: { evidence_review: evidenceReview, python_path: path.join(ROOT, 'skills/write-eval/scripts'),
        example: 'from authoring import case, stage, lookup, save_part; src=("books","GET /books"); save_part("case.json",case([{"action":"find"}],"B4 in catalog","return B4",[stage(1,["find-s1"],[src])],lookups=[lookup(1,*src,{"q":"blue"})]))',
        scope: 'For JSON lines, pass ordinary objects as records. Reuse (service, route) pairs. stage accepts event= and handoff=. lookup takes unencoded query fields, body= and returns=. Explicitly bind manual services to a stage. case accepts desktop= and receipts=.' },
      ...(workflow ? { scenario_set: 'For incompatible outcomes use --journey --case-file scenarios.json --preflight with scenario_version: 1, spec and scenarios: [{id,trigger,outcomes,case_file}]. Cover every EXPECTED bullet (one-based by stage), include prerequisite stages and keep constraints in every case.' } : {}),
      case_format: { instruction: 'exact caller input', world: 'shared records and links', expected: 'observable end result',
        stages: (workflow ? 'For each Workflow stage in order, cover exactly its one success_path id, matched by requirement. Internal stages may share a record. Carry each produced value to its uses and enforce constraints throughout the journey. ' : 'Cover every success_path id once. ') +
          'Bind each stage to {covers:[id], record:1, needs:[{service,route,evidence}]} or use after:1 and event:{service,name} instead of record for a required provider callback. For a listed adapter_events callback, use record plus event on the actual JSON invocation containing its $event selector. A distinct worker call uses a following record. If the selected content must be sent exactly once to a known recipient on a dedicated route, set handoff.required to true and bind its where and equals fields per references/callbacks.md.' },
    };
  }
  let preflight;
  if (journeyCase) {
    if (Array.isArray(bindings) && bindings.length && journeyCase.desktop !== true) journeyCase.input_bindings = bindings;
    const legacy = !workflow && existsSync(path.join(eddDirectory(repo, name), 'evals', JOURNEY, 'tests/checks.json')) &&
      !journeyCase.stages && !options.preflight && !options.cloud && !requiresBrowser(source.handoff);
    if (legacy) warnings.push('Existing case without stage bindings. Its capabilities remain unassessed.');
    else {
      preflight = inspectStages(kitDirectory(repo), source.handoff, journeyCase, options.cloud ? cloudCatalog() : null);
      if (bindings !== undefined && !preflight.gaps.some((gap) => !gap.slot)) {
        inputBindingPlan(journeyCase, bindings, preflight.records, preflight.gaps);
      }
      if (options.preflight) return { change: name, spec: source.id, preflight };
      if (preflight.gaps.length) throw capabilityError(preflight.gaps);
      if (preflight.live_browser) warnings.push(preflight.live_browser.hosted === 'requires_session'
        ? 'The private browser requires an approved test account, an enabled runner and explicit authorization for this run.'
        : 'Live page access and prerequisites are unverified. Generated Compose stays sealed. The hosted runner cannot reach these pages.');
      if (preflight.local.gaps.length) warnings.push('Local execution needs unavailable provider implementations. See preflight.local. Do not report a local proof as a real run.');
      if (preflight.cloud && preflight.cloud.status !== 'checked') warnings.push('Cloud preflight: ' + preflight.cloud.status + '. Inspect preflight.cloud before offering a hosted run. Check local suitability independently.');
    }
  }
  if (options.draft === true && !source.draft) warnings.push('The Spec is exported as it is, so the new packages are bound to that export, not to a draft.');
  const root = path.join(eddDirectory(repo, name), 'evals');
  if (workflow && readCases(root).some((item) => item.checks?.scenario_set)) throw new Error('Preserve the existing Workflow scenario set.');
  if (workflow) for (const item of readCases(root)) {
    const problem = workflowPackageProblem(source.handoff, item) || workflowStageProblem(source.handoff, item.checks.journey_case);
    if (problem) throw new Error(`${item.id}: ${problem}`);
    if (item.checks.spec_ref?.sha256 !== source.id) throw new Error(`${item.id}: Stale Workflow. Rebind or regenerate the package before reuse.`);
  }
  const unnamed = unnamedPackages(repo, name);
  // The folders whose checks.json names no scenario, by the requirement their name starts with.
  const unclaimed = new Map();
  for (const id of unnamed) {
    const stem = id.match(/^(.*)-s\d+$/)?.[1];
    if (stem) unclaimed.set(stem, [...(unclaimed.get(stem) ?? []), id]);
  }
  const plan = packagesOf(root, source.handoff);
  const kit = kitDirectory(repo);
  mkdirSync(kit, { recursive: true });
  if (!existsSync(path.join(kit, 'PROJECT.md'))) writeFileSync(path.join(kit, 'PROJECT.md'), projectNotes);
  const created = [];
  const kept = new Set();
  const skipped = [];
  // A journey package records no scenario digest: the lead edits its journey.
  const specRef = (scenarioSha) => ({ id: name, sha256: source.id, ...(source.draft ? { draft: true } : {}), ...(scenarioSha ? { scenario_sha256: scenarioSha } : {}) });
  const requirementOf = (item) => ({ id: item.requirement, name: item.requirement_name, statement: item.statement });
  // The Spec's markers: a scenario marked PATH branch is out of the journey's
  // scope, a line marked EVIDENCE human is the user's, and any other EVIDENCE
  // is where a line's check reads: reply with the paths of the reply's fields
  // that show the result keeps them as reply_fields. Without markers every
  // scenario is walked.
  const marked = plan.some((item) => item.path !== undefined || Array.isArray(item.evidence));
  const walked = plan.filter((item) => item.path !== 'branch');
  if (journey && existsSync(path.join(root, JOURNEY))) {
    const existing = journeyCase && readJSON(path.join(root, JOURNEY, 'tests/checks.json')).journey_case;
    if (journeyCase && canonical(existing ?? null) !== canonical(existing?.lookups ? { lookups: [], ...journeyCase } : journeyCase)) {
      throw new Error('The existing journey has a different case. Review its tests/checks.json before changing the case.');
    }
    kept.add(JOURNEY);
  } else if (journey) {
    const { checks, ...outline } = journeyOutline(plan);
    writePackage(path.join(root, JOURNEY), {
      task: taskToml(name, JOURNEY, `The user's journey: ${walked.map((item) => `${item.requirement} ${item.name}`).join('; ')}`),
      input: journeyCase ? journeyCase.instruction.trim() + '\n' : journeyInstruction(walked), kit,
      declared: {
        schema_version: '1.2', status: 'confirmed', behavior_evidence: true, ...(journeyCase ? { capability_version: 1, journey_case: { lookups: [], ...journeyCase } } : {}),
        spec_ref: specRef(null),
        ...outline,
        dependencies: journeyDependencies(kit, journeyCase),
        checks,
        fixtures: [],
      },
    });
    created.push(JOURNEY);
  } else {
    for (const scenario of plan) {
      if (scenario.packages.length) { scenario.packages.forEach((id) => kept.add(id)); continue; }
      // A journey folder that names no scenario may hold any of them.
      const folders = [...(unnamed.includes(JOURNEY) ? [JOURNEY] : []), ...(unclaimed.get(stemOf(scenario.requirement)) ?? [])];
      if (folders.length) { skipped.push({ requirement: scenario.requirement, name: scenario.name, folders }); continue; }
      const item = { ...scenario, case: freeCase(root, scenario.case) };
      writePackage(path.join(root, item.case), {
        task: taskToml(name, item.case, `${item.requirement} ${item.requirement_name}: ${item.name}`),
        input: traceInput ? `${item.when.join('\n')}\n` : instruction(item), kit, traceInput,
        declared: {
          schema_version: '1.1', status: 'confirmed',
          spec_ref: specRef(scenarioDigest(requirementOf(item), item)),
          scenario: { requirement: item.requirement, name: item.name, manual: [] },
          dependencies: [],
          checks: item.then.map((line, index) => ({ id: `c${index + 1}`, intent: item.requirement, then: line, expect: line, role: 'gating' })),
          fixtures: [],
        },
      });
      created.push(item.case);
    }
  }
  for (const id of created) bindRuntime(repo, path.join(root, id), prepared);
  if (source.draft && created.length && !existsSync(draftFile(repo, name, source.id))) writeJSON(draftFile(repo, name, source.id), source.handoff);
  const outOfLine = [...new Set(sharedCodeMismatches(repo, name, [...kept]).map((entry) => entry.case).filter(Boolean))];
  const ignored = ignoredArtifacts(repo, name).warning;
  if (ignored) warnings.push(ignored);
  // What the Spec's markers leave to the lead: scenarios without PATH, and
  // lines on the journey without EVIDENCE.
  const pathless = plan.filter((item) => item.path === undefined).length;
  const unsourced = walked.reduce((count, item) => count + item.then.filter((line, index) => !evidenceOf(item, index).evidence).length, 0);
  return {
    ...(preflight ? { preflight } : {}),
    change: name, spec: source.id, ...launch, draft: source.draft, directory: root, kit, created, kept: [...kept], skipped, unreadable: unnamed, out_of_line: outOfLine, warnings,
    ...(!journey && created.length ? { package_format: independentFormat() } : {}),
    note: workflow
      ? 'Keep every Workflow stage in order in this shared journey. The final scenario also carries the constraints that apply across the whole run. Verify each trigger and the transfer of each required value between stages.'
      : journey && marked
      ? `${created.length ? 'The journey package' : 'The journey package is there already and was not rewritten. It'} follows the Spec's markers: the scenarios marked PATH success or not marked are on its journey, in the Spec's order, and those marked branch are out_of_scope with reason branch. Each THEN or AND line on the journey has a gating check carrying the Spec's EVIDENCE as evidence (the reply fields an EVIDENCE reply names as reply_fields, which its reply rule reads besides exit_status and signal), but a line marked human, which its scenario's manual lists for the user.${pathless || unsourced ? ` The Spec leaves ${[pathless ? `${pathless} scenario${pathless === 1 ? '' : 's'} without PATH` : '', unsourced ? `${unsourced} line${unsourced === 1 ? '' : 's'} without EVIDENCE` : ''].filter(Boolean).join(' and ')} for the lead to decide: a branch scenario moves with its checks to out_of_scope, and a line only a person can judge moves to its scenario's manual list.` : ''} Its environment/docker-compose.yaml gives main network_mode: none, so it is sealed.${source.draft ? ' It is bound to the Spec draft: it can be validated and proved, and nothing confirms, baselines or runs it until it is bound to an export.' : ''}`
      : journey
      ? `${created.length ? 'The journey package' : 'The journey package is there already and was not rewritten. It'} lists every scenario of the Spec on its journey, in the Spec's order, with one gating check per THEN or AND line of each, whose then names the line and whose expect starts as its text. Order journey as the user walks the goal, each requirement's success path, and move every branch scenario (a failure, an alternative path, error handling) with its checks to out_of_scope with reason branch: those are neither packaged nor reported as gaps. Its environment/docker-compose.yaml gives main network_mode: none, so it is sealed.${source.draft ? ' It is bound to the Spec draft: it can be validated and proved, and nothing confirms, baselines or runs it until it is bound to an export.' : ''}`
      : traceInput
      ? `Read each created package's tests/assess.py for its Spec check IDs and requirements. Implement evaluate(trace) there, returning {check_id: ("pass" | "fail" | "unknown", evidence_string)}. The caller supplies read-only JSON at ${traceInput}. The assigned environment, input reader, verdicts and output formats are generated. An agent adapter is separate from trace grading.`
      : `Each new package has one gating check per THEN or AND line, whose then names the line and whose expect starts as its text. Its environment/docker-compose.yaml gives main network_mode: none, so it is sealed, and its environment is finished once environment/Dockerfile or a build for main is added. No Task.md is written.${source.draft ? ' The new packages are bound to the Spec draft: they can be validated and proved, and nothing confirms, baselines or runs them until they are bound to an export.' : ''}`,
    suggestion: { command: ['eval', 'validate', name, '--repo', repo], why: 'lists what each package still needs before it can run' },
  };
}

export function readCases(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name)).map((entry) => {
      const directory = path.join(root, entry.name);
      let checks = null;
      let unreadable;
      try { checks = readJSON(path.join(directory, 'tests/checks.json')); } catch (cause) { unreadable = cause.message; }
      return { id: entry.name, directory, checks, unreadable };
    });
}

// Whether the kit holds the shipped stand-in server: once it has a stand-in
// config under standins/, or a copy of the server already.
const kitStandins = (kit) => existsSync(path.join(kit, STANDIN_SERVER)) || ownFiles(path.join(kit, 'standins')).some((file) => file.endsWith('.json'));

// Where the code a package shares with every other one differs from the
// shipped copies: tests/genesis.sh against the helper this release ships,
// tests/checks.py, in a package of checks.json 1.2, against the check
// library it ships, tests/shared/ against the kit's verifier/ folder, or
// against the modules of it the package lists in shared (sharedOf), and any
// genesis.sh, shared/ or such checks.py under a step's tests/, which Harbor
// lays over tests/ for that step. [{ case, file, expected, actual }]: file
// relative to the package, expected and actual its digests, null where there
// should be no file or is none. The kit's copy of the shipped stand-in
// server, which every package's stand-ins run, comes first when it differs,
// with case null and file its path in the project. Read-only.
export function sharedCodeMismatches(repo, name, ids) {
  const root = path.join(eddDirectory(repo, name), 'evals');
  const verifier = path.join(kitDirectory(repo), 'verifier');
  const read = (file) => { try { return digest(readFileSync(file)); } catch { return null; } };
  const byFile = (directory) => Object.fromEntries(ownFiles(directory).map((file) => [relativeOf(directory, file), read(file)]));
  const shipped = digest(HELPER);
  const kit = byFile(verifier);
  const found = [];
  if (kitStandins(kitDirectory(repo))) {
    const expected = digest(standinServer());
    const actual = read(path.join(kitDirectory(repo), STANDIN_SERVER));
    if (actual !== expected) found.push({ case: null, file: STANDIN_SHOWN, expected, actual });
  }
  for (const id of ids ?? []) {
    const directory = path.join(root, id);
    const helper = read(path.join(directory, 'tests/genesis.sh'));
    if (helper !== shipped) found.push({ case: id, file: 'tests/genesis.sh', expected: shipped, actual: helper });
    const ships = shipsChecks(directory);
    if (ships) {
      const expected = digest(checksHelper(directory));
      const actual = read(path.join(directory, CHECKS_HELPER));
      if (actual !== expected) found.push({ case: id, file: CHECKS_HELPER, expected, actual });
    }
    if (tracePackage(directory)) {
      const expected = digest(traceHelper());
      const actual = read(path.join(directory, TRACE_HELPER));
      if (actual !== expected) found.push({ case: id, file: TRACE_HELPER, expected, actual });
      const entry = read(path.join(directory, 'tests/test.sh'));
      const launcher = digest(TRACE_ENTRY);
      if (entry !== launcher) found.push({ case: id, file: 'tests/test.sh', expected: launcher, actual: entry });
    }
    const own = byFile(path.join(directory, 'tests/shared'));
    const listed = sharedIn(directory);
    const wanted = listed === null ? kit : Object.fromEntries(Object.entries(kit).filter(([file]) => sharedCovers(listed, file)));
    for (const file of [...new Set([...Object.keys(wanted), ...Object.keys(own)])].sort()) {
      if (wanted[file] !== own[file]) found.push({ case: id, file: `tests/shared/${file}`, expected: wanted[file] ?? null, actual: own[file] ?? null });
    }
    for (const step of stepFolders(directory)) {
      const tests = path.join(directory, 'steps', step, 'tests');
      for (const file of ownFiles(tests)) {
        const relative = relativeOf(tests, file);
        if (relative === 'genesis.sh' || relative.startsWith('shared/') || (ships && relative === 'checks.py')) {
          found.push({ case: id, file: `steps/${step}/tests/${relative}`, expected: null, actual: read(file) });
        }
      }
    }
  }
  return found;
}

// The files of the kit's verifier/ a package's tests use that its shared list
// leaves out: those its files under tests/ and each step's tests/ (but
// shared/ and fixtures/) name by a path under shared/, or import as a Python
// module, and those the listed modules import in turn. files are the
// verifier's files by their path there. Only a hint: a name inside a string
// can match too. [] when nothing is left out.
function unlistedShared(directory, verifier, files, listed) {
  const own = executed(directory, 'Task.md').map((file) => relativeOf(directory, file))
    .filter((relative) => /^(?:steps\/[^/]+\/)?tests\//.test(relative) && !/^(?:steps\/[^/]+\/)?tests\/(?:shared|fixtures)\//.test(relative))
    .map((relative) => path.join(directory, relative));
  // The verifier's files under a path, and those a Python module name names.
  const under = (relative) => files.filter((file) => file === relative || file.startsWith(`${relative}/`));
  const moduleFiles = (name) => [...under(`${name}.py`), ...under(name)];
  // A module imported by its own name, as from tests/shared/ on the path, is
  // matched by its first part. One imported through the shared package, as
  // from tests/ (`from shared import x`, `import shared.x`, `from shared.x
  // import y`), is matched by the rest of its name, the longest part of it
  // that names a file or a folder of the verifier.
  const importedFiles = (name) => {
    const parts = name.split('.');
    if (parts[0] !== 'shared') return moduleFiles(parts[0]);
    for (let count = parts.length - 1; count > 0; count -= 1) {
      const found = moduleFiles(parts.slice(1, count + 1).join('/'));
      if (found.length) return found;
    }
    return [];
  };
  const found = new Set();
  const seen = new Set();
  const queue = [...own, ...files.filter((file) => sharedCovers(listed, file)).map((file) => path.join(verifier, file))];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const used = [...[...text.matchAll(/(?:^|[^A-Za-z0-9_.-])shared\/([A-Za-z0-9_.\-/]+)/g)].flatMap((match) => under(match[1].replace(/\/+$/, ''))),
      ...(file.endsWith('.py') ? importsOf(text).flatMap(importedFiles) : [])];
    for (const relative of used) {
      if (sharedCovers(listed, relative)) continue;
      if (!found.has(relative)) queue.push(path.join(verifier, relative));
      found.add(relative);
    }
  }
  return [...found].filter((file) => !file.split('/').includes('__pycache__')).sort();
}

// The kit's stand-in config of each service, read once: { config, fields }
// or { problem }. fields are the field names the stand-in shows
// (serviceFields), with those of the package's seed data when directory, the
// package's folder, is given.
function standinReader(kit, directory = null) {
  const found = new Map();
  return (service) => {
    if (!found.has(service)) {
      const file = path.join(kit, 'standins', `${service}.json`);
      const shown = `.genesis/edd/harness/standins/${service}.json`;
      let entry;
      try { entry = { config: readJSON(file) }; } catch (error) {
        entry = { problem: isFile(file) ? `the kit's stand-in config of ${service}, ${shown}, cannot be read (${error.message})`
          : `${service} has no stand-in config in the kit (${shown}): a rule reads the ledger of a stand-in the kit configures` };
      }
      if (record(entry.config)) {
        let seed = null;
        try { seed = directory ? readJSON(path.join(directory, SEEDS, `${service}.json`)) : null; } catch { /* no seed data */ }
        entry.fields = serviceFields([entry.config, ...(record(seed) ? [seed] : [])]);
      }
      found.set(service, entry);
    }
    return found.get(service);
  };
}

// A recipe: a check names an operation of a kit stand-in config instead of
// writing its rule, {"op": "<service>.<operation>", "args": {...}}. The
// operation gives its params, each with what it is ("(optional)", or
// "(optional; ...)", in one that may be left out), the rule that covers every form the protocol
// allows for its effect, and one request a correct program sends, both with
// {param} placeholders.
const RECIPE_OP = /^([a-z0-9][a-z0-9_-]*)\.([A-Za-z0-9_-]+)$/;
const optionalParam = (description) => typeof description === 'string' && /\(optional\b/i.test(description);
const DROPPED = Symbol('dropped');

// value with every {param} placeholder filled from args, in keys too. A
// string that is one placeholder takes the arg's JSON value; inside a longer
// string the arg is written as text. Any other {name}, such as a path
// segment the stand-in binds, stays. A param args leave out drops a key or a
// list item that is its placeholder, and, in a rule, every where entry that
// names it in its field or its condition; elsewhere its placeholder becomes
// empty text.
function fillPlaceholders(value, params, args, rule) {
  const absent = (name) => Object.hasOwn(params, name) && !Object.hasOwn(args, name);
  const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const mentions = (item) => (typeof item === 'string' ? names(item).some(absent)
    : Array.isArray(item) ? item.some(mentions) : record(item) && Object.entries(item).some(([key, entry]) => mentions(key) || mentions(entry)));
  const text = (item) => item.replace(/\{(\w+)\}/g, (whole, name) => (!Object.hasOwn(params, name) ? whole : absent(name) ? ''
    : typeof args[name] === 'string' ? args[name] : JSON.stringify(args[name])));
  const fill = (item, where = false) => {
    if (typeof item === 'string') {
      const name = item.match(/^\{(\w+)\}$/)?.[1];
      if (!name || !Object.hasOwn(params, name)) return text(item);
      return absent(name) ? DROPPED : structuredClone(args[name]);
    }
    if (Array.isArray(item)) return item.map((entry) => fill(entry)).filter((entry) => entry !== DROPPED);
    if (!record(item)) return item;
    return Object.fromEntries(Object.entries(item).filter(([key, entry]) => !(where && (mentions(key) || mentions(entry))))
      .map(([key, entry]) => [text(key), fill(entry, rule && key === 'where')]).filter(([, entry]) => entry !== DROPPED));
  };
  const filled = fill(value);
  return filled === DROPPED ? null : filled;
}

// A recipe expanded from the kit's stand-in configs (standin gives each
// service's, as standinReader does): { service, operation, rule, request,
// problems: [text] }, rule and request null when a problem is found.
function recipeOf(recipe, standin) {
  const refused = (text, found = {}) => ({ service: null, operation: null, ...found, rule: null, request: null, problems: [text] });
  if (!record(recipe) || Object.keys(recipe).some((key) => !['op', 'args'].includes(key))) {
    return refused('recipe is {"op": "<service>.<operation>", "args": {...}}: an operation of a stand-in config in the kit\'s standins/ and the values of its params.');
  }
  const [, service, operation] = (typeof recipe.op === 'string' && recipe.op.match(RECIPE_OP)) || [];
  if (!service) return refused(`recipe.op ${JSON.stringify(recipe.op ?? null)} is no "<service>.<operation>", such as "slack.post_message".`);
  const found = standin(service);
  if (found.problem) return refused(`recipe.op ${recipe.op}: ${found.problem}.`);
  const operations = record(found.config?.operations) ? found.config.operations : {};
  const op = operations[operation];
  if (!record(op) || !record(op.rule)) {
    const known = Object.keys(operations);
    return refused(`recipe.op ${recipe.op}: the kit's stand-in config of ${service} has no operation ${operation}${known.length ? `; its operations are ${known.join(', ')}` : ', and no operations'}.`, { service });
  }
  if (recipe.args !== undefined && !record(recipe.args)) return refused(`recipe.args maps each param of ${recipe.op} to its value.`, { service, operation });
  const params = record(op.params) ? op.params : {};
  const args = recipe.args ?? {};
  const shown = (keys) => keys.map((key) => `${key} (${params[key]})`).join(', ');
  const missing = Object.keys(params).filter((key) => !optionalParam(params[key]) && !Object.hasOwn(args, key));
  const unknown = Object.keys(args).filter((key) => !Object.hasOwn(params, key));
  const problems = [
    ...(missing.length ? [`recipe ${recipe.op} needs ${shown(missing)}.`] : []),
    ...(unknown.length ? [`recipe ${recipe.op} has no param ${unknown.join(', ')}; its params are ${Object.keys(params).length ? shown(Object.keys(params)) : 'none'}.`] : []),
  ];
  if (problems.length) return { service, operation, rule: null, request: null, problems };
  return { service, operation, rule: fillPlaceholders(op.rule, params, args, true),
    request: record(op.request) ? sentRequest(fillPlaceholders(op.request, params, args, false)) : null, problems: [] };
}

// A filled request as a correct program sends it: {"$base64url": text}
// becomes the base64url of the text, without padding (a Gmail message), and
// the path is percent-encoded but for / and a %XX already there, since an arg
// may hold a space or a colon; the stand-in and checks.py decode it again.
function sentRequest(request) {
  const encoded = (value) => (Array.isArray(value) ? value.map(encoded)
    : record(value) && Object.keys(value).length === 1 && typeof value.$base64url === 'string' ? Buffer.from(value.$base64url, 'utf8').toString('base64url')
      : record(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encoded(item)])) : value);
  const sent = encoded(request);
  if (typeof sent.path !== 'string') return sent;
  const [route, ...query] = sent.path.split('?');
  return { ...sent, path: [route.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~%/]/gu, (char) => encodeURIComponent(char)), ...query].join('?') };
}

// A recipe expanded from the kit's stand-in configs of the project (recipeOf).
export const expandRecipe = (repo, recipe) => recipeOf(recipe, standinReader(kitDirectory(repo)));

// The parts workers write in parallel, one per group of scenarios, in the
// package's parts/ folder as <n>.json, n the group's number from 1:
//   {"rules": {"c3": rule | {"recipe": {...}}},
//    "manual": [{"check": "c7", "reason": "why only a person can judge its line"}],
//    "seed": {"<service>": {"<collection>": [items]}},
//    "instruction": "the user's words for the group's scenarios"}
// `eval sync` merges them in group order; they stay as the source.
const PARTS = 'parts';
const PART_FIELDS = ['rules', 'manual', 'seed', 'instruction', 'reply_only'];
// A package's seed data, one file per stand-in, merged after the kit's config.
const SEEDS = 'environment/standins';
const partFiles = (directory) => {
  const folder = path.join(directory, PARTS);
  return ownFiles(folder).filter((file) => path.dirname(file) === folder && file.endsWith('.json'));
};

// The field that keys a collection's items: the key of the first route on it
// that names one, the package's seed routes first, as the stand-in tries
// them, or id.
const keyField = (configs, collection) => configs.flatMap((config) => (Array.isArray(config?.routes) ? config.routes : []))
  .find((route) => record(route) && route.collection === collection && nonempty(route.key))?.key ?? 'id';

// One literal stated as a contract constant needs no service receipt. A
// value learned from a seeded object still requires observing the object.
function fixedSpecReply(fact, rule, check, origin) {
  const value = fact?.spec_literal;
  if (!nonempty(value) || !origin || origin.scenario.given?.length || rule.type !== 'reply'
      || !origin.requirement.statement?.includes(value) || !check.then?.includes(value)) return false;
  const fields = Object.entries(rule.where ?? {}).filter(([key]) => key !== 'exit_status');
  if (fields.length !== 1) return false;
  const [field, match] = fields[0];
  if (!(check.reply_fields ?? []).some((name) => field === `stdout.json.${name}`)) return false;
  return match === value || (record(match) && match.equals === value && ['exact', 'casefold', 'trim'].includes(match.compare ?? 'exact'));
}

function suppliedBeforeReply(fact, rule, checks, kit, instruction) {
  if (!nonempty(fact) || !nonempty(instruction) || !instruction.includes(fact)) return false;
  const fixed = planner.fixedInputs(kit, checks, [{ rule }]);
  if (!fixed) return true;
  return requiresObservation(rule, (leaf) => {
    if (leaf.type !== 'reply') return false;
    const index = leaf.record === undefined || leaf.record === 'last' ? fixed.inputs.length
      : Number.isInteger(leaf.record) ? leaf.record : fixed.positions[JSON.stringify(leaf.record)];
    return index > 0 && index <= fixed.inputs.length && fixed.inputs.slice(0, index).some((line) => line.includes(fact));
  });
}

// What merging a package's parts gives, without writing anything: checks, its
// checks.json with each part's rules and recipes set on their checks, each
// recipe expanded into its check's rule, and each check a part leaves to the
// user removed, from the fixtures' expectations too, its line moved to the
// manual lines of its scenario with the part's reason and the check's id (a
// part that names the check in its rules again brings it back); seeds, [{ file, config }], the seed file of each
// service a part seeds, each collection a part names holding the parts'
// items, concatenated in group order; instruction, the parts' instructions
// joined in group order, or null when no part gives one. A package without
// parts still gets its recipes expanded. problems: [{ part, check, text,
// recipe }], part and check null where there is none, recipe true for a
// recipe that cannot be expanded.
function partsMerge(repo, directory, checks, standin, leftOut = new Set()) {
  const problems = [];
  const problem = (part, check, text, recipe = false) => problems.push({ part, check, text, ...(recipe ? { recipe } : {}) });
  const list = (value) => (Array.isArray(value) ? value : []);
  const files = partFiles(directory);
  if (checks.journey_case !== undefined) {
    const error = journeyCaseProblem(checks.journey_case);
    if (error) problem(null, null, error);
  }
  if (files.length && checks.schema_version !== '1.2') problem(PARTS, null, 'parts belong to a package of checks.json 1.2, whose checks hold rules.');
  const { form } = instructionForm(kitDirectory(repo));
  const parts = [];
  for (const file of checks.schema_version === '1.2' ? files : []) {
    const shown = relativeOf(directory, file);
    if (leftOut.has(shown)) continue;
    const number = path.basename(file, '.json');
    const world = number === 'world' && Boolean(checks.journey_case);
    if (!world && !/^[1-9]\d*$/.test(number)) { problem(shown, null, 'a part is named <n>.json, n the number of its group from 1.'); continue; }
    let part;
    try { part = readJSON(file); } catch (error) { problem(shown, null, `it cannot be read (${error.message.split('\n')[0]}).`); continue; }
    if (!record(part)) { problem(shown, null, `a part is a JSON object with ${PART_FIELDS.join(', ')}.`); continue; }
    const extra = Object.keys(part).filter((key) => !PART_FIELDS.includes(key) && !(world && key === 'events'));
    if (extra.length) problem(shown, null, `${extra.join(', ')} ${extra.length === 1 ? 'is' : 'are'} no field of a part, which has ${PART_FIELDS.join(', ')}.`);
    if (world && (Object.keys(part).some((key) => !['seed', 'events'].includes(key)) || !record(part.seed))) problem(shown, null, 'world.json holds only the initial service seed and optional events.');
    if (world && part.events !== undefined) {
      if (!record(part.events)) problem(shown, null, 'events maps services to ordered world events.');
      else for (const [service, events] of Object.entries(part.events)) {
        const issue = scheduledEventProblem(service, events, part.seed?.[service], checks.journey_case);
        if (issue) problem(shown, null, issue);
      }
    }
    parts.push({ shown, number: world ? 0 : Number(number), part });
  }
  parts.sort((a, b) => a.number - b.number);
  const next = structuredClone(checks);
  const all = list(next.checks);
  const entries = (Array.isArray(next.journey) ? next.journey : [next.scenario]).filter(record);
  const checkOf = (id) => all.find((check) => record(check) && check.id === id);
  const movedLines = (id) => entries.flatMap((entry) => list(entry.manual)).filter((line) => record(line) && line.check === id);
  // The part that names each check, as a rule, a recipe or a manual line.
  const owner = new Map();
  const claim = (shown, id) => {
    if (!owner.has(id)) { owner.set(id, shown); return true; }
    problem(shown, id, `${id} is named ${owner.get(id) === shown ? 'more than once in this part' : `in ${owner.get(id)} too`}: a check belongs to one part, as a rule, a recipe or a manual line.`);
    return false;
  };
  // Moving a check to manual must use the same scenario as validation and planning.
  let handoff;
  const specHandoff = () => {
    const ref = record(next.spec_ref) ? next.spec_ref : {};
    if (handoff === undefined) { try { handoff = boundHandoff(repo, ref.id, ref.sha256, ref.draft === true); } catch { handoff = null; } }
    return handoff;
  };
  let ownerOf;
  const holderOf = (check, text) => {
    const candidates = entries.filter((entry) => entry.requirement === check.intent);
    if (candidates.length < 2 && check.scenario === undefined) return candidates[0] ?? null;
    ownerOf ??= journeyCheckOwner(specHandoff(), next);
    return ownerOf(check, text);
  };
  const markerOf = (holder, text) => {
    if (!holder) return null;
    const scenario = findScenario(specHandoff(), holder.requirement, holder.name)?.scenario;
    const index = list(scenario?.then).findIndex((line) => thenKey(String(line)) === thenKey(String(text)));
    // Legacy exports may leave the evidence source to the author.
    // Distinguish an existing unmarked line from a missing Spec line.
    return index < 0 ? null : list(scenario.evidence)[index] ?? '';
  };
  // Dropping reply_fields locally must not weaken a bound Spec's named paths.
  const bareReply = (check) => {
    if (check.evidence !== 'reply' || check.reply_fields !== undefined) return false;
    if (!next.spec_ref) return true;
    const lines = check.then ? [check.then] : list(check.then_group);
    return lines.length > 0 && lines.every((text) => nonempty(text) && ['', 'reply'].includes(markerOf(holderOf(check, text), text)));
  };
  // A check a part moved to the manual lines, back as a gating check of its
  // lines, with the evidence the Spec's EVIDENCE marker gives its first line.
  const restore = (id) => {
    const lines = movedLines(id).map((line) => line.then);
    const holder = entries.find((entry) => list(entry.manual).some((line) => record(line) && line.check === id));
    if (!holder) return null;
    holder.manual = holder.manual.filter((line) => !(record(line) && line.check === id));
    const given = markerOf(holder, lines[0]);
    const [evidence, ...fields] = nonempty(given) ? given.trim().split(/\s+/) : [];
    const marks = evidence && evidence !== 'human' ? { evidence, ...(evidence === 'reply' && fields.length ? { reply_fields: fields } : {}) } : {};
    const check = { id, intent: holder.requirement, ...(lines.length > 1 ? { then_group: lines } : { then: lines[0] }), expect: lines.join(' '), role: 'gating', ...marks };
    if (entries.some((entry) => entry !== holder && list(findScenario(specHandoff(), entry.requirement, entry.name)?.scenario.then)
      .some((line) => lines.some((text) => thenKey(line) === thenKey(text))))) check.scenario = holder.name;
    all.push(check);
    return check;
  };
  // Moves a check's line to the manual lines: null, or what keeps it from moving.
  const moveToManual = (id, reason, observation, receipts, reply) => {
    const details = { reason, ...(observation ? { observation } : {}), ...(receipts ? { receipts } : {}), ...(reply ? { reply } : {}) };
    const check = checkOf(id);
    if (!check) {
      const lines = movedLines(id);
      lines.forEach((line) => {
        delete line.observation;
        delete line.receipts;
        delete line.reply;
        Object.assign(line, details);
      });
      return lines.length ? null : `${id} is no check of the package: a manual entry names a check of this group, and a line already judged by the user (Spec EVIDENCE human) has no check and needs no entry.`;
    }
    const texts = Array.isArray(check.then_group) ? check.then_group : [check.then];
    if (!texts.every(nonempty)) return `${id} names no THEN or AND line to move.`;
    const holders = texts.map((text) => holderOf(check, text));
    const lost = texts.filter((text, index) => !holders[index]);
    if (lost.length) return `which scenario on the journey holds "${lost.join('", "')}" cannot be told from ${id}'s intent ${check.intent ?? 'none'}.`;
    all.splice(all.indexOf(check), 1);
    for (const fixture of list(next.fixtures)) if (record(fixture?.expect)) delete fixture.expect[id];
    texts.forEach((text, index) => {
      const holder = holders[index];
      holder.manual = [...list(holder.manual).filter((line) => !(record(line) && thenKey(String(line.then ?? '')) === thenKey(text))), { then: text, check: id, ...details }];
    });
    return null;
  };
  const rules = [];
  const manual = [];
  const seeds = new Map();
  const keyed = new Map();
  const sharedWorld = parts.find((entry) => entry.number === 0);
  const hasInitialRecords = (seed) => record(seed) && Object.values(seed).some((collections) => record(collections)
    && Object.values(collections).some((items) => Array.isArray(items) && items.length));
  for (const { shown, part } of parts) {
    if (sharedWorld && sharedWorld.part !== part && record(part.seed) && Object.keys(part.seed).length) problem(shown, null, 'The initial world is owned by parts/world.json. Keep service seed data in that file.');
    if (checks.journey_case && part.instruction !== undefined) {
      problem(shown, null, 'A shared journey already defines the complete caller input. Remove the instruction from this part.');
    }
    if (part.rules !== undefined && !record(part.rules)) problem(shown, null, 'rules maps a check id to its rule, or to {"recipe": {"op": "<service>.<operation>", "args": {...}}}.');
    const retained = new Set(list(part.manual).filter((entry) => entry?.observation === 'rule').map((entry) => entry.check));
    for (const [id, given] of Object.entries(record(part.rules) ? part.rules : {})) {
      if (retained.has(id)) continue;
      if (!claim(shown, id)) continue;
      const recipe = record(given) && given.recipe !== undefined;
      if (!record(given) || (recipe && Object.keys(given).length !== 1)) { problem(shown, id, `rules.${id} is a rule, or {"recipe": {...}} and nothing else.`); continue; }
      const check = checkOf(id) ?? restore(id);
      if (!check) { problem(shown, id, `${id} is no check of the package.`); continue; }
      if (checks.behavior_evidence === true && check.evidence === 'reply'
          && (hasInitialRecords(sharedWorld?.part.seed) || hasInitialRecords(part.seed))
          && !recipe && !requiresObservation(given, positiveServiceObservation)
          && !suppliedBeforeReply(part.reply_only?.[id], given, checks, kitDirectory(repo), checks.journey_case?.instruction ?? part.instruction)
          && !(part.reply_only?.[id]?.spec_literal && fixedSpecReply(part.reply_only[id], given, check,
            findScenario(specHandoff(), check.intent, holderOf(check, check.then)?.name)))) {
        problem(shown, id, 'this case uses the environment but the reply can pass without a positive service observation. Join the relevant read/effect with the outcome, or put a verbatim excerpt of the caller-supplied data in reply_only[check] when those data suffice. For an explicit contract constant use {"spec_literal":"the value"} with its single reply equality.');
      }
      if (checks.behavior_evidence === true && !recipe && ruleTree(given).some((leaf) => ['no_effect', 'unchanged'].includes(leaf?.type))
          && !requiresObservation(given, confirmsStep)) {
        problem(shown, id, 'absence alone also holds if the program never performed this step. Join it with a positive service observation or a selected invocation with the expected exit status and a contract-defined business acknowledgement. Successful process exit alone cannot establish that the step ran.');
      }
      if (recipe) check.recipe = given.recipe;
      else { check.rule = given; delete check.recipe; }
      rules.push(id);
    }
    if (part.manual !== undefined && !Array.isArray(part.manual)) problem(shown, null, 'manual lists {"check": id, "reason": why only a person can judge its line}.');
    for (const [index, given] of list(part.manual).entries()) {
      if (!record(given) || !nonempty(given.check) || !nonempty(given.reason) || Object.keys(given).some((key) => !['check', 'reason', 'observation', 'receipts', 'reply'].includes(key))) {
        problem(shown, null, `manual entry ${index + 1} is {"check": id, "reason": why only a person can judge its line}.`);
        continue;
      }
      if (!claim(shown, given.check)) continue;
      if (given.reply !== undefined && !replySelection(given.reply)) { problem(shown, given.check, REPLY_SELECTION_ERROR); continue; }
      if (given.receipts !== undefined && !receiptSelection(given.receipts)) { problem(shown, given.check, 'manual receipts select only explicit body paths such as body.text, without paths, headers, wildcards or whole bodies.'); continue; }
      let observation = given.observation;
      if (observation === 'rule') {
        observation = part.rules?.[given.check];
        if (!record(observation)) { problem(shown, given.check, 'observation "rule" needs the authored rule of that check in this part.'); continue; }
        if (observation.recipe !== undefined) {
          const expanded = recipeOf(observation.recipe, standin);
          if (expanded.problems.length) { expanded.problems.forEach((text) => problem(shown, given.check, text)); continue; }
          observation = expanded.rule;
        }
      }
      if (observation !== undefined) {
        const invalid = ruleProblems(observation, standin).filter((row) => !row.warning);
        if (invalid.length) { invalid.forEach((row) => problem(shown, given.check, row.text)); continue; }
      }
      const kept = moveToManual(given.check, given.reason.trim(), observation, given.receipts, given.reply);
      if (kept) problem(shown, given.check, kept);
      else manual.push(given.check);
    }
    if (part.seed !== undefined && !record(part.seed)) problem(shown, null, 'seed maps a service to its collections, each a list of items.');
    for (const [service, collections] of Object.entries(record(part.seed) ? part.seed : {})) {
      const found = standin(service);
      if (found.problem) { problem(shown, null, `seed.${service}: ${found.problem}.`); continue; }
      if (!record(collections)) { problem(shown, null, `seed.${service} maps each collection to a list of items.`); continue; }
      if (!seeds.has(service)) {
        const file = `${SEEDS}/${service}.json`;
        let config = {};
        try { config = readJSON(path.join(directory, file)); } catch (error) {
          if (existsSync(path.join(directory, file))) problem(null, null, `${file} cannot be read (${error.message.split('\n')[0]}).`);
        }
        seeds.set(service, { file, config: record(config) ? config : {}, collections: new Map() });
      }
      const seed = seeds.get(service);
      for (const [collection, items] of Object.entries(collections)) {
        if (!Array.isArray(items) || !items.every(record)) { problem(shown, null, `seed.${service}.${collection} is a list of items, each a JSON object.`); continue; }
        // Omit only redundant placeholders in a generated shared world.
        // Keep custom collections, explicit clears and all populated rows.
        if (sharedWorld?.part === part && !items.length &&
            unusedHostedCollection(service, found.config, collection) &&
            !list(seed.config.routes).some((route) => route?.collection === collection)) {
          const current = seed.config.collections?.[collection];
          if (current === undefined || (Array.isArray(current) && !current.length)) {
            if (current !== undefined) delete seed.config.collections[collection];
            continue;
          }
        }
        const key = keyField([seed.config, found.config], collection);
        // An item two parts give alike is one item, such as a resource the
        // program's configuration names that several scenarios use.
        const kept = [];
        for (const item of items) {
          if (item[key] === undefined || item[key] === null) { kept.push(item); continue; }
          const at = `${service}\n${collection}\n${String(item[key])}`;
          const other = keyed.get(at);
          if (!other) { keyed.set(at, { part: shown, text: canonical(item) }); kept.push(item); }
          else if (other.part === shown || other.text !== canonical(item)) problem(shown, null, `seed.${service}.${collection}: ${other.part === shown ? 'this part holds two items' : `this part and ${other.part} both hold an item`} with ${key} ${JSON.stringify(item[key])}, unlike each other; the items of a collection never share a key, unless two parts give the same item alike.`);
        }
        seed.collections.set(collection, [...(seed.collections.get(collection) ?? []), ...kept]);
      }
    }
    if (part.instruction !== undefined && !nonempty(part.instruction)) problem(shown, null, 'instruction is the user\'s words for the group\'s scenarios, as text.');
    else if (form && nonempty(part.instruction)) {
      const wrong = part.instruction.split('\n').map((line, index) => [line.trim(), index + 1]).filter(([line]) => line && !form.test(line)).map(([, number]) => number);
      if (wrong.length) problem(shown, null, `instruction line${wrong.length > 1 ? 's' : ''} ${wrong.join(', ')} ${wrong.length > 1 ? 'are' : 'is'} not in the form the kit's adapter reads, which harness.json's instruction_line gives: ${form.source}`);
    }
  }
  for (const check of all.filter((entry) => record(entry) && entry.recipe !== undefined)) {
    const expanded = recipeOf(check.recipe, standin);
    if (expanded.problems.length) expanded.problems.forEach((text) => problem(owner.get(check.id) ?? null, check.id, text, true));
    else check.rule = expanded.rule;
  }
  // A removed rule must not survive in a previous provider seed. Never
  // project an invalid case or construct seed paths from unvalidated names.
  const journey = checks.journey_case;
  if (journey && !journeyCaseProblem(journey)) {
    for (const service of new Set(journey.services)) {
      const file = SEEDS + '/' + service + '.json';
      let seed = seeds.get(service);
      if (!seed) {
        let config = {};
        const source = path.join(directory, file);
        if (existsSync(source)) {
          try { config = readJSON(source); } catch { config = null; }
          if (!record(config)) {
            problem(null, null, file + ' is not a readable seed.');
            continue;
          }
        }
        if (!Object.hasOwn(config, 'events') && !journey.external_events?.some((r) => r.when.service === service)) continue;
        seed = { file, config, collections: new Map() };
        seeds.set(service, seed);
      }
      seed.config = eventSeed(seed.config, journey.external_events, service);
    }
  }
  if (sharedWorld && !journey?.external_events?.length) {
    // Removing a schedule must clear it on re-sync even if the entire service
    // disappeared from the authored seed.
    const file = `${SEEDS}/slack.json`;
    const target = path.join(directory, file);
    if (!seeds.has('slack') && existsSync(target)) {
      try {
        const config = readJSON(target);
        if (config?.events !== undefined) seeds.set('slack', { file, config, collections: new Map() });
      } catch { problem(sharedWorld.shown, null, `${file} cannot be read.`); }
    }
    const slack = seeds.get('slack');
    if (slack) {
      delete slack.config.events;
      if (sharedWorld.part.events?.slack?.length) slack.config.events = sharedWorld.part.events.slack;
    }
  }
  const words = checks.journey_case ? [checks.journey_case.instruction].filter(nonempty) : parts.map(({ part }) => part.instruction).filter(nonempty);
  return {
    parts: parts.map(({ shown }) => shown), checks: next, rules, manual, owner, bareReply,
    recipes: all.filter((check) => record(check) && check.recipe !== undefined).map((check) => check.id),
    seeds: [...seeds.values()].map(({ file, config, collections }) => ({ file, config: { ...config, collections: { ...(record(config.collections) ? config.collections : {}), ...Object.fromEntries(collections) } } })),
    instruction: words.length ? `${words.map((text) => text.trim()).join('\n\n')}\n` : null, problems,
  };
}

// The files of a package a merge (partsMerge) would change, by their path in
// it: [{ file, text }], each with its new content. checks.json and the seed
// files count as changed only when their content differs, not their layout.
function mergeChanges(directory, merge) {
  const sameJSON = (relative, value) => { try { return canonical(readJSON(path.join(directory, relative))) === canonical(value); } catch { return false; } };
  const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
  let words = null;
  try { words = readFileSync(path.join(directory, 'instruction.md'), 'utf8'); } catch { /* none */ }
  return [
    ...(sameJSON('tests/checks.json', merge.checks) ? [] : [{ file: 'tests/checks.json', text: jsonText(merge.checks) }]),
    ...merge.seeds.filter((seed) => !sameJSON(seed.file, seed.config)).map((seed) => ({ file: seed.file, text: jsonText(seed.config) })),
    ...(merge.instruction === null || merge.instruction === words ? [] : [{ file: 'instruction.md', text: merge.instruction }]),
  ];
}

// Merges a package's parts into its files (partsMerge), writing only what
// changes, each file whole through a temporary one: a second run changes
// nothing. A part with a problem is left out and the others merge, so each of
// their workers can check its own part while that one is fixed; a problem of
// no one part merges nothing. { parts, rules, recipes, manual, seeds,
// instruction, written, applied, left_out, problems: [{ part, check, text }] }:
// rules the checks a part gives a rule or a recipe, recipes the checks whose
// rule was expanded from one, manual the checks moved to the manual lines,
// seeds the seed files the parts fill, instruction whether they give the
// input, written the files changed, applied whether the merge was written,
// left_out the parts with a problem it leaves out.
// Writes each merged part, with the checks it gives as checks.py reads them
// and the top-level happened, into its group's review brief, between the
// markers eval plan leaves there, so the reviewer reads them with the brief.
function writeMerged(repo, directory, merge) {
  const briefs = path.join(directory, '..', '..', 'briefs');
  const checks = Array.isArray(merge.checks.checks) ? merge.checks.checks.filter(record) : [];
  for (const shown of merge.parts) {
    const file = path.join(briefs, `review-${path.basename(shown, '.json')}.md`);
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const start = text.indexOf(planner.MERGED_OPEN);
    const end = text.indexOf(planner.MERGED_CLOSE);
    if (start < 0 || end < start) continue;
    let part;
    try { part = readJSON(path.join(directory, shown)); } catch { continue; }
    const json = (value) => `\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\``;
    const body = `As of the last eval sync. ${relativeOf(repo, path.join(directory, shown))}, the part you amend:\n${json(part)}\nThe checks it gives as checks.py reads them (recipes expanded), and the top-level happened:\n${json({ happened: merge.checks.happened, checks: checks.filter((check) => merge.owner.get(check.id) === shown) })}`;
    const next = `${text.slice(0, start + planner.MERGED_OPEN.length)}\n${body}\n${text.slice(end)}`;
    if (next !== text) writeFileSync(file, next);
  }
}

// Check one author's draft without merging or writing concurrent authors' files.
export function lintPart(repo, name, part) {
  if (typeof part !== 'string' || !/^(world|[1-9]\d*)$/.test(part)) throw new Error('--part is world or a positive group number.');
  const directory = path.join(eddDirectory(repo, name), 'evals', JOURNEY);
  const checks = readJSON(path.join(directory, 'tests/checks.json'));
  const shown = `${PARTS}/${part}.json`;
  if (!existsSync(path.join(directory, shown))) throw new Error(`${shown} is missing.`);
  const leftOut = new Set(partFiles(directory).map((file) => relativeOf(directory, file))
    .filter((file) => file !== shown && !(checks.journey_case && file === 'parts/world.json')));
  const standin = standinReader(kitDirectory(repo), directory);
  const merged = partsMerge(repo, directory, checks, standin, leftOut);
  const problems = [...merged.problems];
  const warnings = [];
  for (const check of merged.checks.checks ?? []) {
    if (merged.owner.get(check.id) !== shown || !record(check.rule)) continue;
    for (const problem of [...ruleProblems(check.rule, standin).filter((row) => !row.warning), ...stabilityProblems(check, merged.checks.checks)]) {
      problems.push({ part: shown, check: check.id, text: problem.text });
    }
    const bare = merged.bareReply(check);
    for (const { field, text } of replyFieldProblems(check, merged.checks.checks)) {
      if (bare && field.startsWith('stdout.json.') && REPLY_FIELD.test(field.slice('stdout.json.'.length))) {
        warnings.push({ part: shown, check: check.id,
          text: `rule_field_unknown: EVIDENCE reply names no fields. Verify ${field} against the public launch contract.` });
      } else problems.push({ part: shown, check: check.id, text });
    }
  }
  for (const line of manualEntries(merged.checks).filter((entry) => record(entry?.observation))) {
    for (const issue of ruleProblems(line.observation, standin).filter((entry) => !entry.warning)) {
      problems.push({ part: shown, check: line.check, text: issue.text });
    }
  }
  const waiting = part !== 'world' && (checks.journey_case?.lookups?.length || checks.journey_case?.services?.includes('web-replay')) &&
    !existsSync(path.join(directory, 'parts/world.json'));
  if (!problems.length && !waiting) {
    const own = { ...merged.checks, checks: listOfOwned(merged.checks.checks),
      journey: (Array.isArray(merged.checks.journey) ? merged.checks.journey : []).map((step) => ({ manual: listOfOwned(step?.manual) })) };
    function listOfOwned(entries) {
      return (Array.isArray(entries) ? entries : []).filter((entry) => merged.owner.get(entry?.id ?? entry?.check) === shown);
    }
    for (const text of planner.sourceProblems(kitDirectory(repo), directory, own, merged.seeds, new Map(), { partial: true })) {
      problems.push({ part: shown, check: null, text });
    }
  }
  return { part: shown, ok: problems.length === 0, problems, ...(warnings.length ? { warnings } : {}),
    ...(waiting ? { pending: 'eval validate checks source reads after the world is published' } : {}) };
}

export function mergeParts(repo, directory) {
  let checks;
  try { checks = readJSON(path.join(directory, 'tests/checks.json')); } catch { checks = null; }
  if (!record(checks)) return { parts: [], rules: [], recipes: [], manual: [], seeds: [], instruction: false, written: [], problems: [{ part: null, check: null, text: 'tests/checks.json is missing or no JSON object.' }] };
  const kitReader = standinReader(kitDirectory(repo));
  const found = partsMerge(repo, directory, checks, kitReader);
  const problems = found.problems.map(({ part, check, text }) => ({ part, check, text }));
  const leftOut = [...new Set(problems.map((entry) => entry.part))];
  let merge = found;
  if (problems.length && leftOut.every((part) => part && part !== PARTS)) merge = partsMerge(repo, directory, checks, kitReader, new Set(leftOut));
  const applied = !merge.problems.length;
  const changes = applied ? mergeChanges(directory, merge) : [];
  for (const { file, text } of changes) {
    const target = path.join(directory, file);
    const temporary = `${target}.${process.pid}.tmp`;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(temporary, text);
    renameSync(temporary, target);
  }
  // What eval validate reports of each merged rule a part gives, read
  // against the stand-ins with the seed just written.
  const reader = standinReader(kitDirectory(repo), directory);
  const flagged = !applied || !Array.isArray(merge.checks.checks) ? [] : merge.checks.checks.filter((check) => record(check) && merge.owner.has(check.id) && check.rule !== undefined)
    .flatMap((check) => [...ruleProblems(check.rule, reader), ...evidenceProblems(check), ...replyFieldProblems(check, merge.checks.checks), ...stabilityProblems(check, merge.checks.checks)]
      .map(({ text, code }) => ({ part: merge.owner.get(check.id), check: check.id, text, ...(code ? { code } : {}) })));
  if (applied) writeMerged(repo, directory, merge);
  return { parts: merge.parts, rules: merge.rules, recipes: merge.recipes, manual: merge.manual, seeds: merge.seeds.map((seed) => seed.file),
    instruction: merge.instruction !== null, written: changes.map((change) => change.file),
    applied, left_out: applied && problems.length ? leftOut : [], problems, rule_problems: flagged };
}

// Brings the code packages share in line, explicitly: for each package, or
// those cases names, writes the shipped helper to tests/genesis.sh, the
// shipped check library to tests/checks.py of a package of checks.json 1.2,
// and the kit's verifier/ folder to tests/shared/ where they differ (only the
// modules a package lists in shared, when it lists them), and removes a
// genesis.sh, shared/ or such checks.py under a step's tests/, which would
// stand in for them in that step. Each package written changes, its run
// digest included, so a confirmation or a loop sees a changed package, unless
// the copies were only missing, as on a clone (Git does not hold them): then
// the digest is again the one recorded. The kit's copy of the shipped
// stand-in server is written too where it differs, once the kit has stand-in
// configs (kit lists it): it is part of every package. A package of
// checks.json 1.2, or one with parts, then gets its parts merged and its
// recipes expanded (mergeParts), a part with a problem left out, and, when
// that merge is written, the positive fixture plan.js generates from its
// rules. { change, kit, written: [{ case, files, removed, run_digest: { from,
// to } }], unchanged, merged: [{ case, parts, rules, recipes, manual, seeds,
// instruction, left_out (the parts with a problem), rule_problems: [{ part,
// check, text }] (what eval validate reports of a part's rule) }], problems:
// [{ case, part, check, text }], generated: [{ case, ...fixture }] }.
// What a sync (syncEval) found of one part, parts/<n>.json: its own problems
// (and any that merge nothing), the rule_problems of its rules, and its checks
// the generated fixture leaves unsatisfied or waiting; ok when there is none.
// A package-wide entry of unsatisfied (happened, reply) and the other parts
// with a problem are shown, but they are not this part's.
export function syncPart(repo, name, result, n) {
  const shown = `${PARTS}/${n}.json`;
  const item = readCases(path.join(eddDirectory(repo, name), 'evals')).find((entry) => existsSync(path.join(entry.directory, shown)));
  if (!item) return { change: name, part: shown, ok: false, problems: [{ check: null, text: `${shown} is in no package.` }] };
  let part = null;
  try { part = readJSON(path.join(item.directory, shown)); } catch { /* its problem is in problems */ }
  const mine = new Set([...Object.keys(record(part?.rules) ? part.rules : {}), ...(Array.isArray(part?.manual) ? part.manual.filter(record).map((entry) => entry.check) : [])]);
  const here = (entry) => entry.case === item.id;
  const problems = result.problems.filter((entry) => here(entry) && (entry.part === shown || !entry.part || entry.part === PARTS)).map(({ check, text }) => ({ check, text }));
  const merged = result.merged.find(here);
  const rule_problems = (merged?.rule_problems ?? []).filter((entry) => entry.part === shown).map(({ check, text }) => ({ check, text }));
  const generated = result.generated.find(here);
  if (generated?.unverified) problems.push({ check: null, text: generated.unverified });
  const unsatisfied = (generated?.unsatisfied ?? []).filter((entry) => mine.has(entry.check));
  const waiting = (generated?.waiting ?? []).filter((id) => mine.has(id));
  return {
    change: name, case: item.id, part: shown,
    ok: Boolean(merged) && !problems.length && !rule_problems.length && !unsatisfied.length && !waiting.length,
    problems, rule_problems, unsatisfied, waiting,
    package_unsatisfied: (generated?.unsatisfied ?? []).filter((entry) => ['happened', 'reply'].includes(entry.check)),
    other_parts_with_problems: [...new Set(result.problems.filter((entry) => here(entry) && entry.part && entry.part !== PARTS && entry.part !== shown).map((entry) => entry.part))],
  };
}

export function syncEval(repo, name, options = {}) {
  const root = path.join(eddDirectory(repo, name), 'evals');
  const items = readCases(root);
  const wanted = options.cases === undefined || options.cases === null ? null : [options.cases].flat().filter(nonempty);
  const unknown = (wanted ?? []).filter((id) => !items.some((item) => item.id === id));
  if (unknown.length) throw new Error(`No package named ${unknown.join(', ')}.`);
  const chosen = items.filter((item) => !wanted || wanted.includes(item.id));
  const kitDir = kitDirectory(repo);
  const kitWritten = sharedCodeMismatches(repo, name, []).map((entry) => entry.file);
  if (kitWritten.length) {
    mkdirSync(path.join(kitDir, path.dirname(STANDIN_SERVER)), { recursive: true });
    writeFileSync(path.join(kitDir, STANDIN_SERVER), standinServer());
  }
  const copied = (file) => file === 'tests/genesis.sh' || file === CHECKS_HELPER || file.startsWith('tests/shared/');
  const written = [];
  const unchanged = [];
  const merged = [];
  const problems = [];
  const generated = [];
  for (const item of chosen) {
    const mismatches = sharedCodeMismatches(repo, name, [item.id]).filter((entry) => entry.case === item.id);
    const merging = shipsChecks(item.directory) || partFiles(item.directory).length > 0;
    if (!mismatches.length && !merging) { unchanged.push(item.id); continue; }
    const before = runDigest(item.directory, readKit(repo));
    const files = [];
    const removed = [];
    if (mismatches.some((entry) => copied(entry.file))) {
      writeShared(item.directory, kitDir);
      files.push(...mismatches.filter((entry) => copied(entry.file)).map((entry) => entry.file));
    }
    if (mismatches.some((entry) => entry.file === TRACE_HELPER)) {
      writeFileSync(path.join(item.directory, TRACE_HELPER), traceHelper());
      files.push(TRACE_HELPER);
    }
    if (mismatches.some((entry) => entry.file === 'tests/test.sh')) {
      const launcher = path.join(item.directory, 'tests/test.sh');
      writeFileSync(launcher, TRACE_ENTRY);
      chmodSync(launcher, 0o755);
      files.push('tests/test.sh');
    }
    for (const entry of mismatches.filter((found) => found.file.startsWith('steps/'))) {
      const [, step] = entry.file.split('/');
      const tests = path.join(item.directory, 'steps', step, 'tests');
      rmSync(path.join(tests, 'genesis.sh'), { force: true });
      rmSync(path.join(tests, 'shared'), { recursive: true, force: true });
      if (entry.file.endsWith('/tests/checks.py')) rmSync(path.join(tests, 'checks.py'), { force: true });
      removed.push(entry.file);
    }
    // The workers' parts and the recipes, then the positive fixture generated
    // from the rules, once the merge found no problem.
    const merge = merging ? mergeParts(repo, item.directory) : null;
    if (merge?.problems.length) problems.push(...merge.problems.map((entry) => ({ case: item.id, ...entry })));
    if (merge?.applied) {
      files.push(...merge.written);
      if (merge.parts.length || merge.recipes.length) {
        merged.push({ case: item.id, parts: merge.parts, rules: merge.rules, recipes: merge.recipes, manual: merge.manual, seeds: merge.seeds, instruction: merge.instruction,
          ...(merge.left_out.length ? { left_out: merge.left_out } : {}), rule_problems: merge.rule_problems });
      }
      if (shipsChecks(item.directory) && typeof planner.generateFixture === 'function') {
        const fixture = planner.generateFixture(repo, name, item.directory);
        for (const text of fixture.source_problems ?? []) {
          problems.push({ case: item.id, part: null, check: null, text });
        }
        generated.push({ case: item.id, ...fixture });
        files.push(...(fixture?.written ?? []));
      }
    }
    if (!files.length && !removed.length) { unchanged.push(item.id); continue; }
    written.push({ case: item.id, files: [...new Set(files)], removed, run_digest: { from: before, to: runDigest(item.directory, readKit(repo)) } });
  }
  const kitNote = kitWritten.length ? ` ${STANDIN_SHOWN} was written from the stand-in server this release ships: it is part of every package, so each one's run digest changed with it, unless the copy was only missing, as on a clone.` : '';
  const problemNote = problems.length ? ` ${[...new Set(problems.map((entry) => entry.case))].join(', ')} ${problems.length === 1 ? 'has a problem' : 'have problems'} in a part or a recipe (problems): a part with one is left out of the merge (merged's left_out) and the others merge, and a problem of no one part merges nothing; fix the part named and run eval sync again.` : '';
  return {
    change: name, kit: kitWritten, written, unchanged, merged, problems, generated,
    note: written.length || kitWritten.length || problems.length ? `${written.length ? 'A package written here has another run digest than before (run_digest). A confirmation or a loop covers it when the new digest is the one it recorded, as on a clone, where these copies were missing; otherwise it no longer does.' : ''}${kitNote}${problemNote}`.trim()
      : 'Every package already holds the shipped helper and the kit\'s verifier code, and what its parts and recipes give.',
    suggestion: written.length || kitWritten.length ? { command: ['eval', 'validate', name, '--repo', repo], why: 'shows each package as it is now' } : null,
  };
}

// Why a package bound to an older export or a draft cannot be re-bound to
// the current export: its requirement text or the GIVEN, WHEN and THEN lines
// of its scenario, or of a scenario on its journey, differ from those of the
// Spec it was bound to, a journey and its out_of_scope no longer name every
// scenario of the current export, or a line one of its checks, its
// then_groups, its manual lines or its fixtures names is no THEN or AND line
// of the current scenarios. [] when it can. basis says what the old
// scenarios were read from.
function rebindCheck(repo, name, item, from, current, view) {
  const reasons = [];
  const checks = item.checks;
  const ref = record(checks.spec_ref) ? checks.spec_ref : {};
  if (ref.id !== name) reasons.push(`spec_ref names change ${ref.id ?? 'none'}, not ${name}`);
  if (!from.sha256) reasons.push('spec_ref names no Spec');
  if (!LINE_VERSIONS.includes(checks.schema_version)) reasons.push('it uses checks.json 1.0, whose checks name no THEN line, so its lines cannot be checked against the current export');
  const named = scenariosNamed(checks);
  const journey = Array.isArray(checks.journey);
  const shown = (scenario) => `scenario "${scenario.name}" of ${scenario.requirement}`;
  const nowFound = named.map((scenario) => findScenario(current.handoff, scenario.requirement, scenario.name));
  const absent = named.filter((scenario, index) => !nowFound[index]);
  if (absent.length) return { reasons: [...reasons, `the current export has no ${absent.map(shown).join(', no ')}`], basis: null, digest: null };
  for (const found of nowFound) {
    if (found.requirement.state === 'proposed') reasons.push(`${found.requirement.id} is proposed in the current export, and a proposed requirement never becomes a check`);
  }
  if (journey) {
    const listed = new Set([...named, ...outOfScope(checks)].map(scenarioKey));
    // The set covers the full Workflow; this package covers only its view.
    // Compare the complete historical and current Workflows below as before.
    const unlisted = scenariosOf(view).filter((scenario) => !listed.has(scenarioKey(scenario)));
    if (unlisted.length) reasons.push(`its journey and out_of_scope do not name ${unlisted.map(shown).join(', ')} of the current export`);
    const gone = outOfScope(checks).filter((scenario) => !findScenario(current.handoff, scenario.requirement, scenario.name));
    if (gone.length) reasons.push(`out_of_scope names ${gone.map(shown).join(', ')}, which the current export does not hold`);
  }
  const digestOf = (found) => (journey ? journeyDigest(found) : scenarioDigest(found[0].requirement, found[0].scenario));
  const nowDigest = digestOf(nowFound);
  let was = null;
  let basis = null;
  const old = from.sha256 ? boundHandoff(repo, name, from.sha256, from.draft === true) : null;
  if (old) {
    if (canonical(old.workflow) !== canonical(current.handoff.workflow)) reasons.push('the frozen Workflow has changed');
    const oldFound = named.map((scenario) => findScenario(old, scenario.requirement, scenario.name));
    const lost = named.filter((scenario, index) => !oldFound[index]);
    if (lost.length) reasons.push(`the Spec it is bound to (${short(from.sha256)}) has no ${lost.map(shown).join(', no ')}`);
    else { was = digestOf(oldFound); basis = from.draft ? 'kept_draft' : 'export'; }
  } else if (from.sha256 && nonempty(ref.scenario_sha256)) {
    // Neither the export nor a kept draft with that digest is here: the
    // package's own record of its scenario is all there is, and the rebound
    // record says so.
    was = ref.scenario_sha256;
    basis = 'recorded_digest';
  } else if (from.sha256) {
    reasons.push(`the Spec it is bound to (${short(from.sha256)}) cannot be read: neither an export nor a kept draft with that digest is in this project, and spec_ref records no scenario_sha256`);
  }
  if (was !== null && was !== nowDigest) reasons.push(`the requirement text or the GIVEN, WHEN, THEN or AND lines of ${journey ? 'a scenario on its journey' : `scenario "${named[0].name}"`} differ from those of ${short(from.sha256)}`);
  const linesNow = new Set(nowFound.flatMap((found) => (found.scenario.then ?? []).map((line) => thenKey(String(line)))));
  const list = (value) => (Array.isArray(value) ? value : []);
  const lineNames = [
    ...list(checks.checks).flatMap((check) => [...(nonempty(check?.then) ? [check.then] : []), ...list(check?.then_group).filter(nonempty)]),
    ...manualEntries(checks).map((entry) => entry?.then).filter(nonempty),
    ...list(checks.fixtures).map((fixture) => fixture?.then).filter(nonempty),
  ];
  const missing = [...new Set(lineNames.filter((text) => !linesNow.has(thenKey(text))))];
  if (missing.length) reasons.push(`${missing.map((text) => `"${text}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} no THEN or AND line of ${journey ? 'a scenario on the journey' : 'the scenario'} in the current export`);
  return { reasons, basis, digest: nowDigest };
}

// After a new export, binds each package written for an older export or a
// Spec draft to the current export when its scenario asks the same:
// rebindCheck compares the requirement text and every GIVEN, WHEN, THEN and
// AND line of its scenario, scenario.manual's lines included, with the
// current export, and checks every line a check, a then_group, scenario.manual
// or a fixture names against it again. A package that passes has spec_ref set
// to the current export and a rebound entry added to its checks.json: { from,
// to, at, basis }. A package that does not stays as it is and is listed with
// why. Its proofs and its reviewer's verdicts do not rest on spec_ref
// (boundFree), so a re-bound package keeps them; its task and run digests
// change. { change, spec, rebound, stale, current, unreadable }.
export function rebindEval(repo, name, runtime) {
  const frozen = frozenSpec(repo, name);
  if (!frozen.handoff) throw specBlocked(frozen.gaps);
  const current = { id: frozen.handoff.id, handoff: frozen.handoff.handoff };
  const root = path.join(eddDirectory(repo, name), 'evals');
  if (runtime !== undefined) {
    const prepared = changeRuntime(repo, name);
    if (prepared?.digest !== runtime) throw new Error(`Use the runtime digest returned by prepare ${name}.`);
    checkKitRuntime(repo, prepared);
    const items = readCases(root);
    if (!items.length || items.some((item) => item.checks?.spec_ref?.sha256 !== current.id || item.checks.spec_ref.draft)) {
      throw new Error('Bind the packages to the current Spec before updating their runtime.');
    }
    for (const item of items) bindRuntime(repo, item.directory, prepared);
    return { change: name, spec: current.id, runtime_digest: runtime, packages: items.map((item) => item.id),
      suggestion: { command: ['eval', 'validate', name, '--repo', repo], why: 'Check the runtime bindings and renew proofs for changed packages.' } };
  }
  const at = new Date().toISOString();
  const result = { rebound: [], stale: [], current: [], unreadable: [] };
  const items = readCases(root);
  const views = packageViews(current.handoff, items);
  for (const item of items) {
    if (!record(item.checks) || !namesScenario(item.checks)) { result.unreadable.push(item.id); continue; }
    const ref = record(item.checks.spec_ref) ? item.checks.spec_ref : {};
    const from = { sha256: nonempty(ref.sha256) ? ref.sha256 : null, ...(ref.draft === true ? { draft: true } : {}) };
    const view = views.get(item.id) ?? current.handoff;
    const problem = workflowPackageProblem(view, item) || workflowStageProblem(view, item.checks.journey_case);
    if (problem) { result.stale.push({ case: item.id, from, reasons: [problem] }); continue; }
    if (from.sha256 === current.id && ref.draft !== true) { result.current.push(item.id); continue; }
    const { reasons, basis, digest: scenario } = rebindCheck(repo, name, item, from, current, view);
    if (reasons.length) { result.stale.push({ case: item.id, from, reasons }); continue; }
    const entry = { from, to: current.id, at, basis };
    const next = { ...item.checks, spec_ref: { id: name, sha256: current.id, ...(Array.isArray(item.checks.journey) ? {} : { scenario_sha256: scenario }) },
      rebound: [...(Array.isArray(item.checks.rebound) ? item.checks.rebound : []), entry] };
    writeFileSync(path.join(item.directory, 'tests/checks.json'), `${JSON.stringify(next, null, 2)}\n`);
    result.rebound.push({ case: item.id, ...entry });
  }
  return {
    change: name, spec: current.id, ...result,
    note: 'A re-bound package keeps the proofs of its fixtures and probe and its reviewer\'s verdicts, which do not rest on the export it is bound to; a proof by the baseline is of one export, and the baseline of this export proves its lines again. Its task and run digests change, and the user confirms the checks of this export as of any other.',
    suggestion: result.stale.length || result.rebound.length ? { command: ['eval', 'validate', name, '--repo', repo], why: 'shows each package against the current export' } : null,
  };
}

// Content identity of a package: runs compare results only between equal
// packages. The kit is part of it, because a changed adapter or stand-in
// changes what a run measures. Task.md is prose and is left out. A package
// that lists its shared verifier modules (shared in checks.json) counts only
// those of the kit's verifier/ (kitOf), here and in every digest below.
const taskDigest = (directory, kit) => digest([...lines(directory, executed(directory, 'Task.md')), ...kitOf(kit, directory).lines].join('\n'));

// What a run executes of a package: the task digest without the fixtures
// (runLines). Two runs, a loop and its packages, and the failures counted for
// the same code compare this, so a reviewer's counterexample added to a
// package keeps it the same package.
const runDigest = (directory, kit) => digest([...runLines(directory), ...kitOf(kit, directory).lines].join('\n'));

// What the fixtures of `eval check` are proved for: every file of the package
// and the kit, checks.json without its binding to a Spec (boundFree), but
// harness.json and the adapter modules at the kit's root (adapterOnly) and the
// package's own harness.json, which no fixture runs; a module an environment
// file reaches stays (kept). An edit to the adapter alone, or a re-binding,
// keeps the proof.
const proofDigest = (directory, kit, kept) => digest([...packageLines(directory, { fixtures: true, form: 'proof' }), ...kitProofLines(kitOf(kit, directory), kept)].join('\n'));

// What the probe of `eval check` is proved for besides the run digest: the
// proof digest without the fixtures, which the probe's nop agent never runs
// either. A fixture's own proof rests on it and on the fixture
// (fixtureDigest).
const probeDigest = (directory, kit, kept) => digest([...packageLines(directory, { fixtures: false, form: 'proof' }), ...kitProofLines(kitOf(kit, directory), kept)].join('\n'));

// What a package checks: checks.json without its fixtures and its binding to
// a Spec, every other file of tests/ and of each step's tests/ but the
// fixtures (test.sh, the shipped helper, tests/shared/, code tests and judges),
// and the kit's verifier/ folder, or the modules of it the package lists
// (kitOf). A reviewer's verdict on a line rests on
// these, so `eval review` keeps it while they stay as they were, also when the
// adapter, the environment, the input or the export the package is bound to
// changed.
function checkDigest(directory, kit) {
  const inTests = (relative) => /^(?:steps\/[^/]+\/)?tests\//.test(relative) && !/^(?:steps\/[^/]+\/)?tests\/fixtures\//.test(relative);
  const own = executed(directory, 'Task.md').flatMap((file) => {
    const relative = relativeOf(directory, file);
    if (!inTests(relative)) return [];
    const content = readFileSync(file);
    const form = /(?:^|\/)tests\/checks\.json$/.test(relative) ? boundFree(content.toString('utf8'), { fixtures: false }) : null;
    return [`${relative}\n${digest(form ?? content)}`];
  });
  return digest([...own, ...kitOf(kit, directory).verifier.map((line) => `kit/verifier/${line}`)].join('\n'));
}

// The code patch of a fixture, which a code test must fail on: the path
// fixture.patch gives, under tests/fixtures/, or tests/fixtures/NAME.patch,
// or tests/fixtures/NAME/code.patch; null when there is none.
export function fixturePatch(directory, fixture) {
  const base = path.join(directory, 'tests/fixtures');
  const candidates = [
    ...(nonempty(fixture?.patch) ? [path.resolve(directory, fixture.patch)] : []),
    path.join(base, `${fixture?.name}.patch`),
    path.join(base, String(fixture?.name), 'code.patch'),
  ];
  return candidates.find((file) => within(base, file) && isFile(file)) ?? null;
}

// What one fixture is: its script, its code patch, the scripts of its steps
// under tests/fixtures/NAME/, the results it expects and its kind. Its proof
// holds while this and the probe digest of the package stay as they were, so
// a fixture added or changed since, such as a reviewer's counterexample, runs
// alone. The case summary lists it by fixture (fixture_digests).
export function fixtureDigest(directory, fixture) {
  const base = path.join(directory, 'tests/fixtures');
  const read = (file) => { try { return digest(readFileSync(file)); } catch { return null; } };
  const script = read(path.join(base, `${fixture.name}.sh`));
  const patch = read(nonempty(fixture.patch) ? path.resolve(directory, fixture.patch) : path.join(base, `${fixture.name}.patch`));
  let steps = [];
  try {
    steps = readdirSync(path.join(base, fixture.name)).sort().map((file) => {
      try { return `${file}\n${digest(readFileSync(path.join(base, fixture.name, file)))}`; } catch { return file; }
    });
  } catch { /* one script for the package */ }
  const expect = Object.fromEntries(Object.entries(fixture.expect ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  return digest(JSON.stringify({ script, patch, steps, expect, kind: fixture.kind ?? null }));
}

// Whether the last `eval check` of a package proved its fixtures for the
// package as it is: by the proof digest when both sides have one, else by the
// task digest, which covers every file. item is the package as eval validate
// lists it.
export function fixturesProvedFor(last, item) {
  // Cloud records always have individual proofs. A matching package digest
  // cannot stand in for a missing fixture, even if every remaining row passed.
  if (last?.provider === 'instabox') {
    const digests = item?.fixture_digests;
    return nonempty(last.proof_digest) && last.proof_digest === item?.proof_digest && record(digests)
      && Array.isArray(last.fixtures) && last.fixtures.length === Object.keys(digests).length
      && new Set(last.fixtures.map((entry) => entry.name)).size === last.fixtures.length
      && last.fixtures.every((entry) => Object.hasOwn(digests, entry.name) && entry.fixture_digest === digests[entry.name]);
  }
  return nonempty(last?.proof_digest) && nonempty(item?.proof_digest)
    ? last.proof_digest === item.proof_digest : Boolean(last) && last.task_digest === item?.task_digest;
}

// What a run executes of the evals: every file of each package and of the
// kit by its digest, and each package's task digest and run digest, the ones
// validateEval reports. Task.md, PROJECT.md, Python caches and leftovers are
// left out, as they are from the task digest. Every package is listed, ready
// or not. Read-only, with no validation, so a run can take it at its start
// and again at its end.
export function evalSnapshot(repo, name) {
  const kit = readKit(repo);
  // Each line is a path, a newline and a digest; a path may hold a newline.
  const files = (entries, prefix = '') => Object.fromEntries(entries.map((entry) => {
    const at = entry.lastIndexOf('\n');
    return [entry.slice(prefix.length, at), entry.slice(at + 1)];
  }));
  const items = readCases(path.join(eddDirectory(repo, name), 'evals'));
  return {
    packages: Object.fromEntries(items.map((item) => [item.id, files(lines(item.directory, executed(item.directory, 'Task.md')))])),
    kit: files(kit.lines, 'kit/'),
    task_digest: Object.fromEntries(items.map((item) => [item.id, taskDigest(item.directory, kit)])),
    run_digest: Object.fromEntries(items.map((item) => [item.id, runDigest(item.directory, kit)])),
    // What each package checks (checkDigest), which a reviewer's verdicts rest on.
    check_digest: Object.fromEntries(items.map((item) => [item.id, checkDigest(item.directory, kit)])),
  };
}

// The files that differ between two eval snapshots: { packages: { id: [file]
// or 'added' or 'removed' }, kit: [file] }, each list sorted.
export function evalFilesChanged(before, after) {
  const differ = (first = {}, second = {}) => [...new Set([...Object.keys(first), ...Object.keys(second)])]
    .filter((file) => first[file] !== second[file]).sort();
  const ids = [...new Set([...Object.keys(before?.packages ?? {}), ...Object.keys(after?.packages ?? {})])].sort();
  const packages = {};
  for (const id of ids) {
    const was = before?.packages?.[id];
    const now = after?.packages?.[id];
    const changed = !was ? 'added' : !now ? 'removed' : differ(was, now);
    if (typeof changed === 'string' || changed.length) packages[id] = changed;
  }
  return { packages, kit: differ(before?.kit, after?.kit) };
}

// The user's checks confirmation of a change, and the reviewer's answers it
// is recorded from. Both are committed beside the packages.
export const confirmationFile = (repo, name) => path.join(eddDirectory(repo, name), 'confirmed.json');
// The formats of a confirmation entry this release reads. 1.1 adds the tier
// of the run plan and a budget in run minutes; a 1.0 entry is of the full
// tier and keeps its wall-clock minutes.
const CONFIRMATION_VERSIONS = ['1.0', '1.1'];
export const reviewFile = (repo, name) => path.join(eddDirectory(repo, name), 'review.json');

// The id of a confirmation entry: the digest of what it records, without its
// id and the entries before it. A hand edit makes the id no longer match.
export function confirmationId(entry) {
  const { id, earlier, ...content } = entry;
  return digest(JSON.stringify(content));
}

// Files named in a message: the first ten, then how many more.
const named = (files) => (files.length > 10 ? `${files.slice(0, 10).join(', ')} and ${files.length - 10} more` : files.join(', '));

// confirmed.json as it is: { file, record, entries, gap }. entries are the
// confirmations it holds, newest first, each without earlier. gap is
// confirmation_unreadable when the file is no JSON object, and
// confirmation_invalid when an entry's id no longer matches its content. No
// file gives no entries and no gap. Read-only.
export function readConfirmation(repo, name) {
  const file = confirmationFile(repo, name);
  const shown = `.genesis/edd/${name}/confirmed.json`;
  const none = { file, record: null, entries: [], gap: null };
  if (!existsSync(file)) return none;
  const unreadable = (why) => ({ ...none, gap: gapOf('confirmation_unreadable', 'confirmation', 'agent', 'artifact',
    `${shown} cannot be read (${why}). It holds the user's checks confirmation, which Git keeps.`, { path: shown }) });
  let stored;
  try { stored = readJSON(file); } catch (error) { return unreadable(error.message); }
  if (!record(stored)) return unreadable('it is not a JSON object');
  const { earlier, ...top } = stored;
  const entries = [top, ...[...(Array.isArray(earlier) ? earlier : [])].reverse()];
  // An entry of a format this release does not know was written by a newer
  // one, whose rules may be stricter: it is neither read nor rewritten.
  const unknown = entries.find((entry) => record(entry) && !CONFIRMATION_VERSIONS.includes(entry.schema_version));
  if (unknown) {
    return { ...none, gap: gapOf('confirmation_newer', 'confirmation', 'agent', 'technical',
      `${shown} holds a confirmation with schema_version ${JSON.stringify(unknown.schema_version ?? null)}, which this release of genesis-edd does not know: a newer release wrote it. This release neither reads nor rewrites the file.`,
      { path: shown, schema_version: unknown.schema_version ?? null }) };
  }
  const broken = entries.find((entry) => !record(entry) || entry.id !== confirmationId(entry));
  return { file, record: stored, entries,
    gap: broken === undefined ? null : gapOf('confirmation_invalid', 'confirmation', 'agent', 'artifact',
      `${shown} was edited by hand: the id of the entry of ${record(broken) ? broken.confirmed?.at ?? 'unknown date' : 'unknown date'} no longer matches its content.`, { path: shown }) };
}

// The newest confirmation of a Spec export, or null.
export const latestConfirmation = (entries, spec) => entries.find((entry) => entry?.spec?.sha256 === spec) ?? null;

// Whether the packages of a confirmation entry are those of a record that
// keeps its digests by package: the same ids, each the same package
// (samePackage).
const samePackages = (packages, holder) => {
  const ids = Object.keys(packages ?? {});
  return ids.length === Object.keys(holder?.task_digest ?? {}).length
    && ids.every((id) => Object.hasOwn(holder.task_digest, id) && samePackage({ task: packages[id]?.task_digest ?? null, run: packages[id]?.run_digest ?? null }, digestsAt(holder, id)));
};

// The newest confirmation of a Spec export whose packages are those of a
// record that keeps its digests by package, such as a run, or null.
export const confirmationOf = (entries, spec, holder) => entries.find((entry) => entry?.spec?.sha256 === spec && samePackages(entry.packages, holder)) ?? null;

// The confirmation entry with this id, or null.
export const confirmationById = (entries, id) => (id ? entries.find((entry) => entry?.id === id) ?? null : null);

// How the packages as an eval snapshot has them differ from a confirmation:
// { matches, spec_differs, packages: [{ id, change: changed, added or removed,
// files }], kit: [files] }. matches is true when the confirmation is of this
// Spec export and every package is the one confirmed (samePackage): a
// fixture added since keeps it.
export function confirmationMatch(entry, snapshot, spec) {
  const confirmed = { packages: Object.fromEntries(Object.entries(entry?.packages ?? {}).map(([id, item]) => [id, item?.files ?? {}])), kit: entry?.kit?.files ?? {} };
  const files = evalFilesChanged(confirmed, snapshot);
  const ids = [...new Set([...Object.keys(entry?.packages ?? {}), ...Object.keys(snapshot.task_digest)])].sort();
  const packages = ids.flatMap((id) => {
    const was = entry?.packages?.[id];
    const now = snapshot.task_digest[id];
    if (was && now !== undefined && samePackage({ task: was.task_digest ?? null, run: was.run_digest ?? null }, digestsAt(snapshot, id))) return [];
    const listed = files.packages[id];
    return [{ id, change: !was ? 'added' : now === undefined ? 'removed' : 'changed', files: Array.isArray(listed) ? listed : [] }];
  });
  const differs = entry?.spec?.sha256 !== spec;
  return { matches: !differs && !packages.length, spec_differs: differs, packages, kit: files.kit };
}

// The files a confirmationMatch names, for a message: <case>/<file>, a
// package added or removed since, and kit/<file>.
export const matchFiles = (match) => [...match.packages.flatMap((entry) => (entry.change === 'changed'
  ? entry.files.map((file) => `${entry.id}/${file}`) : [`${entry.id}/ (${entry.change})`])), ...match.kit.map((file) => `kit/${file}`)];

// Why a loop does not start on these checks: the gap checks_unconfirmed when
// no confirmation of this Spec export covers the packages as they are, or
// null. The user's decision; name, when given, adds the file's path.
export function unconfirmedGap(entries, spec, snapshot, { name = null } = {}) {
  const where = name ? { path: `.genesis/edd/${name}/confirmed.json` } : {};
  const gap = (message, facts = {}) => gapOf('checks_unconfirmed', 'confirmation', 'user', 'business', message, { ...where, ...facts });
  const latest = latestConfirmation(entries, spec);
  if (!latest) {
    return entries.length
      ? gap(`The latest checks confirmation is of another Spec export (${short(entries[0]?.spec?.sha256)}); none is of this one (${short(spec)}). Only the user confirms the checks.`, { confirmed_spec: entries[0]?.spec?.sha256 ?? null })
      : gap('The user has not confirmed the checks of this Spec export. Only the user confirms them; a loop runs only on checks the user confirmed.');
  }
  const match = confirmationMatch(latest, snapshot, spec);
  if (match.matches) return null;
  const ids = match.packages.map((entry) => entry.id);
  return gap(`${ids.join(', ')} changed since the user confirmed the checks (${named(matchFiles(match))}). A loop runs only on the checks the user confirmed, so the revision is the user's to confirm.`,
    { cases: ids, files: matchFiles(match) });
}

// The checks confirmation of a Spec export as it stands now: what
// readConfirmation gives, with latest (the newest confirmation of this export,
// or null), match (confirmationMatch of it), current (latest when it covers
// the packages as they are) and unconfirmed (unconfirmedGap). An unreadable
// or invalid file gives no confirmation at all. Read-only.
export function checksConfirmation(repo, name, spec, snapshot = evalSnapshot(repo, name)) {
  const read = readConfirmation(repo, name);
  const latest = read.gap ? null : latestConfirmation(read.entries, spec);
  const match = latest ? confirmationMatch(latest, snapshot, spec) : null;
  return { ...read, snapshot, latest, match, current: match?.matches ? latest : null, unconfirmed: read.gap ? null : unconfirmedGap(read.entries, spec, snapshot, { name }) };
}

// The folder under checks/<case>/ that holds the probe of `eval check`. A
// fixture's name is kebab-case, so it never takes this one.
export const PROBE_FOLDER = '_probe';

// The Python client has verified the VM receipt before publishing a trial.
// Retain the compressed artifact outside logs/ without duplicating its bytes;
// project only public fields, never the job scope or runner credentials.
const cloudIdentity = ({ job, input_sha256, service_bindings }) => ({ job, input_sha256, service_bindings,
  mode: 'eval', source: 'cloud', runtime: 'instabox' });
const proofFile = (index) => `cloud-${index + 1}.tgz`;
export function savePackageProof(call) {
  const cloud_attempts = Array.from({ length: call.attempts }, (_, index) => {
    const folder = localPath(call.logs, `attempt-${index + 1}`);
    const state = readJSON(localPath(folder, 'job.json'));
    const identity = cloudIdentity({ ...state.identity, job: state.job });
    const receipt = readJSON(localPath(folder, 'receipt.json'));
    validateCloudReceipt(receipt, identity, { requireResult: true });
    if (state.state !== 'complete' || receipt.error || state.identity.mode !== identity.mode
        || state.identity.source !== identity.source || state.identity.runtime !== identity.runtime) throw new Error('Incomplete Cloud proof.');
    const audit = Object.fromEntries(['result_sha256', 'vm_receipt_sha256', 'receipt_path', 'cleanup_verified',
      'machine_deleted', 'eval_count', 'runtime_ready', 'execution'].map((key) => [key, receipt.audit[key]]));
    linkSync(localPath(folder, 'result.tgz'), localPath(call.target, proofFile(index)));
    return { ...identity, stage: receipt.stage, audit };
  });
  if (new Set(cloud_attempts.map((row) => row.job)).size !== call.attempts
      || new Set(cloud_attempts.map((row) => row.input_sha256)).size !== 1) throw new Error('Invalid Cloud attempts.');
  return { proof: call.proof, cloud_attempts };
}

// Validation, review and incremental selection may read the same proof several
// times. Cache a successful inspection only for identical bytes AND metadata.
const inspectedProofs = new Set();
function cloudEvidence(folder, entry, proof, attempts) {
  const rows = entry.cloud_attempts;
  if (entry.execution?.status !== 'completed' || !Array.isArray(rows) || rows.length !== attempts
      || new Set(rows.map((row) => row.job)).size !== attempts) return false;
  return rows.every((receipt, index) => {
    if (receipt.error || receipt.input_sha256 !== rows[0].input_sha256) return false;
    const file = localPath(folder, proofFile(index));
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 128 * 1024 * 1024) return false;
    const data = readFileSync(file);
    if (digest(data) !== `sha256:${receipt.audit.result_sha256}`) return false;
    const key = digest(canonical([receipt, proof]));
    if (!inspectedProofs.has(key)) {
      inspectCloudResult(data, receipt, cloudIdentity(receipt), proof);
      if (inspectedProofs.size >= 512) inspectedProofs.delete(inspectedProofs.values().next().value);
      inspectedProofs.add(key);
    }
    return true;
  });
}

// Filter before either whole-package readiness or incremental reuse (including
// the per-fixture digest fallback). Untagged records are local Docker only.
// Merely relabelling a local summary cannot supply the staged Cloud proofs.
export function readCheckRecord(repo, name, id, { proofProvider } = {}) {
  try {
    const root = eddDirectory(repo, name);
    const directory = localPath(root, `checks/${id}`);
    const last = readJSON(localPath(directory, 'check.json'));
    if (!record(last)) return null;
    const provider = last.provider === undefined ? 'docker' : last.provider;
    if (proofProvider !== undefined && provider !== proofProvider) return null;
    if (provider === 'docker') {
      if (last.probe?.proof || last.fixtures?.some((entry) => entry?.proof)) return null;
      return last;
    }
    if (provider !== 'instabox' || last.case !== id || !Array.isArray(last.fixtures) || !nonempty(last.proof_digest)) return null;
    const task = localPath(root, `evals/${id}`);
    const declared = readJSON(localPath(task, 'tests/checks.json'));
    if (last.passed && ((!last.probe?.ok && declared.schema_version !== '1.0') || last.fixtures.some((entry) => entry.ok !== true))) return null;
    if (last.probe?.ok) {
      const proof = cloudProof(last.probe.proof, 'eval');
      if (proof.kind !== 'package_probe' || !cloudEvidence(localPath(directory, PROBE_FOLDER), last.probe, proof, 1)) return null;
    }
    const steps = packageSteps(task);
    for (const entry of last.fixtures) {
      if (!entry.ok) continue;
      if (!nonempty(entry.fixture_digest) || !record(entry.expect) || !Object.keys(entry.expect).length
          || Object.entries(entry.expect).some(([key, value]) => entry.got?.[key] !== value)
          || Object.values(entry.near_misses ?? {}).some((row) => row.failed.length)) return null;
      const proof = cloudProof(entry.proof, 'eval');
      if (proof.fixture !== entry.name || proof.kind !== (entry.kind === 'code_patch' ? 'package_patch' : 'package_fixture')) return null;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name) || (proof.steps && canonical(proof.steps) !== canonical(steps))) return null;
      const attempts = proof.kind === 'package_fixture' && declared.checks.some((check) => acrossAttempts(check) && entry.expect[check.id] === 'pass') ? 2 : 1;
      if (!cloudEvidence(localPath(directory, entry.name), entry, proof, attempts)) return null;
    }
    return last;
  } catch { return null; }
}

// Whether every fixture of a check record got the result it expects.
const fixturesPassed = (last) => (Array.isArray(last?.fixtures) ? last.fixtures.every((entry) => entry?.ok === true) : last?.passed === true);

// Why the fixtures of the last `eval check` do not prove a package as it is,
// or null: they are proved by proof digest, which covers every file but the
// adapter (fixturesProvedFor), or, for a record written before it, by task
// digest.
function fixtureStale(last, item) {
  if (!last) return 'it has not run';
  if (!fixturesProvedFor(last, item)) return fixturesMoved(last, item) ?? 'the package or the kit changed since it last ran';
  return fixturesPassed(last) ? null : `its last run did not prove ${(last.fixtures ?? []).filter((entry) => !entry?.ok).map((entry) => entry?.name).join(', ')}`;
}

// Why the fixtures do not prove a package when only fixtures moved since the
// last `eval check`, or null: the package without its fixtures is the one
// that check proved (probe digest), so `eval check` keeps every fixture that
// passed with its own digest unchanged and runs only the others.
function fixturesMoved(last, item) {
  const probe = item?.probe_digest;
  const was = Array.isArray(last?.fixtures) ? last.fixtures.filter(record) : null;
  if (!nonempty(probe) || !was || was.some((entry) => !nonempty(entry.fixture_digest))
    || !(last.probe?.probe_digest === probe || was.some((entry) => entry.package_digest === probe))) return null;
  const digests = record(item.fixture_digests) ? item.fixture_digests : {};
  const same = (fixture) => was.find((entry) => entry.name === fixture && entry.fixture_digest === digests[fixture]);
  const fresh = Object.keys(digests).filter((fixture) => !same(fixture));
  const failed = Object.keys(digests).filter((fixture) => same(fixture) && same(fixture).ok !== true);
  // A fixture kept as it was, but proved for another version of the package,
  // runs again for more than the fixtures.
  if (Object.keys(digests).some((fixture) => same(fixture) && same(fixture).package_digest !== probe)) return null;
  const gone = was.map((entry) => entry.name).filter((fixture) => !Object.hasOwn(digests, fixture));
  const names = (list, one, many) => `${list.length === 1 ? 'fixture' : 'fixtures'} ${list.join(', ')} ${list.length === 1 ? one : many}`;
  const parts = [...(fresh.length ? [`${names(fresh, 'was', 'were')} added or changed since it last ran`] : []),
    ...(gone.length ? [`${names(gone, 'was', 'were')} removed since it last ran`] : []),
    ...(failed.length ? [`${names(failed, 'did', 'did')} not get ${failed.length === 1 ? 'its' : 'their'} expected results when it last ran`] : [])];
  // Otherwise only a fixture's note, origin or then, or a file under
  // tests/fixtures/ that no fixture names, changed.
  if (!parts.length) parts.push('only fixture entries of checks.json or files under tests/fixtures/ changed since it last ran, none that a fixture\'s results rest on');
  const rerun = fresh.length + failed.length;
  // The probe has its own reason (probeStale) when it runs again too.
  return `${parts.join('; ')}. The rest of the package and the kit are as they were then, and of the fixtures \`eval check\` runs ${rerun ? `only ${rerun === 1 ? 'that one' : 'those'}` : 'none again'}`;
}

// Whether the probe of a check record still proves the package as it runs:
// the run digest it ran is the package's, or only harness.json, the adapter
// modules or the package's binding to a Spec changed since (probeDigest), and
// every gating check came out unknown in an attempt that completed. item is
// the package as eval validate lists it.
export const probeHolds = (last, item) => record(last?.probe) && last.probe.ok === true
  && (last.probe.run_digest === item?.run_digest || (nonempty(last.probe.probe_digest) && last.probe.probe_digest === item?.probe_digest));

// Why the probe does not prove a package as it runs, or null.
function probeStale(last, item) {
  if (probeHolds(last, item)) return null;
  const probe = record(last?.probe) ? last.probe : null;
  if (!probe) return 'the probe, a run with Harbor\'s nop agent in which every gating check but a code test must come out unknown, has not run';
  if (probe.run_digest !== item?.run_digest && !(nonempty(probe.probe_digest) && probe.probe_digest === item?.probe_digest)) return 'the package or the kit changed since the probe ran';
  if (probe.execution?.status !== 'completed') return `the probe did not complete (${probe.execution?.reason ?? 'no reason recorded'})`;
  return `the probe judged a result when nothing was done: ${(probe.unexpected ?? []).map((entry) => `${entry.check} ${entry.result}`).join(', ')}. Every gating check but a code test must come out unknown when the evaluated agent does nothing`;
}

// Whether a path is the folder or inside it.
export const within = (folder, file) => {
  const relative = path.relative(folder, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

// A text of a Compose file with its variables filled in as Compose fills
// them, for the variables whose value is known here (known, each of them set
// and not empty): ${NAME}, $NAME, ${NAME:-word}, ${NAME-word}, ${NAME:?word}
// and ${NAME?word} give the value of NAME; ${NAME:+word} and ${NAME+word}
// give word, filled in the same way; $$ is a dollar sign, and so is a $ that
// starts none of these. null when the text names any other variable or
// holds a form that cannot be read: nothing is guessed.
function interpolate(text, known) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '$') { out += text[index]; index += 1; continue; }
    const next = text[index + 1];
    if (next === '$') { out += '$'; index += 2; continue; }
    if (next === '{') {
      // The brace that closes this variable: those inside its word count.
      let depth = 1;
      let end = index + 2;
      for (; end < text.length && depth > 0; end += 1) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
      if (depth !== 0) return null;
      const parts = text.slice(index + 2, end - 1).match(/^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([\s\S]*))?$/);
      if (!parts || !Object.hasOwn(known, parts[1])) return null;
      const word = parts[2]?.endsWith('+') ? interpolate(parts[3], known) : known[parts[1]];
      if (word === null) return null;
      out += word;
      index = end;
      continue;
    }
    const bare = text.slice(index + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!bare) { out += '$'; index += 1; continue; }
    if (!Object.hasOwn(known, bare[0])) return null;
    out += known[bare[0]];
    index += 1 + bare[0].length;
  }
  return out;
}

// The variables of a Compose file whose value is known here: those Genesis
// sets during a trial (GENESIS_EDD_REPO, GENESIS_EDD_HARNESS), HOME, and,
// for a file read as part of a package, CONTEXT_DIR, which Harbor sets to
// the package's environment/ folder whatever the host holds under that name.
// replaced are the names the package's task.toml gives Compose a value for
// (taskContainers): Harbor hands Compose that value in place of the host's
// and of the one Genesis sets, so such a name is not known here. CONTEXT_DIR
// is Harbor's own and stays.
const knownVariables = (repo, kit, environment = null, replaced = []) => ({
  ...Object.fromEntries(Object.entries({ GENESIS_EDD_REPO: repo, GENESIS_EDD_HARNESS: kit, HOME: os.homedir() }).filter(([name]) => !replaced.includes(name))),
  ...(environment ? { CONTEXT_DIR: environment } : {}) });

// A path a Compose file gives, with the variables known here (interpolate)
// and a leading ~ resolved, or null when it names any other variable, whose
// value cannot be told here, or keeps a dollar sign. ~ is the folder HOME
// names, so it is not resolved where HOME is not known.
function resolveVariables(value, known) {
  const out = interpolate(value, known);
  if (out === null || out.includes('$')) return null;
  if (!/^~(?=\/|$)/.test(out)) return out;
  return Object.hasOwn(known, 'HOME') ? out.replace(/^~/, known.HOME) : null;
}

const remoteSource = (value) => /^[a-z][a-z0-9+.-]*:\/\/|^git@/i.test(value);
const isDockerfile = (file) => /^(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$|\.(?:dockerfile|Dockerfile|containerfile)$/.test(path.basename(file));

// What a Compose file hands its containers from the host, read as Compose
// reads it during a trial: merge keys, the variables Genesis sets, and
// relative paths from the file's folder, the project directory Harbor
// passes. environment is the environment/ folder of the package the file is
// read for, which ${CONTEXT_DIR} names in a trial; without it that variable
// is not resolved. replaced are the names that package's task.toml gives
// Compose a value for (knownVariables): a path that names one of them is
// not resolved, and the name counts among variables. { error, entries, builds, include, extended, mainBuild }.
// entries are [{ kind (context, additional_context, volume, config or
// secret), service, value, target }], target the resolved host path or null
// when a variable cannot be resolved; remote build contexts are left out.
// builds are [{ service, context, dockerfile, inline }], context null when
// it is remote or cannot be resolved. inline is the text of an inline
// Dockerfile as Compose hands it to the builder, its variables filled in
// (interpolate) and $$ a dollar sign; with a variable that cannot be
// resolved it is the text as written, and the build is unresolved. sockets
// are the services that set use_api_socket, which mounts the Docker socket
// into their containers. Compose's own tags, such as !reset, are not YAML's,
// so the parser's warnings about them are not shown.
//
// For the build identity of a package it says more, which nothing else
// reads: each build also has options (the keys its service gives the build
// besides context, dockerfile and dockerfile_inline), remote (its context is
// no host path) and unresolved (its context, its Dockerfile path or its
// inline Dockerfile has a variable that cannot be resolved); images are the
// services that name an image and build nothing, [{ service, image }];
// built the image names of the services that build one, [{ service, image
// }], which another service of the file may run; pulled the services whose
// pull_policy has Compose ask the registry for their image whatever is
// there (always, daily, weekly, every_<duration>, refresh: any policy but
// build, never, missing and if_not_present), so that a name a build of the
// file gave may run what the registry holds under it; profiles the services
// that set profiles, which run or not by what the host says
// (COMPOSE_PROFILES, COMPOSE_ENV_FILES, a .env file); env_files the files a
// service reads its environment from, [{ service, value, target }]; devices
// the named volumes bound to a host path, by name; extends whether any
// service extends another; variables the host variables the file names
// anywhere (hostVariablesIn), with those a service hands on by name alone
// (`environment: [NAME]`), among them CPUS, MEMORY and PREBUILT_IMAGE_NAME,
// which Harbor sets only for some packages (taskContainers); and mapping is
// false for a file that parses to something other than a mapping. A service
// whose build the file takes away (`build: !reset`) builds nothing here:
// resets names those services, mainReset says main is one, and such a
// service runs the image it names.
// An image mounted as a volume (`type: image`) is among images, with
// volume: true. outside names what a container is handed that no file here
// holds: `volume <name>` for an external volume, `volumes_from <container>`
// for the volumes of a container the file does not declare.
function composeOf(file, text, repo, kit, environment = null, replaced = []) {
  const empty = { error: null, entries: [], builds: [], include: false, extended: [], mainBuild: false,
    images: [], built: [], pulled: [], profiles: [], sockets: [], env_files: [], devices: [], extends: false, variables: [], mapping: true, resets: [], mainReset: false, outside: [] };
  let compose;
  try { compose = parse(text, { merge: true, logLevel: 'error' }); } catch (error) { return { ...empty, error: error.message.split('\n')[0] }; }
  if (!record(compose)) return { ...empty, mapping: compose === null || compose === undefined };
  const folder = path.dirname(file);
  const known = knownVariables(repo, kit, environment, replaced);
  const resolve = (value) => {
    const resolved = resolveVariables(value, known);
    return resolved === null ? null : path.resolve(folder, resolved);
  };
  const entries = [];
  const builds = [];
  const extended = [];
  const images = [];
  const built = [];
  const pulled = [];
  const profiles = [];
  const sockets = [];
  const envFiles = [];
  const passed = [];
  const outside = [];
  let extendsAny = false;
  const resets = resetBuilds(text, compose);
  const add = (kind, service, value) => {
    if (typeof value !== 'string' || remoteSource(value)) return;
    entries.push({ kind, service, value, target: resolve(value) });
  };
  const services = record(compose.services) ? compose.services : {};
  for (const [id, service] of Object.entries(services)) {
    if (!record(service)) continue;
    if (record(service.extends) && typeof service.extends.file === 'string') extended.push({ service: id, file: service.extends.file });
    if (service.extends !== undefined && service.extends !== null) extendsAny = true;
    const build = resets.includes(id) ? null : service.build;
    if (typeof service.image === 'string') (build === undefined || build === null ? images : built).push({ service: id, image: service.image });
    if (service.pull_policy !== undefined && service.pull_policy !== null && !['build', 'never', 'missing', 'if_not_present'].includes(service.pull_policy)) pulled.push(id);
    if (service.profiles !== undefined && service.profiles !== null && !(Array.isArray(service.profiles) && !service.profiles.length)) profiles.push(id);
    if (service.use_api_socket !== undefined && service.use_api_socket !== null && service.use_api_socket !== false) sockets.push(id);
    // A name with no value takes the value the variable has on the host.
    if (Array.isArray(service.environment)) passed.push(...service.environment.filter((entry) => typeof entry === 'string' && !entry.includes('=')).map((entry) => entry.trim()));
    else if (record(service.environment)) passed.push(...Object.entries(service.environment).filter(([, value]) => value === null).map(([key]) => key));
    for (const given of Array.isArray(service.volumes_from) ? service.volumes_from : []) {
      if (typeof given === 'string' && given.startsWith('container:')) outside.push(`volumes_from ${given.slice('container:'.length).split(':')[0]}`);
    }
    for (const given of [service.env_file].flat()) {
      const value = record(given) ? given.path : given;
      if (typeof value === 'string') envFiles.push({ service: id, value, target: resolve(value) });
    }
    if (typeof build === 'string' || record(build)) {
      const value = typeof build === 'string' ? build : (build.context ?? '.');
      add('context', id, value);
      const context = typeof value === 'string' && !remoteSource(value) ? resolve(value) : null;
      if (record(build)) {
        const extra = build.additional_contexts;
        const values = record(extra) ? Object.values(extra) : Array.isArray(extra) ? extra.map((entry) => (typeof entry === 'string' ? entry.replace(/^[^=]+=/, '') : entry)) : [];
        // An image, an OCI layout or another service's build is no host path.
        for (const entry of values) if (typeof entry === 'string' && !/^(?:docker-image|oci-layout|service|target):/i.test(entry)) add('additional_context', id, entry);
      }
      const written = record(build) && typeof build.dockerfile_inline === 'string' ? build.dockerfile_inline : null;
      const filled = written === null ? null : interpolate(written, known);
      const inline = filled ?? written;
      const given = record(build) && typeof build.dockerfile === 'string' ? build.dockerfile : 'Dockerfile';
      const resolved = resolveVariables(given, known);
      const remote = typeof value !== 'string' || remoteSource(value);
      builds.push({ service: id, context, dockerfile: inline === null && context !== null && resolved !== null ? path.resolve(context, resolved) : null, inline,
        options: record(build) ? Object.keys(build).filter((key) => !['context', 'dockerfile', 'dockerfile_inline'].includes(key)).sort() : [],
        remote, unresolved: (!remote && context === null) || (inline === null && resolved === null) || (written !== null && filled === null) });
    }
    for (const volume of Array.isArray(service.volumes) ? service.volumes : []) {
      if (typeof volume === 'string') {
        // SOURCE:TARGET[:MODE]; a named volume's source holds no path.
        const parts = volume.split(':');
        if (parts.length > 1 && /^[./~$]/.test(parts[0])) add('volume', id, parts[0]);
      } else if (record(volume) && typeof volume.source === 'string' && (volume.type === 'bind' || (volume.type === undefined && /^[./~$]/.test(volume.source)))) {
        add('volume', id, volume.source);
      } else if (record(volume) && volume.type === 'image' && typeof volume.source === 'string') {
        images.push({ service: id, image: volume.source, volume: true });
      }
    }
  }
  for (const [kind, key] of [['config', 'configs'], ['secret', 'secrets']]) {
    for (const [id, entry] of Object.entries(record(compose[key]) ? compose[key] : {})) {
      if (record(entry) && typeof entry.file === 'string') add(kind, id, entry.file);
    }
  }
  const devices = Object.entries(record(compose.volumes) ? compose.volumes : {})
    .filter(([, entry]) => record(entry) && record(entry.driver_opts) && entry.driver_opts.device !== undefined && entry.driver_opts.device !== null).map(([id]) => id);
  // A config or a secret may also take its content from a host variable.
  const named = [compose.configs, compose.secrets].flatMap((group) => Object.values(record(group) ? group : {}))
    .flatMap((entry) => (record(entry) && typeof entry.environment === 'string' ? [entry.environment] : []));
  // A volume made outside the file is filled by whatever made it.
  for (const [id, entry] of Object.entries(record(compose.volumes) ? compose.volumes : {})) {
    if (record(entry) && entry.external !== undefined && entry.external !== null && entry.external !== false) outside.push(`volume ${id}`);
  }
  const main = record(services.main) && !resets.includes('main') ? services.main : null;
  return { error: null, entries, builds, include: compose.include !== undefined, extended,
    mainBuild: Boolean(main) && main.build !== undefined && main.build !== null,
    images, built, pulled, profiles, sockets, env_files: envFiles, devices, extends: extendsAny,
    variables: [...new Set([...hostVariablesIn(compose, replaced), ...named, ...passed].filter((variable) => !Object.hasOwn(known, variable) && !HARBOR_VARIABLES.includes(variable)))].sort(), mapping: true,
    resets, mainReset: resets.includes('main'), outside: [...new Set(outside)].sort() };
}

// The services whose build a Compose file takes away with Compose's own
// !reset tag, which the YAML parser reads as an ordinary empty value: main
// then runs the image the file names for it, not one built from
// environment/Dockerfile. A reset written where the services merge it from
// (an anchor, an extension field) counts for every service of the file that
// is left with no build of its own. compose is the parsed file.
function resetBuilds(text, compose) {
  if (!text.includes('!reset')) return [];
  const services = record(compose.services) ? compose.services : {};
  const found = new Set();
  let elsewhere = false;
  try {
    const document = parseDocument(text, { merge: true, logLevel: 'silent' });
    const tagged = (node) => (isAlias(node) ? node.resolve(document) : node)?.tag === '!reset';
    visit(document, { Pair(_, pair, ancestors) {
      if (!isScalar(pair.key) || pair.key.value !== 'build' || !tagged(pair.value)) return;
      // services > <id> > build: the pair of the service, its mapping, and
      // the pair and mapping of services above them.
      const [top, of, , owner] = [ancestors.at(-5), ancestors.at(-4), ancestors.at(-3), ancestors.at(-2)];
      const direct = ancestors.length === 6 && isMap(top) && isPair(of) && isScalar(of.key) && of.key.value === 'services' && isPair(owner) && isScalar(owner.key);
      if (direct) found.add(String(owner.key.value));
      else elsewhere = true;
    } });
  } catch { return []; }
  if (elsewhere) {
    for (const [id, service] of Object.entries(services)) {
      if (record(service) && (service.build === null || service.build === '' || (record(service.build) && !Object.keys(service.build).length))) found.add(id);
    }
  }
  return [...found].filter((id) => Object.hasOwn(services, id));
}

// The variables Genesis sets for every run, and HOME: a path or a value that
// names only these is known here.
const SET_VARIABLES = ['GENESIS_EDD_REPO', 'GENESIS_EDD_HARNESS', 'HOME'];

// The variables Harbor itself sets for every Compose call of a trial in
// Docker, over whatever the host holds under these names: the package's
// environment/ folder and the name it gives main's image. They are no host
// variables. Only CONTEXT_DIR is a path that is known here (knownVariables):
// a path that names MAIN_IMAGE_NAME is not resolved. Every other name
// Harbor knows it sets only for some trials: CPUS, MEMORY and
// PREBUILT_IMAGE_NAME by what task.toml says (taskContainers), and the six
// names of its log folders (ENV_VERIFIER_LOGS_PATH, HOST_AGENT_LOGS_PATH
// and the like) only for a trial that is given a host mount, which no run
// of this CLI asks for. Compose fills such a name from the host.
const HARBOR_VARIABLES = ['CONTEXT_DIR', 'MAIN_IMAGE_NAME'];

// The host variables a text names as Compose would fill them in: ${NAME},
// ${NAME:-default} and $NAME, also inside the braces of another variable
// (${HOME:+${NAME}}), $$ being a literal dollar sign unless literal is
// false. Those Genesis sets, HOME and those Harbor sets for every trial
// (HARBOR_VARIABLES) are not among them, but one of the first three that
// is among replaced, the names a task.toml gives Compose a value for, is:
// its value is not the one known here.
export function hostVariablesOf(text, { literal = true, replaced = [] } = {}) {
  const found = new Set();
  for (const match of (literal ? text.replaceAll('$$', '') : text).matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if ((!SET_VARIABLES.includes(match[1]) || replaced.includes(match[1])) && !HARBOR_VARIABLES.includes(match[1])) found.add(match[1]);
  }
  return [...found];
}

// The host variables a parsed Compose file names anywhere in a key or a
// value (hostVariablesOf).
function hostVariablesIn(compose, replaced = []) {
  const found = new Set();
  const read = (text) => hostVariablesOf(text, { replaced }).forEach((variable) => found.add(variable));
  const walk = (value) => {
    if (typeof value === 'string') read(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (record(value)) for (const [key, entry] of Object.entries(value)) { read(key); walk(entry); }
  };
  walk(compose);
  return [...found];
}

// The sources a Dockerfile copies from its build context: what COPY and ADD
// name, but those of another stage or image (--from) and URLs, and the
// sources RUN --mount binds from the context. Each as written.
export function copySources(text) {
  const sources = [];
  for (const raw of text.replace(/\\[ \t]*\r?\n/g, ' ').split(/\r?\n/)) {
    const line = raw.trim();
    const instruction = line.match(/^(COPY|ADD|RUN)\s+(.*)$/i);
    if (!instruction) continue;
    const word = instruction[1].toUpperCase();
    let rest = instruction[2];
    if (word === 'RUN') {
      for (const mount of rest.matchAll(/--mount=(\S+)/g)) {
        const options = Object.fromEntries(mount[1].split(',').map((part) => {
          const at = part.indexOf('=');
          return at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)];
        }));
        if ((options.type ?? 'bind') !== 'bind' || options.from) continue;
        sources.push(options.source ?? options.src ?? '.');
      }
      continue;
    }
    const flags = [];
    while (/^--\S+/.test(rest)) {
      const [flag] = rest.match(/^--\S+/);
      flags.push(flag);
      rest = rest.slice(flag.length).trimStart();
    }
    if (flags.some((flag) => /^--from=/i.test(flag)) || rest.startsWith('<<')) continue;
    let args = [];
    if (rest.startsWith('[')) {
      try { const list = JSON.parse(rest); if (Array.isArray(list)) args = list.map(String); } catch { args = []; }
    } else args = rest.split(/\s+/).filter(Boolean);
    if (args.length < 2) continue;
    for (const source of args.slice(0, -1)) if (!remoteSource(source)) sources.push(source);
  }
  return sources;
}

// A COPY source pattern as a regular expression over paths relative to the
// context: * and ? stay within one folder, ** spans any number of folders,
// none included.
function globRegex(pattern) {
  const parts = pattern.split('/');
  const text = parts.map((segment, index) => {
    const last = index === parts.length - 1;
    if (segment === '**') return last ? '.*' : '(?:.*/)?';
    const shaped = segment.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\[!/g, '[^').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
    return last ? shaped : `${shaped}/`;
  }).join('');
  return new RegExp(`^${text}$`);
}

// A COPY source as written, without a leading ./ and a trailing /.
const cleanSource = (source) => source.replace(/^\.\/+/, '').replace(/\/+$/, '');

// Whether a COPY source, against its build context base, takes the file or
// folder target into the image: the source names it, a folder that holds it,
// or a pattern that matches it or a folder above it. A source with a
// variable is taken to copy the whole context.
function copyTakes(base, source, target) {
  if (!within(base, target)) return false;
  const clean = cleanSource(source);
  if (clean.includes('$') || !clean || clean === '.') return true;
  if (/[*?[]/.test(clean)) {
    const regex = globRegex(clean);
    const segments = relativeOf(base, target).split('/');
    return segments.some((_, index) => regex.test(segments.slice(0, index + 1).join('/')));
  }
  return within(path.resolve(base, clean), target);
}

// Whether a COPY source, against its build context base, takes anything of
// folder into the image: the whole context when it lies inside folder, a
// source that names folder, a folder above it or anything in it, or a
// pattern that can match one of those. A pattern with a wildcard before its
// last part, such as **, is taken to reach everything in the context.
function copyReaches(base, source, folder) {
  if (within(folder, base)) return true;
  if (!within(base, folder)) return false;
  const clean = cleanSource(source);
  if (clean.includes('$') || !clean || clean === '.') return true;
  const parts = clean.split('/');
  if (!/[*?[]/.test(clean)) {
    const resolved = path.resolve(base, clean);
    return within(resolved, folder) || within(folder, resolved);
  }
  if (parts.slice(0, -1).some((part) => /[*?[]/.test(part))) return true;
  const prefix = parts.slice(0, -1).join('/');
  if (prefix && within(folder, path.resolve(base, prefix))) return true;
  return copyTakes(base, source, folder);
}

// The Dockerfiles a package's environment builds, each with its context:
// [{ file (or null for an inline one), text, context }]. A build Compose
// gives, from the package's environment files and the kit's, and the
// package's own environment/Dockerfile when its docker-compose.yaml gives
// main no build, which Harbor then builds from environment/.
function buildsOf(composes, directory) {
  const found = [];
  for (const { builds } of composes) {
    for (const build of builds) {
      if (build.inline !== null) found.push({ file: null, text: build.inline, context: build.context });
      else if (build.dockerfile && isFile(build.dockerfile)) {
        try { found.push({ file: build.dockerfile, text: readFileSync(build.dockerfile, 'utf8'), context: build.context }); } catch { /* unreadable */ }
      }
    }
  }
  const own = path.join(directory, 'environment/Dockerfile');
  const mainBuilt = composes.some((entry) => entry.own && entry.mainBuild);
  if (!mainBuilt && isFile(own)) {
    try { found.push({ file: own, text: readFileSync(own, 'utf8'), context: path.dirname(own) }); } catch { /* unreadable */ }
  }
  return found;
}

// The environment files of a package and of the kit, parsed: [{ file, own,
// text, yaml, compose }], own for the package's own files. Each is read as
// Compose would read it in a trial of that package, the names its task.toml
// gives Compose a value for among what is not known (composeOf).
function environmentFiles(repo, kit, directory) {
  const replaced = taskContainers(directory).env;
  return [...listFiles(path.join(directory, 'environment')).map((file) => ({ file, own: true })), ...kit.environment.map((file) => ({ file, own: false }))]
    .flatMap(({ file, own }) => {
      const yaml = /\.ya?ml$/.test(file);
      if (!yaml && !isDockerfile(file)) return [];
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { return []; }
      return [{ file, own, text, yaml, compose: yaml ? composeOf(file, text, repo, kit.directory, path.join(directory, 'environment'), replaced) : null }];
    });
}

// The Compose file of a package as a run reads it, for the build identity
// of the package: its own environment/docker-compose.yaml, the one file of
// the package Harbor hands Compose, parsed (composeOf), or null when the
// package has none. No other YAML file under the package's environment/ or
// the kit's is a Compose file of the run: one reaches Compose only through
// include or extends, which composeOf names. A file that is there and
// cannot be read has an error, like one that cannot be parsed. A variable
// Genesis sets that the package's task.toml sets again for Compose is not
// resolved (taskContainers). tree is what
// ${GENESIS_EDD_REPO} names in that run: the project, unless the run rebuilt
// its start code elsewhere. Read-only.
export function packageCompose(repo, directory, tree = repo) {
  const file = path.join(directory, 'environment/docker-compose.yaml');
  const read = (text) => composeOf(file, text, tree, kitDirectory(repo), path.dirname(file), taskContainers(directory).env);
  try { return read(readFileSync(file, 'utf8')); } catch (error) { return error.code === 'ENOENT' ? null : { ...read(''), error: 'it cannot be read' }; }
}

// A text with its variables filled in as Compose fills them, for the user's
// consent to a run, where what matters is what Compose finds under each
// name. lookup says it: a text is the value, undefined says the name is not
// set, and null that it is set to a value not known here, which is taken
// not to be empty. Read as Compose reads them: `$NAME` and `${NAME}` give
// the value, or nothing when the name is not set; `${NAME:-word}` gives
// word when the name is not set or empty and `${NAME-word}` when it is not
// set; `${NAME:+word}` gives word when the name is set and not empty and
// `${NAME+word}` when it is set; `${NAME:?word}` and `${NAME?word}` give the
// value, and Compose stops when the name is not set, or for the first form
// empty. A word is filled in the same way, and only where Compose takes
// it, so a variable inside a branch that is not taken is not read. `$$` is
// a dollar sign. { value, stops }: value is the text filled in, or null
// when it rests on a value not known here or holds a form Compose cannot
// read; stops are the names Compose stops for. This is not the reading of
// the build identity (interpolate), which knows no unset name.
function composeFill(text, lookup) {
  const stops = new Set();
  let known = true;
  const fill = (part) => {
    let out = '';
    let index = 0;
    while (index < part.length) {
      if (part[index] !== '$') { out += part[index]; index += 1; continue; }
      const next = part[index + 1];
      if (next === '$') { out += '$'; index += 2; continue; }
      let name;
      let operator = null;
      let word = '';
      let end;
      if (next === '{') {
        // The brace that closes this variable: those inside its word count.
        let depth = 1;
        end = index + 2;
        for (; end < part.length && depth > 0; end += 1) depth += part[end] === '{' ? 1 : part[end] === '}' ? -1 : 0;
        const parts = depth === 0 ? part.slice(index + 2, end - 1).match(/^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([\s\S]*))?$/) : null;
        if (!parts) { known = false; out += '$'; index += 1; continue; }
        [, name, operator = null, word = ''] = parts;
      } else {
        const bare = part.slice(index + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
        if (!bare) { out += '$'; index += 1; continue; }
        [name] = bare;
        end = index + 1 + name.length;
      }
      const value = lookup(name);
      const set = value !== undefined;
      const filled = set && value !== '';
      // With a colon the form asks whether the name holds something, without one whether it is set.
      const holds = operator?.startsWith(':') ? filled : set;
      const own = () => {
        if (value === null) known = false;
        return value ?? '';
      };
      if (operator === null) out += own();
      else if (operator.endsWith('-')) out += holds ? own() : fill(word);
      else if (operator.endsWith('+')) out += holds ? fill(word) : '';
      else if (holds) out += own();
      else stops.add(name);
      index = end;
    }
    return out;
  };
  const value = fill(text);
  return { value: known && !stops.size ? value : null, stops: [...stops] };
}

// The lines of an env file that give a name a value, as Compose reads such
// a file: [{ key, text, plain }], text the value as written, without its
// quotes or a comment after it, and plain for a value in single quotes,
// which Compose takes as it stands. A comment, a blank line and a name
// alone are no such line.
function envAssignments(body) {
  const lines = [];
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*[=:][ \t]*(.*)$/);
    if (!match) continue;
    const [, key, raw] = match;
    const quote = raw[0] === '\'' || raw[0] === '"' ? raw[0] : null;
    const close = quote ? raw.indexOf(quote, 1) : -1;
    if (quote) lines.push({ key, text: close < 0 ? raw.slice(1) : raw.slice(1, close), plain: quote === '\'' });
    else lines.push({ key, text: raw.replace(/(?:^|[ \t]+)#.*$/, '').trim(), plain: false });
  }
  return lines;
}

// The Compose calls Harbor makes in a trial of a package, by what each is
// given: [{ folder, env, sets }]. folder is the project directory of the
// call, whose docker-compose.yaml and .env Compose reads; env is the env
// table of the environment table the call is made with, whose values
// Harbor hands Compose as variables and writes into a Compose file of its
// own; sets are the variables Harbor sets from that table (harborSets).
//
// The first is the call of the containers the evaluated agent runs in:
// environment/ and task.toml's [environment]. A verifier with an
// environment of its own (separateVerifier), the task's or a step's, has a
// call of its own: its folder is the tests/ folder of the step or of the
// task when that folder holds a Dockerfile or a docker-compose.yaml or its
// verifier's environment table names an image, and environment/ otherwise;
// its table is the environment table of the step's verifier, else of the
// task's verifier, else the task's [environment]. So a name [environment.env]
// gives a value for is not given to a verifier whose own table leaves it out.
// Where a verifier of its own is declared in a way that is not read here,
// every folder it could be built from counts, with a table that gives
// nothing.
function composeCalls(directory) {
  let task = {};
  try { task = parseToml(readFileSync(path.join(directory, 'task.toml'), 'utf8')); } catch { /* nothing is given */ }
  const table = (value) => (record(value) ? value : {});
  const imageOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const environment = table(table(task).environment);
  const main = path.join(directory, 'environment');
  const call = (folder, config, image) => ({ folder, env: table(config.env), sets: harborSets(config, image) });
  const calls = [call(main, environment, imageOf(environment.docker_image))];
  const top = table(table(task).verifier);
  const modeOf = (verifier) => (verifier.environment_mode !== undefined ? verifier.environment_mode : verifier.environment !== undefined ? 'separate' : null);
  const defined = (folder) => ['Dockerfile', 'docker-compose.yaml'].some((name) => isFile(path.join(folder, name)));
  const steps = Array.isArray(table(task).steps) ? task.steps.map(table) : [];
  for (const step of steps.length ? steps : [null]) {
    const own = step ? table(step.verifier) : {};
    if ((modeOf(own) ?? modeOf(top) ?? 'shared') === 'shared') continue;
    const config = record(own.environment) ? own.environment : record(top.environment) ? top.environment : environment;
    const places = [...(step && typeof step.name === 'string' ? [[own.environment, path.join(directory, 'steps', step.name, 'tests')]] : []), [top.environment, path.join(directory, 'tests')]];
    const place = places.map(([given, folder]) => ({ folder, image: imageOf(table(given).docker_image) })).find((entry) => entry.image || defined(entry.folder));
    calls.push(place ? call(place.folder, config, place.image) : call(main, config, imageOf(environment.docker_image)));
  }
  if (calls.length === 1 && taskContainers(directory).verifier) {
    for (const folder of [main, path.join(directory, 'tests'), ...stepFolders(directory).map((step) => path.join(directory, 'steps', step, 'tests'))]) calls.push(call(folder, {}, null));
  }
  return calls;
}

// What Compose sets itself for every call Harbor makes: the project name
// Harbor passes it, over whatever the host holds under that name.
const COMPOSE_VARIABLES = ['COMPOSE_PROJECT_NAME'];
const TASK_FILE = 'task.toml';

// What a package asks the host for through Compose, for the user's consent
// to a run. Harbor starts Compose with its own environment, and Compose
// fills from it every variable a file it reads names, whatever task.toml
// declares for Harbor to resolve, so such a name is declared by the package
// as one of task.toml is. { variables, stops }.
//
// variables are the host variables Compose reads in any call Harbor makes
// for the package (composeCalls), [{ name, required, in, needs }] by name:
//
// - those the docker-compose.yaml of the call's folder names, as the build
//   identity reads them (composeOf): `$NAME`, `${NAME}` and its forms, also
//   inside the braces of another variable, a name alone in a service's
//   `environment`, and a config or a secret filled from the environment;
// - a value passed by name alone in two more places: a build argument
//   without a value, and a line of an env file that holds a name and no
//   `=`. Compose takes both from the host;
// - those the values of an env file a service reads name, wherever that
//   file is, when it can be read. A path that names a host variable is
//   read as Compose reads it when that variable is left out: with its
//   default;
// - those the values of the folder's .env name: Compose reads that file
//   for the variables the host does not hold, and fills its values from
//   the host;
// - the same for every Compose file that one takes in with `include` or
//   `extends`, and those they take in, where the path can be resolved
//   here, with the .env beside an included file or the env files its
//   include names;
// - those a value of the call's env table names in a text Harbor does not
//   resolve itself: a template inside a longer text, and the default of a
//   whole-value template. Harbor writes each value of that table into a
//   Compose file of its own, under the environment of main, and Compose
//   fills that file like any other.
//
// A Compose file that cannot be parsed here is read as text for its `$`
// forms, so that a file Compose itself reads is not taken to name nothing.
//
// Left out, for each call by itself: the variables Genesis sets and HOME,
// those Harbor and Compose set for every call, those Harbor sets from the
// call's table (harborSets), and every name that table gives Compose a
// value for: Harbor hands Compose that value over the host's, so the
// host's is not what Compose reads, and what that value takes from the
// host is declared in task.toml. A name one call is given and another
// reads from the host is a host variable.
//
// in says where the package names the variable, as paths from its folder:
// task.toml, the docker-compose.yaml or the .env of a call's folder; what a
// Compose file takes in and the env files it reads count under that file.
//
// stops(state) says what Compose would stop for, [{ name, in }] by name,
// when the host variables are as state says of each (composeFill's lookup:
// undefined for one that is left out or not set, '' for one set and
// empty, null for one set): a variable named as `${NAME:?message}` or
// `${NAME?message}` where Compose takes that form, and one that fills a
// secret or a config a service mounts, which Compose stops for when it
// makes the container. A name the folder's .env gives a value is set by it
// where the host does not hold it. required says stops names the variable
// when every host variable is left out, and needs where. Read-only.
export function composeDemands(repo, directory) {
  const kit = kitDirectory(repo);
  const shown = (file) => path.relative(directory, file).split(path.sep).join('/');
  const readText = (file) => { try { return statSync(file).isFile() ? readFileSync(file, 'utf8') : null; } catch { return null; } };
  const names = new Map();
  const add = (name, source) => { if (name) names.set(name, (names.get(name) ?? new Set()).add(source)); };
  const calls = composeCalls(directory).map((call) => {
    const replaced = Object.keys(call.env);
    const given = new Set([...SET_VARIABLES, ...HARBOR_VARIABLES, ...COMPOSE_VARIABLES, ...call.sets, ...replaced]);
    const known = knownVariables(repo, kit, call.folder, replaced);
    const named = (list, source) => { for (const name of list) if (!given.has(name)) add(name, source); };
    // What Compose fills: texts, the defaults of whole-value templates of
    // the table, which it fills when Harbor did not find the variable, and
    // the variables a mounted secret or config is filled from.
    const texts = [];
    const defaults = [];
    const mounted = [];
    for (const value of Object.values(call.env)) {
      if (typeof value !== 'string') continue;
      // A whole-value template, as Harbor reads one.
      const whole = /^\$\{([^}:]+)(?::-(.*))?\}$/.exec(value);
      if (!whole) texts.push({ text: value, source: TASK_FILE });
      else if (whole[2] !== undefined) defaults.push({ name: whole[1], text: whole[2] });
      named(hostVariablesOf(whole ? whole[2] ?? '' : value, { replaced }), TASK_FILE);
    }
    // An env file: the names its values and its bare lines take from the host.
    const envFile = (body, source) => {
      named(hostVariablesOf(body, { literal: false, replaced }), source);
      named([...body.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*$/gm)].map((match) => match[1]), source);
      return envAssignments(body);
    };
    const dotenv = path.join(call.folder, '.env');
    const own = readText(dotenv);
    const lines = own === null ? [] : envFile(own, shown(dotenv));
    // What Compose finds under a name in this call, the host being as state says.
    const found = (state) => {
      const file = new Map();
      const stops = [];
      const lookup = (name) => {
        if (Object.hasOwn(known, name)) return known[name];
        if (given.has(name)) return null;
        const held = state(name);
        return held !== undefined ? held : file.get(name);
      };
      // A line of .env may name the lines before it.
      for (const line of lines) {
        const filled = line.plain ? { value: line.text, stops: [] } : composeFill(line.text, lookup);
        for (const name of filled.stops) stops.push({ name, source: shown(dotenv) });
        file.set(line.key, filled.value);
      }
      return { lookup, stops };
    };
    const unset = found(() => undefined).lookup;
    // A path a Compose file gives, from the folder of that file, as Compose
    // reads it when every host variable is left out, or null.
    const pathOf = (value, file) => {
      if (typeof value !== 'string' || remoteSource(value)) return null;
      const filled = composeFill(value, unset).value;
      if (filled === null || (/^~(?=\/|$)/.test(filled) && !Object.hasOwn(known, 'HOME'))) return null;
      return path.resolve(path.dirname(file), filled.replace(/^~(?=\/|$)/, () => known.HOME));
    };
    const seen = new Set();
    const visit = (file, source) => {
      // A file takes in another at most a few times over; a ring of them ends here.
      if (seen.has(file) || seen.size >= 32) return;
      seen.add(file);
      const text = readText(file);
      if (text === null) return;
      const compose = composeOf(file, text, repo, kit, call.folder, replaced);
      let parsed = null;
      try { parsed = parse(text, { merge: true, logLevel: 'error' }); } catch { /* read as text below */ }
      if (compose.error || !compose.mapping || !record(parsed)) {
        named(hostVariablesOf(text, { replaced }), source);
        texts.push({ text, source });
        return;
      }
      named(compose.variables, source);
      const walk = (value) => {
        if (typeof value === 'string') texts.push({ text: value, source });
        else if (Array.isArray(value)) value.forEach(walk);
        else if (record(value)) for (const [key, entry] of Object.entries(value)) { texts.push({ text: key, source }); walk(entry); }
      };
      walk(parsed);
      for (const service of Object.values(record(parsed.services) ? parsed.services : {})) {
        if (!record(service)) continue;
        const args = record(service.build) ? service.build.args : null;
        // A build argument with no value takes the value the variable has on the host.
        if (Array.isArray(args)) named(args.filter((entry) => typeof entry === 'string' && !entry.includes('=')).map((entry) => entry.trim()), source);
        else if (record(args)) named(Object.entries(args).filter(([, value]) => value === null).map(([key]) => key), source);
        // A secret or a config the service mounts that is filled from the environment.
        for (const key of ['secrets', 'configs']) {
          for (const entry of Array.isArray(service[key]) ? service[key] : []) {
            const id = record(entry) ? entry.source : entry;
            const from = record(parsed[key]) && typeof id === 'string' && record(parsed[key][id]) ? parsed[key][id].environment : null;
            if (typeof from === 'string') mounted.push({ name: from, source });
          }
        }
      }
      const read = (target) => {
        const body = target === null ? null : readText(target);
        if (body !== null) for (const line of envFile(body, source)) if (!line.plain) texts.push({ text: line.text, source });
      };
      for (const entry of compose.env_files) read(pathOf(entry.value, file));
      // The files this one takes in, each read from its own folder.
      for (const entry of [parsed.include ?? []].flat()) {
        const paths = [record(entry) ? entry.path ?? [] : entry].flat().map((value) => pathOf(value, file)).filter((target) => target !== null);
        for (const target of paths) visit(target, source);
        // An included file is read with the env files its include names, or the .env of its folder.
        const folder = record(entry) && entry.project_directory !== undefined ? pathOf(entry.project_directory, file) : paths.length ? path.dirname(paths[0]) : null;
        if (record(entry) && entry.env_file !== undefined) for (const value of [entry.env_file].flat()) read(pathOf(value, file));
        else if (folder !== null) read(path.join(folder, '.env'));
      }
      for (const entry of compose.extended) {
        const target = pathOf(entry.file, file);
        if (target !== null) visit(target, source);
      }
    };
    const top = path.join(call.folder, 'docker-compose.yaml');
    visit(top, shown(top));
    return { found, texts, defaults, mounted };
  });
  // task.toml first, then the other files by name.
  const ordered = (sources) => [...new Set(sources)].sort((a, b) => (a === TASK_FILE ? -1 : b === TASK_FILE ? 1 : a.localeCompare(b)));
  const stops = (state) => {
    const stopped = new Map();
    const stop = (name, source) => stopped.set(name, [...(stopped.get(name) ?? []), source]);
    for (const call of calls) {
      const { lookup, stops: early } = call.found(state);
      for (const entry of early) stop(entry.name, entry.source);
      for (const { text, source } of call.texts) for (const name of composeFill(text, lookup).stops) stop(name, source);
      // Harbor looks for the variable of a whole-value template in its own environment alone.
      for (const { name, text } of call.defaults) if (state(name) === undefined) for (const inner of composeFill(text, lookup).stops) stop(inner, TASK_FILE);
      for (const { name, source } of call.mounted) if (lookup(name) === undefined) stop(name, source);
    }
    return [...stopped].sort(([a], [b]) => a.localeCompare(b)).map(([name, sources]) => ({ name, in: ordered(sources) }));
  };
  const bare = stops(() => undefined);
  for (const entry of bare) for (const source of entry.in) add(entry.name, source);
  const variables = [...names].sort(([a], [b]) => a.localeCompare(b)).map(([name, sources]) => {
    const needs = bare.find((entry) => entry.name === name)?.in ?? [];
    return { name, required: needs.length > 0, in: ordered([...sources]), needs };
  });
  return { variables, stops };
}

// The host variables Compose reads in a trial of a package, and whether
// Compose stops for each when none is passed (composeDemands):
// [{ name, required }], by name. Read-only.
export const composeHostVariables = (repo, directory) => composeDemands(repo, directory).variables.map(({ name, required }) => ({ name, required }));

// The ignore file BuildKit reads for a Dockerfile in place of the
// .dockerignore of its build context: <the Dockerfile's name>.dockerignore
// beside it. The classic builder reads the context's only. { file, text },
// or null when the Dockerfile has none, as an inline Dockerfile never has.
function ownIgnore(dockerfile) {
  if (!dockerfile) return null;
  const file = `${dockerfile}.dockerignore`;
  if (!existsSync(file)) return null;
  try { return { file, text: readFileSync(file, 'utf8') }; } catch { return { file, text: '' }; }
}

// Why a build from the project root with this Dockerfile (null for an inline
// one) would hold .genesis, or null when it leaves it out: the project's
// .dockerignore does not keep .genesis out (genesisRule), or the Dockerfile
// has an ignore file of its own that does not, which BuildKit reads in the
// project's place. Both have to, since which builder runs is the machine's.
// { file (the ignore file, null for the project's), gap }.
function rootBuildGap(dockerignore, dockerfile) {
  const project = genesisRuleGap(dockerignore);
  if (project) return { file: null, gap: project };
  const own = ownIgnore(dockerfile);
  const gap = own ? genesisRuleGap(own.text) : null;
  return gap ? { file: own.file, gap } : null;
}

// What the evaluated program must never read: every change's records and
// packages under .genesis/edd/, and the kit's verifier/ folder. The rest of
// the kit, such as its environment/ folder, harness.json and the adapter, is
// not among them.
function protectedRoots(repo, kit) {
  const edd = path.join(repo, '.genesis', 'edd');
  let entries = [];
  try { entries = readdirSync(edd).filter((entry) => path.join(edd, entry) !== kit); } catch { /* no records yet */ }
  return [...entries.map((entry) => path.join(edd, entry)), path.join(kit, 'verifier')];
}

// The kit's root modules that the environment of a package reaches: copied
// into an image by a Dockerfile it builds, or handed to a container as a
// mount, a config, a secret or an additional build context. A stand-in may
// run such a module, so the package's proofs rest on it. When a path cannot
// be resolved, every root module is kept. A set of file names.
function environmentKeeps(repo, kit, directory, dockerignore) {
  const roots = ownFiles(kit.directory).filter((file) => path.dirname(file) === kit.directory && file.endsWith('.py'));
  if (!roots.length) return new Set();
  const files = environmentFiles(repo, kit, directory);
  const composes = files.filter((entry) => entry.yaml && entry.compose && !entry.compose.error).map((entry) => ({ ...entry.compose, own: entry.own }));
  const unresolved = composes.some((compose) => compose.entries.some((entry) => entry.target === null));
  if (unresolved) return new Set(roots.map((file) => path.basename(file)));
  const handed = composes.flatMap((compose) => compose.entries.filter((entry) => entry.kind !== 'context').map((entry) => entry.target));
  const builds = buildsOf(composes, directory);
  const kept = new Set();
  for (const file of roots) {
    if (handed.some((target) => within(target, file))) { kept.add(path.basename(file)); continue; }
    for (const { text, context, file: dockerfile } of builds) {
      if (context === null) continue;
      // A build from the project root that leaves .genesis out copies nothing of the kit.
      if (context === repo && !rootBuildGap(dockerignore, dockerfile)) continue;
      if (copySources(text).some((source) => copyTakes(context, source, file))) { kept.add(path.basename(file)); break; }
    }
  }
  return kept;
}

// Where the environment of a package could hand the evaluated program, or a
// stand-in that could pass it on, what decides its result: a build context,
// an additional build context, a bind mount in the short or the long syntax,
// a config or a secret that holds the project root, a folder above it or
// .genesis/edd, or names checks.json; a path given by a variable that cannot
// be resolved; a service that sets use_api_socket, which mounts the host's
// Docker socket; a COPY that takes .genesis/edd or the kit's verifier/ into an
// image; a text that names checks.json, ../tests or ../solution. A build from
// the project root counts unless it leaves .genesis out (rootBuildGap): by
// the project's .dockerignore and by the Dockerfile's own ignore file when
// it has one; where the path of its Dockerfile has a variable that cannot
// be resolved, whether it has one cannot be told, and the build counts. A
// build from the kit's root counts only by what it copies. [{ file,
// message, service?, source? }], file relative to the project. Read-only.
function environmentExposures(context, directory) {
  const { repo, kit, dockerignore } = context;
  const roots = context.protected;
  const ownEnvironment = path.join(directory, 'environment');
  const shown = (file) => relativeOf(repo, file);
  const reaches = (target) => roots.some((root) => within(root, target) || within(target, root));
  const found = [];
  const files = environmentFiles(repo, kit, directory);
  for (const { file, own, text, yaml, compose } of files) {
    if (/checks\.json|(?:^|[\s"'/])(?:\.\.\/)+(?:tests|solution)\b/m.test(text)) {
      found.push({ file: shown(file), message: `${shown(file)} names checks.json, ../tests or ../solution: expected results and the reference solution stay out of the evaluated program's reach.` });
    }
    if (!yaml) continue;
    if (compose.error) {
      if (own) found.push({ file: shown(file), message: `${shown(file)} cannot be parsed (${compose.error}), so what it hands the containers cannot be read.` });
      continue;
    }
    if (compose.include) found.push({ file: shown(file), message: `${shown(file)} includes other Compose files, whose mounts and build contexts are not read here.` });
    for (const entry of compose.extended) {
      found.push({ file: shown(file), service: entry.service, message: `${shown(file)}: service ${entry.service} extends a service of ${entry.file}, whose mounts and build contexts are not read here.` });
    }
    for (const service of compose.sockets) {
      found.push({ file: shown(file), service, message: `${shown(file)}: service ${service} sets use_api_socket, which mounts the host's Docker socket into its containers, through which a container can mount any host path, the project included.` });
    }
    for (const entry of compose.entries) {
      const what = { context: 'builds from', additional_context: 'has the additional build context', volume: 'mounts', config: 'hands as a config', secret: 'hands as a secret' }[entry.kind];
      const where = `${shown(file)}: ${entry.kind === 'config' || entry.kind === 'secret' ? `${entry.kind} ${entry.service}` : `service ${entry.service}`} ${what} ${entry.value}`;
      const report = (why) => found.push({ file: shown(file), service: entry.service, source: entry.value, message: `${where}, ${why}.` });
      const { target } = entry;
      if (target === null) { report('a path with a variable this cannot resolve, so whether it reaches the project root, .genesis or a package\'s tests cannot be told'); continue; }
      if (entry.kind === 'volume' && path.basename(target) === 'docker.sock') { report('the host\'s Docker socket, through which a container can mount any host path, the project included'); continue; }
      if (target !== repo && within(target, repo)) { report('which holds the whole project, .genesis included'); continue; }
      if (target === repo) {
        if (entry.kind === 'context') {
          const build = compose.builds.find((given) => given.service === entry.service);
          const open = rootBuildGap(dockerignore, build?.dockerfile ?? null);
          const ignore = open?.file ? `${shown(open.file)}, which BuildKit reads in place of the project's .dockerignore,` : 'the project\'s .dockerignore';
          if (open) report(`the project root, and ${ignore} ${open.gap}, so every package's tests and the user's records would be in the image`);
          // A Dockerfile that is no inline text and whose path is not
          // known here may have an ignore file of its own beside it.
          else if (build && build.inline === null && build.dockerfile === null) {
            report('the project root, with a Dockerfile named by a path with a variable this cannot resolve, so whether that Dockerfile has an ignore file of its own (<Dockerfile name>.dockerignore beside it), which BuildKit reads in place of the project\'s .dockerignore, cannot be told');
          }
        }
        else report(`the project root, which holds .genesis; ${entry.kind === 'additional_context' ? 'an additional build context is not read with the project\'s .dockerignore here' : 'a mount is not filtered by .dockerignore'}`);
        continue;
      }
      if (within(ownEnvironment, target) || (entry.kind === 'context' && target === kit.directory)) continue;
      if (reaches(target)) { report('which reaches .genesis/edd, where the packages\' tests, the kit\'s verifier code and the user\'s records are'); continue; }
      if (path.basename(target) === 'checks.json') report('a checks.json');
    }
  }
  const composes = files.filter((entry) => entry.yaml && entry.compose && !entry.compose.error).map((entry) => ({ ...entry.compose, own: entry.own }));
  for (const build of buildsOf(composes, directory)) {
    const { context } = build;
    // A build from the project root is judged by its ignore files above, one
    // from the package's own environment/ cannot reach anything else, and one
    // from inside .genesis/edd is named above already.
    if (context === null || within(context, repo) || within(ownEnvironment, context) || roots.some((root) => within(root, context))) continue;
    const label = build.file ? shown(build.file) : 'an inline Dockerfile';
    for (const source of copySources(build.text)) {
      const taken = roots.filter((root) => copyReaches(context, source, root));
      if (taken.length) {
        found.push({ file: build.file ? shown(build.file) : shown(context), source, message: `${label} copies ${source} from ${shown(context) || '.'}, which takes ${taken.map(shown).join(', ')} into the image, where the evaluated program can read it.` });
      }
    }
  }
  return found;
}

// The places the environments of these packages and of the kit read the
// project directory from by a path of their own, not through
// ${GENESIS_EDD_REPO}: a build context, an additional build context, a bind
// mount, a config, a secret or an env file that resolves into the project
// outside .genesis/. A baseline on the rebuilt start code points
// ${GENESIS_EDD_REPO} at that code, so such a place would read the working
// directory instead. A path given by another variable cannot be resolved
// here and is named too. [{ file, path }], file relative to the project.
// Read-only.
export function projectReads(repo, name, ids) {
  const kit = kitDirectory(repo);
  const genesis = path.join(repo, '.genesis');
  // ${CONTEXT_DIR} is the environment/ folder of the package a file is
  // read for; in a file of the kit, which no one package owns, it is not
  // resolved.
  const environments = ids.map((id) => path.join(eddDirectory(repo, name), 'evals', id, 'environment'));
  const files = [...environments.flatMap((environment) => listFiles(environment).map((file) => ({ file, environment }))),
    ...listFiles(path.join(kit, 'environment')).map((file) => ({ file, environment: null }))].filter(({ file }) => /\.ya?ml$/.test(file));
  const found = [];
  for (const { file, environment } of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const { entries, env_files: envFiles } = composeOf(file, text, repo, kit, environment);
    const shown = relativeOf(repo, file);
    for (const entry of [...entries, ...envFiles]) {
      if (/\$\{?GENESIS_EDD_REPO\b/.test(entry.value)) continue;
      if (entry.target === null || (within(repo, entry.target) && !within(genesis, entry.target))) found.push({ file: shown, path: entry.value });
    }
  }
  return found;
}

// What a package's Task.md records: whether it is written, and the technical
// choices the Spec does not state, from its "Choices made here" section, one
// entry per line or list item.
function taskNotes(directory) {
  const file = path.join(directory, 'Task.md');
  if (!filled(file)) return { written: false, choices: [] };
  const choices = [];
  let inside = false;
  for (const line of readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (heading) { inside = /^choices made here\b/i.test(heading[1].trim()); continue; }
    const entry = inside ? line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim() : '';
    if (entry) choices.push(entry);
  }
  return { written: true, choices };
}

// What a fixture is made of: { patch, problems }. patch says it is a code
// patch, which a code test must fail on; problems what is wrong with its
// files. A package of one step gives a fixture a script at
// tests/fixtures/NAME.sh; a package with steps gives it one script per step,
// tests/fixtures/NAME/STEP.sh, and a step without one does nothing. A code
// patch is at the path fixture.patch gives, or tests/fixtures/NAME.patch, or
// tests/fixtures/NAME/code.patch. A fixture is a script or a patch: with
// both, kind says which.
function fixtureForm(directory, fixture, steps) {
  const base = path.join(directory, 'tests/fixtures');
  const folder = path.join(base, fixture.name);
  const inFolder = isDirectory(folder) ? ownFiles(folder).map((file) => relativeOf(folder, file)) : [];
  const single = isFile(path.join(base, `${fixture.name}.sh`));
  const patchFile = fixturePatch(directory, fixture);
  const stepScripts = inFolder.filter((file) => file.endsWith('.sh') && steps.includes(file.slice(0, -3)));
  const problems = [];
  const stray = inFolder.filter((file) => file !== 'code.patch' && !stepScripts.includes(file));
  if (stray.length) {
    problems.push(`tests/fixtures/${fixture.name}/ holds ${stray.join(', ')}, which ${steps.length
      ? `${stray.length === 1 ? 'is' : 'are'} neither code.patch nor STEP.sh for a step of this package (${steps.join(', ')})`
      : `${stray.length === 1 ? 'is' : 'are'} not code.patch; a package of one step keeps a fixture's script at tests/fixtures/${fixture.name}.sh`}`);
  }
  if (steps.length && single) problems.push(`a package with steps gives a fixture one script per step, tests/fixtures/${fixture.name}/STEP.sh, so tests/fixtures/${fixture.name}.sh never runs`);
  const script = steps.length ? stepScripts.length > 0 : single;
  if (fixture.kind === 'code_patch' && !patchFile) problems.push(`kind is code_patch, and there is no patch at tests/fixtures/${fixture.name}.patch or tests/fixtures/${fixture.name}/code.patch`);
  if (fixture.kind === 'script' && !script) problems.push(`kind is script, and there is no script${steps.length ? ` for a step at tests/fixtures/${fixture.name}/STEP.sh` : ` at tests/fixtures/${fixture.name}.sh`}`);
  if (fixture.kind === undefined && script && patchFile) problems.push('it has both a script and a code patch: a fixture stands in for the evaluated agent with a script or changes the application code with a patch, and kind says which');
  if (!script && !patchFile) {
    problems.push(steps.length ? `it has no script at tests/fixtures/${fixture.name}/STEP.sh for any step and no code patch`
      : `it has no script at tests/fixtures/${fixture.name}.sh and no code patch at tests/fixtures/${fixture.name}.patch`);
  }
  return { patch: fixture.kind === 'code_patch' || (fixture.kind !== 'script' && Boolean(patchFile) && !script), problems };
}

// A leading keyword of the Spec's Markdown left in a then; it names which.
const KEYWORD = /^\s*(?:-\s*)?(?:\*\*)?(THEN|AND|GIVEN|WHEN)(?:\*\*)?(?![A-Za-z0-9_])/i;
// A list of lines for a message.
const quoted = (texts) => texts.map((text) => `"${text}"`).join(', ');
// Harbor 0.27.0 copies what the adapter saved into main at /logs/agent before
// the verifier runs, and the evaluated program can write there too. The files
// that name it, relative to directory.
const AGENT_LOGS = /\/logs\/agent(?![A-Za-z0-9_-])/;
const AGENT_LOGS_TEXT = '/logs/agent. Harbor copies what the adapter saved there before the verifier runs, and the evaluated program can write there too, so it is no evidence. Read the evidence from where the program cannot reach it.';
const namesAgentLogs = (directory, files) => files.filter((file) => {
  try { return AGENT_LOGS.test(readFileSync(file, 'utf8')); } catch { return false; }
}).map((file) => relativeOf(directory, file));

// The helper's calls in a test.sh that record a check: [{ fn, id, program, seconds }].
const helperCalls = (text) => [...text.matchAll(/^[ \t]*(gate|note|gate_code|note_code|judge)[ \t]+["']?([A-Za-z0-9_-]+)["']?(?:[ \t]+["']?([^\s"']+)["']?)?(?:[ \t]+["']?(\d+)["']?)?/gm)]
  .map((match) => ({ fn: match[1], id: match[2], program: match[3] ?? null, seconds: match[4] === undefined ? null : Number(match[4]) }));

// The rules of checks.json 1.2, which the shipped check library judges from
// the evidence: the fields of each type beside type, and those it needs. An
// effect or no_effect rule is a matcher, whose service is checked with it.
const MATCHER_FIELDS = ['service', 'method', 'path', 'where', 'status', 'record'];
const RULE_FIELDS = {
  read: { required: ['service', 'collection', 'item'], allowed: ['service', 'collection', 'item', 'record'] },
  effect: { required: [], allowed: [...MATCHER_FIELDS, 'count', 'review_missing'] },
  no_effect: { required: [], allowed: MATCHER_FIELDS },
  order: { required: ['first', 'then'], allowed: ['first', 'then', 'every_then'] },
  chain: { required: ['steps'], allowed: ['steps'] },
  stable: { required: ['by', 'field'], allowed: [...MATCHER_FIELDS, 'by', 'field', 'across'] },
  state: { required: ['service', 'collection', 'key'], allowed: ['service', 'collection', 'key', 'key_field', 'where', 'absent', 'record'] },
  unchanged: { required: ['service'], allowed: ['service', 'except'] },
  reply: { required: ['where'], allowed: ['record', 'where'] },
  binding: { required: ['compare', 'left', 'right'], allowed: ['compare', 'left', 'right'] },
  all: { required: ['rules'], allowed: ['rules'] },
  any: { required: ['rules'], allowed: ['rules'] },
};
// The rules an all or any rule holds, at any depth, and the rule itself.
function childrenOf(rule) {
  const children = rule?.type === 'chain' ? rule.steps : ['all', 'any'].includes(rule?.type) ? rule.rules : null;
  return Array.isArray(children) ? children : [];
}
const ruleTree = (rule) => [rule, ...childrenOf(rule).flatMap(ruleTree)];
// What where may name: a field of a ledger record, or of a reply record.
const LEDGER_FIELDS = ['body', 'query', 'path', 'headers', 'response'];
// The fields of a ledger record where may name whole.
const WHOLE_FIELDS = ['path', 'method', 'body', 'response'];
const REPLY_FIELDS = ['exit_status', 'signal', 'stdout', 'stderr', 'stdin'];
// How equals and in compare: id is equal once "-" is dropped and case ignored;
// handle, once a leading @, u/ or /u/ is dropped and case ignored.
const COMPARES = ['exact', 'casefold', 'trim', 'number', 'id', 'handle', 'resource_url', 'instant', 'rich_text'];
const CONDITIONS = `a plain value, or one of {"equals": value, "compare": ${COMPARES.join('|')}}, {"in": [values], "compare": ...}, {"not": value}, {"present": true|false}, {"contains": value}, {"mentions": "text" or ["text", ...], "compare": "casefold"}, {"some": where}, {"between": [low, high], "compare": "instant" or "decimal"}`;
const statusCode = (value) => Number.isInteger(value) && value >= 100 && value <= 599;
// A status a matcher accepts: a class such as "2xx", or a code.
const statusOf = (value) => (typeof value === 'string' && /^[1-5]xx$/.test(value)) || statusCode(value);
const countOf = (value) => Number.isInteger(value) && value >= 0;

// Only unconditional bounds can disprove a stability requirement. An `any`
// branch, a narrower filter or a success-only count may leave room for retries.
function stabilityProblems(check, siblings) {
  const problems = [];
  for (const stable of requiredRules(check.rule).filter((rule) => rule?.type === 'stable')) {
    for (const other of siblings) {
      if (!other || (other !== check && other.role !== 'gating')) continue;
      for (const limit of requiredRules(other.rule)) {
        if (!['effect', 'no_effect'].includes(limit?.type) || limit.service !== stable.service) continue;
        const max = limit.type === 'no_effect' ? 0 : limit.count?.max ?? limit.count;
        const minimum = stable.across === 'attempts' ? 1 : 2;
        if (!countOf(max) || max >= minimum || (limit.path && limit.path !== stable.path)
            || (limit.method && limit.method !== '*' && limit.method !== stable.method)
            || (limit.record !== undefined && canonical(limit.record) !== canonical(stable.record))
            || (limit.status !== 'any' && canonical(limit.status ?? '2xx') !== canonical(stable.status ?? 'any'))
            || Object.entries(limit.where ?? {}).some(([field, test]) => canonical(stable.where?.[field]) !== canonical(test))) continue;
        problems.push({ code: 'stable_count_conflict', text: `stable needs ${minimum === 1 ? 'one observation per attempt' : 'two observations'} of ${stable.service} ${stable.path ?? '*'}, but ${other.id} permits at most ${max}. Use separate controlled observations or report insufficient evidence. Never force a retry.` });
      }
    }
  }
  return problems;
}
// The parts of a path in the stand-in's pattern syntax: {name} matches one
// segment, a final * the rest.
const pathParts = (text) => text.replace(/^\/+|\/+$/g, '').split('/');
const bindsAny = (part) => /^\{\w+\}$/.test(part);
// Whether two such paths can match one request.
function pathsMeet(first, second) {
  const [a, b] = [pathParts(first), pathParts(second)];
  for (let index = 0; ; index += 1) {
    if ((a[index] === '*' && index === a.length - 1) || (b[index] === '*' && index === b.length - 1)) return true;
    if (a[index] === undefined || b[index] === undefined) return a[index] === b[index];
    if (a[index] !== b[index] && !bindsAny(a[index]) && !bindsAny(b[index])) return false;
  }
}

// What is wrong with the where of a rule: [{ text }]. kind is ledger (a
// matcher's, by a field of the request or the answer, path.<name> a segment
// its path binds, path and method the request's own, as for one effect
// reached through several routes, body and response the whole of each), reply (a field of a reply record,
// stdout.json.<path> its stdout read as JSON) or state (a field of an item).
// A reply rule judges nothing but its where, which names a field therefore.
const isRef = (value) => record(value) && Object.hasOwn(value, '$ref');

function referenceProblems(value, bindings) {
  const [name, ...path] = typeof value.$ref === 'string' ? value.$ref.split('.') : [];
  const source = bindings?.get(name);
  if (!source || !path.length || !path.every(nonempty) || path.includes('*')) return ['a $ref names one field of an earlier named chain event'];
  if (Object.keys(value).some((key) => !['$ref', 'extract'].includes(key)) || (value.extract !== undefined
      && !(Array.isArray(value.extract) && value.extract.length === 2 && value.extract.every((s) => typeof s === 'string' && s.length)))) {
    return ['a $ref accepts only optional extract: [opening text, closing text]'];
  }
  return whereProblems({ [path.join('.')]: { present: true } }, source.type === 'reply' ? 'reply' : 'ledger', source.path).map(({ text }) => text);
}

function whereProblems(where, kind, boundPath, bindings, service) {
  if (!record(where) || (kind === 'reply' && !Object.keys(where).length)) return [{ text: `where maps a field to the condition it must meet: ${CONDITIONS}.` }];
  return Object.entries(where).flatMap(([field, condition]) => {
    const problems = [];
    const [root, ...rest] = field.split('.');
    const name = rest.join('.');
    const request = kind === 'ledger' && !WHOLE_FIELDS.includes(field)
      && !(service === 'web-replay' && field === 'target');
    if (request && (!LEDGER_FIELDS.includes(root) || !name)) problems.push(`where.${field}: a field of a ledger record is ${LEDGER_FIELDS.map((entry) => `${entry}.<name>`).join(', ')}, or ${WHOLE_FIELDS.join(', ')}`);
    else if (request && root === 'path' && !(nonempty(boundPath) && (pathParts(boundPath).includes(`{${name}}`) || (name === '_rest' && pathParts(boundPath).at(-1) === '*')))) problems.push(`where.${field}: the matcher's path binds no segment {${name}}${name === '_rest' ? ' (a final * binds the rest as _rest)' : ''}`);
    if (kind === 'reply' && !REPLY_FIELDS.includes(field) && !/^(stdout|stdin)\.json\.\S/.test(field)) problems.push(`where.${field}: a field of a reply record is ${REPLY_FIELDS.join(', ')} or stdout.json.<path>`);
    if (kind === 'state' && !field.split('.').every(nonempty)) problems.push(`where.${field}: a field of the item, dotted`);
    if (field.split('.').filter((step) => step === '*').length > 1) problems.push(`where.${field}: one * per field, for every item of one list`);
    if (record(condition)) {
      const keys = Object.keys(condition);
      if (keys.length === 1 && keys[0] === 'some' && record(condition.some) && Object.keys(condition.some).length) {
        problems.push(...whereProblems(condition.some, 'state', null, bindings).map(({ text }) => `where.${field}.some: ${text}`));
      } else if (keys.length === 2 && ['instant', 'decimal'].includes(condition.compare)
          && Array.isArray(condition.between) && condition.between.length === 2) {
        for (const bound of condition.between) {
          if (isRef(bound)) problems.push(...referenceProblems(bound, bindings));
          else if (!nonempty(bound)) problems.push(`where.${field}: time bounds are strings`);
        }
      } else {
        if (isRef(condition.equals)) problems.push(...referenceProblems(condition.equals, bindings));
        if (['instant', 'rich_text'].includes(condition.compare) && !(typeof condition.equals === 'string' || isRef(condition.equals))) {
          problems.push(`where.${field}: ${condition.compare} requires equals with a string or a reference`);
        }
        const compared = ['equals', 'in', 'mentions'].find((key) => keys.includes(key));
        const fits = compared ? keys.every((key) => [compared, 'compare'].includes(key)) && (condition.compare === undefined || COMPARES.includes(condition.compare))
            && (compared === 'equals' || (compared === 'in' ? Array.isArray(condition.in) && condition.in.length > 0
              : nonempty(condition.mentions) || (Array.isArray(condition.mentions) && condition.mentions.length > 0 && condition.mentions.every(nonempty))))
          : keys.length === 1 && (keys[0] === 'present' ? typeof condition.present === 'boolean' : ['not', 'contains'].includes(keys[0]));
        const identity = (v) => ['string', 'number', 'boolean'].includes(typeof v) ||
          (record(v) && (v.compare === undefined || COMPARES.includes(v.compare)) &&
            ((typeof v.equals === 'string' && Object.keys(v).every((key) => ['equals','compare'].includes(key))) ||
             (Array.isArray(v.in) && v.in.length && v.in.every(nonempty) && Object.keys(v).every((key) => ['in','compare'].includes(key)))));
        const literalRow = (value) => record(value) && Object.keys(value).length > 0
          && Object.entries(value).every(([key, v]) => key.length && !key.includes('.') && identity(v));
        const replyList = kind === 'reply' && field.startsWith('stdout.json.') && !field.split('.').includes('*');
        const receiptList = kind === 'ledger' && /^(body|response)\./.test(field) && !field.endsWith('.*');
        // Presence and nonblank selectors on a receipt must accompany a real
        // value constraint on the very same row. Never use them as identity.
        const receiptRow = (row) => record(row) && Object.values(row).some(identity)
          && Object.entries(row).every(([k, v]) => k.length && !k.includes('.') && (identity(v)
            || (record(v) && (v.present === true || v.nonblank === true) && Object.keys(v).length === 1)));
        const rows = ((replyList && literalRow(condition.row)) || (receiptList && receiptRow(condition.row)))
          && keys.every((key) => key === 'row' || (replyList && key === 'before' && literalRow(condition.before)));
        if (!fits && !rows) problems.push(`where.${field}: a condition is ${CONDITIONS}`);
      }
    }
    return problems.map((text) => ({ text: `${text}.` }));
  });
}

// A field rule_field_unknown checks against what a stand-in shows, without its
// root: of the request's body or query, or of the answer.
const ROOTED = /^(?:body|query|response)\.(.+)$/;
// The field names a stand-in shows (configs: the kit's config, then the
// package's seed data), for rule_field_unknown: each dotted path, list
// positions as #, of its items, of its routes' answers ("{items}" and
// "{item}" read as the items of the route's collection, each shaped by
// `each`) and of its operations' requests, and the fields its routes match
// on or fill in and its operations' rules read, each without its root. A
// {param} segment stands for any one segment.
function serviceFields(configs) {
  const names = new Set();
  const add = (name) => String(name).split('.').forEach((_, at, steps) => names.add(steps.slice(0, at + 1).join('.')));
  const rooted = (field) => { const name = String(field).match(ROOTED)?.[1]; if (name) add(name); };
  const items = new Map();
  for (const config of configs) {
    for (const [collection, list] of Object.entries(record(config.collections) ? config.collections : {})) {
      items.set(collection, [...(items.get(collection) ?? []), ...(Array.isArray(list) ? list : [])]);
    }
  }
  // context gives what "{items}" and "{item}" stand for in a route's answer.
  const walk = (value, prefix = '', context = {}) => {
    const many = value === '{items}';
    const template = many ? context.items : value === '{item}' ? context.item : undefined;
    if (template) {
      if (many && prefix) add(`${prefix}#`);
      template.forEach((item) => walk(item, many && prefix ? `${prefix}#.` : prefix, many ? { item: context.item } : {}));
    } else if (typeof value === 'string') for (const match of value.matchAll(/\{((?:body|query)\.[\w.]+)\}/g)) rooted(match[1]);
    else if (Array.isArray(value)) {
      if (prefix) add(`${prefix}#`);
      value.forEach((item) => walk(item, prefix ? `${prefix}#.` : '', context));
    } else if (record(value)) for (const [key, item] of Object.entries(value)) { add(`${prefix}${key}`); walk(item, `${prefix}${key}.`, context); }
  };
  const ruleNames = (rule) => {
    if (!record(rule)) return;
    const where = record(rule.where) ? Object.keys(rule.where) : [];
    if (rule.type === 'state') [...where, ...(nonempty(rule.key_field) ? [rule.key_field] : [])].forEach(add);
    else where.forEach(rooted);
    ruleNames(rule.first);
    ruleNames(rule.then);
    if (Array.isArray(rule.rules)) rule.rules.forEach(ruleNames);
  };
  for (const list of items.values()) walk(list);
  for (const config of configs) {
    for (const route of Array.isArray(config.routes) ? config.routes.filter(record) : []) {
      const own = items.get(route.collection) ?? [];
      if (route.frozen_html) for (const page of own) {
        if (typeof page?.path !== 'string') continue;
        for (const key of new URLSearchParams(page.path.split('?')[1]).keys()) add(key);
      }
      const shaped = route.each === undefined ? own : [route.each];
      if (record(route.when)) Object.keys(route.when).forEach(rooted);
      if (record(route.match)) Object.entries(route.match).forEach(([field, ref]) => { add(field); rooted(ref); });
      if (nonempty(route.key_from)) rooted(route.key_from);
      if (route.action === 'list' && nonempty(route.wrap) && route.body === undefined) walk(shaped, `${route.wrap}.`, { item: own });
      if (nonempty(route.answer_field)) own.forEach((item) => walk(item?.[route.answer_field]));
      walk(route.each, '', { item: own });
      walk(route.body, '', { items: shaped, item: own });
      for (const step of Array.isArray(route.sequence) ? route.sequence.filter(record) : []) walk(step.body);
    }
    for (const op of Object.values(record(config.operations) ? config.operations : {}).filter(record)) {
      ruleNames(op.rule);
      if (!record(op.request)) continue;
      walk(op.request.body);
      walk(op.request.form);
      if (record(op.request.query)) Object.keys(op.request.query).forEach(add);
      const query = typeof op.request.path === 'string' ? op.request.path.split('?')[1] : undefined;
      if (query) for (const key of new URLSearchParams(query).keys()) add(key);
    }
  }
  return names;
}

// Whether a stand-in shows a field (serviceFields gives its names), the
// field without its root. Its part before a json or mime step, which decodes
// a value, is what counts, list positions as #.
function knownField(names, field) {
  const steps = field.split('.').map((step) => (/^\d+$/.test(step) || step === '*' ? '#' : step));
  const decoded = steps.findIndex((step) => step === 'json' || step === 'mime');
  const name = (decoded > 0 ? steps.slice(0, decoded) : steps).join('.').replace(/^(?:#\.)+/, '');
  if (names.has(name)) return true;
  const pattern = (known) => new RegExp(`^${known.split('.').map((step) => (/^\{\w+\}$/.test(step) ? '[^.]+' : step.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('\\.')}$`);
  return [...names].some((known) => known.includes('{') && pattern(known).test(name));
}

// rule_field_unknown: a warning for a field of a rule that the stand-in of its
// service shows nowhere (knownField), as a field name a worker invented.
const unknownField = (field, service) => ({ text: `rule_field_unknown: ${field} appears in no route, operation, sample or seed item of the ${service} stand-in, so it may be no field of the protocol.`, warning: true });

// What is wrong with a matcher of the ledger a stand-in keeps: [{ text,
// warning }]. Its service must have a stand-in config in the kit (standin
// gives { config } or { problem }); a path no route of that config answers
// is a warning, as the stand-in answers it 404, and so is a field of the
// request or the answer the stand-in shows nowhere (rule_field_unknown).
function recordProblems(selector) {
  if (selector === undefined || selector === 'last' || (countOf(selector) && selector > 0)) return [];
  if (record(selector) && Object.keys(selector).length === 1 && record(selector.where) && Object.keys(selector.where).length) {
    return whereProblems(selector.where, 'reply').map((problem) => ({ ...problem, text: `record.${problem.text}` }));
  }
  return [{ text: 'record is {"where": W}, the last reply record that meets W, "last", or a record number from 1.' }];
}

function matcherProblems(matcher, standin, allowed = MATCHER_FIELDS, bindings) {
  if (!record(matcher)) return [{ text: `a matcher is {${MATCHER_FIELDS.join(', ')}}, service required.` }];
  const problems = [];
  const add = (text, warning = false) => problems.push({ text: `${text}.`, ...(warning ? { warning } : {}) });
  const extra = Object.keys(matcher).filter((key) => !allowed.includes(key));
  if (extra.length) add(`${extra.join(', ')} ${extra.length === 1 ? 'is' : 'are'} no field here, which has ${allowed.filter((key) => key !== 'type').join(', ')}`);
  if (matcher.method !== undefined && !(nonempty(matcher.method) && /^(?:[A-Za-z]+|\*)$/.test(matcher.method))) add('method is an HTTP method, such as POST');
  if (matcher.path !== undefined && !(typeof matcher.path === 'string' && matcher.path.startsWith('/'))) add('path starts with /, in the stand-in\'s pattern syntax: {name} one segment, a final * the rest');
  problems.push(...recordProblems(matcher.record));
  if (matcher.where !== undefined) problems.push(...whereProblems(matcher.where, 'ledger', matcher.path, bindings, matcher.service));
  const replayProblem = planner.replayVisitProblem(matcher);
  if (replayProblem) add(replayProblem);
  if (matcher.status !== undefined && matcher.status !== 'any' && !statusOf(matcher.status)
    && !(Array.isArray(matcher.status) && matcher.status.length && matcher.status.every(statusOf))) add('status is a class such as "2xx", "any", a status code or a list of them');
  problems.push(...serviceProblems(matcher.service, standin));
  const config = nonempty(matcher.service) ? standin(matcher.service)?.config : null;
  if (record(config) && typeof matcher.path === 'string' && matcher.path.startsWith('/')) {
    const method = nonempty(matcher.method) ? matcher.method.toUpperCase() : null;
    const routes = (Array.isArray(config.routes) ? config.routes : []).filter((route) => record(route) && typeof route.path === 'string');
    const answers = routes.some((route) => pathsMeet(route.path, matcher.path)
      && (!method || method === '*' || [method, '*'].includes(String(route.method ?? 'GET').toUpperCase())));
    if (!answers) add(`no route of the kit's stand-in config of ${matcher.service} answers ${method ?? 'any method on'} ${matcher.path}, so the stand-in answers it 404`, true);
  }
  const fields = nonempty(matcher.service) ? standin(matcher.service)?.fields : null;
  for (const field of fields && record(matcher.where) ? Object.keys(matcher.where) : []) {
    const name = field.match(ROOTED)?.[1];
    if (name && !knownField(fields, name)) problems.push(unknownField(`where.${field}`, matcher.service));
  }
  return problems;
}

// What is wrong with the service a rule names: [{ text }].
function serviceProblems(service, standin) {
  if (!nonempty(service) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(service)) return [{ text: 'service names a stand-in by the name of its config in the kit\'s standins/ folder.' }];
  const found = standin(service);
  return found.problem ? [{ text: `${found.problem}.` }] : [];
}

function checkReviewMissing(rule, add) {
  if (rule.review_missing !== undefined) {
    const review = rule.review_missing;
    const field = review?.field;
    const where = record(rule.where) ? rule.where : {};
    const value = where['body.' + field];
    const target = Object.entries(where).some(([key, match]) => {
      const id = record(match) ? match.equals : match;
      return /^(path|response)\./.test(key) && !key.includes('*') && key !== 'response.' + field &&
        (nonempty(id) || Number.isInteger(id));
    });
    if (!record(review) || Object.keys(review).length !== 2 || !nonempty(review.reason) ||
        !nonempty(field) || !/^[^.*\s]+(?:\.[^.*\s]+)*$/.test(field) ||
        !['POST', 'PATCH', 'PUT'].includes(rule.method) || !nonempty(rule.path) ||
        !Number.isInteger(rule.record) || rule.record < 1 || (rule.status ?? '2xx') !== '2xx' ||
        rule.count !== undefined || !target || !(nonempty(value) || typeof value === 'boolean' || Number.isFinite(value)) ||
        where['response.' + field] !== value) {
      add('review_missing needs a scoped successful write, independent target selector, identical literal body and response fields, and a reason');
    }
  }
}

// What is wrong with a check's rule: [{ text, warning }], as the shipped check
// library reads it: a known type, its required fields and no others, the
// shape of each, and services the kit configures.
function ruleProblems(rule, standin, bindings) {
  const fields = record(rule) ? RULE_FIELDS[rule.type] : null;
  if (!fields) return [{ text: `rule is an object whose type is ${Object.keys(RULE_FIELDS).join(', ')}.` }];
  const problems = [];
  const add = (text) => problems.push({ text: `${text}.` });
  const matcher = ['effect', 'no_effect', 'stable'].includes(rule.type);
  const lacking = fields.required.filter((key) => rule[key] === undefined);
  if (lacking.length) add(`a ${rule.type} rule needs ${lacking.join(' and ')}`);
  if (matcher) problems.push(...matcherProblems(rule, standin, ['type', ...fields.allowed], bindings));
  else {
    const extra = Object.keys(rule).filter((key) => key !== 'type' && !fields.allowed.includes(key));
    if (extra.length) add(`${extra.join(', ')} ${extra.length === 1 ? 'is' : 'are'} no field of a ${rule.type} rule, which has ${fields.allowed.join(', ')}`);
  }
  if (rule.type === 'effect' && rule.count !== undefined && !countOf(rule.count) && !(record(rule.count) && Object.keys(rule.count).length
    && Object.entries(rule.count).every(([key, value]) => ['min', 'max'].includes(key) && countOf(value)) && !(rule.count.min > rule.count.max))) {
    add('count is a number of matching records, or {"min": n}, {"max": n} or both');
  }
  if (rule.type === 'effect') checkReviewMissing(rule, add);
  if (rule.type === 'order') {
    if (rule.every_then !== undefined && typeof rule.every_then !== 'boolean') add('order.every_then must be a boolean');
    // Ordering two independent matches cannot bind a provider-issued receipt.
    // Reject the ambiguous pattern at authoring time, not after paid execution.
    const { first, then } = rule;
    if (first?.service && then?.service && first.service !== then.service &&
        Object.entries(first.where ?? {}).some(([k, v]) => /^response\.(?:.*\.)?(?:id|[\w-]+_id|receipt)$/i.test(k) && v?.present === true)) {
      const echoed = Object.entries(then.where ?? {}).some(([k, v]) => k.startsWith('body.') && v?.present === true &&
        then.where['response.' + k.slice(5)]?.present === true);
      if (echoed) add('receipt_binding_required: order and presence do not compare the written ID to its receipt. Use chain, name the source with as, and assert both the write and echo equal its response ID via $ref');
      if (rule.every_then && first.record !== undefined && then.record === undefined && /^(POST|PUT|PATCH)$/.test(then.method) &&
          then.path?.includes?.('{') && !Object.keys(then.where ?? {}).some((k) => k.startsWith('path.') || k === 'response.id')) {
        add('receipt_scope_required: scope the destination write to the same record or target ID; an unscoped every_then also matches unrelated writes');
      }
    }
    for (const key of ['first', 'then']) if (rule[key] !== undefined) {
      const allowed = [...MATCHER_FIELDS];
      if (key === 'then') allowed.push('review_missing');
      const errors = matcherProblems(rule[key], standin, allowed);
      if (record(rule[key])) {
        if (key === 'then') checkReviewMissing(rule[key], (message) => add('then: ' + message));
      }
      problems.push(...errors.map((problem) => ({ ...problem, text: key + ': ' + problem.text })));
    }
  }
  if (rule.type === 'chain') {
    const names = new Map();
    const steps = childrenOf(rule);
    if (steps.length < 2 || !steps.some((step) => step?.type === 'effect')) add('chain needs at least two steps including a service effect');
    steps.forEach((step, index) => {
      const prefix = `steps[${index}]`;
      if (!record(step) || !['effect', 'reply', 'state'].includes(step.type)) { add(`${prefix} must be an effect, reply or state`); return; }
      const { as, select, assert, after, ...base } = step;
      if (base.type !== 'state' && base.record === undefined) add(`${prefix} must select a record`);
      if (base.type === 'effect') {
        if (base.count !== undefined || (select !== undefined && !['unique', 'first', 'last'].includes(select))) add(`${prefix} uses select unique, first or last instead of count`);
        if (assert !== undefined) problems.push(...whereProblems(assert, 'ledger', base.path, names).map((p) => ({ ...p, text: `${prefix}.assert: ${p.text}` })));
      } else if (select !== undefined || assert !== undefined) add(`${prefix} only an effect can have select or assert`);
      if (after !== undefined && (base.type !== 'state' || base.record !== undefined || names.get(after)?.type !== 'effect'
          || names.get(after).service !== base.service)) add(`${prefix}.after requires an earlier effect of the same service and no record`);
      problems.push(...ruleProblems(base, standin, names).map((p) => ({ ...p, text: `${prefix}: ${p.text}` })));
      if (as !== undefined) {
        if (base.type === 'state' || typeof as !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(as) || names.has(as)) add(`${prefix} requires a unique event name on an effect or reply`);
        else names.set(as, base);
      }
    });
  }
  if (rule.type === 'any' && ruleTree(rule).some((entry) => entry?.type === 'stable' && entry.across !== undefined)) add('stable across attempts must be required, outside any alternatives');
  if (rule.type === 'stable') {
    if (rule.across !== undefined && rule.across !== 'attempts') add('stable.across accepts only attempts');
    const requestField = (key) => nonempty(key) && !key.split('.').includes('*') && !key.startsWith('response')
      && !whereProblems({ [key]: { present: true } }, 'ledger', rule.path).length;
    const parts = (key) => /^(headers|query)\./.test(key) ? [key.startsWith('headers.') ? key.toLowerCase() : key] : key.split('.');
    const overlaps = (key) => {
      const a = parts(key), b = parts(rule.field);
      return a.slice(0, b.length).every((step, index) => step === b[index]);
    };
    if (!Array.isArray(rule.by) || !rule.by.length || !rule.by.every(requestField) || !requestField(rule.field)
        || ['method', 'path'].includes(rule.field) || [...rule.by, ...Object.keys(rule.where ?? {})].some(overlaps)) {
      add('stable requires by (snapshot request fields) and an independent, unfiltered request field');
    }
  }
  if (rule.type === 'read') {
    if (rule.service === 'web-replay') add('Web Replay returns HTML. Use a GET effect with where.target to prove a visit');
    if (!nonempty(rule.collection)) add('collection names the collection being read');
    if (!record(rule.item) || !Object.keys(rule.item).length) add('item names identifying properties of one returned object');
    const config = nonempty(rule.service) ? standin(rule.service)?.config : null;
    if (config && !(Array.isArray(config.routes) ? config.routes : []).some((r) => r.collection === rule.collection && ['get', 'list'].includes(r.action))) {
      add('the stand-in has no get or list route for that collection');
    }
  }
  if (['read', 'state', 'unchanged'].includes(rule.type) && rule.service !== undefined) problems.push(...serviceProblems(rule.service, standin));
  if (rule.type === 'state') {
    if (rule.collection !== undefined && !nonempty(rule.collection)) add('collection names a collection of the stand-in');
    if (isRef(rule.key)) referenceProblems(rule.key, bindings).forEach(add);
    else if (rule.key !== undefined && !nonempty(rule.key) && !Number.isInteger(rule.key)) add('key is the key of the item, a string or a whole number');
    if (rule.key_field !== undefined && !nonempty(rule.key_field)) add('key_field names the field that holds the key; leave it out for id');
    if (rule.absent !== undefined && typeof rule.absent !== 'boolean') add('absent is true when the item must not exist, or false');
    if (rule.where !== undefined) problems.push(...whereProblems(rule.where, 'state', null, bindings));
    const known = nonempty(rule.service) ? standin(rule.service)?.fields : null;
    for (const field of known ? [...(record(rule.where) ? Object.keys(rule.where) : []), ...(nonempty(rule.key_field) ? [rule.key_field] : [])] : []) {
      if (!knownField(known, field)) problems.push(unknownField(field === rule.key_field ? `key_field ${field}` : `where.${field}`, rule.service));
    }
  }
  const exception = (entry) => record(entry) && Object.keys(entry).every((key) => ['collection', 'key', 'key_field', 'fields'].includes(key)) && nonempty(entry.collection)
    && (entry.key === undefined || nonempty(entry.key) || Number.isInteger(entry.key)) && (entry.key_field === undefined || nonempty(entry.key_field))
    && (entry.fields === undefined || (Array.isArray(entry.fields) && entry.fields.every(nonempty)));
  if (rule.type === 'unchanged' && rule.except !== undefined && !(Array.isArray(rule.except) && rule.except.every(exception))) {
    add('except lists what may change, each {"collection": c, "key": k, "key_field": f, "fields": [names]}: without fields the whole item, without key the whole collection');
  }
  if (rule.type === 'binding') {
    const problem = bindingProblem(rule);
    if (problem) add(problem);
  }
  if (['reply', 'read', 'state'].includes(rule.type)) problems.push(...recordProblems(rule.record));
  if (rule.type === 'reply' && rule.where !== undefined) problems.push(...whereProblems(rule.where, 'reply', null, bindings));
  if (['all', 'any'].includes(rule.type) && rule.rules !== undefined) {
    if (!Array.isArray(rule.rules) || !rule.rules.length) add(`rules lists the rules of the ${rule.type} rule, one or more`);
    else rule.rules.forEach((sub, at) => problems.push(...ruleProblems(sub, standin).map((problem) => ({ ...problem, text: `rules[${at}]: ${problem.text}` }))));
  }
  return problems;
}

// Where a rule reads what it judges: the services of its matchers or its
// state, or reply.
const ruleReads = (rule) => [...new Set(ruleTree(rule).flatMap((entry) => (!record(entry) ? [] : ['reply', 'binding'].includes(entry.type) ? ['reply']
  : (entry.type === 'order' ? [entry.first, entry.then] : [entry]).map((part) => (record(part) ? part.service : null)).filter(nonempty))))];

function positiveServiceObservation(rule) {
  return ['read', 'order', 'stable'].includes(rule.type) || (rule.type === 'effect'
    && (rule.count === undefined || (Number.isInteger(rule.count) ? rule.count : rule.count?.min) > 0));
}

// A handled business error can exit successfully. Require a contract-defined result or an observed service action.
function confirmsStep(rule) {
  if (positiveServiceObservation(rule)) return true;
  if (rule.type !== 'reply' || !(record(rule.record?.where) || (Number.isInteger(rule.record) && rule.record > 0)) || !record(rule.where) || !Object.hasOwn(rule.where, 'exit_status')) return false;
  return Object.entries(rule.where).some(([field, condition]) => field.startsWith('stdout.json.')
    && (!record(condition) || Object.hasOwn(condition, 'equals') || Object.hasOwn(condition, 'in')));
}

// A conjunction needs each child; an alternative must require the observation on every passing path.
export function requiresObservation(rule, leafTest) {
  if (!record(rule)) return false;
  if (['all', 'any', 'chain'].includes(rule.type)) {
    const children = childrenOf(rule);
    if (!children.length) return false;
    const carries = (child) => requiresObservation(child, leafTest);
    return rule.type === 'any' ? children.every(carries) : children.some(carries);
  }
  return leafTest(rule);
}

// A check's rule that reads another place than the one where the Spec
// observes its line (its evidence): [{ text, warning }].
function evidenceProblems(check) {
  if (!record(check.rule) || typeof check.evidence !== 'string' || !EVIDENCE.test(check.evidence) || check.evidence === HUMAN) return [];
  const read = ruleReads(check.rule);
  if (read.includes(check.evidence) && !requiresObservation(check.rule, (leaf) => ruleReads(leaf).includes(check.evidence))) return [{ text: 'an alternative can pass without the evidence named by the Spec.' }];
  return read.length && !read.includes(check.evidence) ? [{ text: `the Spec observes its line in ${check.evidence}, and its rule reads ${read.join(' and ')}.`, warning: true }] : [];
}

// The fields a reply rule of a check observed in the reply reads beyond
// exit_status, signal and the reply_fields the Spec names for its line (a
// step * reads a list the Spec names by position): [{ text, warning }].
function replyFieldProblems(check, siblings = []) {
  if (check.evidence !== 'reply' || !record(check.rule)) return [];
  const fieldsOf = (entry) => Array.isArray(entry.reply_fields) ? entry.reply_fields.filter((field) => typeof field === 'string') : [];
  const replyFields = fieldsOf(check);
  const declared = (paths, field) => {
    const steps = field.split('.');
    return steps[0] === 'stdout' && steps[1] === 'json' && paths.some((path) => path.split('.')
      .every((step, index) => steps[index + 2] === step || (steps[index + 2] === '*' && /^\d+$/.test(step))));
  };
  // An identity check on this very reply can disambiguate a ranked row.
  // Only reuse the same literal selector, never unrelated output fields.
  const knownIdentity = (entry, field, row) => Number.isInteger(entry.record)
    && Object.keys(row).some((key) => declared(replyFields, `${field}.*.${key}`))
    && siblings.some((peer) => record(peer) && peer !== check && peer.evidence === 'reply'
      && Object.keys(row).every((key) => declared(fieldsOf(peer), `${field}.*.${key}`))
      && ruleTree(peer.rule).some((leaf) => leaf?.type === 'reply' && leaf.record === entry.record
        && record(leaf.where?.[field]?.row) && canonical(leaf.where[field].row) === canonical(row)));
  const fields = new Set();
  for (const entry of ruleTree(check.rule)) {
    if (entry?.type === 'chain') {
      const replies = new Set();
      const references = (value) => {
        if (Array.isArray(value)) value.forEach(references);
        else if (isRef(value) && typeof value.$ref === 'string') {
          const [name, ...path] = value.$ref.split('.');
          if (replies.has(name)) fields.add(path.join('.'));
        } else if (record(value)) Object.values(value).forEach(references);
      };
      for (const step of childrenOf(entry)) {
        references(step);
        if (step?.type === 'reply' && step.as) replies.add(step.as);
      }
    }
    if (entry?.type === 'binding' && !bindingProblem(entry)) {
      for (const ref of [entry.left, entry.right]) {
        if (ref.row) {
          for (const key of [...Object.keys(ref.row), ref.key]) fields.add(ref.field + '.*.' + key);
        } else fields.add(ref.field);
      }
    }
    if (entry?.type !== 'reply' || !record(entry.where)) continue;
    for (const [field, cond] of Object.entries(entry.where)) {
      if (!record(cond?.row)) {
        fields.add(field);
        continue;
      }
      for (const row of [cond.row, cond.before].filter(record)) {
        if (cond.before && knownIdentity(entry, field, row)) continue;
        for (const key of Object.keys(row)) fields.add(`${field}.*.${key}`);
      }
    }
  }
  return [...fields].filter((field) => !['exit_status', 'signal'].includes(field) && !declared(replyFields, field))
    .map((field) => ({ field, text: `rule_field_unknown: where.${field} is no field the Spec names for its line, which are exit_status, signal${replyFields.length ? ` and ${replyFields.map((path) => `stdout.json.${path}`).join(', ')}` : ' (its EVIDENCE names no field of the reply)'}.`, warning: true }));
}

function validateCase(context, item, fail, warn, issue) {
  const { repo, handoff, name, dockerignore, kit, source } = context;
  const { directory, checks } = item;
  const has = (relative) => existsSync(path.join(directory, relative));
  const read = (relative) => { try { return readFileSync(path.join(directory, relative), 'utf8'); } catch { return ''; } };
  const folders = stepFolders(directory);
  const declaredSteps = tomlSteps(read('task.toml'));
  const steps = declaredSteps.filter(Boolean).length ? [...new Set(declaredSteps.filter(Boolean))] : folders;
  const adapter = packageAdapter(repo, directory, kit, fail);
  const kept = environmentKeeps(repo, kit, directory, dockerignore);
  const notes = taskNotes(directory);
  const ref = record(checks?.spec_ref) ? checks.spec_ref : null;
  // lines holds one row per THEN or AND line of the scenario, for validateEval;
  // it is not part of the summary eval validate returns.
  // sealed says whether the program and its stand-in services reach no
  // outside network, as Harbor runs the package.
  // task_digest covers every file of the package and the kit; run_digest
  // leaves the fixtures out, as a run never executes them. proof_digest and
  // probe_digest are those two without harness.json, the adapter modules at
  // the kit's root and the binding to a Spec, which `eval check` never runs:
  // its proofs rest on them. fixture_digests holds each fixture's own digest.
  // steps are in the order Harbor runs them, and check_at gives, in a
  // package with steps, the step each check is recorded at, by check id.
  const summary = { id: item.id, path: path.relative(path.dirname(path.dirname(directory)), directory), schema_version: null, status: null, scenario: null,
    integration: null, checks: 0, gating: 0, manual: 0, steps, check_at: {}, live: false, sealed: sealedOf(directory),
    adapter, dependencies: [], choices: notes.choices, task_md: notes.written,
    code_tests: [], judges: [], then_groups: [], fixture_digests: {}, code_patches: [],
    bound_to: ref ? { sha256: nonempty(ref.sha256) ? ref.sha256 : null, ...(ref.draft === true ? { draft: true } : {}) } : null,
    draft_bound: Boolean(ref && source && ref.sha256 === source.id && (source.draft || ref.draft === true)),
    rebound: Array.isArray(checks?.rebound) ? checks.rebound : [],
    task_digest: taskDigest(directory, kit), run_digest: runDigest(directory, kit),
    proof_digest: proofDigest(directory, kit, kept), probe_digest: probeDigest(directory, kit, kept), lines: [] };
  if (summary.sealed.warning) warn(`${item.id}: ${summary.sealed.warning}.`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id)) fail('Case folder must be lowercase kebab-case.');
  // Steps: Harbor runs those task.toml declares, in its order, and reads
  // each one's instruction and tests from its folder under steps/.
  if (folders.length || declaredSteps.length) {
    const named = declaredSteps.filter(Boolean);
    if (!declaredSteps.length) {
      fail(`steps/ holds ${folders.join(', ')}, but task.toml declares no [[steps]], so Harbor runs the package as a single step and never reads steps/. A step is declared as [[steps]] with its name, in the order the steps run.`);
    } else {
      if (named.length < declaredSteps.length) fail('Every [[steps]] entry in task.toml needs a name: the folder of that step under steps/.');
      const doubled = [...new Set(named.filter((step, index) => named.indexOf(step) !== index))];
      if (doubled.length) fail(`task.toml declares step ${doubled.join(', ')} more than once.`);
      const absent = named.filter((step) => !folders.includes(step));
      if (absent.length) fail(`task.toml declares ${absent.join(', ')}, which ${absent.length === 1 ? 'has' : 'have'} no folder under steps/.`);
      const extra = folders.filter((step) => !named.includes(step));
      if (extra.length) fail(`steps/ holds ${extra.join(', ')}, which task.toml does not declare, so Harbor never runs ${extra.length === 1 ? 'it' : 'them'}.`);
      for (const step of named) if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(step)) fail(`Step name ${step} must be a plain folder name: letters, digits, dots, dashes and underscores.`);
    }
  }
  // Where the environment could hand the evaluated program what decides its result.
  for (const entry of environmentExposures(context, directory)) {
    issue('expected_results_exposed', entry.message, { path: entry.file, ...(entry.service ? { service: entry.service } : {}), ...(entry.source ? { source: entry.source } : {}) });
  }
  if (!record(checks)) { fail(`tests/checks.json is missing or not a JSON object${item.unreadable ? `: ${item.unreadable}` : '.'}`); return summary; }
  const workflowProblem = workflowPackageProblem(handoff, item);
  if (workflowProblem) fail(workflowProblem);
  if (checks.journey_case?.web_replay) {
    const snapshots = Array.isArray(checks.dependencies)
      ? checks.dependencies.filter((entry) => entry?.name === 'web-replay') : [];
    if (snapshots.length !== 1 || snapshots[0].mode !== 'frozen' || snapshots[0].access?.via !== 'recorded') {
      issue('capability_unavailable', 'Declare web-replay as frozen recorded content.', {});
    }
  }
  const liveProblem = liveBrowserProblem(kit.directory, checks);
  if (liveProblem) issue('capability_unavailable', liveProblem, {});
  if (liveBrowserNeeds(checks.journey_case).length && !screenForKit(kit.directory, checks.journey_case) &&
      (summary.sealed.value || browserNetworkDisabled(directory))) {
    issue('live_browser_unreachable', 'The live browser requires access outside the sealed network of the evaluated program.', {});
  }
  if ((!checks.journey_case || !Array.isArray(checks.journey)) && requiresBrowser(handoff)) {
    issue('capability_unavailable', 'The frozen browser observation needs a shared journey with page bindings.', {});
  }
  if (checks.capability_version !== undefined && (checks.capability_version !== 1 || !checks.journey_case)) fail('Expected a v1 capability plan with a shared case.');
  if (checks.journey_case !== undefined) {
    const problem = journeyCaseProblem(checks.journey_case);
    if (problem) fail(problem);
    else {
      if (handoff.workflow || checks.capability_version || checks.journey_case.stages !== undefined || requiresBrowser(handoff)) {
        const preflight = inspectStages(kit.directory, handoff, checks.journey_case, null, true);
        for (const { reason, ...facts } of preflight.gaps) issue('capability_unavailable', reason, facts);
      } else warn('Shared case has no stage bindings. Service capabilities remain unassessed.');
      const events = checks.journey_case.external_events;
      for (const event of events ?? []) {
        if (!Array.isArray(checks.checks) || !checks.checks.some((check) => check?.id === event.check &&
            check.role === 'gating' && record(check.rule))) fail('External reaction must bind a gating rule on the success path.');
      }
      for (const service of checks.journey_case.services ?? []) {
        const filename = SEEDS + '/' + service + '.json';
        try {
          const seed = JSON.parse(read(filename) ?? '{}');
          if ((events?.length || scheduledEventProblem(service, seed.events, seed.collections, checks.journey_case)) && canonical(seed) !== canonical(eventSeed(seed, events, service))) fail('Provider events differ from the bound case. Run eval sync.');
        } catch {
          if (events) fail('Unreadable provider seed for external events.');
        }
      }
      if (read('instruction.md') !== checks.journey_case.instruction.trim() + '\n') fail('instruction.md differs from the shared caller input. Run eval sync.');
      for (const message of planner.sourceProblems(kit.directory, directory, checks)) {
        issue('source_unreachable', message, {});
      }
    }
  }
  if (!VERSIONS.includes(checks.schema_version)) fail('schema_version must be "1.0", "1.1" or "1.2".');
  summary.schema_version = checks.schema_version ?? null;
  // A 1.0 package is read under the rules it was written for.
  const current = LINE_VERSIONS.includes(checks.schema_version);
  const list = (value) => (Array.isArray(value) ? value : []);
  const NEW_CHECK_FIELDS = ['then', 'then_group', 'kind', 'command', 'program', 'timeout_sec', 'absence'];
  if (checks.schema_version === '1.0' && (list(checks.checks).some((check) => record(check) && NEW_CHECK_FIELDS.some((key) => check[key] !== undefined))
    || (record(checks.scenario) && checks.scenario.manual !== undefined)
    || list(checks.fixtures).some((fixture) => record(fixture) && ['origin', 'note', 'then', 'kind', 'patch'].some((key) => fixture[key] !== undefined)))) {
    fail(`${NEW_CHECK_FIELDS.join(', ')} of a check, scenario.manual, and origin, note, then, kind and patch of a fixture belong to checks.json 1.1. Set schema_version to "1.1", or remove them.`);
  }
  const journeyPackage = checks.journey !== undefined;
  if (checks.schema_version !== '1.2') {
    const misplaced = list(checks.checks).flatMap((check, index) => {
      const fields = journeyCheckFields.filter(key => record(check) && check[key] !== undefined);
      return fields.length ? [`${check.id || 'check ' + (index + 1)} (${fields.join(', ')})`] : [];
    });
    if (journeyPackage || checks.out_of_scope !== undefined || checks.happened !== undefined || misplaced.length) {
      if (checks.schema_version === '1.1' && !journeyPackage && misplaced.length) {
        fail(`checks.json 1.1 cannot use 1.2-only fields on ${misplaced.join(', ')}. Keep the scenario's THEN lines and remove those fields. ${independentFormat().guidance}`);
      } else {
        fail('rule, recipe, evidence and reply_fields of a check, and happened, journey and out_of_scope belong to checks.json 1.2. Set schema_version to "1.2", or remove them.');
      }
    }
  }
  if (!['draft', 'confirmed'].includes(checks.status)) fail('status must be draft or confirmed.');
  summary.status = checks.status ?? null;
  if (!ref || ref.id !== name || !nonempty(ref.sha256)) {
    fail(`spec_ref needs id "${name}" and the sha256 of the Spec handoff the package is written for.`);
  } else if ((ref.draft !== undefined && typeof ref.draft !== 'boolean') || (ref.scenario_sha256 !== undefined && !nonempty(ref.scenario_sha256))) {
    fail('spec_ref.draft is true or false, and spec_ref.scenario_sha256 is the digest of the scenario the package was written for.');
  }
  if (checks.rebound !== undefined && (!Array.isArray(checks.rebound)
    || checks.rebound.some((entry) => !record(entry) || !record(entry.from) || !nonempty(entry.to) || !nonempty(entry.at)))) {
    fail('rebound lists the package\'s earlier bindings, each { from, to, at }, as `eval rebind` writes them.');
  }
  // shared lists the modules of the kit's verifier/ the package uses: only
  // those are copied into it and count in its digests.
  if (checks.shared !== undefined) {
    const listed = sharedOf(checks);
    if (listed === null) {
      fail('shared lists the modules of the kit\'s verifier/ folder the package uses, each a file or a folder by its path there, such as "scenario.py"; use [] when it uses none, or leave shared out to use the whole folder.');
    } else {
      const verifier = path.join(kit.directory, 'verifier');
      const files = ownFiles(verifier).map((file) => relativeOf(verifier, file));
      const absent = listed.filter((entry) => !files.some((file) => sharedCovers([entry], file)));
      if (absent.length) fail(`shared names ${absent.join(', ')}, which the kit's verifier/ folder does not hold.`);
      const unlisted = unlistedShared(directory, verifier, files, listed);
      if (unlisted.length) {
        warn(`${item.id}: its tests use ${unlisted.join(', ')} of the kit's verifier/, which shared in tests/checks.json does not list, so \`eval sync\` does not copy ${unlisted.length === 1 ? 'it' : 'them'} into the package and the verifier cannot load ${unlisted.length === 1 ? 'it' : 'them'} there. Add ${unlisted.length === 1 ? 'it' : 'them'} to shared.`);
      }
    }
  }
  const requirements = new Map(handoff.requirements.map((requirement) => [requirement.id, requirement]));
  const specName = source?.draft ? 'Spec draft' : 'exported Spec';
  const findTarget = (named) => (namedEntry(named) ? requirements.get(named.requirement)?.scenarios.find((entry) => entry.name === named.name) : undefined);
  // A requirement the Spec leaves out, proposed or held by an open question,
  // never becomes a check.
  const leftOut = (named) => {
    const left = record(named) ? (Array.isArray(handoff.excluded) ? handoff.excluded : []).find((entry) => entry?.requirement === named.requirement) : undefined;
    return left ? `${left.requirement}, which the ${specName} leaves out (${left.reason === 'open_question' ? 'an open question holds it' : 'it is proposed'}): a requirement left out of the Spec is not checked` : null;
  };
  // The scenarios the package's lines are of, each with the manual lines its
  // package lists for it and where: its scenario, or those on its journey.
  const targets = [];
  if (journeyPackage) {
    if (checks.scenario !== undefined) fail('A journey package names its scenarios in journey, so it has no scenario.');
    if (!Array.isArray(checks.journey) || !checks.journey.length) fail('journey lists the scenarios the user walks, in that order, each {requirement, name}; it needs at least one.');
    // Where each scenario is named: on the journey or out of its scope.
    const placed = new Map();
    const shown = (entry) => `scenario "${entry.name}" of ${entry.requirement}`;
    for (const [index, entry] of list(checks.journey).entries()) {
      const label = `journey entry ${index + 1}`;
      if (!namedEntry(entry)) { fail(`${label} needs requirement and name: a scenario of the ${specName}.`); continue; }
      const target = findTarget(entry);
      if (!target) { fail(`${label} names ${leftOut(entry) ?? `${shown(entry)}, which the ${specName} does not hold`}.`); continue; }
      if (placed.has(scenarioKey(entry))) { fail(`${label}: ${shown(entry)} is on the journey more than once.`); continue; }
      placed.set(scenarioKey(entry), 'journey');
      targets.push({ requirement: entry.requirement, name: entry.name, scenario: target, manual: entry.manual, label: `${label} manual` });
    }
    if (!Array.isArray(checks.out_of_scope)) fail(`out_of_scope lists every scenario of the ${specName} the journey does not walk, each {requirement, name, reason: "branch"}; use [] when it walks them all.`);
    for (const [index, entry] of list(checks.out_of_scope).entries()) {
      const label = `out_of_scope entry ${index + 1}`;
      if (!namedEntry(entry) || !OUT_OF_SCOPE_REASONS.includes(entry.reason)) {
        fail(`${label} needs requirement, name and reason ${OUT_OF_SCOPE_REASONS.map((reason) => `"${reason}"`).join(' or ')}: a scenario of the ${specName} the happy path does not walk, such as a failure, an alternative path or error handling.`);
        if (!namedEntry(entry)) continue;
      }
      if (!findTarget(entry)) { fail(`${label} names ${shown(entry)}, which the ${specName} does not hold.`); continue; }
      const was = placed.get(scenarioKey(entry));
      if (was) { fail(`${label}: ${shown(entry)} is ${was === 'journey' ? 'on the journey too' : 'out of scope more than once'}; journey and out_of_scope name each scenario once.`); continue; }
      placed.set(scenarioKey(entry), 'out_of_scope');
    }
    // The author cannot waive mandatory visual review by relabelling the
    // scenario as a branch or replacing the observation with a reply check.
    for (const s of scenariosOf(handoff)) {
      if (s.path === 'branch') continue;
      for (const [index, mark] of list(s.evidence).entries()) {
        if (!browserEvidence(mark)) continue;
        const owner = targets.find((t) => scenarioKey(t) === scenarioKey(s));
        if (!list(owner?.manual).some((m) => nonempty(m?.then) && thenKey(m.then) === thenKey(s.then[index]))) {
          fail(`${shown(s)} must retain its browser observation in the journey's manual review.`);
        }
      }
    }
    const unplaced = scenariosOf(handoff).filter((entry) => !placed.has(scenarioKey(entry)));
    if (unplaced.length) fail(`journey and out_of_scope name every scenario of the ${specName} once, and neither names ${unplaced.map(shown).join(', ')}.`);
    summary.journey = targets.map(nameOf);
    summary.out_of_scope = list(checks.out_of_scope).filter((entry) => namedEntry(entry) && placed.get(scenarioKey(entry)) === 'out_of_scope')
      .map((entry) => ({ ...nameOf(entry), reason: entry.reason }));
  } else {
    const scenario = checks.scenario;
    const target = findTarget(scenario);
    if (!target) {
      const left = leftOut(scenario);
      fail(left ? `scenario names ${left}.` : `scenario must name a requirement and one of its scenarios in the ${specName}.`);
    } else {
      summary.scenario = { requirement: scenario.requirement, name: scenario.name };
      targets.push({ ...summary.scenario, scenario: target, manual: scenario.manual, label: 'scenario.manual' });
    }
  }
  // A repeated line within a scenario is one obligation. Other scenarios
  // may need separate checks or manual reviews for exactly the same words.
  const lineTexts = new Map();
  const lineOf = new Map();
  const journeyLines = new Map();
  const byText = new Map();
  const lineId = (owner, key) => journeyPackage ? JSON.stringify([owner.requirement, owner.name, key]) : key;
  for (const target of targets) {
    for (const text of target.scenario.then ?? []) {
      const key = thenKey(text);
      const id = lineId(target, key);
      if (lineTexts.has(id)) continue;
      lineTexts.set(id, text);
      byText.set(key, [...(byText.get(key) ?? []), id]);
      if (!journeyPackage) continue;
      journeyLines.set(target.requirement, (journeyLines.get(target.requirement) ?? new Set()).add(key));
      lineOf.set(id, { requirement: target.requirement, scenario: target.name });
    }
  }
  const setup = new Set(targets.flatMap((target) => [...(target.scenario.given ?? []), ...(target.scenario.when ?? [])]).map(thenKey));
  if (current) for (const target of targets) if (!(target.scenario.then ?? []).length) fail(`Scenario "${target.name}" has no THEN line, so there is nothing to check.`);
  const lineScope = journeyPackage ? 'a scenario on the journey' : `scenario "${targets[0]?.name}"`;
  // The key of the line a then names, or null when it names none.
  const bind = (label, value) => {
    if (Array.isArray(value)) {
      fail(`${label}: then is one line, not a list. A check verifies one THEN or AND line, or names in then_group a few lines that can only fail together.`);
      return null;
    }
    if (!nonempty(value)) { fail(`${label}: then must be one THEN or AND line of the scenario.`); return null; }
    if (!targets.length) return null;
    const key = thenKey(value);
    if (byText.has(key)) return key;
    const bare = thenKey(value.replace(KEYWORD, ''));
    // The keyword hint names only the keywords a THEN or AND line carries.
    const word = value.match(KEYWORD)?.[1].toUpperCase();
    const hint = (word === 'THEN' || word === 'AND') && byText.has(bare) ? ' The THEN or AND keyword is not part of the line.'
      : setup.has(key) || setup.has(bare) ? ' That is a GIVEN or WHEN line, which sets the scenario up; a check verifies a THEN or AND line.' : '';
    fail(`${label}: then "${value}" is not a THEN or AND line of ${lineScope}.${hint} Its lines, exactly: ${quoted([...lineTexts.values()])}.`);
    return null;
  };
  const ownerOf = journeyPackage ? journeyCheckOwner(handoff, checks) : null;
  const bindCheck = (label, check, value) => {
    const key = bind(label, value);
    if (!journeyPackage || key === null) return key;
    if (check.role === 'gating' && !journeyLines.get(check.intent)?.has(key)) {
      if (journeyLines.has(check.intent)) fail(`${label}: "${value}" is a THEN or AND line of the journey, but of no scenario of ${check.intent}, its intent.`);
      return null;
    }
    const ids = byText.get(key);
    if (ids.length === 1 && check.scenario === undefined) return ids[0];
    const owner = ownerOf(check, value);
    if (owner) return lineId(owner, key);
    fail(`${label}: specify scenario, the name of the scenario of ${check.intent} that "${value}" verifies.`);
    return null;
  };
  // The lines the user judges, each with its reason.
  const manual = new Map();
  for (const target of current ? targets : []) {
    if (target.manual === undefined) continue;
    if (!Array.isArray(target.manual)) fail(`${target.label} must be a list of {then, reason}; use [] when a gating check verifies every line.`);
    for (const [index, entry] of list(target.manual).entries()) {
      const label = `${target.label} entry ${index + 1}`;
      if (!record(entry)) { fail(`${label} needs then, the line, and reason, why no program can judge it.`); continue; }
      if (!nonempty(entry.reason)) fail(`${label} needs reason: why no program can judge the line.`);
      if (entry.check !== undefined && !(typeof entry.check === 'string' && /^[A-Za-z0-9_-]+$/.test(entry.check))) fail(`${label}: check is the id of the check a part moved here, as \`eval sync\` writes it.`);
      const text = bind(label, entry.then);
      if (text === null) continue;
      const key = lineId(target, text);
      if (!lineTexts.has(key)) fail(`${label}: "${entry.then}" is no THEN or AND line of scenario "${target.name}".`);
      else if (manual.has(key)) fail(`${label}: "${lineTexts.get(key)}" is in ${journeyPackage ? 'the manual lines of the journey' : 'scenario.manual'} more than once.`);
      else manual.set(key, { ...(nonempty(entry.reason) ? { reason: entry.reason.trim() } : {}),
        ...(replySelection(entry.reply) ? { reply: entry.reply } : {}) });
    }
  }
  // The checks that verify each line, the diagnostic ones that cite it, and
  // the judges of the lines the user judges.
  const bound = new Map();
  const cited = new Map();
  const judgedBy = new Map();
  const add = (map, key, entry) => map.set(key, [...(map.get(key) ?? []), entry]);
  if (checks.integration !== undefined) fail('Remove integration from checks.json: whether a package can run is worked out from its files and its last `eval check`.');
  if (!Array.isArray(checks.dependencies) || checks.dependencies.some((entry) => !record(entry) || !nonempty(entry.name) || !MODES.includes(entry.mode)
    || (entry.stand_in !== undefined && !nonempty(entry.stand_in)))) {
    fail(`dependencies must list each external dependency with name and mode (${MODES.join(', ')}), and stand_in, when given, is a sentence saying what replaces it; use [] when there is none.`);
  }
  for (const entry of list(checks.dependencies).filter((item) => record(item) && nonempty(item.name) && MODES.includes(item.mode))) {
    const problem = accessProblem(entry);
    if (problem) fail(`dependencies: ${entry.name} ${problem}`);
  }
  summary.dependencies = list(checks.dependencies).filter((entry) => record(entry) && nonempty(entry.name) && MODES.includes(entry.mode))
    .map((entry) => ({ name: entry.name, mode: entry.mode, stand_in: nonempty(entry.stand_in) ? entry.stand_in : null,
      ...(record(entry.access) && !accessProblem(entry) ? { access: accessOf(entry.access) } : {}) }));
  const standless = summary.dependencies.filter((entry) => entry.mode !== 'live' && !entry.stand_in).map((entry) => entry.name);
  if (standless.length) warn(`${item.id}: ${standless.join(', ')} ${standless.length === 1 ? 'is' : 'are'} ${standless.length === 1 ? 'a simulated or frozen dependency' : 'simulated or frozen dependencies'} with no stand_in in tests/checks.json, so what replaces ${standless.length === 1 ? 'it' : 'them'} is not on record for the review.`);
  // Not part of the task digest: it is read from checks.json, which is.
  summary.live = isLive(checks.dependencies);
  if (list(checks.checks).some(acrossAttempts)) {
    if (!summary.sealed.value || summary.live || steps.length) fail('stable across attempts requires a sealed single-task package without live dependencies.');
    else summary.stability_attempts = 2;
  }
  const ids = new Set();
  // The helper calls each code test and judge needs in its test.sh.
  const calls = [];
  // A 1.1 package whose every line the user judges has no check.
  if (current ? !Array.isArray(checks.checks) : !Array.isArray(checks.checks) || !checks.checks.length) {
    fail(current ? 'checks must be a list.' : 'checks must be a non-empty list.');
  }
  const scriptOf = (at) => (steps.length && nonempty(at) ? `steps/${at}/tests/test.sh` : 'tests/test.sh');
  // A program a code test or a judge runs: its path under tests/, or null.
  const programOf = (label, field, value, at, prefixes) => {
    const places = prefixes.map((prefix) => `tests/${prefix}`).join(' or ');
    if (!nonempty(value)) { fail(`${label} needs ${field}: the path, under tests/, of the program it runs, in ${places}.`); return null; }
    const clean = path.posix.normalize(value.trim().replace(/^\.\/+/, ''));
    if (clean.startsWith('/') || clean.startsWith('..') || !prefixes.some((prefix) => clean.startsWith(prefix))) {
      fail(`${label}: ${field} ${value} is not a path in ${places}.`);
      return null;
    }
    const where = [`tests/${clean}`, ...(steps.length && nonempty(at) ? [`steps/${at}/tests/${clean}`] : [])];
    if (!where.some((relative) => isFile(path.join(directory, relative)))) { fail(`${label}: ${field} ${where.join(' or ')} is missing.`); return null; }
    return clean;
  };
  const secondsOf = (label, check) => {
    if (check.timeout_sec === undefined) return PROGRAM_SECONDS;
    if (!Number.isInteger(check.timeout_sec) || check.timeout_sec < 1) { fail(`${label}: timeout_sec is a whole number of seconds above zero.`); return PROGRAM_SECONDS; }
    return check.timeout_sec;
  };
  // The kit's stand-in config of each service a rule names: { config, fields }
  // or { problem }.
  const standin = standinReader(kit.directory, directory);
  const report = (label, problem) => (problem.warning ? warn(`${item.id}: ${label}: ${problem.text}`) : fail(`${label}: ${problem.text}`));
  for (const line of manualEntries(checks).filter(record)) {
    if (line.reply !== undefined && !replySelection(line.reply)) fail(REPLY_SELECTION_ERROR);
    if (line.reply !== undefined && checks.schema_version !== '1.2') fail('manual reply requires checks.json 1.2 and its shipped verifier.');
    if (line.receipts !== undefined && !receiptSelection(line.receipts)) fail('manual receipts select only explicit body paths such as body.text, without paths, headers, wildcards or whole bodies.');
    if (line.observation !== undefined) {
      for (const problem of ruleProblems(line.observation, standin)) report(`manual observation for ${line.then}`, problem);
    }
  }
  // The workers' parts: what is wrong with them, and what of them `eval sync`
  // has not merged yet. A recipe that cannot be expanded is told at its check.
  if (partFiles(directory).length) {
    const merge = partsMerge(repo, directory, checks, standin);
    const shaped = merge.problems.filter((entry) => !entry.recipe);
    for (const entry of shaped) fail(`${entry.part ?? PARTS}: ${entry.check ? `${entry.check}: ` : ''}${entry.text}`);
    const unmerged = shaped.length ? [] : mergeChanges(directory, merge).map((change) => change.file);
    if (unmerged.length) fail(`${PARTS}/ holds what \`eval sync\` has not merged into ${unmerged.join(', ')} yet.`);
  }
  if (checks.happened !== undefined) {
    if (!Array.isArray(checks.happened) || !checks.happened.length) {
      fail('happened lists what shows the scenario happened, each a matcher of a stand-in\'s ledger or {"reply": true}; leave it out for the default, a reply or a ledger record.');
    }
    for (const [index, entry] of list(checks.happened).entries()) {
      const label = `happened entry ${index + 1}`;
      if (record(entry) && entry.reply !== undefined) {
        if (entry.reply !== true || Object.keys(entry).length !== 1) fail(`${label}: {"reply": true} names a reply record and nothing else.`);
      } else for (const problem of matcherProblems(entry, standin)) report(label, problem);
    }
  }
  for (const check of list(checks.checks)) {
    const label = `check ${record(check) && nonempty(check.id) ? check.id : '?'}`;
    if (!record(check) || !/^[A-Za-z0-9_-]+$/.test(check.id ?? '') || !nonempty(check.expect) || !['gating', 'diagnostic'].includes(check.role)) {
      fail(`${label} needs id, expect and role (gating or diagnostic).`);
      continue;
    }
    if (ids.has(check.id)) fail(`Duplicate check id: ${check.id}`);
    ids.add(check.id);
    if (check.kind !== undefined && !KINDS.includes(check.kind)) fail(`${label}: kind must be ${KINDS.join(', ')}; a check without kind is a verifier check.`);
    const kind = check.kind ?? 'verifier';
    // absence marks a check that passes when something is not found, such as
    // "no success notice was sent".
    if (check.absence !== undefined && typeof check.absence !== 'boolean') fail(`${label}: absence is true for a check that passes when something is not found, such as "no notice was sent", or false.`);
    if (check.absence === true && kind !== 'verifier') fail(`${label}: absence belongs to a verifier check; a ${kind} check cannot carry it.`);
    // A rule is judged by the shipped check library, which records a gating row.
    if (check.rule !== undefined && (kind !== 'verifier' || check.role !== 'gating')) fail(`${label}: rule belongs to a gating verifier check, whose result the shipped check library records.`);
    else if (check.rule !== undefined) for (const problem of [...ruleProblems(check.rule, standin), ...stabilityProblems(check, checks.checks)]) report(label, problem);
    // A recipe names an operation of a kit stand-in config, which `eval sync`
    // expands into the check's rule.
    if (check.recipe !== undefined && (kind !== 'verifier' || check.role !== 'gating')) fail(`${label}: recipe belongs to a gating verifier check, whose rule \`eval sync\` expands from it.`);
    else if (check.recipe !== undefined) {
      const expanded = recipeOf(check.recipe, standin);
      for (const text of expanded.problems) fail(`${label}: ${text}`);
      if (!expanded.problems.length && check.rule === undefined) fail(`${label}: its recipe ${check.recipe.op} is not expanded into a rule yet; \`eval sync\` writes it.`);
      else if (!expanded.problems.length && canonical(check.rule) !== canonical(expanded.rule)) {
        fail(`${label}: its rule is not what its recipe ${check.recipe.op} expands to, and \`eval sync\` writes that expansion over it. Leave recipe out to keep a rule written by hand.`);
      }
    }
    // evidence: where the Spec observes the line (its EVIDENCE marker).
    if (check.evidence !== undefined && !(typeof check.evidence === 'string' && EVIDENCE.test(check.evidence) && check.evidence !== HUMAN)) {
      fail(`${label}: evidence is where the Spec observes its line: a service, as the user names it (lowercase letters, digits and -), or reply. A line only a person can judge (human) is a manual line of its scenario, not a check.`);
    } else if (check.evidence !== undefined && record(check.rule)) for (const problem of evidenceProblems(check)) report(label, problem);
    // reply_fields: the fields of the program's JSON reply the Spec names for
    // the line (EVIDENCE reply <path>...). Its reply rule reads exit_status,
    // signal and those fields, or fields below them, and nothing else; a step
    // * reads the list the Spec names by position (signals.*.url for
    // signals.0.url), in any order.
    const replyFields = Array.isArray(check.reply_fields) ? check.reply_fields : [];
    if (check.reply_fields !== undefined && (check.evidence !== 'reply' || !replyFields.length || !replyFields.every((field) => typeof field === 'string' && REPLY_FIELD.test(field)))) {
      fail(`${label}: reply_fields lists the paths of the fields of the program's JSON reply the Spec names for its line (dotted, digits for list positions, such as leads.0.author), on a check whose evidence is reply.`);
    } else if (check.evidence === 'reply' && record(check.rule)) for (const problem of replyFieldProblems(check, checks.checks)) report(label, problem);
    if (current && check.role === 'gating') {
      // A gating check verifies one line of its own scenario, or a few that can only fail together.
      // In a journey package, a line of a scenario of its intent on the journey.
      if (journeyPackage) {
        if (!journeyLines.has(check.intent)) {
          fail(`${label} is gating, so its intent must be the requirement of a scenario on the journey${journeyLines.size ? ` (${[...journeyLines.keys()].join(', ')})` : ''}; it cites ${check.intent ?? 'no requirement'}. A check of another requirement can only be diagnostic.`);
        }
      } else if (summary.scenario && check.intent !== summary.scenario.requirement) {
        fail(`${label} is gating, so its intent must be ${summary.scenario.requirement}, the requirement of its scenario; it cites ${check.intent ?? 'no requirement'}. A check of another requirement can only be diagnostic.`);
      } else if (!summary.scenario && !requirements.has(check.intent)) {
        fail(`${label} cites ${check.intent ?? 'no requirement'}, which is not in the Spec. Every check needs a source.`);
      }
      if (kind === JUDGE) fail(`${label} is a judge, so its role is diagnostic: the user makes the line it judges gating when confirming the checks.`);
      let group = null;
      if (check.then_group !== undefined) {
        if (!Array.isArray(check.then_group) || check.then_group.length < 2 || check.then_group.length > GROUP_LIMIT) {
          fail(`${label}: then_group lists 2 to ${GROUP_LIMIT} THEN or AND lines of its scenario that can only fail together.`);
        } else {
          const keys = check.then_group.map((value, index) => bindCheck(`${label} then_group entry ${index + 1}`, check, value));
          if (keys.every((key) => key !== null)) {
            if (new Set(keys).size !== keys.length) fail(`${label}: then_group names a line more than once.`);
            else group = keys;
          }
        }
      }
      const codeKind = kind === CODE_TEST ? { kind: CODE_TEST } : {};
      if (check.then === undefined && check.then_group === undefined) fail(`${label} is gating, so it needs then: the THEN or AND line of its scenario it verifies.`);
      else if (check.then !== undefined) {
        const key = bindCheck(label, check, check.then);
        if (key !== null && group && !group.includes(key)) fail(`${label}: then "${check.then}" is not one of its then_group lines.`);
        else if (key !== null && !group) add(bound, key, { check: check.id, expect: check.expect, ...codeKind });
      }
      if (group) {
        const texts = group.map((key) => lineTexts.get(key));
        for (const key of group) add(bound, key, { check: check.id, expect: check.expect, group: texts, ...codeKind });
        summary.then_groups.push({ check: check.id, lines: texts });
      }
    } else {
      if (!requirements.has(check.intent)) fail(`${label} cites ${check.intent ?? 'no requirement'}, which is not in the Spec. Every check needs a source.`);
      if (current && check.then_group !== undefined) fail(`${label}: then_group belongs to a gating check; a diagnostic check covers no line.`);
      // A diagnostic check may cite a line, but it covers none. A judge's line is the user's.
      if (current && check.then !== undefined && kind !== JUDGE) {
        const key = bindCheck(label, check, check.then);
        if (key !== null) add(cited, key, { check: check.id, expect: check.expect });
      }
      if (!current && check.role === 'gating' && summary.scenario && requirements.has(check.intent) && check.intent !== summary.scenario.requirement) {
        warn(`${item.id}: gating check ${check.id} cites ${check.intent}, not ${summary.scenario.requirement}, the requirement of its scenario. checks.json 1.1 refuses that: a gating check verifies a line of its own scenario.`);
      }
    }
    if (current && kind === CODE_TEST) {
      const command = programOf(label, 'command', check.command, check.at, ['code/']);
      const seconds = secondsOf(label, check);
      if (command) {
        summary.code_tests.push({ check: check.id, role: check.role, command, timeout_sec: seconds, ...(nonempty(check.at) ? { at: check.at } : {}) });
        calls.push({ check, fn: check.role === 'gating' ? 'gate_code' : 'note_code', program: command, seconds });
      }
    }
    if (current && kind === JUDGE) {
      const program = programOf(label, 'program', check.program, check.at, ['judges/', 'shared/judges/']);
      const seconds = secondsOf(label, check);
      let key = null;
      if (check.then === undefined) fail(`${label} is a judge, so it needs then: the line of scenario.manual it judges.`);
      else {
        key = bindCheck(label, check, check.then);
        if (key !== null && !manual.has(key)) fail(`${label} is a judge, so then names a line the user judges, and "${lineTexts.get(key)}" is not in scenario.manual.`);
      }
      if (key !== null && manual.has(key)) add(judgedBy, key, { check: check.id, ...(program ? { program } : {}) });
      if (program) {
        summary.judges.push({ case: item.id, check: check.id, then: key !== null ? lineTexts.get(key) : check.then ?? null, program, timeout_sec: seconds, ...(nonempty(check.at) ? { at: check.at } : {}) });
        calls.push({ check, fn: 'judge', program, seconds });
      }
    }
    if (steps.length ? !steps.includes(check.at) : check.at !== undefined) {
      fail(steps.length ? `${label} needs at: one of ${steps.join(', ')}.` : `${label} has at, but the package has no steps.`);
    } else if (steps.length) summary.check_at[check.id] = check.at;
    summary.checks += 1;
    if (check.role === 'gating') summary.gating += 1;
  }
  for (const [key, entries] of bound) {
    if (manual.has(key)) {
      fail(`"${lineTexts.get(key)}" is in scenario.manual and verified by gating check ${entries.map((entry) => entry.check).join(', ')}. A line is judged by a check or by the user, not both.`);
    }
  }
  // Each code test and judge runs only through its line in the test.sh of its step.
  for (const call of calls) {
    const script = scriptOf(call.check.at);
    if (!filled(path.join(directory, script))) continue;
    const found = helperCalls(read(script)).filter((entry) => entry.id === call.check.id && entry.fn === call.fn
      && path.posix.normalize(String(entry.program ?? '').replace(/^\.\/+/, '')) === call.program);
    if (!found.length) fail(`check ${call.check.id}: ${script} has no line \`${call.fn} ${call.check.id} ${call.program}${call.seconds === PROGRAM_SECONDS ? '' : ` ${call.seconds}`}\`, so the helper never runs it.`);
    else if (found.some((entry) => (entry.seconds ?? PROGRAM_SECONDS) !== call.seconds)) fail(`check ${call.check.id}: ${script} runs ${call.program} with another timeout than its timeout_sec, ${call.seconds} seconds.`);
  }
  // A check of one step is recorded by that step's test.sh only.
  if (steps.length) {
    const at = new Map(list(checks.checks).filter((check) => record(check) && nonempty(check.id)).map((check) => [check.id, check.at]));
    for (const step of steps) {
      const elsewhere = [...new Set(helperCalls(read(`steps/${step}/tests/test.sh`)).map((entry) => entry.id).filter((id) => at.has(id) && at.get(id) !== step))];
      if (elsewhere.length) fail(`steps/${step}/tests/test.sh records ${elsewhere.join(', ')}, whose at is another step. Each step's test.sh records only the checks at that step.`);
    }
  }
  summary.manual = manual.size;
  summary.lines = [...lineTexts].map(([key, text]) => {
    const status = !current ? 'unbound' : bound.has(key) ? 'gating' : manual.has(key) ? 'manual' : 'uncovered';
    return { ...lineOf.get(key), then: text, status, gating: bound.get(key) ?? [], diagnostic: cited.get(key) ?? [], judges: judgedBy.get(key) ?? [],
      ...(status === 'manual' ? manual.get(key) : {}) };
  });
  const allManual = lineTexts.size > 0 && [...lineTexts.keys()].every((key) => manual.has(key));
  if (!summary.gating && !(current && allManual)) {
    fail(!current ? 'At least one gating check is required.' : journeyPackage ? 'At least one gating check is required, unless the manual lines of the journey list every THEN and AND line of it.'
      : 'At least one gating check is required, unless scenario.manual lists every THEN and AND line of the scenario.');
  }
  // A fixture replaces the agent with a script, or the code with a patch, so
  // the real verifier can be shown to tell a right result, a wrong one and
  // missing evidence apart.
  const produced = new Map([...ids].map((id) => [id, new Set()]));
  const names = new Set();
  // The fixtures a reviewer wrote, as candidates for counterexamples.
  const reviewed = [];
  const fixturesRoot = path.join(directory, 'tests/fixtures');
  if (!Array.isArray(checks.fixtures)) fail('fixtures must be a list; use [] until the verifier is written.');
  for (const fixture of list(checks.fixtures)) {
    const label = `fixture ${record(fixture) && nonempty(fixture.name) ? fixture.name : '?'}`;
    if (!record(fixture) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fixture.name ?? '') || !record(fixture.expect) || !Object.keys(fixture.expect).length
      || Object.entries(fixture.expect).some(([id, result]) => !ids.has(id) || !RESULTS.includes(result))) {
      fail(`${label} needs a kebab-case name and expect: a result (${RESULTS.join(', ')}) for declared check ids.`);
      continue;
    }
    // What a fixture says of itself is checked by value only.
    if (current && fixture.origin !== undefined && !ORIGINS.includes(fixture.origin)) fail(`${label}: origin must be author, review or self-review.`);
    if (current && fixture.note !== undefined && !nonempty(fixture.note)) {
      fail(`${label}: note must be a sentence saying, in the words of the business, what result the script leaves.`);
    }
    if (fixture.kind !== undefined && !FIXTURE_KINDS.includes(fixture.kind)) fail(`${label}: kind must be ${FIXTURE_KINDS.join(' or ')}.`);
    if (fixture.patch !== undefined && (!nonempty(fixture.patch) || !within(fixturesRoot, path.resolve(directory, fixture.patch)))) {
      fail(`${label}: patch is a path, from the package's folder, under tests/fixtures/.`);
    }
    // The line a counterexample breaks, when it names one.
    const line = current && fixture.then !== undefined ? bind(label, fixture.then) : null;
    if (names.has(fixture.name)) fail(`Duplicate fixture name: ${fixture.name}`);
    names.add(fixture.name);
    const form = fixtureForm(directory, fixture, steps);
    for (const problem of form.problems) fail(`${label}: ${problem}.`);
    summary.fixture_digests[fixture.name] = fixtureDigest(directory, fixture);
    if (form.patch) summary.code_patches.push(fixture.name);
    for (const [id, result] of Object.entries(fixture.expect)) produced.get(id).add(result);
    if (current && REVIEWERS.includes(fixture.origin)) reviewed.push({ ...fixture, line, patch: form.patch });
  }
  // A counterexample of a line is a reviewer's fixture that fails only that
  // line: every gating check bound to it fails, and every other gating check
  // of the package passes or cannot tell. It names every gating check, so it
  // says what it expects of each, but a script may leave out a code test of
  // another line, whose result rests on the code, not on the script. A line
  // a then_group check shares with others needs a counterexample of its own
  // that names it in then. A line a code test checks needs a code patch. A
  // line whose every check has a rule, and that it shares with no other line,
  // needs none (near_miss): the near misses the shipped check library makes
  // from a fixture that passes those checks must fail them, and `eval check`
  // proves they do.
  const gatingChecks = list(checks.checks).filter((check) => record(check) && check.role === 'gating' && ids.has(check.id));
  const gatingIds = gatingChecks.map((check) => check.id);
  const codeIds = new Set(gatingChecks.filter((check) => check.kind === CODE_TEST).map((check) => check.id));
  const ruledIds = new Set(gatingChecks.filter((check) => record(check.rule) && (check.kind ?? 'verifier') === 'verifier').map((check) => check.id));
  for (const row of summary.lines) {
    if (row.status !== 'gating') { row.counterexamples = []; continue; }
    const own = new Set(row.gating.map((entry) => entry.check));
    const grouped = row.gating.some((entry) => entry.group);
    const code = row.gating.some((entry) => entry.kind === CODE_TEST);
    row.counterexamples = reviewed.filter((fixture) => (fixture.line === null ? fixture.then === undefined && !grouped : fixture.line === thenKey(row.then))
      && (!code || fixture.patch)
      && gatingIds.every((id) => (own.has(id) ? fixture.expect[id] === 'fail'
        : codeIds.has(id) && !fixture.patch && fixture.expect[id] === undefined ? true : ['pass', 'unknown'].includes(fixture.expect[id]))))
      .map((fixture) => ({ fixture: fixture.name, origin: fixture.origin, ...(fixture.patch ? { code_patch: true } : {}) }));
    if (grouped) row.grouped = true;
    if (code) row.code_test = true;
    if (!grouped && row.gating.every((entry) => ruledIds.has(entry.check))) row.near_miss = true;
  }
  if (!has('task.toml')) fail('task.toml is missing.');
  // Whether the package can run is worked out here, never declared by its author.
  const missing = [];
  const detail = [];
  const lack = (what, why) => { missing.push(what); detail.push(`${what}: ${why}`); };
  const written = (file) => filled(path.join(directory, file));
  const inputs = steps.length ? steps.map((step) => `steps/${step}/instruction.md`) : ['instruction.md'];
  if (tracePackage(directory)) {
    let config;
    try { config = readJSON(path.join(directory, TRACE_CONFIG)); } catch { /* Invalid below. */ }
    if (config?.kind !== 'external-json-trace' || !validTracePath(config.path)) fail(`${TRACE_CONFIG} must name the trusted trace's absolute container file path.`);
    if (list(checks.checks).some((check) => check?.kind && check.kind !== 'verifier')) {
      fail('An external JSON trace package supports verifier checks. Use an application package for code tests and judges.');
    }
    if (!written('tests/assess.py')) fail('tests/assess.py is missing or still the trace template: implement evaluate(trace) for the Spec checks.');
  }
  // Check the bytes the adapter will actually receive. Older packages can
  // omit stages and a multi-step package carries separate instructions.
  for (const file of inputs) {
    // inspectStages validated all paths against this exact instruction above.
    if (file === 'instruction.md' && checks.journey_case?.input_bindings?.length &&
        read(file) === checks.journey_case.instruction.trim() + '\n') continue;
    for (const { reason, ...facts } of instructionSlotGaps(read(file))) {
      issue('capability_unavailable', reason, { ...facts, file });
    }
  }
  const unwritten = inputs.filter((file) => !written(file));
  if (unwritten.length) lack('instruction', `${unwritten.join(', ')} ${unwritten.length === 1 ? 'is' : 'are'} missing or still the template: the exact input the evaluated agent receives`);
  // The sealed docker-compose.yaml `eval new` writes builds nothing by itself.
  const composeBuilds = () => {
    const { compose } = readCompose(path.join(directory, 'environment/docker-compose.yaml'));
    return record(compose?.services) && Object.values(compose.services).some((service) => record(service) && service.build !== undefined && service.build !== null);
  };
  if (!has('environment/Dockerfile') && !(has('environment/docker-compose.yaml') && composeBuilds())) {
    lack('environment', has('environment/docker-compose.yaml')
      ? 'environment/docker-compose.yaml builds no service and there is no environment/Dockerfile'
      : 'there is no environment/Dockerfile or docker-compose.yaml');
  }
  const scripts = steps.length ? steps.map((step) => `steps/${step}/tests/test.sh`) : ['tests/test.sh'];
  const unscripted = scripts.filter((file) => !written(file));
  if (unscripted.length) lack('verifier', `${unscripted.join(', ')} ${unscripted.length === 1 ? 'is' : 'are'} missing or still the template checks`);
  // The verifier's own files, but the fixtures and the copy of the kit's
  // verifier/, which validateEval reads once from the kit.
  const verifierFiles = executed(directory, 'Task.md').filter((file) => {
    const relative = relativeOf(directory, file);
    return /^(?:steps\/[^/]+\/)?tests\//.test(relative) && !/^(?:steps\/[^/]+\/)?tests\/(?:fixtures|shared)\//.test(relative);
  });
  const agentLogs = namesAgentLogs(directory, verifierFiles);
  if (agentLogs.length) warn(`${item.id}: ${agentLogs.join(', ')} ${agentLogs.length === 1 ? 'names' : 'name'} ${AGENT_LOGS_TEXT}`);
  if (!adapter) lack('kit', 'no adapter: neither the kit\'s harness.json nor the package\'s names an agent');
  // The results a fixture proves of each gating check, but of a code test,
  // whose results rest on the code: a baseline failure or a code patch proves
  // it can fail, and an accepted run that it passes.
  const uncovered = [...produced].filter(([id]) => gatingIds.includes(id) && !codeIds.has(id))
    .flatMap(([id, results]) => RESULTS.filter((result) => !results.has(result)).map((result) => `${id} ${result}`));
  // In checks.json 1.1 the full tier asks a fixture of one kind only: an
  // unknown, with the scenario run but its evidence missing, for each gating
  // check that asserts absence and for each gating check of a live package.
  // Harbor's nop agent never runs the scenario, so the probe cannot show what
  // such a check does when the evidence cannot be read, and "none were sent"
  // passes on missing evidence. A check with a rule needs none: the near miss
  // without any evidence must leave it unknown.
  const triggered = current ? gatingChecks.filter((check) => check.kind !== CODE_TEST && !ruledIds.has(check.id) && (check.absence === true || summary.live))
    .filter((check) => !produced.get(check.id)?.has('unknown')).map((check) => `${check.id}${check.absence === true ? ' (asserts absence)' : ' (live package)'}`) : [];
  const unreviewed = summary.lines.filter((row) => row.status === 'gating' && !row.counterexamples.length && !row.near_miss);
  // The checks with a rule no fixture expects to pass, of which no near miss
  // can be made.
  const unpassed = gatingChecks.filter((check) => ruledIds.has(check.id) && !produced.get(check.id)?.has('pass')).map((check) => check.id);
  // What the tier decides is left to finishCase, once the tier of the whole
  // change is known.
  summary.pending = { missing, detail, current, uncovered, triggered, unreviewed, unpassed,
    last: readCheckRecord(repo, name, item.id, { proofProvider: context.proofProvider }) };
  return summary;
}

// Whether a package can run, by the tier whose rules the change is held to.
// Both tiers prove "cannot tell when nothing happened" by the probe of
// `eval check`: every gating check but a code test came out unknown when
// Harbor's nop agent did nothing, with the package as it runs. Pass is
// proved by the accepted run. In the full tier every line a program checks
// also needs a reviewer's counterexample, and each gating check that asserts
// absence, or belongs to a live package, a fixture that leaves it unknown
// with the scenario run (triggered). A line whose checks all have a rule
// (near_miss) needs neither, but a fixture that passes each such check
// (unpassed): `eval check` proves the near misses made from it fail, and are
// unknown without evidence. In the light tier, which holds only for
// code whose result is fixed, each line's proof that its checks can fail is
// asked for when the user confirms the checks (line_unproven), and again at
// acceptance. Fixtures written anyway are still proved. Task.md and the
// kit's PROJECT.md are notes, never a condition. A package in checks.json
// 1.0 is held to the full tier of 0.2.0: a fixture for each result of every
// gating check but a code test, and a counterexample for every line.
function finishCase(summary, tier) {
  const pending = summary.pending;
  delete summary.pending;
  if (!pending) return;
  const missing = [...pending.missing];
  const detail = [...pending.detail];
  const lack = (what, why) => { missing.push(what); detail.push(`${what}: ${why}`); };
  const light = tier === 'light' && pending.current;
  if (!light) {
    if (!pending.current && pending.uncovered.length) lack('fixtures', `no fixture expects ${pending.uncovered.join(', ')}`);
    if (pending.current && pending.triggered.length) {
      lack('fixtures', `no fixture leaves ${pending.triggered.join(', ')} unknown with the scenario run and its evidence missing; the probe never runs the scenario, so it cannot show this`);
    }
    if (pending.unpassed.length) {
      lack('fixtures', `no fixture expects pass for ${pending.unpassed.join(', ')}: the near misses that prove a check with a rule can fail are made from the evidence of a fixture it passes`);
    }
    // Every line a program checks needs a counterexample from a reviewer, which
    // eval check then proves the verifier rejects.
    if (pending.unreviewed.length) missing.push('review');
    for (const row of pending.unreviewed) {
      detail.push(`review: no reviewer counterexample fails only "${row.then}"${row.code_test ? ', as a code patch the line\'s code tests fail on' : ''}${row.grouped ? ', naming the line in its then, since a then_group check shares it' : ''}`);
    }
  }
  if (!missing.length) {
    const stale = [...new Set([fixtureStale(pending.last, summary), ...(pending.current ? [probeStale(pending.last, summary)] : [])].filter(Boolean))];
    if (stale.length) lack('check', `\`eval check\` has not proved the package as it is: ${stale.join('; ')}`);
  }
  summary.integration = { state: missing.length ? 'awaiting_integration' : 'ready', missing, detail };
}

// Read-only. Structure and sources are checked here; whether an expectation is
// faithful to the Spec and whether a verifier is sound stay with the author.
// The packages are read against the current export, or, when the Spec
// validates and is not exported, against its draft (draft): a package bound
// to the draft is draft_bound. Coverage is worked out per scenario, across
// every package of it.
export function validateEval(repo, name, { proofProvider = changeEnvironment(repo, name) } = {}) {
  const root = path.join(eddDirectory(repo, name), 'evals');
  const frozen = frozenSpec(repo, name);
  const gaps = frozen.gaps.map((gap) => passedOn(gap));
  const draft = frozen.handoff ? null : draftHandoff(repo, name, frozen);
  const source = frozen.handoff ? { id: frozen.handoff.id, handoff: frozen.handoff.handoff, draft: false } : draft;
  const warnings = [];
  const ignored = ignoredArtifacts(repo, name).warning;
  if (ignored) warnings.push(ignored);
  // One row per THEN or AND line of each package's scenario.
  const thenLines = [];
  // The tier the change qualifies for with the model harness.json names; a
  // checks confirmation adds the model of its run plan. readiness is the tier
  // whose rules decide which packages are ready (finishCase).
  const kitModel = harnessSettings(kitDirectory(repo)).model;
  const report = (cases = [], coverage = null, tier = null) => {
    const structural = gaps.filter((gap) => gap.kind !== 'business' && !['integration_pending', 'draft_bound'].includes(gap.code));
    const runnable = cases.filter((item) => item.integration?.state === 'ready' && item.status === 'confirmed' && !item.errors.length && !item.draft_bound);
    return {
      change: name, valid: structural.length === 0,
      business_ready: gaps.every((gap) => gap.code === 'integration_pending'),
      ready_for_run: structural.length === 0 && runnable.length > 0 && gaps.every((gap) => gap.code === 'integration_pending'),
      spec: frozen.handoff ? frozen.handoff.id : null,
      draft: draft ? { id: draft.id } : null,
      map: source?.handoff.context?.map?.status === 'available' ? source.handoff.context.map : null,
      tier: tier ?? { ...changeTier(repo, cases, kitModel), readiness: 'full' },
      cases, coverage, then_lines: thenLines, gaps, warnings,
    };
  };
  if (!source) return report();
  if (draft) warnings.push(`The Spec is not exported: the packages are read against its draft (${short(draft.id)}), and a package bound to the draft can be validated and proved, never confirmed, baselined or run.`);
  const scenarios = scenariosOf(source.handoff);
  const items = readCases(root);
  gaps.push(...runtimeGaps(repo, name, items));
  const evalsPath = `.genesis/edd/${name}/evals`;
  if (!items.length) {
    gaps.push(gapOf('cases_missing', 'package', 'agent', 'artifact', source.handoff.workflow
      ? 'The Workflow needs one shared journey package with a binding for every stage, or a complete scenario set for mutually exclusive outcomes.'
      : 'No eval packages yet: each scenario of the Spec needs one.', { path: evalsPath }));
    return report();
  }
  const kit = readKit(repo);
  const standins = path.join(kit.directory, 'standins');
  if (existsSync(standins)) {
    const services = readdirSync(standins).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const item of items) {
      const environment = path.join(item.directory, 'environment');
      const evalCompose = services.includes('slack') ? readCompose(path.join(environment, 'docker-compose.yaml')).compose : undefined;
      const conflicts = hostedCompatibility(kit.directory, services, environment, { evalCompose });
      warnings.push(...conflicts.map(({ reason }) => item.id + ': ' + reason + ' Incompatible with the shipped cloud definition. Local Docker remains available.'));
    }
  }
  const ignoreFile = localPath(repo, '.dockerignore');
  const dockerignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : '';
  const resolved = path.resolve(repo);
  const context = { repo: resolved, handoff: source.handoff, name, dockerignore, kit, source, proofProvider, protected: protectedRoots(resolved, kit.directory) };
  const cases = [];
  const gated = new Set();
  const seen = new Set();
  const legacy = [];
  // Every package is read first: which packages are ready depends on the tier
  // of the whole change, and a line's coverage on every package of its scenario.
  let views;
  try { views = packageViews(source.handoff, items); }
  catch (error) {
    gaps.push(gapOf('scenario_set_invalid', 'package', 'agent', 'technical', error.message));
    return report();
  }
  const validated = items.map((item) => {
    const errors = [];
    const issues = [];
    const summary = validateCase(views.has(item.id) ? { ...context, handoff: views.get(item.id) } : context, item, (message) => errors.push(message), (message) => warnings.push(message),
      (code, message, facts) => issues.push({ code, message, facts }));
    return { item, summary, errors, issues };
  });
  const tier = changeTier(repo, validated.map((entry) => entry.summary), kitModel, { name, spec: source.id });
  const readiness = readinessTier(repo, name, source.id, validated.map((entry) => entry.summary), tier.eligible);
  const mismatches = sharedCodeMismatches(repo, name, items.map((item) => item.id));
  // The kit's copy of the shipped stand-in server, which every package's
  // stand-ins run.
  for (const entry of mismatches.filter((found) => !found.case)) {
    gaps.push(gapOf('shared_code_mismatch', 'kit', 'agent', 'artifact', entry.actual === null
      ? `${entry.file} is missing: the kit's copy of the stand-in server this release ships, which the stand-in configs under standins/ run, as before the first \`eval sync\`. \`eval sync\` writes it into the kit.`
      : `${entry.file} differs from the stand-in server this release ships, so every package's stand-ins would run other code than the shipped one. The server is not edited in the kit; \`eval sync\` writes the shipped one.`,
    { path: entry.file, files: [entry.file], mismatches: [entry] }));
  }
  // The packages bound to the Spec read here, by scenario, with their rows,
  // and the scenarios a journey package leaves out of its scope.
  const perScenario = new Map();
  const counted = [];
  const outOfScopeKeys = new Set();
  for (const { item, summary, errors, issues } of validated) {
    finishCase(summary, readiness);
    const { lines: rows, ...shown } = summary;
    cases.push({ ...shown, errors: [...errors, ...issues.map((entry) => entry.message)] });
    const where = `${evalsPath}/${item.id}`;
    for (const message of errors) {
      gaps.push(gapOf('case_invalid', 'package', 'agent', 'technical', `${item.id}: ${message}`, { case: item.id, path: where }));
    }
    for (const entry of issues) {
      gaps.push(gapOf(entry.code, 'package', 'agent', 'technical', `${item.id}: ${entry.message}`, { case: item.id, ...entry.facts, path: entry.facts?.path ?? where }));
    }
    const own = mismatches.filter((entry) => entry.case === item.id);
    if (own.length) {
      // A copy that is not there, as on a clone: Git does not hold these copies.
      const missing = own.filter((entry) => entry.actual === null && entry.expected !== null);
      const differing = own.filter((entry) => !missing.includes(entry));
      const named = (entries) => entries.map((entry) => entry.file).join(', ');
      const helpers = missing.some((entry) => entry.file === CHECKS_HELPER) ? 'the shipped helper, of the shipped check library' : 'the shipped helper';
      gaps.push(gapOf('shared_code_mismatch', 'package', 'agent', 'artifact',
        `${item.id}: ${[
          ...(missing.length ? [`${named(missing)} ${missing.length === 1 ? 'is' : 'are'} missing: the package's ${missing.length === 1 ? 'copy' : 'copies'} of ${helpers} or of the kit's verifier/ folder. Git does not keep these copies, so a clone starts without them. \`eval sync\` writes ${missing.length === 1 ? 'it' : 'them'} into the package.`] : []),
          ...(differing.length ? [`${named(differing)} ${differing.length === 1 ? 'differs' : 'differ'} from the shipped helper and the kit's verifier/ folder, so the package would not run the shared verifier code a review reads. Shared verifier code is edited in the kit; \`eval sync\` writes it into the package.`] : []),
        ].join(' ')}`,
        { case: item.id, path: where, files: own.map((entry) => entry.file), mismatches: own }));
    }
    if (!record(item.checks)) continue;
    const bound = item.checks.spec_ref?.sha256;
    if (nonempty(bound) && bound !== source.id) {
      gaps.push(gapOf('case_stale', 'package', 'agent', 'technical',
        `${item.id} is bound to another Spec (${short(bound)}${item.checks.spec_ref?.draft === true ? ', a draft' : ''}) than the one read here (${short(source.id)}${source.draft ? ', the draft' : ''}). Its old expectations do not carry over by themselves: each then and scenario.manual entry is checked again against the current scenario.`,
        { case: item.id, path: `${where}/tests/checks.json`, bound_to: summary.bound_to, current: source.id }));
      continue;
    }
    if (summary.draft_bound) {
      gaps.push(gapOf('draft_bound', 'package', 'agent', 'artifact',
        `${item.id} is bound to a Spec draft (${short(bound)}), not to an export: it can be validated and proved, and nothing confirms, baselines or runs it until it is bound to an export.`,
        { case: item.id, path: `${where}/tests/checks.json`, draft: bound }));
    }
    // Collect each journey row under the scenario its check or manual line belongs to.
    for (const scenario of summary.journey ?? (summary.scenario ? [summary.scenario] : [])) {
      const key = scenarioKey(scenario);
      const own = summary.journey ? rows.filter((row) => row.requirement === scenario.requirement && row.scenario === scenario.name) : rows;
      const group = perScenario.get(key) ?? { requirement: scenario.requirement, scenario: scenario.name, packages: [] };
      group.packages.push({ id: item.id, rows: own });
      perScenario.set(key, group);
      counted.push({ id: item.id, key, rows: own });
      seen.add(key);
    }
    for (const scenario of summary.out_of_scope ?? []) outOfScopeKeys.add(scenarioKey(scenario));
    if (summary.schema_version === '1.0') legacy.push(item.id);
    for (const check of Array.isArray(item.checks.checks) ? item.checks.checks : []) if (check?.role === 'gating') gated.add(check.intent);
    if (item.checks.status === 'draft') {
      gaps.push(gapOf('case_draft', 'spec', 'user', 'business',
        `${item.id} holds an expectation the Spec does not state (status draft in tests/checks.json). Whether the business accepts it is the user's decision, settled in the Spec.`,
        { case: item.id, path: `${where}/tests/checks.json` }));
    }
    if (summary.integration?.state === 'awaiting_integration') {
      const kitOnly = summary.integration.missing.every((entry) => entry === 'kit');
      gaps.push(gapOf('integration_pending', kitOnly ? 'kit' : 'package', 'agent', 'artifact', `${item.id} is not runnable yet. ${summary.integration.detail.join('; ')}.`,
        { case: item.id, path: where, missing: summary.integration.missing }));
    }
  }
  // Coverage across the packages of each scenario: a line is checked when a
  // gating check of any of them verifies it, and judged by the user when one
  // of them lists it in scenario.manual; never both.
  const lineStates = new Map();
  for (const [key, group] of perScenario) {
    const states = new Map();
    for (const pkg of group.packages) {
      for (const row of pkg.rows) {
        const line = thenKey(row.then);
        const state = states.get(line) ?? { text: row.then, gating: [], manual: [], open: [], unbound: [] };
        if (row.status === 'gating') state.gating.push(pkg.id);
        else if (row.status === 'manual') state.manual.push(pkg.id);
        else if (row.status === 'uncovered') state.open.push(pkg.id);
        else if (row.status === 'unbound') state.unbound.push(pkg.id);
        states.set(line, state);
      }
    }
    lineStates.set(key, states);
    for (const state of states.values()) {
      if (state.gating.length && state.manual.length) {
        gaps.push(gapOf('then_conflict', 'package', 'agent', 'technical',
          `"${state.text}" of scenario "${group.scenario}" is verified by a gating check of ${state.gating.join(', ')} and listed in scenario.manual of ${state.manual.join(', ')}. A line is judged by a check or by the user, not both.`,
          { case: state.gating[0], cases: [...state.gating, ...state.manual], requirement_id: group.requirement, scenario: group.scenario, then: state.text }));
      }
      // Shared outcomes and constraints apply independently to every selected
      // scenario. A different scenario's passing check cannot fill this gap.
      if (views.size && state.open.length && (state.gating.length || state.manual.length)) {
        for (const id of state.open) gaps.push(gapOf('then_uncovered', 'package', 'agent', 'artifact',
          `${id}: the selected outcome "${state.text}" needs its own evidence in this scenario.`,
          { case: id, cases: [id], path: `${evalsPath}/${id}/tests/checks.json`, requirement_id: group.requirement, scenario: group.scenario, then: state.text }));
      }
      if (!state.gating.length && !state.manual.length && state.open.length) {
        gaps.push(gapOf('then_uncovered', 'package', 'agent', 'artifact',
          `No gating check of a package of scenario "${group.scenario}" verifies "${state.text}", and none lists it in scenario.manual. A diagnostic check covers no line.`,
          { case: state.open[0], cases: state.open, path: `${evalsPath}/${state.open[0]}/tests/checks.json`, requirement_id: group.requirement, scenario: group.scenario, then: state.text }));
      }
    }
  }
  for (const { id, key, rows } of counted) {
    const group = perScenario.get(key);
    const states = lineStates.get(key);
    for (const row of rows) {
      const state = states.get(thenKey(row.then));
      const elsewhere = !views.size && row.status === 'uncovered' && (state.gating.length || state.manual.length);
      thenLines.push({ case: id, requirement: group.requirement, scenario: group.scenario, ...row,
        ...(elsewhere ? { status: 'elsewhere', covered_by: [...state.gating, ...state.manual] } : {}) });
    }
  }
  // One count per line of a scenario, across its packages.
  const unique = [...lineStates.values()].flatMap((states) => [...states.values()]);
  const statusOf = (state) => (views.size && state.open.length ? 'uncovered' : state.gating.length ? 'gating' : state.manual.length ? 'manual' : state.open.length ? 'uncovered' : 'unbound');
  // Requirements with a scenario whose every line is the user's to judge.
  const judged = new Set();
  for (const [key, states] of lineStates) {
    const all = [...states.values()];
    if (all.length && all.every((state) => statusOf(state) === 'manual')) judged.add(perScenario.get(key).requirement);
  }
  if (legacy.length) {
    const one = legacy.length === 1;
    warnings.push(`${legacy.join(', ')} ${one ? 'uses' : 'use'} checks.json 1.0: ${one ? 'its' : 'their'} checks do not name the THEN lines they verify, so whether every line is checked is not known, and ${one ? 'it has' : 'they have'} no reviewer counterexamples. \`eval confirm\` needs 1.1, and \`loop start\` refuses 1.0 packages. Upgrading changes ${one ? 'the package' : 'each package'}, so a baseline recorded before it compares nothing with ${one ? 'it' : 'them'}.`);
  }
  const manual = thenLines.filter((row) => row.status === 'manual');
  if (manual.length) {
    const one = manual.length === 1;
    warnings.push(`The user judges ${one ? 'this THEN line' : 'these THEN lines'} at acceptance, since no check verifies ${one ? 'it' : 'them'}: ${manual.map((row) => `"${row.then}" in ${row.case} (${row.reason})${row.judges?.length ? `, with judge ${row.judges.map((entry) => entry.check).join(', ')} recorded for diagnosis` : ''}`).join('; ')}.`);
  }
  // Checks bind the text, so a line written twice in a scenario is one line.
  for (const item of scenarios) {
    const counts = new Map();
    for (const text of item.then) counts.set(thenKey(text), [...(counts.get(thenKey(text)) ?? []), text]);
    for (const [, texts] of counts) {
      if (texts.length > 1) warnings.push(`Scenario "${item.name}" of ${item.requirement} lists "${texts[0]}" more than once. Checks bind the text, so the copies count as one line.`);
    }
  }
  if (!gated.size && judged.size) {
    warnings.push('No package of this change has a gating check: the user judges every THEN line. A run passes only on gating checks, so no run of this change can pass, and `loop start` refuses it (gating_missing).');
  }
  const untold = cases.filter((item) => !item.task_md && item.dependencies.length).map((item) => item.id);
  if (untold.length) {
    warnings.push(`${untold.join(', ')} ${untold.length === 1 ? 'declares dependencies and has' : 'declare dependencies and have'} no Task.md, so how the environment differs from production and the choices the Spec does not state are not on record. Its headings: ${TASK_HEADINGS.join('; ')}.`);
  }
  if (!kit.notes) warnings.push('The kit\'s PROJECT.md is missing or still the template: nothing records how the program is started, its dependencies or the known traps for the next package.');
  const kitVerifier = path.join(kit.directory, 'verifier');
  const verifierFiles = ownFiles(kitVerifier).filter((file) => !file.split(path.sep).includes('__pycache__'));
  const kitAgentLogs = namesAgentLogs(kitVerifier, verifierFiles);
  if (kitAgentLogs.length) warnings.push(`The kit's ${kitAgentLogs.map((file) => `verifier/${file}`).join(', ')} ${kitAgentLogs.length === 1 ? 'names' : 'name'} ${AGENT_LOGS_TEXT}`);
  // A package without shared counts every file of the kit's verifier/, so one
  // edit there changes all such packages: their proofs and their verdicts.
  const whole = items.filter((item) => record(item.checks) && item.checks.shared === undefined).map((item) => item.id);
  if (verifierFiles.length && whole.length > 1) {
    warnings.push(`${whole.join(', ')} list no shared modules in tests/checks.json, so each counts every file of the kit's verifier/: any edit there changes all ${whole.length} packages, runs their proofs again and asks for their verdicts again. Split verifier/ by business area and list in shared only the modules each package uses.`);
  }
  // A scenario a journey package leaves out of its scope is no gap.
  const uncovered = scenarios.filter((item) => !seen.has(scenarioKey(item)) && !outOfScopeKeys.has(scenarioKey(item)));
  for (const item of uncovered) {
    gaps.push(gapOf('scenario_uncovered', 'package', 'agent', 'artifact', `No package for scenario "${item.name}" of ${item.requirement}.`,
      { requirement_id: item.requirement, scenario: item.name, path: evalsPath }));
  }
  // A requirement whose 1.1 packages leave every line to the user needs no
  // gating check, and neither does one whose every scenario a journey package
  // leaves out of its scope.
  const outOfScopeOnly = (requirement) => requirement.scenarios.length > 0
    && requirement.scenarios.every((scenario) => outOfScopeKeys.has(scenarioKey({ requirement: requirement.id, name: scenario.name })));
  const ungated = source.handoff.requirements.filter((requirement) => !gated.has(requirement.id) && !judged.has(requirement.id) && !outOfScopeOnly(requirement))
    .map((requirement) => requirement.id);
  for (const id of ungated) {
    gaps.push(gapOf('requirement_uncovered', 'package', 'agent', 'artifact', `${id} has no gating check. Every accepted requirement needs one before the change can pass.`,
      { requirement_id: id, path: evalsPath }));
  }
  const count = (status) => unique.filter((state) => statusOf(state) === status).length;
  return report(cases, { scenarios: scenarios.length, covered: scenarios.length - uncovered.length, requirements_without_gating_check: ungated,
    lines: { total: unique.length, gating: count('gating'), manual: count('manual'), uncovered: count('uncovered'), unbound: count('unbound') } },
  { ...tier, readiness });
}
