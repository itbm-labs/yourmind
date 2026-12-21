package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/itbm-labs/yourmind/internal/model"
)

func readFileLimited(r *os.Root, relPath string, maxBytes int64) ([]byte, error) {
	f, err := r.Open(filepath.FromSlash(relPath))
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("path is a directory, not a file")
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("path is not a regular file")
	}
	if info.Size() > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum allowed size of %d bytes", maxBytes)
	}

	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("file exceeds maximum allowed size of %d bytes", maxBytes)
	}
	return raw, nil
}

// createTempInRoot creates a uniquely named temporary file inside dirRel ("" for the vault root)
// and returns it with its vault-relative path.
func createTempInRoot(r *os.Root, dirRel string) (*os.File, string, error) {
	for range maxTempNameAttempts {
		rel := path.Join(dirRel, fmt.Sprintf(".ymind-%s.tmp", randHex(8)))
		f, err := r.OpenFile(filepath.FromSlash(rel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			return f, rel, nil
		}
		if !errors.Is(err, os.ErrExist) {
			return nil, "", err
		}
	}
	return nil, "", errors.New("could not allocate unique temp filename")
}

// writeFileAtomicInRoot streams src to a temporary file in dirRel, then renames it to the path that
// dest returns. The destination is chosen after the data is on disk, so a failed write never
// leaves a partial file behind.
func writeFileAtomicInRoot(r *os.Root, dirRel string, src io.Reader, dest func() (string, error)) (written int64, err error) {
	f, tmpRel, err := createTempInRoot(r, dirRel)
	if err != nil {
		return 0, fmt.Errorf("create temp file: %w", err)
	}
	defer func() {
		if err != nil {
			_ = f.Close()
			_ = r.Remove(filepath.FromSlash(tmpRel))
		}
	}()

	if written, err = io.Copy(f, src); err != nil {
		return written, fmt.Errorf("write temp file: %w", err)
	}
	if err = f.Sync(); err != nil {
		return written, fmt.Errorf("sync temp file: %w", err)
	}
	if err = f.Close(); err != nil {
		return written, fmt.Errorf("close temp file: %w", err)
	}
	destRel, err := dest()
	if err != nil {
		return written, err
	}
	if err = r.Rename(filepath.FromSlash(tmpRel), filepath.FromSlash(destRel)); err != nil {
		return written, fmt.Errorf("commit file: %w", err)
	}
	return written, nil
}

// writeMapAtomicInRoot saves doc to relPath. It refuses a map that readMapLocked could not open again.
func writeMapAtomicInRoot(r *os.Root, relPath string, doc model.MindMap) error {
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("encode map json: %w", err)
	}
	raw = append(raw, '\n')
	if len(raw) > maxMapFileBytes {
		return fmt.Errorf("map is too large to save: the limit is %d MiB", maxMapFileBytes>>20)
	}
	_, err = writeFileAtomicInRoot(r, path.Dir(relPath), bytes.NewReader(raw), func() (string, error) {
		return relPath, nil
	})
	if err != nil {
		return fmt.Errorf("save map: %w", err)
	}
	return nil
}

// requireFolderInRoot checks that rel ("" for the vault root) is an existing, real folder. The label
// ("parent" or "destination") names the folder in error messages.
func requireFolderInRoot(r *os.Root, rel, label string) error {
	if rel == "" {
		return nil
	}
	if err := checkNoSymlinksInRoot(r, rel); err != nil {
		return err
	}
	info, err := r.Lstat(filepath.FromSlash(rel))
	if errors.Is(err, os.ErrNotExist) {
		return notFoundError{msg: fmt.Sprintf("%s folder %q not found", label, rel)}
	}
	if err != nil {
		return fmt.Errorf("inspect %s folder: %w", label, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("%s path is not a folder", label)
	}
	return nil
}

func checkNoSymlinksInRoot(r *os.Root, normRel string) error {
	if normRel == "" {
		return nil
	}
	parts := strings.Split(normRel, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		fi, err := r.Lstat(filepath.FromSlash(prefix))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("invalid path %q: %w", normRel, err)
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return errors.New("symbolic links inside vault are not allowed")
		}
	}
	return nil
}

func ensureDirInRoot(r *os.Root, dirRel string) error {
	if dirRel == "" {
		return nil
	}
	parts := strings.Split(dirRel, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		osPrefix := filepath.FromSlash(prefix)
		fi, err := r.Lstat(osPrefix)
		if errors.Is(err, os.ErrNotExist) {
			if mkErr := r.Mkdir(osPrefix, 0o755); mkErr != nil {
				return mkErr
			}
			continue
		}
		if err != nil {
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return errors.New("symbolic links inside vault are not allowed")
		}
		if !fi.IsDir() {
			return errors.New("parent path is not a folder")
		}
	}
	return nil
}
