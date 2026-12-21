import type {
  FontFamily,
  LayoutType,
  LineStyle,
  MapSettings,
  MindNode,
  NodeShape,
} from '../types/mindmap';
import { getActivePalette, getFontCssStack, sanitiseHexColor } from './themes';
import {
  LINK_INSTANCE_SEP,
  buildNodeIndex,
  countExpandedDescendants,
  getNodeDetailsSummary,
  type NodeDetailsSummary,
} from './treeOps';

const MAX_LAYOUT_DEPTH = 256;
const MAX_LAYOUT_NODES = 25_000;
const FALLBACK_COLOR = '#0d8a78';

const VALID_LAYOUTS = new Set<LayoutType>([
  'mindmap',
  'right-tree',
  'left-tree',
  'org-down',
  'org-up',
  'radial',
]);

const VALID_SHAPES = new Set<Exclude<NodeShape, 'auto'>>(['pill', 'round', 'box', 'text']);

export type NodeLinkRole = 'none' | 'source' | 'alias' | 'alias-descendant';

export interface PositionedNode {
  node: MindNode;
  id: string;
  realNodeId: string;
  canonicalId: string;
  linkRole: NodeLinkRole;
  linkGroupId: string | null;
  linkCount: number;
  details: NodeDetailsSummary;
  detailClusterWidth: number;
  collapsed: boolean;
  parentId: string | null;
  depth: number;
  side: 'left' | 'right' | 'center';
  color: string;
  resolvedShape: Exclude<NodeShape, 'auto'>;
  x: number; // left edge in world coordinates
  y: number; // top edge in world coordinates
  w: number;
  h: number;
  cx: number; // centre x
  cy: number; // centre y
  hiddenCount: number;
  hasChildren: boolean;
  lines: string[];
  fontSize: number;
  fontWeight: number;
}

export interface PositionedEdge {
  id: string;
  fromId: string;
  toId: string;
  color: string;
  path: string;
  strokeWidth: number;
  isLinked: boolean;
}

export interface LayoutBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export type Bounds = Pick<LayoutBounds, 'minX' | 'minY' | 'maxX' | 'maxY'>;

export function unionBounds(a: Bounds, b: Bounds | null): Bounds {
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export interface LayoutResult {
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  nodeMap: Map<string, PositionedNode>;
  bounds: LayoutBounds;
}

let measureCanvas: HTMLCanvasElement | null = null;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCanvas) {
    measureCanvas = document.createElement('canvas');
  }
  const ctx = measureCanvas.getContext('2d');
  return ctx && typeof ctx.measureText === 'function' ? ctx : null;
}

function resolveShape(node: MindNode, depth: number): Exclude<NodeShape, 'auto'> {
  if (node.shape && node.shape !== 'auto' && VALID_SHAPES.has(node.shape)) {
    return node.shape;
  }
  if (depth === 0) return 'round';
  if (depth === 1) return 'pill';
  return 'round';
}

function estimateDetailClusterWidth(details: NodeDetailsSummary): number {
  if (!details.hasAny) return 0;
  let items = 0;
  let width = 8; // subtle spacing between label and icon cluster
  if (details.hasNote) {
    width += 20;
    items++;
  }
  if (details.linkCount > 0) {
    width += details.linkCount > 1 ? 30 : 20;
    items++;
  }
  if (details.attachmentCount > 0) {
    width += details.attachmentCount > 1 ? 30 : 20;
    items++;
  }
  if (items > 1) width += (items - 1) * 3;
  return width;
}

interface MeasuredBox {
  w: number;
  h: number;
  lines: string[];
  fontSize: number;
  fontWeight: number;
  resolvedShape: Exclude<NodeShape, 'auto'>;
  detailClusterWidth: number;
}

/**
 * Splits an overlong unbroken word (e.g. a URL or long CJK run) into
 * code-point-safe chunks that each fit within `maxW`.
 */
function breakLongWord(
  word: string,
  maxW: number,
  measureText: (s: string) => number,
): string[] {
  if (measureText(word) <= maxW) return [word];
  const chars = Array.from(word);
  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let lo = 1;
    let hi = chars.length - start;
    let best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const slice = chars.slice(start, start + mid).join('');
      if (measureText(slice) <= maxW) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    chunks.push(chars.slice(start, start + best).join(''));
    start += best;
  }
  return chunks;
}

function measureNodeBox(
  node: MindNode,
  depth: number,
  font: FontFamily,
  hasLinkBadge = false,
  details?: NodeDetailsSummary,
): MeasuredBox {
  const fontSize = depth === 0 ? 18 : depth === 1 ? 14.5 : 13.5;
  const fontWeight = depth === 0 ? 700 : depth === 1 ? 600 : 500;
  const lineHeight = Math.round(fontSize * 1.38);
  const padX = (depth === 0 ? 26 : depth === 1 ? 20 : 14) + (hasLinkBadge ? 10 : 0);
  const padY = depth === 0 ? 14 : depth === 1 ? 10 : 8;
  const maxTextW = depth === 0 ? 250 : 220;
  const minW = depth === 0 ? 128 : depth === 1 ? 82 : 66;
  const resolvedShape = resolveShape(node, depth);
  const detailClusterWidth = details ? estimateDetailClusterWidth(details) : 0;

  const safeText = typeof node.text === 'string' ? node.text : '';
  const rawText = safeText.trim().length > 0 ? safeText : 'New idea';
  const paragraphs = rawText.split('\n');
  const ctx = getMeasureCtx();
  const fontCss = `${fontWeight} ${fontSize}px ${getFontCssStack(font)}`;
  if (ctx) {
    ctx.font = fontCss;
  }

  const measureText = (s: string): number => {
    if (ctx) return ctx.measureText(s).width;
    let approx = 0;
    for (const ch of s) {
      const cp = ch.codePointAt(0) ?? 0;
      approx += cp > 0x2e7f ? fontSize * 0.98 : fontSize * 0.56;
    }
    return approx;
  };

  const lines: string[] = [];
  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (trimmedPara.length === 0) {
      lines.push('');
      continue;
    }
    const words = trimmedPara.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (current) {
        const candidate = `${current} ${word}`;
        if (measureText(candidate) <= maxTextW) {
          current = candidate;
          continue;
        }
        lines.push(current);
        current = '';
      }

      if (measureText(word) <= maxTextW) {
        current = word;
      } else {
        const chunks = breakLongWord(word, maxTextW, measureText);
        for (let i = 0; i < chunks.length - 1; i++) {
          lines.push(chunks[i]);
        }
        current = chunks[chunks.length - 1] ?? '';
      }
    }
    if (current) lines.push(current);
  }
  if (lines.length === 0) lines.push('New idea');

  let maxLineW = 0;
  for (const line of lines) {
    maxLineW = Math.max(maxLineW, measureText(line));
  }

  const w = Math.max(
    minW,
    Math.ceil(Math.min(maxTextW + 14, maxLineW) + padX * 2 + detailClusterWidth),
  );
  const h = Math.max(depth === 0 ? 50 : depth === 1 ? 38 : 34, lines.length * lineHeight + padY * 2);

  return { w, h, lines, fontSize, fontWeight, resolvedShape, detailClusterWidth };
}

interface InternalNode {
  node: MindNode;
  id: string;
  realNodeId: string;
  canonicalId: string;
  linkRole: NodeLinkRole;
  linkGroupId: string | null;
  linkCount: number;
  details: NodeDetailsSummary;
  collapsed: boolean;
  parentId: string | null;
  depth: number;
  side: 'left' | 'right' | 'center';
  color: string;
  box: MeasuredBox;
  children: InternalNode[];
  hiddenCount: number;
  hasChildren: boolean;
  // Computed layout coordinates (centre)
  cx: number;
  cy: number;
  subtreeSpan: number;
  leafWeight: number;
}

function buildInternalTree(
  root: MindNode,
  settings: MapSettings,
  isDark: boolean,
  resolvedLayout: LayoutType,
  fullRoot: MindNode = root,
): InternalNode {
  const palette = getActivePalette(settings, isDark);
  const fallbackColor = sanitiseHexColor(palette[0], FALLBACK_COLOR) || FALLBACK_COLOR;
  const nodeIndex = buildNodeIndex(fullRoot);

  // Count incoming aliases per canonical source node across the full map.
  const aliasCounts = new Map<string, number>();
  for (const n of nodeIndex.values()) {
    if (n.linkTo && nodeIndex.has(n.linkTo)) {
      aliasCounts.set(n.linkTo, (aliasCounts.get(n.linkTo) ?? 0) + 1);
    }
  }

  const rootCanonical = root?.linkTo ? nodeIndex.get(root.linkTo) ?? root : root;
  const rootColor = sanitiseHexColor(root?.color || rootCanonical?.color, fallbackColor);
  const canonicalAncestors = new Set<string>();
  let nodeCount = 0;

  const build = (
    node: MindNode,
    instanceId: string,
    parentId: string | null,
    depth: number,
    inheritedColor: string,
    side: 'left' | 'right' | 'center',
    branchIndex: number,
    insideAlias: boolean,
    enclosingGroupId: string | null,
  ): InternalNode => {
    nodeCount++;

    const realNodeId =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : `node_${nodeCount}`;
    const isDirectAlias = Boolean(node.linkTo && nodeIndex.has(node.linkTo));
    const canonicalNode = isDirectAlias ? nodeIndex.get(node.linkTo!)! : node;
    const canonicalId =
      typeof canonicalNode.id === 'string' && canonicalNode.id.length > 0
        ? canonicalNode.id
        : realNodeId;

    const incomingAliases = aliasCounts.get(canonicalId) ?? 0;
    let linkRole: NodeLinkRole = 'none';
    if (isDirectAlias) {
      linkRole = 'alias';
    } else if (insideAlias) {
      linkRole = 'alias-descendant';
    } else if (incomingAliases > 0) {
      linkRole = 'source';
    }

    const linkGroupId =
      linkRole === 'alias' || linkRole === 'source'
        ? canonicalId
        : insideAlias
          ? incomingAliases > 0
            ? canonicalId
            : enclosingGroupId
          : null;
    const linkCount =
      linkRole === 'alias' || linkRole === 'source' ? 1 + incomingAliases : 0;

    const effectiveColorOverride = node.color || canonicalNode.color;
    let color = inheritedColor;
    if (depth === 0) {
      color = sanitiseHexColor(effectiveColorOverride, rootColor);
    } else if (depth === 1) {
      const branchDefault = sanitiseHexColor(
        palette[branchIndex % palette.length],
        fallbackColor,
      );
      color = sanitiseHexColor(effectiveColorOverride, branchDefault);
    } else {
      color = sanitiseHexColor(effectiveColorOverride, inheritedColor);
    }

    const displayNode: MindNode = {
      ...canonicalNode,
      id: realNodeId,
      side: node.side,
      color: effectiveColorOverride,
      shape: node.shape || canonicalNode.shape,
      collapsed: node.collapsed,
      ...(isDirectAlias ? { linkTo: node.linkTo } : {}),
    };

    const isCycle = canonicalAncestors.has(canonicalId);
    const rawChildren =
      !isCycle && Array.isArray(canonicalNode.children)
        ? canonicalNode.children.filter((c): c is MindNode => Boolean(c && typeof c === 'object'))
        : [];
    const hasChildren = rawChildren.length > 0;
    const isCollapsed = Boolean(node.collapsed && hasChildren);
    const visibleChildren = isCollapsed || depth >= MAX_LAYOUT_DEPTH ? [] : rawChildren;

    const children: InternalNode[] = [];
    if (visibleChildren.length > 0) {
      canonicalAncestors.add(canonicalId);
      const nextInsideAlias = insideAlias || isDirectAlias;
      const nextGroupId = isDirectAlias ? canonicalId : enclosingGroupId;

      for (let idx = 0; idx < visibleChildren.length; idx++) {
        if (nodeCount >= MAX_LAYOUT_NODES) break;
        const child = visibleChildren[idx];
        const childRealId =
          typeof child.id === 'string' && child.id.length > 0
            ? child.id
            : `node_${nodeCount + 1}`;
        const childInstanceId = nextInsideAlias
          ? `${instanceId}${LINK_INSTANCE_SEP}${childRealId}`
          : childRealId;

        let childSide = side;
        if (depth === 0) {
          if (resolvedLayout === 'right-tree') childSide = 'right';
          else if (resolvedLayout === 'left-tree') childSide = 'left';
          else if (resolvedLayout === 'mindmap') {
            childSide =
              child.side === 'left' || child.side === 'right'
                ? child.side
                : idx % 2 === 0
                  ? 'right'
                  : 'left';
          } else {
            childSide = 'center';
          }
        }
        children.push(
          build(
            child,
            childInstanceId,
            instanceId,
            depth + 1,
            color,
            childSide,
            depth === 0 ? idx : branchIndex,
            nextInsideAlias,
            nextGroupId,
          ),
        );
      }
      canonicalAncestors.delete(canonicalId);
    }

    const hiddenCount = isCollapsed
      ? countExpandedDescendants(canonicalNode, nodeIndex, canonicalAncestors)
      : 0;
    const details = getNodeDetailsSummary(displayNode);

    return {
      node: displayNode,
      id: instanceId,
      realNodeId,
      canonicalId,
      linkRole,
      linkGroupId,
      linkCount,
      details,
      collapsed: isCollapsed,
      parentId,
      depth,
      side,
      color,
      box: measureNodeBox(
        displayNode,
        depth,
        settings?.font ?? 'inter',
        linkRole === 'alias' || linkRole === 'source',
        details,
      ),
      children,
      hiddenCount,
      hasChildren,
      cx: 0,
      cy: 0,
      subtreeSpan: 0,
      leafWeight: 1,
    };
  };

  const rootInstanceId = typeof root?.id === 'string' && root.id.length > 0 ? root.id : 'root';
  return build(root, rootInstanceId, null, 0, rootColor, 'center', 0, false, null);
}

// --- Horizontal Tree Helpers (Mind map both sides, Right tree, Left tree) ---

const H_GAP_ROOT = 68;
const H_GAP_BRANCH = 48;
const V_GAP_SIBLING = 14;
const V_GAP_TOP_BRANCH = 24;

function computeVerticalSpan(
  n: InternalNode,
  depth = 0,
  visited = new Set<InternalNode>(),
): number {
  if (visited.has(n) || depth >= MAX_LAYOUT_DEPTH) {
    n.subtreeSpan = n.box.h;
    return n.subtreeSpan;
  }
  visited.add(n);
  if (n.children.length === 0) {
    n.subtreeSpan = n.box.h;
    return n.subtreeSpan;
  }
  const gap = n.depth === 0 ? V_GAP_TOP_BRANCH : V_GAP_SIBLING;
  let total = 0;
  for (let i = 0; i < n.children.length; i++) {
    total += computeVerticalSpan(n.children[i], depth + 1, visited);
    if (i > 0) total += gap;
  }
  n.subtreeSpan = Math.max(n.box.h, total);
  return n.subtreeSpan;
}

function assignHorizontalBranch(
  n: InternalNode,
  anchorEdgeX: number,
  topY: number,
  dir: 1 | -1,
  depth = 0,
  visited = new Set<InternalNode>(),
): void {
  if (visited.has(n) || depth > MAX_LAYOUT_DEPTH) return;
  visited.add(n);

  n.cx = dir === 1 ? anchorEdgeX + n.box.w / 2 : anchorEdgeX - n.box.w / 2;
  n.cy = topY + n.subtreeSpan / 2;

  if (n.children.length === 0) return;
  const gap = V_GAP_SIBLING;
  const childrenTotal =
    n.children.reduce((acc, c) => acc + c.subtreeSpan, 0) + gap * (n.children.length - 1);
  let cursorY = n.cy - childrenTotal / 2;
  const nextEdgeX =
    dir === 1
      ? n.cx + n.box.w / 2 + H_GAP_BRANCH
      : n.cx - n.box.w / 2 - H_GAP_BRANCH;

  for (const child of n.children) {
    assignHorizontalBranch(child, nextEdgeX, cursorY, dir, depth + 1, visited);
    cursorY += child.subtreeSpan + gap;
  }
}

function layoutHorizontal(root: InternalNode, mode: 'mindmap' | 'right-tree' | 'left-tree'): void {
  root.cx = 0;
  root.cy = 0;

  const rightKids: InternalNode[] = [];
  const leftKids: InternalNode[] = [];

  for (const child of root.children) {
    if (mode === 'right-tree') rightKids.push(child);
    else if (mode === 'left-tree') leftKids.push(child);
    else if (child.side === 'left') leftKids.push(child);
    else rightKids.push(child);
  }

  const placeGroup = (kids: InternalNode[], dir: 1 | -1) => {
    if (kids.length === 0) return;
    for (const child of kids) {
      computeVerticalSpan(child);
    }
    const gap = V_GAP_TOP_BRANCH;
    const totalH = kids.reduce((acc, c) => acc + c.subtreeSpan, 0) + gap * (kids.length - 1);
    let cursorY = -totalH / 2;
    const startEdgeX =
      dir === 1
        ? root.cx + root.box.w / 2 + H_GAP_ROOT
        : root.cx - root.box.w / 2 - H_GAP_ROOT;

    for (const child of kids) {
      assignHorizontalBranch(child, startEdgeX, cursorY, dir);
      cursorY += child.subtreeSpan + gap;
    }
  };

  placeGroup(rightKids, 1);
  placeGroup(leftKids, -1);
}

// --- Vertical Org Chart Helpers (Org down & Org up) ---

const ORG_H_GAP = 22;
const ORG_V_GAP_ROOT = 68;
const ORG_V_GAP_BRANCH = 54;

function computeHorizontalSpan(
  n: InternalNode,
  depth = 0,
  visited = new Set<InternalNode>(),
): number {
  if (visited.has(n) || depth >= MAX_LAYOUT_DEPTH) {
    n.subtreeSpan = n.box.w;
    return n.subtreeSpan;
  }
  visited.add(n);
  if (n.children.length === 0) {
    n.subtreeSpan = n.box.w;
    return n.subtreeSpan;
  }
  let total = 0;
  for (let i = 0; i < n.children.length; i++) {
    total += computeHorizontalSpan(n.children[i], depth + 1, visited);
    if (i > 0) total += ORG_H_GAP;
  }
  n.subtreeSpan = Math.max(n.box.w, total);
  return n.subtreeSpan;
}

function assignVerticalSubtree(
  n: InternalNode,
  leftX: number,
  anchorEdgeY: number,
  dirY: 1 | -1,
  depth = 0,
  visited = new Set<InternalNode>(),
): void {
  if (visited.has(n) || depth > MAX_LAYOUT_DEPTH) return;
  visited.add(n);

  n.cx = leftX + n.subtreeSpan / 2;
  n.cy = dirY === 1 ? anchorEdgeY + n.box.h / 2 : anchorEdgeY - n.box.h / 2;

  if (n.children.length === 0) return;
  const childrenTotal =
    n.children.reduce((acc, c) => acc + c.subtreeSpan, 0) + ORG_H_GAP * (n.children.length - 1);
  let cursorX = n.cx - childrenTotal / 2;
  const vGap = n.depth === 0 ? ORG_V_GAP_ROOT : ORG_V_GAP_BRANCH;
  const nextEdgeY =
    dirY === 1 ? n.cy + n.box.h / 2 + vGap : n.cy - n.box.h / 2 - vGap;

  for (const child of n.children) {
    assignVerticalSubtree(child, cursorX, nextEdgeY, dirY, depth + 1, visited);
    cursorX += child.subtreeSpan + ORG_H_GAP;
  }
}

function layoutOrgChart(root: InternalNode, dirY: 1 | -1): void {
  computeHorizontalSpan(root);
  root.cx = 0;
  root.cy = 0;
  if (root.children.length === 0) return;

  const childrenTotal =
    root.children.reduce((acc, c) => acc + c.subtreeSpan, 0) +
    ORG_H_GAP * (root.children.length - 1);
  let cursorX = -childrenTotal / 2;
  const nextEdgeY =
    dirY === 1
      ? root.box.h / 2 + ORG_V_GAP_ROOT
      : -root.box.h / 2 - ORG_V_GAP_ROOT;

  for (const child of root.children) {
    assignVerticalSubtree(child, cursorX, nextEdgeY, dirY);
    cursorX += child.subtreeSpan + ORG_H_GAP;
  }
}

// --- Radial Layout ---

function computeLeafWeights(
  n: InternalNode,
  depth = 0,
  visited = new Set<InternalNode>(),
): number {
  if (visited.has(n) || depth >= MAX_LAYOUT_DEPTH) {
    n.leafWeight = 1;
    return 1;
  }
  visited.add(n);
  if (n.children.length === 0) {
    n.leafWeight = 1;
    return 1;
  }
  let sum = 0;
  for (const child of n.children) {
    sum += computeLeafWeights(child, depth + 1, visited);
  }
  n.leafWeight = Math.max(1, sum);
  return n.leafWeight;
}

function layoutRadial(root: InternalNode): void {
  root.cx = 0;
  root.cy = 0;
  if (root.children.length === 0) return;

  computeLeafWeights(root);

  // Count nodes per ring and compute strictly monotonic radii so sparse outer
  // rings can never invert inside crowded inner rings.
  const ringCounts = new Map<number, number>();
  let maxDepth = 0;
  const countVisited = new Set<InternalNode>();
  const countRings = (n: InternalNode, depth: number) => {
    if (countVisited.has(n) || depth > MAX_LAYOUT_DEPTH) return;
    countVisited.add(n);
    ringCounts.set(n.depth, (ringCounts.get(n.depth) ?? 0) + 1);
    if (n.depth > maxDepth) maxDepth = n.depth;
    for (const c of n.children) countRings(c, depth + 1);
  };
  countRings(root, 0);

  const ringRadii = new Map<number, number>();
  ringRadii.set(0, 0);
  for (let d = 1; d <= maxDepth; d++) {
    const countAtDepth = ringCounts.get(d) ?? 1;
    const prevRadius = ringRadii.get(d - 1) ?? 0;
    const minStepRadius = d === 1 ? 185 : prevRadius + 160;
    const minCircRadius = (countAtDepth * 125) / (2 * Math.PI);
    ringRadii.set(d, Math.max(minStepRadius, minCircRadius));
  }

  const sectorVisited = new Set<InternalNode>();
  const assignSector = (
    n: InternalNode,
    startAngle: number,
    endAngle: number,
    depth: number,
  ) => {
    if (sectorVisited.has(n) || depth >= MAX_LAYOUT_DEPTH) return;
    sectorVisited.add(n);
    if (n.children.length === 0) return;
    const totalWeight = n.children.reduce((acc, c) => acc + c.leafWeight, 0) || 1;
    let cursor = startAngle;
    for (const child of n.children) {
      const span = ((endAngle - startAngle) * child.leafWeight) / totalWeight;
      const mid = cursor + span / 2;
      const r = ringRadii.get(child.depth) ?? 185 + Math.max(0, child.depth - 1) * 160;
      child.cx = Math.cos(mid) * r;
      child.cy = Math.sin(mid) * r;
      child.side = child.cx >= 0 ? 'right' : 'left';
      assignSector(child, cursor, cursor + span, depth + 1);
      cursor += span;
    }
  };

  // Start slightly above top-right so branches fan gracefully clockwise.
  const startAngle = -Math.PI / 2.6;
  assignSector(root, startAngle, startAngle + Math.PI * 2, 0);
}

// --- Connector Path Generators ---

function roundedElbowHorizontal(x1: number, y1: number, x2: number, y2: number): string {
  const dy = y2 - y1;
  const dx = x2 - x1;
  if (Math.abs(dy) < 2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midX = x1 + dx * 0.45;
  const signX = dx >= 0 ? 1 : -1;
  const signY = dy >= 0 ? 1 : -1;
  const r = Math.min(10, Math.abs(dy) / 2, Math.abs(midX - x1), Math.abs(x2 - midX));

  return [
    `M ${x1} ${y1}`,
    `L ${midX - signX * r} ${y1}`,
    `Q ${midX} ${y1} ${midX} ${y1 + signY * r}`,
    `L ${midX} ${y2 - signY * r}`,
    `Q ${midX} ${y2} ${midX + signX * r} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

function roundedElbowVertical(x1: number, y1: number, x2: number, y2: number): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dx) < 2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = y1 + dy * 0.48;
  const signX = dx >= 0 ? 1 : -1;
  const signY = dy >= 0 ? 1 : -1;
  const r = Math.min(10, Math.abs(dx) / 2, Math.abs(midY - y1), Math.abs(y2 - midY));

  return [
    `M ${x1} ${y1}`,
    `L ${x1} ${midY - signY * r}`,
    `Q ${x1} ${midY} ${x1 + signX * r} ${midY}`,
    `L ${x2 - signX * r} ${midY}`,
    `Q ${x2} ${midY} ${x2} ${midY + signY * r}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

function boxBorderIntersection(
  from: PositionedNode,
  toX: number,
  toY: number,
): { x: number; y: number } {
  const dx = toX - from.cx;
  const dy = toY - from.cy;
  if (dx === 0 && dy === 0) return { x: from.cx, y: from.cy };
  const hw = from.w / 2;
  const hh = from.h / 2;
  const tx = dx !== 0 ? hw / Math.abs(dx) : Infinity;
  const ty = dy !== 0 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return {
    x: from.cx + dx * t,
    y: from.cy + dy * t,
  };
}

function buildEdgePath(
  parent: PositionedNode,
  child: PositionedNode,
  layout: LayoutType,
  lineStyle: LineStyle,
): string {
  if (layout === 'mindmap' || layout === 'right-tree' || layout === 'left-tree') {
    const goRight = child.cx >= parent.cx;
    const x1 = goRight ? parent.x + parent.w : parent.x;
    const y1 = parent.cy;
    const x2 = goRight ? child.x : child.x + child.w;
    const y2 = child.cy;

    if (lineStyle === 'straight') {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    if (lineStyle === 'elbow') {
      return roundedElbowHorizontal(x1, y1, x2, y2);
    }
    const c1x = x1 + (x2 - x1) * 0.52;
    const c2x = x1 + (x2 - x1) * 0.48;
    return `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
  }

  if (layout === 'org-down' || layout === 'org-up') {
    const down = layout === 'org-down';
    const x1 = parent.cx;
    const y1 = down ? parent.y + parent.h : parent.y;
    const x2 = child.cx;
    const y2 = down ? child.y : child.y + child.h;

    if (lineStyle === 'straight') {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    if (lineStyle === 'elbow') {
      return roundedElbowVertical(x1, y1, x2, y2);
    }
    const midY = y1 + (y2 - y1) * 0.52;
    return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
  }

  // Radial layout: connect smoothly between box boundaries along subtle organic arc.
  const start = boxBorderIntersection(parent, child.cx, child.cy);
  const end = boxBorderIntersection(child, parent.cx, parent.cy);
  if (lineStyle === 'straight') {
    return `M ${start.x} ${start.y} L ${end.x} ${end.y}`;
  }
  if (lineStyle === 'elbow') {
    return roundedElbowHorizontal(start.x, start.y, end.x, end.y);
  }
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy) || 1;
  // Gentle perpendicular bow for organic radial flow.
  const nx = -dy / dist;
  const ny = dx / dist;
  const bow = Math.min(24, dist * 0.12);
  const qx = (start.x + end.x) / 2 + nx * bow;
  const qy = (start.y + end.y) / 2 + ny * bow;
  return `M ${start.x} ${start.y} Q ${qx} ${qy} ${end.x} ${end.y}`;
}

export function computeLayout(
  root: MindNode,
  settings: MapSettings,
  isDark: boolean,
  fullRoot: MindNode = root,
): LayoutResult {
  const resolvedLayout: LayoutType = VALID_LAYOUTS.has(settings?.layout)
    ? settings.layout
    : 'mindmap';
  const resolvedLineStyle: LineStyle =
    settings?.lineStyle === 'elbow' || settings?.lineStyle === 'straight'
      ? settings.lineStyle
      : 'curved';

  const internalRoot = buildInternalTree(root, settings, isDark, resolvedLayout, fullRoot);

  switch (resolvedLayout) {
    case 'right-tree':
      layoutHorizontal(internalRoot, 'right-tree');
      break;
    case 'left-tree':
      layoutHorizontal(internalRoot, 'left-tree');
      break;
    case 'org-down':
      layoutOrgChart(internalRoot, 1);
      break;
    case 'org-up':
      layoutOrgChart(internalRoot, -1);
      break;
    case 'radial':
      layoutRadial(internalRoot);
      break;
    case 'mindmap':
    default:
      layoutHorizontal(internalRoot, 'mindmap');
      break;
  }

  const nodes: PositionedNode[] = [];
  const nodeMap = new Map<string, PositionedNode>();
  const collectVisited = new Set<InternalNode>();

  const collect = (n: InternalNode, depth: number) => {
    if (collectVisited.has(n) || depth > MAX_LAYOUT_DEPTH) return;
    collectVisited.add(n);
    const pos: PositionedNode = {
      node: n.node,
      id: n.id,
      realNodeId: n.realNodeId,
      canonicalId: n.canonicalId,
      linkRole: n.linkRole,
      linkGroupId: n.linkGroupId,
      linkCount: n.linkCount,
      details: n.details,
      detailClusterWidth: n.box.detailClusterWidth,
      collapsed: n.collapsed,
      parentId: n.parentId,
      depth: n.depth,
      side: n.side,
      color: n.color,
      resolvedShape: n.box.resolvedShape,
      x: n.cx - n.box.w / 2,
      y: n.cy - n.box.h / 2,
      w: n.box.w,
      h: n.box.h,
      cx: n.cx,
      cy: n.cy,
      hiddenCount: n.hiddenCount,
      hasChildren: n.hasChildren,
      lines: n.box.lines,
      fontSize: n.box.fontSize,
      fontWeight: n.box.fontWeight,
    };
    nodes.push(pos);
    nodeMap.set(pos.id, pos);
    for (const child of n.children) collect(child, depth + 1);
  };
  collect(internalRoot, 0);

  const edges: PositionedEdge[] = [];
  for (const child of nodes) {
    if (!child.parentId) continue;
    const parent = nodeMap.get(child.parentId);
    if (!parent) continue;
    edges.push({
      id: `${parent.id}->${child.id}`,
      fromId: parent.id,
      toId: child.id,
      color: child.color,
      path: buildEdgePath(parent, child, resolvedLayout, resolvedLineStyle),
      strokeWidth: child.depth === 1 ? 3 : 2,
      isLinked: child.linkRole === 'alias' || child.linkRole === 'alias-descendant',
    });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  if (!Number.isFinite(minX)) {
    minX = -100;
    minY = -50;
    maxX = 100;
    maxY = 50;
  }

  return {
    nodes,
    edges,
    nodeMap,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    },
  };
}

/**
 * Spatial arrow-key navigation across the rendered layout.
 * Respects tree hierarchy first for intuitive parent/child/sibling stepping,
 * falling back to closest directional neighbour for radial or cross-branch jumps.
 */
export function findSpatialNeighbor(
  layoutResult: LayoutResult,
  currentId: string,
  direction: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
  layout: LayoutType,
): string | null {
  const current = layoutResult.nodeMap.get(currentId);
  if (!current) return null;

  const childrenOf = (id: string) =>
    layoutResult.nodes.filter((n) => n.parentId === id);

  const siblings = current.parentId
    ? childrenOf(current.parentId).filter((s) =>
        layout === 'mindmap' && current.depth === 1 ? s.side === current.side : true,
      )
    : [];

  if (layout === 'mindmap' || layout === 'right-tree' || layout === 'left-tree') {
    if (direction === 'ArrowUp' || direction === 'ArrowDown') {
      const sorted = [...siblings].sort((a, b) => a.cy - b.cy);
      const idx = sorted.findIndex((s) => s.id === currentId);
      const nextIdx = direction === 'ArrowUp' ? idx - 1 : idx + 1;
      if (idx !== -1 && nextIdx >= 0 && nextIdx < sorted.length) {
        return sorted[nextIdx].id;
      }
    }

    const kids = childrenOf(currentId);
    if (current.depth === 0) {
      if (direction === 'ArrowRight') {
        const rightKids = kids.filter((k) => k.cx >= current.cx).sort((a, b) => Math.abs(a.cy - current.cy) - Math.abs(b.cy - current.cy));
        if (rightKids.length > 0) return rightKids[0].id;
      }
      if (direction === 'ArrowLeft') {
        const leftKids = kids.filter((k) => k.cx < current.cx).sort((a, b) => Math.abs(a.cy - current.cy) - Math.abs(b.cy - current.cy));
        if (leftKids.length > 0) return leftKids[0].id;
      }
    } else {
      const isLeft = current.side === 'left';
      const towardsChildren = isLeft ? direction === 'ArrowLeft' : direction === 'ArrowRight';
      const towardsParent = isLeft ? direction === 'ArrowRight' : direction === 'ArrowLeft';

      if (towardsParent && current.parentId) return current.parentId;
      if (towardsChildren && kids.length > 0) {
        const sorted = [...kids].sort((a, b) => Math.abs(a.cy - current.cy) - Math.abs(b.cy - current.cy));
        return sorted[0].id;
      }
    }
  }

  if (layout === 'org-down' || layout === 'org-up') {
    const down = layout === 'org-down';
    if (direction === 'ArrowLeft' || direction === 'ArrowRight') {
      const sorted = [...siblings].sort((a, b) => a.cx - b.cx);
      const idx = sorted.findIndex((s) => s.id === currentId);
      const nextIdx = direction === 'ArrowLeft' ? idx - 1 : idx + 1;
      if (idx !== -1 && nextIdx >= 0 && nextIdx < sorted.length) {
        return sorted[nextIdx].id;
      }
    }
    const towardsChildren = down ? direction === 'ArrowDown' : direction === 'ArrowUp';
    const towardsParent = down ? direction === 'ArrowUp' : direction === 'ArrowDown';
    if (towardsParent && current.parentId) return current.parentId;
    if (towardsChildren) {
      const kids = childrenOf(currentId).sort((a, b) => Math.abs(a.cx - current.cx) - Math.abs(b.cx - current.cx));
      if (kids.length > 0) return kids[0].id;
    }
  }

  // Geometric directional fallback (works seamlessly for Radial and cross-branch jumps).
  const dirVec: Record<typeof direction, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const [vx, vy] = dirVec[direction];

  let bestId: string | null = null;
  let bestScore = Infinity;

  for (const candidate of layoutResult.nodes) {
    if (candidate.id === currentId) continue;
    const dx = candidate.cx - current.cx;
    const dy = candidate.cy - current.cy;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) continue;
    const cos = (dx * vx + dy * vy) / dist;
    if (cos < 0.35) continue;
    // Penalise off-axis angle so directly aligned nodes win.
    const score = dist * (1.8 - cos);
    if (score < bestScore) {
      bestScore = score;
      bestId = candidate.id;
    }
  }

  return bestId;
}
