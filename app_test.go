package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestAppServiceLifecycleAndUnreadyDialog(t *testing.T) {
	cfgDir := t.TempDir()
	store, err := config.NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	app := NewApp(vault.NewService(store))

	state := app.GetState()
	if state.RuntimeMode != "desktop" {
		t.Fatalf("expected runtimeMode desktop, got %q", state.RuntimeMode)
	}

	if err := app.SetColorMode("dark"); err != nil {
		t.Fatalf("SetColorMode: %v", err)
	}
	if got := app.GetState().ColorMode; got != "dark" {
		t.Fatalf("expected colorMode dark, got %q", got)
	}

	vaultDir := filepath.Join(t.TempDir(), "TestVault")
	info, err := app.AddVault(vaultDir, "Test Vault", true, true)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}
	if info.ID == "" || info.Name != "Test Vault" {
		t.Fatalf("unexpected VaultInfo: %+v", info)
	}

	entries, err := app.ListTree(info.ID)
	if err != nil {
		t.Fatalf("ListTree: %v", err)
	}
	if len(entries) == 0 {
		t.Fatalf("expected seeded vault entries, got empty tree")
	}

	// PickVaultFolder must fail gracefully before application.New(...) initialises the desktop runtime.
	if _, err := app.PickVaultFolder("Pick folder"); err == nil || !strings.Contains(err.Error(), "not ready") {
		t.Fatalf("expected not-ready error before Wails runtime starts, got %v", err)
	}
}

func TestBuildDarwinMenuOmitsConflictingMenusAndExternalLinks(t *testing.T) {
	menu := buildDarwinMenu()
	if menu == nil {
		t.Fatal("buildDarwinMenu returned nil")
	}
	if menu.FindByLabel("View") != nil {
		t.Fatal("View menu must not be present (it hijacks Cmd+0/+/-/R from the canvas)")
	}
	if menu.FindByLabel("Help") != nil {
		t.Fatal("Help menu must not be present (Wails default Help menu links to wails.io)")
	}
	if menu.FindByLabel("Edit") == nil {
		t.Fatal("Edit submenu should be present for macOS Cut/Copy/Paste/Select All")
	}
	for _, forbidden := range []application.Role{
		application.Undo,
		application.Redo,
		application.Delete,
		application.ResetZoom,
		application.ZoomIn,
		application.ZoomOut,
		application.Reload,
		application.ForceReload,
	} {
		if menu.FindByRole(forbidden) != nil {
			t.Fatalf("forbidden conflicting role %v found in macOS menu", forbidden)
		}
	}
	for _, required := range []application.Role{
		application.Cut,
		application.Copy,
		application.Paste,
		application.SelectAll,
	} {
		if menu.FindByRole(required) == nil {
			t.Fatalf("expected clipboard editing role %v in macOS Edit menu", required)
		}
	}
}
