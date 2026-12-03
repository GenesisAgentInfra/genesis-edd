// The base of a change started on work already done: what spec new records
// under adoption by default (the merge-base with the default branch) or when
// the user names a commit (--base), when it records none, when it is refused,
// spec base, and what the export shows of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, initProject, projectRoot, readJSON } from '../src/project.js';
import { exportSpec, newSpec, rebaseSpec } from '../src/spec.js';
import { assertGapShape, commit, git } from './helpers/edd.js';

const NAME = 'report-notifications';
const CLI = path.join(ROOT, 'bin/genesis-edd.js');
const { version: VERSION } = readJSON(path.join(ROOT, 'package.json'));
const fixture = readFileSync(path.join(ROOT, 'examples/report-notifications/spec.md'), 'utf8');
const gapOf = (gaps, code) => (gaps ?? []).find((gap) => gap.code === code);
const USER = 'Example user';
const REF = 'example:base-message';
const contextOf = (repo, name = NAME) => readJSON(path.join(repo, 'openspec/changes', name, 'genesis.json'));
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

// A Genesis project in Git with one commit on the branch given.
function gitProject(t, branch = 'main') {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-base-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', branch]);
  git(repo, ['config', 'user.name', 'Genesis Test']);
  git(repo, ['config', 'user.email', 'test@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  initProject(repo, 'existing', 'none');
  mkdirSync(path.join(repo, 'app'), { recursive: true });
  writeFileSync(path.join(repo, 'app/notify.py'), 'def notify(result):\n    return result\n');
  return { repo, root: commit(repo, 'The application') };
}
function work(repo, file, text, message) {
  writeFileSync(path.join(repo, file), text);
  return message ? commit(repo, message) : null;
}
function refusal(fn) {
  let thrown;
  assert.throws(fn, (error) => { thrown = error; return true; });
  return thrown;
}

test('on a feature branch with commits and uncommitted changes, spec new counts the change from the merge-base with main', (t) => {
  const { repo, root } = gitProject(t);
  git(repo, ['checkout', '-q', '-b', 'feature/notify']);
  work(repo, 'app/notify.py', 'def notify(result):\n    return bool(result)\n', 'Start the fix');
  const head = work(repo, 'app/extra.py', 'X = 1\n', 'More of the fix');
  // main moves on after the branch left it.
  git(repo, ['checkout', '-q', 'main']);
  work(repo, 'app/other.py', 'Y = 2\n', 'Elsewhere on main');
  git(repo, ['checkout', '-q', 'feature/notify']);
  work(repo, 'app/notify.py', 'def notify(result):\n    return bool(result) and True\n');
  const created = newSpec(repo, NAME);
  const context = contextOf(repo);
  assert.equal(context.edd_version, VERSION);
  assert.deepEqual(context.adoption, {
    base_commit: root, base_by: 'default', head_at_adoption: head, branch: 'feature/notify', default_branch: 'main', dirty: true, commits_since_base: 2,
  });
  // The code record keeps its meaning: HEAD as it was, and the working tree.
  assert.equal(context.code.base_commit, head);
  assert.equal(context.code.working_tree_dirty, true);
  assert.equal(created.base, `Base ${root.slice(0, 7)} (where feature/notify leaves main): 2 commits and the uncommitted changes since it count as this change. \`spec base\` corrects the base.`);

  // The export shows the base in one line.
  writeFileSync(path.join(repo, 'openspec/changes', NAME, 'impact.md'), '---\ngenesis_impact: 1\nentries:\n  - entry: notify\n    effect: changes\n    evidence: app/notify.py\n---\n');
  mkdirSync(path.join(repo, 'openspec/changes', NAME, 'specs/notifications'), { recursive: true });
  writeFileSync(path.join(repo, 'openspec/changes', NAME, 'specs/notifications/spec.md'), fixture);
  const exported = exportSpec(repo, NAME);
  assert.equal(exported.must_show.base, created.base);
  assert.deepEqual(readJSON(exported.file).context.adoption, context.adoption);
});

test('on main with uncommitted changes only, the base is HEAD; on a clean main nothing is adopted', (t) => {
  const { repo, root } = gitProject(t);
  const fresh = newSpec(repo, 'fresh-start');
  assert.equal('adoption' in contextOf(repo, 'fresh-start'), false);
  assert.equal('base' in fresh, false);
  assert.equal(contextOf(repo, 'fresh-start').edd_version, VERSION);

  work(repo, 'app/notify.py', 'def notify(result):\n    return None\n');
  const created = newSpec(repo, NAME);
  assert.deepEqual(contextOf(repo).adoption, {
    base_commit: root, base_by: 'default', head_at_adoption: root, branch: 'main', default_branch: 'main', dirty: true, commits_since_base: 0,
  });
  assert.equal(created.base, `Base ${root.slice(0, 7)} (HEAD of main): 0 commits and the uncommitted changes since it count as this change. \`spec base\` corrects the base.`);
});

test('origin/HEAD names the default branch when it is set, so commits not pushed count as the change', (t) => {
  const { repo, root } = gitProject(t);
  git(repo, ['update-ref', 'refs/remotes/origin/main', root]);
  git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  work(repo, 'app/notify.py', 'def notify(result):\n    return 1\n', 'Not pushed yet');
  newSpec(repo, NAME);
  const { adoption } = contextOf(repo);
  assert.deepEqual([adoption.base_commit, adoption.default_branch, adoption.commits_since_base, adoption.dirty], [root, 'origin/main', 1, false]);
});

test('a base the user names needs who chose it and where, and must be in the history of HEAD', (t) => {
  const { repo, root } = gitProject(t);
  const first = work(repo, 'app/notify.py', 'def notify(result):\n    return 1\n', 'First');
  work(repo, 'app/notify.py', 'def notify(result):\n    return 2\n', 'Second');
  const folder = path.join(repo, 'openspec/changes', NAME);
  const missing = refusal(() => newSpec(repo, NAME, { base: first }));
  assert.equal(missing.code, 'SPEC_BASE_BLOCKED');
  assertGapShape(gapOf(missing.gaps, 'base_consent_missing'), { owner: 'user', layer: 'spec' });
  assert.equal(existsSync(folder), false);
  assertGapShape(gapOf(refusal(() => newSpec(repo, NAME, { 'base-by': USER, 'base-ref': REF })).gaps, 'base_missing'), { owner: 'agent' });
  assertGapShape(gapOf(refusal(() => newSpec(repo, NAME, { base: 'no-such-commit', 'base-by': USER, 'base-ref': REF })).gaps, 'base_invalid'), { owner: 'agent' });
  // A commit off the history of HEAD.
  git(repo, ['checkout', '-q', '-b', 'side', root]);
  const side = work(repo, 'app/side.py', 'Z = 1\n', 'Side');
  git(repo, ['checkout', '-q', 'main']);
  assert.match(refusal(() => newSpec(repo, NAME, { base: side, 'base-by': USER, 'base-ref': REF })).message, /not HEAD or an ancestor of it/);
  assert.equal(existsSync(folder), false);

  const response = run(['spec', 'new', NAME, '--base', 'HEAD~1', '--base-by', USER, '--base-ref', REF, '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  const created = JSON.parse(response.stdout);
  assert.deepEqual(contextOf(repo).adoption, {
    base_commit: first, base_by: 'flag', head_at_adoption: git(repo, ['rev-parse', 'HEAD']), branch: 'main', default_branch: 'main', dirty: false, commits_since_base: 1, by: USER, ref: REF,
  });
  assert.equal(created.base, `Base ${first.slice(0, 7)} (chosen by ${USER}): 1 commit since it count as this change. \`spec base\` corrects the base.`);
});

test('a leftover such as .DS_Store is not work in progress', (t) => {
  const { repo } = gitProject(t);
  writeFileSync(path.join(repo, '.DS_Store'), 'x');
  writeFileSync(path.join(repo, 'app/notify.py.swp'), 'x');
  const created = newSpec(repo, NAME);
  assert.equal('adoption' in contextOf(repo), false);
  assert.equal('base' in created, false);
});

test('without a default branch a clean tree starts fresh with a warning, uncommitted changes are refused until the user names the base; --base combines with --adopt', (t) => {
  const { repo, root } = gitProject(t, 'trunk');
  const fresh = newSpec(repo, 'fresh-start');
  assert.equal('adoption' in contextOf(repo, 'fresh-start'), false);
  assert.ok(fresh.warnings.some((warning) => /default branch of this repository cannot be told/.test(warning) && /spec base/.test(warning)), JSON.stringify(fresh.warnings));
  work(repo, 'app/notify.py', 'def notify(result):\n    return None\n');
  const unknown = refusal(() => newSpec(repo, NAME));
  assertGapShape(gapOf(unknown.gaps, 'base_unknown'), { owner: 'user', layer: 'spec' });
  assert.match(unknown.message, /--base/);
  assert.equal(existsSync(path.join(repo, 'openspec/changes', NAME)), false);
  const response = run(['spec', 'new', NAME, '--repo', repo]);
  assert.equal(response.status, 1);
  assert.equal(JSON.parse(response.stderr).gaps[0].code, 'base_unknown');

  // An OpenSpec change without its Genesis record, adopted with a base.
  newSpec(repo, NAME, { base: root, 'base-by': USER, 'base-ref': REF });
  rmSync(path.join(repo, 'openspec/changes', NAME, 'genesis.json'));
  const adopted = newSpec(repo, NAME, { adopt: true, base: 'HEAD', 'base-by': USER, 'base-ref': REF });
  assert.equal(adopted.adopted, true);
  const context = contextOf(repo);
  assert.equal(context.edd_version, VERSION);
  assert.ok(context.adopted);
  assert.deepEqual([context.adoption.base_commit, context.adoption.base_by, context.adoption.default_branch], [root, 'flag', null]);
  assert.match(adopted.base, /chosen by Example user/);
});

test('spec base corrects the base with the user\'s word, keeps the earlier one, and is refused while a loop is live', (t) => {
  const { repo, root } = gitProject(t);
  git(repo, ['checkout', '-q', '-b', 'feature']);
  const first = work(repo, 'app/notify.py', 'def notify(result):\n    return 1\n', 'First');
  work(repo, 'app/notify.py', 'def notify(result):\n    return 2\n', 'Second');
  newSpec(repo, NAME);
  const before = contextOf(repo);
  assert.equal(before.adoption.base_commit, root);

  assertGapShape(gapOf(refusal(() => rebaseSpec(repo, NAME, { commit: first })).gaps, 'base_consent_missing'), { owner: 'user' });
  const live = refusal(() => rebaseSpec(repo, NAME, { commit: first, by: USER, ref: REF, loops: { eval: true, direct: false } }));
  assertGapShape(gapOf(live.gaps, 'loop_live'), { owner: 'user', layer: 'spec', loops: ['eval'] });
  assert.deepEqual(contextOf(repo), before);

  const corrected = rebaseSpec(repo, NAME, { commit: first, by: USER, ref: REF });
  const { adoption } = contextOf(repo);
  assert.deepEqual({ ...adoption, corrected_at: undefined, earlier: undefined }, {
    base_commit: first, base_by: 'flag', head_at_adoption: git(repo, ['rev-parse', 'HEAD']), branch: 'feature', default_branch: 'main', dirty: false, commits_since_base: 1,
    by: USER, ref: REF, corrected_at: undefined, earlier: undefined,
  });
  assert.deepEqual(adoption.earlier, [before.adoption]);
  assert.deepEqual(corrected.previous, before.adoption);
  assert.equal(corrected.base, `Base ${first.slice(0, 7)} (chosen by ${USER}): 1 commit since it count as this change. \`spec base\` corrects the base.`);
  assert.deepEqual(contextOf(repo).code, before.code);

  // The CLI reads a live direct loop from its record.
  mkdirSync(path.join(repo, '.genesis/edd', NAME), { recursive: true });
  writeFileSync(path.join(repo, '.genesis/edd', NAME, 'direct.json'), `${JSON.stringify({ kind: 'direct', state: 'live' })}\n`);
  const response = run(['spec', 'base', NAME, '--commit', root, '--by', USER, '--ref', REF, '--repo', repo]);
  assert.equal(response.status, 1);
  assert.deepEqual(JSON.parse(response.stderr).gaps[0].loops, ['direct']);
  writeFileSync(path.join(repo, '.genesis/edd', NAME, 'direct.json'), `${JSON.stringify({ kind: 'direct', state: 'ended' })}\n`);
  const done = run(['spec', 'base', NAME, '--commit', root, '--by', USER, '--ref', REF, '--repo', repo]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(contextOf(repo).adoption.base_commit, root);
  assert.equal(contextOf(repo).adoption.earlier.length, 2);
});
