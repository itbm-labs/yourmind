package vault

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
)

func newTestService(t *testing.T) *Service {
	t.Helper()
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return NewService(store)
}

func TestVaultLifecycleAndFolderSaving(t *testing.T) {
	svc := newTestService(t)
	if st := svc.GetState(); st.RuntimeMode != "desktop" {
		t.Fatalf("expected RuntimeMode desktop, got %q", st.RuntimeMode)
	}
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
	wantRel := "Projects/Q4 Strategy/Launch Plan.ymind"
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
	if renamedPath != "Projects/Q4 Strategy/Q4 Launch.ymind" {
		t.Fatalf("unexpected renamed path: %q", renamedPath)
	}

	// Move map to another folder.
	movedPath, err := svc.MoveEntry(v.ID, renamedPath, "Getting Started")
	if err != nil {
		t.Fatalf("MoveEntry: %v", err)
	}
	if movedPath != "Getting Started/Q4 Launch.ymind" {
		t.Fatalf("unexpected moved path: %q", movedPath)
	}

	// Duplicate map inside destination folder.
	dup, err := svc.DuplicateMap(v.ID, movedPath)
	if err != nil {
		t.Fatalf("DuplicateMap: %v", err)
	}
	if dup.Path != "Getting Started/Q4 Launch (Copy).ymind" {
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
	if _, err := os.Stat(filepath.Join(vaultDir, "Getting Started", "Q4 Launch.ymind")); err != nil {
		t.Fatalf("files on disk should remain intact after RemoveVault: %v", err)
	}
}

func TestPathTraversalAndDotSegmentRejection(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "SafeVault")
	v, err := svc.AddVault(vaultDir, "Safe", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Even when a file with the same base name exists INSIDE the vault, "../secret.ymind.json"
	// must be explicitly rejected rather than silently clamped to "secret.ymind.json".
	if _, err := svc.CreateMap(v.ID, "", "secret", nil); err != nil {
		t.Fatalf("CreateMap secret: %v", err)
	}
	outsideFile := filepath.Join(filepath.Dir(vaultDir), "secret.ymind.json")
	if err := os.WriteFile(outsideFile, []byte(`{"title":"outside"}`), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	// Also place hidden dot-folders/files inside the vault.
	for _, hidden := range []string{".git/config.ymind.json", ".obsidian/app.ymind.json", ".env.ymind.json", "Work/.hidden/a.ymind.json"} {
		full := filepath.Join(vaultDir, filepath.FromSlash(hidden))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir hidden: %v", err)
		}
		if err := os.WriteFile(full, []byte(`{"title":"hidden"}`), 0o600); err != nil {
			t.Fatalf("write hidden: %v", err)
		}
	}

	badPaths := []string{
		"../secret.ymind.json",
		`..\secret.ymind.json`,
		"Work/../secret.ymind.json",
		"Work/sub/..",
		"..",
		".",
		"./secret.ymind.json",
		"/secret.ymind.json",
		`\secret.ymind.json`,
		"secret\x00.ymind.json",
		"Work//secret.ymind.json",
		".git/config.ymind.json",
		".obsidian/app.ymind.json",
		".env.ymind.json",
		"Work/.hidden/a.ymind.json",
	}

	sampleDoc := model.MindMap{Title: "T", Root: &model.Node{ID: "root", Text: "T"}}
	for _, p := range badPaths {
		if _, err := svc.ReadMap(v.ID, p); err == nil {
			t.Errorf("ReadMap(%q) should have been rejected", p)
		}
		if _, err := svc.SaveMap(v.ID, p, sampleDoc); err == nil {
			t.Errorf("SaveMap(%q) should have been rejected", p)
		}
		if _, err := svc.CreateFolder(v.ID, p, "sub"); err == nil {
			t.Errorf("CreateFolder(parent=%q) should have been rejected", p)
		}
		if _, err := svc.CreateMap(v.ID, p, "Map", nil); err == nil {
			t.Errorf("CreateMap(folder=%q) should have been rejected", p)
		}
		if _, err := svc.RenameEntry(v.ID, p, "NewName"); err == nil {
			t.Errorf("RenameEntry(%q) should have been rejected", p)
		}
		if _, err := svc.MoveEntry(v.ID, p, ""); err == nil {
			t.Errorf("MoveEntry(src=%q) should have been rejected", p)
		}
		if err := svc.DeleteEntry(v.ID, p); err == nil {
			t.Errorf("DeleteEntry(%q) should have been rejected", p)
		}
	}

	// Ensure legitimate in-vault secret.ymind survived all rejected DeleteEntry calls.
	if _, err := svc.ReadMap(v.ID, "secret.ymind"); err != nil {
		t.Fatalf("in-vault secret.ymind should still exist: %v", err)
	}
}

func TestSymlinkContainmentAllOperations(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks may require elevated privileges on Windows")
	}
	svc := newTestService(t)
	base := t.TempDir()
	vaultDir := filepath.Join(base, "Vault")
	outsideDir := filepath.Join(base, "Outside")
	if err := os.MkdirAll(outsideDir, 0o755); err != nil {
		t.Fatalf("mkdir outside: %v", err)
	}

	outsideMap := filepath.Join(outsideDir, "secret.ymind.json")
	outsidePayload := []byte(`{"version":1,"title":"Secret","root":{"id":"root","text":"Secret"}}`)
	if err := os.WriteFile(outsideMap, outsidePayload, 0o600); err != nil {
		t.Fatalf("write outside map: %v", err)
	}

	v, err := svc.AddVault(vaultDir, "Vault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Create normal folder & map inside vault.
	if _, err := svc.CreateFolder(v.ID, "", "Inside"); err != nil {
		t.Fatalf("CreateFolder Inside: %v", err)
	}
	insideMap, err := svc.CreateMap(v.ID, "", "Local", nil)
	if err != nil {
		t.Fatalf("CreateMap Local: %v", err)
	}

	// Create symlinks inside vault:
	// 1. Directory symlink pointing outside
	if err := os.Symlink(outsideDir, filepath.Join(vaultDir, "escape_dir")); err != nil {
		t.Fatalf("symlink escape_dir: %v", err)
	}
	// 2. Directory symlink masquerading as a .ymind.json file (tests scanDir)
	if err := os.Symlink(outsideDir, filepath.Join(vaultDir, "evil_dir.ymind.json")); err != nil {
		t.Fatalf("symlink evil_dir.ymind.json: %v", err)
	}
	// 3. File symlink pointing to outside map
	if err := os.Symlink(outsideMap, filepath.Join(vaultDir, "escape_file.ymind.json")); err != nil {
		t.Fatalf("symlink escape_file.ymind.json: %v", err)
	}
	// 4. Dangling symlink pointing outside
	danglingTarget := filepath.Join(outsideDir, "dangling_target.ymind.json")
	if err := os.Symlink(danglingTarget, filepath.Join(vaultDir, "dangling.ymind.json")); err != nil {
		t.Fatalf("symlink dangling: %v", err)
	}
	// 5. Intra-vault symlink pointing to hidden .git folder
	gitDir := filepath.Join(vaultDir, ".git")
	if err := os.MkdirAll(gitDir, 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}
	if err := os.WriteFile(filepath.Join(gitDir, "hidden.ymind.json"), outsidePayload, 0o600); err != nil {
		t.Fatalf("write .git/hidden: %v", err)
	}
	if err := os.Symlink(".git", filepath.Join(vaultDir, "sneaky_git")); err != nil {
		t.Fatalf("symlink sneaky_git: %v", err)
	}

	// ListTree must NOT list any of the symlinks.
	tree, err := svc.ListTree(v.ID)
	if err != nil {
		t.Fatalf("ListTree: %v", err)
	}
	for _, entry := range tree {
		switch entry.FileName {
		case "escape_dir", "evil_dir.ymind.json", "escape_file.ymind.json", "dangling.ymind.json", "sneaky_git":
			t.Fatalf("ListTree must skip symlink entry %q", entry.FileName)
		}
	}

	doc := model.MindMap{Title: "Pwned", Root: &model.Node{ID: "root", Text: "Pwned"}}

	// ReadMap via symlinks must fail.
	for _, p := range []string{"escape_dir/secret.ymind.json", "escape_file.ymind.json", "evil_dir.ymind.json", "sneaky_git/hidden.ymind.json"} {
		if _, err := svc.ReadMap(v.ID, p); err == nil {
			t.Errorf("ReadMap(%q) should reject symlink escape", p)
		}
	}

	// SaveMap via symlinks must fail and must NOT touch outside files.
	for _, p := range []string{"escape_dir/secret.ymind.json", "escape_dir/new.ymind.json", "escape_file.ymind.json", "dangling.ymind.json", "sneaky_git/hidden.ymind.json"} {
		if _, err := svc.SaveMap(v.ID, p, doc); err == nil {
			t.Errorf("SaveMap(%q) should reject symlink escape", p)
		}
	}
	if _, err := os.Stat(danglingTarget); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("dangling symlink target should NOT have been created")
	}
	if got, err := os.ReadFile(outsideMap); err != nil || string(got) != string(outsidePayload) {
		t.Fatalf("outsideMap was modified via SaveMap symlink escape!")
	}

	// CreateMap inside symlinked dir must fail.
	if _, err := svc.CreateMap(v.ID, "escape_dir", "Injected", nil); err == nil {
		t.Errorf("CreateMap inside escape_dir should fail")
	}
	if _, err := svc.CreateMap(v.ID, "sneaky_git", "Injected", nil); err == nil {
		t.Errorf("CreateMap inside sneaky_git should fail")
	}

	// CreateFolder inside symlinked dir must fail.
	if _, err := svc.CreateFolder(v.ID, "escape_dir", "Sub"); err == nil {
		t.Errorf("CreateFolder inside escape_dir should fail")
	}

	// RenameEntry on symlinks or inside symlinked dir must fail.
	for _, p := range []string{"escape_dir/secret.ymind.json", "escape_file.ymind.json", "escape_dir"} {
		if _, err := svc.RenameEntry(v.ID, p, "Renamed"); err == nil {
			t.Errorf("RenameEntry(%q) should fail on symlink", p)
		}
	}

	// MoveEntry to/from symlinks must fail.
	if _, err := svc.MoveEntry(v.ID, insideMap.Path, "escape_dir"); err == nil {
		t.Errorf("MoveEntry into escape_dir should fail")
	}
	if _, err := svc.MoveEntry(v.ID, "escape_dir/secret.ymind.json", "Inside"); err == nil {
		t.Errorf("MoveEntry from escape_dir should fail")
	}
	if _, err := svc.MoveEntry(v.ID, "escape_file.ymind.json", "Inside"); err == nil {
		t.Errorf("MoveEntry of symlink file should fail")
	}

	// DeleteEntry on symlinks or inside symlinked dir must fail and leave outside files intact.
	for _, p := range []string{"escape_dir/secret.ymind.json", "escape_file.ymind.json", "escape_dir"} {
		if err := svc.DeleteEntry(v.ID, p); err == nil {
			t.Errorf("DeleteEntry(%q) should fail on symlink", p)
		}
	}
	if _, err := os.Stat(outsideMap); err != nil {
		t.Fatalf("outsideMap must still exist after DeleteEntry attempts: %v", err)
	}
}

func TestReadMapValidationAndSizeCap(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "ReadVault")
	v, err := svc.AddVault(vaultDir, "ReadVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Plain non-map file must be rejected by ReadMap.
	if err := os.WriteFile(filepath.Join(vaultDir, "notes.txt"), []byte("hello"), 0o600); err != nil {
		t.Fatalf("write notes.txt: %v", err)
	}
	if _, err := svc.ReadMap(v.ID, "notes.txt"); err == nil {
		t.Fatalf("ReadMap should reject non-.ymind.json file")
	}

	// Empty path must be rejected.
	if _, err := svc.ReadMap(v.ID, ""); err == nil {
		t.Fatalf("ReadMap should reject empty relPath")
	}

	// Directory ending in .ymind.json must be rejected.
	if err := os.Mkdir(filepath.Join(vaultDir, "dir.ymind.json"), 0o755); err != nil {
		t.Fatalf("mkdir dir.ymind.json: %v", err)
	}
	if _, err := svc.ReadMap(v.ID, "dir.ymind.json"); err == nil {
		t.Fatalf("ReadMap should reject directory")
	}

	// Oversized file (> 10 MiB) must be rejected.
	bigPath := filepath.Join(vaultDir, "huge.ymind.json")
	f, err := os.Create(bigPath)
	if err != nil {
		t.Fatalf("create huge file: %v", err)
	}
	if err := f.Truncate(maxMapFileBytes + 1); err != nil {
		_ = f.Close()
		t.Fatalf("truncate huge file: %v", err)
	}
	_ = f.Close()

	if _, err := svc.ReadMap(v.ID, "huge.ymind.json"); err == nil {
		t.Fatalf("ReadMap should reject files exceeding 10 MiB")
	}
}

func TestMindMapValidationNormalisationAndColours(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "ValVault")
	v, err := svc.AddVault(vaultDir, "ValVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// 1. CreateMap fills missing Settings individually without clobbering existing fields,
	// strips nil children recursively, repairs empty/duplicate node IDs, and strips invalid hex colours.
	initial := &model.MindMap{
		Title: "Custom Settings Map",
		Settings: model.MapSettings{
			// Layout intentionally empty to verify Theme/Font/Background are NOT clobbered.
			Theme:         "ocean",
			Font:          "serif",
			Background:    "grid",
			LineStyle:     "bogus-style",
			CustomPalette: []string{"#abc", "#10b981", "#ABCDEF", "red", "#12345", "#12345678", "javascript:alert(1)", " #fff "},
		},
		Root: &model.Node{
			ID:    "",
			Text:  "Root",
			Color: "url(http://evil)",
			Side:  "sideways",
			Shape: "triangle",
			Children: []*model.Node{
				nil,
				{
					ID:    "dup",
					Text:  "Child 1",
					Color: "#1a2B3c",
					Side:  "left",
					Shape: "pill",
					Children: []*model.Node{
						nil,
						{ID: "dup", Text: "Grandchild dup", Color: "#fff"},
						{ID: "", Text: "Grandchild empty", Color: "#1234"},
						nil,
					},
				},
				nil,
			},
		},
	}

	created, err := svc.CreateMap(v.ID, "", "Custom Settings Map", initial)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}

	// Settings preserved & normalised individually.
	st := created.Map.Settings
	if st.Layout != "mindmap" || st.LineStyle != "curved" || st.Theme != "ocean" || st.Font != "serif" || st.Background != "grid" {
		t.Fatalf("unexpected normalised settings: %+v", st)
	}
	wantPalette := []string{"#abc", "#10b981", "#ABCDEF"}
	if len(st.CustomPalette) != len(wantPalette) {
		t.Fatalf("CustomPalette = %v, want %v", st.CustomPalette, wantPalette)
	}
	for i := range wantPalette {
		if st.CustomPalette[i] != wantPalette[i] {
			t.Fatalf("CustomPalette[%d] = %q, want %q", i, st.CustomPalette[i], wantPalette[i])
		}
	}

	// Root & children normalised: nil stripped, colours sanitised, enums normalised, IDs unique & non-empty.
	root := created.Map.Root
	if root == nil || root.ID != "root" || root.Color != "" || root.Side != "" || root.Shape != "" {
		t.Fatalf("unexpected normalised root: %+v", root)
	}
	if len(root.Children) != 1 {
		t.Fatalf("expected 1 non-nil child under root, got %d", len(root.Children))
	}
	c1 := root.Children[0]
	if c1.ID != "dup" || c1.Color != "#1a2B3c" || c1.Side != "left" || c1.Shape != "pill" {
		t.Fatalf("unexpected child 1: %+v", c1)
	}
	if len(c1.Children) != 2 {
		t.Fatalf("expected 2 non-nil grandchildren, got %d", len(c1.Children))
	}
	gc1, gc2 := c1.Children[0], c1.Children[1]
	if gc1.ID == "" || gc1.ID == c1.ID || gc1.Color != "#fff" {
		t.Fatalf("expected unique non-empty ID and valid #fff on gc1: %+v", gc1)
	}
	if gc2.ID == "" || gc2.ID == gc1.ID || gc2.ID == c1.ID || gc2.Color != "" {
		t.Fatalf("expected unique non-empty ID and stripped invalid colour on gc2: %+v", gc2)
	}

	// 2. ReadMap normalises raw JSON with root:null, nil children, partial settings, and invalid colours.
	rawMapPath := filepath.Join(vaultDir, "raw.ymind.json")
	rawJSON := `{
		"title": "Raw Disk Map",
		"settings": {"theme": "grape", "customPalette": ["#123", "not-a-color"]},
		"root": {"id": "", "text": "R", "color": "expression(1)", "children": [null, {"id": "a", "text": "A", "color": "#00ff00"}, null]}
	}`
	if err := os.WriteFile(rawMapPath, []byte(rawJSON), 0o600); err != nil {
		t.Fatalf("write raw.ymind.json: %v", err)
	}
	loaded, err := svc.ReadMap(v.ID, "raw.ymind.json")
	if err != nil {
		t.Fatalf("ReadMap raw: %v", err)
	}
	if loaded.Map.Settings.Theme != "grape" || loaded.Map.Settings.Layout != "mindmap" {
		t.Fatalf("ReadMap clobbered settings: %+v", loaded.Map.Settings)
	}
	if len(loaded.Map.Settings.CustomPalette) != 1 || loaded.Map.Settings.CustomPalette[0] != "#123" {
		t.Fatalf("ReadMap palette not sanitised: %v", loaded.Map.Settings.CustomPalette)
	}
	if loaded.Map.Root.Color != "" || len(loaded.Map.Root.Children) != 1 || loaded.Map.Root.Children[0].Color != "#00ff00" {
		t.Fatalf("ReadMap node tree not sanitised: %+v", loaded.Map.Root)
	}

	// ReadMap with null root normalises a default root node.
	nullRootPath := filepath.Join(vaultDir, "nullroot.ymind.json")
	if err := os.WriteFile(nullRootPath, []byte(`{"title":"NoRoot"}`), 0o600); err != nil {
		t.Fatalf("write nullroot: %v", err)
	}
	nullLoaded, err := svc.ReadMap(v.ID, "nullroot.ymind.json")
	if err != nil {
		t.Fatalf("ReadMap nullroot: %v", err)
	}
	if nullLoaded.Map.Root == nil || nullLoaded.Map.Root.ID != "root" {
		t.Fatalf("expected normalised root node, got %+v", nullLoaded.Map.Root)
	}

	// 3. SaveMap rejects Root == nil.
	if _, err := svc.SaveMap(v.ID, created.Path, model.MindMap{Title: "Bad", Root: nil}); err == nil {
		t.Fatalf("SaveMap should reject Root == nil")
	}

	// 4. Max depth cap (256 allowed, 257 rejected).
	buildChain := func(depth int) *model.Node {
		root := &model.Node{ID: "n0", Text: "0"}
		cur := root
		for i := 1; i <= depth; i++ {
			child := &model.Node{ID: fmt.Sprintf("n%d", i), Text: "x"}
			cur.Children = []*model.Node{child}
			cur = child
		}
		return root
	}
	if _, err := svc.SaveMap(v.ID, created.Path, model.MindMap{Title: "DeepOK", Root: buildChain(maxTreeDepth)}); err != nil {
		t.Fatalf("SaveMap at exact max depth %d should succeed: %v", maxTreeDepth, err)
	}
	if _, err := svc.SaveMap(v.ID, created.Path, model.MindMap{Title: "TooDeep", Root: buildChain(maxTreeDepth + 1)}); err == nil {
		t.Fatalf("SaveMap exceeding max depth %d should fail", maxTreeDepth)
	}

	// 5. Max node count cap (25,001 rejected).
	manyChildren := make([]*model.Node, maxNodeCount)
	for i := range manyChildren {
		manyChildren[i] = &model.Node{ID: fmt.Sprintf("c%d", i), Text: "n"}
	}
	tooMany := model.MindMap{
		Title: "TooMany",
		Root:  &model.Node{ID: "root", Text: "Root", Children: manyChildren}, // root + 25,000 children = 25,001 nodes
	}
	if _, err := svc.SaveMap(v.ID, created.Path, tooMany); err == nil {
		t.Fatalf("SaveMap exceeding max node count %d should fail", maxNodeCount)
	}
}

func TestScanDirDepthAndEntryCaps(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "CapVault")
	v, err := svc.AddVault(vaultDir, "CapVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Create 70 nested directories (> maxScanDepth = 64).
	cur := vaultDir
	for i := 0; i < 70; i++ {
		cur = filepath.Join(cur, fmt.Sprintf("d%02d", i))
		if err := os.Mkdir(cur, 0o755); err != nil {
			t.Fatalf("mkdir depth %d: %v", i, err)
		}
	}
	// Put a map inside depth 70 (beyond cap).
	if err := os.WriteFile(filepath.Join(cur, "deep.ymind.json"), []byte(`{"title":"deep"}`), 0o600); err != nil {
		t.Fatalf("write deep map: %v", err)
	}

	// Also add a .TMP file (uppercase) that must be hidden.
	if err := os.WriteFile(filepath.Join(vaultDir, "scratch.TMP"), []byte("x"), 0o600); err != nil {
		t.Fatalf("write scratch.TMP: %v", err)
	}

	tree, err := svc.ListTree(v.ID)
	if err != nil {
		t.Fatalf("ListTree: %v", err)
	}
	var maxSeenDepth func(entries []model.TreeEntry, depth int) int
	maxSeenDepth = func(entries []model.TreeEntry, depth int) int {
		best := depth
		for _, e := range entries {
			if e.FileName == "scratch.TMP" {
				t.Errorf(".TMP file should be hidden")
			}
			if len(e.Children) > 0 {
				if d := maxSeenDepth(e.Children, depth+1); d > best {
					best = d
				}
			}
		}
		return best
	}
	if got := maxSeenDepth(tree, 1); got > maxScanDepth {
		t.Fatalf("scanDir exceeded maxScanDepth: got %d, cap %d", got, maxScanDepth)
	}

	// Verify entry cap using scanDirInRoot with a small cap.
	flatDir := t.TempDir()
	for i := 0; i < 25; i++ {
		name := fmt.Sprintf("m%02d.ymind.json", i)
		if err := os.WriteFile(filepath.Join(flatDir, name), []byte(`{}`), 0o600); err != nil {
			t.Fatalf("write flat map: %v", err)
		}
	}
	r, err := os.OpenRoot(flatDir)
	if err != nil {
		t.Fatalf("OpenRoot: %v", err)
	}
	defer func() { _ = r.Close() }()
	total := 0
	entries, err := scanDirInRoot(r, "", 0, &total, maxScanDepth, 10)
	if err != nil {
		t.Fatalf("scanDirInRoot: %v", err)
	}
	if len(entries) != 10 || total != 10 {
		t.Fatalf("expected entry cap 10, got len=%d total=%d", len(entries), total)
	}
}

func TestRenameEntryEdgeCases(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "RenameVault")
	v, err := svc.AddVault(vaultDir, "RenameVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Reject vault root rename.
	if _, err := svc.RenameEntry(v.ID, "", "NewRoot"); err == nil {
		t.Fatalf("expected error renaming vault root")
	}

	// Reject renaming non-map regular file.
	otherFile := filepath.Join(vaultDir, "notes.md")
	if err := os.WriteFile(otherFile, []byte("# notes"), 0o600); err != nil {
		t.Fatalf("write notes.md: %v", err)
	}
	if _, err := svc.RenameEntry(v.ID, "notes.md", "renamed"); err == nil {
		t.Fatalf("expected error renaming non-map file")
	}

	// Create a map and test case-only rename + title update.
	created, err := svc.CreateMap(v.ID, "", "notes", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	renamed, err := svc.RenameEntry(v.ID, created.Path, "Notes")
	if err != nil {
		t.Fatalf("case-only RenameEntry: %v", err)
	}
	if renamed != "Notes.ymind" {
		t.Fatalf("renamed = %q, want Notes.ymind", renamed)
	}
	reloaded, err := svc.ReadMap(v.ID, renamed)
	if err != nil {
		t.Fatalf("ReadMap after case-only rename: %v", err)
	}
	if reloaded.Map.Title != "Notes" {
		t.Fatalf("doc.Title = %q, want %q", reloaded.Map.Title, "Notes")
	}

	// Case-insensitive .YMIND.JSON legacy suffix stripping in RenameEntry & DuplicateMap.
	upperRenamed, err := svc.RenameEntry(v.ID, renamed, "Strategy.YMIND.JSON")
	if err != nil {
		t.Fatalf("RenameEntry uppercase suffix: %v", err)
	}
	if upperRenamed != "Strategy.YMIND.JSON" {
		t.Fatalf("upperRenamed = %q, want Strategy.YMIND.JSON", upperRenamed)
	}
	upperLoaded, err := svc.ReadMap(v.ID, upperRenamed)
	if err != nil {
		t.Fatalf("ReadMap uppercase suffix: %v", err)
	}
	if upperLoaded.Map.Title != "Strategy" {
		t.Fatalf("doc.Title = %q, want Strategy (case-insensitive suffix strip)", upperLoaded.Map.Title)
	}

	// Blank out Title on disk and verify DuplicateMap strips .YMIND.JSON case-insensitively.
	blankTitleJSON := `{"version":1,"id":"m1","title":"","root":{"id":"root","text":"R"}}`
	if err := os.WriteFile(filepath.Join(vaultDir, upperRenamed), []byte(blankTitleJSON), 0o600); err != nil {
		t.Fatalf("overwrite blank title: %v", err)
	}
	dup, err := svc.DuplicateMap(v.ID, upperRenamed)
	if err != nil {
		t.Fatalf("DuplicateMap uppercase suffix: %v", err)
	}
	if dup.Map.Title != "Strategy (Copy)" {
		t.Fatalf("DuplicateMap Title = %q, want %q", dup.Map.Title, "Strategy (Copy)")
	}

	// Reject empty/reserved stems with .ymind or .ymind.json suffix.
	if _, err := svc.RenameEntry(v.ID, upperRenamed, ".ymind"); err == nil {
		t.Fatalf("expected error for '.ymind' rename")
	}
	if _, err := svc.RenameEntry(v.ID, upperRenamed, ".ymind.json"); err == nil {
		t.Fatalf("expected error for '.ymind.json' rename")
	}
	if _, err := svc.RenameEntry(v.ID, upperRenamed, "CON.ymind.json"); err == nil {
		t.Fatalf("expected error for 'CON.ymind.json' rename")
	}

	// Test os.SameFile case-only rename path on POSIX via hard link simulation,
	// and verify an unrelated hard link (different name) is still rejected as conflict.
	if runtime.GOOS != "windows" {
		src, err := svc.CreateMap(v.ID, "", "alpha", nil)
		if err != nil {
			t.Fatalf("CreateMap alpha: %v", err)
		}
		srcAbs := filepath.Join(vaultDir, src.Path)
		sameCaseAlias := filepath.Join(vaultDir, "Alpha.ymind")
		otherAlias := filepath.Join(vaultDir, "beta.ymind")
		if err := os.Link(srcAbs, sameCaseAlias); err != nil {
			t.Fatalf("os.Link same-case alias: %v", err)
		}
		if err := os.Link(srcAbs, otherAlias); err != nil {
			t.Fatalf("os.Link other alias: %v", err)
		}

		// Unrelated hard link with different name must still conflict.
		if _, err := svc.RenameEntry(v.ID, src.Path, "beta"); !errors.Is(err, os.ErrExist) {
			t.Fatalf("expected conflict error for unrelated hard link, got %v", err)
		}
		// Case-matching alias pointing to same inode (simulating case-insensitive FS) must be permitted.
		if got, err := svc.RenameEntry(v.ID, src.Path, "Alpha"); err != nil || got != "Alpha.ymind" {
			t.Fatalf("expected os.SameFile case-only rename to succeed, got path=%q err=%v", got, err)
		}
	}
}

func TestMoveEntryEdgeCases(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "MoveVault")
	v, err := svc.AddVault(vaultDir, "MoveVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	if _, err := svc.CreateFolder(v.ID, "", "Work"); err != nil {
		t.Fatalf("CreateFolder Work: %v", err)
	}
	if _, err := svc.CreateFolder(v.ID, "Work", "Sub"); err != nil {
		t.Fatalf("CreateFolder Work/Sub: %v", err)
	}
	m, err := svc.CreateMap(v.ID, "", "Plan", nil)
	if err != nil {
		t.Fatalf("CreateMap Plan: %v", err)
	}

	// Nonexistent destination folder must fail and MUST NOT be created on disk.
	if _, err := svc.MoveEntry(v.ID, m.Path, "DoesNotExist"); err == nil {
		t.Fatalf("expected error moving into nonexistent folder")
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "DoesNotExist")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("MoveEntry must not create missing destination folders")
	}

	// Moving into a regular file must fail.
	otherMap, err := svc.CreateMap(v.ID, "", "TargetFile", nil)
	if err != nil {
		t.Fatalf("CreateMap TargetFile: %v", err)
	}
	if _, err := svc.MoveEntry(v.ID, m.Path, otherMap.Path); err == nil {
		t.Fatalf("expected error moving into a file destination")
	}

	// Moving non-map regular file must fail.
	if err := os.WriteFile(filepath.Join(vaultDir, "doc.txt"), []byte("hi"), 0o600); err != nil {
		t.Fatalf("write doc.txt: %v", err)
	}
	if _, err := svc.MoveEntry(v.ID, "doc.txt", "Work"); err == nil {
		t.Fatalf("expected error moving non-map file")
	}

	// Moving folder into itself or descendant must fail.
	if _, err := svc.MoveEntry(v.ID, "Work", "Work"); err == nil {
		t.Fatalf("expected error moving folder into itself")
	}
	if _, err := svc.MoveEntry(v.ID, "Work", "Work/Sub"); err == nil {
		t.Fatalf("expected error moving folder into descendant")
	}

	// No-op self-move returns source path cleanly.
	if got, err := svc.MoveEntry(v.ID, m.Path, ""); err != nil || got != m.Path {
		t.Fatalf("no-op self-move got (%q, %v), want (%q, nil)", got, err, m.Path)
	}
}

func TestDeleteEntryEmptyVaultIDAndProtection(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "DelVault")
	v, err := svc.AddVault(vaultDir, "DelVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	created, err := svc.CreateMap(v.ID, "", "ActiveMap", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	if st := svc.GetState(); st.LastMapPath != created.Path {
		t.Fatalf("expected LastMapPath=%q, got %q", created.Path, st.LastMapPath)
	}

	// Delete with empty vaultID must resolve to active vault and clean LastMapByVault.
	if err := svc.DeleteEntry("", created.Path); err != nil {
		t.Fatalf("DeleteEntry with empty vaultID: %v", err)
	}
	if st := svc.GetState(); st.LastMapPath != "" {
		t.Fatalf("expected LastMapPath cleared after DeleteEntry('', ...), got %q", st.LastMapPath)
	}

	// Deleting nonexistent entry must fail with os.ErrNotExist.
	if err := svc.DeleteEntry(v.ID, "missing.ymind.json"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected os.ErrNotExist deleting missing entry, got %v", err)
	}

	// Deleting non-map file must fail and leave the file intact.
	other := filepath.Join(vaultDir, "keep.md")
	if err := os.WriteFile(other, []byte("precious"), 0o600); err != nil {
		t.Fatalf("write keep.md: %v", err)
	}
	if err := svc.DeleteEntry(v.ID, "keep.md"); err == nil {
		t.Fatalf("expected error deleting non-map file")
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatalf("non-map file keep.md should remain intact: %v", err)
	}

	// Deleting vault root must fail.
	if err := svc.DeleteEntry(v.ID, ""); err == nil {
		t.Fatalf("expected error deleting vault root")
	}
}

func TestParentValidationOnCreateFolderAndSaveMap(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "ParentVault")
	v, err := svc.AddVault(vaultDir, "ParentVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// CreateFolder must fail when parent does not exist (no MkdirAll).
	if _, err := svc.CreateFolder(v.ID, "MissingParent", "Child"); err == nil {
		t.Fatalf("expected CreateFolder to fail for missing parent")
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "MissingParent")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("CreateFolder must not auto-create MissingParent")
	}

	// SaveMap must NOT resurrect a deleted folder.
	if _, err := svc.CreateFolder(v.ID, "", "TempFolder"); err != nil {
		t.Fatalf("CreateFolder TempFolder: %v", err)
	}
	m, err := svc.CreateMap(v.ID, "TempFolder", "Ephemeral", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	if err := svc.DeleteEntry(v.ID, "TempFolder"); err != nil {
		t.Fatalf("DeleteEntry TempFolder: %v", err)
	}
	if _, err := svc.SaveMap(v.ID, m.Path, m.Map); err == nil {
		t.Fatalf("SaveMap should fail after parent folder was deleted")
	}
	if _, err := os.Stat(filepath.Join(vaultDir, "TempFolder")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("SaveMap resurrected deleted folder TempFolder!")
	}
}

func TestMapsWithSpacesAroundTheirNamesOpen(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows drops spaces at the end of a folder name")
	}
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "SpaceVault")
	v, err := svc.AddVault(vaultDir, "", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}
	folder := filepath.Join(vaultDir, " Ideas ")
	if err := os.Mkdir(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "Plan.ymind.json"), []byte(`{"title":"Plan"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	tree, err := svc.ListTree(v.ID)
	if err != nil || len(tree) != 1 || len(tree[0].Children) != 1 {
		t.Fatalf("ListTree: %+v, err %v", tree, err)
	}
	if _, err := svc.ReadMap(v.ID, tree[0].Children[0].Path); err != nil {
		t.Errorf("ReadMap: %v", err)
	}
	if _, err := svc.CreateMap(v.ID, tree[0].Path, "Second", nil); err != nil {
		t.Errorf("CreateMap: %v", err)
	}
}

func TestSanitiseSegmentEdgeCases(t *testing.T) {
	validCases := []struct {
		in   string
		want string
	}{
		{"foo .", "foo"},
		{". . foo . .", "foo"},
		{"foo\x00bar\x01\x1f\x7fbaz", "foobarbaz"},
		{"a/b\\c:d|e", "a-b-c-d-e"},
		{"v1.0 release", "v1.0 release"},
		{"Console", "Console"},
		{"COM10", "COM10"},
	}
	for _, tc := range validCases {
		got, err := sanitiseSegment(tc.in)
		if err != nil {
			t.Errorf("sanitiseSegment(%q) unexpected error: %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("sanitiseSegment(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	invalidCases := []string{
		"",
		"   ",
		"\x00\x01\x1f\x7f",
		".",
		"..",
		"...",
		". . .",
		"draft.tmp",
		"DRAFT.TMP",
		"CON",
		"con",
		"PRN",
		"AUX",
		"NUL",
		"COM1",
		"COM9",
		"LPT1",
		"LPT9",
		"CON.txt",
		"nul.ymind.json",
		"CON .",
	}
	for _, in := range invalidCases {
		if got, err := sanitiseSegment(in); err == nil {
			t.Errorf("sanitiseSegment(%q) succeeded with %q, want error", in, got)
		}
	}

	// Multibyte UTF-8 length cap must respect 180 bytes on a valid UTF-8 boundary.
	longEmoji := strings.Repeat("🧠", 80) // 320 bytes
	got, err := sanitiseSegment(longEmoji)
	if err != nil {
		t.Fatalf("sanitiseSegment(longEmoji) error: %v", err)
	}
	if len(got) > maxSegmentBytes || !utf8.ValidString(got) {
		t.Fatalf("sanitiseSegment(longEmoji) len=%d validUTF8=%v, want <= %d and valid UTF-8", len(got), utf8.ValidString(got), maxSegmentBytes)
	}
}

func TestCreateMapDuplicateAndSeedTitleSync(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "SyncVault")
	v, err := svc.AddVault(vaultDir, "SyncVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// CreateMap strips trailing .ymind.json / .ymind (case-insensitively) to avoid double suffix.
	first, err := svc.CreateMap(v.ID, "", "Roadmap.YMIND.JSON", nil)
	if err != nil {
		t.Fatalf("CreateMap first: %v", err)
	}
	if first.Path != "Roadmap.ymind" || first.Map.Title != "Roadmap" {
		t.Fatalf("unexpected first map: path=%q title=%q", first.Path, first.Map.Title)
	}

	// Second map with same title gets deduplicated filename AND synced Title & Root.Text.
	second, err := svc.CreateMap(v.ID, "", "Roadmap", nil)
	if err != nil {
		t.Fatalf("CreateMap second: %v", err)
	}
	if second.Path != "Roadmap 2.ymind" || second.Map.Title != "Roadmap 2" || second.Map.Root.Text != "Roadmap 2" {
		t.Fatalf("unexpected second map: path=%q title=%q root=%q", second.Path, second.Map.Title, second.Map.Root.Text)
	}

	// DuplicateMap twice: second copy gets " 2" suffix in both filename AND doc.Title.
	dup1, err := svc.DuplicateMap(v.ID, first.Path)
	if err != nil {
		t.Fatalf("DuplicateMap 1: %v", err)
	}
	if dup1.Path != "Roadmap (Copy).ymind" || dup1.Map.Title != "Roadmap (Copy)" {
		t.Fatalf("unexpected dup1: path=%q title=%q", dup1.Path, dup1.Map.Title)
	}
	dup2, err := svc.DuplicateMap(v.ID, first.Path)
	if err != nil {
		t.Fatalf("DuplicateMap 2: %v", err)
	}
	if dup2.Path != "Roadmap (Copy) 2.ymind" || dup2.Map.Title != "Roadmap (Copy) 2" {
		t.Fatalf("unexpected dup2: path=%q title=%q", dup2.Path, dup2.Map.Title)
	}

	// Verify seedWelcomeMapsLocked records the ACTUAL created path in LastMapByVault
	// even if "Getting Started/Welcome to YourMind.ymind" already existed.
	if _, err := svc.CreateMap(v.ID, "Getting Started", "Welcome to YourMind", nil); err != nil {
		t.Fatalf("pre-create Welcome map: %v", err)
	}
	svc.mu.Lock()
	err = svc.seedWelcomeMapsLocked(v.ID)
	svc.mu.Unlock()
	if err != nil {
		t.Fatalf("seedWelcomeMapsLocked: %v", err)
	}
	wantSeedPath := "Getting Started/Welcome to YourMind 2.ymind"
	if got := svc.GetState().LastMapPath; got != wantSeedPath {
		t.Fatalf("LastMapPath = %q, want %q", got, wantSeedPath)
	}
}

func TestAddVaultSymlinkCanonicalDeduplication(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks may require elevated privileges on Windows")
	}
	svc := newTestService(t)
	base := t.TempDir()
	realVault := filepath.Join(base, "RealVault")
	linkVault := filepath.Join(base, "LinkVault")
	if err := os.MkdirAll(realVault, 0o755); err != nil {
		t.Fatalf("mkdir RealVault: %v", err)
	}
	if err := os.Symlink(realVault, linkVault); err != nil {
		t.Fatalf("symlink LinkVault: %v", err)
	}

	v1, err := svc.AddVault(realVault, "Primary", false, false)
	if err != nil {
		t.Fatalf("AddVault real: %v", err)
	}
	v2, err := svc.AddVault(linkVault, "", false, false)
	if err != nil {
		t.Fatalf("AddVault link: %v", err)
	}
	if v1.ID != v2.ID {
		t.Fatalf("expected symlink vault to deduplicate to %q, got %q", v1.ID, v2.ID)
	}
	if st := svc.GetState(); len(st.Vaults) != 1 {
		t.Fatalf("expected 1 registered vault after symlink dedup, got %d", len(st.Vaults))
	}
}

func TestConcurrentSaveMapUnderRace(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "RaceVault")
	v, err := svc.AddVault(vaultDir, "RaceVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	created, err := svc.CreateMap(v.ID, "", "SharedMap", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}

	// Also share a single MindMap value with nil children and invalid colours across goroutines
	// to ensure SaveMap never mutates caller-owned pointers.
	sharedDoc := model.MindMap{
		Version: 1,
		ID:      created.Map.ID,
		Title:   "Shared",
		Settings: model.MapSettings{
			Layout:        "mindmap",
			CustomPalette: []string{"#fff", "bad"},
		},
		Root: &model.Node{
			ID:    "root",
			Text:  "Shared Root",
			Color: "bad-color",
			Children: []*model.Node{
				nil,
				{ID: "c1", Text: "Child", Color: "#10b981"},
			},
		},
	}

	const workers = 20
	var wg sync.WaitGroup
	errCh := make(chan error, workers*2)

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				if _, err := svc.SaveMap(v.ID, created.Path, sharedDoc); err != nil {
					errCh <- fmt.Errorf("SaveMap(shared) %d: %w", idx, err)
					return
				}
			} else {
				doc := model.MindMap{
					Version:  1,
					ID:       created.Map.ID,
					Title:    fmt.Sprintf("Rev %d", idx),
					Settings: model.DefaultMapSettings(),
					Root: &model.Node{
						ID:   "root",
						Text: fmt.Sprintf("Root %d", idx),
						Children: []*model.Node{
							{ID: fmt.Sprintf("n_%d", idx), Text: "Item"},
						},
					},
				}
				if _, err := svc.SaveMap(v.ID, created.Path, doc); err != nil {
					errCh <- fmt.Errorf("SaveMap(rev) %d: %w", idx, err)
					return
				}
			}
			if _, err := svc.ReadMap(v.ID, created.Path); err != nil {
				errCh <- fmt.Errorf("ReadMap %d: %w", idx, err)
				return
			}
		}(i)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent operation failed: %v", err)
	}

	// Verify final file on disk is valid JSON and no temp files remain.
	finalMap, err := svc.ReadMap(v.ID, created.Path)
	if err != nil {
		t.Fatalf("final ReadMap: %v", err)
	}
	if finalMap.Map.Root == nil {
		t.Fatalf("final map root is nil")
	}
	entries, err := os.ReadDir(vaultDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, e := range entries {
		if strings.HasSuffix(strings.ToLower(e.Name()), ".tmp") {
			t.Fatalf("leftover temp file after concurrent saves: %s", e.Name())
		}
	}
}

func TestLinkedNodeValidationAndCycleRejection(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "LinksVault")
	v, err := svc.AddVault(vaultDir, "Links", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	created, err := svc.CreateMap(v.ID, "", "Infra", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}

	doc := created.Map
	doc.Root = &model.Node{
		ID:   "root",
		Text: "Infra",
		Children: []*model.Node{
			{
				ID:   "n_servers",
				Text: "Servers",
				Children: []*model.Node{
					{ID: "n_s1", Text: "web-01"},
					// Illegal ancestor cycle link inside Servers pointing back to Servers.
					{ID: "n_bad_ancestor", Text: "Loop", LinkTo: "n_servers"},
				},
			},
			{
				ID:   "n_dr",
				Text: "DR Plan",
				Children: []*model.Node{
					// Valid link to n_servers (with stale children that must be stripped and text refreshed).
					{
						ID:       "n_link1",
						Text:     "Stale Label",
						LinkTo:   "n_servers",
						Children: []*model.Node{{ID: "n_stale_child", Text: "Should vanish"}},
					},
					// Transitive link chain: n_link2 -> n_link1 -> n_servers (must flatten to n_servers).
					{ID: "n_link2", Text: "", LinkTo: "n_link1"},
					// Dangling link to missing node (must be cleared).
					{ID: "n_dangling", Text: "Orphan", LinkTo: "n_does_not_exist"},
					// Link to map root (must be cleared).
					{ID: "n_root_link", Text: "RootRef", LinkTo: "root"},
				},
			},
			{
				ID:   "n_a",
				Text: "Group A",
				Children: []*model.Node{
					{ID: "n_a_to_b", Text: "Ref B", LinkTo: "n_b"},
				},
			},
			{
				ID:   "n_b",
				Text: "Group B",
				Children: []*model.Node{
					// Mutual indirect cycle: n_a -> n_a_to_b -> n_b -> n_b_to_a -> n_a.
					{ID: "n_b_to_a", Text: "Ref A", LinkTo: "n_a"},
				},
			},
		},
	}

	saved, err := svc.SaveMap(v.ID, created.Path, doc)
	if err != nil {
		t.Fatalf("SaveMap: %v", err)
	}

	find := func(root *model.Node, id string) *model.Node {
		var walk func(*model.Node) *model.Node
		walk = func(n *model.Node) *model.Node {
			if n == nil {
				return nil
			}
			if n.ID == id {
				return n
			}
			for _, c := range n.Children {
				if hit := walk(c); hit != nil {
					return hit
				}
			}
			return nil
		}
		return walk(root)
	}

	link1 := find(saved.Root, "n_link1")
	if link1 == nil || link1.LinkTo != "n_servers" || link1.Text != "Servers" || len(link1.Children) != 0 {
		t.Fatalf("unexpected n_link1 after normalise: %+v", link1)
	}
	link2 := find(saved.Root, "n_link2")
	if link2 == nil || link2.LinkTo != "n_servers" || link2.Text != "Servers" {
		t.Fatalf("expected transitive chain n_link2 to flatten to n_servers, got %+v", link2)
	}
	if badAnc := find(saved.Root, "n_bad_ancestor"); badAnc == nil || badAnc.LinkTo != "" {
		t.Fatalf("expected ancestor cycle link cleared, got %+v", badAnc)
	}
	if dangling := find(saved.Root, "n_dangling"); dangling == nil || dangling.LinkTo != "" {
		t.Fatalf("expected dangling link cleared, got %+v", dangling)
	}
	if rootLink := find(saved.Root, "n_root_link"); rootLink == nil || rootLink.LinkTo != "" {
		t.Fatalf("expected root link cleared, got %+v", rootLink)
	}

	// Mutual indirect cycle: at most one of n_a_to_b / n_b_to_a may survive.
	aToB := find(saved.Root, "n_a_to_b")
	bToA := find(saved.Root, "n_b_to_a")
	if aToB == nil || bToA == nil {
		t.Fatalf("missing mutual cycle test nodes")
	}
	if aToB.LinkTo != "" && bToA.LinkTo != "" {
		t.Fatalf("mutual indirect cycle must be broken: aToB=%q bToA=%q", aToB.LinkTo, bToA.LinkTo)
	}
}

func TestValidateExternalURL(t *testing.T) {
	valid := []string{
		"https://example.com",
		"https://docs.example.com/guide?tab=1#sec",
		"http://localhost:8080/status",
		"mailto:team@example.com",
	}
	for _, raw := range valid {
		if got, err := ValidateExternalURL(raw); err != nil || got == "" {
			t.Errorf("ValidateExternalURL(%q) unexpectedly failed: got=%q err=%v", raw, got, err)
		}
	}

	invalid := []string{
		"",
		"   ",
		"javascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"file:///etc/passwd",
		"https://",
		"mailto:",
		"https://example.com/has space",
		"https://example.com/\x00bad",
		"ftp://files.example.com/a.zip",
	}
	for _, raw := range invalid {
		if got, err := ValidateExternalURL(raw); err == nil {
			t.Errorf("ValidateExternalURL(%q) should have failed, got %q", raw, got)
		}
	}
}

func TestNodeDetailsSanitisationPersistenceAndLinkedAliases(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "DetailsVault")
	v, err := svc.AddVault(vaultDir, "DetailsVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	created, err := svc.CreateMap(v.ID, "", "RichNodes", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}

	doc := created.Map
	doc.Root = &model.Node{
		ID:   "root",
		Text: "Product Spec",
		Children: []*model.Node{
			{
				ID:   "n_src",
				Text: "Architecture",
				Note: "## Overview\r\n- [ ] Check\x00 security\r\n- **Bold**",
				Links: []model.NodeLink{
					{ID: "lnk_1", Title: "Design Doc", URL: "https://example.com/spec"},
					{ID: "lnk_1", Title: "Duplicate ID repaired", URL: "mailto:arch@example.com"},
					{ID: "lnk_bad_js", Title: "XSS", URL: "javascript:alert(1)"},
					{ID: "lnk_bad_file", Title: "Local", URL: "file:///etc/passwd"},
				},
				Attachments: []model.NodeAttachment{
					{
						ID:       "att_1",
						Name:     "diagram.png",
						Path:     ".yourmind/attachments/diagram-123.png",
						MimeType: "image/png",
						Size:     1024,
					},
					{
						ID:   "att_1",
						Name: "dup-id.pdf",
						Path: ".yourmind/attachments/spec-456.pdf",
					},
					{
						ID:   "att_escape",
						Name: "escape.txt",
						Path: ".yourmind/attachments/../../secret.txt",
					},
					{
						ID:   "att_outside",
						Name: "outside.txt",
						Path: "notes/file.txt",
					},
					{
						ID:   "att_tmp",
						Name: "temp.tmp",
						Path: ".yourmind/attachments/write.tmp",
					},
				},
			},
			{
				ID:     "n_alias",
				Text:   "Stale Alias",
				LinkTo: "n_src",
				// Linked aliases mirror canonical nodes; stored alias details must be stripped.
				Note: "Should be stripped on alias",
				Links: []model.NodeLink{
					{ID: "lnk_alias", URL: "https://example.com/stale"},
				},
				Attachments: []model.NodeAttachment{
					{ID: "att_alias", Name: "stale.png", Path: ".yourmind/attachments/stale.png"},
				},
			},
		},
	}

	saved, err := svc.SaveMap(v.ID, created.Path, doc)
	if err != nil {
		t.Fatalf("SaveMap: %v", err)
	}

	reloaded, err := svc.ReadMap(v.ID, created.Path)
	if err != nil {
		t.Fatalf("ReadMap: %v", err)
	}

	if len(reloaded.Map.Root.Children) != 2 {
		t.Fatalf("expected 2 children, got %d", len(reloaded.Map.Root.Children))
	}

	src := reloaded.Map.Root.Children[0]
	wantNote := "## Overview\n- [ ] Check security\n- **Bold**"
	if src.Note != wantNote {
		t.Fatalf("src.Note = %q, want %q", src.Note, wantNote)
	}
	if len(src.Links) != 2 {
		t.Fatalf("expected 2 valid links after sanitisation, got %d (%+v)", len(src.Links), src.Links)
	}
	if src.Links[0].ID == src.Links[1].ID || src.Links[1].ID == "" {
		t.Fatalf("expected duplicate link ID to be repaired uniquely: %+v", src.Links)
	}
	if src.Links[0].URL != "https://example.com/spec" || src.Links[1].URL != "mailto:arch@example.com" {
		t.Fatalf("unexpected sanitised links: %+v", src.Links)
	}
	if len(src.Attachments) != 2 {
		t.Fatalf("expected 2 valid attachments after sanitisation, got %d (%+v)", len(src.Attachments), src.Attachments)
	}
	if src.Attachments[0].ID == src.Attachments[1].ID || src.Attachments[1].ID == "" {
		t.Fatalf("expected duplicate attachment ID to be repaired uniquely: %+v", src.Attachments)
	}

	alias := reloaded.Map.Root.Children[1]
	if alias.LinkTo != "n_src" || alias.Text != "Architecture" {
		t.Fatalf("unexpected alias link state: %+v", alias)
	}
	if alias.Note != "" || len(alias.Links) != 0 || len(alias.Attachments) != 0 {
		t.Fatalf("expected linked alias stored details to be stripped, got note=%q links=%v atts=%v", alias.Note, alias.Links, alias.Attachments)
	}

	// Ensure SaveMap return value matches persisted sanitised output.
	if saved.Root.Children[0].Note != wantNote || len(saved.Root.Children[1].Links) != 0 {
		t.Fatalf("SaveMap return value did not reflect sanitised details")
	}
}

func TestVaultAttachmentsLifecyclePreviewAndContainment(t *testing.T) {
	svc := newTestService(t)
	base := t.TempDir()
	vaultDir := filepath.Join(base, "AttachVault")
	v, err := svc.AddVault(vaultDir, "AttachVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// Valid 1x1 transparent PNG.
	tinyPNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
		0x42, 0x60, 0x82,
	}

	// 1. AddAttachmentsFromPaths copies an external source file into .yourmind/attachments.
	srcPNG := filepath.Join(base, "wireframe sketch.png")
	if err := os.WriteFile(srcPNG, tinyPNG, 0o600); err != nil {
		t.Fatalf("write srcPNG: %v", err)
	}
	images, err := svc.AddAttachmentsFromPaths(v.ID, []string{srcPNG})
	if err != nil || len(images) != 1 {
		t.Fatalf("AddAttachmentsFromPaths: %v (%d items)", err, len(images))
	}
	imgAtt := images[0]
	if !strings.HasPrefix(imgAtt.Path, model.AttachmentsDirRel+"/") || !strings.HasSuffix(imgAtt.Path, ".png") {
		t.Fatalf("unexpected attachment path: %+v", imgAtt)
	}
	if imgAtt.MimeType != "image/png" || imgAtt.Size != int64(len(tinyPNG)) {
		t.Fatalf("unexpected attachment metadata: %+v", imgAtt)
	}

	// 2. AddAttachmentBytes stores a PDF document and enforces base64 validity.
	pdfBytes := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	pdfAtt, err := svc.AddAttachmentBytes(v.ID, "architecture-brief.pdf", base64.StdEncoding.EncodeToString(pdfBytes))
	if err != nil {
		t.Fatalf("AddAttachmentBytes(pdf): %v", err)
	}
	if pdfAtt.MimeType != "application/pdf" || pdfAtt.Size != int64(len(pdfBytes)) {
		t.Fatalf("unexpected pdf attachment metadata: %+v", pdfAtt)
	}
	if _, err := svc.AddAttachmentBytes(v.ID, "bad.txt", "%%%not-base64%%%"); err == nil {
		t.Fatalf("expected invalid base64 to be rejected")
	}

	// 3. Vault Explorer ListTree must keep .yourmind/attachments completely hidden.
	tree, err := svc.ListTree(v.ID)
	if err != nil {
		t.Fatalf("ListTree: %v", err)
	}
	for _, entry := range tree {
		if strings.HasPrefix(entry.FileName, ".") || strings.Contains(entry.Path, ".yourmind") {
			t.Fatalf("ListTree exposed hidden attachment directory/file: %+v", entry)
		}
	}

	// 4. ReadAttachmentPreview returns inline DataURL for PNG, metadata-only for PDF, Exists:false for missing.
	imgPrev, err := svc.ReadAttachmentPreview(v.ID, imgAtt.Path)
	if err != nil {
		t.Fatalf("ReadAttachmentPreview(png): %v", err)
	}
	if !imgPrev.Exists || imgPrev.MimeType != "image/png" || !strings.HasPrefix(imgPrev.DataURL, "data:image/png;base64,") {
		t.Fatalf("unexpected PNG preview: %+v", imgPrev)
	}

	pdfPrev, err := svc.ReadAttachmentPreview(v.ID, pdfAtt.Path)
	if err != nil {
		t.Fatalf("ReadAttachmentPreview(pdf): %v", err)
	}
	if !pdfPrev.Exists || pdfPrev.MimeType != "application/pdf" || pdfPrev.DataURL != "" {
		t.Fatalf("expected metadata-only preview for PDF, got %+v", pdfPrev)
	}

	missingPrev, err := svc.ReadAttachmentPreview(v.ID, ".yourmind/attachments/nonexistent.png")
	if err != nil {
		t.Fatalf("ReadAttachmentPreview(missing): %v", err)
	}
	if missingPrev.Exists {
		t.Fatalf("expected Exists=false for missing attachment, got %+v", missingPrev)
	}

	// 5. ResolveAttachmentPath resolves legitimate attachments inside vault and blocks traversal & symlinks.
	resolvedImg, err := svc.ResolveAttachmentPath(v.ID, imgAtt.Path)
	if err != nil {
		t.Fatalf("ResolveAttachmentPath(png): %v", err)
	}
	if !strings.HasSuffix(filepath.ToSlash(resolvedImg), imgAtt.Path) {
		t.Fatalf("unexpected resolved attachment path: %q", resolvedImg)
	}

	badRelPaths := []string{
		"",
		"../outside.png",
		".yourmind/attachments/../secret.txt",
		".yourmind/attachments/.hidden",
		".yourmind/attachments/sub/file.png",
		".yourmind/attachments/partial.tmp",
		"Getting Started/Welcome.ymind.json",
	}
	for _, bad := range badRelPaths {
		if _, err := svc.ReadAttachmentPreview(v.ID, bad); err == nil {
			t.Errorf("ReadAttachmentPreview(%q) should have been rejected", bad)
		}
		if _, err := svc.ResolveAttachmentPath(v.ID, bad); err == nil {
			t.Errorf("ResolveAttachmentPath(%q) should have been rejected", bad)
		}
	}

	if runtime.GOOS != "windows" {
		outsideSecret := filepath.Join(base, "secret.txt")
		if err := os.WriteFile(outsideSecret, []byte("top-secret"), 0o600); err != nil {
			t.Fatalf("write outsideSecret: %v", err)
		}
		symlinkInAtt := filepath.Join(vaultDir, ".yourmind", "attachments", "escape.txt")
		if err := os.Symlink(outsideSecret, symlinkInAtt); err != nil {
			t.Fatalf("symlink escape.txt: %v", err)
		}
		if _, err := svc.ResolveAttachmentPath(v.ID, ".yourmind/attachments/escape.txt"); err == nil {
			t.Fatalf("ResolveAttachmentPath must reject symlink escaping vault")
		}
		if _, err := svc.ReadAttachmentPreview(v.ID, ".yourmind/attachments/escape.txt"); err == nil {
			t.Fatalf("ReadAttachmentPreview must reject symlink escaping vault")
		}
	}
}

func TestRelationshipsAndStyleNormalisation(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "RelVault")
	v, err := svc.AddVault(vaultDir, "RelVault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	created, err := svc.CreateMap(v.ID, "", "Architecture", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}
	if created.Map.Settings.RelationshipStyle != "ghost" {
		t.Fatalf("expected default RelationshipStyle=ghost, got %q", created.Map.Settings.RelationshipStyle)
	}

	// Build Integrations -> terraform & Language SDK -> golang
	created.Map.Root.Children = []*model.Node{
		{
			ID:   "n_integrations",
			Text: "Integrations",
			Children: []*model.Node{
				{ID: "n_terraform", Text: "terraform"},
				{
					ID:   "n_langsdk",
					Text: "Language SDK",
					Children: []*model.Node{
						{ID: "n_golang", Text: "golang"},
					},
				},
			},
		},
	}

	// Verify all 4 relationship styles round-trip cleanly and invalid styles fall back to ghost.
	for _, style := range []string{"ghost", "spotlight", "corridor", "chips"} {
		created.Map.Settings.RelationshipStyle = style
		saved, serr := svc.SaveMap(v.ID, created.Path, created.Map)
		if serr != nil {
			t.Fatalf("SaveMap(%s): %v", style, serr)
		}
		if saved.Settings.RelationshipStyle != style {
			t.Fatalf("expected saved style %q, got %q", style, saved.Settings.RelationshipStyle)
		}
	}

	created.Map.Settings.RelationshipStyle = "invalid-style"
	created.Map.Relationships = []model.NodeRelationship{
		{
			ID:          "rel_1",
			FromID:      "n_terraform",
			ToID:        "n_golang",
			Label:       "  uses\x07 SDK  ",
			Direction:   "forward",
			Color:       "#f472b6",
			CurveOffset: 42.26,
		},
		// Duplicate ID + invalid colour + invalid direction + out-of-range curve offset
		{
			ID:          "rel_1",
			FromID:      "n_golang",
			ToID:        "n_terraform",
			Label:       "powers",
			Direction:   "sideways",
			Color:       "javascript:alert(1)",
			CurveOffset: 9999,
		},
		// Self-loop should be stripped
		{
			ID:     "rel_self",
			FromID: "n_golang",
			ToID:   "n_golang",
			Label:  "self",
		},
		// Dangling target node should be stripped
		{
			ID:     "rel_missing",
			FromID: "n_terraform",
			ToID:   "n_does_not_exist",
			Label:  "dangling",
		},
	}

	if _, err := svc.SaveMap(v.ID, created.Path, created.Map); err != nil {
		t.Fatalf("SaveMap with relationships: %v", err)
	}
	reloaded, err := svc.ReadMap(v.ID, created.Path)
	if err != nil {
		t.Fatalf("ReadMap: %v", err)
	}

	if reloaded.Map.Settings.RelationshipStyle != "ghost" {
		t.Fatalf("expected invalid style to fall back to ghost, got %q", reloaded.Map.Settings.RelationshipStyle)
	}
	if len(reloaded.Map.Relationships) != 2 {
		t.Fatalf("expected 2 valid relationships after sanitisation, got %d (%+v)", len(reloaded.Map.Relationships), reloaded.Map.Relationships)
	}

	r0 := reloaded.Map.Relationships[0]
	if r0.ID != "rel_1" || r0.FromID != "n_terraform" || r0.ToID != "n_golang" || r0.Label != "uses SDK" || r0.Direction != "forward" || r0.Color != "#f472b6" || r0.CurveOffset != 42.3 {
		t.Fatalf("unexpected first relationship: %+v", r0)
	}

	r1 := reloaded.Map.Relationships[1]
	if r1.ID == "" || r1.ID == "rel_1" {
		t.Fatalf("expected duplicate relationship ID to be reassigned, got %q", r1.ID)
	}
	if r1.Direction != "forward" || r1.Color != "" || r1.CurveOffset != maxRelationshipCurveOffset {
		t.Fatalf("expected sanitised direction/color/curveOffset on second relationship, got %+v", r1)
	}
}

func TestSaveMapRejectsMapTooLargeToReopen(t *testing.T) {
	svc := newTestService(t)
	v, err := svc.AddVault(filepath.Join(t.TempDir(), "BigVault"), "", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}
	created, err := svc.CreateMap(v.ID, "", "Big", nil)
	if err != nil {
		t.Fatalf("CreateMap: %v", err)
	}

	note := strings.Repeat("x", maxNodeNoteBytes)
	big := created.Map
	root := *big.Root
	root.Children = nil
	for i := range maxMapFileBytes/maxNodeNoteBytes + 1 {
		root.Children = append(root.Children, &model.Node{ID: fmt.Sprintf("n%d", i), Text: "n", Note: note})
	}
	big.Root = &root

	if _, err := svc.SaveMap(v.ID, created.Path, big); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("SaveMap error = %v, want a size error", err)
	}
	reopened, err := svc.ReadMap(v.ID, created.Path)
	if err != nil {
		t.Fatalf("the earlier version must stay readable: %v", err)
	}
	if len(reopened.Map.Root.Children) != 0 {
		t.Fatalf("a rejected save must not change the file")
	}
}

func TestAddAttachmentsFromPathsIsAllOrNothing(t *testing.T) {
	svc := newTestService(t)
	vaultDir := filepath.Join(t.TempDir(), "AttachVault")
	v, err := svc.AddVault(vaultDir, "", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}
	good := filepath.Join(t.TempDir(), "good.txt")
	if err := os.WriteFile(good, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	storedFiles := func() int {
		entries, err := os.ReadDir(filepath.Join(vaultDir, filepath.FromSlash(model.AttachmentsDirRel)))
		if err != nil {
			t.Fatalf("read attachments folder: %v", err)
		}
		return len(entries)
	}

	_, err = svc.AddAttachmentsFromPaths(v.ID, []string{good, filepath.Join(t.TempDir(), "missing.txt")})
	if err == nil || !strings.Contains(err.Error(), "missing.txt") {
		t.Fatalf("error = %v, want one that names missing.txt", err)
	}
	if n := storedFiles(); n != 0 {
		t.Fatalf("%d files left behind after a failed batch, want 0", n)
	}

	items, err := svc.AddAttachmentsFromPaths(v.ID, []string{good, good})
	if err != nil || len(items) != 2 || storedFiles() != 2 {
		t.Fatalf("got %d items, err %v, want 2 stored files", len(items), err)
	}
}

func TestAttachmentSizeLimitLeavesNoFile(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()

	const limit = 1000
	exact, err := writeAttachmentAtomicInRoot(r, "exact.txt", strings.NewReader(strings.Repeat("a", limit)), limit)
	if err != nil || exact.Size != limit {
		t.Fatalf("file at the limit: size %d, err %v", exact.Size, err)
	}
	if _, err := writeAttachmentAtomicInRoot(r, "over.txt", strings.NewReader(strings.Repeat("a", limit+1)), limit); err == nil {
		t.Fatal("file over the limit must be rejected")
	}
	entries, err := os.ReadDir(filepath.Join(r.Name(), filepath.FromSlash(model.AttachmentsDirRel)))
	if err != nil || len(entries) != 1 {
		t.Fatalf("got %d files, err %v, want only the accepted one", len(entries), err)
	}
}
