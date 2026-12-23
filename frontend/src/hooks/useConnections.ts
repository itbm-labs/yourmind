import { useCallback } from 'react';
import {
  addRelationship,
  deleteRelationship,
  reverseRelationship,
  updateRelationship,
} from '../state/treeOps';
import type { NodeRelationship } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';
import type { InlineEditing } from './useInlineEditing';
import type { MapEdits } from './useMapEdits';

/** Actions on the connections between nodes. */
export function useConnections({
  toasts,
  session,
  panels,
  saves,
  editing,
  edits,
}: {
  toasts: Toasts;
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
  editing: InlineEditing;
  edits: MapEdits;
}) {
  const { showToast } = toasts;
  const {
    historyRef,
    isReadOnlyRef,
    selectedRelationshipIdRef,
    connectingFromIdRef,
    applySelectedRelationshipId,
    applyConnectingFromId,
    clearEditingRelationshipState,
  } = session;
  const { setContextMenu } = panels;
  const { commitDocument } = saves;
  const { commitActiveEditSync } = editing;
  const { commitRelationshipMutation } = edits;

  const handleStartConnect = useCallback(
    (fromId: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      setContextMenu(null);
      applySelectedRelationshipId(null);
      applyConnectingFromId(fromId);
    },
    [
      applyConnectingFromId,
      applySelectedRelationshipId,
      commitActiveEditSync,
      isReadOnlyRef,
      setContextMenu,
    ],
  );

  const handleCancelConnect = useCallback(() => {
    applyConnectingFromId(null);
  }, [applyConnectingFromId]);

  const handleToggleConnect = useCallback(
    (fromId: string) => {
      if (connectingFromIdRef.current) handleCancelConnect();
      else handleStartConnect(fromId);
    },
    [connectingFromIdRef, handleCancelConnect, handleStartConnect],
  );

  const handleCreateRelationship = useCallback(
    (fromId: string, toId: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      applyConnectingFromId(null);
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const doc = prevHist.present;
      const res = addRelationship(doc.relationships, doc.root, fromId, toId);
      if (!res.relationship) return;
      if (res.existed) {
        applySelectedRelationshipId(res.relationship.id);
        showToast('Already connected — start typing to label or press Del to remove');
        return;
      }
      commitDocument(prevHist, {
        ...doc,
        relationships: res.relationships,
      });
      applySelectedRelationshipId(res.relationship.id);
      showToast('Connected — start typing to add a label');
    },
    [
      applyConnectingFromId,
      applySelectedRelationshipId,
      commitActiveEditSync,
      commitDocument,
      historyRef,
      isReadOnlyRef,
      showToast,
    ],
  );

  const handleUpdateRelationship = useCallback(
    (
      relId: string,
      patch: Partial<Pick<NodeRelationship, 'label' | 'direction' | 'color' | 'curveOffset'>>,
    ) => {
      commitRelationshipMutation((rels) => updateRelationship(rels, relId, patch));
    },
    [commitRelationshipMutation],
  );

  const handleReverseRelationship = useCallback(
    (relId: string) => {
      const changed = commitRelationshipMutation((rels) => reverseRelationship(rels, relId));
      if (changed) {
        showToast('Reversed connection direction');
      }
    },
    [commitRelationshipMutation, showToast],
  );

  const handleDeleteRelationship = useCallback(
    (relId: string) => {
      commitActiveEditSync();
      const changed = commitRelationshipMutation((rels) => deleteRelationship(rels, relId));
      if (changed) {
        if (selectedRelationshipIdRef.current === relId) {
          applySelectedRelationshipId(null);
        }
        clearEditingRelationshipState();
        showToast('Removed connection');
      }
    },
    [
      applySelectedRelationshipId,
      clearEditingRelationshipState,
      commitActiveEditSync,
      commitRelationshipMutation,
      selectedRelationshipIdRef,
      showToast,
    ],
  );

  return {
    handleStartConnect,
    handleCancelConnect,
    handleCreateRelationship,
    handleUpdateRelationship,
    handleReverseRelationship,
    handleDeleteRelationship,
    handleToggleConnect,
  };
}

export type Connections = ReturnType<typeof useConnections>;
