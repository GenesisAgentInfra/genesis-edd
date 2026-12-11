import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { stageDaytonaTask } from '../src/daytona.js';
import { cleanupRun, startRun } from '../src/run.js';
import { CHANGE, cli, readRecord, readyProject } from './helpers/edd.js';
import { SUCCESS, runIds, scratch, valueOf } from './helpers/run.js';

test('Daytona trials use Harbor on a machine without Docker and preserve the selected backend', (t) => {
  const { repo, tools, runs } = readyProject(t, { layout: 'project', check: false });
  tools.docker(false);
  for (const name of ['DAYTONA_API_KEY', 'DAYTONA_JWT_TOKEN', 'DAYTONA_ORGANIZATION_ID']) {
    const saved = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
  }
  const args = ['run', 'start', CHANGE, '--env', 'daytona', '--repo', repo, '--trial', '--result', '--case', SUCCESS];
  const missing = cli(args);
  assert.equal(missing.json.gaps[0].code, 'daytona_auth_missing');
  assert.deepEqual(runIds(runs), []);
  process.env.DAYTONA_API_KEY = 'test-only-daytona-credential';
  const status = cli(['workflow', 'status', CHANGE, '--repo', repo, '--env', 'daytona', '--full']);
  const trial = status.json.actions.find(({ command }) => command.includes('--trial'));
  assert.ok(trial.allowed);
  assert.equal(valueOf(trial.command, '--env'), 'daytona');
  const result = cli(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.execution_status, 'completed');
  assert.equal(result.json.backend, 'daytona');
  assert.equal(result.json.cases[0].id, SUCCESS);
  assert.equal(tools.dockerBuilds().length, 0);
  const { argv } = tools.runs().at(-1);
  assert.equal(valueOf(argv, '--env'), 'daytona');
  assert.equal(existsSync(valueOf(argv, '-p')), false);
  const record = readRecord(result.json.directory).run;
  assert.equal(record.environment_ref.backend, 'daytona');
  assert.equal(record.build_identity, undefined);
  assert.ok(!JSON.stringify(record).includes(process.env.DAYTONA_API_KEY));
  assert.throws(() => cleanupRun(repo, CHANGE, { run: result.json.run_id }), /Daytona sandbox/);
  assert.throws(() => startRun(repo, CHANGE, { env: 'daytona', affected: true }), /--affected/);
  assert.throws(() => startRun(repo, CHANGE, { env: 'other' }), /--env/);
});

test('Harbor gets portable source, Dockerfile and service config without prior runs, keys or excluded files', (t) => {
  const { repo, root } = readyProject(t, { layout: 'project', check: false });
  const harness = path.join(repo, '.genesis/edd/harness');
  const directory = path.join(root, 'evals', SUCCESS);
  const compose = path.join(directory, 'environment/docker-compose.yaml');
  const scratchDir = scratch(t, 'edd-daytona-');
  const kit = path.join(harness, 'standins');
  mkdirSync(kit, { recursive: true });
  writeFileSync(path.join(kit, 'service.json'), '{}');
  appendFileSync(compose, 'configs:\n  service:\n    file: ${GENESIS_EDD_HARNESS}/standins/service.json\n');
  const original = readFileSync(compose, 'utf8');
  writeFileSync(path.join(repo, '.env.local'), 'private');
  writeFileSync(path.join(repo, 'app/private.txt'), 'private');
  appendFileSync(path.join(repo, '.dockerignore'), '\napp/private.txt\n');
  const task = stageDaytonaTask({ directory, id: SUCCESS }, { scratch: scratchDir, tree: repo, harness });
  const environment = path.join(task, 'environment');
  const config = parse(readFileSync(path.join(environment, 'docker-compose.yaml'), 'utf8'));
  const build = config.services.main.build;
  const context = path.resolve(environment, build.context);
  assert.equal(readFileSync(path.resolve(environment, config.configs.service.file), 'utf8'), '{}');
  assert.ok(existsSync(path.join(context, build.dockerfile)));
  assert.ok(existsSync(path.join(context, 'app/results.json')));
  for (const file of ['.git', '.env.local', 'app/private.txt', '.genesis/edd/harness/standins', '.genesis/edd/' + CHANGE + '/runs']) {
    assert.equal(existsSync(path.join(context, file)), false, file);
  }
  assert.equal(readFileSync(compose, 'utf8'), original);
  writeFileSync(compose, original.replace(/dockerfile: .*/, 'dockerfile: .env.local'));
  assert.throws(() => stageDaytonaTask({ directory, id: 'private' }, { scratch: scratchDir, tree: repo, harness }), /private build input/);
  writeFileSync(compose, original.replace('${GENESIS_EDD_REPO}', '$GENESIS_EDD_REPO').replace(/dockerfile: .*/, 'dockerfile_inline: FROM scratch'));
  const inline = stageDaytonaTask({ directory, id: 'inline' }, { scratch: scratchDir, tree: repo, harness });
  assert.ok(existsSync(path.join(inline, 'environment', build.context, 'app/results.json')));
  writeFileSync(compose, original);
  symlinkSync(path.join(repo, '.env.local'), path.join(kit, 'link'));
  assert.throws(() => stageDaytonaTask({ directory, id: 'unsafe' }, { scratch: scratchDir, tree: repo, harness }), /link/);
});
