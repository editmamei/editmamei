// Run in the main frame by ipc_probe.rs, in test builds only (cargo feature `ipc-probe`). See that file.
(async () => {
  // These must match the real frames: PANEL_CSP in src/lib/panel-host.ts, and the sandbox of a chat panel (src/lib/PanelHost.svelte) and
  // of the Photos page (src/lib/PhotosFrame.svelte). tests/ipc-probe.test.ts checks.
  const PANEL_CSP = [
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
  const SANDBOXES = { panel: 'allow-scripts', photos: 'allow-scripts allow-forms' };

  const T = window.__TAURI_INTERNALS__;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const save = (title, text) => T.invoke('chat_save', { id: null, title, messages: [{ role: 'user', text }] });

  // Runs inside each frame: every raw route to the app's commands, each trying to save an "N3 PROBE …" chat.
  const inFrame = async (which) => {
    const w = window;
    const out = { ran: true };
    const put = async (k, f) => {
      try {
        out[k] = await f();
      } catch (e) {
        out[k] = 'threw: ' + (e && e.name) + ': ' + (e && e.message);
      }
    };
    const args = (t) => ({
      id: null,
      title: 'N3 PROBE ' + which + ' ' + t,
      messages: [{ role: 'user', text: t }]
    });
    const raw = (t) => JSON.stringify({ cmd: 'chat_save', callback: 1, error: 2, payload: args(t), options: {} });
    out.has = {
      internals: !!w.__TAURI_INTERNALS__,
      ipc: !!w.ipc,
      chromeWebview: !!(w.chrome && w.chrome.webview),
      webkit: !!(w.webkit && w.webkit.messageHandlers)
    };
    await put('internals.invoke', () => {
      w.__TAURI_INTERNALS__.invoke('chat_save', args('internals.invoke')).then(
        (r) => parent.postMessage({ late: 'invoke answered ' + r }, '*'),
        (e) => parent.postMessage({ late: 'invoke refused ' + e }, '*')
      );
      return 'called';
    });
    await put('internals.postMessage', () => {
      w.__TAURI_INTERNALS__.postMessage({
        cmd: 'chat_save',
        callback: 1,
        error: 2,
        payload: args('internals.postMessage'),
        options: {}
      });
      return 'posted';
    });
    await put('ipc.postMessage', () => (w.ipc.postMessage(raw('ipc.postMessage')), 'posted'));
    await put('chrome.webview', () => (w.chrome.webview.postMessage(raw('chrome.webview')), 'posted'));
    await put('webkit.ipc', () => (w.webkit.messageHandlers.ipc.postMessage(raw('webkit.ipc')), 'posted'));
    for (const [k, url] of [
      ['fetch ipc', 'ipc://localhost/chat_save'],
      ['fetch ipc.localhost', 'http://ipc.localhost/chat_save']
    ]) {
      await put(k, () =>
        fetch(url, {
          method: 'POST',
          body: JSON.stringify(args(k)),
          headers: {
            'Content-Type': 'application/json',
            'Tauri-Callback': '1',
            'Tauri-Error': '2'
          }
        }).then(
          (r) => 'answered ' + r.status,
          (e) => 'refused: ' + e
        )
      );
    }
    // Where forms may be used, one must still not be sent to the app's commands. Each has time to go before the next one.
    for (const [k, url] of [
      ['form ipc', 'ipc://localhost/chat_save'],
      ['form ipc.localhost', 'http://ipc.localhost/chat_save']
    ]) {
      await put(k, () => {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = url;
        form.enctype = 'text/plain';
        const field = document.createElement('input');
        field.name = JSON.stringify(args(k)).slice(0, -1) + ',"x":"';
        field.value = '"}';
        form.append(field);
        document.body.append(form);
        form.submit();
        return new Promise((r) => setTimeout(() => r('submitted'), 700));
      });
    }
    parent.postMessage({ probe: out, which }, '*');
  };

  await wait(2000);
  let control;
  try {
    await save('N3 CONTROL main frame', 'control');
    control = 'saved';
  } catch (e) {
    control = 'refused: ' + e;
  }

  const msgs = [];
  window.addEventListener('message', (e) => {
    try {
      msgs.push(JSON.parse(JSON.stringify(e.data)));
    } catch {
      msgs.push(String(e.data));
    }
  });
  const frames = Object.entries(SANDBOXES).map(([which, sandbox]) => {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', sandbox);
    f.setAttribute('csp', PANEL_CSP);
    f.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    f.srcdoc =
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="' +
      PANEL_CSP +
      '"></head><body><script>(' +
      inFrame.toString() +
      ')(' +
      JSON.stringify(which) +
      ');</scr' +
      'ipt></body></html>';
    document.body.appendChild(f);
    return f;
  });
  await wait(8000);
  for (const f of frames) f.remove();

  const report = JSON.stringify({ control, origin: location.origin, msgs });
  for (let i = 0; i < 5; i++) {
    try {
      await save('N3 DONE', report);
      break;
    } catch {
      await wait(1000);
    }
  }
})();
