package update

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/wailsapp/wails/v3/pkg/updater"
)

func testRelease(tag string) map[string]any {
	return map[string]any{
		"tag_name": tag,
		"name":     "YourMind " + tag,
		"body":     "### macOS Installation\n\nOpen the disk image.\n\n## What's Changed\n* Change in " + tag,
		"html_url": "https://github.com/itbm-labs/yourmind/releases/tag/" + tag,
		"assets":   []map[string]any{{"id": 1, "name": "YourMind-" + tag + "-darwin-universal.zip", "size": 10}},
	}
}

// checkWithReleases runs one update check against a fake GitHub that serves
// latest and the given release pages. No pages means the list request fails.
func checkWithReleases(t *testing.T, current, latest string, pages ...[]map[string]any) model.UpdateStatus {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/itbm-labs/yourmind/releases/latest":
			_ = json.NewEncoder(w).Encode(testRelease(latest))
		case "/repos/itbm-labs/yourmind/releases":
			var page int
			_, _ = fmt.Sscan(r.URL.Query().Get("page"), &page)
			if len(pages) == 0 {
				http.Error(w, "rate limited", http.StatusForbidden)
				return
			}
			batch := []map[string]any{}
			if page <= len(pages) {
				batch = pages[page-1]
			}
			_ = json.NewEncoder(w).Encode(batch)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	host := newStubHost()
	mgr := NewManager(nil, Options{
		Repository:     "itbm-labs/yourmind",
		CurrentVersion: current,
		Platform:       "darwin",
		Arch:           "arm64",
		BaseURL:        srv.URL,
		HTTPClient:     srv.Client(),
	})
	if err := mgr.AttachUpdater(updater.New(host), func(n string, cb func(any)) { host.OnEvent(n, cb) }, nil, nil); err != nil {
		t.Fatalf("AttachUpdater: %v", err)
	}
	st, err := mgr.Check(context.Background(), true)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	return st
}

func versions(notes []model.ReleaseNote) string {
	var out []string
	for _, n := range notes {
		out = append(out, n.Version)
	}
	return strings.Join(out, " ")
}

func TestCheckListsEveryReleaseAfterInstalledVersion(t *testing.T) {
	draft := testRelease("v0.9.5")
	draft["draft"] = true
	prerelease := testRelease("v0.10.0-rc.1")
	prerelease["prerelease"] = true
	// GitHub's order is by date, so a late patch to an old line can come first.
	st := checkWithReleases(t, "0.2.0", "v0.10.0", []map[string]any{
		testRelease("v0.2.1"), testRelease("v0.11.0-beta.1"), testRelease("v0.10.0"), prerelease, draft,
		testRelease("v0.9.0"), testRelease("nightly"), testRelease("v0.2.0"), testRelease("v0.1.0"),
	})
	if got, want := versions(st.Releases), "0.10.0 0.9.0 0.2.1"; got != want {
		t.Fatalf("releases = %q, want %q", got, want)
	}
	if st.ReleasesIncomplete {
		t.Error("expected a complete history")
	}
	if got, want := st.Releases[1].Notes, "## What's Changed\n* Change in v0.9.0"; got != want {
		t.Errorf("notes = %q, want %q", got, want)
	}
}

func TestCheckReadsEveryPageOfReleases(t *testing.T) {
	var first []map[string]any
	for i := historyPageSize; i > 0; i-- {
		first = append(first, testRelease(fmt.Sprintf("v0.2.%d", i)))
	}
	st := checkWithReleases(t, "0.1.0", "v0.2.100", first, []map[string]any{testRelease("v0.2.0"), testRelease("v0.1.0")})
	if len(st.Releases) != 101 || st.Releases[100].Version != "0.2.0" || st.ReleasesIncomplete {
		t.Fatalf("got %d releases (incomplete=%v), want 101 ending at 0.2.0", len(st.Releases), st.ReleasesIncomplete)
	}
}

func TestCheckStillReportsUpdateWhenHistoryFails(t *testing.T) {
	st := checkWithReleases(t, "0.1.0", "v0.3.0")
	if st.State != "available" || versions(st.Releases) != "0.3.0" || !st.ReleasesIncomplete {
		t.Fatalf("expected the latest release marked incomplete, got %+v", st)
	}
}

func TestApplyReleaseReadsHistoryFromJSONPayload(t *testing.T) {
	raw, err := json.Marshal(&updater.Release{
		Version: "0.3.0",
		Metadata: map[string]any{
			metaReleases:           []model.ReleaseNote{{Version: "0.3.0"}, {Version: "0.2.0"}},
			metaReleasesIncomplete: true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	var payload any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	var st model.UpdateStatus
	applyReleaseToStatus(&st, decodeRelease(payload))
	if versions(st.Releases) != "0.3.0 0.2.0" || !st.ReleasesIncomplete {
		t.Fatalf("history was lost in the event payload: %+v", st)
	}
}

func TestStripInstallSection(t *testing.T) {
	for body, want := range map[string]string{
		"### macOS Installation\r\n\r\nSteps\r\n\r\n**Full Changelog**: x": "**Full Changelog**: x",
		"Intro\n\n## Fixes\n* One":      "Intro\n\n## Fixes\n* One",
		"### macOS Installation\nSteps": "",
	} {
		if got := stripInstallSection(body); got != want {
			t.Errorf("stripInstallSection(%q) = %q, want %q", body, got, want)
		}
	}
}
