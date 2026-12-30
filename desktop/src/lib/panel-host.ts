// Pure helpers for hosting an MCP Apps panel (a ui:// resource) in a sandboxed iframe.

/** The extension a client declares when it can draw panels. */
export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
export const PANEL_MIME = 'text/html;profile=mcp-app';

/**
 * What a panel page may do: run its own inline script and style, draw data/blob images, and nothing else.
 * No network, no frames, no forms, no base URI.
 */
export const PANEL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">`;

/**
 * The page with the CSP meta in front of all of it, whatever it begins with. The parser puts the meta in the head, and what comes
 * after it, the page's own head too, goes on there.
 */
export function buildSrcdoc(html: string): string {
  return '<!doctype html>' + CSP_META + html.replace(/^\s*<!doctype[^>]*>/i, '');
}

export type ModelBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: 'image/png' | 'image/jpeg' };

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Only text and PNG/JPEG image blocks, the ones the engine accepts back; everything else is dropped. */
export function sanitizeBlocks(content: unknown, max = 8): ModelBlock[] {
  if (!Array.isArray(content)) return [];
  const out: ModelBlock[] = [];
  for (const b of content) {
    if (out.length >= max) break;
    if (typeof b !== 'object' || b === null) continue;
    const r = b as Record<string, unknown>;
    if (r.type === 'text' && typeof r.text === 'string') {
      out.push({ type: 'text', text: r.text.slice(0, 20_000) });
    } else if (
      r.type === 'image' &&
      (r.mimeType === 'image/png' || r.mimeType === 'image/jpeg') &&
      typeof r.data === 'string' &&
      r.data.length > 0 &&
      r.data.length <= 6_000_000 &&
      B64.test(r.data)
    ) {
      out.push({ type: 'image', data: r.data, mimeType: r.mimeType });
    }
  }
  return out;
}

/** The HTML text of a resources/read result for a panel, or null when it is not a panel page. */
export function panelHtml(result: unknown): string | null {
  const contents = (result as { contents?: unknown })?.contents;
  if (!Array.isArray(contents) || contents.length === 0) return null;
  const first = contents[0] as { text?: unknown; mimeType?: unknown };
  if (typeof first.text !== 'string') return null;
  if (typeof first.mimeType === 'string' && !first.mimeType.startsWith('text/html')) return null;
  return first.text;
}

/** True when a resources/list result names a panel under `prefix` (e.g. `ui://editmamei/markup`). */
export function hasPanel(result: unknown, prefix: string): boolean {
  const list = (result as { resources?: unknown })?.resources;
  return (
    Array.isArray(list) &&
    list.some((r) => typeof (r as { uri?: unknown })?.uri === 'string' && (r as { uri: string }).uri.startsWith(prefix))
  );
}
