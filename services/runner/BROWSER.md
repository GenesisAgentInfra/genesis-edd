# Browser provider integration

The standard deployment leaves private screens disabled. A trusted operator
can opt in on a single-owner runner with a dedicated sign-in desktop, a
separate worker display and an explicit site policy. The client cannot
provision or discover those displays. Use a dedicated, revocable test
ticket. A person who holds its bearer value can use the saved test account.

Keep the owner-only sign-in browser, the worker browser and the candidate
separate. The candidate may see the approved test application on screen.
It must never see the sign-in desktop, a browser debugging port, profile
handle, state file, key, control-plane identity or administrative interface.
Only enable this protocol for dedicated test accounts whose visible data
is approved for the candidate and the recording audience.

## Host contract

Install the optional Python dependencies from `browser-requirements.txt`
in the provider environment. Use a compatible Chromium executable and a
dedicated display. Do not install them in candidate images.

1. Derive the owner from the authenticated control plane. Keep a random
   32-byte encryption key in a secret store and give `BrowserVault` an
   owner-private directory with mode 0700 on the trusted host. The vault
   is local to this host. Retain the key across restarts. Deleting the
   profile revokes future use. Encrypted backups need their own retention
   policy. Each lease can be redeemed once.
2. Build `BrowserSessions` with a synchronous Playwright browser, the vault,
   authorized HTTPS origins, and host-controlled callbacks. Before first
   navigation, `prepare(context, origin)` must install the provider's
   approved network and interaction policy and return `True`. Enforce
   destination and side-effect restrictions outside the browser as well.
   Use separate policies for owner login and job traffic. Verify the
   intended test account via `verify(page, owner, origin)` on both save
   and restore. An HTTP success or the presence of a cookie is insufficient.
3. On explicit consent, show only the owner the dedicated sign-in page.
   Keep recording off until sign-in and any challenges finish. Save only
   after the owner requests it. A single origin, exact-host Secure HttpOnly
   cookies with SameSite Lax or Strict and that origin's local storage are
   supported. Shared-domain SSO and other storage formats can require a
   different provider. Default lifetime is one hour, maximum one day.
4. Give each run its own context and desktop. Keep browser recording
   under the trusted host's control for the complete trial. Schedule
   `cleanup()` on every browser thread even when no actions arrive.
   `revoke()` closes local pages. Another process notices a revocation at
   its next check. Cancel running jobs on disconnect, timeout or revocation.
   Always close the session service and browser and destroy the disposable
   environment, including after exceptions.
5. `open_window` accepts observe, bounded vertical scroll and viewport
   clicks. Check the site's shareable content with `permit(page)` before
   and after each operation, including after a navigation. Use a trusted
   sink for the frame digest, action and step. Both callbacks must return
   `True`. An observed click alone establishes no business outcome. Do not
   share a Python object with the candidate. Transport only the action
   JSON and approved frame over an authenticated per-run channel.

## Enable the operator integration

Use a private, trusted operating-system account and isolated local X servers.
Provision both displays before starting the runner. Give only the owner
access to the sign-in desktop over an independently authenticated connection.
Keep the worker invisible to other tenants. Install Chromium, FFmpeg,
ffprobe and the optional Python dependencies. The CLI does not collect
passwords or solve sign-in challenges. The application provider must supply
its own approved destinations and read-only policy.

```python
from browser_desktop import private_access
from server import serve
import desktop_recorder

with private_access(
    owner_digest, state_directory, encryption_key, approved_origins,
    owner_display, worker_display, chromium_path,
    prepare_login=login_network, prepare_run=read_only_network,
    verify=verify_test_account, permit=approve_visible_page,
    record=store_screen_receipt, recorder=desktop_recorder,
) as access:
    serve(access)
```

Use the SHA-256 digest bytes of the one approved runner ticket for
`owner_digest`. Configure `state_directory` outside every upload and job.
The supplied recorder is `src/harbor/desktop_recorder.py`. The recorder
must cover the worker's entire browser session, including the first
navigation, on one display. Include a cleanup plan for interrupted sessions.
The operator owns OS-level isolation and site restrictions. Independent
browser processes on a shared X server cannot isolate the displays.

`browser connect` creates a short-lived, owner-only request. Complete sign-in
on the private desktop. Use `browser save` with the same request to replace the
active snapshot, or `browser abort` to close it. `browser status` reports the
saved state and expiry. Account validation happens again before the run.
`browser revoke` closes the matching job context and invalidates further use.
An approved ticket and an explicit origin are both required for each job.
The ordinary jobs endpoint never receives a screen grant.

Only a kit declaring `browser_transport: "genesis-screen-v1"` with a single
authorized, read-only test account origin can use this transport. The
candidate runs on the sealed network. Send a JSON object to
`POST http://127.0.0.1:19091/v1/action`. The response is an approved
viewport PNG. Coordinates are CSS pixels. The only commands are
`{"action":"observe"}`, `{"action":"click","x":90,"y":100}` and
`{"action":"scroll","dy":480}`. Do not replay an uncertain click from
the candidate. The broker deduplicates retries of the same VM sequence.
It cannot merge two independent requests from the application.

The client verifies the controller's single movie and measurements against
the attempt and Harbor trial. A broken capture blocks completion. A hash
is useful for checking transfer integrity. Review the actual page content
and require independent receipts for business outcomes.

## Bind data across inputs

On a trusted provider, create an `ObservedTrial` from reviewed JSON inputs,
typed bindings, an independent initial snapshot and ordered observation
stages. `observed_driver.drive_trial(trial, invoke, drain)` binds one later
input only after the preceding evidence is available. Capture the delivered
JSON at the receiving adapter and the actual events at their sources. For
each record, `drain(record)` returns the record number, a complete flag, a
one-element inputs array and ordered normalized events. Include failures
and duplicates. Observe effects through the end of the trial.

`check_delivery(plan, observations)` repeats the binding checks without
repeating any side effects. Inspect the resulting projection with
`eval inspect --receipts FILE`. The result is advisory. The site provider
must authenticate the observations and make their order and completeness
trustworthy. The standard Harbor adapter has no general observer for these
events. A design with unresolved placeholders stays blocked even if a
private screen is available. See `test_selection_flow.py` for an isolated
service fixture.

## Replay and testing

`PublicReplay` accepts an explicitly authorized, reviewed set of public
GET responses at one HTTPS origin. Each trial opens a fresh offline
context and runs the interactive DOM. An unknown request invalidates the
trial. Use a network-disabled VM for replay. Do not include private data,
session material or callbacks to production. Report replay and live
results separately. An offline replay leaves a live browsing requirement
unverified.

Run the integration tests only after disabling outbound networking on a
disposable machine with Chromium and the dependencies installed.

```sh
EDD_REPLAY_OFFLINE_VM=1 EDD_CHROMIUM=/usr/bin/chromium python3 -B -m unittest \
  test_browser_chromium test_browser_window test_browser_replay test_browser_vault test_browser_session \
  test_browser_desktop test_browser_provider test_browser_access test_screen_transport \
  test_observed_inputs test_observed_trial test_observed_driver test_selection_flow
```

The tests supply synthetic browser state and reviewed test pages.
They exercise frame return, a real click, replay, storage isolation and
revocation. They do not establish that a particular site permits login.

## Observe a dedicated public test browser

For an authorized provider that owns a local, credential-free Chromium
instance, start `BrowserWitness(port, origins).start()` before the first
input. Stop it after the last input and before closing the browser.
Keep the observer, recordings and raw events private. Restrict network
access outside Chromium. Explicit origins restrict what the observer
records. They grant no site permissions. Never observe sign-in, account
data or a user's regular browser. Text filtering cannot remove all
sensitive information.

Use `observe_links(events, expected, error=w.error, truncated=w.truncated)`
on the complete, independently fenced interval. Each expected link has
a listing and detail URL, plus an optional required anchor on the detail
page. Evidence includes same-tab activation, successful document loading
and accessible content. Query variants are indistinguishable. Check
query-specific requirements separately at the origin. A renderer-reported
anchor activation may be programmatic. A snapshot can include offscreen
text. Review the continuous recording for visible behavior.

`BrowserBinding` connects a reviewed JSONL design to `ObservedTrial`.
Supply the provider's own pre-run snapshot, eligible rows, key, projection
stages and optional existing identity, independently of the candidate.
The first stage selects one approved same-origin detail page. Call
`binding.trial.begin()`, then `binding.observe(events, actor=actor,
error=w.error, truncated=w.truncated)` with that input's observations.
Advance with `binding.trial.next_record()`, append independent service
and interaction events and finish with `checked_projection()`. Verify
actual delivery, origin, identity, timing, persistence and completeness
at the provider. Never infer an approval from a selected link. A missing
or ambiguous observation blocks dependent input. This integration library
does not make an incompatible Harbor adapter executable.

On a network-disabled disposable Linux VM, use a fresh test browser and run

```sh
EDD_REPLAY_OFFLINE_VM=1 EDD_CHROMIUM=/usr/bin/chromium python3 -B -m unittest \
  test_browser_witness test_browser_selection test_browser_journey \
  test_browser_binding test_browser_binding_chromium test_journey_audit
```

## Index a browser recording

For a provider that records a dedicated public or simulated test browser,
use the supervisor's private evidence directory. Keep sign-in separate
and unrecorded. Include one `desktop.mp4` and its `desktop.json` receipt
from the recorder, augmented with `start_ns` and `end_ns` on the same
wall clock as the witness. Take these timestamps just after recorder
readiness and at the end of the workload. Include the witness list as
`browser.json` and its `origins`, `error` and `truncated` in
`browser-meta.json`. Check the directory's provenance before use.

```sh
python3 -B browser_chapters.py EVIDENCE_DIR > chapters.json
python3 -B browser_chapters.py EVIDENCE_DIR --vtt > chapters.vtt
```

This offline command checks the movie checksum and creates an approximate
index or optional captions. The movie remains unchanged. Review URLs
before sharing. A request's user gesture flag describes browser behavior.
It cannot establish who performed the action. Check the independent
service receipts for any business effects.
