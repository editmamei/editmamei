package main

import (
	"fmt"
	"io"
	"strings"
)

// photoshopExe is the name every Photoshop process has on Windows.
const photoshopExe = "Photoshop.exe"

// process is one entry of the system's process table.
type process struct {
	id   uint32
	name string
}

// runProcesses prints the ids of the running Photoshop processes as {"ids":[...]}. It starts nothing. A process table that
// could not be read is a failure, never an empty list: the caller takes "none" for "Photoshop is closed".
func runProcesses(out, errOut io.Writer, list func() ([]process, error)) int {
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
	for _, p := range all {
		if strings.EqualFold(p.name, photoshopExe) {
			ids = append(ids, p.id)
		}
	}
	writeJSON(out, map[string]any{"ids": ids})
	return 0
}
