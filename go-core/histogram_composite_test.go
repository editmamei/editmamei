package main

import (
	"strings"
	"testing"
)

// Guard: a layered document's histogram is read from a merged-visible copy.
//
// doc.histogram and channel.histogram follow the ACTIVE layer, so reading the
// document itself misses every adjustment above that layer. The copy has to be
// merged-only, closed on every exit path, and the original re-activated before
// getContextInfo() runs. testdata/golden.json is a drift snapshot, not this gate.
func TestHistogramReadsMergedCopyOfLayeredDocs(t *testing.T) {
	snippet := getHistogram("")

	if !strings.Contains(snippet, "duplicate(__origDoc.name + ' __mcp_histogram__', true)") {
		t.Error("layered documents are no longer read from a merged-only copy")
	}
	if !strings.Contains(snippet, "doc.layers[0].isBackgroundLayer === true") {
		t.Error("the flat-document shortcut changed: only a lone Background layer may be read directly")
	}
	tryAt := strings.Index(snippet, "    try {\n    if (chName === 'composite'")
	finallyAt := strings.Index(snippet, "__mergedCopy.close(SaveOptions.DONOTSAVECHANGES)")
	reactivateAt := strings.Index(snippet, "app.activeDocument = __origDoc")
	contextAt := strings.LastIndex(snippet, "context: getContextInfo()")
	if tryAt < 0 || finallyAt < tryAt || reactivateAt < finallyAt || contextAt < reactivateAt {
		t.Error("the merged copy must be closed in a finally around the read, with the original re-activated before the context read")
	}
	if !strings.Contains(snippet, "read_from: readFrom") {
		t.Error("the result no longer says which source was read")
	}
}
