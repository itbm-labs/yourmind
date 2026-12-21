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

	return model.OpenMapResponse{
		Path: relPath,
		Map:  doc,
	}, nil
}

// ReadMap loads a .ymind.json mind map from the active vault.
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
	doc, err = normaliseMindMap(doc, stripMapSuffix(path.Base(norm)), false)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if rememberLast {
		s.rememberLastMap(resolvedID, norm)
	}
	return model.OpenMapResponse{Path: norm, Map: doc}, nil
}

// SaveMap writes a mind map atomically to its .ymind.json file inside the vault.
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

	if fi, serr := r.Lstat(filepath.FromSlash(norm)); serr == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			return model.MindMap{}, errors.New("refusing to write through symbolic link")
		}
		if fi.IsDir() {
			return model.MindMap{}, errors.New("cannot save map over a directory")
		}
	} else if !errors.Is(serr, os.ErrNotExist) {
		return model.MindMap{}, fmt.Errorf("inspect map path: %w", serr)
	}

	now := time.Now().UTC().Format(time.RFC3339)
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
