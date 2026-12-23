// Package model defines the data types shared by the vault service, the updater, and the frontend.
package model

import "strings"

// MapFileSuffix is the canonical file extension for YourMind map files inside a vault.
// Using a single extension (.ymind) lets Obsidian recognise maps natively without conflicting with .json.
const MapFileSuffix = ".ymind"

// LegacyMapFileSuffix is the previous compound extension kept supported for backward compatibility.
const LegacyMapFileSuffix = ".ymind.json"

// CurrentSchemaVersion is written to all saved map files for forward compatibility.
// Schema v2 adds appVersion / minAppVersion compatibility metadata and canonical .ymind files.
const CurrentSchemaVersion = 2

// AttachmentsDirRel is the vault-relative directory where node file attachments are stored.
// Keeping it dot-prefixed hides it from the Vault Explorer and Obsidian File Explorer whilst
// keeping files portable inside the local vault folder.
const AttachmentsDirRel = ".yourmind/attachments"

// HasMapSuffix reports whether name ends with either the canonical .ymind or legacy .ymind.json suffix.
func HasMapSuffix(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasSuffix(lower, LegacyMapFileSuffix) || strings.HasSuffix(lower, MapFileSuffix)
}

// IsLegacyMapSuffix reports whether name uses the legacy .ymind.json compound extension.
func IsLegacyMapSuffix(name string) bool {
	return strings.HasSuffix(strings.ToLower(name), LegacyMapFileSuffix)
}

// MapSuffixOf returns the matched suffix from name (preserving original case), preferring
// .ymind.json before .ymind, or "" if name does not have a recognised map suffix.
func MapSuffixOf(name string) string {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, LegacyMapFileSuffix) {
		return name[len(name)-len(LegacyMapFileSuffix):]
	}
	if strings.HasSuffix(lower, MapFileSuffix) {
		return name[len(name)-len(MapFileSuffix):]
	}
	return ""
}

// StripMapSuffix removes a single trailing .ymind.json or .ymind suffix from name.
func StripMapSuffix(name string) string {
	if suf := MapSuffixOf(name); suf != "" {
		return name[:len(name)-len(suf)]
	}
	return name
}

// StripAllMapSuffixes repeatedly removes trailing .ymind.json and .ymind suffixes from name.
func StripAllMapSuffixes(name string) string {
	for {
		suf := MapSuffixOf(name)
		if suf == "" {
			return name
		}
		name = name[:len(name)-len(suf)]
	}
}

// MindMap is the top-level document stored as a plain JSON file inside a vault folder.
type MindMap struct {
	Version       int                `json:"version"`
	AppVersion    string             `json:"appVersion,omitempty"`
	MinAppVersion string             `json:"minAppVersion,omitempty"`
	ID            string             `json:"id"`
	Title         string             `json:"title"`
	CreatedAt     string             `json:"createdAt"`
	UpdatedAt     string             `json:"updatedAt"`
	Settings      MapSettings        `json:"settings"`
	Root          *Node              `json:"root"`
	Relationships []NodeRelationship `json:"relationships,omitempty"`
}

// MapSettings configures visual layout, lines, connections, theme, typography, and canvas surface per map.
type MapSettings struct {
	Layout            string   `json:"layout"`                      // mindmap | right-tree | left-tree | org-down | org-up | radial
	LineStyle         string   `json:"lineStyle"`                   // curved | elbow | straight
	RelationshipStyle string   `json:"relationshipStyle,omitempty"` // ghost | spotlight | corridor | chips
	Theme             string   `json:"theme"`                       // mint | ocean | sunset | forest | grape | mono | custom
	CustomPalette     []string `json:"customPalette,omitempty"`     // 8 hex colours when customised
	Font              string   `json:"font"`                        // inter | serif | mono
	Background        string   `json:"background"`                  // dots | grid | plain
}

// NodeRelationship represents a visual cross-link between two distinct nodes in the same map.
type NodeRelationship struct {
	ID          string  `json:"id"`
	FromID      string  `json:"fromId"`
	ToID        string  `json:"toId"`
	Label       string  `json:"label,omitempty"`
	Direction   string  `json:"direction,omitempty"`   // forward | backward | both | none
	Color       string  `json:"color,omitempty"`       // optional hex colour override; empty blends endpoint colours
	CurveOffset float64 `json:"curveOffset,omitempty"` // optional perpendicular curve offset in world pixels
}

// NodeLink represents an external URL (http, https, or mailto) attached to a mind map node.
type NodeLink struct {
	ID    string `json:"id"`
	URL   string `json:"url"`
	Title string `json:"title,omitempty"`
}

// NodeAttachment represents a local file stored inside the vault's attachments folder
// and referenced by a mind map node.
type NodeAttachment struct {
	ID       string `json:"id"`
	Name     string `json:"name"`               // original display filename
	Path     string `json:"path"`               // vault-relative slash path inside .yourmind/attachments/
	MimeType string `json:"mimeType,omitempty"` // detected MIME type
	Size     int64  `json:"size,omitempty"`     // file size in bytes
	AddedAt  string `json:"addedAt,omitempty"`  // RFC3339 timestamp
}

// AttachmentPreview describes whether a vault attachment exists on disk, along with its
// metadata and an optional inline data URL for image thumbnails/lightbox previews.
type AttachmentPreview struct {
	Exists   bool   `json:"exists"`
	MimeType string `json:"mimeType,omitempty"`
	Size     int64  `json:"size,omitempty"`
	DataURL  string `json:"dataUrl,omitempty"`
}

// Node represents a single idea node in a mind map tree.
type Node struct {
	ID          string           `json:"id"`
	Text        string           `json:"text"`
	Note        string           `json:"note,omitempty"`        // optional Markdown note attached to the node
	Links       []NodeLink       `json:"links,omitempty"`       // optional external links attached to the node
	Attachments []NodeAttachment `json:"attachments,omitempty"` // optional vault-stored file attachments
	Side        string           `json:"side,omitempty"`        // left | right (used by depth-1 branches in mindmap layout)
	Color       string           `json:"color,omitempty"`       // custom hex colour override; empty inherits theme/parent
	Shape       string           `json:"shape,omitempty"`       // auto | pill | round | box | text
	Collapsed   bool             `json:"collapsed,omitempty"`   // hides descendants when true
	LinkTo      string           `json:"linkTo,omitempty"`      // canonical node ID within the same map for linked (symlink) duplicates
	Children    []*Node          `json:"children,omitempty"`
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
	Vaults                  []VaultInfo       `json:"vaults"`
	ActiveVaultID           string            `json:"activeVaultId"`
	LastMapByVault          map[string]string `json:"lastMapByVault,omitempty"`
	ColorMode               string            `json:"colorMode"` // system | light | dark
	AutoCheckUpdates        *bool             `json:"autoCheckUpdates,omitempty"`
	SkippedVersion          string            `json:"skippedVersion,omitempty"`
	DismissedObsidianVaults []string          `json:"dismissedObsidianVaults,omitempty"`
}

// AutoCheckUpdatesEnabled reports whether startup update checks are enabled (defaults to true).
func (c AppConfig) AutoCheckUpdatesEnabled() bool {
	if c.AutoCheckUpdates == nil {
		return true
	}
	return *c.AutoCheckUpdates
}

// AppState is returned to the frontend on startup and after vault switches.
type AppState struct {
	Vaults                  []VaultInfo `json:"vaults"`
	ActiveVaultID           string      `json:"activeVaultId"`
	LastMapPath             string      `json:"lastMapPath"`
	ColorMode               string      `json:"colorMode"`
	RuntimeMode             string      `json:"runtimeMode"` // desktop
	HomeDir                 string      `json:"homeDir"`
	AppVersion              string      `json:"appVersion"`
	AutoCheckUpdates        bool        `json:"autoCheckUpdates"`
	SkippedVersion          string      `json:"skippedVersion,omitempty"`
	DismissedObsidianVaults []string    `json:"dismissedObsidianVaults,omitempty"`
}

// ReleaseNote describes the changes in one published release.
type ReleaseNote struct {
	Version     string `json:"version"`
	Name        string `json:"name,omitempty"`
	Notes       string `json:"notes,omitempty"` // Markdown
	PublishedAt string `json:"publishedAt,omitempty"`
	URL         string `json:"url,omitempty"`
}

// UpdateStatus describes the live status of the Wails v3 self-updater.
type UpdateStatus struct {
	State          string `json:"state"` // idle | checking | up-to-date | available | downloading | verifying | installing | ready | error
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion,omitempty"`
	ReleaseName    string `json:"releaseName,omitempty"`
	// Releases holds every release after CurrentVersion, newest first.
	Releases []ReleaseNote `json:"releases,omitempty"`
	// ReleasesIncomplete is true when the full release history could not be loaded.
	ReleasesIncomplete bool   `json:"releasesIncomplete,omitempty"`
	PublishedAt        string `json:"publishedAt,omitempty"`
	ReleaseURL         string `json:"releaseUrl,omitempty"`
	AssetName          string `json:"assetName,omitempty"`
	AssetSize          int64  `json:"assetSize,omitempty"`
	CanAutoInstall     bool   `json:"canAutoInstall"`
	Downloaded         int64  `json:"downloaded,omitempty"`
	Total              int64  `json:"total,omitempty"`
	SkippedVersion     string `json:"skippedVersion,omitempty"`
	ErrorMessage       string `json:"errorMessage,omitempty"`
	CheckedAt          string `json:"checkedAt,omitempty"`
}

// VersionCheck describes compatibility between a loaded map file and the running YourMind version.
type VersionCheck struct {
	Status                 string `json:"status"` // ok | migrated | newer-app-version | update-required
	FileSchemaVersion      int    `json:"fileSchemaVersion"`
	SupportedSchemaVersion int    `json:"supportedSchemaVersion"`
	FileAppVersion         string `json:"fileAppVersion,omitempty"`
	RequiredAppVersion     string `json:"requiredAppVersion,omitempty"`
	CurrentAppVersion      string `json:"currentAppVersion,omitempty"`
	Reason                 string `json:"reason,omitempty"`
}

// OpenMapResponse wraps a loaded mind map with its vault-relative path and version check metadata.
type OpenMapResponse struct {
	Path                string        `json:"path"`
	Map                 MindMap       `json:"map"`
	MigratedFromVersion int           `json:"migratedFromVersion,omitempty"`
	IsLegacyExtension   bool          `json:"isLegacyExtension,omitempty"`
	Compatibility       *VersionCheck `json:"compatibility,omitempty"`
}

// DefaultMapSettings returns sensible defaults for a newly created map.
func DefaultMapSettings() MapSettings {
	return MapSettings{
		Layout:            "mindmap",
		LineStyle:         "curved",
		RelationshipStyle: "ghost",
		Theme:             "mint",
		Font:              "inter",
		Background:        "dots",
	}
}

// IsValidColorMode reports whether mode is one of the supported UI theme modes.
func IsValidColorMode(mode string) bool {
	switch mode {
	case "light", "dark", "system":
		return true
	default:
		return false
	}
}
