# Prove a package in a baseline-based change

Read this only for a change without `parallel start`. Follow the next allowed
action in `edd workflow status`; the light tier usually goes:

1. **Probe and near misses.** `edd eval check <change>`, once, in the
   background with stdout to a file. The probe must leave every gating check
   but a code test `unknown`; the positive fixture must pass and its
   generated near misses get what they expect. Tell the user when
   `live_not_contacted` names a package.
2. **Baseline.** Write `.genesis/edd/<change>/baseline-expectations.json`,
   one `{ "case", "check", "expected": "fail" | "pass" | "any", "reason" }`
   per check, from what the change does, and run the command
   `workflow status` gives (`edd run start <change> --baseline --expect
   <file>`). A baseline that ends in an execution error is none: fix what
   failed, usually the adapter. run-eval owns runs.
3. **Counterexamples**, only for lines still without a proof
   (`reviewer_brief.lines`; rule lines have their near misses). A fresh
   reviewer writes them from `reviewer_brief` and `eval check` proves them
   ([review.md](review.md#which-lines-need-a-counterexample)).
4. **Verdicts** into `review.json` from the `eval review <change> --template
   <file outside the project>` file. The user's confirmation follows, in
   run-eval.

In the full tier the counterexamples and `unknown` fixtures
([readiness.md](readiness.md)) come before the baseline. A verdict holds
while its package's `run_digest` does, so after a fix ask only about the
packages whose digest changed.
