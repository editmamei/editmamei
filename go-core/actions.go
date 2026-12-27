package main

import (
	"fmt"

	"editmamei-core/internal/vault"
)

// The Actions palette (list / play / how a play ended).

func listActions() string {
	// slots: getContextInfo helper body, getDescName name-resolution helper
	// (shared with playAction's pre-flight); the enumeration loop is static.
	return fmt.Sprintf(tpl[vault.ActList], getContextInfo(), actNameResolveHelper())
}

// playAction resolves both names against the palette before app.doAction.
// Photoshop's own errors for a bad name are unreliable: a bogus set and action
// throws a generic "not currently available", and a valid set with a bogus
// action throws an EMPTY error that reads like a stuck Photoshop. The
// pre-flight throws a message naming which part missed and what exists.
//
// callID marks the record of how the action ended as this call's own.
//
// Slot order (8 total) — MUST match the %s sequence in vault.ActPlay's body
// top to bottom:
//  1. getDescName name-resolution helper (shared with listActions)
//  2. __targetAction assignment (an)
//  3. __targetSet assignment (asn)
//  4. __recordOutcome helper, holding callID
//  5. app.doAction(action, set) — action arg (an)
//  6. app.doAction(action, set) — set arg (asn)
//  7. result.action (an)
//  8. result.set (asn)
func playAction(actionName, actionSetName, callID string) string {
	an, asn := jsLit(actionName), jsLit(actionSetName)
	record := fmt.Sprintf(tpl[vault.ActRecord], jsLit(callID))
	return fmt.Sprintf(tpl[vault.ActPlay], actNameResolveHelper(), an, asn, record, an, asn, an, asn)
}

// actionOutcome reads how the action that playAction ran for callID ended.
func actionOutcome(callID string) string {
	return fmt.Sprintf(tpl[vault.ActOutcome], jsLit(callID))
}

// actNameResolveHelper returns the getDescName helper body. PS 27.x keeps
// action and set names under stringIDToTypeID('name'); the documented
// charIDToTypeID('Nm  ') silently returns ”.
func actNameResolveHelper() string {
	return tpl[vault.ActNameHelper]
}
