package version

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveVersionPrefersStampedVersion(t *testing.T) {
	got := resolveVersion("v0.2.3", "darwin", func() (string, error) {
		return "/Applications/YourMind.app/Contents/MacOS/YourMind", nil
	})
	if got != "0.2.3" {
		t.Fatalf("got %q, want %q", got, "0.2.3")
	}
}

func TestResolveVersionFallsBackToMacOSInfoPlist(t *testing.T) {
	tmp := t.TempDir()
	macOSDir := filepath.Join(tmp, "YourMind.app", "Contents", "MacOS")
	if err := os.MkdirAll(macOSDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>YourMind</string>
	<key>CFBundleShortVersionString</key>
	<string>0.4.1</string>
</dict>
</plist>`
	plistPath := filepath.Join(tmp, "YourMind.app", "Contents", "Info.plist")
	if err := os.WriteFile(plistPath, []byte(plist), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	exePath := filepath.Join(macOSDir, "YourMind")

	got := resolveVersion("0.0.0-dev", "darwin", func() (string, error) {
		return exePath, nil
	})
	if got != "0.4.1" {
		t.Fatalf("got %q, want %q", got, "0.4.1")
	}
}

func TestIsDev(t *testing.T) {
	for _, v := range []string{"", "0.0.0", "0.0.0-dev", "v0.0.0-dev", "1.0.0-dev"} {
		if !IsDev(v) {
			t.Errorf("expected IsDev(%q) == true", v)
		}
	}
	for _, v := range []string{"0.1.0", "v0.2.0", "1.0.0-beta.1"} {
		if IsDev(v) {
			t.Errorf("expected IsDev(%q) == false", v)
		}
	}
}
