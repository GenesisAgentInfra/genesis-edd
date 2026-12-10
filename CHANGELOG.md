# Changelog

What changed in each version, and what to do when you update. To update the
plugin or a checkout, see [Update](guide/setup.md#update).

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
