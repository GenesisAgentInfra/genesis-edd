import { stringify } from './dependencies.js';
import { standinImage } from './mock-catalog.js';
import { runtimeBindings, validModelAlias } from './runtime-contract.js';

// A new package is sealed: its program runs without network access, so no
// remote service, a model included, decides its result. task.toml stays
// public, since Harbor's egress sidecar would take over every service without
// network settings of its own.
export const sealedCompose = `# The evaluated program runs without network access, so no remote service,
# a model included, can decide its result. Add environment/Dockerfile, or a
# build for main, to make the environment. With stand-in services, give every
# service only networks declared internal: true instead of network_mode: none,
# so main reaches them by name and nothing reaches outside networks.
services:
  main:
    network_mode: none
`;

// Both the disposable probe and the package use exactly the same isolation,
// service readiness, bindings and evidence mounts.
export const MARK = '# written by eval plan';

// A package's Compose file: main built from the project as eval new's kit
// Dockerfile builds it, and each stand-in on the kit's image, with the kit's
// config and then the package's seed, its ledger and state on the evidence
// volume, which main reads only. record.py, when the kit has it, lets the
// adapter and the fixtures record the program's reply in main.
export function providerOrigin(name, config) {
  return `http://${config.sdk_loopback === true ? '127.0.0.1' : name}:8080`;
}

const health = (...args) => ({ test: ['CMD', ...args], interval: '1s', timeout: '3s', retries: 30 });

function attachDependencies(runtime, main, configs) {
  const extra = {};
  if (!runtime) return extra;
  for (const { kind, provider, env, alias, basePath } of runtimeBindings(runtime)) {
    if (kind === 'mock') continue;
    main.environment ??= {};
    if (kind === 'port') {
      if (!main.configs) throw new Error('The HTTP adapter requires the generated recorder.');
      main.environment[env] = String(runtime.interface.port);
      configs.http = { file: '${GENESIS_EDD_HARNESS}/environment/record_http.py' };
      main.configs.push({ source: 'http', target: '/opt/record_http.py' });
    } else if (kind === 'env' || kind === 'secret') {
      main.environment[env] = `\${${env}:?required runtime variable}`;
    } else if (kind === 'synthetic') {
      main.environment[env] = `genesis-test-${alias ?? 'edd-model'}`;
    } else if (provider === 'postgres') {
      main.environment[env] = 'postgresql://edd:synthetic@edd-postgres:5432/edd';
      extra['edd-postgres'] = { image: 'postgres:16.6-alpine', environment: { POSTGRES_USER: 'edd', POSTGRES_PASSWORD: 'synthetic' },
        healthcheck: health('pg_isready', '-h', '127.0.0.1', '-U', 'edd') };
    } else if (provider === 'redis') {
      main.environment[env] = 'redis://edd-redis:6379/0';
      extra['edd-redis'] = { image: 'redis:7.4.2-alpine', healthcheck: health('redis-cli', 'ping') };
    } else if (provider === 'stub') {
      if (alias !== undefined && !validModelAlias(alias, runtime.services?.map(({ id }) => id))) throw new Error('Invalid internal model alias.');
      main.environment[env] = `http://${alias ?? 'edd-model'}:8080${basePath ?? '/v1'}`;
      configs.model = { file: '${GENESIS_EDD_HARNESS}/environment/model_stub.py' };
      extra['edd-model'] = { image: standinImage, configs: [{ source: 'model', target: '/opt/model_stub.py' }],
        ...(alias ? { networks: { default: { aliases: [alias] } } } : {}),
        command: ['python3', '-I', '/opt/model_stub.py'], healthcheck: health('python3', '-c', "from urllib.request import urlopen; urlopen('http://127.0.0.1:8080/health', timeout=2).close()") };
    } else throw new Error('No such local runtime dependency.');
  }
  return extra;
}

export function composeText(standins, image, record, desktop = false, runtime, { intervals = true } = {}) {
  const main = { build: { context: '${GENESIS_EDD_REPO}', dockerfile: '.genesis/edd/harness/environment/Dockerfile' },
    ...(desktop ? { environment: { DISPLAY: ':99' } } : {}),
    ...(record ? { configs: [{ source: 'record', target: '/opt/record.py' }] } : {}) };
  const configs = record ? { record: { file: '${GENESIS_EDD_HARNESS}/environment/record.py' } } : {};
  const extra = attachDependencies(runtime, main, configs);
  const names = [...standins.map(({ name }) => name), ...Object.keys(extra)];
  if (!names.length) return `${MARK}\n${stringify({ services: { main: { ...main, network_mode: 'none' } }, ...(record ? { configs } : {}) }, { lineWidth: 0 })}`;
  if (standins.length) configs.standin = { file: '${GENESIS_EDD_HARNESS}/environment/standin.py' };
  // A client requiring HTTP on localhost shares only the provider network
  // namespace. Files, processes and the read-only evidence mount stay separate.
  const loopback = standins.filter(({ config }) => config.sdk_loopback === true);
  if (loopback.length > 1) throw new Error('Two SDKs require the same loopback port.');
  const services = { main: { ...main,
    ...(loopback.length ? { network_mode: 'service:' + loopback[0].name } : {}),
    environment: { ...main.environment, ...Object.fromEntries(standins.flatMap(({ name, config, url, token }) => [[url, providerOrigin(name, config)], [token, `genesis-test-${name}`]])) },
    ...(standins.length ? { volumes: ['evidence:/evidence/services:ro'] } : {}),
    depends_on: Object.fromEntries(names.map((name) => [name, { condition: 'service_healthy' }])) }, ...extra };
  for (const { name } of standins) {
    configs[`${name}-config`] = { file: `\${GENESIS_EDD_HARNESS}/standins/${name}.json` };
    configs[`${name}-seed`] = { file: `./standins/${name}.json` };
    services[name] = {
      image,
      configs: [{ source: 'standin', target: '/opt/standin.py' }, { source: `${name}-config`, target: `/opt/${name}.json` }, { source: `${name}-seed`, target: `/opt/${name}.seed.json` }],
      command: ['python3', '/opt/standin.py', '--config', `/opt/${name}.json`, '--config', `/opt/${name}.seed.json`, '--port', '8080',
        '--ledger', `/evidence/services/${name}.jsonl`, '--state', `/evidence/services/${name}.state.json`],
      volumes: ['evidence:/evidence/services'],
      healthcheck: { test: ['CMD', 'python3', '-c', "from urllib.request import urlopen; urlopen('http://localhost:8080/__standin/state', timeout=2).close()"],
        interval: '1s', timeout: '3s', retries: 20 },
    };
  }
  const volumes = standins.length ? { evidence: {} } : undefined;
  if (intervals && record && services.slack) {
    // Only the privileged recorder publishes invocation intervals. The mock
    // sees neither caller input nor output, and exposes no event control API.
    volumes.intervals = {};
    services.main.volumes.push('intervals:/run/edd-records:ro');
    services.slack.volumes.push('intervals:/run/edd-records');
  }
  return `${MARK}\n${stringify({ services, configs, volumes, networks: { default: { internal: true } } }, { lineWidth: 0 })}`;
}
