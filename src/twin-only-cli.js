import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cloudCatalog } from './capabilities.js';
import { localPath, projectRoot } from './project.js';
import { configureTwinTask, inspectTwinTask } from './twin-only.js';

async function optional(pathname) {
  try { return await import(pathname); } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return null;
    throw error;
  }
}

export async function loadTwinIntegrations() {
  const [catalogAdapter, hostedAdapter] = await Promise.all([
    optional('./catalog-resolver.js'),
    optional('./hosted-job.js'),
  ]);
  return { catalogAdapter, hostedAdapter };
}

export async function twinOnlyMain(argv, injected = {}) {
  const [action] = argv;
  if (!['inspect', 'configure'].includes(action)) throw new Error('Twin-only takes inspect or configure.');
  const { values } = parseArgs({ args: argv.slice(1), strict: true, allowPositionals: false, options: {
    repo: { type: 'string' }, task: { type: 'string' }, request: { type: 'string' }, write: { type: 'boolean' }, 'authorize-upload': { type: 'boolean' },
  } });
  if (!values.task) throw new Error('Twin-only requires --task PATH.');
  const repo = projectRoot(values.repo ?? '.');
  if (action === 'inspect') return inspectTwinTask(repo, values.task);
  if (!values.request) throw new Error('Twin-only configure requires --request FILE.');
  let request;
  try { request = JSON.parse(readFileSync(localPath(repo, values.request), 'utf8')); }
  catch { throw new Error('Twin-only --request must be readable JSON inside the selected project.'); }
  const integrations = injected.integrations ?? await loadTwinIntegrations();
  const catalog = injected.catalog ?? cloudCatalog();
  return configureTwinTask(repo, values.task, request, {
    catalog,
    catalogAdapter: integrations.catalogAdapter,
    hostedAdapter: integrations.hostedAdapter,
    write: values.write === true,
    uploadAuthorized: values['authorize-upload'] === true,
  });
}
