import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import dockerignore from '@balena/dockerignore';
import { parse } from 'yaml';
import { isGenerated, localPath } from './project.js';

// Harbor uploads environment/ to the Compose host. Keep the source context
// separate from simulator files and from the tests that Harbor uploads later.
const SOURCE = './.edd-source';
const KIT = './.edd-kit';
const privateFile = /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|.*\.(?:pem|p12|key))$/i;
const privatePath = (file) => path.normalize(file).split(path.sep).some((name) => privateFile.test(name));

function copyTree(from, to) {
  cpSync(from, to, { recursive: true, errorOnExist: true, force: false, filter(file) {
    const name = path.basename(file);
    if (name === '__pycache__' || name === '.git' || name === '.DS_Store') return false;
    const stat = lstatSync(file);
    if (privateFile.test(name) || (!stat.isFile() && !stat.isDirectory())) {
      throw new Error(`Unexpected private file, link or special file in the hosted task: ${file}`);
    }
    return true;
  } });
}

function copyContext(tree, destination, builds, files) {
  const dockerfiles = builds.map((build) => build.dockerfile_inline == null ? build.dockerfile ?? 'Dockerfile' : null);
  const ignoreFiles = dockerfiles.map((file) => {
    if (file && privatePath(file)) throw new Error(`Refusing private build input: ${file}`);
    const specific = file && localPath(tree, file + '.dockerignore');
    return specific && existsSync(specific) ? specific : localPath(tree, '.dockerignore');
  });
  const filters = [...new Set(ignoreFiles)].map((file) => dockerignore().add(existsSync(file) ? readFileSync(file, 'utf8') : ''));
  stageApplication(tree, destination, filters, files);
  // Docker reads these even when the build excludes their parent directory.
  for (const file of dockerfiles) if (file) copyInput(tree, destination, file);
  for (const file of ignoreFiles) if (existsSync(file)) copyInput(tree, destination, path.relative(tree, file));
}

function copyInput(tree, destination, file) {
  const source = localPath(tree, file);
  const target = localPath(destination, file);
  if (!lstatSync(source).isFile()) throw new Error(`Expected a regular build input: ${file}`);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
}

// Portable application inputs only. Also used by local runtime verification:
// don't hand a real checkout, ignored files or EDD artifacts to install scripts.
export function stageApplication(tree, destination, filters, files = sourceFiles(tree)) {
  for (const input of files) {
    const file = input.split(path.sep).join('/');
    if (isGenerated(file) || privatePath(file)) continue;
    if (filters.every((filter) => filter.ignores(file))) continue;
    if (existsSync(path.join(tree, file))) copyInput(tree, destination, file);
  }
}

function sourceFiles(tree) {
  const list = spawnSync('git', ['-C', tree, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (list.status !== 0) throw new Error('A Git worktree is required to select the application build inputs.');
  return list.stdout.split('\0').filter(Boolean);
}

export function stageDaytonaTask(item, { scratch, tree, harness, files, selectFiles }) {
  const task = localPath(path.resolve(scratch), item.id);
  copyTree(item.directory, task);
  const environment = path.join(task, 'environment');
  const compose = path.join(environment, 'docker-compose.yaml');
  if (!existsSync(compose)) return task;
  const original = readFileSync(compose, 'utf8');
  const portable = original
    .replace(/(?<!\$)\$(?:\{GENESIS_EDD_REPO\}|GENESIS_EDD_REPO\b)/g, SOURCE)
    .replace(/(?<!\$)\$(?:\{GENESIS_EDD_HARNESS\}|GENESIS_EDD_HARNESS\b)/g, KIT);
  if (portable === original) return task;
  if (portable.includes(SOURCE)) {
    const { services } = parse(portable, { merge: true, logLevel: 'error' });
    const builds = Object.values(services).map(({ build }) => typeof build === 'string' ? { context: build } : build)
      .filter((build) => build?.context && path.resolve(environment, build.context) === path.resolve(environment, SOURCE));
    if (!builds.length) throw new Error('The hosted task needs a project-root Compose build context for GENESIS_EDD_REPO.');
    const destination = path.join(environment, SOURCE);
    mkdirSync(destination);
    const inputs = files ?? sourceFiles(tree);
    copyContext(tree, destination, builds, selectFiles ? selectFiles(tree, builds, inputs) : inputs);
  }
  if (portable.includes(KIT)) {
    const destination = path.join(environment, KIT);
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
      throw new Error(`The hosted task has an invalid existing kit directory: ${destination}`);
    }
    if (!existing) {
      mkdirSync(destination);
      for (const folder of ['environment', 'standins']) {
        const from = localPath(harness, folder);
        if (existsSync(from)) copyTree(from, path.join(destination, folder));
      }
    }
  }
  writeFileSync(compose, portable);
  return task;
}
