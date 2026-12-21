package vault

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
)

// ValidateExternalURL validates that rawURL is a safe external link (http, https, or mailto)
// without control characters or disallowed schemes (such as javascript:, file:, or data:).
func ValidateExternalURL(rawURL string) (string, error) {
	if strings.ContainsRune(rawURL, '\x00') {
		return "", errors.New("link URL contains invalid NUL byte")
	}
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("link URL cannot be empty")
	}
	if len(trimmed) > maxLinkURLBytes {
		return "", fmt.Errorf("link URL exceeds maximum length of %d bytes", maxLinkURLBytes)
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			return "", errors.New("link URL contains invalid whitespace or control characters")
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid link URL: %w", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	switch scheme {
	case "http", "https":
		if strings.TrimSpace(parsed.Host) == "" {
			return "", errors.New("link URL must include a host")
		}
	case "mailto":
		if strings.TrimSpace(parsed.Opaque) == "" {
			return "", errors.New("mailto link must include an email address")
		}
	default:
		return "", fmt.Errorf("unsupported link scheme %q (only http, https, and mailto are allowed)", parsed.Scheme)
	}
	return trimmed, nil
}

// NormaliseAttachmentPath validates that rel points to a single regular file directly inside
// the vault's .yourmind/attachments directory, rejecting traversal, symlinks, dot-files, and .tmp files.
func NormaliseAttachmentPath(rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", errors.New("invalid attachment path: contains NUL byte")
	}
	trimmed := strings.TrimSpace(rel)
	if trimmed == "" {
		return "", errors.New("attachment path cannot be empty")
	}
	replaced := strings.ReplaceAll(trimmed, "\\", "/")
	if strings.HasPrefix(replaced, "/") || filepath.IsAbs(trimmed) {
		return "", errors.New("attachment path must be relative to vault root")
	}
	prefix := model.AttachmentsDirRel + "/"
	if !strings.HasPrefix(replaced, prefix) {
		return "", fmt.Errorf("attachment path must reside inside %s/", model.AttachmentsDirRel)
	}
	fileName := strings.TrimPrefix(replaced, prefix)
	if fileName == "" || strings.Contains(fileName, "/") {
		return "", errors.New("attachment path must reference a single file inside the attachments folder")
	}
	if fileName == "." || fileName == ".." || strings.HasPrefix(fileName, ".") {
		return "", errors.New("invalid attachment filename")
	}
	if strings.HasSuffix(strings.ToLower(fileName), ".tmp") {
		return "", errors.New("temporary files are not valid attachments")
	}
	if len(fileName) > maxSegmentBytes {
		return "", errors.New("attachment filename is too long")
	}
	for _, r := range fileName {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("attachment filename contains control characters")
		}
	}
	joined := prefix + fileName
	if !filepath.IsLocal(filepath.FromSlash(joined)) {
		return "", errors.New("invalid attachment path outside vault directory")
	}
	return joined, nil
}

// AddAttachmentFromPath copies an existing local file into the vault's .yourmind/attachments folder.
func (s *Service) AddAttachmentFromPath(vaultID, sourceAbsPath string) (model.NodeAttachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.addAttachmentFromPathLocked(vaultID, sourceAbsPath)
}

// AddAttachmentsFromPaths copies several local files into the vault. If one file fails, it removes
// the copies it already made, so that the vault does not keep files that no node refers to.
func (s *Service) AddAttachmentsFromPaths(vaultID string, sourceAbsPaths []string) ([]model.NodeAttachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	attached := make([]model.NodeAttachment, 0, len(sourceAbsPaths))
	for _, source := range sourceAbsPaths {
		item, err := s.addAttachmentFromPathLocked(vaultID, source)
		if err != nil {
			s.removeAttachmentsLocked(vaultID, attached)
			return nil, fmt.Errorf("no files were attached because %q failed: %w", filepath.Base(source), err)
		}
		attached = append(attached, item)
	}
	return attached, nil
}

func (s *Service) removeAttachmentsLocked(vaultID string, items []model.NodeAttachment) {
	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return
	}
	defer func() { _ = r.Close() }()
	for _, item := range items {
		_ = r.Remove(filepath.FromSlash(item.Path))
	}
}

func (s *Service) addAttachmentFromPathLocked(vaultID, sourceAbsPath string) (model.NodeAttachment, error) {
	if strings.ContainsRune(sourceAbsPath, '\x00') {
		return model.NodeAttachment{}, errors.New("file path contains invalid NUL byte")
	}
	cleaned := strings.TrimSpace(sourceAbsPath)
	if cleaned == "" {
		return model.NodeAttachment{}, errors.New("file path cannot be empty")
	}

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.NodeAttachment{}, err
	}
	defer func() { _ = r.Close() }()

	src, err := os.Open(cleaned)
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("open source file: %w", err)
	}
	defer func() { _ = src.Close() }()

	info, err := src.Stat()
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("inspect source file: %w", err)
	}
	if !info.Mode().IsRegular() {
		return model.NodeAttachment{}, errors.New("only regular files can be attached")
	}
	if info.Size() > maxAttachmentBytes {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum attachment size of %d MiB", maxAttachmentBytes>>20)
	}

	return writeAttachmentAtomicInRoot(r, filepath.Base(cleaned), src, maxAttachmentBytes)
}

// AddAttachmentBytes writes a base64-encoded file payload (e.g. from drag-and-drop or clipboard paste)
// into the vault's .yourmind/attachments folder.
func (s *Service) AddAttachmentBytes(vaultID, fileName, dataBase64 string) (model.NodeAttachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.NodeAttachment{}, err
	}
	defer func() { _ = r.Close() }()

	cleanB64 := strings.TrimSpace(dataBase64)
	if base64.StdEncoding.DecodedLen(len(cleanB64)) > maxAttachmentRPCBytes+4 {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum upload size of %d MiB", maxAttachmentRPCBytes>>20)
	}
	decoded, err := base64.StdEncoding.DecodeString(cleanB64)
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("decode attachment data: %w", err)
	}
	if int64(len(decoded)) > maxAttachmentRPCBytes {
		return model.NodeAttachment{}, fmt.Errorf("file exceeds maximum upload size of %d MiB", maxAttachmentRPCBytes>>20)
	}

	return writeAttachmentAtomicInRoot(r, fileName, bytes.NewReader(decoded), maxAttachmentRPCBytes)
}

// ReadAttachmentPreview checks whether an attachment exists inside the vault and returns its metadata
// plus an inline data URL when the file is a previewable image within the preview size limit.
func (s *Service) ReadAttachmentPreview(vaultID, relPath string) (model.AttachmentPreview, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	norm, err := NormaliseAttachmentPath(relPath)
	if err != nil {
		return model.AttachmentPreview{}, err
	}

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return model.AttachmentPreview{}, err
	}
	defer func() { _ = r.Close() }()

	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return model.AttachmentPreview{}, err
	}

	f, err := r.Open(filepath.FromSlash(norm))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return model.AttachmentPreview{Exists: false}, nil
		}
		return model.AttachmentPreview{}, fmt.Errorf("open attachment: %w", err)
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return model.AttachmentPreview{}, fmt.Errorf("inspect attachment: %w", err)
	}
	if !info.Mode().IsRegular() {
		return model.AttachmentPreview{Exists: false}, nil
	}

	var head [mimeSniffBytes]byte
	n, rerr := f.Read(head[:])
	if rerr != nil && !errors.Is(rerr, io.EOF) {
		return model.AttachmentPreview{}, fmt.Errorf("read attachment header: %w", rerr)
	}
	mimeType := detectAttachmentMime(path.Base(norm), head[:n])

	preview := model.AttachmentPreview{
		Exists:   true,
		MimeType: mimeType,
		Size:     info.Size(),
	}

	if isPreviewableImageMime(mimeType) && info.Size() <= maxPreviewImageBytes {
		rest, err := io.ReadAll(io.LimitReader(f, maxPreviewImageBytes-int64(n)+1))
		if err != nil {
			return model.AttachmentPreview{}, fmt.Errorf("read attachment image: %w", err)
		}
		if int64(n)+int64(len(rest)) <= maxPreviewImageBytes {
			full := append(head[:n:n], rest...)
			preview.DataURL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(full)
		}
	}

	return preview, nil
}

// ResolveAttachmentPath validates a vault-relative attachment path and returns its canonical
// absolute path on disk after verifying it is a regular file contained inside the vault root.
func (s *Service) ResolveAttachmentPath(vaultID, relPath string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	norm, err := NormaliseAttachmentPath(relPath)
	if err != nil {
		return "", err
	}

	_, r, err := s.openVaultRoot(vaultID)
	if err != nil {
		return "", err
	}
	defer func() { _ = r.Close() }()

	if err := checkNoSymlinksInRoot(r, norm); err != nil {
		return "", err
	}

	fi, err := r.Lstat(filepath.FromSlash(norm))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", notFoundError{msg: fmt.Sprintf("attachment %q not found in vault", path.Base(norm))}
		}
		return "", fmt.Errorf("inspect attachment: %w", err)
	}
	if !fi.Mode().IsRegular() {
		return "", errors.New("attachment path is not a regular file")
	}

	// The vault root is canonical and no component below it is a symbolic link, so this path is too.
	return filepath.Join(r.Name(), filepath.FromSlash(norm)), nil
}

func buildAttachmentFilename(origName string) (displayName string, stem string, ext string) {
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(origName), "\\", "/"))
	base = strings.TrimSpace(stripControlChars(base))
	if base == "" || base == "." || base == ".." || base == "/" {
		base = "attachment"
	}

	rawExt := filepath.Ext(base)
	rawStem := strings.TrimSuffix(base, rawExt)
	if isSafeAttachmentExt(rawExt) {
		ext = strings.ToLower(rawExt)
	} else {
		rawStem = base
	}

	cleanStem, err := sanitiseSegment(rawStem)
	if err != nil {
		cleanStem = "attachment"
	}
	const maxStemBytes = 110
	if len(cleanStem) > maxStemBytes {
		cleanStem = trimDotsAndSpaces(truncateUTF8Bytes(cleanStem, maxStemBytes))
		if cleanStem == "" {
			cleanStem = "attachment"
		}
	}

	displayName = base
	if len(displayName) > maxSegmentBytes {
		displayName = truncateUTF8Bytes(displayName, maxSegmentBytes)
	}
	return displayName, cleanStem, ext
}

func isSafeAttachmentExt(ext string) bool {
	if len(ext) < 2 || len(ext) > 16 || ext[0] != '.' {
		return false
	}
	if strings.EqualFold(ext, ".tmp") {
		return false
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func detectAttachmentMime(fileName string, header []byte) string {
	ext := strings.ToLower(filepath.Ext(fileName))
	switch ext {
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".pdf":
		return "application/pdf"
	case ".md", ".markdown":
		return "text/markdown"
	case ".json":
		return "application/json"
	case ".txt":
		return "text/plain"
	case ".csv":
		return "text/csv"
	}
	if byExt := mime.TypeByExtension(ext); byExt != "" {
		return mediaType(byExt)
	}
	if len(header) > 0 {
		return mediaType(http.DetectContentType(header))
	}
	return "application/octet-stream"
}

// mediaType drops parameters such as "; charset=utf-8" from a content type.
func mediaType(contentType string) string {
	base, _, _ := strings.Cut(contentType, ";")
	return strings.TrimSpace(base)
}

func isPreviewableImageMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/svg+xml":
		return true
	default:
		return false
	}
}

func writeAttachmentAtomicInRoot(r *os.Root, origName string, src io.Reader, maxBytes int64) (model.NodeAttachment, error) {
	if err := ensureDirInRoot(r, model.AttachmentsDirRel); err != nil {
		return model.NodeAttachment{}, fmt.Errorf("prepare attachments folder: %w", err)
	}

	displayName, stem, ext := buildAttachmentFilename(origName)

	// Read the start of the file to detect its type, then put those bytes back in front of the rest.
	head := make([]byte, mimeSniffBytes)
	headN, err := io.ReadFull(src, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return model.NodeAttachment{}, fmt.Errorf("read attachment data: %w", err)
	}
	head = head[:headN]
	mimeType := detectAttachmentMime(displayName, head)
	content := &maxBytesReader{src: io.MultiReader(bytes.NewReader(head), src), remaining: maxBytes, limit: maxBytes}

	var destRel string
	written, err := writeFileAtomicInRoot(r, model.AttachmentsDirRel, content, func() (string, error) {
		var destErr error
		destRel, destErr = uniqueAttachmentPath(r, stem, ext)
		return destRel, destErr
	})
	if err != nil {
		return model.NodeAttachment{}, fmt.Errorf("save attachment: %w", err)
	}

	return model.NodeAttachment{
		ID:       "att_" + shortID(),
		Name:     displayName,
		Path:     destRel,
		MimeType: mimeType,
		Size:     written,
		AddedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

// uniqueAttachmentPath returns an unused path in the attachments folder for the given name parts.
func uniqueAttachmentPath(r *os.Root, stem, ext string) (string, error) {
	for range maxTempNameAttempts {
		rel := path.Join(model.AttachmentsDirRel, fmt.Sprintf("%s-%s%s", stem, randHex(4), ext))
		_, err := r.Lstat(filepath.FromSlash(rel))
		if errors.Is(err, os.ErrNotExist) {
			return rel, nil
		}
		if err != nil {
			return "", fmt.Errorf("check attachment destination: %w", err)
		}
	}
	return "", errors.New("could not allocate unique attachment filename")
}

// maxBytesReader fails when src holds more than limit bytes, where io.LimitReader would truncate.
type maxBytesReader struct {
	src       io.Reader
	remaining int64
	limit     int64
}

func (m *maxBytesReader) Read(p []byte) (int, error) {
	n, err := m.src.Read(p)
	m.remaining -= int64(n)
	if m.remaining < 0 {
		return 0, fmt.Errorf("file exceeds maximum attachment size of %d MiB", m.limit>>20)
	}
	return n, err
}
