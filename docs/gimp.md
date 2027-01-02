# GIMP

Editmamei drives GIMP the same way it drives Photoshop: you describe the edit, the AI plans it, and
GIMP carries it out with its own real filters and tools. This page covers what's different about
the GIMP side: it runs headless, it's newer, and today it covers a smaller slice of editing than
the Photoshop surface does.

GIMP joined Community in 1.6.0, and its coverage is still growing. Since 2.0 it uses the same tools as Photoshop (the [tools list](tools.md) says which options are Photoshop-only or GIMP-only); the old `gimp_*` names are mapped in [old-tool-names.md](old-tool-names.md). If something behaves oddly, [open an issue](https://github.com/editmamei/editmamei/issues).

---

## What it is

A second, independent editor backend alongside Photoshop. When GIMP is detected on your machine (or
you've pinned Editmamei to it), the server can edit in it. The tools are the same ones Photoshop uses,
and each call's `document` id (such as `gimp:3`) says which editor it is for. The AI uses GIMP when you say so, or
when Photoshop isn't available.

Unlike Photoshop, there's no visible window. Editmamei starts a background `gimp-console` process and
talks to it directly; nothing is installed into your regular GIMP, and if you have the GIMP GUI open
separately, it's a completely different process that won't update. You follow along through rendered
previews in the conversation instead of watching a window change. See
[Headless: no window, previews instead](#headless-no-window-previews-instead) below.

---

## Requirements

- **GIMP 3.2.** GIMP 3.0 and 3.1 are refused outright with a clear version error, and so is any
  version outside the 3.x line. A newer 3.x (3.3 and up) is allowed and runs, but logs a warning
  that it's newer than the tested 3.2.x line: Editmamei hasn't been verified against it yet.
- **Windows, macOS, or Linux.** GIMP itself runs on all three; Editmamei's Photoshop side only
  supports Windows and macOS, so on Linux Editmamei edits in GIMP or [PhotoCraft](photocraft.md).
- GIMP must be built with Python support (`python-fu-eval`). Every official GIMP 3.2 build ships
  this; it's only missing on a hand-built install with Python explicitly disabled.

---

## Detection

Editmamei looks for GIMP in the conventional install locations for your OS:

| OS          | Where it looks                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows** | `%LOCALAPPDATA%\Programs\GIMP 3\bin\` and `C:\Program Files\GIMP 3\bin\`, for `gimp-console-3.2.exe` or `gimp-console-3.exe`                      |
| **macOS**   | `/Applications/GIMP.app/Contents/MacOS` and `~/Applications/GIMP.app/Contents/MacOS`, for `gimp-console-3.2`, `gimp-console-3`, or `gimp-console` |
| **Linux**   | Your `PATH`, for `gimp-console-3.2`, `gimp-console-3`, or `gimp-console`, then a Flatpak install of `org.gimp.GIMP`                               |

If none of those match, GIMP won't be offered, unless you've pinned the editor to `gimp`:
see [Pinning the editor](#pinning-the-editor) below, in which case it is offered anyway and every
call fails with a clear `gimp_not_installed` error instead of the surface silently not existing.

### Pointing at a custom install

If GIMP is installed somewhere the detector doesn't check, set the `EDITMAMEI_GIMP_PATH` environment
variable to the absolute path of your `gimp-console` binary, in your MCP client config's `env` block:

```json
{
  "mcpServers": {
    "editmamei": {
      "command": "npx",
      "args": ["-y", "editmamei", "serve"],
      "env": {
        "EDITMAMEI_GIMP_PATH": "D:\\GIMP 3\\bin\\gimp-console-3.2.exe"
      }
    }
  }
}
```

A relative path or a network share (`\\server\share\...`) is ignored, and the usual install
locations are searched instead.

On Linux, to launch GIMP through Flatpak, set the environment variable to the literal value
`flatpak` instead of a path. This works only in the environment variable, not in the settings file.

The same thing can be set persistently in `~/.editmamei/settings.json` as the `gimp_path` key (a
plain absolute path), or with `editmamei config set gimp_path <path>`. The env var wins
over the settings file for the current run. An install that doesn't actually exist at the configured
path falls back to the normal auto-detect search rather than failing outright.

### Pinning the editor

By default (`editor: "auto"` in settings, or no `EDITMAMEI_EDITOR` env var), Editmamei offers
Photoshop always, and adds GIMP and [PhotoCraft](photocraft.md) too if they are found. To use one
editor only:

- `editmamei config set editor gimp` (or `EDITMAMEI_EDITOR=gimp`): use only GIMP, even
  if Photoshop is also installed. If GIMP isn't found, the tools still register and report
  `gimp_not_installed` on every call, rather than vanishing.
- `editmamei config set editor photoshop` (or `EDITMAMEI_EDITOR=photoshop`): use only Photoshop,
  regardless of what's installed.
- `editmamei config set editor photocraft` (or `EDITMAMEI_EDITOR=photocraft`): use only PhotoCraft.
  If PhotoCraft isn't found, `status` says so and every call fails.

`EDITMAMEI_PHOTOCRAFT` overrides this for PhotoCraft: set to `auto`, `headless` or `bridge` it loads
PhotoCraft whatever `editor` says, and `off` leaves it out. `off` with `editor` set to `photocraft`
leaves no editor at all.

The env var wins over the settings file for the current run, same as `gimp_path`.

---

## Headless: no window, previews instead

There's nothing to watch. `preview` renders the current state and returns it inline in the
conversation as a JPEG; it also writes the same render to `latest-preview.jpg` in the session's temp
folder, so a person following along can keep that file open and refresh it. `get_histogram` and
`compare` are the numeric checks alongside it.

`preview` and `compare`'s optional before/after previews both respect the
`privacy.send_previews_to_llm` setting: when it's off, no image bytes go to the model, only the
numbers. `latest-preview.jpg` is still written on your own disk. See
[privacy.md](privacy.md#what-you-control).

When you're done, `export_photo` with a `.xcf` file path writes a `.xcf` you can open in the real GIMP application to see the
result directly, with every filter still live and re-editable there too. The `.xcf` keeps the photo's original
metadata (including any GPS location); exporting to another format removes it.

---

## What it covers

- **Documents:** open (most formats GIMP can load: JPEG, PNG, TIFF, WebP, HEIC/HEIF, XCF, and more),
  create a blank one, close, save as `.xcf` (live, re-editable), export flattened to
  jpg/jpeg/png/webp/tif/tiff or a one-page `.pdf` for print (sRGB, or gray) (a PNG or WebP can keep its
  transparency with `keep_alpha`; `ppi` sets the print size without resampling), or export
  a layered `.psd` for finishing in Photoshop (masks, opacity, blend modes and groups kept; filters
  baked into each layer; a group with its own filter merged into one layer; text written as
  pixels). Photoshop blends partly transparent layers and blend modes in gamma space, so those can
  look slightly different there; the export result lists them.
  Convert between color and grayscale. JPEG photos tagged with an EXIF
  orientation (phone portraits, for example) are rotated upright on open and on `place_image`;
  other formats keep whatever orientation their own loader applies.
- **Layers:** create, delete, duplicate, group, reorder, rename, set opacity, blend mode and
  visibility, merge down, flatten (`layer`). A layer or group can also blend in perceptual
  space, the way browsers and Photoshop mix partly transparent pixels, so flat exports match a
  design laid out elsewhere (GIMP's default is linear). Place another photo into the document as a new
  layer (`place_image`) to build a composite, and extend the canvas for borders and frames
  (`canvas_size`).
- **Non-destructive adjustments** (`add_adjustment`): curves, levels, exposure,
  brightness/contrast, hue/saturation, color balance, color temperature, saturation, vibrance,
  black and white, photo filter, invert, channel mixer and clarity (midtone local
  contrast, 0 to 100; to soften, use the surface blur effect). Each stays live and re-editable (`edit` takes its `filter_id`); exporting writes a copy and
  leaves the live document as it was.
- **Effects** (`add_effect`): gaussian, motion, lens and surface blur (an edge-preserving blur),
  sharpen, noise, noise reduction, vignette and shadows/highlights, live and re-editable the
  same way. A drop shadow, outline or outer glow is a `layer_style`, which GIMP applies as an
  editable filter on the layer. Outline width and glow spread go up to 50 px. `bake` merges a layer's live filters
  into its pixels when you want them fixed. Layers also take the grain extract and grain merge
  blend modes.
- **Selections and masks:** build a selection from a rectangle, ellipse, polygon, color range, magic
  wand or a layer's opaque pixels (`select`), and keep it under a name (`saved_selection`). Expand,
  contract, feather, border, harden or smooth it (`modify_selection`). Attach one as a layer mask, add a gradient mask, or remove, apply or invert a mask
  (`layer_mask`), and check the result
  in a rendered preview (`selection_preview`). A selection confines an adjustment or effect
  when you make it first, or when you pass `mask_from_selection`.
- **Selecting by name:** `select` with `mode=named_object` ("dog"), `mode=object` (a box around the thing),
  `mode=subject` or `mode=sky`. A model that comes with Editmamei finds it on your computer, and the edge
  follows hair and fur. A very large photo takes noticeably longer. The names it knows are everyday
  things. For anything else, give a box.
- **Cutting out:** `place_image` with `op=cut_out` takes a person or a thing out of a file or another open
  photo and places it as a layer with a mask, with a soft shadow if you want one.
- **Text:** live text layers you can create and restyle later, with content, font, color and
  alignment (`text`). Give a layer a box and its text wraps inside it; with `fit`, the size
  is the largest that fits the box.
- **Moving and transforming layers:** fit, scale, move, rotate, flip, skew or free-transform a single
  layer (`transform_layer`).
- **Geometry:** crop, resize, rotate (arbitrary angle, for straightening), flip (`crop`, `resize`, `transform_image`).
- **Verification:** preview render, per-channel histogram (mean, median, percentiles, full 256-bin
  histogram), before/after and region comparison.
- **Fills and matching:** solid and gradient fills (`fill`), and `match_layer`, which pulls a pasted layer's color and tone toward its surroundings (GIMP and PhotoCraft).
- **Filter-stack management** (`manage_filters`): list, show, hide, remove.
- **Checkpoints** (`history`): save the image's current state and restore it later.

---

## What it can't do yet

- No heal, clone, or content-aware retouch.
- No selection by luminance range, skin tones, focus area or out-of-gamut colors.
- No step-by-step undo: use checkpoints instead (see below).
- Raw camera files (DNG, CR2, CR3, NEF, ARW, and the like) open through `develop` with `op=open_raw`, which uses the best raw developer found on the computer (darktable or RawTherapee). Camera Raw's own develop options are Photoshop-only.

---

## Checkpoints instead of undo, live filters for everything else

GIMP has no undo when it runs headless, so crop, resize, rotate, flip, merging and flattening can't
be stepped back one at a time. Instead, `history` with `op=checkpoint` saves the image's current state, every live
filter included, and restores it later: restoring replaces the open image with the saved state and
reports a new image id to use from then on. `inspect` with `what=history` shows the checkpoints you have. Make one before anything you
might want to take back. Each image keeps up to 5 checkpoints (20 in all); they're deleted when
Editmamei exits, so save a `.xcf` for anything you want to keep.

Adjustments are the opposite: reversible any time. `manage_filters` (`op=remove`) removes one, or several
at once with `filter_ids`, and passing its `filter_id` back as `edit` to `add_adjustment` re-edits it in place rather than stacking a second
correction on top.

One ordering rule ties the two together: straighten, flip, and resize the canvas **before** adding any
masked filter, then crop, then add masked filters. Rotate, flip, and resize all refuse
outright once a masked filter already exists (or any filter GIMP itself, or its GUI, created rather
than Editmamei), since GIMP has no way to keep a filter's baked-in mask aligned through those transforms.
Cropping is the one exception and is always safe.

---

## Troubleshooting

### GIMP isn't detected

Check that GIMP 3.2 is installed in one of the [conventional locations](#detection) for your
OS. If it's somewhere else, point at it directly with `EDITMAMEI_GIMP_PATH` or the `gimp_path`
setting: see [Pointing at a custom install](#pointing-at-a-custom-install). Restart your AI client
after changing either one; the server reads them once at startup.

### `gimp_starting`

The very first GIMP launch on a machine can take a few minutes: GIMP builds its font cache and scans
plug-ins on that first run. `status` reports `starting: true` rather than failing while this is in
progress; call it again in about 30 seconds. Every launch after that first one is fast, usually a
few seconds (around 10 seconds on macOS).

### "The session restarted" / unsaved work is gone

If a call times out, or GIMP crashes, the session restarts and every open image and unsaved filter is
lost. Checkpoints survive this: `history` with `op=restore` reopens one by its id (`inspect what=history` shows them). Make one,
or save with `export_photo` to a `.xcf`, before a large or slow operation (an exact histogram or a resize/rotate
on a big document, for example), so a restart only costs you the last few steps rather than the
whole session.

### Flatpak (Linux)

A Flatpak-packaged GIMP runs in its own process namespace, so Editmamei can't tie its lifetime to the
parent process the way it does elsewhere. If Editmamei's own process is killed abruptly, a Flatpak
GIMP process can be left running until the next session's cleanup, or until you close it or reboot.

### "This GIMP install has no Python support"

Reinstall GIMP with Python support enabled (`python-fu-eval` must be available). Every official GIMP
3.2 build includes this; it's only missing on a custom build with it explicitly stripped out.

### What Pro adds here

The checklist of `plan_edit` works in GIMP without Pro. Pro adds mindsets (`plan_edit`, `my_mindset`), photo sets (`edit_set` with `editor=gimp`) and
folder batch (`batch`). Pro's warp and scripting work in Photoshop and PhotoCraft. See [pro-features.md](pro-features.md).
