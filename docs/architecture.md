# Architecture: foundation and next boundaries

The current foundation has two separate applications. The desktop calls the
loopback backend through its IPC bridge, while a root development command can
start both. The desktop does not manage the backend process lifecycle.

## Current responsibilities

| Location | Implemented responsibility |
| --- | --- |
| `apps/desktop/src/main/` | Electron window lifecycle, validated IPC handlers, backend HTTP client and opt-in fake API |
| `apps/desktop/src/preload/` | Narrow typed `window.deski` bridge over IPC |
| `apps/desktop/src/renderer/` | Framework-free TypeScript chat UI (features, Atomic Design components, pages) |
| `apps/backend/app/main.py` | FastAPI application composition and router registration |
| `apps/backend/app/api/v1/` | Versioned HTTP contracts and routes; unavailable services return 503 |
| `apps/backend/app/services/` | History, Documents, and Settings use cases with repository ports |
| `apps/backend/app/db/` | Local SQLite schema, transactions, and repository adapters |
| `apps/backend/app/rag/` | Document loading, chunking, embedding and vector retrieval behind swappable protocols |
| `packages/api-types/` | Generated declarations from public `app.openapi()` |
| `scripts/` | Local generation, developer process coordination, wheel build and fixture tests |
| `docs/` | Architecture and AI-use records |

Electron main is privileged; the renderer must remain separate from Node.js and
operating-system APIs. The window enables sandboxing and context isolation,
disables Node integration, and denies navigation, new windows, and permissions.
Its CSP keeps content local and denies network connections: the renderer reaches
the backend only through the preload bridge, whose IPC payloads the main process
validates before forwarding them over HTTP. See the
[desktop contract](../apps/desktop/README.md) for controls and verification limits.

Atomic Design applies to **UI composition**, not the backend. The chat UI now
has real reuse, so it uses atoms (icons, buttons), molecules (attachment chips,
messages, notices), organisms (sidebar, composer, message list) and pages.
Lower-level UI tiers must not import pages.

FastAPI exposes `GET /api/v1/health` as liveness, not database or AI readiness.
Routes belong in the versioned API layer; use cases belong in services.
The [backend contract](../apps/backend/README.md) describes its in-process test
and loopback-only launch. Loopback does not identify the caller: the production
History, Documents, Settings, and Tokens dependencies also require the profile
owner's bearer before handing a request a live service. The bearer stays out of SQLite. This is not a
network deployment or protection against processes that can read the owner's
process state or files.

## Local persistence

The ASGI lifespan initializes a versioned SQLite database in the local user
profile and injects repository adapters into the History, Documents, and Settings services.
Tests can run the same composition using a private temporary path. Services run
blocking storage off the event loop. Every operation opens a bounded, closed
connection; reads use a snapshot and writes use explicit transactions with
foreign keys enabled. Initialization does not rewrite an unknown database or
schema version. A failed initialization leaves History, Documents, and Settings unavailable
until restart, without affecting Health.

Chat deletion removes messages, attachment references, and stored document text
that loses its last chat reference, all in one transaction. Shared documents,
unattached uploads, and original files are retained. SQLite secure deletion is
enabled on writes; this is not an encrypted
store or a guarantee of erasure from filesystem snapshots or backups. The chat
writer reuses `create_chat` and `append_message` in one write transaction after
provider completion. When extending an existing chat it checks for the chat in
that transaction, so deletion during generation cannot recreate it. Provider
credentials are never stored in SQLite.

The application factory creates an in-memory credential store for each provider
(OpenAI, Anthropic, and DeepSeek) and injects them into the token HTTP service
independently of SQLite. The store starts empty after restart. There are no file, keychain, or
environment reads for provider credentials. Tokens exposes only configured
metadata; it does not validate credentials with a provider. Chat uses the
store's internal `current()` method to get the latest credential
without involving the HTTP token service.

The current SQLite schema is v3. Version 2 added a standalone documents table;
version 3 allows DeepSeek in settings. Startup checks the existing schema and
upgrades recognized v1 and v2 profiles without rewriting unknown databases.
Migration preserves attachment snapshots; legacy references without stored
text are not converted into documents.

The internal document service resolves explicitly selected IDs in caller order,
including duplicates; unknown IDs reject the whole selection. Local search filters
that same selection by a Unicode case-insensitive literal content substring and
returns no matches for a blank query. Search does not use labels, enumerate the
profile, expose an HTTP endpoint, or authorize disclosure to a provider.

## Planned architecture — not implemented

Desktop-managed backend startup is future work: define ownership, loopback binding,
readiness checks, bounded startup/shutdown, crash handling, and cleanup so child
processes do not outlive the app. A health response alone is not an integration
security design. Later, Electron main should provision a fresh bearer for the
backend child and attach it to protected requests, without exposing it through
preload IPC or to the renderer. Today `npm run dev` only coordinates development
processes; it adds no readiness handshake, IPC, renderer networking, or executable
behavior.

Create backend boundaries only when functionality needs them:

| Future module | Responsibility |
| --- | --- |
| `app/core/` | Validated settings and cross-cutting policy |
| `app/schemas/` | Request/response data contracts |

Future routes should call services rather than perform persistence or provider
calls directly. Additional providers and durable secret storage remain future
work.

`app/rag/` holds the retrieval pipeline, but no route or service calls it: the
Chat service still sends whole attached documents to the provider. Its Chroma
and embedding backends are optional extras rather than installed defaults, and
neither has been exercised at runtime.

## Reference choices

- [gentle-ai](https://github.com/Gentleman-Programming/gentle-ai): clear README and
  contribution guidance, focused changes, and small PRs; not its mandatory
  approval labels, issue-approval process, or agent harness machinery.
- [gentle-dot](https://github.com/Gentleman-Programming/gentle-dot): separation of
  apps, packages, and docs as a growth pattern. Deski's shared API-types package
  is generated, not a second manually maintained HTTP contract; the reference's
  Tauri/Rust stack is not adopted.
- [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell): a reference
  for organized project material, not a source of specialized assets to copy.

These references inform boundaries, not a product clone or extra implementation
scope. Runtime and platform limitations are summarized in the [root README](../README.md).

## Core utilities and schema migrations (PR #12)

- **`apps/backend/app/core/`**: Provides environment-driven settings (`AppConfig`), HMAC-SHA256 secret hashing, provider/token format validation (`validate_token_format`), and centralized logging (`get_logger`) with automatic API key redaction (`sk-REDACTED`).
- **`apps/backend/app/db/sqlite.py`**: The single migration authority. `Database.initialize` creates the profile database owner-only (`0o700` directory, `0o600` file), applies the schema with identity markers (`application_id`, `user_version`), and upgrades v1/v2 profiles in place, rejecting unknown or unsafe databases instead of overwriting them. Startup failures log one safe diagnosis that names the ownership and permission checks to review, without echoing the database path, tokens, or provider text; `/health` stays a liveness check and storage operations keep returning the documented 503.
- **`apps/backend/alembic/env.py`**: A thin bootstrap entrypoint that delegates to `Database.initialize` (runtime profile path by default, optional `db_file` argument for tooling and tests). The former `alembic.ini` and hand-written revision scripts were removed: no Alembic dependency or CLI exists, so they were an unmaintained second schema source that used ordinary umask permissions, targeted `config.db_path` instead of the runtime profile path, and was not idempotent.
