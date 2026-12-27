// Genesis Map beside Genesis EDD: what `map install` runs and leaves alone,
// the automatic attempt of init and of a plugin's first use, the record of
// it and the one notice the user gets, `map status`, and what
// `workflow status` says without starting anything. uv and the Map CLI are
// fakes (helpers/map.js); the CLI and the launchers run from a copy of the
// package, so the checkout keeps no record of these tests.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ROOT, SKILLS } from '../src/project.js';
import { AUTOMATIC_BUDGET, MAP_COMMIT, MAP_REPOSITORY, MAP_STATE_FILE, detectAgent, installMap, mapFacts } from '../src/maptool.js';
import './helpers/edd.js';
import { emptyProject, fakeMapTools, packageCopy } from './helpers/map.js';

const SOURCE = `git+${MAP_REPOSITORY}@${MAP_COMMIT}#subdirectory=packages/genesis_ci`;
const INSTALL = ['tool', 'install', '--python', '3.12', SOURCE];
const words = (calls) => calls.map((entry) => `${entry.tool} ${entry.argv.join(' ')}`);
const installs = (map) => map.calls().filter((entry) => entry.argv.includes('install'));
// What the fake Map CLI answers to `version`.
const VERSION = 'genesis-ci 0.1.0 (commit f298bd5)';
// stdout of a command holds its JSON result and nothing else.
function result(response, status = 0) {
  assert.equal(response.status, status, response.stderr);
  assert.notEqual(response.json, null, `stdout is not JSON: ${response.stdout}`);
  assert.equal(response.stdout.trim().split('\n').length, 1, response.stdout);
  return response.json;
}

test('the pinned Genesis Map is one commit of the public repository, and the record of an attempt stays out of Git', () => {
  assert.equal(MAP_REPOSITORY, 'https://github.com/GenesisAgentInfra/genesis');
  assert.match(MAP_COMMIT, /^[0-9a-f]{40}$/);
  assert.ok(readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').includes(MAP_STATE_FILE));
  // The setup guide and --help give the command with the commit that is installed.
  const command = `uv tool install --python 3.12 "${SOURCE}"`;
  assert.ok(readFileSync(path.join(ROOT, 'guide/setup.md'), 'utf8').includes(command));
  const help = spawnSync(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), '--help'], { encoding: 'utf8', env: { PATH: '' } });
  assert.ok(help.stdout.includes(command), help.stdout.slice(0, 200));
});

test('the harness keeps every CLI and launcher a test starts from installing Genesis Map', () => {
  assert.equal(process.env.GENESIS_EDD_SKIP_MAP, '1');
});

test('the agent of a plugin install is read from the session and from where the package is: claude, codex, or both when neither or both show', () => {
  const plain = '/opt/tools/genesis-edd';
  assert.equal(detectAgent({}, plain), 'both');
  assert.equal(detectAgent({ CLAUDECODE: '1' }, plain), 'claude');
  assert.equal(detectAgent({}, '/home/dev/.claude/plugins/cache/genesis-edd/genesis-edd/0.9.0'), 'claude');
  assert.equal(detectAgent({ CODEX_HOME: '/home/dev/.codex' }, plain), 'codex');
  assert.equal(detectAgent({ CODEX_SANDBOX: 'seatbelt' }, plain), 'codex');
  assert.equal(detectAgent({}, '/home/dev/.codex/plugins/genesis-edd'), 'codex');
  // Signs of both agents give both, wherever they come from.
  assert.equal(detectAgent({ CLAUDECODE: '1', CODEX_HOME: '/home/dev/.codex' }, plain), 'both');
  assert.equal(detectAgent({ CLAUDECODE: '1' }, '/home/dev/.codex/plugins/genesis-edd'), 'both');
  // A folder whose name only holds the word is no sign.
  assert.equal(detectAgent({ CODEXES: '1' }, '/home/dev/my.claude/genesis-edd'), 'both');
});

test('map install on a machine without Genesis Map runs the two commands with the pinned commit and the agent asked for, and says what it wrote and how to remove it', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const response = edd.edd(['map', 'install', '--agent', 'both'], map.env);
  const outcome = result(response);
  assert.deepEqual(words(map.calls()), [
    'uv tool dir --bin', 'uv tool list', `uv ${INSTALL.join(' ')}`, 'uv tool dir',
    'genesis agent status --agent claude', 'genesis agent status --agent codex', 'genesis agent install --agent both',
  ]);
  const folders = [map.skill('claude'), map.skill('codex')];
  assert.deepEqual({ ...outcome, message: null }, {
    state: 'installed',
    cli: { path: map.cli, installed_by_edd: true },
    skill: { agent: 'both', directories: [
      { agent: 'claude', path: folders[0], state: 'installed', installed_by_edd: true },
      { agent: 'codex', path: folders[1], state: 'installed', installed_by_edd: true },
    ] },
    pinned: { repository: MAP_REPOSITORY, commit: MAP_COMMIT },
    commands: [`uv tool install --python 3.12 "${SOURCE}"`, '"$(uv tool dir --bin)/genesis" agent install --agent both'],
    wrote: [map.tool, map.cli, ...folders],
    uninstall: [`rm -r ${folders[0]}`, `rm -r ${folders[1]}`, 'uv tool uninstall genesis-ci'],
    message: null,
  });
  assert.equal(outcome.message, `Genesis EDD installed Genesis Map beside it: its CLI at ${map.cli} (commit ${MAP_COMMIT.slice(0, 7)}) and its skill in ${folders.join(' and ')}. Genesis Map is optional: Genesis EDD works without it.`);
  for (const folder of folders) assert.ok(existsSync(path.join(folder, 'SKILL.md')), folder);
  // One line on stderr says what is installed, from where and to where; the
  // installers' own output follows it there, and none of it is on stdout.
  const [line, ...rest] = response.stderr.trim().split('\n');
  assert.equal(line, `Genesis EDD: installing Genesis Map once, from ${MAP_REPOSITORY} at commit ${MAP_COMMIT.slice(0, 7)}: its CLI with uv, as ${map.cli}, and its skill into ${folders.join(' and ')}`);
  for (const printed of ['fake uv: resolved 12 packages', 'fake uv: installing genesis-ci', `Installed: ${folders[0]}`]) assert.ok(rest.includes(printed), response.stderr);
  // The user's own install is on record as told.
  const record = edd.record();
  assert.deepEqual([record.schema, record.automatic, record.announced, record.outcome], ['genesis-edd.map-tool/1', false, true, outcome]);
});

test('map install for one agent asks the Map CLI about that agent only, and --agent none installs the CLI alone', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const none = result(edd.edd(['map', 'install', '--agent', 'none'], map.env));
  assert.deepEqual([none.state, none.skill, none.wrote, none.commands.length], ['installed', { agent: 'none', directories: [] }, [map.tool, map.cli], 1]);
  assert.deepEqual(map.calls('genesis'), []);
  map.clear();
  // The CLI is there now: only the skill is installed, and the CLI stays EDD's.
  const response = edd.edd(['map', 'install', '--agent', 'claude'], map.env);
  const claude = result(response);
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', 'genesis version', 'genesis agent status --agent claude', 'genesis agent install --agent claude']);
  assert.deepEqual([claude.state, claude.cli, claude.wrote], ['installed', { path: map.cli, installed_by_edd: true, version: VERSION }, [map.skill('claude')]]);
  assert.deepEqual(claude.uninstall, [`rm -r ${map.skill('claude')}`, 'uv tool uninstall genesis-ci']);
  assert.equal(claude.message, `Genesis EDD installed Genesis Map beside it: its skill in ${map.skill('claude')}, with the Genesis Map CLI that was already at ${map.cli} (${VERSION}). Genesis Map is optional: Genesis EDD works without it.`);
  assert.equal(response.stderr.trim().split('\n')[0], `Genesis EDD: installing the Genesis Map skill once, with ${map.cli}, into ${map.skill('claude')}`);
  assert.equal(existsSync(map.skill('codex')), false);
  const refused = edd.edd(['map', 'install', '--agent', 'cursor'], map.env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--agent must be claude, codex, both or none/);
});

test('a Genesis Map CLI that is already there is neither installed again nor upgraded, and the skill is installed only where it is missing', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  map.haveCli();
  map.haveSkill('claude');
  const outcome = result(edd.edd(['map', 'install', '--agent', 'both'], map.env));
  // The result gives the version of the CLI that was there, which need not be the pinned commit.
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', 'genesis version', 'genesis agent status --agent claude', 'genesis agent status --agent codex', 'genesis agent install --agent codex']);
  assert.deepEqual([outcome.state, outcome.cli, outcome.wrote], ['installed', { path: map.cli, installed_by_edd: false, version: VERSION }, [map.skill('codex')]]);
  assert.deepEqual(outcome.skill.directories, [
    { agent: 'claude', path: map.skill('claude'), state: 'present', installed_by_edd: false },
    { agent: 'codex', path: map.skill('codex'), state: 'installed', installed_by_edd: true },
  ]);
  // Only what EDD installed is listed to remove.
  assert.deepEqual(outcome.uninstall, [`rm -r ${map.skill('codex')}`]);
  // With everything there, nothing is written, and what EDD installed stays on record.
  map.clear();
  const again = result(edd.edd(['map', 'install', '--agent', 'both'], map.env));
  assert.deepEqual(installs(map), []);
  assert.deepEqual([again.state, again.wrote, again.uninstall], ['present', [], [`rm -r ${map.skill('codex')}`]]);
  assert.equal(again.message, `Genesis Map was already installed (${map.cli}, ${VERSION}), and Genesis EDD changed nothing.`);
});

test('a skill that differs from the one the Map CLI installs, or that was edited, is left as it is and reported', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  map.haveCli();
  map.haveSkill('claude', true);
  const before = readFileSync(path.join(map.skill('claude'), 'SKILL.md'), 'utf8');
  const outcome = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env));
  assert.deepEqual(installs(map), []);
  assert.deepEqual([outcome.state, outcome.wrote, outcome.uninstall], ['present', [], []]);
  assert.deepEqual(outcome.skill.directories, [{ agent: 'claude', path: map.skill('claude'), state: 'different', installed_by_edd: false }]);
  assert.equal(outcome.message, `Genesis Map was already installed (${map.cli}, ${VERSION}), and Genesis EDD changed nothing. The skill in ${map.skill('claude')} differs from the one this CLI installs and was left as it is.`);
  assert.equal(readFileSync(path.join(map.skill('claude'), 'SKILL.md'), 'utf8'), before);
  // Beside it, the other agent's missing skill is still installed.
  const both = result(edd.edd(['map', 'install', '--agent', 'both'], map.env));
  assert.deepEqual(both.skill.directories.map((entry) => [entry.agent, entry.state]), [['claude', 'different'], ['codex', 'installed']]);
  assert.deepEqual(words(installs(map)), ['genesis agent install --agent codex']);
  assert.equal(readFileSync(path.join(map.skill('claude'), 'SKILL.md'), 'utf8'), before);
});

test('without uv nothing is installed: the outcome names uv_missing with the commands to run by hand, the automatic attempt exits 0 and the user\'s own exits 1', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const automatic = result(edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.without));
  assert.deepEqual([automatic.state, automatic.reason, automatic.cli, automatic.wrote, automatic.uninstall], ['failed', 'uv_missing', { path: null, installed_by_edd: false }, [], []]);
  assert.deepEqual(automatic.commands, [`uv tool install --python 3.12 "${SOURCE}"`, '"$(uv tool dir --bin)/genesis" agent install --agent claude']);
  assert.equal(automatic.message, 'Genesis Map was not installed beside Genesis EDD: uv is not on PATH. Genesis EDD works without it. Once uv is installed, `map install` tries again.');
  assert.deepEqual(map.calls(), []);
  const own = edd.edd(['map', 'install', '--agent', 'claude'], map.without);
  assert.deepEqual([result(own, 1).state, own.json.reason], ['failed', 'uv_missing']);
  // Once uv is there, the user's own retry installs it.
  assert.equal(result(edd.edd(['map', 'install', '--agent', 'claude'], map.env)).state, 'installed');
});

test('a uv tool install that fails is an outcome with the end of what uv printed, and every other command works as before', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const repo = emptyProject(t);
  map.config({ install: 'fail' });
  const response = edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env);
  const outcome = result(response);
  assert.deepEqual([outcome.state, outcome.reason, outcome.cli, outcome.wrote], ['failed', 'install_failed', { path: map.cli, installed_by_edd: false }, []]);
  assert.equal(outcome.detail, 'fake uv: installing genesis-ci\nerror: fake uv could not fetch the repository');
  assert.equal(outcome.message, 'Genesis Map was not installed beside Genesis EDD: its CLI could not be installed with uv. Genesis EDD works without it. `map install` tries again.');
  assert.ok(response.stderr.includes('error: fake uv could not fetch the repository'), response.stderr);
  assert.deepEqual(map.calls('genesis'), []);
  // init does not try again, and it and the commands after it succeed.
  map.clear();
  const init = result(edd.edd(['init', '--repo', repo, '--mode', 'new', '--agent', 'none'], map.env));
  assert.deepEqual([init.map_tool.state, init.map_tool.reason, init.map_tool.retried, init.must_show.map_tool.reason], ['failed', 'install_failed', false, 'install_failed']);
  assert.ok(init.created.includes('openspec/config.yaml'));
  assert.equal(result(edd.edd(['spec', 'new', 'report-notifications', '--repo', repo], map.env)).change, 'report-notifications');
  assert.equal(result(edd.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env)).layers.machine.map.state, 'failed');
  assert.deepEqual(map.calls(), []);
});

test('uv that installs no command, a tool uv lists without its command, a Map CLI that cannot say or install its skill, and an installer that never ends are failures with their reason', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  map.config({ install: 'no_command' });
  const empty = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env), 1);
  assert.deepEqual([empty.reason, empty.detail], ['install_failed', `\`uv tool install\` ended without an error, but ${map.cli} does not exist.`]);
  map.clear();
  map.config({ listed: true });
  const listed = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env), 1);
  assert.deepEqual([listed.reason, listed.detail], ['install_failed', `uv lists genesis-ci as installed, but ${map.cli} does not exist. Nothing was installed over it.`]);
  assert.deepEqual(installs(map), []);
  // The CLI is installed and its skill is not: the CLI is listed as written.
  map.config({ skill: 'fail' });
  const skill = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env), 1);
  assert.deepEqual([skill.state, skill.reason, skill.detail, skill.cli.installed_by_edd, skill.wrote], ['failed', 'skill_install_failed', 'Cannot install Genesis skill: Read-only file system', true, [map.tool, map.cli]]);
  assert.deepEqual(skill.skill.directories, [{ agent: 'claude', path: map.skill('claude'), state: 'failed', installed_by_edd: false, detail: 'Cannot install Genesis skill: Read-only file system' }]);
  assert.deepEqual(skill.uninstall, ['uv tool uninstall genesis-ci']);
  assert.equal(skill.message, `Genesis Map was not installed beside Genesis EDD: its CLI is at ${map.cli}, but its skill could not be installed. Genesis EDD works without it. \`map install\` tries again.`);
  map.config({ status: 'fail' });
  const status = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env), 1);
  assert.deepEqual([status.reason, status.detail], ['skill_install_failed', 'Cannot inspect Genesis skill: Skill destination cannot contain symbolic links']);
  // An installer that does not end within its time is stopped: here the
  // function that runs commands is given, and says uv timed out.
  const run = (file, args) => (args[1] === 'install' ? { status: null, stdout: '', stderr: '', timed_out: true, error: 'spawnSync uv ETIMEDOUT' }
    : { status: 0, stdout: args.includes('--bin') ? `${path.join(edd.root, 'no-such-bin')}\n` : '', stderr: '', timed_out: false, error: null });
  const stopped = installMap({ agent: 'none', env: { PATH: path.join(map.directory, 'bin') }, root: edd.root, run, log: () => {} });
  assert.deepEqual([stopped.state, stopped.reason, stopped.detail], ['failed', 'install_failed', 'It did not end within 300 seconds and was stopped.']);
});

test('GENESIS_EDD_SKIP_MAP=1 keeps the automatic attempt from starting anything and records it as skipped; the user\'s own map install still runs', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const env = { ...map.env, GENESIS_EDD_SKIP_MAP: '1' };
  const skipped = result(edd.edd(['map', 'install', '--auto'], env));
  assert.deepEqual([skipped.state, skipped.reason, skipped.wrote, skipped.message], ['skipped', 'skipped_by_env', [], 'Genesis Map was not installed beside Genesis EDD: GENESIS_EDD_SKIP_MAP is set. `map install` installs it.']);
  assert.deepEqual(map.calls(), []);
  assert.deepEqual([edd.record().automatic, edd.record().announced, edd.record().outcome.reason], [true, false, 'skipped_by_env']);
  // It is on record, so no later automatic attempt runs, with or without the variable.
  const later = result(edd.edd(['map', 'install', '--auto'], map.env));
  assert.deepEqual([later.state, later.reason, later.retried, later.attempted_at], ['skipped', 'skipped_by_env', false, edd.record().attempted_at]);
  assert.deepEqual(map.calls(), []);
  assert.equal(result(edd.edd(['map', 'install', '--agent', 'claude'], env)).state, 'installed');
});

test('init installs Genesis Map for its agent against the fakes only when GENESIS_EDD_SKIP_MAP is not set, says so under map_tool and must_show, and does it once', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const [first, second, third] = [emptyProject(t), emptyProject(t), emptyProject(t)];
  assert.equal('GENESIS_EDD_SKIP_MAP' in map.env, false);
  const response = edd.edd(['init', '--repo', first, '--mode', 'new', '--agent', 'claude'], map.env);
  const init = result(response);
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', `uv ${INSTALL.join(' ')}`, 'uv tool dir', 'genesis agent status --agent claude', 'genesis agent install --agent claude']);
  assert.deepEqual([init.map_tool.state, init.map_tool.skill.agent, init.map_tool.wrote], ['installed', 'claude', [map.tool, map.cli, map.skill('claude')]]);
  assert.deepEqual(init.must_show, { map_tool: init.map_tool });
  assert.ok(init.created.includes('.claude/skills/agent-spec/SKILL.md'));
  assert.ok(response.stderr.startsWith('Genesis EDD: installing Genesis Map once, from '), response.stderr);
  // Everything written is under the fake home and the fake uv folders.
  for (const file of init.map_tool.wrote) assert.ok(file.startsWith(`${map.directory}${path.sep}`), file);
  assert.deepEqual([edd.record().automatic, edd.record().announced], [true, true]);
  // Told once: the next commands carry no notice, and the next init runs nothing.
  assert.equal('must_show' in result(edd.edd(['spec', 'new', 'report-notifications', '--repo', first], map.env)), false);
  map.clear();
  const again = result(edd.edd(['init', '--repo', second, '--mode', 'new', '--agent', 'claude'], map.env));
  assert.deepEqual([again.map_tool.state, again.map_tool.retried, 'must_show' in again], ['installed', false, false]);
  assert.deepEqual(map.calls(), []);
  // An agent the first attempt was not asked for gets its skill, and nothing else is run.
  const other = result(edd.edd(['init', '--repo', third, '--mode', 'new', '--agent', 'both'], map.env));
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', 'genesis version', 'genesis agent status --agent claude', 'genesis agent status --agent codex', 'genesis agent install --agent codex']);
  assert.deepEqual([other.map_tool.state, other.map_tool.skill.agent, other.map_tool.wrote, other.must_show.map_tool.state], ['installed', 'both', [map.skill('codex')], 'installed']);
  assert.deepEqual(other.map_tool.uninstall, [`rm -r ${map.skill('claude')}`, `rm -r ${map.skill('codex')}`, 'uv tool uninstall genesis-ci']);
});

test('init --no-map and init under GENESIS_EDD_SKIP_MAP=1 install the project and start neither uv nor the Map CLI', (t) => {
  const map = fakeMapTools(t);
  const flagged = packageCopy(t);
  const init = result(flagged.edd(['init', '--repo', emptyProject(t), '--mode', 'new', '--agent', 'claude', '--no-map'], map.env));
  assert.deepEqual([init.map_tool.state, init.map_tool.reason, init.must_show.map_tool.message], ['skipped', 'skipped_by_flag', 'Genesis Map was not installed beside Genesis EDD: --no-map was given. `map install` installs it.']);
  assert.ok(init.created.includes('.claude/skills/agent-spec/SKILL.md'));
  assert.deepEqual([flagged.record().announced, flagged.record().outcome.reason], [true, 'skipped_by_flag']);
  const variable = packageCopy(t);
  const skipped = result(variable.edd(['init', '--repo', emptyProject(t), '--mode', 'new'], { ...map.env, GENESIS_EDD_SKIP_MAP: '1' }));
  assert.deepEqual([skipped.map_tool.state, skipped.map_tool.reason, skipped.map_tool.skill.agent], ['skipped', 'skipped_by_env', 'both']);
  assert.deepEqual(map.calls(), []);
  assert.equal(existsSync(map.cli), false);
});

test('after an automatic attempt the next command whose result is an object carries must_show.map_tool once: not a refusal, not --version, not a later command, and never when Genesis Map was there already', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const repo = emptyProject(t);
  const outcome = result(edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env));
  assert.deepEqual([outcome.state, 'must_show' in outcome, edd.record().announced], ['installed', false, false]);
  // map status, --version, help and a command that is refused leave it waiting.
  assert.equal('must_show' in result(edd.edd(['map', 'status'], map.env)), false);
  assert.deepEqual(Object.keys(result(edd.edd(['--version'], map.env))), ['version', 'openspec']);
  const refused = edd.edd(['spec', 'status', 'report-notifications', '--repo', repo], map.env);
  assert.equal(refused.status, 1);
  assert.equal(JSON.parse(refused.stderr).must_show, undefined);
  assert.equal(edd.record().announced, false);
  // workflow status has a must_show of its own, which keeps its keys.
  const status = result(edd.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env));
  assert.deepEqual(status.must_show, { map_tool: outcome });
  assert.equal(edd.record().announced, true);
  assert.deepEqual(result(edd.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env)).must_show, {});
  // Genesis Map was already there: nothing was done, and nothing is told.
  const present = packageCopy(t);
  assert.equal(result(present.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env)).state, 'present');
  assert.deepEqual(result(present.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env)).must_show, {});
  assert.equal(present.record().announced, false);
});

test('workflow status gives what files show of Genesis Map under machine.map, starts neither uv nor the Map CLI, and raises no gap for a missing Map', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const repo = emptyProject(t);
  const none = result(edd.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env));
  assert.deepEqual(none.layers.machine.map, { cli: false, skill: { claude: false, codex: false }, state: null });
  assert.deepEqual(none.gaps.map((gap) => gap.code), ['project_uninitialized']);
  result(edd.edd(['init', '--repo', repo, '--mode', 'new', '--agent', 'claude'], map.env));
  map.clear();
  const status = result(edd.edd(['workflow', 'status', 'report-notifications', '--repo', repo], map.env));
  assert.deepEqual(status.layers.machine.map, { cli: map.cli, skill: { claude: map.skill('claude'), codex: false }, state: 'installed' });
  assert.equal(status.gaps.some((gap) => /map/i.test(gap.code)), false);
  assert.deepEqual(map.calls(), []);
  // With no record of an attempt, the command is found where uv puts one.
  const local = path.join(map.home, '.local/bin/genesis');
  mkdirSync(path.dirname(local), { recursive: true });
  writeFileSync(local, '#!/bin/sh\n', { mode: 0o755 });
  const other = packageCopy(t);
  assert.deepEqual(mapFacts({ env: map.env, root: other.root }), { cli: local, skill: { claude: map.skill('claude'), codex: false }, state: null });
  assert.deepEqual(mapFacts({ env: { ...map.env, UV_TOOL_BIN_DIR: path.dirname(map.cli) }, root: other.root }).cli, map.cli);
});

test('map status reads uv, the Map CLI with its version, each skill folder and what EDD did, and changes nothing', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const pinned = { repository: MAP_REPOSITORY, commit: MAP_COMMIT };
  assert.deepEqual(result(edd.edd(['map', 'status'], map.without)), {
    uv: null, cli: { path: null, version: null, installed_by_edd: false },
    skill: { directories: [{ agent: 'claude', path: map.skill('claude'), state: 'not_installed' }, { agent: 'codex', path: map.skill('codex'), state: 'not_installed' }] },
    edd: null, pinned,
  });
  assert.equal(existsSync(edd.state), false);
  const outcome = result(edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env));
  map.haveSkill('codex', true);
  const record = readFileSync(edd.state, 'utf8');
  map.clear();
  const status = result(edd.edd(['map', 'status', '--repo', map.home], map.env));
  assert.deepEqual(status, {
    uv: path.join(map.directory, 'bin/uv'),
    cli: { path: map.cli, version: VERSION, recognized: true, installed_by_edd: true },
    skill: { directories: [{ agent: 'claude', path: map.skill('claude'), state: 'current' }, { agent: 'codex', path: map.skill('codex'), state: 'different' }] },
    edd: { attempted_at: JSON.parse(record).attempted_at, automatic: true, announced: false, running: false, outcome },
    pinned,
  });
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', 'genesis version', 'genesis agent status --agent claude', 'genesis agent status --agent codex']);
  assert.equal(readFileSync(edd.state, 'utf8'), record);
  const unknown = edd.edd(['map', 'remove'], map.env);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /map takes install or status/);
});

// A launcher started as an agent starts it, in a folder that holds no CLI.
function launch(file, args, env) {
  const response = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env, cwd: env.HOME });
  let json = null;
  try { json = JSON.parse(response.stdout); } catch { /* stdout holds no JSON */ }
  return { status: response.status, json, stdout: response.stdout, stderr: response.stderr };
}

test('every skill carries the same launcher, and in a checkout that has its dependencies none of them starts npm, uv or the Map CLI', (t) => {
  const map = fakeMapTools(t);
  map.npm();
  const [first, ...others] = SKILLS.map((skill) => readFileSync(path.join(ROOT, 'skills', skill, 'scripts/run.mjs'), 'utf8'));
  for (const other of others) assert.equal(other, first);
  // The checkout itself and a copy of it, with GENESIS_EDD_SKIP_MAP unset
  // and only fakes on PATH: had a launcher tried, the fakes would say so.
  assert.equal('GENESIS_EDD_SKIP_MAP' in map.env, false);
  const recorded = existsSync(path.join(ROOT, MAP_STATE_FILE));
  const copy = packageCopy(t);
  for (const skill of SKILLS) {
    for (const response of [launch(path.join(ROOT, 'skills', skill, 'scripts/run.mjs'), ['--version'], map.env), copy.launcher(['--version'], map.env, skill)]) {
      assert.deepEqual(Object.keys(result(response)), ['version', 'openspec'], skill);
      assert.equal(response.stderr, '', skill);
    }
  }
  assert.deepEqual([map.calls(), map.npmCalls(), existsSync(copy.state), existsSync(path.join(ROOT, MAP_STATE_FILE))], [[], [], false, recorded]);
});

for (const withGit of [false, true]) test(`Codex first use keeps dependencies and mutable Map state outside the fingerprinted plugin (${withGit ? 'Git marketplace' : 'local archive'})`, (t) => {
  const map = fakeMapTools(t);
  map.npm();
  const plugin = packageCopy(t, { modules: false });
  mkdirSync(path.join(plugin.root, '.codex-plugin'));
  // Codex also copies Git metadata from a Git-backed marketplace.
  if (withGit) {
    mkdirSync(path.join(plugin.root, '.git'));
    writeFileSync(path.join(plugin.root, '.git/HEAD'), 'ref: refs/heads/main\n');
  }
  for (const file of ['.codex-plugin/plugin.json', 'package-lock.json']) {
    copyFileSync(path.join(ROOT, file), path.join(plugin.root, file));
  }
  const files = readdirSync(plugin.root, { recursive: true });
  const unsafe = plugin.launcher(['init', '--mode', 'new', '--repo', map.home], map.env);
  assert.equal(unsafe.status, 1);
  assert.match(unsafe.stderr, /dependency cache outside/);
  assert.deepEqual(map.npmCalls(), []);
  const repo = emptyProject(t);
  const env = { ...map.env, GENESIS_EDD_SKIP_MAP: '1' };
  result(plugin.launcher(['--version'], env, 'edd-entry'));
  const status = result(plugin.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], env));
  assert.equal(status.must_show.map_tool.state, 'skipped');
  const cache = path.join(map.home, '.cache', 'genesis-edd', 'installs');
  const entries = readdirSync(cache);
  assert.equal(entries.length, 1);
  assert.match(entries[0], /^[0-9a-f]{64}$/);
  assert.equal(existsSync(path.join(cache, entries[0], 'node_modules/yaml/package.json')), true);
  assert.equal(existsSync(path.join(cache, entries[0], MAP_STATE_FILE)), true);
  result(plugin.launcher(['init', '--mode', 'new', '--agent', 'none', '--no-map', '--repo', repo], env));
  result(plugin.launcher(['spec', 'new', 'local-test', '--repo', repo], env, 'agent-spec'));
  assert.deepEqual(readdirSync(plugin.root, { recursive: true }), files);
  assert.deepEqual(map.npmCalls(), ['ci --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links']);
  assert.deepEqual(map.calls(), []);
});

test('a plugin\'s first use installs its dependencies and then Genesis Map, once: the command\'s stdout stays its JSON, and the next result tells the user', (t) => {
  const map = fakeMapTools(t);
  map.npm();
  const plugin = packageCopy(t, { modules: false });
  const repo = emptyProject(t);
  // Claude Code's session variable makes it the Claude skill.
  const env = { ...map.env, CLAUDECODE: '1' };
  const first = plugin.launcher(['--version'], env);
  assert.deepEqual(Object.keys(result(first)), ['version', 'openspec']);
  assert.deepEqual(map.npmCalls(), ['ci --ignore-scripts --omit=dev --no-audit --no-fund']);
  assert.deepEqual(words(map.calls()), ['uv tool dir --bin', 'uv tool list', `uv ${INSTALL.join(' ')}`, 'uv tool dir', 'genesis agent status --agent claude', 'genesis agent install --agent claude']);
  // stderr: the dependencies, then Genesis Map with the installers' output and the outcome.
  const lines = first.stderr.trim().split('\n');
  assert.equal(lines[0], `Genesis EDD: installing its pinned dependencies once, in ${plugin.root}`);
  assert.ok(lines[1].startsWith(`Genesis EDD: installing Genesis Map once, from ${MAP_REPOSITORY} at commit `), first.stderr);
  assert.ok(lines.includes('fake uv: installing genesis-ci') && lines.includes(`Installed: ${map.skill('claude')}`), first.stderr);
  const outcome = JSON.parse(lines.at(-1));
  assert.deepEqual([outcome.state, outcome.skill.agent, plugin.record().automatic, plugin.record().announced], ['installed', 'claude', true, false]);
  // The next result that is an object tells the user, once.
  const status = result(plugin.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], env, 'run-eval'));
  assert.deepEqual(status.must_show, { map_tool: outcome });
  assert.deepEqual(status.layers.machine.map, { cli: map.cli, skill: { claude: map.skill('claude'), codex: false }, state: 'installed' });
  map.clear();
  const later = plugin.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], env, 'write-eval');
  assert.deepEqual([result(later).must_show, later.stderr], [{}, '']);
  // With its dependencies there, no launcher of the plugin tries again.
  assert.deepEqual([map.calls(), map.npmCalls().length], [[], 1]);
});

test('a Genesis Map install that fails or is skipped at a plugin\'s first use does not fail the command, and is told with the next result', (t) => {
  const map = fakeMapTools(t);
  map.npm();
  const repo = emptyProject(t);
  map.config({ install: 'fail' });
  const failing = packageCopy(t, { modules: false });
  const status = result(failing.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], map.env));
  assert.deepEqual([status.must_show.map_tool.state, status.must_show.map_tool.reason, status.must_show.map_tool.skill.agent], ['failed', 'install_failed', 'both']);
  assert.deepEqual([status.layers.machine.map.state, status.gaps.map((gap) => gap.code)], ['failed', ['project_uninitialized']]);
  // No uv at all, and the variable that skips it.
  const bare = packageCopy(t, { modules: false });
  const without = { ...map.env, PATH: `${map.without.PATH}${path.delimiter}${map.env.PATH}` };
  writeFileSync(path.join(map.directory, 'bin/uv'), '');
  chmodSync(path.join(map.directory, 'bin/uv'), 0o644);
  assert.equal(result(bare.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], without)).must_show.map_tool.reason, 'uv_missing');
  map.clear();
  const skipping = packageCopy(t, { modules: false });
  const skipped = result(skipping.launcher(['workflow', 'status', 'report-notifications', '--repo', repo], { ...map.env, GENESIS_EDD_SKIP_MAP: '1' }));
  assert.deepEqual([skipped.must_show.map_tool.state, skipped.must_show.map_tool.reason], ['skipped', 'skipped_by_env']);
  assert.deepEqual([map.calls(), map.npmCalls().length], [[], 3]);
});

test('the launcher of a project install installs missing dependencies and leaves Genesis Map to init', (t) => {
  const map = fakeMapTools(t);
  map.npm();
  const checkout = packageCopy(t, { modules: false });
  // A skill as init installs it in a project: the launcher beside a
  // runtime.json that names the CLI of the checkout.
  const scripts = path.join(emptyProject(t), '.claude/skills/agent-spec/scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(path.join(scripts, 'run.mjs'), readFileSync(path.join(ROOT, 'skills/agent-spec/scripts/run.mjs')));
  writeFileSync(path.join(scripts, 'runtime.json'), JSON.stringify({ cli: path.join(checkout.root, 'bin/genesis-edd.js') }));
  const response = launch(path.join(scripts, 'run.mjs'), ['--version'], map.env);
  assert.deepEqual(Object.keys(result(response)), ['version', 'openspec']);
  assert.equal(response.stderr.trim(), `Genesis EDD: installing its pinned dependencies once, in ${checkout.root}`);
  assert.deepEqual([map.npmCalls().length, map.calls(), existsSync(checkout.state)], [1, [], false]);
});

test('a plugin\'s first use that is killed while uv installs leaves the attempt on record: it is not made again, the next result tells the user, and map install tries again', async (t) => {
  const map = fakeMapTools(t);
  map.npm();
  map.config({ install: 'hang' });
  const plugin = packageCopy(t, { modules: false });
  const repo = emptyProject(t);
  const env = { ...map.env, CLAUDECODE: '1' };
  const status = ['workflow', 'status', 'report-notifications', '--repo', repo];
  // The launcher in a process group of its own, as an agent starts a command.
  const child = spawn(process.execPath, [path.join(plugin.root, 'skills/agent-spec/scripts/run.mjs'), ...status], { env, cwd: map.home, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const ended = new Promise((resolve) => { child.on('exit', (code, signal) => resolve(signal)); });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* it ended */ } });
  const limit = Date.now() + 60_000;
  while (!installs(map).length && Date.now() < limit) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.deepEqual(words(installs(map)), [`uv ${INSTALL.join(' ')}`]);
  // uv is running: the attempt is on record already, with the process that makes it.
  const running = plugin.record();
  assert.deepEqual([running.automatic, running.announced, running.outcome.state, running.outcome.reason, Number.isInteger(running.running.pid)], [true, false, 'failed', 'interrupted', true]);
  // While it runs, another command neither tells of it nor starts a second attempt.
  assert.deepEqual(result(plugin.edd(status, env)).must_show, {});
  assert.deepEqual([result(plugin.edd(['map', 'install', '--auto'], env)).retried, result(plugin.edd(['map', 'status'], env)).edd.running], [false, true]);
  assert.deepEqual([installs(map).length, plugin.record()], [1, running]);
  // The whole group is killed, as when an agent's time for one command is over.
  process.kill(-child.pid, 'SIGKILL');
  assert.deepEqual([await ended, stdout], ['SIGKILL', '']);
  assert.deepEqual(plugin.record(), running);
  map.clear();
  map.config({});
  // The next command runs, starts neither npm nor uv, and tells the user.
  const next = result(plugin.launcher(status, env, 'run-eval'));
  assert.deepEqual([next.must_show.map_tool.state, next.must_show.map_tool.reason, next.layers.machine.map.state], ['failed', 'interrupted', 'failed']);
  assert.equal(next.must_show.map_tool.message, 'Genesis Map may not be installed beside Genesis EDD: an attempt to install it was started and has not ended, so it was probably interrupted. `map status` shows what is there. Genesis EDD works without it. `map install` tries again.');
  assert.deepEqual(next.must_show.map_tool.commands, [`uv tool install --python 3.12 "${SOURCE}"`, '"$(uv tool dir --bin)/genesis" agent install --agent claude']);
  assert.deepEqual([result(plugin.launcher(status, env, 'loop-and-implement')).must_show, map.calls(), map.npmCalls().length], [{}, [], 1]);
  assert.deepEqual([plugin.record().announced, result(plugin.edd(['map', 'status'], env)).edd.running], [true, false]);
  // The user's own retry installs it.
  const retry = result(plugin.edd(['map', 'install'], env));
  assert.deepEqual([retry.state, retry.skill.agent, plugin.record().running, plugin.record().outcome.state], ['installed', 'claude', undefined, 'installed']);
});

test('the record of an attempt is written before uv starts and again once uv installed the CLI, so what EDD installed is on record however the attempt is cut short', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const seen = {};
  const run = (file, args, { env, timeout }) => {
    if (args[0] === 'tool' && args[1] === 'install') seen.before = edd.record();
    if (args[0] === 'agent' && args[1] === 'status') seen.after = edd.record();
    const ended = spawnSync(file, args, { env, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: ended.status, stdout: ended.stdout ?? '', stderr: ended.stderr ?? '', timed_out: false, error: null };
  };
  const outcome = installMap({ agent: 'claude', automatic: true, env: map.env, root: edd.root, run, log: () => {} });
  assert.equal(outcome.state, 'installed');
  for (const record of [seen.before, seen.after]) {
    assert.deepEqual([record.automatic, record.announced, record.running, record.outcome.state, record.outcome.reason], [true, false, { pid: process.pid }, 'failed', 'interrupted']);
  }
  assert.deepEqual([seen.before.outcome.cli, seen.before.outcome.uninstall], [{ path: null, installed_by_edd: false }, []]);
  assert.deepEqual([seen.after.outcome.cli, seen.after.outcome.uninstall], [{ path: map.cli, installed_by_edd: true }, ['uv tool uninstall genesis-ci']]);
  assert.deepEqual([edd.record().running, edd.record().outcome], [undefined, outcome]);
  // A step that throws is an outcome too, and the CLI uv installed stays on record as EDD's.
  const other = packageCopy(t);
  const second = fakeMapTools(t);
  const throwing = (file, args, options) => {
    if (args[0] === 'agent') throw new Error('the Map CLI could not be started');
    return run(file, args, options);
  };
  const broken = installMap({ agent: 'claude', automatic: true, env: second.env, root: other.root, run: throwing, log: () => {} });
  assert.deepEqual([broken.state, broken.reason, broken.detail, broken.cli, broken.uninstall], ['failed', 'install_failed', 'the Map CLI could not be started', { path: second.cli, installed_by_edd: true }, ['uv tool uninstall genesis-ci']]);
  assert.deepEqual([other.record().running, other.record().outcome], [undefined, broken]);
  // No leftover of a record half written.
  assert.deepEqual(readdirSync(other.root).filter((name) => name.startsWith(MAP_STATE_FILE)), [MAP_STATE_FILE]);
});

test('the install Genesis EDD makes by itself gets one time limit for all of its steps, under the two minutes an agent gives a command, and a uv that does not end within it is stopped', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  assert.ok(AUTOMATIC_BUDGET <= 90_000, String(AUTOMATIC_BUDGET));
  // Every step is given what is left of that time, never more.
  const limits = [];
  const run = (file, args, options) => {
    limits.push(options.timeout);
    return { status: 0, stdout: args.includes('--bin') ? `${path.join(edd.root, 'no-such-bin')}\n` : '', stderr: '', timed_out: false, error: null };
  };
  installMap({ agent: 'none', automatic: true, env: map.env, root: edd.root, run, log: () => {} });
  assert.ok(limits.length === 3 && limits.every((limit) => limit > 0 && limit <= AUTOMATIC_BUDGET), JSON.stringify(limits));
  // The user's own install gives uv five minutes.
  limits.length = 0;
  installMap({ agent: 'none', env: map.env, root: edd.root, run, log: () => {} });
  assert.deepEqual(limits, [30_000, 30_000, 300_000]);
  // A uv that hangs, with five seconds for the whole attempt.
  map.config({ install: 'hang' });
  const other = packageCopy(t);
  const started = Date.now();
  const stopped = installMap({ agent: 'claude', automatic: true, budget: 5000, env: map.env, root: other.root, log: () => {} });
  assert.ok(Date.now() - started < 30_000);
  assert.deepEqual([stopped.state, stopped.reason, stopped.cli], ['failed', 'install_failed', { path: map.cli, installed_by_edd: false }]);
  assert.equal(stopped.detail, 'It did not end within the 5 seconds an install Genesis EDD makes by itself gets in all, and was stopped. `map install` gives uv 5 minutes.');
  assert.deepEqual([map.calls('genesis'), other.record().announced, other.record().running, other.record().outcome.reason], [[], false, undefined, 'install_failed']);
});

test('a genesis command in uv\'s folder that is not Genesis Map is left alone: nothing is installed over it, and it is started for its version only', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const log = path.join(map.directory, 'other.log');
  const other = `#!/bin/sh\necho "$@" >> "${log}"\necho "genesis 4.2, another tool"\n`;
  mkdirSync(path.dirname(map.cli), { recursive: true });
  writeFileSync(map.cli, other, { mode: 0o755 });
  const outcome = result(edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env));
  assert.deepEqual([outcome.state, outcome.reason, outcome.wrote, outcome.uninstall], ['failed', 'install_failed', [], []]);
  assert.equal(outcome.detail, `${map.cli} exists and is not the Genesis Map CLI: uv does not list genesis-ci, and \`genesis version\` did not answer as Genesis Map does. It was left as it is, and nothing was installed over it.`);
  assert.deepEqual([words(map.calls()), readFileSync(log, 'utf8'), readFileSync(map.cli, 'utf8'), existsSync(map.skill('claude'))], [['uv tool dir --bin', 'uv tool list'], 'version\n', other, false]);
  // map status says it is not Genesis Map's, and asks it nothing else.
  const status = result(edd.edd(['map', 'status'], map.env));
  assert.deepEqual(status.cli, { path: map.cli, version: null, recognized: false, installed_by_edd: false });
  assert.deepEqual([status.skill.directories.map((entry) => entry.state), readFileSync(log, 'utf8')], [['not_installed', 'not_installed'], 'version\nversion\n']);
});

test('the skill folder of the skill\'s earlier name, which the Map CLI removes when it installs the skill, is named in the result', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  map.haveEarlierSkill('claude');
  const earlier = map.earlierSkill('claude');
  const outcome = result(edd.edd(['map', 'install', '--agent', 'claude'], map.env));
  assert.deepEqual([outcome.state, outcome.removed, existsSync(earlier)], ['installed', [earlier], false]);
  // The status line about that folder is not taken for the skill's own.
  assert.deepEqual(outcome.skill.directories, [{ agent: 'claude', path: map.skill('claude'), state: 'installed', installed_by_edd: true }]);
  assert.ok(outcome.message.includes(`. Installing the skill removed the unedited copy under its earlier name: ${earlier}. Genesis Map is optional`), outcome.message);
  assert.deepEqual(Object.keys(outcome), ['state', 'cli', 'skill', 'pinned', 'commands', 'wrote', 'removed', 'uninstall', 'message']);
  // Nothing removed: the result has no such key.
  assert.equal('removed' in result(edd.edd(['map', 'install', '--agent', 'codex'], map.env)), false);
});

test('an automatic attempt that found Genesis Map there and left a differing skill as it is tells the user of that once', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const repo = emptyProject(t);
  map.haveCli();
  map.haveSkill('claude', true);
  const outcome = result(edd.edd(['map', 'install', '--auto', '--agent', 'claude'], map.env));
  assert.deepEqual([outcome.state, outcome.skill.directories.map((entry) => entry.state), installs(map)], ['present', ['different'], []]);
  const status = ['workflow', 'status', 'report-notifications', '--repo', repo];
  assert.deepEqual(result(edd.edd(status, map.env)).must_show, { map_tool: outcome });
  assert.deepEqual(result(edd.edd(status, map.env)).must_show, {});
});

test('init for another agent installs that agent\'s skill only with a Map CLI that is still there: one the user removed is not installed again', (t) => {
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  const first = result(edd.edd(['init', '--repo', emptyProject(t), '--mode', 'new', '--agent', 'claude'], map.env));
  assert.equal(first.map_tool.state, 'installed');
  const record = edd.record();
  rmSync(map.cli);
  map.clear();
  const again = result(edd.edd(['init', '--repo', emptyProject(t), '--mode', 'new', '--agent', 'both'], map.env));
  assert.deepEqual([again.map_tool.state, again.map_tool.retried, again.map_tool.skill.agent, 'must_show' in again], ['installed', false, 'claude', false]);
  assert.deepEqual([words(map.calls()), existsSync(map.cli), existsSync(map.skill('codex')), edd.record()], [['uv tool dir --bin'], false, false, record]);
});

test('where the package folder cannot be written, init does not try by itself and says so every time, and a notice that cannot be marked as told is given again', (t) => {
  if (process.getuid?.() === 0) { t.skip('root writes to every folder'); return; }
  const map = fakeMapTools(t);
  const edd = packageCopy(t);
  chmodSync(edd.root, 0o555);
  try {
    for (const repo of [emptyProject(t), emptyProject(t)]) {
      const init = result(edd.edd(['init', '--repo', repo, '--mode', 'new', '--agent', 'claude'], map.env));
      assert.deepEqual([init.map_tool.state, init.map_tool.reason, init.map_tool.detail], ['skipped', 'no_record', edd.state]);
      assert.equal(init.map_tool.message, `Genesis Map was not installed beside Genesis EDD: Genesis EDD cannot write the record of its attempt, ${edd.state}, so it did not try by itself. Genesis EDD works without it. \`map install\` installs it.`);
      assert.deepEqual(init.must_show, { map_tool: init.map_tool });
      assert.ok(init.created.includes('.claude/skills/agent-spec/SKILL.md'));
    }
    assert.deepEqual([map.calls(), existsSync(edd.state)], [[], false]);
    // The user's own install runs there too, and keeps no record.
    assert.equal(result(edd.edd(['map', 'install', '--agent', 'claude'], map.env)).state, 'installed');
    assert.equal(existsSync(edd.state), false);
  } finally { chmodSync(edd.root, 0o755); }
  // An attempt on record that the user was not told of, in a folder that became read-only.
  const second = fakeMapTools(t);
  const told = packageCopy(t);
  const outcome = result(told.edd(['map', 'install', '--auto', '--agent', 'none'], second.env));
  const status = ['workflow', 'status', 'report-notifications', '--repo', emptyProject(t)];
  chmodSync(told.root, 0o555);
  try {
    for (let time = 0; time < 2; time += 1) assert.deepEqual(result(told.edd(status, second.env)).must_show, { map_tool: outcome });
    assert.equal(told.record().announced, false);
  } finally { chmodSync(told.root, 0o755); }
  assert.deepEqual(result(told.edd(status, second.env)).must_show, { map_tool: outcome });
  assert.deepEqual([result(told.edd(status, second.env)).must_show, told.record().announced], [{}, true]);
});

test('every skill says what to do with must_show.map_tool, and that its first use may install Genesis Map', () => {
  for (const skill of SKILLS) {
    const text = readFileSync(path.join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8');
    assert.match(text, /`must_show` (has|holds) `map_tool`/, skill);
    assert.match(text, /Genesis Map/, skill);
  }
  for (const reference of ['agent-spec/references/commands.md', 'write-eval/references/commands.md', 'run-eval/references/runs.md', 'loop-and-implement/references/loop.md']) {
    const text = readFileSync(path.join(ROOT, 'skills', reference), 'utf8');
    assert.match(text, /and then Genesis Map/, reference);
    assert.match(text, /map_tool/, reference);
  }
});
