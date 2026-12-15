import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { localCatalog, supportsBrowserRoute } from '../src/catalog.js';

function catalog(t, definitions = {}) {
  const kit = mkdtempSync(path.join(os.tmpdir(), 'edd-browser-catalog-'));
  t.after(() => rmSync(kit, { recursive: true, force: true }));
  mkdirSync(path.join(kit, 'standins'));
  for (const [name, routes] of Object.entries(definitions)) {
    writeFileSync(path.join(kit, 'standins', name + '.json'), JSON.stringify({ routes }));
  }
  const { services, issues } = localCatalog(kit, { hashes: false });
  assert.deepEqual(issues, []);
  return JSON.parse(JSON.stringify(services));
}

const page = (path) => ({
  path, headers_out: { 'Content-Type': 'text/html; charset=utf-8' }, body: '<main>Order details</main>',
});

test('library pages support browser reads while robots and form submission stay HTTP only', (t) => {
  const { web } = catalog(t);
  assert.deepEqual(web.interfaces, ['http', 'browser']);
  assert.deepEqual(web.browser_routes, ['GET /*']);
  for (const target of ['GET /', 'GET /pricing', 'GET /blog/{slug}']) {
    assert.ok(supportsBrowserRoute(web, target), target);
  }
  for (const target of ['GET /robots.txt', 'GET /robots.txt/', 'POST /pricing', '* /*',
    'GET /__standin/ledger', 'GET /../private', 'GET /a?key=value', null]) {
    assert.equal(supportsBrowserRoute(web, target), false, target);
  }
});

test('the first matching handler decides whether a GET serves a page', (t) => {
  const invoice = { path: '/orders/{id}/invoice', body: { total: 10 } };
  const orders = page('/orders/*');
  const { store, portal, api } = catalog(t, {
    store: [invoice, { method: '*', path: '/orders/export' }, orders],
    portal: [orders, invoice],
    api: [{ path: '/*' }, page('/receipts'), page('/*')],
  });
  assert.deepEqual(store.browser_routes, ['GET /orders/*']);
  assert.equal(supportsBrowserRoute(store, 'GET /orders/23/invoice'), false);
  assert.equal(supportsBrowserRoute(store, 'GET /orders/export'), false);
  assert.ok(supportsBrowserRoute(store, 'GET /orders/23'));
  assert.ok(supportsBrowserRoute(portal, 'GET /orders/23/invoice'));
  assert.deepEqual(api.interfaces, ['http']);
  assert.equal(Object.hasOwn(api, 'browser_routes'), false);
});

test('page declarations require a successful HTML response, not a filename or request header', (t) => {
  const { manuals, orders } = catalog(t, {
    manuals: [
      { ...page('/guide/{slug}'), method: 'get', headers_out: { 'content-TYPE': 'Text/HTML; charset=UTF-8' } },
      { ...page('/terms'), headers_out: { 'Content-Type': 'application/xhtml+xml' } },
    ],
    orders: [
      { path: '/orders.html', headers: page('/').headers_out, body: '<main>Orders</main>' },
      { ...page('/purchase'), method: 'POST' }, { ...page('/all'), method: '*' },
      { ...page('/data'), headers_out: { 'Content-Type': 'application/json' } },
      { ...page('/notes'), headers_out: { 'Content-Type': 'text/html-extra' } },
      { ...page('/download'), headers_out: { ...page('/').headers_out, 'Content-Disposition': 'attachment' } },
      { ...page('/status'), body: { ok: true } }, { ...page('/missing'), status: 404 },
      { ...page('/empty'), status: 204 }, { ...page('/callback'), sequence: [{ body: 'OK' }] },
    ],
  });
  assert.deepEqual(manuals.browser_routes, ['GET /guide/{slug}', 'GET /terms']);
  assert.ok(supportsBrowserRoute(manuals, 'GET /guide/returns'));
  assert.doesNotMatch(JSON.stringify(manuals), /Order details|charset/);
  assert.deepEqual(orders.interfaces, ['http']);
  assert.equal(Object.hasOwn(orders, 'browser_routes'), false);
  assert.equal(supportsBrowserRoute(orders, 'GET /data'), false);
  assert.equal(supportsBrowserRoute(null, 'GET /data'), false);
});
