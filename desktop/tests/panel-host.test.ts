import { describe, expect, it } from 'vitest';
import { PANEL_CSP, buildSrcdoc, hasPanel, panelHtml, sanitizeBlocks } from '../src/lib/panel-host';

describe('buildSrcdoc', () => {
  it('puts the CSP first in an existing head', () => {
    const out = buildSrcdoc('<!doctype html><html><head><title>x</title></head><body></body></html>');
    expect(out).toContain(`<head><meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}"><title>`);
  });
  it('adds a head after the doctype, or in front of a bare fragment', () => {
    expect(buildSrcdoc('<!doctype html><body>a</body>')).toMatch(/^<!doctype html><head><meta http-equiv/);
    expect(buildSrcdoc('<p>a</p>')).toMatch(/^<!doctype html><head><meta http-equiv.*<\/head><p>a<\/p>$/);
  });
  it('allows no network and no frames', () => {
    expect(PANEL_CSP).toContain("default-src 'none'");
    expect(PANEL_CSP).toContain("connect-src 'none'");
    expect(PANEL_CSP).toContain("frame-src 'none'");
    expect(PANEL_CSP).not.toContain('unsafe-eval');
  });
});

describe('sanitizeBlocks', () => {
  it('keeps text and PNG/JPEG images only, at most 8', () => {
    const out = sanitizeBlocks([
      { type: 'text', text: 'a', annotations: {} },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'image', data: 'AAAA', mimeType: 'image/gif' },
      { type: 'image', data: 'not base64!', mimeType: 'image/png' },
      { type: 'resource', resource: {} },
      null
    ]);
    expect(out).toEqual([
      { type: 'text', text: 'a' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' }
    ]);
    expect(sanitizeBlocks(Array.from({ length: 12 }, () => ({ type: 'text', text: 'x' })))).toHaveLength(8);
    expect(sanitizeBlocks('x')).toEqual([]);
  });
});

describe('panel resources', () => {
  it('reads the html of a panel and refuses a non-html resource', () => {
    expect(panelHtml({ contents: [{ text: '<p>x</p>', mimeType: 'text/html;profile=mcp-app' }] })).toBe('<p>x</p>');
    expect(panelHtml({ contents: [{ text: '{}', mimeType: 'application/json' }] })).toBeNull();
    expect(panelHtml({ contents: [] })).toBeNull();
  });
  it('finds the markup panel in a resources list', () => {
    const list = { resources: [{ uri: 'ui://editmamei/markup-panel.html' }] };
    expect(hasPanel(list, 'ui://editmamei/markup')).toBe(true);
    expect(hasPanel({ resources: [] }, 'ui://editmamei/markup')).toBe(false);
    expect(hasPanel(null, 'ui://editmamei/markup')).toBe(false);
  });
});
