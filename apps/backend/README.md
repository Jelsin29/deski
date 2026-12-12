# Deski backend

FastAPI HTTP contracts with a deterministic health route and injectable Chat,
History, Document, Settings, and Token service boundaries. History, Documents, and
Settings use SQLite and require a local profile bearer. The same bearer protects
`/tokens`, which manages separate provider credentials in process memory, and both
chat routes. The backend does not issue profile
tokens or manage the desktop process.

## Requirements and setup

Use uv and Python 3.12 (supported range: `>=3.12,<3.13`, selected in
`.python-version`). The scaffold was checked with Python 3.12.16 and uv 0.13.6.
Run all commands below from `apps/backend`:

```sh
uv sync --locked
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000
```

The explicit development bind is loopback only. Stop the server with Ctrl-C.
`GET http://127.0.0.1:8000/api/v1/health` returns HTTP 200 and
`{"status":"ok"}`. This is a liveness response, not a database or AI readiness
check. FastAPI's development API docs are at `/docs`. Trailing-slash redirects
(`redirect_slashes`) are disabled globally.

Health needs no credential. To enable Chat, History, Documents, Settings, and Tokens, have the trusted
local launcher generate a fresh URL-safe bearer from at least 32 cryptographically
random bytes (for example with `secrets.token_urlsafe(32)`), retain it in memory,
and pass it privately as `DESKI_PROFILE_TOKEN` in the backend child's environment.
Use the same value in the client's `Authorization: Bearer …` header. Do not put it
in command arguments, URLs, files, or logs. Missing or invalid server configuration
leaves these operations at 503; with a configured live service, missing or invalid
authorization returns 401. Restart with a fresh bearer to rotate it. No CORS
middleware is enabled. Keep the backend on loopback; do not expose it to a network.

## API contracts and teammate integration

All routes use `/api/v1`. Health remains exactly HTTP 200 `{"status":"ok"}`.
Chat uses the current local model setting and an in-memory credential for the
selected provider (OpenAI, Anthropic, or DeepSeek). Missing storage or provider
configuration, unsupported providers, and upstream failures before streaming
begins return the documented Chat 503. Outbound provider calls have explicit
finite connect, per-read inactivity, write, pool, and whole-operation budgets
and are never retried automatically; all failures carry fixed safe details
without provider bodies or credentials. All of these are HTTP 503:
`{"detail":"Chat service unavailable"}` for storage and other upstream failures,
`{"detail":"Provider credential not configured"}` when the selected provider has
no credential, `{"detail":"Provider credential rejected"}` when the provider
rejected the credential (upstream 401/403), `{"detail":"Provider rate limited"}`
(upstream 429), and `{"detail":"Provider timed out"}` when a budget expired.
Once a chat stream has started, failures stay the fixed
`{"detail":"Chat stream failed"}` error event regardless of category.

| Operation | Input | Success (HTTP 200 unless noted) |
| --- | --- | --- |
| `POST /chat` | `message`, optional `chat_id`, `document_ids` (default []) | `chat_id`, `message_id`, `message` |
| `POST /chat/stream` | Same as POST /chat | POST SSE: start, delta*, done or error |
| `GET /chats` | None | Chat summaries, newest updated first |
| `GET /chats/{chat_id}/messages` | Chat ID | Messages/documents, oldest created first |
| `DELETE /chats/{chat_id}` | Chat ID | **204**, no body (404 if missing) |
| `GET /tokens` | None | Metadata for openai, anthropic, and deepseek; never keys |
| `POST /documents` | `document_name`, text `content` | `document_id`, `document_name` |
| `DELETE /documents/{document_id}` | Document ID | **204**, no body (404 `Document not found` if missing; 409 `Document is attached to a chat` if any message references it) |
| `GET /settings` | None | `provider`, `model` |
| `PATCH /settings` | `provider` and/or `model` | Complete `provider`, `model` |
| `PUT /tokens/{provider}` | Secret `api_key` | `provider`, `configured` only |

Providers are `openai`, `anthropic` (Claude), and `deepseek`. Nonblank string bounds are:
user message 1–10,000 characters; IDs/model 1–128; document name 1–255; document
content 1–1,000,000; API key 1–4,096. Assistant replies keep the same nonblank
validation at a larger 100,000-character ceiling across completion, history,
and streaming, so normal provider output is accepted consistently; a blank or
longer reply fails safely without persisting anything. Stream delta frames
remain individually unbounded by a minimum. Strings are preserved, not trimmed.
Request objects forbid unknown fields; only optional `chat_id` permits explicit null.
Settings PATCH rejects empty objects and explicit null; omitted fields stay
unchanged. Documents have no filesystem-path input.

Missing-service bodies are `{"detail":"Chat service unavailable"}`,
`{"detail":"History service unavailable"}`,
`{"detail":"Document service unavailable"}`,
`{"detail":"Settings service unavailable"}`, and
`{"detail":"Token service unavailable"}` (HTTP 503). Dependencies can fail
before validation. With a service present, invalid input returns 422 before any
service call. Ordinary validation returns `{"detail":"Invalid request"}` without
input/context. All JSON errors use string `detail`: ordinary HTTP exceptions keep
status, headers and intentional string detail; non-string detail becomes
`{"detail":"Request failed"}`. Unexpected errors (including invalid service
responses) return HTTP 500 `{"detail":"Internal server error"}` without details
or logging by the handler. Services must keep intentional HTTP messages/headers
safe. OpenAPI and generated TypeScript describe the string 422/500 bodies.
Token-only validation returns `{"detail":"Invalid token request"}` without
echoing input; token service HTTP errors discard headers/detail (503 as above; other statuses
use `{"detail":"Token request failed"}`). Unexpected token errors return 500
`{"detail":"Token service failed"}` without logging caught exceptions.
Token provider trailing-slash paths never redirect or emit `Location`: PUT returns
400 `{"detail":"Invalid token path"}`; other methods return 405 (HEAD has no body).
Collection slash-only paths (`/tokens/`, `/tokens//`, etc.) instead preserve 404
`{"detail":"Not Found"}` for GET/PUT/POST/DELETE/HEAD/OPTIONS/PATCH/TRACE/CONNECT
(HEAD body empty),
without redirects or `Location` even with credential-bearing query strings.
These rejection guards never invoke dependencies/services; provider routes and
non-token routing are unchanged.

History dates are timezone-aware and normalized to UTC ISO8601 by the adapter,
which also guarantees ordering. Empty titles are allowed (max 80 characters).
Services own title generation/persistence, unknown-document 422 validation before
mutation, and missing-chat 404. A successful chat deletion removes its messages
and deletes stored attachment text only when no other chat references it.
Unattached uploads and original files are not removed. A turn lists at most 10
`document_ids` and at most 1,000,000 characters of attached text in total
(repetitions counted); beyond that, 422 `Attached documents are too large`.
The provider receives only the most recent stored messages whose total content
fits 200,000 characters (oldest first); a message that alone exceeds the budget is
dropped whole, never truncated, along with everything older. The new message and
its attachments are always sent and do not count against that budget. Stored
history is never trimmed: `GET /chats/{chat_id}/messages` returns every message.
`DELETE /documents/{document_id}` removes an upload's text in one write transaction
only when no chat message references it (the desktop uses it to discard uploads
of a failed turn); a referenced document is kept (409).
If a chat deletion removes a listed document while a turn is in flight, that
turn is not saved (422 `Unknown document ID`, or the stream's fixed `error`
event). `POST /documents` stores
the submitted text and label as-is and
returns only the label and a new opaque ID. There is no HTTP retrieval endpoint
or indexing. Chat sends document content only for IDs explicitly attached to
that request.

## Local storage

Startup creates `Deski/deski.sqlite3` under the local user data directory:
`~/Library/Application Support` on macOS, `%LOCALAPPDATA%` (or `~/AppData/Local`)
on Windows, and `$XDG_DATA_HOME` (absolute paths only) or `~/.local/share`
elsewhere. Importing the app does not open or create the database. On POSIX the
Deski directory and database must be owned by the current user and inaccessible
to other users; new paths use modes `0700` and `0600`. Windows uses inherited
profile permissions. The database is not encrypted and does not store credentials.
Only run the server on loopback.

The initial settings are `openai` and `gpt-5`. PATCH persists only supplied
fields and does not check with a provider. When startup cannot initialize the
database, Chat, History, Documents, and Settings return their documented 503 until restart; Health
remains a liveness check. Storage errors during requests also return those 503s.
A validated Deski v1 profile is upgraded atomically to v2 by adding the document
table; existing attachment references are unchanged and do not supply document text.
Run lifespan integration tests with `create_app(database_path=..., profile_token=...)`,
a synthetic bearer, and a private temporary directory, not the default user profile.

POST `/chat/stream` uses the `ChatService.open` async-generator seam;
missing wiring returns the same Chat 503. Acquisition and the first start event
are preflighted before HTTP 200. Success is `text/event-stream`, with blank-line
framed `event:` and JSON `data:` lines. Events carry start `{chat_id}`, delta
`{text}`, done `{message_id}`, or error `{detail}`. After start all failures use
fixed `Chat stream failed` detail and close, without a subsequent done. Done is
also terminal; disconnect/cancellation closes the upstream generator and
propagates cancellation. A successful turn commits both messages before done;
a failed generation saves neither message.
See the complete contracts for producer obligations, bounds, and framing types.

Keys use `SecretStr` at the HTTP boundary. Provider keys remain in memory until
replacement or restart; they are not echoed, persisted, or verified by `/tokens`.
The service rejects keys containing whitespace or non-printable-ASCII characters
rather than recording a key the HTTP adapter cannot send. OpenAPI has no credential
examples. Do not send secrets to unrelated routes.

[Complete contracts and extension instructions](../../docs/api-contracts.md)
describe bounds, errors, and service Protocols. Implement those async interfaces
in teammate-owned modules, then replace the corresponding `get_*_service`
wiring. Keep defaults at 503 until real services exist. Tests can override these getters with fakes; no simulated success fallback is
enabled in the application.

## Provider adapter

OpenAI and DeepSeek use the OpenAI-compatible Chat Completions adapter; DeepSeek
targets `https://api.deepseek.com/chat/completions`. Claude uses the Anthropic
Messages adapter. Each adapter's `complete(model=..., messages=..., credential=...)`
returns text. Use `async with adapter.stream(...) as deltas` and iterate `deltas`
for incremental text; exit the context even when stopping early. The adapter
reports upstream failures as `ProviderError` and propagates cancellation.
T4 owns orchestration and credential lookup; the adapter takes all call data explicitly.

The optional `endpoint` is the full HTTPS Chat Completions URL and is trusted
operator configuration only, never request input. The operator must trust the
endpoint with the supplied provider credential and message contents. The adapter
uses TLS verification and disables redirects and environment proxies. Do not enable
HTTPX/httpcore wire diagnostics in deployments that handle credentials. Tests inject
an HTTPX transport through `create_app(provider_transport=...)` and do not
contact providers. The adapter receives the provider credential, never the
profile bearer.

## Checks

```sh
uv run --locked pytest
uv run --locked ruff check .
uv run --locked ruff format --check .
```

If coverage.py 7.13.4 is already available in the backend environment, measure
all production modules (not just the modules imported by a selected test):

```sh
coverage_dir=$(mktemp -d)
export COVERAGE_FILE="$coverage_dir/.coverage"
uv run --locked --no-sync python -m coverage run --branch --source=app -m pytest
uv run --locked --no-sync python -m coverage json --fail-under=100 -o "$coverage_dir/coverage.json"
```

The JSON reports line and branch totals separately. Both covered counts must
equal their respective totals, and `files` must include every Python source under
`app/`. The project lockfile does not yet provision coverage.py in a fresh clone.

The health and contract tests use httpx's ASGI transport in process; they do not
start a server or exercise Electron, platform networking, or desktop/backend
integration. Contract tests verify delegation through fake services, rejected
inputs without service mutation, token redaction, and OpenAPI.
`uv.lock` records runtime and development dependencies. Keep it committed and
use locked sync/run commands for reproducibility; do not use pip.

## Generated types and wheel packaging

From the repository root, `npm run gen-types` derives TypeScript declarations
from public `app.openapi()` without a server. `npm run gen-types:check` checks
freshness without writing. `npm run build-backend` produces a Python wheel, not
a standalone executable; `npm run build-backend -- --verify` inspects its contents
and verifies installed health/503 behavior outside the source checkout. Packaging
uses explicit app discovery and pinned Hatchling; uv now installs the app package
instead of treating this directory as a non-package project.

`npm run dev` starts this loopback backend on an ephemeral port (unless
`DESKI_BACKEND_PORT` is set) and the desktop together with one fresh profile
bearer shared privately through their process environments, after building the
desktop bundle without the token. The desktop-only command remains
`npm run dev:desktop` and needs a separately configured backend and matching
`DESKI_PROFILE_TOKEN`. Read [tooling details](../../docs/development-tooling.md)
for exact commands, lifecycle guarantees, packaging limits, and unverified platforms.

## Responsibility boundaries

- `app/main.py`: ASGI application composition and router registration.
- `app/api/v1/`: central router, HTTP contracts, Protocols and dependency getters;
  keep transport concerns here. These schemas are provisional boundary models.
- `app/domain.py`: models shared by routes, services and storage; services and
  `app/db/` import from here, never from `app/api/`. `app/core/` holds pure helpers.
- `app/services/`: History, Documents, and Settings operations behind repository ports; clock, id source and provider time budgets are injectable
  (`now`, `new_id`, `Budgets`) with production defaults.
- `app/db/`: SQLite schema, adapters, and transaction boundaries.
- `tests/`: observable API behavior in process, including real SQLite.

The following boundaries are reserved, documented here instead of creating empty
modules. Create them only when real functionality needs them:

| Future path | Responsibility |
| --- | --- |
| `app/core/` | Validated settings and cross-cutting application policy |
| `app/schemas/` | Shared domain schemas if later needed beyond the API boundary |

Future routes should call application services rather than implement persistence
or provider calls directly. Later schema upgrades, model providers, secrets,
CORS policy, and desktop-managed startup remain separate
work; none are implied or provisioned by this foundation.
