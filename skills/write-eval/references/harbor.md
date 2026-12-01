# Harbor, as these packages use it

Harbor runs one package as one trial in local Docker. The CLI starts every
trial: `eval check` for proofs, and `run start` for trials, baselines and
loop runs, each recorded. What follows was checked with Harbor 0.27.0. For
anything else, `harbor run --help` on this machine is the contract.

## What happens in a trial

1. Harbor builds and starts the environment: `environment/Dockerfile`, or
   `environment/docker-compose.yaml` with a service named `main`.
2. It calls the agent: `setup`, then `run` with the text of `instruction.md`.
3. After the agent returns, it uploads `tests/` to `/tests` in `main` and runs
   `/tests/test.sh` there. Nothing under `tests/` exists in the container
   before that, so the agent cannot read it.
4. It reads `/logs/verifier/reward.json`. Everything the verifier writes under
   `/logs/verifier/` is kept with the trial.
5. It stops and removes the containers. The CLI hands Harbor a Compose file
   of its own after the package's, which sets `stop_grace_period: 0s` on
   `main` and on every other service the package's compose file declares.
   A container is then killed as soon as it is told to stop, where Docker
   would otherwise wait ten seconds for a process that ignores the signal. A
   service that needs time to shut down sets its own `stop_grace_period` in
   the package's compose file, and keeps it.

A package with steps repeats steps 2 and 3 for each step that `task.toml`
declares. The agent runs with that step's `instruction.md`, then Harbor lays
the step's `tests/` over `tests/` and runs that step's `test.sh`. Harbor
keeps what each step's verifier wrote under `steps/<step>/verifier/` of the
trial. EDD reads each check only from the step its `at` names, and compares
each step's reward with the gating checks at that step.

The verifier runs in `main`, so it sees what the agent left there and reaches
the other services by name. Harbor runs its own commands with `bash`, so use
a base image that has it.

## The environment

Two variables are set for every trial, and Harbor passes them to Compose:

| Variable | Is |
| --- | --- |
| `GENESIS_EDD_REPO` | the project root, or the rebuilt start code for a run `--at-start` |
| `GENESIS_EDD_HARNESS` | the project kit, `.genesis/edd/harness` |

A package must be identical before and after a change, or two runs cannot be
compared. So the application is never copied into a package. Build the image
from the project as it is when the trial starts, and take shared files from
the kit:

```yaml
# environment/docker-compose.yaml
services:
  main:
    build:
      context: ${GENESIS_EDD_REPO}
      dockerfile: .genesis/edd/harness/environment/Dockerfile
    environment:
      NOTIFY_API_URL: http://api:8080
    depends_on:
      api:
        condition: service_healthy
  api:
    image: python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c
    configs:
      - source: simulator
        target: /opt/simulator.py
    command: ["python", "/opt/simulator.py", "503"]
    healthcheck:
      test: ["CMD", "python", "-c", "from urllib.request import urlopen; urlopen('http://localhost:8080/health').close()"]
      interval: 1s
      retries: 20

configs:
  simulator:
    file: ${GENESIS_EDD_HARNESS}/environment/simulator.py
networks:
  default:
    internal: true
```

- Add `.genesis` to the project's `.dockerignore`. Without it, a build from
  the project root puts every package's expected results into the image.
  Add only that line, and create the file with just that line when there is
  none. The line keeps `.genesis` out only while no later line that starts
  with `!` takes a path under it back in, however that path is written
  (`!app/../.genesis/edd` is one), and a Dockerfile with an ignore
  file of its own (`<Dockerfile name>.dockerignore` beside it, which
  BuildKit reads in place of the project's) needs the line there too:
  `eval validate` reports either as `expected_results_exposed`, and
  likewise a build from the project root whose Dockerfile it cannot find
  because the path names a variable it does not resolve. Other
  exclusions change every Docker build of the project, so they are the
  user's call. Tell the user of one of them: a Dockerfile that copies the
  whole project root (`COPY . ...`) also copies `.git` unless
  `.dockerignore` leaves it out, and every commit, `git add` or refresh of
  Git's index then gives the image another ID while the code is the same,
  so `run start --affected` runs the package again (`build_changed`). A
  `.git` line avoids that, and adding it is the user's decision. The file
  decides what enters the image, so it counts as application code. When
  the packages build from the project root, add the `.genesis` line before
  `spec new`. Added later, it makes the baseline run on other code than
  `spec new` recorded, and `eval review` lists that for the user
  (`code_changed_before_baseline`). Tell the user before the baseline.
- Reach the project only through `${GENESIS_EDD_REPO}`. A baseline on the
  rebuilt start code points that variable at the rebuilt code. A path of your
  own into the project would read the working directory instead, and
  `run start --at-start` refuses it (`working_tree_read`). Do not set
  `GENESIS_EDD_REPO`, `GENESIS_EDD_HARNESS` or `HOME` under
  `[environment.env]` in `task.toml`: Harbor hands Compose that value in
  place of the one the CLI passes, so a path that names the variable is one
  the CLI cannot resolve, which `eval validate` reports for a build context
  or a mount.
- Give each stand-in a healthcheck, and let `main` wait for
  `service_healthy`.
- Name the image of a stand-in that is not built by digest
  (`name:tag@sha256:...`), as `api` above: an image named by tag alone keeps
  the package's build identity from deciding (`image_unpinned`, see
  [Images](#images)), and `run start --affected` then always runs the
  package.
- Keep everything inside the package's own Compose project. Packages run at
  the same time, each in a project of its own, and a package runs alone when
  its compose file publishes host ports, sets `container_name`, gives
  `main` or a service it builds a fixed image name, uses the host's network
  or that of a container named outside the package, gives a volume or a
  network a fixed name or takes an external one, or mounts a host path
  writable. Services reach each other by name without any of these.
- Keep the evidence where the agent cannot change it: in the stand-in
  service, on a volume that `main` mounts read-only, or, for the program's
  reply, in a directory of `main` only root can use, written by a recorder
  (see [The adapter](#the-adapter)).

`eval validate` reports `expected_results_exposed` for any environment file,
the package's or the kit's, that could hand the program, or a stand-in that
could pass it on, what decides its result:

- a build context, an additional build context, a bind mount, a config or a
  secret that holds the project root or a folder above it, or that reaches
  `.genesis/edd` or a `checks.json`. A mount of the project root is never
  filtered by `.dockerignore`.
- the host's Docker socket, mounted or handed over with `use_api_socket`;
- a COPY that takes `.genesis/edd` or the kit's `verifier/` into an image;
- a path given by a variable it cannot resolve;
- an `include` or `extends` whose files it does not read;
- text that names `checks.json`, `../tests` or `../solution`.

## Network

A package is sealed when neither the program nor a stand-in can reach the
outside during the trial. Every package must be sealed or declare a `live`
dependency, in both tiers, and the light tier needs every package sealed.
The CLI decides from the package's files, as Harbor 0.27.0 uses them. Harbor
merges the package's compose file after its own and keeps the network
settings written there. A package is sealed in one of two ways:

- **No stand-in services:** every service, usually `main` alone, has
  `network_mode: none`. `eval new` writes this for a new package:

  ```yaml
  # environment/docker-compose.yaml
  services:
    main:
      network_mode: none
  ```

  `main` still needs its image: an `environment/Dockerfile` beside it, or a
  `build` as in the example above.
- **Stand-in services:** every service joins only networks declared
  `internal: true`. A service without `networks` is on `default`, so declare
  `default` internal, as the example above does. Services reach each other
  by name, and nothing reaches the outside.

With a compose file, seal the package there and keep `network_mode` in
`task.toml` at `public`. `no-network` and `allowlist` in `task.toml` make
Harbor start an egress sidecar. That moves every service without network
settings of its own into the sidecar's network, so `main` no longer reaches a
stand-in by name. `no-network` with such stand-ins counts as sealed, with a
warning, and its runs usually end in an execution error. A package with only
a Dockerfile and `no-network` counts as sealed through that sidecar. The
sidecar needs kernel support and has not been checked on a real Harbor yet,
so prefer the compose file above.

These are not sealed:

- a service whose `network_mode` is anything but `none`, such as `host`,
  `bridge` or `service:…`;
- a service on a network that is not internal, or on an external one;
- a package with only a Dockerfile and `public`, the default of earlier
  versions;
- `allowlist`;
- a file that cannot be read or parsed, a `task.toml` that is no TOML
  among them;
- an `include`, or a service that `extends` another;
- a verifier with an environment of its own (`environment_mode` other than
  `"shared"`, or a `[verifier.environment]` table, in `task.toml` or in a
  step's): its containers are made from `tests/`, which is not read.

A stand-in that reaches the outside unseals the package too, because it
could pass requests on for `main`.

A program can reach a live dependency only from a package that is not
sealed, and declaring the dependency opens nothing: the CLI derives no
network setting from `checks.json`. Declare the dependency `live` there; the
change then takes the full tier. Then open the package yourself: keep
`network_mode` in `task.toml` at `public`, and in the compose file give the
service that calls the dependency, usually `main`, no network settings, so
that it joins the default network, which reaches the outside. A package
that declares `live` and still seals `main`, as the template's
`network_mode: none` does, stays sealed: its program cannot reach the
dependency, and nothing below names it.

A package opened that way is on a public network. During a trial its
program can reach any host the machine can reach, not only the dependency
it declares, and Genesis EDD neither limits nor records the hosts a run
calls. `eval review` says so to the user: the run plan under `must_show`
names every package whose files read as not sealed in `open_network`, with
what the CLI read that leaves each open, which is also in `tier.reasons`.
The open part may be another service than `main`, or something the CLI
could not read, so the message says that the package can reach any host and
claims nothing of `main` it did not read. Say it to the user in your own
words before they confirm.

`allowlist` with `allowed_hosts` in `task.toml` is Harbor's way to narrow
that, through the same egress sidecar as `no-network`. It has not been
checked on a real Harbor with these packages, so do not rely on it and do
not tell the user that it limits a package. The CLI counts a package with
`allowlist` as not sealed, checks nothing of the list, and names the package
in `open_network.allowlist`. The address of a model API is often known only
from a variable on the user's machine, which is not yours to read to fill
such a list.

Say in `Task.md` how the package is isolated. Sealing governs the trial
only: images are pulled and built before it applies, so a build can still
download dependencies.

## Host variables

A package takes a value from the machine, such as the key and the address
of a model its program calls, only as a host variable: its `task.toml`
declares the name, and the user allows it for each command that should pass
it. No value is ever written into the package, the kit or the project.

```toml
# task.toml
[environment.env]
MODEL_API_KEY = "${MODEL_API_KEY:-}"
MODEL_API_URL = "${MODEL_API_URL:-}"
```

```yaml
# environment/docker-compose.yaml
services:
  main:
    build:
      context: ${GENESIS_EDD_REPO}
      dockerfile: .genesis/edd/harness/environment/Dockerfile
    environment:
      MODEL_API_KEY: ${MODEL_API_KEY:-}
      MODEL_API_URL: ${MODEL_API_URL:-}
```

- **Declare each variable in an env table of `task.toml`**, under the name
  the program reads in production. Harbor resolves a value there only when
  the template is the whole of it, and reads `${NAME}` and
  `${NAME:-default}` only. It takes Compose's `${NAME-word}` for a variable
  named `NAME-word`, which the CLI refuses whatever is allowed
  (`host_env_unread`).
- **What counts as declared.** The CLI reads `task.toml` as TOML, as Harbor
  does, and takes for declared exactly what Harbor resolves from the host:
  a whole-value template in `[environment.env]`, in `[verifier.env]`, in the
  env table of a verifier's own environment, or in those of a step, and
  each template in a header of an MCP server under `[environment]`. A name
  in a comment, or in a table Harbor does not hand the evaluated agent,
  such as `[solution.env]`, declares nothing: it is neither withheld nor
  recorded, and no run is refused for it. Neither does a name inside a
  longer text of `[verifier.env]`, which Harbor hands the verifier's
  command as it stands. A `task.toml` that cannot be read as TOML and holds
  a `$` is refused before anything starts (`host_env_unparsed`), since
  what it asks for is not known.
- **A longer text in `[environment.env]` is filled by Compose.** Harbor
  writes every value of that table, and of the env table of a verifier's
  own environment, into a Compose file of its own as it stands, and
  Compose fills the variables it finds there. So `"Bearer ${NAME}"`
  declares `NAME` although Harbor resolves nothing in it, and so does a
  name in the default of a whole-value template (`"${A:-$NAME}"`), which
  Compose fills when `A` is left out. Both are recorded under `task.toml`.
  Write a dollar sign that is meant as text as `$$`.
- **What the compose file names counts too.** Harbor runs Compose with its
  own environment, and Compose fills from it every variable the package's
  `environment/docker-compose.yaml` names, whatever `task.toml` declares.
  So the CLI takes each of those names for declared by the package as well:
  `$NAME`, `${NAME}` and its forms, also inside the braces of another
  variable; a name alone in a service's `environment` (`- NAME`, or
  `NAME:` with no value) or among its build `args`; a config or a secret
  filled from the environment; and the values and bare names of an env
  file a service reads. A name in a YAML comment and one after `$$` name
  nothing. Not among them are `GENESIS_EDD_REPO`, `GENESIS_EDD_HARNESS`,
  `HOME`, the names Harbor and Compose set themselves (`CONTEXT_DIR`,
  `MAIN_IMAGE_NAME`, `COMPOSE_PROJECT_NAME`, and `CPUS`, `MEMORY` and
  `PREBUILT_IMAGE_NAME` when `task.toml` gives them), and a name
  `task.toml` gives Compose a value for under `[environment.env]`: Harbor
  hands Compose that value over the host's, so the two files above declare
  `MODEL_API_KEY` once, in `task.toml`. A name the compose file alone
  declares is withheld and recorded like any other. Left out, it reads as
  unset to Compose: `${NAME:-default}` takes the default, a plain
  `${NAME}` is empty, a name alone is not set in the container, and
  nothing is refused.
- **The other files Compose fills count the same way.** The `.env` of
  `environment/`: Compose reads it for the variables the host does not
  hold, and fills its values from the host, so `TOKEN=${NAME}` there
  declares `NAME`. An env file whose path names a host variable is read as
  Compose reads it when that variable is left out, with the path's
  default. The compose files the package's own takes in with `include` or
  `extends`, a file of the kit among them, are read too, and recorded
  under the file that takes them in; a path the CLI cannot resolve is not
  followed, so write none that rests on a host variable without a
  default. A verifier with an environment of its own is built by a Compose
  call of its own: from `tests/` (a step's `tests/` for a step) when that
  folder holds a `Dockerfile` or a `docker-compose.yaml`, else from
  `environment/`, and with the environment table of that verifier. The
  `docker-compose.yaml` and `.env` of that folder count, and a name
  `[environment.env]` gives a value for is a host variable to that call
  unless the verifier's own table gives it too.
- **What Compose stops for is refused first.** Compose stops when a
  variable named as `${NAME:?message}` is not set or is empty, when one
  named as `${NAME?message}` is not set, and when one that fills a secret
  or a config a service mounts is not set. The CLI refuses such a run
  before anything starts, as it does for a `task.toml` variable without a
  default: `host_env_withheld` when the user did not allow the variable,
  `host_env_unset` when they did and the machine does not hold it, or
  holds it empty under `${NAME:?message}`. It reads the forms as Compose
  takes them: one inside a branch Compose does not reach, such as
  `${FEATURE:+${KEY:?message}}` with `FEATURE` left out, stops nothing,
  and a name the `.env` of the folder gives a value is set by it.
- **A variable Harbor and Docker run with themselves.** A variable that is
  not allowed is left out of Harbor's whole environment, the one it starts
  Docker and Compose with. Without `PATH` it finds neither, and without
  `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_CERT_PATH`,
  `DOCKER_TLS_VERIFY`, `SSH_AUTH_SOCK` or a proxy variable (`HTTP_PROXY`,
  `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, in either case) they would not
  run as they do for the rest of the command. So a package that declares
  one of these that the machine holds is refused until the user allows it
  (`host_env_in_use`), and never run with it passed unasked. A compose file
  that sets a container's `PATH` from `${PATH}` asks for the machine's:
  set a container's `PATH` in its image. Two more behave in their own way.
  Genesis gives Harbor a `PYTHONPATH` with the modules a run loads and,
  after them, the entries the command was given; with `PYTHONPATH` left
  out, those entries are left out and a file that names it reads the
  modules alone. And Compose sets `PWD` to the package's `environment/`
  folder when it is left out, so a file that names it reads that folder.
- **Name it under `environment` of the service that needs it.** Harbor
  hands Compose the value it resolved, so `${MODEL_API_KEY:-}` in the
  compose file takes it. Whatever runs in that service can read it, the
  program under test included.
- **Give it a default**, an empty one where nothing else fits. A variable
  the user did not allow is left out of Harbor's environment and takes its
  default, and the proof or the run goes on. `eval check` then needs no key
  and no consent: a fixture and the probe run in the program's place, and
  neither calls the dependency. Declared as `${NAME}`, with no default,
  Harbor could not resolve a variable that is left out, so `eval check` and
  `run start` refuse before anything starts (`host_env_withheld`, which
  names the variables and their packages): the user allows it, or the
  package gives it a default. Give the default before the checks are
  confirmed. Inside a loop it changes a package the loop holds fixed and
  ends the loop, so there the refusal is the user's and the way on is
  their allowance.
- **The user allows it, command by command.** `--allow-env NAME[,NAME]` on
  `run start` or `eval check` passes the variables named, and `--yes` every
  declared one. The allowance is not kept: the baseline, each run of a loop
  and each trial that should call the dependency is given it again. A
  command the CLI suggests never carries it. Its `host_env` names the
  variables the packages declare, and you add only what the user allowed.
- **A run that leaves the key out still runs.** The program starts with the
  default in the key's place, so its call to the dependency cannot succeed,
  and the checks judge what it left. The run is recorded, and in a loop it
  counts. It says so itself: a run in which a package with a live
  dependency went without a variable it declares warns with the package
  and the names and keeps them as `live_withheld`, and a run plan that
  rests on such a baseline repeats it (`run_plan.live_withheld`). The CLI
  cannot tell whether the dependency needs that variable. Ask the user
  before the first run that needs the key, not after it.
- **What is recorded.** The run's `run.json` and the result of `eval check`
  give `host_env`: `mode`, the declared variables the user allowed
  (`names`), those `declared` and those `withheld`, and `declared_in`,
  which says for each declared name where the package names it, as paths
  from its folder: `task.toml`, `environment/docker-compose.yaml`,
  `environment/.env`, and the `docker-compose.yaml` or `.env` of the
  `tests/` folder a verifier of its own is built from. `names` says what was
  allowed, not what the machine held: an allowed variable that is not set
  takes its default and is still listed. The CLI records names and no
  value. What the program prints is kept with the trial, so a program that
  prints its key leaves it in the run's logs.
- **A variable the machine does not hold.** One the user allowed that is
  not set in the shell the command runs in takes its default too. Without
  a default Harbor would stop before any trial, so `eval check` and
  `run start` refuse before anything starts (`host_env_unset`, the user's,
  which names the variables and their packages): nothing is recorded or
  counted, and the user sets the variable.
- **Declare in `task.toml` what the program needs from the host.** A name
  only the compose file takes from the host is withheld and recorded too,
  but `task.toml` is where a reader looks for what a package asks of the
  machine, and where Harbor resolves the value once for every container.
  Keep a name out of the compose file unless a service needs it.

Harbor would ask before a run whose packages declare host variables. The CLI
tells it not to, since every variable the user did not allow is already
left out. Harbor also loads a `.env.local` from the folder it is started in,
so the CLI starts every Harbor call in a folder it made for that call, among
the change's records or in a temporary folder, and never where the command
was given: a `.env.local` in the project root, or in any folder the CLI is
called from, passes nothing. Compose in turn takes variables from the files
`COMPOSE_ENV_FILES` names, in place of the `.env` of the package's folder,
so the CLI starts Harbor without that variable unless the user allows it by
name (`--allow-env COMPOSE_ENV_FILES`): a file of the machine's hands a
package nothing unasked.

## The adapter

The evaluated program enters through a Harbor agent: a built-in one, or a
class in the kit named by `harness.json` as `module:Class`. The kit folder is
on Harbor's import path during a trial. A package's own `harness.json`,
`{"agent": "module:Class"}`, names another adapter for that package alone.
Runs pass it to Harbor for that package, and the confirmation records it.

```python
# .genesis/edd/harness/project_agent.py
import shlex

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


class ProjectAgent(BaseAgent):
    @staticmethod
    def name() -> str:
        return "project-agent"

    def version(self) -> str:
        return "1"

    async def setup(self, environment: BaseEnvironment) -> None:
        pass

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        # Start the program the way production does, with this input.
        result = await environment.exec(command=f"python -m app {shlex.quote(instruction)}", cwd="/app", user="nobody")
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        (self.logs_dir / "program.log").write_text(f"exit={result.return_code}\n{result.stdout or ''}{result.stderr or ''}")
        # 126 and 127: the shell could not start the program. Any other
        # status, a crash included, is a result of the code.
        if result.return_code in (126, 127):
            raise RuntimeError(f"the program did not start: {result.stderr or result.stdout}")
```

- `environment.exec(command, cwd=None, env=None, timeout_sec=None, user=None)`
  returns `return_code`, `stdout` and `stderr`.
  `environment.upload_file(source, target)` copies a host file in.
- Keep the program's output: `self.logs_dir` is saved with the trial as
  `agent/`. Harbor 0.27.0 also copies that folder into `main` at
  `/logs/agent` before the verifier runs. The program under test can write
  there, so a verifier never reads `/logs/agent` as evidence. `eval validate`
  warns about a package's `tests/` or the kit's `verifier/` that names it.
- When a line is about the program's reply, the adapter may start the
  program through the kit's recorder, so the reply is kept where the program
  cannot reach it ([verifier.md](verifier.md#when-the-reply-is-the-outcome)).
  Copy [assets/record.py](../assets/record.py) into the kit's
  `environment/` folder and hand it to `main` as a config:

  ```yaml
  # environment/docker-compose.yaml
  services:
    main:
      build:
        context: ${GENESIS_EDD_REPO}
        dockerfile: .genesis/edd/harness/environment/Dockerfile
      network_mode: none
      configs:
        - source: record
          target: /opt/record.py
  configs:
    record:
      file: ${GENESIS_EDD_HARNESS}/environment/record.py
  ```

  The adapter runs it as root, once for each line of `instruction.md`, and
  the recorder runs the program as an unprivileged user. Here the program is
  a command-line tool that keeps its own store, and the scenario is "GIVEN
  the stock holds 5 bolts, WHEN 7 are taken":

  ```text
  add bolt 5
  take bolt 7
  ```

  ```python
  for line in instruction.splitlines():
      if not line.strip():
          continue
      command = shlex.join(["python3", "/opt/record.py", "--", "python", "-m", "stock", *shlex.split(line)])
      result = await environment.exec(command=command, cwd="/app", user="root")
      if result.return_code in (125, 126, 127):
          raise RuntimeError(f"the recorder could not run the program: {result.stderr or result.stdout}")
  ```

  The recorder exits 125 to 127 when it could not run the program, and
  otherwise with the program's own status. `main` needs `python3`. A fixture
  script starts the recorder too, as the agent's user, so keep that user
  root: no `USER` in `main`'s image and no `user` under `[agent]` in
  `task.toml`. The recorder lives in the kit's `environment/`, so the proofs
  rest on it, and an edit to it asks for a new `eval check`.
- The state a scenario starts from, its GIVEN lines, is brought about before
  the scenario's own command. When the state is the program's own, such as a
  store it writes, use the program's own commands, as above: one line of
  `instruction.md` per command, the scenario's command last, each started
  through the same recorder. The adapter still only starts the program and
  writes no state itself. Setup runs on the code under test, so a setup
  command that does not end as the scenario needs means the scenario did not
  happen: the verifier returns `unknown`
  ([verifier.md](verifier.md#when-the-reply-is-the-outcome)). When the state
  is data behind an interface, ship it as seed data in the kit's
  `environment/`. Say in `PROJECT.md` which lines are setup.
- Raise only when the program could not be started at all: the recorder's
  125 to 127, a command the shell cannot find, a container that is gone. The
  run then records an execution error, and no check has a result. A crash of
  the program on the scenario's input is a result of the code. Do not raise
  for it, whatever the exit status or the output: the checks judge what the
  program left, and a line about the reply fails. An adapter that raises on
  a crash leaves a change that fixes the crash without a baseline, since a
  baseline that ends in an execution error is not one.
- Tell normal from broken by the exit status, not by which stream a message
  is on. Docker can deliver the program's stderr inside `stdout` and leave
  `stderr` empty. If you must match a message, search both.
- In a package with steps, Harbor calls `run` once per step, each time with
  that step's instruction. When `run` raises in any step, the whole attempt
  is an execution error, and the attempt names that step.
- `eval check` never runs the adapter. It replaces the adapter with each
  fixture script, with Harbor's nop agent for the probe, and with the nop
  agent on patched code for a code patch fixture. An edit to `harness.json`,
  or to the adapter modules at the kit's root, therefore keeps the proofs.
  The exception is a module that an environment file copies or mounts into a
  container. The adapter first runs in a trial or a baseline. An execution
  error there usually points at the adapter.
- An adapter binds dependencies and passes input and output through. It
  never decides an answer or performs an action for the program.
- The adapter runs on the host, outside the sealed network. An adapter
  module that imports a model SDK or a general HTTP client takes the change
  to the full tier. In a light-tier loop, an attempt of a head run or a
  trial that reports tokens or cost ends the loop (`tier_changed`), and such
  a head run cannot pass. Neither catches an
  adapter that sends requests another way, so keep the adapter to starting
  the program.
- Declare an MCP server under `[[environment.mcp_servers]]` in `task.toml`.
  Harbor registers it only for its built-in agents, so an adapter reads that
  configuration itself.
- Report what the program used when it calls a model. `run` is given the
  trial's `context`. Set on it the figures the program itself gives for this
  run, for example from a line it prints or a file it writes:

  ```python
  # used: what the program reported for this run, as the adapter read it.
  context.n_input_tokens = used["input_tokens"]    # cached tokens included
  context.n_cache_tokens = used.get("cached_tokens")
  context.n_output_tokens = used["output_tokens"]
  context.cost_usd = used.get("cost_usd")          # US dollars
  ```

  Harbor keeps them with the trial, and the CLI reads these four fields and
  no others: for each attempt (`usage`), summed for the package and the run,
  and summed again for a loop. Tokens are shown as input plus output. Set
  only numbers you have: a field left unset is unknown, never 0. The CLI
  prices nothing, so without `cost_usd` a run shows tokens and no cost, and
  a loop's cost cap cannot be enforced for that package. An adapter that
  reports nothing leaves a run with its time alone. Pass the figures
  through as the program gives them; the adapter does not estimate them. In
  a package with steps, set them in each step's `run`, and the CLI adds the
  steps up. The example's adapter sets none: its program calls no model.
- A host variable a package needs, such as a model's key, reaches the
  program through `task.toml` and the compose file, never through the
  adapter ([Host variables](#host-variables)).

## Images

Each trial builds the `main` image from the project as it is at that moment,
so a code change reaches the next run without a rebuild flag. Docker reuses
layers whose inputs did not change.

Before a run starts, the CLI builds each package's images itself (`docker
build -q`, each distinct build twice, to see that it gives the same image)
to read their image IDs, which it records with the host files the
environment mounts as the package's build identity. Harbor's own build then
reuses those layers. A build that gives another image the second time is no
identity (`build_varies`), and its package always runs: with the classic
builder that is an inline Dockerfile, or one outside its build context,
whose context has a `.dockerignore` and is copied whole. The CLI tags and
removes nothing, and builds without BuildKit's default provenance record
(`BUILDX_NO_DEFAULT_ATTESTATIONS=1`), which would give the same files another
image ID on every build. The identity can tell that a change does not reach a
package only when the CLI can read everything the environment is made of,
and only when the environment takes something from the project. An
environment whose builds copy no file of the project and that mounts none
of it outside `.genesis/`, such as a `main` built from the package's own
`environment/Dockerfile` alone, or from the project root with a Dockerfile
that copies nothing, has no build identity that follows the code
(`no_project_input`), so its package always runs. An env file of the
project is no such input, and a folder of the project that is a symbolic
link to a folder outside it holds none. Build `main` from
`${GENESIS_EDD_REPO}` with a Dockerfile that copies the code, as shown under
The environment.

For the build identity the CLI reads one Compose file per package, its own
`environment/docker-compose.yaml`, which is the one Harbor hands Compose: a
Compose file in the kit reaches a package only through `include` or
`extends`, and any other YAML file under either `environment/` folder
counts as data. The leak checks of `eval validate` still read them all.
Build options beyond `context`, `dockerfile` and `dockerfile_inline`, an
image a service does not build and that is not named by digest, `include`,
`extends`, a service with `profiles` or a host variable in the Compose file
or in an env file it reads (other than `GENESIS_EDD_REPO`,
`GENESIS_EDD_HARNESS`, `HOME` and the two names Harbor sets for every
trial, `CONTEXT_DIR` and `MAIN_IMAGE_NAME`; a name with no value in a
service's `environment` is one too, and so is one of the first three that
`task.toml` sets again under `[environment.env]`, which Compose then gets
in place of the folder the CLI passes), and a mount outside the project,
the kit and the package, an `external` volume among them, each keep it from
deciding. So does a `pull_policy` such as `always` on a service that builds
its image or runs one another service builds: the containers may then run
what a registry holds under that name. So
does a verifier with an environment of its own (`environment_mode` other
than `"shared"`, or a `[verifier.environment]` table), whose containers the
CLI does not read. So does an image for `main` that is not named by
digest, where Harbor runs one instead of building `environment/Dockerfile`:
`docker_image` in `task.toml`, or an `image` beside `build: !reset` in the
package's Compose file. A mounted path counts by the content and permission
bits of its files and by its folders. The run-eval module's
`references/run-records.md` lists every such reason.

The images the CLI builds are untagged, and Harbor's own teardown at the end
of a trial leaves them. With BuildKit on a containerd image store Docker may
hold no image under the ID the CLI records, which `docker image inspect`
then does not find: the ID serves for comparison only. A cleanup of Docker
can remove the images, and with them what the next build would reuse:
`docker image prune`, `docker system prune`, a prune of the build cache, or
a `docker rmi` of another image built on the same layers. The next build
then makes the layers again and gives a new image ID although no file
changed, so `run start --affected` counts the packages as affected
(`build_changed`) until a run holds complete results under the new identity,
which a full run gives every package. It is never the other way round: an
image built from files that changed never has the earlier ID. That holds for
every file a build copies, whatever Git makes of it: Docker reads
`.dockerignore` and never `.gitignore`, so a file Git ignores that an image
copies, such as a cache a test run writes or a local settings file, changes
the image while the code Git sees stays the same. Keep such files out of the
image in `.dockerignore`.

## Where Harbor comes from

The CLI runs `harbor` from the `PATH`. When it is not installed there, set
`GENESIS_EDD_HARBOR` to the command as a JSON array, for example
`GENESIS_EDD_HARBOR='["uvx","--from","harbor==0.27.0","harbor"]'`. That needs
no global install. Use Harbor 0.27.0, the version this release is checked
with. Harbor does not start in the folder the CLI was called in. The CLI
makes absolute a relative first word, a later word (or what follows the `=`
of an option) that is written as a path and names a file or a folder from
where the CLI was called, and the relative entries of `PATH` and
`PYTHONPATH`; it leaves every other word as it is. A command that finds
Harbor from its working directory some other way, such as `uv run harbor`
inside a project, has to name that place by an absolute path
(`uv run --project /path/to/project harbor`); otherwise the CLI reports
`harbor_missing` and says so.

## Reading a trial

A trial's logs are under `runs/<run>/<case>/logs/harbor/<trial>/` for a run,
and under `checks/<case>/<fixture>/logs/harbor/<trial>/` for a proof (the
probe's fixture folder is `_probe`). `agent/` holds what the adapter
saved, and `verifier/` holds the verifier's output and anything it copied
there; a package with steps has one per step, under
`steps/<step>/verifier/`. `trial.log` and `result.json`
hold Harbor's own account. Two lines in these logs are harmless: "Skipping
image OS validation", and a note that an adapter declares no options model.
