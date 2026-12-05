// The panel-isolation check (src-tauri/src/ipc_probe.js) proves something only while its frame is built like a real panel:
// the same CSP and the same sandbox. This test fails when either drifts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PANEL_CSP } from '../src/lib/panel-host';

const probe = readFileSync(new URL('../src-tauri/src/ipc_probe.js', import.meta.url), 'utf8');
const host = readFileSync(new URL('../src/lib/PanelHost.svelte', import.meta.url), 'utf8');

describe('the panel-isolation probe', () => {
  it('uses the panel CSP', () => {
    const list = /const PANEL_CSP = (\[[\s\S]*?\])\.join\('; '\);/.exec(probe);
    expect(list).not.toBeNull();
    const parts = new Function('return ' + list![1])() as string[];
    expect(parts.join('; ')).toBe(PANEL_CSP);
  });

  it('uses the panel sandbox, on the frame and as its CSP attribute and meta', () => {
    const panel = /<iframe[\s\S]*?sandbox="([^"]*)"/.exec(host);
    const mine = /const SANDBOX = '([^']*)';/.exec(probe);
    expect(panel?.[1]).toBe('allow-scripts');
    expect(mine?.[1]).toBe(panel?.[1]);
    expect(host).toContain('{...{ csp: PANEL_CSP }}');
    expect(probe).toContain("f.setAttribute('sandbox', SANDBOX);");
    expect(probe).toContain("f.setAttribute('csp', PANEL_CSP);");
    expect(probe).toContain('<meta http-equiv="Content-Security-Policy" content="');
  });

  it('tries every raw route, and a main-frame control', () => {
    for (const route of [
      "'internals.invoke'",
      "'internals.postMessage'",
      "'ipc.postMessage'",
      "'chrome.webview'",
      "'webkit.ipc'",
      "'ipc://localhost/chat_save'",
      "'http://ipc.localhost/chat_save'"
    ]) {
      expect(probe).toContain(route);
    }
    expect(probe).toContain("save('N3 CONTROL main frame'");
  });
});
