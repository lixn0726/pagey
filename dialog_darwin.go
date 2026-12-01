//go:build darwin && cgo

package main

/*
#cgo LDFLAGS: -framework Cocoa -framework UniformTypeIdentifiers -framework CoreText
#include <stdlib.h>

// Implemented in dialog_darwin.m. Both return a malloc'd UTF-8 path or NULL
// on cancel, and must be called on the GUI (main) thread.
char *GOfficeOpenDialog(void);
char *GOfficeOpenFolderDialog(void);
char *GOfficeSaveDialog(const char *defaultName);
char *GOfficeReadClipboardImagePaths(void);
void *GOfficeReadClipboardImage(char **outName, char **outExt, size_t *outLen);
char *GOfficeOpenImageDialog(void);
char *GOfficeOpenSingleImageDialog(void);
char *GOfficeListSystemFonts(void);
void *GOfficeConvertImageFileToPNG(const char *path, size_t *outLen);
void GOfficeSetAppIcon(void);
void GOfficeInitAppDelegate(void);
void *GOfficeCreateWindow(void);
void GOfficeConfigureWindow(void *nsWindow);
void GOfficeSetWindowCornerRadius(void *nsWindow, double radius);
void GOfficeSetWindowOpacity(void *nsWindow, double opacity);
void GOfficeStartWindowDrag(void *nsWindow);
void GOfficeZoomWindow(void *nsWindow);
void GOfficeMinimizeWindow(void *nsWindow);
void GOfficeCloseWindow(void *nsWindow);
void GOfficeToggleFullScreen(void *nsWindow);
void GOfficeFocusWindow(void *nsWindow);
void GOfficeSetMenuActionHandlerEnabled(int enabled);
char *GOfficeResolveFontFaces(const char *family);
*/
import "C"

import (
	"strconv"
	"strings"
	"sync"
	"unsafe"

	"goffice/internal/server"
)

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

// nativeOpenFolderDialog shows an NSOpenPanel configured to select a folder.
// Returns the selected directory path, or "" if the user cancelled.
func nativeOpenFolderDialog() string {
	c := C.GOfficeOpenFolderDialog()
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

// splitNonEmptyLines converts a malloc'd newline-delimited C string into non-empty
// Go strings and frees the C buffer. Returns nil if c is NULL or contains no lines.
func splitNonEmptyLines(c *C.char) []string {
	if c == nil {
		return nil
	}
	defer C.free(unsafe.Pointer(c))
	raw := C.GoString(c)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, "\n")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// nativeOpenImageDialog shows a multi-select NSOpenPanel filtered to supported image types.
// Returns the selected file paths, or nil if the user cancelled.
func nativeOpenImageDialog() []string {
	return splitNonEmptyLines(C.GOfficeOpenImageDialog())
}

// nativeOpenSingleImageDialog shows a single-select NSOpenPanel for picking a background image.
// Returns the selected path, or "" if the user cancelled.
func nativeOpenSingleImageDialog() string {
	c := C.GOfficeOpenSingleImageDialog()
	if c == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(c))
	return C.GoString(c)
}

// nativeListSystemFonts returns sorted, deduplicated system font family names.
func nativeListSystemFonts() []string {
	return splitNonEmptyLines(C.GOfficeListSystemFonts())
}

// nativeReadClipboardImagePaths reads copied image file paths from the macOS pasteboard
// (e.g. multi-file Finder copy), returning nil if none are present.
func nativeReadClipboardImagePaths() []string {
	return splitNonEmptyLines(C.GOfficeReadClipboardImagePaths())
}

// nativeReadClipboardImage reads an image from the macOS pasteboard (copied image
// file or raw image data, excluding Finder file icons and rich-text previews).
func nativeReadClipboardImage() (name, ext string, data []byte) {
	var cname, cext *C.char
	var clen C.size_t
	ptr := C.GOfficeReadClipboardImage(&cname, &cext, &clen)
	if cname != nil {
		defer C.free(unsafe.Pointer(cname))
	}
	if cext != nil {
		defer C.free(unsafe.Pointer(cext))
	}
	if ptr == nil {
		return "", "", nil
	}
	defer C.free(ptr)
	if clen == 0 {
		return "", "", nil
	}
	if cname != nil {
		name = C.GoString(cname)
	}
	if cext != nil {
		ext = C.GoString(cext)
	}
	data = C.GoBytes(ptr, C.int(clen))
	return name, ext, data
}

// nativeConvertImageToPNG loads an image file and encodes it as PNG bytes.
func nativeConvertImageToPNG(path string) []byte {
	if path == "" {
		return nil
	}
	cpath := C.CString(path)
	defer C.free(unsafe.Pointer(cpath))
	var clen C.size_t
	ptr := C.GOfficeConvertImageFileToPNG(cpath, &clen)
	if ptr == nil {
		return nil
	}
	defer C.free(ptr)
	if clen == 0 {
		return nil
	}
	return C.GoBytes(ptr, C.int(clen))
}

// nativeSetAppIcon sets the Dock icon at runtime from Resources/icon.icns.
func nativeSetAppIcon() {
	C.GOfficeSetAppIcon()
}

var (
	openFileMu      sync.Mutex
	openFileHandler func(string)
	openURLMu       sync.Mutex
	openURLHandler  func(string)
)

// nativeInitAppDelegate installs GOffice's NSApplicationDelegate so macOS
// Finder open-document events (application:openURLs:) invoke onOpen.
func nativeInitAppDelegate(onOpen func(string)) {
	openFileMu.Lock()
	openFileHandler = onOpen
	openFileMu.Unlock()
	C.GOfficeInitAppDelegate()
}

// nativeSetOpenURLHandler registers (or clears when nil) the Go callback for
// custom scheme / HTTP(S) URLs delivered via application:openURLs:.
func nativeSetOpenURLHandler(onOpenURL func(string)) {
	openURLMu.Lock()
	openURLHandler = onOpenURL
	openURLMu.Unlock()
}

//export gofficeOnOpenFile
func gofficeOnOpenFile(cpath *C.char) {
	if cpath == nil {
		return
	}
	path := C.GoString(cpath)
	openFileMu.Lock()
	fn := openFileHandler
	openFileMu.Unlock()
	if fn != nil {
		fn(path)
	}
}

//export gofficeOnOpenURL
func gofficeOnOpenURL(curl *C.char) {
	if curl == nil {
		return
	}
	rawURL := C.GoString(curl)
	openURLMu.Lock()
	fn := openURLHandler
	openURLMu.Unlock()
	if fn != nil {
		fn(rawURL)
	}
}

var (
	fullScreenMu      sync.Mutex
	fullScreenHandler func(bool)
)

// nativeCreateWindow creates a custom PageyWindow (NSWindow subclass) with a
// window-close delegate so borderless mode can become key/main and quit cleanly.
func nativeCreateWindow() unsafe.Pointer {
	return C.GOfficeCreateWindow()
}

// nativeConfigureWindow configures the NSWindow with a borderless resizable
// frame (avoiding macOS system R-corners) and listens for native fullscreen transitions.
func nativeConfigureWindow(win unsafe.Pointer, onFullScreen func(bool)) {
	fullScreenMu.Lock()
	fullScreenHandler = onFullScreen
	fullScreenMu.Unlock()
	C.GOfficeConfigureWindow(win)
}

// nativeSetWindowCornerRadius updates the native window layer corner radius in points.
func nativeSetWindowCornerRadius(win unsafe.Pointer, radius float64) {
	C.GOfficeSetWindowCornerRadius(win, C.double(radius))
}

// nativeSetWindowOpacity configures macOS window/webview transparency and vibrancy.
func nativeSetWindowOpacity(win unsafe.Pointer, opacity float64) {
	C.GOfficeSetWindowOpacity(win, C.double(opacity))
}

// nativeStartWindowDrag initiates a native macOS window drag for the active mouse-down event.
func nativeStartWindowDrag(win unsafe.Pointer) {
	C.GOfficeStartWindowDrag(win)
}

// nativeZoomWindow triggers native macOS window zoom (double-click titlebar behavior).
func nativeZoomWindow(win unsafe.Pointer) {
	C.GOfficeZoomWindow(win)
}

// nativeMinimizeWindow minimizes the native macOS window to the Dock.
func nativeMinimizeWindow(win unsafe.Pointer) {
	C.GOfficeMinimizeWindow(win)
}

// nativeCloseWindow closes the native macOS window.
func nativeCloseWindow(win unsafe.Pointer) {
	C.GOfficeCloseWindow(win)
}

// nativeToggleFullScreen toggles native macOS fullscreen on the window.
func nativeToggleFullScreen(win unsafe.Pointer) {
	C.GOfficeToggleFullScreen(win)
}

// nativeFocusWindow activates the app, deminiaturizes if needed, and focuses the window.
func nativeFocusWindow(win unsafe.Pointer) {
	C.GOfficeFocusWindow(win)
}

var (
	menuActionMu      sync.Mutex
	menuActionHandler func(string)
)

// nativeSetMenuActionHandler registers (or clears when nil) the Go callback for macOS menu actions.
func nativeSetMenuActionHandler(onAction func(string)) {
	menuActionMu.Lock()
	menuActionHandler = onAction
	menuActionMu.Unlock()
	if onAction != nil {
		C.GOfficeSetMenuActionHandlerEnabled(1)
	} else {
		C.GOfficeSetMenuActionHandlerEnabled(0)
	}
}

//export gofficeOnMenuAction
func gofficeOnMenuAction(caction *C.char) {
	if caction == nil {
		return
	}
	action := C.GoString(caction)
	menuActionMu.Lock()
	fn := menuActionHandler
	menuActionMu.Unlock()
	if fn != nil {
		fn(action)
	}
}

// nativeResolveFontFaces resolves local font files for a macOS font family via CoreText.
func nativeResolveFontFaces(family string) []server.FontFace {
	if family == "" {
		return nil
	}
	cfamily := C.CString(family)
	defer C.free(unsafe.Pointer(cfamily))
	lines := splitNonEmptyLines(C.GOfficeResolveFontFaces(cfamily))
	if len(lines) == 0 {
		return nil
	}
	out := make([]server.FontFace, 0, len(lines))
	for _, line := range lines {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) != 3 || parts[2] == "" {
			continue
		}
		weight, err := strconv.Atoi(parts[0])
		if err != nil || weight < 0 || weight > 900 {
			weight = 400
		}
		out = append(out, server.FontFace{
			Weight: weight,
			Italic: parts[1] == "1",
			Path:   parts[2],
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

//export gofficeOnFullScreenChanged
func gofficeOnFullScreenChanged(isFull C.int) {
	fullScreenMu.Lock()
	fn := fullScreenHandler
	fullScreenMu.Unlock()
	if fn != nil {
		fn(isFull != 0)
	}
}
