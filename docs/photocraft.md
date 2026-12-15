# PhotoCraft

Editmamei drives PhotoCraft with the same tools it uses for Photoshop and GIMP. A document id such as `pc:1` says a call is for PhotoCraft. Edits stay editable: adjustments are adjustment layers, effects are Smart Filters, and masks are real layer masks you can open and change in PhotoCraft.

Editmamei talks to PhotoCraft through PhotoCraft's own command line tool, `photocraft-cli`, which comes with PhotoCraft. Tested with PhotoCraft 0.24.6 on Windows.

---

## Two ways to run it

- **In the PhotoCraft window.** You start PhotoCraft with its control server on, and every edit shows up in the window as it happens. This is the way to watch the work.
- **Headless.** No window: Editmamei starts PhotoCraft in the background for each session, and you follow the edit through previews in the conversation.

PhotoCraft is off until you switch it on with the settings below. It runs beside Photoshop and GIMP, not instead of them.

### In the PhotoCraft window

1. Start PhotoCraft with a control port, a token file, and the folders it may read and write:

   ```
   photocraft --control 47911 --control-token-file C:/Users/you/.photocraft-token --automation-read-root C:/Photos --automation-write-root C:/Photos/edited
   ```

   PhotoCraft creates the token file the first time. Pick any free port.

2. Add these settings to Editmamei in your AI app's MCP configuration:

   ```json
   {
     "mcpServers": {
       "editmamei": {
         "command": "npx",
         "args": ["-y", "editmamei"],
         "env": {
           "EDITMAMEI_PHOTOCRAFT": "bridge",
           "EDITMAMEI_PHOTOCRAFT_PORT": "47911",
           "EDITMAMEI_PHOTOCRAFT_TOKEN_FILE": "C:/Users/you/.photocraft-token",
           "EDITMAMEI_PHOTOCRAFT_READ_ROOTS": "C:/Photos",
           "EDITMAMEI_PHOTOCRAFT_WRITE_ROOT": "C:/Photos/edited"
         }
       }
     }
   }
   ```

   Use the same folders you gave PhotoCraft.

### Headless

```json
"env": {
  "EDITMAMEI_PHOTOCRAFT": "headless",
  "EDITMAMEI_PHOTOCRAFT_READ_ROOTS": "C:/Photos",
  "EDITMAMEI_PHOTOCRAFT_WRITE_ROOT": "C:/Photos/edited"
}
```

### All the settings

| Setting | What it does |
| --- | --- |
| `EDITMAMEI_PHOTOCRAFT` | `bridge` for the PhotoCraft window, `headless` for no window. Unset or `off`: PhotoCraft is not used. |
| `EDITMAMEI_PHOTOCRAFT_PORT` | The port PhotoCraft's control server listens on (`--control`). Needed for `bridge`. |
| `EDITMAMEI_PHOTOCRAFT_TOKEN_FILE` | The token file PhotoCraft was started with (`--control-token-file`). |
| `EDITMAMEI_PHOTOCRAFT_READ_ROOTS` | Folders PhotoCraft may open photos from, separated by `;` on Windows and `:` elsewhere. |
| `EDITMAMEI_PHOTOCRAFT_WRITE_ROOT` | The one folder exports and saves go to. |
| `EDITMAMEI_PHOTOCRAFT_CLI` | The full path to `photocraft-cli`, when it isn't in PhotoCraft's usual install folder or on your PATH. |

`status` says whether PhotoCraft is connected and which version it is.

---

## Files

PhotoCraft opens only photos inside its read folders and writes only inside its write folder. `export_photo` picks the format from the extension: `.psd` keeps layers (and the open document becomes that file); `.jpg`, `.png`, `.webp` and `.tif` are flattened copies.

- In the PhotoCraft window, JPEG and WebP quality come from PhotoCraft's own export settings.
- PhotoCraft writes a Shadows/Highlights Smart Filter into a PSD or TIFF only with its default settings. `export_photo` warns when that happens. Keep the document open in PhotoCraft to keep re-tuning it.

---

## What PhotoCraft does differently

Most tools and ops run the same as in Photoshop. The [tools list](tools.md) marks each one. The gaps:

- No `retouch op=generative_remove` and no `replace_sky`: both are Photoshop features.
- `develop` works on a layer (`adjust_layer`, `read_layer`) and opens raw files (`open_raw`), but doesn't read or write a raw file's own settings or presets.
- `text` places text by position, not `on_object`, and doesn't warp it.
- Clarity is a Camera Raw Smart Filter, because PhotoCraft has no Clarity adjustment layer.
- `relight` adds one light, kept as an editable filter.
- `actions` lists and plays the Actions in the PhotoCraft window; a headless session has none.
- `paint` and `retouch` `heal`, `clone` and `spot_heal` run only in PhotoCraft today.

### Tips

- `select mode=sky` can stop just short of a ridgeline. Before darkening a sky, grow the selection into the edge (`modify_selection op=expand px=20`, then a small feather), or a light band shows along the horizon.
- An effect needs a layer with pixels. When the top layer is an adjustment, name the photo layer in `layer`.

---

## Known issues

- `retouch op=fill` with an `object` can leave a thin strip where the object's box stops short of the image edge.

If something behaves oddly, [open an issue](https://github.com/editmamei/editmamei/issues).
