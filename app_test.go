package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/obsidian"
	"github.com/itbm-labs/yourmind/internal/update"
	"github.com/itbm-labs/yourmind/internal/vault"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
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
	if !state.AutoCheckUpdates {
		t.Fatalf("expected autoCheckUpdates default true")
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

type appUpdaterStubHost struct{}

func (appUpdaterStubHost) Emit(string, ...any) bool                              { return true }
func (appUpdaterStubHost) OnEvent(string, func(any)) func()                      { return func() {} }
func (appUpdaterStubHost) OpenWindow(updater.WindowOptions) updater.WindowHandle { return nil }
func (appUpdaterStubHost) Quit()                                                 {}

func TestAppUpdaterBindingsAndPreferences(t *testing.T) {
	cfgDir := t.TempDir()
	store, err := config.NewStore(cfgDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	app := NewApp(vault.NewService(store))

	// Before attaching an updater, status falls back cleanly to idle.
	if st := app.GetUpdateStatus(); st.State != "idle" {
		t.Fatalf("expected idle before updater attached, got %q", st.State)
	}
	if _, err := app.CheckForUpdates(true); err == nil {
		t.Fatalf("expected error before updater attached")
	}

	// Stand up a mock GitHub Releases API server.
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/itbm-labs/yourmind/releases/latest" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tag_name":     "v0.2.0",
				"name":         "YourMind v0.2.0",
				"body":         "Self-updater, linked nodes, and context menu",
				"html_url":     "https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0",
				"published_at": "2026-12-11T00:00:00Z",
				"assets": []map[string]any{
					{
						"name":                 "YourMind-0.2.0-darwin-universal.zip",
						"size":                 1024,
						"browser_download_url": srv.URL + "/download/YourMind-0.2.0-darwin-universal.zip",
					},
				},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	mgr := update.NewManager(store, update.Options{
		Repository:     "itbm-labs/yourmind",
		CurrentVersion: "0.1.0",
		Platform:       "darwin",
		Arch:           "arm64",
		BaseURL:        srv.URL,
		HTTPClient:     srv.Client(),
	})

	u := updater.New(appUpdaterStubHost{})
	var openedURL string
	if err := mgr.AttachUpdater(
		u,
		func(string, func(any)) {},
		func(string, ...any) bool { return true },
		func(raw string) error {
			openedURL = raw
			return nil
		},
	); err != nil {
		t.Fatalf("AttachUpdater: %v", err)
	}
	app.SetUpdater(mgr)

	st, err := app.CheckForUpdates(true)
	if err != nil {
		t.Fatalf("CheckForUpdates: %v", err)
	}
	if st.State != "available" || st.LatestVersion != "0.2.0" || !st.CanAutoInstall {
		t.Fatalf("unexpected update status: %+v", st)
	}

	if err := app.SetAutoCheckUpdates(false); err != nil {
		t.Fatalf("SetAutoCheckUpdates: %v", err)
	}
	if app.GetState().AutoCheckUpdates {
		t.Fatalf("expected autoCheckUpdates=false after update")
	}

	if err := app.SkipUpdateVersion("v0.2.0"); err != nil {
		t.Fatalf("SkipUpdateVersion: %v", err)
	}
	if got := app.GetState().SkippedVersion; got != "0.2.0" {
		t.Fatalf("expected skippedVersion=0.2.0, got %q", got)
	}

	// Valid GitHub release URL opens cleanly; untrusted URLs are rejected.
	if err := app.OpenReleaseURL("https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0"); err != nil {
		t.Fatalf("OpenReleaseURL valid: %v", err)
	}
	if openedURL != "https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0" {
		t.Fatalf("unexpected openedURL: %q", openedURL)
	}
	if err := app.OpenReleaseURL("https://evil.example/payload"); err == nil {
		t.Fatalf("expected untrusted URL to be rejected")
	}
}

func TestBuildDarwinMenuOmitsConflictingMenusAndExternalLinks(t *testing.T) {
	menu := buildDarwinMenu(func() error { return nil })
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
	if menu.FindByLabel("Check for Updates…") == nil {
		t.Fatal("Check for Updates… item should be present in the macOS application menu")
	}
	if menu.FindByLabel(acknowledgementsLabel) == nil {
		t.Fatal("Acknowledgements item should be present in the macOS application menu")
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

func TestAppNodeDetailsURLAndAttachments(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	app := NewApp(vault.NewService(store))

	var openedURL, openedFile, revealedFile string
	app.openURLFn = func(raw string) error {
		openedURL = raw
		return nil
	}
	app.openFileFn = func(abs string) error {
		openedFile = abs
		return nil
	}
	app.revealFn = func(abs string) error {
		revealedFile = abs
		return nil
	}

	// OpenExternalURL allows safe schemes and rejects dangerous schemes.
	if err := app.OpenExternalURL("https://example.com/docs"); err != nil {
		t.Fatalf("OpenExternalURL valid https: %v", err)
	}
	if openedURL != "https://example.com/docs" {
		t.Fatalf("openedURL = %q, want https://example.com/docs", openedURL)
	}
	if err := app.OpenExternalURL("mailto:hello@example.com"); err != nil {
		t.Fatalf("OpenExternalURL valid mailto: %v", err)
	}
	if openedURL != "mailto:hello@example.com" {
		t.Fatalf("openedURL = %q, want mailto:hello@example.com", openedURL)
	}
	for _, unsafe := range []string{"javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi"} {
		if err := app.OpenExternalURL(unsafe); err == nil {
			t.Errorf("OpenExternalURL(%q) should have been rejected", unsafe)
		}
	}

	// Create a vault and verify attachment bindings.
	vaultDir := filepath.Join(t.TempDir(), "DetailsAppVault")
	v, err := app.AddVault(vaultDir, "Details App Vault", true, false)
	if err != nil {
		t.Fatalf("AddVault: %v", err)
	}

	// PickAndAttachFiles fails cleanly before Wails desktop runtime starts.
	if _, err := app.PickAndAttachFiles(v.ID); err == nil || !strings.Contains(err.Error(), "not ready") {
		t.Fatalf("expected not-ready error from PickAndAttachFiles, got %v", err)
	}

	// Attach a safe PDF document and verify preview, open, and reveal.
	pdfData := base64.StdEncoding.EncodeToString([]byte("%PDF-1.4\n%%EOF\n"))
	pdfAtt, err := app.AttachFileBytes(v.ID, "roadmap.pdf", pdfData)
	if err != nil {
		t.Fatalf("AttachFileBytes(pdf): %v", err)
	}
	prev, err := app.ReadAttachmentPreview(v.ID, pdfAtt.Path)
	if err != nil || !prev.Exists || prev.MimeType != "application/pdf" {
		t.Fatalf("unexpected ReadAttachmentPreview: prev=%+v err=%v", prev, err)
	}
	if err := app.OpenAttachment(v.ID, pdfAtt.Path); err != nil {
		t.Fatalf("OpenAttachment(pdf): %v", err)
	}
	if !strings.HasSuffix(filepath.ToSlash(openedFile), pdfAtt.Path) {
		t.Fatalf("unexpected openedFile: %q", openedFile)
	}
	if err := app.RevealAttachment(v.ID, pdfAtt.Path); err != nil {
		t.Fatalf("RevealAttachment(pdf): %v", err)
	}
	if !strings.HasSuffix(filepath.ToSlash(revealedFile), pdfAtt.Path) {
		t.Fatalf("unexpected revealedFile: %q", revealedFile)
	}

	// Executable/script attachments may still be stored and revealed, but MUST NOT be launched directly.
	for _, scriptName := range []string{"deploy.sh", "setup.exe", "run.command"} {
		att, err := app.AttachFileBytes(v.ID, scriptName, base64.StdEncoding.EncodeToString([]byte("#!/bin/sh\necho hi\n")))
		if err != nil {
			t.Fatalf("AttachFileBytes(%s): %v", scriptName, err)
		}
		openedFile = ""
		if err := app.OpenAttachment(v.ID, att.Path); err == nil {
			t.Errorf("OpenAttachment(%s) should have blocked direct executable launch", scriptName)
		}
		if openedFile != "" {
			t.Errorf("openFileFn was unexpectedly invoked for blocked file %s", scriptName)
		}
		if err := app.RevealAttachment(v.ID, att.Path); err != nil {
			t.Errorf("RevealAttachment(%s) should still be allowed: %v", scriptName, err)
		}
	}
}

func TestAppObsidianIntegrationAndEmbeddedBundle(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	vaultSvc := vault.NewService(store)
	vaultSvc.SetAppVersionProvider(func() string { return "1.2.0" })
	app := NewApp(vaultSvc)

	// Unattached Obsidian service must fail gracefully without panicking.
	if st := app.GetObsidianStatus(); len(st.Vaults) != 0 || st.BundleAvailable {
		t.Fatalf("expected empty status before SetObsidian, got %+v", st)
	}
	if _, err := app.InstallObsidianPlugin("/tmp/nope", true); err == nil {
		t.Fatalf("expected error from InstallObsidianPlugin before SetObsidian")
	}

	// Set up two local Obsidian vaults and a temporary obsidian.json.
	rootTmp := t.TempDir()
	vaultA := filepath.Join(rootTmp, "NotesVault")
	vaultB := filepath.Join(rootTmp, "ArchiveVault")
	if err := os.MkdirAll(filepath.Join(vaultA, ".obsidian"), 0o755); err != nil {
		t.Fatalf("mkdir vaultA .obsidian: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(vaultB, ".obsidian", "plugins", "yourmind"), 0o755); err != nil {
		t.Fatalf("mkdir vaultB plugin dir: %v", err)
	}

	// Seed a legacy v1 .ymind.json file in vaultA and register vaultA in YourMind.
	legacyDoc := `{"version":1,"id":"m1","title":"Legacy","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","settings":{"layout":"mindmap","theme":"midnight","edgeStyle":"curved","background":"dots","branchColors":["#6366f1"]},"root":{"id":"root","text":"Legacy","children":[]}}`
	if err := os.WriteFile(filepath.Join(vaultA, "Legacy.ymind.json"), []byte(legacyDoc), 0o644); err != nil {
		t.Fatalf("write legacy map: %v", err)
	}
	if _, err := app.AddVault(vaultA, "NotesVault", false, false); err != nil {
		t.Fatalf("AddVault(vaultA): %v", err)
	}

	// Seed an older 0.1.0 plugin manifest in vaultB.
	oldManifest := `{"id":"yourmind","name":"YourMind","version":"0.1.0","minAppVersion":"1.4.0","description":"Old","author":"ITBM Labs","isDesktopOnly":false}`
	if err := os.WriteFile(filepath.Join(vaultB, ".obsidian", "plugins", "yourmind", "manifest.json"), []byte(oldManifest), 0o644); err != nil {
		t.Fatalf("write old manifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(vaultB, ".obsidian", "plugins", "yourmind", "main.js"), []byte("module.exports={};"), 0o644); err != nil {
		t.Fatalf("write old main.js: %v", err)
	}

	obsJSONPath := filepath.Join(rootTmp, "obsidian.json")
	obsJSONBytes, err := json.Marshal(map[string]any{
		"vaults": map[string]any{
			"a1": map[string]any{"path": vaultA, "ts": 200, "open": true},
			"b2": map[string]any{"path": vaultB, "ts": 100, "open": false},
		},
	})
	if err != nil {
		t.Fatalf("marshal obsidian.json: %v", err)
	}
	if err := os.WriteFile(obsJSONPath, obsJSONBytes, 0o644); err != nil {
		t.Fatalf("write obsidian.json: %v", err)
	}

	obsSvc := obsidian.NewService(store, vaultSvc)
	obsSvc.SetConfigPathsProvider(func() []string { return []string{obsJSONPath} })
	obsSvc.SetAppVersionProvider(func() string { return "1.2.0" })

	// If the real compiled Obsidian bundle is embedded (e.g. during `make test` / CI), validate it!
	mainJS, stylesCSS, hasRealBundle := obsidian.EmbeddedBundle()
	if hasRealBundle {
		if len(mainJS) < 1000 || !strings.Contains(string(mainJS), "module.exports") {
			t.Fatalf("embedded Obsidian main.js looks invalid (len=%d)", len(mainJS))
		}
		if strings.Contains(string(mainJS), "@wailsio") {
			t.Fatalf("embedded Obsidian main.js must not contain @wailsio runtime references")
		}
		if len(stylesCSS) < 500 || !strings.Contains(string(stylesCSS), ".yourmind-root") {
			t.Fatalf("embedded Obsidian styles.css must be non-empty and scoped under .yourmind-root")
		}
	} else {
		obsSvc.SetBundleProvider(func() ([]byte, []byte, bool) {
			return []byte("module.exports = class YourMindPlugin {};\n"), []byte(".yourmind-root { color: inherit; }\n"), true
		})
	}
	app.SetObsidian(obsSvc)

	status := app.GetObsidianStatus()
	if !status.ObsidianDetected || !status.BundleAvailable || status.BundledVersion != "1.2.0" {
		t.Fatalf("unexpected Obsidian status header: %+v", status)
	}
	if len(status.Vaults) != 2 {
		t.Fatalf("expected 2 discovered Obsidian vaults, got %d (%+v)", len(status.Vaults), status.Vaults)
	}

	// Install into vaultA and verify manifest version stamp and community-plugins.json enablement.
	installedA, err := app.InstallObsidianPlugin(vaultA, true)
	if err != nil {
		t.Fatalf("InstallObsidianPlugin(vaultA): %v", err)
	}
	if installedA.PluginStatus != "up-to-date" || installedA.InstalledVersion != "1.2.0" || !installedA.PluginEnabled {
		t.Fatalf("unexpected installed vaultA status: %+v", installedA)
	}
	if installedA.LegacyMapCount != 1 {
		t.Fatalf("expected 1 legacy map in vaultA before migration, got %d", installedA.LegacyMapCount)
	}

	// UpgradeAll should upgrade vaultB from 0.1.0 to 1.2.0.
	afterUpgrade, err := app.UpgradeAllObsidianPlugins()
	if err != nil {
		t.Fatalf("UpgradeAllObsidianPlugins: %v", err)
	}
	for _, v := range afterUpgrade.Vaults {
		if v.PluginStatus != "up-to-date" || v.InstalledVersion != "1.2.0" {
			t.Fatalf("expected all vaults up-to-date after UpgradeAll, got %+v", v)
		}
	}

	// Migrate legacy .ymind.json maps in vaultA to .ymind (schema v2).
	mig, err := app.MigrateObsidianVaultMaps(vaultA)
	if err != nil {
		t.Fatalf("MigrateObsidianVaultMaps(vaultA): %v", err)
	}
	if mig.RenamedCount != 1 || mig.MigratedCount != 1 || len(mig.Errors) != 0 {
		t.Fatalf("unexpected migration result: %+v", mig)
	}
	if _, err := os.Stat(filepath.Join(vaultA, "Legacy.ymind")); err != nil {
		t.Fatalf("expected migrated Legacy.ymind to exist: %v", err)
	}

	// Dismissing the prompt records the vault path in AppState.
	if err := app.DismissObsidianPrompt(vaultA); err != nil {
		t.Fatalf("DismissObsidianPrompt: %v", err)
	}
	if len(app.GetState().DismissedObsidianVaults) != 1 {
		t.Fatalf("expected 1 dismissed Obsidian vault, got %+v", app.GetState().DismissedObsidianVaults)
	}

	// Uninstalling removes the plugin directory while preserving .ymind files.
	removedA, err := app.UninstallObsidianPlugin(vaultA)
	if err != nil {
		t.Fatalf("UninstallObsidianPlugin(vaultA): %v", err)
	}
	if removedA.PluginStatus != "not-installed" {
		t.Fatalf("expected not-installed after uninstall, got %+v", removedA)
	}
	if _, err := os.Stat(filepath.Join(vaultA, "Legacy.ymind")); err != nil {
		t.Fatalf("uninstalling plugin must not delete user maps: %v", err)
	}
}

func TestIsBlockedExecutableExt(t *testing.T) {
	for _, name := range []string{
		"run.exe", "RUN.EXE", "run.exe.", "run.exe. .", "run.exe::$DATA", "tool.AppImage",
		"job.run", "job.bash", "link.webloc", "script.scpt", "console.msc",
	} {
		if !isBlockedExecutableExt(filepath.Join("vault", name)) {
			t.Errorf("%q must be blocked", name)
		}
	}
	for _, name := range []string{"report.pdf", "photo.png", "notes.md", "README", "exe"} {
		if isBlockedExecutableExt(filepath.Join("vault", name)) {
			t.Errorf("%q must be allowed", name)
		}
	}
}
