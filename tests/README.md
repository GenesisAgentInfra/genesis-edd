# Tests

`hosted-job.test.js` covers the three Cloud modes, explicit upload authorization,
frozen receipt bindings, offline packaging, ambiguous submission recovery and
downloaded Check/Eval proof validation. It runs Python standard-library helpers
with synthetic responses. Set GENESIS_EDD_SYNTHETIC_CLOUD_ROOT to a separate
Cloud checkout to also compare its public catalog vectors, protocol fixture,
validators and ledger with the client;
the optional comparison never starts a server or invokes a Cloud provider.

`run-upload.test.js` verifies read-only baseline, head and trial previews,
archive contents and digests, explicit consent, concurrent execution and
rejection of stale inputs before submission. Its HTTP transport is synthetic.

Run `node --test tests/windows-cloud.test.js tests/hosted-job.test.js` in native
PowerShell after `npm ci --ignore-scripts`. The Windows job in
`.github/workflows/test.yml` also selects the portable Prepare, Verify,
Evaluate-only and Twin-only tests. The host tests use temporary profiles,
synthetic credentials and an offline transport. They exercise real file locks,
interrupted writes, login expiry and a baseline followed by failing and passing
head runs. Only native Windows exercises DPAPI and Windows ACLs; nothing here
proves a live GitHub sign-in or a hosted VM run.

`install-smoke.test.js`, `workflow-intent.test.js`, `evaluate-only.test.js`
and `twin-only.test.js` exercise installed launchers and independent entry
points. `hosted-mixed.test.js` checks portable service placement and baseline
bindings. `confidence.test.js`, `loop-confidence.test.js` and
`business-counterexamples.test.js` distinguish actual business evidence from
technical readiness, missing observations and formal signoff.

`model-stub.test.js` checks private model aliases, synthetic bindings and
redacted observations from the real loopback handler without Docker or a model.
`runtime-agent.test.js` covers read-only inspection, host and managed proposals,
repair limits, a loopback model stub, technical probes and Python/Dockerfile adapters.
`prepare.test.js` covers offline runtime detection, declaration validation,
portable metadata, the bundled mock catalog, service selection and revisions,
HTTP and dependency declarations, handoff to both workers, package binding and stale runtimes.
`runtime-verify.test.js` covers static kit generation, the pre-authoring gate,
the Runner's temporary Harbor task, strict JSON verification, deferrals,
service diagnostics, seed and binding drift, stale inputs and protection of
custom launch files during refresh, HTTP receipts and provider wiring. It uses fake runtime tools.
`intake.test.js` covers a local request without EDD initialization, permissions,
probe and case isolation, input validation, and technical vs. business results.
`evidence-chain.test.js` covers invocation windows, dynamic receipt binding,
historical state, exact time comparisons, rich text and retry observations.
Set `EDD_FIXTURE_TEST_IMAGE` to a locally available Debian-based Python image
to also exercise the generated script and recorder in an offline Docker container.

`continuation.test.js` covers preparation and implementation handoffs,
review artifact delivery, recorded start consent, unfinished run recovery,
budget stops and completion only after user acceptance. It uses the same fake
Docker and Harbor helpers as the loop tests; it makes no model calls.

`continuation-session.test.js` exercises plugin hook input/output, explicit
session binding, prompt changes and interruption, bounded stop corrections,
decision and budget exits, failure evidence, and the hook executable against
a real synthetic EDD project. It does not claim that a model autonomously
completes a real application or that a host has trusted the plugin.

`npm test` (`node --test`) runs every `*.test.js` file. Node runs the files in
parallel, one process each, and the tests of one file one after another, since
they share `process.env` through `useFakeTools`.

`npm run test:quick` runs only the files of the main path: the harness smoke
test, the Spec, eval packages, runs and the loop (`helpers/harness.smoke.test.js`,
`spec.test.js`, `eval.test.js`, `run.test.js`, `loop.test.js`). Use it while
iterating, and run `npm test` before a commit.

- `spec.test.js` covers the Spec, its Map and its export; `spec-export.test.js`
  the Spec format, what an export shows the user, `spec import`, `--adopt`,
  `spec remap` and the skill launchers; `spec-confirm.test.js` `spec confirm`,
  `confirmations.jsonl`, `edd_version` and what validate and export say of
  confirmations, with the `change` dispatch; `spec-base.test.js` the base of
  work in progress (`spec new --base`, `adoption`, `spec base`) on synthetic
  Git repositories.
- `eval.test.js` covers eval packages and their proofs; `confirm.test.js` the
  review and the confirmation; `confirm-rules.test.js` the proofs each tier
  needs, accepted verdicts, the must_decide items and what a confirmation
  records.
- `scenario-brief.test.js` checks branch visibility, selection of separate
  packages and the mapping from Spec evidence to checks.json 1.1 verifiers.
- `runtime-hosted.test.js` and `eval-check-hosted.test.js` cover local sign-in
  blockers, generated build inputs, proof batching, shared source inventories
  and drift between preview and dispatch.
- `loop.test.js` covers the main loop; `loop-<topic>.test.js` cover the rest of
  the loop by topic: `loop-review.test.js` the final review, the report and
  the user's decisions on the main path; `loop-consent.test.js` loop start
  consent and budgets; `loop-start-code.test.js` base records and the start
  code; `loop-decisions.test.js` ending, declining, abandoning, disputes and
  project tests; `loop-accepted.test.js` acceptance and the failure ledger;
  `loop-affected.test.js` what loop status and workflow status say of runs of
  the affected packages, and the selection check of every full run.
  Helpers more than one of them use are in `helpers/loop.js`.
- `direct.test.js` covers the direct path: `loop start --direct`, test runs
  the CLI makes and records, line classes and seen-failing tests, the budget,
  acceptance and `direct-accepted.json`, what ends a direct loop, the eval
  commands it refuses, `workflow status`, and the JUnit reader. Its runner is
  a Node script in the synthetic project that writes a JUnit XML report with
  the results a file in the project gives each test id.
- `run.test.js` covers runs and their comparison; `run-code.test.js` the base
  record and the code identity, `run-plan.test.js` the run plan,
  `run-ledger.test.js` trials, the run index and runs a change lock refuses,
  `run-jobs.test.js` packages that run at the same time (`--jobs`), the ones
  that run alone, and the overlay that stops a trial's containers,
  `run-identity.test.js` the build identity a run records for each package,
  when it does not decide, and the failures on the same build that loop
  status shows, `run-affected.test.js` runs of the affected packages only
  (`--affected`): what they leave out, which earlier run counts as a
  package's reference, and what they are refused with. Shared helpers are in
  `helpers/run.js`.
- `maptool.test.js` covers Genesis Map beside Genesis EDD: `map install` and
  `map status`, what `init` and a plugin's first use install and record, the
  one notice under `must_show.map_tool`, `machine.map` of `workflow status`
  and the launchers; an attempt that is killed half way, one that is still
  running, the time the automatic one gets, a package folder that cannot be
  written, and a `genesis` command that is not Genesis Map's. The fake uv
  hangs on `{ "install": "hang" }`, and a test of a killed attempt starts
  the launcher in a process group of its own and kills the group. It never
  starts the real `uv` or the real Map CLI:
  `helpers/map.js` gives a fake of each (`fake-map-tools.mjs`) on a `PATH`
  that holds nothing else, a fake home, a fake `npm`, and a copy of the
  package to run the CLI and the launchers from, so the checkout keeps no
  `.genesis-map.json`. `helpers/edd.js`, which every test file that starts
  the CLI or a launcher imports, sets `GENESIS_EDD_SKIP_MAP=1` in the
  environment they take, so no other test can install Genesis Map.
- `helpers/edd.js` holds the synthetic project and sets up the fake Harbor
  (`helpers/fake-harbor.mjs`) and the fake Docker (`helpers/fake-docker.mjs`).
  `readyProject` builds each distinct set of options once per test process
  and gives every test its own copy of that project.
- `helpers/harness.smoke.test.js` checks the harness itself: the fake tools,
  the tiers `readyProject` confirms, and the loop helpers end to end.

Nothing needs Docker, Harbor, a network or a model. The fake Harbor reads
`app/results.json` as what the verifier finds; under the empty-run probe of
`eval check` (Harbor's `nop` agent) every check is unknown unless
`app/probe.json` says otherwise. The fake Docker answers `docker info` and
lists and removes the compose objects a test gives it with
`tools.dockerObjects()`. Run progress on stderr is off unless a test calls
`tools.progress(true)`.

A `docker` that the test process itself starts with `spawnSync` is answered
in that process by the function of `helpers/fake-docker.mjs`, and no process
is started: a test file makes hundreds of such calls. A CLI or launcher that
a test starts runs the same file as the `docker` on `PATH`. A call that the
function cannot answer exactly as the command would also runs the command:
one with a `cwd`, one whose output does not come back to the caller, and a
build under `tools.dockerBuildWait`, which the caller's timeout may end.
`helpers/harness.smoke.test.js` holds both ways to the same answers. A new
kind of call that the product makes of Docker belongs in that file and in
that test.

The fake Docker also answers `docker build -q -f DOCKERFILE CONTEXT`, the
build a run makes of every package before it starts, with an image ID and
builds nothing. Each build call in `tools.dockerBuilds()` carries
`attestations_off`, the value of `BUILDX_NO_DEFAULT_ATTESTATIONS` the CLI
started it with. The ID is made of what a real build is made of: the
Dockerfile's text and, for every `COPY` or `ADD` in it, the relative path and
the content of every file under each source, read from `CONTEXT`. Flags such
as `--chown=...` are skipped, a `--from` copy reads nothing of the context,
and a source that is not there adds nothing. The source `.` is the whole
context without a top-level `.genesis` and `.git`, whatever `.dockerignore`
says: a project that builds from its root has the `.genesis` line, and the
fake stands for one that leaves `.git` out too. A real build of a project
without a `.git` line copies that folder and follows every commit, which no
test here shows. No variable of the caller is read
and no absolute path is part of the ID, so a project copied from a template
gets the same one. A Dockerfile that copies nothing gives the same image
whatever the project holds.

`tools.dockerImages({ "<package>": "sha256:..." })` gives a package's build
another ID (`imageId(label)` makes one), `"*"` names every build, `"fail"`
makes a build exit 1, and `"varies"` makes it print another ID on every
call, as a build that is not repeatable does. A package is the folder that
holds the Dockerfile's `environment/` folder. Use it for a build that fails
or varies, and for an image no run has seen while nothing else changes;
where a test is about the code changing and the image following it or not,
change a file the image copies or one it does not.
`tools.dockerBuildWait(ms)` makes every build take that long, and
`tools.dockerBuilds()` lists the calls of `docker build` that were made. A
run makes each distinct build twice, to see that it gives the same image,
and a build that fails once: a test that counts the calls counts two for
every build that gives an image.

By default a synthetic package builds its own `environment/Dockerfile`, which
copies nothing, in its own folder. Its environment takes nothing from the
project, as would a build from the project whose Dockerfile copies no file
of it, so its build identity is `null` with the reason `no_project_input`:
it always runs under `--affected`, the selection check never judges it, and
it has no failures on the same build. `readyProject(t, { layout: 'project' })`
gives every package the documented layout instead (`buildFromProject` in
`helpers/edd.js` does it for one package): `main` is built from
`${GENESIS_EDD_REPO}` with the package's Dockerfile, which copies `app/`, and
the project's `.dockerignore` holds `.genesis`. The image then changes when
`app/` does, and the build identity decides. `copies` names other folders to
copy in place of `app/`: `copies: ['lib']` for every package, or
`copies: { '<package>': ['lib'] }` for the ones named. An image that copies
`lib/` stays what it is while a test changes `app/`, results included, which
is how a test gets a result that changed although the build identity did
not; changing a file under `lib/` changes that image alone. Every test of
the build identity, of `--affected` and of the selection check that needs a
build digest uses this layout.

The fake Docker reports one CPU, so packages run one after another unless a
test passes `jobs` or calls `tools.dockerCpus(n)`; `tools.dockerCpus(null)`
makes it report none. Nothing in the fake Harbor takes time unless a test
asks: `"$wait_ms": n` in a case's object of `app/results.json`, or on a
fixture in `checks.json`, makes each attempt of that call wait n
milliseconds, for a test of a call that hangs. Every call is logged when it
ends, with the folder it was started in (`cwd`), whether that folder held a
`.env.local` (`env_local`), which the real Harbor would load into its
environment, its `id` and, under `beside`, the ids of the calls that ran at the
same time; the fake reads that from the order in which calls started and
ended, not from a clock. A test that expects calls to overlap makes them wait
for each other with `tools.meet({ "<case>": n })`: each call of that package
ends only once n calls were running at one time, and fails after 30 seconds
if they never are. Give every call of a wave the size of the wave, so that
none ends before all have started. Do not assert an overlap from `started_ms`
and `finished_ms`, which depend on how fast the machine is.
`spec: 'three'` gives a project with three packages (`THREE_PACKAGES`), enough
for a second wave at two jobs.

The fake Harbor treats host variables as Harbor's `run` does, before any
trial. A package's `task.toml` declares one where a value of
`[environment.env]` or `[verifier.env]` is, as a whole, `${NAME}` or
`${NAME:-default}`, or where a header of an MCP server holds one; a value
with other text around the template is text. With nothing declared the
call goes on. A declared variable without a default that is not set stops
it (exit 1, no trial), with or without `--yes`. Otherwise it stops to ask,
which nobody answers here (exit 1, no trial), unless it is given `--yes`.
The log line of a `run` call says so under `host`: `declared`, `set` (the
declared ones that were in its environment) and `stopped` (`null`,
`"missing"` or `"asked"`). A test of what Harbor was given reads `host.set`;
to declare a variable, append an env table to the package's `task.toml` and
set the variable in `process.env` for the test. The fake reads `task.toml`
line by line, while Harbor and the CLI read it as TOML: it does not see an
env table written inside an inline table of its parent, a TOML escape, or
a value that follows a multi-line string. A test of such a spelling looks
at the environment the Harbor process was started with instead
(`harborThen`), as the spelling tests of `loop-consent.test.js` do.
The fake runs no Compose either and reads none of the files Compose fills
(a package's Compose file, the `.env` beside it, a longer text of an env
table), so a host variable only such a file names is in neither
`host.declared` nor `host.set`: a test of one looks at the Harbor process's
environment the same way (`composeProject` and `harborEnvironment` in that
file; `harborEnvironment` gives each call's `held` names and their
`values`).

## The user's decisions

The CLI records a user's decision only with who made it and where they said
so. The helpers make each one that way, never by going around a check:

- `USER` and `REF` are that person and place; `CONSENT` is `{ by, ref }` for
  the functions in `src/`, `CONSENT_FLAGS` the same as CLI flags, and
  `APPROVAL` / `APPROVAL_FLAGS` the cost approval of `run start`
  (`--approved-by`, `--ref`).
- `confirmChecks(project, options)` writes the reviewer's answers from the
  review template and calls `eval confirm` with `by` and `ref`. Every other
  option goes to it: `tier`, `attempts`, `startLoop`, `judgeGating`,
  `acceptVerdict` and so on.
- `startLoop(repo, name, options)` (from `helpers/edd.js`, re-exported by
  `helpers/loop.js` and `helpers/run.js`) starts a loop with the user's
  consent. A test of a start without consent passes
  `{ by: undefined, ref: undefined }` or calls `startLoop` of `src/loop.js`.
- `reviewRun(project, runId, options)` records a final review with
  `loop review`; acceptance needs one for the accepted code.

## Tiers

`readyProject` confirms the tier the CLI proposes: the light tier for sealed
packages with no live dependency and no model. `tier: 'full'` asks for the
full tier; a project with packages that are not connected gets it by default,
since the light tier cannot confirm lines whose package cannot be proved.
`live` or `model` makes a change of the full tier, whose confirmation fixes
the number of attempts (3 by default). In the light tier every gating line
needs a proof that its checks can fail: `readyProject` writes a reviewer's
counterexample for each line, or, with `proof: 'baseline'`, lets the baseline
it records before the confirmation prove the lines the change fixes.
