package main

import "editmamei-core/internal/vault"

// The Actions palette: list every set and its actions, play one by name, and
// read how that ended.
// Slot orders are documented at each emitter in go-core/actions.go.
func init() {
	addFragments(map[string]string{
		vault.ActList: `
    %s

    %s

    var actionSets = [];
    var setIdx = 1;
    while (true) {
      var setRef = new ActionReference();
      setRef.putIndex(charIDToTypeID('ASet'), setIdx);
      var setDesc = null;
      try { setDesc = executeActionGet(setRef); } catch (e) { break; }
      var setName = getDescName(setDesc);

      var actions = [];
      var actIdx = 1;
      while (true) {
        var actRef = new ActionReference();
        actRef.putIndex(charIDToTypeID('Actn'), actIdx);
        actRef.putIndex(charIDToTypeID('ASet'), setIdx);
        var actDesc = null;
        try { actDesc = executeActionGet(actRef); } catch (e) { break; }
        var actName = getDescName(actDesc);
        actions.push(actName || '(unnamed action)');
        actIdx++;
        if (actIdx > 1024) break; // defense-in-depth ceiling
      }
      actionSets.push({ name: setName || '(unnamed set)', actions: actions });
      setIdx++;
      if (setIdx > 256) break; // defense-in-depth ceiling
    }

    return {
      count: actionSets.length,
      sets: actionSets,
      context: getContextInfo()
    };
  `,

		vault.ActPlay: `
    %s

    // Pre-flight (2026-08-16): PS's own error surface for a bad action/set
    // name is unreliable. A bogus set AND a bogus action throws a generic
    // 'The command "Play" is not currently available.' — but a VALID set
    // with a bogus action throws a completely EMPTY error, no message at
    // all, indistinguishable to a generic handler from a stuck/modal
    // Photoshop. Resolve both names against the palette before calling
    // doAction so a miss throws something an LLM caller can act on without
    // a second ps_list_actions round trip.
    var __targetAction = %s;
    var __targetSet = %s;

    %s

    // Playing can outlast the call that asked for it, so how it ended is also
    // recorded in Photoshop, for a later script to read.
    var __started = false;
    try {
      var __foundSetIdx = -1;
      var __setNames = [];
      var __setIdx = 1;
      while (true) {
        var __setRef = new ActionReference();
        __setRef.putIndex(charIDToTypeID('ASet'), __setIdx);
        var __setDesc = null;
        try { __setDesc = executeActionGet(__setRef); } catch (e) { break; }
        var __setName = getDescName(__setDesc);
        __setNames.push(__setName || '(unnamed set)');
        if (__setName === __targetSet) { __foundSetIdx = __setIdx; break; }
        __setIdx++;
        if (__setIdx > 256) break; // defense-in-depth ceiling
      }
      if (__foundSetIdx === -1) {
        throw new Error(
          'Unknown action set: "' + __targetSet + '". Available action sets: ' +
          (__setNames.length ? __setNames.join(', ') : '(none)') + '.'
        );
      }

      var __foundAction = false;
      var __actionNames = [];
      var __actIdx = 1;
      while (true) {
        var __actRef = new ActionReference();
        __actRef.putIndex(charIDToTypeID('Actn'), __actIdx);
        __actRef.putIndex(charIDToTypeID('ASet'), __foundSetIdx);
        var __actDesc = null;
        try { __actDesc = executeActionGet(__actRef); } catch (e) { break; }
        var __actName = getDescName(__actDesc);
        __actionNames.push(__actName || '(unnamed action)');
        if (__actName === __targetAction) { __foundAction = true; break; }
        __actIdx++;
        if (__actIdx > 1024) break; // defense-in-depth ceiling
      }
      if (!__foundAction) {
        throw new Error(
          'Unknown action: "' + __targetAction + '" in set "' + __targetSet + '". Available actions in that set: ' +
          (__actionNames.length ? __actionNames.join(', ') : '(none)') + '.'
        );
      }

      __started = true;
      app.doAction(%s, %s);
    } catch (__playError) {
      __recordOutcome(__started, false, __playError);
      throw __playError;
    }
    __recordOutcome(true, true, null);

    return {
      action: %s,
      set: %s
    };
  `,

		// vault.ActRecord: writes how an action ended to Photoshop's custom
		// options, which later scripts can read ($.global does not outlive a
		// script). Not persistent, so nothing is left after Photoshop quits. A
		// failure to record must not fail the action.
		vault.ActRecord: `function __recordOutcome(started, finished, error) {
      try {
        var __reason = '';
        try { __reason = String((error && error.message) || ''); } catch (e) {}
        var __outcome = new ActionDescriptor();
        __outcome.putString(stringIDToTypeID('editmameiCall'), %s);
        __outcome.putBoolean(stringIDToTypeID('editmameiStarted'), started);
        __outcome.putBoolean(stringIDToTypeID('editmameiFinished'), finished);
        __outcome.putString(stringIDToTypeID('editmameiReason'), __reason);
        app.putCustomOptions('com.editmamei.action', __outcome, false);
      } catch (e) {}
    }`,

		// vault.ActOutcome: how the action of one call ended. Known only when the
		// record is that call's own, not one an earlier action left.
		vault.ActOutcome: `
    var __call = %s;
    var __outcome = null;
    try { __outcome = app.getCustomOptions('com.editmamei.action'); } catch (e) {}
    if (!__call || !__outcome || __outcome.getString(stringIDToTypeID('editmameiCall')) !== __call) {
      return { known: false };
    }
    return {
      known: true,
      started: __outcome.getBoolean(stringIDToTypeID('editmameiStarted')),
      finished: __outcome.getBoolean(stringIDToTypeID('editmameiFinished')),
      reason: __outcome.getString(stringIDToTypeID('editmameiReason'))
    };
  `,

		// vault.ActNameHelper: the getDescName helper shared by vault.ActList and
		// vault.ActPlay.
		//
		// PS 27.x silently returns the empty string when the action set / action
		// name is read via charIDToTypeID('Nm  ') — the descriptor keys it under
		// stringIDToTypeID('name') instead. Resolve robustly: stringID 'name'
		// first, then charID 'Nm  ', then scan the descriptor's own keys for any
		// STRINGTYPE entry whose stringID matches /name/i.
		vault.ActNameHelper: `
    function getDescName(d) {
      try {
        var nameSid = stringIDToTypeID('name');
        if (d.hasKey(nameSid)) return String(d.getString(nameSid));
      } catch (e) {}
      try {
        var nameCid = charIDToTypeID('Nm  ');
        if (d.hasKey(nameCid)) return String(d.getString(nameCid));
      } catch (e) {}
      try {
        for (var k = 0; k < d.count; k++) {
          var kid = d.getKey(k);
          var ksId = '';
          try { ksId = typeIDToStringID(kid); } catch (eK) {}
          if (ksId && /name/i.test(ksId) && d.getType(kid) === DescValueType.STRINGTYPE) {
            try { return String(d.getString(kid)); } catch (eS) {}
          }
        }
      } catch (e) {}
      return '';
    }
  `,
	})
}
