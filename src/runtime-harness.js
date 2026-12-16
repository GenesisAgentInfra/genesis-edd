// The launch part of a kit, independent of business checks and scenario seeds.
// Only the shipped adapter is imported on the host during verification.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ROOT, digest, genesisRuleGap, localPath, readJSON } from './project.js';
import { runtimeStandins, standinImage } from './mock-catalog.js';
import { modelStub, observerAgent } from './model-stub.js';
import { recordedModel } from './runtime-contract.js';
import { standinServer } from './standin.js';

export const kit = '.genesis/edd/harness';
export const manifest = 'genesis-generated.json';
export const runtimeAgent = 'genesis_runtime:RuntimeAgent';

export function runtimeProblem(code, message) {
  return Object.assign(new Error(message), { code, gaps: [{ code, message, kind: 'technical', owner: 'agent', layer: 'kit' }] });
}

export function serviceFiles(standins) {
  if (!standins.length) return {};
  return {
    'environment/standin.py': standinServer(),
    ...Object.fromEntries(standins.map(({ name, configText }) => [`standins/${name}.json`, configText])),
  };
}

// A project recipe is a builder, never the verifier's base image. Only its
// /app artifact crosses into a clean runner stage. Keep the source digest in
// the contract, not the recipe itself. Isolated authoring and refresh can
// reconstruct a pinned previous recipe from the generated file.
const boundary = '\n# genesis: isolated artifact runner\n';
export function dockerRecipe(repo, file, expected) {
  const source = localPath(repo, file);
  if (!expected && existsSync(localPath(repo, `${file}.dockerignore`))) {
    throw runtimeProblem('runtime_unsupported', 'Use a single reviewed root .dockerignore or keep a custom kit. Per-recipe ignore rules are not supported.');
  }
  if (existsSync(source) && lstatSync(source).isFile() && lstatSync(source).size <= 131072) {
    const text = readFileSync(source, 'utf8');
    if (text.includes('\0') || text.includes('\ufffd')) throw runtimeProblem('runtime_invalid', 'Use a UTF-8 Dockerfile.');
    if (!expected || digest(text) === expected) return text;
  }
  if (expected) {
    const previous = localPath(repo, `${kit}/environment/Dockerfile`);
    if (existsSync(previous) && lstatSync(previous).isFile()) {
      const text = readFileSync(previous, 'utf8').split(boundary)[0];
      if (digest(text) === expected) return text;
    }
  }
  throw runtimeProblem('runtime_dockerfile_missing', 'Expected the selected project Dockerfile (regular UTF-8 file, up to 128 KiB).');
}

function builder(repo, runtime, corepack, uv) {
  const base = 'FROM python:3.12.12-slim-bookworm AS runtime-install';
  if (runtime.name === 'dockerfile') {
    const text = dockerRecipe(repo, runtime.file, runtime.sourceDigest);
    const stages = [...text.matchAll(/^\s*FROM[ \t]+([^\r\n]+)/gim)];
    const stage = stages.at(-1)?.[1].trim().match(/\sAS\s+([a-zA-Z][\w.-]*)$/i)?.[1];
    if (!stages.length || (stages.length > 1 && !stage) || text.includes(boundary) || /(^\s*#\s*(syntax|escape)\s*=|\bAS\s+runtime-(install|build)\b)/im.test(text)) {
      throw runtimeProblem('runtime_unsupported', 'Use a plain Dockerfile without parser directives, with a named final stage for multi-stage builds and an /app artifact.');
    }
    return [text + boundary + base, 'WORKDIR /app', `COPY --from=${stage ?? '0'} /app/ /app/`];
  }
  if (runtime.name === 'python') return [
    `FROM python:${runtime.version}-slim-bookworm AS runtime-install`,
    ...(uv ? ['RUN ["python","-m","pip","install","--no-cache-dir","uv==0.6.17"]', 'ENV UV_PYTHON_DOWNLOADS=never'] : []),
    'WORKDIR /app', 'COPY . /app/',
  ];
  return [`FROM node:${runtime.version}-bookworm-slim AS node`, base, 'COPY --from=node /usr/local/ /usr/local/',
    ...(corepack ? ['RUN ["corepack","enable"]'] : []), 'WORKDIR /app', 'COPY . /app/'];
}

// Never interpolate a user-supplied command as shell or Dockerfile syntax.
export function runtimeHarness(repo, prepared, { disposable = false } = {}) {
  const { runtime, workingDirectory, interface: api, start, install, build } = prepared.runtime;
  const http = api.kind === 'http' && api.input === 'json' && api.output === 'json' && api.lifecycle === 'persistent';
  const cli = api.kind === 'cli' && api.input === 'stdin-json' && api.output === 'stdout-json' && api.lifecycle === 'per-case';
  if (!['node', 'python', 'dockerfile'].includes(runtime.name) || !(cli || http)) {
    throw runtimeProblem('runtime_unsupported', 'Use Node, Python or Dockerfile artifacts with per-case stdin-json / stdout-json or persistent HTTP JSON. Keep a custom kit for other protocols.');
  }
  if (!/^\d+(?:\.\d+){0,2}$/.test(runtime.version)) throw runtimeProblem('runtime_version_required', 'Prepare with a concrete image version, e.g. --node-version 22, not a range.');
  if (!/^[a-zA-Z0-9._@/-]+$/.test(workingDirectory)) throw runtimeProblem('runtime_unsupported', 'The generated Dockerfile needs a simple working directory path.');
  const cwd = path.posix.join('/app', workingDirectory);
  const launch = { agent: runtimeAgent, runtime_digest: prepared.digest, stdin_mode: 'lines', cwd, start };
  if (http) launch.http = api;
  const standins = runtimeStandins(prepared.runtime.services);
  if (standins.length) launch.standin_image = standinImage;
  const corepack = [...install, ...build, start].some(([bin]) => bin === 'pnpm' || bin === 'yarn');
  const uv = [...install, ...build, start].some(([bin]) => bin === 'uv');
  const steps = (commands) => commands.map((args) => `RUN ${JSON.stringify(args)}`);
  const rootIgnore = localPath(repo, '.dockerignore');
  const ignore = existsSync(rootIgnore) ? readFileSync(rootIgnore, 'utf8') : '';
  if (!disposable && genesisRuleGap(ignore)) throw runtimeProblem('dockerignore_missing',
    'Add a .genesis exclusion to the project .dockerignore before building the application.');
  const recordModel = recordedModel(prepared.runtime);
  const adapter = readFileSync(path.join(ROOT, `src/harbor/${http ? 'http' : 'genesis'}_runtime.py`), 'utf8')
    .replace('LAUNCH = None', () => `LAUNCH = ${JSON.stringify({ start, cwd, http: launch.http })}`);
  const files = {
    ...serviceFiles(standins),
    'harness.json': `${JSON.stringify(launch, null, 2)}\n`,
    'genesis_runtime.py': recordModel ? observerAgent(adapter) : adapter,
    ...(http ? { 'environment/record_http.py': readFileSync(path.join(ROOT, 'src/harbor/record_http.py'), 'utf8') } : {}),
    ...(prepared.runtime.dependencies?.some(({ kind }) => kind === 'model')
      ? { 'environment/model_stub.py': modelStub(recordModel) } : {}),
    'environment/record.py': readFileSync(path.join(ROOT, 'skills/write-eval/assets/record.py'), 'utf8'),
    'environment/Dockerfile.dockerignore': [ignore, '.genesis', '.git', 'openspec', '.agents/skills', '.claude/skills',
      ...(runtime.name === 'node' ? [] : ['**/.venv', '**/venv', '**/__pycache__', '**/*.pyc', '**/.pypirc']),
      '**/node_modules', '**/.env', '**/.env.*', '**/.npmrc', '**/.netrc', '**/.ssh', '**/.aws', '**/.gnupg', '**/*.pem', '**/*.key', '**/*.p12', ''].join('\n'),
    'environment/Dockerfile': [
      ...builder(repo, runtime, corepack, uv), `WORKDIR ${cwd}`, ...steps(install),
      'FROM runtime-install AS runtime-build', ...steps(build), 'RUN ["mkdir","-p","/evidence"]', '',
    ].join('\n'),
  };
  const hashes = Object.fromEntries(Object.entries(files).map(([file, text]) => [file, digest(text)]));
  files[manifest] = `${JSON.stringify({ format: 'genesis.generated/1', runtime: prepared.runtime, digest: prepared.digest, hashes }, null, 2)}\n`;
  return { files, launch, standins, digest: digest(JSON.stringify(files)) };
}

// Additional business configuration is not part of the probe. Never replace
// a project's own Python, Dockerfile, recorder or different launch settings.
export function checkHarness(repo, harness, { allowMissing = false } = {}) {
  for (const [file, expected] of Object.entries(harness.files)) {
    const target = localPath(repo, `${kit}/${file}`);
    if (allowMissing && !existsSync(target)) continue;
    if (existsSync(target) && lstatSync(target).isFile()) {
      if (readFileSync(target, 'utf8') === expected) continue;
      if (file === 'harness.json' && !harness.launch.standin_image) {
        try {
          const { standin_image: ignored, ...settings } = readJSON(target);
          if (isDeepStrictEqual(settings, harness.launch)) continue;
        } catch { /* A malformed kit is a conflict too. Never quote its contents. */ }
      }
    }
    throw runtimeProblem('runtime_harness_changed', `Review ${kit}/${file}: missing or different from the prepared runtime kit. No custom files were overwritten.`);
  }
}

export function writeHarness(repo, harness) {
  checkHarness(repo, harness, { allowMissing: true });
  for (const [file, bytes] of Object.entries(harness.files)) {
    const target = localPath(repo, `${kit}/${file}`);
    if (existsSync(target)) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
  }
  return localPath(repo, kit);
}
