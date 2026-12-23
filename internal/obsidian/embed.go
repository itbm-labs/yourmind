package obsidian

import (
	"embed"
	"encoding/json"
	"io/fs"
	"strings"
)

// PluginID is the canonical Obsidian plugin identifier and folder name under .obsidian/plugins/.
const PluginID = "yourmind"

// PluginMinObsidianVersion is the minimum Obsidian version supported by the bundled plugin.
const PluginMinObsidianVersion = "1.5.0"

// PluginAssets embeds the built Obsidian plugin bundle (dist/main.js and dist/styles.css)
// directly inside the YourMind desktop binary.
//
// The wildcard matches internal/obsidian/dist (when built) as well as the tracked sibling
// file dist.keep so `go vet ./...` and `go test ./...` succeed on a clean checkout.
//
//go:embed all:dist*
var PluginAssets embed.FS

// PluginManifest matches Obsidian's required manifest.json schema.
type PluginManifest struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Version       string `json:"version"`
	MinAppVersion string `json:"minAppVersion"`
	Description   string `json:"description"`
	Author        string `json:"author"`
	AuthorURL     string `json:"authorUrl"`
	IsDesktopOnly bool   `json:"isDesktopOnly"`
}

// EmbeddedBundle reads the compiled Obsidian plugin main.js and styles.css from PluginAssets.
func EmbeddedBundle() (mainJS []byte, stylesCSS []byte, ok bool) {
	mainJS, err := fs.ReadFile(PluginAssets, "dist/main.js")
	if err != nil || len(mainJS) == 0 {
		return nil, nil, false
	}
	stylesCSS, err = fs.ReadFile(PluginAssets, "dist/styles.css")
	if err != nil {
		// Allow empty/missing stylesheet gracefully while still requiring main.js.
		stylesCSS = []byte{}
	}
	return mainJS, stylesCSS, true
}

// BuildManifest constructs the Obsidian plugin manifest stamped with appVersion.
func BuildManifest(appVersion string) PluginManifest {
	ver := strings.TrimPrefix(strings.TrimSpace(appVersion), "v")
	if ver == "" {
		ver = "0.0.0-dev"
	}
	return PluginManifest{
		ID:            PluginID,
		Name:          "YourMind",
		Version:       ver,
		MinAppVersion: PluginMinObsidianVersion,
		Description:   "Fast, keyboard-first mind mapping for .ymind files directly inside Obsidian — offline, local-first, and compatible with YourMind desktop.",
		Author:        "ITBM Labs",
		AuthorURL:     "https://github.com/itbm-labs/yourmind",
		IsDesktopOnly: false,
	}
}

// BuildManifestJSON encodes the stamped Obsidian plugin manifest as formatted JSON.
func BuildManifestJSON(appVersion string) ([]byte, error) {
	raw, err := json.MarshalIndent(BuildManifest(appVersion), "", "  ")
	if err != nil {
		return nil, err
	}
	return append(raw, '\n'), nil
}
