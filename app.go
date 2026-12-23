package main

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/obsidian"
	"github.com/itbm-labs/yourmind/internal/update"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v3/pkg/application"
)

var (
	errUpdaterUnavailable = errors.New("self-updater is not initialised")
	errRuntimeNotReady    = errors.New("desktop runtime is not ready")
)

// App exposes local vault, mind map, Obsidian integration, and self-update operations to the Wails v3 desktop frontend.
type App struct {
	svc        *vault.Service
	updater    *update.Manager
	obsidian   *obsidian.Service
	openURLFn  func(string) error
	openFileFn func(string) error
	revealFn   func(string) error

	acknowledgementsMu sync.Mutex
}

// NewApp constructs a Wails-bound App service backed by the local vault service.
func NewApp(svc *vault.Service) *App {
	return &App{svc: svc}
}

// SetUpdater attaches the self-update manager to the App service.
func (a *App) SetUpdater(mgr *update.Manager) {
	a.updater = mgr
}

// SetObsidian attaches the Obsidian integration service to the App service.
func (a *App) SetObsidian(obs *obsidian.Service) {
	a.obsidian = obs
}

// GetState returns registered vaults, active vault, last map path, and UI preferences.
func (a *App) GetState() model.AppState {
	return a.svc.GetState()
}

// SetColorMode persists the preferred theme mode (light, dark, system) and tells every open window.
func (a *App) SetColorMode(mode string) error {
	if err := a.svc.SetColorMode(mode); err != nil {
		return err
	}
	if wailsApp := application.Get(); wailsApp != nil {
		wailsApp.Event.Emit(eventColorMode, mode)
	}
	return nil
}

// GetUpdateStatus returns the current state of the Wails v3 self-updater.
func (a *App) GetUpdateStatus() model.UpdateStatus {
	if a.updater == nil {
		return model.UpdateStatus{
			State:          "idle",
			CurrentVersion: a.svc.GetState().AppVersion,
		}
	}
	return a.updater.GetStatus()
}

// CheckForUpdates checks GitHub Releases for a newer version of YourMind.
func (a *App) CheckForUpdates(manual bool) (model.UpdateStatus, error) {
	if a.updater == nil {
		return a.GetUpdateStatus(), errUpdaterUnavailable
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return a.updater.Check(ctx, manual)
}

// DownloadUpdate downloads, verifies, and stages the pending update archive for swap.
func (a *App) DownloadUpdate() (model.UpdateStatus, error) {
	if a.updater == nil {
		return a.GetUpdateStatus(), errUpdaterUnavailable
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return a.updater.DownloadAndInstall(ctx)
}

// RestartToApplyUpdate spawns the Wails v3 swap helper and restarts YourMind into the new version.
func (a *App) RestartToApplyUpdate() error {
	if a.updater == nil {
		return errUpdaterUnavailable
	}
	return a.updater.RestartToApply(context.Background())
}

// SkipUpdateVersion records a release version to ignore during automatic background checks.
func (a *App) SkipUpdateVersion(ver string) error {
	if a.updater == nil {
		return errUpdaterUnavailable
	}
	return a.updater.SkipVersion(ver)
}

// SetAutoCheckUpdates persists whether YourMind silently checks for updates on startup.
func (a *App) SetAutoCheckUpdates(enabled bool) error {
	if a.updater == nil {
		return errUpdaterUnavailable
	}
	return a.updater.SetAutoCheck(enabled)
}

// OpenReleaseURL opens a verified YourMind GitHub release page in the user's browser.
func (a *App) OpenReleaseURL(rawURL string) error {
	if a.updater == nil {
		return errUpdaterUnavailable
	}
	return a.updater.OpenReleaseURL(rawURL)
}

// OpenExternalURL validates and opens an attached http, https, or mailto link in the user's default app.
func (a *App) OpenExternalURL(rawURL string) error {
	clean, err := vault.ValidateExternalURL(rawURL)
	if err != nil {
		return err
	}
	if a.openURLFn != nil {
		return a.openURLFn(clean)
	}
	wailsApp := application.Get()
	if wailsApp == nil {
		return errRuntimeNotReady
	}
	return wailsApp.Browser.OpenURL(clean)
}

// PickVaultFolder opens the native OS folder chooser dialog so the user can pick a vault directory.
func (a *App) PickVaultFolder(title string) (string, error) {
	wailsApp := application.Get()
	if wailsApp == nil {
		return "", errRuntimeNotReady
	}
	if title == "" {
		title = "Choose a folder to open as a YourMind vault"
	}
	dialog := wailsApp.Dialog.OpenFile().
		SetTitle(title).
		SetMessage(title).
		CanChooseDirectories(true).
		CanChooseFiles(false).
		CanCreateDirectories(true)
	if win := wailsApp.Window.Current(); win != nil {
		dialog.AttachToWindow(win)
	}
	selected, err := dialog.PromptForSingleSelection()
	if err != nil {
		if isDialogCancelled(err) {
			return "", nil
		}
		return "", fmt.Errorf("open directory dialog: %w", err)
	}
	return selected, nil
}

// PickAndAttachFiles opens the native OS file picker and copies the selected files into the
// vault's .yourmind/attachments directory, returning metadata ready to store on a node.
func (a *App) PickAndAttachFiles(vaultID string) ([]model.NodeAttachment, error) {
	wailsApp := application.Get()
	if wailsApp == nil {
		return nil, errRuntimeNotReady
	}
	dialog := wailsApp.Dialog.OpenFile().
		SetTitle("Attach files to node").
		SetMessage("Choose one or more files to copy into your vault").
		CanChooseDirectories(false).
		CanChooseFiles(true)
	if win := wailsApp.Window.Current(); win != nil {
		dialog.AttachToWindow(win)
	}
	selected, err := dialog.PromptForMultipleSelection()
	if err != nil {
		if isDialogCancelled(err) {
			return []model.NodeAttachment{}, nil
		}
		return nil, fmt.Errorf("open file dialog: %w", err)
	}
	return a.svc.AddAttachmentsFromPaths(vaultID, selected)
}

// AttachFileBytes stores a base64-encoded file payload (e.g. drag-and-drop or clipboard image)
// inside the vault's .yourmind/attachments directory.
func (a *App) AttachFileBytes(vaultID, fileName, dataBase64 string) (model.NodeAttachment, error) {
	return a.svc.AddAttachmentBytes(vaultID, fileName, dataBase64)
}

// ReadAttachmentPreview checks whether a vault attachment exists and returns its metadata
// plus an inline data URL for previewable images.
func (a *App) ReadAttachmentPreview(vaultID, relPath string) (model.AttachmentPreview, error) {
	return a.svc.ReadAttachmentPreview(vaultID, relPath)
}

// OpenAttachment opens a vault attachment in the user's default OS application after validating
// vault containment and blocking direct execution of script/executable launcher extensions.
func (a *App) OpenAttachment(vaultID, relPath string) error {
	absPath, err := a.svc.ResolveAttachmentPath(vaultID, relPath)
	if err != nil {
		return err
	}
	if isBlockedExecutableExt(absPath) {
		return errors.New("for safety, executable or script files cannot be launched directly; use Reveal in folder instead")
	}
	if a.openFileFn != nil {
		return a.openFileFn(absPath)
	}
	wailsApp := application.Get()
	if wailsApp == nil {
		return errRuntimeNotReady
	}
	return wailsApp.Browser.OpenFile(absPath)
}

// RevealAttachment highlights a vault attachment inside the OS file manager (Finder / Explorer / Files).
func (a *App) RevealAttachment(vaultID, relPath string) error {
	absPath, err := a.svc.ResolveAttachmentPath(vaultID, relPath)
	if err != nil {
		return err
	}
	if a.revealFn != nil {
		return a.revealFn(absPath)
	}
	switch runtime.GOOS {
	case "darwin":
		return startDetached("open", "-R", "--", absPath)
	case "windows":
		return startDetached("explorer.exe", "/select,"+absPath)
	default:
		wailsApp := application.Get()
		if wailsApp == nil {
			return errRuntimeNotReady
		}
		return wailsApp.Browser.OpenFile(filepath.Dir(absPath))
	}
}

// startDetached starts a file manager command and does not wait for it to finish.
func startDetached(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("reveal attachment: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// isDialogCancelled reports whether the user closed a native Windows file dialog, which Wails
// returns as an error.
func isDialogCancelled(err error) bool {
	return strings.EqualFold(err.Error(), "cancelled by user")
}

// blockedLaunchExts lists file types that run code, or point to something that does, when opened.
var blockedLaunchExts = map[string]bool{
	// Windows
	".exe": true, ".bat": true, ".cmd": true, ".com": true, ".msi": true, ".msix": true,
	".msixbundle": true, ".appx": true, ".appxbundle": true, ".appinstaller": true, ".scr": true,
	".pif": true, ".cpl": true, ".msc": true, ".vbs": true, ".vbe": true, ".js": true, ".jse": true,
	".wsf": true, ".wsh": true, ".ps1": true, ".psm1": true, ".hta": true, ".chm": true,
	".reg": true, ".lnk": true, ".url": true, ".scf": true,
	// macOS
	".command": true, ".tool": true, ".terminal": true, ".action": true, ".workflow": true,
	".app": true, ".pkg": true, ".mpkg": true, ".dmg": true, ".scpt": true, ".scptd": true,
	".applescript": true, ".webloc": true, ".inetloc": true, ".fileloc": true,
	// Linux
	".desktop": true, ".appimage": true, ".run": true, ".deb": true, ".rpm": true,
	// Scripts and runtimes on every platform
	".sh": true, ".bash": true, ".csh": true, ".zsh": true, ".fish": true, ".ksh": true,
	".jar": true, ".jnlp": true, ".py": true, ".pyw": true, ".rb": true, ".pl": true,
}

func isBlockedExecutableExt(absPath string) bool {
	// Windows ignores trailing dots and spaces, and treats text after a colon as a stream name, so
	// "run.exe." and "run.exe::$DATA" both open run.exe.
	name, _, _ := strings.Cut(filepath.Base(absPath), ":")
	return blockedLaunchExts[strings.ToLower(filepath.Ext(strings.TrimRight(name, ". ")))]
}

// AddVault registers an existing or new folder on disk as a vault and makes it active.
func (a *App) AddVault(rawPath, name string, createIfMissing, seedSample bool) (model.VaultInfo, error) {
	return a.svc.AddVault(rawPath, name, createIfMissing, seedSample)
}

// SwitchVault activates a registered vault by ID.
func (a *App) SwitchVault(vaultID string) (model.AppState, error) {
	return a.svc.SwitchVault(vaultID)
}

// RemoveVault unregisters a vault without deleting files on disk.
func (a *App) RemoveVault(vaultID string) (model.AppState, error) {
	return a.svc.RemoveVault(vaultID)
}

// ListTree returns the recursive folder and .ymind map hierarchy for a vault.
func (a *App) ListTree(vaultID string) ([]model.TreeEntry, error) {
	return a.svc.ListTree(vaultID)
}

// CreateFolder creates a new subfolder inside the vault.
func (a *App) CreateFolder(vaultID, parentRel, folderName string) (string, error) {
	return a.svc.CreateFolder(vaultID, parentRel, folderName)
}

// CreateMap creates a new .ymind map inside folderRel.
func (a *App) CreateMap(vaultID, folderRel, title string, initial *model.MindMap) (model.OpenMapResponse, error) {
	return a.svc.CreateMap(vaultID, folderRel, title, initial)
}

// ReadMap reads a .ymind map from the vault.
func (a *App) ReadMap(vaultID, relPath string) (model.OpenMapResponse, error) {
	return a.svc.ReadMap(vaultID, relPath)
}

// SaveMap atomically saves a mind map to its file.
func (a *App) SaveMap(vaultID, relPath string, doc model.MindMap) (model.MindMap, error) {
	return a.svc.SaveMap(vaultID, relPath, doc)
}

// RenameEntry renames a folder or map within its parent folder.
func (a *App) RenameEntry(vaultID, relPath, newName string) (string, error) {
	return a.svc.RenameEntry(vaultID, relPath, newName)
}

// MoveEntry moves a folder or map into targetFolderRel.
func (a *App) MoveEntry(vaultID, sourceRel, targetFolderRel string) (string, error) {
	return a.svc.MoveEntry(vaultID, sourceRel, targetFolderRel)
}

// DuplicateMap duplicates a map inside the same folder.
func (a *App) DuplicateMap(vaultID, sourceRel string) (model.OpenMapResponse, error) {
	return a.svc.DuplicateMap(vaultID, sourceRel)
}

// DeleteEntry deletes a file or folder inside the vault.
func (a *App) DeleteEntry(vaultID, relPath string) error {
	return a.svc.DeleteEntry(vaultID, relPath)
}

// MigrateVaultMaps converts legacy .ymind.json files to .ymind and upgrades older schema
// versions inside the specified registered vault.
func (a *App) MigrateVaultMaps(vaultID string) (model.VaultMigrationResult, error) {
	return a.svc.MigrateVaultMaps(vaultID)
}

// DismissObsidianPrompt suppresses the inline Obsidian plugin install/upgrade prompt for a vault.
func (a *App) DismissObsidianPrompt(vaultPath string) error {
	return a.svc.DismissObsidianPrompt(vaultPath)
}

// GetObsidianStatus discovers local Obsidian vaults and reports YourMind plugin install/upgrade status.
func (a *App) GetObsidianStatus() model.ObsidianStatus {
	if a.obsidian == nil {
		return model.ObsidianStatus{
			BundledVersion: a.svc.GetState().AppVersion,
			Vaults:         []model.ObsidianVaultInfo{},
		}
	}
	return a.obsidian.GetStatus()
}

// InstallObsidianPlugin copies the portable YourMind Obsidian plugin files into a vault's
// .obsidian/plugins/yourmind/ directory and optionally enables it in community-plugins.json.
func (a *App) InstallObsidianPlugin(vaultPath string, enableInObsidian bool) (model.ObsidianVaultInfo, error) {
	if a.obsidian == nil {
		return model.ObsidianVaultInfo{}, errors.New("Obsidian integration service is not initialised")
	}
	return a.obsidian.InstallOrUpgrade(vaultPath, enableInObsidian)
}

// UninstallObsidianPlugin removes the YourMind plugin from an Obsidian vault without deleting maps.
func (a *App) UninstallObsidianPlugin(vaultPath string) (model.ObsidianVaultInfo, error) {
	if a.obsidian == nil {
		return model.ObsidianVaultInfo{}, errors.New("Obsidian integration service is not initialised")
	}
	return a.obsidian.Uninstall(vaultPath)
}

// UpgradeAllObsidianPlugins upgrades every Obsidian vault that has an older YourMind plugin installed.
func (a *App) UpgradeAllObsidianPlugins() (model.ObsidianStatus, error) {
	if a.obsidian == nil {
		return model.ObsidianStatus{}, errors.New("Obsidian integration service is not initialised")
	}
	return a.obsidian.UpgradeAll()
}

// MigrateObsidianVaultMaps converts legacy .ymind.json files to .ymind and upgrades schema versions
// inside an Obsidian vault directory.
func (a *App) MigrateObsidianVaultMaps(vaultPath string) (model.VaultMigrationResult, error) {
	if a.obsidian == nil {
		return model.VaultMigrationResult{}, errors.New("Obsidian integration service is not initialised")
	}
	return a.obsidian.MigrateVaultMaps(vaultPath)
}
