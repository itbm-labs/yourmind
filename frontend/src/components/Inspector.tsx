import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Focus,
  FoldVertical,
  Globe,
  Link2,
  Palette,
  Paperclip,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type {
  CanvasBackground,
  FontFamily,
  LayoutType,
  LineStyle,
  MapSettings,
  MindMap,
  MindNode,
  NodeShape,
  ThemeId,
} from '../types/mindmap';
import type { PositionedNode } from '../state/layoutEngine';
import { COLOR_THEMES, DEFAULT_CUSTOM_PALETTE, getActivePalette } from '../state/themes';
import { countNodes, getNodeDetailsSummary } from '../state/treeOps';
import { LAYOUT_OPTIONS, LayoutIconSvg } from './TopBar';

interface InspectorProps {
  map: MindMap;
  mapPath: string;
  selectedNode: MindNode | null;
  selectedPositioned: PositionedNode | null;
  selectedDepth: number;
  isDark: boolean;
  focusNodeId: string | null;
  rootBoundaryId?: string;
  onUpdateNode: (patch: Partial<MindNode>) => void;
  onUpdateSettings: (patch: Partial<MapSettings>) => void;
  onFocusNode: (id: string | null) => void;
  onToggleCollapse: (id: string) => void;
  onDuplicateNode: (id: string) => void;
  onDeleteNode: (id: string) => void;
  onJumpToLinkedPeer: (instanceId: string) => void;
  onUnlinkNode: (instanceId: string) => void;
  onOpenDetails: () => void;
  onClose: () => void;
}

const SHAPES: Array<{ id: NodeShape; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'pill', label: 'Pill' },
  { id: 'round', label: 'Round' },
  { id: 'box', label: 'Box' },
  { id: 'text', label: 'Text' },
];

const LINES: Array<{ id: LineStyle; label: string }> = [
  { id: 'curved', label: 'Curved' },
  { id: 'elbow', label: 'Elbow' },
  { id: 'straight', label: 'Straight' },
];

const FONTS: Array<{ id: FontFamily; label: string }> = [
  { id: 'inter', label: 'Inter' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
];

const BACKGROUNDS: Array<{ id: CanvasBackground; label: string }> = [
  { id: 'dots', label: 'Dots' },
  { id: 'grid', label: 'Grid' },
  { id: 'plain', label: 'Plain' },
];

function toColorInputHex(raw: string | undefined, fallback = '#0d8a78'): string {
  const val = (raw ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return val.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(val)) {
    const [, r, g, b] = val;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export const Inspector: React.FC<InspectorProps> = ({
  map,
  mapPath,
  selectedNode,
  selectedPositioned,
  selectedDepth,
  isDark,
  focusNodeId,
  rootBoundaryId,
  onUpdateNode,
  onUpdateSettings,
  onFocusNode,
  onToggleCollapse,
  onDuplicateNode,
  onDeleteNode,
  onJumpToLinkedPeer,
  onUnlinkNode,
  onOpenDetails,
  onClose,
}) => {
  const [tab, setTab] = useState<'node' | 'map'>('node');
  const customPaletteScopeKey = `${map.id}::${mapPath}::${map.settings.theme}`;
  const [customPaletteOverride, setCustomPaletteOverride] = useState<{
    scopeKey: string;
    open: boolean;
  } | null>(null);

  const editingCustomPalette =
    customPaletteOverride?.scopeKey === customPaletteScopeKey
      ? customPaletteOverride.open
      : map.settings.theme === 'custom';

  const setEditingCustomPalette = (open: boolean) => {
    setCustomPaletteOverride({ scopeKey: customPaletteScopeKey, open });
  };

  const activePalette = getActivePalette(map.settings, isDark);
  const customColors =
    map.settings.customPalette && map.settings.customPalette.length >= 8
      ? map.settings.customPalette
      : DEFAULT_CUSTOM_PALETTE;

  const activeInstanceId = selectedPositioned?.id ?? selectedNode?.id ?? map.root.id;
  const isMapRoot = activeInstanceId === map.root.id;
  const effectiveBoundary = rootBoundaryId ?? map.root.id;
  const isRootBoundary = activeInstanceId === effectiveBoundary || isMapRoot;
  const currentShape: NodeShape = (selectedNode?.shape as NodeShape) || 'auto';
  const linkRole = selectedPositioned?.linkRole ?? 'none';
  const hasChildren = selectedPositioned?.hasChildren ?? (selectedNode?.children?.length ?? 0) > 0;
  const isCollapsed = selectedPositioned?.collapsed ?? Boolean(selectedNode?.collapsed);
  const detailsSummary = getNodeDetailsSummary(selectedNode);

  const handleSelectTheme = (id: ThemeId) => {
    if (id === 'custom') {
      setCustomPaletteOverride({
        scopeKey: `${map.id}::${mapPath}::custom`,
        open: true,
      });
      onUpdateSettings({
        theme: 'custom',
        customPalette: [...customColors],
      });
    } else {
      setCustomPaletteOverride({
        scopeKey: `${map.id}::${mapPath}::${id}`,
        open: false,
      });
      onUpdateSettings({ theme: id });
    }
  };

  const handleCustomColorChange = (index: number, hex: string) => {
    const next = [...customColors];
    next[index] = hex;
    onUpdateSettings({
      theme: 'custom',
      customPalette: next,
    });
  };

  return (
    <aside className="inspector floating-chrome" aria-label="Style and map inspector">
      <div className="inspector-header">
        <div className="segmented">
          <button
            id="tab-inspector-node"
            className={`segmented-btn ${tab === 'node' ? 'active' : ''}`}
            onClick={() => setTab('node')}
          >
            Node
          </button>
          <button
            id="tab-inspector-map"
            className={`segmented-btn ${tab === 'map' ? 'active' : ''}`}
            onClick={() => setTab('map')}
          >
            Map
          </button>
        </div>
        <button className="icon-btn" title="Close inspector (Ctrl+I)" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      <div className="inspector-body">
        {tab === 'node' && selectedNode ? (
          <>
            {/* Linked Node Status Banner */}
            {linkRole !== 'none' && (
              <div className="inspector-section">
                <div className="linked-info-card">
                  <div className="linked-info-header">
                    <Link2 size={13.5} />
                    <span>
                      {linkRole === 'alias'
                        ? `Linked copy (${selectedPositioned?.linkCount ?? 2} synced)`
                        : linkRole === 'source'
                          ? `Linked source (${selectedPositioned?.linkCount ?? 2} synced)`
                          : 'Mirrored inside linked branch'}
                    </span>
                  </div>
                  <p className="section-hint">
                    Edits to text, details, or child nodes stay live-synchronised across every
                    linked copy in this map.
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {(linkRole === 'alias' || linkRole === 'source') && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ justifyContent: 'flex-start', height: 30, fontSize: 12 }}
                        onClick={() => onJumpToLinkedPeer(activeInstanceId)}
                      >
                        <ArrowLeftRight size={13} />
                        <span>Jump to linked copy</span>
                      </button>
                    )}
                    {linkRole === 'alias' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ justifyContent: 'flex-start', height: 30, fontSize: 12 }}
                        onClick={() => onUnlinkNode(activeInstanceId)}
                      >
                        <Unlink size={13} />
                        <span>Unlink (make independent)</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Node Details Shortcut Card */}
            <div className="inspector-section">
              <span className="section-label">Details</span>
              <button
                type="button"
                className="inspector-details-btn"
                onClick={onOpenDetails}
              >
                <div className="inspector-details-copy">
                  <span className="inspector-details-title">
                    {detailsSummary.hasAny ? 'Notes, links & attachments' : 'Attach details…'}
                  </span>
                  {detailsSummary.hasAny ? (
                    <span className="inspector-details-badges">
                      {detailsSummary.hasNote && (
                        <span className="inspector-detail-chip">
                          <FileText size={11} />
                          <span>Note</span>
                        </span>
                      )}
                      {detailsSummary.linkCount > 0 && (
                        <span className="inspector-detail-chip">
                          <Globe size={11} />
                          <span>
                            {detailsSummary.linkCount}{' '}
                            {detailsSummary.linkCount === 1 ? 'link' : 'links'}
                          </span>
                        </span>
                      )}
                      {detailsSummary.attachmentCount > 0 && (
                        <span className="inspector-detail-chip">
                          <Paperclip size={11} />
                          <span>
                            {detailsSummary.attachmentCount}{' '}
                            {detailsSummary.attachmentCount === 1 ? 'file' : 'files'}
                          </span>
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="section-hint">Markdown notes, links, or local files</span>
                  )}
                </div>
                <ChevronRight size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              </button>
            </div>

            {/* Branch Colour */}
            <div className="inspector-section">
              <span className="section-label">Colour</span>
              <div className="swatch-grid">
                <button
                  className={`swatch-btn swatch-auto ${!selectedNode.color ? 'active' : ''}`}
                  title="Auto (inherit from theme or parent branch)"
                  onClick={() => onUpdateNode({ color: '' })}
                >
                  {!selectedNode.color && <Check size={13} />}
                </button>
                {activePalette.map((hex, idx) => (
                  <button
                    key={`${idx}-${hex}`}
                    className={`swatch-btn ${selectedNode.color === hex ? 'active' : ''}`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                    onClick={() => onUpdateNode({ color: hex })}
                  />
                ))}
                <label className="swatch-custom-wrap" title="Pick custom colour">
                  <input
                    type="color"
                    className="swatch-custom-input"
                    value={toColorInputHex(selectedNode.color || activePalette[0])}
                    onChange={(e) => onUpdateNode({ color: e.target.value })}
                  />
                </label>
              </div>
              <p className="section-hint">
                Applies to this branch. Children inherit it unless they set their own.
              </p>
            </div>

            {/* Shape */}
            <div className="inspector-section">
              <span className="section-label">Shape</span>
              <div className="segmented">
                {SHAPES.map((s) => (
                  <button
                    key={s.id}
                    className={`segmented-btn ${currentShape === s.id ? 'active' : ''}`}
                    style={{ fontSize: 11.5 }}
                    onClick={() => onUpdateNode({ shape: s.id })}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Branch Side (Depth-1 in Mind map layout) */}
            {map.settings.layout === 'mindmap' && selectedDepth === 1 && (
              <div className="inspector-section">
                <span className="section-label">Branch side</span>
                <div className="segmented">
                  <button
                    className={`segmented-btn ${selectedPositioned?.side === 'left' ? 'active' : ''}`}
                    onClick={() => onUpdateNode({ side: 'left' })}
                  >
                    Left side
                  </button>
                  <button
                    className={`segmented-btn ${selectedPositioned?.side !== 'left' ? 'active' : ''}`}
                    onClick={() => onUpdateNode({ side: 'right' })}
                  >
                    Right side
                  </button>
                </div>
              </div>
            )}

            {/* Quick Branch Actions */}
            <div className="inspector-section">
              <span className="section-label">Branch actions</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button
                  className="btn-secondary"
                  style={{ justifyContent: 'flex-start' }}
                  disabled={isMapRoot && focusNodeId !== activeInstanceId}
                  title={
                    isMapRoot && focusNodeId !== activeInstanceId
                      ? 'Select a branch node to focus'
                      : undefined
                  }
                  onClick={() => {
                    if (isMapRoot && focusNodeId !== activeInstanceId) return;
                    onFocusNode(
                      focusNodeId === activeInstanceId
                        ? null
                        : selectedPositioned?.canonicalId ?? activeInstanceId,
                    );
                  }}
                >
                  <Focus size={14} />
                  <span>
                    {focusNodeId === activeInstanceId ? 'Exit focus mode' : 'Focus this branch'}
                  </span>
                </button>

                {hasChildren && (
                  <button
                    className="btn-secondary"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => onToggleCollapse(activeInstanceId)}
                  >
                    <FoldVertical size={14} />
                    <span>{isCollapsed ? 'Expand children' : 'Collapse children'}</span>
                  </button>
                )}

                {!isRootBoundary && (
                  <>
                    <button
                      className="btn-secondary"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => onDuplicateNode(activeInstanceId)}
                    >
                      <Copy size={14} />
                      <span>Duplicate branch</span>
                    </button>

                    <button
                      className="btn-danger"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => onDeleteNode(activeInstanceId)}
                    >
                      <Trash2 size={14} />
                      <span>{linkRole === 'alias' ? 'Remove link' : 'Delete branch'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Layouts */}
            <div className="inspector-section">
              <span className="section-label">Layout</span>
              <div className="layout-grid">
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    className={`layout-card ${map.settings.layout === opt.id ? 'active' : ''}`}
                    title={opt.label}
                    onClick={() => onUpdateSettings({ layout: opt.id as LayoutType })}
                  >
                    <LayoutIconSvg layout={opt.id} size={18} />
                    <span>{opt.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Line Style */}
            <div className="inspector-section">
              <span className="section-label">Lines</span>
              <div className="segmented">
                {LINES.map((l) => (
                  <button
                    key={l.id}
                    className={`segmented-btn ${map.settings.lineStyle === l.id ? 'active' : ''}`}
                    onClick={() => onUpdateSettings({ lineStyle: l.id })}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Colour Themes */}
            <div className="inspector-section">
              <span className="section-label">Colour theme</span>
              <div className="theme-grid">
                {COLOR_THEMES.map((theme) => {
                  const preview = isDark ? theme.dark : theme.light;
                  return (
                    <button
                      key={theme.id}
                      className={`theme-card ${map.settings.theme === theme.id ? 'active' : ''}`}
                      onClick={() => handleSelectTheme(theme.id)}
                    >
                      <span className="theme-dots">
                        {preview.slice(0, 4).map((hex, idx) => (
                          <span
                            key={idx}
                            className="theme-dot"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                      <span>{theme.name}</span>
                    </button>
                  );
                })}
              </div>

              <button
                className="btn-secondary"
                style={{ width: '100%', height: 32, fontSize: 12.5 }}
                onClick={() => {
                  if (!editingCustomPalette) {
                    handleSelectTheme('custom');
                  } else {
                    setEditingCustomPalette(false);
                  }
                }}
              >
                <Palette size={13.5} />
                <span>
                  {editingCustomPalette ? 'Hide custom colours' : 'Edit the eight colours'}
                </span>
              </button>

              {editingCustomPalette && (
                <div className="custom-palette-row">
                  {customColors.slice(0, 8).map((hex, i) => (
                    <label key={i} className="custom-palette-cell" title={`Slot ${i + 1}`}>
                      <input
                        type="color"
                        value={toColorInputHex(hex, DEFAULT_CUSTOM_PALETTE[i] ?? '#0d8a78')}
                        onChange={(e) => handleCustomColorChange(i, e.target.value)}
                      />
                      <span>{i === 0 ? 'Root' : `B${i}`}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Typography */}
            <div className="inspector-section">
              <span className="section-label">Font</span>
              <div className="segmented">
                {FONTS.map((f) => (
                  <button
                    key={f.id}
                    className={`segmented-btn ${map.settings.font === f.id ? 'active' : ''}`}
                    onClick={() => onUpdateSettings({ font: f.id })}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Canvas Background */}
            <div className="inspector-section">
              <span className="section-label">Background</span>
              <div className="segmented">
                {BACKGROUNDS.map((bg) => (
                  <button
                    key={bg.id}
                    className={`segmented-btn ${map.settings.background === bg.id ? 'active' : ''}`}
                    onClick={() => onUpdateSettings({ background: bg.id })}
                  >
                    {bg.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Local File Metadata */}
            <div className="inspector-section">
              <span className="section-label">Local file</span>
              <div className="meta-list">
                <div className="meta-row">
                  <span className="meta-key">Ideas</span>
                  <span className="meta-val">{countNodes(map.root)}</span>
                </div>
                <div className="meta-row">
                  <span className="meta-key">Vault path</span>
                  <span className="meta-val" title={mapPath} style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                    {mapPath}
                  </span>
                </div>
                {map.updatedAt && (
                  <div className="meta-row">
                    <span className="meta-key">Saved</span>
                    <span className="meta-val">
                      {new Date(map.updatedAt).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
