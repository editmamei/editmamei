# Privacy & data handling

Editmamei is an MCP server that drives Adobe Photoshop, GIMP or PhotoCraft on your own machine. This page describes
exactly what it does with your data: what stays on your machine, what you control, how to
control it, and the precise shape of everything that leaves. It's about the npm package you
install (the `editmamei` MCP server), not about the
[editmamei.com](https://editmamei.com) website, which has its own
[privacy policy](https://editmamei.com/privacy).

The short version: your photos aren't uploaded to us, unless you choose
[Editmamei AI](#your-ai-assistant-is-a-cloud-service) as the AI in the Desktop app's chat. What
Editmamei sends to its own servers is otherwise content-free usage data, tied to a random install ID (documented field-for-field
below, and you can switch it off with one command). If you have Pro, your license key also goes
to a third-party licensing service, and to Editmamei's delivery endpoint on each startup (see
[Pro](#pro)). (When your AI assistant needs to see an edit, a preview goes to
that assistant, along with tool results; covered under "Your AI assistant is a cloud service" below.)

---

## What Editmamei never sends to us

There is one exception to this section: Editmamei AI, an AI you can choose in the Desktop app's
chat. Editmamei runs that service, so what the chat sends goes to Editmamei, as it would to any other
AI provider you choose. See [Your AI assistant is a cloud service](#your-ai-assistant-is-a-cloud-service).

Apart from that, there is one line Editmamei does not cross, on any setting or edition:

- **Your images.** No photos, previews, thumbnails, layer renders, or other pixel data are ever
  sent to Editmamei.
- **Your file paths.** Full paths are never sent to Editmamei. Tool results can show them to your
  AI assistant. Where a path is unavoidable in an opt-in
  diagnostic message, it's reduced to a bare filename first (see [Sanitization](#sanitization)).
- **Your metadata.** Camera info, GPS, and author fields are never sent to Editmamei. Your
  AI assistant can read them (for example when it requests a document's metadata).

**Names in error messages, only if you opt in.** Diagnostics are off by default. If you turn them
on, an error message is sent as Photoshop or Editmamei wrote it, after the cleanup in
[Sanitization](#sanitization). An error can name what it was about, such as a layer, group or
channel, or a value you gave a tool, and that name is sent as written. See
[Diagnostic event](#diagnostic-event-only-if-you-opt-in).

The previews your AI assistant looks at are a separate matter: that's your AI client talking
to its own cloud, not Editmamei, unless the AI you chose is Editmamei AI. See [Your AI assistant is a cloud service](#your-ai-assistant-is-a-cloud-service).

---

## Diagnostic reports (you generate, you share)

When something breaks, you, or your assistant, via the `report_problem` tool or the
`editmamei report` command, can generate a **diagnostic bundle**: a single
`editmamei-diagnostics-<id>.json` file saved to your **Downloads** folder. Editmamei never
uploads it. You review the file and attach it to a bug report yourself.

The bundle is sanitized to the same hard line as everything above:

- **No images**, and file paths reduced to basenames.
- It holds recent server log lines, your OS / Editmamei / Photoshop versions, your
  `install_id`, and a content-free summary of recent tool calls (name, success, duration, error
  class, never the arguments). The log lines include error messages, which can name a layer or
  repeat a value you passed a tool. If a Claude Desktop log is present, a redacted tail is included
  with every request and response **body** removed; only method names and timing are kept. If
  Editmamei Desktop moved an AI app's setup onto its own program, the bundle lists when and which
  app, never a path.

Because it's a local file, you can open it and see exactly what you're sharing before you send it.

---

## What you control

Every setting lives in a single plain-text file, `~/.editmamei/settings.json`, created on first
run. These are the keys:

| Key                            | Type           | Default                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------ | -------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `telemetry.usage`              | boolean        | `true` (on)                   | Content-free usage and reliability data. The opt-out tier. Also covers the events the Editmamei Desktop app sends about its own use; see [The Editmamei Desktop app](#the-editmamei-desktop-app).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `telemetry.features`           | boolean        | `true` (on) for a new install | The names of editing features and tool options used: values a tool's schema declares, and script operations from a [published list](feature-names.md), with no install ID. Only sent while `telemetry.usage` is on. On an install from before this setting existed, it is absent, which means off, until you answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `telemetry.diagnostics`        | boolean        | `false` (off)                 | Extra sanitized error detail for bug-hunting. The opt-in tier.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `telemetry.install_id`         | string         | random                        | A random ID, minted once, so installs can be counted without knowing who you are. It is not derived from anything about you, but it is stable, so it is still personal data and you have rights over it — see [Your rights, and the legal basis](#your-rights-and-the-legal-basis). **Read-only**: you can see it, but it isn't something you set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `privacy.send_previews_to_llm` | boolean        | `true`                        | A control over sending images to your AI assistant. When `false`, no tool returns image bytes to the model: previews from `preview`, `selection_preview`, `find_objects` and `read_scene` (annotated images), `compare` (before/after images; see [docs/gimp.md](gimp.md) for GIMP), and the small pictures of `list_folder` come back as text only, with dimensions, numbers and a note that the image was withheld. This includes an image inside another tool's result, such as the last step of `run_steps`. GIMP's `latest-preview.jpg`, written on your own disk, is unaffected.                                                                                                                                                                                                                                                                                                      |
| `update_check`                 | boolean        | `true` (on)                   | Check the public npm registry at startup for a newer version (see "Update check" below). The opt-out tier.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `offline`                      | boolean        | absent (off)                  | Offline mode. While it is on, `telemetry.usage`, `telemetry.features`, `telemetry.diagnostics` and `update_check` are off, and turning one of them on is refused until offline mode is off again. Turning it off leaves them off, to turn back on one by one. A Claude Desktop extension switch moved to on while it is on is overridden instead, and stays off until it is moved again. A value other than `false` reads as on. It also turns off the Editmamei Desktop app's own events and its [check for app updates at launch](#app-updates), which comes back by itself if it was on. An engine that is already running follows it from its next start. It also stops the downloads described under [Render helper](#render-helper-the-windows-runtime-download) and [Pro](#pro). Anything you set up yourself, such as an online AI model, Connect or a Pro license, still connects. |
| `editor`                       | string         | `"auto"`                      | Pin which editor(s) register at boot: `auto`, `photoshop`, `gimp`, or `photocraft`. The `EDITMAMEI_EDITOR` env var still wins if set. See [docs/gimp.md](gimp.md#pinning-the-editor).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `gimp_path`                    | string \| null | `null`                        | Pin a specific GIMP binary (an absolute path; `EDITMAMEI_GIMP_PATH=flatpak` is the way to use Flatpak). `null` = auto-detect (the `EDITMAMEI_GIMP_PATH` env var still wins if set). See [docs/gimp.md](gimp.md#pointing-at-a-custom-install).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `desktop_toggles`              | object         | absent                        | The Claude Desktop extension's toggle values at its last launch, so Editmamei can tell when one was changed. Written by Editmamei, and never sent anywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `consent`                      | object         | absent                        | Your answer to a question about a telemetry setting: the question's version, the answer, how it was given, and the day. Written by Editmamei.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `consent_dismissals`           | object         | absent                        | How many times a question was closed without an answer. Written by Editmamei, and never sent anywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`install_id` is a random value; it is **not** derived from your username, machine name, email,
or any other identifier.

If `settings.json` can't be read (for example, it was damaged or is no longer valid JSON),
Editmamei runs with usage data, previews sent to your AI assistant, scripts and Actions, Adobe
generative credits, and the update check all off until the file is fixed, and leaves the file as it is. A value for one
of those settings that isn't `true` or `false` (such as `"false"` in quotes) is read as off.

---

## How to control it

Three ways, all controlling the same settings in `~/.editmamei/settings.json`:

**Edit the file directly.** It's plain JSON and yours to inspect at any time:

```json
{
  "telemetry": {
    "usage": true,
    "diagnostics": false,
    "install_id": "…"
  },
  "privacy": {
    "send_previews_to_llm": true
  },
  "automation": {
    "allow_execute_script": true
  },
  "update_check": true,
  "ps_path": null,
  "editor": "auto",
  "gimp_path": null
}
```

`ps_path` is unused and has no effect. To point Editmamei at a specific Photoshop, set the `PHOTOSHOP_PATH` environment variable.

**Use the CLI.** The `editmamei config` command reads and writes the same file:

```bash
editmamei config list                          # print all current settings as JSON
editmamei config get telemetry.usage           # read one setting
editmamei config set telemetry.usage false     # turn usage telemetry off
editmamei config set telemetry.features false  # turn feature names off, keep usage telemetry
editmamei config set telemetry.diagnostics true  # opt in to diagnostic detail
editmamei config set offline true              # offline mode: everything above and the update check off
```

Boolean values accept `true`/`false`, `on`/`off`, `yes`/`no`, or `1`/`0`.

`automation.allow_execute_script` (default `true`): set to `false` to make every tool that runs code refuse: arbitrary scripts (`execute_script`) and recorded Actions (`actions` with `op=play`), since an Action can contain a script step.

**In Claude Desktop.** The one-click extension has no terminal, so the same switches appear in
the extension's own settings (Settings → Desktop app → Manage (next to Extensions) → Editmamei): **Share usage stats**
(opt-out), **Share feature names** (opt-out) and **Share error diagnostics** (opt-in). A change there is saved to the settings file
the next time Claude Desktop starts Editmamei. After that first start, a choice made in the file or
the CLI stays in place unless you change the toggle. On that first start, an off **Share usage
stats** toggle sets usage off in the file, and an on **Share error diagnostics** toggle sets
diagnostics on in the file. The other position of each toggle leaves the file as it is. A toggle
that is off keeps that switch off whenever Claude Desktop starts Editmamei, whatever the file says.
**Check for updates** works the same way as **Share usage stats**.

**Share feature names** shows as on before you have answered. On an install from before this
setting existed, it stays off until you answer the question below or move the toggle. Off at
Editmamei's first start, or moved either way later, counts as your answer.

**When a setting's scope changes.** If a change to this policy widens what a setting covers, existing
installs are asked about that change through their AI client's own prompt (MCP elicitation). The
request goes to your AI client rather than into a tool result, and your client decides how to show
it. If you decline, close it, or your client doesn't show it, the new data stays off and your other
settings don't change. A prompt you close or leave unanswered is shown at most 3 times. A new
install isn't asked, because this policy is available before you install. Anyone with
`telemetry.usage` off, or with the Claude Desktop toggle for that setting off, isn't asked.

**First-run notice.** The first time Editmamei creates the settings file, it prints this to its
log so the default is never a surprise:

> First run: Editmamei collects content-free usage telemetry (tool name, success,
> duration, bytes returned, version/edition/OS/PS-version, install channel, which AI client
> connected, Node/OS/architecture versions, and per-session counts like edits made and retries)
> to find what breaks. It also sends the names of editing features and tool options used, from fixed lists.
> It never sends image content, file paths, script text, or other free-form text. The only
> identifier is a random install ID. Opt out anytime: `editmamei config set telemetry.usage false`
> (or edit `~/.editmamei/settings.json`), or `editmamei config set telemetry.features false` for
> feature names alone. Opt in to sanitized diagnostics (error messages, which can name a layer or
> repeat a value you passed): `editmamei config set telemetry.diagnostics true`.

> **Note:** Editmamei reads most settings once at startup, so after changing one, restart your AI
> client. `privacy.send_previews_to_llm` and `automation.allow_execute_script` are read each time
> they're needed and take effect right away.

---

## Exactly what data leaves

When `telemetry.usage` is on, Editmamei sends a small, content-free subset of the local session
log. Each event is one JSON object. Below is every field that can ever be sent; there are no
hidden fields. Three values are recorded on arrival rather than sent: the country, time zone, and
serving datacenter that the network edge derives from the connection. See _Processing_ under
[Your rights, and the legal basis](#your-rights-and-the-legal-basis).

### Usage event: one per tool call (on by default)

```json
{
  "v": 2,
  "type": "usage",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "edition": "community",
  "platform": "win32",
  "ps_version": "27.8.0",
  "tool": "ps_add_adjustment_layer",
  "success": true,
  "error_class": null,
  "duration_ms": 612,
  "result_bytes": 842
}
```

| Field               | Meaning                                                                                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v`                 | Schema version (currently `2`).                                                                                                                                                                                                                                                                                                |
| `type`              | `"usage"`.                                                                                                                                                                                                                                                                                                                     |
| `install_id`        | Your random install ID.                                                                                                                                                                                                                                                                                                        |
| `ts_bucket`         | The **day** only (`YYYY-MM-DD`), never a precise timestamp.                                                                                                                                                                                                                                                                    |
| `editmamei_version` | Which Editmamei version you're on.                                                                                                                                                                                                                                                                                             |
| `edition`           | `community` or `pro`.                                                                                                                                                                                                                                                                                                          |
| `platform`          | Operating system only (`win32`, `darwin`, `linux`).                                                                                                                                                                                                                                                                            |
| `ps_version`        | Your Photoshop version (e.g. `27.8.0`), or `unknown`.                                                                                                                                                                                                                                                                          |
| `tool`              | The tool name that ran (e.g. `ps_add_adjustment_layer`). A Photoshop edit a tool makes by script alone, without running another tool, is sent as `ps_verb_script`.                                                                                                                                                             |
| `success`           | Whether the call succeeded.                                                                                                                                                                                                                                                                                                    |
| `error_class`       | On failure, a short error **category** (e.g. `wrong_layer_kind`), never a message or free text. `null` on success.                                                                                                                                                                                                             |
| `duration_ms`       | How long the call took, in milliseconds.                                                                                                                                                                                                                                                                                       |
| `result_bytes`      | The **size** of the tool's response, in bytes — never its content. `0` when the tool returned nothing, and omitted entirely if the size wasn't measured.                                                                                                                                                                       |
| `items`             | Sent only for `ps_batch` and `ps_sequence`: how many documents the call processed, up to 10,000. A count read from the tool's response, never its arguments, and nothing about which documents they were. Omitted when the call failed or processed none.                                                                      |
| `editor`            | Sent only for a tool whose name doesn't say which editor it works in (such as `add_adjustment`): `photoshop`, `gimp` or `photocraft`, the editor that ran the call. Omitted for every other tool, and when the call was refused before an editor was chosen.                                                                   |
| `via`               | Sent only for a call one tool made for another (such as the editor tools an `add_adjustment` call runs): the name of the tool your assistant called, or `other`. Lets each call your assistant made be counted once. Omitted for the calls your assistant made itself.                                                         |
| `fields`            | Sent only when a call was refused over its fields (error class `unsupported_field` or `bad_input`): the names of the fields at fault, up to 8, comma-separated (e.g. `radius_px,other`). A name is sent only when some Editmamei tool declares a field by that name; any other name is sent as `other`. Never a field's value. |

### Session start: once when Editmamei launches (on by default)

```json
{
  "v": 2,
  "type": "session_start",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "edition": "community",
  "platform": "win32",
  "ps_version": "unknown",
  "channel": "npx",
  "node_major": 22,
  "arch": "x64",
  "os_major": 11
}
```

Sent once when Editmamei starts, so an install can be counted even before you run anything. Same
content-free fields as above, with **no tool name, no counts, no free text**. `ps_version` is usually
`unknown` because Photoshop hasn't been queried yet at startup.

| Field         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `channel`     | Which install route you used: `npx`, `npm_global` (installed from the package registry into a global prefix), `npm_local` (installed as a dependency of another local project), `mcpb` (the one-click Claude Desktop extension), `plugin` (the Claude plugin), `desktop` (the engine that comes with the Editmamei Desktop app), `source` (running from a git checkout), or `unknown` (the entry path could not be read). One of those eight values; nothing else. |
| `node_major`  | The Node.js major version Editmamei is running under (e.g. `22`). Omitted if unknown.                                                                                                                                                                                                                                                                                                                                                                              |
| `arch`        | CPU architecture bucket: `x64`, `arm64`, or `other`. Always present — an unrecognized architecture sends `other`, never omitted.                                                                                                                                                                                                                                                                                                                                   |
| `os_major`    | Your OS's major version (e.g. `11` for Windows 11, `15` for macOS Sequoia). Omitted if unparseable.                                                                                                                                                                                                                                                                                                                                                                |
| `prev_exit`   | How Editmamei's previous run on this computer ended: `client_closed` (your AI client closed the connection), `signal` (it was asked to stop), `crash`, `exit`, or `unknown` (it was stopped without a chance to say, for example killed by its client). Sent with `prev_uptime`, and only when there was a previous run to report.                                                                                                                                 |
| `prev_uptime` | How long that previous run lasted, as a bucket: `lt_10s`, `lt_1m`, `lt_10m`, `lt_1h` or `gte_1h`. To report these two fields, each run keeps a small file of its start time, last-seen time and how it ended in `~/.editmamei/telemetry-runs/`. The next run reads it and then deletes it. With usage statistics off, Editmamei deletes these files when it next starts and keeps none from then on.                                                               |

### Client connected: once per session, when your AI client finishes connecting (on by default)

```json
{
  "v": 2,
  "type": "client_connected",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "edition": "community",
  "platform": "win32",
  "client": "claude_code",
  "client_major": 2,
  "cap_sampling": true,
  "cap_elicitation": false,
  "cap_roots": true
}
```

Sent once the MCP handshake with your AI client completes, so we can tell which clients people
actually connect Editmamei to (and prioritize testing against the popular ones). Content-free: the
client's self-reported name is mapped to a fixed list, never sent as free text, and its
version is reduced to a bare major number.

| Field                                            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client`                                         | Which AI client connected, one of: `claude_desktop`, `claude_code`, `cursor`, `windsurf`, `vscode`, `visual_studio`, `jetbrains`, `xcode_copilot`, `copilot_cli`, `codex`, `gemini_cli`, `cline`, `roo_code`, `kilo_code`, `continue`, `zed`, `goose`, `opencode`, `crush`, `amp`, `factory`, `amazon_q`, `kiro`, `antigravity`, `warp`, `lm_studio`, `cherry_studio`, `raycast`, `librechat`, `jan`, `lobehub`, `chatgpt`, `editmamei_desktop` (the chat inside the Editmamei Desktop app), or `other`. Never the raw client name string. |
| `client_major`                                   | The client's major version number, or `null` if it didn't report one or the version doesn't parse. Among the fields added after this event type shipped, it is the only one sent as `null` rather than omitted — a connected client with an unreadable version is still a known fact. (`error_class` is also sent as `null`, on a successful call.)                                                                                                                                                                                        |
| `cap_sampling` / `cap_elicitation` / `cap_roots` | Whether the client declared support for these MCP capabilities. Booleans only.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

If your AI client never completes the handshake, this event is never sent.

### Module status: once at startup, Pro installs only (on by default)

Sent once at startup **only if a Pro license is present on the machine** (a free Community install
never sends it). It reports whether your Pro module actually loaded, so a purchase that failed to
install its module is distinguishable from one that's working:

```json
{
  "v": 2,
  "type": "module_status",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "edition": "pro",
  "platform": "win32",
  "module": "pro",
  "outcome": "loaded",
  "module_version": "0.22.1",
  "abi": 2
}
```

| Field            | Meaning                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `module`         | Which add-on the status is about (`pro` today).                                                                                                                                                                                                        |
| `outcome`        | One of a fixed set: `loaded` (Pro is running), `absent` (entitled but the module isn't downloaded yet), `lapsed` (the license is no longer active), `skipped_corrupt` / `skipped_incompatible` (the module was present but couldn't be used this run). |
| `module_version` | The Pro module's version, or `null` if none is installed.                                                                                                                                                                                              |
| `abi`            | The module's internal compatibility number, or `null` if unknown.                                                                                                                                                                                      |

No image content, no paths, no tool arguments, just an enum outcome plus the module's own version numbers.

### Session summary: one per session (on by default)

```json
{
  "v": 2,
  "type": "session_summary",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "edition": "pro",
  "platform": "win32",
  "ps_version": "27.8.0",
  "tool_call_count": 47,
  "distinct_tools": 11,
  "any_failures": true,
  "duration_s": 913,
  "retry_count": 2,
  "ended_after_failure": false,
  "edits_ok": 31,
  "kept_work": 4,
  "behind_latest": false,
  "dropped_events": 0,
  "dropped_outbox": 0,
  "dropped_unsafe": 0,
  "usage_calls_sent": 47,
  "result_bytes": 1048576,
  "recipe_calls": 1,
  "module_update": "none",
  "action_sets": 2,
  "client": "claude_code",
  "channel": "npx"
}
```

`tool_call_count`, `distinct_tools`, and `any_failures` are simple totals for the session: how
many tool calls happened, how many distinct tools, whether anything failed. No per-call detail.

| Field                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `duration_s`          | Wall-clock from your first tool call to your last, in seconds (capped at 7 days).                                                                                                                                                                                                                                                                                                                              |
| `retry_count`         | How many calls repeated the immediately preceding tool + arguments — a rough "the AI had to try again" signal.                                                                                                                                                                                                                                                                                                 |
| `ended_after_failure` | Whether the session's very last recorded call failed.                                                                                                                                                                                                                                                                                                                                                          |
| `edits_ok`            | Successful calls to a tool that actually changes the open document.                                                                                                                                                                                                                                                                                                                                            |
| `kept_work`           | Successful calls to a tool that saves the result to disk (export, save).                                                                                                                                                                                                                                                                                                                                       |
| `behind_latest`       | Whether the boot-time update check found a newer published version. Present only when the check actually ran and resolved a verdict — `true` for a confirmed newer version, `false` for confirmed already current. Omitted when the check is off, disabled, still pending, or failed (offline, timeout, malformed response) — a failed check has no verdict to report, so it is never sent as a false `false`. |
| `dropped_events`      | Events this client had to drop in memory because too many piled up before they could be sent. Almost always `0`.                                                                                                                                                                                                                                                                                               |
| `dropped_outbox`      | Events dropped from the on-disk retry queue — because it hit its size limit, because a line in it was corrupt and could not be read back, or because writing to it failed. Almost always `0`.                                                                                                                                                                                                                  |
| `dropped_unsafe`      | Events this client refused to send because one of their own fields failed its content check. Should always be `0`; anything else is a bug worth reporting.                                                                                                                                                                                                                                                     |
| `usage_calls_sent`    | How many tool calls the client believes it successfully sent. A count, nothing about which calls they were — it exists so we can tell "you did less" apart from "we lost some of it", which we previously could not.                                                                                                                                                                                           |
| `result_bytes`        | The total **size** of the responses returned to your AI client this session, in bytes — never their content.                                                                                                                                                                                                                                                                                                   |
| `recipe_calls`        | How many successful calls used a batch, sequence, or Photoshop Action. A count only, never which one.                                                                                                                                                                                                                                                                                                          |
| `module_update`       | Whether the background Pro-module refresh installed something (`updated`), failed (`failed`), or did neither (`none`). Sent only for installs with a Pro license on file — a Community install never sends this field.                                                                                                                                                                                         |
| `action_sets`         | How many Photoshop Action Sets you have loaded, as a count only — never their names or content. It is omitted until a connection to Photoshop has reported it.                                                                                                                                                                                                                                                 |
| `client`              | Which AI client this session ran in: the same value as `client` in the client connected event, from the same fixed list. Omitted when no client finished connecting.                                                                                                                                                                                                                                           |
| `channel`             | Which install route this copy of Editmamei came from: the same value as `channel` in the session start event. Present on any summary this version writes normally; it can be missing from a summary rebuilt after the program was killed (see below).                                                                                                                                                          |

`dropped_events`, `dropped_outbox`, `dropped_unsafe`, and `usage_calls_sent` cover **this run
of the program**, not strictly this session: undelivered events are retried at the next
startup, so a run can report deliveries and drops belonging to an earlier session's backlog.
That also means a run which made no tool calls at all can still send a summary, with
`tool_call_count: 0`, if it had events to report as dropped. It carries no more about you
than any other summary.

`duration_s`, `ended_after_failure`, `behind_latest`, `module_update`, `action_sets`, and
`client` are each omitted (never sent as a false zero) when this session never learned
them. `retry_count`, `edits_ok`, `kept_work`, `dropped_events`, `dropped_outbox`, `dropped_unsafe`,
`usage_calls_sent`, `result_bytes`, and `recipe_calls` are present on any summary this version writes normally: `0` is a real
observation (no retries, no edits kept, nothing dropped), not an unknown. The one exception is
a summary reconstructed after the program was killed outright. It carries only the counters
that had been written to disk before the kill, so an older build's leftover state file can
produce a summary with some of them missing.

### Feature usage: how often a named feature was used (on by default for new installs)

Sent only while both `telemetry.usage` and `telemetry.features` are on. It has **no install ID**, and
no platform, Photoshop version or edition:

```json
{
  "v": 2,
  "type": "feature_usage",
  "ts_bucket": "2026-11-20",
  "editmamei_version": "1.9.7",
  "kind": "option",
  "tool": "ps_filter",
  "name": "type",
  "value": "gaussian_blur",
  "count": 4
}
```

| Field   | Meaning                                                                                                                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`  | `option`, `script_operation`, `script_capability` or `script_before`.                                                                                                                                     |
| `tool`  | The tool the name belongs to. For `script_before`, the tool called just before a script.                                                                                                                  |
| `name`  | `option`: the name of the tool's option. `script_operation` and `script_capability`: a name from the [published list](feature-names.md), or `unknown`. `script_before`: `success` or `failure`.           |
| `value` | `option`: the value, only if it exactly matches the fixed values that tool's schema declares, or `custom` for a mindset you made yourself. For `unknown`: `dom`, `action` or `dynamic`. Otherwise absent. |
| `count` | How many times that day, within one send.                                                                                                                                                                 |

An option with a free-form value, like a file path, layer name or text, is never recorded. One
exception is counted without its value: using a mindset you made yourself is recorded as
`mindset` with the value `custom`, never the mindset's name. A built-in mindset is recorded by its
id, like any other option the schema lists. For a
script, the names are read on your machine and compared with the [published list](feature-names.md).
A name on the list is sent. Any other name is sent as `unknown`, so it is a count and never the name.
The script itself is never sent or stored by this feature.

These events travel in the same request as your other usage events, and are stored apart from them
with nothing that links them back. Each stored row is a day and a version, so on a day with very
few users it could be matched to one install's activity.

### Consent result: when a question is answered or can't be asked (on by default)

Sent while `telemetry.usage` is on, whatever you answered, so that we can tell who was asked:

```json
{
  "v": 2,
  "type": "consent_result",
  "install_id": "9f3c…",
  "ts_bucket": "2026-11-20",
  "editmamei_version": "1.9.7",
  "edition": "community",
  "platform": "win32",
  "client": "claude_code",
  "question": "features",
  "question_version": 1,
  "result": "declined",
  "via": "elicitation"
}
```

| Field              | Meaning                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client`           | Your AI client, from the same fixed list as the client connected event.                                                                                      |
| `question`         | Which setting was asked about.                                                                                                                               |
| `question_version` | Which version of the question.                                                                                                                               |
| `result`           | `accepted`, `declined`, `dismissed`, `unsupported` (the client can't show a prompt), `timed_out`, `failed`, or `install_default` (a new install, not asked). |
| `via`              | How it was set: `elicitation`, `install`, `cli` or `desktop`.                                                                                                |

### Diagnostic event: only if you opt in

Sent **only** when you set `telemetry.diagnostics true`, and only when something fails:

```json
{
  "v": 2,
  "type": "diagnostic",
  "install_id": "9f3c…",
  "ts_bucket": "2026-06-15",
  "editmamei_version": "1.0.3",
  "platform": "win32",
  "ps_version": "27.8.0",
  "tool": "ps_apply_adjustment",
  "error_class": "am_descriptor_no_op",
  "error_message": "…sanitized; paths reduced to filenames…",
  "snippet": "applyShadowsHighlights",
  "stderr_tail": "…last lines of error output, sanitized…",
  "doc_depth": 16,
  "doc_mode": "cmyk",
  "ps_locale": "en_US"
}
```

This adds a sanitized error message, the name of the failing step (`snippet`), and a trimmed
tail of error output, enough to trace a bug without you mailing a log by hand. Still no image
content.

The message is the error's own text, so it can include a name from your document (a layer, group
or channel name) or a value you passed a tool, such as the name of a sky you asked for. Only file
paths and the name lists after `not found:` are cleaned out (see [Sanitization](#sanitization));
other names are sent as written. Leave diagnostics off if you'd rather not share them.

| Field       | Meaning                                                                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doc_depth` | The open document's bit depth at the last successful connection to Photoshop: `8`, `16`, or `32` — present only for a document at one of those three depths. Omitted if no document was open, or its depth is none of the three. |
| `doc_mode`  | The open document's color mode: `rgb`, `cmyk`, `lab`, `grayscale`, or `other`. Omitted if no document was open.                                                                                                                  |
| `ps_locale` | Photoshop's UI language/region (e.g. `en_US`), read from Photoshop itself. Omitted if it doesn't match a plain language-region token.                                                                                            |

### What is deliberately never in any event

- Free-form input: no prompts, script text, file paths, layer names, on-image text or numbers. The
  only argument values ever sent are fixed values a tool's schema declares, and names from the
  [published list](feature-names.md) read out of a script (see
  [Feature usage](#feature-usage-how-often-a-named-feature-was-used-on-by-default-for-new-installs)).
  The one other exception is an opt-in diagnostic message, which repeats a value when the error
  itself does (see above). Argument names are sent only in a refused call's `fields`, and only
  names an Editmamei tool's own schema declares.
- Any image, preview, thumbnail, or document content.
- Full file paths.
- A precise timestamp (day-granularity only).
- A session ID or anything that links events back to a specific editing session beyond the
  install ID.

---

## Sanitization

Before any diagnostic string leaves, it runs through a fixed cleanup pass:

1. Home directory redacted (`C:\Users\you\…` → `~\…`).
2. Absolute paths collapsed to their final filename (`C:\photos\client\shot.psd` → `shot.psd`).
3. Name-miss detail redacted: everything after a `not found:` marker (the name that was
   asked for and any list of the layer/group/channel names that exist) becomes
   `[redacted]`, and the full message stays in the local session log on your machine only.
   Names an error quotes in any other form (for example "Cannot fill a fully locked layer:
   Background") are not redacted.
4. Backslashes normalized to forward slashes; leading separators stripped.
5. Length capped (error message 2000 chars, step name 128, error-output tail 4000).

As a final backstop, any event that still looks like it contains an absolute path is **dropped
entirely** rather than sent.

---

## Where it goes

Usage and diagnostic events are sent to Editmamei's **own** telemetry endpoint (not a
third-party analytics company), where they're aggregated by day. Sending is batched and
best-effort: it happens in the background, times out quickly, and never blocks your editing.
Events that fail to send (offline, a network hiccup, the endpoint unreachable) are held in a
small, bounded local queue and retried at the next launch; they are never queued indefinitely.

Per-install daily counts derived from Category A events (calls, failures, edits, exports, and
the like) are kept against your install ID for **24 months from the day they cover**, then
deleted automatically by a nightly job. The install record itself (first and last seen, versions,
channel, and the country, time zone, and serving datacenter that the network edge derives from
the connection) is kept until **24 months after the install was last seen**. Long enough to see
how usage changes over the life of an install, and no longer.
Opt-in diagnostic rows (Category B, the sanitized error detail) are deleted after **90 days**.
The day-by-day totals that carry no install ID at all (how many times a tool ran across
everyone, and whether it worked) are not tied to you and are not on that clock.

---

## Update check

When `update_check` is on (the default), Editmamei makes **one** request at startup to the
**public npm registry** (`registry.npmjs.org`) to ask what the latest published version is, and,
if you're behind, tells you so the next time you check the connection. This is the one request
that goes to npm rather than Editmamei's own endpoint; it's an ordinary registry lookup, the same
public data `npm` itself reads.

- It sends **no usage data and no identifiers**: it's a plain "what's the latest version?" GET. No
  images, file paths, install ID, or personal data are involved.
- It's best-effort: it times out quickly, never retries, and never blocks startup. Offline → it's
  silently skipped.
- When a newer version is available, the notice may also mention which tools failed in your
  **previous session**, read from the local session log described above. That read stays on this
  machine. It changes what the notice _says_, not what is sent anywhere.
- Turn it off with `update_check false` (CLI or settings file), or the **Check for updates** toggle
  in the Claude Desktop extension settings.

---

## Render helper: the Windows runtime download

Pro's graphics, video and sound are drawn by a small render helper that ships with Editmamei. On Windows it needs Microsoft's WebView2 Runtime. When that runtime is missing, Editmamei can install it. This happens only when:

- you run `editmamei repair` or `editmamei activate`, or
- a graphics, video or sound tool first needs the helper in a session, once per run of the server.

Each time, Editmamei downloads Microsoft's installer from `go.microsoft.com` (which redirects to Microsoft's download servers). It refuses the file unless the final address is on `microsoft.com`, then checks that the file carries a valid Microsoft signature before it runs it silently. Nothing is downloaded when the runtime is already installed, on macOS and Linux, or while offline mode is on (it then tells you where to get the runtime yourself). `npx editmamei status` only checks, and never installs. The request carries no data about you or your photos. On Linux, Editmamei downloads nothing for the helper. It prints the commands you would run to install what is missing.

---

## Local session logs

Separately from telemetry, Editmamei keeps a richer local log of each session at
`~/.editmamei/sessions/<session-id>.ndjson`. This is used for debugging. It **stays on your disk**; it is not transmitted, and telemetry
is only the small subset described above (content-free, plus opt-in diagnostics), never this
file. There's no automatic
cleanup; delete the files whenever you like.

---

## Your AI assistant is a cloud service

The AI assistant you drive Editmamei with (Claude Desktop, Cursor, and the like) is a cloud
service governed by its own privacy policy. When you ask it to look at an image (for example,
the visual-verification preview), Editmamei hands a preview JPEG to **that AI provider** on
your behalf, exactly as if you'd dropped the file into a chat with it. Previews are 1024 pixels on
the long edge by default, and your AI assistant can ask for up to 8192, so a smaller photo can go at
full size. Tool results go to the same provider, and they can include file paths, layer names,
measurements, and document metadata. When it looks for a photo in a folder you name, they also
include the date, camera, stars, title and keywords of the photos there. A photo's GPS position and
place fields are not included. A title or keyword is passed on, shortened, even when it names a place.
That's a property of using a cloud AI, and a function of which assistant you choose, not a hop
Editmamei adds.

**Editmamei AI.** One exception: if you choose Editmamei AI in the Desktop app, Editmamei runs that
AI service, and your Editmamei account's credits pay for it. The
[privacy policy](https://editmamei.com/privacy#ai) says what it receives and keeps.

---

## Pro

Pro licensing is content-free. Activation sends your license key and a hashed device identifier
(a salted SHA-256 of hostname, username, platform and architecture, so no raw values; Pro covers
two devices per license) to the licensing service, a third-party licensing provider, which assigns
an activation ID to that device. About once a day, revalidation sends the license key and activation
ID (plus the store's organization ID) to the same service, without the hashed device identifier.
Neither request carries document, image, or path data.

If you sign in to your Editmamei account in the Desktop app, the app also asks that account whether
you have Pro. The [privacy policy](https://editmamei.com/privacy) says what is sent.

Two Pro tools download files the first time they need them, and not while [offline mode](#what-you-control) is on:

- **Fonts.** Pro's graphics download each pinned Google Font the first time a page names it, from `raw.githubusercontent.com` (the `google/fonts` repository, at a fixed commit).
- **Recorded instruments.** `make_sound` downloads recorded-instrument files the first time one is used, from `downloads.editmamei.com/instruments/`.

Nothing about you or your photos is sent in either request.

On every Pro startup, Editmamei also asks its own delivery endpoint whether a newer Pro module
exists, and downloads the signed, encrypted module if so. That request carries your license key and
activation ID (in request headers) and a fixed user-agent string that is the same for every install, and no document
data. It is not governed by the `update_check` setting. Your photos stay on your machine, exactly as
with the rest of Editmamei.

---

## The Editmamei Desktop app

Editmamei Desktop is a separate app that bundles the engine and adds its own screens and chat. The
app sends a few usage events of its own, **in addition to** the ones above. They start when you
install the app, they fall under **Usage statistics** (`telemetry.usage`), and turning that setting
off, or turning on offline mode (`offline`), stops them: Settings, then General, in the app, or the command above. They come only from the
app, so an install that uses the engine without the app never sends them. They use the same random
install ID as the engine's events.

**Why this is not a change of scope.** The rule under "When a setting's scope changes" asks existing
installs before a setting widens. These events are new with this version of the app, and they start
only once the app that sends them is installed, which happens after this section describes them. They
come only from the app, never from the engine on its own. That is the same reason a new install isn't
asked. They are covered by Usage statistics, and Usage statistics turns them off.

The app is the only thing that sends them, directly from the app, and only while the setting is on:
it reads `~/.editmamei/settings.json` before it records anything and before every send. With the
setting off it records nothing and deletes anything it had queued. Without an install ID (the
engine creates it) it sends nothing. Development builds of the app send nothing.

Every value below is a number, a yes or no, or a word from a fixed list. The one open-ended value,
a model's name, follows the rule further down.

### App start: once per launch

Sent once the editing engine's start has an outcome (it worked, failed, or took too long).

```json
{
  "v": 2,
  "type": "app_start",
  "install_id": "9f3c…",
  "ts_bucket": "2026-12-02",
  "app_version": "0.10.0",
  "platform": "win32",
  "arch": "x64",
  "engine": "ready",
  "engine_time": "lt5s",
  "update": "none",
  "photoshop": true,
  "gimp": false,
  "first_run": false,
  "models_anthropic": 1,
  "models_openai": 0,
  "models_gemini": 0,
  "models_openrouter": 0,
  "models_ollama": 1,
  "models_other": 0,
  "chat_kind": "ollama",
  "app_claude_desktop": true,
  "app_claude_code": false,
  "app_cursor": false,
  "app_codex": false,
  "license": false,
  "approvals": "all"
}
```

| Field                                                                                                      | Meaning                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`, `type`, `install_id`, `ts_bucket`                                                                     | As above: schema version `2`, `"app_start"`, your random install ID, and the **day** only.                                                                                                                                                                    |
| `app_version`                                                                                              | The app's own version.                                                                                                                                                                                                                                        |
| `platform`, `arch`                                                                                         | Operating system (`win32`, `darwin`, `linux`) and CPU bucket (`x64`, `arm64`, `other`).                                                                                                                                                                       |
| `engine`                                                                                                   | How the engine's start ended: `ready`, `failed` or `timed_out`.                                                                                                                                                                                               |
| `engine_time`                                                                                              | Only when `engine` is `ready`: how long the start took, as a bucket (`lt2s`, `lt5s`, `lt15s`, `lt60s`, `gte60s`).                                                                                                                                             |
| `update`                                                                                                   | Since the last launch: `none`, `installed` (the app was updated) or `failed` (an update did not install).                                                                                                                                                     |
| `photoshop`, `gimp`                                                                                        | Whether the app found each editor on this computer.                                                                                                                                                                                                           |
| `first_run`                                                                                                | Whether this is the first launch.                                                                                                                                                                                                                             |
| `models_anthropic`, `models_openai`, `models_gemini`, `models_openrouter`, `models_ollama`, `models_other` | How many AI models you have added in the app for each provider kind, 0 to 50. A saved provider counts under `openai`, `gemini` or `openrouter` only when its address is that provider's own; any other provider counts as `other`. The address is never sent. |
| `chat_kind`                                                                                                | The provider kind the chat is set to, one of those six, or `none`.                                                                                                                                                                                            |
| `app_claude_desktop`, `app_claude_code`, `app_cursor`, `app_codex`                                         | Whether each AI app has been switched to use the app's engine.                                                                                                                                                                                                |
| `license`                                                                                                  | Whether a Pro license key has been entered. Never the key.                                                                                                                                                                                                    |
| `approvals`                                                                                                | The chat's approval setting: `all` or `risky`.                                                                                                                                                                                                                |

The same launch also adds one count each for `engine`, `engine_time` and `update` to the daily
counts described under "App counts", with no install ID.

### App session: when the app closes, or at midnight for an app left open

```json
{
  "v": 2,
  "type": "app_session",
  "install_id": "9f3c…",
  "ts_bucket": "2026-12-02",
  "app_version": "0.10.0",
  "platform": "win32",
  "open_s": 1840,
  "screen_home": 1,
  "screen_chat": 2,
  "screen_mindsets": 0,
  "screen_connect": 0,
  "screen_settings": 1,
  "chat_runs": 3,
  "chat_steps": 14,
  "chat_tool_calls": 9,
  "runs_plan": 1,
  "runs_edit": 2,
  "go_ahead": 1,
  "end_done": 2,
  "end_user_stopped": 1,
  "end_step_limit": 0,
  "end_stuck": 0,
  "end_error": 0,
  "provider_errors": 0,
  "panels_shown": 1,
  "engine_exits": 0
}
```

| Field                                                                                | Meaning                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`, `type`, `install_id`, `ts_bucket`, `app_version`, `platform`                    | As above.                                                                                                                                                           |
| `open_s`                                                                             | Seconds the app was open, up to a day. A session that crosses midnight is closed and a new one starts.                                                              |
| `screen_home`, `screen_chat`, `screen_mindsets`, `screen_connect`, `screen_settings` | How many times Home, Chat, Mindsets, Cloud photos and Settings were opened. Nothing about what was on them.                                                         |
| `chat_runs`                                                                          | How many times you sent something to the chat.                                                                                                                      |
| `chat_steps`, `chat_tool_calls`                                                      | How many model replies and editing-tool calls those runs made. A count, never which tools or with what.                                                             |
| `runs_plan`, `runs_edit`                                                             | Runs in Plan mode and in Edit mode.                                                                                                                                 |
| `go_ahead`                                                                           | Times you pressed "Go ahead" after a plan.                                                                                                                          |
| `end_done`, `end_user_stopped`, `end_step_limit`, `end_stuck`, `end_error`           | How runs ended: the assistant answered, you stopped it, it reached its step limit, it asked for the same step three times in a row, or the model returned an error. |
| `provider_errors`                                                                    | How many model errors there were (the kinds are under "App counts").                                                                                                |
| `panels_shown`                                                                       | How many editing panels the chat showed.                                                                                                                            |
| `engine_exits`                                                                       | Times the engine stopped while the app was open.                                                                                                                    |

Each is a whole number from 0 to 100,000. The counters are saved to a small file on your computer
as they change, so an app that is force-quit or crashes sends them at its next launch.

### App uninstall: once, from the Windows uninstaller

```json
{
  "v": 2,
  "type": "app_uninstall",
  "install_id": "9f3c…",
  "ts_bucket": "2026-12-02",
  "app_version": "0.10.0",
  "platform": "win32"
}
```

Only the fields above, nothing else. The Windows uninstaller starts the app for a moment to send it,
with a three-second limit, after it has restored your AI apps' earlier setup. It is sent only when
Usage statistics are on, only on a real uninstall (not an update), and if it can't be sent, the
uninstall carries on as normal.

### App counts: per model and per error kind (no install ID)

```json
{
  "v": 2,
  "type": "app_count",
  "ts_bucket": "2026-12-02",
  "app_version": "0.10.0",
  "platform": "win32",
  "dim": "model_runs",
  "kind": "ollama",
  "key": "qwen3-vl:4b-instruct",
  "count": 2
}
```

This event carries **no install ID**, like the feature names above.

| Field   | Meaning                                                                                                                                                                                               |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dim`   | What is counted: `model_runs`, `model_steps`, `model_errors`, `model_added` (a model that was set up, once per launch), `chat_model` (the model the chat was set to at launch), or `provider_error`.  |
| `kind`  | The provider kind: `anthropic`, `openai`, `gemini`, `openrouter`, `ollama` or `other`.                                                                                                                |
| `key`   | For the model counts, the model's name under the rule below, or `custom`. For `provider_error`, the class of error: `auth`, `rate_limit`, `network`, `refused` or `other`. Never the error's message. |
| `count` | How many, 1 to 1,000 per event.                                                                                                                                                                       |

The engine, engine time and update outcomes from "App start" are stored with the same fields:
`dim` is `engine`, `engine_time` or `update`, `kind` is empty, and `key` is the value.

### Which model names are sent

A model's name is something you typed or picked, so it is treated as text that might be yours.

- **Anthropic, OpenAI, Gemini and OpenRouter:** the provider's own model id, sent only when it is
  lowercase letters, digits and `. _ : / -`, starts with a letter or digit, and is at most 80
  characters (for example `claude-sonnet-5-5`). It must also start the way that provider's own ids
  do: `claude-` for Anthropic; `gpt-`, `chatgpt-`, `o1`, `o3`, `o4` or `codex-` for OpenAI; `gemini-`
  or `gemma-` for Gemini. Only OpenRouter's ids may contain a colon (such as `:free`); for the others a colon means a model
  tuned and named by its owner, so it is not sent. Anything that does not fit is sent as `custom`.
- **Ollama and other providers:** the name is sent only when it is a public model family followed by
  an optional version and fixed words, for example `llama3.2:3b`, `qwen3-vl:4b-instruct` or
  `mixtral:8x7b-instruct-q4_k_m`. The families are llama, qwen, gemma, mistral, mixtral, deepseek,
  phi, granite, codellama, llava, minicpm, olmo, smollm, gpt-oss, nemotron, falcon, starcoder, glm,
  magistral, devstral, ministral, pixtral, command-r, hermes, dolphin and tinyllama. The version is
  up to three numbers joined by dots, such as `3`, `3.2` or `2.5.1`, with the first at most three
  digits and the others at most two. After that, only these words may follow, each after a hyphen
  and none used twice: instruct, it, chat, vl, vision, coder, code, text, base, mini, small, medium,
  large, nemo, r1, distill, math, moe, thinking. The part after a colon is `latest`, or a size such as
  `4b`, `0.5b`, `8x7b` or `270m` (each number at most four digits with no leading zero, and at most
  two digits before an `x`), optionally followed by those same
  words, one quantization such as `q4_k_m`, `fp16` or `bf16`, one active size such as `a3b`, and at
  most one release number written as a year and month, like `2507` for July 2025. A model you named
  yourself, a model from someone's own repository, or anything with other words or extra numbers in
  it is sent as `custom`, and its name never leaves your computer.

### What the app never sends

The app's own events never carry any of this. The chat is separate: what you write there and the photos
in it go to the AI you chose, which is Editmamei's own service if you chose Editmamei AI.

- What you type or what the assistant says: no chat text, prompts or replies.
- Your API keys, or the addresses of the providers you add.
- File names, file paths or folder names.
- Anything from a photo: no image, preview, layer name or edit setting.
- A custom mindset's name or text.
- A model name outside the rule above.
- A precise timestamp: days only.

### Where it is stored, and for how long

The app keeps its counters and any events it has not yet sent in `~/.editmamei/desktop-telemetry.json`
on your computer. Sending is batched and best-effort: the app sends at launch, once the engine's
start has an outcome, and when it closes (with a two-second limit). An event that can't be sent
stays in that file, bounded, until the next launch; a batch the server refuses outright is discarded. Turning Usage statistics off deletes the file.

On the server, app start, session and uninstall events are kept per install: the per-install record
(first and last launch, app versions, host facts, the latest set-up snapshot) is deleted 24 months
after the app was last launched, and the per-day counters 24 months after the day they cover, by
the same nightly job as the engine's per-install counts. App counts carry no install ID and are kept
24 months, like the feature names above. As with those, a daily row can on a quiet day be matched to
one install's activity, so they are described as having no ID, never as anonymous. Your rights to
access and erasure, below, cover the per-install rows too.

### App updates

The app can check for a new version of itself when it opens. The check is on for a new install. If
you already had the app, it asks you first, and the check stays off until you say yes. A yes also
checks right away. Change it in Settings, then General, under **Check for app updates at launch**.
App versions without that setting check only when you press **Check for updates** in Settings, and
that button works with the setting off too.

- The app asks `downloads.editmamei.com` for the latest version. The request carries no install ID
  and no usage data.
- Nothing installs until you choose to. The update is then downloaded from the same place, and
  checked against Editmamei's signature before it installs.
- At launch, a check that fails says nothing and is not repeated until the next launch.
- Offline mode, or a settings file that can't be read, turns the check at launch off. A copy
  installed with Nix never checks, because Nix updates it.
- Your answer is kept in `update-check.json`, in the app's own settings folder on your computer. It
  is separate from the engine's `update_check` setting, described under [Update check](#update-check).

### Problem reports

**Report a problem**, on the app's sidebar and Home screen, sends a report only when you press
**Send**. It is not covered by the usage settings above, because nothing is sent unless you ask. In
offline mode the app does not send it at all: it offers only to save the report to a file, which
stays on your computer until you share it.

A report carries:

- What you wrote, and which of four kinds of problem you picked.
- The app's version, your operating system and processor type (such as `win32` and `x64`), and an
  ID. While **Usage statistics** (`telemetry.usage`) is on, that is the install ID, the same one
  usage data carries. While it is off, or offline mode is on, or there is no install ID yet, it is a
  random ID made for that run of the app and stored nowhere, so the report, and any email address in
  it, can't be matched to usage data. The engine's own copy of the install ID is taken out of the
  diagnostics either way.
- **Diagnostics**, on by default and yours to turn off: the app's state as its Home and Settings
  screens show it, including your Photoshop version, your plan and whether a license key is active
  (never the key itself), your main settings, and which AI provider and model the chat uses. They
  also have the app's recent log and errors, whether Photoshop and GIMP were found, which AI apps
  were found and set up, and the engine's own diagnostic bundle described under
  [Diagnostic reports](#diagnostic-reports-you-generate-you-share). **See exactly what's sent**
  shows the full text before you send it.
- **A picture of the app window**, only if you turn it on. It is off every time the dialog opens.
  It is taken inside the app, of the app window only, and may show your photo or your chat; the
  dialog shows it to you before you send.
- **Your email address**, only if you type one, so we can reply.

Before anything leaves, the app removes API keys (Anthropic, OpenAI, OpenRouter, Google Gemini,
Editmamei), license keys, sign-in tokens and long runs of encoded data from what you wrote and from
the diagnostics, and shortens file paths to the file name. A key in a form it does not recognize can
still get through, so read the preview if you have pasted something unusual.

Reports go to a server of their own at `reports.editmamei.com`, run on Cloudflare, separate from the
usage data. It uses your network address only to limit how often, and how much, can be sent, and
does not store it, or any other request header. To count how much one address has sent in a day, it
keeps a one-way fingerprint of the address made with a secret key that changes every day, never the
address itself, and deletes those counts the next day. Only the Editmamei team can read reports.
Each one, with its picture and email address, is deleted 90 days after it arrives. After sending,
the app shows the report's ID (like `R-7F3K2Q`). To have a report deleted sooner, email
[support@editmamei.com](mailto:support@editmamei.com) with that ID.

---

## Your rights, and the legal basis

Who is responsible for this data, the basis for collecting each kind, how long it is kept, and
what you can require us to do. This applies to everyone, not only to people in the EU or UK.

**Controller.** EMBD Artifacts LLC, doing business as Editmamei. Contact:
[editmamei.com/contact](https://editmamei.com/contact).

**The install ID.** A random value generated on your machine. It is not derived from your name,
account, email, hardware, or anything else about you, and on its own it identifies nobody. It is
stable across sessions, and stable identifiers can be correlated with other information, so data
protection law classifies it as _pseudonymous_ rather than anonymous: personal data, and subject
to the rights below.

**Lawful basis.**

- **Usage and reliability data, and feature names** (on by default): legitimate interests:
  identifying defects, and establishing which features are used and on which Photoshop versions.
  You have the right to object, and the settings are the mechanism.
- **Diagnostic detail** (off by default): consent, given by enabling it and withdrawn by
  disabling it.

Usage and diagnostics are independent. Disabling usage telemetry stops that stream entirely,
including feature names and anything already queued on disk; it does not disable diagnostics.
Disabling `telemetry.features` stops feature names alone, including any queued on disk.

```sh
editmamei config set telemetry.usage false
editmamei config set telemetry.features false
editmamei config set telemetry.diagnostics false
```

**Retention.** Per-install daily counts: 24 months from the day they cover. The install record:
24 months after the install was last seen, and your latest answer to a consent question goes with
it. Opt-in diagnostic records: 90 days. Daily feature names and consent counts carry no install ID:
24 months. All deleted automatically. Other aggregate daily totals carry no install ID and are not
subject to these windows.

**Your rights.** Access, rectification, erasure, and objection. Your install ID is the reference
for all of them:

```sh
editmamei config get telemetry.install_id
```

Send it via [the contact page](https://editmamei.com/contact) with your request. Two limits apply:

- Erasure removes the stored records. It does not stop collection, because the same ID remains in
  your settings file. Disable telemetry first if you want both.
- Aggregate daily totals were summed on arrival with no ID attached, and cannot be recalculated to
  exclude a single install.

Without an install ID we cannot locate your records. No email address, account, or IP address is
stored alongside it.

**Processing.** Editmamei's own infrastructure, on Cloudflare and on equipment we operate. No
third-party analytics processor. Telemetry is not sold, shared, or used for advertising. Your IP
address reaches that infrastructure with the request, as it does with any web request. It is used
to rate-limit abuse and is not written to the telemetry store. Three values the network edge derives from the connection
are recorded with your install ID: country, time zone, and the datacenter that served the request.

---

## Questions & disclosures

- Full website privacy policy: [editmamei.com/privacy](https://editmamei.com/privacy)
- Security disclosures: [SECURITY.md](../SECURITY.md)
- Anything else: [open an issue](https://github.com/editmamei/editmamei/issues) or
  [get in touch](https://editmamei.com/contact).
