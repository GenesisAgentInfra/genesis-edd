// A run preview is an inventory of the worker's exact archives. It grants
// neither Cloud access nor permission to spend, and never persists a plan.
import { cloudBlocked } from './hosted-job.js';
import { hostedInputManifest } from './instabox.js';
import { digest, isGenerated } from './project.js';

export function validateRunUpload(options) {
  if (options.planUpload && (options.authorizeUpload || options.approvedPlan !== undefined)) {
    throw new Error('Use --plan-upload alone for a read-only preview. After approval replace it with --approved-plan and --authorize-upload.');
  }
  if (options.env !== 'instabox' || options.unavailable !== undefined || options.browserOrigin !== undefined || options.affected) {
    throw new Error('Upload plans require a sealed Cloud run without --unavailable, --affected or --browser-origin.');
  }
  if (options.modelConfig !== undefined && !options.planUpload) {
    throw new Error('Replace --model-config and --model-env with the reviewed preview’s model_args before using --approved-plan.');
  }
  if (options.approvedPlan !== undefined && options.authorizeUpload !== true) throw cloudBlocked('upload_not_authorized');
  if (options.yes || options.allowEnv !== undefined) throw cloudBlocked('cloud_host_env_unsupported');
  if (!Number.isFinite(options.timeout ?? 30) || (options.timeout ?? 30) <= 0 ||
      !Number.isSafeInteger(options.jobs ?? 1) || !Number.isSafeInteger(options.attempts ?? 1)) {
    throw new Error('Upload plans need finite timeout, job and attempt limits.');
  }
}

// These public identities are only hints for local packaging. The executing
// command resolves fresh bindings against the live catalog before comparison.
export function reviewBindings(services, runtime, check) {
  const pinned = runtime?.services ?? [];
  const bindings = services.map(id => pinned.find(row => row.id === id));
  if (bindings.every(row => row?.service_version)) {
    return Object.fromEntries(bindings.map(({ id, kind, service_version, capability_sha256, routes_sha256 }) =>
      [id, { kind, service_version, capability_sha256, routes_sha256 }]));
  }
  const proof = check();
  const receipt = [proof?.probe, ...(proof?.fixtures ?? [])].find(entry => entry?.ok)?.cloud_attempts?.[0];
  return receipt?.service_bindings;
}

const source = 'task/environment/.edd-source/';
function category(file) {
  if (file.startsWith(source)) return isGenerated(file.slice(source.length)) ? 'generated' : 'application';
  if (file.startsWith('task/environment/.edd-kit/')) return 'kit';
  if (file.startsWith('kit/')) return 'adapter';
  return file === 'options.json' || file === 'task/environment/docker-compose.yaml' ? 'generated' : 'task';
}

export function uploadPackage(task, options, steps, alone) {
  const { input_sha256, upload_bytes, files } = hostedInputManifest(task, options, steps);
  const bytes = { application: 0, generated: 0, kit: 0, task: 0, adapter: 0 };
  const paths = Object.fromEntries(Object.keys(bytes).map(key => [key, []]));
  const inventory = files.map(([path, size, sha256]) => {
    const kind = category(path);
    bytes[kind] += size;
    paths[kind].push(path);
    return { path, bytes: size, sha256 };
  });
  return { case: task.id, attempts: options.attempts, agent: options.agent, desktop: options.desktop,
    runs_alone: alone, service_bindings: options.cloud.service_bindings, custom: task.custom,
    files: paths, bytes, file_count: inventory.length, inventory, input_sha256, upload_bytes };
}

export function runUploadPlan(scope, packages) {
  const max_jobs = packages.reduce((sum, item) => sum + item.attempts, 0);
  const max_upload_bytes = packages.reduce((sum, item) => sum + item.attempts * item.upload_bytes, 0);
  if (!Number.isSafeInteger(max_jobs) || !Number.isSafeInteger(max_upload_bytes)) throw cloudBlocked('upload_plan_invalid');
  const plan = { purpose: 'run_start', provider: 'instabox', ...scope, packages, max_jobs, max_upload_bytes };
  return { ...plan, digest: digest(JSON.stringify(plan)) };
}

export function previewRunUpload(plan, cloud_access, access) {
  // Reuse only the public, validated route. No saved file or project-controlled
  // settings are consulted when the approved command reconstructs its digest.
  const route = access?.provider === 'openai' && access.source === 'prompt' && access.baseUrl && access.mapping?.name;
  const args = route ? ['--model-provider', 'openai', '--model-source', 'prompt',
    '--model-base-url', access.baseUrl, '--model-name', access.mapping.name,
    '--model-env', Object.entries(access.mapping.env).map(([role, variable]) => role + '=' + variable).join(',')] : null;
  return { status: 'preview', execution_status: 'not_run', upload_authorized: false, plan,
    ...(args ? { model_args: args } : {}),
    cloud_access, quota: { status: 'not_checked', required: plan.max_jobs },
    next: cloud_access.message ?? ((args ? 'Review the API root and model. Use model_args in place of the model routing flags to request only the masked key after approval. ' : '') +
      'Review the files, scope and limits. After approval replace --plan-upload with --approved-plan <plan.digest> --authorize-upload.' +
      (plan.cost_approval_required ? ' Also record approval for possible charges with --approved-by and --ref.' : '')) };
}
