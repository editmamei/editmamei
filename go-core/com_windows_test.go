//go:build windows

package main

import (
	"strings"
	"testing"
	"unsafe"
)

// The COM path, run against an automation server every Windows install has:
// the Scripting Runtime's FileSystemObject. Photoshop is exercised by the live
// tests; this pins creating the object, the method lookup, a string argument
// and result, and an exception's description.
const testProgID = "Scripting.FileSystemObject"

func skipWithoutTestServer(t *testing.T) {
	t.Helper()
	if _, attach, err := invokeCOM(testProgID, "GetBaseName", `C:\a.txt`); err != nil && attach {
		t.Skipf("%s is not available here: %v", testProgID, err)
	}
}

func TestInvokeCOMReturnsAStringResult(t *testing.T) {
	skipWithoutTestServer(t)
	got, _, err := invokeCOM(testProgID, "GetBaseName", `C:\Users\홍길동\photo ü.jpg`)
	if err != nil {
		t.Fatal(err)
	}
	if got != "photo ü" {
		t.Fatalf("got %q", got)
	}
}

func TestInvokeCOMReturnsANonStringResultAsText(t *testing.T) {
	skipWithoutTestServer(t)
	// FolderExists returns a Boolean; the script host printed it as text too.
	got, _, err := invokeCOM(testProgID, "FolderExists", `C:\definitely-not-here-editmamei`)
	if err != nil {
		t.Fatal(err)
	}
	if got == "" {
		t.Fatal("want the Boolean as text, got nothing")
	}
}

func TestInvokeCOMReportsTheExceptionDescription(t *testing.T) {
	// The Windows Script Host shell object raises an exception with a
	// description, as Photoshop does for a failed script.
	const shell = "WScript.Shell"
	const key = `HKCU\Software\EditmameiNoSuchKey\x`
	_, attach, err := invokeCOM(shell, "RegRead", key)
	if err != nil && attach {
		t.Skipf("%s is not available here: %v", shell, err)
	}
	if err == nil {
		t.Fatal("want a call error for a missing registry value")
	}
	// The description comes out of EXCEPINFO. If its layout drifted, the code
	// would fall back to the code ("... (0x8007....)") or a generic line, and
	// Photoshop's own error text would be lost: the description names the key.
	msg := err.Error()
	if !strings.Contains(msg, "EditmameiNoSuchKey") || strings.Contains(msg, "(0x") || strings.Contains(msg, "raised an exception") {
		t.Fatalf("want the exception's own description, got %q", msg)
	}
}

func TestInvokeCOMReportsTheExceptionCodeWithoutADescription(t *testing.T) {
	skipWithoutTestServer(t)
	// The FileSystemObject raises "file not found" as a code only (0x800A0035),
	// leaving the description empty; the code is what is left to report.
	_, attach, err := invokeCOM(testProgID, "GetFile", `C:\definitely-not-here-editmamei\x.txt`)
	if err == nil || attach {
		t.Fatalf("want a call error, got attach=%v err=%v", attach, err)
	}
	if !strings.Contains(err.Error(), "0x800A0035") || strings.Contains(err.Error(), "winapi error") {
		t.Fatalf("want the exception's code, got %q", err.Error())
	}
}

func TestCOMStructLayoutsMatchWindows(t *testing.T) {
	// 64-bit Windows: VARIANT is 24 bytes, EXCEPINFO 64, DISPPARAMS 24, GUID 16.
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("layouts are pinned for 64-bit Windows")
	}
	for name, got := range map[string]uintptr{
		"variant":    unsafe.Sizeof(variant{}),
		"excepInfo":  unsafe.Sizeof(excepInfo{}),
		"dispParams": unsafe.Sizeof(dispParams{}),
		"guid":       unsafe.Sizeof(guid{}),
	} {
		want := map[string]uintptr{"variant": 24, "excepInfo": 64, "dispParams": 24, "guid": 16}[name]
		if got != want {
			t.Errorf("%s is %d bytes, want %d", name, got, want)
		}
	}
	if off := unsafe.Offsetof(excepInfo{}.description); off != 16 {
		t.Errorf("excepInfo.description at %d, want 16", off)
	}
	if off := unsafe.Offsetof(excepInfo{}.deferredFillIn); off != 48 {
		t.Errorf("excepInfo.deferredFillIn at %d, want 48", off)
	}
	if off := unsafe.Offsetof(excepInfo{}.scode); off != 56 {
		t.Errorf("excepInfo.scode at %d, want 56", off)
	}
}

func TestInvokeCOMReportsAnUnknownMethod(t *testing.T) {
	skipWithoutTestServer(t)
	_, attach, err := invokeCOM(testProgID, "NoSuchMethodEditmamei", "x")
	if err == nil || attach || !strings.Contains(err.Error(), "has no method NoSuchMethodEditmamei") {
		t.Fatalf("attach=%v err=%v", attach, err)
	}
}

func TestInvokeCOMReportsAnUnregisteredProgIDAsAttachFailure(t *testing.T) {
	_, attach, err := invokeCOM("Editmamei.NoSuchServer", "DoJavaScript", "x")
	if err == nil || !attach || !strings.Contains(err.Error(), "0x800401F3") {
		t.Fatalf("attach=%v err=%v", attach, err)
	}
}

func TestHresultErrorEndsWithTheCode(t *testing.T) {
	// The runner tells a busy Photoshop by the code at the very end of the text:
	// the words before it are in the language of Windows.
	if got := hresultError(0x8001010A).Error(); !strings.HasSuffix(got, "(0x8001010A)") {
		t.Fatalf("got %q", got)
	}
}
