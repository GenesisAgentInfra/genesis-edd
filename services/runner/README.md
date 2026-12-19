# Hosted Genesis runner

Run sealed EDD packages with Harbor on disposable InstaBox VMs. The operator supplies the machine account. EDD users sign in through GitHub device authorization and exchange that identity for a user-bound Genesis ticket. EDD 0.21.0 and later request seven days with `X-Genesis-Session-TTL: 604800` on both configuration and exchange requests. Older clients receive one hour. Existing operator-issued tickets remain compatible. See the [run commands](../../skills/run-eval/references/runs.md#instabox).

## Read-only Web Replay

This standalone runner can serve the reviewed snapshot inside a sealed
package. It has no shared snapshot download endpoint. Use local capture
and preparation, or configure a managed runner with `GET /v1/replays/{digest}`
and a matching private Twins registry with reviewed snapshots mounted
read-only. Both services must support the endpoint for a shared fetch on a
cache miss. The VM never needs registry credentials. See
[Web Replay](../../skills/write-eval/references/environment.md#read-only-web-replay).

## Deploy one replica

Run `python3 stage.py /path/to/new/runner-context` from this directory. Deploy
that context with its Dockerfile to the same private Railway
environment as [Twins](../twins/README.md). Use a single replica with a
public HTTPS domain pointing to port 8080. Keep Twins and its database
private. Configure the following variables through the platform secret store.

- `RUNNER_ORIGIN` is the public HTTPS origin without a trailing slash.
- `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` belong to a GitHub OAuth App with Device Flow enabled. Keep the secret in Railway only. The client ID is exposed by the public auth config endpoint. Device Flow does not need a callback URL.
- `RUNNER_SIGNING_KEY` is an independent high-entropy secret of at least 32 bytes.
- `INSTABOX_API_KEY` needs machine read, write and delete access. Prefer a
  dedicated workspace. Rotate before expiry.
- `TWINS_URL` is the private Railway origin including port, without a trailing slash.
- `TWINS_CREATE_KEY` references the matching secret on the Twins service.

Check `GET /healthz` for protocol 1. Unauthenticated job requests must return
401. Use the operator command `python issue.py 24` inside the trusted service
to issue a 24-hour JSON profile. Its stdout contains a bearer credential.
Deliver that file privately and install with mode 0600. Never distribute
the signing key. Rotating it invalidates all outstanding tickets.

## Scope and limits

GitHub sign-in is self-service; no operator invitation is required. A ticket authorizes arbitrary code inside a fresh VM. The current default allows two starts per GitHub account per rolling hour and eight starts total per runner process per rolling hour; one job can be active at a time. These limits protect the shared machine account. GitHub token checks are also capped at 30 per rolling minute per runner process. State and limits are in memory on the single replica; a restart drops pending results. This deployment is intended for one replica.
The upload limit is 32 MiB compressed. One attempt can return up to 127 MiB
of logs and recording data in a 128 MiB archive. The client verifies the archive
against the controller receipt and the requested MP4 against the VM receipt.
A missing, empty or oversized recording is an execution error. Users are
responsible for reviewing project data before upload.

Every attempt has a ten-minute machine deletion deadline and a fifteen-minute
Twins TTL. Normal and failed runs request immediate cleanup and check both
providers. Client interruption does not cancel the server's cleanup. The
broker deletes retrieved results on client acknowledgement and expires
unclaimed results after five minutes. A job in progress may outlive the
client's timeout. Inspect the attempt receipt before retrying.

Generated stand-ins use one main container with an internal network. The runner
checks the private `/v1/catalog` and routes registered services there.
Mismatched routes or a missing required service stop the run. Other stand-ins
retain the package definitions in an isolated process on the VM. No user
package is executed in the controller. The hosted catalog accepts collection
seeds only. Verify any custom provider routes against it before migrating.

## Native Stripe sandbox

Hosted `stripe` runs use the official [temporary sandbox](https://docs.stripe.com/cli/sandbox). Each job starts the pinned CLI with a clean profile and the documentation's sample address. The runner accepts only a temporary test credential. It discards the profile immediately. A provisioning failure stops the run. Local Docker stays offline and uses the bundled customer fixture.

Use only synthetic data. The hosted runner sends customer parameters to Stripe. Set the client's API base to `STRIPE_API_URL` and use `STRIPE_SECRET_KEY` from the generated environment. The latter is a synthetic credential for the VM proxy. The allowed operations are list, create, retrieve, update and delete under `/v1/customers`. Form parameters are limited to `name`, `description` and test email addresses under example.com, example.org, example.net or *.invalid. The runner forwards the idempotency key on POST requests. Payments and outbound messages are unavailable.

For a starting state, supply at most five customer rows without IDs. Stripe assigns the IDs. Read them with the list API. The budget is 32 agent calls per session. The runner reads the actual final state before deleting customers and checking the empty list. The receipt reports the provider's expiry separately. Stripe retains its temporary environment for up to seven days. It may retain test events and deleted-object records.

If the provider limits automatic sandbox creation, an operator may reserve an **empty, dedicated, unclaimed** test sandbox for one runner ticket. Pipe a JSON object to `python reserve.py` inside the runner over a protected administrative channel. Provide `owner` (the lowercase SHA-256 hex digest of the ticket), `key` (a temporary claimable key only) and `expires` (the sandbox expiry date in UTC, YYYY-MM-DD). Keep this input out of shell arguments, logs, the EDD project and job archives. The next Stripe run for that ticket consumes the reservation once. It rejects stale reservations after ten minutes. Never reuse a sandbox across jobs.

## Supabase database sandbox

Select `supabase` on the hosted runner to start the [Supabase Postgres image](https://github.com/supabase/postgres) in the disposable VM. The database container uses an in-memory data directory and has no network interfaces other than loopback. Each job uses fresh credentials. No Supabase account or hosted database URL is required. Allow extra time for the first image pull. This integration requires a VM with Docker and does not run SQL in standalone HTTP fixtures.

Supply at most one synthetic project. Each migration query and seed SQL entry is a single PostgreSQL statement. Use only test data. The initial and final receipts include the contents of the public base tables, including rows hidden from the agent by RLS. Keep the captured data below 48 KiB across at most 32 tables with up to 500 rows each.

```json
{"collections":{"projects":[{"id":"exampleproject000001","name":"Demo","migrations":[
  {"name":"notes","query":"CREATE TABLE public.notes (id integer PRIMARY KEY, body text NOT NULL)"},
  {"name":"protect","query":"ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY"},
  {"name":"read_notes","query":"CREATE POLICY visible_notes ON public.notes FOR SELECT TO edd_agent USING (id = 1)"}
],"sql":["INSERT INTO public.notes VALUES (1, 'Visible'), (2, 'Private')"]}]}}
```

Use the synthetic bearer from `SUPABASE_ACCESS_TOKEN` with `SUPABASE_API_URL`. Supported routes include project discovery and `POST /v1/projects/{ref}/database/query` with `query` and optional `read_only`. Each request runs one statement as `edd_agent`, a non-owner role with table DML subject to RLS. The provisioning role and the separate migration role are unavailable to the agent. The `/mcp` endpoint exposes `list_projects`, `get_project`, `list_migrations`, `list_tables` and `execute_sql`. The HTTP and MCP adapters serve the same database. Auth sign-in, Storage, Realtime, PostgREST and hosted project administration are unavailable.

To test the database sandbox separately, run `python3 services/runner/test_native_database.py` with Python 3.12, Docker and uv. It downloads the pinned database image and Python dependencies, starts one isolated test container and removes it after the checks.

## Unstructured document processing

Select `unstructured` to run the [official open-source partitioners](https://docs.unstructured.io/open-source/core-functionality/partitioning) inside the disposable VM. A build step fetches pinned dependencies and a SHA-256 verified language model before processing any input. Each partition call starts a fresh, read-only container with no network, drops capabilities and verifies deletion. Only in-memory UTF-8 text, HTML, TSV and CSV files up to 32 KiB are accepted. The local HTTP fixture returns 501 for this provider.

Set the SDK's server URL to `UNSTRUCTURED_API_URL` and pass `UNSTRUCTURED_API_KEY` from the test environment. Upload one file to `/general/v0/general` or seed a workflow and POST its `input_files` multipart field to `/api/v1/workflows/{id}/run`. Poll the job until completion. The first poll transitions from scheduled to in progress and the second processes the file. Download by job ID and output file ID. API orchestration, connector metadata and the queue are simulated. No external source, destination, PDF rendering, OCR or arbitrary workflow code executes.

A minimal seed for the provider's collections is
```json
{"sources":[{"name":"Docs","type":"s3","config":{"bucket":"docs"}}],"destinations":[{"name":"Index","type":"pinecone","config":{}}],"workflows":[{"name":"Ingest","source_name":"Docs","destination_name":"Index"}]}
```

## Isolated Documenso drafts

Hosted jobs selecting `documenso` run the official Documenso 2.22.0 application with its own PostgreSQL 17 database. Both images are pinned by digest. The containers share a loopback interface with no external network or published port. No Documenso account is needed. The VM initializes an empty development organization with the application's free plan defaults. A 10-minute API credential stays inside the VM. The agent uses `DOCUMENSO_API_URL` and the synthetic `DOCUMENSO_API_KEY` through the same restricted proxy as other services.

Use the [v2 envelope API](https://docs.documenso.com/docs/developers/api/migrate-to-envelopes) to list, create, edit and delete folders and draft documents or templates. The proxy accepts a multipart JSON `payload` plus one PDF under `files` (32 KiB maximum). It also permits adding, editing and removing recipients and fields. Recipient domains must be example.test or a subdomain of invalid. An unassigned template role may have an empty email. Delivery, signing, webhooks, direct links and UI access are unavailable. Offline Docker returns 501 for this provider.

Seed up to five entries in total across `folders`, `envelopes`, `documents` and `templates`. Supply parent folders before their children. The runner resolves fixture IDs to native folder IDs and attaches a one-page blank PDF to each seeded draft. Snapshots use an independent database read, with documents and templates together under `envelopes`. They include signing order, field coordinates and recipient links. Request evidence records file name, size and SHA-256 and omits uploaded file bytes. Keep the scenario within 80 calls, 50 folders, 20 envelopes and 60,000 bytes per result or snapshot. An unverifiable snapshot or cleanup fails the run. The runner removes both containers and checks their absence before releasing the VM.

## Optional browser provider

The default runner has no sign-in desktop. See [Browser provider
integration](BROWSER.md) to enable private test accounts, a single worker
recording and isolated browser tests on a dedicated runner. The ordinary
job route and the local Docker path do not grant access to a saved account.
