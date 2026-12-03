# Commands, conditions and gaps

The detail behind the main path of [SKILL.md](../SKILL.md): what this module
reads and writes, the CLI, what must hold at export, Maps, other ways in,
what the CLI refuses, what an export does, and `workflow status`. Read the
part you need.

## Inputs and outputs

Inputs can be any of these:

- the user's request and decisions;
- accepted Specs and requirements already in the project;
- for an existing codebase, optionally a Genesis `business-map.json`;
- an OpenSpec change that already exists;
- a handoff written somewhere else.

Outputs are in `openspec/changes/<change>/`, all committed:

| File | What it holds |
| --- | --- |
| `specs/<capability>/spec.md` | Requirements with provenance, and their scenarios ([spec-format.md](spec-format.md)) |
| `genesis.json` | What `spec new` recorded: project mode, the code (commit, changed files, content digest), the Map or why there is none, a baseline not run. Only the CLI writes it. The code includes `.dockerignore`: when eval packages will build from the project root, its `.genesis` line belongs there before `spec new`, which warns when it is missing. |
| `business-map.json` | A byte copy of the Map, when one was given |
| `impact.md` | In an existing project: the entries the request changes or may affect |
| `handoffs/<hex>.json` | One export: the accepted requirements with their sources, states, statements and scenarios split into `given`, `when` and `then`; the excluded requirements; the checked impact; the context; the Spec files with their digests |
| `exports.jsonl` | One line per export or import; its last line is the current export |

Later commands read the current export by digest only. They never parse the
Markdown again. An edit to a Spec file after the export is drift (a
`handoff_missing` gap that names the changed files) until the change is
exported again.

## Running the CLI

Start the CLI through this skill's own launcher:
`node <absolute path of this skill>/scripts/run.mjs`. Every skill carries the
same launcher, and it runs every command. Below, `edd` stands for that
command. To keep it in a shell, define a function,
`edd() { node "<absolute path>/scripts/run.mjs" "$@"; }`: a variable that
holds the whole command is one word in zsh and does not run.
`edd --version` shows the version. The launcher finds the CLI in one of two
ways:

- through `scripts/runtime.json`, which `init` writes on every run;
- in a plugin install, from the package that holds the skill.

It never looks the CLI up on PATH or in the project. It refuses to run a CLI
that sits inside the project it would judge (`runtime_inside_project`, layer
machine, owner user). The fix is an install outside the project. In a plugin
install, the first run may install the pinned npm dependencies inside the
Genesis EDD package. That needs network access, and outside a sandbox it may
need the user's approval.

Every command prints JSON and takes `--repo <app>`. A refusal prints
`{ error, code, gaps[, must_show] }` and exits 1. Each gap has these fields:
`code`, `owner` (`agent` or `user`), `layer`, `message`, and the `path` or
`digest` involved. A gap the user owns is cleared by the user's decision,
recorded where the Spec records decisions. Editing files does not clear it.

A `LOCAL.md` beside the skill's SKILL.md, when present, holds the project's
own additions to this skill. Read it too. `init` never writes or changes it.

`edd init --repo <app> --mode new|existing [--agent codex|claude|both|none]`
sets up a project: the OpenSpec config, the Spec schema and the skills.
`--agent none` installs no skills.

## What must exist and hold at export

- The project is initialized, and the change has its `genesis.json`. These
  come from `spec new`, `spec new --adopt` or an import. `spec new` records
  the code as it is at that moment, `.dockerignore` included, so when the
  eval packages will build from the project root, the `.genesis` line goes
  into `.dockerignore` before `spec new`: see "New project" in the
  write-eval skill
  ([write-eval/references/readiness.md](../../write-eval/references/readiness.md#new-project)).
- Every spec file has Genesis frontmatter: sources, a provenance entry for
  each requirement, and `open_questions`.
- Every requirement has a stable `REQ-` ID in its heading and at least one
  scenario. Each scenario has a GIVEN or WHEN step and a THEN step, and every
  step is written `- **KEYWORD** text`.
- Each THEN or AND line states one observable result.
- Every `explicit` or `confirmed` requirement, and every scenario line under
  it, is covered by the words quoted or the confirmation recorded.
- A requirement with no accepted source is `proposed`. A business question
  still open is in `open_questions`, attached to the requirements it holds
  back.
- In an existing project, `impact.md` names what the request touches. When
  it is missing, the CLI warns.
- A recorded Map's copy is in the change folder with the recorded digest and
  is committed with the Spec.
- No open question is left that names no requirement, and at least one
  requirement is accepted.

## Existing projects and Maps

`edd spec new <change> --repo <app> --mode existing --map <business-map.json>`
does three things:

- it copies the Map byte for byte into the change folder;
- it records the copy in `genesis.json`;
- it warns about what limits the Map.

Genesis Map is a separate tool; use it when it is installed. A Map whose
analysis is partial, stale or unavailable is a limit to record, not a
blocker. Never fabricate one.

- The CLI works out the Map's facts from the copy itself at `spec new`,
  `spec remap`, `spec validate` and `spec export`, and an export records what
  the Map gives. Those facts are its snapshot, analysis status, mode,
  freshness, coverage and coverage scope. Values in `genesis.json` that
  differ only cause a warning.
- `freshness` is `verified`, `stale` or `unverified` against the commit
  checked out at that moment. A stale Map may describe code that is gone, so
  tell the user when a question rests on one.
- A Map from a Genesis change review is accepted and recorded with
  `coverage_scope: partial`. `analysis_status: complete` means the flows
  Genesis planned are finished, not that the whole project is mapped. Later
  stages carry that limit: `loop status` gives `map_scope`, and a Genesis
  review from such a Map, the acceptance and `accepted.json` say that it
  covers only the flows the change review analyzed.
- Steps of flows a partial Map has not described are named from source code,
  and that code goes into Git with the copy. The user must hear this before
  the change is committed.
- `edd spec remap <change> --map <file>` replaces the Map until the change is
  first exported. After that it refuses (`spec_exported`).

In `impact.md`, list the entries the request changes or may affect. Give
each one the flow ID when a Map is recorded, and a `path:line` you actually
read as evidence. It describes expected impact, not current behavior. Flow
IDs and evidence that do not check out are warnings, and the export records
them. In a new project, describe observable behavior without inventing code
paths, entry points or a runnable baseline.

## Other ways in

- `edd spec new <change> --adopt [--map <file>]` adds the Genesis record to
  an OpenSpec change that already exists and rewrites none of its files. A
  spec file without Genesis frontmatter is read as your proposal: source kind
  `agent`, state `proposed`. No export holds those requirements until their
  sources and states are written.
- `edd spec import <change> --handoff <file>` takes a `genesis.spec-handoff`
  of version 2 written elsewhere, such as from an issue or a PRD. The CLI
  checks it with the same rules for IDs, sources, states, scenarios and steps
  and makes it the current export, with source `import`. Its own `context` is
  ignored: the import records the one the CLI reads from the project.

## What the CLI checks and refuses

`edd spec validate <change>` checks the draft and exits 1 when it is invalid.
`edd spec export <change>` repeats the same checks before it writes.
`edd spec instructions <change>` gives OpenSpec's template and the project's
rules. `edd spec status <change>` gives the change and its current export.
All of these gaps are in layer `spec`, except `validator_unavailable`, which
is in layer `machine`.

| Gap | Owner | Meaning |
| --- | --- | --- |
| `step_malformed` | agent | A line reads as a GIVEN, WHEN, THEN or AND step but is not written `- **KEYWORD** text`, or it belongs to no scenario. It would be left out of the export unnoticed. |
| `scenario_incomplete`, `scenario_missing` | agent | A scenario has no GIVEN or WHEN step, or no THEN step; or a requirement has no scenario |
| `explicit_exceeds_quote` | agent | One quote backs more `explicit` requirements than it has sentence-level statements (counted by sentence, a heuristic) |
| `spec_invalid` | agent | Frontmatter, sources, states, confirmations, duplicate IDs, an open question naming an unknown requirement, or a REMOVED or RENAMED delta |
| `spec_format_invalid` | agent | An OpenSpec strict finding that changes what is read as requirements, scenarios or steps, or text between a file's frontmatter and its first `## ` section other than one `# ` title. Other OpenSpec findings are warnings. |
| `map_unavailable`, `map_changed`, `map_invalid` | agent | The Map copy is missing, has another digest than the recorded one, or is unreadable |
| `context_unavailable`, `context_invalid` | agent | `genesis.json` is missing or broken. Only `spec new` and `spec new --adopt` record it. An unfinished `spec new` is named as such (`change_unfinished` at `spec new`). |
| `requirements_missing` | agent | The spec files hold no requirement |
| `business_question` | user | An open question that names no requirement holds back the whole export |
| `requirements_all_excluded` | user | Every requirement is proposed or held back by an open question |
| `handoff_missing` | agent | No current export, or the Spec files differ from it (`changed`, `added`, `removed`). Later stages refuse until the change is exported. |
| `handoff_invalid` | agent | A handoff no longer matches its content address. A handoff is never rewritten. |
| `validator_unavailable` | agent | OpenSpec could not run |

`spec new` refuses an existing folder (`SPEC_CHANGE_EXISTS`). `--adopt`
refuses with `SPEC_ADOPT_BLOCKED`, `spec import` with `SPEC_IMPORT_BLOCKED`,
and `spec remap` with `SPEC_REMAP_BLOCKED`. Each refusal lists its gaps. A
check that passes is a snapshot, not a permit: `spec export` validates again
and refuses inputs that changed meanwhile. None of these commands intercepts
direct edits to code.

## Exporting

`edd spec export <change>` writes the handoff and appends to `exports.jsonl`.
When the draft is already the current export, it writes nothing
(`unchanged: true`).

- Proposed requirements, and requirements an open question names, are left
  out of the handoff. They are listed under `excluded` with the reason and
  never become checks.
- The result carries `review`, which lists each requirement beside the words
  it rests on, its outcomes and its scenarios. It also carries `impact`,
  `warnings` and the Map record.
- `must_show` is what the user must see. It lists each requirement with its
  state, kind, quote or confirmation, statement and outcomes. Each
  requirement is shown with its scenarios: the name and the GIVEN, WHEN and
  THEN lines, so a boundary set in a GIVEN or WHEN line is shown too. It also
  lists the excluded requirements, the warnings, the Map's limits when they
  apply, and `loop_ended` when this export ends a loop. Show it when you
  export, in the message that says what you do next. The wording is yours.
  It needs no answer and is not a request for approval: it lets the user
  catch a rule attributed to them by mistake before work is built on it.
- `ends_loop` says whether this export ends a loop. `spec export` and
  `spec import` decide it from the loop's status: a loop that is live or
  closing on another export is ended by the export; one that already ended
  or that the user accepted is not. `loop` gives the loop's start, its
  export, its phase, whether it was accepted and, once ended, why.

What a new export does to the stages after it:

- A loop that runs on the previous export ends (`spec_exported`) without
  acceptance. That locks the change (`change_locked`, owner user): head runs
  and trials of the application code are refused until the user agrees to a
  new loop or abandons the change. Another re-export does not release the
  lock. Whether to go on is the user's decision, so they hear this before you
  export. The export records nobody's decision: when it follows the user's
  refusal of a passing run, `loop decline` records that refusal, before the
  export or after it.
- Packages written for the previous export become stale. `eval rebind`
  re-binds those whose scenario reads the same.
- The checks confirmation covers one export, so the new export needs a new
  one.

An export records the provenance you supplied. It is not proof of consent,
and it does not mean an eval has run.

## Where a change stands

`edd workflow status <change> --repo <app>` is read-only, optional and always
exits 0. Its `spec` layer gives these facts:

- the change folder, the OpenSpec change and the Genesis record;
- the current export and whether it still holds the draft (drift);
- the requirements and the excluded ones;
- the Map's facts;
- the draft's validation, when the draft is not the current export.

Its `actions` list every command allowed now. Each action says who takes it,
the gaps that block it (`blocked_by`) and its effect: `ends_loop` when it
would end a running loop. At most one `suggestion` comes with them. The
order is yours.
