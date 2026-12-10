import type { LayoutType, MindNode } from '../types/mindmap';

const MAX_TREE_DEPTH = 256;

function safeChildren(node: MindNode | null | undefined): MindNode[] {
  if (!node || !Array.isArray(node.children)) return [];
  return node.children;
}

function resolveDepthOneSide(child: MindNode, index: number): 'left' | 'right' {
  if (child.side === 'left' || child.side === 'right') return child.side;
  return index % 2 === 0 ? 'right' : 'left';
}

function materialiseDepthOneSides(siblings: MindNode[]): MindNode[] {
  let changed = false;
  const next = siblings.map((child, idx) => {
    if (!child || typeof child !== 'object') return child;
    if (child.side === 'left' || child.side === 'right') return child;
    changed = true;
    return { ...child, side: resolveDepthOneSide(child, idx) };
  });
  return changed ? next : [...siblings];
}

export function generateNodeId(): string {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') {
    return `n_${c.randomUUID()}`;
  }
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return 'n_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function cloneNode(node: MindNode): MindNode {
  const ancestors = new Set<MindNode>();
  const walk = (n: MindNode, depth: number): MindNode => {
    if (depth >= MAX_TREE_DEPTH || ancestors.has(n)) {
      return { ...n, children: [] };
    }
    ancestors.add(n);
    const children: MindNode[] = [];
    for (const child of safeChildren(n)) {
      if (!child || typeof child !== 'object') continue;
      children.push(walk(child, depth + 1));
    }
    ancestors.delete(n);
    return {
      ...n,
      children,
    };
  };
  return walk(node, 0);
}

export function cloneNodeWithFreshIds(node: MindNode): MindNode {
  const ancestors = new Set<MindNode>();
  const walk = (n: MindNode, depth: number): MindNode => {
    if (depth >= MAX_TREE_DEPTH || ancestors.has(n)) {
      return { ...n, id: generateNodeId(), children: [] };
    }
    ancestors.add(n);
    const children: MindNode[] = [];
    for (const child of safeChildren(n)) {
      if (!child || typeof child !== 'object') continue;
      children.push(walk(child, depth + 1));
    }
    ancestors.delete(n);
    return {
      ...n,
      id: generateNodeId(),
      children,
    };
  };
  return walk(node, 0);
}

export function findNode(root: MindNode, id: string): MindNode | null {
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): MindNode | null => {
    if (!node || typeof node !== 'object' || visited.has(node)) return null;
    if (node.id === id) return node;
    if (depth >= MAX_TREE_DEPTH) return null;
    visited.add(node);
    for (const child of safeChildren(node)) {
      const hit = walk(child, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root, 0);
}

export function findParent(
  root: MindNode,
  targetId: string,
): { parent: MindNode; index: number } | null {
  const visited = new Set<MindNode>();
  const walk = (
    node: MindNode,
    depth: number,
  ): { parent: MindNode; index: number } | null => {
    if (!node || typeof node !== 'object' || visited.has(node) || depth >= MAX_TREE_DEPTH) {
      return null;
    }
    visited.add(node);
    const children = safeChildren(node);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child || typeof child !== 'object') continue;
      if (child.id === targetId) {
        return { parent: node, index: i };
      }
      const deeper = walk(child, depth + 1);
      if (deeper) return deeper;
    }
    return null;
  };
  return walk(root, 0);
}

export function getPathToNode(root: MindNode, targetId: string): MindNode[] {
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): MindNode[] => {
    if (!node || typeof node !== 'object' || visited.has(node)) return [];
    if (node.id === targetId) return [node];
    if (depth >= MAX_TREE_DEPTH) return [];
    visited.add(node);
    for (const child of safeChildren(node)) {
      const sub = walk(child, depth + 1);
      if (sub.length > 0) return [node, ...sub];
    }
    return [];
  };
  return walk(root, 0);
}

export function isDescendant(ancestor: MindNode, candidateId: string): boolean {
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): boolean => {
    if (!node || typeof node !== 'object' || visited.has(node)) return false;
    if (node.id === candidateId) return true;
    if (depth >= MAX_TREE_DEPTH) return false;
    visited.add(node);
    for (const child of safeChildren(node)) {
      if (walk(child, depth + 1)) return true;
    }
    return false;
  };
  return walk(ancestor, 0);
}

export function countNodes(root: MindNode): number {
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): number => {
    if (!node || typeof node !== 'object' || visited.has(node)) return 0;
    visited.add(node);
    let total = 1;
    if (depth >= MAX_TREE_DEPTH) return total;
    for (const child of safeChildren(node)) {
      total += walk(child, depth + 1);
    }
    return total;
  };
  return walk(root, 0);
}

export function countDescendants(node: MindNode): number {
  return Math.max(0, countNodes(node) - 1);
}

function chooseNextRootSide(root: MindNode): 'right' | 'left' {
  const children = safeChildren(root);
  let rightCount = 0;
  let leftCount = 0;
  children.forEach((child, idx) => {
    if (!child || typeof child !== 'object') return;
    const side = resolveDepthOneSide(child, idx);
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
): { root: MindNode; newNodeId: string; added: boolean } {
  if (!findNode(root, parentId)) {
    return { root, newNodeId: '', added: false };
  }

  const newNodeId = generateNodeId();
  const isAddingToRoot = root.id === parentId;
  const side = isAddingToRoot ? explicitSide ?? chooseNextRootSide(root) : undefined;

  const newChild: MindNode = {
    id: newNodeId,
    text,
    ...(side ? { side } : {}),
    children: [],
  };

  let added = false;
  const ancestors = new Set<MindNode>();
  const transform = (node: MindNode, depth: number): MindNode => {
    if (node.id === parentId) {
      added = true;
      return {
        ...node,
        collapsed: false,
        children: [...safeChildren(node), newChild],
      };
    }
    const children = safeChildren(node);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return node;
    }
    ancestors.add(node);
    let changed = false;
    const nextChildren = children.map((child) => {
      if (!child || typeof child !== 'object') return child;
      const updated = transform(child, depth + 1);
      if (updated !== child) changed = true;
      return updated;
    });
    ancestors.delete(node);
    if (!changed) return node;
    return {
      ...node,
      children: nextChildren,
    };
  };

  const nextRoot = transform(root, 0);
  if (!added) {
    return { root, newNodeId: '', added: false };
  }
  return { root: nextRoot, newNodeId, added: true };
}

export function addSiblingNode(
  root: MindNode,
  targetId: string,
  position: 'after' | 'before' = 'after',
  text = '',
  layout?: LayoutType,
): { root: MindNode; newNodeId: string } {
  // Root cannot have siblings — gracefully add a child instead.
  if (root.id === targetId) {
    const res = addChildNode(root, root.id, text);
    return { root: res.root, newNodeId: res.newNodeId };
  }

  const found = findParent(root, targetId);
  if (!found) {
    const res = addChildNode(root, root.id, text);
    return { root: res.root, newNodeId: res.newNodeId };
  }

  const newNodeId = generateNodeId();
  const isDepthOne = found.parent.id === root.id;
  const parentChildren = safeChildren(found.parent);

  let side: 'left' | 'right' | undefined;
  if (isDepthOne) {
    if (layout === 'mindmap') {
      side = resolveDepthOneSide(parentChildren[found.index], found.index);
    } else {
      side = chooseNextRootSide(root);
    }
  }

  const newNode: MindNode = {
    id: newNodeId,
    text,
    ...(side ? { side } : {}),
    children: [],
  };

  const insertIndex = position === 'before' ? found.index : found.index + 1;

  const ancestors = new Set<MindNode>();
  const transform = (node: MindNode, depth: number): MindNode => {
    if (node.id === found.parent.id) {
      const next =
        isDepthOne && layout === 'mindmap'
          ? materialiseDepthOneSides(safeChildren(node))
          : [...safeChildren(node)];
      next.splice(insertIndex, 0, newNode);
      return { ...node, children: next };
    }
    const children = safeChildren(node);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return node;
    }
    ancestors.add(node);
    let changed = false;
    const nextChildren = children.map((child) => {
      if (!child || typeof child !== 'object') return child;
      const updated = transform(child, depth + 1);
      if (updated !== child) changed = true;
      return updated;
    });
    ancestors.delete(node);
    if (!changed) return node;
    return { ...node, children: nextChildren };
  };

  return { root: transform(root, 0), newNodeId };
}

export function updateNode(
  root: MindNode,
  nodeId: string,
  patch: Partial<MindNode>,
): MindNode {
  const patchKeys = Object.keys(patch) as Array<keyof MindNode>;
  if (patchKeys.length === 0) return root;

  const ancestors = new Set<MindNode>();
  const transform = (node: MindNode, depth: number): MindNode => {
    if (node.id === nodeId) {
      let hasDiff = false;
      for (const key of patchKeys) {
        if (!Object.is(node[key], patch[key])) {
          hasDiff = true;
          break;
        }
      }
      return hasDiff ? { ...node, ...patch } : node;
    }
    const children = safeChildren(node);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return node;
    }
    ancestors.add(node);
    let changed = false;
    const nextChildren = children.map((child) => {
      if (!child || typeof child !== 'object') return child;
      const updated = transform(child, depth + 1);
      if (updated !== child) changed = true;
      return updated;
    });
    ancestors.delete(node);
    if (!changed) return node;
    return { ...node, children: nextChildren };
  };
  return transform(root, 0);
}

export function deleteNode(
  root: MindNode,
  nodeId: string,
  layout?: LayoutType,
): { root: MindNode; fallbackSelectionId: string } {
  if (root.id === nodeId) {
    return { root, fallbackSelectionId: root.id };
  }
  const found = findParent(root, nodeId);
  if (!found) {
    return { root, fallbackSelectionId: root.id };
  }

  const siblings = safeChildren(found.parent);
  const isDepthOneMindmap = layout === 'mindmap' && found.parent.id === root.id;
  let fallbackSelectionId = found.parent.id;

  if (isDepthOneMindmap) {
    const targetSide = resolveDepthOneSide(siblings[found.index], found.index);
    const sameSideIndices: number[] = [];
    for (let i = 0; i < siblings.length; i++) {
      const child = siblings[i];
      if (child && typeof child === 'object' && resolveDepthOneSide(child, i) === targetSide) {
        sameSideIndices.push(i);
      }
    }
    const pos = sameSideIndices.indexOf(found.index);
    if (pos > 0) {
      fallbackSelectionId = siblings[sameSideIndices[pos - 1]].id;
    } else if (pos !== -1 && pos + 1 < sameSideIndices.length) {
      fallbackSelectionId = siblings[sameSideIndices[pos + 1]].id;
    }
  } else if (siblings.length > 1) {
    fallbackSelectionId =
      found.index > 0 ? siblings[found.index - 1].id : siblings[found.index + 1].id;
  }

  const ancestors = new Set<MindNode>();
  const transform = (node: MindNode, depth: number): MindNode => {
    if (node.id === found.parent.id) {
      const baseChildren = isDepthOneMindmap
        ? materialiseDepthOneSides(safeChildren(node))
        : safeChildren(node);
      return {
        ...node,
        children: baseChildren.filter((c) => c && c.id !== nodeId),
      };
    }
    const children = safeChildren(node);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return node;
    }
    ancestors.add(node);
    let changed = false;
    const nextChildren = children.map((child) => {
      if (!child || typeof child !== 'object') return child;
      const updated = transform(child, depth + 1);
      if (updated !== child) changed = true;
      return updated;
    });
    ancestors.delete(node);
    if (!changed) return node;
    return { ...node, children: nextChildren };
  };

  return { root: transform(root, 0), fallbackSelectionId };
}

export function toggleCollapseNode(root: MindNode, nodeId: string): MindNode {
  const target = findNode(root, nodeId);
  if (!target || safeChildren(target).length === 0) return root;
  return updateNode(root, nodeId, { collapsed: !target.collapsed });
}

export function reorderSibling(
  root: MindNode,
  nodeId: string,
  delta: -1 | 1,
  layout?: LayoutType,
): MindNode {
  if (root.id === nodeId) return root;
  const found = findParent(root, nodeId);
  if (!found) return root;

  const rawSiblings = safeChildren(found.parent);

  if (layout === 'mindmap' && found.parent.id === root.id) {
    const targetSide = resolveDepthOneSide(rawSiblings[found.index], found.index);
    const sameSideIndices: number[] = [];
    for (let i = 0; i < rawSiblings.length; i++) {
      const child = rawSiblings[i];
      if (child && typeof child === 'object' && resolveDepthOneSide(child, i) === targetSide) {
        sameSideIndices.push(i);
      }
    }
    const pos = sameSideIndices.indexOf(found.index);
    const nextPos = pos + delta;
    if (pos === -1 || nextPos < 0 || nextPos >= sameSideIndices.length) return root;

    const swapIndex = sameSideIndices[nextPos];
    const siblings = materialiseDepthOneSides(rawSiblings);
    const tmp = siblings[found.index];
    siblings[found.index] = siblings[swapIndex];
    siblings[swapIndex] = tmp;

    return updateNode(root, found.parent.id, { children: siblings });
  }

  const siblings = [...rawSiblings];
  const nextIndex = found.index + delta;
  if (nextIndex < 0 || nextIndex >= siblings.length) return root;

  const [moved] = siblings.splice(found.index, 1);
  siblings.splice(nextIndex, 0, moved);

  return updateNode(root, found.parent.id, { children: siblings });
}

export function indentNode(
  root: MindNode,
  nodeId: string,
  layout?: LayoutType,
): MindNode {
  if (root.id === nodeId) return root;
  const found = findParent(root, nodeId);
  if (!found) return root;

  const rawSiblings = safeChildren(found.parent);
  const isDepthOneMindmap = layout === 'mindmap' && found.parent.id === root.id;

  let prevIndex = found.index - 1;
  if (isDepthOneMindmap) {
    const targetSide = resolveDepthOneSide(rawSiblings[found.index], found.index);
    prevIndex = -1;
    for (let i = found.index - 1; i >= 0; i--) {
      const candidate = rawSiblings[i];
      if (candidate && typeof candidate === 'object' && resolveDepthOneSide(candidate, i) === targetSide) {
        prevIndex = i;
        break;
      }
    }
  }

  if (prevIndex < 0) return root;

  const siblings = isDepthOneMindmap
    ? materialiseDepthOneSides(rawSiblings)
    : [...rawSiblings];
  const target = siblings[found.index];
  const prevSibling = siblings[prevIndex];
  const cleanedTarget: MindNode = { ...target, side: undefined };

  siblings.splice(found.index, 1);
  const updatedPrev: MindNode = {
    ...prevSibling,
    collapsed: false,
    children: [...safeChildren(prevSibling), cleanedTarget],
  };
  siblings[prevIndex] = updatedPrev;

  return updateNode(root, found.parent.id, { children: siblings });
}

export function outdentNode(root: MindNode, nodeId: string): MindNode {
  if (root.id === nodeId) return root;
  const parentInfo = findParent(root, nodeId);
  if (!parentInfo || parentInfo.parent.id === root.id) return root;

  const grandInfo = findParent(root, parentInfo.parent.id);
  if (!grandInfo) return root;

  const parentChildren = safeChildren(parentInfo.parent);
  const moving = parentChildren[parentInfo.index];
  if (!moving) return root;

  const movingToDepthOne = grandInfo.parent.id === root.id;
  const nextMoving: MindNode = movingToDepthOne
    ? { ...moving, side: resolveDepthOneSide(parentInfo.parent, grandInfo.index) }
    : { ...moving, side: undefined };

  // Remove from parent, insert right after parent under grandparent.
  const withoutMoving = updateNode(root, parentInfo.parent.id, {
    children: parentChildren.filter((c) => c && c.id !== nodeId),
  });

  const grandNode = findNode(withoutMoving, grandInfo.parent.id);
  if (!grandNode) return root;
  const grandChildren = movingToDepthOne
    ? materialiseDepthOneSides(safeChildren(grandNode))
    : [...safeChildren(grandNode)];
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

  const detachingFromRoot = currentParent.parent.id === root.id;
  const currentSiblings = detachingFromRoot
    ? materialiseDepthOneSides(safeChildren(currentParent.parent))
    : safeChildren(currentParent.parent);

  const detached = updateNode(root, currentParent.parent.id, {
    children: currentSiblings.filter((c) => c && c.id !== dragId),
  });

  const nextDragging: MindNode =
    targetParentId === root.id
      ? { ...cloneNode(dragging), side: chooseNextRootSide(detached) }
      : { ...cloneNode(dragging), side: undefined };

  const targetNode = findNode(detached, targetParentId);
  if (!targetNode) return root;

  return updateNode(detached, targetParentId, {
    collapsed: false,
    children: [...safeChildren(targetNode), nextDragging],
  });
}

export function duplicateBranch(
  root: MindNode,
  nodeId: string,
): { root: MindNode; newNodeId: string } {
  if (root.id === nodeId) return { root, newNodeId: root.id };
  const found = findParent(root, nodeId);
  if (!found) return { root, newNodeId: root.id };

  const rawSiblings = safeChildren(found.parent);
  const source = rawSiblings[found.index];
  if (!source) return { root, newNodeId: root.id };

  const isDepthOne = found.parent.id === root.id;
  const cloned = cloneNodeWithFreshIds(source);
  if (isDepthOne) {
    cloned.side = resolveDepthOneSide(source, found.index);
  }
  const siblings = isDepthOne ? materialiseDepthOneSides(rawSiblings) : [...rawSiblings];
  siblings.splice(found.index + 1, 0, cloned);

  return {
    root: updateNode(root, found.parent.id, { children: siblings }),
    newNodeId: cloned.id,
  };
}

export function setAllCollapsed(root: MindNode, collapsed: boolean): MindNode {
  const ancestors = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): MindNode => {
    const children = safeChildren(node);
    const nextCollapsed = depth > 0 && children.length > 0 ? collapsed : false;
    const collapsedChanged = Boolean(node.collapsed) !== nextCollapsed;

    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return collapsedChanged ? { ...node, collapsed: nextCollapsed } : node;
    }

    ancestors.add(node);
    let childChanged = false;
    const nextChildren = children.map((c) => {
      if (!c || typeof c !== 'object') return c;
      const next = walk(c, depth + 1);
      if (next !== c) childChanged = true;
      return next;
    });
    ancestors.delete(node);

    if (!collapsedChanged && !childChanged) return node;
    return {
      ...node,
      collapsed: nextCollapsed,
      children: childChanged ? nextChildren : children,
    };
  };
  return walk(root, 0);
}

export function searchNodes(root: MindNode, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: string[] = [];
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    const text = typeof node.text === 'string' ? node.text : '';
    if (text.toLowerCase().includes(q)) {
      hits.push(node.id);
    }
    if (depth >= MAX_TREE_DEPTH) return;
    for (const c of safeChildren(node)) walk(c, depth + 1);
  };
  walk(root, 0);
  return hits;
}

export function expandPathToNode(root: MindNode, targetId: string): MindNode {
  const path = getPathToNode(root, targetId);
  if (path.length <= 1) return root;
  const collapsedAncestors = path.slice(0, -1).filter((n) => n.collapsed === true);
  if (collapsedAncestors.length === 0) return root;

  const idsToOpen = new Set(collapsedAncestors.map((n) => n.id));
  const ancestors = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): MindNode => {
    const shouldOpen = idsToOpen.has(node.id) && node.collapsed === true;
    const children = safeChildren(node);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) {
      return shouldOpen ? { ...node, collapsed: false } : node;
    }
    ancestors.add(node);
    let childChanged = false;
    const nextChildren = children.map((c) => {
      if (!c || typeof c !== 'object') return c;
      const next = walk(c, depth + 1);
      if (next !== c) childChanged = true;
      return next;
    });
    ancestors.delete(node);
    if (!shouldOpen && !childChanged) return node;
    return {
      ...node,
      ...(shouldOpen ? { collapsed: false } : {}),
      children: childChanged ? nextChildren : children,
    };
  };
  return walk(root, 0);
}
