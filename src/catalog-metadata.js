// Public catalog metadata contains capability names, never implementations or
// credentials. The normalization matches the Cloud v1 nine-field projection.
import { createHash } from 'node:crypto';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const serviceId = /^[a-z][a-z0-9-]*$/;
export const sha = /^[a-f0-9]{64}$/;
const version = /^[\x21-\x7e]{1,256}$/;
const label = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;
const route = /^(GET|PATCH|PUT|POST|DELETE|HEAD|OPTIONS|\*) \/(?!\/|__standin)[a-zA-Z0-9_@.:/*{}$-]{0,512}$/;
export const PUBLIC_CAPABILITY_FIELDS = Object.freeze([
  'kind', 'interfaces', 'routes', 'operations', 'collections', 'events', 'evidence',
  'routes_sha256', 'compatible_client_routes_sha256',
]);
export const SERVICE_BINDING_FIELDS = Object.freeze([
  'kind', 'service_version', 'capability_sha256', 'routes_sha256',
]);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}
export const canonicalJSON = (value) => JSON.stringify(canonical(value));
export const sha256 = (value) => createHash('sha256').update(
  typeof value === 'string' ? value : canonicalJSON(value)).digest('hex');

export function normalizedCapability(service) {
  return Object.fromEntries(PUBLIC_CAPABILITY_FIELDS.map((key) => [key,
    Array.isArray(service[key]) ? [...new Set(service[key])].sort() : service[key]]));
}
export const capabilitySha256 = (service) => sha256(normalizedCapability(service));

// Rebuild the derived capability identity from the public projection. The
// service_version prefix is an implementation detail; consumers treat it as opaque.
export function versionedService(service) {
  const projection = normalizedCapability(service);
  const capability_sha256 = sha256(projection);
  return { ...projection, service_version: `cap-v1-${capability_sha256}`, capability_sha256 };
}
export function catalogRevision(services) {
  return sha256({ version: 1, services: Object.fromEntries(Object.entries(services).map(([id, entry]) => {
    const projection = normalizedCapability(entry);
    return [id, { ...projection, service_version: entry.service_version, capability_sha256: entry.capability_sha256 }];
  })) });
}

export function publicServiceBinding(service) {
  return Object.fromEntries(SERVICE_BINDING_FIELDS.map((key) => [key, service?.[key]]));
}
export function validServiceBinding(value) {
  return object(value) && Object.keys(value).length === SERVICE_BINDING_FIELDS.length &&
    SERVICE_BINDING_FIELDS.every((key) => Object.hasOwn(value, key)) &&
    ['native', 'twin'].includes(value.kind) && typeof value.service_version === 'string' &&
    version.test(value.service_version) && typeof value.capability_sha256 === 'string' &&
    sha.test(value.capability_sha256) && typeof value.routes_sha256 === 'string' && sha.test(value.routes_sha256);
}

// Validate all rows before projecting. A malformed response must not become a
// smaller apparently authoritative catalog. Preserve legacy missing fields.
export function readCatalogMetadata(data) {
  const invalid = { status: 'invalid' };
  if (data?.version !== 1 || !object(data.services) || !Object.keys(data.services).length) return invalid;
  if (data.revision !== undefined && (typeof data.revision !== 'string' || !sha.test(data.revision))) return invalid;
  const services = {};
  for (const [id, value] of Object.entries(data.services)) {
    if (!serviceId.test(id) || !object(value) || !['native', 'twin'].includes(value.kind) ||
        typeof value.routes_sha256 !== 'string' || !sha.test(value.routes_sha256) ||
        (id === 'gitlab' && value.kind !== 'twin')) return invalid;
    const hasServiceVersion = value.service_version !== undefined;
    const hasCapabilitySha = value.capability_sha256 !== undefined;
    if (hasServiceVersion !== hasCapabilitySha) return invalid;
    const modern = hasServiceVersion && hasCapabilitySha;
    if (modern && (typeof value.service_version !== 'string' || !version.test(value.service_version) ||
        typeof value.capability_sha256 !== 'string' || !sha.test(value.capability_sha256))) return invalid;
    const entry = { kind: value.kind, routes_sha256: value.routes_sha256 };
    for (const [field, pattern] of Object.entries({
      routes: route, interfaces: /^(http|mcp|browser)$/, collections: label, operations: label,
      evidence: /^(requests|state|external_events)$/, events: label, compatible_client_routes_sha256: sha,
    })) {
      if (!Array.isArray(value[field]) || !value[field].every((item) =>
        typeof item === 'string' && pattern.test(item))) return invalid;
      // Legacy readers retain their list order. Modern public rows use the
      // same normalized projection as Cloud, including unique sorted lists.
      entry[field] = modern ? [...new Set(value[field])].sort() : [...value[field]];
    }
    if (!entry.routes.length || !entry.interfaces.includes('http')) return invalid;
    if (entry.interfaces.includes('browser')) {
      if (!Array.isArray(value.browser_routes) || !value.browser_routes.length ||
          !value.browser_routes.every((item) => typeof item === 'string' && route.test(item) &&
            item.startsWith('GET ') && entry.routes.includes(item))) return invalid;
      entry.browser_routes = modern ? [...new Set(value.browser_routes)].sort() : [...value.browser_routes];
    }
    if (modern) {
      const digest = capabilitySha256(entry);
      if (value.capability_sha256 !== digest) return invalid;
      entry.capability_sha256 = value.capability_sha256;
      entry.service_version = value.service_version;
    }
    services[id] = entry;
  }
  // Revision is an opaque server snapshot marker, not an authorization claim.
  // A server may expose an authorized subset of a larger catalog revision.
  return { version: 1, status: 'available', ...(data.revision !== undefined ? { revision: data.revision } : {}), services };
}
