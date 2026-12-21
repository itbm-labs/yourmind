import { useCallback } from 'react';
import {
  composeSiblingInstanceId,
  isInstanceValidInRoot,
  resolveEffectiveRootNode,
} from '../state/mapHelpers';
import {
  composeChildInstanceId,
  deleteNode,
  duplicateBranch,
  expandPathToNode,
  findNode,
  findParent,
  getInstanceLeafNodeId,
  getInstanceParentPrefix,
  getInstanceSegments,
  getLinkedPeerIds,
  indentNode,
  isDescendant,
  isMirroredInstanceId,
  LINK_INSTANCE_SEP,
  outdentNode,
  pruneRelationships,
  reorderSibling,
  reparentNode,
  resolveCanonicalNodeId,
  setAllCollapsed,
  toggleCollapseNode,
  unlinkNode,
  updateNode,
} from '../state/treeOps';
import type { MindNode, NodeAttachment } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';
import type { SavePipeline } from './useSavePipeline';
import type { InlineEditing } from './useInlineEditing';
import type { MapEdits } from './useMapEdits';

/** Actions on nodes and branches. */
export function useNodeActions({
  toasts,
  session,
  saves,
  editing,
  edits,
}: {
  toasts: Toasts;
  session: MapSession;
  saves: SavePipeline;
  editing: InlineEditing;
  edits: MapEdits;
}) {
  const { showToast } = toasts;
  const {
    historyRef,
    isReadOnlyRef,
    selectedIdRef,
    selectedRelationshipIdRef,
    focusNodeIdRef,
    applyHistory,
    applySelectedRelationshipId,
    applySelectedId,
    applyFocusNodeId,
    clearEditingState,
  } = session;
  const { commitDocument } = saves;
  const { beginNewChild, beginNewSibling, commitActiveEditSync } = editing;
  const { commitRootMutation, commitCollapseMutation } = edits;

  const handleUpdateNode = useCallback(
    (instanceId: string, patch: Partial<MindNode>) => {
      commitRootMutation((root) => {
        const leafId = getInstanceLeafNodeId(instanceId);
        const canonicalId = resolveCanonicalNodeId(root, instanceId);

        // Placement (`side`) and `collapsed` belong to the specific node instance,
        // while visual/content properties (`text`, `color`, `shape`) apply to the
        // canonical node so every linked copy stays synchronised.
        const instancePatch: Partial<MindNode> = {};
        const canonicalPatch: Partial<MindNode> = {};
        for (const key of Object.keys(patch) as Array<keyof MindNode>) {
          if (key === 'side' || key === 'collapsed') {
            (instancePatch as Record<string, unknown>)[key] = patch[key];
          } else {
            (canonicalPatch as Record<string, unknown>)[key] = patch[key];
          }
        }

        let nextRoot = updateNode(root, leafId, instancePatch);
        nextRoot = updateNode(nextRoot, canonicalId, canonicalPatch);

        // Clear any legacy per-alias override on the alias node if updating colour/shape
        if (leafId !== canonicalId) {
          const aliasClear: Partial<MindNode> = {};
          if (canonicalPatch.color !== undefined) aliasClear.color = '';
          if (canonicalPatch.shape !== undefined) aliasClear.shape = '';
          nextRoot = updateNode(nextRoot, leafId, aliasClear);
        }
        return nextRoot;
      });
    },
    [commitRootMutation],
  );

  const handleAddChild = useCallback(
    (parentId: string = selectedIdRef.current) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      if (historyRef.current) beginNewChild(historyRef.current, parentId);
    },
    [beginNewChild, commitActiveEditSync, historyRef, isReadOnlyRef, selectedIdRef],
  );

  const handleAddSibling = useCallback(
    (targetId: string = selectedIdRef.current, position: 'after' | 'before' = 'after') => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const { root } = prevHist.present;
      const effRoot = resolveEffectiveRootNode(prevHist.present, focusNodeIdRef.current);
      const targetLeafId = getInstanceLeafNodeId(targetId);
      if (targetLeafId === effRoot.id) {
        handleAddChild(targetId);
      } else if (findNode(root, targetLeafId)) {
        beginNewSibling(prevHist, targetId, position);
      }
    },
    [
      beginNewSibling,
      commitActiveEditSync,
      focusNodeIdRef,
      handleAddChild,
      historyRef,
      isReadOnlyRef,
      selectedIdRef,
    ],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string, opts?: { silent?: boolean }): boolean => {
      if (isReadOnlyRef.current) return false;
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return false;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(nodeId);
      if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) {
        return false;
      }

      const targetLeaf = findNode(currentDoc.root, leafId);
      const wasAlias = Boolean(targetLeaf?.linkTo);
      const leafParent = findParent(currentDoc.root, leafId)?.parent ?? null;

      const { root, fallbackSelectionId, promotedAliasIds, promotedFromTo } = deleteNode(
        currentDoc.root,
        leafId,
        currentDoc.settings.layout,
      );
      if (root === currentDoc.root) return false;

      const nextRelationships = pruneRelationships(
        currentDoc.relationships,
        root,
        promotedFromTo,
      );

      let nextSelection = fallbackSelectionId;
      if (isMirroredInstanceId(nodeId)) {
        const prefix = getInstanceParentPrefix(nodeId);
        if (leafParent && fallbackSelectionId === leafParent.id) {
          nextSelection = prefix;
        } else {
          nextSelection = composeChildInstanceId(prefix, fallbackSelectionId, true);
        }
      }

      commitDocument(prevHist, { ...currentDoc, root, relationships: nextRelationships });
      applySelectedId(nextSelection);
      if (
        selectedRelationshipIdRef.current &&
        !nextRelationships?.some((r) => r.id === selectedRelationshipIdRef.current)
      ) {
        applySelectedRelationshipId(null);
      }
      clearEditingState();

      if (!opts?.silent) {
        if (wasAlias) {
          showToast('Removed linked copy (original unchanged)');
        } else if (promotedAliasIds && promotedAliasIds.length > 0) {
          showToast('Deleted node — linked copy promoted to preserve branch');
        }
      }
      return true;
    },
    [
      applySelectedId,
      applySelectedRelationshipId,
      clearEditingState,
      commitActiveEditSync,
      commitDocument,
      focusNodeIdRef,
      historyRef,
      isReadOnlyRef,
      selectedRelationshipIdRef,
      showToast,
    ],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(nodeId);
      if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) return;

      const { root, newNodeId } = duplicateBranch(currentDoc.root, nodeId);
      if (root === currentDoc.root) return;

      commitDocument(prevHist, { ...currentDoc, root });
      applySelectedId(composeSiblingInstanceId(nodeId, newNodeId));
    },
    [
      applySelectedId,
      commitActiveEditSync,
      commitDocument,
      focusNodeIdRef,
      historyRef,
      isReadOnlyRef,
    ],
  );

  const handleToggleCollapse = useCallback(
    (nodeId: string) => {
      const changed = commitCollapseMutation((root) => toggleCollapseNode(root, nodeId));
      if (!changed) return;
      const nextDoc = historyRef.current?.present;
      if (!nextDoc) return;
      const leafId = getInstanceLeafNodeId(nodeId);
      const toggled = findNode(nextDoc.root, leafId);
      const curSel = selectedIdRef.current;
      if (toggled?.collapsed && curSel !== nodeId) {
        const hiddenMirroredDescendant = curSel.startsWith(`${nodeId}${LINK_INSTANCE_SEP}`);
        const hiddenDirectDescendant =
          !isMirroredInstanceId(curSel) && isDescendant(toggled, curSel);
        if (hiddenMirroredDescendant || hiddenDirectDescendant) {
          const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
          if (isInstanceValidInRoot(nextDoc.root, nodeId, effRoot)) {
            applySelectedId(nodeId);
          }
        }
      }
    },
    [applySelectedId, commitCollapseMutation, focusNodeIdRef, historyRef, selectedIdRef],
  );

  const handleReparentNode = useCallback(
    (dragId: string, targetParentId: string) => {
      if (isReadOnlyRef.current) return;
      const prevDoc = historyRef.current?.present;
      const dragLeafId = getInstanceLeafNodeId(dragId);
      const targetCanonicalId = prevDoc
        ? resolveCanonicalNodeId(prevDoc.root, targetParentId)
        : targetParentId;
      const prevParentId = prevDoc ? findParent(prevDoc.root, dragLeafId)?.parent.id : null;

      const changed = commitRootMutation((root) => reparentNode(root, dragId, targetParentId));
      if (changed) {
        const nextDoc = historyRef.current?.present;
        const targetLeaf = nextDoc
          ? findNode(nextDoc.root, getInstanceLeafNodeId(targetParentId))
          : null;
        const nextSelected = composeChildInstanceId(
          targetParentId,
          dragLeafId,
          Boolean(targetLeaf?.linkTo),
        );
        applySelectedId(nextSelected);
      } else if (
        prevDoc &&
        dragLeafId !== prevDoc.root.id &&
        dragLeafId !== targetCanonicalId &&
        prevParentId !== targetCanonicalId
      ) {
        showToast('Cannot move branch — would create a circular link');
      }
    },
    [applySelectedId, commitRootMutation, historyRef, isReadOnlyRef, showToast],
  );

  /** Returns the node to restructure, or null if it is the root of the visible branch. */
  const resolveMovableNode = useCallback(
    (instanceId: string) => {
      const doc = historyRef.current?.present;
      if (!doc) return null;
      const boundary = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(instanceId);
      return leafId === boundary.id ? null : { leafId, boundary };
    },
    [focusNodeIdRef, historyRef],
  );

  const handleReorderNode = useCallback(
    (instanceId: string, delta: -1 | 1) => {
      const target = resolveMovableNode(instanceId);
      if (!target) return;
      commitRootMutation((root, doc) =>
        reorderSibling(root, target.leafId, delta, doc.settings.layout),
      );
    },
    [commitRootMutation, resolveMovableNode],
  );

  const handleIndentNode = useCallback(
    (instanceId: string) => {
      const target = resolveMovableNode(instanceId);
      if (!target) return;
      const { leafId } = target;
      const changed = commitRootMutation((root, doc) =>
        indentNode(root, leafId, doc.settings.layout),
      );
      if (!changed || !isMirroredInstanceId(instanceId)) return;
      const nextDoc = historyRef.current?.present;
      const newParent = nextDoc ? findParent(nextDoc.root, leafId)?.parent : null;
      if (newParent) {
        const parentId = composeChildInstanceId(
          getInstanceParentPrefix(instanceId),
          newParent.id,
          true,
        );
        applySelectedId(composeChildInstanceId(parentId, leafId, true));
      }
    },
    [applySelectedId, commitRootMutation, historyRef, resolveMovableNode],
  );

  const handleOutdentNode = useCallback(
    (instanceId: string) => {
      const target = resolveMovableNode(instanceId);
      if (!target) return;
      const { leafId, boundary } = target;
      if (focusNodeIdRef.current) {
        // Keep the node inside the focused branch.
        const parentInfo = findParent(boundary, leafId);
        if (!parentInfo || parentInfo.parent.id === boundary.id) return;
      }
      const changed = commitRootMutation((root) => outdentNode(root, leafId));
      if (changed && isMirroredInstanceId(instanceId)) {
        applySelectedId(composeSiblingInstanceId(getInstanceParentPrefix(instanceId), leafId));
      }
    },
    [applySelectedId, commitRootMutation, focusNodeIdRef, resolveMovableNode],
  );

  const handleExpandAll = useCallback(() => {
    const changed = commitCollapseMutation((root) => setAllCollapsed(root, false));
    if (changed) showToast('Expanded all branches');
  }, [commitCollapseMutation, showToast]);

  const handleCollapseAll = useCallback(() => {
    const changed = commitCollapseMutation((root) => setAllCollapsed(root, true));
    if (changed) {
      const nextDoc = historyRef.current?.present;
      if (nextDoc) {
        const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
        applySelectedId(effRoot.id);
      }
      showToast('Collapsed all branches');
    }
  }, [applySelectedId, commitCollapseMutation, focusNodeIdRef, historyRef, showToast]);

  const selectAndRevealNode = useCallback(
    (id: string) => {
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;

      if (focusNodeIdRef.current) {
        const focusedNode = findNode(currentDoc.root, focusNodeIdRef.current);
        const primarySegment = getInstanceSegments(id)[0] ?? id;
        if (!focusedNode || !findNode(focusedNode, primarySegment)) {
          applyFocusNodeId(null);
        }
      }

      const expanded = expandPathToNode(currentDoc.root, id);
      if (expanded !== currentDoc.root) {
        applyHistory({
          ...prevHist,
          present: { ...currentDoc, root: expanded },
        });
      }
      applySelectedId(id);
    },
    [applyFocusNodeId, applyHistory, applySelectedId, focusNodeIdRef, historyRef],
  );

  const handleJumpToLinkedPeer = useCallback(
    (instanceId: string) => {
      commitActiveEditSync();
      const doc = historyRef.current?.present;
      if (!doc) return;
      const peers = getLinkedPeerIds(doc.root, instanceId);
      if (peers.length < 2) return;
      const leafId = getInstanceLeafNodeId(instanceId);
      let idx = peers.indexOf(instanceId);
      if (idx < 0) idx = peers.indexOf(leafId);
      if (idx < 0) idx = 0;
      const nextPeerId = peers[(idx + 1) % peers.length];
      selectAndRevealNode(nextPeerId);
    },
    [commitActiveEditSync, historyRef, selectAndRevealNode],
  );

  const handleJumpToNode = useCallback(
    (nodeId: string) => {
      commitActiveEditSync();
      selectAndRevealNode(nodeId);
    },
    [commitActiveEditSync, selectAndRevealNode],
  );

  const handleUnlinkNode = useCallback(
    (instanceId: string) => {
      const changed = commitRootMutation((root) => unlinkNode(root, instanceId));
      if (changed) {
        showToast('Unlinked — branch is now an independent copy');
      }
    },
    [commitRootMutation, showToast],
  );

  /** Focuses the branch at `instanceId`, or leaves focus mode if it is already focused. */
  const handleToggleFocus = useCallback(
    (instanceId: string) => {
      const doc = historyRef.current?.present;
      if (!doc) return;
      const canonicalId = resolveCanonicalNodeId(doc.root, instanceId);
      const leaveFocus = focusNodeIdRef.current === canonicalId || canonicalId === doc.root.id;
      applyFocusNodeId(leaveFocus ? null : canonicalId);
    },
    [applyFocusNodeId, focusNodeIdRef, historyRef],
  );

  const handleAddAttachments = useCallback(
    (nodeId: string, added: NodeAttachment[]) => {
      commitRootMutation((root) => {
        const node = findNode(root, nodeId);
        if (!node) return root;
        return updateNode(root, nodeId, { attachments: [...(node.attachments ?? []), ...added] });
      });
    },
    [commitRootMutation],
  );

  return {
    handleUpdateNode,
    handleAddChild,
    handleAddSibling,
    handleDeleteNode,
    handleDuplicateNode,
    handleToggleCollapse,
    handleReparentNode,
    handleExpandAll,
    handleCollapseAll,
    selectAndRevealNode,
    handleJumpToLinkedPeer,
    handleJumpToNode,
    handleUnlinkNode,
    handleToggleFocus,
    handleAddAttachments,
    handleReorderNode,
    handleIndentNode,
    handleOutdentNode,
  };
}

export type NodeActions = ReturnType<typeof useNodeActions>;
