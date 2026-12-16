import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { changeDirectory, localPath, readJSON } from './project.js';
import { saveRuntimeRecord } from './prepare.js';
import { ignoreRecords } from './records.js';

// Local per-change preference, independent of proofs, tickets and upload consent.
const format = 'genesis.change-environment/1';

export function normalizeEnvironment(env) {
  if (env === 'cloud') return 'instabox';
  if (env === undefined || env === 'docker' || env === 'instabox') return env;
  throw new Error('--env must be cloud, instabox or docker.');
}

function preferenceFile(repo, name) {
  changeDirectory(repo, name);
  const file = localPath(repo, `.genesis/edd/${name}/verification/environment.json`);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error('Expected a regular change environment file.');
  return file;
}

// Previews resolve a choice but never create, repair or migrate any files.
export function changeEnvironment(repo, name, explicit) {
  if (explicit !== undefined) return normalizeEnvironment(explicit);
  const file = preferenceFile(repo, name);
  if (!existsSync(file)) return undefined;
  const saved = readJSON(file);
  if (saved?.format !== format || !saved.env) throw new Error('Invalid saved change environment.');
  return normalizeEnvironment(saved.env);
}

export function selectEnvironment(repo, name, explicit) {
  const env = changeEnvironment(repo, name, explicit);
  if (explicit !== undefined && existsSync(changeDirectory(repo, name))) {
    const file = preferenceFile(repo, name);
    mkdirSync(path.dirname(file), { recursive: true });
    ignoreRecords(repo, true);
    saveRuntimeRecord(file, { format, env });
  }
  return env;
}
