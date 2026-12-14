package main

import (
	"regexp"
	"strings"
	"testing"
)

// before fails the test unless a occurs in s, and before b when b is given.
func before(t *testing.T, s, a, b, why string) {
	t.Helper()
	ia := strings.Index(s, a)
	if ia < 0 {
		t.Fatalf("missing %q (%s)", a, why)
	}
	if b == "" {
		return
	}
	ib := strings.Index(s, b)
	if ib < 0 {
		t.Fatalf("missing %q (%s)", b, why)
	}
	if ia > ib {
		t.Errorf("%q must come before %q: %s", a, b, why)
	}
}

const dupMarker = "__opOriginal.duplicate()"

// Stroke and fill refuse a non-pixel layer before duplicating it, so a refusal
// leaves no "Stroke Path (...)" / "Fill Path (...)" copy behind.
func TestPathStrokeAndFillCheckLayerKindBeforeDuplicate(t *testing.T) {
	stroke := strokePath("", false, "brush", false)
	before(t, stroke, "throw new Error('Can only stroke a path onto a pixel layer", dupMarker, "stroke refusal before the copy")
	fill := fillPath("", false, 0, 0, 0, 100, "normal", 0, true, false)
	before(t, fill, "throw new Error('Can only fill a path on a pixel layer", dupMarker, "fill refusal before the copy")
}

// The Color Lookup bake loads the LUT by path into a Color Lookup layer and merges
// it down. Raw bytes through the colorLookup event are stored but never rendered.
func TestApplyColorLookupBakesByPath(t *testing.T) {
	out := applyColorLookup("Candlelight.CUBE", false)
	if strings.Contains(out, "LUT3DFileData") {
		t.Error("the bake must not send raw LUT bytes")
	}
	before(t, out, "Color Lookup bake requires a pixel layer", dupMarker, "kind check before the copy")
	before(t, out, "is a .look file", dupMarker, "LUT resolution and refusals before the copy")
	before(t, out, "__clUsing.putClass(cTID('Type'), sTID('colorLookup'));", "__look.putPath(sTID('from'), __lutFile);", "layer made, then loaded by path")
	before(t, out, "__look.putPath(sTID('from'), __lutFile);", "layer = __clLayer.merge();", "loaded, then merged down")
	before(t, out, "try { __clLayer.remove(); } catch (eRm) {}", "", "a failed load removes the empty layer")
	before(t, out, "layer = __clLayer.merge();", "try { __clLayer.remove(); } catch (eRm2) {}", "a failed merge removes the LUT layer")
	before(t, out, "layer = __clLayer.merge();", "if (__lutTemp) { try { __lutFile.remove(); } catch (eT) {} }", "the temp .cube is removed after the merge, in the finally")
	before(t, out, "Folder.temp + '/editmamei-lut-' + new Date().getTime()", "", "the temp .cube name is unique per run")
	before(t, out, "try { __lutFile.remove(); } catch (eR) {}", "__lutTemp = true;", "a failed write removes the partial .cube")
}

// Selecting by name keeps a hidden layer hidden: select by id with MkVs false,
// not the DOM's activeLayer =, which shows the layer.
func TestSelectLayerKeepsHiddenLayerHidden(t *testing.T) {
	out := selectLayer("Sky")
	before(t, out, "__selDesc.putBoolean(charIDToTypeID('MkVs'), false);", "executeAction(charIDToTypeID('slct'), __selDesc", "make-visible off on the select")
	before(t, out, "executeAction(charIDToTypeID('slct'), __selDesc", "doc.activeLayer = found;", "the DOM select is only the fallback")
	before(t, out, "if (!__wasVisible) { try { found.visible = false; }", "", "the fallback re-hides the layer")
	before(t, out, "visible: found.visible", "", "the result reports visibility")
}

// Tool options go through a class reference to the tool: a set on the
// application's currentToolOptions fails ("Set is not currently available").
// Hardness goes before size (a hardness set resets the diameter), overrides are
// reported only when read back, and the user's options are always restored.
func TestApplyBrushStrokeWritesToolOptionsByClass(t *testing.T) {
	params := map[string]any{
		"tool":         "brush",
		"path":         []any{map[string]any{"x": 10.0, "y": 10.0}, map[string]any{"x": 90.0, "y": 10.0}},
		"opacity_pct":  40.4,
		"flow_pct":     30.0,
		"hardness_pct": 50.0,
	}
	out, err := applyBrushStroke(params)
	if err != nil {
		t.Fatal(err)
	}
	if regexp.MustCompile(`putProperty\([^;]*currentToolOptions`).MatchString(out) {
		t.Error("tool options must not be set through the application's currentToolOptions property")
	}
	before(t, out, "r.putClass(app.stringIDToTypeID(toolName));", "", "class-reference write")
	before(t, out, "__bw_opReq = 40;", "", "opacity rounded to a whole percent")
	before(t, out, "__bw_savedStrokeOptions = __bw_readToolOptions();", "__bw_presetFallbacks", "save before the preset changes the brush")
	before(t, out, "__bw_hdReq = 50;", "masterDiameter", "hardness before size")
	before(t, out, "__bw_opacityApplied = __bw_now.getInteger(__bw_sOp) === __bw_opReq;", "executeAction(app.charIDToTypeID('Strk')", "read back before the stroke")
	before(t, out, "__bw_writeToolOptions(__bw_toolNm, __bw_savedStrokeOptions);", "", "restore the user's brush")
	if strings.Contains(out, "app.currentTool = 'paintbrushTool'") {
		t.Error("each brush tool keeps its own brush: size the stroke tool's, not the paintbrush's")
	}

	plain, err := applyBrushStroke(map[string]any{
		"tool": "pencil",
		"path": []any{map[string]any{"x": 10.0, "y": 10.0}, map[string]any{"x": 90.0, "y": 10.0}},
	})
	if err != nil {
		t.Fatal(err)
	}
	before(t, plain, "__bw_writeToolOptions(__bw_toolNm, __bw_savedStrokeOptions);", "", "restore even with no overrides")
	if strings.Contains(plain, "__bw_dynOpts") {
		t.Error("no opacity or flow given: nothing to write")
	}
}
