# YourMind

Fast, keyboard-first mind mapping with **Obsidian-style local vaults** — completely offline, with **zero AI, zero cloud accounts, and zero sync**.

Built with a shared **Go** vault backend, a **Wails v2** native desktop shell (macOS, Windows, Linux), a pure-Go single-binary local web server fallback, and a React + TypeScript canvas.

## Highlights

- **Obsidian-style local vaults**: Register any local folder(s) on disk as vaults and switch between them at any time. Removing a vault never deletes your files.
- **Folder-based saving**: Organise mind maps in nested folders inside your vault. Every map saves atomically as a human-readable, Git-friendly `.ymind.json` file. Supports drag-and-drop moves, inline renaming, duplicating, and importing `.ymind.json` or Markdown (`.md`) files.
- **Keyboard-first `Tab` & `Return` flow**:
  - `Tab` — add a child node (and chain children whilst typing)
  - `Return` — add a sibling node below (and chain siblings whilst typing; press `Return` on an empty new node to cancel)
  - `Shift + Return` — add a sibling above (or insert a line break whilst typing)
  - `← ↑ ↓ →` — layout-aware spatial navigation across branches
  - `Alt + ↑ / ↓` — reorder siblings · `Alt + → / ←` — indent / outdent
  - `Space` — collapse / expand branch · `F2` or start typing — edit node
  - `Ctrl/Cmd + .` — Focus branch · `Ctrl/Cmd + K` — Command palette · `Ctrl/Cmd + Shift + O` — Outline view
- **Six layouts & styling**: Mind map (both sides), Right tree, Left tree, Org chart (down), Org chart (up), and Radial — with Curved, Elbow, and Straight connectors, 6 curated Light/Dark colour themes plus custom 8-colour palettes, and Dots / Grid / Plain canvas backgrounds.
- **Local export**: PNG (`1×` / `2×` / `3×`, light/dark/transparent), SVG vector, Markdown (`.md`), and `.ymind.json`.

## Running YourMind

### 1. Pure-Go Local Web Server (zero desktop toolkit dependencies)

Builds the frontend once and embeds it into a single self-contained Go binary:

```bash
make build-web
./bin/yourmind-web -vault ~/Documents/MyMindVault -open
```

Flags:
- `-addr 127.0.0.1:4173` — local listen address
- `-vault /path/to/folder` — optional folder to register and open immediately
- `-vault-name "Personal"` — optional display name for `-vault`
- `-open` — open YourMind automatically in your default browser

### 2. Native Desktop App (Wails v2)

Install the [Wails v2 CLI](https://wails.io/docs/gettingstarted/installation) once (`go install github.com/wailsapp/wails/v2/cmd/wails@latest`), then:

```bash
# Development mode with live reload and native OS folder picker
make dev-desktop

# Build native binary (.app / .exe / Linux executable)
make build-desktop
```

## Development & Tests

```bash
make test
```

## Architecture

- `internal/model` — `.ymind.json` document schema, vault metadata, and folder tree types
- `internal/config` — atomic local config persistence (`os.UserConfigDir()/yourmind/config.json`)
- `internal/vault` — pure-Go local vault and folder-based filesystem service (atomic temp-file writes, path-traversal guards)
- `internal/server` — local `net/http` JSON API + embedded SPA server
- `app.go` & `main.go` — Wails v2 native desktop app bindings and OS directory chooser
- `cmd/yourmind-web` — standalone pure-Go local web server binary
- `frontend/` — React + TypeScript + Vanilla CSS canvas, 6-layout geometry engine, Vault Explorer, Outline, Inspector, Minimap, and Command Palette
