# Pro features

Editmamei, the MCP server that lets your AI app edit photos in desktop Photoshop, GIMP or PhotoCraft, ships in two editions. Community installs free from the public npm registry. Pro is a **downloaded module**: you keep your Community install, activate a license, and Editmamei fetches the signed Pro module and loads it after a restart. Same CLI, same MCP server name; the Pro module is fetched and loaded automatically when your license entitles it, so there's no second package to install by hand.

Both editions follow the same rule: your photo is edited, not regenerated. Photoshop, GIMP and PhotoCraft edit with their own real tools; Pro gives the AI more to work with.

This page describes the line between Community and Pro as it stands today. The split may evolve; see [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing) for the current state.

Editmamei uses one set of tools for every editor, and the [tools list](tools.md) shows each tool's edition. Some Pro tools run in every editor, some only in Photoshop and PhotoCraft, and some need no editor at all; each section below says which.

---

## Activating Pro

Pro is available now. Community is free; Pro is a paid license you buy at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing) and activate. Activating downloads the Pro module and loads it alongside your Community install.

- **Claude Code / npm clients:** run `npx -y editmamei activate YOUR-KEY` in your terminal, then restart your AI client. Check status anytime with `npx -y editmamei license`.
- **Claude Desktop extension:** open **Settings → Desktop app → Manage (next to Extensions) → Editmamei**, paste your key into the **Pro license key** field, save, and restart Claude Desktop.

One license covers two devices; switch a device with `npx -y editmamei deactivate` or from your account portal. Pro works offline between periodic check-ins (roughly daily, with a seven-day grace window), and if a subscription lapses Editmamei keeps running as Community rather than locking you out. If Pro stops unlocking, run `npx -y editmamei license` to see whether the license is the problem before reaching for `npx -y editmamei repair`, which re-downloads the module and fixes a damaged download rather than a license that isn't checking in. Either way your settings and license stay untouched. Step-by-step: [troubleshooting.md](troubleshooting.md#pro-tools-are-missing-or-pro-shows-as-community). Full activation walkthrough: [editmamei.com/desktop/activate](https://editmamei.com/desktop/activate).

---

## Community: what's included free

The Community edition covers the core editing surface most photographers need day to day, in Photoshop, GIMP and PhotoCraft unless a line says otherwise:

- **Documents:** `open_photo`, `new_canvas`, `close_photo`, `crop`, `resize`, `canvas_size`, `transform_image` (rotate and flip), `convert_mode`, and `export_photo` (JPEG, PNG and layered PSD in every editor; PDF, with a print resolution, in Photoshop and GIMP; WebP and TIFF in GIMP and PhotoCraft; XCF in GIMP)
- **Layers:** `layer` creates, duplicates, deletes, renames, reorders, groups, merges and flattens; Photoshop and PhotoCraft also stamp the visible layers and rasterize
- **Layer properties:** opacity, blend mode, visibility and locking, through `layer`
- **Non-destructive adjustments:** `add_adjustment` for Curves, Levels, Hue/Saturation, Brightness/Contrast, Exposure, Color Balance, Vibrance, Color Temperature, Black and White and more, as adjustment layers in Photoshop and PhotoCraft and live filters in GIMP (an active selection confines the adjustment)
- **Effects and tonal tools:** `add_effect` for blurs, sharpening, noise reduction, vignette and Shadows/Highlights in every editor, and many more filters in Photoshop and PhotoCraft, kept editable as Smart Filters. `manage_filters` lists, hides and removes them
- **Selections:** `select` for rectangle, ellipse, polygon, color range and magic wand, plus luminance range and more in Photoshop and PhotoCraft. `modify_selection` feathers, expands, contracts and smooths. `saved_selection` keeps one under a name. Every selection returns rich feedback (area, edge complexity, pixel counts), and `selection_preview` shows it
- **Layer masks:** `layer_mask` creates from a selection, builds gradient masks, applies, inverts and deletes
- **Layer styles:** `layer_style` for drop shadow, stroke, outer glow and more
- **Layer transforms and straightening:** `transform_layer` moves, scales, rotates, fits and skews a layer, and in Photoshop and PhotoCraft distorts it onto four corners (a poster onto a wall, a screen in a photo), which Photoshop can take from a selection. `transform_image` straightens a tilted phone shot
- **Content-aware retouch:** `retouch` runs Content-Aware Fill, Patch and Content-Aware Move in Photoshop and PhotoCraft, each against a selection the AI can verify first
- **Remove a thing by name:** `retouch` with `object` ("the person on the right") finds the object on your machine and fills it, its whole box or just its outline, whichever suits the photo
- **Objects, by name and by box:** `find_objects` finds faces and everyday objects and returns each one's box, on your machine. `select` with `mode=object` turns a box into a selection, and `mode=named_object` turns a label into one. The two selections run in every editor, `find_objects` in Photoshop and PhotoCraft, and all are free
- **Text, including on an object:** `text` creates and edits live text layers (font, size, color, alignment, a fixed box), and in Photoshop sets text on a named object, sized to its width
- **History:** `history` undoes and redoes in Photoshop and PhotoCraft, and keeps checkpoints in every editor
- **Visual verification:** `preview` returns JPEGs inline; `compare` measures regions; `get_histogram` returns 256-bin per-channel histograms with mean, stdev and median
- **Document insight:** `inspect` reads camera metadata (make, model, lens, ISO, focal length, GPS), the layer tree, history and fonts, and lists the open documents; `status` says which editors are connected, and `tool_guide` lists every tool
- **Image placement:** `place_image` adds image files to the document, and `op=cut_out` takes one thing out of another photo and places it with a mask
- **Scene awareness, on your machine:** `read_scene` measures the horizon and the tonal zones, and finds objects and faces
- **AI selections and sky replacement:** `select` with `mode=subject` or `mode=sky` (Photoshop's Sensei selections; in PhotoCraft and GIMP, a model that runs on your machine finds the subject, and in GIMP the sky too, which PhotoCraft finds itself), each returning the same feedback as every other selection so the AI can verify before committing, plus `replace_sky` (Photoshop) to swap a sky from a preset or your own file
- **Relight (Photoshop 28 and later):** `relight` adds up to three lights to a photo with Photoshop's generative Relight, as a new layer above the original, or re-renders an existing Relight layer in place. A free preview (Windows for now) shows Photoshop's own low-resolution look at the lights first, with nothing rendered. Each render, an in-place edit included, spends 30 Adobe Firefly generative credits from your Adobe account, so you're asked first every time, and the whole feature can be turned off in [settings](mcp-reference.md#settings)
- **Vector shapes and pen paths (Photoshop and PhotoCraft):** `shape` (rectangle, ellipse, line) and `path` (editable paths, path-to-selection and back), with vector masks through `layer_mask` in Photoshop
- **Channel compositing (Photoshop and PhotoCraft):** `apply_image` for luminosity blends and channel-math masks, plus saved selections
- **Guides (Photoshop and PhotoCraft):** `guides` adds guides and guide layouts
- **Folders of material:** `list_folder` finds files in a folder and the folders inside it by the words you use ("the red logo", "boat, June 2025"), says what each photo is (pixel size, date, camera, stars, keywords), and can show many of them small in one numbered picture. Point your assistant at a folder instead of naming each file
- **Several steps at once:** `run_steps` runs up to 25 calls in one round trip
- **Your recorded Actions (Photoshop and PhotoCraft):** `actions` lists the Actions palette and plays one by name. Playing follows the same allow-code setting as scripts, because an Action can hold a script step
- **One-step diagnostics:** `report_problem` writes an anonymized, content-free bug-report bundle to your Downloads
- **Camera Raw and raw files:** `develop` applies Camera Raw as a re-editable Smart Filter, develops a raw file before it opens, and opens a raw file into a new document in Photoshop, GIMP or PhotoCraft, described below

This is enough to drive a full landscape or product editing workflow in conversation with your AI.

### Camera Raw develop, re-editable

`develop` with `op=adjust_layer` applies Photoshop's Camera Raw Filter to a Smart Object layer as a re-editable Smart Filter. The AI gets the develop controls photographers actually use: white balance, exposure and tone, texture, clarity, dehaze, the HSL color mixer, color grading, detail, optics, vignette and grain.

The part that matters: it reads back what's already applied (`op=read_layer`). Ask for "a touch less dehaze" a day later and the AI reads the current settings, changes that one value, and reapplies. Nothing else moves, and nothing bakes into pixels.

Scope note, honestly: this develops open documents, and Camera Raw's local masks are not driveable this way. For the raw file itself, before it opens, see below.

### Raw files, developed before they open

`develop` with `op=adjust_file` develops the raw file rather than the opened pixels. That distinction buys three things nothing else in Photoshop can reach from a script: Upright leveling and perspective correction, crop with straighten, and lens profile correction. A filter cannot change a layer's dimensions, so Photoshop disables that whole panel for the Camera Raw Filter. Working on the file instead sidesteps it.

You also get Camera Raw's own Auto, the full modern develop set, and the option to open straight to 16 bit, which has to be decided at open because converting later flattens the document.

It applies your own saved Camera Raw presets (`op=list_presets` lists them). Ask for one by name and its look comes across intact.

How it works is deliberately unglamorous: it writes Camera Raw's settings file next to the raw, the same file Bridge and Lightroom have always used to carry settings between applications. Your existing develop is merged rather than replaced, the previous settings are backed up first, and masks you made by hand in Camera Raw are carried through untouched.

Scope note, honestly: HEIC is not included. Photoshop opens HEIC by a route that never reads that settings file, so asking for it is refused rather than writing something that would quietly do nothing.

---

## What Pro adds to Editmamei

Pro adds mindsets, photo sets edited as one, folder batch, graphics, videos and sound, mark up, warp and scripting. In Editmamei Desktop, it also adds Remote control.

### The checklist, for everyone

Every edit starts with a plan, with or without Pro. Your AI writes down what you asked for as a short checklist and hands it to `plan_edit`. At a review, and each time it saves, Editmamei checks the edit against that list: is the cup white now, is the photo brighter, does it have the shape you asked for, is every word on the poster. What can be measured is measured. The rest it gives your AI to look at. It also says when an edit gave the photo a new color cast, washed out its bright parts or turned its blacks gray, and when text on a design runs off the page or over other text. It only reports: it never stops a save and never changes the photo.

### Mindsets

Ask for something open, like "make it better," and your AI edits the way a particular kind of photographer would: how they would crop the photo, light it and color it. Twelve mindsets for photos are built in, from the Family Photographer and the Darkroom Printer to the Street Photographer and the Portraitist. Your AI picks the one that fits the photo, or you name one, and it tells you which it chose and what it plans to change before it starts.

- `plan_edit`: find the mindset that fits the photo or your words (`op=find`), plan the edit (`op=plan`), and review the result against the plan (`op=review`). For a poster, a flyer, a menu, an ad, a schedule or a book cover, `job=design` plans the page: its words, type and layout. Four mindsets make only designs: the Headliner (posters and events), the Typographer (covers and invitations), the Brand Keeper (ads and brand) and the Wayfinder (menus and information). The Art Director makes any other. A new one needs nothing open, and can be made around a photo. Without Pro, it keeps the checklist, and gives your AI a general plan for a good edit or design instead, with a critique to run and what to check it by.
- `my_mindset`: make a mindset of your own by answering a few questions, in a panel when your AI app shows one. Each is kept as a `.mindset` file in `~/.editmamei/mindsets`; copy the file to share it, or copy one in to use it.

Mindsets work in Photoshop, GIMP and PhotoCraft.

### Photo sets

`edit_set` edits 2 to 20 photos as one set, such as a trip or an event. Your AI edits a hero photo with the mindset, then fits the rest to match it. It works in Photoshop, GIMP or PhotoCraft (`editor=photoshop`, `editor=gimp` or `editor=photocraft`).

### Folder batch

`batch` applies one recipe to a whole folder in Photoshop, GIMP or PhotoCraft, so the per-call cost is paid once instead of once per image. A crop to an aspect keeps the main subject of each photo in the frame and is centered where none is found; the answer says where each crop went.

- `op=preview` reports what would be processed before anything is touched.
- `op=run` does the work in chunks; call it again with `next_offset` until it comes back null.
- `op=export_action` writes the recipe as a Photoshop Action file. An Action holds one crop for every photo, so there it is centered. A Photoshop run given `atn_path` or `source_aspect` works from one Action too, and with a crop it skips and names photos of another aspect.

### Graphics, videos and sound

Your AI writes each piece as a page and Editmamei renders it on your computer.

- `make_graphic`: posters, social posts, title cards and thumbnails. `op=preview` shows the layout; `op=build` makes it a new layered document in Photoshop, GIMP or PhotoCraft, with photos from your open documents and, in Photoshop and PhotoCraft, live text where it can.
- `make_video`: short videos and GIFs, such as an ad, a launch reel or a photo story, rendered frame by frame to MP4 or GIF, with sound tracks mixed in. Its photos can come from Photoshop, GIMP or PhotoCraft, and it also works with no editor at all.
- `make_sound`: music beds, jingles and sound effects, played on recorded instruments or synthesizers, evened out for loudness and written as a WAV file. It needs no editor.

Fonts and recorded instruments are downloaded the first time they are needed, and not in offline mode; see [privacy.md](privacy.md#pro). They are drawn by a render helper that needs a few system parts, which `npx editmamei status` checks; see [troubleshooting](troubleshooting.md#graphics-video-or-sound-dont-render).

### Mark up

`mark_up` opens the photo in a panel where you box an area or tap a spot, so "brighten this bit" means exactly the bit you mean. It needs an AI app that shows interactive panels.

### Warp

`warp_layer` runs in Photoshop and PhotoCraft and covers all of it under one `mode` argument:

- `mode=style`: the built-in warp styles.
- `mode=mesh`: a custom mesh that holds one edge pinned while the rest lifts, bends, or tapers.
- `mode=outline`: give a layer the shape of the current selection, each edge following the matching side of the selection.

### Scripting

- `execute_script`: the escape hatch, arbitrary ExtendScript in Photoshop, or PhotoCraft's own commands, for when no specific tool fits

### Remote control, in Editmamei Desktop

Edit the photos on your computer from your phone or another device, in Editmamei Chat or another AI app. In Editmamei Desktop, sign in under Account with the email you bought Pro with. Remote control then appears on the left: choose the folders to share and turn it on. Photoshop or PhotoCraft does the work on your computer, and the photo files stay there unless you switch on sending them. It needs Windows or a Mac, and the computer has to be on. The edits take no Editmamei credits, there is a monthly limit on how many steps AI apps can take, and the AI in Editmamei Chat uses credits. Setup: [editmamei.com/desktop/remote](https://editmamei.com/desktop/remote). What leaves your computer: [the privacy policy](https://editmamei.com/privacy#remote-control).

---

## Pricing

Pricing and purchase options are at [editmamei.com/desktop/pricing](https://editmamei.com/desktop/pricing): monthly or annual, each covering two devices.
