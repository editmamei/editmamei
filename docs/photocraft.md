# PhotoCraft

Editmamei drives PhotoCraft with the same tools it uses for Photoshop and GIMP. A document id such as `pc:1` says a call is for PhotoCraft. Edits stay editable: adjustments are adjustment layers, effects are Smart Filters, and masks are real layer masks you can open and change in PhotoCraft.

Editmamei talks to PhotoCraft through PhotoCraft's own command line tool, `photocraft-cli`, which comes with PhotoCraft. It runs beside Photoshop and GIMP, not instead of them.

---

## Setup

None. When PhotoCraft is installed, Editmamei finds `photocraft-cli` when it starts and loads PhotoCraft with the other editors, unless the [`editor` setting](gimp.md#pinning-the-editor) names Photoshop or GIMP only. `status` says whether PhotoCraft is connected and which version it is.

Editmamei looks in PhotoCraft's usual install places:

- **Windows:** `ArtCraft\PhotoCraft` under your user programs folder or Program Files.
- **macOS:** `PhotoCraft.app` in `/Applications` or `~/Applications`. PhotoCraft Nightly for macOS comes without `photocraft-cli`, so Editmamei needs the regular PhotoCraft.
- **Linux:** `photocraft-cli` on your PATH (the `.deb` and `.rpm` packages put it there), or a PhotoCraft AppImage in `~/Applications`, `~/AppImages` or `~/.local/bin`. When a folder holds several AppImages, Editmamei runs the highest version built for your processor, from the first of those folders that has one.

Installed somewhere else? Set `EDITMAMEI_PHOTOCRAFT_CLI` to the full path of `photocraft-cli` or of the AppImage (see [the settings](#all-the-settings)).

With several editors installed, a photo opens in the editor you were just working in, else in the first one of Photoshop, GIMP and PhotoCraft. To choose, name an editor in your request, or save one with `editmamei config set default_editor photocraft`.

### In the window or headless

- **In the PhotoCraft window.** Open PhotoCraft and allow AI agents (ArtCraft Launcher › Settings › AI agents). Every edit then shows up in the window as it happens. This is the way to watch the work. While a dialog is open in the window, Editmamei stops and asks you to close it.
- **Headless.** When PhotoCraft isn't open, or doesn't allow agents, Editmamei starts PhotoCraft in the background for the session, and you follow the edit through previews in the conversation.

Editmamei picks the window when it can and headless otherwise, each time it connects to PhotoCraft.

### All the settings

None of these are needed. Add one to the `env` of Editmamei in your AI app's MCP configuration to change the default:

```json
{
  "mcpServers": {
    "editmamei": {
      "command": "npx",
      "args": ["-y", "editmamei"],
      "env": {
        "EDITMAMEI_PHOTOCRAFT_WRITE_ROOT": "C:/Photos/edited"
      }
    }
  }
}
```

| Setting                           | What it does                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDITMAMEI_PHOTOCRAFT`            | `off`: PhotoCraft is not used, even when installed. `headless`: never use the window. Unset or `auto`: the window when PhotoCraft allows agents, headless otherwise. `bridge`: PhotoCraft's control server (below), also chosen by any other value when `EDITMAMEI_PHOTOCRAFT_PORT` is set. Any value but `off` also loads PhotoCraft when `editor` names Photoshop or GIMP only. |
| `EDITMAMEI_PHOTOCRAFT_READ_ROOTS` | Folders PhotoCraft may open photos and masks from, separated by `;` on Windows and `:` elsewhere. Default: your home folder.                                                                                                                                                                                                                                                      |
| `EDITMAMEI_PHOTOCRAFT_WRITE_ROOT` | The one folder exports and saves go to. Default: `Pictures/Editmamei` in your home folder, created when needed.                                                                                                                                                                                                                                                                   |
| `EDITMAMEI_PHOTOCRAFT_CLI`        | The full path to `photocraft-cli`, or to the PhotoCraft AppImage, when it isn't in a place Editmamei looks.                                                                                                                                                                                                                                                                       |
| `EDITMAMEI_PHOTOCRAFT_PORT`       | `bridge` only: the port PhotoCraft's control server listens on (`--control`).                                                                                                                                                                                                                                                                                                     |
| `EDITMAMEI_PHOTOCRAFT_TOKEN_FILE` | `bridge` only: the token file PhotoCraft was started with (`--control-token-file`).                                                                                                                                                                                                                                                                                               |

### PhotoCraft's control server

The window can also be reached through PhotoCraft's control server, for a PhotoCraft you start yourself:

```
photocraft --control 47911 --control-token-file C:/Users/you/.photocraft-token --automation-read-root C:/Photos --automation-write-root C:/Photos/edited
```

Then set `EDITMAMEI_PHOTOCRAFT` to `bridge`, `EDITMAMEI_PHOTOCRAFT_PORT` and `EDITMAMEI_PHOTOCRAFT_TOKEN_FILE` to the same port and token file, and the folder settings to the same folders. PhotoCraft creates the token file the first time. Pick any free port.

### Several conversations in one process

An app that runs the engine as a library and serves several people or conversations from one process gives each its own PhotoCraft:

- Make a `PhotoCraftBackend` per conversation, started `headless`. In the window (`auto` or `bridge`) every backend reaches the one PhotoCraft open there, with its documents and its own folder settings, so `withPhotoCraft` refuses a backend that isn't headless.
- Give each its own write folder and its own read folders. PhotoCraft's read and write folders are where its file access stops, so no conversation's read folders may contain another conversation's folder (the write folder is always readable too). The default read folder, the home folder, is shared: set `readRoots` for each. The engine's temporary files (masks, composites, exports in progress) go in the write folder, so it must be the conversation's alone.
- A backend belongs to one conversation for its whole life: never pool or reuse it. Close it when the conversation ends.
- Run every call for the conversation inside `withPhotoCraft(backend, fn)` (`src/editors/photocraft/connection.ts`): verb calls, status, the document list. Everything under that call reaches that conversation's PhotoCraft, with its own documents, numbering and undo. Give the verb engine a `sessionKey` that names the same conversation: without it, a call that names no document takes the last document any conversation used, and in another conversation that id is another document.
- `withPhotoCraft(undefined, fn)` runs a conversation with no PhotoCraft.

Outside any such call the engine uses the one PhotoCraft it was started with, so the desktop app and the command-line server need nothing.

---

## Files

PhotoCraft opens only photos and mask images inside its read folders and writes only inside its write folder. Headless, those are the folders above: your home folder to read, `Pictures/Editmamei` to write. In the PhotoCraft window, PhotoCraft's own AI agent folder settings apply, and Editmamei writes where they allow. A photo outside the read folders is refused with the folders named: move it into one of them, or allow its folder. `EDITMAMEI_PHOTOCRAFT_READ_ROOTS` takes the place of the home folder, so name your home folder in it too if you keep photos in both. A write outside the write folder is refused, and the error names the folder.

`export_photo` picks the format from the extension: `.psd` keeps layers (and the open document becomes that file); `.jpg`, `.png`, `.webp` and `.tif` are flattened copies. Transparent areas go onto white unless you ask to keep them (`.png` and `.webp`). `lossless` writes a `.webp` without loss; the PhotoCraft window can use its own export settings instead, and `export_photo` then says so. `bit_depth` writes 8 or 16 bits from a copy, so the open document keeps its own; a `.psd` written that way leaves the open document as it is.

- In the PhotoCraft window, JPEG and WebP quality can come from PhotoCraft's own export settings. `export_photo` warns when it couldn't use the quality you asked for.
- A big save can take a while. Headless, Editmamei waits up to 10 minutes for PhotoCraft to finish one step; in the PhotoCraft window, or when it can't tell whether a window is open, it waits a minute, since a longer wait there is usually a dialog. When it stops waiting it says so: PhotoCraft may still finish the step, so check the document before trying again. An export it stopped waiting for doesn't reach the file you named: export it again.
- PhotoCraft writes a Shadows/Highlights Smart Filter into a PSD or TIFF only with its default settings. `export_photo` warns when that happens. Keep the document open in PhotoCraft to keep re-tuning it.

---

## What PhotoCraft does differently

Most tools and ops run the same as in Photoshop. The [tools list](tools.md) marks each one. The gaps:

- No `retouch op=generative_remove` and no `replace_sky`: both are Photoshop features.
- `open_photo` takes a raw file too, and develops it first with the raw developer that is installed. `develop` works on a layer (`adjust_layer`, `read_layer`) and opens raw files (`open_raw`), but doesn't read or write a raw file's own settings or presets.
- `text` places text by position, not `on_object`. `fit` shrinks text to its box, but not text that was scaled or rotated as a layer.
- An adjustment that names a `layer` changes that layer alone: it is clipped to it. Without `layer`, it changes everything below it. A layer that is clipped to another shares its adjustments with that one, and the result says so.
- Clarity is a Camera Raw Smart Filter, because PhotoCraft has no Clarity adjustment layer. It keeps to the selection, but only as the layer's first live effect: PhotoCraft gives all of a layer's live effects one mask. Clarity is refused where that mask would put it in the wrong place.
- `retouch` puts its repairs on one copy of the layer, "Name (retouch)", so the next repair adds to the last. Hide the copy to see the original. A `fill` with `opacity` or `blend_mode` gets a layer of its own.
- `select` finds things (`mode=subject`, `object`, `named_object`) with a model that comes with Editmamei and runs on your computer. PhotoCraft's own finder is used for the sky, and to locate a subject the model has no name for.
- `modify_selection op=refine_edge` with `decontaminate` adds a masked copy of the layer with clean edge colors. The original stays visible: hide it to see the cut-out.
- Settings PhotoCraft has no control for are left out of the tool list when it is the only editor Editmamei runs. Where Editmamei also offers Photoshop or GIMP, the list keeps them, and PhotoCraft refuses them by name.
- `relight` adds one light, kept as an editable filter.
- `make_graphic` (Pro) builds text and flat boxes as live layers when PhotoCraft draws them as the design does, and as pixels otherwise. The result says which. When it installs a font for a design, PhotoCraft needs a restart before text in that font can be live.
- `make_video op=assets` (Pro) doesn't read PhotoCraft documents. Give the document in `photos` instead.
- `actions` lists and plays the Actions in the PhotoCraft window; a headless session has none.
- `paint` and `retouch` `heal`, `clone` and `spot_heal` run only in PhotoCraft today.

### Tips

- `select mode=sky` can stop just short of a ridgeline. Before darkening a sky, grow the selection into the edge (`modify_selection op=expand px=20`, then a small feather), or a light band shows along the horizon.
- An effect or a repair needs a layer with pixels. With an adjustment layer selected and no `layer` named, it goes on the nearest layer below that has some; the result names it.

---

## Known issues

- `retouch op=fill` with an `object` can leave a thin strip where the object's box stops short of the image edge.

If something behaves oddly, [open an issue](https://github.com/editmamei/editmamei/issues).
