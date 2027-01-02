# Editmamei Desktop (prototype, phases D0 to D3)

A Tauri 2 + Svelte 5 desktop shell around the bundled Editmamei MCP engine. The app starts its own engine child over stdio. Nothing listens on a port and no background service is installed; the app starts at sign-in only if the person switches that on. With [remote control](#remote-control) on, the app itself goes on running while its window is closed.

## Layout

```
desktop/
  src/                     Svelte 5 + Tailwind v4 SPA (no router; state-based navigation)
    lib/transport.ts       MCP Transport: newline-delimited JSON-RPC over a LineIO (unit tested)
    lib/tauri-io.ts        LineIO over Tauri commands/events
    lib/engine.svelte.ts   Shared engine session: connect, initialize, tools/list, ps_ping
    lib/cli.ts             Typed wrappers over the engine CLI (status/license/config/install/updater commands)
    lib/nav.svelte.ts      Current-screen rune; the `--setup` argv handoff switches it
    screens/Home.svelte    One line on whether everything is ready, the setup steps until this install is set up, how to start, things to ask for, the team
    screens/Expert.svelte  The page behind a card: what the expert does on this plan and in this editor, and what Pro adds
    lib/team/              Who the experts are and what each says (team.ts, unit tested), and their drawings, copied from editmamei.com
    lib/setup.svelte.ts    The checks behind Home's line and the setup steps; the first one starts the engine
    screens/Health.svelte  Settings, Setup and repair: the setup steps, engine and editor details, Repair
    screens/Setup.svelte   Per-AI-app state and "Use Editmamei Desktop", Claude Desktop extension toggle
    screens/License.svelte Status, activate, deactivate (behind a confirm)
    screens/Settings.svelte Setting toggles, editor select, AI models, About and updates
    screens/Chat.svelte    The chat: Editmamei AI on the account or the user's own model, engine tools, inline panels
    screens/Account.svelte The Editmamei account: plan, credits, saved chats, sign out
    lib/pro.svelte.ts      Pro from the account: when it is asked, when the engine restarts, what is said (words in pro-words.ts)
    screens/FromConnect.svelte Cloud photos: the account's own Photos page in a frame, the recent edits, and the photo folder
    lib/chat/              Chat loop, providers, tool selection, safe markdown, settings (unit tested)
  src-tauri/
    src/main.rs            App entry, plugins (updater, single-instance), timing log
    src/engine.rs          engine_start / engine_send / engine_stop, kill on exit
    src/cli.rs             typed commands that run the launcher once (status_json, license_json, repair,
                           use_desktop, config_list, config_set), launcher_path,
                           startup_args, claude_desktop_running, set_extension_enabled
  src-tauri/build.rs       Lists the app's commands (app manifest); capabilities/ grant them per window
    src/connect.rs         Sign-in to the Editmamei account (OAuth, tokens in the OS keychain) and the cloud photos
    src/pro.rs             pro_turn_on, pro_from_account, activate, deactivate, connect_unlink: everything that changes the license
    src/account_ai.rs      account_credits / account_models / account_chat: Editmamei AI on the signed-in account
    src/ai.rs              Model providers: Ollama (loopback by default) and Anthropic (key in the OS keychain)
    src/updater.rs         update_check / update_check_at_launch / update_install over tauri-plugin-updater
    src/update_prefs.rs    Whether the app checks for updates by itself, and the question to earlier installs
    src/fonts.rs           Puts the bundled compose fonts in ~/.editmamei/fonts before the engine starts
    src/locate.rs          Engine-folder lookup (used by the launcher; unit tested)
    src/bin/editmamei-engine.rs   Tiny console launcher (no Tauri code)
  render-helper/           editmamei-render: renders a page with the OS webview, JSON lines over stdio (own package; see its README)
    resources/             Staged output, gitignored
  scripts/stage-engine.mjs Stages node.exe + production node_modules + dist + launcher + render helper (prunes unused wasm)
  scripts/release-local.mjs Builds a signed installer and writes latest.json
  scripts/icons.mjs        Builds src-tauri/icons from two drawings (npm run icons): app-icon.png, and app-icon-small.png for 71 px and
                           less. Don't run tauri icon by itself, which makes every size from one drawing
  scripts/fetch-fonts.mjs  Fetches the compose fonts in fonts.lock into resources/fonts, each checked against its sum
  tests/                   vitest (transport framing)
```

## Build and run

Prerequisites: Node 24, Rust stable MSVC (`src-tauri/rust-toolchain.toml` pins it), MSVC Build Tools, WebView2.

```
npm run build                      # repo root: builds the engine into dist/
npm --prefix desktop install
npm --prefix desktop run stage     # stages resources/engine, the launcher and the render helper
npm --prefix desktop run tauri -- dev
npm --prefix desktop run tauri:build   # stage + NSIS installer
```

For a signed updater artifact set `TAURI_SIGNING_PRIVATE_KEY` (path or contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` first. The updater endpoint in `tauri.conf.json` is a placeholder; only the public key is committed. The prototype keypair has an empty password and its private key lives outside the repo.

Checks: `npm --prefix desktop run check`, `npm --prefix desktop test`, `cargo +stable-x86_64-pc-windows-msvc test --manifest-path desktop/src-tauri/Cargo.toml` (run cargo from `src-tauri/` and the toolchain file applies automatically).

## Release script (local)

```
npm run build                          # repo root first
node scripts/release-local.mjs --key <private-key-path> --out <dir> \
     [--set-version 0.1.1] [--notes "..."] --base-url <feed address> [--skip-stage]
```

It stages the engine, runs `tauri build` with the signing key, copies the NSIS installer to `<dir>` and writes
`<dir>/latest.json` (`version`, `notes`, `pub_date`, `platforms.windows-x86_64.{signature,url}`). Nothing is uploaded.
Serve `<dir>` with any static server bound to 127.0.0.1 to test installs and updates locally.

`stage-engine.mjs` and `release-local.mjs` take `--engine-source <dir>` (default: this repo's root) to stage `dist/` and the production
`node_modules` from another built tree. This is a local prototype shortcut (for example an engine built with a downloaded module compiled
in); the shipped app bundles the public engine and the module it downloads.

## Environment of the app's own engine

An engine the app starts itself (the MCP session and the one-shot launcher calls above) gets variables that the AI apps'
configurations never carry: `EDITMAMEI_DESKTOP_VERSION` and `EDITMAMEI_RENDER_HELPER=<absolute path of the bundled editmamei-render>` (see `render-helper/README.md`). The
launcher binary itself sets neither, so `editmamei-engine` run by Claude Desktop, Claude Code and the rest is unchanged.

## Engine CLI used by the app

The app never reads AI-app configs itself. The webview cannot pass arguments: each Rust command below runs one fixed
`editmamei-engine.exe` call. (`open_in_window` also starts an editor: see "Open in" under the photos of the account.)
`config_set` accepts only six boolean settings and `editor` (`auto|photoshop|gimp|photocraft`), `use_desktop` only the four known
client ids (the launcher path is computed in Rust), and `activate` only a key made of letters, digits, `-` and `_`.

Security shape: `capabilities/default.json` (main window) lists `allow-<command>` permissions from the app manifest in `build.rs`; no plugin permissions are
granted (the updater is reached through `update_check`, `update_check_at_launch` and `update_install`). The CSP in `tauri.conf.json` allows
`connect-src ipc:` only. `script-src` and `style-src` keep `'unsafe-inline'` (and Tauri's nonce injection is off for those two)
because a panel's `srcdoc` iframe inherits the parent policy and the panel page carries inline script; the panel's own meta CSP
and `sandbox="allow-scripts"` (opaque origin, no network) are what contain it.

| Screen | Command |
| --- | --- |
| Setup, Health | `status --json` (per-client entry state `none / npx / node-path / desktop-launcher / other`, Claude Desktop extension present/enabled, license summary, module metadata without the content key, Photoshop, GIMP and PhotoCraft detection) |
| Setup | `install --entry-command <launcher> --clients <ids> --skip-skill` (macOS and Linux: `--entry-command <shim> --entry-client-arg`, see below) |
| Settings | `restore --entry-command <shim> --entry-command <launcher>` ("stop using Editmamei Desktop") |
| (start, macOS and Linux) | `repoint --from <launcher> --to <shim>` |
| License | `license --json`, `activate` (the key goes in `EDITMAMEI_LICENSE_KEY`), `deactivate` |
| Account, License | `pro_turn_on`: `license --json`, then `activate` with the key from the account; signing out: `deactivate` |
| Health | `repair` |
| Settings | `config list`, `config set <key> <value>` |

The Claude Desktop `.mcpb` extension is turned off and on by editing `isEnabled` in
`%APPDATA%\Claude\Claude Extensions Settings\local.mcpb.editmamei.editmamei.json` (`set_extension_enabled`). It refuses
with `claude_running` while the Claude Desktop app is open (Claude Code's own `claude.exe` is told apart by path).

`install` from a terminal: `--desktop` downloads the feed in `EDITMAMEI_DESKTOP_FEED` (Tauri `latest.json` shape),
verifies the minisign signature against the public key pinned in `src/desktop/installer.ts` (same key as
`tauri.conf.json`), runs the installer silently and starts the app with `--setup`. The installer module is loaded
only from `install`; `tests/desktop/design-rule.test.ts` fails if the server path can reach it.

## Updates

Settings > About calls `update_check` / `update_install`; a check that gets no answer in 30 seconds ends as one that did not reach the
server. When the window opens, the app calls `update_settings`, and
`update_check_at_launch` when that says `check`; the command reads the setting again itself, gives up after 10 seconds and
reports a failure as no update. What it found gives way to an answer that the button got meanwhile, and not to a check of the button
that failed. The answer is in `update-check.json` in the app's config folder, not in the engine's
`settings.json`, because an older engine drops keys it does not know when it saves that file. The first
launch writes the file: yes for a new install, and no answer yet (`null`) for one that ran before or could not check then,
which is asked at each launch (`update_prefs.rs` says how it tells them apart). A Nix copy writes no file.
A start without a window looks too, under the same setting (`check_unseen`, a few tries while there is no network), and the icon beside
the clock offers what it found. With a window, the app looks again once a day while it runs (`Updates.daily`), by the clock and not by a
timer of a day, which would stand still while the computer sleeps.

An install asks first when it would close a chat, or stop an AI app that works here through remote control. A reply that still waits
to be saved is written first, for 3 seconds at most. What was on before it is on
after it, remote control and the photo folder both, also when the install fails (`remote::before_update` and `remote::resume`).

`EDITMAMEI_DESKTOP_UPDATE_URL` replaces the configured
endpoint at runtime (https, or http to a loopback address only). `dangerousInsecureTransportProtocol` is not in
`tauri.conf.json`: `release-local.mjs` turns it on only for a build whose `--base-url` is plain http (through a throwaway
`--config` file), so loopback feeds work in local tests; the updater still verifies every artifact's signature.
`requireSignedVersion` is on: a signature must name the version the feed announces. `tauri build` writes it by itself,
and `update-feed.mjs` signs with `--app-version` and stops when a signature names another version.
On Windows the installer closes the app and starts the new version.

## The launcher

`editmamei-engine.exe` runs `<engine>/node.exe <engine>/dist/index.js <args...>` with inherited stdio, sets `EDITMAMEI_INSTALL_CHANNEL=desktop`, and exits with the child's exit code. It looks for `engine/` beside itself, then `resources/engine`, then the parent's `resources/engine`, then `../lib/Editmamei Desktop/engine` when it is in a `bin` folder (the copy a Linux package puts in `/usr/bin`), then the `src-tauri/resources/engine` dev layout.

Installed path (NSIS, per-user): `%LOCALAPPDATA%\Editmamei Desktop\editmamei-engine.exe`, with `engine\` beside it and the app at `editmamei-desktop.exe`. This is the command an AI app's MCP config should point at on Windows, where the uninstaller runs `restore`.

## The shim (macOS and Linux)

No uninstaller runs when a Mac app is dragged to the Trash or a Linux package is removed, so on those systems the AI apps
run `~/.editmamei/bin/editmamei-desktop-engine` with `--client <id>` instead of the launcher (`src/shim.rs`). The app
rewrites this `sh` script at every start, after Setup and after "stop using". It runs the launcher when it is there;
otherwise the entry that AI app had before Desktop (from `~/.editmamei/desktop-previous-entries.json`); otherwise it prints
why on stderr and exits 1. An earlier entry's env can hold a license key, so the script is 0700 in a 0700 folder, written
through a temporary file and a rename; a folder or script that is a link or another user's is refused, never followed.
A Nix install points it at the profile's link, which follows `nix profile upgrade`. On macOS, a copy running from a disk
image (`/Volumes/`) or unmoved from Downloads (an `AppTranslocation` folder) never writes its launcher into the shim or
runs `repoint`. The path is tested in any case and again with links resolved. The shim keeps its last launcher only when
that one passes the same test; otherwise it is rewritten with none, so the AI apps get their earlier setup or the message.
The Rust command refuses "use Desktop" there (`app_location`), and Home and Setup say "Move Editmamei Desktop to
Applications so your AI apps can use it." (`app_location_note`).

At start the app also runs `repoint`, which moves entries an earlier version pointed at exactly this app's launcher onto
the shim, keeping their env. Each move is logged and kept (when, which app, no paths) in
`~/.editmamei/desktop-repoints.json`, which the diagnostics list as `desktop_repoints`. If the shim can't be written, the
app falls back to pointing the AI apps at the launcher.

## App to engine transport

Rust is a dumb pipe. Commands: `engine_start`, `engine_send(line)`, `engine_stop`. Events: `engine://line` (stdout line), `engine://log` (stderr line), `engine://exit`. The webview runs `@modelcontextprotocol/client` over `LineTransport`, which frames one JSON-RPC message per line. The child (and its descendants, via `taskkill /T`) is killed when the app exits.

Timings are appended to `%LOCALAPPDATA%\com.editmamei.desktop\timings.log` (`label,ms since process start`).

## Measurements (Windows 11, Core Ultra 7, Node 24.14, engine 1.11.5)

| Item | Value |
| --- | --- |
| NSIS installer | 53.3 MiB |
| Installed size | 275.7 MB |
| Staged engine total | 270.5 MB (node.exe 87.2, node_modules 164.2 of which onnxruntime-web 145, dist 19.1) |
| App exe / launcher | 5.1 MB / 0.28 MB |
| Silent install | about 7 s |
| Window mounted, cold (first launch after install) | 883 ms after process start |
| Window mounted, warm | 250 ms |
| Engine ready (initialize round trip) | 738 ms cold, 275 ms warm (527 / 1623 ms after process start) |
| `ps_ping` round trip | 740 to 977 ms (Photoshop running) |
| Tools listed | 97 |

Direct launcher test: piping `initialize` + `tools/list` into the installed `editmamei-engine.exe` returned valid responses and exit code 0 when stdin closed.

## Panels and mindsets (D2b)

- `lib/PanelHost.svelte` hosts one MCP Apps panel (a `ui://` page from `resources/read`) in an iframe with `sandbox="allow-scripts"` (opaque origin) and a
  tight CSP (`lib/panel-host.ts`: no network, frames or forms). It speaks the host side of the protocol with `@modelcontextprotocol/ext-apps` (`AppBridge`,
  pinned to 2.1.0), delivers the tool input and result, proxies the panel's `tools/call` to a callback, and reports `updateModelContext` / `ui/message`
  through callbacks. The chat uses it to show a tool's panel inline.
- Mindsets, on the Director's page (`screens/Mindsets.svelte`): the built-in list and the user's own mindsets through `my_mindset` (`ps_my_mindset` or `gimp_my_mindset` on an engine without verbs); a builder (from scratch, or tuning a
  built-in) rendered from the engine's `questions` payload. Mindsets are `.mindset` files in `~/.editmamei/mindsets`; "Open folder" shows that folder
  (importing or sharing is copying a file in or out). The engine lists `my_mindset` and `plan_edit` on either plan, so the app reads the plan from the Pro module's own tools and the license (`lib/edition.ts`), never from those two. Settings, Setup and repair, shows whether panels
  are available (`resources/list` names the markup panel).

## The team on Home

- Home introduces the eight experts of the team. An expert is a name for work the engine and the AI do: there is no separate agent behind a card.
- `doesNow` (`lib/team/team.ts`) says what each does on this plan and in this editor. It may claim only what the engine really does there.
  No card has a Pro badge; the expert's page says what Pro adds.
- **An install is set up** (`isSetUp` in `lib/guidance.ts`) once it had an editor on the computer and one AI to ask, in the chat or in an AI app.
  That is kept in the window's storage. From then on Home shows one line in place of the steps, also when something is wrong later.
- **Things to ask for** (`lib/team/asks.ts`) may name only what this plan and this editor can do, so none leads to a refusal. A click opens the
  chat with the words in its box (`lib/chat/ask.ts`) and sends nothing. They are plain text while the chat cannot answer, and left out while
  the engine is not running.
- An expert's page is part of Home: it is not counted in the usage statistics, so `screen_mindsets` stays 0.
- **Settings on the pages** (`lib/team/settings.ts`) are kept under `team` in `~/.editmamei/settings.json`, and the engine reads them at
  every call (`src/team`). A page shows one only where it does something on this plan and editor. On Pro, those marked `followed` also
  need a Pro module that says in `status` (`team_settings_followed`) that it follows them. `cli.rs` lets only known values through.
- **What comes first, on every page:** the request, then a mindset the person built, then the setting, then a built-in mindset.
- A page with unsaved work registers `guardLeaving` (`lib/nav.svelte.ts`), so every way off it asks first.
- **Without Pro the chat has `general_plan`** (`lib/chat/preplan.ts`), a tool of the app that returns the general plan the engine's `plan_edit` gives then.
  `plan_edit` itself stays hidden, since its settings are about mindsets.
- **A photo keeps its mindset when its subject is marked** (`LastPlan` in `lib/chat/preplan.ts`), also when the model words the request in a
  new way within one message. Words that may name a mindset, another photo, or other words after the person's next message make a new
  plan. A chat that uses `LastPlan` tells it of each message (`newMessage`). A checklist that changed goes to the engine with the mark.
- **Every edit in the chat has a checklist and a check** (`lib/chat/checklist.ts`): `edit_checklist` hands in what the person asked for and
  `check_edit` checks the result, both through the engine's `plan_edit`. They are there on every plan, for an engine whose `plan_edit` takes
  a `checklist`. They change no photo, so they never ask first and run in Plan mode too. The planning tools take the list with the plan.
- **The chat reaches cloud photos** (`lib/chat/cloud-photos.ts`) with three tools of the app, for every model and plan. `find_cloud_photos` looks
  through the photos kept in the account (the newest 1,000) and the exports of the last 24 hours, by name or album; without a name it lists the newest
  of both together. It says so when there was more than it looked at. `get_cloud_photo` brings one that was
  found in this chat to the computer, and the chat may then read that file and nothing beside it. `add_to_cloud_photos` adds a file and always
  asks first; Stop does not take back an upload that has begun, and the chat says so. The model gets names, albums, dates and sizes, never a link or a picture. Signed out, without photo storage, or in a build without the
  `remote` feature, the answer says why and what the person can do. All that a turn asks goes with the sign-in it began under, whichever
  AI answers; once that one is over, nothing more is done with cloud photos in that turn.
- **A message typed while a turn runs waits in the chat** (`lib/chat/queue.ts`) and goes out when the turn has ended. When someone signs in or
  out it is held: it goes out only with "Send now". Each carries the number of the sign-in it was typed under, so it is held too when the
  window has not heard of the new one yet.

## Pro from the account

Someone who is signed in does not have to paste their license key (`src-tauri/src/pro.rs`, `lib/pro.svelte.ts`).

- **When it asks:** at each start, after a sign-in, when the person presses the button, and when the window comes back after they
  opened the pricing page. A license that works is left alone, and the account is not asked at all. At a start the question says
  so (`?at=start`), and the account passes the person's email to the payment service only when that has them as a customer.
- **A start never takes back a place the person gave up:** after a deactivation (in the app, in a terminal or in the account portal)
  Pro waits for the button, a new sign-in or a pasted key. Two files beside the note below keep that: `pro-waits-for-the-person`, and
  `pro-activation-seen.json` with the id of the last activation seen here, so that one that goes without the app is missed.
- **The key stays in Rust.** `POST /desktop/pro` answers it to the app, which hands it to the engine's environment. The window gets
  one word (`on`, `none`, `full`, `unchecked` and so on). Only a clear "no" counts as no; anything else is "could not check".
- **Signing out** turns off Pro that came with the sign-in and frees this computer's place. The app keeps the id of that activation in
  `pro-from-account.json` in its own config folder and compares it with the engine's, so Pro from a pasted key stays on.
- **A sign-in that runs out, or an account that cannot be reached, changes nothing** about the license.
- **One step at a time.** Asking, pasting, deactivating and signing out take turns, and the person's own step ends an open question.
- The engine lists the Pro tools at its start, so it restarts once Pro is on: by itself when it has done nothing yet, otherwise when
  the person says so. Signing out restarts it only when it has the Pro tools, and never without asking when a photo may be open.
- **Pro is on, and the engine has no Pro tools** (`edition.notLoaded`): the tools stay as on Free, and the sidebar says that Pro did not
  load. The plan's pages say why (`missing` in `lib/pro.svelte.ts`): a restart loads them, the engine does not run, or the tools are not
  here. Then "Try again" runs the engine's `repair`, because the engine asks for them again by itself only after a while.
- **A failed activation is not tried again by itself:** each one can take one of the license's places. That holds
  across starts, and for an app that was closed during the activation.

## Chat and model providers (D3)

The Chat screen talks to Editmamei AI once the user is signed in, or to a model the user brings. All provider HTTP happens in Rust
(`src-tauri/src/ai.rs`); the webview never sees an API key and never fetches a provider, so `connect-src` stays `ipc:` only.

Without an editor to work in, nothing goes to a model (`missingEditor` in `lib/engine.svelte.ts`): the chat says what is missing and
offers an editor or the web chat (`NoEditor.svelte`). It blocks only once the status report and the engine have both answered, and a
turn waits for those answers before its first request when there may be none. An editor that is only closed does not block.

A model with room for the pictures of a whole chat (today Claude and GPT-6 Luna) gets all of them with each request, up to a size and a
number (`imagesLeftOut` in `lib/chat/images.ts`): a request has limits that the memory meter, which counts tokens, does not show. Past them
the oldest previews go, many at once, and a note takes their place, so the start of the request stays the same in between and the
provider's cache keeps working. Photos the person attached go only when the request would not fit.

Once it was open, the chat stays where it is when another screen is shown, out of sight and out of reach of the keyboard (`App.svelte`), so
what the person marked in a panel and has not sent is still there. It keeps its size then: a panel would draw itself anew in an empty one.

A picture a tool returns stays small, in its step. Two kinds show in full under their step (`picturesToShow` in `lib/chat/steps.ts`):
the letters of a font, and the before and after of `compare`.

When a turn is over, its result shows in full above the final reply (`finishedPictures`, same file): the newest picture of the whole
photo or design. The app picks it, not the model, and shows none when something may have changed the look after that picture (a retouch
answers with the repaired part alone, a built design with no picture, and an editor that stopped answering may have done the work) or when
it shows in full already. Every verb, and every op the engine lists as leaving the look alone, has its place in the lists there; tests
compare them with the engine's (`src/verbs/correct/looks.ts`). A new tool of the app's own goes there too.

- **Editmamei AI on the account** (`src-tauri/src/account_ai.rs`, `lib/chat/account-ai.ts`): signing in brings its models,
  with no key. Which ones, their names, their order and the one a new person starts on come from the service: `account_models` reads
  the list (`lib/account-models.svelte.ts`) when the app learns of the sign-in and when the chat opens, and the last list stays for when
  the service can't be reached. No model is named in the app, so one is added, renamed or taken away without an update. A model whose
  API the app doesn't know is left out, the list never carries an address, and a model that was taken away is never replaced: the chat
  asks for another. `account_chat` posts to one of three fixed addresses, one per API (Chat Completions,
  Messages, Responses), with the account's sign-in, which the window never sees, and names the model in a header; `account_credits` reads the credits. The
  window decides what an answer means: wait and ask again, or end the turn with a sentence. Every step of a turn carries the number of
  the sign-in the turn began under (`library_era`), and `account_chat` refuses it once that sign-in is over. Signing in picks the list's
  start model only when the chat has no model that works; a saved Editmamei AI key keeps working.
- **Ollama**: base URL setting, loopback only (`127.0.0.1`, `localhost`, `::1`) unless "Allow another host" is on. A
  request to this computer never uses a proxy (`client` in `ai.rs`, for every provider). Commands:
  `ollama_list` (`/api/tags`), `ollama_show` (`/api/show` capabilities: `vision`, `tools`, `thinking`), `ollama_chat` (streams
  `/api/chat`, each NDJSON line is emitted as an `ai://chunk` event), `ai_cancel`. The request body is rebuilt from known fields
  (`model`, `messages`, `tools`, `think`, `options.num_ctx|temperature`). Images from tool results go to the model only when it
  reports `vision`; otherwise the tool message carries a short note.
- **Anthropic**: the key lives in Windows Credential Manager (service `Editmamei Desktop`, account `anthropic`) through the
  `keyring` crate. Commands only set, clear and report "is set"; none returns the key. `anthropic_chat` posts to the fixed
  Messages API URL with the key in `x-api-key`, builds the body from known fields, and scrubs the key from any error text.
  Unit tests run against a mock transport; nothing in the test suite or the live tests calls api.anthropic.com. The Anthropic
  reply is not streamed (one response per step).
- **OpenAI-compatible** (`src-tauri/src/providers.rs`): saved providers (address, model, API choice, reasoning effort) with
  their keys in the keychain. `openai_chat` posts to `{base}/chat/completions`, or to `{base}/responses` when the window asks
  for the Responses API; each body is rebuilt from known fields, and a Responses request always carries `store: false`.
  The API choice is Automatic (Chat Completions, moving to Responses when the provider's refusal points there), Chat
  Completions or Responses; Test connection sends one small request with a tool and keeps the API that answered.
- **Documents**: PDFs and Word files are read in a separate process (`--extract-document`, killed after 20 s). The text always
  goes in the message; a model that reads PDFs gets the newest message's PDFs as documents (Claude) or file parts (OpenAI-style,
  falling back to the text when refused). Saved chats keep the text only.
- These commands are in the main window's capability manifest.

**The shared core.** The chat's logic runs outside the app too: the files in `lib/chat/core-files.json` (the loop, the prompt,
tool loading, the providers' request and reply shapes) and its three components (`Conversation`, `ToolCard`, `Markdown`)
import nothing from Tauri or the rest of the app, and `tests/chat-core.test.ts` keeps that set closed. The app reaches the
providers through `anthropic-tauri.ts` and `openai-tauri.ts` (the Rust commands above). `fetch-io.ts` holds fetch transports with
the same request rules, for a server; no app file imports it (a test checks), so the rules above hold for the app.
`runServerTurn` runs a turn in pieces (pause, save, go on) and `settleInterrupted` repairs one that was cut short. Where nobody
watches, `moveOn` keeps a turn going: a tool that keeps failing is switched off for the rest of it, by the verb it runs as, and a step
repeated without end is not run. `smallTools` may be a function, for a host with small tools of its own: it turns a small tool's call
into the verb's call. The app uses neither.

`lib/chat/`: `loop.ts` runs a turn (model call, tool calls through the window's engine client, repeat, a step cap, Stop), `tools.ts`
picks the tools the chat may offer, and `families.ts` sorts them into a small core and families the model loads with `load_tools`. On
the engine's verb surface these are the engine's own families, except Editing, which the chat loads in smaller parts (`EDITING_PARTS`):
whole, it is most of every tool schema. The core is the Help family and open, close, inspect, preview, history and folder listing (the system
prompt lists every family and tool name; a call to a tool whose family is not loaded loads it and asks the model to call again; a load
is kept on its tool message, so a reopened chat has the same tools). On Anthropic models that take tool changes in the conversation,
every tool is declared up front and the unloaded ones are deferred, so the cached start of the request never changes. `ollama.ts`
and `anthropic.ts` convert the conversation for each API. A tool the chat does not have is refused without reaching the engine.
An open model of Editmamei AI gets small tools, each one action of a verb (`small-tools.ts`). Two of them depend on the editor: GIMP has
no step-by-step undo, so there the model takes an adjustment off instead. At each step the editor is the one of the document the chat
worked on last (`editor-of.ts`), else the default.
Tools that run code or other tools (`ps_execute_script`, `ps_play_action`, `ps_batch`, `ps_sequence`, `gimp_batch`) are never offered in any
mode and are refused if the model asks for them (`CHAT_DENIED` in `tools.ts`). A server that runs the shared loop may allow two of them,
`batch` and `run_steps`, when each photo or step in them is held to rules of its own (`HOST_MAY_ALLOW`); the app allows neither. Two verbs of the same group, `apply_look` and `product_shot`,
only run a built-in recipe and may be offered where a server lists them; the app's own gate (`gate.rs`) still refuses them.
A tool whose MCP annotations do not say `readOnlyHint: true`
shows an Allow / Deny card in the conversation before it runs; Deny gives the model "The user declined this action."; "Allow for this chat"
is offered for non-destructive tools only (`destructiveHint: true` always asks). A tool whose ops differ too much for one annotation is
asked about by op (`OP_NEEDS`), and an op missing there goes by the annotations. The card says in plain words what the
assistant wants; its Details, files and folder are those of the call that was checked, so for a small tool the verb's. By default (`approvals: 'all'`) tools run without a card,
except the calls that `alwaysAsks` names: a file opened or saved outside the allowed places, a file replaced, the settings file (.xmp)
that a raw photo has already (once per photo and chat), Adobe credits, and a file that goes to the person's account. These read the arguments as the engine does, text values and
`editor_options` included. An export to a plain file name counts as saved in an allowed place when the call goes to PhotoCraft
(`editorOfCall` in `editor-of.ts`), which puts it in its own output folder; the other editors refuse such a name. A panel's `updateModelContext` is kept as context for the
next message the user sends (shown as a "From the panel" chip); only a panel's `ui/message` starts a turn.
The conversation is kept in memory only. A tool result whose tool has `_meta.ui.resourceUri` shows that panel inline (the same
`PanelHost`); the panel's `updateModelContext` or `ui/message` is added to the conversation as a "From the
panel" message and starts the model's next turn. The chat declares MCP Apps support to the engine, so `ps_mark_up` returns the panel.
Model text is rendered through a small markdown tree (`markdown.ts`) with Svelte text bindings; there is no `{@html}` anywhere, and
`tests/chat-render.test.ts` renders hostile replies to prove they stay inert.

## Remote control

An AI app edits photos on this computer while the person is somewhere else. It is a build feature (`--features remote`) that needs
the address of a Connect service at build time (`EDITMAMEI_REMOTE_CONNECT`). The Windows and macOS releases have it, the Linux ones
do not. A build without the feature has no address to connect
to: the status says `available: false`, nothing of it is shown and it cannot be turned on. A build with it shows it to an account that
includes it (`GET /desktop/included`, asked with the app's own sign-in), and to a computer that is in an account already, so that it
can always be turned off. The code is in `src-tauri/src/remote/`.

- **The page is the steps** (`screens/Remote.svelte`): folders, where finished photos go, turning it on, and the chat on the other device. Once this
  computer has remote control and it is on, its state is on top with the chat's steps under it, and the settings follow. While it is off, the folders
  are above the button and the other settings under it. A missing folder does not disable the button: it asks for the folder, then turns it on. The steps quote the
  buttons of Editmamei Chat, so new words there are changed here too. The code to scan (`lib/ChatCode.svelte`) is a drawing of the chat's address.
- **Signed out**, the page is a faded picture of itself with the sign-in under it (`lib/Preview.svelte`), on a computer where the page
  was shown before. Cloud photos does the same on every computer, and shows no photos of the account until someone signs in. A computer
  that is still in the account keeps the real page of Remote control, and a photo folder that is on keeps its card.
- **Signing out asks about this computer** when it is in an account. The box "Also take this computer out of the account" is ticked at first:
  the app then does what Forget this computer does, and signs out after that. If the computer cannot be taken out, the person stays signed
  in and is told why. What became of photos that were open is said above every page. Without the tick, remote control and the photo folder go on. A sign-in that runs out changes nothing about them.

Usage events do not depend on the feature. The app sends them, under the person's own setting, when it is a release build with the
identifier `com.editmamei.desktop`. A trial needs an identifier of its own (as in `tauri.remote.conf.json`) and sends none.
The time that the app goes on with its window closed is not in the open time (`open_s`); what the app does then is still counted.

- **The line** (`link.rs`): one outgoing WebSocket over TLS 1.3. Nothing listens on a port. It is off until
  the person turns it on.
- **With the window closed** (`background.rs`, `at_login.rs`, `awake.rs`): while it is on, closing the window hides it and the app goes on, with an
  icon beside the clock (also between two of its own tries to turn on after an update) that opens the app, stops the edit, turns remote control off or quits. The icon is there whenever the app
  runs without a window (in the menu bar of a Mac it is `menu-bar-icon.png`, the shape of `app-icon-small.png` that macOS colors, made by hand); where it may not be drawn (Linux, or the system refused it), the window is minimized instead. "Start with Windows" is a switch that is off until the person sets it: an entry in their own list of
  startup programs, gone after an uninstall. On a Mac the entry is `<identifier>.background.plist` in their LaunchAgents folder, which
  macOS shows under Login Items; it stays when the app is dragged to the Trash, and then starts nothing. A start by the system opens no
  window and no browser. A restart after an update is not one: the window is back then. On Windows the first start of
  each version counts as that. Remote control is as it was before the update: `remote-was-on.json` says so to the next start, once and for an
  hour at most. Turning it off, quitting the app or taking the computer out of the account removes that file (`by_itself.rs`). On Linux the page has no such switch. While an edit runs, Windows and macOS do not go to sleep by
  themselves, and while remote control is on, macOS does not slow the app down for having no window (App Nap).
- **Who may ask** (`jws.rs`, `policy.rs`): each call carries a short-lived grant signed for this computer, this verb and these
  arguments, and is used once, also after the app was started again. The computer proves itself with a key that stays in the OS keychain,
  until the person presses Forget this computer. Added to the account again, it keeps that key, so it is there once.
- **Several computers** (`place.rs`): an account can have its photos on several computers, and one of them has remote control. The keychain
  entry says which this one is (`remote`, `photos`, or `out` when it is not in the account any more).
  - Turning on the photo folder adds this computer for the photos alone (`for: photos`), and takes remote control from none.
  - Turning on remote control takes it over from another computer, once the engine here runs: one that does not start leaves it
    where it was. The page asks first, and names that computer (`remote_on` in
    `GET /desktop/included`) or says that the account did not name one. It asks nothing only when the account says at that moment that
    no computer has it. `remote_turn_on` takes the yes as `takeOver`, and refuses with the code `take_over` without it.
  - A new key is saved in the keychain before Connect hears of it. When the answer is lost, the next try is with the same key, so
    the account does not list this computer twice. When the account takes no more new computers for now (429), the page shows its own
    sentence, as plain text of one line.
  - A computer that the relay does not let in asks the account why, with its own key (`GET /desktop/devices/self`), and so does the app each
    time it asks what the plan has. The page then says that another computer has remote control, or that this one was taken out.
    Otherwise it tries again a few times, and then asks the person to check the clock.
  - The photo folder of a computer that was taken out waits, deletes nothing, and has a button that adds the computer again.
    Its key stays until the person presses Forget this computer or signs out with that box checked.
  - When someone else signs in for this computer, the photo folder turns off and it leaves the first account. The page says so,
    also when one of the two did not work.
- **What may be asked** (`policy.rs`, `policy.json`): a fixed list of verbs and fields, checked here whatever the service allowed.
  Photos open only from the folders the person shared; finished photos are new files in one chosen folder. The person's switches
  (previews, edits, saving) are checked in the same place. `list_folder` with no path is about every shared folder, and its small
  pictures count as previews. A folder or file name that is not a full path is looked for further down in the shared folders, and used
  when only one fits.
- **A layout** (`make_graphic`, where the engine has it): a page laid out as layers in a new document. It may show photos that are open here,
  by their ids, and each is checked like the document of any other call. It takes no files, and the engine draws the page without network or
  scripts. It has 105 seconds, less than the call itself, so that the engine is not ended in the middle of a build; one
  that is cut short all the same may be left open there, and the page says so. The AI app hears the engine's own reason too. A build may install the
  fonts that the page uses, for this user of the computer.
- **Photo files** (`photos.rs`): two more switches, both off until the person sets them. With the first, a photo that the person added
  in their account is copied to `From my account` in the chosen folder when an app opens it as `upload:<id>` (kept for a day) or
  `storage:<id>` (kept for as long as they like), and is then held to the same rules as any other file. With the second, a finished
  photo that came from the account goes back there after it is saved, named as made from that one, and any other only when the
  app was asked to send it. Files with layers stay here. The files go over HTTPS to and from the Connect service, never over
  the line, and each request is signed with this computer's key. A name from outside is only ever a file name, its first bytes say what kind it
  is, and nothing is written over. The bytes go to a file called `.editmamei-<id>.part` in the same folder, which gets the photo's name once it
  is whole. What an app that ended in the middle left of one goes at a later start.
- **Raw camera files with PhotoCraft** (`libraw/`, the engine's `src/raw/sandbox.ts`): opened with `open_photo` and developed at 16 bits by LibRaw built to
  WebAssembly, because the file may be made by anyone and LibRaw is C++. It runs in a thread of its own with a time limit, sees one
  file in memory, and has no way to the disk, a program or the network. No other raw developer on the computer is used, and no
  settings file beside the photo. A format it cannot read is refused (Sigma X3F, Nikon's high efficiency NEF).
- **Which folders can be chosen** (`sharable` in `mod.rs`): no drive, no system folder, no network folder, and not the person's
  Startup folder (LaunchAgents on a Mac), whose files the system opens at every sign-in. Their whole home folder can be, and the page then says what that shows.
- **What does the work** (`engine.rs`): an engine of its own, separate from the chat's engine and held to the one editor the person
  chose. PhotoCraft is one of its own without a window, and is stopped when remote control is turned off. Photoshop is the one the
  person has open; it is never closed from here, and starts by itself when a photo is opened.
- **In the person's Photoshop** (the engine's `src/core/remote-documents.ts`, `steady-document.ts`): every call names its document
  (a plan of a new design has none, and reads none), and each step goes to that one, or to none, when another becomes the active
  one meanwhile. Photos that were open before can be seen and edited unless the person switches that off. They are never closed or
  saved over, and a checkpoint is set before the first edit of each. What is known of an open photo ends with the Photoshop
  process it is open in, because Photoshop uses its ids again. Photoshop is offered on Windows and macOS, the systems it runs on.
  A photo with unsaved changes, by hand or not, is kept as a layered copy before an AI app closes it, or it stays open. Answers
  carry no path outside the shared folders. When Photoshop does not answer, a dialog for example, nothing is edited. A raw camera
  file goes through Camera Raw as a copy, so no settings file appears beside the original. Photoshop reads the photo files itself,
  without the sandbox that raw files have with PhotoCraft.
- **Open photos** (`documents.rs`, `session.rs`): each photo has an id that is never used again, so one app closing a photo does not
  move the edits of another. A photo that an app closes with edits that were never saved is kept first, and stays open if that
  fails. In Photoshop, photos stay open when remote control ends. With PhotoCraft, photos with work that is in no file are kept as new layered files in the
  chosen folder, and the page says which.
- **The photo folder** (`folder/`, Windows only): the photo storage of the person's account as a folder in File Explorer, made with
  Windows' own Cloud Files. It is on the Cloud photos page, off until the person turns it on, and does not need remote control to be
  on. Turning it on adds this computer to their account when it is in none: without a browser within 15 minutes of signing in to the
  app (Connect decides, once for each sign-in), and otherwise with a sign-in in the browser. Cancel leaves the folder off at any step
  of that; a computer that was added by then stays in the account. It also starts the app with Windows from then on, without
  a window (the first start of each version has one): photos that are not downloaded can be opened only while it runs. The page has a switch for that, and what the person says
  there stays when the folder is turned off and on again. Each photo is there once, with its real size and date: in the folder of an album, or beside those
  folders. Its bytes come when a program opens it, and "Always keep on this device" and "Free up space" work as in other cloud
  folders. While it is on, the app goes on with its window closed, as it does for remote control.
  - A folder with photos in it can be the photo folder: the page says how many there are, and they go to the account only with a yes to
    those photos. The person can also have a new folder inside it. It asks nothing about a folder that was this person's photo folder
    last. The settings remember whose the last 20 photo folders were (`Earlier`). Documents, Desktop and Downloads hold more than photos, so there, and in a folder that holds one of them, it is a new folder
    inside, unless it was theirs before. Hidden folders, and those whose name starts with a dot, are not counted and do not become albums.
    One that is an album already stays one. A photo whose file is moved into a hidden folder comes back in its place. The file that was
    moved is left alone from then on, unless there is nothing in it, as with one that was never downloaded: that one goes when the photo
    is gone in the account. A photo moved into a hidden album that is gone in the account goes back to its place, and an edit of it
    goes to the account from there. It stays where it is while its place has another file of the photo, or while that place is not
    there and it was not edited. Refused with the reason: one that another program keeps in a cloud, one that was the photo
    folder of another account, last or before, or is in or around such a folder, and one that cannot be read whole.
  - `plan.rs` compares the folder, the account and what was last the same in both, and does nothing itself; `sync.rs` carries it out
    one step at a time; `shell.rs` is Windows; `line.rs` is the account, each request signed with this computer's key.
  - A photo that is saved again is stored as a new version and the original stays beside it. A later save replaces only the version that
    this folder made. A photo that is deleted goes to the trash of the account. More than 10 going at once is a question
    first, on either side. Photos that are gone in the account are counted over 24 hours, so a few at a time are a question too. A
    question stays one until it is answered, also after a restart and when fewer photos are left of it.
  - The account names its photo storage with an id, and each request about the list says which one the folder is the same as. When it is
    another one, because the first was deleted, nothing goes on either side: the folder turns itself off, the downloaded photos stay
    as ordinary files, and they go to the account only with a yes to those photos.
  - A photo that is gone in the account goes here too: a downloaded one to the Recycle Bin (`bin.rs`), never for good. Where Windows
    has no bin for it, or not enough room left in it, the file stays, does not go back to the account, and the page says why: Windows
    would delete older things in the bin to make room. One that stayed in a hidden folder is the person's own once the account has the
    photo again, and the photo comes back in its place. The bytes of a photo that the account does not have are never freed: not for
    "Free up space", nor when Windows wants room. Such a file gets the mark of "Always keep on this device", which Windows also heeds
    while the app does not run. One that cannot go because another program has it open is tried again at each look, and after three
    the page names it.
  - Some programs write to a file and put its date back. So a file that Windows does not say is unchanged is read, and only one with the
    same bytes as its photo counts as that photo.
  - A file that cannot be kept (another kind, over 100 MB, in a folder inside a folder, no room) stays where it is, and the page says why.
  - The folder is looked at every few seconds. The account is asked every 10 seconds while someone used the computer in the last 5
    minutes or photos are coming, and every minute otherwise. A folder that was deleted, moved or replaced
    never counts as deleted photos.
  - Turned off, and when the app is uninstalled: photos that are only in the account leave the folder, downloaded ones stay as ordinary files.
  - The tests of `shell.rs` make a cloud folder of their own in the temporary folder, with a stand-in for the Recycle Bin, so they run
    only when asked for: `cargo test --features remote -- --ignored folder::shell`. Those of `bin.rs` use the Recycle Bin itself and
    can empty it, so they run only on a computer that is thrown away afterwards, as in `desktop.yml`.
    `FOLDER_SEEDS=1-100000` runs more of the random histories in `tests.rs`.
- **The Photos page of the account** (`library.rs`, `src/lib/PhotosFrame.svelte`, `photos-door.ts`, `library.ts`) is the page a browser shows.
  The app fetches it from Connect (`/desktop/photos-page/1`), so what is added to that page is in the app without an update. It needs the
  sign-in and photo storage, and not that this computer is in the account.
  - It runs in a frame with an origin of its own and the policy of the chat's panels: it can load nothing, send no form and reach nothing
    of the app. It asks by message and names a photo by its id. It never gets a token, an address or a path on this computer.
  - What it may ask is a fixed list, in the window (`MAY`) and again in Rust (`Asked`, with every field each question may have). The app
    tells the page what it can do (`hello`), so the page leaves out what an older app has no answer for. When the messages change in a way that an
    older app would not understand, the page gets another address, and that app says that it needs an update.
  - The page asks "are you sure" before it deletes for good, as in a browser. Links to share are made in the browser: the page only
    shows which albums have one, and its Links tab opens the browser.
  - "Open in" asks which editor when there is more than one (`OpenIn.svelte`). GIMP and PhotoCraft open it in their own window, as a
    double-click would (`editor_window.rs`), because the engine works in copies of them that may have none. The webview names the
    editor and the photo, and the program comes from the engine's status report. Photoshop opens it through the engine.
    With a photo folder, the editor opens the file in it, so what is saved over it goes to the account. Without one it opens a copy
    in `~/.editmamei/connect`, and the page says that an edit of it is not in the account.
  - "Download" saves photos where the person says: one under a name, several in a folder. The app shows the system's dialog itself, so the
    window never names a place to write to. The bytes go to a file beside it first, which takes the name only once it is whole.
    Of several photos, none takes a name that something got meanwhile.
  - "Add photos", or a drop on the page, adds files one at a time to the album that is open, up to 100 MB each. The app shows the file picker
    and keeps the paths of a drop to itself. Only a file that is a photo by its name and its first bytes goes. The app draws a small
    picture of a JPEG, PNG or WebP and the account keeps it.
  - A photo without a small picture gets one when the page shows it. A HEIC works on a Mac only, since the webview of Windows does not
    read one. TIFFs, raw files and PSDs get none here.
  - Work belongs to the sign-in it began with (`SignIn` in `connect.rs`). Signing out, or in again, ends a photo that is on its way, from
    any page, and starts the page anew. What one person began with their cloud photos never gets the token of the next: photos that wait in the
    window, and the steps of a chat's turn, carry the number of their sign-in (`library_era`). The check for Pro ends with its sign-in in the same way, and a
    request to Editmamei Cloud (`connect_http`) takes its token only from the sign-in it began with.
  - The photo folder and Remote control stay with the account the computer is in, which can be another person's than the sign-in. "Open in"
    looks for the photo in the folder by its id, so someone else's photo is opened as a copy.
  - `ipc_probe.rs` tries from inside such a frame, and from inside a panel, to reach the app and the network. `desktop.yml` runs it.
- **The chat's button for cloud photos** (`lib/chat/CloudPicker.svelte`) shows the same page for choosing one photo: looking and searching, and
  nothing that changes a photo. The chosen photo is brought here and goes with the message like a file that was attached.
- **What was done** (`activity.rs`): a list on this computer only, which the person can clear. Open photos that could not be kept
  are on it too, so that it is still said after the app was closed.

A step that is stopped has 20 seconds to end before the engine is stopped with it. The engine is told at once
(`notifications/editmamei/stop`), so a set, and a batch that goes photo by photo, ends before its next photo and the photos stay open.
Photoshop's own batch loop does not end early. Turning off allows 15 seconds when there is
unsaved work and 5 when there is none.

## Notes

- Size: onnxruntime-web ships four wasm variants; Node loads only `ort-wasm-simd-threaded.{mjs,wasm}`. Staging now deletes the
  jsep/asyncify/jspi variants and source maps (140.6 MB to 46.8 MB; staged engine 270.5 MB to 176.7 MB, installer 53.3 to 40.8 MiB).
  Detection was verified on the pruned engine (`ps_detect` on an open document), and removing the plain pair makes session creation fail.
- An NSIS update installs over the old folder without deleting files the new version no longer ships, so a machine that was
  updated from 0.1.0 keeps the pruned wasm variants on disk. Fresh installs are small. Cleaning stale files on update is open.
- The engine recognizes `EDITMAMEI_INSTALL_CHANNEL=desktop` (update notices say the app updates itself).
- `claude mcp list` rejects `--scope` on current Claude Code and takes about 8 s (it health-checks every server), so install and
  uninstall list without it and with a 45 s timeout; the status check uses `claude mcp get editmamei` (one server).
- Mark of the Web, tested 2026-11-30 against the unsigned NSIS installer:
  - A file written by Node (`fetch` then `writeFileSync`) has no `Zone.Identifier` stream (only `:$DATA`). Launching it opened the installer directly, with no prompt.
  - A browser-style download (simulated by adding `Zone.Identifier` with `ZoneId=3`) shows the "Open File - Security Warning" dialog on launch via ShellExecute: "The publisher could not be verified", Publisher: Unknown Publisher, Run / Cancel. The dialog was cancelled. The full SmartScreen "Windows protected your PC" page did not appear in this test (it is reputation-driven and shown by Explorer launches); it should be expected on real browser downloads of an unsigned installer.
  - Practical consequence: an in-app updater that downloads with its own code gets no MOTW, so the install step is not gated by these prompts.
- The Photoshop-not-running state was not exercised live (Photoshop was running); the screen renders `ps_ping` rows when connected and an error pill plus the raw text otherwise.
- macOS: the installers are built, and the Mac code is tested, on GitHub's runners. What needs an account or an editor is tried by hand.
