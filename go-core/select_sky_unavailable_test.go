package main

import (
	"strings"
	"testing"
)

// Guard: "may not be available in this version" is how an install without the
// sky model answers, so Select Sky names that cause in one line instead of the
// two-cause message kept for the ambiguous errors. The phrase "returned no
// result" stays: ERROR_CLASS_TABLE (src/utils/session-log.ts) keys on it.
func TestSelectSkyNamesAMissingModel(t *testing.T) {
	snippet := selectSky(false, "replace")

	oneLiner := strings.Index(snippet, "this Photoshop install has no sky model")
	twoCause := strings.Index(snippet, "PS does not distinguish between (a)")
	if oneLiner < 0 {
		t.Fatal("Select Sky no longer says the install has no sky model")
	}
	if !strings.Contains(snippet, "Select Sky returned no result: this Photoshop install") {
		t.Error("the missing-model message lost the 'returned no result' phrase the error classifier keys on")
	}
	if !strings.Contains(snippet, "Run Select > Sky once from the Photoshop menu") {
		t.Error("the missing-model message lost the remedy")
	}
	if twoCause < oneLiner {
		t.Error("the 'may not be available' message must be handled before the ambiguous two-cause one")
	}
}
