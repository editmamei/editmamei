package main

import (
	"fmt"
	"io"
	"math"
	"strings"
)

// photoshopExe is the name every Photoshop process has on Windows.
const photoshopExe = "Photoshop.exe"

// process is one entry of the system's process table.
type process struct {
	id   uint32
	name string
}

// objectUse is how many of one kind of window object a process holds, and how many Windows lets it have.
type objectUse struct{ held, limit uint32 }

// fullest is the larger share, from 0 to 1, of the two kinds Windows counts for each process. At 1 the process can make
// no more controls. ok is false when neither could be read.
func fullest(uses []objectUse) (share float64, ok bool) {
	for _, u := range uses {
		if u.held == 0 || u.limit == 0 {
			continue
		}
		share, ok = max(share, min(1, float64(u.held)/float64(u.limit))), true
	}
	return share, ok
}

// session is what Windows says of the session this program, and the Photoshop it talks to, runs in.
type session struct {
	// state is its WTS_CONNECTSTATE_CLASS; known is false when it could not be read.
	state    uint32
	known    bool
	monitors int
}

// wtsDisconnected is the state of a session nobody sees: a Remote Desktop that was closed without signing out, or a
// person who switched to another account.
const wtsDisconnected = 4

// noScreen says whether the session has nothing to show a window on. What could not be read counts as a screen.
func (s session) noScreen() bool {
	return s.known && (s.state == wtsDisconnected || s.monitors == 0)
}

// runProcesses prints the ids of the running Photoshop processes as {"ids":[...]}, with "full" when it could be read: the
// share of its window objects the fullest of them has used, and with "no_screen" when the session has none. It starts nothing. A process table that could not be read is a
// failure, never an empty list: the caller takes "none" for "Photoshop is closed".
func runProcesses(out, errOut io.Writer, list func() ([]process, error), objects func(id uint32) []objectUse, here func() session) int {
	all, err := list()
	if err != nil {
		fmt.Fprintln(errOut, "editmamei-core: processes:", err)
		return 1
	}
	if len(all) == 0 {
		fmt.Fprintln(errOut, "editmamei-core: processes: the process table is empty")
		return 1
	}
	ids := []uint32{}
	uses := []objectUse{}
	for _, p := range all {
		if strings.EqualFold(p.name, photoshopExe) {
			ids = append(ids, p.id)
			uses = append(uses, objects(p.id)...)
		}
	}
	answer := map[string]any{"ids": ids}
	if share, ok := fullest(uses); ok {
		answer["full"] = math.Round(share*1000) / 1000
	}
	if here().noScreen() {
		answer["no_screen"] = true
	}
	writeJSON(out, answer)
	return 0
}
