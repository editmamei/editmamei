package main

// buildActions handles the Actions palette family (actions.go). handled=false
// means "not my family".
func buildActions(name string, params map[string]any) (string, bool, error) {
	switch name {
	case "listActions":
		return listActions(), true, nil
	case "playAction":
		return playAction(
			strParam(params, "actionName", ""),
			strParam(params, "actionSetName", ""),
			strParam(params, "callId", ""),
		), true, nil
	case "actionOutcome":
		return actionOutcome(strParam(params, "callId", "")), true, nil
	}
	return "", false, nil
}
