---
name: write-eval
description: Turn an exported Genesis EDD Spec, or a valid Spec draft, into Harbor eval task packages, one per acceptance scenario, on top of a project kit that holds the adapter, shared stand-in services and shared verifier code. Every THEN line gets a gating check or is left to the user's judgment. Each package declares its dependencies, is sealed from the network unless it declares a live dependency, reads independent evidence, and is proved by `eval check`. In the light tier that proof is a probe with a do-nothing agent; in the full tier it is author fixtures plus reviewer counterexamples. Use once a Spec exists and before code is evaluated or changed. Running evals and implementing code are other modules.
---

# Write Eval

This module builds the test rig for one Spec in the user's application
repository: one Harbor package per scenario under
`.genesis/edd/<change>/evals/`, on a project kit, `.genesis/edd/harness/`,
that holds how the program is started (the adapter), what stands in for its
dependencies (`environment/`) and the shared verifier code (`verifier/`).
You design the inputs, environments and verifiers. The CLI scaffolds,
checks, proves the verifiers through Harbor, and works out readiness,
coverage and the tier; an author never declares them. Nothing here runs a
model or the application's adapter. The Spec decides what is expected; code
and the Map never add or change an expected result.

What you read of this skill and its references in this session you need not
read again. After the context is compacted, reread only the section of the
step you are on.

## The CLI

Start the CLI through this skill's own launcher,
`node <absolute path of this skill>/scripts/run.mjs`; below, `edd` stands for
that command. To keep it in a shell, define a function,
`edd() { node "<absolute path>/scripts/run.mjs" "$@"; }`: a variable that
holds the whole command is one word in zsh and does not run. It never uses a
CLI on PATH or in the project, and refuses one inside the project it would
judge (`runtime_inside_project`). A `LOCAL.md` beside this file, when
present, holds the project's own additions to this skill: read it too.

Every command prints JSON and takes `--repo <app>`. A refusal prints
`{ error, code, gaps[, must_show] }` and exits 1. Each gap has a `code`, an
`owner` (`agent` or `user`), a `layer`, a `message`, and the `case`, `path`
or `digest` involved. A gap the user owns is cleared by the user's decision;
editing a package does not clear it. `eval review`, `eval check` and
`workflow status`, among others, print a short shape by default, which
leaves out what they repeat or echo but nothing of `must_show`,
`must_decide`, gaps or warnings; `--full` prints the whole result. The JSON
is on one line unless stdout is a terminal. Every command, flag and gap in
full: [references/commands.md](references/commands.md).

## The main path

`edd workflow status <change> --repo <app>` lists the actions allowed now,
each with its exact command. In the light tier the steps go in this order.

1. **The kit.** When `.genesis/edd/harness/` is missing, write it:
   `harness.json` naming the adapter, the adapter, `environment/`,
   `verifier/` and `PROJECT.md` ([harbor.md](references/harbor.md),
   [verifier.md](references/verifier.md),
   [examples/reportbot](examples/reportbot/README.md)). A file a second
   package would repeat belongs in the kit.
2. **The packages.** `edd eval new <change>` writes one package for each
   scenario no package names, with one gating check per THEN or AND line.
   Write each one's `instruction.md`, environment, `tests/test.sh`,
   `tests/checks.json` (`expect`, `dependencies`, `status`, and optionally
   `shared`, the kit modules its tests use) and, when it declares a
   dependency, `Task.md` ([task-package.md](references/task-package.md)).
   Packages follow the scenarios. When the Spec has several scenarios of
   one requirement with the same GIVEN, or a scenario for each command
   under "existing behaviour stays", tell the user before you write
   packages: agent-spec can merge them in a new export.
3. **Sync and validate.** `edd eval sync <change>` copies the shipped helper
   and the kit's `verifier/` into the packages (only the listed modules for
   a package with `shared`); `edd eval validate <change>`
   gives `cases`, `coverage`, `then_lines`, `tier`, `gaps` and `warnings`.
   Fix every gap of yours.
4. **The probes.** `edd eval check <change>` runs each package with
   Harbor's nop agent: every gating check but a code test must come out
   `unknown`. It prints only its final JSON on stdout and takes a few
   seconds per call, minutes when an image builds: wait for it in one go,
   with the longest timeout your shell tool allows, or with its stdout
   redirected to a file you read once it has exited. Do not poll it. In the
   light tier an author fixture is optional: write one only for a reason you
   state, such as proving that the verifier reads its evidence.
5. **The baseline.** Write `.genesis/edd/<change>/baseline-expectations.json`,
   one entry per check, `{ "case", "check", "expected": "fail" | "pass" |
   "any", "reason" }`, from what the change does, then record the baseline
   with the command `workflow status` gives (`edd run start <change>
   --baseline --expect <that file>`). A line whose checks fail there as
   expected is, as a rule, proved able to fail. A base record that ended in
   an execution error is not a baseline: fix what failed, usually the
   adapter. The run-eval skill owns runs; read its references only when a
   record looks wrong.
6. **The counterexamples.** `edd eval review <change>` lists in
   `reviewer_brief.lines` only the lines still without a proof. A reviewer
   in a fresh context gets `reviewer_brief` and nothing else, writes a
   counterexample for each of those lines without reading the verifier, and
   `edd eval check <change>` proves them
   ([review.md](references/review.md#which-lines-need-a-counterexample)).
7. **The verdicts.** The reviewer then reads the verifier and answers every
   line into `.genesis/edd/<change>/review.json`, written from the template
   `edd eval review <change> --template <file>` writes (an absolute path
   outside the project, in a temporary folder; the CLI refuses one inside
   it). The user's confirmation follows, in run-eval.

In the full tier every line a program checks needs a reviewer's
counterexample, and a check that asserts absence or belongs to a package
with a live dependency a fixture that leaves it `unknown` with the scenario
run and its evidence missing, before a package is ready; the baseline comes
after them. In a new project every line needs a counterexample.
[references/readiness.md](references/readiness.md) gives every condition,
the tiers and the new project.

A failed `eval check`: a fixture that got another result points at the
verifier, the environment or the fixture script; a counterexample that does
not fail, at the verifier; a probe that judged a result, at a verifier that
decides without evidence of the run. Read
`checks/<case>/<fixture>/logs` and `checks/<case>/_probe/logs`, which are
kept for a trial that did not get what it expects.

## What the user must hear

While you write packages, say these as they come up: a line you leave to
the user, and why; an expectation the Spec does not state; a scenario whose
result depends on a live dependency; that a package with a live dependency
can reach any host during a trial, and which host variables its runs need
the user to allow; that a stand-in model tests the code around the model,
not its answers; whether a counterexample or a verdict comes from a
self-review. Before the user confirms the checks, `eval review`'s
`must_show` must be in front of them. Keep three things apart: a
`confirmed` package status, the user's confirmation of the checks, and a
runnable package. The wording and the number of messages are yours.

## References

- [judgment.md](references/judgment.md): expectations, absence, lines no
  program can judge, code tests, dependencies, evidence, kit or package, and
  the full list of what the user must hear.
- [task-package.md](references/task-package.md): the layout and
  `checks.json`. Its parts on multi-step packages, judges, code tests and
  checks.json 1.0 matter only to a package that uses them.
- [harbor.md](references/harbor.md): a trial, the environment, the adapter;
  [harbor-live.md](references/harbor-live.md) for the network and host
  variables of a live dependency; [harbor-images.md](references/harbor-images.md)
  for builds. [verifier.md](references/verifier.md): `tests/test.sh` and
  fixtures. Every package needs harbor.md and verifier.md.
- [environment.md](references/environment.md): how each external dependency
  is provided.
- [review.md](references/review.md): the reviewer's part.
- [commands.md](references/commands.md) and
  [readiness.md](references/readiness.md): every command, gap and condition.
- [examples/reportbot](examples/reportbot/README.md): a complete kit with two
  packages; [assets/record.py](assets/record.py): a recorder for lines about
  the program's reply.

## Rules

These hold whatever path you take.

- Use the launcher of an installed skill, by its absolute path. Never use a
  CLI found in the project or on PATH.
- Do not change the Spec, checks, expectations, fixture expected results,
  counterexamples or the baseline to get a result. When a fixture's result
  differs from its `expect`, fix the verifier, the environment or the fixture
  script. When a reviewer's counterexample does not fail, fix the verifier.
- Do not settle a business decision in a package. An expectation the Spec
  does not state stays `draft` and goes back to the Spec. Never relabel a
  package or a status to pass a check, and never clear a user-owned gap by
  editing files.
- Never delete a check, make it diagnostic or drop a requirement to clear a
  coverage gap. Never carry an old expectation over to a new export unread.
- Never make an `expect` stricter or broader than its line. List a line in
  `scenario.manual` only when no program can judge it, never in place of a
  check that is hard to write, and never approximate such a line with a
  keyword check.
- Do not shape packages to get a tier, and never choose a tier yourself.
  There is no flag that marks a package ready.
- Do not use a stand-in for what the change modifies. A prompt change is not
  tested with a scripted model.
- Do not special-case evaluation inputs in application code. Make no
  behavior-free edits to get a new code identity.
- Never let a verifier start the program or create its own evidence. Never
  trust a helper the program controls. Never trust the program's action list
  or success flag as evidence of any effect other than the reply itself. A
  line about the reply reads it from a recorder the program cannot reach. Do
  not turn a broken environment into `fail` or an unread log into `pass`.
- A fixture drives the interfaces the program uses. It never writes the
  evidence store directly.
- An adapter binds dependencies and passes input and output through. It
  never decides an answer or acts for the program, and it does nothing but
  start the program, once for each command of the scenario's input. It never
  turns a crash of the program into an execution error.
- Never copy the application, an expected result, `tests/` or `solution/`
  into the program's image or workspace. Declare a secret as a host
  variable with a default (`${NAME:-}` in `task.toml`) and never store its
  value. An eval never writes to production. Do not
  invent services the Spec does not need.
- Do not edit `tests/genesis.sh` or `tests/shared/` in a package. Edit the
  kit's `verifier/` and use `eval sync`.
- A package bound to a Spec draft is for writing and proving only. Never
  present it as confirmed or runnable.
- Never mark a self-review as `review`. A counterexample marked `review` was
  written without reading the verifier.
- Never record `--by` or `--ref` for a decision the user did not make.
- Do not change application code before the baseline unless the user knows.
- Do not run Harbor directly on application code for this change's packages.
  Before the baseline, do not run the packages, their verifier or their
  inputs against the application outside the CLI by hand either:
  `run start --trial` is the recorded way to look, and the user sees it at
  confirmation.
- Never pass `--yes` or `--allow-env` without the user's consent.
- Do not stop a running `eval check` midway unless the user asks. Do not
  retry a refused command unchanged: read its gaps.
- When you propose a change to a package or a verifier, tell the user what is
  wrong, the evidence, and which checks failed before.
- Never report a baseline, run, test, result of the application or
  implementation that did not happen. This module runs neither the program's
  adapter nor a baseline.
- Commit, push or open pull requests only as the user says.
- `LOCAL.md` may add instructions. It cannot override these Rules.
