package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/itbm-labs/yourmind/internal/model"
)

func TestNewStorePermissionsAndAtomicWrite(t *testing.T) {
	base := t.TempDir()
	cfgDir := filepath.Join(base, "yourmind-cfg")

	store, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	if runtime.GOOS != "windows" {
		dirInfo, err := os.Stat(cfgDir)
		if err != nil {
			t.Fatalf("stat config dir: %v", err)
		}
		if perm := dirInfo.Mode().Perm(); perm != 0o700 {
			t.Fatalf("config dir permissions = %04o, want 0700", perm)
		}
	}

	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = "dark"
		cfg.ActiveVaultID = "v1"
		cfg.Vaults = append(cfg.Vaults, model.VaultInfo{ID: "v1", Name: "Work", Path: "/tmp/work"})
		cfg.LastMapByVault["v1"] = "Roadmap.ymind.json"
		return nil
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}

	cfgFile := filepath.Join(cfgDir, "config.json")
	if runtime.GOOS != "windows" {
		fileInfo, err := os.Stat(cfgFile)
		if err != nil {
			t.Fatalf("stat config.json: %v", err)
		}
		if perm := fileInfo.Mode().Perm(); perm != 0o600 {
			t.Fatalf("config.json permissions = %04o, want 0600", perm)
		}
	}

	// Verify no leftover temp files remain.
	entries, err := os.ReadDir(cfgDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("unexpected leftover temp file: %s", e.Name())
		}
	}

	// Reload from disk and verify data matches.
	reloaded, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("reload NewStore: %v", err)
	}
	snap := reloaded.Snapshot()
	if snap.ColorMode != "dark" || snap.ActiveVaultID != "v1" || len(snap.Vaults) != 1 || snap.LastMapByVault["v1"] != "Roadmap.ymind.json" {
		t.Fatalf("unexpected reloaded snapshot: %+v", snap)
	}
}

func TestStoreLoadNormalisesInvalidColorModeAndNilCollections(t *testing.T) {
	cfgDir := t.TempDir()
	raw := []byte(`{"colorMode":"ultra-neon","vaults":null,"lastMapByVault":null}`)
	if err := os.WriteFile(filepath.Join(cfgDir, "config.json"), raw, 0o600); err != nil {
		t.Fatalf("write config.json: %v", err)
	}

	store, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	snap := store.Snapshot()
	if snap.ColorMode != "light" {
		t.Fatalf("ColorMode = %q, want %q", snap.ColorMode, "light")
	}
	if snap.Vaults == nil {
		t.Fatalf("Vaults should be non-nil empty slice")
	}
	if snap.LastMapByVault == nil {
		t.Fatalf("LastMapByVault should be non-nil empty map")
	}
}

func TestStoreLoadRejectsOversizedConfig(t *testing.T) {
	cfgDir := t.TempDir()
	cfgPath := filepath.Join(cfgDir, "config.json")
	f, err := os.Create(cfgPath)
	if err != nil {
		t.Fatalf("create oversized config: %v", err)
	}
	if err := f.Truncate(maxConfigFileBytes + 1); err != nil {
		_ = f.Close()
		t.Fatalf("truncate oversized config: %v", err)
	}
	_ = f.Close()

	if _, err := NewStore(cfgDir); err == nil {
		t.Fatalf("expected error loading oversized config.json")
	}
}

func TestStoreSnapshotDeepCopyIsolation(t *testing.T) {
	store, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.Vaults = []model.VaultInfo{{ID: "v1", Name: "Original", Path: "/vault"}}
		cfg.LastMapByVault["v1"] = "Map.ymind.json"
		return nil
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}

	snap := store.Snapshot()
	snap.Vaults[0].Name = "Mutated"
	snap.LastMapByVault["v1"] = "Mutated.ymind.json"
	snap.LastMapByVault["v2"] = "Extra.ymind.json"

	fresh := store.Snapshot()
	if fresh.Vaults[0].Name != "Original" {
		t.Fatalf("Snapshot mutation leaked into Vaults: %+v", fresh.Vaults)
	}
	if fresh.LastMapByVault["v1"] != "Map.ymind.json" || fresh.LastMapByVault["v2"] != "" {
		t.Fatalf("Snapshot mutation leaked into LastMapByVault: %+v", fresh.LastMapByVault)
	}
}

func TestStoreUpdateRollbackOnCallbackError(t *testing.T) {
	cfgDir := t.TempDir()
	store, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = "dark"
		cfg.ActiveVaultID = "v1"
		cfg.Vaults = []model.VaultInfo{{ID: "v1", Name: "Primary", Path: "/p"}}
		cfg.LastMapByVault["v1"] = "A.ymind.json"
		return nil
	})
	if err != nil {
		t.Fatalf("initial Update: %v", err)
	}

	sentinel := errors.New("abort update")
	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = "system"
		cfg.ActiveVaultID = "v2"
		cfg.Vaults[0].Name = "Corrupted"
		cfg.Vaults = append(cfg.Vaults, model.VaultInfo{ID: "v2", Name: "Second", Path: "/s"})
		cfg.LastMapByVault["v1"] = "B.ymind.json"
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("expected sentinel error, got %v", err)
	}

	snap := store.Snapshot()
	if snap.ColorMode != "dark" || snap.ActiveVaultID != "v1" || len(snap.Vaults) != 1 || snap.Vaults[0].Name != "Primary" || snap.LastMapByVault["v1"] != "A.ymind.json" {
		t.Fatalf("in-memory state diverged after failed callback: %+v", snap)
	}
}

func TestStoreUpdateRollbackOnDiskFailure(t *testing.T) {
	cfgDir := t.TempDir()
	store, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = "dark"
		cfg.ActiveVaultID = "v1"
		cfg.Vaults = []model.VaultInfo{{ID: "v1", Name: "Original", Path: "/orig"}}
		cfg.LastMapByVault["v1"] = "Orig.ymind.json"
		return nil
	})
	if err != nil {
		t.Fatalf("initial Update: %v", err)
	}

	// Replace config.json with a non-empty directory so os.Rename fails reliably across platforms/users.
	cfgPath := filepath.Join(cfgDir, "config.json")
	if err := os.Remove(cfgPath); err != nil {
		t.Fatalf("remove config.json: %v", err)
	}
	if err := os.Mkdir(cfgPath, 0o700); err != nil {
		t.Fatalf("mkdir blocking config.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(cfgPath, "blocker"), []byte("x"), 0o600); err != nil {
		t.Fatalf("write blocker: %v", err)
	}

	err = store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = "system"
		cfg.ActiveVaultID = "v2"
		cfg.Vaults[0].Name = "ShouldRollback"
		cfg.LastMapByVault["v1"] = "New.ymind.json"
		return nil
	})
	if err == nil {
		t.Fatalf("expected Update to fail when rename to config.json is blocked")
	}

	// In-memory state must match the last committed version, NOT the failed update.
	snap := store.Snapshot()
	if snap.ColorMode != "dark" || snap.ActiveVaultID != "v1" || len(snap.Vaults) != 1 || snap.Vaults[0].Name != "Original" || snap.LastMapByVault["v1"] != "Orig.ymind.json" {
		t.Fatalf("in-memory state was NOT rolled back after save failure: %+v", snap)
	}

	// Temp file must have been cleaned up.
	entries, err := os.ReadDir(cfgDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("temp file leaked after failed rename: %s", e.Name())
		}
	}
}

func TestStoreConcurrentUpdatesUnderRace(t *testing.T) {
	cfgDir := t.TempDir()
	store, err := NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	const workers = 16
	var wg sync.WaitGroup
	errCh := make(chan error, workers)

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			key := fmt.Sprintf("v_%d", idx)
			if err := store.Update(func(cfg *model.AppConfig) error {
				cfg.LastMapByVault[key] = fmt.Sprintf("Map_%d.ymind.json", idx)
				return nil
			}); err != nil {
				errCh <- err
				return
			}
			_ = store.Snapshot()
		}(i)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent Update error: %v", err)
	}

	snap := store.Snapshot()
	if len(snap.LastMapByVault) != workers {
		t.Fatalf("got %d entries in LastMapByVault, want %d", len(snap.LastMapByVault), workers)
	}

	raw, err := os.ReadFile(filepath.Join(cfgDir, "config.json"))
	if err != nil {
		t.Fatalf("read final config.json: %v", err)
	}
	var parsed model.AppConfig
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("final config.json is not valid JSON: %v", err)
	}
	if len(parsed.LastMapByVault) != workers {
		t.Fatalf("persisted config has %d entries, want %d", len(parsed.LastMapByVault), workers)
	}
}

func TestDefaultConfigDirEnvOverride(t *testing.T) {
	custom := filepath.Join(t.TempDir(), "custom-cfg")
	t.Setenv("YOURMIND_CONFIG_DIR", custom)
	got, err := DefaultConfigDir()
	if err != nil {
		t.Fatalf("DefaultConfigDir: %v", err)
	}
	if got != custom {
		t.Fatalf("DefaultConfigDir = %q, want %q", got, custom)
	}
}
