package main

import (
	"strings"
	"testing"
)

// Content-golden for the Camera Raw emitter. Needs the generated templates.enc
// (`go run ./cmd/buildtemplates` first). Pins the invocation shapes + descriptor
// keys against the captured ground truth so a future refactor can't silently
// drift them.

func TestCameraRawApplyEmitsHandshakeAndKeys(t *testing.T) {
	jsx := applyCameraRaw("apply", map[string]any{
		"Ex12": 0.5,
		"Temp": float64(15),
		"Cr12": float64(20),
		"ShpR": 1.2,
		"VigA": float64(-13), // optics/lens group — a plain integer key
		"WBal": "Cst ",
	})
	for _, want := range []string{
		// apply shape: the filter event carries keys directly
		"executeAction(stringIDToTypeID('Adobe Camera Raw Filter'), acr, DialogModes.NO)",
		// version handshake, pinned verbatim from the capture
		"acr.putString(charIDToTypeID('CrVe'), '18.2.2')",
		"acr.putInteger(charIDToTypeID('PrVN'), 6)",
		"acr.putInteger(charIDToTypeID('PrVe'), 251920384)",
		// Smart-Object auto-convert (non-destructive)
		"stringIDToTypeID('newPlacedLayer')",
		// per-slider overrides: double vs integer vs enum
		"acr.putDouble(charIDToTypeID(\"Ex12\"), 0.5)",
		"acr.putDouble(charIDToTypeID(\"ShpR\"), 1.2)",
		"acr.putInteger(charIDToTypeID(\"Temp\"), 15)",
		"acr.putInteger(charIDToTypeID(\"Cr12\"), 20)",
		"acr.putInteger(charIDToTypeID(\"VigA\"), -13)",
		"acr.putEnumerated(charIDToTypeID('WBal'), charIDToTypeID('WBal'), charIDToTypeID(\"Cst \"))",
		// true read-back: returned values come from the re-read descriptor
		"var confirmed = readAcrFilter();",
	} {
		if !strings.Contains(jsx, want) {
			t.Errorf("apply JSX missing %q", want)
		}
	}
	// The fragment carries BOTH the apply and setd branches (runtime-gated by
	// `mode`, not text-gated), so we don't assert the setd path is absent here.
}

func TestCameraRawAdjustEmitsSetdReeditWrapper(t *testing.T) {
	jsx := applyCameraRaw("adjust_existing", map[string]any{"Ex12": -0.25})
	for _, want := range []string{
		// re-edit reads the existing filter, mutates, and setd's it back
		"readAcrFilter()",
		"executeAction(charIDToTypeID('setd'), setdDesc, DialogModes.NO)",
		"tref.putIndex(stringIDToTypeID('filterFX'), 1)",
		"fxWrap.putObject(charIDToTypeID('Fltr'), stringIDToTypeID('Adobe Camera Raw Filter'), acr)",
		"acr.putDouble(charIDToTypeID(\"Ex12\"), -0.25)",
	} {
		if !strings.Contains(jsx, want) {
			t.Errorf("adjust JSX missing %q", want)
		}
	}
	// No assertion that adjust omits the handshake: the handshake lines sit in the
	// fragment's fresh-descriptor branch, guarded by
	// `if (mode === 'adjust_existing') {...} else {...}`, so they are in the text
	// and only run in apply mode.
}

func TestCameraRawReadMode(t *testing.T) {
	jsx := applyCameraRaw("read", nil)
	for _, want := range []string{
		"if (mode === 'read')",
		"acrToObject(curR)",
		"No Camera Raw Smart Filter found",
		// filterFX is read through the smartObject compound (live-verified fix)
		"stringIDToTypeID('smartObject')",
	} {
		if !strings.Contains(jsx, want) {
			t.Errorf("read JSX missing %q", want)
		}
	}
}

// An adjustment layer made a Smart Object is an empty one, so the refusal comes before the
// conversion.
func TestCameraRawRefusesAnAdjustmentLayerBeforeConverting(t *testing.T) {
	jsx := applyCameraRaw("apply", map[string]any{"Ex12": 0.5})
	refuse := strings.Index(jsx, "is an adjustment layer")
	convert := strings.Index(jsx, "executeAction(stringIDToTypeID('newPlacedLayer')")
	if refuse < 0 || convert < 0 || refuse > convert {
		t.Errorf("the adjustment layer refusal (%d) must come before the conversion (%d)", refuse, convert)
	}
}
