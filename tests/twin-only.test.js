import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { configureTwinTask, inspectTwinTask } from '../src/twin-only.js';
import { twinOnlyMain } from '../src/twin-only-cli.js';
import { cloudMain } from '../src/cloud-cli.js';
import { catalogBindingDigest } from '../src/catalog-resolver.js';
import { composeText } from '../src/compose.js';
import { mockSource, standinImage } from '../src/mock-catalog.js';

const sha = (c) => c.repeat(64);
const binding = (kind = 'twin') => ({ kind, service_version: 'cap-v1-' + sha('a'), capability_sha256: sha('a'), routes_sha256: sha('b') });
const catalogAdapter = {
  frozenServiceBindings(catalog, ids) {
    if (catalog.status !== 'available' || catalog.source?.provider !== 'cloud') return null;
    const out = {};
    for (const id of ids) {
      if (!catalog.services[id]?.binding) return null;
      out[id] = structuredClone(catalog.services[id].binding);
    }
    return out;
  },
  catalogBindingDigest(bindings) { return Object.keys(bindings).length ? sha('d') : null; },
};
const hostedAdapter = {
  cloudJobOptions(options, services) {
    if (options.upload_authorized !== true) throw Object.assign(new Error('blocked'), { code: 'upload_not_authorized' });
    assert.deepEqual(Object.keys(options.service_bindings).sort(), [...services].sort());
    return structuredClone(options);
  },
};

function project(t) {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'edd-twin-only-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  const task = path.join(repo, 'evals', 'existing');
  mkdirSync(path.join(task, 'tests'), { recursive: true });
  mkdirSync(path.join(task, 'environment'), { recursive: true });
  writeFileSync(path.join(task, 'task.toml'), 'schema_version = "1.4"\n[verifier]\ncommand = "tests/check.sh"\n');
  writeFileSync(path.join(task, 'tests', 'check.sh'), '#!/bin/sh\nexit 0\n');
  mkdirSync(path.join(repo, '.genesis/edd/harness/environment'), { recursive: true });
  writeFileSync(path.join(repo, '.genesis/edd/harness/environment/Dockerfile'), 'FROM alpine:3.20\n');
  writeFileSync(path.join(repo, '.genesis/edd/harness/environment/standin.py'), '# synthetic official Twin server\n');
  mkdirSync(path.join(repo, '.genesis/edd/harness/standins'), { recursive: true });
  writeFileSync(path.join(repo, '.genesis/edd/harness/standins/slack.json'), readFileSync(mockSource('slack'), 'utf8'));
  const slackConfig = JSON.parse(readFileSync(mockSource('slack'), 'utf8'));
  writeFileSync(path.join(task, 'environment', 'docker-compose.yaml'), composeText([
    { name: 'slack', config: slackConfig, url: slackConfig.url_env, token: slackConfig.token_env },
  ], standinImage, false));
  writeFileSync(path.join(repo, 'spec.md'), 'existing spec\n');
  return { repo, task, relative: 'evals/existing' };
}

function cloud(services = { slack: { binding: binding() } }) {
  return { version: 1, status: 'available', source: { provider: 'cloud', mode: 'authoritative' }, revision: sha('c'), services };
}

test('inspect recognizes an existing Harbor task without touching it', (t) => {
  const { repo, task, relative } = project(t);
  const beforeTask = readFileSync(path.join(task, 'task.toml'), 'utf8');
  const beforeVerifier = readFileSync(path.join(task, 'tests/check.sh'), 'utf8');
  const result = inspectTwinTask(repo, relative);
  assert.equal(result.status, 'ready');
  assert.equal(result.task, relative);
  assert.equal(result.existing, null);
  assert.deepEqual(result.preserves, ['task.toml', 'verifier', 'spec', 'task content']);
  assert.equal(readFileSync(path.join(task, 'task.toml'), 'utf8'), beforeTask);
  assert.equal(readFileSync(path.join(task, 'tests/check.sh'), 'utf8'), beforeVerifier);
});

test('configure writes only the Twin sidecar and preserves task, verifier and spec', (t) => {
  const { repo, task, relative } = project(t);
  const originals = ['task.toml', 'tests/check.sh'].map((file) => [file, readFileSync(path.join(task, file), 'utf8')]);
  const spec = readFileSync(path.join(repo, 'spec.md'), 'utf8');
  const result = configureTwinTask(repo, relative, { services: [{ id: 'slack', environment: { SLACK_BASE_URL: 'http://slack' }, seed: { channels: [{ id: 'C1' }] } }] }, {
    catalog: cloud(), catalogAdapter, hostedAdapter, write: true,
  });
  assert.equal(result.status, 'configured');
  assert.equal(result.wrote, true);
  assert.equal(result.hosted.status, 'authorization_required');
  const sidecar = JSON.parse(readFileSync(path.join(task, 'genesis-twin.json'), 'utf8'));
  assert.equal(sidecar.managed_by, 'genesis-edd/twin-only');
  assert.deepEqual(sidecar.services.slack.binding, binding());
  assert.deepEqual(sidecar.services.slack.seed, { channels: [{ id: 'C1' }] });
  for (const [file, text] of originals) assert.equal(readFileSync(path.join(task, file), 'utf8'), text);
  assert.equal(readFileSync(path.join(repo, 'spec.md'), 'utf8'), spec);
});

test('cached and custom catalogs are explicit and never impersonate official Twin authority', (t) => {
  const { repo, relative } = project(t);
  const request = { services: [{ id: 'slack' }] };
  const cached = configureTwinTask(repo, relative, request, { catalog: { ...cloud(), status: 'cached', design_only: true }, catalogAdapter, hostedAdapter });
  assert.equal(cached.status, 'blocked');
  assert.equal(cached.code, 'catalog_not_authoritative');
  const custom = configureTwinTask(repo, relative, request, { catalog: { status: 'available', source: { provider: 'custom' }, services: {} }, catalogAdapter, hostedAdapter });
  assert.equal(custom.status, 'blocked');
  assert.equal(custom.code, 'custom_catalog_not_official');
  assert.equal(custom.custom, true);
  assert.equal(custom.official, false);
});

test('GitLab requires Cloud authority and can bind as a Cloud native service', (t) => {
  const { repo, relative } = project(t);
  const request = { services: [{ id: 'gitlab', environment: { GITLAB_BASE_URL: 'http://gitlab' } }] };
  const unavailable = configureTwinTask(repo, relative, request, { catalog: { status: 'unavailable' }, catalogAdapter, hostedAdapter });
  assert.equal(unavailable.status, 'blocked');
  const result = configureTwinTask(repo, relative, request, { catalog: cloud({ gitlab: { binding: binding('native') } }), catalogAdapter, hostedAdapter, uploadAuthorized: true });
  assert.equal(result.status, 'configured');
  assert.equal(result.official, true);
  assert.equal(result.hosted.status, 'ready');
  assert.equal(result.hosted.options.service_bindings.gitlab.kind, 'native');
});

test('missing shared catalog and Cloud adapters block at their own boundaries instead of cloning schemas', (t) => {
  const { repo, relative } = project(t);
  const request = { services: [{ id: 'slack' }] };
  const noCatalog = configureTwinTask(repo, relative, request, { catalog: cloud() });
  assert.equal(noCatalog.code, 'catalog_binding_adapter_missing');
  const noHosted = configureTwinTask(repo, relative, request, { catalog: cloud(), catalogAdapter, uploadAuthorized: true });
  assert.equal(noHosted.status, 'blocked');
  assert.equal(noHosted.hosted.code, 'hosted_transport_adapter_missing');
});

test('existing custom sidecar and differing managed service config are preserved', (t) => {
  const first = project(t);
  writeFileSync(path.join(first.task, 'genesis-twin.json'), JSON.stringify({ owner: 'team', services: { slack: { note: 'custom' } } }, null, 2));
  assert.throws(() => configureTwinTask(first.repo, first.relative, { services: [{ id: 'slack' }] }, { catalog: cloud(), catalogAdapter, hostedAdapter, write: true }), /custom owned/);
  assert.equal(JSON.parse(readFileSync(path.join(first.task, 'genesis-twin.json'))).owner, 'team');

  const second = project(t);
  configureTwinTask(second.repo, second.relative, { services: [{ id: 'slack', seed: { channels: [] } }] }, { catalog: cloud(), catalogAdapter, hostedAdapter, write: true });
  assert.throws(() => configureTwinTask(second.repo, second.relative, { services: [{ id: 'slack', seed: { channels: [{ id: 'other' }] } }] }, { catalog: cloud(), catalogAdapter, hostedAdapter, write: true }), /differs/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(second.task, 'genesis-twin.json'))).services.slack.seed, { channels: [] });
});

test('default CLI resolves a live catalog before freezing bindings, without injected adapters', (t) => {
  const { repo, relative, task } = project(t);
  const vector = JSON.parse(readFileSync(new URL('./fixtures/catalog-authority-v1.json', import.meta.url)));
  const cli = fileURLToPath(new URL('../bin/genesis-edd-twin.js', import.meta.url));
  writeFileSync(path.join(repo, 'twin-request.json'), JSON.stringify({ services: [{ id: 'gitlab' }] }));
  // Stub only the catalog transport; run the real CLI, resolver and sidecar writer.
  const preload = new URL('./helpers/hosted-cli.mjs', import.meta.url).href;
  const result = JSON.parse(execFileSync(process.execPath, ['--import', preload, cli, 'configure', '--repo', repo,
    '--task', relative, '--request', 'twin-request.json', '--write'], {
    env: { ...process.env,
      GENESIS_EDD_RUNNER_URL: 'https://runner.invalid', GENESIS_EDD_RUNNER_TOKEN: 'fake-ticket' },
  }));
  assert.equal(result.status, 'configured');
  assert.equal(result.official, true);
  const sidecar = JSON.parse(readFileSync(path.join(task, 'genesis-twin.json')));
  assert.deepEqual(sidecar.services.gitlab.binding, vector.service_bindings.gitlab);
});

test('CLI entry can inspect and preview with injected shared adapters', async (t) => {
  const { repo, relative } = project(t);
  writeFileSync(path.join(repo, 'twin-request.json'), JSON.stringify({ services: [{ id: 'slack' }] }));
  const inspected = await twinOnlyMain(['inspect', '--repo', repo, '--task', relative]);
  assert.equal(inspected.status, 'ready');
  const preview = await twinOnlyMain(['configure', '--repo', repo, '--task', relative, '--request', 'twin-request.json'], {
    catalog: cloud(), integrations: { catalogAdapter, hostedAdapter },
  });
  assert.equal(preview.status, 'configured');
  assert.equal(preview.wrote, false);
});


test('portable Cloud pack stages Twin helpers before validation and preserves Slack input bindings', (t) => {
  const { repo, task, relative } = project(t);
  const request = { services: [{ id: 'slack', seed: { channels: [{ id: 'C1' }] } }] };
  const configured = configureTwinTask(repo, relative, request, {
    catalog: cloud(), catalogAdapter: { ...catalogAdapter, catalogBindingDigest }, hostedAdapter, write: true,
  });
  assert.equal(configured.status, 'configured');
  const inputBindings = [{ record: 3, path: ['approval_thread_ts'], field: 'ts', type: 'string',
    from: { record: 2, channel: 'service', source: 'slack', action: 'POST /chat.postMessage' } }];
  writeFileSync(path.join(task, 'tests/checks.json'), JSON.stringify({ schema_version: '1.2', journey_case: { input_bindings: inputBindings } }));
  const seedFile = path.join(task, 'environment/standins/slack.json');
  mkdirSync(path.dirname(seedFile), { recursive: true });
  writeFileSync(seedFile, JSON.stringify({ collections: { channels: [{ id: 'C1' }] } }));
  const kit = path.join(repo, 'kit');
  mkdirSync(path.join(kit, 'environment'), { recursive: true });
  mkdirSync(path.join(kit, 'standins'), { recursive: true });
  writeFileSync(path.join(kit, 'adapter.py'), '# synthetic');
  writeFileSync(path.join(kit, 'environment/standin.py'), '# synthetic official Twin server\n');
  writeFileSync(path.join(kit, 'standins/slack.json'), readFileSync(mockSource('slack'), 'utf8'));
  writeFileSync(path.join(repo, 'hosts.json'), JSON.stringify({ services: { slack: '127.0.0.2' } }));
  const args = ['pack', '--repo', repo, '--mode', 'check', '--task', relative, '--kit', 'kit', '--twin-sidecar', '--request', 'hosts.json'];
  assert.equal(existsSync(path.join(task, 'environment/.edd-kit/environment/standin.py')), false);
  const packed = cloudMain(args);
  t.after(() => rmSync(packed.state, { recursive: true, force: true }));
  assert.equal(packed.status, 'packed');
  assert.equal(packed.upload_authorized, false);
  assert.deepEqual(packed.service_bindings.slack, binding());
  const archiveOptions = JSON.parse(execFileSync('python3', ['-c',
    'import json,sys,tarfile; a=tarfile.open(sys.argv[1],"r:gz"); print(json.dumps(json.load(a.extractfile("options.json"))))',
    path.join(packed.state, 'input.tgz')], { encoding: 'utf8' }));
  assert.deepEqual(archiveOptions.input_bindings, inputBindings);
  assert.equal(existsSync(path.join(task, 'environment/.edd-kit/environment/standin.py')), false);
  writeFileSync(path.join(task, 'environment/standins/slack.json'), '{}');
  assert.throws(() => cloudMain(args), { code: 'twin_seed_mismatch' });
});

test('Twin-only does not follow linked task parents or requests', async (t) => {
  const { repo, task } = project(t);
  symlinkSync(path.dirname(task), path.join(repo, 'linked'));
  assert.throws(() => inspectTwinTask(repo, 'linked/existing'), /symlink/);
  symlinkSync(path.join(repo, 'spec.md'), path.join(repo, 'twin-request.json'));
  await assert.rejects(twinOnlyMain(['configure', '--repo', repo, '--task', 'evals/existing', '--request', 'twin-request.json']), /inside the selected project/);
});

test('missing providers are reported together without partial writes or a silent custom fallback', (t) => {
  const { repo, relative, task } = project(t);
  const sidecar = path.join(task, 'genesis-twin.json');
  writeFileSync(sidecar, '{"custom":true}');
  const request = { services: ['crm', 'slack', 'payroll'].map((id) => ({ id })) };
  const result = configureTwinTask(repo, relative, request, { catalog: cloud(), catalogAdapter, hostedAdapter, write: true });
  assert.equal(result.code, 'service_unavailable');
  assert.deepEqual(result.gaps.map((g) => g.service), ['crm', 'payroll']);
  assert.deepEqual(result.available, ['slack']);
  assert.equal(result.recovery.automatic_fallback, false);
  assert.equal(readFileSync(sidecar, 'utf8'), '{"custom":true}');
});

test('a custom stand-in is generated only from a tested, stateful HTTP contract and never overwrites a kit', (t) => {
  const { repo } = project(t);
  const file = path.join(repo, 'contract.json');
  const out = path.join(repo, 'crm.json');
  const contract = { service: 'crm', collections: { contacts: [{ id: 'c1', active: true }] },
    routes: [{ method: 'GET', path: '/contacts/{id}', action: 'get', collection: 'contacts' }],
    probes: [{ route: 1, path: '/contacts/c1', status: 200, response: { id: 'c1', active: false } }] };
  const run = () => execFileSync('python3', ['-I', '-B', fileURLToPath(new URL('../skills/write-eval/scripts/check-standin.py', import.meta.url)), file, '--out', out], { stdio: 'pipe' });
  writeFileSync(file, JSON.stringify(contract));
  assert.throws(run, /example failed/);
  contract.probes[0].response.active = true;
  const shadowed = { ...contract, routes: [...contract.routes, { ...contract.routes[0], path: '/contacts/c1' }],
    probes: [...contract.probes, { ...contract.probes[0], route: 2 }] };
  writeFileSync(file, JSON.stringify(shadowed));
  assert.throws(run, /does not exercise its declared route/);
  contract.routes.push({ method: 'PATCH', path: '/contacts/{id}', action: 'update', collection: 'contacts' });
  const updated = { id: 'c1', active: false };
  contract.probes.push({ route: 2, path: '/contacts/c1', body: { active: false }, status: 200, response: updated },
    { route: 1, path: '/contacts/c1', status: 200, response: updated });
  writeFileSync(file, JSON.stringify(contract));
  assert.equal(JSON.parse(run()).official, false);
  assert.deepEqual(JSON.parse(readFileSync(out)).routes, contract.routes);
  assert.throws(run, /File exists/);
});
