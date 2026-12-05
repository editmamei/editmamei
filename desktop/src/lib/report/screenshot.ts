// The optional picture of the app window for "Report a problem". It is drawn from the window's own page inside the
// webview (modern-screenshot), so it works the same on Windows, macOS and Linux and needs no screen-capture
// permission: it can only ever show this app, never the rest of the screen. Taken only when the person turns it on.
import { domToJpeg } from 'modern-screenshot';
import type { Screenshot } from './report';

/** The server's cap on the decoded image. */
export const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

const ATTEMPTS = [
  { scale: 1.5, quality: 0.85 },
  { scale: 1, quality: 0.8 },
  { scale: 0.75, quality: 0.7 }
];

/** The base64 part of a data URL, and the decoded size it stands for. */
export function fromDataUrl(url: string): { type: string; data: string; bytes: number } | null {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!m) return null;
  const data = m[2];
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return { type: m[1], data, bytes: (data.length / 4) * 3 - pad };
}

/**
 * A JPEG of `root` with `skip` (the report dialog itself) left out, as small as it needs to be to fit the cap.
 * Throws a sentence when no size fits or the page could not be drawn.
 */
export async function takeScreenshot(root: HTMLElement, skip: Element | null): Promise<Screenshot & { url: string }> {
  for (const a of ATTEMPTS) {
    const url = await domToJpeg(root, {
      scale: Math.min(window.devicePixelRatio || 1, a.scale),
      quality: a.quality,
      backgroundColor: '#faf8f3',
      filter: (node) => !(skip && node instanceof Element && (node === skip || skip.contains(node)))
    });
    const parsed = fromDataUrl(url);
    if (!parsed) break;
    if (parsed.bytes <= MAX_SCREENSHOT_BYTES) return { type: 'image/jpeg', data: parsed.data, url };
  }
  throw new Error('The picture of the window could not be made small enough to send.');
}
