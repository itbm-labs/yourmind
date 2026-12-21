package vault

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
)

// ListTree scans the vault recursively and returns all folders and .ymind and legacy .ymind.json maps.
func (s *Service) ListTree(vaultID string) ([]model.TreeEntry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.listTreeLocked(vaultID)
}

func (s *Service) listTreeLocked(vaultID string) ([]model.TreeEntry, error) {
	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()

	total := 0
	return scanDirInRoot(r, "", 0, &total, maxScanDepth, maxScanEntries)
}

func scanDirInRoot(r *os.Root, relPrefix string, depth int, totalEntries *int, depthCap, entryCap int) ([]model.TreeEntry, error) {
	if depth >= depthCap || *totalEntries >= entryCap {
		return []model.TreeEntry{}, nil
	}

	dirName := "."
	if relPrefix != "" {
		dirName = filepath.FromSlash(relPrefix)
	}
	dirFile, err := r.Open(dirName)
	if err != nil {
		return nil, fmt.Errorf("read directory: %w", err)
	}
	dirEntries, err := dirFile.ReadDir(-1)
	_ = dirFile.Close()
	if err != nil {
		return nil, fmt.Errorf("read directory: %w", err)
	}

	slices.SortFunc(dirEntries, func(a, b os.DirEntry) int {
		return compareFold(a.Name(), b.Name())
	})

	var folders []model.TreeEntry
	var files []model.TreeEntry

	for _, entry := range dirEntries {
		if *totalEntries >= entryCap {
			break
		}
		name := entry.Name()
		// Hide dot-folders (.git, .obsidian, .DS_Store, etc.), temp atomic files, and symlinks.
		if strings.HasPrefix(name, ".") || strings.HasSuffix(strings.ToLower(name), ".tmp") || entry.Type()&os.ModeSymlink != 0 {
			continue
		}

		rel := path.Join(relPrefix, name)

		if entry.IsDir() {
			*totalEntries++
			var children []model.TreeEntry
			if depth+1 < depthCap && *totalEntries < entryCap {
				var cerr error
				children, cerr = scanDirInRoot(r, rel, depth+1, totalEntries, depthCap, entryCap)
				if cerr != nil {
					*totalEntries--
					continue
				}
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

		if entry.Type().IsRegular() && hasMapSuffix(name) {
			*totalEntries++
			display := stripMapSuffix(name)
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

	// Folders are already in order. Files need a second sort because their names lose the suffix.
	slices.SortFunc(files, func(a, b model.TreeEntry) int { return compareFold(a.Name, b.Name) })

	result := make([]model.TreeEntry, 0, len(folders)+len(files))
	result = append(result, folders...)
	result = append(result, files...)
	return result, nil
}

// compareFold orders names without regard to case, and falls back to an exact comparison for ties.
func compareFold(a, b string) int {
	return cmp.Or(strings.Compare(strings.ToLower(a), strings.ToLower(b)), strings.Compare(a, b))
}

// CreateFolder creates a new folder inside the specified parent folder ("" for vault root).
func (s *Service) CreateFolder(vaultID, parentRel, folderName string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer func() { _ = r.Close() }()

	cleanName, err := sanitiseSegment(folderName)
	if err != nil {
		return "", err
	}

	normParent, err := normaliseRelPath(parentRel)
	if err != nil {
		return "", err
	}
	if err := requireFolderInRoot(r, normParent, "parent"); err != nil {
		return "", err
	}

	rel := path.Join(normParent, cleanName)
	if err := checkNoSymlinksInRoot(r, rel); err != nil {
		return "", err
	}
	if _, err := r.Lstat(filepath.FromSlash(rel)); err == nil {
		return "", conflictError{msg: fmt.Sprintf("folder %q already exists", cleanName)}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("check folder: %w", err)
	}
	if err := r.Mkdir(filepath.FromSlash(rel), 0o755); err != nil {
		if errors.Is(err, os.ErrExist) {
			return "", conflictError{msg: fmt.Sprintf("folder %q already exists", cleanName)}
		}
		return "", fmt.Errorf("create folder: %w", err)
	}
	return rel, nil
}

// RenameEntry renames a folder or mind map file within its current parent folder.
// For map files, the .ymind (or legacy .ymind.json) suffix is preserved and the internal Title updated.
func (s *Service) RenameEntry(vaultID, relPath, newName string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer func() { _ = r.Close() }()

	normOld, err := normaliseRelPath(relPath)
	if err != nil {
		return "", err
	}
	if normOld == "" {
		return "", errors.New("cannot rename vault root")
	}
	if err := checkNoSymlinksInRoot(r, normOld); err != nil {
		return "", err
	}

	oldInfo, err := r.Lstat(filepath.FromSlash(normOld))
	if err != nil {
		return "", fmt.Errorf("source entry not found: %w", err)
	}
	if oldInfo.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("cannot rename symbolic link")
	}
	if !oldInfo.IsDir() && !hasMapSuffix(normOld) {
		return "", errors.New("only folders and " + model.MapFileSuffix + " files can be renamed")
	}

	var displayName, targetName string
	if oldInfo.IsDir() {
		if displayName, err = sanitiseSegment(newName); err != nil {
			return "", err
		}
		targetName = displayName
	} else {
		if displayName, err = sanitiseMapStem(newName); err != nil {
			return "", err
		}
		// Keep a suffix that the user typed. Otherwise keep the one that the file already has.
		suffix := model.MapSuffixOf(strings.TrimSpace(newName))
		if suffix == "" {
			suffix = model.MapSuffixOf(normOld)
		}
		targetName = displayName + suffix
	}

	normNew := path.Join(parentDir(normOld), targetName)
	if normNew == normOld {
		return normOld, nil
	}

	if _, err := normaliseRelPath(normNew); err != nil {
		return "", err
	}
	if err := checkNoSymlinksInRoot(r, normNew); err != nil {
		return "", err
	}

	if dstInfo, statErr := r.Lstat(filepath.FromSlash(normNew)); statErr == nil {
		// Allow case-only renames on case-insensitive filesystems when both paths refer to the exact same file.
		if !strings.EqualFold(normOld, normNew) || !os.SameFile(oldInfo, dstInfo) {
			return "", conflictError{msg: fmt.Sprintf("%q already exists in this folder", displayName)}
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return "", fmt.Errorf("check destination entry: %w", statErr)
	}

	if err := r.Rename(filepath.FromSlash(normOld), filepath.FromSlash(normNew)); err != nil {
		return "", fmt.Errorf("rename entry: %w", err)
	}

	// Keep the embedded map title in sync when renaming a compatible map file.
	if !oldInfo.IsDir() && hasMapSuffix(normNew) {
		if raw, rerr := readFileLimited(r, normNew, maxMapFileBytes); rerr == nil {
			var doc model.MindMap
			if json.Unmarshal(raw, &doc) == nil {
				appVer := s.currentAppVersion()
				compat := CheckMapCompatibility(doc.Version, doc.AppVersion, doc.MinAppVersion, appVer)
				if !IsWriteBlocked(compat) {
					doc.Title = stripMapSuffix(targetName)
					doc.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
					if doc.Version < model.CurrentSchemaVersion {
						doc, _ = MigrateMindMap(doc)
					}
					if appVer != "" {
						doc.AppVersion = appVer
					}
					if normalised, nerr := normaliseMindMap(doc, doc.Title, false); nerr == nil {
						_ = writeMapAtomicInRoot(r, normNew, normalised)
					}
				}
			}
		}
	}

	s.remapLastMapPrefix(resolvedID, normOld, normNew)
	return normNew, nil
}

// MoveEntry moves a folder or mind map file into targetFolderRel ("" for vault root).
func (s *Service) MoveEntry(vaultID, sourceRel, targetFolderRel string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer func() { _ = r.Close() }()

	normSrc, err := normaliseRelPath(sourceRel)
	if err != nil {
		return "", err
	}
	if normSrc == "" {
		return "", errors.New("cannot move vault root")
	}

	normTargetDir, err := normaliseRelPath(targetFolderRel)
	if err != nil {
		return "", err
	}

	if err := checkNoSymlinksInRoot(r, normSrc); err != nil {
		return "", err
	}
	srcInfo, err := r.Lstat(filepath.FromSlash(normSrc))
	if err != nil {
		return "", fmt.Errorf("source not found: %w", err)
	}
	if srcInfo.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("cannot move symbolic link")
	}
	if !srcInfo.IsDir() && !hasMapSuffix(normSrc) {
		return "", errors.New("only folders and " + model.MapFileSuffix + " files can be moved")
	}

	// Validate destination folder exists and is a directory (do not silently create missing folders).
	if err := requireFolderInRoot(r, normTargetDir, "destination"); err != nil {
		return "", err
	}

	// Prevent moving a folder inside itself or its descendants (including case-insensitive FS aliases).
	if srcInfo.IsDir() && normTargetDir != "" {
		if normTargetDir == normSrc || strings.HasPrefix(normTargetDir, normSrc+"/") {
			return "", errors.New("cannot move a folder into itself")
		}
		parts := strings.Split(normTargetDir, "/")
		for i := range parts {
			prefix := strings.Join(parts[:i+1], "/")
			if pInfo, perr := r.Lstat(filepath.FromSlash(prefix)); perr == nil && os.SameFile(srcInfo, pInfo) {
				return "", errors.New("cannot move a folder into itself")
			}
		}
	}

	baseName := path.Base(normSrc)
	normDst := path.Join(normTargetDir, baseName)
	if normDst == normSrc {
		return normSrc, nil
	}

	if err := checkNoSymlinksInRoot(r, normDst); err != nil {
		return "", err
	}

	if dstInfo, statErr := r.Lstat(filepath.FromSlash(normDst)); statErr == nil {
		if strings.EqualFold(normDst, normSrc) && os.SameFile(srcInfo, dstInfo) {
			return normSrc, nil
		}
		return "", conflictError{msg: fmt.Sprintf("an item named %q already exists in the destination folder", baseName)}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return "", fmt.Errorf("check destination: %w", statErr)
	}

	if err := r.Rename(filepath.FromSlash(normSrc), filepath.FromSlash(normDst)); err != nil {
		return "", fmt.Errorf("move entry: %w", err)
	}

	s.remapLastMapPrefix(resolvedID, normSrc, normDst)
	return normDst, nil
}

// DeleteEntry removes a file or folder (recursively) inside the vault.
func (s *Service) DeleteEntry(vaultID, relPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return err
	}
	defer func() { _ = r.Close() }()

	norm, err := normaliseRelPath(relPath)
	if err != nil {
		return err
	}
	if norm == "" {
		return errors.New("cannot delete vault root")
	}
	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return err
	}

	info, err := r.Lstat(filepath.FromSlash(norm))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return notFoundError{msg: fmt.Sprintf("entry %q not found", norm)}
		}
		return fmt.Errorf("inspect entry: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return errors.New("cannot delete symbolic link")
	}
	if !info.IsDir() && !hasMapSuffix(norm) {
		return errors.New("only folders and " + model.MapFileSuffix + " files can be deleted")
	}

	if err := r.RemoveAll(filepath.FromSlash(norm)); err != nil {
		return fmt.Errorf("delete entry: %w", err)
	}

	_ = s.store.Update(func(cfg *model.AppConfig) error {
		last := cfg.LastMapByVault[resolvedID]
		if last == norm || strings.HasPrefix(last, norm+"/") {
			delete(cfg.LastMapByVault, resolvedID)
		}
		return nil
	})
	return nil
}

func hasAnyMap(entries []model.TreeEntry) bool {
	return slices.ContainsFunc(entries, func(e model.TreeEntry) bool {
		return !e.IsDir || hasAnyMap(e.Children)
	})
}
