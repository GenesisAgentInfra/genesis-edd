// Run tests of `run start --affected`: a run of the packages whose build
// identity does not decide or that have no earlier complete result under it.
// What it leaves out and why, the order it runs the rest in, what it records
// and says, that it never passes, which earlier run counts as a package's
// reference, and what it is refused with. The projects here have the
// documented layout: each package's image is built from the project and
// copies folders of it, so an image changes when a file it copies does.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { exportSpec } from '../src/spec.js';
import { rebindEval } from '../src/eval.js';
import { IDENTITY_PREMISE } from '../src/identity.js';
import { readRuns, sameCodeResults, startRun } from '../src/run.js';
import { acceptLoop, endLoop, loopStatus } from '../src/loop.js';
import {
  AFTER, APPROVAL, BEFORE, CHANGE, FAKE_HARBOR, OWN_DOCKERFILE, SPECS, THREE_PACKAGES, cli, commit, everyCheck, harborWhile, imageId, projectCompose, projectDockerfile, readRecord,
  readyProject, setResults, writeExpectations, writeSpec,
} from './helpers/edd.js';
import { changeCode, changePackage, finalsLoop, passingScreen, refusedBeforeRun, refusedWith } from './helpers/loop.js';
import { CONSENT, FAILURE, SUCCESS, assertGapShape, assertNoRoutes, refused, runIds, scratch, startLoop, valueOf } from './helpers/run.js';

const TIMEOUT = 'submit-timeout-s1';
const IDS = Object.keys(THREE_PACKAGES);
// The 'three' project before and after the change.
const BEFORE3 = { ...BEFORE, [TIMEOUT]: { c1: 'fail' } };
const AFTER3 = everyCheck('pass', THREE_PACKAGES);
// The expectations of a baseline that gives these results.
const expectOf = (results) => Object.fromEntries(Object.entries(results).flatMap(([id, checks]) => Object.entries(checks).map(([check, result]) => [`${id}/${check}`, result])));
// What tools.dockerImages takes to hold the image of each package at a
// label: { '<package>' | '*': label }.
const held = (labels) => Object.fromEntries(Object.entries(labels).map(([id, label]) => [id, imageId(label)]));
const indexOf = (runs) => readFileSync(path.join(runs, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const packageOf = (call) => path.basename(valueOf(call.argv, '-p'));
const ids = (items) => items.map((item) => item.id ?? item.case);
// A not_affected entry without its earlier results. sameCode says whether
// its reference ran the code the run asks about.
const leftOut = (id, reference, digest, sameCode = false) => ({ case: id, reason: 'not_affected', reference, same_code: sameCode, build_digest: digest, premise: IDENTITY_PREMISE });
const withoutEarlier = ({ earlier, ...entry }) => entry;
// An affected entry of a package whose build changed since run, which would
// be its reference but for the build digest it recorded there.
const changedSince = (id, run, facts = {}) => ({ case: id, reasons: ['build_changed'], earlier_build: { run_id: run.run_id, build_digest: run.build_digest[id] }, ...facts });
// What is on disk and what ran, to show that a call wrote and ran nothing.
const traces = ({ runs, tools }) => ({ folders: runIds(runs), index: indexOf(runs).length, harbor: tools.runs().length });

// The 'three' project with a baseline of these results, its images built
// from the project. copies names the folders each image copies: by default
// lib/ for every package, so no image changes with the application, as for
// a project whose images do not copy the code a change edits; {} lets
// every image copy app/ and follow the application, and { '<package>':
// ['lib'] } keeps the image of that package out of it.
function based(t, { results = BEFORE3, copies = ['lib'], ...options } = {}) {
  const project = readyProject(t, { spec: 'three', results, layout: 'project', copies, ...options });
  const base = startRun(project.repo, CHANGE, { baseline: true, expect: writeExpectations(project.repo, expectOf(results)) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  return { ...project, base };
}

test('with no package affected, --affected runs nothing, writes no record and spends nothing, and names the runs that hold the results', (t) => {
  const project = based(t);
  const { repo, tools, base } = project;
  startLoop(repo, CHANGE);
  // A partial run that fails on other code, on the same images.
  changeCode(repo, { ...BEFORE3, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'Break the successful submission');
  const partial = startRun(repo, CHANGE, { case: [SUCCESS] });
  assert.deepEqual([partial.verdict, partial.build_digest], ['fail', base.build_digest]);
  changeCode(repo, BEFORE3, 'Put the successful submission back');
  const before = { ...traces(project), builds: tools.dockerBuilds().length, used: loopStatus(repo, CHANGE).loop.used };

  const result = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([result.execution_status, result.selection, result.outcome, result.scope, result.run_id, result.verdict],
    ['not_run', 'affected', 'nothing_affected', 'partial', null, null]);
  assert.deepEqual([result.cases, result.affected], [[], []]);
  // Each package names the latest run that holds complete results of it
  // under this build identity, whatever those results are.
  assert.deepEqual(result.not_run.map(withoutEarlier), [leftOut(FAILURE, base.run_id, base.build_digest[FAILURE]),
    leftOut(SUCCESS, partial.run_id, base.build_digest[SUCCESS]), leftOut(TIMEOUT, base.run_id, base.build_digest[TIMEOUT])]);
  // And every result the ledger holds for it under that identity, failures
  // first: a reference never hides a failure on the same build.
  assert.deepEqual(result.not_run.map((entry) => entry.earlier), [
    [{ run_id: base.run_id, attempt: 1, check: 'c1', result: 'fail' }],
    [{ run_id: partial.run_id, attempt: 1, check: 'c1', result: 'fail' }, { run_id: base.run_id, attempt: 1, check: 'c1', result: 'pass' },
      { run_id: base.run_id, attempt: 1, check: 'c2', result: 'pass' }, { run_id: partial.run_id, attempt: 1, check: 'c2', result: 'pass' }],
    [{ run_id: base.run_id, attempt: 1, check: 'c1', result: 'fail' }],
  ]);
  // Every one of those runs ran other code, so no package has a result on
  // this one.
  assert.equal(result.summary, `The code as it is now changes the build identity of no package against the runs that hold their results (${base.run_id}, ${partial.run_id}), so nothing was run. ${FAILURE}, ${SUCCESS}, ${TIMEOUT} have no result on this code: ${base.run_id}, ${partial.run_id} ran other code. Acceptance needs a full run on this code.`);
  assert.deepEqual([result.unverified_by, result.suggestion, result.in_loop], [['partial'], null, true]);
  assert.deepEqual(result.build_digest, base.build_digest);
  assert.deepEqual(result.identity, Object.fromEntries(IDS.map((id) => [id, { decides: true, reasons: [] }])));
  assertNoRoutes(result);

  // The images were built to know that, each twice; nothing else happened.
  assert.equal(tools.dockerBuilds().length, before.builds + IDS.length * 2);
  assert.deepEqual(traces(project), { folders: before.folders, index: before.index, harbor: before.harbor });
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.loop.used, before.used);
  assert.deepEqual([status.partial_runs, status.runs], [1, []]);

  // The command exits 0, as for any result that ran nothing, and a trial
  // is judged the same way.
  const called = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--affected']);
  assert.deepEqual([called.status, called.json.execution_status, called.json.outcome], [0, 'not_run', 'nothing_affected']);
  assert.equal(startRun(repo, CHANGE, { trial: true, affected: true }).outcome, 'nothing_affected');
  assert.deepEqual(traces(project), { folders: before.folders, index: before.index, harbor: before.harbor });

  // A trial on the start code is judged on that code: the baseline ran
  // it, and the partial run ran other code. What is said is said of the
  // start code, not of the code as it is now, which this trial is not of.
  const atStart = startRun(repo, CHANGE, { trial: true, atStart: true, affected: true });
  assert.deepEqual([atStart.outcome, atStart.not_run.map(withoutEarlier)], ['nothing_affected', [leftOut(FAILURE, base.run_id, base.build_digest[FAILURE], true),
    leftOut(SUCCESS, partial.run_id, base.build_digest[SUCCESS]), leftOut(TIMEOUT, base.run_id, base.build_digest[TIMEOUT], true)]]);
  assert.equal(atStart.summary, `The start code, which --at-start rebuilds, changes the build identity of no package against the runs that hold their results (${base.run_id}, ${partial.run_id}), so nothing was run. ${SUCCESS} has no result on the start code: ${partial.run_id} ran other code.`);
  assert.deepEqual(traces(project), { folders: before.folders, index: before.index, harbor: before.harbor });
});

test('with images built from the project, a change to a file an image copies makes its package affected, and a change to any other file does not', (t) => {
  // The images of the first two packages copy app/; the third copies lib/.
  const project = based(t, { results: AFTER3, copies: { [TIMEOUT]: ['lib'] } });
  const { repo, tools, base } = project;
  const affected = () => startRun(repo, CHANGE, { affected: true });
  // A file no image copies: the code is other code, and no package's
  // build identity changed, so none is affected.
  writeFileSync(path.join(repo, 'notes.txt'), 'Synthetic notes.\n');
  commit(repo, 'Add notes');
  const outside = affected();
  assert.deepEqual([outside.outcome, outside.build_digest], ['nothing_affected', base.build_digest]);
  assert.deepEqual(outside.not_run.map(withoutEarlier), IDS.map((id) => leftOut(id, base.run_id, base.build_digest[id])));

  // A file under app/, with the results as they were: the two packages
  // whose image copies it are affected, and run; the third is not.
  const calls = tools.runs().length;
  writeFileSync(path.join(repo, 'app/handler.txt'), 'Tidy the handler\n');
  commit(repo, 'Tidy the handler');
  const first = affected();
  // Each says why: its build is another than in the baseline, which would
  // be its reference otherwise. The code changed, so nothing is said of a
  // build that gave another image from the same files.
  assert.deepEqual([first.execution_status, ids(first.cases), first.affected], ['completed', [FAILURE, SUCCESS], [changedSince(FAILURE, base), changedSince(SUCCESS, base)]]);
  assert.deepEqual(first.warnings.filter((entry) => entry.includes('build identity')), []);
  assert.deepEqual(first.not_run.map(withoutEarlier), [leftOut(TIMEOUT, base.run_id, base.build_digest[TIMEOUT])]);
  assert.deepEqual(tools.runs().slice(calls).map(packageOf), [FAILURE, SUCCESS]);
  for (const id of [FAILURE, SUCCESS]) assert.notEqual(first.build_digest[id], base.build_digest[id]);
  assert.equal(first.build_digest[TIMEOUT], base.build_digest[TIMEOUT]);

  // A file under lib/: now the third is affected, and the two that ran on
  // their images as they are have that run as their reference.
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  commit(repo, 'Change the library');
  const second = affected();
  // The run before it left the third out, so the baseline is the run it
  // names.
  assert.deepEqual([ids(second.cases), second.affected], [[TIMEOUT], [changedSince(TIMEOUT, base)]]);
  assert.deepEqual(second.not_run.map(withoutEarlier), [FAILURE, SUCCESS].map((id) => leftOut(id, first.run_id, first.build_digest[id])));
  assert.notEqual(second.build_digest[TIMEOUT], base.build_digest[TIMEOUT]);
  // Each of them is a partial run, and no pass.
  assert.deepEqual([first.verdict, second.verdict, second.summary], ['unverified', 'unverified', 'ran 1 of 3 packages; 2 not run; this is not a pass']);
});

test('packages whose environment takes nothing from the project are affected every time: nothing in their images can follow the code', (t) => {
  // The synthetic packages as they are by default: each builds its own
  // Dockerfile in its own folder, so no build context and no mount is in
  // the project.
  const project = readyProject(t, { spec: 'three', results: BEFORE3 });
  const { repo } = project;
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, expectOf(BEFORE3)) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  assert.deepEqual(base.build_digest, Object.fromEntries(IDS.map((id) => [id, null])));
  const all = IDS.map((id) => ({ case: id, reasons: ['no_project_input'] }));
  // On the baseline's own code, which holds complete results of every
  // package, each is affected all the same: without a build digest no run
  // is a reference.
  const before = traces(project);
  const same = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([same.execution_status, same.outcome, same.affected, same.not_run, same.cases], ['not_run', 'all_affected', all, [], []]);
  assert.deepEqual(same.identity, Object.fromEntries(IDS.map((id) => [id, { decides: false, reasons: ['no_project_input'] }])));
  assert.equal(same.summary, `Every package that is ready is affected (${IDS.map((id) => `${id}: no_project_input`).join(', ')}), so --affected would run them all and nothing was run. \`run start\` runs the same packages as a full run.`);
  // After a change to the code it is no different: the images are what they
  // were, and the command does not say that nothing is affected.
  changeCode(repo, AFTER3, 'Send every notice as the Spec asks');
  const changed = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([changed.outcome, changed.affected, changed.build_digest], ['all_affected', all, base.build_digest]);
  assert.deepEqual(traces(project), before);
  // The full run it points at runs them all and judges none of them: no
  // result is held against an earlier one for an identity that says nothing.
  const full = startRun(repo, CHANGE);
  assert.deepEqual([full.scope, full.verdict, ids(full.cases), full.selection_check], ['full', 'pass', IDS, { judged: [], misses: [] }]);
  assert.deepEqual(full.warnings.filter((entry) => entry.includes('build identity')), []);
  assert.equal(startRun(repo, CHANGE, { affected: true }).outcome, 'all_affected');
});

test('packages whose environment names a path of the project and takes no file of it are affected every time: a Dockerfile that copies nothing, an env file, a link out of the project', (t) => {
  const SEALED = 'services:\n  main:\n    network_mode: none\n';
  // A folder beside the project, with a Dockerfile that copies all of it.
  const beside = realpathSync(scratch(t, 'genesis-edd-beside-'));
  writeFileSync(path.join(beside, 'Dockerfile'), 'FROM alpine:3.20\nCOPY . /srv/\n');
  // What each layout writes into the project, and the Compose file it
  // gives a package.
  const layouts = {
    // main is built from the project root, with the package's own
    // Dockerfile, which copies nothing.
    'a Dockerfile that copies nothing': { compose: projectCompose, prepare: (repo) => writeFileSync(path.join(repo, '.dockerignore'), '.genesis\n') },
    // Each package builds its own Dockerfile and reads its environment
    // from a file of the project, which holds settings and no code.
    'an env file': { compose: () => `${SEALED}    env_file: \${GENESIS_EDD_REPO}/service.env\n`, prepare: (repo) => writeFileSync(path.join(repo, 'service.env'), 'MODE=synthetic\n') },
    // main is built from a folder of the project that is a link to the
    // folder beside it.
    'a link out of the project': { compose: () => `${SEALED}    build:\n      context: \${GENESIS_EDD_REPO}/docker\n`, prepare: (repo) => symlinkSync(beside, path.join(repo, 'docker')) },
  };
  const all = [FAILURE, SUCCESS].map((id) => ({ case: id, reasons: ['no_project_input'] }));
  for (const [name, { compose, prepare }] of Object.entries(layouts)) {
    const { repo, root } = readyProject(t, { check: false, confirm: false });
    prepare(repo);
    for (const id of [FAILURE, SUCCESS]) writeFileSync(path.join(root, 'evals', id, 'environment/docker-compose.yaml'), compose(id));
    const full = startRun(repo, CHANGE, { trial: true });
    assert.deepEqual([full.execution_status, full.build_digest], ['completed', { [FAILURE]: null, [SUCCESS]: null }], name);
    // The change turns the failed submission from fail to pass, in
    // containers made of what they were made of: nothing of the project is
    // in them, so no run is a reference and every package is affected.
    changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
    const after = startRun(repo, CHANGE, { trial: true, affected: true });
    assert.deepEqual([after.outcome, after.affected, after.not_run], ['all_affected', all, []], name);
    // The run it points at judges none of them, and records no miss.
    const again = startRun(repo, CHANGE, { trial: true });
    assert.deepEqual([again.cases.map((item) => [item.id, item.gating.fail]), again.selection_check], [[[FAILURE, 0], [SUCCESS, 0]], { judged: [], misses: [] }], name);
  }
});

test('the earlier results of a package left out are those under its build identity, with its model and of the package as it is now: a result on another image, with another model or of another version of the package is none of them', (t) => {
  // Every image copies lib/ and not app/.
  const { repo, root } = readyProject(t, { check: false, confirm: false, layout: 'project', copies: ['lib'] });
  const trial = (options = {}) => {
    const run = startRun(repo, CHANGE, { trial: true, ...options });
    assert.equal(run.execution_status, 'completed', JSON.stringify(run));
    return run;
  };
  const earlierOf = (result, id) => result.not_run.find((entry) => entry.case === id).earlier.map((entry) => [entry.run_id, entry.check, entry.result]);
  // A run on images that then change: a file every image copies changes.
  const first = trial();
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  const second = trial();
  for (const id of [FAILURE, SUCCESS]) assert.notEqual(second.build_digest[id], first.build_digest[id]);
  // A run with a model, on the images as they are now.
  const modelled = trial({ model: 'synthetic/m1', ...APPROVAL });
  assert.deepEqual(modelled.build_digest, second.build_digest);
  // What the successful submission executes changes, and no image with it.
  const verifier = path.join(root, 'evals', SUCCESS, 'tests/test.sh');
  writeFileSync(verifier, `${readFileSync(verifier, 'utf8')}# Synthetic change of the verifier.\n`);
  const third = trial();
  assert.deepEqual(third.build_digest, second.build_digest);

  const result = startRun(repo, CHANGE, { trial: true, affected: true });
  assert.deepEqual([result.outcome, result.not_run.map((entry) => [entry.case, entry.reference, entry.build_digest])],
    ['nothing_affected', [FAILURE, SUCCESS].map((id) => [id, third.run_id, second.build_digest[id]])]);
  // The failed submission: not its result on the first images, nor the
  // one with the model.
  assert.deepEqual(earlierOf(result, FAILURE), [[second.run_id, 'c1', 'fail'], [third.run_id, 'c1', 'fail']]);
  // The successful one, whose package changed: only its results as it is now.
  assert.deepEqual(earlierOf(result, SUCCESS), [[third.run_id, 'c1', 'pass'], [third.run_id, 'c2', 'pass']]);
});

test('the earlier results of a package left out are those of the adapter it ran with, as for its reference: its own, whatever agent the run names', (t) => {
  const { repo, root } = readyProject(t, { check: false, confirm: false, layout: 'project' });
  // The successful submission runs with an adapter of its own.
  const own = 'synthetic.own:Agent';
  writeFileSync(path.join(root, 'evals', SUCCESS, 'harness.json'), `${JSON.stringify({ agent: own }, null, 2)}\n`);
  const trial = (options = {}) => startRun(repo, CHANGE, { trial: true, ...options });
  const full = trial();
  assert.deepEqual([full.execution_status, readRecord(full).run.environment_ref.agents_by_case], ['completed', { [SUCCESS]: own }]);
  // A run that names another agent: the failed submission never ran with
  // it, and runs; the successful one runs with its own adapter whatever the
  // run names, so the full run is its reference, and its results there are
  // its earlier results under this build identity.
  const other = trial({ affected: true, agent: 'synthetic.other:Agent' });
  assert.deepEqual([ids(other.cases), other.affected, other.not_run.map((entry) => [entry.case, entry.reference])], [[FAILURE], [{ case: FAILURE, reasons: ['no_reference'] }], [[SUCCESS, full.run_id]]]);
  assert.deepEqual(other.not_run[0].earlier, [{ run_id: full.run_id, attempt: 1, check: 'c1', result: 'pass' }, { run_id: full.run_id, attempt: 1, check: 'c2', result: 'pass' }]);
  // With the first agent again, each package has a reference, and the
  // earlier results of the failed submission are those of that agent only:
  // its failure with the other one is no result of this adapter.
  const again = trial({ affected: true });
  assert.deepEqual([again.outcome, again.not_run.map((entry) => [entry.case, entry.reference])], ['nothing_affected', [[FAILURE, full.run_id], [SUCCESS, full.run_id]]]);
  assert.deepEqual(again.not_run.map((entry) => entry.earlier), [
    [{ run_id: full.run_id, attempt: 1, check: 'c1', result: 'fail' }],
    [{ run_id: full.run_id, attempt: 1, check: 'c1', result: 'pass' }, { run_id: full.run_id, attempt: 1, check: 'c2', result: 'pass' }]]);
  // A run whose record is lost keeps the adapter each package ran with, so
  // the failures it counts as stay among the earlier results of the package
  // with its own adapter, beside those of a later complete run.
  const later = trial();
  rmSync(full.directory, { recursive: true });
  const lost = readRuns(path.dirname(full.directory)).find((run) => run.run_id === full.run_id);
  assert.deepEqual([lost.lost, lost.environment_ref.agents_by_case], [true, { [SUCCESS]: own }]);
  const after = trial({ affected: true });
  assert.deepEqual([after.outcome, after.not_run.map((entry) => [entry.case, entry.reference])], ['nothing_affected', [[FAILURE, later.run_id], [SUCCESS, later.run_id]]]);
  assert.deepEqual(after.not_run[1].earlier, [
    { run_id: full.run_id, attempt: null, check: 'c1', result: 'fail', lost: true }, { run_id: full.run_id, attempt: null, check: 'c2', result: 'fail', lost: true },
    { run_id: later.run_id, attempt: 1, check: 'c1', result: 'pass' }, { run_id: later.run_id, attempt: 1, check: 'c2', result: 'pass' }]);
});

test('an edit made while the images build is said by a run that then runs nothing', (t) => {
  const project = based(t);
  const { repo, tools } = project;
  // A Docker whose build writes app/results.json and puts its content back
  // before it answers, as an editor or another shell could meanwhile.
  const bin = path.join(tools.directory, 'editing-docker');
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
  const before = traces(project);
  let result;
  try { result = startRun(repo, CHANGE, { affected: true }); } finally { process.env.PATH = saved; }
  // The identities were taken while the code moved: the result says so
  // beside what it found, and nothing was written.
  assert.deepEqual([result.outcome, result.changed_during_build], ['nothing_affected', true]);
  assert.deepEqual(result.warnings.filter((entry) => entry.includes('changed while the images were built')).length, 1);
  assert.deepEqual(traces(project), before);
  const steady = startRun(repo, CHANGE, { affected: true });
  assert.ok(!('changed_during_build' in steady) && steady.warnings.every((entry) => !entry.includes('while the images were built')), JSON.stringify(steady.warnings));
});

test('with every ready package affected, --affected runs nothing and points at the full run', (t) => {
  // Every image copies the application, so a change to it reaches them all.
  const project = based(t, { copies: {} });
  const { repo, tools } = project;
  changeCode(repo, AFTER3, 'Send every notice as the Spec asks');
  const before = traces(project);
  const result = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([result.execution_status, result.selection, result.outcome, result.run_id], ['not_run', 'affected', 'all_affected', null]);
  assert.deepEqual(result.affected, IDS.map((id) => changedSince(id, project.base)));
  assert.deepEqual([result.not_run, result.cases], [[], []]);
  assert.deepEqual(result.suggestion, { command: ['run', 'start', CHANGE, '--repo', repo], why: 'every ready package is affected, so a full run runs the same packages' });
  assert.equal(result.summary, `Every package that is ready is affected (${IDS.map((id) => `${id}: build_changed`).join(', ')}), so --affected would run them all and nothing was run. \`run start\` runs the same packages as a full run.`);
  assertNoRoutes(result);
  assert.deepEqual(traces(project), before);
  const called = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--affected']);
  assert.deepEqual([called.status, called.json.outcome], [0, 'all_affected']);
  assert.deepEqual(traces(project), before);
  // The full run it points at runs them all, and can pass.
  const full = startRun(repo, CHANGE);
  assert.deepEqual([full.scope, full.verdict, ids(full.cases)], ['full', 'pass', IDS]);
  assert.ok(!('selection' in full) && !('not_run' in full) && !('summary' in full), JSON.stringify(Object.keys(full)));
  assert.equal(tools.runs().length, before.harbor + IDS.length);

  // Asked again on that very code, nothing is affected, and the run that
  // holds the results ran this code: they are results of it, and the
  // command does not say that no package has one. No loop is running, so
  // it speaks of no run that can be accepted.
  const again = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([again.outcome, again.in_loop, again.not_run.map(withoutEarlier)], ['nothing_affected', false, IDS.map((id) => leftOut(id, full.run_id, full.build_digest[id], true))]);
  assert.equal(again.summary, `The code as it is now changes the build identity of no package against the runs that hold their results (${full.run_id}), so nothing was run. Those runs ran the code as it is now, so the results they hold are results of this code. No loop is running for this change, so none of them can be accepted: a loop accepts only the full runs made in it.`);
});

// What `--affected` says when the runs it names all ran this very code.
const heldBy = (run, last) => `The code as it is now changes the build identity of no package against the runs that hold their results (${run.run_id}), so nothing was run. Those runs ran the code as it is now, so the results they hold are results of this code. ${last}`;
const NONE_OF_LOOP = 'None of them is a full head run of this loop, so acceptance still needs `run start`.';

test('--affected that runs nothing speaks of a run that can be accepted only when a full head run of the loop is among the runs it names', (t) => {
  const project = based(t, { copies: {} });
  const { repo } = project;
  startLoop(repo, CHANGE);
  changeCode(repo, AFTER3, 'Send every notice as the Spec asks');
  // The only run of this code is a trial, which is never accepted.
  const trial = startRun(repo, CHANGE, { trial: true });
  for (const options of [{ trial: true, affected: true }, { affected: true }]) {
    const result = startRun(repo, CHANGE, options);
    assert.deepEqual([result.outcome, result.not_run.map((entry) => entry.reference)], ['nothing_affected', IDS.map(() => trial.run_id)], JSON.stringify(options));
    assert.equal(result.summary, heldBy(trial, NONE_OF_LOOP), JSON.stringify(options));
  }
  // Once a full head run of the loop holds the results, the sentence names it.
  const full = startRun(repo, CHANGE);
  assert.deepEqual([full.scope, full.verdict], ['full', 'pass']);
  assert.equal(startRun(repo, CHANGE, { affected: true }).summary, heldBy(full, `Only a full run of this loop can be accepted: among them that is ${full.run_id}.`));
});

test('--affected that runs nothing speaks of no run that can be accepted when the full head run it names is of an earlier loop or ran outside a loop: a loop accepts only its own runs', (t) => {
  // What the loop makes of the run the result names: it is no run the loop
  // can accept, the loop still waits for a head run, and the result says so.
  const assertNotAcceptable = (repo, run, refusal) => {
    const result = startRun(repo, CHANGE, { affected: true });
    assert.deepEqual([result.outcome, result.in_loop, result.not_run.map((entry) => [entry.reference, entry.same_code])], ['nothing_affected', true, IDS.map(() => [run.run_id, true])]);
    assert.equal(result.summary, heldBy(run, NONE_OF_LOOP));
    assert.throws(() => acceptLoop(repo, CHANGE, { run: run.run_id, ...CONSENT }), (error) => error.gaps?.some((gap) => gap.code === refusal));
    assert.equal(loopStatus(repo, CHANGE).situation.code, 'open');
  };
  // An earlier loop: its full run passed, the loop ended without an
  // acceptance, and the user agreed to a new loop on the same code.
  const earlier = based(t, { copies: {} });
  startLoop(earlier.repo, CHANGE);
  changeCode(earlier.repo, AFTER3, 'Send every notice as the Spec asks');
  const before = startRun(earlier.repo, CHANGE);
  assert.deepEqual([before.scope, before.verdict], ['full', 'pass']);
  endLoop(earlier.repo, CHANGE, { reason: 'The user stops here.', ...CONSENT });
  startLoop(earlier.repo, CHANGE);
  assert.equal(loopStatus(earlier.repo, CHANGE).situation.passed_before, before.run_id);
  assertNotAcceptable(earlier.repo, before, 'run_unknown');
  // Outside a loop: a pass there is a comparison, never acceptance.
  const outside = based(t, { copies: {} });
  changeCode(outside.repo, AFTER3, 'Send every notice as the Spec asks');
  const loose = startRun(outside.repo, CHANGE);
  assert.deepEqual([loose.scope, loose.verdict, loose.in_loop], ['full', 'pass', false]);
  startLoop(outside.repo, CHANGE);
  assertNotAcceptable(outside.repo, loose, 'outside_loop');
});

test('the run --affected points at when every package is affected is of the same kind and on the same code, and is not said to pass when it cannot', (t) => {
  // A trial: the run named is a trial, which never passes.
  const project = based(t, { copies: {} });
  const { repo, tools } = project;
  startLoop(repo, CHANGE);
  changeCode(repo, AFTER3, 'Send every notice as the Spec asks');
  const trial = startRun(repo, CHANGE, { trial: true, affected: true });
  assert.deepEqual([trial.outcome, trial.suggestion], ['all_affected', { command: ['run', 'start', CHANGE, '--repo', repo, '--trial'],
    why: 'every package the trial would run is affected, so the trial without --affected runs the same packages; a trial never passes' }]);
  assert.equal(trial.summary, `Every package this trial would run is affected (${IDS.map((id) => `${id}: build_changed`).join(', ')}), so --affected would run them all and nothing was run. \`run start --trial\` runs the same packages.`);
  // A trial of the start code, left to the images that code gives: they
  // are the baseline's, which ran the start code, so nothing is affected
  // there. The summary names the start code. It does not say that the
  // baseline ran the code as it is now, which holds the change and whose
  // images are others, as the trial before this one said.
  const start = startRun(repo, CHANGE, { trial: true, atStart: true, affected: true });
  assert.deepEqual([start.outcome, start.build_digest, start.not_run.map(withoutEarlier)], ['nothing_affected', project.base.build_digest,
    IDS.map((id) => leftOut(id, project.base.run_id, project.base.build_digest[id], true))]);
  assert.equal(start.summary, `The start code, which --at-start rebuilds, changes the build identity of no package against the runs that hold their results (${project.base.run_id}), so nothing was run. Those runs ran the start code, so the results they hold are results of the start code, and of no change made since.`);
  // With every package affected there, the run named is still one of the
  // start code. The baseline holds the results of that code's images, so
  // the builds are given an image no run has seen.
  tools.dockerImages(held({ '*': 'unseen' }));
  const atStart = startRun(repo, CHANGE, { trial: true, atStart: true, affected: true });
  assert.deepEqual([atStart.outcome, atStart.suggestion.command], ['all_affected', ['run', 'start', CHANGE, '--repo', repo, '--trial', '--at-start']]);
  assert.match(atStart.summary, /`run start --trial --at-start` runs the same packages\.$/);
  // The baseline ran the start code this trial is of, on other images: the
  // code is the same, and the warning names the start code and what
  // --at-start itself changes of an image, since the code rebuilt from Git
  // holds no file Git ignores.
  assert.deepEqual(atStart.affected, IDS.map((id) => changedSince(id, project.base, { same_code: true })));
  const [startSaid, ...more] = atStart.warnings.filter((entry) => entry.includes('changed although the code did not'));
  assert.deepEqual([more, startSaid.startsWith(`The build identity of ${IDS.join(', ')} changed although the code did not: ${project.base.run_id} ran the start code, and the code is what Git sees of the application. The builds of ${IDS.map((id) => `${id} (main)`).join(', ')} give other images now.`),
    startSaid.includes(' With --at-start the images are built from the start code as it is rebuilt from Git, which holds no file Git ignores and no .git folder, so an image that copies either is another than the one built in the project.')], [[], true, true]);

  // A head run beside a package that cannot run yet: the full run named
  // leaves that package out, so it is no pass whatever its checks show.
  const waiting = readyProject(t, { spec: 'three', unconnected: [TIMEOUT], confirm: false, layout: 'project' });
  // Every image follows the application again.
  waiting.tools.dockerImages({});
  startRun(waiting.repo, CHANGE, { baseline: true, expect: writeExpectations(waiting.repo, expectOf(BEFORE)) });
  changeCode(waiting.repo, AFTER3, 'Send every notice as the Spec asks');
  const head = startRun(waiting.repo, CHANGE, { affected: true });
  assert.deepEqual([head.outcome, head.suggestion], ['all_affected', { command: ['run', 'start', CHANGE, '--repo', waiting.repo],
    why: 'every ready package is affected, so a full run runs the same packages; 1 other package does not run yet, so it cannot pass' }]);
  const full = startRun(waiting.repo, CHANGE);
  assert.deepEqual([full.scope, full.verdict, full.skipped.map((entry) => entry.case)], ['full', 'unverified', [TIMEOUT]]);
});

test('a package whose build changed names the latest earlier run that would be its reference otherwise; one no earlier run ran this way, completely, has no reference', (t) => {
  // Every image copies lib/ and not app/.
  const { repo, tools } = readyProject(t, { check: false, confirm: false, layout: 'project', copies: ['lib'] });
  const trial = (options = {}) => startRun(repo, CHANGE, { trial: true, ...options });
  // A full run that leaves a gating check of the successful submission
  // without a result: complete for the failed submission only.
  setResults(repo, { ...BEFORE, [SUCCESS]: { c1: 'pass' } });
  const first = trial();
  assert.deepEqual(first.cases.map((item) => [item.id, item.gating.unknown]), [[FAILURE, 0], [SUCCESS, 1]]);
  // A file every image copies changes. The failed submission would have
  // the first run as its reference but for its build; the successful one
  // has no run that holds complete results of it under any build.
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  const both = trial({ affected: true });
  assert.deepEqual([both.outcome, both.affected], ['all_affected', [changedSince(FAILURE, first), { case: SUCCESS, reasons: ['no_reference'] }]]);
  assert.equal(both.summary, `Every package this trial would run is affected (${FAILURE}: build_changed, ${SUCCESS}: no_reference), so --affected would run them all and nothing was run. \`run start --trial\` runs the same packages.`);
  // The code differs from the first run's, so no build is said to have
  // given another image from the same files.
  assert.deepEqual(both.warnings.filter((entry) => entry.includes('build identity')), []);

  // A complete run on these images, and then a third image for the failed
  // submission alone: it names the latest of the two runs, and that run's
  // digest. The successful one has that run as its reference.
  setResults(repo, BEFORE);
  const second = trial();
  for (const id of [FAILURE, SUCCESS]) assert.notEqual(second.build_digest[id], first.build_digest[id]);
  assert.equal(trial({ affected: true }).outcome, 'nothing_affected');
  changeCode(repo, BEFORE, 'Tidy the handler');
  tools.dockerImages(held({ [FAILURE]: 'third' }));
  const third = trial({ affected: true });
  assert.deepEqual([ids(third.cases), third.affected, ids(third.not_run)], [[FAILURE], [changedSince(FAILURE, second)], [SUCCESS]]);
  assert.notEqual(third.build_digest[FAILURE], second.build_digest[FAILURE]);

  // With another agent or another model, no earlier run ran either package
  // that way, whatever it built: no reference, on these images and on new
  // ones alike.
  for (const images of [{ [FAILURE]: 'third' }, { '*': 'fourth' }]) {
    tools.dockerImages(held(images));
    for (const options of [{ agent: 'synthetic.other:Agent' }, { model: 'synthetic/m1', ...APPROVAL }]) {
      const other = trial({ affected: true, ...options });
      assert.deepEqual([other.outcome, other.affected], ['all_affected', [FAILURE, SUCCESS].map((id) => ({ case: id, reasons: ['no_reference'] }))], JSON.stringify([images, options]));
    }
  }
});

// What the warning of a build identity that changed on the same code says
// after the packages are named: of an image that is another, and of how
// long the packages count as affected.
const ANOTHER_IMAGE = 'Another image from the same code comes from something Git does not see in what the image copies (a file Git ignores, a file under .genesis or openspec that .dockerignore does not leave out, an empty folder, or permission bits Git does not record), from the .git folder, which an image that copies the whole project holds unless .dockerignore leaves it out and which a commit, a git add or Git refreshing its index changes, from Docker\'s images or build cache having been removed, or from a build that follows something besides its files, such as a base image named by a tag.';
const UNTIL_REFERENCE = 'Such a package counts as affected (build_changed) until a run holds complete results under its new identity: a run that completes with a result of every gating check sets a new reference for each package it runs, and a full run does so for all of them.';
const sameCodeSaid = (result) => result.warnings.filter((entry) => entry.includes('changed although the code did not'));

test('when a build gives another image although the code did not change, the package says so and the result warns once, until a run holds results under the new identity', (t) => {
  const project = based(t);
  const { repo, tools, base } = project;
  const said = sameCodeSaid;
  // The baseline ran this very code. Every build now gives an image no run
  // has seen, as after the images or the build cache were removed.
  tools.dockerImages(held({ '*': 'rebuilt' }));
  const before = traces(project);
  const all = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([all.outcome, all.affected], ['all_affected', IDS.map((id) => changedSince(id, base, { same_code: true }))]);
  assert.equal(all.summary, `Every package that is ready is affected (${IDS.map((id) => `${id}: build_changed`).join(', ')}), so --affected would run them all and nothing was run. \`run start\` runs the same packages as a full run.`);
  // One warning for all of them, with the run that ran this code, the
  // service of each package whose image is another, what can give another
  // image from the same code, and what sets new references.
  assert.deepEqual(said(all), [`The build identity of ${IDS.join(', ')} changed although the code did not: ${base.run_id} ran this very code, and the code is what Git sees of the application. The builds of ${IDS.map((id) => `${id} (main)`).join(', ')} give other images now. ${ANOTHER_IMAGE} ${UNTIL_REFERENCE}`]);
  assert.deepEqual(traces(project), before);

  // One package alone: it runs, the others keep the baseline as their
  // reference, and the run and its record carry the warning once.
  tools.dockerImages(held({ [SUCCESS]: 'rebuilt' }));
  const one = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([one.execution_status, ids(one.cases), one.affected, ids(one.not_run)], ['completed', [SUCCESS], [changedSince(SUCCESS, base, { same_code: true })], [FAILURE, TIMEOUT]]);
  assert.deepEqual(said(one), [`The build identity of ${SUCCESS} changed although the code did not: ${base.run_id} ran this very code, and the code is what Git sees of the application. The build of ${SUCCESS} (main) gives another image now. ${ANOTHER_IMAGE} ${UNTIL_REFERENCE}`]);
  assert.deepEqual(readRecord(one).run.warnings.filter((entry) => entry.includes('changed although the code did not')), said(one));
  // That run holds complete results under the new identity: it is the
  // reference now, and nothing more is said.
  const again = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([again.outcome, again.not_run.map((entry) => [entry.case, entry.reference]), said(again)],
    ['nothing_affected', [[FAILURE, base.run_id], [SUCCESS, one.run_id], [TIMEOUT, base.run_id]], []]);

  // Once the code changed, another image is what a change gives: the entry
  // names the run and its digest, and neither says that the code is the same.
  changeCode(repo, BEFORE3, 'Tidy the handler');
  tools.dockerImages(held({ [SUCCESS]: 'after the change' }));
  const changed = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([ids(changed.cases), changed.affected, said(changed)], [[SUCCESS], [changedSince(SUCCESS, one)], []]);
});

test('a file Git ignores changes the build identity on the same code, and the warning says which part is another: a host file handed to a container, or an image', (t) => {
  // "The same code" is what Git sees of the application. The build identity
  // covers more: every image copies lib/, where Git ignores one file, and
  // the successful submission is handed a folder Git ignores altogether.
  const { repo, root } = readyProject(t, { check: false, confirm: false, layout: 'project', copies: ['lib'] });
  const trial = (options = {}) => startRun(repo, CHANGE, { trial: true, ...options });
  const identityOf = (run, id) => readRecord(run).run.build_identity[id];
  const imagesOf = (run, id) => identityOf(run, id).images.map((entry) => [entry.service, entry.image]);
  const filesOf = (run, id) => identityOf(run, id).files.map((entry) => [entry.path, entry.digest]);
  writeFileSync(path.join(repo, '.gitignore'), 'data/\nlib/local.cfg\n');
  mkdirSync(path.join(repo, 'data'));
  writeFileSync(path.join(repo, 'data/settings.txt'), 'mode=first\n');
  writeFileSync(path.join(repo, 'lib/local.cfg'), 'mode=first\n');
  writeFileSync(path.join(root, 'evals', SUCCESS, 'environment/docker-compose.yaml'), `${projectCompose(SUCCESS)}    volumes:\n      - \${GENESIS_EDD_REPO}/data:/data:ro\n`);
  commit(repo, 'Mount the local data folder');
  const first = trial();
  assert.deepEqual([first.execution_status, first.identity[SUCCESS], first.identity[FAILURE]], ['completed', { decides: true, reasons: [] }, { decides: true, reasons: [] }], JSON.stringify(first));
  assert.equal(trial({ affected: true }).outcome, 'nothing_affected');

  // The mounted file changes. Git does not see it, so the code is the code
  // the first trial ran, and the build gives the image it gave there: only
  // the host file is another. The package runs, and nothing says that its
  // build gives another image or puts it down to a cleanup of Docker.
  writeFileSync(path.join(repo, 'data/settings.txt'), 'mode=second\n');
  const mounted = trial({ affected: true });
  assert.deepEqual([mounted.execution_status, ids(mounted.cases), ids(mounted.not_run)], ['completed', [SUCCESS], [FAILURE]], JSON.stringify(mounted));
  assert.deepEqual(mounted.affected, [changedSince(SUCCESS, first, { same_code: true })]);
  assert.deepEqual(imagesOf(mounted, SUCCESS), imagesOf(first, SUCCESS));
  assert.deepEqual([filesOf(first, SUCCESS).map(([file]) => file), filesOf(mounted, SUCCESS)[0][1] === filesOf(first, SUCCESS)[0][1]], [['project/data'], false]);
  assert.deepEqual(sameCodeSaid(mounted), [`The build identity of ${SUCCESS} changed although the code did not: ${first.run_id} ran this very code, and the code is what Git sees of the application. The host files handed to the containers of ${SUCCESS} (project/data) are others than in that run, and its images are the same. A host file that is another while the code is the same is something Git does not see: a file Git ignores, a file under .genesis or openspec, an empty folder, or permission bits Git does not record. ${UNTIL_REFERENCE}`]);
  assert.deepEqual(readRecord(mounted).run.warnings.filter((entry) => entry.includes('changed although the code did not')), sameCodeSaid(mounted));

  // The ignored file every image copies changes. No image or cache was
  // removed and the build gives the same image twice: the images are
  // others because of a file Git does not see, which the warning names
  // before the two causes Docker itself can be.
  writeFileSync(path.join(repo, 'lib/local.cfg'), 'mode=second\n');
  const copied = trial({ affected: true });
  assert.deepEqual([copied.outcome, copied.affected], ['all_affected', [changedSince(FAILURE, first, { same_code: true }), changedSince(SUCCESS, mounted, { same_code: true })]], JSON.stringify(copied));
  assert.deepEqual(sameCodeSaid(copied), [`The build identity of ${FAILURE}, ${SUCCESS} changed although the code did not: ${first.run_id}, ${mounted.run_id} ran this very code, and the code is what Git sees of the application. The builds of ${FAILURE} (main), ${SUCCESS} (main) give other images now. ${ANOTHER_IMAGE} ${UNTIL_REFERENCE}`]);
});

test('the summary of a run of the affected packages counts every package of the change that did not run, whatever kept it from running', (t) => {
  // The image of the first package copies lib/, and stays what it is.
  const { repo } = readyProject(t, { spec: 'three', unconnected: [TIMEOUT], confirm: false, layout: 'project', copies: { [FAILURE]: ['lib'] } });
  const base = startRun(repo, CHANGE, { baseline: true, expect: writeExpectations(repo, expectOf(BEFORE)) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  changeCode(repo, AFTER3, 'Send every notice as the Spec asks');
  const run = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([ids(run.cases), run.skipped.map((entry) => [entry.case, entry.reason]), ids(run.not_run)],
    [[SUCCESS], [[TIMEOUT, 'awaiting_integration'], [FAILURE, 'not_affected']], [FAILURE]]);
  // One of three ran: the package that is not connected did not run either.
  assert.equal(run.summary, 'ran 1 of 3 packages; 2 not run; this is not a pass');
});

test('a trial of the affected packages only does not record that every gating check passed', (t) => {
  // The image of the successful submission copies lib/, and stays what it is.
  const { repo } = readyProject(t, { layout: 'project', copies: { [SUCCESS]: ['lib'] } });
  setResults(repo, everyCheck('pass'));
  const full = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual([full.scope, full.verdict, full.trial_gating_passed], ['full', 'unverified', true]);
  changeCode(repo, everyCheck('pass'), 'Stop the success notice when a submission fails');
  const trial = startRun(repo, CHANGE, { trial: true, affected: true });
  assert.deepEqual([trial.scope, ids(trial.cases), ids(trial.not_run), trial.cases[0].gating], ['partial', [FAILURE], [SUCCESS], { pass: 1, fail: 0, unknown: 0 }]);
  // One of two packages ran: the checks of the other have no result here.
  assert.ok(!('trial_gating_passed' in trial) && !('trial_gating_passed' in readRecord(trial).run), JSON.stringify(Object.keys(trial)));
});

test('with some packages affected, --affected runs exactly those, records the others as not run, never passes and counts no iteration', (t) => {
  // Only the timeout fails before the change; the image of the first
  // package copies lib/ and stays what it is whatever the application
  // holds, and the other two copy app/.
  const start = { [FAILURE]: { c1: 'pass' }, [SUCCESS]: { c1: 'pass', c2: 'pass' }, [TIMEOUT]: { c1: 'fail' } };
  const project = based(t, { results: start, copies: { [FAILURE]: ['lib'] } });
  const { repo, runs, tools, base } = project;
  startLoop(repo, CHANGE);
  changeCode(repo, AFTER3, 'Send a retry notice when a submission times out');
  const calls = tools.runs().length;
  // Three builds of more than a second each: the run's minutes count them.
  tools.dockerBuildWait(1200);
  const run = startRun(repo, CHANGE, { affected: true });
  tools.dockerBuildWait(0);
  assert.deepEqual([run.execution_status, run.scope, run.selection, run.role], ['completed', 'partial', 'affected', null]);
  // The package the baseline shows failing runs first, though it is the
  // last of the three.
  assert.deepEqual(ids(run.cases), [TIMEOUT, SUCCESS]);
  assert.deepEqual(tools.runs().slice(calls).map(packageOf), [TIMEOUT, SUCCESS]);
  assert.deepEqual(run.affected, [changedSince(TIMEOUT, base), changedSince(SUCCESS, base)]);
  const notRun = [{ ...leftOut(FAILURE, base.run_id, base.build_digest[FAILURE]), earlier: [{ run_id: base.run_id, attempt: 1, check: 'c1', result: 'pass' }] }];
  assert.deepEqual([run.not_run, run.skipped], [notRun, notRun]);
  // Every gating check that ran passed, and it is still no pass.
  assert.equal(run.summary, 'ran 2 of 3 packages; 1 not run; this is not a pass');
  assert.deepEqual([run.verdict, run.unverified_by, run.acceptable, run.in_loop], ['unverified', ['partial'], false, true]);
  assert.deepEqual([run.compare_gating.holds, run.compare_gating.violated], [3, 0]);
  assert.equal(run.report, undefined);
  assertNoRoutes(run);

  // The record: a partial run that names how it chose. The package that
  // did not run is in no result and in no comparison; its build identity
  // is recorded with the others.
  const { run: record, compare } = readRecord(run);
  assert.deepEqual([record.scope, record.selection, record.verdict, record.skipped], ['partial', 'affected', 'unverified', notRun]);
  assert.deepEqual(ids(record.cases), [TIMEOUT, SUCCESS]);
  assert.deepEqual([...new Set(compare.results.map((entry) => entry.case))], [TIMEOUT, SUCCESS]);
  assert.deepEqual(Object.keys(record.environment_ref.attempts_by_case), [TIMEOUT, SUCCESS]);
  assert.deepEqual([Object.keys(record.build_digest), record.build_digest[FAILURE]], [IDS, base.build_digest[FAILURE]]);
  assert.ok(!('selection_check' in record) && !('selection_check' in run));
  // The run index lists only the packages that run.
  const entry = indexOf(runs).find((item) => item.run_id === run.run_id && item.event === 'start');
  assert.deepEqual([entry.scope, entry.selection, entry.cases, Object.keys(entry.gating), Object.keys(entry.attempts), Object.keys(entry.build_digest)],
    ['partial', 'affected', [TIMEOUT, SUCCESS], [TIMEOUT, SUCCESS], [TIMEOUT, SUCCESS], IDS]);

  // The loop: no iteration, no run that can be accepted, and its minutes
  // count, the builds among them.
  let status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.partial_runs, status.runs, status.loop.used.iterations, status.situation.code], [1, [], 0, 'open']);
  assert.ok(record.usage.identity_seconds >= 3.6 && record.usage.minutes >= 0.1, JSON.stringify(record.usage));
  assert.equal(status.loop.used.run_minutes, record.usage.minutes);
  assert.throws(() => acceptLoop(repo, CHANGE, { run: run.run_id, ...CONSENT }), refusedWith('run_unknown'));

  // A failure of a package it ran is a failure of that code like any other.
  changeCode(repo, { ...AFTER3, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'Break the successful submission');
  const broken = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([broken.verdict, ids(broken.cases), broken.failures_count], ['fail', [TIMEOUT, SUCCESS], { cases: [SUCCESS] }]);
  assert.deepEqual(ids(broken.not_run), [FAILURE]);
  const spec = record.spec_snapshot.sha256;
  const failures = () => sameCodeResults(repo, runs, spec).filter((item) => item.run_id === broken.run_id && item.result === 'fail').map((item) => [item.case, item.check, item.scope]);
  assert.deepEqual(failures(), [[SUCCESS, 'c1', 'partial']]);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.partial_runs, status.loop.used.iterations], [2, 0]);
  assert.ok(Math.abs(status.loop.used.run_minutes - (record.usage.minutes + broken.usage.minutes)) < 0.11, JSON.stringify(status.loop.used));

  // Once its record is lost, it fails the packages it was going to run, and
  // only those: the package it left out has no result there to lose.
  rmSync(broken.directory, { recursive: true });
  const lost = readRuns(runs).find((item) => item.run_id === broken.run_id);
  assert.deepEqual([lost.lost, lost.scope, lost.selection, ids(lost.cases)], [true, 'partial', 'affected', [TIMEOUT, SUCCESS]]);
  assert.deepEqual(failures(), [[TIMEOUT, 'c1', 'partial'], [SUCCESS, 'c1', 'partial'], [SUCCESS, 'c2', 'partial']]);
});

test('among the affected packages, one with a failure in the ledger runs before one without', (t) => {
  const project = based(t, { results: AFTER3, copies: { [TIMEOUT]: ['lib'] } });
  const { repo, tools, base } = project;
  changeCode(repo, { ...AFTER3, [SUCCESS]: { c1: 'fail', c2: 'pass' } }, 'Break the successful submission');
  const failed = startRun(repo, CHANGE);
  assert.deepEqual([failed.scope, failed.verdict], ['full', 'fail']);
  changeCode(repo, AFTER3, 'Mend the successful submission');
  const calls = tools.runs().length;
  const run = startRun(repo, CHANGE, { affected: true });
  // No package failed at the baseline; the one that failed since runs first.
  assert.deepEqual(ids(run.cases), [SUCCESS, FAILURE]);
  assert.deepEqual(tools.runs().slice(calls).map(packageOf), [SUCCESS, FAILURE]);
  // The package left out names the latest run that holds its results.
  assert.deepEqual(run.not_run, [{ ...leftOut(TIMEOUT, failed.run_id, base.build_digest[TIMEOUT]),
    earlier: [{ run_id: base.run_id, attempt: 1, check: 'c1', result: 'pass' }, { run_id: failed.run_id, attempt: 1, check: 'c1', result: 'pass' }] }]);
  // Outside a loop it is a comparison, and it is no pass either.
  assert.deepEqual([run.verdict, run.in_loop, run.summary], ['unverified', false, 'ran 2 of 3 packages; 1 not run; this is not a pass']);
});

test('a package whose build identity does not decide always runs, whatever earlier runs hold', (t) => {
  // Nothing but the package's own files changes here, so every image stays
  // what it is from one run to the next.
  const { repo, root, tools } = readyProject(t, { check: false, layout: 'project' });
  const environment = path.join(root, 'evals', SUCCESS, 'environment');
  const compose = path.join(environment, 'docker-compose.yaml');
  // Its Compose file as the project wrote it: main built from the project.
  const sealed = projectCompose(SUCCESS);
  const trial = (options = {}) => startRun(repo, CHANGE, { trial: true, ...options });
  for (const [reason, text, dockerfile = projectDockerfile()] of [
    ['image_unpinned', `${sealed}  store:\n    image: postgres:16\n    network_mode: none\n`],
    ['compose_variable', `${sealed}    environment:\n      - SYNTHETIC=\${SYNTHETIC_HOST_VALUE}\n`],
    ['not_sealed', sealed.replace('    network_mode: none\n', '')],
    // Its own Dockerfile in its own folder: an image that takes nothing
    // from the project, and so cannot follow the code.
    ['no_project_input', 'services:\n  main:\n    network_mode: none\n', OWN_DOCKERFILE],
  ]) {
    writeFileSync(compose, text);
    writeFileSync(path.join(environment, 'Dockerfile'), dockerfile);
    // A complete run of both packages, on these images.
    const full = trial();
    assert.deepEqual([full.execution_status, ids(full.cases)], ['completed', [FAILURE, SUCCESS]], reason);
    const run = trial({ affected: true });
    assert.deepEqual([run.execution_status, ids(run.cases), run.affected], ['completed', [SUCCESS], [{ case: SUCCESS, reasons: [reason] }]], reason);
    assert.deepEqual(run.not_run.map((entry) => [entry.case, entry.reference]), [[FAILURE, full.run_id]], reason);
  }
  // A build that gives no image is such a reason too.
  writeFileSync(compose, sealed);
  writeFileSync(path.join(environment, 'Dockerfile'), projectDockerfile());
  tools.dockerImages({ [SUCCESS]: 'fail' });
  trial();
  const unbuilt = trial({ affected: true });
  assert.deepEqual([ids(unbuilt.cases), unbuilt.affected, unbuilt.build_digest[SUCCESS]], [[SUCCESS], [{ case: SUCCESS, reasons: ['build_failed'] }], null]);
  // With nothing against its identity and a complete run behind it, the
  // package is left out like the other.
  tools.dockerImages({});
  trial();
  assert.equal(trial({ affected: true }).outcome, 'nothing_affected');
});

// Points GENESIS_EDD_HARBOR at a Harbor that reports another version and
// otherwise runs the fake one; tools.harbor(true) goes back to the fake.
function harborVersion(tools, version) {
  const file = path.join(tools.directory, 'harbor-version.mjs');
  writeFileSync(file, `import { spawnSync } from 'node:child_process';
const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write(${JSON.stringify(`${version}\n`)}); process.exit(0); }
process.exit(spawnSync(process.execPath, [${JSON.stringify(FAKE_HARBOR)}, ...argv], { stdio: 'inherit' }).status ?? 1);
`);
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([process.execPath, file]);
}

test('a run is a reference only when it is complete and ran the same package the same way: an unknown, a run that moved, another agent, model, Harbor version, package or Spec export gives none', (t) => {
  const project = based(t);
  const { repo, tools } = project;
  // Each case starts on images no run has seen, so only the run it makes
  // can be a reference, and only for the one package that run ran.
  let label = 0;
  const fresh = () => tools.dockerImages(held({ '*': `image-${label += 1}` }));
  const only = (options = {}) => {
    const run = startRun(repo, CHANGE, { case: [SUCCESS], ...options });
    assert.equal(run.execution_status, 'completed', JSON.stringify(run));
    return run;
  };
  // Whether --affected takes a run as the reference of the package it ran.
  const referenceNow = (options = {}) => {
    const result = startRun(repo, CHANGE, { affected: true, ...options });
    if (result.outcome === 'all_affected') {
      // Each is affected for one of the two reasons of an identity that
      // decides: its build changed, or no earlier run ran it this way.
      assert.deepEqual(result.affected.map((entry) => [entry.case, ['build_changed', 'no_reference'].includes(entry.reasons.join())]), IDS.map((id) => [id, true]));
      return null;
    }
    assert.deepEqual([ids(result.cases), ids(result.not_run)], [[FAILURE, TIMEOUT], [SUCCESS]], JSON.stringify(result));
    return result.not_run[0].reference;
  };

  // A complete partial run is one.
  fresh();
  const complete = only();
  assert.equal(referenceNow(), complete.run_id);

  // A gating check without a result in one attempt.
  fresh();
  setResults(repo, { ...BEFORE3, [SUCCESS]: { c1: 'pass' } });
  const unknown = only();
  assert.deepEqual(unknown.cases[0].gating, { pass: 1, fail: 0, unknown: 1 });
  setResults(repo, BEFORE3);
  assert.equal(referenceNow(), null);

  // A run during which the code changed, though it was put back.
  fresh();
  // The same results, written another way while the package runs.
  harborWhile(t, SUCCESS, 'app/results.json', `${JSON.stringify(BEFORE3)}\n`);
  const moved = only();
  tools.harbor(true);
  assert.equal(readRecord(moved).run.code_changed_during_run, true);
  assert.equal(referenceNow(), null);

  // Another agent, another model, another Harbor version.
  fresh();
  assert.equal(readRecord(only({ agent: 'synthetic.other:Agent' })).run.environment_ref.agent, 'synthetic.other:Agent');
  assert.equal(referenceNow(), null);
  fresh();
  assert.equal(readRecord(only({ model: 'synthetic/m1' })).run.environment_ref.model, 'synthetic/m1');
  assert.equal(referenceNow(), null);
  fresh();
  harborVersion(tools, 'harbor 9.9.9 (fake)');
  assert.equal(readRecord(only()).run.environment_ref.harbor, 'harbor 9.9.9 (fake)');
  tools.harbor(true);
  assert.equal(referenceNow(), null);

  // The same build of another version of the package.
  fresh();
  only();
  changePackage(project, SUCCESS);
  assert.equal(referenceNow(), null);
  // And after it ran as it is now, a new Spec export starts from nothing.
  const again = only();
  assert.equal(referenceNow(), again.run_id);
  fresh();
  startRun(repo, CHANGE, { trial: true });
  assert.equal(startRun(repo, CHANGE, { trial: true, affected: true }).outcome, 'nothing_affected');
  writeSpec(repo, SPECS.three.replace('revision: 1', 'revision: 2'));
  exportSpec(repo, CHANGE);
  assert.deepEqual(rebindEval(repo, CHANGE).stale, []);
  assert.equal(referenceNow({ trial: true }), null);
});

test('--affected is refused with --case, --baseline and --unavailable, and when the full run that is due is the final run', (t) => {
  const project = finalsLoop(t);
  const { repo } = project;
  for (const [options, flags] of [[{ case: [FAILURE] }, ['--case']], [{ baseline: true }, ['--baseline']], [{ unavailable: 'no_implementation' }, ['--unavailable']],
    [{ baseline: true, unavailable: 'no_implementation', case: [FAILURE] }, ['--case', '--baseline', '--unavailable']]]) {
    const gap = refusedBeforeRun(project, { affected: true, ...options }, 'affected_flag_conflict');
    assertGapShape(gap, { kind: 'artifact', owner: 'agent', layer: 'package', flags });
    // It says what --affected picks: not only packages that changed.
    assert.match(gap.message, /those whose build identity does not decide, and those with no earlier run that holds complete results under it/);
  }
  const called = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--affected', '--case', FAILURE]);
  assert.deepEqual([called.status, called.json.gaps.map((gap) => gap.code)], [1, ['affected_flag_conflict']]);
  assertNoRoutes(called.json.gaps, 'gaps');

  // A final run follows the plan for every package.
  const screen = passingScreen(project);
  assert.equal(loopStatus(repo, CHANGE).situation.code, 'final_run_due');
  const gap = refusedBeforeRun(project, { affected: true }, 'affected_final_run');
  assertGapShape(gap, { kind: 'artifact', owner: 'agent', layer: 'loop', final_of: screen.run_id });
  // The plain run is that final run.
  const final = startRun(repo, CHANGE);
  assert.deepEqual([final.role, final.scope], ['final', 'full']);
});

test('--affected asks for the cost approval of the packages it runs, and for none when it runs nothing', (t) => {
  // The image of the successful submission copies lib/, the other app/.
  const project = readyProject(t, { check: false, confirm: false, model: 'synthetic/m1', layout: 'project', copies: { [SUCCESS]: ['lib'] } });
  const { repo } = project;
  // No checks confirmation records the user's plan, so a run that calls the
  // model needs the user's approval.
  refusedBeforeRun(project, { trial: true }, 'cost_unapproved');
  const full = startRun(repo, CHANGE, { trial: true, ...APPROVAL });
  assert.equal(full.execution_status, 'completed', JSON.stringify(full));
  // Nothing is affected: nothing runs, so there is nothing to approve.
  assert.equal(startRun(repo, CHANGE, { trial: true, affected: true }).outcome, 'nothing_affected');
  // One package is, once a file its image copies changed: the run is
  // refused before any record, and with the approval it runs that package
  // alone.
  writeFileSync(path.join(repo, 'lib/synthetic.txt'), 'Synthetic content of lib/, changed.\n');
  const gap = refusedBeforeRun(project, { trial: true, affected: true }, 'cost_unapproved');
  assert.deepEqual(gap.model, 'synthetic/m1');
  const run = startRun(repo, CHANGE, { trial: true, affected: true, ...APPROVAL });
  assert.deepEqual([ids(run.cases), ids(run.not_run), run.cost_approval.by], [[SUCCESS], [FAILURE], APPROVAL.approvedBy]);
});

test('a run limited with --case is what it was: it names its packages itself, and says so', (t) => {
  const project = based(t);
  const { repo, runs } = project;
  const run = startRun(repo, CHANGE, { case: [FAILURE] });
  assert.deepEqual([run.scope, run.selection, ids(run.cases), run.unverified_by], ['partial', 'case', [FAILURE], ['partial']]);
  assert.deepEqual(run.skipped, [{ case: SUCCESS, reason: 'not_selected' }, { case: TIMEOUT, reason: 'not_selected' }]);
  assert.ok(!('not_run' in run) && !('summary' in run) && !('affected' in run), JSON.stringify(Object.keys(run)));
  assert.deepEqual([readRecord(run).run.selection, indexOf(runs).find((item) => item.run_id === run.run_id && item.event === 'start').selection], ['case', 'case']);
  // Images that all stay the same do not keep a named package from running.
  commit(repo, 'Commit the expectations');
  const again = startRun(repo, CHANGE, { case: [FAILURE] });
  assert.deepEqual([again.execution_status, ids(again.cases)], ['completed', [FAILURE]]);
});
