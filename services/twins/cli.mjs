#!/usr/bin/env node
// Operator CLI. The session file is private; only the env command's output belongs in the agent.
import { open, readFile, unlink } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const usage = 'node cli.mjs catalog|create|status|env|state|events|reset|destroy [--session FILE] [--service NAME ...] [--seed FILE] [--ttl SECONDS] [--after SEQ]';

function origin(input) {
  if (!input) throw Error('Set TWINS_URL to the trusted service origin');
  const u = new URL(input);
  if (u.username || u.password || u.href !== u.origin + '/' ||
      (u.protocol !== 'https:' && !(u.protocol === 'http:' && (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.railway.internal'))))) {
    throw Error('Use a bare HTTPS origin, localhost, or a Railway private origin');
  }
  return u.origin;
}

async function request(base, path, token, method = 'GET', body) {
  const response = await fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  if (!response.ok) throw Error('Twins returned HTTP ' + response.status + ': ' + (await response.text()).slice(0,200));
  if (response.status !== 204) return response.json();
}

async function main() {
  const { positionals, values: v } = parseArgs({ allowPositionals: true, options: {
    session: {type:'string'}, service: {type:'string', multiple:true}, seed: {type:'string'},
    ttl: {type:'string'}, after: {type:'string'}, help: {type:'boolean', short:'h'} } });
  if (v.help) return usage;
  const [op] = positionals;
  const names = ['catalog','create','status','env','state','events','reset','destroy'];
  if (!names.includes(op) || positionals.length !== 1) throw Error(usage);
  if (op === 'catalog') return request(origin(process.env.TWINS_URL), '/v1/catalog');
  if (!v.session) throw Error('--session FILE is required (owner-only file)');
  if (op === 'create') {
    const base = origin(process.env.TWINS_URL);
    if (!process.env.TWINS_CREATE_KEY || !v.service?.length) throw Error('Set TWINS_CREATE_KEY and specify --service');
    const seed = v.seed && JSON.parse(await readFile(v.seed,'utf8'));
    const file = await open(v.session, 'wx', 0o600);
    try {
      const run = await request(base, '/v1/runs', process.env.TWINS_CREATE_KEY, 'POST',
        { services: v.service, seed, ttl_seconds: v.ttl === undefined ? undefined : Number(v.ttl) });
      await file.writeFile(JSON.stringify({ base, ...run }) + '\n');
      return { id: run.id, expires_at: run.expires_at, services: Object.keys(run.services) };
    } catch (error) { await unlink(v.session); throw error; }
    finally { await file.close(); }
  }
  const s = JSON.parse(await readFile(v.session, 'utf8'));
  const base = origin(s.base);
  if (process.env.TWINS_URL && origin(process.env.TWINS_URL) !== base) throw Error('Session belongs to another origin');
  const path = '/v1/runs/' + encodeURIComponent(s.id);
  if (op === 'env') return Object.fromEntries(Object.values(s.services).flatMap(x =>
    [[x.url_env, base + x.base_path], [x.token_env, s.agent_token]]));
  if (op === 'destroy') {
    await request(base, path, s.owner_token, 'DELETE'); await unlink(v.session);
    return { destroyed: s.id };
  }
  if (op === 'reset') return request(base, path + '/reset', s.owner_token, 'POST');
  const suffix = op === 'status' ? '' : '/' + op + (op === 'events' && v.after ? '?after=' + encodeURIComponent(v.after) : '');
  return request(base, path + suffix, s.owner_token);
}

main().then(value => console.log(typeof value === 'string' ? value : JSON.stringify(value,null,2)))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
