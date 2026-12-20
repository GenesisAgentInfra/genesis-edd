// The short shapes the CLI prints by default. Each takes the full result of a
// command, the shape of 0.6.3 that --full prints and the functions of src/
// return, and leaves out what it repeats or echoes: nothing of must_show or
// must_decide, no gap and no warning is left out.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const omit = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

// JSON as the CLI prints it: indented for a terminal, one line otherwise.
export function jsonText(value, stream, platform = process.platform) {
  const text = JSON.stringify(value, null, stream?.isTTY ? 2 : undefined);
  // Windows PowerShell 5.1 decodes native pipes with a legacy code page.
  // Escape UTF-16 units (including surrogate pairs) only on that wire.
  return platform === 'win32' && !stream?.isTTY && text !== undefined
    ? text.replace(/[^\x00-\x7f]/g, unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')) : text;
}

// A file list of the reviewer's brief with the files every package has
// written once: packages names the packages, each_package the paths in which
// * stands for each of them, and files the rest as given.
function filesOf(list, change) {
  const prefix = `.genesis/edd/${change}/evals/`;
  const byPackage = new Map();
  const rest = [];
  for (const entry of list) {
    const found = entry.startsWith(prefix) ? /^([^/]+)\/(.+)$/.exec(entry.slice(prefix.length)) : null;
    if (!found) { rest.push(entry); continue; }
    if (!byPackage.has(found[1])) byPackage.set(found[1], []);
    byPackage.get(found[1]).push(found[2]);
  }
  const packages = [...byPackage.keys()];
  const sets = packages.map((id) => new Set(byPackage.get(id)));
  const common = packages.length ? byPackage.get(packages[0]).filter((file) => sets.every((set) => set.has(file))) : [];
  const shared = new Set(common);
  const own = packages.flatMap((id) => byPackage.get(id).filter((file) => !shared.has(file)).map((file) => `${prefix}${id}/${file}`));
  return { packages, each_package: common.map((file) => `${prefix}*/${file}`), files: [...rest, ...own] };
}

// Where `eval review --template FILE` may write: outside the project. A
// file inside it would either change what the runs see as the code (a file
// in the working tree), a package or the kit, or replace a record a gate
// reads (confirmed.json, review.json, a check.json, loop.json, a run); and
// eval review is read-only but for this file.
function templateTarget(repo, file) {
  const real = (target) => {
    // The nearest folder of target that exists, resolved, and the rest.
    let at = target;
    const rest = [];
    while (!existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
    try { return path.join(realpathSync(at), ...rest); } catch { return target; }
  };
  const target = path.resolve(file);
  const relative = path.relative(real(path.resolve(repo)), real(target));
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    throw new Error(`--template ${file} is inside the project, where the template would change the code the runs see, a package or the kit, or replace a record the confirmation, a proof or the loop reads. Name a file outside the project, in a temporary folder.`);
  }
  return target;
}

// Writes the review_template of an `eval review` result to FILE, as the
// review_template of the full shape holds it. Returns the file.
export function writeTemplate(repo, file, result) {
  const target = templateTarget(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(result.review_template, null, 2)}\n`);
  return target;
}

// eval review: each line once, in must_show.lines; lines keeps, in the same
// order, only what must_show.lines does not hold (the counterexamples written
// for the line and the reviewer's note); the fixtures by package; must_decide
// once, in must_show; the review template as its file and size; the
// reviewer's file lists with the files of every package written once.
export function shortReview(result, { template = null } = {}) {
  const { lines = [], review_template: proposed, reviewer_brief: brief, must_decide: mustDecide, ...rest } = result;
  const fixtures = {};
  for (const line of lines) {
    if (fixtures[line.package] || !isRecord(line.fixtures)) continue;
    fixtures[line.package] = Object.fromEntries(Object.entries(line.fixtures).filter(([, names]) => Array.isArray(names) && names.length));
  }
  const { change, spec, confirmation, current, must_show: mustShow, shown, questions, ...others } = rest;
  return {
    change, spec, confirmation, current, must_show: mustShow, shown,
    lines: lines.map((line) => ({ package: line.package, counterexamples: line.counterexamples ?? [], ...(line.review?.note ? { note: line.review.note } : {}) })),
    fixtures,
    // must_decide stays where it is when must_show does not hold it.
    ...(mustDecide !== undefined && mustShow?.must_decide === undefined ? { must_decide: mustDecide } : {}),
    questions,
    reviewer_brief: isRecord(brief) ? { ...brief, give: filesOf(brief.give ?? [], change), withhold: filesOf(brief.withhold ?? [], change) } : brief,
    review_template: { file: template, lines: proposed?.lines?.length ?? 0, ...(proposed?.packages ? { packages: proposed.packages.length } : {}) },
    ...others,
  };
}

const counts = (values) => values.reduce((total, value) => ({ ...total, [value ?? 'none']: (total[value ?? 'none'] ?? 0) + 1 }), {});

// eval confirm: the record's file and a summary of it, not the record.
export function shortConfirm(result) {
  const record = result.confirmation;
  if (!isRecord(record)) return result;
  const plan = isRecord(record.run_plan) ? record.run_plan : {};
  const summary = {
    id: record.id, spec: record.spec, shown: record.shown, confirmed: record.confirmed,
    packages: Object.keys(isRecord(record.packages) ? record.packages : {}),
    lines: Array.isArray(record.lines) ? record.lines.length : 0,
    verdicts: counts((Array.isArray(record.lines) ? record.lines : []).map((line) => line?.verdict)),
    run_plan: { tier: plan.tier ?? null, attempts: plan.attempts ?? null, agent: plan.agent ?? null, model: plan.model ?? null, budget: plan.budget ?? null,
      max_cost: plan.max_cost ?? null },
    ...(record.carried ? { carried: record.carried } : {}),
  };
  const { file, confirmation, ...rest } = result;
  return { file, summary, ...rest };
}

// loop accept: the record's file and a summary of it, not the record.
export function shortAccept(result) {
  const record = result.accepted;
  if (!isRecord(record)) return result;
  const summary = {
    run_id: record.run_id, spec: record.spec?.sha256 ?? record.spec ?? null, baseline: record.baseline ?? null, commit: record.commit ?? null,
    code_digest: record.code_digest ?? null, tier: record.tier ?? null,
    checks: counts((Array.isArray(record.checks) ? record.checks : []).map((entry) => entry?.verdict)),
    lines: Array.isArray(record.lines) ? record.lines.length : 0,
    review: isRecord(record.review) ? { id: record.review.id, reviewer: record.review.reviewer, findings: record.review.findings } : null,
    review_findings: Array.isArray(record.review_findings) ? record.review_findings.length : 0,
    used: record.used ?? null, budget: record.budget ?? null, accepted: record.accepted,
  };
  const { file, accepted, ...rest } = result;
  return { file, summary, ...rest };
}

// workflow status: without the rules text, the same every time.
export const shortStatus = (result) => (isRecord(result) ? omit(result, ['rules']) : result);

// loop status: the checks that did not pass in a run of the loop, or whose
// result at the baseline was not pass; checks_omitted counts the others.
export function shortLoopStatus(result) {
  if (!isRecord(result) || !Array.isArray(result.checks)) return result;
  const steady = (entry) => entry?.baseline === 'pass' && Array.isArray(entry.runs) && entry.runs.length > 0 && entry.runs.every((run) => run === 'pass');
  const checks = result.checks.filter((entry) => !steady(entry));
  const ordered = {};
  for (const [key, value] of Object.entries(result)) {
    if (key !== 'checks') { ordered[key] = value; continue; }
    ordered.checks = checks;
    ordered.checks_omitted = result.checks.length - checks.length;
  }
  return ordered;
}

// What a check's usage holds, without the fields nothing reported.
const usageOf = (usage) => (isRecord(usage) ? Object.fromEntries(Object.entries(usage).filter(([, value]) => value !== null)) : usage);

// eval check: one entry per package, without the digests and times
// check.json records, the host variables given once for the whole check,
// usage without its empty fields, and each fixture as its name unless it
// did not get what it expects.
export function shortCheck(result) {
  if (!isRecord(result) || !Array.isArray(result.cases)) return result;
  const cases = result.cases.map((item) => {
    if (!isRecord(item)) return item;
    const fixtures = Array.isArray(item.fixtures) ? item.fixtures : [];
    const failed = fixtures.filter((fixture) => fixture?.ok !== true)
      .map((fixture) => ({ name: fixture.name, expect: fixture.expect, got: fixture.got, execution: fixture.execution, ...(fixture.kind ? { kind: fixture.kind } : {}) }));
    const probe = isRecord(item.probe)
      ? (item.probe.ok === true ? { ok: true } : { ok: item.probe.ok ?? false, execution: item.probe.execution, results: item.probe.results, unexpected: item.probe.unexpected })
      : null;
    const rest = omit(item, ['schema_version', 'checked_at', 'task_digest', 'run_digest', 'proof_digest', 'fixtures', 'usage', 'probe', 'host_env', 'jobs',
      'stop_grace', 'kept_fixtures', 'ran_fixtures', 'case', 'passed', 'recorded']);
    return {
      case: item.case, passed: item.passed, ...(item.recorded === undefined ? {} : { recorded: item.recorded }),
      ran: item.ran_fixtures ?? fixtures.map((fixture) => fixture?.name), ...(item.kept_fixtures?.length ? { kept: item.kept_fixtures } : {}),
      ...(failed.length ? { failed } : {}), probe, usage: usageOf(item.usage),
      ...(item.stop_grace?.kept?.length ? { stop_grace: item.stop_grace } : {}), ...rest,
    };
  });
  return { ...result, cases };
}
