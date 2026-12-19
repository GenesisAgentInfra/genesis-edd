// Test harness for Genesis Map beside Genesis EDD (src/maptool.js): a fake
// uv and a fake Map CLI in a temporary folder, a copy of the package to run
// the CLI and the launchers from, and the environment a test starts them
// with. Nothing here starts the real uv or the real `genesis`, and nothing
// is written outside the temporary folders.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-map-tools.mjs', import.meta.url));
const MANIFEST = '{ "managed_by": "genesis-cli", "fake": true }\n';

// A fake uv on a PATH of its own, a fake home, and the log of every call.
//   map.env          PATH (the fake uv, and `npm` once map.npm() wrote one),
//                    HOME and FAKE_MAP_DIR: the whole environment of a CLI a
//                    test starts, so nothing of the developer's shell,
//                    GENESIS_EDD_SKIP_MAP included, reaches it
//   map.without      the same with a PATH that holds no uv
//   map.calls()      [{ tool, argv }] in order; map.calls('uv') only uv's
//   map.clear()      forgets the calls so far
//   map.config(obj)  what the fakes do (see fake-map-tools.mjs)
//   map.cli          where `uv tool install` puts the Map CLI
//   map.haveCli()    puts it there, as an earlier install would have
//   map.skill(agent) that agent's skill folder under the fake home
//   map.haveSkill(agent, edited) writes the skill there, current or edited
//   map.earlierSkill(agent) the folder of the skill's earlier name beside it;
//                    map.haveEarlierSkill(agent) writes one
//   map.npm()        a fake npm that links the checkout's dependencies into
//                    the folder it is run in; map.npmCalls() counts its calls
export function fakeMapTools(t) {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-map-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, 'bin');
  const empty = path.join(directory, 'empty');
  const home = path.join(directory, 'home');
  for (const folder of [bin, empty, home]) mkdirSync(folder);
  const wrapper = (tool) => `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${tool} "$@"\n`;
  writeFileSync(path.join(bin, 'uv'), wrapper('uv'), { mode: 0o755 });
  const log = path.join(directory, 'calls.jsonl');
  const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
  const env = { PATH: bin, HOME: home, FAKE_MAP_DIR: directory };
  const cli = path.join(directory, 'uvbin', 'genesis');
  const skill = (agent) => path.join(home, agent === 'claude' ? '.claude' : '.agents', 'skills', 'genesis');
  return {
    directory, home, env, without: { ...env, PATH: empty }, cli, skill,
    tool: path.join(directory, 'tools', 'genesis-ci'),
    calls: (tool) => lines(log).map((line) => JSON.parse(line)).filter((entry) => !tool || entry.tool === tool),
    clear: () => rmSync(log, { force: true }),
    config: (value) => writeFileSync(path.join(directory, 'config.json'), JSON.stringify(value)),
    haveCli() {
      mkdirSync(path.dirname(cli), { recursive: true });
      writeFileSync(cli, wrapper('genesis'), { mode: 0o755 });
    },
    haveSkill(agent, edited = false) {
      mkdirSync(skill(agent), { recursive: true });
      writeFileSync(path.join(skill(agent), 'SKILL.md'), edited ? '# Genesis, with our notes\n' : '# Genesis (fake)\n');
      writeFileSync(path.join(skill(agent), '.genesis-skill.json'), edited ? '{ "edited": true }\n' : MANIFEST);
    },
    earlierSkill: (agent) => path.join(path.dirname(skill(agent)), 'genesis-review'),
    haveEarlierSkill(agent) {
      mkdirSync(this.earlierSkill(agent), { recursive: true });
      writeFileSync(path.join(this.earlierSkill(agent), 'SKILL.md'), '# Genesis review (fake)\n');
    },
    npm() {
      const modules = path.join(ROOT, 'node_modules');
      writeFileSync(path.join(bin, 'npm'), `#!/bin/sh
echo "$@" >> "${path.join(directory, 'npm.log')}"
/bin/mkdir -p node_modules/@fission-ai node_modules/@balena || exit 1
/bin/ln -s "${path.join(modules, '@balena/dockerignore')}" node_modules/@balena/dockerignore || exit 1
/bin/ln -s "${path.join(modules, 'yaml')}" node_modules/yaml || exit 1
/bin/ln -s "${path.join(modules, 'mvdan-sh')}" node_modules/mvdan-sh || exit 1
/bin/ln -s "${path.join(modules, 'semver')}" node_modules/semver || exit 1
/bin/ln -s "${path.join(modules, '@fission-ai/openspec')}" node_modules/@fission-ai/openspec || exit 1
`, { mode: 0o755 });
    },
    npmCalls: () => lines(path.join(directory, 'npm.log')),
  };
}

// A copy of the package in a temporary folder, as a plugin manager or a
// clone would hold it, so the record of what EDD did (.genesis-map.json in
// the package's folder) is the test's own. With `modules` it has the
// checkout's dependencies; without, it is a plugin before its first use.
export function packageCopy(t, { modules = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-package-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['bin', 'src', 'skills', 'schemas']) cpSync(path.join(ROOT, folder), path.join(root, folder), { recursive: true });
  cpSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  if (modules) symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  // Started in the fake home, a folder that does not hold the copy: a
  // launcher refuses a CLI inside the folder it is started in.
  const started = (file, args, env) => {
    const result = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env, cwd: env.HOME, maxBuffer: 64 * 1024 * 1024 });
    let json = null;
    try { json = JSON.parse(result.stdout); } catch { /* stdout holds no JSON */ }
    return { status: result.status, json, stdout: result.stdout, stderr: result.stderr };
  };
  return {
    root,
    state: path.join(root, '.genesis-map.json'),
    record() { return existsSync(this.state) ? JSON.parse(readFileSync(this.state, 'utf8')) : null; },
    // The CLI of the copy, and a skill's launcher of the copy, as a plugin starts it.
    edd: (args, env) => started(path.join(root, 'bin/genesis-edd.js'), args, env),
    launcher: (args, env, skill = 'agent-spec') => started(path.join(root, 'skills', skill, 'scripts/run.mjs'), args, env),
  };
}

// An empty folder for a project.
export function emptyProject(t) {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-test-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  return repo;
}
