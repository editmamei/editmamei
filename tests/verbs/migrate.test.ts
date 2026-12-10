/**
 * Moving repeat users to the verbs: exact call conversion, workflow mining from session logs,
 * scanning text for old names, and running a saved workflow.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertCall, hsbHex } from '@editmamei/verbs/convert.ts';
import { runMigrate, scanFiles } from '@editmamei/cli/migrate.ts';
import { runSteps } from '@editmamei/verbs/steps.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';

describe('convertCall', () => {
  it('converts the common Photoshop calls exactly', () => {
    expect(convertCall('ps_add_adjustment_layer', { type: 'exposure', exp_exposure: 0.4 })).toEqual(
      {
        verb: 'add_adjustment',
        args: { type: 'exposure', exposure: 0.4 },
        exact: true,
      }
    );
    expect(
      convertCall('ps_select', { mode: 'rectangle', left: 10, top: 20, right: 50, bottom: 60 })
    ).toMatchObject({
      verb: 'select',
      args: { mode: 'rectangle', region: { x: 10, y: 20, width: 40, height: 40 } },
    });
    expect(
      convertCall('ps_select', { mode: 'color_range', red: 255, green: 128, blue: 0 })
    ).toMatchObject({
      args: { mode: 'color_range', color: '#ff8000' },
    });
    expect(
      convertCall('ps_export', {
        format: 'jpeg',
        output_path: 'C:/o/a.jpg',
        quality: 90,
        ppi: 300,
        embed_color_profile: false,
      })
    ).toEqual({
      verb: 'export_photo',
      args: {
        file_path: 'C:/o/a.jpg',
        quality: 90,
        ppi: 300,
        editor_options: { embed_color_profile: false },
      },
      exact: true,
    });
    expect(convertCall('ps_close_document', { id: 12, save: false })).toMatchObject({
      verb: 'close_photo',
      args: { document: 'ps:12', save: false },
    });
  });

  it('maps old field shapes onto the verbs, and generated tools onto theirs', () => {
    expect(convertCall('ps_set_layer', { property: 'locked', locked: true })).toMatchObject({
      verb: 'layer',
      args: { op: 'set', locked: true },
    });
    expect(
      convertCall('ps_set_layer', {
        property: 'blend_mode',
        blend_mode: 'COLORBLEND',
        layer_name: 'L',
      })
    ).toMatchObject({ verb: 'layer', args: { op: 'set', layer: 'L', blend_mode: 'color' } });
    expect(convertCall('ps_select', { mode: 'magic_wand', x: 3, y: 4 })).toMatchObject({
      verb: 'select',
      args: { mode: 'magic_wand', point: [3, 4] },
    });
    expect(
      convertCall('ps_get_preview', { region: { left: 10, top: 20, right: 110, bottom: 70 } })
    ).toMatchObject({
      verb: 'preview',
      args: { region: { x: 10, y: 20, width: 100, height: 50 } },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'color_balance',
        cb_midtones_cyan_red: 10,
        cb_midtones_yellow_blue: -5,
      })
    ).toMatchObject({
      args: { type: 'color_balance', range: 'midtones', cyan_red: 10, yellow_blue: -5 },
    });
    expect(
      convertCall('ps_move_layer_to_position', { position: 'ABOVE', target_layer_name: 'Sky' })
    ).toMatchObject({ args: { op: 'reorder', position: 'above', relative_to: 'Sky' } });
    expect(convertCall('gimp_resize_image', { image: 4, long_edge: 1600 })).toEqual({
      verb: 'resize',
      args: { document: 'gimp:4', long_edge_px: 1600 },
      exact: true,
    });
    expect(
      convertCall('gimp_add_adjustment', {
        image: 2,
        type: 'curves',
        points: [
          [0, 0],
          [255, 255],
        ],
      })
    ).toMatchObject({
      verb: 'add_adjustment',
      args: { document: 'gimp:2', type: 'curves' },
    });
  });

  it("converts Photoshop's black and white with its weights and its tint as a color", () => {
    expect(convertCall('ps_add_adjustment_layer', { type: 'black_and_white' })).toMatchObject({
      exact: true,
      verb: 'add_adjustment',
      args: { type: 'black_and_white' },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'black_and_white',
        bw_reds: 80,
        bw_blues: 10,
        bw_tint: true,
      })
    ).toMatchObject({
      exact: true,
      args: { weights: { reds: 80, blues: 10 }, tint: hsbHex(220, 25) },
    });
    expect(hsbHex(220, 25)).toBe('#bfd4ff');
    expect(hsbHex(0, 100)).toBe('#ff0000');
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'black_and_white',
        bw_tint: false,
        bw_tint_hue: 30,
      })
    ).toMatchObject({ exact: true, args: { type: 'black_and_white' } });
  });

  it('converts photo filter presets, gradient maps and 3D LUTs', () => {
    const c = (a: Record<string, unknown>) => convertCall('ps_add_adjustment_layer', a);
    expect(
      c({ type: 'photo_filter', pf_preset: 'warming_81', pf_color_hex: '#000000' })
    ).toMatchObject({
      exact: true,
      args: { type: 'photo_filter', preset: 'warming_81' },
    });
    expect(c({ type: 'photo_filter' })).toMatchObject({
      exact: true,
      args: { type: 'photo_filter' },
    });
    expect(c({ type: 'photo_filter', pf_preset: 'nope' }).exact).toBe(false);
    expect(c({ type: 'gradient_map' })).toMatchObject({
      exact: true,
      args: { preset: 'black_to_white' },
    });
    expect(
      c({ type: 'gradient_map', gm_preset: 'tint', gm_tint_color_hex: '#5588CC' })
    ).toMatchObject({
      exact: true,
      args: {
        stops: [
          { color: '#000000', at: 0 },
          { color: '#5588cc', at: 50 },
          { color: '#ffffff', at: 100 },
        ],
      },
    });
    expect(
      c({
        type: 'gradient_map',
        gm_stops: [
          { red: 20, green: 40, blue: 120, location: 0 },
          { red: 250, green: 150, blue: 50, location: 100, midpoint: 50 },
        ],
      })
    ).toMatchObject({
      exact: true,
      args: {
        stops: [
          { color: '#142878', at: 0 },
          { color: '#fa9632', at: 100 },
        ],
      },
    });
    // A moved midpoint, reverse and dither have no place in the verb: kept.
    expect(
      c({
        type: 'gradient_map',
        gm_stops: [
          { red: 0, green: 0, blue: 0, location: 0, midpoint: 30 },
          { red: 255, green: 255, blue: 255, location: 100 },
        ],
      }).exact
    ).toBe(false);
    expect(c({ type: 'gradient_map', gm_preset: 'sepia', gm_reverse: true })).toMatchObject({
      exact: true,
      args: { preset: 'sepia', reverse: true },
    });
    expect(
      c({ type: 'color_lookup', cl_lut_name: 'Moonlight.3DL', cl_lut_type: '3dlut' })
    ).toMatchObject({
      exact: true,
      args: { type: 'color_lookup', lut: 'Moonlight.3DL' },
    });
    expect(c({ type: 'color_lookup', cl_lut_name: 'x.icc', cl_lut_type: 'abstract' }).exact).toBe(
      false
    );
  });

  it('keeps a call the verb would do differently, saying why', () => {
    // Old undo counts history states; history undo counts verb calls.
    expect(convertCall('ps_undo', { steps: 2 })).toMatchObject({
      exact: false,
      reason: expect.stringMatching(/history states/),
    });
    expect(convertCall('ps_select_layer', { name: 'Sky' }).exact).toBe(false);
    expect(
      convertCall('gimp_add_adjustment', { image: 2, type: 'brightness_contrast', brightness: 10 })
        .exact
    ).toBe(false);
    expect(convertCall('gimp_layer', { image: 2, op: 'flatten', discard_hidden: 'x' }).exact).toBe(
      false
    );
    expect(convertCall('gimp_layer', { image: 2, op: 'reorder', position: 3 }).exact).toBe(false);
    // Without to_top_level, position 0 is the top of the layer's own group: not the verb's top.
    const own = convertCall('gimp_layer', { image: 2, op: 'reorder', layer: 'L', position: 0 });
    expect(own.exact).toBe(false);
    expect(own).toMatchObject({ reason: expect.stringContaining('position inside') });
    // Outside the verb's range: kept, never handed over as a call the verb refuses.
    expect(convertCall('ps_get_preview', { max_dimension: 4000 })).toMatchObject({
      exact: false,
      reason: expect.stringMatching(/outside/),
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'color_balance',
        cb_shadows_cyan_red: 10,
        cb_highlights_cyan_red: 5,
      }).exact
    ).toBe(false);
    expect(
      convertCall('ps_add_adjustment_layer', { type: 'curves', curves_preset: 'x' }).exact
    ).toBe(false);
    expect(
      convertCall('gimp_add_adjustment', { image: 2, type: 'exposure', mask: 'c' }).exact
    ).toBe(false);
    expect(convertCall('ps_export', { format: 'png', output_path: 'C:/o/a.jpg' }).exact).toBe(
      false
    );
    expect(convertCall('ps_portrait_touchup', { op: 'soften_skin' }).exact).toBe(false);
    expect(convertCall('list_folder', {}).exact).toBe(false);
    // The verb would act otherwise: a resolution past its range, a GIMP layer name, a rotation
    // that keeps the canvas, a canvas offset, or a preview of both views at once.
    expect(convertCall('ps_create_document', { width: 9, height: 9, resolution: 5000 }).exact).toBe(
      false
    );
    expect(convertCall('gimp_create_document', { width: 9, height: 9, name: 'Bg' }).exact).toBe(
      false
    );
    expect(
      convertCall('gimp_transform_canvas', { image: 2, op: 'rotate', degrees: 400 }).exact
    ).toBe(false);
    expect(
      convertCall('gimp_canvas', { image: 2, width: 9, height: 9, offset_x: 2, anchor: 'center' })
        .exact
    ).toBe(false);
    expect(convertCall('ps_get_selection_preview', { image: 'both' }).exact).toBe(false);
    expect(convertCall('gimp_get_selection_preview', { image: 2 }).exact).toBe(false);
  });
});

describe('every exact conversion is a call its verb takes', () => {
  const SAMPLES: [string, Record<string, unknown>][] = [
    ['ps_add_adjustment_layer', { type: 'exposure', exp_exposure: 0.4, name: 'E' }],
    ['ps_add_adjustment_layer', { type: 'vibrance', vib_vibrance: 20 }],
    ['ps_add_adjustment_layer', { type: 'brightness_contrast', brightness: 10, contrast: 5 }],
    ['ps_add_adjustment_layer', { type: 'hue_saturation', saturation: -20 }],
    ['ps_add_adjustment_layer', { type: 'invert' }],
    ['ps_add_adjustment_layer', { type: 'clarity_dehaze', cd_clarity: 30 }],
    ['ps_add_adjustment_layer', { type: 'posterize', pos_levels: 6 }],
    ['ps_add_adjustment_layer', { type: 'threshold', thr_level: 128 }],
    [
      'ps_add_adjustment_layer',
      {
        type: 'photo_filter',
        pf_color_hex: '#ec8a00',
        pf_density: 30,
        pf_preserve_luminosity: true,
      },
    ],
    ['ps_select', { mode: 'all' }],
    ['ps_select', { mode: 'inverse' }],
    ['ps_select', { mode: 'ellipse', left: 0, top: 0, right: 10, bottom: 10, feather_px: 2 }],
    [
      'ps_select',
      {
        mode: 'polygon',
        points: [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
          { x: 5, y: 5 },
        ],
      },
    ],
    ['ps_select', { mode: 'color_range', red: 1, green: 2, blue: 3, fuzziness: 50 }],
    ['ps_select', { mode: 'luminance_range', luminance: 'shadows' }],
    ['ps_select', { mode: 'magic_wand', x: 3, y: 4, tolerance: 20 }],
    ['ps_select_subject', { selection_type: 'add' }],
    ['ps_select_sky', {}],
    ['ps_export', { format: 'png', output_path: 'C:/o/a.png', transparent_background: true }],
    ['ps_save_psd', { output_path: 'C:/o/a.psd' }],
    ['ps_get_preview', { max_dimension: 1024 }],
    ['ps_open_document', { file_path: 'C:/a.jpg', bit_depth: 16 }],
    ['ps_close_document', { id: 3, save: false }],
    ['ps_delete_layer', { name: 'x' }],
    ['ps_create_layer', { name: 'x' }],
    ['ps_duplicate_layer', { new_name: 'x' }],
    ['ps_set_layer', { property: 'opacity', opacity: 50 }],
    ['ps_set_layer', { property: 'visibility', visible: false }],
    ['ps_set_layer', { property: 'name', name: 'New', layer_name: 'Old' }],
    ['ps_move_layer_to_position', { position: 'TOP' }],
    ['ps_merge', { mode: 'visible' }],
    ['ps_inspect', { what: 'layer_tree' }],
    ['ps_inspect', { what: 'selection_info' }],
    ['ps_inspect', { what: 'metadata', sections: ['document'] }],
    ['ps_inspect', { what: 'fonts', filter: 'Hel' }],
    ['ps_document', { op: 'list' }],
    ['gimp_open_document', { file_path: 'C:/a.jpg', precision: '16' }],
    ['gimp_close_document', { image: 2 }],
    ['gimp_add_adjustment', { image: 2, type: 'exposure', exposure: 0.5 }],
    ['gimp_add_adjustment', { image: 2, type: 'hue_saturation', range: 'all', saturation: 10 }],
    ['gimp_add_adjustment', { image: 2, type: 'levels', in_low: 10, in_high: 240 }],
    ['gimp_get_preview', { image: 2, max_px: 1024 }],
    ['gimp_export', { image: 2, file_path: 'C:/o/a.png', keep_alpha: true }],
    ['gimp_save_xcf', { image: 2, file_path: 'C:/o/a.xcf' }],
    ['gimp_checkpoint', { op: 'create', image: 2 }],
    ['gimp_checkpoint', { op: 'restore', image: 2, checkpoint_id: 'c1' }],
    ['gimp_layer', { image: 2, op: 'create', name: 'L', fill: 'white' }],
    ['gimp_layer', { image: 2, op: 'set', layer: 'L', opacity: 40, mode: 'screen' }],
    ['gimp_layer', { image: 2, op: 'reorder', layer: 'L', position: 0, to_top_level: true }],
    ['gimp_layer', { image: 2, op: 'flatten', discard_hidden: true }],
    ['gimp_layer', { image: 2, op: 'create_group', name: 'G' }],
    ['ps_retouch', { method: 'content_aware_fill' }],
    [
      'ps_retouch',
      { method: 'content_aware_fill', color_adaptation: false, apply_to_active_layer: true },
    ],
    ['ps_retouch', { method: 'patch', offset_x: 40, offset_y: 0, patch_structure: 5 }],
    ['ps_retouch', { method: 'content_aware_move', offset_x: -100, offset_y: 20, patch_color: 3 }],
    [
      'gimp_retouch',
      {
        image: 2,
        method: 'heal',
        points: [
          [10, 10],
          [20, 12],
        ],
        source_offset: { dx: 0, dy: -15 },
        brush_size: 16,
      },
    ],
    [
      'gimp_retouch',
      { image: 2, method: 'clone', points: [[10, 10]], source: { x: 40, y: 10 }, hardness: 0.8 },
    ],
    ['gimp_retouch', { image: 2, method: 'spot_heal', spots: [{ x: 50, y: 60, radius: 5 }] }],
    ['ps_detect', {}],
    ['ps_detect', { target: 'faces', face_threshold: 0.6 }],
    ['ps_detect', { target: 'objects', max_objects: 20, annotate: true }],
    ['ps_read_scene', {}],
    ['ps_read_scene', { annotate: true }],
    [
      'ps_relight',
      { lights: [{ left_right: 20, low_high: 70, color_kelvin: 3200 }], preview: true },
    ],
    [
      'ps_relight',
      { lights: [{ intensity: 60, diffusion: 30 }], original_lighting: 50, layer: 'Bg' },
    ],
    ['ps_replace_sky', {}],
    ['ps_replace_sky', { sky: 'list' }],
    ['ps_replace_sky', { sky: 'Sunset Sky 003', harmonization_opacity: 45 }],
    ['ps_replace_sky', { sky_file: 'C:/skies/a.jpg', shift_edge: 10 }],
    ['ps_text', { op: 'set_color', red: 255, green: 255, blue: 255 }],
    ['gimp_text', { image: 2, op: 'set_content', layer: 'Title', text: 'Hello' }],
    ['gimp_text', { image: 2, op: 'set_color', red: 0, green: 0, blue: 0 }],
    ['gimp_text', { image: 2, op: 'set_alignment', alignment: 'CENTER' }],
    ['gimp_text', { image: 2, op: 'set_font', font_name: 'Sans-serif Bold' }],
    [
      'ps_shape',
      {
        type: 'rectangle',
        left: 10,
        top: 20,
        right: 110,
        bottom: 70,
        fill_color: { r: 255, g: 0, b: 0 },
        corner_radius: 8,
      },
    ],
    [
      'ps_shape',
      {
        type: 'ellipse',
        left: 0,
        top: 0,
        right: 50,
        bottom: 50,
        stroke_width: 3,
        stroke_color: { r: 0, g: 0, b: 255 },
      },
    ],
    ['ps_shape', { type: 'line', start_x: 0, start_y: 0, end_x: 100, end_y: 50, weight: 6 }],
    ['ps_path', { op: 'create_from_selection', tolerance: 2 }],
    ['ps_path', { op: 'load_as_selection', name: 'Outline', operation: 'add', feather: 3 }],
    ['ps_path', { op: 'list' }],
    ['ps_path', { op: 'delete', name: 'Outline' }],
    ['ps_guides', { op: 'add', orientation: 'vertical', position: 540 }],
    ['ps_guides', { op: 'layout', columns: 3, rows: 2 }],
    ['ps_guides', { op: 'clear' }],
    [
      'ps_apply_brush_stroke',
      {
        tool: 'brush',
        path: [
          { x: 10, y: 10 },
          { x: 200, y: 80 },
        ],
        brush_size: 12,
        foreground_color: { red: 255, green: 0, blue: 0 },
        opacity_pct: 80,
      },
    ],
    [
      'ps_apply_brush_stroke',
      {
        tool: 'dodge',
        path: [
          { x: 10, y: 10 },
          { x: 200, y: 80 },
        ],
        brush_size: 40,
        apply_to_active_layer: true,
      },
    ],
    ['ps_add_layer_style', { style: 'drop_shadow', distance: 10, size: 20, angle: 120 }],
    ['ps_add_layer_style', { style: 'stroke', color: { r: 255, g: 0, b: 0 }, stroke_size: 4 }],
    ['ps_add_layer_style', { style: 'outer_glow', glow_size: 30, opacity: 70 }],
    ['ps_add_layer_style', { style: 'color_overlay', color: { r: 0, g: 0, b: 255 } }],
    ['ps_convert_to_smart_object', {}],
    ['ps_convert_to_smart_object', { mode: 'new_via_copy' }],
    ['ps_transform_layer', { op: 'move', delta_x: 10, delta_y: -5 }],
    ['ps_transform_layer', { op: 'move', center_on_x: 500, center_on_y: 400 }],
    ['ps_transform_layer', { op: 'scale', scale_percent: 50, center_anchor: false }],
    ['ps_transform_layer', { op: 'rotate', degrees: 15 }],
    ['ps_transform_layer', { op: 'flip', axis: 'horizontal' }],
    ['ps_transform_layer', { op: 'skew', skew_h_degrees: 10 }],
    ['ps_transform_layer', { op: 'free', scale_x_percent: 80, degrees: 10, offset_x: 5 }],
    ['gimp_transform_layer', { image: 2, op: 'free', scale_y_percent: 90, degrees: -5 }],
    ['ps_transform_layer', { op: 'fit', mode: 'fill' }],
    ['gimp_transform_layer', { image: 2, op: 'move', absolute: { x: 0, y: 0 } }],
    ['gimp_transform_layer', { image: 2, layer: 'L', op: 'scale', scale_x_percent: 80 }],
    ['gimp_transform_layer', { image: 2, op: 'rotate', degrees: -90, interpolation: 'cubic' }],
    ['gimp_place_image', { image: 2, file_path: 'C:/a.png', x: 40, y: 40, width: 300 }],
    ['ps_apply_image', { source_layer: 'Sky', source_channel: 'red', blend: 'multiply' }],
    ['ps_apply_image', { source_channel: 'alpha', source_alpha_name: 'Mask', blend: 'add' }],
    ['ps_calculations', { source1_channel: 'red', source2_channel: 'blue', blend: 'difference' }],
    ['ps_modify_selection', { op: 'feather', radius_px: 6 }],
    ['ps_modify_selection', { op: 'expand', amount: 4 }],
    ['ps_modify_selection', { op: 'grow', tolerance: 20 }],
    ['ps_modify_selection', { op: 'refine_edge', smooth: 10, feather: 2, radius: 5 }],
    ['ps_modify_selection', { op: 'transform', scale_x_percent: 110, offset_x: 5 }],
    ['gimp_modify_selection', { image: 2, op: 'delete', channel: 'Old' }],
    ['ps_selection_channel', { op: 'save', channel_name: 'Subject' }],
    ['ps_selection_channel', { op: 'load', channel_name: 'Subject', operation: 'add' }],
    ['ps_selection_channel', { op: 'delete', channel_name: 'Subject' }],
    ['ps_create_document', { width: 1080, height: 1350 }],
    ['ps_create_document', { width: 800, height: 600, resolution: 72, color_mode: 'CMYK' }],
    ['gimp_create_document', { width: 800, height: 600, mode: 'grayscale', fill: 'black' }],
    ['gimp_create_document', { width: 800, height: 600, fill: 'transparent', precision: '16' }],
    ['ps_crop_document', { left: 10, top: 20, right: 110, bottom: 70 }],
    ['gimp_crop_document', { image: 2, left: 10, top: 20, width: 100, height: 50 }],
    ['ps_resize_image', { width: 1200, height: 800 }],
    ['gimp_resize_image', { image: 2, long_edge: 1600 }],
    ['gimp_resize_image', { image: 2, width: 1200 }],
    ['gimp_canvas', { image: 2, width: 4000, height: 3000, anchor: 'center', fill: 'white' }],
    ['gimp_canvas', { image: 2, width: 4000, height: 3000, offset_x: 0, offset_y: 0 }],
    ['gimp_canvas', { image: 2, width: 4000, height: 3000, fill: '#336699' }],
    ['ps_transform_canvas', { op: 'rotate', degrees: -90 }],
    ['ps_transform_canvas', { op: 'flip', orientation: 'vertical' }],
    ['gimp_transform_canvas', { image: 2, op: 'rotate', degrees: 3, expand: true }],
    ['gimp_transform_canvas', { image: 2, op: 'flip', orientation: 'horizontal' }],
    ['ps_convert_image_mode', { mode: 'grayscale' }],
    ['ps_convert_image_mode', { mode: 'bitmap', frequency: 60, angle: 30, shape: 'line' }],
    ['gimp_convert_image_mode', { image: 2, mode: 'rgb' }],
    ['ps_get_histogram', { channel: 'luminosity' }],
    ['ps_get_histogram', {}],
    ['gimp_get_histogram', { image: 2, channels: ['red', 'blue'], exact: true }],
    [
      'ps_compare_regions',
      {
        region_a_left: 0,
        region_a_top: 0,
        region_a_right: 100,
        region_a_bottom: 100,
        region_b_left: 100,
        region_b_top: 0,
        region_b_right: 200,
        region_b_bottom: 100,
      },
    ],
    [
      'ps_get_layer_bounds_diff',
      { layer: 'Logo', target_left: 0, target_top: 0, target_right: 50, target_bottom: 50 },
    ],
    [
      'gimp_compare',
      {
        image: 2,
        mode: 'regions',
        region_a: { x: 0, y: 0, width: 10, height: 10 },
        region_b: { x: 10, y: 0, width: 10, height: 10 },
      },
    ],
    ['gimp_compare', { image: 2, mode: 'before_after' }],
    ['ps_get_selection_preview', { image: 'mask', max_dimension: 600 }],
    // ── adjust family ──
    ['ps_filter', { type: 'gaussian_blur', radius: 4, apply_to_active_layer: true }],
    [
      'ps_filter',
      {
        type: 'sharpen',
        amount: 80,
        radius: 1.5,
        apply_to_active_layer: true,
        as_smart_filter: true,
      },
    ],
    [
      'ps_filter',
      { type: 'noise', amount: 3, distribution: 'GAUSSIAN', apply_to_active_layer: true },
    ],
    ['ps_filter', { type: 'pixelate', mode: 'mosaic', cell_size: 12, apply_to_active_layer: true }],
    ['ps_filter', { type: 'other', mode: 'offset', horizontal: 200, apply_to_active_layer: true }],
    ['ps_filter', { type: 'denoise', mode: 'median', radius: 2, apply_to_active_layer: true }],
    ['ps_filter', { op: 'list' }],
    ['ps_filter', { op: 'set_visibility', index: 2, enabled: false }],
    ['ps_filter', { op: 'set_blend', index: 1, opacity: 60, blend_mode: 'SOFTLIGHT' }],
    ['ps_filter', { op: 'remove', index: 1 }],
    ['gimp_add_effect', { image: 2, type: 'motion_blur', length: 30, angle: 45 }],
    ['gimp_add_effect', { image: 2, type: 'vignette', radius: 1.5 }],
    ['gimp_add_effect', { image: 2, type: 'vignette' }],
    ['gimp_add_effect', { image: 2, type: 'surface_blur', radius: 4, layer: 'Skin' }],
    ['ps_apply_adjustment', { type: 'equalize', apply_to_active_layer: true }],
    [
      'ps_apply_adjustment',
      { type: 'shadows_highlights', shadow_amount: 35, apply_to_active_layer: true },
    ],
    ['gimp_filter', { image: 2, op: 'list' }],
    ['gimp_filter', { image: 2, op: 'set_visibility', filter_id: 7, visible: true }],
    ['gimp_filter', { image: 2, op: 'delete', filter_id: 7 }],
    ['gimp_bake', { image: 2, layer: 'Photo' }],
    ['gimp_bake', { image: 2, all: true }],
    ['ps_bake_layer', {}],
    ['ps_fill_layer', { red: 255, green: 255, blue: 255 }],
    ['ps_add_fill_layer', { fill_type: 'solid_color', red: 29, green: 42, blue: 68 }],
    [
      'ps_add_fill_layer',
      {
        fill_type: 'gradient',
        gradient_type: 'radial',
        stops: [
          { red: 0, green: 0, blue: 0, location: 0 },
          { red: 255, green: 255, blue: 255, location: 100 },
        ],
        opacity_stops: [
          { opacity: 100, location: 0 },
          { opacity: 0, location: 100 },
        ],
      },
    ],
    ['gimp_fill', { image: 2, op: 'solid', color: '#1d2a44', mode: 'soft_light', opacity: 40 }],
    [
      'gimp_fill',
      {
        image: 2,
        op: 'linear_gradient',
        stops: [
          { offset: 0, color: '#000000' },
          { offset: 1, color: '#ffffff', opacity: 0 },
        ],
      },
    ],
    ['gimp_match_layer', { image: 2, layer: 'Pasted', strength: 70 }],
    ['ps_develop_raw', { mode: 'read', file_path: 'C:/Raw/a.NEF' }],
    ['ps_develop_raw', { mode: 'list_presets' }],
    [
      'ps_develop_raw',
      {
        mode: 'adjust',
        file_path: 'C:/Raw/a.NEF',
        basic: { exposure: 0.3, highlights: -40, white_balance: 'Daylight' },
        geometry: { upright: 1 },
        hsl: { saturation_blue: -20 },
        effects: { post_crop_vignette: -15 },
      },
    ],
    ['ps_apply_camera_raw', { mode: 'read' }],
    [
      'ps_apply_camera_raw',
      {
        mode: 'adjust_existing',
        exposure: 0.2,
        clarity: 15,
        sharpening: { amount: 40, radius: 1 },
      },
    ],
  ];

  it.each(SAMPLES)('%s %j converts', (tool, args) => {
    const c = convertCall(tool, args);
    expect(c, JSON.stringify(c)).toMatchObject({ exact: true });
  });
});

describe('migrate', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'e2-migrate-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('scans text for old names, naming each verb', () => {
    const f = join(home, 'notes.md');
    writeFileSync(
      f,
      'Use ps_add_adjustment_layer then ps_export.\nlist_folder stays; ps_report_problem is renamed.\n'
    );
    expect(scanFiles([home])).toEqual([
      { file: f, line: 1, name: 'ps_add_adjustment_layer', verb: 'add_adjustment' },
      { file: f, line: 1, name: 'ps_export', verb: 'export_photo' },
      { file: f, line: 2, name: 'ps_report_problem', verb: 'report_problem' },
    ]);
  });

  it('scans a named folder inside node_modules, and skips node_modules and .git found while walking', () => {
    const named = join(home, 'node_modules', 'my-skill');
    mkdirSync(join(named, 'node_modules'), { recursive: true });
    mkdirSync(join(named, '.git'));
    writeFileSync(join(named, 'SKILL.md'), 'Call ps_export.\n');
    writeFileSync(join(named, 'node_modules', 'dep.md'), 'Call gimp_export.\n');
    writeFileSync(join(named, '.git', 'notes.md'), 'Call gimp_export.\n');
    expect(scanFiles([named]).map((h) => h.name)).toEqual(['ps_export']);
  });

  it('finds old names in MCP form, in scripts and rule files too', () => {
    writeFileSync(
      join(home, 'rules.mdc'),
      'Always call mcp__editmamei__ps_select_subject first.\n'
    );
    writeFileSync(join(home, 'run.ps1'), '# editmamei/gimp_export at the end\n');
    const names = scanFiles([home]).map((h) => h.name);
    expect(names).toEqual(expect.arrayContaining(['ps_select_subject', 'gimp_export']));
  });

  it('puts permission rules first, deny before allow, and says what stops matching', async () => {
    const settings = join(home, 'settings.json');
    writeFileSync(
      settings,
      JSON.stringify(
        {
          permissions: {
            allow: ['mcp__editmamei__ps_get_preview'],
            deny: ['mcp__editmamei__ps_play_action'],
          },
          note: 'ps_export is fine',
        },
        null,
        2
      )
    );
    const hits = scanFiles([settings]);
    expect(hits.find((h) => h.name === 'ps_play_action')).toMatchObject({
      rule: 'deny',
      verb: 'actions',
    });
    expect(hits.find((h) => h.name === 'ps_get_preview')).toMatchObject({ rule: 'allow' });
    expect(hits.find((h) => h.name === 'ps_export')?.rule).toBeUndefined();
    let text = '';
    await runMigrate({ scan: [settings], out: (s) => (text += s) });
    const deny = text.indexOf('deny ps_play_action');
    expect(deny).toBeGreaterThan(-1);
    expect(deny).toBeLessThan(text.indexOf('allow ps_get_preview'));
    expect(text).toContain('no longer blocks actions');
    expect(text.indexOf('ps_export')).toBeGreaterThan(text.indexOf('allow ps_get_preview'));
  });
});

describe('run_steps placeholders', () => {
  const STEPS = [
    { tool: 'open_photo', args: { file_path: '{input}' } },
    { tool: 'export_photo', args: { file_path: '{output}.jpg' } },
  ];

  function deps(fail: string[] = []) {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    return {
      calls,
      d: {
        invoke: async (tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
          calls.push({ tool, args });
          return fail.includes(tool) ? { content: [], isError: true } : { content: [] };
        },
        has: () => true,
        loadedEditors: () => ['gimp'],
      },
    };
  }

  it('fills the placeholders in inline steps', async () => {
    const { d, calls } = deps();
    await runSteps(d, { steps: STEPS, vars: { input: 'C:/in/a.jpg', output: 'C:/out/a' } });
    expect(calls).toEqual([
      { tool: 'open_photo', args: { file_path: 'C:/in/a.jpg' } },
      { tool: 'export_photo', args: { file_path: 'C:/out/a.jpg' } },
    ]);
  });

  it('refuses unfilled placeholders before running', async () => {
    const { d, calls } = deps();
    await expect(runSteps(d, { steps: STEPS, vars: { input: 'a' } })).rejects.toMatchObject({
      code: 'bad_input',
    });
    expect(calls).toEqual([]);
  });

  it('always stops after a failed open, even with continue', async () => {
    const { d, calls } = deps(['open_photo']);
    await runSteps(d, { steps: STEPS, vars: { input: 'a', output: 'b' }, on_error: 'continue' });
    expect(calls.map((c) => c.tool)).toEqual(['open_photo']);
  });
});
