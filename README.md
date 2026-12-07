# Genesis EDD: an open-source framework for eval-driven development of software products

Genesis EDD is a **spec-driven development** plugin for Claude Code and Codex.
Use OpenSpec to describe the scenarios a feature should handle. Your coding agent
turns those scenarios into runnable acceptance tests before it changes the code.
On an existing project, run the same tests before and after the change to see
what it fixed and which behaviors still pass. For a small, deterministic change,
the direct path skips the eval packages: the CLI runs your project's own tests
and you accept the result.

## A failed report still sent a success notification

Reportbot told the team their report was submitted even when the reporting
service rejected it. The fix had to stop that message and keep the notification
people expected after a successful submission. Here's what the two evals showed.

| What the team should see | Before the fix | After the fix |
| --- | --- | --- |
| Submission rejected (HTTP 503) → no success notification | Fail · 1 sent | Pass · 0 sent |
| Submission accepted (HTTP 201) → one success notification | Pass · 1 sent | Pass · 1 sent |

The check reads the service’s record of submissions and notifications. If the bot
never submits the report, zero notifications alone would look correct. Genesis
records that case as `unknown`. The example includes the two evals, seven fixtures
with known answers, and the results of running them locally with Docker and Harbor.
[See the worked example and recorded run](skills/write-eval/examples/reportbot/README.md#what-ran).

## Quick start

### Install

You'll need **Node.js 22.20.0 or later**. Choose the plugin for your coding agent.

**Claude Code** — enter these in a Claude Code session, then start a new session.

```text
/plugin marketplace add GenesisAgentInfra/genesis-edd
/plugin install genesis-edd@genesis-edd
```

From a shell, the equivalent Claude Code commands are
`claude plugin marketplace add GenesisAgentInfra/genesis-edd` and
`claude plugin install genesis-edd@genesis-edd`.

**Codex** — run these in your terminal, then open a new Codex session.

```sh
codex plugin marketplace add GenesisAgentInfra/genesis-edd
codex plugin add genesis-edd@genesis-edd
```

On first use the plugin installs its pinned npm dependencies. Codex may ask for
permission to write them into the plugin directory.

Installing Genesis EDD also installs
[Genesis Map](https://github.com/GenesisAgentInfra/genesis), a separate tool
that maps the business flows of a project, and your agent tells you when it
has. On first use, right after the npm dependencies, the plugin runs two
commands, once:

```sh
uv tool install --python 3.12 "git+https://github.com/GenesisAgentInfra/genesis@f298bd596f9e9474a573ca25c04fe565476dd59b#subdirectory=packages/genesis_ci"
"$(uv tool dir --bin)/genesis" agent install --agent claude   # codex for Codex, both when it cannot tell
```

- **What it needs:** [uv](https://docs.astral.sh/uv/getting-started/installation/),
  Git and network access. The first command fetches Genesis Map at the commit
  this release pins, its dependencies and, when it is missing, Python 3.12.
  The Genesis Map skill starts its CLI with `python3`, so some Python 3 has
  to be on your `PATH` to use it.
- **Where it writes:** uv's tool, Python and cache directories, and the skill
  folder `~/.claude/skills/genesis` (Claude Code) or `~/.agents/skills/genesis`
  (Codex). EDD starts the two commands itself. Where your agent's sandbox
  blocks the network or those folders, they fail, nothing asks you, and your
  agent tells you once, with the two commands to run by hand.
- **What is already there stays:** a `genesis` command uv already has is
  neither reinstalled nor upgraded, whatever its version, which the result
  names; the skill is then installed with that CLI. A program of that name
  that is not Genesis Map is left alone. The skill is installed only where
  there is none: a skill folder that differs from what that CLI installs, or
  that you edited, is left as it is and reported. One thing can be removed:
  when Genesis Map installs its skill, it removes an unedited skill folder of
  the skill's earlier name, `genesis-review`, beside it, and the result says
  so.
- **A failure does not affect EDD:** without uv, without a network or when a
  command fails, every EDD command works as before. Your agent tells you once
  what happened, with the two commands to run by hand. Genesis Map stays
  optional either way. So that your first command is not kept waiting, this
  install gets 75 seconds: a slower one is stopped and reported as failed,
  and one that is cut off is reported as interrupted. Neither is tried again
  by itself.
- **To skip it:** set `GENESIS_EDD_SKIP_MAP=1` in the environment your agent
  runs in. When you install from a checkout ([Setup options](#genesis-map)),
  `init --no-map` does the same. A skip is recorded like any other attempt:
  taking the variable away later does not install Genesis Map, `map install`
  does.
- **To retry or look:** ask your agent to run `map install`, which gives uv
  up to five minutes, or `map status`.
- **To uninstall:** `uv tool uninstall genesis-ci`, then remove the skill
  folder (`rm -r ~/.claude/skills/genesis` or `rm -r ~/.agents/skills/genesis`).
  The result of `map install` lists these commands for what EDD installed. The
  install is tried once per installed copy of EDD, and a plugin update is a
  new copy: keep `GENESIS_EDD_SKIP_MAP=1` set if you want it to stay away.

### Use

Open your project in Claude Code or Codex. Give it one behavior you want to
change and one you want to preserve. For a project like Reportbot, you could ask the following.

```text
When a report submission fails, nobody should get a success notification.
When it succeeds, the team should still get exactly one. Write the spec
and acceptance scenarios for these two cases before changing the code.
```

The agent creates an OpenSpec change under `openspec/changes/`. Before it
exports the spec, it sends one message: the rules it inferred that would
change the result, each with its source and a recommended answer, the
scenarios it plans, and the path it recommends, direct or eval, with why.
Confirm or change them in one answer; the CLI records your words
(`spec confirm`). Settle any open questions. You can do this part with just
the plugin.
To select the skill explicitly, use `/genesis-edd:agent-spec` in Claude Code
(`/agent-spec` for a checkout install), or type `$` in Codex and choose `agent-spec`.

On the direct path, the agent then implements the change, the CLI runs the
project tests named in the plan, and you accept or decline
([Two paths](#two-paths)). It needs a Git repository and nothing else.

To run the evals, start **Docker** and install **[Harbor](https://docs.harborframework.com)**
with `uv tool install harbor==0.27.0`. For the implementation loop, work in a Git repository.
Continue in the same session.

```text
Write the evals for the agreed spec and check them against known outcomes.
Run them on the current code to record a baseline. Then implement the fix
and run the same evals again. Stop after five runs and show me what changed.
```

A reviewer in a fresh context writes counterexamples the checks must reject.
Before the implementation loop starts, the agent shows you what Genesis EDD
lists for your decision: each outcome line with its checks and the reviewer's
verdict, the expected results before the change, the tier and why, the number
of attempts and the budget. Your confirmation is recorded with your name and
where you gave it. Read the before-and-after results in
`.genesis/edd/<change>/reports/`. During this evaluation-driven development
(EDD) loop, the spec, checks, baseline and confirmed plan stay fixed. If one
of them changes, the loop ends, says why and hands back to your coding agent,
which chooses how to go on. You decide whether to accept the change.

## How it works

| Skill | What it gives you |
| --- | --- |
| [agent-spec](skills/agent-spec/SKILL.md) | An OpenSpec feature spec with the source of each requirement, acceptance scenarios and a validated export. |
| [write-eval](skills/write-eval/SKILL.md) | One Harbor task per scenario, sealed from the network unless it declares a live dependency. The tasks share a project harness. Each verifier is checked by a probe in which nothing happens; in the full tier, a check that asserts absence, or belongs to a package with a live dependency, is also checked with the scenario run and its evidence missing. A reviewer writes counterexamples the checks must reject. |
| [run-eval](skills/run-eval/SKILL.md) | Start a configured trial with `run start NAME --trial --result` to receive its check outcomes, evidence, Harbor rewards and result paths in one call. Your confirmation of the checks and the run plan, a baseline, trial runs, and a check-by-check comparison with the changed code. A pass outside a loop is a comparison, never an acceptance. The record distinguishes a failed expectation from an eval that could not run. A package with a live dependency, such as a model call, runs the number of attempts you confirm, and a check passes only when every attempt passes. |
| [loop-and-implement](skills/loop-and-implement/SKILL.md) | An implementation, or a verdict on code already written, with a report for each full run and a recorded final review. A failure on the same code always counts, the budget stops the loop, and with more than one attempt only a passing final run can be accepted. A stop holds, except a stop on budget, which more budget from you lifts. A new loop needs your go-ahead. On the direct path, an implementation checked by your project's own tests, which the CLI runs and records line by line. |

When the caller already supplies a trusted, read-only JSON trace,
`eval new <change> --trace-input <absolute-container-path>` creates the
verifier entry point and result writers. Implement the Spec checks in
`tests/assess.py`. See [Write the first package](skills/write-eval/SKILL.md#write-the-first-package).

Each skill does its own part and works on its own; your coding agent chooses
the order. Every command reports facts: what each part of the change holds,
what is missing, in which layer and whose decision it is, and the actions
allowed now. `workflow status` shows all of it at once.

The loop records the Git revision and local changes for each run. You control
commits and acceptance. Genesis uses your coding agent for reasoning and does
not require a separate Genesis service or model key.

## Two paths

After the export, the change goes one of two ways. The agent recommends one
in its closing message and says why; you choose.

| | Direct path | Eval path |
| --- | --- | --- |
| Steps | Spec, implementation, your project's own tests run by the CLI, your acceptance | Spec, eval packages, your confirmation of the checks, a baseline, the loop, a final review, your acceptance |
| Needs | Git and a test command that writes a JUnit XML report | Docker and Harbor |
| Each outcome line holds by | a test the CLI ran that passes on the accepted code and failed before it, or your judgment | the checks of its eval package, proved before they count |
| Fits | Deterministic code a reviewer can read: rules, formats, error handling | Behavior that depends on an outside environment, programs that call a model, long-lived code many people change, a reviewer who does not read code |

On the direct path ([direct.md](skills/loop-and-implement/references/direct.md)),
`loop start --direct` records your consent with the commands that run the
tests and a budget of test runs. The CLI runs the tests itself and records
each test's result on the exact code; only those runs count. A failure on
the same code is never cancelled by a later pass. A line whose test never
failed, or that has no test, is yours to judge at acceptance, which takes
one answer: your judgments and your acceptance together. The tests run on
your machine, as you, in your project, with no container or network
isolation and only `PATH`, `HOME`, `LANG`, `LC_ALL`, `TMPDIR` and the
variables you allow. A direct acceptance is not an eval run, and its record
says so.

### Work already in progress

Genesis EDD can start on a branch that already holds work. When `spec new`
finds commits off the default branch or uncommitted changes, it records the
base the change counts from, by default where your branch leaves the
default branch, and says it in one line; `spec base` corrects it with your
word. The agent reads the branch, its tests and documents, writes what is
already implemented, partial or missing into `impact.md`, asks one question
for the implemented behavior your tests cover and one by one only about the
rest. What it reads in the code is evidence, never a requirement, until you
confirm it.

## A small change, start to finish

One change to an existing project in the light tier
([Two tiers](#two-tiers) says which changes take it) has these steps. Each
row names the commands and where the detail is. The rows are in the order
in which each step finds what it needs. The path between them is your
coding agent's, and `workflow status` lists the actions allowed at any
point.

| Step | Commands | Detail |
| --- | --- | --- |
| `.dockerignore` gets its `.genesis` line before `spec new` when the packages will build from the project root. `spec new` warns when the line is missing; added later, it shows at confirmation as a code change before the baseline | an edit to `.dockerignore` | [readiness.md](skills/write-eval/references/readiness.md#new-project), "New project"; [harbor.md](skills/write-eval/references/harbor.md#the-environment), "The environment" |
| The Spec: the change is started and written. Before the export, the user confirms or changes the rules the agent inferred that would change the result, sees the planned scenarios and chooses the eval path; then the change is exported, and the user sees what the export holds | `spec new`, `spec validate`, `spec confirm`, `spec export` | [agent-spec](skills/agent-spec/SKILL.md); [spec-format.md](skills/agent-spec/references/spec-format.md) |
| The packages: one per scenario, on the project kit that holds the adapter, the environment and the shared verifier code | `eval new`, `eval sync`, `eval validate` | [write-eval](skills/write-eval/SKILL.md); [task-package.md](skills/write-eval/references/task-package.md), [harbor.md](skills/write-eval/references/harbor.md), [verifier.md](skills/write-eval/references/verifier.md) |
| The probes: each package runs with an agent that does nothing, and every gating check other than a code test has to come out `unknown` | `eval check` | [Prove and review the package](skills/write-eval/references/prove.md) |
| The baseline: the expected result of each check is written to `baseline-expectations.json`, then the packages run on the code before the change. The adapter runs here for the first time | `run start --baseline --expect FILE` | [run-eval](skills/run-eval/SKILL.md#the-baseline), "The baseline"; [runs.md](skills/run-eval/references/runs.md#baseline-expectations), "Baseline expectations" and "Run records" |
| Counterexamples, only for the lines the baseline does not prove: a line whose checks failed there as expected is, as a rule, proved by that failure. A reviewer in a fresh context writes them without reading the verifier, and `eval check` proves them | `eval review` (`reviewer_brief`), `eval check` | [review.md](skills/write-eval/references/review.md#which-lines-need-a-counterexample), "Who reviews" and "Which lines need a counterexample" |
| The verdicts: the reviewer then reads the verifier and answers for every line in `review.json` | `eval review` (`questions`; `eval review --template FILE` writes `review_template`) | [review.md](skills/write-eval/references/review.md#verdicts), "Verdicts" and "review.json" |
| The user's confirmation of the checks and the run plan, after seeing the `must_show` of `eval review`. The same question asks whether implementing starts right after; with `--start-loop` that answer is the consent a loop needs, recorded as its own decision, and an unclear answer counts only for the confirmation | `eval review`, `eval confirm` | [run-eval](skills/run-eval/SKILL.md#confirming-the-checks), "Confirming the checks" |
| The loop: the code changes, and each full run compares it with the baseline until one passes. `run start --affected` is a quicker look at the packages a change can have reached, and never passes; a package with a live dependency runs every time, so it leaves out only packages without one | `loop start`, `run start`, `loop status` | [loop-and-implement](skills/loop-and-implement/SKILL.md#the-main-path), "The main path"; [loop.md](skills/loop-and-implement/references/loop.md#starting-a-loop), "Starting a loop" and "Runs of a loop" |
| The final review of the passing run's code, which acceptance needs | `loop status` (`review`), `loop review` | [review-and-accept.md](skills/loop-and-implement/references/review-and-accept.md#final-review), "Final review" |
| Acceptance: the user sees the `must_show` of `loop status` and accepts the run | `loop accept` | [review-and-accept.md](skills/loop-and-implement/references/review-and-accept.md#acceptance), "Acceptance" |
| Two commits, when the user wants them: the accepted code, then the records of the change. The result of `loop accept` lists the files of each (`uncommitted_code`, `uncommitted_records`) | `git add`, `git commit` | [review-and-accept.md](skills/loop-and-implement/references/review-and-accept.md#acceptance), "Acceptance"; [What it writes in your project](#what-it-writes-in-your-project) |

A new project and the full tier differ in what proves the checks: see
[Two tiers](#two-tiers) and [New project](skills/write-eval/references/readiness.md#new-project) in write-eval.

## Your decisions

Genesis EDD refuses to go on without your decision at these points, and
records who decided and where you said so (`--by`, `--ref`):

- confirming the rules the agent inferred, with your own words
  (`spec confirm --quote`). "I don't know" confirms nothing; "you decide" is
  recorded as the agent's choice, authorised by you, and shown that way. A
  confirmed rule whose text changes afterwards needs your confirmation again;
- the base a change on work in progress counts from, when you choose it
  (`spec new --base`, `spec base`);
- the direct path: starting it with its test commands and budget, more
  budget, your judgment of the lines no test decides, accepting or declining
  (`loop start --direct`, `loop budget --direct`, `loop accept --judge`,
  `loop decline`);
- confirming the checks and the run plan: the tier, the number of attempts,
  the model and the budget, and whether a judge check, which runs your
  project's own judging program, decides its line or only informs
  (`eval confirm`, `--judge-gating`), and whether a check the reviewer found
  weaker or stronger than its line is good enough (`--accept-verdict`);
- paying for a run that calls a model before any confirmation
  (`run start --approved-by`);
- starting a loop, which your confirmation can include (`--start-loop`), and
  a budget above the confirmed one (`loop start`, `loop budget`);
- ruling on a check the agent disputes during a loop (`loop dispute`);
- accepting a passing run, declining it, or abandoning the change
  (`loop accept`, `loop decline`, `change abandon`).

Host environment variables reach an eval only when you agree
(`--yes` or `--allow-env NAME`). A variable you have not allowed is left out:
a package that declares it with a default (`${NAME:-default}` in `task.toml`)
then runs with the default, so proving the checks needs no key, and a
package that declares it without one is refused before anything runs, with
both ways on named. A variable you allowed that has no default and is not
set in your shell is refused the same way. A variable that a package's own
Compose file takes from your environment counts as declared too, and is left
out the same way until you allow it. A package that asks for a variable
Harbor and Docker need themselves, such as `PATH`, is refused until you
allow that one. That is how a model's key reaches a package that calls
the model: the package declares the variable, and you allow it for the runs
that should make the call
([harbor.md](skills/write-eval/references/harbor.md#host-variables)). Only
the names are recorded. A command the CLI suggests never carries your
permission; it names the variables the packages declare. A `.env.local` in
your project passes none either: the CLI starts Harbor, which would load
that file, in a folder of its own for each call. After a loop ends without
your acceptance,
runs of the changed code are refused until you agree to a new loop or abandon
the change.

## Two tiers

Genesis EDD puts each change in one of two tiers, worked out from the eval
packages and the run records, and says why. Your coding agent does not choose
it. You can move any change to the full tier; a change that does not qualify
for the light tier cannot be confirmed in it.

| | Light tier | Full tier |
| --- | --- | --- |
| Fits | Code with fixed results: rules, amounts, permissions, helpers, or an agent app's logic tested against a scripted model | Prompts, model settings, and anything whose result depends on a model's reply |
| Needs | No live dependency, no model in the harness, every package sealed from the network, an adapter that imports no model SDK or HTTP client, and no run on this machine where the same package varied, called a model or was lost | Every package sealed or declaring its live dependency, a rule of both tiers |
| Runs | Each check once. A baseline that runs shows each line the change fixes failing before the change, and one confirmation can also start the loop | Packages with a live dependency run the number of attempts you confirm, and only a passing final run can be accepted |
| Proves the checks with | A probe in which nothing happens, the real failure before the change, and a reviewer's counterexample where that failure is missing | A probe in which nothing happens and a reviewer's counterexample for every outcome line; author fixtures are optional, except that a check that something did not happen, and every check of a package with a live dependency, needs one where the scenario ran and its evidence is missing |
| Acceptance shows | Sealed runs with no model calls, each check run once: code with fixed results holds in these scenarios | What the attempts of each check rule out, by a fixed formula |

A light change tests the code around a model, not the model's answers. If a
light run calls a model or a check passes and fails on the same code, the
loop ends, and the change goes on in the full tier or with that source of
variation replaced by a fixed stand-in.

A program reaches a live dependency only from a package that is not sealed,
and declaring the dependency opens nothing by itself: the package's own
files open its network. While a package that is not sealed runs, it can
reach any host your machine can reach, not only the dependency, and Genesis
EDD neither limits nor records the hosts it calls. The run plan you confirm
names every package whose files read as not sealed, with what leaves it
open, and says so (`open_network`).

## Setup options

### Docker and Harbor

You can write specs and task packages before setting up Docker. Checking the
verifiers (`eval check`), running evals and iterating on the results require
a running Docker daemon and Harbor. You can also run Harbor through `uvx` by setting
this environment variable in the shell where you launch your agent.

```sh
export GENESIS_EDD_HARBOR='["uvx","--from","harbor==0.27.0","harbor"]'
```

Harbor needs the Docker Compose plugin (`docker compose`). Genesis EDD is
checked with Harbor 0.27.0. Proving a package or running it adds a few seconds
per package to what the program itself takes, once its image is built. The
first build of an image, a slow program or a model call takes longer.
Packages run at the same time, up to the number of CPUs Docker reports
and at most 4; `--jobs N` on `run start` and `eval check` sets the number, and
`--jobs 1` runs them one after another. A failing check counts whatever else
was running, so use `--jobs 1` when a result could depend on how busy the
machine is. A package with a live dependency runs alone unless you pass
`--jobs`. Before a run starts, the CLI builds each package's image and records
its build identity: the images and the host files the package mounts. During a
change, `run start --affected` runs only the packages the change can have
reached, judged by that identity, and lists the packages not run. Such a run
never passes, and acceptance still needs a full run. A package with a live
dependency is affected every time, because what the dependency answers is
part of no build: when every package calls a model, `--affected` runs
nothing and says so, and `--case` is how to run fewer. Every full run checks
that choice against its own results (the selection check). Each run records
its time, and the cost and tokens your agent adapter reports, so the loop can
tell whether the agreed budget fits. Genesis EDD counts and prices nothing
itself: the adapter passes on the figures your program gives
([harbor.md](skills/write-eval/references/harbor.md#the-adapter)). Before the first run that calls a live
dependency, the estimate you confirm rests on the proofs, which never call
it, and says that it leaves the dependency's time out. A run shows a cost
only when the adapter reports one, and the estimate never holds one. A budget counts full runs and the minutes
runs spend in Docker, plus an optional cost cap when a package calls a model;
time spent waiting for you does not count.

### Genesis Map

[Genesis Map](https://github.com/GenesisAgentInfra/genesis) is installed
alongside Genesis EDD ([Install](#install)) and stays optional: the four EDD
skills work on their own, and no EDD command needs a map. To use one, map
your project before writing the spec. EDD saves a copy of the map with the
spec so a final change review can use the same business flows. A map from a
Genesis change review covers only the flows that review analyzed; the loop
status, a final review from it and the acceptance record say so.

`map status` shows uv, the Map CLI and its version, each skill folder and
what EDD did. `map install [--agent claude|codex|both|none]` installs Genesis
Map or tries again, and prints what it wrote. EDD installs the commit it
pins and never upgrades a Genesis Map that is already there: to update or
remove it, follow the
[Genesis Map instructions](https://github.com/GenesisAgentInfra/genesis/blob/main/docs/install.md#update).
`workflow status` reports what it finds of Genesis Map under `machine.map`
and never as a gap.

Map coverage, source information and reviews based on a committed map require
Genesis Map commit `9c0c914` or later. EDD accepts older maps with coverage
marked `unknown` and freshness marked `unverified`. If `genesis map prepare`
rejects `--entries-from`, follow the
[Genesis Map update instructions](https://github.com/GenesisAgentInfra/genesis/blob/main/docs/install.md#update).

<details>
<summary>Install into one project from a checkout</summary>

Use this for a coding agent without plugin support that reads skills from
`.agents/skills/` or `.claude/skills/`, or to pin a version per project. Do not
also install the plugin: the agent would see each skill twice.

You can ask your agent:

```text
Install Genesis EDD in this project from https://github.com/GenesisAgentInfra/genesis-edd.
Follow "Install into one project from a checkout" in its README.
```

Steps for the agent, or by hand. Keep the target project's absolute path.
Clone into a tools folder outside the project, or reuse an existing checkout;
the CLI refuses to judge a project that holds it:

```bash
git clone https://github.com/GenesisAgentInfra/genesis-edd.git
cd genesis-edd
npm ci --ignore-scripts
node bin/genesis-edd.js init --repo /absolute/path/to/your-project --mode existing --agent codex
```

- `--mode new` for a project without application code, `--mode existing` for
  an existing codebase.
- `--agent codex` writes `.agents/skills/`, `--agent claude` writes
  `.claude/skills/`, `--agent both` writes both.
- `init` also installs Genesis Map for the same agents, once per checkout, as
  described under [Install](#install); its result says what it did under
  `map_tool`. `--no-map` skips it.

Check the install from the project:

```bash
node .agents/skills/agent-spec/scripts/run.mjs --version
```

Use `.claude/skills/...` for Claude Code. Keep the checkout where it is: the
installed skills run its CLI. Copying only the skill folders does not work.

To add your project's own instructions to a skill, write a `LOCAL.md` in its
installed folder. The skill reads it beside its own instructions, and `init`
never creates, changes or deletes it. It can add instructions; it cannot
override the skill's Rules. Like the rest of the folder, it stays out of Git
unless you change that folder's `.gitignore`.

`init` also creates `openspec/`. Each skill folder it installs holds a
`.gitignore` that keeps the folder out of Git, because it points at this
machine's checkout: everyone who clones the project runs `init` from their own
checkout. A `.gitignore` does not untrack files already committed; if an
earlier install's skill folders are in Git, `init` names them and the
`git rm -r --cached` command that takes them out.

</details>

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
| Eval packages | `eval new`, `eval validate`, `eval rebind`, `eval sync`, `eval check` | Write one Harbor task per scenario, also against a Spec draft (`--draft`); check structure and coverage; bind packages whose scenario did not change to a new export; write the shared verifier code into packages; prove each package. |
| Confirmation | `eval review`, `eval confirm` | List what you decide on, and record your confirmation of the checks and the run plan. |
| Runs | `run start`, `run list`, `run show`, `run compare`, `run cleanup` | Record a baseline, a head run or a trial in local Docker; as a quick look that never passes, a head run or a trial can run named packages only (`--case`) or those a change can have reached (`--affected`, which never leaves out a package with a live dependency); read and compare runs; remove the containers of one run. |
| Loop | `loop start`, `loop status`, `loop report`, `loop review`, `loop accept`, `loop decline`, `loop end`, `loop budget`, `loop dispute`, `loop tests`, `change abandon` | Start a loop and see where it stands; write a run's report; record the final review, your acceptance or refusal, an end, a budget, a disputed check and its ruling, and the project's own test results; abandon the change. With `loop start --direct`, a direct loop: `loop tests` runs the project's tests and records each result, `loop status` gives each line, and `loop accept --judge` records your judgments and acceptance. |
| Status | `workflow status` | The facts of every layer of the change, every gap and every action allowed now (`workflow check` is the same). |

## What it writes in your project

| Path | Holds | In Git |
| --- | --- | --- |
| `openspec/` | specs, their exported versions, your confirmations with your words (`confirmations.jsonl`), and any Genesis Map they were written against (`business-map.json`) | yes |
| `.genesis/edd/.gitignore` | keeps the package proofs, run records, loop state and decision log below out of Git, and each package's copies of the shared verifier code. The first `eval check` that runs a package, `run start` or `loop start` writes it, so it is not there right after `eval new`. Lines you add are kept | yes |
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
| `.agents/skills/<skill>/`, `.claude/skills/<skill>/` | the four Genesis EDD skills, installed from a checkout by `init`, each with the same launcher, and your `LOCAL.md` if you add one | no |

Outside your project, Genesis EDD writes only what installing it writes: its
npm dependencies and `.genesis-map.json` in its own folder, and Genesis Map
where [Install](#install) says.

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

## Update

- **Claude Code:** run `/plugin marketplace update genesis-edd`, then start a
  new session. To update automatically, open `/plugin`, choose
  **Marketplaces**, select `genesis-edd` and enable auto-update. A plugin
  update arrives with a new plugin version.
- **Codex:** run `codex plugin marketplace upgrade genesis-edd`, then start a
  new session.
- **Checkout:** run `git pull` and `npm ci --ignore-scripts`, then run `init`
  again for each project. A shipped skill file you edited is left as it is
  and listed under `conflicts`, and a `LOCAL.md` is never touched; the
  launchers and their `runtime.json` are written again every time. Read its
  `warnings`: it names skill folders an earlier install committed.
- **Eval packages:** version 0.2.0 writes checks.json 1.1, which earlier
  versions of Genesis EDD reject, so update every checkout and plugin that
  works on a project. Packages in 1.0 keep working with a warning, but a loop
  does not start on them until they are upgraded. Version 0.2.0 also no
  longer restarts a loop or raises its budget in place: a loop that ends
  hands back to your coding agent, and `loop start` begins a new one, with
  the budget you give it.
- **Tiers and budgets:** version 0.3.0 writes records that earlier versions
  refuse: confirmations with a tier and a budget in run minutes, and
  light-tier packages without fixtures. Update every checkout and plugin
  that works on a project together. The rule that a package must be sealed
  or declare a live dependency applies to the full tier too: a package with
  only a Dockerfile and the `public` network that earlier versions of
  `eval new` wrote is refused at the next confirmation until it is sealed or
  declares one, while confirmations recorded before only warn. Budgets count
  run minutes, the time runs spend in Docker, instead of the minutes since
  the loop started; loops confirmed before keep their minutes. To record a
  baseline on a loop's starting code, `run start --baseline --at-start`
  rebuilds that code in a temporary folder, so you no longer set your
  changes aside by hand.
- **Decisions and status:** version 0.3.0 also records your decisions
  instead of assuming them, and reports facts instead of one next step.
  `loop start` needs your recorded consent (`--by`, `--ref`) unless your
  confirmation included `--start-loop`; a run that calls a model before any
  confirmation needs your approval (`--approved-by`, `--ref`); and
  `loop accept` needs a final review recorded with `loop review`, where it
  used to read the report's Review section. Results no longer carry `next`
  or a skill `route`: each gap names its layer and owner, and
  `workflow status` replaces the stage-by-stage `workflow check`, which now
  returns the same status. Every run is listed in `runs/index.jsonl`, and one
  whose folder is deleted counts as a failure. A loop that ended without your
  acceptance locks the change until you agree to a new loop or abandon the
  change, and a stuck loop only warns unless your confirmation asked it to
  stop.
- **Faster runs:** version 0.4.0 runs several packages at the same time by
  default: as many as Docker has CPUs, at most 4. `--jobs 1` on `run start`
  and `eval check` gives the earlier one-at-a-time behavior; use it when a
  result could depend on how busy the machine is, because a check that fails
  counts whatever else was running. Containers are now stopped without a
  wait when a trial ends, which saves about 10 seconds per package. A service
  that has to shut down cleanly sets its own `stop_grace_period`, and Genesis
  EDD leaves it alone. No package file changes, and earlier records stay
  valid.
- **Smaller commits:** version 0.5.0 keeps each package's `tests/genesis.sh`
  and `tests/shared/` out of Git, because they are copies of the shipped
  helper and of the kit's verifier code. The next `eval check` or `run start`
  adds the two lines to an existing `.genesis/edd/.gitignore`. Copies you
  committed before stay in Git until you remove them with
  `git rm -r --cached`. On a fresh clone, run `eval sync` before `eval check`
  to write the copies back. `loop accept` and `loop status` now list the
  files still to commit in two groups, code and records, so you can commit
  them apart. Earlier records stay valid.
- **Build identity and runs of the affected packages:** version 0.6.0 builds
  every package's images before a run (`docker build -q`, each distinct build
  once) and records their image IDs, with a digest of the project files the
  environment mounts, as the package's build identity. The builds count in
  the run's minutes, and Harbor's own build then reuses the layers.
  `run start --affected` runs only the packages whose build identity does
  not decide or that no earlier run holds complete results for under it, and
  names that earlier run for each package it leaves out. It is a partial run, so it never passes and is
  no iteration; acceptance still needs a full run. Every full run compares
  its results with what such a run would have left out, and a difference
  switches `--affected` off for that loop. A host variable that `task.toml`
  asks for in an inline or dotted `env` table now needs the same permission
  as one under an `env` header, and a trial of some packages no longer
  records `trial_gating_passed`. No package file changes; earlier records
  stay valid, and a run recorded before has no build identity, so it is
  never the earlier run a package is left out for.
- **Clearer reasons and counts:** version 0.6.1 says why `run start
  --affected` runs a package: `build_changed`, with the earlier run it was
  compared with, where 0.6.0 said `no_reference` for both cases. Removing
  Docker images or the build cache (`docker image prune`, for example) gives
  the next build of unchanged files a new image ID, so those packages run
  again until a run holds their results; the result says so when the code is
  the same. Usage gives full and partial runs apart, a run made in a loop
  you already accepted warns that it counts in that loop's budget, and
  `loop status` no longer lists an earlier failure on the same build for a
  check the latest full run failed itself. No package file changes, and
  earlier records stay valid.
- **Build identity on BuildKit, and stricter reading:** version 0.6.2 makes
  the build identity work with BuildKit, where 0.6.0 and 0.6.1 got another
  image ID on every build and so ran every package every time. Each build is
  now made twice, and one that gives two IDs is reported (`build_varies`).
  The identity reads only a package's own `environment/docker-compose.yaml`,
  as Harbor does, and no longer decides for a package with a service behind
  `profiles` or a verifier that runs in an environment of its own. Harbor
  now starts in the folder of each call instead of your working directory,
  so a `.env.local` there no longer hands it host variables you did not
  allow; if `GENESIS_EDD_HARBOR` finds Harbor by the working directory (`uv
  run harbor` inside a project), name it absolutely. `eval validate` also
  reports a `.dockerignore` whose later `!` line, or a Dockerfile's own
  ignore file, lets `.genesis` into an image. A build identity recorded
  before can differ from the one recorded now, so the first run after the
  update may run every package. No package file changes.
- **Host variables and live dependencies:** version 0.6.3 withholds every
  host variable you did not allow and starts Harbor so that it never stops to
  ask, so `eval check` no longer needs a key that its proofs never use. A
  variable declared with a default (`${NAME:-}`) takes it when withheld; one
  without a default is refused before anything starts, with the variables
  named. A host variable a package's Compose files name now counts as
  declared too, like one in `task.toml`: before, Compose filled it from your
  environment without your consent. Harbor is started without
  `COMPOSE_ENV_FILES` unless you allow it, and a package that declares a
  variable Docker itself runs with (`PATH`, `DOCKER_HOST`, a proxy) is
  refused unless you allow it. The run record says where each variable is
  declared (`host_env.declared_in`). For a package with a live dependency the
  run plan says when its time estimate does not include the dependency,
  suggested runs name the variables you would have to allow, and acceptance
  shows what the whole change used (`usage_of_change`). No package file
  changes, and earlier records stay valid.
- **Less overhead on a small change:** version 0.7.0 asks the rules it
  infers (formats, errors, what is shown, compatibility) in one question
  before the Spec is exported, so answers no longer arrive after the packages
  are built. A package whose scenario and files did not change keeps its
  verdicts and proofs when a new export rebinds it, and is shown as carried.
  `checks.json` may list the shared verifier modules a package uses
  (`shared`); a package without the field counts the whole verifier as
  before. The skills are shorter, with detail in references read when
  needed. Outputs are shorter by default: compact JSON when stdout is not a
  terminal, each line once in `eval review` (the template goes to a file
  with `--template`), no echo of the whole record from `eval confirm` and
  `loop accept`, and only failed or changed checks in `loop status`. `--full`
  prints the 0.6.3 shape for any reader that needs it. A proof that held no
  longer keeps Harbor's logs (`--keep-logs` keeps them). No package file
  changes, and earlier records stay valid.
- **Direct path, recorded confirmations, work in progress:** version 0.8.0
  adds the direct path: `loop start --direct` and the direct `loop tests`,
  `loop status`, `loop accept`, `loop decline`, `loop end` and `loop budget`,
  with `direct.json` and `direct-accepted.json`, no eval package, Docker or
  Harbor, and tests run on your machine without isolation. `workflow status`
  offers it after an export with no eval package, and suggests that you
  choose the path. `spec confirm` records your confirmations with your
  words in `confirmations.jsonl`; a change started with 0.8.0 records
  `edd_version` in `genesis.json`, and its export is refused while a
  confirmed requirement has no record of its current text. Changes started
  before keep exporting, with a warning. On work in progress `spec new`
  records the base the change counts from (`adoption`), and `spec base`
  corrects it. Eval packages, runs and the eval loop are unchanged, and
  earlier records stay valid.

- **Genesis Map alongside:** version 0.9.0 installs Genesis Map with EDD, once:
  at a plugin's first use after the update, and at the next `init` from a
  checkout ([Install](#install)). A Genesis Map you already have is left as
  it is. `GENESIS_EDD_SKIP_MAP=1` or `init --no-map` skips it, `map install`
  and `map status` are new, `workflow status` gains `machine.map`, and the
  first result after the attempt carries `must_show.map_tool`. A copy of EDD
  keeps the record of its attempt in `.genesis-map.json` in its own folder.
  No project file changes, and earlier records stay valid.

## License

Apache-2.0. Built with OpenSpec; see [third-party notices](THIRD_PARTY_NOTICES.md).
