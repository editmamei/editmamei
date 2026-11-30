import { describe, expect, it } from 'vitest';
import { PANEL_CSP, buildSrcdoc, hasPanel, panelHtml, sanitizeBlocks } from '../src/lib/panel-host';
import { handoffIdFromSearch, parseRequest } from '../src/lib/handoff';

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

describe('handoff request', () => {
  const ID = '11111111-2222-4333-8444-555555555555';
  const request = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      v: 1,
      id: ID,
      kind: 'markup',
      tool: 'ps_mark_up',
      panel_uri: 'ui://editmamei/markup-panel.html',
      created_at: '2026-11-30T12:00:00.000Z',
      expires_at: '2026-11-30T12:10:00.000Z',
      tool_result: { content: [] },
      ...over
    });
  const during = Date.parse('2026-11-30T12:05:00.000Z');

  it('reads the id off the window url, only when it is a UUID', () => {
    expect(handoffIdFromSearch(`?handoff=${ID}`)).toBe(ID);
    expect(handoffIdFromSearch('?handoff=../x')).toBeNull();
    expect(handoffIdFromSearch('')).toBeNull();
  });
  it('accepts a live request', () => {
    expect(parseRequest(request(), ID, during).ok).toBe(true);
  });
  it('says what is wrong with the rest', () => {
    const bad = (text: string, now = during) => {
      const r = parseRequest(text, ID, now);
      return r.ok ? '' : r.message;
    };
    expect(bad(request(), Date.parse('2026-11-30T12:11:00.000Z'))).toContain('expired');
    expect(bad(request({ v: 2 }))).toContain('newer version');
    expect(bad(request({ kind: 'other' }))).toContain('not supported');
    expect(bad(request({ id: 'x' }))).toContain('different');
    expect(bad(request({ panel_uri: 'https://x' }))).toContain('no panel');
    expect(bad('{nope')).toContain('not valid');
  });
});
