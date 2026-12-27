package main

import (
	"strings"
	"testing"
)

// Photoshop puts "may not be available in this version" in every refusal of
// Select Sky, so the words say nothing about the cause. A layer with nothing in
// it is named first, then a missing model by its number, -50, and what is left
// gets the message with both possible causes. The phrase "returned no result"
// stays in all three: ERROR_CLASS_TABLE (src/utils/session-log.ts) keys on it.
func TestSelectSkyNamesTheCause(t *testing.T) {
	snippet := selectSky(false, "replace")
	order := []string{
		"'Select Sky returned no result: ' + nothing",
		"eAm.number === -50",
		"Select Sky returned no result: this Photoshop install has no sky model",
		"eAm.number === 8800",
		"Select Sky returned no result. PS does not distinguish between (a)",
	}
	last := -1
	for _, part := range order {
		at := strings.Index(snippet, part)
		if at < 0 {
			t.Fatalf("Select Sky lost %q", part)
		}
		if at < last {
			t.Errorf("%q must come later: the causes are told apart in order", part)
		}
		last = at
	}
	if !strings.Contains(snippet, "Run Select > Sky once from the Photoshop menu") {
		t.Error("the missing-model message lost the remedy")
	}
}

// Making a hidden layer active shows it, and only a visible layer with a
// picture in it can be read.
func TestSenseiSelectionsReadAPictureAndPutTheLayerBack(t *testing.T) {
	for name, snippet := range map[string]string{
		"selectSky":     selectSky(true, "replace"),
		"selectSubject": selectSubject(true, "replace"),
	} {
		for _, part := range []string{
			"__lowestPicture(doc.layers)",
			"origActive.visible = origVisible",
			"returned no result: ' + nothing",
		} {
			if !strings.Contains(snippet, part) {
				t.Errorf("%s lost %q", name, part)
			}
		}
	}
}
