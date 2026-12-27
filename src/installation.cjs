// Shared by the skill launchers, CLI, synchronous shell checker and Map.
// Codex fingerprints the entire installed plugin, including generated files.
// Keep both the pinned npm tree and mutable setup receipts outside that tree.
const { createHash } = require('node:crypto');
const { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const root = path.dirname(__dirname);
const manifest = path.join(root, 'package.json');
const lock = path.join(root, 'package-lock.json');
const names = Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).dependencies ?? {});
// Codex copies .git too when the marketplace comes from Git. Treat every
// dependency-free Codex distribution as immutable, whatever its origin.
// A checkout prepared with npm ci and the standalone Claude directory
// continue using local dependencies. Hooks and launchers agree without
// relying on host-specific environment variables or installation paths.
const external = existsSync(path.join(root, '.codex-plugin/plugin.json')) &&
  !existsSync(path.join(root, 'node_modules'));
function cacheDirectory() {
  const id = createHash('sha256').update(realpathSync(root)).update('\0')
    .update(readFileSync(manifest)).update('\0').update(readFileSync(lock))
    .update(`\0${process.platform}-${process.arch}-${process.versions.modules}`).digest('hex');
  return path.join(os.homedir(), '.cache', 'genesis-edd', 'installs', id);
}
const directory = external ? cacheDirectory() : root;
const dependencyPath = name => path.join(directory, 'node_modules', name);
const missing = () => names.filter(name => !existsSync(path.join(dependencyPath(name), 'package.json')));
const load = name => require(dependencyPath(name));

// Resolve through an existing parent even on a first launch, before npm
// creates anything. The project must own neither the CLI nor its runtime.
function insideProject(repo) {
  const project = realpathSync(repo);
  for (const base of new Set([root, directory])) {
    let parent = base;
    while (!existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    const target = path.resolve(realpathSync(parent), path.relative(parent, base));
    const relative = path.relative(project, target);
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) return target;
  }
  return null;
}

function checkCache() {
  // Never write the installer output through a link in our private subtree.
  for (let dir = directory; path.basename(dir) !== '.cache'; dir = path.dirname(dir)) {
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error(`Invalid installation cache directory: ${dir}`);
  }
}
if (external) checkCache();

const command = 'npm ci --ignore-scripts --omit=dev --no-audit --no-fund' + (external ? ' --no-bin-links' : '');
function install(cwd) {
  const result = spawnSync(command, { cwd, shell: true, stdio: ['ignore', process.stderr, process.stderr] });
  if (result.status !== 0) throw new Error(`installing the pinned dependencies with \`${command}\` failed in ${cwd}. Check npm access and permissions.`);
}

function ensureDependencies() {
  if (!missing().length) return false;
  console.error(`Genesis EDD: installing its pinned dependencies once, in ${directory}`);
  if (!external) {
    install(root);
    return true;
  }

  // Never expose a half-installed tree to a second launcher. Each contender
  // works in its own sibling directory. Only the one that publishes it starts
  // the optional Map setup.
  const parent = path.dirname(directory);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(path.join(parent, 'install-'));
  try {
    copyFileSync(manifest, path.join(stage, 'package.json'));
    copyFileSync(lock, path.join(stage, 'package-lock.json'));
    install(stage);
    if (!names.every(name => existsSync(path.join(stage, 'node_modules', name, 'package.json')))) {
      throw new Error('npm did not install all pinned dependencies.');
    }
    try { renameSync(stage, directory); } catch (error) {
      checkCache();
      if (!missing().length) return false;
      throw new Error(`Cannot publish the pinned installation in ${directory}: ${error.message}`);
    }
    return true;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { directory, external, dependencyPath, ensureDependencies, insideProject, load, missing };
