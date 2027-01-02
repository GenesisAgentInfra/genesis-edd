# Changelog

What changed in each version, and what to do when you update. To update the
plugin or a checkout, see [Update](guide/setup.md#update).

## 0.30.0

- Use `--model-config prompt --plan-upload` with the application's
  `--model-env` mapping to preview a Cloud run with an OpenAI-compatible
  endpoint. Enter the public API root and model ID locally. After approval,
  reuse the preview's `model_args` and plan digest. The masked key prompt
  opens only after the checks pass. A cancelled preview can be reopened.
- When Harbor supplies no token counts for a completed single-step model
  attempt, EDD can read them from the verifier's `observed.usage`.
  Reports identify this source and flag partial totals. Only explicit
  adapter charges count toward cost. Unknown charges remain unknown.
- Evaluation design and review now distinguish recommendations, decisions,
  attempted actions and effects. The review guidance covers contradictions
  between structured fields and the advice a user sees.

## 0.29.0

- Preview a sealed Cloud baseline, head run or trial with
  `run start --plan-upload`. Review the file hashes, archive sizes, selected
  cases and job limits. After approval, use the returned digest with
  `--approved-plan` and `--authorize-upload`. Changed inputs require a new plan.
- Inspect generated task files and the runtime adapter in Verify previews.
  Check previews now show planned workers, concurrency, waves and repeated
  input bytes. `cloud status` accepts an optional `--repo` for project launchers.
- Recover interrupted Check downloads from the original jobs. Keep the Check
  directory and preview again to see which results can be recovered and
  how many new workers are needed. Transient status and result reads use
  bounded retries without resubmitting the job.
- Select public JSON reply fields for manual review, including when a
  business check fails. Incomplete evidence stays inconclusive.
- Keep repeated checks tied to the right scenario during review. Authoring
  briefs show evidence sources and the scope of independent cases and
  shared journeys.
- Carry the first-use fixes from the 0.28.1 work on main into a tagged
  release, including stable Codex hooks for Git-backed marketplace installs
  and clearer setup for new Direct projects.

## 0.28.1

- Keep the installed Codex plugin unchanged during first use. Pinned
  dependencies and optional Map receipts now live in a per-user cache.
  Update through the marketplace and review the hooks in a new session.
- Route requests to create a program and verify it with simulated inputs
  to development. Requests for missing services in existing tests still
  use Twin-only.
- Offer local Git setup with the Direct plan for new folders. No initial
  commit is required. Direct status now focuses on recorded local checks
  and acceptance, without requiring Docker, Harbor or eval packages.

## 0.28.0

- Use `run verify --probe-seeds` to supply synthetic service records. Preview
  seeded Cloud probes with `--plan-upload` and approve the exact plan digest.
- Pack existing recorder-backed Harbor tasks from a simple project Dockerfile
  with `cloud pack --twin-sidecar`. The temporary copy keeps the original
  verifier and handles legacy evidence mounts and empty input bindings.
- Suggest a workflow from an ordinary request in the prompt hook or with
  `workflow route --stdin`. No project instructions are required.
- Use `run start --model-config prompt` to choose a trusted OpenAI-compatible
  root, model and run-only key locally. The run records handoff and result
  counts separately from application evidence.

## 0.27.0

- Include independently reviewed code-patch counterexamples in Cloud Check
  plans as separate, digest-bound application builds. Each patch consumes its
  own bounded Cloud job and cannot be combined with seed-repair allowances.
- Honor an explicit Cloud-only project choice throughout implementation and
  evaluation; do not start a local Docker/Harbor mock run or fall back after a
  Cloud blocker.

## 0.26.2

- Validate Twin helper files and seeds after preparing the temporary portable
  task copy, so required kit files may be staged from the selected EDD kit.
- Carry existing Harbor `journey_case.input_bindings` into Twin-only Cloud
  package metadata so Slack thread receipts remain bound across records.

## 0.26.3

- Preserve safe Cloud CLI input failure codes and record positions in run
  diagnostics, including missing, ambiguous or invalid Slack parent receipts.

## 0.26.1

- Make Twin-only Cloud packing portable for existing Harbor tasks. Stage a
  temporary task copy, preserve an existing EDD kit, validate the generated
  Compose package and frozen Twin seeds, and keep the original task unchanged.
- Preserve Cloud VM failure codes in run diagnostics so blocked evidence sealing
  reports the failing Compose step.

## 0.26.0

- Distinguish global Twin event order from each service's own request sequence.
  Incomplete evidence remains unknown. For cross-service receipt checks, bind
  the original response ID with `chain` and compare both the write and its
  response. Validation flags ambiguous presence-only receipt checks.
- Cloud Check catches inconsistent Slack membership and Notion seed links
  before upload. Optionally include `--seed-repairs 1` in a single hosted
  package plan to approve one synthetic data correction within an hour.
  The default is still approval of the exact plan only.
- Use `run prepare-launch` for a user-operated Cloud model run when needed.
  Review once in a local terminal, then enter the key in the masked dialog.
  Windows redirected JSON preserves Unicode when read by PowerShell.
- See the failed VM step when the runner can verify it. With explicit consent,
  `--max-iterations 1 --max-technical-runs 2` allows one conclusive evaluation
  in at most two full launches. Existing budgets and upload approvals do not grow.
- Update the plugin and run `init` again in the existing project. Keep old
  records. Sync and review affected packages before new proofs; the update
  does not rewrite existing rules or regrade earlier runs.

## 0.25.0

- Cloud Check and Cloud evals use guarded submissions. If a reply is lost,
  EDD can look up the original request without uploading it again. An
  unresolved request still blocks a new attempt.
- Use `run reconcile NAME --run ID --recover-results` to verify existing
  results, then `run resume NAME --run ID --plan` to preview remaining
  work. A resumed run links back to the original. New starts require
  fresh approval; recovering results does not require another model key.
- Update the plugin and run `init` in the same project. Keep the old
  ledger. Runs made without recovery checkpoints cannot be retroactively
  matched by request key. Use a Cloud runner with guarded job support.

## 0.24.0

- For an approved Cloud eval, use `--env cloud --authorize-upload` and
  `--model-source prompt` with the model and approval options. Enter a
  dedicated key once per run in a masked desktop dialog. No shell variables
  are needed. Cancellation or an unavailable dialog stops before upload.
- Approve cases, attempts and loop limits rather than estimating provider
  prices. Optional `--max-cost` applies to reported Loop costs after runs,
  not a separate baseline. Missing costs are unknown, not zero.
- Wait for the VM's model key offer and retry transient reads only. Pause
  later groups on uncertain submissions, handoff or infrastructure errors.
  A paused run cannot pass or become a baseline.
- Use `run reconcile NAME --run ID` to check direct Cloud eval jobs without
  a packed manifest. `--recover-results` verifies and caches available
  result archives without resubmitting or changing the original verdict.
- Update the plugin and run `init` in the same project to refresh skills.
  Keep existing eval packages and run records. Reconcile uncertain jobs
  before approving another run.

## 0.23.1

- Cloud Check now reads the runner's hourly allowance before uploads and
  counts only pending attempts. A quota refusal pauses later waves without
  treating unstarted checks as failures. Preview again to reuse valid proofs.
- Finish and combine grouped assertion reviews before Cloud Check. An edit
  invalidates the plan. A lost submission reply still requires reconciliation;
  only use `--confirmed-unaccepted` for operator-verified rejected inputs.
- Update the plugin and run `init` in the same project. Keep existing proof
  records. Cloud Check requires a runner with `GET /v1/quota` support.

## 0.23.0

- Run the Cloud client from native Windows PowerShell with Git, Node.js
  22.20+ and Python 3.10+. Cloud tasks still run on Linux. No local WSL,
  Bash, Docker or Harbor is required for the Cloud path.
- Windows protects Cloud sign-ins with the current user's DPAPI and file
  permissions. Run `genesis-edd cloud login` once in PowerShell, even if
  you already signed in under WSL. Check with `genesis-edd cloud status`.
- For model-backed runs on Windows use `--model-source environment`.
  The Windows client does not save model keys. Update the plugin and run
  `init` to refresh installed project skills.

## 0.22.0

- Use a [scenario set](skills/write-eval/references/commands.md) to check
  mutually exclusive outcomes against one frozen Workflow. Each case keeps
  the shared constraints. Existing packages are never overwritten.
- Preview Cloud checks with `eval check <change> --env cloud --plan-upload`.
  Approve the listed inputs and job limits once per batch. Changed inputs
  require a new preview. This does not authorize model use or formal runs.
- Shipped shell helpers use LF. Cloud checks catch broken scripts locally.
  Updated runners use VM request and response times for hosted Twins and
  keep the original provider timestamps for review.
- Missing Twin services and routes are reported separately. Test a documented
  project HTTP stand-in against synthetic examples before using it.
- Update the plugin and run `init` to refresh project skills. Review existing
  packages before using `eval sync` to refresh shared helpers.

## 0.21.0

- Genesis Cloud sign-ins now last seven days on updated runners. Run
  `genesis-edd cloud login` once after updating to get the longer session.
  Existing sessions keep their original expiry. Older plugins or runners
  continue to use one-hour sessions. Model key retention is unchanged.

## 0.20.0

- Cloud CLI journeys can pass a Slack Twin thread timestamp from a prior
  `chat.postMessage` receipt to a later JSON input, without a browser. Use
  [input bindings](skills/write-eval/references/commands.md#cloud-cli-thread-inputs).
- Cloud runs can select a public HTTPS OpenAI-compatible API root and map the
  VM gateway to application-specific model variables. See [the run options](skills/run-eval/references/runs.md#compatible-model-endpoints).
  Existing official endpoints remain the default. Update the plugin and run
  `init` to refresh installed skill references. Older runners block the new
  routes rather than silently substituting another provider or input.

## 0.19.3

`init` again updates every installed skill file you have not edited. In
projects last refreshed with 0.10.0 or 0.16.0 to 0.19.0, it listed some
untouched files under `conflicts` and left them at the old version. Update the
plugin and run `init` again in those projects. Files you edited still stay as
they are and are listed.

## 0.19.2

Update the pinned OpenSpec from 2.1.0 to 2.4.1 and its `tar` dependency to
8.1.9, which clears the known vulnerabilities `npm audit` listed. OpenSpec now
skips the frontmatter of a spec file, so `spec validate` and `spec export` no
longer warn about it. Existing exports keep their identity and stay current.
Update the plugin, or run `npm ci --ignore-scripts` in a checkout, then run
`init` in each project to refresh the installed skills.

## 0.18.1

Declare the Resend `send_email` operation in the shipped Twin catalog fixture and
publish the service route and operation in the catalog capability metadata. This
lets eval authors discover and bind the supported synthetic email action.

## 0.18.0

Prepare a Node, Python or Dockerfile runtime before writing an eval. Use
`run verify` to check startup and a JSON exchange without judging the business
result. Journey rules can link evidence across calls and check stability
across independent attempts.

`catalog` now returns schema v2. Service capabilities and local artifact
revisions are pinned separately from execution placement. Use
`GENESIS_EDD_CATALOG_DIR` to [add local mocks](skills/agent-spec/references/prepare.md#select-local-mock-services)
without changing the installation. The bundled catalog remains the default.
Existing revision-only runtimes still work with the same artifacts. To upgrade
a generated kit, preview `prepare <change> --refresh --dry-run`, refresh,
verify again, then rebind and check affected packages.

## 0.17.0

Before writing an eval, EDD checks whether the project uses a model and
asks how to provide access. Use an existing environment variable for a run
or save a project key in the local system keychain for an hour, a day or
until removal. An approved InstaBox run uses a temporary gateway for OpenAI
or Anthropic. See [model access](skills/run-eval/references/runs.md#model-access)
for supported endpoints, retention and removal.

A journey can now bind a delayed action to a provider response and verify
that the agent read the result before acting. See [external events](skills/write-eval/references/external-events.md)
for setup and the differences between local and hosted execution.

## 0.16.0

After write-eval, choose where to run the sealed package: local Docker or the hosted InstaBox runner. For unattended commands pass `--env docker` or `--env instabox` explicitly. A run without a selection exits 2 with both options and starts nothing. Fixture proofs still run locally.

## 0.15.0

Local Docker remains the default for evals. Select `--env instabox` to run in an isolated hosted machine and collect evidence from the run-scoped Twins service. Hosted runs collect results before releasing their machines.

## 0.14.0

**The Spec says the path and the evidence; workers write the eval in
parallel.** A Spec scenario may carry `- **PATH** success|branch`, and a THEN
or AND line `- **EVIDENCE** <service>|reply|human`. agent-spec asks for both
when the change will get an eval, and `spec export` warns where they are
missing. From them `eval new --journey` sets the journey, the branches out of
scope, each check's `evidence` and the lines only a person can judge.
write-eval ships stand-in configs for common services (slack, notion, github,
gmail, x, reddit, linkedin, web) with `operations`: a check may name one as a
`recipe` instead of writing its rule, and the recipe's rule accepts every form
the protocol allows. `eval plan` copies the configs a change needs into the
kit (`kit_missing` lists those it has none for), writes `PROJECT.md` and
`Task.md`, splits the journey into groups holding one line with checks each (a scenario stays whole), and lists
under `agents` one worker and one reviewer per group, each with its brief and
model. Workers write `evals/journey/parts/<n>.json`; `eval sync` merges them,
expands recipes and generates the positive fixture from the rules. `eval
validate` warns of a rule field the service does not know
(`rule_field_unknown`), and `eval review <change> --combine` merges the
reviewers' answers into `review.json`. A Spec without the markers works as
before.

Rules gain `all` (every rule passes: a line with several conditions) and
`any` (one passes: the forms a correct program may take), a step `*` for
every item of a list in any order, the condition `{"mentions": "text"}` (the
text anywhere inside a value, such as Slack blocks), and a reply record
chosen by what the program was asked, `"record": {"where": {"stdin":
{"mentions": "..."}}}`, as a number depends on every other scenario. A
`- **EVIDENCE** reply` path may name `*` where the line leaves the order of a
list free. A stand-in seed time may be `{"$now": "-2d"}`, so a package stays
valid on a later date. Worker briefs quote the kit adapter's own account of
how it reads `instruction.md`, and both briefs say that the journey is one
run, so a rule names its line's own items. Each reviewer starts as soon as
its group's worker has reported and its part merged (`"start":
"after_worker"`), and each group makes one fix pass after its reviewer's
verdicts, apart from the others. `--repo` may also come before the command.
A condition may compare user names as `handle` (with or without `@`, `u/`
or `/u/`), and `mentions` may take a list of texts that must all appear.
The shipped Slack recipes find a text in a message's text or its blocks;
the Notion config stores a select set by id or by name as the whole option,
and a property addressed by its id under its name, through a route's new
`complete`. `eval sync` lists the gating checks no part gives a rule yet
under `generated[].waiting`, apart from what is unsatisfied. The kit's
`harness.json` may give `instruction_line`, a regular expression every line
of `instruction.md` matches for its adapter: worker briefs show it and
`eval sync` refuses a part whose instruction does not. A stand-in no longer
changes the request it recorded when it stores an item. A reviewer amends
the part of each line it judges not faithful (a rule, a recipe, the seed
or instruction it needs, or the manual list where only the meaning of free
text decides the line), syncs and validates it, and answers for the rules
as it leaves them: the one review-then-improve pass, with no round through
the worker. `eval check` runs once every review is in. A stand-in `list`
route may apply the request's `search` and `filter` as the real service
does, and a `create` or `update` route's `check` refuses a value the real
service refuses (a Notion property without its type key), storing nothing;
the Notion config uses both. A `search` with `"terms": true` reads the
common query syntax (words, "phrases", `OR`, `( )`, `-`, `name:value`
through `keys`); the X, GitHub and Gmail search routes use it, and the Reddit config gains
`/search` and `/r/{sub}/search`. A `list` route's `"split": ","` takes a
request value listing several (Reddit's `/api/info?id=t3_a,t3_b`). A search key
may also match through a linked collection (`{"field", "via", "as"}`): X's
`from:` takes a user id or a username. Worker and
review briefs list the Spec's requirement statements, name what each list
route narrows by, and name the misses audits found most often; a review
brief carries its services' digest, a command printing only its checks'
rules, how the program is started and how a part is written, so a reviewer
reads neither the worker brief nor the adapter. `eval review --combine` also prints
`must_decide` as the combined verdicts leave it, so the lead combines once
every reviewer has reported, runs the last `eval check`, confirms and shows
the refusal's lines with those items. The lead starts a group's reviewer on
its worker's report (the worker ran `eval sync`) and syncs once every worker
has reported; step 1 also prints a sibling `LOCAL.md`. `eval sync`'s `merged` gives
`rule_problems`, what `eval validate` reports of each rule a part gives, so a
worker or a reviewer is done after one `eval sync` that shows no problem,
no rule problem and no unsatisfied check of its part; a worker brief names
what not to read. `--combine`'s `must_decide` gives each item's code,
package, line and why. The lead waits for reports as they arrive (no sleep,
poll or scheduled wakeup), starts each worker and reviewer with the one-line
`prompt` `eval plan` now gives in `agents`, runs nothing while reviewers work
(they change parts), and then merges, validates, proves and confirms in one
foreground command that prints PASSED or FAILED, CONFIRMED or REFUSED, then
the combine result (confirm's refusal repeats the reviewers' notes combine's
`must_decide` already holds, so it goes to a file), reading the other outputs
only on failure; its hand-over is at most ten lines. `eval
sync` writes each merged part and its checks into the group's review brief,
so a reviewer reads them with the brief. A part with a problem no
longer stops `eval sync` merging the others: it is left out (`merged`'s
`left_out`), reported in `problems` (exit 1), and the rest merge and get
their fixture, so one worker's mistake does not hold up the others. An
adapter of up to 8 KB goes into the briefs whole, with the environment it
gives the program. `eval sync --part N` prints only what it found of
`parts/N.json` (`ok`, its problems, rule problems and unsatisfied or waiting
checks) and exits 1 when that part is not ok; the briefs use it, so a worker
or reviewer checks its part in one call. A reviewer's note is the counterexample the rules
as left still judge wrongly, in at most two sentences (or, for a line amended
to faithful, what changed), without an account of its steps. The common misses add that a reply field the Spec
names without a shape is read whole with `mentions`, not item by item. A command that
runs `edd` more than once defines it as a shell function first, which works
in bash and zsh alike (a variable holding it fails in zsh). Each `agents`
entry gives the `effort` its task needs (a worker `low`, a reviewer
`medium`), and the lead starts every agent on its model and effort. A part's manual entry names a
check of its group; the brief and eval sync's problem now say that a line
the user already judges needs none. The Slack config's sample message carries
its `blocks`, as Slack's messages do.

## 0.13.0

**One end-to-end package, written as configuration.** write-eval now writes
one package per change, the journey: a happy-path test that walks each
requirement's success scenario in the order a user goes through them and
proves the user's final goal is reached. The other scenarios are listed in
it as out of scope (reason `branch`) and are not tested. `eval new
--journey` writes it, in `checks.json` 1.2 (`journey`, `out_of_scope`).
Checks are rules (`rule`, `happened`) that the shipped `checks.py` decides
from what the stand-in services and the recorder saw. From the one positive
fixture it generates near misses that `eval check` requires to come out as
expected, so a line checked by rules needs no reviewer counterexample.
Stand-ins run the shipped `standin.py` from configs in the kit
(`.genesis/edd/harness/standins/`) on a local image (`standin_image` in
`harness.json`), reused by every change. The new `eval plan` writes the
compose file, `test.sh`, and the briefs for one worker on the host's small
model and one reviewer. SKILL.md is a short step list, and each reference is
shorter and names the condition for reading it. Earlier packages keep
working unchanged; to use the journey in an existing project, set
`standin_image` in the kit's `harness.json`.

### Eval authoring and observed evidence

**Faster, sounder eval authoring.** In a new project the work is split:
the lead reads only the references the kit needs and writes what everything
depends on: the Dockerfile on a base image the machine already has, the
adapter, the record format and interfaces of the stand-in services, and the
common evidence module. Then one worker per stand-in service, one author
worker per business area and the reviewers start together, each reading only
what its part needs. write-eval now has the author write an
evidence map for each gating check in `Task.md` before any verifier code:
the object and the key that identifies it, the record that proves it, the
structured field that decides, the forms that also pass, and when the result
is `unknown`. Checks decide from structured fields of the scenario's own record,
never from words in free text. A known quote or ID counts only in the field
of its own record, whatever its line breaks or labels. What free text means
is a judge check or manual, never a pattern. `unknown` means missing
evidence, never another allowed form of the result. The author writes the
near misses of each check (another action on the same object, the right
content in the wrong record, a stale version, a negation, an empty result, a
duplicate, an equivalent form, unrelated extra activity) as fixtures before
the first `eval check`.
The verifier is split into modules by business area, and each package lists
the ones it uses in `shared`, so a fix re-proves and re-reviews only the
packages it touches. `eval validate` warns when packages list no `shared`
modules. In a new project, reviewers start their counterexamples as soon as
the packages and environment exist. Reviewers give verdicts without waiting for a proof. A stand-in
answers by the request, fails in the real service's forms and never does the
work a line is about. `eval check` no longer drops the proof of a package
because a verifier module it does not list changed during the check, and it
skips the remaining calls of a package that did change. The public launch
contract of a parallel dispatch names where each required effect is observed
and the identifier it carries. The shipped `record.py` takes `--stdin FILE`
and records the input.

### Parallel implementation and eval authoring

New projects on the Eval path can run implementation and eval authoring
concurrently. `parallel start` returns the two worker assignments for a
frozen Spec. The host launches independent contexts and submits a candidate
and a sealed eval package. Once both are ready, the evaluator can run the
first candidate without an empty baseline. A complete passing run can go
straight to review and human acceptance. A business failure can start a
repair loop from the recorded run. Existing changes can resume their
baseline-based workflow.

## 0.12.0

**Continue unfinished development before ending a turn:** workflow command
suggestions now follow the current continuation. An unfinished eval package
is authoring work, even if a later checks confirmation is allowed. Current
continuation appears first in status output.

The plugin adds session and Stop hooks, with `workflow follow` and
`workflow pause` for an explicitly scoped development request. The Stop hook
can request continuation up to three times per user prompt. New user prompts
disarm the binding until the agent reconciles the scope; compaction preserves
it. Decisions, stopped loops and acceptance are not overridden. Codex also
disarms on its Interrupt event. The guard never runs a command for the agent,
grants consent, or restarts a disconnected host. It needs enabled, trusted
hooks; a checkout's skills alone do not provide the guard.

Recovery guidance requires checking actual files and tool results, correcting
invocation errors, and distinguishing a future approval from a current
decision. External pauses need a concrete failure, bounded recovery and no
independent work remaining. Such evidence remains agent-reported. Existing
EDD records, run budgets and acceptance rules are unchanged.

## 0.11.0

**Continue development across skills:** the four skills keep the user's
development scope across handoffs, progress questions and interrupted host
tasks. Run-eval distinguishes a standalone run from iterations already
authorized in an implementation loop. Started checks and runs are awaited;
checks confirmation with `--start-loop` proceeds without a second start
question. Spec and eval guidance separates application behavior from
developer instructions and deployment evidence, and checks that success is
observable before expanding packages.

`workflow status` adds read-only `continuation` guidance: `continue`,
`inspect`, `decision`, `blocked`, `stopped` or `complete`. Missing suggestions
are not completion. The latest unfinished run is flagged for inspection of
its host task, without assuming it is still alive. `eval review` adds
`delivery`, checked against the same schema, identity and coverage rules as
confirmation; a template or a finished reviewer task is not a delivered
review. Review delivery and favorable verdicts remain separate.

Existing records, command gates, budgets and user acceptance rules stay
valid. This adds no background scheduler; a disconnected coding agent
continues from its recorded evidence when its host becomes available.

## 0.10.0

**Outside services asked up front, and blocked checks:** version 0.10.0
lets a dependency say how it is reached (`dependencies[].access` in
`tests/checks.json`: a real service or a test account, the host variables
that carry its credentials, a logged-in browser state, what a run may change
there, and what the service's terms say), and `eval review` asks the user to
confirm it for every live dependency (`external_access`). `eval confirm`
refuses while a credential that access names is not declared by the package
(`credentials_undeclared`). `run start` now refuses a run in which a package
with a live dependency would go without a credential it needs
(`live_env_withheld`): allow it with `--allow-env`, or say to run without it
with the new `--without-env`, which the run records under `host_env.without`.
Such a run is `unverified`, a check of such a package that fails in it is
recorded as blocked, and `loop accept` refuses it (`live_withheld`). A
verifier marks a check an outside service blocked with evidence that starts
with `blocked:`; it counts as unknown whatever result it carries, is never a
failure of the code, and is listed in the run (`blocked_checks`), in the
report and at acceptance. `eval check` says when it did not call a live
dependency (`live_not_contacted`), and `variability_signals` also names
token, secret, password and browser-state names and common service hosts.
Adding `access` to a package changes its digests, so check and review it
again; inside a loop that ends the loop. Earlier records stay valid, but a
run recorded with `live_withheld` can no longer be accepted, and a keyless
run of a live package now needs `--without-env`.

## 0.9.0

**Genesis Map alongside:** version 0.9.0 installs Genesis Map with EDD,
once: at a plugin's first use after the update, and at the next `init` from
a checkout ([Setup](guide/setup.md#how-it-is-installed)). A Genesis Map you
already have is left as it is. `GENESIS_EDD_SKIP_MAP=1` or `init --no-map`
skips it, `map install` and `map status` are new, `workflow status` gains
`machine.map`, and the first result after the attempt carries
`must_show.map_tool`. A copy of EDD keeps the record of its attempt in
`.genesis-map.json` in its own folder. No project file changes, and earlier
records stay valid.

## 0.8.0

**Direct path, recorded confirmations, work in progress:** version 0.8.0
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

## 0.7.0

**Less overhead on a small change:** version 0.7.0 asks the rules it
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

## 0.6.3

**Host variables and live dependencies:** version 0.6.3 withholds every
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

## 0.6.2

**Build identity on BuildKit, and stricter reading:** version 0.6.2 makes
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

## 0.6.1

**Clearer reasons and counts:** version 0.6.1 says why `run start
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

## 0.6.0

**Build identity and runs of the affected packages:** version 0.6.0 builds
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

## 0.5.0

**Smaller commits:** version 0.5.0 keeps each package's `tests/genesis.sh`
and `tests/shared/` out of Git, because they are copies of the shipped
helper and of the kit's verifier code. The next `eval check` or `run start`
adds the two lines to an existing `.genesis/edd/.gitignore`. Copies you
committed before stay in Git until you remove them with
`git rm -r --cached`. On a fresh clone, run `eval sync` before `eval check`
to write the copies back. `loop accept` and `loop status` now list the
files still to commit in two groups, code and records, so you can commit
them apart. Earlier records stay valid.

## 0.4.0

**Faster runs:** version 0.4.0 runs several packages at the same time by
default: as many as Docker has CPUs, at most 4. `--jobs 1` on `run start`
and `eval check` gives the earlier one-at-a-time behavior; use it when a
result could depend on how busy the machine is, because a check that fails
counts whatever else was running. Containers are now stopped without a
wait when a trial ends, which saves about 10 seconds per package. A service
that has to shut down cleanly sets its own `stop_grace_period`, and Genesis
EDD leaves it alone. No package file changes, and earlier records stay
valid.

## 0.3.0

**Tiers and budgets:** version 0.3.0 writes records that earlier versions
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

**Decisions and status:** version 0.3.0 also records your decisions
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

## 0.2.0

**Eval packages:** version 0.2.0 writes checks.json 1.1, which earlier
versions of Genesis EDD reject, so update every checkout and plugin that
works on a project. Packages in 1.0 keep working with a warning, but a loop
does not start on them until they are upgraded. Version 0.2.0 also no
longer restarts a loop or raises its budget in place: a loop that ends
hands back to your coding agent, and `loop start` begins a new one, with
the budget you give it.
