import { useCallback, useState } from 'react';
import { createHistory } from '../state/history';
import type { MindMap, VersionCheck } from '../types/mindmap';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';
import type { Find } from './useFind';

/** Opens and closes the map in the editor, and guards maps from newer versions of YourMind. */
export function useMapDocument({
  session,
  panels,
  saves,
  find,
}: {
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
  find: Find;
}) {
  const {
    compatibility,
    isReadOnly,
    latestVaultIdRef,
    applyHistory,
    applyActiveMapPath,
    applyCompatibility,
    applySelectedRelationshipId,
    applyConnectingFromId,
    applySelectedId,
    applyFocusNodeId,
    clearEditingState,
  } = session;
  const { setDetailsOpen, setContextMenu } = panels;
  const { resetSaveState } = saves;
  const { closeFind } = find;

  /** Increases each time that a map opens, also when the same file opens again. */
  const [openCount, setOpenCount] = useState(0);
  const [previewAccepted, setPreviewAccepted] = useState(false);

  /** Selects `rootId` and clears everything that belonged to the previous map. */
  const resetInteraction = useCallback(
    (rootId: string) => {
      applySelectedId(rootId);
      applySelectedRelationshipId(null);
      applyConnectingFromId(null);
      clearEditingState();
      applyFocusNodeId(null);
      setContextMenu(null);
      closeFind();
      setPreviewAccepted(false);
    },
    [
      applyConnectingFromId,
      applyFocusNodeId,
      applySelectedId,
      applySelectedRelationshipId,
      clearEditingState,
      closeFind,
      setContextMenu,
    ],
  );

  const openDocument = useCallback(
    (vaultId: string, mapPath: string, map: MindMap, check: VersionCheck | null) => {
      latestVaultIdRef.current = vaultId;
      applyActiveMapPath(mapPath);
      applyCompatibility(check);
      applyHistory(createHistory(map));
      resetInteraction(map.root.id);
      resetSaveState(vaultId, mapPath);
      setOpenCount((count) => count + 1);
    },
    [
      applyActiveMapPath,
      applyCompatibility,
      applyHistory,
      latestVaultIdRef,
      resetInteraction,
      resetSaveState,
    ],
  );

  const closeDocument = useCallback(() => {
    applyActiveMapPath(null);
    applyCompatibility(null);
    applyHistory(null);
    resetInteraction('root');
    setDetailsOpen(false);
    resetSaveState('', null);
  }, [
    applyActiveMapPath,
    applyCompatibility,
    applyHistory,
    resetInteraction,
    resetSaveState,
    setDetailsOpen,
  ]);

  // This version can show a map with a schema that it knows, but not one with a newer schema.
  const canPreview = compatibility?.status === 'newer-app-version';
  const isPreview = canPreview && previewAccepted;

  return {
    openDocument,
    closeDocument,
    openCount,
    canPreview,
    isPreview,
    showVersionGuard: isReadOnly && !isPreview,
    acceptPreview: () => setPreviewAccepted(true),
  };
}

export type MapDocument = ReturnType<typeof useMapDocument>;
