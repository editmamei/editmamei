# Editmamei Desktop (prototype, phase D0)

A Tauri 2 + Svelte 5 desktop shell around the bundled Editmamei MCP engine. The app starts its own engine child over stdio. Nothing listens on a port and no background service is installed.

## Layout

```
desktop/
  src/                     Svelte 5 + Tailwind v4 SPA (no router; state-based navigation)
    lib/transport.ts       MCP Transport: newline-delimited JSON-RPC over a LineIO (unit tested)
    lib/tauri-io.ts        LineIO over Tauri commands/events
    lib/engine.svelte.ts   Shared engine session: connect, initialize, tools/list, ps_ping
    screens/Health.svelte  D0 proof screen
  src-tauri/
    src/main.rs            App entry, plugins (updater, single-instance), timing log
    src/engine.rs          engine_start / engine_send / engine_stop, kill on exit
    src/locate.rs          Engine-folder lookup (used by the launcher; unit tested)
    src/bin/editmamei-engine.rs   Tiny console launcher (no Tauri code)
    resources/             Staged output, gitignored
  scripts/stage-engine.mjs Stages node.exe + production node_modules + dist + launcher
  tests/                   vitest (transport framing)
```

## Build and run

Prerequisites: Node 24, Rust stable MSVC (`src-tauri/rust-toolchain.toml` pins it), MSVC Build Tools, WebView2.

```
npm run build                      # repo root: builds the engine into dist/
npm --prefix desktop install
npm --prefix desktop run stage     # stages resources/engine and the launcher
npm --prefix desktop run tauri -- dev
npm --prefix desktop run tauri:build   # stage + NSIS installer
```

For a signed updater artifact set `TAURI_SIGNING_PRIVATE_KEY` (path or contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` first. The updater endpoint in `tauri.conf.json` is a placeholder; only the public key is committed. The prototype keypair has an empty password and its private key lives outside the repo.

Checks: `npm --prefix desktop run check`, `npm --prefix desktop test`, `cargo +stable-x86_64-pc-windows-msvc test --manifest-path desktop/src-tauri/Cargo.toml` (run cargo from `src-tauri/` and the toolchain file applies automatically).

## The launcher

`editmamei-engine.exe` runs `<engine>/node.exe <engine>/dist/index.js <args...>` with inherited stdio, sets `EDITMAMEI_INSTALL_CHANNEL=desktop`, and exits with the child's exit code. It looks for `engine/` beside itself, then `resources/engine`, then the parent's `resources/engine`, then the `src-tauri/resources/engine` dev layout.

Installed path (NSIS, per-user): `%LOCALAPPDATA%\Editmamei Desktop\editmamei-engine.exe`, with `engine\` beside it and the app at `editmamei-desktop.exe`. This is the command an AI app's MCP config should point at.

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

## Notes

- Size: onnxruntime-web ships four wasm variants (about 90 MB); only one is used by Node. Pruning is a later optimization.
- `EDITMAMEI_INSTALL_CHANNEL=desktop` is set but the engine does not yet recognize that value (it resolves a channel from other signals).
- Mark of the Web, tested 2026-11-30 against the unsigned NSIS installer:
  - A file written by Node (`fetch` then `writeFileSync`) has no `Zone.Identifier` stream (only `:$DATA`). Launching it opened the installer directly, with no prompt.
  - A browser-style download (simulated by adding `Zone.Identifier` with `ZoneId=3`) shows the "Open File - Security Warning" dialog on launch via ShellExecute: "The publisher could not be verified", Publisher: Unknown Publisher, Run / Cancel. The dialog was cancelled. The full SmartScreen "Windows protected your PC" page did not appear in this test (it is reputation-driven and shown by Explorer launches); it should be expected on real browser downloads of an unsigned installer.
  - Practical consequence: an in-app updater that downloads with its own code gets no MOTW, so the install step is not gated by these prompts.
- The Photoshop-not-running state was not exercised live (Photoshop was running); the screen renders `ps_ping` rows when connected and an error pill plus the raw text otherwise.
- macOS: only a minimum system version is configured; nothing is built or tested there.
