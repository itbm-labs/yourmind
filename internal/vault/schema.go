package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/version"
)

// mapHeader is a lightweight subset of MindMap decoded before full normalisation
// so version checks can inspect raw schema/app versions safely.
type mapHeader struct {
	Version       int    `json:"version"`
	AppVersion    string `json:"appVersion"`
	MinAppVersion string `json:"minAppVersion"`
}

// CheckMapCompatibility evaluates whether a map with the given header fields can be
// safely opened and edited by runningVersion.
func CheckMapCompatibility(fileSchemaVersion int, fileAppVersion, minAppVersion, runningVersion string) model.VersionCheck {
	cur := strings.TrimPrefix(strings.TrimSpace(runningVersion), "v")
	fileApp := strings.TrimPrefix(strings.TrimSpace(fileAppVersion), "v")
	minApp := strings.TrimPrefix(strings.TrimSpace(minAppVersion), "v")

	check := model.VersionCheck{
		Status:                 "ok",
		FileSchemaVersion:      fileSchemaVersion,
		SupportedSchemaVersion: model.CurrentSchemaVersion,
		FileAppVersion:         fileApp,
		CurrentAppVersion:      cur,
	}

	// 1. Unknown/future integer schema version -> hard update required.
	if fileSchemaVersion > model.CurrentSchemaVersion {
		check.Status = "update-required"
		if fileApp != "" {
			check.RequiredAppVersion = fileApp
			check.Reason = fmt.Sprintf(
				"This mind map uses schema v%d (created with YourMind v%s), which is newer than this version (supports up to schema v%d). Please update YourMind before editing.",
				fileSchemaVersion, fileApp, model.CurrentSchemaVersion,
			)
		} else {
			check.Reason = fmt.Sprintf(
				"This mind map uses schema v%d, which is newer than this version (supports up to schema v%d). Please update YourMind before editing.",
				fileSchemaVersion, model.CurrentSchemaVersion,
			)
		}
		return check
	}

	// 2. Explicit minAppVersion higher than running non-dev version -> hard update required.
	if minApp != "" && !version.IsDev(minApp) && !version.IsDev(cur) && version.CompareSemver(minApp, cur) > 0 {
		check.Status = "update-required"
		check.RequiredAppVersion = minApp
		check.Reason = fmt.Sprintf(
			"This mind map requires YourMind v%s or newer (you are running v%s). Please update YourMind before editing.",
			minApp, cur,
		)
		return check
	}

	// 3. Same schema version, but saved by a newer YourMind release -> force-update guard.
	if fileApp != "" && !version.IsDev(fileApp) && !version.IsDev(cur) && version.CompareSemver(fileApp, cur) > 0 {
		check.Status = "newer-app-version"
		check.RequiredAppVersion = fileApp
		check.Reason = fmt.Sprintf(
			"This mind map was last saved with YourMind v%s, which is newer than your installed version (v%s). Update YourMind to edit safely without losing newer features.",
			fileApp, cur,
		)
		return check
	}

	// 4. Older schema version -> auto-migratable to CurrentSchemaVersion.
	if fileSchemaVersion < model.CurrentSchemaVersion {
		check.Status = "migrated"
		return check
	}

	return check
}

// IsWriteBlocked reports whether check prevents editing/saving to avoid corrupting a newer file.
func IsWriteBlocked(check model.VersionCheck) bool {
	return check.Status == "update-required" || check.Status == "newer-app-version"
}

// MigrateMindMap upgrades an older schema document (v0/v1) to CurrentSchemaVersion.
// It returns the upgraded document and the original schema version (0 if no migration occurred).
func MigrateMindMap(doc model.MindMap) (model.MindMap, int) {
	orig := doc.Version
	if orig >= model.CurrentSchemaVersion {
		return doc, 0
	}
	if orig <= 0 {
		// v0 (unversioned) -> v1 baseline
		orig = 1
	}

	// Stepwise migration hooks:
	// v1 -> v2: canonical .ymind schema with appVersion metadata and clean node defaults.
	if doc.Version < 2 {
		doc.Version = 2
	}

	doc.Version = model.CurrentSchemaVersion
	return doc, orig
}

// DirectoryMapStats summarises mind map counts found inside a vault directory.
type DirectoryMapStats struct {
	MapCount            int
	LegacyMapCount      int
	OutdatedSchemaCount int
}

// InspectDirectoryMaps scans a vault directory safely (ignoring dot-folders and symlinks)
// and counts .ymind maps, legacy .ymind.json maps, and older-schema files.
func InspectDirectoryMaps(vaultDir string) (DirectoryMapStats, error) {
	var stats DirectoryMapStats
	r, err := os.OpenRoot(vaultDir)
	if err != nil {
		return stats, err
	}
	defer r.Close()

	total := 0
	var walk func(relPrefix string, depth int)
	walk = func(relPrefix string, depth int) {
		if depth >= maxScanDepth || total >= maxScanEntries {
			return
		}
		dirName := "."
		if relPrefix != "" {
			dirName = filepath.FromSlash(relPrefix)
		}
		f, err := r.Open(dirName)
		if err != nil {
			return
		}
		entries, err := f.ReadDir(-1)
		_ = f.Close()
		if err != nil {
			return
		}
		for _, entry := range entries {
			if total >= maxScanEntries {
				break
			}
			name := entry.Name()
			if strings.HasPrefix(name, ".") || strings.HasSuffix(strings.ToLower(name), ".tmp") || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			rel := name
			if relPrefix != "" {
				rel = path.Join(relPrefix, name)
			}
			if entry.IsDir() {
				total++
				walk(rel, depth+1)
				continue
			}
			if entry.Type().IsRegular() && model.HasMapSuffix(name) {
				total++
				if model.IsLegacyMapSuffix(name) {
					stats.LegacyMapCount++
				} else {
					stats.MapCount++
				}
				if raw, rerr := readFileLimited(r, rel, maxMapFileBytes); rerr == nil {
					var hdr mapHeader
					if json.Unmarshal(raw, &hdr) == nil && hdr.Version < model.CurrentSchemaVersion {
						stats.OutdatedSchemaCount++
					}
				}
			}
		}
	}
	walk("", 0)
	return stats, nil
}

// MigrateDirectoryMaps converts legacy .ymind.json files to .ymind and upgrades older schema
// versions (e.g. v1 -> v2) inside vaultDir atomically, skipping files created by newer YourMind versions.
// It returns the summary result and a map of oldRelPath -> newRelPath for renamed files.
func MigrateDirectoryMaps(vaultDir, currentAppVersion string) (model.VaultMigrationResult, map[string]string, error) {
	res := model.VaultMigrationResult{
		VaultPath: vaultDir,
	}
	renames := make(map[string]string)

	r, err := os.OpenRoot(vaultDir)
	if err != nil {
		return res, renames, fmt.Errorf("open vault directory: %w", err)
	}
	defer r.Close()

	var files []string
	total := 0
	var collect func(relPrefix string, depth int)
	collect = func(relPrefix string, depth int) {
		if depth >= maxScanDepth || total >= maxScanEntries {
			return
		}
		dirName := "."
		if relPrefix != "" {
			dirName = filepath.FromSlash(relPrefix)
		}
		f, err := r.Open(dirName)
		if err != nil {
			return
		}
		entries, err := f.ReadDir(-1)
		_ = f.Close()
		if err != nil {
			return
		}
		for _, entry := range entries {
			if total >= maxScanEntries {
				break
			}
			name := entry.Name()
			if strings.HasPrefix(name, ".") || strings.HasSuffix(strings.ToLower(name), ".tmp") || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			rel := name
			if relPrefix != "" {
				rel = path.Join(relPrefix, name)
			}
			if entry.IsDir() {
				total++
				collect(rel, depth+1)
				continue
			}
			if entry.Type().IsRegular() && model.HasMapSuffix(name) {
				total++
				files = append(files, rel)
			}
		}
	}
	collect("", 0)

	now := time.Now().UTC().Format(time.RFC3339)

	for _, rel := range files {
		isLegacy := model.IsLegacyMapSuffix(rel)
		raw, rerr := readFileLimited(r, rel, maxMapFileBytes)
		if rerr != nil {
			res.SkippedCount++
			res.Errors = append(res.Errors, fmt.Sprintf("%s: %v", rel, rerr))
			continue
		}

		var doc model.MindMap
		if jerr := json.Unmarshal(raw, &doc); jerr != nil {
			res.SkippedCount++
			res.Errors = append(res.Errors, fmt.Sprintf("%s: invalid JSON (%v)", rel, jerr))
			continue
		}

		compat := CheckMapCompatibility(doc.Version, doc.AppVersion, doc.MinAppVersion, currentAppVersion)
		if IsWriteBlocked(compat) {
			res.SkippedCount++
			res.Errors = append(res.Errors, fmt.Sprintf("%s: skipped (%s)", rel, compat.Reason))
			continue
		}

		needsSchemaMigration := doc.Version < model.CurrentSchemaVersion
		if !isLegacy && !needsSchemaMigration {
			continue
		}

		doc, _ = MigrateMindMap(doc)
		if currentAppVersion != "" {
			doc.AppVersion = strings.TrimPrefix(strings.TrimSpace(currentAppVersion), "v")
		}
		if doc.CreatedAt == "" {
			doc.CreatedAt = now
		}
		doc.UpdatedAt = now

		fallbackTitle := model.StripMapSuffix(path.Base(rel))
		cleanDoc, nerr := normaliseMindMap(doc, fallbackTitle, false)
		if nerr != nil {
			res.SkippedCount++
			res.Errors = append(res.Errors, fmt.Sprintf("%s: %v", rel, nerr))
			continue
		}

		targetRel := rel
		if isLegacy {
			base := model.StripMapSuffix(path.Base(rel)) + model.MapFileSuffix
			parent := path.Dir(rel)
			if parent == "." || parent == "" {
				targetRel = base
			} else {
				targetRel = path.Join(parent, base)
			}
			// Never overwrite an existing .ymind file during migration.
			if _, statErr := r.Lstat(filepath.FromSlash(targetRel)); statErr == nil {
				res.SkippedCount++
				res.Errors = append(res.Errors, fmt.Sprintf("%s: target %s already exists", rel, targetRel))
				continue
			} else if !errors.Is(statErr, os.ErrNotExist) {
				res.SkippedCount++
				res.Errors = append(res.Errors, fmt.Sprintf("%s: %v", rel, statErr))
				continue
			}
		}

		if werr := writeMapAtomicInRoot(r, targetRel, cleanDoc); werr != nil {
			res.SkippedCount++
			res.Errors = append(res.Errors, fmt.Sprintf("%s: %v", rel, werr))
			continue
		}

		if isLegacy {
			if rmErr := r.Remove(filepath.FromSlash(rel)); rmErr != nil {
				res.Errors = append(res.Errors, fmt.Sprintf("%s: migrated to %s but could not remove old file: %v", rel, targetRel, rmErr))
			} else {
				renames[rel] = targetRel
				res.RenamedCount++
			}
		}
		if needsSchemaMigration {
			res.MigratedCount++
		}
	}

	return res, renames, nil
}
