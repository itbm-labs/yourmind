import type {
  LayoutType,
  MindNode,
  NodeAttachment,
  NodeLink,
  NodeRelationship,
  RelationshipDirection,
} from '../types/mindmap';
import { generateDetailId, generateNodeId, generateRelationshipId } from './ids';

const MAX_TREE_DEPTH = 256;
const MAX_SEARCH_NODES = 25_000;

/**
 * Separator used to construct unique canvas/outline instance IDs for mirrored
 * descendants rendered beneath a linked (symlink) node, e.g. `n_link1::n_web1`.
 * Real MindNode IDs never contain this sequence.
 */
export const LINK_INSTANCE_SEP = '::';

function safeChildren(node: MindNode | null | undefined): MindNode[] {
  if (!node || !Array.isArray(node.children)) return [];
  return node.children;
}

function resolveDepthOneSide(child: MindNode, index: number): 'left' | 'right' {
  if (child.side === 'left' || child.side === 'right') return child.side;
  return index % 2 === 0 ? 'right' : 'left';
}

function materialiseDepthOneSides(siblings: MindNode[]): MindNode[] {
  return siblings.map((child, idx) =>
    child.side === 'left' || child.side === 'right'
      ? child
      : { ...child, side: resolveDepthOneSide(child, idx) },
  );
}

/** Indices of the depth-one siblings drawn on the same side as the one at `index`. */
function sameSideIndices(siblings: MindNode[], index: number): number[] {
  const side = resolveDepthOneSide(siblings[index], index);
  return siblings.flatMap((child, i) => (resolveDepthOneSide(child, i) === side ? [i] : []));
}

/**
 * Rebuilds the tree top-down, replacing each node with `visit(node, depth)`.
 * Untouched branches keep their identity so React and undo history can compare
 * by reference.
 */
function transformTree(
  root: MindNode,
  visit: (node: MindNode, depth: number) => MindNode,
): MindNode {
  const ancestors = new Set<MindNode>();
  const walk = (node: MindNode, depth: number): MindNode => {
    const next = visit(node, depth);
    const children = safeChildren(next);
    if (children.length === 0 || depth >= MAX_TREE_DEPTH || ancestors.has(node)) return next;

    ancestors.add(node);
    let changed = false;
    const nextChildren = children.map((child) => {
      const updated = walk(child, depth + 1);
      if (updated !== child) changed = true;
      return updated;
    });
    ancestors.delete(node);
    return changed ? { ...next, children: nextChildren } : next;
  };
  return walk(root, 0);
}

function cloneLinks(links?: NodeLink[], freshIds = false): NodeLink[] | undefined {
  if (!Array.isArray(links) || links.length === 0) return undefined;
  return links.map((l) => ({
    ...l,
    id: freshIds ? generateDetailId('lnk') : l.id,
  }));
}

function cloneAttachments(
  attachments?: NodeAttachment[],
  freshIds = false,
): NodeAttachment[] | undefined {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  return attachments.map((a) => ({
    ...a,
    id: freshIds ? generateDetailId('att') : a.id,
  }));
}

/** Overwrites the links and attachments on `target` with copies of those on `source`. */
function copyLinksAndAttachments(target: MindNode, source: MindNode, freshIds = false): void {
  const links = cloneLinks(source.links, freshIds);
  if (links) target.links = links;
  else delete target.links;

  const attachments = cloneAttachments(source.attachments, freshIds);
  if (attachments) target.attachments = attachments;
  else delete target.attachments;
}

function clearDetails(node: MindNode): void {
  delete node.note;
  delete node.links;
  delete node.attachments;
}

/**
 * Turns the alias node `alias` into a standalone node that owns the content of
 * `source`, keeping the alias's own ID, position, and collapsed state.
 */
function adoptCanonicalContent(
  alias: MindNode,
  source: MindNode,
  children: MindNode[],
  freshIds: boolean,
): MindNode {
  const out: MindNode = {
    ...alias,
    text: source.text,
    color: alias.color || source.color,
    shape: alias.shape || source.shape,
    children,
  };
  if (source.note) out.note = source.note;
  else delete out.note;
  copyLinksAndAttachments(out, source, freshIds);
  delete out.linkTo;
  return out;
}

export interface NodeDetailsSummary {
  hasNote: boolean;
  linkCount: number;
  attachmentCount: number;
  hasAny: boolean;
  noteSnippet: string;
}

function extractMarkdownSnippet(markdown: string | undefined, maxLen = 90): string {
  if (!markdown || typeof markdown !== 'string') return '';
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}\s+/gm, '')
    .replace(/^[ \t]*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^[ \t]*([-*+]|\d+\.)\s+/gm, '')
    .replace(/^[ \t]*>\s?/gm, '')
    .replace(/(\*\*|__|~~|\*|_)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1)}…` : stripped;
}

export function getNodeDetailsSummary(node: MindNode | null | undefined): NodeDetailsSummary {
  if (!node) {
    return { hasNote: false, linkCount: 0, attachmentCount: 0, hasAny: false, noteSnippet: '' };
  }
  const hasNote = typeof node.note === 'string' && node.note.trim().length > 0;
  const linkCount = Array.isArray(node.links) ? node.links.length : 0;
  const attachmentCount = Array.isArray(node.attachments) ? node.attachments.length : 0;
  return {
    hasNote,
    linkCount,
    attachmentCount,
    hasAny: hasNote || linkCount > 0 || attachmentCount > 0,
    noteSnippet: hasNote ? extractMarkdownSnippet(node.note) : '',
  };
}

// --- Instance ID & Linked-Node Helpers ---

export function isMirroredInstanceId(instanceId: string): boolean {
  return instanceId.includes(LINK_INSTANCE_SEP);
}

export function getInstanceLeafNodeId(instanceId: string): string {
  const idx = instanceId.lastIndexOf(LINK_INSTANCE_SEP);
  return idx >= 0 ? instanceId.slice(idx + LINK_INSTANCE_SEP.length) : instanceId;
}

export function getInstanceParentPrefix(instanceId: string): string {
  const idx = instanceId.lastIndexOf(LINK_INSTANCE_SEP);
  return idx >= 0 ? instanceId.slice(0, idx) : '';
}

export function getInstanceSegments(instanceId: string): string[] {
  return instanceId.split(LINK_INSTANCE_SEP).filter(Boolean);
}

export function composeChildInstanceId(
  parentInstanceId: string,
  childRealId: string,
  parentIsAlias: boolean,
): string {
  if (parentIsAlias || isMirroredInstanceId(parentInstanceId)) {
    return `${parentInstanceId}${LINK_INSTANCE_SEP}${childRealId}`;
  }
  return childRealId;
}

export function buildNodeIndex(root: MindNode): Map<string, MindNode> {
  const index = new Map<string, MindNode>();
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number) => {
    if (!node || typeof node !== 'object' || visited.has(node) || depth > MAX_TREE_DEPTH) return;
    visited.add(node);
    if (typeof node.id === 'string' && node.id.length > 0 && !index.has(node.id)) {
      index.set(node.id, node);
    }
    for (const child of safeChildren(node)) {
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return index;
}

export function resolveCanonicalNodeId(root: MindNode, instanceOrNodeId: string): string {
  const leafId = getInstanceLeafNodeId(instanceOrNodeId);
  const index = buildNodeIndex(root);
  let cur = index.get(leafId);
  if (!cur) return leafId;
  const seen = new Set<string>([cur.id]);
  while (cur.linkTo) {
    if (seen.has(cur.linkTo)) break;
    const next = index.get(cur.linkTo);
    if (!next) break;
    seen.add(next.id);
    cur = next;
  }
  return cur.id;
}

export function resolveCanonicalNode(root: MindNode, instanceOrNodeId: string): MindNode | null {
  const id = resolveCanonicalNodeId(root, instanceOrNodeId);
  return findNode(root, id);
}

export function findLinkedAliases(root: MindNode, canonicalId: string): MindNode[] {
  const out: MindNode[] = [];
  const visited = new Set<MindNode>();
  const walk = (node: MindNode, depth: number) => {
    if (!node || typeof node !== 'object' || visited.has(node) || depth > MAX_TREE_DEPTH) return;
    visited.add(node);
    if (node.linkTo === canonicalId) {
      out.push(node);
    }
    for (const child of safeChildren(node)) {
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

export function getLinkedSourceIds(root: MindNode): Set<string> {
  const sources = new Set<string>();
  const index = buildNodeIndex(root);
  for (const node of index.values()) {
    if (node.linkTo && index.has(node.linkTo)) {
      sources.add(node.linkTo);
    }
  }
  return sources;
}

/**
 * Returns all top-level peer IDs participating in a linked group: the canonical
 * source node followed by every alias node referencing it.
 */
export function getLinkedPeerIds(root: MindNode, instanceOrNodeId: string): string[] {
  const canonicalId = resolveCanonicalNodeId(root, instanceOrNodeId);
  const aliases = findLinkedAliases(root, canonicalId);
  if (aliases.length === 0) return [];
  return [canonicalId, ...aliases.map((a) => a.id)];
}

/**
 * Exact O(V + E) 3-colour DFS cycle detector over the combined directed graph of
 * parent->child edges and alias->linkTo edges.
 */
export function hasLinkGraphCycle(root: MindNode): boolean {
  const index = buildNodeIndex(root);
  // 0 = unvisited, 1 = visiting (on active stack), 2 = done
  const colour = new Map<string, number>();

  const dfs = (id: string): boolean => {
    const state = colour.get(id) ?? 0;
    if (state === 1) return true;
    if (state === 2) return false;
    colour.set(id, 1);

    const node = index.get(id);
    if (node) {
      if (node.linkTo && index.has(node.linkTo)) {
        if (dfs(node.linkTo)) return true;
      } else {
        for (const child of safeChildren(node)) {
          if (child?.id && dfs(child.id)) return true;
        }
      }
    }

    colour.set(id, 2);
    return false;
  };

  for (const id of index.keys()) {
    if ((colour.get(id) ?? 0) === 0) {
      if (dfs(id)) return true;
    }
  }
  return false;
}

export function wouldCreateLinkCycle(
  root: MindNode,
  sourceNodeId: string,
  targetParentInstanceId: string,
): boolean {
  const canonicalSourceId = resolveCanonicalNodeId(root, sourceNodeId);
  const targetParentCanonicalId = resolveCanonicalNodeId(root, targetParentInstanceId);
  if (!canonicalSourceId || canonicalSourceId === root.id) return true;
  if (canonicalSourceId === targetParentCanonicalId) return true;

  const index = buildNodeIndex(root);
  if (!index.has(canonicalSourceId) || !index.has(targetParentCanonicalId)) return true;

  // Check if canonicalSourceId can reach targetParentCanonicalId (or any segment of targetParentInstanceId)
  // via existing children + linkTo edges.
  const goals = new Set<string>([targetParentCanonicalId]);
  for (const seg of getInstanceSegments(targetParentInstanceId)) {
    goals.add(seg);
    goals.add(resolveCanonicalNodeId(root, seg));
  }

  const visited = new Set<string>();
  const canReach = (id: string): boolean => {
    if (goals.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    const node = index.get(id);
    if (!node) return false;
    if (node.linkTo && index.has(node.linkTo)) {
      return canReach(node.linkTo);
    }
    for (const child of safeChildren(node)) {
      if (child?.id && canReach(child.id)) return true;
    }
    return false;
  };

  return canReach(canonicalSourceId);
}

/**
 * Sanitises all `linkTo` references inside `root` (mutates/returns a clean clone):
 * flattens chains, removes dangling/root/cyclic links, clears stored children on
 * link aliases, and syncs cached `text` from canonical targets.
 */
export function sanitiseLinksInTree(root: MindNode): MindNode {
  const cloned = cloneNode(root);
  const byId = new Map<string, MindNode>();
  const order: MindNode[] = [];

  const indexWalk = (n: MindNode, depth: number) => {
    if (!n || depth > MAX_TREE_DEPTH) return;
    byId.set(n.id, n);
    order.push(n);
    for (const c of safeChildren(n)) {
      indexWalk(c, depth + 1);
    }
  };
  indexWalk(cloned, 0);

  delete cloned.linkTo;
  const origLinks = new Map<string, string>();
  for (const n of order) {
    if (n.id !== cloned.id && typeof n.linkTo === 'string' && n.linkTo.trim() !== '') {
      origLinks.set(n.id, n.linkTo.trim());
    }
    delete n.linkTo;
  }
  if (origLinks.size === 0) return cloned;

  const rawTargets = new Map<string, string>();
  for (const n of order) {
    const start = origLinks.get(n.id);
    if (!start) continue;
    let cur = start;
    const seen = new Set<string>([n.id]);
    while (true) {
      if (seen.has(cur)) {
        cur = '';
        break;
      }
      seen.add(cur);
      const target = byId.get(cur);
      if (!target || target.id === cloned.id) {
        cur = '';
        break;
      }
      const next = origLinks.get(target.id);
      if (!next) break;
      cur = next;
    }
    if (cur) rawTargets.set(n.id, cur);
  }

  const canReach = (fromId: string, goalId: string, visited: Set<string>): boolean => {
    if (fromId === goalId) return true;
    if (visited.has(fromId)) return false;
    visited.add(fromId);
    const node = byId.get(fromId);
    if (!node) return false;
    if (node.linkTo) {
      return canReach(node.linkTo, goalId, visited);
    }
    for (const c of safeChildren(node)) {
      if (canReach(c.id, goalId, visited)) return true;
    }
    return false;
  };

  for (const n of order) {
    const targetId = rawTargets.get(n.id);
    if (!targetId) continue;
    const target = byId.get(targetId);
    if (!target || target.id === n.id || target.linkTo) continue;
    if (canReach(target.id, n.id, new Set())) continue;
    n.linkTo = target.id;
    n.text = target.text;
    clearDetails(n);
    n.children = [];
  }

  return cloned;
}

// --- Core Clone & Query Operations ---

export function cloneNode(node: MindNode): MindNode {
  const ancestors = new Set<MindNode>();
  const walk = (n: MindNode, depth: number): MindNode => {
    const out: MindNode = { ...n, children: [] };
    copyLinksAndAttachments(out, n);
    if (depth < MAX_TREE_DEPTH && !ancestors.has(n)) {
      ancestors.add(n);
      out.children = safeChildren(n).map((child) => walk(child, depth + 1));
      ancestors.delete(n);
    }
    return out;
  };
  return walk(node, 0);
}

/**
 * Deep-clones `node` with brand-new IDs. Any `linkTo` pointers targeting nodes
 * inside the cloned subtree are remapped to the new IDs; external `linkTo`
 * pointers are preserved only when `existingRoot` contains their target.
 */
function cloneNodeWithFreshIds(
  node: MindNode,
  existingRoot?: MindNode,
): { node: MindNode; idMap: Map<string, string> } {
  const idMap = new Map<string, string>();
  for (const id of buildNodeIndex(node).keys()) {
    idMap.set(id, generateNodeId());
  }
  const existingIndex = existingRoot ? buildNodeIndex(existingRoot) : null;

  const refresh = (n: MindNode): void => {
    n.id = idMap.get(n.id) ?? generateNodeId();
    if (n.linkTo) {
      const remapped = idMap.get(n.linkTo);
      if (remapped) n.linkTo = remapped;
      else if (existingIndex && !existingIndex.has(n.linkTo)) delete n.linkTo;
    }
    if (n.linkTo) clearDetails(n);
    else copyLinksAndAttachments(n, n, true);
    safeChildren(n).forEach(refresh);
  };

  const cloned = cloneNode(node);
  refresh(cloned);
  return { node: cloned, idMap };
}

/**
 * Materialises a standalone snapshot of `node` (resolving its own `linkTo` if
 * it is an alias) suitable for copying to the clipboard or independent paste.
 */
export function snapshotSubtreeForCopy(root: MindNode, instanceOrNodeId: string): MindNode | null {
  const canonical = resolveCanonicalNode(root, instanceOrNodeId);
  if (!canonical) return null;
  const index = buildNodeIndex(root);
  const active = new Set<string>();

  const walk = (n: MindNode, depth: number): MindNode => {
    const out: MindNode = { ...n, children: [] };
    if (n.linkTo) {
      // Keep links nested inside a larger branch, along with their cached label.
      const target = index.get(n.linkTo);
      if (target && !active.has(target.id)) out.text = target.text;
      else delete out.linkTo;
      clearDetails(out);
      return out;
    }
    copyLinksAndAttachments(out, n);
    if (depth < MAX_TREE_DEPTH) {
      active.add(n.id);
      out.children = safeChildren(n).map((child) => walk(child, depth + 1));
      active.delete(n.id);
    }
    return out;
  };

  return walk(canonical, 0);
}

/**
 * Copies the content behind every link in `subtree` that points outside it, so that the branch can
 * be pasted where those nodes do not exist.
 */
export function snapshotLinkedSources(root: MindNode, subtree: MindNode): Map<string, MindNode> {
  const own = buildNodeIndex(subtree);
  const sources = new Map<string, MindNode>();
  const collect = (branch: MindNode) => {
    for (const { linkTo } of buildNodeIndex(branch).values()) {
      if (!linkTo || own.has(linkTo) || sources.has(linkTo)) continue;
      const source = snapshotSubtreeForCopy(root, linkTo);
      if (!source) continue;
      sources.set(linkTo, source);
      collect(source);
    }
  };
  collect(subtree);
  return sources;
}

/**
 * Gives the links in `subtree` that would have no target in `root` their own content. The first link
 * to each missing node takes over its content from `sources`, and later ones link to the first.
 * If `subtree` is from another map, every link that points outside it counts as missing.
 */
function adoptMissingSources(
  subtree: MindNode,
  root: MindNode,
  sources: Map<string, MindNode>,
  sameMap: boolean,
): MindNode {
  // Copies of a map share node IDs, so an ID that matches in another map can be unrelated content.
  const existing = sameMap ? buildNodeIndex(root) : new Map<string, MindNode>();
  const present = new Set(buildNodeIndex(subtree).keys());
  const adoptedBy = new Map<string, string>();

  const walk = (node: MindNode, depth: number): MindNode => {
    const { linkTo } = node;
    if (depth >= MAX_TREE_DEPTH) return node;
    if (!linkTo || existing.has(linkTo) || present.has(linkTo)) {
      return { ...node, children: safeChildren(node).map((child) => walk(child, depth + 1)) };
    }
    const adopter = adoptedBy.get(linkTo);
    if (adopter) return { ...node, linkTo: adopter };
    const source = sources.get(linkTo);
    if (!source) return { ...node, linkTo: undefined };

    adoptedBy.set(linkTo, node.id);
    // Two sources can contain the same branch. Give the second copy its own IDs.
    const sourceIds = [...buildNodeIndex(source).keys()].filter((id) => id !== source.id);
    const branch = sourceIds.some((id) => present.has(id) || existing.has(id))
      ? cloneNodeWithFreshIds(source).node
      : source;
    for (const child of safeChildren(branch)) {
      for (const id of buildNodeIndex(child).keys()) present.add(id);
    }
    return walk(adoptCanonicalContent(node, source, safeChildren(branch), true), depth);
  };
  return walk(subtree, 0);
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

/**
 * Counts all expanded descendants under `node`, traversing through any nested
 * `linkTo` references using `index` with cycle protection.
 */
export function countExpandedDescendants(
  node: MindNode,
  index: Map<string, MindNode>,
  ancestors: Set<string> = new Set(),
): number {
  const walk = (cur: MindNode, depth: number, active: Set<string>): number => {
    if (!cur || depth >= MAX_TREE_DEPTH) return 0;
    const canonical = cur.linkTo ? index.get(cur.linkTo) ?? cur : cur;
    if (active.has(canonical.id)) return 0;
    const kids = safeChildren(canonical);
    if (kids.length === 0) return 0;
    active.add(canonical.id);
    let total = 0;
    for (const child of kids) {
      total += 1 + walk(child, depth + 1, active);
    }
    active.delete(canonical.id);
    return total;
  };
  return walk(node, 0, new Set(ancestors));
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

// --- Tree Mutations ---

export function addChildNode(
  root: MindNode,
  parentId: string,
  text = '',
): { root: MindNode; newNodeId: string; added: boolean } {
  const parent = findNode(root, parentId);
  if (!parent) return { root, newNodeId: '', added: false };

  const newChild: MindNode = {
    id: generateNodeId(),
    text,
    ...(parentId === root.id ? { side: chooseNextRootSide(root) } : {}),
    children: [],
  };
  return {
    root: updateNode(root, parentId, {
      collapsed: false,
      children: [...safeChildren(parent), newChild],
    }),
    newNodeId: newChild.id,
    added: true,
  };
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

  const isDepthOne = found.parent.id === root.id;
  const keepSide = isDepthOne && layout === 'mindmap';
  const siblings = safeChildren(found.parent);

  let side: 'left' | 'right' | undefined;
  if (keepSide) side = resolveDepthOneSide(siblings[found.index], found.index);
  else if (isDepthOne) side = chooseNextRootSide(root);

  const newNode: MindNode = {
    id: generateNodeId(),
    text,
    ...(side ? { side } : {}),
    children: [],
  };
  const nextSiblings = keepSide ? materialiseDepthOneSides(siblings) : [...siblings];
  nextSiblings.splice(position === 'before' ? found.index : found.index + 1, 0, newNode);

  return {
    root: updateNode(root, found.parent.id, { children: nextSiblings }),
    newNodeId: newNode.id,
  };
}

export function updateNode(
  root: MindNode,
  nodeId: string,
  patch: Partial<MindNode>,
): MindNode {
  const patchKeys = Object.keys(patch) as Array<keyof MindNode>;
  if (patchKeys.length === 0) return root;

  return transformTree(root, (node) => {
    if (node.id === nodeId) {
      return patchKeys.some((key) => !Object.is(node[key], patch[key]))
        ? { ...node, ...patch }
        : node;
    }
    // Keep the cached label on linked aliases in step with their source.
    if (patch.text !== undefined && node.linkTo === nodeId && node.text !== patch.text) {
      return { ...node, text: patch.text };
    }
    return node;
  });
}

/**
 * Deletes `nodeId` from `root`. If the deleted node (or any descendant inside
 * the deleted subtree) is the canonical source for surviving linked aliases
 * elsewhere in the map, the first surviving alias is promoted to take ownership
 * of the subtree and all remaining aliases are retargeted to it so no linked
 * content is ever lost or orphaned.
 */
export function deleteNode(
  root: MindNode,
  nodeId: string,
  layout?: LayoutType,
): {
  root: MindNode;
  fallbackSelectionId: string;
  promotedAliasIds?: string[];
  promotedFromTo?: Map<string, string>;
} {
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
    const sameSide = sameSideIndices(siblings, found.index);
    const pos = sameSide.indexOf(found.index);
    if (pos > 0) {
      fallbackSelectionId = siblings[sameSide[pos - 1]].id;
    } else if (pos + 1 < sameSide.length) {
      fallbackSelectionId = siblings[sameSide[pos + 1]].id;
    }
  } else if (siblings.length > 1) {
    fallbackSelectionId =
      found.index > 0 ? siblings[found.index - 1].id : siblings[found.index + 1].id;
  }

  // Collect all canonical nodes inside the doomed subtree so any surviving
  // aliases elsewhere in the map can be cleanly promoted.
  const doomedNodes = buildNodeIndex(siblings[found.index]);

  // Find surviving aliases (outside doomedNodes) referencing any canonical node in doomedNodes.
  const survivingAliasesBySource = new Map<string, string[]>();
  const scanSurvivors = (n: MindNode, depth: number) => {
    if (!n || depth > MAX_TREE_DEPTH || doomedNodes.has(n.id)) return;
    if (n.linkTo && doomedNodes.has(n.linkTo)) {
      const list = survivingAliasesBySource.get(n.linkTo) ?? [];
      list.push(n.id);
      survivingAliasesBySource.set(n.linkTo, list);
    }
    for (const c of safeChildren(n)) scanSurvivors(c, depth + 1);
  };
  scanSurvivors(root, 0);

  // Plan promotions: first surviving alias becomes canonical; rest retarget to it.
  const promotions = new Map<string, MindNode>(); // aliasId -> canonical source node to adopt
  const retargets = new Map<string, string>(); // aliasId -> new canonical source ID
  const promotedAliasIds: string[] = [];
  const promotedFromTo = new Map<string, string>();

  for (const [sourceId, aliasIds] of survivingAliasesBySource.entries()) {
    const sourceNode = doomedNodes.get(sourceId);
    if (!sourceNode || sourceNode.linkTo || aliasIds.length === 0) continue;
    const primaryAliasId = aliasIds[0];
    promotions.set(primaryAliasId, sourceNode);
    promotedAliasIds.push(primaryAliasId);
    promotedFromTo.set(sourceId, primaryAliasId);
    for (let i = 1; i < aliasIds.length; i++) {
      retargets.set(aliasIds[i], primaryAliasId);
    }
  }

  let nextRoot = transformTree(root, (node) => {
    let current = node;
    const promotedFrom = promotions.get(node.id);
    if (promotedFrom) {
      const children = safeChildren(promotedFrom).map((c) => cloneNode(c));
      current = adoptCanonicalContent(node, promotedFrom, children, false);
    } else if (retargets.has(node.id)) {
      current = { ...node, linkTo: retargets.get(node.id) };
    }
    if (current.id !== found.parent.id) return current;

    const children = isDepthOneMindmap
      ? materialiseDepthOneSides(safeChildren(current))
      : safeChildren(current);
    return { ...current, children: children.filter((c) => c.id !== nodeId) };
  });
  if (promotedAliasIds.length > 0) {
    nextRoot = sanitiseLinksInTree(nextRoot);
  }
  return { root: nextRoot, fallbackSelectionId, promotedAliasIds, promotedFromTo };
}

export function toggleCollapseNode(root: MindNode, nodeId: string): MindNode {
  const leafId = getInstanceLeafNodeId(nodeId);
  const target = findNode(root, leafId);
  if (!target) return root;
  const canonical = resolveCanonicalNode(root, leafId);
  const hasKids = safeChildren(canonical ?? target).length > 0;
  if (!hasKids) return root;
  return updateNode(root, leafId, { collapsed: !target.collapsed });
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
    const sameSide = sameSideIndices(rawSiblings, found.index);
    const pos = sameSide.indexOf(found.index);
    const nextPos = pos + delta;
    if (nextPos < 0 || nextPos >= sameSide.length) return root;

    const swapIndex = sameSide[nextPos];
    const siblings = materialiseDepthOneSides(rawSiblings);
    [siblings[found.index], siblings[swapIndex]] = [siblings[swapIndex], siblings[found.index]];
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

  const candidates = isDepthOneMindmap
    ? sameSideIndices(rawSiblings, found.index)
    : rawSiblings.map((_, i) => i);
  const prevIndex = candidates[candidates.indexOf(found.index) - 1] ?? -1;
  if (prevIndex < 0) return root;

  const siblings = isDepthOneMindmap
    ? materialiseDepthOneSides(rawSiblings)
    : [...rawSiblings];
  const target = siblings[found.index];
  const prevSibling = siblings[prevIndex];

  // If the previous sibling is a linked alias, indent into its canonical node instead.
  if (prevSibling.linkTo) {
    return reparentNode(root, target.id, prevSibling.id);
  }

  const cleanedTarget: MindNode = { ...target, side: undefined };
  siblings.splice(found.index, 1);
  const updatedPrev: MindNode = {
    ...prevSibling,
    collapsed: false,
    children: [...safeChildren(prevSibling), cleanedTarget],
  };
  siblings[prevIndex] = updatedPrev;

  const candidate = updateNode(root, found.parent.id, { children: siblings });
  if (hasLinkGraphCycle(candidate)) return root;
  return candidate;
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
    children: parentChildren.filter((c) => c.id !== nodeId),
  });

  const grandNode = findNode(withoutMoving, grandInfo.parent.id);
  if (!grandNode) return root;
  const grandChildren = movingToDepthOne
    ? materialiseDepthOneSides(safeChildren(grandNode))
    : [...safeChildren(grandNode)];
  grandChildren.splice(grandInfo.index + 1, 0, nextMoving);

  const candidate = updateNode(withoutMoving, grandInfo.parent.id, { children: grandChildren });
  if (hasLinkGraphCycle(candidate)) return root;
  return candidate;
}

export function reparentNode(
  root: MindNode,
  dragInstanceId: string,
  targetParentInstanceId: string,
): MindNode {
  const dragId = getInstanceLeafNodeId(dragInstanceId);
  const targetParentId = resolveCanonicalNodeId(root, targetParentInstanceId);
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
    children: currentSiblings.filter((c) => c.id !== dragId),
  });

  const nextDragging: MindNode =
    targetParentId === root.id
      ? { ...cloneNode(dragging), side: chooseNextRootSide(detached) }
      : { ...cloneNode(dragging), side: undefined };

  const targetNode = findNode(detached, targetParentId);
  if (!targetNode) return root;

  let candidate = updateNode(detached, targetParentId, {
    collapsed: false,
    children: [...safeChildren(targetNode), nextDragging],
  });

  // Also uncollapse the target alias head if the user dropped onto a collapsed linked node.
  const targetLeafId = getInstanceLeafNodeId(targetParentInstanceId);
  if (targetLeafId !== targetParentId) {
    candidate = updateNode(candidate, targetLeafId, { collapsed: false });
  }

  if (hasLinkGraphCycle(candidate)) return root;
  return candidate;
}

export function duplicateBranch(
  root: MindNode,
  nodeId: string,
): { root: MindNode; newNodeId: string } {
  const leafId = getInstanceLeafNodeId(nodeId);
  if (root.id === leafId) return { root, newNodeId: root.id };
  const found = findParent(root, leafId);
  if (!found) return { root, newNodeId: root.id };

  const rawSiblings = safeChildren(found.parent);
  const source = rawSiblings[found.index];
  if (!source) return { root, newNodeId: root.id };

  const isDepthOne = found.parent.id === root.id;
  const { node: cloned } = cloneNodeWithFreshIds(source, root);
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

// --- Copy, Paste, and Linked-Duplicate Operations ---

/**
 * Appends `child` beneath the canonical node behind `parentInstanceId`, opening
 * both that node and the alias it was reached through.
 */
function attachChild(
  root: MindNode,
  parentInstanceId: string,
  child: MindNode,
): { root: MindNode; newInstanceId: string } | null {
  const parentLeaf = findNode(root, getInstanceLeafNodeId(parentInstanceId));
  const target = resolveCanonicalNode(root, parentInstanceId);
  if (!target) return null;

  const placed: MindNode = { ...child };
  if (target.id === root.id) placed.side = chooseNextRootSide(root);
  else delete placed.side;

  let nextRoot = updateNode(root, target.id, {
    collapsed: false,
    children: [...safeChildren(target), placed],
  });
  if (parentLeaf && parentLeaf.id !== target.id && parentLeaf.collapsed) {
    nextRoot = updateNode(nextRoot, parentLeaf.id, { collapsed: false });
  }
  return {
    root: nextRoot,
    newInstanceId: composeChildInstanceId(
      parentInstanceId,
      child.id,
      Boolean(parentLeaf?.linkTo),
    ),
  };
}

export function pasteSubtreeAsChild(
  root: MindNode,
  parentInstanceId: string,
  subtree: MindNode,
  { preserveIds = false, sameMap = true, linkedSources = new Map<string, MindNode>() } = {},
): {
  root: MindNode;
  newNodeId: string;
  newInstanceId: string;
  added: boolean;
  /** The new ID of each pasted node, by the ID that it had in `subtree`. */
  idMap: Map<string, string>;
} {
  const existingIndex = buildNodeIndex(root);
  const complete = adoptMissingSources(subtree, root, linkedSources, sameMap);
  const ids = [...buildNodeIndex(complete).keys()];
  const { node: cloned, idMap } =
    preserveIds && !ids.some((id) => existingIndex.has(id))
      ? { node: cloneNode(complete), idMap: new Map(ids.map((id) => [id, id])) }
      : cloneNodeWithFreshIds(complete, root);

  const attached = attachChild(root, parentInstanceId, cloned);
  if (!attached) return { root, newNodeId: '', newInstanceId: '', added: false, idMap };

  return {
    // Links inside the pasted subtree can create a cycle in the destination.
    root: hasLinkGraphCycle(attached.root) ? sanitiseLinksInTree(attached.root) : attached.root,
    newNodeId: cloned.id,
    newInstanceId: attached.newInstanceId,
    added: true,
    idMap,
  };
}

export function pasteNodesAsChildren(
  root: MindNode,
  parentInstanceId: string,
  nodes: MindNode[],
): { root: MindNode; firstInstanceId: string; addedCount: number } {
  let curRoot = root;
  let firstInstanceId = '';
  let addedCount = 0;

  for (const node of nodes) {
    const res = pasteSubtreeAsChild(curRoot, parentInstanceId, node);
    if (res.added) {
      curRoot = res.root;
      if (!firstInstanceId) firstInstanceId = res.newInstanceId;
      addedCount++;
    }
  }
  return { root: curRoot, firstInstanceId, addedCount };
}

export function pasteLinkedNodeAsChild(
  root: MindNode,
  parentInstanceId: string,
  sourceNodeId: string,
): {
  root: MindNode;
  newNodeId: string;
  newInstanceId: string;
  added: boolean;
  error?: string;
} {
  const fail = (error: string) => ({
    root,
    newNodeId: '',
    newInstanceId: '',
    added: false,
    error,
  });

  const source = resolveCanonicalNode(root, sourceNodeId);
  if (!source) return fail('Original node no longer exists in this map');
  if (source.id === root.id) return fail('Cannot link the central root node inside itself');
  if (wouldCreateLinkCycle(root, source.id, parentInstanceId)) {
    return fail('Cannot create a circular link');
  }

  const alias: MindNode = {
    id: generateNodeId(),
    text: source.text,
    linkTo: source.id,
    children: [],
  };
  const attached = attachChild(root, parentInstanceId, alias);
  if (!attached) return fail('Target node not found');
  if (hasLinkGraphCycle(attached.root)) return fail('Cannot create a circular link');

  return {
    root: attached.root,
    newNodeId: alias.id,
    newInstanceId: attached.newInstanceId,
    added: true,
  };
}

/**
 * Converts a linked alias node into an independent standalone deep copy of its
 * canonical target (retaining its own ID, position, side, and collapsed state).
 */
export function unlinkNode(root: MindNode, aliasInstanceOrNodeId: string): MindNode {
  const leafId = getInstanceLeafNodeId(aliasInstanceOrNodeId);
  const alias = findNode(root, leafId);
  if (!alias?.linkTo) return root;
  const canonical = resolveCanonicalNode(root, leafId);
  if (!canonical || canonical.id === alias.id) {
    return updateNode(root, leafId, { linkTo: undefined });
  }

  const children = safeChildren(cloneNodeWithFreshIds(canonical, root).node);
  return transformTree(root, (node) =>
    node.id === leafId ? adoptCanonicalContent(node, canonical, children, true) : node,
  );
}

/**
 * Serialises a node subtree (expanding linked aliases safely) to indented
 * Markdown text suitable for copying to the system clipboard.
 */
export function nodeToMarkdownText(node: MindNode, root?: MindNode): string {
  const index = root ? buildNodeIndex(root) : buildNodeIndex(node);
  const lines: string[] = [];

  const walk = (cur: MindNode, depth: number, active: Set<string>) => {
    if (!cur || depth > MAX_TREE_DEPTH) return;
    const canonical = cur.linkTo ? index.get(cur.linkTo) ?? cur : cur;
    const label = (canonical.text || '').replace(/\n+/g, ' ').trim() || 'Untitled';
    lines.push(depth === 0 ? label : `${'  '.repeat(depth - 1)}- ${label}`);
    if (active.has(canonical.id)) return;
    active.add(canonical.id);
    for (const child of safeChildren(canonical)) {
      walk(child, depth + 1, active);
    }
    active.delete(canonical.id);
  };

  walk(node, 0, new Set());
  return lines.join('\n');
}

/**
 * Parses plain text or indented bullet lines from the OS clipboard into one or
 * more `MindNode` trees that can be pasted as children of a node.
 */
export function parseClipboardTextToNodes(rawText: string): MindNode[] {
  const rawLines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (rawLines.length === 0) return [];

  if (rawLines.length === 1) {
    const clean = rawLines[0].trim().replace(/^[-*+]\s+/, '').trim();
    if (!clean) return [];
    return [{ id: generateNodeId(), text: clean, children: [] }];
  }

  // A bullet sits one step below an unbulleted line at the same indent, so a branch
  // copied by `nodeToMarkdownText` (plain title, then bullets) keeps its hierarchy.
  const parsed: Array<{ level: number; text: string }> = [];
  for (const line of rawLines) {
    let indent = 0;
    let i = 0;
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
      indent += line[i] === '\t' ? 2 : 1;
      i++;
    }
    const content = line.slice(i);
    const isBullet = /^[-*+]\s+/.test(content);
    const text = content.replace(/^[-*+]\s+/, '').trim();
    if (!text) continue;
    parsed.push({ level: indent * 2 + (isBullet ? 1 : 0), text });
  }
  if (parsed.length === 0) return [];

  const roots: MindNode[] = [];
  const stack: Array<{ level: number; node: MindNode }> = [];

  for (const entry of parsed) {
    const node: MindNode = { id: generateNodeId(), text: entry.text, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= entry.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      const parent = stack[stack.length - 1].node;
      parent.children = [...safeChildren(parent), node];
    }
    stack.push({ level: entry.level, node });
  }
  return roots;
}

// --- Collapse / Expand & Search ---

export function setAllCollapsed(root: MindNode, collapsed: boolean): MindNode {
  const index = buildNodeIndex(root);
  return transformTree(root, (node, depth) => {
    const canonical = node.linkTo ? index.get(node.linkTo) ?? node : node;
    const hasChildren = safeChildren(canonical).length > 0;
    const nextCollapsed = depth > 0 && hasChildren ? collapsed : false;
    return Boolean(node.collapsed) === nextCollapsed ? node : { ...node, collapsed: nextCollapsed };
  });
}

/**
 * Searches all nodes (including expanded linked occurrences, notes, links, and attachment names)
 * and returns canvas-compatible instance IDs for every match.
 */
export function searchNodes(root: MindNode, query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const index = buildNodeIndex(root);
  const hits: string[] = [];
  let visitedCount = 0;

  const matchesNodeDetails = (canonical: MindNode): boolean => {
    const text = typeof canonical.text === 'string' ? canonical.text : '';
    if (text.toLowerCase().includes(q)) return true;
    if (typeof canonical.note === 'string' && canonical.note.toLowerCase().includes(q)) {
      return true;
    }
    if (Array.isArray(canonical.links)) {
      for (const l of canonical.links) {
        if (
          (typeof l.title === 'string' && l.title.toLowerCase().includes(q)) ||
          (typeof l.url === 'string' && l.url.toLowerCase().includes(q))
        ) {
          return true;
        }
      }
    }
    if (Array.isArray(canonical.attachments)) {
      for (const a of canonical.attachments) {
        if (typeof a.name === 'string' && a.name.toLowerCase().includes(q)) {
          return true;
        }
      }
    }
    return false;
  };

  const walk = (
    node: MindNode,
    instanceId: string,
    depth: number,
    inAlias: boolean,
    activeCanonical: Set<string>,
  ) => {
    if (!node || typeof node !== 'object' || depth > MAX_TREE_DEPTH || visitedCount >= MAX_SEARCH_NODES) {
      return;
    }
    visitedCount++;
    const isAlias = Boolean(node.linkTo && index.has(node.linkTo));
    const canonical = isAlias ? index.get(node.linkTo!)! : node;
    if (matchesNodeDetails(canonical)) {
      hits.push(instanceId);
    }
    if (activeCanonical.has(canonical.id)) return;
    activeCanonical.add(canonical.id);
    const nextInAlias = inAlias || isAlias;
    for (const c of safeChildren(canonical)) {
      const childInstanceId = nextInAlias ? `${instanceId}${LINK_INSTANCE_SEP}${c.id}` : c.id;
      walk(c, childInstanceId, depth + 1, nextInAlias, activeCanonical);
    }
    activeCanonical.delete(canonical.id);
  };

  walk(root, root.id, 0, false, new Set());
  return hits;
}

export function expandPathToNode(root: MindNode, targetInstanceId: string): MindNode {
  const segments = getInstanceSegments(targetInstanceId);
  if (segments.length === 0) return root;

  const idsToOpen = new Set<string>();
  const index = buildNodeIndex(root);

  // Open all collapsed ancestors of the primary real segment (segments[0]).
  const topPath = getPathToNode(root, segments[0]);
  for (let i = 0; i < topPath.length - 1; i++) {
    if (topPath[i].collapsed) idsToOpen.add(topPath[i].id);
  }

  // If targeting a mirrored descendant (e.g. n_link1::n_web1), also uncollapse
  // each alias head along the instance chain and any collapsed ancestors inside its canonical target.
  for (let s = 0; s < segments.length - 1; s++) {
    const segNode = index.get(segments[s]);
    if (!segNode) continue;
    if (segNode.collapsed) idsToOpen.add(segNode.id);
    const canonical = segNode.linkTo ? index.get(segNode.linkTo) : segNode;
    if (canonical) {
      const innerPath = getPathToNode(canonical, segments[s + 1]);
      for (let i = 0; i < innerPath.length - 1; i++) {
        if (innerPath[i].collapsed) idsToOpen.add(innerPath[i].id);
      }
    }
  }

  if (idsToOpen.size === 0) return root;
  return transformTree(root, (node) =>
    idsToOpen.has(node.id) && node.collapsed ? { ...node, collapsed: false } : node,
  );
}

/**
 * Toggles a GFM task-list checkbox (`- [ ]` <-> `- [x]`) on the specified 0-based line
 * of a Markdown string, returning the updated Markdown.
 */
export function toggleMarkdownTaskLine(markdown: string, lineIndex: number): string {
  const lines = markdown.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return markdown;
  const line = lines[lineIndex];
  const updated = line.replace(
    /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/,
    (_, prefix: string, mark: string, suffix: string) =>
      `${prefix}${mark.toLowerCase() === 'x' ? ' ' : 'x'}${suffix}`,
  );
  if (updated === line) return markdown;
  lines[lineIndex] = updated;
  return lines.join('\n');
}

// --- Cross-Node Relationship Operations ---

export function addRelationship(
  relationships: NodeRelationship[] | undefined,
  root: MindNode,
  fromNodeId: string,
  toNodeId: string,
  opts?: { label?: string; direction?: RelationshipDirection; color?: string },
): {
  relationships: NodeRelationship[];
  relationship: NodeRelationship | null;
  existed: boolean;
} {
  const list = Array.isArray(relationships) ? relationships : [];
  const fromId = getInstanceLeafNodeId(fromNodeId);
  const toId = getInstanceLeafNodeId(toNodeId);
  if (!fromId || !toId || fromId === toId) {
    return { relationships: list, relationship: null, existed: false };
  }
  const index = buildNodeIndex(root);
  if (!index.has(fromId) || !index.has(toId)) {
    return { relationships: list, relationship: null, existed: false };
  }

  // If an identical directional link already exists, surface it instead of stacking duplicates.
  const existing = list.find((r) => r.fromId === fromId && r.toId === toId);
  if (existing) {
    return { relationships: list, relationship: existing, existed: true };
  }

  const label = opts?.label?.trim() || undefined;
  const rel: NodeRelationship = {
    id: generateRelationshipId(),
    fromId,
    toId,
    ...(label ? { label } : {}),
    direction: opts?.direction ?? 'forward',
    ...(opts?.color ? { color: opts.color } : {}),
  };
  return { relationships: [...list, rel], relationship: rel, existed: false };
}

export function updateRelationship(
  relationships: NodeRelationship[] | undefined,
  id: string,
  patch: Partial<Pick<NodeRelationship, 'label' | 'direction' | 'color' | 'curveOffset' | 'fromId' | 'toId'>>,
): NodeRelationship[] | undefined {
  if (!Array.isArray(relationships) || relationships.length === 0) return relationships;
  let changed = false;
  const next = relationships.map((rel) => {
    if (rel.id !== id) return rel;
    const updated: NodeRelationship = { ...rel };
    if ('label' in patch) {
      const cleaned = typeof patch.label === 'string' ? patch.label.trim().slice(0, 160) : '';
      if (cleaned) updated.label = cleaned;
      else delete updated.label;
    }
    if ('direction' in patch && patch.direction) {
      updated.direction = patch.direction;
    }
    if ('color' in patch) {
      const col = typeof patch.color === 'string' ? patch.color.trim() : '';
      if (col) updated.color = col;
      else delete updated.color;
    }
    if ('curveOffset' in patch) {
      const off =
        typeof patch.curveOffset === 'number' && Number.isFinite(patch.curveOffset)
          ? Math.round(Math.max(-600, Math.min(600, patch.curveOffset)) * 10) / 10
          : 0;
      if (off !== 0) updated.curveOffset = off;
      else delete updated.curveOffset;
    }
    if ('fromId' in patch && patch.fromId) {
      updated.fromId = patch.fromId;
    }
    if ('toId' in patch && patch.toId) {
      updated.toId = patch.toId;
    }
    if (
      updated.label !== rel.label ||
      updated.direction !== rel.direction ||
      updated.color !== rel.color ||
      updated.curveOffset !== rel.curveOffset ||
      updated.fromId !== rel.fromId ||
      updated.toId !== rel.toId
    ) {
      changed = true;
      return updated;
    }
    return rel;
  });
  return changed ? next : relationships;
}

/** Arrow glyph for a connection, read from its `fromId` node to its `toId` node. */
export function relationshipArrow(direction: RelationshipDirection | undefined): string {
  switch (direction) {
    case 'both':
      return '↔';
    case 'none':
      return '—';
    case 'backward':
      return '←';
    default:
      return '→';
  }
}

/** The direction as read from the other end of the connection. */
export function reverseDirection(
  direction: RelationshipDirection | undefined,
): RelationshipDirection {
  if (direction === 'both' || direction === 'none') return direction;
  return direction === 'backward' ? 'forward' : 'backward';
}

export function reverseRelationship(
  relationships: NodeRelationship[] | undefined,
  id: string,
): NodeRelationship[] | undefined {
  if (!Array.isArray(relationships) || relationships.length === 0) return relationships;
  let changed = false;
  const next = relationships.map((rel) => {
    if (rel.id !== id) return rel;
    changed = true;
    // Swapping the endpoints alone turns the arrow round, for 'backward' links too.
    return {
      ...rel,
      fromId: rel.toId,
      toId: rel.fromId,
      ...(rel.curveOffset ? { curveOffset: -rel.curveOffset } : {}),
    };
  });
  return changed ? next : relationships;
}

export function deleteRelationship(
  relationships: NodeRelationship[] | undefined,
  id: string,
): NodeRelationship[] | undefined {
  if (!Array.isArray(relationships) || relationships.length === 0) return relationships;
  const next = relationships.filter((rel) => rel.id !== id);
  if (next.length === relationships.length) return relationships;
  return next.length > 0 ? next : undefined;
}

/**
 * Removes relationships whose endpoints no longer exist in `root`, optionally
 * remapping promoted symlink IDs first so links survive canonical deletion.
 */
export function pruneRelationships(
  relationships: NodeRelationship[] | undefined,
  root: MindNode,
  remapIds?: Map<string, string>,
): NodeRelationship[] | undefined {
  if (!Array.isArray(relationships) || relationships.length === 0) return undefined;
  const index = buildNodeIndex(root);
  let changed = false;
  const out: NodeRelationship[] = [];

  for (const rel of relationships) {
    const nextFrom = remapIds?.get(rel.fromId) ?? rel.fromId;
    const nextTo = remapIds?.get(rel.toId) ?? rel.toId;
    if (nextFrom !== rel.fromId || nextTo !== rel.toId) {
      changed = true;
    }
    if (!nextFrom || !nextTo || nextFrom === nextTo || !index.has(nextFrom) || !index.has(nextTo)) {
      changed = true;
      continue;
    }
    out.push(
      nextFrom === rel.fromId && nextTo === rel.toId
        ? rel
        : { ...rel, fromId: nextFrom, toId: nextTo },
    );
  }

  if (!changed) return relationships;
  return out.length > 0 ? out : undefined;
}

/**
 * Adds back the connections of a branch that was cut and then pasted into `root`. `idMap` gives the
 * new ID of each pasted node. A connection to a node outside the branch returns only if the branch
 * kept its IDs, so that a second paste does not connect its copy to the same nodes again.
 */
export function restoreRelationships(
  current: NodeRelationship[] | undefined,
  cut: NodeRelationship[],
  root: MindNode,
  idMap: Map<string, string>,
): NodeRelationship[] | undefined {
  const index = buildNodeIndex(root);
  const usedIds = new Set(current?.map((rel) => rel.id));
  const restored: NodeRelationship[] = [];
  for (const rel of cut) {
    const fromId = idMap.get(rel.fromId);
    const toId = idMap.get(rel.toId);
    const isMove = fromId === rel.fromId || toId === rel.toId;
    if (isMove) {
      // Deleting a linked node can hand its connections to a linked copy, which then keeps them.
      if (usedIds.has(rel.id) || !index.has(rel.fromId) || !index.has(rel.toId)) continue;
      restored.push(rel);
    } else if (fromId && toId) {
      restored.push({ ...rel, id: generateRelationshipId(), fromId, toId });
    }
  }
  return restored.length > 0 ? [...(current ?? []), ...restored] : current;
}

export function findRelationshipsForNode(
  relationships: NodeRelationship[] | undefined,
  nodeId: string,
): NodeRelationship[] {
  if (!Array.isArray(relationships) || relationships.length === 0) return [];
  const leafId = getInstanceLeafNodeId(nodeId);
  return relationships.filter((r) => r.fromId === leafId || r.toId === leafId);
}
