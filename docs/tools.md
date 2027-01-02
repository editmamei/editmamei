# Tools

Editmamei 2.0 has **one set of tools for every editor**. A tool works the same way in Photoshop, GIMP and PhotoCraft: you call `open_photo`, get back a document id such as `ps:1234`, `gimp:3` or `pc:1`, and pass it as `document` to every other tool. Where an option exists in only one editor, the tool says so when you call it.

**58 tools in all: 48 in Community and 10 in Pro.** They are grouped below into seven families. The [pro-features page](pro-features.md) explains what each edition includes.

Three ways to learn a tool's fields:

- `status` lists which editors are connected and the open documents.
- `tool_guide` lists every tool by family. `tool_guide tool=<name>` shows one tool's fields, its ops, which editor runs each op, and an example call.
- `tools/list` returns every tool's full schema.

If you used the `ps_*` or `gimp_*` names from earlier versions, [old-tool-names.md](old-tool-names.md) maps every old name to its tool and lists the fields that moved. `editmamei migrate --scan <file or folder>` finds the old names your own files still use.

In the tables, **Editors** says where an op runs. Where a note names fewer editors for some ops, the tool's other ops still run in every editor the cell lists first.

## Help

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `status` | Which editors are connected, their versions, and the open documents. Call it first. | Community | All three |
| `tool_guide` | Every tool by family, or how to call one: fields, ops, an example and a sample result. | Community | All three |
| `report_problem` | Writes an anonymized diagnostic bundle to your Downloads folder to attach to a bug report. | Community | None needed |

## Photos

Open, view, size and save a photo.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `open_photo` | Opens an image file and returns its document id. Photoshop opens a camera raw file as a 16-bit raw smart object. | Community | All three |
| `close_photo` | Closes a document. Photoshop can save over the file it came from first, only if this session wrote that file. | Community | All three |
| `new_canvas` | Makes a new, empty document, to build up layer by layer. | Community | All three |
| `inspect` | Reads documents, layers, one layer, history, the selection and installed fonts. | Community | All three. File metadata and smart object details: Photoshop and PhotoCraft only. |
| `preview` | A JPEG of the whole document or one region, so the AI can check its work by eye. | Community | All three |
| `export_photo` | Writes a file. The extension picks the format: Photoshop writes JPEG, PNG, PDF and PSD; GIMP writes JPEG, PNG, WebP, TIFF, PDF, PSD and its own XCF; PhotoCraft writes JPEG, PNG, WebP, TIFF and PSD. | Community | All three |
| `history` | `undo` and `redo` (Photoshop and PhotoCraft), and `checkpoint`, `restore` and `delete` for restore points. GIMP has no undo, so it uses checkpoints. | Community | All three. Undo and redo: Photoshop and PhotoCraft only. |
| `crop` | Crops to a rectangle, or to an aspect ratio. | Community | All three |
| `resize` | Resamples the whole document to a new pixel size. | Community | All three |
| `canvas_size` | Adds space around the image or trims it, without scaling. | Community | All three |
| `transform_image` | Rotates (any angle, to straighten a horizon) or flips the whole document. | Community | All three |
| `convert_mode` | Changes color mode, bit depth, or both. | Community | All three |
| `get_histogram` | Per-channel tone numbers: mean, spread, median, percentiles, clipping and the histogram. A region comes with its picture and average color. | Community | All three |
| `compare` | Measures parts of the image against each other: `regions` (every editor), `before_after` (GIMP and PhotoCraft) and `layer_to_region` (Photoshop and PhotoCraft). | Community | All three |
| `list_folder` | Finds files in a folder and the folders inside it, by name, date, type or keyword. Says what each photo is (pixel size, date taken, camera, stars, keywords), and can show many of them small in one numbered picture. It never gives a photo's GPS position. | Community | None needed |
| `mark_up` | Marks up the photo, in AI apps that show interactive panels. | Pro | |

## Editing

Change what is in the photo.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `select` | Makes a selection that confines every later edit. Shapes, color range, magic wand, a layer's pixels, `subject`, `sky`, `object` (a box around the thing) and `named_object` (by label, such as "person" or "dog") in every editor. Photoshop and PhotoCraft also do luminance range, skin tones, focus area and out of gamut. | Community | All three |
| `modify_selection` | Feather, expand, contract, border and smooth the selection. `harden` is GIMP and PhotoCraft only. `grow`, `similar`, `refine_edge` and `transform` are Photoshop and PhotoCraft only. | Community | All three |
| `saved_selection` | Saves the selection under a name and loads, duplicates, lists or deletes it later. `import` makes one from a grayscale mask image (PNG), in PhotoCraft only. | Community | All three |
| `selection_preview` | Shows the selection as an image, to check it before editing through it. | Community | All three |
| `add_adjustment` | One editable tone or color adjustment: curves, levels, exposure, brightness and contrast, hue and saturation, color balance, vibrance, saturation, color temperature, black and white, photo filter, invert, clarity and channel mixer. An adjustment layer in Photoshop and PhotoCraft, or a live filter in GIMP. Photoshop and PhotoCraft also have posterize, threshold, gradient map, selective color and color lookup. | Community | All three |
| `add_effect` | One effect: blurs, sharpening, noise, noise reduction, vignette and shadows/highlights in every editor. Photoshop and PhotoCraft add many more (high pass, pixelate, stylize, render, distort and others) and keep them editable as Smart Filters. | Community | All three |
| `manage_filters` | Lists, shows, hides and removes a layer's editable effects. `set_blend` is Photoshop and PhotoCraft only. | Community | All three |
| `bake` | Turns a layer's live effects into plain pixels. | Community | All three. `new_layer`: Photoshop and PhotoCraft only. |
| `layer` | Creates, duplicates, deletes, renames and reorders layers; sets opacity, blend mode, visibility and locking; merges, flattens and groups. | Community | All three. Stamp visible, merge visible, ungroup and rasterize: Photoshop and PhotoCraft only. |
| `layer_mask` | Creates, inverts, applies and deletes a layer mask, or builds a gradient mask. | Community | All three |
| `layer_style` | Adds, changes and removes drop and inner shadows, outer and inner glows, strokes and color overlays. GIMP applies shadow, glow and outline as editable filters. | Community | All three |
| `smart_object` | Wraps a layer in a smart object so filters stay editable. | Community | Photoshop and PhotoCraft |
| `transform_layer` | Moves, scales, fits, rotates, flips, skews or free-transforms one layer. `distort` onto four corners is Photoshop and PhotoCraft only; taking them from the selection is Photoshop only. | Community | All three |
| `place_image` | Adds an image file as a new layer. `cut_out` takes one thing out of a file or another open photo and places it with a mask, sized to fit. | Community | All three |
| `apply_image` | Apply Image and Calculations: luminosity blends and masks built from channel math. | Community | Photoshop and PhotoCraft |
| `retouch` | Repairs from the photo's own pixels: content-aware `fill`, `patch` and `move`, plus `generative_remove`. PhotoCraft also does `heal`, `clone` and `spot_heal`. Give `object` instead of an area to remove a thing by name. | Community | Photoshop and PhotoCraft. `generative_remove`: Photoshop only. `heal`, `clone` and `spot_heal`: PhotoCraft only. |
| `find_objects` | Finds faces and everyday objects and returns each one's box, computed on your computer. | Community | Photoshop and PhotoCraft |
| `read_scene` | Measures the scene: object and face boxes, the horizon, and shadow, midtone and highlight zones, computed on your computer. | Community | Photoshop and PhotoCraft |
| `develop` | Camera Raw as one editable call (`adjust_layer`, `read_layer`), a raw file's own settings (`adjust_file`, `read_file`), and `open_raw`, which develops a raw file into a new document. | Community | `open_raw`: all three. `adjust_layer` and `read_layer`: Photoshop and PhotoCraft. The rest: Photoshop only. |
| `relight` | Adds light. Photoshop uses its Relight for one to three lights: `preview` is free; `render` asks first, spends Adobe generative credits and needs Photoshop 28 or later. PhotoCraft adds one light as an editable filter. | Community | Photoshop and PhotoCraft |
| `replace_sky` | Replaces the sky with a built-in sky or your own image, in an editable group. | Community | Photoshop only |
| `match_layer` | Pulls a pasted layer's color and tone toward the pixels around it, with editable curves. | Community | GIMP and PhotoCraft |
| `warp_layer` | Warps a layer with a preset style, a custom mesh, or the outline of a selection. | Pro | Photoshop and PhotoCraft |

## Design

Text, shapes, paths, brush strokes, guides and fills.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `text` | Creates or changes a live text layer: words, font, size, color and alignment. `on_object` sets text over a named object, sized to its width. | Community | All three. `on_object` and warp: Photoshop only. |
| `fill` | Paints a color, or adds an editable color or gradient fill layer. | Community | All three |
| `shape` | Draws a vector rectangle, ellipse or line. | Community | Photoshop and PhotoCraft |
| `path` | Makes paths from points or a selection, turns them back into selections, strokes and fills them. | Community | Photoshop and PhotoCraft |
| `paint` | Paints one brush stroke along points: brush, pencil, eraser, dodge, burn, sponge, blur, sharpen and smudge. Works on a copy of the layer unless told otherwise. | Community | PhotoCraft only |
| `guides` | Adds or clears guides for a person who opens the file later. | Community | Photoshop and PhotoCraft |
| `make_graphic` | Makes a graphic. | Pro | None needed |

## Video and sound

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `make_video` | Makes a video. | Pro | None needed |
| `make_sound` | Makes a soundtrack. | Pro | None needed |

Graphics, video and sound are drawn by a render helper that needs a few system parts. `npx editmamei status` reports what is missing; see [troubleshooting](troubleshooting.md#graphics-video-or-sound-dont-render).

## Mindsets and looks

Plan and review an edit the way a chosen kind of editor would.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `plan_edit` | Turns what you asked for into a checklist (`plan` with `checklist`), and checks the edit against it in a review and at every save. This part works without Pro. Finds the mindset that fits the photo or your words (`find`), plans the edit with it (`plan`), and reviews the result (`review`). `plan` with `job=design` plans a poster, a flyer or a book cover, also one around a photo. Without Pro it gives a general plan and critique to follow. | Pro | All three |
| `my_mindset` | Builds, saves, lists, shows and deletes your own mindsets, kept as `.mindset` files. | Pro | All three |
| `edit_set` | Edits 2 to 20 photos as one set: a hero photo first, then the rest fitted to match. | Pro | All three |

## Automation

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `run_steps` | Runs up to 25 tool calls in order, in one round trip. | Community | All three |
| `actions` | Lists your recorded Actions and plays one by name. Follows the allow-code setting, because an Action can hold a script step. | Community | Photoshop and PhotoCraft |
| `batch` | Runs one recipe (crop to an aspect, resize, color mode, flip, rotate) over a list of photos or a folder, then exports each. A crop keeps each photo's main subject in the frame where one is found. `preview` reports what would happen first. | Pro | All three |
| `execute_script` | The escape hatch: runs ExtendScript in Photoshop, or PhotoCraft's own commands, when no tool fits. | Pro | Photoshop and PhotoCraft |

## PhotoCraft

PhotoCraft uses the same tools. How it is found, and what it can't do: [photocraft.md](photocraft.md).

## GIMP

GIMP uses the same tools. What it covers, what it can't do yet, and how it is detected: [gimp.md](gimp.md).
