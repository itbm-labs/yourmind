// Package version reports the version and source repository of this build.
package version

import (
	"bytes"
	"encoding/xml"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// Version is stamped at build time via:
//
//	-ldflags="-X github.com/itbm-labs/yourmind/internal/version.Version=0.2.0"
//
// Unstamped local development builds default to "0.0.0-dev".
var Version = "0.0.0-dev"

// Repo is the GitHub repository ("owner/repo") checked for application updates.
var Repo = "itbm-labs/yourmind"

var (
	resolvedOnce sync.Once
	resolvedVer  string
)

// Current returns the normalised semantic version of the running application
// without a leading "v" prefix. When Version was not stamped via -ldflags on
// macOS, it falls back to CFBundleShortVersionString inside the enclosing .app
// bundle's Contents/Info.plist.
func Current() string {
	resolvedOnce.Do(func() {
		resolvedVer = resolveVersion(Version, runtime.GOOS, os.Executable)
	})
	return resolvedVer
}

// IsDev reports whether v represents an unstamped development build.
func IsDev(v string) bool {
	trimmed := strings.TrimPrefix(strings.TrimSpace(v), "v")
	return trimmed == "" || trimmed == "0.0.0" || strings.HasSuffix(trimmed, "-dev")
}

func resolveVersion(raw string, goos string, exeFn func() (string, error)) string {
	v := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if v != "" && !IsDev(v) {
		return v
	}

	if goos == "darwin" && exeFn != nil {
		if exePath, err := exeFn(); err == nil {
			if plistVer := readBundleShortVersion(exePath); plistVer != "" && !IsDev(plistVer) {
				return plistVer
			}
		}
	}

	if v == "" {
		return "0.0.0-dev"
	}
	return v
}

func readBundleShortVersion(exePath string) string {
	clean := filepath.Clean(exePath)
	// Expected layout: .../YourMind.app/Contents/MacOS/YourMind
	macOSDir := filepath.Dir(clean)
	if filepath.Base(macOSDir) != "MacOS" {
		return ""
	}
	contentsDir := filepath.Dir(macOSDir)
	if filepath.Base(contentsDir) != "Contents" {
		return ""
	}
	plistPath := filepath.Join(contentsDir, "Info.plist")
	f, err := os.Open(plistPath)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()

	data, err := io.ReadAll(io.LimitReader(f, 1<<20))
	if err != nil {
		return ""
	}
	return strings.TrimPrefix(strings.TrimSpace(parsePlistString(data, "CFBundleShortVersionString")), "v")
}

func parsePlistString(data []byte, key string) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	depth := 0
	matched := false
	for {
		tok, err := dec.Token()
		if err != nil {
			return ""
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if depth != 2 {
				depth++
				continue
			}
			var text string
			if err := dec.DecodeElement(&text, &t); err != nil {
				return ""
			}
			switch {
			case t.Name.Local == "key":
				matched = strings.TrimSpace(text) == key
			case matched:
				if t.Name.Local == "string" {
					return strings.TrimSpace(text)
				}
				matched = false
			}
		case xml.EndElement:
			depth--
		}
	}
}
