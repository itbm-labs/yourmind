package obsidian

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/vault"
)

func setupObsidianTestVault(t *testing.T, root, name string) string {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Join(dir, ".obsidian"), 0o755); err != nil {
		t.Fatalf("mkdir .obsidian: %v", err)
	}
	return dir
}

func TestObsidianDiscoveryInstallUpgradeUninstall(t *testing.T) {
	tmp := t.TempDir()
	cfgDir := filepath.Join(tmp, "ym-config")
	store, err := config.NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	vaultSvc := vault.NewService(store)
	vaultSvc.SetAppVersionProvider(func() string { return "0.3.0" })

	vaultA := setupObsidianTestVault(t, tmp, "WorkNotes")
	vaultB := setupObsidianTestVault(t, tmp, "PersonalNotes")

	// Register Vault A in YourMind, leave Vault B only in obsidian.json.
	if _, err := vaultSvc.AddVault(vaultA, "Work Notes", false, false); err != nil {
		t.Fatalf("AddVault A: %v", err)
	}
	// Seed a legacy .ymind.json map in Vault A and an older v0.2.0 plugin in Vault B.
	v1Map := `{"version":1,"id":"m1","title":"Legacy","root":{"id":"root","text":"Legacy","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultA, "Legacy.ymind.json"), []byte(v1Map), 0o600); err != nil {
		t.Fatalf("write legacy map: %v", err)
	}
	oldPluginDir := filepath.Join(vaultB, ".obsidian", "plugins", PluginID)
	if err := os.MkdirAll(oldPluginDir, 0o755); err != nil {
		t.Fatalf("mkdir old plugin dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(oldPluginDir, "manifest.json"), []byte(`{"id":"yourmind","version":"0.2.0"}`), 0o644); err != nil {
		t.Fatalf("write old manifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(oldPluginDir, "main.js"), []byte(`// old`), 0o644); err != nil {
		t.Fatalf("write old main.js: %v", err)
	}
	if err := os.WriteFile(filepath.Join(vaultB, ".obsidian", "community-plugins.json"), []byte(`["dataview","yourmind"]`), 0o644); err != nil {
		t.Fatalf("write community-plugins.json: %v", err)
	}

	// Write mock obsidian.json pointing to both vaults.
	obsCfgPath := filepath.Join(tmp, "obsidian.json")
	obsCfgRaw, _ := json.Marshal(map[string]any{
		"vaults": map[string]any{
			"id1": map[string]any{"path": vaultA, "ts": 1000},
			"id2": map[string]any{"path": vaultB, "ts": 2000},
		},
	})
	if err := os.WriteFile(obsCfgPath, obsCfgRaw, 0o600); err != nil {
		t.Fatalf("write obsidian.json: %v", err)
	}

	svc := NewService(store, vaultSvc)
	svc.SetConfigPathsProvider(func() []string { return []string{obsCfgPath} })
	svc.SetAppVersionProvider(func() string { return "0.3.0" })
	svc.SetBundleProvider(func() ([]byte, []byte, bool) {
		return []byte("/* main v0.3.0 */"), []byte("/* styles v0.3.0 */"), true
	})

	status := svc.GetStatus()
	if !status.ObsidianDetected || !status.BundleAvailable || status.BundledVersion != "0.3.0" {
		t.Fatalf("unexpected ObsidianStatus header: %+v", status)
	}
	if len(status.Vaults) != 2 {
		t.Fatalf("expected 2 vaults, got %d (%+v)", len(status.Vaults), status.Vaults)
	}
	if status.UpgradeAvailableCount != 1 {
		t.Fatalf("expected UpgradeAvailableCount=1, got %d", status.UpgradeAvailableCount)
	}
	if status.ActiveVaultObsidian == nil || status.ActiveVaultObsidian.PluginStatus != "not-installed" {
		t.Fatalf("unexpected ActiveVaultObsidian: %+v", status.ActiveVaultObsidian)
	}
	if status.ActiveVaultObsidian.LegacyMapCount != 1 {
		t.Fatalf("expected LegacyMapCount=1 in WorkNotes, got %d", status.ActiveVaultObsidian.LegacyMapCount)
	}

	// Install plugin into Vault A (enabling it).
	installedA, err := svc.InstallOrUpgrade(vaultA, true)
	if err != nil {
		t.Fatalf("InstallOrUpgrade Vault A: %v", err)
	}
	if installedA.PluginStatus != "up-to-date" || installedA.InstalledVersion != "0.3.0" || !installedA.PluginEnabled {
		t.Fatalf("unexpected installed Vault A info: %+v", installedA)
	}
	for _, fname := range []string{"main.js", "styles.css", "manifest.json"} {
		if _, err := os.Stat(filepath.Join(vaultA, ".obsidian", "plugins", PluginID, fname)); err != nil {
			t.Fatalf("expected %s to be copied into vault A: %v", fname, err)
		}
	}

	// UpgradeAll should upgrade Vault B from 0.2.0 -> 0.3.0 while preserving dataview in community-plugins.json.
	afterUpgrade, err := svc.UpgradeAll()
	if err != nil {
		t.Fatalf("UpgradeAll: %v", err)
	}
	if afterUpgrade.UpgradeAvailableCount != 0 {
		t.Fatalf("expected 0 upgrades remaining, got %d", afterUpgrade.UpgradeAvailableCount)
	}
	cpRaw, err := os.ReadFile(filepath.Join(vaultB, ".obsidian", "community-plugins.json"))
	if err != nil {
		t.Fatalf("read community-plugins.json: %v", err)
	}
	var cpIDs []string
	if err := json.Unmarshal(cpRaw, &cpIDs); err != nil || len(cpIDs) != 2 || cpIDs[0] != "dataview" || cpIDs[1] != PluginID {
		t.Fatalf("expected dataview + yourmind preserved, got %v (err=%v)", cpIDs, err)
	}

	// Migrate legacy .ymind.json maps in Vault A via Obsidian service.
	migRes, err := svc.MigrateVaultMaps(vaultA)
	if err != nil {
		t.Fatalf("MigrateVaultMaps: %v", err)
	}
	if migRes.RenamedCount != 1 || migRes.MigratedCount != 1 {
		t.Fatalf("unexpected migration result: %+v", migRes)
	}

	// Uninstall from Vault B should remove plugin files and remove yourmind from community-plugins.json while keeping dataview.
	uninstalledB, err := svc.Uninstall(vaultB)
	if err != nil {
		t.Fatalf("Uninstall Vault B: %v", err)
	}
	if uninstalledB.PluginStatus != "not-installed" || uninstalledB.PluginEnabled {
		t.Fatalf("unexpected uninstalled Vault B info: %+v", uninstalledB)
	}
	cpRaw2, _ := os.ReadFile(filepath.Join(vaultB, ".obsidian", "community-plugins.json"))
	var cpIDs2 []string
	if err := json.Unmarshal(cpRaw2, &cpIDs2); err != nil || len(cpIDs2) != 1 || cpIDs2[0] != "dataview" {
		t.Fatalf("expected only dataview remaining after uninstall, got %v", cpIDs2)
	}
}

func TestObsidianRejectsSymlinkPluginDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks may require elevated privileges on Windows")
	}
	tmp := t.TempDir()
	store, _ := config.NewStore(filepath.Join(tmp, "cfg"))
	vaultSvc := vault.NewService(store)
	obsVault := setupObsidianTestVault(t, tmp, "SymVault")
	outside := filepath.Join(tmp, "outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatalf("mkdir outside: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(obsVault, ".obsidian", "plugins"), 0o755); err != nil {
		t.Fatalf("mkdir plugins: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(obsVault, ".obsidian", "plugins", PluginID)); err != nil {
		t.Fatalf("symlink plugin dir: %v", err)
	}

	svc := NewService(store, vaultSvc)
	svc.SetConfigPathsProvider(func() []string { return nil })
	svc.SetBundleProvider(func() ([]byte, []byte, bool) {
		return []byte("main"), []byte("css"), true
	})

	if _, err := svc.InstallOrUpgrade(obsVault, false); err == nil {
		t.Fatalf("expected InstallOrUpgrade to reject symlinked plugin directory")
	}
	if _, err := svc.Uninstall(obsVault); err == nil {
		t.Fatalf("expected Uninstall to reject symlinked plugin directory")
	}
}
