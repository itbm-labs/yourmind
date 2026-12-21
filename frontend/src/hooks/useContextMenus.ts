import { useCallback } from 'react';
import type { NodeLinkRole, PositionedNode } from '../state/layoutEngine';
import { formatShortLabel, resolveEffectiveRootNode } from '../state/mapHelpers';
import {
  findLinkedAliases,
  findNode,
  getInstanceLeafNodeId,
  getNodeDetailsSummary,
  isMirroredInstanceId,
  resolveCanonicalNode,
} from '../state/treeOps';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { InlineEditing } from './useInlineEditing';
import type { NodeActions } from './useNodeActions';
import type { MapView } from './useMapView';

/** Opens the context menu for a node, a connection, or the canvas. */
export function useContextMenus({
  session,
  panels,
  editing,
  nodes,
  view,
  rootRef,
}: {
  session: MapSession;
  panels: Panels;
  editing: InlineEditing;
  nodes: NodeActions;
  view: MapView;
  rootRef: React.RefObject<HTMLElement | null>;
}) {
  const {
    historyRef,
    isReadOnlyRef,
    focusNodeIdRef,
    applySelectedRelationshipId,
    applySelectedId,
  } = session;
  const { setContextMenu } = panels;
  const { commitActiveEditSync } = editing;
  const { selectAndRevealNode } = nodes;
  const { layoutResult } = view;

  /** Pointer position relative to the editor, which can be one pane of a larger window. */
  const menuPosition = useCallback(
    (e: React.MouseEvent) => {
      const rect = rootRef.current?.getBoundingClientRect();
      return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
    },
    [rootRef],
  );

  const openPositionedNodeMenu = useCallback((e: React.MouseEvent, node: PositionedNode) => {
    const doc = historyRef.current?.present;
    if (!doc) return;
    const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
    const isMapRoot = node.realNodeId === doc.root.id;
    setContextMenu({
      kind: 'node',
      ...menuPosition(e),
      instanceId: node.id,
      isRootBoundary: node.id === effRoot.id || isMapRoot,
      isMapRoot,
      hasChildren: node.hasChildren,
      isCollapsed: node.collapsed,
      isFocused: focusNodeIdRef.current === node.canonicalId,
      hasDetails: node.details.hasAny,
      linkRole: node.linkRole,
      linkCount: node.linkCount,
    });
  }, [focusNodeIdRef, historyRef, menuPosition, setContextMenu]);

  const handleOpenNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: PositionedNode) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      applySelectedId(node.id);
      openPositionedNodeMenu(e, node);
    },
    [applySelectedId, commitActiveEditSync, isReadOnlyRef, openPositionedNodeMenu],
  );

  const handleOpenOutlineNodeContextMenu = useCallback(
    (e: React.MouseEvent, instanceId: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      selectAndRevealNode(instanceId);
      const pos = layoutResult?.nodeMap.get(instanceId);
      if (pos) {
        openPositionedNodeMenu(e, pos);
        return;
      }

      // Nodes inside a collapsed branch have no canvas position yet.
      const doc = historyRef.current?.present;
      if (!doc) return;
      const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(instanceId);
      const leaf = findNode(doc.root, leafId);
      const canonical = resolveCanonicalNode(doc.root, instanceId);
      if (!leaf || !canonical) return;
      const aliases = findLinkedAliases(doc.root, canonical.id);
      let linkRole: NodeLinkRole = 'none';
      if (leaf.linkTo) linkRole = 'alias';
      else if (isMirroredInstanceId(instanceId)) linkRole = 'alias-descendant';
      else if (aliases.length > 0) linkRole = 'source';

      setContextMenu({
        kind: 'node',
        ...menuPosition(e),
        instanceId,
        isRootBoundary: instanceId === effRoot.id || leafId === doc.root.id,
        isMapRoot: leafId === doc.root.id,
        hasChildren: (canonical.children?.length ?? 0) > 0,
        isCollapsed: Boolean(leaf.collapsed),
        isFocused: focusNodeIdRef.current === canonical.id,
        hasDetails: getNodeDetailsSummary(canonical).hasAny,
        linkRole,
        linkCount: linkRole === 'alias' || linkRole === 'source' ? 1 + aliases.length : 0,
      });
    },
    [
      commitActiveEditSync,
      focusNodeIdRef,
      historyRef,
      isReadOnlyRef,
      layoutResult,
      menuPosition,
      openPositionedNodeMenu,
      selectAndRevealNode,
      setContextMenu,
    ],
  );

  const handleOpenRelationshipContextMenu = useCallback(
    (e: React.MouseEvent, relId: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      applySelectedRelationshipId(relId);
      const doc = historyRef.current?.present;
      if (!doc) return;
      const rel = doc.relationships?.find((r) => r.id === relId);
      if (!rel) return;
      const fromNode = findNode(doc.root, rel.fromId);
      const toNode = findNode(doc.root, rel.toId);
      setContextMenu({
        kind: 'relationship',
        ...menuPosition(e),
        relId: rel.id,
        fromId: rel.fromId,
        toId: rel.toId,
        fromLabel: formatShortLabel(fromNode?.text, 20),
        toLabel: formatShortLabel(toNode?.text, 20),
        hasLabel: Boolean(rel.label && rel.label.trim().length > 0),
        direction: rel.direction ?? 'forward',
        hasCurveOffset: Boolean(rel.curveOffset && rel.curveOffset !== 0),
      });
    },
    [
      applySelectedRelationshipId,
      commitActiveEditSync,
      historyRef,
      isReadOnlyRef,
      menuPosition,
      setContextMenu,
    ],
  );

  const handleOpenCanvasContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      setContextMenu({
        kind: 'canvas',
        ...menuPosition(e),
      });
    },
    [commitActiveEditSync, isReadOnlyRef, menuPosition, setContextMenu],
  );

  return {
    handleOpenNodeContextMenu,
    handleOpenOutlineNodeContextMenu,
    handleOpenRelationshipContextMenu,
    handleOpenCanvasContextMenu,
  };
}

export type ContextMenus = ReturnType<typeof useContextMenus>;
