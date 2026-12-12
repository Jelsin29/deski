# Desktop app

An Electron chat client for the Deski backend, inspired by Ollama's desktop UI:
a chat history sidebar, a composer that accepts files, streamed replies and a
settings page for choosing the AI provider (OpenAI, Anthropic, or DeepSeek),
model, API key, theme and language (Turkish, English or Spanish). The renderer is framework-free TypeScript.

## Requirements and commands

Use Node.js 22 (>=22.12.0) and npm 10. From the repository root:

```sh
npm ci
npm run dev          # backend on 127.0.0.1:8000 + desktop app
npm run dev:desktop  # desktop only, talks to http://127.0.0.1:8000
npm run dev:fake     # desktop only, answered by the built-in fake API
npm run typecheck
npm test
npm run build
```

Set `DESKI_BACKEND_URL` to use another HTTP(S) loopback backend address
(`127.0.0.1`, `localhost`, or `[::1]`, with an optional port). Embedded
credentials, paths, query strings, and fragments are not accepted. The pinned Electron package downloads its
native binary on first launch. There is no hot
reload: close the app and run the command again after changes. `npm run build`
emits code and assets into `apps/desktop/dist/`; it does not produce an installer.

For a clean build, install Node.js 22 and npm 10, then run `npm ci`,
`npm run typecheck`, `npm test`, and `npm run build` from the repository root.
Launch with `npm run dev:desktop` when the backend is running, or
`npm run dev:fake` for a UI demonstration. Packaging and signing are separate.

### Fake API (`dev:fake`)

To demonstrate the UI without running a backend or configuring a provider key,
`npm run dev:fake` starts the app with
`--fake-api`, which swaps the HTTP client for `src/main/fake-backend.ts`. It
implements the same `BackendClient` interface, streams a canned Markdown reply
word by word, mentions documents attached to the current turn and keeps settings in memory. The app
shows a **Demo** badge in this mode so its answers are never mistaken for real
ones. Its replies follow the UI language: the renderer sends its active locale with each
`chat:stream` request (validated like the rest of the payload). Real provider replies are
produced by the model and ignore it. Without the flag the fake API is never used.

## Structure

```
src/
├── shared/                 deski-api.d.ts: IPC contract types; limits.ts: input bounds; text.ts: backend-compatible blank check
│                           shared at runtime by main validation and renderer inputs
├── main/                   privileged Electron process
│   ├── main.ts             composition root: hands Electron and process globals to startup.ts
│   ├── startup.ts          window lifecycle and security restrictions (Electron injected)
│   ├── ipc.ts              IPC handlers (trusted sender check + validation)
│   ├── ipc-validation.ts   payload validation mirroring the backend bounds
│   ├── backend-client.ts   typed HTTP client for /api/v1
│   └── fake-backend.ts     opt-in development stand-in with streaming
├── preload/index.cts       createDeskiApi (bridge builder) + the wiring that exposes
│                           window.deski; one CommonJS file because the sandbox
│                           cannot load local modules
└── renderer/               UI, no Node.js access
    ├── app.ts              application state and view switching; clock, ids, confirm
    │                       and alert are injectable with browser defaults
    ├── features/           pure logic: chat history, Markdown, documents, settings
    ├── components/         atoms → molecules → organisms (Atomic Design)
    ├── pages/              chat and settings pages
    ├── i18n/               every user-facing string: tr.ts (source of the `Messages` shape),
    │                       en.ts, es.ts (typed against it), index.ts (active locale `t`, `setLocale`)
    └── styles/             tokens.css (design tokens), base, components, layout
```

Data flows one way: the renderer calls `window.deski`, the preload forwards the
call over IPC, the main process validates the payload and calls the backend.
Every call resolves to an `ApiResult` (`ok` or a typed error) instead of throwing,
because exceptions lose their details across IPC. Streamed replies arrive as
`chat:chunk` events tagged with a stream id. The streaming client bounds the
time to the first byte and, restarting on every received chunk, the silence
between chunks at 120 s each, so a progressing reply may run as long as the
backend keeps sending data while a silent connection is cut and reported as a
timeout rather than as an unreachable backend. A plain request is bounded as a
whole at the same 120 s and also reports a timeout.

The UI keeps local history in `localStorage` and loads backend chat summaries
when available. Selecting a remote chat loads its messages. Deleting a
remote-backed chat requires backend confirmation: only a success or a 404
(already gone) removes it locally; while the backend is unreachable or not
ready the chat stays and the user sees why. If history is offline or returns
503, local chats remain usable and the backend list is retried when the window
regains focus until the first successful sync. A reload never merges while a
reply is streaming, and chats deleted in the same session are not
reintroduced by a later sync. Files
are read as text in the renderer and sent to `POST /documents` as content (at
most 1,000,000 characters), because the backend contract never accepts
filesystem paths. Their returned document IDs are included in the chat request.
If an upload or the reply fails, the renderer deletes the documents that send
uploaded (`DELETE /documents/{id}`, best effort); documents from earlier turns are
kept, and the backend refuses to delete one that is still attached to a chat.
A send that throws counts as a failed reply, so the composer is always released.
A stream that fails after `start` reports the backend chat it created
(`chatId`), the next turn continues in it, and failed trailing turns survive
reopening a synced chat. An orphaned chat whose backend delete failed is
deleted again after the next successful sync and each time the window
regains focus, until the delete succeeds. Settings ignore stale loads
and disable the provider form while loading; the composer does not send while
a file is being read.
The real client reads `POST /chat/stream` SSE frames and forwards each delta to
the renderer. Settings reads token configuration status without exposing keys.
Live requests can return 503 when local storage, profile authorization, or the
selected chat provider is unavailable. The health check reports process liveness only.

## Window dragging (macOS)

macOS hides the native title bar (`titleBarStyle: 'hiddenInset'`), so the `.titlebar-drag`
headers move the window. They do not use `-webkit-app-region: drag`: with Electron 45 on macOS
the press on such a region is swallowed and the move never starts (AppKit logs "Window move
completed without beginning"). `features/window/window-drag.ts` instead sends the pointer's
relative travel through the `window:move` IPC call, and `startup.ts` shifts the sending window
by it. Relative travel is deliberate: absolute `screenX/Y` feed back while the window moves.
Buttons inside a header stay clickable. Dragging cannot be proven in jsdom; it was checked in a
real Electron run (see below). Re-test it after an Electron upgrade: if the native region works
again, the IPC call and this module can be dropped.

## Languages

The UI is available in Turkish (`tr`), English (`en`) and Spanish (`es`). `i18n/tr.ts`
is the source: `Messages` is its type, and `en.ts` and `es.ts` are declared as `Messages`,
so a missing or extra key fails `npm run typecheck`. Views read strings from `t`
(`i18n/index.ts`) when they are built.

The preference (`system`, `tr`, `en` or `es`) is chosen in Settings > Appearance and kept per
device in `localStorage` under `deski.language`; unknown values mean `system`. `system` takes the
first of `navigator.languages` whose base subtag is supported (`es-AR` is `es`), otherwise English.
At startup `createApp` resolves the locale, sets it and `document.documentElement.lang` before
building any view. Changing the language saves it and reloads the window so every view is
rebuilt; if a reply is streaming, the reload waits until that turn settles. `startup.ts` denies
navigation except to the page's own URL, which is what `location.reload()` raises. To add a language,
add a catalog typed as `Messages`, register it in `i18n/index.ts` and `features/settings/language.ts`.

## Design system

`styles/tokens.css` is the only place with raw colors, sizes and timings; light
and dark themes are two sets of the same tokens. The theme follows the system
or the user's choice in Settings. The brand mark is `assets/logo.svg`;
`assets/icon.png` (512 px) is exported from it for the window and dock icon.
Icons are inline SVG paths adapted from Lucide (ISC License).

## Security

The window keeps context isolation and sandboxing on and Node.js integration and
webviews off. Navigation (other than reloading the page itself), redirects, new windows and permission requests are
denied. The CSP allows only local scripts, styles and images and denies network
connections, so all HTTP traffic goes through the main process. IPC handlers
accept calls only from the bundled `file://` page and validate every payload
(rejecting `/`, `\`, `.`, and `..` in IDs). The main process scrubs
`DESKI_PROFILE_TOKEN` from `process.env` at startup, verifies the backend's
`X-Deski-Server-Proof` on `/api/v1/health` before sending credentials, and sets
`redirect: 'error'` on all backend HTTP requests.
Assistant Markdown is HTML-escaped before markup is added; all other text is set
with `textContent`. API keys are sent to the backend once and never stored by the UI.

## Tests and verification limits

`npm test` runs the [Vitest](https://vitest.dev) suite in `test/`
(configured in `vitest.config.mjs`): main process (startup, IPC handlers and
validation, backend client, fake API), the preload bridge, and the renderer
(pure modules plus the whole UI under jsdom). Electron is not available to the
tests: `startup.ts` and `ipc.ts` receive their Electron members as arguments,
`createDeskiApi` receives its `ipcRenderer`, argv, platform and stream-id
source, and `createApp` its clock, id source, `confirm`, `alert`, system languages and `reload`, so those
tests need no global patching. Only `main.ts` and the preload's wiring tail run
against a faked `electron` module (`vi.mock`). Renderer tests install a jsdom
window per test through `test/support/dom.mjs`, which removes the ambient
`window`/`document` globals again when the test ends.

`npm run test:coverage` is the quality gate. It fails unless every runtime
source file in `src/` (`.ts` and `.cts`, not `.d.ts`) has 100% line and 100%
branch coverage. `coverage.include` lists all of `src/`, so a file no test
loads is reported as uncovered instead of disappearing from the report. The
HTML and lcov reports are written to `coverage/`. New code needs tests that
assert behavior; do not add coverage ignore comments.

The UI was also checked by launching the app on macOS against the fake API in
light and dark themes. Windows and Linux were not verified, and no installer or signing is configured.
