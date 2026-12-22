package vault

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/itbm-labs/yourmind/internal/model"
)

// stripControlChars removes ASCII control characters (0x00 to 0x1F, and 0x7F).
func stripControlChars(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func normaliseLocalDir(raw string) (string, error) {
	if strings.ContainsRune(raw, '\x00') {
		return "", errors.New("folder path contains invalid NUL byte")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("folder path cannot be empty")
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, "~\\") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("resolve home directory: %w", err)
		}
		if trimmed == "~" {
			trimmed = home
		} else {
			trimmed = filepath.Join(home, trimmed[2:])
		}
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid folder path: %w", err)
	}
	return filepath.Clean(abs), nil
}

func canonicaliseExistingDir(p string) string {
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	return clean
}

// normaliseRelPath validates and normalises a vault-relative slash path.
// It explicitly rejects NUL bytes, control characters, absolute paths,
// ".." / "." traversal segments, empty segments, and dot-prefixed segments
// such as ".git", ".obsidian", or ".env".
func normaliseRelPath(rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", errors.New("invalid path: contains NUL byte")
	}
	// A name on disk can start or end with a space, so only an all-blank path counts as empty.
	if strings.TrimSpace(rel) == "" {
		return "", nil
	}
	replaced := strings.ReplaceAll(rel, "\\", "/")
	if strings.HasPrefix(replaced, "/") || filepath.IsAbs(rel) {
		return "", errors.New("invalid path: must be relative to vault root")
	}
	// Permit a single trailing slash on folder paths, but reject "//".
	replaced = strings.TrimSuffix(replaced, "/")
	if replaced == "" {
		return "", errors.New("invalid path: must be relative to vault root")
	}

	parts := strings.Split(replaced, "/")
	for _, seg := range parts {
		if seg == "" {
			return "", errors.New("invalid path: empty path segment")
		}
		// This also rejects the "." and ".." traversal segments.
		if strings.HasPrefix(seg, ".") {
			return "", errors.New("invalid path: dot-prefixed segments are not allowed")
		}
		for _, r := range seg {
			if r < 0x20 || r == 0x7f {
				return "", errors.New("invalid path: contains control characters")
			}
		}
	}

	joined := strings.Join(parts, "/")
	if !filepath.IsLocal(filepath.FromSlash(joined)) {
		return "", errors.New("invalid path outside vault directory")
	}
	return joined, nil
}

// parentDir returns the vault-relative folder of rel, or "" when rel is at the vault root.
func parentDir(rel string) string {
	if dir := path.Dir(rel); dir != "." {
		return dir
	}
	return ""
}

// normaliseMapPath validates a vault-relative path that must name a map file.
func normaliseMapPath(rel string) (string, error) {
	norm, err := normaliseRelPath(rel)
	if err != nil {
		return "", err
	}
	if norm == "" {
		return "", errors.New("map path cannot be empty")
	}
	if !hasMapSuffix(norm) {
		return "", errors.New("map path must end with " + model.MapFileSuffix)
	}
	return norm, nil
}

// sanitiseMapStem turns a map name into a safe filename without the map suffix. Sanitising can
// expose a suffix that was hidden by a trailing dot or space, so the suffix is stripped twice.
func sanitiseMapStem(name string) (string, error) {
	stem, err := sanitiseSegment(stripAllMapSuffixes(strings.TrimSpace(name)))
	if err != nil {
		return "", err
	}
	if stripped := stripAllMapSuffixes(stem); stripped != stem {
		return sanitiseSegment(stripped)
	}
	return stem, nil
}

func sanitiseSegment(name string) (string, error) {
	trimmed := strings.TrimSpace(stripControlChars(name))
	if trimmed == "" {
		return "", errors.New("name cannot be empty")
	}
	if trimmed == "." || trimmed == ".." {
		return "", errors.New("invalid name")
	}
	// Replace characters disallowed on Windows/macOS/Linux filenames.
	replacer := strings.NewReplacer(
		"/", "-",
		"\\", "-",
		":", "-",
		"*", "",
		"?", "",
		"\"", "",
		"<", "",
		">", "",
		"|", "-",
	)
	clean := trimDotsAndSpaces(replacer.Replace(trimmed))
	if clean == "" {
		return "", errors.New("name contains only unsupported characters")
	}
	if strings.HasSuffix(strings.ToLower(clean), ".tmp") {
		return "", errors.New("name cannot end with .tmp")
	}
	if len(clean) > maxSegmentBytes {
		clean = trimDotsAndSpaces(truncateUTF8Bytes(clean, maxSegmentBytes))
	}
	if clean == "" {
		return "", errors.New("name contains only unsupported characters")
	}
	if strings.HasSuffix(strings.ToLower(clean), ".tmp") {
		return "", errors.New("name cannot end with .tmp")
	}
	if isWindowsReservedName(clean) {
		return "", fmt.Errorf("name %q is reserved on Windows", clean)
	}
	return clean, nil
}

func trimDotsAndSpaces(s string) string {
	for {
		next := strings.TrimSpace(strings.Trim(s, "."))
		if next == s {
			return s
		}
		s = next
	}
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	n := 0
	for _, r := range s {
		rl := utf8.RuneLen(r)
		if n+rl > maxBytes {
			break
		}
		n += rl
	}
	return s[:n]
}

func isWindowsReservedName(name string) bool {
	base := name
	if idx := strings.IndexByte(base, '.'); idx >= 0 {
		base = base[:idx]
	}
	base = strings.ToUpper(strings.TrimSpace(base))
	switch base {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	default:
		return false
	}
}

func hasMapSuffix(name string) bool {
	return strings.HasSuffix(strings.ToLower(name), model.MapFileSuffix)
}

func stripMapSuffix(name string) string {
	if hasMapSuffix(name) {
		return name[:len(name)-len(model.MapFileSuffix)]
	}
	return name
}

func stripAllMapSuffixes(name string) string {
	for hasMapSuffix(name) {
		name = name[:len(name)-len(model.MapFileSuffix)]
	}
	return name
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func randHex(numBytes int) string {
	buf := make([]byte, numBytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func shortID() string {
	return randHex(6)
}
