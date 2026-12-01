package main

import (
	"fmt"
	"sort"
	"strings"

	"editmamei-core/internal/vault"
)

// Camera Raw Filter emitter.
//
// The tool passes `keys` as a map of ACR charID -> value (numbers for sliders,
// an enum charID string for WBal). We emit one put* line per provided key onto
// the descriptor var `acr`; the fragment supplies the handshake, Smart-Object
// conversion, apply/re-edit dispatch, and read-modify-write. Emitting only the
// provided keys is exactly the "optional keys omitted -> PS default" contract,
// and — via the fragment's read-modify-write on re-edit — preserves every
// unlisted slider.

// acrDoubleKeys are the two ACR keys captured as putDouble (not putInteger):
// exposure (Ex12) and sharpening radius (ShpR). Everything else is an integer;
// WBal is an enumerated. Ground truth: src/spec/ps27/filters/camera-raw.ts.
var acrDoubleKeys = map[string]bool{"Ex12": true, "ShpR": true}

func applyCameraRaw(mode string, keys map[string]any) string {
	var b strings.Builder

	// Deterministic emit order so the snippet is stable + golden-testable.
	names := make([]string, 0, len(keys))
	for k := range keys {
		names = append(names, k)
	}
	sort.Strings(names)

	for _, k := range names {
		v := keys[k]
		if k == "WBal" {
			ev := "Cst "
			if s, ok := v.(string); ok && s != "" {
				ev = s
			}
			// putEnumerated(WBal, WBal, <value>) — matches the STEP-02 capture.
			b.WriteString(fmt.Sprintf(
				"    acr.putEnumerated(charIDToTypeID('WBal'), charIDToTypeID('WBal'), charIDToTypeID(%s));\n",
				jsLit(ev)))
			continue
		}
		f, ok := v.(float64)
		if !ok {
			continue // ignore malformed values rather than emit a broken literal
		}
		if acrDoubleKeys[k] {
			b.WriteString(fmt.Sprintf("    acr.putDouble(charIDToTypeID(%s), %s);\n", jsLit(k), jsNum(f)))
		} else {
			b.WriteString(fmt.Sprintf("    acr.putInteger(charIDToTypeID(%s), %s);\n", jsLit(k), jsNum(f)))
		}
	}

	return fmt.Sprintf(tpl[vault.CameraRaw], helperFunctions(), getContextInfo(), jsLit(mode), b.String())
}
