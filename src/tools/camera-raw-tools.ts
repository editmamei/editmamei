/**
 * ps_apply_camera_raw (Camera Raw Filter as a re-editable Smart Filter).
 *
 * Applies Filter ▸ Camera Raw Filter to the active layer non-destructively: the
 * layer is auto-converted to a Smart Object (reported), and the develop settings
 * become a re-tunable Smart Filter. Three modes:
 *   - apply:           add/refresh the ACR Smart Filter with the given sliders.
 *   - adjust_existing: re-tune an existing ACR Smart Filter — read-modify-write,
 *                      so every slider you DON'T pass is preserved.
 *   - read:            return the current ACR slider values without changing them.
 *
 * The go-core emitter ('applyCameraRaw') builds the script from the {mode, keys} payload.
 *
 * Ground truth for the descriptor keys: src/spec/ps27/filters/camera-raw.ts (91-key
 * capture, PS 27.x / ACR 18.2.2). The emitter accepts any captured key; this
 * schema exposes the high-confidence, user-meaningful subset. Optics, defringe,
 * lens vignette, global Saturation and the point curve are not surfaced here.
 */
import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { PhotoshopConnection } from '../platform/connection.js';
import type { SnippetClient } from '../api/snippet-client.js';
import { type JsonSchemaObject, type JsonSchemaProperty } from '../utils/validate.js';
import { CAMERA_RAW_FILTER_TIMEOUT_MS } from '../utils/operation-timeouts.js';
import { runSnippetTool } from '../utils/tool-helpers.js';

// snake_case field → ACR charID (note the trailing-space charIDs LNR /CNR /STB ).
const BASIC_MAP: Record<string, string> = {
  temperature: 'Temp',
  tint: 'Tint',
  exposure: 'Ex12',
  contrast: 'Cr12',
  highlights: 'Hi12',
  shadows: 'Sh12',
  whites: 'Wh12',
  blacks: 'Bk12',
  texture: 'CrTx',
  clarity: 'Cl12',
  dehaze: 'Dhze',
  vibrance: 'Vibr',
};
const SHARP_MAP: Record<string, string> = {
  amount: 'Shrp',
  radius: 'ShpR',
  detail: 'ShpD',
  masking: 'ShpM',
};
const NR_MAP: Record<string, string> = {
  luminance: 'LNR ',
  luminance_detail: 'LNRD',
  luminance_contrast: 'LNRC',
  color: 'CNR ',
  color_detail: 'CNRD',
  color_smoothness: 'CNRS',
};
const CURVE_MAP: Record<string, string> = {
  highlights: 'PC_H',
  lights: 'PC_L',
  darks: 'PC_D',
  shadows: 'PC_S',
};
const GRADE_MAP: Record<string, string> = {
  shadow_hue: 'STSH',
  shadow_saturation: 'STSS',
  highlight_hue: 'STHH',
  highlight_saturation: 'STHS',
  balance: 'STB ',
  blending: 'CgBl',
  global_hue: 'CgGH',
  global_saturation: 'CgGS',
  global_luminance: 'CgGL',
};
const GRAIN_MAP: Record<string, string> = {
  amount: 'GRNA',
  size: 'GRNS',
  frequency: 'GRNF',
};
const PCV_MAP: Record<string, string> = {
  amount: 'PCVA',
  midpoint: 'PCVM',
  feather: 'PCVF',
  roundness: 'PCVR',
};
// Optics panel — lens-correction vignette + defringe (distinct from the Effects
// post-crop vignette above). All captured (VigA/VigM high-confidence).
const LENS_MAP: Record<string, string> = {
  vignette_amount: 'VigA',
  vignette_midpoint: 'VigM',
  defringe_purple_amount: 'DfPA',
  defringe_purple_hue_low: 'DPHL',
  defringe_purple_hue_high: 'DPHH',
  defringe_green_amount: 'DfGA',
  defringe_green_hue_low: 'DPGL',
  defringe_green_hue_high: 'DPGH',
};
// HSL channel suffix (HA_/SA_/LA_ + channel letter).
const HSL_CHANNEL: Record<string, string> = {
  red: 'R',
  orange: 'O',
  yellow: 'Y',
  green: 'G',
  aqua: 'A',
  blue: 'B',
  purple: 'P',
  magenta: 'M',
};

const bipolar = (desc: string): JsonSchemaProperty => ({
  type: 'number',
  minimum: -100,
  maximum: 100,
  description: desc,
});
const unipolar = (max: number, desc: string): JsonSchemaProperty => ({
  type: 'number',
  minimum: 0,
  maximum: max,
  description: desc,
});

const hslGroup = (kind: string): JsonSchemaProperty => ({
  type: 'object',
  description: `${kind} shift per color channel, -100..100.`,
  properties: Object.fromEntries(
    Object.keys(HSL_CHANNEL).map((ch) => [ch, bipolar(`${kind} of ${ch}, -100..100.`)])
  ),
});

const CAMERA_RAW_SCHEMA: JsonSchemaObject = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['apply', 'adjust_existing', 'read'],
      default: 'apply',
      description:
        'apply: add/refresh the Camera Raw Smart Filter with the given sliders (auto-converts the layer to a Smart Object). adjust_existing: re-tune an EXISTING Camera Raw Smart Filter — read-modify-write, so sliders you omit are preserved. read: return the current Camera Raw slider values without changing anything.',
    },
    // Basic panel (flat — the 90% case)
    temperature: bipolar(
      'White-balance temperature. For the Camera Raw Filter this is a relative -100..100 slider (NOT Kelvin); setting it selects Custom WB.'
    ),
    tint: bipolar('White-balance tint, -100..100; setting it selects Custom WB.'),
    exposure: {
      type: 'number',
      minimum: -5,
      maximum: 5,
      description: 'Exposure in stops (EV), -5.0..+5.0.',
    },
    contrast: bipolar('Contrast, -100..100.'),
    highlights: bipolar('Highlights recovery, -100..100.'),
    shadows: bipolar('Shadows lift, -100..100.'),
    whites: bipolar('Whites clip point, -100..100.'),
    blacks: bipolar('Blacks clip point, -100..100.'),
    texture: bipolar('Texture (mid-frequency detail), -100..100.'),
    clarity: bipolar('Clarity (local contrast), -100..100.'),
    dehaze: bipolar('Dehaze, -100..100.'),
    vibrance: bipolar('Vibrance (saturation of muted colors), -100..100.'),
    // Detail
    sharpening: {
      type: 'object',
      description: 'Sharpening.',
      properties: {
        amount: unipolar(150, 'Sharpening amount, 0..150.'),
        radius: {
          type: 'number',
          minimum: 0.5,
          maximum: 3,
          description: 'Sharpening radius, 0.5..3.0.',
        },
        detail: unipolar(100, 'Sharpening detail, 0..100.'),
        masking: unipolar(100, 'Sharpening edge masking, 0..100.'),
      },
    },
    noise_reduction: {
      type: 'object',
      description: 'Noise reduction (luminance + color).',
      properties: {
        luminance: unipolar(100, 'Luminance noise reduction, 0..100.'),
        luminance_detail: unipolar(100, 'Luminance NR detail, 0..100.'),
        luminance_contrast: unipolar(100, 'Luminance NR contrast, 0..100.'),
        color: unipolar(100, 'Color noise reduction, 0..100.'),
        color_detail: unipolar(100, 'Color NR detail, 0..100.'),
        color_smoothness: unipolar(100, 'Color NR smoothness, 0..100.'),
      },
    },
    parametric_curve: {
      type: 'object',
      description: 'Parametric tone curve regions, each -100..100.',
      properties: {
        highlights: bipolar('Curve highlights region, -100..100.'),
        lights: bipolar('Curve lights region, -100..100.'),
        darks: bipolar('Curve darks region, -100..100.'),
        shadows: bipolar('Curve shadows region, -100..100.'),
      },
    },
    hsl: {
      type: 'object',
      description: 'Color mixer — per-channel hue/saturation/luminance.',
      properties: {
        hue: hslGroup('Hue'),
        saturation: hslGroup('Saturation'),
        luminance: hslGroup('Luminance'),
      },
    },
    color_grade: {
      type: 'object',
      description: 'Color grading (split-toning + global).',
      properties: {
        shadow_hue: unipolar(360, 'Shadow hue, 0..360.'),
        shadow_saturation: unipolar(100, 'Shadow saturation, 0..100.'),
        highlight_hue: unipolar(360, 'Highlight hue, 0..360.'),
        highlight_saturation: unipolar(100, 'Highlight saturation, 0..100.'),
        balance: bipolar('Shadow/highlight balance, -100..100.'),
        blending: unipolar(100, 'Blending, 0..100.'),
        global_hue: unipolar(360, 'Global hue, 0..360.'),
        global_saturation: unipolar(100, 'Global saturation, 0..100.'),
        global_luminance: bipolar('Global luminance, -100..100.'),
      },
    },
    grain: {
      type: 'object',
      description: 'Effects grain.',
      properties: {
        amount: unipolar(100, 'Grain amount, 0..100.'),
        size: unipolar(100, 'Grain size, 0..100.'),
        frequency: unipolar(100, 'Grain frequency/roughness, 0..100.'),
      },
    },
    post_crop_vignette: {
      type: 'object',
      description: 'Post-crop vignette (Effects panel).',
      properties: {
        amount: bipolar('Vignette amount, -100..100.'),
        midpoint: unipolar(100, 'Vignette midpoint, 0..100.'),
        feather: unipolar(100, 'Vignette feather, 0..100.'),
        roundness: bipolar('Vignette roundness, -100..100.'),
      },
    },
    lens: {
      type: 'object',
      description:
        'Optics panel: lens-correction vignette + defringe. Distinct from post_crop_vignette (an Effects vignette).',
      properties: {
        vignette_amount: bipolar('Lens vignette amount, -100..100.'),
        vignette_midpoint: unipolar(100, 'Lens vignette midpoint, 0..100.'),
        defringe_purple_amount: unipolar(20, 'Defringe purple amount, 0..20.'),
        defringe_purple_hue_low: unipolar(100, 'Defringe purple hue low, 0..100.'),
        defringe_purple_hue_high: unipolar(100, 'Defringe purple hue high, 0..100.'),
        defringe_green_amount: unipolar(20, 'Defringe green amount, 0..20.'),
        defringe_green_hue_low: unipolar(100, 'Defringe green hue low, 0..100.'),
        defringe_green_hue_high: unipolar(100, 'Defringe green hue high, 0..100.'),
      },
    },
  },
};

/** Collect a flat snake_case→charID group from args into the keys map. */
function collectFlat(
  args: Record<string, unknown>,
  map: Record<string, string>,
  keys: Record<string, number>
): void {
  for (const [field, charID] of Object.entries(map)) {
    const v = args[field];
    if (typeof v === 'number') keys[charID] = v;
  }
}

/** Collect a nested object group (args[group] = {field: value}). */
function collectNested(
  args: Record<string, unknown>,
  group: string,
  map: Record<string, string>,
  keys: Record<string, number>
): void {
  const obj = args[group];
  if (obj && typeof obj === 'object') {
    collectFlat(obj as Record<string, unknown>, map, keys);
  }
}

export function createCameraRawTools(
  connection: PhotoshopConnection,
  snippet: SnippetClient
): ToolDefinition[] {
  return [
    {
      tool: {
        name: 'ps_apply_camera_raw',
        description:
          'Develop the active layer with the Camera Raw Filter as a re-editable, non-destructive Smart Filter (Basic tone, presence, tone curve, detail/NR, HSL, color grading, grain, vignette). The layer is auto-converted to a Smart Object (target_was_converted_to_smart_object). mode=apply adds/refreshes it; mode=adjust_existing re-tunes an existing Camera Raw Smart Filter, preserving every slider you do not pass (read-modify-write); mode=read returns the current slider values. Prefer this over ps_filter for global develop/color-grade work — it stays editable and returns the applied values for verification.',
        inputSchema: CAMERA_RAW_SCHEMA,
        outputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string' },
            target_was_converted_to_smart_object: { type: 'boolean' },
            target_layer_name: { type: 'string' },
            values: {
              type: 'object',
              description: 'The Camera Raw slider values now on the layer.',
            },
            context: { type: 'object' },
          },
        },
        annotations: {
          title: 'Apply Camera Raw Filter',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      handler: async (args) => cameraRawHandler(connection, snippet, args),
    },
  ];
}

async function cameraRawHandler(
  connection: PhotoshopConnection,
  snippet: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  return runSnippetTool({
    connection,
    snippetClient: snippet,
    rawArgs,
    schema: CAMERA_RAW_SCHEMA,
    snippet: 'applyCameraRaw',
    errorPrefix: 'Error applying Camera Raw Filter',
    timeoutMs: CAMERA_RAW_FILTER_TIMEOUT_MS,
    params: (args) => {
      const mode = (args.mode as string | undefined) ?? 'apply';

      const keys: Record<string, number | string> = {};
      if (mode !== 'read') {
        const numKeys: Record<string, number> = {};
        collectFlat(args, BASIC_MAP, numKeys);
        collectNested(args, 'sharpening', SHARP_MAP, numKeys);
        collectNested(args, 'noise_reduction', NR_MAP, numKeys);
        collectNested(args, 'parametric_curve', CURVE_MAP, numKeys);
        collectNested(args, 'color_grade', GRADE_MAP, numKeys);
        collectNested(args, 'grain', GRAIN_MAP, numKeys);
        collectNested(args, 'post_crop_vignette', PCV_MAP, numKeys);
        collectNested(args, 'lens', LENS_MAP, numKeys);

        // HSL: hsl.{hue,saturation,luminance}.{channel} -> {HA_,SA_,LA_}<ch>
        const hsl = args.hsl as Record<string, unknown> | undefined;
        if (hsl && typeof hsl === 'object') {
          const groups: Array<[string, string]> = [
            ['hue', 'HA_'],
            ['saturation', 'SA_'],
            ['luminance', 'LA_'],
          ];
          for (const [group, prefix] of groups) {
            const g = hsl[group] as Record<string, unknown> | undefined;
            if (g && typeof g === 'object') {
              for (const [ch, suffix] of Object.entries(HSL_CHANNEL)) {
                const v = g[ch];
                if (typeof v === 'number') numKeys[`${prefix}${suffix}`] = v;
              }
            }
          }
        }

        Object.assign(keys, numKeys);
        // Temp/Tint on the Camera Raw Filter imply Custom white balance.
        if ('Temp' in numKeys || 'Tint' in numKeys) keys['WBal'] = 'Cst ';
      }

      return { mode, keys };
    },
    successText: (result, args) => {
      const r = result as {
        target_was_converted_to_smart_object?: boolean;
        target_layer_name?: string;
        mode?: string;
      };
      const mode = (args.mode as string | undefined) ?? 'apply';
      const soNote = r.target_was_converted_to_smart_object
        ? ' (layer converted to a Smart Object)'
        : '';
      const verb =
        mode === 'read'
          ? 'Read Camera Raw settings'
          : mode === 'adjust_existing'
            ? 'Re-tuned Camera Raw'
            : 'Applied Camera Raw';
      return `${verb}${soNote}\nResult: ${JSON.stringify(r)}`;
    },
  });
}
