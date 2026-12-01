// Loop tests of runs of the affected packages only (`run start --affected`):
// what loop status and workflow status say of them, and the selection check
// every full run makes, whose miss ends --affected for its loop and changes
// nothing else. Loop status, workflow status and the command say the same
// of a miss, whatever became of the loop's records. The projects here have
// the documented layout, their images built from the project, unless a
// test says otherwise.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readRuns, startRun } from '../src/run.js';
import { abandonChange, acceptLoop, loopStatus } from '../src/loop.js';
import { workflowStatus } from '../src/workflow.js';
import { AFTER, CHANGE, actionOf, allowedActions, assertGapShape, commit, readRecord, readyProject, writeExpectations } from './helpers/edd.js';
import { BROKEN, EXPECT, FAILURE, SUCCESS, changeCode, finalsLoop, fullRun, liveLoop, loopPath, passingScreen, refusedBeforeRun, reviewRun } from './helpers/loop.js';
import { CONSENT, startLoop } from './helpers/run.js';

// What readyProject takes for images that copy lib/ and not app/: they stay
// what they are whatever the application holds, as for a project whose
// images do not copy the code a change edits.
const HELD = { copies: ['lib'] };
const affectedAction = (status) => actionOf(status, 'run', 'start', '--affected');
// The plain head run among the actions: run start with no flag of its own.
const headAction = (status) => status.actions.find((entry) => entry.command[0] === 'run' && entry.command[1] === 'start' && !entry.command.some((word) => word.startsWith('--') && word !== '--repo'));

// A ready project in a loop, whose baseline ran on images built from the
// project: by default every image copies app/ and follows the application.
// options are more options of readyProject, such as copies; images is what
// the fake Docker is told to answer in place of that.
function looped(t, { images = {}, ...options } = {}) {
  const project = readyProject(t, { layout: 'project', ...options });
  project.tools.dockerImages(images);
  const base = startRun(project.repo, CHANGE, { baseline: true, expect: writeExpectations(project.repo, EXPECT) });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  const started = startLoop(project.repo, CHANGE);
  return { ...project, base, started };
}

test('loop status lists the partial runs since the latest full run, and workflow status offers the run of the affected packages beside the head run', (t) => {
  // The image of the successful submission copies lib/, and stays what it is.
  const project = looped(t, { copies: { [SUCCESS]: ['lib'] } });
  const { repo, tools, base } = project;
  let status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.partial_runs, status.partial_since_full, status.selection], [0, [], { misses: [], blocked_by: [] }]);

  // The action: the agent's, never needed and never the suggestion, allowed
  // where the head run is, since the baseline could serve as a reference.
  const builds = tools.dockerBuilds().length;
  let flow = workflowStatus(repo, CHANGE);
  const action = affectedAction(flow);
  assert.deepEqual([action.command, action.by, action.allowed, action.blocked_by, action.needed, action.in_loop, action.spends],
    [['run', 'start', CHANGE, '--repo', repo, '--affected'], 'agent', true, [], false, true, 'loop_budget']);
  assert.deepEqual(action.never, ['pass', 'accepted run', 'iteration']);
  // The note says what it runs: not only the packages a change touched.
  assert.match(action.note, /^runs the packages the CLI cannot show to be out of the change's reach: those whose build identity does not decide \(.*\) and those with no earlier run that holds complete results under it\./);
  assert.match(action.note, /never passes/);
  assert.match(action.note, /The command itself reports which packages it would run/);
  assert.equal(headAction(flow).allowed, true);
  assert.deepEqual(flow.suggestion.command, headAction(flow).command);
  assert.ok(allowedActions(flow).includes('run start --affected'), JSON.stringify(allowedActions(flow)));
  assert.deepEqual([flow.layers.loop.partial_runs, flow.layers.loop.partial_since_full, flow.layers.loop.selection], [0, [], { misses: [], blocked_by: [] }]);
  // Neither status built anything to say so.
  assert.equal(tools.dockerBuilds().length, builds);

  // A run of the affected package, then one of a named package.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const affected = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([affected.scope, affected.cases.map((item) => item.id), affected.not_run.map((entry) => [entry.case, entry.reference])],
    ['partial', [FAILURE], [[SUCCESS, base.run_id]]]);
  const named = startRun(repo, CHANGE, { case: [SUCCESS] });
  status = loopStatus(repo, CHANGE);
  const since = [{ run_id: affected.run_id, selection: 'affected', cases: [FAILURE], checks: 1 }, { run_id: named.run_id, selection: 'case', cases: [SUCCESS], checks: 2 }];
  assert.deepEqual([status.partial_runs, status.partial_since_full, status.runs, status.loop.used.iterations], [2, since, [], 0]);
  // No partial run moved the loop on: the full run is still what is due.
  assert.equal(status.situation.code, 'open');
  assert.deepEqual(status.suggestion.command, headAction(flow).command);
  flow = workflowStatus(repo, CHANGE);
  assert.deepEqual(flow.layers.loop.partial_since_full, since);
  assert.deepEqual(flow.suggestion.command, headAction(flow).command);

  // A full run starts the list again; the count stays.
  const full = fullRun(repo);
  assert.equal(full.verdict, 'pass');
  status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.partial_runs, status.partial_since_full, status.runs.length, status.loop.used.iterations], [2, [], 1, 1]);
  // Each of the three runs built both images, each build twice.
  assert.equal(tools.dockerBuilds().length, builds + 3 * 2 * 2);
});

test('workflow status does not offer --affected while no run could be a reference, where the head run is refused, or for the final run', (t) => {
  // A baseline whose builds gave no image recorded no build identity.
  const project = looped(t, { images: { '*': 'fail' } });
  const { repo, tools, base } = project;
  assert.deepEqual(Object.values(base.build_digest), [null, null]);
  let flow = workflowStatus(repo, CHANGE);
  assert.deepEqual([affectedAction(flow).allowed, affectedAction(flow).blocked_by, headAction(flow).allowed], [false, ['no_reference'], true]);
  // The command would find every package affected, and runs nothing.
  assert.equal(startRun(repo, CHANGE, { affected: true }).outcome, 'all_affected');
  // Once a run recorded one, it is offered.
  tools.dockerImages({});
  changeCode(repo, BROKEN, 'A first try');
  fullRun(repo);
  assert.equal(affectedAction(workflowStatus(repo, CHANGE)).allowed, true);
  // With Docker down neither run is.
  tools.docker(false);
  flow = workflowStatus(repo, CHANGE);
  assert.deepEqual([affectedAction(flow).blocked_by, headAction(flow).blocked_by], [['docker_unavailable'], ['docker_unavailable']]);
  tools.docker(true);

  // In a loop whose plan needs a final run, the final run is the plain one.
  const finals = finalsLoop(t, { layout: 'project' });
  passingScreen(finals);
  flow = workflowStatus(finals.repo, CHANGE);
  assert.deepEqual([affectedAction(flow).allowed, affectedAction(flow).blocked_by, headAction(flow).allowed, headAction(flow).role], [false, ['affected_final_run'], true, 'final']);
});

test('packages whose environment takes nothing from the project are never left out, never judged by the selection check and never shown as failing on the same build', (t) => {
  // The synthetic packages as they are by default: each builds its own
  // Dockerfile in its own folder, so its image is the same whatever the
  // code is, and its result reaches the test some other way.
  const project = looped(t, { layout: 'own' });
  const { repo, tools, base } = project;
  const none = { [FAILURE]: null, [SUCCESS]: null };
  const all = [FAILURE, SUCCESS].map((id) => ({ case: id, reasons: ['no_project_input'] }));
  assert.deepEqual(base.build_digest, none);
  // No run recorded a build digest, so none could be a reference: workflow
  // status does not offer the run of the affected packages, and the command
  // finds every package affected on the very code the baseline ran.
  const offered = () => { const action = affectedAction(workflowStatus(repo, CHANGE)); return [action.allowed, action.blocked_by]; };
  assert.deepEqual(offered(), [false, ['no_reference']]);
  const same = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([same.outcome, same.affected, same.not_run], ['all_affected', all, []]);

  // The code changes and a result with it, from fail to pass, on images
  // that are what they were. With a build digest that would be a miss;
  // here no package is judged, and nothing is said of a build identity.
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.deepEqual([run.verdict, run.build_digest, run.selection_check], ['pass', none, { judged: [], misses: [] }]);
  assert.deepEqual(readRecord(run).run.build_identity[FAILURE].images, readRecord(base).run.build_identity[FAILURE].images);
  assert.deepEqual(run.warnings.filter((entry) => entry.includes('build identity')), []);
  // The baseline's failure of that check was on other code and on the same
  // image, and it is not listed as a failure on the same build: the image
  // says nothing of what ran.
  const builds = tools.dockerBuilds().length;
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.same_build_failures, status.selection], [[], { misses: [], blocked_by: [] }]);
  assert.ok(!('same_build_failures' in status.must_show) && !('selection_misses' in status.must_show), JSON.stringify(Object.keys(status.must_show)));
  assert.deepEqual(status.warnings.filter((entry) => entry.includes('build identity')), []);
  assert.deepEqual(workflowStatus(repo, CHANGE).layers.loop.selection, { misses: [], blocked_by: [] });
  assert.equal(tools.dockerBuilds().length, builds);
  // After that full run it is as before: no reference, every package affected.
  assert.deepEqual(offered(), [false, ['no_reference']]);
  const after = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([after.outcome, after.affected], ['all_affected', all]);
  // The loop goes on as any other: only the review is missing.
  assert.deepEqual(status.gates.accept.map((entry) => entry.code), ['review_missing']);
});

test('a full run whose result changed although the build identity did not records a miss, shows it before acceptance, and ends --affected for that loop only', (t) => {
  // No image copies the application: each stays the same whatever it holds.
  const project = looped(t, HELD);
  const { repo, tools, base, started } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.deepEqual([run.verdict, run.build_digest], ['pass', base.build_digest]);
  // Both packages would have been left out with the baseline's results, and
  // one of those results is no longer true.
  const miss = { case: FAILURE, reference: base.run_id, checks: [{ check: 'c1', before: 'fail', after: 'pass',
    before_counts: { pass: 0, fail: 1, unknown: 0 }, after_counts: { pass: 1, fail: 0, unknown: 0 } }] };
  assert.deepEqual(run.selection_check, { judged: [FAILURE, SUCCESS], misses: [miss] });
  assert.deepEqual(readRecord(run).run.selection_check, run.selection_check);
  const said = run.warnings.filter((entry) => entry.includes('changed although the build identity of the package did not'));
  assert.deepEqual(said, [`${FAILURE}: the result of c1 (fail in ${base.run_id}, pass here) changed although the build identity of the package did not. A run of the affected packages only (--affected) would have left ${FAILURE} out with the earlier result.`]);
  assert.deepEqual(readRecord(run).run.warnings.filter((entry) => entry.includes('changed although')), said);

  let status = loopStatus(repo, CHANGE);
  const misses = [{ run_id: run.run_id, ...miss }];
  assert.deepEqual(status.selection, { misses, blocked_by: ['affected_miss'] });
  assert.deepEqual(status.must_show.selection_misses, misses);
  assert.ok(status.obligations.find((entry) => entry.kind === 'disclosure' && entry.before === 'acceptance').items.includes('selection_misses'));
  // It changes nothing else: the verdict, the tier, the loop and what an
  // acceptance waits for are what they were.
  assert.deepEqual([status.phase, status.loop.tier, status.unstable, status.ended, status.stop, status.runs.at(-1).verdict], ['live', started.loop.tier, [], null, null, 'pass']);
  assert.deepEqual(status.gates.accept.map((entry) => entry.code), ['review_missing']);
  assert.equal(status.gates.head_run, null);

  // The loop offers no run of the affected packages any more, and the
  // command refuses one before it builds anything.
  const flow = workflowStatus(repo, CHANGE);
  assert.deepEqual([affectedAction(flow).allowed, affectedAction(flow).blocked_by, headAction(flow).allowed], [false, ['affected_miss'], true]);
  assert.deepEqual([flow.layers.loop.selection, flow.must_show.selection_misses], [status.selection, misses]);
  const builds = tools.dockerBuilds().length;
  const gap = refusedBeforeRun(project, { affected: true }, 'affected_miss');
  assertGapShape(gap, { kind: 'technical', owner: 'agent', layer: 'loop', misses });
  refusedBeforeRun(project, { trial: true, affected: true }, 'affected_miss');
  assert.equal(tools.dockerBuilds().length, builds);
  // A named package still runs.
  assert.equal(startRun(repo, CHANGE, { case: [FAILURE] }).execution_status, 'completed');

  // The user accepts with the miss shown; a new loop starts without it.
  reviewRun(project, run.run_id);
  assert.equal(acceptLoop(repo, CHANGE, { run: run.run_id, ...CONSENT }).accepted.run_id, run.run_id);
  startLoop(repo, CHANGE);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.selection, { misses: [], blocked_by: [] });
  assert.equal(affectedAction(workflowStatus(repo, CHANGE)).allowed, true);
  assert.equal(startRun(repo, CHANGE, { affected: true }).outcome, 'nothing_affected');
});

test('a full run with the results its references had judges the packages and records no miss, and one whose images are all new judges nothing', (t) => {
  // Every image copies app/ and follows the application.
  const project = looped(t);
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const first = fullRun(repo);
  // New images: no package would have been left out, so none is judged.
  assert.deepEqual(first.selection_check, { judged: [], misses: [] });
  assert.deepEqual(first.warnings.filter((entry) => entry.includes('build identity')), []);
  // Other code with a change no image copies: the same images again, and
  // the same results.
  writeFileSync(path.join(repo, 'notes.txt'), 'Synthetic notes.\n');
  commit(repo, 'Add notes');
  const second = fullRun(repo);
  assert.deepEqual(second.build_digest, first.build_digest);
  assert.notEqual(readRecord(second).run.code_snapshot.digest, readRecord(first).run.code_snapshot.digest);
  assert.deepEqual(second.selection_check, { judged: [FAILURE, SUCCESS], misses: [] });
  assert.deepEqual(readRecord(second).run.selection_check, second.selection_check);
  // A change to what the images copy: new images again, and none is judged.
  changeCode(repo, AFTER, 'Tidy the handler');
  assert.deepEqual(fullRun(repo).selection_check, { judged: [], misses: [] });
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.selection, { misses: [], blocked_by: [] });
  assert.ok(!('selection_misses' in status.must_show), JSON.stringify(Object.keys(status.must_show)));
  assert.equal(workflowStatus(repo, CHANGE).actions.find((entry) => entry.command.includes('--affected')).allowed, true);
  // A partial run checks nothing.
  assert.ok(!('selection_check' in startRun(repo, CHANGE, { case: [FAILURE] })));
});

test('a miss is a miss whichever way the result went, and it stays beside the verdict of a failing run', (t) => {
  const project = looped(t, HELD);
  const { repo, base } = project;
  // The check that passed at the baseline fails now, on the same images.
  changeCode(repo, BROKEN, 'Break the successful submission');
  const run = fullRun(repo);
  assert.equal(run.verdict, 'fail');
  assert.deepEqual(run.selection_check.judged, [FAILURE, SUCCESS]);
  assert.deepEqual(run.selection_check.misses.map((miss) => [miss.case, miss.reference, miss.checks.map((entry) => [entry.check, entry.before, entry.after])]),
    [[FAILURE, base.run_id, [['c1', 'fail', 'pass']]], [SUCCESS, base.run_id, [['c1', 'pass', 'fail']]]]);
  assert.deepEqual(loopStatus(repo, CHANGE).selection.blocked_by, ['affected_miss']);
  // The failing run is a failing run: the miss is beside its verdict.
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.runs.at(-1).verdict, status.situation.code, status.must_show], ['fail', 'regression', null]);
});

test('a package whose build identity does not decide runs in every run of the affected packages, with nothing changed since the run that holds its results', (t) => {
  // The failed submission has a live dependency.
  const { repo, base } = liveLoop(t, 3, [FAILURE], { layout: 'project' });
  const run = startRun(repo, CHANGE, { affected: true });
  // The code and the images are the baseline's, which holds complete
  // results of both packages, and the live package runs again all the same.
  assert.deepEqual(run.build_digest, base.build_digest);
  assert.deepEqual([run.cases.map((item) => item.id), run.affected, run.not_run.map((entry) => [entry.case, entry.reference, entry.same_code])],
    [[FAILURE], [{ case: FAILURE, reasons: ['live_dependency'] }], [[SUCCESS, base.run_id, true]]]);
});

test('when every package has a live dependency, --affected runs nothing, and its summary says that such a package is affected every time', (t) => {
  const { repo, tools, runs } = liveLoop(t, 3, [FAILURE, SUCCESS], { layout: 'project' });
  const before = [tools.runs().length, readdirSync(runs).length];
  const run = startRun(repo, CHANGE, { affected: true });
  assert.deepEqual([run.outcome, run.execution_status, run.affected], ['all_affected', 'not_run', [FAILURE, SUCCESS].map((id) => ({ case: id, reasons: ['live_dependency'] }))]);
  assert.equal(run.summary, `Every package that is ready is affected (${FAILURE}: live_dependency, ${SUCCESS}: live_dependency), so --affected would run them all and nothing was run. \`run start\` runs the same packages as a full run. `
    + 'Each of them declares a live dependency, and such a package is affected every time: what the dependency answers is part of no build, so no earlier result stands for a new run of it. --affected leaves out only packages without one; `--case` runs fewer.');
  assert.deepEqual([tools.runs().length, readdirSync(runs).length], before);
});

test('a package whose build identity does not decide is judged by no selection check, though it has a build digest and a run that holds its results under it', (t) => {
  // The failed submission has a live dependency; the images copy lib/ and
  // stay what they are while the application changes.
  const { repo, base } = liveLoop(t, 3, [FAILURE], { layout: 'project', ...HELD });
  assert.match(base.build_digest[FAILURE], /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(base.identity[FAILURE], { decides: false, reasons: ['live_dependency'] });
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.deepEqual([run.verdict, run.build_digest], ['pass', base.build_digest]);
  // Its result went from fail to pass on the same images, and that is no
  // miss: a run of the affected packages only would have run it.
  assert.deepEqual(run.selection_check, { judged: [SUCCESS], misses: [] });
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.selection.misses, status.selection.blocked_by], [[], []]);
  // Its build identity names all its containers are made of all the same,
  // so the baseline's failures on these images are shown as what they are.
  assert.deepEqual(status.same_build_failures.map((entry) => [entry.case, entry.check, entry.run_id, entry.attempt]), [1, 2, 3].map((attempt) => [FAILURE, 'c1', base.run_id, attempt]));
});

// What loop status, workflow status and the command each say of a miss:
// they agree, whichever way.
function saidOfMiss(project) {
  const { repo } = project;
  const status = loopStatus(repo, CHANGE);
  const action = affectedAction(workflowStatus(repo, CHANGE));
  let refusal = [];
  try { startRun(repo, CHANGE, { affected: true }); } catch (error) { refusal = (error.gaps ?? []).map((entry) => entry.code).filter((code) => code === 'affected_miss'); }
  return { status: status.selection.blocked_by, action: action.blocked_by.filter((code) => code === 'affected_miss'), command: refusal };
}
const REFUSED = { status: ['affected_miss'], action: ['affected_miss'], command: ['affected_miss'] };

test('a miss goes on refusing --affected in its loop when the record of the run that found it is lost', (t) => {
  const project = looped(t, HELD);
  const { repo, runs } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.deepEqual(run.selection_check.misses.map((miss) => miss.case), [FAILURE]);
  // The run index keeps the miss with the run's finish entry.
  const finish = readFileSync(path.join(runs, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    .find((entry) => entry.run_id === run.run_id && entry.event === 'finish');
  assert.deepEqual(finish.selection_check, run.selection_check);
  assert.deepEqual(saidOfMiss(project), REFUSED);

  rmSync(run.directory, { recursive: true });
  const lost = readRuns(runs).find((item) => item.run_id === run.run_id);
  assert.deepEqual([lost.lost, lost.selection_check], [true, run.selection_check]);
  changeCode(repo, AFTER, 'Tidy the handler');
  // The loop is the same loop, and nothing lifted what it found.
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.selection.misses, [{ run_id: run.run_id, lost: true, ...run.selection_check.misses[0] }]);
  assert.deepEqual(saidOfMiss(project), REFUSED);
  refusedBeforeRun(project, { affected: true }, 'affected_miss');
});

test('a miss found by a full trial made in the loop refuses --affected in that loop, and is shown before an acceptance', (t) => {
  const project = looped(t, HELD);
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  // A full trial of the loop: every package runs, it spends the loop's
  // budget, and its selection check finds the miss and warns of it.
  const trial = startRun(repo, CHANGE, { trial: true });
  assert.deepEqual([trial.scope, trial.role, trial.execution_status], ['full', 'trial', 'completed']);
  assert.deepEqual(trial.selection_check.misses.map((miss) => miss.case), [FAILURE]);
  assert.equal(trial.warnings.filter((entry) => entry.includes('changed although the build identity of the package did not')).length, 1);
  let status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.selection, { misses: [{ run_id: trial.run_id, trial: true, ...trial.selection_check.misses[0] }], blocked_by: ['affected_miss'] });
  assert.deepEqual(saidOfMiss(project), REFUSED);
  // A trial of the affected packages is refused like a head run of them.
  refusedBeforeRun(project, { trial: true, affected: true }, 'affected_miss');
  // The head run that follows has the trial as its reference and misses
  // nothing; the user still sees the trial's miss before they accept.
  const run = fullRun(repo);
  assert.deepEqual([run.verdict, run.selection_check.misses], ['pass', []]);
  status = loopStatus(repo, CHANGE);
  assert.deepEqual(status.must_show.selection_misses.map((miss) => [miss.run_id, miss.case]), [[trial.run_id, FAILURE]]);
});

test('after an acceptance, with loop.json gone, and until the user abandons the change, loop status, workflow status and the command agree on a miss', (t) => {
  const project = looped(t, HELD);
  const { repo } = project;
  changeCode(repo, AFTER, 'Stop the success notice when a submission fails');
  const run = fullRun(repo);
  assert.equal(run.selection_check.misses.length, 1);
  assert.deepEqual(saidOfMiss(project), REFUSED);
  reviewRun(project, run.run_id);
  acceptLoop(repo, CHANGE, { run: run.run_id, ...CONSENT });
  // The accepted loop is still the loop of this export: workflow status no
  // longer counts a head run as one of a running loop, and refuses the
  // run of the affected packages as the command does.
  assert.equal(loopStatus(repo, CHANGE).phase, 'done');
  const action = affectedAction(workflowStatus(repo, CHANGE));
  assert.deepEqual([action.in_loop, action.allowed], [false, false]);
  assert.deepEqual(saidOfMiss(project), REFUSED);

  // loop.json goes: the loop is known from its runs, and nothing changes.
  rmSync(loopPath(project));
  const status = loopStatus(repo, CHANGE);
  assert.deepEqual([status.accepted, status.selection.blocked_by], [true, ['affected_miss']]);
  assert.deepEqual(saidOfMiss(project), REFUSED);
  refusedBeforeRun(project, { affected: true }, 'affected_miss');

  // Once the user abandons the change, its runs are made outside any loop:
  // the miss is still listed, and refuses nothing.
  abandonChange(repo, CHANGE, { ...CONSENT, reason: 'The user drops this approach.' });
  const after = loopStatus(repo, CHANGE);
  assert.deepEqual([after.selection.misses.length, after.selection.blocked_by], [1, []]);
  assert.deepEqual(saidOfMiss(project), { status: [], action: [], command: [] });
});
