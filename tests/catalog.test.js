import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { localCatalog, supportsRoute } from '../src/catalog.js';
import { ROOT } from '../src/project.js';

function kit(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'edd-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'standins');
  mkdirSync(dir);
  const write = (name, data) => writeFileSync(path.join(dir, name + '.json'),
    typeof data === 'string' ? data : JSON.stringify(data));
  return { root, dir, write };
}

test('eval discovers host catalog extensions before prepare and prefers the kit after binding', (t) => {
  const host = kit(t), project = kit(t);
  host.write('bookshop', { url_env: 'SHOP_URL', token_env: 'SHOP_TOKEN', routes: [{ path: '/books', body: 'private-body' }] });
  const key = 'GENESIS_EDD_CATALOG_DIR';
  const prior = process.env[key];
  t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  process.env[key] = host.dir;
  const read = () => localCatalog(project.root).services.bookshop;
  const entry = read();
  assert.equal(entry.kind, 'library');
  assert.deepEqual(entry.routes, ['GET /books']);
  assert.doesNotMatch(JSON.stringify(entry), /private-body|SHOP_TOKEN/);
  project.write('bookshop', { routes: [{ path: '/bound' }] });
  assert.equal(read().kind, 'kit');
  assert.deepEqual(read().routes, ['GET /bound']);
  project.write('bookshop', 'invalid');
  assert.equal(read(), undefined);
});

test('public route templates cover only the requested method and path shapes', () => {
  const routes = ['POST /issues/{id}', 'GET /health', '* /v1/*', 'GET /docs/{id}/details'];
  for (const label of ['POST /issues/45', 'POST /issues/{issue_id}', 'GET /health/', '* /v1/*',
    'PATCH /v1/docs/1', 'GET /docs/{key}/details']) assert.ok(supportsRoute(routes, label), label);
  for (const label of ['GET /issues/45', '* /issues/45', 'POST /issues/*', 'GET /{anything}',
    'GET /docs//details', 'GET /docs/1/other', 'POST /issues/45/detail', 'POST /issues/', 'GET /v1']) {
    assert.equal(supportsRoute(routes, label), false, label);
  }
  for (const label of ['GET /__standin/state', 'GET /__standin', 'GET https://private/', 'GET //private',
    'GET /a/../b', 'GET /%2e%2e/b', 'GET /a?token=x', 'POST /a#b', 'POST /a\n', 'GET /{a}/{a}',
    'GET /*/other', 'GET /a\\b', 'TRACE /a', null, {}]) {
    assert.equal(supportsRoute(['* /*'], label), false, String(label));
  }
});

test('dollar signs are literal path characters and do not change template or privacy rules', (t) => {
  const { root, write } = kit(t);
  write('documents', { routes: [{ path: '/files/{id}/$value' }, { path: '/a$b' }] });
  const { services, issues } = localCatalog(root, { hashes: false });
  assert.deepEqual(issues, []);
  const { routes } = services.documents;
  assert.deepEqual(routes, ['GET /a$b', 'GET /files/{id}/$value']);
  assert.ok(supportsRoute(routes, 'GET /files/42/$value'));
  assert.equal(supportsRoute(routes, 'GET /files/42/value'), false);
  assert.equal(supportsRoute(routes, 'GET /files/42/$other'), false);
  for (const invalid of ['GET /files/../$value', 'GET /files//$value', 'GET /files/{$id}/$value',
    'GET /files/$value?query', 'GET /files/$value#part', 'GET /__standin/$value']) {
    assert.equal(supportsRoute(['* /*'], invalid), false, invalid);
  }
});

test('library services are discoverable without a project and carry no synthetic event promises', (t) => {
  const { services, issues } = localCatalog(path.join(kit(t).root, 'not-created'));
  assert.deepEqual(issues, []);
  assert.equal(services.slack.kind, 'library');
  assert.deepEqual(services.slack.interfaces, ['http', 'mcp']);
  assert.ok(services.slack.operations.includes('post_message'));
  assert.ok(services.slack.routes.includes('POST /chat.postMessage'));
  assert.ok(services.notion.operations.includes('set_option'));
  assert.ok(services.resend.operations.includes('send_email'));
  assert.ok(services.resend.routes.includes('POST /emails'));
  assert.deepEqual(services.slack.events, []);
  assert.deepEqual(services.slack.evidence, ['requests', 'state']);
  assert.deepEqual(services.notion.compatible_client_routes_sha256, []);
});

test('kit replaces the library and exposes only metadata and reachable recipes', (t) => {
  const { root, write } = kit(t);
  const op = (path) => ({ rule: { type: 'effect', service: 'slack', path }, request: { method: 'POST', path } });
  write('slack', {
    headers: { authorization: 'secret-header' }, note: 'secret-note',
    collections: { tasks: [{ id: 'secret-seed' }] },
    routes: [{ method: 'POST', path: '/tasks/{id}', body: { reply: 'secret-body' } },
      { path: '/tasks' }, { path: '/tasks', when: { 'query.user': 'secret-name' } }],
    operations: { add: op('/tasks/{task}'), absent: op('/missing'), fake: { request: { path: '/tasks' } } },
    events: ['fake_event'],
  });
  const result = localCatalog(root);
  assert.deepEqual(result.issues, []);
  const entry = result.services.slack;
  assert.equal(entry.kind, 'kit');
  assert.deepEqual(entry.interfaces, ['http']);
  assert.deepEqual(entry.routes, ['GET /tasks', 'POST /tasks/{id}']);
  assert.deepEqual(entry.operations, ['add']);
  assert.deepEqual(entry.collections, ['tasks']);
  assert.deepEqual(entry.events, []);
  assert.doesNotMatch(JSON.stringify(entry), /secret/);
  assert.deepEqual(localCatalog(root), result);
});

test('route hash matches VM Python encoding for escaped Unicode, numeric keys, integral floats and order', (t) => {
  const { root, write } = kit(t);
  write('labels', '{"routes":[{"path":"/labels/{id}","body":{"10":"课程🌈","2":1.0}},{"method":"POST","path":"/labels"}]}');
  const hash = 'bad51525d90d67f024cee4bc9265150a6397032f784d89c75d4b834d49a30c84';
  assert.equal(localCatalog(root).services.labels.routes_sha256, hash);
  write('labels', '{"routes":[{"method":"POST","path":"/labels"},{"path":"/labels/{id}","body":{"10":"课程🌈","2":1.0}}]}');
  assert.notEqual(localCatalog(root).services.labels.routes_sha256, hash);
});

test('malformed, private or symlinked overrides cannot fall back to library metadata', (t) => {
  const { root, dir, write } = kit(t);
  write('notion', '{"leaked":');
  write('gmail', { routes: [{ path: '/bad?leaked=true' }] });
  write('unsafe', { routes: [{ path: '/__standin/ledger' }] });
  write('nonexistent', { routes: [], mcp: 'unknown' });
  symlinkSync(path.join(dir, 'missing'), path.join(dir, 'slack.json'));
  const catalog = localCatalog(root);
  assert.deepEqual(catalog.issues.map(({ service }) => service), ['gmail', 'nonexistent', 'notion', 'slack', 'unsafe']);
  for (const { service } of catalog.issues) assert.ok(!Object.hasOwn(catalog.services, service));
  assert.doesNotMatch(JSON.stringify(catalog), /leaked/);
  const other = kit(t);
  rmSync(other.dir, { recursive: true });
  symlinkSync(dir, other.dir);
  assert.ok(localCatalog(other.root).issues.length);
  assert.deepEqual(localCatalog(other.root).services, {});
});

test('hosted-only handlers really return 501, even when a project renames a service', (t) => {
  const assets = path.join(ROOT, 'skills/write-eval/assets');
  const read = (name) => JSON.parse(readFileSync(path.join(assets, name + '.json'), 'utf8'));
  const names = read('hosted-only');
  const { root, write } = kit(t);
  write('mixed', { hosted_only: false, routes: [{ path: '/health' }, { path: '/submit', protocol: names[0] }] });
  write('plain', { hosted_only: true, routes: [{ path: '/health' }] });
  const { services } = localCatalog(root);
  assert.equal(services.plain.hosted_only, false);
  assert.equal(services.mixed.hosted_only, true);
  assert.equal(services.stripe.hosted_only, false);
  assert.ok(names.length);
  for (const protocol of names) {
    assert.ok(read('native').includes(protocol));
    assert.equal(services[protocol].hosted_only, true);
  }
  // Import only the shipped engine. Missing files or non-stub handlers fail.
  const code = `
import json, sys
sys.path.insert(0, sys.argv[1])
import standin
print(json.dumps([standin.PROTOCOLS[name](None, {}, {})[0] for name in sys.argv[2:]]))
`;
  const statuses = execFileSync('python3', ['-I', '-B', '-c', code, assets, ...names], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(statuses), names.map(() => 501));
});
