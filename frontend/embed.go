// Package frontend embeds the built web interface in the desktop binary.
package frontend

import (
	"embed"
	"io/fs"
)

// Assets embeds the built Vite production output for the Wails desktop app.
//
// The wildcard matches frontend/dist (when built) as well as the tracked sibling
// file dist.keep so `go vet ./...` and `go test ./...` succeed on a clean checkout
// without keeping tracked files inside the generated frontend/dist directory.
//
//go:embed all:dist*
var Assets embed.FS

// DistFS returns a sub-filesystem rooted at frontend/dist (containing index.html).
func DistFS() (fs.FS, error) {
	return fs.Sub(Assets, "dist")
}
