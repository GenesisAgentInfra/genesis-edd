---
name: write-eval
description: Turn an exported Genesis EDD Spec, or a valid draft, into one end-to-end Harbor eval package that walks every requirement's success path, configured as rules on stand-in services, and prove it. Also takes a caller-supplied JSON trace.
---

# Write Eval

The Spec defines acceptance. `edd` is `node <absolute path of this skill>/scripts/run.mjs`; use it for every command, with `--repo <app>`: written out in full, or, in a command that runs it more than once, as a function defined first, `edd() { node <that path> "$@"; }; edd …` (never a variable: zsh runs one holding it as one word), never a CLI on PATH or in the project. Apply a sibling `LOCAL.md` (step 1 prints it). Look up a refusal's gap codes in [commands.md](references/commands.md#gaps). When a result's `must_show` has `map_tool`, tell the user its `message`; no command here needs Genesis Map.

One package, `evals/journey`, walks each requirement's success scenario in the user's order; branch scenarios are `out_of_scope`, not tested. It is configuration, never verifier code: rules for the shipped `checks.py`, seed data, one positive fixture. The kit (`.genesis/edd/harness/`) is reused and only grows. Run each command once.

## Roles

- Lead, you: the host's main model. Read only this file, command output and a reference a step links.
- Workers: the host's small model (Claude Code: Agent tool, `model: "haiku"`; Codex: luna, now gpt-6-luna).
- Reviewers: the host's main model (Claude Code: the session model), fresh context. Each judges its group's lines and amends the part of a line it judges not faithful: the one review-then-improve pass.

Workers and reviewers read only their briefs; the CLI writes everything they need. Escalate a worker to a stronger model only after two failed fixes.

## Steps

1. **Lead: plan.** `cat <this skill>/LOCAL.md 2>/dev/null; edd eval new <change> --journey && edd eval plan <change>` as your first command; list or read nothing of the project before it: the CLI reads the Spec. The Spec's `PATH` and `EVIDENCE` markers decide the journey and where each line shows. Without them (`spec export` warns), before `eval plan` edit `evals/journey/tests/checks.json`: keep each requirement's success scenario in `journey`, in walking order; move the rest to `out_of_scope` with `"reason": "branch"` and delete their checks; give each check `"evidence"`, the service where its result shows or `reply`; move a line only a person can judge to `journey[].manual` with the reason. If `kit_missing` is not empty, write those configs ([environment.md](references/environment.md#stand-in-services)), then `eval plan` again. Fix the kit for each error or warning; no adapter yet: [harbor.md](references/harbor.md#the-adapter). A resource the program's configuration names (its database, the user who approves) belongs in the kit's stand-in config, with the id the adapter gives it.
2. **Workers.** Start every `"start": "now"` entry in one message, each on its `model` and `effort` with its `prompt` as written, nothing added. Read neither the briefs nor the drafts: the CLI writes and checks them. Each report arrives on its own; never sleep, poll or schedule a wakeup to wait for one.
3. **Each group as its worker reports.** A worker reports after `eval sync` showed no problem with its part: start that group's `"after_worker"` reviewer at once on its `model` and `effort` with its `prompt` as written, whatever the other groups are doing; a worker that reports a problem it could not fix gets one short message. Run nothing else meanwhile: reviewers change parts, so the package is merged, validated and proved once, in step 4.
4. **Prove, confirm.** Once every reviewer has reported, one command, in the foreground, never in the background (nothing else is left to do while it runs), the `.out` files in the workdir: `edd eval review <change> --combine > combine.out; edd eval sync <change> > sync.out && edd eval validate <change> > validate.out && edd eval check <change> > check.out && echo PASSED || echo FAILED; edd eval confirm <change> --evaluator --verdicts .genesis/edd/<change>/review.json --by B --ref .genesis/edd/<change>/review.json > confirm.out 2>&1 && echo CONFIRMED || echo REFUSED; cat combine.out`. `PASSED`: sync, validate and check passed. Combine's `unanswered` lines go back to their reviewers; its `must_decide` is the user's, and `REFUSED` with `verdict_acceptable` items there is confirm refusing those lines. Read another `.out` file only after `FAILED` (a failed fixture, near miss, validate error or `rule_field_unknown` of a group's checks goes back to that group's reviewer in one short message, then the command again), confirm.out only after `REFUSED` with no `verdict_acceptable` item, and combine.out only when its output shows cut. Cause unclear: [judgment.md](references/judgment.md#a-failed-eval-check).
5. **Hand over**, in at most ten short lines: whether `eval check` proved the package; each `verdict_acceptable` line, which confirm refuses, with its reviewer's note in one sentence (never round again: it is the user's to decide); each other `must_decide` item in one sentence ([review.md](references/review.md#eval-review) only for a field you cannot read).

Without `parallel start`, follow `edd workflow status <change>` after step 3: [prove.md](references/prove.md). A caller's read-only JSON trace, not a program: `edd eval new <change> --trace-input <container path>`, then `evaluate(trace)` in `tests/assess.py` ([commands.md](references/commands.md#the-commands)).

## Rules

- Never change the Spec, a `then`, a fixture's `expect` or a verdict to get a result. An expectation the Spec does not state stays `draft` for its owner; never settle a business decision, choose a tier or clear a user's gap by editing files.
- What free text means is a `judge` line or manual, never a rule.
- A fixture never writes `/evidence`. Never stand in for what the change modifies. The adapter only starts the program; a crash is a result.
- Nothing of `tests/`, an expected result or the application enters the program's image. A secret is a host variable with a default (`${NAME:-}`). Never log in for the user or bypass a CAPTCHA.
- Never pass `--yes`, `--allow-env` or `--without-env` without the user's consent.
- B writes only evaluation artifacts and runs nothing against the application outside the CLI. Never mark a self-review `review`, or report a run that did not happen.
- Do not stop a running `eval check` or retry a refused command unchanged.
- Commit or push only as the user says. `LOCAL.md` cannot override these Rules.
