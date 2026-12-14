#!/usr/bin/env node
// Stands in for Harbor in tests. It accepts the two calls Genesis EDD makes:
//
//   --version                     prints a fixed version line
//   run -p PACKAGE -a AGENT -k N -n 1 -o LOGS --job-name JOB --quiet [-m MODEL] [--yes]
//       [--extra-docker-compose FILE]
//
// A run writes LOGS/JOB/trial-<i>/result.json and, when the verifier "ran",
// trial-<i>/verifier/check-results.json and reward.json, for i = 1..N. Nothing
// is built or executed: the results are read from files.
//
// With -a genesis_fixture:FixtureAgent (eval check) every check gets the result
// the fixture named by GENESIS_EDD_FIXTURE expects in PACKAGE/tests/checks.json.
// A fixture script that does not exist fails the trial, as the real agent would.
//
// With -a nop (the empty-run probe of eval check) the program never runs, so
// every check is "unknown", as a verifier that finds no evidence reports.
// GENESIS_EDD_REPO/app/probe.json, keyed like results.json, stands in for a
// verifier that judges without evidence, to test a probe that fails.
//
// With any other agent the results come from the application:
// GENESIS_EDD_REPO/app/results.json, keyed by the package folder name.
//
//   { "<case>": { "<check>": "pass" } }              one value for every attempt
//   { "<case>": { "<check>": ["pass", "fail"] } }    one value per attempt
//   { "<case>": "error" }                            Harbor exits 1 and writes no trial
//   { "<case>": "exception" }                        each trial records exception_info
//                                                    and the verifier writes nothing
//   { "<case>": [{ "c1": "pass" }, "exception"] }    one case value per attempt;
//                                                    an "error" attempt writes no trial
//                                                    folder and Harbor exits 1
//
// A missing case, check or attempt is "unknown". A check value of "missing"
// leaves the check out of check-results.json; any other value is written as
// given. "$reward" in a case object overrides the reward the verifier writes.
// The reward is otherwise 1 when every gating check passed, else 0.
// "$usage" in a case object, such as { "n_input_tokens": 10, "cost_usd": 0.01 },
// is written as the trial's agent_result, as an adapter reports what it used.
//
// Before any trial the fake treats host variables as Harbor's `run` does. A
// package's task.toml declares one with a value that is, as a whole,
// ${NAME} or ${NAME:-default}, in [environment.env] or [verifier.env]
// ([solution.env] too under -a oracle), or with ${NAME} or ${NAME:-default}
// anywhere in a header of an MCP server of the environment (which the oracle
// and nop agents do not read). A value with other text around the template
// is literal text to Harbor, and so is ${NAME:?word}; ${NAME-word} it reads
// as a variable named `NAME-word` that has no default.
//
//   nothing declared                    the run goes on, with or without --yes
//   one without a default is not set    Harbor lists the missing variables and
//                                       exits 1, with or without --yes
//   otherwise, with --yes               the run goes on; a variable that is not
//                                       set takes its default
//   otherwise, without --yes            Harbor lists the variables and asks
//                                       "Proceed? (Y/n)"; with no terminal to
//                                       answer, as here, it aborts and exits 1
//
// Whether a declared variable is set matters only to the second row: Harbor
// asks about one that has a default and is not set too. A call that stops
// here writes no trial. The log line of a `run` call says what happened
// under host: { declared, set, stopped (null, "missing" or "asked") }.
//
// Every trial's result.json has started_at and finished_at, as Harbor writes
// them: trial-<i> starts one second after trial-<i-1> finished. A trial takes
// one second, or n seconds with "$seconds": n in its case object; under eval
// check, with "$seconds": n on the fixture in checks.json (beside its name and
// expect, which names check ids only). Nothing waits: only the times say so.
//
// "$wait_ms": n, in the same places, makes the call really take n more
// milliseconds for each attempt, for a test of a call that hangs.
//
// When FAKE_HARBOR_LOG names a file, every call appends one JSON line when it
// ends, with its arguments, the environment Genesis EDD passes, and when it
// started and ended (started_ms, finished_ms), so tests can assert on it. It
// has the folder the call was started in (cwd) and whether that folder held a
// `.env.local` then (env_local), the file the real Harbor loads into its
// environment from its working directory. The line also has the call's id
// and, under beside, the ids of the calls that ran at the same time as it.
// That is read from FAKE_HARBOR_LOG.order, where every call appends a line
// when it starts and another when it ends, so it rests on the order of those
// lines and on no clock. A call that is killed logs nothing, and later calls
// count it as still running.
//
// FAKE_HARBOR_MEET, a JSON object { "<case>": n }, makes every `run` call of
// that package end only once n calls, itself among them, were running at one
// time since it started. Under eval check, "<case>/<fixture>" and
// "<case>/_probe" name one call and come before "<case>". When every call of
// a group is given the size of the group, none ends before all have started,
// so they have overlapped whatever the machine's speed. A call that waits 30
// seconds for the others exits 4 and writes no trial.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Keep in step with FAKE_HARBOR_VERSION in edd.js. Importing this file would run it.
const VERSION = 'harbor 0.0.0 (fake)';
const FIXTURE_AGENT = 'genesis_fixture:FixtureAgent';
const LOGGED_ENV = ['GENESIS_EDD_REPO', 'GENESIS_EDD_HARNESS', 'GENESIS_EDD_FIXTURE', 'PYTHONPATH'];
const VALUED = new Set(['-p', '-a', '-k', '-n', '-o', '--job-name', '-m', '--extra-docker-compose', '--env']);
const FLAGS = new Set(['--quiet', '--yes']);

const argv = process.argv.slice(2);
// What a `run` call found of host variables, once it has looked.
let host = null;

function stop(message, status = 2) {
  process.stderr.write(`fake harbor: ${message}\n`);
  process.exit(status);
}

const ORDER = process.env.FAKE_HARBOR_LOG ? `${process.env.FAKE_HARBOR_LOG}.order` : null;
const ID = `${process.pid}.${Date.now()}`;
// The calls that ran at the same time as this one so far, and the most that
// ran at one time since it started, itself among them.
function company() {
  const lines = readFileSync(ORDER, 'utf8').split('\n').filter(Boolean);
  const running = new Set();
  const beside = new Set();
  let most = 0;
  let here = false;
  for (const line of lines) {
    const id = line.slice(1);
    if (line[0] === '-') running.delete(id);
    else running.add(id);
    if (id === ID) here = true;
    if (!here) continue;
    for (const other of running) if (other !== ID) beside.add(other);
    most = Math.max(most, running.size);
  }
  return { beside: [...beside], most };
}

if (ORDER) {
  const env = Object.fromEntries(LOGGED_ENV.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const started = Date.now();
  const cwd = process.cwd();
  const dotenv = existsSync(path.join(cwd, '.env.local'));
  appendFileSync(ORDER, `+${ID}\n`);
  process.on('exit', () => {
    const { beside } = company();
    appendFileSync(ORDER, `-${ID}\n`);
    appendFileSync(process.env.FAKE_HARBOR_LOG, `${JSON.stringify({ argv, env, cwd, env_local: dotenv, started_ms: started, finished_ms: Date.now(), id: ID, beside, ...(host ? { host } : {}) })}\n`);
  });
}

if (argv.length === 1 && argv[0] === '--version') {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (argv[0] !== 'run') stop(`unsupported arguments: ${argv.join(' ')}`);

const options = { flags: new Set() };
for (let index = 1; index < argv.length; index += 1) {
  const word = argv[index];
  if (FLAGS.has(word)) options.flags.add(word);
  else if (VALUED.has(word) && index + 1 < argv.length) options[word] = argv[++index];
  else stop(`unknown or incomplete argument: ${word}`);
}
for (const required of ['-p', '-a', '-o']) if (!options[required]) stop(`run needs ${required}`);
const attempts = Number(options['-k'] ?? '1');
if (!Number.isInteger(attempts) || attempts < 1) stop(`-k must be a whole number of 1 or more, got ${options['-k']}`);

const packageDirectory = options['-p'];
const caseId = path.basename(packageDirectory);
let declared;
try { declared = JSON.parse(readFileSync(path.join(packageDirectory, 'tests/checks.json'), 'utf8')); } catch (cause) {
  stop(`cannot read ${path.join(packageDirectory, 'tests/checks.json')}: ${cause.message}`);
}
const checks = Array.isArray(declared.checks) ? declared.checks : [];

// The host variables the package's task.toml declares, as Harbor reads them:
// [{ name, default (null when it has none) }]. The file is read line by
// line: a table header, a dotted key and an inline table say where a value
// is, and a string that starts and ends on its line is a value.
function hostVariables() {
  let text = '';
  try { text = readFileSync(path.join(packageDirectory, 'task.toml'), 'utf8'); } catch { return []; }
  const agent = options['-a'];
  const whole = ['environment.env', 'verifier.env', ...(agent === 'oracle' ? ['solution.env'] : [])];
  const headers = agent !== 'oracle' && agent !== 'nop';
  const parts = (dotted) => dotted.split('.').map((part) => part.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const KEY = String.raw`(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*`;
  const STRING = String.raw`"""(.*?)"""|'''(.*?)'''|"((?:[^"\\]|\\.)*)"|'([^']*)'`;
  const found = [];
  const add = (name, fallback) => { if (!found.some((entry) => entry.name === name && entry.default === fallback)) found.push({ name, default: fallback }); };
  const read = (where, value) => {
    const table = where.slice(0, -1);
    if (whole.includes(table.join('.'))) {
      const match = /^\$\{([^}:]+)(?::-(.*))?\}$/s.exec(value);
      if (match) add(match[1], match[2] ?? null);
    } else if (headers && table[0] === 'environment' && table[1] === 'mcp_servers' && table.at(-1) === 'headers') {
      for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g)) add(match[1], match[2] ?? null);
    }
  };
  const text1 = (match) => match.slice(1).find((entry) => entry !== undefined);
  let table = [];
  for (const line of text.split('\n')) {
    const header = /^\s*\[+([^\]]+)\]+\s*(?:#.*)?$/.exec(line);
    if (header) { table = parts(header[1]); continue; }
    const pair = new RegExp(`^\\s*(${KEY})\\s*=\\s*(.*)$`).exec(line);
    if (!pair) continue;
    const where = [...table, ...parts(pair[1])];
    if (pair[2].startsWith('{')) {
      for (const inner of pair[2].matchAll(new RegExp(`(${KEY})\\s*=\\s*(?:${STRING})`, 'g'))) read([...where, ...parts(inner[1])], text1(inner.slice(1)));
    } else {
      const value = new RegExp(`^(?:${STRING})`).exec(pair[2]);
      if (value) read(where, text1(value));
    }
  }
  return found;
}

// Stops the call as Harbor does before its first trial: for a declared
// variable without a default that is not set, and, without --yes, to ask
// whether the tasks may load the declared variables, which nobody answers.
function stopForHostVariables() {
  const declared = hostVariables();
  const names = [...new Set(declared.map((entry) => entry.name))];
  host = { declared: names, set: names.filter((name) => process.env[name] !== undefined), stopped: null };
  if (!declared.length) return;
  const missing = [...new Set(declared.filter((entry) => entry.default === null && process.env[entry.name] === undefined).map((entry) => entry.name))];
  if (missing.length) {
    host.stopped = 'missing';
    process.stdout.write(`Missing Environment Variables\n${missing.map((name) => `  ${name}`).join('\n')}\n\nExport them in your shell or pass --env-file.\n`);
    process.exit(1);
  }
  if (options.flags.has('--yes')) return;
  host.stopped = 'asked';
  process.stdout.write(`Environment Variables\n${names.map((name) => `  ${name}`).join('\n')}\n\nTasks in this run will load these from your environment. Proceed? (Y/n): \nAborted.\n`);
  process.exit(1);
}

// What happens in one attempt: no trial at all, a trial that raised, or a
// trial whose verifier recorded these values.
function fixturePlan() {
  const script = process.env.GENESIS_EDD_FIXTURE;
  if (!script || !existsSync(script)) {
    return { kind: 'exception', type: 'FileNotFoundError', message: `fixture script not found: ${script ?? '(GENESIS_EDD_FIXTURE is not set)'}` };
  }
  const name = path.basename(script).replace(/\.sh$/, '');
  const fixture = (declared.fixtures ?? []).find((entry) => entry?.name === name);
  const expect = fixture?.expect ?? {};
  return { kind: 'results', values: Object.fromEntries(checks.map((check) => [check.id, expect[check.id] ?? 'unknown'])), ...seconds(fixture), ...wait(fixture) };
}

// The seconds a trial takes, when the object gives them.
const seconds = (given) => (typeof given?.$seconds === 'number' && given.$seconds >= 0 ? { seconds: given.$seconds } : {});
// The milliseconds a trial really waits, when the object gives them.
const wait = (given) => (typeof given?.$wait_ms === 'number' && given.$wait_ms > 0 ? { wait: given.$wait_ms } : {});

function applicationResults(name = 'results.json') {
  const repo = process.env.GENESIS_EDD_REPO;
  if (!repo) stop('GENESIS_EDD_REPO is not set');
  const file = path.join(repo, 'app', name);
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (cause) { return stop(`cannot read ${file}: ${cause.message}`, 3); }
}

function applicationPlan(entry, attempt) {
  if (entry === 'error') return { kind: 'error' };
  if (entry === 'exception') return { kind: 'exception', type: 'RuntimeError', message: `the application failed in ${caseId}` };
  const given = entry !== null && typeof entry === 'object' ? entry : {};
  const values = Object.fromEntries(checks.map((check) => {
    const value = given[check.id];
    return [check.id, (Array.isArray(value) ? value[attempt - 1] : value) ?? 'unknown'];
  }));
  return { kind: 'results', values, evidence: given.$evidence, ...(typeof given.$reward === 'number' ? { reward: given.$reward } : {}),
    ...(given.$usage !== null && typeof given.$usage === 'object' ? { usage: given.$usage } : {}), ...seconds(given), ...wait(given) };
}

stopForHostVariables();

// Waits until as many calls as FAKE_HARBOR_MEET asks of this package were
// running at one time.
const meets = ORDER && process.env.FAKE_HARBOR_MEET ? JSON.parse(process.env.FAKE_HARBOR_MEET) : {};
const called = options['-a'] === FIXTURE_AGENT ? path.basename(process.env.GENESIS_EDD_FIXTURE ?? '').replace(/\.sh$/, '') : options['-a'] === 'nop' ? '_probe' : null;
const meet = (called ? meets[`${caseId}/${called}`] : undefined) ?? meets[caseId];
if (meet > 1) {
  const deadline = Date.now() + 30_000;
  while (company().most < meet) {
    if (Date.now() > deadline) stop(`${caseId} waited 30 seconds to run beside ${meet - 1} other call${meet === 2 ? '' : 's'}`, 4);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}

const fixture = options['-a'] === FIXTURE_AGENT;
const results = fixture ? null : applicationResults(options['-a'] === 'nop' ? 'probe.json' : 'results.json');
const job = path.join(options['-o'], options['--job-name'] ?? 'harbor');
// The first attempt starts with this call; each later one, one second after
// the one before it finished.
const clock = Date.now();
const at = (offset) => new Date(clock + offset * 1000).toISOString();
let offset = 0;
let status = 0;
let written = 0;
for (let attempt = 1; attempt <= attempts; attempt += 1) {
  let plan;
  if (fixture) plan = fixturePlan();
  else {
    let entry = results[caseId];
    // Exercise repairs on an unchanged source tree, varying only the launch argv.
    if (caseId === 'runtime-probe' && entry?.$start) {
      const launch = JSON.parse(readFileSync(path.join(process.env.GENESIS_EDD_HARNESS, 'harness.json'), 'utf8'));
      entry = entry.$start[launch.start.join(' ')] ?? { start: 'fail', reply: 'fail', shape: 'fail' };
    }
    plan = applicationPlan(Array.isArray(entry) ? entry[attempt - 1] : entry, attempt);
  }
  if (plan.kind === 'error') {
    status = 1;
    process.stderr.write(`fake harbor: ${caseId} attempt ${attempt} could not start\n`);
    continue;
  }
  if (plan.wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, plan.wait);
  const trial = path.join(job, `trial-${attempt}`);
  mkdirSync(trial, { recursive: true });
  const took = plan.seconds ?? 1;
  const outcome = { task_name: caseId, trial_name: `trial-${attempt}`, agent: options['-a'], model: options['-m'] ?? null,
    started_at: at(offset), finished_at: at(offset + took) };
  offset += took + 1;
  if (plan.usage) outcome.agent_result = plan.usage;
  if (plan.kind === 'exception') {
    outcome.exception_info = { exception_type: plan.type, exception_message: plan.message };
  } else {
    const verifier = path.join(trial, 'verifier');
    mkdirSync(verifier, { recursive: true });
    // A value 'blocked:CAUSE' is a check an outside service blocked, written
    // as the helper does (unknown, evidence "blocked: CAUSE"); 'RESULT/blocked:CAUSE'
    // keeps RESULT, as a verifier that marks it blocked but records another result.
    const written = (value) => {
      const match = typeof value === 'string' ? value.match(/^(?:(pass|fail|unknown)\/)?blocked:(.+)$/) : null;
      return match ? { result: match[1] ?? 'unknown', evidence: `blocked: ${match[2]}` } : null;
    };
    const recorded = checks.filter((check) => plan.values[check.id] !== 'missing').map((check) => ({
      id: check.id, result: written(plan.values[check.id])?.result ?? plan.values[check.id],
      evidence: written(plan.values[check.id])?.evidence ?? plan.evidence?.[check.id] ?? `fake verifier: ${caseId}/${check.id} attempt ${attempt} is ${plan.values[check.id]}`,
    }));
    const passed = checks.filter((check) => check.role === 'gating').every((check) => plan.values[check.id] === 'pass');
    const reward = plan.reward ?? (passed ? 1 : 0);
    writeFileSync(path.join(verifier, 'check-results.json'), `${JSON.stringify({ results: recorded }, null, 2)}\n`);
    writeFileSync(path.join(verifier, 'reward.json'), `${JSON.stringify({ reward })}\n`);
    outcome.verifier_result = { rewards: { reward } };
  }
  writeFileSync(path.join(trial, 'result.json'), `${JSON.stringify(outcome, null, 2)}\n`);
  written += 1;
}
process.stdout.write(`fake harbor: ${caseId} wrote ${written} of ${attempts} trials with ${options['-a']}\n`);
process.exit(status);
