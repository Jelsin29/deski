# Backend API contracts

These contracts belong to the HTTP boundary. All paths below have prefix `/api/v1`. JSON is the request/response format
except the POST SSE response described below.
Chat, History, Documents, and Settings require local SQLite and a configured
profile bearer on every read and write.
Send it only in the `Authorization: Bearer …` header over loopback. Missing or
invalid authorization for an available profile returns HTTP 401 with
`WWW-Authenticate: Bearer` and `{"detail":"Profile authorization required"}`;
for body-bearing routes this check runs before buffering or parsing the request
body. `GET /health` is public and, when given a 32–128 character URL-safe
`X-Deski-Challenge` header on a configured profile, responds with an HMAC-SHA256
`X-Deski-Server-Proof` header so the desktop can verify the backend before
sending the profile bearer or provider keys.
Missing or invalid server configuration uses the same service-specific 503 as
unavailable storage. Tokens also require the profile bearer but do not require
SQLite; their distinct error bodies are defined below.
Provider credential verification and document indexing are not implemented.

## Operations

| Method and path | Request | Success (HTTP 200 unless noted) |
| --- | --- | --- |
| `GET /health` | None | `{"status":"ok"}` |
| `POST /chat` | Required `message: string`; optional `chat_id: string or null` (default null), `document_ids: string[]` (default []) | `chat_id: string`, `message_id: string`, `message: string` |
| `POST /chat/stream` | Same `ChatRequest` as POST /chat | SSE `start`, `delta*`, `done` or `error` |
| `GET /chats` | None | `ChatSummary[]`, newest updated first |
| `GET /chats/{chat_id}/messages` | Opaque chat ID | `HistoryMessage[]`, oldest created first |
| `DELETE /chats/{chat_id}` | Opaque chat ID | HTTP **204**, no body |
| `GET /tokens` | None | One `provider`/`configured` item each for openai, anthropic, and deepseek; never keys |
| `POST /documents` | Required `document_name: string`, `content: string` | `document_id: string`, `document_name: string` |
| `DELETE /documents/{document_id}` | Opaque document ID | HTTP **204**, no body; 404 `{"detail":"Document not found"}`; 409 `{"detail":"Document is attached to a chat"}` |
| `GET /settings` | None | `provider: Provider`, `model: string` |
| `PATCH /settings` | `provider: Provider` and/or `model: string` | Complete `provider`, `model` pair |
| `PUT /tokens/{provider}` | Required `api_key: secret string` | `provider: Provider`, `configured: boolean` only |

`Provider` is exactly `openai`, `anthropic` (Claude), or `deepseek`. `claude`
is not an identifier. IDs are opaque strings, not UUIDs. Documents accept text,
never a filesystem path parameter;
`document_name` is a label, not a path to open. No files are read by these routes.
On success the authenticated document route stores the name and content unchanged
and returns only the name and a new opaque ID. Identical labels are allowed.
There is no HTTP lookup or search endpoint.

## Input and output bounds

String lengths are inclusive character counts, not byte/upload limits:

| Field | Minimum | Maximum |
| --- | --- | --- |
| Chat `message` (request) | 1 | 10,000 |
| Chat `message` (response) / history `content` | 1 | 100,000 |
| `chat_id`, `document_id`, `message_id`, each `document_ids` entry | 1 | 128 |
| `document_name` (request and response) | 1 | 255 |
| Document `content` | 1 | 1,000,000 |
| Settings `model` | 1 | 128 |
| `document_ids` (list items; OpenAPI `maxItems`) | 0 | 10 |
| Total attached document text per turn, repetitions counted | 0 | 1,000,000 |
| Token `api_key` (request only) | 1 | 4,096 |

Every string above must contain a non-whitespace character. Values are not
trimmed or normalized. The live token service rejects credentials containing
whitespace or characters outside printable ASCII with a sanitized 422. Non-string
JSON values are rejected. Request objects
reject unknown fields. Explicit null is accepted only for optional `chat_id`.
PATCH must contain at least one known field; `{}` and null field values are
invalid. Omitted PATCH fields must remain unchanged; services use
`payload.model_dump(exclude_unset=True)` to distinguish them. OpenAPI describes
PATCH fields as optional but non-null, with `minProperties: 1` to reject empty
objects. Runtime validators enforce the same rules. Response objects expose
only declared fields.

Settings persist only the provider and model. A new profile defaults to
`{"provider":"openai","model":"gpt-5"}`. Changing the provider alone leaves the
model unchanged. Settings operations do not validate provider/model compatibility
or contact the provider.

## History and document association seams

`ChatSummary` has `chat_id`, `title` (empty allowed, at most 80 characters),
`created_at`, and `updated_at`. `HistoryMessage` has `message_id`, `role`
(`user` or `assistant`),
`content` (same bounds as message), `created_at`, and required `documents` array
of `{document_id, document_name}`. Empty collections return `[]`. The HTTP history
adapter validates service results, normalizes timezone-aware dates to UTC ISO8601
(`2026-11-10T09:30:00Z`), and sorts chats descending by updated time and messages
ascending by created time. Equal timestamps retain service order. Naive dates
and invalid response fields fail with the ordinary safe 500 response.

Services raise 404 `{"detail":"Chat not found"}` for missing history/deletion
chats. `POST /chat` also declares a 404 response with a string `detail` for
service-reported missing chats. Deletion delegates once and returns 204 without a
body: the service owns removing messages and attachment references. The service
also owns persistent, non-AI title generation from the first message (max 80).
In one transaction, SQLite deletes the chat and the stored text of documents
whose last chat reference was removed. Shared documents, unattached uploads,
and original files are not removed. The first stored
message supplies the persistent title (first 80 characters, without AI).

`ChatService.send` must validate all document IDs before any mutation and raise
422 `{"detail":"Unknown document ID"}` for unknown IDs. The adapter validates
ID syntax only; document existence is service-owned. `document_ids` is non-null,
with at most 10 entries (11 is a 422 validation error) and no uniqueness
restriction: a repeated ID is attached once per repetition, in order. If the
attached text, counting repetitions, exceeds 1,000,000 characters, the turn is
rejected before any provider call or write with 422
`{"detail":"Attached documents are too large"}`. GET /models is not delivered. `TokenService.status` supplies exactly one metadata item
per provider; the guarded HTTP adapter emits openai, anthropic, then deepseek, filtering
undeclared fields and rejecting missing/duplicate/invalid provider results safely.

Both chat routes use the selected provider and model with its in-memory credential.
The provider receives the most recent user and assistant history in order, the
new message, and content for only the explicitly listed document IDs on that request. History is
windowed to the newest messages whose total content fits 200,000 characters
(`HISTORY_CHAR_BUDGET`); a message larger than the budget is dropped whole, with
everything older, and the new message and its attachments are not counted. Stored
history is unchanged. Every ID is resolved before contacting the provider. Stored attachment bodies are not
reloaded unless explicitly listed. Replayed messages can still contain quotes or
summaries from earlier turns. The profile bearer is never sent to the provider.

A successful generation saves both messages in one SQLite transaction; no write
transaction is held during generation. The returned message ID is the persisted
assistant ID. A missing chat returns 404 before generation; a chat deleted during
generation is never recreated. If the last chat referencing a listed document
is deleted while the turn is in flight, the save finds the document gone and the
turn fails like an unknown document (422 `{"detail":"Unknown document ID"}` for
`/chat`; the fixed `error` event for `/chat/stream`) and saves nothing, so a
stored reference always points to existing text. A failed generation or write saves no part of the
turn. A disconnect before saving cancels generation; once a completed turn has
been handed to SQLite, it may commit even if the client misses `done`. Read
history to reconcile that outcome. Missing storage, unsupported or unconfigured providers, and upstream
failure before start return the Chat 503. After start, failure to save the turn
produces the same terminal error frame as a failed generation.

## POST streaming producer and terminal contract

Use POST fetch with the same JSON `ChatRequest`, including optional `document_ids`
(default `[]`), not EventSource or WebSocket. Success is HTTP 200 with
`Content-Type: text/event-stream; charset=utf-8`. Each frame is `event: <name>`,
newline, `data: <compact JSON>`, then a blank line. For example:

```text
event: start
data: {"chat_id":"c_42"}

event: delta
data: {"text":"Merha"}

event: done
data: {"message_id":"m_9"}

```

`ChatService.open(ChatRequest)` asynchronously acquires an async generator.
It must validate document existence before mutation (unknown ID: HTTP 422
`{"detail":"Unknown document ID"}`), and raise known unavailability as HTTP 503.
The adapter awaits acquisition AND the first valid `StreamStart` before committing
200; HTTP errors there remain JSON HTTP errors. Empty/invalid initial streams and
unexpected acquisition failures return safe 503 `{"detail":"Chat service unavailable"}`.
Missing streaming wiring uses that same 503. Existing validation rules apply.

Producer order is exactly one `StreamStart`, zero or more `StreamDelta`, then one
`StreamDone` or `StreamError`. Payloads are respectively `{chat_id}`, `{text}`,
`{message_id}`, `{detail}`. IDs reuse opaque-ID bounds. Delta text has a
100,000-character ceiling and may be empty; error detail has a 10,000-character
ceiling. The live service rejects completed replies above 100,000 characters. JSON escaping prevents embedded CR/LF,
quotes or backslashes from injecting frames. The adapter pulls one event at a
time without accumulating the response. It validates payloads and order.
After start, exceptions, premature exhaustion, repeated start, invalid events or
producer error emit exactly `error {"detail":"Chat stream failed"}` then close;
producer error detail is never forwarded or logged. Done and error are terminal:
no further upstream event is read, and no done follows error. Cancellation is
not converted to an error frame; disconnect/cancellation closes the upstream
generator, whose `finally` must release resources. Cleanup exceptions are not
exposed. Services must propagate cancellation and keep cleanup finite; the
HTTP event adapter provides no timeout, heartbeat, persistence rollback or
provider logic. Outbound provider calls have a 60-second read-inactivity budget
and a 300-second total operation budget, with no automatic retries.
OpenAPI advertises only `text/event-stream` for 200; its union describes decoded
`{event,data}` frames, NOT a JSON response envelope. Generated TS exposes all four
event/payload models; consumers must parse SSE framing before decoding data.

## Errors and secret handling

Request bodies over 16 MiB are rejected with HTTP 413
`{"detail":"Request too large"}`; provider token writes return
`{"detail":"Token request failed"}` at the same status. The cap counts received
bytes, not the declared Content-Length, and applies once a route reads the body.

Missing service dependencies raise HTTP 503 with these exact JSON bodies. The
History, Documents, and Settings bodies also apply when local storage is unavailable:

- Chat: `{"detail":"Chat service unavailable"}` (generic). Before a stream has
  started, specific provider failures can return 503 with `Provider credential not
  configured`, `Provider credential rejected`, `Provider rate limited`, or
  `Provider timed out`. No upstream message or key is forwarded.
- History (list/messages/delete): `{"detail":"History service unavailable"}`
- Documents (upload/delete): `{"detail":"Document service unavailable"}`
- GET/PATCH Settings: `{"detail":"Settings service unavailable"}`
- Tokens: `{"detail":"Token service unavailable"}`

Dependencies may fail before body validation; an unavailable service can therefore
produce 503 even for an invalid request. With a service wired, invalid input is
422 and is rejected before calling the service. Ordinary validation (including
malformed JSON) now returns only `{"detail":"Invalid request"}`. Validation
inputs, locations and context are not echoed. All JSON error bodies have a string
`detail`; clients must no longer expect FastAPI's validation arrays.

Ordinary HTTP exceptions preserve status codes, headers and intentional string
detail (including the 503 messages above). Non-string detail becomes
`{"detail":"Request failed"}` rather than stringifying potentially sensitive data.
Unexpected exceptions, including invalid service responses, return HTTP 500
`{"detail":"Internal server error"}` without exception details or logging by this
handler. Services must keep intentional HTTP messages/headers safe for clients.
OpenAPI describes 422 and 500 with `ErrorResponse`; regenerate TypeScript with
`npm run gen-types`. Health remains exactly HTTP 200 `{"status":"ok"}`.

Token provider paths with one or more trailing slashes are rejected without redirects or
`Location` headers: PUT returns HTTP 400 `{"detail":"Invalid token path"}`; other methods
return HTTP 405 `{"detail":"Method Not Allowed"}` (HEAD has no response body).
This transport-only token suffix guard is excluded from OpenAPI and invokes no
service. Other suffixes remain invalid (PUT returns a fixed 404; other methods
return 405). Collection paths `/tokens/`, `/tokens//`, and further slash-only
suffixes preserve HTTP 404 `{"detail":"Not Found"}` for GET, PUT, POST, DELETE,
HEAD, OPTIONS, PATCH, TRACE, and CONNECT (HEAD has no body). They never redirect,
emit `Location`, or invoke token dependencies/services, including when query strings
contain secrets.
The collection guard matches slash-only suffixes, leaving provider routes intact.
FastAPI `redirect_slashes` is disabled globally, so trailing-slash paths never
emit `307` redirects or `Location` headers.

Token routes alone replace validation errors (including malformed JSON and
invalid provider paths) with HTTP 422 `{"detail":"Invalid token request"}`.
Token HTTP exceptions (including from the profile guard) keep their status but
discard detail and headers: 503 uses the unavailable body above; other statuses
use `{"detail":"Token request failed"}`. A missing or invalid bearer with a
configured profile therefore returns 401 without a `WWW-Authenticate` header. Unexpected exceptions, including invalid
service responses, return HTTP 500 `{"detail":"Token service failed"}`. This
boundary does not log request bodies or caught exceptions. Its existing route
handler and path guard take precedence over the ordinary error policy; token
messages and header redaction are unchanged.

`api_key` uses Pydantic `SecretStr`; OpenAPI marks it write-only/password and
contains no credential examples. Success contains metadata only. An authorized
`PUT /tokens/{provider}` replaces the selected provider credential in this backend
instance's memory. `configured` means a credential is present, not that it has
been verified with the provider. No format/prefix, expiry, or provider-validity
assumptions are made. OpenAI, Anthropic, and DeepSeek credentials are independent.
Credentials are lost on backend restart and are never put in SQLite, a file,
or the OS keychain. The token routes do not send credentials to providers, return
them, or log them. Chat uses the configured credential for provider requests.
Keep the backend on loopback.

## Extending the service seams

The application lifespan wires Chat, History, Documents, and Settings to SQLite. Missing
integrations must never become success fallbacks. The Health route stays
independent of services and database readiness.

Implement the corresponding asynchronous Protocol outside the HTTP layer:

- `ChatService.send(ChatRequest) -> ChatResponse`
- `ChatService.open(ChatRequest) -> AsyncGenerator[ChatStreamEvent, None]`
- `HistoryService.list_chats() -> list[ChatSummary]`
- `HistoryService.messages(chat_id: str) -> list[HistoryMessage]`
- `HistoryService.delete(chat_id: str) -> None`
- `DocumentService.create(document_name: str, content: str) -> str` (the route builds the `DocumentResponse`)
- `DocumentService.delete(document_id: str) -> None` (raises `DocumentNotFound` or `DocumentAttached`; routes map them to 404/409)
- `SettingsService.get() -> SettingsResponse`
- `SettingsService.update(SettingsPatch) -> SettingsResponse`
- `TokenService.configure(Provider, TokenRequest) -> TokenResponse`
- `TokenService.status() -> list[TokenResponse]`

Replace only the relevant `get_*_service` wiring when its real implementation is
ready. Until then leave its explicit 503. Contract tests can override the getters
with `app.dependency_overrides[get_*_service]`. SQLite integration tests run the
real lifespan with a temporary path passed to `create_app(database_path=...)`. Run locked pytest and Ruff from `apps/backend` (see its
README); verify delegation, no calls/mutation for invalid inputs, secret-safe
errors, OpenAPI, and the unchanged Health response. Commit/PR explanations of
this ownership decision are handled by the integration owner separately.
