package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
)

// CreateMap creates a new mind map file inside folderRel ("" for vault root).
// If initial is nil, a fresh default map is created; otherwise the supplied map is saved.
func (s *Service) CreateMap(vaultID, folderRel, title string, initial *model.MindMap) (model.OpenMapResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.createMapLocked(vaultID, folderRel, title, initial)
}

func (s *Service) createMapLocked(vaultID, folderRel, title string, initial *model.MindMap) (model.OpenMapResponse, error) {
	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	defer func() { _ = r.Close() }()

	parentRel, err := normaliseRelPath(folderRel)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if err := checkNoSymlinksInRoot(r, parentRel); err != nil {
		return model.OpenMapResponse{}, err
	}

	rawTitle := strings.TrimSpace(title)
	if rawTitle == "" && initial != nil {
		rawTitle = strings.TrimSpace(initial.Title)
	}
	displayTitle := strings.TrimSpace(stripAllMapSuffixes(rawTitle))
	if displayTitle == "" {
		displayTitle = "Untitled map"
	}

	safeBase, err := sanitiseMapStem(displayTitle)
	if err != nil {
		safeBase = "Untitled map"
	}

	now := time.Now().UTC().Format(time.RFC3339)
	appVer := s.currentAppVersion()
	var doc model.MindMap
	if initial != nil {
		doc = *initial
		if doc.Version < model.CurrentSchemaVersion {
			doc, _ = MigrateMindMap(doc)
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
		if appVer != "" {
			doc.AppVersion = appVer
		}
	} else {
		doc = model.MindMap{
			Version:    model.CurrentSchemaVersion,
			AppVersion: appVer,
			ID:         "map_" + shortID(),
			Title:      displayTitle,
			CreatedAt:  now,
			UpdatedAt:  now,
			Settings:   model.DefaultMapSettings(),
			Root: &model.Node{
				ID:       "root",
				Text:     displayTitle,
				Children: []*model.Node{},
			},
		}
	}

	// Validate and normalise before touching the filesystem.
	doc, err = normaliseMindMap(doc, displayTitle, false)
	if err != nil {
		return model.OpenMapResponse{}, err
	}

	if err := ensureDirInRoot(r, parentRel); err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("ensure parent folder: %w", err)
	}

	// Ensure unique filename within the target folder.
	relPath := path.Join(parentRel, safeBase+model.MapFileSuffix)
	suffixNum := 0
	for n := 2; ; n++ {
		_, lerr := r.Lstat(filepath.FromSlash(relPath))
		if errors.Is(lerr, os.ErrNotExist) {
			break
		}
		if lerr != nil {
			return model.OpenMapResponse{}, fmt.Errorf("check map path: %w", lerr)
		}
		if n > maxDedupAttempts {
			return model.OpenMapResponse{}, errors.New("could not find unique map filename")
		}
		suffixNum = n
		relPath = path.Join(parentRel, fmt.Sprintf("%s %d%s", safeBase, n, model.MapFileSuffix))
	}

	// Keep doc.Title (and default root text) synced if filename deduplication appended " N".
	if suffixNum > 0 {
		doc.Title = fmt.Sprintf("%s %d", strings.TrimSpace(doc.Title), suffixNum)
		if initial == nil && doc.Root != nil {
			doc.Root.Text = doc.Title
		}
	}

	if err := writeMapAtomicInRoot(r, relPath, doc); err != nil {
		return model.OpenMapResponse{}, err
	}
	s.rememberLastMap(resolvedID, relPath)

	compat := CheckMapCompatibility(doc.Version, doc.AppVersion, doc.MinAppVersion, appVer)
	return model.OpenMapResponse{
		Path:          relPath,
		Map:           doc,
		Compatibility: &compat,
	}, nil
}

// ReadMap loads a .ymind or legacy .ymind.json mind map from the active vault,
// running schema migration for older files and returning version compatibility metadata.
func (s *Service) ReadMap(vaultID, relPath string) (model.OpenMapResponse, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.readMapLocked(vaultID, relPath, true)
}

func (s *Service) readMapLocked(vaultID, relPath string, rememberLast bool) (model.OpenMapResponse, error) {
	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	defer func() { _ = r.Close() }()

	norm, err := normaliseMapPath(relPath)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return model.OpenMapResponse{}, err
	}

	raw, err := readFileLimited(r, norm, maxMapFileBytes)
	if err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("read map: %w", err)
	}
	var doc model.MindMap
	if err := json.Unmarshal(raw, &doc); err != nil {
		return model.OpenMapResponse{}, fmt.Errorf("parse map json: %w", err)
	}

	compat := CheckMapCompatibility(doc.Version, doc.AppVersion, doc.MinAppVersion, s.currentAppVersion())
	migratedFrom := 0
	if compat.Status == "migrated" {
		doc, migratedFrom = MigrateMindMap(doc)
	}

	rawVersion := doc.Version
	doc, err = normaliseMindMap(doc, stripMapSuffix(path.Base(norm)), false)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	// Preserve higher schema versions so callers can see the exact file version.
	if rawVersion > model.CurrentSchemaVersion {
		doc.Version = rawVersion
	}

	if rememberLast {
		s.rememberLastMap(resolvedID, norm)
	}
	return model.OpenMapResponse{
		Path:                norm,
		Map:                 doc,
		MigratedFromVersion: migratedFrom,
		IsLegacyExtension:   model.IsLegacyMapSuffix(norm),
		Compatibility:       &compat,
	}, nil
}

// SaveMap writes a mind map atomically to its .ymind (or legacy .ymind.json) file inside the vault.
// It refuses to overwrite a file on disk that was saved by a newer incompatible YourMind version.
func (s *Service) SaveMap(vaultID, relPath string, doc model.MindMap) (model.MindMap, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.MindMap{}, err
	}
	defer func() { _ = r.Close() }()

	norm, err := normaliseMapPath(relPath)
	if err != nil {
		return model.MindMap{}, err
	}
	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return model.MindMap{}, err
	}

	// The parent folder must already exist: do not bring back a deleted folder.
	if err := requireFolderInRoot(r, parentDir(norm), "parent"); err != nil {
		return model.MindMap{}, err
	}

	appVer := s.currentAppVersion()

	if fi, serr := r.Lstat(filepath.FromSlash(norm)); serr == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			return model.MindMap{}, errors.New("refusing to write through symbolic link")
		}
		if fi.IsDir() {
			return model.MindMap{}, errors.New("cannot save map over a directory")
		}
		// Guard against clobbering a file saved by a newer version of YourMind.
		if existingRaw, rerr := readFileLimited(r, norm, maxMapFileBytes); rerr == nil {
			var hdr mapHeader
			if json.Unmarshal(existingRaw, &hdr) == nil {
				diskCompat := CheckMapCompatibility(hdr.Version, hdr.AppVersion, hdr.MinAppVersion, appVer)
				if IsWriteBlocked(diskCompat) {
					return model.MindMap{}, errors.New(diskCompat.Reason)
				}
			}
		}
	} else if !errors.Is(serr, os.ErrNotExist) {
		return model.MindMap{}, fmt.Errorf("inspect map path: %w", serr)
	}

	// Also guard against saving a payload claiming a newer schema/app version.
	payloadCompat := CheckMapCompatibility(doc.Version, doc.AppVersion, doc.MinAppVersion, appVer)
	if IsWriteBlocked(payloadCompat) {
		return model.MindMap{}, errors.New(payloadCompat.Reason)
	}

	now := time.Now().UTC().Format(time.RFC3339)
	doc.Version = model.CurrentSchemaVersion
	if appVer != "" {
		doc.AppVersion = appVer
	}
	if doc.ID == "" {
		doc.ID = "map_" + shortID()
	}
	if doc.CreatedAt == "" {
		doc.CreatedAt = now
	}
	doc.UpdatedAt = now

	cleanDoc, err := normaliseMindMap(doc, stripMapSuffix(path.Base(norm)), true)
	if err != nil {
		return model.MindMap{}, err
	}

	if err := writeMapAtomicInRoot(r, norm, cleanDoc); err != nil {
		return model.MindMap{}, err
	}
	s.rememberLastMap(resolvedID, norm)
	return cleanDoc, nil
}

// DuplicateMap copies an existing mind map into the same folder with a unique name.
func (s *Service) DuplicateMap(vaultID, sourceRel string) (model.OpenMapResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	loaded, err := s.readMapLocked(vaultID, sourceRel, false)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if loaded.Compatibility != nil && IsWriteBlocked(*loaded.Compatibility) {
		return model.OpenMapResponse{}, errors.New(loaded.Compatibility.Reason)
	}
	baseTitle := loaded.Map.Title
	if strings.TrimSpace(baseTitle) == "" {
		baseTitle = stripMapSuffix(path.Base(loaded.Path))
	}
	copyTitle := baseTitle + " (Copy)"
	copyDoc := loaded.Map
	copyDoc.ID = "map_" + shortID()
	copyDoc.Title = copyTitle
	copyDoc.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	return s.createMapLocked(vaultID, parentDir(loaded.Path), copyTitle, &copyDoc)
}

// MigrateVaultMaps converts legacy .ymind.json files to .ymind and upgrades older schema
// versions inside a registered vault, updating last-opened map paths cleanly.
func (s *Service) MigrateVaultMaps(vaultID string) (model.VaultMigrationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, rootPath, err := s.resolveVault(vaultID)
	if err != nil {
		return model.VaultMigrationResult{}, err
	}
	res, renames, err := MigrateDirectoryMaps(rootPath, s.currentAppVersion())
	if err != nil {
		return res, err
	}
	if len(renames) > 0 {
		_ = s.store.Update(func(cfg *model.AppConfig) error {
			if prev, ok := cfg.LastMapByVault[resolvedID]; ok {
				if next, renamed := renames[prev]; renamed {
					cfg.LastMapByVault[resolvedID] = next
				}
			}
			return nil
		})
	}
	return res, nil
}

// MigrateVaultAtPath converts legacy .ymind.json files and old schemas inside any local
// vault directory (such as a discovered Obsidian vault) and updates LastMapByVault if registered.
func (s *Service) MigrateVaultAtPath(rawVaultPath string) (model.VaultMigrationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cleaned, err := normaliseLocalDir(rawVaultPath)
	if err != nil {
		return model.VaultMigrationResult{}, err
	}
	canon := canonicaliseExistingDir(cleaned)
	res, renames, err := MigrateDirectoryMaps(canon, s.currentAppVersion())
	if err != nil {
		return res, err
	}
	if len(renames) > 0 {
		_ = s.store.Update(func(cfg *model.AppConfig) error {
			for _, v := range cfg.Vaults {
				if canonicaliseExistingDir(v.Path) == canon {
					if prev, ok := cfg.LastMapByVault[v.ID]; ok {
						if next, renamed := renames[prev]; renamed {
							cfg.LastMapByVault[v.ID] = next
						}
					}
				}
			}
			return nil
		})
	}
	return res, nil
}
