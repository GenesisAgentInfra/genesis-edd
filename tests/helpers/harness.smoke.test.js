import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readJSON } from '../../src/project.js';
import { checkEval, cleanupRun, runTools, startRun } from '../../src/run.js';
import { validateEval } from '../../src/eval.js';
import { acceptLoop, loopStatus, startLoop as startLoopBare } from '../../src/loop.js';
import { readDecisions } from '../../src/records.js';
import {
  AFTER, AGENT, BEFORE, CHANGE, CONSENT, FAKE_HARBOR, FAKE_HARBOR_VERSION, OWN_DOCKERFILE, PACKAGES, REF, USER, assertGapShape, cli, commit, imageId, projectCompose, projectDockerfile, readRecord,
  readyProject, setResults, startLoop, writeExpectations,
} from './edd.js';
import {
  BROKEN, FAILURE, SUCCESS, assertEnded, assertFinalDue, assertStopBudget, blockedWith, changeCode, finalsLoop, fullRun, inLoop, newProjectLoop, passingScreen,
  reviewRun, withBaseline,
} from './loop.js';

test('the harness builds a ready project that a baseline and a head run compare check by check', (t) => {
  const { repo, tools, packages, check, confirmation, runs } = readyProject(t);
  assert.deepEqual(packages, PACKAGES);
  assert.equal(check.passed, true);
  assert.deepEqual(check.cases.map((item) => item.case), Object.keys(PACKAGES));
  assert.deepEqual(validateEval(repo, CHANGE).cases.map((item) => item.integration.state), ['ready', 'ready']);
  // eval check ran every fixture with the fixture agent and the application root:
  // pass, fail and unknown, and a reviewer's counterexample for each of the three lines.
  const fixtures = tools.runs().filter((call) => call.argv.includes('genesis_fixture:FixtureAgent'));
  assert.equal(fixtures.length, 9);
  assert.ok(fixtures.every((call) => call.env.GENESIS_EDD_REPO === repo && call.env.GENESIS_EDD_FIXTURE.endsWith('.sh')));
  // And the empty-run probe of each package, with Harbor's nop agent, under
  // which the fake verifier finds no evidence.
  const probes = tools.runs().filter((call) => call.argv[call.argv.indexOf('-a') + 1] === 'nop');
  assert.deepEqual(probes.map((call) => path.basename(call.argv[call.argv.indexOf('-p') + 1])), Object.keys(PACKAGES));
  assert.ok(probes.every((call) => call.env.GENESIS_EDD_REPO === repo && call.env.GENESIS_EDD_FIXTURE === undefined));
  // Sealed packages without a live dependency or a model: the user confirmed
  // the light tier the CLI proposed, as the user's decision.
  const plan = confirmation.confirmation.run_plan;
  assert.deepEqual([plan.tier, plan.tier_by, plan.attempts, plan.agent, plan.model], ['light', 'proposal', null, AGENT, null]);
  assert.deepEqual([confirmation.confirmation.confirmed.by, confirmation.confirmation.confirmed.ref], [USER, REF]);

  const expect = writeExpectations(repo, { 'submit-failure-s1/c1': 'fail', 'submit-success-s1/c1': 'pass', 'submit-success-s1/c2': 'pass' });
  const base = startRun(repo, CHANGE, { baseline: true, expect });
  assert.equal(base.execution_status, 'completed', JSON.stringify(base));
  assert.equal(base.is_baseline, true);
  assert.deepEqual(base.baseline_mismatch, []);
  assert.equal(readRecord(base).run.environment_ref.harbor, FAKE_HARBOR_VERSION);
  assert.equal(readRecord(base).compare, null);
  assert.deepEqual(readJSON(path.join(base.directory, 'submit-failure-s1/check-results.json')).results.map((entry) => entry.result), ['fail']);

  setResults(repo, AFTER);
  commit(repo, 'Stop the success notice when a submission fails');
  const head = startRun(repo, CHANGE);
  assert.equal(head.execution_status, 'completed', JSON.stringify(head));
  assert.equal(head.baseline, base.run_id);
  assert.equal(head.verdict, 'pass');
  // Outside a loop a pass is no acceptance.
  assert.equal(head.in_loop, false);
  assert.equal(typeof head.not_acceptance, 'string');
  assert.ok(existsSync(path.join(runs, head.run_id, 'compare.json')));
  const { compare } = readRecord(head);
  assert.deepEqual(compare.results.map(({ case: id, check: entry, before, after, verdict }) => [id, entry, before, after, verdict]), [
    ['submit-failure-s1', 'c1', 'fail', 'pass', 'holds'],
    ['submit-success-s1', 'c1', 'pass', 'pass', 'holds'],
    ['submit-success-s1', 'c2', 'pass', 'pass', 'holds'],
  ]);
  const last = tools.runs().at(-1);
  assert.equal(last.argv[last.argv.indexOf('-a') + 1], AGENT);
  assert.equal(last.env.GENESIS_EDD_REPO, repo);

  // Breaking the code again is a violation, and the CLI exits 0 for a business
  // failure. Progress is off in tests until the test turns it on; then it goes
  // to stderr, one line per package, and stdout stays JSON.
  setResults(repo, BEFORE);
  tools.progress(true);
  const again = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.json.verdict, 'fail');
  assert.equal(again.json.compare.violated, 1);
  assert.match(again.stderr, new RegExp(`^genesis-edd: run ${again.json.run_id} \\(head\\): ${FAILURE} started`, 'm'));
  tools.progress(false);
});

test('the fake tools can report Docker down, Harbor missing and Harbor errors, and the fake Docker removes only a run\'s compose objects', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'example', results: { 'submit-failure-s1': 'error' } });
  tools.docker(false);
  assert.deepEqual(runTools().gaps.map((gap) => gap.code), ['docker_unavailable']);
  assert.throws(() => startRun(repo, CHANGE, { baseline: true }), (error) => error.gaps.some((gap) => gap.code === 'docker_unavailable'));
  tools.docker(true);
  tools.harbor(false);
  assert.deepEqual(runTools().gaps.map((gap) => gap.code), ['harbor_missing']);
  tools.harbor(true);
  const base = startRun(repo, CHANGE, { baseline: true });
  assert.equal(base.execution_status, 'error');
  assert.match(base.cases[0].execution.reason, /0 of 1 trial results \(exit 1\)/);
  setResults(repo, { 'submit-failure-s1': 'exception' });
  const retry = startRun(repo, CHANGE, { baseline: true });
  assert.equal(retry.execution_status, 'error');
  assert.match(retry.cases[0].execution.reason, /^RuntimeError: /);

  // The trial of the retry ran in compose project trial-1__env; another
  // project's objects stay.
  tools.dockerObjects({ containers: [{ id: 'c-run', project: 'trial-1__env' }, { id: 'c-other', project: 'someone-else' }],
    networks: [{ id: 'n-run', project: 'trial-1__env' }], volumes: [{ id: 'v-other', project: 'someone-else' }] });
  const cleaned = cleanupRun(repo, CHANGE, { run: retry.run_id });
  assert.deepEqual([cleaned.projects, cleaned.removed, cleaned.errors], [['trial-1__env'], { containers: ['c-run'], networks: ['n-run'], volumes: [] }, []]);
  assert.deepEqual(tools.dockerObjects(), { containers: [{ id: 'c-other', project: 'someone-else' }], networks: [], volumes: [{ id: 'v-other', project: 'someone-else' }] });
  assert.ok(tools.dockerCalls().some((call) => call.argv.join(' ') === 'rm -f c-run'), JSON.stringify(tools.dockerCalls()));
  tools.docker(false);
  assert.throws(() => cleanupRun(repo, CHANGE, { run: retry.run_id }), (error) => error.gaps.some((gap) => gap.code === 'docker_unavailable'));
});

test('the fake Docker reports the CPUs a test gives it, and the fake Harbor waits when asked and says which calls ran at the same time', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'example' });
  assert.equal(runTools().cpus, 1);
  tools.dockerCpus(6);
  assert.equal(runTools().cpus, 6);
  tools.dockerCpus(null);
  assert.deepEqual([runTools().cpus, runTools().docker], [null, true]);
  setResults(repo, { [FAILURE]: { c1: 'pass', $wait_ms: 120 } });
  const trial = startRun(repo, CHANGE, { trial: true });
  const call = tools.runs().at(-1);
  assert.ok(call.finished_ms - call.started_ms >= 120, JSON.stringify([call.started_ms, call.finished_ms]));
  // Harbor is handed a Compose file of its own beside the package's.
  assert.equal(call.argv[call.argv.indexOf('--extra-docker-compose') + 1], path.join(trial.directory, FAILURE, 'stop-grace.compose.yaml'));
  // Calls made one after another ran beside none.
  assert.deepEqual(call.beside, []);
  // Every call says where it was started, and whether a .env.local was
  // there for the real Harbor to load: here the folder of the call, which
  // holds none.
  assert.deepEqual([call.cwd, call.env_local], [path.join(trial.directory, FAILURE), false]);
  // Started by hand in a folder that holds one, it says so.
  writeFileSync(path.join(tools.directory, '.env.local'), 'NAME=value\n');
  const before = tools.calls().length;
  assert.equal(spawnSync(process.execPath, [FAKE_HARBOR, '--version'], { cwd: tools.directory, encoding: 'utf8' }).status, 0);
  assert.deepEqual(tools.calls().slice(before).map((entry) => [entry.argv, path.basename(entry.cwd), entry.env_local]), [[['--version'], path.basename(tools.directory), true]]);
});

test('the fake Docker answers a build with an image ID that follows the Dockerfile and the files it copies from its context, or with what a test gives it', (t) => {
  const { repo, tools, root } = readyProject(t);
  const environment = (id) => path.join(root, 'evals', id, 'environment');
  // A build of a package's Dockerfile, or of the text given on stdin, with
  // the package's own environment/ as its context unless context says so.
  const build = (id, { input, context = environment(id), from } = {}) => spawnSync('docker', ['build', '-q', '-f', input === undefined ? path.join(environment(id), 'Dockerfile') : '-', context],
    { encoding: 'utf8', input, env: { ...process.env, ...(from ? { GENESIS_EDD_REPO: from } : {}) } });
  const idOf = (result) => { assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  const first = idOf(build(FAILURE));
  assert.match(first, /^sha256:[0-9a-f]{64}$/);
  // The same Dockerfile text gives the same image, whatever folder it is in:
  // another package, or a copy of the project.
  assert.equal(idOf(build(SUCCESS)), first);
  const other = readyProject(t);
  assert.notEqual(other.repo, repo);
  const elsewhere = path.join(other.root, 'evals', FAILURE, 'environment');
  assert.equal(idOf(spawnSync('docker', ['build', '-q', '-f', path.join(elsewhere, 'Dockerfile'), elsewhere], { encoding: 'utf8' })), first);
  // The Dockerfile on stdin is read the same way.
  assert.equal(idOf(build(FAILURE, { input: OWN_DOCKERFILE })), first);
  assert.notEqual(idOf(build(FAILURE, { input: 'FROM alpine:3.20\nWORKDIR /srv\n' })), first);

  // A build is made of its Dockerfile and of what that copies from its
  // context, and of nothing else. The synthetic packages copy nothing, so
  // their image stays what it is whatever the application holds, wherever
  // the context is and whatever the caller's variables say.
  const copying = (text, context = repo) => idOf(build(FAILURE, { input: text, context }));
  const plain = copying(OWN_DOCKERFILE);
  assert.equal(plain, first);
  const app = projectDockerfile();
  assert.equal(app, `${OWN_DOCKERFILE}COPY app/ /app/\n`);
  const copied = copying(app);
  assert.notEqual(copied, plain);
  // No absolute path is in it: a copy of the project gives the same image.
  assert.equal(copying(app, other.repo), copied);
  // A file the Dockerfile does not copy is no part of the image; one it
  // copies is. GENESIS_EDD_REPO is not read.
  writeFileSync(path.join(repo, 'notes.txt'), 'Synthetic notes.\n');
  assert.equal(copying(app), copied);
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Synthetic handler.\n');
  const changed = copying(app);
  assert.notEqual(changed, copied);
  assert.deepEqual([copying(OWN_DOCKERFILE), idOf(build(FAILURE)), idOf(build(FAILURE, { from: repo })), idOf(build(FAILURE, { from: other.repo }))], [plain, first, first, first]);
  assert.equal(idOf(build(FAILURE, { input: app, context: repo, from: other.repo })), changed);
  // A file's name and place count, not only what it holds; its permission
  // bits do not.
  renameSync(path.join(repo, 'app/handler.txt'), path.join(repo, 'app/handler-moved.txt'));
  assert.notEqual(copying(app), changed);
  renameSync(path.join(repo, 'app/handler-moved.txt'), path.join(repo, 'app/handler.txt'));
  chmodSync(path.join(repo, 'app/handler.txt'), 0o755);
  assert.equal(copying(app), changed);
  // One file as a source, ADD, the JSON form, a line carried on with a
  // backslash and flags: each reads the sources it names, and a flag is no
  // source. The text differs each time, so each is compared with itself
  // before and after a change to the file it copies or does not copy.
  const follows = (text, file) => {
    const before = copying(text);
    const kept = readFileSync(path.join(repo, file));
    writeFileSync(path.join(repo, file), `${kept}changed\n`);
    const after = copying(text);
    writeFileSync(path.join(repo, file), kept);
    assert.equal(copying(text), before, text);
    return after !== before;
  };
  for (const text of ['FROM alpine:3.20\nCOPY app/handler.txt /app/\n', 'FROM alpine:3.20\nADD app /app\n', 'FROM alpine:3.20\nCOPY ["app/", "/app/"]\n',
    'FROM alpine:3.20\nCOPY --chown=1000:1000 --chmod=644 app/ \\\n  /app/\n', 'FROM alpine:3.20\ncopy notes.txt app/ /srv/\n', 'FROM alpine:3.20\nCOPY . /srv/\n', 'FROM alpine:3.20\nCOPY ./ /srv/\n']) {
    assert.equal(follows(text, 'app/handler.txt'), true, text);
  }
  assert.equal(follows('FROM alpine:3.20\nCOPY app/results.json /app/\n', 'app/handler.txt'), false);
  assert.equal(follows('FROM alpine:3.20\nCOPY app/ /app/\n', 'notes.txt'), false);
  assert.equal(follows('FROM alpine:3.20\nCOPY . /srv/\n', 'notes.txt'), true);
  // A copy from another stage reads nothing of the context, and neither do
  // a comment, a source that is not there, one outside the context and a URL.
  for (const text of ['FROM alpine:3.20 AS one\nFROM alpine:3.20\nCOPY --from=one app/ /app/\n', 'FROM alpine:3.20\n# COPY app/ /app/\n', 'FROM alpine:3.20\nCOPY no-such-folder/ /app/\n',
    'FROM alpine:3.20\nCOPY ../app/ /app/\n', 'FROM alpine:3.20\nADD https://example.invalid/app/handler.txt /app/\n', 'FROM alpine:3.20\nRUN echo COPY app/ /app/\n']) {
    assert.equal(follows(text, 'app/handler.txt'), false, text);
  }
  // The whole context is read without its .genesis and .git folders, as
  // with the .dockerignore a project that builds from its root has: a
  // package's files and Git's are no part of the image.
  const whole = 'FROM alpine:3.20\nCOPY . /srv/\n';
  assert.equal(follows(whole, path.join('.genesis/edd', CHANGE, 'evals', SUCCESS, 'Task.md')), false);
  writeFileSync(path.join(repo, '.git/synthetic.txt'), 'Synthetic file in the Git folder.\n');
  assert.equal(follows(whole, '.git/synthetic.txt'), false);
  assert.equal(follows('FROM alpine:3.20\nCOPY .genesis/edd/harness/ /kit/\n', '.genesis/edd/harness/PROJECT.md'), true);
  // A test holds an image still, changes it, or fails its build, by package
  // or for every build; a package without an entry keeps the default.
  tools.dockerImages({ [FAILURE]: imageId('held') });
  assert.deepEqual([idOf(build(FAILURE)), idOf(build(SUCCESS))], [imageId('held'), first]);
  assert.deepEqual(tools.dockerImages(), { [FAILURE]: imageId('held') });
  tools.dockerImages({ '*': imageId('all'), [SUCCESS]: 'fail' });
  assert.equal(idOf(build(FAILURE)), imageId('all'));
  const failed = build(SUCCESS);
  assert.deepEqual([failed.status, failed.stdout], [1, '']);
  // A build that is not repeatable gives another image on every call.
  tools.dockerImages({ '*': imageId('all'), [SUCCESS]: 'varies' });
  const varied = [idOf(build(SUCCESS)), idOf(build(SUCCESS)), idOf(build(FAILURE))];
  assert.ok(varied[0] !== varied[1] && varied.every((id) => /^sha256:[0-9a-f]{64}$/.test(id)) && varied[2] === imageId('all'), JSON.stringify(varied));
  tools.dockerImages({ '*': imageId('all'), [SUCCESS]: 'fail' });
  // What a test gave the builds stays when it sets the compose objects, and
  // the other way round.
  tools.dockerObjects({ containers: [{ id: 'c-1', project: 'p' }] });
  assert.deepEqual(tools.dockerImages(), { '*': imageId('all'), [SUCCESS]: 'fail' });
  tools.dockerImages({});
  assert.deepEqual(tools.dockerObjects(), { containers: [{ id: 'c-1', project: 'p' }], networks: [], volumes: [] });
  assert.equal(idOf(build(SUCCESS)), first);
  assert.throws(() => tools.dockerImages({ [FAILURE]: 'latest' }), /an image ID is sha256: and 64 hex digits, 'fail' or 'varies'/);
  // A build takes as long as a test says.
  tools.dockerBuildWait(150);
  const before = Date.now();
  idOf(build(FAILURE));
  assert.ok(Date.now() - before >= 150);
  tools.dockerBuildWait(0);
  // A missing Dockerfile or context, another form of build and any image
  // command exit 1; every call but `docker info` is logged.
  rmSync(path.join(environment(SUCCESS), 'Dockerfile'));
  assert.equal(build(SUCCESS).status, 1);
  assert.equal(spawnSync('docker', ['build', '-q', '-f', path.join(environment(FAILURE), 'Dockerfile'), path.join(repo, 'no-such-folder')], { encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync('docker', ['build', '-t', 'name', environment(FAILURE)], { encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync('docker', ['image', 'inspect', first], { encoding: 'utf8' }).status, 1);
  assert.ok(tools.dockerBuilds().length >= 14);
  assert.deepEqual(tools.dockerBuilds().at(-1).argv, ['build', '-t', 'name', environment(FAILURE)]);
  assert.deepEqual(tools.dockerCalls().at(-1).argv, ['image', 'inspect', first]);
  tools.docker(false);
  assert.equal(build(FAILURE).status, 1);
});

test('the fake Docker answers a call of this process without starting a process, and gives what the command on PATH gives', (t) => {
  const { repo, tools, root } = readyProject(t);
  const environment = path.join(root, 'evals', FAILURE, 'environment');
  const dockerfile = path.join(environment, 'Dockerfile');
  const build = ['build', '-q', '-f', dockerfile, environment];
  const label = 'label=com.docker.compose.project';
  const held = { containers: [{ id: 'c-1', project: 'p' }, { id: 'c-2', project: 'q' }], networks: [{ id: 'n-1', project: 'p' }], volumes: [{ id: 'v-1', project: 'q' }] };
  const withEnv = (more) => ({ env: { ...process.env, ...more } });
  // One call, as `docker` or by the full path of the command: whether a
  // process was started for it, and its answer, which is what came back, what
  // the fake logged and what it holds afterwards.
  const call = (command, argv, { images = {}, ...options } = {}) => {
    tools.dockerObjects(held);
    tools.dockerImages(images);
    const logged = tools.dockerCalls().length;
    const { pid, status, signal, stdout, stderr, output, error } = spawnSync(command, argv, { encoding: 'utf8', ...options });
    return { started: pid > 0, answer: { status, signal, stdout, stderr, output, error: error?.code ?? null, logged: tools.dockerCalls().slice(logged), holds: tools.dockerObjects() } };
  };
  const calls = [
    [['info']],
    [['info', '--format', '{{.ServerVersion}} {{.NCPU}}'], withEnv({ FAKE_DOCKER_NCPU: '6' })],
    [['info'], withEnv({ FAKE_DOCKER_NCPU: '' })],
    [['info'], withEnv({ FAKE_DOCKER_DOWN: '1' })],
    [build, withEnv({ FAKE_DOCKER_DOWN: '1' })],
    [build],
    // As the CLI makes it.
    [build, { stdio: ['ignore', 'pipe', 'pipe'], ...withEnv({ BUILDX_NO_DEFAULT_ATTESTATIONS: '1' }) }],
    [['build', '-q', '-f', dockerfile, repo]],
    [['build', '-q', '-f', '-', repo], { input: 'FROM alpine:3.21\nCOPY app /srv/app\n' }],
    [['build', '-q', '-f', '-', repo], { input: Buffer.from('FROM alpine:3.21\nCOPY . /srv\n') }],
    [['build', '-q', '-f', '-', environment]],
    [['build', '-q', '-f', path.join(environment, 'none'), environment]],
    [['build', '-q', '-f', dockerfile, path.join(repo, 'none')]],
    [['build', '-t', 'name', environment]],
    [build, { images: { [FAILURE]: imageId('held') } }],
    [build, { images: { '*': 'fail' } }],
    [['ps', '-a', '--filter', label, '--format', '{{.Label "com.docker.compose.project"}}']],
    [['network', 'ls', '--filter', label, '--format', '{{.Label "com.docker.compose.project"}}']],
    [['volume', 'ls', '-q', '--filter', `${label}=q`]],
    [['ps', '-a', '-q', '--filter', `${label}=p`]],
    [['rm', '-f', 'c-1']],
    [['rm', '-f', 'c-1', 'c-9']],
    [['network', 'rm', 'n-1']],
    [['volume', 'rm', 'v-9']],
    [['image', 'inspect', imageId('held')]],
  ];
  const answers = [];
  for (const [argv, options] of calls) {
    const here = call('docker', argv, options);
    const there = call(tools.dockerCommand, argv, options);
    assert.deepEqual([here.started, there.started], [false, true], argv.join(' '));
    assert.deepEqual(here.answer, there.answer, argv.join(' '));
    answers.push(here.answer);
  }
  // The calls were of every kind: answered and refused, with and without
  // output, logged and not, and some removed objects.
  assert.deepEqual([0, 1].map((status) => answers.filter((answer) => answer.status === status).length), [16, 9]);
  assert.ok(answers.every((answer) => (answer.status === 0) === (answer.stderr === '') && answer.signal === null && answer.error === null));
  assert.equal(answers.filter((answer) => /^sha256:[0-9a-f]{64}\n$/.test(answer.stdout)).length, 7);
  assert.equal(new Set(answers.map((answer) => answer.stdout)).size, 14);
  assert.deepEqual(answers.filter((answer) => !answer.logged.length).map((answer) => answer.stdout || answer.stderr),
    ['27.0.0-fake 1\n', '27.0.0-fake 6\n', '27.0.0-fake \n', 'Cannot connect to the Docker daemon (fake)\n', 'Cannot connect to the Docker daemon (fake)\n']);
  assert.equal(answers.filter((answer) => JSON.stringify(answer.holds) !== JSON.stringify(held)).length, 3);
  // Without an encoding the output is bytes, and a build that varies gives
  // an image ID either way.
  const [bytesHere, bytesThere] = ['docker', tools.dockerCommand].map((command) => spawnSync(command, ['info']));
  assert.deepEqual([bytesHere.pid, bytesHere.stdout, bytesHere.stderr, bytesHere.output], [0, bytesThere.stdout, bytesThere.stderr, bytesThere.output]);
  assert.ok(Buffer.isBuffer(bytesHere.stdout) && Buffer.isBuffer(bytesHere.stderr));
  tools.dockerImages({ '*': 'varies' });
  for (const command of ['docker', tools.dockerCommand]) assert.match(spawnSync(command, build, { encoding: 'utf8' }).stdout, /^sha256:[0-9a-f]{64}\n$/);
  tools.dockerImages({});
  // A call this process cannot answer as the command would starts the
  // command: one with a folder to start in, one whose output does not come
  // back, one whose PATH begins elsewhere, and a build that takes time, which
  // its caller's timeout ends.
  const docker = (argv, options) => spawnSync('docker', argv, { encoding: 'utf8', ...options });
  assert.deepEqual([docker(['info']).pid, docker(build).pid], [0, 0]);
  assert.ok(docker(['info'], { cwd: repo }).pid > 0);
  const silent = docker(['info'], { stdio: ['ignore', 'ignore', 'pipe'] });
  assert.deepEqual([silent.pid > 0, silent.status, silent.stdout], [true, 0, null]);
  const empty = path.join(tools.directory, 'empty');
  mkdirSync(empty);
  const behind = docker(['info'], withEnv({ PATH: [empty, process.env.PATH].join(path.delimiter) }));
  assert.deepEqual([behind.pid > 0, behind.stdout], [true, '27.0.0-fake 1\n']);
  tools.dockerBuildWait(2000);
  const late = docker(build, { timeout: 100 });
  assert.deepEqual([late.pid > 0, late.status, late.error?.code], [true, null, 'ETIMEDOUT']);
  tools.dockerBuildWait(0);
  assert.equal(docker(build).pid, 0);
});

test('readyProject gives packages the documented layout when asked: images built from the project, which follow the folders they copy', (t) => {
  // By default a package builds its own Dockerfile, which copies nothing.
  const plain = readyProject(t);
  const environment = (project, id) => path.join(project.root, 'evals', id, 'environment');
  assert.equal(readFileSync(path.join(environment(plain, FAILURE), 'Dockerfile'), 'utf8'), OWN_DOCKERFILE);
  assert.ok(!existsSync(path.join(plain.repo, '.dockerignore')) && !readFileSync(path.join(environment(plain, FAILURE), 'docker-compose.yaml'), 'utf8').includes('build:'));
  const own = startRun(plain.repo, CHANGE, { trial: true });
  assert.deepEqual(own.identity, { [FAILURE]: { decides: false, reasons: ['no_project_input'] }, [SUCCESS]: { decides: false, reasons: ['no_project_input'] } });
  assert.deepEqual(own.build_digest, { [FAILURE]: null, [SUCCESS]: null });

  // layout: 'project' builds main from the project root with the package's
  // Dockerfile, which copies app/, or the folders copies names for it; the
  // project keeps .genesis out of that build. The packages are proven and
  // confirmed like any other.
  const project = readyProject(t, { layout: 'project', copies: { [SUCCESS]: ['lib'] } });
  const { repo } = project;
  assert.deepEqual([project.check.passed, project.confirmation.confirmation.run_plan.tier, project.confirmation.confirmation.confirmed.by], [true, 'light', USER]);
  assert.equal(readFileSync(path.join(environment(project, FAILURE), 'Dockerfile'), 'utf8'), projectDockerfile());
  assert.equal(readFileSync(path.join(environment(project, SUCCESS), 'Dockerfile'), 'utf8'), projectDockerfile(['lib']));
  for (const id of [FAILURE, SUCCESS]) assert.equal(readFileSync(path.join(environment(project, id), 'docker-compose.yaml'), 'utf8'), projectCompose(id));
  assert.match(projectCompose(FAILURE), /context: \$\{GENESIS_EDD_REPO\}\n      dockerfile: \.genesis\/edd\/report-notifications\/evals\/submit-failure-s1\/environment\/Dockerfile\n$/);
  assert.deepEqual([readFileSync(path.join(repo, '.dockerignore'), 'utf8'), existsSync(path.join(repo, 'lib/synthetic.txt')), existsSync(path.join(repo, 'app/synthetic.txt'))], ['.genesis\n', true, false]);
  // Everything it wrote is committed with the application.
  assert.equal(spawnSync('git', ['-C', repo, 'status', '--porcelain', '--', '.dockerignore', 'lib', 'app'], { encoding: 'utf8' }).stdout, '');
  const first = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual(first.identity, { [FAILURE]: { decides: true, reasons: [] }, [SUCCESS]: { decides: true, reasons: [] } });
  // A change to app/ is another image for the package that copies it, and
  // the same image for the one that copies lib/; a change to lib/ the other
  // way round.
  changeCode(repo, BEFORE, 'Tidy the handler');
  const second = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual([second.build_digest[FAILURE] === first.build_digest[FAILURE], second.build_digest[SUCCESS] === first.build_digest[SUCCESS]], [false, true]);
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  const third = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual([third.build_digest[FAILURE] === second.build_digest[FAILURE], third.build_digest[SUCCESS] === second.build_digest[SUCCESS]], [true, false]);
  // An array names the folders for every package; copies without the
  // layout, and a package that does not exist, are refused.
  const every = readyProject(t, { layout: 'project', copies: ['lib'], check: false });
  for (const id of [FAILURE, SUCCESS]) assert.equal(readFileSync(path.join(environment(every, id), 'Dockerfile'), 'utf8'), projectDockerfile(['lib']));
  assert.throws(() => readyProject(t, { copies: ['lib'] }), /copies belongs to layout: 'project'/);
  assert.throws(() => readyProject(t, { layout: 'project', copies: { 'no-such-package': ['lib'] } }), /No package named no-such-package/);
  assert.throws(() => readyProject(t, { layout: 'shared' }), /layout must be own or project/);
});

test('two calls of the fake Harbor that are asked to meet end only once both run, and each names the other', (t) => {
  const { repo, tools } = readyProject(t);
  tools.meet({ [FAILURE]: 2, [SUCCESS]: 2 });
  assert.equal(startRun(repo, CHANGE, { trial: true, jobs: 2 }).execution_status, 'completed');
  const [first, second] = tools.runs().slice(-2);
  assert.deepEqual([first.beside, second.beside], [[second.id], [first.id]]);
  // One after another they meet nobody.
  tools.meet();
  startRun(repo, CHANGE, { trial: true, jobs: 1 });
  assert.deepEqual(tools.runs().slice(-2).map((call) => call.beside), [[], []]);
});

test('the fake Harbor writes increasing trial times and an adapter\'s reported usage', (t) => {
  const { repo, runs } = readyProject(t, { spec: 'example', live: ['submit-failure-s1'],
    results: { 'submit-failure-s1': { c1: 'fail', $usage: { n_input_tokens: 10, n_output_tokens: 4, cost_usd: 0.002 } } } });
  const base = startRun(repo, CHANGE, { baseline: true, attempts: 3 });
  const trials = path.join(runs, base.run_id, 'submit-failure-s1/logs/harbor');
  const outcomes = ['trial-1', 'trial-2', 'trial-3'].map((trial) => readJSON(path.join(trials, trial, 'result.json')));
  for (const [index, outcome] of outcomes.entries()) {
    assert.ok(outcome.started_at <= outcome.finished_at, JSON.stringify(outcome));
    if (index) assert.ok(outcomes[index - 1].finished_at < outcome.started_at);
    assert.deepEqual(outcome.agent_result, { n_input_tokens: 10, n_output_tokens: 4, cost_usd: 0.002 });
  }
});

test('the empty-run probe finds every check unknown, unless app/probe.json stands for a verifier that judges without evidence', (t) => {
  const { repo } = readyProject(t, { check: false });
  writeFileSync(path.join(repo, 'app/probe.json'), `${JSON.stringify({ [FAILURE]: { c1: 'pass' } })}\n`);
  const caught = checkEval(repo, CHANGE);
  assert.equal(caught.passed, false);
  const outcome = (result, id) => result.cases.find((item) => item.case === id);
  assert.deepEqual([outcome(caught, FAILURE).passed, outcome(caught, FAILURE).probe.ok, outcome(caught, FAILURE).probe.unexpected], [false, false, [{ check: 'c1', result: 'pass' }]]);
  assert.deepEqual([outcome(caught, SUCCESS).passed, outcome(caught, SUCCESS).probe.ok], [true, true]);
  rmSync(path.join(repo, 'app/probe.json'));
  const proved = checkEval(repo, CHANGE);
  assert.equal(proved.passed, true, JSON.stringify(proved));
  assert.deepEqual(proved.cases.map((item) => [item.case, item.probe.ok]), [[FAILURE, true]]);
});

test('the fake Harbor treats host variables as Harbor does: it stops for a declared one without a default that is not set, and otherwise asks, which nobody answers, unless it is given --yes', (t) => {
  const { repo, root, tools } = readyProject(t, { check: false, confirm: false });
  const directory = path.join(root, 'evals', FAILURE);
  const file = path.join(directory, 'task.toml');
  const task = readFileSync(file, 'utf8');
  const logs = mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-host-'));
  t.after(() => rmSync(logs, { recursive: true, force: true }));
  const NAMES = ['SYNTHETIC_A', 'SYNTHETIC_B', 'SYNTHETIC_C', 'SYNTHETIC_D', 'SYNTHETIC_V'];
  // One call of the fake with these variables set: how it ended, what it found, and whether it wrote a trial.
  const call = (declared, given, ...flags) => {
    writeFileSync(file, `${task}\n${declared}\n`);
    rmSync(path.join(logs, 'harbor'), { recursive: true, force: true });
    const env = Object.fromEntries(Object.entries({ ...process.env, GENESIS_EDD_REPO: repo }).filter(([key]) => !NAMES.includes(key)));
    const done = spawnSync(process.execPath, [FAKE_HARBOR, 'run', '-p', directory, '-a', 'nop', '-o', logs, ...flags], { encoding: 'utf8', env: { ...env, ...given } });
    return [done.status, tools.runs().at(-1).host, existsSync(path.join(logs, 'harbor', 'trial-1', 'result.json'))];
  };
  const went = (declared, set = []) => [0, { declared, set, stopped: null }, true];
  const stopped = (why, declared, set = []) => [1, { declared, set, stopped: why }, false];
  // Nothing declared: nothing to ask.
  assert.deepEqual(call('', {}), went([]));
  // Declared with a default: Harbor asks, set or not, and --yes answers.
  const withDefault = '[environment.env]\nA = "${SYNTHETIC_A:-}"';
  assert.deepEqual(call(withDefault, {}), stopped('asked', ['SYNTHETIC_A']));
  assert.deepEqual(call(withDefault, { SYNTHETIC_A: 'a' }), stopped('asked', ['SYNTHETIC_A'], ['SYNTHETIC_A']));
  assert.deepEqual(call(withDefault, {}, '--yes'), went(['SYNTHETIC_A']));
  assert.deepEqual(call(withDefault, { SYNTHETIC_A: 'a' }, '--yes'), went(['SYNTHETIC_A'], ['SYNTHETIC_A']));
  // Declared without one: not set, it stops whatever --yes says; set, it asks.
  const bare = '[environment.env]\nB = "${SYNTHETIC_B}"';
  assert.deepEqual(call(bare, {}), stopped('missing', ['SYNTHETIC_B']));
  assert.deepEqual(call(bare, {}, '--yes'), stopped('missing', ['SYNTHETIC_B']));
  assert.deepEqual(call(bare, { SYNTHETIC_B: 'b' }), stopped('asked', ['SYNTHETIC_B'], ['SYNTHETIC_B']));
  assert.deepEqual(call(bare, { SYNTHETIC_B: 'b' }, '--yes'), went(['SYNTHETIC_B'], ['SYNTHETIC_B']));
  // The verifier's table counts, however it is written; text around a template makes it text.
  assert.deepEqual(call('[verifier]\nenv = { V = "${SYNTHETIC_V:-v}", NOTE = "see ${SYNTHETIC_C}" }', {}), stopped('asked', ['SYNTHETIC_V']));
  assert.deepEqual(call('[environment.env]\nC = "see ${SYNTHETIC_C}"\nD = "${SYNTHETIC_D:?unset}"', {}), went([]));
  // Any other form is the name of a variable without a default.
  assert.deepEqual(call('[environment.env]\nD = "${SYNTHETIC_D-word}"', { SYNTHETIC_D: 'd' }, '--yes'), stopped('missing', ['SYNTHETIC_D-word']));
});

test('readyProject confirms each tier the way the CLI records it', (t) => {
  // The full tier on the user's request: a baseline may then record that
  // nothing could run, which the light tier refuses in an existing project.
  const full = readyProject(t, { tier: 'full' });
  const fullPlan = full.confirmation.confirmation.run_plan;
  assert.deepEqual([fullPlan.tier, fullPlan.tier_by], ['full', 'flag']);
  assert.equal(startRun(full.repo, CHANGE, { baseline: true, unavailable: 'no_implementation' }).execution_status, 'not_run');
  const light = readyProject(t);
  assert.throws(() => startRun(light.repo, CHANGE, { baseline: true, unavailable: 'no_implementation' }), (error) => error.gaps.some((gap) => gap.code === 'light_baseline_required'));
  // A package that is not connected cannot be proved, so such a project is
  // confirmed in the full tier.
  assert.equal(readyProject(t, { unconnected: [SUCCESS] }).confirmation.confirmation.run_plan.tier, 'full');
  // A live package makes the change of the full tier, with the number of
  // attempts the user confirmed.
  const live = readyProject(t, { live: [FAILURE] }).confirmation.confirmation.run_plan;
  assert.deepEqual([live.tier, live.attempts], ['full', 3]);
  // proof 'baseline': the line the change fixes has no counterexample, and its
  // failure at the baseline recorded before the confirmation proves its checks
  // can fail; a loop can start on that baseline.
  const proved = readyProject(t, { proof: 'baseline' });
  assert.equal(proved.base.is_baseline, true);
  const proofs = Object.fromEntries(proved.confirmation.confirmation.lines.map((line) => [`${line.package}/${line.then}`, line.proof.sources]));
  assert.deepEqual(Object.values(proofs), [['baseline_failure'], ['counterexample'], ['counterexample']]);
  assert.deepEqual([proved.confirmation.confirmation.run_plan.tier, proved.confirmation.baseline.recorded, proved.confirmation.baseline.kept], ['light', proved.base.run_id, true]);
});

test('startLoop records the user\'s consent with by and ref, and a loop does not start without it', (t) => {
  const project = withBaseline(t);
  assert.throws(() => startLoopBare(project.repo, CHANGE), (error) => {
    blockedWith('loop_consent_missing')(error);
    assertGapShape(error.gaps.find((entry) => entry.code === 'loop_consent_missing'), { owner: 'user', layer: 'loop' });
    return true;
  });
  const started = startLoop(project.repo, CHANGE);
  assert.deepEqual([started.consent.by, started.consent.ref], [USER, REF]);
  assert.deepEqual([started.loop.consent.by, started.loop.consent.ref, started.loop.tier], [USER, REF, 'light']);
  const decision = readDecisions(project.root).entries.filter((entry) => entry.type === 'loop_start');
  assert.deepEqual(decision.map((entry) => [entry.by, entry.ref, entry.loop_started_at]), [[USER, REF, started.loop.started_at]]);
  // The same words can confirm the checks and start the loop (--start-loop):
  // the loop then starts without by and ref, citing the confirmation.
  const agreed = withBaseline(t, { startLoop: true });
  const viaConfirmation = startLoop(agreed.repo, CHANGE, { by: undefined, ref: undefined });
  assert.deepEqual([viaConfirmation.consent.via, viaConfirmation.consent.confirmation, viaConfirmation.consent.by], ['confirmation', agreed.confirmation.confirmation.id, USER]);
});

test('a light loop goes from a passing run to a recorded final review and the user\'s acceptance', (t) => {
  const project = inLoop(t);
  changeCode(project.repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(project.repo);
  assert.equal(run.verdict, 'pass');
  assert.deepEqual(loopStatus(project.repo, CHANGE).gates.accept.map((entry) => entry.code), ['review_missing']);
  const reviewed = reviewRun(project, run.run_id);
  assert.deepEqual([reviewed.review.reviewer, reviewed.covers], ['subagent', [run.run_id]]);
  assert.deepEqual(loopStatus(project.repo, CHANGE).gates.accept, []);
  const accepted = acceptLoop(project.repo, CHANGE, { run: run.run_id, ...CONSENT });
  assert.deepEqual([accepted.accepted.accepted.by, accepted.accepted.accepted.ref], [USER, REF]);
  assert.equal(loopStatus(project.repo, CHANGE).phase, 'done');
});

test('a full-tier loop with a live package runs its final run after a passing screen run', (t) => {
  const project = finalsLoop(t);
  assert.equal(project.loop.tier, 'full');
  const screen = passingScreen(project);
  assertFinalDue(loopStatus(project.repo, CHANGE), screen.run_id, project.repo);
  const final = fullRun(project.repo);
  assert.deepEqual([final.role, final.verdict, readRecord(final).run.final_of], ['final', 'pass', screen.run_id]);
  // The review of the screen run covers its final run: same code.
  assert.deepEqual(loopStatus(project.repo, CHANGE).gates.accept, []);
});

test('the loop helpers read an ended loop from its facts', (t) => {
  const project = inLoop(t, { iterations: 1 });
  changeCode(project.repo, BROKEN, 'Break the successful submission');
  fullRun(project.repo);
  assertStopBudget(loopStatus(project.repo, CHANGE), 'budget_used_up');
  // A new project's loop ends once its packages are connected.
  const fresh = newProjectLoop(t);
  assert.equal(fresh.loop.tier, 'full');
  assertEnded(loopStatus(fresh.repo, CHANGE), 'packages_changed');
});
