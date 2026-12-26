import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@editmamei/utils/logger.ts';
import {
  SessionLog,
  SESSION_LOG_SCHEMA_VERSION,
  generateSessionId,
  redactHomedirIn,
  classifyError,
  computeResultBytes,
  jsonEscapedLength,
  ERROR_CLASS_TABLE,
  ALL_ERROR_CLASSES,
  NO_ERROR_TEXT_CLASS,
  type SessionLogMetaEntry,
  type SessionLogCallEntry,
} from '@editmamei/utils/session-log.ts';
import { ToolRegistry } from '@editmamei/core/tool-registry.ts';
import { PHOTOSHOP_SETTLE_TIMEOUT_MS } from '@editmamei/utils/operation-timeouts.ts';
import { createGimpDocumentTools } from '@editmamei/tools/gimp-document-tools.ts';
import { makeGimpBackend } from '../fixtures/fake-gimp-session.ts';

// Wrap `open` (not the other fs/promises functions this file also uses
// directly, like mkdtemp/readFile/rm/stat) so the "held handle" tests below
// can assert exactly how many times it was called, while every fs
// operation — including SessionLog's own mkdir/open calls — still runs for
// real against the temp dirs created per test.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function readAllLines(path: string): Promise<unknown[]> {
  const raw = await readFile(path, 'utf8');
  return raw
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

async function readCallLines(path: string): Promise<SessionLogCallEntry[]> {
  const all = await readAllLines(path);
  return all.filter((e): e is SessionLogCallEntry => (e as { type: string }).type === 'call');
}

async function readMetaLines(path: string): Promise<SessionLogMetaEntry[]> {
  const all = await readAllLines(path);
  return all.filter((e): e is SessionLogMetaEntry => (e as { type: string }).type === 'meta');
}

// ─────────────────────────────────────────────────────────────────────────────
// Schema version pin. Bumping it should be an explicit, reviewable change —
// readers branch on this value to detect breaking shape changes.
// ─────────────────────────────────────────────────────────────────────────────

describe('SESSION_LOG_SCHEMA_VERSION', () => {
  it('is 2 today', () => {
    expect(SESSION_LOG_SCHEMA_VERSION).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// generateSessionId
// ─────────────────────────────────────────────────────────────────────────────

describe('generateSessionId', () => {
  it('produces an ISO-ish, filesystem-safe identifier with a random suffix', () => {
    const id = generateSessionId(new Date('2026-05-27T17:38:19.815Z'));
    expect(id).toMatch(/^2026-05-27T17-38-19Z-[0-9a-f]{4}$/);
  });

  it('two consecutive IDs at the same instant differ', () => {
    const now = new Date();
    const a = generateSessionId(now);
    const b = generateSessionId(now);
    expect(a).not.toBe(b);
  });

  it('contains no colon or dot (safe for Windows filenames)', () => {
    const id = generateSessionId(new Date());
    expect(id).not.toContain(':');
    expect(id).not.toContain('.');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// classifyError
// ─────────────────────────────────────────────────────────────────────────────

describe('classifyError', () => {
  it('returns null when no error (success case)', () => {
    expect(classifyError(undefined)).toBeNull();
  });

  it('classifies schema_validation errors', () => {
    expect(classifyError('Validation failed: field required')).toBe('schema_validation');
    expect(classifyError('required field missing')).toBe('schema_validation');
    expect(classifyError('must be string type')).toBe('schema_validation');
    expect(classifyError('invalid input provided')).toBe('schema_validation');
  });

  it('classifies layer_not_found errors', () => {
    expect(classifyError('layer "Background" not found')).toBe('layer_not_found');
    expect(classifyError('no layer named Retouching')).toBe('layer_not_found');
  });

  it('classifies ps_command_unavailable errors', () => {
    expect(classifyError('command not currently available')).toBe('ps_command_unavailable');
  });

  it('classifies ps_modal_blocking errors', () => {
    expect(classifyError('modal dialog is open')).toBe('ps_modal_blocking');
    expect(classifyError('blocked by modal')).toBe('ps_modal_blocking');
    expect(classifyError('Photoshop modal is blocking')).toBe('ps_modal_blocking');
  });

  it('classifies ps_not_running errors', () => {
    expect(classifyError('CreateObject failed')).toBe('ps_not_running');
    expect(classifyError('Photoshop is not running')).toBe('ps_not_running');
    expect(classifyError('cannot connect to Photoshop')).toBe('ps_not_running');
    expect(classifyError('connection failed to establish')).toBe('ps_not_running');
  });

  // The end of the message is Windows' own text, whose words other rows match.
  it.each([
    'Class not registered (0x80040154)',
    'Invalid class string (0x800401F3)',
    'Server execution failed (0x80080005)',
  ])('classifies a failed attach on Windows as ps_not_running: %s', (reason) => {
    expect(
      classifyError(`Error activating document: could not attach to Photoshop over COM - ${reason}`)
    ).toBe('ps_not_running');
  });

  it('classifies a call Photoshop turned away as ps_busy', () => {
    expect(
      classifyError(
        'Photoshop is busy: a dialog is open in it and waits for an answer, or it is still working on something.'
      )
    ).toBe('ps_busy');
  });

  it('classifies a missing document as no_document, whatever the documents are called', () => {
    for (const message of [
      'No document is open in Photoshop',
      'No documents are open in Photoshop',
      'No open document matches id 5. Open documents: ',
      'No open document matches name "invalid.jpg". Open documents: timed out.psd, must be type.psd',
    ]) {
      expect(classifyError(`Error activating document: ${message}`)).toBe('no_document');
    }
  });

  it('classifies a generic Photoshop error by the preview step it names', () => {
    const general = 'Error rendering preview: General Photoshop error occurred.';
    const at = (step: string) =>
      classifyError(`${general} (preview step: ${step}; mode RGB, depth SIXTEEN)`);
    expect(at('copy')).toBe('preview_copy_failed');
    expect(at('resize')).toBe('preview_resize_failed');
    expect(at('save')).toBe('preview_save_failed');
    expect(at('crop')).toBe('ps_general_error');
    expect(
      classifyError('Allgemeiner Photoshop-Fehler. (preview step: crop; mode RGB, depth EIGHT)')
    ).toBe('ps_general_error');
  });

  it('classifies timeout errors', () => {
    expect(classifyError('timed out')).toBe('timeout');
    expect(classifyError('Script execution timeout exceeded')).toBe('timeout');
    expect(classifyError('exceeded 1024 bytes')).toBe('timeout');
  });

  // Phase 3a (2026-07): run-child.ts's reworded timeout message still names a
  // modal dialog as one POSSIBLE cause (alongside a genuinely slow
  // operation), so it would still match the ps_modal_blocking pattern on the
  // word "modal" alone. This pins the deliberate reclassification: a message
  // that is BOTH a timeout AND mentions modal wording classifies as
  // 'timeout', not 'ps_modal_blocking' — the investigated incident was a
  // plain slow Camera Raw open, not a modal, and modal *detection* doesn't
  // exist in this product. A message that reports a modal WITHOUT also being
  // a timeout (the case pinned above) still classifies ps_modal_blocking.
  it('classifies a reworded timeout message that also mentions a modal dialog as timeout, not ps_modal_blocking', () => {
    const message =
      'Script execution timeout after 30000ms (editmamei-core com). The child process was killed, ' +
      'but Photoshop runs as a separate process and may have kept executing — the operation could ' +
      "still have completed. Check Photoshop's actual state before retrying. Common causes: a " +
      "genuinely slow operation (e.g. a large RAW file's first Camera Raw engine init) exceeding the " +
      'timeout, or a modal dialog open in Photoshop (license, missing font, GPU init, "Discard?" ' +
      'prompt) — dismiss it if present.';
    expect(classifyError(message)).toBe('timeout');
  });

  // The go-core throws `'Layer not found: ' + name` — colon AFTER "not
  // found", nothing between "layer" and "not found". The pre-Go-migration
  // pattern (`/layer .* not found/`) required the name BETWEEN them, so every
  // real engine miss classified as 'other'. These pin the engine's actual
  // wording, including the tool-handler wrapper it always arrives in.
  it('classifies the go-core "Layer not found:" wording, not just the legacy shape', () => {
    expect(classifyError('Layer not found: Curves 1')).toBe('layer_not_found');
    expect(classifyError('Error selecting layer: Layer not found: sky')).toBe('layer_not_found');
    expect(classifyError('layer_to_move not found: Retouch')).toBe('layer_not_found');
    expect(classifyError('target_layer_name not found: Base')).toBe('layer_not_found');
  });

  // The engine appends the available names so the caller can recover without a
  // round trip through ps_read_scene. Those names are USER data — the class must
  // come from the engine's wording, never from what someone named a layer.
  it('classifies a not-found error that lists the available names', () => {
    expect(
      classifyError('Layer not found: Curves 1. Have: Background, Curves 2, dodge-burn, sky-mask')
    ).toBe('layer_not_found');
    expect(
      classifyError('Error selecting layer: Layer not found: sky. Have: Background (+11 more)')
    ).toBe('layer_not_found');
    expect(classifyError('Group not found: Effects. Have: (no groups)')).toBe('group_not_found');
    expect(classifyError('Layer not found: x. Have: (none)')).toBe('layer_not_found');
    expect(
      classifyError('layer_to_move not found: Retouch. Have: Background, Sky Stack (+2 more)')
    ).toBe('layer_not_found');
    expect(classifyError('target_layer_name not found: Base. Have: Background, Overlay')).toBe(
      'layer_not_found'
    );
  });

  it('is not swayed by layer names that read like other error classes', () => {
    expect(
      classifyError('Layer not found: Curves 1. Have: invalid crop guide, must be dodged')
    ).toBe('layer_not_found');
    expect(
      classifyError('Group not found: Effects. Have: unsupported fx, out of bounds marks')
    ).toBe('group_not_found');
    expect(classifyError('Layer not found: sky. Have: no active document, make a selection')).toBe(
      'layer_not_found'
    );
    // A layer whose NAME is a timeout/modal cause word must not become that class.
    expect(classifyError('Layer not found: sky. Have: modal dialog test, timed out backup')).toBe(
      'layer_not_found'
    );
  });

  // ── Perception pipeline classes ────────────────────────────────────────────
  //
  // ps_read_scene funnels every failure through one wrapper, so its class comes
  // entirely from the cause text. Before these rows the whole perception
  // pipeline landed in `other` — or worse, in a confidently wrong class, because
  // the messages quote a decoder / the ONNX runtime / the OS, whose wording
  // collides with the ordinary-English input-tier vocabulary.
  //
  // Every string below is the REAL message from the throw site named in the
  // comment, not a paraphrase — a pin against a message we invented would pass
  // while the field kept reporting `other`.
  it('classifies a failed perception export', () => {
    // detect-active-doc.ts: the export is read_scene's first step.
    expect(classifyError('JPEG saveAs reported success but no file at C:/Temp/detect.jpg')).toBe(
      'perception_export_failed'
    );
    expect(
      classifyError('Error reading scene: JPEG saveAs reported success but no file at /tmp/d.jpg')
    ).toBe('perception_export_failed');
  });

  it('classifies a decode failure by the DECODER, not by the word "Invalid" in its message', () => {
    // runtime.ts. The old table sent this to `invalid_argument` on "Invalid SOS
    // parameters" — third-party wording read as a caller mistake.
    expect(classifyError('failed to decode JPEG at C:/t/d.jpg: Invalid SOS parameters')).toBe(
      'image_decode_failed'
    );
    expect(classifyError('failed to decode JPEG buffer: unsupported marker')).toBe(
      'image_decode_failed'
    );
    // The specific trap, stated directly.
    expect(classifyError('failed to decode JPEG at x: Invalid SOS parameters')).not.toBe(
      'invalid_argument'
    );
  });

  it('classifies a detection-runtime failure as OUR runtime, not a Photoshop op', () => {
    // Blaming ps_op_failed for a Node-side model problem sends debugging at
    // Photoshop, which is the wrong place entirely.
    //
    // The package is onnxruntime-WEB. An earlier draft of this test pinned
    // "Cannot find module onnxruntime-node", which nothing in this tree can
    // produce — a pin against an invented message passes forever and proves
    // nothing, which is precisely the failure the table's own comment warns of.
    expect(classifyError('Cannot find module onnxruntime-web')).toBe('detection_unavailable');
    expect(classifyError('ONNX Runtime error: failed to load model')).toBe('detection_unavailable');
    expect(classifyError('ONNX Runtime error: failed to load model')).not.toBe('ps_op_failed');
  });

  it('classifies OS file-IO codes, case-sensitively', () => {
    expect(classifyError("ENOENT: no such file or directory, open 'C:/t/detect.jpg'")).toBe(
      'file_io'
    );
    expect(classifyError('EBUSY: resource busy or locked')).toBe('file_io');
    expect(classifyError('EACCES: permission denied')).toBe('file_io');
    // Lowercase prose must NOT trip it — the codes are uppercase by convention
    // and a case-insensitive match would fire on ordinary sentences.
    expect(classifyError('the layer eperm was renamed')).not.toBe('file_io');
  });

  it('leaves the perception classes behind a more specific target-not-found match', () => {
    // Ordering: the not-found tier still wins, so a missing LUT that happens to
    // mention a path does not become file_io.
    expect(classifyError('LUT not found: C:/luts/teal.cube')).toBe('file_not_found');
  });

  // `/layer.*not found/` spanned the whole message, so any wrapper mentioning a
  // layer stole the more specific class from the tail.
  it('does not let a wrapper that mentions a layer steal a more specific not-found class', () => {
    expect(classifyError('Error applying layer style: Font not found: Futura')).toBe(
      'font_not_found'
    );
    expect(classifyError('Error setting layer: Displacement map not found: ripple.psd')).toBe(
      'file_not_found'
    );
    expect(classifyError('Error saving layer mask: No path named cutline')).toBe('path_not_found');
  });

  it('classifies app/session-state guards', () => {
    expect(
      classifyError(
        'Error creating layer: Photoshop info not available. Please detect Photoshop first.'
      )
    ).toBe('ps_not_detected');
    expect(classifyError('Error selecting layer: No active document')).toBe('no_document');
    expect(classifyError('No document is open in Photoshop. Open an image first.')).toBe(
      'no_document'
    );
    expect(classifyError('No active layer')).toBe('no_active_layer');
    expect(classifyError('Document has no layers')).toBe('no_active_layer');
    expect(classifyError('No active selection to feather')).toBe('no_selection');
    expect(
      classifyError('Content-Aware Fill requires an active selection. Make a selection first.')
    ).toBe('no_selection');
  });

  it('classifies the target-not-found family', () => {
    expect(classifyError('Group not found: Effects')).toBe('group_not_found');
    expect(classifyError('Channel not found: luminosity (have: Red, Green, Blue)')).toBe(
      'channel_not_found'
    );
    expect(classifyError('No alpha channel named mask-stash')).toBe('channel_not_found');
    expect(classifyError('No path named cutline')).toBe('path_not_found');
    expect(
      classifyError('No work path to save. Create one with op=create_from_selection first.')
    ).toBe('path_not_found');
    expect(classifyError('Font not found: Futura')).toBe('font_not_found');
    expect(classifyError('Image file not found: input.jpg')).toBe('file_not_found');
    expect(classifyError('Color Lookup: LUT not found: teal.cube')).toBe('file_not_found');
    expect(classifyError('Displacement map not found: ripple.psd')).toBe('file_not_found');
    expect(classifyError('No face mesh resolved in the active document — nothing to select.')).toBe(
      'face_not_found'
    );
  });

  it('classifies layer-state preconditions', () => {
    expect(
      classifyError(
        'Cannot apply layer style to a background layer. Convert it to a normal layer first.'
      )
    ).toBe('background_layer');
    expect(classifyError('Could not promote background layer: locked')).toBe('background_layer');
    expect(classifyError('brush-stroke: active layer is locked. Unlock before stroking.')).toBe(
      'layer_locked'
    );
    expect(classifyError('Cannot fill a fully locked layer: Base')).toBe('layer_locked');
    expect(classifyError('Shadows/Highlights requires a pixel layer (kind=adjustment)')).toBe(
      'wrong_layer_kind'
    );
    expect(classifyError('Active layer is not a text layer')).toBe('wrong_layer_kind');
    expect(
      classifyError('new_via_copy requires a Smart Object layer (active layer kind is normal)')
    ).toBe('wrong_layer_kind');
  });

  it('classifies engine argument rejections as invalid_argument', () => {
    expect(classifyError('Unknown adjustment type: vibrancy')).toBe('invalid_argument');
    expect(classifyError('Unknown blend mode: overlaid')).toBe('invalid_argument');
    expect(classifyError('Invalid position. Use: ABOVE, BELOW, TOP, or BOTTOM')).toBe(
      'invalid_argument'
    );
    expect(classifyError('Feather radius must be > 0; got -2')).toBe('invalid_argument');
    expect(classifyError('History state index out of bounds: 99')).toBe('invalid_argument');
    expect(classifyError('Illegal Argument')).toBe('invalid_argument');
    // "unknown" without the "Unknown <noun>:" shape is NOT an argument
    // rejection — PS's own "unknown error" must stay out of this class.
    expect(classifyError('An unknown error occurred')).toBe('other');
  });

  it('classifies missing required arguments as schema_validation', () => {
    expect(classifyError('Error selecting layer: Missing required argument: name')).toBe(
      'schema_validation'
    );
  });

  it('classifies PS-native outcomes', () => {
    expect(
      classifyError(
        'Error executing custom script: General Photoshop error occurred. This functionality may not be available in this version of Photoshop.'
      )
    ).toBe('ps_general_error');
    expect(classifyError('Error executing custom script: No such element')).toBe(
      'ps_no_such_element'
    );
    expect(classifyError('Layer visibility write did not verify: requested true, got false')).toBe(
      'write_not_verified'
    );
    expect(
      classifyError(
        'Select Sky returned no result. PS does not distinguish between the AI model being unavailable and no sky.'
      )
    ).toBe('ai_selection_no_result');
  });

  // The empty-envelope synthetics narrate several possible causes by name
  // (a modal, "a prior timeout", "no active document"). The envelope being
  // empty is the one thing actually KNOWN, so the phrase rule sits first in
  // the table — these pin that none of the narrated cause-words steal it.
  it('classifies the empty-envelope synthetics as ps_empty_error despite the cause words they narrate', () => {
    const envelope =
      'Photoshop returned an empty error — the script failed with no message. ' +
      'This usually means PS is in a stuck/modal state (a leaked preview duplicate ' +
      'or a pending dialog from a prior timeout), or there is no active document. ' +
      'Check that a document is open and try once more; if it persists, dismiss any ' +
      'open Photoshop dialog.';
    expect(classifyError(envelope)).toBe('ps_empty_error');
  });

  it('classifies a wrapper prefix with an empty PS cause as ps_empty_error, a non-empty one by its tail', () => {
    expect(classifyError('Error deselecting: ')).toBe('ps_empty_error');
    expect(classifyError('Stamp Visible failed: ')).toBe('ps_empty_error');
    expect(classifyError('Magic Wand failed: doc.magicWandSelect is not a function')).toBe(
      'ps_op_failed'
    );
    // The PS-native tail is more diagnostic than the "<op> failed:" wrapper.
    expect(
      classifyError(
        'Select Subject failed: The command "Select Subject" is not currently available.'
      )
    ).toBe('ps_command_unavailable');
  });

  it('classifies the post-timeout refusal as ps_busy_after_timeout, not timeout or a modal', () => {
    // connection.ts settleAfterTimeout's real message, and as a tool handler wraps it.
    const refusal =
      `Photoshop did not answer within ${PHOTOSHOP_SETTLE_TIMEOUT_MS}ms: an earlier script ` +
      'timed out and may still be working, or a dialog may be open. This call did not run. ' +
      'Try again once Photoshop is free.';
    expect(classifyError(refusal)).toBe('ps_busy_after_timeout');
    expect(classifyError(`Error getting preview: ${refusal}`)).toBe('ps_busy_after_timeout');
    // The timeout that caused it keeps its own class.
    expect(classifyError('Script execution timeout after 30000ms')).toBe('timeout');
  });

  it('returns other for unrecognized errors', () => {
    expect(classifyError('some weird error')).toBe('other');
    expect(classifyError('')).toBe('other');
  });

  // Every string below is the REAL message shape from the throw site named
  // in its comment, not a paraphrase. The discriminator VALUE in the first
  // two is swapped for a placeholder since the pattern must not care what
  // the value was, only the message's structure.
  it('classifies recurring shapes not covered by the earlier tiers', () => {
    // unknownDiscriminator() (tool-helpers.ts) — shared by every
    // consolidated dispatcher's unknown type/op/mode rejection.
    expect(
      classifyError(
        'Error: unknown filter type "X". Allowed: gaussian_blur, motion_blur, lens_blur, radial_blur, sharpen, smart_sharpen, noise, reduce_noise, high_pass, pixelate, distort, displace, oil_paint.'
      )
    ).toBe('unknown_discriminator');
    expect(
      classifyError('Error: unknown inspect target "X". Allowed: metadata, layer_tree, history.')
    ).toBe('unknown_discriminator');
    // A short kind/value pair still classifies the same way, not by luck of
    // fitting under invalid_argument's 30-char cap.
    expect(classifyError('Error: unknown op "x". Allowed: a, b.')).toBe('unknown_discriminator');
    // A long value: the pattern matches the quoted value with `[^"]*`, not a
    // length count, so it terminates on the real closing quote no matter how
    // long an LLM's passed value is. A fixed bound here would reopen the gap.
    expect(
      classifyError(
        'Error: unknown filter type "' +
          'a'.repeat(85) +
          '". Allowed: gaussian_blur, motion_blur, sharpen.'
      )
    ).toBe('unknown_discriminator');

    // Photoshop's own message from a histogram read on a non-composite
    // channel (region-precompute.ts) — a visibility STATE, not a missing
    // channel.
    expect(classifyError('You can only get a histogram for visible channels.')).toBe(
      'channel_not_visible'
    );

    // ExtendScript's ReferenceError shape for an undefined global.
    expect(classifyError('Error executing custom script: JSON is undefined')).toBe(
      'extendscript_reference_error'
    );
    expect(classifyError('Error converting image mode: HalftoneScreenShape is undefined')).toBe(
      'extendscript_reference_error'
    );
    // A trailing newline (a transport layer's own line terminator) must not
    // demote this to `other` — the pattern allows trailing whitespace rather
    // than relying on the `m` flag (which would also match before an
    // INTERIOR newline, not just a trailing one).
    expect(classifyError('Error executing custom script: JSON is undefined\n')).toBe(
      'extendscript_reference_error'
    );
    // Must classify by its OWN class, not steal a wrapper that merely ends
    // near the word "undefined" — the real go-core wording is "after 1
    // retry", singular.
    expect(
      classifyError(
        'Layer opacity write did not verify: requested 50 (expected readback 50), actual undefined (after 1 retry)'
      )
    ).toBe('write_not_verified');
  });

  it('ERROR_CLASS_TABLE has all expected classes', () => {
    const classes = ERROR_CLASS_TABLE.map((e) => e.errorClass);
    expect(classes).toContain('schema_validation');
    expect(classes).toContain('layer_not_found');
    expect(classes).toContain('ps_command_unavailable');
    expect(classes).toContain('ps_modal_blocking');
    expect(classes).toContain('ps_not_running');
    expect(classes).toContain('timeout');
    expect(classes).toContain('ps_busy_after_timeout');
    // Perception pipeline (2026-08-25).
    expect(classes).toContain('perception_export_failed');
    expect(classes).toContain('image_decode_failed');
    expect(classes).toContain('detection_unavailable');
    expect(classes).toContain('file_io');
    expect(classes).toContain('unknown_discriminator');
    expect(classes).toContain('channel_not_visible');
    expect(classes).toContain('extendscript_reference_error');
    // ps_sequence refusing the whole call before any step runs.
    for (const c of [
      'sequence_step_count',
      'sequence_unknown_tool',
      'sequence_rollback_unsafe',
      'sequence_step_not_allowed',
      'sequence_bad_shape',
    ]) {
      expect(classes).toContain(c);
    }
  });

  // ALL_ERROR_CLASSES, not just ERROR_CLASS_TABLE — NO_ERROR_TEXT_CLASS is a
  // sentinel assigned outside the table (append() falls back to it directly)
  // and must satisfy the same wire contract even though it never appears as
  // a regex here.
  it('every class token, table AND sentinel, satisfies the telemetry server error_class contract', () => {
    expect(ALL_ERROR_CLASSES).toContain(NO_ERROR_TEXT_CLASS);
    expect(ALL_ERROR_CLASSES.length).toBe(ERROR_CLASS_TABLE.length + 1);
    for (const errorClass of ALL_ERROR_CLASSES) {
      expect(errorClass).toMatch(/^[a-z0-9_]{1,48}$/);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// gimp_* error classification — through the REAL registry, not hand-written
// strings. A tool handler's error text is never the bare GimpError message —
// it's wrapped with the handler's own prefix first (`toolGimpErrorResult`,
// e.g. "Error opening GIMP document: gimp_not_installed: ..."), so the only
// trustworthy way to pin the classifier against it is to actually produce
// that text through `ToolRegistry.execute()` the same way a real dispatch
// would, then classify exactly what a call's `onCall` observer receives.
// ─────────────────────────────────────────────────────────────────────────────

describe('gimp_* error classification, produced through the real registry', () => {
  // `gimp_open_document`'s handler calls `requireAbsoluteGimpPath` with no
  // explicit `platform` (it defaults to `process.platform`, same as every
  // other gimp_* handler — a real GIMP session only ever runs on the host it
  // started on). A hardcoded Windows-style `C:/...` literal is NOT absolute
  // under POSIX, so it would fail that check before ever reaching the fake's
  // `throwFor` on a macOS CI runner, capturing the wrong error entirely.
  const OPEN_FILE_PATH = process.platform === 'win32' ? 'C:/photo.jpg' : '/photo.jpg';

  /** Dispatches one gimp_open_document call through a real ToolRegistry and returns the error text the onCall observer saw (or undefined on success). */
  async function dispatchAndCaptureError(thrown: Error): Promise<string | undefined> {
    const gimp = makeGimpBackend({ throwFor: () => thrown });
    let captured: string | undefined;
    const registry = new ToolRegistry({
      onCall: (entry) => {
        captured = entry.error;
      },
    });
    registry.registerAll(createGimpDocumentTools(gimp.asBackend()));
    await registry.execute('gimp_open_document', { file_path: OPEN_FILE_PATH });
    return captured;
  }

  const CASES: Array<[string, string]> = [
    ['gimp_not_installed: no GIMP install was found on this machine.', 'gimp_not_installed'],
    ['gimp_start_failed: could not start GIMP at "gimp-console.exe": ENOENT', 'gimp_start_failed'],
    [
      'gimp_starting: GIMP is still starting. Call gimp_ping again in about 30 seconds.',
      'gimp_starting',
    ],
    ['gimp_python_missing: this GIMP install has no Python support', 'gimp_python_missing'],
    [
      'gimp_version_unsupported: Editmamei needs GIMP 3.2 or newer; found 3.0.0',
      'gimp_version_unsupported',
    ],
    [
      'gimp_session_restarted: GIMP stopped; open images and unapplied work are gone — reopen the file',
      'gimp_session_restarted',
    ],
    ['gimp_timeout: open did not respond within 30000ms', 'gimp_timeout'],
    [
      'gimp_unsupported_file: GIMP could not open this .dng file (no raw loader)',
      'gimp_unsupported_file',
    ],
    ['gimp_op_failed: open failed', 'gimp_op_failed'],
    ['file_not_found: no file at /tmp/missing.jpg', 'file_not_found'],
  ];

  for (const [message, expectedClass] of CASES) {
    it(`"${message}" (real tool result text) classifies as ${expectedClass}`, async () => {
      const captured = await dispatchAndCaptureError(new Error(message));
      expect(captured, 'onCall observer captured no error text').toBeDefined();
      // The handler's own prefix rides ahead of the code in the real text —
      // this is exactly the bug the anchored `^code:` patterns had.
      expect(captured).toMatch(/^Error opening GIMP document: /);
      expect(classifyError(captured)).toBe(expectedClass);
    });
  }

  it('the invalid_argument GimpError code is NOT given its own row — it already matches the generic invalid_argument class through the real text', async () => {
    const captured = await dispatchAndCaptureError(
      new Error('invalid_argument: "file_path" must be an absolute path, got "x.jpg"')
    );
    expect(classifyError(captured)).toBe('invalid_argument');
  });

  it('the new gimp_* rows do not shadow existing ps_* classifications (a representative sample, unaffected by table order)', () => {
    const psSamples: Array<[string, string]> = [
      ['Layer not found: Curves 1', 'layer_not_found'],
      ['No active document', 'no_document'],
      ['Photoshop is not running', 'ps_not_running'],
      ['Script execution timeout exceeded', 'timeout'],
      ['Unknown adjustment type: vibrancy', 'invalid_argument'],
      ['Content-Aware Fill requires an active selection. Make a selection first.', 'no_selection'],
    ];
    for (const [message, expectedClass] of psSamples) {
      expect(classifyError(message), message).toBe(expectedClass);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// redactHomedirIn
// ─────────────────────────────────────────────────────────────────────────────

describe('redactHomedirIn', () => {
  it('returns the input unchanged when prefix is empty or input is empty', () => {
    expect(redactHomedirIn('', '/home/x')).toBe('');
    expect(redactHomedirIn('/home/x/file', '')).toBe('/home/x/file');
  });

  it('returns the input unchanged when the prefix does not match', () => {
    expect(redactHomedirIn('/etc/passwd', '/home/alice')).toBe('/etc/passwd');
  });

  it('replaces an exact native-form prefix match with ~', () => {
    if (process.platform === 'win32') {
      expect(redactHomedirIn('C:\\Users\\alice\\Pictures\\x.jpg', 'C:\\Users\\alice')).toBe(
        '~\\Pictures\\x.jpg'
      );
    } else {
      expect(redactHomedirIn('/home/alice/Pictures/x.jpg', '/home/alice')).toBe('~/Pictures/x.jpg');
    }
  });

  it.skipIf(process.platform !== 'win32')(
    'on Windows, also matches forward-slash normalized variant',
    () => {
      expect(redactHomedirIn('C:/Users/alice/Photos/raw.dng', 'C:/Users/alice')).toBe(
        '~/Photos/raw.dng'
      );
    }
  );

  it.skipIf(process.platform !== 'win32')(
    'on Windows, the match is case-insensitive (NTFS reality)',
    () => {
      expect(redactHomedirIn('c:\\users\\Alice\\Pictures\\x.jpg', 'C:\\Users\\alice')).toBe(
        '~\\Pictures\\x.jpg'
      );
    }
  );

  it('does NOT redact when the prefix is a STRING prefix of another path component', () => {
    if (process.platform === 'win32') {
      expect(redactHomedirIn('C:\\Users\\amberbob\\Docs', 'C:\\Users\\amber')).toBe(
        'C:\\Users\\amberbob\\Docs'
      );
    } else {
      expect(redactHomedirIn('/home/amberbob/Docs', '/home/amber')).toBe('/home/amberbob/Docs');
    }
  });

  it('redacts the prefix before punctuation that ends the phrase, not before a longer name', () => {
    const home = process.platform === 'win32' ? 'C:\\Users\\Jane Doe' : '/home/Jane Doe';
    for (const end of [
      '.',
      '. Retry',
      ',',
      ', then',
      ':',
      ': denied',
      ')',
      ');',
      ';',
      ']',
      '}',
      '>',
      '`',
      '\nat x',
    ])
      expect(redactHomedirIn(`cannot open ${home}${end}`, home)).toBe(`cannot open ~${end}`);
    for (const more of ['.old', 's', ' Smith', '-2'])
      expect(redactHomedirIn(`${home}${more}`, home)).toBe(`${home}${more}`);
  });

  it('redacts the prefix when followed by a path separator (boundary held)', () => {
    if (process.platform === 'win32') {
      expect(redactHomedirIn('C:\\Users\\amber\\Docs', 'C:\\Users\\amber')).toBe('~\\Docs');
      expect(redactHomedirIn('C:\\Users\\amber/Docs', 'C:\\Users\\amber')).toBe('~/Docs');
    } else {
      expect(redactHomedirIn('/home/amber/Docs', '/home/amber')).toBe('~/Docs');
    }
  });

  it('redacts the prefix when it is the entire string (no trailing separator)', () => {
    const prefix = process.platform === 'win32' ? 'C:\\Users\\amber' : '/home/amber';
    expect(redactHomedirIn(prefix, prefix)).toBe('~');
  });

  it('redacts homedir occurrences inside an error-message-style string', () => {
    const home = process.platform === 'win32' ? 'C:\\Users\\amber' : '/home/amber';
    const sample =
      process.platform === 'win32'
        ? `failed to open C:\\Users\\amber\\Pictures\\x.jpg: EBUSY`
        : `failed to open /home/amber/Pictures/x.jpg: EBUSY`;
    const expected =
      process.platform === 'win32'
        ? 'failed to open ~\\Pictures\\x.jpg: EBUSY'
        : 'failed to open ~/Pictures/x.jpg: EBUSY';
    expect(redactHomedirIn(sample, home)).toBe(expected);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// computeResultBytes (result_bytes without a full
// stringify of embedded base64/text payloads)
// ─────────────────────────────────────────────────────────────────────────────

describe('computeResultBytes', () => {
  it('returns 0 for an undefined result', () => {
    expect(computeResultBytes(undefined)).toBe(0);
  });

  it('falls back to a plain stringify for results without a content array', () => {
    const result = { structuredContent: { ok: true, count: 3 } };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('matches JSON.stringify(result).length for a plain text content block', () => {
    const result = { content: [{ type: 'text', text: 'hello' }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('sums a 100 KB base64 image block to the same value a full stringify would report, without ever stringifying the payload itself', () => {
    const base64 = 'B'.repeat(100_000);
    const result = {
      content: [
        { type: 'text', text: 'preview rendered' },
        { type: 'image', data: base64, mimeType: 'image/png' },
      ],
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const bytes = computeResultBytes(result);
    // Snapshot the call history before mockRestore() — mockRestore()
    // implies mockReset()/mockClear(), which wipes mock.results.
    const results = [...stringifySpy.mock.results];
    stringifySpy.mockRestore();

    // Exact match: base64 and this plain-ASCII text never need JSON-string
    // escaping, so blanking the payload field before stringifying and
    // adding its real .length back afterward reproduces the same total a
    // full stringify would have produced.
    expect(bytes).toBe(JSON.stringify(result).length);

    // But no individual JSON.stringify call made *inside* computeResultBytes
    // ever serialized the 100 KB payload — every call it made produced a
    // string far shorter than the base64 blob, proving the payload itself
    // was blanked out before being handed to JSON.stringify.
    expect(results.length).toBeGreaterThan(0);
    for (const call of results) {
      if (call.type === 'return') {
        expect((call.value as string).length).toBeLessThan(1000);
      }
    }
  });

  it('leaves an unknown content-block shape to the stringify fallback', () => {
    const result = { content: [{ type: 'resource', resource: { uri: 'x' } }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  // ───────────────────────────────────────────────────────────────────────
  // C6+Q1 — byte-exact for escaped content. Nearly every real handler
  // returns pretty-printed JSON inside a text block, and JSON.stringify
  // escapes quotes/backslashes/control-chars (2 or 6 chars each) when it
  // re-serializes that string. Each case here is asserted against a REAL
  // JSON.stringify(result).length, not a hand-computed number.
  // ───────────────────────────────────────────────────────────────────────

  it('matches JSON.stringify(result).length exactly for escape-heavy pretty-printed JSON inside a text block', () => {
    const payload = JSON.stringify(
      {
        document: { name: 'My "Great" Photo.psd', note: 'line1\nline2\ttabbed' },
        path: 'C:\\Users\\x',
      },
      null,
      2
    );
    const result = { content: [{ type: 'text', text: payload }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('counts an emoji (surrogate pair) as its unescaped UTF-16 code units, not escaped', () => {
    const result = { content: [{ type: 'text', text: 'layer renamed to 🎨 Retouching 😀' }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('matches JSON.stringify(result).length exactly for a lone (unpaired) surrogate', () => {
    // A bare high surrogate with no following low surrogate — invalid UTF-16
    // text that can still show up in free-form strings (e.g. a truncated
    // copy-paste). JSON.stringify (ES2019+) escapes it to \uXXXX (6 chars).
    const lone = 'before ' + String.fromCharCode(0xd800) + ' after';
    const result = { content: [{ type: 'text', text: lone }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('matches JSON.stringify(result).length exactly for control characters', () => {
    const withControls = 'a\x00b\x01c\x1fd\bf\fn\rt\tz';
    const result = { content: [{ type: 'text', text: withControls }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('matches JSON.stringify(result).length exactly for quotes and backslashes', () => {
    const text = 'say "hello" then C:\\path\\to\\file and \\"escaped-looking\\"';
    const result = { content: [{ type: 'text', text }] };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });

  it('combines escape-heavy text AND a base64 image block in the same result, still byte-exact', () => {
    const base64 = 'B'.repeat(5000);
    const result = {
      content: [
        { type: 'text', text: JSON.stringify({ ok: true, msg: 'quo"te\nnewline\\slash' }) },
        { type: 'image', data: base64, mimeType: 'image/png' },
      ],
    };
    expect(computeResultBytes(result)).toBe(JSON.stringify(result).length);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// jsonEscapedLength — the single-pass escaped-length helper computeResultBytes
// leans on for text-block payloads (C6+Q1).
// ─────────────────────────────────────────────────────────────────────────────

describe('jsonEscapedLength', () => {
  function assertMatchesStringify(s: string) {
    // JSON.stringify(s) wraps in quotes; strip those to isolate the
    // escaped-content contribution jsonEscapedLength claims to compute.
    const stringified = JSON.stringify(s);
    const contentLen = stringified.length - 2; // minus the two wrapping quotes
    expect(jsonEscapedLength(s)).toBe(contentLen);
  }

  it('returns 0 for an empty string', () => {
    expect(jsonEscapedLength('')).toBe(0);
  });

  it('counts plain ASCII 1:1', () => {
    assertMatchesStringify('hello world');
  });

  it('counts quotes and backslashes as 2 chars each', () => {
    assertMatchesStringify('"quoted" and \\backslash\\');
  });

  it('counts named control-char escapes (\\b \\t \\n \\f \\r) as 2 chars each', () => {
    assertMatchesStringify('a\bb\tc\nd\fe\rf');
  });

  it('counts other control chars (< 0x20) as 6-char \\u00XX escapes', () => {
    assertMatchesStringify('a\x00b\x01c\x1fd\x0bz'); // \x0b is not a named escape
  });

  it('counts a valid surrogate pair (emoji) as 2 unescaped chars, not 12', () => {
    assertMatchesStringify('🎨');
    assertMatchesStringify('before 😀 after');
  });

  it('counts a lone high surrogate as a 6-char escape', () => {
    assertMatchesStringify(String.fromCharCode(0xd800));
    assertMatchesStringify('x' + String.fromCharCode(0xd800) + 'y');
  });

  it('counts a lone low surrogate as a 6-char escape', () => {
    assertMatchesStringify(String.fromCharCode(0xdc00));
    assertMatchesStringify('x' + String.fromCharCode(0xdc00) + 'y');
  });

  it('handles a lone high surrogate immediately followed by another lone high surrogate (neither pairs)', () => {
    assertMatchesStringify(String.fromCharCode(0xd800) + String.fromCharCode(0xd801));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SessionLog — core behaviour
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Directory resolution — EDITMAMEI_SESSION_LOG_DIR env var (1a)
// ─────────────────────────────────────────────────────────────────────────────

describe('SessionLog directory resolution', () => {
  const ENV_KEY = 'EDITMAMEI_SESSION_LOG_DIR';
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env[ENV_KEY];
  });
  afterEach(() => {
    if (prev === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = prev;
  });

  it('an explicit dir option wins over the env var', () => {
    process.env[ENV_KEY] = 'from-env-should-not-be-used';
    const log = new SessionLog('explicit-dir', { dir: 'explicit-dir-value' });
    expect(log.path).toBe(join('explicit-dir-value', 'explicit-dir.ndjson'));
  });

  it('a non-empty env var is used when no dir option is given', () => {
    process.env[ENV_KEY] = 'env-dir-value';
    const log = new SessionLog('env-dir', {});
    expect(log.path).toBe(join('env-dir-value', 'env-dir.ndjson'));
  });

  it('an EMPTY env var falls through to the homedir default, not process.cwd() (1a)', () => {
    process.env[ENV_KEY] = '';
    const log = new SessionLog('empty-env', {});
    expect(log.path).toBe(join(homedir(), '.editmamei', 'sessions', 'empty-env.ndjson'));
  });

  it('a WHITESPACE-only env var falls through to the homedir default (1a)', () => {
    process.env[ENV_KEY] = '   ';
    const log = new SessionLog('whitespace-env', {});
    expect(log.path).toBe(join(homedir(), '.editmamei', 'sessions', 'whitespace-env.ndjson'));
  });
});

describe('SessionLog', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'editmamei-sessionlog-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // v2 meta line
  // ──────────────────────────────────────────────────────────────────────────

  it('emits a meta line before the first call line', async () => {
    const log = new SessionLog('meta-first', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const all = await readAllLines(log.path);
    expect(all).toHaveLength(2);
    expect((all[0] as { type: string }).type).toBe('meta');
    expect((all[1] as { type: string }).type).toBe('call');
  });

  it('concurrent first-appends emit exactly ONE meta line (backlog §5.12 race)', async () => {
    // emitMeta used to latch metaEmitted AFTER awaiting the write, so two
    // callers racing the lazy first-emit both observed false and both wrote a
    // byte-identical meta line ~1ms apart (seen live, v0.24.0 macOS session).
    const log = new SessionLog('meta-race', { dir });
    await Promise.all([
      log.append({ tool: 'a', args: {}, success: true, duration_ms: 1 }),
      log.append({ tool: 'b', args: {}, success: true, duration_ms: 1 }),
      log.append({ tool: 'c', args: {}, success: true, duration_ms: 1 }),
    ]);

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(1);
    // The meta line must still come first — writeChain preserves append order.
    const all = await readAllLines(log.path);
    expect((all[0] as { type: string }).type).toBe('meta');
    expect(all.filter((l) => (l as { type: string }).type === 'call')).toHaveLength(3);
  });

  it('setPsVersion still re-emits meta deliberately after a lazy first emit', async () => {
    // The dedupe above must not break the intended "meta changed" re-emit:
    // setPsVersion calls emitMeta directly and never consults the flag.
    const log = new SessionLog('meta-reemit', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });
    await log.setPsVersion('27.2.0');

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(2);
    expect(metas[0].ps_version).toBeNull();
    expect(metas[1].ps_version).toBe('27.2.0');
  });

  it('setPsVersion with an unchanged version does not re-emit', async () => {
    const log = new SessionLog('meta-noop', { dir });
    await log.setPsVersion('27.2.0');
    await log.setPsVersion('27.2.0');

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(1);
  });

  it('meta line has the correct shape', async () => {
    const log = new SessionLog('meta-shape', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [meta] = await readMetaLines(log.path);
    expect(meta.v).toBe(2);
    expect(meta.type).toBe('meta');
    expect(typeof meta.ts).toBe('string');
    expect(meta.session_id).toBe('meta-shape');
    expect(typeof meta.editmamei_version).toBe('string');
    expect(typeof meta.edition).toBe('string');
    expect(typeof meta.platform).toBe('string');
    expect(meta.ps_version).toBeNull();
    expect(meta.mcp_client).toBeNull();
  });

  it('meta line mcp_client is populated from the getter', async () => {
    const log = new SessionLog('mcp-client-test', { dir });
    log.setMcpClientGetter(() => ({ name: 'Claude Desktop', version: '1.2.3' }));
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [meta] = await readMetaLines(log.path);
    expect(meta.mcp_client).toEqual({ name: 'Claude Desktop', version: '1.2.3' });
  });

  it('meta line mcp_client is null when getter returns null', async () => {
    const log = new SessionLog('mcp-null', { dir });
    log.setMcpClientGetter(() => null);
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [meta] = await readMetaLines(log.path);
    expect(meta.mcp_client).toBeNull();
  });

  it('meta line mcp_client is null when getter returns undefined', async () => {
    const log = new SessionLog('mcp-undef', { dir });
    log.setMcpClientGetter(() => undefined);
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [meta] = await readMetaLines(log.path);
    expect(meta.mcp_client).toBeNull();
  });

  it('setPsVersion re-emits meta with the new ps_version', async () => {
    const log = new SessionLog('ps-ver', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });
    await log.setPsVersion('27.7.0');

    const metas = await readMetaLines(log.path);
    // First meta has null, second has the version
    expect(metas).toHaveLength(2);
    expect(metas[0].ps_version).toBeNull();
    expect(metas[1].ps_version).toBe('27.7.0');
  });

  it('setPsVersion is a no-op when called with the same version', async () => {
    const log = new SessionLog('ps-ver-noop', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });
    await log.setPsVersion('27.7.0');
    await log.setPsVersion('27.7.0'); // second call — same version

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(2); // initial + one re-emit (not two)
  });

  it("gimp_version is OMITTED entirely (not `null`) from a ps_*-only session's meta line — byte-for-byte unchanged from before gimp_version existed", async () => {
    const log = new SessionLog('no-gimp', { dir });
    await log.append({ tool: 'ps_ping', args: {}, success: true, duration_ms: 1 });

    const [meta] = await readMetaLines(log.path);
    expect(Object.hasOwn(meta, 'gimp_version')).toBe(false);
  });

  it('setGimpVersion re-emits meta with the new gimp_version, once a GIMP session actually ran', async () => {
    const log = new SessionLog('gimp-ver', { dir });
    await log.append({ tool: 'gimp_ping', args: {}, success: true, duration_ms: 1 });
    await log.setGimpVersion('3.2.6');

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(2);
    expect(Object.hasOwn(metas[0], 'gimp_version')).toBe(false); // before setGimpVersion
    expect(metas[1].gimp_version).toBe('3.2.6'); // after
  });

  it('setGimpVersion is a no-op when called with the same version', async () => {
    const log = new SessionLog('gimp-ver-noop', { dir });
    await log.append({ tool: 'gimp_ping', args: {}, success: true, duration_ms: 1 });
    await log.setGimpVersion('3.2.6');
    await log.setGimpVersion('3.2.6'); // second call — same version

    const metas = await readMetaLines(log.path);
    expect(metas).toHaveLength(2); // initial + one re-emit (not two)
  });

  it('setGimpVersion and setPsVersion compose — a session that used BOTH editors carries both fields', async () => {
    const log = new SessionLog('both-editors', { dir });
    await log.append({ tool: 'ps_ping', args: {}, success: true, duration_ms: 1 });
    await log.setPsVersion('27.7.0');
    await log.setGimpVersion('3.2.6');

    const metas = await readMetaLines(log.path);
    const last = metas.at(-1)!;
    expect(last.ps_version).toBe('27.7.0');
    expect(last.gimp_version).toBe('3.2.6');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // v2 call line fields
  // ──────────────────────────────────────────────────────────────────────────

  it('call lines carry v:2 and type:call', async () => {
    const log = new SessionLog('call-shape', { dir });
    await log.append({ tool: 'ps_ping', args: {}, success: true, duration_ms: 5 });

    const [call] = await readCallLines(log.path);
    expect(call.v).toBe(2);
    expect(call.type).toBe('call');
    expect(call.tool).toBe('ps_ping');
    expect(call.session_id).toBe('call-shape');
  });

  it('seq is monotonically incrementing across call lines', async () => {
    const log = new SessionLog('seq-test', { dir });
    for (let i = 0; i < 4; i++) {
      await log.append({ tool: 't', args: { i }, success: true, duration_ms: 1 });
    }

    const calls = await readCallLines(log.path);
    expect(calls.map((c) => c.seq)).toEqual([1, 2, 3, 4]);
  });

  it('retry_signal is true when consecutive calls have identical tool + args', async () => {
    const log = new SessionLog('retry-test', { dir });
    await log.append({ tool: 'ps_ping', args: {}, success: false, duration_ms: 1 });
    await log.append({ tool: 'ps_ping', args: {}, success: false, duration_ms: 1 });
    await log.append({ tool: 'ps_ping', args: {}, success: true, duration_ms: 1 });

    const calls = await readCallLines(log.path);
    expect(calls[0].retry_signal).toBe(false); // first call, no prior
    expect(calls[1].retry_signal).toBe(true); // same as prior
    expect(calls[2].retry_signal).toBe(true); // same as prior
  });

  it('retry_signal is false when args differ', async () => {
    const log = new SessionLog('retry-args', { dir });
    await log.append({ tool: 'ps_ping', args: {}, success: true, duration_ms: 1 });
    await log.append({ tool: 'ps_ping', args: { x: 1 }, success: true, duration_ms: 1 });

    const calls = await readCallLines(log.path);
    expect(calls[1].retry_signal).toBe(false);
  });

  it('result_bytes reflects the JSON size of the result object', async () => {
    const log = new SessionLog('result-bytes', { dir });
    const result = { content: [{ type: 'text', text: 'hello' }] };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect(call.result_bytes).toBe(JSON.stringify(result).length);
  });

  it('result_bytes is 0 when no result is passed', async () => {
    const log = new SessionLog('result-bytes-zero', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [call] = await readCallLines(log.path);
    expect(call.result_bytes).toBe(0);
  });

  it('hoists context scalars from structuredContent.context (full getContextInfo shape)', async () => {
    const log = new SessionLog('hoist-test', { dir });
    const result = {
      structuredContent: {
        context: {
          activeLayer: { name: 'Retouching' },
          document: { layerCount: 7 },
        },
      },
    };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect(call.active_layer_after).toBe('Retouching');
    expect(call.doc_layer_count_after).toBe(7);
  });

  it('hoists active_layer_after from flat activeLayer_name (getMinimalContextInfo shape)', async () => {
    const log = new SessionLog('hoist-minimal', { dir });
    const result = {
      structuredContent: {
        context: {
          activeLayer_name: 'Background copy',
        },
      },
    };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect(call.active_layer_after).toBe('Background copy');
    expect('doc_layer_count_after' in call).toBe(false);
  });

  it('hoists target_was_copy from structuredContent top level', async () => {
    const log = new SessionLog('hoist-copy', { dir });
    const result = { structuredContent: { target_was_copy: true } };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect(call.target_was_copy).toBe(true);
  });

  it('hoists background_promoted from structuredContent top level', async () => {
    const log = new SessionLog('hoist-bg', { dir });
    const result = { structuredContent: { background_promoted: true } };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect(call.background_promoted).toBe(true);
  });

  it('omits hoisted fields when structuredContent is absent', async () => {
    const log = new SessionLog('hoist-absent', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, { content: [] });

    const [call] = await readCallLines(log.path);
    expect('active_layer_after' in call).toBe(false);
    expect('doc_layer_count_after' in call).toBe(false);
    expect('target_was_copy' in call).toBe(false);
    expect('background_promoted' in call).toBe(false);
  });

  it('error_class is null on successful calls', async () => {
    const log = new SessionLog('errclass-null', { dir });
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });

    const [call] = await readCallLines(log.path);
    expect('error_class' in call).toBe(false); // omitted when null
  });

  it('error_class classifies failed calls via error message', async () => {
    const log = new SessionLog('errclass-test', { dir });
    await log.append({
      tool: 't',
      args: {},
      success: false,
      duration_ms: 1,
      error: 'command not currently available',
    });

    const [call] = await readCallLines(log.path);
    expect(call.error_class).toBe('ps_command_unavailable');
  });

  it("error_class takes the caller's class for a failed call, and ignores it on success", async () => {
    const log = new SessionLog('errclass-given', { dir });
    const failed = {
      tool: 'text',
      args: {},
      success: false,
      duration_ms: 1,
      error: 'text create takes at or on_object: one of them.',
    };
    await log.append(failed, undefined, undefined, 'bad_input');
    await log.append({ ...failed, success: true, error: undefined }, undefined, undefined, 'x');

    const [refused, ok] = await readCallLines(log.path);
    expect(refused.error_class).toBe('bad_input');
    expect('error_class' in ok).toBe(false);
  });

  // A failed call with no error text at all (e.g. a handler's isError result
  // with no text content block) must still carry a real class — never the
  // empty string, and never an omitted field, both of which read as "nothing
  // to act on" to a diagnostics-bundle reader.
  it('error_class is a real, non-empty token for a failed call with no error text', async () => {
    const log = new SessionLog('errclass-no-text', { dir });
    await log.append({ tool: 't', args: {}, success: false, duration_ms: 1 });

    const [call] = await readCallLines(log.path);
    expect(call.error_class).toBeTruthy();
    expect(call.error_class).not.toBe('');
    expect(call.error_class).toBe(NO_ERROR_TEXT_CLASS);
  });

  it('result is NOT included by default (privacy default off)', async () => {
    const log = new SessionLog('result-privacy', { dir });
    const result = { content: [{ type: 'text', text: 'secret data' }] };
    await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

    const [call] = await readCallLines(log.path);
    expect('result' in call).toBe(false);
  });

  it('result IS included when EDITMAMEI_LOG_RESULTS=1', async () => {
    const prev = process.env.EDITMAMEI_LOG_RESULTS;
    process.env.EDITMAMEI_LOG_RESULTS = '1';
    try {
      const log = new SessionLog('result-capture', { dir });
      const result = { content: [{ type: 'text', text: 'hello' }] };
      await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 }, result);

      const [call] = await readCallLines(log.path);
      expect(call.result).toEqual(result);
    } finally {
      if (prev === undefined) delete process.env.EDITMAMEI_LOG_RESULTS;
      else process.env.EDITMAMEI_LOG_RESULTS = prev;
    }
  });

  it('captured result elides inline base64 image payloads to size markers', async () => {
    const prev = process.env.EDITMAMEI_LOG_RESULTS;
    process.env.EDITMAMEI_LOG_RESULTS = '1';
    try {
      const log = new SessionLog('result-image-elide', { dir });
      const base64 = 'A'.repeat(8000); // ~6 KB decoded
      const result = {
        content: [
          { type: 'text', text: 'preview rendered' },
          { type: 'image', data: base64, mimeType: 'image/jpeg' },
        ],
        structuredContent: { bytes: 6000 },
      };
      await log.append({ tool: 'ps_get_preview', args: {}, success: true, duration_ms: 1 }, result);

      const [call] = await readCallLines(log.path);
      const content = (call.result as { content: Array<Record<string, unknown>> }).content;
      expect(content[0]).toEqual({ type: 'text', text: 'preview rendered' });
      expect(content[1].data).toBe(`[image:${Math.floor(8000 * 0.75)} bytes]`);
      expect(content[1].mimeType).toBe('image/jpeg');
      // The raw size is still measured pre-elision:
      expect(call.result_bytes).toBe(JSON.stringify(result).length);
      // And no base64 blob survives anywhere on the line:
      expect(JSON.stringify(call)).not.toContain('AAAAAAAAAA');
    } finally {
      if (prev === undefined) delete process.env.EDITMAMEI_LOG_RESULTS;
      else process.env.EDITMAMEI_LOG_RESULTS = prev;
    }
  });

  it('captured result strings get the same truncation discipline as args', async () => {
    const prev = process.env.EDITMAMEI_LOG_RESULTS;
    process.env.EDITMAMEI_LOG_RESULTS = '1';
    try {
      const log = new SessionLog('result-truncate', { dir, maxArgStringLen: 64 });
      const long = 'x'.repeat(500);
      await log.append(
        { tool: 't', args: {}, success: true, duration_ms: 1 },
        { structuredContent: { blob: long } }
      );

      const [call] = await readCallLines(log.path);
      const blob = (call.result as { structuredContent: { blob: string } }).structuredContent.blob;
      expect(blob).toContain('…[truncated:500→64]');
      expect(blob.startsWith('x'.repeat(64))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.EDITMAMEI_LOG_RESULTS;
      else process.env.EDITMAMEI_LOG_RESULTS = prev;
    }
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Core functionality (v1 parity, updated for v2 line shape)
  // ──────────────────────────────────────────────────────────────────────────

  it('appends call lines with correct envelope fields', async () => {
    const log = new SessionLog('test-session-1', { dir });
    await log.append({
      tool: 'ps_ping',
      args: {},
      success: true,
      duration_ms: 42,
    });
    await log.append({
      tool: 'photoshop_get_metadata',
      args: { foo: 'bar' },
      success: false,
      duration_ms: 100,
      error: 'no doc',
    });

    const all = await readAllLines(log.path);
    expect(all).toHaveLength(3); // meta + 2 calls

    const calls = await readCallLines(log.path);
    expect(calls).toHaveLength(2);

    expect(calls[0].v).toBe(SESSION_LOG_SCHEMA_VERSION);
    expect(calls[0].type).toBe('call');
    expect(calls[0].tool).toBe('ps_ping');
    expect(calls[0].session_id).toBe('test-session-1');
    expect(calls[0].success).toBe(true);
    expect(calls[0].duration_ms).toBe(42);
    expect(typeof calls[0].ts).toBe('string');
    expect(calls[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    expect(calls[1].v).toBe(SESSION_LOG_SCHEMA_VERSION);
    expect(calls[1].tool).toBe('photoshop_get_metadata');
    expect(calls[1].success).toBe(false);
    expect(calls[1].error).toBe('no doc');
    expect(calls[1].args).toEqual({ foo: 'bar' });
  });

  it('every line (meta + call) carries schema version v:2', async () => {
    const log = new SessionLog('schemav-test', { dir });
    for (let i = 0; i < 3; i++) {
      await log.append({ tool: 't', args: { i }, success: true, duration_ms: 1 });
    }
    const lines = await readAllLines(log.path);
    for (const line of lines) {
      expect((line as { v: number }).v).toBe(SESSION_LOG_SCHEMA_VERSION);
    }
  });

  it('creates the target directory if it does not exist', async () => {
    const nested = join(dir, 'a', 'b', 'c');
    const log = new SessionLog('nested-test', { dir: nested });
    await log.append({ tool: 'x', args: {}, success: true, duration_ms: 1 });
    const raw = await readFile(log.path, 'utf8');
    expect(raw).toContain('"tool":"x"');
  });

  it('truncates string args over the configured cap with a self-describing marker', async () => {
    const log = new SessionLog('trunc-test', { dir, maxArgStringLen: 32 });
    const big = 'A'.repeat(500);
    await log.append({
      tool: 'execute_script',
      args: { code: big, other: 'short' },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    expect(call.args.code).toMatch(/^A{32}…\[truncated:500→32\]$/);
    expect(call.args.other).toBe('short');
  });

  it('truncation recurses into nested objects + arrays', async () => {
    const log = new SessionLog('recursive-trunc', { dir, maxArgStringLen: 16 });
    const big = 'X'.repeat(200);
    await log.append({
      tool: 'ps_template_save',
      args: {
        name: 'short',
        nested: {
          inner: big,
          deeper: { code: big },
        },
        list: [big, 'fine', big],
      },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    expect(call.args.name).toBe('short');
    expect(call.args.nested).toMatchObject({
      inner: expect.stringMatching(/^X{16}…\[truncated:200→16\]$/),
      deeper: { code: expect.stringMatching(/^X{16}…\[truncated:200→16\]$/) },
    });
    expect((call.args.list as string[])[0]).toMatch(/^X{16}…\[truncated:200→16\]$/);
    expect((call.args.list as string[])[1]).toBe('fine');
    expect((call.args.list as string[])[2]).toMatch(/^X{16}…\[truncated:200→16\]$/);
  });

  it('disables truncation when maxArgStringLen is 0', async () => {
    const log = new SessionLog('no-trunc', { dir, maxArgStringLen: 0 });
    const big = 'B'.repeat(5000);
    await log.append({
      tool: 'execute_script',
      args: { code: big },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    expect(call.args.code).toBe(big);
  });

  it('replaces the running user homedir prefix with ~ inside string args', async () => {
    const log = new SessionLog('redact-test', { dir });
    const home = homedir();
    await log.append({
      tool: 'photoshop_export_jpeg',
      args: { output_path: join(home, 'Pictures', 'oahu.jpg') },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    expect(String(call.args.output_path).startsWith('~')).toBe(true);
    expect(String(call.args.output_path)).not.toContain(home);
  });

  it('redaction also walks into nested object args', async () => {
    const log = new SessionLog('redact-nested', { dir });
    const home = homedir();
    await log.append({
      tool: 'ps_template_save',
      args: {
        evidence: {
          metadata: { document: { full_path: join(home, 'Photos', 'IMG.heic') } },
        },
      },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    const fullPath = (call.args.evidence as { metadata: { document: { full_path: string } } })
      .metadata.document.full_path;
    expect(fullPath.startsWith('~')).toBe(true);
    expect(fullPath).not.toContain(home);
  });

  it('applies BOTH homedir redaction AND truncation to the same nested string', async () => {
    const log = new SessionLog('combined', { dir, maxArgStringLen: 64 });
    const home = homedir();
    const tail = 'X'.repeat(500);
    const fullPath = join(home, 'Pictures', `${tail}.jpg`);
    await log.append({
      tool: 'photoshop_export_jpeg',
      args: { wrapper: { output_path: fullPath } },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    const got = (call.args.wrapper as { output_path: string }).output_path;
    expect(got.startsWith('~')).toBe(true);
    expect(got).toMatch(/…\[truncated:\d+→64\]$/);
  });

  it('honors redactHomedir: false to disable the redaction', async () => {
    const log = new SessionLog('no-redact', { dir, redactHomedir: false });
    const home = homedir();
    await log.append({
      tool: 'ps_open_document',
      args: { file_path: join(home, 'Pictures', 'raw.dng') },
      success: true,
      duration_ms: 1,
    });
    const [call] = await readCallLines(log.path);
    expect(String(call.args.file_path)).toContain(home);
    expect(String(call.args.file_path).startsWith('~')).toBe(false);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // POSIX file permissions
  // ──────────────────────────────────────────────────────────────────────────

  it.skipIf(process.platform === 'win32')(
    'creates the session-log directory with mode 0700 on POSIX',
    async () => {
      const localDir = await mkdtemp(join(tmpdir(), 'editmamei-mode-test-'));
      try {
        const log = new SessionLog('mode-dir', { dir: join(localDir, 'sessions') });
        await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });
        const dirStat = await stat(join(localDir, 'sessions'));
        expect(dirStat.mode & 0o777).toBe(0o700);
      } finally {
        await rm(localDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'creates the NDJSON file with mode 0600 on POSIX',
    async () => {
      const log = new SessionLog('mode-file', { dir });
      await log.append({ tool: 't', args: {}, success: true, duration_ms: 1 });
      const fileStat = await stat(log.path);
      expect(fileStat.mode & 0o777).toBe(0o600);
    }
  );

  it('is fire-and-forget: append never throws even if the directory cannot be created', async () => {
    const badDir = join(dir, 'with\0null');
    const log = new SessionLog('safe-test', { dir: badDir });
    await expect(
      log.append({ tool: 'x', args: {}, success: true, duration_ms: 1 })
    ).resolves.toBeUndefined();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Held file handle
  // ──────────────────────────────────────────────────────────────────────────

  it('reuses one open() call across multiple appends instead of one per line', async () => {
    const openSpy = vi.mocked(fsPromises.open);
    openSpy.mockClear();

    const log = new SessionLog('handle-reuse', { dir });
    await log.append({ tool: 'a', args: {}, success: true, duration_ms: 1 });
    await log.append({ tool: 'b', args: {}, success: true, duration_ms: 1 });
    await log.append({ tool: 'c', args: {}, success: true, duration_ms: 1 });
    await log.close();

    // One open() for the whole session (meta line + 3 call lines) — not
    // one per line as the old open→append→close-per-line implementation did.
    expect(openSpy).toHaveBeenCalledTimes(1);

    const calls = await readCallLines(log.path);
    expect(calls.map((c) => c.tool)).toEqual(['a', 'b', 'c']);
  });

  it('close() is idempotent — safe to call more than once', async () => {
    const log = new SessionLog('close-idempotent', { dir });
    await log.append({ tool: 'a', args: {}, success: true, duration_ms: 1 });
    await log.close();
    await expect(log.close()).resolves.toBeUndefined();
  });

  it('close() is safe even when no write ever happened (handle never opened)', async () => {
    const log = new SessionLog('close-never-opened', { dir });
    await expect(log.close()).resolves.toBeUndefined();
  });

  it('a write issued after close() does not throw, and is dropped silently', async () => {
    const log = new SessionLog('close-then-write', { dir });
    await log.append({ tool: 'a', args: {}, success: true, duration_ms: 1 });
    await log.close();

    await expect(
      log.append({ tool: 'b', args: {}, success: true, duration_ms: 1 })
    ).resolves.toBeUndefined();

    // Only the pre-close line made it to disk; the post-close append was
    // dropped silently rather than throwing into the caller.
    const calls = await readCallLines(log.path);
    expect(calls).toHaveLength(1);
    expect(calls[0].tool).toBe('a');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // S1/Q5 — open-retry cooldown. A failed open() used to latch PERMANENTLY
  // (openFailed: boolean); a transient EMFILE / AV-lock / permission blip
  // then killed session logging for the rest of the process. It now retries
  // after a cooldown instead of latching forever, and still warns only once
  // per failure streak (not once per dropped line, and not again on every
  // retry the cooldown itself blocks).
  // ──────────────────────────────────────────────────────────────────────────

  describe('open-retry cooldown after a failed open (S1/Q5)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('drops lines and warns once while within cooldown, then retries and succeeds once the cooldown elapses', async () => {
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      vi.useFakeTimers();

      const openSpy = vi.mocked(fsPromises.open);
      openSpy.mockClear();
      openSpy.mockRejectedValueOnce(new Error('EMFILE: too many open files'));

      const log = new SessionLog('open-retry', { dir });
      await log.append({ tool: 'a', args: {}, success: true, duration_ms: 1 }); // open fails
      await log.append({ tool: 'b', args: {}, success: true, duration_ms: 1 }); // still cooling down — no retry

      expect(openSpy).toHaveBeenCalledTimes(1);
      const openFailWarns = warnSpy.mock.calls.filter(([msg]) =>
        String(msg).includes('session-log open failed')
      );
      expect(openFailWarns).toHaveLength(1); // one warn for the whole failure streak so far

      vi.advanceTimersByTime(30_001); // past OPEN_RETRY_COOLDOWN_MS

      await log.append({ tool: 'c', args: {}, success: true, duration_ms: 1 }); // cooldown elapsed — retries, succeeds
      await log.close();

      expect(openSpy).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
      warnSpy.mockRestore();

      const raw = await readFile(log.path, 'utf8');
      expect(raw).not.toContain('"tool":"a"');
      expect(raw).not.toContain('"tool":"b"');
      expect(raw).toContain('"tool":"c"');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // S2/Q6 — serialized appends. `writeLine` chains every write through a
  // private `writeChain` promise so two overlapping fire-and-forget
  // `append()` calls (the shape server.ts actually uses — `void
  // this.sessionLog.append(...)`) can never both be mid-`appendFile()` on
  // the one shared handle at once.
  // ──────────────────────────────────────────────────────────────────────────

  it('serializes concurrent fire-and-forget appends so two writes on the shared handle never overlap, and land in issue order (S2/Q6)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    const fakeHandle = {
      appendFile: vi.fn(async (data: string) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(data as string);
        // Hold the "write" open for a few milliseconds — long enough that,
        // absent serialization, a second concurrent append() call's
        // appendFile would already have fired while this one is still
        // pending.
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
      }),
      close: vi.fn(async () => undefined),
    };
    const openSpy = vi.mocked(fsPromises.open);
    openSpy.mockClear();
    openSpy.mockResolvedValueOnce(fakeHandle as unknown as FileHandle);

    const log = new SessionLog('concurrent-writes', { dir });

    // Prime metaEmitted with one awaited append first, so the concurrency
    // under test below is exactly the two CALL-line writes below, not an
    // (unrelated, pre-existing) race on the metaEmitted flag itself, which
    // both of two truly-concurrent FIRST-ever append() calls would also
    // try to emit.
    await log.append({ tool: 'prime', args: {}, success: true, duration_ms: 1 });
    order.length = 0; // drop the priming write from the record

    // Fired without awaiting either individually first — exactly the
    // fire-and-forget shape the ToolRegistry onCall hook uses in server.ts.
    const p1 = log.append({ tool: 'first', args: {}, success: true, duration_ms: 1 });
    const p2 = log.append({ tool: 'second', args: {}, success: true, duration_ms: 1 });
    await Promise.all([p1, p2]);

    expect(maxInFlight).toBe(1); // never more than one appendFile() call mid-flight at once
    expect(order).toHaveLength(2);
    expect(order[0]).toContain('"tool":"first"');
    expect(order[1]).toContain('"tool":"second"');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Retry-detection key (capped, not raw, args)
  // ──────────────────────────────────────────────────────────────────────────

  it('known: retry_signal is keyed on sanitized (capped) args, so two different execute_script calls whose code shares the same first 32 chars AND overall length read as a retry', async () => {
    const log = new SessionLog('retry-capped', { dir, maxArgStringLen: 32 });
    const prefix = 'A'.repeat(32);
    // Same prefix (survives the cap) and same total length (so the
    // truncation marker's encoded original-length is identical too) —
    // the two sanitized strings come out byte-identical even though the
    // raw args differ.
    await log.append({
      tool: 'execute_script',
      args: { code: prefix + 'X'.repeat(8) },
      success: true,
      duration_ms: 1,
    });
    await log.append({
      tool: 'execute_script',
      args: { code: prefix + 'Y'.repeat(8) },
      success: true,
      duration_ms: 1,
    });

    const calls = await readCallLines(log.path);
    expect(calls[0].args.code).toBe(calls[1].args.code); // sanitized forms collide
    // The capped retry key can't distinguish the raw args past the cap —
    // the documented tradeoff of keying retry detection off sanitized
    // (bounded) args instead of an unbounded stringify of the raw ones.
    expect(calls[1].retry_signal).toBe(true);
  });

  it('retry_signal still tells apart short args that differ well within the cap', async () => {
    const log = new SessionLog('retry-uncapped-short', { dir });
    await log.append({
      tool: 'execute_script',
      args: { code: 'doThing(1)' },
      success: true,
      duration_ms: 1,
    });
    await log.append({
      tool: 'execute_script',
      args: { code: 'doThing(2)' },
      success: true,
      duration_ms: 1,
    });

    const calls = await readCallLines(log.path);
    expect(calls[1].retry_signal).toBe(false);
  });
});

describe('classifyError on refusals the verbs word themselves', () => {
  it.each([
    ['A path named "B" exists already. Pick another name, or delete it first.', 'bad_input'],
    ['Error: No group named "Buttons".', 'bad_input'],
    ['The layer has no stroke to remove.', 'bad_input'],
    ['There is no folder at C:/x/missing.', 'file_not_found'],
    ['C:/x/a.png is a file, not a folder.', 'invalid_argument'],
    ['Error: No installed font matches "Nope". inspect what=fonts lists them.', 'font_not_found'],
    ['Nothing is selected: selected_only needs a selection.', 'no_selection'],
    ['No work path to save. Create one with op=create_from_selection first.', 'path_not_found'],
    ['There is no work path. Name a path with path; path op=list lists them.', 'path_not_found'],
    ['Error in preview: Photoshop made no work path from the selection.', 'other'],
  ])('%s', (message, expected) => {
    expect(classifyError(message)).toBe(expected);
  });
});
