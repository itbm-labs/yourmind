# YourMind

Fast, keyboard-first mind mapping with **Obsidian-style local vaults** — completely local-first, with **zero AI bloat, zero cloud accounts, zero telemetry, zero subscriptions, and zero local network listeners**.

Built as a native desktop application with a **Go** vault backend, **Wails v3** (macOS, Windows, Linux), and a React + TypeScript canvas.

![YourMind — Light Mode Mind Map & Vault Explorer](docs/screenshots/mindmap-light.png)

## What Makes YourMind Stand Out

### Clutter-Free Cross-Node Connections (4 Per-Map Styles)
Most mind-map tools force you to choose between a rigid tree or a tangled web of arrows. YourMind lets you link any node to any other node across branches whilst keeping the canvas calm, with **four per-map styles** switchable from **Inspector → Map → Connections** or the Command Palette:

- **Ghost arcs *(default)*** — faint dotted arcs at rest that brighten with animated gradient flow, midpoint label pills, and subtle partner halos whenever either connected node or the arrow is focused or hovered.
- **Spotlight** — zero idle lines; tiny `↗` corner pips mark connected nodes and unfurl their arrows on selection or hover.
- **Corridor** — rounded orthogonal outer metro rails routed cleanly around intervening nodes with staggered parallel lanes.
- **Portal chips** — compact clickable `→ partner` / `← partner` badges docked beside connected nodes; hover to peek a non-blocking guide arc, click to jump straight to the partner (expanding collapsed branches automatically), or right-click to edit.

Click any arrow and **start typing immediately** to label it, press `Delete` / `Backspace` to remove it (with full Undo/Redo), drag a selected midpoint pill to bend the curve, or connect nodes via the selected node's `↗` handle, the bottom toolbar, right-click menu, or `Ctrl/Cmd + Shift + L`.

| Ghost Arcs & 2×2 Connection Style Picker | Portal Chips with On-Hover Guide Arcs |
| :---: | :---: |
| ![YourMind — Cross-Node Connections (Ghost Arcs)](docs/screenshots/cross-node-connections.png) | ![YourMind — Cross-Node Connections (Portal Chips)](docs/screenshots/portal-chips.png) |

### Rich Node Details & Live-Synced Linked Nodes
Turn brief canvas bubbles into living architecture docs, specs, or project hubs without cluttering the map:

- **Markdown notes (`Ctrl/Cmd + Return`)** — write and preview rich Markdown inside the slide-over **Node Details Drawer**, complete with headings, interactive `- [x]` / `- [ ]` task checklists, GFM tables, and copyable fenced code blocks.
- **Web bookmarks & local vault attachments** — attach URLs alongside real files and images (drag-and-drop, clipboard image paste, or native file picker). Files copy cleanly into your vault's `.yourmind/attachments/` folder with inline image previews, lightbox viewing, and Reveal in Finder/Explorer.
- **True live-synced linked nodes (`Ctrl/Cmd + Shift + V`)** — paste any node or entire subtree as a **linked duplicate (symlink)**. Edits to titles, styling, children, Markdown notes, links, or attachments stay live-synced everywhere the node appears, with jump-to-peer badges and built-in cycle prevention.

![YourMind — Rich Node Details Drawer & Live-Synced Linked Nodes](docs/screenshots/node-details-drawer.png)

### Obsidian-Style Local Vaults — Git-Friendly & Yours Forever
- **Your folders, plain files**: Register any local folder(s) on disk as vaults using the native OS folder chooser and switch between them at any time. Removing a vault from YourMind never deletes your files.
- **Atomic, human-readable storage**: Organise maps in nested folders inside your vault with drag-and-drop moves, inline renaming, duplicating, and `.ymind.json` / Markdown (`.md`) import. Every save uses atomic temp-file writes with path-traversal and symlink-containment guards.
- **Offline-first & private**: No accounts, no cloud sync, no embedded HTTP server, and no AI prompts or telemetry. An optional in-app updater lets you check for and install signed-checksum GitHub Releases only when you choose.

### Six Layouts, Curated Themes & Crisp Exports
- **Six layouts**: Mind map (both sides), Right tree, Left tree, Org chart (down), Org chart (up), and Radial — with Curved, Elbow, and Straight branch connectors.
- **Flexible styling**: 6 curated Light & Dark colour themes plus customisable 8-colour palettes, Inter / Serif / Mono typography, custom node shapes (Auto, Pill, Round, Box, Text), and Dots / Grid / Plain canvas backgrounds.
- **Power views**: **Focus branch** (`Ctrl/Cmd + .`), **Live Outline** (`Ctrl/Cmd + Shift + O`), **Command Palette** (`Ctrl/Cmd + K`), quick **Find** (`Ctrl/Cmd + F`), and a live **Minimap**.
- **Portable local export**: HiDPI **PNG** (`1×` / `2×` / `3×`, light, dark, or transparent), standalone **SVG** vector (including routed cross-node arrows and labels), **Markdown** (`.md`, including notes, links, attachments, and `## Connections`), and round-trip **`.ymind.json`**.

## More Screenshots

| Dark Mode — Right Tree & Inspector | Live Outline, Org Chart & Corridor Rails | Command Palette (`Ctrl/Cmd + K`) |
| :---: | :---: | :---: |
| ![YourMind — Dark Mode Right Tree & Inspector](docs/screenshots/mindmap-dark.png) | ![YourMind — Live Outline, Org Chart & Corridor Rails](docs/screenshots/outline-orgchart.png) | ![YourMind — Command Palette](docs/screenshots/command-palette.png) |

## Keyboard-First Flow

Everything core works without lifting your hands from the keyboard (on macOS, use `⌘` in place of `Ctrl`; press `?` in-app for the full sheet):

| Action | Shortcut |
| :--- | :--- |
| Add child node (and chain children whilst typing) | `Tab` |
| Add sibling below (and chain siblings whilst typing) | `Return` |
| Add sibling above / line break whilst typing | `Shift + Return` |
| Edit selected node or connection label | `F2` or start typing |
| Connect selected node to another node | `Ctrl + Shift + L` |
| Copy / paste independent copy / paste **live-synced linked copy** | `Ctrl + C` / `Ctrl + V` / `Ctrl + Shift + V` |
| Delete selected branch or selected connection arrow | `Delete` / `Backspace` |
| Spatial navigation across branches | `←` `↑` `↓` `→` |
| Reorder siblings / indent & outdent | `Alt + ↑ / ↓` · `Alt + → / ←` |
| Collapse or expand branch | `Space` |
| Open Node Details Drawer (Markdown, links, attachments) | `Ctrl + Return` |
| Focus branch · Command palette · Outline · Inspector · Find | `Ctrl + .` · `Ctrl + K` · `Ctrl + Shift + O` · `Ctrl + I` · `Ctrl + F` |
| Fit map to screen · Export map · Save immediately | `Ctrl + 0` · `Ctrl + E` · `Ctrl + S` |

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

- `internal/model` — `.ymind.json` document schema (nodes, cross-node relationships, Markdown notes, links, attachments, vault metadata, and folder tree types)
- `internal/config` — atomic local config persistence (`os.UserConfigDir()/yourmind/config.json`)
- `internal/vault` — pure-Go local vault, attachment, and folder filesystem service (atomic temp-file writes, path-traversal and symlink containment guards, relationship and linked-node validation)
- `internal/update` — optional GitHub Releases update checker with SHA-256 verification
- `app.go` & `main.go` — Wails v3 desktop application, bound service, and native OS directory/file pickers
- `Taskfile.yml` & `build/` — Wails v3 cross-platform build configuration, icons, and platform packaging tasks
- `frontend/` — React + TypeScript + Vanilla CSS canvas, 6-layout geometry engine, collision-aware cross-link router (`relationshipLayout.ts`), Vault Explorer, Live Outline, Node Details Drawer, Inspector, Minimap, and Command Palette, calling Go via Wails v3 bindings (`frontend/bindings/`) and embedded into the desktop binary via `frontend/embed.go`
