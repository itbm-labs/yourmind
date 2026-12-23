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

type semver struct {
	major int
	minor int
	patch int
	pre   []string
}

func parseSemver(raw string) (semver, bool) {
	s := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if s == "" {
		return semver{}, false
	}
	if plus := strings.IndexByte(s, '+'); plus >= 0 {
		s = s[:plus]
	}
	var prePart string
	if dash := strings.IndexByte(s, '-'); dash >= 0 {
		prePart = s[dash+1:]
		s = s[:dash]
	}
	parts := strings.Split(s, ".")
	if len(parts) < 1 || len(parts) > 3 {
		return semver{}, false
	}
	nums := [3]int{}
	for i, p := range parts {
		if p == "" {
			return semver{}, false
		}
		n := 0
		for _, ch := range p {
			if ch < '0' || ch > '9' {
				return semver{}, false
			}
			n = n*10 + int(ch-'0')
			if n > 1_000_000_000 {
				return semver{}, false
			}
		}
		nums[i] = n
	}
	var pre []string
	if prePart != "" {
		pre = strings.Split(prePart, ".")
	}
	return semver{
		major: nums[0],
		minor: nums[1],
		patch: nums[2],
		pre:   pre,
	}, true
}

// IsValidSemver reports whether raw can be parsed as a semantic version string.
func IsValidSemver(raw string) bool {
	_, ok := parseSemver(raw)
	return ok
}

// CompareSemver compares two semantic versions a and b (ignoring any leading "v"
// and build metadata) and returns -1 if a < b, 0 if a == b, or 1 if a > b.
// If either input is not valid semver, it falls back to normalised string comparison.
func CompareSemver(a, b string) int {
	pa, okA := parseSemver(a)
	pb, okB := parseSemver(b)
	if !okA || !okB {
		na := strings.TrimPrefix(strings.TrimSpace(a), "v")
		nb := strings.TrimPrefix(strings.TrimSpace(b), "v")
		switch {
		case na < nb:
			return -1
		case na > nb:
			return 1
		default:
			return 0
		}
	}
	if pa.major != pb.major {
		if pa.major < pb.major {
			return -1
		}
		return 1
	}
	if pa.minor != pb.minor {
		if pa.minor < pb.minor {
			return -1
		}
		return 1
	}
	if pa.patch != pb.patch {
		if pa.patch < pb.patch {
			return -1
		}
		return 1
	}
	// Release version > prerelease version.
	if len(pa.pre) == 0 && len(pb.pre) == 0 {
		return 0
	}
	if len(pa.pre) == 0 {
		return 1
	}
	if len(pb.pre) == 0 {
		return -1
	}
	for i := 0; i < len(pa.pre) && i < len(pb.pre); i++ {
		ia, ib := pa.pre[i], pb.pre[i]
		if ia == ib {
			continue
		}
		na, isNumA := parseDigits(ia)
		nb, isNumB := parseDigits(ib)
		switch {
		case isNumA && isNumB:
			if na < nb {
				return -1
			}
			return 1
		case isNumA:
			return -1
		case isNumB:
			return 1
		case ia < ib:
			return -1
		default:
			return 1
		}
	}
	if len(pa.pre) < len(pb.pre) {
		return -1
	}
	if len(pa.pre) > len(pb.pre) {
		return 1
	}
	return 0
}

func parseDigits(s string) (int, bool) {
	if s == "" {
		return 0, false
	}
	n := 0
	for _, ch := range s {
		if ch < '0' || ch > '9' {
			return 0, false
		}
		n = n*10 + int(ch-'0')
	}
	return n, true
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
