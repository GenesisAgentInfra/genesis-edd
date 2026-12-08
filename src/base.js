import { spawnSync } from 'node:child_process';
import { codeState, isLeftover } from './project.js';

// The base of a change that starts on work already done: the commit from
// which the commits and the uncommitted changes count as this change. spec new
// records it in genesis.json as adoption; context.code keeps what it recorded
// before, the code as it was at that moment.
//
// adoption: { base_commit, base_by: 'default' | 'flag', head_at_adoption,
//   branch, default_branch, dirty, commits_since_base, by?, ref? }

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const short = (commit) => (typeof commit === 'string' ? commit.slice(0, 7) : String(commit));

// A refusal of the base, with its gap, as the Spec module's refusals are.
function refuse(code, owner, message, details = {}) {
  return Object.assign(new Error(message), { code: 'SPEC_BASE_BLOCKED', gaps: [{ code, kind: 'artifact', owner, layer: 'spec', message, ...details }] });
}

function gitOf(repo) {
  return (...args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout.trim() : null;
  };
}

// The branch the project's work is merged into: origin/HEAD when it is set,
// else a local main, else a local master. { ref, name, commit } or null.
export function defaultBranch(repo) {
  const git = gitOf(repo);
  const remote = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD');
  const candidates = [
    ...(remote ? [{ ref: remote, name: remote.replace(/^refs\/remotes\//, '') }] : []),
    { ref: 'refs/heads/main', name: 'main' }, { ref: 'refs/heads/master', name: 'master' },
  ];
  for (const candidate of candidates) {
    const commit = git('rev-parse', '--verify', '-q', `${candidate.ref}^{commit}`);
    if (commit) return { ...candidate, commit };
  }
  return null;
}

// What Git says of the code now: HEAD, the branch checked out, and whether
// the working tree holds changes to the application (files Genesis writes,
// such as the Spec, are not counted, nor leftovers such as .DS_Store or an
// editor's swap file). null outside a Git work tree.
function codeNow(repo) {
  const git = gitOf(repo);
  if (git('rev-parse', '--is-inside-work-tree') !== 'true') return null;
  const state = codeState(repo);
  return { git, head: state.head, branch: git('symbolic-ref', '-q', '--short', 'HEAD'), dirty: state.changed === null ? null : state.changed.some((file) => !isLeftover(file)) };
}

// A commit the user named, resolved, and checked to be HEAD or an ancestor of
// it, so the commits since it are those of HEAD's history.
function namedBase(repo, now, commit, option) {
  if (!now) throw refuse('base_unavailable', 'agent', `${option} names a commit, and ${repo} is not a Git work tree, so there is no commit to count the change from.`);
  if (!now.head) throw refuse('base_unavailable', 'agent', `${option} names a commit, and the repository has no commit yet.`);
  const resolved = now.git('rev-parse', '--verify', '-q', `${commit}^{commit}`);
  if (!resolved) throw refuse('base_invalid', 'agent', `${option} ${commit} does not name a commit of this repository.`, { commit });
  if (spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', resolved, now.head], { timeout: 10_000 }).status !== 0) {
    throw refuse('base_invalid', 'agent', `${option} ${commit} (${short(resolved)}) is not HEAD or an ancestor of it (${short(now.head)}), so the commits since it are not the history of this change.`, { commit: resolved, head: now.head });
  }
  return resolved;
}

const commitsSince = (now, base) => Number(now.git('rev-list', '--count', `${base}..${now.head}`) ?? 0);

// The base spec new records, or null when the change starts fresh: outside a
// Git work tree, on a repository with no commit yet, on the default branch's
// tip with a clean working tree, or with a clean working tree where no
// default branch can be told (a warning, pushed to options.warnings, says
// that commits of the change, if any, are not counted until `spec base`
// records a base). options: { base, by, ref, warnings }, where base names the
// commit the user chose (--base), and by and ref say who chose it and where
// (--base-by, --base-ref).
export function adoptionOf(repo, options = {}) {
  const chosen = nonempty(options.base);
  if (!chosen && (nonempty(options.by) || nonempty(options.ref))) {
    throw refuse('base_missing', 'agent', '--base-by and --base-ref record who chose a base given with --base; no --base was given.');
  }
  const now = codeNow(repo);
  if (chosen) {
    if (!nonempty(options.by) || !nonempty(options.ref)) {
      throw refuse('base_consent_missing', 'user', `--base ${options.base} is the user's choice of the commit this change counts from, and needs --base-by (who chose it) and --base-ref (where they said so). Ask the user, or leave --base out for the default base.`);
    }
    const base = namedBase(repo, now, options.base.trim(), '--base');
    const main = defaultBranch(repo);
    return {
      base_commit: base, base_by: 'flag', head_at_adoption: now.head, branch: now.branch, default_branch: main?.name ?? null,
      dirty: now.dirty, commits_since_base: commitsSince(now, base), by: options.by.trim(), ref: options.ref.trim(),
    };
  }
  if (!now?.head) return null;
  const main = defaultBranch(repo);
  if (!main && !now.dirty) {
    if (Array.isArray(options.warnings)) {
      options.warnings.push(`The default branch of this repository cannot be told (no origin/HEAD, main or master), so no commit is counted as this change's work. If commits on ${now.branch ?? 'HEAD'} already belong to it, ask the user which commit the change counts from and record it with \`spec base\`.`);
    }
    return null;
  }
  if (!main) {
    throw refuse('base_unknown', 'user', `The working tree holds uncommitted changes, and the default branch of this repository cannot be told (no origin/HEAD, main or master), so the CLI cannot tell which commits and changes are already this change's work. Ask the user which commit the change counts from and pass it with --base, --base-by and --base-ref.`);
  }
  const outside = commitsSince(now, main.commit) > 0;
  if (now.head === main.commit && !now.dirty) return null;
  if (!outside && now.head !== main.commit && !now.dirty) {
    // HEAD is behind the default branch, with nothing of its own.
    return null;
  }
  let base = now.head;
  if (now.head !== main.commit) {
    base = now.git('merge-base', now.head, main.commit);
    if (!base) {
      throw refuse('base_unknown', 'user', `HEAD (${short(now.head)}) and ${main.name} have no commit in common, so the CLI cannot tell where this change's work starts. Ask the user which commit the change counts from and pass it with --base, --base-by and --base-ref.`);
    }
  }
  return {
    base_commit: base, base_by: 'default', head_at_adoption: now.head, branch: now.branch, default_branch: main.name,
    dirty: now.dirty, commits_since_base: commitsSince(now, base),
  };
}

// spec base: the base the user corrects after the change was started. The
// earlier base, if any, is kept under earlier.
export function correctedAdoption(repo, previous, options = {}) {
  if (!nonempty(options.commit)) throw refuse('base_missing', 'agent', 'spec base takes --commit with the commit the change counts from.');
  if (!nonempty(options.by) || !nonempty(options.ref)) {
    throw refuse('base_consent_missing', 'user', 'The base of a change is the user\'s choice: spec base needs --by (who chose it) and --ref (where they said so).');
  }
  const now = codeNow(repo);
  const base = namedBase(repo, now, options.commit.trim(), '--commit');
  const earlier = previous && typeof previous === 'object' ? [...(Array.isArray(previous.earlier) ? previous.earlier : []), Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'earlier'))] : [];
  return {
    base_commit: base, base_by: 'flag', head_at_adoption: now.head, branch: now.branch, default_branch: defaultBranch(repo)?.name ?? null,
    dirty: now.dirty, commits_since_base: commitsSince(now, base), by: options.by.trim(), ref: options.ref.trim(), corrected_at: new Date().toISOString(),
    ...(earlier.length ? { earlier } : {}),
  };
}

// The base in one line, for the user.
export function baseLine(adoption) {
  if (!adoption || typeof adoption !== 'object') return null;
  const commits = Number.isInteger(adoption.commits_since_base) ? adoption.commits_since_base : 0;
  const how = adoption.base_by === 'flag' ? `chosen by ${adoption.by ?? 'the user'}`
    : adoption.base_commit === adoption.head_at_adoption ? `HEAD of ${adoption.branch ?? 'a detached HEAD'}`
      : `where ${adoption.branch ?? 'HEAD'} leaves ${adoption.default_branch ?? 'the default branch'}`;
  const counted = [`${commits} commit${commits === 1 ? '' : 's'}`, adoption.dirty ? 'the uncommitted changes' : null].filter(Boolean).join(' and ');
  return `Base ${short(adoption.base_commit)} (${how}): ${counted} since it count as this change. \`spec base\` corrects the base.`;
}
