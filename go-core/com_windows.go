//go:build windows

package main

// COM half of com.go, with the standard library's syscall package only.
//
// invokeCOM does what a script host's `CreateObject(progID).Method(arg)` does:
// it creates the object through its ProgID (attaching to the running
// application, or starting it, as COM decides), looks up the method by name and
// calls it through IDispatch, converting the result to text.

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	ole32    = syscall.NewLazyDLL("ole32.dll")
	oleaut32 = syscall.NewLazyDLL("oleaut32.dll")

	procCoInitializeEx      = ole32.NewProc("CoInitializeEx")
	procCoUninitialize      = ole32.NewProc("CoUninitialize")
	procCLSIDFromProgID     = ole32.NewProc("CLSIDFromProgID")
	procCoCreateInstance    = ole32.NewProc("CoCreateInstance")
	procSysAllocStringLen   = oleaut32.NewProc("SysAllocStringLen")
	procSysFreeString       = oleaut32.NewProc("SysFreeString")
	procSysStringLen        = oleaut32.NewProc("SysStringLen")
	procVariantClear        = oleaut32.NewProc("VariantClear")
	procVariantChangeTypeEx = oleaut32.NewProc("VariantChangeTypeEx")
)

const (
	coinitApartmentThreaded = 0x2
	clsctxInprocServer      = 0x1
	clsctxLocalServer       = 0x4
	// A script host calls a method whose result it keeps with both flags.
	dispatchMethod      = 0x1
	dispatchPropertyGet = 0x2
	localeUserDefault   = 0x0400
	vtEmpty             = 0
	vtNull              = 1
	vtBSTR              = 8
	dispEException      = 0x80020009
	dispEUnknownName    = 0x80020006
)

type guid struct {
	data1 uint32
	data2 uint16
	data3 uint16
	data4 [8]byte
}

var (
	iidNull      = guid{}
	iidIDispatch = guid{0x00020400, 0, 0, [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
)

// variant is VARIANT: the type tag, three reserved words, then the 8-byte
// value union, padded to 24 bytes on 64-bit Windows.
type variant struct {
	vt  uint16
	_   [3]uint16
	val uintptr
	_   uintptr
}

// dispParams is DISPPARAMS.
type dispParams struct {
	args       *variant
	namedArgs  *int32
	cArgs      uint32
	cNamedArgs uint32
}

// excepInfo is EXCEPINFO, the error an IDispatch call raises.
type excepInfo struct {
	wCode          uint16
	_              uint16
	source         uintptr
	description    uintptr
	helpFile       uintptr
	helpContext    uint32
	_              uintptr
	deferredFillIn uintptr
	scode          int32
}

type iDispatchVtbl struct {
	queryInterface   uintptr
	addRef           uintptr
	release          uintptr
	getTypeInfoCount uintptr
	getTypeInfo      uintptr
	getIDsOfNames    uintptr
	invoke           uintptr
}

type iDispatch struct {
	vtbl *iDispatchVtbl
}

func failed(r uintptr) bool { return int32(uint32(r)) < 0 }

// hresultError is the system's text for an HRESULT, with the code. A code the
// system has no text for (a component's own, such as 0x800A0035) is reported
// by its code alone.
func hresultError(r uintptr) error {
	hr := uint32(r)
	msg := strings.TrimSpace(syscall.Errno(hr).Error())
	if strings.HasPrefix(msg, "winapi error #") {
		return fmt.Errorf("COM error (0x%08X)", hr)
	}
	return fmt.Errorf("%s (0x%08X)", strings.TrimSuffix(msg, "."), hr)
}

// bstrText reads a BSTR by its stored length, so text holding a NUL survives.
func bstrText(bstr uintptr) string {
	if bstr == 0 {
		return ""
	}
	n, _, _ := procSysStringLen.Call(bstr)
	if n == 0 {
		return ""
	}
	// Read the pointer COM handed back without converting a uintptr to a Go
	// pointer value (the memory belongs to COM, not the Go heap).
	p := *(**uint16)(unsafe.Pointer(&bstr))
	return string(utf16.Decode(unsafe.Slice(p, int(n))))
}

func allocBSTR(s string) (uintptr, error) {
	units := utf16.Encode([]rune(s))
	var p uintptr
	if len(units) > 0 {
		p = uintptr(unsafe.Pointer(&units[0]))
	}
	bstr, _, _ := procSysAllocStringLen.Call(p, uintptr(len(units)))
	runtime.KeepAlive(units)
	if bstr == 0 {
		return 0, errors.New("out of memory allocating the script source")
	}
	return bstr, nil
}

// variantText is the result as text: a string as it is, nothing as "", and any
// other type converted the way a script host prints it (the user's locale).
func variantText(v *variant) (string, error) {
	switch v.vt {
	case vtEmpty, vtNull:
		return "", nil
	case vtBSTR:
		return bstrText(v.val), nil
	}
	var s variant
	r, _, _ := procVariantChangeTypeEx.Call(uintptr(unsafe.Pointer(&s)), uintptr(unsafe.Pointer(v)), localeUserDefault, 0, vtBSTR)
	if failed(r) {
		return "", fmt.Errorf("the result (VARIANT type %d) could not be read as text: %w", v.vt, hresultError(r))
	}
	defer procVariantClear.Call(uintptr(unsafe.Pointer(&s)))
	return bstrText(s.val), nil
}

// exceptionError is the error an IDispatch call raised, as its description.
func exceptionError(e *excepInfo) error {
	if e.deferredFillIn != 0 {
		syscall.SyscallN(e.deferredFillIn, uintptr(unsafe.Pointer(e)))
	}
	desc := strings.TrimSpace(bstrText(e.description))
	for _, b := range []uintptr{e.source, e.description, e.helpFile} {
		if b != 0 {
			procSysFreeString.Call(b)
		}
	}
	if desc != "" {
		return errors.New(desc)
	}
	if e.scode != 0 {
		return hresultError(uintptr(uint32(e.scode)))
	}
	return fmt.Errorf("the call raised an exception (code %d)", e.wCode)
}

func invokeCOM(progID, method, arg string) (string, bool, error) {
	// A single-threaded apartment is bound to its OS thread, so every COM call
	// below has to stay on this one.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if r, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded); failed(r) {
		return "", true, hresultError(r)
	}
	defer procCoUninitialize.Call()

	progW, err := syscall.UTF16PtrFromString(progID)
	if err != nil {
		return "", true, err
	}
	var clsid guid
	if r, _, _ := procCLSIDFromProgID.Call(uintptr(unsafe.Pointer(progW)), uintptr(unsafe.Pointer(&clsid))); failed(r) {
		return "", true, hresultError(r)
	}
	var disp *iDispatch
	if r, _, _ := procCoCreateInstance.Call(
		uintptr(unsafe.Pointer(&clsid)), 0, clsctxInprocServer|clsctxLocalServer,
		uintptr(unsafe.Pointer(&iidIDispatch)), uintptr(unsafe.Pointer(&disp)),
	); failed(r) {
		return "", true, hresultError(r)
	}
	if disp == nil {
		return "", true, errors.New("COM returned no object")
	}
	defer syscall.SyscallN(disp.vtbl.release, uintptr(unsafe.Pointer(disp)))

	nameW, err := syscall.UTF16PtrFromString(method)
	if err != nil {
		return "", false, err
	}
	var dispID int32
	if r, _, _ := syscall.SyscallN(disp.vtbl.getIDsOfNames,
		uintptr(unsafe.Pointer(disp)), uintptr(unsafe.Pointer(&iidNull)),
		uintptr(unsafe.Pointer(&nameW)), 1, localeUserDefault, uintptr(unsafe.Pointer(&dispID)),
	); failed(r) {
		// Only DISP_E_UNKNOWNNAME means the method is absent. Anything else, such
		// as a busy Photoshop rejecting the call, is the object failing to answer.
		if uint32(r) == dispEUnknownName {
			return "", false, fmt.Errorf("%s has no method %s: %w", progID, method, hresultError(r))
		}
		return "", false, fmt.Errorf("%s did not answer the lookup of %s: %w", progID, method, hresultError(r))
	}

	bstr, err := allocBSTR(arg)
	if err != nil {
		return "", false, err
	}
	defer procSysFreeString.Call(bstr)
	args := [1]variant{{vt: vtBSTR, val: bstr}}
	params := dispParams{args: &args[0], cArgs: 1}
	var result variant
	var excep excepInfo
	var argErr uint32
	r, _, _ := syscall.SyscallN(disp.vtbl.invoke,
		uintptr(unsafe.Pointer(disp)), uintptr(dispID), uintptr(unsafe.Pointer(&iidNull)),
		localeUserDefault, dispatchMethod|dispatchPropertyGet,
		uintptr(unsafe.Pointer(&params)), uintptr(unsafe.Pointer(&result)),
		uintptr(unsafe.Pointer(&excep)), uintptr(unsafe.Pointer(&argErr)),
	)
	defer procVariantClear.Call(uintptr(unsafe.Pointer(&result)))
	if failed(r) {
		if uint32(r) == dispEException {
			return "", false, exceptionError(&excep)
		}
		return "", false, hresultError(r)
	}
	text, err := variantText(&result)
	return text, false, err
}
