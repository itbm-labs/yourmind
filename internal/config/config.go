package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/itbm-labs/yourmind/internal/model"
)

const maxConfigFileBytes = 10 << 20 // 10 MiB

// Store manages local persistence of vault registrations and UI preferences.
type Store struct {
	mu         sync.RWMutex
	configPath string
	data       model.AppConfig
}

// DefaultConfigDir resolves the local configuration directory for YourMind.
// Respects YOURMIND_CONFIG_DIR when set (useful for portable setups or tests).
func DefaultConfigDir() (string, error) {
	if custom := os.Getenv("YOURMIND_CONFIG_DIR"); custom != "" {
		return custom, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		home, herr := os.UserHomeDir()
		if herr != nil {
			return "", fmt.Errorf("resolve config directory: %w", err)
		}
		base = filepath.Join(home, ".config")
	}
	return filepath.Join(base, "yourmind"), nil
}

// NewStore loads or initialises the local config file inside configDir.
func NewStore(configDir string) (*Store, error) {
	if err := os.MkdirAll(configDir, 0o700); err != nil {
		return nil, fmt.Errorf("create config directory: %w", err)
	}
	s := &Store{
		configPath: filepath.Join(configDir, "config.json"),
		data: model.AppConfig{
			Vaults:         []model.VaultInfo{},
			LastMapByVault: map[string]string{},
			ColorMode:      "light",
		},
	}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) load() error {
	f, err := os.Open(s.configPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read config: %w", err)
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("stat config: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("config path is not a regular file")
	}
	if info.Size() > maxConfigFileBytes {
		return fmt.Errorf("config file exceeds maximum size of %d bytes", maxConfigFileBytes)
	}

	raw, err := io.ReadAll(io.LimitReader(f, maxConfigFileBytes+1))
	if err != nil {
		return fmt.Errorf("read config: %w", err)
	}
	if int64(len(raw)) > maxConfigFileBytes {
		return fmt.Errorf("config file exceeds maximum size of %d bytes", maxConfigFileBytes)
	}

	var loaded model.AppConfig
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return fmt.Errorf("parse config: %w", err)
	}
	normaliseAppConfig(&loaded)
	s.data = loaded
	return nil
}

func normaliseAppConfig(cfg *model.AppConfig) {
	if cfg.Vaults == nil {
		cfg.Vaults = []model.VaultInfo{}
	}
	if cfg.LastMapByVault == nil {
		cfg.LastMapByVault = map[string]string{}
	}
	if !model.IsValidColorMode(cfg.ColorMode) {
		cfg.ColorMode = "light"
	}
}

func cloneAppConfig(src model.AppConfig) model.AppConfig {
	var autoCheck *bool
	if src.AutoCheckUpdates != nil {
		v := *src.AutoCheckUpdates
		autoCheck = &v
	}
	cp := model.AppConfig{
		Vaults:                  make([]model.VaultInfo, len(src.Vaults)),
		ActiveVaultID:           src.ActiveVaultID,
		LastMapByVault:          make(map[string]string, len(src.LastMapByVault)),
		ColorMode:               src.ColorMode,
		AutoCheckUpdates:        autoCheck,
		SkippedVersion:          src.SkippedVersion,
		DismissedObsidianVaults: append([]string(nil), src.DismissedObsidianVaults...),
	}
	copy(cp.Vaults, src.Vaults)
	for k, v := range src.LastMapByVault {
		cp.LastMapByVault[k] = v
	}
	return cp
}

func (s *Store) saveDataLocked(data model.AppConfig) error {
	raw, err := json.MarshalIndent(data, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	raw = append(raw, '\n')

	dir := filepath.Dir(s.configPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("ensure config directory: %w", err)
	}

	f, err := os.CreateTemp(dir, ".ymind-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config: %w", err)
	}
	tmpPath := f.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return fmt.Errorf("set temp config permissions: %w", err)
	}
	if _, err := f.Write(raw); err != nil {
		_ = f.Close()
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return fmt.Errorf("sync temp config: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close temp config: %w", err)
	}
	if err := os.Rename(tmpPath, s.configPath); err != nil {
		return fmt.Errorf("commit config: %w", err)
	}
	cleanup = false
	return nil
}

// Snapshot returns a deep copy of the current configuration.
func (s *Store) Snapshot() model.AppConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return cloneAppConfig(s.data)
}

// Update mutates the configuration atomically and writes it to disk.
// Changes are applied to a deep clone and only committed in memory after
// persistence succeeds, so failed updates never leave memory diverged from disk.
func (s *Store) Update(fn func(cfg *model.AppConfig) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	candidate := cloneAppConfig(s.data)
	if err := fn(&candidate); err != nil {
		return err
	}
	normaliseAppConfig(&candidate)
	if err := s.saveDataLocked(candidate); err != nil {
		return err
	}
	s.data = candidate
	return nil
}
