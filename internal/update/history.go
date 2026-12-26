package update

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/wailsapp/wails/v3/pkg/updater"
	"golang.org/x/mod/semver"
)

const (
	metaReleases           = "yourmind.releases"
	metaReleasesIncomplete = "yourmind.releasesIncomplete"

	defaultAPIBaseURL = "https://api.github.com"
	historyTimeout    = 10 * time.Second
	historyPageSize   = 100
	historyMaxPages   = 10
	historyMaxBody    = 16 << 20
)

type apiRelease struct {
	TagName     string    `json:"tag_name"`
	Name        string    `json:"name"`
	Body        string    `json:"body"`
	HTMLURL     string    `json:"html_url"`
	Draft       bool      `json:"draft"`
	Prerelease  bool      `json:"prerelease"`
	PublishedAt time.Time `json:"published_at"`
}

// releaseHistory lists the published releases of one GitHub repository.
type releaseHistory struct {
	client     *http.Client
	baseURL    string
	repository string
}

// since returns every stable release after current, up to and including latest,
// newest first. When GitHub cannot return the full list, the result still contains
// what was found, always including latest, and the error says what went wrong.
func (h *releaseHistory) since(ctx context.Context, current string, latest *updater.Release) ([]model.ReleaseNote, error) {
	ctx, cancel := context.WithTimeout(ctx, historyTimeout)
	defer cancel()

	listed, err := h.list(ctx)

	from, to := semverTag(current), semverTag(latest.Version)
	notes := []model.ReleaseNote{releaseNoteFor(latest)}
	seen := map[string]bool{to: true}
	for _, rel := range listed {
		tag := semverTag(rel.TagName)
		if rel.Draft || rel.Prerelease || seen[tag] || !semver.IsValid(tag) ||
			semver.Compare(tag, from) <= 0 || semver.Compare(tag, to) >= 0 {
			continue
		}
		seen[tag] = true
		notes = append(notes, newReleaseNote(rel.TagName, rel.Name, rel.Body, rel.HTMLURL, rel.PublishedAt))
	}
	sort.SliceStable(notes, func(i, j int) bool {
		return semver.Compare(semverTag(notes[i].Version), semverTag(notes[j].Version)) > 0
	})
	return notes, err
}

func (h *releaseHistory) list(ctx context.Context) ([]apiRelease, error) {
	var all []apiRelease
	for page := 1; page <= historyMaxPages; page++ {
		batch, err := h.fetchPage(ctx, page)
		if err != nil {
			return all, err
		}
		all = append(all, batch...)
		if len(batch) < historyPageSize {
			return all, nil
		}
	}
	return all, fmt.Errorf("release history is longer than %d releases", historyMaxPages*historyPageSize)
}

func (h *releaseHistory) fetchPage(ctx context.Context, page int) ([]apiRelease, error) {
	base := strings.TrimRight(h.baseURL, "/")
	if base == "" {
		base = defaultAPIBaseURL
	}
	endpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d&page=%d", base, h.repository, historyPageSize, page)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")

	client := h.client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("list releases: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("list releases: HTTP %d", resp.StatusCode)
	}
	var batch []apiRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, historyMaxBody)).Decode(&batch); err != nil {
		return nil, fmt.Errorf("decode releases: %w", err)
	}
	return batch, nil
}

// semverTag adds the "v" prefix that golang.org/x/mod/semver requires.
func semverTag(ver string) string {
	return "v" + trimVersion(ver)
}

func trimVersion(ver string) string {
	return strings.TrimPrefix(strings.TrimSpace(ver), "v")
}

func releaseNoteFor(rel *updater.Release) model.ReleaseNote {
	htmlURL, _ := rel.Metadata["github.release.htmlURL"].(string)
	return newReleaseNote(rel.Version, rel.Name, rel.Notes, htmlURL, rel.PublishedAt)
}

func newReleaseNote(ver, name, body, htmlURL string, publishedAt time.Time) model.ReleaseNote {
	note := model.ReleaseNote{
		Version: trimVersion(ver),
		Name:    strings.TrimSpace(name),
		Notes:   stripInstallSection(body),
		URL:     htmlURL,
	}
	if !publishedAt.IsZero() {
		note.PublishedAt = publishedAt.UTC().Format(time.RFC3339)
	}
	return note
}

// stripInstallSection removes the "macOS Installation" section that the release
// workflow puts in every release. It does not describe a change, and it would
// otherwise repeat for each release in the list.
func stripInstallSection(body string) string {
	var kept []string
	skipping := false
	for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(trimmed, "#"):
			skipping = strings.EqualFold(strings.TrimSpace(strings.TrimLeft(trimmed, "#")), "macOS Installation")
		case strings.HasPrefix(trimmed, "**Full Changelog**"):
			skipping = false
		}
		if !skipping {
			kept = append(kept, line)
		}
	}
	return strings.TrimSpace(strings.Join(kept, "\n"))
}

// decodeReleaseNotes reads the history from release metadata, which is either
// the original slice or its JSON form, depending on how the event was delivered.
func decodeReleaseNotes(value any) []model.ReleaseNote {
	if notes, ok := value.([]model.ReleaseNote); ok {
		return notes
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var notes []model.ReleaseNote
	if err := json.Unmarshal(raw, &notes); err != nil {
		return nil
	}
	return notes
}
