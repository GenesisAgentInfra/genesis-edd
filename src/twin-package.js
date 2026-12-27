// Translate only the two older Harbor conventions in a disposable task.
// stageInstaBox must still compare the whole result to the generated layout.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { cloudBlocked } from './hosted-job.js';
import { localPath } from './project.js';
import { resolveRuntime } from './prepare.js';
import { dockerRecipe, kit, runtimeAgent, runtimeHarness, writeHarness } from './runtime-harness.js';

const recipe = `${kit}/environment/Dockerfile`;

// A literal, single-stage COPY list needs no unrelated project files.
// Leave ambiguous Docker syntax and broader contexts to the normal rules.
export function twinBuildFiles(repo, builds, files) {
  if (builds.length !== 1 || builds[0].dockerfile_inline != null || (builds[0].dockerfile ?? 'Dockerfile') !== 'Dockerfile') return files;
  const text = dockerRecipe(repo, 'Dockerfile');
  if (text.match(/^\s*FROM\s/gim)?.length !== 1) return files;
  if (/^\s*#\s*(?:syntax|escape)\s*=|[\\`]\s*$|<<|--mount\b/im.test(text)) return files;
  const paths = [];
  for (const line of text.split(/\r?\n/).map(line => line.trim())) {
    if (!line || line.startsWith('#') || /^(?:FROM|WORKDIR|ENV|CMD|ENTRYPOINT|RUN)\s/i.test(line)) continue;
    const match = /^COPY\s+(?:\.\/)?([\w.-]+(?:\/[\w.-]+)*)\/?\s+\S+$/i.exec(line);
    if (!match || match[1].startsWith('--') || match[1].split('/').some(part => part === '.' || part === '..')) return files;
    paths.push(match[1]);
  }
  if (!paths.length) return files;
  return files.filter(file => paths.some(source => file === source || file.startsWith(source + '/')));
}

// No host execution or shell parsing. Infer only the single, unambiguous
// exec-form CLI in a simple /app image. Other tasks must supply their kit.
export function twinLaunchKit(repo, scratch, services, agent) {
  const fail = () => { throw cloudBlocked('twin_kit_required'); };
  if (agent && agent !== runtimeAgent) fail();
  let start;
  try {
    const text = dockerRecipe(repo, 'Dockerfile');
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (lines.some(line => !/^(?:FROM|WORKDIR|COPY|RUN|ENV|ENTRYPOINT|CMD)\s/i.test(line) || /[\\`]$|<</.test(line)) ||
        lines.filter(line => /^FROM\s/i.test(line)).length !== 1 ||
        !isDeepStrictEqual(lines.filter(line => /^WORKDIR\s/i.test(line)), ['WORKDIR /app'])) fail();
    const commands = lines.filter(line => /^(ENTRYPOINT|CMD)\s/i.test(line));
    if (commands.length !== 1) fail();
    start = JSON.parse(commands[0].replace(/^\w+\s+/, ''));
    if (!Array.isArray(start) || !start.length || !start.every(word => typeof word === 'string' && word && !/[\x00-\x1f]/.test(word))) fail();
  } catch { fail(); }
  const prepared = resolveRuntime(repo, {
    runtime: { name: 'dockerfile', file: 'Dockerfile' }, start, services: services.map(id => ({ id })),
    interface: { kind: 'cli', input: 'stdin-json', output: 'stdout-json', lifecycle: 'per-case' },
  }, true);
  if (!prepared.digest) fail();
  const harness = runtimeHarness(repo, prepared, { disposable: true });
  return writeHarness(scratch, harness);
}

export function adaptTwinLayout(staged, compose, requested, generated) {
  const main = compose.services.main;
  const changes = [];
  const legacy = isDeepStrictEqual(main.volumes, ['evidence:/evidence']);
  if (legacy) {
    for (const name of requested) {
      const service = compose.services[name];
      if (!isDeepStrictEqual(service.volumes, ['evidence:/evidence']) ||
          !Array.isArray(service.command) || !isDeepStrictEqual(service.command.slice(-4),
            ['--ledger', `/evidence/${name}.jsonl`, '--state', `/evidence/${name}.state.json`])) {
        throw cloudBlocked('twin_evidence_layout_invalid');
      }
      service.volumes = ['evidence:/evidence/services'];
      service.command.splice(-4, 4, '--ledger', `/evidence/services/${name}.jsonl`, '--state', `/evidence/services/${name}.state.json`);
    }
    main.volumes = ['evidence:/evidence/services:ro'];
    changes.push('service_receipts');
  }
  const rootBuild = main.build?.context === './.edd-source' && (main.build.dockerfile === 'Dockerfile' || !Object.hasOwn(main.build, 'dockerfile'));
  if (generated) {
    if (!rootBuild || !compose.configs?.record) throw cloudBlocked('twin_kit_required');
    try {
      const instructions = readFileSync(localPath(staged, 'instruction.md'), 'utf8').split('\n').filter(line => line.trim());
      if (!instructions.length) throw new Error();
      for (const line of instructions) JSON.parse(line);
    } catch { throw cloudBlocked('twin_kit_required'); }
  }
  if (rootBuild) {
    const source = localPath(staged, 'environment/.edd-source');
    const original = dockerRecipe(source, 'Dockerfile');
    const target = localPath(source, recipe);
    if (existsSync(target)) throw cloudBlocked('twin_build_conflict');
    // Keep the original image, dependencies and working directory. Harbor
    // runs the supplied adapter and must not trigger the app on container boot.
    const lines = [original, '', 'ENTRYPOINT []', 'CMD ["sleep","infinity"]'];
    if (legacy) {
      // record.py drops privileges. Grant only the declared flat output
      // files to that UID, never the recorder directory or provider mounts.
      const outputs = new Set(Object.entries(main.environment ?? {}).filter(([key, value]) =>
        /(?:^|_)LEDGER(?:_PATH)?$/.test(key) && typeof value === 'string' && value.startsWith('/evidence/')).map(([, value]) => value));
      for (const file of outputs) {
        if (!/^\/evidence\/[a-zA-Z][a-zA-Z0-9_-]{0,80}\.jsonl$/.test(file)) throw cloudBlocked('twin_ledger_invalid');
        lines.push('RUN ' + JSON.stringify(['test', '!', '-e', file]),
          'RUN ' + JSON.stringify(['install', '-D', '-o', '65534', '-g', '65534', '-m', '0600', '/dev/null', file]));
        changes.push(`application_output:${file}`);
      }
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, lines.join('\n') + '\n', { flag: 'wx' });
    main.build.dockerfile = recipe;
    changes.push('project_dockerfile');
  }
  return changes;
}
