// Fake Docker for tests. fakeDocker(argv, { env, stdin }) answers one call
// and gives { status, stdout, stderr }; run as a command, this file answers
// its own arguments the same way. useFakeTools (edd.js) puts a `docker` on
// PATH that runs it, and answers the calls of the test process itself with
// the same function, so both give the same answer.
//
// With FAKE_DOCKER_DOWN set every command exits 1, as with no daemon.
// `docker info` reports a running daemon: its version, then its CPU count,
// which is FAKE_DOCKER_NCPU, 1 when that is not set and missing when it is
// empty.
//
// The objects of the fake Docker are FAKE_DOCKER_OBJECTS, a JSON file of
// { containers: [{ id, project }], networks: [...], volumes: [...] } (none
// when it does not exist). It answers what `run cleanup` asks: `ps -a`,
// `network ls` and `volume ls` with --filter label=com.docker.compose.project
// (every object with a project) or label=com.docker.compose.project=NAME, and
// either --format (prints the project) or -q (prints the ids); `rm -f IDS`,
// `network rm IDS` and `volume rm IDS` remove objects, and exit 1 for an id
// that does not exist. Each call but `docker info` is appended to
// FAKE_DOCKER_LOG; a build is logged with attestations_off, the value of
// BUILDX_NO_DEFAULT_ATTESTATIONS it was started with (null when unset).
//
// `build -q -f DOCKERFILE CONTEXT`, the one build the CLI makes, prints an
// image ID and builds nothing; `-f -` reads the Dockerfile from stdin. The ID
// is sha256 over what a build is made of: the Dockerfile's text and, for
// every COPY or ADD in it, the relative path and the content of every file
// under each source, read from CONTEXT. So the image changes when a file the
// Dockerfile copies changes, and with nothing else: a Dockerfile that copies
// nothing gives one image whatever the project holds, as a real build does.
// Flags (--chown=...) are skipped, and a --from copy reads another stage,
// not the context. A source that does not exist, one outside the context
// and a URL add nothing. The source `.` is the whole context without a
// top-level .genesis and .git, which stands for the .dockerignore a project
// that builds from its root has. A source is a path: no wildcard is read.
// Permission bits are not part of it, and no absolute path is, so a project
// copied from a template gets the same ID. No variable of the caller is
// read. The state file's images key overrides the ID: { '<package>':
// 'sha256:...' | 'fail' | 'varies' }, by the package folder that holds the
// Dockerfile's environment/ folder (the context's for `-f -`), '*' for every
// build; 'fail' exits 1, and 'varies' prints another ID on every call, as a
// build that is not repeatable does. build_wait_ms there makes every build
// take that long. A Dockerfile that cannot be read exits 1, and so does any
// other form of build.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const said = (stdout) => ({ status: 0, stdout, stderr: '' });
const failed = (stderr) => ({ status: 1, stdout: '', stderr });

const stateOf = (env) => (env.FAKE_DOCKER_OBJECTS && existsSync(env.FAKE_DOCKER_OBJECTS) ? JSON.parse(readFileSync(env.FAKE_DOCKER_OBJECTS, 'utf8')) : {});
const waitOf = (state) => (Number.isInteger(state.build_wait_ms) && state.build_wait_ms > 0 ? state.build_wait_ms : 0);

// Whether the call takes time: a build under build_wait_ms. Only a process
// of its own can be ended by its caller's timeout, so the test process
// answers no such call itself. A state file that cannot be read makes no
// call wait: the call itself reports it.
export function fakeDockerWaits(argv, env = process.env) {
  if (argv[0] !== 'build' || env.FAKE_DOCKER_DOWN) return false;
  try { return waitOf(stateOf(env)) > 0; } catch { return false; }
}

function build(argv, state, stdin) {
  const stop = (message) => failed('fake docker: ' + message + '\n');
  if (argv.length !== 5 || argv[1] !== '-q' || argv[2] !== '-f') return stop('unsupported build: ' + argv.join(' '));
  const [, , , given, context] = argv;
  let text;
  try { text = given === '-' ? stdin() : readFileSync(given, 'utf8'); } catch (error) { return stop('cannot read the Dockerfile ' + given + ': ' + error.code); }
  let folder = false;
  try { folder = statSync(context).isDirectory(); } catch { /* no such context */ }
  if (!folder) return stop('the build context ' + context + ' is no folder');
  // The package folder: the one that holds environment/.
  const holder = path.resolve(given === '-' ? context : path.dirname(given));
  const owner = path.basename(path.basename(holder) === 'environment' ? path.dirname(holder) : holder);
  const images = state.images && typeof state.images === 'object' ? state.images : {};
  const forced = images[owner] ?? images['*'] ?? null;
  if (waitOf(state)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitOf(state));
  if (forced === 'fail') return stop('the build of ' + owner + ' failed');
  if (forced === 'varies') return said('sha256:' + randomBytes(32).toString('hex') + '\n');
  if (typeof forced === 'string') return said(forced + '\n');
  const hash = createHash('sha256').update(text);
  const root = path.resolve(context);
  const slashed = (file) => path.relative(root, file).split(path.sep).join('/');
  const add = (file) => hash.update('\0' + slashed(file) + '\0').update(readFileSync(file));
  const walk = (directory, top) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (top && ['.genesis', '.git'].includes(entry.name)) continue;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(entryPath, false);
      else if (entry.isFile()) add(entryPath);
    }
  };
  // The instructions, each on one line: a backslash at the end of a line
  // carries it on, and a comment line is none.
  const instructions = text.replace(/\\[ \t]*\r?\n/g, ' ').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  for (const line of instructions) {
    const found = /^(?:COPY|ADD)\s+(.*)$/i.exec(line);
    if (!found) continue;
    let words;
    let rest = found[1].trim();
    const flags = [];
    for (let flag = /^(--\S+)\s+/.exec(rest); flag; flag = /^(--\S+)\s+/.exec(rest)) { flags.push(flag[1]); rest = rest.slice(flag[0].length); }
    // Another stage or image is copied from, not the context.
    if (flags.some((flag) => flag.startsWith('--from='))) continue;
    try { words = rest.startsWith('[') ? JSON.parse(rest) : rest.split(/\s+/); } catch { words = []; }
    // The last word is where the files go in the image.
    for (const source of words.slice(0, -1)) {
      if (typeof source !== 'string' || /^[a-z][a-z0-9+.-]*:\/\//i.test(source)) continue;
      const file = path.resolve(root, './' + source);
      const inside = path.relative(root, file);
      if (inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) continue;
      let stat = null;
      try { stat = statSync(file); } catch { /* no such source */ }
      if (stat?.isDirectory()) walk(file, file === root);
      else if (stat?.isFile()) add(file);
    }
  }
  return said('sha256:' + hash.digest('hex') + '\n');
}

function answer(argv, env, stdin) {
  if (env.FAKE_DOCKER_DOWN) return failed('Cannot connect to the Docker daemon (fake)\n');
  if (argv[0] === 'info') return said(`27.0.0-fake ${env.FAKE_DOCKER_NCPU ?? 1}\n`);
  if (env.FAKE_DOCKER_LOG) appendFileSync(env.FAKE_DOCKER_LOG, JSON.stringify({ argv, ...(argv[0] === 'build' ? { attestations_off: env.BUILDX_NO_DEFAULT_ATTESTATIONS ?? null } : {}) }) + '\n');
  const state = stateOf(env);
  if (argv[0] === 'build') return build(argv, state, stdin);
  const kinds = { ps: 'containers', network: 'networks', volume: 'volumes', rm: 'containers' };
  const kind = kinds[argv[0]];
  if (!kind) return failed('fake docker: unsupported command: ' + argv.join(' ') + '\n');
  const objects = Array.isArray(state[kind]) ? state[kind] : [];
  const removing = argv[0] === 'rm' || argv[1] === 'rm';
  if (removing) {
    const ids = argv.slice(argv[0] === 'rm' ? 1 : 2).filter((word) => !word.startsWith('-'));
    const unknown = ids.filter((id) => !objects.some((entry) => entry.id === id));
    state[kind] = objects.filter((entry) => !ids.includes(entry.id));
    if (env.FAKE_DOCKER_OBJECTS) writeFileSync(env.FAKE_DOCKER_OBJECTS, JSON.stringify(state, null, 2) + '\n');
    if (unknown.length) return failed('fake docker: no such object: ' + unknown.join(', ') + '\n');
    return said(ids.join('\n') + (ids.length ? '\n' : ''));
  }
  const filter = argv[argv.indexOf('--filter') + 1] ?? '';
  const label = 'label=com.docker.compose.project';
  const project = filter.startsWith(label + '=') ? filter.slice(label.length + 1) : null;
  const listed = objects.filter((entry) => entry.project && (project === null || entry.project === project));
  const lines = argv.includes('-q') ? listed.map((entry) => entry.id) : listed.map((entry) => entry.project);
  return said(lines.join('\n') + (lines.length ? '\n' : ''));
}

// One call of `docker ARGV`, started with the variables env. stdin() gives
// what the call reads from stdin, and is asked only by a build with `-f -`.
// An error the fake does not expect ends the call as it ends a command: exit
// 1, with the error on stderr.
export function fakeDocker(argv, { env = process.env, stdin = () => '' } = {}) {
  try {
    return answer(argv, env, stdin);
  } catch (error) {
    return failed(`${error?.stack ?? error}\n`);
  }
}

// As a command.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { status, stdout, stderr } = fakeDocker(process.argv.slice(2), { stdin: () => readFileSync(0, 'utf8') });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = status;
}
