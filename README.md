# YourMind

Fast, keyboard-first mind mapping with **Obsidian-style local vaults** — completely offline, with **zero AI, zero cloud accounts, zero sync, and zero network listeners**.

Built as a native desktop application with a **Go** vault backend, **Wails v3** (macOS, Windows, Linux), and a React + TypeScript canvas.

![YourMind — Light Mode Mind Map & Vault Explorer](docs/screenshots/mindmap-light.png)

## Screenshots

| Dark Mode — Right Tree & Map Inspector | Live Outline & Org Chart Layout |
| :---: | :---: |
| ![YourMind — Dark Mode Right Tree & Inspector](docs/screenshots/mindmap-dark.png) | ![YourMind — Live Outline & Org Chart](docs/screenshots/outline-orgchart.png) |

| Command Palette (`Ctrl/Cmd + K`) |
| :---: |
| ![YourMind — Command Palette](docs/screenshots/command-palette.png) |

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

Install the [Wails v3 CLI](https://wails.io/quick-start/installation/) once (`go install github.com/wailsapp/wails/v3/cmd/wails3@latest`), then:

```bash
# Development mode with live reload and native OS folder picker
make dev-desktop

# Build native binary (output in bin/)
make build-desktop

# Build universal macOS .app and package as a .dmg (macOS only)
make package-dmg
```

## Releases & CI Artefacts (macOS `.dmg`)

The [Build & Release macOS DMG](.github/workflows/macos-dmg.yml) workflow runs Go and frontend checks and builds a **Universal macOS `.dmg`** (Apple Silicon + Intel) together with a `.sha256` checksum:

- **Pushes to `main` (and pull requests):** uploads the `.dmg` and `.sha256` directly as GitHub Actions CI artefacts without publishing a release.
- **Version tags (`v*`, e.g. `git tag v0.1.0 && git push origin v0.1.0`):** uploads the CI artefacts and publishes a GitHub Release with the `.dmg` and `.sha256` attached (tags containing `-`, such as `v0.1.0-beta.1`, are marked as pre-releases).

> **macOS Gatekeeper note:** CI builds are ad-hoc signed rather than Apple notarised. On first launch, right-click **YourMind.app** → **Open** (or run `xattr -cr /Applications/YourMind.app`).

## Development & Tests

```bash
make test
```

## Architecture

- `internal/model` — `.ymind.json` document schema, vault metadata, and folder tree types
- `internal/config` — atomic local config persistence (`os.UserConfigDir()/yourmind/config.json`)
- `internal/vault` — pure-Go local vault and folder-based filesystem service (atomic temp-file writes, path-traversal and symlink guards)
- `app.go` & `main.go` — Wails v3 desktop application, bound service, and native OS directory chooser
- `Taskfile.yml` & `build/` — Wails v3 cross-platform build configuration, icons, and platform packaging tasks
- `frontend/` — React + TypeScript + Vanilla CSS canvas, 6-layout geometry engine, Vault Explorer, Outline, Inspector, Minimap, and Command Palette, calling Go via generated Wails v3 bindings (`frontend/bindings/`) and embedded into the desktop binary via `frontend/embed.go`
