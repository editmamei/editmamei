package main

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestEvalFileSourceDoublesBackslashes(t *testing.T) {
	// ExtendScript reads the path as a string literal, where a lone backslash
	// starts an escape sequence: doubled, it resolves back to the real path.
	got, err := evalFileSource(`C:\Users\me\AppData\Local\Temp\editmamei-win-x\script.jsx`)
	if err != nil {
		t.Fatal(err)
	}
	want := `$.evalFile("C:\\Users\\me\\AppData\\Local\\Temp\\editmamei-win-x\\script.jsx");`
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestEvalFileSourceKeepsApostrophesSpacesAndNonASCII(t *testing.T) {
	// Account names put these in %TEMP%; none of them can end a double-quoted literal.
	for _, p := range []string{
		`C:\Users\D'Angelo\AppData\Local\Temp\x\script.jsx`,
		`C:\Users\John Smith\AppData\Local\Temp\x\script.jsx`,
		`C:\Users\홍길동\AppData\Local\Temp\x\script.jsx`,
	} {
		got, err := evalFileSource(p)
		if err != nil {
			t.Fatalf("%s: %v", p, err)
		}
		if !strings.Contains(got, strings.ReplaceAll(p, `\`, `\\`)) {
			t.Fatalf("%s: path not kept in %s", p, got)
		}
	}
}

func TestEvalFileSourceRefusesWhatWouldBreakTheLiteral(t *testing.T) {
	for _, p := range []string{"", `C:\has"quote\script.jsx`, "C:\\a\nb.jsx", "C:\\a\rb.jsx", "C:\\a\u2028b.jsx", "C:\\a\u2029b.jsx"} {
		if _, err := evalFileSource(p); err == nil {
			t.Fatalf("%q: want a refusal", p)
		}
	}
}

type invokeCall struct{ progID, method, arg string }

func fakeInvoker(result string, attach bool, err error, calls *[]invokeCall) comInvoker {
	return func(progID, method, arg string) (string, bool, error) {
		*calls = append(*calls, invokeCall{progID, method, arg})
		return result, attach, err
	}
}

func TestRunComCallsDoJavaScriptAndPrintsTheResult(t *testing.T) {
	var calls []invokeCall
	var out, errOut bytes.Buffer
	code := runCom([]string{"-prog-id", "Photoshop.Application.210", "-script", `C:\t\script.jsx`}, &out, &errOut,
		fakeInvoker(`{"__em":1,"ok":true,"value":"ü"}`, false, nil, &calls))
	if code != 0 {
		t.Fatalf("exit %d, stderr %s", code, errOut.String())
	}
	if len(calls) != 1 || calls[0] != (invokeCall{"Photoshop.Application.210", "DoJavaScript", `$.evalFile("C:\\t\\script.jsx");`}) {
		t.Fatalf("calls %+v", calls)
	}
	if out.String() != "{\"__em\":1,\"ok\":true,\"value\":\"ü\"}\n" {
		t.Fatalf("stdout %q", out.String())
	}
}

func TestRunComDefaultsToTheUnversionedProgID(t *testing.T) {
	var calls []invokeCall
	var out, errOut bytes.Buffer
	if code := runCom([]string{"-script", `C:\t\s.jsx`}, &out, &errOut, fakeInvoker("pong", false, nil, &calls)); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if calls[0].progID != "Photoshop.Application" {
		t.Fatalf("prog id %q", calls[0].progID)
	}
}

func TestRunComReportsFailuresWithTheDecoderMarker(t *testing.T) {
	// The runner's decoder turns a stdout line starting "ERROR:" into a thrown
	// error; without the marker a failure would decode as an ordinary value.
	cases := []struct {
		attach bool
		err    error
		want   string
	}{
		{true, errors.New("Class not registered (0x80040154)"), "ERROR: could not attach to Photoshop over COM - Class not registered (0x80040154)\n"},
		{false, errors.New("General Photoshop error occurred.\n- The command is not available.\n"), "ERROR: General Photoshop error occurred.\n- The command is not available.\n"},
	}
	for _, c := range cases {
		var calls []invokeCall
		var out, errOut bytes.Buffer
		code := runCom([]string{"-script", `C:\t\s.jsx`}, &out, &errOut, fakeInvoker("", c.attach, c.err, &calls))
		if code != 1 {
			t.Fatalf("exit %d", code)
		}
		if out.String() != c.want {
			t.Fatalf("stdout %q, want %q", out.String(), c.want)
		}
	}
}

func TestRunComRefusesBadArgumentsWithoutCallingCOM(t *testing.T) {
	for _, args := range [][]string{
		{},                         // no script
		{"-script", `C:\a"b.jsx`},  // breaks the literal
		{"-prog-id", "Excel.Application", "-script", `C:\t\s.jsx`},
		{"-prog-id", "Photoshop.Application.210.1", "-script", `C:\t\s.jsx`},
		{"-prog-id", "Photoshop.Application.", "-script", `C:\t\s.jsx`},
		{"-script", `C:\t\s.jsx`, "extra"},
		{"-unknown"},
	} {
		var calls []invokeCall
		var out, errOut bytes.Buffer
		code := runCom(args, &out, &errOut, fakeInvoker("pong", false, nil, &calls))
		if code != 2 || len(calls) != 0 || out.Len() != 0 || errOut.Len() == 0 {
			t.Fatalf("%q: exit %d, calls %d, stdout %q, stderr %q", args, code, len(calls), out.String(), errOut.String())
		}
	}
}
