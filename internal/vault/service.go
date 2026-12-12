package vault

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/version"
)

const (
	maxMapFileBytes       = 10 << 20 // 10 MiB
	maxScanDepth          = 64
	maxScanEntries        = 20000
	maxTreeDepth          = 256
	maxNodeCount          = 25000
	maxDedupAttempts      = 10000
	maxSegmentBytes       = 180
	maxCustomPalette      = 64
	maxNodeNoteBytes      = 200 << 10 // 200 KiB per node Markdown note
	maxNodeLinks          = 100
	maxNodeAttachments    = 100
	maxLinkURLBytes       = 4096
	maxLinkTitleBytes     = 240
	maxAttachmentBytes    = 50 << 20 // 50 MiB from local file chooser
	maxAttachmentRPCBytes = 25 << 20 // 25 MiB via drag/drop or clipboard paste
	maxPreviewImageBytes  = 10 << 20 // 10 MiB inline thumbnail/lightbox preview
)

var hexColorRe = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

type conflictError struct {
	msg string
}

func (e conflictError) Error() string { return e.msg }
func (e conflictError) Unwrap() error { return os.ErrExist }

type notFoundError struct {
	msg string
}

func (e notFoundError) Error() string { return e.msg }
func (e notFoundError) Unwrap() error { return os.ErrNotExist }

// Service implements all local vault and folder-based mind map operations.
// It contains zero AI, cloud, or network logic: every operation reads and writes
// plain files directly within registered local vault folders.
type Service struct {
	mu           sync.RWMutex
	store        *config.Store
	appVersionFn func() string
}

// NewService constructs a vault service backed by the given local config store.
func NewService(store *config.Store) *Service {
	return &Service{
		store: store,
	}
}

// SetAppVersionProvider overrides the version string stamped into saved mind maps
// and used for version compatibility checks (primarily for tests).
func (s *Service) SetAppVersionProvider(fn func() string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.appVersionFn = fn
}

func (s *Service) currentAppVersion() string {
	if s.appVersionFn != nil {
		return s.appVersionFn()
	}
	return version.Current()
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
		Vaults:                  vaults,
		ActiveVaultID:           cfg.ActiveVaultID,
		LastMapPath:             cfg.LastMapByVault[cfg.ActiveVaultID],
		ColorMode:               cfg.ColorMode,
		RuntimeMode:             "desktop",
		HomeDir:                 homeDir,
		AppVersion:              s.currentAppVersion(),
		AutoCheckUpdates:        cfg.AutoCheckUpdatesEnabled(),
		SkippedVersion:          cfg.SkippedVersion,
		DismissedObsidianVaults: cfg.DismissedObsidianVaults,
	}
}

// DismissObsidianPrompt records a vault path so YourMind stops showing the inline
// Obsidian plugin install/upgrade prompt banner for that vault.
func (s *Service) DismissObsidianPrompt(rawVaultPath string) error {
	clean := canonicaliseExistingDir(strings.TrimSpace(rawVaultPath))
	if clean == "" {
		return errors.New("vault path cannot be empty")
	}
	return s.store.Update(func(cfg *model.AppConfig) error {
		for _, existing := range cfg.DismissedObsidianVaults {
			if canonicaliseExistingDir(existing) == clean {
				return nil
			}
		}
		cfg.DismissedObsidianVaults = append(cfg.DismissedObsidianVaults, clean)
		return nil
	})
}

// SetColorMode saves the preferred theme mode ("light", "dark", or "system").
func (s *Service) SetColorMode(mode string) error {
	if !model.IsValidColorMode(mode) {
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
	s.mu.Lock()
	defer s.mu.Unlock()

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

	canonical := canonicaliseExistingDir(cleaned)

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
			if canonicaliseExistingDir(cfg.Vaults[i].Path) == canonical {
				if strings.TrimSpace(name) != "" {
					cfg.Vaults[i].Name = vaultName
				}
				cfg.Vaults[i].Path = canonical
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
			Path:       canonical,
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
		tree, terr := s.listTreeLocked(result.ID)
		if terr == nil && !hasAnyMap(tree) {
			_ = s.seedWelcomeMapsLocked(result.ID)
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
		return notFoundError{msg: fmt.Sprintf("vault %q not found", vaultID)}
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

// RemoveVault unregisters a vault from YourMind without deleting any files on disk.
func (s *Service) RemoveVault(vaultID string) (model.AppState, error) {
	s.mu.Lock()
	err := s.store.Update(func(cfg *model.AppConfig) error {
		idx := -1
		for i, v := range cfg.Vaults {
			if v.ID == vaultID {
				idx = i
				break
			}
		}
		if idx == -1 {
			return notFoundError{msg: fmt.Sprintf("vault %q not found", vaultID)}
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
	s.mu.Unlock()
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
		return notFoundError{msg: fmt.Sprintf("vault %q not found", vaultID)}
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

// ListTree scans the vault recursively and returns all folders and .ymind.json maps.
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
	defer r.Close()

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

	sort.Slice(dirEntries, func(i, j int) bool {
		li := strings.ToLower(dirEntries[i].Name())
		lj := strings.ToLower(dirEntries[j].Name())
		if li != lj {
			return li < lj
		}
		return dirEntries[i].Name() < dirEntries[j].Name()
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

		rel := name
		if relPrefix != "" {
			rel = path.Join(relPrefix, name)
		}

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

	sort.Slice(folders, func(i, j int) bool {
		li := strings.ToLower(folders[i].Name)
		lj := strings.ToLower(folders[j].Name)
		if li != lj {
			return li < lj
		}
		return folders[i].Name < folders[j].Name
	})
	sort.Slice(files, func(i, j int) bool {
		li := strings.ToLower(files[i].Name)
		lj := strings.ToLower(files[j].Name)
		if li != lj {
			return li < lj
		}
		return files[i].Name < files[j].Name
	})

	result := make([]model.TreeEntry, 0, len(folders)+len(files))
	result = append(result, folders...)
	result = append(result, files...)
	return result, nil
}

// CreateFolder creates a new folder inside the specified parent folder ("" for vault root).
func (s *Service) CreateFolder(vaultID, parentRel, folderName string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer r.Close()

	cleanName, err := sanitiseSegment(folderName)
	if err != nil {
		return "", err
	}

	normParent, err := normaliseRelPath(parentRel)
	if err != nil {
		return "", err
	}
	if normParent != "" {
		if err := checkNoSymlinksInRoot(r, normParent); err != nil {
			return "", err
		}
		pInfo, err := r.Lstat(filepath.FromSlash(normParent))
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return "", notFoundError{msg: fmt.Sprintf("parent folder %q not found", normParent)}
			}
			return "", fmt.Errorf("inspect parent folder: %w", err)
		}
		if pInfo.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("parent folder cannot be a symbolic link")
		}
		if !pInfo.IsDir() {
			return "", errors.New("parent path is not a folder")
		}
	}

	rel := cleanName
	if normParent != "" {
		rel = path.Join(normParent, cleanName)
	}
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
	defer r.Close()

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

	safeBase, err := sanitiseSegment(displayTitle)
	if err != nil {
		safeBase = "Untitled map"
	}
	if stripped := stripAllMapSuffixes(safeBase); stripped != safeBase {
		if resanitised, serr := sanitiseSegment(stripped); serr == nil {
			safeBase = resanitised
		} else {
			safeBase = "Untitled map"
		}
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
	fileName := safeBase + model.MapFileSuffix
	relPath := fileName
	if parentRel != "" {
		relPath = path.Join(parentRel, fileName)
	}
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
		fileName = fmt.Sprintf("%s %d%s", safeBase, n, model.MapFileSuffix)
		relPath = fileName
		if parentRel != "" {
			relPath = path.Join(parentRel, fileName)
		}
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
	defer r.Close()

	norm, err := normaliseRelPath(relPath)
	if err != nil {
		return model.OpenMapResponse{}, err
	}
	if norm == "" {
		return model.OpenMapResponse{}, errors.New("map path cannot be empty")
	}
	if !hasMapSuffix(norm) {
		return model.OpenMapResponse{}, errors.New("map path must end with " + model.MapFileSuffix + " or " + model.LegacyMapFileSuffix)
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
	defer r.Close()

	norm, err := normaliseRelPath(relPath)
	if err != nil {
		return model.MindMap{}, err
	}
	if norm == "" {
		return model.MindMap{}, errors.New("map path cannot be empty")
	}
	if !hasMapSuffix(norm) {
		return model.MindMap{}, errors.New("map path must end with " + model.MapFileSuffix + " or " + model.LegacyMapFileSuffix)
	}
	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return model.MindMap{}, err
	}

	// Ensure parent folder exists and is a real directory (do not resurrect deleted folders).
	parentRel := path.Dir(norm)
	if parentRel != "." && parentRel != "" {
		pInfo, perr := r.Lstat(filepath.FromSlash(parentRel))
		if perr != nil {
			if errors.Is(perr, os.ErrNotExist) {
				return model.MindMap{}, notFoundError{msg: fmt.Sprintf("parent folder %q not found", parentRel)}
			}
			return model.MindMap{}, fmt.Errorf("inspect parent folder: %w", perr)
		}
		if pInfo.Mode()&os.ModeSymlink != 0 {
			return model.MindMap{}, errors.New("parent folder cannot be a symbolic link")
		}
		if !pInfo.IsDir() {
			return model.MindMap{}, errors.New("parent path is not a folder")
		}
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

// RenameEntry renames a folder or mind map file within its current parent folder.
// For map files, the .ymind (or legacy .ymind.json) suffix is preserved and the internal Title updated.
func (s *Service) RenameEntry(vaultID, relPath, newName string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer r.Close()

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

	var targetName string
	var displayName string
	if oldInfo.IsDir() {
		cleanName, err := sanitiseSegment(newName)
		if err != nil {
			return "", err
		}
		targetName = cleanName
		displayName = cleanName
	} else {
		trimmed := strings.TrimSpace(newName)
		existingSuffix := model.MapSuffixOf(normOld)
		if existingSuffix == "" {
			existingSuffix = model.MapFileSuffix
		}
		if hasMapSuffix(trimmed) {
			rawStem := stripAllMapSuffixes(trimmed)
			rawSuffix := model.MapSuffixOf(trimmed)
			cleanStem, err := sanitiseSegment(rawStem)
			if err != nil {
				return "", err
			}
			if stripped := stripAllMapSuffixes(cleanStem); stripped != cleanStem {
				cleanStem, err = sanitiseSegment(stripped)
				if err != nil {
					return "", err
				}
			}
			targetName = cleanStem + rawSuffix
			displayName = cleanStem
		} else {
			cleanStem, err := sanitiseSegment(trimmed)
			if err != nil {
				return "", err
			}
			if stripped := stripAllMapSuffixes(cleanStem); stripped != cleanStem {
				cleanStem, err = sanitiseSegment(stripped)
				if err != nil {
					return "", err
				}
			}
			targetName = cleanStem + existingSuffix
			displayName = cleanStem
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

	if _, err := normaliseRelPath(normNew); err != nil {
		return "", err
	}
	if err := checkNoSymlinksInRoot(r, normNew); err != nil {
		return "", err
	}

	if dstInfo, statErr := r.Lstat(filepath.FromSlash(normNew)); statErr == nil {
		// Allow case-only renames on case-insensitive filesystems when both paths refer to the exact same file.
		if !(strings.EqualFold(normOld, normNew) && os.SameFile(oldInfo, dstInfo)) {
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
	defer r.Close()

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
	if err := checkNoSymlinksInRoot(r, normTargetDir); err != nil {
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
	if normTargetDir != "" {
		dstDirInfo, derr := r.Lstat(filepath.FromSlash(normTargetDir))
		if derr != nil {
			if errors.Is(derr, os.ErrNotExist) {
				return "", notFoundError{msg: fmt.Sprintf("destination folder %q not found", normTargetDir)}
			}
			return "", fmt.Errorf("inspect destination folder: %w", derr)
		}
		if dstDirInfo.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("destination folder cannot be a symbolic link")
		}
		if !dstDirInfo.IsDir() {
			return "", errors.New("destination path is not a folder")
		}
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
	normDst := baseName
	if normTargetDir != "" {
		normDst = path.Join(normTargetDir, baseName)
	}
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
	parent := path.Dir(loaded.Path)
	if parent == "." {
		parent = ""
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
	return s.createMapLocked(vaultID, parent, copyTitle, &copyDoc)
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

// DeleteEntry removes a file or folder (recursively) inside the vault.
func (s *Service) DeleteEntry(vaultID, relPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	resolvedID, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return err
	}
	defer r.Close()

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

// ValidateExternalURL validates that rawURL is a safe external link (http, https, or mailto)
// without control characters or disallowed schemes (such as javascript:, file:, or data:).
func ValidateExternalURL(rawURL string) (string, error) {
	if strings.ContainsRune(rawURL, '\x00') {
		return "", errors.New("link URL contains invalid NUL byte")
	}
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("link URL cannot be empty")
	}
	if len(trimmed) > maxLinkURLBytes {
		return "", fmt.Errorf("link URL exceeds maximum length of %d bytes", maxLinkURLBytes)
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			return "", errors.New("link URL contains invalid whitespace or control characters")
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid link URL: %w", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	switch scheme {
	case "http", "https":
		if strings.TrimSpace(parsed.Host) == "" {
			return "", errors.New("link URL must include a host")
		}
	case "mailto":
		if strings.TrimSpace(parsed.Opaque) == "" {
			return "", errors.New("mailto link must include an email address")
		}
	default:
		return "", fmt.Errorf("unsupported link scheme %q (only http, https, and mailto are allowed)", parsed.Scheme)
	}
	return trimmed, nil
}

// NormaliseAttachmentPath validates that rel points to a single regular file directly inside
// the vault's .yourmind/attachments directory, rejecting traversal, symlinks, dot-files, and .tmp files.
func NormaliseAttachmentPath(rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", errors.New("invalid attachment path: contains NUL byte")
	}
	trimmed := strings.TrimSpace(rel)
	if trimmed == "" {
		return "", errors.New("attachment path cannot be empty")
	}
	replaced := strings.ReplaceAll(trimmed, "\\", "/")
	if strings.HasPrefix(replaced, "/") || filepath.IsAbs(trimmed) {
		return "", errors.New("attachment path must be relative to vault root")
	}
	prefix := model.AttachmentsDirRel + "/"
	if !strings.HasPrefix(replaced, prefix) {
		return "", fmt.Errorf("attachment path must reside inside %s/", model.AttachmentsDirRel)
	}
	fileName := strings.TrimPrefix(replaced, prefix)
	if fileName == "" || strings.Contains(fileName, "/") {
		return "", errors.New("attachment path must reference a single file inside the attachments folder")
	}
	if fileName == "." || fileName == ".." || strings.HasPrefix(fileName, ".") {
		return "", errors.New("invalid attachment filename")
	}
	if strings.HasSuffix(strings.ToLower(fileName), ".tmp") {
		return "", errors.New("temporary files are not valid attachments")
	}
	if len(fileName) > maxSegmentBytes {
		return "", errors.New("attachment filename is too long")
	}
	for _, r := range fileName {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("attachment filename contains control characters")
		}
	}
	joined := prefix + fileName
	if !filepath.IsLocal(filepath.FromSlash(joined)) {
		return "", errors.New("invalid attachment path outside vault directory")
	}
	return joined, nil
}

// AddAttachmentFromPath copies an existing local file into the vault's .yourmind/attachments folder.
func (s *Service) AddAttachmentFromPath(vaultID, sourceAbsPath string) (model.NodeAttachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if strings.ContainsRune(sourceAbsPath, '\x00') {
		return model.NodeAttachment{}, errors.New("file path contains invalid NUL byte")
	}
	cleaned := strings.TrimSpace(sourceAbsPath)
	if cleaned == "" {
		return model.NodeAttachment{}, errors.New("file path cannot be empty")
	}

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.NodeAttachment{}, err
	}
	defer r.Close()

	src, err := os.Open(cleaned)
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("open source file: %w", err)
	}
	defer src.Close()

	info, err := src.Stat()
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("inspect source file: %w", err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		return model.NodeAttachment{}, errors.New("only regular files can be attached")
	}
	if info.Size() > maxAttachmentBytes {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum attachment size of %d MiB", maxAttachmentBytes>>20)
	}

	return writeAttachmentAtomicInRoot(r, filepath.Base(cleaned), src, maxAttachmentBytes)
}

// AddAttachmentBytes writes a base64-encoded file payload (e.g. from drag-and-drop or clipboard paste)
// into the vault's .yourmind/attachments folder.
func (s *Service) AddAttachmentBytes(vaultID, fileName, dataBase64 string) (model.NodeAttachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.NodeAttachment{}, err
	}
	defer r.Close()

	cleanB64 := strings.TrimSpace(dataBase64)
	if base64.StdEncoding.DecodedLen(len(cleanB64)) > maxAttachmentRPCBytes+4 {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum upload size of %d MiB", maxAttachmentRPCBytes>>20)
	}
	decoded, err := base64.StdEncoding.DecodeString(cleanB64)
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("decode attachment data: %w", err)
	}
	if int64(len(decoded)) > maxAttachmentRPCBytes {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum upload size of %d MiB", maxAttachmentRPCBytes>>20)
	}

	return writeAttachmentAtomicInRoot(r, fileName, bytes.NewReader(decoded), maxAttachmentRPCBytes)
}

// ReadAttachmentPreview checks whether an attachment exists inside the vault and returns its metadata
// plus an inline data URL when the file is a previewable image within the preview size limit.
func (s *Service) ReadAttachmentPreview(vaultID, relPath string) (model.AttachmentPreview, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	norm, err := NormaliseAttachmentPath(relPath)
	if err != nil {
		return model.AttachmentPreview{}, err
	}

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.AttachmentPreview{}, err
	}
	defer r.Close()

	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return model.AttachmentPreview{}, err
	}

	f, err := r.Open(filepath.FromSlash(norm))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return model.AttachmentPreview{Exists: false}, nil
		}
		return model.AttachmentPreview{}, fmt.Errorf("open attachment: %w", err)
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		return model.AttachmentPreview{}, fmt.Errorf("inspect attachment: %w", err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		return model.AttachmentPreview{Exists: false}, nil
	}

	var head [512]byte
	n, rerr := f.Read(head[:])
	if rerr != nil && !errors.Is(rerr, io.EOF) {
		return model.AttachmentPreview{}, fmt.Errorf("read attachment header: %w", rerr)
	}
	mimeType := detectAttachmentMime(path.Base(norm), head[:n])

	preview := model.AttachmentPreview{
		Exists:   true,
		MimeType: mimeType,
		Size:     info.Size(),
	}

	if isPreviewableImageMime(mimeType) && info.Size() <= maxPreviewImageBytes {
		rest, err := io.ReadAll(io.LimitReader(f, maxPreviewImageBytes-int64(n)+1))
		if err != nil {
			return model.AttachmentPreview{}, fmt.Errorf("read attachment image: %w", err)
		}
		if int64(n)+int64(len(rest)) <= maxPreviewImageBytes {
			full := make([]byte, n+len(rest))
			copy(full, head[:n])
			copy(full[n:], rest)
			preview.DataURL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(full)
		}
	}

	return preview, nil
}

// ResolveAttachmentPath validates a vault-relative attachment path and returns its canonical
// absolute path on disk after verifying it is a regular file contained inside the vault root.
func (s *Service) ResolveAttachmentPath(vaultID, relPath string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	norm, err := NormaliseAttachmentPath(relPath)
	if err != nil {
		return "", err
	}

	_, canonRoot, err := s.resolveVault(vaultID)
	if err != nil {
		return "", err
	}
	r, err := os.OpenRoot(canonRoot)
	if err != nil {
		return "", fmt.Errorf("open vault root: %w", err)
	}
	defer r.Close()

	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return "", err
	}

	fi, err := r.Lstat(filepath.FromSlash(norm))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", notFoundError{msg: fmt.Sprintf("attachment %q not found in vault", path.Base(norm))}
		}
		return "", fmt.Errorf("inspect attachment: %w", err)
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("symbolic links inside vault are not allowed")
	}
	if fi.IsDir() || !fi.Mode().IsRegular() {
		return "", errors.New("attachment path is not a regular file")
	}

	abs := filepath.Clean(filepath.Join(canonRoot, filepath.FromSlash(norm)))
	if !isPathWithinRoot(canonRoot, abs) {
		return "", errors.New("attachment path escapes vault directory")
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("resolve attachment path: %w", err)
	}
	resolved = filepath.Clean(resolved)
	if !isPathWithinRoot(canonRoot, resolved) {
		return "", errors.New("attachment path escapes vault directory")
	}
	return resolved, nil
}

func ensureAttachmentsDirInRoot(r *os.Root) error {
	return ensureDirInRoot(r, model.AttachmentsDirRel)
}

func buildAttachmentFilename(origName string) (displayName string, stem string, ext string) {
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(origName), "\\", "/"))
	base = strings.TrimSpace(stripControlChars(base))
	if base == "" || base == "." || base == ".." || base == "/" {
		base = "attachment"
	}

	rawExt := filepath.Ext(base)
	rawStem := strings.TrimSuffix(base, rawExt)
	if isSafeAttachmentExt(rawExt) {
		ext = strings.ToLower(rawExt)
	} else {
		rawStem = base
	}

	cleanStem, err := sanitiseSegment(rawStem)
	if err != nil {
		cleanStem = "attachment"
	}
	const maxStemBytes = 110
	if len(cleanStem) > maxStemBytes {
		cleanStem = trimDotsAndSpaces(truncateUTF8Bytes(cleanStem, maxStemBytes))
		if cleanStem == "" {
			cleanStem = "attachment"
		}
	}

	displayName = base
	if len(displayName) > maxSegmentBytes {
		displayName = truncateUTF8Bytes(displayName, maxSegmentBytes)
	}
	return displayName, cleanStem, ext
}

func isSafeAttachmentExt(ext string) bool {
	if len(ext) < 2 || len(ext) > 16 || ext[0] != '.' {
		return false
	}
	if strings.EqualFold(ext, ".tmp") {
		return false
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func detectAttachmentMime(fileName string, header []byte) string {
	ext := strings.ToLower(filepath.Ext(fileName))
	switch ext {
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".pdf":
		return "application/pdf"
	case ".md", ".markdown":
		return "text/markdown"
	case ".json":
		return "application/json"
	case ".txt":
		return "text/plain"
	case ".csv":
		return "text/csv"
	}
	if ext != "" {
		if byExt := mime.TypeByExtension(ext); byExt != "" {
			if semi := strings.IndexByte(byExt, ';'); semi >= 0 {
				byExt = strings.TrimSpace(byExt[:semi])
			}
			if byExt != "" {
				return byExt
			}
		}
	}
	if len(header) > 0 {
		detected := http.DetectContentType(header)
		if semi := strings.IndexByte(detected, ';'); semi >= 0 {
			detected = strings.TrimSpace(detected[:semi])
		}
		if detected != "" {
			return detected
		}
	}
	return "application/octet-stream"
}

func isPreviewableImageMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/svg+xml":
		return true
	default:
		return false
	}
}

func writeAttachmentAtomicInRoot(r *os.Root, origName string, src io.Reader, maxBytes int64) (model.NodeAttachment, error) {
	if err := ensureAttachmentsDirInRoot(r); err != nil {
		return model.NodeAttachment{}, fmt.Errorf("prepare attachments folder: %w", err)
	}

	displayName, stem, ext := buildAttachmentFilename(origName)

	var head [512]byte
	headN, headErr := io.ReadFull(src, head[:])
	if headErr != nil && !errors.Is(headErr, io.EOF) && !errors.Is(headErr, io.ErrUnexpectedEOF) {
		return model.NodeAttachment{}, fmt.Errorf("read attachment data: %w", headErr)
	}
	headerSlice := head[:headN]
	mimeType := detectAttachmentMime(displayName, headerSlice)

	var tmpFile *os.File
	var tmpRel string
	for attempt := 0; attempt < 32; attempt++ {
		tmpRel = path.Join(model.AttachmentsDirRel, fmt.Sprintf(".ymind-att-%s.tmp", randHex(8)))
		var oerr error
		tmpFile, oerr = r.OpenFile(filepath.FromSlash(tmpRel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if oerr == nil {
			break
		}
		if !errors.Is(oerr, os.ErrExist) {
			return model.NodeAttachment{}, fmt.Errorf("create temp attachment file: %w", oerr)
		}
	}
	if tmpFile == nil {
		return model.NodeAttachment{}, errors.New("create temp attachment file: could not allocate unique temp filename")
	}

	cleanup := true
	defer func() {
		if cleanup {
			_ = r.Remove(filepath.FromSlash(tmpRel))
		}
	}()

	var written int64
	if headN > 0 {
		if int64(headN) > maxBytes {
			_ = tmpFile.Close()
			return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum attachment size of %d MiB", maxBytes>>20)
		}
		n, err := tmpFile.Write(headerSlice)
		if err != nil {
			_ = tmpFile.Close()
			return model.NodeAttachment{}, fmt.Errorf("write attachment: %w", err)
		}
		written += int64(n)
	}

	if headErr == nil {
		remaining := maxBytes - written
		copied, err := io.Copy(tmpFile, io.LimitReader(src, remaining+1))
		if err != nil {
			_ = tmpFile.Close()
			return model.NodeAttachment{}, fmt.Errorf("write attachment: %w", err)
		}
		written += copied
		if written > maxBytes {
			_ = tmpFile.Close()
			return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum attachment size of %d MiB", maxBytes>>20)
		}
	}

	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return model.NodeAttachment{}, fmt.Errorf("sync attachment file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return model.NodeAttachment{}, fmt.Errorf("close attachment file: %w", err)
	}

	var destRel string
	for attempt := 0; attempt < 64; attempt++ {
		candidateName := fmt.Sprintf("%s-%s%s", stem, randHex(4), ext)
		candidateRel := path.Join(model.AttachmentsDirRel, candidateName)
		_, lerr := r.Lstat(filepath.FromSlash(candidateRel))
		if errors.Is(lerr, os.ErrNotExist) {
			destRel = candidateRel
			break
		}
		if lerr != nil {
			return model.NodeAttachment{}, fmt.Errorf("check attachment destination: %w", lerr)
		}
	}
	if destRel == "" {
		return model.NodeAttachment{}, errors.New("could not allocate unique attachment filename")
	}

	if err := r.Rename(filepath.FromSlash(tmpRel), filepath.FromSlash(destRel)); err != nil {
		return model.NodeAttachment{}, fmt.Errorf("commit attachment file: %w", err)
	}
	cleanup = false

	return model.NodeAttachment{
		ID:       "att_" + shortID(),
		Name:     displayName,
		Path:     destRel,
		MimeType: mimeType,
		Size:     written,
		AddedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (s *Service) seedWelcomeMapsLocked(vaultID string) error {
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
						{
							ID:   "n_v4",
							Text: "Node details (Ctrl+Enter)",
							Note: "### Rich node details\n\nAttach **Markdown notes**, reference links, and local files to any node without cluttering your mind map.\n\n- [x] Full Markdown formatting & checklists\n- [x] Clickable web links\n- [ ] Drag & drop local attachments into your vault",
							Links: []model.NodeLink{
								{
									ID:    "lnk_welcome",
									Title: "Markdown Guide",
									URL:   "https://www.markdownguide.org/basic-syntax/",
								},
							},
						},
					},
				},
			},
		},
	}

	welcomeCreated, err := s.createMapLocked(vaultID, "Getting Started", "Welcome to YourMind", welcome)
	if err != nil {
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
	_, _ = s.createMapLocked(vaultID, "Projects", "Project Plan", roadmap)
	// Point last opened map back to the actual Welcome map path.
	s.rememberLastMap(vaultID, welcomeCreated.Path)
	return nil
}

func (s *Service) resolveVault(vaultID string) (string, string, error) {
	cfg := s.store.Snapshot()
	if vaultID == "" {
		vaultID = cfg.ActiveVaultID
	}
	for _, v := range cfg.Vaults {
		if v.ID == vaultID {
			if !dirExists(v.Path) {
				return "", "", fmt.Errorf("vault folder %q does not exist on disk", v.Path)
			}
			return v.ID, canonicaliseExistingDir(v.Path), nil
		}
	}
	return "", "", errors.New("no active vault selected")
}

func (s *Service) openVaultRoot(vaultID string) (string, *os.Root, error) {
	resolvedID, rootPath, err := s.resolveVault(vaultID)
	if err != nil {
		return "", nil, err
	}
	r, err := os.OpenRoot(rootPath)
	if err != nil {
		return "", nil, fmt.Errorf("open vault root: %w", err)
	}
	return resolvedID, r, nil
}

func (s *Service) rememberLastMap(vaultID, relPath string) {
	snap := s.store.Snapshot()
	id := vaultID
	if id == "" {
		id = snap.ActiveVaultID
	}
	if id == "" || !hasVaultID(snap.Vaults, id) || snap.LastMapByVault[id] == relPath {
		return
	}
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		targetID := vaultID
		if targetID == "" {
			targetID = cfg.ActiveVaultID
		}
		if targetID == "" || !hasVaultID(cfg.Vaults, targetID) {
			return nil
		}
		if cfg.LastMapByVault == nil {
			cfg.LastMapByVault = map[string]string{}
		}
		cfg.LastMapByVault[targetID] = relPath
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

func hasVaultID(vaults []model.VaultInfo, id string) bool {
	for _, v := range vaults {
		if v.ID == id {
			return true
		}
	}
	return false
}

func readFileLimited(r *os.Root, relPath string, maxBytes int64) ([]byte, error) {
	f, err := r.Open(filepath.FromSlash(relPath))
	if err != nil {
		return nil, err
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("path is a directory, not a file")
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("path is not a regular file")
	}
	if info.Size() > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum allowed size of %d bytes", maxBytes)
	}

	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum allowed size of %d bytes", maxBytes)
	}
	return raw, nil
}

func writeMapAtomicInRoot(r *os.Root, relPath string, doc model.MindMap) error {
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("encode map json: %w", err)
	}
	raw = append(raw, '\n')

	dirRel := path.Dir(relPath)
	var f *os.File
	var tmpRel string
	for attempt := 0; attempt < 32; attempt++ {
		tmpName := fmt.Sprintf(".ymind-%s.tmp", randHex(8))
		if dirRel == "." || dirRel == "" {
			tmpRel = tmpName
		} else {
			tmpRel = path.Join(dirRel, tmpName)
		}
		var oerr error
		f, oerr = r.OpenFile(filepath.FromSlash(tmpRel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if oerr == nil {
			break
		}
		if !errors.Is(oerr, os.ErrExist) {
			return fmt.Errorf("create temp map file: %w", oerr)
		}
	}
	if f == nil {
		return errors.New("create temp map file: could not allocate unique temp filename")
	}

	cleanup := true
	defer func() {
		if cleanup {
			_ = r.Remove(filepath.FromSlash(tmpRel))
		}
	}()

	if _, err := f.Write(raw); err != nil {
		_ = f.Close()
		return fmt.Errorf("write temp map file: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return fmt.Errorf("sync temp map file: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close temp map file: %w", err)
	}
	if err := r.Rename(filepath.FromSlash(tmpRel), filepath.FromSlash(relPath)); err != nil {
		return fmt.Errorf("commit map file: %w", err)
	}
	cleanup = false
	return nil
}

func checkNoSymlinksInRoot(r *os.Root, normRel string) error {
	if normRel == "" {
		return nil
	}
	parts := strings.Split(normRel, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		fi, err := r.Lstat(filepath.FromSlash(prefix))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("invalid path %q: %w", normRel, err)
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return errors.New("symbolic links inside vault are not allowed")
		}
	}
	return nil
}

func ensureDirInRoot(r *os.Root, dirRel string) error {
	if dirRel == "" {
		return nil
	}
	parts := strings.Split(dirRel, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		osPrefix := filepath.FromSlash(prefix)
		fi, err := r.Lstat(osPrefix)
		if errors.Is(err, os.ErrNotExist) {
			if mkErr := r.Mkdir(osPrefix, 0o755); mkErr != nil {
				return mkErr
			}
			continue
		}
		if err != nil {
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return errors.New("symbolic links inside vault are not allowed")
		}
		if !fi.IsDir() {
			return errors.New("parent path is not a folder")
		}
	}
	return nil
}

func normaliseMindMap(doc model.MindMap, fallbackTitle string, rejectNilRoot bool) (model.MindMap, error) {
	if doc.Version <= 0 {
		doc.Version = model.CurrentSchemaVersion
	}
	normaliseSettings(&doc.Settings)

	if doc.Root == nil {
		if rejectNilRoot {
			return model.MindMap{}, errors.New("map root node is required")
		}
		rootText := strings.TrimSpace(doc.Title)
		if rootText == "" {
			rootText = strings.TrimSpace(fallbackTitle)
		}
		if rootText == "" {
			rootText = "Untitled map"
		}
		doc.Root = &model.Node{
			ID:       "root",
			Text:     rootText,
			Children: []*model.Node{},
		}
	}

	nodeCount := 0
	seenIDs := make(map[string]struct{})
	cleanRoot, err := cloneAndValidateNode(doc.Root, 0, &nodeCount, seenIDs)
	if err != nil {
		return model.MindMap{}, err
	}
	sanitiseNodeLinks(cleanRoot)
	doc.Root = cleanRoot
	return doc, nil
}

// sanitiseNodeLinks validates all LinkTo symlink references in root:
//   - resolves transitive chains (a -> b -> c becomes a -> c)
//   - strips links targeting non-existent nodes, the root node, self, or any ancestor
//   - rejects links that would introduce a cycle across parent-child + link edges
//   - clears stored Children on valid link nodes (children mirror the canonical target)
//     and refreshes the cached Text label from the canonical target
func sanitiseNodeLinks(root *model.Node) {
	if root == nil {
		return
	}
	byID := make(map[string]*model.Node)
	order := make([]*model.Node, 0)
	var index func(n *model.Node)
	index = func(n *model.Node) {
		if n == nil {
			return
		}
		byID[n.ID] = n
		order = append(order, n)
		for _, child := range n.Children {
			index(child)
		}
	}
	index(root)

	// Root cannot itself be a linked alias.
	root.LinkTo = ""

	// Snapshot original LinkTo values before clearing so chain resolution sees every link regardless of traversal order.
	origLinks := make(map[string]string)
	for _, n := range order {
		if n.ID != root.ID && n.LinkTo != "" {
			origLinks[n.ID] = n.LinkTo
		}
		n.LinkTo = ""
	}
	if len(origLinks) == 0 {
		return
	}

	// Collect candidate canonical targets, flattening link chains safely.
	rawTargets := make(map[string]string, len(origLinks))
	for _, n := range order {
		start, hasLink := origLinks[n.ID]
		if !hasLink {
			continue
		}
		cur := start
		seen := map[string]struct{}{n.ID: {}}
		for {
			if _, loop := seen[cur]; loop {
				cur = ""
				break
			}
			seen[cur] = struct{}{}
			target, ok := byID[cur]
			if !ok || target.ID == root.ID {
				cur = ""
				break
			}
			next, isLink := origLinks[target.ID]
			if !isLink {
				break
			}
			cur = next
		}
		rawTargets[n.ID] = cur
	}

	// Accept links greedily only when target cannot reach node via children or accepted links.
	var canReach func(fromID, goalID string, visited map[string]struct{}) bool
	canReach = func(fromID, goalID string, visited map[string]struct{}) bool {
		if fromID == goalID {
			return true
		}
		if _, seen := visited[fromID]; seen {
			return false
		}
		visited[fromID] = struct{}{}
		node, ok := byID[fromID]
		if !ok {
			return false
		}
		if node.LinkTo != "" {
			return canReach(node.LinkTo, goalID, visited)
		}
		for _, child := range node.Children {
			if canReach(child.ID, goalID, visited) {
				return true
			}
		}
		return false
	}

	for _, n := range order {
		targetID := rawTargets[n.ID]
		if targetID == "" {
			continue
		}
		target, ok := byID[targetID]
		if !ok || target.ID == n.ID || target.LinkTo != "" {
			continue
		}
		if canReach(target.ID, n.ID, make(map[string]struct{})) {
			continue
		}
		n.LinkTo = target.ID
		n.Text = target.Text
		n.Note = ""
		n.Links = nil
		n.Attachments = nil
		n.Children = nil
	}
}

func normaliseSettings(s *model.MapSettings) {
	defaults := model.DefaultMapSettings()
	switch s.Layout {
	case "mindmap", "right-tree", "left-tree", "org-down", "org-up", "radial":
	default:
		s.Layout = defaults.Layout
	}
	switch s.LineStyle {
	case "curved", "elbow", "straight":
	default:
		s.LineStyle = defaults.LineStyle
	}
	switch s.Theme {
	case "mint", "ocean", "sunset", "forest", "grape", "mono", "custom":
	default:
		s.Theme = defaults.Theme
	}
	switch s.Font {
	case "inter", "serif", "mono":
	default:
		s.Font = defaults.Font
	}
	switch s.Background {
	case "dots", "grid", "plain":
	default:
		s.Background = defaults.Background
	}

	if len(s.CustomPalette) > 0 {
		filtered := make([]string, 0, min(len(s.CustomPalette), maxCustomPalette))
		for _, c := range s.CustomPalette {
			if hexColorRe.MatchString(c) {
				filtered = append(filtered, c)
				if len(filtered) >= maxCustomPalette {
					break
				}
			}
		}
		if len(filtered) == 0 {
			s.CustomPalette = nil
		} else {
			s.CustomPalette = filtered
		}
	} else {
		s.CustomPalette = nil
	}
}

func cloneAndValidateNode(node *model.Node, depth int, count *int, seenIDs map[string]struct{}) (*model.Node, error) {
	if depth > maxTreeDepth {
		return nil, fmt.Errorf("map exceeds maximum nesting depth of %d", maxTreeDepth)
	}
	*count++
	if *count > maxNodeCount {
		return nil, fmt.Errorf("map exceeds maximum node count of %d", maxNodeCount)
	}

	id := strings.TrimSpace(node.ID)
	if id == "" || strings.Contains(id, "::") {
		if depth == 0 {
			if _, used := seenIDs["root"]; !used {
				id = "root"
			}
		}
		if id == "" || strings.Contains(id, "::") {
			id = nextUniqueNodeID(seenIDs)
		}
	} else if _, dup := seenIDs[id]; dup {
		id = nextUniqueNodeID(seenIDs)
	}
	seenIDs[id] = struct{}{}

	color := node.Color
	if color != "" && !hexColorRe.MatchString(color) {
		color = ""
	}

	side := node.Side
	switch side {
	case "", "left", "right":
	default:
		side = ""
	}

	shape := node.Shape
	switch shape {
	case "", "auto", "pill", "round", "box", "text":
	default:
		shape = ""
	}

	linkTo := strings.TrimSpace(node.LinkTo)
	if depth == 0 || strings.Contains(linkTo, "::") {
		linkTo = ""
	}

	note := sanitiseNodeNote(node.Note)
	links := sanitiseNodeLinksList(node.Links)
	attachments := sanitiseNodeAttachmentsList(node.Attachments)

	var cleanChildren []*model.Node
	if len(node.Children) > 0 {
		cleanChildren = make([]*model.Node, 0, len(node.Children))
		for _, child := range node.Children {
			if child == nil {
				continue
			}
			cleanChild, err := cloneAndValidateNode(child, depth+1, count, seenIDs)
			if err != nil {
				return nil, err
			}
			cleanChildren = append(cleanChildren, cleanChild)
		}
	}
	if depth == 0 && cleanChildren == nil {
		cleanChildren = []*model.Node{}
	}

	return &model.Node{
		ID:          id,
		Text:        node.Text,
		Note:        note,
		Links:       links,
		Attachments: attachments,
		Side:        side,
		Color:       color,
		Shape:       shape,
		Collapsed:   node.Collapsed,
		LinkTo:      linkTo,
		Children:    cleanChildren,
	}, nil
}

func stripControlChars(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func sanitiseNodeNote(raw string) string {
	if raw == "" {
		return ""
	}
	cleaned := strings.ReplaceAll(raw, "\x00", "")
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	if strings.TrimSpace(cleaned) == "" {
		return ""
	}
	if len(cleaned) > maxNodeNoteBytes {
		cleaned = truncateUTF8Bytes(cleaned, maxNodeNoteBytes)
	}
	return cleaned
}

func sanitiseNodeLinksList(raw []model.NodeLink) []model.NodeLink {
	if len(raw) == 0 {
		return nil
	}
	out := make([]model.NodeLink, 0, min(len(raw), maxNodeLinks))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		if len(out) >= maxNodeLinks {
			break
		}
		validURL, err := ValidateExternalURL(item.URL)
		if err != nil {
			continue
		}
		id := strings.TrimSpace(stripControlChars(item.ID))
		if id == "" {
			id = "lnk_" + shortID()
		}
		for _, dup := seen[id]; dup; _, dup = seen[id] {
			id = "lnk_" + shortID()
		}
		seen[id] = struct{}{}

		title := strings.TrimSpace(stripControlChars(item.Title))
		if len(title) > maxLinkTitleBytes {
			title = truncateUTF8Bytes(title, maxLinkTitleBytes)
		}
		out = append(out, model.NodeLink{
			ID:    id,
			URL:   validURL,
			Title: title,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func sanitiseNodeAttachmentsList(raw []model.NodeAttachment) []model.NodeAttachment {
	if len(raw) == 0 {
		return nil
	}
	out := make([]model.NodeAttachment, 0, min(len(raw), maxNodeAttachments))
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		if len(out) >= maxNodeAttachments {
			break
		}
		normPath, err := NormaliseAttachmentPath(item.Path)
		if err != nil {
			continue
		}
		id := strings.TrimSpace(stripControlChars(item.ID))
		if id == "" {
			id = "att_" + shortID()
		}
		for _, dup := seen[id]; dup; _, dup = seen[id] {
			id = "att_" + shortID()
		}
		seen[id] = struct{}{}

		name := strings.TrimSpace(stripControlChars(item.Name))
		if name == "" {
			name = path.Base(normPath)
		}
		if len(name) > maxSegmentBytes {
			name = truncateUTF8Bytes(name, maxSegmentBytes)
		}

		mimeType := strings.TrimSpace(stripControlChars(item.MimeType))
		if len(mimeType) > 128 {
			mimeType = truncateUTF8Bytes(mimeType, 128)
		}

		size := item.Size
		if size < 0 {
			size = 0
		}

		addedAt := strings.TrimSpace(stripControlChars(item.AddedAt))
		if len(addedAt) > 64 {
			addedAt = truncateUTF8Bytes(addedAt, 64)
		}

		out = append(out, model.NodeAttachment{
			ID:       id,
			Name:     name,
			Path:     normPath,
			MimeType: mimeType,
			Size:     size,
			AddedAt:  addedAt,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func nextUniqueNodeID(seenIDs map[string]struct{}) string {
	for {
		candidate := "n_" + shortID()
		if _, exists := seenIDs[candidate]; !exists {
			return candidate
		}
	}
}

func normaliseLocalDir(raw string) (string, error) {
	if strings.ContainsRune(raw, '\x00') {
		return "", errors.New("folder path contains invalid NUL byte")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("folder path cannot be empty")
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, "~\\") {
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

func canonicaliseExistingDir(p string) string {
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	return clean
}

// normaliseRelPath validates and normalises a vault-relative slash path.
// It explicitly rejects NUL bytes, control characters, absolute paths,
// ".." / "." traversal segments, empty segments, and dot-prefixed segments
// such as ".git", ".obsidian", or ".env".
func normaliseRelPath(rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", errors.New("invalid path: contains NUL byte")
	}
	trimmed := strings.TrimSpace(rel)
	if trimmed == "" {
		return "", nil
	}
	replaced := strings.ReplaceAll(trimmed, "\\", "/")
	if strings.HasPrefix(replaced, "/") || filepath.IsAbs(trimmed) {
		return "", errors.New("invalid path: must be relative to vault root")
	}
	// Permit a single trailing slash on folder paths, but reject "//".
	replaced = strings.TrimSuffix(replaced, "/")
	if replaced == "" {
		return "", errors.New("invalid path: must be relative to vault root")
	}

	parts := strings.Split(replaced, "/")
	for _, seg := range parts {
		if seg == "" {
			return "", errors.New("invalid path: empty path segment")
		}
		if seg == "." || seg == ".." {
			return "", errors.New("invalid path: traversal segments are not allowed")
		}
		if strings.HasPrefix(seg, ".") {
			return "", errors.New("invalid path: dot-prefixed segments are not allowed")
		}
		for _, r := range seg {
			if r < 0x20 || r == 0x7f {
				return "", errors.New("invalid path: contains control characters")
			}
		}
	}

	joined := strings.Join(parts, "/")
	if !filepath.IsLocal(filepath.FromSlash(joined)) {
		return "", errors.New("invalid path outside vault directory")
	}
	return joined, nil
}

func isPathWithinRoot(rootClean, targetClean string) bool {
	if targetClean == rootClean {
		return true
	}
	sep := string(filepath.Separator)
	prefix := rootClean
	if !strings.HasSuffix(prefix, sep) {
		prefix += sep
	}
	return strings.HasPrefix(targetClean, prefix)
}

func resolveSafePath(vaultRoot, rel string) (string, error) {
	canonRoot := canonicaliseExistingDir(vaultRoot)
	norm, err := normaliseRelPath(rel)
	if err != nil {
		return "", err
	}
	if norm == "" {
		return canonRoot, nil
	}

	joined := filepath.Join(canonRoot, filepath.FromSlash(norm))
	cleaned := filepath.Clean(joined)
	if !isPathWithinRoot(canonRoot, cleaned) {
		return "", errors.New("invalid path outside vault directory")
	}

	// Verify no existing path component inside the vault is a symbolic link.
	parts := strings.Split(norm, "/")
	cur := canonRoot
	for _, seg := range parts {
		cur = filepath.Join(cur, seg)
		fi, lerr := os.Lstat(cur)
		if errors.Is(lerr, os.ErrNotExist) {
			break
		}
		if lerr != nil {
			return "", fmt.Errorf("inspect path: %w", lerr)
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("symbolic links inside vault are not allowed")
		}
	}
	return cleaned, nil
}

func sanitiseSegment(name string) (string, error) {
	// Strip ASCII control characters (0x00..0x1F and 0x7F DEL), including NULs.
	var sb strings.Builder
	sb.Grow(len(name))
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			continue
		}
		sb.WriteRune(r)
	}

	trimmed := strings.TrimSpace(sb.String())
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
	clean := trimDotsAndSpaces(replacer.Replace(trimmed))
	if clean == "" {
		return "", errors.New("name contains only unsupported characters")
	}
	if strings.HasSuffix(strings.ToLower(clean), ".tmp") {
		return "", errors.New("name cannot end with .tmp")
	}
	if len(clean) > maxSegmentBytes {
		clean = trimDotsAndSpaces(truncateUTF8Bytes(clean, maxSegmentBytes))
	}
	if clean == "" {
		return "", errors.New("name contains only unsupported characters")
	}
	if strings.HasSuffix(strings.ToLower(clean), ".tmp") {
		return "", errors.New("name cannot end with .tmp")
	}
	if isWindowsReservedName(clean) {
		return "", fmt.Errorf("name %q is reserved on Windows", clean)
	}
	return clean, nil
}

func trimDotsAndSpaces(s string) string {
	for {
		next := strings.TrimSpace(strings.Trim(s, "."))
		if next == s {
			return s
		}
		s = next
	}
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	n := 0
	for _, r := range s {
		rl := utf8.RuneLen(r)
		if n+rl > maxBytes {
			break
		}
		n += rl
	}
	return s[:n]
}

func isWindowsReservedName(name string) bool {
	base := name
	if idx := strings.IndexByte(base, '.'); idx >= 0 {
		base = base[:idx]
	}
	base = strings.ToUpper(strings.TrimSpace(base))
	switch base {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	default:
		return false
	}
}

func hasMapSuffix(name string) bool {
	return model.HasMapSuffix(name)
}

func stripMapSuffix(name string) string {
	return model.StripMapSuffix(name)
}

func stripAllMapSuffixes(name string) string {
	return model.StripAllMapSuffixes(name)
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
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

func randHex(numBytes int) string {
	buf := make([]byte, numBytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func shortID() string {
	return randHex(6)
}
