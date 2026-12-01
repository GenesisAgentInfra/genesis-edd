# Run records

Every run has its own folder, written once, and two lines in the run index.

```text
.genesis/edd/<change>/
├── decisions.jsonl           the user's and the agent's recorded decisions
└── runs/
    ├── index.jsonl           one start and one finish line per run
    └── <run-id>/
        ├── run.json          identity and verdict of this run
        ├── compare.json      head runs and trials: each check against the baseline
        ├── code.patch        code the commit does not hold, if any
        └── <case>/
            ├── attempts.json       every attempt: its trial, status, results and times
            ├── check-results.json  each check's result, combined over the attempts
            ├── reward.json         1 when every gating check passed, else 0
            └── logs/               Harbor's job output: agent, verifier and trial logs
```

EDD writes `<case>/attempts.json`, `<case>/check-results.json` and
`<case>/reward.json`, not the verifier: each attempt as described under
Attempts, then one result per check, combined over the attempts, written only
when some attempt recorded results. The verifier's own files are under
`logs/harbor/<trial>/verifier/`, or, in a package with steps, under
`logs/harbor/<trial>/steps/<step>/verifier/` for each step. There each check
is read only from the `check-results.json` of the step its `at` names: a
result another step's verifier wrote for it never counts. What the evaluated
program wrote is in the `agent/` folder beside each `verifier/`; of the run
records, `eval review` gives a reviewer only those of the baseline, in the
light tier, before their counterexamples are proved. `eval check`
writes `attempts.json` beside each fixture too, under
`checks/<case>/<fixture>/`, and
`checks/<case>/check.json` keeps `usage`, the sums over its fixtures'
attempts, and `probe`, the run of the package with Harbor's nop agent, with
the `run_digest` it ran and each check's `results`: every gating check must
be `unknown` there. It also keeps `jobs`, `ran_alone` (the reasons, when the
package's calls ran alone) and `stop_grace`, as a run's `environment_ref`
does. Each Harbor call's folder, `<case>/` of a run or `<fixture>/` of a
check, holds the `stop-grace.compose.yaml` the CLI handed Harbor after the
package's own compose file; no package or kit digest covers it.

`.genesis/edd/.gitignore` keeps `runs/`, `checks/`, `loop.json`,
`loop-start.patch` and `decisions.jsonl` out of Git: they are the evidence and
the loop state of this machine, so a fresh clone has no runs and no loop. It
also keeps out each package's `tests/genesis.sh` and `tests/shared/`, which
are copies: on a clone, `eval sync` writes them back with the same digests.
Lines you add to that file are kept. A rerun never replaces an earlier run.

## Run index

`run start` appends a `start` line to `runs/index.jsonl` before Harbor starts
and a `finish` line after `run.json` is written.

- `start`: `run_id`, `started_at`, `side`, `scope`, `selection` on a partial
  run, `role`, `loop`, `spec`, `code` (its identity and snapshot), `cases`,
  `task_digest`, `run_digest`, `build_digest` (the build digest of every
  package the run could run, so a lost run still says what it built),
  `agent`, `model`, `attempts` per case, `run_plan`, `gating` (the gating
  check ids of each case), `check_steps` for packages with steps (their
  steps and the step each check is read at, so the attempts of a run that
  never finished are read the same way), `expectations` for a baseline,
  `cost_approval` when one was given, `harbor_jobs`, `host_env`, and
  `agents_by_case` for packages with their own adapter. `cases`, `attempts`
  and `gating` name only the packages that run, so a lost partial run fails
  the gating checks of those packages and of no other.
- `finish`: `execution_status`, `verdict`, `minutes` and `run_json`, the
  digest of `run.json` as written; and `selection_check` when the run's
  selection check found a miss (see Build identity), so the miss outlives
  the run's record.

Every reader of the runs reads the index too. A run the index lists whose
folder or `run.json` is gone is **lost**: it counts as one failed attempt of
every gating check of its packages on its code, and spends the minutes its
finish line recorded. A run whose folder is there but that never finished is
**interrupted**: the attempts it completed count. `run list`, `run show`,
`eval review` (`ledger_runs_lost`, `ledger_incomplete`), `loop status` and
`loop accept` name them. The ledger state also lists indexed runs the index
no longer holds (`unindexed`), lines it cannot read (`broken_lines`) and a
`run.json` that differs from the one recorded when the run finished
(`altered`); these are disclosed, not refused. A missing index, while runs
were recorded in it, blocks `loop start` and `loop accept`
(`ledger_index_missing`, owner user, layer ledger).

## Decisions

`decisions.jsonl` beside the runs keeps each recorded decision with its time,
and `by` and `ref` when the user's: `loop_start`, `loop_end`, `loop_decline`,
`loop_budget`, `loop_review`, `loop_dispute`, `dispute_ruling`, `loop_tests`,
`change_abandon` and `cost_approval` (written by `run start
--approved-by --ref`).

## run.json

| Group | Field | Meaning |
| --- | --- | --- |
| Verdict | `execution_status` | `completed`, `blocked` (a baseline with no package that could run; a head run with none is refused and writes nothing), `error` (Harbor or the environment failed) or `not_run` (a declared unavailable baseline). Separate from any business result. A record read from the index alone is `lost` or `interrupted`. |
| Verdict | `verdict` | Head runs and trials: `pass`, `fail` or `unverified`; a trial is never `pass`, and records `trial_gating_passed: true` when it ran every package and every gating check passed; a trial that left a package out records none. `null` for a base record, which records results and decides nothing. A lost run reads as `fail`. |
| Verdict | `not_acceptance` | `true` on a head run made outside a loop. A pass there is a comparison, never an acceptance: no budget, final run or final review applies to it. |
| Verdict | `code_changed_during_run` | True when the code differed from the code at the run's start after one of its packages ran, read by content and by when each file was last written, so a file edited and put back counts too; `code_changed_during` names the packages after which it differed. A head run is then `unverified`, a base record is not a baseline, and `loop accept` refuses it. |
| Verdict | `packages_changed_during_run` | The same for a package that ran, or the project kit; `eval_snapshot.changed_during_run` names those packages. |
| Verdict | `selection_check` | Full runs that completed on code and packages that did not change during them: `judged`, the packages a run of the affected packages only would have left out of this run, and `misses`, those among them whose gating results are not the ones their reference had; see Build identity. It changes no verdict. |
| Identity | `schema_version` | `1.0`. |
| Identity | `run_id`, `side` | Start time with a suffix; `base`, `head` or `trial`. |
| Identity | `scope` | `full`, or `partial` for a run of some packages only: those `--case` names, or those `--affected` picks. A partial run never passes, is never accepted, is no iteration of a loop and is never a loop's baseline. |
| Identity | `selection` | Partial runs: how the run chose its packages, `case` (`--case`) or `affected` (`--affected`). A full run has none; a partial record without one was limited with `--case`. |
| Identity | `role` | In a loop whose plan runs a package with a live dependency more than once: `screen` for the full run of an iteration, with one attempt of each package, or `final` for the run on the code and packages of a passing screen run, which follows the plan; only a passing final run can be accepted. `trial` for a trial made inside a loop. `null` otherwise. |
| Identity | `final_of`, `run_order`, `all_packages` | Final runs: the screen run whose code they ran again, the packages in the order they ran (those whose gating checks failed in any earlier run of the export first), and whether `--all-packages` kept it going after a failure. |
| Identity | `started_at`, `finished_at` | UTC timestamps. |
| Identity | `code_version` | A commit when the tree is clean, `uncommitted` when it is not, `empty` when there is no code. |
| Identity | `spec_snapshot` | The change and the exported handoff the packages were written for. |
| Identity | `tier`, `tier_changed` | Head runs and trials: the tier of the loop the run was made in, or `null` outside a loop. `tier_changed` names the packages whose adapter reported model use in a light-tier loop; a head run or a trial that records it ends the loop. |
| Baseline | `is_baseline` | True only for a full base record that executed to the end on code and packages that did not change during it. |
| Baseline | `at_start` | True for a run on the pinned start code rebuilt outside the project (`--at-start`). |
| Baseline | `baseline`, `base_run` | Head runs and trials: the baseline compared with, and the base record compared with, a baseline or the record of an unavailable one. Inside a loop it is the loop's baseline; outside one, the latest valid baseline of the export. |
| Baseline | `loop` | Head runs and trials: `{ started_at, baseline, start_code }` of the loop the run was made in, or `null`. Only a head run that names a loop is one of its runs. |
| Baseline | `baseline_unavailable_reason` | `no_implementation`, `execution_blocked`, `incompatible_tasks` or `no_baseline` when there is no usable baseline. |
| Baseline | `baseline_expectations` | Base records that execute: the expected result of every declared check and its reason, with `declared` false for a check the expectation file left out (`any`). |
| Baseline | `baseline_mismatch` | Base records: checks whose result differs from the expectation, leaving out the unstable ones. |
| Baseline | `baseline_unstable` | Base records: checks that passed in some attempts and failed in others, each with its expectation and its `counts`. Their result before the change is not settled, so they are never a mismatch. |
| Snapshot | `code_snapshot` | The commit, the application files that differ from it with their digests, a content `digest` of the code (`digest_of` `content`), and `patch`: `code.patch` holds those differences, and the commit plus the patch restore the code. The digest covers tracked files and untracked files Git does not ignore, and leaves the commit out, so committing the same code is no code change. Files Git ignores are in neither, yet the Docker build context may hold them: keep them out of the image with `.dockerignore`. `.genesis/`, `openspec/` and the installed skills are not application code. A `.dockerignore` added or changed after `spec new` is part of the recorded code, so `eval review` lists a baseline on it as `code_changed_before_baseline` and, when the records show them, names the files that differ. |
| Snapshot | `task_digest` | Digest of each package together with the project kit, fixtures included. |
| Snapshot | `run_digest` | The same without `tests/fixtures/**` and the `fixtures` array of `checks.json`: what a run executes. Runs compare packages by it when both records have one, otherwise by `task_digest`; a new fixture changes no package a run executes. |
| Snapshot | `build_digest` | Runs that executed: the build digest of every package the run could run, those it left out included, by package; `null` when a build gave no image, the package builds nothing, or its environment takes nothing from the project. See Build identity. It takes no part in what counts as the same code or the same package. |
| Snapshot | `build_identity` | What stands behind each build digest: the images, the mounted host files, whether the identity decides, and why not. |
| Snapshot | `eval_snapshot` | As the run started: the digest of each file of every package and of the project kit. A report's Changes lists the files that differ from the run before. |
| Snapshot | `environment_ref` | Harbor version, `agent`, `model`, `attempts`, `attempts_by_case` (what each package that ran made), `agents_by_case` (packages that ran with their own adapter), `run_plan` and each case's dependencies with their mode. `run_plan` has `attempts` (the user's number, or `null`), `pass_rule` (`all`), `agent`, `model` and `source`: `confirmation` with its id, `baseline` for a base record made while no confirmation covered the packages, or `trial`. Head runs copy their base record's. A run that executed also has `jobs`, how many packages could run at the same time, with `jobs_from` (`flag` for `--jobs`, `docker` for the CPUs Docker reported, at most 4, `fallback` for 1 when Docker did not say); `ran_alone`, the packages that ran alone whatever that number was, each with its `reasons` (`live_dependency`, `host_ports`, `container_name`, `image_name`, `host_network`, `host_mount`, `volume_name`, `network_name`), empty when `jobs` is 1; and `stop_grace`, the `period` (`0s`) Harbor was told to stop every container with, and under `kept` the services of each package that set a `stop_grace_period` of their own, or take one from a service they extend, and kept it. |
| Snapshot | `checks_confirmation` | `{ id, at }` of the newest confirmation of this export whose packages are the ones this run ran, or `null`. |
| Snapshot | `judge_gating` | The judge checks the run counted as gating, as `case:then`, from the confirmation it followed. |
| Snapshot | `cost_approval` | `{ by, ref, at }` when the user approved a model-calling run before any confirmation. |
| Snapshot | `host_env` | `mode` (`all` for `--yes`, `listed` for `--allow-env`, `none`), the declared variables the user allowed (`names`), those declared and those withheld, and `declared_in`, which says for each declared name where a package names it, as paths from the package's folder: `task.toml` (Harbor resolves it, or writes the text that names it into a Compose file as it stands), `environment/docker-compose.yaml` (the package's own Compose file names it, or a file that one takes in or an env file it reads, and Compose would fill it from the environment Harbor runs it with), `environment/.env`, and the `docker-compose.yaml` or `.env` of the `tests/` folder a verifier with an environment of its own is built from. `names` says what was allowed, not what the machine held: an allowed variable with a default that is not set took its default and is still listed. A withheld one was left out of Harbor's environment, which Compose is run with, and took the default its declaration gives, or was empty or unset in the container where only the Compose file names it and gives none; a run that would withhold one a package cannot go on without, pass one of that kind that is not set, or withhold one Harbor and Docker themselves run with, is refused and leaves no record. A withheld `PYTHONPATH` left the user's entries out of the one Genesis gives Harbor. |
| Snapshot | `live_withheld` | Only when a package with a live dependency ran without a host variable it declares: `[{ case, names }]`. Each of those variables took its default; whether the dependency needs it the CLI cannot tell. The run's `warnings` say the same. |
| Snapshot | `map_ref` | The Map recorded with the Spec, or `null`: its committed copy, `openspec/changes/<change>/business-map.json`, its mode, freshness and coverage. |
| Detail | `harbor_projects` | The compose projects Harbor ran each package's trials in, which `run cleanup` removes. |
| Detail | `usage` | `minutes` from the run's start to its end, with the image builds made before it; `identity_seconds`, the time those builds took; `attempt_minutes`, `attempts`, `reported`, and the sums `cost_usd`, `n_input_tokens`, `n_cache_tokens` and `n_output_tokens`; see Usage. |
| Detail | `indexed` | True: the run index lists this run. |
| Detail | `cases`, `skipped`, `warnings` | Per-case execution, gating counts and `usage`; packages that did not run, with why: `awaiting_integration`, `draft_bound`, `invalid` (trials), `not_selected` (left out by `--case`), `not_affected` (left out by `--affected`, with `reference`, `build_digest`, `premise` and `earlier`; see Build identity), or `final_stopped` with `after` naming the package that failed; anything the reader should know. |

## compare.json

Written for head runs and trials. Each entry names `case`, `check`, `intent`
and `role`, with `before` (the baseline result, or `null` with
`before_unavailable_reason`), `after`, `before_counts` and `after_counts` (how
many attempts of each side passed, failed and had no evidence), the `verdict`,
the verifier's `evidence`, `flaky: true` when the check passed in some
attempts and failed in others, and `then`, the THEN or AND line its check
verifies. `before_unavailable_reason` is the baseline's own reason when no
baseline ran, `not_run_at_baseline` for a package the baseline did not run,
and `incompatible_tasks` for a package that changed since. Top-level `manual`
lists the lines of the packages that ran that no check verifies, each with
`case`, `then` and `reason`: the user judges them at acceptance. A package a
partial run left out has no entry: it has no result in that run.

| Verdict | Meaning |
| --- | --- |
| `holds` | Head passes and the baseline has a complete result that matches its expectation. Only a real fail to pass shows an improvement; pass to pass shows it was kept. |
| `violated` | Head has complete evidence that the requirement is not met. |
| `base_mismatch` | Head passes, but the baseline result does not match what was expected. The requirement can be met; the expected improvement is not shown. |
| `head_only` | Head passes and there is no comparable baseline. The requirement can be met; nothing is shown about the change. |
| `unverified` | Evidence is missing on the head side, or on a baseline that ran. |

In the table of a loop's report, a `holds` row reads `holds (fixed)` when
the check did not pass at the baseline and passes now, and `holds (kept)`
when it passed at the baseline too; `compare.json` keeps `holds` for both.
Its Changes section lists packages whose fixtures or proofs changed while what
a run executes did not under `Fixtures added or changed (what a run executes
is unchanged)`.

Head comes first: failing evidence is `violated`, missing evidence is
`unverified`. Only for a passing head is the baseline read. A missing
baseline result never hides a failure the head run proved.

## Attempts

A package that declares a `live` dependency runs the N attempts of the run
plan at the baseline, in a loop's final run, and in a full head run outside a
loop or in a loop without final runs; a screen run makes one attempt of each
package. Every other package runs once. A partial run makes one attempt of
each package unless `--attempts` says otherwise; inside a loop `--attempts`
may only repeat the plan's number. A trial makes one attempt of each package
unless `--attempts` says otherwise.

EDD combines each check over the attempts: one failing attempt makes it
`fail`; otherwise one attempt without evidence makes it `unknown`; otherwise
it is `pass`. An attempt whose agent or harness raised, such as on a rate
limit, or that Harbor left no readable result for, has no evidence: each of
its checks is `unknown`, and what its verifier recorded is kept under
`graded` and never counts. In a package with steps, an attempt in which the
agent of any one step raised is such an attempt, and names that step. Such a
run did not complete (`execution_status` `error`).

`<case>/attempts.json` holds `schema_version`, `case`, `planned` and
`attempts`, one entry per attempt, numbered from 1 in the order the trials
started:

| Field | Meaning |
| --- | --- |
| `attempt` | Its number. |
| `trial` | Its folder, `logs/harbor/<trial>`, or `null` when Harbor left none. |
| `status` | `completed`; `error`, with `reason`, when its result could not be read or the agent or harness raised; `missing`, with `reason`, when Harbor left no trial for it. |
| `step` | Packages with steps, in an attempt that is an `error` because a step raised: that step. |
| `results` | Each check's `pass`, `fail` or `unknown` as the verifier recorded it, read in a package with steps from the step the check is at; every check is `unknown` in an attempt that did not complete. |
| `graded` | Only in an attempt that did not complete and was graded anyway: kept for its logs, never counted. |
| `reward` | The reward the verifier wrote, or `null`; in a package with steps, that of the last step that wrote one. |
| `rewards` | Packages with steps: the reward each step's verifier wrote, by step. Each is compared with the gating checks at that step, 0 for a step with none, and a reward that does not match gives a warning. |
| `started_at`, `finished_at` | As Harbor recorded them, or `null`. |
| `usage` | Only when the adapter reported it: `n_input_tokens`, `n_cache_tokens`, `n_output_tokens` and `cost_usd`. |

A base and a head attempt with the same number are never paired: each side is
combined on its own.

## Usage

A run adds up its attempts in `usage`, for each case and in total; so does
`eval check` in `check.json`. `minutes` sums each attempt's time, to a tenth
of a minute; the run's own `minutes` is its wall time, with the seconds the
image builds took before it started (`identity_seconds`). `reported` counts the
attempts whose adapter reported any usage. `cost_usd` and each token count sum
only the attempts that reported them, and are `null` when none did: unknown is
never 0. Fixtures make no model call, so `eval check` reports none.

An attempt's `usage` is what its adapter set on the context Harbor gives its
`run`: `n_input_tokens` (cached tokens included), `n_cache_tokens`,
`n_output_tokens` and `cost_usd`, in US dollars. Harbor keeps them as the
trial's `agent_result`, or one per step in a package with steps, which the
CLI adds up. The CLI reads only numbers in these four fields and works out
none of them: it has no prices, so a cost is there only when the adapter
set one. Where usage is shown as `tokens`, that is input plus output. The
write-eval module's `references/harbor.md` shows the adapter's side.

A loop's budget adds up the full runs and the run minutes of its head runs,
its trials and its lost or interrupted runs, and, with a cost cap, the cost
their attempts reported; time between runs does not count. A partial run is
no full run of the budget, and its minutes and cost count. So two counts of
runs stand side by side: `loop.used.iterations` is the full runs the budget
counts, and `loop.usage.runs` every run whose minutes and attempts are
summed, with `full_runs` and `partial_runs` saying how many of them ran
every package and how many only some (`runs` is their sum).
`must_show.usage`, the `usage` of `accepted.json` and `pre_loop` (the runs
made outside a loop before it) give the same three counts. At acceptance
`must_show.usage_of_change` stands beside `must_show.usage` with the same
fields (`runs`, `full_runs`, `partial_runs`, `minutes`, `cost_usd`,
`tokens`) for every run of this Spec export, the loop's included, and under
`outside_loop` the same fields again for the runs the loop's usage leaves
out, named as `base_records` (the baseline among them), `head_runs` and
`trials`: those made outside a loop or in an earlier one. A base record
that ran nothing is no run there, a run of an earlier export of the change
is not in it, and neither is `eval check`, which calls no model.
`unknown_attempts`, which counts attempts on the accepted code, gives
`full_runs` and `partial_runs` for the runs those attempts are of; its
`runs` is no count but the list of the runs that left an attempt unknown.
A report names its run by its place among the full runs the budget counts
(`full run 2 of 5`): a full trial made in the loop before it and a full run
whose record is lost count in that place, as they do in
`loop.used.iterations`. The `partial_runs` at the top of `loop status`
counts the loop's partial head runs only, those `partial_since_full` is
taken from; `loop.usage.partial_runs` also counts the partial trials made
in the loop and its partial runs whose record is lost or that were
interrupted, since the budget counts their minutes.
Every loop has
its own budget, and a new loop takes nothing an earlier one left: at
confirmation `eval review` says so (`run_plan.budget_scope` `new_loop`) with
what the earlier loops of the change used (`run_plan.earlier_loops`).
`loop status` estimates the next runs in `loop.estimate`: `screen`, `final`
and `full`, from the baseline's attempts, else the last `eval check`, else
the baseline's whole run, and from the loop's own attempts once every ready
package has some; `basis` says which, and `remaining` what the budget has
left. When the final run's estimate does not fit what is left, the loop
stops on its budget (`stop_budget` with `budget_reason`
`final_run_does_not_fit` and the estimate). `eval review` gives `run_plan.estimate` for 1, 3 and 5 attempts,
from the recorded baseline's attempts as `loop start` does, else from
`eval check`; `estimate_missing` names packages it could not estimate.
No fixture and no probe calls a live dependency, so while a package that
declares one is estimated from `eval check` alone, `run_plan.live_unmeasured`
names it (`packages`, `basis` `eval_check`, and a `message`): the estimate
leaves out the time of every call to the dependency, which is known only
after a run that makes them, such as the baseline. When the baseline the
estimate rests on ran such a package without a host variable it declares,
`run_plan.live_withheld` names it (`packages`, `variables` by package, the
`baseline`, and a `message`): if the dependency needs that variable, the
baseline did not reach it either. `run_plan.cost_basis`,
in a plan whose runs call a model or a live dependency, says where a cost
comes from: only from what the adapter reports for an attempt, which a run
then shows; without that a run shows the tokens the adapter reports, if
any, and no cost. The estimate's own `cost_usd` is `null` in every plan,
whatever a run reported. `run_plan.open_network` names the packages that are not
sealed, under `packages`, or under `allowlist` when their `task.toml` sets
`network_mode = "allowlist"`, with a `message` that gives for each what the
CLI read that leaves it open: during a trial such a package can reach any
host the machine can reach, not only the live dependency it declares,
through the program's own service, another service or something the CLI
could not read; the CLI limits and records none of that, and
it checks nothing of an allowlist. It is absent when every package is
sealed. The
budget charges each run its wall time, which is more than its attempts take.
So an estimate from attempts adds to each run the baseline's per-run
overhead: its `usage.minutes` less the time of its attempts, never below 0.
When its packages ran at the same time, that time is its waves one after
another, each as long as its longest package, taken from the attempt times as
recorded. `run_overhead` gives it, with the baseline it came from.
`per_attempt` gives each package's minutes to a hundredth. The overhead is
rounded once, together with the attempts, so a run of one attempt of each
package is never estimated above the baseline it is read from.

Packages that run at the same time take less than the sum of their attempts.
An estimate from attempts therefore divides the time of the packages that can
overlap by how many of them run at once, and counts in full the ones that run
alone. It takes that number and those packages from the records it rests on:
the loop's latest run, else the baseline, else the last `eval check`. `jobs`
(`value`, `from`, `alone`) says so whenever the number is above 1. This is the
least such a run takes: a later run with fewer jobs takes longer, and the
budget counts each run's wall minutes whatever the estimate said.

## Same code

Results add up across runs. Every result of one Spec export counts with the
others of the same code (`code_snapshot.digest`), package (`run_digest`, else
`task_digest`), agent and model: base and head runs, trials, full and partial
runs, in every loop of the export or outside one. Each attempt counts on its
own. A lost run counts as one failure of every gating check of its packages on
its code; an interrupted run counts the attempts it completed. A run during
which the code or a package changed, one that did not execute, and one whose
code cannot be known add nothing. A pass or a failure counts only from an
attempt that completed, and `unknown` never counts.

One failure among them is never cancelled. `loop accept` refuses a run when a
gating check failed on its code, packages, agent and model in any other run
(`unstable`). In a loop without final runs, `loop status` stops the loop
(`stop_unstable`) when a gating check passed and failed on the code and
packages of one of its runs. In a loop with final runs, one failed final run
means that code can never be accepted, and the loop stops with the second
failed final run, or with a failure on the code of a final run that passed. A
changed package, agent or model starts a new count; a changed fixture does
not. The records are in `runs/`, which Git ignores, so the count covers this
machine's runs.

The build identity of a package is no part of that key. Results never add up
by build digest: a failure counts for the code it ran on, and for no other
code that shares its build. It is shown: `loop status` lists the failures of
gating checks on other code than its latest full run ran, with that run's
build identity, under `same_build_failures` (`lost: true` marks the failure
a run whose record is lost counts as), and the user sees them before
accepting. A check the latest full run failed itself, in any of its
attempts, is not listed: that run shows the failure already. A check it
passed or left unknown is. A package whose identity in that run left a part
of its environment unread is not listed there (see Build identity).

## Build identity

Before a run that executes anything gets its folder, the CLI builds every
image the packages it could run declare, with `docker build -q -f DOCKERFILE
CONTEXT` (an inline Dockerfile on stdin), from the code the run executes:
the project, or the start code rebuilt for `--at-start`. Each distinct build
is made twice. Docker answers the second from its cache when the build is
repeatable; when the second does not give the image of the first, the image
ID says nothing of the code, and the package has the reason `build_varies`.
A build that gives no image is made once. Each call may take the run's
`--timeout`, and `usage.identity_seconds` counts all of them. The CLI sets
`BUILDX_NO_DEFAULT_ATTESTATIONS=1` for these builds: BuildKit otherwise adds
a provenance record that holds the time of the build, and the same files
would give another image ID every time. The classic builder ignores the
variable, and Harbor's own builds are not changed. Nothing is tagged,
listed or removed. A build that gives no image ID is no error of the run. A
run that executes no package, such as an unavailable baseline, builds
nothing.

`build_identity` in `run.json` has one entry per package:

| Field | Meaning |
| --- | --- |
| `digest` | The build digest: over the image IDs, the images named by digest and the mounted files. `null` exactly when `reasons` holds `build_failed`, `build_varies`, `no_build` or `no_project_input`: a build gave no image or not the same image twice, the package builds nothing, or its environment takes nothing from the project. `build_digest` repeats it by package. |
| `images` | One entry per build: `service`, `dockerfile` and `context` as paths, `inline` (the digest of an inline Dockerfile, taken of the text Compose hands the builder: its variables filled in, `$$` a dollar sign), `image` (the image ID, or `null` with `failed` saying why), and `varies: true` when a second build gave another image: `image` is then the first one. An image ID is what `docker build -q` printed and serves for comparison only: with BuildKit on a containerd image store Docker may hold no image under it, and `docker image inspect` then answers `No such image`. An image a service names by digest and does not build is listed with `pinned: true`; so is one mounted as a volume, and the image `task.toml` names for `main` (`docker_image`). `main` has a build of `environment/Dockerfile` unless `task.toml` names an image for it or the package's Compose file takes its build away (`build: !reset`): Harbor then runs the image named and does not build the Dockerfile. A service that names the image another service of the file builds runs that build, and is not listed again. |
| `files` | One entry per host path the environment hands a container: `kind` (`volume`, `config`, `secret` or `env_file`), `service`, `path`, `count` (its files) and `digest` (the content and the permission bits of every file, and every folder, an empty one too: what a mount shows a container). A path that was not read has `not_read` with the reason code. |
| `decides` | Whether the identity may be used to conclude that a change cannot reach the package: true only when `reasons` is empty. |
| `reasons` | The reason codes below that apply. |
| `premise` | `adapter_only_starts_program`: what any such conclusion rests on. The adapter runs on the host, and what it reads there is in no image. |

Paths are relative, with `package/`, `kit/` or `project/` in front; a record
never holds an absolute path, and a path outside all three is not named. A
path reached through a symbolic link is named by the folder the link leads
to.

| Reason | When |
| --- | --- |
| `build_failed` | A build of the package gave no image ID: Docker or the build failed, it passed the timeout, its context is remote, or a path of it, or a variable in its inline Dockerfile, could not be resolved. |
| `build_varies` | A build of the package gave one image and, made again at once, another or none: the same files do not give the same image, so an image ID says nothing of the code. The classic builder does this for an inline Dockerfile, and for a Dockerfile outside its build context, when the context has a `.dockerignore` and the Dockerfile copies the whole context (`COPY .`): a Dockerfile inside its context, a `.dockerignore` that lists `.dockerignore` itself, or BuildKit gives the same image every time. |
| `no_build` | The package builds no image. |
| `no_project_input` | The environment takes nothing from the project: no build copies a file of the project into its image, and no bind mount, config or secret is a path of it. The project is the folder `GENESIS_EDD_REPO` names, its root included, without its `.genesis/` folder: the package's own folder, the kit and anything else under `.genesis/` do not count, and neither does a remote build context or a path that cannot be resolved. A build counts when its context lies in the project and its Dockerfile copies from it (`COPY`, `ADD`, or a bind mount of `RUN`) a path that exists and lies in the project: a build from the project root whose Dockerfile copies nothing, or only files under `.genesis/`, takes nothing, and a source named by a variable is not counted. An env file does not count either: it gives a container values and no file. Where a path lies is told from where its files are, symbolic links followed: a folder of the project that is a link to the kit or to a folder outside the project holds nothing of it. Such an environment is made of the same things whatever the code is, so its build identity cannot follow the code. The builds are still made and listed under `images`. |
| `compose_unreadable` | The package's `environment/docker-compose.yaml` cannot be read or parsed, or is no mapping. It is the only Compose file of a package: Harbor hands Compose no other file of the package or of the kit, so another YAML file under either `environment/` folder is read as a Compose file only where the package's own file brings it in with `include` or `extends`, which have their own reasons. |
| `compose_include`, `compose_extends` | The Compose file uses `include`, or a service uses `extends`: what they bring in is not read. |
| `compose_profiles` | A service of the Compose file sets `profiles`: it runs or not by what the host says (`COMPOSE_PROFILES`, `COMPOSE_ENV_FILES`, a `.env` file), which is not read. Its builds are made and listed all the same. |
| `compose_variable` | The Compose file names a host variable: as `$NAME` or `${NAME}` anywhere, also inside the braces of another variable, or by name alone in a service's `environment` (`- NAME`, or `NAME:` with no value). The same for an env file a service reads, whose values Compose fills from the host, and for a build context, a Dockerfile path, an inline Dockerfile or a mounted path with a variable that cannot be resolved. No host variables are `GENESIS_EDD_REPO`, `GENESIS_EDD_HARNESS` and `HOME`, and the two names Harbor itself sets for every Compose call: `CONTEXT_DIR` (the package's `environment/` folder) and `MAIN_IMAGE_NAME`. `CPUS` and `MEMORY` are Harbor's only when `task.toml` gives `[environment]` `cpus`, or `memory_mb` or `memory` above zero, and `PREBUILT_IMAGE_NAME` only when it names an image for `main`; otherwise Compose takes them from the host. So it does for the names of Harbor's log folders (`ENV_VERIFIER_LOGS_PATH`, `HOST_VERIFIER_LOGS_PATH`, `ENV_AGENT_LOGS_PATH`, `HOST_AGENT_LOGS_PATH`, `ENV_ARTIFACTS_PATH`, `HOST_ARTIFACTS_PATH`), which Harbor sets only for a trial that is given a host mount, and no run of this CLI asks for one. A name `task.toml` itself gives Compose a value for (the `env` table of `[environment]`) replaces the host's and the one Genesis sets: `GENESIS_EDD_REPO`, `GENESIS_EDD_HARNESS` or `HOME` named there is no longer the folder the CLI passes, so it counts as a host variable, a path that names it (`~` for `HOME`) is not resolved, and a build from it is not made. A path is resolved as Compose resolves it, for `GENESIS_EDD_REPO`, `GENESIS_EDD_HARNESS`, `HOME` and `CONTEXT_DIR` only: `${NAME}`, `$NAME`, `${NAME:-word}`, `${NAME-word}`, `${NAME:?word}` and `${NAME?word}` give the value, `${NAME:+word}` and `${NAME+word}` give the word. A path with any other variable, another form or a literal dollar sign is not resolved, and nothing is guessed. |
| `build_options` | A build sets anything besides `context`, `dockerfile` and `dockerfile_inline`, such as `args`, `target`, `additional_contexts`, `secrets` or `ssh`. |
| `image_unpinned` | A service runs an image it does not build, and the image is not named by digest (`@sha256:`): an `image` without a `build` that no other service of the file builds under that name, the image `task.toml` names for `main` (`docker_image`), the image `main` names once its build is taken away (`build: !reset`), or an image mounted as a volume (`type: image`). Also a service that builds its image, or runs one another service of the file builds, and sets a `pull_policy` that has Compose ask the registry for it whatever is there (`always`, `daily`, `weekly`, `every_<duration>`, `refresh`; not `build`, `never`, `missing` or `if_not_present`): where the registry holds an image under that name, the containers run it and not the build. Also when `task.toml` cannot be read as TOML, or names for `main` something that is no text: what `main` runs is then not known, and `environment/Dockerfile` is not taken to be built. `task.toml` is read as TOML reads it, in every spelling of a key, a table or a string, so a description or a note that only mentions `docker_image` names no image. |
| `verifier_environment` | The verifier has an environment of its own: `task.toml`, for the task or for a step, or the `task.toml` of a step's folder, sets the verifier's `environment_mode` to anything but `"shared"` or gives it an `environment` (a `[verifier.environment]` table, in any spelling). Harbor then runs the verifier in containers made from `tests/`, which is not read. Such a package does not count as sealed either, and neither does one whose `task.toml` cannot be read as TOML. A text that only mentions `environment_mode`, such as the task's description, says nothing here. |
| `mount_outside` | A bind mount, config, secret or env file is outside the project, the kit and the package, by where its files are, symbolic links followed; a named volume is bound to a host path or is `external`; or a service takes the volumes of a container the file does not declare (`volumes_from: container:...`). |
| `docker_socket` | The Docker socket is mounted, or a service sets `use_api_socket`, which mounts it. |
| `mount_unreadable` | A mounted path is missing or cannot be read, holds a symbolic link or anything else that is no regular file, or holds more than 5,000 files. |
| `host_env` | `task.toml` names a host variable as `${NAME}` in an env table, written under its own header (`[verifier.env]`), inline (`env = { ... }`) or with dotted keys (`env.NAME = ...`). |
| `not_sealed` | The package is not sealed from the network. |
| `live_dependency` | The package declares a live dependency. |
| `code_test` | The package has a check of kind `code_test`. |

The reasons describe the package as it is in that run.

A package without a build digest has no reference, so `--affected` always
runs it, with the reasons of its identity. The selection check never judges
it, and no failure of it is listed under `same_build_failures`.

A build digest covers what was read and nothing else. When the reasons of a
package hold `compose_unreadable`, `compose_include`, `compose_extends`,
`compose_profiles`, `compose_variable`, `build_options`, `image_unpinned`,
`verifier_environment`, `mount_outside`, `docker_socket` or
`mount_unreadable`, a part of what its containers are
made of was not read, and two runs with the same digest need not have run
the same images and mounted files. No failure of such a package is listed
under `same_build_failures` either. With any other reason, such as
`live_dependency` or `not_sealed`, the digest still names all the images
and mounted files, and its failures on the same build are listed.

**Reference.** A package's reference is the latest earlier run of the same
Spec export that completed without the code or a package changing during it,
ran this package (the same `run_digest`, else `task_digest`) with the same
agent, model and Harbor version, recorded the same non-null build digest for
it, and holds a `pass` or a `fail` for every gating check of it in every
attempt. Full and partial runs, base records, head runs and trials qualify; a
lost or an interrupted run never does.

**`--affected`.** A package is not affected when its identity decides and it
has a reference. The run leaves it out with a `skipped` entry: `case`,
`reason` `not_affected`, `reference` (the run id), `same_code` (whether the
reference ran the code this run is of, by the whole repository's identity:
`true`, `false`, or `null` when that cannot be told), `build_digest`,
`premise`, and `earlier`, every result the records hold for the package
under that build digest with the same agent and model (`run_id`, `attempt`,
`check`, `result`, and `lost: true` for one counted from a lost run),
failures first. Every other package runs, in this order: those with a gating
check that failed at the baseline, those with a recorded failure in a run of
this export, then the rest. When no package is affected, or every one the
run would run is, no run is made and nothing is written to `runs/` or its
index.

The result lists each package that runs under `affected`, with `case` and
`reasons`: the reason codes of an identity that does not decide, or, for one
that decides, one of the two below. The summary of a run that would run
every package (`all_affected`) names the same reasons.

| Reason | When |
| --- | --- |
| `build_changed` | An earlier run would be the package's reference but for the build digest: it meets every other condition of the reference rule and recorded another, non-null build digest for the package. What the containers are made of changed, as after an edit to a file an image copies. The entry names the latest such run and the digest the package had there: `earlier_build` with `run_id` and `build_digest`. |
| `no_reference` | No earlier run meets the reference rule for the package under any build digest: none ran it this way, with this agent, model and Harbor version, or none holds a result of every gating check in every attempt. |

A `build_changed` entry has `same_code: true` when the run `earlier_build`
names ran the code this run is of, by the whole repository's identity. That
identity is what Git sees of the application. The build identity covers
more: an image holds whatever its build copies, a file Git ignores
included, and its `files` are the host files the containers are handed. So
the build identity can be another while the code is the same. The result
then carries one warning that names every such package and, from the
`build_identity` the two runs recorded, what is another for each: an image
(named by its service) or a host file (named by its path), and whether the
images are the same.

| What is another | What it comes from |
| --- | --- |
| An image | Something Git does not see in what the image copies: a file Git ignores, a file under `.genesis` or `openspec` that `.dockerignore` does not leave out, an empty folder, or permission bits Git does not record. Or the `.git` folder: an image that copies the whole project (`COPY .` from the project root) holds it unless `.dockerignore` leaves it out, and a commit, a `git add` or Git refreshing its index, which the CLI's own reading of the code can cause after a file was touched, changes it while the code stays the same. Or Docker's images or build cache were removed (see below). Or the build follows something besides its files, such as a base image named by a tag; a build that gives another image when it is made twice at once has no digest at all (`build_varies`) and is never listed here. With `--at-start` the images are built from the start code as it is rebuilt from Git, which holds no file Git ignores and no `.git` folder, so an image that copies either is another than the one built in the project. |
| A host file, with the same images | The file itself is something Git does not see, such as a local settings or data folder that `.gitignore` names. No build and no cleanup of Docker is behind it. |

Such a package still runs, and counts as affected until a run holds
complete results under its new identity; a full run sets a new reference
for every package. Neither reason changes which packages run.
`workflow status` reads the records only and builds nothing, so the
`no_reference` in the `blocked_by` of its `--affected` action says only that
no recorded run could be a reference at all.

**Docker cleanup.** With the classic builder, the builds the CLI makes leave
untagged images, which Docker lists as dangling; with BuildKit on a containerd
image store Docker may hold no image under the recorded ID, and the build cache
is what a rebuild starts from. `docker image prune` and `docker system prune`
remove such images, a prune of the build cache removes what a rebuild would
start from, and a `docker rmi` of another image built on the same layers can
take those layers with it. Once the layers a build would reuse are gone, the
next build makes them again, and an image records when it was built: the files
are the same and the image ID is another. A package of that build whose
identity decides then comes out as `build_changed`, with `same_code: true`
where the earlier run ran this code, and `--affected` runs it until a run holds
complete results under the new identity. It is never the other way round: an
image that holds other files never keeps the earlier ID, so a cleanup can make
`--affected` run a package no change reached and never makes it leave one out.
Harbor's own teardown at the end of a trial leaves these images, and so does
`run cleanup`, which removes containers, networks and volumes only.

**Selection check.** `selection_check` is `{ judged, misses }`. `judged`
lists the packages that ran, whose identity decides and that have a reference
among the runs before this one. A check whose attempts do not show the same
results in both runs is a miss: `misses` has one entry per such package, with
`case`, `reference` and `checks`, each `{ check, before, after,
before_counts, after_counts }`, `before` and `after` being the combined
results. The run warns about every miss, and the `finish` line of the run
index repeats a `selection_check` that holds one, so a miss still counts
when the record of its run is lost. `loop status` lists the misses of the
loop's full runs, head runs and trials made in it alike, under
`selection.misses` (each with its `run_id`, `trial: true` for a trial's and
`lost: true` for one read from the index) and, before an acceptance, under
`must_show.selection_misses`; after one, `selection.blocked_by` names
`affected_miss` and `run start --affected` is refused in that loop, after
its acceptance too, until a new loop starts or the user abandons the change.
A miss changes no verdict, tier or acceptance.

## Verdict of a run

- `fail`: a gating check has failing evidence from an attempt that completed,
  and neither the code nor a package changed during the run. A final run
  starts no further package once a package's gating checks failed, unless
  `--all-packages` was given, and skips the rest; a package that ran beside
  the one that failed finishes and is recorded.
- `pass`: a full head run that completed on code and packages that did not
  change during it, ran every package, and every gating check passed. A
  light-tier run in which an attempt reported tokens or cost cannot pass, and
  a trial never passes.
- `unverified`: no proven failure, but something was skipped, blocked or
  unknown, the code or a package changed during the run, or the run was a
  trial.

Report the comparison beside the verdict: improved, kept, baseline mismatch or
head only. A pass outside a loop is a comparison, not an acceptance.
