import { useCallback } from 'react';
import { type HistoryState, redoHistory, undoHistory } from '../state/history';
import {
  isInstanceValidInRoot,
  resolveEffectiveRootNode,
  settingsPatchHasChanges,
} from '../state/mapHelpers';
import { findNode } from '../state/treeOps';
import type { MapSettings, MindMap, MindNode, NodeRelationship } from '../types/mindmap';
import type { MapSession } from './useMapSession';
import type { SavePipeline } from './useSavePipeline';
import type { InlineEditing } from './useInlineEditing';

/** Applies changes to the open map as undo steps, and steps through the undo history. */
export function useMapEdits({
  session,
  saves,
  editing,
}: {
  session: MapSession;
  saves: SavePipeline;
  editing: InlineEditing;
}) {
  const {
    historyRef,
    isReadOnlyRef,
    selectedIdRef,
    selectedRelationshipIdRef,
    connectingFromIdRef,
    focusNodeIdRef,
    editingSessionRef,
    editingRelSessionRef,
    applyHistory,
    applySelectedRelationshipId,
    applyConnectingFromId,
    applySelectedId,
    applyFocusNodeId,
  } = session;
  const { scheduleSave, commitDocument } = saves;
  const { commitActiveEditSync } = editing;

  const commitMapMutation = useCallback(
    (mutator: (prev: MindMap) => MindMap): boolean => {
      if (isReadOnlyRef.current) return false;
      if (editingSessionRef.current || editingRelSessionRef.current) {
        commitActiveEditSync();
      }
      const prev = historyRef.current;
      if (!prev) return false;
      const next = mutator(prev.present);
      if (next === prev.present) return false;
      commitDocument(prev, next);
      return true;
    },
    [
      commitActiveEditSync,
      commitDocument,
      editingRelSessionRef,
      editingSessionRef,
      historyRef,
      isReadOnlyRef,
    ],
  );

  const commitRootMutation = useCallback(
    (mutator: (root: MindNode, doc: MindMap) => MindNode): boolean =>
      commitMapMutation((doc) => {
        const root = mutator(doc.root, doc);
        return root === doc.root ? doc : { ...doc, root };
      }),
    [commitMapMutation],
  );

  /** Expands or collapses branches. In a read-only map this changes the view, not the file. */
  const commitCollapseMutation = useCallback(
    (mutator: (root: MindNode) => MindNode): boolean => {
      if (!isReadOnlyRef.current) return commitRootMutation(mutator);
      const hist = historyRef.current;
      if (!hist) return false;
      const root = mutator(hist.present.root);
      if (root === hist.present.root) return false;
      applyHistory({ ...hist, present: { ...hist.present, root } });
      return true;
    },
    [applyHistory, commitRootMutation, historyRef, isReadOnlyRef],
  );

  const commitRelationshipMutation = useCallback(
    (
      mutator: (rels: NodeRelationship[] | undefined) => NodeRelationship[] | undefined,
    ): boolean =>
      commitMapMutation((doc) => {
        const relationships = mutator(doc.relationships);
        return relationships === doc.relationships ? doc : { ...doc, relationships };
      }),
    [commitMapMutation],
  );

  const revalidateSelectionAfterHistoryStep = useCallback(
    (nextPresent: MindMap) => {
      let nextFocus = focusNodeIdRef.current;
      if (nextFocus && !findNode(nextPresent.root, nextFocus)) {
        nextFocus = null;
        applyFocusNodeId(null);
      }
      const nextEffRoot = resolveEffectiveRootNode(nextPresent, nextFocus);
      if (!isInstanceValidInRoot(nextPresent.root, selectedIdRef.current, nextEffRoot)) {
        applySelectedId(nextEffRoot.id);
      }
      const selRel = selectedRelationshipIdRef.current;
      if (selRel && !nextPresent.relationships?.some((r) => r.id === selRel)) {
        applySelectedRelationshipId(null);
      }
      if (connectingFromIdRef.current) {
        applyConnectingFromId(null);
      }
    },
    [
      applyConnectingFromId,
      applyFocusNodeId,
      applySelectedId,
      applySelectedRelationshipId,
      connectingFromIdRef,
      focusNodeIdRef,
      selectedIdRef,
      selectedRelationshipIdRef,
    ],
  );

  const stepHistory = useCallback(
    (step: (hist: HistoryState<MindMap>) => HistoryState<MindMap>) => {
      commitActiveEditSync();
      const prev = historyRef.current;
      if (!prev) return;
      const next = step(prev);
      if (next === prev) return;
      applyHistory(next);
      revalidateSelectionAfterHistoryStep(next.present);
      scheduleSave(next.present);
    },
    [
      applyHistory,
      commitActiveEditSync,
      historyRef,
      revalidateSelectionAfterHistoryStep,
      scheduleSave,
    ],
  );

  const handleUndo = useCallback(() => stepHistory(undoHistory), [stepHistory]);

  const handleRedo = useCallback(() => stepHistory(redoHistory), [stepHistory]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<MapSettings>) => {
      commitMapMutation((doc) => {
        if (!settingsPatchHasChanges(doc.settings, patch)) return doc;
        return {
          ...doc,
          settings: { ...doc.settings, ...patch },
        };
      });
    },
    [commitMapMutation],
  );

  return {
    commitRootMutation,
    commitCollapseMutation,
    commitRelationshipMutation,
    handleUndo,
    handleRedo,
    handleUpdateSettings,
  };
}

export type MapEdits = ReturnType<typeof useMapEdits>;
