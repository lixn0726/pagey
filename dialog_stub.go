//go:build !darwin || !cgo

package main

// Stub dialogs for non-darwin / non-cgo builds: behave as if cancelled.

func nativeOpenDialog() string { return "" }

func nativeSaveDialog(string) string { return "" }
