package main

import (
	"fmt"

	"editmamei-core/internal/vault"
)

// The Actions palette (list / play).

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
// Slot order (7 total) — MUST match the %s sequence in vault.ActPlay's body
// top to bottom:
//  1. getDescName name-resolution helper (shared with listActions)
//  2. __targetAction assignment (an)
//  3. __targetSet assignment (asn)
//  4. app.doAction(action, set) — action arg (an)
//  5. app.doAction(action, set) — set arg (asn)
//  6. result.action (an)
//  7. result.set (asn)
func playAction(actionName, actionSetName string) string {
	an, asn := jsLit(actionName), jsLit(actionSetName)
	return fmt.Sprintf(tpl[vault.ActPlay], actNameResolveHelper(), an, asn, an, asn, an, asn)
}

// actNameResolveHelper returns the getDescName helper body. PS 27.x keeps
// action and set names under stringIDToTypeID('name'); the documented
// charIDToTypeID('Nm  ') silently returns ”.
func actNameResolveHelper() string {
	return tpl[vault.ActNameHelper]
}
