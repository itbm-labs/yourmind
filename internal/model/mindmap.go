package model

// MapFileSuffix is the canonical file extension for YourMind map files inside a vault.
const MapFileSuffix = ".ymind.json"

// CurrentSchemaVersion is written to all saved map files for forward compatibility.
const CurrentSchemaVersion = 1

// MindMap is the top-level document stored as a plain JSON file inside a vault folder.
type MindMap struct {
	Version   int         `json:"version"`
	ID        string      `json:"id"`
	Title     string      `json:"title"`
	CreatedAt string      `json:"createdAt"`
	UpdatedAt string      `json:"updatedAt"`
	Settings  MapSettings `json:"settings"`
	Root      *Node       `json:"root"`
}

// MapSettings configures visual layout, lines, theme, typography, and canvas surface per map.
type MapSettings struct {
	Layout        string   `json:"layout"`                  // mindmap | right-tree | left-tree | org-down | org-up | radial
	LineStyle     string   `json:"lineStyle"`               // curved | elbow | straight
	Theme         string   `json:"theme"`                   // mint | ocean | sunset | forest | grape | mono | custom
	CustomPalette []string `json:"customPalette,omitempty"` // 8 hex colours when customised
	Font          string   `json:"font"`                    // inter | serif | mono
	Background    string   `json:"background"`              // dots | grid | plain
}

// Node represents a single idea node in a mind map tree.
type Node struct {
	ID        string  `json:"id"`
	Text      string  `json:"text"`
	Side      string  `json:"side,omitempty"`      // left | right (used by depth-1 branches in mindmap layout)
	Color     string  `json:"color,omitempty"`     // custom hex colour override; empty inherits theme/parent
	Shape     string  `json:"shape,omitempty"`     // auto | pill | round | box | text
	Collapsed bool    `json:"collapsed,omitempty"` // hides descendants when true
	Children  []*Node `json:"children,omitempty"`
}

// VaultInfo describes a registered local folder acting as an Obsidian-style vault.
type VaultInfo struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Path       string `json:"path"`
	Exists     bool   `json:"exists"`
	LastOpened string `json:"lastOpened,omitempty"`
}

// TreeEntry represents a folder or mind map file inside a vault's folder tree.
type TreeEntry struct {
	Name      string      `json:"name"`
	FileName  string      `json:"fileName"`
	Path      string      `json:"path"` // vault-relative slash-separated path
	IsDir     bool        `json:"isDir"`
	UpdatedAt string      `json:"updatedAt,omitempty"`
	Children  []TreeEntry `json:"children,omitempty"`
}

// AppConfig is persisted locally on disk in the user's OS config directory.
type AppConfig struct {
	Vaults        []VaultInfo       `json:"vaults"`
	ActiveVaultID string            `json:"activeVaultId"`
	LastMapByVault map[string]string `json:"lastMapByVault,omitempty"`
	ColorMode     string            `json:"colorMode"` // system | light | dark
}

// AppState is returned to the frontend on startup and after vault switches.
type AppState struct {
	Vaults        []VaultInfo       `json:"vaults"`
	ActiveVaultID string            `json:"activeVaultId"`
	LastMapPath   string            `json:"lastMapPath"`
	ColorMode     string            `json:"colorMode"`
	RuntimeMode   string            `json:"runtimeMode"` // desktop | web
	HomeDir       string            `json:"homeDir"`
}

// OpenMapResponse wraps a loaded mind map with its vault-relative path.
type OpenMapResponse struct {
	Path string  `json:"path"`
	Map  MindMap `json:"map"`
}

// DirEntry describes a directory in the local filesystem browser (used by the web vault picker).
type DirEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	HasMaps bool   `json:"hasMaps"`
}

// DirListing is returned when browsing local folders to open or create a vault.
type DirListing struct {
	Path    string     `json:"path"`
	Parent  string     `json:"parent"`
	Entries []DirEntry `json:"entries"`
}

// DefaultMapSettings returns sensible defaults for a newly created map.
func DefaultMapSettings() MapSettings {
	return MapSettings{
		Layout:     "mindmap",
		LineStyle:  "curved",
		Theme:      "mint",
		Font:       "inter",
		Background: "dots",
	}
}
