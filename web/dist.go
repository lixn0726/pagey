// Package web embeds the built frontend assets (web/dist) into the binary.
// web/dist is produced by scripts/build.sh via esbuild.
package web

import "embed"

// Dist contains the bundled frontend. It embeds the directory "dist" —
// consumers should fs.Sub(Dist, "dist") to serve its contents directly.
//
//go:embed all:dist
var Dist embed.FS
