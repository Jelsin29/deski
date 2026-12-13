# Desktop app

An Electron chat client for the Deski backend, inspired by Ollama's desktop UI:
a chat history sidebar, a composer that accepts files, streamed replies and a
settings page for choosing the AI provider (OpenAI, Anthropic, or DeepSeek),
model, API key, theme and language (Turkish, English or Spanish). A floating dot, a tray icon and a
global shortcut give quick access to a compact chat panel. The renderer is framework-free TypeScript.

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
│   ├── startup.ts          composition of the windows, tray, shortcut and IPC (Electron injected)
│   ├── secure-window.ts    the hardening every window gets (sandbox, isolation, denied navigation)
│   ├── dot.ts              floating dot window: position memory, snap after a drag, state
│   ├── dot-memory.ts       what the dot remembers per display (pure)
│   ├── dot-state.ts        idle / working / attention / offline from backend activity (pure)
│   ├── panel.ts            compact panel window: placement, hide on blur, full screen
│   ├── placement.ts        screen geometry for the dot and the panel (pure)
│   ├── tray.ts             tray entry and menu (rebuilt whenever what it shows changes)
│   ├── shortcut.ts         the global shortcut: register, change live, remember
│   ├── accelerator.ts      Electron accelerator rules and the normal spelling (pure)
│   ├── login-item.ts       launch at login: Electron on macOS and Windows, XDG autostart on Linux
│   ├── platform.ts         Wayland detection
│   ├── labels.ts           the tray's strings, taken from the renderer's i18n catalogs
│   ├── state-file.ts       the small JSON files the app keeps in the data folder (dot, shortcut)
│   ├── ipc.ts              IPC handlers (trusted sender check + validation)
│   ├── ipc-validation.ts   payload validation mirroring the backend bounds
│   ├── backend-client.ts   typed HTTP client for /api/v1
│   └── fake-backend.ts     opt-in development stand-in with streaming
├── preload/index.cts       createDeskiApi (bridge builder) + the wiring that exposes
│                           window.deski; one CommonJS file because the sandbox
│                           cannot load local modules
└── renderer/               UI, no Node.js access
    ├── app.ts              application state and view switching; clock, ids, confirm
    │                       and alert are injectable with browser defaults; also the
    │                       compact panel layout (`windowMode` `panel`)
    ├── features/           pure logic: chat history, Markdown, documents, settings,
    │                       dot (the floating dot view), panel (shortcut key caps)
    ├── components/         atoms → molecules → organisms (Atomic Design)
    ├── pages/              chat and settings pages
    ├── i18n/               every user-facing string: tr.ts (source of the `Messages` shape),
    │                       en.ts, es.ts (typed against it), index.ts (active locale `t`, `setLocale`)
    └── styles/             tokens.css (design tokens), base, components, layout, dot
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

## Quick access: dot, panel and tray

Deski can be reached without opening the full window. The design is
`design/deski-dot/02-floating-dot.html`.

- **Floating dot.** A frameless, transparent, always-on-top window of 72 px shows the brand mark in
  a 66 px disc. It never takes focus when clicked. Drag it anywhere: it is moved by the pointer's
  relative travel through `window:move` (the same technique as the macOS headers). Once it has not
  moved for 300 ms the drag is over: main (`dot.ts`) snaps it to the **nearest edge of its monitor,
  on any side, 12 px inside it**, and remembers the position **per display** in `dot.json` in the app
  data folder (`app.getPath('userData')`; `dot-memory.ts` validates the file and snaps a remembered
  position again at launch, because the displays may have changed). First launch: the right edge of
  the primary display, vertically centered. A click toggles the panel. A removed display or a
  resolution change snaps it back into view. With the system's **Reduce motion** setting nothing
  animates: the working ring and the attention glow stay still.
- **States.** The main process derives them (`dot-state.ts`) from the backend traffic it already
  sees and sends them to the dot: **working** while a reply streams (ring turns), **attention** when
  a reply or an error finished while neither the full window nor the panel was in front (red badge
  with the unread count; clears when either is focused or shown), **offline** when the backend is
  unreachable (greyed with a cross; clicking retries the health check), otherwise idle. The
  backend is probed at launch, on a click while offline, and by every stream; it is not polled.
- **Compact panel.** The same renderer in window mode `panel` (`--deski-window-mode=panel` read by
  the preload): 420 × 640 px with 20 px corners, translucent on macOS (`vibrancy: 'hud'`) unless **Settings → Appearance → Opaque panel** is on, no
  sidebar. The header has icon buttons with tooltips: new chat, **Settings** (the settings page
  opens inside the panel), **Hide the dot** (an eye; it becomes *Show the dot* while the dot is
  hidden), **Full screen**, open in the full window, and **Hide**. It opens beside the dot on the
  side with more room, vertically centered on the dot and 12 px inside the screen. `Esc` goes, in
  order: an `Esc` that something inside the panel already handled (`preventDefault`) is left alone;
  in full screen it restores the panel; otherwise it hides it. Losing focus hides it too.
  `⌘↵` / `Ctrl+Enter` expands to the full window on the same chat (the chat is local, so the full
  window reads it from `localStorage`; chats saved by one window appear in the other through the
  `storage` event, but never while a reply is streaming). `⌘N` / `Ctrl+N` starts a new chat. The
  native file picker would blur the panel, so the attach button tells main (`panel:hold`) to ignore
  that one blur. On macOS the panel is a non-activating `NSPanel` (`type: 'panel'`): it takes the
  keyboard without activating Deski or pulling the full window forward. A click that blurs the panel
  and arrives as a toggle within 300 ms is treated as the same gesture, so it does not reopen it.
- **Full screen.** The header button, or `⌘⇧F` (`Ctrl+Shift+F` elsewhere) while the panel has
  focus, makes the panel fill the work area of its display (`panel:fullscreen`): the menu bar and the
  Dock stay visible, and it is not a macOS Space. The frame before is remembered and restored (kept
  on a display that still exists). While it is full screen the panel is not moved when it opens, and
  the conversation and composer use a centered 780 px reading column.
- **Hiding the dot.** The tray item *Hide the dot* / *Show the dot* and the eye button in the panel
  header (`dot:set-visibility`; the tray tells an open panel through `dot:visibility-changed`) hide
  or show the dot and save the choice in `dot.json`. With the dot hidden, the shortcut and the
  tray's Open place the panel where it was last hidden if that is on the display under the pointer,
  otherwise at the right edge of that display, vertically centered (the last spot is kept in memory,
  not across launches).
- **Tray.** A monochrome template glyph on macOS (`assets/tray/trayTemplate.png` and `@2x`,
  generated by `node apps/desktop/scripts/make-tray-icons.mjs` from the ring, stem and dot of
  `assets/logo.svg`; the test fails if the committed files drift from the script). Windows and Linux
  have no template images and their panels are light or dark independently of the app, so they use
  the colored app icon. A click toggles the panel and a right click opens the menu on macOS and
  Windows; on Linux appindicator trays emit no click, so the menu opens on any click. Menu, rebuilt each
  time it opens so it is always current: **Open** (with the current shortcut shown beside it),
  **Open full window**, **Hide the dot** / **Show the dot** (remembered), **Launch at login** (a
  check item) and **Quit**. Where there is no panel (native Wayland) the menu is Open (the full
  window), Launch at login and Quit. The tray's text comes from the same catalogs as the rest of the
  UI (`tray` in `renderer/i18n/*.ts`, which `labels.ts` imports) and follows the **app language preference**, not the system language: main cannot
  read the renderer's `localStorage`, so every window (the dot, the panel, the full window) reports its
  resolved locale over the validated `app:locale` channel (trusted sender, locale checked against
  `LOCALES`) when it starts, which also happens after a language change since that reloads the window.
  `startup.ts` keeps the last report and relabels the tray live (`setLabels`); before any report the
  tray uses the system language. `system` resolves like the renderer (see Languages).
- **Launch at login.** macOS and Windows use Electron's `setLoginItemSettings` (on Windows it
  registers the executable, plus the app folder while the app is not packaged). Linux has no such
  call, so the tray item writes or removes an XDG autostart entry,
  `$XDG_CONFIG_HOME/autostart/deski.desktop` (`~/.config/autostart/` by default). An unpackaged
  checkout registers Electron with the app folder; a packaged build registers its own executable.
- **Global shortcut.** `Alt+Space` (`Ctrl+Alt+Space` on Windows, where `Alt+Space` is the window
  menu) toggles the panel, and it is configurable in **Settings → Keyboard shortcut**. *Change*
  records the next key combination from the physical key (`code`) and *Reset to default* restores the
  platform default; `Esc` cancels recording (the recorder listens first and takes every key, so the
  panel is not hidden), as do a click elsewhere or the window losing focus. Rules, checked by main
  (`accelerator.ts`, Electron's accelerator grammar) before anything is registered: it must parse,
  and needs Cmd/Alt/Ctrl (Ctrl/Alt/Super off macOS) unless it is F1–F24; `Esc` alone is refused. A
  shortcut the system or another app holds is refused with "That shortcut is taken by the system or
  another app." and the old one stays. It is applied live (the new one is bound first, saved to
  `shortcut.json` in the data folder, and only then is the old one released), so there is no
  restart; the tray's Open label and the panel's hint update at once (`shortcut:changed`). If the
  saved shortcut cannot be registered at launch the failure is logged and Deski carries on without
  one; the registered shortcut is also passed to new windows (`--deski-shortcut=`) so the hint only
  shows a shortcut that works.
- **Single instance and `--toggle`.** Deski takes Electron's single-instance lock: a second launch
  hands its arguments to the running app and exits. `--toggle` toggles the panel, any other launch
  opens the full window, and a first launch with `--toggle` opens the panel once the app is up. Where the app
  cannot register a shortcut itself, bind one in the desktop to run `deski --toggle` (an unpackaged
  checkout runs `electron apps/desktop --toggle`). Without a panel (native Wayland) either brings the
  full window forward.
- **What a launch shows.** Like gentle-dot, a launch where the dot opens shows only the dot and the
  tray: the full window is not opened. It opens on demand from the tray's **Open full window**, the
  panel's expand button (on that chat), a Dock click on macOS (`activate`) and a second launch
  without `--toggle`. If the user saved **Hide the dot**, a launch shows nothing but the tray; the
  shortcut and the tray's Open still work. Where the dot cannot be used the full window opens: native
  Wayland, a dot window that fails to open, and Linux with the dot hidden (trays are not guaranteed
  there, so a window-less launch could leave no way back in). Nothing in the main process assumes the
  full window exists: the dot, panel, tray, unread badge, language report and IPC handlers work
  without it, and a reply that finishes while no window is in front counts as unread.
- **Security.** Every window goes through `secure-window.ts`: sandbox, context isolation, no Node.js
  or webviews, denied new windows, redirects and navigation (reloading the page stays allowed) and
  the same preload. All of them load the same `index.html`, so the trusted-sender check in `ipc.ts`
  (exact URL, top frame) covers them all. Channels that act on one window (`dot:*`, `panel:*`) also
  ignore any caller that is not that window.
- **Dot click with the full window open.** The panel and the full window are never shown together:
  every way of opening the full window (panel expand, tray **Open full window**, Dock click, second
  launch without `--toggle`) hides the panel first. The reverse also holds: a dot click while the full
  window is visible closes it and shows the panel beside the dot on the chat the full window had open
  (an unsaved new chat opens a new one). The full window reports its chat and whether a reply is
  streaming to main on `window:activity` (validated like the other channels, and only the full window's
  report counts), after each change of either; main keeps the last one and asks nothing back. If a reply
  is still streaming, closing would cut it off (the stream is tied to that window's renderer), so the
  window only hides, the dot shows *working*, and the swap finishes when the full window reports the reply saved;
  the panel then opens on the finished chat. Further dot clicks during that wait are ignored, and opening
  the full window again (tray, Dock, second launch) cancels the swap. A minimized full window does not
  count as open: the dot click toggles the panel as before and leaves it minimized. With the full
  window closed, the dot toggles the panel as always.
- **Closing the full window.** macOS and Windows keep running (dot, panel, tray). Linux keeps
  running only while the dot is shown, because tray icons are not guaranteed there (GNOME has none
  by default); otherwise closing the last window quits.

### Dot states and panel sizes

From left to right, the dot is idle, working, waiting for your attention
after an unread reply, or offline.

![Deski logo alone, with a progress ring, with a red unread count of one, and in gray with a cross](../../docs/images/dot-states-dark.png)

The compact panel opens beside the dot. These examples combine separate
captures of the two windows on a plain background.

| Light | Dark |
| --- | --- |
| ![Light panel with q3-report.txt and a streaming reply beside the dot](../../docs/images/panel-streaming-light.png) | ![Dark panel with the attached report and the dot's working ring](../../docs/images/panel-streaming-dark.png) |

**Full screen** fills the display's work area. Press `Esc` to return to the
compact panel, then `Esc` again to hide it.

| Light | Dark |
| --- | --- |
| ![Expanded light panel with the completed report chat in a centered column](../../docs/images/panel-fullscreen-light.png) | ![Expanded dark panel with the report chat and composer across the work area](../../docs/images/panel-fullscreen-dark.png) |

### Platform support and limits

| | macOS | Windows | Linux X11 | Linux GNOME Wayland (XWayland) | Linux native Wayland (Hyprland, forced) |
| --- | --- | --- | --- | --- | --- |
| Floating dot, always on top | yes (over full-screen apps too) | yes | yes | yes | **no** |
| Compact panel placed beside the dot | yes | yes | yes | yes | **no** (tray and full window) |
| Global shortcut | `Alt+Space` | `Ctrl+Alt+Space` | `Alt+Space` | `Alt+Space`, **only while an X11 window has focus** | **not registered** |
| `deski --toggle` from a desktop shortcut | works | works | works | **the way to get a shortcut** | **the way to get a shortcut** |
| Tray icon | menu bar template | colored icon | colored icon (needs a tray host) | colored icon (needs a tray host) | colored icon (needs a tray host) |
| Launch at login | Electron login item | Electron login item | XDG autostart entry | XDG autostart entry | XDG autostart entry |
| Verified here | **yes** | no | no | no | no |

`platform.ts` (`planDisplay`) decides how Deski draws on a Linux session:

- **X11**: nothing special.
- **Wayland that is not Hyprland, with `DISPLAY` set (XWayland, the usual GNOME case)**: Deski runs
  under XWayland, so the dot, the panel placement and the shortcut work as on X11. Chromium chooses
  its windowing backend before any script runs, so a flag set from JavaScript would come too late:
  at launch Deski gives the single-instance lock back, calls `app.relaunch()` with
  `--ozone-platform=x11` added and exits, and the new process is the app. A second launch never
  does this (it only hands its arguments to the running app). To skip the restart, start Deski with
  `--ozone-platform=x11` yourself. The shortcut grab only sees keys while an X11 window has focus,
  because XWayland does not see keys typed into native Wayland windows; so also add a **GNOME custom
  shortcut** (Settings → Keyboard → Keyboard Shortcuts → Custom Shortcuts) that runs `deski --toggle`
  and works everywhere.
- **Native Wayland** (Hyprland, a Wayland session without XWayland, `--ozone-platform=wayland`,
  `--ozone-platform-hint=wayland` or `ELECTRON_OZONE_PLATFORM_HINT=wayland`): the compositor places
  windows, so Deski opens no dot and no panel, registers no shortcut (Settings explains it) and does
  not probe the backend for a dot that is not there. The tray menu is Open (the full window), Launch
  at login and Quit. Bind a key to run `deski --toggle`, which brings the full window forward; on
  Hyprland: `bind = ALT, SPACE, exec, deski --toggle`.

Where the executable is not called `deski` (an unpackaged checkout) the command is
`electron apps/desktop --toggle`. On any platform the tray may be hidden by the desktop (GNOME
without an AppIndicator extension); the dot or the full window are then the way in. Launch at login
on Linux writes `~/.config/autostart/deski.desktop`.

### Manual check list: Windows and Linux

Only macOS was exercised with a real Electron run (dot, drag, panel, blur, expand, states). Run this on
Windows 10/11 and on Linux X11 and Wayland with `npm run dev:fake` before relying on it there:

1. **Dot appears** at the right edge of the primary display, vertically centered, above other windows, with no taskbar
   entry. Clicking it does not take focus from the app you were typing in.
2. **Drag** the dot (press, move, release): it follows the pointer without running away, rests
   against the nearest screen edge (any side, 12 px inside it) about 300 ms after you stop, and stays there after quitting and relaunching. Drag it to a second
   display and relaunch: it returns to that display. Unplug that display: it moves back into view.
3. **Click** the dot: the panel opens beside it (flipping to the other side near the screen edge),
   with focus in the composer. Click again, press `Esc`, or click another app: it hides. The header
   buttons show tooltips; *Full screen* (or `Ctrl+Shift+F`) fills the work area of that display with a
   centered reading column, and `Esc` restores the panel before a second `Esc` hides it. The eye
   hides the dot; the shortcut then opens the panel at the right edge of the display under the pointer. Clicking the
   dot while the panel is open closes it instead of closing and reopening it. With the full window open, clicking the
   dot closes the full window and shows the panel on the same chat (a reply still streaming finishes first).
4. **Panel**: send a message and watch the reply stream. The dot ring turns while it streams. With
   another app in front, finish a reply: the dot shows a red badge with `1`; opening the panel clears it.
5. **Attach** a file with the paperclip: the native picker opens and the panel stays open afterwards
   (on Windows and Linux the picker takes the focus, so this is the case most likely to need work).
6. **Expand** with the header button and with `Ctrl+Enter`: the full window opens on the same chat.
7. **Shortcut**: `Ctrl+Alt+Space` (Windows) or `Alt+Space` (Linux) toggles the panel from any app.
   Settings → Keyboard shortcut → Change records another one (try one without a modifier, `Esc`, and one
   another app holds) and the tray's Open label follows it. Running the app a second time, with and
   without `--toggle`, opens the full window or toggles the panel instead of starting another Deski.
   A plain launch must show only the dot and the tray (nothing but the tray with the dot hidden). With
   another app holding the shortcut, Deski still starts, logs the failure, and the panel hint shows no
   shortcut.
8. **Tray**: the icon is visible and legible on both a light and a dark taskbar. *Launch at login* is a
   check item: on Linux it creates and removes `~/.config/autostart/deski.desktop`. Windows: click toggles
   the panel, right click opens the menu. Linux: any click opens the menu. Open Deski, Open full window,
   Hide the dot (and Show the dot again, also after a relaunch), and Quit all work.
9. **Offline**: start with `npm run dev:desktop` and no backend: the dot is greyed with a cross. Start the
   backend and click the dot: it returns to normal.
10. **Closing** the full window: Windows keeps running in the tray; Linux keeps running while the dot
    is shown and quits when it is hidden.
11. **Linux sessions**: on GNOME Wayland, Deski restarts once at launch and then shows the dot and the
    panel; `Alt+Space` works while an X11 window (for example the dot's panel) has focus, and a GNOME custom
    shortcut running `deski --toggle` works from anywhere (a second launch toggles the panel and exits). On
    Hyprland, or with `--ozone-platform=wayland`: no dot and no panel appear, no shortcut is registered
    (Settings explains it), the tray menu has only Open, Launch at login and Quit, closing the window quits,
    and a `bind` running `deski --toggle` brings the window forward.
12. **High DPI / mixed scale factors** (Windows): the dot is not clipped and its badge is fully visible.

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

The demo API replies in the language of the window that sent the message. The tray menu follows the same
preference: each window reports its resolved locale to main (`reportLocale`, channel `app:locale`).

| English | Español | Türkçe |
| --- | --- | --- |
| ![English full window showing a completed demo reply](../../docs/images/full-window-en-light.png) | ![Spanish full window with Nuevo chat and a Spanish demo reply](../../docs/images/full-window-es-light.png) | ![Turkish full window with Yeni sohbet and a Turkish demo reply](../../docs/images/full-window-tr-light.png) |

## Appearance and settings

**Settings** groups the provider and model, API key, appearance and keyboard
shortcut on one page. The demo runs with the key field empty.

Appearance also has an **Opaque panel** checkbox (off by default, so the quick chat panel keeps its
translucent look). It is per device, kept in `localStorage` under `deski.panelOpaque` (`true` means
opaque), applied live to an open panel through the `storage` event, like the theme, and on its next
open. It sets `data-panel-opaque` on the root, which `layout.css` turns into the solid `--color-bg`.

| Light | Dark |
| --- | --- |
| ![Light settings page with OpenAI selected, an empty key field and the Option+Space shortcut](../../docs/images/settings-light.png) | ![Dark settings page showing model selection, an empty API key field, language and shortcut controls](../../docs/images/settings-dark.png) |

## Design system

`styles/tokens.css` is the only place with raw colors, sizes and timings; light
and dark themes are two sets of the same tokens. The theme follows the system
or the user's choice in Settings. The brand mark is `assets/logo.svg`;
`assets/icon.png` (512 px) is exported from it for the window and dock icon.
Icons are inline SVG paths adapted from Lucide (ISC License).

## Security

Every window (full, panel and floating dot; see Quick access) keeps context isolation and
sandboxing on and Node.js integration and webviews off. Navigation (other than reloading the page itself), redirects, new windows and permission requests are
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
light and dark themes, and the dot, drag, panel, blur, expand and unread badge were driven in a real
Electron run there over the Chrome DevTools Protocol (`--remote-debugging-port`).
On macOS 27.2.1, simulated system keystrokes toggled the panel from Finder
with `Option+K`. The default `Option+Space` was unreliable with another app
responding to it. The tray menu remains unverified. Windows and Linux were
not verified (see the manual check list above), and no installer or signing
is configured.

In demo mode, opening a completed panel chat in the full window kept its
title but cleared its messages. Returning from Settings to a finished chat
also cleared the messages. These observations apply to the fake API.
