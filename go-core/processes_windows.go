//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

var (
	wtsapi32 = syscall.NewLazyDLL("wtsapi32.dll")

	procGetGuiResources             = user32.NewProc("GetGuiResources")
	procGetSystemMetrics            = user32.NewProc("GetSystemMetrics")
	procWTSQuerySessionInformationW = wtsapi32.NewProc("WTSQuerySessionInformationW")
	procWTSFreeMemory               = wtsapi32.NewProc("WTSFreeMemory")
)

const (
	gdiObjects  = 0
	userObjects = 1
	// What Windows allows a process of each kind unless its registry says otherwise.
	defaultObjectLimit = 10000
	windowsKey         = `SOFTWARE\Microsoft\Windows NT\CurrentVersion\Windows`
)

// objectLimit reads one of the two limits. Anything it cannot read, or that Windows would not take, is the default.
func objectLimit(value string) uint32 {
	var key syscall.Handle
	if syscall.RegOpenKeyEx(syscall.HKEY_LOCAL_MACHINE, syscall.StringToUTF16Ptr(windowsKey), 0, syscall.KEY_READ, &key) != nil {
		return defaultObjectLimit
	}
	defer syscall.RegCloseKey(key)
	var kind, limit uint32
	size := uint32(unsafe.Sizeof(limit))
	err := syscall.RegQueryValueEx(key, syscall.StringToUTF16Ptr(value), nil, &kind, (*byte)(unsafe.Pointer(&limit)), &size)
	if err != nil || kind != syscall.REG_DWORD || limit < 200 || limit > 65536 {
		return defaultObjectLimit
	}
	return limit
}

// windowObjects counts the window objects of a process, or nothing when Windows does not let this one look.
func windowObjects(id uint32) []objectUse {
	h, err := syscall.OpenProcess(syscall.PROCESS_QUERY_INFORMATION, false, id)
	if err != nil {
		return nil
	}
	defer syscall.CloseHandle(h)
	held := func(kind uintptr) uint32 {
		n, _, _ := procGetGuiResources.Call(uintptr(h), kind)
		return uint32(n)
	}
	return []objectUse{
		{held(userObjects), objectLimit("USERProcessHandleQuota")},
		{held(gdiObjects), objectLimit("GDIProcessHandleQuota")},
	}
}

// currentSession reads how this program's own Windows session is connected, and how many monitors it has.
func currentSession() session {
	const (
		currentServer         = 0
		currentSessionID      = 0xFFFFFFFF
		wtsConnectState       = 8
		smCMonitors           = 80
		connectStateSizeBytes = 4
	)
	if procWTSQuerySessionInformationW.Find() != nil {
		return session{}
	}
	var state *uint32
	var size uint32
	ok, _, _ := procWTSQuerySessionInformationW.Call(currentServer, currentSessionID, wtsConnectState,
		uintptr(unsafe.Pointer(&state)), uintptr(unsafe.Pointer(&size)))
	if ok == 0 || state == nil {
		return session{}
	}
	defer procWTSFreeMemory.Call(uintptr(unsafe.Pointer(state)))
	if size < connectStateSizeBytes {
		return session{}
	}
	monitors, _, _ := procGetSystemMetrics.Call(smCMonitors)
	return session{state: *state, known: true, monitors: int(monitors)}
}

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
