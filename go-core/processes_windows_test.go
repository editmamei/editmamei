//go:build windows

package main

import (
	"os"
	"syscall"
	"testing"
)

// A brush counts as a GDI object and not as a USER one.
func TestWindowObjectsTellsTheKindsApart(t *testing.T) {
	before := windowObjects(uint32(os.Getpid()))
	gdi32 := syscall.NewLazyDLL("gdi32.dll")
	const more = 40
	for i := range uintptr(more) {
		brush, _, _ := gdi32.NewProc("CreateSolidBrush").Call(i)
		if brush == 0 {
			t.Fatal("no brush")
		}
		defer gdi32.NewProc("DeleteObject").Call(brush)
	}
	after := windowObjects(uint32(os.Getpid()))
	if len(before) != 2 || len(after) != 2 {
		t.Fatalf("got %v, then %v", before, after)
	}
	if after[1].held < before[1].held+more || after[0].held >= before[0].held+more {
		t.Fatalf("%v, then %v with %d brushes more", before, after, more)
	}
}
