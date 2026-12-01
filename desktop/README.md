# Editmamei Desktop

A Tauri 2 + Svelte 5 desktop app around the bundled Editmamei engine. The app starts its own engine as a child process over stdio. Nothing listens on a port and no background service is installed.

## Layout

```
desktop/
  src/                     Svelte 5 + Tailwind v4 app (no router; state-based navigation)
    lib/transport.ts       MCP transport: newline-delimited JSON-RPC over a line pipe
    lib/engine.svelte.ts   The shared engine session
    lib/cli.ts             Typed wrappers over the engine CLI commands the app runs
    lib/chat/              Chat loop, model providers, tool selection, safe markdown
    screens/               Home (Health), Setup, Chat, Mindsets, Settings, License, Companion
  src-tauri/
    src/engine.rs          engine_start / engine_send / engine_stop; the engine is killed on exit
    src/cli.rs             Typed commands that run the launcher once (status, license, config, install)
    src/ai.rs              Model providers: Ollama (loopback by default) and Anthropic (key in the OS keychain)
    src/handoff.rs         The Mark up window opened from an AI app
    src/updater.rs         update_check / update_install over tauri-plugin-updater
    src/locate.rs          Engine-folder lookup shared by the app and the launcher
    src/bin/editmamei-engine.rs   Tiny console launcher with no Tauri code in it
    tauri.conf.json        Shared config; tauri.windows.conf.json and tauri.macos.conf.json add the per-platform bundle
    build.rs               Lists the app's commands; capabilities/ grants them per window
    resources/             Staged output (gitignored)
  scripts/stage-engine.mjs Stages Node, the production node_modules, dist and the launcher
  tests/                   vitest
```

## Build and run

Prerequisites: Node 24, Rust stable, and the Tauri platform requirements (WebView2 and the MSVC Build Tools on Windows; Xcode command line tools on macOS).

```
npm ci && npm run build                 # repo root: builds the engine into dist/
npm --prefix desktop ci
npm --prefix desktop run stage          # stages resources/engine and the launcher
npm --prefix desktop run tauri -- dev
npm --prefix desktop run tauri:build    # stage + installer (NSIS on Windows, .app and .dmg on macOS)
```

`stage-engine.mjs` downloads a pinned Node release and checks it against nodejs.org's SHASUMS256.txt before using it.
`--target win-x64|darwin-arm64|darwin-x64` names the platform (default: this machine; it must match, because the launcher and the
production dependencies are built here). `--engine-source <dir>` stages `dist/` and the production `node_modules` from another built tree.

A signed updater artifact needs `TAURI_SIGNING_PRIVATE_KEY` (and its password) in the environment. A build without a key turns updater artifacts off:

```
npm --prefix desktop run tauri -- build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

The updater endpoint in `tauri.conf.json` is a placeholder; only the public key is committed.

On macOS the app is ad-hoc signed (`signingIdentity: "-"`), not notarized. A downloaded build is quarantined by Gatekeeper: open it from
the context menu the first time, or remove the quarantine attribute (`xattr -dr com.apple.quarantine "Editmamei Desktop.app"`).

Checks:

```
npm --prefix desktop run check
npm --prefix desktop test
cargo test --manifest-path desktop/src-tauri/Cargo.toml
```

## Engine CLI used by the app

The webview cannot pass arguments to the engine. Each Rust command runs one fixed launcher call: `status --json`, `license --json`,
`config list`, `config set` (a short list of settings, with typed values), `install --entry-command <launcher> --clients <ids> --skip-skill`,
`activate`, `deactivate` and `repair`. A license key is accepted only as letters, digits, `-` and `_`, and travels in the
`EDITMAMEI_LICENSE_KEY` environment variable rather than on the command line.

`capabilities/default.json` (main window) and `capabilities/markup.json` (Mark up windows: engine pipe and handoff commands only) list
`allow-<command>` permissions from the app manifest in `build.rs`; no plugin permissions are granted. The CSP in `tauri.conf.json` allows
`connect-src ipc:` only. `script-src` and `style-src` keep `'unsafe-inline'` because a panel's `srcdoc` iframe inherits the parent policy
and the panel page carries inline script; the panel's own meta CSP and `sandbox="allow-scripts"` (opaque origin, no network) contain it.

The Claude Desktop extension is turned off and on by editing `isEnabled` in its settings file (`%APPDATA%\Claude\Claude Extensions
Settings\` on Windows, `~/Library/Application Support/Claude/Claude Extensions Settings/` on macOS). The command refuses with
`claude_running` while Claude Desktop is open.

## The launcher

`editmamei-engine` runs `<engine>/node <engine>/dist/index.js <args...>` with inherited stdio and sets
`EDITMAMEI_INSTALL_CHANNEL=desktop`. On Unix it replaces itself with Node (`exec`). It looks for `engine/` beside itself, then
`resources/engine`, then `../Resources/engine` (inside a macOS app bundle), then the `src-tauri/resources/engine` development layout.
It is the command an AI app's MCP config points at.

## Updates

Settings > About calls `update_check` / `update_install`. `EDITMAMEI_DESKTOP_UPDATE_URL` replaces the configured endpoint at runtime
(https, or http to a loopback address only). The updater verifies every artifact's signature against the pinned public key.

## Chat and model providers

The chat talks to a model the user brings; the app includes none. All provider HTTP happens in Rust (`src-tauri/src/ai.rs`); the webview
never sees an API key and never fetches a provider. Ollama is loopback-only unless "Allow another host" is on. The Anthropic key lives in
the system keychain (service `Editmamei Desktop`) and no command returns it. Tools that run code or other tools are never offered to the
model (`CHAT_DENIED` in `lib/chat/tools.ts`), and a tool that is not read-only asks before it runs.
