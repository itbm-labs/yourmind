import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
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
import {
  buildPreviewConnectionPath,
  computeRoutedRelationships,
  resolveRelationshipStyle,
  type Point2D,
  type RoutedRelationship,
} from '../state/relationshipLayout';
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
  selectedRelationshipId: string | null;
  editingId: string | null;
  editingDraft: string;
  editingSelectAll?: boolean;
  isNewEditingNode: boolean;
  editingRelationshipId: string | null;
  editingRelationshipDraft: string;
  editingRelationshipSelectAll?: boolean;
  connectingFromId: string | null;
  focusNodeId: string | null;
  findOpen: boolean;
  findQuery: string;
  findMatches: string[];
  findIndex: number;
  onSelectNode: (id: string) => void;
  onSelectRelationship: (id: string | null) => void;
  onStartEdit: (id: string, initialText?: string) => void;
  onEditingDraftChange: (text: string) => void;
  onCommitEdit: (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => void;
  onStartEditRelationship: (id: string, initialText?: string) => void;
  onEditingRelationshipDraftChange: (text: string) => void;
  onCommitEditRelationship: (action: 'stay' | 'cancel') => void;
  onStartConnect: (fromId: string) => void;
  onCreateRelationship: (fromId: string, toId: string) => void;
  onCancelConnect: () => void;
  onUpdateRelationshipCurve: (id: string, curveOffset: number) => void;
  onToggleCollapse: (id: string) => void;
  onReparentNode: (dragId: string, targetParentId: string) => void;
  onFocusNode: (id: string | null) => void;
  onFindQueryChange: (q: string) => void;
  onFindStep: (delta: 1 | -1) => void;
  onCloseFind: () => void;
  onNodeContextMenu: (e: React.MouseEvent, node: PositionedNode) => void;
  onRelationshipContextMenu: (e: React.MouseEvent, relId: string) => void;
  onCanvasContextMenu: (e: React.MouseEvent) => void;
  onJumpToLinkedPeer: (instanceId: string) => void;
  onJumpToNode: (nodeId: string) => void;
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

interface ConnectDragState {
  fromNodeId: string;
  fromRealNodeId: string;
  startClientX: number;
  startClientY: number;
  cursorWorld: Point2D;
  active: boolean;
  targetNodeId: string | null;
}

interface CurveDragState {
  relId: string;
  startClientX: number;
  startClientY: number;
  initialOffset: number;
  normal: Point2D;
  active: boolean;
  liveOffset: number;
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
  isDark,
  camera,
  onCameraChange,
  selectedId,
  selectedRelationshipId,
  editingId,
  editingDraft,
  editingSelectAll = false,
  editingRelationshipId,
  editingRelationshipDraft,
  editingRelationshipSelectAll = false,
  connectingFromId,
  focusNodeId,
  findOpen,
  findQuery,
  findMatches,
  findIndex,
  onSelectNode,
  onSelectRelationship,
  onStartEdit,
  onEditingDraftChange,
  onCommitEdit,
  onStartEditRelationship,
  onEditingRelationshipDraftChange,
  onCommitEditRelationship,
  onStartConnect,
  onCreateRelationship,
  onCancelConnect,
  onUpdateRelationshipCurve,
  onToggleCollapse,
  onReparentNode,
  onFocusNode,
  onFindQueryChange,
  onFindStep,
  onCloseFind,
  onNodeContextMenu,
  onRelationshipContextMenu,
  onCanvasContextMenu,
  onJumpToLinkedPeer,
  onJumpToNode,
  onOpenNodeDetails,
  viewportRef,
}) => {
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredLinkGroupId, setHoveredLinkGroupId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredRelId, setHoveredRelId] = useState<string | null>(null);
  const [hoveredChipRelId, setHoveredChipRelId] = useState<string | null>(null);
  const [connectPreview, setConnectPreview] = useState<{
    fromId: string;
    world: Point2D;
    hoverTargetId: string | null;
  } | null>(null);

  const isPanningRef = useRef(false);
  const panStartRef = useRef<{ mx: number; my: number; cx: number; cy: number } | null>(null);
  const chipHoverTimerRef = useRef<number | null>(null);
  const nodeHoverTimerRef = useRef<number | null>(null);

  // Drag-to-reparent state (mirrored in ref so global mouse listeners stay stable)
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const isDragging = dragState !== null;

  // Drag-from-handle-to-connect state
  const [connectDrag, setConnectDrag] = useState<ConnectDragState | null>(null);
  const connectDragRef = useRef<ConnectDragState | null>(null);
  const isConnectDragging = connectDrag !== null;

  // Drag-midpoint-to-bend-curve state
  const [curveDrag, setCurveDrag] = useState<CurveDragState | null>(null);
  const curveDragRef = useRef<CurveDragState | null>(null);
  const isCurveDragging = curveDrag !== null;

  // Refs for latest camera, layout, callbacks inside stable event listeners
  const cameraRef = useRef(camera);
  const layoutResultRef = useRef(layoutResult);
  const onReparentNodeRef = useRef(onReparentNode);
  const onCreateRelationshipRef = useRef(onCreateRelationship);
  const onStartConnectRef = useRef(onStartConnect);
  const onUpdateRelationshipCurveRef = useRef(onUpdateRelationshipCurve);
  const onStartEditRelationshipRef = useRef(onStartEditRelationship);

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const relEditorRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const shiftHeldRef = useRef(false);
  const isComposingRef = useRef(false);
  const editCommittedRef = useRef(false);
  const relEditCommittedRef = useRef(false);
  const editingSelectAllRef = useRef(editingSelectAll);
  const editingRelSelectAllRef = useRef(editingRelationshipSelectAll);

  useLayoutEffect(() => {
    cameraRef.current = camera;
    layoutResultRef.current = layoutResult;
    onReparentNodeRef.current = onReparentNode;
    onCreateRelationshipRef.current = onCreateRelationship;
    onStartConnectRef.current = onStartConnect;
    onUpdateRelationshipCurveRef.current = onUpdateRelationshipCurve;
    onStartEditRelationshipRef.current = onStartEditRelationship;
    editingSelectAllRef.current = editingSelectAll;
    editingRelSelectAllRef.current = editingRelationshipSelectAll;
  }, [
    camera,
    layoutResult,
    onReparentNode,
    onCreateRelationship,
    onStartConnect,
    onUpdateRelationshipCurve,
    onStartEditRelationship,
    editingSelectAll,
    editingRelationshipSelectAll,
  ]);

  useEffect(() => {
    return () => {
      if (chipHoverTimerRef.current) window.clearTimeout(chipHoverTimerRef.current);
      if (nodeHoverTimerRef.current) window.clearTimeout(nodeHoverTimerRef.current);
    };
  }, []);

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
    if (editingRelationshipId && relEditorRef.current) {
      relEditCommittedRef.current = false;
      isComposingRef.current = false;
      const el = relEditorRef.current;
      el.focus();
      if (editingRelSelectAllRef.current) {
        el.select();
      } else {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }
  }, [editingRelationshipId]);

  useEffect(() => {
    if (findOpen && findInputRef.current) {
      findInputRef.current.focus();
      findInputRef.current.select();
    }
  }, [findOpen]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): Point2D | null => {
      const vp = viewportRef.current;
      if (!vp) return null;
      const rect = vp.getBoundingClientRect();
      const cam = cameraRef.current;
      return {
        x: (clientX - rect.left - cam.x) / cam.zoom,
        y: (clientY - rect.top - cam.y) / cam.zoom,
      };
    },
    [viewportRef],
  );

  // Track mouse movement during click-to-connect mode so a live preview arrow follows the cursor
  useEffect(() => {
    if (!connectingFromId) return;
    const handleMove = (e: MouseEvent) => {
      const world = screenToWorld(e.clientX, e.clientY);
      if (!world) return;
      const layout = layoutResultRef.current;
      const sourceNode = layout.nodeMap.get(connectingFromId);
      let hitId: string | null = null;
      for (const candidate of layout.nodes) {
        if (candidate.id === connectingFromId) continue;
        if (sourceNode && candidate.realNodeId === sourceNode.realNodeId) continue;
        if (
          world.x >= candidate.x - 8 &&
          world.x <= candidate.x + candidate.w + 8 &&
          world.y >= candidate.y - 8 &&
          world.y <= candidate.y + candidate.h + 8
        ) {
          hitId = candidate.id;
          break;
        }
      }
      setConnectPreview({ fromId: connectingFromId, world, hoverTargetId: hitId });
    };
    window.addEventListener('mousemove', handleMove);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      setConnectPreview(null);
    };
  }, [connectingFromId, screenToWorld]);

  // Background pan handler
  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (
      (e.target as HTMLElement).closest(
        '.mind-node, .focus-pill, .find-pill, .connect-pill, .rel-hit-target, .rel-label-pill, .rel-label-input-wrap, .rel-curve-handle, .portal-chip, .node-connect-handle',
      )
    ) {
      return;
    }

    if (connectingFromId) {
      onCancelConnect();
      return;
    }

    if (editingId) {
      editCommittedRef.current = true;
      onCommitEdit('stay');
    }
    if (editingRelationshipId) {
      relEditCommittedRef.current = true;
      onCommitEditRelationship('stay');
    }
    if (selectedRelationshipId) {
      onSelectRelationship(null);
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

  // Global mousemove/mouseup/blur for panning, node drag-reparenting, connect-handle dragging, and curve bending
  useEffect(() => {
    if (!isPanning && !isDragging && !isConnectDragging && !isCurveDragging) return;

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

      const curConnect = connectDragRef.current;
      if (curConnect && viewportRef.current) {
        const dist = Math.hypot(
          e.clientX - curConnect.startClientX,
          e.clientY - curConnect.startClientY,
        );
        const active = curConnect.active || dist > 6;
        const rect = viewportRef.current.getBoundingClientRect();
        const cam = cameraRef.current;
        const wx = (e.clientX - rect.left - cam.x) / cam.zoom;
        const wy = (e.clientY - rect.top - cam.y) / cam.zoom;
        let targetNodeId: string | null = null;
        if (active) {
          const layout = layoutResultRef.current;
          for (const candidate of layout.nodes) {
            if (candidate.id === curConnect.fromNodeId) continue;
            if (candidate.realNodeId === curConnect.fromRealNodeId) continue;
            if (
              wx >= candidate.x - 10 &&
              wx <= candidate.x + candidate.w + 10 &&
              wy >= candidate.y - 10 &&
              wy <= candidate.y + candidate.h + 10
            ) {
              targetNodeId = candidate.id;
              break;
            }
          }
        }
        const nextConnect: ConnectDragState = {
          ...curConnect,
          active,
          cursorWorld: { x: wx, y: wy },
          targetNodeId,
        };
        connectDragRef.current = nextConnect;
        setConnectDrag(nextConnect);
        return;
      }

      const curCurve = curveDragRef.current;
      if (curCurve) {
        const dx = e.clientX - curCurve.startClientX;
        const dy = e.clientY - curCurve.startClientY;
        const dist = Math.hypot(dx, dy);
        const active = curCurve.active || dist > 5;
        const cam = cameraRef.current;
        const worldDx = dx / cam.zoom;
        const worldDy = dy / cam.zoom;
        const projected = worldDx * curCurve.normal.x + worldDy * curCurve.normal.y;
        const clamped = Math.round(
          Math.max(-600, Math.min(600, curCurve.initialOffset + projected)) * 10,
        ) / 10;
        const nextCurve: CurveDragState = {
          ...curCurve,
          active,
          liveOffset: active ? clamped : curCurve.initialOffset,
        };
        curveDragRef.current = nextCurve;
        setCurveDrag(nextCurve);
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

        const nextDrag: DragState = {
          ...currentDrag,
          curX: e.clientX,
          curY: e.clientY,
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

      const curConnect = connectDragRef.current;
      if (curConnect) {
        connectDragRef.current = null;
        setConnectDrag(null);
        if (curConnect.active) {
          if (curConnect.targetNodeId) {
            onCreateRelationshipRef.current(curConnect.fromNodeId, curConnect.targetNodeId);
          }
        } else {
          // Plain click on the connect port enters click-to-connect mode
          onStartConnectRef.current(curConnect.fromNodeId);
        }
      }

      const curCurve = curveDragRef.current;
      if (curCurve) {
        curveDragRef.current = null;
        setCurveDrag(null);
        if (curCurve.active) {
          onUpdateRelationshipCurveRef.current(curCurve.relId, curCurve.liveOffset);
        } else {
          // Clicking an already-selected relationship's label pill starts editing its label
          onStartEditRelationshipRef.current(curCurve.relId);
        }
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
      if (connectDragRef.current) {
        connectDragRef.current = null;
        setConnectDrag(null);
      }
      if (curveDragRef.current) {
        curveDragRef.current = null;
        setCurveDrag(null);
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
  }, [isPanning, isDragging, isConnectDragging, isCurveDragging, onCameraChange, viewportRef]);

  const matchSet = useMemo(() => new Set(findMatches), [findMatches]);

  const selectedLinkGroupId = layoutResult.nodeMap.get(selectedId)?.linkGroupId ?? null;
  const activeLinkGroupId = hoveredLinkGroupId ?? selectedLinkGroupId;

  const relationshipStyle = resolveRelationshipStyle(map.settings);

  // Merge live curve-drag offset into the relationship list during dragging so bending is 60fps smooth
  const effectiveRelationships = useMemo(() => {
    const base = map.relationships;
    if (!base || base.length === 0) return base;
    if (!curveDrag?.active) return base;
    return base.map((r) =>
      r.id === curveDrag.relId ? { ...r, curveOffset: curveDrag.liveOffset } : r,
    );
  }, [map.relationships, curveDrag]);

  const relationshipLayout = useMemo(
    () =>
      computeRoutedRelationships(
        effectiveRelationships,
        layoutResult,
        map.root,
        map.settings.layout,
        relationshipStyle,
      ),
    [effectiveRelationships, layoutResult, map.root, map.settings.layout, relationshipStyle],
  );

  // Determine which cross-links are illuminated (active) vs faint (idle)
  const focusNodeForLinks = selectedRelationshipId ? null : (hoveredNodeId ?? selectedId);

  const isRelActive = useCallback(
    (item: RoutedRelationship): boolean => {
      const id = item.rel.id;
      if (
        id === selectedRelationshipId ||
        id === editingRelationshipId ||
        id === hoveredRelId ||
        id === hoveredChipRelId
      ) {
        return true;
      }
      if (relationshipStyle === 'chips') {
        return false;
      }
      if (!focusNodeForLinks) return false;
      return item.fromNode.id === focusNodeForLinks || item.toNode.id === focusNodeForLinks;
    },
    [
      selectedRelationshipId,
      editingRelationshipId,
      hoveredRelId,
      hoveredChipRelId,
      relationshipStyle,
      focusNodeForLinks,
    ],
  );

  // Partner node IDs to gently halo when a relationship is focused/selected/hovered
  const activeRelPeerNodeIds = useMemo(() => {
    const peers = new Set<string>();
    for (const item of relationshipLayout.items) {
      if (!isRelActive(item)) continue;
      if (
        item.rel.id === selectedRelationshipId ||
        item.rel.id === editingRelationshipId ||
        item.rel.id === hoveredRelId ||
        item.rel.id === hoveredChipRelId
      ) {
        peers.add(item.fromNode.id);
        peers.add(item.toNode.id);
      } else if (focusNodeForLinks) {
        if (item.fromNode.id === focusNodeForLinks) peers.add(item.toNode.id);
        if (item.toNode.id === focusNodeForLinks) peers.add(item.fromNode.id);
      }
    }
    return peers;
  }, [
    relationshipLayout.items,
    isRelActive,
    selectedRelationshipId,
    editingRelationshipId,
    hoveredRelId,
    hoveredChipRelId,
    focusNodeForLinks,
  ]);

  const focusTrail = useMemo<MindNode[]>(() => {
    if (!focusNodeId) return [];
    return getPathToNode(map.root, focusNodeId);
  }, [map.root, focusNodeId]);

  const hasFocusPill = Boolean(focusNodeId && focusTrail.length > 0);
  const connectingSourceNode = connectingFromId
    ? layoutResult.nodeMap.get(connectingFromId) ?? null
    : null;
  const connectDragSourceNode = connectDrag?.active
    ? layoutResult.nodeMap.get(connectDrag.fromNodeId) ?? null
    : null;
  const activeConnectPreview =
    connectingFromId && connectPreview?.fromId === connectingFromId ? connectPreview : null;
  const activeConnectSource = connectDragSourceNode ?? connectingSourceNode;
  const activeConnectTargetId = connectDrag?.active
    ? connectDrag.targetNodeId
    : (activeConnectPreview?.hoverTargetId ?? null);
  const activeConnectTargetNode = activeConnectTargetId
    ? layoutResult.nodeMap.get(activeConnectTargetId) ?? null
    : null;
  const activeConnectCursor = connectDrag?.active
    ? connectDrag.cursorWorld
    : (activeConnectPreview?.world ?? null);

  const previewConnectPath = useMemo(() => {
    if (!activeConnectSource || !activeConnectCursor) return null;
    return buildPreviewConnectionPath(
      activeConnectSource,
      activeConnectCursor,
      activeConnectTargetNode,
    );
  }, [activeConnectSource, activeConnectCursor, activeConnectTargetNode]);

  const bgClass =
    map.settings.background === 'grid'
      ? 'bg-grid'
      : map.settings.background === 'plain'
        ? ''
        : 'bg-dots';

  const fontStack = getFontCssStack(map.settings.font);

  const scheduleClearNodeHover = (nodeId: string) => {
    if (nodeHoverTimerRef.current) window.clearTimeout(nodeHoverTimerRef.current);
    nodeHoverTimerRef.current = window.setTimeout(() => {
      setHoveredNodeId((prev) => (prev === nodeId ? null : prev));
    }, 140);
  };

  const scheduleClearChipHover = (relId: string) => {
    if (chipHoverTimerRef.current) window.clearTimeout(chipHoverTimerRef.current);
    chipHoverTimerRef.current = window.setTimeout(() => {
      setHoveredChipRelId((prev) => (prev === relId ? null : prev));
    }, 170);
  };

  const renderRelationshipSvgGroup = (item: RoutedRelationship, active: boolean) => {
    const id = item.rel.id;
    const isSel = id === selectedRelationshipId || id === editingRelationshipId;
    const gradId = `ym-rel-grad-${id}`;
    const showEndArrow = item.direction === 'forward' || item.direction === 'both';
    const showStartArrow = item.direction === 'backward' || item.direction === 'both';
    const markerEnd = showEndArrow ? `url(#ym-rel-arrow-end-${id})` : undefined;
    const markerStart = showStartArrow ? `url(#ym-rel-arrow-start-${id})` : undefined;
    const collapsedDash = item.fromCollapsed || item.toCollapsed;

    const isChipPeekOnly = relationshipStyle === 'chips' && !isSel;

    return (
      <g
        key={id}
        data-rel-id={id}
        className={`canvas-rel-group ${active ? 'active' : 'idle'} ${isSel ? 'selected' : ''}`}
      >
        {/* Wide transparent hit area for easy hover, click, double-click, and right-click */}
        {!isChipPeekOnly && (
          <path
            d={item.path}
            className="rel-hit-target"
            strokeWidth={16}
            onMouseEnter={() => {
              if (chipHoverTimerRef.current) window.clearTimeout(chipHoverTimerRef.current);
              setHoveredRelId(id);
            }}
            onMouseLeave={() => {
              setHoveredRelId((prev) => (prev === id ? null : prev));
            }}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              setHoveredNodeId(null);
              if (editingId) {
                editCommittedRef.current = true;
                onCommitEdit('stay');
              }
              if (editingRelationshipId && editingRelationshipId !== id) {
                relEditCommittedRef.current = true;
                onCommitEditRelationship('stay');
              }
              onSelectRelationship(id);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onStartEditRelationship(id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setHoveredNodeId(null);
              onSelectRelationship(id);
              onRelationshipContextMenu(e, id);
            }}
          />
        )}

        {/* Soft glow halo when active or selected */}
        {active && (
          <path
            d={item.path}
            className="canvas-rel-glow"
            stroke={`url(#${gradId})`}
            strokeWidth={isSel ? 8.5 : 5.5}
            opacity={isSel ? (isDark ? 0.34 : 0.24) : isDark ? 0.22 : 0.14}
          />
        )}

        {/* Primary stroke */}
        <path
          d={item.path}
          className={`canvas-rel-path ${active ? 'active' : 'idle'} ${isSel ? 'selected' : ''} ${
            active && !collapsedDash ? 'flow' : ''
          }`}
          stroke={`url(#${gradId})`}
          strokeWidth={isSel ? 2.6 : active ? 2.15 : 1.5}
          strokeDasharray={
            collapsedDash ? '3 4' : active ? '5 4' : '2.5 4.5'
          }
          markerEnd={markerEnd}
          markerStart={markerStart}
        />

        {/* Origin anchor dot on non-arrowhead endpoints when active */}
        {active && !showStartArrow && (
          <circle
            cx={item.start.x}
            cy={item.start.y}
            r={3.2}
            fill={item.fromColor}
            stroke="var(--canvas-bg)"
            strokeWidth={1.5}
            className="canvas-rel-dot"
          />
        )}
        {active && !showEndArrow && (
          <circle
            cx={item.end.x}
            cy={item.end.y}
            r={3.2}
            fill={item.toColor}
            stroke="var(--canvas-bg)"
            strokeWidth={1.5}
            className="canvas-rel-dot"
          />
        )}
      </g>
    );
  };

  const inactiveRelItems = useMemo(() => {
    if (relationshipStyle !== 'ghost' && relationshipStyle !== 'corridor') return [];
    return relationshipLayout.items.filter((item) => !isRelActive(item));
  }, [relationshipStyle, relationshipLayout.items, isRelActive]);

  const activeRelItems = useMemo(
    () => relationshipLayout.items.filter((item) => isRelActive(item)),
    [relationshipLayout.items, isRelActive],
  );

  const getPortalDockStyle = (n: PositionedNode): React.CSSProperties => {
    const layout = map.settings.layout;
    if (layout === 'org-down') {
      if (!n.hasChildren || n.collapsed) {
        return {
          left: n.cx,
          top: n.y + n.h + 7,
          transform: 'translateX(-50%)',
          justifyContent: 'center',
        };
      }
      return {
        left: n.cx,
        top: n.y - 7,
        transform: 'translate(-50%, -100%)',
        justifyContent: 'center',
      };
    }
    if (layout === 'org-up') {
      if (!n.hasChildren || n.collapsed) {
        return {
          left: n.cx,
          top: n.y - 7,
          transform: 'translate(-50%, -100%)',
          justifyContent: 'center',
        };
      }
      return {
        left: n.cx,
        top: n.y + n.h + 7,
        transform: 'translateX(-50%)',
        justifyContent: 'center',
      };
    }
    // Horizontal layouts: dock leaves cleanly on their outer side, non-leaves cleanly above
    if (!n.hasChildren || n.collapsed) {
      if (n.side === 'left' || layout === 'left-tree') {
        return {
          left: n.x - 8,
          top: n.cy,
          transform: 'translate(-100%, -50%)',
          justifyContent: 'flex-end',
        };
      }
      return {
        left: n.x + n.w + 8,
        top: n.cy,
        transform: 'translateY(-50%)',
        justifyContent: 'flex-start',
      };
    }
    return {
      left: n.cx,
      top: n.y - 7,
      transform: 'translate(-50%, -100%)',
      justifyContent: 'center',
    };
  };

  return (
    <div
      ref={viewportRef}
      id="mindmap-canvas"
      className={`canvas-viewport ${bgClass} ${isPanning ? 'panning' : ''} ${
        connectingFromId || connectDrag?.active ? 'connecting' : ''
      }`}
      style={{
        backgroundPosition: `${camera.x}px ${camera.y}px`,
      }}
      onMouseDown={handleViewportMouseDown}
      onContextMenu={(e) => {
        if (
          (e.target as HTMLElement).closest(
            '.mind-node, .focus-pill, .find-pill, .connect-pill, .rel-hit-target, .rel-label-pill, .rel-label-input-wrap, .portal-chip',
          )
        ) {
          return;
        }
        e.preventDefault();
        onCanvasContextMenu(e);
      }}
    >
      {/* Connect Mode Banner Pill */}
      {connectingSourceNode && (
        <div
          className={`connect-pill floating-chrome ${hasFocusPill ? 'with-focus-pill' : ''}`}
          role="status"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <ArrowUpRight size={14} style={{ color: 'var(--accent-text)' }} />
          <span>
            Connect <strong>“{connectingSourceNode.node.text || 'Idea'}”</strong> — click any node
          </span>
          <span className="connect-pill-hint">Esc to cancel</span>
          <button
            type="button"
            className="tree-mini-btn"
            title="Cancel connect mode (Esc)"
            onClick={onCancelConnect}
          >
            <X size={14} />
          </button>
        </div>
      )}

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
        {/* Shared SVG Defs (Gradients & Arrowhead Markers for Cross-Node Relationships) */}
        <svg className="canvas-edges-svg" width="1" height="1" aria-hidden="true">
          <defs>
            <marker
              id="ym-rel-preview-arrow"
              viewBox="0 0 10 10"
              refX="7.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill="var(--accent)" />
            </marker>
            {relationshipLayout.items.map((item) => {
              const id = item.rel.id;
              return (
                <React.Fragment key={id}>
                  <linearGradient
                    id={`ym-rel-grad-${id}`}
                    gradientUnits="userSpaceOnUse"
                    x1={item.start.x}
                    y1={item.start.y}
                    x2={item.end.x}
                    y2={item.end.y}
                  >
                    <stop offset="0%" stopColor={item.fromColor} />
                    <stop offset="100%" stopColor={item.toColor} />
                  </linearGradient>
                  <marker
                    id={`ym-rel-arrow-end-${id}`}
                    viewBox="0 0 10 10"
                    refX="7.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill={item.toColor} />
                  </marker>
                  <marker
                    id={`ym-rel-arrow-start-${id}`}
                    viewBox="0 0 10 10"
                    refX="7.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill={item.fromColor} />
                  </marker>
                </React.Fragment>
              );
            })}
          </defs>

          {/* Standard Tree Connectors */}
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

        {/* Inactive Cross-Links Layer (behind nodes for Ghost & Corridor modes) */}
        {inactiveRelItems.length > 0 && (
          <svg className="canvas-rel-svg rel-layer-bg" width="1" height="1">
            {inactiveRelItems.map((item) => renderRelationshipSvgGroup(item, false))}
          </svg>
        )}

        {/* Nodes Layer */}
        {layoutResult.nodes.map((n) => {
          const isSelected = n.id === selectedId && !selectedRelationshipId;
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
          const isRelPeerHighlight = activeRelPeerNodeIds.has(n.id) && !isSelected;
          const isConnectSource = activeConnectSource?.id === n.id;
          const isConnectTarget = activeConnectTargetId === n.id;
          const relCount = relationshipLayout.countsByNodeId.get(n.id) ?? 0;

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

          const connectHandleSide =
            n.side === 'left' || map.settings.layout === 'left-tree' ? 'left' : 'right';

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
                isRelPeerHighlight ? 'rel-peer-highlight' : '',
                isConnectSource ? 'connect-source' : '',
                isConnectTarget ? 'connect-target' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={nodeStyle}
              onMouseEnter={() => {
                if (nodeHoverTimerRef.current) window.clearTimeout(nodeHoverTimerRef.current);
                setHoveredNodeId(n.id);
                if (n.linkGroupId) setHoveredLinkGroupId(n.linkGroupId);
              }}
              onMouseLeave={() => {
                scheduleClearNodeHover(n.id);
                if (n.linkGroupId && hoveredLinkGroupId === n.linkGroupId) {
                  setHoveredLinkGroupId(null);
                }
              }}
              onContextMenu={(e) => {
                if (isEditing) return;
                if (
                  (e.target as HTMLElement).closest(
                    '.collapse-badge, .link-badge, .node-detail-icons, .node-connect-handle, .rel-spotlight-pip',
                  )
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                onNodeContextMenu(e, n);
              }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                if (
                  (e.target as HTMLElement).closest(
                    '.collapse-badge, .link-badge, .node-detail-icons, .node-connect-handle, .rel-spotlight-pip',
                  )
                ) {
                  return;
                }
                if (isEditing) return;

                e.stopPropagation();

                // Click-to-connect completion
                if (connectingFromId) {
                  if (
                    n.id === connectingFromId ||
                    (connectingSourceNode && n.realNodeId === connectingSourceNode.realNodeId)
                  ) {
                    onCancelConnect();
                  } else {
                    onCreateRelationship(connectingFromId, n.id);
                  }
                  return;
                }

                if (editingId && editingId !== n.id) {
                  editCommittedRef.current = true;
                  onCommitEdit('stay');
                }
                if (editingRelationshipId) {
                  relEditCommittedRef.current = true;
                  onCommitEditRelationship('stay');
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
                if (isEditing || connectingFromId) return;
                if (
                  (e.target as HTMLElement).closest(
                    '.collapse-badge, .link-badge, .node-detail-icons, .node-connect-handle, .rel-spotlight-pip',
                  )
                ) {
                  return;
                }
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

              {/* Spotlight Mode Relationship Pip */}
              {relationshipStyle === 'spotlight' && relCount > 0 && !isEditing && (
                <button
                  type="button"
                  className={`rel-spotlight-pip ${isLinkHead ? 'shift-left' : ''} ${
                    isSelected || isRelPeerHighlight || hoveredNodeId === n.id ? 'active' : ''
                  }`}
                  title={`${relCount} ${relCount === 1 ? 'connection' : 'connections'} — hover or click to reveal`}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectNode(n.id);
                  }}
                >
                  <span>↗{relCount > 1 ? relCount : ''}</span>
                </button>
              )}

              {/* Subtle Connect Handle on Selected Node (drag or click to link to another node) */}
              {isSelected && !isEditing && !connectingFromId && !connectDrag?.active && (
                <button
                  type="button"
                  className={`node-connect-handle ${connectHandleSide}`}
                  aria-label="Connect to another node"
                  title="Drag to connect to another node (or click to pick target)"
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    const world = screenToWorld(e.clientX, e.clientY) ?? { x: n.cx, y: n.cy };
                    const initial: ConnectDragState = {
                      fromNodeId: n.id,
                      fromRealNodeId: n.realNodeId,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      cursorWorld: world,
                      active: false,
                      targetNodeId: null,
                    };
                    connectDragRef.current = initial;
                    setConnectDrag(initial);
                  }}
                >
                  <ArrowUpRight size={11} />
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

        {/* Active Cross-Links & Live Preview SVG Layer (above nodes for crystal clarity) */}
        {(activeRelItems.length > 0 || previewConnectPath) && (
          <svg className="canvas-rel-svg rel-layer-fg" width="1" height="1">
            {activeRelItems.map((item) => renderRelationshipSvgGroup(item, true))}
            {previewConnectPath && (
              <path
                d={previewConnectPath}
                className="rel-preview-path"
                markerEnd="url(#ym-rel-preview-arrow)"
              />
            )}
          </svg>
        )}

        {/* Portal Chips Layer (only in Portal Chips mode) */}
        {relationshipStyle === 'chips' && relationshipLayout.chipsByNodeId.size > 0 && (
          <div className="canvas-portal-chips-layer">
            {Array.from(relationshipLayout.chipsByNodeId.entries()).map(([nodeId, chips]) => {
              const host = layoutResult.nodeMap.get(nodeId);
              if (!host) return null;
              const isNodeFocused =
                host.id === selectedId ||
                host.id === hoveredNodeId ||
                chips.some(
                  (c) =>
                    c.rel.id === selectedRelationshipId ||
                    c.rel.id === editingRelationshipId ||
                    c.rel.id === hoveredChipRelId ||
                    c.rel.id === hoveredRelId,
                );
              const visibleChips = isNodeFocused ? chips : chips.slice(0, 2);
              const hiddenExtra = chips.length - visibleChips.length;

              return (
                <div
                  key={nodeId}
                  className={`portal-chip-dock ${isNodeFocused ? 'focused' : ''}`}
                  style={getPortalDockStyle(host)}
                >
                  {visibleChips.map((chip) => {
                    const isChipActive =
                      chip.rel.id === selectedRelationshipId ||
                      chip.rel.id === hoveredChipRelId ||
                      chip.rel.id === hoveredRelId;
                    const tooltip = chip.rel.label
                      ? `${chip.rel.label} (${chip.arrowGlyph} ${chip.partnerLabel}) — click to jump, right-click to edit`
                      : `${chip.arrowGlyph} ${chip.partnerLabel} — click to jump, right-click to edit`;
                    return (
                      <button
                        key={`${nodeId}-${chip.rel.id}`}
                        type="button"
                        className={`portal-chip ${isChipActive ? 'active' : ''}`}
                        style={{ ['--chip-color' as string]: chip.partnerColor }}
                        title={tooltip}
                        onMouseEnter={() => {
                          if (chipHoverTimerRef.current) window.clearTimeout(chipHoverTimerRef.current);
                          setHoveredChipRelId(chip.rel.id);
                        }}
                        onMouseLeave={() => {
                          scheduleClearChipHover(chip.rel.id);
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setHoveredChipRelId(null);
                          onJumpToNode(chip.partnerId);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectRelationship(chip.rel.id);
                          onRelationshipContextMenu(e, chip.rel.id);
                        }}
                      >
                        <span className="portal-chip-glyph">{chip.arrowGlyph}</span>
                        <span className="portal-chip-label">{chip.partnerLabel}</span>
                      </button>
                    );
                  })}
                  {hiddenExtra > 0 && (
                    <span className="portal-chip-more" title={`${hiddenExtra} more connections`}>
                      +{hiddenExtra}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Active Cross-Link Labels & Inline Label Editor Layer */}
        {activeRelItems.length > 0 && (
          <div className="canvas-rel-labels-layer">
            {activeRelItems.map((item) => {
              const id = item.rel.id;
              const isSel = id === selectedRelationshipId;
              const isEditingThis = id === editingRelationshipId;
              const collapsedHint = item.toCollapsed
                ? `→ ${item.toOriginalLabel}`
                : item.fromCollapsed
                  ? `${item.fromOriginalLabel} →`
                  : '';
              const displayLabel = item.rel.label || collapsedHint;

              if (isEditingThis) {
                return (
                  <div
                    key={id}
                    className="rel-label-input-wrap"
                    style={{
                      left: item.labelPos.x,
                      top: item.labelPos.y,
                      ['--rel-color' as string]: item.toColor,
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <input
                      ref={relEditorRef}
                      type="text"
                      className="rel-label-input"
                      value={editingRelationshipDraft}
                      placeholder="Add label…"
                      maxLength={160}
                      onChange={(e) => onEditingRelationshipDraftChange(e.target.value)}
                      onCompositionStart={() => {
                        isComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        isComposingRef.current = false;
                      }}
                      onBlur={() => {
                        if (relEditCommittedRef.current) return;
                        relEditCommittedRef.current = true;
                        onCommitEditRelationship('stay');
                      }}
                      onKeyDown={(e) => {
                        const mod = e.metaKey || e.ctrlKey;
                        const lower = e.key.toLowerCase();
                        if (mod && !e.altKey && (lower === 's' || lower === 'e' || lower === 'k' || lower === 'f')) {
                          return;
                        }
                        e.stopPropagation();
                        if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                          return;
                        }
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          relEditCommittedRef.current = true;
                          onCommitEditRelationship('stay');
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          relEditCommittedRef.current = true;
                          onCommitEditRelationship('cancel');
                        }
                      }}
                    />
                  </div>
                );
              }

              // Render pill when link has a label/collapsed hint OR when selected (clickable & draggable handle)
              if (!displayLabel && !isSel) {
                return null;
              }

              const isChipPeekOnly = relationshipStyle === 'chips' && !isSel;

              return (
                <button
                  key={id}
                  type="button"
                  data-rel-label-id={id}
                  className={`rel-label-pill ${isSel ? 'selected' : ''} ${
                    !displayLabel ? 'empty-hint' : ''
                  } ${!item.rel.label && collapsedHint ? 'collapsed-hint' : ''} ${
                    isChipPeekOnly ? 'chip-peek' : ''
                  }`}
                  style={{
                    left: item.labelPos.x,
                    top: item.labelPos.y,
                    ['--rel-color' as string]: item.toColor,
                  }}
                  title={
                    isSel
                      ? 'Start typing to edit label · Drag to adjust curve · Del to remove'
                      : 'Click to select connection · Double-click to edit label'
                  }
                  onMouseEnter={() => {
                    if (isChipPeekOnly) return;
                    if (chipHoverTimerRef.current) window.clearTimeout(chipHoverTimerRef.current);
                    setHoveredRelId(id);
                  }}
                  onMouseLeave={() => {
                    if (isChipPeekOnly) return;
                    setHoveredRelId((prev) => (prev === id ? null : prev));
                  }}
                  onMouseDown={(e) => {
                    if (isChipPeekOnly || e.button !== 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setHoveredNodeId(null);
                    if (editingId) {
                      editCommittedRef.current = true;
                      onCommitEdit('stay');
                    }
                    if (!isSel) {
                      onSelectRelationship(id);
                      return;
                    }
                    // On an already-selected relationship, dragging bends the curve; plain click edits label
                    const initial: CurveDragState = {
                      relId: id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      initialOffset: item.rel.curveOffset ?? 0,
                      normal: item.normal,
                      active: false,
                      liveOffset: item.rel.curveOffset ?? 0,
                    };
                    curveDragRef.current = initial;
                    setCurveDrag(initial);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onStartEditRelationship(id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectRelationship(id);
                    onRelationshipContextMenu(e, id);
                  }}
                >
                  {displayLabel || 'Type to label…'}
                </button>
              );
            })}
          </div>
        )}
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
