package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/update"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// App exposes local vault, mind map, and self-update operations to the Wails v3 desktop frontend.
type App struct {
	svc     *vault.Service
	updater *update.Manager
}

// NewApp constructs a Wails-bound App service backed by the local vault service.
func NewApp(svc *vault.Service) *App {
	return &App{svc: svc}
}

// SetUpdater attaches the self-update manager to the App service.
func (a *App) SetUpdater(mgr *update.Manager) {
	a.updater = mgr
}

// GetState returns registered vaults, active vault, last map path, and UI preferences.
func (a *App) GetState() model.AppState {
	return a.svc.GetState()
}

// SetColorMode persists the preferred theme mode (light, dark, system).
func (a *App) SetColorMode(mode string) error {
	return a.svc.SetColorMode(mode)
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
		return a.GetUpdateStatus(), errors.New("self-updater is not initialised")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return a.updater.Check(ctx, manual)
}

// DownloadUpdate downloads, verifies, and stages the pending update archive for swap.
func (a *App) DownloadUpdate() (model.UpdateStatus, error) {
	if a.updater == nil {
		return a.GetUpdateStatus(), errors.New("self-updater is not initialised")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return a.updater.DownloadAndInstall(ctx)
}

// RestartToApplyUpdate spawns the Wails v3 swap helper and restarts YourMind into the new version.
func (a *App) RestartToApplyUpdate() error {
	if a.updater == nil {
		return errors.New("self-updater is not initialised")
	}
	return a.updater.RestartToApply(context.Background())
}

// SkipUpdateVersion records a release version to ignore during automatic background checks.
func (a *App) SkipUpdateVersion(ver string) error {
	if a.updater == nil {
		return errors.New("self-updater is not initialised")
	}
	return a.updater.SkipVersion(ver)
}

// SetAutoCheckUpdates persists whether YourMind silently checks for updates on startup.
func (a *App) SetAutoCheckUpdates(enabled bool) error {
	if a.updater == nil {
		return errors.New("self-updater is not initialised")
	}
	return a.updater.SetAutoCheck(enabled)
}

// OpenReleaseURL opens a verified YourMind GitHub release page in the user's browser.
func (a *App) OpenReleaseURL(rawURL string) error {
	if a.updater == nil {
		return errors.New("self-updater is not initialised")
	}
	return a.updater.OpenReleaseURL(rawURL)
}

// PickVaultFolder opens the native OS folder chooser dialog so the user can pick a vault directory.
func (a *App) PickVaultFolder(title string) (string, error) {
	wailsApp := application.Get()
	if wailsApp == nil {
		return "", errors.New("desktop runtime is not ready")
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
		// Cancelling the native Common Item Dialog on Windows returns "cancelled by user".
		if strings.EqualFold(err.Error(), "cancelled by user") {
			return "", nil
		}
		return "", fmt.Errorf("open directory dialog: %w", err)
	}
	return selected, nil
}

// AddVault registers an existing or new folder on disk as a vault and makes it active.
func (a *App) AddVault(rawPath, name string, createIfMissing, seedSample bool) (model.VaultInfo, error) {
	return a.svc.AddVault(rawPath, name, createIfMissing, seedSample)
}

// SwitchVault activates a registered vault by ID.
func (a *App) SwitchVault(vaultID string) (model.AppState, error) {
	return a.svc.SwitchVault(vaultID)
}

// RenameVault updates a registered vault's display label.
func (a *App) RenameVault(vaultID, newName string) (model.AppState, error) {
	return a.svc.RenameVault(vaultID, newName)
}

// RemoveVault unregisters a vault without deleting files on disk.
func (a *App) RemoveVault(vaultID string) (model.AppState, error) {
	return a.svc.RemoveVault(vaultID)
}

// ListTree returns the recursive folder and .ymind.json file hierarchy for a vault.
func (a *App) ListTree(vaultID string) ([]model.TreeEntry, error) {
	return a.svc.ListTree(vaultID)
}

// CreateFolder creates a new subfolder inside the vault.
func (a *App) CreateFolder(vaultID, parentRel, folderName string) (string, error) {
	return a.svc.CreateFolder(vaultID, parentRel, folderName)
}

// CreateMap creates a new .ymind.json map inside folderRel.
func (a *App) CreateMap(vaultID, folderRel, title string, initial *model.MindMap) (model.OpenMapResponse, error) {
	return a.svc.CreateMap(vaultID, folderRel, title, initial)
}

// ReadMap reads a .ymind.json file from the vault.
func (a *App) ReadMap(vaultID, relPath string) (model.OpenMapResponse, error) {
	return a.svc.ReadMap(vaultID, relPath)
}

// SaveMap atomically saves a mind map to its .ymind.json file.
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
