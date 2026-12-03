package main

import "editmamei-core/internal/vault"

// Shared snippet prologues.
//
// Every filter fragment used to open with its own copy of the same four steps:
// bring the context helper into scope, refuse to run without a document,
// duplicate the layer unless the caller opted out, and confirm what is left can
// actually take a filter. Fourteen copies of that in this family alone, and one
// hundred and thirty-four copies of the document guard across all of them.
//
// Duplication that large is not just noise. It is why a fix to the guard had to
// be applied fourteen times to land, and why a fragment that forgot to bring a
// helper into scope failed only in Photoshop, at runtime, with a message that
// named neither the fragment nor the helper — a defect that reached production
// and then recurred.
//
// A fragment now states what it needs and the emitter composes the opening for
// it. There is one copy to fix, and a fragment cannot forget a helper it never
// had to remember.

// These helpers are also compiled into the Pro module, which can run on an older host
// whose script wrapper has no __kindOf (the module only checks the ABI). So they call
// it guarded and fall back to layer.kind there.
func init() {
	addFragments(map[string]string{
		// Slots: 1 = context helper body, 2 = the cTID/sTID helpers (empty for
		// fragments that use no Action Manager call), 3 = pre-copy guard
		// (FiltPreNorm, or FiltKindSO on the smart-filter path), 4 = duplicate-for-op
		// fragment, 5 = rasterize block (see FiltRast / FiltRastTrk / FiltRastSO),
		// 6 = kind guard (FiltKindNorm, or FiltKindSO on the smart-filter path).
		//
		// Slot 3 runs on the original layer before anything is copied, so a layer
		// no filter can take (an adjustment layer, a group) is refused without
		// leaving a duplicate behind.
		//
		// Slot 2 is the one that used to bite. A fragment calling sTID without
		// bringing the helpers into scope compiles, ships, and then fails inside
		// Photoshop with "sTID is not a function" — naming neither the fragment
		// nor the helper. Asking the prologue for it means the fragment states
		// the need once and cannot forget it.
		//
		// Slot 6 is a slot rather than a hardcoded line because the smart-filter
		// path needs the OPPOSITE check: it requires the Smart Object that the
		// normal path rasterizes away. One prologue with two interchangeable
		// guards beats two near-identical prologues that drift apart.
		vault.FiltPro: `
    %s
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;
    var layer = doc.activeLayer;
%s
    %s

    layer = doc.activeLayer;
%s
%s
  `,

		// The pre-copy guard on the default path: only kinds the rasterize block
		// can turn into pixels go on to be copied.
		vault.FiltPreNorm: `
    var __preKind = (typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind);
    if (__preKind !== LayerKind.NORMAL && __preKind !== LayerKind.TEXT && __preKind !== LayerKind.SMARTOBJECT) {
      throw new Error('This filter needs a pixel layer; the active layer is ' + __preKind);
    }
`,

		// Text layers cannot take a filter directly. A smart-object layer CAN —
		// an ordinary filter applied to a Smart Object becomes a re-editable
		// Smart Filter instead of failing (verified live on PS 27.2.0,
		// 2026-08-09: applyGaussianBlur / applyUnSharpMask / applyAddNoise /
		// applyMotionBlur all apply correctly to an un-rasterized Smart
		// Object). This block rasterizes it anyway ONLY because the DEFAULT
		// path here is the destructive bake, which needs real pixels — the
		// smart-filter path (FiltRastSO below) deliberately skips this block
		// so the Smart Object survives and the filter lands as a Smart Filter
		// instead. Where the caller let us duplicate, this rasterizes the copy
		// and the original survives untouched.
		vault.FiltRast: `
    if ((typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) === LayerKind.TEXT || (typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) === LayerKind.SMARTOBJECT) {
      layer.rasterize(RasterizeType.ENTIRELAYER);
    }
`,

		// Same, but records whether rasterizing happened so the fragment can
		// report it back to the caller.
		vault.FiltRastTrk: `
    var wasRasterized = false;

    if ((typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) === LayerKind.TEXT || (typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) === LayerKind.SMARTOBJECT) {
      layer.rasterize(RasterizeType.ENTIRELAYER);
      wasRasterized = true;
    }
`,

		// The smart-filter path rasterizes NOTHING: keeping the Smart Object is
		// the entire point, since that is what makes Photoshop record the filter
		// as a re-editable Smart Filter. wasRasterized is still declared so the
		// fragments that report it (applyGaussianBlur) compile on both paths; it
		// is always false here, which is the truth.
		vault.FiltRastSO: `
    var wasRasterized = false;
`,

		// The default guard: a filter needs real pixels, and by this point the
		// rasterize block has converted anything convertible.
		vault.FiltKindNorm: `
    if ((typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) !== LayerKind.NORMAL) {
      throw new Error('This filter needs a pixel layer; the active layer is ' + (typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind));
    }
`,

		// The smart-filter guard. Deliberately does NOT auto-convert: wrapping a
		// layer in a Smart Object changes what the layer IS, which is a bigger
		// step than a filter call should take on its own. Name the remedy and let
		// the caller choose it.
		vault.FiltKindSO: `
    if ((typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) !== LayerKind.SMARTOBJECT) {
      throw new Error('as_smart_filter needs a Smart Object; the active layer is ' + (typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind) + '. Convert it first with ps_convert_to_smart_object, or drop as_smart_filter to apply the filter destructively.');
    }
`,
	})
}
