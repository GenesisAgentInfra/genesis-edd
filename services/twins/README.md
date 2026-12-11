# Genesis Twins

Start a short-lived, isolated copy of the shipped HTTP fixtures listed by `GET /v1/catalog`. Each run starts from its own seed. Reads and writes go through the same Genesis service definitions used in local EDD packages. These fixtures implement a subset of each provider's API. They do not send real messages or provide a browser UI.

## Use the CLI

Use Node 22+. Set `TWINS_URL` to the trusted origin. The provisioning process needs `TWINS_CREATE_KEY` from the service operator. An agent needs only the URL and agent credential returned for its run. No user login is required.

```sh
node cli.mjs catalog
node cli.mjs create --service slack --service gmail --session demo.session.json --ttl 600
node cli.mjs env --session demo.session.json
node cli.mjs state --session demo.session.json
node cli.mjs events --session demo.session.json --after 0
node cli.mjs reset --session demo.session.json
node cli.mjs destroy --session demo.session.json
```

Run these commands from `services/twins`. The session file is created with owner-only permissions. Keep it outside the agent sandbox. `env` prints JSON with provider URL/token environment variables suitable for the agent. Inject them through your launcher and avoid logging their values. SDKs must be configured to use the supplied base URLs. A Gmail base URL is followed by the provider's `/gmail/v1/...` path. A Slack base URL is followed directly by the method, such as `/chat.postMessage`. Existing EDD runs keep their local environment unless the caller configures the hosted endpoints and network access.

Pass `--seed seed.json` at creation to replace selected collections. For example, `{"slack":{"messages":[]}}` starts with an empty message history and retains the default channels. Seeds accept data only. Fixture routes and rules are operator-owned.

## HTTP API

| Method and path | Credential | Result |
| --- | --- | --- |
| `GET /healthz`, `GET /v1/catalog` | None | Database readiness or available service names and environment keys |
| `POST /v1/runs` | Provisioning | Create with `services`, optional `seed` and `ttl_seconds`. Returns the run ID, owner and agent tokens, relative service URLs and expiry |
| `GET /v1/runs/{id}` | Owner | Generation, expiry and last event sequence |
| `GET /v1/runs/{id}/state` | Owner | Current collections by service |
| `GET /v1/runs/{id}/events?after=0&limit=20` | Owner | Ordered receipts and a pagination cursor |
| `POST /v1/runs/{id}/reset` | Owner | Restores creation-time data and increments the generation. Earlier receipts stay readable |
| `DELETE /v1/runs/{id}` | Owner | Removes data, receipts and both credentials |
| `/v1/runs/{id}/services/{service}/{provider-path}` | Agent | The selected provider's simulated HTTP interface |

Credentials use the HTTP Bearer scheme. Each run has two independently random tokens. Postgres stores their hashes. The owner and agent tokens grant different operations. Invalid or expired run credentials return 404. The service never opens outbound connections to providers. Send synthetic evaluation data only. The ledger retains request bodies, query parameters and responses until deletion or expiry. It omits request headers.

Provider state and its receipt commit in the same PostgreSQL transaction. Calls within a run execute in sequence. Different runs can proceed independently. A failed provider lookup produces a receipt with HTTP 404. Export the state and evidence **before** destroying the run. The default TTL is one hour (range 60 seconds to 24 hours). Expired credentials stop working immediately. A background job deletes expired data in batches. Each run accepts up to 1,000 recorded provider calls, and each service has a 512 KiB state limit. The request body limit is 64 KiB.

## Provider behavior

| Name | API root after the run-specific base | Examples and limits |
| --- | --- | --- |
| `github` | `/repos` | REST issues, comments, pull requests and reviews for one repository. No GraphQL. |
| `linkedin` | `/rest` | Posts return their identifier in `x-restli-id`. URL-encode it for reads and deletes. |
| `gmail` | `/gmail/v1` | Messages, threads and drafts. Mail stays in the session. |
| `notion` | `/v1` | Search, page writes and database queries against seeded schemas. |
| `slack` | `/` | Web API calls such as `chat.postMessage` and `conversations.history`. |
| `google-slides` | `/v1/presentations` | Create and read presentations and pages, change slide order, add shapes and edit text in atomic batches. Seed a title and an optional array of `requests`. Layout geometry and rendering are unavailable. |
| `google-workspace` | `/admin/directory/v1` | Seed users and groups in a synthetic tenant. Inspect domains and organization units, change user metadata and manage groups, roles and nested membership. Meet resolves speaker identities at initialization. No user passwords, mail, OAuth or Apps Script. |
| `resend` | /emails, /contacts, /templates, /broadcasts, /events | Contact properties, segments, topics, published versions, idempotency, strict batches, test outcomes, scheduled cancellation, broadcast filters, one-step event membership and captured webhooks. No external sends, DNS, real timers, outbound attachments or full automation engine. |
| `linear` | `/graphql`, `/mcp`, `/mcp/readonly` | Teams, users, projects, cycles, states, labels, issues, comments, cursor pagination and common filters. Shared GraphQL and MCP state. Bounded client selections and one mutation per document. No OAuth, webhooks, uploads or complete schema. |
| `dropbox` | `/2/files` | App-folder tree, binary content and block hash, IDs and paths, revisions, conflicts, restore, copy, move, delete, filename search and incremental listings. No external delivery, sharing, team administration, batch uploads or webhooks. |
| `excel` | `/v1.0/me/drive/items/{id}/workbook` | Worksheets, bounded ranges (4,096 cells), local arithmetic and aggregates, persistent and temporary sessions. Hosted OneDrive shares the XLSX bytes and access grants. Replacing bytes externally invalidates the workbook. No XLSX import, tables, charts, cross-sheet formulas or editor UI. |
| `onedrive` | `/v1.0/me/drive` | Bounded binary files, folders, path and ID lookups, moves and direct grants. GET content returns bytes directly without a signed redirect. No live links, invitations, version history, upload sessions or browser UI. |
| `microsoft` | `/v1.0` | Directory, group members and a single delegated Outlook mailbox. Folder counts, filtering, drafts, replies, moves, deletes and accepted submissions. No external delivery, OAuth grant flow, attachments, calendar, Teams or Dataverse. |
| `loops` | `/api/v1` | Create, find, update and delete contacts. Track list membership, typed properties, events and transactional requests with idempotency. Seed published templates with `dataVariables` names. The outbox captures accepted requests only. No delivery, attachments, campaign UI, workflow execution or webhooks. |
| `attio` | `/v2` | Seed companies, people and deals. Query, create, upsert, link and delete records, add notes and update tasks. No external enrichment, custom lists, meetings, OAuth or webhooks. |
| `google-meet` | `/v2` | Look up spaces, conference records, participants, transcripts, entries and recording metadata. Use `clock: [{"now": "...", "viewer": "..."}]` to check availability and expiry. Hosted fixtures may resolve `event_id` from Calendar. Live calls and video are unavailable. |
| `google-drive` | `/drive/v3` | Seed folders and text files, search and move metadata, inspect direct permissions. Use `fields` to select data. No email, uploads, shared drives or OAuth. Hosted runs link Drive to selected Docs, Sheets and Slides by file ID. Standalone containers keep separate stores. |
| `google-docs` | `/v1/documents` | Text documents on the first tab, UTF-16 ranges, batch edits, revisions, styles and named ranges. No tables, embedded objects or concurrent merges. |
| `google-sheets` | `/v4/spreadsheets` | A1 ranges, tab changes, typed values, append, clear and value batches. No formula evaluation, charts or formatting. |
| `google-calendar` | `/calendar/v3` | Seed `calendars` and `events` with a `calendarId` on each event. Supports time windows, pagination, event moves, ACL records and free/busy. Recurrence, push delivery and incremental sync are unavailable. |
| `discord` | `/api/v10` | Seed `users`, `guilds`, `channels` and `messages` with string IDs. The first bot is the caller. Text messages, threads, pins and reactions share channel state. No gateway or multipart uploads. |

The hosted API authenticates the run token. Within an EDD package, pass the supplied synthetic SDK token with the provider's normal scheme, such as `Bot` for Discord. Local Docker runs include the same protocol handlers in the generated `standin.py`. Use `eval sync` to refresh a kit.

### Slack over MCP

Connect a Streamable HTTP client to the Slack provider base plus `/mcp` using the same bearer token. In the isolated container use `$SLACK_URL/mcp`. The endpoint supports the 2025-11-25 handshake and JSON replies. Use `tools/list` to inspect arguments. The 19 tools cover workspace search, conversations, messages, threads, users, drafts and canvases. Search sees the session's seeded files. Sending a message through MCP changes the same collection as `chat.postMessage`. Scheduling stores a record without delivering it. Drafts stay separate. The endpoint does not offer an OAuth login or server-initiated events.

## Run locally

Start a disposable PostgreSQL database and set `DATABASE_URL`. Use a randomly generated provisioning secret with at least 32 characters. Run these commands from this directory.

```sh
export TWINS_CREATE_KEY="$(openssl rand -hex 32)"
uv sync --frozen --python 3.12
uv run --frozen uvicorn twins.app:app --host 127.0.0.1 --port 8080
```

Use `TWINS_URL=http://127.0.0.1:8080` for the CLI. The service applies schema migrations on startup under a PostgreSQL advisory lock. For a complete contract test, point `DATABASE_URL` at a disposable local database and run `uv run --frozen python tests/run_integration.py`. This launches two API processes, exercises the CLI and cleans up its transient runs.

## Deploy on Railway

1. Create an API service and PostgreSQL in one Railway project environment. Reference the private Postgres `DATABASE_URL` on the API service. Configure the generated secret as `TWINS_CREATE_KEY`, set `PORT=8080`, and set the deployment health check path to `/healthz`.
2. From this directory, run `python3 stage.py /path/to/new/build-context`. It selects only application code, pinned dependencies and the registered provider definitions plus their shared engine. No credentials or evaluation data should be in the build context.
3. Deploy that directory as the build root using `railway up /path/to/new/build-context --path-as-root --project PROJECT --environment ENV --service twins-api`. Railway builds the Dockerfile. Keep the database private. Same-environment clients can call `http://twins-api.railway.internal:8080`. Clients outside Railway need separately configured connectivity and TLS.

The Docker build uses `requirements.lock` with hashes. After a dependency change, run `uv lock` and `uv export --frozen --no-dev --no-emit-project --format requirements-txt --output-file requirements.lock`. To extend the HTTP catalog, add and test a fixture in `skills/write-eval/assets/standins`, then add its name to `skills/write-eval/assets/hosted.json` and run the integration suite. Future adapters for other protocols can use the same run and evidence store.
