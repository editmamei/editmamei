//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

func processTable() ([]process, error) {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer syscall.CloseHandle(snapshot)
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	var all []process
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		all = append(all, process{entry.ProcessID, syscall.UTF16ToString(entry.ExeFile[:])})
	}
	if err != syscall.ERROR_NO_MORE_FILES {
		return nil, err
	}
	return all, nil
}
