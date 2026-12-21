import { useEffect, useEffectEvent } from 'react';
import { isTextInput } from '../state/dom';
import { findSpatialNeighbor } from '../state/layoutEngine';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { InlineEditing } from './useInlineEditing';
import type { MapEdits } from './useMapEdits';
import type { NodeActions } from './useNodeActions';
import type { Connections } from './useConnections';
import type { Find } from './useFind';
import type { MapView } from './useMapView';
import type { NodeClipboardActions } from './useNodeClipboard';
import type { Updates } from './useUpdates';
import type { PanelActions } from './usePanelActions';

/** Keyboard shortcuts for the whole window. */
export function useKeyboardShortcuts({
  session,
  panels,
  editing,
  edits,
  nodes,
  connections,
  find,
  view,
  clipboardActions,
  updates,
  panelActions,
}: {
  session: MapSession;
  panels: Panels;
  editing: InlineEditing;
  edits: MapEdits;
  nodes: NodeActions;
  connections: Connections;
  find: Find;
  view: MapView;
  clipboardActions: NodeClipboardActions;
  updates: Updates;
  panelActions: PanelActions;
}) {
  const {
    selectedId,
    editingId,
    editingRelationshipId,
    focusNodeId,
    selectedRelationshipIdRef,
    connectingFromIdRef,
    applySelectedRelationshipId,
    applySelectedId,
    applyFocusNodeId,
    activeMap,
  } = session;
  const {
    setSidebarOpen,
    detailsOpen,
    setDetailsOpen,
    setVaultModalOpen,
    paletteOpen,
    setPaletteOpen,
    setExportOpen,
    setShortcutsOpen,
    setUpdateModalOpen,
    contextMenu,
    setContextMenu,
    detailsDrawerRef,
    handleToggleOutline,
    anyModalOpen,
  } = panels;
  const {
    handleCommitEdit,
    handleCommitEditRelationship,
    handleStartEdit,
    handleStartEditRelationship,
  } = editing;
  const { handleUndo, handleRedo } = edits;
  const {
    handleAddChild,
    handleAddSibling,
    handleDeleteNode,
    handleDuplicateNode,
    handleToggleCollapse,
    handleToggleFocus,
    handleReorderNode,
    handleIndentNode,
    handleOutdentNode,
  } = nodes;
  const { handleCancelConnect, handleDeleteRelationship, handleToggleConnect } = connections;
  const { findOpen, closeFind } = find;
  const { effectiveRoot, layoutResult, fitToScreen, zoomIn, zoomOut, resetZoom } = view;
  const { handleClipboardShortcut } = clipboardActions;
  const { updateStatusRef } = updates;
  const {
    handleToggleDetails,
    handleToggleInspector,
    handleManualSave,
    handleOpenExport,
    handleOpenFind,
    handleOpenPalette,
  } = panelActions;

  const rootBoundary = effectiveRoot?.id ?? null;

  const closeModals = () => {
    setVaultModalOpen(false);
    setPaletteOpen(false);
    setExportOpen(false);
    setShortcutsOpen(false);
    // The app is about to restart, so keep the progress visible.
    if (updateStatusRef.current.state !== 'installing') setUpdateModalOpen(false);
  };

  /** Shortcuts that also work while a panel, a dialog, or a text field has focus. */
  const handleAppShortcut = (e: KeyboardEvent, typing: boolean): boolean => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return false;
    const key = e.key.toLowerCase();
    const hasMap = activeMap !== null;

    if (key === 'k') {
      if (paletteOpen) setPaletteOpen(false);
      else if (!anyModalOpen) handleOpenPalette();
      return true;
    }
    if (key === 's') {
      void handleManualSave();
      return true;
    }
    if (anyModalOpen) return false;

    if (key === 'o' && e.shiftKey) handleToggleOutline();
    else if (key === 'e' && hasMap) handleOpenExport();
    else if (key === 'f' && hasMap) handleOpenFind();
    else if (key === 'b' && !typing) setSidebarOpen((open) => !open);
    else if (key === 'i' && !typing) handleToggleInspector();
    else if (key === 'enter' && hasMap && !typing && editingId === null) handleToggleDetails();
    else return false;
    return true;
  };

  /** Escape closes or cancels one thing at a time, starting with the topmost. */
  const handleEscape = (): boolean => {
    if (contextMenu) setContextMenu(null);
    else if (anyModalOpen) closeModals();
    else if (connectingFromIdRef.current !== null) handleCancelConnect();
    else if (editingRelationshipId !== null) handleCommitEditRelationship('cancel');
    else if (editingId !== null) handleCommitEdit('cancel');
    else if (selectedRelationshipIdRef.current !== null) applySelectedRelationshipId(null);
    else if (findOpen) closeFind();
    else if (detailsOpen) {
      detailsDrawerRef.current?.flushPendingNote();
      setDetailsOpen(false);
    } else if (focusNodeId) applyFocusNodeId(null);
    else return false;
    return true;
  };

  /** Ctrl/Cmd shortcuts for the canvas, other than the clipboard ones. */
  const handleCanvasShortcut = (e: KeyboardEvent): boolean => {
    const key = e.key.toLowerCase();
    if (key === 'l' && e.shiftKey && !e.altKey) handleToggleConnect(selectedId);
    else if (key === '0') fitToScreen();
    else if (key === '1') resetZoom();
    else if (key === '=' || key === '+') zoomIn();
    else if (key === '-') zoomOut();
    else if (key === 'z' && !e.shiftKey) handleUndo();
    else if (key === 'z' || key === 'y') handleRedo();
    else if (key === '.') handleToggleFocus(selectedId);
    else if (key === 'd') handleDuplicateNode(selectedId);
    else return false;
    return true;
  };

  /** Keys for the selected connection. Typing starts a new label. */
  const handleConnectionKey = (e: KeyboardEvent, relId: string): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Delete' || e.key === 'Backspace') handleDeleteRelationship(relId);
    else if (e.key === 'F2') handleStartEditRelationship(relId);
    else if (mod || e.altKey) return false;
    else if (e.key === 'Enter') handleStartEditRelationship(relId);
    else if (e.key.length === 1 && e.key !== ' ') handleStartEditRelationship(relId, e.key);
    else return false;
    return true;
  };

  /** Alt with an arrow key moves the selected node within the tree. */
  const handleRestructureKey = (key: string): boolean => {
    if (key === 'ArrowUp') handleReorderNode(selectedId, -1);
    else if (key === 'ArrowDown') handleReorderNode(selectedId, 1);
    else if (key === 'ArrowRight') handleIndentNode(selectedId);
    else if (key === 'ArrowLeft') handleOutdentNode(selectedId);
    else return false;
    return true;
  };

  /** Keys for the selected node. Typing replaces its label. */
  const handleNodeKey = (e: KeyboardEvent): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    const plain = !mod && !e.altKey;
    switch (e.key) {
      case '?':
        setShortcutsOpen(true);
        return true;
      case 'Tab':
        handleAddChild(selectedId);
        return true;
      case 'F2':
        handleStartEdit(selectedId);
        return true;
      case ' ':
        handleToggleCollapse(selectedId);
        return true;
      case 'Delete':
      case 'Backspace':
        handleDeleteNode(selectedId);
        return true;
      case 'Home':
        if (rootBoundary) applySelectedId(rootBoundary);
        fitToScreen();
        return true;
      case 'Enter':
        if (!plain) return false;
        handleAddSibling(selectedId, e.shiftKey ? 'before' : 'after');
        return true;
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (e.altKey) return handleRestructureKey(e.key);
        if (mod || !layoutResult || !activeMap) return false;
        const { layout } = activeMap.settings;
        const nextId = findSpatialNeighbor(layoutResult, selectedId, e.key, layout);
        if (nextId) applySelectedId(nextId);
        return true;
      }
      default:
        if (!plain || e.key.length !== 1) return false;
        handleStartEdit(selectedId, e.key);
        return true;
    }
  };

  /** Returns true when the key was used, so that the browser's own action must not run. */
  const handleKey = (e: KeyboardEvent): boolean => {
    const typing = isTextInput(e.target);
    if (handleAppShortcut(e, typing)) return true;
    if (e.key === 'Escape') return handleEscape();

    const isEditing = editingId !== null || editingRelationshipId !== null;
    if (anyModalOpen || typing || isEditing || !activeMap || !layoutResult) return false;

    const mod = e.metaKey || e.ctrlKey;
    if (mod && handleCanvasShortcut(e)) return true;
    const relId = selectedRelationshipIdRef.current;
    if (relId && handleConnectionKey(e, relId)) return true;
    // The clipboard decides for itself, because paste relies on the browser's own event.
    if (mod && handleClipboardShortcut(e)) return false;
    return handleNodeKey(e);
  };

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    // Leave keys alone while an input method composes a character.
    if (e.isComposing || e.keyCode === 229) return;
    if (handleKey(e)) e.preventDefault();
  });

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyDown(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
