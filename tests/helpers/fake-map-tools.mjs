#!/usr/bin/env node
// Stands in for uv and for the Genesis Map CLI (`genesis`) in tests of
// src/maptool.js. Nothing is downloaded or installed: every path it writes
// is under FAKE_MAP_DIR, the folder `fakeMapTools` of helpers/map.js makes.
//
//   fake-map-tools.mjs uv tool dir [--bin]     prints FAKE_MAP_DIR/tools or FAKE_MAP_DIR/uvbin
//   fake-map-tools.mjs uv tool list            prints genesis-ci when config.listed
//   fake-map-tools.mjs uv tool install ...     writes the `genesis` command into uvbin
//   fake-map-tools.mjs genesis version
//   fake-map-tools.mjs genesis agent status --agent claude|codex|both
//   fake-map-tools.mjs genesis agent install --agent claude|codex|both
//
// Every call is appended to FAKE_MAP_DIR/calls.jsonl as { tool, argv }.
// FAKE_MAP_DIR/config.json changes what a call does:
//   { "install": "fail" }        uv tool install prints an error and exits 2
//   { "install": "no_command" }  uv tool install exits 0 and writes no command
//   { "install": "hang" }        uv tool install does not end (it waits a minute)
//   { "listed": true }           uv tool list names genesis-ci
//   { "status": "fail" }         genesis agent status exits 1
//   { "skill": "fail" }          genesis agent install exits 1 and writes nothing
//
// The skill folders are the real CLI's, under HOME, which a test points at
// FAKE_MAP_DIR/home: HOME/.claude/skills/genesis and HOME/.agents/skills/genesis.
// A folder is "installed (current)" while its .genesis-skill.json is what
// this fake writes, and "different or locally edited" otherwise. A folder
// genesis-review beside one stands for the skill under its earlier name:
// status has a line for it, and install removes it and says so.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [tool, ...argv] = process.argv.slice(2);
const directory = process.env.FAKE_MAP_DIR;
if (!directory || !existsSync(directory)) { console.error('fake map tools: FAKE_MAP_DIR is not set'); process.exit(70); }
const config = existsSync(path.join(directory, 'config.json')) ? JSON.parse(readFileSync(path.join(directory, 'config.json'), 'utf8')) : {};
appendFileSync(path.join(directory, 'calls.jsonl'), `${JSON.stringify({ tool, argv })}\n`);

const MANIFEST = '{ "managed_by": "genesis-cli", "fake": true }\n';
const uvbin = path.join(directory, 'uvbin');
const optionOf = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const folders = (agent) => (agent === 'both' ? ['.agents', '.claude'] : [agent === 'codex' ? '.agents' : '.claude'])
  .map((folder) => path.join(process.env.HOME, folder, 'skills', 'genesis'));
const earlierName = (folder) => path.join(path.dirname(folder), 'genesis-review');
const stateOf = (folder) => (!existsSync(folder) ? 'not installed'
  : existsSync(path.join(folder, '.genesis-skill.json')) && readFileSync(path.join(folder, '.genesis-skill.json'), 'utf8') === MANIFEST ? 'installed (current)' : 'different or locally edited');

if (tool === 'uv') {
  const words = argv.join(' ');
  if (words === 'tool dir --bin') console.log(uvbin);
  else if (words === 'tool dir') console.log(path.join(directory, 'tools'));
  else if (words === 'tool list') console.log(config.listed ? 'genesis-ci v0.1.0\n- genesis' : 'No tools installed');
  else if (argv[0] === 'tool' && argv[1] === 'install') {
    if (config.install === 'hang') {
      await new Promise((resolve) => { setTimeout(resolve, 60_000); });
      process.exit(2);
    }
    console.log('fake uv: resolved 12 packages');
    console.error('fake uv: installing genesis-ci');
    if (config.install === 'fail') {
      console.error('error: fake uv could not fetch the repository');
      process.exit(2);
    }
    if (config.install !== 'no_command') {
      mkdirSync(uvbin, { recursive: true });
      writeFileSync(path.join(uvbin, 'genesis'), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" genesis "$@"\n`, { mode: 0o755 });
    }
    console.error('Installed 1 executable: genesis');
  } else { console.error(`fake uv: unexpected call: ${words}`); process.exit(64); }
} else if (tool === 'genesis') {
  const agent = optionOf('--agent') ?? 'both';
  if (argv[0] === 'version') console.log('genesis-ci 0.1.0 (commit f298bd5)');
  else if (argv[0] === 'agent' && argv[1] === 'status') {
    if (config.status === 'fail') { console.error('Cannot inspect Genesis skill: Skill destination cannot contain symbolic links'); process.exit(1); }
    for (const folder of folders(agent)) {
      console.log(`${stateOf(folder)}: ${folder}`);
      if (existsSync(earlierName(folder))) console.log(`earlier name; install replaces it with genesis: ${earlierName(folder)}`);
    }
  } else if (argv[0] === 'agent' && argv[1] === 'install') {
    const blocked = folders(agent).find((folder) => stateOf(folder) === 'different or locally edited');
    if (config.skill === 'fail' || blocked) {
      console.error(`Cannot install Genesis skill: ${blocked ? `Skill folder was edited, or was not installed by Genesis: ${blocked}. Move it away, then install again.` : 'Read-only file system'}`);
      process.exit(1);
    }
    for (const folder of folders(agent)) {
      if (stateOf(folder) === 'installed (current)') { console.log(`Already current: ${folder}`); continue; }
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'SKILL.md'), '# Genesis (fake)\n');
      writeFileSync(path.join(folder, '.genesis-skill.json'), MANIFEST);
      console.log(`Installed: ${folder}`);
    }
    for (const folder of folders(agent).map(earlierName).filter((earlier) => existsSync(earlier))) {
      rmSync(folder, { recursive: true });
      console.log(`Removed (renamed to genesis): ${folder}`);
    }
    console.log('If the skill is missing from the agent, open a new session or restart it.');
  } else { console.error(`fake genesis: unexpected call: ${argv.join(' ')}`); process.exit(64); }
} else { console.error(`fake map tools: unknown tool ${tool}`); process.exit(64); }
