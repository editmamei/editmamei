/**
 * develop: the raw file's perspective, crop, lens, black and white, camera profile and tone curve,
 * and the layer's parametric curve, lens and the nested settings that only a layer takes. Each:
 * the binding, the refusal, and the old call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { developFileArgs, developLayerArgs } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { develop } from '@editmamei/verbs/families/adjust/spec.ts';
import { VerbError } from '@editmamei/verbs/types.ts';

const refusedCode = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
};

describe('develop adjust_file', () => {
  it('sends the raw file groups in Camera Raw terms', () => {
    const args = developFileArgs({
      op: 'adjust_file',
      file_path: 'C:/Raw/a.NEF',
      shadow_tint: 10,
      upright: 'guided',
      perspective: { vertical: 5, rotate_degrees: 2, offset_x: -3 },
      crop: { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9, angle_degrees: 1.5 },
      lens: { distortion: -10, defringe_purple: 4 },
      lens_profile: true,
      black_and_white: true,
      camera_profile: 'Camera Landscape',
      tone_curve: {
        rgb: [
          [0, 0],
          [255, 255],
        ],
        blue: [
          [0, 10],
          [255, 255],
        ],
      },
    });
    expect(args).toMatchObject({
      basic: { shadow_tint: 10 },
      geometry: {
        upright: 5,
        perspective_vertical: 5,
        rotate: 2,
        perspective_x: -3,
      },
      crop: { crop_left: 0.1, crop_bottom: 0.9, crop_angle: 1.5 },
      lens: { lens_profile_enable: 1, manual_distortion: -10, defringe_purple: 4 },
      bw: { convert_to_grayscale: true },
      profile: { camera_profile: 'Camera Landscape' },
      curve: {
        curve: [
          [0, 0],
          [255, 255],
        ],
        curve_blue: [
          [0, 10],
          [255, 255],
        ],
      },
    });
    expect(args.crop).not.toHaveProperty('has_crop');
    expect(developFileArgs({ file_path: 'a.NEF', crop: { enabled: false } })).toMatchObject({
      crop: { has_crop: false },
    });
  });

  it('refuses the keys only a layer takes', () => {
    for (const a of [
      { noise_reduction: { luminance_detail: 20 } },
      { color_grade: { global_hue: 30 } },
      { grain: { frequency: 20 } },
      { vignette: { roundness: 20 } },
      { lens: { vignette_amount: 5 } },
    ]) {
      expect(
        refusedCode(() => developFileArgs({ file_path: 'a.NEF', ...a })),
        JSON.stringify(a)
      ).toBe('unsupported_field');
    }
  });

  it('is checked: a layer op takes none of the file fields', () => {
    expect(() =>
      checkVerbArgs(develop, 'adjust_layer', { op: 'adjust_layer', perspective: { vertical: 1 } })
    ).toThrow(VerbError);
    expect(() =>
      checkVerbArgs(develop, 'adjust_file', {
        op: 'adjust_file',
        file_path: 'a.NEF',
        parametric_curve: { lights: 1 },
      })
    ).toThrow(VerbError);
    expect(() =>
      checkVerbArgs(develop, 'adjust_file', {
        op: 'adjust_file',
        file_path: 'a.NEF',
        crop: { left: 2 },
      })
    ).toThrow(VerbError);
  });
});

describe('develop adjust_layer', () => {
  it('sends the parametric curve, lens and the nested extras to Camera Raw Filter', () => {
    expect(
      developLayerArgs({
        op: 'adjust_layer',
        parametric_curve: { highlights: -20, darks: 10 },
        lens: { vignette_amount: 15, defringe_purple: 3, defringe_green_hue_low: 20 },
        vignette: { amount: -20, feather: 60, roundness: 10 },
        noise_reduction: { luminance: 20, color_smoothness: 40 },
        color_grade: { blending: 70, global_hue: 30 },
        grain: { amount: 20, frequency: 30 },
      })
    ).toMatchObject({
      parametric_curve: { highlights: -20, darks: 10 },
      lens: { vignette_amount: 15, defringe_purple_amount: 3, defringe_green_hue_low: 20 },
      post_crop_vignette: { amount: -20, feather: 60, roundness: 10 },
      noise_reduction: { luminance: 20, color_smoothness: 40 },
      color_grade: { blending: 70, global_hue: 30 },
      grain: { amount: 20, frequency: 30 },
    });
    expect(refusedCode(() => developLayerArgs({ lens: { distortion: 5 } }))).toBe(
      'unsupported_field'
    );
  });

  it('is bound to adjust_layer', () => {
    expect(photoshopAdapter.bindings.develop?.adjust_layer).toBeDefined();
  });
});

describe('old develop calls convert', () => {
  it('ps_develop_raw groups', () => {
    expect(
      convertCall('ps_develop_raw', {
        mode: 'adjust',
        file_path: 'a.NEF',
        basic: { shadow_tint: 5 },
        geometry: { upright: 5, perspective_vertical: 8, rotate: 1, perspective_y: 4 },
        crop: { has_crop: true, crop_left: 0.1, crop_angle: 2 },
        lens: { lens_profile_enable: 1, manual_distortion: 3, defringe_green: 2 },
        bw: { convert_to_grayscale: true },
        profile: { camera_profile: 'Adobe Standard' },
        curve: {
          curve: [
            [0, 0],
            [255, 255],
          ],
          curve_red: [
            [0, 5],
            [255, 250],
          ],
        },
      })
    ).toMatchObject({
      exact: true,
      verb: 'develop',
      args: {
        op: 'adjust_file',
        shadow_tint: 5,
        upright: 'guided',
        perspective: { vertical: 8, rotate_degrees: 1, offset_y: 4 },
        crop: { enabled: true, left: 0.1, angle_degrees: 2 },
        lens_profile: true,
        lens: { distortion: 3, defringe_green: 2 },
        black_and_white: true,
        camera_profile: 'Adobe Standard',
        tone_curve: {
          rgb: [
            [0, 0],
            [255, 255],
          ],
          red: [
            [0, 5],
            [255, 250],
          ],
        },
      },
    });
    expect(
      convertCall('ps_develop_raw', { mode: 'adjust', file_path: 'a.NEF', crop: { crop_bogus: 1 } })
        .exact
    ).toBe(false);
  });

  it('ps_apply_camera_raw parametric curve, lens and vignette keys', () => {
    expect(
      convertCall('ps_apply_camera_raw', {
        mode: 'apply',
        parametric_curve: { lights: 12 },
        lens: { vignette_amount: 10, defringe_purple_amount: 3 },
        post_crop_vignette: { amount: -10, feather: 50 },
        noise_reduction: { luminance: 10, luminance_detail: 20 },
        grain: { amount: 10, frequency: 40 },
      })
    ).toMatchObject({ exact: false });
    const c = convertCall('ps_apply_camera_raw', {
      mode: 'adjust_existing',
      parametric_curve: { lights: 12 },
      lens: { vignette_amount: 10, defringe_purple_amount: 3 },
      post_crop_vignette: { amount: -10, feather: 50 },
      grain: { amount: 10, frequency: 40 },
    });
    expect(c).toMatchObject({
      exact: true,
      args: {
        op: 'adjust_layer',
        parametric_curve: { lights: 12 },
        lens: { vignette_amount: 10, defringe_purple: 3 },
        vignette: { amount: -10, feather: 50 },
        grain: { amount: 10, frequency: 40 },
      },
    });
  });
});
