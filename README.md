# YourMind

Fast, keyboard-first mind mapping with **Obsidian-style local vaults** — completely offline, with **zero AI, zero cloud accounts, zero sync, and zero network listeners**.

Built as a native desktop application with a **Go** vault backend, **Wails v2** (macOS, Windows, Linux), and a React + TypeScript canvas.

## Highlights

- **Obsidian-style local vaults**: Register any local folder(s) on disk as vaults using the native OS folder chooser and switch between them at any time. Removing a vault never deletes your files.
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
- `internal/vault` — pure-Go local vault and folder-based filesystem service (atomic temp-file writes, path-traversal and symlink guards)
- `app.go` & `main.go` — Wails v2 native desktop app bindings and OS directory chooser
- `frontend/` — React + TypeScript + Vanilla CSS canvas, 6-layout geometry engine, Vault Explorer, Outline, Inspector, Minimap, and Command Palette (embedded into the desktop binary via `frontend/embed.go`)
