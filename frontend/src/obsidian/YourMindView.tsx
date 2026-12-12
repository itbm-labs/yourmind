import { createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Notice, TextFileView, type Plugin, type WorkspaceLeaf } from 'obsidian';
import { MindMapEditor, type MindMapEditorHandle } from '../components/MindMapEditor';
import { createEmptyMindMap, parseAndCheckMindMap } from '../state/exportImport';
import {
  CURRENT_SCHEMA_VERSION,
  extractTitleFromPath,
  isWriteBlocked,
} from '../state/schemaVersion';
import type { MindMap, VersionCheck } from '../types/mindmap';
import { createObsidianEditorHost } from './obsidianHost';

export const VIEW_TYPE_YOURMIND = 'yourmind-view';

export class YourMindView extends TextFileView {
  private readonly plugin: Plugin;
  private reactRoot: Root | null = null;
  private editorRef = createRef<MindMapEditorHandle>();

  private currentMap: MindMap | null = null;
  private compatibility: VersionCheck | null = null;
  private parseError: string | null = null;
  private docSeq = 0;
  private lastSavedSerialised = '';
  private isDark = false;
  private isActiveLeaf = false;

  constructor(leaf: WorkspaceLeaf, plugin: Plugin) {
    super(leaf);
    this.plugin = plugin;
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
    this.reactRoot = createRoot(this.contentEl);
    this.renderReact();
  }

  async onClose(): Promise<void> {
    if (!isWriteBlocked(this.compatibility) && !this.parseError) {
      this.editorRef.current?.commitActiveEditSync();
      await this.editorRef.current?.flushSave();
    }
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  getViewData(): string {
    if (this.parseError || isWriteBlocked(this.compatibility)) {
      return this.data;
    }
    const latest = this.editorRef.current?.getCurrentMap() ?? this.currentMap;
    if (!latest) {
      return this.data;
    }
    const stamped: MindMap = {
      ...latest,
      version: CURRENT_SCHEMA_VERSION,
      appVersion: this.plugin.manifest.version.replace(/^v/i, ''),
    };
    const serialised = JSON.stringify(stamped, null, 2) + '\n';
    this.lastSavedSerialised = serialised;
    return serialised;
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;

    // Avoid resetting undo history & selection when Obsidian echoes back our own save.
    if (!clear && data === this.lastSavedSerialised && this.currentMap) {
      return;
    }

    const fallbackTitle = this.file ? extractTitleFromPath(this.file.path) : 'Untitled map';
    const runningVersion = this.plugin.manifest.version || '0.0.0-dev';

    if (data.trim() === '') {
      const fresh = createEmptyMindMap(fallbackTitle, runningVersion);
      this.currentMap = fresh;
      this.compatibility = {
        status: 'ok',
        fileSchemaVersion: CURRENT_SCHEMA_VERSION,
        supportedSchemaVersion: CURRENT_SCHEMA_VERSION,
        fileAppVersion: runningVersion,
        currentAppVersion: runningVersion,
      };
      this.parseError = null;
      this.docSeq += 1;
      this.renderReact();
      return;
    }

    try {
      const parsed = parseAndCheckMindMap(data, fallbackTitle, runningVersion);
      this.currentMap = parsed.map;
      this.compatibility = parsed.compatibility;
      this.parseError = null;
      this.docSeq += 1;

      if (parsed.migratedFromVersion > 0) {
        new Notice(
          `YourMind: Migrated “${parsed.map.title}” from schema v${parsed.migratedFromVersion} to v${CURRENT_SCHEMA_VERSION}`,
          3200,
        );
      }
    } catch (err) {
      this.currentMap = null;
      this.compatibility = null;
      this.parseError =
        err instanceof Error ? err.message : 'Unable to parse YourMind (.ymind) file';
      this.docSeq += 1;
    }

    this.renderReact();
  }

  clear(): void {
    this.currentMap = null;
    this.compatibility = null;
    this.parseError = null;
    this.lastSavedSerialised = '';
    this.docSeq += 1;
    this.renderReact();
  }

  private renderReact(): void {
    if (!this.reactRoot) return;

    const pluginVersion = this.plugin.manifest.version || '0.0.0-dev';
    const filePath = this.file?.path ?? null;
    const vaultId = this.app.vault.getName() || 'obsidian';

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

    const host = createObsidianEditorHost(this.app, pluginVersion, async (doc) => {
      if (isWriteBlocked(this.compatibility)) {
        throw new Error(
          this.compatibility?.reason || 'Update YourMind plugin before editing this file',
        );
      }
      this.currentMap = doc;
      const serialised = JSON.stringify(doc, null, 2) + '\n';
      this.data = serialised;
      this.lastSavedSerialised = serialised;
      this.requestSave();
    });

    this.reactRoot.render(
      <MindMapEditor
        ref={this.editorRef}
        mode="obsidian"
        host={host}
        docKey={`${filePath ?? 'untitled'}::${this.docSeq}`}
        vaultId={vaultId}
        mapPath={filePath}
        initialMap={this.currentMap}
        compatibility={this.compatibility}
        isDark={this.isDark}
        isActive={this.isActiveLeaf}
      />,
    );
  }
}
