package main

import (
	"bytes"
	"errors"
	"os"
	"runtime"
	"strings"
	"testing"
)

func TestRunProcesses(t *testing.T) {
	list := func(all []process, err error) func() ([]process, error) {
		return func() ([]process, error) { return all, err }
	}
	for _, c := range []struct {
		name string
		all  []process
		err  error
		out  string
		code int
	}{
		{"finds each Photoshop, however it is written", []process{{4, "System"}, {31, "Photoshop.exe"}, {8, "PHOTOSHOP.EXE"}, {9, "Photoshop.exe.bak"}, {10, "NotPhotoshop.exe"}}, nil, `{"ids":[31,8]}`, 0},
		{"says that none runs", []process{{4, "System"}}, nil, `{"ids":[]}`, 0},
		{"does not say none when it could not look", nil, errors.New("denied"), "", 1},
		{"does not say none of an empty table", nil, nil, "", 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			code := runProcesses(&out, &errOut, list(c.all, c.err))
			if code != c.code || strings.TrimSpace(out.String()) != c.out {
				t.Fatalf("got %d %q, want %d %q", code, out.String(), c.code, c.out)
			}
			if (errOut.Len() > 0) != (c.code != 0) {
				t.Fatalf("stderr: %q", errOut.String())
			}
		})
	}
}

func TestProcessTableHasThisProcess(t *testing.T) {
	all, err := processTable()
	if runtime.GOOS != "windows" {
		if err == nil {
			t.Fatal("expected an error off Windows")
		}
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range all {
		if p.id == uint32(os.Getpid()) {
			return
		}
	}
	t.Fatal("this process is not in the table")
}
