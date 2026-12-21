import { useCallback } from 'react';
import { type HistoryState, pushHistory } from '../state/history';
import {
  composeSiblingInstanceId,
  isInstanceValidInRoot,
  resolveEffectiveRootNode,
  trimLabelDraft,
} from '../state/mapHelpers';
import {
  addChildNode,
  addSiblingNode,
  composeChildInstanceId,
  findNode,
  getInstanceLeafNodeId,
  resolveCanonicalNode,
  resolveCanonicalNodeId,
  updateNode,
  updateRelationship,
} from '../state/treeOps';
import type { MindMap, MindNode } from '../types/mindmap';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';

/** Editing of node and connection labels on the canvas, and creation of new nodes. */
export function useInlineEditing({
  session,
  panels,
  saves,
}: {
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
}) {
  const {
    setEditingId,
    setEditingDraft,
    setEditingSelectAll,
    setEditingRelationshipId,
    setEditingRelationshipDraft,
    setEditingRelationshipSelectAll,
    historyRef,
    isReadOnlyRef,
    focusNodeIdRef,
    editingSessionRef,
    editingRelSessionRef,
    applyHistory,
    applySelectedRelationshipId,
    applySelectedId,
    clearEditingRelationshipState,
    clearEditingState,
  } = session;
  const { detailsDrawerRef } = panels;
  const { scheduleSave, commitDocument } = saves;

  /**
   * Shows an empty placeholder node in edit mode without touching undo history.
   * `base` becomes the undo step below the node once its label is committed.
   */
  const beginNewNodeEdit = useCallback(
    (
      base: HistoryState<MindMap>,
      root: MindNode,
      newInstanceId: string,
      fallbackSelectionId: string,
    ) => {
      applyHistory({ ...base, present: { ...base.present, root } });
      editingSessionRef.current = {
        id: newInstanceId,
        draft: '',
        baseHistory: base,
        fallbackSelectionId,
      };
      applySelectedId(newInstanceId);
      setEditingId(newInstanceId);
      setEditingDraft('');
      setEditingSelectAll(false);
    },
    [
      applyHistory,
      applySelectedId,
      editingSessionRef,
      setEditingDraft,
      setEditingId,
      setEditingSelectAll,
    ],
  );

  /** Adds a placeholder child under `parentInstanceId`. Returns false if it cannot. */
  const beginNewChild = useCallback(
    (base: HistoryState<MindMap>, parentInstanceId: string): boolean => {
      const { root } = base.present;
      const res = addChildNode(root, resolveCanonicalNodeId(root, parentInstanceId));
      if (!res.added) return false;

      const parentLeaf = findNode(res.root, getInstanceLeafNodeId(parentInstanceId));
      const parentIsAlias = Boolean(parentLeaf?.linkTo);
      const nextRoot =
        parentLeaf && parentIsAlias && parentLeaf.collapsed
          ? updateNode(res.root, parentLeaf.id, { collapsed: false })
          : res.root;
      beginNewNodeEdit(
        base,
        nextRoot,
        composeChildInstanceId(parentInstanceId, res.newNodeId, parentIsAlias),
        parentInstanceId,
      );
      return true;
    },
    [beginNewNodeEdit],
  );

  const beginNewSibling = useCallback(
    (base: HistoryState<MindMap>, targetInstanceId: string, position: 'after' | 'before') => {
      const { root, settings } = base.present;
      const res = addSiblingNode(
        root,
        getInstanceLeafNodeId(targetInstanceId),
        position,
        '',
        settings.layout,
      );
      beginNewNodeEdit(
        base,
        res.root,
        composeSiblingInstanceId(targetInstanceId, res.newNodeId),
        targetInstanceId,
      );
    },
    [beginNewNodeEdit],
  );

  const handleEditingDraftChange = useCallback((text: string) => {
    if (editingSessionRef.current) {
      editingSessionRef.current = {
        ...editingSessionRef.current,
        draft: text,
      };
    }
    setEditingDraft(text);
  }, [editingSessionRef, setEditingDraft]);

  const handleCommitEdit = useCallback(
    (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => {
      const session = editingSessionRef.current;
      const prevHist = historyRef.current;
      if (!session || !prevHist) {
        if (editingSessionRef.current) clearEditingState();
        return;
      }

      const activeDoc = prevHist.present;
      const targetId = session.id;
      const targetLeafId = getInstanceLeafNodeId(targetId);
      const canonicalTargetId = resolveCanonicalNodeId(activeDoc.root, targetId);
      const isBlank = session.draft.trim() === '';

      // Discarding leaves undo history, the redo future, and the saved file untouched.
      if (action === 'cancel' || (isBlank && session.baseHistory)) {
        if (session.baseHistory) {
          applyHistory(session.baseHistory);
          const baseDoc = session.baseHistory.present;
          const baseEff = resolveEffectiveRootNode(baseDoc, focusNodeIdRef.current);
          applySelectedId(
            isInstanceValidInRoot(baseDoc.root, session.fallbackSelectionId, baseEff)
              ? session.fallbackSelectionId
              : baseEff.id,
          );
        }
        clearEditingState();
        return;
      }

      // Commit edited text to the canonical node (updateNode syncs cached alias labels too)
      const currentNode = findNode(activeDoc.root, canonicalTargetId);
      if (!currentNode) {
        if (session.baseHistory) applyHistory(session.baseHistory);
        clearEditingState();
        return;
      }

      const finalText = isBlank ? currentNode.text || 'Idea' : trimLabelDraft(session.draft);
      const nextRoot = updateNode(activeDoc.root, canonicalTargetId, { text: finalText });

      // Creating a node and typing its label is one undo step on top of baseHistory.
      let committedHist = prevHist;
      if (session.baseHistory || nextRoot !== activeDoc.root) {
        committedHist = pushHistory(session.baseHistory ?? prevHist, {
          ...activeDoc,
          root: nextRoot,
        });
        applyHistory(committedHist);
        scheduleSave(committedHist.present);
      }
      clearEditingState();

      if (action === 'tab-child') {
        beginNewChild(committedHist, targetId);
      } else if (action === 'enter-sibling') {
        // On the root boundary, pressing Return only finishes editing.
        const effRoot = resolveEffectiveRootNode(activeDoc, focusNodeIdRef.current);
        if (targetLeafId !== effRoot.id) beginNewSibling(committedHist, targetId, 'after');
      }
    },
    [
      applyHistory,
      applySelectedId,
      beginNewChild,
      beginNewSibling,
      clearEditingState,
      editingSessionRef,
      focusNodeIdRef,
      historyRef,
      scheduleSave,
    ],
  );

  const handleEditingRelationshipDraftChange = useCallback((text: string) => {
    if (editingRelSessionRef.current) {
      editingRelSessionRef.current = {
        ...editingRelSessionRef.current,
        draft: text,
      };
    }
    setEditingRelationshipDraft(text);
  }, [editingRelSessionRef, setEditingRelationshipDraft]);

  const handleCommitEditRelationship = useCallback(
    (action: 'stay' | 'cancel') => {
      const session = editingRelSessionRef.current;
      const prevHist = historyRef.current;
      if (!session || !prevHist) {
        if (editingRelSessionRef.current) clearEditingRelationshipState();
        return;
      }
      if (action === 'cancel') {
        clearEditingRelationshipState();
        return;
      }
      const activeDoc = prevHist.present;
      const nextRels = updateRelationship(activeDoc.relationships, session.id, {
        label: session.draft,
      });
      if (nextRels !== activeDoc.relationships) {
        commitDocument(prevHist, { ...activeDoc, relationships: nextRels });
      }
      clearEditingRelationshipState();
    },
    [clearEditingRelationshipState, commitDocument, editingRelSessionRef, historyRef],
  );

  /** Commits any open edit. Call this before an action that reads or replaces the map. */
  const commitActiveEditSync = useCallback(() => {
    if (editingSessionRef.current) {
      handleCommitEdit('stay');
    }
    if (editingRelSessionRef.current) {
      handleCommitEditRelationship('stay');
    }
    detailsDrawerRef.current?.flushPendingNote();
  }, [
    detailsDrawerRef,
    editingRelSessionRef,
    editingSessionRef,
    handleCommitEdit,
    handleCommitEditRelationship,
  ]);

  const handleStartEdit = useCallback(
    (id: string, initialText?: string) => {
      if (isReadOnlyRef.current || editingSessionRef.current?.id === id) return;
      if (editingSessionRef.current && editingSessionRef.current.id !== id) {
        commitActiveEditSync();
      }
      const currentDoc = historyRef.current?.present;
      if (!currentDoc) return;
      const canonical = resolveCanonicalNode(currentDoc.root, id);
      if (!canonical) return;
      const draft = initialText !== undefined ? initialText : canonical.text;
      const selectAll = initialText === undefined;

      editingSessionRef.current = {
        id,
        draft,
        baseHistory: null,
        fallbackSelectionId: id,
      };
      applySelectedId(id);
      setEditingId(id);
      setEditingDraft(draft);
      setEditingSelectAll(selectAll);
    },
    [
      applySelectedId,
      commitActiveEditSync,
      editingSessionRef,
      historyRef,
      isReadOnlyRef,
      setEditingDraft,
      setEditingId,
      setEditingSelectAll,
    ],
  );

  const handleStartEditRelationship = useCallback(
    (relId: string, initialText?: string) => {
      if (isReadOnlyRef.current || editingRelSessionRef.current?.id === relId) return;
      if (editingSessionRef.current || editingRelSessionRef.current) {
        commitActiveEditSync();
      }
      const currentDoc = historyRef.current?.present;
      if (!currentDoc) return;
      const rel = currentDoc.relationships?.find((r) => r.id === relId);
      if (!rel) return;
      const draft = initialText !== undefined ? initialText : rel.label ?? '';
      const selectAll = initialText === undefined;

      editingRelSessionRef.current = { id: relId, draft };
      applySelectedRelationshipId(relId);
      setEditingRelationshipId(relId);
      setEditingRelationshipDraft(draft);
      setEditingRelationshipSelectAll(selectAll);
    },
    [
      applySelectedRelationshipId,
      commitActiveEditSync,
      editingRelSessionRef,
      editingSessionRef,
      historyRef,
      isReadOnlyRef,
      setEditingRelationshipDraft,
      setEditingRelationshipId,
      setEditingRelationshipSelectAll,
    ],
  );

  return {
    beginNewChild,
    beginNewSibling,
    handleEditingDraftChange,
    handleCommitEdit,
    handleEditingRelationshipDraftChange,
    handleCommitEditRelationship,
    commitActiveEditSync,
    handleStartEdit,
    handleStartEditRelationship,
  };
}

export type InlineEditing = ReturnType<typeof useInlineEditing>;
