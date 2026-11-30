// The build identity of an eval package: what its containers are made of, as
// far as the CLI can read it before a run. It is the image ID of every build
// the package's environment declares, which Docker gives for a build made
// here, and a digest of the host files the environment hands its containers
// through bind mounts, configs, secrets and env files. Two runs of a package
// with the same build identity ran the same images over the same files.
//
// It says nothing about the adapter, which runs on the host: a conclusion
// drawn from it always carries the premise that the adapter only starts the
// program. Nor is it the code of a run: "the same code" stays the content
// digest of the whole repository, and nothing here enters that.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { digest } from './project.js';
import { copySources, hostVariablesOf, isLive, packageCompose, sealedOf, taskContainers, within } from './eval.js';

// What a conclusion from a build identity rests on and the CLI cannot see.
export const IDENTITY_PREMISE = 'adapter_only_starts_program';

// Why a build identity does not decide whether a change can reach a package,
// in the order they are listed.
export const IDENTITY_REASONS = ['build_failed', 'build_varies', 'no_build', 'no_project_input', 'compose_unreadable', 'compose_include', 'compose_extends', 'compose_profiles',
  'compose_variable', 'build_options', 'image_unpinned', 'verifier_environment', 'mount_outside', 'docker_socket', 'mount_unreadable', 'host_env', 'not_sealed', 'live_dependency',
  'code_test'];

// The reasons that say a part of what the containers of a package are made
// of was not read: a Compose file or a part of one, services that run or
// not by what the host says, a path or a value only the host knows, a build
// made with more than its context and Dockerfile, an image named by a tag,
// the containers of a verifier with an environment of its own, a mounted
// path outside the project or one that could not be read. The digest covers
// what was read and nothing else.
const UNREAD_REASONS = ['compose_unreadable', 'compose_include', 'compose_extends', 'compose_profiles', 'compose_variable', 'build_options', 'image_unpinned', 'verifier_environment',
  'mount_outside', 'docker_socket', 'mount_unreadable'];

// Whether a build identity, as a run recorded it, names everything the
// containers of its package were made of: it has a digest, and no reason
// says a part was not read. Only then do two runs with the same digest have
// the same images and mounted files. An identity that does not decide for
// another reason, a host variable, an open network, a live dependency or a
// code test, still does.
export const wholeIdentity = (identity) => typeof identity?.digest === 'string' && Array.isArray(identity.reasons) && !identity.reasons.some((code) => UNREAD_REASONS.includes(code));

// The most files one mounted path may hold and still be read.
const MOUNT_FILES_LIMIT = 5000;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const slashed = (value) => value.split(path.sep).join('/');

// Where a path is: its real path, every symbolic link on the way followed
// and, on a file system that ignores letter case, written as its folders
// are. Whether a path lies in the project, the kit or a package is told from
// this, not from how the path is written: a folder of the project that is a
// link to the kit or to a folder elsewhere holds no file of the project. A
// path that is not there is told from the deepest folder of it that is.
function placeOf(file) {
  const rest = [];
  let current = path.resolve(file);
  for (;;) {
    try { return path.join(realpathSync.native(current), ...rest); } catch { /* not there, or a link that leads nowhere */ }
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(file);
    rest.unshift(path.basename(current));
    current = parent;
  }
}

// A host path as a record names it: relative to the package, the kit or the
// project it lies in (placeOf), with that as its first part, or null for a
// path in none of them. A record never holds an absolute path.
function labelOf(file, { directory, kit, tree, repo }) {
  const place = placeOf(file);
  for (const [prefix, folder] of [['package', directory], ['kit', kit], ['project', tree], ['project', repo]]) {
    const root = placeOf(folder);
    if (within(root, place)) return `${prefix}/${slashed(path.relative(root, place)) || '.'}`;
  }
  return null;
}

// The part of a COPY source that names a folder or a file as written: what
// stands before its first part with a wildcard. null for a source with a
// variable, whose value cannot be told here.
function sourcePath(source) {
  if (source.includes('$')) return null;
  const parts = source.split('/');
  const wild = parts.findIndex((part) => /[*?[]/.test(part));
  return (wild < 0 ? parts : parts.slice(0, wild)).join('/');
}

// What the environment of one package declares, read without Docker:
// { builds, pinned, mounts, reasons }. builds are the images a run of it
// builds, [{ service, context, dockerfile, inline, remote, unresolved }]:
// those its Compose file gives, and its own environment/Dockerfile when its
// docker-compose.yaml gives main no build, which Harbor then builds from
// environment/. The Compose file of a package is its own
// environment/docker-compose.yaml and no other (packageCompose): it is the
// one file of the package Harbor hands Compose, and a file of the kit, or
// another YAML file beside it, reaches a run only through include or
// extends, which are reasons of their own. Harbor does not build that
// Dockerfile when task.toml names an image for main (docker_image) or the
// package's Compose file takes main's build away (!reset): main then runs
// the image named, which counts like any image a service does not build.
// Where task.toml cannot be read as TOML, or names for main something that
// is no text (taskContainers), main is taken to run an image that is not
// pinned. An image another service of the file builds is that build, and no
// image a service only names, unless the service that builds it or the one
// that runs it is told to pull the name whatever is there (pull_policy):
// what the registry holds under it is an image that is not pinned. pinned
// are the services that run an image named by digest; mounts the host
// paths handed to a container, [{ kind, service, target, outside, socket,
// project }], target null when a variable in it cannot be resolved, project
// saying whether it is a path of the project.
// reasons are the reason codes that can be told from the files alone.
//
// One of them is no_project_input: no build of the package takes a file of
// the project into its image, and no mount hands a container a path of it.
// The project is the folder ${GENESIS_EDD_REPO} names, its root included,
// without its .genesis folder: the package, the kit and the records there
// are no code a change edits. A build takes a file of the project when its
// context lies there and its Dockerfile copies from the context (COPY, ADD,
// a bind mount of RUN) a path that is there and lies in the project: a build
// from the project root whose Dockerfile copies nothing, or only files under
// .genesis, takes nothing. A mount is a bind mount, a config or a secret; an
// env file hands a container values and no file, so no program reaches a
// container through it, and it does not count. Where a path lies is told
// from where its files are (placeOf). An environment without project input
// is made of the same things whatever the code is, so the program reaches
// the test some other way, and what the images and the mounted files are
// says nothing of the code a run ran.
function declaredOf(item, { repo, tree, kit }) {
  const { directory } = item;
  const reasons = new Set();
  const given = packageCompose(repo, directory, tree);
  const composes = given ? [given] : [];
  const task = taskContainers(directory);
  // A name Harbor sets for this package is no host variable (taskContainers).
  const fromHost = (names) => names.some((name) => !task.sets.includes(name));
  const builds = [];
  const pinned = [];
  const mounts = [];
  // Where the package, the kit and the project are, and where a path is
  // (placeOf): inside is for a place in any of them, ofProject for one in
  // the project and not under its .genesis folder.
  const roots = [directory, kit, tree, repo].map(placeOf);
  const projects = [tree, repo].map((root) => ({ root: placeOf(root), genesis: placeOf(path.join(root, '.genesis')) }));
  const inside = (place) => roots.some((root) => within(root, place));
  const ofProject = (place) => projects.some(({ root, genesis }) => within(root, place) && !within(genesis, place)) && !roots.slice(0, 2).some((root) => within(root, place));
  // Whether a build takes a file of the project into its image.
  const takes = (build) => {
    if (build.remote || build.context === null || !ofProject(placeOf(build.context))) return false;
    let text = build.inline;
    // A Dockerfile that cannot be read cannot be built either: what it would
    // copy is not known, its build gives no image, and that is the reason.
    try { text ??= readFileSync(build.dockerfile, 'utf8'); } catch { return true; }
    return copySources(text).some((source) => {
      const named = sourcePath(source);
      if (named === null) return false;
      // A source is a path in the context, however it is written: /app is
      // app there, and one that leaves the context copies nothing.
      const file = path.resolve(build.context, `./${named}`);
      if (!within(build.context, file)) return false;
      try { lstatSync(file); } catch { return false; }
      return ofProject(placeOf(file));
    });
  };
  const mount = (kind, service, target) => {
    const place = target === null ? null : placeOf(target);
    const socket = target !== null && [target, place].some((file) => path.basename(file) === 'docker.sock');
    const outside = target !== null && !inside(place);
    if (target === null) reasons.add('compose_variable');
    if (socket) reasons.add('docker_socket');
    if (outside) reasons.add('mount_outside');
    mounts.push({ kind, service, target, outside, socket, project: place !== null && ofProject(place) });
  };
  for (const compose of composes) {
    if (compose.error || !compose.mapping) { reasons.add('compose_unreadable'); continue; }
    if (compose.include) reasons.add('compose_include');
    if (compose.extends) reasons.add('compose_extends');
    if (compose.profiles.length) reasons.add('compose_profiles');
    if (fromHost(compose.variables)) reasons.add('compose_variable');
    if (compose.sockets.length) reasons.add('docker_socket');
    // A volume bound to a host path, a volume made outside the file and the
    // volumes of a container it does not declare are filled from outside.
    if (compose.devices.length || compose.outside.length) reasons.add('mount_outside');
    for (const build of compose.builds) {
      if (build.options.length) reasons.add('build_options');
      if (build.unresolved) reasons.add('compose_variable');
      builds.push(build);
    }
    for (const entry of compose.entries) {
      // A build context is read by the build itself, and an additional one
      // is a build option, named above.
      if (['volume', 'config', 'secret'].includes(entry.kind)) mount(entry.kind, entry.service, entry.target);
    }
    for (const entry of compose.env_files) {
      mount('env_file', entry.service, entry.target);
      // Compose fills the variables an env file's values name from the
      // host, as it does in the Compose file itself.
      let text = null;
      try { text = entry.target !== null && inside(placeOf(entry.target)) && lstatSync(entry.target).isFile() ? readFileSync(entry.target, 'utf8') : null; } catch { /* named as unreadable below */ }
      if (text !== null && fromHost(hostVariablesOf(text, { literal: false, replaced: task.env }))) reasons.add('compose_variable');
    }
  }
  const own = path.join(directory, 'environment/Dockerfile');
  const mainBuilt = composes.some((compose) => compose.mainBuild);
  const mainReset = composes.some((compose) => compose.mainReset);
  const prebuilt = task.image;
  let ownDockerfile = false;
  try { ownDockerfile = lstatSync(own).isFile(); } catch { /* none */ }
  const ownBuilt = !mainBuilt && !mainReset && !prebuilt && !task.unread && ownDockerfile;
  if (ownBuilt) builds.push({ service: 'main', context: path.dirname(own), dockerfile: own, inline: null, options: [], remote: false, unresolved: false });
  const runs = (service, image) => {
    if (/@sha256:[0-9a-f]{64}$/.test(image)) pinned.push({ service, image });
    else reasons.add('image_unpinned');
  };
  if (prebuilt) runs('main', prebuilt);
  // What main runs is not known: task.toml cannot be read.
  if (task.unread) reasons.add('image_unpinned');
  if (task.verifier) reasons.add('verifier_environment');
  for (const compose of composes) {
    // The names of the images the services of the file build. Harbor builds
    // main from environment/Dockerfile whatever image the file names for
    // it: there the name is only a tag, of that build.
    const named = new Set([...compose.built, ...(ownBuilt ? compose.images.filter((entry) => entry.service === 'main' && !entry.volume) : [])].map((entry) => entry.image));
    for (const { service, image, volume } of compose.images) {
      if (service === 'main' && ownBuilt && !volume) continue;
      // An image another service of the file builds is that build, which
      // the identity holds already.
      if (named.has(image)) continue;
      // Harbor fills this name with the image task.toml names for main.
      runs(service, prebuilt && /^\$(?:PREBUILT_IMAGE_NAME|\{PREBUILT_IMAGE_NAME\})$/.test(image) ? prebuilt : image);
    }
    // A service told to ask the registry for its image whatever is there
    // (pull_policy) runs what the registry holds under the name of a build,
    // where it holds one: an image no build here gave. That is so for a
    // service that builds, for main as Harbor builds it, and for one that
    // runs the image another service builds.
    const builds = (service) => compose.builds.some((build) => build.service === service) || (service === 'main' && ownBuilt)
      || compose.images.some((entry) => entry.service === service && !entry.volume && named.has(entry.image));
    if (compose.pulled.some(builds)) reasons.add('image_unpinned');
  }
  if (!builds.length) reasons.add('no_build');
  // A remote context and one that cannot be resolved are no path, and
  // neither is a mount that cannot be resolved.
  if (!builds.some(takes) && !mounts.some((entry) => entry.kind !== 'env_file' && entry.project)) reasons.add('no_project_input');
  if (item.host?.length) reasons.add('host_env');
  if (sealedOf(directory).value !== true) reasons.add('not_sealed');
  if (isLive(item.dependencies)) reasons.add('live_dependency');
  if ((Array.isArray(item.checks) ? item.checks : []).some((check) => check?.kind === 'code_test')) reasons.add('code_test');
  return { builds, pinned, mounts, reasons };
}

// One build, made the way Harbor's own build then finds in Docker's cache:
// `docker build -q` prints the ID of the image and nothing else. Anything
// else it prints, an exit other than 0, a build that cannot be started and
// one that passes the timeout give no image: { image, failed }, failed
// saying which. An inline Dockerfile is the text Compose would hand the
// builder (composeOf). The variables Genesis sets for a run are set as for
// Harbor.
// BUILDX_NO_DEFAULT_ATTESTATIONS keeps BuildKit from adding its provenance
// record to the image: that record holds the time of the build, so with it
// the same files give another image ID on every build. The classic builder
// does not read the variable.
function buildImage(build, { tree, kit, timeout }) {
  if (build.remote) return { image: null, failed: 'remote_context' };
  if (build.unresolved || build.context === null || (build.inline === null && build.dockerfile === null)) return { image: null, failed: 'unresolved' };
  const inline = build.inline !== null;
  const result = spawnSync('docker', ['build', '-q', '-f', inline ? '-' : build.dockerfile, build.context], { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024,
    ...(inline ? { input: build.inline } : { stdio: ['ignore', 'pipe', 'pipe'] }), env: { ...process.env, GENESIS_EDD_REPO: tree, GENESIS_EDD_HARNESS: kit, BUILDX_NO_DEFAULT_ATTESTATIONS: '1' } });
  if (result.error) return { image: null, failed: result.error.code === 'ETIMEDOUT' ? 'timeout' : 'not_started' };
  if (result.status !== 0) return { image: null, failed: result.signal ? 'timeout' : `exit_${result.status}` };
  const image = String(result.stdout ?? '').trim();
  return IMAGE_ID.test(image) ? { image, failed: null } : { image: null, failed: 'no_image_id' };
}

// What a container sees under a host path mounted into it: every file by
// its content and its permission bits, and every folder, an empty one too.
// { digest, count (its files) }, or null when the path is missing or cannot
// be read, when it or anything in it is a symbolic link or no regular file,
// or when it holds too many files to read before every run.
function contentOf(target) {
  const lines = [];
  let count = 0;
  const walk = (file, relative) => {
    const stat = lstatSync(file);
    const mode = (stat.mode & 0o7777).toString(8);
    if (stat.isDirectory()) {
      if (relative) lines.push(`${relative}/\n${mode}`);
      for (const name of readdirSync(file).sort()) walk(path.join(file, name), relative ? `${relative}/${name}` : name);
      return;
    }
    if (!stat.isFile()) throw new Error('not a regular file');
    if (count >= MOUNT_FILES_LIMIT) throw new Error('too many files');
    count += 1;
    lines.push(`${relative}\n${mode}\n${digest(readFileSync(file))}`);
  };
  try { walk(target, ''); } catch { return null; }
  return { digest: digest(lines.join('\n')), count };
}

// The build identity of each of these packages, for a run that is about to
// execute them. Each item is a package as a run holds it: { id, directory,
// checks, dependencies, host }, host being the names of the host variables
// its task.toml asks for. options: tree, the folder ${GENESIS_EDD_REPO} names
// in this run (the project, or its start code rebuilt elsewhere); timeout,
// the minutes one build may take.
//
// Every distinct build, a context with a Dockerfile or an inline text, is
// shared by the packages that declare it; so is the reading of every
// mounted path. A build that gives no image is no error here: the package
// has no digest and the reason build_failed, and Harbor reports its own
// build failure when the package runs.
//
// A build that gives an image is made a second time, which Docker answers
// from its cache when the build is repeatable. When the second does not give
// the image of the first, the image is no identity of anything: the same
// files give another one on every build, as the classic builder does for an
// inline Dockerfile, or one outside its context, whose context has a
// .dockerignore and is copied whole. The image of the first build is listed
// with varies: true, and the package has no digest and the reason
// build_varies. A build that gives no image is made once.
//
// Returns { identities, seconds, builds, calls }: identities by package id,
// each { digest, images, files, decides, reasons, premise }; seconds the
// time all of it took; builds how many distinct builds there were, and
// calls how many times `docker build` ran for them. digest is null exactly
// when the reasons hold build_failed, build_varies, no_build or
// no_project_input: a build gave no image or not the same one twice, the
// package builds nothing, or its environment takes nothing from the
// project, so that what it is made of cannot follow the code. Its builds
// are made and listed all the same. decides says whether the identity may
// be used to conclude that a change cannot reach the package: only with no
// reason against it. Docker is called for builds only: nothing is tagged,
// listed or removed.
export function buildIdentities(repo, items, { tree = repo, kit = path.join(repo, '.genesis/edd/harness'), timeout = 30 } = {}) {
  const began = Date.now();
  const built = new Map();
  const read = new Map();
  let calls = 0;
  const real = (file) => { try { return realpathSync(file); } catch { return file; } };
  const imageOf = (build) => {
    const attempted = !build.remote && !build.unresolved && build.context !== null;
    const key = attempted ? JSON.stringify([real(build.context), build.inline === null ? real(build.dockerfile) : null, build.inline]) : null;
    if (key === null) return buildImage(build, {});
    if (!built.has(key)) {
      const options = { tree, kit, timeout: timeout * 60_000 };
      const first = buildImage(build, options);
      const again = first.image ? buildImage(build, options) : null;
      calls += again ? 2 : 1;
      built.set(key, { ...first, varies: Boolean(again) && again.image !== first.image });
    }
    return built.get(key);
  };
  const filesOf = (target) => {
    if (!read.has(target)) read.set(target, contentOf(target));
    return read.get(target);
  };
  const identities = {};
  for (const item of items) {
    const where = { directory: item.directory, kit, tree, repo };
    const { builds, pinned, mounts, reasons } = declaredOf(item, { repo, tree, kit });
    const images = builds.map((build) => {
      const { image, failed, varies } = imageOf(build);
      if (!image) reasons.add('build_failed');
      if (varies) reasons.add('build_varies');
      return { service: build.service, dockerfile: build.inline === null && build.dockerfile ? labelOf(build.dockerfile, where) : null,
        ...(build.inline !== null ? { inline: digest(build.inline) } : {}), context: build.context ? labelOf(build.context, where) : null, image,
        ...(failed ? { failed } : {}), ...(varies ? { varies: true } : {}) };
    });
    const files = mounts.map(({ kind, service, target, outside, socket }) => {
      // A path outside the project, the kit and the package is not read: it
      // is named by what it is, never by where it is.
      if (target === null || outside || socket) return { kind, service, path: null, count: null, digest: null, not_read: target === null ? 'compose_variable' : socket ? 'docker_socket' : 'mount_outside' };
      const content = filesOf(target);
      if (!content) reasons.add('mount_unreadable');
      return { kind, service, path: labelOf(target, where), count: content?.count ?? null, digest: content?.digest ?? null, ...(content ? {} : { not_read: 'mount_unreadable' }) };
    });
    const complete = images.length > 0 && images.every((entry) => entry.image && !entry.varies) && !reasons.has('no_project_input');
    const listed = IDENTITY_REASONS.filter((code) => reasons.has(code));
    identities[item.id] = {
      digest: complete ? digest(JSON.stringify({
        images: images.map((entry) => [entry.service, entry.image]).sort(),
        pinned: pinned.map((entry) => [entry.service, entry.image]).sort(),
        files: files.map((entry) => [entry.kind, entry.service, entry.path, entry.digest]).sort(),
      })) : null,
      images: [...images, ...pinned.map((entry) => ({ service: entry.service, dockerfile: null, context: null, image: entry.image, pinned: true }))],
      files, decides: listed.length === 0, reasons: listed, premise: IDENTITY_PREMISE,
    };
  }
  return { identities, seconds: Math.round((Date.now() - began) / 100) / 10, builds: built.size, calls };
}

// The build digest of each package of a set of identities, by package id.
export const buildDigests = (identities) => Object.fromEntries(Object.entries(identities ?? {}).map(([id, identity]) => [id, identity.digest]));

// What makes two build identities of one package differ, read from the
// parts both list: { images, the services whose image is another, and files,
// the host paths whose content, or whose place among what the containers are
// handed, is another }. A path that could not be named is told by its kind.
// null when one of the two does not list its parts, or when the parts are
// the same.
export function identityDifference(before, now) {
  const lists = [before?.images, before?.files, now?.images, now?.files];
  if (!lists.every(Array.isArray)) return null;
  const apart = (a, b, keyOf, nameOf) => {
    const keys = [a, b].map((entries) => new Set(entries.map((entry) => JSON.stringify(keyOf(entry)))));
    return [...new Set([...a.filter((entry) => !keys[1].has(JSON.stringify(keyOf(entry)))), ...b.filter((entry) => !keys[0].has(JSON.stringify(keyOf(entry))))].map(nameOf))].sort();
  };
  const images = apart(before.images, now.images, (entry) => [entry.service ?? null, entry.image ?? null], (entry) => String(entry.service));
  const files = apart(before.files, now.files, (entry) => [entry.kind ?? null, entry.service ?? null, entry.path ?? null, entry.digest ?? null], (entry) => entry.path ?? String(entry.kind));
  return images.length || files.length ? { images, files } : null;
}

// What a result says of each identity in short: whether it decides, and why not.
export const identityFacts = (identities) => Object.fromEntries(Object.entries(identities ?? {})
  .map(([id, identity]) => [id, { decides: identity.decides, reasons: identity.reasons }]));
