/**
 * Old look tools as their verb calls (convert.ts). Undefined where the verb would act otherwise:
 * a GIMP call naming its own selection channel (the verb uses the current selection), output
 * labels or render sizes the verb doesn't take, or Photoshop's preview of both views at once.
 */
import {
  ltrbRegion,
  only,
  pickDefined,
  to,
  withDocument,
  type Conversion,
} from '../../convert-util.js';

const PS_CHANNEL: Record<string, string> = {
  composite: 'luminance',
  luminosity: 'luminance',
  gray: 'luminance',
  red: 'red',
  green: 'green',
  blue: 'blue',
};

const ALL = ['luminance', 'red', 'green', 'blue'];

/** GIMP's own `channels`, when it names all four in any order or none: the verb's default. */
const allChannels = (c: unknown) =>
  c === undefined || (Array.isArray(c) && c.length === 4 && ALL.every((x) => c.includes(x)));

export const LOOK_CONVERSIONS: Record<string, Conversion> = {
  ps_get_histogram(a) {
    if (!only(a, ['channel'])) return undefined;
    const ch = PS_CHANNEL[String(a.channel ?? 'composite')];
    return ch ? to('get_histogram', { channels: [ch], bins: 256 }) : undefined;
  },
  gimp_get_histogram(a) {
    // The verb reads at full resolution and has no selection-channel field.
    if (!only(a, ['image', 'channels', 'exact', 'region'])) return undefined;
    const { exact: _exact, ...rest } = a;
    return to('get_histogram', { ...withDocument('gimp', rest), bins: 256 });
  },
  ps_compare_regions(a) {
    if (
      !only(a, [
        'region_a_left',
        'region_a_top',
        'region_a_right',
        'region_a_bottom',
        'region_b_left',
        'region_b_top',
        'region_b_right',
        'region_b_bottom',
      ])
    )
      return undefined;
    const ra = ltrbRegion(a.region_a_left, a.region_a_top, a.region_a_right, a.region_a_bottom);
    const rb = ltrbRegion(a.region_b_left, a.region_b_top, a.region_b_right, a.region_b_bottom);
    return ra && rb ? to('compare', { op: 'regions', a: ra, b: rb }) : undefined;
  },
  ps_get_layer_bounds_diff(a) {
    if (
      !only(a, [
        'layer',
        'target_left',
        'target_top',
        'target_right',
        'target_bottom',
        'tolerance_px',
      ])
    )
      return undefined;
    const region = ltrbRegion(a.target_left, a.target_top, a.target_right, a.target_bottom);
    return region && typeof a.layer === 'string'
      ? to('compare', {
          op: 'layer_to_region',
          layer: a.layer,
          region,
          ...pickDefined(a, ['tolerance_px']),
        })
      : undefined;
  },
  gimp_compare(a) {
    const channels = allChannels(a.channels) ? {} : { channels: a.channels };
    if (a.mode === 'regions' && only(a, ['image', 'mode', 'channels', 'region_a', 'region_b'])) {
      return to('compare', {
        ...withDocument('gimp', pickDefined(a, ['image'])),
        op: 'regions',
        a: a.region_a,
        b: a.region_b,
        ...channels,
      });
    }
    if (
      a.mode === 'before_after' &&
      only(a, ['image', 'mode', 'channels', 'region', 'max_px', 'include_previews'])
    ) {
      return to('compare', {
        ...withDocument('gimp', pickDefined(a, ['image', 'region'])),
        op: 'before_after',
        ...channels,
        ...(a.max_px !== undefined && a.max_px !== 1024 ? { max_px: a.max_px } : {}),
        ...(a.include_previews === true ? { include_previews: true } : {}),
      });
    }
    return undefined;
  },
  ps_get_selection_preview(a) {
    if (!only(a, ['max_dimension', 'image']) || a.image === 'both') return undefined;
    // The old default size was 800.
    return to('selection_preview', {
      ...(a.image !== undefined ? { view: a.image } : {}),
      max_px: a.max_dimension ?? 800,
    });
  },
  // It names its channel, and shows red over what is not selected: the verb shows the current
  // selection, red over what is.
  gimp_get_selection_preview: () => undefined,
};
