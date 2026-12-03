package main

import (
	"strings"
	"testing"
)

// A filter refused for the layer's kind (an adjustment layer, a group) must be
// refused before the layer is copied, or the copy is left behind in the document.
func TestFilterKindGuardRunsBeforeCopy(t *testing.T) {
	for name, c := range map[string]struct {
		jsx, guard string
	}{
		"default path":      {applyHighPass(10, false, false), "This filter needs a pixel layer"},
		"smart-filter path": {applyHighPass(10, false, true), "as_smart_filter needs a Smart Object"},
		"gaussian blur":     {applyGaussianBlur(2, false, false), "This filter needs a pixel layer"},
	} {
		guard := strings.Index(c.jsx, c.guard)
		copyAt := strings.Index(c.jsx, ".duplicate()")
		if guard < 0 || copyAt < 0 {
			t.Fatalf("%s: guard at %d, copy at %d (did the prologue change?)", name, guard, copyAt)
		}
		if guard > copyAt {
			t.Fatalf("%s: the kind guard runs after the copy", name)
		}
	}
	// Kinds the default path rasterizes still go through to the copy.
	pre := applyHighPass(10, false, false)
	for _, kind := range []string{"LayerKind.NORMAL", "LayerKind.TEXT", "LayerKind.SMARTOBJECT"} {
		if !strings.Contains(pre, "__preKind !== "+kind) {
			t.Fatalf("pre-copy guard no longer lets %s through", kind)
		}
	}
}
