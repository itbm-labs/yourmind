import { createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Notice, Scope, TextFileView, type Plugin, type TFile, type WorkspaceLeaf } from 'obsidian';
import type { EditorHost } from '../api/editorHost';
import { createEmptyMindMap, parseAndCheckMindMap } from '../state/normaliseMap';
import { errorMessage } from '../state/errors';
import {
  CURRENT_SCHEMA_VERSION,
  checkMapCompatibility,
  extractTitleFromPath,
  isWriteBlocked,
} from '../state/schemaVersion';
import type { MindMap, VersionCheck } from '../types/mindmap';
import { type LoadedDocument, ObsidianEditor, type ObsidianEditorHandle } from './ObsidianEditor';
import { isMapHotkey } from './mapHotkeys';
import { createObsidianEditorHost } from './obsidianHost';

export const VIEW_TYPE_YOURMIND = 'yourmind-view';

export class YourMindView extends TextFileView {
  private readonly plugin: Plugin;
  private reactRoot: Root | null = null;
  private editorRef = createRef<ObsidianEditorHandle>();

  private readonly host: EditorHost;
  private document: LoadedDocument | null = null;
  private parseError: string | null = null;
  private lastDocumentId = 0;
  /** True when the open map differs from the text of its file. */
  private changed = false;
  private lastSavedSerialised = '';
  private isDark = false;
  private isActiveLeaf = false;

  constructor(leaf: WorkspaceLeaf, plugin: Plugin) {
    super(leaf);
    this.plugin = plugin;
    this.host = createObsidianEditorHost(this.app, this.pluginVersion, (mapPath, doc) =>
      this.storeMap(mapPath, doc),
    );
    // Any result except `undefined` keeps the key from Obsidian's hotkeys, and the map gets it.
    this.scope = new Scope(this.app.scope);
    this.scope.register(null, null, (e) => (isMapHotkey(e) ? true : undefined));
  }

  getViewType(): string {
    return VIEW_TYPE_YOURMIND;
  }

  getDisplayText(): string {
    return this.file?.basename ?? 'YourMind';
  }

  getIcon(): string {
    return 'git-branch';
  }

  async onOpen(): Promise<void> {
    this.isDark = document.body.classList.contains('theme-dark');
    this.isActiveLeaf = this.app.workspace.activeLeaf === this.leaf;

    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        const nextDark = document.body.classList.contains('theme-dark');
        if (nextDark !== this.isDark) {
          this.isDark = nextDark;
          this.renderReact();
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (activeLeaf) => {
        const nextActive = activeLeaf === this.leaf;
        if (nextActive !== this.isActiveLeaf) {
          this.isActiveLeaf = nextActive;
          this.renderReact();
        }
      }),
    );

    this.contentEl.empty();
    this.contentEl.style.padding = '0';
    this.contentEl.style.overflow = 'hidden';
    // Obsidian empties `contentEl` before the view closes. React needs a parent that stays intact, or
    // it cannot unmount.
    this.reactRoot = createRoot(this.contentEl.createDiv({ cls: 'yourmind-mount' }));
    this.renderReact();
  }

  async onUnloadFile(file: TFile): Promise<void> {
    // Obsidian saves the view while it unloads the file, so commit any open edit first.
    await this.editorRef.current?.flush();
    await super.onUnloadFile(file);
  }

  async onClose(): Promise<void> {
    await this.editorRef.current?.flush();
    await super.onClose();
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  async onRename(file: TFile): Promise<void> {
    await super.onRename(file);
    if (this.document) {
      this.document = { ...this.document, path: file.path };
      this.renderReact();
    }
  }

  getViewData(): string {
    if (!this.document || isWriteBlocked(this.document.compatibility)) return this.data;
    const latest = this.editorRef.current?.getMap(this.document.id) ?? this.document.map;
    // Do not rewrite a file that the user only looked at.
    if (!this.changed && latest === this.document.map) return this.data;
    return this.serialise({
      ...latest,
      version: CURRENT_SCHEMA_VERSION,
      appVersion: this.pluginVersion.replace(/^v/i, ''),
    });
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;

    // Avoid resetting undo history & selection when Obsidian echoes back our own save.
    if (!clear && data === this.lastSavedSerialised && this.document) {
      return;
    }

    const fallbackTitle = this.file ? extractTitleFromPath(this.file.path) : 'Untitled map';
    this.parseError = null;

    if (data.trim() === '') {
      const version = this.pluginVersion;
      this.showMap(
        createEmptyMindMap(fallbackTitle, version),
        checkMapCompatibility(CURRENT_SCHEMA_VERSION, version, undefined, version),
        true,
      );
      return;
    }

    try {
      const parsed = parseAndCheckMindMap(data, fallbackTitle, this.pluginVersion);
      this.showMap(parsed.map, parsed.compatibility, parsed.migratedFromVersion > 0);

      if (parsed.migratedFromVersion > 0) {
        new Notice(
          `YourMind: Migrated “${parsed.map.title}” from schema v${parsed.migratedFromVersion} to v${CURRENT_SCHEMA_VERSION}`,
          3200,
        );
      }
    } catch (err) {
      this.document = null;
      this.parseError = errorMessage(err, 'Unable to parse YourMind (.ymind) file');
      this.renderReact();
    }
  }

  clear(): void {
    this.document = null;
    this.parseError = null;
    this.lastSavedSerialised = '';
    this.renderReact();
  }

  private get pluginVersion(): string {
    return this.plugin.manifest.version || '0.0.0-dev';
  }

  private serialise(map: MindMap): string {
    this.lastSavedSerialised = JSON.stringify(map, null, 2) + '\n';
    return this.lastSavedSerialised;
  }

  private showMap(map: MindMap, compatibility: VersionCheck, changed: boolean): void {
    this.changed = changed;
    this.lastDocumentId += 1;
    this.document = { id: this.lastDocumentId, path: this.file?.path ?? '', map, compatibility };
    this.renderReact();
  }

  /** Takes a save from the editor, and lets Obsidian write it to the file. */
  private storeMap(mapPath: string, map: MindMap): void {
    // Obsidian saves a file before it opens the next one, so a late save has nothing to add.
    if (!this.document || this.document.path !== mapPath) return;
    this.document = { ...this.document, map };
    this.changed = true;
    this.requestSave();
  }

  private renderReact(): void {
    if (!this.reactRoot) return;

    if (this.parseError) {
      this.reactRoot.render(
        <div
          className="yourmind-root yourmind-obsidian"
          data-theme={this.isDark ? 'dark' : 'light'}
        >
          <div className="app-shell">
            <div className="version-guard-backdrop">
              <div className="version-guard-card floating-chrome">
                <h2 className="version-guard-title">Unable to open mind map</h2>
                <p className="version-guard-desc">{this.parseError}</p>
                <p className="section-hint" style={{ margin: 0 }}>
                  Your file on disk has not been modified.
                </p>
              </div>
            </div>
          </div>
        </div>,
      );
      return;
    }

    this.reactRoot.render(
      <ObsidianEditor
        ref={this.editorRef}
        host={this.host}
        vaultName={this.app.vault.getName() || 'obsidian'}
        document={this.document}
        isDark={this.isDark}
        isActive={this.isActiveLeaf}
      />,
    );
  }
}
