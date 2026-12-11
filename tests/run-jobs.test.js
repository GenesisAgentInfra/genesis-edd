// Run tests: packages that run at the same time (--jobs), the packages that
// run alone, the overlay that stops a trial's containers without a grace
// period, and the helper process that starts Harbor calls.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { ROOT, readJSON } from '../src/project.js';
import { composeFacts, validateEval } from '../src/eval.js';
import { checkEval, estimateRuns, planOf, readRuns, runTools, sameCodeResults, startRun } from '../src/run.js';
import { reviewEval } from '../src/confirm.js';
import { loopStatus } from '../src/loop.js';
import {
  BEFORE, CHANGE, FAKE_HARBOR, THREE_PACKAGES, cli, everyCheck, harborThen, harborWhile, readRecord, readyProject, setResults, writeExpectations,
} from './helpers/edd.js';
import { FAILURE, SUCCESS, runIds, scratch, startLoop, tree, valueOf } from './helpers/run.js';
import { passingScreen, resultsOutsideCode } from './helpers/loop.js';

const TIMEOUT = 'submit-timeout-s1';
const IDS = Object.keys(THREE_PACKAGES);
// The 'three' project before and after the change.
const BEFORE3 = { ...BEFORE, [TIMEOUT]: { c1: 'fail' } };
const AFTER3 = everyCheck('pass', THREE_PACKAGES);
const packageOf = (call) => path.basename(valueOf(call.argv, '-p'));
// No clock decides whether two calls ran at the same time. The fake Harbor
// says which calls each one ran beside, from the order they started and ended
// in, and tools.meet makes the calls that should overlap wait for each other.
const overlap = (a, b) => a.beside.includes(b.id);
// The pairs of calls that ran at the same time, as 'package+package', sorted.
const overlapping = (calls) => calls.flatMap((a, index) => calls.slice(index + 1).filter((b) => overlap(a, b))
  .map((b) => [packageOf(a), packageOf(b)].sort().join('+'))).sort();
// The last count Harbor runs, in the order they ended.
const lastRuns = (tools, count) => tools.runs().slice(-count);
const byPackage = (calls) => [...calls].sort((a, b) => packageOf(a).localeCompare(packageOf(b)));
// Every package of the 'three' project has to run beside the two others.
const ALL_MEET = Object.fromEntries(IDS.map((id) => [id, IDS.length]));
// The first two have to run beside each other.
const TWO_MEET = { [FAILURE]: 2, [SUCCESS]: 2 };
// The Harbor calls eval check makes for a package, in their order and as
// tools.meet names them: one for each fixture, then the probe.
const checkCalls = (root, id) => [...readJSON(path.join(root, 'evals', id, 'tests/checks.json')).fixtures.map((fixture) => `${id}/${fixture.name}`), `${id}/_probe`];
// What tools.meet takes so that the calls of every wave wait for each other,
// when the calls are taken jobs at a time in their order: each call gets the
// size of its wave, so none ends before all of its wave have started.
const wavesMeet = (calls, jobs) => Object.fromEntries(calls.map((call, index) => [call, Math.min(jobs, calls.length - Math.floor(index / jobs) * jobs)]));
const overlayOf = (call) => valueOf(call.argv, '--extra-docker-compose');
const composeFile = (root, id) => path.join(root, 'evals', id, 'environment/docker-compose.yaml');
const digestsOf = (repo) => validateEval(repo, CHANGE).cases.map(({ id, task_digest: task, run_digest: run, proof_digest: proof }) => [id, task, run, proof]);
// A case of a run result without what its attempts took.
const withoutUsage = ({ usage, ...item }) => item;

test('every Harbor call gets an overlay that stops main without a grace period, written in the call\'s own folder and in no package', (t) => {
  const { repo, root, tools } = readyProject(t);
  const kit = path.join(repo, '.genesis/edd/harness');
  const before = { digests: digestsOf(repo), packages: tree(path.join(root, 'evals')), kit: tree(kit) };
  const base = startRun(repo, CHANGE, { baseline: true });
  const head = startRun(repo, CHANGE);
  const trial = startRun(repo, CHANGE, { trial: true });
  // The fixtures and the probes of eval check, the baseline, the head run and the trial.
  const calls = tools.runs();
  const agents = new Set(calls.map((call) => valueOf(call.argv, '-a')));
  assert.ok(agents.has('genesis_fixture:FixtureAgent') && agents.has('nop') && agents.size === 3, [...agents].join(', '));
  for (const call of calls) {
    const file = overlayOf(call);
    assert.equal(file, path.join(path.dirname(valueOf(call.argv, '-o')), 'stop-grace.compose.yaml'), call.argv.join(' '));
    assert.ok(file.startsWith(path.join(root, 'runs') + path.sep) || file.startsWith(path.join(root, 'checks') + path.sep), file);
    assert.deepEqual(parse(readFileSync(file, 'utf8')), { services: { main: { stop_grace_period: '0s' } } });
  }
  for (const run of [base, head, trial]) {
    assert.deepEqual(readRecord(run).run.environment_ref.stop_grace, { period: '0s', kept: {} });
    for (const id of [FAILURE, SUCCESS]) assert.ok(existsSync(path.join(run.directory, id, 'stop-grace.compose.yaml')));
  }
  for (const id of [FAILURE, SUCCESS]) assert.deepEqual(readJSON(path.join(root, 'checks', id, 'check.json')).stop_grace, { period: '0s', kept: [] });
  // No package or kit file changed, and no digest did.
  assert.deepEqual({ digests: digestsOf(repo), packages: tree(path.join(root, 'evals')), kit: tree(kit) }, before);
});

test('the overlay names the other services of the package\'s compose file, and a service that sets its own stop_grace_period keeps it', (t) => {
  const { repo, root, tools } = readyProject(t, { confirm: false });
  writeFileSync(composeFile(root, FAILURE), `services:
  main:
    network_mode: none
  api:
    image: alpine:3.20
    network_mode: none
  db:
    image: alpine:3.20
    network_mode: none
    stop_grace_period: 5s
`);
  const digests = digestsOf(repo);
  const trial = startRun(repo, CHANGE, { trial: true });
  assert.equal(trial.execution_status, 'completed', JSON.stringify(trial));
  const [failure, success] = lastRuns(tools, 2);
  assert.deepEqual([packageOf(failure), packageOf(success)], [FAILURE, SUCCESS]);
  assert.deepEqual(parse(readFileSync(overlayOf(failure), 'utf8')), { services: { main: { stop_grace_period: '0s' }, api: { stop_grace_period: '0s' } } });
  assert.deepEqual(parse(readFileSync(overlayOf(success), 'utf8')), { services: { main: { stop_grace_period: '0s' } } });
  assert.deepEqual(readRecord(trial).run.environment_ref.stop_grace, { period: '0s', kept: { [FAILURE]: ['db'] } });
  assert.deepEqual(digestsOf(repo), digests);

  // eval check hands its fixtures and its probe the same overlay, and its record says so.
  const before = tools.runs().length;
  const check = checkEval(repo, CHANGE, { case: [FAILURE] });
  assert.equal(check.passed, true, JSON.stringify(check));
  const checked = tools.runs().slice(before);
  assert.ok(checked.length > 1);
  for (const call of checked) assert.deepEqual(Object.keys(parse(readFileSync(overlayOf(call), 'utf8')).services), ['main', 'api']);
  assert.deepEqual(readJSON(path.join(root, 'checks', FAILURE, 'check.json')).stop_grace, { period: '0s', kept: ['db'] });
  assert.deepEqual(digestsOf(repo).map(([id, task, run]) => [id, task, run]), digests.map(([id, task, run]) => [id, task, run]));

  // A package whose every service keeps its own gets no overlay.
  writeFileSync(composeFile(root, FAILURE), 'services:\n  main:\n    network_mode: none\n    stop_grace_period: 3s\n');
  const kept = startRun(repo, CHANGE, { trial: true });
  const own = lastRuns(tools, 2).find((call) => packageOf(call) === FAILURE);
  assert.ok(!own.argv.includes('--extra-docker-compose'), own.argv.join(' '));
  assert.ok(!existsSync(path.join(kept.directory, FAILURE, 'stop-grace.compose.yaml')));
  assert.deepEqual(readRecord(kept).run.environment_ref.stop_grace, { period: '0s', kept: { [FAILURE]: ['main'] } });

  // A service that extends one of the same file keeps a period only when one of them sets it.
  writeFileSync(composeFile(root, FAILURE), 'services:\n  main:\n    extends:\n      service: sealed\n  sealed:\n    image: alpine:3.20\n    network_mode: none\n');
  const extended = startRun(repo, CHANGE, { trial: true });
  assert.equal(extended.execution_status, 'completed', JSON.stringify(extended));
  const call = lastRuns(tools, 2).find((entry) => packageOf(entry) === FAILURE);
  assert.deepEqual(parse(readFileSync(overlayOf(call), 'utf8')), { services: { main: { stop_grace_period: '0s' }, sealed: { stop_grace_period: '0s' } } });
  assert.deepEqual(readRecord(extended).run.environment_ref.stop_grace, { period: '0s', kept: {} });
});

test('--jobs 1 runs the packages one after another and --jobs 2 two at a time, with the same results, verdict, comparison and order of cases', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'three', results: BEFORE3 });
  startRun(repo, CHANGE, { baseline: true });
  // One package still fails after the change, so the comparison holds both kinds.
  setResults(repo, { ...AFTER3, [SUCCESS]: { c1: 'pass', c2: 'fail' } });

  const one = startRun(repo, CHANGE, { jobs: 1 });
  const sequential = lastRuns(tools, 3);
  assert.deepEqual(sequential.map(packageOf), IDS);
  assert.deepEqual(overlapping(sequential), []);

  tools.meet(TWO_MEET);
  const two = startRun(repo, CHANGE, { jobs: 2 });
  tools.meet();
  const waves = lastRuns(tools, 3);
  // The first two packages ran together, and the third once both had ended.
  assert.deepEqual(overlapping(waves), [`${FAILURE}+${SUCCESS}`]);
  assert.deepEqual([packageOf(waves[2]), waves[2].beside], [TIMEOUT, []]);
  // Each package is a Harbor job of its own, with one attempt at a time and its own logs.
  assert.deepEqual(byPackage(waves).map((call) => [valueOf(call.argv, '-n'), valueOf(call.argv, '-o')]), IDS.map((id) => ['1', path.join(two.directory, id, 'logs')]));
  for (const id of IDS) assert.ok(readFileSync(path.join(two.directory, id, 'logs/harbor.log'), 'utf8').includes(`fake harbor: ${id} wrote 1 of 1 trials`));

  assert.deepEqual([one.execution_status, one.verdict, two.execution_status, two.verdict], ['completed', 'fail', 'completed', 'fail']);
  assert.deepEqual(two.cases.map(withoutUsage), one.cases.map(withoutUsage));
  assert.deepEqual(two.cases.map((item) => item.id), IDS);
  assert.deepEqual([two.compare, two.compare_gating, two.failures_count], [one.compare, one.compare_gating, one.failures_count]);
  const [first, second] = [readRecord(one), readRecord(two)];
  assert.deepEqual(second.compare.results, first.compare.results);
  assert.deepEqual(second.run.cases.map((item) => item.id), first.run.cases.map((item) => item.id));
  assert.deepEqual([first.run.environment_ref.jobs, first.run.environment_ref.jobs_from, first.run.environment_ref.ran_alone], [1, 'flag', []]);
  assert.deepEqual([second.run.environment_ref.jobs, second.run.environment_ref.jobs_from, second.run.environment_ref.ran_alone], [2, 'flag', []]);
  assert.deepEqual([one.jobs, two.jobs, two.ran_alone], [1, 2, []]);
});

test('without --jobs a run takes the CPUs Docker reports, at most 4, and 1 when Docker does not say', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'three' });
  const ranWith = (options = {}) => {
    const run = startRun(repo, CHANGE, { trial: true, ...options });
    const { jobs, jobs_from: from } = readRecord(run).run.environment_ref;
    assert.equal(run.jobs, jobs);
    return [jobs, from];
  };
  // The fake Docker reports one CPU unless a test says otherwise.
  assert.equal(runTools().cpus, 1);
  assert.deepEqual(ranWith(), [1, 'docker']);
  tools.dockerCpus(8);
  assert.equal(runTools().cpus, 8);
  assert.deepEqual(ranWith(), [4, 'docker']);
  tools.dockerCpus(null);
  assert.equal(runTools().cpus, null);
  assert.deepEqual(ranWith(), [1, 'fallback']);
  // The flag wins over what Docker reports.
  assert.deepEqual(ranWith({ jobs: 3 }), [3, 'flag']);

  tools.dockerCpus(2);
  tools.meet(TWO_MEET);
  assert.deepEqual(ranWith(), [2, 'docker']);
  tools.meet();
  assert.deepEqual(overlapping(lastRuns(tools, 3)), [`${FAILURE}+${SUCCESS}`]);
  // eval check takes the same default.
  assert.equal(checkEval(repo, CHANGE, { case: [FAILURE] }).jobs, 2);

  for (const jobs of [0, 1.5, Number.NaN]) {
    assert.throws(() => startRun(repo, CHANGE, { trial: true, jobs }), /--jobs is a whole number of 1 or more\./);
    assert.throws(() => checkEval(repo, CHANGE, { jobs }), /--jobs is a whole number of 1 or more\./);
  }
});

test('a package with a live dependency runs alone unless --jobs is given, and the record says why', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'three', live: [TIMEOUT], attempts: 1, results: BEFORE3 });
  tools.dockerCpus(4);
  tools.meet(TWO_MEET);
  const base = startRun(repo, CHANGE, { baseline: true });
  assert.equal(base.is_baseline, true, JSON.stringify(base));
  const { jobs, jobs_from: from, ran_alone: alone } = readRecord(base).run.environment_ref;
  assert.deepEqual([jobs, from, alone], [4, 'docker', [{ case: TIMEOUT, reasons: ['live_dependency'] }]]);
  assert.deepEqual(base.ran_alone, alone);
  assert.deepEqual(overlapping(lastRuns(tools, 3)), [`${FAILURE}+${SUCCESS}`]);

  // With --jobs the user lets it run beside the others.
  tools.meet(ALL_MEET);
  const head = startRun(repo, CHANGE, { jobs: 4 });
  assert.deepEqual(readRecord(head).run.environment_ref.ran_alone, []);
  assert.deepEqual(overlapping(lastRuns(tools, 3)), [`${FAILURE}+${SUCCESS}`, `${FAILURE}+${TIMEOUT}`, `${SUCCESS}+${TIMEOUT}`]);
});

// What in a package's compose file keeps it from running beside another.
const SHARED = {
  host_ports: 'services:\n  main:\n    network_mode: none\n  api:\n    image: alpine:3.20\n    ports: ["8080:80"]\n',
  container_name: 'services:\n  main:\n    network_mode: none\n    container_name: evaluated\n',
  image_name: 'services:\n  main:\n    build: .\n    image: evaluated:latest\n    network_mode: none\n',
  host_network: 'services:\n  main:\n    network_mode: none\n  api:\n    image: alpine:3.20\n    network_mode: host\n',
  host_mount: 'services:\n  main:\n    network_mode: none\n    volumes:\n      - ./state:/state\n',
  volume_name: 'services:\n  main:\n    network_mode: none\n    volumes:\n      - state:/state\nvolumes:\n  state:\n    name: evaluated-state\n',
  network_name: 'services:\n  main: {}\nnetworks:\n  default:\n    name: evaluated-net\n    internal: true\n',
};
// Other forms of the same: an image name on main, which Harbor builds from
// environment/Dockerfile; a volume that is a host path; the network of a
// container named outside the package; a network_mode a variable fills.
const ALSO_SHARED = [
  ['image_name', 'services:\n  main:\n    image: evaluated:latest\n    network_mode: none\n'],
  ['host_mount', 'services:\n  main:\n    network_mode: none\n    volumes:\n      - out:/out\nvolumes:\n  out:\n    driver_opts:\n      type: none\n      o: bind\n      device: /srv/evaluated\n'],
  ['host_network', 'services:\n  main:\n    network_mode: "container:shared-proxy"\n'],
  ['host_network', 'services:\n  main:\n    network_mode: "${NET:-host}"\n'],
];
// Eval validate already refuses a package whose compose file it cannot read
// in full, so no run takes one; were one to run, it would run alone.
const UNREAD = {
  compose_include: 'include:\n  - other.yaml\nservices:\n  main:\n    network_mode: none\n',
  compose_extends: 'services:\n  main:\n    network_mode: none\n    extends:\n      file: base.yaml\n      service: base\n',
  compose_unreadable: 'services: [main\n',
};
// None of this does: a container port alone, a read-only host mount, a volume
// and a network of the project's own, an image that is only pulled, and the
// network of another service of the package.
const NOT_SHARED = `services:
  main:
    networks: [inner]
    volumes:
      - ./fixtures:/fixtures:ro
      - state:/state
      - type: bind
        source: ./more
        target: /more
        read_only: true
  api:
    image: alpine:3.20
    networks: [inner]
    ports: ["8080"]
  beside:
    image: alpine:3.20
    network_mode: "service:api"
volumes:
  state: {}
networks:
  inner:
    internal: true
`;

test('a package whose compose file takes something from the host or names it for good runs alone, with the reason recorded', (t) => {
  const { repo, root, tools } = readyProject(t, { spec: 'three', confirm: false });
  // A trial at three jobs with this compose file for TIMEOUT, the calls of the packages in meet having to overlap.
  const aloneWith = (text, meet) => {
    writeFileSync(composeFile(root, TIMEOUT), text);
    tools.meet(meet);
    try { return readRecord(startRun(repo, CHANGE, { trial: true, jobs: 3 })).run.environment_ref.ran_alone; } finally { tools.meet(); }
  };
  for (const [reason, text] of [...Object.entries(SHARED), ...ALSO_SHARED]) {
    assert.deepEqual(aloneWith(text), [{ case: TIMEOUT, reasons: [reason] }], text);
  }
  // It ran once the wave of the other two had ended.
  assert.deepEqual(aloneWith(SHARED.host_ports, TWO_MEET), [{ case: TIMEOUT, reasons: ['host_ports'] }]);
  const calls = lastRuns(tools, 3);
  assert.deepEqual(overlapping(calls), [`${FAILURE}+${SUCCESS}`]);
  assert.equal(packageOf(calls[2]), TIMEOUT);
  // Several reasons are all recorded.
  assert.deepEqual(aloneWith(`${SHARED.host_ports}    container_name: api\n`)[0].reasons, ['host_ports', 'container_name']);
  // With one job every package runs by itself anyway, and none is listed.
  writeFileSync(composeFile(root, TIMEOUT), SHARED.host_ports);
  assert.deepEqual(readRecord(startRun(repo, CHANGE, { trial: true, jobs: 1 })).run.environment_ref.ran_alone, []);

  assert.deepEqual(aloneWith(NOT_SHARED, ALL_MEET), []);
  assert.equal(overlapping(lastRuns(tools, 3)).length, 3);

  const folder = scratch(t, 'genesis-edd-compose-');
  mkdirSync(path.join(folder, 'environment'));
  assert.deepEqual(composeFacts(folder), { services: ['main'], graceful: [], shared: [] });
  const factsOf = (text) => {
    writeFileSync(path.join(folder, 'environment/docker-compose.yaml'), text);
    return composeFacts(folder);
  };
  for (const [reason, text] of [...Object.entries({ ...SHARED, ...UNREAD }), ...ALSO_SHARED]) assert.deepEqual(factsOf(text).shared, [reason], text);
  assert.deepEqual(factsOf(NOT_SHARED).shared, []);
  // A service that extends one of the same file shares nothing by that. It
  // keeps a stop period that it, or a service it extends, sets, and has none
  // when none of them sets one.
  const extending = (base) => `services:\n  main:\n    extends:\n      service: middle\n  middle:\n    extends: base\n  base:\n    image: alpine:3.20\n${base}`;
  assert.deepEqual(factsOf(extending('    stop_grace_period: 2s\n')), { services: ['main', 'middle', 'base'], graceful: ['main', 'middle', 'base'], shared: [] });
  assert.deepEqual(factsOf(extending('')), { services: ['main', 'middle', 'base'], graceful: [], shared: [] });
  // What a service of another file sets is not read, so the service keeps whatever it has.
  assert.deepEqual(factsOf(UNREAD.compose_extends).graceful, ['main']);
});

test('a final run starts no further wave after a wave that holds a failing package, and runs every wave with --all-packages', (t) => {
  const project = readyProject(t, { spec: 'three', live: [FAILURE], attempts: 3, results: BEFORE3 });
  const { repo, tools } = project;
  const expect = writeExpectations(repo, { [`${FAILURE}/c1`]: 'fail', [`${SUCCESS}/c1`]: 'pass', [`${SUCCESS}/c2`]: 'pass', [`${TIMEOUT}/c1`]: 'fail' });
  assert.equal(startRun(repo, CHANGE, { baseline: true, expect }).is_baseline, true);
  startLoop(repo, CHANGE);
  resultsOutsideCode(repo);
  // FAILURE passes the screen run's one attempt and fails the second of the final run's three.
  const varies = { ...AFTER3, [FAILURE]: { c1: ['pass', 'fail', 'pass'] } };
  const screen = passingScreen(project, varies, 'Try a change whose result varies');
  // The packages that failed before go first, FAILURE and TIMEOUT, and --jobs
  // lets the live one run beside the other; SUCCESS is the second wave.
  const final = startRun(repo, CHANGE, { jobs: 2 });
  assert.deepEqual([final.role, final.verdict], ['final', 'fail']);
  assert.deepEqual(lastRuns(tools, 2).map(packageOf).sort(), [FAILURE, TIMEOUT]);
  assert.deepEqual(final.cases.map((item) => item.id), [FAILURE, TIMEOUT]);
  assert.deepEqual(final.skipped, [{ case: SUCCESS, reason: 'final_stopped', after: FAILURE }]);
  assert.deepEqual(final.failures_count, { cases: [FAILURE], final_failed: true });
  assert.ok(final.unverified_by.includes('final_stopped'));
  const record = readRecord(final).run;
  assert.deepEqual([record.final_of, record.run_order, record.environment_ref.attempts_by_case], [screen.run_id, [FAILURE, TIMEOUT], { [FAILURE]: 3, [TIMEOUT]: 1 }]);

  // New code, a new screen run, and a final run that goes on after the failure.
  const again = passingScreen(project, varies, 'Try another change whose result varies');
  const whole = startRun(repo, CHANGE, { jobs: 2, allPackages: true });
  assert.deepEqual([whole.role, whole.verdict, whole.skipped], ['final', 'fail', []]);
  assert.deepEqual(whole.cases.map((item) => item.id), [FAILURE, TIMEOUT, SUCCESS]);
  const all = readRecord(whole).run;
  assert.deepEqual([all.final_of, all.run_order, all.all_packages], [again.run_id, [FAILURE, TIMEOUT, SUCCESS], true]);
});

test('code that changes during a wave marks every package of that wave, and a package edited during a wave is the one named', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'three', results: BEFORE3 });
  startRun(repo, CHANGE, { baseline: true });
  // The code changes while SUCCESS runs, beside FAILURE or after it.
  harborThen(t, `if (argv[argv.indexOf('-p') + 1].endsWith('${SUCCESS}')) writeFileSync(path.join(repo, 'app/handler.txt'), 'edited during the run\\n');`);
  const two = startRun(repo, CHANGE, { jobs: 2 });
  const together = readRecord(two).run;
  assert.deepEqual([two.verdict, together.code_changed_during_run, together.code_changed_during], ['unverified', true, IDS]);
  assert.ok(two.unverified_by.includes('code_changed_during_run'));
  const one = startRun(repo, CHANGE, { jobs: 1 });
  assert.deepEqual([one.verdict, readRecord(one).run.code_changed_during], ['unverified', [SUCCESS, TIMEOUT]]);

  // A file of FAILURE is edited while SUCCESS runs beside it, and put back.
  harborWhile(t, SUCCESS, `.genesis/edd/${CHANGE}/evals/${FAILURE}/instruction.md`, 'Edited during the run.\n');
  const edited = startRun(repo, CHANGE, { jobs: 2 });
  const record = readRecord(edited).run;
  assert.deepEqual([edited.verdict, record.packages_changed_during_run, record.eval_snapshot.changed_during_run], ['unverified', true, [FAILURE]]);
  assert.ok(edited.unverified_by.includes('packages_changed_during_run'));
  tools.harbor(true);
});

test('a package stopped at its timeout leaves the others of its wave as they ran, and a failure under --jobs counts for its code', (t) => {
  const { repo, runs } = readyProject(t, { spec: 'three', results: BEFORE3 });
  const base = startRun(repo, CHANGE, { baseline: true });
  // FAILURE hangs; SUCCESS, beside it, fails a gating check; TIMEOUT runs after them.
  setResults(repo, { [FAILURE]: { c1: 'pass', $wait_ms: 60_000 }, [SUCCESS]: { c1: 'fail', c2: 'pass' }, [TIMEOUT]: { c1: 'pass' } });
  const run = startRun(repo, CHANGE, { jobs: 2, timeout: 0.02 });
  assert.deepEqual([run.execution_status, run.verdict], ['error', 'fail']);
  const byId = Object.fromEntries(run.cases.map((item) => [item.id, item]));
  assert.deepEqual(byId[FAILURE].execution, { status: 'error', reason: 'Harbor did not finish within 0.02 minutes and was stopped. Raise --timeout, or find what hangs in logs/.' });
  assert.deepEqual([byId[SUCCESS].execution, byId[SUCCESS].gating], [{ status: 'completed' }, { pass: 1, fail: 1, unknown: 0 }]);
  assert.deepEqual([byId[TIMEOUT].execution, byId[TIMEOUT].gating], [{ status: 'completed' }, { pass: 1, fail: 0, unknown: 0 }]);
  // The failure counts for this code like any other.
  assert.deepEqual(run.failures_count, { cases: [SUCCESS] });
  const failed = sameCodeResults(repo, runs, readRecord(base).run.spec_snapshot.sha256).filter((entry) => entry.run_id === run.run_id && entry.result === 'fail');
  assert.deepEqual(failed.map((entry) => [entry.case, entry.check]), [[SUCCESS, 'c1']]);
});

test('an estimate divides the time of the packages that ran at the same time by how many did, counts in full the ones that ran alone, and says so', (t) => {
  // Each attempt takes one minute, or two for SUCCESS.
  const timed = { [FAILURE]: { c1: 'fail', $seconds: 60 }, [SUCCESS]: { c1: 'pass', c2: 'pass', $seconds: 120 }, [TIMEOUT]: { c1: 'fail', $seconds: 60 } };
  const project = readyProject(t, { spec: 'three', results: timed });
  const { repo } = project;
  const estimateOn = (base, plan = planOf(readRecord(base).run)) => estimateRuns(repo, CHANGE, { base: readRecord(base).run, plan, cases: validateEval(repo, CHANGE).cases });

  const one = startRun(repo, CHANGE, { baseline: true, jobs: 1 });
  const alone = estimateOn(one);
  assert.deepEqual([alone.basis, alone.full.minutes, alone.screen.minutes, alone.jobs], ['baseline_attempts', 4, 4, undefined]);
  assert.equal(reviewEval(repo, CHANGE).run_plan.jobs, undefined);

  const two = startRun(repo, CHANGE, { baseline: true, jobs: 2 });
  const together = estimateOn(two);
  assert.deepEqual([together.basis, together.full.minutes, together.screen.minutes], ['baseline_attempts', 2, 2]);
  assert.deepEqual(together.jobs, { value: 2, from: two.run_id, alone: [] });
  assert.deepEqual(together.per_attempt, alone.per_attempt);
  // eval review and loop start show the same figures, and say how they were made.
  const review = reviewEval(repo, CHANGE);
  assert.deepEqual([review.run_plan.estimate[0].baseline_minutes, review.run_plan.jobs], [2, together.jobs]);
  assert.deepEqual(review.must_show.run_plan[0].jobs, together.jobs);
  const started = startLoop(repo, CHANGE, { iterations: 2, minutes: 3 });
  assert.equal(started.warnings.filter((warning) => warning.startsWith('budget_unfit')).length, 1, JSON.stringify(started.warnings));
  assert.match(started.warnings.find((warning) => warning.startsWith('budget_unfit')),
    new RegExp(`2 runs of about 2 minutes each need about 4 run minutes \\(by the attempts of the baseline ${two.run_id}, with up to 2 packages at the same time as in ${two.run_id}\\)`));
  assert.deepEqual(loopStatus(repo, CHANGE).loop.estimate.jobs, together.jobs);
});

test('an estimate from short packages that ran at the same time is not above what their baseline took', (t) => {
  // Each attempt takes two seconds: 0 minutes to a tenth.
  const timed = { [FAILURE]: { c1: 'fail', $seconds: 2 }, [SUCCESS]: { c1: 'pass', c2: 'pass', $seconds: 2 }, [TIMEOUT]: { c1: 'fail', $seconds: 2 } };
  const { repo } = readyProject(t, { spec: 'three', results: timed });
  const base = startRun(repo, CHANGE, { baseline: true, jobs: 2 });
  const record = readRecord(base).run;
  assert.deepEqual(record.cases.map((item) => item.usage.minutes), [0, 0, 0]);
  // The run took half a minute: two waves of two seconds each, and the rest around them.
  const took = { ...record, usage: { ...record.usage, minutes: 0.5 } };
  const estimate = estimateRuns(repo, CHANGE, { base: took, plan: planOf(took), cases: validateEval(repo, CHANGE).cases });
  assert.deepEqual([estimate.basis, estimate.screen.minutes, estimate.full.minutes], ['baseline_attempts', 0.5, 0.5]);
  assert.deepEqual(estimate.run_overhead, { minutes: 0.4, baseline: base.run_id });
  // A short attempt is not shown as 0.
  assert.deepEqual(Object.values(estimate.per_attempt).map((entry) => entry.minutes), [0.03, 0.03, 0.03]);
});

test('an estimate counts a package that ran alone in full', (t) => {
  const timed = { [FAILURE]: { c1: 'fail', $seconds: 60 }, [SUCCESS]: { c1: 'pass', c2: 'pass', $seconds: 120 }, [TIMEOUT]: { c1: 'fail', $seconds: 60 } };
  const { repo, tools } = readyProject(t, { spec: 'three', live: [TIMEOUT], attempts: 3, results: timed });
  tools.dockerCpus(2);
  const base = startRun(repo, CHANGE, { baseline: true });
  const record = readRecord(base).run;
  assert.deepEqual(record.environment_ref.ran_alone, [{ case: TIMEOUT, reasons: ['live_dependency'] }]);
  const estimate = estimateRuns(repo, CHANGE, { base: record, plan: planOf(record), cases: validateEval(repo, CHANGE).cases });
  // FAILURE and SUCCESS together, 3 minutes over 2; TIMEOUT alone, a minute for each attempt.
  assert.deepEqual([estimate.screen.minutes, estimate.final.minutes], [2.5, 4.5]);
  assert.deepEqual(estimate.jobs, { value: 2, from: base.run_id, alone: [TIMEOUT] });
});

test('eval check with --jobs runs the fixtures and probes at the same time and proves the same packages with the same proofs', (t) => {
  const proofOf = (item) => ({ case: item.case, passed: item.passed, recorded: item.recorded, task_digest: item.task_digest, run_digest: item.run_digest, proof_digest: item.proof_digest,
    fixtures: item.fixtures.map(({ name, expect, got, ok, execution, fixture_digest: digest, package_digest: at }) => ({ name, expect, got, ok, execution, digest, at })),
    probe: { ok: item.probe.ok, results: item.probe.results, unexpected: item.probe.unexpected, run_digest: item.probe.run_digest, probe_digest: item.probe.probe_digest },
    ran_fixtures: item.ran_fixtures });

  const first = readyProject(t, { check: false });
  const one = checkEval(first.repo, CHANGE, { jobs: 1 });
  const sequential = first.tools.runs();
  assert.deepEqual(overlapping(sequential), []);
  // Package by package: every call of the first, then every call of the second.
  assert.deepEqual([...new Set(sequential.map(packageOf))], [FAILURE, SUCCESS]);
  assert.equal(sequential.findLastIndex((call) => packageOf(call) === FAILURE), sequential.filter((call) => packageOf(call) === FAILURE).length - 1);
  // Five calls of FAILURE and six of SUCCESS. At four jobs they make waves
  // of four, four and three: the four fixtures of FAILURE; its probe with
  // three fixtures of SUCCESS; the rest of SUCCESS.
  assert.deepEqual([FAILURE, SUCCESS].map((id) => sequential.filter((call) => packageOf(call) === id).length), [5, 6]);

  const second = readyProject(t, { check: false });
  const before = second.tools.runs().length;
  second.tools.meet(wavesMeet([...checkCalls(second.root, FAILURE), ...checkCalls(second.root, SUCCESS)], 4));
  const four = checkEval(second.repo, CHANGE, { jobs: 4 });
  second.tools.meet();
  const waves = second.tools.runs().slice(before);
  assert.equal(waves.length, sequential.length);
  const pairs = new Set(overlapping(waves));
  // Calls of one package overlap, and so do calls of different packages.
  assert.ok(pairs.has(`${FAILURE}+${FAILURE}`) && pairs.has(`${SUCCESS}+${SUCCESS}`) && pairs.has(`${FAILURE}+${SUCCESS}`), [...pairs].join(', '));
  // Never more than four at a time: every call ran beside the others of its wave and no other.
  assert.deepEqual(waves.map((call) => call.beside.length).sort(), [2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3]);

  assert.deepEqual([one.passed, four.passed, one.proved, four.proved], [true, true, [FAILURE, SUCCESS], [FAILURE, SUCCESS]]);
  assert.deepEqual(four.cases.map(proofOf), one.cases.map(proofOf));
  assert.deepEqual([one.jobs, four.jobs], [1, 4]);
  for (const [project, jobs] of [[first, 1], [second, 4]]) {
    for (const id of [FAILURE, SUCCESS]) {
      const record = readJSON(path.join(project.root, 'checks', id, 'check.json'));
      assert.deepEqual([record.passed, record.jobs, record.ran_alone], [true, jobs, undefined]);
    }
  }
  // An estimate from these checks takes their jobs.
  assert.deepEqual([reviewEval(second.repo, CHANGE).run_plan.basis, reviewEval(second.repo, CHANGE).run_plan.jobs], ['eval_check', { value: 4, from: 'eval_check', alone: [] }]);
  assert.equal(reviewEval(first.repo, CHANGE).run_plan.jobs, undefined);
});

test('eval check runs the calls of a package with a live dependency alone unless --jobs is given', (t) => {
  const { repo, root, tools } = readyProject(t, { check: false, live: [FAILURE] });
  tools.dockerCpus(4);
  // The six calls of SUCCESS make waves of four and two.
  tools.meet(wavesMeet(checkCalls(root, SUCCESS), 4));
  const check = checkEval(repo, CHANGE);
  assert.deepEqual([check.passed, check.jobs], [true, 4]);
  const calls = tools.runs();
  const pairs = new Set(overlapping(calls));
  assert.ok(pairs.has(`${SUCCESS}+${SUCCESS}`) && !pairs.has(`${FAILURE}+${FAILURE}`) && !pairs.has(`${FAILURE}+${SUCCESS}`), [...pairs].join(', '));
  assert.deepEqual(readJSON(path.join(root, 'checks', FAILURE, 'check.json')).ran_alone, ['live_dependency']);
  assert.equal(readJSON(path.join(root, 'checks', SUCCESS, 'check.json')).ran_alone, undefined);

  // With --jobs the calls of the live package may run beside each other:
  // here its fixtures, all at once. Its probe still holds and is not run again.
  const own = calls.filter((call) => packageOf(call) === FAILURE && valueOf(call.argv, '-a') !== 'nop').length;
  assert.ok(own > 1);
  tools.meet({ [FAILURE]: own });
  assert.equal(checkEval(repo, CHANGE, { case: [FAILURE], jobs: own }).passed, true);
  assert.equal(overlapping(tools.runs().slice(calls.length)).length, own * (own - 1) / 2);
  assert.equal(readJSON(path.join(root, 'checks', FAILURE, 'check.json')).ran_alone, undefined);
});

test('the CLI takes --jobs for run start and eval check, and reports each package of a wave as it starts and ends', (t) => {
  const { repo, tools } = readyProject(t, { spec: 'three' });
  tools.progress(true);
  const run = cli(['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--trial', '--jobs', '2']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.json.jobs, 2);
  const lines = run.stderr.split('\n').filter((line) => line.startsWith('genesis-edd: run '));
  const at = (id, word) => lines.findIndex((line) => line.includes(`${id} ${word}`));
  assert.equal(lines.length, 6, run.stderr);
  // Both packages of the first wave start before either is reported finished; the third starts after.
  assert.ok(at(SUCCESS, 'started (2/3') < at(FAILURE, 'finished') && at(FAILURE, 'finished') < at(SUCCESS, 'finished'), run.stderr);
  assert.ok(at(SUCCESS, 'finished') < at(TIMEOUT, 'started (3/3') && at(TIMEOUT, 'started') < at(TIMEOUT, 'finished'), run.stderr);

  const check = cli(['eval', 'check', CHANGE, '--repo', repo, '--case', FAILURE, '--jobs', '2']);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.json.jobs, 2);
  // stdout holds the final JSON alone, for run start and eval check; the
  // progress is on stderr, so a caller waits for the command once and reads
  // one value.
  for (const done of [run, check]) assert.deepEqual(JSON.parse(done.stdout), done.json);
  assert.deepEqual(check.stderr.split('\n').filter((line) => line.startsWith('genesis-edd: eval check ')).map((line) => line.split(':')[2].trim()),
    [`started (1/1, ${checkCalls(path.join(repo, '.genesis/edd', CHANGE), FAILURE).length - 1} fixtures to run)`, 'finished, proved']);
  tools.progress(false);
  for (const args of [['run', 'start', CHANGE, '--env', 'docker', '--repo', repo, '--trial', '--jobs', '0'], ['eval', 'check', CHANGE, '--repo', repo, '--jobs', 'many']]) {
    const refused = cli(args);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--jobs is a whole number of 1 or more\./);
  }
  const help = cli(['--help']).stdout;
  assert.match(help, /eval check NAME \[--case ID\]\.\.\. \[--timeout MINUTES\] \[--jobs N\]/);
  assert.match(help, /\[--all-packages\] \[--jobs N\]/);
});

// The helper process that starts Harbor calls, driven directly.
const POOL = path.join(ROOT, 'src/pool.mjs');
const waitFor = async (check, what) => {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, `waited 30 seconds for ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
};
// What the helper printed: a line for each child that started or ended, and its answer last.
const answerOf = (stdout) => JSON.parse(stdout.trim().split('\n').at(-1));
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };

test('the helper starts no more children at a time than it is told, and gives each one its environment, its log and its exit status', (t) => {
  const folder = scratch(t, 'genesis-edd-pool-');
  // A child writes a line when it starts and one when it ends, ends only once
  // MEET children have started, and exits with its number. No clock decides
  // which children ran at the same time: the order of the lines does.
  const script = String.raw`const fs = require('node:fs'); const [index, order, meet] = [process.env.INDEX, process.env.ORDER, Number(process.env.MEET)];
console.log('child ' + index, process.env.WITHHELD ?? 'left out');
fs.appendFileSync(order, '+' + index + '\n');
const deadline = Date.now() + 30000;
while (fs.readFileSync(order, 'utf8').split('\n').filter((line) => line[0] === '+').length < meet) {
  if (Date.now() > deadline) process.exit(9);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
}
fs.appendFileSync(order, '-' + index + '\n');
process.exit(Number(index));`;
  const run = (jobs, meet) => {
    const order = path.join(folder, `order-${jobs}.txt`);
    const children = [0, 1, 2].map((index) => ({ command: [process.execPath, '-e', script], env: { INDEX: String(index), ORDER: order, MEET: String(meet) }, unset: ['WITHHELD'],
      timeout_ms: 60_000, log: path.join(folder, `child-${index}.log`) }));
    const pool = spawnSync(process.execPath, [POOL], { input: JSON.stringify({ jobs, children }), encoding: 'utf8', env: { ...process.env, WITHHELD: 'passed' } });
    assert.equal(pool.status, 0, pool.stderr);
    // The most children that ran at one time.
    let now = 0;
    const most = Math.max(...readFileSync(order, 'utf8').split('\n').filter(Boolean).map((line) => { now += line[0] === '+' ? 1 : -1; return now; }));
    return { results: answerOf(pool.stdout), lines: pool.stdout.trim().split('\n').slice(0, -1).map((line) => JSON.parse(line)), most };
  };
  const ended = [[true, 0, false], [true, 1, false], [true, 2, false]];
  const one = run(1, 1);
  assert.deepEqual(one.results.map((result) => [result.started, result.status, result.timed_out]), ended);
  assert.equal(one.most, 1);
  // It says when each child started, with its process id, and when it ended.
  assert.deepEqual(one.lines.map((line) => Object.keys(line).join()), ['started,pid', 'ended', 'started,pid', 'ended', 'started,pid', 'ended']);
  assert.deepEqual(one.lines.map((line) => line.started ?? line.ended), [0, 0, 1, 1, 2, 2]);
  // With two jobs the first two children have to meet, and the third never runs beside both.
  const two = run(2, 2);
  assert.deepEqual([two.results.map((result) => [result.started, result.status, result.timed_out]), two.most], [ended, 2]);
  // With three jobs all three have to meet.
  const three = run(3, 3);
  assert.deepEqual([three.results.map((result) => [result.started, result.status, result.timed_out]), three.most], [ended, 3]);
  for (const index of [0, 1, 2]) assert.equal(readFileSync(path.join(folder, `child-${index}.log`), 'utf8'), `child ${index} left out\n`);
});

test('the helper starts a child in the folder it is given, and in its own working directory when it is given none', (t) => {
  const folder = realpathSync(scratch(t, 'genesis-edd-pool-'));
  const elsewhere = path.join(folder, 'elsewhere');
  mkdirSync(elsewhere);
  const child = (index, cwd) => ({ command: [process.execPath, '-e', 'console.log(process.cwd())'], ...(cwd ? { cwd } : {}), timeout_ms: 60_000, log: path.join(folder, `child-${index}.log`) });
  const pool = spawnSync(process.execPath, [POOL], { input: JSON.stringify({ jobs: 1, children: [child(0, elsewhere), child(1)] }), encoding: 'utf8', cwd: folder });
  assert.equal(pool.status, 0, pool.stderr);
  assert.deepEqual(answerOf(pool.stdout).map((result) => result.status), [0, 0]);
  assert.equal(readFileSync(path.join(folder, 'child-0.log'), 'utf8'), `${elsewhere}\n`);
  assert.equal(readFileSync(path.join(folder, 'child-1.log'), 'utf8'), `${folder}\n`);
});

test('the helper does not stop a child whose timeout is longer than a timer can be, and reports a child that cannot be started while the others run', (t) => {
  const folder = scratch(t, 'genesis-edd-pool-');
  const quick = (index, log = path.join(folder, `child-${index}.log`)) => ({ command: [process.execPath, '-e', `console.log('child ${index}')`], timeout_ms: 40_000 * 60_000, log });
  const run = (children) => {
    const pool = spawnSync(process.execPath, [POOL], { input: JSON.stringify({ jobs: 2, children }), encoding: 'utf8' });
    assert.equal(pool.status, 0, pool.stderr);
    return answerOf(pool.stdout);
  };
  // 40,000 minutes, in milliseconds, is more than a timer takes.
  assert.deepEqual(run([quick(0)]).map((result) => [result.status, result.signal, result.timed_out]), [[0, null, false]]);
  assert.equal(readFileSync(path.join(folder, 'child-0.log'), 'utf8'), 'child 0\n');
  // The second child's log cannot be opened: it is reported, and the two others run to their end.
  const results = run([quick(1), quick(2, path.join(folder, 'no-such-folder/child.log')), quick(3)]);
  assert.deepEqual(results.map((result) => [result.started, result.status]), [[true, 0], [true, null], [true, 0]]);
  assert.match(results[1].error, /ENOENT/);
  for (const index of [1, 3]) assert.equal(readFileSync(path.join(folder, `child-${index}.log`), 'utf8'), `child ${index}\n`);
});

for (const signal of ['SIGTERM', 'SIGQUIT']) {
  test(`the helper passes ${signal} on to its children and starts no further child`, async (t) => {
    const folder = scratch(t, 'genesis-edd-pool-');
    const marker = (index) => path.join(folder, `child-${index}.txt`);
    // A child says it runs, and says so again when it is told to stop.
    const child = (index) => ({ command: [process.execPath, '-e', `const fs = require('node:fs'); process.on('${signal}', () => { fs.writeFileSync(${JSON.stringify(marker(index))}, 'stopped'); process.exit(0); }); fs.writeFileSync(${JSON.stringify(marker(index))}, 'running'); setInterval(() => {}, 1000);`],
      timeout_ms: 60_000, log: path.join(folder, `child-${index}.log`) });
    const pool = spawn(process.execPath, [POOL], { stdio: ['pipe', 'pipe', 'inherit'] });
    let output = '';
    pool.stdout.on('data', (chunk) => { output += chunk; });
    const ended = new Promise((resolve) => { pool.on('close', resolve); });
    pool.stdin.end(JSON.stringify({ jobs: 2, children: [0, 1, 2].map(child) }));
    await waitFor(() => [0, 1].every((index) => existsSync(marker(index)) && readFileSync(marker(index), 'utf8') === 'running'), 'the first two children');
    pool.kill(signal);
    await ended;
    assert.deepEqual([0, 1].map((index) => readFileSync(marker(index), 'utf8')), ['stopped', 'stopped']);
    assert.ok(!existsSync(marker(2)));
    assert.deepEqual(answerOf(output).map((result) => [result.started, result.status]), [[true, 0], [true, 0], [false, null]]);
  });
}

// Points GENESIS_EDD_HARBOR at a Harbor that kills the helper that started it
// once `count` of its run calls have started, and then goes on as the fake
// does. Every run call leaves a file named after its package and process id
// in the folder it returns. useFakeTools restores the command when the test ends.
function harborKillingHelper(t, count) {
  const folder = scratch(t, 'genesis-edd-helper-');
  const file = path.join(folder, 'harbor.mjs');
  writeFileSync(file, `import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
if (argv[0] === 'run') {
  writeFileSync(path.join(${JSON.stringify(folder)}, 'started-' + path.basename(argv[argv.indexOf('-p') + 1]) + '.' + process.pid), '');
  if (readdirSync(${JSON.stringify(folder)}).filter((name) => name.startsWith('started-')).length >= ${count}) {
    try { process.kill(process.ppid, 'SIGKILL'); } catch { /* another call did */ }
  }
}
process.exit(spawnSync(process.execPath, [${JSON.stringify(FAKE_HARBOR)}, ...argv], { stdio: 'inherit' }).status ?? 1);
`);
  process.env.GENESIS_EDD_HARBOR = JSON.stringify([process.execPath, file]);
  // The run calls that started, as [package, process id].
  return () => readdirSync(folder).filter((name) => name.startsWith('started-')).map((name) => [name.slice('started-'.length, name.lastIndexOf('.')), Number(name.slice(name.lastIndexOf('.') + 1))]);
}

test('a run whose helper ends before its Harbor calls did records nothing for them, stops them, starts no further package and stays unfinished', async (t) => {
  const { repo, runs, tools } = readyProject(t, { spec: 'three', results: BEFORE3 });
  startRun(repo, CHANGE, { baseline: true });
  // Left to itself, SUCCESS would fail a gating check a minute from now.
  setResults(repo, { [FAILURE]: { c1: 'pass', $wait_ms: 60_000 }, [SUCCESS]: { c1: 'fail', c2: 'pass', $wait_ms: 60_000 }, [TIMEOUT]: { c1: 'pass' } });
  const before = runIds(runs);
  const started = harborKillingHelper(t, 2);
  assert.throws(() => startRun(repo, CHANGE, { jobs: 2 }), (error) => {
    assert.match(error.message, /^The helper that starts Harbor ended before it could say how its calls ended \(signal SIGKILL\)\. Its calls that were still running \(submit-failure-s1, submit-success-s1\) were told to stop\. Nothing is recorded for submit-failure-s1, submit-success-s1, and this run is left unfinished\.$/);
    return true;
  });
  tools.harbor(true);
  // The two calls of the wave started, and the next wave did not.
  assert.deepEqual(started().map(([id]) => id).sort(), [FAILURE, SUCCESS]);
  await waitFor(() => started().every(([, pid]) => gone(pid)), 'the Harbor calls the helper left to stop');
  // The run has its start entry and its folder, and no record: it is interrupted, not finished.
  const [id] = runIds(runs).filter((run) => !before.includes(run));
  assert.ok(!existsSync(path.join(runs, id, 'run.json')));
  const run = readRuns(runs).find((entry) => entry.run_id === id);
  assert.deepEqual([run.interrupted, run.execution_status], [true, 'interrupted']);
  for (const item of [FAILURE, SUCCESS]) {
    assert.ok(!existsSync(path.join(runs, id, item, 'logs/harbor')), item);
    assert.match(readFileSync(path.join(runs, id, item, 'logs/harbor.log'), 'utf8'), /The helper that starts Harbor ended before it could say how its calls ended/);
  }
  assert.ok(!existsSync(path.join(runs, id, TIMEOUT)));
});

test('eval check records no proof for a package when the helper ends before its Harbor calls did', async (t) => {
  const { repo, root } = readyProject(t, { check: false });
  const started = harborKillingHelper(t, 2);
  assert.throws(() => checkEval(repo, CHANGE, { case: [FAILURE], jobs: 2 }),
    /The helper that starts Harbor ended before it could say how its calls ended \(signal SIGKILL\)\..* Nothing is recorded for submit-failure-s1, and this check is left unfinished\.$/);
  assert.equal(started().length, 2);
  await waitFor(() => started().every(([, pid]) => gone(pid)), 'the Harbor calls the helper left');
  assert.ok(!existsSync(path.join(root, 'checks', FAILURE, 'check.json')));
});
