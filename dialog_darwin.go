//go:build darwin && cgo

package main

/*
#cgo LDFLAGS: -framework Cocoa -framework UniformTypeIdentifiers
#include <stdlib.h>

// Implemented in dialog_darwin.m. Both return a malloc'd UTF-8 path or NULL
// on cancel, and must be called on the GUI (main) thread.
char *GOfficeOpenDialog(void);
char *GOfficeSaveDialog(const char *defaultName);
*/
import "C"

import "unsafe"

// nativeOpenDialog shows an NSOpenPanel filtered to office documents.
// Returns the selected path, or "" if the user cancelled.
func nativeOpenDialog() string {
	c := C.GOfficeOpenDialog()
	if c == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(c))
	return C.GoString(c)
}

// nativeSaveDialog shows an NSSavePanel seeded with defaultName.
// Returns the chosen path, or "" if the user cancelled.
func nativeSaveDialog(defaultName string) string {
	cname := C.CString(defaultName)
	defer C.free(unsafe.Pointer(cname))
	c := C.GOfficeSaveDialog(cname)
	if c == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(c))
	return C.GoString(c)
}
