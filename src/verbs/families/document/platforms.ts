/**
 * Sizes for the places a photo gets posted, used by crop's platform. Each crop takes the largest
 * frame of the platform's shape, then scales down to its size; nothing is scaled up.
 */
import { VerbError } from '../../types.js';

export interface Platform {
  id: string;
  label: string;
  /** Width over height. */
  aspect: number;
  /** The size to deliver at; absent for a shape with no fixed size. */
  width?: number;
  height?: number;
  /** Rows at the full size between which key content stays clear of the app's own overlays. */
  safeBand?: { top: number; bottom: number };
}

const sized = (
  id: string,
  label: string,
  width: number,
  height: number,
  safeBand?: Platform['safeBand']
): Platform => ({
  id,
  label,
  aspect: width / height,
  width,
  height,
  ...(safeBand ? { safeBand } : {}),
});

export const PLATFORMS: readonly Platform[] = [
  sized('instagram_square', 'Instagram square', 1080, 1080),
  sized('instagram_portrait', 'Instagram portrait', 1080, 1350),
  // Measured on Instagram: the top and bottom bars cover the rest.
  sized('story_reel', 'Story / Reel', 1080, 1920, { top: 260, bottom: 1680 }),
  sized('youtube_thumbnail', 'YouTube thumbnail', 1280, 720),
  sized('pinterest_pin', 'Pinterest pin', 1000, 1500),
  sized('link_preview', 'Link preview', 1200, 630),
  sized('x_post', 'X post', 1600, 900),
  { id: 'cinema_wide', label: 'Cinema widescreen (2.39:1)', aspect: 2.39 },
];

export const PLATFORM_IDS = PLATFORMS.map((p) => p.id);

/** "id (WxH)", or "id (2.39:1, crop only)" for a shape with no size. */
export function platformLine(p: Platform): string {
  return p.width && p.height
    ? `${p.id} (${p.width}x${p.height})`
    : `${p.id} (${p.aspect}:1, crop only)`;
}

export function platformOf(id: unknown): Platform {
  const p = PLATFORMS.find((q) => q.id === id);
  if (!p) {
    throw new VerbError(
      `platform is one of ${PLATFORMS.map(platformLine).join(', ')}.`,
      'bad_input',
      { fields: ['platform'] }
    );
  }
  return p;
}

/**
 * The size to scale a cropped frame to: the platform's own when the frame is at least that big,
 * none when it already matches, and none (kept smaller) when scaling would mean upscaling.
 */
export function platformScale(
  frame: { width: number; height: number },
  p: Platform
): { width: number; height: number } | undefined {
  if (!p.width || !p.height) return undefined;
  if (frame.width < p.width || frame.height < p.height) return undefined;
  if (frame.width === p.width && frame.height === p.height) return undefined;
  return { width: p.width, height: p.height };
}

/** Runs the scale after a crop; a failure says the crop stands, so nobody crops twice. */
export async function scaleAfterCrop<T>(
  frame: { width: number; height: number },
  to: { width: number; height: number },
  scale: () => Promise<T>
): Promise<T> {
  try {
    return await scale();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new VerbError(
      `Cropped to ${frame.width}x${frame.height}, but scaling it to ${to.width}x${to.height} failed: ${why.replace(/\.?\s*$/, '.')} The crop stands: resize it with width ${to.width} and height ${to.height}.`,
      'edit_failed',
      { cropped: true }
    );
  }
}

/** What a platform crop reports, from the frame and the size it ended at. */
export function platformReport(
  p: Platform,
  final: { width: number; height: number }
): { text: string; fields: Record<string, unknown> } {
  const smaller = !!p.width && !!p.height && (final.width < p.width || final.height < p.height);
  const parts = [`Cropped for ${p.label}: ${final.width}x${final.height}.`];
  if (smaller) {
    parts.push(
      `The frame is smaller than ${p.width}x${p.height}, so it was kept at its own size (nothing is upscaled).`
    );
  }
  let band: { top: number; bottom: number } | undefined;
  if (p.safeBand && p.height) {
    const k = final.height / p.height;
    band = { top: Math.round(p.safeBand.top * k), bottom: Math.round(p.safeBand.bottom * k) };
    parts.push(
      `Keep faces and text between rows ${band.top} and ${band.bottom}: the app's own bars cover the rest.`
    );
  }
  return {
    text: parts.join(' '),
    fields: {
      platform: p.id,
      width: final.width,
      height: final.height,
      ...(smaller ? { kept_smaller: true } : {}),
      ...(band ? { safe_band: band } : {}),
    },
  };
}
