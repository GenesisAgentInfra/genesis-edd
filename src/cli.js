import { replayCommand } from './web-replay.js';
import { modelAccess } from './model-access.js';
import { inspectModel } from './model-plan.js';
import { routeUserPrompt } from './prompt-intent.js';
import { launch, prepareLaunch } from './run-launch.js';
import { browserControl } from './browser-tools.js';
import { changeEnvironment, normalizeEnvironment, selectEnvironment } from './change-environment.js';
import { cloudBlocked } from './hosted-job.js';
import { presentRunSuggestion, runEnvironmentChoice } from './run-environment.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assertOutsideRepo, directSetup, initProject, projectRoot } from './project.js';
import { confirmSpec, exportSpec, importSpec, newSpec, rebaseSpec, remapSpec, specInstructions, specStatus, validateSpec } from './spec.js';
import { prepareProject } from './prepare.js';
import { hostProposal, inspectProject } from './runtime-host.js';
import { intake } from './intake.js';
import { mockCatalog } from './mock-catalog.js';
import { localCatalog } from './catalog.js';
import { cloudCatalog } from './capabilities.js';
import { inspectEnvironment } from './eval-environment.js';
import { auditJourney } from './journey-audit.js';
import { inspectObservedSubject } from './observed-subject.js';
import { designJourney, kitDirectory, lintPart, newEval, rebindEval, requireSpec, syncEval, syncPart, validateEval } from './eval.js';
import { checkEval, cleanupRun, compareRuns, listRuns, reconcileRun, showRun, startRun } from './run.js';
import { combineReview, planEval } from './plan.js';
import { confirmEval, reviewEval } from './confirm.js';
import {
  abandonChange, acceptLoop, budgetLoop, declineLoop, disputeLoop, endLoop, loopPhase, loopStatus, recordTests, reviewLoop, startLoop, writeReport,
} from './loop.js';
import { checkWorkflow, workflowStatus } from './workflow.js';
import { parallelActive, parallelStatus, startParallel, submitParallel } from './parallel.js';
import { followTask, pauseTask } from './continuation-session.js';
import {
  acceptDirect, budgetDirect, declineDirect, directLive, directStatus, endDirect, endDirectLoop, readDirect, routesToDirect, runDirectTests, startDirect,
} from './direct.js';
import { shortAccept, shortCheck, shortConfirm, shortLoopStatus, shortReview, shortStatus, writeTemplate } from './output.js';
import { AUTOMATIC_BUDGET, MAP_AGENTS, MAP_COMMIT, MAP_REPOSITORY, installMap, mapNoticeDue, mapStatus, markMapAnnounced, takeMapNotice } from './maptool.js';
import { twinOnlyMain } from './twin-only-cli.js';
import { cloudMain } from './cloud-cli.js';
import { evaluateOnlyMain } from './evaluate-only.js';

// The version is read from package.json, so the CLI and the plugin manifests
// that carry the same number cannot drift apart.
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const help = `Genesis EDD ${VERSION} — requirements and evals for evaluation-driven development

Every command prints JSON and takes --repo PATH (default: the current folder).
The JSON is indented on a terminal and on one line otherwise. eval review, eval
confirm, eval check, loop status, loop accept and workflow status print a
short shape by default, which leaves out what they repeat or echo but nothing
of must_show, must_decide, gaps or warnings; --full prints the whole result,
the shape of 0.6.3. Refusals print { error, code, gaps[, must_show] } and exit 1. A gap names its
layer (spec, package, kit, confirmation, baseline, loop, ledger, machine or
code), its owner (agent or user), the file or digest involved and the facts.
Results state facts and carry at most one suggestion; which command comes
next is the caller's choice. Decisions that are the user's take --by NAME and
--ref REF, which record who decided and where they said so.

Cloud runner for a reviewed portable Harbor task
  cloud login [--url HTTPS_ORIGIN] | cloud status [--repo DIR] | cloud logout
      Status is account-wide. An optional project path never selects credentials.
  cloud pack --mode verify|check|eval --task DIR [--kit DIR] [--request FILE] [--twin-sidecar] [--agent NAME] [--model NAME]
      Pack offline and show the input SHA-256 and private state directory.
      --kit is required unless --twin-sidecar can derive a recorder-backed
      JSON-lines CLI from the project Dockerfile. Use --agent for a supplied Eval kit.
  cloud submit --state DIR --approve-sha256 SHA256
      Submit the exact approved bytes. Verify inspects the archive, Check sets
      up the environment and Eval runs the evaluation. Check and Eval verify
      the downloaded evidence and cleanup before reporting completion.
  cloud resume --state DIR
      Recover a known job using GET only, without any upload or resubmission.

Project
  init --mode new|existing [--agent codex|claude|both|none] [--no-map]
      Installs the OpenSpec project files, the Spec schema and the skills
      (default --agent both). A shipped skill file the project edited is kept
      and listed under conflicts; a skill's LOCAL.md is never touched. Each
      skill gets its own launcher and runtime.json, written again every time.
      Unless --no-map is given, it also installs Genesis Map for the same
      agents, once (see map install); the result says what was done under
      map_tool, and must_show.map_tool holds it when the user has not been
      told yet. Whatever becomes of that, init itself is done.
  The CLI refuses to work on a project that holds its own installation
  (runtime_inside_project): install it outside the project it judges.
  evaluate-only NAME [--env cloud|instabox|docker] [--authorize-upload]
      Read the evaluation stages for an existing application. Inherits the change environment; otherwise targets Cloud.
  twin inspect|configure --repo PATH --task PATH [--request FILE] [--write]
      Inspect or incrementally bind an existing Harbor task to official
      Genesis Twin Cloud services. Configure previews by default and writes
      only with --write. Cloud upload authorization is explicit.
  catalog [SERVICE]
      Show offline mock capabilities and default binding names. Extend the
      bundled catalog with GENESIS_EDD_CATALOG_DIR (absolute directory).
  intake FILE [--mode prepare|verify|eval] [--env docker] [--timeout MINUTES] [--allow-env NAME[,NAME]]
      [--agent managed [--share FILE]...]
      Read a local request without an EDD project. Default: prepare only.
      Verify and eval require explicit Docker execution. No cloud fallback.
      Only --agent managed sends the index and selected file excerpts to a
      configured model endpoint. It cannot be combined with --allow-env.
  inspect [NAME]
      Read the local Runtime Agent brief and evidence index. No scripts or uploads.
  prepare [NAME] [--env cloud|instabox|docker] [--runtime FILE | --proposal FILE] [--node-version VERSION] [--service ID]...
          [--interface stdin-json] [--harness | --refresh] [--dry-run]
      Resolve a local runtime contract from Node/Python metadata and/or a JSON
      declaration. No scripts, installs or remote calls. With NAME, also
      attach a snapshot to the exported change. --harness also renders the
      CLI or HTTP JSON kit. --refresh updates unchanged generated files.
      --dry-run previews the changes without writing anything. --proposal
      always previews; only run verify NAME --proposal FILE can save it.
      needs_input prints missing fields and conflicts and exits 1.

Spec
  spec new NAME [--mode new|existing] [--map PATH] [--adopt]
               [--base COMMIT --base-by NAME --base-ref REF]
      Creates a change and records its context: the code (commit, changed
      files, content digest), the release (edd_version) and, with --map, a
      copy of a Genesis business-map.json. A change-review Map is accepted as
      partial coverage. --adopt records Genesis state for an existing
      OpenSpec change instead; its requirements read as proposed. On work
      already done (HEAD off the default branch's tip, commits not on it, or
      uncommitted changes) it records the base the change counts from under
      adoption: the merge-base of HEAD and the default branch (origin/HEAD,
      else main, else master), or the commit the user gave with --base. With
      uncommitted changes and no default branch to tell it is refused
      (base_unknown); with a clean tree it records no base and warns.
  spec base NAME --commit COMMIT --by NAME --ref REF
      Corrects the base of a change. Refused while a loop of it is live.
  spec confirm NAME --rules REQ-a,REQ-b --by NAME --ref REF --quote TEXT [--delegated]
      Records the user's confirmation of proposed or confirmed requirements:
      a line in confirmations.jsonl with the digest of the requirement's text
      as the CLI shows it, and state confirmed in the frontmatter. Explicit
      requirements are left as they are. A quote that answers nothing ("not
      sure") is refused; one that leaves the choice to the agent needs
      --delegated, and the requirement then shows as the agent's choice,
      authorised by the user. In a change that records edd_version, a
      confirmed requirement without a record of its current text blocks the
      export (confirmation_unrecorded, confirmation_stale).
  spec remap NAME --map PATH
      Replaces the Map of a change that has never been exported.
  spec instructions NAME | spec status NAME
      What OpenSpec asks for next, and the change with its current export.
  spec validate NAME
      A Workflow Spec (genesis_spec: 2) covers one ordered journey with
      Objective, Initial State, Workflow stages and Constraints. Plain Workflow
      Markdown starts proposed. Every stage needs provenance before export.
      Use eval new NAME --journey --case-brief to see the frozen stages.
      Checks the draft: requirement sources and states, scenarios (every
      requirement has one, with a GIVEN or WHEN step and a THEN step, each
      written "- **GIVEN|WHEN|THEN|AND** text"; a step-like line in another
      form is an error), the Map against its copy, recomputed now, and impact.md.
      The eval markers "- **PATH** success|branch" and "- **EVIDENCE**
      SERVICE|human|reply [FIELD.PATH ...]" (right after a THEN or AND line)
      are checked (marker_malformed); missing ones are a warning, and export
      carries them as each scenario's path and evidence.
      OpenSpec findings that do not affect how requirements, scenarios or
      sources are read are warnings. Exits 1 when the draft is invalid.
  spec export NAME
      Writes a content-addressed handoff of the accepted requirements and
      appends it to exports.jsonl. Proposed requirements and requirements an
      open question names are left out and listed (excluded); an open question
      that names no requirement blocks the export. Returns must_show (what the
      user sees of each requirement) and ends_loop: whether the export ends a
      loop that runs on the previous one. Exporting an unchanged draft writes
      nothing.
  spec import NAME --handoff FILE
      Takes a genesis.spec-handoff (version 2) written elsewhere, checked
      with the same rules for sources, states and scenarios, as the current
      export.
  Later commands read the current export by digest only.

Parallel eval path for new projects
  parallel start NAME
      Returns two dispatches with the same frozen Spec and prepared runtime.
      Use each dispatch's submit arguments, including --runtime when present.
      Start the implementation and eval author in separate workspaces together.
  parallel candidate NAME --spec SHA [--runtime SHA] [--replaces SHA]
  parallel seal NAME --spec SHA [--runtime SHA] [--replaces SHA]
      Publish the candidate or reviewed native eval package from either branch.
      When both receipts are current, reuse the change environment or ask for one.
  run start NAME --retry-after RUN --approved-by NAME --ref REF
      After an interrupted or lost run, check its external effects and record
      approval for the retry. An active run still holds the execution lock.
  parallel status NAME
      Read both branch revisions, readiness and the first native run result.
  eval confirm NAME --evaluator --by NAME --ref REF [other plan options]
      Records the independent eval author's review and run plan on the parallel path.

Project model credentials
  model inspect
  model set --provider openai|anthropic --ttl run|1h|24h|forever [--stdin] [--shared]
  model status|forget --provider openai|anthropic [--shared]
      Inspect reads provider hints only. Use the local hidden prompt or a private pipe.
      For one approved Cloud run, run start --env cloud --authorize-upload with
      --model-source prompt opens a masked desktop dialog (no saved key).
      --model-config prompt --plan-upload asks locally for the public
      OpenAI-compatible HTTPS API root and model ID. Supply --model-env
      with base, key and model variable names. After approval, replace both
      model options with the preview's model_args and use --approved-plan
      with --authorize-upload. Only the masked key dialog opens then.
      A directly authorized run without plan flags opens all three dialogs.
      --ttl run checks an existing provider environment variable without saving.
      Saved keys default to this project. --shared selects a separate entry in
      this OS user's keychain across projects. Select shared-keychain explicitly
      for an approved hosted run. There is no fallback between sources.

Private test browser
  browser status --origin HTTPS_ORIGIN
  browser connect --origin HTTPS_ORIGIN --consent
  browser save --origin HTTPS_ORIGIN --request ID --consent
  browser abort --origin HTTPS_ORIGIN --request ID
  browser revoke --origin HTTPS_ORIGIN --consent
      Use your private sign-in display. Never paste passwords or session data.
      Saving a profile does not authorize a job. Use --browser-origin on a compatible cloud run.

Eval packages
  eval catalog [--service NAME] [--cloud]
      List project and shipped service capabilities. --cloud reads the authenticated runner catalog.
  eval design NAME [--draft] [--case-file FILE [--write]]
      Read the offline brief or check one journey design. --write saves design.json without granting access.
      Review scenario_scope for the total and the branches a journey would exclude.
      Use independent_command when offered to build one package per example.
  replay capture --approved (--input FILE | --origin HTTPS_ORIGIN --path TARGET ...) [--cache DIR]
  replay find --origin HTTPS_ORIGIN [--path TARGET ...] [--cache DIR]
  replay fetch --origin HTTPS_ORIGIN --digest SHA256 [--cache DIR]
  replay inspect --origin HTTPS_ORIGIN --digest SHA256 [--path TARGET ...] [--cache DIR]
  replay prepare --origin HTTPS_ORIGIN --digest SHA256 --world FILE [--base FILE] [--path TARGET ...] [--cache DIR]
      Prepare a reviewed read-only web-replay seed. Never changes a live dependency.
  eval environment NAME [--draft] [--env docker|instabox|cloud] [--replay SHA256 --origin HTTPS_ORIGIN [--cache DIR]]
      Recheck saved bindings. Use --env to select or change the backend; otherwise reuse it or ask. No run, login or proof.
  eval audit NAME [--draft] --case-file FILE [--controls FILE]
      Check one frozen journey against positive and mutated evidence. Advisory only.
  eval inspect --receipts FILE
      Diagnose subject continuity in one projected trial. This cannot certify a run.
  eval new NAME [--draft] [--trace-input PATH | --journey [--case-file FILE | --case-brief] [--preflight] [--cloud]]
      --preflight checks required pages with --case-brief or stage bindings with --case-file, without writing a package. --cloud adds hosted discovery.
      --case-file binds one shared caller instruction, initial world and expected result to a journey.
      For mutually exclusive Workflow triggers, use a scenario_version: 1 manifest
      with spec and scenarios [{id, trigger, outcomes, case_file}]. Preflight before writing.
      Writes one Harbor task package per scenario that has none, under
      .genesis/edd/NAME/evals/, with one gating check per THEN or AND line and
      a sealed docker-compose.yaml. It never rewrites an existing package.
      Single-scenario packages use checks.json 1.1. Read package_format before
      writing checks. Use the Spec evidence fields in the verifier.
      --trace-input PATH prepares a Python verifier for a caller-supplied,
      read-only JSON file at that absolute container path. Implement tests/assess.py.
      --journey writes instead one package for the user's whole goal,
      evals/journey (checks.json 1.2), with every scenario on its journey and
      one gating check per THEN or AND line; branch scenarios move to its
      out_of_scope. With the Spec's markers, scenarios marked PATH branch
      start in out_of_scope, a line marked EVIDENCE human starts in its
      scenario's manual list, and each check carries its line's EVIDENCE
      (an EVIDENCE reply's field paths as reply_fields).
      --draft writes packages against a valid Spec draft when nothing is
      exported; those can be validated and proved, not confirmed or run.
  eval validate NAME [--env docker|instabox|cloud]
      Read-only. Structure, coverage of every THEN line across the packages of
      its scenario (a gating check, or scenario.manual), whether each package
      is sealed or declares a live dependency, shared code against the kit,
      exposure of expected results to the program, readiness and the tier.
      Warns when a package's tests use a module of the kit's verifier/ that
      its shared list leaves out. Exits 1 when the packages, or the Spec
      they are read against, are invalid.
  eval rebind NAME
      Binds packages to the current export when their requirement and
      scenario read the same, and lists the stale ones. Exits 1 when one is
      stale.
  eval rebind NAME --runtime SHA
      Bind packages to a reviewed runtime without rewriting their environments.
      The changed packages need fresh proofs.
  eval lint-part NAME --part N|world
      Read-only validation of a shared journey author’s part before merge.
  eval sync NAME [--case ID]... [--part N]
      Writes the shipped helpers (genesis.sh, and checks.py for checks.json
      1.2) and the kit's verifier code into packages where they differ, and
      the shipped standin.py into the kit. This changes the packages. A package whose
      checks.json lists shared (files or folders of the kit's verifier/)
      gets only those, and its digests count only those of the verifier;
      one without the field gets the whole folder. In a package of
      checks.json 1.2 it then merges the workers' parts/<n>.json in group
      order (rules and recipes into the checks, manual lines, seed data into
      environment/standins/<svc>.json, instructions into instruction.md),
      expands each check's recipe into its rule from the kit's stand-in
      operations, and writes the positive fixture generated from the rules
      when the package has no author fixture. Running it again changes
      nothing. Exits 1 when a part or a recipe has a problem (problems):
      that part is left out of the merge, and the others merge, unless the
      problem belongs to no one part. Also exits 1 for an unverified generated
      fixture or a stable_count_conflict in the merged rules. --part N prints
      instead what it found
      of parts/N.json alone: ok, its problems, the rule_problems of its rules,
      its checks under unsatisfied or waiting, package_unsatisfied and
      other_parts_with_problems; it exits 1 when that part is not ok.
  eval plan NAME [--group-size N]
      For 1.1 packages, consult Task.md and packages[].evidence_map to find
      the Spec's evidence sources and marked reply fields for each check.
      Uses the prepared services and bindings. For a legacy kit, copies
      missing stand-in configs named by the Spec's EVIDENCE into standins/
      (kit_copied; one the library lacks too is kit_missing). Unless a service is
      missing or two kit configs share an address variable (errors, exit 1),
      writes each package's environment/docker-compose.yaml from the kit's
      stand-in configs and harness.json standin_image (one it did not write
      is kept), tests/test.sh for checks.py while it is eval new's template,
      the kit's PROJECT.md and each package's Task.md while they are its own,
      and, for the scenarios of each package of checks.json 1.2 in groups
      holding up to N lines with checks (default 1; a scenario stays whole),
      briefs/worker-<n>.md, briefs/review-<n>.md and the
      reviewer's answer file review/<n>.json under .genesis/edd/NAME/; agents
      lists who to start, on which model and when. Once a gating check has a
      rule, it writes the positive fixture as eval sync does (generated).
  eval check NAME [--case ID]... [--timeout MINUTES] [--jobs N] [--keep-logs]
                  [--env docker|instabox|cloud] [--authorize-upload]
                  [--yes | --allow-env NAME[,NAME]] [--full]
      Preview one Cloud batch with --plan-upload (no upload). After approval add
      --approved-plan SHA256 and --authorize-upload instead of --plan-upload.
      Check cloud_access for local login status. The cost summary gives job
      limits, waves and repeated input bytes before compression.
      Optional --seed-repairs 1..3 allows reviewed synthetic seed-only repairs for one hour.
      Preview and execute a revision with --repair-of ORIGINAL_SHA256.
      Preview recovers saved requests automatically. For legacy inputs only,
      after operator reconciliation repeat --confirmed-unaccepted INPUT_SHA256
      for each lost POST verified never accepted, on both preview and execution.
      Cloud requires fresh --authorize-upload. Legacy changes without a selection
      use local Docker. --yes and --allow-env are local only.
      Proves finished packages, each by itself: their fixtures through Harbor
      with the real verifier, and, for checks.json 1.1 in both tiers, a probe
      with Harbor's nop agent under which every gating check must come out
      unknown. Up to --jobs Harbor calls run at the same time, as in run
      start: locally, by default the CPUs Docker reports, at most 4, and a package
      with a live dependency alone. stdout holds only the final JSON; the
      progress of each package goes to stderr. A fixture or a probe that got
      what it expects keeps its results beside check.json under checks/ and
      drops Harbor's logs, unless --keep-logs; one that failed or did not
      complete keeps them. A package that changed while it was checked keeps
      no proof; a package whose shared code differs from the kit is refused. A host
      variable a package declares reaches Harbor, and the Compose it runs,
      only with --yes (every declared one) or --allow-env (the ones named).
      One that is left out takes the default its declaration gives
      (\${NAME:-default}), so fixtures and a probe that stand in for a
      dependency need no secret; one declared without a default and left
      out is refused before anything runs (host_env_withheld), and so is
      one the user allowed that has no default and is not set
      (host_env_unset). Declared is what Harbor resolves, read from
      task.toml as TOML, and every host variable Compose reads for the
      package: what its environment/docker-compose.yaml and the .env
      beside it name, what a longer text of [environment.env] names, and
      the same for the tests/ folder of a verifier with an environment of
      its own; but not a name the environment table of that Compose call
      gives a value for. A name only such a file declares is empty or
      unset when left out, and refused only where Compose would stop: as
      \${NAME:?message}, or filling a secret or a config a service
      mounts. A declared variable Harbor and Docker run with themselves,
      such as PATH, is refused until it is allowed (host_env_in_use).
      Harbor is started without COMPOSE_ENV_FILES unless --allow-env names
      it. A task.toml that does not read as TOML and holds a $ is refused
      (host_env_unparsed).
      By default each package is one entry: whether it passed and was
      recorded, the fixtures that ran (ran) and were kept (kept), only the
      fixtures that did not get what they expect (failed), the probe as
      { ok } unless it did not, and usage without the fields nothing
      reported; the digests and times are in check.json. --full prints each
      package as check.json records it.
      Exits 1 unless every checked package passed.

Confirmation
  eval review NAME --combine
      Writes review.json from the reviewers' answer files, review/<n>.json,
      on eval review's template: each line with the verdict and note of the
      file that answers it. Lists the lines still unanswered, and must_decide
      (the user's decisions) as those verdicts leave them, each with its code,
      package, line and why (eval review gives the whole item).
  eval review NAME [--template FILE] [--full]
      Read-only, but for --template. Every THEN line with its checks, verdict, baseline result and
      the proof that its checks can fail; must_decide (the user's decisions);
      must_show (what the user sees before confirming, with shown, its digest);
      the reviewer's brief and answer template; and the proposed run plan
      with its tier and the reasons. The plan names each package that is not
      sealed (open_network): it can reach any host during a trial. A package
      eval rebind bound to this export whose scenario reads the same in
      both exports, and whose THEN lines and content, fixtures included,
      are as the confirmation of an earlier export recorded them, is
      carried over with its verdicts and the proofs of its fixtures and
      probe (a baseline proves its lines again for this export):
      must_show.carried lists it with where it came from (carried_from),
      and it is no package_rebound decision; the user's confirmation still
      covers it.
      By default each line is shown once, in must_show.lines; lines keeps,
      in the same order, only what that does not hold (the counterexamples
      written for the line and the reviewer's note), fixtures lists the
      fixtures of each package, and must_decide is in must_show only. The
      reviewer's give and withhold name packages, each_package (paths in
      which * is each of those packages) and files. review_template gives
      its file and its number of lines: --template FILE writes it there,
      outside the project (in a temporary folder). --full prints
      the whole result, with lines, must_decide and review_template.
  eval confirm NAME --verdicts FILE --by NAME --ref REF [--reason TEXT]
               [--tier light|full] [--attempts N] [--agent NAME|module:Class]
               [--model MODEL] [--max-iterations N] [--max-minutes M] [--max-cost USD]
               [--start-loop] [--stop-on-stuck] [--judge-gating CASE:THEN]...
               [--accept-verdict CASE:THEN --accept-reason TEXT]... [--full]
      Records the user's confirmation of the checks and the run plan in
      confirmed.json, with the must_decide items and the digest of must_show
      at that moment, and the packages carried over from an earlier
      confirmation (carried, each with carried_from). --start-loop records that the same words start a loop;
      --stop-on-stuck that a stuck loop stops; --judge-gating makes a judge
      check's line gating; --accept-verdict accepts, with the user's reason,
      a line whose checks the reviewer found weaker or stronger than it. The light tier refuses --agent and --model, and
      lines with no proof that their checks can fail. A package that can reach
      outside networks without declaring a live dependency is refused.
      Prints the file and a summary of the record (id, spec, shown, who
      confirmed, packages, lines, verdicts, run plan, carried), and the
      rest of the result; --full echoes the whole record (confirmation).

Runs
  run verify NAME [--env docker|instabox|cloud] [--authorize-upload] --input FILE [--timeout MINUTES] [--allow-env NAME[,NAME]]
  run verify NAME [--env docker|instabox|cloud] [--authorize-upload] --proposal FILE [--refresh] [--timeout MINUTES] [--allow-env NAME[,NAME]]
  run verify NAME --defer needs-standins|no-safe-input|custom-runtime
      Check one safe synthetic request against the prepared CLI or HTTP app
      and its prepared mocks before authoring. No business verdict. Deferral runs nothing.
      With --input or --proposal, optionally add --probe-seeds FILE under .genesis/
      containing {"SERVICE":{"collections":{"COLLECTION":[...]}}}.
      Preview the portable file inventory and adapter with --plan-upload.
      For seeded uploads include
      --approved-plan SHA256 from that preview with fresh --authorize-upload.
      Cloud requires fresh --authorize-upload. --allow-env is local only.
  run prepare-launch NAME --model-provider openai|anthropic [--baseline --expect FILE]
      [--model-base-url URL --model-env MAPPING --model-name NAME] [--attempts N] [--timeout MINUTES]
      Prepare a one-shot local review for a full Cloud model run. No key or upload.
  run launch ID
      Review interactively, authorize once, then enter the key in the masked dialog.
  run start NAME [--env docker|instabox|cloud|daytona]
                 [--plan-upload | --authorize-upload [--approved-plan SHA256]]
                 [--model-provider openai|anthropic --model-source prompt|environment|keychain|shared-keychain]
                 [--model-config prompt --model-env base=VAR,key=VAR,model=VAR[,mode=VAR]]
                 [--model-base-url HTTPS_API_ROOT] [--model-env base=VAR,key=VAR[,mode=VAR][,model=VAR] --model-name NAME] [--browser-origin HTTPS_ORIGIN] [--baseline [--unavailable REASON] [--expect FILE]] [--trial]
                 [--at-start] [--case ID]... [--affected] [--attempts N]
                 [--agent NAME|module:Class] [--model MODEL] [--timeout MINUTES]
                 [--yes | --allow-env NAME[,NAME]] [--without-env NAME[,NAME]]
                 [--retry-after RUN] [--approved-by NAME --ref REF] [--all-packages] [--jobs N] [--result]
      --result also returns the observed gating verdict, check evidence and
      each attempt's raw Harbor result path and verifier reward for every case run.
      Preview a sealed Cloud run with --plan-upload. Review the archive paths,
      byte counts, attempts, jobs and timeout. No uploads or run records.
      After approval replace that flag with --approved-plan SHA256 and
      --authorize-upload. Keep the other run flags. Quota is not checked.
      Reuse the change selection or choose --env docker for local execution.
      With no selection a real run offers both choices and exits 2. Explicit
      --env instabox still authorizes an upload without plan flags. Inherited
      Cloud execution requires \`edd cloud login\` and --authorize-upload. Never falls back to Docker.
      For model use, approve cases, attempts and possible charges; no USD
      estimate is required. Optional --max-cost stops later Loop work on
      reported cost only; it can overshoot and excludes a separate baseline.
      --env daytona uploads the selected
      task and its build inputs to a fresh Daytona sandbox and requires
      harbor[daytona] and Daytona credentials. --affected needs local Docker.
      Each run writes one record
      under runs/, listed in runs/index.jsonl before Harbor starts and after
      it ends. A run whose folder or run.json is gone counts as a failure of
      its gating checks on its code. --baseline records the code before a
      change, with the expected results of baseline-expectations.json
      (--expect); --unavailable records that nothing could run. --at-start
      runs on the pinned start code, rebuilt outside the project. --trial
      runs structurally valid packages, ready or not; a trial is never a
      baseline, a loop run, an accepted run or a proof, and its failures
      count. Hosted model access and any model run before confirmation need
      approval (--approved-by, --ref). Inside a loop the plan is fixed:
      values that differ from it are refused. After a loop ended without
      acceptance, head runs and trials of the application code are refused
      until a new loop starts or the change is abandoned (change_locked). A
      pass outside a loop is not acceptance. Before a local run, the CLI
      builds the image of every package it could run (docker build, each
      distinct build twice to see that it gives the same image) and records
      each package's build identity: those images and the host files its
      environment mounts. The builds count in the run's minutes.
      --affected makes a head run or a trial of the affected packages only:
      those whose build identity does not decide, or that have no earlier
      run with complete results under it. Like --case it is a partial run
      that never passes, and a package it leaves out (not_run) gets no
      result from it: the run named as its reference holds results of the
      code that run ran (same_code says whether that is this code). With no
      package affected, or every ready one, it runs nothing and writes no
      record. A package with a live dependency is affected every time: what
      the dependency answers is part of no build, so --affected leaves out
      only packages without one. Every full run checks that choice
      against its own results (selection_check). --all-packages lets a final
      run go on after a failing package. Up to --jobs packages run at the same
      time: by default the CPUs Docker reports, at most 4, and 1 when Docker
      does not say; --jobs 1 runs one after another. A package with a live
      dependency runs alone unless --jobs is given, and so does one whose
      compose file publishes host ports, names a container, a volume, a
      network or a built image, uses the host network or mounts a host path
      writable; the record lists them. A failure counts whatever else ran
      beside it. Harbor stops every container without a grace period, except
      a service that sets its own stop_grace_period. Progress goes to stderr
      (GENESIS_EDD_PROGRESS=0 turns it off), and stdout holds only the final
      JSON. Host variables reach Harbor as
      in eval check: only with --yes or --allow-env, a variable left out
      takes its default, and a run that would leave out one declared without
      a default is refused before anything starts and counts as no run
      (host_env_withheld), as is one that would pass an allowed variable
      without a default that is not set (host_env_unset). The run records
      which were declared, where (task.toml, a file Compose fills), and
      which were allowed and withheld (host_env). A run in which a package
      with a live dependency would go without a credential it needs (the
      host variables its access names, or every one it declares) is refused
      before anything starts (live_env_withheld), unless the user names those
      variables with --without-env: such a run is recorded with
      live_withheld, is never a pass and cannot be accepted. A check a
      verifier marks blocked (evidence that starts with "blocked:") counts
      as unknown, and the run lists it (blocked_checks). Exits 1 when
      execution did not complete.
  run list NAME [--side base|head|trial] | run show NAME --run ID
  run compare NAME --run ID [--against ID]
      Read-only views of the runs; compare uses the latest valid baseline
      unless --against names one.
  run reconcile NAME --run ID [--recover-results]
      GET saved Cloud eval jobs by job ID or request key; optionally verify and cache result.tgz.
      No uploads, model calls, deletion or changes to the original run ledger.
  run resume NAME --run ID [--plan] [--authorize-upload --approved-plan SHA] [--approved-by NAME --ref REF]
      Verify frozen inputs and saved results. --plan never starts a job. Fresh attempts need
      approval of the remaining plan; recovered attempts never request model credentials.
  run cleanup NAME --run ID
      Removes the Docker containers, networks and volumes of that run's
      Harbor projects only.

Loop
  loop start NAME [--by NAME --ref REF] [--max-iterations N] [--max-technical-runs T] [--max-minutes M] [--max-cost USD]
      T caps all full launches; N caps conclusive evaluations when T is set.
      Without T every full launch counts toward N. Never authorizes retries.
      Fixes the Spec, the baseline, the start code (the baseline's code), the
      packages, the plan, the tier and the budget of one loop. Needs the
      user's consent (--by, --ref) unless the latest confirmation recorded
      --start-loop and no loop started since; a budget above the confirmed one
      needs it too. The working tree may already hold the change: what moved
      and the runs made before the loop are recorded.
  loop status NAME [--all | --full]
      Read-only. The phase (live, closing, ended, done), the situation, the
      runs, the budget, regressions, stops, the gates the CLI holds, the
      obligations it cannot check, must_show when a user decision is pending,
      and at most one suggestion. checks lists by default only the checks
      that did not pass in a run of the loop or at the baseline, and
      checks_omitted counts the others; --all or --full lists every check.
  loop review NAME --run ID --answers FILE --reviewer subagent|human|genesis|self [--by NAME]
      Records the final review of a passing run: which change explains each
      check that went from not passing to passing, whether the change
      special-cases an eval input, whether it changes anything the Spec
      does not ask for, and whether it has a side effect no check covers.
      Acceptance needs one for the accepted code.
  loop report NAME [--run ID]
      Writes a run's report (Result and Changes from the records, free Notes).
  loop accept NAME --run ID --by NAME --ref REF [--full]
      Records the user's acceptance of a passing run of the loop. Refusals
      carry must_show. The result lists the files still to commit, as code
      and as records, and warns when the final review recorded findings. It
      gives the file and a summary of accepted.json; --full echoes the
      whole record (accepted).
  loop decline NAME --by NAME --ref REF [--reason TEXT]
      Records that the user declined, with the run they refused; ends the
      loop when it still runs.
  loop end NAME --reason TEXT [--by NAME --ref REF]
      Ends the running loop.
  loop budget NAME [--max-iterations N] [--max-technical-runs T] [--max-minutes M] [--max-cost USD] --by NAME --ref REF
      Revises the budget of a running loop, or lets a loop that stopped only
      on its budget go on.
  loop dispute NAME --check CASE:CHECK --evidence FILE
  loop dispute NAME --resolve ID --ruling accept|reject --by NAME --ref REF
      Records evidence that a check is wrong, and the user's ruling. Only a
      package change, which the ruling may agree to, ends the loop.
  loop tests NAME --command TEXT --exit-code N [--summary TEXT]
      Records a run of the project's own tests, shown at acceptance as the
      agent's record.
  change abandon NAME --by NAME --ref REF --reason TEXT
      Records that the user abandoned the change: ends a running loop, a live
      direct loop included, and releases the pinned start code and the change
      lock.

Direct loop (no eval package, Docker or Harbor)
  loop start NAME --direct --by NAME --ref REF --runner 'RUNNER=["program", "arg", "{report}"]'...
                  [--budget-runs N]
      Starts a direct loop on the current export with the user's consent:
      the project's own tests, run by the CLI, decide each THEN line, and the
      user accepts. A runner is a JSON array run without a shell; it holds
      {report} once, where it writes a JUnit XML report, and test ids are
      appended to it. The budget is 20 test runs unless --budget-runs says
      otherwise. Refused while an eval loop is live (eval_loop_live), and
      eval confirm and the eval loop start are refused while a direct loop is
      (direct_loop_live). direct.json keeps the loop; a new export ends it.
  loop tests NAME --run RUNNER --bind LINE[,LINE]=TEST... [--at-base [--keep PATH]...] [--allow-env NAME]...
                  [--timeout SECONDS]
  loop tests NAME --run RUNNER --lines LINE[,LINE] [...] -- TEST [TEST ...]
      Runs the tests in one run: --bind binds each test to its own lines,
      --lines binds every test after -- to every line it names. Runs them
      on this machine, as the user, in the project (or, with --at-base, in a
      checkout of the change's base outside it, with the test files of the
      test ids and --keep's paths taken from the project as it is now, and a
      relative runner program such as .venv/bin/python found in the
      project), with only
      PATH, HOME, LANG, LC_ALL, TMPDIR and the allowed variables, for at most
      900 seconds unless --timeout says otherwise. A LINE is REQ-x:S:N (the
      Nth THEN or AND line of the Sth scenario) or its key. Each test id is
      matched to a testcase of the report: passed, failed, or not_run when
      none matched or it was skipped. A run during which the code changed
      counts for nothing but the budget. Records go to direct/runs.jsonl,
      outside Git.
  loop status NAME [--full]
      Each line on the code as it is now: test_evidence (its tests pass and
      each failed before, at the base or on other code of the loop before a
      run on this code), needs_judgment
      (no test, or a test never seen failing), failing (a failure on this
      code, which a later pass does not cancel) or not_run. By default the
      counts and the lines that are not test_evidence; --full lists all.
      Also the runs and budget, the requirements left out of the export, and
      accepted_outdated once the code differs from the accepted code.
  loop accept NAME --by NAME --ref REF [--judge LINE=pass|fail]...
      Records the user's acceptance in direct-accepted.json: every line holds
      by test evidence or by the user's pass judgment. No eval run is part
      of it, and its strength sentence says so.
  loop decline NAME --by NAME --ref REF | loop end NAME [--reason TEXT] [--by NAME --ref REF]
  loop budget NAME --direct --runs N --by NAME --ref REF
      Ends the direct loop, or sets its budget of test runs. Other loop
      commands go to the direct loop when it is the change's latest loop, or
      with --direct.

Genesis Map (a separate, optional tool; these commands take no NAME)
  map install [--agent claude|codex|both|none] [--auto]
      Installs Genesis Map beside Genesis EDD and prints what it did. Its CLI,
      where uv has no genesis command yet:
        uv tool install --python 3.12 "git+${MAP_REPOSITORY}@${MAP_COMMIT}#subdirectory=packages/genesis_ci"
      and its skill, where that CLI reports none (agent status):
        "$(uv tool dir --bin)/genesis" agent install --agent AGENT
      --agent none installs the CLI alone; without --agent it is the agent
      this package was installed for, else both. It needs uv, Git and the
      network, and writes to uv's tool, Python and cache folders and to
      ~/.claude/skills/genesis or ~/.agents/skills/genesis. A genesis
      command uv already has is neither reinstalled nor upgraded, whatever
      its version, which the result gives (cli.version); a program of that
      name that is not Genesis Map is left alone. A skill that differs from
      the one that CLI installs, or that was edited, is left as it is and
      reported. The one thing removed is what the Map CLI itself removes
      when it installs its skill: an unedited skill folder of the skill's
      earlier name, genesis-review, beside it (removed). The result: state
      (installed, present, skipped or failed), reason (uv_missing,
      install_failed, skill_install_failed, interrupted, skipped_by_env,
      skipped_by_flag or no_record) with detail, cli, skill, pinned, the
      commands to run by hand, wrote, the commands that uninstall what EDD
      installed, and message. The installers' output goes to stderr. uv gets
      up to five minutes, so give this command that long. Exits 1 when it
      failed.
      --auto is the attempt EDD makes by itself, at a plugin's first use and
      at init. It is made once per installed package and recorded in
      .genesis-map.json in the package's folder before anything is started,
      so an attempt that is killed half way is on record as interrupted and
      is not made again. It gets ${AUTOMATIC_BUDGET / 1000} seconds in all, is not made where that
      record cannot be written (no_record), and exits 0 whatever happens.
      With GENESIS_EDD_SKIP_MAP=1 set it is recorded as skipped, and after
      that, as after every attempt on record, only map install installs.
      After an attempt that did or could not do something, the next command
      whose result is a JSON object carries it once, under
      must_show.map_tool. No command of Genesis EDD needs Genesis Map or
      fails without it.
  map status
      Read-only. uv, the Map CLI with its version (recognized: false for a
      genesis command that is not Genesis Map's), what its agent status says
      of each skill folder, what EDD did (edd), and the pinned commit.

Status
  workflow route --stdin
      Read a plain-language request from stdin and suggest a skill without a project,
      execution, upload, cost approval or a saved copy of the request.
  workflow status NAME [--env docker|instabox|cloud|daytona] [--full]
      Read-only; --env previews without saving. The facts of every layer (spec, packages, confirmation,
      baseline, loop, ledger, direct, machine; machine.map says what files
      show of Genesis Map, which raises no gap), every gap, must_show for the decisions
      pending now, and every action the CLI would take now, each with who
      takes it, the rules it is about, the consent it needs, whether it ends
      a running loop, and the gaps that refuse it (blocked_by). The text of
      each rule an action names in satisfies is in rules, with --full only.
      continuation identifies work to continue, an unfinished run to inspect,
      a decision, a block, a stopped loop or current acceptance. It is guidance,
      not a scheduler or consent; no suggestion does not mean complete.
  workflow check [STAGE] NAME
      The same as workflow status; STAGE is ignored.
  workflow follow NAME --session ID --scope development --ref REF
      Bind this host prompt to an authorized development task. Requires the
      plugin's hook context; otherwise reports inactive. Does not grant consent.
  workflow pause NAME --session ID --reason user_stop|scope_changed|awaiting_user|external_block
                      --ref REF [--question TEXT] [--evidence FILE]
      Release this prompt's continuation guard. External blocks need observed
      failure, bounded recovery and no remaining independent work in FILE.

Records outside Git, for this machine only: runs/, checks/, loop.json,
loop-start.patch, decisions.jsonl, verification/ and direct/ under .genesis/edd/NAME/.
Committed with the change: the Spec folder with its handoffs and
exports.jsonl, the packages, spec-drafts/, baseline-expectations.json,
review.json, confirmed.json, reports/, accepted.json, direct.json and
direct-accepted.json.
Local Docker runs need Harbor 0.27.0 and Docker. InstaBox uses a Genesis Cloud session (edd cloud login).
Genesis Map is a separate tool, installed beside Genesis EDD and optional.
`;

// The options every command of a group may take, by action.
const OPTIONS = {
  parallel: {
    start: {}, status: {},
    candidate: { spec: { type: 'string' }, runtime: { type: 'string' }, replaces: { type: 'string' } },
    seal: { spec: { type: 'string' }, runtime: { type: 'string' }, replaces: { type: 'string' } },
  },
  spec: {
    new: { mode: { type: 'string' }, map: { type: 'string' }, adopt: { type: 'boolean' }, base: { type: 'string' }, 'base-by': { type: 'string' }, 'base-ref': { type: 'string' } },
    confirm: { rules: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' }, quote: { type: 'string' }, delegated: { type: 'boolean' } },
    base: { commit: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' } },
    import: { handoff: { type: 'string' } },
    remap: { map: { type: 'string' } },
    instructions: {}, status: {}, validate: {}, export: {},
  },
  eval: {
    audit: { draft: { type: 'boolean' }, 'case-file': { type: 'string' }, controls: { type: 'string' } },
    design: { draft: { type: 'boolean' }, 'case-file': { type: 'string' }, write: { type: 'boolean' } },
    environment: { draft: { type: 'boolean' }, env: { type: 'string' }, replay: { type: 'string' },
      origin: { type: 'string' }, cache: { type: 'string' } },
    new: { draft: { type: 'boolean' }, 'trace-input': { type: 'string' }, journey: { type: 'boolean' }, 'case-file': { type: 'string' }, 'case-brief': { type: 'boolean' }, preflight: { type: 'boolean' }, cloud: { type: 'boolean' } },
    validate: { env: { type: 'string' } }, review: { full: { type: 'boolean' }, template: { type: 'string' }, combine: { type: 'boolean' } }, rebind: { runtime: { type: 'string' } },
    'lint-part': { part: { type: 'string' } },
    sync: { case: { type: 'string', multiple: true }, part: { type: 'string' } },
    plan: { 'group-size': { type: 'string' } },
    check: { env: { type: 'string' }, 'plan-upload': { type: 'boolean' }, 'seed-repairs': { type: 'string' }, 'repair-of': { type: 'string' }, 'approved-plan': { type: 'string' }, 'confirmed-unaccepted': { type: 'string', multiple: true }, 'authorize-upload': { type: 'boolean' }, case: { type: 'string', multiple: true }, timeout: { type: 'string' }, jobs: { type: 'string' }, yes: { type: 'boolean' }, 'allow-env': { type: 'string', multiple: true },
      'keep-logs': { type: 'boolean' }, full: { type: 'boolean' } },
    confirm: {
      evaluator: { type: 'boolean' }, verdicts: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' }, reason: { type: 'string' }, tier: { type: 'string' },
      attempts: { type: 'string' }, agent: { type: 'string' }, model: { type: 'string' }, 'max-iterations': { type: 'string' }, 'max-minutes': { type: 'string' },
      'max-cost': { type: 'string' }, 'start-loop': { type: 'boolean' }, 'stop-on-stuck': { type: 'boolean' }, 'judge-gating': { type: 'string', multiple: true }, 'accept-verdict': { type: 'string', multiple: true }, 'accept-reason': { type: 'string', multiple: true },
      full: { type: 'boolean' },
    },
  },
  run: {
    'prepare-launch': { 'model-provider': { type: 'string' }, 'model-base-url': { type: 'string' }, 'model-env': { type: 'string' },
      'model-name': { type: 'string' }, baseline: { type: 'boolean' }, expect: { type: 'string' }, attempts: { type: 'string' }, timeout: { type: 'string' } },
    verify: { env: { type: 'string' }, 'authorize-upload': { type: 'boolean' }, proposal: { type: 'string' }, refresh: { type: 'boolean' }, input: { type: 'string' }, timeout: { type: 'string' }, defer: { type: 'string' }, 'allow-env': { type: 'string' },
      'probe-seeds': { type: 'string' }, 'plan-upload': { type: 'boolean' }, 'approved-plan': { type: 'string' } },
    start: {
      env: { type: 'string' }, 'authorize-upload': { type: 'boolean' }, 'browser-origin': { type: 'string' },
      'plan-upload': { type: 'boolean' }, 'approved-plan': { type: 'string' },
      'model-provider': { type: 'string' }, 'model-source': { type: 'string' }, 'model-config': { type: 'string' },
      'model-base-url': { type: 'string' }, 'model-env': { type: 'string' }, 'model-name': { type: 'string' },
      baseline: { type: 'boolean' }, unavailable: { type: 'string' }, expect: { type: 'string' }, 'at-start': { type: 'boolean' }, trial: { type: 'boolean' },
      case: { type: 'string', multiple: true }, attempts: { type: 'string' }, agent: { type: 'string' }, model: { type: 'string' }, timeout: { type: 'string' },
      yes: { type: 'boolean' }, 'allow-env': { type: 'string', multiple: true }, 'without-env': { type: 'string', multiple: true }, 'retry-after': { type: 'string' }, 'approved-by': { type: 'string' }, ref: { type: 'string' },
      'all-packages': { type: 'boolean' }, jobs: { type: 'string' }, affected: { type: 'boolean' }, result: { type: 'boolean' },
    },
    list: { side: { type: 'string' } },
    show: { run: { type: 'string' } },
    reconcile: { run: { type: 'string' }, 'recover-results': { type: 'boolean' } },
    resume: { run: { type: 'string' }, plan: { type: 'boolean' }, 'authorize-upload': { type: 'boolean' },
      'approved-plan': { type: 'string' }, 'approved-by': { type: 'string' }, ref: { type: 'string' }, result: { type: 'boolean' } },
    compare: { run: { type: 'string' }, against: { type: 'string' } },
    cleanup: { run: { type: 'string' } },
  },
  loop: {
    start: { 'max-technical-runs': { type: 'string' }, 'max-iterations': { type: 'string' }, 'max-minutes': { type: 'string' }, 'max-cost': { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' },
      direct: { type: 'boolean' }, runner: { type: 'string', multiple: true }, 'budget-runs': { type: 'string' } },
    status: { full: { type: 'boolean' }, all: { type: 'boolean' }, direct: { type: 'boolean' } },
    report: { run: { type: 'string' } },
    review: { run: { type: 'string' }, answers: { type: 'string' }, reviewer: { type: 'string' }, by: { type: 'string' } },
    accept: { run: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' }, full: { type: 'boolean' }, direct: { type: 'boolean' }, judge: { type: 'string', multiple: true } },
    decline: { by: { type: 'string' }, ref: { type: 'string' }, reason: { type: 'string' }, direct: { type: 'boolean' } },
    end: { reason: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' }, direct: { type: 'boolean' } },
    budget: { 'max-technical-runs': { type: 'string' }, 'max-iterations': { type: 'string' }, 'max-minutes': { type: 'string' }, 'max-cost': { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' },
      direct: { type: 'boolean' }, runs: { type: 'string' } },
    dispute: { check: { type: 'string' }, evidence: { type: 'string' }, resolve: { type: 'string' }, ruling: { type: 'string' }, by: { type: 'string' }, ref: { type: 'string' } },
    tests: { command: { type: 'string' }, 'exit-code': { type: 'string' }, summary: { type: 'string' },
      direct: { type: 'boolean' }, run: { type: 'string' }, lines: { type: 'string', multiple: true }, bind: { type: 'string', multiple: true }, 'at-base': { type: 'boolean' }, keep: { type: 'string', multiple: true }, 'allow-env': { type: 'string', multiple: true },
      timeout: { type: 'string' } },
  },
  change: {
    abandon: { by: { type: 'string' }, ref: { type: 'string' }, reason: { type: 'string' } },
  },
};

// The project a command works on (--repo, else the working directory),
// refused when it holds this CLI.
function projectOf(value) {
  const repo = projectRoot(value ?? '.');
  try { assertOutsideRepo(repo); } catch (error) {
    // Without --repo the project is the working directory, which may be a
    // folder above the project rather than the project itself.
    if (value === undefined && error?.code === 'RUNTIME_INSIDE_PROJECT') {
      const hint = ` No --repo was given, so the project is the working directory ${path.resolve(repo)}: pass --repo with the project's folder, or run from inside the project.`;
      error.message += hint;
      for (const gap of error.gaps ?? []) gap.message += hint;
    }
    throw error;
  }
  return repo;
}

const number = (value) => (value === undefined ? undefined : Number(value));

// The phase of the change's latest loop as it stands before an export or an
// import: null when no loop has started (loop status refuses with
// loop_missing only), undefined when its status cannot be read.
function phaseBefore(repo, name) {
  let status;
  try { status = loopStatus(repo, name); } catch (error) {
    const noLoop = Array.isArray(error?.gaps) && error.gaps.length > 0 && error.gaps.every((gap) => gap?.code === 'loop_missing');
    return noLoop ? null : undefined;
  }
  if (!status?.loop) return null;
  try { return loopPhase(status); } catch { return undefined; }
}

// A refusal the CLI's dispatch makes itself, in the shape of the others.
function dispatchBlocked(message, code, owner, facts = {}) {
  return Object.assign(new Error(message), { code: 'LOOP_INPUT_BLOCKED', gaps: [{ code, kind: owner === 'user' ? 'business' : 'artifact', owner, layer: 'loop', message, ...facts }] });
}

// Refused while the change's direct loop is live: the eval path's
// confirmation and loop start.
function refuseWhileDirect(repo, name, what) {
  if (!directLive(repo, name)) return;
  const loop = readDirect(repo, name);
  throw dispatchBlocked(`${what} is refused while the direct loop started at ${loop.started_at} is live. The user ends or declines it first (\`loop end\`, \`loop decline\`).`,
    'direct_loop_live', 'user', { direct_loop: loop.id });
}

// What an export or an import does to a live direct loop: a new export ends
// it (export_changed), and the result says so in ends_loop and must_show.
function endedByExport(repo, name, result) {
  const loop = readDirect(repo, name);
  if (loop?.state !== 'live' || !result?.id || loop.export?.id === result.id) return result;
  const ended = endDirect(repo, name, { kind: 'export_changed', reason: `The export changed from ${loop.export?.id} to ${result.id}.` });
  return { ...result, ends_loop: true, direct_loop_ended: ended,
    must_show: { ...result.must_show, loop_ended: [...(result.must_show?.loop_ended ?? []), { kind: 'direct', started_at: ended.started_at, export: ended.export }] } };
}

// Options of the direct loop that an eval loop command does not take, and
// the reverse.
const DIRECT_ONLY = ['direct', 'runner', 'budget-runs', 'judge', 'runs', 'lines', 'bind', 'at-base', 'keep', 'allow-env', 'timeout'];
const EVAL_ONLY = { accept: ['run'], tests: ['command', 'exit-code', 'summary'], budget: ['max-iterations', 'max-minutes', 'max-cost'],
  start: ['max-iterations', 'max-minutes', 'max-cost'] };
function onlyOptions(values, keys, where) {
  const given = keys.filter((key) => values[key] !== undefined && key !== 'direct');
  if (given.length) throw new Error(`${given.map((key) => `--${key}`).join(', ')} ${given.length === 1 ? 'is' : 'are'} not taken by ${where}.`);
}

// The loop commands: the direct loop's when --direct is given or the
// change's latest loop is direct (see routesToDirect), else the eval loop's
// as before.
function directLoop(repo, name, action, values, tests) {
  const explicit = values.direct === true;
  if (action === 'start') {
    if (!explicit) return undefined;
  } else if (action === 'tests') {
    if (!explicit && values.run === undefined && values.bind === undefined && !directLive(repo, name)) return undefined;
  } else if (!['status', 'accept', 'decline', 'end', 'budget'].includes(action) || !routesToDirect(repo, name, explicit)) {
    return undefined;
  }
  onlyOptions(values, EVAL_ONLY[action] ?? [], 'the direct loop');
  if (action === 'start') return startDirect(repo, name, { by: values.by, ref: values.ref, runners: values.runner ?? [], budgetRuns: values['budget-runs'] });
  if (action === 'tests') {
    return runDirectTests(repo, name, { run: values.run, bind: values.bind ?? [], lines: values.lines ?? [], tests, atBase: values['at-base'] === true, keep: values.keep ?? [], allowEnv: values['allow-env'] ?? [],
      timeout: values.timeout === undefined ? undefined : Number(values.timeout) });
  }
  if (action === 'status') return directStatus(repo, name, { full: values.full === true || values.all === true });
  if (action === 'accept') return acceptDirect(repo, name, { by: values.by, ref: values.ref, judge: values.judge ?? [], full: values.full === true });
  if (action === 'decline') return declineDirect(repo, name, { by: values.by, ref: values.ref, reason: values.reason });
  if (action === 'end') return endDirectLoop(repo, name, { by: values.by, ref: values.ref, reason: values.reason });
  return budgetDirect(repo, name, { runs: values.runs, by: values.by, ref: values.ref });
}

function nextRun(repo, name, includeCommand = false) {
  const env = changeEnvironment(repo, name);
  const command = ['run', 'start', name, '--repo', repo];
  if (!env) return runEnvironmentChoice(includeCommand ? command : undefined);
  return { env, command: [...command, ...(env === 'instabox' ? ['--authorize-upload'] : ['--env', env])],
    ...(env === 'instabox' ? { needs: ['upload_authorization'] } : {}) };
}

function executionOptions(repo, name, values, start = false) {
  const planned = start && (values['plan-upload'] || values['approved-plan'] !== undefined);
  const env = start && values.env === 'daytona' ? values.env : changeEnvironment(repo, name, values.env) ?? (planned ? 'instabox' : undefined);
  if (planned && (values['plan-upload'] || !values['authorize-upload'] || env !== 'instabox')) {
    return { env, authorizeUpload: values['authorize-upload'] };
  }
  // Only the original explicit run start spelling grants one upload. Neither
  // the saved preference, --yes nor a previous approval can grant another.
  const authorizeUpload = values['authorize-upload'] === true || (start && !planned && values.env === 'instabox');
  if (authorizeUpload && env !== 'instabox') throw new Error('--authorize-upload requires a Cloud environment.');
  if (values.env !== undefined && env !== 'daytona') selectEnvironment(repo, name, env);
  if (env === 'instabox' && !authorizeUpload) {
    const error = cloudBlocked('upload_not_authorized');
    error.message = 'Cloud upload not authorized. Review the inputs and obtain approval before adding --authorize-upload.';
    Object.assign(error.gaps[0], { owner: 'user', message: error.message });
    throw error;
  }
  return { env, authorizeUpload };
}

// Read-only status of a change; it exits 0 whatever the change lacks.
function status(argv, stage, name) {
  const { values } = parseArgs({ args: argv, options: { repo: { type: 'string' }, env: { type: 'string' }, full: { type: 'boolean' } }, strict: true, allowPositionals: false });
  const repo = projectOf(values.repo);
  const result = stage ? checkWorkflow(repo, stage, name, values.env) : workflowStatus(repo, name, values.env);
  const shown = presentRunSuggestion(result);
  return values.full ? shown : shortStatus(shown);
}

// map install and map status: Genesis Map on this machine, for no project.
// --repo is taken and not read, since every other command takes it.
function mapTool(action, argv) {
  if (!['install', 'status'].includes(action)) throw new Error('map takes install or status; genesis-edd --help lists the commands.');
  const { values } = parseArgs({ args: argv, options: { repo: { type: 'string' }, ...(action === 'install' ? { agent: { type: 'string' }, auto: { type: 'boolean' } } : {}) },
    strict: true, allowPositionals: false });
  if (action === 'status') return mapStatus();
  if (values.agent !== undefined && !MAP_AGENTS.includes(values.agent)) throw new Error('--agent must be claude, codex, both or none.');
  const outcome = installMap({ agent: values.agent, automatic: values.auto === true });
  // The user's own retry exits 1 when it failed; the automatic attempt never does.
  if (outcome.state === 'failed' && values.auto !== true) process.exitCode = 1;
  return outcome;
}

// What init says of Genesis Map: the automatic attempt, made now unless one
// is on record, and must_show.map_tool when the user has not been told of it.
// An attempt made now is told from what it returned, not from its record,
// which a package folder that cannot be written does not keep.
function mapAtInit(result, agent, noMap) {
  const untold = takeMapNotice();
  const outcome = installMap({ agent, automatic: true, skip: noMap ? 'skipped_by_flag' : null });
  const made = outcome.retried !== false;
  if (made) markMapAnnounced();
  const notice = made && mapNoticeDue(outcome) ? outcome : untold;
  return { ...result, map_tool: outcome, ...(notice ? { must_show: { ...result.must_show, map_tool: notice } } : {}) };
}

// The one place a result leaves the CLI. After an automatic attempt to
// install Genesis Map that did or could not do something, the first command
// whose result is an object carries it, once, under must_show.map_tool. A
// command that fails, or whose result is no object, leaves it for the next.
export function main(given) {
  // --repo may also come before the command.
  const argv = given[0] === '--repo' && given.length > 2 ? [...given.slice(2), '--repo', given[1]]
    : given[0]?.startsWith('--repo=') ? [...given.slice(1), given[0]] : given;
  const result = dispatch(argv);
  const [command] = argv;
  if (command === 'run' && argv[1] === 'start' && result?.status === 'preview') return result;
  if (command === 'workflow' && argv[1] === 'route') return result;
  if (command === 'run' && argv[1] === 'launch') return result; // asynchronous local confirmation
  if (['map', 'init', 'prepare', 'inspect', 'catalog', 'intake', '--version'].includes(command)
      || command === 'cloud' && ['login', 'status', 'logout'].includes(argv[1]) || process.exitCode) return result;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  if (result.must_show !== undefined && (result.must_show === null || typeof result.must_show !== 'object' || Array.isArray(result.must_show))) return result;
  const notice = takeMapNotice();
  return notice ? { ...result, must_show: { ...result.must_show, map_tool: notice } } : result;
}

function dispatch(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(help); return; }
  if (argv.length === 1 && argv[0] === '--version') return { version: VERSION, openspec: '2.4.1' };
  const [command, action, name] = argv;
  if (command === 'run' && action === 'launch') {
    if (argv.length !== 3) throw new Error('Use run launch ID in an interactive terminal.');
    return launch(name, startRun).then(result => {
      if (result.execution_status !== 'completed') process.exitCode = 1;
      return result;
    });
  }
  if (command === 'map') return mapTool(action, argv.slice(2));
  if (command === 'evaluate' || command === 'evaluate-only') {
    return Promise.resolve(evaluateOnlyMain(argv.slice(1))).then((result) => {
      if (result?.status === 'blocked') process.exitCode = 1;
      return result;
    });
  }
  if (command === 'cloud') {
    const result = cloudMain(argv.slice(1));
    if (result?.status === 'blocked') process.exitCode = 1;
    return result;
  }
  if (command === 'twin' || command === 'twin-only') {
    return twinOnlyMain(argv.slice(1)).then((result) => {
      if (result?.status === 'blocked') process.exitCode = 1;
      return result;
    });
  }
  if (command === 'replay') {
    const { values } = parseArgs({ args: argv.slice(2), strict: true, allowPositionals: false, options: {
      repo: { type: 'string' }, origin: { type: 'string' }, approved: { type: 'boolean' },
      path: { type: 'string', multiple: true }, input: { type: 'string' }, digest: { type: 'string' },
      world: { type: 'string' }, base: { type: 'string' }, cache: { type: 'string' },
    } });
    return replayCommand(action, values);
  }
  if (command === 'model') {
    let values;
    try {
      ({ values } = parseArgs({ args: argv.slice(2), strict: true, allowPositionals: false, options: {
        repo: { type: 'string' }, ...(action === 'inspect' ? {} : { provider: { type: 'string' },
          ttl: { type: 'string' }, stdin: { type: 'boolean' }, shared: { type: 'boolean' } }),
      } }));
    } catch {
      throw new Error('Invalid model command. Provide keys only through the hidden prompt or a private pipe.');
    }
    const repo = projectOf(values.repo);
    return action === 'inspect' ? inspectModel(repo) : modelAccess(repo, action, values);
  }
  if (command === 'browser') {
    const { values } = parseArgs({ args: argv.slice(2), strict: true, allowPositionals: false, options: {
      repo: { type: 'string' }, origin: { type: 'string' }, consent: { type: 'boolean' }, request: { type: 'string' },
    } });
    const result = browserControl(action, values);
    if (result.status === 'unavailable') process.exitCode = 1;
    return result;
  }
  if (command === 'eval' && action === 'inspect') {
    const { values } = parseArgs({ args: argv.slice(2), strict: true, allowPositionals: false, options: {
      repo: { type: 'string' }, receipts: { type: 'string' },
    } });
    if (!values.receipts) throw new Error('eval inspect requires --receipts FILE.');
    let input;
    try { input = JSON.parse(readFileSync(path.resolve(values.repo ?? '.', values.receipts), 'utf8')); }
    catch { throw new Error('Expected a readable JSON receipt projection.'); }
    const result = inspectObservedSubject(input);
    if (result.status !== 'matched') process.exitCode = 1;
    return { ...result, advisory: true, verdict: null };
  }
  if (command === 'eval' && action === 'catalog') {
    const { values } = parseArgs({ args: argv.slice(2), strict: true, allowPositionals: false, options: {
      repo: { type: 'string' }, cloud: { type: 'boolean' }, service: { type: 'string', multiple: true },
    } });
    const catalog = values.cloud ? cloudCatalog() : localCatalog(kitDirectory(projectOf(values.repo)));
    if (values.cloud && catalog.status !== 'available') {
      process.exitCode = 1;
      return catalog;
    }
    if (values.service) {
      const missing = values.service.filter((name) => !Object.hasOwn(catalog.services, name));
      catalog.services = Object.fromEntries(Object.entries(catalog.services).filter(([name]) => values.service.includes(name)));
      if (missing.length) { catalog.missing = missing; process.exitCode = 1; }
    }
    return catalog;
  }
  if (command === 'workflow') {
    if (action === 'route') {
      const { values } = parseArgs({ args: argv.slice(2), options: { stdin: { type: 'boolean' }, repo: { type: 'string' } },
        strict: true, allowPositionals: false });
      if (!values.stdin) throw new Error('Use workflow route --stdin with the request as plain text.');
      return routeUserPrompt(readFileSync(0, 'utf8'));
    }
    if (['follow', 'pause'].includes(action)) {
      const { values } = parseArgs({ args: argv.slice(3), options: {
        repo: { type: 'string' }, session: { type: 'string' }, scope: { type: 'string' }, ref: { type: 'string' },
        reason: { type: 'string' }, question: { type: 'string' }, evidence: { type: 'string' },
      }, strict: true, allowPositionals: false });
      const repo = projectOf(values.repo);
      return action === 'follow' ? followTask(repo, name, values) : pauseTask(repo, name, values);
    }
    // workflow status NAME, workflow check NAME, or workflow check STAGE NAME.
    if (!['status', 'check'].includes(action) || !name || name.startsWith('-')) throw new Error('workflow takes status NAME, or check [STAGE] NAME, and the name of a change.');
    const staged = action === 'check' && argv[3] && !argv[3].startsWith('-');
    return staged ? status(argv.slice(4), name, argv[3]) : status(argv.slice(3), null, name);
  }
  // Earlier releases took a stage name as the command; it reads the status.
  if (['write-eval', 'run-eval', 'loop-and-implement'].includes(command)) {
    if (!action || action.startsWith('-')) throw new Error(`${command} NAME reads the workflow status of a change, and takes its name.`);
    return status(argv.slice(2), command, action);
  }
  if (command === 'catalog') {
    const { positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { repo: { type: 'string' } } });
    if (positionals.length > 1) throw new Error('catalog takes at most one service id.');
    return mockCatalog(positionals.length ? positionals : undefined);
  }
  if (command === 'inspect') {
    const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { repo: { type: 'string' } } });
    if (positionals.length > 1) throw new Error('inspect takes at most one change name.');
    return inspectProject(projectOf(values.repo), positionals[0]);
  }
  if (command === 'intake') {
    const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: {
      agent: { type: 'string' }, share: { type: 'string', multiple: true }, repo: { type: 'string' }, mode: { type: 'string' }, env: { type: 'string' }, timeout: { type: 'string' }, 'allow-env': { type: 'string' },
    } });
    if (positionals.length !== 1) throw new Error('intake requires one request file relative to --repo.');
    const result = intake(projectRoot(values.repo ?? '.'), positionals[0], { mode: values.mode, env: values.env,
      timeout: number(values.timeout), allowEnv: values['allow-env'], agent: values.agent, share: values.share });
    const finish = (outcome) => {
      if (['needs_input', 'blocked'].includes(outcome.status) || outcome.verdict === 'fail') process.exitCode = 1;
      return outcome;
    };
    return values.agent ? result.then(finish) : finish(result);
  }
  if (command === 'prepare') {
    const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: {
      repo: { type: 'string' }, env: { type: 'string' }, runtime: { type: 'string' }, proposal: { type: 'string' }, 'node-version': { type: 'string' },
      interface: { type: 'string' }, service: { type: 'string', multiple: true }, harness: { type: 'boolean' }, refresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    } });
    if (positionals.length > 1) throw new Error('prepare takes at most one change name.');
    const repo = projectOf(values.repo);
    const [change] = positionals;
    const env = normalizeEnvironment(values.env);
    if (env && !change) throw new Error('prepare --env requires a change name.');
    if (values.proposal !== undefined) {
      if (!change || ['runtime', 'node-version', 'interface', 'service'].some((key) => key in values)) throw new Error('Use prepare NAME --proposal FILE without runtime overrides.');
      const result = hostProposal(repo, change, values.proposal, { harness: values.harness, refresh: values.refresh });
      if (result.status === 'needs_input') process.exitCode = 1;
      return result;
    }
    const result = prepareProject(repo, { name: change, handoff: change === undefined ? null : requireSpec(repo, change),
      runtime: values.runtime, nodeVersion: values['node-version'], protocol: values.interface,
      services: values.service, harness: values.harness, refresh: values.refresh, dryRun: values['dry-run'] });
    if (result.status === 'needs_input') process.exitCode = 1;
    else if (env && !values['dry-run']) selectEnvironment(repo, change, env);
    return result;
  }
  const init = command === 'init';
  const group = OPTIONS[command];
  if (!init && (!group || !Object.hasOwn(group, action ?? '') || !name || name.startsWith('-'))) {
    throw new Error('Unknown command; genesis-edd --help lists the commands.');
  }
  const options = { repo: { type: 'string' },
    ...(init ? { mode: { type: 'string' }, agent: { type: 'string', default: 'both' }, 'no-map': { type: 'boolean' } } : group[action]) };
  // loop tests of a direct loop takes the test ids after --.
  let rest = argv.slice(init ? 1 : 3);
  let tests = [];
  if (command === 'loop' && action === 'tests' && rest.includes('--')) {
    tests = rest.slice(rest.indexOf('--') + 1);
    rest = rest.slice(0, rest.indexOf('--'));
  }
  const { values } = parseArgs({ args: rest, options, strict: true, allowPositionals: false });
  const repo = projectOf(values.repo);
  const withDirectSetup = (result, review = false) => {
    const setup = directSetup(repo, result.context?.project_mode ?? result.mode);
    if (!setup) return result;
    // Show the decision once, with a valid plan. Earlier steps only report
    // the fact so a new project can be prepared without extra prompts.
    if (!review) return { ...result, direct_setup: setup };
    return { ...result, must_show: { ...result.must_show, direct_setup: setup } };
  };
  // initProject itself installs nothing outside the project.
  if (init) return withDirectSetup(mapAtInit(initProject(repo, values.mode, values.agent), values.agent, values['no-map'] === true));
  const timeout = values.timeout === undefined || command === 'loop' ? undefined : Number(values.timeout);
  if (timeout !== undefined && !(timeout > 0)) throw new Error('--timeout is a number of minutes.');
  if (command === 'loop' && values.timeout !== undefined && !(Number(values.timeout) > 0)) throw new Error('--timeout is a number of seconds.');

  if (command === 'parallel') {
    const status = action === 'start' ? startParallel(repo, name) : action === 'status' ? parallelStatus(repo, name)
      : submitParallel(repo, name, action === 'seal' ? 'eval' : 'candidate', values);
    return status.state === 'ready_to_run' ? { ...status, next_run: nextRun(repo, name, true) } : status;
  }
  if (command === 'spec') {
    if (action === 'new') return withDirectSetup(newSpec(repo, name, values));
    if (action === 'confirm') return confirmSpec(repo, name, { rules: values.rules, by: values.by, ref: values.ref, quote: values.quote, delegated: values.delegated === true });
    if (action === 'base') {
      const phase = phaseBefore(repo, name);
      return rebaseSpec(repo, name, { commit: values.commit, by: values.by, ref: values.ref, loops: { eval: ['live', 'closing'].includes(phase), direct: directLive(repo, name) } });
    }
    if (action === 'import') return endedByExport(repo, name, importSpec(repo, name, { handoff: values.handoff, loopPhase: phaseBefore(repo, name) }));
    if (action === 'remap') return remapSpec(repo, name, { map: values.map });
    if (action === 'instructions') return specInstructions(repo, name);
    if (action === 'status') return specStatus(repo, name);
    if (action === 'export') return endedByExport(repo, name, exportSpec(repo, name, { loopPhase: phaseBefore(repo, name) }));
    const result = validateSpec(repo, name);
    if (!result.valid) process.exitCode = 1;
    const { specs, ...summary } = result;
    return withDirectSetup({ ...summary, specs: specs.map(({ content, ...spec }) => spec) }, result.valid);
  }

  if (command === 'eval') {
    if (action === 'audit') {
      const result = auditJourney(repo, name, { caseFile: values['case-file'], draft: values.draft, controls: values.controls });
      if (result.status === 'evidence_pending' || (values.controls && result.status !== 'controls_covered')) process.exitCode = 1;
      return result;
    }
    if (action === 'design') {
      const design = designJourney(repo, name, { caseFile: values['case-file'], draft: values.draft, write: values.write });
      if (values['case-file'] !== undefined) return design;
      const access = inspectModel(repo);
      return access.must_decide ? { ...design, model_access: access } : design;
    }
    if (action === 'environment') {
      const env = changeEnvironment(repo, name, values.env);
      const result = inspectEnvironment(repo, name, { ...values, env });
      if (values.env !== undefined) selectEnvironment(repo, name, env);
      if (result.status === 'environment_pending') process.exitCode = 1;
      return result;
    }
    if (action === 'new') {
      const cloud = values.cloud || Boolean((values['case-file'] || values['case-brief']) && changeEnvironment(repo, name) === 'instabox');
      const result = newEval(repo, name, { draft: values.draft === true, traceInput: values['trace-input'], journey: values.journey === true,
        caseFile: values['case-file'], caseBrief: values['case-brief'], preflight: values.preflight, cloud });
      if (values.cloud && !values.preflight && !values['case-brief']) selectEnvironment(repo, name, 'instabox');
      if (values.preflight && !values['case-brief'] && (result.preflight.status !== 'checked' || (cloud ? result.preflight.cloud : result.preflight.local).status !== 'checked')) process.exitCode = 1;
      return result;
    }
    // eval review only reads, so it exits 0; eval confirm exits 1 on a refusal.
    if (action === 'review') {
      const result = reviewEval(repo, name);
      // The user's decisions as the combined verdicts leave them.
      if (values.combine) {
        const parallel = parallelActive(repo, name, result.spec);
        const combined = combineReview(repo, name, result);
        const reviewed = reviewEval(repo, name);
        const repair = reviewed.delivery.repair.map((issue) => ({
          ...issue, note: reviewed.lines.find((line) => line.package === issue.package && line.then === issue.then)?.review?.note,
        }));
        const ready = reviewed.delivery.state === 'ready' && !repair.length;
        return { ...combined, parallel, repair, ...(!ready ? { suggestion: null } : !parallel ? { next_run: nextRun(repo, name) } : {}),
          must_decide: reviewed.must_decide
          .map(({ code, package: item, then, reason, note, message }) => ({ code, ...(item ? { package: item } : {}), ...(then ? { then } : {}), why: reason ?? note ?? message })) };
      }
      const template = values.template === undefined ? null : writeTemplate(repo, values.template, result);
      return values.full ? result : shortReview(result, { template });
    }
    if (action === 'confirm') {
      refuseWhileDirect(repo, name, 'eval confirm');
      const result = confirmEval(repo, name, { evaluator: values.evaluator === true, verdicts: values.verdicts, by: values.by, ref: values.ref, reason: values.reason, tier: values.tier, agent: values.agent,
        model: values.model, attempts: number(values.attempts), iterations: number(values['max-iterations']), minutes: number(values['max-minutes']),
        maxCost: number(values['max-cost']), startLoop: values['start-loop'] === true, stopOnStuck: values['stop-on-stuck'] === true,
        judgeGating: values['judge-gating'] ?? [], acceptVerdict: values['accept-verdict'] ?? [], acceptReason: values['accept-reason'] ?? [] });
      return { ...(values.full ? result : shortConfirm(result)), next_run: nextRun(repo, name) };
    }
    if (action === 'rebind') {
      const result = rebindEval(repo, name, values.runtime);
      if (result.stale?.length) process.exitCode = 1;
      return result;
    }
    if (action === 'lint-part') {
      const result = lintPart(repo, name, values.part);
      if (!result.ok) process.exitCode = 1;
      return result;
    }
    if (action === 'sync') {
      const result = syncEval(repo, name, { cases: values.case });
      if (values.part === undefined) {
        if (result.problems.length || result.generated.some((fixture) => fixture.unverified)
            || result.merged.some((item) => item.rule_problems.some((problem) => problem.code === 'stable_count_conflict'))) process.exitCode = 1;
        return result;
      }
      const part = syncPart(repo, name, result, values.part);
      if (!part.ok) process.exitCode = 1;
      return part;
    }
    if (action === 'plan') {
      const result = planEval(repo, name, { groupSize: values['group-size'] === undefined ? undefined : Number(values['group-size']) });
      if (result.errors.length) process.exitCode = 1;
      return result;
    }
    if (action === 'check') {
      const execution = values['plan-upload'] ? { env: changeEnvironment(repo, name, values.env) ?? 'instabox',
        planUpload: true, authorizeUpload: values['authorize-upload'] } : executionOptions(repo, name, values);
      const result = checkEval(repo, name, { ...execution, seedRepairs: number(values['seed-repairs']), repairOf: values['repair-of'], approvedPlan: values['approved-plan'], confirmedUnaccepted: values['confirmed-unaccepted'], case: values.case, timeout, jobs: number(values.jobs), yes: values.yes, allowEnv: values['allow-env'],
        keepLogs: values['keep-logs'] === true });
      if (result.status === 'preview') return result;
      if (!result.passed) process.exitCode = 1;
      return values.full ? result : shortCheck(result);
    }
    const result = validateEval(repo, name, { proofProvider: changeEnvironment(repo, name, values.env) });
    if (!result.valid) process.exitCode = 1;
    return result;
  }

  if (command === 'run') {
    if (action === 'prepare-launch') return prepareLaunch(repo, name, values);
    if (action === 'verify') {
      const probe = { seedFile: values['probe-seeds'], planUpload: values['plan-upload'], approvedPlan: values['approved-plan'] };
      const execution = () => probe.planUpload
        ? { env: changeEnvironment(repo, name, values.env) ?? 'instabox', authorizeUpload: values['authorize-upload'] }
        : executionOptions(repo, name, values);
      if (values.proposal !== undefined) {
        if ('input' in values || 'defer' in values) throw new Error('Use --proposal instead of --input or --defer.');
        const result = hostProposal(repo, name, values.proposal, { verify: true, ...execution(), ...probe, refresh: values.refresh, timeout, allowEnv: values['allow-env'] });
        if (!['verified', 'preview'].includes(result.status)) process.exitCode = 1;
        return result;
      }
      if (values.refresh) throw new Error('--refresh requires --proposal.');
      const backend = values.defer === undefined ? execution()
        : { env: values.env, authorizeUpload: values['authorize-upload'] };
      const result = startRun(repo, name, { mode: 'verify', ...backend, ...probe, input: values.input, defer: values.defer, timeout, allowEnv: values['allow-env'] });
      if (result.status === 'blocked') process.exitCode = 1;
      return result;
    }
    if (action === 'list') return listRuns(repo, name, { side: values.side });
    if (action === 'resume') {
      if (!values.run || values.plan && values['authorize-upload']) throw new Error('Specify --run ID; --plan cannot authorize uploads.');
      const result = startRun(repo, name, { resume: values.run, preview: values.plan, authorizeUpload: values['authorize-upload'],
        approvedPlan: values['approved-plan'], approvedBy: values['approved-by'], ref: values.ref, result: values.result });
      if (!['completed', 'preview'].includes(result.execution_status)) process.exitCode = 1;
      return result;
    }
    if (action === 'reconcile') return reconcileRun(repo, name, { run: values.run, recover: values['recover-results'] });
    if (action === 'show') return showRun(repo, name, { run: values.run });
    if (action === 'compare') return compareRuns(repo, name, { run: values.run, against: values.against });
    if (action === 'cleanup') {
      const result = cleanupRun(repo, name, { run: values.run });
      if (result.errors?.length) process.exitCode = 1;
      return result;
    }
    if (['model-provider', 'model-source', 'model-config', 'model-base-url', 'model-env', 'model-name'].some((key) => values[key] !== undefined) && !['cloud', 'instabox'].includes(values.env)) {
      throw new Error('Select --env cloud --authorize-upload or --env instabox explicitly for model access.');
    }
    if (values['browser-origin'] !== undefined && values.env !== 'instabox') {
      throw new Error('Select --env instabox explicitly when granting --browser-origin.');
    }
    const execution = values.unavailable === undefined ? executionOptions(repo, name, values, true) : {};
    if (execution.env === undefined && values.unavailable === undefined) {
      process.exitCode = 2;
      return { execution_status: 'awaiting_environment', ...runEnvironmentChoice(argv) };
    }
    const { 'model-provider': modelProvider, 'model-source': modelSource, 'model-config': modelConfig, 'model-base-url': modelBaseUrl, 'model-env': modelEnv, 'model-name': modelName, 'browser-origin': browserOrigin, 'at-start': atStart, 'allow-env': allowEnv, 'without-env': withoutEnv, 'approved-by': approvedBy, 'retry-after': retryAfter, 'all-packages': allPackages,
      'plan-upload': planUpload, 'approved-plan': approvedPlan, ...rest } = values;
    delete rest['authorize-upload'];
    const result = startRun(repo, name, { ...rest, ...execution, modelProvider, modelSource, modelConfig, modelBaseUrl, modelEnv, modelName, browserOrigin, timeout, attempts: number(values.attempts), jobs: number(values.jobs), atStart: atStart === true, trial: values.trial === true,
      planUpload, approvedPlan, approvedBy, retryAfter, ref: values.ref, allowEnv, withoutEnv, allPackages: allPackages === true });
    if (!['completed', 'not_run'].includes(result.execution_status)) process.exitCode = 1;
    return result;
  }

  if (command === 'loop') {
    if (values.direct && values['max-technical-runs'] !== undefined) throw new Error('--max-technical-runs is for an eval loop only.');
    const direct = directLoop(repo, name, action, values, tests);
    if (direct !== undefined) return direct;
    onlyOptions(values, DIRECT_ONLY, 'an eval loop; a direct loop takes them (loop start --direct)');
    if (tests.length) throw new Error('Test ids after -- are for a direct loop; an eval loop records the project\'s tests with --command and --exit-code.');
    const budget = { technicalRuns: number(values['max-technical-runs']), maxIterations: number(values['max-iterations']), maxMinutes: number(values['max-minutes']), maxCost: number(values['max-cost']) };
    if (action === 'start') {
      refuseWhileDirect(repo, name, 'loop start');
      return startLoop(repo, name, { technicalRuns: budget.technicalRuns, iterations: budget.maxIterations, minutes: budget.maxMinutes, maxCost: budget.maxCost, by: values.by, ref: values.ref });
    }
    if (action === 'report') return writeReport(repo, name, { run: values.run });
    if (action === 'review') return reviewLoop(repo, name, { run: values.run, answers: values.answers, reviewer: values.reviewer, by: values.by });
    if (action === 'accept') {
      const result = acceptLoop(repo, name, { run: values.run, by: values.by, ref: values.ref });
      return values.full || result.accepted?.parallel ? result : shortAccept(result);
    }
    if (action === 'decline') return declineLoop(repo, name, { by: values.by, ref: values.ref, reason: values.reason });
    if (action === 'end') return endLoop(repo, name, { reason: values.reason, by: values.by, ref: values.ref });
    if (action === 'budget') return budgetLoop(repo, name, { ...budget, by: values.by, ref: values.ref });
    if (action === 'dispute') {
      return disputeLoop(repo, name, { check: values.check, evidence: values.evidence, resolve: values.resolve, ruling: values.ruling, by: values.by, ref: values.ref });
    }
    if (action === 'tests') return recordTests(repo, name, { command: values.command, exitCode: number(values['exit-code']), summary: values.summary });
    const result = loopStatus(repo, name);
    return values.full || values.all ? result : shortLoopStatus(result);
  }

  if (command === 'change' && action === 'abandon') {
    // The live direct loop ends with the change, once the abandonment is recorded.
    const result = abandonChange(repo, name, { by: values.by, ref: values.ref, reason: values.reason });
    const ended = endDirect(repo, name, { kind: 'change_abandon', reason: values.reason, by: values.by, ref: values.ref });
    return ended ? { ...result, direct_loop_ended: ended } : result;
  }
  throw new Error('Unknown command; genesis-edd --help lists the commands.');
}
