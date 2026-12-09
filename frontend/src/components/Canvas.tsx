import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Focus, Search, X } from 'lucide-react';
import type { MindMap, MindNode } from '../types/mindmap';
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
  viewportRef: React.RefObject<HTMLDivElement | null>;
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
  viewportRef,
}) => {
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ mx: number; my: number; cx: number; cy: number } | null>(null);

  // Drag-to-reparent state
  const [dragState, setDragState] = useState<{
    nodeId: string;
    label: string;
    color: string;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    active: boolean;
    dropTargetId: string | null;
  } | null>(null);

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const shiftHeldRef = useRef(false);

  // Focus & auto-select text whenever entering inline edit mode
  useEffect(() => {
    if (editingId && editorRef.current) {
      const el = editorRef.current;
      el.focus();
      // Place cursor at end when typing a fresh character, or select existing text on F2/double-click
      const len = el.value.length;
      el.setSelectionRange(len, len);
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
    if ((e.target as HTMLElement).closest('.mind-node')) return;

    if (editingId) {
      onCommitEdit('stay');
    }
    setIsPanning(true);
    panStartRef.current = {
      mx: e.clientX,
      my: e.clientY,
      cx: camera.x,
      cy: camera.y,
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

  // Global mousemove/mouseup for panning and node drag-reparenting
  useEffect(() => {
    if (!isPanning && !dragState) return;

    const handleMove = (e: MouseEvent) => {
      if (isPanning && panStartRef.current) {
        const dx = e.clientX - panStartRef.current.mx;
        const dy = e.clientY - panStartRef.current.my;
        onCameraChange((prev) => ({
          ...prev,
          x: panStartRef.current!.cx + dx,
          y: panStartRef.current!.cy + dy,
        }));
      } else if (dragState) {
        const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
        const active = dragState.active || dist > 8;
        let dropTargetId: string | null = null;

        if (active && viewportRef.current) {
          const rect = viewportRef.current.getBoundingClientRect();
          const wx = (e.clientX - rect.left - camera.x) / camera.zoom;
          const wy = (e.clientY - rect.top - camera.y) / camera.zoom;
          const draggedNode = layoutResult.nodeMap.get(dragState.nodeId)?.node;

          for (const candidate of layoutResult.nodes) {
            if (candidate.id === dragState.nodeId) continue;
            if (draggedNode && isDescendant(draggedNode, candidate.id)) continue;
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

        setDragState((prev) =>
          prev
            ? {
                ...prev,
                curX: e.clientX,
                curY: e.clientY,
                active,
                dropTargetId,
              }
            : null,
        );
      }
    };

    const handleUp = () => {
      if (isPanning) {
        setIsPanning(false);
        panStartRef.current = null;
      }
      if (dragState) {
        if (dragState.active && dragState.dropTargetId) {
          onReparentNode(dragState.nodeId, dragState.dropTargetId);
        }
        setDragState(null);
      }
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isPanning, dragState, camera, layoutResult, onCameraChange, onReparentNode, viewportRef]);

  const matchSet = useMemo(() => new Set(findMatches), [findMatches]);

  const focusTrail = useMemo<MindNode[]>(() => {
    if (!focusNodeId) return [];
    return getPathToNode(map.root, focusNodeId);
  }, [map.root, focusNodeId]);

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
    >
      {/* Focus Mode Breadcrumb Pill */}
      {focusNodeId && focusTrail.length > 0 && (
        <div className="focus-pill floating-chrome" role="navigation" aria-label="Focus branch">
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
        <div className="find-pill floating-chrome">
          <Search size={14} style={{ color: 'var(--text-muted)' }} />
          <input
            ref={findInputRef}
            className="find-input"
            placeholder="Find in map..."
            value={findQuery}
            onChange={(e) => onFindQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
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
          <button className="tree-mini-btn" onClick={() => onFindStep(-1)} title="Previous match">
            <ChevronUp size={14} />
          </button>
          <button className="tree-mini-btn" onClick={() => onFindStep(1)} title="Next match">
            <ChevronDown size={14} />
          </button>
          <button className="tree-mini-btn" onClick={onCloseFind} title="Close find">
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
              className="canvas-edge-path"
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
              className={[
                'mind-node',
                depthClass,
                n.resolvedShape === 'text' ? 'shape-text' : '',
                isSelected ? 'selected' : '',
                isMatch ? 'search-match' : '',
                isDraggingThis ? 'dragging' : '',
                isDropTarget ? 'drop-target' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={nodeStyle}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement).closest('.collapse-badge')) return;
                if (isEditing) return;

                e.stopPropagation();
                if (editingId && editingId !== n.id) {
                  onCommitEdit('stay');
                }
                onSelectNode(n.id);

                // Start potential drag-to-reparent for non-root nodes
                if (n.depth > 0) {
                  setDragState({
                    nodeId: n.id,
                    label: n.node.text || 'Idea',
                    color: n.color,
                    startX: e.clientX,
                    startY: e.clientY,
                    curX: e.clientX,
                    curY: e.clientY,
                    active: false,
                    dropTargetId: null,
                  });
                }
              }}
              onDoubleClick={(e) => {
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
                  onKeyPress={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                    }
                  }}
                  onBeforeInput={(e) => {
                    const native = e.nativeEvent as InputEvent;
                    if (
                      native.inputType === 'insertLineBreak' &&
                      !shiftHeldRef.current
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    shiftHeldRef.current = e.shiftKey;
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      onCommitEdit('tab-child');
                    } else if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      onCommitEdit('enter-sibling');
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onCommitEdit('cancel');
                    }
                  }}
                  onKeyUp={(e) => {
                    shiftHeldRef.current = e.shiftKey;
                  }}
                />
              ) : (
                <div className="node-text-content">
                  {n.node.text.trim().length > 0 ? (
                    n.node.text
                  ) : (
                    <span style={{ opacity: 0.55 }}>New idea</span>
                  )}
                </div>
              )}

              {/* Collapse / Expand Toggle Badge */}
              {n.hasChildren && (
                <button
                  type="button"
                  className={`collapse-badge ${n.node.collapsed ? 'collapsed' : ''}`}
                  style={getCollapseBadgePosition(n, map.settings.layout)}
                  title={n.node.collapsed ? 'Expand branch (Space)' : 'Collapse branch (Space)'}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCollapse(n.id);
                  }}
                >
                  {n.node.collapsed ? n.hiddenCount : '−'}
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
