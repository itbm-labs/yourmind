import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Blocks,
  Check,
  ChevronDown,
  Command,
  Download,
  FileText,
  FolderOpen,
  HelpCircle,
  ListTree,
  Loader2,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Redo2,
  Search,
  Sun,
  Undo2,
} from 'lucide-react';
import type { ColorMode, LayoutType, SaveStatus, UpdateStatus } from '../types/mindmap';

export const LAYOUT_OPTIONS: Array<{ id: LayoutType; label: string; shortLabel: string }> = [
  { id: 'mindmap', label: 'Mind map (both sides)', shortLabel: 'Mind map' },
  { id: 'right-tree', label: 'Right tree', shortLabel: 'Right tree' },
  { id: 'left-tree', label: 'Left tree', shortLabel: 'Left tree' },
  { id: 'org-down', label: 'Org chart (down)', shortLabel: 'Org chart' },
  { id: 'org-up', label: 'Org chart (up)', shortLabel: 'Org up' },
  { id: 'radial', label: 'Radial', shortLabel: 'Radial' },
];

export const LayoutIconSvg: React.FC<{ layout: LayoutType; size?: number }> = ({
  layout,
  size = 16,
}) => {
  switch (layout) {
    case 'right-tree':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4 10h4M8 10V5.5h8M8 10h8M8 10v4.5h8" />
        </svg>
      );
    case 'left-tree':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M16 10h-4M12 10V5.5H4M12 10H4M12 10v4.5H4" />
        </svg>
      );
    case 'org-down':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M10 4v4M10 8H4.5v7M10 8v7M10 8h5.5v7" />
        </svg>
      );
    case 'org-up':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M10 16v-4M10 12H4.5V5M10 12V5M10 12h5.5V5" />
        </svg>
      );
    case 'radial':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <circle cx="10" cy="10" r="2" fill="currentColor" />
          <path d="M10 8V3.5M11.8 11l4 2.8M8.2 11l-4 2.8" />
        </svg>
      );
    case 'mindmap':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M7.5 10h5M12.5 10c1.5 0 1.8-4 4-4M12.5 10c1.5 0 1.8 4 4 4M7.5 10c-1.5 0-1.8-4-4-4M7.5 10c-1.5 0-1.8 4-4 4" />
        </svg>
      );
  }
};

interface TopBarProps {
  mode?: 'desktop' | 'obsidian';
  readOnly?: boolean;
  vaultName: string | null;
  mapTitle: string | null;
  mapPath: string | null;
  saveStatus: SaveStatus;
  canUndo: boolean;
  canRedo: boolean;
  layout: LayoutType;
  colorMode: ColorMode;
  sidebarOpen: boolean;
  sidebarTab: 'vault' | 'outline';
  inspectorOpen: boolean;
  detailsOpen: boolean;
  selectedHasDetails: boolean;
  hasOpenMap: boolean;
  updateStatus: UpdateStatus | null;
  obsidianNeedsAttention?: boolean;
  obsidianTitle?: string;
  onToggleSidebar?: () => void;
  onToggleOutline: () => void;
  onRenameMapTitle?: (newTitle: string) => Promise<boolean> | void;
  onRetrySave?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onChangeLayout: (layout: LayoutType) => void;
  onOpenFind: () => void;
  onOpenCommandPalette?: () => void;
  onCycleColorMode?: () => void;
  onOpenExport: () => void;
  onOpenShortcuts: () => void;
  onOpenUpdates?: () => void;
  onOpenObsidian?: () => void;
  onOpenVaultModal?: () => void;
  onToggleDetails: () => void;
  onToggleInspector: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  mode = 'desktop',
  readOnly = false,
  vaultName,
  mapTitle,
  mapPath,
  saveStatus,
  canUndo,
  canRedo,
  layout,
  colorMode,
  sidebarOpen,
  sidebarTab,
  inspectorOpen,
  detailsOpen,
  selectedHasDetails,
  hasOpenMap,
  updateStatus,
  obsidianNeedsAttention = false,
  obsidianTitle,
  onToggleSidebar,
  onToggleOutline,
  onRenameMapTitle,
  onRetrySave,
  onUndo,
  onRedo,
  onChangeLayout,
  onOpenFind,
  onOpenCommandPalette,
  onCycleColorMode,
  onOpenExport,
  onOpenShortcuts,
  onOpenUpdates,
  onOpenObsidian,
  onOpenVaultModal,
  onToggleDetails,
  onToggleInspector,
}) => {
  const isObsidian = mode === 'obsidian';
  const [editingForPath, setEditingForPath] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleCommittedRef = useRef(false);

  const editingTitle = editingForPath !== null && editingForPath === mapPath;

  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (!layoutMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (layoutMenuRef.current && !layoutMenuRef.current.contains(e.target as Node)) {
        setLayoutMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [layoutMenuOpen]);

  const folderLabel = (() => {
    if (!mapPath) return '';
    const idx = mapPath.lastIndexOf('/');
    return idx > 0 ? mapPath.slice(0, idx) : '';
  })();

  const activeLayoutMeta = LAYOUT_OPTIONS.find((l) => l.id === layout) ?? LAYOUT_OPTIONS[0];

  const beginEditTitle = () => {
    if (!onRenameMapTitle || readOnly) return;
    titleCommittedRef.current = false;
    setTitleDraft(mapTitle ?? '');
    setEditingForPath(mapPath);
  };

  const commitTitle = async () => {
    if (titleCommittedRef.current) return;
    titleCommittedRef.current = true;
    setEditingForPath(null);
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== mapTitle && onRenameMapTitle) {
      try {
        const ok = await onRenameMapTitle(trimmed);
        if (ok === false) {
          setTitleDraft(mapTitle ?? '');
        }
      } catch {
        setTitleDraft(mapTitle ?? '');
      }
    } else {
      setTitleDraft(mapTitle ?? '');
    }
  };

  const themeIcon =
    colorMode === 'dark' ? (
      <Moon size={16} />
    ) : colorMode === 'system' ? (
      <Monitor size={16} />
    ) : (
      <Sun size={16} />
    );

  return (
    <header className="topbar floating-chrome">
      {/* Left: Sidebar / Outline toggle + Vault/Folder breadcrumb + Editable map title */}
      <div className="topbar-left">
        {!isObsidian && onToggleSidebar && (
          <button
            id="btn-toggle-sidebar"
            className={`icon-btn ${sidebarOpen ? 'active' : ''}`}
            title="Toggle vault sidebar (Ctrl+B)"
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} />
          </button>
        )}

        {isObsidian ? (
          <div className="map-breadcrumb">
            {folderLabel && (
              <>
                <span className="folder-crumb" title={folderLabel}>
                  {folderLabel}
                </span>
                <span className="crumb-sep">/</span>
              </>
            )}
            <span className="map-title-btn" style={{ cursor: 'default' }}>
              {mapTitle || 'Mind map'}
            </span>
          </div>
        ) : !vaultName ? (
          <button className="icon-btn" onClick={onOpenVaultModal}>
            <FolderOpen size={15} />
            <span>Open Vault</span>
          </button>
        ) : (
          <div className="map-breadcrumb">
            {folderLabel && (
              <>
                <span className="folder-crumb" title={folderLabel}>
                  {folderLabel}
                </span>
                <span className="crumb-sep">/</span>
              </>
            )}

            {hasOpenMap ? (
              editingTitle ? (
                <input
                  ref={titleInputRef}
                  className="map-title-input"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitTitle();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      titleCommittedRef.current = true;
                      setTitleDraft(mapTitle ?? '');
                      setEditingForPath(null);
                    }
                  }}
                />
              ) : (
                <button
                  id="btn-map-title"
                  className="map-title-btn"
                  title={readOnly ? 'Read-only preview' : 'Click to rename map file'}
                  onClick={beginEditTitle}
                >
                  {mapTitle}
                </button>
              )
            ) : (
              <span className="map-title-btn" style={{ cursor: 'default', opacity: 0.7 }}>
                {vaultName}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Centre: Save Status */}
      <div className="topbar-center">
        {hasOpenMap && !readOnly && (
          saveStatus === 'error' && onRetrySave ? (
            <button
              type="button"
              className="save-status error save-status-btn"
              title="Click to retry saving (Ctrl+S)"
              onClick={onRetrySave}
            >
              <span>Save failed · Retry</span>
            </button>
          ) : (
            <div className={`save-status ${saveStatus === 'error' ? 'error' : ''}`}>
              {saveStatus === 'saving' || saveStatus === 'dirty' ? (
                <>
                  <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                  <span>Saving…</span>
                </>
              ) : saveStatus === 'error' ? (
                <span>Save failed</span>
              ) : (
                <>
                  <Check size={13} />
                  <span>Saved</span>
                </>
              )}
            </div>
          )
        )}
      </div>

      {/* Right: Undo/Redo, Outline, Layout switcher, Find, Desktop controls, Export, Details, Inspector */}
      <div className="topbar-right">
        <button
          id="btn-undo"
          className="icon-btn"
          title="Undo (Ctrl+Z)"
          disabled={!hasOpenMap || readOnly || !canUndo}
          onClick={onUndo}
        >
          <Undo2 size={15} />
        </button>

        <button
          id="btn-redo"
          className="icon-btn"
          title="Redo (Ctrl+Shift+Z)"
          disabled={!hasOpenMap || readOnly || !canRedo}
          onClick={onRedo}
        >
          <Redo2 size={15} />
        </button>

        <div className="topbar-divider" />

        <button
          id="btn-toggle-outline"
          className={`icon-btn ${sidebarOpen && sidebarTab === 'outline' ? 'active' : ''}`}
          title="Toggle outline view (Ctrl+Shift+O)"
          disabled={!hasOpenMap}
          onClick={onToggleOutline}
        >
          <ListTree size={16} />
        </button>

        {/* Layout Selector Dropdown */}
        <div className="dropdown-anchor" ref={layoutMenuRef}>
          <button
            id="btn-layout-menu"
            className={`icon-btn ${layoutMenuOpen ? 'active' : ''}`}
            title="Switch layout"
            disabled={!hasOpenMap || readOnly}
            onClick={() => setLayoutMenuOpen((v) => !v)}
          >
            <LayoutIconSvg layout={layout} size={16} />
            <span>{activeLayoutMeta.shortLabel}</span>
            <ChevronDown size={13} style={{ opacity: 0.65 }} />
          </button>

          {layoutMenuOpen && (
            <div className="dropdown-menu floating-chrome">
              {LAYOUT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  className={`dropdown-item ${opt.id === layout ? 'selected' : ''}`}
                  onClick={() => {
                    onChangeLayout(opt.id);
                    setLayoutMenuOpen(false);
                  }}
                >
                  <span className="dropdown-item-left">
                    <LayoutIconSvg layout={opt.id} size={15} />
                    <span>{opt.label}</span>
                  </span>
                  {opt.id === layout && <Check size={14} />}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          id="btn-find"
          className="icon-btn"
          title="Find in map (Ctrl+F)"
          disabled={!hasOpenMap}
          onClick={onOpenFind}
        >
          <Search size={15} />
        </button>

        {!isObsidian && onOpenCommandPalette && (
          <button
            id="btn-command-palette"
            className="icon-btn"
            title="Command palette (Ctrl+K)"
            onClick={onOpenCommandPalette}
          >
            <Command size={15} />
          </button>
        )}

        {!isObsidian && onCycleColorMode && (
          <button
            id="btn-theme-mode"
            className="icon-btn"
            title={`Appearance: ${colorMode} (click to cycle)`}
            onClick={onCycleColorMode}
          >
            {themeIcon}
          </button>
        )}

        {!isObsidian && onOpenObsidian && (
          <button
            id="btn-obsidian"
            className={`icon-btn ${obsidianNeedsAttention ? 'active' : ''}`}
            style={{ position: 'relative' }}
            title={obsidianTitle || 'Obsidian plugin integration'}
            onClick={onOpenObsidian}
          >
            <Blocks size={15} />
            {obsidianNeedsAttention && <span className="topbar-dot" />}
          </button>
        )}

        {!isObsidian && onOpenUpdates && (
          <button
            id="btn-updates"
            className={`icon-btn update-btn ${
              updateStatus?.state === 'available' || updateStatus?.state === 'ready'
                ? 'has-update'
                : ''
            }`}
            title={
              updateStatus?.state === 'ready'
                ? `Update v${updateStatus.latestVersion} ready — click to restart & apply`
                : updateStatus?.state === 'available'
                  ? `Update available: v${updateStatus.latestVersion}`
                  : 'Check for updates'
            }
            onClick={onOpenUpdates}
          >
            {updateStatus?.state === 'checking' ||
            updateStatus?.state === 'downloading' ||
            updateStatus?.state === 'verifying' ||
            updateStatus?.state === 'installing' ? (
              <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
            ) : (
              <ArrowUpCircle size={15} />
            )}
            {(updateStatus?.state === 'available' || updateStatus?.state === 'ready') && (
              <span className="update-dot" />
            )}
          </button>
        )}

        <button
          id="btn-shortcuts"
          className="icon-btn"
          title="Keyboard shortcuts (?)"
          onClick={onOpenShortcuts}
        >
          <HelpCircle size={15} />
        </button>

        <button
          id="btn-export"
          className="icon-btn outlined"
          title="Export map (Ctrl+E)"
          disabled={!hasOpenMap}
          onClick={onOpenExport}
        >
          <Download size={14} />
          <span>Export</span>
        </button>

        <button
          id="btn-toggle-details"
          className={`icon-btn details-toggle-btn ${detailsOpen ? 'active' : ''}`}
          title="Node details — notes, links & attachments (Ctrl+Enter)"
          disabled={!hasOpenMap}
          onClick={onToggleDetails}
        >
          <FileText size={15.5} />
          {selectedHasDetails && !detailsOpen && <span className="details-has-dot" />}
        </button>

        <button
          id="btn-toggle-inspector"
          className={`icon-btn ${inspectorOpen ? 'active' : ''}`}
          title="Toggle inspector panel (Ctrl+I)"
          disabled={!hasOpenMap || readOnly}
          onClick={onToggleInspector}
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
};
