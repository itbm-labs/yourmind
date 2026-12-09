package vault

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
)

// Service implements all local vault and folder-based mind map operations.
// It contains zero AI, cloud, or network logic: every operation reads and writes
// plain files directly within registered local vault folders.
type Service struct {
	store       *config.Store
	runtimeMode string
}

// NewService constructs a vault service backed by the given local config store.
func NewService(store *config.Store, runtimeMode string) *Service {
	if runtimeMode == "" {
		runtimeMode = "web"
	}
	return &Service{
		store:       store,
		runtimeMode: runtimeMode,
	}
}

// GetState returns registered vaults, active vault, last opened map, and preferences.
func (s *Service) GetState() model.AppState {
	cfg := s.store.Snapshot()
	vaults := make([]model.VaultInfo, len(cfg.Vaults))
	for i, v := range cfg.Vaults {
		v.Exists = dirExists(v.Path)
		vaults[i] = v
	}
	homeDir, _ := os.UserHomeDir()
	return model.AppState{
		Vaults:        vaults,
		ActiveVaultID: cfg.ActiveVaultID,
		LastMapPath:   cfg.LastMapByVault[cfg.ActiveVaultID],
		ColorMode:     cfg.ColorMode,
		RuntimeMode:   s.runtimeMode,
		HomeDir:       homeDir,
	}
}

// SetColorMode saves the preferred theme mode ("light", "dark", or "system").
func (s *Service) SetColorMode(mode string) error {
	switch mode {
	case "light", "dark", "system":
	default:
		return fmt.Errorf("unsupported colour mode %q", mode)
	}
	return s.store.Update(func(cfg *model.AppConfig) error {
		cfg.ColorMode = mode
		return nil
	})
}

// AddVault registers an existing or newly created folder on disk as a vault and activates it.
// If seedSample is true and the folder has no maps yet, a starter folder and Welcome map are created.
func (s *Service) AddVault(rawPath string, name string, createIfMissing bool, seedSample bool) (model.VaultInfo, error) {
	cleaned, err := normaliseLocalDir(rawPath)
	if err != nil {
		return model.VaultInfo{}, err
	}

	info, statErr := os.Stat(cleaned)
	if statErr != nil {
		if errors.Is(statErr, os.ErrNotExist) && createIfMissing {
			if err := os.MkdirAll(cleaned, 0o755); err != nil {
				return model.VaultInfo{}, fmt.Errorf("create vault directory: %w", err)
			}
		} else {
			return model.VaultInfo{}, fmt.Errorf("vault directory not accessible: %w", statErr)
		}
	} else if !info.IsDir() {
		return model.VaultInfo{}, errors.New("selected path is not a folder")
	}

	vaultName := strings.TrimSpace(name)
	if vaultName == "" {
		vaultName = filepath.Base(cleaned)
		if vaultName == "" || vaultName == string(filepath.Separator) {
			vaultName = "Vault"
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	var result model.VaultInfo

	err = s.store.Update(func(cfg *model.AppConfig) error {
		for i := range cfg.Vaults {
			if filepath.Clean(cfg.Vaults[i].Path) == cleaned {
				if strings.TrimSpace(name) != "" {
					cfg.Vaults[i].Name = vaultName
				}
				cfg.Vaults[i].LastOpened = now
				cfg.Vaults[i].Exists = true
				cfg.ActiveVaultID = cfg.Vaults[i].ID
				result = cfg.Vaults[i]
				return nil
			}
		}
		v := model.VaultInfo{
			ID:         "vault_" + shortID(),
			Name:       vaultName,
			Path:       cleaned,
			Exists:     true,
			LastOpened: now,
		}
		cfg.Vaults = append(cfg.Vaults, v)
		cfg.ActiveVaultID = v.ID
		result = v
		return nil
	})
	if err != nil {
		return model.VaultInfo{}, err
	}

	if seedSample {
		tree, terr := s.ListTree(result.ID)
		if terr == nil && !hasAnyMap(tree) {
			_ = s.seedWelcomeMaps(result.ID)
		}
	}

	return result, nil
}

// SwitchVault changes the active vault by ID.
func (s *Service) SwitchVault(vaultID string) (model.AppState, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	err := s.store.Update(func(cfg *model.AppConfig) error {
		for i := range cfg.Vaults {
			if cfg.Vaults[i].ID == vaultID {
				cfg.ActiveVaultID = vaultID
				cfg.Vaults[i].LastOpened = now
				return nil
			}
		}
		return fmt.Errorf("vault %q not found", vaultID)
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

// RemoveVault unregisters a vault from YourMind without deleting any files on disk.
func (s *Service) RemoveVault(vaultID string) (model.AppState, error) {
	err := s.store.Update(func(cfg *model.AppConfig) error {
		idx := -1
		for i, v := range cfg.Vaults {
			if v.ID == vaultID {
				idx = i
				break
			}
		}
		if idx == -1 {
			return fmt.Errorf("vault %q not found", vaultID)
		}
		cfg.Vaults = append(cfg.Vaults[:idx], cfg.Vaults[idx+1:]...)
		delete(cfg.LastMapByVault, vaultID)
		if cfg.ActiveVaultID == vaultID {
			if len(cfg.Vaults) > 0 {
				cfg.ActiveVaultID = cfg.Vaults[0].ID
			} else {
				cfg.ActiveVaultID = ""
			}
		}
		return nil
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

// RenameVault updates the display name of a registered vault (does not move files on disk).
func (s *Service) RenameVault(vaultID, newName string) (model.AppState, error) {
	trimmed := strings.TrimSpace(newName)
	if trimmed == "" {
		return model.AppState{}, errors.New("vault name cannot be empty")
	}
	err := s.store.Update(func(cfg *model.AppConfig) error {
		for i := range cfg.Vaults {
			if cfg.Vaults[i].ID == vaultID {
				cfg.Vaults[i].Name = trimmed
				return nil
			}
		}
		return fmt.Errorf("vault %q not found", vaultID)
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

// ListTree scans the vault recursively and returns all folders and .ymind.json maps.
func (s *Service) ListTree(vaultID string) ([]model.TreeEntry, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return nil, err
	}
	return scanDir(root, "")
}

func scanDir(absDir, relPrefix string) ([]model.TreeEntry, error) {
	dirEntries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, fmt.Errorf("read directory: %w", err)
	}

	var folders []model.TreeEntry
	var files []model.TreeEntry

	for _, entry := range dirEntries {
		name := entry.Name()
		// Hide dot-folders (.git, .obsidian, .DS_Store, etc.) and temp atomic files.
		if strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".tmp") {
			continue
		}

		rel := name
		if relPrefix != "" {
			rel = path.Join(relPrefix, name)
		}

		if entry.IsDir() {
			children, cerr := scanDir(filepath.Join(absDir, name), rel)
			if cerr != nil {
				continue
			}
			folders = append(folders, model.TreeEntry{
				Name:     name,
				FileName: name,
				Path:     rel,
				IsDir:    true,
				Children: children,
			})
			continue
		}

		if strings.HasSuffix(strings.ToLower(name), model.MapFileSuffix) {
			display := name[:len(name)-len(model.MapFileSuffix)]
			updated := ""
			if info, ierr := entry.Info(); ierr == nil {
				updated = info.ModTime().UTC().Format(time.RFC3339)
			}
			files = append(files, model.TreeEntry{
				Name:      display,
				FileName:  name,
				Path:      rel,
				IsDir:     false,
				UpdatedAt: updated,
			})
		}
	}

	sort.Slice(folders, func(i, j int) bool {
		return strings.ToLower(folders[i].Name) < strings.ToLower(folders[j].Name)
	})
	sort.Slice(files, func(i, j int) bool {
		return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
	})

	result := make([]model.TreeEntry, 0, len(folders)+len(files))
	result = append(result, folders...)
	result = append(result, files...)
	return result, nil
}

// CreateFolder creates a new folder inside the specified parent folder ("" for vault root).
func (s *Service) CreateFolder(vaultID, parentRel, folderName string) (string, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	cleanName, err := sanitiseSegment(folderName)
	if err != nil {
		return "", err
	}
	rel := cleanName
	if strings.TrimSpace(parentRel) != "" {
		rel = path.Join(normaliseRelPath(parentRel), cleanName)
	}
	abs, err := resolveSafePath(root, rel)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(abs); err == nil {
		return "", fmt.Errorf("folder %q already exists", cleanName)
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return "", fmt.Errorf("create folder: %w", err)
	}
	return rel, nil
}

// CreateMap creates a new mind map file inside folderRel ("" for vault root).
// If initial is nil, a fresh default map is created; otherwise the supplied map is saved.
func (s *Service) CreateMap(vaultID, folderRel, title string, initial *model.MindMap) (model.OpenMapResponse, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return model.OpenMapResponse{}, err
	}

	displayTitle := strings.TrimSpace(title)
	if displayTitle == "" {
		displayTitle = "Untitled map"
	}

	safeBase, err := sanitiseSegment(displayTitle)
	if err != nil {
		safeBase = "Untitled map"
	}

	parentRel := normaliseRelPath(folderRel)
	parentAbs, err := resolveSafePath(root, parentRel)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if err := os.MkdirAll(parentAbs, 0o755); err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("ensure parent folder: %w", err)
	}

	// Ensure unique filename within the target folder.
	fileName := safeBase + model.MapFileSuffix
	relPath := fileName
	if parentRel != "" {
		relPath = path.Join(parentRel, fileName)
	}
	absPath, err := resolveSafePath(root, relPath)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	for n := 2; fileExists(absPath); n++ {
		fileName = fmt.Sprintf("%s %d%s", safeBase, n, model.MapFileSuffix)
		relPath = fileName
		if parentRel != "" {
			relPath = path.Join(parentRel, fileName)
		}
		absPath, err = resolveSafePath(root, relPath)
		if err != nil {
			return model.OpenMapResponse{}, err
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	var doc model.MindMap
	if initial != nil {
		doc = *initial
		if doc.Version == 0 {
			doc.Version = model.CurrentSchemaVersion
		}
		if doc.ID == "" {
			doc.ID = "map_" + shortID()
		}
		if strings.TrimSpace(doc.Title) == "" {
			doc.Title = displayTitle
		}
		if doc.CreatedAt == "" {
			doc.CreatedAt = now
		}
		doc.UpdatedAt = now
		if doc.Settings.Layout == "" {
			doc.Settings = model.DefaultMapSettings()
		}
		if doc.Root == nil {
			doc.Root = &model.Node{ID: "root", Text: doc.Title, Children: []*model.Node{}}
		}
	} else {
		doc = model.MindMap{
			Version:   model.CurrentSchemaVersion,
			ID:        "map_" + shortID(),
			Title:     displayTitle,
			CreatedAt: now,
			UpdatedAt: now,
			Settings:  model.DefaultMapSettings(),
			Root: &model.Node{
				ID:       "root",
				Text:     displayTitle,
				Children: []*model.Node{},
			},
		}
	}

	if err := writeMapAtomic(absPath, doc); err != nil {
		return model.OpenMapResponse{}, err
	}
	s.rememberLastMap(vaultID, relPath)

	return model.OpenMapResponse{
		Path: relPath,
		Map:  doc,
	}, nil
}

// ReadMap loads a .ymind.json mind map from the active vault.
func (s *Service) ReadMap(vaultID, relPath string) (model.OpenMapResponse, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	norm := normaliseRelPath(relPath)
	absPath, err := resolveSafePath(root, norm)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	raw, err := os.ReadFile(absPath)
	if err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("read map: %w", err)
	}
	var doc model.MindMap
	if err := json.Unmarshal(raw, &doc); err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("parse map json: %w", err)
	}
	if doc.Version == 0 {
		doc.Version = model.CurrentSchemaVersion
	}
	if doc.Settings.Layout == "" {
		doc.Settings = model.DefaultMapSettings()
	}
	if doc.Settings.LineStyle == "" {
		doc.Settings.LineStyle = "curved"
	}
	if doc.Settings.Theme == "" {
		doc.Settings.Theme = "mint"
	}
	if doc.Settings.Font == "" {
		doc.Settings.Font = "inter"
	}
	if doc.Settings.Background == "" {
		doc.Settings.Background = "dots"
	}
	if doc.Root == nil {
		doc.Root = &model.Node{ID: "root", Text: doc.Title, Children: []*model.Node{}}
	}
	s.rememberLastMap(vaultID, norm)
	return model.OpenMapResponse{Path: norm, Map: doc}, nil
}

// SaveMap writes a mind map atomically to its .ymind.json file inside the vault.
func (s *Service) SaveMap(vaultID, relPath string, doc model.MindMap) (model.MindMap, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return model.MindMap{}, err
	}
	norm := normaliseRelPath(relPath)
	if !strings.HasSuffix(strings.ToLower(norm), model.MapFileSuffix) {
		return model.MindMap{}, errors.New("map path must end with " + model.MapFileSuffix)
	}
	absPath, err := resolveSafePath(root, norm)
	if err != nil {
		return model.MindMap{}, err
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return model.MindMap{}, fmt.Errorf("ensure folder: %w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if doc.Version == 0 {
		doc.Version = model.CurrentSchemaVersion
	}
	if doc.CreatedAt == "" {
		doc.CreatedAt = now
	}
	doc.UpdatedAt = now
	if err := writeMapAtomic(absPath, doc); err != nil {
		return model.MindMap{}, err
	}
	s.rememberLastMap(vaultID, norm)
	return doc, nil
}

// RenameEntry renames a folder or mind map file within its current parent folder.
// For map files, the .ymind.json suffix is automatically preserved and the internal Title updated.
func (s *Service) RenameEntry(vaultID, relPath, newName string) (string, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	normOld := normaliseRelPath(relPath)
	oldAbs, err := resolveSafePath(root, normOld)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(oldAbs)
	if err != nil {
		return "", fmt.Errorf("source entry not found: %w", err)
	}

	cleanName, err := sanitiseSegment(newName)
	if err != nil {
		return "", err
	}

	targetName := cleanName
	if !info.IsDir() {
		if !strings.HasSuffix(strings.ToLower(targetName), model.MapFileSuffix) {
			targetName += model.MapFileSuffix
		}
	}

	parent := path.Dir(normOld)
	normNew := targetName
	if parent != "." && parent != "" {
		normNew = path.Join(parent, targetName)
	}
	if normNew == normOld {
		return normOld, nil
	}

	newAbs, err := resolveSafePath(root, normNew)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(newAbs); err == nil {
		return "", fmt.Errorf("%q already exists in this folder", cleanName)
	}
	if err := os.Rename(oldAbs, newAbs); err != nil {
		return "", fmt.Errorf("rename entry: %w", err)
	}

	// Keep the embedded map title in sync when renaming a map file.
	if !info.IsDir() && strings.HasSuffix(strings.ToLower(normNew), model.MapFileSuffix) {
		if raw, rerr := os.ReadFile(newAbs); rerr == nil {
			var doc model.MindMap
			if json.Unmarshal(raw, &doc) == nil {
				doc.Title = strings.TrimSuffix(targetName, model.MapFileSuffix)
				doc.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
				_ = writeMapAtomic(newAbs, doc)
			}
		}
	}

	s.remapLastMapPrefix(vaultID, normOld, normNew)
	return normNew, nil
}

// MoveEntry moves a folder or mind map file into targetFolderRel ("" for vault root).
func (s *Service) MoveEntry(vaultID, sourceRel, targetFolderRel string) (string, error) {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	normSrc := normaliseRelPath(sourceRel)
	normTargetDir := normaliseRelPath(targetFolderRel)
	if normSrc == "" {
		return "", errors.New("cannot move vault root")
	}

	srcAbs, err := resolveSafePath(root, normSrc)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(srcAbs)
	if err != nil {
		return "", fmt.Errorf("source not found: %w", err)
	}

	// Prevent moving a folder inside itself or its descendants.
	if info.IsDir() && (normTargetDir == normSrc || strings.HasPrefix(normTargetDir, normSrc+"/")) {
		return "", errors.New("cannot move a folder into itself")
	}

	dstDirAbs, err := resolveSafePath(root, normTargetDir)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dstDirAbs, 0o755); err != nil {
		return "", fmt.Errorf("create destination folder: %w", err)
	}

	baseName := path.Base(normSrc)
	normDst := baseName
	if normTargetDir != "" {
		normDst = path.Join(normTargetDir, baseName)
	}
	if normDst == normSrc {
		return normSrc, nil
	}

	dstAbs, err := resolveSafePath(root, normDst)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(dstAbs); err == nil {
		return "", fmt.Errorf("an item named %q already exists in the destination folder", baseName)
	}
	if err := os.Rename(srcAbs, dstAbs); err != nil {
		return "", fmt.Errorf("move entry: %w", err)
	}

	s.remapLastMapPrefix(vaultID, normSrc, normDst)
	return normDst, nil
}

// DuplicateMap copies an existing mind map into the same folder with a unique name.
func (s *Service) DuplicateMap(vaultID, sourceRel string) (model.OpenMapResponse, error) {
	loaded, err := s.ReadMap(vaultID, sourceRel)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	parent := path.Dir(loaded.Path)
	if parent == "." {
		parent = ""
	}
	baseTitle := loaded.Map.Title
	if strings.TrimSpace(baseTitle) == "" {
		baseTitle = strings.TrimSuffix(path.Base(loaded.Path), model.MapFileSuffix)
	}
	copyTitle := baseTitle + " (Copy)"
	copyDoc := loaded.Map
	copyDoc.ID = "map_" + shortID()
	copyDoc.Title = copyTitle
	copyDoc.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	return s.CreateMap(vaultID, parent, copyTitle, &copyDoc)
}

// DeleteEntry removes a file or folder (recursively) inside the vault.
func (s *Service) DeleteEntry(vaultID, relPath string) error {
	root, err := s.vaultRoot(vaultID)
	if err != nil {
		return err
	}
	norm := normaliseRelPath(relPath)
	if norm == "" {
		return errors.New("cannot delete vault root")
	}
	abs, err := resolveSafePath(root, norm)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(abs); err != nil {
		return fmt.Errorf("delete entry: %w", err)
	}
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		last := cfg.LastMapByVault[vaultID]
		if last == norm || strings.HasPrefix(last, norm+"/") {
			delete(cfg.LastMapByVault, vaultID)
		}
		return nil
	})
	return nil
}

// BrowseLocalDirs lists subdirectories of a local OS path so the web vault picker
// can navigate folders on disk without needing a browser-restricted file dialog.
func (s *Service) BrowseLocalDirs(rawPath string) (model.DirListing, error) {
	target := strings.TrimSpace(rawPath)
	if target == "" {
		var err error
		target, err = os.UserHomeDir()
		if err != nil {
			target = string(filepath.Separator)
		}
	}
	cleaned, err := normaliseLocalDir(target)
	if err != nil {
		return model.DirListing{}, err
	}
	dirEntries, err := os.ReadDir(cleaned)
	if err != nil {
		return model.DirListing{}, fmt.Errorf("cannot browse %q: %w", cleaned, err)
	}

	var entries []model.DirEntry
	for _, de := range dirEntries {
		if !de.IsDir() || strings.HasPrefix(de.Name(), ".") {
			continue
		}
		subPath := filepath.Join(cleaned, de.Name())
		entries = append(entries, model.DirEntry{
			Name:    de.Name(),
			Path:    subPath,
			HasMaps: dirHasMaps(subPath),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	parent := filepath.Dir(cleaned)
	if parent == cleaned {
		parent = ""
	}
	return model.DirListing{
		Path:    cleaned,
		Parent:  parent,
		Entries: entries,
	}, nil
}

// CreateLocalDir creates a folder at the given OS path (for creating a brand-new vault directory).
func (s *Service) CreateLocalDir(parentPath, folderName string) (string, error) {
	parentClean, err := normaliseLocalDir(parentPath)
	if err != nil {
		return "", err
	}
	seg, err := sanitiseSegment(folderName)
	if err != nil {
		return "", err
	}
	full := filepath.Join(parentClean, seg)
	if err := os.MkdirAll(full, 0o755); err != nil {
		return "", fmt.Errorf("create directory: %w", err)
	}
	return full, nil
}

func (s *Service) seedWelcomeMaps(vaultID string) error {
	now := time.Now().UTC().Format(time.RFC3339)

	welcome := &model.MindMap{
		Version:   model.CurrentSchemaVersion,
		ID:        "map_" + shortID(),
		Title:     "Welcome to YourMind",
		CreatedAt: now,
		UpdatedAt: now,
		Settings:  model.DefaultMapSettings(),
		Root: &model.Node{
			ID:   "root",
			Text: "YourMind",
			Children: []*model.Node{
				{
					ID:   "n_keys",
					Text: "Keyboard First",
					Side: "right",
					Children: []*model.Node{
						{ID: "n_tab", Text: "Tab adds a child"},
						{ID: "n_ret", Text: "Return adds a sibling"},
						{ID: "n_arr", Text: "Arrows navigate the tree"},
						{ID: "n_space", Text: "Space collapses branches"},
					},
				},
				{
					ID:   "n_vault",
					Text: "Local Vaults",
					Side: "left",
					Children: []*model.Node{
						{ID: "n_plain", Text: "Plain .ymind.json files"},
						{ID: "n_folders", Text: "Organise in nested folders"},
						{ID: "n_private", Text: "No AI, no cloud, no sync"},
					},
				},
				{
					ID:   "n_layouts",
					Text: "Six Layouts",
					Side: "right",
					Children: []*model.Node{
						{ID: "n_l1", Text: "Mind map (both sides)"},
						{ID: "n_l2", Text: "Right & Left trees"},
						{ID: "n_l3", Text: "Org chart (down & up)"},
						{ID: "n_l4", Text: "Radial web"},
					},
				},
				{
					ID:   "n_views",
					Text: "Power Views",
					Side: "left",
					Children: []*model.Node{
						{ID: "n_v1", Text: "Live Outline panel"},
						{ID: "n_v2", Text: "Focus branch (Ctrl+.)"},
						{ID: "n_v3", Text: "Command palette (Ctrl+K)"},
					},
				},
			},
		},
	}

	if _, err := s.CreateMap(vaultID, "Getting Started", "Welcome to YourMind", welcome); err != nil {
		return err
	}

	roadmap := &model.MindMap{
		Version:   model.CurrentSchemaVersion,
		ID:        "map_" + shortID(),
		Title:     "Project Plan",
		CreatedAt: now,
		UpdatedAt: now,
		Settings: model.MapSettings{
			Layout:     "right-tree",
			LineStyle:  "elbow",
			Theme:      "ocean",
			Font:       "inter",
			Background: "dots",
		},
		Root: &model.Node{
			ID:   "root",
			Text: "Project Plan",
			Children: []*model.Node{
				{
					ID:   "p_goal",
					Text: "Goals",
					Children: []*model.Node{
						{ID: "p_g1", Text: "Define clear scope"},
						{ID: "p_g2", Text: "Keep files portable"},
					},
				},
				{
					ID:   "p_mile",
					Text: "Milestones",
					Children: []*model.Node{
						{ID: "p_m1", Text: "Architecture & prototype"},
						{ID: "p_m2", Text: "User review"},
						{ID: "p_m3", Text: "Release v1.0"},
					},
				},
				{
					ID:   "p_risks",
					Text: "Risks",
					Children: []*model.Node{
						{ID: "p_r1", Text: "Scope creep"},
						{ID: "p_r2", Text: "Missing edge cases"},
					},
				},
			},
		},
	}
	_, _ = s.CreateMap(vaultID, "Projects", "Project Plan", roadmap)
	// Point last opened map back to Welcome map.
	s.rememberLastMap(vaultID, "Getting Started/Welcome to YourMind.ymind.json")
	return nil
}

func (s *Service) vaultRoot(vaultID string) (string, error) {
	cfg := s.store.Snapshot()
	if vaultID == "" {
		vaultID = cfg.ActiveVaultID
	}
	for _, v := range cfg.Vaults {
		if v.ID == vaultID {
			if !dirExists(v.Path) {
				return "", fmt.Errorf("vault folder %q does not exist on disk", v.Path)
			}
			return filepath.Clean(v.Path), nil
		}
	}
	return "", errors.New("no active vault selected")
}

func (s *Service) rememberLastMap(vaultID, relPath string) {
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		id := vaultID
		if id == "" {
			id = cfg.ActiveVaultID
		}
		if id != "" {
			if cfg.LastMapByVault == nil {
				cfg.LastMapByVault = map[string]string{}
			}
			cfg.LastMapByVault[id] = relPath
		}
		return nil
	})
}

func (s *Service) remapLastMapPrefix(vaultID, oldRel, newRel string) {
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		id := vaultID
		if id == "" {
			id = cfg.ActiveVaultID
		}
		last := cfg.LastMapByVault[id]
		if last == oldRel {
			cfg.LastMapByVault[id] = newRel
		} else if strings.HasPrefix(last, oldRel+"/") {
			cfg.LastMapByVault[id] = newRel + strings.TrimPrefix(last, oldRel)
		}
		return nil
	})
}

func writeMapAtomic(absPath string, doc model.MindMap) error {
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("encode map json: %w", err)
	}
	raw = append(raw, '\n')
	tmp := absPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return fmt.Errorf("write temp map file: %w", err)
	}
	if err := os.Rename(tmp, absPath); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commit map file: %w", err)
	}
	return nil
}

func normaliseLocalDir(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("folder path cannot be empty")
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("resolve home directory: %w", err)
		}
		if trimmed == "~" {
			trimmed = home
		} else {
			trimmed = filepath.Join(home, trimmed[2:])
		}
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid folder path: %w", err)
	}
	return filepath.Clean(abs), nil
}

func normaliseRelPath(rel string) string {
	replaced := strings.ReplaceAll(strings.TrimSpace(rel), "\\", "/")
	cleaned := path.Clean("/" + replaced)
	cleaned = strings.TrimPrefix(cleaned, "/")
	if cleaned == "." {
		return ""
	}
	return cleaned
}

func resolveSafePath(vaultRoot, rel string) (string, error) {
	if rel == "" {
		return vaultRoot, nil
	}
	norm := normaliseRelPath(rel)
	joined := filepath.Join(vaultRoot, filepath.FromSlash(norm))
	cleaned := filepath.Clean(joined)
	rootClean := filepath.Clean(vaultRoot)

	if cleaned != rootClean && !strings.HasPrefix(cleaned, rootClean+string(filepath.Separator)) {
		return "", errors.New("invalid path outside vault directory")
	}
	return cleaned, nil
}

func sanitiseSegment(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", errors.New("name cannot be empty")
	}
	if trimmed == "." || trimmed == ".." {
		return "", errors.New("invalid name")
	}
	// Replace characters disallowed on Windows/macOS/Linux filenames.
	replacer := strings.NewReplacer(
		"/", "-",
		"\\", "-",
		":", "-",
		"*", "",
		"?", "",
		"\"", "",
		"<", "",
		">", "",
		"|", "-",
	)
	clean := strings.TrimSpace(replacer.Replace(trimmed))
	clean = strings.Trim(clean, ".")
	if clean == "" {
		return "", errors.New("name contains only unsupported characters")
	}
	return clean, nil
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func hasAnyMap(entries []model.TreeEntry) bool {
	for _, e := range entries {
		if !e.IsDir {
			return true
		}
		if hasAnyMap(e.Children) {
			return true
		}
	}
	return false
}

func dirHasMaps(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), model.MapFileSuffix) {
			return true
		}
	}
	return false
}

func shortID() string {
	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}
