// spec confirm: the user's confirmations recorded by the CLI in
// confirmations.jsonl, what validate and export make of them in changes this
// release started and in older ones, delegated choices, and the CLI's change
// group, which takes abandon only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, digest, initProject, projectRoot, readJSON } from '../src/project.js';
import { confirmSpec, exportSpec, importSpec, newSpec, readConfirmations, requirementDigest, specRequirements, validateSpec } from '../src/spec.js';
import { assertGapShape, assertNoRoutes } from './helpers/edd.js';

const NAME = 'report-notifications';
const CLI = path.join(ROOT, 'bin/genesis-edd.js');
const { version: VERSION } = readJSON(path.join(ROOT, 'package.json'));
const fixture = readFileSync(path.join(ROOT, 'examples/report-notifications/spec.md'), 'utf8');
const proposed = fixture.replace('state: explicit', 'state: proposed');
const gapOf = (gaps, code) => (gaps ?? []).find((gap) => gap.code === code);
const USER = 'Example user';
const REF = 'example:approval-message';
const DELEGATED = "agent's choice, authorised by the user";

function authored(t, content = proposed) {
  const repo = projectRoot(mkdtempSync(path.join(os.tmpdir(), 'genesis-edd-test-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  initProject(repo, 'new', 'none');
  newSpec(repo, NAME);
  const file = path.join(repo, 'openspec/changes', NAME, 'specs/notifications/spec.md');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return { repo, file, records: path.join(repo, 'openspec/changes', NAME, 'confirmations.jsonl') };
}
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('spec new records the release that started the change', (t) => {
  const { repo } = authored(t);
  assert.equal(readJSON(path.join(repo, 'openspec/changes', NAME, 'genesis.json')).edd_version, VERSION);
});

test('spec confirm appends the user\'s words with the digest of the text shown and writes the confirmation into the frontmatter', (t) => {
  const { repo, file, records } = authored(t);
  const quote = '对，提交失败时不要发成功通知。';
  const result = confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote });
  const [requirement] = specRequirements([{ path: 'specs/notifications/spec.md', content: proposed }]);
  const lines = readFileSync(records, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  const { id, ...fields } = lines[0];
  assert.deepEqual(Object.keys(fields), ['requirement', 'text_digest', 'quote', 'by', 'ref', 'delegated', 'at']);
  assert.deepEqual({ ...fields, at: undefined }, { requirement: 'REQ-submit-failure', text_digest: requirementDigest(requirement), quote, by: USER, ref: REF, delegated: false, at: undefined });
  assert.equal(id, digest(JSON.stringify(fields)));
  assert.deepEqual(result.confirmed, [{ requirement: 'REQ-submit-failure', id, text_digest: fields.text_digest }]);
  assert.deepEqual(result.already_explicit, []);
  assert.deepEqual(result.specs, ['specs/notifications/spec.md']);
  assert.equal(result.file, `openspec/changes/${NAME}/confirmations.jsonl`);
  assertNoRoutes(result);
  assert.equal(readFileSync(file, 'utf8'), fixture.replace('state: explicit', `state: confirmed\n    confirmation:\n      by: ${USER}\n      ref: ${REF}\n      quote: ${quote}`));
  assert.deepEqual(readConfirmations(repo, NAME).entries, lines);

  // The export holds the confirmation with the user's words, and shows them.
  const exported = exportSpec(repo, NAME);
  assert.deepEqual(exported.must_show.requirements[0].confirmation, { by: USER, ref: REF, quote });
  assert.equal('shown_as' in exported.must_show.requirements[0], false);
  assert.deepEqual(readJSON(exported.file).requirements[0].confirmation, { by: USER, ref: REF, quote });
});

test('spec confirm records nothing without who, where and words that confirm, and leaves explicit requirements as they are', (t) => {
  const { repo, file, records } = authored(t);
  const refused = (options, code, owner = 'agent') => {
    let thrown;
    assert.throws(() => confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: '好的', ...options }), (error) => { thrown = error; return true; });
    assert.equal(thrown.code, 'SPEC_CONFIRM_BLOCKED');
    const gap = assertGapShape(gapOf(thrown.gaps, code), { owner, layer: 'spec' });
    assert.equal(readFileSync(file, 'utf8'), proposed);
    assert.equal(existsSync(records), false);
    return gap;
  };
  assert.equal(refused({ by: undefined }, 'confirmation_incomplete').flag, '--by');
  assert.equal(refused({ ref: ' ' }, 'confirmation_incomplete').flag, '--ref');
  assert.equal(refused({ quote: '' }, 'confirmation_incomplete').flag, '--quote');
  // Sentence particles, fillers and punctuation alone do not make an answer.
  for (const quote of ['I don\'t know.', '  Not sure!  ', 'no idea', '不知道。', '不清楚', '不确定…', '随便', '不知道啊', '随便吧', 'idk lol', '?', '...', '？', '嗯？', 'hmm']) {
    assert.match(refused({ quote }, 'quote_not_a_confirmation').message, /Ask the user again/, quote);
  }
  // A sentence that holds such words and more is an answer.
  assert.equal(confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: '不确定的时候也不要发成功通知。' }).confirmed.length, 1);
  writeFileSync(file, proposed);
  rmSync(records);
  // Leaving the choice to the agent is a delegation, recorded as one.
  assert.match(refused({ quote: 'You decide.' }, 'quote_delegates').message, /--delegated/);
  for (const quote of ['你决定', '你决定吧', '你看着办吧', '那就你决定吧', 'I don\'t know, you decide', '好，你决定吧']) refused({ quote }, 'quote_delegates');
  refused({ rules: 'REQ-unknown' }, 'requirement_unknown');
  refused({ rules: ' , ' }, 'rules_missing');

  // An explicit requirement already rests on the user's words.
  const explicit = authored(t, fixture);
  const result = confirmSpec(explicit.repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: '好的' });
  assert.deepEqual([result.confirmed, result.already_explicit, result.specs], [[], ['REQ-submit-failure'], []]);
  assert.equal(readFileSync(explicit.file, 'utf8'), fixture);
  assert.equal(existsSync(explicit.records), false);

  // The CLI prints the refusal and exits 1.
  const response = run(['spec', 'confirm', NAME, '--rules', 'REQ-submit-failure', '--by', USER, '--ref', REF, '--quote', '不知道', '--repo', repo]);
  assert.equal(response.status, 1);
  assert.equal(JSON.parse(response.stderr).gaps[0].code, 'quote_not_a_confirmation');
});

test('a delegated confirmation shows as the agent\'s choice authorised by the user, never as plainly confirmed', (t) => {
  const { repo, file } = authored(t);
  const response = run(['spec', 'confirm', NAME, '--rules', 'REQ-submit-failure', '--by', USER, '--ref', REF, '--quote', '你决定', '--delegated', '--repo', repo]);
  assert.equal(response.status, 0, response.stderr);
  const result = JSON.parse(response.stdout);
  assert.equal(result.shown_as, DELEGATED);
  assert.equal(result.confirmed[0].delegated, true);
  assert.equal(readConfirmations(repo, NAME).entries[0].delegated, true);
  assert.match(readFileSync(file, 'utf8'), /confirmation:\n {6}by: Example user\n {6}ref: example:approval-message\n {6}quote: 你决定\n {6}delegated: true\n/);
  const exported = exportSpec(repo, NAME);
  const shown = exported.must_show.requirements[0];
  assert.equal(shown.shown_as, DELEGATED);
  assert.deepEqual(shown.confirmation, { by: USER, ref: REF, quote: '你决定', delegated: true });

  // The frontmatter cannot drop what the record says.
  writeFileSync(file, readFileSync(file, 'utf8').replace('      delegated: true\n', ''));
  const hidden = validateSpec(repo, NAME);
  assert.equal(hidden.valid, false);
  assertGapShape(gapOf(hidden.gaps, 'confirmation_delegated_hidden'), { owner: 'agent', layer: 'spec', requirement_id: 'REQ-submit-failure' });
  assert.throws(() => exportSpec(repo, NAME), /--delegated/);
});

test('a confirmation covers the text the user saw: unrecorded or changed afterwards, it blocks the export of a change this release started', (t) => {
  const { repo, file } = authored(t, fixture.replace('state: explicit', `state: confirmed\n    confirmation:\n      by: ${USER}\n      ref: ${REF}`));
  const unrecorded = validateSpec(repo, NAME);
  assert.equal(unrecorded.valid, false);
  assertGapShape(gapOf(unrecorded.gaps, 'confirmation_unrecorded'), { owner: 'agent', layer: 'spec', path: 'specs/notifications/spec.md', requirement_id: 'REQ-submit-failure' });
  assert.throws(() => exportSpec(repo, NAME), (error) => error.gaps.some((gap) => gap.code === 'confirmation_unrecorded'));

  confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: '对。' });
  const first = exportSpec(repo, NAME);
  assert.equal(first.exported, true);
  // The meaning changes: the THEN line now says something else.
  const changed = readFileSync(file, 'utf8').replace('本次提交发送的成功通知数量为零', '本次提交最多发送一条成功通知');
  writeFileSync(file, changed.replace('revision: 1', 'revision: 2'));
  const stale = validateSpec(repo, NAME);
  assertGapShape(gapOf(stale.gaps, 'confirmation_stale'), { owner: 'agent', layer: 'spec', requirement_id: 'REQ-submit-failure' });
  assert.throws(() => exportSpec(repo, NAME), /changed after the user confirmed it/);
  // Confirmed again on the text as it reads now, it exports.
  confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: 'example:second-message', quote: '对，最多一条。' });
  assert.equal(readConfirmations(repo, NAME).entries.length, 2);
  const second = exportSpec(repo, NAME);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.must_show.requirements[0].confirmation, { by: USER, ref: 'example:second-message', quote: '对，最多一条。' });

  // A record whose id does not match its content confirms nothing.
  const records = path.join(repo, 'openspec/changes', NAME, 'confirmations.jsonl');
  writeFileSync(records, readFileSync(records, 'utf8').replaceAll('对，最多一条。', '对，最多两条。'));
  const edited = validateSpec(repo, NAME);
  assert.ok(gapOf(edited.gaps, 'confirmation_stale'));
  assert.ok(edited.warnings.some((warning) => warning.includes('confirmations.jsonl has lines that cannot be read')));
});

test('the frontmatter\'s confirmation must be what confirmations.jsonl records, and taking edd_version out of genesis.json does not make the checks warnings', (t) => {
  const { repo, file } = authored(t);
  confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: 'yes, exactly that' });
  const recorded = readFileSync(file, 'utf8');
  for (const [from, to] of [[`by: ${USER}`, 'by: Someone else'], [`ref: ${REF}`, 'ref: example:other'], ['quote: yes, exactly that', 'quote: Ship it, I want exactly this']]) {
    writeFileSync(file, recorded.replace(from, to));
    const result = validateSpec(repo, NAME);
    assert.equal(result.valid, false, to);
    assertGapShape(gapOf(result.gaps, 'confirmation_mismatch'), { owner: 'agent', layer: 'spec', requirement_id: 'REQ-submit-failure' });
  }
  writeFileSync(file, recorded);
  const exported = exportSpec(repo, NAME);
  assert.equal(readJSON(exported.file).context.edd_version, VERSION);

  // A confirmation written by hand, and edd_version taken out: the export
  // still names the release, so the change is read as started by it.
  const contextFile = path.join(repo, 'openspec/changes', NAME, 'genesis.json');
  const { edd_version: removed, ...context } = readJSON(contextFile);
  assert.equal(removed, VERSION);
  writeFileSync(contextFile, `${JSON.stringify(context, null, 2)}\n`);
  writeFileSync(file, recorded.replace('REQ-submit-failure:\n', 'REQ-submit-later:\n    source: request\n    state: confirmed\n    confirmation:\n      by: Someone\n      ref: example:none\n  REQ-submit-failure:\n')
    .replace('revision: 1', 'revision: 2')
    .concat('\n### Requirement: REQ-submit-later 提交成功后再通知\n\n系统 MUST 在提交成功后再通知。\n\n#### Scenario: 成功\n\n- **WHEN** 报告提交返回成功\n- **THEN** 发送一条成功通知\n'));
  const result = validateSpec(repo, NAME);
  assert.equal(result.valid, false);
  assert.ok(gapOf(result.gaps, 'confirmation_unrecorded'));
  assert.ok(result.warnings.some((warning) => warning.includes('records no edd_version') && warning.includes(`export ${exported.id.slice(7, 19)}`)), JSON.stringify(result.warnings));
  assert.throws(() => exportSpec(repo, NAME), (error) => error.gaps.some((gap) => gap.code === 'confirmation_unrecorded'));
});

test('spec import in a change this release started says which confirmed requirements have no record of the user\'s words', (t) => {
  const { repo } = authored(t);
  confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: 'yes' });
  const handoff = readJSON(exportSpec(repo, NAME).file);
  const source = path.join(repo, 'imported.json');
  const { id, context, ...rest } = handoff;
  writeFileSync(source, JSON.stringify({ ...rest, source: undefined, imported: undefined }));
  const same = importSpec(repo, NAME, { handoff: 'imported.json' });
  assert.equal(same.warnings.some((warning) => warning.includes('confirmation_unrecorded')), false);
  rest.requirements[0].statement = `${rest.requirements[0].statement} Written elsewhere.`;
  writeFileSync(source, JSON.stringify({ ...rest, source: undefined, imported: undefined }));
  const result = importSpec(repo, NAME, { handoff: 'imported.json' });
  assert.ok(result.warnings.some((warning) => warning.includes('marks REQ-submit-failure confirmed') && warning.includes('confirmation_unrecorded')), JSON.stringify(result.warnings));
});

test('spec confirm raises the revision of a file the current export holds', (t) => {
  const { repo, file } = authored(t, fixture.replace('requirements:\n', 'requirements:\n  REQ-submit-later:\n    source: request\n    state: proposed\n')
    .concat('\n### Requirement: REQ-submit-later 提交成功后再通知\n\n系统 MUST 在提交成功后再通知。\n\n#### Scenario: 成功\n\n- **WHEN** 报告提交返回成功\n- **THEN** 发送一条成功通知\n'));
  exportSpec(repo, NAME);
  confirmSpec(repo, NAME, { rules: 'REQ-submit-later,REQ-submit-failure', by: USER, ref: REF, quote: '对。' });
  const content = readFileSync(file, 'utf8');
  assert.match(content, /^revision: 2$/m);
  assert.match(content, /REQ-submit-failure:\n {4}source: request\n {4}state: explicit\n/);
  assert.equal(validateSpec(repo, NAME).warnings.some((warning) => warning.includes('revision')), false);
});

test('in a change started before 0.8 an unrecorded confirmation is a warning, and its export keeps the identity it had', (t) => {
  const { repo, file } = authored(t, fixture.replace('state: explicit', `state: confirmed\n    confirmation:\n      by: ${USER}\n      ref: ${REF}`));
  // genesis.json as an earlier release wrote it, with fixed values: no
  // edd_version, and no Git, so the code is not pinned.
  const context = { version: 1, project_mode: 'new', code: { base_commit: null, working_tree_dirty: null, captured_at: '2026-01-01T00:00:00.000Z', snapshot: { commit: null, changed_files: null, digest: null, note: 'Not a Git repository; the code is not pinned.' } }, map: { status: 'not_applicable', reason: 'new_project' }, baseline: { status: 'not_run', availability: 'no_implementation' } };
  writeFileSync(path.join(repo, 'openspec/changes', NAME, 'genesis.json'), `${JSON.stringify(context, null, 2)}\n`);
  const result = validateSpec(repo, NAME);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.ok(result.warnings.some((warning) => warning.includes('REQ-submit-failure is confirmed, and confirmations.jsonl holds no record') && warning.includes('started before 0.8')));
  const exported = exportSpec(repo, NAME);
  // The id the 0.7.0 CLI gives the same change.
  assert.equal(exported.id, 'sha256:c6b1ea3a871c2920e52b39e159dd285c25027dab96559e98592e672f132323e4');
  assert.deepEqual(readJSON(exported.file).requirements[0].confirmation, { by: USER, ref: REF });
  assert.equal('base' in exported.must_show, false);
  // A changed text is a warning too.
  confirmSpec(repo, NAME, { rules: 'REQ-submit-failure', by: USER, ref: REF, quote: '对。' });
  writeFileSync(file, readFileSync(file, 'utf8').replace('本次提交发送的成功通知数量为零', '不发送成功通知'));
  const stale = validateSpec(repo, NAME);
  assert.equal(stale.valid, true);
  assert.ok(stale.warnings.some((warning) => warning.includes('changed after the user confirmed it')));
});

test('CLI: change takes abandon only; another action is an unknown command', (t) => {
  const { repo } = authored(t);
  const response = run(['change', 'close', NAME, '--repo', repo]);
  assert.equal(response.status, 1);
  assert.equal(JSON.parse(response.stderr).error, 'Unknown command; genesis-edd --help lists the commands.');
  assert.equal(existsSync(path.join(repo, '.genesis/edd', NAME, 'decisions.jsonl')), false);
});
