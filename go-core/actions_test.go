package main

import (
	"strings"
	"testing"
)

// Pre-flight coverage for playAction. These pin CONTENT: the shared
// name-resolution helper actually lands at the vault.ActNameHelper key (not a
// silent empty-slot miss from a wrong map key), the pre-flight runs before
// app.doAction, both miss cases throw a distinct message, and slot
// substitution puts the right value in the right place. Byte-parity coverage
// is in TestGaussianBlurGolden (golden_test.go).
func TestPlayActionEmitsPreflightAndNameHelper(t *testing.T) {
	got := playAction("Sharpen", "Default Actions", "call-1")

	if strings.Contains(got, "%!") {
		t.Fatalf("playAction output carries a Go format-verb error (slot-arity mismatch):\n%s", got)
	}

	// The shared getDescName helper actually landed. A wrong key resolves
	// silently to an empty string, not a compile error — this is the guard.
	if !strings.Contains(got, "function getDescName(") {
		t.Error("playAction output missing the shared name-resolution helper (getDescName) — check vault.ActNameHelper has a fragment")
	}

	// The pre-flight resolves BEFORE app.doAction runs, not after.
	preflightIdx := strings.Index(got, "__foundAction")
	doActionIdx := strings.Index(got, "app.doAction(")
	if preflightIdx == -1 || doActionIdx == -1 || preflightIdx > doActionIdx {
		t.Error("pre-flight name resolution must run BEFORE app.doAction")
	}

	// Both miss cases throw a distinct, plainly-worded message.
	if !strings.Contains(got, "Unknown action set:") {
		t.Error("missing the action-SET-miss error")
	}
	if !strings.Contains(got, "Unknown action:") {
		t.Error("missing the action-miss error")
	}
	// The set-miss message must list available SETS; the action-miss message
	// must list available ACTIONS within the matched set — not the same list.
	if !strings.Contains(got, "Available action sets:") {
		t.Error("set-miss error doesn't list available action sets")
	}
	if !strings.Contains(got, "Available actions in that set:") {
		t.Error("action-miss error doesn't list available actions")
	}

	// Slot substitution: the requested names land in the right places.
	if !strings.Contains(got, `var __targetAction = "Sharpen";`) {
		t.Error("action name not substituted into __targetAction")
	}
	if !strings.Contains(got, `var __targetSet = "Default Actions";`) {
		t.Error("set name not substituted into __targetSet")
	}
	if !strings.Contains(got, `app.doAction("Sharpen", "Default Actions");`) {
		t.Error("app.doAction call missing the substituted action/set names")
	}
	if !strings.Contains(got, `action: "Sharpen"`) || !strings.Contains(got, `set: "Default Actions"`) {
		t.Error("result payload missing the substituted action/set names")
	}
}

// The record is written on both ways out, after the action, and names the call.
func TestPlayActionRecordsHowItEnded(t *testing.T) {
	got := playAction("Sharpen", "Default Actions", `call"1`)
	if !strings.Contains(got, `putString(stringIDToTypeID('editmameiCall'), "call\"1")`) {
		t.Error("the record must hold the call's id, escaped")
	}
	order := []string{
		"var __started = false;\n    try {\n      var __foundSetIdx",
		"Unknown action set:",
		"__started = true;\n      app.doAction(",
		"catch (__playError)",
		"__recordOutcome(__started, false, __playError);",
		"throw __playError;",
		"__recordOutcome(true, true, null);",
		"return {",
	}
	at := 0
	for _, want := range order {
		i := strings.Index(got[at:], want)
		if i == -1 {
			t.Fatalf("playAction: %q is missing or out of order:\n%s", want, got)
		}
		at += i
	}
}

// The reader must use the keys the writer uses, and check the call's id first.
func TestActionOutcomeReadsWhatPlayActionWrote(t *testing.T) {
	got := actionOutcome(`call"1`)
	if strings.Contains(got, "%!") {
		t.Fatalf("actionOutcome output carries a Go format-verb error:\n%s", got)
	}
	if !strings.Contains(got, `var __call = "call\"1";`) {
		t.Error("actionOutcome must compare the record's id with the call's own, escaped")
	}
	written := playAction("A", "S", "c")
	for _, key := range []string{"'com.editmamei.action'", "'editmameiCall'", "'editmameiStarted'", "'editmameiFinished'", "'editmameiReason'"} {
		if !strings.Contains(got, key) || !strings.Contains(written, key) {
			t.Errorf("%s must be in both the writer and the reader", key)
		}
	}
}

// A caller that sends no call id still plays its action.
func TestPlayActionBuildsWithoutACallID(t *testing.T) {
	got, err := build("playAction", map[string]any{"actionName": "A", "actionSetName": "S"})
	if err != nil {
		t.Fatal(err)
	}
	if got != playAction("A", "S", "") {
		t.Error("playAction via build() without callId must equal playAction with an empty id")
	}
}

// listActions needs getContextInfo AND getDescName, both interpolated.
func TestListActionsEmitsSharedNameHelper(t *testing.T) {
	got := listActions()
	if strings.Contains(got, "%!") {
		t.Fatalf("listActions output carries a Go format-verb error (slot-arity mismatch):\n%s", got)
	}
	if !strings.Contains(got, "function getDescName(") {
		t.Error("listActions output missing the shared name-resolution helper (getDescName) — check vault.ActNameHelper has a fragment")
	}
	if !strings.Contains(got, "function getContextInfo(") {
		t.Error("listActions output missing getContextInfo — helper slot regressed")
	}
}
