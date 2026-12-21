package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/version"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
	ghprovider "github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

const (
	// EventUpdateStatus is emitted to the frontend whenever the updater's status changes.
	EventUpdateStatus = "yourmind:update-status"

	// EventOpenUpdates is emitted (e.g. from the macOS application menu) to open the in-app Update dialog.
	EventOpenUpdates = "yourmind:open-updates"

	metaCanAutoInstall = "yourmind.canAutoInstall"
	checksumAssetName  = "checksums.txt"
)

// Options configures a Manager instance. Zero values use production defaults
// targeting github.com/itbm-labs/yourmind and version.Current().
type Options struct {
	Repository     string
	CurrentVersion string
	Platform       string
	Arch           string
	BaseURL        string
	HTTPClient     *http.Client
}

// Manager coordinates Wails v3's built-in updater with YourMind's local config
// store and React frontend status events.
type Manager struct {
	mu      sync.RWMutex
	store   *config.Store
	opts    Options
	updater *updater.Updater
	emit    func(name string, data ...any) bool
	openURL func(rawURL string) error
	status  model.UpdateStatus
}

// NewManager creates an update manager backed by store. Call Attach (in desktop
// mode) or AttachUpdater (in tests) to bind a Wails v3 *updater.Updater.
func NewManager(store *config.Store, opts Options) *Manager {
	if strings.TrimSpace(opts.Repository) == "" {
		opts.Repository = version.Repo
	}
	if strings.TrimSpace(opts.CurrentVersion) == "" {
		opts.CurrentVersion = version.Current()
	}
	if strings.TrimSpace(opts.Platform) == "" {
		opts.Platform = runtime.GOOS
	}
	if strings.TrimSpace(opts.Arch) == "" {
		opts.Arch = runtime.GOARCH
	}

	var skipped string
	if store != nil {
		skipped = strings.TrimPrefix(strings.TrimSpace(store.Snapshot().SkippedVersion), "v")
	}

	return &Manager{
		store: store,
		opts:  opts,
		status: model.UpdateStatus{
			State:          string(updater.StateIdle),
			CurrentVersion: opts.CurrentVersion,
			SkippedVersion: skipped,
		},
	}
}

// Attach wires the manager into a running Wails v3 application, initialising
// app.Updater in headless mode (WindowNone) with the GitHub Releases provider
// and forwarding all lifecycle & progress events to the frontend.
func (m *Manager) Attach(app *application.App) error {
	if app == nil || app.Updater == nil {
		return errors.New("update manager: wails application is not initialised")
	}

	onEvent := func(name string, cb func(payload any)) {
		app.Event.On(name, func(e *application.CustomEvent) {
			var data any
			if e != nil {
				data = e.Data
			}
			cb(data)
		})
	}
	emit := func(name string, data ...any) bool {
		return app.Event.Emit(name, data...)
	}
	openURL := func(rawURL string) error {
		return app.Browser.OpenURL(rawURL)
	}

	return m.AttachUpdater(app.Updater, onEvent, emit, openURL)
}

// AttachUpdater binds an arbitrary *updater.Updater (real Wails app.Updater or
// one constructed in unit tests) and registers event subscriptions.
func (m *Manager) AttachUpdater(
	u *updater.Updater,
	onEvent func(name string, cb func(payload any)),
	emit func(name string, data ...any) bool,
	openURL func(rawURL string) error,
) error {
	if u == nil {
		return errors.New("update manager: updater is nil")
	}

	ghProv, err := ghprovider.New(ghprovider.Config{
		Repository:    m.opts.Repository,
		BaseURL:       m.opts.BaseURL,
		HTTPClient:    m.opts.HTTPClient,
		AssetMatcher:  MatchReleaseAsset,
		ChecksumAsset: checksumAssetName,
	})
	if err != nil {
		return fmt.Errorf("init github update provider: %w", err)
	}

	wrappedProv := &yourMindProvider{
		inner: ghProv,
		history: &releaseHistory{
			client:     m.opts.HTTPClient,
			baseURL:    m.opts.BaseURL,
			repository: m.opts.Repository,
		},
		platform: m.opts.Platform,
		arch:     m.opts.Arch,
	}

	err = u.Init(updater.Config{
		CurrentVersion: m.opts.CurrentVersion,
		Providers:      []updater.Provider{wrappedProv},
		Platform:       m.opts.Platform,
		Arch:           m.opts.Arch,
		Window:         updater.WindowNone,
	})
	if err != nil && !errors.Is(err, updater.ErrAlreadyConfigured) {
		return fmt.Errorf("init wails updater: %w", err)
	}

	m.mu.Lock()
	m.updater = u
	m.emit = emit
	m.openURL = openURL
	skipped := m.status.SkippedVersion
	m.mu.Unlock()

	if skipped != "" {
		u.SkipVersion(skipped)
	}

	if onEvent != nil {
		m.subscribeEvents(onEvent)
	}
	return nil
}

func (m *Manager) subscribeEvents(onEvent func(name string, cb func(payload any))) {
	onEvent(updater.EventCheckStarted, func(any) {
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateChecking)
			st.ErrorMessage = ""
		})
	})

	onEvent(updater.EventNoUpdate, func(any) {
		m.updateAndEmit(markUpToDate)
	})

	onEvent(updater.EventUpdateAvailable, func(payload any) {
		rel := decodeRelease(payload)
		m.updateAndEmit(func(st *model.UpdateStatus) { markAvailable(st, rel) })
	})

	onEvent(updater.EventDownloadStarted, func(payload any) {
		rel := decodeRelease(payload)
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateDownloading)
			st.ErrorMessage = ""
			st.Downloaded = 0
			applyReleaseToStatus(st, rel)
			if rel != nil && rel.Artifact.Size > 0 {
				st.Total = rel.Artifact.Size
			}
		})
	})

	onEvent(updater.EventDownloadProgress, func(payload any) {
		prog := decodeProgress(payload)
		if prog == nil {
			return
		}
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateDownloading)
			st.Downloaded = prog.Written
			if prog.Total > 0 {
				st.Total = prog.Total
			}
		})
	})

	onEvent(updater.EventVerifying, func(any) {
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateVerifying)
		})
	})

	onEvent(updater.EventInstalling, func(any) {
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateInstalling)
		})
	})

	onEvent(updater.EventUpdateReady, func(payload any) {
		rel := decodeRelease(payload)
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateReady)
			st.ErrorMessage = ""
			applyReleaseToStatus(st, rel)
			if st.Total > 0 {
				st.Downloaded = st.Total
			}
		})
	})

	onEvent(updater.EventError, func(payload any) {
		info := decodeErrorInfo(payload)
		msg := "Update failed"
		if info != nil && strings.TrimSpace(info.Message) != "" {
			msg = info.Message
		}
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateError)
			st.ErrorMessage = msg
			st.CheckedAt = time.Now().UTC().Format(time.RFC3339)
		})
	})
}

// GetStatus returns a snapshot of the updater's current state.
func (m *Manager) GetStatus() model.UpdateStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.status
}

// Check queries GitHub Releases for a newer version via Wails v3's Updater.
// When manual is true, a previously skipped version is surfaced again so
// explicit user checks always show available releases.
func (m *Manager) Check(ctx context.Context, manual bool) (model.UpdateStatus, error) {
	m.mu.RLock()
	u := m.updater
	savedSkipped := m.status.SkippedVersion
	m.mu.RUnlock()
	if u == nil {
		return m.GetStatus(), errors.New("updater is not initialised")
	}

	if manual && savedSkipped != "" {
		u.SkipVersion("")
	} else {
		u.SkipVersion(savedSkipped)
	}

	rel, err := u.Check(ctx)

	if manual && savedSkipped != "" {
		// Keep persisted skip preference intact for future background checks unless cleared.
		u.SkipVersion(savedSkipped)
	}

	if err != nil {
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateError)
			st.ErrorMessage = err.Error()
			st.CheckedAt = time.Now().UTC().Format(time.RFC3339)
		})
		return m.GetStatus(), err
	}

	if rel == nil {
		m.updateAndEmit(markUpToDate)
		return m.GetStatus(), nil
	}

	m.updateAndEmit(func(st *model.UpdateStatus) { markAvailable(st, rel) })
	return m.GetStatus(), nil
}

// DownloadAndInstall downloads, verifies, and stages the pending update via
// Wails v3's Updater so it is ready for RestartToApply.
func (m *Manager) DownloadAndInstall(ctx context.Context) (model.UpdateStatus, error) {
	m.mu.RLock()
	u := m.updater
	canAuto := m.status.CanAutoInstall
	m.mu.RUnlock()
	if u == nil {
		return m.GetStatus(), errors.New("updater is not initialised")
	}
	if !canAuto {
		return m.GetStatus(), errors.New("this release does not include an auto-install archive for this platform; please download it from GitHub")
	}

	if err := u.DownloadAndInstall(ctx); err != nil {
		m.updateAndEmit(func(st *model.UpdateStatus) {
			st.State = string(updater.StateError)
			st.ErrorMessage = err.Error()
		})
		return m.GetStatus(), err
	}

	m.updateAndEmit(func(st *model.UpdateStatus) {
		st.State = string(updater.StateReady)
		st.ErrorMessage = ""
		if st.Total > 0 {
			st.Downloaded = st.Total
		}
	})
	return m.GetStatus(), nil
}

// RestartToApply hands the verified update to Wails v3's helper process and
// initiates a graceful restart into the new version.
func (m *Manager) RestartToApply(ctx context.Context) error {
	m.mu.RLock()
	u := m.updater
	m.mu.RUnlock()
	if u == nil {
		return errors.New("updater is not initialised")
	}
	return u.Restart(ctx)
}

// SkipVersion persists a skipped version and tells Wails v3's Updater to ignore
// it during automatic background checks.
func (m *Manager) SkipVersion(ver string) error {
	clean := strings.TrimPrefix(strings.TrimSpace(ver), "v")
	if m.store != nil {
		if err := m.store.Update(func(cfg *model.AppConfig) error {
			cfg.SkippedVersion = clean
			return nil
		}); err != nil {
			return err
		}
	}

	m.mu.RLock()
	u := m.updater
	m.mu.RUnlock()
	if u != nil {
		u.SkipVersion(clean)
	}

	m.updateAndEmit(func(st *model.UpdateStatus) {
		st.SkippedVersion = clean
		if clean != "" && st.LatestVersion == clean && st.State == string(updater.StateAvailable) {
			st.State = string(updater.StateUpToDate)
		}
	})
	return nil
}

// SetAutoCheck persists whether YourMind silently checks for updates on launch.
func (m *Manager) SetAutoCheck(enabled bool) error {
	if m.store == nil {
		return errors.New("config store is not available")
	}
	return m.store.Update(func(cfg *model.AppConfig) error {
		v := enabled
		cfg.AutoCheckUpdates = &v
		return nil
	})
}

// OpenReleaseURL opens a validated GitHub release URL in the user's default browser.
func (m *Manager) OpenReleaseURL(rawURL string) error {
	target := strings.TrimSpace(rawURL)
	if target == "" {
		m.mu.RLock()
		target = m.status.ReleaseURL
		m.mu.RUnlock()
	}
	if target == "" {
		target = "https://github.com/" + m.opts.Repository + "/releases"
	}
	if err := validateReleaseURL(target, m.opts.Repository); err != nil {
		return err
	}
	m.mu.RLock()
	openFn := m.openURL
	m.mu.RUnlock()
	if openFn == nil {
		return errors.New("desktop browser launcher is not ready")
	}
	return openFn(target)
}

func validateReleaseURL(rawURL, repo string) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("invalid release URL: %w", err)
	}
	if u.Scheme != "https" || !strings.EqualFold(u.Host, "github.com") {
		return errors.New("release URL must point to https://github.com")
	}
	expectedPrefix := "/" + strings.ToLower(strings.Trim(repo, "/")) + "/"
	if strings.Contains(u.Path, "\\") {
		return errors.New("release URL must not contain a backslash")
	}
	// Resolve ".." segments first, because a browser does so before it opens the page.
	cleanPath := strings.ToLower(path.Clean(u.Path))
	if !strings.HasPrefix(cleanPath, expectedPrefix) && cleanPath != strings.TrimSuffix(expectedPrefix, "/") {
		return fmt.Errorf("release URL must belong to repository %s", repo)
	}
	return nil
}

// markUpToDate clears every release field and keeps the version and skip preference.
func markUpToDate(st *model.UpdateStatus) {
	*st = model.UpdateStatus{
		State:          string(updater.StateUpToDate),
		CurrentVersion: st.CurrentVersion,
		SkippedVersion: st.SkippedVersion,
		CheckedAt:      time.Now().UTC().Format(time.RFC3339),
	}
}

func markAvailable(st *model.UpdateStatus, rel *updater.Release) {
	st.State = string(updater.StateAvailable)
	st.ErrorMessage = ""
	st.Downloaded = 0
	st.CheckedAt = time.Now().UTC().Format(time.RFC3339)
	applyReleaseToStatus(st, rel)
}

func (m *Manager) updateAndEmit(mutate func(st *model.UpdateStatus)) {
	m.mu.Lock()
	mutate(&m.status)
	snapshot := m.status
	emit := m.emit
	m.mu.Unlock()
	if emit != nil {
		emit(EventUpdateStatus, snapshot)
	}
}

// --- Custom Provider Wrapper & Asset Matching ---

type yourMindProvider struct {
	inner    *ghprovider.Provider
	history  *releaseHistory
	platform string
	arch     string
}

func (p *yourMindProvider) Name() string {
	return p.inner.Name()
}

func (p *yourMindProvider) Check(ctx context.Context, req updater.CheckRequest) (*updater.Release, error) {
	rel, err := p.inner.Check(ctx, req)
	if err != nil || rel == nil {
		return rel, err
	}
	if rel.Metadata == nil {
		rel.Metadata = map[string]any{}
	}
	plat := req.Platform
	if plat == "" {
		plat = p.platform
	}
	arch := req.Arch
	if arch == "" {
		arch = p.arch
	}
	rel.Metadata[metaCanAutoInstall] = IsAutoInstallAsset(plat, arch, rel.Artifact.Filename)

	// A failed history lookup must not hide the update, so report it as incomplete.
	notes, historyErr := p.history.since(ctx, req.CurrentVersion, rel)
	rel.Metadata[metaReleases] = notes
	rel.Metadata[metaReleasesIncomplete] = historyErr != nil
	return rel, nil
}

func (p *yourMindProvider) Download(ctx context.Context, rel *updater.Release, dst io.Writer, onProgress func(written, total int64)) error {
	return p.inner.Download(ctx, rel, dst, onProgress)
}

// MatchReleaseAsset selects the best GitHub Release asset for req.
// Priority:
//  1. An in-place auto-installable archive for the running OS & architecture
//     (e.g. darwin-universal.zip on macOS, linux-amd64.tar.gz on Linux, windows-amd64.zip on Windows).
//  2. A manual installer for the running OS & architecture (e.g. darwin-universal.dmg).
//  3. Any primary non-sidecar release asset so cross-platform users still receive
//     version notifications with a link to GitHub Releases.
func MatchReleaseAsset(req updater.CheckRequest, assets []ghprovider.ReleaseAsset) int {
	plat := strings.ToLower(req.Platform)
	arch := strings.ToLower(req.Arch)

	// Pass 1: auto-installable archive matching platform + arch (or darwin universal).
	for i, a := range assets {
		if isSidecarAsset(a.Name) {
			continue
		}
		if IsAutoInstallAsset(plat, arch, a.Name) {
			return i
		}
	}

	// Pass 2: manual platform installer (e.g. .dmg on macOS, .AppImage/.deb on Linux).
	for i, a := range assets {
		if isSidecarAsset(a.Name) {
			continue
		}
		lower := strings.ToLower(a.Name)
		if matchesPlatform(lower, plat) && matchesArch(lower, plat, arch) {
			return i
		}
	}

	// Pass 3: any non-sidecar release asset so the user is still notified of new releases.
	for i, a := range assets {
		if !isSidecarAsset(a.Name) {
			return i
		}
	}
	return -1
}

// IsAutoInstallAsset reports whether filename is an extractable/swappable release
// payload suitable for Wails v3's automated in-place self-updater on platform/arch.
func IsAutoInstallAsset(platform, arch, filename string) bool {
	lower := strings.ToLower(filename)
	if isSidecarAsset(lower) {
		return false
	}
	plat := strings.ToLower(platform)
	arch = strings.ToLower(arch)
	if !matchesPlatform(lower, plat) || !matchesArch(lower, plat, arch) {
		return false
	}

	switch plat {
	case "darwin":
		return strings.HasSuffix(lower, ".zip") || strings.HasSuffix(lower, ".tar.gz") || strings.HasSuffix(lower, ".tgz")
	case "linux":
		return strings.HasSuffix(lower, ".tar.gz") || strings.HasSuffix(lower, ".tgz") || strings.HasSuffix(lower, ".zip")
	case "windows":
		if strings.Contains(lower, "-installer.") || strings.Contains(lower, "_installer.") {
			return false
		}
		return strings.HasSuffix(lower, ".zip") || strings.HasSuffix(lower, ".exe")
	default:
		return false
	}
}

func isSidecarAsset(name string) bool {
	lower := strings.ToLower(name)
	for _, ext := range []string{".sig", ".asc", ".sha256", ".sha512", ".sums", ".checksum", ".checksums"} {
		if strings.HasSuffix(lower, ext) {
			return true
		}
	}
	for _, token := range []string{"checksums", "sha256sums", "sha512sums"} {
		if lower == token || strings.HasPrefix(lower, token+".") {
			return true
		}
	}
	return false
}

func matchesPlatform(lowerName, plat string) bool {
	switch plat {
	case "darwin":
		return strings.Contains(lowerName, "darwin") || strings.Contains(lowerName, "macos") || strings.Contains(lowerName, "osx")
	case "windows":
		return strings.Contains(lowerName, "windows") || strings.Contains(lowerName, "win64") || strings.Contains(lowerName, "win32")
	case "linux":
		return strings.Contains(lowerName, "linux")
	case "":
		return true
	default:
		return strings.Contains(lowerName, plat)
	}
}

func matchesArch(lowerName, plat, arch string) bool {
	if arch == "" {
		return true
	}
	if plat == "darwin" && strings.Contains(lowerName, "universal") {
		return true
	}
	if strings.Contains(lowerName, arch) {
		return true
	}
	if arch == "amd64" && (strings.Contains(lowerName, "x86_64") || strings.Contains(lowerName, "x64")) {
		return true
	}
	if arch == "arm64" && strings.Contains(lowerName, "aarch64") {
		return true
	}
	return false
}

// --- Event payload decoding helpers ---

func applyReleaseToStatus(st *model.UpdateStatus, rel *updater.Release) {
	if rel == nil {
		return
	}
	st.LatestVersion = strings.TrimPrefix(strings.TrimSpace(rel.Version), "v")
	st.ReleaseName = rel.Name
	if !rel.PublishedAt.IsZero() {
		st.PublishedAt = rel.PublishedAt.UTC().Format(time.RFC3339)
	}
	st.AssetName = rel.Artifact.Filename
	st.AssetSize = rel.Artifact.Size
	if rel.Artifact.Size > 0 {
		st.Total = rel.Artifact.Size
	}
	if rel.Metadata != nil {
		if u, ok := rel.Metadata["github.release.htmlURL"].(string); ok && u != "" {
			st.ReleaseURL = u
		}
		if auto, ok := rel.Metadata[metaCanAutoInstall].(bool); ok {
			st.CanAutoInstall = auto
		}
		st.Releases = decodeReleaseNotes(rel.Metadata[metaReleases])
		st.ReleasesIncomplete, _ = rel.Metadata[metaReleasesIncomplete].(bool)
	}
}

func decodeRelease(payload any) *updater.Release {
	switch v := payload.(type) {
	case *updater.Release:
		return v
	case updater.Release:
		cp := v
		return &cp
	case []any:
		if len(v) > 0 {
			return decodeRelease(v[0])
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil
	}
	var rel updater.Release
	if err := json.Unmarshal(raw, &rel); err != nil || rel.Version == "" {
		return nil
	}
	return &rel
}

func decodeProgress(payload any) *updater.Progress {
	switch v := payload.(type) {
	case updater.Progress:
		return &v
	case *updater.Progress:
		return v
	case []any:
		if len(v) > 0 {
			return decodeProgress(v[0])
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil
	}
	var p updater.Progress
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil
	}
	return &p
}

func decodeErrorInfo(payload any) *updater.ErrorInfo {
	switch v := payload.(type) {
	case updater.ErrorInfo:
		return &v
	case *updater.ErrorInfo:
		return v
	case []any:
		if len(v) > 0 {
			return decodeErrorInfo(v[0])
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil
	}
	var info updater.ErrorInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return nil
	}
	return &info
}
