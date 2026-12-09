package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/itbm-labs/yourmind/internal/config"
	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/vault"
)

func TestHTTPAPIWorkflow(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	svc := vault.NewService(store, "web")
	h := NewHandler(svc, nil)

	// Add a vault via POST /api/vaults.
	vaultPath := filepath.Join(t.TempDir(), "WorkVault")
	body, _ := json.Marshal(map[string]any{
		"path":            vaultPath,
		"name":            "Work",
		"createIfMissing": true,
		"seedSample":      false,
	})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/vaults", bytes.NewReader(body))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/vaults status %d: %s", rec.Code, rec.Body.String())
	}

	var v model.VaultInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode vault: %v", err)
	}

	// Create folder & map via HTTP API.
	folderBody, _ := json.Marshal(map[string]any{
		"vaultId": v.ID,
		"name":    "Architecture",
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/folders", bytes.NewReader(folderBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/folders status %d: %s", rec.Code, rec.Body.String())
	}

	mapBody, _ := json.Marshal(map[string]any{
		"vaultId":   v.ID,
		"folderRel": "Architecture",
		"title":     "System Design",
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/maps", bytes.NewReader(mapBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/maps status %d: %s", rec.Code, rec.Body.String())
	}
	var created model.OpenMapResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created map: %v", err)
	}
	if created.Path != "Architecture/System Design.ymind.json" {
		t.Fatalf("unexpected created map path: %q", created.Path)
	}

	// List tree via GET /api/tree.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/tree?vaultId="+v.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/tree status %d: %s", rec.Code, rec.Body.String())
	}
	var tree []model.TreeEntry
	if err := json.Unmarshal(rec.Body.Bytes(), &tree); err != nil {
		t.Fatalf("decode tree: %v", err)
	}
	if len(tree) != 1 || tree[0].Name != "Architecture" || len(tree[0].Children) != 1 {
		t.Fatalf("unexpected tree: %+v", tree)
	}
}
