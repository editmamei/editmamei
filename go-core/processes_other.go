//go:build !windows

package main

import "errors"

func processTable() ([]process, error) {
	return nil, errors.New("only on Windows")
}

func windowObjects(uint32) []objectUse { return nil }

func currentSession() session { return session{} }
