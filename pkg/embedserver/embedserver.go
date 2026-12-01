// Package embedserver exposes an embeddable Pagey HTTP handler with
// path-validation guards and standalone-only endpoints disabled.
package embedserver

import (
	"io/fs"
	"net/http"

	"goffice/internal/server"
	"goffice/web"
)

// Options configures an embedded Pagey HTTP handler.
type Options struct {
	PrefsPath        string
	DisablePrefsFile bool
	ValidatePath     func(path string, write bool) error
	RevealFile       func(path string) error
}

// NewHandler returns an http.Handler serving Pagey's embedded frontend and /api/*
// endpoints in headless, embedded mode.
func NewHandler(opts Options) (http.Handler, error) {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return nil, err
	}
	return server.NewWithOptions(dist, server.Options{
		Headless:         true,
		EmbedMode:        true,
		PrefsPath:        opts.PrefsPath,
		DisablePrefsFile: opts.DisablePrefsFile,
		ValidatePath:     opts.ValidatePath,
		Hooks:            server.Hooks{RevealFile: opts.RevealFile},
	}), nil
}
