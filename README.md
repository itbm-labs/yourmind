# YourMind

Fast, keyboard-first mind mapping with **Obsidian-style local vaults** — completely offline, with **zero AI, zero cloud accounts, zero sync, and zero network listeners**.

Built as a native desktop application with a **Go** vault backend, **Wails v3** (macOS, Windows, Linux), and a React + TypeScript canvas.

![YourMind — Light Mode Mind Map & Vault Explorer](docs/screenshots/mindmap-light.png)

## Screenshots

| Node Details — Markdown, Links & Local Attachments | Cross-Node Connections & Live Linked Copies |
| :---: | :---: |
| ![YourMind — Node Details Drawer with Markdown, Links & Attachments](docs/screenshots/node-details.png) | ![YourMind — Cross-Node Ghost Connections & Live Linked Nodes](docs/screenshots/cross-node-connections.png) |

| Dark Mode — Right Tree & Map Inspector | Live Outline & Org Chart Layout |
| :---: | :---: |
| ![YourMind — Dark Mode Right Tree & Inspector](docs/screenshots/mindmap-dark.png) | ![YourMind — Live Outline & Org Chart](docs/screenshots/outline-orgchart.png) |

| Command Palette (`Ctrl/Cmd + K`) |
| :---: |
| ![YourMind — Command Palette](docs/screenshots/command-palette.png) |

## Highlights

- **Obsidian-style local vaults**: Register any local folder(s) on disk as vaults using the native OS folder chooser and switch between them at any time. Removing a vault never deletes your files.
- **Portable Obsidian plugin (single codebase)**: Built from the same editor codebase and embedded directly inside YourMind. Discover local Obsidian vaults automatically and copy portable plugin files (`main.js`, `manifest.json`, `styles.css`) into any vault's `.obsidian/plugins/yourmind/` folder with one-click **Install**, **Upgrade**, **Upgrade All**, and **Migrate** controls.
- **Folder-based `.ymind` saving & version safety**: Organise mind maps in nested folders inside your vault. Every map saves atomically as a human-readable, Git-friendly `.ymind` JSON file stamped with schema (`version: 2`) and `appVersion` metadata. Legacy `.ymind.json` maps remain readable and can be migrated in bulk, older schemas auto-migrate on load, and maps saved by a newer YourMind release are protected from accidental downgrade (with safe read-only preview when readable). Supports drag-and-drop moves, inline renaming, duplicating, and importing `.ymind`, `.ymind.json`, or Markdown (`.md`) files. Notes, links, and connections between uniquely named nodes survive a Markdown export and re-import.
- **Keyboard-first `Tab` & `Return` flow**:
  - `Tab` — add a child node (and chain children whilst typing)
  - `Return` — add a sibling node below (and chain siblings whilst typing; press `Return` on an empty new node to cancel)
  - `Shift + Return` — add a sibling above (or insert a line break whilst typing)
  - `← ↑ ↓ →` — layout-aware spatial navigation across branches
  - `Alt + ↑ / ↓` — reorder siblings · `Alt + → / ←` — indent / outdent
  - `Space` — collapse / expand branch · `F2` or start typing — edit node
  - `Ctrl/Cmd + Return` — open Node Details (Markdown notes, links & attachments)
  - `Ctrl/Cmd + Shift + L` — connect any two nodes · `Ctrl/Cmd + C / X / V` — copy, cut & paste · `Ctrl/Cmd + Shift + V` — paste as live linked copy
  - `Ctrl/Cmd + F` — search labels, notes, links & files · `Ctrl/Cmd + .` — Focus branch · `Ctrl/Cmd + K` — Command palette · `Ctrl/Cmd + Shift + O` — Outline view
- **Rich node details — without canvas clutter**: Attach **Markdown notes** (with safe Edit/Preview rendering, formatting toolbar, interactive task checklists, tables, and fenced code blocks with one-click copy), validated **external links**, and **local file attachments** (via native picker, drag-and-drop, or clipboard image paste). Plain nodes remain untouched; nodes with details display subtle clickable icons on the canvas and Outline view. Attachments copy locally into your vault's `.yourmind/attachments/` folder with inline image thumbnails, a preview lightbox, and full-text search.
- **Clutter-free cross-node connections**: Draw labelled directional or undirected relationships between any two nodes across branches without turning your hierarchy into spaghetti. Choose from **four per-map visual styles** — *Ghost arcs* (faint at rest, glowing on focus), *Spotlight* (zero idle lines until hovered/selected), *Corridor* (orthogonal outer rails), and *Portal chips* (clickable partner jump badges) — with click-and-type inline labelling, smooth curve bending, and a dedicated Link Inspector.
- **Live linked duplicates (symlink branches)**: Paste any branch as a live-synchronised link (`Ctrl/Cmd + Shift + V`) so edits to text, details, styling, or child nodes update every copy in real time — with independent per-copy expand/collapse state, clickable peer-jump badges, dashed visual indicators, and automatic cycle protection.
- **Right-click context menus & Markdown clipboard**: Full canvas, node, and Outline context menus plus native clipboard sync that pastes indented Markdown lists directly into your tree.
- **Built-in verified self-updater**: Native Wails v3 desktop update checker with SHA-256 checksum verification against GitHub Releases, release notes for every version since the one you have installed, and safe flush-before-restart updates.
- **Six layouts & styling**: Mind map (both sides), Right tree, Left tree, Org chart (down), Org chart (up), and Radial — with Curved, Elbow, and Straight connectors, 6 curated Light/Dark colour themes plus custom 8-colour palettes, and Dots / Grid / Plain canvas backgrounds.
- **Local export**: PNG (`1×` / `2×` / `3×`, light/dark/transparent), SVG vector, Markdown (`.md`), and `.ymind`.

## Running YourMind

Install the [Wails v3 CLI](https://wails.io/quick-start/installation/) once (`go install github.com/wailsapp/wails/v3/cmd/wails3@latest`), then:

```bash
# Development mode with live reload and native OS folder picker
make dev-desktop

# Build native binary (output in bin/) — embeds desktop UI + Obsidian plugin
make build-desktop

# Build the embedded Obsidian plugin bundle alone (internal/obsidian/dist/)
make build-obsidian

# Build universal macOS .app and package as a .dmg (macOS only)
make package-dmg
```

## Releases & CI Artefacts (macOS `.dmg`)

The [Build & Release macOS DMG](.github/workflows/macos-dmg.yml) workflow runs Go and frontend checks (including building the Obsidian plugin bundle) and builds a **Universal macOS `.dmg`** (Apple Silicon + Intel) together with a `.sha256` checksum:

- **Pushes to `main` (and pull requests):** uploads the `.dmg` and `.sha256` directly as GitHub Actions CI artefacts without publishing a release.
- **Version tags (`v*`, e.g. `git tag v0.1.0 && git push origin v0.1.0`):** uploads the CI artefacts and publishes a GitHub Release with the `.dmg` and `.sha256` attached (tags containing `-`, such as `v0.1.0-beta.1`, are marked as pre-releases).

> **macOS Gatekeeper note:** CI builds are ad-hoc signed rather than Apple notarised. On first launch, right-click **YourMind.app** → **Open** (or run `xattr -cr /Applications/YourMind.app`).

## Development & Tests

```bash
make test
```

### Add or update a dependency

**YourMind ▸ Acknowledgements** on macOS, and **Acknowledgements** in the command palette on every platform, list the open source software that YourMind includes, with each one's licence. The Go tests fail if the list is out of date.

After you change a Go module, the Go toolchain, or an npm package:

1. Check the dependency's licence. Look for code that the dependency took from other projects.
2. If the dependency is new, add it to `components` in `build/acknowledgements/components.go`. If you removed one, delete its entry.
3. Run `make acknowledgements`, then commit `frontend/acknowledgements.html`.

## Architecture

- `internal/model` — `.ymind` (and legacy `.ymind.json`) document schema v2, version compatibility metadata, vault metadata, Obsidian vault status, and folder tree types
- `internal/config` — atomic local config persistence (`os.UserConfigDir()/yourmind/config.json`)
- `internal/vault` — pure-Go local vault and folder-based filesystem service (atomic temp-file writes, schema migration, newer-version write guards, path-traversal and symlink guards)
- `internal/obsidian` — Obsidian vault discovery (`obsidian.json` + `.obsidian/`), embedded plugin assets (`//go:embed`), and atomic portable plugin installer/upgrader
- `internal/update` & `internal/version` — update checks against GitHub Releases, release notes, and the running version
- `app.go` & `main.go` — Wails v3 desktop application, bound service, and native OS directory chooser
- `build/acknowledgements` — generator for the Acknowledgements window's page, from the licences of every Go module and npm package that ships
- `Taskfile.yml` & `build/` — Wails v3 cross-platform build configuration, icons, and platform packaging tasks
- `frontend/` — shared React + TypeScript + container-scoped Vanilla CSS mind map editor (`MindMapEditor`), dual Vite build targets (desktop app embedded via `frontend/embed.go` and Obsidian `TextFileView` plugin built via `vite.obsidian.config.ts` into `internal/obsidian/dist/`), calling Go via generated Wails v3 bindings (`frontend/bindings/`)
