import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpRight,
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
  RotateCcw,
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
  NodeRelationship,
  NodeShape,
  RelationshipDirection,
  RelationshipStyle,
  ThemeId,
} from '../types/mindmap';
import type { PositionedNode } from '../state/layoutEngine';
import {
  RELATIONSHIP_STYLE_OPTIONS,
  resolveRelationshipStyle,
} from '../state/relationshipLayout';
import { COLOR_THEMES, DEFAULT_CUSTOM_PALETTE, getActivePalette } from '../state/themes';
import {
  buildNodeIndex,
  countNodes,
  findRelationshipsForNode,
  getNodeDetailsSummary,
  relationshipArrow,
} from '../state/treeOps';
import { LAYOUT_OPTIONS } from '../state/layoutOptions';
import { LayoutIconSvg } from './LayoutIconSvg';

const RelationshipStyleIconSvg: React.FC<{ styleId: RelationshipStyle; size?: number }> = ({
  styleId,
  size = 18,
}) => {
  switch (styleId) {
    case 'spotlight':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4" width="6" height="4.5" rx="1.5" />
          <rect x="11.5" y="11.5" width="6" height="4.5" rx="1.5" />
          <circle cx="8.5" cy="4" r="2" fill="currentColor" stroke="none" />
          <path d="M9.5 6.2C13 6.2 14.5 8 14.5 10.5" strokeDasharray="2 2" />
          <path d="M13 9.2l1.5 1.6 1.5-1.6" />
        </svg>
      );
    case 'corridor':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="3.5" width="7" height="4.5" rx="1.5" />
          <rect x="2.5" y="12" width="7" height="4.5" rx="1.5" />
          <path d="M9.5 5.75h5a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2h-4.5" />
          <path d="M11.6 12.8L9.8 14.25l1.8 1.45" />
        </svg>
      );
    case 'chips':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="7" width="7.5" height="6" rx="2" />
          <rect x="11.5" y="7.5" width="6.5" height="5" rx="2.5" />
          <path d="M13.5 10h2.5M15 8.8l1.2 1.2-1.2 1.2" strokeWidth="1.2" />
        </svg>
      );
    case 'ghost':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="11.5" width="6" height="4.5" rx="1.5" />
          <rect x="11.5" y="4" width="6" height="4.5" rx="1.5" />
          <path d="M5.5 11.2C5.5 6.8 8.2 5.2 11 5.6" strokeDasharray="2.2 2" />
          <path d="M9.6 4.2l1.7 1.4-1.7 1.5" />
        </svg>
      );
  }
};

interface InspectorProps {
  map: MindMap;
  mapPath: string;
  selectedNode: MindNode | null;
  selectedPositioned: PositionedNode | null;
  selectedDepth: number;
  selectedRelationship: NodeRelationship | null;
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
  onStartConnect: (fromId: string) => void;
  onSelectRelationship: (id: string | null) => void;
  onUpdateRelationship: (
    id: string,
    patch: Partial<Pick<NodeRelationship, 'label' | 'direction' | 'color' | 'curveOffset'>>,
  ) => void;
  onReverseRelationship: (id: string) => void;
  onDeleteRelationship: (id: string) => void;
  onJumpToNode: (nodeId: string) => void;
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

const DIRECTIONS: Array<{ id: RelationshipDirection; label: string }> = [
  { id: 'forward', label: '→' },
  { id: 'both', label: '↔' },
  { id: 'none', label: '—' },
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

const FLIPPED_ARROWS: Record<string, string> = { '→': '←', '←': '→' };

function toColorInputHex(raw: string | undefined, fallback = '#0d8a78'): string {
  const val = (raw ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return val.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(val)) {
    const [, r, g, b] = val;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

/**
 * Saved labels are trimmed, so the raw text stays here while the user types.
 * Without it, the space between two words disappears as soon as it is typed.
 */
const RelationshipLabelInput: React.FC<{
  label: string;
  onChange: (label: string) => void;
}> = ({ label, onChange }) => {
  const [draft, setDraft] = useState(label);
  return (
    <input
      type="text"
      className="rel-inspector-input"
      placeholder="e.g. uses SDK, depends on…"
      maxLength={160}
      value={draft.trim() === label ? draft : label}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
};

export const Inspector: React.FC<InspectorProps> = ({
  map,
  mapPath,
  selectedNode,
  selectedPositioned,
  selectedDepth,
  selectedRelationship,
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
  onStartConnect,
  onSelectRelationship,
  onUpdateRelationship,
  onReverseRelationship,
  onDeleteRelationship,
  onJumpToNode,
  onClose,
}) => {
  const currentRelId = selectedRelationship?.id ?? null;
  const [tabState, setTabState] = useState<{
    relScope: string | null;
    tab: 'node' | 'map';
  }>({ relScope: null, tab: 'node' });
  const tab: 'node' | 'map' =
    currentRelId !== null && tabState.relScope !== currentRelId ? 'node' : tabState.tab;
  const setTab = (next: 'node' | 'map') => {
    setTabState({ relScope: currentRelId, tab: next });
  };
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
  const activeRealNodeId = selectedPositioned?.realNodeId ?? selectedNode?.id ?? map.root.id;
  const isMapRoot = activeInstanceId === map.root.id;
  const effectiveBoundary = rootBoundaryId ?? map.root.id;
  const isRootBoundary = activeInstanceId === effectiveBoundary || isMapRoot;
  const currentShape: NodeShape = (selectedNode?.shape as NodeShape) || 'auto';
  const linkRole = selectedPositioned?.linkRole ?? 'none';
  const hasChildren = selectedPositioned?.hasChildren ?? (selectedNode?.children?.length ?? 0) > 0;
  const isCollapsed = selectedPositioned?.collapsed ?? Boolean(selectedNode?.collapsed);
  const detailsSummary = getNodeDetailsSummary(selectedNode);
  const currentRelStyle = resolveRelationshipStyle(map.settings);
  const activeRelStyleMeta =
    RELATIONSHIP_STYLE_OPTIONS.find((opt) => opt.id === currentRelStyle) ??
    RELATIONSHIP_STYLE_OPTIONS[0];

  const nodeIndex = useMemo(() => buildNodeIndex(map.root), [map.root]);
  const nodeRelationships = useMemo(
    () => findRelationshipsForNode(map.relationships, activeRealNodeId),
    [map.relationships, activeRealNodeId],
  );

  const getNodeLabel = (id: string): string => {
    const n = nodeIndex.get(id);
    const t = n?.text?.trim();
    return t && t.length > 0 ? t : 'Idea';
  };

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
            {selectedRelationship ? 'Link' : 'Node'}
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
        {tab === 'node' && selectedRelationship ? (
          <>
            {/* Selected Cross-Node Connection Controls */}
            <div className="inspector-section">
              <span className="section-label">Selected connection</span>
              <div className="rel-selected-card">
                <div className="rel-selected-endpoints">
                  <button
                    type="button"
                    className="rel-endpoint-pill"
                    title={`Jump to ${getNodeLabel(selectedRelationship.fromId)}`}
                    onClick={() => onJumpToNode(selectedRelationship.fromId)}
                  >
                    {getNodeLabel(selectedRelationship.fromId)}
                  </button>
                  <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                    {relationshipArrow(selectedRelationship.direction)}
                  </span>
                  <button
                    type="button"
                    className="rel-endpoint-pill"
                    title={`Jump to ${getNodeLabel(selectedRelationship.toId)}`}
                    onClick={() => onJumpToNode(selectedRelationship.toId)}
                  >
                    {getNodeLabel(selectedRelationship.toId)}
                  </button>
                </div>

                <button
                  type="button"
                  className="btn-secondary"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() => onReverseRelationship(selectedRelationship.id)}
                >
                  <ArrowLeftRight size={13} />
                  <span>Reverse direction</span>
                </button>
              </div>
            </div>

            <div className="inspector-section">
              <span className="section-label">Label</span>
              <RelationshipLabelInput
                key={selectedRelationship.id}
                label={selectedRelationship.label ?? ''}
                onChange={(label) => onUpdateRelationship(selectedRelationship.id, { label })}
              />
              <p className="section-hint">
                Tip: Click any arrow on the canvas and start typing to label it directly.
              </p>
            </div>

            <div className="inspector-section">
              <span className="section-label">Arrowhead</span>
              <div className="segmented">
                {DIRECTIONS.map((d) => {
                  const activeDir =
                    selectedRelationship.direction === 'backward'
                      ? 'forward'
                      : selectedRelationship.direction ?? 'forward';
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={`segmented-btn ${activeDir === d.id ? 'active' : ''}`}
                      onClick={() =>
                        onUpdateRelationship(selectedRelationship.id, { direction: d.id })
                      }
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="inspector-section">
              <span className="section-label">Colour</span>
              <div className="swatch-grid">
                <button
                  type="button"
                  className={`swatch-btn swatch-auto ${!selectedRelationship.color ? 'active' : ''}`}
                  title="Auto (blend endpoint colours)"
                  onClick={() => onUpdateRelationship(selectedRelationship.id, { color: '' })}
                >
                  {!selectedRelationship.color && <Check size={13} />}
                </button>
                {activePalette.map((hex, idx) => (
                  <button
                    key={`${idx}-${hex}`}
                    type="button"
                    className={`swatch-btn ${selectedRelationship.color === hex ? 'active' : ''}`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                    onClick={() => onUpdateRelationship(selectedRelationship.id, { color: hex })}
                  />
                ))}
                <label className="swatch-custom-wrap" title="Pick custom colour">
                  <input
                    type="color"
                    className="swatch-custom-input"
                    value={toColorInputHex(selectedRelationship.color || activePalette[0])}
                    onChange={(e) =>
                      onUpdateRelationship(selectedRelationship.id, { color: e.target.value })
                    }
                  />
                </label>
              </div>
            </div>

            <div className="inspector-section">
              <span className="section-label">Curve offset</span>
              <div className="rel-curve-row">
                <input
                  type="range"
                  className="rel-curve-slider"
                  min={-240}
                  max={240}
                  step={5}
                  value={selectedRelationship.curveOffset ?? 0}
                  onChange={(e) =>
                    onUpdateRelationship(selectedRelationship.id, {
                      curveOffset: Number(e.target.value),
                    })
                  }
                />
                <button
                  type="button"
                  className="icon-btn"
                  title="Reset curve"
                  disabled={!selectedRelationship.curveOffset}
                  onClick={() =>
                    onUpdateRelationship(selectedRelationship.id, { curveOffset: 0 })
                  }
                >
                  <RotateCcw size={13} />
                </button>
              </div>
            </div>

            <div className="inspector-section">
              <button
                type="button"
                className="btn-danger"
                style={{ width: '100%', justifyContent: 'flex-start' }}
                onClick={() => onDeleteRelationship(selectedRelationship.id)}
              >
                <Trash2 size={14} />
                <span>Delete connection</span>
              </button>
            </div>
          </>
        ) : tab === 'node' && selectedNode ? (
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

            {/* Node Cross-Links */}
            <div className="inspector-section">
              <span className="section-label">Connections</span>
              {nodeRelationships.length > 0 && (
                <div className="rel-list">
                  {nodeRelationships.map((rel) => {
                    const isOutgoing = rel.fromId === activeRealNodeId;
                    const partnerId = isOutgoing ? rel.toId : rel.fromId;
                    const outgoingArrow = relationshipArrow(rel.direction);
                    const arrow = isOutgoing
                      ? outgoingArrow
                      : (FLIPPED_ARROWS[outgoingArrow] ?? outgoingArrow);
                    return (
                      <div key={rel.id} className="rel-list-item">
                        <button
                          type="button"
                          className="rel-list-main"
                          title="Select this connection to edit"
                          onClick={() => onSelectRelationship(rel.id)}
                        >
                          <span className="rel-list-route">
                            {arrow} {getNodeLabel(partnerId)}
                          </span>
                          {rel.label && <span className="rel-list-label">{rel.label}</span>}
                        </button>
                        <button
                          type="button"
                          className="tree-mini-btn"
                          title="Delete connection"
                          onClick={() => onDeleteRelationship(rel.id)}
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <button
                type="button"
                className="btn-secondary"
                style={{ justifyContent: 'flex-start', width: '100%' }}
                onClick={() => onStartConnect(activeInstanceId)}
              >
                <ArrowUpRight size={14} />
                <span>Connect to another node…</span>
              </button>
            </div>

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

            {/* Cross-Node Connections Style */}
            <div className="inspector-section">
              <span className="section-label">Connections</span>
              <div className="rel-style-grid">
                {RELATIONSHIP_STYLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    id={`btn-rel-style-${opt.id}`}
                    className={`layout-card ${currentRelStyle === opt.id ? 'active' : ''}`}
                    title={opt.description}
                    onClick={() => onUpdateSettings({ relationshipStyle: opt.id })}
                  >
                    <RelationshipStyleIconSvg styleId={opt.id} size={18} />
                    <span>{opt.shortLabel}</span>
                  </button>
                ))}
              </div>
              <p className="section-hint">{activeRelStyleMeta.description}</p>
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
                {(map.relationships?.length ?? 0) > 0 && (
                  <div className="meta-row">
                    <span className="meta-key">Connections</span>
                    <span className="meta-val">{map.relationships?.length}</span>
                  </div>
                )}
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
