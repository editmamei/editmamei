# Pro features

Editmamei, the MCP server that lets your AI app edit photos in desktop Photoshop or GIMP, ships in two editions. Community installs free from the public npm registry. Pro is a **downloaded module**: you keep your Community install, activate a license, and Editmamei fetches the signed Pro module and loads it after a restart. Same CLI, same MCP server name; the Pro module is fetched and loaded automatically when your license entitles it, so there's no second package to install by hand.

Both editions follow the same rule: your photo is edited, not regenerated. Photoshop edits with its own real tools; Pro gives the AI a deeper Photoshop toolkit to work with.

This page describes the line between Community and Pro as it stands today. The split may evolve; see [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing) for the current state.

Everything on this page is Photoshop-only except mindsets, which work in GIMP too. The rest of Editmamei's GIMP support (see [docs/gimp.md](gimp.md)) is Community.

---

## Activating Pro

Pro is available now. Community is free; Pro is a paid license you buy at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing) and activate. Activating downloads the Pro module and loads it alongside your Community install.

- **Claude Code / npm clients:** run `editmamei activate YOUR-KEY` in your terminal, then restart your AI client. Check status anytime with `editmamei license`.
- **Claude Desktop extension:** open **Settings → Desktop app → Manage (next to Extensions) → Editmamei**, paste your key into the **Pro license key** field, save, and restart Claude Desktop.

One license covers two devices; switch a device with `editmamei deactivate` or from your account portal. Pro works offline between periodic check-ins (roughly daily, with a seven-day grace window), and if a subscription lapses Editmamei keeps running as Community rather than locking you out. If Pro stops unlocking, run `editmamei license` to see whether the license is the problem before reaching for `editmamei repair`, which re-downloads the module and fixes a damaged download rather than a license that isn't checking in. Either way your settings and license stay untouched. Step-by-step: [troubleshooting.md](troubleshooting.md#pro-tools-are-missing-or-pro-shows-as-community). Full activation walkthrough: [editmamei.com/desktop/activate](https://editmamei.com/desktop/activate).

---

## Community: what's included free

The Community edition covers the core editing surface most photographers need day to day:

- **Documents:** create, open, save layered PSDs, export JPEG/PNG/PDF with a print resolution, close, crop, resize
- **Layers:** create, duplicate, delete, rename, reorder, group, merge, flatten, stamp visible
- **Layer properties:** opacity, blend mode, visibility, locking, rasterize
- **Non-destructive adjustments:** Curves, Levels, Hue/Saturation, Brightness/Contrast as adjustment layers (an active selection becomes the new layer's mask automatically)
- **Filters and tonal tools:** Gaussian Blur, Motion Blur, Sharpen, Smart Sharpen, Reduce Noise, High Pass, Add Noise, Shadows/Highlights, Equalize. Destructive ops run on an auto-duplicated layer by default, so the original is preserved
- **Selections:** Magic Wand, Rectangle, color range, luminance range, Select All, Deselect, Invert, Feather, refine edge. Every selection returns rich feedback (area, edge complexity, pixel counts) plus a selection preview
- **Layer masks:** create from selection, apply, delete
- **Layer styles:** drop shadow, stroke, outer glow
- **Layer transforms and straightening:** move, scale, rotate, and fit-to-document on the active layer; background layers auto-promote instead of erroring, so you can straighten a tilted phone shot in one step
- **Content-aware retouch:** Content-Aware Fill, Patch, and Content-Aware Move, each driven against a selection the AI can verify first. Erase a distraction or repair a blemish without leaving the conversation
- **History:** undo, redo, inspect history states
- **Visual verification:** preview JPEGs returned inline, layer-bounds diffs, region comparison, and 256-bin per-channel histograms with mean, stdev, and median
- **Document insight:** camera metadata (make, model, lens, ISO, focal length, GPS), ACR develop settings, full layer tree as JSON, capability overview, plus `ps_document` to list the open documents and switch which one is active
- **Text:** create text layers, set font, size, color, and alignment, update content
- **Image placement:** place image files into the document
- **Scene awareness, on your machine:** `ps_detect` finds faces and objects on-device; `ps_read_scene` reads the scene; `ps_select_by_reference` turns a named thing ("the sky", "the person on the left") into a real selection
- **AI selections and sky replacement:** `ps_select_subject` and `ps_select_sky` (Photoshop's Sensei selections), each returning the same rich feedback bundle as every other selection so the AI can verify before committing, plus `ps_replace_sky` to swap a sky from a preset or your own file
- **Relight (Photoshop 2027 and later):** `ps_relight` adds up to three lights to a photo with Photoshop's generative Relight, as a new layer above the original, or re-renders an existing Relight layer in place. A free preview (Windows for now) shows Photoshop's own low-resolution look at the lights first, with nothing rendered. Each render, an in-place edit included, spends 30 Adobe Firefly generative credits from your Adobe account, so you're asked first every time, and the whole feature can be turned off in [settings](mcp-reference.md#settings)
- **Vector shapes and pen paths:** `ps_shape` (rectangle, ellipse, line), `ps_path` (editable paths, path-to-selection and back), and `ps_vector_mask`
- **Channel compositing:** `ps_apply_image` and `ps_calculations` for luminosity blends and channel-math masks, plus save / load / duplicate / delete of selection channels
- **Canvas and guides:** rotate and flip the canvas, add guides and guide layouts, and skew / free-transform layers
- **Folders of material:** `list_folder` lists what is in one folder (names, kinds, sizes; never file contents), so you can point your assistant at a folder of logos, photos or fonts instead of naming each file
- **Your recorded Actions:** `ps_list_actions` lists the Actions palette and `ps_play_action` plays one by name. Playing follows the same allow-code setting as scripts, because an Action can hold a script step
- **One-step diagnostics:** `report_problem` writes an anonymized, content-free bug-report bundle to your Downloads
- **Camera Raw and raw files:** `ps_apply_camera_raw` (Camera Raw as a re-editable Smart Filter) and `ps_develop_raw` (a raw file developed through Camera Raw before it opens), described below

This is enough to drive a full landscape or product editing workflow in conversation with your AI.

### Camera Raw develop, re-editable

`ps_apply_camera_raw` applies Photoshop's Camera Raw Filter to a Smart Object layer as a re-editable Smart Filter. The AI gets the develop controls photographers actually use: white balance, exposure and tone, texture, clarity, dehaze, the HSL color mixer, color grading, detail, optics, vignette and grain.

The part that matters: it reads back what's already applied. Ask for "a touch less dehaze" a day later and the AI reads the current settings, changes that one value, and reapplies. Nothing else moves, and nothing bakes into pixels.

Scope note, honestly: this develops open documents, and Camera Raw's local masks are not driveable this way. For the raw file itself, before it opens, see below.

### Raw files, developed before they open

`ps_develop_raw` develops the raw file rather than the opened pixels. That distinction buys three things nothing else in Photoshop can reach from a script: Upright leveling and perspective correction, crop with straighten, and lens profile correction. A filter cannot change a layer's dimensions, so Photoshop disables that whole panel for the Camera Raw Filter. Working on the file instead sidesteps it.

You also get Camera Raw's own Auto, the full modern develop set, and the option to open straight to 16 bit, which has to be decided at open because converting later flattens the document.

It applies your own saved Camera Raw presets. Ask for one by name and its look comes across intact.

How it works is deliberately unglamorous: it writes Camera Raw's settings file next to the raw, the same file Bridge and Lightroom have always used to carry settings between applications. Your existing develop is merged rather than replaced, the previous settings are backed up first, and masks you made by hand in Camera Raw are carried through untouched.

Scope note, honestly: HEIC is not included. Photoshop opens HEIC by a route that never reads that settings file, so asking for it is refused rather than writing something that would quietly do nothing.

Developing many raw files at once, as a folder batch, stays in Pro.

---

## What Pro adds to Editmamei

Pro adds mindsets, folder batch (including many raw files at once), precise placement and warp, named-object and face selections, subject-instance targeting, detection-driven object edits and text placement, and the scripting escape hatch.

### Mindsets

Ask for something open, like "make it better," and your AI edits the way a particular kind of photographer would: how they would crop the photo, light it and color it. Twelve mindsets are built in, from the Family Photographer and the Darkroom Printer to the Street Photographer and the Retoucher. Your AI picks the one that fits the photo, or you name one, and it tells you which it chose and what it plans to change before it starts.

- `ps_plan_edit`: find the mindset that fits the photo or your words, plan the edit, and review the result against the plan.
- `ps_edit_photo_set`: edit 2 to 20 photos as one set, such as a trip or an event. Your AI edits a hero photo with the mindset, then fits the rest to match it.
- `ps_my_mindset`: make a mindset of your own by answering a few questions, in a panel when your AI app shows one. Each is kept as a `.mindset` file in `~/.editmamei/mindsets`; copy the file to share it, or copy one in to use it.

`gimp_plan_edit`, `gimp_edit_photo_set` and `gimp_my_mindset` do the same in GIMP.

### Precision placement

`ps_resolve_placement` is how the AI stops guessing coordinates. It names a location the way you would ("under the left eye", "along the roofline", "halfway between the two boats"). Local computer vision finds the anchors (faces, objects, edges, corners), a deterministic resolver turns the phrase into exact document pixels, and an objective geometric check runs before anything is applied. The AI then reviews a zoomed crop of the placement, not the full frame, because that's the judgment it can actually make reliably. Placements are measured, not eyeballed.

It's the locator behind the precision workflow: name a place, get verified geometry, then drive the warps and named-object selection from it.

### Detection-driven object edits

- `ps_edit_object`: finds an object with the on-device detector and removes it, blurs the background behind it, or spotlights it.
- `ps_add_text_to_object`: finds an object with the on-device detector and adds text relative to it.

Both use box-level detection that runs on your machine. For a precise cutout of an object, use named-object selection below.

### Named-object selection

`ps_select_object` turns "select the surfboard" into a real, organic selection mask. The on-device detector finds the object, a local segmentation model traces it, and the result loads as a normal Photoshop selection with the same rich feedback as every other selection tool. Covers 80 common object categories. All of it runs on your machine.

### Face-aware editing

- `ps_detect_landmarks`: a 468-point face mesh, computed locally, returned as named regions and anchors.
- `ps_select_face_feature`: a real Photoshop selection of a named feature (eyes, teeth, skin, lips).

### Subject-instance targeting

- `ps_select_subject_instance`: aim Photoshop's Select Subject at one named subject among several, using local detection to isolate the instance before the selection runs. (Plain Select Subject and Select Sky are free in Community.)

### Warp

`ps_warp_layer` covers all of it under one `mode` argument:

- `mode=style`: Photoshop's built-in warp styles.
- `mode=mesh`: a custom mesh that holds one edge pinned while the rest lifts, bends, or tapers.
- `mode=along`: bend a layer to follow a named curve, like text along a shoreline.
- `mode=region`: bulge or pinch around a named point or region.
- `mode=to`: pin one edge and reach the far end to a named target.

### Scripting

- `execute_script`: the escape hatch, arbitrary ExtendScript for when no specific tool fits

### Batch

- `ps_batch`: apply one recipe to a whole folder as a single Photoshop batch. The recipe becomes
  a Photoshop Action and Photoshop runs the set itself, so the per-call cost is paid once instead
  of once per image.
- `op=preview` reports what would be processed before anything is touched, and images a
  percent-based crop would ruin are skipped and reported rather than quietly mangled.

### Coming later

The [roadmap](roadmap.md) tracks what's in active development and being live-tested against Photoshop now. Which edition each capability lands in is decided when it's verified, so check the roadmap for the current in-progress list.

---

## Pricing

Pricing and purchase options are at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing): monthly, annual, or a one-time perpetual license, each covering two devices.
