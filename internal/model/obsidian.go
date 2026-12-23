package model

// ObsidianVaultInfo describes a detected Obsidian vault and its YourMind plugin status.
type ObsidianVaultInfo struct {
	ID                     string `json:"id"`
	Name                   string `json:"name"`
	Path                   string `json:"path"`
	Exists                 bool   `json:"exists"`
	IsRegisteredInYourMind bool   `json:"isRegisteredInYourMind"`
	YourMindVaultID        string `json:"yourMindVaultId,omitempty"`
	PluginStatus           string `json:"pluginStatus"` // not-installed | up-to-date | upgrade-available | newer-installed | dev
	InstalledVersion       string `json:"installedVersion,omitempty"`
	BundledVersion         string `json:"bundledVersion"`
	PluginEnabled          bool   `json:"pluginEnabled"`
	MapCount               int    `json:"mapCount"`
	LegacyMapCount         int    `json:"legacyMapCount"`
	OutdatedSchemaCount    int    `json:"outdatedSchemaCount"`
	LastOpened             int64  `json:"lastOpened,omitempty"`
}

// ObsidianStatus summarises Obsidian detection and plugin status across all discovered vaults.
type ObsidianStatus struct {
	ObsidianDetected      bool                `json:"obsidianDetected"`
	BundledVersion        string              `json:"bundledVersion"`
	BundleAvailable       bool                `json:"bundleAvailable"`
	ConfigPath            string              `json:"configPath,omitempty"`
	Vaults                []ObsidianVaultInfo `json:"vaults"`
	ActiveVaultObsidian   *ObsidianVaultInfo  `json:"activeVaultObsidian,omitempty"`
	UpgradeAvailableCount int                 `json:"upgradeAvailableCount"`
}

// VaultMigrationResult reports the outcome of migrating legacy .ymind.json files and old schema versions in a vault.
type VaultMigrationResult struct {
	VaultPath     string   `json:"vaultPath"`
	RenamedCount  int      `json:"renamedCount"`
	MigratedCount int      `json:"migratedCount"`
	SkippedCount  int      `json:"skippedCount"`
	Errors        []string `json:"errors,omitempty"`
}
