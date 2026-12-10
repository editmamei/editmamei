# Test-only bridge for tests/gimp-live. GimpSession runs this in place of the shipped ops.py (its
# `opsPyPath` option); it loads the real bridge first, then adds ops the shipped bridge
# deliberately does not expose: loading/exporting a mask as a PGM file, and building fixture
# state (a layer group, a leftover selection, a filter the ledger knows nothing about) that no
# gimp_* tool can create. None of this ships: scripts/copy-gimp-bridge.ts stages only the files
# under src/backends/gimp/bridge/.
#
# Exec'd by session.ts's batch line exactly like ops.py, so EM_GIMP_OPS names THIS file. The real
# ops.py finds its sibling lib.py through EM_GIMP_OPS, so that is repointed before the exec.
# A Flatpak session runs a copy of this file from the session folder, so the real ops.py comes from
# EM_GIMP_TEST_REAL_OPS (set by support.ts), falling back to the path relative to this file.

import os
import time

_here = os.path.dirname(os.path.abspath(os.environ['EM_GIMP_OPS']))
_real_ops = os.environ.get('EM_GIMP_TEST_REAL_OPS') or os.path.normpath(
    os.path.join(_here, '..', '..', '..', 'src', 'backends', 'gimp', 'bridge', 'ops.py')
)
os.environ['EM_GIMP_OPS'] = _real_ops
with open(_real_ops, encoding='utf-8') as _fh:
    exec(_fh.read(), globals())


def op_test_select_mask(args):
    """Load an 8-bit PGM (image size, >=128 = selected) into a named channel and leave it as the
    active selection."""
    img = _image(args)
    with open(lib.require(args, 'mask_path'), 'rb') as fh:
        w, h, data = lib.read_pgm(fh.read())
    if (w, h) != (img.get_width(), img.get_height()):
        raise ValueError('mask is %dx%d, image is %dx%d' % (w, h, img.get_width(), img.get_height()))
    name = args.get('name', 'Mask')
    _refuse_mask_in_use(img, name)
    ch = _replace_named_channel(img, name, w, h)
    buf = ch.get_buffer()
    buf.set(Gegl.Rectangle.new(0, 0, w, h), "Y' u8", data)
    buf.flush()
    ch.update(0, 0, w, h)
    img.select_item(Gimp.ChannelOps.REPLACE, ch)
    _drop_proxies(img.get_id())
    selected = sum(1 for b in data if b >= 128)
    return {'channel': name, 'selected_pixels': selected, 'fraction': round(selected / len(data), 4)}


def op_test_export_mask(args):
    """Write the active selection (default) or a named channel as an 8-bit PGM."""
    img = _image(args)
    path = lib.require(args, 'path')
    channel = args.get('channel')
    src = img.get_selection() if channel in (None, 'selection') else _require_channel(img, channel)
    w, h = img.get_width(), img.get_height()
    data = src.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    with open(path, 'wb') as fh:
        fh.write(lib.write_pgm(w, h, data))
    return {'path': path, 'width': w, 'height': h}


def op_test_select_rect(args):
    """Leave a rectangular selection active, as a GUI-saved .xcf can arrive with one."""
    img = _image(args)
    img.select_rectangle(
        Gimp.ChannelOps.REPLACE,
        float(args['x']), float(args['y']), float(args['width']), float(args['height']),
    )
    return {'selection_empty': Gimp.Selection.is_empty(img)}


def op_test_selection_empty(args):
    return {'selection_empty': Gimp.Selection.is_empty(_image(args))}


def op_test_wrap_in_group(args):
    """Put a copy of the top layer inside a new layer group, above it: group 'Group' containing
    layer 'Nested'. A filter on 'Nested' lives below the top level of img.get_layers()."""
    img = _image(args)
    base = img.get_layers()[0]
    group = Gimp.GroupLayer.new(img, 'Group')
    img.insert_layer(group, None, 0)
    nested = Gimp.Layer.new_from_drawable(base, img)
    nested.set_name('Nested')
    img.insert_layer(nested, group, 0)
    _drop_proxies(img.get_id())  # cached proxies predate these layers
    return {'layers': [l.get_name() for l in _all_layers(img)]}


def op_test_add_foreign_filter(args):
    """Append a filter directly, with no ledger record: what a filter added in the GIMP GUI looks
    like to the bridge. `props` maps GEGL property names to plain values."""
    img = _image(args)
    layer = _layer(img, args)
    f = Gimp.DrawableFilter.new(layer, lib.require(args, 'operation'), args.get('name', 'Foreign'))
    cfg = f.get_config()
    for key, value in (args.get('props') or {}).items():
        cfg.set_property(key, value)
    Gimp.Selection.none(img)
    layer.append_filter(f)
    return {'filter_id': f.get_id(), 'name': f.get_name()}


def op_test_metadata_tag(args):
    """One tag from the metadata GIMP loaded with the image (None when absent): proves a fixture's
    metadata actually reached GIMP, so a stripped export means something."""
    md = _image(args).get_metadata()
    tag = lib.require(args, 'tag')
    if md is None:
        return {'value': None}
    for getter in ('try_get_tag_string', 'get_tag_string'):
        fn = getattr(md, getter, None)
        if fn is None:
            continue
        try:
            return {'value': fn(tag)}
        except Exception:
            continue
    return {'value': None}


def op_test_proxy_filter_count(args):
    """How many filters sit on the cached preview proxy's own layers (group children included).
    The proxy must be filter-free -- the document's filters are mirrored onto a copy of it per
    render -- so anything above 0 is a filter the proxy builder missed."""
    img = _image(args)
    proxy = _proxy(img, lib.validate_max_px(int(args.get('max_px', 1024))))
    return {'filters': sum(len(layer.get_filters()) for layer in _all_layers(proxy))}


def op_test_proxy_ids(args):
    """The image ids of every live preview proxy the bridge holds."""
    return {'ids': [p.get_id() for p in PROXIES.values() if p.is_valid()]}


def _pick_a_font():
    """`Gimp.context_get_font()`, falling back to the first of `Gimp.fonts_get_list('')` (both
    verified live) -- observed live that the context font can read None under concurrent load (a
    fresh gimp-console still building its font cache while several others start at once), so a
    single reliance on the context alone is flaky. Retries briefly (the font list itself can still
    be loading, not just the context default) before giving up."""
    font = Gimp.context_get_font()
    if font is not None:
        return font
    for _ in range(20):
        fonts = Gimp.fonts_get_list('')
        if fonts:
            return fonts[0]
        time.sleep(0.25)
    return None


def op_test_add_text_layer(args):
    """Insert a real text layer at the top of the stack -- what `describe`'s `is_text_layer` flag
    is meant to catch, exercised against the real thing rather than only a plain pixel layer
    (which always reads False). `Gimp.TextLayer.new` needs a `Gimp.Font`, not a font name string
    (verified live) -- `_pick_a_font` supplies one, retrying past a transient None rather than
    failing this whole fixture on it."""
    img = _image(args)
    font = _pick_a_font()
    if font is None:
        raise ValueError(
            'no font available to build the text-layer fixture (GIMP font list empty or never '
            'became ready)'
        )
    layer = Gimp.TextLayer.new(img, args.get('text', 'Hi'), font, 24, Gimp.Unit.pixel())
    img.insert_layer(layer, None, 0)
    _drop_proxies(img.get_id())  # cached proxies predate this layer
    return {'layer_id': layer.get_id(), 'name': layer.get_name()}


def op_test_nest_groups(args):
    """Two levels of group nesting plus a separate empty group -- deep/edge-case structure for
    `describe`'s layer tree: 'Outer' (group) > 'Inner' (group) > 'Deepest' (a copy of the base
    layer), and a sibling 'Empty' group with no children at all."""
    img = _image(args)
    base = img.get_layers()[0]
    outer = Gimp.GroupLayer.new(img, 'Outer')
    img.insert_layer(outer, None, 0)
    inner = Gimp.GroupLayer.new(img, 'Inner')
    img.insert_layer(inner, outer, 0)
    deepest = Gimp.Layer.new_from_drawable(base, img)
    deepest.set_name('Deepest')
    img.insert_layer(deepest, inner, 0)
    empty = Gimp.GroupLayer.new(img, 'Empty')
    img.insert_layer(empty, None, 0)
    _drop_proxies(img.get_id())
    return {'layers': [l.get_name() for l in _all_layers(img)]}


def op_test_build_layer_tree(args):
    """Direct probe of `_build_layer_tree`'s own `max_nodes` cap, bypassing `describe`'s fixed
    MAX_DESCRIBE_LAYER_NODES (2000) -- lets a live test exercise truncation behaviour (the cutoff
    itself, a group left with missing children, and the exactly-full-tree case) against a small
    fixture instead of needing a 2000+-node one."""
    img = _image(args)
    max_nodes = int(lib.require(args, 'max_nodes'))
    layers, truncated, total_nodes = _build_layer_tree(img.get_layers(), max_nodes=max_nodes)
    return {'layers': layers, 'truncated': truncated, 'total_nodes': total_nodes}


def op_test_all_layers_order(args):
    """The name of every layer `_all_layers` visits, in order -- top-of-stack-first, descending
    into each group before moving on to its next sibling."""
    img = _image(args)
    return {'names': [l.get_name() for l in _all_layers(img)]}


def op_test_set_channels_deadline(args):
    """Overrides `CHANNELS_DESCRIBE_DEADLINE_S` for the rest of this session, returning the
    previous value so a test can restore it afterward -- lets a live test force `describe`'s
    `channels` target to stop early without needing dozens of real named channels."""
    global CHANNELS_DESCRIBE_DEADLINE_S
    previous = CHANNELS_DESCRIBE_DEADLINE_S
    CHANNELS_DESCRIBE_DEADLINE_S = float(lib.require(args, 'seconds'))
    return {'previous': previous}


def op_test_apply_raw_effect(args):
    """Drive the REAL `_apply_filter` (not a bypass, unlike `op_test_add_foreign_filter` above)
    through an arbitrary GEGL operation with a trivial passthrough setter -- for proving
    `_append_masked`'s attach-failure guard actually fires from the production create path, not
    just when called directly. `operation` names any GEGL op (bypassing lib.EFFECT_OPERATIONS'
    allow-list entirely); `props` are raw GEGL property names -> values, set verbatim.

    Temporarily registers `_raw_setter` in the SHARED module-level `SETTERS` dict (the real
    ops.py's own dispatch table `_apply_filter`/`_mirror_filters` read for every filter, real
    effects included) and restores whatever was there before in a `finally` -- either the real
    setter, if `operation` is one of the allow-listed ones, or nothing at all, so a probe against
    a real operation name can never leave a throwaway passthrough setter permanently shadowing
    it for the rest of the session."""
    img = _image(args)
    operation = lib.require(args, 'operation')
    props = dict(args.get('props') or {})

    def _raw_setter(cfg, params):
        for key, value in params.items():
            cfg.set_property(key, value)

    previous_setter = SETTERS.get(operation)
    SETTERS[operation] = _raw_setter
    try:
        return _apply_filter(img, args, operation, props, 'Test Raw Effect')
    finally:
        if previous_setter is None:
            SETTERS.pop(operation, None)
        else:
            SETTERS[operation] = previous_setter


def op_test_mirror_unattachable(args):
    """Exercises `_mirror_filters`' catch-and-skip path for an attach refusal directly, rather
    than relying on a real GEGL operation that behaves this way: no operation in the allow-list
    naturally attaches on the source image (proving it can be live at all) yet fails to
    re-attach on the proxy duplicate specifically (gegl:lens-blur, the one operation that DOES
    refuse to attach, refuses identically everywhere, so it can never be live on the source
    either -- see build_lens_blur_params' own comment). Instead, this temporarily replaces the
    module-level `_append_masked` with a stub that raises `gimp_op_failed` for one named filter
    and delegates to the real function for every other one, calls the real (unmodified)
    `_proxy_render`, and restores the original `_append_masked` in a `finally` regardless of
    outcome. `filter_name` names the ledgered filter to sabotage; `max_px` defaults to 1024."""
    img = _image(args)
    target_name = lib.require(args, 'filter_name')
    max_px = int(args.get('max_px', 1024))

    real_append_masked = globals()['_append_masked']

    def _poisoned_append_masked(dst_img, layer, f, mask):
        if f.get_name() == target_name:
            f.delete()
            raise lib.OpError('gimp_op_failed', 'poisoned for test: %s' % target_name)
        return real_append_masked(dst_img, layer, f, mask)

    globals()['_append_masked'] = _poisoned_append_masked
    try:
        dup, unmirrored = _proxy_render(img, max_px)
        dup.delete()
        return {'unmirrored_filters': unmirrored}
    finally:
        globals()['_append_masked'] = real_append_masked


def op_test_force_effect_update_failure(args):
    """Exercises `_apply_planned_effect_transform`'s failure-and-restore path directly: replaces
    SETTERS[operation] with a stub that applies the REAL setter and then raises, on its FIRST
    call only (simulating a live update that partially succeeds -- e.g. `f.update()` failing
    after every `cfg.set_property()` already ran -- not one that never touches the filter at
    all). Every later call behaves normally, so the SAME poisoned setter also serves as the
    restore attempt `_apply_planned_effect_transform` makes with the filter's OLD params,
    round-tripping the live config back for real rather than merely leaving it untouched.
    Restores the real setter in a `finally` regardless of outcome.

    `operation` names the GEGL operation to sabotage (e.g. 'gegl:vignette'); `geometry_op` is
    'rotate' | 'flip' | 'resize'; every other arg is forwarded to that op (image, degrees/
    orientation/width etc.)."""
    operation = lib.require(args, 'operation')
    geometry_op = lib.require(args, 'geometry_op')
    real_setter = SETTERS[operation]
    calls = {'n': 0}

    def _poisoned_setter(cfg, params):
        calls['n'] += 1
        real_setter(cfg, params)
        if calls['n'] == 1:
            raise RuntimeError('poisoned for test: %s' % operation)

    SETTERS[operation] = _poisoned_setter
    try:
        fn = {'rotate': op_rotate, 'flip': op_flip, 'resize': op_resize}[geometry_op]
        return fn(args)
    finally:
        SETTERS[operation] = real_setter


def op_test_add_offset_layer(args):
    """A new, blank layer smaller than the canvas and positioned at an offset -- for proving a
    geometry transform's math for gimp_add_effect's filters uses the OWNING LAYER's own extent
    and position, not the canvas's, even when the layer doesn't span the whole canvas. `width`/
    `height`/`x`/`y` are the new layer's size and position in document pixels; `name` labels it
    (target it afterward via `effect`'s own `layer` argument)."""
    img = _image(args)
    width, height = int(lib.require(args, 'width')), int(lib.require(args, 'height'))
    x, y = int(lib.require(args, 'x')), int(lib.require(args, 'y'))
    name = args.get('name', 'Offset')
    layer = Gimp.Layer.new(
        img, name, width, height, Gimp.ImageType.RGB_IMAGE, 100.0, Gimp.LayerMode.NORMAL
    )
    img.insert_layer(layer, None, 0)
    layer.fill(Gimp.FillType.WHITE)
    layer.set_offsets(x, y)
    _drop_proxies(img.get_id())
    return {'layer': layer.get_name(), 'width': layer.get_width(), 'height': layer.get_height()}


def op_test_ledger_dump(args):
    """The editmamei-filters ledger's own filter names, read directly via `_ledger_get` -- NOT
    through `op_list_filters`, which also reports "readback" (foreign, unledgered) filters found
    by walking the layer's live filter stack. A test proving "no phantom filter was ledgered"
    needs to see the ledger's OWN contents specifically: `op_list_filters` reporting zero filters
    is also what a bare `layer.get_filters()` returning empty would produce, which doesn't by
    itself rule out a stray ledger record for a filter that no longer exists."""
    filters, _unknown = _ledger_get(_image(args))
    return {'names': sorted(filters.keys())}


def op_test_strip_ledger_type(args):
    """Rewrites every ledger record as a pre-`type` build would have written it (no `type` key),
    to stand in for a document saved before gimp_add_effect stored one."""
    img = _image(args)
    filters, unknown = _ledger_get(img)
    for rec in filters.values():
        rec.pop('type', None)
    _ledger_put(img, filters, unknown)
    return {'names': sorted(filters.keys())}


_TEST_IMAGE_BASE_TYPES = {
    'rgb': Gimp.ImageBaseType.RGB,
    'gray': Gimp.ImageBaseType.GRAY,
    'indexed': Gimp.ImageBaseType.INDEXED,
}


def op_test_new_image(args):
    """A bare, empty image (no layers) of the given base type ('rgb'/'gray'/'indexed') -- a direct
    bridge-level fixture for tests that need a grayscale or indexed image to test against, with no
    tool-level indirection in the way."""
    base = args.get('base_type', 'rgb')
    if base not in _TEST_IMAGE_BASE_TYPES:
        raise ValueError('base_type must be one of %s' % sorted(_TEST_IMAGE_BASE_TYPES))
    img = Gimp.Image.new(8, 8, _TEST_IMAGE_BASE_TYPES[base])
    return {'image': img.get_id()}


def op_test_split_image(args):
    """A two-color image split at the horizontal midpoint (left `color_a`, right `color_b`, each a
    `#rrggbb` hex) -- a bridge-level fixture for color_range/magic_wand sample-point tests across
    base types no gimp_* tool can reach directly ('indexed' has no tool-level route in OR out at
    all: `gimp_create_document` only offers rgb/grayscale, `gimp_convert_image_mode` refuses an
    indexed source outright). Always painted in RGB first, then converted -- GIMP has no fill
    primitive that paints indexed pixels by an arbitrary RGB color directly, since a fill has to
    land on a palette entry that may not exist yet."""
    width, height = int(args.get('width', 64)), int(args.get('height', 64))
    base = args.get('base_type', 'rgb')
    if base not in _TEST_IMAGE_BASE_TYPES:
        raise ValueError('base_type must be one of %s' % sorted(_TEST_IMAGE_BASE_TYPES))
    color_a = Gegl.Color.new(lib.validate_hex_color('color_a', args.get('color_a', '#282828')))
    color_b = Gegl.Color.new(lib.validate_hex_color('color_b', args.get('color_b', '#dcdcdc')))
    half = width // 2
    img = Gimp.Image.new(width, height, Gimp.ImageBaseType.RGB)
    try:
        layer = Gimp.Layer.new(img, 'split', width, height, Gimp.ImageType.RGB_IMAGE, 100.0,
                               Gimp.LayerMode.NORMAL)
        img.insert_layer(layer, None, 0)
        Gimp.context_push()
        try:
            img.select_rectangle(Gimp.ChannelOps.REPLACE, 0, 0, half, height)
            Gimp.context_set_foreground(color_a)
            layer.edit_fill(Gimp.FillType.FOREGROUND)
            img.select_rectangle(Gimp.ChannelOps.REPLACE, half, 0, width - half, height)
            Gimp.context_set_foreground(color_b)
            layer.edit_fill(Gimp.FillType.FOREGROUND)
        finally:
            Gimp.context_pop()
        Gimp.Selection.none(img)
        if base == 'gray':
            img.convert_grayscale()
        elif base == 'indexed':
            img.convert_indexed(Gimp.ConvertDitherType.NONE, Gimp.ConvertPaletteType.GENERATE, 8,
                                False, False, '')
    except Exception:
        img.delete()
        raise
    return {'image': img.get_id(), 'width': width, 'height': height, 'half': half}


def op_test_gray_bytes_image_leak(args):
    """Exercises `_gray_bytes_image`'s own cleanup directly: forces the layer build that happens
    AFTER its temp image is created to fail, by swapping `Gimp.Layer.new` for a stub that raises
    (restored in `finally`). A corrupt-pixel-data approach was considered and rejected -- handing
    GEGL a wrong-length buffer risks a native crash instead of a clean Python exception, where this
    sabotages a call GIMP never reaches with bad data at all. Reports whether a new image was left
    open afterward."""
    before = {i.get_id() for i in Gimp.get_images()}
    real_layer_new = Gimp.Layer.new

    def _boom(*_a, **_kw):
        raise RuntimeError('forced failure for the leak test')

    Gimp.Layer.new = _boom
    try:
        raised = False
        try:
            _gray_bytes_image(bytes(64), 8, 8)
        except RuntimeError:
            raised = True
    finally:
        Gimp.Layer.new = real_layer_new
    after = {i.get_id() for i in Gimp.get_images()}
    return {'raised': raised, 'leaked_images': sorted(after - before)}


def op_test_build_no_alpha_gap_xcf(args):
    """A 64x64 RGB .xcf with two NO-ALPHA layers covering only part of the canvas (the top half,
    and the bottom-right quarter), leaving the bottom-left quarter uncovered by either -- for
    testing that `load_mask`'s own explicit black background layer (not GIMP's own flatten
    default) fills the gap a multi-layer, alpha-less source leaves uncovered. No gimp_* tool can
    build a layer with no alpha channel at all (`gimp_layer op=create` always adds one, verified
    live: `_LAYER_CAPABLE_BASE_TYPES` only offers RGBA/GRAYA)."""
    path = lib.require(args, 'path')
    img = Gimp.Image.new(64, 64, Gimp.ImageBaseType.RGB)
    try:
        top = Gimp.Layer.new(img, 'top-half', 64, 32, Gimp.ImageType.RGB_IMAGE, 100.0,
                             Gimp.LayerMode.NORMAL)
        img.insert_layer(top, None, 0)
        top.set_offsets(0, 0)
        top.fill(Gimp.FillType.WHITE)
        corner = Gimp.Layer.new(img, 'bottom-right', 32, 32, Gimp.ImageType.RGB_IMAGE, 100.0,
                                Gimp.LayerMode.NORMAL)
        img.insert_layer(corner, None, 1)
        corner.set_offsets(32, 32)
        corner.fill(Gimp.FillType.WHITE)
        if not Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(path), None):
            raise lib.OpError('gimp_op_failed', 'could not save the no-alpha-gap test fixture')
    finally:
        img.delete()
    return {'path': path}


def op_test_reorder_without_dropping_proxy(args):
    """Swaps the image's two topmost layers WITHOUT calling `_drop_proxies` -- deliberately
    bypasses the proxy-invalidation discipline every real structural op in ops.py follows, so a
    live test can confirm `_mirror_filters`'s own (name, is_group) structural guard actually
    fires against a stale, now-mismatched proxy instead of silently mis-rendering."""
    img = _image(args)
    layers = img.get_layers()
    if len(layers) < 2:
        raise ValueError('test_reorder_without_dropping_proxy needs at least 2 top-level layers')
    img.reorder_item(layers[1], None, 0)
    return {'reordered': [l.get_name() for l in img.get_layers()]}


def op_test_add_layer_mask(args):
    """Attach a REAL GIMP layer mask (`Gimp.Layer.create_mask` + `add_mask`) to the target layer
    and paint the LEFT HALF of it black (hidden), leaving the right half at the mask's own WHITE
    default (visible) -- the test probe for proving a layer's own mask transforms along with it
    through `Item.transform_*` (`gimp_transform_layer`), with a half-hidden pattern a plain
    `gimp_layer_mask` would not produce."""
    img = _image(args)
    layer = _layer(img, args)
    mask = layer.create_mask(Gimp.AddMaskType.WHITE)
    layer.add_mask(mask)
    ok, ox, oy = layer.get_offsets()
    x0, y0 = (ox if ok else 0), (oy if ok else 0)
    w, h = layer.get_width(), layer.get_height()
    img.select_rectangle(Gimp.ChannelOps.REPLACE, x0, y0, w / 2.0, h)
    Gimp.context_push()
    try:
        Gimp.context_set_foreground(Gegl.Color.new('black'))
        mask.edit_fill(Gimp.FillType.FOREGROUND)
    finally:
        Gimp.context_pop()
    Gimp.Selection.none(img)
    _drop_proxies(img.get_id())
    return {'mask_id': mask.get_id()}


def op_test_set_layer_lock(args):
    """Sets lock-position and/or lock-content on the target layer -- no shipped gimp_* tool
    exposes either; a real-GIMP probe for `_refuse_if_layer_locked`'s own refusal path, which a
    locked layer exercises (GIMP silently no-ops a transform on one rather than raising)."""
    img = _image(args)
    layer = _layer(img, args)
    if args.get('lock_position') is not None:
        layer.set_lock_position(bool(args['lock_position']))
    if args.get('lock_content') is not None:
        layer.set_lock_content(bool(args['lock_content']))
    return {'lock_position': layer.get_lock_position(), 'lock_content': layer.get_lock_content()}


def op_test_tag_text_box(args):
    """Attaches the boxed-text tag to a text layer without putting it in box mode: the state a
    layer reaches when it is switched back to dynamic in GIMP, or when a file made elsewhere
    carries the tag. No shipped tool can produce it."""
    img = _image(args)
    layer = _layer(img, args)
    _text_mark_boxed(layer)
    return {'tagged': _text_is_boxed(layer)}


def op_test_layer_bounds(args):
    """A layer's own {x, y, width, height} directly -- `gimp_inspect what=layers` reports
    offsets but not width/height, so a live test that needs to read a layer's current bounds
    WITHOUT mutating anything (unlike every real gimp_transform_layer op) goes through this
    instead."""
    img = _image(args)
    layer = _layer(img, args)
    ok, x, y = layer.get_offsets()
    return {
        'x': x if ok else None, 'y': y if ok else None,
        'width': layer.get_width(), 'height': layer.get_height(),
    }


def op_test_drop_proxies(args):
    """Drop the image's cached preview proxies, so the next render rebuilds them from scratch."""
    _drop_proxies(_image(args).get_id())
    return {'dropped': True}


def op_test_raw_loaders(args):
    """The installed raw-develop loaders GIMP registered (darktable, RawTherapee): with one, GIMP
    hands a raw file to that editor's own window, which a headless session cannot close."""
    names = Gimp.get_pdb().query_procedures(
        '^file-(darktable|rawtherapee)-.*-load$', '', '', '', '', '', '', ''
    )
    return {'loaders': sorted(names)}


OPS.update({
    'test_raw_loaders': op_test_raw_loaders,
    'test_drop_proxies': op_test_drop_proxies,
    'test_proxy_filter_count': op_test_proxy_filter_count,
    'test_proxy_ids': op_test_proxy_ids,
    'test_metadata_tag': op_test_metadata_tag,
    'test_nest_groups': op_test_nest_groups,
    'select_mask': op_test_select_mask,
    'export_mask': op_test_export_mask,
    'test_select_rect': op_test_select_rect,
    'test_selection_empty': op_test_selection_empty,
    'test_wrap_in_group': op_test_wrap_in_group,
    'test_add_foreign_filter': op_test_add_foreign_filter,
    'test_add_text_layer': op_test_add_text_layer,
    'test_build_layer_tree': op_test_build_layer_tree,
    'test_all_layers_order': op_test_all_layers_order,
    'test_set_channels_deadline': op_test_set_channels_deadline,
    'test_new_image': op_test_new_image,
    'test_split_image': op_test_split_image,
    'test_reorder_without_dropping_proxy': op_test_reorder_without_dropping_proxy,
    'test_apply_raw_effect': op_test_apply_raw_effect,
    'test_mirror_unattachable': op_test_mirror_unattachable,
    'test_force_effect_update_failure': op_test_force_effect_update_failure,
    'test_add_offset_layer': op_test_add_offset_layer,
    'test_ledger_dump': op_test_ledger_dump,
    'test_strip_ledger_type': op_test_strip_ledger_type,
    'test_gray_bytes_image_leak': op_test_gray_bytes_image_leak,
    'test_build_no_alpha_gap_xcf': op_test_build_no_alpha_gap_xcf,
    'test_add_layer_mask': op_test_add_layer_mask,
    'test_layer_bounds': op_test_layer_bounds,
    'test_tag_text_box': op_test_tag_text_box,
    'test_set_layer_lock': op_test_set_layer_lock,
})


def op_test_save_unstripped(args):
    """Saves the live image to `path` through plain file_save (no metadata stripping), so a
    fixture can carry the image's own metadata into a format the bridge's export refuses."""
    img = _image(args)
    ok = Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(args['path']), None)
    return {'ok': bool(ok)}


def op_test_set_orientation_tag(args):
    """Sets Exif.Image.Orientation on the live image's own metadata."""
    img = _image(args)
    md = img.get_metadata()
    md.try_set_tag_string('Exif.Image.Orientation', str(args['value']))
    img.set_metadata(md)
    return {'ok': True}


OPS['test_save_unstripped'] = op_test_save_unstripped
OPS['test_set_orientation_tag'] = op_test_set_orientation_tag


def op_test_set_text_markup(args):
    """Replaces a text layer's content with Pango `markup` (per-character styling, as GIMP's GUI
    stores it), so a live test can check how gimp_text treats a styled layer."""
    img = _image(args)
    layer = Gimp.Item.get_by_id(int(args['layer_id']))
    if layer is None or not layer.is_text_layer():
        raise ValueError('test_set_text_markup needs a text layer_id')
    layer.set_markup(args['markup'])
    return {'ok': bool(layer.get_markup()), 'image': img.get_id()}


OPS['test_set_text_markup'] = op_test_set_text_markup


def op_test_lock_layer(args):
    """Lock a layer's pixels (`lock_content`), as the GUI's lock toggle does."""
    img = _image(args)
    layer = _layer(img, args)
    layer.set_lock_content(bool(args.get('locked', True)))
    return {'layer_id': layer.get_id(), 'locked': layer.get_lock_content()}


def op_test_layer_mask_stats(args):
    """Whether the layer has a layer mask and, if so, its size and how many mask pixels are fully
    on, fully off, and in between (a feathered edge)."""
    img = _image(args)
    layer = _layer(img, args)
    mask = layer.get_mask()
    if mask is None:
        return {'has_mask': False}
    w, h = layer.get_width(), layer.get_height()
    data = mask.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    on = data.count(255)
    off = data.count(0)
    return {'has_mask': True, 'width': w, 'height': h, 'on': on, 'off': off,
            'partial': len(data) - on - off}


OPS['test_lock_layer'] = op_test_lock_layer
OPS['test_layer_mask_stats'] = op_test_layer_mask_stats


def op_test_match_fail_second_curve(args):
    """Runs match_layer with the second curves filter failing, so a live test can check that a
    partial set is removed rather than left as a colour cast."""
    global _apply_filter
    original = _apply_filter
    calls = {'n': 0}

    def failing(*a, **kw):
        calls['n'] += 1
        if calls['n'] == 2:
            raise lib.OpError('gimp_op_failed', 'injected failure on the second curve')
        return original(*a, **kw)

    _apply_filter = failing
    try:
        return op_match_layer(args)
    finally:
        _apply_filter = original


OPS['test_match_fail_second_curve'] = op_test_match_fail_second_curve


def op_test_texture_image(args):
    """An image `width` x `height` holding one RGBA layer `layer_width` x `layer_height` at
    (`layer_x`, `layer_y`), filled with a seeded noise texture (`base` +/- `amplitude`, one
    random value per pixel shared by R, G and B), then `dots` ({x, y, radius, value}, image
    pixels) stamped over it. For the retouch tests. `alpha` (default 255) is every pixel's alpha;
    `image` adds the layer to that open image instead of making a new one."""
    import random
    width, height = int(args['width']), int(args['height'])
    lw, lh = int(args.get('layer_width', width)), int(args.get('layer_height', height))
    ox, oy = int(args.get('layer_x', 0)), int(args.get('layer_y', 0))
    base, amp = int(args.get('base', 120)), int(args.get('amplitude', 20))
    rng = random.Random(int(args.get('seed', 1)))
    img = _image(args) if args.get('image') is not None else Gimp.Image.new(
        width, height, Gimp.ImageBaseType.RGB)
    alpha = int(args.get('alpha', 255))
    layer = Gimp.Layer.new(img, args.get('name', 'Texture'), lw, lh, Gimp.ImageType.RGBA_IMAGE,
                           100.0, Gimp.LayerMode.NORMAL)
    img.insert_layer(layer, None, 0)
    layer.set_offsets(ox, oy)
    data = bytearray(lw * lh * 4)
    for y in range(lh):
        for x in range(lw):
            v = max(0, min(255, base + rng.randint(-amp, amp)))
            for dot in args.get('dots', []):
                if (x + ox - dot['x']) ** 2 + (y + oy - dot['y']) ** 2 <= dot['radius'] ** 2:
                    v = int(dot['value'])
            i = (y * lw + x) * 4
            data[i] = data[i + 1] = data[i + 2] = v
            data[i + 3] = alpha
    buf = layer.get_buffer()
    buf.set(Gegl.Rectangle.new(0, 0, lw, lh), "R'G'B'A u8", bytes(data))
    buf.flush()
    layer.update(0, 0, lw, lh)
    return {'image': img.get_id(), 'layer_id': layer.get_id()}


def op_test_brush_state(args):
    """The paint context's brush state, to prove a tool leaves it as it found it."""
    return {
        'brush': Gimp.context_get_brush().get_name(),
        'size': Gimp.context_get_brush_size(),
        'hardness': Gimp.context_get_brush_hardness(),
        'force': Gimp.context_get_brush_force(),
        'angle': Gimp.context_get_brush_angle(),
        'dynamics_enabled': Gimp.context_are_dynamics_enabled(),
        'opacity': Gimp.context_get_opacity(),
    }


OPS['test_texture_image'] = op_test_texture_image
OPS['test_brush_state'] = op_test_brush_state


def op_test_selection_bounds(args):
    """The selection's bounding box (x, y, width, height), or None when nothing is selected."""
    img = _image(args)
    if Gimp.Selection.is_empty(img):
        return {'x': None}
    x1, y1, x2, y2 = Gimp.Selection.bounds(img)[-4:]
    return {'x': x1, 'y': y1, 'width': x2 - x1, 'height': y2 - y1}


OPS['test_selection_bounds'] = op_test_selection_bounds


def op_test_open_image_ids(args):
    """Every image id GIMP holds open, including any internal temporary -- to prove an op's scratch
    image does not outlive it."""
    return {'ids': sorted(i.get_id() for i in Gimp.get_images())}


OPS['test_open_image_ids'] = op_test_open_image_ids


def op_test_assign_linear_profile(args):
    """Assign (not convert) the linear sRGB profile, so the image's pixel values now mean something
    other than sRGB -- for proving an export converts to sRGB."""
    img = _image(args)
    img.set_color_profile(Gimp.ColorProfile.new_rgb_srgb_linear())
    return {'assigned': img.get_color_profile() is not None}


OPS['test_assign_linear_profile'] = op_test_assign_linear_profile



def op_test_gradient_names(args):
    """Names of every gradient GIMP knows, to prove a tool leaves none behind."""
    return {'names': sorted(g.get_name() for g in Gimp.gradients_get_list(None))}


def op_test_context_state(args):
    """The ambient paint/gradient context, to prove a tool leaves it as it found it."""
    def rgba(c):
        return [round(v, 4) for v in c.get_rgba()]
    return {
        'foreground': rgba(Gimp.context_get_foreground()),
        'background': rgba(Gimp.context_get_background()),
        'gradient': Gimp.context_get_gradient().get_name(),
        'reverse': Gimp.context_get_gradient_reverse(),
        'repeat': Gimp.context_get_gradient_repeat_mode().value_nick,
        'blend_space': Gimp.context_get_gradient_blend_color_space().value_nick,
        'opacity': Gimp.context_get_opacity(),
        'paint_mode': Gimp.context_get_paint_mode().value_nick,
    }


OPS['test_gradient_names'] = op_test_gradient_names
OPS['test_context_state'] = op_test_context_state


class _FailOnceModes(dict):
    """lib.FILL_MODES that raises on the first value lookup and then puts the real table back."""

    def __init__(self, real):
        dict.__init__(self, real)
        self.real = real

    def __getitem__(self, key):
        lib.FILL_MODES = self.real
        raise RuntimeError('injected gimp_fill failure')


def op_test_arm_fill_failure(args):
    """Arm a one-shot failure in gimp_fill's last step -- the blend-mode lookup -- which runs after
    the layer is inserted, the gradient is built and the layer mask is attached. Validation only
    tests membership, so it still passes; the next gimp_fill then fails once and the table heals."""
    lib.FILL_MODES = _FailOnceModes(lib.FILL_MODES)
    return {'armed': True}


OPS['test_arm_fill_failure'] = op_test_arm_fill_failure


def op_test_native_render(args):
    """GIMP's own render of the document as it is now (a duplicate, flattened with its live filters,
    or with `keep_alpha` merged onto transparency), to `out_path`: the reference a baked render is
    compared with. `region` [x, y, w, h] crops the render afterwards. Also answers the name GIMP's own
    flatten gives the result."""
    img = _image(args)
    dup = img.duplicate()
    try:
        flat = _merge_visible_onto_transparent(dup) if args.get('keep_alpha') else dup.flatten()
        name = flat.get_name()
        region = args.get('region')
        if region:
            dup.crop(region[2], region[3], region[0], region[1])
        _export_stripped(dup, lib.require(args, 'out_path'))
        return {'name': name, 'width': dup.get_width(), 'height': dup.get_height()}
    finally:
        dup.delete()


def op_test_filter_names(args):
    """Every filter on the image's layers, bottom of each stack first: name, operation, visible."""
    img = _image(args)
    return {'filters': [{'layer': l.get_name(), 'name': f.get_name(), 'operation': f.get_operation_name(),
                         'visible': f.get_visible()}
                        for l in _all_layers(img) for f in reversed(l.get_filters())]}


OPS['test_native_render'] = op_test_native_render
OPS['test_filter_names'] = op_test_filter_names


def op_test_bakeable(args):
    """Whether the bridge can render the image's filters itself (`_bakeable`) rather than leaving it to
    GIMP, and whether it does so for the whole canvas (only with a masked filter, `_baked_flat`)."""
    img = _image(args)
    bakeable = _bakeable(img)
    return {'bakeable': bakeable, 'bakes_whole': bakeable and _masked_filter_visible(img)}


OPS['test_bakeable'] = op_test_bakeable
