import type { MindNode } from '../types/mindmap';

export function generateNodeId(): string {
  return 'n_' + Math.random().toString(36).slice(2, 10);
}

export function cloneNode(node: MindNode): MindNode {
  return {
    ...node,
    children: (node.children ?? []).map(cloneNode),
  };
}

export function cloneNodeWithFreshIds(node: MindNode): MindNode {
  return {
    ...node,
    id: generateNodeId(),
    children: (node.children ?? []).map(cloneNodeWithFreshIds),
  };
}

export function findNode(root: MindNode, id: string): MindNode | null {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

export function findParent(
  root: MindNode,
  targetId: string,
): { parent: MindNode; index: number } | null {
  const children = root.children ?? [];
  for (let i = 0; i < children.length; i++) {
    if (children[i].id === targetId) {
      return { parent: root, index: i };
    }
    const deeper = findParent(children[i], targetId);
    if (deeper) return deeper;
  }
  return null;
}

export function getPathToNode(root: MindNode, targetId: string): MindNode[] {
  if (root.id === targetId) return [root];
  for (const child of root.children ?? []) {
    const sub = getPathToNode(child, targetId);
    if (sub.length > 0) return [root, ...sub];
  }
  return [];
}

export function isDescendant(ancestor: MindNode, candidateId: string): boolean {
  if (ancestor.id === candidateId) return true;
  for (const child of ancestor.children ?? []) {
    if (isDescendant(child, candidateId)) return true;
  }
  return false;
}

export function countNodes(root: MindNode): number {
  let total = 1;
  for (const child of root.children ?? []) {
    total += countNodes(child);
  }
  return total;
}

export function countDescendants(node: MindNode): number {
  return countNodes(node) - 1;
}

function chooseNextRootSide(root: MindNode): 'right' | 'left' {
  const children = root.children ?? [];
  let rightCount = 0;
  let leftCount = 0;
  children.forEach((child, idx) => {
    const side = child.side || (idx % 2 === 0 ? 'right' : 'left');
    if (side === 'left') leftCount++;
    else rightCount++;
  });
  return rightCount <= leftCount ? 'right' : 'left';
}

export function addChildNode(
  root: MindNode,
  parentId: string,
  text = '',
  explicitSide?: 'left' | 'right',
): { root: MindNode; newNodeId: string } {
  const newNodeId = generateNodeId();
  const isAddingToRoot = root.id === parentId;
  const side = isAddingToRoot ? explicitSide ?? chooseNextRootSide(root) : undefined;

  const newChild: MindNode = {
    id: newNodeId,
    text,
    ...(side ? { side } : {}),
    children: [],
  };

  const transform = (node: MindNode): MindNode => {
    if (node.id === parentId) {
      return {
        ...node,
        collapsed: false,
        children: [...(node.children ?? []), newChild],
      };
    }
    if (!node.children || node.children.length === 0) return node;
    return {
      ...node,
      children: node.children.map(transform),
    };
  };

  return { root: transform(root), newNodeId };
}

export function addSiblingNode(
  root: MindNode,
  targetId: string,
  position: 'after' | 'before' = 'after',
  text = '',
): { root: MindNode; newNodeId: string } {
  // Root cannot have siblings — gracefully add a child instead.
  if (root.id === targetId) {
    return addChildNode(root, root.id, text);
  }

  const found = findParent(root, targetId);
  if (!found) {
    return addChildNode(root, root.id, text);
  }

  const newNodeId = generateNodeId();
  const isDepthOne = found.parent.id === root.id;
  const side = isDepthOne ? chooseNextRootSide(root) : undefined;

  const newNode: MindNode = {
    id: newNodeId,
    text,
    ...(side ? { side } : {}),
    children: [],
  };

  const insertIndex = position === 'before' ? found.index : found.index + 1;

  const transform = (node: MindNode): MindNode => {
    if (node.id === found.parent.id) {
      const next = [...(node.children ?? [])];
      next.splice(insertIndex, 0, newNode);
      return { ...node, children: next };
    }
    if (!node.children || node.children.length === 0) return node;
    return { ...node, children: node.children.map(transform) };
  };

  return { root: transform(root), newNodeId };
}

export function updateNode(
  root: MindNode,
  nodeId: string,
  patch: Partial<MindNode>,
): MindNode {
  const transform = (node: MindNode): MindNode => {
    if (node.id === nodeId) {
      return { ...node, ...patch };
    }
    if (!node.children || node.children.length === 0) return node;
    return { ...node, children: node.children.map(transform) };
  };
  return transform(root);
}

export function deleteNode(
  root: MindNode,
  nodeId: string,
): { root: MindNode; fallbackSelectionId: string } {
  if (root.id === nodeId) {
    return { root, fallbackSelectionId: root.id };
  }
  const found = findParent(root, nodeId);
  if (!found) {
    return { root, fallbackSelectionId: root.id };
  }

  const siblings = found.parent.children ?? [];
  let fallbackSelectionId = found.parent.id;
  if (siblings.length > 1) {
    fallbackSelectionId =
      found.index > 0 ? siblings[found.index - 1].id : siblings[found.index + 1].id;
  }

  const transform = (node: MindNode): MindNode => {
    if (node.id === found.parent.id) {
      return {
        ...node,
        children: (node.children ?? []).filter((c) => c.id !== nodeId),
      };
    }
    if (!node.children || node.children.length === 0) return node;
    return { ...node, children: node.children.map(transform) };
  };

  return { root: transform(root), fallbackSelectionId };
}

export function toggleCollapseNode(root: MindNode, nodeId: string): MindNode {
  const target = findNode(root, nodeId);
  if (!target || !target.children || target.children.length === 0) return root;
  return updateNode(root, nodeId, { collapsed: !target.collapsed });
}

export function reorderSibling(root: MindNode, nodeId: string, delta: -1 | 1): MindNode {
  if (root.id === nodeId) return root;
  const found = findParent(root, nodeId);
  if (!found) return root;

  const siblings = [...(found.parent.children ?? [])];
  const nextIndex = found.index + delta;
  if (nextIndex < 0 || nextIndex >= siblings.length) return root;

  const [moved] = siblings.splice(found.index, 1);
  siblings.splice(nextIndex, 0, moved);

  return updateNode(root, found.parent.id, { children: siblings });
}

export function indentNode(root: MindNode, nodeId: string): MindNode {
  if (root.id === nodeId) return root;
  const found = findParent(root, nodeId);
  if (!found || found.index === 0) return root;

  const siblings = [...(found.parent.children ?? [])];
  const target = siblings[found.index];
  const prevSibling = siblings[found.index - 1];
  const cleanedTarget: MindNode = { ...target, side: undefined };

  siblings.splice(found.index, 1);
  const updatedPrev: MindNode = {
    ...prevSibling,
    collapsed: false,
    children: [...(prevSibling.children ?? []), cleanedTarget],
  };
  siblings[found.index - 1] = updatedPrev;

  return updateNode(root, found.parent.id, { children: siblings });
}

export function outdentNode(root: MindNode, nodeId: string): MindNode {
  if (root.id === nodeId) return root;
  const parentInfo = findParent(root, nodeId);
  if (!parentInfo || parentInfo.parent.id === root.id) return root;

  const grandInfo = findParent(root, parentInfo.parent.id);
  if (!grandInfo) return root;

  const moving = (parentInfo.parent.children ?? [])[parentInfo.index];
  const nextMoving: MindNode =
    grandInfo.parent.id === root.id
      ? { ...moving, side: parentInfo.parent.side || 'right' }
      : { ...moving, side: undefined };

  // Remove from parent, insert right after parent under grandparent.
  const withoutMoving = updateNode(root, parentInfo.parent.id, {
    children: (parentInfo.parent.children ?? []).filter((c) => c.id !== nodeId),
  });

  const grandNode = findNode(withoutMoving, grandInfo.parent.id);
  if (!grandNode) return root;
  const grandChildren = [...(grandNode.children ?? [])];
  grandChildren.splice(grandInfo.index + 1, 0, nextMoving);

  return updateNode(withoutMoving, grandInfo.parent.id, { children: grandChildren });
}

export function reparentNode(
  root: MindNode,
  dragId: string,
  targetParentId: string,
): MindNode {
  if (dragId === root.id || dragId === targetParentId) return root;
  const dragging = findNode(root, dragId);
  if (!dragging) return root;
  if (isDescendant(dragging, targetParentId)) return root;

  const currentParent = findParent(root, dragId);
  if (!currentParent || currentParent.parent.id === targetParentId) return root;

  const detached = updateNode(root, currentParent.parent.id, {
    children: (currentParent.parent.children ?? []).filter((c) => c.id !== dragId),
  });

  const nextDragging: MindNode =
    targetParentId === root.id
      ? { ...cloneNode(dragging), side: chooseNextRootSide(detached) }
      : { ...cloneNode(dragging), side: undefined };

  const targetNode = findNode(detached, targetParentId);
  if (!targetNode) return root;

  return updateNode(detached, targetParentId, {
    collapsed: false,
    children: [...(targetNode.children ?? []), nextDragging],
  });
}

export function duplicateBranch(
  root: MindNode,
  nodeId: string,
): { root: MindNode; newNodeId: string } {
  if (root.id === nodeId) return { root, newNodeId: root.id };
  const found = findParent(root, nodeId);
  if (!found) return { root, newNodeId: root.id };

  const source = (found.parent.children ?? [])[found.index];
  const cloned = cloneNodeWithFreshIds(source);
  const siblings = [...(found.parent.children ?? [])];
  siblings.splice(found.index + 1, 0, cloned);

  return {
    root: updateNode(root, found.parent.id, { children: siblings }),
    newNodeId: cloned.id,
  };
}

export function setAllCollapsed(root: MindNode, collapsed: boolean): MindNode {
  const walk = (node: MindNode, depth: number): MindNode => ({
    ...node,
    collapsed: depth > 0 && (node.children?.length ?? 0) > 0 ? collapsed : false,
    children: (node.children ?? []).map((c) => walk(c, depth + 1)),
  });
  return walk(root, 0);
}

export function searchNodes(root: MindNode, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: string[] = [];
  const walk = (node: MindNode) => {
    if (node.text.toLowerCase().includes(q)) {
      hits.push(node.id);
    }
    for (const c of node.children ?? []) walk(c);
  };
  walk(root);
  return hits;
}

export function expandPathToNode(root: MindNode, targetId: string): MindNode {
  const path = getPathToNode(root, targetId);
  if (path.length <= 1) return root;
  const idsToOpen = new Set(path.slice(0, -1).map((n) => n.id));
  const walk = (node: MindNode): MindNode => ({
    ...node,
    collapsed: idsToOpen.has(node.id) ? false : node.collapsed,
    children: (node.children ?? []).map(walk),
  });
  return walk(root);
}
