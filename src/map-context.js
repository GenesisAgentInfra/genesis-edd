// Project only the Map facts frozen in a Spec handoff. This module never
// opens the Map file or reads the current project, so later stages see the
// export the user reviewed rather than a refreshed Map.

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim() ? value.trim() : null;
const freshnessValues = new Set(['verified', 'stale', 'unverified']);

function sourceLocation(evidence) {
  const reference = text(evidence);
  if (!reference || reference.length > 512) return null;

  const match = /^(.*?)(?::([1-9]\d*))?$/.exec(reference);
  const file = match?.[1];
  const line = match?.[2] ? Number(match[2]) : null;
  const safePath = Boolean(file) && !file.startsWith('/') && !file.startsWith('\\') &&
    !/^[a-zA-Z]:/.test(file) && !/[\\\u0000-\u001f\u007f]/.test(file) &&
    file.split('/').every((part) => part && part !== '.' && part !== '..');
  return {
    reference,
    path: safePath ? file : null,
    line: Number.isSafeInteger(line) ? line : null,
    usable: safePath,
  };
}

function impactEntry(item, index) {
  if (!isRecord(item)) return null;
  const entry = text(item.entry);
  const effect = ['changes', 'may_affect'].includes(item.effect) ? item.effect : null;
  const evidence = sourceLocation(item.evidence);
  const flow = text(item.flow);
  const flowName = text(item.flow_name);
  if (!entry && !evidence && !flow) return null;
  return {
    index,
    ...(flow ? { flow } : {}),
    ...(flowName ? { flow_name: flowName } : {}),
    ...(entry ? { entry } : {}),
    ...(effect ? { effect } : {}),
    ...(evidence ? { evidence } : {}),
    ...(text(item.note) ? { note: text(item.note) } : {}),
  };
}

function flowsOf(entries) {
  const flows = new Map();
  for (const item of entries) {
    if (!item.flow) continue;
    const flow = flows.get(item.flow) ?? { id: item.flow, entries: [] };
    if (item.flow_name && !flow.name) flow.name = item.flow_name;
    flow.entries.push(item.index);
    flows.set(item.flow, flow);
  }
  return [...flows.values()];
}

function sourcesOf(entries) {
  const sources = new Map();
  for (const item of entries) {
    const location = item.evidence;
    if (!location) continue;
    const key = `${location.path ?? ''}\n${location.line ?? ''}\n${location.reference}`;
    const source = sources.get(key) ?? { ...location, entries: [] };
    source.entries.push(item.index);
    sources.set(key, source);
  }
  return [...sources.values()];
}

/**
 * Read only the frozen `handoff.context.map` and `handoff.impact` projection.
 * The result is design context: it never changes requirement provenance or
 * supplies acceptance evidence. Map documents and dependency graphs are not
 * present in the current handoff format, so their absence is explicit.
 */
export function mapContextFromHandoff(handoff) {
  const frozen = isRecord(handoff?.handoff) ? handoff.handoff : handoff;
  const context = isRecord(frozen?.context) ? frozen.context : null;
  const recordedMap = isRecord(context?.map) ? context.map : null;
  const mapStatus = ['available', 'missing', 'not_applicable'].includes(recordedMap?.status)
    ? recordedMap.status : 'unknown';
  const impactRecord = isRecord(frozen?.impact) ? frozen.impact : null;
  const impactRows = Array.isArray(impactRecord?.entries) ? impactRecord.entries : [];
  const entries = impactRows.map(impactEntry).filter(Boolean);
  const freshness = freshnessValues.has(recordedMap?.freshness) ? recordedMap.freshness : 'unknown';
  const map = recordedMap ? {
    status: mapStatus,
    ...(text(recordedMap.path) ? { path: text(recordedMap.path) } : {}),
    ...(text(recordedMap.sha256) ? { sha256: text(recordedMap.sha256) } : {}),
    ...(text(recordedMap.snapshot_id) ? { snapshot_id: text(recordedMap.snapshot_id) } : {}),
    ...(text(recordedMap.analysis_status) ? { analysis_status: text(recordedMap.analysis_status) } : {}),
    ...(text(recordedMap.mode) ? { mode: text(recordedMap.mode) } : {}),
    freshness,
    ...(text(recordedMap.coverage_scope) ? { coverage_scope: text(recordedMap.coverage_scope) } : {}),
  } : { status: mapStatus, freshness };

  return {
    schema_version: 1,
    source: 'frozen_handoff',
    role: 'design_context',
    status: mapStatus,
    map,
    impact: {
      status: impactRecord ? 'recorded' : 'not_recorded',
      ...(text(impactRecord?.path) ? { path: text(impactRecord.path) } : {}),
      ...(text(impactRecord?.sha256) ? { sha256: text(impactRecord.sha256) } : {}),
      entries,
    },
    flows: flowsOf(entries),
    sources: sourcesOf(entries),
    dependencies: { status: 'not_recorded', items: [] },
    authority: { informs_requirements: false, acceptance_evidence: false },
  };
}
