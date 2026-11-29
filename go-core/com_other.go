//go:build !windows

package main

import "errors"

// COM is Windows-only; on macOS the runner drives Photoshop through osascript.
func invokeCOM(progID, method, arg string) (string, bool, error) {
	return "", true, errors.New("COM is available on Windows only")
}
