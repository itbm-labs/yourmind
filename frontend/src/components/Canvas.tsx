import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FileText,
  Focus,
  Globe,
  Link2,
  Paperclip,
  Search,
  X,
} from 'lucide-react';
import type { MindMap, MindNode, NodeDetailSection } from '../types/mindmap';
import type { LayoutResult, PositionedNode } from '../state/layoutEngine';
import { getContrastTextColor, getFontCssStack } from '../state/themes';
import { getPathToNode, isDescendant } from '../state/treeOps';

export interface CameraState {
  x: number; // screen X of world origin (0,0)
  y: number; // screen Y of world origin (0,0)
  zoom: number;
}

interface CanvasProps {
  map: MindMap;
  layoutResult: LayoutResult;
  isDark: boolean;
  camera: CameraState;
  onCameraChange: (next: CameraState | ((prev: CameraState) => CameraState)) => void;
  selectedId: string;
  editingId: string | null;
  editingDraft: string;
  editingSelectAll?: boolean;
  isNewEditingNode: boolean;
  focusNodeId: string | null;
  findOpen: boolean;
  findQuery: string;
  findMatches: string[];
  findIndex: number;
  onSelectNode: (id: string) => void;
  onStartEdit: (id: string, initialText?: string) => void;
  onEditingDraftChange: (text: string) => void;
  onCommitEdit: (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => void;
  onToggleCollapse: (id: string) => void;
  onReparentNode: (dragId: string, targetParentId: string) => void;
  onFocusNode: (id: string | null) => void;
  onFindQueryChange: (q: string) => void;
  onFindStep: (delta: 1 | -1) => void;
  onCloseFind: () => void;
  onNodeContextMenu: (e: React.MouseEvent, node: PositionedNode) => void;
  onCanvasContextMenu: (e: React.MouseEvent) => void;
  onJumpToLinkedPeer: (instanceId: string) => void;
  onOpenNodeDetails: (instanceId: string, section?: NodeDetailSection) => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

interface DragState {
  nodeId: string;
  realNodeId: string;
  label: string;
  color: string;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  active: boolean;
  dropTargetId: string | null;
}

function getCollapseBadgePosition(
  n: PositionedNode,
  layout: MindMap['settings']['layout'],
): React.CSSProperties {
  if (layout === 'org-down') {
    return { left: '50%', bottom: -11, transform: 'translateX(-50%)' };
  }
  if (layout === 'org-up') {
    return { left: '50%', top: -11, transform: 'translateX(-50%)' };
  }
  if (n.depth === 0) {
    if (layout === 'right-tree') {
      return { right: -11, top: '50%', transform: 'translateY(-50%)' };
    }
    if (layout === 'left-tree') {
      return { left: -11, top: '50%', transform: 'translateY(-50%)' };
    }
    return { left: '50%', bottom: -11, transform: 'translateX(-50%)' };
  }
  if (n.side === 'left') {
    return { left: -11, top: '50%', transform: 'translateY(-50%)' };
  }
  return { right: -11, top: '50%', transform: 'translateY(-50%)' };
}

export const Canvas: React.FC<CanvasProps> = ({
  map,
  layoutResult,
  camera,
  onCameraChange,
  selectedId,
  editingId,
  editingDraft,
  editingSelectAll = false,
  focusNodeId,
  findOpen,
  findQuery,
  findMatches,
  findIndex,
  onSelectNode,
  onStartEdit,
  onEditingDraftChange,
  onCommitEdit,
  onToggleCollapse,
  onReparentNode,
  onFocusNode,
  onFindQueryChange,
  onFindStep,
  onCloseFind,
  onNodeContextMenu,
  onCanvasContextMenu,
  onJumpToLinkedPeer,
  onOpenNodeDetails,
  viewportRef,
}) => {
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredLinkGroupId, setHoveredLinkGroupId] = useState<string | null>(null);
  const isPanningRef = useRef(false);
  const panStartRef = useRef<{ mx: number; my: number; cx: number; cy: number } | null>(null);

  // Drag-to-reparent state (mirrored in ref so global mouse listeners stay stable)
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const isDragging = dragState !== null;

  // Refs for latest camera, layout, callbacks inside stable event listeners
  const cameraRef = useRef(camera);
  const layoutResultRef = useRef(layoutResult);
  const onReparentNodeRef = useRef(onReparentNode);

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const shiftHeldRef = useRef(false);
  const isComposingRef = useRef(false);
  const editCommittedRef = useRef(false);
  const editingSelectAllRef = useRef(editingSelectAll);

  useLayoutEffect(() => {
    cameraRef.current = camera;
    layoutResultRef.current = layoutResult;
    onReparentNodeRef.current = onReparentNode;
    editingSelectAllRef.current = editingSelectAll;
  }, [camera, layoutResult, onReparentNode, editingSelectAll]);

  // Focus & select text on F2/double-click, or place cursor at end when typing a fresh character
  useEffect(() => {
    if (editingId && editorRef.current) {
      editCommittedRef.current = false;
      isComposingRef.current = false;
      const el = editorRef.current;
      el.focus();
      if (editingSelectAllRef.current) {
        el.select();
      } else {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }
  }, [editingId]);

  useEffect(() => {
    if (findOpen && findInputRef.current) {
      findInputRef.current.focus();
      findInputRef.current.select();
    }
  }, [findOpen]);

  // Background pan handler
  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest('.mind-node, .focus-pill, .find-pill')) return;

    if (editingId) {
      editCommittedRef.current = true;
      onCommitEdit('stay');
    }
    isPanningRef.current = true;
    setIsPanning(true);
    panStartRef.current = {
      mx: e.clientX,
      my: e.clientY,
      cx: cameraRef.current.x,
      cy: cameraRef.current.y,
    };
  };

  // Smooth zoom & trackpad pan on wheel
  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0028);
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        onCameraChange((prev) => {
          const nextZoom = Math.min(2.6, Math.max(0.25, prev.zoom * factor));
          const ratio = nextZoom / prev.zoom;
          return {
            zoom: nextZoom,
            x: mx - (mx - prev.x) * ratio,
            y: my - (my - prev.y) * ratio,
          };
        });
      } else {
        onCameraChange((prev) => ({
          ...prev,
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    },
    [onCameraChange, viewportRef],
  );

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [handleWheel, viewportRef]);

  // Global mousemove/mouseup/blur for panning and node drag-reparenting (listeners attach once per drag/pan)
  useEffect(() => {
    if (!isPanning && !isDragging) return;

    const handleMove = (e: MouseEvent) => {
      const panStart = panStartRef.current;
      if (isPanningRef.current && panStart) {
        const nextX = panStart.cx + (e.clientX - panStart.mx);
        const nextY = panStart.cy + (e.clientY - panStart.my);
        onCameraChange((prev) => ({
          ...prev,
          x: nextX,
          y: nextY,
        }));
        return;
      }

      const currentDrag = dragStateRef.current;
      if (currentDrag) {
        const dist = Math.hypot(e.clientX - currentDrag.startX, e.clientY - currentDrag.startY);
        const active = currentDrag.active || dist > 8;
        let dropTargetId: string | null = null;

        if (active && viewportRef.current) {
          const rect = viewportRef.current.getBoundingClientRect();
          const cam = cameraRef.current;
          const layout = layoutResultRef.current;
          const wx = (e.clientX - rect.left - cam.x) / cam.zoom;
          const wy = (e.clientY - rect.top - cam.y) / cam.zoom;
          const draggedPos = layout.nodeMap.get(currentDrag.nodeId);
          const draggedNode = draggedPos?.node;

          for (const candidate of layout.nodes) {
            if (candidate.id === currentDrag.nodeId) continue;
            if (candidate.realNodeId === currentDrag.realNodeId) continue;
            if (candidate.canonicalId === currentDrag.realNodeId) continue;
            if (
              draggedNode &&
              (isDescendant(draggedNode, candidate.realNodeId) ||
                isDescendant(draggedNode, candidate.canonicalId))
            ) {
              continue;
            }
            if (
              wx >= candidate.x - 10 &&
              wx <= candidate.x + candidate.w + 10 &&
              wy >= candidate.y - 10 &&
              wy <= candidate.y + candidate.h + 10
            ) {
              dropTargetId = candidate.id;
              break;
            }
          }
        }

        const vpRect = viewportRef.current?.getBoundingClientRect();
        const nextDrag: DragState = {
          ...currentDrag,
          curX: vpRect ? e.clientX - vpRect.left : e.clientX,
          curY: vpRect ? e.clientY - vpRect.top : e.clientY,
          active,
          dropTargetId,
        };
        dragStateRef.current = nextDrag;
        setDragState(nextDrag);
      }
    };

    const handleUp = () => {
      if (isPanningRef.current) {
        isPanningRef.current = false;
        panStartRef.current = null;
        setIsPanning(false);
      }
      const currentDrag = dragStateRef.current;
      if (currentDrag) {
        dragStateRef.current = null;
        setDragState(null);
        if (currentDrag.active && currentDrag.dropTargetId) {
          onReparentNodeRef.current(currentDrag.nodeId, currentDrag.dropTargetId);
        }
      }
    };

    const handleWindowBlur = () => {
      if (isPanningRef.current) {
        isPanningRef.current = false;
        panStartRef.current = null;
        setIsPanning(false);
      }
      if (dragStateRef.current) {
        dragStateRef.current = null;
        setDragState(null);
      }
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isPanning, isDragging, onCameraChange, viewportRef]);

  const matchSet = useMemo(() => new Set(findMatches), [findMatches]);

  const selectedLinkGroupId = layoutResult.nodeMap.get(selectedId)?.linkGroupId ?? null;
  const activeLinkGroupId = hoveredLinkGroupId ?? selectedLinkGroupId;

  const focusTrail = useMemo<MindNode[]>(() => {
    if (!focusNodeId) return [];
    return getPathToNode(map.root, focusNodeId);
  }, [map.root, focusNodeId]);

  const hasFocusPill = Boolean(focusNodeId && focusTrail.length > 0);

  const bgClass =
    map.settings.background === 'grid'
      ? 'bg-grid'
      : map.settings.background === 'plain'
        ? ''
        : 'bg-dots';

  const fontStack = getFontCssStack(map.settings.font);

  return (
    <div
      ref={viewportRef}
      id="mindmap-canvas"
      className={`canvas-viewport ${bgClass} ${isPanning ? 'panning' : ''}`}
      style={{
        backgroundPosition: `${camera.x}px ${camera.y}px`,
      }}
      onMouseDown={handleViewportMouseDown}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('.mind-node, .focus-pill, .find-pill')) return;
        e.preventDefault();
        onCanvasContextMenu(e);
      }}
    >
      {/* Focus Mode Breadcrumb Pill */}
      {hasFocusPill && (
        <div
          className="focus-pill floating-chrome"
          role="navigation"
          aria-label="Focus branch"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <Focus size={14} style={{ color: 'var(--accent-text)' }} />
          {focusTrail.map((crumb, i) => {
            const isLast = i === focusTrail.length - 1;
            return (
              <React.Fragment key={crumb.id}>
                {i > 0 && <span className="crumb-sep">›</span>}
                {isLast ? (
                  <span className="focus-crumb-current">{crumb.text || 'Branch'}</span>
                ) : (
                  <button
                    type="button"
                    className="focus-crumb-btn"
                    onClick={() => onFocusNode(i === 0 ? null : crumb.id)}
                  >
                    {crumb.text || 'Root'}
                  </button>
                )}
              </React.Fragment>
            );
          })}
          <button
            type="button"
            className="tree-mini-btn"
            title="Exit focus mode (Ctrl+.)"
            onClick={() => onFocusNode(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Find Bar Overlay */}
      {findOpen && (
        <div
          className={`find-pill floating-chrome ${hasFocusPill ? 'with-focus-pill' : ''}`}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <Search size={14} style={{ color: 'var(--text-muted)' }} />
          <input
            ref={findInputRef}
            className="find-input"
            placeholder="Find in map..."
            value={findQuery}
            onChange={(e) => onFindQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onCloseFind();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                onFindStep(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="find-count">
            {findQuery.trim()
              ? findMatches.length > 0
                ? `${findIndex + 1} / ${findMatches.length}`
                : '0 / 0'
              : ''}
          </span>
          <button
            type="button"
            className="tree-mini-btn"
            onClick={() => onFindStep(-1)}
            title="Previous match"
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="tree-mini-btn"
            onClick={() => onFindStep(1)}
            title="Next match"
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            className="tree-mini-btn"
            onClick={onCloseFind}
            title="Close find"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* World Container */}
      <div
        className="canvas-world"
        style={{
          transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
          fontFamily: fontStack,
        }}
      >
        {/* Connectors SVG Layer */}
        <svg className="canvas-edges-svg" width="1" height="1">
          {layoutResult.edges.map((edge) => (
            <path
              key={edge.id}
              d={edge.path}
              stroke={edge.color}
              strokeWidth={edge.strokeWidth}
              strokeDasharray={edge.isLinked ? '6 4' : undefined}
              className={`canvas-edge-path ${edge.isLinked ? 'linked' : ''}`}
            />
          ))}
        </svg>

        {/* Nodes Layer */}
        {layoutResult.nodes.map((n) => {
          const isSelected = n.id === selectedId;
          const isEditing = n.id === editingId;
          const isMatch = matchSet.has(n.id);
          const isFilled = n.depth <= 1 && n.resolvedShape !== 'text';
          const isDraggingThis = dragState?.active && dragState.nodeId === n.id;
          const isDropTarget = dragState?.active && dragState.dropTargetId === n.id;
          const isLinkHead = n.linkRole === 'alias' || n.linkRole === 'source';
          const isLinkPeerHighlight = Boolean(
            activeLinkGroupId &&
              isLinkHead &&
              n.linkGroupId === activeLinkGroupId &&
              !isSelected,
          );

          const borderRadius =
            n.resolvedShape === 'pill'
              ? 9999
              : n.resolvedShape === 'box'
                ? 3
                : n.depth === 0
                  ? 14
                  : 10;

          const nodeStyle: React.CSSProperties = {
            left: n.x,
            top: n.y,
            width: n.w,
            minHeight: n.h,
            borderRadius,
            fontSize: n.fontSize,
            fontWeight: n.fontWeight,
            ['--node-color' as string]: n.color,
            ...(isFilled
              ? {
                  backgroundColor: n.color,
                  color: getContrastTextColor(n.color),
                }
              : {}),
          };

          const depthClass =
            n.depth === 0 ? 'depth-0' : n.depth === 1 ? 'depth-1' : 'depth-deep';

          return (
            <div
              key={n.id}
              data-node-id={n.id}
              data-link-role={n.linkRole}
              className={[
                'mind-node',
                depthClass,
                n.resolvedShape === 'text' ? 'shape-text' : '',
                isSelected ? 'selected' : '',
                isMatch ? 'search-match' : '',
                isDraggingThis ? 'dragging' : '',
                isDropTarget ? 'drop-target' : '',
                isLinkHead ? 'is-linked' : '',
                n.linkRole === 'alias' ? 'is-link-alias' : '',
                n.linkRole === 'source' ? 'is-link-source' : '',
                n.linkRole === 'alias-descendant' ? 'is-linked-descendant' : '',
                isLinkPeerHighlight ? 'link-peer-highlight' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={nodeStyle}
              onMouseEnter={() => {
                if (n.linkGroupId) setHoveredLinkGroupId(n.linkGroupId);
              }}
              onMouseLeave={() => {
                if (n.linkGroupId && hoveredLinkGroupId === n.linkGroupId) {
                  setHoveredLinkGroupId(null);
                }
              }}
              onContextMenu={(e) => {
                if (isEditing) return;
                if ((e.target as HTMLElement).closest('.collapse-badge, .link-badge, .node-detail-icons')) return;
                e.preventDefault();
                e.stopPropagation();
                onNodeContextMenu(e, n);
              }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement).closest('.collapse-badge, .link-badge, .node-detail-icons')) return;
                if (isEditing) return;

                e.stopPropagation();
                if (editingId && editingId !== n.id) {
                  editCommittedRef.current = true;
                  onCommitEdit('stay');
                }
                onSelectNode(n.id);

                // Start potential drag-to-reparent for non-root nodes
                if (n.depth > 0) {
                  const initialDrag: DragState = {
                    nodeId: n.id,
                    realNodeId: n.realNodeId,
                    label: n.node.text || 'Idea',
                    color: n.color,
                    startX: e.clientX,
                    startY: e.clientY,
                    curX: e.clientX,
                    curY: e.clientY,
                    active: false,
                    dropTargetId: null,
                  };
                  dragStateRef.current = initialDrag;
                  setDragState(initialDrag);
                }
              }}
              onDoubleClick={(e) => {
                if (isEditing) return;
                if ((e.target as HTMLElement).closest('.collapse-badge, .link-badge, .node-detail-icons')) return;
                e.stopPropagation();
                onStartEdit(n.id);
              }}
            >
              {isEditing ? (
                <textarea
                  key={n.id}
                  ref={editorRef}
                  className="node-inline-editor"
                  rows={Math.max(1, editingDraft.split('\n').length)}
                  value={editingDraft}
                  placeholder="Type idea..."
                  onChange={(e) => onEditingDraftChange(e.target.value)}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                  }}
                  onBlur={() => {
                    if (editCommittedRef.current) return;
                    editCommittedRef.current = true;
                    onCommitEdit('stay');
                  }}
                  onKeyPress={(e) => {
                    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                    }
                  }}
                  onBeforeInput={(e) => {
                    const native = e.nativeEvent as InputEvent;
                    if (isComposingRef.current || native.isComposing) return;
                    if (
                      native.inputType === 'insertLineBreak' &&
                      !shiftHeldRef.current
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onKeyDown={(e) => {
                    const mod = e.metaKey || e.ctrlKey;
                    const lower = e.key.toLowerCase();
                    // Allow top-level save/export/palette/find shortcuts to bubble to App
                    if (mod && !e.altKey && (lower === 's' || lower === 'e' || lower === 'k' || lower === 'f')) {
                      return;
                    }

                    e.stopPropagation();
                    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    shiftHeldRef.current = e.shiftKey;
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      editCommittedRef.current = true;
                      onCommitEdit('tab-child');
                    } else if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      editCommittedRef.current = true;
                      onCommitEdit('enter-sibling');
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      editCommittedRef.current = true;
                      onCommitEdit('cancel');
                    }
                  }}
                  onKeyUp={(e) => {
                    shiftHeldRef.current = e.shiftKey;
                  }}
                />
              ) : (
                <div className={`node-content-row ${n.details.hasAny ? 'has-details' : ''}`}>
                  <div className="node-text-content">
                    {n.node.text.trim().length > 0 ? (
                      n.node.text
                    ) : (
                      <span style={{ opacity: 0.55 }}>New idea</span>
                    )}
                  </div>

                  {n.details.hasAny && (
                    <div
                      className={`node-detail-icons ${isFilled ? 'on-filled' : 'on-card'}`}
                      onMouseDown={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      {n.details.hasNote && (
                        <button
                          type="button"
                          className="node-detail-icon-btn"
                          data-detail-kind="note"
                          aria-label="Open Markdown note"
                          title={
                            n.details.noteSnippet
                              ? `Note: ${n.details.noteSnippet}`
                              : 'View Markdown note'
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenNodeDetails(n.id, 'note');
                          }}
                        >
                          <FileText size={12} />
                        </button>
                      )}

                      {n.details.linkCount > 0 && (
                        <button
                          type="button"
                          className="node-detail-icon-btn"
                          data-detail-kind="links"
                          aria-label="Open attached links"
                          title={
                            n.details.linkCount === 1 && n.node.links?.[0]
                              ? `Link: ${n.node.links[0].title || n.node.links[0].url}`
                              : `${n.details.linkCount} links attached`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenNodeDetails(n.id, 'links');
                          }}
                        >
                          <Globe size={12} />
                          {n.details.linkCount > 1 && (
                            <span className="node-detail-count">{n.details.linkCount}</span>
                          )}
                        </button>
                      )}

                      {n.details.attachmentCount > 0 && (
                        <button
                          type="button"
                          className="node-detail-icon-btn"
                          data-detail-kind="attachments"
                          aria-label="Open file attachments"
                          title={
                            n.details.attachmentCount === 1 && n.node.attachments?.[0]
                              ? `Attachment: ${n.node.attachments[0].name}`
                              : `${n.details.attachmentCount} files attached`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenNodeDetails(n.id, 'attachments');
                          }}
                        >
                          <Paperclip size={12} />
                          {n.details.attachmentCount > 1 && (
                            <span className="node-detail-count">{n.details.attachmentCount}</span>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Linked Node Indicator Badge (click to jump to linked peer) */}
              {isLinkHead && !isEditing && (
                <button
                  type="button"
                  className={`link-badge ${n.linkRole === 'alias' ? 'alias' : 'source'}`}
                  title={
                    n.linkRole === 'alias'
                      ? `Linked copy (${n.linkCount} synced) — click to jump to linked peer`
                      : `Linked source (${n.linkCount} synced) — click to jump to linked peer`
                  }
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToLinkedPeer(n.id);
                  }}
                >
                  <Link2 size={10.5} />
                  <span>{n.linkCount}</span>
                </button>
              )}

              {/* Collapse / Expand Toggle Badge */}
              {n.hasChildren && (
                <button
                  type="button"
                  className={`collapse-badge ${n.collapsed ? 'collapsed' : ''}`}
                  style={getCollapseBadgePosition(n, map.settings.layout)}
                  title={n.collapsed ? 'Expand branch (Space)' : 'Collapse branch (Space)'}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCollapse(n.id);
                  }}
                >
                  {n.collapsed ? n.hiddenCount : '−'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Floating Drag Ghost */}
      {dragState?.active && (
        <div
          className="drag-ghost"
          style={{
            left: dragState.curX,
            top: dragState.curY,
            background: dragState.color,
            color: getContrastTextColor(dragState.color),
          }}
        >
          {dragState.label}
        </div>
      )}
    </div>
  );
};
