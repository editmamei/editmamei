# Editmamei GIMP bridge: named operations run inside a headless gimp-console session.
#
# session.ts spawns `gimp-console` with ONE fixed batch line (see its
# BATCH_LINE) that calls serve(<session dir>) from this file. serve() never
# returns until told to, so this python-fu-eval process becomes a request
# server inside GIMP with full PDB access, and nothing is installed.
# (`-b -` looks like the obvious route, but gimp-console reads stdin to EOF
# before running anything, so it can't serve interactively.)
#
# Requests are JSON files in <session dir>/rpc. Model-supplied values only
# ever arrive inside those files and are dispatched through OPS below; they
# are never evaluated as code. Images live in GIMP's core and are addressed
# by id.
#
# This file is exec'd by the batch line, not imported as a package, so it has
# no package context of its own — `lib` (the pure, gi-free helpers, unit
# tested standalone via test_lib.py) is imported by adding this file's own
# directory to sys.path first.

import math
import os
import shutil
import sys
import tempfile
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(os.environ['EM_GIMP_OPS'])))
import lib  # noqa: E402  (must follow the sys.path fix-up above)

import gi  # noqa: E402
gi.require_version('Gimp', '3.0')  # noqa: E402
gi.require_version('Gegl', '0.4')  # noqa: E402
from gi.repository import Gimp, Gio, Gegl  # noqa: E402

CHANNELS = {
    'value': Gimp.HistogramChannel.VALUE,
    'red': Gimp.HistogramChannel.RED,
    'green': Gimp.HistogramChannel.GREEN,
    'blue': Gimp.HistogramChannel.BLUE,
}

# Extensions GIMP core has no loader for by default (only with a raw-develop
# plug-in like darktable/RawTherapee/ART installed). Used only to word the
# error when a load actually fails -- the load is always attempted first, so
# an install that DOES have such a plug-in still opens these normally.
RAW_EXTENSIONS = {'.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2', '.pef'}


def _image(args):
    image_id = lib.require(args, 'image')
    gid = lib.gimp_id(image_id)
    if gid is None:
        raise ValueError('no open image with id %s' % image_id)
    img = Gimp.Image.get_by_id(gid)
    if img is None or not img.is_valid():
        raise ValueError('no open image with id %s' % image_id)
    # A preview proxy (see PROXIES below) is an internal, filter-free duplicate this bridge made
    # for itself -- never one a caller could legitimately know the id of (no op ever returns one),
    # so a request naming one is refused the same way an unknown id would be, not treated as a real
    # open document.
    if any(img.get_id() == proxy.get_id() for proxy in PROXIES.values()):
        raise ValueError('no open image with id %s' % image_id)
    return img


def _owning_image(item):
    """`item`'s own image, or None -- a plain wrapper around `Item.get_image()` so every id-based
    membership check below (`_layer`, `_resolve_parent_group`) reads the same way, and so a layer
    that somehow reports no image at all (should not happen for one just returned by GIMP, but
    never trusted blindly) degrades to "not found" rather than an AttributeError."""
    return item.get_image() if item is not None else None


def _layer(img, args):
    """Resolve the layer `args` addresses: `layer_id` (canonical -- GIMP allows duplicate layer
    names, so an id is the only handle that always tells two apart; the id `gimp_inspect`'s layer
    tree and `gimp_layer`'s own results report) takes priority over `layer` (name, searched inside
    groups too); neither given falls back to the selected layer, or the topmost layer if none is
    selected. `layer_id` is checked for IMAGE MEMBERSHIP the same way `_existing_filter` checks a
    filter_id -- a global id lookup could otherwise hand back a layer belonging to a different
    (possibly closed) image and let an op silently touch the wrong document."""
    layer_id = args.get('layer_id')
    if layer_id is not None:
        gid = lib.gimp_id(layer_id)
        layer = Gimp.Layer.get_by_id(gid) if gid is not None else None
        owner = _owning_image(layer)
        if layer is None or owner is None or owner.get_id() != img.get_id():
            raise ValueError('no layer with id %s on image %s' % (layer_id, img.get_id()))
        return layer
    name = args.get('layer')
    if name:
        layer = img.get_layer_by_name(name)  # searches inside layer groups too
        if layer is None:
            raise ValueError('no layer named %r' % name)
        return layer
    selected = img.get_selected_layers()
    return selected[0] if selected else img.get_layers()[0]


def _all_layers(img):
    """Every layer in img, top of stack first, descending into layer groups (a group itself is
    included, then its children). `img.get_layers()` is top-level only, and `_layer` can resolve a
    layer nested inside a group, so every walk over the filter stack goes through this: a filter
    on a nested layer must be listed, mirrored onto the proxy, ledger-tracked, and seen by the
    geometry refusal like any other.

    Walked with an EXPLICIT stack, the same reasoning (and the same shape) as `_build_layer_tree`'s
    own walk: a pathological chain of nested single-child groups would otherwise risk Python's OWN
    recursion limit, not just some cap this function itself imposes (it imposes none -- every
    caller here matters exactly because it doesn't). A group's children are pushed in REVERSE order
    so popping (LIFO) still visits top-of-stack-first -- positional proxy mirroring and other
    callers depend on that exact order, not just on the same set of layers."""
    out = []
    stack = list(reversed(img.get_layers()))
    while stack:
        item = stack.pop()
        out.append(item)
        if item.is_group():
            stack.extend(reversed(item.get_children()))
    return out


def _describe(img):
    return {
        'image': img.get_id(),
        'width': img.get_width(),
        'height': img.get_height(),
        'base_type': img.get_base_type().value_nick,
        'precision': img.get_precision().value_nick,
        'color_profile': _color_profile_info(img),
        'layers': [l.get_name() for l in img.get_layers()],
    }


def _profile_texts(profile):
    """[description, manufacturer, model, copyright], each None when unreadable: positions are
    fixed, since `lib.classify_color_profile` ignores the copyright by position."""
    texts = []
    for getter in ('get_description', 'get_manufacturer', 'get_model', 'get_copyright'):
        try:
            texts.append(getattr(profile, getter)())
        except Exception:
            texts.append(None)
    return texts


def _color_profile_info(img):
    """The image's color space as results report it: `space` (lib.classify_color_profile),
    `name` (the profile's own description, None for the built-in sRGB or a profile the editor
    made, whose internal name says nothing useful), and `wide_gamut` (True when the space holds
    colors sRGB cannot show, so it must travel with the file)."""
    profile = img.get_color_profile()
    texts = None if profile is None else _profile_texts(profile)
    space = lib.classify_color_profile(texts, grayscale=img.get_base_type() == Gimp.ImageBaseType.GRAY)
    name = None
    if texts is not None and not lib.profile_is_editors_own(texts):
        name = next((t for t in texts[:3] if t), None)
    return {'space': space, 'name': name, 'wide_gamut': space in lib.WIDE_GAMUT_SPACES}


def _builtin_profile_for(img):
    if img.get_base_type() == Gimp.ImageBaseType.GRAY:
        return Gimp.ColorProfile.new_d65_gray_srgb_trc()
    return Gimp.ColorProfile.new_rgb_srgb()


def _has_builtin_profile(img):
    """Whether `img` is in the editor's built-in sRGB (or gray with the sRGB curve): no profile of
    its own, or one identical to it. Such an image is written untagged, which every viewer reads
    as sRGB. Anything else is written WITH its profile, or its colors would be read as sRGB."""
    profile = img.get_color_profile()
    return profile is None or profile.is_equal(_builtin_profile_for(img))


def _apply_color_profile(dup, target):
    """Convert `dup` in place for an export `color_profile` target (lib.COLOR_PROFILE_TARGETS).
    Returns the space it was converted FROM, or None when nothing changed ('keep', or already in
    the target space)."""
    if target == 'keep':
        return None
    gray = dup.get_base_type() == Gimp.ImageBaseType.GRAY
    if target == 'srgb':
        dest = _builtin_profile_for(dup)
    elif gray:
        raise ValueError("color_profile %r needs an RGB image; this one is grayscale" % target)
    else:
        dest = Gimp.ColorProfile.new_rgb_adobe()
    current = dup.get_color_profile() or _builtin_profile_for(dup)
    if current.is_equal(dest):
        return None
    before = _color_profile_info(dup)['space']
    if not dup.convert_color_profile(dest, Gimp.ColorRenderingIntent.RELATIVE_COLORIMETRIC, True):
        raise lib.OpError('gimp_op_failed', 'could not convert the image to %s' % target)
    # A file's own sRGB (or gray) profile converted to the built-in one is a re-tag, not a change
    # of space worth reporting.
    return None if before == _color_profile_info(dup)['space'] else before


def _existing_filter(img, args, operation):
    """Look up filter_id AMONG img's own layers -- not just by a global id
    lookup, which would happily hand back a filter that belongs to some
    other open image (or one already closed) and let a re-edit silently
    touch the wrong document."""
    filter_id = int(args['filter_id'])
    for layer in _all_layers(img):
        for f in layer.get_filters():
            if f.get_id() == filter_id:
                if f.get_operation_name() != operation:
                    # Phrased with the tool's own `type` names (lib.OPERATION_TYPES, the merged
                    # adjust+effect inverse), not the raw GEGL op strings -- a caller sent
                    # `type: 'motion_blur'` or similar, not `gegl:motion-blur-linear`, so the
                    # refusal should name what they actually typed. Falls back to the raw
                    # operation name for anything not in that table (there is none today, but a
                    # future op added to one table and not the other must not raise here instead
                    # of just showing an unmapped name).
                    actual = lib.OPERATION_TYPES.get(f.get_operation_name(), f.get_operation_name())
                    expected = lib.OPERATION_TYPES.get(operation, operation)
                    raise ValueError('filter %s is %s, not %s' % (filter_id, actual, expected))
                return f
    raise ValueError('no filter with id %s on image %s' % (filter_id, img.get_id()))


def _channel(args):
    ch = args.get('channel', 'value')
    if ch not in CHANNELS:
        raise ValueError('channel must be one of %s' % sorted(CHANNELS))
    return CHANNELS[ch]


def _level(v, name):
    v = float(v)
    if not 0 <= v <= 255:
        raise ValueError('%s must be within 0..255' % name)
    return v / 255.0


def _composite(img):
    """A full-resolution flattened copy of img, and its one layer. Caller deletes the copy. Every live
    filter is rendered at full size, through `_baked_flat`."""
    return _baked_flat(img)


# Filters whose geometry is a fraction of their layer's own extent (`lib.build_vignette_params`):
# a crop before they render would re-centre them on the cropped area.
_EXTENT_RELATIVE_OPERATIONS = frozenset({'gegl:vignette'})


def _visible_filters(img):
    return [(layer, f) for layer in _all_layers(img) for f in layer.get_filters() if f.get_visible()]


def _bakeable(img):
    """Whether `_baked_flat` can render img's filters itself: an RGB or grayscale image with at least one
    visible filter, each on a pixel layer, with a ledger record of its own operation under a name no
    other visible filter shares, and the channel its mask names. Anything else is left to GIMP's own
    render: a filter made outside this bridge (libgimp cannot read every one's settings back exactly,
    see `_mirror_filters`), any layer group (GIMP renders a group into a buffer of its own at the
    document's precision, which clips the group's combined result before it blends, unless the group
    passes through; the float copy does neither), two filters sharing a name (one record), a mask whose channel is gone, a masked filter on a layer with an alpha
    channel (GIMP fades a filter in through its mask on such a layer in a way a layer mask does not
    reproduce: up to 102 levels apart along a blurred edge, measured), or a layer whose pixels are
    locked (the bake writes into the copy's)."""
    if img.get_base_type() == Gimp.ImageBaseType.INDEXED:
        return False
    if any(layer.is_group() for layer in _all_layers(img)):
        return False
    filters, _unknown = _ledger_get(img)
    visible = _visible_filters(img)
    names = set()
    for layer, f in visible:
        rec = filters.get(f.get_name())
        if not rec or rec.get('operation') != f.get_operation_name() or f.get_name() in names:
            return False
        if layer.get_lock_content():
            return False
        mask = rec.get('params', {}).get('mask')
        if mask and (_find_channel(img, mask) is None or layer.has_alpha()):
            return False
        names.add(f.get_name())
    return bool(visible)


def _masked_filter_visible(img):
    """Whether some visible filter is confined to a mask (its ledger record names a channel). Only
    then does the bake beat GIMP on a whole-canvas render: GIMP runs a masked filter over the whole
    layer, the bake only over its mask's box. Without one the two do the same work, and the bake
    pays for its float copy on top (measured on one core, 12 MP: five light unmasked adjustments
    2.4 s GIMP, 3.2 s baked; a heavy unmasked stack 78 s both ways; the same stack masked 83 s
    GIMP, 22 s baked)."""
    filters, _unknown = _ledger_get(img)
    return any((filters.get(f.get_name()) or {}).get('params', {}).get('mask')
               for _layer, f in _visible_filters(img))


def _reach_total(img):
    """How far, in pixels, the visible filters together read around a pixel (`lib.filter_reach`
    summed, read from each live filter's own settings), or None when any one has no bound."""
    total = 0
    for _layer, f in _visible_filters(img):
        reach = lib.filter_reach(f.get_operation_name(), f.get_config().get_property)
        if reach is None:
            return None
        total += reach
    return total


def _native_flat(img, region=None, keep_alpha=False):
    """`_baked_flat`'s result rendered by GIMP itself: a duplicate (cropped to `region` first when no
    filter's geometry depends on the layer's extent, which a crop would move), flattened or, with
    `keep_alpha`, merged onto transparency. Caller deletes the copy."""
    dup = img.duplicate()
    try:
        if region is not None:
            x, y, w, h = region
            if not keep_alpha and any(f.get_operation_name() in _EXTENT_RELATIVE_OPERATIONS
                                      for _l, f in _visible_filters(img)):
                layer = dup.flatten()
                dup.crop(w, h, x, y)
                return dup, layer
            dup.crop(w, h, x, y)
        return dup, (_merge_visible_onto_transparent(dup) if keep_alpha else dup.flatten())
    except Exception:
        dup.delete()
        raise


def _rebuilt_filter(f, rec, drawable):
    """A new, unattached filter on `drawable` doing what live filter `f` does: its settings read back,
    then the ledger's own params over them (libgimp's readback is lossy for some, see
    `_mirror_filters`), its opacity and blend mode. No mask: the caller attaches it."""
    g = Gimp.DrawableFilter.new(drawable, f.get_operation_name(), f.get_name())
    src_cfg, cfg = f.get_config(), g.get_config()
    for p in src_cfg.list_properties():
        cfg.set_property(p.name, src_cfg.get_property(p.name))
    _configure_filter(cfg, rec['operation'], rec['params'], drawable)
    g.set_opacity(f.get_opacity())
    g.set_blend_mode(f.get_blend_mode())
    return g


def _bake_masked(work, layer, f, rec, mask):
    """Bake live filter `f`, confined to channel `mask`, into `layer` of `work`, as GIMP renders it.

    Not by merging the masked filter: GIMP bakes a masked filter on the mask's bounding box alone,
    reading nothing outside it, so a spatial filter comes out wrong along that box's edges (measured:
    up to 122 levels on a hard-edged mask). Instead a crop of the layer, the mask's box padded by
    the filter's reach (`lib.filter_reach`; the whole canvas when it has none), gets the filter
    unmasked (with its own blend mode and opacity, applied by GIMP in the bake), is faded in over its own
    unfiltered pixels through the channel as a Normal layer mask, and the mask's box of the result is
    pasted back into the layer in Replace mode (the layer keeps its own name, mode, opacity and mask).
    The paste goes through GIMP's clipboard, which nothing else in this bridge uses. Matches GIMP's render to
    one level, but for noise reduction, whose result GIMP computes differently wherever the area being
    rendered is split into chunks (two full renders agree exactly; a crop of one differs from a
    render of the crop itself by up to 130 levels in GIMP's own region renders): baked, it matches to
    within that, along the chunk seams only."""
    channel = _find_channel(work, mask)
    work.select_item(Gimp.ChannelOps.REPLACE, channel)
    _ok, non_empty, x1, y1, x2, y2 = Gimp.Selection.bounds(work)
    Gimp.Selection.none(work)
    _ok, lx, ly = layer.get_offsets()
    x1, y1 = max(x1, lx), max(y1, ly)
    x2, y2 = min(x2, lx + layer.get_width()), min(y2, ly + layer.get_height())
    if not non_empty or x2 <= x1 or y2 <= y1:
        return  # the mask selects nothing of this layer: the filter changes no pixel
    W, H = work.get_width(), work.get_height()
    reach = lib.filter_reach(f.get_operation_name(), f.get_config().get_property)
    if reach is None:
        cx, cy, cw, ch = 0, 0, W, H
    else:
        cx, cy, cw, ch = lib.padded_box(x1, y1, x2 - x1, y2 - y1, reach, W, H)
    index = [l.get_id() for l in _all_layers(work)].index(layer.get_id())
    tmp = work.duplicate()
    try:
        own = _all_layers(tmp)[index]  # a duplicate keeps the layer tree, so the same position
        if own.get_parent() is not None:
            tmp.reorder_item(own, None, 0)
        for other in [l for l in tmp.get_layers() if l.get_id() != own.get_id()]:
            tmp.remove_layer(other)
        own.set_visible(True)
        own.set_opacity(100.0)
        own.set_mode(Gimp.LayerMode.NORMAL)
        if own.get_mask() is not None:
            own.remove_mask(Gimp.MaskApplyMode.DISCARD)
        tmp.crop(cw, ch, cx, cy)
        top = own.copy()
        tmp.insert_layer(top, None, 0)
        g = _rebuilt_filter(f, rec, top)
        _append_masked(tmp, top, g, None)
        top.merge_filters()
        tmp.select_item(Gimp.ChannelOps.REPLACE, _find_channel(tmp, mask))
        top.add_mask(top.create_mask(Gimp.AddMaskType.SELECTION))
        Gimp.Selection.none(tmp)
        # `top` is Normal at 100%: the filter's own blend mode and opacity were applied by GIMP in the
        # bake above (the same Overlay as a layer mode measured up to 29 levels off), and the mask only
        # fades that result in.
        blended = tmp.merge_down(top, Gimp.MergeType.CLIP_TO_BOTTOM_LAYER)
        if blended is None:
            raise lib.OpError('gimp_op_failed', 'could not blend a masked filter while rendering')
        tmp.crop(x2 - x1, y2 - y1, x1 - cx, y1 - cy)
        if not Gimp.edit_copy([blended]):
            raise lib.OpError('gimp_op_failed', 'could not copy a masked filter while rendering')
        pasted = Gimp.edit_paste(layer, False)
        if not pasted:
            raise lib.OpError('gimp_op_failed', 'could not paste a masked filter while rendering')
        floating = pasted[0]
        floating.set_offsets(x1, y1)
        floating.set_mode(Gimp.LayerMode.REPLACE)
        Gimp.floating_sel_anchor(floating)
    finally:
        tmp.delete()


def _bake_filters(src_img, work, pairs, clip=False):
    """Bake src's visible live filters, in stack order, into the matching layers of `work`: `pairs` is
    each (src layer, work layer), matched before any crop of `work`. A crop removes a layer outside the
    new canvas, whose filters are then skipped. An unmasked filter is merged in place, a masked one
    baked by `_bake_masked`.

    `clip`: `work` is held at a higher precision than the document, so each filtered layer is clipped to
    0-1 once its filters are baked. GIMP keeps values past white or black from one filter to the next
    on a layer (exposure +1 then -1 comes back exact), but clips the layer's filtered result to the
    document's precision before blending it (measured: exposure +1 on a copy at 40% opacity, 7 levels
    apart unclipped; in Multiply, 11)."""
    filters, _unknown = _ledger_get(src_img)
    for src, dst in pairs:
        if not dst.is_valid():
            continue
        baked = False
        for f in reversed(src.get_filters()):  # get_filters() is top-first
            if not f.get_visible():
                continue
            baked = True
            rec = filters[f.get_name()]
            mask = rec['params'].get('mask')
            if mask:
                _bake_masked(work, dst, f, rec, mask)
                continue
            g = _rebuilt_filter(f, rec, dst)
            _append_masked(work, dst, g, None)
            dst.merge_filters()
        if clip and baked:
            limit = Gimp.DrawableFilter.new(dst, 'gegl:rgb-clip', 'clip')
            _append_masked(work, dst, limit, None)
            dst.merge_filters()


def _baked_flat(img, region=None, keep_alpha=False):
    """A flattened, full-resolution copy of img and its one layer (with `region`, (x, y, w, h), only
    that area; with `keep_alpha`, merged onto transparency instead of the background color). Caller
    deletes the copy.

    The live filters are baked one at a time, in stack order, onto a filter-free copy held in 32-bit
    float (`_bake_filters`), each re-created from the ledger with its mask taken from the channel the
    ledger names, as the preview proxy does. GIMP's own render of a stack with masked filters is
    slower: it runs every masked filter over the whole layer and blends the mask in after, where a
    baked one works only on its mask's box and the filter's reach. The result matches GIMP's render
    of the live document to one level away from the canvas edges (see `_bake_masked`). For a region,
    the copy is first cropped to the region padded by the filters' total reach (`lib.filter_reach`),
    so only that area is rendered; with a filter that has no bound, the whole copy is rendered and
    cropped after. GIMP renders (`_native_flat`) a document `_bakeable` refuses, and the whole canvas
    of one with no masked filter, where the bake is no faster (`_masked_filter_visible`). A region is
    baked either way: padded by the reach, it matches GIMP's whole render to that same one level,
    where GIMP's own crop-first render of a region misses what spatial filters read past its edges."""
    if not _bakeable(img) or (region is None and not _masked_filter_visible(img)):
        return _native_flat(img, region, keep_alpha)
    precision = img.get_precision()
    target = lib.float_precision_for(precision)
    work = _filter_free_copy(img)
    try:
        work.undo_disable()
        # A duplicate keeps the layer tree, so the two lists match one to one until a crop removes a layer.
        pairs = list(zip(_all_layers(img), _all_layers(work)))
        origin = (0, 0)
        if region is not None:
            margin = _reach_total(img)
            if margin is not None:
                px, py, pw, ph = lib.padded_box(region[0], region[1], region[2], region[3], margin,
                                                img.get_width(), img.get_height())
                work.crop(pw, ph, px, py)
                origin = (px, py)
        # convert_precision answers False (raising nothing) when it cannot convert: the filters are then
        # baked at the document's own precision.
        floated = target is not None and work.convert_precision(Gimp.Precision(target))
        _bake_filters(img, work, pairs, clip=bool(floated))
        if region is not None:
            x, y, w, h = region
            work.crop(w, h, x - origin[0], y - origin[1])
        layer = _merge_visible_onto_transparent(work) if keep_alpha else work.flatten()
        if floated:
            # The merged layer is not always the top one (merge_visible_layers keeps hidden layers), so it
            # is found again by its id, which the conversion keeps.
            layer_id = layer.get_id()
            if not work.convert_precision(precision):
                raise lib.OpError('gimp_op_failed', 'could not convert the render back to the document precision')
            layer = Gimp.Layer.get_by_id(layer_id)
            if layer is None:
                raise lib.OpError('gimp_op_failed', 'the render lost its layer converting back to the document precision')
        return work, layer
    except Exception:
        work.delete()
        raise


# Preview proxies, keyed by (image id, max_px): a filter-free downscale of the document made once,
# onto which the document's live filters are re-applied per preview. Rendering filters on ~0.7 MP
# instead of 24 MP is what gets preview under a second; every route that renders from the
# full-size document (flatten, scale, get_thumbnail's projection) costs 1.4-4.5 s after an
# edit. Exact for per-pixel filters (curves, levels); a spatial filter would need its radius
# scaled.
#
# The cache is correct ONLY because every op that changes pixels, layer structure, canvas size, or
# image mode ends with `_drop_proxies(img.get_id())`, not only the ops that add or edit a live
# filter.
# Layer create/create_group/delete/duplicate/move/reorder/set (opacity/mode/visible), merge_down,
# flatten, and bake all change the document's real pixels or its layer tree, so a proxy built
# before any of them would render stale content -- or worse, `_mirror_filters` zips the proxy's own
# layer list against the live document's POSITIONALLY, so a structural drift between them (a layer
# added, removed, or reordered on one side but not the other) would mis-attach a filter to the
# wrong layer rather than merely rendering an out-of-date preview; see that function's own guard.
# `create_document`/`place_image` (new layer tree), `canvas` (canvas size), and
# `convert_image_mode` (base type) all fall under the same rule. `select` is the one layer op that
# changes neither pixels nor structure and is deliberately exempt. A saved selection or a loaded
# mask (a named channel, which a masked filter's mirror reads by name) is put into every cached
# proxy instead (`_proxies_take_channel`), so a selection does not cost a rebuild.
PROXIES = {}


def _proxy(img, max_px):
    key = (img.get_id(), max_px)
    proxy = PROXIES.get(key)
    if proxy is None or not proxy.is_valid():
        proxy = _filter_free_copy(img)
        w, h = proxy.get_width(), proxy.get_height()
        scale = min(1.0, float(max_px) / max(w, h))
        if scale < 1.0:
            try:
                proxy.scale(max(1, round(w * scale)), max(1, round(h * scale)))
            except Exception:
                proxy.delete()
                raise
        PROXIES[key] = proxy
    return proxy


def _filter_free_copy(img):
    """A full-size duplicate of img with no filters on any layer, built without rendering them.

    Deleting a visible filter from a duplicate makes GIMP render the whole stack first (measured,
    24 MP with 8 filters: 7.4 s of a 9.4 s proxy build). Filters hidden before the duplicate come
    across hidden and delete in milliseconds (the build: 2.3 s, mostly the scale). The document's
    own filters are hidden only for the duplicate and shown again in `finally`, undo frozen
    meanwhile so the round trip leaves no history; a filter that was already hidden stays so. Each
    filter is shown again on its own, so one that fails to show never leaves the rest hidden."""
    hidden = []
    copy = None
    img.undo_freeze()
    try:
        for layer in _all_layers(img):
            for f in layer.get_filters():
                if f.get_visible():
                    f.set_visible(False)
                    hidden.append(f)
        copy = img.duplicate()
    finally:
        try:
            failed = 0
            for f in hidden:
                try:
                    f.set_visible(True)
                except Exception:
                    failed += 1
            if failed:
                if copy is not None and copy.is_valid():
                    copy.delete()
                raise lib.OpError('gimp_op_failed', '%d filter(s) could not be shown again after the preview copy' % failed)
        finally:
            img.undo_thaw()
    try:
        for layer in _all_layers(copy):
            for f in layer.get_filters():
                f.delete()
    except Exception:
        copy.delete()
        raise
    return copy


def _proxies_take_channel(img, ch):
    """Put channel `ch` (just saved on img, replacing any of its name) into every cached proxy of
    img, in place of dropping them: a channel adds no pixels and no layer, and a masked filter's
    mirror reads it by name. Scaled with GIMP's own image `scale`, as a proxy build scales it, but
    from a one-channel copy at the document's precision, largest proxy first and each smaller one
    from the one before (a build scales each size from full size), so an updated proxy and a rebuilt
    one carry the same mask to within that resampling. Costs ~1.25 s per select at 24 MP while a
    proxy is cached, whether or not a preview follows (a rebuild it saves: ~2.3 s per size). Any
    failure drops the image's proxies instead (the next preview rebuilds them), and never fails
    the select itself, which has already changed the document. (Gegl's own scaled buffer read is no
    shortcut: through these bindings it reads back all zeros.)"""
    try:
        _put_channel_in_proxies(img, ch)
    except Exception:
        _drop_proxies(img.get_id())


def _put_channel_in_proxies(img, ch):
    keys = [k for k in PROXIES if k[0] == img.get_id()]
    if not keys:
        return
    name = ch.get_name()
    w, h = img.get_width(), img.get_height()
    data = ch.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    holder = Gimp.Image.new(w, h, Gimp.ImageBaseType.RGB)
    try:
        holder.undo_disable()
        if holder.get_precision() != img.get_precision():
            holder.convert_precision(img.get_precision())
        held = Gimp.Channel.new(holder, name, w, h, 50.0, Gegl.Color.new('black'))
        holder.insert_channel(held, None, 0)
        hbuf = held.get_buffer()
        hbuf.set(Gegl.Rectangle.new(0, 0, w, h), "Y' u8", data)
        hbuf.flush()

        def size_of(key):
            proxy = PROXIES.get(key)
            return proxy.get_width() * proxy.get_height() if proxy is not None and proxy.is_valid() else 0

        for key in sorted(keys, key=size_of, reverse=True):
            proxy = PROXIES.get(key)
            if proxy is None or not proxy.is_valid():
                PROXIES.pop(key, None)
                continue
            try:
                pw, ph = proxy.get_width(), proxy.get_height()
                if (holder.get_width(), holder.get_height()) != (pw, ph):
                    holder.scale(pw, ph)
                scaled = _find_channel(holder, name).get_buffer().get(
                    Gegl.Rectangle.new(0, 0, pw, ph), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
                pch = _replace_named_channel(proxy, name, pw, ph)
                pbuf = pch.get_buffer()
                pbuf.set(Gegl.Rectangle.new(0, 0, pw, ph), "Y' u8", scaled)
                pbuf.flush()
            except Exception:
                PROXIES.pop(key, None)
                if proxy.is_valid():
                    proxy.delete()
    finally:
        try:
            if holder.is_valid():
                holder.delete()
        except Exception:
            pass


def _mirror_filters(src_img, dst_img):
    """Re-create src's live filters, in stack order, on the matching layers of dst.

    Filters this bridge applied are rebuilt from the ledger, not from readback: after
    an XCF reload, libgimp's config for gimp:curves / gimp:levels reports only the `value`
    channel, so a readback copy of a red or blue curve comes out as identity (measured: the
    reopened document rendered R-B 25.4, a readback-mirrored proxy 10.6).

    dst is normally smaller than src (a preview proxy): every length-typed property named in
    `lib.SPATIAL_SCALE_PROPS` for the filter's operation is multiplied by dst/src's width ratio
    after the ledger's own params are applied, so a spatial filter's radius still reads in SRC's
    pixel units rather than rendering as if it were `radius` proxy-px wide. Integer neighbourhood
    sizes in `lib.INT_SPATIAL_SCALE_PROPS` (currently just noise-reduction's `iterations`) are
    scaled the same way but rounded, floored at 1 -- an approximation of the full-res effect, not
    an exact one, since a neighbourhood count doesn't scale as cleanly as a Gaussian radius does.
    Either way, the scaled value is clamped to the property's own pspec minimum before being set
    -- GObject silently KEEPS the property's prior value (the unscaled one `dst_cfg` already has
    from the loop above, not the intended small one) when asked to set something below its
    minimum, so without this clamp a small enough proxy would render as if the property were
    never scaled down at all. This is an approximation (see `op_preview`'s `proxy` flag) -- exact
    for everything else, since every other property here is scale-invariant (a hue shift, a
    level, a percentage).

    Invisible filters (toggled off via `filter op=set_visibility`) are skipped entirely, without
    even attempting to re-create them -- they contribute nothing to the render either way. A
    filter GIMP refuses to attach non-destructively (`_append_masked`'s own guard, the same
    silent-failure class it exists to catch) is likewise skipped here rather than raised: unlike
    `_apply_filter`'s CREATE path, where that refusal must be a hard error (nothing has been
    ledgered yet, so failing loudly is free), a proxy render already renders every OTHER live
    filter and is allowed to approximate by leaving one out rather than failing the whole preview/
    histogram/compare call. Returns the list of filter names that could not be mirrored (empty
    when every visible filter mirrored cleanly), which callers surface as `unmirrored_filters` in
    their own result."""
    filters, _unknown = _ledger_get(src_img)
    src_w = src_img.get_width()
    scale = (dst_img.get_width() / src_w) if src_w else 1.0
    unmirrored = []
    # dst is a duplicate of src (see `_proxy`), so both walks yield the same layers in the same
    # order -- PROVIDED the proxy-drop discipline above held. Checked explicitly rather than
    # trusted: a future structural op that forgets `_drop_proxies` would otherwise silently zip a
    # stale proxy's layer list against the live document's and mis-attach a filter to the wrong
    # layer instead of failing loudly. Comparing plain lengths alone would miss a COUNT-preserving
    # drift (e.g. two layers swapped by a reorder) -- the (name, is_group) shape at every position
    # is compared too, so a mismatch at any single slot is caught, not just a size change.
    src_layers, dst_layers = _all_layers(src_img), _all_layers(dst_img)
    src_shape = [(l.get_name(), l.is_group()) for l in src_layers]
    dst_shape = [(l.get_name(), l.is_group()) for l in dst_layers]
    if src_shape != dst_shape:
        raise lib.OpError(
            'gimp_op_failed',
            'internal error: the preview proxy has drifted from the document\'s layer structure -- '
            'a structural change did not drop the proxy cache',
        )
    for src, dst in zip(src_layers, dst_layers):
        for f in reversed(src.get_filters()):  # get_filters() is top-first
            if not f.get_visible():
                continue
            g = Gimp.DrawableFilter.new(dst, f.get_operation_name(), f.get_name())
            src_cfg, dst_cfg = f.get_config(), g.get_config()
            for p in src_cfg.list_properties():
                dst_cfg.set_property(p.name, src_cfg.get_property(p.name))
            rec = filters.get(f.get_name())
            mask = None
            if rec and rec['operation'] == f.get_operation_name():
                _configure_filter(dst_cfg, rec['operation'], rec['params'], dst)
                mask = rec['params'].get('mask')
                operation = rec['operation']
                pspecs = {p.name: p for p in dst_cfg.list_properties()}
                for prop_name in lib.SPATIAL_SCALE_PROPS.get(operation, ()):
                    scaled = dst_cfg.get_property(prop_name) * scale
                    minimum = getattr(pspecs.get(prop_name), 'minimum', None)
                    if minimum is not None and scaled < minimum:
                        scaled = minimum
                    dst_cfg.set_property(prop_name, scaled)
                for prop_name in lib.INT_SPATIAL_SCALE_PROPS.get(operation, ()):
                    scaled = max(1, round(dst_cfg.get_property(prop_name) * scale))
                    minimum = getattr(pspecs.get(prop_name), 'minimum', None)
                    if minimum is not None and scaled < minimum:
                        scaled = int(minimum)
                    dst_cfg.set_property(prop_name, scaled)
            g.set_opacity(f.get_opacity())
            g.set_blend_mode(f.get_blend_mode())
            try:
                _append_masked(dst_img, dst, g, mask)
            except lib.OpError:
                unmirrored.append(f.get_name())
                continue
            g.set_visible(True)
    return unmirrored


def _drop_proxies(image_id):
    for key in [k for k in PROXIES if k[0] == image_id]:
        proxy = PROXIES.pop(key)
        if proxy.is_valid():
            proxy.delete()


def _curve_points(curve):
    pts = []
    for i in range(curve.get_n_points()):
        x, y = curve.get_point(i)
        pts.append([round(x * 255, 2), round(y * 255, 2)])
    return pts


# What the bridge applied, per filter name, as JSON in a persistent image parasite. It travels
# inside the XCF, so it survives close/reopen; it is the source of truth for readback and the
# preview proxy wherever libgimp's own readback is lossy (see _mirror_filters). Schema, version
# handling, the merge, and the "don't rewrite a document I don't understand" decision all live in
# lib.parse_ledger / lib.merged_ledger_for_write.
META = 'editmamei-filters'


def _ledger_get(img):
    """Hands the parasite's raw BYTES to lib.parse_ledger rather than
    decoding here first: a corrupt/foreign parasite that isn't valid UTF-8
    used to raise straight out of a bare `.decode('utf-8')`, outside any
    try/except, taking down whatever op called this.

    Returns (filters, unknown_top_level) -- the validated view. A caller
    about to write the ledger back doesn't need the raw (pre-validation) map
    itself: `_ledger_put` re-reads the parasite and re-derives it, via
    `lib.merged_ledger_for_write`, at the moment it actually writes."""
    p = img.get_parasite(META)
    if not p:
        return {}, {}
    filters, unknown, _raw_filters = lib.parse_ledger(bytes(p.get_data()))
    return filters, unknown


def _ledger_put(img, filters, unknown, removed=None):
    """Persist filters/unknown as the ledger parasite. The merge (preserving
    any malformed/foreign record verbatim) and the decision whether writing
    is even safe (a newer-version or undecodable existing parasite) both
    live in `lib.merged_ledger_for_write` -- this function just reads the
    current parasite, calls it, and writes back whatever it returns, if
    anything. `None` means the write was skipped: the filter this call is
    for was still applied to the live image either way; only the persisted
    record is, and list_filters/preview/histogram fall back to readback for
    it exactly as they would for any other foreign filter.

    `removed`, when given, names filters to drop even though the freshly
    re-read parasite still has them -- see `lib.merged_ledger_for_write`'s
    own docstring for why a plain merge can't express a deletion by itself."""
    existing = img.get_parasite(META)
    existing_raw = bytes(existing.get_data()) if existing else b''
    merged = lib.merged_ledger_for_write(existing_raw, filters, unknown, removed=removed)
    if merged is None:
        sys.stderr.write(
            'editmamei-filters parasite on image %d was not rewritten (see '
            'lib.merged_ledger_for_write); this filter still applied to the live image\n'
            % img.get_id()
        )
        return
    img.attach_parasite(Gimp.Parasite.new(META, Gimp.PARASITE_PERSISTENT, merged))


def _unique_name(img, base):
    taken = {f.get_name() for layer in _all_layers(img) for f in layer.get_filters()}
    return lib.unique_name(taken, base)


def _unique_layer_name(img, base, exclude=None):
    """Like `_unique_name`, but over LAYER names (`gimp_layer`'s create/create_group/duplicate/
    set(name=...) naming) rather than filter names. `exclude`, when given, is a layer whose own
    current name never counts as "taken" -- renaming a layer to the name it already has must not
    force an unwanted suffix onto itself."""
    taken = {
        l.get_name() for l in _all_layers(img) if exclude is None or l.get_id() != exclude.get_id()
    }
    return lib.unique_name(taken, base)


def _set_curves(cfg, params):
    curve = Gimp.Curve.new()
    curve.clear_points()
    for x, y in params['points']:
        curve.add_point(_level(x, 'x'), _level(y, 'y'))
    cfg.set_property('trc', Gimp.TRCType.PERCEPTUAL)
    cfg.set_property('channel', _channel(params))
    cfg.set_property('curve', curve)


def _set_levels(cfg, params):
    cfg.set_property('trc', Gimp.TRCType.PERCEPTUAL)
    cfg.set_property('linear', False)
    cfg.set_property('channel', _channel(params))
    cfg.set_property('low-input', _level(params['in_low'], 'in_low'))
    cfg.set_property('high-input', _level(params['in_high'], 'in_high'))
    cfg.set_property('gamma', params['gamma'])
    cfg.set_property('low-output', _level(params['out_low'], 'out_low'))
    cfg.set_property('high-output', _level(params['out_high'], 'out_high'))


# GimpHueRange / GimpTransferMode enum members, keyed by the plain strings
# `lib.build_hue_saturation_params` / `lib.build_color_balance_params` validate against --
# those two functions are gi-free (unit-tested without GIMP), so the mapping to the real `gi`
# enum objects has to live here instead.
_HUE_RANGE_ENUM = {
    'all': Gimp.HueRange.ALL,
    'red': Gimp.HueRange.RED,
    'yellow': Gimp.HueRange.YELLOW,
    'green': Gimp.HueRange.GREEN,
    'cyan': Gimp.HueRange.CYAN,
    'blue': Gimp.HueRange.BLUE,
    'magenta': Gimp.HueRange.MAGENTA,
}
_TRANSFER_MODE_ENUM = {
    'shadows': Gimp.TransferMode.SHADOWS,
    'midtones': Gimp.TransferMode.MIDTONES,
    'highlights': Gimp.TransferMode.HIGHLIGHTS,
}

# gimp_transform_layer's `interpolation` choices, keyed the same way lib.TRANSFORM_LAYER_
# INTERPOLATIONS validates them against.
_INTERPOLATION_ENUM = {
    'none': Gimp.InterpolationType.NONE,
    'linear': Gimp.InterpolationType.LINEAR,
    'cubic': Gimp.InterpolationType.CUBIC,
    'nohalo': Gimp.InterpolationType.NOHALO,
    'lohalo': Gimp.InterpolationType.LOHALO,
}


def _set_exposure(cfg, params):
    cfg.set_property('exposure', params['exposure'])
    cfg.set_property('black-level', params['black-level'])


def _set_brightness_contrast(cfg, params):
    cfg.set_property('brightness', params['brightness'])
    cfg.set_property('contrast', params['contrast'])


def _set_hue_saturation(cfg, params):
    cfg.set_property('range', _HUE_RANGE_ENUM[params['range']])
    cfg.set_property('hue', params['hue'])
    cfg.set_property('saturation', params['saturation'])
    cfg.set_property('lightness', params['lightness'])


def _set_color_balance(cfg, params):
    cfg.set_property('range', _TRANSFER_MODE_ENUM[params['range']])
    cfg.set_property('cyan-red', params['cyan-red'])
    cfg.set_property('magenta-green', params['magenta-green'])
    cfg.set_property('yellow-blue', params['yellow-blue'])
    cfg.set_property('preserve-luminosity', params['preserve-luminosity'])


def _set_color_temperature(cfg, params):
    cfg.set_property('original-temperature', params['original-temperature'])
    cfg.set_property('intended-temperature', params['intended-temperature'])


def _set_shadows_highlights(cfg, params):
    for key in (
        'shadows', 'highlights', 'whitepoint', 'radius', 'compress',
        'shadows-ccorrect', 'highlights-ccorrect',
    ):
        cfg.set_property(key, params[key])


def _set_saturation(cfg, params):
    cfg.set_property('scale', params['scale'])


def _set_vibrance(cfg, params):
    cfg.set_property('vibrance', params['vibrance'])
    cfg.set_property('saturation', params['saturation'])


def _set_sharpen(cfg, params):
    cfg.set_property('std-dev', params['std-dev'])
    cfg.set_property('scale', params['scale'])
    cfg.set_property('threshold', params['threshold'])


def _set_noise_reduction(cfg, params):
    cfg.set_property('iterations', params['iterations'])


def _set_gaussian_blur(cfg, params):
    cfg.set_property('std-dev-x', params['std-dev-x'])
    cfg.set_property('std-dev-y', params['std-dev-y'])


def _set_clarity(cfg, params):
    cfg.set_property('std-dev', params['std-dev'])
    cfg.set_property('contrast', params['contrast'])


def _set_invert(cfg, params):
    pass  # no properties: the operation inverts the sRGB-encoded values as they are


def _set_desaturate(cfg, params):
    cfg.set_property('mode', Gimp.DesaturateMode.LUMINANCE)


def _set_photo_filter(cfg, params):
    gains = lib.photo_filter_gains(params['color'], params['density'], params['preserve-luminosity'])
    cfg.set_property('rr-gain', gains[0])
    cfg.set_property('gg-gain', gains[1])
    cfg.set_property('bb-gain', gains[2])


# ---- gimp_add_effect setters (lib.EFFECT_OPERATIONS' parallel table to the adjust ones
# above) -- SETTERS itself is one shared dict below: an operation name is an operation name
# regardless of which tool (gimp_add_adjustment's `adjust` or gimp_add_effect's `effect`) created
# the filter, and _apply_filter/_mirror_filters dispatch on operation alone.

def _set_vignette(cfg, params):
    cfg.set_property('radius', params['radius'])
    cfg.set_property('softness', params['softness'])
    cfg.set_property('gamma', params['gamma'])
    cfg.set_property('x', params['x'])
    cfg.set_property('y', params['y'])


def _vignette_radius_for(cfg, radius, drawable):
    pspec = next((p for p in cfg.list_properties() if p.name == 'radius'), None)
    return lib.vignette_gegl_radius(
        radius, drawable.get_width(), drawable.get_height(), getattr(pspec, 'maximum', None)
    )


def _configure_filter(cfg, operation, params, drawable):
    """SETTERS plus what depends on the drawable's shape: the ledger keeps the vignette radius
    as asked, and GEGL gets it fitted to `drawable` (`lib.vignette_gegl_radius`)."""
    SETTERS[operation](cfg, params)
    if operation == 'gegl:vignette':
        cfg.set_property('radius', _vignette_radius_for(cfg, params['radius'], drawable))


def _set_filter_strength(f, operation, params):
    """A vignette's strength is its filter's own opacity, the control GIMP's filter dialog shows."""
    if operation == 'gegl:vignette':
        f.set_opacity(params.get('strength', 1.0))  # a filter's opacity is 0..1, a layer's 0..100


def _refit_vignettes(img):
    """Refit every ledgered vignette's radius to its layer's current shape, after a change that
    can alter it. Returns the names of filters whose live update failed."""
    filters, _unknown = _ledger_get(img)
    failures = []
    for layer in _all_layers(img):
        for f in layer.get_filters():
            rec = filters.get(f.get_name())
            if not rec or rec['operation'] != 'gegl:vignette' or f.get_operation_name() != 'gegl:vignette':
                continue
            cfg = f.get_config()
            radius = _vignette_radius_for(cfg, rec['params']['radius'], layer)
            if abs(cfg.get_property('radius') - radius) < 1e-9:
                continue
            try:
                cfg.set_property('radius', radius)
                f.update()
            except Exception as e:
                failures.append(f.get_name())
                sys.stderr.write('vignette refit failed for filter %r: %s\n' % (f.get_name(), e))
    return failures


def _set_black_white(cfg, params):
    cfg.set_property('red', params['red'])
    cfg.set_property('green', params['green'])
    cfg.set_property('blue', params['blue'])
    cfg.set_property('preserve-luminosity', params['preserve-luminosity'])


def _set_motion_blur(cfg, params):
    cfg.set_property('length', params['length'])
    cfg.set_property('angle', params['angle'])


def _set_lens_blur(cfg, params):
    # gegl:focus-blur, not gegl:lens-blur -- see lib.build_lens_blur_params' own comment.
    #
    # Two properties are forced here, not part of `params` and not user-configurable:
    #  - `radius` (distinct from `blur-radius`) sizes a circular IN-FOCUS zone that stays
    #    perfectly sharp regardless of `blur-radius` -- verified live: at its own default (0.75),
    #    the center ~75% of the image never blurs at all, which is a tilt-shift/depth-of-field
    #    effect, not the uniform "lens blur" this tool advertises. Forced to 0 so the blur applies
    #    uniformly across the whole layer instead.
    #  - `blur-type` defaults to 'gaussian', which would make this a second, redundant
    #    gaussian_blur and leave `highlight_factor` inert. Forced to 'lens' -- verified live, that
    #    mode DOES attach as a non-destructive filter (the 'aux'-pad restriction that sank
    #    gegl:lens-blur does not apply inside this meta-operation) and produces a real bokeh
    #    highlight boost.
    cfg.set_property('radius', 0.0)
    cfg.set_property('blur-type', 'lens')
    cfg.set_property('blur-radius', params['blur-radius'])
    cfg.set_property('highlight-factor', params['highlight-factor'])


def _set_add_noise(cfg, params):
    # `independent=False`: what "add grain" means to a photographer is monochrome noise (the
    # same random value added to R, G, and B at a given pixel, like real film grain or sensor
    # noise's luminance component) -- GEGL's own default (`independent=True`) instead draws THREE
    # separate random values per pixel, one per channel, which reads as colour speckle/confetti
    # rather than grain. Not part of `params`, not user-configurable.
    cfg.set_property('independent', False)
    cfg.set_property('red', params['red'])
    cfg.set_property('green', params['green'])
    cfg.set_property('blue', params['blue'])
    cfg.set_property('alpha', params['alpha'])
    cfg.set_property('seed', params['seed'])


def _set_drop_shadow(cfg, params):
    # The rendered shadow is clipped to the layer's own bounds -- verified live, a large
    # offset/radius does not grow the layer or canvas (measured at the schema maxima and in
    # combination: no size change), it just gets cut off at the edge like any other
    # DrawableFilter here, so no separate cap against "ballooning" is needed.
    # outline / outer_glow reuse this operation and record only what they use: no offset
    # (x, y = 0), no blur for outline (radius = 0), full opacity for outline. They add a grown
    # core and a color; a drop_shadow record has neither, so it renders as before (no growth,
    # black).
    cfg.set_property('x', params.get('x', 0.0))
    cfg.set_property('y', params.get('y', 0.0))
    cfg.set_property('radius', params.get('radius', 0.0))
    cfg.set_property('opacity', params.get('opacity', 1.0))
    cfg.set_property('grow-shape', 'circle')
    cfg.set_property('grow-radius', params.get('grow-radius', 0.0))
    cfg.set_property('color', Gegl.Color.new(params.get('color', '#000000')))


def _set_surface_blur(cfg, params):
    cfg.set_property('blur-radius', params['blur-radius'])
    cfg.set_property('edge-preservation', params['edge-preservation'] * lib.BILATERAL_EDGE_SCALE)


SETTERS = {
    'gimp:curves': _set_curves,
    'gimp:levels': _set_levels,
    'gegl:exposure': _set_exposure,
    'gimp:brightness-contrast': _set_brightness_contrast,
    'gimp:hue-saturation': _set_hue_saturation,
    'gimp:color-balance': _set_color_balance,
    'gegl:color-temperature': _set_color_temperature,
    'gegl:shadows-highlights': _set_shadows_highlights,
    'gegl:saturation': _set_saturation,
    'gegl:vibrance': _set_vibrance,
    'gegl:unsharp-mask': _set_sharpen,
    'gegl:noise-reduction': _set_noise_reduction,
    'gegl:gaussian-blur': _set_gaussian_blur,
    'gegl:high-pass': _set_clarity,
    'gegl:invert-gamma': _set_invert,
    'gimp:desaturate': _set_desaturate,
    'gegl:channel-mixer': _set_photo_filter,
    'gegl:vignette': _set_vignette,
    'gegl:mono-mixer': _set_black_white,
    'gegl:motion-blur-linear': _set_motion_blur,
    'gegl:focus-blur': _set_lens_blur,
    'gegl:noise-rgb': _set_add_noise,
    'gegl:dropshadow': _set_drop_shadow,
    'gegl:bilateral-filter': _set_surface_blur,
}


def _append_masked(img, layer, f, mask):
    """Append f, confined to channel `mask` if given. A filter appended while a selection is
    active keeps that selection as its own mask, which persists after the selection is
    cleared and through XCF, so no extra layer or pixel copy is needed.

    When `mask` is falsy, this explicitly clears any active selection FIRST -- defence in depth
    against a stray selection left active by an earlier op (e.g. `create_mask` used to leave its
    own channel selected; that bug is fixed at the source too, but an unmasked filter must never
    silently inherit whatever happens to be selected regardless).

    Verifies the filter actually attached before returning. `Gimp.Drawable.append_filter`
    (`gimp-drawable-append-filter` in the PDB) can refuse an operation outright -- verified live
    for `gegl:lens-blur` ("effects with an 'aux' pad cannot be applied non-destructively") -- and
    does so SILENTLY on the Python side: a GIMP-Error goes to stderr, but `append_filter` itself
    raises nothing and returns `None`, the same as a successful call, with the DrawableFilter's
    own id still perfectly valid. Left unchecked, the caller (`_apply_filter`) would ledger a
    phantom filter: `filter_id` returned as if it worked, the image silently rendering with no
    effect at all. Raised here, before `_apply_filter` ever writes the ledger record, so a
    refused attach never gets persisted as one -- `_mirror_filters` (the other caller) catches
    this same exception instead of letting it propagate, since a proxy render is allowed to skip
    a filter it can't mirror rather than fail outright (see its own doc comment). `f.delete()`
    runs before raising either way, so a refused filter that never actually attached to anything
    doesn't linger as an orphaned DrawableFilter object."""
    if mask:
        img.select_item(Gimp.ChannelOps.REPLACE, _require_channel(img, mask))
    else:
        Gimp.Selection.none(img)
    try:
        layer.append_filter(f)
        if f.get_id() not in [x.get_id() for x in layer.get_filters()]:
            # The operation name is captured BEFORE delete() -- a deleted DrawableFilter is not
            # guaranteed to answer get_operation_name() usefully afterward -- and delete() itself
            # is wrapped so that if IT raises for some unrelated reason, that exception can never
            # replace (mask) the actionable OpError below with a confusing, unrelated traceback.
            operation_name = f.get_operation_name()
            try:
                f.delete()
            except Exception:
                pass
            raise lib.OpError(
                'gimp_op_failed',
                'GIMP refused to attach %s as a live filter (some GEGL operations with an '
                'auxiliary input cannot be applied non-destructively)' % operation_name
            )
    finally:
        if mask:
            Gimp.Selection.none(img)


def _apply_filter(img, args, operation, params, default_name, type_=None, tag=None):
    """Create (or, with filter_id, update in place) a filter and record it in the ledger.
    A new filter may be confined to a mask channel (`mask`); a re-edit keeps the mask the
    filter was created with. `type_` is the user-facing adjust `type` (e.g. "shadows_highlights")
    recorded alongside `operation` (the GEGL op name) so a filter listing can report what the
    model asked for, not just the GEGL internals. `tag`, when given, marks the record as made by
    another op (`lib.MATCH_TAG`) so that op can find its own filters later; a re-edit keeps the
    tag the record already had."""
    filters, unknown = _ledger_get(img)
    if args.get('filter_id') is not None:
        f = _existing_filter(img, args, operation)
        if args.get('mask'):
            raise ValueError('mask is fixed when the filter is created; add a new filter to change it')
        params['mask'] = filters.get(f.get_name(), {}).get('params', {}).get('mask')
        owner, _f = _find_filter(img, f.get_id())
        _configure_filter(f.get_config(), operation, params, owner)
        _set_filter_strength(f, operation, params)
        f.update()
    else:
        layer = _layer(img, args)
        f = Gimp.DrawableFilter.new(layer, operation, _unique_name(img, args.get('name', default_name)))
        _configure_filter(f.get_config(), operation, params, layer)
        _set_filter_strength(f, operation, params)
        blend_mode = lib.FILTER_BLEND_MODES.get(type_)
        if blend_mode:
            f.set_blend_mode(getattr(Gimp.LayerMode, blend_mode))
        params['mask'] = args.get('mask')
        _append_masked(img, layer, f, params['mask'])
    record = {'operation': operation, 'type': type_, 'params': params}
    tag = tag or filters.get(f.get_name(), {}).get('tag')
    if tag:
        record['tag'] = tag
    filters[f.get_name()] = record
    _ledger_put(img, filters, unknown)
    return {'filter_id': f.get_id(), 'name': f.get_name(), 'type': type_, 'mask': params['mask']}


# ---- operations -------------------------------------------------------------------------

def _document_ids():
    """Ids of the open documents. The preview proxies in `PROXIES` are real GIMP images but belong
    to the bridge, so they are never listed."""
    hidden = [p.get_id() for p in PROXIES.values() if p.is_valid()]
    return lib.visible_image_ids([i.get_id() for i in Gimp.get_images()], hidden)


def op_ping(args):
    major, minor, micro = lib.parse_gimp_version(Gimp.version())
    return {'major': major, 'minor': minor, 'micro': micro,
            'images': _document_ids()}


# `precision` open-time promotion, using the enum names GIMP 3 actually exposes (verified live).
# u16/float-non-linear is the "perceptual-encoded" bit depth banding-prone tone moves need
# (measured live: ~130ms to convert_precision a 24 MP image -- negligible next to the rest of
# `open`'s cost).
_PRECISION_ENUM = {
    '16': Gimp.Precision.U16_NON_LINEAR,
    '32': Gimp.Precision.FLOAT_NON_LINEAR,
}


# Rotation/flip steps (`lib.EXIF_ORIENTATION_STEPS`) as GIMP calls. The image variants act on a
# whole image; the layer variants on one (possibly unattached) layer.
_ORIENTATION_IMAGE_STEPS = {
    'cw90': lambda img: img.rotate(Gimp.RotationType.DEGREES90),
    'cw180': lambda img: img.rotate(Gimp.RotationType.DEGREES180),
    'cw270': lambda img: img.rotate(Gimp.RotationType.DEGREES270),
    'flip_h': lambda img: img.flip(Gimp.OrientationType.HORIZONTAL),
    'flip_v': lambda img: img.flip(Gimp.OrientationType.VERTICAL),
}
_ORIENTATION_LAYER_STEPS = {
    'cw90': lambda layer: layer.transform_rotate_simple(Gimp.RotationType.DEGREES90, True, 0, 0),
    'cw180': lambda layer: layer.transform_rotate_simple(Gimp.RotationType.DEGREES180, True, 0, 0),
    'cw270': lambda layer: layer.transform_rotate_simple(Gimp.RotationType.DEGREES270, True, 0, 0),
    'flip_h': lambda layer: layer.transform_flip_simple(Gimp.OrientationType.HORIZONTAL, True, 0),
    'flip_v': lambda layer: layer.transform_flip_simple(Gimp.OrientationType.VERTICAL, True, 0),
}

# Formats whose loader leaves EXIF orientation unapplied in a non-interactive load. Only JPEG is
# rotated here: other loaders apply their own orientation (HEIF's container rotation, TIFF's
# orientation tag, raw-develop plug-ins), and `.xcf` stores upright pixels, so rotating them
# again would turn them twice.
_ORIENTATION_EXTENSIONS = {'.jpg', '.jpeg', '.jpe', '.jfif'}


def _file_orientation(path, ext):
    """(orientation, metadata) from the source file at `path`: the EXIF Orientation (2-8) and the
    file's own metadata object, or (None, None) when the tag is missing, normal (1), unreadable,
    or the format is not one this bridge orients. Read from the file itself: the metadata a load
    attaches to the image is not a reliable source (it can carry another file's tags)."""
    if ext not in _ORIENTATION_EXTENSIONS:
        return None, None
    try:
        md = Gimp.Metadata.load_from_file(Gio.File.new_for_path(path))
    except Exception:
        return None, None
    orientation = lib.read_exif_orientation(md)
    if orientation is None or orientation == 1:
        return None, None
    return orientation, md


def _upright_open_image(img, orientation, md):
    """Turns a freshly loaded image upright for the EXIF `orientation` (2-8) and gives it the
    source file's own metadata with the orientation tag dropped (absent means normal; a tag SET
    to 1 does not reliably stick), so a viewer of a later copy cannot rotate it again."""
    for step in lib.exif_orientation_steps(orientation):
        _ORIENTATION_IMAGE_STEPS[step](img)
    # The pixels are already upright; metadata is a courtesy to later copies and never fails an open.
    try:
        if lib.clear_exif_orientation(md):
            img.set_metadata(md)
    except Exception:
        pass


def _upright_placed_layer(layer, orientation):
    """Turns a freshly loaded, unattached layer upright for the EXIF `orientation` (2-8)."""
    for step in lib.exif_orientation_steps(orientation):
        _ORIENTATION_LAYER_STEPS[step](layer)


def op_open(args):
    path = lib.require(args, 'path')
    if not os.path.exists(path):
        raise FileNotFoundError('no file at %s' % path)
    precision = args.get('precision', 'keep')
    if precision not in ('keep', '16', '32'):
        raise ValueError("precision must be one of 'keep', '16', '32'")
    ext = os.path.splitext(path)[1].lower()
    load_error = None
    try:
        img = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(path))
    except Exception as e:
        img = None
        load_error = str(e)
    # A failed load does not always raise: a file GIMP cannot decode (a truncated or corrupt
    # image) can come back as `None`, the same shape `op_place_image` handles, and an unchecked
    # `None` would surface below as a bare AttributeError. Both shapes become a real error here.
    if img is None:
        detail = _path_free_detail(load_error)
        # Attempt the load first rather than refusing by extension alone: an
        # install with a raw-develop plug-in (darktable/RawTherapee/ART) can
        # open these directly. Only when the load actually fails AND the
        # extension is one we know GIMP core can't read natively do we
        # reframe it as gimp_unsupported_file with an actionable hint.
        if ext in RAW_EXTENSIONS:
            raise lib.OpError(
                'gimp_unsupported_file',
                'GIMP could not open this %s file (no raw loader by default); install a '
                'raw-develop plug-in (darktable, RawTherapee, or ART) for GIMP, or develop it '
                'externally first and open the resulting JPEG/TIFF.%s' % (ext, detail),
            )
        raise lib.OpError(
            'gimp_op_failed',
            'GIMP could not open %s: the file may be damaged or in a format GIMP cannot read%s'
            % (os.path.basename(path), detail),
        )
    # Everything from here on runs against a real, open `img` -- ANY exception in this block
    # (precision conversion, ledger pruning, or building the default proxy) must free it before
    # propagating, or a failure partway through leaks an open image nothing can ever reach again
    # (not just a precision-conversion failure specifically, which is all an earlier, narrower
    # version of this guard covered).
    try:
        # XCF stores the selection, so a file saved from the GUI can arrive with one active. Every
        # op here works on the whole canvas, and a transform with a selection active moves only
        # the selected pixels (leaving a floating selection), so it is cleared on the way in.
        Gimp.Selection.none(img)
        orientation_applied, source_md = _file_orientation(path, ext)
        if orientation_applied is not None:
            _upright_open_image(img, orientation_applied, source_md)
        if precision != 'keep':
            # `convert_precision` does NOT raise on failure -- verified live that it returns
            # plain `False` (GIMP logs a "Calling error" to stderr, e.g. "must not be of type
            # 'indexed'", but nothing propagates to Python), so a bare call here would silently
            # report `ok: true` with the ORIGINAL precision still in effect, misleading the
            # caller into thinking their promotion applied when it didn't. Checking the return
            # value turns that into a real, catchable failure. GIMP also returns `False` when the
            # image already has the target precision (a 16-bit TIFF opened at '16'), and that is
            # already the outcome asked for, so it is not attempted.
            target = _PRECISION_ENUM[precision]
            if img.get_precision() != target and not img.convert_precision(target):
                raise lib.OpError(
                    'gimp_op_failed',
                    "precision promotion to %r failed for this image (base_type=%s); GIMP "
                    "requires RGB or grayscale for precision conversion, not indexed"
                    % (precision, img.get_base_type().value_nick),
                )
        # Reconciled here, not just at the start of every geometry op's own check: a `.xcf` opened
        # from disk can carry ledger records for filters that no longer exist in it for any number
        # of reasons outside this bridge's control (edited by the GUI, hand-edited, a partial
        # write) -- pruning now means staleness never has a chance to accumulate across a session.
        _prune_stale_ledger_records(img)
        _proxy(img, 1024)  # build the default preview proxy now so the first preview is fast too
    except Exception:
        img.delete()
        raise
    result = _describe(img)
    if orientation_applied is not None:
        result['orientation_applied'] = orientation_applied
    return result


def _existing_ledger_params(img, args, operation):
    """The existing filter's own ledger `params`, when `args` names a `filter_id` for a
    bridge-applied filter of this exact operation -- the merge base a re-edit's builder resolves
    unspecified fields against. None on create.

    A re-edit of a filter this bridge did NOT create is refused: its current values can't be read
    back exactly (libgimp's readback is lossy, and there is no ledger record to merge from), so a
    partial re-edit would reset every unmentioned field to the creation default, and recording the
    result as ours would drop whatever mask the filter carries from the geometry refusal and the
    preview proxy."""
    if args.get('filter_id') is None:
        return None
    f = _existing_filter(img, args, operation)
    filters, _unknown = _ledger_get(img)
    rec = filters.get(f.get_name())
    if rec and rec.get('operation') == operation:
        return rec['params']
    parasite = img.get_parasite(META)
    if parasite and lib.ledger_is_newer_version(bytes(parasite.get_data())):
        raise ValueError(
            'filter %s cannot be re-edited: this document was saved by a newer Editmamei, whose '
            'filter records this version cannot read. Re-edit it with that version, or delete and '
            're-create the filter.' % f.get_id()
        )
    raise ValueError(
        'filter %s was not created by Editmamei; its current values cannot be read back exactly. '
        'Delete it and re-create it, or edit it in the GIMP GUI.' % f.get_id()
    )


def op_curves(args):
    """One gimp:curves filter per channel: a single filter carries one channel's curve
    (setting red then blue on one filter renders only blue). A re-edit that omits `channel` or
    `points` keeps the existing filter's own value for that field (the same merge-not-reset
    contract every other adjust type gets) rather than silently resetting `channel` to 'value' or
    requiring `points` to be resent every time."""
    img = _image(args)
    existing = _existing_ledger_params(img, args, 'gimp:curves')
    channel = args.get('channel', existing['channel'] if existing else 'value')
    if 'points' in args and args['points'] is not None:
        points = [[float(x), float(y)] for x, y in args['points']]
        if len(points) < 2:
            raise ValueError('points needs at least two [x, y] pairs')
    elif existing is not None:
        points = existing['points']
    else:
        raise ValueError('points is required')
    params = {'channel': channel, 'points': points}
    return _apply_filter(img, args, 'gimp:curves', params, 'Curves', type_='curves')


def op_levels(args):
    """Re-edit merges: any of channel/in_low/in_high/gamma/out_low/out_high omitted from a
    re-edit keeps the existing filter's own value rather than resetting to the create-time
    default (0/255/1.0/0/255)."""
    img = _image(args)
    existing = _existing_ledger_params(img, args, 'gimp:levels')
    defaults = existing or {
        'channel': 'value', 'in_low': 0.0, 'in_high': 255.0, 'gamma': 1.0,
        'out_low': 0.0, 'out_high': 255.0,
    }
    params = lib.validate_levels({
        'channel': args.get('channel', defaults['channel']),
        'in_low': float(args.get('in_low', defaults['in_low'])),
        'in_high': float(args.get('in_high', defaults['in_high'])),
        'gamma': float(args.get('gamma', defaults['gamma'])),
        'out_low': float(args.get('out_low', defaults['out_low'])),
        'out_high': float(args.get('out_high', defaults['out_high'])),
    })
    return _apply_filter(img, args, 'gimp:levels', params, 'Levels', type_='levels')


def op_adjust(args):
    """The single discriminated adjustment op: `type` picks the GEGL/GIMP operation
    (`lib.ADJUST_OPERATIONS`) and a pure, gi-free param builder (`lib.ADJUST_PARAM_BUILDERS`)
    that validates every range and returns GEGL-property-named params. curves/levels are folded
    in here too so ONE dispatch handles every adjust type, but keep their own richer argument
    shapes (a points list; per-side 0-255 levels) rather than forcing them through the generic
    builders.

    A re-edit (`filter_id` given) MERGES: the builder's `defaults` argument is the existing
    filter's own ledger params rather than this type's hardcoded creation defaults, so a re-edit
    that only mentions one field (e.g. `{contrast: 50}`) keeps every other field (e.g.
    `brightness`) exactly as it was, instead of silently resetting it."""
    type_ = args.get('type')
    if type_ in lib.ADJUST_OPERATIONS:  # curves and levels included
        lib.reject_foreign_fields(type_, args)
    if type_ == 'curves':
        return op_curves(args)
    if type_ == 'levels':
        return op_levels(args)
    builder = lib.ADJUST_PARAM_BUILDERS.get(type_)
    if builder is None:
        raise ValueError('type must be one of %s' % sorted(lib.ADJUST_OPERATIONS))
    img = _image(args)
    operation = lib.ADJUST_OPERATIONS[type_]
    defaults = _existing_ledger_params(img, args, operation) or lib.ADJUST_CREATE_DEFAULTS[type_]
    params = builder(args, defaults)
    default_name = type_.replace('_', ' ').title()
    return _apply_filter(img, args, operation, params, default_name, type_=type_)


def _filter_record(filters, layer, f):
    """One filter's `op_list_filters`-shaped record: `filters` is the ledger's own {name: {...}}
    map (`_ledger_get`'s first return value). Bridge-applied filters report the ledger record
    (`source: editmamei`) with `params` in the adjust tool's own field names and units
    (`lib.user_params`), so a listed value can be passed straight back on a re-edit. Anything else
    reports libgimp's readback (`source: readback`): raw GEGL property names and units, lossy for
    per-channel curves, with any value JSON can't carry (a Gegl.Color, say) stringified. Shared by
    `op_list_filters` (every filter on the image) and `op_describe`'s `what='filter'` (one, by id)."""
    rec = filters.get(f.get_name())
    if rec and rec['operation'] == f.get_operation_name():
        source = 'editmamei'
        type_ = lib.record_type(rec)
        mask = rec['params'].get('mask')
        params = lib.user_params(type_, rec['params'])
    else:
        cfg, params, source, type_, mask = f.get_config(), {}, 'readback', None, None
        for p in cfg.list_properties():
            v = cfg.get_property(p.name)
            if isinstance(v, Gimp.Curve):
                v = _curve_points(v)
            elif hasattr(v, 'value_nick'):
                v = v.value_nick
            params[p.name] = lib.json_safe(v)
    return {'layer': layer.get_name(), 'layer_id': layer.get_id(), 'filter_id': f.get_id(),
            'name': f.get_name(), 'operation': f.get_operation_name(), 'type': type_,
            'visible': f.get_visible(), 'source': source, 'mask': mask, 'params': params}


def op_list_filters(args):
    img = _image(args)
    filters, _unknown = _ledger_get(img)
    out = []
    for layer in _all_layers(img):
        for f in layer.get_filters():
            out.append(_filter_record(filters, layer, f))
    return {'filters': out}


def _find_filter(img, filter_id):
    """Locate a filter by id AMONG img's own layers (same reasoning as `_existing_filter`: a
    global filter-id lookup could hand back one belonging to a different, possibly closed,
    image)."""
    for layer in _all_layers(img):
        for f in layer.get_filters():
            if f.get_id() == filter_id:
                return layer, f
    raise ValueError('no filter with id %s on image %s' % (filter_id, img.get_id()))


def op_effect(args):
    """`gimp_add_effect`: create (or, with `filter_id`, re-edit in place) one of the allow-listed
    GEGL effect filters (`lib.EFFECT_OPERATIONS`) -- the same merge/mask/ledger machinery
    `op_adjust` uses, but reading its own `type` against the EFFECT_* tables
    (`lib.EFFECT_PARAM_BUILDERS`/`EFFECT_CREATE_DEFAULTS`) rather than `op_adjust`'s ADJUST_*
    ones. Dispatched through the shared `_apply_filter`, so the ledger, mask confinement,
    merge-on-re-edit, geometry refusals and proxy mirroring all come free, unchanged.
    gimp_add_effect is its own tool (tier 'dev'), a sibling of gimp_add_adjustment, rather than a
    new op on gimp_filter (already 'community') -- tool-tiers.ts classifies per TOOL, not per op,
    so a new op on an already-shipping tool would have skipped the tier gate entirely."""
    effect_type = args.get('type')
    builder = lib.EFFECT_PARAM_BUILDERS.get(effect_type)
    if builder is None:
        raise ValueError('type must be one of %s' % sorted(lib.EFFECT_OPERATIONS))
    lib.reject_foreign_fields(effect_type, args)
    img = _image(args)
    operation = lib.EFFECT_OPERATIONS[effect_type]
    if args.get('filter_id') is not None:
        # drop_shadow, outline and outer_glow are all gegl:dropshadow, which `_existing_filter`'s
        # operation check cannot tell apart; the ledger's `type` can.
        rec = _ledger_get(img)[0].get(_existing_filter(img, args, operation).get_name())
        existing_type = lib.record_type(rec)
        if existing_type and existing_type != effect_type:
            raise ValueError('filter %s is %s, not %s' % (args['filter_id'], existing_type, effect_type))
    # A re-edit merges over the creation defaults, so a field a legacy record never stored (and
    # the builder reads) falls back to its default instead of raising KeyError.
    defaults = dict(lib.EFFECT_CREATE_DEFAULTS[effect_type])
    defaults.update(_existing_ledger_params(img, args, operation) or {})
    params = builder(args, defaults)
    default_name = effect_type.replace('_', ' ').title()
    return _apply_filter(img, args, operation, params, default_name, type_=effect_type)


# ---- match_layer ------------------------------------------------------------------------

def _match_hist(drawable, channel):
    """(mean, std_dev, pixel count) of `channel` over `drawable` under the image's current
    selection, in 0-255. A selection-aware read (verified live): with no selection it covers the
    whole drawable, so callers refuse an EMPTY selection before asking. GIMP reports the mean and
    spread in 0-255 for 8-bit images and in 0-1 for every higher precision (verified live)."""
    ok, mean, std_dev, _median, _pixels, count, _pct = drawable.histogram(CHANNELS[channel], 0.0, 1.0)
    if not ok:
        raise lib.OpError('gimp_op_failed', 'GIMP could not read the %s histogram' % channel)
    scale = lib.histogram_scale(drawable.get_image().get_precision().value_nick)
    return mean * scale, std_dev * scale, int(round(count))


def _match_select_visible(dup, target):
    """Select what `target` shows: its alpha (hardened to 50%) intersected with its layer mask."""
    dup.select_item(Gimp.ChannelOps.REPLACE, target)
    mask = target.get_mask()
    if mask is not None:
        dup.select_item(Gimp.ChannelOps.INTERSECT, mask)
    _harden_selection(dup)


def _match_render(img, layer, roi, previous_filter_indexes, mode):
    """A throwaway duplicate of `img`, cropped to `roi` (x, y, w, h), scaled down by
    `lib.match_measure_scale`, with the layer's previous match filters removed. `mode` 'source'
    keeps only the layer (and its groups) visible; 'below' hides it and everything above it.
    Returns (dup, target, factor); the caller selects, flattens, and deletes `dup`."""
    all_ids = [l.get_id() for l in _all_layers(img)]
    dup = img.duplicate()
    try:
        dup_layers = _all_layers(dup)
        if len(dup_layers) != len(all_ids):
            raise lib.OpError('gimp_op_failed', 'could not duplicate the layer stack for measuring')
        target = dup_layers[all_ids.index(layer.get_id())]
        ancestors = {a.get_id() for a in _layer_ancestors(target)}
        x, y, w, h = roi
        if (w, h) != (img.get_width(), img.get_height()):
            dup.crop(w, h, x, y)
        factor = lib.match_measure_scale(w, h)
        if factor < 1.0:
            dup.scale(max(1, int(round(w * factor))), max(1, int(round(h * factor))))
        target_filters = target.get_filters()
        for i in previous_filter_indexes:
            target_filters[i].delete()
        if mode == 'source':
            for l in dup_layers:
                l.set_visible(l.get_id() == target.get_id() or l.get_id() in ancestors)
            target.set_opacity(100.0)
            target.set_mode(Gimp.LayerMode.NORMAL)
        else:
            index = dup_layers.index(target)
            above_or_self = {l.get_id() for l in dup_layers[:index + 1]} - ancestors
            for l in dup_layers:
                if l.get_id() in above_or_self:
                    l.set_visible(False)
            if not any(l.get_visible() and not l.is_group() for l in dup_layers):
                raise ValueError('there are no visible layers below this layer to match against')
        return dup, target, factor
    except Exception:
        dup.delete()
        raise


def _match_stats(flat, channels, factor):
    """Per-channel (mean, std_dev, full-resolution pixel count) on a measuring copy."""
    out = {}
    for c in channels:
        mean, std, count = _match_hist(flat, c)
        out[c] = (mean, std, lib.match_full_res_count(count, factor))
    return out


def _match_measure_source(img, layer, roi, previous_filter_indexes, channels):
    dup, target, factor = _match_render(img, layer, roi, previous_filter_indexes, 'source')
    try:
        _match_select_visible(dup, target)
        if Gimp.Selection.is_empty(dup):
            raise ValueError('the layer has no visible pixels to measure')
        flat = dup.flatten()
        return _match_stats(flat, channels, factor)
    finally:
        dup.delete()


def _match_measure_reference(img, layer, roi, previous_filter_indexes, channels, opts):
    dup, target, factor = _match_render(img, layer, roi, previous_filter_indexes, 'below')
    try:
        if opts['reference'] == 'surround':
            _match_select_visible(dup, target)
            if Gimp.Selection.is_empty(dup):
                raise ValueError('the layer has no visible pixels to measure')
            visible = Gimp.Selection.save(dup)
            Gimp.Selection.grow(dup, lib.match_scaled_px(opts['surround_px'], factor))
            dup.select_item(Gimp.ChannelOps.SUBTRACT, visible)
            _harden_selection(dup)
            if Gimp.Selection.is_empty(dup):
                raise ValueError(
                    'there is no canvas around the layer to sample (it fills the canvas); use '
                    "reference 'below'"
                )
        else:
            _ok, ox, oy = target.get_offsets()
            dup.select_rectangle(Gimp.ChannelOps.REPLACE, ox, oy, target.get_width(), target.get_height())
            if Gimp.Selection.is_empty(dup):
                raise ValueError('the layer has no visible pixels to measure')
        flat = dup.flatten()
        return _match_stats(flat, channels, factor)
    finally:
        dup.delete()


def _delete_filters(img, created):
    """Remove filters this call just made (by id) and their ledger records; never raises."""
    names = set()
    for c in created:
        try:
            _layer, f = _find_filter(img, c['filter_id'])
            names.add(f.get_name())
            f.delete()
        except Exception:
            pass
    if names:
        try:
            filters, unknown = _ledger_get(img)
            for name in names:
                filters.pop(name, None)
            _ledger_put(img, filters, unknown, removed=names)
        except Exception:
            pass


class _PreservedSelection(object):
    """Keeps the user's selection across ops that clear or replace it: the selection is saved to
    a temporary channel on entry and restored (or cleared, if there was none) on exit, whichever
    way the body ends."""

    def __init__(self, img):
        self.img = img
        self.saved = None

    def __enter__(self):
        if not Gimp.Selection.is_empty(self.img):
            self.saved = Gimp.Selection.save(self.img)
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            if self.saved is not None:
                self.img.select_item(Gimp.ChannelOps.REPLACE, self.saved)
            else:
                Gimp.Selection.none(self.img)
        finally:
            if self.saved is not None:
                self.img.remove_channel(self.saved)
        return False


def _match_refine_edges(img, layer, contract_px, feather_px):
    """Contract then feather the layer's mask (one made from its alpha when it has none). Only
    the part of the mask on the canvas is rewritten; alpha is never touched. The caller holds the
    selection (`_PreservedSelection`). Returns whether a mask was created."""
    created = False
    mask = layer.get_mask()
    if mask is None:
        mask = layer.create_mask(Gimp.AddMaskType.ALPHA)
        layer.add_mask(mask)
        created = True
    try:
        img.select_item(Gimp.ChannelOps.REPLACE, mask)
        if contract_px:
            _shrink_edge_locked(img, contract_px)
        if feather_px:
            Gimp.Selection.feather(img, feather_px)
        _ok, ox, oy = layer.get_offsets()
        cw, ch = img.get_width(), img.get_height()
        x0, y0 = max(0, ox), max(0, oy)
        x1, y1 = min(cw, ox + layer.get_width()), min(ch, oy + layer.get_height())
        if x1 > x0 and y1 > y0:
            data = img.get_selection().get_buffer().get(
                Gegl.Rectangle.new(x0, y0, x1 - x0, y1 - y0), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE
            )
            buf = mask.get_buffer()
            buf.set(Gegl.Rectangle.new(x0 - ox, y0 - oy, x1 - x0, y1 - y0), "Y' u8", data)
            buf.flush()
            mask.update(x0 - ox, y0 - oy, x1 - x0, y1 - y0)
    except Exception:
        if created:
            try:
                layer.remove_mask(Gimp.MaskApplyMode.DISCARD)
            except Exception:
                pass
        raise
    return created


def op_match_layer(args):
    """Pull a pasted layer's colour and tone toward what surrounds it, as live curves filters.

    Measure (on throwaway duplicates cropped to the layer's box grown by the surround, deleted on
    every path -- the document, its selection and its visibility are not touched while
    measuring): the layer's visible pixels (alpha AND layer mask, its own non-match filters
    rendered) against the reference -- a ring of canvas around the visible area ('surround'), or
    the whole composite of everything below under the layer's box ('below'). Per channel,
    `lib.match_transfer` gives the linear map and `lib.match_curve_points` its curve.

    'both' and 'color' write red/green/blue curves (matching each channel's mean and spread
    already matches tone, so 'both' adds no value curve on top); 'tone' writes one value curve
    from the VALUE (max of R,G,B) statistics. Each curve is a `gimp:curves` filter named 'Match
    <channel>', ledgered with `lib.MATCH_TAG`; a repeat call deletes the layer's previous tagged
    filters and writes fresh ones. The edge options then refine the layer mask."""
    img = _image(args)
    layer = _layer(img, args)
    if layer.is_group():
        raise ValueError(
            'cannot match a layer group: it has no pixels of its own; match a layer inside it'
        )
    if layer.is_text_layer():
        raise ValueError('cannot match a text layer: bake it to pixels first (gimp_bake)')
    if layer.get_lock_content():
        raise ValueError('layer %r is locked; unlock it first' % layer.get_name())
    if lib.is_linear_precision(img.get_precision().value_nick):
        raise ValueError(
            'this image stores linear light (%s); convert it to a non-linear precision first'
            % img.get_precision().value_nick
        )
    lw, lh = layer.get_width(), layer.get_height()
    opts = lib.validate_match_args(args, lw, lh)
    if opts['match'] != 'tone' and img.get_base_type() != Gimp.ImageBaseType.RGB:
        raise ValueError("this image is not RGB; use match 'tone' (or convert it to RGB first)")
    _ok, ox, oy = layer.get_offsets()
    pad = opts['surround_px'] if opts['reference'] == 'surround' else 0
    roi = lib.match_roi(ox, oy, lw, lh, img.get_width(), img.get_height(), pad)
    if roi is None:
        raise ValueError('the layer is entirely outside the canvas')

    ledger, _unknown = _ledger_get(img)
    previous = [
        (i, f) for i, f in enumerate(layer.get_filters())
        if ledger.get(f.get_name(), {}).get('tag') == lib.MATCH_TAG
        and ledger[f.get_name()].get('operation') == f.get_operation_name()
    ]
    previous_indexes = [i for i, _f in previous]
    channels = ['value'] if opts['match'] == 'tone' else ['red', 'green', 'blue']

    source = _match_measure_source(img, layer, roi, previous_indexes, channels)
    reference = _match_measure_reference(img, layer, roi, previous_indexes, channels, opts)
    source_pixels = min(count for _m, _s, count in source.values())
    reference_pixels = min(count for _m, _s, count in reference.values())
    if source_pixels < lib.MATCH_MIN_PIXELS:
        raise ValueError(
            'the layer has only %d visible pixels to measure (need at least %d)'
            % (source_pixels, lib.MATCH_MIN_PIXELS)
        )
    if reference_pixels < lib.MATCH_MIN_PIXELS:
        raise ValueError(
            'only %d reference pixels were found around the layer (need at least %d); raise '
            "surround_px or use reference 'below'" % (reference_pixels, lib.MATCH_MIN_PIXELS)
        )

    plans = []
    for channel in channels:
        mu_s, sd_s, _n = source[channel]
        mu_r, sd_r, _n = reference[channel]
        t = lib.match_transfer(mu_s, sd_s, mu_r, sd_r, opts['s'])
        points = lib.match_curve_points(mu_s, t['gain'], t['shift'])
        plans.append((channel, mu_s, sd_s, mu_r, sd_r, t, points))

    created, replaced, edge = [], [], None
    try:
        with _PreservedSelection(img):
            # Replace, don't stack: this layer's previous match filters go first.
            if previous:
                names = set()
                for _i, f in previous:
                    names.add(f.get_name())
                    replaced.append(f.get_id())
                    f.delete()
                filters, unknown = _ledger_get(img)
                for name in names:
                    filters.pop(name, None)
                _ledger_put(img, filters, unknown, removed=names)
            # All or nothing: a partial set would leave a colour cast.
            try:
                for channel, _ms, _ss, _mr, _sr, _t, points in plans:
                    created.append(_apply_filter(
                        img, {'layer_id': layer.get_id(), 'name': 'Match %s' % channel},
                        'gimp:curves', {'channel': channel, 'points': points}, 'Match %s' % channel,
                        type_='curves', tag=lib.MATCH_TAG,
                    ))
            except Exception:
                _delete_filters(img, created)
                raise
            if opts['edge_contract_px'] or opts['edge_feather_px']:
                mask_created = _match_refine_edges(
                    img, layer, opts['edge_contract_px'], opts['edge_feather_px']
                )
                edge = {
                    'contract_px': opts['edge_contract_px'],
                    'feather_px': opts['edge_feather_px'],
                    'mask_created': mask_created,
                }
    finally:
        _drop_proxies(img.get_id())

    def stat(mean, std):
        return {'mean': round(mean, 2), 'std': round(std, 2)}

    return {
        'layer': layer.get_name(),
        'layer_id': layer.get_id(),
        'match': opts['match'],
        'reference': opts['reference'],
        'strength': opts['strength'],
        'surround_px': opts['surround_px'] if opts['reference'] == 'surround' else None,
        'filters': [
            {'filter_id': c['filter_id'], 'name': c['name'], 'channel': p[0]}
            for c, p in zip(created, plans)
        ],
        'replaced_filter_ids': replaced,
        'measured': {'layer_pixels': source_pixels, 'reference_pixels': reference_pixels},
        'channels': {
            channel: {
                'before': stat(mu_s, sd_s),
                'after': stat(t['mean_after'], t['std_after']),
                'reference': stat(mu_r, sd_r),
                'gain': round(t['gain'], 3),
            }
            for channel, mu_s, sd_s, mu_r, sd_r, t, _pts in plans
        },
        'edge': edge,
    }


# ---- retouch ----------------------------------------------------------------------------

# A generated (parametric) round brush: its size and hardness come from the context, so the
# result does not depend on any brush file.
_RETOUCH_BRUSH = '2. Hardness 050'


def _retouch_marked(layer):
    """Whether `layer` is a retouch layer this tool made (carries the retouch parasite)."""
    return not layer.is_group() and layer.get_parasite(lib.RETOUCH_TAG) is not None


def _retouch_source_tattoo(layer):
    """The tattoo of the layer a retouch layer was copied from (stored in its parasite as
    't:<tattoo>'), or None for a layer without one or with any other marker. A tattoo, unlike a
    layer id, survives an XCF save and reload, so a checkpoint restore still finds the copy."""
    para = layer.get_parasite(lib.RETOUCH_TAG)
    if para is None:
        return None
    try:
        text = bytes(para.get_data()).decode('ascii').strip('\x00')
    except (TypeError, UnicodeDecodeError):
        return None
    if not text.startswith('t:'):
        return None
    try:
        return int(text[2:])
    except ValueError:
        return None


def _retouch_layer_above(img, layer):
    """The retouch layer sitting directly above `layer` among its siblings that was made from
    `layer` itself, or None."""
    parent = layer.get_parent()
    idx = _sibling_index(layer, parent)
    if not idx:
        return None
    siblings = list(parent.get_children()) if parent is not None else list(img.get_layers())
    above = siblings[idx - 1]
    if _retouch_marked(above) and _retouch_source_tattoo(above) == layer.get_tattoo():
        return above
    return None


def _retouch_make_layer(img, layer):
    """A copy of `layer` named 'Retouch', directly above it, marked as ours (the parasite names the
    source layer) and hidden entirely by a black layer mask: only the footprint of each stroke is
    later revealed, so the composite outside the painted areas is exactly what it was."""
    ledgered = _ledgered_filter_names_on(img, [layer])
    if ledgered:
        raise ValueError(
            'cannot retouch %r on a copy: it carries Editmamei filter(s) %s, which a copy cannot '
            "take along safely. Bake it first (gimp_bake) or paint the layer itself with in_place: true."
            % (layer.get_name(), ', '.join(repr(n) for n in sorted(set(ledgered))))
        )
    copy = layer.copy()
    if copy is None:
        raise lib.OpError('gimp_op_failed', 'GIMP could not duplicate this layer')
    try:
        copy.set_name(_unique_layer_name(img, 'Retouch'))
        parent = layer.get_parent()
        position = _sibling_index(layer, parent)
        img.insert_layer(copy, parent, position if position is not None else 0)
        _assert_layer_attached(img, copy, 'the retouch layer')
        _blend_like_photoshop(copy)
        copy.add_mask(copy.create_mask(Gimp.AddMaskType.BLACK))
        copy.attach_parasite(Gimp.Parasite.new(
            lib.RETOUCH_TAG, Gimp.PARASITE_PERSISTENT, ('t:%d' % layer.get_tattoo()).encode('ascii')
        ))
    except Exception:
        _discard_layer(img, copy)
        raise
    return copy


def _retouch_paint(method, drawable, source, src_x, src_y, strokes, brush_size, hardness):
    """One heal or clone stroke on `drawable`, sampling `source` from (src_x, src_y) -- image
    pixels, for the first stroke point (verified live: both calls take image coordinates, not
    layer ones). method 'reveal' instead paints white along the same strokes with the same brush
    (on a layer mask: the footprint becomes visible). The context is pushed and popped so brush
    state never leaks between calls."""
    brush = Gimp.Brush.get_by_name(_RETOUCH_BRUSH)
    if brush is None:
        raise lib.OpError('gimp_op_failed', 'GIMP has no %r brush' % _RETOUCH_BRUSH)
    flat = [float(v) for p in strokes for v in p]
    Gimp.context_push()
    try:
        Gimp.context_enable_dynamics(False)
        Gimp.context_set_brush(brush)
        Gimp.context_set_brush_size(float(brush_size))
        Gimp.context_set_brush_hardness(float(hardness))
        Gimp.context_set_brush_angle(0.0)
        Gimp.context_set_brush_aspect_ratio(0.0)
        Gimp.context_set_brush_force(1.0)
        Gimp.context_set_opacity(100.0)
        Gimp.context_set_paint_mode(Gimp.LayerMode.NORMAL)
        Gimp.context_set_antialias(True)
        if method == 'reveal':
            Gimp.context_set_foreground(Gegl.Color.new('white'))
            ok = Gimp.paintbrush_default(drawable, flat)
        elif method == 'clone':
            ok = Gimp.clone(drawable, source, Gimp.CloneType.IMAGE, float(src_x), float(src_y), flat)
        else:
            ok = Gimp.heal(drawable, source, float(src_x), float(src_y), flat)
    finally:
        Gimp.context_pop()
    if not ok:
        raise lib.OpError('gimp_op_failed', 'GIMP %s did not paint' % method)


def _retouch_disc_stats(img, drawable, cx, cy, r, inner=None):
    """(mean, std, pixel count) of the value channel over a disc of radius `r` at (cx, cy), minus a
    disc of radius `inner` when given; None when that region holds no pixels. Clobbers the
    selection (the caller holds it)."""
    Gimp.context_push()
    try:
        Gimp.context_set_feather(False)
        Gimp.context_set_antialias(False)
        img.select_ellipse(Gimp.ChannelOps.REPLACE, cx - r, cy - r, 2.0 * r, 2.0 * r)
        if inner is not None:
            img.select_ellipse(Gimp.ChannelOps.SUBTRACT, cx - inner, cy - inner, 2.0 * inner, 2.0 * inner)
        # An empty selection reads as "everything" to the histogram, so refuse to measure it.
        if Gimp.Selection.is_empty(img):
            return None
        mean, std, count = _match_hist(drawable, 'value')
    finally:
        Gimp.context_pop()
    return (mean, std, count) if count > 0 else None


def _retouch_pick_source(img, drawable, index, x, y, r, bounds):
    """(dx, dy, score) of the best source offset for the spot: the candidate disc whose value
    mean and spread are closest to the ring around the spot."""
    candidates = lib.spot_candidates(x, y, r, bounds)
    if not candidates:
        raise ValueError(
            'spot %d at (%g, %g) radius %g: no source area of that size fits inside the layer '
            '(x %d..%d, y %d..%d); use a smaller radius or heal it by hand with a stroke'
            % (index, x, y, r, bounds[0], bounds[2] - 1, bounds[1], bounds[3] - 1)
        )
    ring = _retouch_disc_stats(
        img, drawable, x, y, max(lib.RETOUCH_SPOT_RING_OUTER * r, r + 3.0), inner=r
    )
    if ring is None:
        raise ValueError('spot %d at (%g, %g): no surrounding pixels to compare against' % (index, x, y))
    scored = []
    for dx, dy in candidates:
        stats = _retouch_disc_stats(img, drawable, x + dx, y + dy, r)
        if stats is None:
            continue
        scored.append((dx, dy, lib.spot_score(stats[0], stats[1], ring[0], ring[1])))
    best = lib.spot_pick_best(scored)
    if best is None:
        raise ValueError('spot %d at (%g, %g): no usable source area' % (index, x, y))
    return best


def op_retouch(args):
    """Heal, clone or spot-heal pixels with a generated round brush.

    Strokes and sources are image pixels (verified live: Gimp.heal / Gimp.clone take image
    coordinates for both, whatever the layer offset). `target` 'retouch_layer' paints on a copy
    named 'Retouch' directly above the layer, hidden by a black layer mask that each stroke then
    reveals (so nothing outside the painted areas changes in the composite); it is reused on a
    later call while it stays directly above the layer it was made from, and holds the original
    pixels, so sampling reads them. 'in_place' paints the layer itself. The user's selection is
    saved, cleared while painting (it would clip the retouch) and restored. A spot_heal picks every
    spot's source before painting anything."""
    img = _image(args)
    if img.get_base_type() == Gimp.ImageBaseType.INDEXED:
        raise ValueError('cannot retouch an indexed image: convert it to RGB first (gimp_convert_image_mode)')
    layer = _layer(img, args)
    opts = lib.validate_retouch_args(args)
    if layer.is_group():
        raise ValueError('cannot retouch a layer group: pick a pixel layer inside it')
    if layer.is_text_layer():
        raise ValueError('cannot retouch a text layer: rasterize it first (gimp_bake)')
    if layer.get_lock_content():
        raise ValueError('layer %r is locked; unlock it first' % layer.get_name())
    if not layer.get_visible():
        raise ValueError('layer %r is hidden; make it visible first' % layer.get_name())
    method = opts['method']
    on_copy = opts['target'] == 'retouch_layer' and not _retouch_marked(layer)
    if on_copy:
        normal = {Gimp.LayerMode.NORMAL, getattr(Gimp.LayerMode, 'NORMAL_LEGACY', Gimp.LayerMode.NORMAL)}
        if layer.get_opacity() < 100.0 or layer.get_mode() not in normal:
            raise ValueError(
                "layer %r is not Normal mode at 100%% opacity, so a Retouch copy above it would "
                "change the picture outside the painted areas: paint the layer itself with in_place: true"
                % layer.get_name()
            )
        if layer.get_mask() is not None:
            raise ValueError(
                "layer %r has a layer mask, which a Retouch copy cannot take along: paint the "
                "layer itself with in_place: true" % layer.get_name()
            )
    cw, ch = img.get_width(), img.get_height()

    def bounds_of(item):
        _ok, ox, oy = item.get_offsets()
        b = lib.retouch_bounds(ox, oy, item.get_width(), item.get_height(), cw, ch)
        if b is None:
            raise ValueError('layer %r is entirely outside the canvas' % item.get_name())
        return b

    bounds = bounds_of(layer)
    source_layer = None
    if method == 'clone' and args.get('source_layer_id') is not None:
        source_layer = _layer(img, {'layer_id': args['source_layer_id']})
        if source_layer.is_group():
            raise ValueError('source_layer_id names a layer group: pick a pixel layer')
        source_bounds = bounds_of(source_layer)
    else:
        source_bounds = bounds
    if method == 'spot_heal':
        lib.retouch_check_points([[x, y] for x, y, _r in opts['spots']], bounds, 'spot')
        for i, (x, y, r) in enumerate(opts['spots']):
            if not lib.spot_candidates(x, y, r, bounds):
                raise ValueError(
                    'spot %d at (%g, %g) radius %g: no source area of that size fits inside the '
                    'layer (x %d..%d, y %d..%d); use a smaller radius or heal it by hand with a '
                    'stroke' % (i, x, y, r, bounds[0], bounds[2] - 1, bounds[1], bounds[3] - 1)
                )
    else:
        pts = opts['points']
        dx, dy = opts['source_offset']
        lib.retouch_check_points(pts, bounds, 'stroke')
        lib.retouch_check_points([[x + dx, y + dy] for x, y in pts], source_bounds, 'source')

    created = False
    paint = layer
    try:
        with _PreservedSelection(img):
            Gimp.Selection.none(img)
            if on_copy:
                paint = _retouch_layer_above(img, layer) or layer
            picks = None
            if method == 'spot_heal':
                # Every source is chosen before anything is painted (or the copy made): a spot with
                # no usable source then fails the whole call with nothing changed.
                picks = [
                    _retouch_pick_source(img, paint, i, x, y, r, bounds)
                    for i, (x, y, r) in enumerate(opts['spots'])
                ]
                Gimp.Selection.none(img)  # measuring left a selection; it would clip the heal
            if on_copy and paint is layer:
                paint = _retouch_make_layer(img, layer)
                created = True
            try:
                mask = paint.get_mask() if _retouch_marked(paint) else None
                result = {
                    'layer_id': paint.get_id(), 'layer_name': paint.get_name(),
                    'created_layer': created, 'method': method, 'target': opts['target'],
                }
                if method == 'spot_heal':
                    spots, bbox = [], None
                    for (x, y, r), (dx, dy, score) in zip(opts['spots'], picks):
                        brush = lib.retouch_spot_brush(r)
                        stroke = lib.retouch_cover_stroke(x, y, r, brush, bounds)
                        _retouch_paint(
                            'heal', paint, paint, stroke[0][0] + dx, stroke[0][1] + dy, stroke,
                            brush, lib.RETOUCH_SPOT_HARDNESS,
                        )
                        if mask is not None:
                            reach = r + brush / 2.0  # the heal footprint: 2.3 x r unless capped
                            _retouch_paint(
                                'reveal', mask, None, 0, 0, [[x, y]], 2.0 * reach,
                                lib.RETOUCH_REVEAL_HARDNESS,
                            )
                        bbox = lib.union_bbox_xywh(bbox, lib.retouch_painted_bbox(stroke, brush, bounds))
                        spots.append({
                            'x': x, 'y': y, 'radius': r, 'source_dx': dx, 'source_dy': dy,
                            'score': round(score, 2),
                        })
                    result['spots'] = spots
                    result['painted_bbox'] = bbox
                else:
                    pts = opts['points']
                    dx, dy = opts['source_offset']
                    _retouch_paint(
                        method, paint, source_layer if source_layer is not None else paint,
                        pts[0][0] + dx, pts[0][1] + dy, pts, opts['brush_size'], opts['hardness'],
                    )
                    if mask is not None:
                        _retouch_paint(
                            'reveal', mask, None, 0, 0, pts, opts['brush_size'], opts['hardness']
                        )
                    result['painted_bbox'] = lib.retouch_painted_bbox(pts, opts['brush_size'], bounds)
                    result['brush_size'] = opts['brush_size']
                    result['hardness'] = opts['hardness']
            except Exception:
                if created:
                    _discard_layer(img, paint)
                raise
    finally:
        _drop_proxies(img.get_id())
    return result


def op_filter(args):
    """Stack management: `op` in list | set_visibility | delete. There is deliberately no
    `reorder` -- `Gimp.DrawableFilter` exposes only delete/set_visible/update, and the PDB has no
    raise/lower-filter procedure (verified live, GIMP 3.2.6); emulating it means deleting and
    re-appending every filter above the moved one, which changes their ids and can't restore
    masks on filters this bridge didn't create."""
    img = _image(args)
    fop = args.get('op')
    if fop == 'list':
        return op_list_filters(args)
    if fop == 'set_visibility':
        filter_id = int(lib.require(args, 'filter_id'))
        _layer, f = _find_filter(img, filter_id)
        visible = lib.require_bool(args, 'visible')
        f.set_visible(visible)
        return {'filter_id': f.get_id(), 'visible': visible}
    if fop == 'delete':
        if args.get('filter_ids') is not None:
            return _delete_filters_by_id(img, args.get('filter_ids'))
        filter_id = int(lib.require(args, 'filter_id'))
        layer, f = _find_filter(img, filter_id)
        name = f.get_name()
        f.delete()
        filters, unknown = _ledger_get(img)
        filters.pop(name, None)
        # `removed={name}` is what actually keeps it gone -- see `_ledger_put`/
        # `lib.merged_ledger_for_write`: popping it from THIS in-memory dict alone doesn't stop a
        # stale on-disk copy from surviving the merge and resurrecting the record.
        _ledger_put(img, filters, unknown, removed={name})
        return {'filter_id': filter_id, 'name': name, 'deleted': True}
    if fop == 'reorder':
        raise ValueError(
            'filter reorder is not supported: GIMP has no reorder primitive for drawable '
            'filters -- delete and re-create in the desired order instead'
        )
    raise ValueError('op must be one of list, set_visibility, delete (got %r)' % fop)


FILTER_IDS_MAX = 100


def _delete_filters_by_id(img, raw_ids):
    """`filter` op=delete with `filter_ids`: several filters in one call. Every id is looked up
    first, so an unknown id (or a repeat) refuses the whole call with nothing deleted; then each is
    deleted and the ledger is rewritten once."""
    if not isinstance(raw_ids, list) or not raw_ids:
        raise ValueError('filter_ids must be a non-empty list of filter ids')
    if len(raw_ids) > FILTER_IDS_MAX:
        raise ValueError('filter_ids takes at most %d ids per call' % FILTER_IDS_MAX)
    ids = []
    for raw in raw_ids:
        if isinstance(raw, bool) or not isinstance(raw, int):
            raise ValueError('filter_ids must hold integer filter ids (got %r)' % (raw,))
        if raw in ids:
            raise ValueError('filter %s is named twice in filter_ids' % raw)
        ids.append(raw)
    found = [(fid,) + _find_filter(img, fid) for fid in ids]
    names = set()
    deleted = []
    try:
        for fid, _layer, f in found:
            name = f.get_name()
            f.delete()
            names.add(name)
            deleted.append({'filter_id': fid, 'name': name})
    finally:
        # Whatever was deleted leaves the ledger too, even when a later delete fails.
        if names:
            filters, unknown = _ledger_get(img)
            for name in names:
                filters.pop(name, None)
            _ledger_put(img, filters, unknown, removed=names)
    return {'filter_ids': ids, 'filters': deleted, 'deleted': True}


DESCRIBE_TARGETS = ('document', 'layers', 'channels', 'filter')

# A hard cap on how many layer-tree nodes `describe`'s `document`/`layers` targets will build,
# counting every node in the WHOLE tree (top-level and every descendant), not just top-level --
# an output-size bound, and it is what makes `_build_layer_tree`'s walk itself safe: it stops
# outright once this many nodes have been visited, so neither a very wide document (many layers)
# nor a very deep one (many nested groups) can produce unbounded output. `truncated: true` in the
# result says the cap was hit; a group visited right at the cut-off may be missing some of its own
# children, since the walk simply stops rather than finishing that group first.
MAX_DESCRIBE_LAYER_NODES = 2000


def _layer_node_shallow(layer):
    """One layer's own fields for a describe-by-id layer tree node, with `children` left as an
    empty list -- `_build_layer_tree` fills it in as it walks. Id is canonical (unlike `_layer`'s
    name-based lookup, which can't tell two same-named layers apart -- GIMP allows duplicate
    names). `get_offsets()` returns (ok, x, y); `ok` is False only in a genuinely invalid-item
    case that shouldn't arise for a layer this walk just visited via `get_layers()`/
    `get_children()`, but is still checked rather than trusted blindly -- offsets fall back to
    null rather than reporting a wrong position."""
    ok, off_x, off_y = layer.get_offsets()
    node = {
        'layer_id': layer.get_id(),
        'name': layer.get_name(),
        'opacity': layer.get_opacity(),
        'mode': layer.get_mode().value_nick,
        'blend_space': _color_space_name(layer.get_blend_space()),
        'composite_space': _color_space_name(layer.get_composite_space()),
        'visible': layer.get_visible(),
        'offsets': {'x': off_x, 'y': off_y} if ok else {'x': None, 'y': None},
        'width': layer.get_width(),
        'height': layer.get_height(),
        'has_alpha': layer.has_alpha(),
        'is_group': layer.is_group(),
        'is_text_layer': layer.is_text_layer(),
        'children': [],
    }
    if node['is_text_layer']:
        # A text layer this engine can't read (an odd unit, a missing font) still describes as
        # a text layer; it never fails the whole document.
        try:
            node.update(_text_fields(layer))
        except Exception:
            pass
    return node


def _build_layer_tree(top_layers, max_nodes=MAX_DESCRIBE_LAYER_NODES):
    """The nested layer tree for `top_layers` (an image's own `get_layers()`, top of stack first),
    walked with an EXPLICIT stack rather than one recursive call per nesting level -- a
    pathological chain of nested single-child groups would otherwise risk Python's OWN recursion
    limit, not just some output-size limit of this op's choosing. Capped at `max_nodes` total
    nodes across the whole tree. Returns (nodes, truncated, total_nodes) -- `total_nodes` is simply
    the walk's own `seen` counter, so it costs nothing extra to report; it is what a truncated
    response is actually counted from, distinct from `top_level_count` (the caller's own
    `len(top_layers)`, always the TRUE top-level count even when the walk stopped before reaching
    every top-level sibling).

    Each stack entry is (layer, parent_id); a group's children are pushed in REVERSE order so
    popping (LIFO) still visits them top-of-stack-first, the same order `_all_layers` already
    relies on elsewhere. A layer's own node dict is built and recorded (`by_id`) the moment it is
    popped, and immediately appended into its parent's `children` list (or the top-level list) --
    safe because a layer is always popped strictly after its own parent (the parent's children
    are only ever pushed once the parent itself has already been popped and recorded), so the
    parent's node dict is guaranteed to already exist. This one pass is enough; no separate
    bottom-up assembly pass is needed."""
    truncated = False
    top = []
    by_id = {}
    stack = [(layer, None) for layer in reversed(top_layers)]
    seen = 0
    while stack:
        if seen >= max_nodes:
            truncated = True
            break
        layer, parent_id = stack.pop()
        seen += 1
        node = _layer_node_shallow(layer)
        by_id[layer.get_id()] = node
        if parent_id is None:
            top.append(node)
        else:
            by_id[parent_id]['children'].append(node)
        if layer.is_group():
            for child in reversed(layer.get_children()):
                stack.append((child, layer.get_id()))
    return top, truncated, seen


def _channels_summary(img):
    """Every named channel on img, by id and name only -- `document`'s cheap channel listing.
    Coverage (`_channel_coverage`) reads a channel's full pixel buffer, so it is computed only for
    `what='channels'` (`_channels_described`), never bundled into `document`'s broader, cheaper
    read."""
    return [{'channel_id': ch.get_id(), 'name': ch.get_name()} for ch in img.get_channels()]


# `_channels_described` checks this after every channel it reads, and stops once that many seconds
# have passed, rather than run gimp_inspect's own dispatch budget out on a document with many named
# channels (`operation-timeouts.ts`). A plain module global, not a function default, so a test
# fixture can reassign it directly (`test_set_channels_deadline`, fixtures/test_ops.py) and force
# the stop without needing dozens of real channels.
CHANNELS_DESCRIBE_DEADLINE_S = 15.0


def _channels_described(img):
    """Every named channel on img, with its coverage (`_channel_coverage`) -- the same stat
    `op_create_mask` returns for the one it just built. `what='channels'`-only; see
    `_channels_summary`'s own docstring for why `document` doesn't compute this.

    Reads at least the first channel unconditionally, then checks `CHANNELS_DESCRIBE_DEADLINE_S`
    after each one read: once elapsed time reaches it, stops and returns early. Returns
    {'channels', 'truncated', 'channels_skipped'} -- `channels` is whatever was read before
    stopping, `truncated` is whether any named channel was left unread, and `channels_skipped`
    counts them."""
    w, h = img.get_width(), img.get_height()
    channels = img.get_channels()
    out = []
    start = time.time()
    for ch in channels:
        selected, fraction = _channel_coverage(ch, w, h)
        out.append({
            'channel_id': ch.get_id(), 'name': ch.get_name(),
            'selected_pixels': selected, 'fraction': fraction,
        })
        if time.time() - start >= CHANNELS_DESCRIBE_DEADLINE_S:
            break
    return {
        'channels': out,
        'truncated': len(out) < len(channels),
        'channels_skipped': len(channels) - len(out),
    }


def op_describe(args):
    """`gimp_inspect`'s describe-by-id bridge op: `what` in document | layers | channels | filter
    (`documents` -- every open image's id -- stays on `op_ping`, unchanged; the tool layer never
    routes it here). `document` bundles dims/base_type/precision/resolution with the layer tree
    and a cheap by-id/name channel listing in one call; `layers` returns just the tree (capped and
    flagged, see `_build_layer_tree`/`MAX_DESCRIBE_LAYER_NODES`); `channels` returns the same
    channels WITH coverage (`_channels_described`), the one part `document` deliberately leaves
    out since it reads full pixel buffers -- and stops after its own time budget on a document with
    many named channels, returning whatever it already read (see `_channels_described`). `filter`
    reports one filter by id, in the exact shape `op_list_filters` reports it in (`_filter_record`,
    via `_find_filter` so a filter_id from a different or closed image is never mistaken for a
    match). `document`/`layers` also report `top_level_count` (the image's real top-level layer
    count, from `get_layers()` directly) and `total_nodes` (how many nodes THIS response carries)
    alongside `truncated`."""
    what = args.get('what')
    if what not in DESCRIBE_TARGETS:
        raise ValueError('what must be one of %s' % ', '.join(DESCRIBE_TARGETS))
    img = _image(args)
    if what == 'filter':
        filter_id = int(lib.require(args, 'filter_id'))
        layer, f = _find_filter(img, filter_id)
        filters, _unknown = _ledger_get(img)
        return _filter_record(filters, layer, f)
    if what == 'layers':
        top_layers = img.get_layers()
        layers, truncated, total_nodes = _build_layer_tree(top_layers)
        return {
            'layers': layers,
            'truncated': truncated,
            'top_level_count': len(top_layers),
            'total_nodes': total_nodes,
        }
    if what == 'channels':
        return _channels_described(img)
    ok, xres, yres = img.get_resolution()
    top_layers = img.get_layers()
    layers, truncated, total_nodes = _build_layer_tree(top_layers)
    return {
        'image': img.get_id(),
        'width': img.get_width(),
        'height': img.get_height(),
        'base_type': img.get_base_type().value_nick,
        'precision': img.get_precision().value_nick,
        'color_profile': _color_profile_info(img),
        'resolution': {'x': xres, 'y': yres} if ok else {'x': None, 'y': None},
        'layers': layers,
        'truncated': truncated,
        'top_level_count': len(top_layers),
        'total_nodes': total_nodes,
        'channels': _channels_summary(img),
    }


# ---- geometry -----------------------------------------------------------------------------
#
# Verified live (GIMP 3.2.6): unmasked filters, named mask CHANNELS, and the editmamei-filters
# ledger parasite all survive every op below -- `Image.crop`, `Item.transform_rotate`,
# `Image.flip`, and `Image.scale` all mutate the existing Image object in place rather than
# replacing it, so a parasite attached to the image is untouched, and layers/channels resize and
# reposition along with their drawable exactly as GIMP's own crop/rotate/flip tools would.
#
# A FILTER's OWN mask is a different story, and NOT what the paragraph above covers. Appending a
# filter while a selection is active bakes that selection in as a fixed internal snapshot at
# that moment -- `Gimp.DrawableFilter` exposes no `get_mask`/`set_mask` of any kind (verified
# live: not in its method list at all), so nothing on the Python API can re-point an EXISTING
# filter's mask at a channel's new content after a transform, no matter what the channel's own
# data ends up looking like. Measured live, per op:
#   - crop: the filter's own confinement survives and stays pixel-aligned with the surviving
#     content (its internal mask is offset/cropped along with everything else).
#   - rotate/flip: the filter's own confinement does NOT move -- it stays pinned to the
#     ORIGINAL, pre-transform pixel positions while the layer/channel content underneath it
#     rotates or flips, so the rendered result is silently wrong (misaligned) even though the
#     channel itself, and the ledger's `mask` field, both look fine.
#   - resize: the filter's own confinement does not scale either; measured as the filter
#     appearing to have NO effect at all afterward (an entirely blank mask), not merely
#     misaligned.
# rotate/flip/resize therefore REFUSE outright (`invalid_argument`) when the image has any filter
# whose ledger record names a mask, rather than silently rendering a masked edit in the wrong
# place -- the same "refuse rather than silently corrupt" contract as `filter op=reorder`. crop
# never refuses for this reason, since it verified correct.
#
# gimp_add_effect's own vignette/motion_blur/drop_shadow filters get a SEPARATE tracking
# mechanism, below (`_snapshot_effect_transform`/`_apply_planned_effect_transform`), that keeps
# their params locked to the content through flip/rotate(right angles only)/resize -- see lib.py's
# "geometry transforms for direction/position-dependent EFFECT params" comment for the full
# design. crop needs none of this: vignette's center is already a fraction of its LAYER's own
# extent, so cropping the layer naturally re-centres it on the new, smaller frame -- intended
# behaviour (the same way Lightroom's post-crop vignette re-centres), not a gap in tracking.

def _live_filter_names(img):
    return {f.get_name() for layer in _all_layers(img) for f in layer.get_filters()}


def _prune_stale_ledger_records(img):
    """Drop ledger records whose name no longer matches any LIVE filter -- the filter behind that
    record is simply gone (deleted outside `filter op=delete`, or a document edited by the GUI or
    another tool), and a stale record left in place would otherwise go on looking like a real,
    still-masked filter to `_classify_geometry_filters` forever. Called at the START of every
    geometry op's masked-filter check, and once at `open` time, so staleness never has a chance to
    accumulate silently. Returns the (possibly pruned) filters dict; writes the ledger back only
    if something was actually pruned."""
    filters, unknown = _ledger_get(img)
    stale = lib.stale_ledger_names(filters, _live_filter_names(img))
    if stale:
        for name in stale:
            filters.pop(name, None)
        _ledger_put(img, filters, unknown, removed=stale)
    return filters


def _classify_geometry_filters(img):
    """(masked_names, unverifiable_names) for every LIVE filter on `img` right now -- the
    ledger-pruned, gi-free classification lives in `lib.classify_geometry_filters`; this just
    supplies it the live GIMP state (every filter's own name + operation) instead of trusting the
    ledger alone, per the settled decision that a live filter the ledger doesn't recognise (never
    ledgered at all, e.g. because its own ledger write was skipped -- see
    `lib.merged_ledger_for_write` -- or one whose name/operation the ledger has no matching record
    for) must be treated as POSSIBLY masked, not silently assumed safe."""
    filters = _prune_stale_ledger_records(img)
    live = [(f.get_name(), f.get_operation_name()) for layer in _all_layers(img) for f in layer.get_filters()]
    return lib.classify_geometry_filters(filters, live)


def _refuse_if_masked_filters(img, op_name, before_hint='Rotate, flip or resize'):
    """`before_hint` names the alternative ordering this op's own refusal message suggests --
    'Rotate, flip or resize' for resize/rotate/flip, 'Extend the canvas' for `gimp_canvas` (see its
    own call site) -- so the advice matches the op that actually refused."""
    masked, unverifiable = _classify_geometry_filters(img)
    if unverifiable:
        # `sorted(set(...))`, not `sorted(...)`: classify_geometry_filters reports a duplicate
        # live filter NAME once per occurrence (so a caller counting what it iterated still gets
        # a consistent count), but the refusal message only needs to name it once.
        raise ValueError(
            '%s cannot proceed: filter(s) %s were not created by Editmamei (no matching ledger '
            'record for their name and operation), so whether they are masked cannot be checked. '
            'Delete them first, or make this geometry change before adding them.'
            % (op_name, ', '.join(repr(n) for n in sorted(set(unverifiable))))
        )
    if masked:
        raise ValueError(
            '%s would misalign the masked filter(s) %s: a filter\'s mask cannot move with '
            'this transform. %s before adding masked filters, or delete '
            'those filters first and re-create them afterwards. Crop is unaffected.'
            % (op_name, ', '.join(repr(n) for n in sorted(set(masked))), before_hint)
        )


# Operations whose params are position/direction-dependent under rotation -- an arbitrary
# (non-right-angle) rotation is refused outright while any LIVE, ledgered filter using one of
# these is present (see lib.py's own "ONLY exact cases are supported" comment for why).
ROTATE_DEPENDENT_OPERATIONS = frozenset({'gegl:vignette', 'gegl:motion-blur-linear', 'gegl:dropshadow'})


def _rotation_sensitive(rec):
    """Whether an arbitrary-angle rotation would misalign this ledger record's filter. A
    gegl:dropshadow with no offset (outline, outer_glow, or a drop_shadow offset to 0,0) is
    symmetric about the content, so only the offset ones are."""
    operation = rec.get('operation')
    if operation == 'gegl:dropshadow':
        params = rec.get('params', {})
        return bool(params.get('x') or params.get('y'))
    return operation in ROTATE_DEPENDENT_OPERATIONS


def _refuse_if_non_right_angle_with_tracked_effects(img, degrees, op_name):
    if lib.is_right_angle_degrees(degrees):
        return
    filters, _unknown = _ledger_get(img)
    live_names = _live_filter_names(img)
    tracked = sorted(
        name for name, rec in filters.items()
        if name in live_names and _rotation_sensitive(rec)
    )
    if tracked:
        raise ValueError(
            '%s cannot use an arbitrary angle (%.4g°) while effect filter(s) %s are present: '
            'only an exact 0/90/180/270-degree rotation keeps them locked to the content. Rotate '
            'at a right angle instead, or delete these filters first and re-add them afterwards.'
            % (op_name, degrees, ', '.join(repr(n) for n in tracked))
        )


def _snapshot_effect_transform(img, op_name, transform_fn, layers=None):
    """Precompute every ledgered effect filter's new params from a SNAPSHOT of the current
    ledger, validate each against this bridge's own field ranges, and raise -- refusing `op_name`
    outright -- if anything would land out of range, ALL BEFORE anything is mutated. Working from
    a snapshot (rather than re-reading `filters` mid-loop, which a naive loop could otherwise
    transform twice over if two live filters were ever ledgered under the same name) is what makes
    this safe to call before the geometry op has committed to anything.

    `transform_fn(operation, params, layer)` is called once per live, ledgered filter still
    present -- `layer` is that filter's OWNING layer, queried for its CURRENT (pre-mutation)
    dimensions where the transform needs them (only rotate's vignette case does; flip and resize
    ignore it). Returns {filter_name: (operation, new_params)} for every filter transform_fn
    actually changed -- callers apply these with `_apply_planned_effect_transform` AFTER the
    geometry mutation itself. A filter transform_fn has nothing to change for (black_white,
    add_noise, and every gimp_add_adjustment type -- out of scope for this table, see lib.py's own
    comment) comes back with the SAME values (by `==`) and is simply absent from the result.

    `layers`, when given, scopes the walk to exactly those layers instead of the whole image --
    `gimp_transform_layer`'s own use, scoped to the target's subtree (`_layer_subtree`), since
    that op only ever transforms one layer (or, for a group, its own descendants), never every
    layer in the image the way the whole-canvas geometry ops below do."""
    filters, _unknown = _ledger_get(img)
    if not filters:
        return {}
    snapshot = {
        name: (rec['operation'], dict(rec['params']), lib.record_type(rec))
        for name, rec in filters.items()
    }
    planned = {}
    for layer in (layers if layers is not None else _all_layers(img)):
        for f in layer.get_filters():
            entry = snapshot.get(f.get_name())
            if entry is None or entry[0] != f.get_operation_name():
                continue
            operation, params, type_ = entry
            new_params = lib.clamp_effect_transform(type_, transform_fn(operation, params, layer))
            if new_params == params:
                continue
            lib.validate_effect_transform(op_name, operation, f.get_name(), new_params, type_)
            planned[f.get_name()] = (operation, new_params)
    return planned


def _apply_planned_effect_transform(img, planned):
    """Push each planned (operation, new_params) -- already validated by
    `_snapshot_effect_transform` -- into the live GEGL config and the ledger record. Called AFTER
    the geometry mutation.

    A live update failure for one filter does not stop the others. The ledger must always match
    what actually renders, so a failure never leaves the ledger record at the new (unapplied)
    params: this instead tries to restore the filter's OLD params live (best effort -- if that
    ALSO fails, the filter is simply left wherever the failed attempt left it) and keeps the ledger
    record at the OLD params either way. The filter's name is collected and returned so the caller
    can report it (`effect_update_failures`) -- a silent partial failure here would otherwise look
    identical to a filter the geometry op never touched at all. Every vignette is then refit to
    its layer's new shape (`_refit_vignettes`), planned or not."""
    if not planned:
        return _refit_vignettes(img)
    failures = []
    filters, unknown = _ledger_get(img)
    for layer in _all_layers(img):
        for f in layer.get_filters():
            entry = planned.get(f.get_name())
            if entry is None:
                continue
            operation, new_params = entry
            rec = filters.get(f.get_name())
            old_params = rec['params'] if rec is not None else None
            try:
                _configure_filter(f.get_config(), operation, new_params, layer)
                f.update()
            except Exception as e:
                failures.append(f.get_name())
                sys.stderr.write(
                    'geometry transform: live update failed for filter %r (%s): %s -- '
                    'restoring its old params\n' % (f.get_name(), operation, e)
                )
                if old_params is not None:
                    try:
                        _configure_filter(f.get_config(), operation, old_params, layer)
                        f.update()
                    except Exception as restore_error:
                        sys.stderr.write(
                            'geometry transform: restoring filter %r also failed: %s\n'
                            % (f.get_name(), restore_error)
                        )
                continue  # ledger record stays at old_params -- never advances to new_params
            if rec is not None:
                rec['params'] = new_params
    _ledger_put(img, filters, unknown)
    return failures + [name for name in _refit_vignettes(img) if name not in failures]


def op_crop(args):
    img = _image(args)
    left, top = int(lib.require(args, 'left')), int(lib.require(args, 'top'))
    width, height = int(lib.require(args, 'width')), int(lib.require(args, 'height'))
    # `Image.crop(width, height, left, top)` is a raw resize-the-canvas primitive underneath --
    # it happily accepts a rectangle that's partly or fully outside the existing image (left/top
    # negative, or left+width/top+height past the current edges), silently padding the new canvas
    # with blank space rather than erroring. This bridge's `crop` is meant to be a bounds-checked
    # sub-rectangle of what's already there (the same contract `preview`'s `region` and
    # `histogram`/`compare`'s regions already enforce), so `left`/`top`/`width`/`height` are
    # validated against the CURRENT image bounds first (`invalid_argument` if not), same as any
    # other region. The DoS floor `resize` validates its own target against is applied too --
    # belt-and-braces, since a bounds-checked rectangle is already capped by the source image's own
    # size, but this keeps the two geometry ops' size ceiling identical rather than assuming that.
    lib.validate_region({'x': left, 'y': top, 'width': width, 'height': height}, img.get_width(), img.get_height())
    width, height = lib.validate_resize_dims(width, height)
    Gimp.Selection.none(img)  # see op_open: geometry always applies to the whole canvas
    img.crop(width, height, left, top)
    try:
        failures = _refit_vignettes(img)
    finally:
        _drop_proxies(img.get_id())
    result = {'width': img.get_width(), 'height': img.get_height()}
    if failures:
        result['effect_update_failures'] = failures
    return result


def op_resize(args):
    """Scale the image (and every layer/channel in it) -- Photoshop's "Image Size", not "Canvas
    Size" (that's `crop`). `width`/`height` given together stretch to exactly that box;
    given alone, the other side is derived to keep aspect; `long_edge` scales so the longer side
    lands there."""
    img = _image(args)
    _refuse_if_masked_filters(img, 'resize')
    width, height, long_edge = args.get('width'), args.get('height'), args.get('long_edge')
    w0, h0 = img.get_width(), img.get_height()
    if long_edge is not None:
        long_edge = int(long_edge)
        if long_edge <= 0:
            raise ValueError('long_edge must be positive')
        scale = float(long_edge) / max(w0, h0)
        width, height = max(1, round(w0 * scale)), max(1, round(h0 * scale))
    elif width is not None and height is not None:
        width, height = int(width), int(height)
    elif width is not None:
        width = int(width)
        height = max(1, round(h0 * (width / float(w0))))
    elif height is not None:
        height = int(height)
        width = max(1, round(w0 * (height / float(h0))))
    else:
        raise ValueError('resize needs one of width, height, or long_edge')
    width, height = lib.validate_resize_dims(width, height)
    scale_x, scale_y = width / float(w0), height / float(h0)
    planned = _snapshot_effect_transform(
        img, 'resize',
        lambda operation, params, layer: lib.resize_effect_params(operation, params, scale_x, scale_y),
    )
    Gimp.Selection.none(img)  # see op_open: geometry always applies to the whole canvas
    img.scale(width, height)
    failures = _apply_planned_effect_transform(img, planned)
    _drop_proxies(img.get_id())
    result = {'width': img.get_width(), 'height': img.get_height()}
    if failures:
        result['effect_update_failures'] = failures
    return result


def op_rotate(args):
    """Arbitrary-degree rotate (straighten): `Image.rotate` only offers the three 90-degree
    multiples, so every angle goes through `Item.transform_rotate` instead. `expand` resizes the
    canvas to the rotated layers' new bounds (`Image.resize_to_layers`); without it the canvas
    stays put and rotated content can fall outside it, same as a Photoshop free-transform without
    "reveal all". Any angle is accepted -- UNLESS a position/direction-dependent effect filter
    (vignette, motion_blur, drop_shadow) is present, in which case only an exact 0/90/180/270
    degrees is allowed (`_refuse_if_non_right_angle_with_tracked_effects`; see lib.py's own "ONLY
    exact cases are supported" comment for why).

    `transform_rotate`'s second argument is `auto_center` -- confusingly, passing True means
    "IGNORE the center_x/center_y given and use this item's own bounds' center instead," not
    "yes, use the center I computed." That must be False here: every layer AND every named mask
    channel has to rotate around the exact SAME point (the image's own center) to stay aligned
    with each other, and `auto_center=True` would rotate each one around its own individual
    center instead, which only happens to look right when there is nothing else to line up
    against. Refuses outright when a masked filter is present -- see this section's own comment
    for why rotating the channel isn't enough to keep such a filter's rendering aligned."""
    img = _image(args)
    _refuse_if_masked_filters(img, 'rotate')
    degrees = float(lib.require(args, 'degrees'))
    expand = bool(args.get('expand', False))
    _refuse_if_non_right_angle_with_tracked_effects(img, degrees, 'rotate')
    # Every affected filter's new params are computed and range-validated from each owning
    # layer's CURRENT (pre-rotation) dimensions before anything below mutates the image -- see
    # `_snapshot_effect_transform`'s own doc comment.
    planned = _snapshot_effect_transform(
        img, 'rotate',
        lambda operation, params, layer: lib.rotate_effect_params(
            operation, params, degrees, layer.get_width(), layer.get_height()
        ),
    )
    # With a selection active, transform_rotate moves only the selected pixels and leaves a
    # floating selection behind (see op_open).
    Gimp.Selection.none(img)
    old_w, old_h = img.get_width(), img.get_height()
    cx, cy = old_w / 2.0, old_h / 2.0
    angle = math.radians(degrees)
    for layer in img.get_layers():
        layer.transform_rotate(angle, False, cx, cy)
    for channel in img.get_channels():
        channel.transform_rotate(angle, False, cx, cy)
    if expand:
        img.resize_to_layers()
    failures = _apply_planned_effect_transform(img, planned)
    _drop_proxies(img.get_id())
    result = {'width': img.get_width(), 'height': img.get_height(), 'degrees': degrees}
    if failures:
        result['effect_update_failures'] = failures
    return result


_FLIP_ORIENTATIONS = {
    'horizontal': Gimp.OrientationType.HORIZONTAL,
    'vertical': Gimp.OrientationType.VERTICAL,
}


def op_flip(args):
    """Refuses outright when a masked filter is present -- see the geometry section's own comment
    for why flipping the channel isn't enough to keep such a filter's rendering aligned."""
    orientation = args.get('orientation')
    if orientation not in _FLIP_ORIENTATIONS:
        raise ValueError('orientation must be one of %s' % sorted(_FLIP_ORIENTATIONS))
    img = _image(args)
    _refuse_if_masked_filters(img, 'flip')
    planned = _snapshot_effect_transform(
        img, 'flip',
        lambda operation, params, layer: lib.flip_effect_params(operation, params, orientation),
    )
    Gimp.Selection.none(img)  # see op_open: geometry always applies to the whole canvas
    img.flip(_FLIP_ORIENTATIONS[orientation])
    failures = _apply_planned_effect_transform(img, planned)
    _drop_proxies(img.get_id())
    result = {'width': img.get_width(), 'height': img.get_height()}
    if failures:
        result['effect_update_failures'] = failures
    return result


def _proxy_render(img, max_px):
    """A flattened, downscaled render of img with its live filters: the proxy plus mirrored
    filters. Caller deletes it. Returns (dup, unmirrored_filters) -- the second element is
    `_mirror_filters`'s own return value, surfaced by every caller's result as
    `unmirrored_filters`."""
    dup = _proxy(img, max_px).duplicate()
    try:
        unmirrored = _mirror_filters(img, dup)
        dup.flatten()
    except Exception:
        dup.delete()
        raise
    return dup, unmirrored


def _region_full_res(img, region):
    """Full-res copy of `region`, flattened, and its one layer. Caller deletes it. Rendered by
    `_baked_flat`: the filters run at native resolution BEFORE any later downscale, so this is exact,
    unlike the preview proxy (which shrinks the base first and then has to approximate a spatial
    filter's radius, see `_mirror_filters`), and only on the region plus the filters' reach.

    `region` is validated against `img`'s FULL-RES bounds before anything is copied (partly or fully
    outside raises `invalid_argument` rather than silently clamping to whatever sliver overlaps)."""
    x, y, w, h = lib.validate_region(region, img.get_width(), img.get_height())
    return _baked_flat(img, (x, y, w, h))


def _scale_to_max(dup, max_px):
    w, h = dup.get_width(), dup.get_height()
    scale = min(1.0, float(max_px) / max(w, h))
    if scale < 1.0:
        dup.scale(max(1, round(w * scale)), max(1, round(h * scale)))
    return dup


def op_preview(args):
    """Proxy render with live filters, by default; `region` renders a full-res crop instead (see
    `_region_full_res`), which is exact for spatial filters rather than approximate. `proxy` in
    the result says which route was used, so the tool layer can flag a spatial filter's preview
    as approximate only when it actually is.

    Every preview leaves the bridge through `_export_stripped` -- the SAME metadata-stripping,
    format-refusing writer `export` uses -- because a preview routinely goes to a cloud model and
    a source photo's EXIF/GPS must never ride along on that path either.

    `filters: false` renders the document without its live filters (its pixel layers only, as
    they are composited), at no filter cost whatever the stack: a selection model finds objects in
    the photo itself, and a heavy filter stack would otherwise be rendered for every request."""
    img = _image(args)
    max_px = lib.validate_max_px(int(args.get('max_px', 1024)))
    region = args.get('region')
    out_path = lib.require(args, 'out_path')
    if args.get('filters', True) is False:
        if region:
            x, y, w, h = lib.validate_region(region, img.get_width(), img.get_height())
            dup = _filter_free_copy(img)
            try:
                dup.crop(w, h, x, y)
            except Exception:
                dup.delete()
                raise
        else:
            dup = _proxy(img, max_px).duplicate()
        try:
            dup.flatten()
            _scale_to_max(dup, max_px)
            _export_stripped(dup, out_path)
            return {'path': out_path, 'width': dup.get_width(), 'height': dup.get_height(),
                    'document_width': img.get_width(), 'document_height': img.get_height(),
                    'proxy': not region, 'filters': False}
        finally:
            dup.delete()
    if region:
        dup, _layer = _region_full_res(img, region)
        try:
            _scale_to_max(dup, max_px)
            _export_stripped(dup, out_path)
            return {'path': out_path, 'width': dup.get_width(), 'height': dup.get_height(),
                    'document_width': img.get_width(), 'document_height': img.get_height(),
                    'proxy': False}
        finally:
            dup.delete()
    dup, unmirrored = _proxy_render(img, max_px)
    try:
        _export_stripped(dup, out_path)
        return {'path': out_path, 'width': dup.get_width(), 'height': dup.get_height(),
                'document_width': img.get_width(), 'document_height': img.get_height(),
                'proxy': True, 'unmirrored_filters': unmirrored}
    finally:
        dup.delete()


class _ProxyMaskUnreliable(ValueError):
    """A downscaled measurement copy cannot measure this mask: it is empty there, or mostly edge
    pixels. Scaling blurs a thin mask's edges and the pixels under it into their neighbors (a
    one-pixel line reads as a pale smear), so the caller re-measures at full resolution."""


def _channel_stats_from(dup, layer, channels, mask=None, scaled=False):
    """Per-channel stats of `layer` (in `dup`). With `mask` (a channel name that `dup` carries --
    every render here is a duplicate of the document, so its channels came along, scaled or
    cropped with it), only the pixels the channel selects at 50% or more are counted. `scaled`
    marks a downscaled copy: a mask that is empty or edge-dominated there (see
    `lib.MASK_EDGE_FRACTION_MAX`) raises `_ProxyMaskUnreliable`, not a plain refusal."""
    w, h = dup.get_width(), dup.get_height()
    buf = layer.get_buffer()
    rect = Gegl.Rectangle.new(0, 0, w, h)
    rgb = buf.get(rect, 1.0, "R'G'B' u8", Gegl.AbyssPolicy.NONE) if set(channels) - {'luminance'} else None
    lum = buf.get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE) if 'luminance' in channels else None
    flags = None
    if mask is not None:
        ch = _find_channel(dup, mask)
        if ch is None:
            raise lib.OpError('gimp_op_failed', 'the render lost the mask channel %r' % mask)
        raw = bytes(ch.get_buffer().get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE))
        flags = lib.mask_flags(raw)
        if scaled and not lib.mask_is_proxy_reliable(raw):
            raise _ProxyMaskUnreliable('mask %r is too thin to measure on a downscaled copy' % mask)
        if not any(flags):
            raise ValueError('mask %r selects no pixels in the measured area' % mask)
    out = {}
    for ch in channels:
        data = lum if ch == 'luminance' else rgb[('red', 'green', 'blue').index(ch)::3]
        out[ch] = lib.channel_stats(lib.select_masked(data, flags) if flags is not None else data)
    selected = flags.count(1) if flags is not None else w * h
    return w, h, out, selected


def op_histogram(args):
    """Stats for several channels from ONE render. Default (whole image): the 1024 px preview
    render (~0.3 s), or the full-resolution composite with exact=True (~3.7 s for 24 MP with
    filters). `region`: computed on the (mirrored) proxy when the region maps to at least
    `lib.MIN_PROXY_REGION_PX` on a side there, else a full-res crop -- same "too few proxy
    samples to mean anything" reasoning as `lib.MIN_PROXY_REGION_PX`'s own docstring; exact=True
    always forces the full-res crop regardless of size.

    `mask` (a channel name): only the pixels that channel selects at 50% or more (an unweighted,
    thresholded count -- no partial credit for feathered edges) enter the stats, and `pixels` is
    that count. The channel travels with the measurement copy, so it is read at the copy's scale."""
    img = _image(args)
    channels = args.get('channels') or list(lib.HIST_CHANNELS)
    bad = [c for c in channels if c not in lib.HIST_CHANNELS]
    if bad:
        raise ValueError('channels must be drawn from %s, got %s' % (list(lib.HIST_CHANNELS), bad))
    exact = bool(args.get('exact', False))
    mask = args.get('mask')
    if mask is not None:
        if not isinstance(mask, str) or not mask:
            raise ValueError('mask must be a channel name')
        _require_channel(img, mask)
    region = args.get('region')
    if region:
        lib.validate_region(region, img.get_width(), img.get_height())

    if region and not exact:
        img_w = img.get_width()
        scale = min(1.0, 1024.0 / max(img_w, img.get_height())) if img_w else 1.0
        px, py, pw, ph = lib.region_to_proxy_px(region, scale)
        if pw >= lib.MIN_PROXY_REGION_PX and ph >= lib.MIN_PROXY_REGION_PX:
            dup, unmirrored = _proxy_render(img, 1024)
            try:
                px = min(px, max(0, dup.get_width() - 1))
                py = min(py, max(0, dup.get_height() - 1))
                pw = min(pw, dup.get_width() - px)
                ph = min(ph, dup.get_height() - py)
                dup.crop(pw, ph, px, py)
                layer = dup.flatten()
                w, h, out, selected = _channel_stats_from(dup, layer, channels, mask, scaled=True)
                return {'exact': False, 'width': w, 'height': h, 'pixels': selected, 'channels': out,
                        'unmirrored_filters': unmirrored, 'mask': mask}
            except _ProxyMaskUnreliable:
                pass  # the mask is finer than the proxy allows: measure the full-res crop below
            finally:
                dup.delete()
        region = dict(region)  # fall through to the full-res path below
        exact = True

    unmirrored = []
    if not region and not exact:
        dup, unmirrored = _proxy_render(img, 1024)
        layer = dup.get_layers()[0]
        try:
            w, h, out, selected = _channel_stats_from(dup, layer, channels, mask, scaled=True)
        except _ProxyMaskUnreliable:
            exact = True  # a hairline mask lost to the scale-down: measure at full resolution
        finally:
            dup.delete()
    if region or exact:
        if region:
            dup, layer = _region_full_res(img, region)
        else:
            dup, layer = _composite(img)
        try:
            w, h, out, selected = _channel_stats_from(dup, layer, channels, mask)
        finally:
            dup.delete()
    result = {'exact': exact, 'width': w, 'height': h, 'pixels': selected, 'channels': out, 'mask': mask}
    if not region and not exact:
        result['unmirrored_filters'] = unmirrored
    return result


def op_compare(args):
    """`mode: 'before_after'` -- proxy base (no filters) vs proxy+filters (both the existing
    preview-proxy machinery already builds), per-channel stat deltas, optional paired preview
    JPEGs. `mode: 'regions'` -- the same per-channel stats for two rects, no delta (the caller
    compares)."""
    img = _image(args)
    mode = args.get('mode')
    channels = args.get('channels') or list(lib.HIST_CHANNELS)
    bad = [c for c in channels if c not in lib.HIST_CHANNELS]
    if bad:
        raise ValueError('channels must be drawn from %s, got %s' % (list(lib.HIST_CHANNELS), bad))

    if mode == 'before_after':
        region = args.get('region')
        if region:
            lib.validate_region(region, img.get_width(), img.get_height())
        max_px = lib.validate_max_px(int(args.get('max_px', 1024)))
        # Both duplicates' CREATION now lives inside this try (it used to happen before the try
        # started), and each is set to None first: if `_proxy_render` (building `after`) raised
        # right after `base` was already a real duplicate, the old code's `finally` never even
        # started running, so `base` leaked. Guarding each delete on "was it actually assigned"
        # lets either half's construction fail without leaking the other.
        base = None
        after = None
        try:
            base = _proxy(img, max_px).duplicate()
            after, unmirrored = _proxy_render(img, max_px)
            if region:
                img_w = img.get_width()
                scale = min(1.0, float(max_px) / max(img_w, img.get_height())) if img_w else 1.0
                px, py, pw, ph = lib.region_to_proxy_px(region, scale)
                for dup in (base, after):
                    x = min(px, max(0, dup.get_width() - 1))
                    y = min(py, max(0, dup.get_height() - 1))
                    w = min(pw, dup.get_width() - x)
                    h = min(ph, dup.get_height() - y)
                    dup.crop(w, h, x, y)
            base_layer, after_layer = base.flatten(), after.flatten()
            _bw, _bh, before_stats, _bn = _channel_stats_from(base, base_layer, channels)
            _aw, _ah, after_stats, _an = _channel_stats_from(after, after_layer, channels)
            deltas = {}
            for ch in channels:
                b, a = before_stats[ch], after_stats[ch]
                deltas[ch] = {
                    k: round(a[k] - b[k], 3) for k in ('mean', 'median', 'p1', 'p5', 'p95', 'p99')
                }
            result = {'before': before_stats, 'after': after_stats, 'delta': deltas, 'proxy': True,
                      'unmirrored_filters': unmirrored}
            before_path, after_path = args.get('before_path'), args.get('after_path')
            if before_path:
                _export_stripped(base, before_path)
                result['before_path'] = before_path
            if after_path:
                _export_stripped(after, after_path)
                result['after_path'] = after_path
            return result
        finally:
            if base is not None:
                base.delete()
            if after is not None:
                after.delete()

    if mode == 'regions':
        region_a, region_b = args.get('region_a'), args.get('region_b')
        if not region_a or not region_b:
            raise ValueError('regions mode needs both region_a and region_b')
        dup_a, layer_a = _region_full_res(img, region_a)
        try:
            _wa, _ha, stats_a, _na = _channel_stats_from(dup_a, layer_a, channels)
        finally:
            dup_a.delete()
        dup_b, layer_b = _region_full_res(img, region_b)
        try:
            _wb, _hb, stats_b, _nb = _channel_stats_from(dup_b, layer_b, channels)
        finally:
            dup_b.delete()
        return {'region_a': stats_a, 'region_b': stats_b, 'proxy': False}

    raise ValueError("mode must be one of 'before_after', 'regions'")


def _strip_metadata(cfg, fmt):
    """Switch off every metadata-carrying option on an export config. Which options must exist,
    and which are set only when present, is decided by `lib.metadata_strip_settings` (gi-free, so
    the fail-loud path for a missing required option is unit-tested)."""
    prop_names = {p.name for p in cfg.list_properties()}
    for name in lib.metadata_strip_settings(fmt, prop_names):
        cfg.set_property(name, False)


def _export_stripped(dup, path, options=None, color_profile='srgb', embed_srgb=False):
    """The ONE place any flattened raster copy leaves the bridge -- `export`'s own flat branch,
    every `preview` (whole-image or region), and `compare`'s before/after outputs all go through
    this, so there is exactly one spot that decides how metadata is handled and what formats are
    even reachable, instead of N call sites that could each get it slightly differently (the
    original bug: `preview`/`compare` called a bare `Gimp.file_save`, which has no
    metadata-stripping properties to set AT ALL, while `export`'s own catch-all branch for an
    unrecognised extension did the exact same bare, unstripped save).

    Refuses any extension outside jpg/jpeg/png/webp/tif/tiff/pdf outright (`invalid_argument`) --
    there is no metadata-safe fallback for a format this bridge doesn't know the export
    procedure's properties for, so silently falling back to an unstripped save is not an option.

    Metadata: EXIF/XMP/IPTC/thumbnail/comment are always stripped via the format's own export
    config (verified live that GIMP's own defaults do NOT strip a source image's EXIF/GPS through
    `file-jpeg-export`, so this cannot be left to the exporter's defaults). The image's attached
    `Gimp.Metadata` is also cleared on `dup` itself before saving, belt-and-braces alongside the
    config flags (which are the mechanism actually verified to control what lands in the file).

    Bit depth: png/tiff accept `bit_depth: 8 | 16` (default 8); jpeg/webp are always 8-bit. Either
    way `dup`'s precision is converted to match BEFORE saving -- after a 16/32-bit `precision`
    promotion at open time, the flattened duplicate would otherwise still carry that higher bit
    depth into an export that never asked for it.

    Color profile: `color_profile` (lib.COLOR_PROFILE_TARGETS) converts `dup` first; previews and
    compare images pass 'srgb', since they are looked at by viewers and models that may not color
    manage. The profile is then written unless it is the built-in sRGB. Every export procedure's
    `include-color-profile` defaults to False when run non-interactively (verified live, GIMP
    3.2.6), so it is always set explicitly: left alone, a Display P3 photo is written untagged and
    its colors read as sRGB, visibly duller. `embed_srgb` writes the sRGB profile even though it is
    the built-in one (an export that asked for `color_profile` 'srgb' by name gets a tagged file).
    PDF: one page from `dup`, its size the pixels at the image's resolution. file-pdf-export has no
    metadata, quality or profile options (verified live, GIMP 3.2), so the page is converted to
    sRGB (gray stays gray) and written untagged (`lib.export_color_target`); cairo writes no EXIF.
    Returns the written profile, as results report it."""
    options = options or {}
    ext = os.path.splitext(path)[1].lower()
    fmt = lib.EXPORT_FORMATS.get(ext)
    if fmt is None:
        raise ValueError(
            'export path must end in .jpg, .jpeg, .png, .webp, .tif, .tiff, or .pdf (got %r)' % ext
        )
    color_profile = lib.export_color_target(fmt, color_profile)
    converted_from = _apply_color_profile(dup, color_profile)
    _export_precision(dup, options if fmt in ('png', 'tiff') else {})
    try:
        dup.set_metadata(Gimp.Metadata.new())
    except Exception:
        pass
    if fmt == 'pdf':
        proc = Gimp.get_pdb().lookup_procedure('file-pdf-export')
        cfg = proc.create_config()
        cfg.set_property('image', dup)
        cfg.set_property('file', Gio.File.new_for_path(path))
        cfg.set_property('vectorize', False)
        cfg.set_property('layers-as-pages', False)
        _run_export(proc, cfg, path)
        return _written_profile(dup, False, converted_from)

    pdb = Gimp.get_pdb()
    proc_name = {
        'jpeg': 'file-jpeg-export', 'png': 'file-png-export',
        'webp': 'file-webp-export', 'tiff': 'file-tiff-export',
    }[fmt]
    proc = pdb.lookup_procedure(proc_name)
    cfg = proc.create_config()
    if fmt == 'jpeg':
        cfg.set_property('quality', lib.pct_to_unit('quality', options.get('quality', 90), 1.0, 100.0))
    elif fmt == 'png':
        cfg.set_property(
            'compression', lib.validate_int_range('compression', options.get('compression', 3), 0, 9)
        )
    elif fmt == 'webp':
        cfg.set_property(
            'quality', lib.validate_range('quality', options.get('quality', 90), 0.0, 100.0)
        )
        cfg.set_property('lossless', bool(options.get('lossless', False)))
    elif fmt == 'tiff':
        cfg.set_property(
            'compression',
            lib.validate_choice('compression', options.get('compression', 'none'), lib.TIFF_COMPRESSIONS),
        )
    cfg.set_property('image', dup)
    cfg.set_property('file', Gio.File.new_for_path(path))
    _strip_metadata(cfg, fmt)
    embedded = embed_srgb or not _has_builtin_profile(dup)
    if embed_srgb and _has_builtin_profile(dup):
        # The built-in sRGB is the image's profile only by default; attach it so the exporter has one to write.
        dup.set_color_profile(_builtin_profile_for(dup))
    cfg.set_property('include-color-profile', embedded)
    _run_export(proc, cfg, path)
    return _written_profile(dup, embedded, converted_from)


def _written_profile(dup, embedded, converted_from):
    info = _color_profile_info(dup)
    info['embedded'] = embedded
    info['converted_from'] = converted_from
    return info


def _drop_psd_resource(path, resource_id):
    """Rewrite the PSD at `path` without image resource `resource_id`. Only the header and the
    resource section are read into memory; the layer and image data are copied through as they
    are, to a temporary file in the same folder that then replaces the original."""
    # Dot-prefixed, so nothing that lists the folder for files to serve can pick up a leftover.
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or '.', prefix='.', suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as dst, open(path, 'rb') as src:
            head = src.read(26)
            color_len = src.read(4)
            color = src.read(int.from_bytes(color_len, 'big'))
            res_len = int.from_bytes(src.read(4), 'big')
            section = src.read(res_len)
            try:
                if head[:4] != b'8BPS' or len(section) != res_len:
                    raise ValueError('truncated header')
                kept = lib.psd_resources_without(section, resource_id)
            except ValueError:
                raise lib.OpError('gimp_op_failed', 'could not finish %s' % os.path.basename(path))
            dst.write(head + color_len + color + len(kept).to_bytes(4, 'big') + kept)
            shutil.copyfileobj(src, dst, 1 << 20)
        shutil.copymode(path, tmp)  # mkstemp's 0600 would otherwise replace the export's own mode
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _export_precision(img, options):
    """Convert `img` to the requested 8/16-bit non-linear precision before it is written, so a
    16/32-bit `precision` promotion at open time never leaks into an export that didn't ask for
    it."""
    bit_depth = lib.validate_choice('bit_depth', options.get('bit_depth', 8), lib.BIT_DEPTHS)
    target = Gimp.Precision.U16_NON_LINEAR if bit_depth == 16 else Gimp.Precision.U8_NON_LINEAR
    if img.get_precision() != target:
        img.convert_precision(target)


def _run_export(proc, cfg, path):
    # A failed write does not raise: run() returns an EXECUTION_ERROR status with GIMP's message
    # as the second value (verified live, GIMP 3.2.6, writing into a missing directory).
    result = proc.run(cfg)
    if result.index(0) != Gimp.PDBStatusType.SUCCESS:
        name = os.path.basename(path)
        detail = result.index(1) if result.length() > 1 else result.index(0).value_nick
        # GIMP's message quotes the full path ("Could not open '<path>' for writing"); keep just
        # the file name, as every other message here does.
        detail = str(detail)
        for spelling in sorted({Gio.File.new_for_path(path).get_path() or path, path}, key=len, reverse=True):
            detail = detail.replace(spelling, name)
        raise lib.OpError('gimp_op_failed', 'could not write %s: %s' % (name, detail))


def _export_layered(img, path, options):
    """Write `img` to a layered .psd, from a duplicate so the live document is never touched.

    PSD has no live filters, so on the duplicate: hidden filters are deleted (they render nothing),
    every other layer's filters are baked in place, and a group carrying its own filter is merged
    into one raster layer (`lib.layered_bake_plan`; the exporter silently drops a group's filter,
    verified live on GIMP 3.2.6). Layer masks, opacity, blend modes, visibility and the other
    groups survive the round trip. Text layers are written as pixels: GIMP's PSD exporter has no
    text-layer support.

    Photoshop blends layers in gamma space while GIMP blends most modes in linear light, so a
    layer below 100% opacity, or with a mode other than normal, can look different there
    (measured: a 60% normal layer drifted ~22 levels on average; multiply ~4; screen and overlay
    0). Those layers are listed in the result rather than silently "fixed", since no PSD setting
    can carry GIMP's blend space.

    Metadata: same rule as `_export_stripped` -- the duplicate's `Gimp.Metadata` is cleared and
    file-psd-export's own include-exif/xmp/iptc/thumbnail switches are turned off (verified live
    that with them off the file has no EXIF (1058) or XMP (1060) image resource)."""
    lib.validate_choice('bit_depth', options.get('bit_depth', 8), lib.BIT_DEPTHS)
    dup = img.duplicate()
    try:
        layers = _all_layers(dup)
        rasterized_text = [l.get_name() for l in layers if l.is_text_layer()]
        for layer in layers:
            for f in layer.get_filters():
                if not f.get_visible():
                    f.delete()
        nodes = []
        for layer in layers:
            parent = layer.get_parent()
            nodes.append((layer.get_id(), parent.get_id() if parent else None, layer.is_group(),
                          bool(layer.get_filters())))
        merge_groups, bake_layers = lib.layered_bake_plan(nodes)
        for layer_id in bake_layers:
            _bake_one(Gimp.Layer.get_by_id(layer_id))
        merged_groups = []
        for group_id in merge_groups:
            group = Gimp.Layer.get_by_id(group_id)
            merged_groups.append(group.get_name())
            group.merge()
        converted_from = _apply_color_profile(dup, options.get('color_profile', 'keep'))
        _export_precision(dup, options)
        ppi = lib.validate_ppi(options)
        if ppi is not None:
            dup.set_resolution(ppi, ppi)
        try:
            dup.set_metadata(Gimp.Metadata.new())
        except Exception:
            pass

        proc = Gimp.get_pdb().lookup_procedure('file-psd-export')
        cfg = proc.create_config()
        cfg.set_property('image', dup)
        cfg.set_property('file', Gio.File.new_for_path(path))
        _strip_metadata(cfg, 'psd')
        _run_export(proc, cfg, path)
        # file-psd-export writes the profile whatever include-color-profile says (verified live,
        # GIMP 3.2.6), so the built-in sRGB is taken out of the written file instead: an untagged
        # file reads as sRGB anyway.
        embedded = options.get('color_profile') == 'srgb' or not _has_builtin_profile(dup)
        if not embedded:
            _drop_psd_resource(path, lib.PSD_ICC_RESOURCE)

        final = _all_layers(dup)
        may_blend_differently = [
            l.get_name() for l in final
            if l.get_visible() and (l.get_opacity() < 100.0 or l.get_mode() != Gimp.LayerMode.NORMAL)
        ]
        return {
            'layers': len(final),
            'merged_groups': merged_groups,
            'rasterized_text': rasterized_text,
            'may_blend_differently': may_blend_differently,
            'color_profile': _written_profile(dup, embedded, converted_from),
        }
    finally:
        dup.delete()


def op_export(args):
    """Writes path by extension: .xcf saves the live document, .psd writes a layered copy via
    `_export_layered` (filters baked, metadata stripped, bit_depth 8 or 16, default 8), anything
    else exports a flattened copy via `_export_stripped` (metadata stripped; jpeg quality 1-100
    default 90; png compression 0-9 default 3 -- GIMP's own default of 9 measured far slower for
    negligible size gain; webp quality 0-100 default 90 + lossless; tiff compression, default
    'none'; png/tiff bit_depth 8 or 16, default 8; pdf one sRGB page).

    `ppi` sets the print resolution written into the file (pixels unchanged), so a 10800 x 7200
    poster at 300 ppi opens as 36 x 24 in; a PDF page takes its size from it.

    `keep_alpha` (png / webp only) merges the visible layers onto a transparent canvas instead of
    flattening onto the background color, so the file keeps its transparency.

    Flat exports render a flattened copy first (`_baked_flat`) and save that. Handing the live
    document to file_save lets the exporter render the filters itself, which measured 9.3 s for a
    24 MP JPEG with three curves; flatten (3.0 s) + save of the flat copy (1.0 s) gives the same pixels."""
    img = _image(args)
    path = lib.require(args, 'path')
    keep_alpha = lib.validate_keep_alpha(args, path)
    color_profile = lib.validate_choice(
        'color_profile', args.get('color_profile', 'keep'), lib.COLOR_PROFILE_TARGETS
    )
    # Refused before the full-resolution render, not after it.
    if color_profile == 'adobe-rgb' and img.get_base_type() == Gimp.ImageBaseType.GRAY:
        raise ValueError("color_profile 'adobe-rgb' needs an RGB image; this one is grayscale")
    if path.lower().endswith('.xcf') and color_profile != 'keep':
        raise ValueError(".xcf saves the working document as it is; color_profile must be 'keep'")
    ppi = lib.validate_ppi(args)
    if ppi is not None and path.lower().endswith('.xcf'):
        raise ValueError('.xcf saves the working document as it is; ppi is for exports')
    if ppi is not None and path.lower().endswith('.webp'):
        raise ValueError('ppi: a .webp stores no print resolution; use .jpg, .png, .tif, .pdf or .psd')
    fmt = lib.EXPORT_FORMATS.get(os.path.splitext(path)[1].lower())
    if fmt is not None:
        lib.export_color_target(fmt, color_profile)  # refuses an impossible pdf profile before the render
    if path.lower().endswith('.xcf'):
        # file_save reports a failed write by returning False, not by raising (verified live).
        if not Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(path), None):
            raise lib.OpError(
                'gimp_op_failed',
                'could not save %s (check that the folder exists and is writable)'
                % os.path.basename(path),
            )
    elif os.path.splitext(path)[1].lower() in lib.LAYERED_EXPORT_FORMATS:
        report = _export_layered(img, path, dict(args, color_profile=color_profile))
        out = dict({'path': path, 'bytes': os.path.getsize(path)}, **report)
        if ppi is not None:
            out['ppi'] = ppi
        return out
    else:
        if keep_alpha:
            dup, _flat = _baked_flat(img, keep_alpha=True)
        else:
            dup, _flat = _composite(img)
        clipping = None
        try:
            if not keep_alpha:
                clipping = _clipped_pixels(_flat)
            if ppi is not None:
                dup.set_resolution(ppi, ppi)
            width, height = dup.get_width(), dup.get_height()
            written = _export_stripped(dup, path, args, color_profile, color_profile == 'srgb')
        finally:
            dup.delete()
        out = {'path': path, 'bytes': os.path.getsize(path), 'color_profile': written}
        if ppi is not None:
            out['ppi'] = ppi
            out['print_width_in'] = round(width / ppi, 2)
            out['print_height_in'] = round(height / ppi, 2)
        if clipping is not None:
            out['clipping'] = clipping
        return out
    return {'path': path, 'bytes': os.path.getsize(path)}


def _clipped_pixels(flat):
    """The clipped pixels of a flat export's full-size composite, counted as `histogram` with exact=True counts its luminance
    ("Y' u8"): `low` at 0-1, `high` at 254-255, out of `pixels`. Read from the composite the export is about to write, so a caller
    checking the export for clipping needs no second full-size render. None when it cannot be read (the export goes on)."""
    try:
        w, h = flat.get_width(), flat.get_height()
        lum = bytes(flat.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE))
        return {
            'pixels': w * h,
            'low': lum.count(b'\x00') + lum.count(b'\x01'),
            'high': lum.count(b'\xfe') + lum.count(b'\xff'),
        }
    except Exception:
        return None


def _merge_visible_onto_transparent(dup):
    """Merge `dup`'s visible layers onto a transparent canvas-sized layer, in place, and return the
    one resulting RGBA layer (canvas-sized, at 0,0). Unlike `flatten`, nothing is composited onto the
    context background, so empty areas stay transparent. An indexed or grayscale `dup` is converted
    to RGB first."""
    if dup.get_base_type() != Gimp.ImageBaseType.RGB:
        dup.convert_rgb()
    if not any(item.get_visible() for item in dup.get_layers()):
        raise ValueError('the image has no visible layer to render')
    w, h = dup.get_width(), dup.get_height()
    bg = Gimp.Layer.new(dup, 'alpha-base', w, h, Gimp.ImageType.RGBA_IMAGE, 100.0, Gimp.LayerMode.NORMAL)
    dup.insert_layer(bg, None, len(dup.get_layers()))
    bg.fill(Gimp.FillType.TRANSPARENT)
    return dup.merge_visible_layers(Gimp.MergeType.CLIP_TO_IMAGE)


_INVERT_BYTES = bytes(255 - i for i in range(256))


def op_render_region(args):
    """Bridge-only (no tool): the pixels of `box` [x, y, w, h] (image pixels, clamped to the canvas)
    as an 8-bit sRGB RGBA PNG at `out_path`, at full resolution, never downscaled. The source is the visible composite, or with `layer` / `layer_id` that one
    layer rendered as if fully visible at 100% opacity in Normal mode (its mask and filters included,
    as `render_layer` does). `hole_channel` names a channel whose value becomes transparency: output
    alpha is multiplied by 255 - value, so the channel's selected pixels turn transparent. Works on a
    temporary image that is always deleted; refuses a box past 4096 px a side or 16 megapixels."""
    img = _image(args)
    x, y, w, h = lib.validate_render_box(args.get('box'), img.get_width(), img.get_height())
    out_path = lib.require(args, 'out_path')
    if os.path.splitext(out_path)[1].lower() != '.png':
        raise ValueError('out_path must end in .png')
    hole_alpha = None
    if args.get('hole_channel') is not None:
        channel = _require_channel(img, args['hole_channel'])
        hole = channel.get_buffer().get(Gegl.Rectangle.new(x, y, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
        hole_alpha = bytes(hole).translate(_INVERT_BYTES)

    use_layer = args.get('layer_id') is not None or bool(args.get('layer'))
    if use_layer:
        layer = _layer(img, args)
        if layer.is_group():
            raise ValueError('cannot render a layer group: pick a pixel layer')
        tmp = Gimp.Image.new(w, h, Gimp.ImageBaseType.RGB)
    else:
        tmp, merged = _baked_flat(img, (x, y, w, h), keep_alpha=True)
    try:
        if use_layer:
            nl = Gimp.Layer.new_from_drawable(layer, tmp)
            tmp.insert_layer(nl, None, 0)
            _ok, ox, oy = layer.get_offsets()
            nl.set_offsets(ox - x, oy - y)
            nl.set_visible(True)
            nl.set_opacity(100.0)
            nl.set_mode(Gimp.LayerMode.NORMAL)
            merged = _merge_visible_onto_transparent(tmp)
        if tmp.get_color_profile() is not None:
            tmp.convert_color_profile(
                Gimp.ColorProfile.new_rgb_srgb(), Gimp.ColorRenderingIntent.RELATIVE_COLORIMETRIC, True
            )
        if tmp.get_width() != w or tmp.get_height() != h or merged.get_width() != w or merged.get_height() != h:
            raise lib.OpError('gimp_op_failed', 'the rendered region came out the wrong size')
        if hole_alpha is not None:
            mask = merged.create_mask(Gimp.AddMaskType.WHITE)
            merged.add_mask(mask)
            buf = mask.get_buffer()
            # "Y u8" (linear): a mask multiplies alpha by its linear value, so 255 - v lands on
            # alpha as exactly (255 - v) / 255 -- the primed format would apply a gamma curve.
            buf.set(Gegl.Rectangle.new(0, 0, w, h), "Y u8", hole_alpha)
            buf.flush()
            mask.update(0, 0, w, h)
            merged.remove_mask(Gimp.MaskApplyMode.APPLY)
        _export_stripped(tmp, out_path)
        return {'path': out_path, 'width': w, 'height': h, 'box': [x, y, w, h]}
    finally:
        tmp.delete()


def _replace_named_channel(img, name, w, h):
    """Remove any existing channel called `name` and insert a fresh, black-filled one of the
    image's own size -- `op_create_mask`'s replace-by-name semantics. Restores the image's
    selected layers afterward: `insert_channel` changes them as a side effect (verified live, the
    same class of surprise `op_place_image`'s own comment documents for `insert_layer`), which
    would otherwise silently retarget a later layer-defaulting call (e.g. `gimp_add_adjustment`
    with no `layer`) at whatever layer a channel happened to insert next to."""
    original_selection = img.get_selected_layers()
    for existing in img.get_channels():
        if existing.get_name() == name:
            img.remove_channel(existing)
    ch = Gimp.Channel.new(img, name, w, h, 50.0, Gegl.Color.new('black'))
    img.insert_channel(ch, None, 0)
    img.set_selected_layers(original_selection)
    return ch


def _channel_coverage(ch, w, h):
    # "Y' u8" (perceptual/non-linear), not "Y u8" (linear light): the channel's own storage is
    # non-linear (matching the image precision), and reading it back through the LINEAR format
    # applies a real, non-trivial conversion, not an identity one -- verified live, a gradient
    # painted as an even perceptual ramp (0..255 in file/mask terms) reads back compressed
    # toward black through 'Y u8' (e.g. the geometric midpoint reads ~55, not ~128), while "Y' u8"
    # reproduces the ramp exactly. Every mask/selection buffer read or write in this file uses
    # the primed, perceptual format for the same reason.
    data = ch.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    # `bytes.translate(None, delete)` runs the byte-by-byte pass in C rather than the interpreter
    # loop a `sum(1 for b in data if b >= 128)` generator pays per byte. `delete` names the bytes to
    # DROP, so deleting every byte below 128 (0..127) leaves exactly the >=128 ones behind: len() of
    # what's left IS the selected count directly, no subtraction needed. Same result as the
    # generator, measured live (GIMP 3.2.6, ~24MP) at ~120ms/channel -- what keeps `describe`'s
    # `channels` target, which reads this per NAMED channel rather than just one, fast enough to
    # stay inside its own time budget (`_channels_described`'s `CHANNELS_DESCRIBE_DEADLINE_S`).
    selected = len(data.translate(None, bytes(range(128))))
    return selected, round(selected / len(data), 4)


def _mask_name_in_use(img, name):
    """True if any bridge-applied filter's ledger record currently uses `name` as its mask --
    the check `create_mask` refuses on, so replacing a same-named channel can never silently
    change what an EXISTING filter is confined to (a filter's mask, once created, is meant to be
    fixed -- see `_apply_filter`'s own re-edit rule). A name nothing yet references is still free
    to reuse or replace, which is what lets a mask be iterated on before it's ever attached to a
    filter."""
    filters, _unknown = _ledger_get(img)
    return any(rec.get('params', {}).get('mask') == name for rec in filters.values())


def _refuse_mask_in_use(img, name):
    if _mask_name_in_use(img, name):
        raise ValueError(
            'mask %r is already used by an existing filter; delete that filter or use a '
            'different name' % name
        )


def _find_channel(img, name):
    for ch in img.get_channels():
        if ch.get_name() == name:
            return ch
    return None


def _require_channel(img, name):
    """`_find_channel`, refusing a miss with the one neutral message every caller (the filter
    mask lookup and every gimp_select-family channel reference) shares -- a channel can come from
    gimp_select, gimp_layer_mask op=create, or load_mask, so no single tool name belongs here."""
    ch = _find_channel(img, name)
    if ch is None:
        raise ValueError('no channel named %r' % name)
    return ch


def op_create_mask(args):
    """Geometric mask -> a named channel (replacing any same-named channel not already in use as
    a filter's mask -- see `_mask_name_in_use`), leaving the selection cleared afterward.

    rectangle/ellipse: `Image.select_rectangle`/`select_ellipse`, optional `Selection.invert`,
    optional `Selection.feather`, then the resulting selection's pixels are copied into the
    channel.

    gradient_linear/gradient_radial: `gegl:linear-gradient`/`gegl:radial-gradient` are NOT usable
    as drawable filters (verified live: their pspecs return None, `DrawableFilter.new` fails) --
    the working route is painting a black-to-white ramp directly into the channel with
    `Drawable.edit_gradient_fill` (verified live). `Gimp.context_push`/`context_pop` bracket every
    context change (foreground/background/gradient/blend space) so the session's ambient context
    -- which the user's own GUI or a later call might depend on -- is restored exactly regardless
    of how this function exits, rather than manually saving and restoring each property by hand.
    The gradient blend color space is explicitly set to RGB_PERCEPTUAL, but verified live that this
    has NO effect on a Channel fill's actual output either way: forcing RGB_PERCEPTUAL, forcing
    RGB_LINEAR, and leaving the context at whatever it already was all produce the same
    byte-identical ramp (an exact linear ramp -- x=128 reads 128) when read back with `"Y' u8"`.
    What DOES control the crossing point is the buffer format every reader of this channel
    (`_channel_coverage`, and the selection copy above) uses -- `"Y' u8"` (perceptual/gamma-encoded,
    matching the channel's own storage), not `'Y u8'` (linear light, which compresses the readback
    toward black, e.g. the geometric midpoint reading ~55 instead of ~128). RGB_PERCEPTUAL is kept
    set here anyway as the explicit, correct-if-it-ever-starts-mattering choice for a caller who
    thinks in 0-255 terms, not because it changes anything measured today.

    `feather_px` has no effect here (a gradient is already a continuous ramp, nothing to feather);
    `invert` swaps which end is black vs white."""
    img = _image(args)
    type_ = args.get('type')
    if type_ not in lib.MASK_TYPES:
        raise ValueError('type must be one of %s' % sorted(lib.MASK_TYPES))
    name = args.get('name', 'Mask')
    _refuse_mask_in_use(img, name)
    invert = bool(args.get('invert', False))
    feather_px = lib.validate_feather_px(args.get('feather_px', 0))
    w, h = img.get_width(), img.get_height()

    try:
        if type_ in ('rectangle', 'ellipse'):
            x, y = float(lib.require(args, 'x')), float(lib.require(args, 'y'))
            width, height = float(lib.require(args, 'width')), float(lib.require(args, 'height'))
            if type_ == 'rectangle':
                img.select_rectangle(Gimp.ChannelOps.REPLACE, x, y, width, height)
            else:
                img.select_ellipse(Gimp.ChannelOps.REPLACE, x, y, width, height)
            if invert:
                Gimp.Selection.invert(img)
            if feather_px > 0:
                Gimp.Selection.feather(img, feather_px)
            ch = _replace_named_channel(img, name, w, h)
            # "Y' u8" (perceptual), not "Y u8" (linear) -- see `_channel_coverage`'s comment. A
            # hard selection is 0/255 either way, but a FEATHERED one has a real falloff whose
            # shape this format choice controls.
            sel_data = img.get_selection().get_buffer().get(
                Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE
            )
            ch_buf = ch.get_buffer()
            ch_buf.set(Gegl.Rectangle.new(0, 0, w, h), "Y' u8", sel_data)
            ch_buf.flush()
            ch.update(0, 0, w, h)
        else:
            ch = _replace_named_channel(img, name, w, h)
            _paint_gradient_mask(ch, type_, invert, args, w, h)
    finally:
        Gimp.Selection.none(img)  # a mask is referenced by NAME at filter-creation time, not by
        # staying the active selection -- leaving it selected let the NEXT unmasked filter
        # silently inherit it (`_append_masked` also clears defensively, but the fix belongs
        # here too).
    _drop_proxies(img.get_id())
    selected, fraction = _channel_coverage(ch, w, h)
    return {'channel': name, 'selected_pixels': selected, 'fraction': fraction}


def _paint_gradient_mask(ch, type_, invert, args, w, h):
    """Paint a `type_` ('gradient_linear' | 'gradient_radial') black-to-white ramp directly into
    channel `ch`. `gegl:linear-gradient`/`gegl:radial-gradient` are NOT usable as drawable filters
    (verified live: their pspecs return None, `DrawableFilter.new` fails) -- the working route is
    `Drawable.edit_gradient_fill` (verified live). `Gimp.context_push`/`context_pop` bracket every
    context change (foreground/background/gradient/blend space) so the session's ambient context
    -- which the user's own GUI or a later call might depend on -- is restored exactly regardless
    of how this function exits, rather than manually saving and restoring each property by hand.
    The gradient blend color space is explicitly set to RGB_PERCEPTUAL, but verified live that this
    has NO effect on a Channel fill's actual output either way: forcing RGB_PERCEPTUAL, forcing
    RGB_LINEAR, and leaving the context at whatever it already was all produce the same
    byte-identical ramp (an exact linear ramp -- x=128 reads 128) when read back with `"Y' u8"`.
    What DOES control the crossing point is the buffer format every reader of this channel
    (`_channel_coverage`) uses -- `"Y' u8"` (perceptual/gamma-encoded, matching the channel's own
    storage), not `'Y u8'` (linear light, which compresses the readback toward black, e.g. the
    geometric midpoint reading ~55 instead of ~128). RGB_PERCEPTUAL is kept set here anyway as the
    explicit, correct-if-it-ever-starts-mattering choice for a caller who thinks in 0-255 terms, not
    because it changes anything measured today.

    No feather here (a gradient is already a continuous ramp, nothing to feather); `invert` swaps
    which end is black vs white. Shared by `op_create_mask` and `op_select`'s own gradient_linear/
    gradient_radial modes."""
    black, white = ('white', 'black') if invert else ('black', 'white')
    # A gradient fill paints `start_color` at (x1,y1) and `end_color` at (x2,y2). For
    # gradient_linear those points are the caller's own start/end -- black-at-x1 ramps toward
    # white-at-x2 exactly as given (verified live). For gradient_radial (x1,y1) is always the
    # CENTER and (x2,y2) the radius edge, and the intuitive reading of a radial mask is a
    # spotlight -- full effect (white) at the center, fading to none (black) at the edge -- so the
    # two colors are swapped relative to the linear case.
    if type_ == 'gradient_linear':
        start_color, end_color = black, white
        x1, y1 = float(args.get('x1', 0)), float(args.get('y1', 0))
        x2, y2 = float(args.get('x2', w)), float(args.get('y2', 0))
        gtype = Gimp.GradientType.LINEAR
    else:
        start_color, end_color = white, black
        cx, cy = float(args.get('cx', w / 2.0)), float(args.get('cy', h / 2.0))
        radius = float(args.get('radius', min(w, h) / 2.0))
        x1, y1, x2, y2 = cx, cy, cx + radius, cy
        gtype = Gimp.GradientType.RADIAL
    Gimp.context_push()
    try:
        Gimp.context_set_foreground(Gegl.Color.new(start_color))
        Gimp.context_set_background(Gegl.Color.new(end_color))
        Gimp.context_set_gradient_fg_bg_rgb()
        Gimp.context_set_gradient_blend_color_space(Gimp.GradientBlendColorSpace.RGB_PERCEPTUAL)
        ch.edit_gradient_fill(gtype, 0.0, False, 1, 0, False, x1, y1, x2, y2)
    finally:
        Gimp.context_pop()


def op_describe_operation(args):
    """Probe: `list_properties()` (name, type, min, max, default) for a named GEGL/GIMP
    operation, via a transient `DrawableFilter` on a throwaway 1x1 image that is never applied
    or rendered. This is what the GEGL-schema golden test snapshots per operation, so a GIMP
    upgrade that changes a property's range or default fails a test instead of silently shipping
    an adjust type whose validated range no longer matches the real op."""
    operation = lib.require(args, 'operation')
    if operation not in lib.ALLOWED_DESCRIBE_OPERATIONS:
        raise ValueError('operation must be one of %s' % sorted(lib.ALLOWED_DESCRIBE_OPERATIONS))
    img = Gimp.Image.new(1, 1, Gimp.ImageBaseType.RGB)
    try:
        layer = Gimp.Layer.new(img, 'probe', 1, 1, Gimp.ImageType.RGB_IMAGE, 100.0, Gimp.LayerMode.NORMAL)
        img.insert_layer(layer, None, 0)
        try:
            f = Gimp.DrawableFilter.new(layer, operation, operation)
        except Exception as e:
            raise ValueError('no such GEGL/GIMP operation %r (%s)' % (operation, e))
        cfg = f.get_config()
        props = []
        for p in cfg.list_properties():
            try:
                default = cfg.get_property(p.name)
                if isinstance(default, Gimp.Curve):
                    # A bare repr() of a GimpCurve embeds its object pointer address, which
                    # differs every run and would make the schema golden fail on every diff
                    # regardless of any real drift; its points are the stable, meaningful summary.
                    default = _curve_points(default)
                elif isinstance(default, Gegl.Color):
                    # Same reasoning as GimpCurve above -- a bare repr() of a GeglColor (e.g.
                    # vignette's/dropshadow's `color`) embeds two object pointer addresses that
                    # differ every run. `get_rgba()` is the stable, meaningful summary.
                    default = list(default.get_rgba())
                elif hasattr(default, 'value_nick'):
                    default = default.value_nick
                elif not isinstance(default, (int, float, str, bool, type(None))):
                    default = str(default)
            except Exception:
                default = None
            props.append({
                'name': p.name,
                'type': p.value_type.name if hasattr(p.value_type, 'name') else str(p.value_type),
                'minimum': getattr(p, 'minimum', None),
                'maximum': getattr(p, 'maximum', None),
                'default': default,
            })
        f.delete()
        return {'operation': operation, 'properties': props}
    finally:
        img.delete()


# ---- layer management (gimp_layer) ---------------------------------------------------------
#
# `create_group` + `reorder`'s `parent_group` cover everything a dedicated group tool would --
# there is no separate group tool.
#
# Verified live (GIMP 3.2.6), the assumptions this section is built on:
#   - `Gimp.GroupLayer.new(image, name)` + `Image.insert_layer(layer, parent, position)` works for
#     both a plain layer and a group, nested arbitrarily deep; `Image.reorder_item(item, parent,
#     position)` moves an existing item (including into/out of a group) the same way. Duplicating a
#     group (`layer.copy()`) renames every descendant itself, uniquely, as `<name> #<n>` (the
#     ORIGINAL keeps its own name) -- verified across repeated and nested duplicates, so this
#     section never has to rename a duplicated group's own children itself.
#   - `layer.copy()` returns a new, unattached layer whose filters carry the SAME NAMES as the
#     source's -- and `DrawableFilter.set_name` does NOT exist on this GIMP build (verified: not in
#     its method list at all), so a copy of a layer with an Editmamei filter cannot be renamed. The
#     ledger is keyed by filter name (`_apply_filter`), so leaving the collision in place would
#     mean a later re-edit of EITHER copy silently rewrites the other's ledger record. `duplicate`
#     therefore refuses outright when the source (or, for a group, any descendant) carries an
#     Editmamei-ledgered filter.
#   - `Item.set_offsets(x, y)` is an ABSOLUTE move, not a delta -- verified live (two successive
#     calls land the layer exactly where each one asked, not summed). Called on a GROUP layer, it
#     moves every descendant by the same delta too (verified live: a child's own reported offset
#     shifts by exactly the same amount as the group's) -- `move` needs no special-casing for a
#     group target.
#   - A masked filter's confinement does NOT travel with `set_offsets`: verified live with a
#     brightness-contrast filter masked to the left half of a layer, moved by set_offsets -- the
#     darkened region did not reappear anywhere in the layer's new position (its mask stayed
#     pinned to the OLD canvas coordinates, the same "confinement is a fixed snapshot" physics
#     `_refuse_if_masked_filters`'s own comment documents for rotate/flip). `move` therefore
#     refuses under the same conditions, scoped to the moved layer's own subtree AND its containing
#     groups (an untouched OTHER, unrelated layer's masked filter is unaffected by this layer
#     moving) -- see `_refuse_if_masked_filters_on`'s own comment for why duplicate filter NAMES
#     are classified over the whole image even though the refusal itself stays scoped.
#   - `Image.merge_down(layer, merge_type)` merges INTO THE FIRST VISIBLE LAYER BELOW -- verified
#     live that a HIDDEN layer directly beneath the one being merged is skipped entirely and left
#     untouched, not merged and not removed. Refuses (returns None, no Python exception -- GIMP
#     logs "Cannot merge down to a layer group." / "There is no visible layer to merge down to." to
#     its own console) when that target would be a group, or when there is no visible layer below
#     at all; both are checked here first for a clean, specific error instead of a generic failure.
#   - `Image.merge_down` and `Image.flatten()` both render each source layer's live filters (masked
#     ones included) into real pixels BEFORE compositing -- verified live: a masked
#     brightness-contrast filter's confined darkening survived merge_down exactly, on a top-level
#     pair and on a pair nested inside a group. Both consume every live filter on every layer they
#     touch (verified: a layer being merged INTO, which had its own separate live filter, ends up
#     with `get_filters() == []` afterward too, not just the layer merged away) -- no masked-filter
#     refusal is needed for either, only a ledger prune afterward.
#   - `Image.flatten()` DISCARDS every hidden layer outright (verified live: a hidden layer's own
#     content never reaches the flattened composite, and the layer itself is simply gone
#     afterward, text layers included) rather than compositing it in -- `flatten` therefore refuses
#     by default when any layer is hidden, listing them, unless `discard_hidden: true` is given.
#     Always drops alpha (verified: `has_alpha()` is False on the result even when the only layer
#     had one) -- surfaced in the result and the tool description, not hidden.
#   - A VISIBLE text layer merges/flattens into an ordinary raster layer with no error (verified);
#     a HIDDEN one is simply discarded like any other hidden layer, never rasterized at all, so
#     `rasterized_text` only counts visible text layers.
#   - `Drawable.merge_filters()` (gimp_bake) does NOT rasterize a text layer -- verified live:
#     `is_text_layer()` still reads True after baking away its filter. Bake's result has no
#     `rasterized_text` field for this reason; the tool description just says so.
#   - A filter CAN be attached to a group layer (verified live: `DrawableFilter.new` and
#     `append_filter` both succeed on one) -- `gimp_add_adjustment` does not refuse it. `gimp_bake`
#     cannot bake one (`merge_filters()` errors on a group, see `_bake_one`), so `op=bake all: true`
#     reports any such group under `skipped_groups_with_filters` rather than silently ignoring it.


def _layer_subtree(layer):
    """`layer` itself, plus every descendant if it is a group -- the scope a structural op on
    `layer` actually reaches (deleting, duplicating, or moving a group takes its children with
    it). A plain (non-group) layer's subtree is just itself."""
    out = [layer]

    def walk(items):
        for item in items:
            out.append(item)
            if item.is_group():
                walk(item.get_children())

    if layer.is_group():
        walk(layer.get_children())
    return out


def _ledgered_filter_names_on(img, layers):
    """Names of live filters on `layers` (see `_layer_subtree`) that match an Editmamei ledger
    record -- the ones `duplicate` cannot safely carry onto a copy (see its own comment above)."""
    filters, _unknown = _ledger_get(img)
    out = []
    for layer in layers:
        for f in layer.get_filters():
            rec = filters.get(f.get_name())
            if rec and rec.get('operation') == f.get_operation_name():
                out.append(f.get_name())
    return out


def _layer_ancestors(layer):
    """Every GROUP layer between `layer` and the top of the stack, immediate parent first -- the
    complement of `_layer_subtree` (which walks DOWN into descendants, never up). A masked filter
    on one of these confines to that group's own rendered composite, which shifts under it when a
    layer inside the group moves, exactly the same misalignment a masked filter directly on the
    moving layer would suffer."""
    out = []
    parent = layer.get_parent()
    while parent is not None:
        out.append(parent)
        parent = parent.get_parent()
    return out


def _refuse_if_masked_filters_on(img, op_name, layer):
    """The same refuse-rather-than-corrupt check as `_refuse_if_masked_filters`, scoped to `layer`
    itself, its own subtree (`_layer_subtree` -- transforming a group takes its children with
    it), and its containing groups (`_layer_ancestors`) -- transforming `layer` cannot misalign a
    masked filter that lives on some OTHER, unrelated part of the image.

    Duplicate-name classification runs over the WHOLE image's live filters, not just this scope: a
    name is ambiguous the moment it appears on more than one live filter ANYWHERE in the image,
    since the ledger's {name: record} shape can only ever describe one of them -- a masked filter
    elsewhere hiding behind an unmasked one's ledger record in this scope (or the reverse) would
    otherwise slip through unnoticed. The refusal itself still only fires for a name that actually
    appears in `layer`'s own scope, so a masked filter on a completely unrelated layer never blocks
    this transform."""
    scope = set(_layer_subtree(layer)) | set(_layer_ancestors(layer))
    scoped_names = {f.get_name() for l in scope for f in l.get_filters()}
    filters = _prune_stale_ledger_records(img)
    whole_image_live = [
        (f.get_name(), f.get_operation_name()) for l in _all_layers(img) for f in l.get_filters()
    ]
    masked, unverifiable = lib.classify_geometry_filters(filters, whole_image_live)
    masked = sorted(set(n for n in masked if n in scoped_names))
    unverifiable = sorted(set(n for n in unverifiable if n in scoped_names))
    if unverifiable:
        # An in-scope name lands here for one of two different reasons, which need different
        # advice: no matching ledger record at all (a genuinely foreign filter -- delete IT), or a
        # name carried by more than one live filter in the image. The ledger is keyed by name, so
        # in the second case it cannot say which copy is Editmamei's; the advice names every layer
        # carrying the name and leaves the choice to the caller. `name_counts` -- not
        # `lib.classify_geometry_filters`'s own return, which doesn't distinguish the two -- is what
        # tells them apart.
        name_counts = {}
        for live_name, _operation in whole_image_live:
            name_counts[live_name] = name_counts.get(live_name, 0) + 1
        duplicated = sorted(n for n in unverifiable if name_counts[n] > 1)
        unrecognized = sorted(n for n in unverifiable if name_counts[n] <= 1)
        reasons = []
        if unrecognized:
            reasons.append(
                'filter(s) %s on this layer, or a group containing it, were not created by '
                'Editmamei (no matching ledger record for their name and operation), so whether '
                'they are masked cannot be checked -- delete them first, or transform the layer '
                'before adding them'
                % ', '.join(repr(n) for n in unrecognized)
            )
        if duplicated:
            dup_descriptions = []
            for name in duplicated:
                carriers = sorted({
                    l.get_name() for l in _all_layers(img) for f in l.get_filters()
                    if f.get_name() == name
                })
                dup_descriptions.append(
                    '%r (on layer(s) %s)' % (name, ', '.join(repr(c) for c in carriers))
                )
            reasons.append(
                'the name(s) %s are carried by more than one live filter, so which copy was '
                'created by Editmamei cannot be told apart -- rename or delete whichever copy was '
                'not created by Editmamei, then retry'
                % ', '.join(dup_descriptions)
            )
        raise ValueError('%s cannot proceed: %s.' % (op_name, '; '.join(reasons)))
    if masked:
        raise ValueError(
            '%s would misalign the masked adjustment(s) %s: a filter\'s mask does not travel with '
            'content that moves beneath it, whether the filter is on this layer or a group that '
            'contains it. Transform the layer before adding masked adjustments, or delete those '
            'filters first and re-create them afterwards.'
            % (op_name, ', '.join(repr(n) for n in masked))
        )


def _resolve_parent_group(img, args):
    """`args['parent_group']` (a layer_id) resolved to a group layer belonging to `img`, or None
    for top-level (the key absent, or explicitly null). Membership- and group-checked the same way
    `_layer`'s own `layer_id` path is -- a stray id, one from another image, or one that names an
    ordinary layer, is refused rather than silently misinserted."""
    parent_id = args.get('parent_group')
    if parent_id is None:
        return None
    gid = lib.gimp_id(parent_id)
    parent = Gimp.Layer.get_by_id(gid) if gid is not None else None
    owner = _owning_image(parent)
    if parent is None or owner is None or owner.get_id() != img.get_id():
        raise ValueError('no layer with id %s on image %s' % (parent_id, img.get_id()))
    if not parent.is_group():
        raise ValueError('parent_group %s is not a group layer' % parent_id)
    return parent


def _assert_layer_attached(img, layer, what):
    """Some GIMP calls return normally having silently done nothing at all rather than raising on
    failure (`convert_precision`, `op_open`'s own comment) -- so every insertion this section
    relies on is verified the same defensive way: confirm the layer is actually reachable by
    walking `img`'s own live layer tree (`_all_layers`, not just trusting `Item.get_image()`'s own
    metadata) before reporting success."""
    if not any(l.get_id() == layer.get_id() for l in _all_layers(img)):
        raise lib.OpError('gimp_op_failed', '%s did not attach to the image' % what)


def _discard_layer(img, layer):
    """Best-effort cleanup for a layer this op created or inserted but must not keep, on any
    failure path from that point on (never let a half-finished op leave an orphaned GIMP object
    behind): remove it from the image if it got that far, then delete the underlying object
    outright. Verified live that `Item.delete()` works both on a layer that was never inserted at
    all and on one already removed -- so this is safe to call unconditionally. Swallows its own
    failures: this runs while another exception is already propagating, and cleanup failing must
    never replace the real error."""
    owner = _owning_image(layer)
    if owner is not None and owner.get_id() == img.get_id():
        try:
            img.remove_layer(layer)
        except Exception:
            pass
    try:
        layer.delete()
    except Exception:
        pass


def _sibling_index(layer, parent):
    """`layer`'s own index among its current siblings (`parent`'s children, or the image's
    top-level layers when `parent` is None) -- compared by id, never by GObject identity (each
    `get_children()`/`get_layers()` call can hand back a fresh Python wrapper for the same
    underlying item)."""
    siblings = list(parent.get_children()) if parent is not None else list(_owning_image(layer).get_layers())
    return next((i for i, s in enumerate(siblings) if s.get_id() == layer.get_id()), None)


def _validated_position(args):
    position = int(args.get('position', 0))
    if position < 0:
        raise ValueError('position must be >= 0')
    return position


def _validated_move_offset(img, x, y):
    """A DoS floor on `move`'s target offset, the same spirit as `lib.validate_resize_dims`'s own
    bound on `resize`: nothing stops a layer from being moved far outside the canvas on its own,
    but combined with a later merge_down/flatten/resize_to_layers an arbitrarily distant offset
    could blow up the working canvas size. Bounded to within `lib.MAX_RESIZE_SIDE_PX` of either
    edge of the CURRENT canvas, not an absolute limit -- generous enough for any real placement,
    tight enough to keep a single call's downstream cost bounded."""
    lo_x, hi_x = -lib.MAX_RESIZE_SIDE_PX, img.get_width() + lib.MAX_RESIZE_SIDE_PX
    lo_y, hi_y = -lib.MAX_RESIZE_SIDE_PX, img.get_height() + lib.MAX_RESIZE_SIDE_PX
    if not lo_x <= x <= hi_x:
        raise ValueError('x must be within %d..%d for this %dpx-wide canvas' % (lo_x, hi_x, img.get_width()))
    if not lo_y <= y <= hi_y:
        raise ValueError('y must be within %d..%d for this %dpx-tall canvas' % (lo_y, hi_y, img.get_height()))


def _union_bbox(a, b):
    """The bounding box `Image.merge_down`'s EXPAND_AS_NECESSARY would produce for merging `a`
    into `b` -- the union of their two offset rectangles. Checked against the same DoS floor
    `resize` uses (`lib.validate_resize_dims`) BEFORE the merge runs: two layers offset far apart
    could otherwise expand the result to an enormous canvas."""
    _ok_a, ax, ay = a.get_offsets()
    _ok_b, bx, by = b.get_offsets()
    aw, ah = a.get_width(), a.get_height()
    bw, bh = b.get_width(), b.get_height()
    left, top = min(ax, bx), min(ay, by)
    right, bottom = max(ax + aw, bx + bw), max(ay + ah, by + bh)
    return right - left, bottom - top


def _merge_down_target(siblings, idx):
    """The layer `merge_down` will actually merge `siblings[idx]` into: the first VISIBLE layer
    below it in the same parent/level -- verified live that GIMP silently skips a hidden layer in
    between and merges into the next visible one instead, leaving the hidden layer untouched.
    Returns None if there is no visible layer below."""
    for candidate in siblings[idx + 1:]:
        if candidate.get_visible():
            return candidate
    return None


# Base types a NEW layer can be given a matching `Gimp.ImageType` for -- everywhere a fresh layer
# might need to be added (gimp_layer op=create, a gimp_canvas fill backdrop) reads this SAME dict
# rather than repeating the RGB/GRAY-only assumption independently, so the two call sites can
# never drift apart on which base types qualify.
_LAYER_CAPABLE_BASE_TYPES = {
    Gimp.ImageBaseType.RGB: Gimp.ImageType.RGBA_IMAGE,
    Gimp.ImageBaseType.GRAY: Gimp.ImageType.GRAYA_IMAGE,
}


def _layer_type_for(img, tool='gimp_layer op=create'):
    """The `Gimp.ImageType` a new layer should use so it matches `img`'s own color model instead
    of relying on GIMP's own silent coercion (verified live: an RGBA layer inserted into a
    grayscale image is quietly converted to GRAYA on insert -- this asks for the right type up
    front rather than lean on that)."""
    base = img.get_base_type()
    layer_type = _LAYER_CAPABLE_BASE_TYPES.get(base)
    if layer_type is None:
        raise ValueError(
            '%s does not support %s images -- only RGB and grayscale' % (tool, base.value_nick)
        )
    return layer_type


# `Gimp.FillType` has no BLACK member (verified live: WHITE, TRANSPARENT, FOREGROUND, BACKGROUND,
# PATTERN, CIELAB_MIDDLE_GRAY only) -- FOREGROUND/BACKGROUND are whatever color the session's
# ambient context happens to hold, not reliably black, so a black fill is done by pushing the
# context, setting the foreground to an explicit black, filling with FOREGROUND, and popping the
# context back -- the same push/pop bracket `op_create_mask` already uses around its own context
# changes. Module-level so a typo'd enum member here fails at import time, not on the first call
# that happens to hit it.
_LAYER_FILL_TYPES = {'white': Gimp.FillType.WHITE, 'transparent': Gimp.FillType.TRANSPARENT}

# gimp_layer set's blend_space values, resolved at import time like the fills above.
_LAYER_COLOR_SPACES = {
    name: getattr(Gimp.LayerColorSpace, member) for name, member in lib.BLEND_SPACES.items()
}


def _color_space_name(space):
    """A layer's blend or composite space as its blend_space name; a space this tool does not
    set reports GIMP's own nick."""
    for name, member in _LAYER_COLOR_SPACES.items():
        if space == member:
            return name
    return space.value_nick


def _fill_new_layer(layer, fill):
    # `Drawable.fill()` reports failure by returning False rather than raising (the same "calling
    # error returns False" class `op_open`'s own `convert_precision` comment documents, verified
    # live for this call too) -- checked here so a failed fill is never silently reported as
    # success with the layer left at whatever undefined content `Layer.new` gave it.
    if fill == 'black':
        Gimp.context_push()
        try:
            Gimp.context_set_foreground(Gegl.Color.new('black'))
            ok = layer.fill(Gimp.FillType.FOREGROUND)
        finally:
            Gimp.context_pop()
    else:
        ok = layer.fill(_LAYER_FILL_TYPES[fill])
    if not ok:
        raise lib.OpError('gimp_op_failed', 'GIMP could not fill the new layer with %s' % fill)


def _op_layer_create(img, args):
    # Every field is validated BEFORE any GIMP mutation runs, and the whole insert+fill sequence
    # is one try/finally: a failure partway through must still drop the proxy cache (something may
    # already have changed) and must not leave an orphaned, half-inserted layer object behind.
    name = _unique_layer_name(img, args.get('name') or 'Layer')
    width = int(args['width']) if args.get('width') is not None else img.get_width()
    height = int(args['height']) if args.get('height') is not None else img.get_height()
    width, height = lib.validate_resize_dims(width, height)
    fill = lib.validate_choice('fill', args.get('fill', 'transparent'), lib.LAYER_FILLS)
    parent = _resolve_parent_group(img, args)
    position = _validated_position(args)
    layer_type = _layer_type_for(img)
    layer = Gimp.Layer.new(img, name, width, height, layer_type, 100.0, Gimp.LayerMode.NORMAL)
    try:
        img.insert_layer(layer, parent, position)
        _assert_layer_attached(img, layer, 'the new layer')
        _blend_like_photoshop(layer)
        _fill_new_layer(layer, fill)
    except Exception:
        _discard_layer(img, layer)
        raise
    finally:
        _drop_proxies(img.get_id())
    return {'layer_id': layer.get_id(), 'name': layer.get_name(), 'is_group': False}


def _op_layer_create_group(img, args):
    name = _unique_layer_name(img, args.get('name') or 'Group')
    parent = _resolve_parent_group(img, args)
    position = _validated_position(args)
    group = Gimp.GroupLayer.new(img, name)
    try:
        img.insert_layer(group, parent, position)
        _assert_layer_attached(img, group, 'the new group')
        _blend_like_photoshop(group)
    except Exception:
        _discard_layer(img, group)
        raise
    finally:
        _drop_proxies(img.get_id())
    return {'layer_id': group.get_id(), 'name': group.get_name(), 'is_group': True}


def _op_layer_delete(img, args):
    layer = _layer(img, args)
    subtree = _layer_subtree(layer)
    removed_drawables = sum(1 for l in subtree if not l.is_group())
    total_drawables = sum(1 for l in _all_layers(img) if not l.is_group())
    if total_drawables - removed_drawables <= 0:
        raise ValueError(
            'cannot delete %r: it is (or contains) every remaining layer in this image -- an '
            'image needs at least one' % layer.get_name()
        )
    layer_id, name = layer.get_id(), layer.get_name()
    try:
        img.remove_layer(layer)
        if any(l.get_id() == layer_id for l in _all_layers(img)):
            raise lib.OpError('gimp_op_failed', 'GIMP did not remove this layer')
    finally:
        _prune_stale_ledger_records(img)
        _drop_proxies(img.get_id())
    return {'layer_id': layer_id, 'name': name, 'deleted': True}


def _op_layer_duplicate(img, args):
    layer = _layer(img, args)
    ledgered = _ledgered_filter_names_on(img, _layer_subtree(layer))
    if ledgered:
        # A copied filter keeps its name (there is no DrawableFilter.set_name) and the ledger is
        # keyed by name, so a later change to either one would rewrite the other's record.
        raise ValueError(lib.copy_refusal(layer.get_name(), ledgered, layer.is_group()))
    copy = layer.copy()
    if copy is None:
        raise lib.OpError('gimp_op_failed', 'GIMP could not duplicate this layer')
    try:
        copy.set_name(_unique_layer_name(img, layer.get_name()))
        parent = layer.get_parent()
        position = _sibling_index(layer, parent)
        img.insert_layer(copy, parent, position if position is not None else 0)
        _assert_layer_attached(img, copy, 'the duplicated layer')
    except Exception:
        _discard_layer(img, copy)
        raise
    finally:
        _drop_proxies(img.get_id())
    return {'layer_id': copy.get_id(), 'name': copy.get_name(), 'is_group': copy.is_group()}


def _op_layer_select(img, args):
    # The one sub-op that changes neither pixels nor structure -- deliberately does NOT drop
    # proxies (see the PROXIES cache's own comment).
    layer = _layer(img, args)
    img.set_selected_layers([layer])
    return {'layer_id': layer.get_id(), 'name': layer.get_name()}


def _set_blend_space(layer, value):
    # Some modes (Normal among them) fix their blend space, and GIMP refuses the blend-space
    # setter there; the composite space alone then decides how partly transparent pixels mix.
    space = _LAYER_COLOR_SPACES[value]
    if not layer.set_composite_space(space):
        raise lib.OpError('gimp_op_failed', 'GIMP could not set the composite space of this layer')
    layer.set_blend_space(space)


def _blend_like_photoshop(layer):
    """Give a layer the bridge adds to a document the default blend space. Call it after the
    layer's mode is set: GIMP resets both spaces when the mode changes."""
    _set_blend_space(layer, lib.NEW_LAYER_BLEND_SPACE)


def _set_mode_keeping_space(layer, mode):
    """Change a layer's mode without GIMP's side effect of resetting its blend and composite
    spaces to auto, which would silently switch a perceptual layer to linear blending."""
    kept = layer.get_composite_space()
    layer.set_mode(mode)
    if kept != Gimp.LayerColorSpace.AUTO and layer.set_composite_space(kept):
        layer.set_blend_space(kept)


def _op_layer_set(img, args):
    layer = _layer(img, args)
    # Every field is validated FIRST, before any setter runs at all: a later field failing
    # validation must never leave an earlier one already applied with nothing to show for it (no
    # proxy drop, no error).
    to_apply = [
        (field, _unique_layer_name(img, value, exclude=layer) if field == 'name' else value)
        for field, value in lib.layer_set_fields(args)
    ]

    changed = {}
    try:
        for field, value in to_apply:
            if field == 'opacity':
                layer.set_opacity(value)
            elif field == 'mode':
                _set_mode_keeping_space(layer, getattr(Gimp.LayerMode, lib.LAYER_MODES[value]))
            elif field == 'blend_space':
                _set_blend_space(layer, value)
            elif field == 'visible':
                layer.set_visible(value)
            else:
                layer.set_name(value)
            changed[field] = value
    finally:
        if changed:
            _drop_proxies(img.get_id())
    return {'layer_id': layer.get_id(), 'name': layer.get_name(), **changed}


def _op_layer_reorder(img, args):
    layer = _layer(img, args)
    parent = _resolve_parent_group(img, args) if 'parent_group' in args else layer.get_parent()
    # GIMP itself only logs a "Gimp-Core-CRITICAL" console assertion for this (verified live) --
    # it does not raise -- so it is checked here explicitly rather than left to that assertion plus
    # the post-hoc `_sibling_index` check below to catch it.
    if parent is not None and any(s.get_id() == parent.get_id() for s in _layer_subtree(layer)):
        raise ValueError('parent_group cannot be the layer itself, or one of its own descendants')
    position = _validated_position(args)
    try:
        img.reorder_item(layer, parent, position)
        if _sibling_index(layer, parent) is None:
            raise lib.OpError('gimp_op_failed', 'GIMP did not reorder this layer')
    finally:
        _drop_proxies(img.get_id())
    return {'layer_id': layer.get_id(), 'parent_group': parent.get_id() if parent is not None else None}


def _op_layer_merge_down(img, args):
    layer = _layer(img, args)
    if layer.is_group():
        raise ValueError(
            'merge_down does not accept a group layer -- move its children out first, or use '
            'flatten to collapse the whole image'
        )
    # Verified live: GIMP's own merge_down silently fails (returns None) when the SOURCE layer's
    # own visibility is off, regardless of the target -- checked explicitly, right after the group
    # check above, so the refusal names the real reason instead of surfacing as a generic
    # gimp_op_failed. An ancestor group being hidden does not trigger this: verified live, GIMP
    # merges two VISIBLE siblings inside a hidden group without complaint, since the merge only
    # ever touches the two layers directly involved.
    if not layer.get_visible():
        raise ValueError(
            'merge_down refuses on the HIDDEN layer %r -- GIMP cannot merge a hidden layer down. '
            'Make it visible first, or use gimp_layer op=delete to drop just that layer instead.'
            % layer.get_name()
        )
    parent = layer.get_parent()
    siblings = list(parent.get_children()) if parent is not None else list(img.get_layers())
    idx = next((i for i, s in enumerate(siblings) if s.get_id() == layer.get_id()), None)
    target = _merge_down_target(siblings, idx) if idx is not None else None
    if target is None:
        raise ValueError(
            'there is no VISIBLE layer below %r to merge into (a hidden layer in between is '
            'skipped, not merged, so it is never a valid target)' % layer.get_name()
        )
    if target.is_group():
        raise ValueError(
            'cannot merge %r into %r: GIMP cannot merge a layer into a group'
            % (layer.get_name(), target.get_name())
        )
    lib.validate_resize_dims(*_union_bbox(layer, target))
    rasterized_text = layer.is_text_layer() or target.is_text_layer()
    try:
        merged = img.merge_down(layer, Gimp.MergeType.EXPAND_AS_NECESSARY)
        if merged is None:
            raise lib.OpError('gimp_op_failed', 'GIMP could not merge this layer down')
    finally:
        _prune_stale_ledger_records(img)
        _drop_proxies(img.get_id())
    return {'layer_id': merged.get_id(), 'name': merged.get_name(), 'rasterized_text': rasterized_text}


def _effectively_visible(layer):
    """Whether `layer` actually renders: its own visible flag AND every ANCESTOR group's own
    visible flag. `Item.get_visible()` reflects only that one item's own checkbox -- a visible
    child of a hidden group renders as invisible (and flatten discards it) exactly like a directly
    hidden layer would."""
    return layer.get_visible() and all(a.get_visible() for a in _layer_ancestors(layer))


def _flatten_document(img):
    """`img.flatten()`, with the live filters of a document with a masked filter rendered by
    `_baked_flat` rather than by GIMP's own flatten (3-5x faster on a heavy masked stack, see
    `_masked_filter_visible`). The baked composite (opaque, canvas
    size) goes on top of the document first, so from then on it alone decides every pixel; the
    filters below it are removed without being rendered (hidden first: deleting a shown one renders
    it), and GIMP flattens, which is then plain compositing. A failure before any filter is removed
    takes the cover off again, leaving the document as it was; one after that leaves it showing what
    it showed before, through the cover, but with its live filters gone and not flattened. GIMP
    flattens by itself a document `_bakeable` refuses, or one with no masked filter
    (`_masked_filter_visible`: the bake is no faster there). One undo step either way. None when
    GIMP cannot flatten."""
    if not _bakeable(img) or not _masked_filter_visible(img):
        return img.flatten()
    dup, baked = _baked_flat(img)
    img.undo_group_start()
    cover = None
    inserted = False
    try:
        filters = [f for layer in _all_layers(img) for f in layer.get_filters()]
        cover = Gimp.Layer.new_from_drawable(baked, img)
        img.insert_layer(cover, None, 0)
        inserted = True
        cover.set_offsets(0, 0)
        cover.set_visible(True)
        cover.set_opacity(100.0)
        cover.set_mode(Gimp.LayerMode.NORMAL)
        _blend_like_photoshop(cover)
    except Exception:
        # Nothing of the document has changed yet but the cover itself: take it off again.
        if inserted:
            img.remove_layer(cover)
        img.undo_group_end()
        dup.delete()
        raise
    try:
        for f in filters:
            f.set_visible(False)
        for f in filters:
            f.delete()
        return img.flatten()
    finally:
        img.undo_group_end()
        dup.delete()


def _op_layer_flatten(img, args):
    all_layers = _all_layers(img)
    hidden = [l for l in all_layers if not _effectively_visible(l)]
    discard_hidden = lib.optional_bool(args, 'discard_hidden')
    if hidden and not discard_hidden:
        raise ValueError(
            'flatten would discard %d hidden layer(s) (%s) -- GIMP drops a hidden layer entirely '
            'rather than compositing it in (a layer inside a hidden group counts as hidden too, '
            'even when its own visibility is on). Pass discard_hidden: true to proceed, or make '
            'them visible first.' % (len(hidden), ', '.join(repr(l.get_name()) for l in hidden))
        )
    # Every LAYER hidden -- not just every leaf's content. A visible GROUP whose own content is
    # all hidden (or which has no children at all) never trips this: the group itself is not
    # hidden, and verified live, `Image.flatten()` handles that case fine on its own, producing a
    # single background-colored layer rather than failing -- so nothing extra is needed here for
    # it.
    if len(hidden) == len(all_layers):
        raise ValueError('cannot flatten: every layer is hidden, and flatten needs at least one visible layer')
    rasterized_text = any(l.is_text_layer() and _effectively_visible(l) for l in all_layers)
    discarded_hidden_layers = [{'layer_id': l.get_id(), 'name': l.get_name()} for l in hidden]
    try:
        flat = _flatten_document(img)
        if flat is None:
            raise lib.OpError('gimp_op_failed', 'GIMP could not flatten this image')
    finally:
        _prune_stale_ledger_records(img)
        _drop_proxies(img.get_id())
    return {
        'layer_id': flat.get_id(), 'name': flat.get_name(),
        'rasterized_text': rasterized_text, 'has_alpha': flat.has_alpha(),
        'discarded_hidden_layers': discarded_hidden_layers,
    }


LAYER_OPS = {
    'create': _op_layer_create,
    'create_group': _op_layer_create_group,
    'delete': _op_layer_delete,
    'duplicate': _op_layer_duplicate,
    'select': _op_layer_select,
    'set': _op_layer_set,
    'reorder': _op_layer_reorder,
    'merge_down': _op_layer_merge_down,
    'flatten': _op_layer_flatten,
}


def op_layer(args):
    img = _image(args)
    lop = args.get('op')
    fn = LAYER_OPS.get(lop)
    if fn is None:
        raise ValueError('op must be one of %s' % sorted(LAYER_OPS))
    return fn(img, args)


# ---- gimp_text / gimp_inspect what=fonts ------------------------------------------------------
#
# A text layer stays a live Gimp.TextLayer: text, font, size, colour and justification are
# properties of the layer, re-rendered by GIMP on every change. Sizes are exchanged in points and
# stored in pixels (pt * the image's vertical resolution / 72). A rendered layer past the engine's
# size cap is refused: a new layer is discarded, an edit is rolled back to the previous values.

_JUSTIFICATIONS = {
    'left': Gimp.TextJustification.LEFT,
    'right': Gimp.TextJustification.RIGHT,
    'center': Gimp.TextJustification.CENTER,
    'fill': Gimp.TextJustification.FILL,
}


_font_watch = lib.FontWatch(
    lambda: lib.folder_dates(lib.font_dirs(sys.platform, os.environ, os.path.expanduser('~'))),
    lambda: Gimp.fonts_refresh())


def _font_list():
    """Every installed font as `{name: Gimp.Font}`. GIMP reads the fonts once, when it starts, so
    it is asked to read them again when a font folder has changed since. A freshly started GIMP
    can report an empty list while its font cache is still loading, so an empty result is retried
    briefly."""
    _font_watch.check()
    for _ in range(20):
        fonts = Gimp.fonts_get_list('')
        if fonts:
            return {f.get_name(): f for f in fonts}
        time.sleep(0.25)
    raise lib.OpError('gimp_op_failed', 'GIMP reports no installed fonts (the font list is empty)')


def op_fonts(args):
    """`gimp_inspect what=fonts`: installed font names, sorted, optionally narrowed by a
    case-insensitive substring `filter`, capped (`total` counts every match)."""
    flt = args.get('filter')
    if flt is not None and not isinstance(flt, str):
        raise ValueError('filter must be a string')
    installed = list(_font_list())
    names, total = lib.list_fonts(installed, flt)
    return {'fonts': names, 'total': total, 'returned': len(names), 'truncated': len(names) < total,
            'default': lib.pick_default_font(installed)}


def _image_ppi(img):
    ok, _xres, yres = img.get_resolution()
    return yres if ok else None


def _text_font_size_pt(layer):
    size, unit = layer.get_font_size()
    return lib.unit_size_to_pt(
        size, unit.get_id() == Gimp.Unit.pixel().get_id(), unit.get_factor(),
        _image_ppi(layer.get_image()),
    )


def _text_color_rgb(layer):
    r, g, b, _a = layer.get_color().get_rgba()
    return {'red': lib.linear_to_srgb_u8(r), 'green': lib.linear_to_srgb_u8(g),
            'blue': lib.linear_to_srgb_u8(b)}


def _has_markup(layer):
    """Whether the layer's text is stored as markup (per-character styling from the GUI), in
    which case it has no plain text."""
    return bool(layer.get_markup())


def _text_fields(layer):
    """A text layer's own state, in gimp_text's units (points, 0-255 colour, ps_text-style
    alignment names). Shared by `describe`'s layer nodes and gimp_text's results. The text is
    capped for reporting (`text_length` is the full length); a markup layer reports '' with
    `has_markup`."""
    font = layer.get_font()
    has_markup = _has_markup(layer)
    text, length, truncated = lib.text_for_report('' if has_markup else layer.get_text())
    return {
        'text': text,
        'text_length': length,
        'text_truncated': truncated,
        'has_markup': has_markup,
        'font': font.get_name() if font is not None else None,
        'font_size': _text_font_size_pt(layer),
        'color': _text_color_rgb(layer),
        'alignment': lib.alignment_name(layer.get_justification().value_nick),
    }


def _text_record(layer):
    ok, off_x, off_y = layer.get_offsets()
    record = {'layer_id': layer.get_id(), 'name': layer.get_name()}
    record.update(_text_fields(layer))
    ppi = _image_ppi(layer.get_image())
    record['ppi'] = ppi
    record['font_size_px'] = round(_text_size_px(layer), 1)
    record['bounds'] = {
        'x': off_x if ok else None, 'y': off_y if ok else None,
        'width': layer.get_width(), 'height': layer.get_height(),
    }
    return record


def _set_text_color(layer, rgb):
    color = Gegl.Color.new('black')
    color.set_rgba(lib.srgb_u8_to_linear(rgb[0]), lib.srgb_u8_to_linear(rgb[1]),
                   lib.srgb_u8_to_linear(rgb[2]), 1.0)
    layer.set_color(color)


_TEXT_PROBE_PX = 8.0


def _check_estimated_text_size(text, font, size_px, img, layer=None):
    """Refuse text that would render past the size cap BEFORE rendering it at full size: lay it
    out once on a throwaway layer at a tiny size and scale the measured extent up (with headroom,
    plus `layer`'s own letter/line spacing and indent, which do not scale), so an absurd request
    never makes GIMP allocate and draw an enormous layer just to be refused. Fails closed: when
    no estimate can be made, the request is refused."""
    if font is None:
        font = _resolved_font(_font_list(), None)
    probe = Gimp.TextLayer.new(img, text, font, _TEXT_PROBE_PX, Gimp.Unit.pixel())
    if probe is None:
        raise lib.OpError('gimp_op_failed', 'GIMP could not lay out the text to check its size')
    try:
        spacing = {}
        if layer is not None:
            spacing = {
                'letter_spacing': layer.get_letter_spacing(),
                'line_spacing': layer.get_line_spacing(),
                'indent': layer.get_indent(),
            }
        width, height = lib.estimate_text_extent(
            probe.get_width(), probe.get_height(), _TEXT_PROBE_PX, size_px,
            chars=len(text), lines=text.count('\n') + 1, **spacing
        )
    finally:
        probe.delete()
    lib.check_estimated_text_size(width, height)


def _text_size_px(layer):
    """The layer's font size in pixels, whichever unit it is stored in."""
    size, unit = layer.get_font_size()
    if unit.get_id() == Gimp.Unit.pixel().get_id():
        return size
    return lib.pt_to_px(_text_font_size_pt(layer), _image_ppi(layer.get_image()))


def _text_state(layer):
    return {
        'text': layer.get_text(), 'font': layer.get_font(), 'size': layer.get_font_size(),
        'color': layer.get_color(), 'justification': layer.get_justification(),
    }


def _same_size(a, b):
    return a[0] == b[0] and a[1].get_id() == b[1].get_id()


def _text_restore(layer, state):
    """Best-effort rollback to a `_text_state` snapshot, touching only what changed (each setter
    re-renders the layer). When the size grew it is restored first, so the font and text go back
    at the smaller size. Never raises (it runs while the original failure is propagating)."""
    try:
        current_font = layer.get_font()
        size_changed = not _same_size(layer.get_font_size(), state['size'])
        shrink_first = size_changed and _text_size_px(layer) > _size_px_of(layer, state['size'])
        if shrink_first:
            layer.set_font_size(state['size'][0], state['size'][1])
        if state['font'] is not None and (
            current_font is None or current_font.get_name() != state['font'].get_name()
        ):
            layer.set_font(state['font'])
        if state['text'] is not None and layer.get_text() != state['text']:
            layer.set_text(state['text'])
        if size_changed and not shrink_first:
            layer.set_font_size(state['size'][0], state['size'][1])
        layer.set_color(state['color'])
        if layer.get_justification() != state['justification']:
            layer.set_justification(state['justification'])
    except Exception:
        pass


def _size_px_of(layer, size):
    """A stored (value, unit) font size in pixels."""
    value, unit = size
    if unit.get_id() == Gimp.Unit.pixel().get_id():
        return value
    pt = lib.unit_size_to_pt(value, False, unit.get_factor(), _image_ppi(layer.get_image()))
    return lib.pt_to_px(pt, _image_ppi(layer.get_image()))


def _resolved_font(fonts, font_name):
    if font_name is None:
        return fonts[lib.pick_default_font(list(fonts))]
    name, _how = lib.resolve_font(font_name, list(fonts))
    return fonts[name]


def _text_extents(font, size_px, text):
    """GIMP's own dynamic-mode layout extents of `text` at `size_px`."""
    return Gimp.text_get_extents_font(text, size_px, font)


def _text_line_metrics(layer):
    """(single_line_height, pitch) in px for the layer's font and size: the pitch is the line
    height plus the layer's line spacing, measured from GIMP's extents of one line and of a
    block of `TEXT_LINE_PITCH_SAMPLE_LINES` (averaged, so a fractional line height does not
    round into a whole-pixel error that grows with the line count)."""
    font, size_px = layer.get_font(), _text_size_px(layer)
    n = lib.TEXT_LINE_PITCH_SAMPLE_LINES
    one = float(_text_extents(font, size_px, 'Ag').height)
    many = float(_text_extents(font, size_px, '\n'.join(['Ag'] * n)).height)
    return one, max(1.0, (many - one) / (n - 1) + layer.get_line_spacing())


def _text_ink_bottom(layer):
    """The index of the last layer row holding any ink, -1 for a blank layer."""
    w, h = layer.get_width(), layer.get_height()
    data = bytes(layer.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, 'A u8', Gegl.AbyssPolicy.NONE))
    trimmed = data.rstrip(b'\x00')
    return (len(trimmed) - 1) // w if trimmed else -1


_GLYPH_PROBE_PX = 100


def _widest_glyph_px(layer):
    """The widest single character of the layer's text at `_GLYPH_PROBE_PX`, from GIMP's own
    extents. Wrapping breaks inside a word when it must, so only a character wider than the box
    can overflow it sideways; a line that merely ends flush with the box edge does not."""
    font, text = layer.get_font(), layer.get_text()
    widths = [float(_text_extents(font, _GLYPH_PROBE_PX, ch).width) for ch in set(text) if not ch.isspace()]
    return max(widths, default=0.0)


def _text_set_box(layer, width, height):
    """Switch the layer to GIMP's fixed box mode at `width` x `height` (`TextLayer.resize`;
    verified live on 3.2.6: the text wraps at the box width and clips at its height, and the box
    survives later text / font / size changes)."""
    if not layer.resize(width, height):
        raise lib.OpError('gimp_op_failed', 'GIMP could not set the text box to %dx%d' % (width, height))


def _text_is_boxed(layer):
    """Whether this tool put the layer in a fixed box (`lib.TEXT_BOX_TAG`; GIMP cannot report it)."""
    return layer.get_parasite(lib.TEXT_BOX_TAG) is not None


def _text_enforce_box(layer):
    """For a layer tagged as boxed, put it in box mode at its current size again and return True;
    False for an untagged layer. The tag is what exempts an edit from the pre-render size
    estimate, and it outlives a switch back to dynamic text (in the GIMP UI, or in a file made
    elsewhere), so an edit that relies on it re-asserts the box it stands for. One render, at a
    size the layer already has."""
    if not _text_is_boxed(layer):
        return False
    _text_set_box(layer, layer.get_width(), layer.get_height())
    return True


def _text_mark_boxed(layer):
    layer.attach_parasite(Gimp.Parasite.new(lib.TEXT_BOX_TAG, Gimp.PARASITE_PERSISTENT, b'1'))


def _text_layout_height(single, pitch, lines):
    return single + (lines - 1) * pitch


def _text_wrapped_lines(layer, width, precision, limit_h=None):
    """How many lines the layer's text wraps to in a box `width` wide, read from a real render:
    the box is made tall enough that nothing clips and the last inked row gives the line count
    (GIMP renders text synchronously, so the pixels are current right after the resize). With
    `limit_h` the box is only a little taller than that limit, enough to tell whether the text
    fits; a probe cut short by the scan cap, or text that renders blank (a glyph wider than the
    box), reports `lib.TEXT_OVERFLOW_LINES`. Leaves the layer's box at the probe height; callers set the final box."""
    single, pitch = _text_line_metrics(layer)
    text = layer.get_text()
    explicit = text.count('\n') + 1
    cap = lib.text_scan_cap(width, precision)
    if limit_h is not None:
        scan_h, clamped = lib.fit_probe_plan(width, limit_h, pitch, precision)
    else:
        unwrapped = float(_text_extents(layer.get_font(), _text_size_px(layer), text).width)
        scan_h = min(cap, int(math.ceil((explicit + 2 * math.ceil(unwrapped / width) + 1) * pitch)))
    while True:
        _text_set_box(layer, width, scan_h)
        bottom = _text_ink_bottom(layer)
        if limit_h is not None:
            blank = bottom < 0 and bool(text.strip())  # GIMP draws nothing when no glyph fits
            if blank or lib.fit_probe_overflows(bottom, scan_h, clamped):
                return lib.TEXT_OVERFLOW_LINES
            return lib.wrapped_line_count(bottom, pitch, explicit)
        # Ink on the probe's last row means it may be clipped: the probe grows until the text
        # clears it.
        if bottom < scan_h - 1:
            return lib.wrapped_line_count(bottom, pitch, explicit)
        if scan_h >= cap:
            raise ValueError(
                'the text wraps to more than %d px tall at box width %d; use a wider box, a '
                'smaller font_size or less text' % (cap, width)
            )
        scan_h = min(cap, scan_h * 2)


def _text_grow_box(layer, width, precision):
    """Set the box to `width` wide and as tall as the wrapped text needs."""
    lines = _text_wrapped_lines(layer, width, precision)
    single, pitch = _text_line_metrics(layer)
    height = max(1, int(math.ceil(_text_layout_height(single, pitch, lines))))
    lib.check_text_layer_size(width, height)
    lib.check_text_box_area(width, height, precision)
    _text_set_box(layer, width, height)


def _text_fit(layer, width, height, max_px, min_px, precision):
    """Find approximately the largest size in [min_px, max_px] at which the wrapped text fits
    `width` x `height` (`lib.fit_font_size`, whole pixels, bounded probes) and leave it applied in
    that box. Returns (fitted, probes).

    Probes run left-aligned: right, centered and filled lines legitimately end at the box's right
    edge, which would read as overflow, and alignment does not change where lines break."""
    widest = _widest_glyph_px(layer)

    def fits(size):
        if widest * size / _GLYPH_PROBE_PX > width:
            return False
        layer.set_font_size(size, Gimp.Unit.pixel())
        single, pitch = _text_line_metrics(layer)
        lines = _text_wrapped_lines(layer, width, precision, limit_h=height)
        return _text_layout_height(single, pitch, lines) <= height

    justification = layer.get_justification()
    left = Gimp.TextJustification.LEFT
    if justification != left:
        layer.set_justification(left)
    try:
        size, fitted, probes = lib.fit_font_size(max_px, min_px, fits)
    finally:
        if justification != left:
            layer.set_justification(justification)
    layer.set_font_size(size, Gimp.Unit.pixel())
    _text_set_box(layer, width, height)
    return fitted, probes


def _text_apply_box(layer, box, fit, min_px, max_px, precision):
    """Put `layer` in a fixed box (`box` = (width, height or None)); with `fit`, also find the
    largest font size that fits. Returns the extra result fields."""
    width, height = box
    extra = {}
    if fit:
        t0 = time.time()
        fitted, probes = _text_fit(layer, width, height, max_px, min_px, precision)
        extra = {'fitted': fitted, 'fit_probes': probes, 'fit_seconds': round(time.time() - t0, 3)}
    elif height is None:
        _text_grow_box(layer, width, precision)
    else:
        lib.check_text_layer_size(width, height)
        _text_set_box(layer, width, height)
    return extra


def _text_check_box_request(box, fit, precision):
    """Refusals that need no render: the box area cap, and fit's probe-size limit."""
    lib.check_text_box_area(box[0], box[1] or 1, precision)
    if fit:
        lib.check_text_fit_box(box[0], box[1], precision)


def _text_box_fields(layer, extra):
    fields = {'box': {'width': layer.get_width(), 'height': layer.get_height()}}
    fields.update(extra)
    return fields


def _op_text_create(img, args):
    text = lib.validate_text_content(lib.require(args, 'text'))
    size_pt = lib.validate_font_size_pt(args.get('font_size', lib.TEXT_DEFAULT_FONT_PT))
    x = int(args.get('x', 100))
    y = int(args.get('y', 100))
    _validated_move_offset(img, x, y)
    rgb = lib.validate_text_rgb(args)
    box = lib.validate_text_box(args['box']) if args.get('box') is not None else None
    fit, min_px = lib.validate_text_fit(args, box)
    justification = None
    if args.get('alignment') is not None:
        justification = _JUSTIFICATIONS[lib.justification_nick(args['alignment'])]
    _layer_type_for(img)  # refuses image modes a text layer cannot be added to (indexed)
    font = _resolved_font(_font_list(), args.get('font_name'))
    size_px = lib.pt_to_px(size_pt, _image_ppi(img))
    precision = _transform_layer_precision(img)
    if box is None:
        _check_estimated_text_size(text, font, size_px, img)
        create_px = size_px
    else:
        # In a box the layer is bounded by the box, not by the unwrapped text, so there is no
        # unwrapped-size estimate to take: the layer starts small and is boxed before it is
        # given its size.
        lib.check_text_layer_size(box[0], box[1] or 1)
        _text_check_box_request(box, fit, precision)
        create_px = min(size_px, _TEXT_PROBE_PX)
    layer = Gimp.TextLayer.new(img, text, font, create_px, Gimp.Unit.pixel())
    if layer is None:
        raise lib.OpError('gimp_op_failed', 'GIMP could not create the text layer')
    try:
        img.insert_layer(layer, None, 0)
        _assert_layer_attached(img, layer, 'the new text layer')
        _blend_like_photoshop(layer)
        # Colour and justification only take effect once the layer is in the image.
        if rgb is not None:
            _set_text_color(layer, rgb)
        if justification is not None:
            layer.set_justification(justification)
        extra = {}
        if box is not None:
            _text_set_box(layer, box[0], box[1] or max(1, int(math.ceil(create_px))))
            _text_mark_boxed(layer)
            layer.set_font_size(size_px, Gimp.Unit.pixel())
            extra = _text_apply_box(layer, box, fit, min_px, size_px, precision)
        lib.check_text_layer_size(layer.get_width(), layer.get_height())
        layer.set_offsets(x, y)
        record = _text_record(layer)
        if box is not None:
            record.update(_text_box_fields(layer, extra))
    except Exception:
        _discard_layer(img, layer)
        raise
    finally:
        _drop_proxies(img.get_id())
    return record


def _text_target(img, args):
    layer = _layer(img, args)
    if not layer.is_text_layer():
        raise ValueError(
            'layer %r is not a text layer; address a text layer by layer_id (gimp_inspect '
            'what=layers flags them with is_text_layer)' % layer.get_name()
        )
    if _has_markup(layer):
        raise ValueError(
            'layer %r has per-character styling (markup), which gimp_text cannot edit without '
            'losing it; create a new text layer instead' % layer.get_name()
        )
    return layer


def _op_text_edit(img, args, apply_fn, precheck_fn=None):
    """Run `apply_fn(layer)` on the targeted text layer. `precheck_fn(layer)` runs first, before
    anything changes, so a refusal there costs no re-render. On any failure in `apply_fn`, or if
    the re-rendered layer is past the size cap, restore the previous values and re-raise."""
    layer = _text_target(img, args)
    if precheck_fn is not None:
        precheck_fn(layer)
    state = _text_state(layer)
    try:
        apply_fn(layer)
        lib.check_text_layer_size(layer.get_width(), layer.get_height())
    except Exception:
        _text_restore(layer, state)
        raise
    finally:
        _drop_proxies(img.get_id())
    return _text_record(layer)


def _op_text_set_content(img, args):
    text = lib.validate_text_content(lib.require(args, 'text'))
    # A boxed layer is bounded by its box, so there is no unwrapped-size estimate to take.
    return _op_text_edit(
        img, args, lambda layer: layer.set_text(text),
        precheck_fn=lambda layer: None if _text_enforce_box(layer) else _check_estimated_text_size(
            text, layer.get_font(), _text_size_px(layer), img, layer),
    )


def _op_text_set_font(img, args):
    font_name = args.get('font_name')
    size_pt = lib.validate_font_size_pt(args['font_size']) if args.get('font_size') is not None else None
    if font_name is None and size_pt is None:
        raise ValueError('set_font needs font_name, font_size, or both')
    # No font_name: the layer keeps its font and only the size changes.
    font = _resolved_font(_font_list(), font_name) if font_name is not None else None
    new_size_px = lib.pt_to_px(size_pt, _image_ppi(img)) if size_pt is not None else None

    def precheck_fn(layer):
        if _text_enforce_box(layer):
            return
        size_px = new_size_px if new_size_px is not None else _text_size_px(layer)
        _check_estimated_text_size(layer.get_text(), font or layer.get_font(), size_px, img, layer)

    def apply_fn(layer):
        if font is None:
            layer.set_font_size(new_size_px, Gimp.Unit.pixel())
        # Shrinking: size first, so the new font never renders at the larger old size.
        elif new_size_px is not None and new_size_px < _text_size_px(layer):
            layer.set_font_size(new_size_px, Gimp.Unit.pixel())
            layer.set_font(font)
        else:
            layer.set_font(font)
            if new_size_px is not None:
                layer.set_font_size(new_size_px, Gimp.Unit.pixel())

    return _op_text_edit(img, args, apply_fn, precheck_fn=precheck_fn)


def _op_text_set_color(img, args):
    rgb = lib.validate_text_rgb(args)
    if rgb is None:
        raise ValueError('red, green and blue are required')
    return _op_text_edit(img, args, lambda layer: _set_text_color(layer, rgb))


def _op_text_set_alignment(img, args):
    justification = _JUSTIFICATIONS[lib.justification_nick(lib.require(args, 'alignment'))]
    return _op_text_edit(img, args, lambda layer: layer.set_justification(justification))


def _text_trial_layout(layer, box, fit, min_px, size_px, precision):
    """Dry-run a box (and fit) for a layer GIMP has no way to take back out of box mode: the
    same text, font, spacing and size on a throwaway layer in a scratch image, so a refusal or
    failure leaves the real layer untouched. Returns (final size px, width, height, extra)."""
    font = layer.get_font() or _resolved_font(_font_list(), None)
    tmp = Gimp.Image.new(1, 1, Gimp.ImageBaseType.RGB)
    try:
        trial = Gimp.TextLayer.new(tmp, layer.get_text(), font, _TEXT_PROBE_PX, Gimp.Unit.pixel())
        if trial is None:
            raise lib.OpError('gimp_op_failed', 'GIMP could not lay out the text to fit the box')
        tmp.insert_layer(trial, None, 0)
        trial.set_justification(layer.get_justification())
        trial.set_letter_spacing(layer.get_letter_spacing())
        trial.set_line_spacing(layer.get_line_spacing())
        trial.set_indent(layer.get_indent())
        trial.set_kerning(layer.get_kerning())
        _text_set_box(trial, box[0], max(1, int(math.ceil(_TEXT_PROBE_PX))))
        trial.set_font_size(size_px, Gimp.Unit.pixel())
        extra = _text_apply_box(trial, box, fit, min_px, size_px, precision)
        width, height = trial.get_width(), trial.get_height()
        lib.check_text_layer_size(width, height)
        return _text_size_px(trial), width, height, extra
    finally:
        tmp.delete()


def _op_text_set_box(img, args):
    """Put an existing text layer in a fixed box (re-wrapping its text), optionally fitting the
    size. `font_size` (points) sets the size to start from; default is the layer's current size.
    A layer not yet boxed is laid out on a throwaway layer first (GIMP cannot take a layer back
    out of box mode, and changing its size unboxed would re-render the unwrapped text); a boxed
    one is changed in place and rolled back to its previous box on failure."""
    box = lib.validate_text_box(lib.require(args, 'box'))
    fit, min_px = lib.validate_text_fit(args, box)
    size_pt = lib.validate_font_size_pt(args['font_size']) if args.get('font_size') is not None else None
    layer = _text_target(img, args)
    precision = _transform_layer_precision(img)
    _text_check_box_request(box, fit, precision)
    start_px = lib.pt_to_px(size_pt, _image_ppi(img)) if size_pt is not None else _text_size_px(layer)
    state = _text_state(layer)
    prev_box = (layer.get_width(), layer.get_height())
    was_boxed = _text_enforce_box(layer)
    try:
        if was_boxed:
            if size_pt is not None:
                layer.set_font_size(start_px, Gimp.Unit.pixel())
            extra = _text_apply_box(layer, box, fit, min_px, _text_size_px(layer), precision)
        else:
            final_px, width, height, extra = _text_trial_layout(
                layer, box, fit, min_px, start_px, precision)
            # Boxed (and so bounded) before its size changes.
            _text_set_box(layer, box[0], max(1, int(math.ceil(_TEXT_PROBE_PX))))
            _text_mark_boxed(layer)
            if fit or size_pt is not None:
                layer.set_font_size(final_px, Gimp.Unit.pixel())
            _text_set_box(layer, width, height)
        lib.check_text_layer_size(layer.get_width(), layer.get_height())
    except Exception:
        _text_restore(layer, state)
        if was_boxed:
            try:
                layer.resize(prev_box[0], prev_box[1])
            except Exception:
                pass
        raise
    finally:
        _drop_proxies(img.get_id())
    record = _text_record(layer)
    record.update(_text_box_fields(layer, extra))
    return record


TEXT_OPS = {
    'create': _op_text_create,
    'set_content': _op_text_set_content,
    'set_font': _op_text_set_font,
    'set_color': _op_text_set_color,
    'set_alignment': _op_text_set_alignment,
    'set_box': _op_text_set_box,
}


def op_text(args):
    img = _image(args)
    top = args.get('op')
    fn = TEXT_OPS.get(top)
    if fn is None:
        raise ValueError('op must be one of %s' % sorted(TEXT_OPS))
    return fn(img, args)


# ---- gimp_bake --------------------------------------------------------------------------------


def _bake_one(layer):
    """Bake every live filter on `layer` into its own pixels via `Drawable.merge_filters()` --
    probed live (GIMP 3.2.6) and confirmed correct even for a masked filter (its confinement
    survives into the baked pixels exactly), and confirmed NOT to rasterize a text layer (it stays
    a text layer, filters gone). Returns False (a no-op, not an error) for a layer with no filters.
    Raises for a group layer: verified live that GIMP accepts the call but silently does nothing (a
    console \"Calling error ... cannot be modified because it is a group item\", no Python
    exception, no filters removed) -- the same "returned without raising, but didn't do it" failure
    class `_assert_layer_attached`'s own comment names, so this is refused up front rather than
    reported as a silent success."""
    if layer.is_group():
        raise ValueError(
            'layer %r is a group; bake targets individual layers, not groups -- GIMP has no way to '
            'merge filters on a group item' % layer.get_name()
        )
    if not layer.get_filters():
        return False
    layer.merge_filters()
    if layer.get_filters():
        raise lib.OpError('gimp_op_failed', 'GIMP did not bake every filter on layer %r' % layer.get_name())
    return True


def op_bake(args):
    """`layer_id`/`layer` bakes one layer (defaulting to the selected/topmost layer, same as any
    other `_layer` call, when neither is given); `all: true` bakes every non-group layer on the
    image that has any live filters. A group layer can legitimately carry its own filter (verified
    live), but GIMP cannot bake one -- `all: true` reports any such group under
    `skipped_groups_with_filters` rather than silently ignoring it; a single-target `bake` on a
    group is refused outright (`_bake_one`). Either way, baked filters' ledger records are pruned
    (`_prune_stale_ledger_records`, the same generic staleness sweep every other structural op
    relies on) and the proxy cache is dropped -- both in a `finally`, so a failure partway through
    `all: true` still leaves the ledger and proxy consistent with whatever DID get baked. Baking a
    layer's masked filter also clears it from the next geometry op's refusal check for free:
    `_refuse_if_masked_filters`/`_refuse_if_masked_filters_on` only ever look at LIVE filters, and
    baking leaves none behind."""
    img = _image(args)
    if lib.optional_bool(args, 'all'):
        baked = []
        skipped_groups_with_filters = []
        try:
            for layer in _all_layers(img):
                if layer.is_group():
                    if layer.get_filters():
                        skipped_groups_with_filters.append(
                            {'layer_id': layer.get_id(), 'name': layer.get_name()}
                        )
                    continue
                if not layer.get_filters():
                    continue
                _bake_one(layer)
                baked.append({'layer_id': layer.get_id(), 'name': layer.get_name()})
        finally:
            _prune_stale_ledger_records(img)
            _drop_proxies(img.get_id())
        return {'baked_layers': baked, 'skipped_groups_with_filters': skipped_groups_with_filters}
    layer = _layer(img, args)
    try:
        baked = _bake_one(layer)
    finally:
        _prune_stale_ledger_records(img)
        _drop_proxies(img.get_id())
    return {'layer_id': layer.get_id(), 'name': layer.get_name(), 'baked': baked}


# ---- document composition (gimp_create_document / gimp_place_image / gimp_canvas /
# gimp_convert_image_mode) -----------------------------------------------------------------
#
# Verified live (GIMP 3.2.6):
#   - `Gimp.Image.resize(width, height, offx, offy)` is the canvas-resize primitive `op_crop`'s
#     own `Image.crop` already wraps for the shrink direction; called directly here for the grow
#     direction it also supports. It repositions every existing layer by ADDING (offx, offy) to
#     that layer's own current offset -- layer CONTENT and size are untouched, only where it sits
#     in the (now larger) canvas moves.
#   - That repositioning is exactly the "layer moves, its own pixels don't" case
#     `_refuse_if_masked_filters`'s own comment already documents for rotate/flip/resize: a masked
#     filter's confinement is a fixed snapshot that does NOT travel with a moving layer (verified
#     live with a rectangle-masked brightness-contrast filter on the right half of a layer --
#     after growing the canvas on the left, the darkened region stayed at the OLD absolute pixel
#     positions, not the layer's new ones) -- `gimp_canvas` therefore refuses under the same
#     conditions `resize`/`rotate`/`flip` do. An UNMASKED effect filter (vignette, motion_blur,
#     drop_shadow) is unaffected: its own params key off the LAYER's own unchanged extent, never
#     the image/canvas, so no transform-tracking table entry is needed here the way rotate/resize
#     need one for those.
#   - `Gimp.FillType` has no BLACK (see `_fill_new_layer`'s own comment); a hex fill goes through
#     the same context-push/foreground/pop bracket.
#   - `Gimp.file_load_layer(run_mode, image, file)` returns an UNATTACHED layer (an explicit
#     `image.insert_layer` is still required -- verified live: the loaded layer is not a member of
#     `image.get_layers()` until that call, even though `layer.get_image()` already answers
#     non-None before it) already converted to `image`'s own base type at LOAD time, before that
#     insert -- verified both directions (a grayscale source loaded into an RGB target reports
#     `rgb-image` even before insert; an RGB source into a grayscale target reports `gray-image`
#     after). Loading into a HIGHER-precision (16/32-bit) target succeeds with no error either.
#     Placing a file carrying its own metadata (EXIF/XMP) does not attach anything to the TARGET
#     image's own metadata -- verified with a real GPS-bearing source. Given a MULTI-layer source
#     (e.g. a `.xcf`), only ONE layer comes back -- GIMP's own choice, not a flattened composite of
#     the whole file -- and that ONE layer's own LIVE FILTERS come with it (verified live: a
#     brightness-contrast filter on the source's layer is present on the loaded, still-unattached
#     layer too, `Drawable.merge_filters()` bakes it there cleanly even before insert, and a
#     SAME-NAMED filter already on the target's own, unrelated layer is provably untouched by the
#     bake) -- `op_place_image` always bakes before inserting, so a placed layer is never a
#     ledger-name-collision risk the way `gimp_layer op=duplicate` guards against for a copy.
#   - Inserting a NEW layer changes the image's own SELECTED layer to it -- verified live (a layer
#     explicitly selected beforehand is no longer selected once a different layer is inserted) --
#     which is why a failure after `insert_layer` restores the pre-call selection explicitly rather
#     than assuming discarding the newly-inserted layer alone leaves everything as it was.
#   - `Item.scale(width, height, local_origin)` resizes just that one layer; called here while its
#     offset is still whatever `file_load_layer` gave it (verified: local_origin's own effect on
#     the resulting offset only matters when the pre-scale offset is non-zero), and the caller's
#     `x`/`y` are applied afterward via the same absolute `set_offsets` call every layer-move op
#     in this bridge uses -- so the requested position is always exact regardless of
#     local_origin's own math. Both
#     `Drawable.scale()` and `Drawable.fill()` report failure by returning `False` rather than
#     raising (the same class `op_open`'s own `convert_precision` comment documents) -- checked
#     everywhere this file calls either, including the pre-existing `_fill_new_layer` shared with
#     `gimp_layer op=create`.
#   - `Gimp.Image.convert_rgb()` / `convert_grayscale()` exist; calling one when the image is
#     ALREADY that base type is the same "calling error returns False, doesn't raise" class
#     `op_open`'s own `convert_precision` comment documents, which is why `op_convert_image_mode`
#     checks the current base type itself first rather than relying on that return value to tell
#     the two cases apart.
#   - `fill: transparent`'s "no fill layer" is only genuinely transparent in a LIVE, layered
#     document (e.g. saved via `gimp_save_xcf`) -- verified live that both `Image.flatten()`
#     (`gimp_layer op=flatten`) and `_composite`'s own flatten (every `gimp_export`) fill any
#     transparent area with GIMP's ambient BACKGROUND context color (white, unmodified here) and
#     drop alpha entirely, not with transparency. A PNG exported WITHOUT going through that flatten
#     path (this bridge always does, via `_composite`) would keep the padding genuinely
#     transparent, but that route is not one `gimp_export` takes -- the tool description says so.


def op_create_document(args):
    precision = args.get('precision')
    if precision is not None and precision not in ('16', '32'):
        raise ValueError("precision must be one of '16', '32'")
    # The megapixel ceiling is precision-aware (`lib.DOCUMENT_MEGAPIXEL_CAP`) -- a 16/32-bit
    # request costs 2x/4x the memory of the same pixel count at 8-bit, so it gets a
    # correspondingly lower cap rather than the plain 8-bit-assuming `validate_resize_dims`.
    width, height = lib.validate_document_dims(
        int(lib.require(args, 'width')), int(lib.require(args, 'height')), precision or '8'
    )
    fill = lib.validate_choice('fill', args.get('fill', 'white'), lib.LAYER_FILLS)
    mode = lib.validate_choice('mode', args.get('mode', 'rgb'), lib.IMAGE_MODES)
    name = args.get('name') or 'Background'
    ppi = lib.validate_ppi(args)
    base_type = Gimp.ImageBaseType.RGB if mode == 'rgb' else Gimp.ImageBaseType.GRAY
    img = Gimp.Image.new(width, height, base_type)
    try:
        if ppi is not None:
            img.set_resolution(ppi, ppi)
        if precision is not None:
            if not img.convert_precision(_PRECISION_ENUM[precision]):
                raise lib.OpError(
                    'gimp_op_failed',
                    'precision promotion to %r failed for a new %s image' % (precision, mode),
                )
        layer = Gimp.Layer.new(img, name, width, height, _layer_type_for(img), 100.0, Gimp.LayerMode.NORMAL)
        img.insert_layer(layer, None, 0)
        _assert_layer_attached(img, layer, 'the background layer')
        _blend_like_photoshop(layer)
        _fill_new_layer(layer, fill)
        Gimp.Selection.none(img)
        _proxy(img, 1024)  # see op_open: build the default preview proxy up front too
    except Exception:
        img.delete()
        raise
    out = _describe(img)
    out['ppi'] = img.get_resolution()[1]
    return out


def _path_free_detail(detail):
    """A GIMP- or Python-supplied error detail, made safe to surface -- DROPPED ENTIRELY (not
    redacted in place) when it contains anything that looks like a filesystem path (a `/` or `\\`
    separator) or a `file:` URI scheme. Unlike `_export_stripped`'s rewrite, which only ever has to
    erase the ONE exact path spelling this bridge itself passed in, a detail string coming back
    from GIMP or a raised Python exception could quote the caller's path in any number of
    normalizations (forward slash, backslash, a `file://` URI, a different case) -- there is no
    substitution list that could cover all of them, so this refuses to guess and drops the whole
    detail instead. Returns '' (nothing to append) when unsafe or absent; otherwise ' (<detail>)',
    ready to append directly to a message."""
    if not detail or '/' in detail or '\\' in detail or 'file:' in detail:
        return ''
    return ' (%s)' % detail


def op_place_image(args):
    # `requireAbsoluteGimpPath` (the tool layer) is unchanged by this discipline: it only
    # validates and echoes back the CALLER'S OWN `file_path` value, the same as every other gimp_*
    # path argument (including community-tier ones) -- it never adds a path the caller didn't
    # already send. What changed here is this op's OWN messages: every one is built from
    # `basename` only, and any further detail GIMP or Python supplies is passed through
    # `_path_free_detail`, which drops it outright rather than trying to redact it, if it looks
    # like it might carry a path of its own.
    img = _image(args)
    path = lib.require(args, 'path')
    basename = os.path.basename(path)
    if not os.path.exists(path):
        raise FileNotFoundError('no file named %s to place' % basename)
    ext = os.path.splitext(path)[1].lower()
    load_error = None
    try:
        loaded = Gimp.file_load_layer(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(path))
    except Exception as e:
        loaded = None
        load_error = str(e)
    # A failed load does not always raise: verified live, an unreadable raw-extension file with no
    # loader plug-in installed makes `file_load_layer` return `None` outright (the same "returned
    # normally having silently done nothing" class `_assert_layer_attached`'s own comment names),
    # not raise -- so the raw/no-loader reframing below has to cover BOTH `loaded is None` and a
    # real exception, as `op_open` does for `file_load`.
    if loaded is None:
        detail = _path_free_detail(load_error)
        if ext in RAW_EXTENSIONS:
            raise lib.OpError(
                'gimp_unsupported_file',
                'GIMP could not load %s as a layer (no raw loader by default); install a '
                'raw-develop plug-in (darktable, RawTherapee, or ART) for GIMP, or develop it '
                'externally first and place the resulting JPEG/TIFF.%s' % (basename, detail),
            )
        raise lib.OpError('gimp_op_failed', 'could not load %s as a layer%s' % (basename, detail))

    # Everything below either fully succeeds or leaves `img` exactly as it was: every field is
    # validated (and, for width/height, resolved against the loaded layer's OWN natural size)
    # BEFORE `insert_layer` ever runs, and the SELECTED layer is restored on any failure --
    # `insert_layer` changes the image's own selection as a side effect (verified live), even for
    # an insert that is about to be undone.
    original_selection = img.get_selected_layers()
    baked_filters = []
    try:
        # The DoS floor applies to the SOURCE file's own size too; checked before any rotation
        # (it is symmetric in width and height, so the upright size passes or fails alike).
        lib.validate_resize_dims(loaded.get_width(), loaded.get_height())
        orientation_applied, _md = _file_orientation(path, ext)
        if orientation_applied is not None:
            _upright_placed_layer(loaded, orientation_applied)
        w0, h0 = loaded.get_width(), loaded.get_height()

        width, height = args.get('width'), args.get('height')
        if width is not None or height is not None:
            if width is not None and height is not None:
                width, height = int(width), int(height)
            elif width is not None:
                width = int(width)
                height = max(1, round(h0 * (width / float(w0))))
            else:
                height = int(height)
                width = max(1, round(w0 * (height / float(h0))))
            width, height = lib.validate_resize_dims(width, height)
        else:
            width, height = w0, h0

        x, y = int(args.get('x', 0)), int(args.get('y', 0))
        _validated_move_offset(img, x, y)

        default_name = os.path.splitext(basename)[0] or 'Layer'
        name = _unique_layer_name(img, args.get('name') or default_name)
        parent = _resolve_parent_group(img, args)
        position = _validated_position(args)

        # `file_load_layer` on a multi-layer `.xcf` source carries that ONE layer's own live
        # filters onto the loaded (still unattached) layer -- verified live. Baked here, BEFORE
        # insert, so the placed layer always lands as plain pixels: the ledger this bridge writes
        # lives in the TARGET image's own parasite and is keyed by filter NAME, so an unbaked
        # filter could silently collide with (and get overwritten by, or overwrite) an existing
        # target filter that happens to share its name -- baking first means there is never a
        # filter object left on the placed layer for that collision to happen to.
        if loaded.get_filters():
            baked_filters = [f.get_name() for f in loaded.get_filters()]
            loaded.merge_filters()
            if loaded.get_filters():
                raise lib.OpError(
                    'gimp_op_failed', "could not bake the placed layer's own live filter(s)"
                )

        loaded.set_name(name)
        img.insert_layer(loaded, parent, position)
        _assert_layer_attached(img, loaded, 'the placed layer')
        _blend_like_photoshop(loaded)

        if (width, height) != (w0, h0):
            if not loaded.scale(width, height, False):
                raise lib.OpError('gimp_op_failed', 'GIMP could not scale the placed layer')
        loaded.set_offsets(x, y)
    except Exception:
        img.set_selected_layers(original_selection)
        _discard_layer(img, loaded)
        raise
    finally:
        _drop_proxies(img.get_id())
    ok, off_x, off_y = loaded.get_offsets()
    result = {
        'layer_id': loaded.get_id(),
        'name': loaded.get_name(),
        'width': loaded.get_width(),
        'height': loaded.get_height(),
        'x': off_x if ok else None,
        'y': off_y if ok else None,
        'parent_group': parent.get_id() if parent is not None else None,
    }
    if baked_filters:
        result['baked_filters'] = baked_filters
    if orientation_applied is not None:
        result['orientation_applied'] = orientation_applied
    return result


def _fill_canvas_layer(layer, fill):
    if fill in lib.LAYER_FILLS:
        _fill_new_layer(layer, fill)  # white/black -- reuses the same push/pop-context bracket
        return                        # and the same fill()-return-value check ('transparent'
                                       # never reaches here -- op_canvas skips the layer entirely)
    # Otherwise `fill` is a validated '#rrggbb' hex string. On a GRAYSCALE image, filling with an
    # RGB foreground color converts to that color's LUMINANCE (verified live: '#336699' -> gray
    # level 98, matching neither the R, G, nor B channel alone but their weighted luminance) --
    # the same automatic base-type coercion `_layer_type_for`'s own comment documents for a plain
    # layer insert, applied here by GIMP's own fill implementation instead.
    Gimp.context_push()
    try:
        Gimp.context_set_foreground(Gegl.Color.new(fill))
        ok = layer.fill(Gimp.FillType.FOREGROUND)
    finally:
        Gimp.context_pop()
    if not ok:
        raise lib.OpError('gimp_op_failed', 'GIMP could not fill the canvas backdrop layer')


def op_canvas(args):
    img = _image(args)
    old_w, old_h = img.get_width(), img.get_height()
    new_w, new_h = int(lib.require(args, 'width')), int(lib.require(args, 'height'))
    if new_w < old_w or new_h < old_h:
        raise ValueError(
            'gimp_canvas only extends the canvas: %dx%d is smaller than the current %dx%d in at '
            'least one dimension -- use gimp_crop_document to shrink it instead'
            % (new_w, new_h, old_w, old_h)
        )
    if new_w == old_w and new_h == old_h:
        raise ValueError(
            'gimp_canvas needs a target that grows at least one dimension -- %dx%d is the '
            'current size already' % (old_w, old_h)
        )
    new_w, new_h = lib.validate_resize_dims(new_w, new_h)
    fill = lib.validate_canvas_fill(args.get('fill', 'transparent'))
    # Checked before anything mutates: a non-transparent fill needs a backdrop layer, and
    # `_LAYER_CAPABLE_BASE_TYPES` (the same allow-list `_layer_type_for` reads) only covers
    # RGB/GRAY -- refusing here keeps the canvas untouched, rather than committing the resize and
    # only then discovering the backdrop layer can't be created.
    if fill != 'transparent' and img.get_base_type() not in _LAYER_CAPABLE_BASE_TYPES:
        raise ValueError(
            'gimp_canvas cannot add a %s backdrop layer to an image of type %s -- only RGB and grayscale '
            'support a non-transparent fill; use fill=transparent instead'
            % (fill, img.get_base_type().value_nick)
        )
    anchor = args.get('anchor')
    has_explicit_offset = 'offset_x' in args or 'offset_y' in args
    if has_explicit_offset and anchor is not None:
        raise ValueError('give either anchor or offset_x/offset_y, not both')
    if has_explicit_offset:
        offset_x, offset_y = int(lib.require(args, 'offset_x')), int(lib.require(args, 'offset_y'))
    else:
        offset_x, offset_y = lib.canvas_anchor_offset(anchor or 'center', old_w, old_h, new_w, new_h)
    if not (0 <= offset_x <= new_w - old_w) or not (0 <= offset_y <= new_h - old_h):
        raise ValueError(
            'offset_x/offset_y must keep the existing %dx%d content fully within the new %dx%d '
            'canvas: 0..%d for offset_x, 0..%d for offset_y'
            % (old_w, old_h, new_w, new_h, new_w - old_w, new_h - old_h)
        )
    # Checked only once the ACTUAL offset is known, and skipped entirely at (0, 0): a masked
    # filter's confinement is a fixed snapshot of the existing content's position, and content that
    # does not move at all (top-left anchor, or an explicit offset_x/offset_y of 0/0) cannot
    # misalign it -- refusing here anyway would block the single most common gimp_canvas call
    # (extend to the bottom-right) for no real reason.
    if (offset_x, offset_y) != (0, 0):
        _refuse_if_masked_filters(img, 'canvas', before_hint='Extend the canvas')
    Gimp.Selection.none(img)  # see op_open: geometry always applies to the whole canvas
    try:
        img.resize(new_w, new_h, offset_x, offset_y)
        if (img.get_width(), img.get_height()) != (new_w, new_h):
            raise lib.OpError(
                'gimp_op_failed',
                'GIMP did not resize the canvas to %dx%d (now %dx%d)'
                % (new_w, new_h, img.get_width(), img.get_height()),
            )
        if fill != 'transparent':
            name = _unique_layer_name(img, 'Canvas Fill')
            layer = Gimp.Layer.new(img, name, new_w, new_h, _layer_type_for(img), 100.0, Gimp.LayerMode.NORMAL)
            try:
                img.insert_layer(layer, None, len(img.get_layers()))  # bottom of the top-level stack
                _assert_layer_attached(img, layer, 'the canvas fill layer')
                _blend_like_photoshop(layer)
                _fill_canvas_layer(layer, fill)
            except Exception as e:
                _discard_layer(img, layer)
                # The canvas resize itself already committed and is not undone here (reversing it
                # risks compounding one failure into two) -- the error says so plainly instead.
                raise lib.OpError(
                    'gimp_op_failed',
                    'the canvas was extended to %dx%d, but the %s backdrop layer could not be '
                    'added (%s) -- retry with fill=transparent to skip it, or add a backdrop '
                    'layer manually' % (new_w, new_h, fill, e),
                )
    finally:
        _drop_proxies(img.get_id())
    return {
        'width': img.get_width(), 'height': img.get_height(),
        'offset_x': offset_x, 'offset_y': offset_y,
    }


def op_convert_image_mode(args):
    img = _image(args)
    mode = lib.validate_choice('mode', args.get('mode'), lib.IMAGE_MODES)
    if img.get_base_type() == Gimp.ImageBaseType.INDEXED:
        raise ValueError('gimp_convert_image_mode does not support an indexed image as the source')
    # The no-op check runs BEFORE the live-filter refusal: an image already in the requested mode
    # has nothing for a color-dependent filter to be endangered by, so a live filter must never
    # turn a true no-op into a spurious refusal.
    target_type = Gimp.ImageBaseType.RGB if mode == 'rgb' else Gimp.ImageBaseType.GRAY
    if img.get_base_type() == target_type:
        return {'mode': mode, 'converted': False}
    live_filters = _live_filter_names(img)
    if live_filters:
        raise ValueError(
            'gimp_convert_image_mode refuses while any live filter is present (%s): a '
            'color-dependent filter could change meaning across a mode change. Bake it first '
            "(gimp_bake) or delete it (gimp_filter op=delete), then convert."
            % ', '.join(repr(n) for n in sorted(live_filters))
        )
    try:
        ok = img.convert_rgb() if mode == 'rgb' else img.convert_grayscale()
        if not ok:
            raise lib.OpError('gimp_op_failed', 'GIMP could not convert this image to %s' % mode)
    finally:
        _drop_proxies(img.get_id())
    return {'mode': mode, 'converted': True}


# ---- gimp_transform_layer ---------------------------------------------------------------------
#
# A per-LAYER affine transform (fit/scale/move/rotate/flip/skew/free) -- distinct from the
# whole-CANVAS geometry ops above (crop/resize/rotate/flip), which move or resize every layer
# together. Addressed the same way every other gimp_* layer op is (`_layer`): layer_id takes
# priority over layer (name), neither given falls back to the selected layer, or the topmost one.
#
# Verified live (GIMP 3.2.6), the assumptions this section is built on:
#   - `Item.transform_scale`/`transform_rotate`/`transform_flip_simple`/`transform_matrix` all
#     carry the layer's own mask along automatically, repositioned and resized to match the
#     layer's new bounds exactly -- no separate mask transform is needed.
#   - Calling any of these on a GROUP layer transforms the whole group as a unit: every
#     descendant's own offsets and size update too, in lockstep with the group's. No special-
#     casing is needed for a group target beyond its own alpha (every non-group descendant gets
#     one independently -- a group has no pixels of its own) and its predicted size caps: the
#     group's own bounding box, each non-group descendant's own predicted size, and the SUM of
#     those descendant sizes must all fit (GIMP allocates and transforms each descendant's own
#     pixel buffer independently, so the group's bounding box fitting the cap guarantees
#     neither a single descendant's buffer nor their combined memory does). A locked layer
#     anywhere in the group's subtree refuses the whole transform up front.
#   - `Context.transform_resize` set to ADJUST (rather than the default CLIP) is what makes
#     `rotate`/`skew`/`free` grow the layer's own bounding box to its new, larger extent instead
#     of clipping corners that rotate/shear outside the old one -- the same growth
#     `gimp_transform_canvas`'s `expand` gives the whole canvas, but always-on here since a
#     layer (unlike the canvas) has no reason to ever clip its own content.
#   - `Context.interpolation` is read by the transform itself, not passed as an argument to any
#     of the methods above -- set explicitly before every call (never left at whatever a PRIOR
#     call happened to leave it at).
#   - A layer with no alpha channel (e.g. a flattened base layer) would otherwise fill any area
#     a transform exposes outside its old bounds with an opaque background color rather than
#     transparency -- `add_alpha()` first avoids that, for every op, not only ones that grow the
#     bounding box (harmless on one that doesn't need it).
#   - `set_offsets`/every `transform_*` method reports a lock-position or lock-content layer it
#     could not transform by returning a FALSY value (`False`/`None`) rather than raising --
#     checked both proactively (`_refuse_if_layer_locked`, before alpha is ever added) and on the
#     actual call's own return value (`_checked_transform`, defense in depth).
#   - A text layer stays a text layer through every op here (verified live for scale, rotate,
#     flip, skew and free; reported back as `text_layer`), never rasterized.
#   - Refuses outright when the layer (or a containing group) carries a masked or unverifiable
#     adjustment filter -- `_refuse_if_masked_filters_on` (the same scoped check the whole-image
#     geometry ops' own `_refuse_if_masked_filters` is a sibling of). An UNMASKED adjustment
#     filter, or an unmasked position/direction-dependent EFFECT filter (vignette, motion_blur,
#     drop_shadow) under flip, an exact 90-degree-multiple rotate, or a uniform scale, is instead
#     REMAPPED the same way the canvas geometry ops remap it (`_snapshot_effect_transform`,
#     scoped to this layer's own subtree); an arbitrary-angle rotate, any skew or free transform,
#     or a non-uniform scale is refused outright while such an effect is present, the same way
#     the canvas ops refuse an arbitrary-angle rotate.


def _transform_layer_center(layer):
    ok, x, y = layer.get_offsets()
    return (x if ok else 0) + layer.get_width() / 2.0, (y if ok else 0) + layer.get_height() / 2.0


def _transform_layer_bounds(layer):
    ok, x, y = layer.get_offsets()
    return {
        'x': x if ok else None, 'y': y if ok else None,
        'width': layer.get_width(), 'height': layer.get_height(),
    }


def _set_transform_layer_interpolation(args):
    choice = lib.validate_choice(
        'interpolation', args.get('interpolation', 'cubic'), lib.TRANSFORM_LAYER_INTERPOLATIONS
    )
    Gimp.context_set_interpolation(_INTERPOLATION_ENUM[choice])
    return choice


def _snap_px(value):
    """Round-half-up to the nearest whole pixel -- `floor(v + 0.5)`, not Python's own banker's
    `round()` (which rounds a .5 to the nearest EVEN integer, silently snapping e.g. 2.5 down to
    2). Every target rectangle `fit`/`scale` computes, and every `move` target, snaps to an
    integer pixel this same, predictable way, so a layer already exactly sized/positioned for the
    request is a true no-op -- never a half-pixel resample from float drift alone."""
    return int(math.floor(value + 0.5))


def _refuse_if_layer_locked(layer):
    """Refuses outright, before anything else runs (including adding alpha), when `layer` -- or,
    for a group, any layer in its subtree that the transform would move -- is lock-position or
    lock-content. Verified live (GIMP 3.2.6): GIMP does not raise for either -- it silently
    no-ops `set_offsets`/every `transform_*` method instead (`_checked_transform`'s own comment)
    -- so this catches it earlier, naming the offending layer, rather than leave a group
    half-transformed or fall through to that generic defense-in-depth check alone."""
    for item in _layer_subtree(layer):
        if item.get_lock_position():
            raise ValueError(
                'layer %r is lock-position and cannot be transformed; unlock it first'
                % item.get_name()
            )
        if item.get_lock_content():
            raise ValueError(
                'layer %r is lock-content and cannot be transformed; unlock it first'
                % item.get_name()
            )


def _checked_transform(layer, result):
    """Verifies a `Item.transform_*`/`set_offsets` call's own return value actually did what it
    claims. GIMP reports a layer it could not transform (lock-position, lock-content, or any
    other reason `_refuse_if_layer_locked`'s own proactive check didn't already catch) by
    returning a FALSY value instead of raising -- `False` for `set_offsets`, `None` for every
    `transform_*` method (verified live, GIMP 3.2.6) -- so a caller that trusts the call
    unconditionally would silently report success (and, worse, alpha_added: true) for a
    transform that never actually happened. `result is True` (`set_offsets`' own success value)
    is accepted without an id to compare; anything else truthy must be the SAME item this call
    targeted, not some other one GIMP happened to return."""
    if not result:
        raise lib.OpError(
            'gimp_op_failed',
            'GIMP did not transform layer %r -- it may be lock-position or lock-content'
            % layer.get_name()
        )
    if result is not True and result.get_id() != layer.get_id():
        raise lib.OpError(
            'gimp_op_failed', 'GIMP transformed a different item than layer %r' % layer.get_name()
        )


def _ensure_layer_alpha(layer):
    """Adds an alpha channel to `layer` if it doesn't have one already. For a GROUP target, adds
    one to every NON-GROUP descendant that lacks it instead (a group has no pixels of its own to
    add a channel to, but transforming it cascades to every descendant, each of which can expose
    a new area the same way a plain layer target can). Returns whether alpha was actually added
    anywhere."""
    if layer.is_group():
        added = False
        for descendant in _layer_subtree(layer):
            if descendant.get_id() == layer.get_id() or descendant.is_group():
                continue
            if descendant.has_alpha():
                continue
            if not descendant.add_alpha():
                raise lib.OpError(
                    'gimp_op_failed',
                    'GIMP could not add an alpha channel to layer %r' % descendant.get_name()
                )
            added = True
        return added
    if layer.has_alpha():
        return False
    if not layer.add_alpha():
        raise lib.OpError('gimp_op_failed', 'GIMP could not add an alpha channel to this layer')
    return True


def _tracked_effect_names_on(img, layer, rotation_only=False):
    """Live, ledgered position/direction-dependent EFFECT filter names (vignette, motion_blur,
    drop_shadow -- `ROTATE_DEPENDENT_OPERATIONS`) anywhere in `layer`'s own subtree (itself, or
    every descendant for a group target) -- NOT its ancestors: an ancestor group's own filter is
    defined relative to the ANCESTOR's own extent, which transforming a descendant inside it
    never changes, so it needs neither remapping nor refusing here (unlike a MASKED adjustment
    filter's mask-channel alignment, which does -- see `_refuse_if_masked_filters_on`)."""
    subtree = _layer_subtree(layer)
    live_names = {f.get_name() for l in subtree for f in l.get_filters()}
    filters, _unknown = _ledger_get(img)
    if rotation_only:  # an offset-free dropshadow (outline, outer_glow) survives any angle
        return sorted(name for name in live_names if _rotation_sensitive(filters.get(name, {})))
    return sorted(
        name for name in live_names
        if filters.get(name, {}).get('operation') in ROTATE_DEPENDENT_OPERATIONS
    )


def _refuse_if_tracked_effects_on(img, op_name, layer, reason):
    tracked = _tracked_effect_names_on(img, layer)
    if tracked:
        raise ValueError(
            '%s cannot proceed while effect filter(s) %s are present on this layer (or a group '
            'containing it): %s. Delete these filters first and re-add them afterwards.'
            % (op_name, ', '.join(repr(n) for n in tracked), reason)
        )


def _refuse_if_non_right_angle_tracked_effects_on(img, degrees, op_name, layer):
    if lib.is_right_angle_degrees(degrees):
        return
    tracked = _tracked_effect_names_on(img, layer, rotation_only=True)
    if tracked:
        raise ValueError(
            '%s cannot use an arbitrary angle (%.4g°) while effect filter(s) %s are present on '
            'this layer (or a group containing it): only an exact 0/90/180/270-degree rotation '
            'keeps them locked to the content. Rotate at a right angle instead, or delete these '
            'filters first and re-add them afterwards.'
            % (op_name, degrees, ', '.join(repr(n) for n in tracked))
        )


def _transform_layer_precision(img):
    return lib.transform_layer_precision_bucket(img.get_precision().value_nick)


def _validate_transform_sizes(img, layer, matrix, precision):
    """Validates `layer`'s own PREDICTED size (via `lib.transformed_bounds`, mapping the
    layer's current rect through `matrix`) against the engine's precision-aware size cap
    (`lib.validate_document_dims`, the same one gimp_create_document uses) -- and, for a GROUP
    target, every non-group descendant's own predicted size the same way, plus the descendants'
    summed pixel count (`lib.validate_group_total_pixels`; see this section's own comment). Does NOT validate the predicted ORIGIN -- callers whose own target position
    is exactly `transformed_bounds`' own (new_x, new_y) call `_validated_move_offset` on it
    themselves (`_validate_transform_prediction`, below); `fit`'s own target is the canvas
    center instead, validated separately. Returns the layer's own predicted
    (new_x, new_y, new_w, new_h)."""
    ok, ox, oy = layer.get_offsets()
    ox, oy = (ox if ok else 0), (oy if ok else 0)
    w, h = layer.get_width(), layer.get_height()
    new_x, new_y, new_w, new_h = lib.transformed_bounds(matrix, ox, oy, w, h)
    lib.validate_document_dims(
        lib.ceil_with_margin(new_w), lib.ceil_with_margin(new_h), precision=precision
    )
    if layer.is_group():
        sizes = []
        for descendant in _layer_subtree(layer):
            if descendant.get_id() == layer.get_id() or descendant.is_group():
                continue
            dok, dx, dy = descendant.get_offsets()
            dx, dy = (dx if dok else 0), (dy if dok else 0)
            dw, dh = descendant.get_width(), descendant.get_height()
            _, _, pred_w, pred_h = lib.transformed_bounds(matrix, dx, dy, dw, dh)
            pw, ph = lib.ceil_with_margin(pred_w), lib.ceil_with_margin(pred_h)
            lib.validate_document_dims(pw, ph, precision=precision)
            sizes.append((pw, ph))
        lib.validate_group_total_pixels(sizes, precision)
    return new_x, new_y, new_w, new_h


def _validate_transform_prediction(img, layer, matrix, precision):
    """`_validate_transform_sizes` plus the same predicted-ORIGIN bound `move` enforces
    (`_validated_move_offset`) -- every op whose own target position IS `transformed_bounds`'
    predicted (new_x, new_y): rotate, skew, free, and scale (`fit`'s own target is the canvas
    center instead; see its own handler)."""
    new_x, new_y, new_w, new_h = _validate_transform_sizes(img, layer, matrix, precision)
    _validated_move_offset(img, new_x, new_y)
    return new_x, new_y, new_w, new_h


def _transform_layer_fit(layer, img, args):
    mode = lib.validate_choice('mode', args.get('mode', 'fit'), ('fit', 'fill'))
    w, h = layer.get_width(), layer.get_height()
    fraction = lib.fit_scale_fraction(w, h, img.get_width(), img.get_height(), mode)
    if abs(fraction - 1.0) > 1e-9:
        _refuse_if_tracked_effects_on(
            img, 'fit', layer, 'fit/fill cannot keep them locked to the content at this scale'
        )
    cx, cy = _transform_layer_center(layer)
    matrix = lib.compose_layer_matrix(cx, cy, fraction * 100.0, fraction * 100.0, 0.0, 0.0, 0.0, 0.0, 0.0)
    precision = _transform_layer_precision(img)
    # fit's own target is centered on the CANVAS, not wherever a scale-about-its-own-center
    # would leave it -- only `matrix`'s predicted SIZE is used below; its predicted origin is
    # irrelevant and is never read.
    _, _, new_w, new_h = _validate_transform_sizes(img, layer, matrix, precision)
    new_w_i, new_h_i = _snap_px(new_w), _snap_px(new_h)
    lib.validate_transformed_layer_size(new_w_i, new_h_i)
    target_x = (img.get_width() - new_w_i) / 2.0
    target_y = (img.get_height() - new_h_i) / 2.0
    _validated_move_offset(img, target_x, target_y)
    planned = _snapshot_effect_transform(
        img, 'fit',
        lambda operation, params, flayer: lib.resize_effect_params(operation, params, fraction, fraction),
        layers=_layer_subtree(layer),
    )
    alpha_added = _ensure_layer_alpha(layer)
    x0, y0 = _snap_px(target_x), _snap_px(target_y)
    result = layer.transform_scale(float(x0), float(y0), float(x0 + new_w_i), float(y0 + new_h_i))
    _checked_transform(layer, result)
    failures = _apply_planned_effect_transform(img, planned)
    extra = {'mode': mode, 'scale_percent': round(fraction * 100.0, 6), 'alpha_added': alpha_added}
    if failures:
        extra['effect_update_failures'] = failures
    return extra


def _transform_layer_scale(layer, img, args):
    lo, hi = lib.TRANSFORM_LAYER_MIN_SCALE_PERCENT, lib.TRANSFORM_LAYER_MAX_SCALE_PERCENT
    sp = args.get('scale_percent')
    sx_in, sy_in = args.get('scale_x_percent'), args.get('scale_y_percent')
    if sx_in is None and sy_in is None:
        if sp is None:
            raise ValueError('scale requires scale_percent, or scale_x_percent/scale_y_percent')
        sx = sy = lib.validate_range('scale_percent', sp, lo, hi)
    else:
        sx = lib.validate_range('scale_x_percent', sx_in if sx_in is not None else (sp if sp is not None else 100.0), lo, hi)
        sy = lib.validate_range('scale_y_percent', sy_in if sy_in is not None else (sp if sp is not None else 100.0), lo, hi)
    if abs(sx - sy) > 1e-9:
        _refuse_if_tracked_effects_on(
            img, 'scale', layer, 'a non-uniform scale cannot keep them locked to the content'
        )
    cx, cy = _transform_layer_center(layer)
    matrix = lib.compose_layer_matrix(cx, cy, sx, sy, 0.0, 0.0, 0.0, 0.0, 0.0)
    precision = _transform_layer_precision(img)
    new_x, new_y, new_w, new_h = _validate_transform_prediction(img, layer, matrix, precision)
    planned = _snapshot_effect_transform(
        img, 'scale',
        lambda operation, params, flayer: lib.resize_effect_params(operation, params, sx / 100.0, sy / 100.0),
        layers=_layer_subtree(layer),
    )
    alpha_added = _ensure_layer_alpha(layer)
    x0, y0 = _snap_px(new_x), _snap_px(new_y)
    x1, y1 = _snap_px(new_x + new_w), _snap_px(new_y + new_h)
    lib.validate_transformed_layer_size(x1 - x0, y1 - y0)
    result = layer.transform_scale(float(x0), float(y0), float(x1), float(y1))
    _checked_transform(layer, result)
    failures = _apply_planned_effect_transform(img, planned)
    extra = {'scale_x_percent': sx, 'scale_y_percent': sy, 'alpha_added': alpha_added}
    if failures:
        extra['effect_update_failures'] = failures
    return extra


def _transform_layer_move(layer, img, args):
    delta, absolute, center_on = args.get('delta'), args.get('absolute'), args.get('center_on')
    given = [m for m in (delta, absolute, center_on) if m is not None]
    if len(given) == 0:
        raise ValueError(
            'move requires exactly one of delta, absolute, center_on -- each a {x, y} object; '
            'flat fields like delta_x/absolute_x are not accepted'
        )
    if len(given) > 1:
        raise ValueError(
            'move accepts only ONE of delta, absolute, center_on -- not more than one (each a '
            '{x, y} object; flat fields like delta_x/absolute_x are not accepted)'
        )
    ok, ox, oy = layer.get_offsets()
    ox, oy = (ox if ok else 0), (oy if ok else 0)
    w, h = layer.get_width(), layer.get_height()
    if delta is not None:
        nx, ny = ox + float(lib.require(delta, 'x')), oy + float(lib.require(delta, 'y'))
    elif absolute is not None:
        nx, ny = float(lib.require(absolute, 'x')), float(lib.require(absolute, 'y'))
    else:
        nx = float(lib.require(center_on, 'x')) - w / 2.0
        ny = float(lib.require(center_on, 'y')) - h / 2.0
    _validated_move_offset(img, nx, ny)
    alpha_added = _ensure_layer_alpha(layer)
    result = layer.set_offsets(_snap_px(nx), _snap_px(ny))
    _checked_transform(layer, result)
    return {'alpha_added': alpha_added}


def _transform_layer_rotate(layer, img, args):
    degrees = float(lib.require(args, 'degrees'))
    if not math.isfinite(degrees):
        raise ValueError('degrees must be finite')
    _refuse_if_non_right_angle_tracked_effects_on(img, degrees, 'rotate', layer)
    cx, cy = _transform_layer_center(layer)
    matrix = lib.compose_layer_matrix(cx, cy, 100.0, 100.0, degrees, 0.0, 0.0, 0.0, 0.0)
    precision = _transform_layer_precision(img)
    _validate_transform_prediction(img, layer, matrix, precision)
    planned = _snapshot_effect_transform(
        img, 'rotate',
        lambda operation, params, flayer: lib.rotate_effect_params(
            operation, params, degrees, flayer.get_width(), flayer.get_height()
        ),
        layers=_layer_subtree(layer),
    )
    alpha_added = _ensure_layer_alpha(layer)
    Gimp.context_set_transform_resize(Gimp.TransformResize.ADJUST)
    result = layer.transform_rotate(math.radians(degrees), True, 0.0, 0.0)
    _checked_transform(layer, result)
    failures = _apply_planned_effect_transform(img, planned)
    extra = {'degrees': degrees, 'alpha_added': alpha_added}
    if failures:
        extra['effect_update_failures'] = failures
    return extra


def _transform_layer_flip(layer, img, args):
    axis = args.get('axis')
    if axis not in _FLIP_ORIENTATIONS:
        raise ValueError('axis must be one of %s' % sorted(_FLIP_ORIENTATIONS))
    planned = _snapshot_effect_transform(
        img, 'flip',
        lambda operation, params, flayer: lib.flip_effect_params(operation, params, axis),
        layers=_layer_subtree(layer),
    )
    alpha_added = _ensure_layer_alpha(layer)
    result = layer.transform_flip_simple(_FLIP_ORIENTATIONS[axis], True, 0.0)
    _checked_transform(layer, result)
    failures = _apply_planned_effect_transform(img, planned)
    extra = {'axis': axis, 'alpha_added': alpha_added}
    if failures:
        extra['effect_update_failures'] = failures
    return extra


def _transform_layer_skew(layer, img, args):
    skew_h, skew_v = args.get('skew_h_degrees'), args.get('skew_v_degrees')
    if skew_h is None and skew_v is None:
        raise ValueError('skew requires at least one of skew_h_degrees, skew_v_degrees')
    skew_h = float(skew_h) if skew_h is not None else 0.0
    skew_v = float(skew_v) if skew_v is not None else 0.0
    if not (math.isfinite(skew_h) and math.isfinite(skew_v)):
        raise ValueError('skew_h_degrees/skew_v_degrees must be finite')
    _refuse_if_tracked_effects_on(
        img, 'skew', layer, 'a skew cannot keep them locked to the content at any angle'
    )
    cx, cy = _transform_layer_center(layer)
    matrix = lib.compose_layer_matrix(cx, cy, 100.0, 100.0, 0.0, skew_h, skew_v, 0.0, 0.0)
    precision = _transform_layer_precision(img)
    _validate_transform_prediction(img, layer, matrix, precision)
    alpha_added = _ensure_layer_alpha(layer)
    Gimp.context_set_transform_resize(Gimp.TransformResize.ADJUST)
    result = layer.transform_matrix(*matrix)
    _checked_transform(layer, result)
    return {'skew_h_degrees': skew_h, 'skew_v_degrees': skew_v, 'alpha_added': alpha_added}


def _transform_layer_free(layer, img, args):
    lo, hi = lib.TRANSFORM_LAYER_MIN_SCALE_PERCENT, lib.TRANSFORM_LAYER_MAX_SCALE_PERCENT
    sx = lib.validate_range('scale_x_percent', args.get('scale_x_percent', 100.0), lo, hi)
    sy = lib.validate_range('scale_y_percent', args.get('scale_y_percent', 100.0), lo, hi)
    degrees = float(args.get('degrees', 0.0))
    off_lo, off_hi = -lib.TRANSFORM_LAYER_MAX_OFFSET_PX, lib.TRANSFORM_LAYER_MAX_OFFSET_PX
    offset_x = lib.validate_range('offset_x', args.get('offset_x', 0.0), off_lo, off_hi)
    offset_y = lib.validate_range('offset_y', args.get('offset_y', 0.0), off_lo, off_hi)
    if not math.isfinite(degrees):
        raise ValueError('degrees must be finite')
    _refuse_if_tracked_effects_on(
        img, 'free', layer, 'a combined free transform cannot keep them locked to the content'
    )
    cx, cy = _transform_layer_center(layer)
    matrix = lib.compose_layer_matrix(cx, cy, sx, sy, degrees, 0.0, 0.0, offset_x, offset_y)
    precision = _transform_layer_precision(img)
    _validate_transform_prediction(img, layer, matrix, precision)
    alpha_added = _ensure_layer_alpha(layer)
    Gimp.context_set_transform_resize(Gimp.TransformResize.ADJUST)
    result = layer.transform_matrix(*matrix)
    _checked_transform(layer, result)
    return {
        'scale_x_percent': sx, 'scale_y_percent': sy, 'degrees': degrees,
        'offset_x': offset_x, 'offset_y': offset_y, 'alpha_added': alpha_added,
    }


TRANSFORM_LAYER_OPS = {
    'fit': _transform_layer_fit,
    'scale': _transform_layer_scale,
    'move': _transform_layer_move,
    'rotate': _transform_layer_rotate,
    'flip': _transform_layer_flip,
    'skew': _transform_layer_skew,
    'free': _transform_layer_free,
}


def op_transform_layer(args):
    img = _image(args)
    top = args.get('op')
    fn = TRANSFORM_LAYER_OPS.get(top)
    if fn is None:
        raise ValueError('op must be one of %s' % sorted(TRANSFORM_LAYER_OPS))
    lib.reject_foreign_transform_fields(top, args)
    layer = _layer(img, args)
    _refuse_if_masked_filters_on(img, top, layer)
    _refuse_if_layer_locked(layer)
    # Interpolation (and, for rotate/skew/free, the ADJUST transform-resize mode) are ambient
    # Context settings the transform methods below read rather than take as arguments -- pushed
    # and popped so this call's choice never leaks into a LATER, unrelated gimp_* call (the same
    # bracket `_fill_new_layer` uses around its own context changes). Each op validates its own
    # arguments, the predicted result, and any tracked effect in scope, and raises BEFORE calling
    # `_ensure_layer_alpha` (own code) or mutating anything, so a rejected call never adds an
    # alpha channel it then goes on to refuse.
    Gimp.context_push()
    try:
        interpolation = _set_transform_layer_interpolation(args)
        Gimp.Selection.none(img)  # see op_open: geometry always applies to the whole layer
        extra = fn(layer, img, args)
    finally:
        Gimp.context_pop()
        _drop_proxies(img.get_id())
    result = {
        'layer_id': layer.get_id(),
        'bounds': _transform_layer_bounds(layer),
        'interpolation': interpolation,
        'text_layer': layer.is_text_layer(),
    }
    result.update(extra)
    return result


def op_select_none(args):
    Gimp.Selection.none(_image(args))
    return {'selection': 'none'}


# ---------- selection: gimp_select / gimp_modify_selection / gimp_layer_mask / masks ------------

_CHANNEL_OPS = {
    'replace': Gimp.ChannelOps.REPLACE, 'add': Gimp.ChannelOps.ADD,
    'subtract': Gimp.ChannelOps.SUBTRACT, 'intersect': Gimp.ChannelOps.INTERSECT,
}


def _selection_to_channel(img, name):
    """Copy the active selection into a (replaced) named channel, clear the selection, and return
    the op result every selection op reports."""
    w, h = img.get_width(), img.get_height()
    rect = Gegl.Rectangle.new(0, 0, w, h)
    data = img.get_selection().get_buffer().get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    ch = _replace_named_channel(img, name, w, h)
    buf = ch.get_buffer()
    buf.set(rect, "Y' u8", data)
    buf.flush()
    ch.update(0, 0, w, h)
    Gimp.Selection.none(img)
    _proxies_take_channel(img, ch)
    selected, fraction = _channel_coverage(ch, w, h)
    return {'channel': name, 'selected_pixels': selected, 'fraction': fraction}


def _with_scratch_channel(img, w, h, fn):
    """Run `fn(scratch_channel)` against a throwaway channel inserted for the duration of the
    call, then remove it regardless of outcome -- including when `fn` itself raises partway
    through (e.g. a bad gradient argument), so a failed select never leaves a stray channel
    behind. Used to stash a selection's pixel data somewhere durable (a GIMP selection is a
    single, unnamed piece of image state -- building a SECOND shape while the first is still
    needed, as combine != 'replace' does, has nowhere else to put it).

    Verified the same defensive way `_assert_layer_attached` checks a new layer: some GIMP calls
    report success having silently done nothing, so insertion is confirmed by walking the image's
    own live channel list rather than trusting the call's return value alone. If that check fails,
    there is nothing to remove (the channel was never actually attached). Restores the image's
    selected layers afterward -- see `_replace_named_channel`'s identical comment for why."""
    original_selection = img.get_selected_layers()
    scratch = Gimp.Channel.new(img, '__select_scratch__', w, h, 50.0, Gegl.Color.new('black'))
    img.insert_channel(scratch, None, 0)
    if not any(ch.get_id() == scratch.get_id() for ch in img.get_channels()):
        raise lib.OpError('gimp_op_failed', 'the scratch channel did not attach to the image')
    img.set_selected_layers(original_selection)
    try:
        return fn(scratch)
    finally:
        img.remove_channel(scratch)
        img.set_selected_layers(original_selection)


def _capture_selection(img, w, h, scratch):
    """Copy the CURRENT active selection's pixels into `scratch`'s own buffer -- a durable
    snapshot the caller can reload as the active selection later, after building a SECOND shape
    (`_shape_selection`'s next call) would otherwise overwrite the first one."""
    data = img.get_selection().get_buffer().get(
        Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    buf = scratch.get_buffer()
    buf.set(Gegl.Rectangle.new(0, 0, w, h), "Y' u8", data)
    buf.flush()
    scratch.update(0, 0, w, h)


def _harden_selection(img):
    """Re-threshold the active selection at 50%: what GIMP's `Selection.sharpen` does, done on the
    mask's own bytes instead. On macOS GIMP 3.2.6 `Selection.sharpen` leaves the selection empty
    (a fully selected pixel reads 0 afterwards), while reading and writing the mask buffer works
    on every platform. Banded, so a very large mask is never held twice in memory."""
    if Gimp.Selection.is_empty(img):
        return
    w, h = img.get_width(), img.get_height()
    source = img.get_selection().get_buffer()

    def _fill(scratch):
        out = scratch.get_buffer()
        for y in range(0, h, lib.HARDEN_BAND_ROWS):
            rect = Gegl.Rectangle.new(0, y, w, min(lib.HARDEN_BAND_ROWS, h - y))
            band = source.get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
            out.set(rect, "Y' u8", lib.harden_mask_bytes(band))
        out.flush()
        scratch.update(0, 0, w, h)
        img.select_item(Gimp.ChannelOps.REPLACE, scratch)

    _with_scratch_channel(img, w, h, _fill)


def _shrink_edge_locked(img, px):
    """`Gimp.Selection.shrink` that does not erode from the canvas edge. GIMP's own shrink treats
    the area outside the canvas as unselected (its PDB call hardcodes edge-lock off), so a
    selection touching the edge lost a strip there. Shrinking is the inverse of growing the
    inverse, and a grow never reaches past the canvas, so shrink = invert, grow, invert."""
    Gimp.Selection.invert(img)
    Gimp.Selection.grow(img, px)
    Gimp.Selection.invert(img)


def _color_arg(img, drawable, args, sample_merged):
    """The target color for mode=color_range: an explicit `color` hex, or the color AT a sample
    point (x, y), always in document pixels. `Gimp.Image.pick_color` takes document coordinates
    regardless of `sample_merged` and itself reports failure -- rather than a wrong or default
    pixel -- for a point outside the image, or (when not sampling the composite) outside the one
    given drawable's own bounds (verified live, GIMP 3.2.6: an out-of-bounds point returns
    `(False, None)`, never raises and never silently samples the wrong pixel)."""
    color = args.get('color')
    if color is not None:
        return Gegl.Color.new(lib.validate_hex_color('color', color))
    if args.get('x') is None or args.get('y') is None:
        raise ValueError('color_range needs `color` (e.g. "#c0392b") or a sample point x, y')
    x, y = float(args['x']), float(args['y'])
    success, picked = img.pick_color([drawable], x, y, sample_merged, False, 0.0)
    if not success or picked is None:
        where = 'the image' if sample_merged else 'layer %r' % drawable.get_name()
        raise ValueError('sample point (%g, %g) is outside %s' % (x, y, where))
    return picked


def _layer_local_point(drawable, x, y):
    """Convert a DOCUMENT-space point to coordinates local to `drawable`, refusing one outside its
    bounds. `Gimp.Image.select_contiguous_color` (unlike `pick_color`) takes LOCAL coordinates when
    sampling one drawable rather than the composite -- verified live, GIMP 3.2.6: an unconverted
    document-space point on an offset layer selected the wrong region of that layer entirely
    (or nothing, if the document point happened to fall outside the layer's own pixel extent)."""
    _ok, ox, oy = drawable.get_offsets()
    lx, ly = x - ox, y - oy
    lw, lh = drawable.get_width(), drawable.get_height()
    if not (0 <= lx < lw and 0 <= ly < lh):
        raise ValueError(
            'sample point (%g, %g) is outside layer %r (%dx%d at offset %d,%d)'
            % (x, y, drawable.get_name(), lw, lh, ox, oy)
        )
    return lx, ly


# A DoS floor on mode=polygon's point count -- the same reasoning as the resize/document pixel
# caps elsewhere in this file.
MAX_POLYGON_POINTS = 10_000


def _polygon_segments(points):
    """Validate `points` (mode=polygon's own argument) and flatten it into GIMP's flat
    [x1, y1, x2, y2, ...] segment list. Every point must be an [x, y] pair of finite numbers -- a
    malformed one (not a pair, a non-numeric value, NaN/Infinity) is refused here rather than
    reaching `Gimp.Image.select_polygon` as garbage or silently coercing to 0."""
    if not isinstance(points, list) or len(points) < 3:
        raise ValueError('points must be a list of at least 3 [x, y] pairs')
    if len(points) > MAX_POLYGON_POINTS:
        raise ValueError('points must be at most %d pairs' % MAX_POLYGON_POINTS)
    segs = []
    for i, p in enumerate(points):
        if not isinstance(p, (list, tuple)) or len(p) != 2:
            raise ValueError('points[%d] must be an [x, y] pair' % i)
        x, y = p
        if (
            not isinstance(x, (int, float)) or not isinstance(y, (int, float))
            or not (math.isfinite(x) and math.isfinite(y))
        ):
            raise ValueError('points[%d] must be finite numbers' % i)
        segs.extend([float(x), float(y)])
    return segs


def _shape_selection(img, mode, args, w, h):
    """Build `mode`'s shape as the ACTIVE SELECTION, in ISOLATION (every branch uses
    `Gimp.ChannelOps.REPLACE` against whatever was selected before, which is irrelevant -- the
    caller always starts from a cleared selection). `op_select` applies `invert`/`feather_px` to
    this shape ALONE, immediately after, before it is ever combined with an existing channel --
    see `op_select`'s own docstring for why that order matters."""
    REPLACE = Gimp.ChannelOps.REPLACE
    sample_merged = lib.optional_bool(args, 'sample_merged', True)
    Gimp.context_push()
    try:
        Gimp.context_set_feather(False)
        Gimp.context_set_antialias(True)
        threshold = lib.validate_range('threshold', args.get('threshold', 15), 0, 255)
        Gimp.context_set_sample_threshold(threshold / 255.0)
        Gimp.context_set_sample_merged(sample_merged)
        Gimp.context_set_sample_criterion(Gimp.SelectCriterion.COMPOSITE)
        # Set explicitly rather than inherited from whatever the session's own ambient context
        # happens to already hold (a GUI action, or an earlier call, could have left either at a
        # non-default value): sample_transparent False matches color_range/magic_wand's own
        # "colour" framing -- a fully transparent pixel has no colour to match, so it is excluded
        # from both the sampled target and the contiguous region, the same as GIMP's own tool
        # defaults. diagonal_neighbors False keeps magic_wand's contiguous region 4-connected
        # (up/down/left/right only), also GIMP's own tool default.
        Gimp.context_set_sample_transparent(False)
        Gimp.context_set_diagonal_neighbors(False)
        if mode == 'all':
            img.select_rectangle(REPLACE, 0, 0, w, h)
        elif mode in ('rectangle', 'ellipse'):
            x, y = float(lib.require(args, 'x')), float(lib.require(args, 'y'))
            ww, hh = float(lib.require(args, 'width')), float(lib.require(args, 'height'))
            (img.select_rectangle if mode == 'rectangle' else img.select_ellipse)(REPLACE, x, y, ww, hh)
        elif mode == 'polygon':
            segs = _polygon_segments(lib.require(args, 'points'))
            img.select_polygon(REPLACE, segs)
        elif mode == 'color_range':
            drawable = _layer(img, args)
            img.select_color(REPLACE, drawable, _color_arg(img, drawable, args, sample_merged))
        elif mode == 'magic_wand':
            drawable = _layer(img, args)
            x, y = float(lib.require(args, 'x')), float(lib.require(args, 'y'))
            if sample_merged:
                # select_contiguous_color takes DOCUMENT coordinates when sampling the composite
                # (verified live) -- bounds-checked against the image itself, since GIMP silently
                # selects nothing for an out-of-image point rather than refusing it.
                if not (0 <= x < w and 0 <= y < h):
                    raise ValueError('sample point (%g, %g) is outside the %dx%d image' % (x, y, w, h))
                img.select_contiguous_color(REPLACE, drawable, x, y)
            else:
                # ...but LOCAL coordinates when sampling one drawable (verified live) -- see
                # _layer_local_point's own comment.
                lx, ly = _layer_local_point(drawable, x, y)
                img.select_contiguous_color(REPLACE, drawable, lx, ly)
        elif mode == 'alpha':
            img.select_item(REPLACE, _layer(img, args))
        elif mode == 'channel':
            src = _require_channel(img, lib.require(args, 'source'))
            img.select_item(REPLACE, src)
        else:
            raise ValueError('unknown mode %r' % mode)
    finally:
        Gimp.context_pop()


def op_select(args):
    """Every mode builds its shape ALONE first (`_shape_selection`, or a gradient painted directly
    into a scratch channel) -- `invert`/`feather_px` apply to that shape by itself, matching how a
    feathered marquee combines in a raster editor: draw the new region, feather IT, then union/
    subtract/intersect with whatever was already selected. Combining the raw (un-invert/feathered)
    shape first would let those two options reach into the EXISTING channel's content instead,
    which is not what either name promises."""
    img = _image(args)
    mode = lib.require(args, 'mode')
    name = args.get('name', 'Selection')
    combine = args.get('combine', 'replace')
    if combine not in _CHANNEL_OPS:
        raise ValueError('combine must be one of %s' % sorted(_CHANNEL_OPS))
    _refuse_mask_in_use(img, name)
    existing = _find_channel(img, name)
    if combine != 'replace' and existing is None:
        raise ValueError('combine=%s needs an existing channel named %r' % (combine, name))
    invert = bool(args.get('invert', False))
    feather_px = lib.validate_feather_px(args.get('feather_px', 0))
    if feather_px > 0 and mode in ('gradient_linear', 'gradient_radial'):
        raise ValueError(
            'feather_px has no effect on a gradient (already a continuous ramp) -- omit it for '
            'mode=%s rather than pass a value that would silently do nothing' % mode
        )
    w, h = img.get_width(), img.get_height()

    try:
        Gimp.Selection.none(img)
        if mode in ('gradient_linear', 'gradient_radial'):
            def _paint(scratch):
                _paint_gradient_mask(scratch, mode, invert, args, w, h)
                img.select_item(Gimp.ChannelOps.REPLACE, scratch)
            _with_scratch_channel(img, w, h, _paint)
            # invert is already applied above, as a color swap done while painting.
        else:
            _shape_selection(img, mode, args, w, h)
            if invert:
                Gimp.Selection.invert(img)
            if feather_px > 0:
                Gimp.Selection.feather(img, feather_px)

        # The active selection is now the new shape ALONE, already invert/feathered -- never yet
        # combined with whatever `name` previously held.
        if combine == 'replace':
            return _selection_to_channel(img, name)

        def _combine(scratch):
            _capture_selection(img, w, h, scratch)
            img.select_item(Gimp.ChannelOps.REPLACE, existing)
            img.select_item(_CHANNEL_OPS[combine], scratch)
        _with_scratch_channel(img, w, h, _combine)
        return _selection_to_channel(img, name)
    finally:
        Gimp.Selection.none(img)


def _delete_channel(img, name, args):
    for field in ('output', 'px'):
        if args.get(field) is not None:
            raise ValueError('%s does not apply to delete' % field)
    if _mask_name_in_use(img, name):
        raise ValueError(
            'cannot delete %r: an existing filter uses it as its mask; delete that filter first'
            % name
        )
    ch = _require_channel(img, name)
    # Like insert_channel, removing a channel can change the selected layers.
    original_selection = img.get_selected_layers()
    channel_id = ch.get_id()
    try:
        img.remove_channel(ch)
        img.set_selected_layers(original_selection)
        if any(c.get_id() == channel_id for c in img.get_channels()):
            raise lib.OpError('gimp_op_failed', 'GIMP did not delete this channel')
    finally:
        _drop_proxies(img.get_id())
    return {'channel': name, 'deleted': True}


def op_modify_mask(args):
    img = _image(args)
    name = lib.require(args, 'channel')
    how = lib.require(args, 'op')
    if how == 'delete':
        return _delete_channel(img, name, args)
    out = args.get('output') or name
    _refuse_mask_in_use(img, out)
    ch = _require_channel(img, name)
    if how == 'refine_edge':
        px = lib.validate_positive_px('px', lib.require(args, 'px'))
        return _refine_edge(img, ch, out, px)
    try:
        img.select_item(Gimp.ChannelOps.REPLACE, ch)
        if how in ('expand', 'contract', 'border'):
            # Capped well below feather's own range -- these are morphological ops whose cost
            # scales with the radius AND the document's own megapixel count (see
            # `effective_morphology_px`'s own comment for the live measurements behind this).
            morphology_cap = lib.effective_morphology_px(img.get_width(), img.get_height())
            px = lib.validate_positive_px('px', lib.require(args, 'px'), max_px=morphology_cap)
            if how == 'expand':
                Gimp.Selection.grow(img, px)
            elif how == 'contract':
                _shrink_edge_locked(img, px)
            else:
                Gimp.Selection.border(img, px)
        elif how == 'feather':
            px = lib.validate_positive_px('px', lib.require(args, 'px'))
            Gimp.Selection.feather(img, px)
        elif how == 'invert':
            Gimp.Selection.invert(img)
        elif how == 'harden':
            _harden_selection(img)
        elif how == 'smooth':
            # Round off jaggies: feather, then re-threshold at 50%. `px` is optional here (unlike
            # the four ops above) -- a plain smoothing pass with no caller-chosen radius is still
            # meaningful, so it floors at 1.0 rather than requiring one.
            px = lib.validate_range('px', args.get('px', 0), 0, lib.MAX_FEATHER_PX)
            Gimp.Selection.feather(img, max(px, 1.0))
            _harden_selection(img)
        else:
            raise ValueError('unknown op %r' % how)
        return _selection_to_channel(img, out)
    finally:
        Gimp.Selection.none(img)


def _refine_edge(img, ch, out, px):
    """The selection in `ch` with its edge redrawn along hair or fur (see `_hair_edge`), saved as
    `out`. Worked out in a scratch channel: when GIMP redraws nothing this raises, and `ch` and a
    channel that `out` already names are as they were."""
    w, h = img.get_width(), img.get_height()

    def _redraw(scratch):
        rect = Gegl.Rectangle.new(0, 0, w, h)
        buf = scratch.get_buffer()
        data = ch.get_buffer().get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
        buf.set(rect, "Y' u8", data)
        buf.flush()
        scratch.update(0, 0, w, h)
        drawn, failed = _hair_edge(img, scratch, px)
        if not drawn:
            raise lib.OpError('gimp_op_failed', lib.refine_edge_refusal(px, failed))
        img.select_item(Gimp.ChannelOps.REPLACE, scratch)
        return _selection_to_channel(img, out)

    try:
        return _with_scratch_channel(img, w, h, _redraw)
    finally:
        Gimp.Selection.none(img)


def _fill_selected(ch, level):
    """Paint `level` (0..1, as a mask stores it) into the selected part of a channel."""
    Gimp.context_push()
    try:
        color = Gegl.Color.new('black')
        color.set_rgba_with_space(level, level, level, 1.0, None)
        Gimp.context_set_foreground(color)
        Gimp.context_set_opacity(100.0)
        Gimp.context_set_paint_mode(Gimp.LayerMode.NORMAL)
        ch.edit_fill(Gimp.FillType.FOREGROUND)
    finally:
        Gimp.context_pop()


def _scaled_mask(work, ch, data, size, w, h):
    """The mask `data` of `size`, brought to w x h: through `ch` and GIMP's own scaling of `work`, a
    copy that loses its layers here."""
    buf = ch.get_buffer()
    buf.set(Gegl.Rectangle.new(0, 0, *size), "Y' u8", data)
    buf.flush()
    ch.update(0, 0, *size)
    name = ch.get_name()
    Gimp.Selection.none(work)
    for layer in work.get_layers():
        work.remove_layer(layer)
    Gimp.context_push()
    try:
        Gimp.context_set_interpolation(Gimp.InterpolationType.CUBIC)
        work.scale(w, h)
    finally:
        Gimp.context_pop()
    big = _require_channel(work, name).get_buffer()
    return big.get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)


def _hair_edge(img, ch, px):
    """Redraw the edge of what channel `ch` selects along the hair or fur there, in the channel
    itself. Returns whether that was done, and what kind of failure stopped it if one did. The
    caller refreshes the proxies.

    `px` is how far strands reach on either side of the edge it has. That band is what GIMP's own
    foreground extraction (the matting behind Foreground Select) decides, from the colors of what is
    surely in and surely out. It reads the photo without its live filters, and only around the
    selection. A band that comes out empty, or a matting GIMP cannot do on this image, leaves the
    channel as it was: a smooth outline is still a good selection. Only a copy that leaves a filter
    of the document hidden raises, as that has to be said."""
    name = ch.get_name()
    w, h = img.get_width(), img.get_height()
    try:
        img.select_item(Gimp.ChannelOps.REPLACE, ch)
        _ok, some, x1, y1, x2, y2 = Gimp.Selection.bounds(img)
    finally:
        Gimp.Selection.none(img)
    if not some:
        return False, None
    # Room for what is surely out, beyond the band.
    x, y, rw, rh = lib.padded_box(x1, y1, x2 - x1, y2 - y1, 3 * px, w, h)
    try:
        work = _filter_free_copy(img)
    except lib.OpError:
        raise
    except Exception as e:
        return False, type(e).__name__
    try:
        work.undo_disable()
        work.crop(rw, rh, x, y)
        if work.get_base_type() == Gimp.ImageBaseType.INDEXED:
            work.convert_rgb()
        layer = work.flatten()
        # Growing and matting cost by the pixel, so a large area is matted smaller.
        size = lib.matting_size(rw, rh)
        if size != (rw, rh):
            px = max(1, round(px * size[0] / rw))
            Gimp.context_push()
            try:
                Gimp.context_set_interpolation(Gimp.InterpolationType.CUBIC)
                work.scale(*size)
            finally:
                Gimp.context_pop()
            layer = work.get_layers()[0]
        px = min(px, lib.effective_morphology_px(*size))
        cut = _require_channel(work, name)

        def _extract(band):
            work.select_item(Gimp.ChannelOps.REPLACE, cut)
            _shrink_edge_locked(work, px)
            if Gimp.Selection.is_empty(work):
                return None
            work.select_item(Gimp.ChannelOps.REPLACE, cut)
            Gimp.Selection.grow(work, px)
            _fill_selected(band, 0.5)
            work.select_item(Gimp.ChannelOps.REPLACE, cut)
            _shrink_edge_locked(work, px)
            _fill_selected(band, 1.0)
            Gimp.Selection.none(work)
            if not layer.foreground_extract(Gimp.ForegroundExtractMode.MATTING, band):
                return None
            if Gimp.Selection.is_empty(work):
                return None
            # The matting decides pixel by pixel, which leaves grain: soften it by a pixel.
            Gimp.Selection.feather(work, 1.0)
            rect = Gegl.Rectangle.new(0, 0, *size)
            data = work.get_selection().get_buffer().get(rect, 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
            return data.translate(lib.HAIR_CURVE)

        data = _with_scratch_channel(work, *size, _extract)
        if data is not None and size != (rw, rh):
            data = _scaled_mask(work, cut, data, size, rw, rh)
    except Exception as e:
        return False, type(e).__name__
    finally:
        work.delete()
    if data is None:
        return False, None
    buf = ch.get_buffer()
    buf.set(Gegl.Rectangle.new(x, y, rw, rh), "Y' u8", data)
    buf.flush()
    ch.update(0, 0, w, h)
    return True, None


def _copy_channel_to_mask(ch, mask, layer):
    """Copy a canvas-sized channel into a layer's attached mask, value for value: the mask covers
    the layer, so the channel is read at the layer's own offsets (outside the canvas reads as
    unselected). The same format on both sides keeps the values unchanged at any precision."""
    _ok, ox, oy = layer.get_offsets()
    w, h = layer.get_width(), layer.get_height()
    data = ch.get_buffer().get(Gegl.Rectangle.new(ox, oy, w, h), 1.0, 'Y float', Gegl.AbyssPolicy.NONE)
    buf = mask.get_buffer()
    buf.set(Gegl.Rectangle.new(0, 0, w, h), 'Y float', data)
    buf.flush()
    mask.update(0, 0, w, h)


_LAYER_MASK_SOURCES = {
    'white': Gimp.AddMaskType.WHITE, 'black': Gimp.AddMaskType.BLACK,
    'alpha': Gimp.AddMaskType.ALPHA, 'grayscale': Gimp.AddMaskType.COPY,
}


def op_layer_mask(args):
    img = _image(args)
    layer = _layer(img, args)
    how = lib.require(args, 'op')
    mask = layer.get_mask()
    if how == 'create':
        source = args.get('source', 'channel')
        # Resolve and validate EVERYTHING (the channel exists, or `source` names a real kind)
        # before touching the layer's EXISTING mask: a typo'd channel name must never destroy a
        # hand-tuned mask already in place. The new mask is built in full -- `create_mask` (a
        # candidate GimpLayerMask object, not yet attached) succeeds independently of whatever
        # mask the layer currently has -- and only once that succeeds is the old one discarded.
        ch = None
        if source == 'channel':
            ch = _require_channel(img, lib.require(args, 'channel'))
            # The channel's values are copied in after the mask is attached: GIMP's own
            # selection-to-mask route re-encodes them, so a 50% channel would show the layer at
            # about 73%.
            new = layer.create_mask(Gimp.AddMaskType.BLACK)
        elif source in _LAYER_MASK_SOURCES:
            new = layer.create_mask(_LAYER_MASK_SOURCES[source])
        else:
            raise ValueError('source must be one of %s' % sorted(['channel'] + list(_LAYER_MASK_SOURCES)))
        if mask is not None:
            layer.remove_mask(Gimp.MaskApplyMode.DISCARD)
        if not layer.add_mask(new):
            # Best-effort: put the old mask back rather than leaving the layer maskless on top of
            # having failed to attach the new one. If this ALSO fails, the layer is left without a
            # mask either way, but the attempt costs nothing.
            if mask is not None:
                layer.add_mask(mask)
            raise lib.OpError(
                'gimp_op_failed', 'GIMP could not attach the new mask to layer %r' % layer.get_name()
            )
        if ch is not None:
            _copy_channel_to_mask(ch, new, layer)
        # `invert` runs AFTER add_mask -- verified live that inverting the mask object before it is
        # attached to the layer has no visible effect (the invert is silently lost).
        if lib.optional_bool(args, 'invert', False):
            new.invert(False)
    elif mask is None:
        raise ValueError('layer %r has no mask' % layer.get_name())
    elif how == 'delete':
        layer.remove_mask(Gimp.MaskApplyMode.DISCARD)
    elif how == 'apply':
        layer.remove_mask(Gimp.MaskApplyMode.APPLY)
    elif how == 'invert':
        mask.invert(False)
    else:
        raise ValueError('unknown op %r' % how)
    _drop_proxies(img.get_id())
    return {'layer': layer.get_name(), 'layer_id': layer.get_id(), 'op': how,
            'has_mask': layer.get_mask() is not None}


def op_paint_color(args):
    """Paint a solid `color` into an existing layer's own pixels: the part inside `mask` (a
    channel, the verbs' selection), or the whole layer when there is none. The image's own
    selection is put back afterwards."""
    img = _image(args)
    layer = _layer(img, args)
    if layer.is_group():
        raise ValueError('cannot paint a group layer -- name a layer inside it')
    if layer.is_text_layer():
        raise ValueError('cannot paint a text layer -- its color is a text setting')
    rgb = lib.parse_hex_color('color', args.get('color'))
    mask = _require_channel(img, args['mask']) if args.get('mask') else None
    try:
        with _PreservedSelection(img):
            if mask is not None:
                img.select_item(Gimp.ChannelOps.REPLACE, mask)
            else:
                Gimp.Selection.none(img)
            Gimp.context_push()
            try:
                Gimp.context_set_foreground(_fill_color(rgb))
                Gimp.context_set_opacity(100.0)
                Gimp.context_set_paint_mode(Gimp.LayerMode.NORMAL)
                ok = layer.edit_fill(Gimp.FillType.FOREGROUND)
            finally:
                Gimp.context_pop()
            if not ok:
                raise lib.OpError('gimp_op_failed', 'GIMP could not paint the layer')
    finally:
        _drop_proxies(img.get_id())
    return {
        'layer_id': layer.get_id(),
        'layer_name': layer.get_name(),
        'op': 'paint',
        'masked': mask is not None,
    }


def _fill_color(rgb, alpha=1.0):
    return Gegl.Color.new('#%02x%02x%02x%02x' % (rgb[0], rgb[1], rgb[2], int(round(alpha * 255))))


def _build_fill_gradient(stops):
    """A temporary custom gradient through `stops`: one linear segment between each pair of
    neighbors of `lib.gradient_ramp`. The caller deletes it (`Gimp.Gradient` is a resource that
    would otherwise outlive the call)."""
    ramp = lib.gradient_ramp(stops)
    count = len(ramp) - 1
    gradient = Gimp.Gradient.new('editmamei-fill-tmp')
    try:
        # GIMP clamps a segment's new right edge between its own middle and the next segment's
        # middle, so edges cannot be placed after a uniform split (a stop at 0.1 would land on
        # the first middle). Instead, grow one segment at a time: split the last segment, park
        # the two halves' middles at their outer edges, then set the edge, which can now go
        # anywhere in [previous stop, 1]. Equal offsets give a zero-width segment, a hard edge.
        for i in range(count - 1):
            gradient.segment_range_split_midpoint(i, i)
            gradient.segment_set_middle_pos(i, gradient.segment_get_left_pos(i)[-1])
            gradient.segment_set_middle_pos(i + 1, gradient.segment_get_right_pos(i + 1)[-1])
            gradient.segment_set_right_pos(i, ramp[i + 1][0])
        for i in range(count):
            (_lo, lrgb, la), (_hi, rrgb, ra) = ramp[i], ramp[i + 1]
            gradient.segment_set_left_color(i, _fill_color(lrgb, la))
            gradient.segment_set_right_color(i, _fill_color(rrgb, ra))
        gradient.segment_range_set_blending_function(0, count - 1, Gimp.GradientSegmentType.LINEAR)
        gradient.segment_range_set_coloring_type(0, count - 1, Gimp.GradientSegmentColor.RGB)
        # Segment midpoints (the blend's bias) are re-centered last: moving an edge leaves them where they were.
        for i in range(count):
            lo, hi = gradient.segment_get_left_pos(i)[-1], gradient.segment_get_right_pos(i)[-1]
            gradient.segment_set_middle_pos(i, (lo + hi) / 2.0)
    except Exception:
        gradient.delete()
        raise
    return gradient


def op_fill(args):
    """Add a new canvas-sized layer filled with a solid color or a linear/radial gradient.

    The layer goes directly above the target layer (`layer` / `layer_id`, else the selected one),
    inside its group. A gradient is rendered by GIMP's own gradient engine through a temporary
    custom gradient (one linear RGB segment per pair of stops, interpolated in perceptual sRGB
    -- see the context set-up below) that is deleted again; the gradient context is pushed and
    popped. The selection is saved, cleared while painting (it would clip the fill) and restored.
    `mask` names a channel that becomes the new layer's layer mask (white where selected).
    op 'paint' instead paints the color into the target layer's own pixels (op_paint_color)."""
    if args.get('op') == 'paint':
        return op_paint_color(args)
    img = _image(args)
    if img.get_base_type() == Gimp.ImageBaseType.INDEXED:
        raise ValueError('cannot fill on an indexed image: convert it to RGB first (gimp_convert_image_mode)')
    layer_type = _layer_type_for(img, 'gimp_fill')
    # The new layer is canvas-sized: held to the same precision-aware cap as a new document.
    width, height = lib.validate_document_dims(img.get_width(), img.get_height(), _transform_layer_precision(img))
    opts = lib.validate_fill_args(args, width, height)
    mask_channel = _require_channel(img, opts['mask']) if opts['mask'] is not None else None
    layers = img.get_layers()
    if layers:
        target = _layer(img, args)
        parent = target.get_parent()
        position = _sibling_index(target, parent)
    else:
        parent, position = None, 0
    name = _unique_layer_name(img, opts['name'])
    layer = Gimp.Layer.new(img, name, width, height, layer_type, 100.0, Gimp.LayerMode.NORMAL)
    gradient = None
    try:
        img.insert_layer(layer, parent, position or 0)
        _assert_layer_attached(img, layer, 'the fill layer')
        with _PreservedSelection(img):
            Gimp.Selection.none(img)
            if opts['op'] == 'solid':
                Gimp.context_push()
                try:
                    Gimp.context_set_foreground(_fill_color(opts['color']))
                    ok = layer.fill(Gimp.FillType.FOREGROUND)
                finally:
                    Gimp.context_pop()
                if not ok:
                    raise lib.OpError('gimp_op_failed', 'GIMP could not fill the new layer')
            else:
                layer.fill(Gimp.FillType.TRANSPARENT)
                gradient = _build_fill_gradient(opts['stops'])
                if opts['op'] == 'linear_gradient':
                    (x1, y1), (x2, y2) = opts['start'], opts['end']
                    gtype = Gimp.GradientType.LINEAR
                else:
                    x1, y1 = opts['center']
                    x2, y2 = x1 + opts['radius'], y1
                    gtype = Gimp.GradientType.RADIAL
                Gimp.context_push()
                try:
                    Gimp.context_set_gradient(gradient)
                    Gimp.context_set_gradient_reverse(False)
                    Gimp.context_set_gradient_repeat_mode(Gimp.RepeatMode.NONE)
                    Gimp.context_set_gradient_blend_color_space(Gimp.GradientBlendColorSpace.RGB_PERCEPTUAL)
                    Gimp.context_set_paint_mode(Gimp.LayerMode.NORMAL)
                    Gimp.context_set_opacity(100.0)
                    layer.edit_gradient_fill(gtype, 0.0, False, 1, 0, False, x1, y1, x2, y2)
                finally:
                    Gimp.context_pop()
            if mask_channel is not None:
                mask = layer.create_mask(Gimp.AddMaskType.BLACK)
                if not layer.add_mask(mask):
                    mask.delete()  # never attached, so nothing else would free it
                    raise lib.OpError('gimp_op_failed', 'GIMP could not attach the mask to the new layer')
                _copy_channel_to_mask(mask_channel, mask, layer)
        layer.set_mode(getattr(Gimp.LayerMode, lib.FILL_MODES[opts['mode']]))
        _blend_like_photoshop(layer)
        layer.set_opacity(opts['opacity'])
    except Exception:
        _discard_layer(img, layer)
        raise
    finally:
        if gradient is not None:
            gradient.delete()
        _drop_proxies(img.get_id())
    return {'layer_id': layer.get_id(), 'layer_name': layer.get_name(), 'op': opts['op'],
            'mode': opts['mode'], 'opacity': opts['opacity'], 'masked': mask_channel is not None}


def _gray_bytes_image(data, w, h):
    """A new GRAY image carrying `data` as its one layer's pixels. Caller deletes it. `tmp` is torn
    down on any failure after its own creation (layer build, insert, or buffer write) -- otherwise
    an exception here would leave the image orphaned in GIMP with no reference left to free it."""
    tmp = Gimp.Image.new(w, h, Gimp.ImageBaseType.GRAY)
    try:
        lay = Gimp.Layer.new(tmp, 'm', w, h, Gimp.ImageType.GRAY_IMAGE, 100.0, Gimp.LayerMode.NORMAL)
        tmp.insert_layer(lay, None, 0)
        buf = lay.get_buffer()
        buf.set(Gegl.Rectangle.new(0, 0, w, h), "Y' u8", data)
        buf.flush()
    except Exception:
        tmp.delete()
        raise
    return tmp, lay


def op_mask_preview(args):
    img = _image(args)
    ch = _require_channel(img, lib.require(args, 'channel'))
    out_path = lib.require(args, 'out_path')
    max_px = lib.validate_max_px(int(args.get('max_px', 1024)))
    w, h = img.get_width(), img.get_height()
    data = ch.get_buffer().get(Gegl.Rectangle.new(0, 0, w, h), 1.0, "Y' u8", Gegl.AbyssPolicy.NONE)
    tmp, lay = _gray_bytes_image(data, w, h)
    try:
        _scale_to_max(tmp, max_px)
        dw, dh = tmp.get_width(), tmp.get_height()
        if args.get('style', 'overlay') == 'mask':
            _export_stripped(tmp, out_path)
            return {'path': out_path, 'width': dw, 'height': dh, 'unmirrored_filters': []}
        small = lay.get_buffer().get(Gegl.Rectangle.new(0, 0, dw, dh), 1.0, "Y' u8",
                                     Gegl.AbyssPolicy.NONE)
    finally:
        tmp.delete()
    dup, unmirrored = _proxy_render(img, max_px)
    try:
        if dup.get_base_type() != Gimp.ImageBaseType.RGB:
            dup.convert_rgb()
        if (dup.get_width(), dup.get_height()) != (dw, dh):
            dup.scale(dw, dh)
        red = Gimp.Layer.new(dup, 'overlay', dw, dh, Gimp.ImageType.RGBA_IMAGE, 50.0,
                             Gimp.LayerMode.NORMAL)
        dup.insert_layer(red, None, 0)
        Gimp.context_push()
        try:
            Gimp.context_set_foreground(Gegl.Color.new('red'))
            red.fill(Gimp.FillType.FOREGROUND)
        finally:
            Gimp.context_pop()
        m = red.create_mask(Gimp.AddMaskType.WHITE)
        red.add_mask(m)
        mb = m.get_buffer()
        # Quick Mask style: red covers what is NOT selected.
        mb.set(Gegl.Rectangle.new(0, 0, dw, dh), "Y' u8", small.translate(bytes(range(255, -1, -1))))
        mb.flush()
        dup.flatten()
        _export_stripped(dup, out_path)
        return {'path': out_path, 'width': dw, 'height': dh, 'unmirrored_filters': unmirrored}
    finally:
        dup.delete()


def op_load_mask(args):
    """A grey mask image (PNG/JPEG, white = selected) -> a named channel. With a layer, the mask
    is taken to cover that layer's own bounds (e.g. a mask computed from `render_layer`).

    Flattened onto an explicit OPAQUE BLACK layer at the bottom of the stack always -- never
    GIMP's own flatten default (the session's current background colour, verified live) -- so a
    source smaller than its own canvas, or carrying alpha, never picks up stray colour for the
    gap/transparent area: a transparent (or uncovered) pixel means "not part of the mask" NOT
    "selected". Every alpha-carrying layer's own composite space is set to RGB_PERCEPTUAL before
    flattening, so the result is value x alpha IN PERCEPTUAL SPACE (verified live: a 50%-alpha
    white pixel over black reads ~128, the plain 255 x 0.5), not a linear-light blend (which would
    read ~186 for the same input) -- a mask is a plain 0-255 coverage value, not a photographed
    light, so the perceptual (byte-arithmetic) reading is the one that matches every other mask
    value this bridge produces.

    `hair_px` says the mask holds hair or fur with strands that reach about that far: its edge is
    then redrawn along them. `hair_edge` in the result says whether it was, and `hair_error` what
    kind of failure left it smooth."""
    img = _image(args)
    name = args.get('name', 'Mask')
    _refuse_mask_in_use(img, name)
    path = lib.require(args, 'path')
    hair_px = args.get('hair_px')
    if hair_px is not None:
        hair_px = lib.validate_positive_px('hair_px', hair_px)
    basename = os.path.basename(path)
    if not os.path.exists(path):
        raise FileNotFoundError('no file named %s to load as a mask' % basename)
    w, h = img.get_width(), img.get_height()
    if args.get('layer') or args.get('layer_id') is not None:
        layer = _layer(img, args)
        _ok, ox, oy = layer.get_offsets()
        tw, th = layer.get_width(), layer.get_height()
    else:
        ox = oy = 0
        tw, th = w, h
    load_error = None
    try:
        src = Gimp.file_load(Gimp.RunMode.NONINTERACTIVE, Gio.File.new_for_path(path))
    except Exception as e:
        src = None
        load_error = str(e)
    if src is None:
        detail = _path_free_detail(load_error)
        raise lib.OpError('gimp_op_failed', 'could not load %s as a mask%s' % (basename, detail))
    try:
        lib.validate_loaded_mask_dims(src.get_width(), src.get_height())
        if src.get_base_type() != Gimp.ImageBaseType.GRAY:
            src.convert_grayscale()
        for src_layer in src.get_layers():
            if src_layer.has_alpha():
                src_layer.set_composite_space(Gimp.LayerColorSpace.RGB_PERCEPTUAL)
        bg = Gimp.Layer.new(src, 'mask-bg', src.get_width(), src.get_height(),
                            Gimp.ImageType.GRAY_IMAGE, 100.0, Gimp.LayerMode.NORMAL)
        src.insert_layer(bg, None, len(src.get_layers()))
        Gimp.context_push()
        try:
            Gimp.context_set_foreground(Gegl.Color.new('black'))
            bg.fill(Gimp.FillType.FOREGROUND)
        finally:
            Gimp.context_pop()
        # Flattened at the mask's own size, then scaled as one layer: scaling first cost a full-size
        # scale of both layers plus a full-size flatten (~4.5 s for a 2048 px mask onto 12 MP, one core).
        flat = src.flatten()
        if (src.get_width(), src.get_height()) != (tw, th):
            src.scale(tw, th)
            flat = src.get_layers()[0]
        data = flat.get_buffer().get(Gegl.Rectangle.new(0, 0, tw, th), 1.0, "Y' u8",
                                     Gegl.AbyssPolicy.NONE)
    finally:
        src.delete()
    ch = _replace_named_channel(img, name, w, h)
    x0, y0, x1, y1 = lib.compute_mask_paste_rect(ox, oy, tw, th, w, h)
    if x1 > x0 and y1 > y0:
        if (ox, oy, tw, th) == (0, 0, w, h):
            sub = data
        else:
            sub = b''.join(data[(y - oy) * tw + (x0 - ox):(y - oy) * tw + (x1 - ox)]
                           for y in range(y0, y1))
        buf = ch.get_buffer()
        buf.set(Gegl.Rectangle.new(x0, y0, x1 - x0, y1 - y0), "Y' u8", sub)
        buf.flush()
        ch.update(0, 0, w, h)
    Gimp.Selection.none(img)
    hair = {}
    if hair_px is not None:
        try:
            drawn, failed = _hair_edge(img, ch, hair_px)
        except Exception:
            img.remove_channel(ch)
            raise
        hair = {'hair_edge': drawn, **({'hair_error': failed} if failed else {})}
    _proxies_take_channel(img, ch)
    selected, fraction = _channel_coverage(ch, w, h)
    return {'channel': name, 'selected_pixels': selected, 'fraction': fraction, **hair}


def op_render_layer(args):
    """One layer's own pixels (not the composite), downscaled, to out_path -- the input for a mask
    that should follow that layer. Returns the layer's bounds in document pixels.

    Rendered as if the layer were fully VISIBLE, at 100% opacity, in Normal mode -- set on the
    duplicated layer before flatten, so a hidden, partially-transparent, or blend-mode layer still
    renders its own pixels plainly rather than the (possibly empty or blended-dark) result its
    current display settings would otherwise produce. The layer's own mask and any live filters
    are still included, exactly as they would render in the document. Any remaining transparency
    (the layer's own alpha, not just visibility/opacity/mode) is flattened onto an explicit OPAQUE
    WHITE background -- not whatever the session's own ambient context background happens to be --
    since the output feeds a subject/object detector that expects an ordinary opaque photo.

    `filters: false` leaves the layer's live filters out (see `op_preview`)."""
    img = _image(args)
    layer = _layer(img, args)
    out_path = lib.require(args, 'out_path')
    max_px = lib.validate_max_px(int(args.get('max_px', 2048)))
    lw, lh = layer.get_width(), layer.get_height()
    _ok, ox, oy = layer.get_offsets()
    tmp = Gimp.Image.new(lw, lh, Gimp.ImageBaseType.RGB)
    try:
        nl = Gimp.Layer.new_from_drawable(layer, tmp)
        tmp.insert_layer(nl, None, 0)
        if args.get('filters', True) is False:
            copied = nl.get_filters()
            for f in copied:
                f.set_visible(False)  # deleting a shown filter renders it first
            for f in copied:
                f.delete()
        nl.set_offsets(0, 0)
        nl.set_visible(True)
        nl.set_opacity(100.0)
        nl.set_mode(Gimp.LayerMode.NORMAL)
        bg = Gimp.Layer.new(tmp, 'render-bg', lw, lh, Gimp.ImageType.RGB_IMAGE, 100.0,
                            Gimp.LayerMode.NORMAL)
        tmp.insert_layer(bg, None, 1)
        Gimp.context_push()
        try:
            Gimp.context_set_foreground(Gegl.Color.new('white'))
            bg.fill(Gimp.FillType.FOREGROUND)
        finally:
            Gimp.context_pop()
        _scale_to_max(tmp, max_px)
        tmp.flatten()
        _export_stripped(tmp, out_path)
        return {'path': out_path, 'width': tmp.get_width(), 'height': tmp.get_height(),
                'layer_id': layer.get_id(), 'bounds': {'x': ox, 'y': oy, 'width': lw, 'height': lh}}
    finally:
        tmp.delete()


def _cut_box(img, args, key):
    """`args[key]`, [x, y, width, height] in whole pixels, inside `img`."""
    x, y, w, h = [int(v) for v in lib.require(args, key)]
    if w < 1 or h < 1 or x < 0 or y < 0 or x + w > img.get_width() or y + h > img.get_height():
        raise ValueError('%s must lie inside the %dx%d image' % (key, img.get_width(), img.get_height()))
    return x, y, w, h


def op_cut_out(args):
    """The steps that carry a selected thing from one image into another as a masked layer.

    copy: `image` as it looks, merged into a new image of its own, so selecting in it leaves the
    person's image alone. measure: the image's size and the box around what `channel` selects,
    or around the part of that inside `keep`.
    place: the `keep` box of `from_image`, scaled to the `to` box of `image` and masked by
    `channel`, as a new layer on top (or in `parent_group`). `keep` is wider than what is selected,
    so the mask can be widened later."""
    how = lib.require(args, 'op')
    img = _image(args)
    if how == 'copy':
        copy, _layer_made = _baked_flat(img, keep_alpha=True)
        copy.undo_enable()
        return {'image': copy.get_id(), 'width': copy.get_width(), 'height': copy.get_height()}
    if how == 'measure':
        non_empty = False
        if args.get('channel') is not None:
            img.select_item(Gimp.ChannelOps.REPLACE, _require_channel(img, args['channel']))
            if args.get('keep') is not None:
                img.select_rectangle(Gimp.ChannelOps.INTERSECT, *_cut_box(img, args, 'keep'))
            _ok, non_empty, x1, y1, x2, y2 = Gimp.Selection.bounds(img)
            Gimp.Selection.none(img)
        return {'width': img.get_width(), 'height': img.get_height(),
                'box': [x1, y1, x2 - x1, y2 - y1] if non_empty else None}
    if how != 'place':
        raise ValueError('unknown op %r' % how)
    src = _image({'image': lib.require(args, 'from_image')})
    channel = _require_channel(src, lib.require(args, 'channel')).get_name()
    keep = _cut_box(src, args, 'keep')
    x, y, width, height = [int(v) for v in lib.require(args, 'to')]
    width, height = lib.validate_resize_dims(width, height)
    _validated_move_offset(img, x, y)
    parent = _resolve_parent_group(img, args)
    name = _unique_layer_name(img, args.get('name') or 'Cut out')
    selected = img.get_selected_layers()
    flat, merged = _baked_flat(src, keep, keep_alpha=True)
    layer = None
    try:
        # The image is scaled, not the layer: its channel follows, so the mask still fits.
        if (width, height) != (flat.get_width(), flat.get_height()):
            flat.scale(width, height)
        layer = Gimp.Layer.new_from_drawable(merged, img)
        layer.set_name(name)
        img.insert_layer(layer, parent, 0)
        _assert_layer_attached(img, layer, 'the cut-out')
        layer.set_offsets(x, y)
        layer.set_visible(True)
        layer.set_opacity(100.0)
        layer.set_mode(Gimp.LayerMode.NORMAL)
        _blend_like_photoshop(layer)
        mask = layer.create_mask(Gimp.AddMaskType.BLACK)
        if not layer.add_mask(mask):
            raise lib.OpError('gimp_op_failed', 'GIMP could not attach the mask to the cut-out')
        box = Gegl.Rectangle.new(0, 0, width, height)
        data = _require_channel(flat, channel).get_buffer().get(box, 1.0, 'Y float', Gegl.AbyssPolicy.NONE)
        buf = mask.get_buffer()
        buf.set(box, 'Y float', data)
        buf.flush()
        mask.update(0, 0, width, height)
    except Exception:
        img.set_selected_layers(selected)
        if layer is not None:
            _discard_layer(img, layer)
        raise
    finally:
        flat.delete()
        _drop_proxies(img.get_id())
    img.set_selected_layers([layer])
    return {'layer': layer.get_name(), 'layer_id': layer.get_id(), 'x': x, 'y': y,
            'width': layer.get_width(), 'height': layer.get_height()}


def op_close(args):
    img = _image(args)
    _drop_proxies(img.get_id())
    img.delete()
    return {'closed': int(args['image'])}


OPS = {
    'ping': op_ping, 'open': op_open, 'curves': op_curves, 'levels': op_levels,
    'adjust': op_adjust, 'filter': op_filter, 'effect': op_effect, 'describe': op_describe,
    'list_filters': op_list_filters, 'preview': op_preview, 'histogram': op_histogram,
    'compare': op_compare, 'export': op_export, 'close': op_close,
    'crop': op_crop, 'resize': op_resize, 'rotate': op_rotate, 'flip': op_flip,
    'create_mask': op_create_mask, 'describe_operation': op_describe_operation,
    'select_none': op_select_none, 'layer': op_layer, 'bake': op_bake,
    'create_document': op_create_document, 'place_image': op_place_image,
    'cut_out': op_cut_out, 'canvas': op_canvas, 'convert_image_mode': op_convert_image_mode,
    'text': op_text, 'fonts': op_fonts,
    'select': op_select, 'modify_mask': op_modify_mask, 'layer_mask': op_layer_mask,
    'mask_preview': op_mask_preview, 'load_mask': op_load_mask, 'render_layer': op_render_layer,
    'transform_layer': op_transform_layer,
    'match_layer': op_match_layer, 'retouch': op_retouch, 'fill': op_fill, 'render_region': op_render_region,
}


def _dispatch(op, args):
    """The real OPS-table lookup `lib.process_request` calls for each
    request. Raising `lib.OpError('invalid_argument', ...)` for an unknown op
    (rather than a bare KeyError) is what makes process_request's own
    classification report it as invalid_argument, not gimp_op_failed."""
    fn = OPS.get(op)
    if fn is None:
        raise lib.OpError('invalid_argument', 'unknown op %r' % op)
    return fn(args)


def serve(session_dir, poll_s=0.005, parent_check_s=1.0):
    """Handle rpc/req-<id>.json in id order until rpc/shutdown appears, or
    the parent process (EM_GIMP_PARENT_PID, checked about once a second) is
    gone -- a dead driver otherwise leaves this headless GIMP running
    forever with nothing left to ever write rpc/shutdown. (Absent entirely
    for a Flatpak-launched GIMP, whose pid namespace can't see the host
    parent anyway -- see session.ts's env-building for that decision.)"""
    rpc = os.path.join(session_dir, 'rpc')
    with open(os.path.join(rpc, 'ready.tmp'), 'w') as fh:
        fh.write(str(os.getpid()))
    os.replace(os.path.join(rpc, 'ready.tmp'), os.path.join(rpc, 'ready'))

    parent_pid_raw = os.environ.get('EM_GIMP_PARENT_PID')
    parent_pid = int(parent_pid_raw) if parent_pid_raw else None
    last_parent_check = time.time()

    while not os.path.exists(os.path.join(rpc, 'shutdown')):
        now = time.time()
        if parent_pid is not None and now - last_parent_check >= parent_check_s:
            last_parent_check = now
            if not lib.is_process_alive(parent_pid):
                sys.stderr.write('parent process %d is gone; exiting\n' % parent_pid)
                return
        names = lib.list_requests(rpc)
        if not names:
            time.sleep(poll_s)
            continue
        for name in names:
            try:
                lib.process_request(os.path.join(rpc, name), rpc, _dispatch)
            except Exception:
                # process_request is designed to never raise (see its own
                # docstring) -- this is belt-and-suspenders so a bug in that
                # contract takes down one request, not the whole session.
                sys.stderr.write(
                    'process_request raised for %s:\n%s\n' % (name, traceback.format_exc())
                )
