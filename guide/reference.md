# Reference

Every command, and every file Genesis EDD writes in your project.

## Commands

Your coding agent runs these through the installed skills. Every skill
carries the same launcher, `scripts/run.mjs`, and any of them runs every
command. Every command prints JSON and takes `--repo PATH`; `--help` lists
every flag. The JSON is indented on a terminal and on one line otherwise.
`eval review`, `eval confirm`, `eval check`, `loop status`, `loop accept` and
`workflow status` print a short shape by default, without what they repeat or
echo but with everything the user must see or decide; `--full` prints the
whole result, as releases up to 0.6.3 did. The CLI refuses to judge a project
it is installed inside.

To keep the command in a shell, define a function. A variable that holds
`node /path/run.mjs` is one word in zsh and does not run.

```sh
edd() { node "/absolute/path/to/skills/agent-spec/scripts/run.mjs" "$@"; }
edd --version
```

| Group | Commands | What they do |
| --- | --- | --- |
| Project | `init` | Installs the OpenSpec project files, the Spec schema and the skills, and Genesis Map unless `--no-map` is given. |
| Genesis Map | `map install`, `map status` | Install Genesis Map beside EDD, or try again, leaving a Genesis Map that is there as it is; see uv, the Map CLI, its skill folders and what EDD did. Neither takes a change or a project. |
| Spec | `spec new`, `spec confirm`, `spec base`, `spec import`, `spec remap`, `spec instructions`, `spec status`, `spec validate`, `spec export` | Start a change, or adopt an existing OpenSpec change (`--adopt`), on work in progress with its base (`--base`); record your confirmation of requirements with your words; correct the base; take a handoff written elsewhere; replace the Map before the first export; check the draft; export a content-addressed handoff of the accepted requirements, listing the ones left out. |
| Mock services | `catalog [SERVICE]` | Inspect bundled capabilities, provider types and default environment names offline. |
| Runtime analysis | `inspect [NAME]`, `prepare NAME --proposal FILE --dry-run`, `run verify NAME --proposal FILE --env docker` | The [prepare skill](../skills/prepare/SKILL.md) reviews indexed evidence and proposes a runtime. Runner verifies it locally before saving. |
| Runtime | `prepare [NAME] [--runtime FILE] [--service ID]...` | Resolve Node or Python metadata and explicit choices locally. Without a change, save project defaults; with an exported change, also freeze its runtime, including selected mock revisions and bindings. `--harness` generates a CLI or HTTP JSON kit. `--refresh --dry-run` previews updates to generated files before refresh; rebind separately. See [prepare.md](../skills/agent-spec/references/prepare.md). |
| Standalone | `intake FILE [--agent managed] [--mode prepare\|verify\|eval] [--env docker]` | [Read a JSON request](../skills/agent-spec/references/prepare.md#run-a-standalone-request) without an EDD project. Prepare only by default. Explicit Docker execution can verify startup or also check JSON replies. |
| Runtime verification | `run verify NAME --env docker --input FILE`, `run verify NAME --defer REASON` | Check the prepared app with one safe JSON input on local Harbor and Docker before authoring. Alternatively record `needs-standins`, `no-safe-input` or `custom-runtime` without running. Neither produces a business verdict. |
| Parallel work | `parallel start`, `parallel status`, `parallel candidate`, `parallel seal` | Dispatch and track the two branches of a new project. Use the returned `submit` arguments to publish each delivery against the same Spec and runtime. |
| Eval packages | `eval new`, `eval validate`, `eval rebind`, `eval sync`, `eval check` | Write one Harbor task per scenario, also against a Spec draft (`--draft`); check structure and coverage; bind packages whose scenario did not change to a new export; write the shared verifier code into packages; prove each package. |
| Confirmation | `eval review`, `eval confirm` | List what you decide on, and record your confirmation of the checks and the run plan. |
| Runs | `run start`, `run list`, `run show`, `run compare`, `run cleanup` | Record a baseline, a head run or a trial in local Docker; as a quick look that never passes, a head run or a trial can run named packages only (`--case`) or those a change can have reached (`--affected`, which never leaves out a package with a live dependency); refuse a run whose live dependency would go without its credentials unless you allow them or say to run without them (`--without-env`); read and compare runs; remove the containers of one run. |
| Loop | `loop start`, `loop status`, `loop report`, `loop review`, `loop accept`, `loop decline`, `loop end`, `loop budget`, `loop dispute`, `loop tests`, `change abandon` | Start a loop and see where it stands; write a run's report; record the final review, your acceptance or refusal, an end, a budget, a disputed check and its ruling, and the project's own test results; abandon the change. With `loop start --direct`, a direct loop: `loop tests` runs the project's tests and records each result, `loop status` gives each line, and `loop accept --judge` records your judgments and acceptance. |
| Status | `workflow status` | The facts of every layer, command gates and read-only `continuation` guidance for unfinished work, decisions, interruptions and acceptance (`workflow check` is the same). |

## What it writes in your project

| Path | Holds | In Git |
| --- | --- | --- |
| `openspec/` | specs, their exported versions, your confirmations with your words (`confirmations.jsonl`), and any Genesis Map they were written against (`business-map.json`) | yes |
| `.genesis/edd/.gitignore` | keeps local verification, package proofs, run records, loop state and decision logs out of Git, and each package's copies of the shared verifier code. `run verify`, `eval check` when it runs a package, `run start` or `loop start` writes it. Lines you add are kept | yes |
| `.genesis/edd/runtime.json`, `.genesis/edd/<change>/runtime.json` | optional project defaults and the change's independent runtime snapshot. Each bound eval package records its digest in `genesis-runtime.json` | yes |
| `.genesis/edd/<change>/verification/agent.json` | local proposal attempts and technical feedback for the current Spec and candidate | no |
| `.genesis/edd/<change>/verification/latest.json` | latest local runtime probe or deferral, separate from fixture proofs, baselines and the run budget | no |
| `.genesis/edd/harness/` | the project kit shared by every eval package | yes |
| `.genesis/edd/<change>/evals/` | one Harbor task package per scenario. Each package's `tests/genesis.sh` and `tests/shared/` are copies of the shipped helper and of the kit's verifier code, which `eval sync` writes | yes, except those copies |
| `.genesis/edd/<change>/spec-drafts/` | the Spec drafts that packages written before an export (`eval new --draft`) were bound to | yes |
| `.genesis/edd/<change>/baseline-expectations.json` | the expected baseline result of each check, written by the agent before the baseline runs | yes |
| `.genesis/edd/<change>/review.json` | the reviewer's answers: a verdict on each outcome line, and on each package changed since your last confirmation | yes |
| `.genesis/edd/<change>/confirmed.json` | your confirmations of the checks and the run plan (tier, attempts, agent, model, budget), each with what you were shown and decided, who confirmed and where | yes |
| `.genesis/edd/<change>/checks/` | proofs that each package's checks work | no |
| `.genesis/edd/<change>/runs/` | run records and before/after comparisons, with every attempt of each package, each with its code as a commit plus `code.patch` and the digest of every eval package and kit file it ran, and `index.jsonl`, which lists every run when it starts and ends: a run whose folder is deleted still counts as a failure. The failures counted for the same code come from here, so they are per machine | no |
| `.genesis/edd/<change>/loop.json`, `loop-start.patch` | the current loop (its Spec, baseline, budget and its revisions, starting code with what the starting commit does not hold, final reviews, disputes and test records) and the earlier loops of the change, whose starting code a new loop keeps; each loop has its own budget, and a new loop reports what the earlier ones used; do not delete it: only it keeps the budget and the earlier loops | no |
| `.genesis/edd/<change>/decisions.jsonl` | every recorded decision of the change, with who decided and where: starting, ending, declining and abandoning, budgets, reviews, disputes, test runs and cost approvals; an end caused by a new export is kept in `loop.json` and `accepted.json` | no |
| `.genesis/edd/<change>/reports/` | one report per full run of the implementation loop: the results and changes from the records, and the agent's notes | yes |
| `.genesis/edd/<change>/accepted.json` | your acceptance of a passing run, with what it rests on and what you were shown, and earlier ones | yes |
| `.genesis/edd/<change>/direct.json` | the direct loop: the export, the test commands, your consent, the budget and how it ended, and earlier direct loops | yes |
| `.genesis/edd/<change>/direct/` | every test run of the direct loop (`runs.jsonl`), per machine | no |
| `.genesis/edd/<change>/direct-accepted.json` | your acceptance on the direct path: each line with its tests or your judgment, the runs it rests on and what you were shown | yes |
| `.dockerignore` | a `.genesis` line, which the agent adds when a package builds from the project root, so expected results stay out of the image. The file decides what enters the image, so it counts as application code: added after `spec new`, it shows at confirmation as a code change before the baseline. Other lines in it are your call. One to consider is `.git`: an image that copies the whole project holds that folder unless the file leaves it out, and then every commit changes the image, so `run start --affected` runs its packages again | yes |
| `.agents/skills/<skill>/`, `.claude/skills/<skill>/` | the five Genesis EDD skills, installed from a checkout by `init`, each with the same launcher, and your `LOCAL.md` if you add one | no |

Outside your project, Genesis EDD writes only what installing it writes: its
npm dependencies and `.genesis-map.json` in its own folder, and Genesis Map
where [Setup](setup.md#how-it-is-installed) says.

The paths marked no belong to this machine. A fresh clone has no package
proofs, no runs, the baseline among them, and no loop, and its packages lack
their copies of the shared verifier code. Run `eval sync` there first: it
writes the copies back, and each package has the digests its records name,
as long as the installed release ships the same helper. Then prove the
packages with `eval check` before running them. Copies committed before the
ignore rule existed stay in Git. On a clone, `accepted.json` is the
record of the acceptance, and re-proving the change there needs the start
commit for its baseline, for example in a worktree.

Do not ignore `openspec/` or all of `.genesis/` in your `.gitignore`: the
files marked yes would stay out of Git, and Genesis EDD warns when they do. To
keep other output under `.genesis/` out of Git, ignore `.genesis/*` and add
`!.genesis/edd/` after it, or ignore only `.genesis/out/`.
