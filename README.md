# Genesis EDD: an open-source framework for eval-driven development of software products

Genesis EDD is a **spec-driven development** plugin for Claude Code and Codex.

When a coding agent says a change is done, you mostly have to take its word
for it. With Genesis EDD, you describe what a feature should do, and the
agent turns that into acceptance tests before it touches the code. It runs
the same tests before and after the change, so you can see what got fixed and
what still works.

## Example: Reportbot

Reportbot told the team their report was submitted, even when the reporting
service had rejected it. The fix had to stop that message and keep the one
people expect after a real submission. Two evals ran before the fix and again
after it.

| What the team should see | Before the fix | After the fix |
| --- | --- | --- |
| No success notification when the submission is rejected (HTTP 503) | Fail · 1 sent | Pass · 0 sent |
| One success notification when the submission is accepted (HTTP 201) | Pass · 1 sent | Pass · 1 sent |

A bot that never submits anything also sends zero notifications, which would
look like a pass. So the check reads the service's own record of submissions
and notifications, and Genesis records that case as `unknown`.

[See the worked example and its recorded run](skills/write-eval/examples/reportbot/README.md#what-ran).

## Install

You need Node.js 22.20.0 or later.

In Claude Code, enter these in a session, then start a new one.

```text
/plugin marketplace add GenesisAgentInfra/genesis-edd
/plugin install genesis-edd@genesis-edd
```

For Codex, run these in your terminal, then open a new session.

```sh
codex plugin marketplace add GenesisAgentInfra/genesis-edd
codex plugin add genesis-edd@genesis-edd
```

The first time you use it, the plugin installs its pinned npm dependencies.
Codex may ask for permission to write them.

If your agent has no plugin support, or you want to pin a version per
project, [install from a checkout](guide/setup.md#install-into-one-project-from-a-checkout).

## Try it

Open your project in Claude Code or Codex. Tell the agent one behavior you
want to change and one you want to keep. For Reportbot, that would be:

```text
When a report submission fails, nobody should get a success notification.
When it succeeds, the team should still get exactly one. Write the spec
and acceptance scenarios for these two cases before changing the code.
```

The agent writes an [OpenSpec](https://github.com/Fission-AI/OpenSpec) change
under `openspec/changes/`. Before it goes further, it sends you one message:

- the rules it guessed that would change the result, each with where it came
  from and a suggested answer
- the scenarios it plans to test
- the path it recommends, and why

Answer once to confirm or correct, and the CLI records your words. This part
needs only the plugin.

## Two paths

After the spec, the agent recommends one of two paths and says why. You pick.

| | Direct path | Eval path |
| --- | --- | --- |
| Good for | Small, deterministic changes a reviewer can read: rules, formats, error handling | Behavior that depends on an outside environment or a model, and long-lived code many people change |
| Checked by | Your project's own tests, run by the CLI | One eval per scenario, run before and after the change |
| You need | Git, and a test command that writes a JUnit XML report | Git, Docker and [Harbor](https://docs.harborframework.com) |

On the direct path, the agent implements the change, the CLI runs the tests
named in the plan, and you accept or decline. The tests run on your machine
with no container or network isolation.

On the eval path, start Docker, install Harbor with
`uv tool install harbor==0.27.0`, and continue in the same session:

```text
Write the evals for the agreed spec and check them against known outcomes.
Run them on the current code to record a baseline. Then implement the fix
and run the same evals again. Stop after five runs and show me what changed.
```

A reviewer in a fresh context writes counterexamples that the checks must
reject. Before the loop starts, you see each expected outcome with its
checks, the reviewer's verdict, the number of attempts and the budget, and
the loop waits for your confirmation.

While the loop runs, the spec, the checks, the baseline and the plan stay
fixed. If one of them changes, the loop ends and tells you why. You can read
the before-and-after reports in `.genesis/edd/<change>/reports/`.

Genesis EDD can also
[start on a branch that already holds work](guide/how-it-works.md#work-already-in-progress).

## The four skills

| Skill | What it does |
| --- | --- |
| [agent-spec](skills/agent-spec/SKILL.md) | Writes the spec: each requirement with its source, plus the acceptance scenarios. |
| [write-eval](skills/write-eval/SKILL.md) | Turns each scenario into a Harbor task, and proves that its checks reject wrong results. |
| [run-eval](skills/run-eval/SKILL.md) | Runs the evals: a baseline, trial runs, and a check-by-check comparison with the changed code. |
| [loop-and-implement](skills/loop-and-implement/SKILL.md) | Implements the change, or judges code already written, with a report for each full run. |

Each skill works on its own, and your agent picks the order. To pick one
yourself, use `/genesis-edd:agent-spec` in Claude Code, or type `$` in Codex
and choose `agent-spec`.

Genesis uses your coding agent for reasoning, so you don't need a separate
Genesis service or model key.

## Your decisions

- A rule the agent inferred counts only after you confirm it. "I don't know"
  confirms nothing.
- You accept or decline a passing run, and you make the commits.
- Before any run that calls a model, Genesis EDD waits for your go-ahead. The
  loop stops at the budget you confirmed.
- An environment variable, such as a model key, reaches an eval only when you
  allow it by name.

The guide has [the full list](guide/how-it-works.md#your-decisions).

## Learn more

| Read | For |
| --- | --- |
| [How it works](guide/how-it-works.md) | The two paths and the two tiers in detail, one small change step by step, and every decision point |
| [Setup](guide/setup.md) | Docker and Harbor options, using it with [Genesis Map](https://github.com/GenesisAgentInfra/genesis), and installing from a checkout |
| [Reference](guide/reference.md) | Every command, and every file it writes in your project |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Update

- In Claude Code, run `/plugin marketplace update genesis-edd`, then start a
  new session.
- For Codex, run `codex plugin marketplace upgrade genesis-edd`, then start a
  new session.
- For a checkout, see [Update](guide/setup.md#update).

Some versions change a file format, so check the [changelog](CHANGELOG.md)
before you update a project with work in progress.

## License

Apache-2.0. Built with OpenSpec; see [third-party notices](THIRD_PARTY_NOTICES.md).
