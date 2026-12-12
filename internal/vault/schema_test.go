package vault

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/itbm-labs/yourmind/internal/model"
)

func TestSchemaMigrationAndVersionCompatibilityGuards(t *testing.T) {
	svc := newTestService(t)
	svc.SetAppVersionProvider(func() string { return "0.3.0" })

	vaultDir := filepath.Join(t.TempDir(), "SchemaVault")
	v, err := svc.AddVault(vaultDir, "SchemaVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// 1. Newly created map writes .ymind with CurrentSchemaVersion and AppVersion.
	created, err := svc.CreateMap(v.ID, "", "Fresh Map", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	if created.Path != "Fresh Map.ymind" {
		t.Fatalf("created.Path = %q, want Fresh Map.ymind", created.Path)
	}
	if created.Map.Version != model.CurrentSchemaVersion || created.Map.AppVersion != "0.3.0" {
		t.Fatalf("unexpected version metadata: version=%d appVersion=%q", created.Map.Version, created.Map.AppVersion)
	}
	if created.Compatibility == nil || created.Compatibility.Status != "ok" {
		t.Fatalf("unexpected compatibility: %+v", created.Compatibility)
	}

	// 2. Legacy v1 .ymind.json file loads and auto-migrates in memory to v2.
	v1Raw := `{"version":1,"id":"legacy_1","title":"Old Ideas","settings":{"layout":"mindmap","lineStyle":"curved","theme":"mint","font":"inter","background":"dots"},"root":{"id":"root","text":"Old Ideas","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Old Ideas.ymind.json"), []byte(v1Raw), 0o600); err != nil {
		t.Fatalf("write legacy v1 map: %v", err)
	}
	legacyLoaded, err := svc.ReadMap(v.ID, "Old Ideas.ymind.json")
	if err != nil {
		t.Fatalf("ReadMap legacy v1: %v", err)
	}
	if legacyLoaded.Map.Version != model.CurrentSchemaVersion {
		t.Fatalf("expected migrated version %d, got %d", model.CurrentSchemaVersion, legacyLoaded.Map.Version)
	}
	if legacyLoaded.MigratedFromVersion != 1 || !legacyLoaded.IsLegacyExtension {
		t.Fatalf("expected MigratedFromVersion=1 & IsLegacyExtension=true, got %+v", legacyLoaded)
	}
	if legacyLoaded.Compatibility == nil || legacyLoaded.Compatibility.Status != "migrated" {
		t.Fatalf("expected compatibility status migrated, got %+v", legacyLoaded.Compatibility)
	}

	// 3. Map saved by a newer appVersion (same schema) triggers newer-app-version guard and blocks SaveMap.
	newerAppRaw := `{"version":2,"appVersion":"0.5.0","id":"newer_app","title":"Future App","root":{"id":"root","text":"Future App","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Future App.ymind"), []byte(newerAppRaw), 0o600); err != nil {
		t.Fatalf("write newer app map: %v", err)
	}
	newerAppLoaded, err := svc.ReadMap(v.ID, "Future App.ymind")
	if err != nil {
		t.Fatalf("ReadMap newer app: %v", err)
	}
	if newerAppLoaded.Compatibility == nil || newerAppLoaded.Compatibility.Status != "newer-app-version" {
		t.Fatalf("expected newer-app-version compatibility, got %+v", newerAppLoaded.Compatibility)
	}
	if _, err := svc.SaveMap(v.ID, "Future App.ymind", newerAppLoaded.Map); err == nil {
		t.Fatalf("SaveMap must refuse to overwrite a map created by a newer YourMind version")
	}

	// 4. Map with higher schema version triggers update-required and blocks SaveMap & DuplicateMap.
	futureSchemaRaw := `{"version":99,"appVersion":"2.0.0","id":"future_schema","title":"Future Schema","root":{"id":"root","text":"Future Schema","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Future Schema.ymind"), []byte(futureSchemaRaw), 0o600); err != nil {
		t.Fatalf("write future schema map: %v", err)
	}
	futureLoaded, err := svc.ReadMap(v.ID, "Future Schema.ymind")
	if err != nil {
		t.Fatalf("ReadMap future schema: %v", err)
	}
	if futureLoaded.Compatibility == nil || futureLoaded.Compatibility.Status != "update-required" {
		t.Fatalf("expected update-required compatibility, got %+v", futureLoaded.Compatibility)
	}
	if futureLoaded.Map.Version != 99 {
		t.Fatalf("expected preserved schema version 99, got %d", futureLoaded.Map.Version)
	}
	if _, err := svc.SaveMap(v.ID, "Future Schema.ymind", futureLoaded.Map); err == nil {
		t.Fatalf("SaveMap must refuse to overwrite future schema file")
	}
	if _, err := svc.DuplicateMap(v.ID, "Future Schema.ymind"); err == nil {
		t.Fatalf("DuplicateMap must refuse to downgrade future schema file")
	}
}

func TestMigrateVaultMapsConvertsLegacyAndUpgradesSchemas(t *testing.T) {
	svc := newTestService(t)
	svc.SetAppVersionProvider(func() string { return "0.3.0" })

	vaultDir := filepath.Join(t.TempDir(), "MigrateVault")
	v, err := svc.AddVault(vaultDir, "MigrateVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	if err := os.MkdirAll(filepath.Join(vaultDir, "Sub"), 0o755); err != nil {
		t.Fatalf("mkdir Sub: %v", err)
	}

	// Legacy .ymind.json v1 file -> should become Sub/Alpha.ymind at schema v2.
	v1Doc := `{"version":1,"id":"m1","title":"Alpha","root":{"id":"root","text":"Alpha","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Sub", "Alpha.ymind.json"), []byte(v1Doc), 0o600); err != nil {
		t.Fatalf("write Alpha.ymind.json: %v", err)
	}
	// Existing .ymind file at schema v1 -> should upgrade schema in place.
	if err := os.WriteFile(filepath.Join(vaultDir, "Beta.ymind"), []byte(v1Doc), 0o600); err != nil {
		t.Fatalf("write Beta.ymind: %v", err)
	}
	// Conflicting pair: Conflict.ymind.json AND Conflict.ymind -> legacy file must be skipped safely!
	if err := os.WriteFile(filepath.Join(vaultDir, "Conflict.ymind.json"), []byte(v1Doc), 0o600); err != nil {
		t.Fatalf("write Conflict.ymind.json: %v", err)
	}
	v2Doc := `{"version":2,"appVersion":"0.3.0","id":"m_cur","title":"Conflict","root":{"id":"root","text":"Conflict","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Conflict.ymind"), []byte(v2Doc), 0o600); err != nil {
		t.Fatalf("write Conflict.ymind: %v", err)
	}
	// Newer-version file -> must be skipped safely!
	newerDoc := `{"version":5,"appVersion":"1.2.0","id":"m_new","title":"Newer","root":{"id":"root","text":"Newer","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultDir, "Newer.ymind.json"), []byte(newerDoc), 0o600); err != nil {
		t.Fatalf("write Newer.ymind.json: %v", err)
	}

	// Open legacy map first so LastMapByVault points to Sub/Alpha.ymind.json.
	if _, err := svc.ReadMap(v.ID, "Sub/Alpha.ymind.json"); err != nil {
		t.Fatalf("ReadMap Alpha: %v", err)
	}

	res, err := svc.MigrateVaultMaps(v.ID)
	if err != nil {
		t.Fatalf("MigrateVaultMaps: %v", err)
	}
	if res.RenamedCount != 1 {
		t.Fatalf("RenamedCount = %d, want 1 (%+v)", res.RenamedCount, res)
	}
	if res.MigratedCount != 2 {
		t.Fatalf("MigratedCount = %d, want 2 (%+v)", res.MigratedCount, res)
	}
	if res.SkippedCount != 2 {
		t.Fatalf("SkippedCount = %d, want 2 (conflict + newer) (%+v)", res.SkippedCount, res)
	}

	// Sub/Alpha.ymind should exist with version 2 and appVersion 0.3.0; old file removed.
	if _, err := os.Stat(filepath.Join(vaultDir, "Sub", "Alpha.ymind.json")); !os.IsNotExist(err) {
		t.Fatalf("expected old Sub/Alpha.ymind.json to be removed")
	}
	rawAlpha, err := os.ReadFile(filepath.Join(vaultDir, "Sub", "Alpha.ymind"))
	if err != nil {
		t.Fatalf("read migrated Alpha.ymind: %v", err)
	}
	var alphaDoc model.MindMap
	if err := json.Unmarshal(rawAlpha, &alphaDoc); err != nil {
		t.Fatalf("unmarshal Alpha.ymind: %v", err)
	}
	if alphaDoc.Version != model.CurrentSchemaVersion || alphaDoc.AppVersion != "0.3.0" {
		t.Fatalf("unexpected migrated Alpha.ymind: version=%d appVersion=%q", alphaDoc.Version, alphaDoc.AppVersion)
	}

	// LastMapByVault should be remapped to Sub/Alpha.ymind!
	if got := svc.GetState().LastMapPath; got != "Sub/Alpha.ymind" {
		t.Fatalf("LastMapPath = %q, want Sub/Alpha.ymind", got)
	}

	// InspectDirectoryMaps should now report 3 .ymind, 2 legacy .ymind.json (Conflict + Newer).
	stats, err := InspectDirectoryMaps(vaultDir)
	if err != nil {
		t.Fatalf("InspectDirectoryMaps: %v", err)
	}
	if stats.MapCount != 3 || stats.LegacyMapCount != 2 {
		t.Fatalf("unexpected stats after migration: %+v", stats)
	}
}
