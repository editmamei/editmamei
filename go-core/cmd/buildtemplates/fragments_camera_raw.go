package main

import "editmamei-core/internal/vault"

// applyCameraRaw — apply / re-edit / read a Camera Raw Smart Filter.
// Slot order: helperFunctions, getContextInfo, mode (jsLit), putBlock (raw JSX
// operating on the descriptor var 'acr'). The re-edit path is a read-modify-
// write: read the existing Fltr descriptor, override only the requested keys
// (ActionDescriptor.putX overwrites), and re-emit the whole object so every
// other slider survives.
func init() {
	fragments[vault.CameraRaw] = `
    %s

    %s

    if (app.documents.length === 0) { throw new Error('No document is open in Photoshop'); }
    var doc = app.activeDocument;
    var mode = %s;
    var layer = doc.activeLayer;

    // Read the Camera Raw filter descriptor off the active layer's Smart-Filter
    // list, or null if the layer has no ACR Smart Filter. On READ, filterFX is
    // nested inside the layer's smartObject compound (NOT a top-level layer key
    // — verified live 2026-07-04); the setd WRITE path addresses it as a filterFX
    // index reference on the layer, an intentional read/write asymmetry.
    function readAcrFilter() {
      var ref = new ActionReference();
      ref.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
      var ld = executeActionGet(ref);
      var soKey = stringIDToTypeID('smartObject');
      if (!ld.hasKey(soKey)) return null;
      var so = ld.getObjectValue(soKey);
      var fxKey = stringIDToTypeID('filterFX');
      if (!so.hasKey(fxKey)) return null;
      var fxList = so.getList(fxKey);
      var fltrKey = charIDToTypeID('Fltr');
      for (var i = 0; i < fxList.count; i++) {
        var fxObj = fxList.getObjectValue(i);
        if (!fxObj.hasKey(fltrKey)) continue;
        try {
          var cls = typeIDToStringID(fxObj.getClass(fltrKey));
          if (cls && cls.indexOf('Camera Raw') === -1) continue;
        } catch (eCls) {
          // getClass unavailable on this PS build — fall through and accept the
          // first Fltr (dev-tier heuristic; revisit for a stricter class match
          // if a layer can carry a non-ACR smart filter alongside an ACR one).
        }
        return fxObj.getObjectValue(fltrKey);
      }
      return null;
    }

    // Generic reader — surfaces the current slider values so the caller can
    // see state before a re-tune. Keys come back as their charID/stringID.
    function acrToObject(d) {
      var o = {};
      for (var i = 0; i < d.count; i++) {
        var k = d.getKey(i);
        var name = '';
        try { name = typeIDToStringID(k); } catch (e1) {}
        if (!name) { try { name = typeIDToCharID(k); } catch (e2) { name = String(k); } }
        var t = d.getType(k);
        try {
          if (t === DescValueType.INTEGERTYPE) o[name] = d.getInteger(k);
          else if (t === DescValueType.DOUBLETYPE) o[name] = d.getDouble(k);
          else if (t === DescValueType.STRINGTYPE) o[name] = d.getString(k);
          else if (t === DescValueType.BOOLEANTYPE) o[name] = d.getBoolean(k);
          else if (t === DescValueType.ENUMERATEDTYPE) { try { o[name] = typeIDToStringID(d.getEnumerationValue(k)); } catch (eEn) {} }
        } catch (e3) {}
      }
      return o;
    }

    if (mode === 'read') {
      var curR = readAcrFilter();
      if (curR === null) throw new Error('No Camera Raw Smart Filter found on the active layer. Apply one first with develop op=adjust_layer.');
      return { mode: 'read', target_layer_name: layer.name, values: acrToObject(curR), context: getContextInfo() };
    }

    // apply/adjust both need a Smart Object. Apply auto-converts (non-destructive);
    // adjust requires an existing ACR Smart Filter.
    var wasConverted = false;
    // __kindOf (the CE script wrapper, 1.10.2+) reads the kind without throwing on
    // Photoshop 27.3+ Clarity/Dehaze and Grain layers; an older host lacks it.
    var layerKind = typeof __kindOf === 'function' ? __kindOf(layer) : layer.kind;
    if (layerKind !== LayerKind.SMARTOBJECT) {
      if (mode === 'adjust_existing') {
        throw new Error('adjust_existing requires an existing Camera Raw Smart Filter, but the active layer is not a Smart Object.');
      }
      // An adjustment layer (layerKind 2) has no pixels: converting it leaves an empty Smart
      // Object, loses the adjustment, and the filter then changes nothing.
      var isAdjustment = false;
      try {
        var kref = new ActionReference();
        kref.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
        isAdjustment = executeActionGet(kref).getInteger(stringIDToTypeID('layerKind')) === 2;
      } catch (eKind) {}
      if (isAdjustment) {
        throw new Error('Camera Raw needs a layer with pixels, and "' + layer.name + '" is an adjustment layer. Name the photo layer in layer.');
      }
      if (layer.isBackgroundLayer) {
        try { var __bgName = layer.name; layer.isBackgroundLayer = false; layer.name = __bgName; } catch (eBg) {
          var eSaid = new Error('Could not promote background layer: ' + (eBg.message || String(eBg)));
          try { eSaid.number = eBg.number; eSaid.line = eBg.line; } catch (eNum) {}
          throw eSaid;
        }
      }
      executeAction(stringIDToTypeID('newPlacedLayer'), undefined, DialogModes.NO);
      layer = doc.activeLayer;
      wasConverted = true;
    }

    var acr;
    if (mode === 'adjust_existing') {
      acr = readAcrFilter();
      if (acr === null) throw new Error('No existing Camera Raw Smart Filter to adjust. Use mode=apply to create one.');
    } else {
      acr = new ActionDescriptor();
      acr.putString(charIDToTypeID('CrVe'), '18.2.2');
      acr.putInteger(charIDToTypeID('PrVN'), 6);
      acr.putInteger(charIDToTypeID('PrVe'), 251920384);
    }

    // --- per-slider overrides (emitter-generated) ---
    %s

    if (mode === 'adjust_existing') {
      var setdDesc = new ActionDescriptor();
      var tref = new ActionReference();
      tref.putIndex(stringIDToTypeID('filterFX'), 1);
      tref.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
      setdDesc.putReference(charIDToTypeID('null'), tref);
      var fxWrap = new ActionDescriptor();
      fxWrap.putObject(charIDToTypeID('Fltr'), stringIDToTypeID('Adobe Camera Raw Filter'), acr);
      setdDesc.putObject(stringIDToTypeID('filterFX'), stringIDToTypeID('filterFX'), fxWrap);
      executeAction(charIDToTypeID('setd'), setdDesc, DialogModes.NO);
    } else {
      executeAction(stringIDToTypeID('Adobe Camera Raw Filter'), acr, DialogModes.NO);
    }

    // Re-read the applied Smart-Filter descriptor so the returned values are the
    // ACTUAL on-layer state (objective confirmation the op landed), not an echo
    // of the input. Falls back to the sent descriptor if the read-back fails.
    var confirmed = readAcrFilter();
    return {
      mode: mode,
      target_was_converted_to_smart_object: wasConverted,
      target_layer_name: layer.name,
      values: acrToObject(confirmed !== null ? confirmed : acr),
      context: getContextInfo()
    };
  `
}
