import { existsSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { ROOT } from './project.js';

const hosted = new Set(['hosted', 'native'].flatMap((name) =>
  JSON.parse(readFileSync(path.join(ROOT, 'skills/write-eval/assets', name + '.json'), 'utf8'))));

function access() {
  const url = process.env.GENESIS_EDD_RUNNER_URL;
  const ticket = process.env.GENESIS_EDD_RUNNER_TOKEN;
  if (url || ticket) return { url, ticket };
  const config = path.join(os.homedir(), '.config/genesis-edd/runner.json');
  try {
    const info = lstatSync(config);
    if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid()) return {};
    return JSON.parse(readFileSync(config, 'utf8'));
  } catch { return {}; }
}

export function runnerTools() {
  const gaps = [];
  const { url, ticket } = access() ?? {};
  let valid = false;
  try {
    const origin = new URL(url);
    valid = origin.protocol === 'https:' && url === origin.origin;
  } catch { /* report configuration without echoing credentials */ }
  if (!valid || typeof ticket !== 'string' || !ticket.trim()) {
    gaps.push({ code: 'runner_access_missing', kind: 'technical', owner: 'user', layer: 'machine',
      message: 'Configure GENESIS_EDD_RUNNER_URL (HTTPS origin) and a Genesis run ticket in GENESIS_EDD_RUNNER_TOKEN. No provider login is required.' });
  }
  return { harbor: 'harbor 0.27.0', docker: null, cpus: 1, gaps };
}

// Only transform the portable copy. Keep the kit and original checks intact.
export function stageInstaBox(task) {
  const dir = path.join(task, 'environment');
  const file = path.join(dir, 'docker-compose.yaml');
  if (!existsSync(file)) throw new Error('The hosted runner needs a generated Compose task.');
  const doc = parse(readFileSync(file, 'utf8'), { merge: true });
  const main = doc.services?.main;
  if (!main || !main.build) throw new Error('Expected the generated main build.');
  const names = Object.keys(doc.services).filter((key) => key !== 'main');
  if (names.length > 100) throw new Error('Too many services for one trial.');
  const hosts = {};
  const loopback = /^service:([a-z][a-z0-9_-]*)$/.exec(main.network_mode)?.[1];
  if (names.length && main.network_mode !== undefined && !names.includes(loopback)) {
    throw new Error('A loopback provider must reference a generated service.');
  }
  for (const name of names) {
    const service = doc.services[name];
    if (!/^[a-z][a-z0-9_-]*$/.test(name) || service.command?.[1] !== '/opt/standin.py' ||
        doc.configs?.[name+'-config']?.file !== './.edd-kit/standins/'+name+'.json' ||
        doc.configs?.[name+'-seed']?.file !== './standins/'+name+'.json') {
      throw new Error('Unsupported custom service '+name+'. Use the standard stand-in kit.');
    }
    if (hosted.has(name)) {
      const seed = JSON.parse(readFileSync(path.join(dir, 'standins', name+'.json')));
      if (Object.keys(seed).some((key) => key !== 'collections')) throw new Error('Hosted seeds must contain collections only.');
    }
    hosts[name] = name === loopback ? '127.0.0.1' : '127.0.0.' + (Object.keys(hosts).length+2);
    delete doc.services[name];
    delete doc.configs[name+'-config'];
    delete doc.configs[name+'-seed'];
  }
  if (names.length) {
    delete doc.configs.standin;
    delete main.depends_on;
    delete main.network_mode;
    delete doc.volumes;
    main.extra_hosts = hosts;
    main.volumes = ['./.edd-receipts:/evidence/services:ro', './.edd-bus:/opt/edd-bus:ro'];
    if (!doc.networks?.default?.internal) throw new Error('Hosted stand-ins require a sealed network.');
  } else if (main.network_mode !== 'none') throw new Error('Hosted tasks must disable public networking.');
  main.stop_grace_period ??= '0s';
  writeFileSync(file, stringify(doc, { lineWidth: 0 }));
  return hosts;
}

export function hostedCall(item, target, logs, options, steps) {
  const attempts = options.attempts ?? 1;
  const args = { steps, agent: options.agent, desktop: options.desktop, model: options.model, services: item.hosts,
    hosted_required: Object.keys(item.hosts).filter((name) => hosted.has(name)) };
  return { id: item.id, target, logs, attempts, timeout: options.timeout, overlay: { services: ['main'], kept: [] },
    log: path.join(logs,'harbor.log'), cwd: target, timeout_ms: options.timeout * attempts * 60_000,
    command: ['python3','-I',path.join(ROOT,'src/hosted_client.py'),item.directory,options.harness,logs,String(attempts),JSON.stringify(args)],
    env: {}, unset: options.withheld ?? [] };
}
