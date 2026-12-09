package vault

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
)

func newTestService(t *testing.T) *Service {
	t.Helper()
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return NewService(store, "web")
}

func TestVaultLifecycleAndFolderSaving(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "PersonalVault")

	// Register and create new vault with sample maps seeded.
	v, err := svc.AddVault(vaultDir, "Personal", true, true)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}
	if v.Name != "Personal" || !v.Exists {
		t.Fatalf("unexpected vault info: %+v", v)
	}

	tree, err := svc.ListTree(v.ID)
	if err != nil {
		t.Fatalf("ListTree: %v", err)
	}
	if len(tree) != 2 {
		t.Fatalf("expected 2 seeded folders, got %d (%+v)", len(tree), tree)
	}

	// Create nested folder.
	folderRel, err := svc.CreateFolder(v.ID, "Projects", "Q4 Strategy")
	if err != nil {
		t.Fatalf("CreateFolder: %v", err)
	}
	if folderRel != "Projects/Q4 Strategy" {
		t.Fatalf("unexpected folder path: %q", folderRel)
	}

	// Create map inside nested folder.
	created, err := svc.CreateMap(v.ID, folderRel, "Launch Plan", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	wantRel := "Projects/Q4 Strategy/Launch Plan.ymind.json"
	if created.Path != wantRel {
		t.Fatalf("got path %q, want %q", created.Path, wantRel)
	}
	if _, err := os.Stat(filepath.Join(vaultDir, filepath.FromSlash(wantRel))); err != nil {
		t.Fatalf("expected file on disk: %v", err)
	}

	// Update map nodes and layout, then save and reload.
	created.Map.Settings.Layout = "org-down"
	created.Map.Root.Children = []*model.Node{
		{ID: "n1", Text: "Alpha"},
		{ID: "n2", Text: "Beta"},
	}
	if _, err := svc.SaveMap(v.ID, created.Path, created.Map); err != nil {
		t.Fatalf("SaveMap: %v", err)
	}
	reloaded, err := svc.ReadMap(v.ID, created.Path)
	if err != nil {
		t.Fatalf("ReadMap: %v", err)
	}
	if reloaded.Map.Settings.Layout != "org-down" || len(reloaded.Map.Root.Children) != 2 {
		t.Fatalf("unexpected reloaded map: %+v", reloaded.Map)
	}

	// Rename map within its folder.
	renamedPath, err := svc.RenameEntry(v.ID, created.Path, "Q4 Launch")
	if err != nil {
		t.Fatalf("RenameEntry: %v", err)
	}
	if renamedPath != "Projects/Q4 Strategy/Q4 Launch.ymind.json" {
		t.Fatalf("unexpected renamed path: %q", renamedPath)
	}

	// Move map to another folder.
	movedPath, err := svc.MoveEntry(v.ID, renamedPath, "Getting Started")
	if err != nil {
		t.Fatalf("MoveEntry: %v", err)
	}
	if movedPath != "Getting Started/Q4 Launch.ymind.json" {
		t.Fatalf("unexpected moved path: %q", movedPath)
	}

	// Duplicate map inside destination folder.
	dup, err := svc.DuplicateMap(v.ID, movedPath)
	if err != nil {
		t.Fatalf("DuplicateMap: %v", err)
	}
	if dup.Path != "Getting Started/Q4 Launch (Copy).ymind.json" {
		t.Fatalf("unexpected duplicate path: %q", dup.Path)
	}

	// Delete duplicate.
	if err := svc.DeleteEntry(v.ID, dup.Path); err != nil {
		t.Fatalf("DeleteEntry: %v", err)
	}
	if _, err := svc.ReadMap(v.ID, dup.Path); err == nil {
		t.Fatalf("expected error reading deleted map")
	}

	// Remove vault does NOT delete files on disk.
	state, err := svc.RemoveVault(v.ID)
	if err != nil {
		t.Fatalf("RemoveVault: %v", err)
	}
	if len(state.Vaults) != 0 {
		t.Fatalf("expected 0 vaults after remove, got %d", len(state.Vaults))
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "Getting Started", "Q4 Launch.ymind.json")); err != nil {
		t.Fatalf("files on disk should remain intact after RemoveVault: %v", err)
	}
}

func TestPathTraversalProtection(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "SafeVault")
	v, err := svc.AddVault(vaultDir, "Safe", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Attempt to move a folder into itself.
	if _, err := svc.CreateFolder(v.ID, "", "Work"); err != nil {
		t.Fatalf("CreateFolder: %v", err)
	}
	if _, err := svc.MoveEntry(v.ID, "Work", "Work"); err == nil {
		t.Fatalf("expected error moving folder into itself")
	}

	// Attempt to read outside vault via traversal; normaliseRelPath clamps inside vault root.
	outsideFile := filepath.Join(filepath.Dir(vaultDir), "secret.ymind.json")
	if err := os.WriteFile(outsideFile, []byte(`{"title":"secret"}`), 0o644); err != nil {
		t.Fatalf("write outside file: %v", err)
	}
	if _, err := svc.ReadMap(v.ID, "../secret.ymind.json"); err == nil {
		t.Fatalf("expected traversal path not to read outside vault")
	}
}
