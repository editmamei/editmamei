<p align="center">
  <a href="https://editmamei.com"><img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/logo.webp" width="96" height="96" alt="Editmamei logo"></a>
</p>

<h1 align="center">Editmamei Engine</h1>

<p align="center">
  <strong>AI photo editing in Photoshop, GIMP and PhotoCraft.</strong>
</p>

<p align="center">
  Let AI do the parts of the edit you don't want to, and keep your favorite parts for yourself. It works in Photoshop, GIMP or PhotoCraft with real tools, layer by layer, so every step stays editable and the final touches are yours. Editmamei Engine is the MCP server that brings this to Claude, ChatGPT, Cursor and other MCP-compatible AI apps on your computer.
</p>

<p align="center">
  For photographers, retouchers and designers who want AI to speed up the workflow, not take it over.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/editmamei"><img src="https://img.shields.io/npm/v/editmamei.svg" alt="npm version"></a>
  <a href="https://github.com/editmamei/editmamei/actions/workflows/ci.yml"><img src="https://github.com/editmamei/editmamei/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE.md"><img src="https://img.shields.io/badge/License-FSL--1.1--MIT-blue.svg" alt="License: FSL-1.1-MIT"></a>
  <a href="docs/installation.md"><img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Platform: Windows, macOS, Linux"></a>
  <a href="https://glama.ai/mcp/servers/editmamei/editmamei"><img src="https://glama.ai/mcp/servers/editmamei/editmamei/badges/score.svg" alt="Glama score"></a>
  <a href="https://mcptoplist.com/server/io.github.editmamei%2Feditmamei-photoshop-mcp"><img src="https://mcptoplist.com/badge/io.github.editmamei%2Feditmamei-photoshop-mcp.svg" alt="MCP Toplist rank"></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="https://editmamei.com">Website</a> ·
  <a href="docs/getting-started.md">Docs</a> ·
  <a href="#editmamei-connect">Editmamei Connect</a> ·
  <a href="https://github.com/editmamei/editmamei/issues">Report a bug</a>
</p>

<p align="center">
  <a href="https://editmamei.com"><img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/batch-flip.webp" width="540" alt="Seventy-three travel photos graded in Photoshop from one sentence: the prompt, the grading calls three photos at a time, and the finished set."></a>
  <br>
  <sub>A real run: 73 travel photos graded in Photoshop from one sentence, with no generated pixels.</sub>
</p>

<p align="center">
  <sub>Independent project, not affiliated with or endorsed by Adobe Inc.</sub>
</p>

## What you can ask

Talk to your assistant the way you'd brief a retoucher. These are three real requests, each in a fresh chat, with the result each one got.

<table>
  <tr>
    <td width="38%">
      <em>"Replace the sky with one of Photoshop's sunset skies. Keep the waterfall, the cliffs and the spray exactly as they are, warm the foreground a little so the light matches the new sky, then check the horizon at full size for halos or leftover patches of the old sky and fix them before you call it done."</em>
      <br><br>
      <sub>About 8 minutes</sub>
    </td>
    <td width="62%"><img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/example-falls.webp" alt="A waterfall under a flat gray sky, and the same photo with a sunset sky. The waterfall and cliffs are kept."></td>
  </tr>
  <tr>
    <td>
      <em>"Give this beach photo a bright, airy summer-afternoon look. Lift the shadows on the sand so it reads clean and white, deepen the blue in the sky while keeping the clouds bright, and let the umbrella's colors pop without looking fake."</em>
      <br><br>
      <sub>About 6 minutes</sub>
    </td>
    <td><img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/example-beach.webp" alt="A beach with a rainbow umbrella, and the same photo with brighter sand, a deeper blue sky and stronger umbrella colors."></td>
  </tr>
  <tr>
    <td>
      <em>"Get this ready for three places: an Instagram post, an Instagram story with room at the top and bottom for text, and an 8x10 print for a frame. Keep the puppy's face and both ears in frame in all three."</em>
      <br><br>
      <sub>About 4 minutes</sub>
    </td>
    <td><img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/example-puppy.webp" alt="A puppy lying in autumn leaves, and three versions of the photo: an Instagram post, an Instagram story and an 8x10 print, each with the face and both ears in frame."></td>
  </tr>
</table>

Smaller requests work too, like _"Isolate the subject onto its own layer with a clean mask"_ or _"Export a 2048px web JPEG."_

Here's the waterfall edit in its session. Your AI app runs beside your editor, and the result arrives on layers you can open and change yourself.

<p align="center">
  <img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/session.webp" width="100%" alt="Claude Desktop next to Photoshop. The chat shows the sky replacement request and a report of what was checked. Photoshop shows the waterfall with its new sky, and the layers panel lists separate named layers with masks.">
</p>

## Install

**Claude Desktop, no terminal**

1. Download [`editmamei.mcpb`](https://github.com/editmamei/editmamei/releases/latest/download/editmamei.mcpb).
2. In Claude Desktop, go to **Settings → Desktop app → Manage** (next to Extensions) **→ Advanced settings → Install Extension…** and choose the downloaded file.
3. Restart Claude Desktop, then ask it: _"Is Photoshop connected?"_

This route doesn't need Node.js, because Claude Desktop ships its own runtime. The [install guide](docs/installation.md#one-click-install-claude-desktop) covers older versions of the app and updates.

**Cursor and VS Code, one click**

[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=editmamei&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImVkaXRtYW1laSJdfQ==)
[![Install in VS Code](https://img.shields.io/badge/Install%20in-VS%20Code-0098FF)](https://vscode.dev/redirect/mcp/install?name=editmamei&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22editmamei%22%5D%7D)

Each button opens the app, which asks before it adds Editmamei. Then ask it: _"Is Photoshop connected?"_

**ChatGPT, Claude Code, Cursor and Codex, one command**

```bash
npx -y editmamei install   # adds Editmamei to each of these apps it finds
npx -y editmamei status    # shows which AI apps it's registered with
```

Then restart your AI app and ask it: _"Is Photoshop connected?"_ In the ChatGPT desktop app, Editmamei's tools are in Work mode. In Claude Code alone, `claude mcp add --scope user editmamei -- npx -y editmamei` does the same.

**Editmamei Desktop (beta)**

`npx -y editmamei install` in a terminal first offers Editmamei Desktop: an app that sets the Engine up for your AI apps, keeps it updated, and has a chat of its own that works with the AI provider you choose. On a computer where the Engine isn't set up yet, Enter installs Desktop; where it already is, Enter keeps the Engine on its own. Desktop runs on Windows (x64), macOS, and Ubuntu, Debian or Fedora Linux. `--desktop` installs Desktop straight away and `--engine-only` skips it. Every download is checked against Editmamei's signing key before anything runs.

**Other MCP apps**

Add a server that runs `npx -y editmamei`. For one editor's tools only, run `npx -y @editmamei/photoshop-mcp` or `npx -y @editmamei/gimp-mcp` instead. [docs/clients.md](docs/clients.md) has the config for Windsurf, Gemini CLI, Zed and other apps.

**The Editmamei skill**, for AI apps that load skills, teaches the assess, plan, edit and check workflow:

```bash
npx skills add editmamei/editmamei
```

**Requirements**

| | |
| --- | --- |
| **Editor** | Adobe Photoshop 2026 or later on Windows 10/11 or macOS 13+ (earlier versions back to 2020 may also work); GIMP 3.2 on Windows, macOS, or Linux; or PhotoCraft on Windows, macOS, or Linux |
| **AI app** | Any app that can run a local MCP server |
| **Node.js** | 22+, for every route except the Claude Desktop extension |

**What to expect**

A first edit takes a while. The three requests above took 4 to 8 minutes, because your AI looks, plans, and checks at every step. The Engine ships no chat model of its own, so every edit spends your AI app's tokens, and [we measured what an edit costs](https://editmamei.com/blog/what-an-edit-costs).

If it works for you, a ⭐ helps other photographers find it.

## Editmamei Connect

Want to edit from a browser or your phone, or don't have Photoshop, GIMP or PhotoCraft on this computer? [Editmamei Connect](https://editmamei.com/connect) is the hosted version. Add it to Claude, ChatGPT, or another AI app as a connector, send a photo, and get it back edited. There's nothing to install, and it's free to start.

Connect is a separate product, and its source isn't in this repository. It edits on Editmamei's server instead of on your computer, so your photo is uploaded, and uploads are deleted after 24 hours.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/editmamei/editmamei/dev/docs/media/how-it-works.webp" width="100%" alt="Diagram. On your computer, your AI app sends tool calls over MCP to Editmamei, which runs each step in Photoshop 2026 through ExtendScript, in GIMP 3.2 through a headless Python-Fu process, or in PhotoCraft through its photocraft-cli tool, and returns results and previews. Editmamei also finds faces, objects and scenes on your computer, in Photoshop and PhotoCraft, and measures the photo with histograms and comparisons. The editor produces a layered file you can keep editing. Your request, tool results, and previews cross to the AI model in the cloud, which replies with the next step.">
</p>

Your AI app decides each step and calls Editmamei's tools. Editmamei carries the step out in your editor and reports back with structured results and, when your AI needs to look, a preview. Your AI reads those and decides what to do next. Editmamei also sends content-free usage telemetry and checks npm for updates; see [Privacy](#privacy).

- **Real edits.** Photoshop, GIMP or PhotoCraft does the pixel work itself. Editmamei generates nothing; when an edit uses an AI feature built into the editor, like Sky Replacement, that's the editor's own tool at work.
- **Reversible.** In Photoshop, adjustments land as adjustment layers and destructive pixel operations run on an automatic duplicate. In GIMP, adjustments stay live filters, and checkpoints (`history`) stand in for undo. In PhotoCraft, adjustments stay adjustment layers and effects stay Smart Filters.
- **Checked, not assumed.** Histograms, region comparisons, and selection previews let your AI measure its own work.
- **On-device vision.** In Photoshop and PhotoCraft, face, object, and scene detection run locally on bundled ONNX models, so your AI can target "the person on the left" without a cloud vision call. In GIMP, the same models find what a selection names.
- **Only finished tools ship.** A new tool stays out of the tool list until it works in every editor it names.

**58 tools, the same set for every editor:** 48 in Community and 10 in Pro. The full list is in [docs/tools.md](docs/tools.md). If you used the `ps_*` or `gimp_*` names from earlier versions, [docs/old-tool-names.md](docs/old-tool-names.md) maps each one to its tool.

### GIMP

When GIMP 3.2 is detected on your machine, the same tools can edit in it, for when you ask for GIMP or Photoshop isn't available. Edits happen in a background `gimp-console` process with no visible window, and you follow along through previews in the conversation. GIMP doesn't yet cover healing or cloning. Details and troubleshooting, including Linux, are in [docs/gimp.md](docs/gimp.md).

### PhotoCraft

PhotoCraft uses the same tools, with no setup: when PhotoCraft is installed, Editmamei finds it and loads it. Edits show up live in the PhotoCraft window when PhotoCraft allows AI agents, or run headless with previews in the conversation. Adjustments stay adjustment layers and effects stay Smart Filters. Optional settings and the differences from Photoshop are in [docs/photocraft.md](docs/photocraft.md).

## Free and Pro

| | Community (free) | Pro |
| --- | :---: | :---: |
| Documents, layers, masks, type, filters, and retouching, including removing a named object and text on an object | ✓ | ✓ |
| Non-destructive adjustments | ✓ | ✓ |
| AI Select Subject and Select Sky, and selecting a named object | ✓ | ✓ |
| On-device object and scene detection | ✓ | ✓ |
| Previews, histograms, and comparisons | ✓ | ✓ |
| GIMP editing | ✓ | ✓ |
| Camera Raw as a re-editable filter, and raw files developed before they open | ✓ | ✓ |
| Your recorded Photoshop Actions | ✓ | ✓ |
| Mindsets: edits planned the way a kind of photographer would work, including your own | | ✓ |
| Photo sets edited as one | | ✓ |
| A whole folder in one pass, in Photoshop, GIMP or PhotoCraft | | ✓ |
| Graphics, videos and sound | | ✓ |
| Mark up the photo, in AI apps that show interactive panels | | ✓ |
| Warp | | ✓ |
| Remote control in Editmamei Desktop: edit the photos on your computer from your phone | | ✓ |
| The scripting escape hatch | | ✓ |

Pro works in Photoshop, GIMP and PhotoCraft; warp and scripting are Photoshop and PhotoCraft only, Remote control also needs Windows or a Mac, and graphics, videos and sound need no editor. The split is detailed in [pro-features.md](docs/pro-features.md), and pricing is at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing).

This repository holds the Community source. Pro is a separately licensed module and its source is not published here. Community never imports it, so this tree builds and runs on its own.

## Privacy

The Engine runs on your computer and edits in your desktop editor. No image content or file paths are sent to Editmamei's servers.

| What | Where it goes | Setting |
| --- | --- | --- |
| Your photo file | Stays on your computer, apart from the previews below and any Adobe cloud selection | |
| Previews, 1024px on the long edge by default (your AI can ask for up to 8192px) | Your AI app's model provider, the same as dropping a photo into a chat | `privacy.send_previews_to_llm` (on) |
| Tool results, such as file paths, layer names, measurements, and metadata like GPS if your AI asks for it | Your AI app's model provider | |
| Content-free usage telemetry, with a random install ID | Editmamei | `telemetry.usage` (on) |
| Names of editing features and tool options used, from fixed lists (tool schemas and a [published list](docs/feature-names.md)), with no install ID | Editmamei | `telemetry.features` (on for new installs; off for an earlier install until it answers) |
| Sanitized error details | Editmamei, only if you opt in | `telemetry.diagnostics` (off) |
| Update check, with no identifiers | The npm registry | `update_check` (on) |
| The Desktop app's check for a new version of itself, with no install ID | Editmamei | In the app: Settings, then General (on for new installs; off for an earlier install until it answers) |

Change the named settings with `editmamei config set <setting> false` (or `true`). The Claude Desktop extension has its own switches for telemetry, feature names, diagnostics, and the update check. Pro also sends your license key and a per-device activation ID to a third-party licensing service, and to Editmamei's delivery service to check for module updates, plus a hashed device ID at activation. These have no setting. Photoshop's own Select Subject and Select Sky can use Adobe's cloud, depending on Photoshop's Image Processing preference.

Every field is documented in [privacy.md](docs/privacy.md), including [your rights, and the legal basis](docs/privacy.md#your-rights-and-the-legal-basis). npm releases are published from this repository with signed provenance, so you can check the package against this source.

## For developers

Editmamei Engine is a stdio MCP server. In any MCP client, add a server that runs `npx -y editmamei`. `@editmamei/photoshop-mcp` and `@editmamei/gimp-mcp` are launchers that set `EDITMAMEI_EDITOR` and depend on the same release; their source is in [wrappers/](wrappers/). The [MCP reference](docs/mcp-reference.md) covers client config, architecture, the MCP surface, settings and environment variables, and each network request the server makes.

The discovery chain is `status` (liveness, connected editors and open documents), then `tool_guide` (every tool by family, or one tool's fields and an example), then `tools/list` (the full schema-typed inventory). Tools return structured JSON beside a short text summary.

### Build from source

```bash
git clone https://github.com/editmamei/editmamei.git
cd editmamei
npm install
npm run build
npm test
```

You need Node.js 22+ and Go 1.21+. The build compiles the `editmamei-core` binary that generates Photoshop scripts; it needs Go 1.27, which Go fetches for you from 1.21 on. The build warns instead of failing when Go is missing, so you can still run the test suite. Set `EDITMAMEI_CORE_BIN` to a prebuilt binary if you would rather not install Go.

The test suite runs without Photoshop. It verifies the ExtendScript Editmamei generates, never that Photoshop accepted it, so live verification against a real Photoshop is a separate step.

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the CLA, the branch and pull-request flow, and what to include in a bug report.

## Documentation

| Guide | What's in it |
| --- | --- |
| [Installation](docs/installation.md) | Every install route, updates, and Photoshop detection |
| [Getting started](docs/getting-started.md) | Your first session and how to get good results |
| [AI apps](docs/clients.md) | Setup for each client, and known limits |
| [Tools](docs/tools.md) | Every tool, by family and edition |
| [GIMP](docs/gimp.md) | Requirements, coverage, and troubleshooting |
| [PhotoCraft](docs/photocraft.md) | How it's found, in its window or headless, its folders, and what it does differently |
| [Pro features](docs/pro-features.md) | What Pro adds, and how to activate it |
| [MCP reference](docs/mcp-reference.md) | Architecture, settings, and network requests |
| [FAQ](docs/faq.md) | Common questions |
| [Troubleshooting](docs/troubleshooting.md) | Fixes for common problems |
| [Roadmap](docs/roadmap.md) | What's planned |

**Found a bug or want a feature?** Use [the issue tracker](https://github.com/editmamei/editmamei/issues). If something's broken, ask your assistant to "report a problem" (or run `editmamei report`) to drop an anonymized diagnostic bundle in your Downloads folder, then attach it to the issue. For security issues, see [SECURITY.md](SECURITY.md) and don't file them publicly.

## License

Editmamei CE is [Fair Source](https://fair.io) software under the [Functional Source License, v1.1, MIT Future License](LICENSE.md) (FSL-1.1-MIT).

You can read, run, modify, and redistribute the code for almost anything: commercial photo editing, internal tools, education, research, security review. The one thing the license holds back, for two years per release, is offering the code to others in a commercial product or service that competes with Editmamei CE or Pro. If you redistribute the code, keep the license and copyright notices with it. Two years after each version ships, that version automatically becomes available under plain [MIT](LICENSE.md).

This section is a plain-English summary. The [LICENSE](LICENSE.md) file is the license; where they differ, the LICENSE file controls. Editmamei is not open source under the OSI definition, and we don't call it that. It is source-available, with the full CE stack developed in the open.

Editmamei Pro is a separate, commercially licensed module; its source is not published. Third-party dependencies keep their own licenses, listed in [NOTICES.md](NOTICES.md).
