package main

import "editmamei-core/internal/vault"

func init() {
	addFragments(map[string]string{
		// BrushOuter (br0) — main scaffold.
		// Slots (20 total):
		//   1  = getContextInfo body
		//   2  = jsLit(stroke tool's app.currentTool name)
		//   3  = duplicateForOp body
		//   4  = BrushDynSave (always)
		//   5  = fgColorBlock (BrushFgColor or "")
		//   6  = presetBlock (BrushPreset)
		//   7  = hardnessBlock (BrushDynHd or "")
		//   8  = brush_size number
		//   9  = cloneBlock (BrushClone or "")
		//   10 = dynWriteBlock (BrushDynWrite or "")
		//   11 = pointConstructions (assembled from BrushPoint per anchor)
		//   12 = closed ("true"/"false")
		//   13 = pointArrayLiteral
		//   14 = jsLit(tool)
		//   15 = TOOL_CONST (for tool_type string)
		//   16 = jsNum(brush_size) (for return)
		//   17 = jsBool(isSourceTool && hasSource)
		//   18 = jsNum(numAnchors)
		//   19 = jsBool(closed)
		//   20 = BrushDynRst (always)
		vault.BrushOuter: `
    %s

    // Tool options are read from the current tool, but written by a class reference to the
    // tool itself: a set on the application's currentToolOptions fails ("Set is not
    // currently available"), and a class reference reaches a tool whether or not it is current.
    var __bw_toolNm = %s;
    function __bw_readToolOptions() {
      var r = new ActionReference();
      r.putEnumerated(app.charIDToTypeID('capp'), app.charIDToTypeID('Ordn'), app.charIDToTypeID('Trgt'));
      return executeActionGet(r).getObjectValue(app.stringIDToTypeID('currentToolOptions'));
    }
    function __bw_writeToolOptions(toolName, opts) {
      var d = new ActionDescriptor();
      var r = new ActionReference();
      r.putClass(app.stringIDToTypeID(toolName));
      d.putReference(app.charIDToTypeID('null'), r);
      d.putObject(app.charIDToTypeID('T   '), app.stringIDToTypeID('currentToolOptions'), opts);
      executeAction(app.charIDToTypeID('setd'), d, DialogModes.NO);
    }

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;
    var layer = doc.activeLayer;

    if (__kindOf(layer) !== LayerKind.NORMAL) {
      throw new Error(
        'brush-stroke: active layer must be a pixel layer (kind=' +
        String(__kindOf(layer)) + '). Rasterize, select a pixel layer, or stamp visible first.'
      );
    }
    if (layer.allLocked || layer.pixelsLocked) {
      throw new Error('brush-stroke: active layer is locked. Unlock before stroking.');
    }

    %s

    // Only the layer that takes the paint is promoted: a copy of the Background is an
    // ordinary layer already, and the Background itself stays what it is under it. A
    // promoted one keeps its name, so a later call can still name it.
    var __bw_backgroundPromoted = false;
    if (doc.activeLayer.isBackgroundLayer) {
      try {
        var __bw_bgName = doc.activeLayer.name;
        doc.activeLayer.isBackgroundLayer = false;
        doc.activeLayer.name = __bw_bgName;
        __bw_backgroundPromoted = true;
      } catch (eBg) {
        var eSaid = new Error('brush-stroke: could not promote background layer: ' + eBg.message);
        try { eSaid.number = eBg.number; eSaid.line = eBg.line; } catch (eNum) {}
        throw eSaid;
      }
    }

    var __bw_savedFg = app.foregroundColor;
    var __bw_savedTool = null;
    var __bw_savedStrokeOptions = null;
    var __bw_opReq = null;
    var __bw_flReq = null;
    var __bw_hdReq = null;
    var __bw_hardnessApplied = false;
    var __bw_opacityApplied = false;
    var __bw_flowApplied = false;

    try {
      try { __bw_savedTool = app.currentTool; } catch (eTs) {}

      %s

      %s

      // A brush-family tool must be the ACTIVE tool for the Brsh.Trgt
      // "current brush" target to accept a setd — otherwise PS throws
      // "command Set is not currently available" (the active tool after a
      // fresh doc/layer is usually Move). Each brush tool keeps its own brush, so
      // the preset, hardness and size go on the stroke tool's. Restored in finally.
      try { app.currentTool = __bw_toolNm; } catch (eTa) {}

      %s

      %s

      // Brush SIZE via Brsh.Trgt masterDiameter — which only takes once a brush
      // PRESET is the current brush. The preset block above now ALWAYS selects one
      // (a default 'Soft Round' when none was named), so this sizes correctly.
      // History (PS 2026): with NO active preset this set produced a 1px tip
      // (apply_brush_stroke "stroked" but invisible); the currentToolOptions.brush
      // .diameter route — the obvious "live brush" path — is REJECTED on PS 2026
      // ("not available in this version"). The preset + masterDiameter route is the
      // one that works: live-verified 2026-06-26, size 15 → ~24px band, 120 → ~193px
      // (soft falloff widens the bounds past the nominal diameter, but width tracks
      // the request). Non-fatal: stroke at the current size beats aborting.
      var __bw_sizeApplied = false;
      try {
        var __bw_sd = new ActionDescriptor();
        var __bw_sr = new ActionReference();
        __bw_sr.putEnumerated(
          app.charIDToTypeID('Brsh'),
          app.charIDToTypeID('Ordn'),
          app.charIDToTypeID('Trgt')
        );
        __bw_sd.putReference(app.charIDToTypeID('null'), __bw_sr);
        var __bw_sinner = new ActionDescriptor();
        __bw_sinner.putUnitDouble(app.stringIDToTypeID('masterDiameter'), app.charIDToTypeID('#Pxl'), %s);
        __bw_sd.putObject(app.charIDToTypeID('T   '), app.charIDToTypeID('Brsh'), __bw_sinner);
        executeAction(app.charIDToTypeID('setd'), __bw_sd, DialogModes.NO);
        __bw_sizeApplied = true;
      } catch (eSz) {
        __bw_sizeApplied = false;
      }

      %s

      %s

      // Path points set through the DOM are points (1/72 inch), whatever the ruler units say:
      // pixels are scaled by 72 / resolution (BrushPoint applies it).
      var __bw_k = 72 / doc.resolution;
      %s
      var __bw_sub = new SubPathInfo();
      __bw_sub.closed = %s;
      __bw_sub.operation = ShapeOperation.SHAPEXOR;
      __bw_sub.entireSubPath = [%s];

      var __bw_pathName = '__bw_stroke_' + new Date().getTime();
      var __bw_path = doc.pathItems.add(__bw_pathName, [__bw_sub]);

      // Stroke the path via the ActionManager 'Strk' command, NOT
      // PathItem.strokePath(): the DOM method is the long-standing Adobe no-op —
      // it "succeeds" but deposits a 1px hairline regardless of the brush (verified
      // live 2026-06-26: DOM band = 1px vs AM band = 147px). The AM 'Strk' strokes
      // the active path with the tool named in 'Usng'; the tool is addressed by its
      // app.currentTool NAME via stringIDToTypeID (also live-verified —
      // Usng=sTID('paintbrushTool') deposits the full-width stroke). We set the
      // tool active so its per-tool options (opacity/flow/mode) and the brush
      // sized above apply.
      try { app.currentTool = __bw_toolNm; } catch (eTtl) {}

      // Report an override as applied only when the stroke tool reads it back.
      // Some tools have no such option (pencil has no flow; dodge, burn and sponge
      // have neither opacity nor flow).
      try {
        var __bw_now = __bw_readToolOptions();
        var __bw_sOp = app.stringIDToTypeID('opacity');
        var __bw_sFl = app.stringIDToTypeID('flow');
        var __bw_sBr = app.stringIDToTypeID('brush');
        var __bw_sHd = app.stringIDToTypeID('hardness');
        if (__bw_opReq !== null && __bw_now.hasKey(__bw_sOp)) {
          __bw_opacityApplied = __bw_now.getInteger(__bw_sOp) === __bw_opReq;
        }
        if (__bw_flReq !== null && __bw_now.hasKey(__bw_sFl)) {
          __bw_flowApplied = __bw_now.getInteger(__bw_sFl) === __bw_flReq;
        }
        if (__bw_hdReq !== null && __bw_now.hasKey(__bw_sBr)) {
          var __bw_nowBrush = __bw_now.getObjectValue(__bw_sBr);
          if (__bw_nowBrush.hasKey(__bw_sHd)) {
            __bw_hardnessApplied = Math.abs(__bw_nowBrush.getUnitDoubleValue(__bw_sHd) - __bw_hdReq) < 0.5;
          }
        }
      } catch (eRb) {}

      try {
        var __bw_strkDesc = new ActionDescriptor();
        var __bw_strkRef = new ActionReference();
        __bw_strkRef.putEnumerated(
          app.charIDToTypeID('Path'),
          app.charIDToTypeID('Ordn'),
          app.charIDToTypeID('Trgt')
        );
        __bw_strkDesc.putReference(app.charIDToTypeID('null'), __bw_strkRef);
        __bw_strkDesc.putClass(app.charIDToTypeID('Usng'), app.stringIDToTypeID(__bw_toolNm));
        executeAction(app.charIDToTypeID('Strk'), __bw_strkDesc, DialogModes.NO);
      } catch (eSk) {
        try { __bw_path.remove(); } catch (eR) {}
        var eSaid = new Error('brush-stroke: stroke-path (Strk) failed: ' + eSk.message);
        try { eSaid.number = eSk.number; eSaid.line = eSk.line; } catch (eNum) {}
        throw eSaid;
      }

      var __bw_pathRemoved = false;
      try {
        __bw_path.remove();
        __bw_pathRemoved = true;
      } catch (eR) {}

      return {
        stroked: true,
        tool: %s,
        tool_type: 'ToolType.%s',
        brush_size: %s,
        preset_applied: __bw_presetApplied,
        size_applied: __bw_sizeApplied,
        hardness_applied: __bw_hardnessApplied,
        opacity_applied: __bw_opacityApplied,
        flow_applied: __bw_flowApplied,
        clone_source_set: %s,
        anchors: %s,
        closed: %s,
        path_removed: __bw_pathRemoved,
        background_promoted: __bw_backgroundPromoted,
        target_was_copy: __opTargetIsCopy,
        target_layer_name: doc.activeLayer.name,
        original_layer_name: __opOriginalName,
        context: getContextInfo()
      };
    } finally {
      try { app.foregroundColor = __bw_savedFg; } catch (eFg) {}
      %s
      if (__bw_savedTool !== null) { try { app.currentTool = __bw_savedTool; } catch (eTr) {} }
    }
  `,

		// BrushFgColor (br1) — foreground color setup. Slots: r, g, b.
		vault.BrushFgColor: `
      var __bw_fg = new SolidColor();
      __bw_fg.rgb.red = %s;
      __bw_fg.rgb.green = %s;
      __bw_fg.rgb.blue = %s;
      app.foregroundColor = __bw_fg;
  `,

		// BrushPreset (br2) — preset selection with Soft/Hard Round fallback. Slot: jsLit(preset).
		vault.BrushPreset: `
      var __bw_presetFallbacks = [%s, 'Soft Round', 'Hard Round'];
      var __bw_presetApplied = null;
      for (var __bw_pi = 0; __bw_pi < __bw_presetFallbacks.length; __bw_pi++) {
        try {
          var __bw_pd = new ActionDescriptor();
          var __bw_pr = new ActionReference();
          __bw_pr.putName(app.charIDToTypeID('Brsh'), __bw_presetFallbacks[__bw_pi]);
          __bw_pd.putReference(app.charIDToTypeID('null'), __bw_pr);
          executeAction(app.charIDToTypeID('slct'), __bw_pd, DialogModes.NO);
          __bw_presetApplied = __bw_presetFallbacks[__bw_pi];
          break;
        } catch (ePre) {}
      }
  `,

		// BrushClone (br4) — clone/healing source descriptor. Slots: sourceLayerNameExpr, x, y.
		vault.BrushClone: `
      var __bw_sourceLayerName = %s;
      try {
        var __bw_cd = new ActionDescriptor();
        var __bw_cr = new ActionReference();
        __bw_cr.putProperty(app.charIDToTypeID('Prpr'), app.charIDToTypeID('ClnS'));
        __bw_cr.putEnumerated(
          app.charIDToTypeID('capp'),
          app.charIDToTypeID('Ordn'),
          app.charIDToTypeID('Trgt')
        );
        __bw_cd.putReference(app.charIDToTypeID('null'), __bw_cr);
        var __bw_ct = new ActionDescriptor();
        var __bw_csrc = new ActionReference();
        __bw_csrc.putName(app.charIDToTypeID('Lyr '), __bw_sourceLayerName);
        __bw_ct.putReference(app.charIDToTypeID('Srce'), __bw_csrc);
        var __bw_cpos = new ActionDescriptor();
        __bw_cpos.putUnitDouble(app.charIDToTypeID('Hrzn'), app.charIDToTypeID('#Pxl'), %s);
        __bw_cpos.putUnitDouble(app.charIDToTypeID('Vrtc'), app.charIDToTypeID('#Pxl'), %s);
        __bw_ct.putObject(app.charIDToTypeID('Pstn'), app.charIDToTypeID('Pnt '), __bw_cpos);
        __bw_cd.putObject(app.charIDToTypeID('T   '), app.charIDToTypeID('ImgP'), __bw_ct);
        executeAction(app.charIDToTypeID('setd'), __bw_cd, DialogModes.NO);
      } catch (eCs) {
        var eSaid = new Error('brush-stroke: failed to set clone source: ' + eCs.message);
        try { eSaid.number = eCs.number; eSaid.line = eCs.line; } catch (eNum) {}
        throw eSaid;
      }
  `,

		// BrushDynSave (br5) — save the stroke tool's options (its brush takes the
		// preset, hardness and size). Reading needs the tool current; BrushDynRst
		// writes them back by class. No slots.
		vault.BrushDynSave: `
      try {
        app.currentTool = __bw_toolNm;
        __bw_savedStrokeOptions = __bw_readToolOptions();
      } catch (eSaveSt) {}
  `,

		// BrushDynWrite (br6) — opacity and flow, written to the stroke tool by class.
		// Slots: opBlock, flBlock (each BrushDynOp/BrushDynFl or "").
		vault.BrushDynWrite: `
      var __bw_dynOpts = new ActionDescriptor();
      %s
      %s
      try { __bw_writeToolOptions(__bw_toolNm, __bw_dynOpts); } catch (eDyn) {}
  `,

		// BrushDynOp (br7) — opacity. Slot: opacity percent (integer).
		vault.BrushDynOp: `
      __bw_opReq = %s;
      __bw_dynOpts.putInteger(app.stringIDToTypeID('opacity'), __bw_opReq);
  `,

		// BrushDynFl (br8) — flow. Slot: flow percent (integer).
		vault.BrushDynFl: `
      __bw_flReq = %s;
      __bw_dynOpts.putInteger(app.stringIDToTypeID('flow'), __bw_flReq);
  `,

		// BrushDynHd (br9) — hardness via Brsh.Trgt, before the size set: a hardness set
		// resets the diameter, and one set carrying both drops the hardness. Slot: percent.
		vault.BrushDynHd: `
      __bw_hdReq = %s;
      try {
        var __bw_hd = new ActionDescriptor();
        var __bw_hr = new ActionReference();
        __bw_hr.putEnumerated(
          app.charIDToTypeID('Brsh'),
          app.charIDToTypeID('Ordn'),
          app.charIDToTypeID('Trgt')
        );
        __bw_hd.putReference(app.charIDToTypeID('null'), __bw_hr);
        var __bw_hinner = new ActionDescriptor();
        __bw_hinner.putUnitDouble(app.stringIDToTypeID('hardness'), app.charIDToTypeID('#Prc'), __bw_hdReq);
        __bw_hd.putObject(app.charIDToTypeID('T   '), app.charIDToTypeID('Brsh'), __bw_hinner);
        executeAction(app.charIDToTypeID('setd'), __bw_hd, DialogModes.NO);
      } catch (eHd) {}
  `,

		// BrushDynRst (br10) — put back the options BrushDynSave read. No slots.
		vault.BrushDynRst: `
      if (__bw_savedStrokeOptions !== null) {
        try { __bw_writeToolOptions(__bw_toolNm, __bw_savedStrokeOptions); } catch (eRstSt) {}
      }
  `,

		// BrushPoint (br11) — one PathPointInfo construction. Slots (11): i×5, kind, ax, ay, lx, ly, rx, ry.
		// Inverted handle mapping: leftDirection = out-handle, rightDirection = in-handle (Adobe doc bug).
		// The caller defines __bw_k = 72 / doc.resolution first: DOM path coordinates are points, not pixels.
		vault.BrushPoint: `
      var __bw_p%s = new PathPointInfo();
      __bw_p%s.kind = PointKind.%s;
      __bw_p%s.anchor = [%s * __bw_k, %s * __bw_k];
      __bw_p%s.leftDirection = [%s * __bw_k, %s * __bw_k];
      __bw_p%s.rightDirection = [%s * __bw_k, %s * __bw_k];
  `,
	})
}
