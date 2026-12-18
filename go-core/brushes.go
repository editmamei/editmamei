package main

import (
	"fmt"
	"math"
	"strings"

	"editmamei-core/internal/vault"
)

var brushToolConstMap = map[string]string{
	"healing_brush":     "HEALINGBRUSH",
	"clone_stamp":       "CLONESTAMP",
	"burn":              "BURN",
	"dodge":             "DODGE",
	"blur":              "BLUR",
	"sharpen":           "SHARPEN",
	"smudge":            "SMUDGE",
	"brush":             "BRUSH",
	"pencil":            "PENCIL",
	"eraser":            "ERASER",
	"pattern_stamp":     "PATTERNSTAMP",
	"art_history_brush": "ARTHISTORYBRUSH",
	"history_brush":     "HISTORYBRUSH",
	"color_replacement": "COLORREPLACEMENTTOOL",
	"background_eraser": "BACKGROUNDERASER",
	"sponge":            "SPONGE",
}

// brushToolNameMap maps each tool to its app.currentTool NAME — the identifier
// the AM 'Strk' command's `Usng` class accepts via stringIDToTypeID (and the name
// we set active so per-tool options apply). Replaces the ToolType-enum path used
// by the dead PathItem.strokePath(). Live-verified 2026-06-26; the healing brush
// (magicStampTool), sponge (saturationTool) and art history brush (artBrushTool) names
// live-verified on Photoshop 28.0.1 (Windows 11), where healingBrushTool, spongeTool and
// artHistoryBrushTool cannot be selected or stroked. color_replacement has no entry:
// see unscriptableBrushTools.
var brushToolNameMap = map[string]string{
	"healing_brush":     "magicStampTool",
	"clone_stamp":       "cloneStampTool",
	"burn":              "burnInTool",
	"dodge":             "dodgeTool",
	"blur":              "blurTool",
	"sharpen":           "sharpenTool",
	"smudge":            "smudgeTool",
	"brush":             "paintbrushTool",
	"pencil":            "pencilTool",
	"eraser":            "eraserTool",
	"pattern_stamp":     "patternStampTool",
	"art_history_brush": "artBrushTool",
	"history_brush":     "historyBrushTool",
	"background_eraser": "backgroundEraserTool",
	"sponge":            "saturationTool",
}

// unscriptableBrushTools are tools no script could select on Photoshop 28.0.1 (Windows 11),
// so a stroke with them can only fail; they are refused before any script runs. For the
// Color Replacement tool, app.currentTool and an AM slct by stringID both refused
// colorReplacementTool, colorReplacementBrushTool, colorReplaceTool, colorReplacerTool,
// colorReplacementBrush, replaceColorTool, colorReplacement and colorReplaceBrushTool, with
// and without a document open. The Mixer Brush (wetBrushTool) is refused the same way on
// that machine; whether its toolbar layout was the default is not known. Mirrored by
// UNSCRIPTABLE_BRUSH_TOOLS in src/api/brush-tool-names.ts (tests/spec/brush-tool-names.test.ts).
var unscriptableBrushTools = map[string]string{
	"color_replacement": "Photoshop refuses every tool name tried for the Color Replacement tool, " +
		"so a script can't select it. To recolor an area, select it by color, then add a " +
		"hue/saturation adjustment layer.",
}

var sourceRequiringBrushTools = map[string]bool{
	"clone_stamp":   true,
	"healing_brush": true,
}

func applyBrushStroke(params map[string]any) (string, error) {
	tool := strParam(params, "tool", "")
	if tool == "" {
		return "", fmt.Errorf("applyBrushStroke: missing required field 'tool'")
	}
	toolConst, ok := brushToolConstMap[tool]
	if !ok {
		return "", fmt.Errorf("applyBrushStroke: unsupported tool %q", tool)
	}
	if reason, refused := unscriptableBrushTools[tool]; refused {
		return "", fmt.Errorf("applyBrushStroke: %s can't run: %s", tool, reason)
	}
	brushToolName := brushToolNameMap[tool] // app.currentTool name for the AM Strk Usng
	isSourceTool := sourceRequiringBrushTools[tool]

	pathRaw, _ := params["path"].([]any)
	if len(pathRaw) < 2 {
		return "", fmt.Errorf("applyBrushStroke: path requires at least 2 anchor points")
	}

	brushSize := numParam(params, "brush_size", 30)
	closed := boolParam(params, "closed", false)
	applyToActive := boolParam(params, "apply_to_active_layer", false)

	// optional foreground_color
	var fgR, fgG, fgB float64
	hasFgColor := false
	if fgMap, ok2 := params["foreground_color"].(map[string]any); ok2 {
		fgR = numParam(fgMap, "red", 0)
		fgG = numParam(fgMap, "green", 0)
		fgB = numParam(fgMap, "blue", 0)
		hasFgColor = true
	}

	// optional brush_preset
	brushPreset, hasBrushPreset := optStrParam(params, "brush_preset")

	// source_point (required for clone_stamp / healing_brush)
	var srcLayerExpr string
	var srcX, srcY float64
	hasSource := false
	if srcMap, ok2 := params["source_point"].(map[string]any); ok2 {
		srcX = numParam(srcMap, "x", 0)
		srcY = numParam(srcMap, "y", 0)
		if layerName, hasLN := optStrParam(srcMap, "layer_name"); hasLN {
			srcLayerExpr = jsLit(layerName)
		} else {
			srcLayerExpr = "doc.activeLayer.name"
		}
		hasSource = true
	} else if isSourceTool {
		return "", fmt.Errorf(
			"applyBrushStroke: tool %q requires source_point ({x, y, layer_name?})", tool,
		)
	}

	// optional dynamics overrides
	opacityPct, hasOpacity := optNumParam(params, "opacity_pct")
	flowPct, hasFlow := optNumParam(params, "flow_pct")
	hardnessPct, hasHardness := optNumParam(params, "hardness_pct")

	// -- build conditional blocks --

	var fgColorBlock string
	if hasFgColor {
		fgColorBlock = fmt.Sprintf(tpl[vault.BrushFgColor],
			jsNum(fgR), jsNum(fgG), jsNum(fgB),
		)
	}

	// Always select a brush PRESET before sizing. A computed preset (Soft Round)
	// must be the current brush for the Brsh.Trgt masterDiameter size set to take
	// on PS 2026 — without one it produces a 1px tip. When no preset is named we
	// default to "Soft Round" (the BrushPreset template's own fallback chain
	// guarantees a hit).
	presetName := brushPreset
	if !hasBrushPreset {
		presetName = "Soft Round"
	}
	presetBlock := fmt.Sprintf(tpl[vault.BrushPreset], jsLit(presetName))

	var hardnessBlock string
	if hasHardness {
		hardnessBlock = fmt.Sprintf(tpl[vault.BrushDynHd], jsNum(hardnessPct))
	}

	var cloneBlock string
	if isSourceTool && hasSource {
		cloneBlock = fmt.Sprintf(tpl[vault.BrushClone],
			srcLayerExpr, jsNum(srcX), jsNum(srcY),
		)
	}

	// Photoshop stores opacity and flow as whole percents; round so the read-back
	// that sets opacity_applied / flow_applied compares like with like.
	var dynWriteBlock string
	if hasOpacity || hasFlow {
		var opBlock, flBlock string
		if hasOpacity {
			opBlock = fmt.Sprintf(tpl[vault.BrushDynOp], jsNum(math.Round(opacityPct)))
		}
		if hasFlow {
			flBlock = fmt.Sprintf(tpl[vault.BrushDynFl], jsNum(math.Round(flowPct)))
		}
		dynWriteBlock = fmt.Sprintf(tpl[vault.BrushDynWrite], opBlock, flBlock)
	}

	// -- assemble per-anchor PathPointInfo constructions --
	// Adobe doc inversion: leftDirection = out handle, rightDirection = in handle.
	pointParts := make([]string, 0, len(pathRaw))
	pointArrayItems := make([]string, 0, len(pathRaw))
	for idx, pRaw := range pathRaw {
		p, ok2 := pRaw.(map[string]any)
		if !ok2 {
			return "", fmt.Errorf("applyBrushStroke: path[%d] is not an object", idx)
		}
		ax := numParam(p, "x", 0)
		ay := numParam(p, "y", 0)

		inArr, _ := p["in"].([]any)
		outArr, _ := p["out"].([]any)
		hasIn := len(inArr) == 2
		hasOut := len(outArr) == 2

		kind := "CORNERPOINT"
		if hasIn && hasOut {
			kind = "SMOOTHPOINT"
		}

		var lx, ly, rx, ry float64
		if hasOut {
			lx, _ = outArr[0].(float64)
			ly, _ = outArr[1].(float64)
		} else {
			lx, ly = ax, ay
		}
		if hasIn {
			rx, _ = inArr[0].(float64)
			ry, _ = inArr[1].(float64)
		} else {
			rx, ry = ax, ay
		}

		iStr := fmt.Sprintf("%d", idx)
		pointPart := fmt.Sprintf(tpl[vault.BrushPoint],
			iStr, iStr, kind,
			iStr, jsNum(ax), jsNum(ay),
			iStr, jsNum(lx), jsNum(ly),
			iStr, jsNum(rx), jsNum(ry),
		)
		pointParts = append(pointParts, pointPart)
		pointArrayItems = append(pointArrayItems, fmt.Sprintf("__bw_p%d", idx))
	}
	pointConstructions := strings.Join(pointParts, "\n")
	pointArrayLiteral := strings.Join(pointArrayItems, ", ")

	return fmt.Sprintf(tpl[vault.BrushOuter],
		getContextInfo(),     // 1: getContextInfo helper body
		jsLit(brushToolName), // 2: stroke tool's app.currentTool name
		duplicateForOp("Brush Stroke", applyToActive), // 3: duplicateForOp body
		tpl[vault.BrushDynSave],                       // 4: save the user's tool options
		fgColorBlock,                                  // 5: fgColorBlock
		presetBlock,                                   // 6: presetBlock
		hardnessBlock,                                 // 7: hardness, before size
		jsNum(brushSize),                              // 8: masterDiameter value
		cloneBlock,                                    // 9: cloneBlock
		dynWriteBlock,                                 // 10: opacity / flow write
		pointConstructions,                            // 11: pointConstructions
		jsBool(closed),                                // 12: sub.closed
		pointArrayLiteral,                             // 13: entireSubPath array
		jsLit(tool),                                   // 14: tool name in return
		toolConst,                                     // 15: ToolType.<CONST> in tool_type string
		jsNum(brushSize),                              // 16: brush_size in return
		jsBool(isSourceTool && hasSource),             // 17: clone_source_set
		jsNum(float64(len(pathRaw))),                  // 18: anchors count
		jsBool(closed),                                // 19: closed in return
		tpl[vault.BrushDynRst],                        // 20: restore the user's tool options
	), nil
}
