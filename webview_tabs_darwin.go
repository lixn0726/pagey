//go:build darwin && cgo

package main

/*
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#include <stdlib.h>

void GOfficeWebTabOpen(void *nsWindow, const char *tabId, const char *url, int hasBounds, double x, double y, double w, double h, int visible);
void GOfficeWebTabWarmup(void *nsWindow);
void GOfficeWebTabSetBounds(void *nsWindow, const char *tabId, double x, double y, double w, double h, int visible);
void GOfficeWebTabNavigate(void *nsWindow, const char *tabId, const char *url);
void GOfficeWebTabGoBack(void *nsWindow, const char *tabId);
void GOfficeWebTabGoForward(void *nsWindow, const char *tabId);
void GOfficeWebTabReload(void *nsWindow, const char *tabId);
void GOfficeWebTabStop(void *nsWindow, const char *tabId);
void GOfficeWebTabSetZoom(void *nsWindow, const char *tabId, double zoom);
void GOfficeWebTabFind(void *nsWindow, const char *tabId, const char *query, int backwards);
void GOfficeWebTabClearFind(void *nsWindow, const char *tabId);
void GOfficeWebTabFocus(void *nsWindow, const char *tabId);
void GOfficeWebTabClose(void *nsWindow, const char *tabId);
char *GOfficeWebTabSetSuspended(void *nsWindow, int suspended);
void GOfficeWebTabDestroyAll(void *nsWindow);
void GOfficeWebTabSetExcerptMenu(void *nsWindow, const char *menuJSON);
char *GOfficeWebTabCaptureSelection(void *nsWindow, const char *tabId, int clipboardFallback);
*/
import "C"

import (
	"encoding/json"
	"fmt"
	"sync"
	"unsafe"

	"goffice/internal/server"
)

var (
	webTabEventMu      sync.Mutex
	webTabEventHandler func(string)
)

// nativeSetWebTabEventHandler registers (or clears when nil) the Go callback
// receiving JSON event payloads from native child WKWebViews.
func nativeSetWebTabEventHandler(onEvent func(string)) {
	webTabEventMu.Lock()
	webTabEventHandler = onEvent
	webTabEventMu.Unlock()
}

//export gofficeOnWebTabEvent
func gofficeOnWebTabEvent(cjson *C.char) {
	if cjson == nil {
		return
	}
	payload := C.GoString(cjson)
	webTabEventMu.Lock()
	fn := webTabEventHandler
	webTabEventMu.Unlock()
	if fn != nil {
		fn(payload)
	}
}

// nativeDestroyAllWebTabs tears down all child WKWebViews and popups bound to win.
func nativeDestroyAllWebTabs(win unsafe.Pointer) {
	if win == nil {
		return
	}
	C.GOfficeWebTabDestroyAll(win)
}

// nativeWarmupWebTabs schedules pre-warming a standby child WKWebView bound to win.
func nativeWarmupWebTabs(win unsafe.Pointer) {
	if win == nil {
		return
	}
	C.GOfficeWebTabWarmup(win)
}

// newNativeWebTabHooks creates server.WebTabHooks backed by macOS native child WKWebViews.
func newNativeWebTabHooks(win unsafe.Pointer) *server.WebTabHooks {
	if win == nil {
		return nil
	}
	return &server.WebTabHooks{
		Open: func(req server.WebTabOpenReq) error {
			if req.TabID == "" {
				return fmt.Errorf("tabId is required")
			}
			ctab := C.CString(req.TabID)
			defer C.free(unsafe.Pointer(ctab))
			curl := C.CString(req.URL)
			defer C.free(unsafe.Pointer(curl))
			hb := C.int(0)
			if req.HasBounds {
				hb = 1
			}
			vis := C.int(0)
			if req.Visible {
				vis = 1
			}
			C.GOfficeWebTabOpen(
				win,
				ctab,
				curl,
				hb,
				C.double(req.X),
				C.double(req.Y),
				C.double(req.Width),
				C.double(req.Height),
				vis,
			)
			return nil
		},
		SetBounds: func(bounds server.WebTabBounds) error {
			if bounds.TabID == "" {
				return fmt.Errorf("tabId is required")
			}
			ctab := C.CString(bounds.TabID)
			defer C.free(unsafe.Pointer(ctab))
			vis := C.int(0)
			if bounds.Visible {
				vis = 1
			}
			C.GOfficeWebTabSetBounds(
				win,
				ctab,
				C.double(bounds.X),
				C.double(bounds.Y),
				C.double(bounds.Width),
				C.double(bounds.Height),
				vis,
			)
			return nil
		},
		Action: func(act server.WebTabAction) error {
			if act.TabID == "" {
				return fmt.Errorf("tabId is required")
			}
			ctab := C.CString(act.TabID)
			defer C.free(unsafe.Pointer(ctab))

			switch act.Action {
			case "back":
				C.GOfficeWebTabGoBack(win, ctab)
			case "forward":
				C.GOfficeWebTabGoForward(win, ctab)
			case "reload":
				C.GOfficeWebTabReload(win, ctab)
			case "stop":
				C.GOfficeWebTabStop(win, ctab)
			case "navigate":
				curl := C.CString(act.URL)
				defer C.free(unsafe.Pointer(curl))
				C.GOfficeWebTabNavigate(win, ctab, curl)
			case "zoom":
				C.GOfficeWebTabSetZoom(win, ctab, C.double(act.Zoom))
			case "find":
				cquery := C.CString(act.Query)
				defer C.free(unsafe.Pointer(cquery))
				back := C.int(0)
				if act.Backwards {
					back = 1
				}
				C.GOfficeWebTabFind(win, ctab, cquery, back)
			case "clear-find":
				C.GOfficeWebTabClearFind(win, ctab)
			case "focus":
				C.GOfficeWebTabFocus(win, ctab)
			case "close":
				C.GOfficeWebTabClose(win, ctab)
			default:
				return fmt.Errorf("unknown web tab action %q", act.Action)
			}
			return nil
		},
		SetSuspend: func(suspended bool) (map[string]string, error) {
			s := C.int(0)
			if suspended {
				s = 1
			}
			cjson := C.GOfficeWebTabSetSuspended(win, s)
			if cjson == nil {
				return map[string]string{}, nil
			}
			defer C.free(unsafe.Pointer(cjson))
			raw := C.GoString(cjson)
			out := make(map[string]string)
			if raw != "" {
				if err := json.Unmarshal([]byte(raw), &out); err != nil {
					return nil, err
				}
			}
			return out, nil
		},
		SetExcerptMenu: func(menuJSON string) error {
			cjson := C.CString(menuJSON)
			defer C.free(unsafe.Pointer(cjson))
			C.GOfficeWebTabSetExcerptMenu(win, cjson)
			return nil
		},
		CaptureSelection: func(tabID string, clipboardFallback bool) (*server.WebTabSelection, error) {
			if tabID == "" {
				return nil, fmt.Errorf("tabId is required")
			}
			ctab := C.CString(tabID)
			defer C.free(unsafe.Pointer(ctab))
			fb := C.int(0)
			if clipboardFallback {
				fb = 1
			}
			cjson := C.GOfficeWebTabCaptureSelection(win, ctab, fb)
			if cjson == nil {
				return &server.WebTabSelection{}, nil
			}
			defer C.free(unsafe.Pointer(cjson))
			raw := C.GoString(cjson)
			var sel server.WebTabSelection
			if raw != "" {
				if err := json.Unmarshal([]byte(raw), &sel); err != nil {
					return nil, err
				}
			}
			return &sel, nil
		},
	}
}
