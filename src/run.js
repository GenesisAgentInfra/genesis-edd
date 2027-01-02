import { packageViews } from './scenario-set.js';
import { acrossAttempts, compareAttempts } from './stability.js';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { parallelRunInputs } from './parallel.js';
import { changeRuntime } from './prepare.js';
import { runtimeBindings, unboundEnv } from './runtime-contract.js';
import { checkHarness, runtimeHarness, runtimeAgent, runtimeProblem, writeHarness } from './runtime-harness.js';
import { probeVerifier } from './model-stub.js';
import { boundProbeSeeds, currentProbeSeeds, probeSeeds } from './probe-seeds.js';
import { deferReasons, probeInput, probeJob, probeCoverage, probeServices, recordVerification, runtimeProof, saveProbeEvidence, verifyEnvironment } from './runtime-receipt.js';
import { composeText } from './compose.js';
import { stageApplication, stageDaytonaTask } from './daytona.js';
import { matchesDesktopMovie } from './desktop.js';
import { promptModelKey } from './model-prompt.js';
import { MODEL_PROVIDER_ENV } from './model-access.js';
import { interactiveModelOptions, modelAccessEvidence, modelSelection, requireModelSource } from './model-plan.js';
import { cloudCatalog, liveBrowserNeeds, screenCompatible } from './capabilities.js';
import { browserControl, ownerLoginSteps } from './browser-tools.js';
import { archiveConfirmed, evalInterruption, inspectAttempt, interruption, missingJobReason, paused, reconciliations, reviewedInputs, reviewStamp } from './check-admission.js';
import { checkpointAttempt, checkpointOptions, initializeCheckpoint, planResume, resumeSource } from './run-recovery.js';
import { previewRunUpload, reviewBindings, runUploadPlan, uploadPackage, validateRunUpload } from './run-upload.js';
import { cloudAccess, hostedCall, hostedCompatibility, hostedInputDigest, runnerQuota, runnerTools, stageInstaBox } from './instabox.js';
import { cloudBlocked } from './hosted-job.js';
import { checkProofInputs, probeBuildContext, proofBatch, proofCost, proofInputs } from './proof-batch.js';
import { reserveRepair } from './seed-repairs.js';
import { preflightShell } from './eval-shell.js';
import { hostedBaselineBindings, stageHostedEval } from './hosted-eval.js';
import path from 'node:path';
import { dockerignore, stringify } from './dependencies.js';
import { ROOT, applicationDigest, codeState, digest, genesisRuleGap, isGenerated, listFiles, localPath, readJSON, requireProject, writeJSON } from './project.js';
import {
  PROBE_FOLDER, readCases, casesDigests, checksConfirmation, composeDemands, composeFacts, confirmationById, confirmationOf, digestsAt, draftBound as boundToDraft, eddDirectory, entryDigests, evalFilesChanged, evalSnapshot,
  fixtureDigest, fixturePatch, fixturesProvedFor, isLive, kitDirectory, kitScope, manualEntries, packageSteps, parseToml, probeHolds, projectReads, readCheckRecord, reportedModelUse, samePackage, sharedCodeMismatches, reviewLineKey, thenKey,
  browserNetworkDisabled, inspectStages, requireSpec, savePackageProof, sealedOf, taskToml, validateEval,
} from './eval.js';
import { buildDigests, buildIdentities, identityDifference, identityFacts } from './identity.js';
import { appendDecision, appendRunIndex, ignoreRecords, latestDecision, readRunIndex } from './records.js';
export { ignoreRecords } from './records.js';
import { changeEnvironment } from './change-environment.js';
// run.js and loop.js import each other: a head run inside a loop asks
// loopStatus whether the loop goes on and whether a full run is a screen run
// or the final run. The cycle is safe because neither module uses the other's
// exports while it loads; keep the top level of both free of such calls.
import { headRunGap, loopPhase, loopStatus, writeReport } from './loop.js';

// Where the loop of loop.json stands (loopPhase), or null when its status
// cannot be read. For the wording of a message only.
const phaseOf = (repo, name) => {
  try { return loopPhase(loopStatus(repo, name)); } catch { return null; }
};

const UNAVAILABLE = ['no_implementation', 'execution_blocked', 'incompatible_tasks'];
const RESULTS = ['pass', 'fail', 'unknown'];

// GENESIS_EDD_HARBOR holds a JSON array when Harbor is not on PATH as `harbor`.
// Harbor does not start in the folder the CLI was called in (harborFolder), so
// a word that is a relative path is made absolute here: the first word when
// it is written as a path, and a later word, or what follows the `=` of an
// option, when it is written as one (`.`, `..` or with a separator) and
// names a file or a folder that is there from where the CLI was called, as
// in ["node", "tools/harbor.mjs"] or ["uv", "run", "--project", "tools/harbor",
// "harbor"]. Any other word stays as it is written.
function harborCommand() {
  const custom = process.env.GENESIS_EDD_HARBOR;
  if (!custom) return ['harbor'];
  const command = JSON.parse(custom);
  if (!Array.isArray(command) || !command.length || command.some((part) => typeof part !== 'string')) {
    throw new Error('GENESIS_EDD_HARBOR must be a JSON array of command words.');
  }
  const [bin, ...rest] = command;
  const written = (word) => (/[\\/]/.test(word) || word === '.' || word === '..') && !path.isAbsolute(word) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(word);
  const there = (word) => (written(word) && existsSync(path.resolve(word)) ? path.resolve(word) : word);
  const later = (word) => {
    const option = word.match(/^(-[^=]*=)(.+)$/s);
    return option ? `${option[1]}${there(option[2])}` : word.startsWith('-') ? word : there(word);
  };
  return [/[\\/]/.test(bin) && !path.isAbsolute(bin) ? path.resolve(bin) : bin, ...rest.map(later)];
}

// Harbor loads a `.env.local` of its working directory into its own
// environment (`harbor run` does, before it asks about host variables), which
// would hand it a variable the user did not allow, and every other key of
// that file. So no Harbor child starts where the CLI was called, which is
// often the project: a call of a package starts in the folder the CLI made
// for that call (harborCall), and the version probe in an empty folder made
// for it and removed after it (harborFolder).

// A list of folders such as PATH with every relative entry made absolute, so
// that it names the same folders from there. An absolute entry stays as it
// is written.
const absoluteList = (value) => value.split(path.delimiter).map((entry) => (path.isAbsolute(entry) ? entry : path.resolve(entry))).join(path.delimiter);
// What a Harbor child's environment gets for PATH: nothing when every entry
// is absolute already.
function harborPath() {
  const given = process.env.PATH;
  return given && absoluteList(given) !== given ? { PATH: absoluteList(given) } : {};
}
// The same for the PYTHONPATH the CLI was called with, which a Harbor found
// through a relative entry of it needs wherever it starts.
function pythonPath() {
  const given = process.env.PYTHONPATH;
  return given && absoluteList(given) !== given ? { PYTHONPATH: absoluteList(given) } : {};
}
// Runs `probe` with an empty folder for a Harbor child to start in. When no
// temporary folder can be made the folder is the CLI's own Harbor module
// folder, which ships with the CLI and holds no `.env.local` either.
function harborFolder(probe) {
  let folder = null;
  try { folder = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-probe-')); } catch { /* the CLI's own folder */ }
  try { return probe(path.resolve(folder ?? path.join(ROOT, 'src/harbor'))); } finally {
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}

// Docker and Harbor as they are on this machine: Harbor's version line, whether
// Docker runs, and the CPUs Docker reports (cpus), null when it does not say.
// Read-only.
export function runTools(backend = 'docker') {
  if (backend === 'instabox') return runnerTools();
  if (!['docker', 'daytona', 'instabox'].includes(backend)) throw new Error('--env must be docker, instabox or daytona.');
  const gaps = [];
  const [bin, ...rest] = harborCommand();
  const probe = harborFolder((cwd) => spawnSync(bin, [...rest, '--version'], { cwd, encoding: 'utf8', timeout: 120_000, env: { ...process.env, ...harborPath(), ...pythonPath() } }));
  const harbor = probe.status === 0 ? probe.stdout.trim().split('\n').pop() : null;
  if (!harbor) {
    // A probe can fail for reasons other than a missing install, such as a
    // sandbox that blocks the tool's cache. Pass the tool's own words on.
    const reason = (probe.error?.message ?? probe.stderr ?? '').trim().split('\n').pop();
    // A command of the user's own may have found Harbor from the folder the
    // CLI was called in, which is not where Harbor starts.
    const elsewhere = process.env.GENESIS_EDD_HARBOR
      ? ' Harbor is not started in the folder genesis-edd was called in, so a command that finds Harbor from its working directory, by a relative path that names nothing there or by a project `uv run` looks for from there, has to name that place by an absolute path.'
      : '';
    gaps.push({ code: 'harbor_missing', kind: 'technical', owner: 'agent', layer: 'machine',
      message: `Harbor could not be run as \`${[bin, ...rest].join(' ')}\`${reason ? `: ${reason}.` : '.'} genesis-edd runs Harbor 0.27.0 (\`uv tool install harbor==0.27.0\`), or the command GENESIS_EDD_HARBOR names.${elsewhere}` });
  }
  if (backend === 'daytona') {
    if (!process.env.DAYTONA_API_KEY?.trim() && !(process.env.DAYTONA_JWT_TOKEN?.trim() && process.env.DAYTONA_ORGANIZATION_ID?.trim())) {
      gaps.push({ code: 'daytona_auth_missing', kind: 'technical', owner: 'user', layer: 'machine',
        message: 'Set DAYTONA_API_KEY or DAYTONA_JWT_TOKEN with DAYTONA_ORGANIZATION_ID for the Harbor process.' });
    }
    return { harbor, docker: null, cpus: null, gaps };
  }
  const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}} {{.NCPU}}'], { encoding: 'utf8', timeout: 30_000 });
  const docker = info.status === 0;
  const counted = docker ? Number(String(info.stdout ?? '').trim().split(/\s+/)[1]) : NaN;
  const cpus = Number.isInteger(counted) && counted >= 1 ? counted : null;
  if (!docker) {
    gaps.push({ code: 'docker_unavailable', kind: 'technical', owner: 'agent', layer: 'machine',
      message: 'Docker is not running on this machine. A run that cannot reach Docker is no result of the code and records nothing.' });
  }
  return { harbor, docker, cpus, gaps };
}

// A gap as this module reports it: without the skill and workflow pointers
// earlier releases and other modules attached.
const clean = (gap) => {
  if (!gap || typeof gap !== 'object') return gap;
  const { route, resume, ...rest } = gap;
  return rest;
};

// A refusal: the message and the gaps that caused it, each with its layer and
// owner.
function blocked(message, repo, name, gaps) {
  return Object.assign(new Error(message), { code: 'RUN_INPUT_BLOCKED', change: name, gaps: gaps.map(clean) });
}

// Progress of a run on stderr, one line per package, so a long run shows
// where it is. The JSON result on stdout is unchanged. GENESIS_EDD_PROGRESS=0
// turns it off.
const progress = (text) => {
  if (process.env.GENESIS_EDD_PROGRESS === '0') return;
  try { process.stderr.write(`genesis-edd: ${text}\n`); } catch { /* a closed stderr loses only progress */ }
};

// What a run, a trial and a lost record are. A trial runs the real adapter on
// structurally valid packages to see how they behave: it is never a baseline,
// a run of a loop, an accepted run or a proof, but its completed failures count
// for its code like any run's. A lost run is one the run index records whose
// folder or run.json is gone; an interrupted one started and never finished,
// with its folder still there.
export const isTrial = (run) => run?.side === 'trial';
export const isLost = (run) => run?.lost === true || run?.execution_status === 'lost';
export const isInterrupted = (run) => run?.interrupted === true || run?.execution_status === 'interrupted';
export const usableRun = (run) => Boolean(run) && !isLost(run) && !isInterrupted(run);

// The trials made inside a loop, which spend its budget.
export const loopTrials = (runs, loop) => (runs ?? []).filter((run) => isTrial(run) && Boolean(loop?.started_at) && run.loop?.started_at === loop.started_at);

// The head runs of a loop that the run index keeps but whose records are gone
// or never finished: they spend the loop's budget by their recorded minutes,
// and a lost one counts as a failure of its code.
export const loopLostRuns = (runs, loop) => (runs ?? []).filter((run) => run.side === 'head' && !usableRun(run)
  && Boolean(loop?.started_at) && run.loop?.started_at === loop.started_at);

// What a package's task.toml asks Harbor for from the host, read the way
// Harbor reads it: the file as TOML (parseToml), so every spelling of a
// table, a key or a string counts the same and a comment says nothing, and
// then only the values Harbor resolves:
//
// - a value of an env table of the environment, of the verifier, of the
//   verifier's own environment, or of those of a step, that is a template
//   and no more: `${NAME}` or `${NAME:-default}`. A template inside a
//   longer text stays that text.
// - each template in a header of an MCP server of the environment, unless
//   the agent of the call is one of Harbor's utility agents (oracle, nop),
//   which get no MCP server.
// - a value of [solution.env], under Harbor's oracle agent alone: no other
//   agent is handed that table.
//
// variables: [{ name, default, required }], by name. required says Harbor
// cannot go on without the variable: it is declared without a default.
//
// unread: whole values Harbor reads as a variable of another name. It
// takes the name up to `:-` or the closing brace, so `${NAME-word}` is to
// Harbor a variable named `NAME-word`, which no allowance can name.
// [{ text, name }], by text.
//
// unparsed: task.toml is there, cannot be read as TOML and holds a dollar
// sign, written or as an escape, so what it asks for is not known. A file
// without one can hold no template.
const HOST_TEMPLATE = /^\$\{([^}:]+)(?::-([^\n]*))?\}$/;
const HOST_EMBEDDED = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const HOST_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function hostDeclarations(directory, agent = null) {
  const none = { variables: [], unread: [], unparsed: false };
  let text;
  try { text = readFileSync(path.join(directory, 'task.toml'), 'utf8'); } catch { return none; }
  let task;
  try { task = parseToml(text); } catch { return { ...none, unparsed: /\$|\\u0024|\\U00000024/.test(text) }; }
  const table = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const found = new Map();
  const unread = new Map();
  const add = (name, fallback) => {
    const known = found.get(name) ?? { name, default: fallback ?? null, required: false };
    if (fallback === undefined) known.required = true;
    found.set(name, known);
  };
  const verifiers = [table(task.verifier), ...(Array.isArray(task.steps) ? task.steps : []).map((step) => table(table(step).verifier))];
  const tables = [table(task.environment).env, ...verifiers.flatMap((verifier) => [verifier.env, table(verifier.environment).env]),
    ...(agent === 'oracle' ? [table(task.solution).env] : [])];
  for (const value of tables.flatMap((entry) => Object.values(table(entry)))) {
    const whole = typeof value === 'string' ? HOST_TEMPLATE.exec(value) : null;
    if (!whole) continue;
    if (HOST_NAME.test(whole[1])) add(whole[1], whole[2]);
    else unread.set(value, { text: value, name: whole[1] });
  }
  if (agent !== 'oracle' && agent !== 'nop') {
    const servers = table(task.environment).mcp_servers;
    // A later server replaces an earlier one of the same name.
    const kept = new Map((Array.isArray(servers) ? servers : []).map((server, index) => [typeof table(server).name === 'string' ? server.name : index, table(server)]));
    for (const value of [...kept.values()].flatMap((server) => Object.values(table(server.headers)))) {
      if (typeof value === 'string') for (const match of value.matchAll(HOST_EMBEDDED)) add(match[1], match[2]);
    }
  }
  return { variables: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)), unread: [...unread.values()].sort((a, b) => a.text.localeCompare(b.text)), unparsed: false };
}
const declaredHostVariables = (directory, agent = null) => hostDeclarations(directory, agent).variables;

// The build identity of each of these packages, for a run that is about to
// execute on tree: the project, or its start code rebuilt elsewhere
// (--at-start), which is what ${GENESIS_EDD_REPO} names in that run. items are
// packages as a run holds them, with their folder, checks and dependencies.
// It builds every image the packages declare, each distinct build twice to
// see that it gives the same image, so it needs Docker and takes the time
// those builds take; timeout is the minutes one build may take. A build that
// fails is no error: that package has no digest.
// { identities (by package id, see buildIdentities), seconds, builds, calls }.
export function packageIdentities(repo, items, { tree = repo, timeout = 30 } = {}) {
  return buildIdentities(repo, items.map((item) => ({ id: item.id, directory: item.directory, checks: item.checks, dependencies: item.dependencies,
    host: declaredHostVariables(item.directory).map((entry) => entry.name) })), { tree, kit: kitDirectory(repo), timeout });
}

// Where a package declares a host variable: its task.toml, as Harbor
// resolves it (hostDeclarations), and the files Compose fills from the
// environment Harbor runs it with (composeDemands): task.toml again, for
// what Harbor writes into a Compose file as it stands, the
// docker-compose.yaml and the .env of environment/, and those of the
// tests/ folder a verifier with an environment of its own is built from.
// Each is named by its path from the package's folder.
const IN_TASK = 'task.toml';
// The places given, each once: task.toml first, then the others by name.
const sourcesOf = (list) => [...new Set(list)].sort((a, b) => (a === IN_TASK ? -1 : b === IN_TASK ? 1 : a.localeCompare(b)));
// Places as a message names them: "a", "a and b", "a, b and c".
const listedPlaces = (list, word = 'and') => (list.length > 1 ? `${list.slice(0, -1).join(', ')} ${word} ${list.at(-1)}` : list.join(''));

// Every host variable a package declares, in either way: what
// hostDeclarations gives, with variables holding those Compose reads too.
// Each variable says where it is declared (in) and where it is declared so
// that the package cannot go on when no host variable is passed (needs):
// in task.toml without a default, which bare says by itself, or where
// Compose stops without it. required says needs names a place. stops says
// what Compose stops for when the host is in a given state (composeDemands).
// agent is the one the package is run with.
function packageDeclarations(repo, directory, agent = null) {
  const task = hostDeclarations(directory, agent);
  const compose = composeDemands(repo, directory);
  const found = new Map(task.variables.map((entry) => [entry.name, { ...entry, bare: entry.required, in: [IN_TASK], needs: entry.required ? [IN_TASK] : [] }]));
  for (const entry of compose.variables) {
    const known = found.get(entry.name) ?? { name: entry.name, default: null, required: false, bare: false, in: [], needs: [] };
    found.set(entry.name, { ...known, required: known.required || entry.required, in: sourcesOf([...known.in, ...entry.in]), needs: sourcesOf([...known.needs, ...entry.needs]) });
  }
  return { ...task, variables: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)), stops: compose.stops };
}

// Host variables Harbor, Docker and Compose themselves run with. Leaving
// one of them out of Harbor's environment does more than keep it from a
// container: without PATH Harbor finds neither Docker nor Compose, and
// without one of the others they reach another Docker, lose the user's
// registry credentials or their way through a proxy. So a package that
// declares one the machine holds is not started without the user's
// allowance for it (host_env_in_use).
const TOOL_VARIABLES = ['PATH', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'SSH_AUTH_SOCK',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy'];

// A variable Compose reads for the files it takes variables from in place
// of the .env of its project directory. Those files would hand Compose a
// variable the user did not allow, so Harbor is started without it unless
// the user allowed it by name: Compose then reads the .env of the package's
// own folder, which is read here for what it takes from the host
// (composeDemands).
const COMPOSE_ENV_FILES = 'COMPOSE_ENV_FILES';

// Which host variables a run passes to Harbor. --yes passes every variable a
// package declares; --allow-env names the ones passed, and the others are
// left out of Harbor's environment, which is the one Compose is run with.
// Neither passes none. A variable that is left out takes the default its
// declaration gives, and one a Compose file names without a default is
// empty or unset there. Declared is what a package's task.toml declares and
// what Compose reads from the host for it (packageDeclarations). packages
// are the packages Harbor is started for, [{ directory, agent }], agent
// being the one each is run with (hostDeclarations). { mode: all, listed or
// none, names (the declared ones the user allowed), declared, withheld,
// left_out, declared_in, required_in, unresolved, unset, in_use, unread,
// unparsed, by_case }.
//
// left_out is what Harbor's environment goes without: the withheld names,
// and COMPOSE_ENV_FILES unless the user allowed it by name. declared_in
// says for each declared name where a package declares it, required_in
// where one cannot go on without it as this command would start it.
// unresolved are the withheld variables a package cannot go on without,
// [{ name, cases }]: Harbor stops before any trial for one task.toml
// declares without a default, and Compose for one it requires, in the
// branches it takes with the other variables as they would be (a
// `${NAME:?message}` it reaches, a secret or a config a service mounts).
// unset are the allowed ones of that kind that this machine does not hold,
// or holds empty where Compose asks for a value, [{ name, cases }]: both
// stop for those the same way. in_use are the withheld ones the machine
// holds that Harbor and Docker run with themselves (TOOL_VARIABLES),
// [{ name, cases }]. unread are the declarations Harbor reads as a variable
// of another name, [{ text, name, cases }] (hostDeclarations), and unparsed
// the packages whose task.toml cannot be read for what it declares. Any of
// the five is refused before anything starts (hostGaps). by_case gives the
// names each package declares.
const GENESIS_SET = ['GENESIS_EDD_REPO', 'GENESIS_EDD_HARNESS', 'PYTHONPATH'];
function hostEnvironment(repo, packages, options) {
  const read = packages.map(({ directory, agent, needs }) => ({ id: path.basename(directory), needs: needs ?? null, ...packageDeclarations(repo, directory, agent ?? null) }));
  const variables = read.flatMap((entry) => entry.variables);
  const names = [...new Set(variables.map((entry) => entry.name))].sort((a, b) => a.localeCompare(b));
  const allowed = Array.isArray(options.allowEnv) ? new Set(options.allowEnv) : null;
  const withheld = allowed ? names.filter((entry) => !allowed.has(entry)) : options.yes === true ? [] : names;
  const passed = names.filter((entry) => !withheld.includes(entry));
  const casesOf = (holds) => read.filter(holds).map((entry) => entry.id).sort();
  // Harbor is started with this process's environment and what the CLI sets over it.
  const held = (name) => process.env[name] !== undefined || GENESIS_SET.includes(name);
  // What Compose finds under a declared name: nothing for one that is left
  // out or not set, and whether one that is passed holds anything.
  const state = (name) => (GENESIS_SET.includes(name) ? null : withheld.includes(name) || process.env[name] === undefined ? undefined : process.env[name] === '' ? '' : null);
  // What each package cannot go on without as this command would start
  // it, and where it says so: in task.toml without a default, for one
  // that is left out or not held, and where Compose stops.
  const needs = read.map((entry) => {
    const places = new Map(entry.stops(state).map((stop) => [stop.name, stop.in]));
    for (const variable of entry.variables) {
      if (variable.bare && (withheld.includes(variable.name) || !held(variable.name))) places.set(variable.name, sourcesOf([IN_TASK, ...(places.get(variable.name) ?? [])]));
    }
    return { id: entry.id, places };
  });
  const needing = (list) => list.map((name) => ({ name, cases: needs.filter((entry) => entry.places.has(name)).map((entry) => entry.id).sort() })).filter((entry) => entry.cases.length);
  const facts = {
    declared: names, withheld,
    left_out: [...withheld, ...(names.includes(COMPOSE_ENV_FILES) || allowed?.has(COMPOSE_ENV_FILES) ? [] : [COMPOSE_ENV_FILES])],
    // Where any of the packages declares each name, and where one cannot go on without it.
    declared_in: Object.fromEntries(names.map((name) => [name, sourcesOf(variables.filter((variable) => variable.name === name).flatMap((variable) => variable.in))])),
    required_in: Object.fromEntries(names.map((name) => [name, sourcesOf(needs.flatMap((entry) => entry.places.get(name) ?? []))])),
    unresolved: needing(withheld),
    unset: needing(passed),
    in_use: withheld.filter((name) => TOOL_VARIABLES.includes(name) && process.env[name] !== undefined)
      .map((name) => ({ name, cases: casesOf((entry) => entry.variables.some((variable) => variable.name === name)) })),
    unread: [...new Map(read.flatMap((entry) => entry.unread).map((entry) => [entry.text, entry])).values()]
      .map((entry) => ({ ...entry, cases: casesOf((item) => item.unread.some((other) => other.text === entry.text)) })),
    unparsed: casesOf((entry) => entry.unparsed),
    by_case: Object.fromEntries(read.map((entry) => [entry.id, entry.variables.map((variable) => variable.name)])),
  };
  // What each package with a live dependency would go without, of the
  // credentials its dependencies need (liveNeeds): one that is left out,
  // one its files never declare, which Harbor never passes, and one the
  // user allowed that this machine holds empty or not at all, when the
  // package names its credentials. One Harbor would already stop for
  // (unset) is not repeated. [{ case, names, undeclared?, unset? }]
  const stopped = new Set(facts.unset.flatMap((entry) => entry.cases.map((id) => `${id}\0${entry.name}`)));
  facts.live_missing = read.filter((entry) => entry.needs).flatMap((entry) => {
    const own = new Set(entry.variables.map((variable) => variable.name));
    const undeclared = entry.needs.names.filter((variable) => !own.has(variable));
    const left = entry.needs.names.filter((variable) => own.has(variable) && withheld.includes(variable));
    const unset = entry.needs.named ? entry.needs.names.filter((variable) => own.has(variable) && !withheld.includes(variable)
      && (process.env[variable] ?? '') === '' && !stopped.has(`${entry.id}\0${variable}`)) : [];
    const names = [...left, ...undeclared, ...unset].sort((a, b) => a.localeCompare(b));
    return names.length ? [{ case: entry.id, names, ...(undeclared.length ? { undeclared } : {}), ...(unset.length ? { unset } : {}) }] : [];
  }).sort((a, b) => a.case.localeCompare(b.case));
  facts.without = Array.isArray(options.withoutEnv) ? [...options.withoutEnv].sort((a, b) => a.localeCompare(b)) : [];
  if (allowed) return { mode: 'listed', names: passed, allowed: [...allowed].sort(), ...facts };
  if (options.yes === true) return { mode: 'all', names, ...facts };
  return { mode: 'none', names: [], ...facts };
}

// The host variables a package declares, in task.toml or in a file Compose
// fills, by name. Read-only.
export const declaredHostNames = (repo, directory) => [...new Set(packageDeclarations(repo, directory).variables.map((entry) => entry.name))].sort((a, b) => a.localeCompare(b));

// What a record says of the host variables of a run or a check: the mode,
// the declared names the user allowed, those declared and those withheld,
// and where each declared name is declared. Names only, never a value.
const hostRecord = (host) => ({ mode: host.mode, names: host.names, declared: host.declared, withheld: host.withheld, declared_in: host.declared_in,
  ...(host.without?.length ? { without: host.without } : {}) });

// The host variables the live dependencies of a package need, or null for a
// package without one: when every live dependency says how it is reached
// (access), the credentials and browser states those name, which may be
// none; otherwise every
// host variable the package declares but those the CLI sets itself. named
// says which of the two it is.
export const liveNeeds = (item, declared = []) => {
  if (!liveCase(item)) return null;
  const live = (Array.isArray(item.dependencies) ? item.dependencies : []).filter((entry) => entry?.mode === 'live');
  if (live.length && live.every((entry) => entry?.access && typeof entry.access === 'object')) {
    const names = [...new Set(live.flatMap((entry) => [...(Array.isArray(entry.access.credentials) ? entry.access.credentials : []),
      ...(typeof entry.access.browser_state === 'string' && entry.access.browser_state ? [entry.access.browser_state] : [])]))].sort((a, b) => a.localeCompare(b));
    return { names, named: true };
  }
  return { names: [...new Set(declared)].filter((entry) => !GENESIS_SET.includes(entry)).sort((a, b) => a.localeCompare(b)), named: false };
};

// A run in which a package with a live dependency would go without a
// credential that dependency needs, as a gap: it could not reach the
// dependency, and its results would be those of a program without it.
// The way on is the user's: allow the variable, or name it with
// --without-env, which says the user chose to run without it. A credential
// the package never declares reaches no run: the package declares it, or
// the user names it with --without-env.
function liveGaps(host, what, { inLoop = false } = {}) {
  const without = new Set(host.without ?? []);
  const missing = (host.live_missing ?? []).map((entry) => ({ ...entry, names: entry.names.filter((variable) => !without.has(variable)) })).filter((entry) => entry.names.length);
  if (!missing.length) return [];
  const names = [...new Set(missing.flatMap((entry) => entry.names))].sort((a, b) => a.localeCompare(b));
  const variables = names.map((variable) => ({ name: variable, cases: missing.filter((entry) => entry.names.includes(variable)).map((entry) => entry.case) }));
  const undeclared = names.filter((variable) => missing.some((entry) => entry.undeclared?.includes(variable)));
  const unset = names.filter((variable) => missing.some((entry) => entry.unset?.includes(variable)));
  const shown = missing.map((entry) => `${entry.case} (${entry.names.join(', ')})`).join('; ');
  const facts = [
    undeclared.length ? ` ${undeclared.join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} named in \`access.credentials\` but declared in no task.toml or Compose file of the package, so Harbor never passes ${undeclared.length === 1 ? 'it' : 'them'}: the package declares ${undeclared.length === 1 ? 'it' : 'them'} with a default.` : '',
    unset.length ? ` ${unset.join(', ')} ${unset.length === 1 ? 'is' : 'are'} allowed but empty or not set in the shell this command runs in, which is the user's to set.` : '',
  ].join('');
  return [{ code: 'live_env_withheld', kind: 'business', owner: 'user', layer: 'package', variables, cases: missing.map((entry) => entry.case),
    ...(undeclared.length ? { undeclared } : {}), ...(unset.length ? { unset } : {}), host_env: hostRecord(host),
    message: `${what} would run ${missing.length === 1 ? 'a package' : 'packages'} with a live dependency without a credential it needs: ${shown}. Such a run cannot reach the dependency, so its results would be those of a program without it, and nothing was started.${facts} The way on is the user's${inLoop ? ' inside this loop' : ''}: \`--allow-env NAME[,NAME]\` passes the variables the user allows, or \`--without-env NAME[,NAME]\` says the user chose to run without the ones named. ${host.mode === 'all' ? ' `--without-env` does not go with `--yes`: name the variables to pass with `--allow-env` in its place.' : ''} A run made without one is recorded with \`live_withheld\`, is never a pass, and cannot be accepted. Neither flag is passed without the user's word.` }];
}

// Why Harbor would stop before any trial of these packages, or would read
// a host variable nobody saw declared, as gaps: a task.toml that cannot be
// read for what it declares (host_env_unparsed), a declared host variable
// the package cannot go on without that the user did not allow
// (host_env_withheld), one the user allowed that this machine does not hold
// (host_env_unset), a declaration Harbor reads as a variable of another
// name (host_env_unread), and a declared variable the user did not allow
// that Harbor and Docker themselves run with (host_env_in_use). A package
// cannot go on without a variable its task.toml declares without a
// default, which Harbor stops for, or one Compose stops without: named as
// `${NAME:?message}` where Compose reads that form, or filling a secret or
// a config a service mounts.
// The second has two ways on, and which is taken is not the CLI's to
// choose: the user allows the variable, or the package gives it a default.
// Inside a loop the second way changes a package the loop holds fixed, so
// it is named as what ends the loop, and the gap is the user's. The fifth
// is the same: the user allows it, or the package stops naming it. what
// names the command, for the message.
function hostGaps(host, what, { inLoop = false } = {}) {
  const gaps = [];
  const listed = (entries, shown) => entries.map((entry) => `${shown(entry)} (${entry.cases.join(', ')})`).join('; ');
  const record = hostRecord(host);
  // Whether Compose is what stops for one of these, and each name with the
  // places that say it cannot be left out when it is.
  const composed = (entries) => entries.some((entry) => host.required_in[entry.name]?.some((source) => source !== IN_TASK));
  const placed = (entries) => (composed(entries) ? (entry) => `${entry.name} in ${host.required_in[entry.name].join(' and ')}` : (entry) => entry.name);
  if (host.unparsed.length) {
    gaps.push({ code: 'host_env_unparsed', kind: 'artifact', owner: 'agent', layer: 'package', cases: host.unparsed,
      message: `${what} would hand Harbor ${host.unparsed.length === 1 ? 'a package' : 'packages'} whose task.toml cannot be read as TOML here: ${host.unparsed.join(', ')}. The file holds a \`$\`, so it may ask the host for a variable, and which one is not known. Harbor is told not to ask before a run, so a variable nobody saw declared could reach it, and nothing was started. Write the file so that it reads as TOML.` });
  }
  if (host.unresolved.length) {
    const cases = [...new Set(host.unresolved.flatMap((entry) => entry.cases))].sort();
    const ways = inLoop
      ? 'The way on inside this loop is the user\'s allowance: `--allow-env NAME[,NAME]` passes the variables named, `--yes` every declared one, and that consent is the user\'s to give. A default in the package\'s declaration (`${NAME:-default}`) would also let a run go on, but it changes a package this loop holds fixed: the loop ends (packages_changed), and the checks are proved and confirmed again before a new one.'
      : 'There are two ways on. The user allows the variable: `--allow-env NAME[,NAME]` passes the ones named, `--yes` every declared one, and that consent is the user\'s to give. Or the package declares it with a default, `${NAME:-default}` or an empty `${NAME:-}`, which a variable that is left out takes: fixtures and the probe that stand in for the dependency then need no secret.';
    const some = cases.length === 1 ? 'a package' : 'packages';
    // The words for task.toml alone stay as they were.
    const said = composed(host.unresolved)
      ? `${what} would hand Harbor ${some} that cannot go on without a host variable the user has not allowed, declared without a default in task.toml, named as \`\${NAME:?message}\` in a file Compose fills, or filling a secret or a config a service mounts: ${listed(host.unresolved, placed(host.unresolved))}. A variable that is not allowed is left out of Harbor's environment, which is the one Compose is run with. Harbor stops before any trial when one it cannot resolve is declared in task.toml, and Compose stops when one it needs that way is unset, so nothing was started.`
      : `${what} would hand Harbor ${some} whose task.toml declares a host variable without a default that the user has not allowed: ${listed(host.unresolved, (entry) => entry.name)}. A variable that is not allowed is left out of Harbor's environment, and Harbor stops before any trial when one it cannot resolve is declared, so nothing was started.`;
    gaps.push({ code: 'host_env_withheld', kind: 'artifact', owner: inLoop ? 'user' : 'agent', layer: 'package', variables: host.unresolved, cases, host_env: record, message: `${said} ${ways}` });
  }
  if (host.unset.length) {
    const cases = [...new Set(host.unset.flatMap((entry) => entry.cases))].sort();
    const one = host.unset.length === 1;
    const stops = composed(host.unset) ? `Harbor, or Compose for a variable its file names as \`\${NAME:?message}\`, which asks for a value that is not empty, or one that fills a secret or a config a service mounts, would stop before any trial` : 'Harbor would stop before any trial';
    gaps.push({ code: 'host_env_unset', kind: 'technical', owner: 'user', layer: 'machine', variables: host.unset, cases, host_env: record,
      message: `${what} would pass Harbor ${one ? 'a host variable' : 'host variables'} the user allowed that ${one ? 'is' : 'are'} not set: ${listed(host.unset, placed(host.unset))}. The environment the CLI was started in does not hold ${one ? 'it' : 'them'}, and ${one ? 'its declaration gives' : 'their declarations give'} no default, so ${stops}, and nothing was started. Set ${one ? 'it' : 'them'} in the shell the command runs in, which is the user's to do: the CLI reads no value and keeps none.` });
  }
  if (host.unread.length) {
    gaps.push({ code: 'host_env_unread', kind: 'artifact', owner: 'agent', layer: 'package', declarations: host.unread, cases: [...new Set(host.unread.flatMap((entry) => entry.cases))].sort(),
      message: `${what} would hand Harbor a task.toml value it cannot resolve: ${listed(host.unread, (entry) => `\`${entry.text}\`, which Harbor reads as a variable named \`${entry.name}\``)}. In an env table of task.toml Harbor reads \`\${NAME}\` and \`\${NAME:-default}\` only, takes any other form for the name of a variable without a default, and stops before any trial, whatever is allowed, so nothing was started. Write the default as \`\${NAME:-default}\`.` });
  }
  if (host.in_use.length) {
    const cases = [...new Set(host.in_use.flatMap((entry) => entry.cases))].sort();
    const one = host.in_use.length === 1;
    const ways = inLoop
      ? 'The way on inside this loop is the user\'s allowance: `--allow-env NAME[,NAME]` passes the variables named, `--yes` every declared one, and that consent is the user\'s to give. A package that no longer names the variable would also run, but that changes a package this loop holds fixed: the loop ends (packages_changed), and the checks are proved and confirmed again before a new one.'
      : 'There are two ways on. The user allows the variable: `--allow-env NAME[,NAME]` passes the ones named, `--yes` every declared one, and that consent is the user\'s to give; its value then reaches the package\'s containers wherever a file names it. Or the package stops naming it: what a container finds under such a name is set in its image or written out in the package, not taken from the machine.';
    gaps.push({ code: 'host_env_in_use', kind: 'artifact', owner: inLoop ? 'user' : 'agent', layer: 'package', variables: host.in_use, cases, host_env: record,
      message: `${what} would hand Harbor ${cases.length === 1 ? 'a package' : 'packages'} that ${cases.length === 1 ? 'declares' : 'declare'} ${one ? 'a host variable' : 'host variables'} the user has not allowed that Harbor and Docker themselves run with on this machine: ${listed(host.in_use, (entry) => `${entry.name} in ${host.declared_in[entry.name].join(' and ')}`)}. A variable that is not allowed is left out of Harbor's whole environment, the one it starts Docker and Compose with: without PATH it finds neither, and without one of the others they would not run as they do for the rest of this command. Passing ${one ? 'it' : 'them'} unasked would hand the package's containers ${one ? 'its value' : 'their values'}, so nothing was started. ${ways}` });
  }
  return gaps;
}

// What is said with a suggested run when the packages it would start declare
// host variables, in task.toml or in a file Compose fills
// (packageDeclarations): the names, where each is declared, the ones a run
// cannot leave out, and where the user's allowance goes. A suggested command
// never carries an allowance: that is the user's to give, and the agent's
// to pass on. ids names the packages the suggested run would start, so that
// nothing is said of a variable only another package declares. null when
// none of them declares a variable. Read-only.
export function hostNote(repo, name, ids) {
  const evals = path.join(eddDirectory(repo, name), 'evals');
  const variables = (ids ?? []).flatMap((id) => packageDeclarations(repo, path.join(evals, id)).variables);
  if (!variables.length) return null;
  const names = [...new Set(variables.map((entry) => entry.name))].sort();
  const bare = names.filter((entry) => variables.some((variable) => variable.name === entry && variable.required));
  const where = Object.fromEntries(names.map((entry) => [entry, sourcesOf(variables.filter((variable) => variable.name === entry).flatMap((variable) => variable.in))]));
  const named = (source) => names.filter((entry) => where[entry].includes(source));
  const places = sourcesOf(Object.values(where).flat());
  const composed = places.filter((source) => source !== IN_TASK);
  // The words for task.toml alone stay as they were.
  const declared = places.length === 1 ? `The packages declare host variables in ${places[0]}: ${names.join(', ')}.`
    : `The packages declare host variables ${listedPlaces(places.map((source) => `in ${source} (${named(source).join(', ')})`))}.`;
  return { declared: names, without_default: bare, declared_in: where,
    message: `${declared} Harbor gets only the ones the user allowed, so the command is given \`--allow-env NAME[,NAME]\` with the names the user allowed, or \`--yes\` when the user allowed all of them, and neither otherwise. ${bare.length
      ? `${bare.join(', ')} ${bare.length === 1 ? 'has' : 'have'} no default, so a run that leaves ${bare.length === 1 ? 'it' : 'one of them'} out is refused${bare.length < names.length ? '; the others take their default when left out' : ''}.`
      : 'One that is left out takes the default its declaration gives.'}${composed.length ? ` One ${listedPlaces(composed, 'or')} names without a default (\`\${NAME}\`, or the name alone) is empty or unset in the container when left out.` : ''}` };
}
// The same as a field of a suggestion or an action, or nothing.
export const withHostNote = (repo, name, ids) => {
  const note = hostNote(repo, name, ids);
  return note ? { host_env: note } : {};
};

// The names --allow-env gives: a list of variable names, or a refusal.
function allowedNames(options) {
  if (options.allowEnv === undefined) return;
  const list = (Array.isArray(options.allowEnv) ? options.allowEnv : [options.allowEnv]).flatMap((entry) => String(entry).split(',')).map((entry) => entry.trim()).filter(Boolean);
  if (!list.length || list.some((entry) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry))) throw new Error('--allow-env names host variables, separated by commas.');
  if (options.yes === true) throw new Error('--yes passes every host variable a package declares and --allow-env names the ones passed: give one of them.');
  options.allowEnv = [...new Set(list)];
}

// The names --without-env gives: the host variables the user chose to run
// without, a list of names, or a refusal.
function withoutNames(options) {
  if (options.withoutEnv === undefined) return;
  const list = (Array.isArray(options.withoutEnv) ? options.withoutEnv : [options.withoutEnv]).flatMap((entry) => String(entry).split(',')).map((entry) => entry.trim()).filter(Boolean);
  if (!list.length || list.some((entry) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry))) throw new Error('--without-env names host variables, separated by commas.');
  if (options.yes === true) throw new Error('--yes passes every host variable a package declares and --without-env names the ones a run goes without: give one of them.');
  const both = list.filter((entry) => Array.isArray(options.allowEnv) && options.allowEnv.includes(entry));
  if (both.length) throw new Error(`--allow-env and --without-env both name ${both.join(', ')}: a variable is passed or gone without, not both.`);
  options.withoutEnv = [...new Set(list)];
}

// A package written against a Spec draft rather than an export: it can be
// written and proved, never confirmed or run.
export const draftBound = (item) => boundToDraft(item) || item?.spec_ref?.draft === true;

// The checks of a package as a run counts them. A judge check, which runs the
// project's own judging program, is diagnostic unless the user made its line
// gating at a checks confirmation (judge_gating, `case:then` entries).
export const JUDGE_KIND = 'judge';
export const CODE_KIND = 'code_test';
export const judgeKey = (id, then) => `${id}:${thenKey(String(then ?? ''))}`;
export function countedChecks(id, checks, judgeGating = []) {
  const gating = new Set((Array.isArray(judgeGating) ? judgeGating : []).map((entry) => {
    const at = String(entry).indexOf(':');
    return at > 0 ? judgeKey(String(entry).slice(0, at), String(entry).slice(at + 1)) : String(entry);
  }));
  return (Array.isArray(checks) ? checks : []).map((check) => (check?.kind === JUDGE_KIND
    ? { ...check, role: gating.has(judgeKey(id, check.then)) ? 'gating' : 'diagnostic', declared_role: check.role ?? null } : check));
}

// A required handoff belongs to the frozen journey, not a hand-written
// verifier. Its ID cannot collide with a user check (which excludes ".").
// Add it only to real runs. A fixture has no adapter-generated callback.
export function handoffChecks(stages) {
  const checks = [];
  for (const stage of Array.isArray(stages) ? stages : []) {
    if (stage?.handoff?.required !== true) continue;
    checks.push({ id: 'handoff.' + stage.record, role: 'gating', kind: 'handoff', record: stage.record,
      intent: 'Verify the selected content and destination in one accepted request after callback ' + stage.record });
  }
  return checks;
}

function runChecks(id, declared, judgeGating) {
  return countedChecks(id, declared.checks, judgeGating).concat(handoffChecks(declared.journey_case?.stages));
}

// The compose projects Harbor gives one package of a run, read from the
// trial folders it wrote: the environment of trial T runs as project
// "T__env", and a verifier in its own environment as "T__verifier__…", each
// lowercased with any character but a-z, 0-9, - and _ replaced by -. A trial
// is named after its task and a random suffix, so the names are known only
// once its folder exists.
const composeName = (value) => {
  const lower = String(value).toLowerCase();
  return (/^[a-z0-9]/.test(lower) ? lower : `0${lower}`).replace(/[^a-z0-9_-]/g, '-');
};
function trialProjects(folder) {
  const job = path.join(folder, 'logs', 'harbor');
  let trials = [];
  try { trials = readdirSync(job, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return []; }
  return trials.sort().map((trial) => ({ trial, project: composeName(`${trial}__env`), prefix: composeName(`${trial}__`) }));
}

// Identity of the code a run executes. The digest covers content only: the
// path, mode and Git object of every file the run sees, committed or not, so
// committing the same code keeps it. The commit and the changed files say
// where the code came from, and the patch beside a run restores it.
export function codeSnapshot(repo) {
  const { head, changed } = codeState(repo);
  if (changed === null) {
    return { version: 'uncommitted', snapshot: { commit: null, changed_files: null, digest: null, note: 'Not a Git repository; the executed code is not pinned.' } };
  }
  const files = Object.fromEntries(changed.map((file) => {
    try { return [file, digest(readFileSync(path.join(repo, file)))]; } catch { return [file, 'deleted']; }
  }));
  const content = contentDigest(repo, head, changed);
  return {
    version: head && !changed.length ? head : head || changed.length ? 'uncommitted' : 'empty',
    snapshot: { commit: head, changed_files: changed, file_digests: files, digest: content, ...(content ? { digest_of: 'content' } : {}) },
  };
}

// The content digest of the commit's files with the changed paths as they are
// on disk. It is the one `spec new` records for the code, so the two compare.
function contentDigest(repo, commit, changed) {
  return applicationDigest(repo, commit, changed);
}

// The application code a commit holds, as a snapshot sameCode can compare.
export const commitCode = (repo, commit) => {
  const content = commit ? contentDigest(repo, commit, []) : null;
  return { commit, changed_files: [], digest: content, ...(content ? { digest_of: 'content' } : {}) };
};

// The content digest of a record's code, or null when it cannot be known.
// Records written before the digest left the commit out have one only when
// they had no uncommitted change: then their code is the commit's. A commit
// never changes, so its digest is worked out once per process.
const commitDigests = new Map();
export function codeIdentity(snapshot, repo) {
  if (!snapshot?.digest) return null;
  if (snapshot.digest_of === 'content') return snapshot.digest;
  if (!repo || !snapshot.commit || !Array.isArray(snapshot.changed_files) || snapshot.changed_files.length) return null;
  const key = `${path.resolve(repo)}\n${snapshot.commit}`;
  if (!commitDigests.has(key)) commitDigests.set(key, contentDigest(repo, snapshot.commit, []));
  return commitDigests.get(key);
}

// Whether two records describe the same code: true, false, or null when one
// of them cannot tell. A refusal treats null as different; a hint says nothing.
export function sameCode(a, b, repo) {
  const first = codeIdentity(a, repo);
  const second = codeIdentity(b, repo);
  return first && second ? first === second : null;
}

// The starting code of a loop as loop.json keeps it, with the application
// files its commit does not hold.
export function startCode(commit, snapshot, repo, patch) {
  const identity = codeIdentity(snapshot, repo);
  return { commit, digest: identity, ...(identity ? { digest_of: 'content' } : {}), ...(patch ? { patch } : {}),
    ...(snapshot?.changed_files?.length ? { uncommitted_files: snapshot.changed_files } : {}) };
}

// An acceptance belongs to the loop it was given in: the same Spec, and the
// same start. Records written before loops were named are matched by run.
export const acceptedIn = (record, loop, runs) => record?.spec?.sha256 === loop.spec
  && (record.loop_started_at ? record.loop_started_at === loop.started_at : runs.some((run) => run.run_id === record.run_id));

// The code an acceptance covers, as accepted.json keeps it, for when the
// accepted run's folder is gone. Records written before the digest named its
// kind compare by their commit when nothing was uncommitted.
export const acceptedSnapshot = (record) => ({ commit: record.commit ?? null, changed_files: record.uncommitted_files ?? null,
  digest: record.code_digest ?? null, ...(record.code_digest_of ? { digest_of: record.code_digest_of } : {}) });

// Every result a verifier recorded for one Spec export, one entry per run,
// package, attempt and check: base and head runs, full and partial, of every
// loop and outside one. Results of the same code, package, agent and model
// are counted together. A run is left out when its code or its packages
// changed while it ran, when it did not execute, or when its code cannot be
// known. Within a run, a pass and a fail count only from an attempt that
// completed: Harbor still grades a trial the agent did not finish, after a
// rate limit or a timeout, and such a failure is no result of the code.
// unknown never counts. A run recorded before attempts.json existed gives
// one combined result per package and check, from a package that completed.
// runs defaults to every record in runsDirectory. Two results are of the
// same package as samePackage says: by run_digest when both runs recorded
// one, so a fixture added since keeps the count, else by task_digest.
// Each entry: { run, run_id, started_at, side, scope, code, case,
// task_digest, run_digest, build_digest, agent, model, attempt (null for a
// combined result), check, result }.
// Trials count here like any run. A run the run index keeps whose record is
// gone (lost) counts as one failed attempt of every gating check its start
// entry named, for each of its packages, on its code and packages: what it
// found cannot be read, so it cannot be shown to have passed. An interrupted
// run counts the attempts that completed before it stopped.
export function sameCodeResults(repo, runsDirectory, spec, runs = readRuns(runsDirectory)) {
  return runs.flatMap((run) => {
    if (run.spec_snapshot?.sha256 !== spec) return [];
    const lost = isLost(run);
    const interrupted = isInterrupted(run);
    if (!lost && !interrupted && (run.code_changed_during_run === true || run.packages_changed_during_run === true
      || !['completed', 'error'].includes(run.execution_status))) return [];
    const code = codeIdentity(run.code_snapshot, repo) ?? run.code_identity ?? null;
    if (!code) return [];
    const agent = run.environment_ref?.agent ?? null;
    const model = run.environment_ref?.model ?? null;
    return (run.cases ?? []).flatMap((item) => {
      const folder = path.join(runsDirectory, run.run_id, item.id);
      const entry = (attempt, check, result) => ({ run, run_id: run.run_id, started_at: run.started_at, side: run.side, scope: run.scope ?? 'full', code,
        case: item.id, task_digest: run.task_digest?.[item.id] ?? null, run_digest: run.run_digest?.[item.id] ?? null,
        // The build identity of the package in that run, or null. It is
        // shown beside a result and never groups or counts one.
        build_digest: run.build_digest?.[item.id] ?? null, agent, model, attempt, check, result,
        ...(lost ? { lost: true } : {}), ...(interrupted ? { interrupted: true } : {}) });
      const counted = (result) => result === 'fail' || result === 'pass';
      if (lost) return (run.gating?.[item.id] ?? []).map((check) => entry(null, check, 'fail'));
      if (interrupted && !existsSync(path.join(folder, 'attempts.json'))) {
        const layout = run.check_steps?.[item.id] ?? packageLayout(path.dirname(runsDirectory), item.id);
        return trialAttempts(folder, layout).filter((attempt) => attempt.status === 'completed')
          .flatMap((attempt) => Object.entries(attempt.results).filter(([, result]) => counted(result)).map(([check, result]) => entry(null, check, result)));
      }
      if (existsSync(path.join(folder, 'attempts.json'))) {
        let attempts;
        try { attempts = readJSON(path.join(folder, 'attempts.json')).attempts; } catch { return []; }
        return (Array.isArray(attempts) ? attempts : []).filter((attempt) => attempt?.status === 'completed')
          .flatMap((attempt) => Object.entries(attempt.results ?? {}).filter(([, result]) => counted(result))
            .map(([check, result]) => entry(attempt.attempt ?? null, check, result)));
      }
      if (item.execution?.status !== 'completed') return [];
      let recorded;
      try { recorded = readJSON(path.join(folder, 'check-results.json')).results ?? []; } catch { return []; }
      return (Array.isArray(recorded) ? recorded : []).filter((result) => counted(result?.result)).map((result) => entry(null, result.id, result.result));
    });
  });
}

const checkKey = (id, check) => `${id}\n${check}`;

// The gating checks of a head run as its compare.json lists them, as
// `<case>\n<check>`: none when it has no comparison.
export function gatingOfRun(runsDirectory, run) {
  let results = [];
  try { results = readJSON(path.join(runsDirectory, run.run_id, 'compare.json')).results ?? []; } catch { /* no comparison */ }
  return new Set((Array.isArray(results) ? results : []).filter((entry) => entry?.role === 'gating').map((entry) => checkKey(entry.case, entry.check)));
}

// The checks that passed in one run and failed in another on the same code,
// package, agent and model. code is a content digest, digests a record that
// keeps the task digest and the run digest of each package (task_digest,
// run_digest), checks a Set of `<case>\n<check>`. Each group: { case, check,
// agent, model, pass: [run_id], fail: [run_id], head: whether a head run is
// among them }, sorted by case, then check.
export function unstableChecks(results, { code, digests, checks }) {
  const groups = new Map();
  for (const entry of results) {
    if (entry.code !== code || !samePackage(entryDigests(entry), digestsAt(digests, entry.case)) || !checks.has(checkKey(entry.case, entry.check))) continue;
    const key = JSON.stringify([entry.case, entry.check, entry.agent, entry.model]);
    if (!groups.has(key)) groups.set(key, { case: entry.case, check: entry.check, agent: entry.agent, model: entry.model, pass: [], fail: [], head: false });
    const group = groups.get(key);
    if (!group[entry.result].includes(entry.run_id)) group[entry.result].push(entry.run_id);
    if (entry.side === 'head') group.head = true;
  }
  return [...groups.values()].filter((group) => group.pass.length && group.fail.length)
    .sort((a, b) => a.case.localeCompare(b.case) || a.check.localeCompare(b.check));
}

// The failures, in runs other than run, of the checks named in checks (a Set
// of `<case>\n<check>`) on run's code, packages, agent and model.
export function failuresOf(results, run, checks, repo) {
  const code = codeIdentity(run?.code_snapshot, repo);
  if (!code) return [];
  const agent = run.environment_ref?.agent ?? null;
  const model = run.environment_ref?.model ?? null;
  return results.filter((entry) => entry.result === 'fail' && entry.run_id !== run.run_id && entry.code === code
    && samePackage(entryDigests(entry), digestsAt(run, entry.case))
    && entry.agent === agent && entry.model === model && checks.has(checkKey(entry.case, entry.check)));
}

// Whether the user's acceptance still covers its loop: the code now is the
// accepted run's, no full run of the loop after the acceptance fails in an
// attempt that completed, and no
// run of the accepted code and packages fails a gating check the user
// accepted after the accepted run started, whether that run was full or
// partial: a failure of the same code always counts. fullRuns are the loop's
// full head runs in order; results the pool of sameCodeResults. Returns null
// when the record belongs to no acceptance of this loop, otherwise { holds,
// run (the accepted run, or null when its folder is gone), keeps (sameCode of
// its code and now), failed (the latest of those failing runs, or null),
// failedSame (the ids of the runs of the accepted code that failed after it),
// earlier (the failures of the accepted code from before it) }. gatingOf
// gives the gating checks of a later run as `<case>\n<check>`, from its
// compare.json: a check made gating, or added, after the acceptance counts
// there too.
export function acceptanceHolds(record, loop, fullRuns, now, repo, results = [], gatingOf = null) {
  if (!record || !acceptedIn(record, loop, fullRuns)) return null;
  const run = fullRuns.find((entry) => entry.run_id === record.run_id) ?? null;
  const accepted = run?.code_snapshot ?? acceptedSnapshot(record);
  // Any full run counts once the user accepted.
  const at = Date.parse(record.accepted?.at);
  const later = (entry) => (Number.isFinite(at) ? Date.parse(entry.started_at) > at : Boolean(run));
  const after = fullRuns.filter((entry, index) => (!run || index > fullRuns.indexOf(run)) && later(entry));
  // A run of the accepted code counts from the start of the accepted run, so
  // one still running when the user accepted counts too. Without the run
  // folder, only the code can be compared.
  const code = codeIdentity(accepted, repo);
  const gating = new Set((record.checks ?? []).filter((entry) => entry.role === 'gating').map((entry) => checkKey(entry.case, entry.check)));
  const same = code ? results.filter((entry) => entry.result === 'fail' && entry.code === code && gating.has(checkKey(entry.case, entry.check))
    && (!run || (samePackage(entryDigests(entry), digestsAt(run, entry.case))
      && entry.agent === (run.environment_ref?.agent ?? null) && entry.model === (run.environment_ref?.model ?? null)))) : [];
  const failedSame = same.filter((entry) => (run ? entry.started_at > run.started_at : later(entry)));
  const earlier = same.filter((entry) => !failedSame.includes(entry));
  // A later run fails only through a failure of an attempt that completed: a
  // fail graded after the agent or the harness errored is no result of the
  // code. A run whose code cannot be known has no entry in results, so its
  // verdict counts when it completed.
  const failedValidly = (entry) => {
    if (entry.verdict !== 'fail') return false;
    if (!codeIdentity(entry.code_snapshot, repo)) return entry.execution_status === 'completed';
    const own = gatingOf?.(entry);
    const keys = own?.size ? own : gating;
    return results.some((item) => item.run_id === entry.run_id && item.result === 'fail' && (!keys.size || keys.has(checkKey(item.case, item.check))));
  };
  const failed = [...after.filter(failedValidly), ...failedSame.map((entry) => entry.run)]
    .sort((a, b) => a.started_at.localeCompare(b.started_at)).at(-1) ?? null;
  const keeps = sameCode(accepted, now, repo);
  return { holds: keeps !== false && !failed, run, keeps, failed, failedSame: [...new Set(failedSame.map((entry) => entry.run_id))], earlier };
}

const effectiveIteration = run => run.execution_status === 'completed'
  && (['pass', 'fail'].includes(run.verdict) || run.trial_gating_passed === true)
  && !run.code_changed_during_run && !run.packages_changed_during_run;

// What a loop has spent of its budget: its full head runs so far, the
// minutes since its clock started, the run minutes and the cost of its head
// runs, full and partial (usage, from usageOfRuns). A budget counts run
// minutes, the Docker time of the runs, so time spent waiting for the user
// does not count; a budget recorded before run minutes counts the minutes
// since the clock started instead, as it did then. A cost cap counts the cost
// the adapter reported. The caller passes acceptedAt only while that
// acceptance covers the loop: a finished loop spends no more clock minutes.
export function budgetUsed(loop, fullRuns, acceptedAt, usage = null) {
  const clock = loop.clock_started_at ?? loop.started_at;
  const stopped = Date.parse(acceptedAt);
  const budget = loop.budget ?? {};
  const effective = fullRuns.filter(effectiveIteration).length;
  // Existing approvals capped all full runs. Only a separately bounded
  // technical allowance can change how many launches that approval buys.
  const used = { iterations: budget.technical_runs === undefined ? fullRuns.length : effective,
    technical_runs: fullRuns.length, effective_iterations: effective, inconclusive_runs: fullRuns.length - effective,
    minutes: Math.max(0, Math.round(((Number.isFinite(stopped) ? stopped : Date.now()) - Date.parse(clock)) / 60_000)),
    run_minutes: usage?.minutes ?? 0, cost_usd: usage?.cost_usd ?? null };
  return { clock, used, exhausted: budgetReached(budget, used) };
}

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

// What a budget has left once used is spent of it: full runs, minutes in the
// budget's own measure (run minutes, or the clock for a budget recorded
// before run minutes; null when it limits neither) and, with a cost cap, the
// cost. Never below 0.
export function budgetRemaining(budget, used) {
  return { runs: Math.max(0, Math.min(budget.iterations - used.iterations,
    (budget.technical_runs ?? budget.iterations) - (used.technical_runs ?? used.iterations))),
    minutes: isNumber(budget.run_minutes) ? Math.max(0, tenths(budget.run_minutes - (used.run_minutes ?? 0)))
      : isNumber(budget.minutes) ? Math.max(0, budget.minutes - used.minutes) : null,
    ...(isNumber(budget.max_cost_usd) ? { cost_usd: Math.max(0, money(budget.max_cost_usd - (used.cost_usd ?? 0))) } : {}) };
}

// Whether used reaches a budget in any of its limits.
const budgetReached = (budget, used) => used.iterations >= budget.iterations
  || (budget.technical_runs !== undefined && used.technical_runs >= budget.technical_runs)
  || (isNumber(budget.run_minutes) ? used.run_minutes >= budget.run_minutes : isNumber(budget.minutes) && used.minutes >= budget.minutes)
  || (isNumber(budget.max_cost_usd) && used.cost_usd !== null && used.cost_usd !== undefined && used.cost_usd >= budget.max_cost_usd);

// What a budget allows, for a message: "5 full runs and 30 run minutes".
export function budgetLimits(budget) {
  const parts = [budget.technical_runs === undefined ? `${budget.iterations} full run${budget.iterations === 1 ? '' : 's'}`
    : `${budget.iterations} effective evaluations within ${budget.technical_runs} total full runs`,
    ...(isNumber(budget.run_minutes) ? [`${shownMinutes(budget.run_minutes)} run minutes`] : isNumber(budget.minutes) ? [`${budget.minutes} minutes`] : []),
    ...(isNumber(budget.max_cost_usd) ? [`a cost cap of ${shownCost(budget.max_cost_usd)}`] : [])];
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
}

// What a loop used of its budget, for a message: "2 of 5 full runs, 12.5 of
// 30 run minutes". A budget counts full runs only; the run minutes are those
// of every run, partial ones too.
export function budgetText(budget, used) {
  return [budget.technical_runs === undefined ? `${used.iterations} of ${budget.iterations} full runs`
    : `${used.iterations} of ${budget.iterations} effective evaluations, ${used.technical_runs} of ${budget.technical_runs} full runs`,
    ...(budget.technical_runs && used.inconclusive_runs ? [`${used.inconclusive_runs} without a conclusive verdict`] : []),
    ...(isNumber(budget.run_minutes) ? [`${shownMinutes(used.run_minutes ?? 0)} of ${shownMinutes(budget.run_minutes)} run minutes`]
      : isNumber(budget.minutes) ? [`${used.minutes} of ${budget.minutes} minutes`] : []),
    ...(isNumber(budget.max_cost_usd) ? [`${used.cost_usd === null || used.cost_usd === undefined ? 'no reported cost' : shownCost(used.cost_usd)} of ${shownCost(budget.max_cost_usd)}`] : [])].join(', ');
}

// What a run made in a loop the user already accepted means for that loop's
// budget, as text for a message: what the loop has used of it (used, the run
// itself included once it is made), what that leaves, whether that reaches
// the budget, and what reaching it leads to. The counting is the budget's
// own: a full head run or a full trial is one of its full runs, and the run
// minutes of every run count, partial ones too. { used, left, reached, end }.
export function acceptedBudgetFacts(budget, used) {
  const left = budgetRemaining(budget, used);
  const parts = [`${left.runs} full run${left.runs === 1 ? '' : 's'}`,
    ...(left.minutes === null ? [] : [`${shownMinutes(left.minutes)} ${isNumber(budget.run_minutes) ? 'run minutes' : 'minutes'}`]),
    ...(left.cost_usd === undefined ? [] : [`${shownCost(left.cost_usd)} of the cost cap`])];
  return { used: budgetText(budget, used), left: parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0],
    reached: budgetReached(budget, used),
    // `loop budget` refuses a revision while the acceptance covers the
    // loop, so the remedy is named with when it is taken.
    end: 'A loop whose budget is used up ends once the user\'s acceptance no longer covers it, as after a change to the code, and the change is then locked until the user revises the budget or agrees to a new loop. `loop budget` takes a revision only then: while the acceptance covers the loop it refuses one (`already_accepted`).' };
}

// Where the verifiers of a package record its checks: the steps Harbor runs,
// in the order task.toml declares them ([] for a package of one step), and
// the step each check is recorded at, from its at.
function stepLayout(directory, checks) {
  const steps = directory ? packageSteps(directory) : [];
  return { steps, at: Object.fromEntries((Array.isArray(checks) ? checks : [])
    .filter((check) => typeof check?.id === 'string' && typeof check.at === 'string').map((check) => [check.id, check.at])) };
}

// The layout of a package as it is now, read from its checks.json, for a
// run that never finished and recorded none.
function packageLayout(root, id) {
  const directory = path.join(root, 'evals', id);
  let checks = [];
  try { checks = readJSON(path.join(directory, 'tests/checks.json')).checks ?? []; } catch { /* no checks: nothing is read */ }
  return stepLayout(directory, checks);
}

// What the verifier of one Harbor trial recorded. In a package of one step,
// from the trial's verifier/ folder. In a package with steps, Harbor runs
// one agent run per step, in task.toml order, and then that step's verifier,
// with tests/ and the step's tests/ merged into /tests, and keeps what it
// wrote under steps/STEP/verifier/: each check is read only from the folder
// of the step it is at, so a result another step's verifier wrote for it
// never counts. layout is stepLayout's. read gives the entries, each with
// the id of its check, of one verifier folder: its check results by default.
function verifierResults(trialDirectory, layout = null, read = recordedResults) {
  const ordered = Array.isArray(layout?.steps) ? layout.steps : [];
  if (ordered.length) {
    const byStep = Object.fromEntries(ordered.map((step) => [step, path.join(trialDirectory, 'steps', step, 'verifier')]));
    const recorded = Object.fromEntries(ordered.map((step) => [step, read(byStep[step])]));
    const results = Object.entries(layout.at ?? {}).flatMap(([id, step]) => {
      const found = (recorded[step] ?? []).find((entry) => entry?.id === id);
      return found ? [found] : [];
    });
    return { folders: ordered.map((step) => byStep[step]), steps: byStep, results };
  }
  const steps = path.join(trialDirectory, 'steps');
  let folders = [path.join(trialDirectory, 'verifier')];
  if (existsSync(steps)) {
    try { folders = readdirSync(steps).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((step) => path.join(steps, step, 'verifier')); } catch { /* none */ }
  }
  return { folders, results: folders.flatMap(read) };
}

// A check an outside service kept from being read: a 401, 403 or 429, a
// CAPTCHA, a login wall or a missing credential. The verifier marks it with
// evidence that starts with "blocked:" and the cause, as
// `gate c1 unknown "blocked: 429 from api.example.com"` writes it, or with a
// blocked field of its own. Whatever result it carries, it is no evidence of
// the code: it counts as unknown, never as a failure or a pass.
const BLOCKED_EVIDENCE = /^\s*blocked:\s*(\S[\s\S]*)$/i;
export const blockedCause = (entry) => {
  const own = typeof entry?.blocked === 'string' ? entry.blocked.trim() : '';
  const marked = typeof entry?.evidence === 'string' ? entry.evidence.match(BLOCKED_EVIDENCE)?.[1]?.trim() ?? '' : '';
  const cause = own || marked;
  return cause ? cause.slice(0, 200) : null;
};
const asRecorded = (entry) => {
  const cause = blockedCause(entry);
  return cause ? { ...entry, result: 'unknown', blocked: cause } : entry;
};
const recordedResults = (directory) => {
  try {
    const found = readJSON(path.join(directory, 'check-results.json')).results;
    return Array.isArray(found) ? found.map(asRecorded) : [];
  } catch { return []; }
};

// The near misses checks.py generated in one verifier folder, beside the
// check results, from the evidence of the trial: nearmiss.json, as [{ id,
// real, mutations: [{ name, expect, got }] }].
const recordedNearMisses = (directory) => {
  try {
    const found = readJSON(path.join(directory, 'nearmiss.json')).checks;
    return isObject(found) ? Object.entries(found).filter(([, entry]) => isObject(entry)).map(([id, entry]) => ({ ...entry, id })) : [];
  } catch { return []; }
};

// The near misses of a fixture's attempts that completed, for the checks ids
// names (each with a rule the fixture expects to pass): { check: { proved,
// failed: [{ name, expect, got }] } }. proved counts the mutations that had
// to fail and failed; a mutation that got another result than it expects is
// a failed proof of its check. {} when no trial wrote nearmiss.json, as for
// a verifier that does not run checks.py. folder is the fixture's call
// folder, which its attempts' trials are under.
function nearMissesOf(folder, attempts, ids, layout) {
  const found = {};
  for (const attempt of attempts ?? []) {
    if (attempt.status !== 'completed' || !attempt.trial) continue;
    for (const entry of verifierResults(path.join(folder, attempt.trial), layout, recordedNearMisses).results) {
      if (!ids.includes(entry.id) || !Array.isArray(entry.mutations)) continue;
      found[entry.id] ??= { proved: 0, failed: [] };
      for (const { name = null, expect = null, got = null } of entry.mutations.filter(isObject)) {
        if (got !== expect) found[entry.id].failed.push({ name, expect, got });
        else if (expect === 'fail') found[entry.id].proved += 1;
      }
    }
  }
  return found;
}

// The exception Harbor recorded for a trial, or null: the trial's own first,
// then the first step that raised. A trial with steps records a step's
// failure on that step's entry in step_results, not on the trial.
// { info, step }: step is the name of the step that raised (its position
// when Harbor gave it no name), or null for the trial's own exception.
function trialException(outcome) {
  if (outcome?.exception_info) return { info: outcome.exception_info, step: null };
  const steps = Array.isArray(outcome?.step_results) ? outcome.step_results : [];
  const index = steps.findIndex((step) => isObject(step) && step.exception_info);
  if (index < 0) return null;
  const name = steps[index].step_name;
  return { info: steps[index].exception_info, step: typeof name === 'string' && name ? name : String(index + 1) };
}

const tokenCount = value => Number.isSafeInteger(value) && value >= 0;

// A single-turn application may return provider counters through its verifier
// instead of Harbor's agent context. Read just that projection. Never treat a
// reply's price, call count, prose or synthetic fixture as a billing receipt.
function observedTokens(target, directory) {
  try {
    const file = localPath(path.resolve(target), path.resolve(directory, 'verifier/behavior.json'));
    const info = statSync(file);
    if (!info.isFile() || info.size > 512 * 1024) return null;
    const { observed } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)));
    const data = observed?.usage;
    if (!isObject(data) || observed.error != null) return null;
    const chat = data.prompt_tokens !== undefined || data.completion_tokens !== undefined;
    const input = chat ? data.prompt_tokens : data.input_tokens;
    const output = chat ? data.completion_tokens : data.output_tokens;
    const details = chat ? data.prompt_tokens_details : data.input_tokens_details;
    const cached = details?.cached_tokens;
    if (!tokenCount(input) || !tokenCount(output) || !Number.isSafeInteger(input + output)
        || (chat && (data.input_tokens !== undefined || data.output_tokens !== undefined))
        || (details != null && !isObject(details))
        || data.n_input_tokens !== undefined || data.n_output_tokens !== undefined
        || (data.total_tokens != null && data.total_tokens !== input + output)
        || (cached != null && (!tokenCount(cached) || cached > input))) return null;
    return { n_input_tokens: input, n_output_tokens: output, ...(cached != null ? { n_cache_tokens: cached } : {}),
      token_source: 'verifier.observed.usage' };
  } catch { return null; }
}

// Prefer Harbor's trial result and otherwise add the step results once. Use
// verifier counters only when Harbor supplied no tokens for this attempt.
function trialUsage(outcome, target, directory, allowObserved) {
  const steps = Array.isArray(outcome?.step_results) ? outcome.step_results : [];
  const usage = {};
  for (const key of USAGE_KEYS) {
    const value = outcome?.agent_result?.[key];
    const values = value == null ? steps.map(step => step?.agent_result?.[key]).filter(v => v != null) : [value];
    const valid = key === 'cost_usd' ? v => Number.isFinite(v) && v >= 0 : tokenCount;
    if (!values.length || !values.every(valid)) continue;
    const total = values.reduce((a, b) => a + b, 0);
    if (valid(total)) usage[key] = total;
  }
  if (allowObserved && !steps.length &&
      !USAGE_KEYS.some(key => key !== 'cost_usd' && outcome?.agent_result?.[key] != null)) {
    Object.assign(usage, observedTokens(target, directory));
  }
  return Object.keys(usage).length ? usage : null;
}

// The attempts Harbor finished for a package whose run stopped before it
// wrote attempts.json: each trial folder with a readable result.json,
// completed when Harbor recorded no exception for the trial or any of its
// steps, with what its verifier recorded. [{ trial, status, step?, results:
// { check: result }, started_at, finished_at }]; step names the step that
// raised. layout says where a package with steps records each check
// (stepLayout).
function trialAttempts(folder, layout = null, modelUsage = false) {
  const job = path.join(folder, 'logs', 'harbor');
  let trials = [];
  try { trials = readdirSync(job, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(); } catch { return []; }
  return trials.flatMap((trial) => {
    const directory = path.join(job, trial);
    let outcome;
    try { outcome = readJSON(path.join(directory, 'result.json')); } catch { return []; }
    const results = Object.fromEntries(verifierResults(directory, layout).results.filter((found) => typeof found?.id === 'string' && RESULTS.includes(found.result))
      .map((found) => [found.id, found.result]));
    const raised = trialException(outcome);
    const usage = trialUsage(outcome, folder, directory, modelUsage && !raised && !layout?.steps?.length);
    return [{ trial, status: raised ? 'error' : 'completed', ...(raised?.step ? { step: raised.step } : {}), results,
      started_at: outcome?.started_at ?? null, finished_at: outcome?.finished_at ?? null, ...(usage ? { usage } : {}) }];
  });
}

// Git's diff output follows the user's configuration. A patch that has to
// apply anywhere is written with fixed options.
const PATCH_CONFIG = ['-c', 'core.quotepath=off', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false',
  '-c', 'diff.relative=false', '-c', 'color.ui=never'];

// Everything the commit does not hold, as a patch Git can apply on top of it.
// With the commit, it restores the exact code a run used, so nothing has to be
// committed for a run to be restorable. A scratch index holds the commit and
// then every changed path as it is on disk, so the patch is exactly their
// difference, whatever the real index says. The objects Git writes for them go
// to a scratch object directory that reads the project's own as an alternate,
// so nothing is written into .git, which may be read-only. The alternate is
// named in the scratch directory's info/alternates file, not in
// GIT_ALTERNATE_OBJECT_DIRECTORIES: Git splits that variable at each ':', also
// one inside a path, and a value the user set stays as it is.
// Returns { patch, error }: patch is the file name, or null when the commit
// holds all of the code; error says why a patch that was needed is missing.
export function savePatch(repo, snapshot, file) {
  if (!snapshot.changed_files?.length) return { patch: null, error: null };
  const failed = (step, result) => {
    const why = result.error?.code === 'ENOBUFS' ? 'the patch is larger than 256 MB'
      : (result.error?.message ?? String(result.stderr ?? '')).trim().split('\n').pop() || `exit ${result.status}`;
    return { patch: null, error: `git ${step} failed: ${why}` };
  };
  const objects = spawnSync('git', ['-C', repo, 'rev-parse', '--git-path', 'objects'], { encoding: 'utf8' });
  if (objects.status !== 0) return failed('rev-parse', objects);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects') };
  const git = (args, options = {}) => spawnSync('git', ['-C', repo, ...PATCH_CONFIG, ...args],
    { encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024, ...options });
  try {
    mkdirSync(path.join(scratch, 'objects/info'), { recursive: true });
    writeFileSync(path.join(scratch, 'objects/info/alternates'), `${path.resolve(repo, objects.stdout.trim()).split(path.sep).join('/')}\n`);
    const read = git(['read-tree', ...(snapshot.commit ? [snapshot.commit] : ['--empty'])]);
    if (read.status !== 0) return failed('read-tree', read);
    const added = git(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { input: snapshot.changed_files.join('\0') });
    if (added.status !== 0) return failed('add', added);
    const base = snapshot.commit ?? git(['hash-object', '-t', 'tree', '--stdin'], { input: '' }).stdout.trim();
    const diff = git(['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--src-prefix=a/', '--dst-prefix=b/', base], { encoding: 'buffer' });
    if (diff.status !== 0) return failed('diff', diff);
    // Changed paths whose content is the commit's, such as a staged edit
    // undone on disk, need no patch.
    if (!diff.stdout.length) return { patch: null, error: null };
    writeFileSync(file, diff.stdout);
    return { patch: path.basename(file), error: null };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// The environment of a Git command run outside the project: none of the
// variables that point Git at a repository, an index or an object store.
const outsideGit = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES'].includes(key)));

// The last line of what a failed command said, for a message.
const saidBy = (result) => (result.error?.message ?? String(result.stderr ?? '')).trim().split('\n').pop() || `exit ${result.status}`;

// The paths of a NUL-separated Git listing.
const nulPaths = (output) => String(output ?? '').split('\0').filter(Boolean);

// The start code of a loop, rebuilt outside the project for a baseline on it
// (`run start --baseline --at-start`): the start commit as `git archive`
// writes it, with the files that commit did not hold put back from the patch
// the loop kept. Nothing is written into the project or its .git, so the
// working directory keeps the change and a read-only .git does not matter.
// The rebuilt code must be the start code: its content digest, worked out as
// a run works out its own (the commit in a scratch index, each file that
// differs from it hashed as a commit of it would hash it, generated files
// left out), must equal start_code's. Its .dockerignore must keep .genesis
// out of an image built from it. The scratch folder is added to held, which
// the caller deletes. Returns { tree, scratch, patch (the patch file to keep
// as the run's code.patch, or null), snapshot, files }, or throws a refusal.
function rebuildStart(repo, name, pin, held) {
  const start = pin.start;
  const root = eddDirectory(repo, name);
  const want = codeIdentity(start, repo);
  const where = restoreHint(name, pin.loop, null);
  const refuse = (code, message) => blocked('The start code cannot be rebuilt for this baseline.', repo, name, [{ code, kind: 'artifact', owner: 'agent', layer: 'code', message }]);
  if (!want) {
    throw refuse('start_code_unknown', `loop.json keeps the start code (${where}) without a content digest, as an earlier release wrote it, so rebuilt code cannot be compared with it. Without --at-start, a base record describes the code in the working directory.`);
  }
  // The patch of the files the start commit does not hold: the one loop.json
  // names, or, for a loop recorded before it kept one, its baseline's.
  const before = readRuns(path.join(root, 'runs')).filter(usableRun).find((run) => run.run_id === pin.loop.baseline) ?? null;
  const patch = start.patch ? path.join(root, start.patch)
    : before?.code_snapshot?.patch && sameCode(before.code_snapshot, start, repo) ? path.join(root, 'runs', before.run_id, before.code_snapshot.patch) : null;
  if (patch && !existsSync(patch)) {
    throw refuse('start_code_unrebuilt', `${path.relative(repo, patch).split(path.sep).join('/')} is gone, and it holds the files the loop's start commit does not, so the start code (${where}) cannot be rebuilt. It is not in Git.`);
  }
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-start-')));
  held.push(scratch);
  const built = rebuildTree(repo, { commit: start.commit ?? null, patch }, scratch);
  if (built.error) throw refuse('start_code_unrebuilt', `The start code (${where}) cannot be rebuilt: ${built.error}.`);
  const { tree, entries, changed } = built;
  const got = digest(entries.join('\0'));
  if (got !== want) {
    throw refuse('start_code_differs', `The code rebuilt from ${where} is not the loop's start code: its content digest is ${got}, and loop.json records ${want}${changed.length ? `; it differs from the start commit in ${changed.length > 10 ? `${changed.slice(0, 10).join(', ')} and ${changed.length - 10} more` : changed.join(', ')}` : ''}. A baseline on other code would not describe the code before the change. A .gitattributes rule such as export-ignore or export-subst changes what \`git archive\` writes.`);
  }
  let ignore = '';
  try { ignore = readFileSync(path.join(tree, '.dockerignore'), 'utf8'); } catch { /* reported below */ }
  // The rule that keeps the change's packages, and their expected results,
  // out of an image built from the application root (genesisRule).
  const open = genesisRuleGap(ignore);
  if (open) {
    throw refuse('dockerignore_missing', `.dockerignore of the start code (${where}) ${ignore ? open : 'is missing'}, so an image built from that code would hold every package's expected results. No baseline is recorded on it as it is, and the start code stays fixed until a loop of this change is accepted or the user abandons the change. How to go on is the user's decision.`);
  }
  const uncommitted = Array.isArray(start.uncommitted_files) ? start.uncommitted_files : [];
  const fileDigests = Object.fromEntries(uncommitted.map((file) => {
    try { return [file, digest(readFileSync(path.join(tree, file)))]; } catch { return [file, 'deleted']; }
  }));
  return { tree, scratch, patch,
    snapshot: { commit: start.commit ?? null, changed_files: uncommitted, file_digests: fileDigests, digest: got, digest_of: 'content' },
    version: start.commit && !uncommitted.length ? start.commit : start.commit || uncommitted.length ? 'uncommitted' : 'empty',
    files: entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)) };
}

// Application code rebuilt in scratch/code from a commit, as `git archive`
// writes it, with a patch Git applies on top: nothing is written into the
// project or its .git. Returns { tree, entries (the scratch index entries,
// generated files left out, as a run's content digest lists them), changed
// (files that differ from the commit) } or { error }.
function rebuildTree(repo, { commit, patch }, scratch) {
  const gitDir = spawnSync('git', ['-C', repo, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' });
  if (gitDir.status !== 0) return { error: `Git cannot read this project (${saidBy(gitDir)})` };
  const tree = path.join(scratch, 'code');
  mkdirSync(tree, { recursive: true });
  const failed = (step, result) => ({ error: `${step} failed: ${saidBy(result)}` });
  if (commit) {
    const archive = path.join(scratch, 'start.tar');
    const written = spawnSync('git', ['-C', repo, 'archive', '--format=tar', `--output=${archive}`, commit], { encoding: 'utf8' });
    if (written.status !== 0) return failed('git archive', written);
    const unpacked = spawnSync('tar', ['-xf', archive, '-C', tree], { encoding: 'utf8' });
    if (unpacked.status !== 0) return failed('tar', unpacked);
    rmSync(archive, { force: true });
  }
  // git apply runs in the rebuilt folder as a plain patch tool: no
  // repository is looked for above it.
  for (const file of [patch].flat().filter(Boolean)) {
    const applied = spawnSync('git', [...PATCH_CONFIG, 'apply', '--whitespace=nowarn', file], { cwd: tree, encoding: 'utf8',
      env: { ...outsideGit(), GIT_CEILING_DIRECTORIES: scratch } });
    if (applied.status !== 0) return failed(`git apply ${path.basename(file)}`, applied);
  }
  // The project's Git, with the rebuilt folder as its working tree and a
  // scratch index: it reads objects and writes only that index.
  const env = { ...outsideGit(), GIT_DIR: gitDir.stdout.trim(), GIT_WORK_TREE: tree, GIT_INDEX_FILE: path.join(scratch, 'index') };
  const git = (args, input) => spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args],
    { cwd: tree, env, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
  const step = (args, input) => {
    const result = git(args, input);
    if (result.status !== 0) throw Object.assign(new Error(`git ${args[0]} failed: ${saidBy(result)}`), { rebuild: true });
    return result.stdout;
  };
  try {
    step(['read-tree', ...(commit ? [commit] : ['--empty'])]);
    // git archive leaves a submodule's folder empty, so its code is not there.
    const links = nulPaths(step(['ls-files', '--stage', '-z'])).filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
    if (links.length) return { error: `the code holds Git submodules (${links.join(', ')}), whose files \`git archive\` does not write` };
    // The files that differ from the commit, as `git status` lists them for a
    // run: modified and deleted ones, and untracked ones Git does not ignore.
    git(['update-index', '-q', '--refresh']);
    const changed = [...new Set([...nulPaths(step(['diff-files', '--name-only', '-z'])), ...nulPaths(step(['ls-files', '--others', '--exclude-standard', '-z']))])]
      .filter((file) => !isGenerated(file)).sort();
    if (changed.length) step(['update-index', '--add', '--remove', '--info-only', '-z', '--stdin'], changed.join('\0'));
    const entries = nulPaths(step(['ls-files', '--stage', '-z'])).filter((entry) => !isGenerated(entry.slice(entry.indexOf('\t') + 1)));
    return { tree, entries, changed };
  } catch (error) {
    if (error.rebuild) return { error: error.message };
    throw error;
  }
}

// The application code as it is now, copied into scratch: its commit and the
// patch of what that commit does not hold. { tree } or { error }.
function copyCurrentCode(repo, scratch) {
  const { snapshot } = codeSnapshot(repo);
  if (snapshot.commit === null && snapshot.changed_files === null) return { error: 'the project is not a Git repository' };
  const saved = savePatch(repo, snapshot, path.join(scratch, 'current.patch'));
  if (saved.error) return { error: saved.error };
  const built = rebuildTree(repo, { commit: snapshot.commit, patch: saved.patch ? path.join(scratch, saved.patch) : null }, scratch);
  return built.error ? built : { tree: built.tree };
}

// The current .genesis/edd/ and openspec/ laid over rebuilt code, as the
// working directory holds them: a package builds from the application root,
// with the kit's environment files under .genesis/edd/harness/. The run and
// check records of each change, which no build reads, are left out.
function overlayCurrent(repo, tree) {
  const edd = path.join(repo, '.genesis/edd');
  for (const folder of ['.genesis/edd', 'openspec']) {
    rmSync(path.join(tree, folder), { recursive: true, force: true });
    const from = path.join(repo, folder);
    if (!existsSync(from)) continue;
    mkdirSync(path.dirname(path.join(tree, folder)), { recursive: true });
    cpSync(from, path.join(tree, folder), { recursive: true, filter: (source) => {
      const parts = path.relative(edd, source).split(path.sep);
      return !(parts.length === 2 && !['..', 'harness'].includes(parts[0]) && ['runs', 'checks'].includes(parts[1]));
    } });
  }
}

// The run.json of each run folder that has a readable one, by run id.
function runRecords(directory) {
  const folders = existsSync(directory) ? readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];
  const records = new Map();
  for (const folder of folders) {
    try {
      const run = readJSON(path.join(directory, folder, 'run.json'));
      if (run && typeof run === 'object' && !Array.isArray(run)) records.set(run.run_id ?? folder, run);
    } catch { /* not finished, or unreadable */ }
  }
  return { folders: new Set(folders), records };
}

// The record a run's start entry in the run index stands for, when its
// run.json cannot be read. A run whose folder is still there and that never
// finished is interrupted: the attempts it completed are read from its
// folder. Otherwise it is lost: its folder or its run.json is gone, so
// nothing it found can be read, and it counts as a failure of every gating
// check of its packages (sameCodeResults) and spends its recorded minutes.
function indexedRun(directory, name, start, finish, state) {
  const lost = state === 'lost';
  const folder = path.join(directory, start.run_id);
  const cases = (Array.isArray(start.cases) ? start.cases : []).filter((id) => typeof id === 'string').map((id) => ({ id }));
  // A package with steps is read by the layout its start entry recorded, or,
  // for an entry written before it kept one, by the package as it is now.
  const layoutOf = (id) => start.check_steps?.[id] ?? packageLayout(path.dirname(directory), id);
  const counted = usageOf(lost ? [] : cases.flatMap(({ id }) => {
    const entries = readAttempts(path.join(folder, id, 'attempts.json')) ?? trialAttempts(path.join(folder, id), layoutOf(id), start.model_usage);
    return unaccountedAttempts(entries, start.checkpoint?.cases?.[id]);
  }));
  const usage = lost
    ? { minutes: typeof finish?.minutes === 'number' ? finish.minutes : null, attempt_minutes: null, attempts: 0, reported: 0,
      ...Object.fromEntries(USAGE_KEYS.map((key) => [key, null])) }
    : { ...counted, attempt_minutes: counted.minutes };
  return {
    schema_version: '1.0', run_id: start.run_id, side: start.side ?? null, scope: start.scope ?? 'full', ...(typeof start.selection === 'string' ? { selection: start.selection } : {}), role: start.role ?? null,
    started_at: start.started_at ?? start.at ?? null, ...(finish?.at ? { finished_at: finish.at } : {}),
    execution_status: state, verdict: lost && !start.parallel ? 'fail' : null, is_baseline: false,
    ...(start.parallel ? { parallel: start.parallel } : {}),
    ...(start.resumed_from ? { resumed_from: start.resumed_from } : {}),
    spec_snapshot: { id: name, sha256: start.spec ?? null },
    ...(start.side === 'base' ? {} : { loop: start.loop ?? null }),
    code_snapshot: start.code?.snapshot ?? null, code_identity: start.code?.identity ?? null,
    task_digest: start.task_digest ?? {}, run_digest: start.run_digest ?? {},
    ...(start.build_digest && typeof start.build_digest === 'object' ? { build_digest: start.build_digest } : {}),
    environment_ref: { ...(start.backend ? { backend: start.backend } : {}), agent: start.agent ?? null, model: start.model ?? null, attempts_by_case: start.attempts ?? {}, run_plan: start.run_plan ?? null,
      // The packages that ran with an adapter of their own, as run.json names them.
      ...(start.agents_by_case && typeof start.agents_by_case === 'object' ? { agents_by_case: start.agents_by_case } : {}) },
    cases, gating: start.gating ?? {},
    ...(start.check_steps && typeof start.check_steps === 'object' ? { check_steps: start.check_steps } : {}),
    ...(Array.isArray(start.expectations) ? { baseline_expectations: start.expectations } : {}),
    ...(start.cost_approval ? { cost_approval: start.cost_approval } : {}),
    ...(start.model_usage ? { model_usage: true } : {}),
    ...(lost && finish?.selection_check && typeof finish.selection_check === 'object' ? { selection_check: finish.selection_check } : {}),
    ...(lost ? { lost: true } : { interrupted: true }), indexed: true, usage,
    ...(finish ? { recorded_finish: { execution_status: finish.execution_status ?? null, verdict: finish.verdict ?? null } } : {}),
  };
}

// Every run of a change: each run.json, and for every run the run index
// keeps whose run.json cannot be read, the record indexedRun gives, marked
// lost or interrupted. Oldest first. Runs written before the index existed
// are read from their folders alone.
export function readRuns(directory) {
  if (!existsSync(directory)) return [];
  const { folders, records } = runRecords(directory);
  const index = readRunIndex(directory);
  const name = path.basename(path.dirname(directory));
  const synthetic = [];
  for (const [id, { start, finish }] of index.runs) {
    // run.json may have been written just before the host died. Until a
    // finish commits its digest its contents cannot certify this candidate.
    if (records.has(id) && start?.parallel) {
      let hash;
      if (finish?.run_json) {
        try { hash = digest(readFileSync(path.join(directory, id, 'run.json'))); } catch { /* index survives removal */ }
      }
      if (!hash || hash !== finish?.run_json) records.delete(id);
    }
    if (records.has(id) || !start) continue;
    synthetic.push(indexedRun(directory, name, start, finish, folders.has(id) && (!finish || (start.parallel && !finish.run_json)) ? 'interrupted' : 'lost'));
  }
  return [...records.values(), ...synthetic].sort((a, b) => `${a.started_at}${a.run_id}`.localeCompare(`${b.started_at}${b.run_id}`));
}

// The state of the run index of a change: { index_exists, index_missing
// (runs that were written into the index exist, but the index is gone),
// broken_lines, lost, interrupted, unindexed (indexed runs the index no
// longer lists), altered (runs whose run.json differs from the one the index
// recorded when they finished) }. Read-only.
export function ledgerState(runsDirectory) {
  const { folders, records } = runRecords(runsDirectory);
  const index = readRunIndex(runsDirectory);
  const indexed = [...records.values()].filter((run) => run.indexed === true);
  const lost = [];
  const interrupted = [];
  const altered = [];
  const facts = (start, finish) => ({ run_id: start.run_id, side: start.side ?? null, scope: start.scope ?? 'full', started_at: start.started_at ?? start.at ?? null,
    cases: start.cases ?? [], loop: start.loop?.started_at ?? null, minutes: typeof finish?.minutes === 'number' ? finish.minutes : null, finished: Boolean(finish) });
  for (const [id, { start, finish }] of index.runs) {
    if (records.has(id)) {
      if (finish?.run_json) {
        let now = null;
        try { now = digest(readFileSync(path.join(runsDirectory, id, 'run.json'))); } catch { /* read above */ }
        if (now && now !== finish.run_json) altered.push(id);
      }
      continue;
    }
    if (!start) {
      lost.push({ run_id: id, side: null, scope: null, started_at: null, cases: [], loop: null, minutes: typeof finish?.minutes === 'number' ? finish.minutes : null,
        finished: Boolean(finish), start_unreadable: true });
      continue;
    }
    if (folders.has(id) && !finish) interrupted.push(facts(start, finish));
    else lost.push(facts(start, finish));
  }
  return { index_exists: index.exists, index_missing: !index.exists && indexed.length > 0, broken_lines: index.broken,
    lost, interrupted, unindexed: index.exists ? indexed.filter((run) => !index.runs.has(run.run_id)).map((run) => run.run_id) : [], altered };
}

// Facts of a ledger state for a message, or null when there is nothing to say.
export function ledgerText(state) {
  const parts = [
    ...(state.index_missing ? ['runs/index.jsonl is gone, though runs were recorded in it, so a run whose folder was deleted since cannot be counted'] : []),
    ...(state.unindexed.length ? [`runs/index.jsonl no longer lists ${state.unindexed.join(', ')}, which were recorded in it, so it was replaced or cut`] : []),
    ...(state.broken_lines.length ? [`lines ${state.broken_lines.join(', ')} of runs/index.jsonl cannot be read`] : []),
    ...(state.lost.length ? [`${state.lost.map((entry) => entry.run_id).join(', ')} ${state.lost.length === 1 ? 'is' : 'are'} in the run index but ${state.lost.length === 1 ? 'its folder or run.json is' : 'their folders or run.json are'} gone: each counts as a failure of every gating check of its packages on its code, and spends its recorded minutes`] : []),
    ...(state.interrupted.length ? [`${state.interrupted.map((entry) => entry.run_id).join(', ')} started and never finished: the attempts ${state.interrupted.length === 1 ? 'it' : 'they'} completed count`] : []),
    ...(state.altered.length ? [`run.json of ${state.altered.join(', ')} differs from the one recorded when ${state.altered.length === 1 ? 'it' : 'they'} finished`] : []),
  ];
  return parts.length ? `${parts.join('; ')}.` : null;
}

// Run folders with no readable run.json. A run writes it last, so these are
// runs that were interrupted, or one still running. readRuns reads those the
// run index keeps as interrupted runs.
export function unfinishedRuns(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .filter((entry) => { try { readJSON(path.join(directory, entry.name, 'run.json')); return false; } catch { return true; } })
    .map((entry) => entry.name).sort();
}

export const unfinishedWarning = (names) => `Run folders without a readable run.json, left by a run that was interrupted or is still running: ${names.join(', ')}. A run the run index lists counts as interrupted: the attempts it completed count for its code. The folders hold that evidence and their logs.`;

// No package can run. A head run is refused with this gap. unchecked names
// the packages that wait only for `eval check`; fresh says that this is a new
// project with no loop yet, whose packages are connected to an entry skeleton
// before anything else. inLoop is kept for callers; a loop changes nothing
// here.
export const noRunnableCase = (inLoop = false, { unchecked = [], fresh = false } = {}) => ({ code: 'no_runnable_case', kind: 'artifact', owner: 'agent', layer: 'package',
  unchecked, ...(fresh ? { fresh: true } : {}), in_loop: Boolean(inLoop),
  message: `No package is ready to run.${unchecked.length ? ` ${unchecked.join(', ')} ${unchecked.length === 1 ? 'waits' : 'wait'} only for its \`eval check\` record.` : ''} \`eval validate\` lists what each package still needs.${fresh ? ' This is a new project: its packages run once they are connected to an entry of the program.' : ''}` });

// What the verifier recorded for each declared check. A check with no record,
// or a verifier that never finished, is unknown: missing evidence, not a failure.
function readResults(directory, checks) {
  const recorded = new Map();
  const file = path.join(directory, 'check-results.json');
  if (existsSync(file)) {
    try {
      for (const found of readJSON(file).results ?? []) {
        const entry = asRecorded(found);
        if (RESULTS.includes(entry?.result)) recorded.set(entry.id, entry);
      }
    } catch { /* an unreadable result file leaves every check unknown */ }
  }
  // then is the THEN or AND line a check of checks.json 1.1 verifies.
  return checks.map((check) => ({
    id: check.id, intent: check.intent, ...(typeof check.then === 'string' ? { then: check.then } : {}), role: check.role,
    result: recorded.get(check.id)?.result ?? 'unknown',
    evidence: recorded.get(check.id)?.evidence ?? 'No result was recorded for this check.',
    ...(recorded.get(check.id)?.flaky ? { flaky: true } : {}),
    ...(recorded.get(check.id)?.blocked ? { blocked: recorded.get(check.id).blocked } : {}),
    ...(recorded.get(check.id)?.blocked && recorded.get(check.id).blocked_attempts ? { blocked_attempts: recorded.get(check.id).blocked_attempts } : {}),
  }));
}

// Several attempts of one package are combined per check. A requirement must
// hold every time: one attempt with failing evidence is a failure, and any
// attempt without evidence, such as one that did not complete, leaves the
// check unknown.
function combine(checks, attempts) {
  return checks.map((check) => {
    const seen = attempts.map((results) => results.find((entry) => entry?.id === check.id));
    const values = seen.map((entry) => (RESULTS.includes(entry?.result) ? entry.result : 'unknown'));
    if (attempts.length === 1) {
      return { id: check.id, result: values[0], evidence: seen[0]?.evidence ?? 'No result was recorded for this check.', ...(seen[0]?.blocked ? { blocked: seen[0].blocked } : {}) };
    }
    const count = (value) => values.filter((entry) => entry === value).length;
    const result = count('fail') ? 'fail' : count('unknown') ? 'unknown' : 'pass';
    const telling = seen[values.indexOf(result)]?.evidence ?? seen.find(Boolean)?.evidence ?? 'No result was recorded.';
    // A check left unknown says what blocked it, when an outside service
    // blocked every attempt that left it unknown; a failure in another
    // attempt still wins, and an attempt unknown for another reason (a code
    // test that ran out of time) keeps it from reading as blocked.
    const blocked = seen.filter((entry) => entry?.blocked);
    const unblocked = values.some((value, index) => value === 'unknown' && !seen[index]?.blocked);
    // Flaky means it passed in some attempts and failed in others; an attempt
    // without evidence is missing evidence, not another result.
    return { id: check.id, result, evidence: `${count('pass')} pass, ${count('fail')} fail, ${count('unknown')} unknown over ${attempts.length} attempts. ${telling}`,
      ...(count('pass') && count('fail') ? { flaky: true } : {}),
      ...(result === 'unknown' && blocked.length && !unblocked ? { blocked: blocked[0].blocked, blocked_attempts: blocked.length } : {}) };
  });
}

// The evidence combine writes for several attempts begins with their counts.
const COMBINED = /^(\d+) pass, (\d+) fail, (\d+) unknown over (\d+) attempts\./;

// How often each check passed, failed and had no evidence in one package of a
// run: { [check]: { pass, fail, unknown } }. Read from <case>/attempts.json,
// where an attempt that did not complete counts as unknown, also when it was
// recorded with what its verifier graded; for a run recorded before it
// existed, from the counts in the combined evidence, or else the one result
// counted once per attempt.
export function readCounts(directory, checks, attempts = 1) {
  const zero = () => ({ pass: 0, fail: 0, unknown: 0 });
  const file = path.join(directory, 'attempts.json');
  if (existsSync(file)) {
    let recorded = null;
    try { recorded = readJSON(file).attempts; } catch { /* read as the combined result below */ }
    if (Array.isArray(recorded)) {
      return Object.fromEntries(checks.map((check) => {
        const counts = zero();
        for (const attempt of recorded) {
          const result = attempt?.status === 'completed' ? attempt.results?.[check.id] : 'unknown';
          counts[RESULTS.includes(result) ? result : 'unknown'] += 1;
        }
        return [check.id, counts];
      }));
    }
  }
  return Object.fromEntries(readResults(directory, checks).map((entry) => {
    const match = entry.evidence?.match(COMBINED);
    return [entry.id, match ? { pass: Number(match[1]), fail: Number(match[2]), unknown: Number(match[3]) } : { ...zero(), [entry.result]: attempts }];
  }));
}

// The run plan a record follows: the number of attempts each package with a
// live dependency runs, the rule that combines them, and the agent and model,
// fixed by the baseline. A record written before run plans ran every package
// the same number of times.
export function planOf(record) {
  if (!record) return null;
  const environment = record.environment_ref ?? {};
  return environment.run_plan ?? { attempts: environment.attempts ?? 1, pass_rule: 'all', agent: environment.agent ?? null,
    model: environment.model ?? null, source: 'legacy', uniform: true };
}

// Whether a package declares a live dependency: eval validate's summary says
// so as live, and a package read with its checks.json has its dependencies.
export const liveCase = (item) => item.live === true || isLive(item.dependencies);

// Which packages need the user's number of attempts before a baseline: every
// package that declares a live dependency and, while the evaluated agent runs
// with a model, every ready package that declares none.
export function planNeeds(cases, ready, model) {
  const live = cases.filter(liveCase).map((item) => item.id);
  const undeclared = model ? ready.filter((item) => !liveCase(item)).map((item) => item.id) : [];
  return { live, undeclared, needed: live.length > 0 || undeclared.length > 0 };
}

// The attempts_undecided gap of a baseline, or of a checks confirmation, that
// planNeeds says needs the user's number of attempts.
export const attemptsUndecided = (needs, model) => ({ code: 'attempts_undecided', kind: 'business', owner: 'user', layer: 'confirmation',
  live: needs.live, undeclared: needs.undeclared, model: model ?? null,
  message: [
    ...(needs.live.length ? [`${declare(needs.live)} a live dependency, so ${needs.live.length === 1 ? 'its' : 'their'} results can differ from one attempt to the next.`] : []),
    ...(needs.undeclared.length ? [`The evaluated agent runs with model ${model}, but ${declare(needs.undeclared)} no live dependency.`] : []),
    'How many attempts each package with a live dependency runs, at the baseline and in the final run of a loop, is the user\'s decision: only the number a checks confirmation records (`eval confirm --attempts N`) settles it, not a run\'s own --attempts. 1 is allowed, and an acceptance then says it rests on one attempt. Packages without a live dependency run once.',
    ...(needs.undeclared.length ? [`A scenario of ${needs.undeclared.join(', ')} that calls the model is a live dependency of that package.`] : []),
  ].join(' ') });

// The ready packages that declare a live dependency while the base record's
// plan fixed no number of attempts. A loop on that base refuses every head run
// of them (attempts_undecided). A plan written before run plans runs every
// package its number of times, so it needs none.
export function undecidedLive(base, ready) {
  const plan = planOf(base);
  return plan && !plan.uniform && (plan.attempts ?? null) === null ? ready.filter(liveCase).map((item) => item.id) : [];
}

export function sealedSchedule(cases, model) {
  return !model && cases.some((item) => item.stability_attempts === 2)
    ? 'sealed stability comparisons run twice and other packages once' : 'every package runs once';
}

// The attempts one package makes in a run: the plan's number for a package
// with a live dependency, or for every package of a plan written before run
// plans, and one otherwise. A partial run makes one unless --attempts says,
// and a screen run normally makes one. An isolated comparison uses a pair
// of trials as a single unit, including on a screen. Never repeat live calls.
export function attemptsFor(item, plan, { partial = false, attempts, role = null } = {}) {
  if (item.stability_attempts === 2 && item.sealed?.value && !liveCase(item) && !plan?.model) {
    return partial ? attempts ?? 1 : 2;
  }
  if (role === 'screen' || (partial && attempts === undefined)) return 1;
  const n = attempts ?? plan?.attempts ?? 1;
  return plan?.uniform || liveCase(item) ? n : 1;
}

// Whether a loop on this run plan needs a final run: only when the plan runs a
// package more than once, that is, when it fixes more than one attempt and a
// ready package declares a live dependency, or when a plan written before run
// plans runs every package more than once. Then every full run of an
// iteration is a screen run, with one attempt of each package, and only a
// final run, which follows the plan, can be accepted.
// A package counts as connected when it is ready, or waits only for
// `eval check`: that record lives in checks/, which Git ignores, and is no
// part of the package, so a missing or stale one never decides this.
export const finalsNeeded = (plan, cases) => (plan?.attempts ?? 1) > 1
  && (Boolean(plan.uniform) || cases.some((item) => connectedCase(item) && liveCase(item)));

// Whether a package is connected: ready, or ready but for its `eval check`
// record. A loop's packages and kit are fixed, so within a loop this is too.
export const connectedCase = (item) => item.integration?.state === 'ready'
  || (Array.isArray(item.integration?.missing) && item.integration.missing.length > 0 && item.integration.missing.every((entry) => entry === 'check'));

// What an adapter may report it used, by Harbor's names for them.
const USAGE_KEYS = ['cost_usd', 'n_input_tokens', 'n_cache_tokens', 'n_output_tokens'];
// Minutes kept to a tenth, and money to a millionth, so a record shows 1.5
// and 0.15, not 1.4999999999999998 and 0.15000000000000002.
const tenths = (value) => Math.round(value * 10) / 10;
const hundredths = (value) => Math.round(value * 100) / 100;
const money = (value) => Number(value.toFixed(6));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const minutesBetween = (start, end) => {
  const span = Date.parse(end) - Date.parse(start);
  return Number.isFinite(span) && span >= 0 ? span / 60_000 : null;
};
const sumOf = (values, round = (value) => value) => {
  const known = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return known.length ? round(known.reduce((total, value) => total + value, 0)) : null;
};
const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;

// Keep legacy summaries unchanged when only Harbor reported usage. A mixed
// summary identifies sampled application tokens and incomplete subtotals.
function tokenSources(usages) {
  const count = usages.reduce((sum, u) => sum + (u?.token_source === 'verifier.observed.usage' ? 1 : u?.verifier_token_attempts ?? 0), 0);
  if (!count) return {};
  const partial = USAGE_KEYS.filter(key => usages.some(u => Number.isFinite(u?.[key]))
    && usages.some(u => !Number.isFinite(u?.[key]) || u?.partial_fields?.includes(key)));
  return { verifier_token_attempts: count, ...(partial.length ? { partial_fields: partial } : {}) };
}

// What attempts took and used: the minutes between each one's start and end,
// how many attempts there were and how many the adapter reported usage for,
// and the sums of what it reported. A sum is over the attempts that reported
// it, and null when none did: unknown, never 0. minutes is null when no
// attempt has both of its times.
export function usageOf(attempts) {
  const list = Array.isArray(attempts) ? attempts : [];
  const reporting = list.filter((attempt) => isObject(attempt?.usage) && USAGE_KEYS.some((key) => typeof attempt.usage[key] === 'number'));
  return {
    minutes: sumOf(list.map((attempt) => minutesBetween(attempt?.started_at, attempt?.finished_at)), tenths),
    attempts: list.length, reported: reporting.length,
    ...Object.fromEntries(USAGE_KEYS.map((key) => [key, sumOf(reporting.map((attempt) => attempt.usage[key]), key === 'cost_usd' ? money : undefined)])),
    ...tokenSources(list.map(attempt => attempt?.usage)),
  };
}

// Recovered evidence keeps its original usage for scoring and reports, but
// a linked run only spends usage that earlier records did not already count.
function unaccountedAttempts(entries, checkpoint) {
  if (!checkpoint) return entries;
  return entries.filter((entry, i) => !checkpoint.slots[i]?.accounted);
}

const readAttempts = (file) => {
  try {
    const { attempts } = readJSON(file);
    return Array.isArray(attempts) ? attempts : null;
  } catch { return null; }
};

// What a run took and used: its run.json usage. A run recorded before runs
// kept one has its wall time, and the sums of the attempts.json files it has;
// a package without one counts its attempts with unknown time and usage.
export function runUsage(runsDirectory, run) {
  if (isObject(run?.usage)) return run.usage;
  const wall = minutesBetween(run?.started_at, run?.finished_at);
  const found = (run?.cases ?? []).map((item) => ({ item, attempts: readAttempts(path.join(runsDirectory, run.run_id, item.id, 'attempts.json')) }));
  const summed = usageOf(found.flatMap((entry) => entry.attempts ?? []));
  const unread = found.filter((entry) => !entry.attempts)
    .reduce((total, { item }) => total + (run.environment_ref?.attempts_by_case?.[item.id] ?? run.environment_ref?.attempts ?? 1), 0);
  return { ...summed, minutes: wall === null ? null : tenths(wall), attempt_minutes: summed.minutes, attempts: summed.attempts + unread,
    ...(unread && summed.verifier_token_attempts ? { partial_fields: USAGE_KEYS.filter(key => summed[key] !== null) } : {}) };
}

// Usage of several runs together: how many runs, their minutes, and the sums
// of their attempts and of what the adapter reported. A sum leaves out the
// runs that do not know it, and is null when none does. runs counts every
// run given, and full_runs and partial_runs say how many of them ran every
// package and how many only some (--case, --affected): a budget counts full
// runs, and the minutes and attempts here are those of both.
export function usageOfRuns(runsDirectory, runs) {
  const usages = runs.map((run) => runUsage(runsDirectory, run));
  const full = runs.filter((run) => (run.scope ?? 'full') === 'full').length;
  return { runs: runs.length, full_runs: full, partial_runs: runs.length - full, minutes: sumOf(usages.map((usage) => usage.minutes), tenths), attempts: sumOf(usages.map((usage) => usage.attempts)) ?? 0,
    reported: sumOf(usages.map((usage) => usage.reported)) ?? 0,
    ...Object.fromEntries(USAGE_KEYS.map((key) => [key, sumOf(usages.map((usage) => usage[key]), key === 'cost_usd' ? money : undefined)])),
    ...tokenSources(usages.filter(usage => usage.attempts !== 0)) };
}

// Minutes and money for a message: "1.5", "$0.15".
export const shownMinutes = (value) => String(tenths(value));
export const shownCost = (value) => `$${value >= 0.01 || value === 0 ? value.toFixed(2) : String(Number(value.toPrecision(2)))}`;

// How long one attempt of each ready package takes, and what it costs, from
// earlier attempts: those of the baseline when it ran the package, else those
// of the package's last eval check, whose fixtures stand in for the evaluated
// agent and make no model call. From them, what a screen run (one attempt of
// each package) and a final or full run (the plan's attempts) take. Without
// attempt times for every ready package, the baseline's whole run is scaled
// as loop start did before attempts were timed. basis says which:
// baseline_attempts, eval_check (for at least one package; per_attempt names
// each package's), baseline_run, or null when there is nothing to go by.
// runs, a loop's head runs, come first when given: once every ready package
// has completed attempts in them, the estimate rests on those alone
// (loop_attempts). A budget charges each run its wall time, which is more
// than the time of its attempts, so with a baseline at hand an estimate from
// attempts adds the baseline's per-run overhead, its wall time less the time
// of its attempts, to each run, and says so in run_overhead ({ minutes,
// baseline }). Packages that run at the same time take less than the sum of
// their attempts, so an estimate from attempts divides the time of the
// packages that can overlap by how many of them run at once, and counts in
// full the ones that run alone. It takes that number, and which packages ran
// alone, from the records it rests on: the latest of the loop's runs given
// that records them, else the baseline, else the last eval check of the
// ready packages; a record that does not say ran one at a time. jobs
// ({ value, from, alone }) says so whenever the number is above 1. This is
// the least such a run takes, never more. Read-only.
export function estimateRuns(repo, name, { base = null, plan = null, cases = [], runs = null } = {}) {
  const root = eddDirectory(repo, name);
  const ready = cases.filter((item) => item.integration?.state === 'ready');
  // The mean minutes and cost of the attempts that completed with their times.
  const perAttempt = (attempts) => {
    const completed = attempts.filter((attempt) => attempt?.status === 'completed');
    const timed = completed.map((attempt) => minutesBetween(attempt.started_at, attempt.finished_at)).filter((value) => value !== null);
    const costs = completed.map((attempt) => attempt.usage?.cost_usd).filter((value) => typeof value === 'number');
    return timed.length ? { minutes: mean(timed), cost_usd: costs.length ? mean(costs) : null } : null;
  };
  // The fixtures and the probe of the last eval check, which builds the
  // environment and runs the verifier as a run does.
  const checked = (id) => {
    let last = null;
    try { last = readJSON(path.join(root, 'checks', id, 'check.json')); } catch { return []; }
    const fixtures = Array.isArray(last?.fixtures) ? last.fixtures : [];
    return [...fixtures.flatMap((fixture) => (typeof fixture?.name === 'string'
      ? readAttempts(path.join(root, 'checks', id, fixture.name, 'attempts.json')) ?? [] : [])),
    ...(last?.probe ? readAttempts(path.join(root, 'checks', id, PROBE_FOLDER, 'attempts.json')) ?? [] : [])];
  };
  const figures = Object.fromEntries(ready.map((item) => {
    const atBase = base?.is_baseline && (base.cases ?? []).some((entry) => entry.id === item.id)
      ? perAttempt(readAttempts(path.join(root, 'runs', base.run_id, item.id, 'attempts.json')) ?? []) : null;
    if (atBase) return [item.id, { ...atBase, basis: 'baseline_attempts' }];
    const atCheck = perAttempt(checked(item.id));
    return [item.id, atCheck ? { ...atCheck, basis: 'eval_check' } : null];
  }));
  // How many packages ran at the same time, and which ran alone, as a run
  // record or the last eval check of the ready packages says.
  const overlapOf = (record) => (Number.isInteger(record?.environment_ref?.jobs)
    ? { value: record.environment_ref.jobs, from: record.run_id, alone: (record.environment_ref.ran_alone ?? []).map((entry) => entry.case) } : null);
  const checkedOverlap = () => {
    const records = ready.map((item) => { try { return [item.id, readJSON(path.join(root, 'checks', item.id, 'check.json'))]; } catch { return [item.id, null]; } });
    return { value: Math.max(1, ...records.map(([, last]) => (Number.isInteger(last?.jobs) ? last.jobs : 1))), from: 'eval_check',
      alone: records.filter(([, last]) => Array.isArray(last?.ran_alone) && last.ran_alone.length).map(([id]) => id) };
  };
  const overlap = (runs ?? []).map(overlapOf).findLast(Boolean) ?? (base?.is_baseline ? overlapOf(base) : null) ?? checkedOverlap();
  // The minutes of packages run that way: those that run alone in full, the
  // others divided by how many of them run at once.
  const folded = (entries) => {
    const together = entries.filter((entry) => !overlap.alone.includes(entry.id));
    const sum = (list) => list.reduce((total, entry) => total + entry.minutes, 0);
    return sum(entries.filter((entry) => overlap.alone.includes(entry.id))) + sum(together) / Math.max(1, Math.min(overlap.value, together.length));
  };
  // A run of count(item) attempts of each ready package. Its cost leaves out
  // the packages whose adapter reported none.
  const run = (count) => ({ minutes: folded(ready.map((item) => ({ id: item.id, minutes: figures[item.id].minutes * count(item) }))),
    cost_usd: sumOf(ready.map((item) => (figures[item.id].cost_usd === null ? null : figures[item.id].cost_usd * count(item))), money) });
  const once = () => 1;
  const planned = (item) => attemptsFor(item, plan);
  // The loop's own attempts, when every ready package has some.
  const inLoop = runs ? Object.fromEntries(ready.map((item) => [item.id, perAttempt(runs.flatMap((entry) => (entry.cases ?? []).some((ran) => ran.id === item.id)
    ? readAttempts(path.join(root, 'runs', entry.run_id, item.id, 'attempts.json')) ?? [] : []))])) : null;
  if (inLoop && ready.length && ready.every((item) => inLoop[item.id])) {
    for (const item of ready) figures[item.id] = { ...inLoop[item.id], basis: 'loop_attempts' };
  }
  if (ready.length && ready.every((item) => figures[item.id])) {
    const basis = ready.every((item) => figures[item.id].basis === 'loop_attempts') ? 'loop_attempts'
      : ready.every((item) => figures[item.id].basis === 'baseline_attempts') ? 'baseline_attempts' : 'eval_check';
    // What the baseline's run took beyond its attempts, never below 0. A
    // baseline whose packages overlapped took, for them, its waves one after
    // another, each as long as its longest package. A package's time is that
    // of its attempts as recorded, not its usage rounded to tenths, which is
    // 0 for a package of a few seconds and would leave the whole run as
    // overhead.
    const usage = base?.is_baseline ? runUsage(path.join(root, 'runs'), base) : null;
    const ranAs = base?.is_baseline ? overlapOf(base) : null;
    const took = (item) => sumOf((readAttempts(path.join(root, 'runs', base.run_id, item.id, 'attempts.json')) ?? [])
      .map((attempt) => minutesBetween(attempt?.started_at, attempt?.finished_at))) ?? item.usage?.minutes ?? 0;
    const queue = [...(base?.cases ?? [])];
    let waves = 0;
    while (ranAs?.value > 1 && queue.length) waves += Math.max(...nextWave(queue, ranAs.value, (item) => ranAs.alone.includes(item.id)).map(took));
    const attemptMinutes = ranAs?.value > 1 ? waves : usage?.attempt_minutes;
    // Rounded once, with the attempts it is added to, so that a run of one
    // attempt each is never estimated above the baseline it is read from.
    const overhead = isNumber(usage?.minutes) && isNumber(attemptMinutes) ? Math.max(0, usage.minutes - attemptMinutes) : 0;
    const withOverhead = (entry) => ({ ...entry, minutes: tenths(entry.minutes + overhead) });
    const final = withOverhead(run(planned));
    return { basis,
      ...(tenths(overhead) ? { run_overhead: { minutes: tenths(overhead), baseline: base.run_id } } : {}),
      ...(overlap.value > 1 ? { jobs: { value: overlap.value, from: overlap.from, alone: overlap.alone.filter((id) => ready.some((item) => item.id === id)) } } : {}),
      per_attempt: Object.fromEntries(ready.map((item) => {
        const { minutes, cost_usd: cost, basis: from } = figures[item.id];
        return [item.id, { minutes: hundredths(minutes), cost_usd: cost === null ? null : money(cost), basis: from }];
      })),
      screen: withOverhead(run(once)), final, full: final };
  }
  const took = base?.is_baseline ? minutesBetween(base.started_at, base.finished_at) : null;
  if (took) {
    // A screen run makes one attempt of each ready package: its share of the
    // baseline's attempts.
    const byCase = Object.values(base.environment_ref?.attempts_by_case ?? {});
    const made = byCase.length ? byCase.reduce((total, value) => total + value, 0) : (base.cases?.length ?? 0) * (base.environment_ref?.attempts ?? 1);
    const share = made > 0 ? ready.length / made : 1;
    const cost = runUsage(path.join(root, 'runs'), base).cost_usd;
    const whole = { minutes: tenths(took), cost_usd: cost };
    return { basis: 'baseline_run', baseline_minutes: tenths(took),
      screen: { minutes: tenths(took * share), cost_usd: cost === null ? null : money(cost * share) }, final: whole, full: whole };
  }
  const none = { minutes: null, cost_usd: null };
  return { basis: null, screen: none, final: none, full: none };
}

const times = (n) => `${n} attempt${n === 1 ? '' : 's'}`;
// A confirmed run plan, for a message: its attempts, agent and model.
export const confirmedPlan = (plan) => `${plan.attempts === null || plan.attempts === undefined ? 'no fixed number of attempts' : times(plan.attempts)}, agent ${plan.agent ?? 'from harness.json'}, model ${plan.model ?? 'none'}`;
// Package ids as the subject of a message: "a declares", "a, b declare".
export const declare = (ids) => `${ids.join(', ')} ${ids.length === 1 ? 'declares' : 'declare'}`;
const they = (ids) => (ids.length === 1 ? 'it' : 'they');

// How many packages run at the same time: --jobs, else the CPUs Docker
// reports, at most 4, else 1 when Docker does not say. Never the host's own
// cores, which Docker may not have. { value, from: flag, docker or fallback }.
const DEFAULT_JOBS_LIMIT = 4;
function checkJobs(options) {
  if (options.jobs !== undefined && (!Number.isInteger(options.jobs) || options.jobs < 1)) throw new Error('--jobs is a whole number of 1 or more.');
}
const jobsOf = (options, tools) => (options.jobs !== undefined ? { value: options.jobs, from: 'flag' }
  : tools?.cpus ? { value: Math.min(DEFAULT_JOBS_LIMIT, tools.cpus), from: 'docker' } : { value: 1, from: 'fallback' });

// Why a package never runs beside another: a live dependency, whose service
// may limit how fast it is called, unless --jobs was given; and what its
// compose file takes from the host or names for good (composeFacts), which
// two packages running at once could not each have. [] when it may overlap.
const aloneReasons = (directory, dependencies, jobs) => [...(jobs.from !== 'flag' && isLive(dependencies) ? ['live_dependency'] : []),
  ...composeFacts(directory).shared];

// The next wave of a queue, taken off its front: up to jobs entries that may
// overlap, or one entry that runs alone. The order of the queue is kept.
function nextWave(queue, jobs, alone) {
  if (queue.length && alone(queue[0])) return queue.splice(0, 1);
  let count = 0;
  while (count < queue.length && count < jobs && !alone(queue[count])) count += 1;
  return queue.splice(0, count);
}

// The Compose file every Harbor call gets after the package's own
// (--extra-docker-compose). It sets stop_grace_period to 0s on main and on
// every other service the package's compose file declares, so the end of a
// trial does not wait out a container whose main process ignores the stop
// signal. A service that sets a stop_grace_period of its own is left out and
// keeps it. The file is written in the folder of the call, never in a
// package or the kit, so no digest covers it. { file (null when no service
// is left), services, kept }.
const STOP_GRACE = '0s';
function stopOverlay(directory, target) {
  const { services, graceful } = composeFacts(directory);
  const stopped = services.filter((id) => !graceful.includes(id));
  if (!stopped.length) return { file: null, services: [], kept: graceful };
  const file = path.join(target, 'stop-grace.compose.yaml');
  writeFileSync(file, stringify({ services: Object.fromEntries(stopped.map((id) => [id, { stop_grace_period: STOP_GRACE }])) }));
  return { file, services: stopped, kept: graceful };
}
// What a record says of the overlays its Harbor calls got: the period, and
// the services of each package that kept their own.
const stopGraceOf = (calls) => ({ period: STOP_GRACE,
  kept: Object.fromEntries(calls.filter((call) => call.overlay.kept.length).map((call) => [call.id, call.overlay.kept])) });

// One Harbor call of a package, ready to start: the command, the folder it
// starts in, what its environment adds to this process's and leaves out of
// it, its timeout and the file its output goes to. Its folder gets the stop
// overlay. Harbor starts in that folder, which the CLI made for this call
// and which holds no `.env.local` for Harbor to load (see harborFolder), so
// every path the command and its environment carry is absolute.
function harborCall(harbor, item, given, options) {
  const target = path.resolve(given);
  const directory = path.resolve(item.directory);
  const logs = path.join(target, 'logs');
  mkdirSync(logs, { recursive: true });
  const attempts = options.attempts ?? 1;
  if (options.backend === 'instabox') {
    const call = hostedCall(item, target, logs, options, packageSteps(directory).length || 1);
    // Only the validated, per-run option selects the independent display.
    if (options.browserOrigin) call.connectedBrowser = true;
    if (options.checkpoint) call.checkpoint = options.checkpoint;
    return call;
  }
  const overlay = stopOverlay(directory, target);
  const capture = options.desktop === true;
  const modules = [...(capture ? [path.join(ROOT, 'src/harbor')] : []), options.harness, ...(options.modules ?? [])].filter(Boolean).map((entry) => path.resolve(entry));
  return { id: item.id, target, logs, attempts, timeout: options.timeout, overlay, log: path.join(logs, 'harbor.log'),
    command: [...harbor, 'run', ...(options.backend === 'daytona' ? ['--env', 'daytona'] : []),
      '-p', directory, '-a', capture ? 'genesis_desktop:DesktopAgent' : options.agent, '-k', String(attempts), '-n', '1',
      '-o', logs, '--job-name', 'harbor', '--quiet',
      // Harbor asks before a run whose packages declare host variables, and
      // with no terminal to answer it stops. Every variable the user did not
      // allow is left out of its environment below, so there is nothing
      // left to ask about: --yes tells it not to.
      ...(options.model ? ['-m', options.model] : []), '--yes',
      ...(overlay.file ? ['--extra-docker-compose', overlay.file] : [])],
    cwd: target,
    timeout_ms: options.timeout * attempts * 60_000,
    // Host variables the user did not allow (--allow-env, --yes) are left out
    // (hostEnvironment's left_out).
    unset: options.withheld ?? [],
    // GENESIS_EDD_REPO lets a package build its image from the application as it
    // is now; GENESIS_EDD_HARNESS lets it use the kit's shared environment files.
    // PYTHONPATH carries the modules Harbor loads for the run, and after them
    // the entries the CLI was called with, unless PYTHONPATH is left out:
    // Compose would fill them in wherever a package's file names it.
    env: { ...options.env, ...harborPath(), ...(capture ? { GENESIS_DESKTOP_AGENT: options.agent, GENESIS_DESKTOP_STEPS: String(packageSteps(directory).length || 1) } : {}), GENESIS_EDD_REPO: path.resolve(options.repo), GENESIS_EDD_HARNESS: path.resolve(options.harness),
      PYTHONPATH: [...modules, ...(process.env.PYTHONPATH && !(options.withheld ?? []).includes('PYTHONPATH') ? [absoluteList(process.env.PYTHONPATH)] : [])].join(path.delimiter) } };
}

// Cloud proofs are real, model-free Harbor trials. Stage a portable copy as
// for a formal run, but only ship the one trusted adapter needed for the
// proof. In particular a project module must never shadow FixtureAgent.
function proofCall(item, target, options, proof) {
  if (options.authorizeUpload !== true) throw cloudBlocked('upload_not_authorized');
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'edd-cloud-proof-')));
  try {
    const directory = stageDaytonaTask(item, { scratch, tree: options.repo, files: options.files, harness: options.harness });
    if (options.probeDigest && proofInputs(directory).digest !== options.probeDigest) throw cloudBlocked('upload_plan_changed');
    // A private copy's source is immutable through hosted Compose rewriting.
    // Only reuse source hashes from this call's own successful plan check.
    const checkedSource = options.batch && new Map();
    const recoverJobs = options.batch && checkProofInputs(options.batch, item.id, directory, proof, options.attempts ?? 1, checkedSource);
    const { hosts, cloud } = stageHostedEval(directory, { catalog: options.catalog ?? cloudCatalog, uploadAuthorized: true });
    const kit = path.join(scratch, '.proof-adapter');
    mkdirSync(kit);
    if (proof.kind === 'runtime_probe') copyFileSync(localPath(options.harness, 'genesis_runtime.py'), path.join(kit, 'genesis_runtime.py'));
    if (proof.kind === 'package_fixture') copyFileSync(path.join(ROOT, 'src/harbor/genesis_fixture.py'), path.join(kit, 'genesis_fixture.py'));
    if (options.batch && proof.kind === 'package_fixture' && digest(readFileSync(path.join(kit, 'genesis_fixture.py'))) !== options.batch.adapter.digest) throw cloudBlocked('upload_plan_changed');
    if (!proof.context_sha256) {
      const files = listFiles(directory).sort().map(file => {
        const name = path.relative(directory, file);
        return [name, checkedSource?.get(name) ?? digest(readFileSync(file))];
      });
      proof = { ...proof, context_sha256: digest(JSON.stringify([item.id, proof, files])).slice(7) };
    }
    const call = harborCall(null, { id: item.id, directory, hosts }, target, { backend: 'instabox', cloud, proof, recoverJobs,
      attempts: options.attempts, agent: options.agent, withheld: options.withheld, timeout: options.timeout, harness: kit });
    return { ...call, proofScratch: scratch, proof };
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error.status === 'blocked' ? error : cloudBlocked('cloud_proof_staging_failed');
  }
}

// Runs Harbor calls, up to jobs of them at the same time, and waits for all
// of them. The CLI itself does one thing at a time, so a helper process
// (pool.mjs) starts the calls, stops one that passes its timeout without
// touching the others, and writes each one's output to its logs/harbor.log.
// [{ status, timed_out }] in the order given; status is null for a call that
// could not be started. A helper that ends without saying how every call
// ended leaves nothing to record: calls it started may still run and write
// results later. Those are told to stop, and this throws, so the run or
// check (what) stays unfinished.
function runCalls(calls, jobs, what, key) {
  const plan = JSON.stringify({ jobs, children: calls.map(({ command, cwd, env, unset, timeout_ms: timeout, log }) => ({ command, cwd, env, unset, timeout_ms: timeout, log })) });
  // Never put the key in a call, its serialized plan, argv or process.env.
  const input = key ? Buffer.concat([Buffer.from(plan), Buffer.of(0), key]) : plan;
  let pool;
  try {
    const env = key ? Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !Object.values(MODEL_PROVIDER_ENV).includes(name.toUpperCase()))) : undefined;
    pool = spawnSync(process.execPath, [path.join(ROOT, 'src/pool.mjs')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input, env });
  } finally { if (key) input.fill(0); }
  const said = String(pool.stdout ?? '').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const results = said.at(-1);
  if (Array.isArray(results) && results.length === calls.length) return results;
  const left = new Map(said.filter((entry) => Number.isInteger(entry?.started) && Number.isInteger(entry.pid) && entry.pid > 1).map((entry) => [entry.started, entry.pid]));
  for (const entry of said) if (Number.isInteger(entry?.ended)) left.delete(entry.ended);
  for (const pid of left.values()) {
    // Each call runs in a process group of its own, named by its pid.
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM'); } catch { /* it has ended */ }
  }
  const reason = `The helper that starts Harbor ended before it could say how its calls ended (${pool.signal ? `signal ${pool.signal}` : saidBy(pool)}).`;
  for (const call of calls) { try { appendFileSync(call.log, `${reason}\n`); } catch { /* the error says it */ } }
  const ids = (indexes) => [...new Set(indexes.map((index) => calls[index]?.id).filter(Boolean))].join(', ');
  throw new Error(`${reason}${left.size ? ` Its calls that were still running (${ids([...left.keys()])}) were told to stop.` : ''} Nothing is recorded for ${ids(calls.map((call, index) => index))}, and this ${what} is left unfinished.`);
}

// The agent directory of a multi-step package is moved into the last step
// by Harbor. A failed cloud attempt can retain just its diagnostic movie.
// Accept exactly one regular file under this case, never a symlink or an
// arbitrary path supplied by the runner. Old recorders did not emit a sidecar.
function desktopCapture(target, candidates, source = 'desktop') {
  const movies = candidates.map((folder) => path.join(folder, source + '.mp4')).filter(existsSync);
  if (movies.length !== 1) return { desktop_recording_error: `Expected one ${source} recording for this attempt.` };
  const file = movies[0];
  const relative = path.relative(target, file);
  try {
    const root = realpathSync(target);
    const info = statSync(file);
    if (relative.startsWith('..') || realpathSync(file) !== path.join(root, relative) || !info.isFile() || !info.size) {
      return { desktop_recording_error: 'Invalid or empty desktop recording.' };
    }
    const receipt = path.join(path.dirname(file), source + '.json');
    if (!existsSync(receipt)) return source === 'browser' ? { desktop_recording_error: 'Missing browser recording receipt.' }
      : { desktop_recording: relative, desktop_recording_status: 'legacy' };
    if (realpathSync(receipt) !== path.join(root, path.relative(target, receipt)) || !statSync(receipt).isFile() || statSync(receipt).size > 4096) {
      return { desktop_recording_error: 'Invalid desktop recording receipt.' };
    }
    const { bytes, sha256, width, height, frames, duration_seconds, capture_seconds, interrupted, black_display, trial } = readJSON(receipt);
    if (bytes !== info.size || ![frames, width, height].every((n) => Number.isSafeInteger(n) && n > 0)
      || !Number.isFinite(duration_seconds) || duration_seconds <= 0 || !Number.isFinite(capture_seconds) || capture_seconds < 0
      || typeof interrupted !== 'boolean' || typeof black_display !== 'boolean') {
      return { desktop_recording_error: 'Invalid desktop recording measurements.' };
    }
    const checksum = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const fd = openSync(file, 'r');
    try {
      for (let size; (size = readSync(fd, buffer)) > 0;) checksum.update(buffer.subarray(0, size));
      if (checksum.digest('hex') !== sha256) return { desktop_recording_error: 'Desktop recording checksum mismatch.' };
      if (!matchesDesktopMovie(fd, { bytes, width, height, frames, duration_seconds })) {
        return { desktop_recording_status: 'diagnostic', desktop_recording_error: 'Invalid MP4 or inconsistent video dimensions, duration or frame count.' };
      }
    } finally { closeSync(fd); }
    const truncated = duration_seconds + 0.25 < capture_seconds;
    return { desktop_recording: relative, desktop_recording_status: interrupted || truncated ? 'diagnostic' : 'complete',
      ...(source === 'browser' ? { browser_trial: trial } : {}),
      desktop_metadata: { bytes, sha256, width, height, frames, duration_seconds, capture_seconds, interrupted, black_display },
      ...(truncated ? { desktop_recording_error: 'Recording duration does not cover the agent run.' } : {}) };
  } catch {
    return { desktop_recording_error: 'Could not read the desktop recording or its receipt.' };
  }
}

// A private browser runs outside the VM. The client pairs each downloaded
// recording with its own published Harbor result. Never infer this pairing
// from timestamps, or substitute a recording from the candidate's display.
function browserTrials({ target, logs, attempts }, trials) {
  const byName = new Map(trials.map((trial) => [trial.name, trial]));
  const captures = Array.from({ length: attempts }, (_, i) =>
    desktopCapture(target, [path.join(logs, 'attempt-' + (i + 1))], 'browser'));
  const seen = new Set();
  const duplicates = new Set();
  for (const { browser_trial: name } of captures) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return captures.map(({ browser_trial: name, ...capture }) => {
    if (!capture.desktop_recording || (name === undefined && capture.desktop_metadata.interrupted)) return { capture };
    if (!byName.has(name) || duplicates.has(name) || trials.length > attempts) {
      return { capture: { desktop_recording_error: 'Browser recording does not identify a unique Harbor trial for this attempt.' } };
    }
    return { trial: byName.get(name), capture };
  });
}

// Bind the adapter's generated callback to record.py's exact input. Keep
// the raw body, headers and both digests out of the run and its warnings.
export function callbackObservations(directory, stages, verifiers = [path.join(directory, 'verifier')]) {
  const triggers = stages.filter((stage) => stage?.event?.service === 'slack' && stage.event.name === 'block_actions');
  if (!triggers.length) return [];
  const read = (file) => {
    const relative = path.relative(directory, file);
    if (relative.startsWith('..') || realpathSync(file) !== path.join(realpathSync(directory), relative)
      || !statSync(file).isFile()) throw new Error('Invalid callback evidence');
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
  };
  // Harbor can move the agent log into a step. Never choose arbitrarily
  // between two copies of a record, even when the copies agree.
  const agents = new Set([directory, ...verifiers.map((folder) => path.dirname(folder))]);
  const generated = new Map();
  try {
    for (const folder of agents) {
      const file = path.join(folder, 'agent', 'callbacks.jsonl');
      if (!existsSync(file)) continue;
      const text = read(file);
      if (!text.endsWith('\n')) throw new Error('Incomplete callback log');
      for (const line of text.slice(0, -1).split('\n')) {
        const { record, stdin } = JSON.parse(line);
        if (!Number.isSafeInteger(record) || record < 1 || typeof stdin !== 'string') {
          throw new Error('Incomplete callback record');
        }
        // Reject a partial inner JSON value, but hash the original bytes.
        JSON.parse(stdin);
        generated.set(record, generated.has(record) ? null : createHash('sha256').update(stdin).digest('hex'));
      }
    }
  } catch { generated.clear(); }
  const observed = verifiers.flatMap((folder) => {
    try {
      const { interactions, invocations } = JSON.parse(read(path.join(folder, 'behavior.json')));
      return interactions.map((row) => ({ row, invocations }));
    } catch { return []; }
  });
  return triggers.map((stage) => {
    const rows = observed.filter(({ row }) => row?.record === stage.record);
    const { row, invocations } = rows.length === 1 ? rows[0] : {};
    let observation = 'unknown';
    const required = stage.handoff?.required === true;
    let result = 'unknown';
    if (row && row.handoff_record === stage.handoff?.record) {
      if (row.observation === 'not_matched') observation = 'not_matched';
      if (Array.isArray(invocations)) {
        const inputs = invocations.filter((call) => call?.record === stage.record);
        const actual = inputs.length === 1 ? inputs[0].stdin_sha256 : null;
        const expected = generated.get(stage.record);
        if (expected && typeof actual === 'string' && /^[0-9a-f]{64}$/.test(actual)) {
          if (row.observation === 'matched') observation = expected === actual ? 'matched' : 'not_matched';
          // A verifier can compare the receipts but cannot authenticate the
          // adapter input. Require both sides in this very same trial.
          if (required && actual === expected && invocations.length >= stage.handoff.record &&
            invocations.slice(0, stage.handoff.record).every((call, index) =>
              call?.record === index + 1 && call.exit_status === 0 && !call.signal)) {
            if (observation === 'not_matched' && row.handoff_result === 'fail') result = 'fail';
            if (observation === 'matched' && row.handoff_result === 'pass' &&
              typeof row.fields_sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.fields_sha256)) result = 'pass';
          }
        }
      }
    }
    return { record: stage.record, ...(stage.handoff ? { handoff_record: stage.handoff.record } : {}),
      observation, ...(required ? { handoff_result: result } : {}),
      ...(observation === 'matched' && Number.isSafeInteger(row?.possible_crossed_controls) &&
        row.possible_crossed_controls >= 2 && row.possible_crossed_controls % 2 === 0
        ? { possible_crossed_controls: row.possible_crossed_controls } : {}) };
  });
}

// Keep output values only in the verifier archive. Point the user to the
// exact attempt and file, without repeating potentially sensitive answers
// in CLI output or treating a retained reply as a successful manual review.
function manualReplyFiles(target, verifiers) {
  return verifiers.flatMap((folder) => {
    try {
      const file = localPath(path.resolve(target), path.resolve(folder, 'behavior.json'));
      if (!statSync(file).isFile()) return [];
      const raw = readFileSync(file);
      const { manual_replies: rows } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      if (!Array.isArray(rows) || !rows.length) return [];
      return [{ file: path.relative(target, file), digest: digest(raw) }];
    } catch { return []; }
  });
}

// What a Harbor call left: every attempt with its results, read from the
// trial folders, and the package's combined results, written beside them.
export function readCase(call, item, checks, result, { modelUsage = false } = {}) {
  const { target, logs, attempts } = call;
  const pendingManual = manualEntries(item).filter((line) => item.journey_case || line?.reply);
  const needsReplies = pendingManual.some((line) => line?.reply);
  const job = path.join(logs, 'harbor');
  // Each trial's result.json is read once. Unless the private browser
  // identifies the trial, order by start time or by name when unavailable.
  const trials = existsSync(job) ? readdirSync(job, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(job, entry.name, 'result.json')))
    .map((entry) => {
      const directory = path.join(job, entry.name);
      try { return { name: entry.name, directory, outcome: readJSON(path.join(directory, 'result.json')) }; } catch (error) {
        return { name: entry.name, directory, outcome: null, error };
      }
    }) : [];
  // Separate VMs do not share a clock. Use the validated trial-to-slot
  // mapping instead of sorting retries by timestamps or random trial IDs.
  if (call.checkpoint) {
    const ordinal = new Map();
    for (let i = 1; i <= attempts; i++) {
      const marker = localPath(logs, `attempt-${i}/trial.json`);
      if (existsSync(marker)) ordinal.set(readJSON(marker).trial, i);
    }
    if (trials.every(trial => ordinal.has(trial.name))) trials.sort((a, b) => ordinal.get(a.name) - ordinal.get(b.name));
  } else {
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const started = (trial) => Date.parse(trial.outcome?.started_at);
    trials.sort(trials.every((trial) => Number.isFinite(started(trial))) ? (a, b) => started(a) - started(b) || byName(a, b) : byName);
  }
  let execution = { status: 'completed' };
  // Stopped at the timeout, Harbor may still write a result for the trial it
  // was in, recording only that it was cancelled. The timeout is the cause.
  if (result.timed_out) {
    execution = { status: 'error', reason: `Harbor did not finish within ${call.timeout * attempts} minutes and was stopped. Raise --timeout, or find what hangs in logs/.` };
  } else if (trials.length < attempts) {
    execution = { status: 'error', reason: `Harbor produced ${trials.length} of ${attempts} trial results (exit ${result.status}). See logs/harbor.log.` };
  }
  const warnings = new Set();
  const unknown = () => Object.fromEntries(checks.map((check) => [check.id, 'unknown']));
  const recorded = [];
  // A package with steps records each check at its own step.
  const layout = stepLayout(item.directory, checks);
  // The gating checks the helper counts in the reward it writes: those
  // declared gating with gate or gate_code. A judge is recorded as a
  // diagnostic check there, also when the user made its line gating.
  const helperGating = checks.filter((check) => check.kind !== 'handoff' && (check.kind === JUDGE_KIND ? check.declared_role ?? null : check.role) === 'gating');
  const rewardOf = (file) => {
    let value;
    try { value = readJSON(file).reward; } catch { /* reported by the comparison */ }
    return value;
  };
  const browser = item.journey_case?.stages?.some((stage) => stage.needs.some((need) => need.interface === 'browser'));
  const recording = browser || item.journey_case?.desktop === true;
  const movieFolders = (folder) => [path.join(folder, 'agent'), ...layout.steps.map((step) => path.join(folder, 'steps', step, 'agent'))];
  const rows = call.connectedBrowser ? browserTrials(call, trials) : trials.map((trial) => ({ trial }));
  if (call.connectedBrowser && (result.timed_out || result.status !== 0)) {
    // The client publishes each result before acknowledging remote cleanup.
    // A later failed attempt leaves earlier acknowledged results intact.
    const last = rows.findLast((_, i) => existsSync(path.join(logs, 'attempt-' + (i + 1))));
    if (last?.trial) last.capture.desktop_recording_error ??=
      'Private browser client stopped before confirming completion and cleanup. See logs/harbor.log.';
  }
  while (rows.length < attempts) rows.push({});
  const entries = rows.map(({ trial, capture }, index) => {
    if (!trial) {
      const reason = capture?.desktop_recording_error ?? 'Harbor left no trial result for this attempt.';
      if (execution.status === 'completed') execution = { status: 'error', reason };
      recorded.push([]);
      return { attempt: index + 1, trial: null, status: 'missing', reason, ...capture,
        results: unknown(), reward: null, started_at: null, finished_at: null };
    }
    const entry = { attempt: index + 1, trial: `logs/harbor/${trial.name}`, status: 'completed' };
    if (capture || recording || existsSync(path.join(trial.directory, 'agent', 'desktop.mp4'))) {
      Object.assign(entry, capture ?? desktopCapture(target, movieFolders(trial.directory)));
      // A browser observation needs a reviewable recording. Keep the older
      // desktop-only contract for packages that never required this evidence.
      if ((browser || call.connectedBrowser) && !entry.desktop_recording_error) {
        if (entry.desktop_recording_status !== 'complete' || !entry.desktop_metadata?.capture_seconds) {
          entry.desktop_recording_error = 'Browser review requires a complete recording and its measurement receipt.';
        } else if (entry.desktop_metadata.black_display) {
          entry.desktop_recording_error = 'Browser review is unavailable because the recorded display stayed black.';
        }
      }
    }
    const { outcome } = trial;
    if (!outcome) {
      // A result Harbor did not finish writing is an attempt without evidence.
      const reason = `logs/harbor/${trial.name}/result.json cannot be read (${trial.error.message}). Harbor may have stopped while writing it; see logs/harbor.log.`;
      if (execution.status === 'completed') execution = { status: 'error', reason };
      recorded.push([]);
      return { ...entry, status: 'error', reason, results: unknown(), reward: null, started_at: null, finished_at: null };
    }
    // A step that raised makes the attempt an error, as an exception of the
    // trial itself does; the entry names that step.
    const raised = trialException(outcome);
    if (raised) {
      entry.status = 'error';
      if (raised.step) entry.step = raised.step;
      entry.reason = `${raised.step ? `step ${raised.step}: ` : ''}${raised.info.exception_type}: ${raised.info.exception_message}`;
      if (execution.status === 'completed') execution = { status: 'error', reason: entry.reason };
    }
    if (entry.desktop_recording_error && !raised) {
      entry.status = 'error';
      entry.reason = entry.desktop_recording_error;
      if (execution.status === 'completed') execution = { status: 'error', reason: entry.reason };
    }
    // A package with steps has a verifier for each step.
    const { folders: verifiers, results: read } = verifierResults(trial.directory, layout);
    if (needsReplies) {
      entry.manual_reply_evidence = manualReplyFiles(target, verifiers);
      if (!entry.manual_reply_evidence.length) warnings.add(`${item.id} attempt ${entry.attempt}: no manual reply evidence was returned. The selected fields remain unverified.`);
    }
    const interactions = callbackObservations(trial.directory, item.journey_case?.stages ?? [], verifiers);
    if (interactions.length) {
      entry.interactions = interactions;
      for (const { record, observation, possible_crossed_controls: crossed } of interactions) {
        if (crossed) warnings.add(item.id + ' attempt ' + entry.attempt +
          ': ' + crossed + ' controls may refer to each other’s messages at record ' + record +
          '. Inspect these bindings separately. Only the selected action was replayed.');
        if (observation !== 'matched') warnings.add(item.id + ' attempt ' + entry.attempt +
          ': interaction at record ' + record + ' is ' + observation + '. Check behavior.json and callbacks.jsonl.');
      }
    }
    // A check that failed in a package the user chose to run without a
    // credential its live dependency needs (item.withheld) has no result of
    // the code: it is blocked, by the missing credential.
    // Ignore any verifier claim to have checked the adapter log itself.
    const gates = checks.filter((check) => check.kind === 'handoff');
    const rows = gates.length ? read.filter((r) => !gates.some((g) => g.id === r?.id)) : read;
    for (const gate of gates) {
      const link = interactions.find((row) => row.record === gate.record);
      const result = item.withheld?.length || entry.status !== 'completed' ? 'unknown' : link?.handoff_result ?? 'unknown';
      const reason = result === 'pass' ? 'Matched the selected content and destination in one successful write.'
        : result === 'fail' ? 'The recorded writes violated the required content, destination, count or timing.'
          : 'Cannot verify the callback and downstream write from this attempt.';
      rows.push({ id: gate.id, result, evidence: reason + ' See behavior.json for callback ' + gate.record + '.' });
    }
    const results = item.withheld?.length ? rows.map((found) => (found?.result === 'fail' && !found.blocked
      ? { ...found, result: 'unknown', blocked: `failed while it ran without ${item.withheld.join(', ')} (--without-env)` } : found)) : rows;
    // Harbor still grades a trial whose agent or harness raised, as after a
    // rate limit. What its verifier recorded, pass or fail, is no result of
    // the code: every check of that attempt is unknown.
    const completed = entry.status === 'completed';
    recorded.push(completed ? results : results.map(({ blocked: _blocked, ...found }) => ({ ...found, result: 'unknown',
      evidence: `Attempt ${entry.attempt} did not complete (${entry.reason}), so what its verifier recorded${RESULTS.includes(found?.result) ? ` (${found.result})` : ''} is no result of the code. ${found?.evidence ?? ''}`.trim() })));
    let reward = null;
    let rewards = null;
    const passed = (check) => results.find((found) => found?.id === check.id)?.result === 'pass';
    if (layout.steps.length) {
      // Each step's verifier writes its own reward, from the gating checks
      // it recorded: 0 for a step with none. Each is compared with the
      // gating checks at that step.
      rewards = {};
      for (const step of layout.steps) {
        const file = path.join(trial.directory, 'steps', step, 'verifier', 'reward.json');
        if (!existsSync(file)) continue;
        const value = rewardOf(file);
        rewards[step] = typeof value === 'number' ? value : null;
        reward = rewards[step];
        const own = helperGating.filter((check) => layout.at[check.id] === step);
        const expected = own.length && own.every(passed) ? 1 : 0;
        if (value !== expected) {
          warnings.add(`${item.id}: the verifier of step ${step} wrote reward ${value}, but the gating results at that step give ${expected}. Check that steps/${step}/tests/test.sh uses gate and note as checks.json declares for the checks at ${step}.`);
        }
      }
    } else {
      const rewardFile = verifiers.map((directory) => path.join(directory, 'reward.json')).filter(existsSync).pop();
      if (rewardFile) {
        const value = rewardOf(rewardFile);
        reward = typeof value === 'number' ? value : null;
        const expected = helperGating.every(passed) ? 1 : 0;
        if (value !== expected) {
          warnings.add(`${item.id}: the verifier wrote reward ${value}, but its gating results give ${expected}. Check that tests/test.sh uses gate and note as checks.json declares.`);
        }
      }
    }
    const usage = trialUsage(outcome, target, trial.directory, modelUsage && !call.proof && completed && !layout.steps.length);
    const graded = Object.fromEntries(checks.map((check) => {
      const value = results.find((found) => found?.id === check.id)?.result;
      return [check.id, RESULTS.includes(value) ? value : 'unknown'];
    }));
    // The checks an outside service blocked in an attempt that completed,
    // each with its cause; their results read unknown.
    const blocked = Object.fromEntries(checks.flatMap((check) => {
      const cause = results.find((found) => found?.id === check.id)?.blocked;
      return completed && cause ? [[check.id, cause]] : [];
    }));
    // An attempt that did not complete keeps what its verifier recorded as
    // graded, for its logs; its results are unknown.
    return { ...entry, results: completed ? graded : unknown(), ...(!completed && results.length ? { graded } : {}),
      ...(Object.keys(blocked).length ? { blocked } : {}),
      reward, ...(rewards ? { rewards } : {}), started_at: outcome.started_at ?? null, finished_at: outcome.finished_at ?? null,
      ...(usage ? { usage } : {}) };
  });
  for (const entry of entries) {
    if (!call.connectedBrowser && recording && !entry.trial) {
      const folders = [path.join(logs, 'attempt-' + entry.attempt)];
      // A local interrupted call can leave a finalized movie without a result.
      if (attempts === 1 && existsSync(job)) {
        for (const child of readdirSync(job, { withFileTypes: true })) {
          if (child.isDirectory()) folders.push(...movieFolders(path.join(job, child.name)));
        }
      }
      Object.assign(entry, desktopCapture(target, folders));
    }
    if (entry.status !== 'completed' && entry.desktop_recording) entry.desktop_recording_status = 'diagnostic';
    if (entry.desktop_recording_error) warnings.add(`${item.id} attempt ${entry.attempt}: ${entry.desktop_recording_error}`);
    if (entry.desktop_metadata?.black_display) warnings.add(`${item.id} attempt ${entry.attempt}: the recorded display stayed black. Verify that a headed application used DISPLAY.`);
  }
  // Compare independent trials in this one job. Never mix baselines, partial
  // runs or prior logs. No new candidate invocation is scheduled here.
  const cross = checks.filter(acrossAttempts);
  if (cross.length) {
    const complete = attempts >= 2 && entries.length === attempts && execution.status === 'completed'
      && entries.every((entry) => entry.status === 'completed');
    const reports = complete ? trials.map(({ directory }) => verifierResults(directory, layout, recordedNearMisses).results) : [];
    for (const check of cross) {
      const rows = recorded.map((results) => results.find((row) => row?.id === check.id));
      const samples = reports.map((report) => report.find((row) => row.id === check.id));
      const comparable = rows.every((row) => row?.result === 'unknown' && !row.blocked);
      const verdict = compareAttempts(check, comparable ? samples : []);
      for (const [i, row] of rows.entries()) {
        if (!row || row.blocked || row.result === 'fail') continue;
        if (verdict.result === 'unknown' && row.result === 'unknown' && !samples[i]?.stability) continue;
        (entries[i].comparisons ??= {})[check.id] = { observed: row.result, result: verdict.result };
        Object.assign(row, verdict);
        entries[i].results[check.id] = verdict.result;
      }
    }
  }
  writeJSON(path.join(target, 'attempts.json'), { schema_version: '1.0', case: item.id, planned: attempts, attempts: entries });
  if (recorded.some((results) => results.length)) {
    const combined = combine(checks, recorded);
    writeJSON(path.join(target, 'check-results.json'), { results: combined });
    const gating = checks.filter((check) => check.role === 'gating');
    writeJSON(path.join(target, 'reward.json'), { reward: gating.every((check) => combined.find((entry) => entry.id === check.id).result === 'pass') ? 1 : 0 });
  }
  const results = readResults(target, checks);
  const count = (value) => results.filter((entry) => entry.role === 'gating' && entry.result === value).length;
  const flaky = results.filter((entry) => entry.flaky).map((entry) => entry.id);
  if (flaky.length) warnings.add(`${item.id}: ${flaky.join(', ')} passed in some attempts and failed in others.`);
  const blocked = blockedOf(results);
  if (blocked.length) {
    warnings.add(`${item.id}: an outside service blocked ${blocked.map((entry) => `${entry.check} (${entry.cause})`).join(', ')}. A blocked check is unknown: no evidence, not a failure of the code. Fix the access (a credential, an account, the user's allowance), not the code.`);
  }
  // Its minutes are those of its attempts.
  const usage = usageOf(unaccountedAttempts(entries, call.checkpoint));
  // A complete video can show a sign-in page or a network error. Even
  // incidental live pages without a Spec marker need independent review.
  for (const origin of new Set(liveBrowserNeeds(item.journey_case).map((need) => need.origin))) {
    pendingManual.push({ then: `Verify that the recording shows the required content and actions on ${origin}.`,
      reason: 'A live page can return a login screen or access error.' });
  }
  return { id: item.id, execution, results, pendingManual, counts: readCounts(target, checks, attempts), attempts: entries, warnings: [...warnings], usage,
    summary: { id: item.id, execution, gating: { pass: count('pass'), fail: count('fail'), unknown: count('unknown') }, usage, ...(blocked.length ? { blocked } : {}) } };
}

// The checks of one package an outside service blocked, from its results:
// [{ check, role, cause, attempts? }].
export const blockedOf = (results) => (results ?? []).filter((entry) => entry?.blocked).map((entry) => ({
  check: entry.id, role: entry.role, cause: entry.blocked, ...(entry.blocked_attempts ? { attempts: entry.blocked_attempts } : {}),
}));

// Observations returned with --result. Only this invocation's completed
// evidence determines the business checks; the run's comparison and its
// acceptance status are reported separately by the ordinary run summary.
function caseResult(directory, outcome) {
  const { gating } = outcome.summary;
  let verdict = 'unknown';
  if (gating.fail > 0) verdict = 'fail';
  else if (outcome.execution.status === 'completed' && gating.pass > 0 && gating.unknown === 0) verdict = 'pass';
  const pending = outcome.pendingManual ?? [];
  if (verdict === 'pass' && outcome.attempts.some((a) => a.interactions?.some((row) => row.observation !== 'matched'))) {
    verdict = 'unknown';
  }
  return { ...outcome.summary, business_verdict: verdict === 'pass' && pending.length ? 'unknown' : verdict,
    ...(pending.length ? { pending_manual: pending } : {}), checks: outcome.results,
    trials: outcome.attempts.map(({ attempt, trial, status, reason, results, blocked, reward, rewards,
      desktop_recording, desktop_recording_status, desktop_metadata, desktop_recording_error, interactions, manual_reply_evidence }) => ({
      ...(interactions ? { interactions } : {}),
      ...(manual_reply_evidence ? { manual_reply_evidence: manual_reply_evidence.map(({ file, digest }) => ({
        file: path.join(directory, outcome.id, file), digest,
      })) } : {}),
      attempt, status, ...(reason ? { reason } : {}), results, ...(blocked ? { blocked } : {}), reward, ...(rewards ? { rewards } : {}),
      ...(desktop_recording ? { desktop_recording: path.join(directory, outcome.id, desktop_recording) } : {}),
      ...(desktop_recording_status ? { desktop_recording_status } : {}),
      ...(desktop_metadata ? { desktop_metadata } : {}),
      ...(desktop_recording_error ? { desktop_recording_error } : {}),
      trial_result: trial ? path.join(directory, outcome.id, trial, 'result.json') : null,
    })) };
}

// Whether a package's gating checks failed in an attempt that completed: a
// failure of the code, not of an agent or harness that stopped.
const failedValidly = (outcome, checks) => {
  const gating = checks.filter((check) => check.role === 'gating').map((check) => check.id);
  return (outcome.attempts ?? []).some((attempt) => attempt.status === 'completed' && gating.some((id) => attempt.results?.[id] === 'fail'));
};

// When each file was last written, by its size, modification time and inode,
// or null for a file that is not there: a file written and put back keeps its
// content, not this.
const stampsOf = (directory, files) => Object.fromEntries(files.map((file) => {
  let stat = null;
  try { stat = statSync(path.join(directory, file), { bigint: true, throwIfNoEntry: false }) ?? null; } catch { /* unreadable: null */ }
  return [file, stat ? `${stat.size}:${stat.mtimeNs}:${stat.ino}` : null];
}));
const restamped = (before, directory) => {
  const after = stampsOf(directory, Object.keys(before));
  return Object.keys(before).filter((file) => before[file] !== after[file]);
};

// What a run executes, as it was at the run's start: the application code
// (snapshot), each eval package and the kit (evalStart). The function it
// returns reads them again, by content and by when each file was last
// written, and says what differs since the start: { code: true or false,
// packages: { id: [file] }, kit: [file] }. A package added or removed is
// named by a NUL and 'added' or 'removed'. For a baseline on the rebuilt
// start code (rebuilt, from rebuildStart), the code is that folder, whose
// files are watched by when each was last written: the working directory may
// change meanwhile, and no run builds from it.
function watchRun(repo, name, snapshot, evalStart, rebuilt = null) {
  const root = eddDirectory(repo, name);
  const kit = kitDirectory(repo);
  const codeRoot = rebuilt?.tree ?? repo;
  let codeFiles = rebuilt?.files ?? [];
  if (!rebuilt) {
    const listed = spawnSync('git', ['-C', repo, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const tracked = listed.status === 0 ? listed.stdout.split('\0') : [];
    codeFiles = [...new Set([...tracked, ...(snapshot.changed_files ?? [])])].filter((file) => file && !isGenerated(file));
  }
  const code = stampsOf(codeRoot, codeFiles);
  const packages = Object.fromEntries(Object.entries(evalStart.packages).map(([id, files]) => [id, stampsOf(path.join(root, 'evals', id), Object.keys(files))]));
  const kitFiles = stampsOf(kit, Object.keys(evalStart.kit));
  return () => {
    const now = evalSnapshot(repo, name);
    const changed = evalFilesChanged(evalStart, now);
    const byPackage = {};
    for (const id of new Set([...Object.keys(packages), ...Object.keys(changed.packages)])) {
      const content = changed.packages[id];
      const files = [...new Set([...(typeof content === 'string' ? [`\0${content}`] : content ?? []),
        ...(packages[id] && typeof content !== 'string' ? restamped(packages[id], path.join(root, 'evals', id)) : [])])].sort();
      if (files.length) byPackage[id] = files;
    }
    return {
      code: restamped(code, codeRoot).length > 0 || (!rebuilt && sameCode(snapshot, codeSnapshot(repo).snapshot, repo) === false),
      packages: byPackage,
      kit: [...new Set([...changed.kit, ...restamped(kitFiles, kit)])].sort(),
    };
  };
}

function expectations(file, cases) {
  if (!file) return [];
  const declared = JSON.parse(readFileSync(file, 'utf8'));
  const known = new Set(cases.flatMap((item) => item.checks.map((check) => `${item.id}\n${check.id}`)));
  if (!Array.isArray(declared) || declared.some((entry) => !known.has(`${entry?.case}\n${entry?.check}`)
    || !['pass', 'fail', 'any'].includes(entry.expected) || typeof entry.reason !== 'string' || !entry.reason.trim())) {
    throw new Error('--expect needs a JSON array of {case, check, expected (pass, fail or any), reason} naming declared checks.');
  }
  return declared.map(({ case: id, check, expected, reason }) => ({ case: id, check, expected, reason: reason.trim() }));
}

// The base records of a Spec export a loop can rest on: full ones whose
// record is there, oldest first. A partial base record (--baseline --case)
// and a trial never are.
const fullBaseRecords = (runs, spec) => runs.filter((run) => run.side === 'base' && run.spec_snapshot?.sha256 === spec && usableRun(run) && (run.scope ?? 'full') === 'full');

// The baseline recorded for the current Spec export, if any: the latest full
// base record, when it ran or records that nothing could run. A later attempt
// that could not execute hides an earlier one: record the baseline again.
// Read-only.
export function recordedBaseline(repo, name, spec) {
  const base = fullBaseRecords(readRuns(path.join(eddDirectory(repo, name), 'runs')), spec).pop() ?? null;
  return base && (base.is_baseline || base.execution_status === 'not_run') ? base : null;
}

// The latest full base record of a Spec export that is a baseline, or records
// that nothing could run, whatever came after it, and the later full base
// attempts that are not, for a comparison outside a loop. { base, later }.
export function latestValidBaseline(runs, spec) {
  const records = fullBaseRecords(runs, spec);
  const valid = records.filter((run) => run.is_baseline || run.execution_status === 'not_run');
  const base = valid.at(-1) ?? null;
  return { base, later: base ? records.slice(records.indexOf(base) + 1) : records };
}

// The key of a line's proof in what lineProofs returns.
export const proofKey = (row) => reviewLineKey(row);

// What proves, for each line a program checks, that its checks can fail:
// { sources, baseline, counterexamples, missing } by proofKey. sources lists
// what holds, in this order:
// - baseline_failure: every gating check of the line failed, with evidence,
//   in an attempt that completed at the baseline base, a full base record
//   that ran the package as head holds it (samePackage), the package of the
//   run that is accepted; every base record of this Spec export expected that
//   check to fail, so the expectation was written before any baseline; and no
//   run on the baseline's code, of any kind, saw the check pass, so the
//   failure is no draw of a check that also passes there. A new project's
//   baseline runs on an entry with no behavior, so it proves nothing there.
//   A check bound to several lines, as a then_group check is, proves none of
//   them by failing: each line needs a counterexample that breaks it alone.
//   A line a code test checks is proved by its failure like any other.
// - counterexample: a reviewer's counterexample of the line that the last
//   `eval check` of the package as it is proved (counterexamples names them);
//   for a line a code test checks, only a code patch counts.
// - near_miss: every gating check of the line has a rule (near_miss on the
//   line's row) and is bound to it alone, and the last `eval check` of the
//   package as it is proved generated near misses of each one that had to
//   fail and failed, from the evidence of fixtures it proved.
// Trials are never a source. missing says why each source does not hold,
// when none does. head defaults to the packages as eval validate lists them.
// A line the user judges needs no proof. When a judge check judges it, its
// proof is here too, with judge: true and the judge checks in place of the
// gating ones: it counts only once the user made that check gating
// (judge_gating), and then that line is held like any gating line. Its
// counterexample is a reviewer's fixture whose then names the line, that
// expects fail for those judge checks and pass or unknown for every gating
// check of the package. Read-only.
export function lineProofs(repo, name, evals, { base = null, head = null } = {}) {
  const root = eddDirectory(repo, name);
  const runsDirectory = path.join(root, 'runs');
  const fresh = requireProject(repo).mode === 'new';
  const holder = head ?? casesDigests(evals.cases);
  const now = new Map(evals.cases.map((item) => [item.id, item]));
  const all = readRuns(runsDirectory);
  const bases = all.filter((run) => run.spec_snapshot?.sha256 === evals.spec && run.side === 'base');
  const baseCode = base && usableRun(base) ? codeIdentity(base.code_snapshot, repo) : null;
  // Every pass on the baseline's code, from runs of any kind.
  const passes = baseCode ? sameCodeResults(repo, runsDirectory, evals.spec, all).filter((entry) => entry.result === 'pass' && entry.code === baseCode) : [];
  // How many lines of a package each gating check is bound to.
  const boundTo = new Map();
  for (const row of (evals.then_lines ?? []).filter((entry) => entry.status === 'gating')) {
    for (const entry of row.gating ?? []) boundTo.set(`${row.case}\n${entry.check}`, (boundTo.get(`${row.case}\n${entry.check}`) ?? 0) + 1);
  }
  const records = new Map();
  const recordOf = (id) => {
    if (!records.has(id)) records.set(id, readCheckRecord(repo, name, id));
    return records.get(id);
  };
  const read = (file) => { try { return readJSON(file); } catch { return null; } };
  // A line of scenario.manual that a judge check judges.
  const judgedLine = (row) => row.status === 'manual' && Array.isArray(row.judges) && row.judges.some((entry) => typeof entry?.check === 'string');
  const proofs = new Map();
  for (const row of (evals.then_lines ?? []).filter((entry) => entry.status === 'gating' || judgedLine(entry))) {
    const judge = judgedLine(row);
    const checks = judge ? row.judges.map((entry) => entry.check).filter((check) => typeof check === 'string') : (row.gating ?? []).map((entry) => entry.check);
    // Checks bound to several lines: a then_group check, or one counted on
    // more than one line.
    const grouped = judge ? [] : checks.filter((check) => (boundTo.get(`${row.case}\n${check}`) ?? 0) > 1
      || (row.gating ?? []).some((entry) => entry.check === check && entry.group));
    if (!judge && row.grouped === true && !grouped.length) grouped.push(...checks);
    const codeLine = !judge && (row.code_test === true || (row.gating ?? []).some((entry) => entry.kind === CODE_KIND));
    const missing = [];
    // The real failure before the change.
    let failed = false;
    if (fresh) missing.push('this is a new project, whose baseline runs on code with no behavior yet');
    else if (!base) missing.push('no baseline is recorded for this Spec export');
    else if (!usableRun(base) || isTrial(base) || base.side !== 'base') missing.push(`${base.run_id} is no base record whose results can be read`);
    else if ((base.scope ?? 'full') !== 'full') missing.push(`the base record ${base.run_id} is partial`);
    else if (!base.is_baseline) missing.push(`the baseline ${base.run_id} records that nothing could run`);
    else if (!(base.cases ?? []).some((entry) => entry.id === row.case)) missing.push(`the baseline ${base.run_id} did not run ${row.case}`);
    else if (!samePackage(digestsAt(base, row.case), digestsAt(holder, row.case))) missing.push(`the baseline ${base.run_id} ran another version of ${row.case}`);
    else if (grouped.length) missing.push(`${grouped.join(', ')} ${grouped.length === 1 ? 'is' : 'are'} bound to several lines, so a failure shows no one line can fail`);
    else {
      const folder = path.join(runsDirectory, base.run_id, row.case);
      const attempts = read(path.join(folder, 'attempts.json'))?.attempts;
      const results = read(path.join(folder, 'check-results.json'))?.results;
      for (const check of checks) {
        const expected = (base.baseline_expectations ?? []).find((entry) => entry.case === row.case && entry.check === check)?.expected ?? 'any';
        const earlier = bases.find((run) => run.run_id !== base.run_id && Array.isArray(run.baseline_expectations) && run.baseline_expectations.some((entry) => entry.case === row.case && entry.check === check
          && (entry.expected ?? 'any') !== 'fail'));
        const passed = passes.find((entry) => entry.case === row.case && entry.check === check);
        const evidence = (Array.isArray(results) ? results : []).find((entry) => entry?.id === check);
        if (expected !== 'fail') missing.push(`the baseline ${base.run_id} expected ${check} to ${expected}, not fail`);
        else if (earlier) missing.push(`the base record ${earlier.run_id} expected ${check} to ${(earlier.baseline_expectations.find((entry) => entry.case === row.case && entry.check === check).expected) ?? 'any'}, so fail was not written before every baseline`);
        else if (passed) missing.push(`${check} passed on the baseline's code in ${passed.run_id === base.run_id ? `an attempt of the baseline ${base.run_id}` : `${passed.run_id}${passed.side === 'trial' ? ' (a trial)' : ''}`}`);
        else if (!(Array.isArray(attempts) ? attempts : []).some((attempt) => attempt?.status === 'completed' && attempt.results?.[check] === 'fail')) {
          missing.push(`${check} did not fail in an attempt that completed at the baseline ${base.run_id} (it got ${evidence?.result ?? 'no result'})`);
        } else if (evidence?.result !== 'fail' || typeof evidence.evidence !== 'string' || !evidence.evidence.trim() || evidence.evidence === 'No result was recorded for this check.') {
          missing.push(`${check} failed at the baseline ${base.run_id} without evidence`);
        }
      }
      failed = !missing.length;
    }
    // A reviewer's counterexample the last eval check proved.
    const item = now.get(row.case);
    const last = recordOf(row.case);
    // An edit to the adapter alone keeps the proof (fixturesProvedFor); so
    // does a fixture added since, which is proved on its own.
    const current = Boolean(last && item) && (fixturesProvedFor(last, item) || Boolean(item.probe_digest));
    let declaredFixtures = [];
    let declaredChecks = [];
    try {
      const declared = readJSON(path.join(root, 'evals', row.case, 'tests/checks.json'));
      declaredFixtures = Array.isArray(declared?.fixtures) ? declared.fixtures : [];
      declaredChecks = Array.isArray(declared?.checks) ? declared.checks : [];
    } catch { /* none */ }
    // eval validate lists the counterexamples of a line a gating check
    // verifies; those of a judged line are read from the fixtures here.
    const judgeCounterexamples = () => {
      // Every gating check of the package passes or cannot tell; a code test
      // it leaves out rests on the code, not on the script.
      const own = new Set(checks);
      const others = declaredChecks.filter((check) => check?.role === 'gating' && typeof check.id === 'string' && !own.has(check.id));
      return declaredFixtures.filter((fixture) => ['review', 'self-review'].includes(fixture?.origin) && typeof fixture.then === 'string'
        && thenKey(fixture.then) === thenKey(row.then) && isObject(fixture.expect) && checks.every((check) => fixture.expect[check] === 'fail')
        && others.every((check) => (check.kind === CODE_KIND && fixture.expect[check.id] === undefined) || ['pass', 'unknown'].includes(fixture.expect[check.id])))
        .map((fixture) => fixture.name);
    };
    const written = judge ? judgeCounterexamples()
      : (row.counterexamples ?? []).filter((entry) => !codeLine || entry.code_patch === true).map((entry) => entry.fixture);
    const ownDigest = (fixture) => {
      const found = (Array.isArray(declaredFixtures) ? declaredFixtures : []).find((entry) => entry?.name === fixture);
      return found ? fixtureDigest(path.join(root, 'evals', row.case), found) : null;
    };
    const provedFixture = (fixture) => (last?.fixtures ?? []).some((entry) => entry?.name === fixture && entry.ok === true
      && (fixturesProvedFor(last, item) || (Boolean(entry.package_digest) && entry.package_digest === item?.probe_digest
        && Boolean(entry.fixture_digest) && entry.fixture_digest === ownDigest(fixture))));
    const proved = written.filter((fixture) => current && provedFixture(fixture));
    if (!written.length) {
      missing.push(`no reviewer counterexample fails only this line${codeLine ? ' as a code patch its code tests fail on' : judge ? `, naming it in its then and expecting fail for ${checks.join(', ')}` : ''}`);
    } else if (!proved.length) missing.push(`${written.join(', ')} ${written.length === 1 ? 'is' : 'are'} not proved by the last \`eval check\` of ${row.case} as it is`);
    // The near misses of each check of the line, from the fixtures proved.
    const nearMisses = (check) => (current ? (last?.fixtures ?? []).filter((entry) => provedFixture(entry?.name)) : [])
      .reduce((sum, entry) => sum + (entry.near_misses?.[check]?.proved ?? 0), 0);
    const unmissed = !judge && row.near_miss === true && !grouped.length ? checks.filter((check) => !nearMisses(check)) : null;
    if (unmissed?.length) missing.push(`the last \`eval check\` of ${row.case} as it is proved no generated near miss of ${unmissed.join(', ')}`);
    const sources = [...(failed ? ['baseline_failure'] : []), ...(proved.length ? ['counterexample'] : []), ...(unmissed && !unmissed.length ? ['near_miss'] : [])];
    proofs.set(proofKey(row), { sources, baseline: failed ? base.run_id : null, counterexamples: proved, ...(grouped.length ? { group_checks: grouped } : {}),
      ...(judge ? { judge: true, judge_checks: checks } : {}), ...(sources.length ? {} : { missing }) });
  }
  return proofs;
}

// How to get back to the code a loop started from, for a message.
export function restoreHint(name, loop, pinned) {
  const start = loop.start_code ?? {};
  const head = start.commit ?? loop.base_commit;
  const commit = head ? `commit ${head}` : 'no commit';
  const patch = start.patch ? `.genesis/edd/${name}/${start.patch}`
    : pinned?.code_snapshot?.patch && sameCode(pinned.code_snapshot, start) ? `.genesis/edd/${name}/runs/${pinned.run_id}/code.patch` : null;
  return patch ? `${commit} plus \`git apply\` ${patch}` : commit;
}

// The run a loop pinned as its baseline, or the gap that says it is gone.
export function pinnedBase(repo, name, loop) {
  const run = readRuns(path.join(eddDirectory(repo, name), 'runs')).find((entry) => entry.run_id === loop.baseline && (entry.side === 'base' || (loop.repair_from === entry.run_id && parallelDisposition(entry) === 'repair')) && usableRun(entry)) ?? null;
  return { run, gap: run ? null : { code: 'loop_baseline_missing', kind: 'artifact', owner: 'agent', layer: 'baseline', run: loop.baseline,
    start_code: restoreHint(name, loop, null),
    message: `The loop for this Spec compares every run with ${loop.baseline}, whose record is no longer in runs/, so the loop has ended (baseline_missing). A new loop needs a baseline on the loop's start code (${restoreHint(name, loop, null)}), which \`run start --baseline --at-start\` rebuilds outside the project, and the user's consent.` } };
}

// The implementation loop of this change, when it was started for this Spec.
// While it runs, its baseline is the one every head run is compared with.
export function activeLoop(repo, name, spec) {
  const file = path.join(eddDirectory(repo, name), 'loop.json');
  if (!spec || !existsSync(file)) return null;
  try {
    const loop = readJSON(file);
    return loop?.spec === spec ? loop : null;
  } catch { return null; }
}

// Whether a head run is one of a loop's: of its Spec export, from its start,
// and made while it was the loop of loop.json. Every head run records the
// loop it was made in (loop, null outside a loop), so a run made while
// loop.json was away is no run of any loop. A run recorded before runs named
// their loop is placed by its Spec and start time. A trial is never one, nor
// is a run whose record is lost or that never finished: loopTrials and
// loopLostRuns list those of a loop.
export const ofLoop = (run, loop) => run.side === 'head' && usableRun(run) && run.spec_snapshot?.sha256 === loop.spec && run.started_at >= loop.started_at
  && (run.loop === undefined || run.loop?.started_at === loop.started_at);

// The user's acceptance accepted.json records for this change, committed
// with it, or null when there is none or it cannot be read. Read-only.
export function acceptedRecord(repo, name) {
  const file = path.join(eddDirectory(repo, name), 'accepted.json');
  if (!existsSync(file)) return null;
  try { return readJSON(file); } catch { return null; }
}

// The gap code_holds_accepted_change when the code in the working directory
// is the code the user accepted for this Spec export, as accepted.json
// records it (an earlier acceptance of the export kept under earlier
// included), and not also the start code of that loop, or null. Read-only.
export function acceptedHolding(repo, name, spec) {
  const record = acceptedRecord(repo, name);
  if (!record || !spec) return null;
  const acceptances = [record, ...(Array.isArray(record.earlier) ? record.earlier : [])].filter((entry) => entry?.spec?.sha256 === spec);
  if (!acceptances.length) return null;
  const now = codeIdentity(codeSnapshot(repo).snapshot, repo);
  const held = now ? acceptances.find((entry) => codeIdentity(acceptedSnapshot(entry), repo) === now) : null;
  if (!held) return null;
  const start = held.start_code ?? null;
  // A change accepted with no code change leaves the start code in place, and
  // a base record on it describes the code before the change.
  if (start?.digest === now) return null;
  // The patch is not committed, so a fresh clone does not hold it.
  const kept = Array.isArray(start?.uncommitted_files) && start.uncommitted_files.length ? `; it held ${start.uncommitted_files.join(', ')}` : '';
  const patch = start?.patch ? ` plus ${start.patch}${existsSync(path.join(repo, start.patch)) ? '' : `, which is not in this working directory${kept}`}` : '';
  const where = start?.commit ? `commit ${start.commit.slice(0, 7)}${patch}` : 'the commit its first loop started on';
  return { code: 'code_holds_accepted_change', kind: 'artifact', owner: 'agent', layer: 'baseline', run: held.run_id ?? null, code_digest: now,
    path: `.genesis/edd/${name}/accepted.json`, start_code: start,
    message: `This code holds the change the user accepted for this Spec export: its content digest is the one .genesis/edd/${name}/accepted.json records for run ${held.run_id ?? 'unknown'}. A base record on it would describe the change, not the code before it. A baseline for this change runs on its start code, ${where}.` };
}

// Whether the user accepted a run of this loop: accepted.json belongs to it.
// Read-only.
export function loopAccepted(repo, name, loop) {
  const record = loop ? acceptedRecord(repo, name) : null;
  if (!record) return false;
  const runs = readRuns(path.join(eddDirectory(repo, name), 'runs')).filter((run) => ofLoop(run, loop) && (run.scope ?? 'full') === 'full');
  return acceptedIn(record, loop, runs);
}

// The loop the latest head run of this change was made in, as that run
// recorded it, for when loop.json is missing or cannot be read: runs/ keeps
// what every base record and new loop must hold to, the loop's start code and
// baseline. The run index keeps it too for a run whose folder is gone. Its
// budget and the loops before it were only in loop.json. Null when no head
// run names a loop.
export function recordedLoop(repo, name) {
  const named = readRuns(path.join(eddDirectory(repo, name), 'runs')).filter((run) => ['head', 'trial'].includes(run.side) && run.loop?.started_at && run.loop.start_code);
  const latest = named.sort((a, b) => a.loop.started_at.localeCompare(b.loop.started_at) || String(a.started_at).localeCompare(String(b.started_at))).at(-1);
  if (!latest) return null;
  const runs = named.filter((run) => run.loop.started_at === latest.loop.started_at).map((run) => run.run_id);
  return { change: name, started_at: latest.loop.started_at, spec: latest.spec_snapshot?.sha256 ?? null, baseline: latest.loop.baseline ?? latest.base_run ?? null,
    base_commit: latest.loop.start_code.commit ?? null, start_code: latest.loop.start_code, recovered_from: runs };
}

// What a message adds when the loop it names is known from its head runs
// only, as recordedLoop reads it: nothing otherwise.
export const recoveredText = (loop) => (loop?.recovered_from
  ? ` loop.json is missing or cannot be read, so this comes from the head runs of the loop that started at ${loop.started_at} (${loop.recovered_from.join(', ')}); loop.json alone kept that loop's budget and the loops before it, and it is not in Git.` : '');

// The loop record a loop.json holds, or, when it is missing or cannot be
// read, the loop the head runs in runs/ name (recordedLoop). Null without
// either.
export function loopRecordOf(repo, name) {
  const file = path.join(eddDirectory(repo, name), 'loop.json');
  if (existsSync(file)) {
    try {
      const loop = readJSON(file);
      if (loop && typeof loop === 'object') return loop;
    } catch { /* read from runs/ below */ }
  }
  return recordedLoop(repo, name);
}

// The starting code a loop keeps, as loop.json records it. A loop.json
// written before it recorded one started where its baseline ran, when one
// ran; otherwise null.
export function loopStartCode(repo, name, loop) {
  if (!loop) return null;
  if (loop.start_code) return loop.start_code;
  const pinned = readRuns(path.join(eddDirectory(repo, name), 'runs')).filter(usableRun).find((run) => run.run_id === loop.baseline) ?? null;
  return pinned?.is_baseline ? startCode(loop.base_commit ?? null, pinned.code_snapshot, repo) : null;
}

// Whether the user abandoned this change after a time: the latest
// change_abandon decision is not older than at.
const abandonedSince = (repo, name, at) => {
  const abandoned = latestDecision(eddDirectory(repo, name), 'change_abandon');
  return Boolean(abandoned) && Date.parse(abandoned.at) >= Date.parse(at);
};

// The start code every base record and every new loop of this change keeps:
// the start code of the loop in loop.json, whatever Spec export it ran for,
// until the user accepted that loop or abandoned the change after it started
// (change_abandon). A new loop copies it, so loop.json holds the start code
// of the change's first loop not yet accepted. Without a readable loop.json,
// the loop its head runs name keeps the pin. { loop, start }, or null once
// that loop is accepted, the change abandoned, or when no loop kept a start
// code.
export function pinnedStart(repo, name) {
  const loop = loopRecordOf(repo, name);
  if (!loop || loopAccepted(repo, name, loop)) return null;
  if (loop.started_at && abandonedSince(repo, name, loop.started_at)) return null;
  const start = loopStartCode(repo, name, loop);
  return start?.digest ? { loop, start } : null;
}

// Whether head runs of this change, and trials of its application code, are
// refused: its latest loop, whatever Spec export it ran for, ended or
// stopped without an acceptance of the user that still covers it, no loop
// started after it, and the user did not abandon the change since it
// started. A loop whose loop.json is gone, known from its runs or the run
// index, counts as ended. A new Spec export does not lift the lock. Null, or
// { code: change_locked, kind, layer: loop, owner: user, loop: { started_at,
// spec }, reason, ended_at, acceptance?, message, unlocks }. acceptance names
// the run the user accepted when that acceptance no longer covers the loop.
// spec is the current export, when the caller knows it. Read-only.
export function changeLock(repo, name, { spec } = {}) {
  let status = null;
  try { status = loopStatus(repo, name); } catch { /* read the records below */ }
  // A loop that ended only on its budget also goes on once the user revises
  // its budget.
  const locked = (loop, reason, endedAt, acceptance = null) => ({ code: 'change_locked', kind: 'business', layer: 'loop', owner: 'user',
    loop: { started_at: loop.started_at ?? null, spec: loop.spec ?? null }, reason: reason ?? null, ended_at: endedAt ?? null,
    ...(acceptance ? { acceptance: { run_id: acceptance.run_id ?? null, by: acceptance.by ?? null, ref: acceptance.ref ?? null, at: acceptance.at ?? null, outdated: true } } : {}),
    unlocks: ['a new loop the user agreed to (loop start --by --ref)',
      ...(reason === 'stop_budget' ? ['a revised budget the user gives this loop, which ended only on its budget (loop budget --by --ref)'] : []),
      'the user abandoning the change (change abandon --by --ref)'],
    message: `The latest loop of this change, started at ${loop.started_at ?? 'an unknown time'}, ended${reason ? ` (${reason})` : ''}${endedAt ? ` at ${endedAt}` : ''}${acceptance
      ? `. The user accepted run ${acceptance.run_id ?? 'unknown'} of it${acceptance.by ? ` (${acceptance.by}${acceptance.ref ? `, ${acceptance.ref}` : ''})` : ''}, and that acceptance no longer covers the loop`
      : ' without the user\'s acceptance'}. Until a new loop starts with the user's consent,${reason === 'stop_budget' ? ' the user revises the budget of this loop, which ended only on its budget (`loop budget`),' : ''} or the user abandons the change, \`run start\` refuses head runs and trials of the application code of this change, whatever Spec export they are for. Base records and trials on the start code (--at-start) are not refused.` });
  if (status?.loop) {
    const loop = { ...status.loop, spec: status.loop.spec ?? status.spec ?? null };
    if (status.accepted === true || (status.accepted && typeof status.accepted === 'object')) return null;
    let phase = null;
    try { phase = loopPhase(status); } catch { /* read ended below */ }
    const ended = status.ended ?? null;
    if (phase !== 'ended' && !ended) return null;
    if (loop.started_at && abandonedSince(repo, name, loop.started_at)) return null;
    // An acceptance that no longer covers the loop, once it ended, is named
    // with the lock.
    const outdated = status.acceptance && status.acceptance.holds !== true ? status.acceptance : null;
    return locked(loop, ended?.reason ?? ended?.code ?? status.situation?.reason ?? null, ended?.at ?? null, outdated);
  }
  const record = loopRecordOf(repo, name);
  if (!record?.started_at) return null;
  if (loopAccepted(repo, name, record)) return null;
  if (abandonedSince(repo, name, record.started_at)) return null;
  // loop.json is there and of the current export, but its status could not be
  // read: run start reads that loop's own status.
  if (!record.recovered_from) {
    let current = spec;
    if (current === undefined) {
      try { current = validateEval(repo, name).spec; } catch { current = null; }
    }
    if (current && record.spec === current) return null;
    if (record.ended_at || record.ended) return locked(record, record.ended?.reason ?? 'ended', record.ended_at ?? record.ended?.at ?? null);
    return locked(record, 'spec_exported_again', null);
  }
  return locked(record, 'loop_record_missing', null);
}

// The probe of a package: one run through Harbor with its nop agent, which does
// nothing, in the evaluated agent's place. Every gating check must come out
// unknown: a verifier that judges a result when nothing was done reads no
// evidence of the run, or makes its own, for example by starting the program.
// A code-level check runs the project's own tests against the application
// code, with no adapter, so it judges a result under the probe too: the rule
// does not apply to it. A judge check is diagnostic unless the user made it
// gating, and then it is held to the rule like any other.
// { run_digest, probe_digest, checked_at, agent, execution, results,
// unexpected, ok, usage }. probe_digest is the run digest without harness.json
// and the adapter modules, which the nop agent never runs.
function probeRecord(item, checks, outcome) {
  const got = Object.fromEntries(outcome.results.map((entry) => [entry.id, entry.result]));
  const unexpected = checks.filter((check) => check.role === 'gating' && check.kind !== CODE_KIND && got[check.id] !== 'unknown').map((check) => ({ check: check.id, result: got[check.id] }));
  return { run_digest: item.run_digest, probe_digest: item.probe_digest ?? null, checked_at: new Date().toISOString(), agent: 'nop', execution: outcome.execution,
    results: got, unexpected, ok: outcome.execution.status === 'completed' && !unexpected.length, usage: usageOf(outcome.attempts),
    ...(checks.some((check) => check.kind === CODE_KIND) ? { exempt: checks.filter((check) => check.kind === CODE_KIND).map((check) => check.id) } : {}) };
}

// Only local Harbor takes paths to the fixture scripts on this machine.
// The Cloud runner selects them inside the staged task by name and step.
function packageCall(item, target, options, proof) {
  if (options.backend === 'instabox') return proofCall(item, target, options, proof);
  if (proof.kind === 'package_fixture') {
    const folder = path.join(item.directory, 'tests/fixtures');
    options = { ...options, modules: [path.join(ROOT, 'src/harbor')], env: {
      GENESIS_EDD_FIXTURE: path.join(folder, `${proof.fixture}.sh`), GENESIS_EDD_FIXTURE_NAME: proof.fixture,
      GENESIS_EDD_FIXTURE_DIR: folder, ...(proof.steps.length ? { GENESIS_EDD_STEPS: JSON.stringify(proof.steps) } : {}) } };
  }
  return harborCall(harborCommand(), item, target, options);
}

const failedProof = (item, checks, reason) => ({ id: item.id, execution: { status: 'error', reason },
  results: checks.map((check) => ({ id: check.id, result: 'unknown' })), attempts: [] });

// Whether a fixture is a code-level counterexample: a patch to the
// application code that a code-level check must fail on, rather than a
// script that stands in for the evaluated agent. eval validate decides it and
// lists those fixtures of the package (code_patches); fixturePatch finds the
// patch.
const patchFixture = (item, fixture) => Array.isArray(item?.code_patches) && item.code_patches.includes(fixture?.name);

// A code-level counterexample: the patch applied to a copy of the application
// code as it is now, outside the project, with the current .genesis/edd/ and
// openspec/ over it; Harbor's nop agent in the evaluated agent's place; and
// the package's verifier run there, as it runs the project's own tests
// against that code. The project and its .git are not written. { call } for
// Harbor, or { outcome } when the code could not be patched. Register the
// copy before staging: even if staging throws, both copies must be removed.
function patchedSource(item, fixture, options, scratch) {
  const file = fixturePatch(item.directory, fixture);
  const copied = file ? copyCurrentCode(options.repo, scratch) : { error: `no patch of ${fixture.name} is under tests/fixtures/` };
  const applied = copied.error ? null : spawnSync('git', [...PATCH_CONFIG, 'apply', '--whitespace=nowarn', file],
    { cwd: copied.tree, encoding: 'utf8', env: { ...outsideGit(), GIT_CEILING_DIRECTORIES: scratch } });
  const reason = copied.error ? `the application code could not be copied: ${copied.error}` : applied.status !== 0 ? `the patch does not apply to the code as it is: ${saidBy(applied)}` : null;
  if (reason) return { reason };
  // The rebuilt tree has no .git. Include files added by the patch, not
  // the source list of the original checkout or the overlaid EDD records.
  const files = options.backend === 'instabox' ? listFiles(copied.tree).map((file) => path.relative(copied.tree, file)) : undefined;
  overlayCurrent(options.repo, copied.tree);
  return { tree: copied.tree, files };
}

function patchFixtureCall(item, checks, target, fixture, options, cleanup) {
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-fixture-')));
  cleanup.push(scratch);
  const { tree, files, reason } = patchedSource(item, fixture, options, scratch);
  if (reason) {
    mkdirSync(path.join(target, 'logs'), { recursive: true });
    return { outcome: failedProof(item, checks, reason) };
  }
  return { call: packageCall(item, target, { ...options, repo: tree, files }, { kind: 'package_patch', fixture: fixture.name }) };
}

// Proves each finished package's verifier before any real run: every fixture
// script takes the agent's place, then the verifier runs through Harbor exactly
// as it will in a run. In the light tier the probe runs too (probeRecord). A
// package is ready only while this record matches it: its fixtures by the
// proof digest, which covers every file but harness.json and the adapter
// modules at the kit's root, and its probe by the run digest. Each fixture is
// kept by its own digest and the package it ran against, so a fixture added
// or changed since, such as a reviewer's counterexample, runs alone, and the
// probe is not run again. Neither fixtures nor the probe run the adapter, so
// an edit to it alone keeps both proofs and runs nothing.
// Each package is checked and recorded by itself: a package that cannot be
// checked is listed with why, and the others go on. The Harbor calls of the
// fixtures and probes run up to --jobs at the same time, as a run's packages
// do. A package's digests and files are read again after its trials: a
// package, or a kit file it rests on (kitScope), changed meanwhile records no
// proof (package_changed_during_check), and its calls that have not begun by
// then are not made. A package whose shared verifier code
// differs from the kit's is refused (shared_code_mismatch). A package written
// against a Spec draft can be proved. A fixture that expects a check with a
// rule to pass holds only while every near miss checks.py generated from its
// evidence (nearmiss.json) got the result it expects; the record counts, for
// each such check, the near misses that had to fail and failed.
const COVERAGE_GAPS = ['integration_pending', 'scenario_uncovered', 'requirement_uncovered', 'then_uncovered', 'case_draft', 'cases_missing'];

export function checkEval(repo, name, options = {}) {
  const provider = options.env ?? changeEnvironment(repo, name) ?? 'docker';
  if (!['docker', 'instabox'].includes(provider)) throw new Error('eval check --env must be docker or instabox.');
  const hosted = provider === 'instabox';
  const preview = options.planUpload === true;
  const scoped = options.approvedPlan !== undefined;
  if ((options.seedRepairs !== undefined || options.repairOf !== undefined) && !(preview || scoped)) throw cloudBlocked('upload_plan_required');
  if ((preview || scoped) && !hosted) throw new Error('Upload plans require --env cloud.');
  if (preview && (scoped || options.authorizeUpload)) throw new Error('An upload preview cannot authorize execution.');
  if (hosted && !preview && options.authorizeUpload !== true) throw cloudBlocked('upload_not_authorized');
  if (!hosted && options.authorizeUpload) throw new Error('--authorize-upload requires --env instabox.');
  if (hosted && (options.yes === true || options.allowEnv !== undefined)) throw cloudBlocked('cloud_host_env_unsupported');
  if (options.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new Error('--timeout is a positive number of minutes.');
  checkJobs(options);
  allowedNames(options);
  const evals = validateEval(repo, name, { proofProvider: provider });
  // --case names one package or several.
  const named = [...new Set((options.case === undefined || options.case === null ? [] : [options.case].flat())
    .filter((id) => id !== undefined && id !== null && String(id) !== '').map(String))];
  const unnamed = named.filter((id) => !evals.cases.some((item) => item.id === id));
  if (unnamed.length) throw new Error(`No package named ${unnamed.join(', ')}.`);
  const picked = named.length > 0;
  const chosen = evals.cases.filter((item) => !picked || named.includes(item.id));
  // Gaps of the change as a whole stop the check, unless only packages
  // written against a draft are checked, which need no export.
  const blocking = evals.gaps.filter((gap) => !gap.case && !COVERAGE_GAPS.includes(gap.code));
  if (blocking.length && !(chosen.length && chosen.every(draftBound))) {
    throw blocked(`Eval packages cannot be checked: ${blocking.map((gap) => gap.message).join('; ')}`, repo, name, blocking);
  }
  const root = eddDirectory(repo, name);
  const missingOf = (item) => item.integration?.missing ?? [];
  // A package that cannot be checked as it is: invalid, written for another
  // Spec, or one whose environment could hand the evaluated program its
  // expected results.
  const unfit = new Map(chosen.flatMap((item) => {
    const own = evals.gaps.filter((gap) => gap.case === item.id && ['case_invalid', 'case_stale', 'expected_results_exposed'].includes(gap.code));
    return item.errors?.length || own.length ? [[item.id, own.length ? own.map(clean) : [{ code: 'case_invalid', kind: 'technical', owner: 'agent', layer: 'package', case: item.id, message: item.errors.join(' ') }]]] : [];
  }));
  // A package whose record still matches it is proved already. Naming it with
  // --case proves it again; a fixture whose record still holds is kept.
  const current = picked ? [] : chosen.filter((item) => !unfit.has(item.id) && !missingOf(item).length).map((item) => item.id);
  // A package is checked once only its proof, or its reviewer's
  // counterexamples, are missing; --case checks a ready one again.
  const checkable = (item) => !unfit.has(item.id) && !current.includes(item.id)
    && missingOf(item).every((entry) => ['check', 'review'].includes(entry)) && (picked || missingOf(item).length > 0);
  let finished = chosen.filter(checkable);
  // Shared verifier code that differs from the kit's is refused.
  const mismatches = finished.length ? sharedMismatches(repo, name, finished.map((item) => item.id)) : [];
  // Reject a bad sibling before starting even the first Cloud proof.
  if (hosted) for (const item of finished) {
    const folder = path.join(root, 'evals', item.id);
    preflightShell(folder);
    const seeds = path.join(folder, 'environment', 'standins');
    if (!existsSync(seeds)) continue;
    const services = readdirSync(seeds).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5));
    const issues = hostedCompatibility(kitDirectory(repo), services, path.dirname(seeds)).filter(gap => gap.code === 'twin_seed_invalid');
    if (issues.length) throw blocked('Repair the synthetic Twin world before requesting upload approval.', repo, name,
      issues.map(({ code, service, reason }) => ({ code, service, case: item.id, kind: 'technical', owner: 'agent', layer: 'artifact', message: reason })));
  }
  // An entry that names no package stops every package it may be about.
  const mismatched = new Set(mismatches.some((entry) => !entry.case) ? finished.map((item) => item.id) : mismatches.map((entry) => entry.case));
  const refused = [...mismatched].map((id) => sharedCodeGap(name, id, mismatches.filter((entry) => !entry.case || entry.case === id), repo));
  finished = finished.filter((item) => !mismatched.has(item.id));
  const skipped = chosen.filter((item) => !finished.includes(item) && !current.includes(item.id) && !mismatched.has(item.id))
    .map((item) => ({ case: item.id, ...(unfit.has(item.id) ? { reason: 'invalid', gaps: unfit.get(item.id) } : { reason: 'not_finished' }),
      missing: missingOf(item), detail: item.integration?.detail ?? [] }));
  // Fixtures run under an agent of the CLI's own and the probe under
  // Harbor's nop: neither is the oracle, and the first is handed the MCP
  // servers a package declares.
  const host = hostEnvironment(repo, finished.map((item) => ({ directory: path.join(root, 'evals', item.id) })), options);
  if (hosted && host.declared.length) throw cloudBlocked('cloud_host_env_unsupported');
  // A declaration Harbor would stop for is refused before a fixture or a
  // probe starts: no proof needs a host variable the package gives a default.
  const hostStops = hostGaps(host, '`eval check`');
  if (hostStops.length) throw blocked('Harbor cannot resolve a host variable these packages declare.', repo, name, hostStops);
  let batch;
  if (options.confirmedUnaccepted && !(preview || scoped)) throw cloudBlocked('upload_plan_required');
  if ((preview || scoped) && (refused.length || skipped.length)) throw cloudBlocked('upload_plan_not_ready');
  // Probe only the selected provider, and only when a call is needed.
  let toolsReady = false;
  let jobs = jobsOf(options, null);
  const needTools = () => {
    if (toolsReady) return;
    const tools = runTools(provider);
    if (tools.gaps.length) throw blocked(tools.gaps.map((gap) => gap.message).join(' '), repo, name, tools.gaps);
    ignoreRecords(repo);
    jobs = jobsOf(options, tools);
    toolsReady = true;
  };
  // A package in checks.json 1.1 or 1.2 is proved by its probe in either
  // tier; its fixtures, if any, are proved too.
  const kit = kitDirectory(repo);
  const before = finished.length ? evalSnapshot(repo, name) : null;
  const kitStamps = before ? stampsOf(kit, Object.keys(before.kit)) : {};
  let live;
  const run = { backend: provider, repo, harness: kit, agent: 'nop', withheld: host.left_out, timeout: options.timeout ?? 30,
    ...(hosted ? { authorizeUpload: options.authorizeUpload, catalog: () => live ??= cloudCatalog() } : {}) };
  // A judge check stays diagnostic in a proof unless a confirmation of this
  // export made it gating.
  const latest = evals.spec && finished.length ? checksConfirmation(repo, name, evals.spec).latest : null;
  // What a package's check is made of: the fixtures and the probe it keeps
  // from its last record, and a Harbor call for each one that has to run.
  const inventory = (item) => {
    const directory = path.join(root, 'evals', item.id);
    const declared = readJSON(path.join(directory, 'tests/checks.json'));
    const checks = countedChecks(item.id, declared.checks, latest?.judge_gating);
    const target = path.join(root, 'checks', item.id);
    const last = readCheckRecord(repo, name, item.id, { proofProvider: provider });
    const stamps = stampsOf(directory, Object.keys(before.packages[item.id] ?? {}));
    // A fixture proved for the package as it is, whose own digest is as it
    // was, is kept, unless --case asks for every fixture again. A record
    // written before fixtures kept their digest keeps them all or none.
    const wholeKept = !picked && fixturesProvedFor(last, item) && Array.isArray(last?.fixtures) && last.fixtures.every((entry) => entry?.ok === true);
    const keptFixture = (fixture) => {
      if (picked || !Array.isArray(last?.fixtures)) return null;
      const was = last.fixtures.find((entry) => entry?.name === fixture.name);
      if (!was || was.ok !== true) return null;
      if (was.fixture_digest) {
        const samePackageRun = fixturesProvedFor(last, item) || (Boolean(was.package_digest) && was.package_digest === item.probe_digest);
        return samePackageRun && was.fixture_digest === fixtureDigest(directory, fixture) ? was : null;
      }
      return wholeKept ? was : null;
    };
    const keepProbe = probeHolds(last, item);
    const probeNeeded = ['1.1', '1.2'].includes(item.schema_version);
    const declaredFixtures = Array.isArray(declared.fixtures) ? declared.fixtures : [];
    const kept = new Map(declaredFixtures.map((fixture) => [fixture.name, keptFixture(fixture)]).filter(([, entry]) => entry));
    const toRun = declaredFixtures.filter((fixture) => !kept.has(fixture.name));
    const attempts = (fixture) => !patchFixture(item, fixture) && item.stability_attempts && checks.some((check) => acrossAttempts(check) && fixture.expect[check.id] === 'pass') ? 2 : 1;
    const probe = probeNeeded && !keepProbe;
    return { item, directory, declared, checks, target, last, stamps, kept, toRun, keepProbe, probeNeeded, declaredFixtures, attempts,
      fixtures: new Set(toRun.map((fixture) => fixture.name)), probe, starts: toRun.reduce((n, fixture) => n + attempts(fixture), Number(probe)) };
  };
  // Use one read-only inventory for approval, admission and execution. No
  // logs are removed until the plan and the whole remaining batch fit.
  const pending = new Map(finished.map((item) => [item.id, inventory(item)]));
  const starts = [...pending.values()].reduce((n, entry) => n + entry.starts, 0);
  const reviewDigest = hosted && starts ? reviewedInputs(repo, name, root) : null;
  // Local inventories remain reviewable offline. A pending Cloud submission
  // still needs an authenticated lookup to rule out a duplicate job.
  let access = preview && starts ? cloudAccess() : null;
  const { entries: reconciled, recovering } = reconciliations(root, finished, options.confirmedUnaccepted ?? [],
    hosted && (preview || scoped) ? pending : null, () => {
      access ??= cloudAccess();
      if (access.status !== 'authenticated') throw blocked(access.message, repo, name, runnerTools(access).gaps);
    });
  const applicationFiles = preview ? new Map() : undefined;
  if (preview || scoped) {
    batch = proofBatch(repo, name, root, kit, finished, { ...options, pending, reviewDigest, reconciled, recovering, applicationFiles,
      patchSource: (task, fixture, scratch) => patchedSource(task, fixture, run, scratch) });
    if (scoped && batch.digest !== options.approvedPlan) throw cloudBlocked('upload_plan_changed');
    run.batch = batch;
  }
  if (hosted) {
    if (starts && !preview) needTools();
    const required = starts - recovering.length;
    const quota = access && access.status !== 'authenticated'
      ? { required, status: 'unavailable', reason: 'runner_access_missing' } : runnerQuota(required);
    const stop = quota.status === 'ready' ? null : paused(quota.status === 'unavailable' ? 'cloud_quota_unavailable' : 'self_service_hourly_limit', quota);
    if (preview) return { status: 'preview', upload_authorized: false, ...(access ? { cloud_access: access } : {}),
      plan: batch, quota, cost: proofCost(batch, pending, jobs, aloneReasons, nextWave, applicationFiles), already_proved: current,
      next: access?.message ?? stop?.next ?? (batch.seed_revision ? 'Covered by the approved seed repair limit. Keep --repair-of and use this fresh --approved-plan with --authorize-upload.' :
        required ? 'Ask once for the batch and any explicit seed allowance. Only after approval replace --plan-upload with --approved-plan <plan.digest> --authorize-upload; keep all other flags.'
          : recovering.length ? 'Only existing jobs need recovery. After approval replace --plan-upload with --approved-plan <plan.digest> --authorize-upload. Recovery uses GET only and starts no new jobs.'
            : 'No Cloud proof jobs are pending.') };
    if (stop) return { ...stop, change: name, provider, already_proved: current, cases: [], proved: [] };
  }
  const allowRevision = reserveRepair(root, batch);
  const prepare = (item, position) => {
    const { directory, declared, checks, target, last, stamps, kept, toRun, keepProbe, probeNeeded, declaredFixtures, attempts } = pending.get(item.id);
    mkdirSync(target, { recursive: true });
    if (toRun.length || (probeNeeded && !keepProbe)) needTools();
    for (const entry of readdirSync(target)) {
      if (entry === 'check.json' || recovering.some(row => row.case === item.id && row.step === entry)) continue;
      if ((entry === PROBE_FOLDER ? !keepProbe : !kept.has(entry)) && !archiveConfirmed(root, item.id, entry, reconciled)) {
        rmSync(path.join(target, entry), { recursive: true, force: true });
      }
    }
    progress(`eval check ${item.id}: started (${position + 1}/${finished.length}, ${toRun.length} fixture${toRun.length === 1 ? '' : 's'} to run${probeNeeded && !keepProbe ? ' and the probe' : ''})`);
    const steps = Array.isArray(item.steps) ? item.steps : [];
    const task = { id: item.id, directory };
    const entry = { item, directory, declared, checks, target, last, stamps, kept, toRun, keepProbe, probeNeeded, declaredFixtures,
      // Why none of its Harbor calls runs beside another, if so.
      alone: jobs.value > 1 ? aloneReasons(directory, declared.dependencies, jobs) : [], tasks: [] };
    // Each task opens its Harbor call when its wave starts, or has its
    // outcome at once when the call cannot be made.
    for (const fixture of toRun) {
      const folder = path.join(target, fixture.name);
      entry.tasks.push({ entry, name: fixture.name, open: () => (patchFixture(item, fixture)
        ? patchFixtureCall(task, checks, folder, fixture, run, scratch)
        : { call: packageCall(task, folder, { ...run, agent: 'genesis_fixture:FixtureAgent',
          attempts: attempts(fixture),
        }, { kind: 'package_fixture', fixture: fixture.name, steps }) }) });
    }
    if (probeNeeded && !keepProbe) entry.tasks.push({ entry, name: PROBE_FOLDER,
      open: () => ({ call: packageCall(task, path.join(target, PROBE_FOLDER), run, { kind: 'package_probe' }) }) });
    return entry;
  };
  // The record of a package once its Harbor calls have ended.
  const settle = ({ item, directory, checks, target, last, stamps, kept, toRun, keepProbe, probeNeeded, declaredFixtures, alone, tasks }) => {
    const taskOf = (taskName) => tasks.find((task) => task.name === taskName);
    // A fixture that expects a check with a rule to pass proves it can fail
    // too: checks.py judges near misses of the fixture's evidence beside it,
    // and the fixture holds only while each got the result it expects.
    const layout = stepLayout(directory, checks);
    const ruled = checks.filter((check) => isObject(check?.rule)).map((check) => check.id);
    const ran = new Map(toRun.filter((fixture) => taskOf(fixture.name).outcome).map((fixture) => {
      const task = taskOf(fixture.name);
      const { outcome } = task;
      const got = Object.fromEntries(outcome.results.map((entry) => [entry.id, entry.result]));
      const generated = nearMissesOf(path.join(target, fixture.name), outcome.attempts, ruled.filter((id) => fixture.expect[id] === 'pass'), layout);
      return [fixture.name, { name: fixture.name, expect: fixture.expect, got, execution: outcome.execution, ...task.evidence,
        ok: outcome.execution.status === 'completed' && Object.entries(fixture.expect).every(([id, result]) => got[id] === result)
          && Object.values(generated).every((entry) => !entry.failed.length), attempts: outcome.attempts,
        fixture_digest: fixtureDigest(directory, fixture), package_digest: item.probe_digest ?? null, ...(patchFixture(item, fixture) ? { kind: 'code_patch' } : {}),
        ...(Object.keys(generated).length ? { near_misses: generated } : {}) }];
    }));
    const fixtures = declaredFixtures.map((fixture) => ran.get(fixture.name) ?? kept.get(fixture.name)).filter(Boolean);
    // The near misses proved for each check, over the fixtures.
    const nearMisses = {};
    for (const fixture of fixtures) {
      for (const [id, entry] of Object.entries(isObject(fixture.near_misses) ? fixture.near_misses : {})) nearMisses[id] = (nearMisses[id] ?? 0) + (entry?.proved ?? 0);
    }
    const probeTask = taskOf(PROBE_FOLDER);
    const probe = keepProbe ? last.probe : probeTask?.outcome ? { ...probeRecord(item, checks, probeTask.outcome), ...probeTask.evidence } : null;
    // What the fixtures took together, from their attempts; the probe keeps its own.
    const usage = toRun.length ? usageOf([...ran.values()].flatMap((fixture) => fixture.attempts ?? [])) : last?.usage ?? usageOf([]);
    // The package and the kit as they are after its trials, by content and by
    // when each file was last written: an edit put back still shows. Only the
    // kit files the package rests on count, so an edit to a verifier module
    // it does not list leaves its proof standing.
    const after = evalSnapshot(repo, name);
    const rests = kitScope(directory);
    const moved = [...new Set([...(() => {
      const changed = evalFilesChanged({ packages: { [item.id]: before.packages[item.id] }, kit: before.kit }, { packages: { [item.id]: after.packages[item.id] }, kit: after.kit });
      const own = changed.packages[item.id];
      return [...(typeof own === 'string' ? [`${item.id}/ (${own})`] : (own ?? []).map((file) => `${item.id}/${file}`)), ...changed.kit.filter(rests).map((file) => `kit/${file}`)];
    })(), ...restamped(stamps, directory).map((file) => `${item.id}/${file}`), ...restamped(kitStamps, kit).filter(rests).map((file) => `kit/${file}`)])].sort();
    const changedDuring = moved.length > 0 || after.task_digest[item.id] !== before.task_digest[item.id];
    // How its Harbor calls ran: how many calls could run at the same time,
    // why this package's ran alone if they did, and that Harbor stopped the
    // containers without a grace period, except the services that set their
    // own. A check that ran nothing keeps what its last record says.
    const called = tasks.flatMap((task) => (task.call ? [task.call] : []));
    const ranAs = tasks.length ? { jobs: jobs.value, ...(alone.length ? { ran_alone: alone } : {}),
      ...(called.length ? { stop_grace: { period: STOP_GRACE, kept: called[0].overlay.kept } } : {}) }
      : Object.fromEntries(['jobs', 'ran_alone', 'stop_grace'].filter((key) => last?.[key] !== undefined).map((key) => [key, last[key]]));
    const summary = { schema_version: '1.1', case: item.id, checked_at: new Date().toISOString(), task_digest: item.task_digest, run_digest: item.run_digest,
      proof_digest: item.proof_digest ?? null, ...(hosted ? { provider } : {}),
      passed: fixtures.length === declaredFixtures.length && fixtures.every((fixture) => fixture.ok) && (!probeNeeded || probe?.ok === true), fixtures: fixtures.map(({ attempts, ...fixture }) => fixture), usage,
      ...(Object.keys(nearMisses).length ? { near_misses: nearMisses } : {}),
      ...(probe ? { probe } : {}), host_env: { mode: host.mode, names: host.names }, ...ranAs };
    progress(`eval check ${item.id}: finished, ${changedDuring ? 'package changed during the check' : summary.passed ? 'proved' : 'not proved'}`);
    // The record is replaced; writeJSON never overwrites a file. A package
    // that changed during its trials keeps no record: what ran is no one
    // version of it.
    rmSync(path.join(target, 'check.json'), { force: true });
    if (changedDuring) return { ...summary, passed: false, package_changed_during_check: true, changed_files: moved, probe_needed: probeNeeded, recorded: false };
    // A fixture or a probe that ran now and got what it expects keeps its
    // results (attempts.json, check-results.json, reward.json) beside
    // check.json, which is all a proof, a review or an estimate reads; its
    // Harbor logs go, unless --keep-logs. A trial that failed or did not
    // complete keeps them, to find out why.
    if (!options.keepLogs) {
      const proved = [...[...ran.values()].filter((fixture) => fixture.ok).map((fixture) => fixture.name),
        ...(probeNeeded && !keepProbe && probe?.ok === true ? [PROBE_FOLDER] : [])];
      for (const folder of proved) rmSync(path.join(target, folder, 'logs'), { recursive: true, force: true });
    }
    writeJSON(path.join(target, 'check.json'), summary);
    return { ...summary, probe_needed: probeNeeded, recorded: true, kept_fixtures: [...kept.keys()], ran_fixtures: [...ran.keys()] };
  };
  // The Harbor calls of the packages run in waves, in their order: up to
  // --jobs of them at the same time, whichever package they belong to, and a
  // call of a package that must run alone by itself; with one job, one after
  // another. A package is recorded once all of its calls have ended, in the
  // order of the packages.
  const cases = [];
  const open = [];
  const queue = [];
  const scratch = [];
  let pause;
  const reviewChanged = () => {
    try { return hosted && starts && reviewStamp(root) !== reviewDigest; } catch { return true; }
  };
  const settleDone = () => { while (open.length && open[0].tasks.every((task) => task.outcome)) cases.push(settle(open.shift())); };
  // A package written to since the check began, in its own files or in a kit
  // file it rests on, records no proof (settle), so its calls that have not
  // begun are not made.
  const written = (entry) => restamped(entry.stamps, entry.directory).length > 0 || restamped(kitStamps, kit).some(kitScope(entry.directory));
  try {
    for (let position = 0; position < finished.length || queue.length;) {
      while (queue.length < jobs.value && position < finished.length) {
        const entry = prepare(finished[position], position);
        position += 1;
        open.push(entry);
        queue.push(...entry.tasks);
        settleDone();
      }
      if (reviewChanged()) { pause = paused('upload_plan_changed'); break; }
      const wave = nextWave(queue, jobs.value, (task) => task.entry.alone.length > 0);
      for (const task of wave) {
        const opened = written(task.entry) ? { outcome: failedProof(task.entry.item, task.entry.checks, 'package_changed_during_check') } : task.open();
        if (opened.call?.proofScratch) scratch.push(opened.call.proofScratch);
        Object.assign(task, { call: opened.call ?? null, outcome: opened.outcome ?? null });
      }
      if (reviewChanged()) { pause = paused('upload_plan_changed'); break; }
      const begun = wave.filter((task) => task.call);
      const ended = begun.length ? runCalls(begun.map((task) => task.call), jobs.value, 'check') : [];
      for (const [index, task] of begun.entries()) {
        const { item, directory, checks } = task.entry;
        const result = ended[index];
        // A later attempt or receipt check can fail after a trial was
        // published. No files from a failed hosted call count as evidence.
        if (hosted) {
          if (result?.status !== 0 || result.timed_out) {
            const reason = interruption(task.call);
            if (reason) {
              if (!pause || pause.reason === 'self_service_hourly_limit') pause = paused(reason);
              continue;
            }
            task.outcome = failedProof(item, checks, result?.timed_out ? 'cloud_proof_timeout' : 'cloud_proof_failed');
            continue;
          }
          try { task.evidence = savePackageProof(task.call); }
          catch {
            task.outcome = failedProof(item, checks, 'cloud_proof_invalid');
            continue;
          }
        }
        task.outcome = readCase(task.call, { id: item.id, directory }, checks, result);
      }
      for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
      settleDone();
      if (reviewChanged()) pause ??= paused('upload_plan_changed');
      if (pause) break;
    }
    // All workers of the last wave have exited. Keep valid siblings, but
    // do not invent failed fixture/probe outcomes for calls never admitted.
    if (pause) for (const entry of open) {
      if (entry.tasks.some((task) => task.outcome)) cases.push(settle(entry));
    }
  } finally {
    for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
  }
  const passed = (cases.length > 0 || current.length > 0) && cases.every((item) => item.passed) && !refused.length;
  const probeErrored = cases.filter((item) => item.probe_needed && item.probe && item.probe.execution?.status !== 'completed').map((item) => item.case);
  const probeJudged = cases.filter((item) => item.probe_needed && item.probe?.unexpected?.length).map((item) => item.case);
  const fixtureFailed = cases.filter((item) => item.fixtures.some((fixture) => !fixture.ok)).map((item) => item.case);
  const changedDuring = cases.filter((item) => item.package_changed_during_check).map((item) => item.case);
  const liveChecked = finished.filter((item) => liveCase(item) && cases.some((entry) => entry.case === item.id)).map((item) => item.id);
  // A generated near miss that got another result than it expects is a
  // failed proof of its check: one gap for each package and check, naming
  // its mutations and the fixtures whose evidence they came from.
  const nearMissGaps = cases.filter((item) => item.recorded).flatMap((item) => {
    const byCheck = new Map();
    for (const fixture of item.fixtures) {
      for (const [check, entry] of Object.entries(fixture.near_misses ?? {})) {
        for (const mutation of entry.failed) byCheck.set(check, [...(byCheck.get(check) ?? []), { fixture: fixture.name, ...mutation }]);
      }
    }
    return [...byCheck].map(([check, mutations]) => ({ code: 'near_miss_failed', kind: 'artifact', owner: 'agent', layer: 'package', case: item.case, check, mutations,
      message: `${item.case}/${check}: generated near misses got another result than they expect: ${mutations.map((entry) => `${entry.name} (from fixture ${entry.fixture}) expects ${entry.expect}, got ${entry.got}`).join('; ')}. The rule of ${check} in tests/checks.json decides them; a near miss is never edited.` }));
  });
  const gaps = [...refused, ...nearMissGaps];
  if (allowRevision && !passed && !pause && !changedDuring.length && !refused.length && cases.every(entry => entry.recorded)) allowRevision();
  return {
    change: name, provider, passed, ...pause, cases: cases.map(({ probe_needed: probeNeeded, ...item }) => item), already_proved: current, skipped,
    ...(refused.length ? { refused } : {}), ...(gaps.length ? { gaps } : {}),
    proved: cases.filter((item) => item.passed && item.recorded).map((item) => item.case),
    // What did not hold, by package: a probe that judged a result when
    // nothing was done, or did not complete; a fixture that did not get the
    // result it expects (the verifier, the environment or the fixture is
    // wrong; never its expectation), or one of whose generated near misses
    // did not (near_miss_failed); a package changed while it was checked.
    failed: { probe_judged: probeJudged, probe_errored: probeErrored, fixture_failed: fixtureFailed, package_changed_during_check: changedDuring },
    host_env: hostRecord(host),
    // A check runs the fixtures, never the program under test, so it says
    // nothing of whether a live dependency can be reached with the
    // credentials a run gets: that shows only in a run.
    ...(liveChecked.length ? { live_not_contacted: { cases: liveChecked, message: `${liveChecked.join(', ')} ${liveChecked.length === 1 ? 'has' : 'have'} a live dependency. This check ran the fixtures, not the program, so it did not call the dependency: whether it can be reached with the credentials the user allows shows only in a run.` } } : {}),
    // How many Harbor calls could run at the same time, once any ran.
    ...(toolsReady ? { jobs: jobs.value } : {}),
    suggestion: null,
  };
}

// What eval.js sharedCodeMismatches reports for these packages, as
// [{ case, ...facts }]: it may list package ids, entries that name their
// package, or entries by package.
export function sharedMismatches(repo, name, ids) {
  const found = sharedCodeMismatches(repo, name, ids);
  const entries = Array.isArray(found) ? found
    : found && typeof found === 'object' ? Object.entries(found).flatMap(([id, value]) => (Array.isArray(value) ? value : [value])
      .filter((entry) => entry !== null && entry !== undefined && entry !== false)
      .map((entry) => (entry && typeof entry === 'object' ? { case: id, ...entry } : { case: id, detail: entry }))) : [];
  return entries.map((entry) => (typeof entry === 'string' ? { case: entry }
    : { ...entry, case: entry?.case ?? entry?.id ?? entry?.package ?? null }));
}

// The gap of a package whose shared verifier code differs from the kit's.
function sharedCodeGap(name, id, entries, repo) {
  const files = entries.map((entry) => entry?.file ?? entry?.path).filter(Boolean);
  return { code: 'shared_code_mismatch', kind: 'artifact', owner: 'agent', layer: 'package', case: id, ...(files.length ? { files } : {}), mismatches: entries,
    message: `${id}: tests/genesis.sh or tests/shared/ differs from the shipped helper or the kit's verifier/ folder, or is missing, as on a clone${files.length ? ` (${files.join(', ')})` : ''}, so the package would not run the verifier code the review read. \`eval sync\` writes the shared code into the package.`,
    suggestion: { command: ['eval', 'sync', name, '--repo', repo], why: 'writes the shipped helper and the kit\'s verifier code into the package' } };
}

// One run of packages against the code as it is now. A base run is taken
// before the change; every later head run is compared with that fixed base.
// A trial runs structurally valid packages, ready or not, with the real
// adapter, to see how they behave before they are proved or confirmed: it is
// never a baseline, a run of a loop, an accepted run or a proof, and its
// completed failures count for its code like any run's. Results are written
// once and never overwritten. With atStart (`--at-start`), a baseline or a
// trial runs on the start code of the change's first unaccepted loop,
// rebuilt outside the project (rebuildStart), whatever the working directory
// holds; the rebuilt folder is deleted once the run is recorded or refused.
// Every run that gets a folder gets a start entry in the run index before
// Harbor starts, and a finish entry once run.json is written.
//
// With affected (`--affected`), a head run or a trial runs only the packages
// a change can have reached, as far as the CLI can tell: those whose build
// identity does not decide, and those with no earlier complete result under
// the identity they have now (referenceOf). It is a partial run like one --case limits:
// it never passes, is never accepted and is no iteration of a loop; its
// minutes and its failures count. The packages it leaves out are listed with
// the run that holds their results, which are results of this code only when
// that run ran this very code (same_code). When it would run nothing, or
// every ready package, it runs nothing and writes no record:
// { execution_status: 'not_run', outcome: 'nothing_affected' |
// 'all_affected', ... }. Every full run checks that choice against what it
// found itself (selection_check).
// Only an evidenced failure from a completed attempt can open a repair loop.
export function parallelDisposition(run) {
  if (run?.parallel && (isLost(run) || isInterrupted(run))) return run.execution_status;
  if (!run?.parallel || run.side !== 'head' || run.scope !== 'full' || run.code_changed_during_run || run.packages_changed_during_run) return 'blocked';
  if (run.parallel.business_failures?.length && run.verdict === 'fail') return 'repair';
  return run.verdict === 'pass' && run.execution_status === 'completed' && !run.skipped?.length ? 'review' : 'blocked';
}

export function verifyCandidateRecord(repo, name, run) {
  const runs = path.join(eddDirectory(repo, name), 'runs');
  const ledger = ledgerState(runs);
  const entry = readRunIndex(runs).runs.get(run.run_id);
  const runFile = path.join(runs, run.run_id, 'run.json');
  const comparison = path.join(runs, run.run_id, 'compare.json');
  if (ledger.broken_lines.length || entry?.start?.parallel?.join !== run.parallel.join
    || !entry?.finish?.run_json || !existsSync(runFile) || digest(readFileSync(runFile)) !== entry.finish.run_json
    || !existsSync(comparison) || digest(readFileSync(comparison)) !== run.parallel.compare_digest) {
    throw blocked('Candidate run evidence differs from the record.', repo, name, [{ code: 'candidate_record_invalid', layer: 'ledger', kind: 'artifact', owner: 'agent', message: 'The native run and comparison must match the indexed run.' }]);
  }
}

// Actionable diagnostics without echoing project logs or request/reply bytes.
const verifyHints = {
  context: 'Use a readable Git worktree with regular, project-local application files.',
  install: 'Check the lockfile, package manager and registry access in the build.',
  build: 'Check the build commands and files included in the Docker build context.',
  start: 'Check the working directory, start command, runtime dependencies and exit status.',
  reply: 'Return one JSON value on stdout or in the HTTP response.',
  port: 'The configured local port cannot be bound.',
  readiness: 'Check the listening port and GET readyPath (expected 2xx) before the readiness deadline.',
  crash: 'The HTTP server exited. Check that the start command stays in the foreground.',
  request: 'Check the HTTP method, local path, request format and response size.',
  response: 'Expected a successful HTTP status and one JSON value.',
  shape: 'Check the response schema and initialization against the public interface; do not weaken the probe.',
  services: 'Check mock availability, health checks, API routes and binding names.',
  cloud: 'Inspect the Cloud runner, service bindings and job receipt. Do not switch to local execution automatically.',
  evidence: 'Harbor did not produce a consistent start, reply and reward record.',
  timeout: 'Check request and process deadlines or increase --timeout in minutes.',
  stale: 'The verification inputs changed during the probe. Prepare and verify the new inputs.',
  incomplete: 'The probe did not finish. Check for an active run before retrying.',
  harbor: 'Check Harbor, Docker Compose and access to the required base images.',
};

// One ephemeral, unscored task. Use the same Harbor invocation, isolation,
// timeout and evidence reader as a formal run, before any package or join.
function verifyRuntime(repo, name, { env, input, defer, timeout, allowEnv, authorizeUpload, seedFile, planUpload, approvedPlan }) {
  const spec = requireSpec(repo, name).id;
  const prepared = changeRuntime(repo, name);
  if (!prepared) throw runtimeProblem('runtime_missing', `Run prepare ${name} first.`);
  const base = { mode: 'verify', change: name, spec, runtime_digest: prepared.digest };
  if (defer !== undefined) {
    if (env !== undefined || input !== undefined || timeout !== undefined || allowEnv !== undefined || authorizeUpload ||
        seedFile !== undefined || planUpload || approvedPlan !== undefined || !deferReasons.includes(defer)) {
      throw runtimeProblem('runtime_defer_invalid', `Use --defer ${deferReasons.join('|')} without --env, --input or --timeout.`);
    }
    ignoreRecords(repo, true);
    return recordVerification(repo, name, { ...base, status: 'deferred', reason: defer, execution_status: 'not_run' });
  }
  verifyEnvironment(env, authorizeUpload, allowEnv, planUpload, approvedPlan);
  timeout ??= 10;
  if (!(timeout > 0 && Number.isFinite(timeout))) throw runtimeProblem('runtime_timeout_invalid', 'Provide a positive timeout in minutes.');
  const request = probeInput(repo, input);
  changeRuntime(repo, name, { check: 'candidate' });
  const candidate = codeSnapshot(repo).snapshot.digest;
  if (!candidate) throw runtimeProblem('runtime_candidate_missing', 'Verify requires a Git worktree with a readable candidate.');
  const seeds = probeSeeds(repo, seedFile, prepared.runtime);
  const receipt = { ...base, env, candidate, input_file: path.relative(repo, localPath(repo, input)), input_digest: digest(request),
    ...(seeds.metadata ? { probe_seeds: seeds.metadata } : {}) };
  if (!planUpload) ignoreRecords(repo, true);
  const save = (outcome) => recordVerification(repo, name, { ...receipt, ...outcome });
  const result = runRuntimeTasks(repo, prepared, { name, timeout, allowEnv, env, authorizeUpload, receipt, probe: request,
    planUpload, approvedPlan, beforeRun: () => save(runtimeBlocked('incomplete')) });
  if (planUpload) return result;
  if (result.status === 'blocked') return save(result);
  if (codeSnapshot(repo).snapshot.digest !== candidate || changeRuntime(repo, name, { check: 'candidate' })?.digest !== prepared.digest
    || requireSpec(repo, name).id !== spec || probeInput(repo, input) !== request ||
    !currentProbeSeeds(repo, prepared.runtime, receipt)) return save(runtimeBlocked('stale'));
  const harness = runtimeHarness(repo, prepared);
  if (result.harness_digest !== harness.digest) return save(runtimeBlocked('stale'));
  writeHarness(repo, harness);
  return save(result);
}

function runtimeBlocked(stage, gaps) {
  return { status: 'blocked', execution_status: 'blocked', stage, hint: verifyHints[stage],
    gaps: gaps ?? runtimeProblem(`runtime_${stage}`, `Runtime verification stopped at ${stage}. ${verifyHints[stage]}`).gaps };
}

// One staged application and launch kit for both kinds of caller. Each case
// runs in a fresh sandbox. No project module is imported by Harbor on the host.
export function runRuntimeTasks(repo, prepared, { name, timeout = 10, allowEnv, probe, cases = [], beforeRun, disposable = false, sourceDigest, env = 'docker', authorizeUpload, receipt, planUpload, approvedPlan }) {
  if (!(timeout > 0 && Number.isFinite(timeout))) throw runtimeProblem('runtime_timeout_invalid', 'Provide a positive timeout in minutes.');
  if (prepared.runtime.interface.method === 'GET' && [probe, ...cases.map((item) => item.request)].some((text) => !text.trimStart().startsWith('{'))) {
    throw runtimeProblem('runtime_input_invalid', 'GET requests need a JSON object of query parameters.');
  }
  verifyEnvironment(env, authorizeUpload, allowEnv, planUpload, approvedPlan);
  const hosted = env === 'instabox';
  if (hosted && (!receipt || cases.length)) throw cloudBlocked('unsupported_cloud_configuration');
  const seeds = boundProbeSeeds(repo, prepared.runtime, receipt);
  if (seeds && (receipt.mode !== 'verify' || cases.length)) throw runtimeProblem('runtime_probe_seeds_invalid', 'Seeds belong to one verification probe only.');
  if (hosted && seeds && !planUpload && approvedPlan === undefined) throw cloudBlocked('upload_plan_required');
  const access = planUpload ? cloudAccess() : null;
  const options = { allowEnv, env, authorizeUpload };
  allowedNames(options);
  const bindings = runtimeBindings(prepared.runtime);
  const missing = unboundEnv(prepared.runtime);
  if (missing.length) return runtimeBlocked('environment', runtimeProblem('runtime_env_unbound',
    `No bindings for ${missing.join(', ')}. Declare services or named dependencies before verifying.`).gaps);
  const needed = bindings.filter(({ kind }) => ['env', 'secret'].includes(kind)).map(({ env }) => env);
  if (hosted && needed.length) return runtimeBlocked('environment', runtimeProblem('cloud_host_env_unsupported',
    'Cloud probes cannot forward host environment variables. Bind synthetic services instead.').gaps);
  const unavailable = needed.filter((key) => !options.allowEnv?.includes(key) || !process.env[key]);
  if (unavailable.length) return runtimeBlocked('environment', runtimeProblem('runtime_env_unbound',
    `Missing or not explicitly allowed: ${unavailable.join(', ')}. Use --allow-env only with permission.`).gaps);
  let harness;
  try { harness = runtimeHarness(repo, prepared, { disposable }); } catch (error) {
    if (error.code === 'dockerignore_missing') return runtimeBlocked('context', error.gaps);
    throw error;
  }
  if (!disposable) checkHarness(repo, harness, { allowMissing: true });
  const facts = { harness_digest: harness.digest, ...(needed.length ? { host_env: needed } : {}) };
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'edd-verify-'));
  try {
    const tree = path.join(scratch, 'source');
    mkdirSync(tree);
    try {
      stageApplication(repo, tree, [dockerignore().add(harness.files['environment/Dockerfile.dockerignore'])]);
    } catch { return runtimeBlocked('context'); }
    // A standalone request has no EDD candidate receipt. Identify the exact
    // staged files, not ignored or private files in the caller's checkout.
    const files = listFiles(tree).sort();
    if (disposable || planUpload || approvedPlan !== undefined) facts.source_digest = digest(JSON.stringify(files.map((file) => [
      path.relative(tree, file).split(path.sep).join('/'), statSync(file).mode & 0o111, digest(readFileSync(file)),
    ])));
    if (sourceDigest && facts.source_digest !== sourceDigest) return runtimeBlocked('stale');
    if (hosted) Object.assign(options, { repo, proof: runtimeProof({ ...receipt, harness_digest: harness.digest }),
      files: files.map((file) => path.relative(tree, file)) });
    const kit = writeHarness(tree, harness);
    const context = { name, scratch, tree, kit, harness, runtime: prepared.runtime, options, timeout };
    const task = runtimePackage(context, 'runtime-probe', probe, undefined, seeds);
    if (planUpload || approvedPlan !== undefined) {
      const review = mkdtempSync(path.join(scratch, 'review-'));
      const portable = stageDaytonaTask(task.item, { scratch: review, tree, files: options.files, harness: kit });
      const applicationFiles = planUpload ? new Map() : undefined;
      // Keep preview metadata out of the approval hash. The ordered portable
      // files already bind inputs.digest and the adapter is in harness.digest.
      const inventory = planUpload ? [] : undefined;
      const inputs = proofInputs(portable, { applicationFiles, inventory });
      const plan = { ...receipt, harness_digest: harness.digest, source_digest: facts.source_digest,
        application_files: options.files, services: task.services, timeout_minutes: timeout, inputs, attempts: 1 };
      plan.digest = digest(JSON.stringify(plan));
      if (planUpload) {
        const adapter = harness.files['genesis_runtime.py'];
        return { status: 'preview', execution_status: 'not_run', upload_authorized: false,
          cloud_access: access, build_context: probeBuildContext(inputs, applicationFiles),
          inventory: { files: inventory, adapter: { path: 'kit/genesis_runtime.py', bytes: Buffer.byteLength(adapter), digest: digest(adapter) } },
          plan, next: access.message ??
            'After upload approval replace --plan-upload with --approved-plan <plan.digest> --authorize-upload.' };
      }
      if (plan.digest !== approvedPlan) throw cloudBlocked('upload_plan_changed');
      options.probeDigest = inputs.digest;
      facts.approved_plan = approvedPlan;
    }
    const tools = runTools(env);
    if (tools.gaps.length) {
      const blocker = runtimeBlocked('tools', tools.gaps);
      if (!hosted) return blocker;
      return { ...blocker, execution_status: 'not_run', submitted: false, cloud_access: tools.cloud_access,
        ...(approvedPlan !== undefined ? { approved_plan: approvedPlan } : {}) };
    }
    facts.harbor = tools.harbor;
    beforeRun?.();
    const verified = runtimeTask(context, task);
    if (verified.status === 'blocked' || !cases.length) return { ...facts, ...verified };
    const results = [];
    for (const [i, item] of cases.entries()) {
      const outcome = runtimeTask(context, runtimePackage(context, `runtime-case-${i + 1}`, item.request, item.expect));
      if (outcome.status === 'blocked') return { ...facts, ...outcome, blocked_case: item.id, cases: results };
      results.push({ id: item.id, result: outcome.result, ...(outcome.services ? { services: outcome.services } : {}) });
    }
    return { ...facts, status: 'completed', execution_status: 'completed', verification: verified, cases: results,
      verdict: results.every(({ result }) => result === 'pass') ? 'pass' : 'fail' };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function runtimePackage({ name, scratch, harness, runtime }, id, request, expect, seeds) {
  const business = expect !== undefined;
  const directory = path.join(scratch, id);
  const item = { id, directory };
  const services = probeServices(harness, runtime);
  const model = runtime.dependencies?.find((dep) => dep.kind === 'model' && dep.recordRequests);
  const probeChecks = business ? undefined : runtime.probeChecks;
  const checks = ['start', 'reply', ...(probeChecks ? ['shape'] : []), ...(business ? ['expect'] : []), ...services.map((id) => `service-${id}`)].map((key) => ({ id: key, role: 'gating' }));
  mkdirSync(path.join(directory, 'environment'), { recursive: true });
  writeFileSync(path.join(directory, 'task.toml'), taskToml(name, id, business ? 'Evaluate a JSON reply' : 'Verify application startup and one JSON exchange'));
  writeFileSync(path.join(directory, 'instruction.md'), request);
  writeFileSync(path.join(directory, 'environment/docker-compose.yaml'), composeText(harness.standins, harness.launch.standin_image, true, false, runtime));
  for (const { name } of harness.standins) writeJSON(path.join(directory, `environment/standins/${name}.json`), seeds?.[name] ?? {});
  writeJSON(path.join(directory, 'tests/checks.json'), { checks, services, model, cwd: harness.launch.cwd, start: harness.launch.start, input: digest(request).slice(7), http: harness.launch.http, probeChecks, expect });
  writeFileSync(path.join(directory, 'tests/verify_runtime.py'), probeVerifier(Boolean(model)));
  writeFileSync(path.join(directory, 'tests/test.sh'), '#!/bin/sh\nexec python3 -I "$(dirname "$0")/verify_runtime.py"\n', { mode: 0o755 });
  return { item, checks, services, probeChecks, business };
}

function runtimeTask({ name, scratch, tree, kit, harness, options, timeout, runtime }, { item, checks, services, probeChecks, business }) {
  const { id } = item;
  const receipt = {};
  let call, ended;
  const stop = (stage, gaps) => ({ ...receipt, ...(call?.proof ? { cloud_job: probeJob(call) } : {}), ...runtimeBlocked(stage, gaps) });
  const host = hostEnvironment(tree, [item], options);
  const hosted = options.env === 'instabox';
  const gaps = hostGaps(host, hosted ? 'Cloud runtime task' : 'Local runtime task');
  if (gaps.length) return stop('environment', gaps);
  const target = path.join(scratch, `result-${id}`);
  const config = { repo: tree, harness: kit, agent: runtimeAgent, timeout,
    withheld: [...host.left_out, 'GENESIS_EDD_RUNTIME_AGENT_KEY'] };
  try {
    call = hosted ? proofCall(item, target, { ...config, files: options.files, authorizeUpload: options.authorizeUpload, probeDigest: options.probeDigest }, options.proof)
      : harborCall(harborCommand(), item, target, { ...config, backend: 'docker' });
    [ended] = runCalls([call], 1, 'verify');
  } catch (error) {
    if (!hosted) throw error;
    return stop('cloud', error.gaps ?? cloudBlocked('cloud_proof_failed').gaps);
  } finally {
    if (call?.proofScratch) rmSync(call.proofScratch, { recursive: true, force: true });
  }
  if (ended.timed_out) return stop('timeout');
  const result = readCase(call, item, checks, ended);
  const [attempt] = result.attempts;
  if (ended.status !== 0 || result.execution.status !== 'completed' || result.attempts.length !== 1) {
    const reason = result.execution.reason ?? '';
    if (reason.includes('runtime: program or recorder could not start')) return stop('start');
    const http = reason.match(/runtime: http (port|start|crash|readiness|request|timeout|evidence)\b/);
    if (http) return stop(http[1]);
    if ((services.length || runtime.dependencies?.length) && /unhealthy|dependency failed to start/i.test(reason)) return stop('services');
    const stage = /(?:ERROR\s+)?\[[^\]\n]*runtime-(install|build)\s+\d+\/\d+\]\s+RUN\b/ig;
    const failed = [...reason.matchAll(stage)].at(-1)?.[1]?.toLowerCase();
    return stop(failed ?? (hosted ? 'cloud' : 'harbor'));
  }
  if (services.length) {
    // Keep only the verifier's closed vocabulary. Neither provider ledgers
    // nor arbitrary Harbor evidence belong in a verification receipt.
    receipt.services = {};
    const gaps = [];
    for (const id of services) {
      const row = result.results.find((r) => r.id === `service-${id}`);
      const ok = row?.result === 'pass' && ['ready', 'observed'].includes(row.evidence);
      const failure = row?.result === 'fail' && ['auth', 'route', 'provider'].includes(row.evidence) ? row.evidence : 'evidence';
      receipt.services[id] = ok ? row.evidence : failure;
      if (!ok) gaps.push(...runtimeProblem(`runtime_service_${failure}`, `${id}: ${failure}. ${verifyHints.services}`).gaps);
    }
    if (gaps.length) return stop('services', gaps);
  }
  if (attempt.results.start === 'fail') return stop('start');
  if (attempt.results.reply === 'fail') return stop(harness.launch.http ? 'response' : 'reply');
  if (attempt.results.start !== 'pass' || attempt.results.reply !== 'pass') return stop('evidence');
  if (probeChecks) {
    if (attempt.results.shape === 'fail') {
      const evidence = result.results.find((r) => r.id === 'shape')?.evidence;
      const failure = /^(missing|type|present|not_ready):([0-9]{1,2})$/.exec(evidence);
      if (failure) receipt.diagnostic = { rule: failure[1], index: Number(failure[2]) };
      return stop('shape');
    }
    if (attempt.results.shape !== 'pass') return stop('evidence');
    const unused = probeChecks.observed?.filter((id) => receipt.services?.[id] !== 'observed');
    if (unused?.length) return stop('services', runtimeProblem('runtime_service_unused', `No probe traffic for ${unused.join(', ')}. Check the bindings and request.`).gaps);
  }
  if (business) {
    const result = attempt.results.expect;
    if (!['pass', 'fail'].includes(result) || attempt.reward !== Number(result === 'pass')) return stop('evidence');
    return { ...receipt, result };
  }
  if (attempt.reward !== 1) return stop('evidence');
  if (hosted) {
    try { Object.assign(receipt, saveProbeEvidence(options.repo, name, call, checks.map(({ id }) => id), receipt.services)); }
    catch { return stop('evidence'); }
  }
  return { ...receipt, ...probeCoverage(runtime, receipt.services), status: 'verified', execution_status: 'completed' };
}

// Node 22 emits an experimental warning on the first synchronous SQLite load.
// Keep CLI errors parseable as one JSON document on stderr. Forward every
// other warning and restore the hook before opening the database or running IO.
function openRunLock(file) {
  const emit = process.emitWarning;
  let sqlite;
  try {
    process.emitWarning = function (message, type, ...args) {
      if (type === 'ExperimentalWarning' && message === 'SQLite is an experimental feature and might change at any time') return;
      return emit.call(this, message, type, ...args);
    };
    sqlite = createRequire(import.meta.url)('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
  return new sqlite.DatabaseSync(file);
}

export function startRun(repo, name, options = {}) {
  if (options.planUpload !== undefined && typeof options.planUpload !== 'boolean') throw cloudBlocked('upload_plan_invalid');
  const resuming = options.resume !== undefined;
  const preview = options.planUpload === true;
  const planned = !resuming && options.mode !== 'verify' && (preview || options.approvedPlan !== undefined);
  if (resuming) {
    if (options.env && options.env !== 'instabox' || options.mode || options.retryAfter || options.unavailable || options.browserOrigin || options.planUpload) {
      throw cloudBlocked('checkpoint_invalid');
    }
    options = { ...options, env: 'instabox' };
  }
  // Programmatic callers must not accidentally run locally when the change
  // selected Cloud. Reading the saved choice never grants an upload.
  if (options.env === undefined && options.defer === undefined && options.unavailable === undefined && options.modelConfig === undefined) {
    const env = changeEnvironment(repo, name) ?? (planned ? 'instabox' : undefined);
    if (env === 'instabox' && options.authorizeUpload !== true && !preview) throw cloudBlocked('upload_not_authorized');
    if (env) options = { ...options, env };
  }
  if (planned) validateRunUpload(options);
  if (options.modelConfig !== undefined) options = interactiveModelOptions(options);
  if (options.mode === 'verify') return verifyRuntime(repo, name, options);
  const held = [];
  const session = {};
  let lock, cloudLock;
  try {
    if (!preview && options.env === 'instabox' && !options.browserOrigin && options.unavailable === undefined) {
      const runs = localPath(eddDirectory(repo, name), 'runs');
      if (resuming && !existsSync(runs)) throw cloudBlocked('checkpoint_unavailable');
      mkdirSync(runs, { recursive: true });
      cloudLock = openRunLock(localPath(runs, 'cloud-lock.sqlite'));
      try { cloudLock.exec('BEGIN IMMEDIATE'); } catch (error) {
        if (error.errcode !== 5) throw error;
        throw cloudBlocked('cloud_run_active');
      }
      if (resuming) {
        const { start, saved } = resumeSource(repo, runs, options.resume);
        session.source = start;
        options = { ...saved, ...options };
      }
    }
    const inputs = !options.trial && !options.baseline ? parallelRunInputs(repo, name) : null;
    if (!inputs || preview) {
      if (!inputs && options.retryAfter !== undefined) throw new Error('--retry-after belongs to a joined candidate run.');
      return recordRun(repo, name, options, session, held, inputs);
    }
    // SQLite owns the lock for the lifetime of this connection. The OS releases
    // it even when a host kills a worker between the join and the run receipt.
    const root = eddDirectory(repo, name);
    const runs = path.join(root, 'runs');
    mkdirSync(runs, { recursive: true });
    lock = openRunLock(path.join(runs, 'parallel-lock.sqlite'));
    try { lock.exec('BEGIN IMMEDIATE'); } catch (error) {
      if (error.errcode !== 5) throw error;
      throw blocked('A candidate run for this change is already active.', repo, name, [{ code: 'parallel_run_active', layer: 'machine', owner: 'agent', kind: 'technical', message: 'Read the active run from workflow status.' }]);
    }
    const current = parallelRunInputs(repo, name);
    if (!current || current.join !== inputs.join) throw new Error('The joined candidate or eval changed before the run started.');
    return recordRun(repo, name, options, session, held, current);
  } finally {
    session.key?.fill(0);
    lock?.close();
    cloudLock?.close();
    for (const folder of held) rmSync(folder, { recursive: true, force: true });
  }
}

const filled = (value) => typeof value === 'string' && value.trim().length > 0;
const listed = (items) => (items.length > 10 ? `${items.slice(0, 10).join(', ')} and ${items.length - 10} more` : items.join(', '));

// Why a full base record does not give a baseline, for a message.
const baseAttemptWhy = (run) => (isLost(run) ? 'its record is lost' : isInterrupted(run) ? 'it never finished'
  : run.code_changed_during_run ? 'the code changed while it ran' : run.packages_changed_during_run ? 'the eval packages changed while it ran'
    : `it did not complete (${run.execution_status})`);

// What a run compares with its base record, check by check: each check of
// the packages in outcomes ({ id, results, counts }), with its result before
// and after and a verdict. cases holds each package's counted checks. A
// package that did not run at the base, or ran there as another package,
// has no result before.
function comparisonOf({ base, runsDirectory, outcomes, cases, digests, runDigests, unavailableReason }) {
  return outcomes.flatMap((outcome) => {
    const ranAtBase = Boolean(base?.is_baseline || base?.parallel) && (base.cases ?? []).some((item) => item.id === outcome.id);
    const comparable = ranAtBase && samePackage(digestsAt(base, outcome.id), { task: digests[outcome.id] ?? null, run: runDigests[outcome.id] ?? null });
    const declaredChecks = cases.find((item) => item.id === outcome.id)?.checks ?? [];
    const before = comparable ? readResults(path.join(runsDirectory, base.run_id, outcome.id), declaredChecks) : null;
    // Base and head attempts are never paired: each side gives its counts.
    const beforeCounts = comparable ? readCounts(path.join(runsDirectory, base.run_id, outcome.id), declaredChecks,
      base.environment_ref?.attempts_by_case?.[outcome.id] ?? base.environment_ref?.attempts ?? 1) : null;
    const reason = !base ? 'no_baseline' : !base.is_baseline ? unavailableReason : ranAtBase ? 'incompatible_tasks' : 'not_run_at_baseline';
    return outcome.results.map((entry) => {
      const earlierResult = before?.find((item) => item.id === entry.id)?.result ?? null;
      const expected = base?.baseline_expectations?.find((item) => item.case === outcome.id && item.check === entry.id)?.expected ?? 'any';
      const verdict = entry.result === 'fail' ? 'violated' : entry.result === 'unknown' ? 'unverified'
        : earlierResult === null ? 'head_only' : earlierResult === 'unknown' ? 'unverified'
          : expected !== 'any' && earlierResult !== expected ? 'base_mismatch' : 'holds';
      return { case: outcome.id, check: entry.id, intent: entry.intent, ...(entry.then !== undefined ? { then: entry.then } : {}), role: entry.role, before: earlierResult,
        ...(earlierResult === null ? { before_unavailable_reason: reason } : {}),
        after: entry.result, before_counts: earlierResult === null ? null : beforeCounts?.[entry.id] ?? null, after_counts: outcome.counts?.[entry.id] ?? null,
        verdict, evidence: entry.evidence, ...(entry.flaky ? { flaky: true } : {}),
        ...(entry.blocked ? { blocked: entry.blocked, ...(entry.blocked_attempts ? { blocked_attempts: entry.blocked_attempts } : {}) } : {}) };
    });
  });
}

const VERDICTS = ['holds', 'violated', 'base_mismatch', 'head_only', 'unverified'];
const tallyOf = (results, role = null) => Object.fromEntries(VERDICTS.map((key) => [key, results.filter((entry) => entry.verdict === key && (!role || entry.role === role)).length]));

// The agent a package ran with in a run: the adapter its own harness.json
// named there, else the agent of the run.
export const agentIn = (run, id) => run?.environment_ref?.agents_by_case?.[id] ?? run?.environment_ref?.agent ?? null;

// The reference of a package: the latest earlier run whose results for it
// still describe it while its build identity stays what it is now. earlier
// are the runs of the same Spec export, oldest first; now holds what the
// package is in the run that asks: { task, run (its digests), agent, model,
// harbor, build (its build digest) }. A run qualifies when it completed and
// neither the code nor a package changed while it ran, when it ran this
// package, as samePackage says, with the same agent, model and Harbor version
// and the same build digest, and when every gating check of the package has a
// pass or a fail in every attempt it made there: an unknown or an attempt
// that did not complete leaves the run out. Full and partial runs qualify,
// base, head and trial alike; a lost or an interrupted run never does.
// Returns { run, counts (of each gating check, as readCounts gives them) },
// or null without a build digest or without such a run.
// With otherBuild, the latest run that would be the reference but for its
// build digest instead: every other condition holds, and it recorded a build
// digest for the package that is not the one it has now. That run tells a
// package whose build changed from one that no earlier run ever ran this way.
function referenceOf(runsDirectory, earlier, item, now, { otherBuild = false } = {}) {
  if (!now.build) return null;
  const gating = item.checks.filter((check) => check.role === 'gating');
  for (let index = earlier.length - 1; index >= 0; index -= 1) {
    const run = earlier[index];
    if (!usableRun(run) || run.execution_status !== 'completed' || run.code_changed_during_run || run.packages_changed_during_run) continue;
    const built = run.build_digest?.[item.id] ?? null;
    if (otherBuild ? typeof built !== 'string' || built === now.build : built !== now.build) continue;
    if ((run.cases ?? []).find((entry) => entry.id === item.id)?.execution?.status !== 'completed') continue;
    if (!samePackage(digestsAt(run, item.id), { task: now.task, run: now.run })) continue;
    const environment = run.environment_ref ?? {};
    if (agentIn(run, item.id) !== (now.agent ?? null) || (environment.model ?? null) !== (now.model ?? null)
      || (environment.harbor ?? null) !== (now.harbor ?? null)) continue;
    const counts = readCounts(path.join(runsDirectory, run.run_id, item.id), gating, environment.attempts_by_case?.[item.id] ?? 1);
    if (gating.every((check) => counts[check.id].unknown === 0 && counts[check.id].pass + counts[check.id].fail > 0)) return { run, counts };
  }
  return null;
}

// Whether a run that could serve as a reference exists among these runs, as
// far as their records say without building anything: one that completed
// without the code or a package changing, and recorded a build digest for a
// package it ran. Whether a package still has that digest only a build tells.
export const referenceCandidate = (run) => usableRun(run) && run.execution_status === 'completed' && !run.code_changed_during_run && !run.packages_changed_during_run
  && (run.cases ?? []).some((item) => typeof run.build_digest?.[item.id] === 'string');

// The results one check has over the attempts of a package, each named once,
// and the one result those attempts combine to (as combine does).
const resultKinds = (counts) => RESULTS.filter((result) => (counts?.[result] ?? 0) > 0).join('+');
const combinedResult = (counts) => (counts?.fail ? 'fail' : counts?.unknown || !counts?.pass ? 'unknown' : 'pass');

// The selection check of a full run: for each package that ran and that a
// run of the affected packages only would have left out, because its build
// identity decides and it has a reference among the earlier runs, the gating
// results of this run beside the reference's, check by check, over all
// attempts. A check whose attempts do not show the same results in both, a
// pass where there was a fail, a fail among passes, an unknown, is a miss:
// the result changed although the build identity did not. Returns { judged:
// [ids], misses: [{ case, reference, checks: [{ check, before, after,
// before_counts, after_counts }] }] }.
function selectionCheck(outcomes, referenceFor) {
  const judged = [];
  const misses = [];
  for (const outcome of outcomes) {
    const reference = referenceFor(outcome.id);
    if (!reference) continue;
    judged.push(outcome.id);
    const differing = outcome.results.filter((entry) => entry.role === 'gating' && resultKinds(reference.counts[entry.id]) !== resultKinds(outcome.counts[entry.id]))
      .map((entry) => ({ check: entry.id, before: combinedResult(reference.counts[entry.id]), after: combinedResult(outcome.counts[entry.id]),
        before_counts: reference.counts[entry.id] ?? null, after_counts: outcome.counts[entry.id] ?? null }));
    if (differing.length) misses.push({ case: outcome.id, reference: reference.run.run_id, checks: differing });
  }
  return { judged, misses };
}

function recordRun(repo, name, options, session, held, joined = null) {
  const backend = options.env ?? 'docker';
  const preview = options.planUpload === true;
  const reviewed = preview || (!session.source && options.approvedPlan !== undefined);
  const uploadTools = reviewed ? runnerTools() : null;
  if (!preview && uploadTools?.gaps.length) throw blocked(uploadTools.gaps[0].message, repo, name, uploadTools.gaps);
  const modelAccess = modelSelection(repo, options);
  const modelConfig = modelAccess?.baseUrl || modelAccess?.mapping ? digest(JSON.stringify(modelAccess)) : null;
  if (!['docker', 'daytona', 'instabox'].includes(backend)) throw new Error('--env must be docker, instabox or daytona.');
  if (options.browserOrigin !== undefined && (backend !== 'instabox' || options.unavailable !== undefined)) {
    throw new Error('--browser-origin requires an InstaBox run with --env instabox.');
  }
  const cloud = backend !== 'docker';
  if (cloud && options.affected) throw new Error('--affected requires local Docker build identities. Choose a full cloud run or use --case.');
  // --affected leaves the choice of packages to the CLI, on the code the run
  // is of: it names no package, and it is never a base record.
  if (options.affected) {
    const given = [...(options.case?.length ? ['--case'] : []), ...(options.baseline ? ['--baseline'] : []), ...(options.unavailable !== undefined ? ['--unavailable'] : [])];
    if (given.length) {
      throw blocked('--affected goes with no other choice of packages.', repo, name, [{ code: 'affected_flag_conflict', kind: 'artifact', owner: 'agent', layer: 'package', flags: given,
        message: `--affected picks the packages itself, on the code the run is of: those whose build identity does not decide, and those with no earlier run that holds complete results under it. So it takes no ${given.join(', no ')}: --case names the packages itself, and a base record describes the code before the change and runs every package.` }]);
    }
  }
  const trial = options.trial === true;
  if (trial && options.baseline) throw new Error('--trial and --baseline are two kinds of run: a trial is never a baseline.');
  const side = trial ? 'trial' : options.baseline ? 'base' : 'head';
  if (options.unavailable !== undefined && (side !== 'base' || !UNAVAILABLE.includes(options.unavailable))) {
    throw new Error(`--unavailable belongs to --baseline and must be one of ${UNAVAILABLE.join(', ')}.`);
  }
  if (options.expect && (side !== 'base' || options.unavailable)) throw new Error('--expect belongs to a baseline that actually runs.');
  if (options.unavailable !== undefined && options.case?.length) throw new Error('--unavailable records that nothing could run for the whole change; it takes no --case.');
  // A record that nothing could run describes the code in the working
  // directory, and nothing is built for it.
  if (options.atStart && (side === 'head' || options.unavailable !== undefined)) {
    throw new Error('--at-start belongs to a baseline or a trial that runs: it rebuilds the start code of the change\'s first unaccepted loop outside the project and runs there. A record that nothing could run (--unavailable) describes the code in the working directory.');
  }
  if (options.attempts !== undefined && (!Number.isInteger(options.attempts) || options.attempts < 1)) throw new Error('--attempts is a whole number of 1 or more.');
  if ((options.approvedBy === undefined) !== (options.ref === undefined) || [options.approvedBy, options.ref].some((value) => value !== undefined && !filled(value))) {
    throw new Error('--approved-by and --ref go together: who approved what this run costs, and where they said so.');
  }
  if (options.allPackages && side !== 'head') throw new Error('--all-packages belongs to a head run: a final run then runs every package after a failure.');
  checkJobs(options);
  allowedNames(options);
  withoutNames(options);
  const evals = validateEval(repo, name, { proofProvider: backend === 'daytona' || options.unavailable !== undefined ? undefined : backend });
  const root = eddDirectory(repo, name);
  const runs = path.join(root, 'runs');
  const harnessDirectory = kitDirectory(repo);
  let harness = {};
  try { harness = readJSON(path.join(harnessDirectory, 'harness.json')); } catch { /* optional */ }
  // A trial needs the Spec export and packages that are structurally valid;
  // what else the change still lacks does not stop it. Other runs need the
  // change as a whole in order.
  if (trial) {
    const blocking = evals.gaps.filter((gap) => !gap.case && !COVERAGE_GAPS.includes(gap.code));
    if (blocking.length || !evals.spec) {
      throw blocked(`A trial needs an exported Spec and valid packages: ${blocking.map((gap) => gap.message).join('; ') || 'no Spec export is recorded'}`, repo, name, blocking);
    }
  } else {
    const blocking = evals.gaps.filter((gap) => gap.code !== 'integration_pending');
    if (blocking.length) throw blocked(`Eval packages are not ready: ${blocking.map((gap) => gap.message).join('; ')}`, repo, name, blocking);
  }
  // In the light tier, a line this change fixes is proved able to fail by its
  // real failure before the change, so an existing project records a real
  // baseline: one declared unavailable proves nothing.
  if (side === 'base' && options.unavailable && evals.tier?.readiness === 'light' && requireProject(repo).mode === 'existing') {
    throw blocked('The light tier needs a baseline that runs.', repo, name, [{ code: 'light_baseline_required', kind: 'artifact', owner: 'agent', layer: 'baseline',
      message: `This change is held to the light tier, where a line the change fixes is proved able to fail by its real failure before the change, so an existing project records a baseline that runs, not --unavailable ${options.unavailable}. An unavailable baseline is allowed in the full tier, which the user can confirm with \`eval confirm --tier full\`.` }]);
  }
  const spec = { id: name, sha256: evals.spec };
  let liveCatalog;
  const catalogForRun = () => {
    if (uploadTools?.gaps.length) throw blocked(uploadTools.gaps[0].message, repo, name, uploadTools.gaps);
    return liveCatalog ??= cloudCatalog();
  };
  const pinnedServices = backend === 'instabox' && !options.unavailable &&
    changeRuntime(repo, name)?.runtime.services?.some((entry) => entry.service_version);
  const runtimeCatalog = pinnedServices && !preview ? catalogForRun() : undefined;
  // Pinned services can be inventoried offline. Only submission can establish
  // that the current catalog and runtime still satisfy them.
  const deferCatalog = preview && pinnedServices;
  const prepared = changeRuntime(repo, name, { check: options.atStart || options.unavailable || deferCatalog ? null : 'candidate', catalog: runtimeCatalog });
  if (joined && joined.runtime !== prepared?.digest) throw new Error('The joined runtime changed before the run started.');
  const all = readRuns(runs);
  const earlier = all.filter((run) => run.spec_snapshot?.sha256 === spec.sha256);
  const usable = earlier.filter(usableRun);
  const recorded = activeLoop(repo, name, spec.sha256);
  // Once the user abandoned the change after its loop started, that loop no
  // longer holds the change: a head run or a trial is made outside any loop,
  // and a head run compares with the latest valid baseline.
  let loop = recorded && side !== 'base' && abandonedSince(repo, name, recorded.started_at) ? null : recorded;
  let inLoop = Boolean(loop) && side !== 'base';
  // The status of that loop, read once, when a head run or a trial needs it.
  let loopNow = null;
  const statusNow = () => (loopNow ??= loopStatus(repo, name));
  // A trial on the start code (--at-start) runs none of the change's code, so
  // a loop that ended does not refuse it: it runs outside any loop.
  if (trial && options.atStart && inLoop && loopPhase(statusNow()) === 'ended') {
    loop = null;
    inLoop = false;
    loopNow = null;
  }
  // Once the latest loop of this change ended without the user's acceptance,
  // its head runs and trials of the application code wait for a new loop the
  // user agreed to, or for the user to abandon the change: a new Spec export
  // does not lift that. When the run would be made in that loop, the loop's
  // own end comes beside the lock, with its reason, owner and layer, as loop
  // status names it for a head run.
  if (side === 'head' || (trial && !options.atStart)) {
    const lock = changeLock(repo, name, { spec: spec.sha256 });
    if (lock) {
      const end = inLoop ? headRunGap(statusNow()) : null;
      throw blocked([lock.message, end?.message].filter(Boolean).join(' '), repo, name, [lock, ...(end ? [end] : [])]);
    }
  }
  // The checks the user confirmed for this Spec export, when they are the
  // packages as they are now. Its run plan is what a baseline runs.
  const confirmation = checksConfirmation(repo, name, spec.sha256);
  // The loop's checks confirmation gives its tier and the judge checks it
  // made gating.
  const loopEntry = inLoop && loop.checks_confirmation && !confirmation.gap ? confirmationById(confirmation.entries, loop.checks_confirmation.id) : null;
  if (joined && (!confirmation.current || evals.spec !== joined.spec)) {
    throw blocked('The sealed eval needs a current reviewed plan.', repo, name, [confirmation.gap ?? confirmation.unconfirmed ?? { code: 'parallel_plan_missing', layer: 'confirmation', kind: 'artifact', owner: 'agent', message: 'Record the evaluator review for the frozen Spec and packages.' }]);
  }
  const parallel = joined ? { ...joined, plan: confirmation.current.id } : null;
  if (parallel) {
    // A later candidate can reach the same destination. Look across this
    // change, including older joins, before dispatching any more live work.
    const index = readRunIndex(runs);
    if (index.broken.length) throw new Error('The candidate run index has unreadable entries. Restore it before running again.');
    const retried = new Set([...index.runs.values()].map((entry) => entry.start?.parallel?.retry_after).filter(Boolean));
    const interrupted = all.filter((run) => run.parallel && (isInterrupted(run) || isLost(run)) && !retried.has(run.run_id));
    const uncertain = interrupted.filter((run) => run.parallel.live_cases?.length);
    const prior = interrupted.find((run) => run.run_id === options.retryAfter);
    if (options.retryAfter !== undefined && (!prior || !options.approvedBy || !options.ref)) throw new Error('--retry-after needs an outstanding interrupted or lost run, --approved-by NAME and --ref pointing to reconciliation of its effects.');
    if (uncertain.length && !prior) {
      throw blocked('A prior candidate may have produced external effects.', repo, name, [{ code: 'parallel_reconciliation_required', layer: 'ledger', kind: 'business', owner: 'user',
        runs: uncertain.map((run) => run.run_id), message: 'Check the external destinations and surviving run evidence. To authorize a new attempt, name the prior run with --retry-after RUN --approved-by NAME --ref REF.' }]);
    }
    if (prior) {
      if (uncertain.some((run) => run.run_id !== prior.run_id)) throw new Error('Multiple outstanding live runs need individual reconciliation before another dispatch.');
      parallel.retry_after = prior.run_id;
    }
  }
  const pinned = loop ? usable.find((run) => run.run_id === loop.baseline && (run.side === 'base' || (loop.repair_from === run.run_id && parallelDisposition(run) === 'repair'))) ?? null : null;
  // Inside a loop, a head run and a trial follow the run plan of the loop's
  // baseline: the plan loop start fixed and loop status reports. A baseline
  // recorded before run plans ran every package its number of times, and so
  // does every run of a loop on it.
  const fixed = inLoop ? planOf(pinned) : null;
  // The tier of the loop a run is made in: that of the loop's checks
  // confirmation, else the one loop.json recorded, else full.
  const tier = inLoop ? loopEntry?.run_plan?.tier ?? loop.tier ?? 'full' : parallel ? confirmation.current.run_plan?.tier ?? 'full' : null;
  const planWarnings = [];
  // The run plan of a loop is fixed: a flag that gives the plan's own value is
  // taken, another value is refused before anything runs. In the light tier
  // every package runs once, so --attempts changes nothing there.
  if (inLoop && fixed) {
    const planAgent = fixed.agent ?? harness.agent ?? null;
    const differs = [
      ...(options.attempts !== undefined && tier !== 'light' && options.attempts !== (fixed.attempts ?? null) ? [{ key: 'attempts', given: options.attempts, plan: fixed.attempts ?? null }] : []),
      ...(options.agent !== undefined && options.agent !== planAgent ? [{ key: 'agent', given: options.agent, plan: planAgent }] : []),
      ...(options.model !== undefined && options.model !== (fixed.model ?? null) ? [{ key: 'model', given: options.model, plan: fixed.model ?? null }] : []),
    ];
    if (differs.length) {
      throw blocked('The run plan of this loop is fixed.', repo, name, [{ code: 'run_plan_fixed', kind: 'artifact', owner: 'agent', layer: 'loop', differs,
        plan: { attempts: fixed.attempts ?? null, agent: planAgent, model: fixed.model ?? null, tier },
        message: `A loop runs for this Spec export, and its run plan is fixed by its checks confirmation: ${confirmedPlan(fixed)}${tier === 'light' ? ', light tier' : ''}. This run gives ${differs.map((entry) => `${entry.key} ${entry.given}`).join(', ')}. Another plan is the user's decision, recorded with \`eval confirm\`, and a confirmation of another plan ends the loop.` }]);
    }
    if (options.attempts !== undefined && tier === 'light') planWarnings.push(`In the light tier ${sealedSchedule(evals.cases)}, so --attempts ${options.attempts} changes nothing.`);
  }
  // A head run or a trial of a loop that ended, that a stop holds for, or
  // whose budget is used up is refused before any folder, Docker or Harbor.
  // Once the user accepted the loop, head runs go on. The same status says
  // whether a full run is a screen run or the final run.
  if (inLoop) statusNow();
  const refusal = loopNow ? headRunGap(loopNow) : null;
  if (refusal) throw blocked(refusal.message, repo, name, [refusal]);
  // A loop the user's acceptance still covers takes head runs and trials as
  // before, and its budget counts them as before: the result says so, with
  // what the loop has used once this run is made.
  const acceptedBudget = loopNow && loopPhase(loopNow) === 'done' && loopNow.loop?.budget
    ? { run: loopNow.acceptance?.run_id ?? null, budget: loopNow.loop.budget, used: loopNow.loop.used } : null;
  // --affected is refused once a full run of the loop of this Spec export
  // showed a result that changed while the build identity of its package did
  // not: there the identity does not tell which packages a change reaches.
  // And it is refused when the full run that is due is the final run, which
  // the plan runs whole. Both are read from loop status, as workflow status
  // reads them, so the three agree: the loop is the one loop status knows,
  // also after its acceptance and when it is known from its runs only
  // (loop.json gone), until the user abandons the change or a loop of
  // another export takes its place.
  if (options.affected) {
    let ofLoopNow = loopNow;
    if (!ofLoopNow) { try { ofLoopNow = loopStatus(repo, name); } catch { ofLoopNow = null; } }
    if (ofLoopNow && (ofLoopNow.loop?.spec !== spec.sha256 || ofLoopNow.abandoned)) ofLoopNow = null;
    if ((ofLoopNow?.selection?.blocked_by ?? []).includes('affected_miss')) {
      const missed = ofLoopNow.selection.misses ?? [];
      const where = [...new Set(missed.map((miss) => `${miss.case} in ${miss.run_id}`))];
      throw blocked('--affected is not offered in this loop.', repo, name, [{ code: 'affected_miss', kind: 'technical', owner: 'agent', layer: 'loop', misses: missed,
        message: `A full run of this loop gave a result that changed although the build identity of its package did not (${listed(where)}), so in this loop the build identity does not tell which packages a change can reach, and --affected is refused. \`run start\` runs every package.` }]);
    }
    if (side === 'head' && ofLoopNow?.final?.needed && ofLoopNow.final.pending) {
      throw blocked('The final run of this loop is due.', repo, name, [{ code: 'affected_final_run', kind: 'artifact', owner: 'agent', layer: 'loop', final_of: ofLoopNow.final.candidate ?? null,
        message: `The final run of screen run ${ofLoopNow.final.candidate} is due on this code, and a final run follows the loop's plan for every package: --affected would leave packages out. \`run start\` makes the final run.` }]);
    }
  }
  // A running loop pins its baseline: a later base run must not move the
  // reference every head run of that loop is compared with. Outside a loop a
  // run compares with the latest valid baseline, whatever base attempt came
  // after it.
  const outside = latestValidBaseline(earlier, spec.sha256);
  const base = side === 'base' ? null : loop ? pinned : parallel ? null : outside.base;
  if (side === 'head' && !base && !parallel) {
    const attempt = fullBaseRecords(earlier, spec.sha256).at(-1) ?? earlier.filter((run) => run.side === 'base').at(-1) ?? null;
    // The baseline this points at reads its expected results only from
    // --expect, so the file goes with the command when it is there.
    const expectations = existsSync(path.join(root, 'baseline-expectations.json')) ? `.genesis/edd/${name}/baseline-expectations.json` : null;
    throw blocked('No baseline is recorded for this Spec.', repo, name, [{ code: 'baseline_missing', kind: 'artifact', owner: 'agent', layer: 'baseline',
      ...(attempt ? { last_attempt: { run_id: attempt.run_id, why: baseAttemptWhy(attempt) } } : {}),
      message: `No baseline is recorded for this Spec export${attempt ? `: the last base attempt, ${attempt.run_id}, gives none because ${baseAttemptWhy(attempt)}` : ''}. A head run is compared with a baseline and is never promoted to one; \`run start --baseline${expectations ? ` --expect ${expectations}` : ''}\` records one${expectations ? ', with the expected results that file declares' : ''}, or \`--baseline --unavailable REASON\` that nothing could run yet. A trial (--trial) runs without one.` }]);
  }
  if (!loop && side !== 'base' && base && outside.later.length) {
    planWarnings.push(`The latest base attempt${outside.later.length === 1 ? '' : 's'} ${outside.later.map((run) => `${run.run_id} (${baseAttemptWhy(run)})`).join(', ')} gave no baseline, so this run compares with the baseline ${base.run_id}.`);
  }
  // Until a loop of this change is accepted, or the user abandons the change,
  // the code before the change is the start code of its first unaccepted
  // loop, whatever Spec export it ran for. Every base record, one that runs
  // or one that declares a baseline unavailable, describes that code, never
  // code a loop has already changed.
  const pin = side === 'base' || (trial && options.atStart) ? pinnedStart(repo, name) : null;
  // --at-start rebuilds that start code, so there must be one.
  if (options.atStart && !pin) {
    throw blocked('There is no start code to rebuild.', repo, name, [{ code: 'start_code_unknown', kind: 'artifact', owner: 'agent', layer: 'code',
      message: '--at-start runs on the start code of the change\'s first unaccepted loop, and there is none: no loop has started for this change, its loop was accepted, the user abandoned the change, or loop.json records no start code. Without --at-start a run describes the code in the working directory.' }]);
  }
  if (side === 'base' && pin && !options.atStart && sameCode(codeSnapshot(repo).snapshot, pin.start, repo) !== true) {
    const before = usable.find((run) => run.run_id === pin.loop.baseline) ?? null;
    throw blocked('The code changed since the change\'s first unaccepted loop started.', repo, name, [{ code: 'baseline_after_change', kind: 'artifact', owner: 'agent', layer: 'baseline',
      start_code: restoreHint(name, pin.loop, before),
      message: `Until a loop of this change is accepted or the user abandons the change, every base record goes on the start code of its first unaccepted loop, ${restoreHint(name, pin.loop, before)}, and the working directory holds other code. A base record on other code would describe the change, not the code before it. \`--at-start\` rebuilds the start code outside the project and leaves the working directory as it is; a record that nothing could run (--unavailable) describes the working directory, so it needs that code there.${recoveredText(pin.loop)}` }]);
  }
  // accepted.json is committed, so a fresh clone holds it while loop.json and
  // the runs stay on the machine that made them. A base record on the code
  // the user accepted for this Spec export would describe the change.
  const holding = side === 'base' && !options.atStart ? acceptedHolding(repo, name, spec.sha256) : null;
  if (holding) throw blocked('This code holds the accepted change.', repo, name, [holding]);
  // Whether the loop of this Spec export has ended or stopped, for what a
  // base record says of it.
  const loopEnded = side === 'base' && loop ? phaseOf(repo, name) === 'ended' : false;
  // Each package with its checks.json, and its checks as a run counts them: a
  // judge check is gating only when the confirmation the run follows made
  // its line gating.
  const judgeSource = inLoop ? loopEntry : confirmation.current;
  const judgeGating = Array.isArray(judgeSource?.judge_gating) ? judgeSource.judge_gating : [];
  const cases = evals.cases.map((item) => {
    const directory = path.join(root, 'evals', item.id);
    let declaredChecks = null;
    try { declaredChecks = readJSON(path.join(directory, 'tests/checks.json')); } catch { /* listed by validation */ }
    const merged = declaredChecks && typeof declaredChecks === 'object' ? { ...item, directory, ...declaredChecks } : { ...item, directory, checks: [], unreadable: true };
    return { ...merged, checks: runChecks(item.id, merged, judgeGating) };
  });
  for (const id of options.case ?? []) if (!cases.some((item) => item.id === id)) throw new Error(`No package named ${id}.`);
  // A partial run is for a quick look during a change. It never passes, and
  // a partial base record never becomes a loop's baseline.
  const chosen = (item) => !options.case?.length || options.case.includes(item.id);
  const stale = (item) => evals.gaps.some((gap) => gap.case === item.id && gap.code === 'case_stale');
  let ready;
  let skipped;
  // Every package this kind of run can run, chosen or not.
  let runnable;
  if (trial) {
    const fit = (item) => !item.errors?.length && !item.unreadable && !draftBound(item) && !stale(item);
    runnable = cases.filter(fit);
    const unfit = cases.filter((item) => chosen(item) && !fit(item));
    if (options.case?.length && unfit.length) {
      throw blocked('A trial runs structurally valid packages of the Spec export.', repo, name, unfit.map((item) => (draftBound(item)
        ? { code: 'draft_bound', kind: 'artifact', owner: 'agent', layer: 'package', case: item.id, message: `${item.id} is written against a Spec draft: it can be proved, not run.` }
        : { code: 'case_invalid', kind: 'technical', owner: 'agent', layer: 'package', case: item.id,
          message: `${item.id} cannot run as it is: ${[...(item.errors ?? []), ...(item.unreadable ? ['tests/checks.json cannot be read'] : []), ...(stale(item) ? ['it was written for another Spec export'] : [])].join('; ')}.` })));
    }
    ready = cases.filter((item) => chosen(item) && fit(item));
    skipped = cases.filter((item) => chosen(item) && !fit(item)).map((item) => ({ case: item.id, reason: draftBound(item) ? 'draft_bound' : 'invalid' }))
      .concat(cases.filter((item) => !chosen(item)).map((item) => ({ case: item.id, reason: 'not_selected' })));
    if (!ready.length) {
      throw blocked('No package can run in a trial.', repo, name, [{ code: 'no_trial_case', kind: 'artifact', owner: 'agent', layer: 'package',
        message: 'A trial runs every structurally valid package of the Spec export, ready or not, and none is: `eval validate` lists what each package lacks.' }]);
    }
  } else {
    const draft = cases.filter((item) => chosen(item) && draftBound(item));
    if (options.case?.length && draft.length) {
      throw blocked('A package written against a Spec draft does not run.', repo, name, draft.map((item) => ({ code: 'draft_bound', kind: 'artifact', owner: 'agent', layer: 'package', case: item.id,
        message: `${item.id} is written against a Spec draft: it can be written and proved, but no run or confirmation takes it until it is bound to the Spec export (\`eval rebind\`).` })));
    }
    runnable = cases.filter((item) => item.integration?.state === 'ready' && !draftBound(item));
    ready = runnable.filter(chosen);
    skipped = cases.filter((item) => item.integration?.state !== 'ready' || draftBound(item))
      .map((item) => (draftBound(item) ? { case: item.id, reason: 'draft_bound' }
        : { case: item.id, reason: 'awaiting_integration', missing: item.integration?.missing ?? [], detail: item.integration?.detail ?? [] }))
      .concat(cases.filter((item) => item.integration?.state === 'ready' && !draftBound(item) && !chosen(item)).map((item) => ({ case: item.id, reason: 'not_selected' })));
  }
  // A finished package that waits only for `eval check`: a run skips it.
  const waitsCheck = skipped.filter((item) => item.reason === 'awaiting_integration' && item.missing?.length
    && item.missing.every((entry) => entry === 'check')).map((item) => item.case);
  // A head run with nothing to run would only record that; it is refused
  // before a folder is written, so it never counts as a run of a loop.
  if (side === 'head' && !ready.length) {
    const waiting = skipped.filter((item) => item.reason === 'awaiting_integration').map((item) => `${item.case} (${(item.detail ?? []).join('; ')})`);
    throw blocked(`No package is ready to run.${waiting.length ? ` Waiting: ${waiting.join(', ')}.` : ''}`, repo, name, [noRunnableCase(Boolean(loop), { unchecked: waitsCheck })]);
  }
  const executes = !options.unavailable && ready.length > 0;
  if (reviewed && !executes) throw cloudBlocked('upload_plan_not_ready');
  // A kit can describe a screen without authorizing a session. Only the
  // explicit run option may select it, for exactly one sealed package.
  let browserOrigin;
  if (options.browserOrigin !== undefined) {
    const item = ready.length === 1 && cases.filter(chosen).length === 1 ? ready[0] : null;
    const origin = item && screenCompatible(harness, item.journey_case);
    if (!origin || options.browserOrigin !== origin || !sealedOf(item.directory).value) {
      throw blocked('Cannot use the requested InstaBox live browser.', repo, name, [{
        code: 'capability_unavailable', kind: 'technical', owner: 'agent', layer: 'kit',
        message: 'Select one sealed case with desktop recording, genesis-screen-v1 and the exact read-only test account origin.',
      }]);
    }
    browserOrigin = origin;
  } else if (executes) {
    const hosted = backend === 'instabox';
    const gaps = ready.flatMap((item) => {
      const pages = liveBrowserNeeds(item.journey_case);
      if (!pages.length || (!hosted && !sealedOf(item.directory).value && !browserNetworkDisabled(item.directory))) return [];
      return pages.map(({ service }) => ({
        code: hosted ? 'capability_unavailable' : 'live_browser_unreachable', kind: 'technical', owner: 'agent',
        layer: 'kit', case: item.id, service,
        message: hosted ? 'A live page needs a supported screen kit and explicit --browser-origin for this run.'
          : 'This environment cannot connect a live browser from the sealed package.',
      }));
    });
    if (gaps.length) throw blocked(hosted ? 'InstaBox live browser access requires explicit authorization.'
      : 'The live browser is unreachable.', repo, name, gaps);
  }
  // Shared verifier code that differs from the kit's is refused before
  // anything runs.
  if (executes) {
    const mismatches = sharedMismatches(repo, name, ready.map((item) => item.id));
    if (mismatches.length) {
      const ids = mismatches.some((entry) => !entry.case) ? ready.map((item) => item.id) : [...new Set(mismatches.map((entry) => entry.case))];
      throw blocked('Shared verifier code differs from the kit\'s.', repo, name, ids.map((id) => sharedCodeGap(name, id,
        mismatches.filter((entry) => !entry.case || entry.case === id), repo)));
    }
  }
  // A finished package that waits only for `eval check` is skipped; a loop
  // starts only on a baseline that ran it.
  const unproved = side === 'base' && !options.unavailable ? waitsCheck : [];
  // --expect names a file relative to the project, as the commands workflow
  // status offers do, wherever run start runs; an absolute path stays as it is.
  const declared = expectations(options.expect ? path.resolve(repo, options.expect) : options.expect, cases);
  // A new project's baseline runs on an entry skeleton with no business
  // behavior, so every check is expected to fail there: a check that passes
  // shows behavior written before the loop (baseline_mismatch), and one that
  // cannot tell comes out unknown, which is no mismatch.
  if (side === 'base' && !options.unavailable && requireProject(repo).mode === 'new') {
    const unfit = cases.flatMap((item) => (Array.isArray(item.checks) ? item.checks : []).map((check) => ({ case: item.id, check: check.id,
      expected: declared.find((entry) => entry.case === item.id && entry.check === check.id)?.expected ?? null }))).filter((entry) => entry.expected !== 'fail');
    if (unfit.length) {
      const shown = unfit.map((entry) => `${entry.case}/${entry.check} (${entry.expected ?? 'no expectation'})`);
      throw blocked('A new project\'s baseline expects every check to fail.', repo, name, [{ code: 'expectation_not_fail', kind: 'artifact', owner: 'agent', layer: 'baseline',
        checks: unfit, message: `In a new project the baseline runs on an entry skeleton that starts the program and has no business behavior yet, so every check is expected to fail there; pass and any are refused. These checks expect otherwise: ${listed(shown)}. A check that cannot tell on the skeleton comes out unknown, which is no mismatch; one that passes there shows behavior written before the loop.` }]);
    }
  }
  let agent;
  let model;
  // A run of some packages only: those --case names, or those --affected
  // picks. Either way it is a partial run in everything that follows.
  const partial = Boolean(options.case?.length) || options.affected === true;
  const list = (ids) => ids.join(', ');
  let plan;
  // Inside a loop that needs a final run, a full run is a screen run or the
  // final run of the screen run named by finalOf; a trial in a loop is a
  // trial. Otherwise null.
  let role = trial && inLoop ? 'trial' : null;
  let finalOf = null;
  let passedFinal = null;
  const confirmed = ((side === 'base' && (executes || options.unavailable)) || (parallel && !inLoop)) ? confirmation.current : null;
  if (confirmed) {
    const confirmedRun = confirmed.run_plan ?? {};
    // A model the plan leaves out counts as a value; an agent it leaves out
    // comes from harness.json.
    const differs = [
      ...(options.attempts !== undefined && options.attempts !== (confirmedRun.attempts ?? null) ? [times(options.attempts)] : []),
      ...(options.agent !== undefined && (confirmedRun.agent ?? null) !== null && options.agent !== confirmedRun.agent ? [`agent ${options.agent}`] : []),
      ...(options.model !== undefined && options.model !== (confirmedRun.model ?? null) ? [`model ${options.model}`] : []),
    ];
    if (differs.length) {
      throw blocked(parallel ? 'This candidate would use a different plan from the sealed eval.' : 'This baseline would use another run plan than the user confirmed.', repo, name, [{ code: 'run_plan_differs', kind: 'artifact', owner: 'agent', layer: 'confirmation',
        confirmed: { attempts: confirmedRun.attempts ?? null, agent: confirmedRun.agent ?? null, model: confirmedRun.model ?? null }, given: differs,
        message: `The user confirmed ${confirmedPlan(confirmedRun)} for this Spec export (confirmed.json), and this baseline would use ${differs.join(', ')}. Another plan is the user's decision, recorded with \`eval confirm\`.` }]);
    }
    // The confirmed model runs as the user confirmed it, none included, so
    // the record never cites a confirmation for another model. An agent the
    // plan leaves out comes from harness.json.
    agent = options.agent ?? confirmedRun.agent ?? harness.agent ?? undefined;
    model = options.model ?? ('model' in confirmedRun ? confirmedRun.model : harness.model) ?? undefined;
    plan = { attempts: options.attempts ?? confirmedRun.attempts ?? null, pass_rule: 'all', agent: agent ?? null, model: model ?? null,
      source: 'confirmation', confirmation: confirmed.id, tier: confirmedRun.tier ?? 'full' };
  } else if (side === 'base') {
    // Once the confirmation no longer covers the packages as they are, as
    // after a fix to a package, the plan the user last confirmed for this
    // Spec export still stands where no flag gives another, with the agent and
    // the model of harness.json once it changed since, as eval confirm takes
    // them. The baseline records it as its own, never as a confirmation it
    // does not cover.
    const latest = confirmation.latest;
    let decided = {};
    const from = 'the plan the user last confirmed for this Spec export';
    if (latest?.run_plan) {
      const kitKept = (latest.kit?.files?.['harness.json'] ?? null) === (confirmation.snapshot.kit['harness.json'] ?? null);
      decided = kitKept ? latest.run_plan : { attempts: latest.run_plan.attempts ?? null };
    }
    // A model the plan names counts as a value, none included; an agent it
    // leaves out comes from harness.json.
    agent = options.agent ?? decided.agent ?? harness.agent ?? undefined;
    model = options.model ?? ('model' in decided ? decided.model : harness.model) ?? undefined;
    // The number of attempts of each package with a live dependency is the
    // user's: only a checks confirmation of this export settles it, never a
    // run's own --attempts.
    const needs = planNeeds(cases, ready, model);
    const known = needs.needed && Number.isInteger(decided.attempts) ? decided.attempts : null;
    if (needs.needed && known === null) throw blocked('The number of attempts is not decided.', repo, name, [attemptsUndecided(needs, model)]);
    plan = { attempts: options.attempts ?? known, pass_rule: 'all', agent: agent ?? null, model: model ?? null, source: 'baseline' };
    if (needs.needed && options.attempts !== undefined && options.attempts !== known) {
      planWarnings.push(`The user last confirmed ${times(known)} of each package with a live dependency for this Spec export, and this baseline runs ${times(options.attempts)}: a loop starts only on a baseline of the plan a confirmation records.`);
    }
    // What it took from that plan, said when it is more than harness.json
    // gives; a value harness.json gave is not named.
    const taken = [...(known !== null && options.attempts === undefined ? [{ text: `${times(known)} of each package with a live dependency` }] : []),
      ...(options.agent === undefined && (decided.agent ?? null) !== null ? [{ text: `agent ${decided.agent}`, beyond: decided.agent !== (harness.agent ?? null) }] : []),
      ...(options.model === undefined && 'model' in decided ? [{ text: `model ${decided.model ?? 'none'}`, beyond: (decided.model ?? null) !== (harness.model ?? null) }] : [])];
    if ((known !== null && options.attempts === undefined) || taken.some((entry) => entry.beyond)) {
      const and = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]);
      planWarnings.push(`This baseline takes ${and(taken.map((entry) => entry.text))} from ${from}. The user's checks confirmation does not cover the packages as they are, so the baseline records them as its own.`);
    }
    if (options.attempts !== undefined && !needs.live.length) {
      const fixed = sealedSchedule(ready, model);
      planWarnings.push(`No package declares a live dependency, so ${fixed}. The baseline keeps --attempts ${options.attempts} for a package that declares one later.`);
    }
    if (needs.undeclared.length) {
      planWarnings.push(`${declare(needs.undeclared)} no live dependency although the agent runs with model ${model}, so ${they(needs.undeclared)} ${needs.undeclared.length === 1 ? 'runs' : 'run'} once.`);
    }
    // A baseline without the user's confirmation runs, but no loop starts on it until they confirm.
    const why = confirmation.gap ?? confirmation.unconfirmed;
    if (why) planWarnings.push(why.message);
  } else if (inLoop) {
    plan = fixed ?? planOf(base);
    agent = fixed ? fixed.agent ?? harness.agent ?? undefined : options.agent ?? harness.agent ?? undefined;
    model = fixed ? fixed.model ?? undefined : options.model ?? harness.model ?? undefined;
    // A full run of a loop that needs a final run is a screen run, unless
    // loop status names a passing, reviewed screen run whose final run is
    // still due on this code: then it is that final run. A final run of
    // this code that passed already is the one to accept.
    if (side === 'head' && !partial) {
      const { final } = loopNow;
      role = !final.needed ? null : final.pending ? 'final' : 'screen';
      if (role === 'final') finalOf = final.candidate;
      passedFinal = role === 'screen' ? final.finals.find((entry) => entry.verdict === 'pass')?.run_id ?? null : null;
    }
  } else if (side === 'head') {
    plan = planOf(base);
    agent = options.agent ?? harness.agent ?? undefined;
    model = options.model ?? harness.model ?? undefined;
    const liveReady = ready.filter((item) => isLive(item.dependencies)).map((item) => item.id);
    if (!partial && options.attempts === undefined && liveReady.length && plan.attempts === null && !plan.uniform) {
      planWarnings.push(`${declare(liveReady)} a live dependency, but the baseline ${base.run_id} fixed no number of attempts, so ${they(liveReady)} ran once.`);
    }
    if (plan.uniform && base.is_baseline && !partial) {
      planWarnings.push(`The baseline ${base.run_id} was recorded before runs followed a run plan, so every package runs ${plan.attempts === 1 ? 'once' : `${plan.attempts} times`}, as it did there.`);
    }
  } else {
    // A trial outside a loop takes the agent and the model the user last
    // confirmed for this export, else those of harness.json, and runs each
    // package once unless --attempts says otherwise.
    const decided = confirmation.latest?.run_plan ?? {};
    agent = options.agent ?? decided.agent ?? harness.agent ?? undefined;
    model = options.model ?? ('model' in decided ? decided.model : harness.model) ?? undefined;
    plan = { attempts: options.attempts ?? 1, pass_rule: 'all', agent: agent ?? null, model: model ?? null, source: 'trial' };
  }
  // Said of the packages that run: with --affected they are known only once
  // the images are built.
  const undeclaredNote = (items) => {
    if (side === 'base') return;
    const undeclared = planNeeds([], items, model).undeclared;
    if (undeclared.length && !plan?.uniform) {
      planWarnings.push(`${declare(undeclared)} no live dependency although the agent runs with model ${model}, so ${they(undeclared)} ran once.`);
    }
  };
  if (!options.affected) undeclaredNote(ready);
  // A run that calls a model, through a package with a live dependency or
  // with a model the agent runs with, costs the user money. Before any checks
  // confirmation of this export records the user's plan, that spending is
  // the user's decision too: --approved-by and --ref record who approved it
  // and where. eval review lists such runs.
  // With --affected the approval is asked for the packages that run, once
  // they are known, and never for a run that runs nothing.
  const approval = options.approvedBy !== undefined ? { by: options.approvedBy.trim(), ref: options.ref.trim(), at: new Date().toISOString() } : null;
  const callsModel = items => executes && Boolean(model || modelAccess || items.some(liveCase));
  const needsApproval = items => callsModel(items) && !(!modelAccess && confirmation.latest && confirmation.latest.confirmed?.actor !== 'evaluator');
  const costGate = (items, counts = perCase) => {
    if (!needsApproval(items) || approval) return;
    const live = items.filter(liveCase).map((item) => item.id);
    throw blocked('Model use for this run needs approval.', repo, name, [{ code: 'cost_unapproved', kind: 'business', owner: 'user', layer: 'confirmation',
      model: modelAccess?.mapping?.name ?? model ?? null, live,
      ...(modelAccess ? { provider: modelAccess.provider, api_root: modelAccess.baseUrl ?? 'provider default', source: modelAccess.source,
        scope: side, cases: items.length, attempts_by_case: Object.fromEntries(items.map(({ id }) => [id, counts[id]])),
        total_attempts: items.reduce((sum, { id }) => sum + counts[id], 0), loop_max_cost_usd: plan?.budget?.max_cost_usd ?? null } : {}),
      message: modelAccess ? 'Approve this run’s scope and possible provider charges with --approved-by NAME --ref REF. Attempts are not model call counts. No USD estimate required. A Loop cost limit applies to reported cost after runs, not a separate baseline; only the provider can enforce a hard cap.' : `This run calls a model (${[...(model ? [`model ${model}`] : []), ...(live.length ? [`${declare(live)} a live dependency`] : [])].join('; ')}) and no checks confirmation of this Spec export records the user's plan yet, so its cost is the user's decision: --approved-by NAME --ref REF records who approved it and where they said so. \`eval review\` lists such runs for the user.` }]);
  };
  // The attempts each package makes in this run. A trial makes one unless
  // --attempts says, and inside a loop it follows the loop's plan as a
  // partial run does.
  const perCase = Object.fromEntries(ready.map((item) => [item.id, trial
    ? (inLoop ? attemptsFor(item, plan, { partial: true, attempts: options.attempts }) : options.attempts ?? 1)
    : attemptsFor(item, plan, { partial, attempts: options.attempts, role })]));
  if (options.launchCases && Object.entries(perCase).some(([id, n]) => !options.launchCases.includes(id) || n > options.attempts)) {
    throw cloudBlocked('launch_scope_changed');
  }
  if (!options.affected && !session.source && !reviewed) costGate(ready);
  const attempts = trial ? options.attempts ?? 1
    : role === 'screen' || (partial && options.attempts === undefined) ? 1 : options.attempts ?? plan.attempts ?? 1;
  // A final run runs first the packages whose gating checks failed before,
  // in any run of this Spec export, so a failure shows as soon as it can.
  let order = ready;
  if (role === 'final') {
    const gatingOf = new Map(cases.map((item) => [item.id, new Set(item.checks.filter((check) => check.role === 'gating').map((check) => check.id))]));
    const failedBefore = new Set(sameCodeResults(repo, runs, spec.sha256, earlier)
      .filter((entry) => entry.result === 'fail' && gatingOf.get(entry.case)?.has(entry.check)).map((entry) => entry.case));
    order = [...ready.filter((item) => failedBefore.has(item.id)), ...ready.filter((item) => !failedBefore.has(item.id))];
  }
  let tools = { harbor: null };
  if (executes) {
    if (typeof agent !== 'string' || !agent) {
      throw blocked('No agent adapter is configured.', repo, name, [{ code: 'harness_missing', kind: 'artifact', owner: 'agent', layer: 'kit',
        message: 'No evaluated agent is named for Harbor: --agent, or .genesis/edd/harness/harness.json with {"agent": "module:Class"}, names it.' }]);
    }
    tools = uploadTools ?? runTools(backend);
    if (!preview && tools.gaps.length) throw blocked(tools.gaps.map((gap) => gap.message).join(' '), repo, name, tools.gaps);
  }
  // How many packages run at the same time, and the packages that run alone
  // whatever that number is, each with why.
  const jobs = executes ? jobsOf(options, tools) : null;
  const aloneOf = (items) => new Map(jobs?.value > 1 ? items.map((item) => [item.id, aloneReasons(item.directory, item.dependencies, jobs)]).filter(([, reasons]) => reasons.length) : []);
  let alone = aloneOf(order);
  // Which host variables Harbor may read for these packages.
  // A package may name its own adapter in a harness.json at its root; it
  // runs with that one whatever the plan's agent is, and its run_digest
  // covers that file.
  const agentOf = (item) => (item.adapter?.from === 'package' && typeof item.adapter.agent === 'string' && item.adapter.agent.trim() ? item.adapter.agent.trim() : agent);
  const hostOf = (items) => hostEnvironment(repo, items.map((item) => {
    const needs = liveNeeds(item, packageDeclarations(repo, item.directory, agentOf(item)).variables.map((v) => v.name));
    // Only the selected provider is satisfied via the VM gateway. Other live needs
    // and every declared host variable keep their original consent checks.
    if (needs && modelAccess) needs.names = needs.names.filter((v) => v !== MODEL_PROVIDER_ENV[modelAccess.provider] && !Object.values(modelAccess.mapping?.env ?? {}).includes(v));
    return { directory: item.directory, agent: agentOf(item), needs };
  }), options);
  let host = hostOf(order);
  if (backend === 'instabox' && executes && (host.declared.length || (browserOrigin && host.live_missing.length))) {
    throw blocked('Hosted runs accept sealed packages only.', repo, name, [{ code: 'instabox_host_variable', kind: 'technical', owner: 'agent',
      layer: 'package', message: 'The hosted runner cannot forward host credentials or live dependencies.' }]);
  }
  if (backend === 'daytona' && host.declared.some((key) => key.startsWith('DAYTONA_'))) {
    throw blocked('Daytona configuration belongs to the runner.', repo, name, [{ code: 'daytona_host_variable', kind: 'technical', owner: 'agent', layer: 'package',
      message: 'Remove DAYTONA_* declarations from the task. Harbor needs its provider credentials on the host only.' }]);
  }
  // A declaration Harbor would stop for is refused before anything starts:
  // no image is built, and no run is recorded or counted. So is a run in
  // which a package with a live dependency would go without a credential it
  // needs, unless the user named it with --without-env.
  const hostStops = executes ? [...hostGaps(host, 'This run', { inLoop }), ...liveGaps(host, 'This run', { inLoop })] : [];
  if (hostStops.length) {
    throw blocked(hostStops.every((gap) => gap.code === 'live_env_withheld')
      ? 'A package with a live dependency would run without a credential it needs.' : 'Harbor cannot resolve a host variable these packages declare.', repo, name, hostStops);
  }

  if (parallel && !parallel.retry_after && !inLoop && !partial) {
    const earlierRun = earlier.findLast((run) => run.parallel?.join === parallel.join && run.scope === 'full');
    if (earlierRun && ['review', 'repair'].includes(parallelDisposition(earlierRun)) && earlierRun.parallel.plan === parallel.plan
      && (earlierRun.environment_ref?.backend ?? 'docker') === backend
      && (earlierRun.environment_ref?.model_provider ?? null) === (modelAccess?.provider ?? null)
      && (earlierRun.environment_ref?.model_config_sha256 ?? null) === modelConfig
      && earlierRun.environment_ref?.harbor === tools.harbor && JSON.stringify(earlierRun.host_env) === JSON.stringify(hostRecord(host))) {
      verifyCandidateRecord(repo, name, earlierRun);
      if (preview) return { status: 'preview', execution_status: 'not_run', upload_authorized: false,
        reused: true, run_id: earlierRun.run_id, next: 'This candidate already has a result. Read it with run show.' };
      if (reviewed) throw cloudBlocked('upload_plan_changed');
      return { ...earlierRun, directory: path.join(runs, earlierRun.run_id), reused: true, disposition: parallelDisposition(earlierRun) };
    }
  }
  // The start code rebuilt outside the project, before any run folder: a
  // rebuild that does not give the start code is refused, and so is an
  // environment that would read the working directory by a path of its own.
  if (options.atStart) {
    const reads = projectReads(repo, name, ready.map((item) => item.id));
    if (reads.length) {
      throw blocked('An environment reads the working directory.', repo, name, [{ code: 'working_tree_read', kind: 'artifact', owner: 'agent', layer: 'package',
        reads, message: `--at-start builds every image from the rebuilt start code, which \${GENESIS_EDD_REPO} names, but ${reads.map((entry) => `${entry.file} reads ${entry.path}`).join('; ')}: a path into the project outside .genesis/, or one this cannot resolve, so that part would come from the working directory, which holds the change.` }]);
    }
  }
  const rebuilt = options.atStart ? rebuildStart(repo, name, pin, held) : null;
  if (rebuilt && prepared && !deferCatalog) changeRuntime(repo, name, { check: 'candidate', source: rebuilt.tree, catalog: runtimeCatalog });
  // A package builds from the rebuilt code with the kit as it is now.
  if (rebuilt) overlayCurrent(repo, rebuilt.tree);
  // The code this run executes: the rebuilt start code, whose snapshot is the
  // loop's start code, or the working directory. Its patch, which restores
  // what the commit does not hold, is written before the run folder: a base
  // record whose code cannot be restored is refused, since no loop could
  // start from it.
  const code = rebuilt ? { version: rebuilt.version, snapshot: rebuilt.snapshot } : codeSnapshot(repo);
  if (parallel && code.snapshot.digest !== parallel.candidate) throw new Error('The candidate changed after submission.');
  let patchFile = rebuilt?.patch ?? null;
  let patchError = null;
  if (!rebuilt) {
    const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-patch-')));
    held.push(scratch);
    const saved = savePatch(repo, code.snapshot, path.join(scratch, 'code.patch'));
    patchError = saved.error;
    patchFile = saved.patch ? path.join(scratch, saved.patch) : null;
  }
  if (patchError && side === 'base') {
    throw blocked('The code of this base record could not be saved.', repo, name, [{ code: 'code_unrestorable', kind: 'technical', owner: 'agent', layer: 'code',
      message: `code.patch could not be written (${patchError}), so the code of this base record could not be restored from its commit, and no loop could start from it.` }]);
  }
  // The package and kit files this run executes, as they are at its start.
  const evalStart = evalSnapshot(repo, name);
  // The code, the packages and the kit are watched from here on, before any
  // image is built: an edit made while the images below build, even one put
  // back, shows as a change during the run, so no build identity is taken
  // for code the run's snapshot does not describe.
  const look = executes ? watchRun(repo, name, code.snapshot, evalStart, rebuilt) : null;
  // The build identity of every package this run could run, those it leaves
  // out included, worked out before the run gets a folder: the image of each
  // build a package declares, built here from the code the run executes, and
  // the host files its environment mounts. A run that executes nothing
  // builds nothing. The identity is recorded beside the results and decides
  // nothing about them: the same code stays the whole repository's digest.
  const localBuild = executes && !cloud;
  if (localBuild) progress(`building the images of ${runnable.length} ${runnable.length === 1 ? 'package' : 'packages'} to read ${runnable.length === 1 ? 'its' : 'their'} build identity`);
  const identity = localBuild ? packageIdentities(repo, runnable, { tree: rebuilt?.tree ?? repo, timeout: options.timeout ?? 30 }) : null;
  // Each build that gives an image is made twice, the second time from
  // Docker's cache, so the calls are more than the builds.
  if (identity) progress(`build identity: ${identity.builds} ${identity.builds === 1 ? 'build' : 'builds'}, ${identity.calls} ${identity.calls === 1 ? 'call' : 'calls'} of docker build, in ${identity.seconds} s`);
  const buildDigest = identity ? buildDigests(identity.identities) : null;
  const digests = Object.fromEntries(cases.map((item) => [item.id, item.task_digest]));
  // What the run executes of each package, which leaves the fixtures out.
  const runDigests = casesDigests(cases).run_digest;
  // The reference of a package among the runs before this one, as the
  // package, the plan, Harbor and its build identity are in this run.
  const asNow = (item) => ({ task: digests[item.id] ?? null, run: runDigests[item.id] ?? null, agent: agentOf(item), model,
    harbor: tools.harbor, build: buildDigest?.[item.id] ?? null });
  const referenceFor = (item) => referenceOf(runs, earlier, item, asNow(item));
  // How this run chose its packages: by name (--case), by their build
  // identity (--affected), or not at all.
  const selection = options.affected ? 'affected' : options.case?.length ? 'case' : null;
  // --affected, with the identities known and before anything is spent: no
  // approval, folder or index entry yet. A package is not affected when its
  // build identity decides and it has a reference: its containers are made
  // of what they were made of in that run, so the run leaves it out and
  // names the reference. Every other package is affected and runs, with why:
  // the reasons its identity does not decide, or, when it decides,
  // build_changed or no_reference. build_changed: an earlier run would be
  // its reference but for the build digest, so what differs is what its
  // containers are made of, as after an edit to a file its image copies; the
  // entry names the latest such run and its digest (earlier_build).
  // no_reference: no earlier run ran this package this way at all. A package
  // left out gets no result from this run: its reference holds results of
  // the code that run ran.
  let notRun = [];
  let affectedNow = [];
  if (options.affected) {
    const pool = sameCodeResults(repo, runs, spec.sha256, earlier);
    const judged = ready.map((item) => {
      const facts = identity.identities[item.id];
      const reference = facts?.decides ? referenceFor(item) : null;
      const before = facts?.decides && !reference ? referenceOf(runs, earlier, item, asNow(item), { otherBuild: true })?.run ?? null : null;
      return { item, reference, before, reasons: !facts?.decides ? facts?.reasons ?? [] : reference ? [] : [before ? 'build_changed' : 'no_reference'] };
    });
    const affected = judged.filter((entry) => !entry.reference);
    // An affected package as the result lists it. One whose build changed
    // names the earlier run and the digest it had there; when that run ran
    // the code this run is of, by the identity of the whole repository, the
    // build identity is another although the code is not (same_code).
    const ranThisCode = new Map();
    const sameAsBefore = (entry) => {
      if (!entry.before) return false;
      if (!ranThisCode.has(entry.before.run_id)) ranThisCode.set(entry.before.run_id, sameCode(entry.before.code_snapshot, code.snapshot, repo) === true);
      return ranThisCode.get(entry.before.run_id);
    };
    const affectedEntry = (entry) => ({ case: entry.item.id, reasons: entry.reasons,
      ...(entry.before ? { earlier_build: { run_id: entry.before.run_id, build_digest: entry.before.build_digest[entry.item.id] },
        ...(sameAsBefore(entry) ? { same_code: true } : {}) } : {}) });
    // Said once, of every such package, with what differs as the two runs
    // list it: an image, or a host file handed to a container. The code is
    // what Git sees of the application, and the build identity covers more,
    // so the cause is given only as far as the parts tell it: an image that
    // is another can come from a file Git does not see, from the .git
    // folder an image of the whole project holds, from a cleanup of Docker
    // or from a build that follows something besides its files (one that
    // gives another image when made twice at once has no digest at all:
    // build_varies), and a host file that is another was never part of the
    // code.
    const sameFiles = affected.filter(sameAsBefore).map((entry) => ({ case: entry.item.id, run_id: entry.before.run_id,
      differs: identityDifference(entry.before.build_identity?.[entry.item.id], identity.identities[entry.item.id]) }));
    if (sameFiles.length) {
      const from = [...new Set(sameFiles.map((entry) => entry.run_id))];
      const named = (entries, key) => listed(entries.map((entry) => `${entry.case} (${entry.differs[key].join(', ')})`));
      const imaged = sameFiles.filter((entry) => entry.differs?.images.length);
      const handed = sameFiles.filter((entry) => entry.differs?.files.length);
      const untold = sameFiles.filter((entry) => !entry.differs);
      const unseen = `a file Git ignores, a file under .genesis or openspec${imaged.length || untold.length ? ' that .dockerignore does not leave out' : ''}, an empty folder, or permission bits Git does not record`;
      planWarnings.push([`The build identity of ${listed(sameFiles.map((entry) => entry.case))} changed although the code did not: ${listed(from)} ran ${rebuilt ? 'the start code' : 'this very code'}, and the code is what Git sees of the application.`,
        ...(imaged.length ? [`${imaged.length === 1 ? 'The build' : 'The builds'} of ${named(imaged, 'images')} ${imaged.length === 1 ? 'gives another image' : 'give other images'} now.`] : []),
        ...(handed.length ? [`The host files handed to the containers of ${named(handed, 'files')} are others than in ${from.length === 1 ? 'that run' : 'those runs'}${handed.some((entry) => entry.differs.images.length) ? '' : `, and ${handed.length === 1 ? 'its images are' : 'their images are'} the same`}.`] : []),
        ...(untold.length ? [`What differs for ${listed(untold.map((entry) => entry.case))} cannot be told, an image or a host file handed to a container: the earlier run does not list the parts of its build identity.`] : []),
        ...(imaged.length || untold.length ? [`Another image from the same code comes from something Git does not see in what the image copies (${unseen}), from the .git folder, which an image that copies the whole project holds unless .dockerignore leaves it out and which a commit, a git add or Git refreshing its index changes, from Docker's images or build cache having been removed, or from a build that follows something besides its files, such as a base image named by a tag.${rebuilt ? ' With --at-start the images are built from the start code as it is rebuilt from Git, which holds no file Git ignores and no .git folder, so an image that copies either is another than the one built in the project.' : ''}`] : []),
        ...(handed.length || untold.length ? [`${imaged.length || untold.length ? 'A host file that is another while the code is the same is likewise something Git does not see.' : `A host file that is another while the code is the same is something Git does not see: ${unseen}.`}`] : []),
        'Such a package counts as affected (build_changed) until a run holds complete results under its new identity: a run that completes with a result of every gating check sets a new reference for each package it runs, and a full run does so for all of them.'].join(' '));
    }
    notRun = judged.filter((entry) => entry.reference).map(({ item, reference }) => ({ case: item.id, reason: 'not_affected', reference: reference.run.run_id,
      // Whether the reference ran the code this run is of, the code as it
      // is now or, with --at-start, the start code, by the identity of the
      // whole repository: only then are its results results of that code.
      // null when that cannot be told.
      same_code: sameCode(reference.run.code_snapshot, code.snapshot, repo),
      build_digest: buildDigest[item.id], premise: identity.identities[item.id].premise,
      // Every result the ledger holds for this package, agent and model
      // under this build identity, failures first: a reference that passed
      // does not hide a failure another run found on the same build. The
      // agent is the one the package ran with, as for its reference: a
      // ledger entry names the agent of its run, which a package with an
      // adapter of its own does not run with.
      earlier: pool.filter((entry) => entry.case === item.id && entry.build_digest === buildDigest[item.id] && agentIn(entry.run, item.id) === (agentOf(item) ?? null) && entry.model === (model ?? null)
        && samePackage(entryDigests(entry), { task: digests[item.id] ?? null, run: runDigests[item.id] ?? null }))
        .map((entry) => ({ run_id: entry.run_id, attempt: entry.attempt, check: entry.check, result: entry.result, ...(entry.lost ? { lost: true } : {}) }))
        .sort((a, b) => (a.result === 'fail' ? 0 : 1) - (b.result === 'fail' ? 0 : 1)) }));
    // A run that runs nothing, or that would run everything, is not made:
    // it writes no record and spends nothing. Whether the code or a package
    // moved while the images were built is said, since the identities were
    // then taken from something other than the code as it is now.
    if (!affected.length || !notRun.length) {
      const seen = look();
      const movedNow = seen.code || Object.keys(seen.packages).length > 0 || seen.kit.length > 0;
      const none = !affected.length;
      // A reference that ran other code holds no result of this code; one
      // that ran this very code does.
      const elsewhere = notRun.filter((entry) => entry.same_code !== true);
      // Only a full head run of the loop this run is made in can be
      // accepted: a loop counts only its own runs, so a full head run of an
      // earlier loop, or one made outside any loop, is none, and neither is
      // a trial or a partial run. The result speaks of a run that can be
      // accepted only when it names one of those, and says what acceptance
      // still needs otherwise.
      const ownFull = inLoop ? [...new Set(judged.filter((entry) => entry.reference && ofLoop(entry.reference.run, loop) && (entry.reference.run.scope ?? 'full') === 'full')
        .map((entry) => entry.reference.run.run_id))] : [];
      const acceptance = ownFull.length ? `Only a full run of this loop can be accepted: among them that is ${listed(ownFull)}.`
        : inLoop ? 'None of them is a full head run of this loop, so acceptance still needs `run start`.'
          : 'No loop is running for this change, so none of them can be accepted: a loop accepts only the full runs made in it.';
      // The same run without --affected, of the same kind and code.
      const whole = ['run', 'start', ...(trial ? ['--trial'] : []), ...(options.atStart ? ['--at-start'] : [])];
      const waiting = skipped.length;
      return {
        run_id: null, directory: null, side, scope: 'partial', selection, role: null, execution_status: 'not_run', outcome: none ? 'nothing_affected' : 'all_affected', verdict: null,
        // The code the identities were taken from is named as what it is:
        // with --at-start that is the start code, rebuilt, and no result
        // on it is a result of the code in the working directory.
        summary: none
          ? `${rebuilt ? 'The start code, which --at-start rebuilds,' : 'The code as it is now'} changes the build identity of no package against the runs that hold their results (${listed([...new Set(notRun.map((entry) => entry.reference))])}), so nothing was run. ${elsewhere.length
            ? `${listed(elsewhere.map((entry) => entry.case))} ${elsewhere.length === 1 ? 'has' : 'have'} no result on ${rebuilt ? 'the start code' : 'this code'}: ${listed([...new Set(elsewhere.map((entry) => entry.reference))])} ran other code.${rebuilt ? '' : ' Acceptance needs a full run on this code.'}`
            : rebuilt ? 'Those runs ran the start code, so the results they hold are results of the start code, and of no change made since.'
              : `Those runs ran the code as it is now, so the results they hold are results of this code. ${acceptance}`}`
          : `Every package ${trial ? 'this trial would run' : 'that is ready'} is affected (${listed(affected.map((entry) => `${entry.item.id}: ${entry.reasons.join(', ')}`))}), so --affected would run them all and nothing was run. \`${whole.join(' ')}\` runs the same packages${trial ? '' : ' as a full run'}.${affected.every((entry) => entry.reasons.includes('live_dependency'))
            ? ` Each of them declares a live dependency, and such a package is affected every time: what the dependency answers is part of no build, so no earlier result stands for a new run of it. --affected leaves out only packages without one; \`--case\` runs fewer.` : ''}`,
        cases: [], not_run: notRun, affected: affected.map(affectedEntry), skipped: [...skipped, ...notRun],
        warnings: [...evals.warnings, ...planWarnings,
          ...(movedNow ? ['The code or the eval packages changed while the images were built, so the build identities do not describe one version of them: run it again.'] : [])],
        ...(movedNow ? { changed_during_build: true } : {}),
        run_plan: plan, usage: { identity_seconds: identity.seconds }, build_digest: buildDigest, identity: identityFacts(identity.identities),
        ...(side !== 'base' ? { tier, in_loop: inLoop } : {}), unverified_by: ['partial'],
        // What the suggested run can come to is said as it is: a trial
        // never passes, nor does a full run that leaves a package out.
        suggestion: none ? null : { command: ['run', 'start', name, '--repo', repo, ...whole.slice(2)],
          why: trial ? 'every package the trial would run is affected, so the trial without --affected runs the same packages; a trial never passes'
            : `every ready package is affected, so a full run runs the same packages${waiting ? `; ${waiting} other ${waiting === 1 ? 'package does' : 'packages do'} not run yet, so it cannot pass` : ''}`,
          // The suggested run starts the same packages, which may ask the
          // host for variables: what this command was given is not carried over.
          ...withHostNote(repo, name, affected.map((entry) => entry.item.id)) },
      };
    }
    // The packages that run, in the order that shows a failure soonest:
    // first those with a gating check that failed at the baseline, which the
    // change is expected to turn, then those with a failure in the ledger of
    // this Spec export, then the rest, each group in its own order.
    const gatingIds = (item) => new Set(item.checks.filter((check) => check.role === 'gating').map((check) => check.id));
    const failedAtBase = (item) => Boolean(base?.is_baseline) && (base.cases ?? []).some((entry) => entry.id === item.id)
      && readResults(path.join(runs, base.run_id, item.id), item.checks).some((entry) => entry.role === 'gating' && entry.result === 'fail');
    const failedBefore = new Set(pool.filter((entry) => entry.result === 'fail').map((entry) => checkKey(entry.case, entry.check)));
    const rank = (item) => (failedAtBase(item) ? 0 : [...gatingIds(item)].some((check) => failedBefore.has(checkKey(item.id, check))) ? 1 : 2);
    const ranked = affected.map((entry) => ({ item: entry.item, rank: rank(entry.item) }));
    ready = [0, 1, 2].flatMap((group) => ranked.filter((entry) => entry.rank === group).map((entry) => entry.item));
    order = ready;
    affectedNow = ready.map((item) => affectedEntry(affected.find((entry) => entry.item === item)));
    alone = aloneOf(order);
    host = hostOf(order);
    skipped.push(...notRun);
    undeclaredNote(ready);
    costGate(ready);
    progress(`affected: ${ready.length} of ${ready.length + notRun.length} packages run (${ready.map((item) => item.id).join(', ')}); ${notRun.length} not run`);
  }
  const started = new Date();
  if (modelAccess && executes && !session.source && !reviewed) requireModelSource(repo, modelAccess);
  const remoteTasks = new Map();
  if (browserOrigin) {
    const { status } = browserControl('status', { origin: browserOrigin });
    if (status !== 'saved') {
      const login = status === 'login_required';
      const pending = status === 'awaiting_owner';
      throw blocked('The InstaBox browser session is not ready.', repo, name, [{
        code: pending ? 'browser_awaiting_owner' : login ? 'browser_login_required' : 'browser_unavailable',
        kind: 'technical', owner: 'user', layer: 'machine',
        origin: browserOrigin, candidate_access: 'unverified', simulation_fallback: false,
        ...(login || pending ? { owner_steps: ownerLoginSteps(browserOrigin, status) } : {}),
        message: pending ? 'A private sign-in is pending. Wait for the owner to finish in the existing tab.'
          : login ? 'Ask the owner to sign in on the unrecorded private desktop.'
          : 'Check the private browser service, site policy and runner access.',
      }]);
    }
  }
  // Recheck the selected backend before uploading the task or creating a
  // machine. Older packages keep the VM's original compatibility checks.
  const stagedCases = executes ? order.filter((item) => item.journey_case?.stages) : [];
  if (stagedCases.length && !preview) {
    const catalog = backend === 'instabox' ? catalogForRun() : null;
    const handoff = requireSpec(repo, name).handoff;
    const views = packageViews(handoff, readCases(path.join(eddDirectory(repo, name), 'evals')));
    for (const item of stagedCases) {
      const result = inspectStages(harnessDirectory, views.get(item.id) ?? handoff, item.journey_case, catalog, true);
      const chosen = catalog ? result.cloud : result.local;
      if (chosen.status === 'checked') continue;
      const problems = [...result.gaps, ...chosen.gaps];
      if (!problems.length) problems.push({ reason: 'Live catalog ' + chosen.status + '. Check runner access and retry.' });
      throw blocked('Cannot exercise this journey in the selected environment.', repo, name,
        problems.map(({ reason, ...facts }) => ({ code: 'capability_unavailable', kind: 'technical', owner: 'agent',
          layer: 'kit', case: item.id, message: reason, ...facts })));
    }
  }
  if (cloud && executes) {
    const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), `genesis-edd-${backend}-`)));
    held.push(scratch);
    for (const item of order) {
      try {
        const staged = stageDaytonaTask(item, { scratch, tree: rebuilt?.tree ?? repo, files: rebuilt?.files, harness: harnessDirectory });
        const task = { directory: staged };
        if (backend === 'instabox') {
          if (browserOrigin) {
            task.hosts = stageInstaBox(staged, { screen: true, modelProvider: modelAccess?.provider });
            task.browserOrigin = browserOrigin;
          } else {
            Object.assign(task, stageHostedEval(staged, { catalog: catalogForRun, modelProvider: modelAccess?.provider, modelMapping: modelAccess?.mapping,
              baseline: hostedBaselineBindings(base, item.id), uploadAuthorized: !preview && options.env === 'instabox',
              previewBindings: preview ? services => reviewBindings(services, prepared?.runtime,
                () => readCheckRecord(repo, name, item.id, { proofProvider: backend })) : undefined }));
          }
        }
        remoteTasks.set(item.id, task);
      } catch (error) {
        throw blocked(`Cannot prepare the ${backend} task.`, repo, name, [{ code: error.status === 'blocked' ? error.code : `${backend}_staging_failed`, kind: 'technical', owner: 'agent',
          layer: 'package', case: item.id, message: error.message }]);
      }
    }
  }
  const checkpointed = backend === 'instabox' && !browserOrigin && executes && !parallel && order.length > 0;
  if (session.source && !checkpointed) throw cloudBlocked('checkpoint_input_changed');
  const taskOptions = item => ({ backend, agent: agentOf(item), desktop: item.journey_case?.desktop === true,
    browserOrigin: remoteTasks.get(item.id)?.browserOrigin, cloud: remoteTasks.get(item.id)?.cloud,
    model, modelAccess, modelRepo: repo, withheld: host.left_out, timeout: options.timeout ?? 30,
    harness: harnessDirectory, repo: rebuilt?.tree ?? repo, attempts: perCase[item.id] });
  const savedOptions = checkpointed || reviewed ? checkpointOptions(repo, options) : null;
  const inventory = [];
  const inputs = checkpointed || reviewed ? Object.fromEntries(order.map(item => {
    const staged = { ...item, ...remoteTasks.get(item.id) };
    const steps = packageSteps(staged.directory).length || 1;
    if (!reviewed) return [item.id, hostedInputDigest(staged, taskOptions(item), steps)];
    const entry = uploadPackage(staged, taskOptions(item), steps, alone.has(item.id));
    inventory.push(entry);
    return [item.id, entry.input_sha256];
  })) : null;
  const binding = checkpointed || reviewed ? digest(JSON.stringify({ spec: spec.sha256, code: codeIdentity(code.snapshot, repo),
    runtime: prepared?.digest, cases: order.map(item => item.id), perCase, digests, runDigests, buildDigest, inputs,
    plan, side, role, finalOf, partial, loop: loop?.started_at, base: base?.run_id, declared, modelAccess, savedOptions })) : null;
  if (reviewed) {
    const upload = runUploadPlan({ change: name, side, role, scope: partial ? 'partial' : 'full', binding,
      at_start: Boolean(options.atStart), all_packages: Boolean(options.allPackages), base_run: base?.run_id ?? null,
      ...(parallel ? { join: parallel.join, retry_after: parallel.retry_after } : {}),
      skipped: skipped.map(({ case: id, reason }) => ({ case: id, reason })),
      jobs: jobs.value, timeout_minutes_per_attempt: options.timeout ?? 30,
      models: callsModel(ready), cost_approval_required: needsApproval(ready), model: modelAccess?.mapping?.name ?? model ?? null,
      ...(modelAccess ? { model_access: { provider: modelAccess.provider, source: modelAccess.source,
        api_root: modelAccess.baseUrl ?? 'provider default' } } : {}) }, inventory);
    if (preview) return previewRunUpload(upload, tools.cloud_access, modelAccess);
    if (upload.digest !== options.approvedPlan) throw cloudBlocked('upload_plan_changed');
    costGate(ready);
    if (modelAccess) requireModelSource(repo, modelAccess);
  }
  let resume, approvedAttempts = perCase;
  let newCases = order, newAttempts = order.reduce((sum, item) => sum + perCase[item.id], 0);
  if (session.source) {
    const prior = session.source;
    resume = planResume(runs, prior, binding, inputs, perCase, Boolean(modelAccess), (id, n) => {
      const folder = localPath(runs, `${prior.run_id}/${id}`);
      const entries = readAttempts(localPath(folder, 'attempts.json')) ?? trialAttempts(folder, prior.check_steps?.[id], prior.model_usage);
      return Boolean(entries[n - 1]?.trial);
    });
    const summary = resume.summary;
    newCases = order.filter(item => resume.remaining.some(r => r.case === item.id));
    newAttempts = summary.starts;
    if (options.preview || summary.status !== 'ready' || (newAttempts && !options.authorizeUpload)) {
      return { change: name, execution_status: summary.status === 'ready' ? 'preview' : 'blocked',
        recovery: summary, automatic_retry: false, ...(modelAccess ? { model: { provider: modelAccess.provider,
          source: modelAccess.source, api_root: modelAccess.baseUrl ?? 'provider default', name: modelAccess.mapping?.name ?? model ?? null } } : {}) };
    }
    if ((newAttempts || options.approvedPlan !== undefined) && summary.digest !== options.approvedPlan) throw cloudBlocked('recovery_plan_changed');
    if (newAttempts) {
      approvedAttempts = Object.fromEntries(newCases.map(({ id }) => [id, resume.remaining.filter(r => r.case === id).length]));
      costGate(newCases, approvedAttempts);
      if (modelAccess) requireModelSource(repo, modelAccess);
    }
  }
  if (executes && newAttempts && modelAccess?.source === 'prompt') {
    const waiting = Date.now();
    session.key = promptModelKey(modelAccess, newCases.length, newAttempts);
    started.setTime(started.getTime() + Date.now() - waiting);
  }
  const unfinished = unfinishedRuns(runs);
  // Each run gets a folder of its own; two runs in the same second never share one.
  mkdirSync(runs, { recursive: true });
  let runId;
  let directory;
  for (let tries = 0; ; tries += 1) {
    runId = `${started.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${randomBytes(2).toString('hex')}`;
    directory = path.join(runs, runId);
    try { mkdirSync(directory); break; } catch (error) { if (error.code !== 'EEXIST' || tries > 50) throw error; }
  }
  ignoreRecords(repo);
  let patch = null;
  if (patchFile) {
    copyFileSync(patchFile, path.join(directory, 'code.patch'));
    patch = 'code.patch';
  }
  const snapshot = { ...code.snapshot, ...(patch ? { patch } : {}) };
  const warnings = [...evals.warnings, ...planWarnings];
  if (unproved.length) {
    warnings.push(`${unproved.join(', ')} changed since ${unproved.length === 1 ? 'its' : 'their'} last \`eval check\`, so this baseline skips ${unproved.length === 1 ? 'it' : 'them'}, and a loop does not start on it.`);
  }
  if (unfinished.length) warnings.push(unfinishedWarning(unfinished));
  const ledger = ledgerText(ledgerState(runs));
  if (ledger) warnings.push(`Run index: ${ledger}`);
  if (patchError) {
    warnings.push(`code.patch could not be written (${patchError}), so the code of this run cannot be restored: its commit does not hold the uncommitted files.`);
  }
  if (code.snapshot.commit === null && code.snapshot.changed_files === null) warnings.push('This is not a Git repository, so the code of this run is not pinned.');
  // The expected result of every declared check, including packages not
  // connected yet: what the change is expected to do is fixed before the
  // code changes, whether or not the package could run. declared says
  // whether --expect gave it, or it was left as any.
  const baselineExpectations = side === 'base' && !options.unavailable ? cases.flatMap((item) => item.checks.map((check) => {
    const given = declared.find((entry) => entry.case === item.id && entry.check === check.id);
    return given ? { ...given, declared: true }
      : { case: item.id, check: check.id, expected: 'any', reason: 'No expectation was declared before the baseline ran.', declared: false };
  })) : side === 'base' ? [] : null;
  const loopRef = side !== 'base' && loop ? { started_at: loop.started_at, baseline: loop.baseline, start_code: loopStartCode(repo, name, loop) } : null;
  const scope = partial ? 'partial' : 'full';
  const ownAgents = Object.fromEntries(order.filter((item) => agentOf(item) !== agent).map((item) => [item.id, agentOf(item)]));
  const checkSteps = Object.fromEntries((executes ? order : []).map((item) => [item.id, stepLayout(item.directory, item.checks)]).filter(([, layout]) => layout.steps.length));
  // The run index learns of this run before Harbor starts: if its folder or
  // run.json goes, it still counts.
  if (parallel) parallel.live_cases = order.filter(liveCase).map((item) => item.id);
  const checkpoint = checkpointed ? initializeCheckpoint(runs, runId, savedOptions, binding, inputs, perCase, resume) : null;
  const modelUsage = executes && Boolean(modelAccess || model);
  const linkage = resume ? { resumed_from: session.source.run_id, recovery: resume.summary }
    : reviewed ? { approved_plan: options.approvedPlan } : {};
  appendRunIndex(runs, { event: 'start', ...(checkpoint ? { checkpoint } : {}), ...linkage, ...(cloud ? { backend } : {}), ...(parallel ? { parallel } : {}), run_id: runId, started_at: started.toISOString(), side, scope, ...(selection ? { selection } : {}), role,
    loop: side === 'base' ? null : loopRef, spec: spec.sha256, code: { identity: codeIdentity(snapshot, repo), snapshot },
    cases: executes ? order.map((item) => item.id) : [], task_digest: digests, run_digest: runDigests,
    // Kept here too, so a run whose record is lost still says what it built.
    ...(buildDigest ? { build_digest: buildDigest } : {}), agent: executes ? agent ?? null : null,
    model: executes ? model ?? null : null, attempts: executes ? Object.fromEntries(order.map((item) => [item.id, perCase[item.id]])) : {}, run_plan: plan,
    ...(executes && Object.keys(ownAgents).length ? { agents_by_case: ownAgents } : {}),
    ...(modelUsage ? { model_usage: true } : {}),
    gating: Object.fromEntries(order.map((item) => [item.id, item.checks.filter((check) => check.role === 'gating').map((check) => check.id)])),
    // Where each package with steps records its checks, so the attempts of
    // a run that never finishes are read by the steps it ran.
    ...(Object.keys(checkSteps).length ? { check_steps: checkSteps } : {}),
    ...(baselineExpectations ? { expectations: baselineExpectations.filter((entry) => entry.declared) } : {}),
    ...(approval ? { cost_approval: approval } : {}),
    harbor_jobs: Object.fromEntries(order.map((item) => [item.id, `${item.id}/logs/harbor`])),
    host_env: { mode: host.mode, names: host.names } });
  if (approval) {
    appendDecision(root, { type: 'cost_approval', by: approval.by, ref: approval.ref, run_id: runId, side, spec: spec.sha256,
      cases: newCases.map((item) => item.id), model: model ?? null, attempts: approvedAttempts });
  }
  // Packages run in waves, in their order: up to --jobs of them at the same
  // time, each as a Harbor job of its own, and a package that must run alone
  // by itself; with one job, one after another. A final run starts no
  // further wave once a package's gating checks failed in an attempt that
  // completed: that code can no longer be accepted, so the rest would only
  // spend time, unless --all-packages asks for every package, which spends
  // the loop's budget the same way. Every package builds from the
  // application as it is when that package runs, so after each wave the
  // code, the packages and the kit are read again, by content and by when
  // each file was last written, for every package of the wave: an edit put
  // back before the run ends still shows.
  const codeMoves = [];
  const packageMoves = {};
  const kitMoves = new Set();
  const outcomes = [];
  const projects = {};
  const calls = [];
  const running = executes ? order : [];
  // The credentials each package goes without, as the user chose
  // (--without-env); any other missing one refused the run.
  const withheldBy = new Map((host.live_missing ?? []).map((entry) => [entry.case, entry.names]));
  const queue = [...running];
  let cloudPause;
  while (queue.length) {
    const wave = nextWave(queue, jobs.value, (item) => alone.has(item.id));
    const stopped = role === 'final' && !options.allPackages ? outcomes.find((outcome) => failedValidly(outcome, cases.find((entry) => entry.id === outcome.id).checks)) : null;
    if (stopped) {
      skipped.push(...wave.map((item) => ({ case: item.id, reason: 'final_stopped', after: stopped.id })));
      continue;
    }
    const begun = wave.map((item) => {
      progress(`run ${runId} (${side}${role ? `, ${role}` : ''}): ${item.id} started (${running.indexOf(item) + 1}/${running.length}, ${times(perCase[item.id])})`);
      // A baseline on the rebuilt start code builds every image from that folder.
      const task = cloud ? { ...item, ...remoteTasks.get(item.id) } : item;
      return harborCall(backend === 'instabox' ? null : harborCommand(), task, path.join(directory, item.id),
        { ...taskOptions(item), checkpoint: checkpoint?.cases[item.id], approvedInput: reviewed ? inputs[item.id] : undefined });
    });
    calls.push(...begun);
    const ended = runCalls(begun, jobs.value, 'run', session.key);
    for (const [index, item] of wave.entries()) {
      const outcome = readCase(begun[index], { ...item, withheld: side === 'base' ? [] : withheldBy.get(item.id) ?? [] }, item.checks, ended[index], { modelUsage });
      outcomes.push(outcome);
      projects[item.id] = trialProjects(path.join(directory, item.id));
      const gate = outcome.summary.gating;
      progress(`run ${runId}: ${item.id} finished, ${outcome.execution.status}, gating ${gate.pass} pass, ${gate.fail} fail, ${gate.unknown} unknown`);
    }
    if (backend === 'instabox' && !browserOrigin) {
      const issues = begun.flatMap((call, i) => {
        const details = {};
        const reason = evalInterruption(call, ended[i], Boolean(modelAccess), details);
        return reason ? [{ case: call.id, reason, ...details }] : [];
      });
      if (issues.length) {
        cloudPause = { issues, automatic_retry: false, ...(checkpoint ? { resume: ['run', 'resume', name, '--run', runId, '--plan'] } : {}), reconcile: ['run', 'reconcile', name, '--run', runId] };
        skipped.push(...queue.splice(0).map((item) => ({ case: item.id, reason: 'cloud_paused' })));
        warnings.push(`Cloud execution paused: ${issues.map((issue) => `${issue.case}: ${issue.reason}`).join(', ')}. Use run reconcile to recover saved requests. Do not start a replacement run.`);
      }
    }
    const seen = look();
    if (seen.code) codeMoves.push(...wave.map((item) => item.id));
    for (const [id, files] of Object.entries(seen.packages)) packageMoves[id] = [...new Set([...(packageMoves[id] ?? []), ...files])].sort();
    for (const file of seen.kit) kitMoves.add(file);
  }
  const ranIds = new Set(outcomes.map((outcome) => outcome.id));
  const ran = ready.filter((item) => ranIds.has(item.id));
  warnings.push(...outcomes.flatMap((outcome) => outcome.warnings));
  // A package with a live dependency that ran without a credential it needs
  // (liveNeeds), which only the user's --without-env lets a run do, took the
  // default in its place, or nothing. The run says which ones, is never a
  // pass, and the record keeps them for the plan that later rests on it.
  const liveWithheld = (host.live_missing ?? []).filter((entry) => ranIds.has(entry.case)).map((entry) => ({ case: entry.case, names: entry.names }));
  if (liveWithheld.length) {
    warnings.push(`Packages with a live dependency ran without credentials the user chose to run without (--without-env): ${liveWithheld.map((entry) => `${entry.case} (${entry.names.join(', ')})`).join('; ')}. If a dependency needs one of them, this run did not reach that dependency, and the results and minutes of its package are those of a program without it. Such a run is never a pass and cannot be accepted (live_withheld).`);
  }
  // The checks an outside service blocked, by package: each is unknown, no
  // evidence of the code, and the run names them.
  const blockedChecks = outcomes.flatMap((outcome) => (outcome.summary.blocked ?? []).map((entry) => ({ case: outcome.id, ...entry })));
  // Code that changed during the run gives results that belong to no single
  // version of it: such a run neither passes nor counts as a baseline.
  const moved = codeMoves.length > 0;
  if (moved) warnings.push('The code changed while this run executed, so its results do not belong to one version of the code: it neither passes nor counts as a baseline.');
  // So do results of packages, or of a kit, that changed while they ran: a
  // package whose files changed, or every one once the kit changed.
  const ranConfirmation = confirmation.gap ? null : confirmationOf(confirmation.entries, spec.sha256, { task_digest: digests, run_digest: runDigests });
  const changedDuring = ran.map((item) => item.id).filter((id) => kitMoves.size > 0 || packageMoves[id] !== undefined);
  const packagesMoved = changedDuring.length > 0;
  if (packagesMoved) {
    const files = [...changedDuring.flatMap((id) => (packageMoves[id] ?? []).map((file) => (file.startsWith('\0') ? `${id}/ (${file.slice(1)})` : `${id}/${file}`))),
      ...[...kitMoves].sort().map((file) => `kit/${file}`)];
    warnings.push(`The eval packages changed while this run executed: ${changedDuring.join(', ')}${files.length ? ` (${listed(files)})` : ''}. Its results do not belong to one version of them: it neither passes nor counts as a baseline.`);
  }
  const status = options.unavailable ? 'not_run' : !executes ? 'blocked'
    : !cloudPause && outcomes.every((outcome) => outcome.execution.status === 'completed') ? 'completed' : 'error';
  // A profile can be revoked while opening the worker, after preflight.
  // Ask the trusted provider once on execution error. Candidate output,
  // a 403 or a missing movie alone must never trigger a sign-in prompt.
  let browserRecovery;
  const browserStatus = browserOrigin && status === 'error' && browserControl('status', { origin: browserOrigin }).status;
  if (browserStatus === 'login_required' || browserStatus === 'awaiting_owner') {
    const pending = browserStatus === 'awaiting_owner';
    browserRecovery = {
      code: pending ? 'browser_awaiting_owner' : 'browser_login_required', origin: browserOrigin, checked: 'after_error',
      candidate_access: 'unverified', simulation_fallback: false, automatic_retry: false,
      owner_steps: ownerLoginSteps(browserOrigin, browserStatus),
    };
    const notice = pending ? 'A private sign-in is pending.' : 'The browser provider now requires sign-in.';
    warnings.push(`${notice} The cause of the run error is unconfirmed. Check prior side effects before authorizing another run.`);
  }
  // The run's own minutes, from its start to its end, and the sums of its
  // attempts: their minutes and what the adapter reported they used. The
  // builds made for the build identities before the start count too
  // (identity_seconds): Harbor's own builds, which then find their layers
  // built, were always part of a run's minutes.
  const finished = new Date();
  const attemptUsage = usageOf(outcomes.flatMap(outcome => unaccountedAttempts(outcome.attempts, checkpoint?.cases[outcome.id])));
  const { minutes: attemptMinutes, ...figures } = attemptUsage;
  const usage = { minutes: tenths((minutesBetween(started.toISOString(), finished.toISOString()) ?? 0) + (identity ? identity.seconds / 60 : 0)),
    ...(identity ? { identity_seconds: identity.seconds } : {}), attempt_minutes: attemptMinutes, ...figures };
  if (usage.verifier_token_attempts) {
    warnings.push('Token counts include application-reported verifier observations. Only adapter-reported cost is counted.'
      + (usage.partial_fields ? ' Partial sums: ' + usage.partial_fields.join(', ') + '.' : ''));
  }
  // With a model, an adapter that reports nothing leaves the cost unknown.
  const silent = executes && (model || modelAccess) ? outcomes.filter((outcome) => outcome.usage.reported === 0
    && outcome.attempts.some((entry) => entry.status === 'completed')).map((outcome) => outcome.id) : [];
  if (silent.length) warnings.push(`The adapter reported no cost or tokens for ${silent.join(', ')}; the estimates count their time only.`);
  // The light tier holds only for code that calls no model. An attempt whose
  // adapter reported tokens or cost shows that a result can depend on one:
  // such a run of a light-tier loop cannot pass, and the loop ends
  // (tier_changed).
  const modelUse = outcomes.filter((outcome) => outcome.attempts.some(reportedModelUse)).map((outcome) => outcome.id);
  const tripped = side !== 'base' && tier === 'light' ? modelUse : [];
  if (tripped.length) {
    warnings.push(`The adapter reported model use (tokens or cost) for ${list(tripped)} in this light-tier loop. The light tier holds only for code that calls no model, so this ${trial ? 'trial shows the loop rests on a tier that no longer holds' : 'run cannot pass'}, and the loop has ended (tier_changed).`);
  } else if (modelUse.length && (tier === 'light' || plan?.tier === 'light' || (side !== 'head' && !confirmed && evals.tier?.eligible))) {
    warnings.push(`The adapter reported model use (tokens or cost) for ${list(modelUse)} in this ${side === 'base' ? 'baseline' : side === 'trial' ? 'trial' : 'run'}. The light tier holds only for code that calls no model, so the change no longer qualifies for it while ${modelUse.length === 1 ? 'that package stays' : 'those packages stay'} as ${modelUse.length === 1 ? 'it is' : 'they are'} (\`eval validate\` names it under tier.reasons).`);
  }
  // A cost cap counts only the cost an adapter reports.
  const cap = inLoop && isNumber(loop.budget?.max_cost_usd) ? loop.budget.max_cost_usd : null;
  const uncosted = cap === null ? [] : outcomes.filter((outcome) => outcome.attempts.some((entry) => entry.status === 'completed' && typeof entry.usage?.cost_usd !== 'number'))
    .map((outcome) => outcome.id);
  if (uncosted.length) {
    warnings.push(`The adapter reported no cost for ${list(uncosted)}, so the loop's cost cap of ${shownCost(cap)} cannot be enforced for ${they(uncosted)}: the budget counts only the cost an adapter reports.`);
  }
  // Every full run that completed without the code or a package changing
  // checks the choice --affected would have made for it, against the runs
  // before it: a package it would have left out whose result changed is a
  // miss, said here and to the loop. It changes nothing else.
  const checked = identity && scope === 'full' && status === 'completed' && !moved && !packagesMoved
    ? selectionCheck(outcomes, (id) => (identity.identities[id]?.decides ? referenceFor(cases.find((item) => item.id === id)) : null)) : null;
  for (const miss of checked?.misses ?? []) {
    warnings.push(`${miss.case}: the result of ${miss.checks.map((entry) => `${entry.check} (${entry.before} in ${miss.reference}, ${entry.after} here)`).join(', ')} changed although the build identity of the package did not. A run of the affected packages only (--affected) would have left ${miss.case} out with the earlier result.`);
  }
  const record = {
    schema_version: '1.0', run_id: runId, ...linkage, side, scope,
    ...(modelAccess && calls.length ? { model_access: modelAccessEvidence(modelAccess, calls, inputs) } : {}),
    // How a partial run chose its packages: case (--case) or affected
    // (--affected). A full run has none.
    ...(selection ? { selection } : {}),
    // screen or final inside a loop that needs a final run, trial for a trial
    // inside a loop; otherwise null. A final run names its screen run and the
    // order its packages ran in.
    role, ...(role === 'final' ? { final_of: finalOf, run_order: outcomes.map((outcome) => outcome.id), ...(options.allPackages ? { all_packages: true } : {}) } : {}),
    started_at: started.toISOString(), finished_at: finished.toISOString(),
    execution_status: status, verdict: null,
    ...(cloudPause ? { cloud_pause: cloudPause } : {}),
    code_version: code.version, spec_snapshot: spec,
    ...(prepared ? { runtime_digest: prepared.digest } : {}),
    code_changed_during_run: moved,
    // The packages after whose run the code differed from the run's start.
    ...(moved ? { code_changed_during: codeMoves } : {}),
    packages_changed_during_run: packagesMoved,
    // A partial base record never becomes a loop's baseline.
    is_baseline: side === 'base' && scope === 'full' && status === 'completed' && !moved && !packagesMoved,
    // A run on the start code rebuilt outside the project (--at-start).
    ...(rebuilt ? { at_start: true } : {}),
    baseline: side !== 'base' && base?.is_baseline ? base.run_id : null,
    // The base record a head run or a trial was compared with, also when it
    // records an unavailable baseline.
    base_run: side !== 'base' ? base?.run_id ?? null : null,
    // The loop of loop.json this head run or trial was made in: its start,
    // baseline and start code, or null outside a loop. Only a head run that
    // names a loop is one of its runs.
    ...(side !== 'base' ? { loop: loopRef } : {}),
    // A head run made outside a loop is a comparison only: no budget, final
    // review or final run applies to it, so whatever its verdict, it is not
    // an acceptance.
    ...(side === 'head' && !inLoop && !parallel ? { not_acceptance: true } : {}),
    ...(parallel ? { parallel } : {}),
    // The tier of that loop, light or full, or null outside a loop. A run of
    // a light-tier loop whose adapter reported model use names its packages.
    ...(side !== 'base' ? { tier } : {}),
    ...(tripped.length ? { tier_changed: { reason: 'model_use', cases: tripped } } : {}),
    baseline_unavailable_reason: null,
    // task_digest covers every file of each package and the kit; run_digest
    // leaves the fixtures out, and decides whether two runs ran the same
    // package.
    code_snapshot: snapshot, task_digest: digests, run_digest: runDigests,
    // The build identity of every package the run could run, whether it ran
    // or not: build_digest covers the images its environment builds and the
    // host files it mounts, null when a build gave no image, when it builds
    // nothing, or when its environment takes nothing from the project, so
    // that it could not follow the code; build_identity
    // names them, and says whether the identity decides (decides) and why
    // not (reasons). Paths are relative to the package, the kit or the
    // project. Neither takes part in what counts as the same code or package.
    ...(identity ? { build_digest: buildDigest, build_identity: identity.identities } : {}),
    // What a full run shows of the choice --affected makes (selectionCheck):
    // the packages it would have left out, and those among them whose result
    // changed. It changes no verdict.
    ...(checked ? { selection_check: checked } : {}),
    // The files behind each task digest, so a report can name what changed.
    eval_snapshot: { packages: evalStart.packages, kit: evalStart.kit, ...(packagesMoved ? { changed_during_run: changedDuring } : {}) },
    // The user's checks confirmation of the packages this run ran, or null.
    checks_confirmation: ranConfirmation ? { id: ranConfirmation.id, at: ranConfirmation.confirmed?.at ?? null } : null,
    // The judge checks this run counted as gating, as `case:then`.
    ...(judgeGating.length ? { judge_gating: judgeGating } : {}),
    // Who approved what a model-calling run costs before any confirmation.
    ...(approval ? { cost_approval: approval } : {}),
    // The host variables Harbor could read: every declared one (--yes), the
    // ones --allow-env names, or none.
    host_env: hostRecord(host),
    // The packages with a live dependency that ran without a host variable
    // they declare, each with those names.
    ...(liveWithheld.length ? { live_withheld: liveWithheld } : {}),
    // The checks an outside service blocked, each with its cause: unknown,
    // never a failure of the code or a pass.
    ...(browserRecovery ? { browser_recovery: browserRecovery } : {}),
    ...(blockedChecks.length ? { blocked_checks: { total: blockedChecks.length, gating: blockedChecks.filter((entry) => entry.role === 'gating').length, checks: blockedChecks } } : {}),
    // attempts is the number each package with a live dependency makes;
    // attempts_by_case what each package that ran made. Head runs copy the
    // plan of their base record.
    environment_ref: { harbor: tools.harbor, ...(cloud ? { backend } : {}), ...(modelAccess ? { model_provider: modelAccess.provider, model_source: modelAccess.source, ...(modelConfig ? { model_config_sha256: modelConfig } : {}) } : {}), agent: executes ? agent : null, model: executes ? model ?? null : null, attempts,
      ...(executes && backend === 'instabox' && !browserOrigin ? { mode: 'eval',
        cloud_bindings: Object.fromEntries(ran.map(({ id }) => [id, remoteTasks.get(id).cloud.service_bindings])),
        compose_services: Object.fromEntries(ran.map(({ id }) => [id, remoteTasks.get(id).custom])) } : {}),
      ...(executes && Object.keys(ownAgents).length ? { agents_by_case: ownAgents } : {}),
      attempts_by_case: executes ? Object.fromEntries(ran.map((item) => [item.id, perCase[item.id]])) : {}, run_plan: plan,
      dependencies: Object.fromEntries(ready.map((item) => [item.id, item.dependencies])),
      // How many packages could run at the same time and where the number
      // came from (flag, docker or fallback), the packages that ran alone
      // whatever it was, each with why, and that Harbor stopped every
      // container without a grace period, except the services that set
      // their own.
      ...(executes ? { jobs: jobs.value, jobs_from: jobs.from, ran_alone: ran.filter((item) => alone.has(item.id)).map((item) => ({ case: item.id, reasons: alone.get(item.id) })),
        stop_grace: stopGraceOf(calls) } : {}) },
    map_ref: evals.map ?? null,
    // The compose projects Harbor ran each package's trials in, as
    // `run cleanup` removes them.
    harbor_projects: projects,
    // What the run took and used; each case's usage counts its attempts.
    usage,
    // The run index lists this run.
    indexed: true,
    cases: outcomes.map((outcome) => outcome.summary), skipped, warnings,
  };
  let comparison = null;
  if (side === 'base') {
    record.baseline_unavailable_reason = options.unavailable ?? (record.is_baseline ? null : scope === 'partial' && status === 'completed' && !moved && !packagesMoved ? null : 'execution_blocked');
    record.baseline_expectations = baselineExpectations;
    const expectedOf = (id, check) => declared.find((item) => item.case === id && item.check === check)?.expected ?? 'any';
    // A check that passed in some attempts and failed in others has no settled
    // result before the change: it is unstable, never a mismatch.
    record.baseline_unstable = outcomes.flatMap((outcome) => outcome.results.flatMap((entry) => {
      const counts = outcome.counts[entry.id];
      return counts?.pass > 0 && counts.fail > 0 ? [{ case: outcome.id, check: entry.id, expected: expectedOf(outcome.id, entry.id), counts }] : [];
    }));
    const unstableAt = (items, id, check) => (items ?? []).some((item) => item.case === id && item.check === check);
    record.baseline_mismatch = outcomes.flatMap((outcome) => outcome.results.flatMap((entry) => {
      const expected = expectedOf(outcome.id, entry.id);
      return expected !== 'any' && entry.result !== 'unknown' && entry.result !== expected && !unstableAt(record.baseline_unstable, outcome.id, entry.id)
        ? [{ case: outcome.id, check: entry.id, expected, got: entry.result }] : [];
    }));
    if (record.baseline_unstable.length) {
      const shown = record.baseline_unstable.map(({ case: id, check, counts }) => `${id}/${check} ${counts.pass} of ${counts.pass + counts.fail + counts.unknown} passed`);
      warnings.push(`Checks that passed in some attempts and failed in others at the baseline (baseline_unstable): ${shown.join(', ')}. Their result before the change is not settled, so a later pass shows nothing about this change.`);
    }
    // An expectation follows what the change does, so it does not flip with
    // one outcome of a check that was unstable at the previous baseline.
    const previous = fullBaseRecords(earlier, spec.sha256).filter((run) => run.is_baseline).pop() ?? null;
    if (previous && !options.unavailable) {
      for (const item of previous.baseline_unstable ?? []) {
        const now = expectedOf(item.case, item.check);
        if (now !== item.expected) {
          warnings.push(`The expected result of ${item.case}/${item.check} changed from ${item.expected} to ${now} since the baseline ${previous.run_id}, where it was unstable.`);
        }
      }
    }
    if (fullBaseRecords(earlier, spec.sha256).some((run) => run.is_baseline && sameCode(run.code_snapshot, code.snapshot, repo) === false)) {
      warnings.push('An earlier baseline for this Spec ran on different code. A baseline describes the code before the change.');
    }
    if (loop) {
      warnings.push(loopEnded
        ? `The loop for this Spec has ended; it compared every run with its own baseline ${loop.baseline}.`
        : `The loop for this Spec keeps comparing with its own baseline ${loop.baseline} while it runs.`);
    }
  } else {
    record.baseline_unavailable_reason = !base ? 'no_baseline' : base.is_baseline ? null : base.baseline_unavailable_reason ?? 'execution_blocked';
    const results = comparisonOf({ base, runsDirectory: runs, outcomes, cases, digests, runDigests, unavailableReason: record.baseline_unavailable_reason });
    const gating = results.filter((entry) => entry.role === 'gating');
    // A partial run never passes, even when it names every package. Nor does
    // a light-tier run whose adapter reported model use, nor a trial.
    record.verdict = cloudPause || moved || packagesMoved ? 'unverified' : gating.some((entry) => entry.after === 'fail') ? 'fail'
      : tripped.length || trial || liveWithheld.length ? 'unverified'
        : record.scope === 'full' && status === 'completed' && !skipped.length && gating.length && gating.every((entry) => entry.after === 'pass') ? 'pass' : 'unverified';
    // A trial says that every gating check passed only when it ran every
    // package: one that left a package out has no result of its checks.
    if (trial && !cloudPause && record.scope === 'full' && !skipped.length && !moved && !packagesMoved && gating.length && gating.every((entry) => entry.after === 'pass')) record.trial_gating_passed = true;
    // The comparison holds only when both sides ran the same way. It is shown,
    // not enforced: the verdicts stay as they are. A partial run makes one
    // attempt of each package unless --attempts says otherwise. Inside a loop
    // only Harbor can still differ: other settings are refused.
    if (base?.is_baseline && base.environment_ref) {
      const previousBackend = base.environment_ref.backend ?? 'docker';
      if (previousBackend !== backend) warnings.push(`This run used ${backend} and baseline ${base.run_id} used ${previousBackend}.`);
      const names = { agent: 'agent', model: 'model', attempts: 'attempts', harbor: 'Harbor version' };
      // A screen run makes one attempt of each package by design.
      const differ = Object.keys(names).filter((key) => key in base.environment_ref
        && (key !== 'attempts' || (role !== 'screen' && !trial && (!partial || options.attempts !== undefined)))
        && (base.environment_ref[key] ?? null) !== (record.environment_ref[key] ?? null));
      if (differ.length) {
        warnings.push(`The settings of this run differ from those of the baseline ${base.run_id}: ${differ.map((key) => `${names[key]} ${record.environment_ref[key] ?? 'none'} here, ${base.environment_ref[key] ?? 'none'} in the baseline`).join('; ')}. A different result may come from that, not from the change.`);
      }
    }
    // The lines no check verifies, of the packages that ran: the user judges
    // them at acceptance, from what the evaluated agent produced. A line whose
    // judge check this run counted as gating is verified by that check, so it
    // is not among them.
    const heldJudged = new Set(judgeGating.map((entry) => {
      const at = String(entry).indexOf(':');
      return at > 0 ? judgeKey(String(entry).slice(0, at), String(entry).slice(at + 1)) : String(entry);
    }));
    const manual = ran.flatMap((item) => manualEntries(item)
      .filter((entry) => !heldJudged.has(judgeKey(item.id, entry.then)))
      .map((entry) => ({ case: item.id, then: thenKey(entry.then), reason: entry.reason.trim() })));
    comparison = { schema_version: '1.0', run_id: runId, baseline: record.baseline, base_run: record.base_run, results, manual };
    writeJSON(path.join(directory, 'compare.json'), comparison);
    if (parallel) {
      const still = (() => { try { return parallelRunInputs(repo, name); } catch { return null; } })();
      if (still?.join !== parallel.join || checksConfirmation(repo, name, spec.sha256).current?.id !== parallel.plan) {
        record.verdict = 'unverified';
        warnings.push('The submitted candidate, frozen eval or reviewed run plan changed during execution.');
      }
      parallel.compare_digest = digest(readFileSync(path.join(directory, 'compare.json')));
      parallel.business_failures = outcomes.filter((outcome) => !liveWithheld.some((entry) => entry.case === outcome.id) && failedValidly(outcome, cases.find((item) => item.id === outcome.id).checks)).map((outcome) => outcome.id);
    }
  }
  // Count the final verdict, not just whether Harbor returned a result.
  if (acceptedBudget && executes) {
    const { budget, used: before } = acceptedBudget;
    const full = Number(scope === 'full');
    const effective = Number(full && effectiveIteration(record));
    const after = { ...before, iterations: before.iterations + (budget.technical_runs === undefined ? full : effective),
      technical_runs: before.technical_runs + full, effective_iterations: before.effective_iterations + effective,
      inconclusive_runs: before.inconclusive_runs + full - effective,
      run_minutes: tenths((before.run_minutes ?? 0) + (usage.minutes ?? 0)),
      cost_usd: (before.cost_usd ?? null) === null && usage.cost_usd === null ? null : money((before.cost_usd ?? 0) + (usage.cost_usd ?? 0)) };
    const facts = acceptedBudgetFacts(budget, after);
    warnings.push(`The user accepted run ${acceptedBudget.run ?? 'unknown'} of this loop, and this ${trial ? 'trial' : 'run'} counts in the budget they agreed to for it (${budgetLimits(budget)})${scope === 'full'
      ? '' : `: it is no full run${typeof budget.run_minutes === 'number' ? ', and its run minutes count' : ''}`}. With it the loop has used ${facts.used}${facts.reached ? ', so the budget is used up' : `, which leaves ${facts.left}`}. ${facts.end}`);
  }
  const runJson = path.join(directory, 'run.json');
  writeJSON(runJson, record);
  appendRunIndex(runs, { event: 'finish', ...(parallel ? { parallel: { join: parallel.join } } : {}), run_id: runId, execution_status: status, verdict: record.verdict, minutes: usage.minutes,
    // A miss of the selection check is kept here too: it refuses --affected
    // in its loop, and must go on doing so when the record of the run is lost.
    ...(checked?.misses.length ? { selection_check: checked } : {}),
    run_json: digest(readFileSync(runJson)) });
  // Inside a loop, a full head run writes its report at once, with Result
  // and Changes taken from the records.
  let report = null;
  if (side === 'head' && loop && record.scope === 'full') {
    try {
      const written = writeReport(repo, name, { run: runId });
      report = { file: written.file, created: written.created };
    } catch (error) {
      warnings.push(`The report of ${runId} could not be written (${error.message}); \`loop report --run ${runId}\` writes it.`);
    }
  }
  // A screen run that passed on code that already failed a gating check, with
  // these packages, agent and model, leads to no final run.
  const burned = role === 'screen' && record.verdict === 'pass'
    ? [...new Set(failuresOf(sameCodeResults(repo, runs, spec.sha256, earlier), record,
      new Set(comparison.results.filter((entry) => entry.role === 'gating').map((entry) => checkKey(entry.case, entry.check))), repo).map((entry) => entry.run_id))] : [];
  // The packages whose gating checks failed in an attempt that completed: a
  // result of the code, whatever else errored, and it counts.
  const failedHere = moved || packagesMoved ? [] : outcomes.filter((outcome) => failedValidly(outcome, cases.find((entry) => entry.id === outcome.id).checks)).map((outcome) => outcome.id);
  // What keeps this run from being a baseline a loop starts on, or from
  // passing.
  const unverifiedBy = [...(moved ? ['code_changed_during_run'] : []), ...(packagesMoved ? ['packages_changed_during_run'] : []),
    ...(!['completed', 'not_run'].includes(status) ? ['execution_incomplete'] : []), ...(record.scope === 'partial' ? ['partial'] : []),
    ...(tripped.length ? ['model_use'] : []), ...(trial ? ['trial'] : []), ...(skipped.some((item) => item.reason === 'final_stopped') ? ['final_stopped'] : []),
    ...(side !== 'base' && liveWithheld.length ? ['live_withheld'] : [])];
  const baseFacts = side !== 'base' ? null : {
    // Whether a loop can start on this base record as far as the record
    // goes; loop start checks the confirmation, the plan and the start code.
    loop_baseline: { usable: (record.is_baseline || status === 'not_run') && !record.baseline_mismatch?.length && !unproved.length,
      reasons: [...unverifiedBy.filter((entry) => entry !== 'trial'), ...(record.baseline_mismatch?.length ? ['baseline_mismatch'] : []), ...(unproved.length ? ['skipped_unproved'] : [])] },
    confirmation_current: Boolean(confirmed),
    ...(pin ? { start_code: restoreHint(name, pin.loop, null) } : {}),
    ...(loop ? { loop: { started_at: loop.started_at, baseline: loop.baseline, ended: loopEnded } } : {}),
  };
  const headFacts = side === 'base' ? null : {
    in_loop: inLoop,
    // Whether this run could be accepted, as far as it goes: a passing full
    // head run of a loop, not a screen run. A pass outside a loop, or of a
    // trial, is no acceptance: no budget, final review or final run applies.
    acceptable: side === 'head' && (inLoop || Boolean(parallel)) && record.verdict === 'pass' && record.scope === 'full' && role !== 'screen' && !burned.length,
    ...(record.verdict === 'pass' && !inLoop && !parallel ? { not_acceptance: 'This pass was made outside a loop: no budget, final review or final run applies to it, so it is not an acceptance.' } : {}),
    ...(trial ? { not_acceptance: 'A trial is never a baseline, a run of a loop, an accepted run or a proof; its completed failures count for its code.' } : {}),
    // A failure in an attempt that completed counts for this code with these
    // packages, agent and model: no run of that code can be accepted.
    ...(failedHere.length ? { failures_count: { cases: failedHere, ...(role === 'final' ? { final_failed: true } : {}) } } : {}),
    ...(burned.length ? { failed_before: burned } : {}), ...(passedFinal ? { final_passed_before: passedFinal } : {}),
    ...(tripped.length ? { loop_ended: { reason: 'tier_changed', cases: tripped } } : {}),
  };
  return {
    ...(parallel ? { parallel, disposition: parallelDisposition(record) } : {}),
    ...(prepared ? { runtime_digest: prepared.digest } : {}),
    run_id: runId, ...linkage, directory, side, ...(cloud ? { backend } : {}), scope: record.scope, ...(selection ? { selection } : {}), role, execution_status: status, verdict: record.verdict,
    ...(record.model_access ? { model_access: record.model_access } : {}),
    // A run of the affected packages says in one fixed sentence how much of
    // the change it ran: of every package of the change, those it left out
    // and those that cannot run yet alike (skipped). not_run names the ones
    // it left out as not affected.
    ...(options.affected ? { summary: `ran ${outcomes.length} of ${outcomes.length + skipped.length} packages; ${skipped.length} not run; this is not a pass`,
      not_run: notRun, affected: affectedNow } : {}),
    is_baseline: record.is_baseline, baseline: record.baseline, base_run: record.base_run ?? null, baseline_unavailable_reason: record.baseline_unavailable_reason,
    cases: options.result ? outcomes.map((outcome) => caseResult(directory, outcome)) : record.cases,
    ...(cloudPause ? { cloud_pause: cloudPause } : {}),
    skipped, warnings, run_plan: plan, attempts: record.environment_ref.attempts_by_case, usage,
    ...(executes ? { jobs: jobs.value, ran_alone: record.environment_ref.ran_alone } : {}),
    host_env: record.host_env, ...(record.live_withheld ? { live_withheld: record.live_withheld } : {}),
    ...(record.browser_recovery ? { browser_recovery: record.browser_recovery } : {}),
    ...(record.blocked_checks ? { blocked_checks: record.blocked_checks } : {}), ...(approval ? { cost_approval: approval } : {}),
    ...(identity ? { build_digest: buildDigest, identity: identityFacts(identity.identities) } : {}),
    ...(checked ? { selection_check: checked } : {}),
    ...(side !== 'base' ? { tier } : {}), ...(tripped.length ? { tier_changed: record.tier_changed } : {}), ...(report ? { report } : {}),
    ...(trial && record.trial_gating_passed ? { trial_gating_passed: true } : {}),
    unverified_by: unverifiedBy,
    // Every check, then the gating ones alone: only they decide the verdict.
    ...(side === 'base' ? { baseline_mismatch: record.baseline_mismatch, baseline_unstable: record.baseline_unstable, ...baseFacts } : {
      compare: tallyOf(comparison.results), compare_gating: tallyOf(comparison.results, 'gating'), ...headFacts }),
    suggestion: inLoop ? { command: ['loop', 'status', name, '--repo', repo], why: 'the loop\'s state after this run, and what it allows now' } : null,
  };
}

// The runs of a change, newest last, with what each one is: base, head or
// trial, full or partial, its loop, its code and result, and whether the run
// index keeps it only (lost) or it never finished (interrupted). side keeps
// one side. Read-only.
export function listRuns(repo, name, { side } = {}) {
  if (side !== undefined && !['base', 'head', 'trial'].includes(side)) throw new Error('--side is base, head or trial.');
  const runsDirectory = path.join(eddDirectory(repo, name), 'runs');
  const runs = readRuns(runsDirectory).filter((run) => !side || run.side === side);
  return { change: name,
    runs: runs.map((run) => ({ run_id: run.run_id, side: run.side, scope: run.scope ?? 'full', role: run.role ?? null, started_at: run.started_at ?? null,
      finished_at: run.finished_at ?? null, spec: run.spec_snapshot?.sha256 ?? null, loop: run.loop?.started_at ?? null,
      execution_status: run.execution_status, verdict: run.verdict ?? null, is_baseline: run.is_baseline === true,
      code: { commit: run.code_snapshot?.commit ?? null, digest: codeIdentity(run.code_snapshot, repo) ?? run.code_identity ?? null,
        uncommitted: run.code_snapshot?.changed_files?.length ?? 0 },
      cases: (run.cases ?? []).map((item) => item.id), minutes: run.usage?.minutes ?? null,
      ...(run.cost_approval ? { cost_approval: run.cost_approval } : {}), ...(isLost(run) ? { lost: true } : {}), ...(isInterrupted(run) ? { interrupted: true } : {}),
      ...(run.at_start ? { at_start: true } : {}) })),
    ledger: ledgerState(runsDirectory) };
}

// One run as it is recorded: run.json, or what the run index keeps of a
// lost or interrupted one, its comparison, the attempts of each package and
// its run index entries. Read-only.
export function showRun(repo, name, { run } = {}) {
  if (!filled(run)) throw new Error('--run names the run to show.');
  const runsDirectory = path.join(eddDirectory(repo, name), 'runs');
  const record = readRuns(runsDirectory).find((entry) => entry.run_id === run);
  if (!record) throw new Error(`No run ${run} in .genesis/edd/${name}/runs/ or its run index.`);
  const folder = path.join(runsDirectory, run);
  let compare = null;
  try { compare = readJSON(path.join(folder, 'compare.json')); } catch { /* a base record or no comparison */ }
  const attempts = Object.fromEntries((record.cases ?? []).map((item) => [item.id, readAttempts(path.join(folder, item.id, 'attempts.json'))
    ?? (isInterrupted(record) ? trialAttempts(path.join(folder, item.id), record.check_steps?.[item.id] ?? packageLayout(path.dirname(runsDirectory), item.id), record.model_usage) : null)]));
  const index = readRunIndex(runsDirectory).runs.get(run) ?? { start: null, finish: null };
  return { change: name, run: record, compare, attempts, index, folder_exists: existsSync(folder), usage: runUsage(runsDirectory, record) };
}

// Direct runs have an index and per-attempt job records, not a packed manifest.
// Reconciliation never promotes recovered bytes to business results.
export function reconcileRun(repo, name, { run, recover = false } = {}) {
  if (typeof run !== 'string' || !/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(run)) throw new Error('Pass a Cloud run ID with --run ID.');
  const runs = localPath(eddDirectory(repo, name), 'runs');
  const { start, finish } = readRunIndex(runs).runs.get(run) ?? {};
  if (start?.backend !== 'instabox' || !Array.isArray(start.cases) || !start.cases.length) throw new Error('No indexed Cloud attempts for this run.');
  const records = [];
  const recordFile = localPath(runs, `${run}/run.json`);
  const skipped = new Set();
  if (existsSync(recordFile)) {
    try {
      const record = readJSON(recordFile);
      if (record.run_id === run) for (const item of record.skipped ?? []) {
        if (item.reason === 'cloud_paused' || item.reason === 'final_stopped') skipped.add(item.case);
      }
    } catch { /* a lost run.json doesn't prevent checking its known jobs */ }
  }
  for (const id of start.cases) {
    const count = start.attempts?.[id];
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) || !Number.isSafeInteger(count) || count < 1 || count > 1000) {
      throw new Error('Invalid indexed Cloud case or attempt count.');
    }
    for (let n = 1; n <= count; n++) {
      const checkpoint = start.checkpoint ? checkpointAttempt(runs, start, id, n) : null;
      const dir = checkpoint?.dir ?? localPath(runs, `${run}/${id}/logs/attempt-${n}`);
      const item = { case: id, attempt: n };
      if (checkpoint?.pending || checkpoint?.missing) {
        records.push({ ...item, status: checkpoint.pending ? 'not_started' : 'job_record_missing' });
        continue;
      }
      if (!existsSync(path.join(dir, 'job.json'))) {
        records.push({ ...item, status: skipped.has(id) ? 'not_started' : missingJobReason(path.dirname(dir)) });
        continue;
      }
      records.push({ ...item, ...inspectAttempt(dir, recover) });
    }
  }
  const counts = { not_submitted: 0, active: 0, completed: 0, failed: 0, unresolved: 0 };
  for (const row of records) {
    if (row.status === 'not_started' || row.status === 'runner_preflight_unavailable' || row.accepted === false) counts.not_submitted++;
    else if (row.status === 'complete') counts.completed++;
    else if (['failed', 'blocked'].includes(row.status)) counts.failed++;
    else if (row.accepted && row.status !== 'job_expired') counts.active++;
    else counts.unresolved++;
  }
  const next = counts.unresolved || counts.active ? 'reconcile_again'
    : start.checkpoint && finish?.execution_status !== 'completed' ? 'preview_resume'
      : counts.completed ? 'review_existing_results' : 'review_cleanup_and_authorization';
  return { change: name, run_id: run, records, counts, next, automatic_retry: false, run_changed: false,
    ...(next === 'preview_resume' ? { resume: ['run', 'resume', name, '--run', run, '--plan'] } : {}),
    note: 'GET only. Do not resubmit unresolved work. Key handoff is not usage or billing. A verified result.tgz is not a baseline or verdict.' };
}

// A run compared with a base record of its Spec export: by default the
// latest valid baseline of the export, else the base record against names.
// The comparison is the one a run makes of itself, from the recorded results
// of both, so a run can be compared again with another baseline. Read-only.
export function compareRuns(repo, name, { run, against } = {}) {
  if (!filled(run)) throw new Error('--run names the run to compare.');
  const runsDirectory = path.join(eddDirectory(repo, name), 'runs');
  const all = readRuns(runsDirectory);
  const record = all.find((entry) => entry.run_id === run);
  if (!record) throw new Error(`No run ${run} in .genesis/edd/${name}/runs/ or its run index.`);
  if (!usableRun(record)) throw new Error(`${run} is ${isLost(record) ? 'lost: its record is gone' : 'interrupted: it never finished'}, so it has no results to compare.`);
  const spec = record.spec_snapshot?.sha256 ?? null;
  const base = against ? all.find((entry) => entry.run_id === against) : latestValidBaseline(all, spec).base;
  if (against && !base) throw new Error(`No run ${against} in .genesis/edd/${name}/runs/.`);
  if (base && (base.side !== 'base' || !usableRun(base))) throw new Error(`${base.run_id} is no base record whose results can be read.`);
  const warnings = [];
  if (base && base.spec_snapshot?.sha256 !== spec) warnings.push(`${base.run_id} was recorded for another Spec export than ${run}.`);
  if (base && (base.scope ?? 'full') !== 'full') warnings.push(`${base.run_id} is a partial base record.`);
  if (base && sameCode(base.code_snapshot, record.code_snapshot, repo) === true) warnings.push(`${base.run_id} and ${run} ran the same code.`);
  // Each package's checks as they are now, with the roles the run counted.
  const root = eddDirectory(repo, name);
  const cases = (record.cases ?? []).map((item) => {
    let declared = {};
    try { declared = readJSON(path.join(root, 'evals', item.id, 'tests/checks.json')) ?? {}; } catch { /* no longer there */ }
    return { id: item.id, checks: runChecks(item.id, declared, record.judge_gating) };
  });
  const outcomes = cases.map((item) => {
    const folder = path.join(runsDirectory, run, item.id);
    return { id: item.id, results: readResults(folder, item.checks),
      counts: readCounts(folder, item.checks, record.environment_ref?.attempts_by_case?.[item.id] ?? record.environment_ref?.attempts ?? 1) };
  });
  const evals = (() => { try { return casesDigests(validateEval(repo, name).cases); } catch { return null; } })();
  const changedSince = evals ? cases.map((item) => item.id).filter((id) => !samePackage(digestsAt(record, id), digestsAt(evals, id))) : [];
  if (changedSince.length) warnings.push(`${changedSince.join(', ')} changed since ${run}: the checks are read as they are now.`);
  const results = comparisonOf({ base, runsDirectory, outcomes, cases, digests: record.task_digest ?? {}, runDigests: record.run_digest ?? {},
    unavailableReason: base && !base.is_baseline ? base.baseline_unavailable_reason ?? 'execution_blocked' : 'no_baseline' });
  return { change: name, run, against: base?.run_id ?? null, side: record.side, results, compare: tallyOf(results), compare_gating: tallyOf(results, 'gating'), warnings };
}

// Removes the Docker containers, networks and volumes Harbor made for one
// run's trials, and only those: the compose projects named after the trial
// folders of that run (harbor_projects, and the trial folders on disk for a
// run that never finished). Nothing else is pruned or removed; images stay.
// { run_id, projects, removed: { containers, networks, volumes }, errors }.
export function cleanupRun(repo, name, { run } = {}) {
  if (!filled(run)) throw new Error('--run names the run whose Harbor containers to remove.');
  const runsDirectory = path.join(eddDirectory(repo, name), 'runs');
  const record = readRuns(runsDirectory).find((entry) => entry.run_id === run);
  if ((record?.environment_ref?.backend ?? readRunIndex(runsDirectory).runs.get(run)?.start?.backend) === 'instabox') {
    throw new Error('The Genesis runner owns InstaBox cleanup. Check the cloud receipt and its deletion deadline.');
  }
  if (record?.environment_ref?.backend === 'daytona' || readRunIndex(runsDirectory).runs.get(run)?.start?.backend === 'daytona') {
    throw new Error('Harbor manages Daytona sandbox deletion. Check Daytona for an interrupted run.');
  }
  const folder = path.join(runsDirectory, run);
  if (!record && !existsSync(folder)) throw new Error(`No run ${run} in .genesis/edd/${name}/runs/ or its run index.`);
  const trials = new Map();
  for (const entries of Object.values(record?.harbor_projects ?? {})) for (const entry of Array.isArray(entries) ? entries : []) if (entry?.project) trials.set(entry.project, entry);
  let caseFolders = [];
  try { caseFolders = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { /* lost */ }
  for (const id of caseFolders) for (const entry of trialProjects(path.join(folder, id))) trials.set(entry.project, entry);
  const docker = (args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 });
  if (docker(['info', '--format', '{{.ServerVersion}}']).status !== 0) {
    throw blocked('Docker is not running.', repo, name, [{ code: 'docker_unavailable', kind: 'technical', owner: 'agent', layer: 'machine',
      message: 'Docker is not running on this machine, so the containers of this run cannot be listed or removed.' }]);
  }
  // Every compose project on this machine, read only to find those of this
  // run's trials: a trial's environment, and a verifier in its own one.
  const label = 'com.docker.compose.project';
  const known = new Set();
  for (const kind of [['ps', '-a'], ['network', 'ls'], ['volume', 'ls']]) {
    const out = docker([...kind, '--filter', `label=${label}`, '--format', `{{.Label "${label}"}}`]);
    for (const line of String(out.stdout ?? '').split('\n')) if (line.trim()) known.add(line.trim());
  }
  const prefixes = [...trials.values()].map((entry) => entry.prefix).filter(Boolean);
  const projects = [...new Set([...trials.keys(), ...[...known].filter((project) => prefixes.some((prefix) => project.startsWith(prefix)))])].sort();
  const removed = { containers: [], networks: [], volumes: [] };
  const errors = [];
  for (const project of projects) {
    const ids = (args) => String(docker(args).stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
    const filter = ['--filter', `label=${label}=${project}`];
    for (const [key, list, remove] of [['containers', ['ps', '-a', '-q', ...filter], ['rm', '-f']], ['networks', ['network', 'ls', '-q', ...filter], ['network', 'rm']],
      ['volumes', ['volume', 'ls', '-q', ...filter], ['volume', 'rm']]]) {
      const found = ids(list);
      if (!found.length) continue;
      const result = docker([...remove, ...found]);
      if (result.status === 0) removed[key].push(...found);
      else errors.push(`${project}: docker ${remove.join(' ')} failed: ${saidBy(result)}`);
    }
  }
  return { change: name, run_id: run, projects, removed, errors,
    ...(record && !record.finished_at && !isLost(record) ? { still_running_possible: true } : {}) };
}
