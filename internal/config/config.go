package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/itbm-labs/yourmind/internal/model"
)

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
	if err := os.MkdirAll(configDir, 0o755); err != nil {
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
	raw, err := os.ReadFile(s.configPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read config: %w", err)
	}
	var loaded model.AppConfig
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return fmt.Errorf("parse config: %w", err)
	}
	if loaded.Vaults == nil {
		loaded.Vaults = []model.VaultInfo{}
	}
	if loaded.LastMapByVault == nil {
		loaded.LastMapByVault = map[string]string{}
	}
	if loaded.ColorMode == "" {
		loaded.ColorMode = "light"
	}
	s.data = loaded
	return nil
}

func (s *Store) saveLocked() error {
	raw, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	raw = append(raw, '\n')
	tmp := s.configPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := os.Rename(tmp, s.configPath); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commit config: %w", err)
	}
	return nil
}

// Snapshot returns a deep copy of the current configuration.
func (s *Store) Snapshot() model.AppConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()

	cp := model.AppConfig{
		Vaults:         make([]model.VaultInfo, len(s.data.Vaults)),
		ActiveVaultID:  s.data.ActiveVaultID,
		LastMapByVault: make(map[string]string, len(s.data.LastMapByVault)),
		ColorMode:      s.data.ColorMode,
	}
	copy(cp.Vaults, s.data.Vaults)
	for k, v := range s.data.LastMapByVault {
		cp.LastMapByVault[k] = v
	}
	return cp
}

// Update mutates the configuration atomically and writes it to disk.
func (s *Store) Update(fn func(cfg *model.AppConfig) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := fn(&s.data); err != nil {
		return err
	}
	return s.saveLocked()
}
