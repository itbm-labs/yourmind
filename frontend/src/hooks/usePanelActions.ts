import { useCallback } from 'react';
import { backend } from '../api/backend';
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
  const { showToast, showError } = toasts;
  const { historyRef } = session;
  const {
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    setDetailsFocusRequest,
    setVaultModalOpen,
    setPaletteOpen,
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
    detailsDrawerRef.current?.flushPendingNote();
    setContextMenu(null);
    if (!inspectorOpen) setDetailsOpen(false);
    setInspectorOpen(!inspectorOpen);
  }, [detailsDrawerRef, inspectorOpen, setContextMenu, setDetailsOpen, setInspectorOpen]);

  const handleOpenExport = useCallback(() => {
    prepareToOpen();
    if (historyRef.current) setExportOpen(true);
  }, [historyRef, prepareToOpen, setExportOpen]);
  const handleOpenFind = useCallback(() => {
    prepareToOpen();
    if (historyRef.current) openFind();
  }, [historyRef, openFind, prepareToOpen]);
  const handleOpenPalette = useCallback(() => {
    prepareToOpen();
    setPaletteOpen(true);
  }, [prepareToOpen, setPaletteOpen]);
  const handleOpenShortcuts = useCallback(() => {
    prepareToOpen();
    setShortcutsOpen(true);
  }, [prepareToOpen, setShortcutsOpen]);
  const handleOpenAcknowledgements = useCallback(async () => {
    prepareToOpen();
    try {
      await backend.openAcknowledgements();
    } catch (err) {
      showError(err, 'Unable to open the acknowledgements');
    }
  }, [prepareToOpen, showError]);
  const handleOpenVaultModal = useCallback(() => {
    prepareToOpen();
    setVaultModalOpen(true);
  }, [prepareToOpen, setVaultModalOpen]);

  const handleManualSave = useCallback(async () => {
    commitActiveEditSync();
    if (!historyRef.current?.present) return;
    const ok = await flushSave();
    if (ok) {
      showToast('Saved to vault');
    }
  }, [commitActiveEditSync, flushSave, historyRef, showToast]);

  return {
    handleOpenNodeDetails,
    handleToggleDetails,
    handleToggleInspector,
    handleManualSave,
    handleOpenAcknowledgements,
    handleOpenExport,
    handleOpenFind,
    handleOpenPalette,
    handleOpenShortcuts,
    handleOpenVaultModal,
  };
}

export type PanelActions = ReturnType<typeof usePanelActions>;
