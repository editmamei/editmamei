package main

import (
	"strings"
	"testing"
)

func TestReadSelectionOutline(t *testing.T) {
	js, err := build("readSelectionOutline", map[string]any{"tolerance": 1.5})
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	for _, want := range []string{"makeWorkPath(1.5)", "activeHistoryState = __before", "tolerance: 1.5"} {
		if !strings.Contains(js, want) {
			t.Errorf("script lacks %q", want)
		}
	}
	// The revert sits in finally, so a read that fails after makeWorkPath still restores the
	// selection and the earlier work path.
	fin := strings.Index(js, "finally")
	if fin < 0 || !strings.Contains(js[fin:], "activeHistoryState = __before") {
		t.Error("history revert is not in finally")
	}
	if strings.Contains(js, "%!") {
		t.Error("slot arity mismatch")
	}
	if _, err := build("readSelectionOutline", map[string]any{"tolerance": 20.0}); err == nil {
		t.Error("tolerance 20 accepted")
	}
}
