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
const VALUED = new Set(['-p', '-a', '-k', '-n', '-o', '--job-name', '-m', '--extra-docker-compose']);
const FLAGS = new Set(['--quiet', '--yes']);

const argv = process.argv.slice(2);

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
    appendFileSync(process.env.FAKE_HARBOR_LOG, `${JSON.stringify({ argv, env, cwd, env_local: dotenv, started_ms: started, finished_ms: Date.now(), id: ID, beside })}\n`);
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
  return { kind: 'results', values, ...(typeof given.$reward === 'number' ? { reward: given.$reward } : {}),
    ...(given.$usage !== null && typeof given.$usage === 'object' ? { usage: given.$usage } : {}), ...seconds(given), ...wait(given) };
}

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
    const entry = results[caseId];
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
    const recorded = checks.filter((check) => plan.values[check.id] !== 'missing').map((check) => ({
      id: check.id, result: plan.values[check.id], evidence: `fake verifier: ${caseId}/${check.id} attempt ${attempt} is ${plan.values[check.id]}`,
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
