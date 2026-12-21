import { useCallback } from 'react';
import type { NodeDetailSection } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';
import type { InlineEditing } from './useInlineEditing';
import type { NodeActions } from './useNodeActions';
import type { Find } from './useFind';

/** Opens panels and dialogs. Each action first commits any open edit. */
export function usePanelActions({
  toasts,
  session,
  panels,
  saves,
  editing,
  nodes,
  find,
}: {
  toasts: Toasts;
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
  editing: InlineEditing;
  nodes: NodeActions;
  find: Find;
}) {
  const { showToast } = toasts;
  const { historyRef, isReadOnlyRef } = session;
  const {
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    setDetailsFocusRequest,
    setExportOpen,
    setShortcutsOpen,
    setContextMenu,
    detailsDrawerRef,
    detailsFocusSeqRef,
  } = panels;
  const { flushSave } = saves;
  const { commitActiveEditSync } = editing;
  const { selectAndRevealNode } = nodes;
  const { openFind } = find;

  /** Call this before something opens over the canvas. */
  const prepareToOpen = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
  }, [commitActiveEditSync, setContextMenu]);

  const handleOpenNodeDetails = useCallback(
    (instanceId: string, section?: NodeDetailSection) => {
      prepareToOpen();
      selectAndRevealNode(instanceId);
      setInspectorOpen(false);
      setDetailsOpen(true);
      if (section) {
        setDetailsFocusRequest({ section, seq: ++detailsFocusSeqRef.current });
      }
    },
    [
      detailsFocusSeqRef,
      prepareToOpen,
      selectAndRevealNode,
      setDetailsFocusRequest,
      setDetailsOpen,
      setInspectorOpen,
    ],
  );

  const handleToggleDetails = useCallback(() => {
    prepareToOpen();
    if (!detailsOpen) setInspectorOpen(false);
    setDetailsOpen(!detailsOpen);
  }, [detailsOpen, prepareToOpen, setDetailsOpen, setInspectorOpen]);

  const handleToggleInspector = useCallback(() => {
    if (isReadOnlyRef.current) return;
    detailsDrawerRef.current?.flushPendingNote();
    setContextMenu(null);
    if (!inspectorOpen) setDetailsOpen(false);
    setInspectorOpen(!inspectorOpen);
  }, [
    detailsDrawerRef,
    inspectorOpen,
    isReadOnlyRef,
    setContextMenu,
    setDetailsOpen,
    setInspectorOpen,
  ]);

  const handleOpenExport = useCallback(() => {
    prepareToOpen();
    if (historyRef.current) setExportOpen(true);
  }, [historyRef, prepareToOpen, setExportOpen]);
  const handleOpenFind = useCallback(() => {
    prepareToOpen();
    if (historyRef.current) openFind();
  }, [historyRef, openFind, prepareToOpen]);
  const handleOpenShortcuts = useCallback(() => {
    prepareToOpen();
    setShortcutsOpen(true);
  }, [prepareToOpen, setShortcutsOpen]);

  const handleManualSave = useCallback(async () => {
    commitActiveEditSync();
    if (!historyRef.current?.present || isReadOnlyRef.current) return;
    const ok = await flushSave();
    if (ok) {
      showToast('Saved to vault');
    }
  }, [commitActiveEditSync, flushSave, historyRef, isReadOnlyRef, showToast]);

  return {
    prepareToOpen,
    handleOpenNodeDetails,
    handleToggleDetails,
    handleToggleInspector,
    handleManualSave,
    handleOpenExport,
    handleOpenFind,
    handleOpenShortcuts,
  };
}

export type PanelActions = ReturnType<typeof usePanelActions>;
