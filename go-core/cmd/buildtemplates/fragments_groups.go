package main

import "editmamei-core/internal/vault"

func init() {
	addFragments(map[string]string{
		// deleteGroup. Slots: 1=getContextInfo, 2=normNameHelper,
		// 3=notFoundMessageHelper, 4=name(jsLit), 5=name(jsLit).
		vault.DeleteGroup: `
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;

    // Em-dash / en-dash tolerant comparison (Bug I) via normName — same
    // policy as deleteLayer / selectLayer / moveLayerToGroup.
    %s
    %s
    var targetNorm = normName(%s);
    function findGroupByName(layers, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        if (isGroup) {
          if (normName(l.name) === targetNorm) return l;
          try {
            var found = findGroupByName(l.layers, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    function countDescendants(group, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return 0;
      var n = 0;
      for (var i = 0; i < group.layers.length; i++) {
        n++;
        var child = group.layers[i];
        var isGroup = false;
        try { isGroup = (child instanceof LayerSet); } catch (e) {}
        if (isGroup) n += countDescendants(child, depth + 1);
      }
      return n;
    }

    var target = findGroupByName(doc.layers);
    if (!target) {
      throw new Error(__notFoundMessage('Group', %s, true));
    }
    var deletedName = target.name;
    var descendantCount = countDescendants(target);
    target.remove();

    return {
      deleted: true,
      groupName: deletedName,
      descendants_deleted: descendantCount,
      context: getContextInfo()
    };
  `,

		// createClippingMask. Slots: 1=helperFunctions, 2=getContextInfo.
		// The .grouped guard makes create idempotent, symmetric with release
		// below: dispatching groupEvent on an already-clipped layer does NOT
		// toggle — it throws `The command "Create Clipping Mask" is not
		// currently available` (PS disables the menu item; live-verified
		// PS 27.2.0). already_clipped distinguishes the no-op from a fresh
		// clip so callers can tell the states apart.
		vault.ClipMask: `
    %s
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;
    var clippedName = doc.activeLayer.name;
    var alreadyClipped = false;
    try { alreadyClipped = doc.activeLayer.grouped === true; } catch (e) {}
    if (alreadyClipped) {
      return {
        clipped: true,
        already_clipped: true,
        layerName: clippedName,
        context: getContextInfo()
      };
    }
    var clipDesc = new ActionDescriptor();
    var clipRef = new ActionReference();
    clipRef.putEnumerated(cTID('Lyr '), cTID('Ordn'), cTID('Trgt'));
    clipDesc.putReference(cTID('null'), clipRef);
    executeAction(sTID('groupEvent'), clipDesc, DialogModes.NO);

    return {
      clipped: true,
      layerName: clippedName,
      context: getContextInfo()
    };
  `,

		// releaseClippingMask. Slots: 1=helperFunctions, 2=getContextInfo.
		// The event is the 'Ungr' charID (stringID "ungroup"). There is no
		// 'ungroupEvent' stringID — the GrpL↔groupEvent alias pattern does not
		// extrapolate, and dispatching it fails with `The command "<unknown>"
		// is not currently available`. The .grouped guard keeps the documented
		// idempotent no-op: raw 'Ungr' on a non-clipped layer throws -25920
		// instead of no-oping. LayerSets read .grouped as null (PS cannot clip
		// a group), so they take the no-op path.
		vault.ReleaseClip: `
    %s
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;
    var releasedName = doc.activeLayer.name;
    var wasClipped = false;
    try { wasClipped = doc.activeLayer.grouped === true; } catch (e) {}
    if (!wasClipped) {
      return {
        released: false,
        layerName: releasedName,
        context: getContextInfo()
      };
    }
    var releaseDesc = new ActionDescriptor();
    var releaseRef = new ActionReference();
    releaseRef.putEnumerated(cTID('Lyr '), cTID('Ordn'), cTID('Trgt'));
    releaseDesc.putReference(cTID('null'), releaseRef);
    executeAction(cTID('Ungr'), releaseDesc, DialogModes.NO);

    return {
      released: true,
      layerName: releasedName,
      context: getContextInfo()
    };
  `,

		// createGroup. Slots: 1=parentPathHelper, 2=hoistFromActiveGroupHelper,
		// 3=getContextInfo, 4=normNameHelper, 5=notFoundMessageHelper,
		// 6=moveIntoGroupHelper, 7=requested layer names (JS array),
		// 8=parent group name (jsLit, or null), 9=into_active_group (jsBool),
		// 10=name(jsLit). The list and the parent are checked before anything is
		// made, and a move that fails steps the document back, so a refused call
		// leaves no group behind. The new group goes into its parent as the
		// object just made, never by name: another layer can have that name.
		// Phase 4 (layer-placement bug): the Mk descriptor below carries
		// no target reference, so with a group active PS nests the new group
		// INSIDE it (native "relative to current target" rule) — contradicting
		// this tool's documented "above the active layer" placement.
		// __hoistFromActiveGroupIfNeeded moves it back out to a sibling of that
		// group by default; into_active_group:true keeps PS's native nesting.
		vault.CreateGroup: `
    %s
    %s
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;

    // Bug I em-dash tolerance — the same normName policy used by
    // moveLayerToGroup / selectLayer / deleteLayer. The LLM frequently
    // hands back layer names from a prior render with hyphen-minus where
    // PS stored an em-dash (U+2014) or en-dash, and strict === would miss
    // the layer. See tests/tools/group-tools.test.ts.
    %s
    %s
    %s

    function findLayerByName(layers, wantedNorm, groupsOnly, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        if ((isGroup || !groupsOnly) && normName(l.name) === wantedNorm) return l;
        if (isGroup) {
          try {
            var found = findLayerByName(l.layers, wantedNorm, groupsOnly, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    var requested = %s;
    var targets = [];
    for (var ri = 0; ri < requested.length; ri++) {
      var target = findLayerByName(doc.layers, normName(requested[ri]), false);
      if (!target) throw new Error(__notFoundMessage('Layer', requested[ri], false));
      targets.push(target);
    }
    var parentName = %s;
    var parent = null;
    if (parentName !== null) {
      parent = findLayerByName(doc.layers, normName(parentName), true);
      if (!parent) throw new Error(__notFoundMessage('Group', parentName, true));
    }
    for (var ci = 0; ci < targets.length; ci++) {
      if (targets[ci].typename === 'ArtLayer' && targets[ci].isBackgroundLayer) {
        throw new Error('"' + targets[ci].name + '" is the Background layer, which Photoshop cannot move into a group: leave it out of layers, or list a duplicate of it instead. No group was made.');
      }
      for (var cj = 0; cj < targets.length; cj++) {
        if (ci !== cj && targets[ci] === targets[cj]) {
          if (requested[ci] === requested[cj]) throw new Error('layers names "' + requested[ci] + '" twice.');
          throw new Error('"' + requested[ci] + '" and "' + requested[cj] + '" both match the layer "' + targets[ci].name + '": names match whatever their case, spaces and dashes. Leave one out.');
        }
        if (targets[ci].typename === 'LayerSet' && __groupHolds(targets[ci], targets[cj])) {
          throw new Error('"' + targets[cj].name + '" is already inside a group the list names: leave one of them out.');
        }
      }
      if (parent && (targets[ci] === parent || (targets[ci].typename === 'LayerSet' && __groupHolds(targets[ci], parent)))) {
        throw new Error('The new group cannot go into "' + parent.name + '" and also hold it: leave "' + targets[ci].name + '" out of layers.');
      }
    }

    var __preMkActive = doc.activeLayer;
    var __intoActiveGroup = %s;
    var newGroup = null;
    var __hoisted = false;
    __orPutBack(doc, function () {
      // Mk LyrS — create a new group. PS has no target reference to attach
      // here, so it nests the new group inside the active layer's group when
      // one is active. __hoistFromActiveGroupIfNeeded below moves the new
      // group back out to sit ABOVE (a sibling of) that active group by
      // default, matching this tool's documented placement.
      var mkDesc = new ActionDescriptor();
      var mkRef = new ActionReference();
      mkRef.putClass(stringIDToTypeID('layerSection'));
      mkDesc.putReference(charIDToTypeID('null'), mkRef);
      var nameDesc = new ActionDescriptor();
      nameDesc.putString(charIDToTypeID('Nm  '), %s);
      mkDesc.putObject(charIDToTypeID('Usng'), stringIDToTypeID('layerSection'), nameDesc);
      executeAction(charIDToTypeID('Mk  '), mkDesc, DialogModes.NO);

      newGroup = doc.activeLayer;
      __hoisted = __hoistFromActiveGroupIfNeeded(doc, __preMkActive, newGroup, __intoActiveGroup);
      // With a layer inside a listed group active, the new group is made in
      // that listed group: it comes out first, or neither could hold the other.
      for (var ti = 0; ti < targets.length; ti++) {
        if (targets[ti].typename === 'LayerSet' && __groupHolds(targets[ti], newGroup)) {
          newGroup.move(targets[ti], ElementPlacement.PLACEBEFORE);
          __hoisted = true;
        }
      }
      // Reverse order, so the first listed name ends up on top.
      for (var li = targets.length - 1; li >= 0; li--) {
        __moveIntoGroup(targets[li], newGroup);
      }
      if (parent) __moveIntoGroup(newGroup, parent);
    });

    return {
      created: true,
      groupName: newGroup.name,
      moved_count: newGroup.layers.length,
      hoisted: __hoisted,
      parent_path: __parentPathOf(doc, newGroup),
      context: getContextInfo()
    };
  `,

		// moveLayerToGroup. Slots: 1=getContextInfo, 2=normNameHelper,
		// 3=notFoundMessageHelper, 4=moveIntoGroupHelper, 5=layerName(jsLit),
		// 6=groupName(jsLit), 7=layerName(jsLit), 8=groupName(jsLit).
		//
		// The LAYER argument prefers an art layer, falling back to a group of
		// the same name. deleteLayer refuses groups outright; move must not,
		// because nesting one group inside another is legitimate and this is
		// the only tool that does it — refusing would delete a capability to
		// fix an ambiguity. The preference is enough: when an art layer and a
		// group share a name, the art layer wins instead of the tree order
		// deciding, so naming a layer can no longer relocate a whole subtree
		// by accident. findGroupByName is unaffected — that argument genuinely
		// is a group, and __moveIntoGroup refuses to move a group into itself,
		// which the fallback keeps reachable.
		vault.MoveToGroup: `
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;

    // normName (Bug I em-dash tolerance) — shared via normNameHelper so
    // selectLayer / deleteLayer / moveLayerToGroup all use the same policy.
    // Do NOT write the dollar-curly interpolation syntax inside any //
    // comment in this snippet body: the template literal evaluates it
    // regardless of comment context, the helper's leading newline
    // terminates the comment mid-line, and the trailing comment text
    // then parses as code. go-core/golden_test.go's fixture comparison is
    // the regression pin (a parse-breaking body changes the emitted JSX).
    %s
    %s
    %s
    var wantedLayerNorm = normName(%s);
    var wantedGroupNorm = normName(%s);

    var groupFallback = null;
    function findLayerByName(layers, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        // An art layer wins over a same-named group; a group is remembered as
        // the fallback (see Go comment) so nesting still works.
        var nameMatches = (normName(l.name) === wantedLayerNorm);
        if (nameMatches && !isGroup) return l;
        if (nameMatches && isGroup && groupFallback === null) groupFallback = l;
        if (isGroup) {
          try {
            var found = findLayerByName(l.layers, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    function findGroupByName(layers, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        if (isGroup) {
          if (normName(l.name) === wantedGroupNorm) return l;
          try {
            var found = findGroupByName(l.layers, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    var layer = findLayerByName(doc.layers);
    if (!layer) layer = groupFallback;
    if (!layer) throw new Error(__notFoundMessage('Layer', %s, false));
    var group = findGroupByName(doc.layers);
    if (!group) throw new Error(__notFoundMessage('Group', %s, true));

    __orPutBack(doc, function () { __moveIntoGroup(layer, group); });

    return {
      moved: true,
      layerName: layer.name,
      groupName: group.name,
      context: getContextInfo()
    };
  `,

		// setGroupBlendMode. Slots: 1=getContextInfo, 2=normNameHelper,
		// 3=notFoundMessageHelper, 4=groupName(jsLit), 5=groupName(jsLit),
		// 6=blendMode(jsLit).
		vault.SetGroupMode: `
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;

    // Em-dash / en-dash tolerant comparison (Bug I) via normName.
    %s
    %s
    var targetNorm = normName(%s);
    function findGroupByName(layers, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        if (isGroup) {
          if (normName(l.name) === targetNorm) return l;
          try {
            var found = findGroupByName(l.layers, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    var group = findGroupByName(doc.layers);
    if (!group) throw new Error(__notFoundMessage('Group', %s, true));

    var modeStr = %s;
    var modeEnum = null;
    try { modeEnum = BlendMode[modeStr]; } catch (e) {}
    if (!modeEnum) {
      throw new Error('Unknown blend mode: ' + modeStr);
    }
    group.blendMode = modeEnum;

    return {
      set: true,
      groupName: group.name,
      blendMode: String(group.blendMode),
      context: getContextInfo()
    };
  `,

		// ungroup. Slots: 1=getContextInfo, 2=normNameHelper,
		// 3=notFoundMessageHelper, 4=groupName(jsLit), 5=groupName(jsLit).
		// The result's groupName now reads back the
		// RESOLVED group.name (captured before the dissolve, same pattern as
		// childNames below — the LayerSet object goes invalid after
		// ungroupLayersEvent) rather than echoing the REQUESTED name back —
		// lookups are dash/whitespace/case-tolerant via normName, so the two
		// can differ and echoing the request fed the LLM a wrong mental model
		// of which group actually got dissolved (QA finding). Sibling
		// setGroupBlendMode already returns group.name the same way.
		vault.Ungroup: `
    %s

    if (app.documents.length === 0) {
      throw new Error('No document is open in Photoshop');
    }
    var doc = app.activeDocument;

    // Em-dash / en-dash tolerant comparison (Bug I) via normName.
    %s
    %s
    var targetNorm = normName(%s);
    function findGroupByName(layers, depth) {
      if (depth === undefined) depth = 0;
      if (depth > 32) return null;
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var isGroup = false;
        try { isGroup = (l instanceof LayerSet); } catch (e) {}
        if (isGroup) {
          if (normName(l.name) === targetNorm) return l;
          try {
            var found = findGroupByName(l.layers, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
      }
      return null;
    }

    var group = findGroupByName(doc.layers);
    if (!group) throw new Error(__notFoundMessage('Group', %s, true));

    // Capture the RESOLVED name and the children's names BEFORE dissolving
    // (the LayerSet object becomes invalid afterwards).
    var resolvedGroupName = group.name;
    var childNames = [];
    for (var i = 0; i < group.layers.length; i++) {
      childNames.push(group.layers[i].name);
    }

    doc.activeLayer = group;
    var ungroupDesc = new ActionDescriptor();
    var ungroupRef = new ActionReference();
    ungroupRef.putEnumerated(
      charIDToTypeID('Lyr '),
      charIDToTypeID('Ordn'),
      charIDToTypeID('Trgt')
    );
    ungroupDesc.putReference(charIDToTypeID('null'), ungroupRef);
    executeAction(stringIDToTypeID('ungroupLayersEvent'), ungroupDesc, DialogModes.NO);

    return {
      ungrouped: true,
      groupName: resolvedGroupName,
      children_promoted: childNames.length,
      child_names: childNames,
      context: getContextInfo()
    };
  `,
	})
}
