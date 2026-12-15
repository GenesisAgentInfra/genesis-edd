# How it works

How Genesis EDD works in detail: the five skills, the two paths, the two
tiers, one small change step by step, and every decision that is yours.
For installation and a first run, start with the [README](../README.md).

## The five skills

| Skill | What it gives you |
| --- | --- |
| [agent-spec](../skills/agent-spec/SKILL.md) | An OpenSpec feature spec with the source of each requirement, acceptance scenarios and a validated export. |
| [prepare](../skills/prepare/SKILL.md) | Reviews the entry point and verifies a launch proposal before writing evals. |
| [write-eval](../skills/write-eval/SKILL.md) | One end-to-end Harbor task that walks the user's goal through every requirement's success path, sealed from the network unless it declares a live dependency; branch scenarios are listed as out of scope. Checks are declarative rules over the stand-in services' records, judged by a shipped verifier. Each check is proved by a positive run, near misses generated from its evidence that must fail, and a probe in which nothing happens; a reviewer judges every line. |
| [run-eval](../skills/run-eval/SKILL.md) | Start a configured trial with `run start NAME --trial --result` to receive its check outcomes, evidence, Harbor rewards and result paths in one call. Your confirmation of the checks and the run plan, a baseline, trial runs, and a check-by-check comparison with the changed code. A baseline comparison outside a loop reports the observed change. A passing first parallel candidate is eligible for human review and acceptance. The record distinguishes a failed expectation from an eval that could not run. A package with a live dependency, such as a model call, runs the number of attempts you confirm, and a check passes only when every attempt passes. |
| [loop-and-implement](../skills/loop-and-implement/SKILL.md) | An implementation, or a verdict on code already written, with a report for each full run and a recorded final review. A failure on the same code always counts, the budget stops the loop, and with more than one attempt only a passing final run can be accepted. A stop holds, except a stop on budget, which more budget from you lifts. A new loop needs your go-ahead. On the direct path, an implementation checked by your project's own tests, which the CLI runs and records line by line. |

When the caller already supplies a trusted, read-only JSON trace,
`eval new <change> --trace-input <absolute-container-path>` creates the
verifier entry point and result writers. Implement the Spec checks in
`tests/assess.py`. See [commands.md](../skills/write-eval/references/commands.md#the-commands).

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
| Steps | Spec, implementation, your project's own tests run by the CLI, your acceptance | New project: Spec, concurrent implementation and eval authoring, joined run, your review. Existing change: Spec, eval packages, confirmation, baseline, loop and review |
| Needs | Git and a test command that writes a JUnit XML report | Docker and Harbor |
| Each outcome line holds by | a test the CLI ran that passes on the accepted code and failed before it, or your judgment | the checks of its eval package, proved before they count |
| Fits | Deterministic code a reviewer can read: rules, formats, error handling | Behavior that depends on an outside environment, programs that call a model, long-lived code many people change, a reviewer who does not read code |

On the direct path ([direct.md](../skills/loop-and-implement/references/direct.md)),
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

On the eval path, [prepare the runtime](../skills/agent-spec/references/prepare.md)
after export, before writing evals. The [prepare skill](../skills/prepare/SKILL.md)
checks project evidence even when automatic detection succeeds. Use `catalog` and `prepare --service ID`
to select startup mocks. Verification and local evals use the same providers
and bindings; only evals add scenario data. For a supported CLI or HTTP JSON app, verify one
safe request in local Docker with permission, or explicitly defer it. The
Runner tests startup, not business correctness. For a new project, use
[parallel dispatch](../skills/agent-spec/SKILL.md#dispatching-a-new-projects-eval-path).
The host gives both workers the same frozen Spec and runtime contract, each
in its own writable workspace.
It stages each delivery in the orchestration checkout. Either can finish first.
When both receipts are ready, the host asks where to run the eval. B runs the sealed checks against A's candidate in the environment the user chose.
A first pass can go straight to review. A failed business check identifies
what A must repair. Missing external access can be restored and retried.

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
point. Its read-only `continuation` also identifies unfinished authoring,
review delivery, a run to inspect, a pending decision, a stopped loop or a
recorded acceptance. An empty command suggestion does not mean the work
finished.

For a development request, the coding agent carries the task between these
modules, waits for started commands and continues the authorized iterations.
Asking for progress does not end that task. A request for just a Spec or one
run still ends at that deliverable. Existing consent is reused when it covers
the current artifacts; a checks confirmation with `--start-loop` starts
implementation after any remaining baseline work, without another start
question. The CLI records and gates the loop; it does not run the coding
agent in the background. If the host disconnects, the agent inspects the
original process and records before continuing when execution returns.

| Step | Commands | Detail |
| --- | --- | --- |
| `.dockerignore` gets its `.genesis` line before `spec new` when the packages will build from the project root. `spec new` warns when the line is missing; added later, it shows at confirmation as a code change before the baseline | an edit to `.dockerignore` | [readiness.md](../skills/write-eval/references/readiness.md#new-project), "New project"; [harbor.md](../skills/write-eval/references/harbor.md#the-environment), "The environment" |
| The Spec: the change is started and written. Before the export, the user confirms or changes the rules the agent inferred that would change the result, sees the planned scenarios and chooses the eval path; then the change is exported, and the user sees what the export holds | `spec new`, `spec validate`, `spec confirm`, `spec export` | [agent-spec](../skills/agent-spec/SKILL.md); [spec-format.md](../skills/agent-spec/references/spec-format.md) |
| The runtime: identify the install, build and start commands and declare how to call the application. An existing kit or `runtime-contract.md` can stay in use without migration | `prepare` | [prepare.md](../skills/agent-spec/references/prepare.md) |
| Existing app: verify one safe JSON request in the Runner before the first package, or record why it must wait. A new project can dispatch without executable code | `run verify` | [Runtime verification](../skills/agent-spec/references/prepare.md#verify-an-existing-application-before-writing-the-first-package) |
| The package: one end-to-end journey over every requirement's success path, on the project kit that holds the adapter, the stand-in services and the shared verifier code | `eval new --journey`, `eval sync`, `eval plan`, `eval validate` | [write-eval](../skills/write-eval/SKILL.md); [task-package.md](../skills/write-eval/references/task-package.md), [harbor.md](../skills/write-eval/references/harbor.md), [verifier.md](../skills/write-eval/references/verifier.md) |
| The probes: each package runs with an agent that does nothing, and every gating check other than a code test has to come out `unknown` | `eval check` | [Prove and review the package](../skills/write-eval/references/prove.md) |
| The baseline: the expected result of each check is written to `baseline-expectations.json`, then the packages run on the code before the change. The adapter runs here for the first time | `run start --baseline --expect FILE` | [run-eval](../skills/run-eval/SKILL.md#the-baseline), "The baseline"; [runs.md](../skills/run-eval/references/runs.md#baseline-expectations), "Baseline expectations" and "Run records" |
| Counterexamples, only for the lines the baseline does not prove: a line whose checks failed there as expected is, as a rule, proved by that failure. A reviewer in a fresh context writes them without reading the verifier, and `eval check` proves them | `eval review` (`reviewer_brief`), `eval check` | [review.md](../skills/write-eval/references/review.md#which-lines-need-a-counterexample), "Who reviews" and "Which lines need a counterexample" |
| The verdicts: the reviewer then reads the verifier and answers for every line in `review.json` | `eval review` (`questions`; `eval review --template FILE` writes `review_template`) | [review.md](../skills/write-eval/references/review.md#verdicts), "Verdicts" and "review.json" |
| The user's confirmation of the checks and the run plan, after seeing the `must_show` of `eval review`. The same question asks whether implementing starts right after; with `--start-loop` that answer is the consent a loop needs, recorded as its own decision, and an unclear answer counts only for the confirmation | `eval review`, `eval confirm` | [run-eval](../skills/run-eval/SKILL.md#confirming-the-checks), "Confirming the checks" |
| The loop: the code changes, and each full run compares it with the baseline until one passes. `run start --affected` is a quicker look at the packages a change can have reached, and never passes; a package with a live dependency runs every time, so it leaves out only packages without one | `loop start`, `run start`, `loop status` | [loop-and-implement](../skills/loop-and-implement/SKILL.md#the-main-path), "The main path"; [loop.md](../skills/loop-and-implement/references/loop.md#starting-a-loop), "Starting a loop" and "Runs of a loop" |
| The final review of the passing run's code, which acceptance needs | `loop status` (`review`), `loop review` | [review-and-accept.md](../skills/loop-and-implement/references/review-and-accept.md#final-review), "Final review" |
| Acceptance: the user sees the `must_show` of `loop status` and accepts the run | `loop accept` | [review-and-accept.md](../skills/loop-and-implement/references/review-and-accept.md#acceptance), "Acceptance" |
| Two commits, when the user wants them: the accepted code, then the records of the change. The result of `loop accept` lists the files of each (`uncommitted_code`, `uncommitted_records`) | `git add`, `git commit` | [review-and-accept.md](../skills/loop-and-implement/references/review-and-accept.md#acceptance), "Acceptance"; [What it writes in your project](reference.md#what-it-writes-in-your-project) |

A new project and the full tier differ in what proves the checks: see
[Two tiers](#two-tiers) and [New project](../skills/write-eval/references/readiness.md#new-project) in write-eval.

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
  (`eval confirm`, `--judge-gating`), whether a check the reviewer found
  weaker or stronger than its line is good enough (`--accept-verdict`), and
  how each live dependency is reached: the account or test account, the
  credentials, a logged-in browser, the side effects and the service's terms
  (`external_access`);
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
set in your shell is refused the same way. A run in which a package with a
live dependency would go without a credential that dependency needs is
refused too (`live_env_withheld`), until you allow the credential or say to
run without it (`run start --without-env NAME`). Such a run records the names
you ran without, not who decided; its checks that fail count as blocked, not
as failures of your code, and it is never a pass and cannot be accepted. A variable that a package's own
Compose file takes from your environment counts as declared too, and is left
out the same way until you allow it. A package that asks for a variable
Harbor and Docker need themselves, such as `PATH`, is refused until you
allow that one. That is how a model's key reaches a package that calls
the model: the package declares the variable, and you allow it for the runs
that should make the call
([harbor.md](../skills/write-eval/references/harbor.md#host-variables)). Only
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
open, and says so (`open_network`). A check the verifier marks as blocked by
the service, such as by a 401, a 429, a CAPTCHA or a login wall, is reported
as blocked and counts as unknown, never as a failure of your code; a blocked
gating check leaves the run unverified.
