# Continuing the user's task

Keep the scope the user authorized across skills and conversation turns. A
request to develop a feature covers preparation and implementation, with the
Spec, checks, budget, access and acceptance decisions each taken when needed.
A request for only a Spec, package or single run ends at that deliverable.
A status question during development gets a brief progress answer, then work
continues. It does not replace the original request.

## Hand off within the task

The modules limit which work each skill does; they do not limit the whole
task to that module. Load the owning skill and continue in the same task:

| Work remaining | Owner and deliverable |
| --- | --- |
| Requirements | agent-spec: a current exported Spec with sourced decisions |
| Package integration and proofs | write-eval: runnable input, environment, verifier and proved evidence paths |
| Baseline and checks confirmation | run-eval: baseline expectations written before results, baseline record, delivered review, user's confirmation of checks and run plan |
| Implementation | loop-and-implement: start the authorized loop, change code, run, read evidence and repeat within the budget |
| Final review and acceptance | loop-and-implement: delivered review of the passing code, then the user's acceptance |

These are handoffs, not a rigid order of commands. The light tier can use a
baseline failure to prove a check; the full tier needs counterexamples first.
Follow the actual gaps. An `eval check` pass proves the verifier's fixtures,
not the application's behavior. A trial is not a baseline or a loop run.
`loop start` records a loop; the coding agent must execute the iterations.

When the user has already made a decision for the current artifacts, use it
and its actual source. In particular, `eval confirm --start-loop` records
start consent: finish any remaining baseline work, call `loop start`, and
implement without asking to start again. A changed Spec, package or plan
still needs its applicable new decision. An allowed action is not consent
to use credentials, incur unapproved cost, or accept the result.

## Read the continuation facts

After a handoff, unexpected result or interrupted conversation, read
`edd workflow status <change> --repo <app>` if the current records are not
already known. Its `continuation` describes work remaining:

| State | What to do |
| --- | --- |
| `continue` | Perform the named authoring, review, baseline or implementation work within the user's scope. It may have no CLI command. |
| `inspect` | Inspect the original host task and its logs before waiting or retrying an unfinished run. |
| `decision` | Show a concrete, reviewable decision. First check whether the user has already supplied it for these artifacts. |
| `blocked` | Diagnose the listed prerequisites and repair what is within scope. Ask only for a cause that needs the user or unavailable external access. |
| `stopped` | Explain why the loop ended, what remains and the decision needed to continue. It is not accepted. |
| `complete` | Acceptance is recorded for the current code and export. Report the result. |

This is read-only guidance, not a background scheduler or permission gate.
`actions` still lists command gates; `must_show` still says what a decision
must cover. `suggestion: null` never establishes completion. The CLI cannot
see an active host tool handle, an unanswered chat question or a reviewer's
running task; carry those facts from the conversation too. Stage-only
requests may be complete even while the whole change still has work.

## Wait and recover

Keep the handle of every started command or reviewer task, its purpose and
output location. Wait through the host tool's supported wait operation until
it exits, including when a tool yields a session identifier. A command
started in the background is not a reason to send a final answer while the
authorized task still depends on it. Give progress updates during long waits;
do not repeatedly start status commands or duplicate the run. Never edit
code, packages or the kit while a run reads them.

On a context compaction or service disconnection, recover the task scope,
existing consent, current change, host handles and artifacts. Inspect the
original process first. If alive, wait; if finished, read its exit status and
output; if interrupted, read the ledger and logs before retrying. An unfinished
ledger entry alone cannot tell whether a process is alive. Keep failed and
interrupted evidence; never rewrite the ledger to claim completion.

Fix an identified transient environment fault and retry only within the
authorized scope, confirmed plan and remaining budget. Stop repeated identical
failures after a bounded recovery attempt and report the concrete dependency.
A business failure needs a real code fix, not unchanged retries to get lucky.
A one-run request authorizes one run; an implementation request with a live
loop authorizes its iterations, so it needs no fresh request for each run.

Check reviewer delivery as well as task completion. Follow write-eval's
[review contract](../../write-eval/references/review.md#verify-delivery): do
not accept a missing payload, empty template, stale verdicts or a claimed
review without its artifact. A final code review likewise needs the recorded
answers for the actual code being accepted.

End the turn when the requested deliverable is complete, the user stops it,
a required decision is pending, a loop stops or exhausts its budget, or a
concrete external/tool failure still prevents progress after bounded recovery.
State which condition applies and what remains. Host service outages can
interrupt execution; the skills cannot restart a disconnected host on their
own. Once execution returns, continue from evidence already recorded.
