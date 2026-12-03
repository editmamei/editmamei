package main

// Runs a script file in Photoshop over COM, for the Windows script runner:
//
//	editmamei-core com -prog-id Photoshop.Application[.<n>] -script <path>
//
// It attaches to Photoshop the way a script host's CreateObject does, calls
// DoJavaScript with `$.evalFile("<path>")`, and prints the result on stdout.
// When it cannot attach, or Photoshop raises an error, it prints one line
// starting with "ERROR:" and exits 1: the runner's result decoder reads that
// marker from stdout. A usage error goes to stderr with exit 2.
//
// Each call is its own short-lived process, so a call that Photoshop blocks
// (a modal dialog) is a child the runner can kill, not a hung call inside the
// server. The COM half lives in com_windows.go / com_other.go; this file holds
// the pure logic so it is unit-testable on every platform.

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// The ProgIDs the runner may attach through: the unversioned one, or one with a
// release number, as the detector reads them from the registry.
var photoshopProgID = regexp.MustCompile(`^Photoshop\.Application(\.\d+)?$`)

// comInvoker calls one method with one string argument on the COM object a
// ProgID names, and returns the result as text. attach reports whether a
// failure happened before the call (creating the object) or during it.
type comInvoker func(progID, method, arg string) (result string, attach bool, err error)

// evalFileSource is the ExtendScript source that runs the script file at path.
//
// The path sits inside a double-quoted ExtendScript string literal, so each
// backslash is doubled (a lone one would start an escape sequence and mangle
// `C:\Users\...`), and a character that would end the literal early or break
// the line is refused: a double quote or a line terminator. The runner's
// temp directories never contain one.
func evalFileSource(path string) (string, error) {
	if path == "" {
		return "", errors.New("the script path is empty")
	}
	if strings.ContainsAny(path, "\"\r\n\u2028\u2029") {
		return "", errors.New("the script path contains a double quote or a line break")
	}
	return `$.evalFile("` + strings.ReplaceAll(path, `\`, `\\`) + `");`, nil
}

// runCom parses the arguments, runs the script and writes the outcome. It
// returns the process exit code.
func runCom(args []string, stdout, stderr io.Writer, invoke comInvoker) int {
	fs := flag.NewFlagSet("com", flag.ContinueOnError)
	fs.SetOutput(stderr)
	progID := fs.String("prog-id", "Photoshop.Application", "the COM ProgID to attach through")
	script := fs.String("script", "", "the script file to run")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "editmamei-core com: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	if !photoshopProgID.MatchString(*progID) {
		fmt.Fprintf(stderr, "editmamei-core com: %q is not a Photoshop.Application ProgID\n", *progID)
		return 2
	}
	source, err := evalFileSource(*script)
	if err != nil {
		fmt.Fprintln(stderr, "editmamei-core com:", err)
		return 2
	}

	result, attach, err := invoke(*progID, "DoJavaScript", source)
	if err != nil {
		// The message is kept as Photoshop wrote it (its errors can span lines);
		// the decoder reads everything after the marker.
		if attach {
			fmt.Fprintln(stdout, "ERROR: could not attach to Photoshop over COM - "+strings.TrimSpace(err.Error()))
		} else {
			fmt.Fprintln(stdout, "ERROR: "+strings.TrimSpace(err.Error()))
		}
		return 1
	}
	if _, err := io.WriteString(stdout, result+"\n"); err != nil {
		fmt.Fprintln(stderr, "editmamei-core com: write stdout:", err)
		return 1
	}
	return 0
}
