// Genesis Map beside Genesis EDD. Installing EDD also installs Genesis Map,
// the separate tool that maps a project's business flows: its CLI with uv,
// and its skill with that CLI. It is done once, the user is told, and a
// Genesis Map that is there is left as it is. EDD never needs it: whatever
// happens here, no other command fails or changes.
//
// The attempt is recorded in .genesis-map.json beside the dependencies,
// outside the packaged Codex plugin. Once per installation, the record is
// written before anything is started, so an attempt that is interrupted is
// still on record and still told. Everything takes its environment, the
// package root and the function that runs a command as options, so a test
// gives fakes for uv and the Map CLI.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './project.js';
import installation from './installation.cjs';

// The Genesis Map this release installs. A release bumps the commit.
export const MAP_REPOSITORY = 'https://github.com/GenesisAgentInfra/genesis';
export const MAP_COMMIT = 'f298bd596f9e9474a573ca25c04fe565476dd59b';
// uv's name for the tool, and the command it installs.
export const MAP_PACKAGE = 'genesis-ci';
const MAP_COMMAND = 'genesis';
const MAP_SOURCE = `git+${MAP_REPOSITORY}@${MAP_COMMIT}#subdirectory=packages/genesis_ci`;
const PINNED = Object.freeze({ repository: MAP_REPOSITORY, commit: MAP_COMMIT });

export const MAP_STATE_FILE = '.genesis-map.json';
const STATE_SCHEMA = 'genesis-edd.map-tool/1';
// Set to 1, it keeps the automatic install from running.
export const SKIP_VARIABLE = 'GENESIS_EDD_SKIP_MAP';
export const MAP_AGENTS = ['claude', 'codex', 'both', 'none'];

const INSTALL_TIMEOUT = 5 * 60_000;
const SKILL_TIMEOUT = 2 * 60_000;
const PROBE_TIMEOUT = 30_000;
// The automatic attempt runs in front of a command somebody is waiting for,
// and an agent often gives one command two minutes. So all of its steps
// together get this long, and the step that is running then is stopped. The
// user's own `map install` gives every step its own limit above.
export const AUTOMATIC_BUDGET = 75_000;
// A record that says its attempt is running is believed while that process
// lives, and no longer than this.
const RUNNING_FOR_AT_MOST = 15 * 60_000;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (commit) => commit.slice(0, 7);
// A word of a command a person may paste into a shell.
const quoted = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll('\'', '\'\\\'\'')}'`);

// Runs an installer or a probe without a shell: no stdin, a time limit, and
// its output kept, so nothing of it reaches stdout. `echo` passes the output
// on to stderr once the command ended.
function runCommand(file, args, { env, timeout, echo = false }) {
  const result = spawnSync(file, args, { env, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  if (echo) {
    for (const text of [stdout, stderr]) if (text) process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
  }
  return { status: result.status, stdout, stderr, timed_out: result.error?.code === 'ETIMEDOUT', error: result.error?.message ?? null };
}

// `run` with one time limit for every command it is given, together: each
// gets what is left of `budget`, or its own limit when that is shorter.
function within(run, budget) {
  const end = Date.now() + budget;
  const why = `It did not end within the ${Math.round(budget / 1000)} seconds an install Genesis EDD makes by itself gets in all, and was stopped. \`map install\` gives uv ${INSTALL_TIMEOUT / 60_000} minutes.`;
  return (file, args, options) => {
    const left = end - Date.now();
    if (left <= 0) return { status: null, stdout: '', stderr: '', timed_out: true, error: null, why };
    if (left >= options.timeout) return run(file, args, options);
    const result = run(file, args, { ...options, timeout: left });
    return result.timed_out ? { ...result, why } : result;
  };
}

// The last lines a command that failed printed, or why it did not run.
function tailOf(result, timeout) {
  if (result.timed_out) return result.why ?? `It did not end within ${Math.round(timeout / 1000)} seconds and was stopped.`;
  const lines = (result.stderr.trim() || result.stdout.trim()).split('\n').map((line) => line.trimEnd()).filter(Boolean);
  const tail = lines.slice(-12).join('\n').slice(-2000);
  return tail || result.error || `It exited with status ${result.status}.`;
}

// The absolute path of a program on the PATH of the given environment.
export function findOnPath(name, env = process.env) {
  for (const directory of String(env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const file = path.resolve(directory, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

const homeOf = (env) => env.HOME || os.homedir();
// Where the Map CLI puts its skill for each agent: the folder Claude Code
// reads, and the one Codex and others read.
const skillFolder = (agent, env) => path.join(homeOf(env), agent === 'claude' ? '.claude' : '.agents', 'skills', 'genesis');
const agentsOf = (agent) => (agent === 'both' ? ['claude', 'codex'] : agent === 'none' ? [] : [agent]);

// Which agent a plugin install serves, read from where the package is and
// from the session's environment: Claude Code sets CLAUDECODE and keeps its
// plugins under a .claude folder, Codex sets CODEX_ variables and keeps its
// under .codex. Signs of both, or of neither, give both.
export function detectAgent(env = process.env, root = ROOT) {
  const folders = path.resolve(root).split(path.sep);
  const claude = env.CLAUDECODE !== undefined || folders.includes('.claude');
  const codex = Object.keys(env).some((name) => name.startsWith('CODEX_')) || folders.includes('.codex');
  return claude === codex ? 'both' : claude ? 'claude' : 'codex';
}

// The two commands, as a person runs them by hand.
const handCommands = (agent) => [
  `uv tool install --python 3.12 "${MAP_SOURCE}"`,
  ...(agent === 'none' ? [] : [`"$(uv tool dir --bin)/${MAP_COMMAND}" agent install --agent ${agent}`]),
];

export const mapStateFile = (root = ROOT) => path.join(path.resolve(root) === path.resolve(ROOT) ? installation.directory : root, MAP_STATE_FILE);
// The recorded attempt, null when none is recorded or the file does not read.
export function readMapState(root = ROOT) {
  try {
    const record = JSON.parse(readFileSync(mapStateFile(root), 'utf8'));
    return isRecord(record) && isRecord(record.outcome) && typeof record.outcome.state === 'string' ? record : null;
  } catch { return null; }
}
// Writes the record whole, through a file beside it, so a reader never sees
// half of one. `fresh` writes it only where there is none, which is how one
// of two attempts that start together gets to be the one that runs. Returns
// written, taken (fresh, and a record was there), or unwritable: a package
// folder that cannot be written keeps no record, and nothing fails.
function writeMapState(root, record, { fresh = false } = {}) {
  const file = mapStateFile(root);
  const draft = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(draft, `${JSON.stringify(record, null, 2)}\n`);
    if (!fresh) renameSync(draft, file);
    else {
      try { linkSync(draft, file); } catch (error) {
        if (error?.code === 'EEXIST') return 'taken';
        // A file system without links: the record is written all the same.
        renameSync(draft, file);
      }
    }
    return 'written';
  } catch { return 'unwritable'; } finally {
    try { rmSync(draft, { force: true }); } catch { /* nothing to remove */ }
  }
}

// Whether the attempt a record was written for is still running: the record
// names its process until the attempt ends and writes what became of it.
function isRunning(record) {
  const pid = record?.running?.pid;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  if (!(Date.now() - Date.parse(record.attempted_at) < RUNNING_FOR_AT_MOST)) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

// What the Map CLI prints for `version`: "genesis-ci 0.1.0 (commit ...)".
// null for anything else, which is how a program that only has its name is told apart.
function mapVersion(cli, { env, run }) {
  const answer = run(cli, ['version'], { env, timeout: PROBE_TIMEOUT });
  const said = answer.status === 0 ? answer.stdout.trim().split('\n')[0].trim() : '';
  return said === MAP_PACKAGE || said.startsWith(`${MAP_PACKAGE} `) ? said : null;
}
const uvLists = (listed) => listed.status === 0 && new RegExp(`^${MAP_PACKAGE}(\\s|$)`, 'm').test(listed.stdout);

// What `genesis agent status --agent AGENT` says of that agent's folder.
// state: not_installed, current, different (another version, or edited), or
// unknown with the CLI's own words. A line about a skill folder of another
// name (the skill's earlier name) is not about this one.
function skillState(cli, agent, { env, run }) {
  const expected = skillFolder(agent, env);
  const result = run(cli, ['agent', 'status', '--agent', agent], { env, timeout: PROBE_TIMEOUT });
  if (result.status !== 0) return { agent, path: expected, state: 'unknown', detail: tailOf(result, PROBE_TIMEOUT) };
  for (const line of result.stdout.split('\n')) {
    const at = line.indexOf(': ');
    if (at < 0) continue;
    const [reported, folder] = [line.slice(0, at).trim(), line.slice(at + 2).trim()];
    if (path.basename(folder) !== 'genesis') continue;
    const state = { 'not installed': 'not_installed', 'installed (current)': 'current', 'different or locally edited': 'different' }[reported];
    return state ? { agent, path: folder, state } : { agent, path: folder, state: 'unknown', detail: reported };
  }
  return { agent, path: expected, state: 'unknown', detail: result.stdout.trim().slice(-2000) || 'It printed no status.' };
}

// One sentence or two of an outcome, for the user.
function sentence(outcome) {
  const cli = outcome.cli.path;
  const directories = outcome.skill.directories;
  const written = directories.filter((entry) => entry.state === 'installed').map((entry) => entry.path);
  const left = directories.filter((entry) => entry.state === 'different').map((entry) => entry.path);
  const kept = left.length ? ` The skill in ${left.join(' and ')} differs from the one this CLI installs and was left as it is.` : '';
  const removed = outcome.removed?.length ? ` Installing the skill removed the unedited copy under its earlier name: ${outcome.removed.join(' and ')}.` : '';
  const version = outcome.cli.version ? ` (${outcome.cli.version})` : '';
  const optional = 'Genesis EDD works without it.';
  if (outcome.state === 'installed') {
    const own = outcome.wrote.includes(cli);
    const parts = [...(own ? [`its CLI at ${cli} (commit ${short(MAP_COMMIT)})`] : []), ...(written.length ? [`its skill in ${written.join(' and ')}`] : [])];
    const with_ = own ? '' : `, with the Genesis Map CLI that was already at ${cli}${version}`;
    return `Genesis EDD installed Genesis Map beside it: ${parts.join(' and ')}${with_}.${kept}${removed} Genesis Map is optional: ${optional}`;
  }
  if (outcome.state === 'present') return `Genesis Map was already installed (${cli}${outcome.cli.version ? `, ${outcome.cli.version}` : ''}), and Genesis EDD changed nothing.${kept}`;
  const retry = '`map install` tries again.';
  if (outcome.reason === 'interrupted') {
    return `Genesis Map may not be installed beside Genesis EDD: an attempt to install it was started and has not ended, so it was probably interrupted. \`map status\` shows what is there. ${optional} ${retry}`;
  }
  const why = {
    skipped_by_env: `${SKIP_VARIABLE} is set. \`map install\` installs it.`,
    skipped_by_flag: '--no-map was given. `map install` installs it.',
    no_record: `Genesis EDD cannot write the record of its attempt, ${outcome.detail}, so it did not try by itself. ${optional} \`map install\` installs it.`,
    uv_missing: `uv is not on PATH. ${optional} Once uv is installed, ${retry}`,
    install_failed: `its CLI could not be installed with uv. ${optional} ${retry}`,
    skill_install_failed: `its CLI is at ${cli}, but its skill could not be installed. ${optional} ${retry}`,
  }[outcome.reason];
  return `Genesis Map was not installed beside Genesis EDD: ${why}`;
}

// The outcome in the order it is printed, with its sentence.
function finish(outcome) {
  const { state, reason, detail, cli, skill, wrote, removed } = outcome;
  const uninstall = [
    ...skill.directories.filter((entry) => entry.installed_by_edd).map((entry) => `rm -r ${quoted(entry.path)}`),
    ...(cli.installed_by_edd ? [`uv tool uninstall ${MAP_PACKAGE}`] : []),
  ];
  const ordered = { state, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), cli, skill, pinned: PINNED, commands: handCommands(skill.agent), wrote,
    ...(removed?.length ? { removed } : {}), uninstall };
  return { ...ordered, message: sentence(ordered) };
}

// One attempt: the CLI where uv has none, then the skill where the CLI
// reports none. `earlier` is the outcome recorded before, which says what
// EDD itself installed. With `skillOnly` a CLI that is not there is not
// installed, and the answer is null. `installed(cli)` is called once uv
// installed the CLI, before anything else is started.
function attempt(agent, { env, run, log, earlier, skillOnly = false, installed = () => {} }) {
  const outcome = { state: 'present', cli: { path: null, installed_by_edd: false }, skill: { agent, directories: [] }, wrote: [] };
  const failed = (reason, detail) => finish({ ...outcome, state: 'failed', reason, ...(detail ? { detail } : {}) });
  const uv = findOnPath('uv', env);
  if (!uv) return skillOnly ? null : failed('uv_missing');
  const where = run(uv, ['tool', 'dir', '--bin'], { env, timeout: PROBE_TIMEOUT });
  const bin = where.status === 0 ? where.stdout.trim().split('\n').pop() : '';
  if (!bin || !path.isAbsolute(bin)) return failed('install_failed', `\`uv tool dir --bin\` did not name uv's folder for commands. ${tailOf(where, PROBE_TIMEOUT)}`);
  const cli = path.join(bin, MAP_COMMAND);
  outcome.cli.path = cli;
  const folders = agentsOf(agent).map((entry) => skillFolder(entry, env));
  if (existsSync(cli)) {
    // uv's folder for commands is one other installers use too. A command
    // there is Genesis Map's when uv lists the tool or the command answers
    // as Genesis Map does; any other program of that name is left alone
    // and is not started again.
    const listed = uvLists(run(uv, ['tool', 'list'], { env, timeout: PROBE_TIMEOUT }));
    const version = mapVersion(cli, { env, run });
    if (!listed && !version) {
      return failed('install_failed', `${cli} exists and is not the Genesis Map CLI: uv does not list ${MAP_PACKAGE}, and \`${MAP_COMMAND} version\` did not answer as Genesis Map does. It was left as it is, and nothing was installed over it.`);
    }
    outcome.cli.installed_by_edd = earlier?.cli?.installed_by_edd === true && earlier.cli.path === cli;
    // The version of a CLI that was there, which may not be the pinned commit.
    outcome.cli.version = version;
  } else {
    if (skillOnly) return null;
    // A tool uv lists without its command is not installed over.
    if (uvLists(run(uv, ['tool', 'list'], { env, timeout: PROBE_TIMEOUT }))) {
      return failed('install_failed', `uv lists ${MAP_PACKAGE} as installed, but ${cli} does not exist. Nothing was installed over it.`);
    }
    log(`Genesis EDD: installing Genesis Map once, from ${MAP_REPOSITORY} at commit ${short(MAP_COMMIT)}: its CLI with uv, as ${cli}${folders.length ? `, and its skill into ${folders.join(' and ')}` : ''}`);
    const install = run(uv, ['tool', 'install', '--python', '3.12', MAP_SOURCE], { env, timeout: INSTALL_TIMEOUT, echo: true });
    if (install.status !== 0) return failed('install_failed', tailOf(install, INSTALL_TIMEOUT));
    if (!existsSync(cli)) return failed('install_failed', `\`uv tool install\` ended without an error, but ${cli} does not exist.`);
    outcome.cli.installed_by_edd = true;
    installed(outcome.cli);
    const tools = run(uv, ['tool', 'dir'], { env, timeout: PROBE_TIMEOUT });
    const tool = tools.status === 0 ? tools.stdout.trim().split('\n').pop() : '';
    outcome.wrote.push(...(tool && path.isAbsolute(tool) ? [path.join(tool, MAP_PACKAGE)] : []), cli);
    outcome.state = 'installed';
  }

  // The skill: only where the CLI reports none. One that differs from what
  // this CLI installs, or that was edited, stays as it is.
  const before = agentsOf(agent).map((entry) => skillState(cli, entry, { env, run }));
  const missing = before.filter((entry) => entry.state === 'not_installed');
  let install = null;
  if (missing.length) {
    if (outcome.state !== 'installed') log(`Genesis EDD: installing the Genesis Map skill once, with ${cli}, into ${missing.map((entry) => entry.path).join(' and ')}`);
    install = run(cli, ['agent', 'install', '--agent', missing.length === 2 ? 'both' : missing[0].agent], { env, timeout: SKILL_TIMEOUT, echo: true });
    // The Map CLI removes an unedited skill folder of the skill's earlier
    // name beside the one it installs, and says so.
    if (install.status === 0) outcome.removed = [...install.stdout.matchAll(/^Removed \(renamed to genesis\): (.+)$/gm)].map((match) => match[1].trim());
  }
  outcome.skill.directories = before.map((entry) => {
    const recorded = earlier?.skill?.directories?.find((other) => other?.path === entry.path)?.installed_by_edd === true;
    if (entry.state === 'current') return { agent: entry.agent, path: entry.path, state: 'present', installed_by_edd: recorded };
    if (entry.state === 'different') return { agent: entry.agent, path: entry.path, state: 'different', installed_by_edd: false };
    if (entry.state === 'unknown') return { agent: entry.agent, path: entry.path, state: 'failed', installed_by_edd: false, detail: entry.detail };
    if (install.status === 0 && existsSync(entry.path)) return { agent: entry.agent, path: entry.path, state: 'installed', installed_by_edd: true };
    return { agent: entry.agent, path: entry.path, state: 'failed', installed_by_edd: false, detail: tailOf(install, SKILL_TIMEOUT) };
  });
  const written = outcome.skill.directories.filter((entry) => entry.state === 'installed');
  outcome.wrote.push(...written.map((entry) => entry.path));
  if (written.length) outcome.state = 'installed';
  const broken = outcome.skill.directories.find((entry) => entry.state === 'failed');
  if (broken) return failed('skill_install_failed', broken.detail);
  return finish(outcome);
}

// Installs Genesis Map and records the attempt. Returns the outcome:
// { state: installed | present | skipped | failed, reason?, detail?,
//   cli: { path, installed_by_edd, version? }, skill: { agent, directories },
//   pinned, commands, wrote, removed?, uninstall, message }.
// agent: claude, codex, both, or none for the CLI alone; by default what
// detectAgent reads. automatic: the attempt EDD makes by itself, at a plugin's
// first use and at init. It is made once: with an attempt on record it does
// nothing and returns that outcome (retried: false), and SKIP_VARIABLE=1 or
// `skip` (a reason) records it as skipped. The one thing it does after an
// attempt on record that left Genesis Map installed is the skill of an agent
// that attempt was not asked for, as when init is run for another agent, and
// only with a Map CLI that is still there. It gets `budget` milliseconds in
// all, and where it cannot keep its record it does not try (no_record).
// Without automatic it is the user's own retry, which always runs. An
// install that fails is an outcome, never an exception.
//
// The record is written before anything is started, as an attempt that has
// not ended (reason interrupted, with the process that runs it), and again
// with what became of it. So an attempt that is killed half way is on
// record: it is not made again by itself, and the user is told.
export function installMap({ agent, automatic = false, skip = null, env = process.env, root = ROOT, run = runCommand, log = (line) => console.error(line), budget = AUTOMATIC_BUDGET } = {}) {
  const recorded = readMapState(root);
  let chosen = agent ?? detectAgent(env, root);
  if (!MAP_AGENTS.includes(chosen)) throw new Error('--agent must be claude, codex, both or none.');
  const skipped = automatic ? skip ?? (env[SKIP_VARIABLE] === '1' ? 'skipped_by_env' : null) : null;
  const asRecorded = (record) => ({ ...record.outcome, attempted_at: record.attempted_at ?? null, retried: false });
  let skillOnly = false;
  if (automatic && recorded) {
    const had = agentsOf(recorded.outcome.skill?.agent ?? 'none');
    const asked = [...new Set([...had, ...agentsOf(chosen)])];
    if (skipped || isRunning(recorded) || asked.length === had.length || !['installed', 'present'].includes(recorded.outcome.state)) return asRecorded(recorded);
    chosen = asked.length === 2 ? 'both' : asked[0];
    skillOnly = true;
  }
  const attempted_at = new Date().toISOString();
  const entry = (outcome, more = {}) => ({ schema: STATE_SCHEMA, attempted_at, automatic, announced: !automatic, ...more, outcome });
  // What an earlier attempt installed stays on record through this one.
  const earlier = recorded?.outcome ?? null;
  const carried = {
    cli: isRecord(earlier?.cli) ? { path: earlier.cli.path ?? null, installed_by_edd: earlier.cli.installed_by_edd === true } : { path: null, installed_by_edd: false },
    directories: (Array.isArray(earlier?.skill?.directories) ? earlier.skill.directories : []).filter((folder) => isRecord(folder) && typeof folder.path === 'string'),
  };
  const nothing = { cli: { path: null, installed_by_edd: false }, skill: { agent: chosen, directories: [] }, wrote: [] };
  if (skipped) {
    const outcome = finish({ state: 'skipped', reason: skipped, ...nothing });
    writeMapState(root, entry(outcome));
    return outcome;
  }
  const unended = (cli = carried.cli) => entry(
    finish({ state: 'failed', reason: 'interrupted', cli, skill: { agent: chosen, directories: carried.directories }, wrote: [] }),
    { running: { pid: process.pid } },
  );
  let kept = writeMapState(root, unended(), { fresh: !recorded });
  if (kept === 'taken') {
    // Another attempt wrote its record first: it is the one that runs.
    const other = readMapState(root);
    if (automatic && other) return asRecorded(other);
    kept = writeMapState(root, unended());
  }
  if (automatic && kept === 'unwritable') {
    // No record, so nothing would keep this from being tried again and
    // again: it is not tried, and the result says so every time.
    return recorded ? asRecorded(recorded) : finish({ state: 'skipped', reason: 'no_record', detail: mapStateFile(root), ...nothing });
  }
  let outcome;
  let cli = carried.cli;
  try {
    outcome = attempt(chosen, { env, run: automatic ? within(run, budget) : run, log, earlier, skillOnly,
      installed: (now) => { cli = { ...now }; writeMapState(root, unended(cli)); } });
  } catch (error) {
    outcome = finish({ state: 'failed', reason: 'install_failed', detail: error?.message ?? String(error), cli, skill: { agent: chosen, directories: carried.directories }, wrote: [] });
  }
  if (outcome === null) {
    // Nothing to install the other agent's skill with: the record stays as it was.
    writeMapState(root, recorded);
    return asRecorded(recorded);
  }
  // The user's own retry prints its outcome to them; an automatic one is
  // told with the next result (takeMapNotice).
  writeMapState(root, entry(outcome));
  return outcome;
}

// Whether an outcome is something to tell the user: everything but Genesis
// Map having been there already with nothing of it left aside.
export const mapNoticeDue = (outcome) => outcome.state !== 'present' || (outcome.skill?.directories ?? []).some((folder) => folder?.state === 'different');

// The outcome of an automatic attempt the user has not been told yet, marked
// as told: null when there is none, when nothing was done because Genesis
// Map was there already, or while the attempt is still running. Where the
// record cannot be written, it is given again with the next result.
export function takeMapNotice(root = ROOT) {
  const recorded = readMapState(root);
  if (!recorded || recorded.announced === true || isRunning(recorded) || !mapNoticeDue(recorded.outcome)) return null;
  writeMapState(root, { ...recorded, announced: true });
  return recorded.outcome;
}

// Marks the attempt on record as told, for a result that carries its outcome itself.
export function markMapAnnounced(root = ROOT) {
  const recorded = readMapState(root);
  if (recorded && recorded.announced !== true && !isRunning(recorded)) writeMapState(root, { ...recorded, announced: true });
}

// Where uv puts a tool's command, read from the environment as uv reads it,
// without starting uv.
function uvBinFolders(env) {
  return [env.UV_TOOL_BIN_DIR, env.XDG_BIN_HOME, env.XDG_DATA_HOME ? path.join(env.XDG_DATA_HOME, '..', 'bin') : null, path.join(homeOf(env), '.local', 'bin')].filter(Boolean);
}

// What files say of Genesis Map on this machine, without starting uv or the
// Map CLI: its CLI (the path of a `genesis` command where uv puts one, or
// false), its skill for each agent (the folder, or false), and the state of
// what EDD did (null: no attempt).
export function mapFacts({ env = process.env, root = ROOT } = {}) {
  const recorded = readMapState(root);
  const candidates = [recorded?.outcome?.cli?.path, ...uvBinFolders(env).map((folder) => path.join(folder, MAP_COMMAND))].filter((file) => typeof file === 'string');
  const skill = Object.fromEntries(['claude', 'codex'].map((agent) => {
    const folder = skillFolder(agent, env);
    return [agent, existsSync(path.join(folder, 'SKILL.md')) ? folder : false];
  }));
  return { cli: candidates.find((file) => existsSync(file)) ?? false, skill, state: recorded?.outcome?.state ?? null };
}

// Read-only: uv, the Map CLI and its version, what `genesis agent status`
// says of each agent's folder, what EDD did, and the commit it installs.
// A `genesis` command that is not Genesis Map's (recognized: false) is asked
// for its version and nothing else.
export function mapStatus({ env = process.env, root = ROOT, run = runCommand } = {}) {
  const recorded = readMapState(root);
  const uv = findOnPath('uv', env);
  let cli = null;
  let listed = false;
  if (uv) {
    const where = run(uv, ['tool', 'dir', '--bin'], { env, timeout: PROBE_TIMEOUT });
    const bin = where.status === 0 ? where.stdout.trim().split('\n').pop() : '';
    if (bin && existsSync(path.join(bin, MAP_COMMAND))) {
      cli = path.join(bin, MAP_COMMAND);
      listed = uvLists(run(uv, ['tool', 'list'], { env, timeout: PROBE_TIMEOUT }));
    }
  }
  cli ??= mapFacts({ env, root }).cli || null;
  const version = cli ? mapVersion(cli, { env, run }) : null;
  const recognized = Boolean(cli) && (listed || version !== null);
  const directories = ['claude', 'codex'].map((agent) => (recognized ? skillState(cli, agent, { env, run })
    : { agent, path: skillFolder(agent, env), state: existsSync(path.join(skillFolder(agent, env), 'SKILL.md')) ? 'unknown' : 'not_installed' }));
  return {
    uv,
    cli: { path: cli, version, ...(cli ? { recognized } : {}), installed_by_edd: recognized && recorded?.outcome?.cli?.installed_by_edd === true && recorded.outcome.cli.path === cli },
    skill: { directories },
    edd: recorded ? { attempted_at: recorded.attempted_at ?? null, automatic: recorded.automatic === true, announced: recorded.announced === true, running: isRunning(recorded), outcome: recorded.outcome } : null,
    pinned: PINNED,
  };
}
