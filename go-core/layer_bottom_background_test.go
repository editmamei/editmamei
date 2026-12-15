package main

import (
	"strings"
	"testing"
)

// Moving a layer below Photoshop's Background is an "Internal error": BOTTOM places the layer
// directly above the Background instead, and the result says so.
func TestMoveLayerToBottomStopsAboveTheBackground(t *testing.T) {
	out := moveLayerToPosition("", false, "BOTTOM", "", false)
	before(t, out, `var aboveBackground = (position === "BOTTOM" && anchor.isBackgroundLayer === true && layerToMove !== anchor);`, "layerToMove.move(anchor, placement);", "decided before the move")
	before(t, out, "if (aboveBackground) { placement = ElementPlacement.PLACEBEFORE; }", "layerToMove.move(anchor, placement);", "the placement is switched before the move")
	if !strings.Contains(out, "placed_above_background: aboveBackground") {
		t.Error("the result should say when the layer was placed above the Background")
	}
}
