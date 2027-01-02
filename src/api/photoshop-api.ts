import { Logger } from '../utils/logger.js';
import { holdDocument } from '../core/steady-document.js';
import { PhotoshopConnection } from '../platform/connection.js';
import { FULL_NOTE } from '../platform/restart-notice.js';

export interface PhotoshopAPI {
  /**
   * Run a script in Photoshop, wrapped in the standard preamble and postamble.
   *
   * `timeoutMs` raises the platform runner's default budget for this one call —
   * used by handlers that legitimately run long, such as an annotated preview
   * over a deep layer stack.
   */
  executeScript(script: string, timeoutMs?: number): Promise<unknown>;
}

export class PhotoshopAPIFactory {
  private logger: Logger;
  private connection: PhotoshopConnection;

  constructor(connection: PhotoshopConnection) {
    this.logger = new Logger('PhotoshopAPIFactory');
    this.connection = connection;
  }

  async createAPI(): Promise<PhotoshopAPI> {
    // AWAIT detection rather than reading whatever happens to be cached.
    //
    // This is the FIRST gate every runScript call passes, so it — not
    // connection.executeScript — is where a boot race actually surfaces. Boot
    // fires session.initialize() without awaiting it (the boot-ordering
    // invariant), so a tool call arriving in that window used to find
    // getPhotoshopInfo() still null and fail with "Please detect Photoshop
    // first" even though detection completed moments later. Live 2026-07-30:
    // the first ps_ping of a session returned connected:false at 607ms and
    // succeeded on retry; `live-smoke call` failed ~28ms in while detection
    // finished ~670ms later. ensureDetected() is single-flight, so this awaits
    // the in-flight boot probe instead of starting a competing one.
    const info = await this.connection.ensureDetected();

    if (!info) {
      throw new Error(
        'Photoshop info not available — the local install could not be detected. ' +
          'Check that Photoshop is installed (set PHOTOSHOP_PATH to override detection).'
      );
    }

    // There is no branch to take here. External automation can only drive
    // ExtendScript: the alternative in-process scripting runtime is reachable
    // only from a plugin loaded inside Photoshop, never from outside it. The
    // factory shape is kept because it is where detection is awaited, not
    // because there is a choice to make.
    //
    // Debug rather than info: this used to fire at every call site — around a
    // hundred and eighty of them — at the default level, filling the diagnostic
    // ring buffer with a line per script that told a reader nothing.
    this.logger.debug(`Photoshop ${info.version} ready for scripting`);
    return new ExtendScriptPhotoshopAPI(this.connection);
  }
}

/**
 * A script whose numbers may be type sizes: it names a text item or the type units, or runs code that is not in it.
 * No `g` flag, so `.test()` keeps no state.
 */
const NEEDS_TYPE_UNITS = /textItem|typeUnits|\beval|#\s*include|@include/i;

/**
 * The one `PhotoshopAPI` implementation: wraps a caller's snippet in the
 * standard preamble and postamble and hands it to the connection.
 */
class ExtendScriptPhotoshopAPI implements PhotoshopAPI {
  private connection: PhotoshopConnection;

  constructor(connection: PhotoshopConnection) {
    this.connection = connection;
  }

  async executeScript(script: string, timeoutMs?: number): Promise<unknown> {
    const wrappedScript = this.wrapInErrorHandling(script);
    try {
      return await this.connection.executeScript(wrappedScript, timeoutMs);
    } catch (err) {
      // Photoshop can fail with no message at all, usually when a previous
      // modal or timeout left it in a bad state. That arrives here as an Error
      // with an empty message, and each tool handler then prefixes its own
      // "Error doing X: " onto nothing — leaving the caller with no idea what
      // went wrong or what to try next. Substituting a real message at this one
      // platform-agnostic chokepoint covers both platforms and every tool,
      // which per-tool guards never did. Deliberately generic: this layer does
      // not know which tool called it.
      const msg = err instanceof Error ? err.message : String(err);
      // RPC_E_SERVERCALL_RETRYLATER: Photoshop turned this script away before it ran. The ones before it may have run:
      // an edit is often several.
      if (/0x8001010A/i.test(msg)) {
        throw new Error(
          'Photoshop is busy: a dialog is open in it and waits for an answer, or it is still working on something. ' +
            'It took nothing more, and an edit that was under way may be done in part: look at the photo before you do it again. ' +
            'If it stays busy, someone has to answer the dialog on the computer.' +
            (msg.includes(FULL_NOTE) ? ` ${FULL_NOTE}` : ''),
          { cause: err }
        );
      }
      if (msg.trim().length === 0) {
        throw new Error(
          'Photoshop returned an empty error — the script failed with no message. ' +
            'This usually means PS is in a stuck/modal state (a leaked preview duplicate ' +
            'or a pending dialog from a prior timeout), or there is no active document. ' +
            'Check that a document is open and try once more; if it persists, dismiss any ' +
            'open Photoshop dialog.',
          { cause: err }
        );
      }
      throw err instanceof Error ? err : new Error(msg);
    }
  }

  private wrapInErrorHandling(script: string): string {
    // Photoshop's scripting runtime predates JSON and has no encoder of its
    // own, so the postamble carries a small one. Encoding in-script is what
    // lets every handler receive a real object in `structuredContent` instead
    // of parsing a stringified source representation on this side. Failures
    // leave through the marker line that `decodeScriptResult` turns back into
    // a thrown error.
    //
    // Return-value capture supports three patterns:
    //   1. Top-level `return X;` inside the script body (preferred for
    //      go-core-emitted snippets).
    //   2. Side-channel: setting `$.__mcp__ = value;` anywhere in the script,
    //      including from inside nested IIFEs. The wrapper reads and clears it.
    //   3. The executeCustomScript snippet auto-wraps bare IIFE expressions
    //      with `return ...;` so `(function(){...; return X;})();` also works.
    //
    // Ruler and type units are temporarily forced to pixels/points so that
    // every DOM API that accepts plain numbers (translate, textItem.size,
    // textItem.position, doc.crop bounds, etc.) behaves consistently
    // regardless of the user's Photoshop preferences. The user's original
    // preferences are restored in the finally block.
    //
    // They are written only when they have to change. While a type layer is
    // selected, a script that writes either preference more than once, even to
    // the value it has, makes Photoshop build its type controls again and leave
    // about 11 USER objects of the old ones behind. Windows gives a process
    // 10,000; near that, previews, copies and exports fail until Photoshop is
    // restarted. Type units matter only to text items, so a script that names
    // none leaves them alone, and __unitsBack restores with no type layer
    // selected.
    //
    // displayDialogs is forced to DialogModes.NO for the duration (Layer A of
    // the transport-resilience design). It suppresses the script-command
    // dialogs PS would otherwise raise — chiefly missing-font and ICC
    // color-profile-mismatch prompts — each of which blocks the synchronous
    // COM/AppleScript call until a human dismisses it, which the MCP client
    // can only see as a dropped connection.
    // It does NOT suppress app/OS-level modals (linked-asset, "disk changed",
    // license, GPU, rasterize warnings); those are Layer B's job. Restored in
    // finally so the user's interactive PS session is unchanged.
    return `
(function() {
  var __originalRulerUnits = null;
  var __originalTypeUnits = null;
  var __originalDisplayDialogs = null;
  var __switchedBack = false;
  try { __originalRulerUnits = app.preferences.rulerUnits; } catch (e) {}
  try { __originalTypeUnits = app.preferences.typeUnits; } catch (e) {}
  try { __originalDisplayDialogs = app.displayDialogs; } catch (e) {}

  try { $.__mcp__ = undefined; } catch (e) {}

  // Deselects the layers when one of them is a type layer, and returns their ids
  // to select again, or null when it left the selection alone. The history, a
  // selected path and the layers' visibility stay as they are. A layer with a
  // mask, or a single channel being edited, is left alone: selecting the layer
  // again can target its mask instead of its content.
  function __stepOffType() {
    var s = stringIDToTypeID;
    var ref = new ActionReference();
    ref.putProperty(s('property'), s('targetLayersIDs'));
    ref.putEnumerated(s('document'), s('ordinal'), s('targetEnum'));
    var desc = executeActionGet(ref);
    if (!desc.hasKey(s('targetLayersIDs'))) return null;
    var list = desc.getList(s('targetLayersIDs'));
    var ids = [];
    var type = false;
    for (var i = 0; i < list.count; i++) {
      var id = list.getReference(i).getIdentifier();
      var one = new ActionReference();
      one.putIdentifier(s('layer'), id);
      var layer = executeActionGet(one);
      if (layer.hasKey(s('hasUserMask')) && layer.getBoolean(s('hasUserMask'))) return null;
      if (layer.hasKey(s('hasVectorMask')) && layer.getBoolean(s('hasVectorMask'))) return null;
      if (layer.hasKey(s('textKey'))) type = true;
      ids.push(id);
    }
    if (!type) return null;
    var ch = new ActionReference();
    ch.putEnumerated(s('channel'), s('ordinal'), s('targetEnum'));
    if (executeActionGet(ch).getInteger(s('itemIndex')) !== -1) return null;
    var target = new ActionReference();
    target.putEnumerated(s('layer'), s('ordinal'), s('targetEnum'));
    var off = new ActionDescriptor();
    off.putReference(s('null'), target);
    executeAction(s('selectNoLayers'), off, DialogModes.NO);
    return ids;
  }

  function __stepBack(ids) {
    var s = stringIDToTypeID;
    var ref = new ActionReference();
    for (var i = 0; i < ids.length; i++) ref.putIdentifier(s('layer'), ids[i]);
    var desc = new ActionDescriptor();
    desc.putReference(s('null'), ref);
    desc.putBoolean(s('makeVisible'), false);
    executeAction(s('select'), desc, DialogModes.NO);
  }

  function __unitsBack() {
    var ruler = false;
    var type = false;
    try { ruler = __originalRulerUnits !== null && app.preferences.rulerUnits !== __originalRulerUnits; } catch (e) {}
    try { type = __originalTypeUnits !== null && app.preferences.typeUnits !== __originalTypeUnits; } catch (e) {}
    if (!ruler && !type) return;
    var ids = null;
    try { ids = app.documents.length ? __stepOffType() : null; } catch (e) {}
    try { if (ruler) app.preferences.rulerUnits = __originalRulerUnits; } catch (e) {}
    try { if (type) app.preferences.typeUnits = __originalTypeUnits; } catch (e) {}
    try { if (ids) __stepBack(ids); } catch (e) {}
  }

  // A layer's kind, for every snippet. Reading layer.kind throws "Internal
  // error" on adjustment layers the scripting DOM has no LayerKind for:
  // Clarity and Dehaze and Grain (Photoshop 27.3+, still so on 28.0). Those
  // read back from Action Manager as a string in the DOM's naming style, so
  // comparisons against LayerKind values stay false rather than throwing.
  function __kindOf(layer) {
    try { return layer.kind; } catch (e) {}
    try {
      var ref = new ActionReference();
      ref.putIdentifier(charIDToTypeID('Lyr '), layer.id);
      var desc = executeActionGet(ref);
      var adjs = charIDToTypeID('Adjs');
      var cls = '';
      if (desc.hasKey(adjs)) {
        var list = desc.getList(adjs);
        if (list.count > 0) cls = typeIDToStringID(list.getObjectType(0));
      }
      if (cls === 'clarity') return 'LayerKind.CLARITYDEHAZE';
      if (cls === 'grainAdjustment') return 'LayerKind.GRAIN';
      if (desc.getInteger(stringIDToTypeID('layerKind')) === 2) return 'LayerKind.ADJUSTMENT';
    } catch (e2) {}
    return 'LayerKind.UNKNOWN';
  }

  function __activeId() {
    try { return app.documents.length ? app.activeDocument.id : null; } catch (e) { return null; }
  }

  // In-script JSON encoder. ExtendScript Photoshop has no JSON object, so
  // we walk the result tree ourselves. Handles strings (with escape),
  // numbers, booleans, null/undefined, arrays, and plain objects. Cycles
  // and very deep nesting are capped via __depth to avoid stack overflow
  // on pathological inputs.
  //
  // Everything outside printable ASCII is escaped as a JSON u-escape, not
  // just the control range. ASCII-only output survives any transport
  // encoding, so a layer Photoshop named itself in a non-English UI (say
  // 'Farbfuellung 1' spelled with the u-umlaut) reaches the caller exactly,
  // whatever code page sits between Photoshop and this process, and naming it
  // back at us finds it. The escape is valid JSON and JSON.parse restores the
  // exact character, so the round trip is lossless rather than merely legible. Every outcome the script itself
  // produces routes through here, errors included, so this covers messages as
  // well as values. It does NOT cover the Windows runner's own COM failures
  // (editmamei-core com prints those straight to stdout), nor raw
  // non-ASCII in a snippet's own source text. That is the runners' job, in the
  // script file: Windows writes a byte-order mark (encodeScriptFile in
  // windows-runner.ts), macOS escapes to ASCII (asciiScript in utils/jsx.ts).
  function __mcpJsonEncode(v, __depth) {
    if (__depth === undefined) __depth = 0;
    if (__depth > 32) return '"<<truncated:max-depth>>"';
    if (v === null || v === undefined) return 'null';
    var t = typeof v;
    if (t === 'string') {
      var s = '';
      for (var i = 0; i < v.length; i++) {
        var c = v.charAt(i);
        var cc = v.charCodeAt(i);
        if (c === '\\\\') s += '\\\\\\\\';
        else if (c === '"') s += '\\\\"';
        else if (c === '\\n') s += '\\\\n';
        else if (c === '\\r') s += '\\\\r';
        else if (c === '\\t') s += '\\\\t';
        else if (c === '\\b') s += '\\\\b';
        else if (c === '\\f') s += '\\\\f';
        else if (cc < 32 || cc > 126) {
          var hex = cc.toString(16);
          while (hex.length < 4) hex = '0' + hex;
          s += '\\\\u' + hex;
        }
        else s += c;
      }
      return '"' + s + '"';
    }
    if (t === 'number') return (isFinite(v) ? String(v) : 'null');
    if (t === 'boolean') return v ? 'true' : 'false';
    if (v instanceof Array) {
      var arr = [];
      for (var j = 0; j < v.length; j++) arr.push(__mcpJsonEncode(v[j], __depth + 1));
      return '[' + arr.join(',') + ']';
    }
    // Plain object — enumerate own properties.
    var parts = [];
    for (var k in v) {
      try {
        if (v.hasOwnProperty(k)) {
          parts.push(__mcpJsonEncode(String(k), __depth + 1) + ':' + __mcpJsonEncode(v[k], __depth + 1));
        }
      } catch (e) {
        // skip property that throws on access
      }
    }
    return '{' + parts.join(',') + '}';
  }

  try {
    try { if (__originalRulerUnits !== Units.PIXELS) app.preferences.rulerUnits = Units.PIXELS; } catch (e) {}
    ${NEEDS_TYPE_UNITS.test(script) ? 'try { if (__originalTypeUnits !== TypeUnits.POINTS) app.preferences.typeUnits = TypeUnits.POINTS; } catch (e) {}' : ''}
    try { app.displayDialogs = DialogModes.NO; } catch (e) {}

    ${holdDocument()}
    var result = (function() {
      ${script}
    })();

    if (typeof result === 'undefined' || result === null) {
      try {
        if (typeof $.__mcp__ !== 'undefined' && $.__mcp__ !== null) {
          result = $.__mcp__;
          $.__mcp__ = undefined;
        }
      } catch (e) {}
    }

    // Every outcome leaves inside an envelope, so the value a script returned
    // is never confused with how it ended. A script that legitimately returns
    // a string beginning with the failure marker used to come back as a thrown
    // error; inside an envelope it round-trips untouched.
    return __mcpJsonEncode({ __em: 1, ok: true, value: result, active: __activeId(), switchedBack: __switchedBack });
  } catch (error) {
    // Photoshop's error carries more than a message. Passing the number and
    // line through means a failure can be identified rather than string-matched
    // on prose that changes between releases and locales.
    var __message = '';
    try { __message = (error && error.message) ? String(error.message) : String(error); } catch (e) { __message = 'unreadable error'; }
    var __number = null;
    try { if (error && typeof error.number === 'number') __number = error.number; } catch (e) {}
    var __line = null;
    try { if (error && typeof error.line === 'number') __line = error.line; } catch (e) {}
    return __mcpJsonEncode({
      __em: 1,
      ok: false,
      error: { message: __message, number: __number, line: __line },
      active: __activeId(),
      switchedBack: __switchedBack
    });
  } finally {
    __unitsBack();
    try { if (__originalDisplayDialogs !== null) app.displayDialogs = __originalDisplayDialogs; } catch (e) {}
  }
})();
    `.trim();
  }
}
