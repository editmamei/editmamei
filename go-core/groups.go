package main

import (
	"fmt"
	"strings"

	"editmamei-core/internal/vault"
)

// group / clipping-mask family (Phase 1). All return full getContextInfo().
// The clipping-mask pair + createGroup/moveLayerToGroup need cTID/sTID or
// normName helpers.

func deleteGroup(name string) string {
	n := jsLit(name)
	return fmt.Sprintf(
		tpl[vault.DeleteGroup],
		getContextInfo(),
		normNameHelper(),
		notFoundMessageHelper(),
		n, n,
	)
}

func createClippingMask() string {
	return fmt.Sprintf(tpl[vault.ClipMask], helperFunctions(), getContextInfo())
}

func releaseClippingMask() string {
	return fmt.Sprintf(tpl[vault.ReleaseClip], helperFunctions(), getContextInfo())
}

// createGroup moves layerNames into the new group, the first on top.
// intoActiveGroup (Phase 4 layer-placement-bug fix) suppresses the default
// hoist-out-of-the-active-group behavior, keeping PS's native nesting.
func createGroup(name string, layerNames []string, intoActiveGroup bool) string {
	quoted := make([]string, len(layerNames))
	for i, n := range layerNames {
		quoted[i] = jsLit(n)
	}
	return fmt.Sprintf(
		tpl[vault.CreateGroup],
		parentPathHelper(),
		hoistFromActiveGroupHelper(),
		getContextInfo(),
		normNameHelper(),
		notFoundMessageHelper(),
		moveIntoGroupHelper(),
		"["+strings.Join(quoted, ", ")+"]",
		jsLit(name),
		jsBool(intoActiveGroup),
	)
}

func moveLayerToGroup(layerName, groupName string) string {
	ln, gn := jsLit(layerName), jsLit(groupName)
	return fmt.Sprintf(
		tpl[vault.MoveToGroup],
		getContextInfo(),
		normNameHelper(),
		notFoundMessageHelper(),
		moveIntoGroupHelper(),
		ln, gn, ln, gn,
	)
}

func setGroupBlendMode(groupName, blendMode string) string {
	gn := jsLit(groupName)
	return fmt.Sprintf(
		tpl[vault.SetGroupMode],
		getContextInfo(),
		normNameHelper(),
		notFoundMessageHelper(),
		gn, gn, jsLit(blendMode),
	)
}

func ungroup(groupName string) string {
	gn := jsLit(groupName)
	return fmt.Sprintf(
		tpl[vault.Ungroup],
		getContextInfo(),
		normNameHelper(),
		notFoundMessageHelper(),
		gn, gn,
	)
}
