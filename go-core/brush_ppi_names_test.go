package main

import (
	"strings"
	"testing"
)

// Photoshop reads DOM path points as points (1/72 inch), whatever the ruler units say, so a
// 300 ppi photo put every stroke 4.17x too far out. The snippets scale pixels by
// 72 / resolution; __bw_k has to exist before the first point is built.
func TestBrushStrokeScalesPathPointsByResolution(t *testing.T) {
	out, err := applyBrushStroke(map[string]any{
		"tool": "brush",
		"path": []any{map[string]any{"x": 100.0, "y": 150.0}, map[string]any{"x": 300.0, "y": 150.0}},
	})
	if err != nil {
		t.Fatal(err)
	}
	before(t, out, "var __bw_k = 72 / doc.resolution;", "__bw_p0.anchor = [100 * __bw_k, 150 * __bw_k];", "the scale exists before the first anchor")
	before(t, out, "__bw_p1.rightDirection = [300 * __bw_k, 150 * __bw_k];", "doc.pathItems.add(", "every handle is scaled before the path is added")
}

// healingBrushTool and spongeTool cannot be selected or stroked in Photoshop: the healing brush
// is magicStampTool and the sponge is saturationTool.
func TestBrushToolNamesPhotoshopAccepts(t *testing.T) {
	for tool, want := range map[string]string{
		"healing_brush":     "magicStampTool",
		"sponge":            "saturationTool",
		"clone_stamp":       "cloneStampTool",
		"brush":             "paintbrushTool",
		"art_history_brush": "artBrushTool",
		"history_brush":     "historyBrushTool",
	} {
		if got := brushToolNameMap[tool]; got != want {
			t.Errorf("brushToolNameMap[%q] = %q, want %q", tool, got, want)
		}
	}
	out, err := applyBrushStroke(map[string]any{
		"tool":         "healing_brush",
		"path":         []any{map[string]any{"x": 10.0, "y": 10.0}, map[string]any{"x": 90.0, "y": 10.0}},
		"source_point": map[string]any{"x": 5.0, "y": 5.0},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, `var __bw_toolNm = "magicStampTool";`) {
		t.Error("the healing brush must stroke with magicStampTool")
	}
}

// Photoshop 28.0.1 refuses artHistoryBrushTool and colorReplacementTool. Neither may come back,
// and every tool either has a name to stroke with or is refused before a script is built.
func TestBrushToolNamesRejectedNamesStayOut(t *testing.T) {
	for tool, name := range brushToolNameMap {
		if name == "artHistoryBrushTool" || name == "colorReplacementTool" {
			t.Errorf("brushToolNameMap[%q] = %q, a name Photoshop refuses", tool, name)
		}
	}
	for tool := range brushToolConstMap {
		_, named := brushToolNameMap[tool]
		_, refused := unscriptableBrushTools[tool]
		if named == refused {
			t.Errorf("%q must have exactly one of a tool name or a refusal (named=%v, refused=%v)", tool, named, refused)
		}
	}
}

func TestBrushStrokeRefusesColorReplacement(t *testing.T) {
	out, err := applyBrushStroke(map[string]any{
		"tool": "color_replacement",
		"path": []any{map[string]any{"x": 10.0, "y": 10.0}, map[string]any{"x": 90.0, "y": 10.0}},
	})
	if err == nil {
		t.Fatalf("color_replacement built a script; want a refusal. Script starts: %.80q", out)
	}
	if !strings.Contains(err.Error(), "hue/saturation") {
		t.Errorf("the refusal should point to the select-then-hue/saturation route, got %q", err)
	}
}
