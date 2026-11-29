//go:build windows

package main

import (
	"strings"
	"testing"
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
	skipWithoutTestServer(t)
	_, attach, err := invokeCOM(testProgID, "GetFile", `C:\definitely-not-here-editmamei\x.txt`)
	if err == nil || attach {
		t.Fatalf("want a call error, got attach=%v err=%v", attach, err)
	}
	if strings.TrimSpace(err.Error()) == "" {
		t.Fatal("want the exception's description")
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
