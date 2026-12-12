package obsidian

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/itbm-labs/yourmind/internal/version"
)

const maxObsidianMetaBytes = 4 << 20 // 4 MiB

type obsidianConfigFile struct {
	Vaults map[string]obsidianConfigVault `json:"vaults"`
}

type obsidianConfigVault struct {
	Path string `json:"path"`
	TS   int64  `json:"ts"`
	Open bool   `json:"open"`
}

// Service discovers local Obsidian vaults and installs, upgrades, or removes the
// embedded YourMind Obsidian plugin by copying portable plugin files into each vault.
type Service struct {
	mu            sync.Mutex
	store         *config.Store
	vaultSvc      *vault.Service
	configPathsFn func() []string
	bundleFn      func() ([]byte, []byte, bool)
	appVersionFn  func() string
}

// NewService creates an Obsidian integration service backed by YourMind's config store and vault service.
func NewService(store *config.Store, vaultSvc *vault.Service) *Service {
	return &Service{
		store:         store,
		vaultSvc:      vaultSvc,
		configPathsFn: defaultObsidianConfigPaths,
		bundleFn:      EmbeddedBundle,
		appVersionFn:  version.Current,
	}
}

// SetConfigPathsProvider overrides where obsidian.json is searched (for tests).
func (s *Service) SetConfigPathsProvider(fn func() []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.configPathsFn = fn
}

// SetBundleProvider overrides the embedded plugin assets (for tests).
func (s *Service) SetBundleProvider(fn func() ([]byte, []byte, bool)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.bundleFn = fn
}

// SetAppVersionProvider overrides the version stamped into manifest.json (for tests).
func (s *Service) SetAppVersionProvider(fn func() string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.appVersionFn = fn
}

func (s *Service) currentVersion() string {
	if s.appVersionFn != nil {
		if v := strings.TrimPrefix(strings.TrimSpace(s.appVersionFn()), "v"); v != "" {
			return v
		}
	}
	return version.Current()
}

func defaultObsidianConfigPaths() []string {
	var paths []string
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		if home != "" {
			paths = append(paths, filepath.Join(home, "Library", "Application Support", "obsidian", "obsidian.json"))
		}
	case "windows":
		if appData := os.Getenv("APPDATA"); appData != "" {
			paths = append(paths, filepath.Join(appData, "obsidian", "obsidian.json"))
		}
		if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
			paths = append(paths, filepath.Join(cfgDir, "obsidian", "obsidian.json"))
		}
	default:
		if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
			paths = append(paths, filepath.Join(xdg, "obsidian", "obsidian.json"))
		}
		if home != "" {
			paths = append(paths,
				filepath.Join(home, ".config", "obsidian", "obsidian.json"),
				filepath.Join(home, ".var", "app", "md.obsidian.Obsidian", "config", "obsidian", "obsidian.json"),
				filepath.Join(home, "snap", "obsidian", "current", ".config", "obsidian", "obsidian.json"),
			)
		}
	}
	return deduplicateStrings(paths)
}

// GetStatus discovers Obsidian vaults (from obsidian.json plus any YourMind vaults containing .obsidian/)
// and inspects each vault's installed YourMind plugin version and map counts.
func (s *Service) GetStatus() model.ObsidianStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getStatusLocked()
}

func (s *Service) getStatusLocked() model.ObsidianStatus {
	bundledVer := s.currentVersion()
	_, _, bundleOK := s.bundleFn()

	cfgSnapshot := model.AppConfig{}
	if s.store != nil {
		cfgSnapshot = s.store.Snapshot()
	}

	// Map canonical path -> YourMind VaultInfo for quick lookup.
	ymByCanon := make(map[string]model.VaultInfo, len(cfgSnapshot.Vaults))
	activeCanon := ""
	for _, v := range cfgSnapshot.Vaults {
		canon := canonicalDir(v.Path)
		if canon == "" {
			continue
		}
		ymByCanon[canon] = v
		if v.ID == cfgSnapshot.ActiveVaultID {
			activeCanon = canon
		}
	}

	type candidate struct {
		path       string
		lastOpened int64
	}
	discovered := make(map[string]candidate)
	var detectedConfigPath string
	obsidianDetected := false

	// 1. Scan Obsidian's global obsidian.json config files.
	for _, cfgPath := range s.configPathsFn() {
		raw, err := readLimitedFile(cfgPath, maxObsidianMetaBytes)
		if err != nil {
			continue
		}
		obsidianDetected = true
		if detectedConfigPath == "" {
			detectedConfigPath = cfgPath
		}
		var parsed obsidianConfigFile
		if json.Unmarshal(raw, &parsed) != nil {
			continue
		}
		for _, ov := range parsed.Vaults {
			p := strings.TrimSpace(ov.Path)
			if p == "" {
				continue
			}
			canon := canonicalDir(p)
			if canon == "" {
				continue
			}
			prev, exists := discovered[canon]
			if !exists || ov.TS > prev.lastOpened {
				discovered[canon] = candidate{path: canon, lastOpened: ov.TS}
			}
		}
	}

	// 2. Also include any YourMind-registered vault that has a .obsidian folder.
	for canon, v := range ymByCanon {
		if hasObsidianDir(canon) {
			obsidianDetected = true
			if _, exists := discovered[canon]; !exists {
				discovered[canon] = candidate{path: canon}
			}
		} else if !dirExists(v.Path) {
			continue
		}
	}

	// 3. On macOS, check standard /Applications/Obsidian.app as an additional presence signal.
	if !obsidianDetected && runtime.GOOS == "darwin" {
		if dirExists("/Applications/Obsidian.app") {
			obsidianDetected = true
		}
	}

	vaults := make([]model.ObsidianVaultInfo, 0, len(discovered))
	upgradeCount := 0
	var activeObs *model.ObsidianVaultInfo

	for canon, cand := range discovered {
		ymVault, isReg := ymByCanon[canon]
		info := inspectObsidianVault(canon, cand.lastOpened, bundledVer, ymVault, isReg)
		if !info.Exists {
			// Skip vanished vaults from obsidian.json unless also registered in YourMind.
			if !isReg {
				continue
			}
		} else if !hasObsidianDir(canon) {
			// A folder without .obsidian is not an initialised Obsidian vault.
			continue
		}
		if info.PluginStatus == "upgrade-available" {
			upgradeCount++
		}
		vaults = append(vaults, info)
	}

	sort.Slice(vaults, func(i, j int) bool {
		iActive := activeCanon != "" && canonicalDir(vaults[i].Path) == activeCanon
		jActive := activeCanon != "" && canonicalDir(vaults[j].Path) == activeCanon
		if iActive != jActive {
			return iActive
		}
		iRank := statusSortRank(vaults[i].PluginStatus)
		jRank := statusSortRank(vaults[j].PluginStatus)
		if iRank != jRank {
			return iRank < jRank
		}
		if vaults[i].LastOpened != vaults[j].LastOpened {
			return vaults[i].LastOpened > vaults[j].LastOpened
		}
		return strings.ToLower(vaults[i].Name) < strings.ToLower(vaults[j].Name)
	})

	for i := range vaults {
		if activeCanon != "" && canonicalDir(vaults[i].Path) == activeCanon {
			cp := vaults[i]
			activeObs = &cp
			break
		}
	}

	return model.ObsidianStatus{
		ObsidianDetected:      obsidianDetected,
		BundledVersion:        bundledVer,
		BundleAvailable:       bundleOK,
		ConfigPath:            detectedConfigPath,
		Vaults:                vaults,
		ActiveVaultObsidian:   activeObs,
		UpgradeAvailableCount: upgradeCount,
	}
}

func statusSortRank(status string) int {
	switch status {
	case "upgrade-available":
		return 0
	case "not-installed":
		return 1
	case "dev":
		return 2
	case "up-to-date":
		return 3
	default:
		return 4
	}
}

func inspectObsidianVault(
	vaultPath string,
	lastOpened int64,
	bundledVer string,
	ymVault model.VaultInfo,
	isRegistered bool,
) model.ObsidianVaultInfo {
	exists := dirExists(vaultPath)
	name := filepath.Base(vaultPath)
	if isRegistered && strings.TrimSpace(ymVault.Name) != "" {
		name = ymVault.Name
	}

	info := model.ObsidianVaultInfo{
		ID:                     vaultPathID(vaultPath),
		Name:                   name,
		Path:                   vaultPath,
		Exists:                 exists,
		IsRegisteredInYourMind: isRegistered,
		YourMindVaultID:        ymVault.ID,
		PluginStatus:           "not-installed",
		BundledVersion:         bundledVer,
		LastOpened:             lastOpened,
	}
	if !exists {
		return info
	}

	// Inspect installed plugin manifest & main.js.
	pluginDir := filepath.Join(vaultPath, ".obsidian", "plugins", PluginID)
	manifestRaw, mErr := readLimitedFile(filepath.Join(pluginDir, "manifest.json"), maxObsidianMetaBytes)
	_, mainErr := os.Stat(filepath.Join(pluginDir, "main.js"))
	if mErr == nil && mainErr == nil {
		var mf PluginManifest
		if json.Unmarshal(manifestRaw, &mf) == nil && strings.TrimSpace(mf.Version) != "" {
			installedVer := strings.TrimPrefix(strings.TrimSpace(mf.Version), "v")
			info.InstalledVersion = installedVer
			info.PluginStatus = classifyPluginStatus(installedVer, bundledVer)
		}
	}

	// Check whether YourMind is enabled in .obsidian/community-plugins.json.
	info.PluginEnabled = isPluginEnabledInVault(vaultPath)

	// Count .ymind, legacy .ymind.json, and older-schema maps inside this vault.
	if stats, err := vault.InspectDirectoryMaps(vaultPath); err == nil {
		info.MapCount = stats.MapCount
		info.LegacyMapCount = stats.LegacyMapCount
		info.OutdatedSchemaCount = stats.OutdatedSchemaCount
	}

	return info
}

func classifyPluginStatus(installedVer, bundledVer string) string {
	inst := strings.TrimPrefix(strings.TrimSpace(installedVer), "v")
	bund := strings.TrimPrefix(strings.TrimSpace(bundledVer), "v")
	if inst == "" {
		return "not-installed"
	}
	if version.IsDev(bund) {
		if inst == bund {
			return "up-to-date"
		}
		return "dev"
	}
	if version.IsDev(inst) {
		// Upgrading from a local dev build to a real release build.
		return "upgrade-available"
	}
	cmp := version.CompareSemver(bund, inst)
	switch {
	case cmp > 0:
		return "upgrade-available"
	case cmp == 0:
		return "up-to-date"
	default:
		return "newer-installed"
	}
}

// InstallOrUpgrade copies the portable YourMind Obsidian plugin files (main.js, styles.css,
// manifest.json) atomically into <vaultPath>/.obsidian/plugins/yourmind/ and optionally enables
// the plugin in <vaultPath>/.obsidian/community-plugins.json.
func (s *Service) InstallOrUpgrade(rawVaultPath string, enableInObsidian bool) (model.ObsidianVaultInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.installOrUpgradeLocked(rawVaultPath, enableInObsidian)
}

func (s *Service) installOrUpgradeLocked(rawVaultPath string, enableInObsidian bool) (model.ObsidianVaultInfo, error) {
	vaultPath, err := validateObsidianVaultDir(rawVaultPath)
	if err != nil {
		return model.ObsidianVaultInfo{}, err
	}

	mainJS, stylesCSS, ok := s.bundleFn()
	if !ok {
		return model.ObsidianVaultInfo{}, errors.New("Obsidian plugin bundle is not built into this binary; run `make build-frontend` first")
	}

	bundledVer := s.currentVersion()
	manifestJSON, err := BuildManifestJSON(bundledVer)
	if err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("encode plugin manifest: %w", err)
	}

	obsidianDir := filepath.Join(vaultPath, ".obsidian")
	if err := rejectSymlink(obsidianDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}
	pluginsDir := filepath.Join(obsidianDir, "plugins")
	if err := ensureRealDir(pluginsDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}
	targetDir := filepath.Join(pluginsDir, PluginID)
	if err := ensureRealDir(targetDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}

	if err := writeFileAtomic(filepath.Join(targetDir, "main.js"), mainJS, 0o644); err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("write main.js: %w", err)
	}
	if err := writeFileAtomic(filepath.Join(targetDir, "styles.css"), stylesCSS, 0o644); err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("write styles.css: %w", err)
	}
	if err := writeFileAtomic(filepath.Join(targetDir, "manifest.json"), manifestJSON, 0o644); err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("write manifest.json: %w", err)
	}

	if enableInObsidian {
		if err := setPluginEnabledInVault(vaultPath, true); err != nil {
			return model.ObsidianVaultInfo{}, fmt.Errorf("enable plugin in community-plugins.json: %w", err)
		}
	}

	return s.refreshVaultInfoLocked(vaultPath), nil
}

// Uninstall removes the YourMind plugin directory from <vaultPath>/.obsidian/plugins/yourmind/
// and removes its ID from community-plugins.json without touching any mind map files.
func (s *Service) Uninstall(rawVaultPath string) (model.ObsidianVaultInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	vaultPath, err := validateObsidianVaultDir(rawVaultPath)
	if err != nil {
		return model.ObsidianVaultInfo{}, err
	}

	obsidianDir := filepath.Join(vaultPath, ".obsidian")
	if err := rejectSymlink(obsidianDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}
	pluginsDir := filepath.Join(obsidianDir, "plugins")
	if err := rejectSymlinkIfExists(pluginsDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}
	targetDir := filepath.Join(pluginsDir, PluginID)
	if err := rejectSymlinkIfExists(targetDir); err != nil {
		return model.ObsidianVaultInfo{}, err
	}

	if err := os.RemoveAll(targetDir); err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("remove plugin directory: %w", err)
	}
	if err := setPluginEnabledInVault(vaultPath, false); err != nil {
		return model.ObsidianVaultInfo{}, fmt.Errorf("update community-plugins.json: %w", err)
	}

	return s.refreshVaultInfoLocked(vaultPath), nil
}

// UpgradeAll upgrades every detected Obsidian vault that currently has an older version
// of the YourMind plugin installed, preserving each vault's enabled/disabled status.
func (s *Service) UpgradeAll() (model.ObsidianStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	status := s.getStatusLocked()
	var errs []string
	for _, v := range status.Vaults {
		if !v.Exists {
			continue
		}
		if v.PluginStatus != "upgrade-available" && v.PluginStatus != "dev" {
			continue
		}
		if _, err := s.installOrUpgradeLocked(v.Path, v.PluginEnabled); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", v.Name, err))
		}
	}
	updated := s.getStatusLocked()
	if len(errs) > 0 {
		return updated, errors.New(strings.Join(errs, "; "))
	}
	return updated, nil
}

// MigrateVaultMaps converts legacy .ymind.json files to .ymind and upgrades schema v1 -> v2
// inside the specified Obsidian vault directory.
func (s *Service) MigrateVaultMaps(rawVaultPath string) (model.VaultMigrationResult, error) {
	vaultPath, err := validateObsidianVaultDir(rawVaultPath)
	if err != nil {
		return model.VaultMigrationResult{}, err
	}
	if s.vaultSvc != nil {
		return s.vaultSvc.MigrateVaultAtPath(vaultPath)
	}
	res, _, err := vault.MigrateDirectoryMaps(vaultPath, s.currentVersion())
	return res, err
}

func (s *Service) refreshVaultInfoLocked(vaultPath string) model.ObsidianVaultInfo {
	status := s.getStatusLocked()
	canon := canonicalDir(vaultPath)
	for _, v := range status.Vaults {
		if canonicalDir(v.Path) == canon {
			return v
		}
	}
	return inspectObsidianVault(canon, 0, s.currentVersion(), model.VaultInfo{}, false)
}

func validateObsidianVaultDir(rawPath string) (string, error) {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", errors.New("vault path cannot be empty")
	}
	if strings.ContainsRune(trimmed, '\x00') {
		return "", errors.New("vault path contains invalid NUL byte")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve vault path: %w", err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", fmt.Errorf("vault folder not accessible: %w", err)
	}
	if !info.IsDir() {
		return "", errors.New("selected path is not a folder")
	}
	canon := canonicalDir(abs)
	if !hasObsidianDir(canon) {
		return "", errors.New("folder does not contain a .obsidian directory")
	}
	return canon, nil
}

func hasObsidianDir(vaultPath string) bool {
	fi, err := os.Lstat(filepath.Join(vaultPath, ".obsidian"))
	return err == nil && fi.Mode()&os.ModeSymlink == 0 && fi.IsDir()
}

func isPluginEnabledInVault(vaultPath string) bool {
	cpPath := filepath.Join(vaultPath, ".obsidian", "community-plugins.json")
	raw, err := readLimitedFile(cpPath, maxObsidianMetaBytes)
	if err != nil {
		return false
	}
	var ids []string
	if json.Unmarshal(raw, &ids) != nil {
		return false
	}
	for _, id := range ids {
		if id == PluginID {
			return true
		}
	}
	return false
}

func setPluginEnabledInVault(vaultPath string, enabled bool) error {
	cpPath := filepath.Join(vaultPath, ".obsidian", "community-plugins.json")
	if err := rejectSymlinkIfExists(cpPath); err != nil {
		return err
	}

	var ids []string
	raw, err := readLimitedFile(cpPath, maxObsidianMetaBytes)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if !enabled {
			return nil
		}
	} else if len(strings.TrimSpace(string(raw))) > 0 {
		if jerr := json.Unmarshal(raw, &ids); jerr != nil {
			// Do not clobber a corrupted or customised file if unparseable.
			return fmt.Errorf("parse community-plugins.json: %w", jerr)
		}
	}

	next := make([]string, 0, len(ids)+1)
	found := false
	for _, id := range ids {
		if id == PluginID {
			found = true
			if enabled {
				next = append(next, id)
			}
			continue
		}
		next = append(next, id)
	}
	if enabled && !found {
		next = append(next, PluginID)
	}
	if !enabled && !found {
		return nil
	}

	out, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	out = append(out, '\n')
	return writeFileAtomic(cpPath, out, 0o644)
}

func rejectSymlink(p string) error {
	fi, err := os.Lstat(p)
	if err != nil {
		return err
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to follow symbolic link at %q", p)
	}
	return nil
}

func rejectSymlinkIfExists(p string) error {
	fi, err := os.Lstat(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to follow symbolic link at %q", p)
	}
	return nil
}

func ensureRealDir(p string) error {
	if err := rejectSymlinkIfExists(p); err != nil {
		return err
	}
	if err := os.MkdirAll(p, 0o755); err != nil {
		return err
	}
	fi, err := os.Lstat(p)
	if err != nil {
		return err
	}
	if fi.Mode()&os.ModeSymlink != 0 || !fi.IsDir() {
		return fmt.Errorf("%q is not a real directory", p)
	}
	return nil
}

func writeFileAtomic(targetPath string, content []byte, perm os.FileMode) error {
	if err := rejectSymlinkIfExists(targetPath); err != nil {
		return err
	}
	dir := filepath.Dir(targetPath)
	f, err := os.CreateTemp(dir, ".yourmind-plugin-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := f.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := f.Chmod(perm); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(content); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func readLimitedFile(p string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	if info.Size() > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum size of %d bytes", maxBytes)
	}
	return io.ReadAll(io.LimitReader(f, maxBytes+1))
}

func canonicalDir(p string) string {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return ""
	}
	clean := filepath.Clean(trimmed)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	return clean
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func vaultPathID(p string) string {
	sum := sha256.Sum256([]byte(canonicalDir(p)))
	return "obs_" + hex.EncodeToString(sum[:6])
}

func deduplicateStrings(items []string) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, s := range items {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}
