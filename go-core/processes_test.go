package main

import (
	"bytes"
	"errors"
	"os"
	"runtime"
	"strings"
	"testing"
)

// seen is a session with a screen.
func seen() session { return session{known: true, monitors: 1} }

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
			code := runProcesses(&out, &errOut, list(c.all, c.err), func(uint32) []objectUse { return nil }, seen)
			if code != c.code || strings.TrimSpace(out.String()) != c.out {
				t.Fatalf("got %d %q, want %d %q", code, out.String(), c.code, c.out)
			}
			if (errOut.Len() > 0) != (c.code != 0) {
				t.Fatalf("stderr: %q", errOut.String())
			}
		})
	}
}

func TestRunProcessesSaysHowFull(t *testing.T) {
	two := func() ([]process, error) {
		return []process{{4, "System"}, {31, "Photoshop.exe"}, {8, "Photoshop.exe"}}, nil
	}
	for _, c := range []struct {
		name string
		uses map[uint32][]objectUse
		out  string
	}{
		{"the fullest kind", map[uint32][]objectUse{31: {{2600, 10000}, {1600, 10000}}}, `{"full":0.26,"ids":[31,8]}`},
		{"the other kind", map[uint32][]objectUse{31: {{2600, 10000}, {9000, 10000}}}, `{"full":0.9,"ids":[31,8]}`},
		{"the fullest Photoshop", map[uint32][]objectUse{31: {{2600, 10000}}, 8: {{9984, 10000}}}, `{"full":0.998,"ids":[31,8]}`},
		{"a raised limit", map[uint32][]objectUse{31: {{9000, 18000}}}, `{"full":0.5,"ids":[31,8]}`},
		{"never more than all", map[uint32][]objectUse{31: {{10010, 10000}}}, `{"full":1,"ids":[31,8]}`},
		{"nothing it could not read", map[uint32][]objectUse{31: {{0, 10000}, {0, 10000}}}, `{"ids":[31,8]}`},
		{"nothing of another program", map[uint32][]objectUse{4: {{9000, 10000}}}, `{"ids":[31,8]}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			code := runProcesses(&out, &errOut, two, func(id uint32) []objectUse { return c.uses[id] }, seen)
			if code != 0 || strings.TrimSpace(out.String()) != c.out {
				t.Fatalf("got %d %q, want %q", code, out.String(), c.out)
			}
		})
	}
}

func TestRunProcessesSaysThatThereIsNoScreen(t *testing.T) {
	one := func() ([]process, error) { return []process{{31, "Photoshop.exe"}}, nil }
	for _, c := range []struct {
		name string
		here session
		no   bool
	}{
		{"in use", session{0, true, 1}, false},
		{"Remote Desktop closed", session{wtsDisconnected, true, 1}, true},
		{"no monitor", session{0, true, 0}, true},
		{"not known", session{}, false},
		{"not known, whatever else was read", session{wtsDisconnected, false, 0}, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			want := `{"ids":[31]}`
			if c.no {
				want = `{"ids":[31],"no_screen":true}`
			}
			code := runProcesses(&out, &errOut, one, func(uint32) []objectUse { return nil }, func() session { return c.here })
			if code != 0 || strings.TrimSpace(out.String()) != want {
				t.Fatalf("got %d %q, want %q", code, out.String(), want)
			}
		})
	}
}

func TestCurrentSessionReadsItsState(t *testing.T) {
	here := currentSession()
	if runtime.GOOS != "windows" {
		if here != (session{}) {
			t.Fatalf("got %v off Windows", here)
		}
		return
	}
	// The ten states Windows has, and no others: a wrong read would be some other number.
	if !here.known || here.state > 9 {
		t.Fatalf("got %+v", here)
	}
}

func TestWindowObjectsReadsAProcess(t *testing.T) {
	uses := windowObjects(uint32(os.Getpid()))
	if runtime.GOOS != "windows" {
		if uses != nil {
			t.Fatal("expected nothing off Windows")
		}
		return
	}
	if len(uses) != 2 || uses[0].limit < 200 || uses[1].limit < 200 {
		t.Fatalf("got %v", uses)
	}
	if windowObjects(0) != nil {
		t.Fatal("the idle process cannot be opened")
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
