package frontend

import (
	"embed"
	"io/fs"
)

// Assets embeds the built Vite production output for both the Wails desktop app
// and the standalone Go local web server.
//
//go:embed all:dist
var Assets embed.FS

// DistFS returns a sub-filesystem rooted at frontend/dist (containing index.html).
func DistFS() (fs.FS, error) {
	return fs.Sub(Assets, "dist")
}
