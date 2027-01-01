import { pythonCommand, spawnPython } from './python.js';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parse, stringify } from './dependencies.js';
import { cloudBlocked, cloudModes, cloudServiceBindings } from './hosted-job.js';
import { cloudPackageCall, hostedService, stageInstaBox } from './instabox.js';
import { stageDaytonaTask as stagePortableTask } from './daytona.js';
import { frozenTwinServices, portableTwinBindings } from './twin-only.js';
import { adaptTwinLayout, twinBuildFiles, twinLaunchKit } from './twin-package.js';
import { runtimeAgent } from './runtime-harness.js';
import { assertOutsideRepo, localPath, projectRoot, ROOT } from './project.js';

const client = path.join(ROOT, 'src/hosted_client.py');
const text = { type: 'string' };
const json = (file) => {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 128 * 1024) throw cloudBlocked('metadata_invalid');
  return JSON.parse(readFileSync(file, 'utf8'));
};

function stageTwinCloudTask(repo, task, kit, requested, services, scratch, generated) {
  // An embedded kit takes precedence in portable staging. Do not pair an
  // inferred adapter with a different recorder already inside the task.
  if (generated && existsSync(localPath(task, 'environment/.edd-kit'))) throw cloudBlocked('twin_kit_required');
  const staged = stagePortableTask({ id: 'twin-cloud', directory: task }, { scratch, tree: repo, harness: kit, selectFiles: twinBuildFiles });
  const composeFile = path.join(staged, 'environment', 'docker-compose.yaml');
  if (!existsSync(composeFile)) throw cloudBlocked('twin_compose_missing');
  let compose;
  try { compose = parse(readFileSync(composeFile, 'utf8'), { merge: true }); }
  catch { throw cloudBlocked('twin_compose_invalid'); }
  if (!compose || typeof compose !== 'object' || Array.isArray(compose) ||
      !compose.services || typeof compose.services !== 'object' || Array.isArray(compose.services) ||
      !compose.services.main || typeof compose.services.main !== 'object' || Array.isArray(compose.services.main)) {
    throw cloudBlocked('twin_compose_invalid');
  }

  const defined = requested.filter((name) => Object.hasOwn(compose.services, name));
  const official = Object.keys(compose.services).filter((name) => name !== 'main' && hostedService(name));
  if (official.some((name) => !requested.includes(name))) throw cloudBlocked('twin_compose_service_mismatch');
  let changes = [];
  if (defined.length === requested.length) {
    changes = adaptTwinLayout(staged, compose, requested, generated);
    if (changes.length) writeFileSync(composeFile, stringify(compose, { lineWidth: 0 }));
    try {
      services = stageInstaBox(staged, {
        cloudServices: requested,
        serviceHosts: services,
        slackRecordReplies: requested.includes('slack') && Boolean(compose.configs?.record),
      });
    } catch (error) {
      throw new Error(`Twin-only Cloud rejected the Compose package: ${error.message}`);
    }
    compose = parse(readFileSync(composeFile, 'utf8'), { merge: true });
  } else if (defined.length !== 0 || generated || !services) {
    throw cloudBlocked('twin_compose_service_mismatch');
  }

  const hosted = compose.services?.main;
  const receiptMount = './.edd-receipts:/evidence/services:ro';
  const busMount = './.edd-bus:/opt/edd-bus:ro';
  let sourceContext;
  let dockerfile;
  try {
    if (hosted?.build?.context !== './.edd-source' || typeof hosted.build.dockerfile !== 'string' || hosted.network_mode) {
      throw cloudBlocked('twin_compose_not_cloud_ready');
    }
    sourceContext = localPath(path.dirname(composeFile), hosted.build.context);
    dockerfile = localPath(sourceContext, hosted.build.dockerfile);
  } catch { throw cloudBlocked('twin_compose_not_cloud_ready'); }
  if (!hosted || compose.networks?.default?.internal !== true ||
      !lstatSync(sourceContext, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(dockerfile, { throwIfNoEntry: false })?.isFile() ||
      !Array.isArray(hosted.volumes) || !hosted.volumes.includes(receiptMount) || !hosted.volumes.includes(busMount) ||
      !hosted.extra_hosts || typeof hosted.extra_hosts !== 'object' || Array.isArray(hosted.extra_hosts) ||
      requested.some((name) => hosted.extra_hosts[name] !== services[name]) ||
      requested.some((name) => Object.hasOwn(compose.services, name))) {
    throw cloudBlocked('twin_compose_not_cloud_ready');
  }
  return { staged, changes, services };
}

function twinInputBindings(task) {
  const file = path.join(task, 'tests', 'checks.json');
  if (!existsSync(file)) return {};
  const checks = json(file);
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) throw cloudBlocked('input_binding_invalid');
  if (Object.hasOwn(checks, 'journey_case') &&
      (!checks.journey_case || typeof checks.journey_case !== 'object' || Array.isArray(checks.journey_case))) {
    throw cloudBlocked('input_binding_invalid');
  }
  const bindings = checks.journey_case?.input_bindings;
  if (bindings === undefined || (Array.isArray(bindings) && !bindings.length)) return {};
  if (!Array.isArray(bindings) || bindings.length > 64 ||
      bindings.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw cloudBlocked('input_binding_invalid');
  }
  return { input_bindings: structuredClone(bindings) };
}

function login(url) {
  const result = spawnPython(['-I', client, '--cloud-login', url ?? ''], {
    cwd: process.cwd(), stdio: 'inherit', timeout: 20 * 60_000,
  });
  if (result.error?.code === 'ENOENT') throw cloudBlocked('python_missing');
  if (result.error?.code === 'ETIMEDOUT') throw cloudBlocked('client_deadline');
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}

function call([command, ...args], cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 1024 * 1024 });
  if (result.error?.code === 'ENOENT') throw cloudBlocked('python_missing');
  if (result.error?.code === 'ETIMEDOUT') throw cloudBlocked('client_deadline');
  let output;
  try { output = JSON.parse(result.stdout); } catch { throw cloudBlocked('cloud_client_failed'); }
  if (result.status !== 0 && output.status !== 'blocked') throw cloudBlocked('cloud_client_failed');
  return output;
}

// Package preview runs offline. Only submit can send the approved bytes.
export function cloudMain(argv) {
  const [action] = argv;
  if (['login', 'status', 'logout'].includes(action)) {
    // Project launchers can append --repo. Status is still account-wide:
    // never read a repository to choose the runner or its credentials.
    const options = { login: { url: text }, status: { repo: text }, logout: {} }[action];
    const { values } = parseArgs({ args: argv.slice(1), options, strict: true });
    if (action === 'login') return login(values.url);
    return call([...pythonCommand(), '-I', client, action === 'status' ? '--cloud-status' : '--cloud-logout'], process.cwd());
  }
  if (!['pack', 'submit', 'resume'].includes(action)) throw new Error('cloud takes login, status, logout, pack, submit or resume.');
  const { values } = parseArgs({ args: argv.slice(1), options: { repo: text, ...(action === 'pack'
    ? { mode: text, task: text, kit: text, request: text, agent: text, model: text, 'twin-sidecar': { type: 'boolean' } }
    : { state: text, ...(action === 'submit' ? { 'approve-sha256': text } : {}) }) }, strict: true });
  const repo = projectRoot(values.repo ?? '.');
  assertOutsideRepo(repo);
  if (action === 'pack') {
    const { mode, model } = values;
    const generateKit = values['twin-sidecar'] && values.kit === undefined;
    const agent = values.agent ?? (generateKit && mode === 'eval' ? runtimeAgent : undefined);
    if (!cloudModes.includes(mode)) throw cloudBlocked('unsupported_mode');
    if (mode !== 'eval' && (agent || model)) throw cloudBlocked('unsupported_cloud_configuration');
    if (mode === 'eval' && !agent) throw cloudBlocked('agent_required');
    if (!values.task || (!values.kit && !generateKit)) throw new Error('cloud pack requires --task and --kit inside the selected project.');
    const task = localPath(repo, values.task);
    let kit = generateKit ? null : localPath(repo, values.kit);
    if (!lstatSync(task).isDirectory() || (kit && !lstatSync(kit).isDirectory()) || !lstatSync(path.join(task, 'task.toml')).isFile()) {
      throw cloudBlocked('package_invalid');
    }
    const request = values.request ? json(localPath(repo, values.request)) : {};
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw cloudBlocked('metadata_invalid');
    if (values['twin-sidecar'] && Object.hasOwn(request, 'service_bindings')) throw cloudBlocked('twin_binding_override');
    const { services: hosts = {}, service_bindings = {}, ...extra } = request;
    let services = hosts;
    let bindings = values['twin-sidecar'] ? null : service_bindings;
    if (Object.keys(extra).length || !services || typeof services !== 'object' || Array.isArray(services) ||
        Object.values(services).some((host) => typeof host !== 'string' || !/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host) ||
          host.split('.').some((part) => Number(part) > 255 || String(Number(part)) !== part))) throw cloudBlocked('metadata_invalid');
    if (values['twin-sidecar'] && values.request && !Object.keys(services).length) throw cloudBlocked('twin_services_required');
    const state = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'genesis-cloud-'));
    // The packer needs the transport shape to encode the metadata but strips
    // authorization from the archive. The user authorizes the digest at submit.
    let stageRoot;
    try {
      let packageTask = task;
      let twinOptions = {};
      let adaptations, launch;
      if (values['twin-sidecar']) {
        stageRoot = mkdtempSync(path.join(state, 'stage-'));
        const requested = values.request ? Object.keys(services) : frozenTwinServices(repo, values.task);
        if (generateKit) {
          kit = twinLaunchKit(repo, stageRoot, requested, agent);
          launch = { agent: runtimeAgent, source: 'Dockerfile', cwd: '/app' };
        }
        ({ staged: packageTask, changes: adaptations, services } =
          stageTwinCloudTask(repo, task, kit, requested, values.request ? services : undefined, stageRoot, generateKit));
        bindings = portableTwinBindings(repo, values.task, { stagedTask: packageTask });
        twinOptions = twinInputBindings(packageTask);
      }
      const cloud = { mode, source: 'cloud', runtime: 'instabox',
        service_bindings: cloudServiceBindings(bindings, Object.keys(services)) };
      const packed = call(cloudPackageCall(packageTask, kit, path.join(state, 'input.tgz'), {
        cloud: { ...cloud, upload_authorized: true }, services, hosted_required: Object.keys(services),
        steps: 1, ...twinOptions, ...(agent ? { agent } : {}), ...(model ? { model } : {}),
      }), repo);
      if (stageRoot) rmSync(stageRoot, { recursive: true, force: true });
      writeFileSync(path.join(state, 'manifest.json'), JSON.stringify({ ...cloud, input_sha256: packed.input_sha256 }), { flag: 'wx', mode: 0o600 });
      return { status: 'packed', state, task: values.task, kit: values.kit ?? 'generated',
        ...(values['twin-sidecar'] ? { packaging: 'twin-cloud-portable', adaptations, ...(launch ? { launch } : {}) } : {}),
        ...cloud, ...packed, upload_authorized: false };
    } catch (error) {
      rmSync(state, { recursive: true, force: true });
      throw error;
    }
  }
  if (!values.state) throw new Error(`cloud ${action} requires --state from cloud pack.`);
  const state = path.resolve(repo, values.state);
  if (!lstatSync(state).isDirectory()) throw cloudBlocked('job_state_invalid');
  const manifest = json(path.join(state, 'manifest.json'));
  if (action === 'submit' && (!/^[a-f0-9]{64}$/.test(values['approve-sha256'] ?? '') || values['approve-sha256'] !== manifest.input_sha256)) {
    throw cloudBlocked('upload_not_authorized');
  }
  return call([...pythonCommand(), '-I', client, `--${action}-packed`, state, JSON.stringify(manifest)], repo);
}
