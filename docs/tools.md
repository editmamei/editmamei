# Tools

Editmamei 2.0 has **one set of tools for every editor**. A tool works the same way in Photoshop and in GIMP: you call `open_photo`, get back a document id such as `ps:1234` or `gimp:3`, and pass it as `document` to every other tool. Where an option exists in only one editor, the tool says so when you call it.

**57 tools in all: 47 in Community and 10 in Pro.** They are grouped below into seven families. The [pro-features page](pro-features.md) explains what each edition includes.

Three ways to learn a tool's fields:

- `status` lists which editors are connected, the open documents, and every tool by family.
- `tool_guide tool=<name>` shows one tool's fields, its ops, which editor runs each op, and an example call.
- `tools/list` returns every tool's full schema.

If you used the `ps_*` or `gimp_*` names from earlier versions, [old-tool-names.md](old-tool-names.md) maps every old name to its tool and lists the fields that moved. `editmamei migrate --scan <file or folder>` finds the old names your own files still use.

In the tables, **Editors** says where an op runs. Where it says Photoshop or GIMP only, the tool's other ops may still run in both.

## Help

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `status` | Which editors are connected, their versions, the open documents, and the tool catalog. Call it first. | Community | Both |
| `tool_guide` | How to call a tool: fields, ops, an example and a sample result. | Community | Both |
| `report_problem` | Writes an anonymized diagnostic bundle to your Downloads folder to attach to a bug report. | Community | None needed |

## Photos

Open, view, size and save a photo.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `open_photo` | Opens an image file and returns its document id. Photoshop opens a camera raw file as a 16-bit raw smart object. | Community | Both |
| `close_photo` | Closes a document. Photoshop can save over the file it came from first, only if this session wrote that file. | Community | Both |
| `new_canvas` | Makes a new, empty document. | Community | Both |
| `inspect` | Reads documents, layers, one layer, history, the selection and installed fonts. | Community | Both. Photoshop only: file metadata and smart object details. |
| `preview` | A JPEG of the whole document or one region, so the AI can check its work by eye. | Community | Both |
| `export_photo` | Writes a file. The extension picks the format: Photoshop writes JPEG, PNG, PDF and PSD; GIMP writes JPEG, PNG, WebP, TIFF, PDF, PSD and its own XCF. | Community | Both |
| `history` | `undo` and `redo` (Photoshop), and `checkpoint`, `restore` and `delete` for restore points. GIMP has no undo, so it uses checkpoints. | Community | Both. Undo and redo: Photoshop only. |
| `crop` | Crops to a rectangle, or to an aspect ratio. | Community | Both |
| `resize` | Resamples the whole document to a new pixel size. | Community | Both |
| `canvas_size` | Adds space around the image or trims it, without scaling. | Community | Both |
| `transform_image` | Rotates (any angle, to straighten a horizon) or flips the whole document. | Community | Both |
| `convert_mode` | Changes color mode, bit depth, or both. | Community | Both |
| `get_histogram` | Per-channel tone numbers: mean, spread, median, percentiles, clipping and the 256-value histogram. | Community | Both |
| `compare` | Measures parts of the image against each other: `regions` (both), `before_after` (GIMP only) and `layer_to_region` (Photoshop only). | Community | Both |
| `list_folder` | Lists the names, kinds and sizes in one folder, never file contents, so you can point your AI at a folder. | Community | None needed |
| `mark_up` | Marks up the photo, in AI apps that show interactive panels. | Pro | |

## Editing

Change what is in the photo.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `select` | Makes a selection that confines every later edit. Shapes, color range, magic wand and a layer's pixels in both editors. Photoshop also does `subject`, `sky`, `object` (a box from `find_objects`), `named_object` (by label, such as "person" or "dog"), luminance range, skin tones, focus area and out of gamut. | Community | Both. AI modes: Photoshop only. |
| `modify_selection` | Feather, expand, contract, border and smooth the selection. `harden` is GIMP only. `grow`, `similar`, `refine_edge` and `transform` are Photoshop only. | Community | Both |
| `saved_selection` | Saves the selection under a name and loads, duplicates, lists or deletes it later. | Community | Both |
| `selection_preview` | Shows the selection as an image, to check it before editing through it. | Community | Both |
| `add_adjustment` | One editable tone or color adjustment: curves, levels, exposure, brightness and contrast, hue and saturation, color balance, vibrance, saturation, color temperature, black and white, photo filter, invert, clarity and channel mixer. A Photoshop adjustment layer, or a live filter in GIMP. Photoshop also has posterize, threshold, gradient map, selective color and color lookup. | Community | Both |
| `add_effect` | One effect: blurs, sharpening, noise, noise reduction, vignette and shadows/highlights in both editors. Photoshop adds many more (high pass, pixelate, stylize, render, distort and others) and keeps them editable as Smart Filters. | Community | Both |
| `manage_filters` | Lists, shows, hides and removes a layer's editable effects. `set_blend` is Photoshop only. | Community | Both |
| `bake` | Turns a layer's live effects into plain pixels. | Community | Both. `new_layer`: Photoshop only. |
| `layer` | Creates, duplicates, deletes, renames and reorders layers; sets opacity, blend mode, visibility and locking; merges, flattens and groups. | Community | Both. Stamp visible, merge visible, ungroup and rasterize: Photoshop only. |
| `layer_mask` | Creates, inverts, applies and deletes a layer mask, or builds a gradient mask. | Community | Both |
| `layer_style` | Adds, changes and removes drop and inner shadows, outer and inner glows, strokes and color overlays. GIMP applies shadow, glow and outline as editable filters. | Community | Both |
| `smart_object` | Wraps a layer in a smart object so filters stay editable. | Community | Photoshop only |
| `transform_layer` | Moves, scales, fits, rotates, flips, skews or free-transforms one layer. `distort` onto a selection is Photoshop only. | Community | Both |
| `place_image` | Adds an image file as a new layer. | Community | Both |
| `apply_image` | Photoshop's Apply Image and Calculations: luminosity blends and masks built from channel math. | Community | Photoshop only |
| `retouch` | Repairs from the photo's own pixels: content-aware `fill`, `patch` and `move`, plus `generative_remove`. Give `object` instead of an area to remove a thing by name. | Community | Photoshop only |
| `find_objects` | Finds faces and everyday objects and returns each one's box, computed on your computer. | Community | Photoshop only |
| `read_scene` | Measures the scene: object and face boxes, the horizon, and shadow, midtone and highlight zones, computed on your computer. | Community | Photoshop only |
| `develop` | Camera Raw as one editable call (`adjust_layer`, `read_layer`), a raw file's own settings (`adjust_file`, `read_file`), and `open_raw`, which develops a raw file into a new document. | Community | `open_raw`: both. The rest: Photoshop only. |
| `relight` | Adds one to three lights with Photoshop's Relight. `preview` is free; `render` asks first and spends Adobe generative credits. Needs Photoshop 28 or later. | Community | Photoshop only |
| `replace_sky` | Replaces the sky with a built-in sky or your own image, in an editable group. | Community | Photoshop only |
| `match_layer` | Pulls a pasted layer's color and tone toward the pixels around it, with editable curves. | Community | GIMP only |
| `warp_layer` | Warps a layer with a preset style, a custom mesh, or the outline of a selection. | Pro | Photoshop only |

## Design

Text, shapes, paths, guides and fills.

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `text` | Creates or changes a live text layer: words, font, size, color and alignment. `on_object` sets text over a named object, sized to its width. | Community | Both. `on_object` and warp: Photoshop only. |
| `fill` | Paints a color, or adds an editable color or gradient fill layer. | Community | Both |
| `shape` | Draws a vector rectangle, ellipse or line. | Community | Photoshop only |
| `path` | Makes paths from points or a selection, turns them back into selections, strokes and fills them. | Community | Photoshop only |
| `guides` | Adds or clears guides for a person who opens the file in Photoshop. | Community | Photoshop only |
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
| `plan_edit` | Finds the mindset that fits the photo or your words (`find`), plans the edit with it (`plan`), and reviews the result (`review`). | Pro | Both |
| `my_mindset` | Builds, saves, lists, shows and deletes your own mindsets, kept as `.mindset` files. | Pro | Both |
| `edit_set` | Edits 2 to 20 photos as one set: a hero photo first, then the rest fitted to match. | Pro | Both |

## Automation

| Tool | What it does | Edition | Editors |
| --- | --- | --- | --- |
| `run_steps` | Runs up to 25 tool calls in order, in one round trip. | Community | Both |
| `actions` | Lists your recorded Photoshop Actions and plays one by name. Follows the allow-code setting, because an Action can hold a script step. | Community | Photoshop only |
| `batch` | Runs one recipe (crop to an aspect, resize, color mode, flip, rotate) over a list of photos or a folder, then exports each. Photoshop runs it in its own batch loop. `preview` reports what would happen first. | Pro | Both |
| `execute_script` | The escape hatch: runs ExtendScript when no tool fits. | Pro | Photoshop only |

## GIMP

GIMP uses the same tools. What it covers, what it can't do yet, and how it is detected: [gimp.md](gimp.md).
