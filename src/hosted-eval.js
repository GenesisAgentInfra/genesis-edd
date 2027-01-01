// The formal run path stages only scratch copies. Bind the official services
// once per run; project-specific containers never enter the Cloud binding map.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from './dependencies.js';
import { cloudPlan } from './capabilities.js';
import { localCatalog } from './catalog.js';
import { hostedService, runtimeSidecar, stageInstaBox } from './instabox.js';
import { cloudBlocked, cloudJobOptions, cloudServiceBindings } from './hosted-job.js';
import { preflightShell } from './eval-shell.js';
import { localPath } from './project.js';

// A first run has no comparison to pin. A hosted baseline, however, must
// carry the specific case's bindings; a missing entry is not an empty plan.
export function hostedBaselineBindings(base, id) {
  const env = base?.environment_ref;
  if (!base?.is_baseline || env?.backend !== 'instabox') return undefined;
  const bindings = env.cloud_bindings;
  if (bindings && Object.hasOwn(bindings, id)) return bindings[id] ?? null;
  return null;
}

export function stageHostedEval(task, { catalog, baseline, modelProvider, modelMapping, uploadAuthorized, previewBindings }) {
  // A preview may use verified reference bindings to calculate the inventory.
  // Its result deliberately cannot pass cloudJobOptions or start a job.
  const preview = typeof previewBindings === 'function';
  if (!preview && uploadAuthorized !== true) throw cloudBlocked('upload_not_authorized');
  preflightShell(task);
  const env = path.join(task, 'environment');
  const doc = parse(readFileSync(localPath(env, 'docker-compose.yaml'), 'utf8'), { merge: true });
  const names = Object.keys(doc?.services ?? {}).filter((name) => name !== 'main');
  const cloudServices = names.filter(hostedService);
  const custom = names.filter((name) => !hostedService(name) && !runtimeSidecar(name));
  if (custom.length && !cloudServices.length) throw cloudBlocked('custom_only_unsupported');
  let service_bindings = preview && cloudServices.length ? baseline ?? previewBindings(cloudServices) : undefined;
  if (cloudServices.length && !service_bindings) {
    const live = catalog();
    const kit = path.join(env, '.edd-kit');
    const plan = cloudPlan(localCatalog(kit), live, cloudServices, kit);
    if (plan.status !== 'checked' || !plan.service_bindings) {
      throw cloudBlocked(live.status === 'available' ? 'binding_unavailable' : 'catalog_unavailable');
    }
    service_bindings = plan.service_bindings;
  }
  service_bindings ??= {};
  if (baseline !== undefined && !isDeepStrictEqual(baseline, service_bindings)) throw cloudBlocked('binding_mismatch');
  const cloud = preview ? { mode: 'eval', service_bindings: cloudServiceBindings(service_bindings, cloudServices), upload_authorized: false }
    : cloudJobOptions({ mode: 'eval', service_bindings, upload_authorized: uploadAuthorized }, cloudServices);
  const placement = cloudServices.length || names.some(runtimeSidecar) ? { cloudServices,
    slackRecordReplies: cloudServices.includes('slack') && Boolean(doc.configs?.record) } : {};
  const hosts = stageInstaBox(task, { ...placement, modelProvider, modelMapping });
  return { hosts, cloud, custom };
}
