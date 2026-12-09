package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"strings"

	"github.com/itbm-labs/yourmind/internal/model"
	"github.com/itbm-labs/yourmind/internal/vault"
)

// NewHandler creates the local HTTP handler exposing the YourMind vault API
// alongside the embedded React frontend (when staticFS is non-nil).
func NewHandler(svc *vault.Service, staticFS fs.FS) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, svc.GetState())
	})

	mux.HandleFunc("POST /api/preferences/color-mode", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Mode string `json:"mode"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if err := svc.SetColorMode(req.Mode); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})

	mux.HandleFunc("POST /api/vaults", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path            string `json:"path"`
			Name            string `json:"name"`
			CreateIfMissing bool   `json:"createIfMissing"`
			SeedSample      bool   `json:"seedSample"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		v, err := svc.AddVault(req.Path, req.Name, req.CreateIfMissing, req.SeedSample)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, v)
	})

	mux.HandleFunc("POST /api/vaults/switch", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		state, err := svc.SwitchVault(req.VaultID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	})

	mux.HandleFunc("POST /api/vaults/rename", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
			Name    string `json:"name"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		state, err := svc.RenameVault(req.VaultID, req.Name)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	})

	mux.HandleFunc("POST /api/vaults/remove", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		state, err := svc.RemoveVault(req.VaultID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	})

	mux.HandleFunc("GET /api/tree", func(w http.ResponseWriter, r *http.Request) {
		vaultID := r.URL.Query().Get("vaultId")
		tree, err := svc.ListTree(vaultID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, tree)
	})

	mux.HandleFunc("POST /api/folders", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID   string `json:"vaultId"`
			ParentRel string `json:"parentRel"`
			Name      string `json:"name"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		created, err := svc.CreateFolder(req.VaultID, req.ParentRel, req.Name)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"path": created})
	})

	mux.HandleFunc("POST /api/maps", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID   string         `json:"vaultId"`
			FolderRel string         `json:"folderRel"`
			Title     string         `json:"title"`
			Initial   *model.MindMap `json:"initial"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		res, err := svc.CreateMap(req.VaultID, req.FolderRel, req.Title, req.Initial)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	})

	mux.HandleFunc("GET /api/map", func(w http.ResponseWriter, r *http.Request) {
		vaultID := r.URL.Query().Get("vaultId")
		relPath := r.URL.Query().Get("path")
		res, err := svc.ReadMap(vaultID, relPath)
		if err != nil {
			writeError(w, http.StatusNotFound, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	})

	mux.HandleFunc("PUT /api/map", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string        `json:"vaultId"`
			Path    string        `json:"path"`
			Map     model.MindMap `json:"map"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		saved, err := svc.SaveMap(req.VaultID, req.Path, req.Map)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, saved)
	})

	mux.HandleFunc("POST /api/entries/rename", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
			Path    string `json:"path"`
			NewName string `json:"newName"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		newPath, err := svc.RenameEntry(req.VaultID, req.Path, req.NewName)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"path": newPath})
	})

	mux.HandleFunc("POST /api/entries/move", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID         string `json:"vaultId"`
			SourcePath      string `json:"sourcePath"`
			TargetFolderRel string `json:"targetFolderRel"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		newPath, err := svc.MoveEntry(req.VaultID, req.SourcePath, req.TargetFolderRel)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"path": newPath})
	})

	mux.HandleFunc("POST /api/entries/duplicate", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
			Path    string `json:"path"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		res, err := svc.DuplicateMap(req.VaultID, req.Path)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	})

	mux.HandleFunc("POST /api/entries/delete", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VaultID string `json:"vaultId"`
			Path    string `json:"path"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if err := svc.DeleteEntry(req.VaultID, req.Path); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})

	mux.HandleFunc("GET /api/fs/browse", func(w http.ResponseWriter, r *http.Request) {
		dir := r.URL.Query().Get("path")
		listing, err := svc.BrowseLocalDirs(dir)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, listing)
	})

	mux.HandleFunc("POST /api/fs/mkdir", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ParentPath string `json:"parentPath"`
			Name       string `json:"name"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		created, err := svc.CreateLocalDir(req.ParentPath, req.Name)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"path": created})
	})

	if staticFS != nil {
		fileServer := http.FileServer(http.FS(staticFS))
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				http.NotFound(w, r)
				return
			}
			clean := strings.TrimPrefix(r.URL.Path, "/")
			if clean == "" {
				clean = "index.html"
			}
			if _, err := fs.Stat(staticFS, clean); err != nil {
				// SPA fallback to index.html
				r2 := r.Clone(r.Context())
				r2.URL.Path = "/"
				fileServer.ServeHTTP(w, r2)
				return
			}
			fileServer.ServeHTTP(w, r)
		})
	}

	return withCORS(mux)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && (strings.HasPrefix(origin, "http://localhost:") || strings.HasPrefix(origin, "http://127.0.0.1:")) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(r.Body)
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}
