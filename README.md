# Deski

Deski is a desktop AI chat app. You can talk to OpenAI, Anthropic (Claude) or
DeepSeek models, attach text documents to a conversation, and keep your chat
history on your own machine. It has two parts: an Electron desktop app and a
local FastAPI backend that listens only on your computer (loopback).

> **Status:** team course project, used in development mode. There is no
> installer, signed build or production deployment. It has been checked on
> macOS. Windows and Linux are not verified.

## Contents

- [Quick start](#quick-start)
- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Commands](#commands)
- [Quality checks and CI](#quality-checks-and-ci)
- [Security and privacy](#security-and-privacy)
- [Known limitations](#known-limitations)
- [Documentation map](#documentation-map)
- [Contributors](#contributors)
- [Contributing](#contributing)

## Quick start

### Requirements

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | 22 (`>=22.12.0 <23`) | Desktop app and tooling |
| npm | 10 | JavaScript dependencies |
| Python | 3.12 | Backend |
| [uv](https://docs.astral.sh/uv/) | Recent | Backend dependencies. Do not use pip. |

### Option A: demo mode (no backend, no API key)

```sh
npm ci
npm run dev:fake
```

The app opens with a **Demo** badge. Replies are canned sample text streamed
word by word, so you can try the UI without a provider account. The first
launch can take a moment while Electron downloads its binary.

### Option B: real mode (local backend and a provider)

```sh
npm ci
cd apps/backend && uv sync --locked && cd ../..
npm run dev
```

1. `npm run dev` starts the backend and the desktop app together.
2. In the app, open **Settings**, choose a provider (OpenAI, Claude or
   DeepSeek) and a model, then enter that provider's API key.
3. Start chatting. The API key stays in the backend's memory only, so you must
   enter it again after a restart.

There is no hot reload. After a code change, close the app and run the command
again.

## Features

- **Chat with streaming replies** from OpenAI, Anthropic or DeepSeek. Replies
  render as Markdown.
- **Document attachments.** You can attach text files to a message. The whole
  document text goes to the provider with that turn, up to 10 documents and
  1,000,000 characters per turn.
- **Chat history** stored in a local SQLite database. It is listed newest first
  in the sidebar, and a chat can be deleted.
- **Settings** for provider, model, API key, light or dark theme and language. The tray menu follows the chosen
  language, and an **Opaque panel** option makes the quick chat panel solid instead of translucent.
- **Quick access.** A floating Deski dot on the desktop (it snaps to the nearest
  screen edge) opens a compact chat panel beside it. The panel has Settings
  inside, a full-screen mode, and expands into the full window on the same
  chat. A menu bar or tray icon and a global shortcut do the same. Launching
  Deski shows only the dot and the tray; the full window opens from the tray,
  the panel's expand button, a Dock click or a second launch (with the dot
  hidden, a launch shows only the tray). Clicking the dot while the full window
  is open closes it and shows the panel on the same chat, so the two are never
  on screen together.
  On native Wayland (Hyprland) the dot and panel are skipped and the tray and
  full window remain; GNOME Wayland runs under XWayland. Details:
  [apps/desktop/README.md](apps/desktop/README.md#quick-access-dot-panel-and-tray).

  | Shortcut | Does |
  | --- | --- |
  | `Alt+Space` (`Ctrl+Alt+Space` on Windows) | shows or hides the panel from any app; changeable in **Settings → Keyboard shortcut** |
  | `Esc` in the panel | leaves full screen if on, otherwise hides the panel |
  | `⌘Shift+F` / `Ctrl+Shift+F` in the panel | full screen on or off |
  | `⌘Enter` / `Ctrl+Enter` in the panel | opens the full window on the same chat |
  | `⌘N` / `Ctrl+N` in the panel | new chat |
  | `deski --toggle` | toggles the panel of the running app (starts it if needed); the way to bind a key on Wayland. Plain `deski` on a running app opens the full window |

  The tray (menu bar on macOS) menu has **Open** (with the shortcut),
  **Open full window**, **Hide the dot** / **Show the dot**, **Launch at login**
  and **Quit**.
- **Demo mode** (`--fake-api`) for UI work without a backend.
- **Turkish, English and Spanish UI.** By default the app follows the system
  language and falls back to English. You can choose a language in
  **Settings → Appearance**. All user-facing strings live in
  `apps/desktop/src/renderer/i18n/`.

## Screenshots

The full window keeps recent chats in the sidebar. This example shows a
finished reply from the demo API on macOS.

![Deski in dark mode with chat history and a completed English demo reply](docs/images/full-window-dark.png)

Click the floating dot to chat beside your other windows. The ring around the
dot turns while Deski streams a reply.

| Light | Dark |
| --- | --- |
| ![Light panel streaming a reply about the attached q3-report.txt beside the working dot](docs/images/panel-streaming-light.png) | ![Dark panel showing the attachment chip and a reply in progress beside the working dot](docs/images/panel-streaming-dark.png) |

See the [dot states and expanded panel](apps/desktop/README.md#dot-states-and-panel-sizes),
[language examples](apps/desktop/README.md#languages) and
[settings](apps/desktop/README.md#appearance-and-settings).

## How it works

```text
┌──────────────── Electron desktop ────────────────┐        ┌────── FastAPI backend ───────┐
│ Renderer (UI) ──window.deski──► Preload ──IPC──► │        │  /api/v1 routes              │
│                                   Main process ──┼─HTTP──►│  services ──► SQLite profile │
│                       (validates every payload)  │ Bearer │  llm adapters ──► Provider   │
└──────────────────────────────────────────────────┘        └──────────────────────────────┘
```

- **Renderer.** A UI written in framework-free TypeScript, organized with
  Atomic Design (atoms → molecules → organisms → pages). It has no Node.js or
  network access.
- **Preload.** A narrow, typed `window.deski` bridge over IPC.
- **Main process.** Checks who sent each IPC call, validates every payload,
  verifies the backend's identity, and makes all HTTP calls.
- **Backend.** Routes (`app/api/v1`) call services (`app/services`). Services
  use SQLite repositories (`app/db`) and provider adapters (`app/llm`).
- **Shared types.** `packages/api-types` is generated from the backend's
  OpenAPI schema, so the HTTP contract is defined in one place only.

Each `npm run dev` creates a fresh random **profile bearer** and passes it
privately to both processes. The backend accepts protected requests only with
that bearer. Read [docs/architecture.md](docs/architecture.md) for the full
picture.

## Repository layout

```text
deski/
├── apps/
│   ├── desktop/          Electron app (main, preload, renderer, Vitest tests)
│   └── backend/          FastAPI app (api, services, db, llm, core) and pytest tests
├── packages/
│   └── api-types/        TypeScript types generated from OpenAPI. Do not edit by hand.
├── scripts/              Dev coordinator, type generation, wheel build, tooling tests
├── docs/                 Architecture, API contracts, tooling, quality, AI usage
└── .github/              CI workflow and pull request template
```

## Commands

Run these from the repository root unless a command says otherwise.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the backend on a free loopback port (or `DESKI_BACKEND_PORT`) and the desktop app, sharing one fresh bearer |
| `npm run dev:fake` | Starts the desktop app only, with the built-in fake API |
| `npm run dev:desktop` | Starts the desktop app only, against a backend you run yourself |
| `npm run typecheck` | Type-checks the desktop app |
| `npm test` / `npm run test:coverage` | Runs desktop tests. The coverage run requires 100% line and branch coverage. |
| `npm run build` | Builds the desktop app into `apps/desktop/dist/`. This is not an installer. |
| `npm run gen-types` | Regenerates `packages/api-types` from the backend OpenAPI schema |
| `npm run gen-types:check` | Fails if the generated types are stale |
| `npm run typecheck:api` | Compiles the generated types and their contract assertions |
| `npm run test:tooling` | Tests the scripts in `scripts/` |
| `npm run build-backend [-- --verify]` | Builds the backend wheel. `--verify` also installs and checks it. |
| `npm run sonar` | Optional local SonarQube analysis. See [docs/quality.md](docs/quality.md). |

To run the backend on its own, from `apps/backend`:

```sh
uv sync --locked
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000
```

- `GET http://127.0.0.1:8000/api/v1/health` is the liveness check.
- Interactive API docs are at `http://127.0.0.1:8000/docs`.
- Protected routes need `DESKI_PROFILE_TOKEN`. Read
  [apps/backend/README.md](apps/backend/README.md) first.

## Quality checks and CI

GitHub Actions ([quality.yml](.github/workflows/quality.yml)) runs on every
push and pull request. It runs these checks:

```sh
npm run typecheck:api
npm run typecheck
npm run test:coverage
npm run build
npm run gen-types:check
npm run test:tooling
cd apps/backend
uv run --locked pytest --cov=app
uv run --locked ruff check .
uv run --locked ruff format --check .
```

Run the checks that cover your change before you open a PR. Details are in
[docs/quality.md](docs/quality.md).

## Security and privacy

- The backend binds to loopback only, with no CORS. Every route except health
  requires the profile bearer.
- Provider API keys are kept **only in backend memory**. They are never written
  to SQLite, files, logs or the UI. Logs redact anything that looks like a key.
- The SQLite profile is created owner-only (`0700` directory and `0600` file on
  POSIX). It is **not encrypted**.
- Electron runs with sandboxing and context isolation on, Node integration off,
  a strict CSP, and navigation, new windows and permissions denied.
- Never commit secrets, `.env` files, coverage output or personal data.

## Known limitations

- It runs in development mode only. There is no installer, code signing or
  auto-update.
- The desktop app does not start or supervise the backend. `npm run dev` only
  coordinates the two development processes.
- Provider keys are lost when the backend restarts (in-memory store).
- Documents are sent whole. There is no retrieval (RAG) pipeline, because the
  earlier one was removed as unused and remains in git history.
- It is verified on macOS only. The floating dot, panel, tray and shortcut
  follow the same code on Windows and Linux but are untested there; a manual
  check list is in [apps/desktop/README.md](apps/desktop/README.md#manual-check-list-windows-and-linux).
- On native Linux Wayland (Hyprland, or forced) an app cannot place a window or
  keep it on top, so the dot and panel are not offered there; Deski uses the
  tray icon and the full window, and a key bound to `deski --toggle`. On GNOME
  Wayland Deski restarts once at launch to run under XWayland, where the shortcut
  only sees keys while an X11 window has focus: add a GNOME custom shortcut that
  runs `deski --toggle`. Launch at login writes an XDG autostart entry on Linux.
- The dot works with `npm run dev`, which starts the backend for the app. The
  desktop app does not start the backend itself yet, so launched on its own it
  shows the dot as offline until a backend is running.

## Documentation map

| Document | Read it when you… |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | need the boundaries, persistence and design decisions |
| [docs/api-contracts.md](docs/api-contracts.md) | change or call an HTTP endpoint |
| [apps/backend/README.md](apps/backend/README.md) | work on the backend, its storage or provider adapters |
| [apps/desktop/README.md](apps/desktop/README.md) | work on the Electron app, the UI or IPC |
| [docs/development-tooling.md](docs/development-tooling.md) | touch `scripts/`, type generation or the wheel build |
| [docs/quality.md](docs/quality.md) | work on CI or SonarQube |
| [docs/ai-usage.md](docs/ai-usage.md) | record AI-assisted work, as the course requires |
| [CONTRIBUTING.md](CONTRIBUTING.md) | open a branch, commit or pull request |

## Contributors

The areas below are taken from the merged pull requests and commit history.

| Contributor | GitHub | Main contributions |
| --- | --- | --- |
| Jelsin Sanchez | [@Jelsin29](https://github.com/Jelsin29) | Project scaffolding (Electron and FastAPI), HTTP contracts and SSE, type generation and dev tooling, backend services and SQLite, test coverage, refactors, bug hunts, security audit, CI and SonarQube |
| Muhammed Çağrı | [@MuhammedCagri](https://github.com/MuhammedCagri) | Desktop chat UI, IPC bridge and backend client, chat history, desktop-to-backend integration, DeepSeek and Claude routing, provider model lists, migration tests and CI |
| Fırat Oğur | [@firatogr](https://github.com/firatogr) | Document retrieval (RAG) pipeline: loading, chunking, embedding and vector storage |
| Hüseyin Özgen Çatar | [@huseyinozgen1](https://github.com/huseyinozgen1) | Backend core utilities (config, token validation, logging), schema migration foundation, Anthropic Messages API adapter |
| Anıl | [@31Uzmanbey](https://github.com/31Uzmanbey) | First chat endpoints and chat service |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). It covers coordinating work, branch and
commit conventions, the checks to run, and how pull requests are reviewed.
