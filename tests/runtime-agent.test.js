import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ROOT, initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec } from '../src/spec.js';
import { newEval } from '../src/eval.js';
import { intake } from '../src/intake.js';
import { changeRuntime, resolveRuntime } from '../src/prepare.js';
import { runtimeHarness } from '../src/runtime-harness.js';
import { verificationStatus } from '../src/runtime-receipt.js';
import { inspectRuntime } from '../src/runtime-inspect.js';
import { beginAttempt, feedback, parseAgentJSON, proposalFor } from '../src/runtime-agent.js';
import { CHANGE, SPECS, cli, git, useFakeTools, writeSpec } from './helpers/edd.js';

const protocol = { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' };
const probeChecks = { fields: { '$': 'object', 'reply.text': 'string' }, ready: ['initialized'], absent: ['error'] };
const pass = { start: 'pass', reply: 'pass', shape: 'pass' };
const verified = { $start: { 'python main.py': pass } };
const launch = (entry) => ({ runtime: { name: 'python' }, install: [], start: ['python', entry], interface: protocol, probeChecks });
const proposal = (context, entry = 'main.py') => ({ schemaVersion: 1, context_digest: context.context_digest,
  runtime: launch(entry), ...(!context.fixedProbe ? { probe: { text: 'SAFE_ONLY' } } : {}),
  evidence: [{ field: 'start', source: 'main.py', reason: 'declared CLI' }] });
const verify = { mode: 'verify', env: 'docker', agent: 'managed' };
function setup(t, host = false) {
  const tools = useFakeTools(t);
  const root = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'edd-rt-agent-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'candidate');
  mkdirSync(path.join(repo, 'app'), { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  const file = (key) => path.join(repo, key);
  const put = (key, data) => writeFileSync(file(key), typeof data === 'string' ? data : JSON.stringify(data));
  put('.python-version', '3.12.12\n');
  put('main.py', '# public stdin example');
  put('README.md', 'LOCAL_DOC_ONLY');
  put('.env', 'HIDDEN=NEVER_SEND');
  put('.env.example', 'APP_MODEL=DO_NOT_SEND');
  put('.dockerignore', '.genesis\n.git\n');
  put('app/results.json', { 'runtime-probe': verified, 'runtime-case-1': { ...pass, expect: 'fail' } });
  const request = { schemaVersion: 1, application: { type: 'local', path: 'candidate' }, spec: { interface: protocol,
    probe: { text: 'SYNTHETIC_ONLY' }, cases: [{ id: 'one', input: {}, expect: { text: 'CASE_ONLY' } }] } };
  const send = (options, data = request) => {
    writeFileSync(path.join(root, 'request.json'), JSON.stringify(data));
    return intake(root, 'request.json', options);
  };
  const api = { tools, root, repo, put, file, send, request };
  if (!host) return api;
  initProject(repo, 'existing', 'none');
  newSpec(repo, CHANGE);
  writeSpec(repo, SPECS.example);
  const spec = exportSpec(repo, CHANGE).id;
  const directory = `.genesis/edd/${CHANGE}/verification`;
  mkdirSync(file(directory), { recursive: true });
  const target = `${directory}/proposal.json`;
  const inspect = () => cli(['inspect', CHANGE, '--repo', repo]);
  const run = (data, ...flags) => {
    put(target, data);
    return cli(['run', 'verify', CHANGE, '--repo', repo, '--proposal', target, ...flags]);
  };
  return { ...api, target, directory, inspect, spec, run };
}

test('inspection indexes nested manifests and names, without script bodies, links, credentials or execution', (t) => {
  const { repo, put, file, tools } = setup(t);
  put('app/package.json', { engines: { node: '22' }, scripts: { start: 'SECRET_SCRIPT' }, packageManager: 'npm@TOKEN_VALUE' });
  put('app/package-lock.json', {});
  symlinkSync(file('.env'), file('readme.py'));
  const info = cli(['inspect', '--repo', repo]);
  assert.equal(info.status, 0, info.stderr);
  assert.doesNotMatch(info.stdout, /SECRET_SCRIPT|NEVER_SEND|DO_NOT_SEND|TOKEN_VALUE|LOCAL_DOC_ONLY|readme.py/);
  assert.ok(info.json.files.includes('main.py'));
  assert.ok(info.json.manifests.some(({ directory, start }) => directory === 'app' && start));
  assert.ok(info.json.services.some(({ id, bindings }) => id === 'slack' && bindings.baseUrl));
  assert.deepEqual(info.json.bindingNames, ['APP_MODEL']);
  assert.equal(tools.runs().length, 0);
  assert.ok(!existsSync(file('.genesis')));
  for (const key of ['.env', '.env.example', '../request.json', 'readme.py']) {
    assert.throws(() => inspectRuntime(repo, { share: [key] }), { code: 'agent_share_invalid' });
  }
});

test('host proposal repairs a blocked launch, freezes only on success and opens normal authoring', (t) => {
  const { repo, put, file, inspect, directory, spec, run, target, tools } = setup(t, true);
  const context = inspect().json;
  const first = { ...proposal(context, 'wrong.py'), analysis: { summary: 'One JSON request', risks: ['Check the CLI entry'] } };
  assert.equal(run(first).json.code, 'runtime_environment_required');
  const preview = cli(['prepare', CHANGE, '--repo', repo, '--proposal', target, '--harness', '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.json.saved, false);
  assert.deepEqual(preview.json.analysis, first.analysis);
  const implicit = cli(['prepare', CHANGE, '--repo', repo, '--proposal', target, '--harness']);
  assert.equal(implicit.json.saved, false);
  assert.equal(changeRuntime(repo, CHANGE), null);
  assert.ok(!existsSync(file('.genesis/edd/harness')));
  assert.equal(tools.runs().length, 0);
  const flags = ['--env', 'docker'];
  const blocked = run(first, ...flags);
  assert.equal(blocked.json.feedback?.stage, 'start', blocked.stderr + blocked.stdout);
  assert.ok(blocked.json.feedback.retry);
  assert.equal(changeRuntime(repo, CHANGE), null);
  assert.ok(!existsSync(file('.genesis/edd/harness')));
  assert.equal(inspect().json.previousVerification.length, 1);
  assert.equal(run(first, ...flags).json.code, 'agent_no_progress');
  const elevated = proposal(context);
  elevated.runtime.dependencies = [{ kind: 'secret', env: 'EXTRA_TEST_TOKEN' }];
  assert.equal(run(elevated, ...flags, '--allow-env', 'EXTRA_TEST_TOKEN').json.code, 'agent_probe_changed');
  const valid = proposal(context);
  assert.equal(run({ ...valid, probe: {} }, ...flags).json.code, 'agent_probe_changed');
  const result = run(valid, ...flags);
  assert.equal(result.json.status, 'verified', result.stderr + result.stdout);
  assert.equal(result.json.feedback.attempt, 2);
  assert.equal(tools.runs().length, 2);
  for (const key of ['agent.json', 'latest.json']) assert.doesNotMatch(readFileSync(file(`${directory}/${key}`), 'utf8'), /SAFE_ONLY/);
  assert.equal(readJSON(file('.genesis/edd/harness/harness.json')).runtime_digest, result.json.runtime_digest);
  const status = () => verificationStatus(repo, CHANGE, spec, changeRuntime(repo, CHANGE)).status;
  assert.equal(status(), 'verified');
  newEval(repo, CHANGE, { journey: true, caseBrief: true });
  put(target, { ...valid, probe: {} });
  assert.equal(status(), 'stale');
});

test('host budget persists across CLI calls; no self-awarded verification, fake evidence or override', (t) => {
  const { inspect, run, tools } = setup(t, true);
  const ctx = inspect().json;
  const flags = ['--env', 'docker'];
  const first = proposal(ctx);
  for (const change of [{ status: 'verified' }, { env: 'docker' }, { evidence: [] }, { context_digest: 'old' },
    { evidence: [{ field: 'start', source: '../main.py', reason: 'trust me' }] }]) {
    assert.equal(run({ ...first, ...change }, ...flags).json.code, 'agent_proposal_invalid');
  }
  for (let n = 1; n <= 3; n++) assert.equal(run(proposal(ctx, `bad${n}.py`), ...flags).json.feedback.retry, n < 3);
  assert.equal(run(first, ...flags).json.code, 'agent_budget_spent');
  assert.equal(tools.runs().length, 3);
});

test('managed intake reviews even complete metadata, protects caller input and never repairs a business failure', async (t) => {
  const { send, request, file, tools } = setup(t);
  const log = [];
  const result = await send({ ...verify, mode: 'eval', share: ['main.py'], propose(ctx) {
    log.push(ctx);
    return proposal(ctx, log.length === 1 ? 'wrong.py' : 'main.py');
  } });
  assert.equal(result.verdict, 'fail');
  assert.equal(log.length, 2);
  assert.equal(log[1].history[0].stage, 'start');
  assert.equal(log[1].previous.runtime.start[1], 'wrong.py');
  assert.equal(log[0].excerpts[0].text, '# public stdin example');
  assert.doesNotMatch(JSON.stringify([result, log]), /SYNTHETIC_ONLY|CASE_ONLY|NEVER_SEND|DO_NOT_SEND|LOCAL_DOC_ONLY/);
  assert.equal(tools.runs().length, 3);
  assert.ok(!existsSync(file('.genesis')));
  const again = await send({ agent: 'managed', propose: (ctx) => proposal(ctx) }, { ...request, runtime: result.runtime });
  assert.equal(again.digest, result.runtime_digest);
  assert.ok(again.agent.evidence.length);
});

test('managed requests cannot authorize execution, disclose secrets, run inline code or lower probe requirements', async (t) => {
  const { send, request, tools } = setup(t);
  assert.throws(() => send({ ...verify, allowEnv: 'TOKEN' }), { code: 'intake_invalid' });
  assert.throws(() => send({ ...verify, env: undefined }), { code: 'intake_invalid' });
  assert.throws(() => send({}, { ...request, agent: 'managed' }), { code: 'intake_invalid' });
  await assert.rejects(send({ agent: 'managed', propose: (ctx) => ({ ...proposal(ctx), probe: 'x'.repeat(65536) }) },
    { ...request, spec: {} }), { code: 'agent_proposal_invalid' });
  const changed = (runtime) => (ctx) => ({ ...proposal(ctx), runtime: { ...launch('main.py'), ...runtime } });
  await assert.rejects(send({ ...verify, propose: changed({ interface: { kind: 'http' } }) }), { code: 'agent_constraint_changed' });
  await assert.rejects(send({ ...verify, propose: changed({ start: ['python', '-c', 'print(1)'] }) }), { code: 'agent_proposal_invalid' });
  await assert.rejects(send({ ...verify, propose: (ctx) => ({ ...proposal(ctx), probe: {} }) }), { code: 'agent_proposal_invalid' });
  assert.equal(tools.runs().length, 0);
  await assert.rejects(send({ ...verify, propose: (ctx) => ctx.attempt === 1 ? proposal(ctx, 'bad.py') : changed({ probeChecks: { fields: { '$': 'object' } } })(ctx) }), { code: 'agent_probe_changed' });
  assert.equal(tools.runs().length, 1);
  const result = await send({ ...verify, propose: (ctx) => proposal(ctx, `bad${ctx.attempt}.py`) });
  assert.equal(result.status, 'blocked');
  assert.equal(result.agent.history.length, 3);
  assert.equal(result.agent.history.at(-1).retry, false);
  assert.equal(tools.runs().length, 4);
});

test('managed repair refuses source drift before a second execution', async (t) => {
  const { send, put, tools } = setup(t);
  const result = await send({ ...verify, propose(ctx) {
    if (ctx.attempt === 1) return proposal(ctx, 'wrong.py');
    put('main.py', '# changed');
    return proposal(ctx);
  } });
  assert.equal(result.stage, 'stale');
  assert.equal(tools.runs().length, 1);
});

test('loopback chat transport is opt-in, handles missing input and rejects malformed or redirecting providers', async (t) => {
  const { root, send, tools } = setup(t);
  let calls = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.doesNotMatch(raw, /NEVER_SEND|DO_NOT_SEND|SYNTHETIC_ONLY|CASE_ONLY|LOCAL_DOC_ONLY/);
    const ctx = JSON.parse(JSON.parse(raw).messages[1].content);
    calls++;
    if (calls === 3) { res.writeHead(302, { location: '/other' }); res.end(); return; }
    const content = calls === 1 ? JSON.stringify({ schemaVersion: 1, context_digest: ctx.context_digest, missing: ['start'] }) : 'not-json';
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  send({});
  const env = { ...process.env, GENESIS_EDD_RUNTIME_AGENT_MODEL: 'fixture', GENESIS_EDD_RUNTIME_AGENT_KEY: '',
    GENESIS_EDD_RUNTIME_AGENT_URL: `http://127.0.0.1:${server.address().port}/chat` };
  async function call() {
    try { await promisify(execFile)(process.execPath, [path.join(ROOT, 'bin/genesis-edd.js'), 'intake', 'request.json', '--repo', root, '--agent', 'managed'], { env }); }
    catch (error) { assert.equal(error.code, 1); return JSON.parse(error.stdout || error.stderr); }
    assert.fail('expected a nonzero CLI result');
  }
  assert.equal((await call()).status, 'needs_input');
  assert.equal((await call()).code, 'agent_proposal_invalid');
  assert.equal((await call()).code, 'agent_unavailable');
  assert.equal(calls, 3);
  assert.equal(tools.runs().length, 0);
});

test('Python detection distinguishes pip, uv, ambiguous tooling and concrete runtime versions', (t) => {
  const { repo, put } = setup(t);
  put('requirements.txt', '');
  const detect = () => resolveRuntime(repo, { start: ['python', 'main.py'], interface: protocol });
  const pip = detect();
  assert.deepEqual(pip.runtime.install, [['python', '-m', 'pip', 'install', '-r', 'requirements.txt']]);
  assert.match(runtimeHarness(repo, pip).files['environment/Dockerfile'], /FROM python:3\.12\.12-slim-bookworm/);
  assert.ok(resolveRuntime(repo, {}).missing.some(({ field }) => field === 'start'));
  put('pyproject.toml', ''); put('uv.lock', '');
  assert.deepEqual(detect().runtime.install, [['uv', 'sync', '--frozen']]);
  assert.match(runtimeHarness(repo, detect()).files['environment/Dockerfile'], /uv==0\.6\.17/);
  put('poetry.lock', '');
  assert.equal(detect().status, 'needs_input');
  assert.equal(resolveRuntime(repo, { runtime: { name: 'python', version: '3.11' } }).status, 'needs_input');
  assert.throws(() => resolveRuntime(repo, { runtime: { name: 'python', version: 'latest' } }), { code: 'runtime_invalid' });
});

test('Dockerfile adapter copies only a pinned artifact into the runner and rejects invalid recipes', (t) => {
  const { repo, put } = setup(t);
  const declare = { runtime: { name: 'dockerfile' }, start: ['./server'], interface: protocol };
  put('Dockerfile', 'FROM scratch AS first\nFROM scratch AS output\nCOPY server /app/server\n');
  const prepared = resolveRuntime(repo, declare);
  const text = runtimeHarness(repo, prepared).files['environment/Dockerfile'];
  assert.match(text, /FROM python:3\.12\.12-slim-bookworm AS runtime-install\nWORKDIR \/app\nCOPY --from=output \/app\/ \/app\//);
  put('Dockerfile', 'FROM scratch\nFROM scratch\n');
  assert.throws(() => resolveRuntime(repo, prepared.runtime), { code: 'runtime_stale' });
  assert.throws(() => runtimeHarness(repo, resolveRuntime(repo, declare)), { code: 'runtime_unsupported' });
  assert.throws(() => resolveRuntime(repo, { ...declare, install: [['sh']] }), { code: 'runtime_invalid' });
});

test('shape checks reject false readiness, wrong types, missing fields and error envelopes; only mock traffic counts', async (t) => {
  const { send, put, repo } = setup(t);
  const code = `import runpy, sys
f = runpy.run_path(sys.argv[1])['probe_failure']
assert f({'a': {'b': 1}}, {'fields': {'$': 'object', 'a.b': 'number'}}) is None
assert f({'ok': 1}, {'ready': ['ok']}) == 'not_ready:0'
assert f({'a': True}, {'fields': {'a': 'number'}}) == 'type:0'
assert f({}, {'fields': {'a': 'null'}}) == 'missing:0'
assert f({'err': None}, {'absent': ['err']}) == 'present:0'`;
  execFileSync('python3', ['-I', '-c', code, path.join(ROOT, 'src/harbor/verify_runtime.py')]);
  const checks = { observed: ['slack'] };
  assert.equal(resolveRuntime(repo, { ...launch('main.py'), probeChecks: checks }).status, 'needs_input');
  assert.throws(() => resolveRuntime(repo, { ...launch('main.py'), probeChecks: { expect: 3 } }), { code: 'runtime_invalid' });
  put('app/results.json', { 'runtime-probe': { ...pass, 'service-slack': 'pass', $evidence: { 'service-slack': 'ready' } } });
  const unused = await send({ ...verify, propose: (ctx) => ({ ...proposal(ctx), runtime: { ...launch(`app${ctx.attempt}.py`), services: [{ id: 'slack' }], probeChecks: checks } }) });
  assert.equal(unused.gaps[0].code, 'runtime_service_unused');
  put('app/results.json', { 'runtime-probe': { ...pass, shape: 'fail', $evidence: { shape: 'missing:1' } } });
  const blocked = send({ mode: 'verify', env: 'docker' }, { schemaVersion: 1, application: { type: 'local', path: 'candidate' }, spec: { probe: {} }, runtime: launch('main.py') });
  assert.deepEqual(blocked.diagnostic, { rule: 'missing', index: 1 });
});

test('agent protocol limits request data and distinguishes runner faults from repairable launch failures', () => {
  assert.throws(() => parseAgentJSON('{"x":9007199254740993}'), { code: 'agent_proposal_invalid' });
  assert.throws(() => parseAgentJSON(' '.repeat(65537)), { code: 'agent_proposal_invalid' });
  assert.throws(() => proposalFor({ files: [] }, { schemaVersion: 1, missing: [] }), { code: 'agent_proposal_invalid' });
  const entry = beginAttempt([], { digest: 'id', runtime: launch('main.py') }, '{}');
  for (const stage of ['tools', 'context', 'stale', 'environment', 'timeout']) assert.equal(feedback(entry, { status: 'blocked', stage }).retry, false);
  assert.equal(feedback(entry, { status: 'blocked', stage: 'start', blocked_case: 'a' }).retry, false);
  const stopped = [feedback(entry, { status: 'blocked', stage: 'harbor' })];
  assert.throws(() => beginAttempt(stopped, { digest: 'other', runtime: launch('other.py') }, '{}'), { code: 'agent_repair_stopped' });
  assert.equal(beginAttempt(stopped, { digest: 'id', runtime: launch('main.py') }, '{}').attempt, 2);
});

test('a stale inspection cannot approve changed source; an existing project routes first to inspection', (t) => {
  const { repo, inspect, run, put, tools } = setup(t, true);
  const status = cli(['workflow', 'status', CHANGE, '--repo', repo, '--full']);
  assert.equal(status.status, 0, status.stderr);
  const choice = status.json.suggestion.options.find((row) => row.path === 'eval');
  assert.equal(choice.command[0], 'inspect');
  const ctx = inspect().json;
  put('main.py', '# changed API; re-inspect');
  assert.equal(run(proposal(ctx), '--env', 'docker').json.code, 'agent_proposal_invalid');
  assert.equal(tools.runs().length, 0);
  assert.notEqual(inspect().json.context_digest, ctx.context_digest);
});

test('repairs can add a discovered provider, but cannot remove one or relax the technical probe', () => {
  const initial = { digest: 'initial', runtime: launch('main.py') };
  const entry = beginAttempt([], initial, '{}');
  const history = [feedback(entry, { status: 'blocked', stage: 'start' })];
  const extra = { digest: 'extra', runtime: { ...initial.runtime, services: [{ id: 'slack' }] } };
  history.push(feedback(beginAttempt(history, extra, '{}'), { status: 'blocked', stage: 'services' }));
  assert.throws(() => beginAttempt(history, initial, '{}'), { code: 'agent_probe_changed' });
  assert.throws(() => beginAttempt(history, { ...extra, runtime: { ...extra.runtime, probeChecks: undefined } }, '{}'), { code: 'agent_probe_changed' });
});
