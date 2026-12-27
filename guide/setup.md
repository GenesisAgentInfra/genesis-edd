# Setup

Options beyond the plugin install in the [README](../README.md): Docker and
Harbor, Genesis Map and how it is installed, installing from a checkout, and
updating.

## Continuing across stages

The plugin includes session hooks for supported Codex and Claude Code hosts.
When the coding agent binds a multi-stage development request with
`workflow follow`, the Stop hook checks the actual EDD state before the host
ends a turn. If authoring, recovery or implementation work remains, it gives
the agent a concrete continuation instruction, at most three times per user
prompt. It does not launch a new chat, run evals itself, grant approvals or
restart a disconnected client. User decisions, exhausted budgets and accepted
work still stop normally. A new message disarms the binding until its scope
has been reconciled; compaction preserves it. An actual unanswered question
or external block can be recorded with `workflow pause`.

Codex includes plugin files in each hook fingerprint. The packaged Codex
plugin installs pinned dependencies and records optional Genesis Map setup
under `~/.cache/genesis-edd/installs/`, outside the plugin and application.
This keeps the hook fingerprints stable across first use. Use a separate
application folder. If an older installation reports unsupported npm
executable links, update through the marketplace and start a new session.
Use `/hooks` in the Codex CLI to review this plugin's five lifecycle hooks.

Update the plugin and load it in a new session. If your host asks you to
trust the new hooks, review them there. Do not bypass its hook trust controls.
Hosts without enabled hooks and projects installed only from a checkout
still use the skills and `workflow status`, but have no automatic Stop guard.
`workflow follow` reports inactive when no current hook context exists.

Session tracking is stored outside the application in
`~/.cache/genesis-edd/sessions/`, expires after 24 hours of inactivity and is
removed on `SessionEnd`. `GENESIS_EDD_SESSION_HOME` can redirect that local
directory. It records scope and correction counts, not credentials or full
transcripts. Pause evidence is agent-reported; the guard cannot independently
prove a client outage. See the
[continuation contract](../skills/loop-and-implement/references/continuation.md)
for the commands, recovery rules and limits.

## Docker and Harbor

After write-eval, choose local Docker or hosted InstaBox. With no `--env`, `run start` returns those choices without executing. Pass `--env docker` for local runs. To run a sealed package in the cloud, use `--env instabox` and follow the [hosted runner setup](../skills/run-eval/references/runs.md#instabox). Package proof with `eval check` still uses local Harbor and Docker.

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
([harbor.md](../skills/write-eval/references/harbor.md#the-adapter)). Before the first run that calls a live
dependency, the estimate you confirm rests on the proofs, which never call
it, and says that it leaves the dependency's time out. A run shows a cost
only when the adapter reports one, and the estimate never holds one. A budget counts full runs and the minutes
runs spend in Docker, plus an optional cost cap when a package calls a model;
time spent waiting for you does not count.

## Genesis Map

[Genesis Map](https://github.com/GenesisAgentInfra/genesis) is a separate
tool that maps the business flows of a project. Installing Genesis EDD
installs it alongside, and it stays optional: the four EDD skills work on
their own, and no EDD command needs a map. To use one, map your project
before writing the spec. EDD saves a copy of the map with the spec so a final
change review can use the same business flows. A map from a Genesis change
review covers only the flows that review analyzed; the loop status, a final
review from it and the acceptance record say so.

### How it is installed

On first use, right after the npm dependencies, the plugin runs two commands,
once, and your agent tells you what they did:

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
  runs in. When you
  [install from a checkout](#install-into-one-project-from-a-checkout),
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

`map status` shows uv, the Map CLI and its version, each skill folder and
what EDD did. `map install [--agent claude|codex|both|none]` installs Genesis
Map or tries again, and prints what it wrote. EDD installs the commit it
pins and never upgrades a Genesis Map that is already there: to update or
remove it, follow the
[Genesis Map instructions](https://github.com/GenesisAgentInfra/genesis/blob/main/docs/install.md#update).
`workflow status` reports what it finds of Genesis Map under `machine.map`
and never as a gap.

### Map versions

Map coverage, source information and reviews based on a committed map require
Genesis Map commit `9c0c914` or later. EDD accepts older maps with coverage
marked `unknown` and freshness marked `unverified`. If `genesis map prepare`
rejects `--entries-from`, follow the
[Genesis Map update instructions](https://github.com/GenesisAgentInfra/genesis/blob/main/docs/install.md#update).

## Install into one project from a checkout

Use this for a coding agent without plugin support that reads skills from
`.agents/skills/` or `.claude/skills/`, or to pin a version per project. Do not
also install the plugin: the agent would see each skill twice.

You can ask your agent:

```text
Install Genesis EDD in this project from https://github.com/GenesisAgentInfra/genesis-edd.
Follow "Install into one project from a checkout" in its guide/setup.md.
```

Steps for the agent, or by hand. Keep the target project's absolute path.
Clone into a tools folder outside the project, or reuse an existing checkout;
the CLI refuses to judge a project that holds it:

```bash
git clone https://github.com/GenesisAgentInfra/genesis-edd.git
cd genesis-edd
npm ci --ignore-scripts
node cli/genesis-edd.js init --repo /absolute/path/to/your-project --mode existing --agent codex
```

- `--mode new` for a project without application code, `--mode existing` for
  an existing codebase.
- `--agent codex` writes `.agents/skills/`, `--agent claude` writes
  `.claude/skills/`, `--agent both` writes both.
- `init` also installs Genesis Map for the same agents, once per checkout, as
  described under [Genesis Map](#how-it-is-installed); its result says what
  it did under `map_tool`. `--no-map` skips it.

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

## Update

- **Claude Code:** run `/plugin marketplace update genesis-edd`, then start a
  new session. To update automatically, open `/plugin`, choose
  **Marketplaces**, select `genesis-edd` and enable auto-update. A plugin
  update arrives with a new plugin version.
- **Codex:** run `codex plugin marketplace upgrade genesis-edd`, then start a
  new session.
- **Existing project skill copies:** after updating the plugin, have the
  coding agent run `init` again through the new plugin's absolute launcher,
  preserving the project's mode. This refreshes `.agents/skills` and
  `.claude/skills` copies and their runtime pointers. Untouched shipped files
  upgrade; edited skill files are kept and listed under `conflicts`.
- **Checkout:** run `git pull` and `npm ci --ignore-scripts`, then run `init`
  again for each project. A shipped skill file you edited is left as it is
  and listed under `conflicts`, and a `LOCAL.md` is never touched; the
  launchers and their `runtime.json` are written again every time. Read its
  `warnings`: it names skill folders an earlier install committed.

Some versions change a file format or a default. Read the
[changelog](../CHANGELOG.md) before updating a project that has work in progress.
