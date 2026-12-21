package vault

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/version"
)

const (
	maxMapFileBytes            = 10 << 20 // 10 MiB
	maxScanDepth               = 64
	maxScanEntries             = 20000
	maxTreeDepth               = 256
	maxNodeCount               = 25000
	maxDedupAttempts           = 10000
	maxSegmentBytes            = 180
	maxCustomPalette           = 64
	maxNodeNoteBytes           = 200 << 10 // 200 KiB per node Markdown note
	maxNodeLinks               = 100
	maxNodeAttachments         = 100
	maxLinkURLBytes            = 4096
	maxLinkTitleBytes          = 240
	maxRelationships           = 2000
	maxRelationshipLabelBytes  = 160
	maxRelationshipCurveOffset = 600
	maxAttachmentBytes         = 50 << 20 // 50 MiB from local file chooser
	maxAttachmentRPCBytes      = 25 << 20 // 25 MiB via drag/drop or clipboard paste
	maxPreviewImageBytes       = 10 << 20 // 10 MiB inline thumbnail/lightbox preview

	maxTempNameAttempts = 64
	mimeSniffBytes      = 512
)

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
		idx, err := requireVault(cfg.Vaults, vaultID)
		if err != nil {
			return err
		}
		cfg.ActiveVaultID = vaultID
		cfg.Vaults[idx].LastOpened = now
		return nil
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
		idx, err := requireVault(cfg.Vaults, vaultID)
		if err != nil {
			return err
		}
		cfg.Vaults = slices.Delete(cfg.Vaults, idx, idx+1)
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
		idx, err := requireVault(cfg.Vaults, vaultID)
		if err != nil {
			return err
		}
		cfg.Vaults[idx].Name = trimmed
		return nil
	})
	if err != nil {
		return model.AppState{}, err
	}
	return s.GetState(), nil
}

func (s *Service) resolveVault(vaultID string) (string, string, error) {
	cfg := s.store.Snapshot()
	if vaultID == "" {
		vaultID = cfg.ActiveVaultID
	}
	idx := vaultIndex(cfg.Vaults, vaultID)
	if idx < 0 {
		return "", "", errors.New("no active vault selected")
	}
	v := cfg.Vaults[idx]
	if !dirExists(v.Path) {
		return "", "", fmt.Errorf("vault folder %q does not exist on disk", v.Path)
	}
	return v.ID, canonicaliseExistingDir(v.Path), nil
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

// rememberLastMap records the map to reopen for a vault. It skips the write when nothing changed.
func (s *Service) rememberLastMap(vaultID, relPath string) {
	if s.store.Snapshot().LastMapByVault[vaultID] == relPath {
		return
	}
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		if vaultIndex(cfg.Vaults, vaultID) < 0 {
			return nil
		}
		if cfg.LastMapByVault == nil {
			cfg.LastMapByVault = map[string]string{}
		}
		cfg.LastMapByVault[vaultID] = relPath
		return nil
	})
}

// remapLastMapPrefix follows the last opened map when it, or a folder above it, moves.
func (s *Service) remapLastMapPrefix(vaultID, oldRel, newRel string) {
	_ = s.store.Update(func(cfg *model.AppConfig) error {
		rest, found := strings.CutPrefix(cfg.LastMapByVault[vaultID], oldRel)
		if found && (rest == "" || strings.HasPrefix(rest, "/")) {
			cfg.LastMapByVault[vaultID] = newRel + rest
		}
		return nil
	})
}

func vaultIndex(vaults []model.VaultInfo, id string) int {
	return slices.IndexFunc(vaults, func(v model.VaultInfo) bool { return v.ID == id })
}

func requireVault(vaults []model.VaultInfo, id string) (int, error) {
	idx := vaultIndex(vaults, id)
	if idx < 0 {
		return -1, notFoundError{msg: fmt.Sprintf("vault %q not found", id)}
	}
	return idx, nil
}
