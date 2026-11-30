// Run tests of the build identity: the image of every build a package's
// environment declares, which a run builds before it starts, and the host
// files the environment mounts. What a run records of it, when it does not
// decide and why, what it costs, and the failures on the same build that
// loop status shows before an acceptance. Most projects here have the
// documented layout (readyProject's layout: 'project'), whose images are
// built from the project: a package that builds only its own Dockerfile
// takes nothing from the project and has no build identity.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IDENTITY_PREMISE, IDENTITY_REASONS, buildIdentities, identityDifference, wholeIdentity } from '../src/identity.js';
import { checkEval, packageIdentities, readRuns, sameCodeResults, showRun, startRun } from '../src/run.js';
import { acceptLoop, loopStatus } from '../src/loop.js';
import { workflowStatus } from '../src/workflow.js';
import {
  AFTER, APPROVAL, BEFORE, CHANGE, LIVE_DEPENDENCY, OWN_DOCKERFILE, commit, commitConfirmation, confirmChecks, editChecks, git, imageId, projectCompose, projectDockerfile, readRecord,
  readyProject, useFakeTools, writeExpectations,
} from './helpers/edd.js';
import { BROKEN, EXPECT, changeCode, fullRun, reviewRun, sameCodeAsRun } from './helpers/loop.js';
import { CONSENT, FAILURE, SUCCESS, refused, scratch, startLoop } from './helpers/run.js';

const IMAGE = /^sha256:[0-9a-f]{64}$/;
// The Dockerfile of a package of the documented layout: it copies app/.
const DOCKERFILE = projectDockerfile();
// The sealed docker-compose.yaml `eval new` writes, without its comment.
const SEALED = 'services:\n  main:\n    network_mode: none\n';
// A task.toml that leaves the network to the Compose file.
const TASK = '[environment]\nnetwork_mode = "public"\n';
const environmentOf = (root, id) => path.join(root, 'evals', id, 'environment');
const setCompose = (root, id, text) => writeFileSync(path.join(environmentOf(root, id), 'docker-compose.yaml'), text);
// The start entry of a run in the run index.
const startEntry = (runs, id) => readFileSync(path.join(runs, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  .find((entry) => entry.run_id === id && entry.event === 'start');
// The identity a package of the documented layout has: one image, built
// from the project root with the package's Dockerfile, nothing mounted, and
// nothing against it.
const plain = (digest, image) => ({ digest, images: [{ service: 'main', dockerfile: 'package/environment/Dockerfile', context: 'project/.', image }],
  files: [], decides: true, reasons: [], premise: IDENTITY_PREMISE });
// The identity of a package that builds only its own Dockerfile, in its own
// folder: the image is built and named, and nothing of it follows the code.
const alone = (image) => ({ digest: null, images: [{ service: 'main', dockerfile: 'package/environment/Dockerfile', context: 'package/environment', image }],
  files: [], decides: false, reasons: ['no_project_input'], premise: IDENTITY_PREMISE });
// The docker-compose.yaml of a package of the documented layout that can
// reach outside networks.
const openCompose = (id) => projectCompose(id).replace('    network_mode: none\n', '');
// Every string anywhere in a value.
const stringsIn = (value) => (typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [key, ...stringsIn(item)]) : []);
// Asserts that a record names no place on this machine: no absolute path,
// and none of the folders given.
function assertNoMachinePath(value, folders, where) {
  for (const text of stringsIn(value)) {
    assert.ok(!path.isAbsolute(text), `${where} holds the absolute path ${text}`);
    for (const folder of folders) assert.ok(!text.includes(folder), `${where} names ${folder}: ${text}`);
  }
}
// What a trial says of each package's identity: { id: reasons }.
const reasonsOf = (run) => Object.fromEntries(Object.entries(run.identity).map(([id, identity]) => {
  assert.equal(identity.decides, identity.reasons.length === 0, JSON.stringify(identity));
  return [id, identity.reasons];
}));

test('a run builds the image of every ready package before it starts and records the build identity in run.json, the run index and its result', (t) => {
  const { repo, root, runs, tools } = readyProject(t, { layout: 'project' });
  const builds = tools.dockerBuilds().length;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  // One build for each package, of its own Dockerfile with the project as
  // its context: `docker build -q` and nothing else.
  assert.deepEqual(tools.dockerBuilds().slice(builds).map((call) => call.argv), [FAILURE, SUCCESS].map((id) => ['build', '-q', '-f',
    path.join(environmentOf(root, id), 'Dockerfile'), repo]));
  assert.deepEqual(Object.keys(base.build_digest), [FAILURE, SUCCESS]);
  for (const digest of Object.values(base.build_digest)) assert.match(digest, IMAGE);
  assert.deepEqual(base.identity, { [FAILURE]: { decides: true, reasons: [] }, [SUCCESS]: { decides: true, reasons: [] } });

  const { run } = readRecord(base);
  assert.deepEqual(run.build_digest, base.build_digest);
  for (const id of [FAILURE, SUCCESS]) {
    const [{ image }] = run.build_identity[id].images;
    assert.match(image, IMAGE);
    assert.deepEqual(run.build_identity[id], plain(base.build_digest[id], image));
  }
  // The start entry of the run index keeps the digests, and the digests of
  // the package and of the code are what they were: the build identity is
  // beside them, not in them.
  const start = startEntry(runs, base.run_id);
  assert.deepEqual(start.build_digest, base.build_digest);
  assert.deepEqual([start.task_digest, start.run_digest], [run.task_digest, run.run_digest]);
  assert.deepEqual(showRun(repo, CHANGE, { run: base.run_id }).run.build_digest, base.build_digest);

  // A partial run builds and records every ready package, not only the one
  // it runs; its index entry still lists only that one.
  const partial = startRun(repo, CHANGE, { case: [FAILURE] });
  assert.deepEqual([partial.scope, partial.cases.map((item) => item.id)], ['partial', [FAILURE]]);
  assert.deepEqual(partial.build_digest, base.build_digest);
  assert.deepEqual(Object.keys(readRecord(partial).run.build_identity), [FAILURE, SUCCESS]);
  assert.deepEqual([startEntry(runs, partial.run_id).cases, Object.keys(startEntry(runs, partial.run_id).build_digest)], [[FAILURE], [FAILURE, SUCCESS]]);

  // A file the image does not copy changes the code and not the build
  // identity; a change to the application, which it copies, changes both.
  writeFileSync(path.join(repo, 'notes.txt'), 'Synthetic notes.\n');
  commit(repo, 'Add notes');
  const noted = startRun(repo, CHANGE);
  assert.notEqual(readRecord(noted).run.code_snapshot.digest, run.code_snapshot.digest);
  assert.deepEqual(noted.build_digest, base.build_digest);
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const head = startRun(repo, CHANGE);
  assert.equal(head.verdict, 'pass');
  for (const id of [FAILURE, SUCCESS]) assert.notEqual(head.build_digest[id], base.build_digest[id]);

  // Every result in the ledger carries the build identity its package had
  // in that run, and is still counted by code, package, agent and model.
  const spec = run.spec_snapshot.sha256;
  const ledger = sameCodeResults(repo, runs, spec);
  assert.ok(ledger.length >= 9, String(ledger.length));
  for (const entry of ledger) assert.equal(entry.build_digest, readRecord(path.join(runs, entry.run_id)).run.build_digest[entry.case]);
  // A run whose record is lost keeps it through the run index.
  rmSync(head.directory, { recursive: true });
  const lost = readRuns(runs).find((entry) => entry.run_id === head.run_id);
  assert.deepEqual([lost.lost, lost.build_digest], [true, head.build_digest]);
  const failed = sameCodeResults(repo, runs, spec).filter((entry) => entry.run_id === head.run_id);
  assert.deepEqual(failed.map((entry) => [entry.case, entry.check, entry.result, entry.build_digest]), [
    [FAILURE, 'c1', 'fail', head.build_digest[FAILURE]], [SUCCESS, 'c1', 'fail', head.build_digest[SUCCESS]], [SUCCESS, 'c2', 'fail', head.build_digest[SUCCESS]]]);

  // No record names a place on this machine.
  for (const record of [run.build_identity, readRecord(partial).run.build_identity, start.build_digest, base.identity]) {
    assertNoMachinePath(record, [repo, os.tmpdir(), tools.directory], 'the build identity');
  }
});

test('a package whose environment takes nothing from the project is built and recorded, and has no build digest: its image cannot follow the code', (t) => {
  // The synthetic packages as they are by default: each builds its own
  // environment/Dockerfile in its own folder, and mounts nothing.
  const { repo, root, runs, tools } = readyProject(t);
  const builds = tools.dockerBuilds().length;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  // The builds are made all the same: Harbor's own build finds their layers.
  assert.deepEqual(tools.dockerBuilds().slice(builds).map((call) => call.argv), [FAILURE, SUCCESS].map((id) => ['build', '-q', '-f',
    path.join(environmentOf(root, id), 'Dockerfile'), environmentOf(root, id)]));
  const none = { [FAILURE]: null, [SUCCESS]: null };
  const facts = { [FAILURE]: { decides: false, reasons: ['no_project_input'] }, [SUCCESS]: { decides: false, reasons: ['no_project_input'] } };
  assert.deepEqual([base.build_digest, base.identity], [none, facts]);
  const { run } = readRecord(base);
  assert.deepEqual(run.build_digest, none);
  for (const id of [FAILURE, SUCCESS]) {
    // What was built is named, with its image.
    const [{ image }] = run.build_identity[id].images;
    assert.match(image, IMAGE);
    assert.deepEqual(run.build_identity[id], alone(image));
  }
  assert.deepEqual(startEntry(runs, base.run_id).build_digest, none);

  // The application changes, and with it the results: the images are what
  // they were, which is why they say nothing of the code a run ran.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const head = startRun(repo, CHANGE);
  assert.deepEqual([head.verdict, head.build_digest, head.identity], ['pass', none, facts]);
  assert.notEqual(readRecord(head).run.code_snapshot.digest, run.code_snapshot.digest);
  assert.deepEqual(readRecord(head).run.build_identity, run.build_identity);
  // No result in the ledger carries a build digest.
  const ledger = sameCodeResults(repo, runs, run.spec_snapshot.sha256);
  assert.ok(ledger.length >= 6, String(ledger.length));
  assert.deepEqual([...new Set(ledger.map((entry) => entry.build_digest))], [null]);
  assertNoMachinePath([run.build_identity, base.identity], [repo, os.tmpdir(), tools.directory], 'the build identity');
});

test('packages that declare the same build share one build, and an inline Dockerfile is built from stdin', (t) => {
  const { repo, root, tools } = readyProject(t, { check: false });
  // The documented layout: the kit's Dockerfile, built from the project root.
  const kit = path.join(repo, '.genesis/edd/harness/environment');
  mkdirSync(kit, { recursive: true });
  writeFileSync(path.join(kit, 'Dockerfile'), 'FROM python:3.12-slim\nWORKDIR /app\nCOPY . .\n');
  writeFileSync(path.join(repo, '.dockerignore'), '**\n!app/\n.genesis\n');
  for (const id of [FAILURE, SUCCESS]) {
    rmSync(path.join(environmentOf(root, id), 'Dockerfile'));
    setCompose(root, id, `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile: \${GENESIS_EDD_HARNESS}/environment/Dockerfile\n`);
  }
  const before = tools.dockerBuilds().length;
  const shared = startRun(repo, CHANGE, { trial: true });
  assert.equal(shared.execution_status, 'completed', JSON.stringify(shared));
  assert.deepEqual(tools.dockerBuilds().slice(before).map((call) => call.argv), [['build', '-q', '-f', path.join(kit, 'Dockerfile'), repo]]);
  const identity = readRecord(shared).run.build_identity;
  for (const id of [FAILURE, SUCCESS]) {
    assert.deepEqual(identity[id].images.map(({ image, ...rest }) => rest), [{ service: 'main', dockerfile: 'kit/environment/Dockerfile', context: 'project/.' }]);
    assert.deepEqual(identity[id].reasons, []);
  }
  assert.equal(identity[FAILURE].images[0].image, identity[SUCCESS].images[0].image);
  assert.equal(shared.build_digest[FAILURE], shared.build_digest[SUCCESS]);

  // The same inline text in the same context is one build too; another text
  // is another build. Each is handed to Docker on stdin. The text copies
  // app/: a build that copied nothing would take nothing from the project.
  const inline = (text) => `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile_inline: ${JSON.stringify(`${text}COPY app/ /app/\n`)}\n`;
  setCompose(root, FAILURE, inline('FROM alpine:3.20\n'));
  setCompose(root, SUCCESS, inline('FROM alpine:3.20\n'));
  const again = tools.dockerBuilds().length;
  const same = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual(tools.dockerBuilds().slice(again).map((call) => call.argv), [['build', '-q', '-f', '-', repo]]);
  const [entry] = readRecord(same).run.build_identity[FAILURE].images;
  assert.deepEqual([entry.dockerfile, entry.context, IMAGE.test(entry.inline), IMAGE.test(entry.image)], [null, 'project/.', true, true]);
  assert.notEqual(same.build_digest[FAILURE], shared.build_digest[FAILURE]);
  setCompose(root, SUCCESS, inline('FROM alpine:3.21\n'));
  const third = tools.dockerBuilds().length;
  const differing = startRun(repo, CHANGE, { trial: true });
  assert.equal(tools.dockerBuilds().length, third + 2);
  assert.deepEqual([differing.build_digest[FAILURE] === same.build_digest[FAILURE], differing.build_digest[SUCCESS] === same.build_digest[SUCCESS]], [true, false]);
  assert.deepEqual(reasonsOf(differing), { [FAILURE]: [], [SUCCESS]: [] });
});

test('a build that fails is no error of the run: the package has no build digest and the reason build_failed, and the run goes on', (t) => {
  const { repo, tools } = readyProject(t, { layout: 'project' });
  tools.dockerImages({ [FAILURE]: 'fail' });
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([base.execution_status, base.is_baseline, base.baseline_mismatch], ['completed', true, []], JSON.stringify(base));
  assert.deepEqual(base.cases.map((item) => [item.id, item.execution.status]), [[FAILURE, 'completed'], [SUCCESS, 'completed']]);
  assert.equal(base.build_digest[FAILURE], null);
  assert.match(base.build_digest[SUCCESS], IMAGE);
  assert.deepEqual(base.identity, { [FAILURE]: { decides: false, reasons: ['build_failed'] }, [SUCCESS]: { decides: true, reasons: [] } });
  const identity = readRecord(base).run.build_identity[FAILURE];
  assert.deepEqual(identity.images, [{ service: 'main', dockerfile: 'package/environment/Dockerfile', context: 'project/.', image: null, failed: 'exit_1' }]);
  assert.deepEqual([identity.digest, identity.premise], [null, IDENTITY_PREMISE]);
  // With the build working again the package has its identity back.
  tools.dockerImages({});
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const head = startRun(repo, CHANGE);
  assert.equal(head.verdict, 'pass');
  assert.deepEqual(head.identity[FAILURE], { decides: true, reasons: [] });
});

test('an edit made while the images build, even one put back, shows as a change during the run', (t) => {
  const { repo, tools } = readyProject(t);
  const steady = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.deepEqual([steady.is_baseline, readRecord(steady).run.code_changed_during_run], [true, false]);
  // A Docker whose build writes app/results.json and puts its content back
  // before it answers, as an editor or another shell could meanwhile.
  const bin = path.join(scratch(t, 'genesis-edd-docker-'), 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
if [ "$1" = "build" ]; then
  cp "$GENESIS_EDD_REPO/app/results.json" "$GENESIS_EDD_REPO/app/results.kept"
  echo '{}' > "$GENESIS_EDD_REPO/app/results.json"
  cat "$GENESIS_EDD_REPO/app/results.kept" > "$GENESIS_EDD_REPO/app/results.json"
  rm "$GENESIS_EDD_REPO/app/results.kept"
fi
exec ${JSON.stringify(path.join(tools.directory, 'bin/docker'))} "$@"
`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = [bin, saved].join(path.delimiter);
  let moved;
  try { moved = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) }); } finally { process.env.PATH = saved; }
  const { run } = readRecord(moved);
  // The code is what it was, and the run still says it moved: it is no
  // baseline, and nothing may rest on the identity it recorded.
  assert.equal(run.code_snapshot.digest, readRecord(steady).run.code_snapshot.digest);
  assert.deepEqual([run.code_changed_during_run, moved.is_baseline, moved.execution_status], [true, false, 'completed']);
  assert.ok(moved.unverified_by.includes('code_changed_during_run'), JSON.stringify(moved.unverified_by));
});

test('a run that executes nothing builds nothing: an unavailable baseline, and a run refused before it starts', (t) => {
  const { repo, runs, tools } = readyProject(t, { tier: 'full' });
  const builds = tools.dockerBuilds().length;
  const none = startRun(repo, CHANGE, { baseline: true, unavailable: 'no_implementation' });
  assert.equal(none.execution_status, 'not_run');
  assert.ok(!('build_digest' in none) && !('identity' in none), JSON.stringify(Object.keys(none)));
  const { run } = readRecord(none);
  assert.ok(!('build_digest' in run) && !('build_identity' in run) && !('identity_seconds' in run.usage), JSON.stringify(run.usage));
  assert.ok(!('build_digest' in startEntry(runs, none.run_id)));
  // A package that does not exist, a trial with Docker down: each is refused
  // before any build.
  assert.throws(() => startRun(repo, CHANGE, { case: ['no-such-package'] }), /No package named/);
  tools.docker(false);
  assert.throws(() => startRun(repo, CHANGE, { trial: true }), refused('docker_unavailable'));
  tools.docker(true);
  assert.equal(tools.dockerBuilds().length, builds);
  // A run that executes builds; no Docker call tags, lists or removes an image.
  startRun(repo, CHANGE, { trial: true });
  assert.equal(tools.dockerBuilds().length, builds + 2);
  assert.ok(tools.dockerCalls().every((call) => call.argv[0] === 'build' && call.argv[1] === '-q'
    && !['image', 'images', 'rmi', 'tag', 'prune', 'system', 'compose', '-t', '--tag'].some((word) => call.argv.includes(word))), JSON.stringify(tools.dockerCalls()));
});

test('what a package\'s environment declares says when its build identity does not decide: one reason code for each', (t) => {
  const { repo, root, tools } = readyProject(t, { check: false, layout: 'project' });
  // The Compose file of each package as the project wrote it: main built
  // from the project. What a case adds goes after it.
  const [failure, success] = [FAILURE, SUCCESS].map(projectCompose);
  const trial = (options = {}) => {
    const run = startRun(repo, CHANGE, { trial: true, ...options });
    assert.equal(run.execution_status, 'completed', JSON.stringify(run));
    // Whatever the identity says, every package ran.
    assert.deepEqual(run.cases.map((item) => item.id), [FAILURE, SUCCESS]);
    return run;
  };
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: [], [SUCCESS]: [] });

  // A host variable anywhere in the file; a build with options the identity
  // does not read.
  setCompose(root, FAILURE, `${failure}    environment:\n      - SYNTHETIC=\${SYNTHETIC_HOST_VALUE}\n`);
  setCompose(root, SUCCESS, `${success}      args:\n        SYNTHETIC: "1"\n`);
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: ['compose_variable'], [SUCCESS]: ['build_options'] });
  // A literal dollar sign and the variables Genesis sets are no host variables.
  setCompose(root, FAILURE, `${failure}    environment:\n      - PRICE=$$5\n      - ROOT=\${GENESIS_EDD_REPO}\n`);
  // A service that runs an image by name; one pinned by digest decides.
  setCompose(root, SUCCESS, `${success}  store:\n    image: postgres:16\n    network_mode: none\n`);
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: [], [SUCCESS]: ['image_unpinned'] });
  setCompose(root, SUCCESS, `${success}  store:\n    image: postgres@sha256:${'a'.repeat(64)}\n    network_mode: none\n`);
  const pinned = trial();
  assert.deepEqual(reasonsOf(pinned), { [FAILURE]: [], [SUCCESS]: [] });
  assert.deepEqual(readRecord(pinned).run.build_identity[SUCCESS].images.at(-1),
    { service: 'store', dockerfile: null, context: null, image: `postgres@sha256:${'a'.repeat(64)}`, pinned: true });
  assert.notEqual(pinned.build_digest[SUCCESS], pinned.build_digest[FAILURE]);

  // A mount from outside the project; a service that extends another.
  setCompose(root, FAILURE, `${failure}    volumes:\n      - /etc/hosts:/etc/hosts:ro\n`);
  setCompose(root, SUCCESS, `${success}  other:\n    extends:\n      service: main\n    network_mode: none\n`);
  const outside = trial();
  assert.deepEqual(reasonsOf(outside), { [FAILURE]: ['mount_outside'], [SUCCESS]: ['compose_extends'] });
  // The path outside is named by what it is, never by where it is.
  assert.deepEqual(readRecord(outside).run.build_identity[FAILURE].files, [{ kind: 'volume', service: 'main', path: null, count: null, digest: null, not_read: 'mount_outside' }]);
  assert.match(outside.build_digest[FAILURE], IMAGE);

  // A package that can reach outside networks; a Compose file of the kit
  // that cannot be parsed counts for every package.
  setCompose(root, FAILURE, openCompose(FAILURE));
  setCompose(root, SUCCESS, success);
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: ['not_sealed'], [SUCCESS]: [] });
  setCompose(root, FAILURE, failure);
  const kit = path.join(repo, '.genesis/edd/harness/environment');
  mkdirSync(kit, { recursive: true });
  writeFileSync(path.join(kit, 'broken.yaml'), 'services: [\n');
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: ['compose_unreadable'], [SUCCESS]: ['compose_unreadable'] });
  rmSync(path.join(kit, 'broken.yaml'));

  // A host variable task.toml asks for. A package that builds its own
  // Dockerfile, in its own folder, takes nothing from the project: its
  // image is built and named, and it has no build digest.
  appendFileSync(path.join(root, 'evals', FAILURE, 'task.toml'), '\n[verifier.env]\nSYNTHETIC = "${SYNTHETIC_HOST_VALUE:-none}"\n');
  writeFileSync(path.join(environmentOf(root, SUCCESS), 'Dockerfile'), OWN_DOCKERFILE);
  setCompose(root, SUCCESS, SEALED);
  const own = trial();
  assert.deepEqual(reasonsOf(own), { [FAILURE]: ['host_env'], [SUCCESS]: ['no_project_input'] });
  const [built] = readRecord(own).run.build_identity[SUCCESS].images;
  assert.match(built.image, IMAGE);
  assert.deepEqual([own.build_digest[SUCCESS], readRecord(own).run.build_identity[SUCCESS]], [null, alone(built.image)]);
  // A package that builds nothing takes nothing from the project either.
  rmSync(path.join(environmentOf(root, SUCCESS), 'Dockerfile'));
  const unbuilt = trial();
  assert.deepEqual(reasonsOf(unbuilt), { [FAILURE]: ['host_env'], [SUCCESS]: ['no_build', 'no_project_input'] });
  assert.deepEqual([unbuilt.build_digest[SUCCESS], readRecord(unbuilt).run.build_identity[SUCCESS].images], [null, []]);
  // A live dependency, and a failed build beside the rest: every reason
  // that applies is listed, in one order.
  editChecks(repo, FAILURE, (declared) => { declared.dependencies = [LIVE_DEPENDENCY]; });
  tools.dockerImages({ [FAILURE]: 'fail' });
  const all = trial(APPROVAL);
  assert.deepEqual(reasonsOf(all), { [FAILURE]: ['build_failed', 'host_env', 'live_dependency'], [SUCCESS]: ['no_build', 'no_project_input'] });
  for (const reasons of Object.values(reasonsOf(all))) assert.deepEqual(reasons, IDENTITY_REASONS.filter((code) => reasons.includes(code)));
});

test('host files a mount hands a container are in the build digest by content: it changes with them and with nothing else', (t) => {
  const { repo, root, tools } = readyProject(t, { check: false, layout: 'project' });
  const trial = () => startRun(repo, CHANGE, { trial: true });
  // The whole run records no place on this machine either.
  const identityOf = (run) => {
    const identity = readRecord(run).run.build_identity;
    assertNoMachinePath(identity, [repo, os.tmpdir(), tools.directory], 'the build identity');
    return identity;
  };
  writeFileSync(path.join(environmentOf(root, SUCCESS), 'settings.json'), '{"mode":"synthetic"}\n');
  setCompose(root, SUCCESS, `${projectCompose(SUCCESS)}    volumes:\n      - \${GENESIS_EDD_REPO}/data:/data:ro\n    configs:\n      - settings\n    env_file:\n      - ./service.env\nconfigs:\n  settings:\n    file: ./settings.json\n`);
  // A mounted path that is not there cannot be read.
  const missing = trial();
  assert.deepEqual(reasonsOf(missing), { [FAILURE]: [], [SUCCESS]: ['mount_unreadable'] });
  assert.deepEqual(identityOf(missing)[SUCCESS].files.map((entry) => [entry.kind, entry.path, entry.count, entry.not_read ?? null]),
    [['volume', 'project/data', null, 'mount_unreadable'], ['config', 'package/environment/settings.json', 1, null], ['env_file', 'package/environment/service.env', null, 'mount_unreadable']]);

  mkdirSync(path.join(repo, 'data/nested'), { recursive: true });
  writeFileSync(path.join(repo, 'data/a.txt'), 'first\n');
  writeFileSync(path.join(repo, 'data/nested/b.txt'), 'second\n');
  writeFileSync(path.join(environmentOf(root, SUCCESS), 'service.env'), 'MODE=synthetic\n');
  const first = trial();
  assert.deepEqual(reasonsOf(first), { [FAILURE]: [], [SUCCESS]: [] });
  const files = identityOf(first)[SUCCESS].files;
  assert.deepEqual(files.map((entry) => [entry.kind, entry.service, entry.path, entry.count]),
    [['volume', 'main', 'project/data', 2], ['config', 'settings', 'package/environment/settings.json', 1], ['env_file', 'main', 'package/environment/service.env', 1]]);
  for (const entry of files) assert.match(entry.digest, IMAGE);
  // The image is the same as the other package's; the mounted files make
  // the difference.
  assert.equal(identityOf(first)[SUCCESS].images[0].image, identityOf(first)[FAILURE].images[0].image);
  assert.notEqual(first.build_digest[SUCCESS], first.build_digest[FAILURE]);

  // An unrelated file of the project changes the code and neither digest.
  writeFileSync(path.join(repo, 'notes.txt'), 'Synthetic notes.\n');
  const unrelated = trial();
  assert.notEqual(readRecord(unrelated).run.code_snapshot.digest, readRecord(first).run.code_snapshot.digest);
  assert.deepEqual(unrelated.build_digest, first.build_digest);
  // The content of a mounted file, a file added under the mount, the config
  // and the env file each change the digest of the package that mounts
  // them, and only that one. So do the mode of a mounted file and a folder
  // added under the mount, an empty one too: a bind mount shows the
  // container both, as an image that copied them would.
  let last = first;
  for (const change of [
    () => writeFileSync(path.join(repo, 'data/nested/b.txt'), 'second, changed\n'),
    () => writeFileSync(path.join(repo, 'data/c.txt'), ''),
    () => chmodSync(path.join(repo, 'data/a.txt'), 0o755),
    () => mkdirSync(path.join(repo, 'data/empty')),
    () => writeFileSync(path.join(environmentOf(root, SUCCESS), 'settings.json'), '{"mode":"other"}\n'),
    () => writeFileSync(path.join(environmentOf(root, SUCCESS), 'service.env'), 'MODE=other\n'),
  ]) {
    change();
    const next = trial();
    assert.equal(next.build_digest[FAILURE], first.build_digest[FAILURE]);
    assert.notEqual(next.build_digest[SUCCESS], last.build_digest[SUCCESS]);
    assert.deepEqual(reasonsOf(next), { [FAILURE]: [], [SUCCESS]: [] });
    last = next;
  }
  // The same content gives the same digest again.
  const steady = trial();
  assert.deepEqual(steady.build_digest, last.build_digest);

  // A symbolic link under a mounted path is not followed: the path counts
  // as unreadable, and the identity does not decide.
  symlinkSync(path.join(repo, 'notes.txt'), path.join(repo, 'data/link.txt'));
  assert.deepEqual(reasonsOf(trial()), { [FAILURE]: [], [SUCCESS]: ['mount_unreadable'] });
  rmSync(path.join(repo, 'data/link.txt'));
  // So does a path with more than 5,000 files; 5,000 are read.
  mkdirSync(path.join(repo, 'data/many'));
  for (let index = 0; index < 4997; index += 1) writeFileSync(path.join(repo, 'data/many', `f${index}`), '');
  // Folders are no files: the count is of the files alone.
  const full = trial();
  assert.deepEqual([reasonsOf(full)[SUCCESS], identityOf(full)[SUCCESS].files[0].count], [[], 5000]);
  writeFileSync(path.join(repo, 'data/many/one-more'), '');
  const over = trial();
  assert.deepEqual([reasonsOf(over)[SUCCESS], identityOf(over)[SUCCESS].files[0].count], [['mount_unreadable'], null]);
});

// A package folder of its own, outside any project's change: what
// buildIdentities reads of one, for what no run can show because `eval
// validate` refuses the package first. item(id, options) writes a package:
// compose is its docker-compose.yaml, null for none, or a function that is
// given the file of the documented layout (main built from the project root
// with the package's Dockerfile) and returns the text, which is how a case
// adds to that file; toml is its task.toml; dockerfile the text of its
// environment/Dockerfile, null for none; files are more files of its
// environment/.
function looseProject(t) {
  const tools = useFakeTools(t);
  const repo = realpathSync(scratch(t, 'genesis-edd-identity-'));
  const kit = path.join(repo, '.genesis/edd/harness');
  mkdirSync(path.join(kit, 'environment'), { recursive: true });
  mkdirSync(path.join(repo, 'app'));
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Synthetic handler.\n');
  const built = (id) => `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile: .genesis/edd/synthetic/evals/${id}/environment/Dockerfile\n`;
  const item = (id, { compose = (main) => main, dockerfile = DOCKERFILE, toml = TASK, files = {}, ...rest } = {}) => {
    const directory = path.join(repo, '.genesis/edd/synthetic/evals', id);
    mkdirSync(path.join(directory, 'environment'), { recursive: true });
    writeFileSync(path.join(directory, 'task.toml'), toml);
    if (compose !== null) writeFileSync(path.join(directory, 'environment/docker-compose.yaml'), typeof compose === 'function' ? compose(built(id)) : compose);
    if (dockerfile !== null) writeFileSync(path.join(directory, 'environment/Dockerfile'), dockerfile);
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(directory, 'environment', name), text);
    return { id, directory, checks: [], dependencies: [], host: [], ...rest };
  };
  const identityOf = (given, options) => buildIdentities(repo, [given], options).identities[given.id];
  return { repo, kit, tools, item, identityOf };
}
// What a case adds to the Compose file of the documented layout: under main
// (four spaces in), or under its build (six).
const adding = (text) => (main) => `${main}${text}`;

test('an environment that takes nothing from the project has no build identity: only a build that copies files of the project, or a mount of them, outside .genesis, counts', (t) => {
  const { repo, kit, tools, item, identityOf } = looseProject(t);
  const builds = tools.dockerBuilds().length;
  // A package with only its own environment/Dockerfile, built in its own
  // folder: the build is made and recorded, and that is all. Nothing in it
  // can follow the code, so it has no digest and does not decide.
  const own = identityOf(item('own', { compose: SEALED, dockerfile: OWN_DOCKERFILE }));
  assert.match(own.images[0].image, IMAGE);
  assert.deepEqual(own, alone(own.images[0].image));
  assert.equal(tools.dockerBuilds().length, builds + 1);
  // The image is the same whatever the project holds.
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Synthetic handler, changed.\n');
  assert.deepEqual(identityOf(item('own', { compose: SEALED, dockerfile: OWN_DOCKERFILE })), own);
  const facts = (identity) => [identity.reasons, identity.decides, identity.digest === null, identity.images.map((entry) => [entry.context, IMAGE.test(entry.image)])];

  // A build whose context is the kit, or any other folder under .genesis,
  // takes nothing from the project either: neither holds code a change edits.
  writeFileSync(path.join(kit, 'environment/Dockerfile'), OWN_DOCKERFILE);
  mkdirSync(path.join(repo, '.genesis/shared'));
  writeFileSync(path.join(repo, '.genesis/shared/Dockerfile'), OWN_DOCKERFILE);
  writeFileSync(path.join(repo, '.genesis/shared/notes.txt'), 'Synthetic notes.\n');
  const inKit = identityOf(item('kit-context', { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_HARNESS}/environment\n` }));
  assert.deepEqual(facts(inKit), [['no_project_input'], false, true, [['kit/environment', true]]]);
  const inGenesis = identityOf(item('genesis-context', { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}/.genesis/shared\n` }));
  assert.deepEqual(facts(inGenesis), [['no_project_input'], false, true, [['project/.genesis/shared', true]]]);
  // So does a mount from there: a config of the kit, a folder under
  // .genesis, a file of the package. They are read all the same.
  writeFileSync(path.join(kit, 'environment/simulator.py'), 'print("synthetic")\n');
  const mounted = identityOf(item('genesis-mounts', { dockerfile: OWN_DOCKERFILE, files: { 'service.env': 'MODE=synthetic\n' },
    compose: `${SEALED}    volumes:\n      - \${GENESIS_EDD_REPO}/.genesis/shared:/shared:ro\n    configs:\n      - simulator\n    env_file: ./service.env\nconfigs:\n  simulator:\n    file: \${GENESIS_EDD_HARNESS}/environment/simulator.py\n` }));
  assert.deepEqual(facts(mounted), [['no_project_input'], false, true, [['package/environment', true]]]);
  assert.deepEqual(mounted.files.map((entry) => [entry.kind, entry.path, entry.count, IMAGE.test(entry.digest)]),
    [['volume', 'project/.genesis/shared', 2, true], ['config', 'kit/environment/simulator.py', 1, true], ['env_file', 'package/environment/service.env', 1, true]]);
  // A mount from outside the project is no input of the project.
  assert.deepEqual(identityOf(item('outside-mount', { dockerfile: OWN_DOCKERFILE, compose: `${SEALED}    volumes:\n      - /etc/hosts:/etc/hosts:ro\n` })).reasons, ['no_project_input', 'mount_outside']);

  // A mount of a path of the project counts, whatever the image is built
  // from: a bind mount, a config, a secret.
  mkdirSync(path.join(repo, 'data'));
  writeFileSync(path.join(repo, 'data/a.txt'), 'first\n');
  writeFileSync(path.join(repo, 'settings.json'), '{"mode":"synthetic"}\n');
  writeFileSync(path.join(repo, 'service.env'), 'MODE=synthetic\n');
  const reads = (id, compose) => identityOf(item(id, { dockerfile: OWN_DOCKERFILE, compose: `${SEALED}${compose}` }));
  const volume = reads('project-volume', '    volumes:\n      - ${GENESIS_EDD_REPO}/data:/data:ro\n');
  assert.deepEqual([volume.reasons, volume.decides, IMAGE.test(volume.digest), volume.images[0].context, volume.files.map((entry) => [entry.kind, entry.path, entry.count])],
    [[], true, true, 'package/environment', [['volume', 'project/data', 1]]]);
  for (const [id, compose] of [
    ['project-config', '    configs:\n      - settings\nconfigs:\n  settings:\n    file: ${GENESIS_EDD_REPO}/settings.json\n'],
    ['project-secret', '    secrets:\n      - settings\nsecrets:\n  settings:\n    file: ${GENESIS_EDD_REPO}/settings.json\n'],
  ]) {
    const identity = reads(id, compose);
    assert.deepEqual([identity.reasons, identity.decides, IMAGE.test(identity.digest)], [[], true, true], id);
  }
  // An env file of the project does not: it hands a container values and
  // no file, so no program reaches a container through it. It is read and
  // recorded all the same.
  const envFile = reads('project-env-file', '    env_file: ${GENESIS_EDD_REPO}/service.env\n');
  assert.deepEqual([facts(envFile), envFile.files.map((entry) => [entry.kind, entry.path, entry.count, IMAGE.test(entry.digest)])],
    [[['no_project_input'], false, true, [['package/environment', true]]], [['env_file', 'project/service.env', 1, true]]]);
  // Its digest then follows the files it mounts.
  writeFileSync(path.join(repo, 'data/a.txt'), 'first, changed\n');
  const moved = reads('project-volume', '    volumes:\n      - ${GENESIS_EDD_REPO}/data:/data:ro\n');
  assert.deepEqual([moved.reasons, moved.images[0].image], [[], volume.images[0].image]);
  assert.notEqual(moved.digest, volume.digest);
  // A mounted path of the project that is not there is still one: the
  // package says where its files come from, and that they cannot be read.
  assert.deepEqual(reads('project-missing', '    volumes:\n      - ${GENESIS_EDD_REPO}/no-such-folder:/data:ro\n').reasons, ['mount_unreadable']);

  // A build from the project counts when its Dockerfile copies a file of
  // the project from its context: the root itself, or a folder of it. The
  // image then follows the files the Dockerfile copies.
  const root = identityOf(item('root-context'));
  assert.deepEqual(root, plain(root.digest, root.images[0].image));
  assert.match(root.digest, IMAGE);
  mkdirSync(path.join(repo, 'service'));
  writeFileSync(path.join(repo, 'service/Dockerfile'), 'FROM alpine:3.20\nCOPY . /srv/\n');
  const folder = () => identityOf(item('folder-context', { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}/service\n` }));
  const first = folder();
  assert.deepEqual([first.reasons, first.decides, first.images.map((entry) => [entry.dockerfile, entry.context])], [[], true, [['project/service/Dockerfile', 'project/service']]]);
  writeFileSync(path.join(repo, 'service/main.txt'), 'Synthetic service.\n');
  assert.notEqual(folder().digest, first.digest);
  // One build from the project is enough beside builds that take nothing.
  writeFileSync(path.join(kit, 'environment/shared.yaml'), 'services:\n  stand-in:\n    build:\n      context: .\n    network_mode: none\n');
  const both = identityOf(item('both'));
  assert.deepEqual([both.reasons, both.images.map((entry) => entry.context).sort()], [[], ['kit/environment', 'project/.']]);
  rmSync(path.join(kit, 'environment/shared.yaml'));
  // However the Dockerfile names what it copies: a pattern, the whole
  // context, a list, a path from the root of the context, a folder a RUN
  // binds.
  for (const [id, copy] of [
    ['copies-a-pattern', 'COPY app/*.txt /app/'],
    ['copies-everything', 'COPY --chown=1000:1000 . /srv/'],
    ['copies-by-a-list', 'COPY ["app", "/app/"]'],
    ['adds-from-the-root', 'ADD /app /app/'],
    ['binds-a-folder', 'RUN --mount=type=bind,source=app,target=/src cp -r /src /app'],
  ]) {
    const identity = identityOf(item(id, { dockerfile: `${OWN_DOCKERFILE}${copy}\n` }));
    assert.deepEqual([identity.reasons, identity.decides, IMAGE.test(identity.digest)], [[], true, true], id);
  }

  // A build from the project whose Dockerfile copies no file of it takes
  // nothing: the context alone is no input. So for a Dockerfile that copies
  // nothing at all, one that copies only a file of its own package, which
  // the context reaches under .genesis, one that copies from another stage
  // or from a URL, one whose source is not there, and one whose source a
  // variable names, which cannot be told here.
  const nothing = () => Object.fromEntries([
    ['copies-nothing', ''],
    ['copies-its-own', 'COPY .genesis/edd/synthetic/evals/copies-its-own/environment/entry.sh /entry.sh'],
    ['copies-a-stage', 'COPY --from=alpine:3.20 /etc/hostname /app/'],
    ['adds-a-url', 'ADD https://example.invalid/synthetic.tar /app/'],
    ['copies-what-is-not-there', 'COPY no-such-folder/ /app/'],
    ['copies-by-a-variable', 'ARG SOURCE=app\nCOPY ${SOURCE}/ /app/'],
  ].map(([id, copy]) => [id, identityOf(item(id, { dockerfile: `${OWN_DOCKERFILE}${copy ? `${copy}\n` : ''}`, files: { 'entry.sh': 'echo synthetic\n' } }))]));
  const taken = nothing();
  for (const [id, identity] of Object.entries(taken)) assert.deepEqual(facts(identity), [['no_project_input'], false, true, [['project/.', true]]], id);
  // Their images are what they are whatever the application holds.
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Synthetic handler, changed again.\n');
  assert.deepEqual(Object.values(nothing()).map((identity) => identity.images[0].image), Object.values(taken).map((identity) => identity.images[0].image));
  assert.notEqual(identityOf(item('root-context')).digest, root.digest);

  // On the start code rebuilt elsewhere, the project is that folder: what
  // ${GENESIS_EDD_REPO} names there counts, and it is named as the project.
  const tree = realpathSync(scratch(t, 'genesis-edd-tree-'));
  mkdirSync(path.join(tree, 'data'));
  writeFileSync(path.join(tree, 'data/a.txt'), 'first\n');
  const rebuilt = identityOf(item('project-volume', { dockerfile: OWN_DOCKERFILE, compose: `${SEALED}    volumes:\n      - \${GENESIS_EDD_REPO}/data:/data:ro\n` }), { tree });
  assert.deepEqual([rebuilt.reasons, rebuilt.files.map((entry) => entry.path), rebuilt.digest], [[], ['project/data'], volume.digest]);
  assertNoMachinePath([own, inKit, inGenesis, mounted, volume, envFile, root, first, both, rebuilt, ...Object.values(taken)], [repo, tree, os.tmpdir()], 'the build identity');

  // The digest is null exactly when a build gave no image, nothing is
  // built, or nothing comes from the project.
  for (const identity of [own, inKit, inGenesis, mounted, volume, envFile, moved, root, first, both, rebuilt, ...Object.values(taken),
    identityOf(item('unbuilt', { compose: SEALED, dockerfile: null })), identityOf(item('remote', { compose: `${SEALED}    build: https://example.invalid/synthetic.git\n` }))]) {
    assert.equal(identity.digest === null, identity.reasons.some((code) => ['build_failed', 'no_build', 'no_project_input'].includes(code)), JSON.stringify(identity));
  }
});

test('whether a path is one of the project is told from where its files are: a folder of the project that is a symbolic link to the kit, to .genesis or to a folder elsewhere holds nothing of it', (t) => {
  const { repo, kit, item, identityOf } = looseProject(t);
  const facts = (identity) => [identity.reasons, identity.decides, identity.digest === null];
  // Every Dockerfile here copies its whole context, and every mounted
  // folder holds a file: all that differs is where the files are.
  const COPIES_ALL = 'FROM alpine:3.20\nCOPY . /srv/\n';
  const beside = realpathSync(scratch(t, 'genesis-edd-beside-'));
  mkdirSync(path.join(repo, 'service'));
  mkdirSync(path.join(repo, '.genesis/shared'));
  for (const folder of [path.join(kit, 'environment'), path.join(repo, 'service'), path.join(repo, '.genesis/shared'), beside]) {
    writeFileSync(path.join(folder, 'Dockerfile'), COPIES_ALL);
    mkdirSync(path.join(folder, 'data'));
    writeFileSync(path.join(folder, 'data/a.txt'), 'first\n');
  }
  // Folders of the project that are links: to the kit's environment
  // folder, to a folder under .genesis, to a folder beside the project,
  // and to another folder of the project.
  symlinkSync(path.join(kit, 'environment'), path.join(repo, 'docker'));
  symlinkSync(path.join(repo, '.genesis/shared'), path.join(repo, 'shared'));
  symlinkSync(beside, path.join(repo, 'vendor'));
  symlinkSync('service', path.join(repo, 'current'));
  const built = (folder) => identityOf(item(`built-from-${folder}`, { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}/${folder}\n` }));
  const mounted = (folder) => identityOf(item(`mounts-${folder}`, { dockerfile: OWN_DOCKERFILE, compose: `${SEALED}    volumes:\n      - \${GENESIS_EDD_REPO}/${folder}/data:/data:ro\n` }));

  // A build whose context is such a link takes what the link leads to: no
  // file of the project, unless it leads into the project. A record names
  // the place the files are in, and none for a place outside.
  const builds = Object.fromEntries(['docker', 'shared', 'vendor', 'current'].map((folder) => [folder, built(folder)]));
  assert.deepEqual(Object.fromEntries(Object.entries(builds).map(([folder, identity]) => [folder, [...facts(identity), identity.images.map((entry) => [entry.dockerfile, entry.context])]])), {
    docker: [['no_project_input'], false, true, [['kit/environment/Dockerfile', 'kit/environment']]],
    shared: [['no_project_input'], false, true, [['project/.genesis/shared/Dockerfile', 'project/.genesis/shared']]],
    vendor: [['no_project_input'], false, true, [[null, null]]],
    current: [[], true, false, [['project/service/Dockerfile', 'project/service']]],
  });
  // The image of the last one follows the folder the link leads to, and
  // the others follow nothing of the project.
  writeFileSync(path.join(repo, 'service/main.txt'), 'Synthetic service.\n');
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Synthetic handler, changed.\n');
  assert.notEqual(built('current').digest, builds.current.digest);
  for (const folder of ['docker', 'shared', 'vendor']) assert.equal(built(folder).images[0].image, builds[folder].images[0].image, folder);

  // A mounted path under such a link is where the link leads: under
  // .genesis it is read and is no input of the project, outside the project
  // it is not read at all, and in the project it counts.
  const mounts = Object.fromEntries(['docker', 'shared', 'vendor', 'current'].map((folder) => [folder, mounted(folder)]));
  assert.deepEqual(Object.fromEntries(Object.entries(mounts).map(([folder, identity]) => [folder, [...facts(identity), identity.files.map((entry) => [entry.path, entry.count, entry.not_read ?? null])]])), {
    docker: [['no_project_input'], false, true, [['kit/environment/data', 1, null]]],
    shared: [['no_project_input'], false, true, [['project/.genesis/shared/data', 1, null]]],
    vendor: [['no_project_input', 'mount_outside'], false, true, [[null, null, 'mount_outside']]],
    current: [[], true, false, [['project/service/data', 1, null]]],
  });
  // A mounted path that is itself a link is not read, wherever it leads.
  assert.deepEqual(identityOf(item('mounts-a-link', { dockerfile: OWN_DOCKERFILE, compose: `${SEALED}    volumes:\n      - \${GENESIS_EDD_REPO}/current:/data:ro\n` })).reasons, ['mount_unreadable']);
  // Where the file system takes .GENESIS for .genesis, so does this: a
  // path written in other letters is the folder it opens.
  if (existsSync(path.join(repo, '.GENESIS'))) {
    const cased = identityOf(item('other-letters', { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}/.GENESIS/shared\n` }));
    assert.deepEqual([...facts(cased), cased.images.map((entry) => entry.context)], [['no_project_input'], false, true, ['project/.genesis/shared']]);
  }
  assertNoMachinePath([...Object.values(builds), ...Object.values(mounts)], [repo, beside, os.tmpdir()], 'the build identity');
});

test('the reasons a run cannot show, read from a package directly: include, an unreadable file, the Docker socket, unresolved paths, a code test', (t) => {
  const { repo, kit, tools, item, identityOf } = looseProject(t);
  const whole = identityOf(item('plain'));
  assert.deepEqual(whole, plain(whole.digest, whole.images[0].image));
  assert.match(whole.digest, IMAGE);
  const reasons = (id, compose, rest = {}) => identityOf(item(id, { compose, ...rest })).reasons;
  // Other Compose files are not read, for their networks either.
  assert.deepEqual(reasons('include', (main) => `include:\n  - other.yaml\n${main}`), ['compose_include', 'not_sealed']);
  assert.deepEqual(reasons('extends-file', adding('  other:\n    extends:\n      file: other.yaml\n      service: main\n    network_mode: none\n')), ['compose_extends']);
  // A file that cannot be parsed, or that is no mapping, is not sealed
  // either, and what it builds from cannot be read.
  assert.deepEqual(reasons('unparsed', 'services: [\n'), ['no_project_input', 'compose_unreadable', 'not_sealed']);
  assert.deepEqual(reasons('list', '- services\n'), ['no_project_input', 'compose_unreadable', 'not_sealed']);
  // The Docker socket is a mount from outside the project, and named apart.
  const socket = identityOf(item('socket', { compose: adding('    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n') }));
  assert.deepEqual([socket.reasons, socket.files], [['mount_outside', 'docker_socket'], [{ kind: 'volume', service: 'main', path: null, count: null, digest: null, not_read: 'docker_socket' }]]);
  // A named volume bound to a host path, a secret from a host variable, an
  // env file and a secret outside the project.
  assert.deepEqual(reasons('device', adding('    volumes:\n      - store:/data\nvolumes:\n  store:\n    driver_opts:\n      type: none\n      o: bind\n      device: /srv/synthetic\n')), ['mount_outside']);
  assert.deepEqual(reasons('secret-variable', adding('secrets:\n  token:\n    environment: SYNTHETIC_TOKEN\n')), ['compose_variable']);
  assert.deepEqual(reasons('env-outside', adding('    env_file: /etc/synthetic.env\n')), ['mount_outside']);
  assert.deepEqual(reasons('secret-outside', adding('secrets:\n  token:\n    file: ~/.synthetic-token\n')), ['mount_outside']);
  // A mount source, a config, a build context or a Dockerfile path with a
  // variable that cannot be resolved. A build that cannot be resolved is
  // not attempted, so it gives no image; a context that cannot be resolved
  // names no folder of the project.
  assert.deepEqual(reasons('mount-variable', adding('    volumes:\n      - ${SYNTHETIC_DIR}/data:/data\n')), ['compose_variable']);
  assert.deepEqual(reasons('config-variable', adding('configs:\n  settings:\n    file: ${SYNTHETIC_DIR}/settings.json\n')), ['compose_variable']);
  const builds = tools.dockerBuilds().length;
  const context = identityOf(item('context-variable', { compose: `${SEALED}    build:\n      context: \${SYNTHETIC_DIR}\n` }));
  assert.deepEqual([context.reasons, context.digest, context.images], [['build_failed', 'no_project_input', 'compose_variable'], null,
    [{ service: 'main', dockerfile: null, context: null, image: null, failed: 'unresolved' }]]);
  assert.deepEqual(reasons('dockerfile-variable', `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile: \${SYNTHETIC_FILE}\n`), ['build_failed', 'compose_variable']);
  // Nor is a build from a remote context, which holds no host path.
  const remote = identityOf(item('remote', { compose: `${SEALED}    build: https://example.invalid/synthetic.git\n` }));
  assert.deepEqual([remote.reasons, remote.images[0].failed], [['build_failed', 'no_project_input'], 'remote_context']);
  assert.equal(tools.dockerBuilds().length, builds);
  // A Dockerfile that is not there is attempted, and fails as Docker says.
  const absent = identityOf(item('absent', { compose: `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile: docker/Dockerfile.synthetic\n` }));
  assert.deepEqual([absent.reasons, absent.images[0].failed, absent.images[0].dockerfile], [['build_failed'], 'exit_1', 'project/docker/Dockerfile.synthetic']);
  // Other build options than the context and the Dockerfile.
  for (const option of ['target: final', 'additional_contexts:\n        extra: ./extra', 'secrets:\n        - token', 'network: host', 'cache_from:\n        - synthetic:cache']) {
    assert.deepEqual(reasons(`option-${option.split(':')[0]}`, adding(`      ${option}\n`)), ['build_options'], option);
  }
  // What the package says of itself beside its environment.
  assert.deepEqual(reasons('code-test', undefined, { checks: [{ id: 'c1', kind: 'verifier' }, { id: 'c2', kind: 'code_test' }] }), ['code_test']);
  assert.deepEqual(reasons('live', undefined, { dependencies: [LIVE_DEPENDENCY] }), ['live_dependency']);
  assert.deepEqual(reasons('host', undefined, { host: ['SYNTHETIC_HOST_VALUE'] }), ['host_env']);
  // With no Compose file, Harbor builds environment/Dockerfile in its own
  // folder and nothing seals the package; with no Dockerfile either,
  // nothing is built.
  assert.deepEqual(reasons('open', null), ['no_project_input', 'not_sealed']);
  assert.deepEqual(reasons('unbuilt', SEALED, { dockerfile: null }), ['no_build', 'no_project_input']);
  // A Compose file of the kit counts for the package: a build it declares
  // is built, and what it cannot say is a reason.
  writeFileSync(path.join(kit, 'environment/Dockerfile'), 'FROM alpine:3.20\nRUN true\n');
  writeFileSync(path.join(kit, 'environment/shared.yaml'), 'services:\n  stand-in:\n    build:\n      context: .\n    network_mode: none\n');
  const withKit = identityOf(item('with-kit'));
  assert.deepEqual(withKit.images.map((entry) => [entry.service, entry.dockerfile, entry.context]),
    [['main', 'package/environment/Dockerfile', 'project/.'], ['stand-in', 'kit/environment/Dockerfile', 'kit/environment']]);
  assert.deepEqual(withKit.reasons, []);
  assert.notEqual(withKit.digest, whole.digest);
  // Every reason code a build identity can give is known by name.
  assert.deepEqual(IDENTITY_REASONS, ['build_failed', 'no_build', 'no_project_input', 'compose_unreadable', 'compose_include', 'compose_extends', 'compose_variable', 'build_options',
    'image_unpinned', 'mount_outside', 'docker_socket', 'mount_unreadable', 'host_env', 'not_sealed', 'live_dependency', 'code_test']);
  assertNoMachinePath([socket, context, remote, absent, withKit], [repo, os.tmpdir()], 'the build identity');
});

test('what a container is handed from outside the images and the files read keeps the identity from deciding: a host variable by name, an env file that names one, a volume or an image from elsewhere', (t) => {
  const { item, identityOf } = looseProject(t);
  const whole = identityOf(item('plain'));
  const reasons = (id, compose, rest = {}) => {
    const identity = identityOf(item(id, { compose: adding(compose), ...rest }));
    assert.equal(identity.decides, identity.reasons.length === 0, JSON.stringify(identity));
    return identity.reasons;
  };
  // A name with no value takes the value the variable has on the host, as
  // NAME=${NAME} does, in a list and in a mapping.
  assert.deepEqual(reasons('passed-list', '    environment:\n      - SYNTHETIC_HOST_FLAG\n'), ['compose_variable']);
  assert.deepEqual(reasons('passed-mapping', '    environment:\n      SYNTHETIC_HOST_FLAG:\n'), ['compose_variable']);
  // A name with a value, and the variables Genesis sets handed on by name,
  // name no host variable.
  assert.deepEqual(reasons('valued', '    environment:\n      - MODE=synthetic\n      - GENESIS_EDD_REPO\n'), []);
  // A variable inside the braces of one Genesis sets is filled all the same.
  assert.deepEqual(reasons('nested', '    environment:\n      - TOKEN=${HOME:+${SYNTHETIC_HOST_TOKEN}}\n'), ['compose_variable']);
  assert.deepEqual(reasons('nested-bare', '    environment:\n      - TOKEN=${GENESIS_EDD_REPO:+$SYNTHETIC_HOST_TOKEN}\n'), ['compose_variable']);
  // Compose fills the variables in the values of an env file from the host
  // too: the file's bytes, which the digest covers, stay what they were.
  const envFile = identityOf(item('env-file', { compose: adding('    env_file: ./service.env\n'), files: { 'service.env': 'TOKEN=${SYNTHETIC_HOST_TOKEN}\n' } }));
  assert.deepEqual([envFile.reasons, envFile.files.map((entry) => [entry.kind, entry.path, entry.count])], [['compose_variable'], [['env_file', 'package/environment/service.env', 1]]]);
  assert.deepEqual(reasons('env-file-plain', '    env_file: ./service.env\n', { files: { 'service.env': 'MODE=synthetic\nROOT=${GENESIS_EDD_REPO}\n' } }), []);

  // A volume no run makes or removes, and the volumes of a container the
  // file does not declare, are filled from outside the package.
  assert.deepEqual(reasons('external', '    volumes:\n      - cache:/cache\nvolumes:\n  cache:\n    external: true\n'), ['mount_outside']);
  assert.deepEqual(reasons('volumes-from', '    volumes_from:\n      - container:synthetic-shared\n'), ['mount_outside']);
  assert.deepEqual(reasons('own-volume', '    volumes:\n      - cache:/cache\nvolumes:\n  cache: {}\n'), []);
  // An image mounted as a volume is an image the package does not build:
  // by a tag it can be another image tomorrow, by a digest it cannot.
  const imageVolume = (source) => `    volumes:\n      - type: image\n        source: ${source}\n        target: /data\n`;
  assert.deepEqual(reasons('image-volume', imageVolume('registry.invalid/synthetic/data:latest')), ['image_unpinned']);
  const pinnedVolume = identityOf(item('image-volume-pinned', { compose: adding(imageVolume(`registry.invalid/synthetic/data@sha256:${'b'.repeat(64)}`)) }));
  assert.deepEqual([pinnedVolume.reasons, pinnedVolume.images.at(-1)],
    [[], { service: 'main', dockerfile: null, context: null, image: `registry.invalid/synthetic/data@sha256:${'b'.repeat(64)}`, pinned: true }]);
  assert.notEqual(pinnedVolume.digest, whole.digest);
});

test('main runs the image task.toml names (docker_image), or the one its Compose file names once that takes its build away (!reset), not one built from environment/Dockerfile', (t) => {
  const { tools, item, identityOf } = looseProject(t);
  // Each package here has only its own environment/Dockerfile, which Harbor
  // builds for main when nothing else says what main runs. It takes nothing
  // from the project, which every identity below says too.
  const own = (id, options = {}) => identityOf(item(id, { compose: SEALED, dockerfile: OWN_DOCKERFILE, ...options }));
  const built = own('plain');
  assert.deepEqual(built, alone(built.images[0].image));
  // Harbor runs docker_image in place of a build: the Dockerfile beside it
  // is not what runs, so it is not built here either, and a tag does not
  // say which image it names.
  let builds = tools.dockerBuilds().length;
  const tagged = own('prebuilt', { toml: `${TASK}docker_image = "registry.invalid/synthetic/app:latest"\n` });
  assert.deepEqual([tagged.decides, tagged.reasons, tagged.digest, tagged.images], [false, ['no_build', 'no_project_input', 'image_unpinned'], null, []]);
  const pin = `registry.invalid/synthetic/app@sha256:${'c'.repeat(64)}`;
  const pinned = own('prebuilt-pinned', { toml: `${TASK}docker_image = "${pin}"\n` });
  assert.deepEqual([pinned.reasons, pinned.images], [['no_build', 'no_project_input'], [{ service: 'main', dockerfile: null, context: null, image: pin, pinned: true }]]);
  assert.equal(tools.dockerBuilds().length, builds);
  // Another table's key of that name is none of it: the Dockerfile is built.
  const other = own('other-table', { toml: `${TASK}\n[metadata]\ndocker_image = "synthetic:note"\n` });
  assert.deepEqual(other, alone(other.images[0].image));
  assert.equal(tools.dockerBuilds().length, builds + 1);

  // Harbor merges the package's Compose file over its own, which gives main
  // its build: !reset takes that build away, so main runs the image named.
  builds = tools.dockerBuilds().length;
  for (const [id, build] of [['reset-empty', '!reset'], ['reset-mapping', '!reset {}'], ['reset-null', '!reset null']]) {
    const reset = own(id, { compose: `${SEALED}    build: ${build}\n    image: registry.invalid/synthetic/app:latest\n` });
    assert.deepEqual([reset.reasons, reset.images], [['no_build', 'no_project_input', 'image_unpinned'], []], build);
  }
  assert.equal(tools.dockerBuilds().length, builds);
  // A reset the service merges from an anchor counts the same.
  const merged = own('reset-anchor', { compose: `x-unbuilt: &unbuilt\n  build: !reset\nservices:\n  main:\n    <<: *unbuilt\n    network_mode: none\n    image: registry.invalid/synthetic/app:latest\n` });
  assert.deepEqual(merged.reasons, ['no_build', 'no_project_input', 'image_unpinned']);
  // Without a reset, the image main names beside environment/Dockerfile is
  // only the tag of what Harbor builds from it.
  const named = own('named', { compose: `${SEALED}    image: synthetic-app:dev\n` });
  assert.deepEqual(named, alone(named.images[0].image));
  // Beside a build from the project the same holds: main is built from the
  // project, and the name is only its tag.
  const tag = identityOf(item('named-project', { compose: adding('    image: synthetic-app:dev\n') }));
  assert.deepEqual(tag, plain(tag.digest, tag.images[0].image));
});

test('a host variable task.toml asks for is a reason however its env table is written: under its own header, inline, or with dotted keys', (t) => {
  const { repo, item } = looseProject(t);
  // As a run reads a package: the names come from its task.toml.
  const reasons = (id, toml) => packageIdentities(repo, [item(id, { toml })]).identities[id].reasons;
  assert.deepEqual(reasons('none', TASK), []);
  assert.deepEqual(reasons('table', `${TASK}\n[verifier.env]\nSYNTHETIC = "\${SYNTHETIC_HOST_VALUE}"\n`), ['host_env']);
  assert.deepEqual(reasons('inline', `${TASK}\n[verifier]\nenv = { SYNTHETIC = "\${SYNTHETIC_HOST_VALUE}" }\n`), ['host_env']);
  assert.deepEqual(reasons('dotted', `${TASK}\n[verifier]\nenv.SYNTHETIC = "\${SYNTHETIC_HOST_VALUE}"\n`), ['host_env']);
  assert.deepEqual(reasons('environment-inline', `${TASK}env = { SYNTHETIC = "\${SYNTHETIC_HOST_VALUE:-none}" }\n`), ['host_env']);
  assert.deepEqual(reasons('top-dotted', `verifier.env.SYNTHETIC = "\${SYNTHETIC_HOST_VALUE}"\n${TASK}`), ['host_env']);
  // A value that goes on over more lines belongs to its key.
  assert.deepEqual(reasons('lines', `${TASK}\n[verifier]\nenv.SYNTHETIC = \"\"\"\nvalue \${SYNTHETIC_HOST_VALUE}\"\"\"\n`), ['host_env']);
  // Outside an env table the same text asks for nothing.
  assert.deepEqual(reasons('elsewhere', `${TASK}\n[metadata]\nnote = "\${SYNTHETIC_HOST_VALUE}"\n`), []);
});

test('a build that passes its timeout, prints no image ID or cannot be started gives no image, and the time all builds took is reported', (t) => {
  const { tools, item, identityOf, repo } = looseProject(t);
  const one = item('one');
  const two = item('two', { dockerfile: 'FROM alpine:3.21\n' });
  // Two packages, two builds, each waiting: the seconds are those of both.
  tools.dockerBuildWait(300);
  const timed = buildIdentities(repo, [one, two]);
  assert.deepEqual([timed.builds, Object.keys(timed.identities)], [2, ['one', 'two']]);
  assert.ok(timed.seconds >= 0.6, String(timed.seconds));
  // The timeout is the minutes one build may take.
  const late = identityOf(one, { timeout: 0.002 });
  assert.deepEqual([late.reasons, late.digest, late.images[0].failed], [['build_failed'], null, 'timeout']);
  tools.dockerBuildWait(0);
  // Docker gone between the probe and the build.
  tools.docker(false);
  assert.deepEqual(identityOf(one).images[0].failed, 'exit_1');
  tools.docker(true);
  const saved = process.env.PATH;
  process.env.PATH = path.join(repo, 'no-such-bin');
  try { assert.deepEqual(identityOf(one).images[0].failed, 'not_started'); } finally { process.env.PATH = saved; }
  // Anything but an image ID on stdout is no image.
  const bin = path.join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho "Successfully built"\n', { mode: 0o755 });
  process.env.PATH = [bin, saved].join(path.delimiter);
  try { assert.deepEqual([identityOf(one).images[0].failed, identityOf(one).digest], ['no_image_id', null]); } finally { process.env.PATH = saved; }
  assert.match(identityOf(one).digest, IMAGE);
});

test('a baseline on the rebuilt start code has the build identity of that code, not of the working directory', (t) => {
  // The images copy app/ from the project, which the change edits.
  const project = readyProject(t, { layout: 'project' });
  const { repo, tools } = project;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  startLoop(repo, CHANGE);
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const head = fullRun(repo);
  for (const id of [FAILURE, SUCCESS]) assert.notEqual(head.build_digest[id], base.build_digest[id]);
  // The working directory holds the change; the rebuilt start code gives
  // the image the baseline had. An image is made of what its context
  // holds, so it is the rebuilt folder that Docker was handed, and no
  // folder of the working directory.
  const before = tools.dockerBuilds().length;
  const again = startRun(repo, CHANGE, { baseline: true, atStart: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(again.is_baseline, true, JSON.stringify(again));
  assert.deepEqual(again.build_digest, base.build_digest);
  const contexts = tools.dockerBuilds().slice(before).map((call) => call.argv.at(-1));
  assert.equal(contexts.length, 2);
  for (const context of contexts) assert.ok(path.relative(repo, context).startsWith('..') && existsSync(path.join(context, 'app')) === false, `the build context ${context} is in the working directory, or is still there`);
  const { run } = readRecord(again);
  assert.equal(run.at_start, true);
  // The record names the same images, built from the project. The
  // Dockerfile is the package's as it is now, read where the build's
  // context has it: in the copy of the packages laid over the start code.
  const recorded = readRecord(base).run.build_identity;
  for (const id of [FAILURE, SUCCESS]) {
    const [{ dockerfile, ...image }] = run.build_identity[id].images;
    assert.equal(dockerfile, `project/.genesis/edd/${CHANGE}/evals/${id}/environment/Dockerfile`);
    assert.deepEqual({ ...run.build_identity[id], images: [{ dockerfile: 'package/environment/Dockerfile', ...image }] }, { ...recorded[id], images: [{ dockerfile: 'package/environment/Dockerfile', ...recorded[id].images[0] }] });
  }
  assertNoMachinePath(run.build_identity, [repo, os.tmpdir(), tools.directory], 'the build identity');

  // A package that builds from the project and mounts a folder of it: on
  // the start code, the build's context and the mounted files are those of
  // the rebuilt tree, which is what Docker is handed, whatever variables
  // the build could read.
  const directory = path.join(project.root, 'evals', SUCCESS);
  setCompose(project.root, SUCCESS, `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}\n      dockerfile_inline: "FROM alpine:3.20\\nCOPY app /app\\n"\n    volumes:\n      - \${GENESIS_EDD_REPO}/app:/mounted:ro\n`);
  const builds = tools.dockerBuilds().length;
  const trial = startRun(repo, CHANGE, { trial: true, atStart: true });
  assert.equal(trial.execution_status, 'completed', JSON.stringify(trial));
  const context = tools.dockerBuilds().slice(builds).map((call) => call.argv).find((argv) => argv[3] === '-').at(-1);
  assert.ok(context !== repo && path.relative(repo, context).startsWith('..'), `the build context ${context} is the working directory`);
  const atStart = readRecord(trial).run.build_identity[SUCCESS];
  // The image of that inline Dockerfile is the one the same text gives
  // with the start code, not with the code in the working directory.
  const inlineIn = (folder) => spawnSync('docker', ['build', '-q', '-f', '-', folder], { encoding: 'utf8', input: 'FROM alpine:3.20\nCOPY app /app\n' }).stdout.trim();
  assert.match(atStart.images[0].image, IMAGE);
  assert.notEqual(atStart.images[0].image, inlineIn(repo));
  assert.deepEqual([atStart.images.map((entry) => entry.context), atStart.files.map((entry) => [entry.path, entry.count])], [['project/.'], [['project/app', 1]]]);
  // The working directory holds a file the start code does not.
  const here = packageIdentities(repo, [{ id: SUCCESS, directory, checks: [], dependencies: [] }]).identities[SUCCESS];
  assert.deepEqual(here.files.map((entry) => [entry.path, entry.count]), [['project/app', 2]]);
  assert.notEqual(here.files[0].digest, atStart.files[0].digest);

  // An env file named by a path of its own into the project would come
  // from the working directory, which holds the change, as a mount written
  // that way would: the run on the start code is refused before anything
  // is built, so no record of the start code names a file of the change.
  writeFileSync(path.join(repo, 'service.env'), 'MODE=synthetic\n');
  const compose = `.genesis/edd/${CHANGE}/evals/${SUCCESS}/environment/docker-compose.yaml`;
  setCompose(project.root, SUCCESS, `${projectCompose(SUCCESS)}    env_file: ../../../../../../service.env\n`);
  const unbuilt = tools.dockerBuilds().length;
  assert.throws(() => startRun(repo, CHANGE, { trial: true, atStart: true }), (error) => {
    refused('working_tree_read')(error);
    assert.deepEqual(error.gaps[0].reads, [{ file: compose, path: '../../../../../../service.env' }]);
    return true;
  });
  assert.equal(tools.dockerBuilds().length, unbuilt);
  // Named through ${GENESIS_EDD_REPO} it is the start code's file, which
  // is not there: the start code never held it.
  setCompose(project.root, SUCCESS, `${projectCompose(SUCCESS)}    env_file: \${GENESIS_EDD_REPO}/service.env\n`);
  const through = startRun(repo, CHANGE, { trial: true, atStart: true });
  assert.deepEqual(readRecord(through).run.build_identity[SUCCESS].files.map((entry) => [entry.kind, entry.path, entry.not_read]), [['env_file', 'project/service.env', 'mount_unreadable']]);
});

test('the seconds the builds took are recorded and count in the run\'s minutes, which a loop\'s budget counts', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'example' });
  const base = startRun(repo, CHANGE, { baseline: true });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  startLoop(repo, CHANGE);
  const tenths = (value) => Math.round(value * 10) / 10;
  const wall = (run) => (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 60_000;
  const quick = readRecord(base).run;
  assert.equal(quick.usage.minutes, tenths(wall(quick) + quick.usage.identity_seconds / 60));
  // One build that takes more than three seconds, before the run's start.
  tools.dockerBuildWait(3200);
  changeCode(repo, { [FAILURE]: { c1: 'pass' } }, 'Stop the success notice when a submission fails');
  const head = fullRun(repo);
  tools.dockerBuildWait(0);
  const { run } = readRecord(head);
  assert.ok(run.usage.identity_seconds >= 3.2, JSON.stringify(run.usage));
  assert.equal(run.usage.minutes, tenths(wall(run) + run.usage.identity_seconds / 60));
  assert.ok(run.usage.minutes >= 0.1, JSON.stringify(run.usage));
  assert.deepEqual(head.usage, run.usage);
  // The loop's budget counts those minutes.
  const status = loopStatus(repo, CHANGE);
  assert.equal(status.loop.usage.minutes, run.usage.minutes);
  assert.equal(status.loop.used.run_minutes, run.usage.minutes);
});

test('a failure on the same build with other code is shown before an acceptance, for the same package, agent and model only, and stops nothing', (t) => {
  // The images copy lib/ and not app/, which the change edits: they stay
  // the same whatever the application holds, as for a project whose image
  // does not copy the code a change edits.
  const project = readyProject(t, { layout: 'project', copies: ['lib'], check: false });
  const { repo, root, tools } = project;
  const failing = (options = {}) => {
    const trial = startRun(repo, CHANGE, { trial: true, ...options });
    assert.deepEqual([trial.execution_status, trial.cases.find((item) => item.id === FAILURE).gating.fail], ['completed', 1], JSON.stringify(options));
    return trial;
  };
  // The same failure of an earlier version of the package, on these
  // images: its verifier changes after it, and no image with it. A changed
  // package is another package, and its failures are not shown.
  const earlier = failing();
  const verifier = path.join(root, 'evals', FAILURE, 'tests/test.sh');
  writeFileSync(verifier, `${readFileSync(verifier, 'utf8')}# Synthetic change of the verifier.\n`);
  commit(repo, 'Change the verifier');
  assert.equal(checkEval(repo, CHANGE).passed, true);
  project.confirmation = confirmChecks(project);
  commitConfirmation(repo);
  // The same failure with another agent and with a model, on these images:
  // other runs of the package than the loop's, which are not shown.
  for (const other of [{ agent: 'synthetic.other:Agent' }, { model: 'synthetic/m1' }]) failing(other);
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  const started = startLoop(repo, CHANGE);
  // Before any run of the loop there is nothing to compare.
  assert.deepEqual(loopStatus(repo, CHANGE).same_build_failures, []);
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.equal(run.verdict, 'pass');
  assert.deepEqual([run.build_digest, earlier.build_digest], [base.build_digest, base.build_digest]);
  assert.notEqual(readRecord(run).run.code_snapshot.digest, readRecord(base).run.code_snapshot.digest);

  // The baseline failed its check on these very images, on other code.
  const status = loopStatus(repo, CHANGE);
  const expected = [{ case: FAILURE, check: 'c1', run_id: base.run_id, started_at: readRecord(base).run.started_at, attempt: 1, files: ['app/handler.txt', 'app/results.json'] }];
  assert.deepEqual(status.same_build_failures, expected);
  assert.deepEqual(status.must_show.same_build_failures, expected);
  assert.ok(status.obligations.find((entry) => entry.kind === 'disclosure' && entry.before === 'acceptance').items.includes('same_build_failures'));
  // Workflow status passes it on with the rest of what the user is shown,
  // and builds nothing to do so.
  const builds = tools.dockerBuilds().length;
  assert.deepEqual(workflowStatus(repo, CHANGE).must_show.same_build_failures, expected);
  assert.equal(tools.dockerBuilds().length, builds);
  const warning = status.warnings.filter((entry) => entry.includes('build identity'));
  assert.deepEqual(warning, [`${FAILURE}/c1 failed on other code than ${run.run_id} ran, with the build identity its package has in that run (${base.run_id}): the same images and mounted files. A failure counts for the code it ran on, not for the code of ${run.run_id}; the user hears of it before they accept.`]);
  // It is no gate: the loop goes on in its tier, nothing is unstable, and
  // only the review is still missing.
  assert.deepEqual([status.phase, status.loop.tier, status.unstable, status.ended, status.stop], ['live', started.loop.tier, [], null, null]);
  assert.deepEqual(status.gates.accept.map((entry) => entry.code), ['review_missing']);
  assert.equal(status.gates.head_run, null);
  reviewRun(project, run.run_id);
  const accepted = acceptLoop(repo, CHANGE, { run: run.run_id, ...CONSENT });
  assert.equal(accepted.accepted.run_id, run.run_id);
  assert.equal(loopStatus(repo, CHANGE).phase, 'done');
  // A clone with the committed acceptance and no run records has the same
  // field, empty: it has no run to compare.
  commit(repo, 'Commit the acceptance');
  const clone = path.join(scratch(t, 'genesis-edd-clone-'), 'app');
  git(path.dirname(clone), ['clone', '-q', repo, clone]);
  const elsewhere = loopStatus(clone, CHANGE);
  assert.deepEqual([elsewhere.phase, elsewhere.loop.local_records, elsewhere.same_build_failures], ['done', false, []]);
  assert.equal(tools.dockerBuilds().length, builds);
});

test('no failure is shown as on the same build when the image, the code or the result differs', (t) => {
  // The image of the failed submission copies app/ and follows the
  // application; that of the successful one copies lib/ and stays what it
  // is while only app/ changes.
  const project = readyProject(t, { layout: 'project', copies: { [SUCCESS]: ['lib'] } });
  const { repo } = project;
  // With the image following the application, the baseline's failure was
  // on another build.
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  startLoop(repo, CHANGE);
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const first = fullRun(repo);
  assert.notEqual(first.build_digest[FAILURE], base.build_digest[FAILURE]);
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.same_build_failures, []);
  assert.ok(!('same_build_failures' in status.must_show), JSON.stringify(Object.keys(status.must_show)));
  assert.deepEqual(status.warnings.filter((entry) => entry.includes('build identity')), []);

  assert.equal(first.build_digest[SUCCESS], base.build_digest[SUCCESS]);
  // A failing run, then other code on the same image: the failure is shown
  // for the package whose image stayed, by attempt, and only there.
  changeCode(repo, { [FAILURE]: { c1: 'pass' }, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'Break the successful submission');
  const broken = fullRun(repo);
  assert.equal(broken.verdict, 'fail');
  // A failure of the latest run itself is no failure on other code.
  assert.deepEqual(loopStatus(repo, CHANGE).same_build_failures, []);
  changeCode(repo, AFTER, 'Mend the successful submission');
  const mended = fullRun(repo);
  assert.equal(mended.verdict, 'pass');
  assert.deepEqual(loopStatus(repo, CHANGE).same_build_failures.map((entry) => [entry.case, entry.check, entry.run_id, entry.files]),
    [[SUCCESS, 'c1', broken.run_id, ['app/handler.txt', 'app/results.json']]]);
  // Once the image changes, with a file it copies, that failure was on
  // another build.
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  changeCode(repo, AFTER, 'Tidy the handler');
  const tidied = fullRun(repo);
  assert.notEqual(tidied.build_digest[SUCCESS], mended.build_digest[SUCCESS]);
  assert.deepEqual(loopStatus(repo, CHANGE).same_build_failures, []);
});

test('a failure on the same build is not listed for a check the latest full run failed itself; one that run passed or left unknown is', (t) => {
  // Images that copy lib/ and stay the same while app/ changes.
  const project = readyProject(t, { layout: 'project', copies: ['lib'] });
  const { repo } = project;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  startLoop(repo, CHANGE);
  const listed = (status) => status.same_build_failures.map((entry) => [entry.case, entry.check, entry.run_id]);
  const said = (status) => status.warnings.filter((entry) => entry.includes('the same images and mounted files'));

  // Other code that still fails the check the baseline failed, on the same
  // images. The run shows that failure itself: the baseline's is the same
  // one, and is not listed as a second finding.
  changeCode(repo, BEFORE, 'Tidy the handler');
  const still = fullRun(repo);
  assert.deepEqual([still.verdict, still.build_digest, still.cases.find((item) => item.id === FAILURE).gating.fail], ['fail', base.build_digest, 1]);
  let status = loopStatus(repo, CHANGE);
  assert.deepEqual([listed(status), said(status)], [[], []]);
  assert.ok(!('same_build_failures' in (status.must_show ?? {})), JSON.stringify(status.must_show));

  // A full run that leaves that check without a result did not fail it:
  // both earlier failures on these images are listed.
  changeCode(repo, { [FAILURE]: {}, [SUCCESS]: { c1: 'pass', c2: 'pass' } }, 'Record nothing for the failed submission');
  const silent = fullRun(repo);
  assert.deepEqual([silent.verdict, silent.cases.find((item) => item.id === FAILURE).gating], ['unverified', { pass: 0, fail: 0, unknown: 1 }]);
  const earlier = [[FAILURE, 'c1', base.run_id], [FAILURE, 'c1', still.run_id]];
  assert.deepEqual(listed(loopStatus(repo, CHANGE)), earlier);

  // So are they once a full run passes it, and the warning and what the
  // user must be shown follow the list.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const passed = fullRun(repo);
  assert.equal(passed.verdict, 'pass');
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([listed(status), listed(status.must_show)], [earlier, earlier]);
  assert.deepEqual(said(status), [`${FAILURE}/c1 failed on other code than ${passed.run_id} ran, with the build identity its package has in that run (${base.run_id}, ${still.run_id}): the same images and mounted files. A failure counts for the code it ran on, not for the code of ${passed.run_id}; the user hears of it before they accept.`]);

  // A later full run that fails it again shows the failure itself, and
  // lists the failure of another check it passed.
  changeCode(repo, { [FAILURE]: { c1: 'fail' }, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'Break both submissions');
  const broken = fullRun(repo);
  assert.equal(broken.verdict, 'fail');
  assert.deepEqual(listed(loopStatus(repo, CHANGE)), []);
  changeCode(repo, BEFORE, 'Mend the successful submission only');
  const half = fullRun(repo);
  assert.equal(half.verdict, 'fail');
  assert.deepEqual(listed(loopStatus(repo, CHANGE)), [[SUCCESS, 'c1', broken.run_id]]);
});

test('no failure is shown as on the same build for a package whose build identity left a part of its environment unread', (t) => {
  const project = readyProject(t, { check: false });
  const { repo, root } = project;
  // Each package builds its own Dockerfile and mounts app/, the code the
  // change edits. app/ holds a symbolic link, so the mount cannot be read.
  symlinkSync('handler.txt', path.join(repo, 'app/current.txt'));
  for (const id of [FAILURE, SUCCESS]) setCompose(root, id, `${SEALED}    volumes:\n      - \${GENESIS_EDD_REPO}/app:/app:ro\n`);
  commit(repo, 'Mount the application');
  assert.equal(checkEval(repo, CHANGE).passed, true);
  project.confirmation = confirmChecks(project);
  commitConfirmation(repo);
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  // The package has a build digest, which leaves the mounted files out: it
  // is what it is whatever they hold, and the identity says what it lacks.
  const identity = readRecord(base).run.build_identity[FAILURE];
  assert.match(identity.digest, IMAGE);
  assert.deepEqual([identity.decides, identity.reasons, identity.files.map((entry) => [entry.path, entry.digest, entry.not_read])],
    [false, ['mount_unreadable'], [['project/app', null, 'mount_unreadable']]]);
  startLoop(repo, CHANGE);
  // The change edits files under app/: the containers are handed other
  // files than the baseline's were, under the same build digest.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.deepEqual([run.verdict, run.build_digest], ['pass', base.build_digest]);
  const status = loopStatus(repo, CHANGE);
  // The baseline's failure ran on other mounted files, which no digest read.
  assert.deepEqual([status.same_build_failures, status.warnings.filter((entry) => entry.includes('the same images and mounted files'))], [[], []]);
  assert.ok(!('same_build_failures' in (status.must_show ?? {})), JSON.stringify(status.must_show));

  // The reasons that say a part was not read, each alone beside a digest;
  // with any other reason the digest still names all there is. Without a
  // digest there is nothing to compare.
  const digest = imageId('synthetic');
  assert.deepEqual(IDENTITY_REASONS.filter((code) => !wholeIdentity({ digest, reasons: [code] })),
    ['compose_unreadable', 'compose_include', 'compose_extends', 'compose_variable', 'build_options', 'image_unpinned', 'mount_outside', 'docker_socket', 'mount_unreadable']);
  assert.deepEqual([wholeIdentity({ digest, reasons: [] }), wholeIdentity({ digest: null, reasons: [] }), wholeIdentity(undefined)], [true, false, false]);
});

test('a failure on the same build is said to count for the code it ran on, also when that is the code as it is now, and one a lost run counts as is marked lost', (t) => {
  // Images that copy lib/ and stay the same while app/ changes.
  const project = readyProject(t, { layout: 'project', copies: ['lib'] });
  const { repo } = project;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  startLoop(repo, CHANGE);
  // A full run in which the failed submission's check passes and the
  // successful one's fails, then a full run that passes, on the same images.
  changeCode(repo, BROKEN, 'Break the successful submission');
  const first = fullRun(repo);
  assert.deepEqual(first.cases.map((item) => [item.id, item.gating.pass, item.gating.fail]), [[FAILURE, 1, 0], [SUCCESS, 1, 1]]);
  changeCode(repo, AFTER, 'Mend the successful submission');
  const passed = fullRun(repo);
  assert.equal(passed.verdict, 'pass');
  const ofFirst = () => loopStatus(repo, CHANGE).same_build_failures.filter((entry) => entry.run_id === first.run_id).map(({ case: id, check, attempt, lost }) => [id, check, attempt, lost ?? false]);
  assert.deepEqual(ofFirst(), [[SUCCESS, 'c1', 1, false]]);

  // Other code again, and a run of one package that fails on it: a failure
  // of the code as it is now, which the warning must not talk away.
  changeCode(repo, BROKEN, 'Break the successful submission again');
  const failed = startRun(repo, CHANGE, { case: [SUCCESS] });
  assert.deepEqual([failed.verdict, failed.build_digest, sameCodeAsRun(repo, failed)], ['fail', passed.build_digest, true]);
  let status = loopStatus(repo, CHANGE);
  assert.ok(status.same_build_failures.some((entry) => entry.run_id === failed.run_id && entry.case === SUCCESS), JSON.stringify(status.same_build_failures));
  const said = status.warnings.filter((entry) => entry.includes('build identity') && entry.startsWith(`${SUCCESS}/c1`));
  assert.deepEqual(said, [`${SUCCESS}/c1 failed on other code than ${passed.run_id} ran, with the build identity its package has in that run (${first.run_id}, ${failed.run_id}): the same images and mounted files. A failure counts for the code it ran on, not for the code of ${passed.run_id}; the user hears of it before they accept.`]);
  assert.ok(status.warnings.every((entry) => !entry.includes('does not count against the code as it is now')));

  // The record of the first run goes: it now counts as a failure of every
  // gating check it was going to run, the one that passed there too. Each
  // such entry says the run is lost, and so does the warning, beside the
  // baseline's own failure of that check.
  rmSync(first.directory, { recursive: true });
  assert.deepEqual(ofFirst(), [[FAILURE, 'c1', null, true], [SUCCESS, 'c1', null, true], [SUCCESS, 'c2', null, true]]);
  status = loopStatus(repo, CHANGE);
  const lost = status.warnings.filter((entry) => entry.includes('build identity') && entry.startsWith(`${FAILURE}/c1`));
  assert.deepEqual(lost, [`${FAILURE}/c1 failed on other code than ${passed.run_id} ran, with the build identity its package has in that run (${base.run_id}, ${first.run_id}): the same images and mounted files. The record of ${first.run_id} is lost, so what it found cannot be read and it counts as a failure. A failure counts for the code it ran on, not for the code of ${passed.run_id}; the user hears of it before they accept.`]);
});

test('what makes two build identities of a package differ is told from the parts both list: the services whose image is another and the host paths that are others', () => {
  const image = (service, label) => ({ service, dockerfile: 'package/environment/Dockerfile', context: 'project/.', image: imageId(label) });
  const file = (pathOf, content, facts = {}) => ({ kind: 'bind', service: 'main', path: pathOf, count: 1, digest: `sha256:${content}`, ...facts });
  const before = { images: [image('main', 'one'), image('store', 'two')], files: [file('project/data', 'a'), file('kit/shared', 'b')] };
  // The same parts, in any order, differ in nothing.
  assert.equal(identityDifference(before, { images: [...before.images].reverse(), files: [...before.files].reverse() }), null);
  // Another image of one service, with the same host files.
  assert.deepEqual(identityDifference(before, { ...before, images: [image('main', 'one'), image('store', 'three')] }), { images: ['store'], files: [] });
  // Another host file with the same images, a path that is new, and one
  // that could not be named, which is told by its kind.
  assert.deepEqual(identityDifference(before, { ...before, files: [file('project/data', 'c'), file('kit/shared', 'b')] }), { images: [], files: ['project/data'] });
  assert.deepEqual(identityDifference(before, { images: [image('main', 'four'), image('store', 'two')], files: [...before.files, file('project/extra', 'd'), file(null, null, { kind: 'secret', not_read: 'mount_outside' })] }),
    { images: ['main'], files: ['project/extra', 'secret'] });
  // An identity that does not list its parts tells nothing.
  for (const other of [null, {}, { images: before.images }, { files: before.files }]) {
    assert.equal(identityDifference(other, before), null);
    assert.equal(identityDifference(before, other), null);
  }
});
