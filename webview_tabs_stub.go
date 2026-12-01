//go:build !darwin || !cgo

package main

import (
	"unsafe"

	"goffice/internal/server"
)

func nativeSetWebTabEventHandler(func(string)) {}

func nativeDestroyAllWebTabs(unsafe.Pointer) {}

func nativeWarmupWebTabs(unsafe.Pointer) {}

func newNativeWebTabHooks(unsafe.Pointer) *server.WebTabHooks { return nil }
