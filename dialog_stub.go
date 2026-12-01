//go:build !darwin || !cgo

package main

import (
	"unsafe"

	"goffice/internal/server"
)

// Stub dialogs for non-darwin / non-cgo builds: behave as if cancelled.

func nativeOpenDialog() string { return "" }

func nativeOpenFolderDialog() string { return "" }

func nativeSaveDialog(string) string { return "" }

func nativeOpenImageDialog() []string { return nil }

func nativeOpenSingleImageDialog() string { return "" }

func nativeListSystemFonts() []string { return nil }

func nativeReadClipboardImagePaths() []string { return nil }

func nativeReadClipboardImage() (string, string, []byte) { return "", "", nil }

func nativeConvertImageToPNG(string) []byte { return nil }

func nativeSetAppIcon() {}

func nativeInitAppDelegate(func(string)) {}

func nativeSetOpenURLHandler(func(string)) {}

func nativeCreateWindow() unsafe.Pointer { return nil }

func nativeConfigureWindow(unsafe.Pointer, func(bool)) {}

func nativeSetWindowCornerRadius(unsafe.Pointer, float64) {}

func nativeSetWindowOpacity(unsafe.Pointer, float64) {}

func nativeStartWindowDrag(unsafe.Pointer) {}

func nativeZoomWindow(unsafe.Pointer) {}

func nativeMinimizeWindow(unsafe.Pointer) {}

func nativeCloseWindow(unsafe.Pointer) {}

func nativeToggleFullScreen(unsafe.Pointer) {}

func nativeFocusWindow(unsafe.Pointer) {}

func nativeSetMenuActionHandler(func(string)) {}

func nativeResolveFontFaces(string) []server.FontFace { return nil }
