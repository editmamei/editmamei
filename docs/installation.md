# Installation

Editmamei is an MCP server that drives desktop Adobe Photoshop, GIMP and PhotoCraft. It installs two ways: a one-click `.mcpb` extension for Claude Desktop (no terminal, no Node), or the `editmamei` npm package for Claude Code, Cursor, the ChatGPT desktop app, Codex, and any other MCP client. Both deliver the same tools. On the npm path, the `editmamei install` subcommand detects your MCP clients and writes each one's config in a single pass; manual configuration is documented below as a fallback.

---

## Requirements: Photoshop 2026 or later, Node 22+, Windows or macOS

- **Adobe Photoshop 2026 or later.** It may also work with earlier versions, back to Photoshop 2020; see [faq.md](faq.md#which-photoshop-versions-are-supported).
- **Operating system:** Windows 10/11 or macOS 13+.
- **Node.js 22 or later** ([nodejs.org](https://nodejs.org/)), for the npm install path only. The `.mcpb` extension doesn't need it; Claude Desktop bundles its own runtime.
- An **MCP-compatible client**, at least one of:
  - [Claude Desktop](https://claude.ai/download)
  - [Cursor](https://cursor.com/)
  - [Claude Code](https://claude.ai/code)
  - The [ChatGPT desktop app](https://chatgpt.com/download) (Work mode) or Codex

  Editmamei ships no model of its own and runs on whichever client you connect, so every edit
  spends that client's tokens. That client might be a subscription, an API key, or a model you run yourself.

---

## One-click install (Claude Desktop)

The fastest path if you use Claude Desktop. No terminal, and nothing else to install: Claude Desktop ships its own Node runtime.

1. Download the latest [`editmamei.mcpb`](https://github.com/editmamei/editmamei/releases/latest/download/editmamei.mcpb).
2. In Claude Desktop, open **Settings → Desktop app** and select **Manage** next to Extensions. On older versions this page is **Settings → Extensions**.
3. Select **Advanced settings**, then under **Extension Developer** select **Install Extension…** and choose the downloaded `editmamei.mcpb`.
4. Follow the prompts to finish installing.
5. Restart Claude Desktop.

The telemetry switches and your Pro license key (if you have one) live in the extension's own settings under Settings → Desktop app → Manage (next to Extensions) → Editmamei, so there's no config file to edit. Then skip ahead to [Photoshop preferences](#photoshop-preferences) and [Verify](#verify).

---

## Install from npm (Claude Code, Cursor, ChatGPT, any MCP client)

Cursor and VS Code can add Editmamei in one click: [Install in Cursor](https://cursor.com/en/install-mcp?name=editmamei&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImVkaXRtYW1laSJdfQ==) or [Install in VS Code](https://vscode.dev/redirect/mcp/install?name=editmamei&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22editmamei%22%5D%7D). Each app asks before it adds the server, then runs `npx -y editmamei`. Both need Node.js, as below.

Confirm your Node.js version:

```bash
node --version
```

If you see `v22` or higher, you're ready for the next step. (`npm install -g editmamei` also works if you'd rather have the `editmamei` command installed for good; then drop the `npx -y` from the commands below.)

---

## Register with your MCP client(s)

```bash
npx -y editmamei install
```

`editmamei install` runs against every supported client in one pass and prints a per-client result line. The clients today are:

| Client                            | Detection                                                                                         | Config touched                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Claude Desktop**                | always written (canonical client)                                                                 | `%APPDATA%\Claude\claude_desktop_config.json` (Windows) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) |
| **Cursor**                        | written if `~/.cursor/` exists or `cursor` is on your PATH                                        | `~/.cursor/mcp.json`                                                                                                                 |
| **Claude Code**                   | written if the `claude` binary is on your PATH                                                    | uses `claude mcp add --scope user editmamei -- npx -y editmamei` under the hood                                                      |
| **ChatGPT desktop app and Codex** | written if the Codex home folder (`~/.codex`, or `$CODEX_HOME`) exists or `codex` is on your PATH | `config.toml` in that folder, shared by the ChatGPT desktop app, the Codex CLI and the Codex IDE extension                           |

For each detected client, the command:

1. Reads the existing config (refuses to overwrite if the JSON is malformed; fix that first).
2. Backs up the existing file to `<config>.bak` only if no `.bak` is already there. The pre-install state is more valuable than any of our own first-run output, so a second install never clobbers the original backup.
3. Adds an `editmamei` entry to `mcpServers`, or no-ops if the entry already matches. Any env vars you've hand-added to the `editmamei` entry (e.g. `LOG_LEVEL`) are preserved; install only overrides the keys it explicitly sets.

For the ChatGPT desktop app and Codex, the entry is the `[mcp_servers.editmamei]` table in `config.toml`, with a 60-second start timeout and a 600-second tool timeout added when they're missing. Only that table changes: comments, other servers and the per-tool approvals the app saves are kept as they are. See [clients.md](clients.md#chatgpt-desktop-app-and-codex) for using it in the app.

If a client isn't detected, that line is reported as "skipped" and doesn't abort the run.

The command also drops the Editmamei skill bundle (`editmamei-skill.zip`) into your Downloads folder and prints instructions for uploading it to claude.ai (Settings > Skills, then Add > Upload skill). The bundle is only for driving Editmamei from claude.ai; if you don't use claude.ai, ignore the file or pass `--skip-skill`.

Restart your AI client(s) after this completes. Config changes only take effect on a fresh boot.

### Options

- `--dev`: register the locally-built binary at the path you're invoking from instead of `npx -y editmamei`. Used for testing local changes.
- `--photoshop-path <path>`: bake an absolute path to your Photoshop binary into the MCP server entry as the `PHOTOSHOP_PATH` env var, across every detected client. Use when Photoshop is installed somewhere the auto-detector can't find (custom drive letter, side-by-side installs, beta tracks, etc.). Example:

  ```bash
  editmamei install --photoshop-path "D:\\Adobe\\Photoshop 2026\\Photoshop.exe"
  ```

  Equivalent to hand-editing `env: { "PHOTOSHOP_PATH": "..." }` into the `editmamei` entry of every config the install touches.

- `--skip-skill`: don't copy the claude.ai skill bundle to Downloads. For headless or CI installs where the upload step doesn't apply.

### Check your install state

```bash
npx -y editmamei status
```

Reports, per client, whether Editmamei is registered and what command would launch it. Run this when troubleshooting.

---

## Manual configuration

If `editmamei install` couldn't reach one of your clients (for example, because the `claude` binary isn't on your PATH, or you're using a different MCP-compatible client), register Editmamei by hand. For other MCP clients (VS Code, Codex, Gemini CLI, Zed, Cline and more), see [clients.md](clients.md), which lists the config location and format for each.

### Claude Desktop

Edit `claude_desktop_config.json`:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

Add an entry under `mcpServers`:

```json
{
  "mcpServers": {
    "editmamei": {
      "command": "npx",
      "args": ["-y", "editmamei", "serve"]
    }
  }
}
```

### Cursor

Edit `~/.cursor/mcp.json` (create if it doesn't exist):

```json
{
  "mcpServers": {
    "editmamei": {
      "command": "npx",
      "args": ["-y", "editmamei", "serve"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add --scope user editmamei -- npx -y editmamei
```

`--scope user` registers Editmamei for your whole account; without it the registration is scoped to the current project directory and silently disappears when Claude Code runs elsewhere.

---

## Photoshop preferences

Open Photoshop and confirm:

1. **Edit → Preferences → Scripting and Actions** (Windows) or **Photoshop → Settings → Scripting and Actions** (macOS): scripting is enabled
2. Have at least one document open (or be ready to ask the AI to create one)

The AI talks to whatever instance of Photoshop is currently running, so Photoshop must be open before you start a session.

### Optional: pin a specific Photoshop install

Editmamei auto-detects Photoshop. With several versions installed, it uses the newest one. To use a different one, set the `PHOTOSHOP_PATH` env var in your MCP client config:

```json
{
  "mcpServers": {
    "editmamei": {
      "command": "npx",
      "args": ["-y", "editmamei", "serve"],
      "env": {
        "PHOTOSHOP_PATH": "C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe"
      }
    }
  }
}
```

### Optional: raise script timeouts on a slow machine

Each tool has its own timeout budget of at least 30 seconds. If Photoshop is routinely slower than that on your machine — an older CPU, a heavily loaded system, a very large document — set `EDITMAMEI_SCRIPT_TIMEOUT_MS` in the same `env` block to scale every tool's budget up together, rather than each one failing early on your machine specifically. The value is milliseconds for what would otherwise be a 30-second budget; `"60000"` doubles every timeout, `"90000"` triples them. It's capped at 10x and ignored (with a warning in the server's logs) if it isn't a positive number.

---

## Verify

Restart your MCP client. Editmamei tools should appear in the available-tools list (in Claude Desktop, that's the slider icon at the bottom of the chat input).

Test with the ping:

> "Is Photoshop connected? What version?"

You should see your Photoshop version returned. If not, see [getting-started.md](getting-started.md) for troubleshooting.

---

## Upgrade

What you need to do depends on how Editmamei starts. The three paths behave differently, and two of
them look identical from the outside.

**`npx` (nothing to do).** If your client config runs `npx -y editmamei`, which is what every
example config above uses, `npx` fetches the latest published version each time it starts. Restart
your AI client and you're current. There is no command to run.

**Global npm install (you have to ask).** If you installed with `npm install -g editmamei`, you
stay on that version until you update it yourself:

```bash
npm install -g editmamei@latest
```

Restart your MCP client afterwards.

**Claude Desktop extension (replace the bundle).** The `.mcpb` is a frozen copy and never updates
on its own. Download the current
[`editmamei.mcpb`](https://github.com/editmamei/editmamei/releases/latest/download/editmamei.mcpb),
install it with the [same steps](#one-click-install-claude-desktop) to replace the installed one,
then restart Claude Desktop.

If you have Pro, check **Settings → Desktop app → Manage (next to Extensions) → Editmamei → Pro license key** afterwards and paste
your key back if the field came up empty. Your stored license keeps Pro working for a while even
when that field is blank, so a missing key doesn't show up until days later.

**Check what you're running.** Ask your assistant to run `status`. It reports the Editmamei
version alongside the connected editors.

Your session logs, license and any older saved template files at `~/.editmamei/` are preserved across every upgrade path.
Problems after an upgrade are covered in [troubleshooting.md](troubleshooting.md).

---

## Uninstall

```bash
npx -y editmamei uninstall
```

The `uninstall` subcommand removes Editmamei from your MCP client configs. If you also installed the package globally, `npm uninstall -g editmamei` removes it. Your per-user data at `~/.editmamei/` (session logs, license, any older saved template files) is left in place; delete it manually if you don't want it.

---

## GIMP

Editmamei can also drive GIMP, headless, as a second editor. Nothing extra to install on the
Editmamei side: if GIMP 3.2 is found in its usual install location, it
becomes available automatically alongside Photoshop the next time your AI client starts. If GIMP is
installed somewhere non-standard, point at it with the `EDITMAMEI_GIMP_PATH` env var or the
`gimp_path` setting; to use one editor only, pin `editor` to `photoshop`, `gimp` or `photocraft`. Full
requirements, detection locations, and troubleshooting: [docs/gimp.md](gimp.md).

---

## Editor-named packages

Two small npm packages start the same server with one editor's tools:

| Package                                                                              | Starts                   | Same as                                              |
| ------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------- |
| [`@editmamei/photoshop-mcp`](https://www.npmjs.com/package/@editmamei/photoshop-mcp) | the Photoshop tools only | `npx -y editmamei` with `EDITMAMEI_EDITOR=photoshop` |
| [`@editmamei/gimp-mcp`](https://www.npmjs.com/package/@editmamei/gimp-mcp)           | the GIMP tools only      | `npx -y editmamei` with `EDITMAMEI_EDITOR=gimp`      |

Use one in place of `editmamei` in any client config, for example `"args": ["-y", "@editmamei/photoshop-mcp"]`. Each is published with every release and depends on exactly that release of `editmamei`, so `npx` keeps it current the same way. A shorter tool list helps in clients that cap it. An `EDITMAMEI_EDITOR` you set in the server's `env` still wins.

---

## Pro

Pro is a downloaded **module**, not a separate install. Keep your Community setup as-is; when you activate a license, Editmamei fetches the signed Pro module and loads it alongside Community after a restart. Buy at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing), then activate with your license key: with an npm install, run `npx -y editmamei activate YOUR-KEY` and restart your client; with the Claude Desktop extension, paste your key into **Settings → Desktop app → Manage (next to Extensions) → Editmamei → Pro license key** and restart. The license re-validates roughly daily in the background; if a subscription lapses there's a seven-day grace window, then Editmamei keeps running as Community rather than locking you out. Full steps at [editmamei.com/desktop/activate](https://editmamei.com/desktop/activate). See [pro-features.md](pro-features.md) for what Pro adds and [roadmap.md](roadmap.md) for what's planned next.
