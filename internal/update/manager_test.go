package update

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/wailsapp/wails/v3/pkg/updater"
	ghprovider "github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

type stubHost struct {
	mu        sync.Mutex
	listeners map[string][]func(any)
	quitCount int
}

func newStubHost() *stubHost {
	return &stubHost{listeners: map[string][]func(any){}}
}

func (h *stubHost) Emit(name string, data ...any) bool {
	h.mu.Lock()
	cbs := append([]func(any){}, h.listeners[name]...)
	h.mu.Unlock()
	var payload any
	if len(data) == 1 {
		payload = data[0]
	} else if len(data) > 1 {
		payload = data
	}
	for _, cb := range cbs {
		cb(payload)
	}
	return true
}

func (h *stubHost) OnEvent(name string, callback func(payload any)) func() {
	h.mu.Lock()
	h.listeners[name] = append(h.listeners[name], callback)
	h.mu.Unlock()
	return func() {}
}

func (h *stubHost) OpenWindow(updater.WindowOptions) updater.WindowHandle { return nil }
func (h *stubHost) Quit() {
	h.mu.Lock()
	h.quitCount++
	h.mu.Unlock()
}

func buildTestZipPayload(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("YourMind.app/Contents/Info.plist")
	if err != nil {
		t.Fatalf("zip create plist: %v", err)
	}
	_, _ = w.Write([]byte("<plist><dict><key>CFBundleExecutable</key><string>YourMind</string></dict></plist>"))
	w2, err := zw.Create("YourMind.app/Contents/MacOS/YourMind")
	if err != nil {
		t.Fatalf("zip create bin: %v", err)
	}
	_, _ = w2.Write([]byte("#!/bin/sh\necho ok\n"))
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func TestMatchReleaseAssetPriorities(t *testing.T) {
	assets := []ghprovider.ReleaseAsset{
		{Name: "YourMind-v0.2.0-darwin-universal.dmg"},
		{Name: "YourMind-v0.2.0-darwin-universal.dmg.sha256"},
		{Name: "YourMind-v0.2.0-darwin-universal.zip"},
		{Name: "checksums.txt"},
	}

	idx := MatchReleaseAsset(updater.CheckRequest{Platform: "darwin", Arch: "arm64"}, assets)
	if idx != 2 {
		t.Fatalf("expected darwin universal zip (idx 2), got %d (%v)", idx, assets[idx].Name)
	}
	if !IsAutoInstallAsset("darwin", "arm64", assets[idx].Name) {
		t.Fatalf("expected zip to be auto-installable on darwin/arm64")
	}

	dmgOnly := []ghprovider.ReleaseAsset{
		{Name: "YourMind-v0.1.0-darwin-universal.dmg"},
		{Name: "YourMind-v0.1.0-darwin-universal.dmg.sha256"},
	}
	idx = MatchReleaseAsset(updater.CheckRequest{Platform: "darwin", Arch: "arm64"}, dmgOnly)
	if idx != 0 {
		t.Fatalf("expected fallback to dmg (idx 0), got %d", idx)
	}
	if IsAutoInstallAsset("darwin", "arm64", dmgOnly[idx].Name) {
		t.Fatalf("expected dmg NOT to be auto-installable")
	}
}

func TestManagerCheckDownloadVerifyAndSkipFlow(t *testing.T) {
	zipPayload := buildTestZipPayload(t)
	sum := sha256.Sum256(zipPayload)
	checksumsBody := fmt.Sprintf("%s  YourMind-v0.2.0-darwin-universal.zip\n", hex.EncodeToString(sum[:]))

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/itbm-labs/yourmind/releases/latest":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tag_name":     "v0.2.0",
				"name":         "YourMind v0.2.0",
				"body":         "Self updater, copy/paste, linked nodes, and context menu.",
				"html_url":     "https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0",
				"published_at": "2026-12-11T10:00:00Z",
				"assets": []map[string]any{
					{
						"id":           1,
						"name":         "YourMind-v0.2.0-darwin-universal.dmg",
						"content_type": "application/x-apple-diskimage",
						"size":         1234,
						"url":          srvURL + "/assets/dmg",
					},
					{
						"id":           2,
						"name":         "YourMind-v0.2.0-darwin-universal.zip",
						"content_type": "application/zip",
						"size":         len(zipPayload),
						"url":          srvURL + "/assets/zip",
					},
					{
						"id":           3,
						"name":         "checksums.txt",
						"content_type": "text/plain",
						"size":         len(checksumsBody),
						"url":          srvURL + "/assets/checksums",
					},
				},
			})
		case "/assets/zip":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(zipPayload)
		case "/assets/checksums":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(checksumsBody))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	host := newStubHost()
	u := updater.New(host)
	var emitted []model.UpdateStatus
	mgr := NewManager(store, Options{
		Repository:     "itbm-labs/yourmind",
		CurrentVersion: "0.1.0",
		Platform:       "darwin",
		Arch:           "arm64",
		BaseURL:        srv.URL,
		HTTPClient:     srv.Client(),
	})

	if err := mgr.AttachUpdater(
		u,
		func(name string, cb func(any)) { host.OnEvent(name, cb) },
		func(name string, data ...any) bool {
			if name == EventUpdateStatus && len(data) == 1 {
				if st, ok := data[0].(model.UpdateStatus); ok {
					emitted = append(emitted, st)
				}
			}
			return true
		},
		nil,
	); err != nil {
		t.Fatalf("AttachUpdater: %v", err)
	}

	// Check finds v0.2.0 and picks the auto-installable .zip asset.
	st, err := mgr.Check(context.Background(), true)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if st.State != "available" || st.LatestVersion != "0.2.0" || !st.CanAutoInstall {
		t.Fatalf("unexpected check status: %+v", st)
	}
	if st.AssetName != "YourMind-v0.2.0-darwin-universal.zip" {
		t.Fatalf("expected zip asset, got %q", st.AssetName)
	}

	// Skip suppresses background check but manual check still reveals the release.
	if err := mgr.SkipVersion("0.2.0"); err != nil {
		t.Fatalf("SkipVersion: %v", err)
	}
	bgStatus, err := mgr.Check(context.Background(), false)
	if err != nil {
		t.Fatalf("background Check: %v", err)
	}
	if bgStatus.State != "up-to-date" {
		t.Fatalf("expected skipped version to yield up-to-date on background check, got %q", bgStatus.State)
	}
	manualStatus, err := mgr.Check(context.Background(), true)
	if err != nil {
		t.Fatalf("manual Check: %v", err)
	}
	if manualStatus.State != "available" || manualStatus.LatestVersion != "0.2.0" {
		t.Fatalf("expected manual check to show skipped version, got %+v", manualStatus)
	}

	// DownloadAndInstall streams, verifies SHA-256 against checksums.txt, extracts .app, and reaches ready.
	readyStatus, err := mgr.DownloadAndInstall(context.Background())
	if err != nil {
		t.Fatalf("DownloadAndInstall: %v", err)
	}
	if readyStatus.State != "ready" {
		t.Fatalf("expected ready state after download+verify+extract, got %+v", readyStatus)
	}
	if len(emitted) == 0 {
		t.Fatalf("expected status events to be emitted")
	}
}

func TestManagerRejectsBadChecksumAndHandlesManualOnlyDmg(t *testing.T) {
	zipPayload := buildTestZipPayload(t)
	badChecksum := strings.Repeat("0", 64) + "  YourMind-v0.2.0-darwin-universal.zip\n"

	var srvURL string
	mode := "bad-checksum"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/itbm-labs/yourmind/releases/latest":
			w.Header().Set("Content-Type", "application/json")
			if mode == "dmg-only" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"tag_name": "v0.1.0",
					"name":     "YourMind v0.1.0",
					"html_url": "https://github.com/itbm-labs/yourmind/releases/tag/v0.1.0",
					"assets": []map[string]any{
						{
							"id":   1,
							"name": "YourMind-v0.1.0-darwin-universal.dmg",
							"size": 1000,
							"url":  srvURL + "/assets/dmg",
						},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tag_name": "v0.2.0",
				"name":     "YourMind v0.2.0",
				"html_url": "https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0",
				"assets": []map[string]any{
					{
						"id":   2,
						"name": "YourMind-v0.2.0-darwin-universal.zip",
						"size": len(zipPayload),
						"url":  srvURL + "/assets/zip",
					},
					{
						"id":   3,
						"name": "checksums.txt",
						"size": len(badChecksum),
						"url":  srvURL + "/assets/checksums",
					},
				},
			})
		case "/assets/zip":
			_, _ = w.Write(zipPayload)
		case "/assets/checksums":
			_, _ = w.Write([]byte(badChecksum))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	// Case 1: tampered checksum fails verification closed.
	host1 := newStubHost()
	mgr1 := NewManager(store, Options{
		Repository:     "itbm-labs/yourmind",
		CurrentVersion: "0.1.0",
		Platform:       "darwin",
		Arch:           "arm64",
		BaseURL:        srv.URL,
		HTTPClient:     srv.Client(),
	})
	if err := mgr1.AttachUpdater(updater.New(host1), func(n string, cb func(any)) { host1.OnEvent(n, cb) }, nil, nil); err != nil {
		t.Fatalf("AttachUpdater: %v", err)
	}
	if _, err := mgr1.Check(context.Background(), true); err != nil {
		t.Fatalf("Check: %v", err)
	}
	if _, err := mgr1.DownloadAndInstall(context.Background()); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("expected digest mismatch error, got %v", err)
	}

	// Case 2: DMG-only release reports CanAutoInstall == false and blocks auto-download cleanly.
	mode = "dmg-only"
	host2 := newStubHost()
	mgr2 := NewManager(store, Options{
		Repository:     "itbm-labs/yourmind",
		CurrentVersion: "0.0.1",
		Platform:       "darwin",
		Arch:           "arm64",
		BaseURL:        srv.URL,
		HTTPClient:     srv.Client(),
	})
	if err := mgr2.AttachUpdater(updater.New(host2), func(n string, cb func(any)) { host2.OnEvent(n, cb) }, nil, nil); err != nil {
		t.Fatalf("AttachUpdater: %v", err)
	}
	st, err := mgr2.Check(context.Background(), true)
	if err != nil {
		t.Fatalf("Check dmg-only: %v", err)
	}
	if st.State != "available" || st.CanAutoInstall {
		t.Fatalf("expected available with CanAutoInstall=false, got %+v", st)
	}
	if _, err := mgr2.DownloadAndInstall(context.Background()); err == nil {
		t.Fatalf("expected manual-only download error")
	}
}

func TestValidateReleaseURL(t *testing.T) {
	if err := validateReleaseURL("https://github.com/itbm-labs/yourmind/releases/tag/v0.2.0", "itbm-labs/yourmind"); err != nil {
		t.Fatalf("expected valid URL, got %v", err)
	}
	for _, bad := range []string{
		"http://github.com/itbm-labs/yourmind/releases",
		"https://evil.example/itbm-labs/yourmind/releases",
		"https://github.com/other/repo/releases",
		"javascript:alert(1)",
		"https://github.com/itbm-labs/yourmind/../../evil/repo/releases",
		"https://github.com/itbm-labs/yourmind/%2e%2e/%2e%2e/evil/repo",
		`https://github.com/itbm-labs/yourmind/..\..\evil/repo`,
	} {
		if err := validateReleaseURL(bad, "itbm-labs/yourmind"); err == nil {
			t.Errorf("expected %q to be rejected", bad)
		}
	}
}
