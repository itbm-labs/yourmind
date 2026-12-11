import type {
  LayoutType,
  MapSettings,
  MindNode,
  NodeRelationship,
  RelationshipDirection,
  RelationshipStyle,
} from '../types/mindmap';
import type { LayoutResult, PositionedNode } from './layoutEngine';
import { sanitiseHexColor } from './themes';
import { buildNodeIndex, getPathToNode } from './treeOps';

export type NodeFace = 'right' | 'left' | 'top' | 'bottom';

export interface Point2D {
  x: number;
  y: number;
}

export interface RelationshipStyleMeta {
  id: RelationshipStyle;
  label: string;
  shortLabel: string;
  description: string;
}

export const RELATIONSHIP_STYLE_OPTIONS: RelationshipStyleMeta[] = [
  {
    id: 'ghost',
    label: 'Ghost arcs',
    shortLabel: 'Ghost arcs',
    description: 'Faint arcs at rest that brighten with labels when a connected node is selected.',
  },
  {
    id: 'spotlight',
    label: 'Spotlight pips',
    shortLabel: 'Spotlight',
    description: 'Zero idle lines — subtle corner pips hint at links and unfurl arrows on focus.',
  },
  {
    id: 'corridor',
    label: 'Outer corridor',
    shortLabel: 'Corridor',
    description: 'Rounded outer rails route neatly around branches so links never cross cards.',
  },
  {
    id: 'chips',
    label: 'Portal chips',
    shortLabel: 'Portal chips',
    description: 'Compact clickable chips beside nodes; hover to peek the link, click to jump.',
  },
];

export const VALID_RELATIONSHIP_STYLES = new Set<RelationshipStyle>([
  'ghost',
  'spotlight',
  'corridor',
  'chips',
]);

export function resolveRelationshipStyle(settings?: MapSettings | null): RelationshipStyle {
  const raw = settings?.relationshipStyle;
  if (raw && VALID_RELATIONSHIP_STYLES.has(raw)) {
    return raw;
  }
  return 'ghost';
}

export interface RoutedRelationship {
  rel: NodeRelationship;
  fromNode: PositionedNode;
  toNode: PositionedNode;
  fromCollapsed: boolean;
  toCollapsed: boolean;
  fromOriginalLabel: string;
  toOriginalLabel: string;
  fromColor: string;
  toColor: string;
  direction: RelationshipDirection;
  path: string;
  start: Point2D;
  end: Point2D;
  labelPos: Point2D;
  normal: Point2D;
}

export interface PortalChipItem {
  rel: NodeRelationship;
  hostNode: PositionedNode;
  partnerNode: PositionedNode;
  partnerId: string;
  partnerLabel: string;
  partnerColor: string;
  arrowGlyph: '→' | '←' | '↔' | '·';
  isCollapsedTarget: boolean;
}

export interface RelationshipLayoutResult {
  items: RoutedRelationship[];
  countsByNodeId: Map<string, number>;
  chipsByNodeId: Map<string, PortalChipItem[]>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

const FACES: NodeFace[] = ['right', 'left', 'top', 'bottom'];

const FACE_NORMALS: Record<NodeFace, Point2D> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function getFacePoint(
  n: PositionedNode,
  face: NodeFace,
  clearance: number,
  tangentShift = 0,
): Point2D {
  const maxShiftX = Math.max(0, n.w / 2 - 10);
  const maxShiftY = Math.max(0, n.h / 2 - 8);
  switch (face) {
    case 'right':
      return { x: n.x + n.w + clearance, y: n.cy + clamp(tangentShift, -maxShiftY, maxShiftY) };
    case 'left':
      return { x: n.x - clearance, y: n.cy + clamp(tangentShift, -maxShiftY, maxShiftY) };
    case 'top':
      return { x: n.cx + clamp(tangentShift, -maxShiftX, maxShiftX), y: n.y - clearance };
    case 'bottom':
      return { x: n.cx + clamp(tangentShift, -maxShiftX, maxShiftX), y: n.y + n.h + clearance };
  }
}

function getParentConnectorFace(n: PositionedNode, layout: LayoutType): NodeFace | null {
  if (n.depth === 0) return null;
  if (layout === 'org-down') return 'top';
  if (layout === 'org-up') return 'bottom';
  if (layout === 'right-tree') return 'left';
  if (layout === 'left-tree') return 'right';
  if (layout === 'mindmap') {
    return n.side === 'left' ? 'right' : 'left';
  }
  return null;
}

function pointInBox(
  p: Point2D,
  n: PositionedNode,
  pad: number,
): boolean {
  return (
    p.x >= n.x - pad &&
    p.x <= n.x + n.w + pad &&
    p.y >= n.y - pad &&
    p.y <= n.y + n.h + pad
  );
}

function evalCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

interface CubicCandidate {
  fromFace: NodeFace;
  toFace: NodeFace;
  p0: Point2D;
  c1: Point2D;
  c2: Point2D;
  p3: Point2D;
  score: number;
}

function buildCubicControlPoints(
  fromNode: PositionedNode,
  toNode: PositionedNode,
  fromFace: NodeFace,
  toFace: NodeFace,
  p0: Point2D,
  p3: Point2D,
  obstacles: PositionedNode[],
  curveOffset: number,
): { c1: Point2D; c2: Point2D } {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const dist = Math.hypot(dx, dy) || 1;
  const n1 = FACE_NORMALS[fromFace];
  const n2 = FACE_NORMALS[toFace];
  const lead = clamp(dist * 0.36, 36, 145);

  let c1: Point2D;
  let c2: Point2D;

  if (fromFace === toFace) {
    // Outer sweep around intervening obstacles when exiting and entering the same face side
    const sweepPad = clamp(dist * 0.24, 34, 96);
    if (fromFace === 'right') {
      const minY = Math.min(fromNode.y, toNode.y) - 12;
      const maxY = Math.max(fromNode.y + fromNode.h, toNode.y + toNode.h) + 12;
      let maxRight = Math.max(p0.x, p3.x);
      for (const obs of obstacles) {
        if (obs.y + obs.h >= minY && obs.y <= maxY) {
          maxRight = Math.max(maxRight, obs.x + obs.w);
        }
      }
      const archX = maxRight + sweepPad;
      c1 = { x: archX, y: p0.y };
      c2 = { x: archX, y: p3.y };
    } else if (fromFace === 'left') {
      const minY = Math.min(fromNode.y, toNode.y) - 12;
      const maxY = Math.max(fromNode.y + fromNode.h, toNode.y + toNode.h) + 12;
      let minLeft = Math.min(p0.x, p3.x);
      for (const obs of obstacles) {
        if (obs.y + obs.h >= minY && obs.y <= maxY) {
          minLeft = Math.min(minLeft, obs.x);
        }
      }
      const archX = minLeft - sweepPad;
      c1 = { x: archX, y: p0.y };
      c2 = { x: archX, y: p3.y };
    } else if (fromFace === 'top') {
      const minX = Math.min(fromNode.x, toNode.x) - 12;
      const maxX = Math.max(fromNode.x + fromNode.w, toNode.x + toNode.w) + 12;
      let minTop = Math.min(p0.y, p3.y);
      for (const obs of obstacles) {
        if (obs.x + obs.w >= minX && obs.x <= maxX) {
          minTop = Math.min(minTop, obs.y);
        }
      }
      const archY = minTop - sweepPad;
      c1 = { x: p0.x, y: archY };
      c2 = { x: p3.x, y: archY };
    } else {
      const minX = Math.min(fromNode.x, toNode.x) - 12;
      const maxX = Math.max(fromNode.x + fromNode.w, toNode.x + toNode.w) + 12;
      let maxBottom = Math.max(p0.y, p3.y);
      for (const obs of obstacles) {
        if (obs.x + obs.w >= minX && obs.x <= maxX) {
          maxBottom = Math.max(maxBottom, obs.y + obs.h);
        }
      }
      const archY = maxBottom + sweepPad;
      c1 = { x: p0.x, y: archY };
      c2 = { x: p3.x, y: archY };
    }
  } else {
    c1 = { x: p0.x + n1.x * lead, y: p0.y + n1.y * lead };
    c2 = { x: p3.x + n2.x * lead, y: p3.y + n2.y * lead };

    // Add gentle natural arch when opposite faces are nearly collinear so arcs feel distinct from straight lines
    if (n1.x === -n2.x && n1.y === -n2.y) {
      const perp = Math.abs(n1.x) > 0 ? Math.abs(dy) : Math.abs(dx);
      if (perp < 16) {
        const gentleLift = Math.min(26, dist * 0.14);
        if (Math.abs(n1.x) > 0) {
          c1.y -= gentleLift;
          c2.y -= gentleLift;
        } else {
          c1.x += gentleLift;
          c2.x += gentleLift;
        }
      }
    }
  }

  // Apply user-customised perpendicular bow (1.33x on cubic handles ≈ 1.0x at midpoint t=0.5)
  if (curveOffset !== 0) {
    const nx = -dy / dist;
    const ny = dx / dist;
    const shift = curveOffset * 1.333;
    c1 = { x: c1.x + nx * shift, y: c1.y + ny * shift };
    c2 = { x: c2.x + nx * shift, y: c2.y + ny * shift };
  }

  return { c1, c2 };
}

function selectBestArcFaces(
  fromNode: PositionedNode,
  toNode: PositionedNode,
  obstacles: PositionedNode[],
  layout: LayoutType,
  startClearance: number,
  endClearance: number,
  curveOffset: number,
): CubicCandidate {
  const fromParentFace = getParentConnectorFace(fromNode, layout);
  const toParentFace = getParentConnectorFace(toNode, layout);
  let best: CubicCandidate | null = null;

  for (const f1 of FACES) {
    const p0 = getFacePoint(fromNode, f1, startClearance);
    for (const f2 of FACES) {
      const p3 = getFacePoint(toNode, f2, endClearance);
      const { c1, c2 } = buildCubicControlPoints(
        fromNode,
        toNode,
        f1,
        f2,
        p0,
        p3,
        obstacles,
        curveOffset,
      );

      let score = 0;

      // Sample curve for obstacle hits and approximate path length
      let prev = p0;
      let approxLen = 0;
      const samples = 12;
      for (let i = 1; i <= samples; i++) {
        const t = i / (samples + 1);
        const pt = evalCubic(p0, c1, c2, p3, t);
        approxLen += Math.hypot(pt.x - prev.x, pt.y - prev.y);
        prev = pt;

        // Avoid cutting back through either endpoint box
        if (t >= 0.14 && t <= 0.86) {
          if (pointInBox(pt, fromNode, 1) || pointInBox(pt, toNode, 1)) {
            score += 900;
          }
        }
        // Heavily penalise slicing through any other node card
        for (const obs of obstacles) {
          if (obs.id === fromNode.id || obs.id === toNode.id) continue;
          if (pointInBox(pt, obs, 7)) {
            score += 1200;
          }
        }
      }
      approxLen += Math.hypot(p3.x - prev.x, p3.y - prev.y);
      score += approxLen * 0.38;

      // Gently avoid landing on a node's incoming parent-branch connector face
      if (fromParentFace && f1 === fromParentFace) score += 55;
      if (toParentFace && f2 === toParentFace) score += 70;

      // Gently prefer faces pointing roughly toward the partner (or outer margin same-face sweeps)
      const dx = toNode.cx - fromNode.cx;
      const dy = toNode.cy - fromNode.cy;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const align1 = FACE_NORMALS[f1].x * ux + FACE_NORMALS[f1].y * uy;
      const align2 = FACE_NORMALS[f2].x * -ux + FACE_NORMALS[f2].y * -uy;
      score -= align1 * 18 + align2 * 18;

      if (!best || score < best.score) {
        best = { fromFace: f1, toFace: f2, p0, c1, c2, p3, score };
      }
    }
  }

  return best!;
}

/**
 * Converts a sequence of orthogonal/polyline waypoints into a smooth SVG path
 * with rounded quadratic corners.
 */
function buildRoundedPolylinePath(points: Point2D[], radius = 10): string {
  // Collapse near-duplicate adjacent points first
  const clean: Point2D[] = [];
  for (const pt of points) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 1) {
      clean.push(pt);
    }
  }
  if (clean.length < 2) return '';
  if (clean.length === 2) {
    return `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)} L ${clean[1].x.toFixed(1)} ${clean[1].y.toFixed(1)}`;
  }

  const segs: string[] = [`M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`];
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.8) {
      segs.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
      continue;
    }
    const ax = curr.x - ((curr.x - prev.x) / d1) * r;
    const ay = curr.y - ((curr.y - prev.y) / d1) * r;
    const bx = curr.x + ((next.x - curr.x) / d2) * r;
    const by = curr.y + ((next.y - curr.y) / d2) * r;
    segs.push(`L ${ax.toFixed(1)} ${ay.toFixed(1)}`);
    segs.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`);
  }
  const end = clean[clean.length - 1];
  segs.push(`L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`);
  return segs.join(' ');
}

function computeCorridorRoute(
  fromNode: PositionedNode,
  toNode: PositionedNode,
  obstacles: PositionedNode[],
  bounds: LayoutResult['bounds'],
  layout: LayoutType,
  laneIndex: number,
  startClearance: number,
  endClearance: number,
  curveOffset: number,
): { path: string; start: Point2D; end: Point2D; labelPos: Point2D; normal: Point2D } {
  const laneStep = laneIndex * 20;
  const isVerticalLayout = layout === 'org-down' || layout === 'org-up';

  if (isVerticalLayout) {
    // Route along bottom/top outer horizontal rail or side rail in org charts
    const minX = Math.min(fromNode.x, toNode.x) - 12;
    const maxX = Math.max(fromNode.x + fromNode.w, toNode.x + toNode.w) + 12;
    const goBottom = layout === 'org-down';
    const face: NodeFace = goBottom ? 'bottom' : 'top';
    let extremeY = goBottom
      ? Math.max(fromNode.y + fromNode.h, toNode.y + toNode.h)
      : Math.min(fromNode.y, toNode.y);
    for (const obs of obstacles) {
      if (obs.x + obs.w >= minX && obs.x <= maxX) {
        extremeY = goBottom
          ? Math.max(extremeY, obs.y + obs.h)
          : Math.min(extremeY, obs.y);
      }
    }
    const railY = goBottom
      ? extremeY + 26 + laneStep + curveOffset
      : extremeY - 26 - laneStep + curveOffset;
    const start = getFacePoint(fromNode, face, startClearance);
    const end = getFacePoint(toNode, face, endClearance);
    const pts: Point2D[] = [start, { x: start.x, y: railY }, { x: end.x, y: railY }, end];
    return {
      path: buildRoundedPolylinePath(pts, 10),
      start,
      end,
      labelPos: { x: (start.x + end.x) / 2, y: railY },
      normal: { x: 0, y: goBottom ? 1 : -1 },
    };
  }

  // Horizontal layouts (mindmap, right-tree, left-tree, radial)
  const bothLeft =
    layout === 'left-tree' || (fromNode.side === 'left' && toNode.side === 'left');
  const crossSides =
    layout === 'mindmap' &&
    ((fromNode.side === 'left' && toNode.side === 'right') ||
      (fromNode.side === 'right' && toNode.side === 'left'));

  if (crossSides) {
    // Cross-root link in mindmap: route cleanly along the closer top or bottom horizontal corridor
    const avgY = (fromNode.cy + toNode.cy) / 2;
    const midY = (bounds.minY + bounds.maxY) / 2;
    const goTop = avgY <= midY;
    const face: NodeFace = goTop ? 'top' : 'bottom';
    const railY = goTop
      ? bounds.minY - 28 - laneStep + curveOffset
      : bounds.maxY + 28 + laneStep + curveOffset;
    const start = getFacePoint(fromNode, face, startClearance);
    const end = getFacePoint(toNode, face, endClearance);
    const pts: Point2D[] = [start, { x: start.x, y: railY }, { x: end.x, y: railY }, end];
    return {
      path: buildRoundedPolylinePath(pts, 11),
      start,
      end,
      labelPos: { x: (start.x + end.x) / 2, y: railY },
      normal: { x: 0, y: goTop ? -1 : 1 },
    };
  }

  const face: NodeFace = bothLeft ? 'left' : 'right';
  const minY = Math.min(fromNode.y, toNode.y) - 10;
  const maxY = Math.max(fromNode.y + fromNode.h, toNode.y + toNode.h) + 10;

  let railX = bothLeft
    ? Math.min(fromNode.x, toNode.x)
    : Math.max(fromNode.x + fromNode.w, toNode.x + toNode.w);
  for (const obs of obstacles) {
    if (obs.y + obs.h >= minY && obs.y <= maxY) {
      railX = bothLeft ? Math.min(railX, obs.x) : Math.max(railX, obs.x + obs.w);
    }
  }
  railX = bothLeft
    ? railX - 28 - laneStep + curveOffset
    : railX + 28 + laneStep + curveOffset;

  const start = getFacePoint(fromNode, face, startClearance);
  const end = getFacePoint(toNode, face, endClearance);
  const pts: Point2D[] = [start, { x: railX, y: start.y }, { x: railX, y: end.y }, end];
  return {
    path: buildRoundedPolylinePath(pts, 10),
    start,
    end,
    labelPos: { x: railX, y: (start.y + end.y) / 2 },
    normal: { x: bothLeft ? -1 : 1, y: 0 },
  };
}

/**
 * Resolves a relationship endpoint node ID to its visible PositionedNode on canvas.
 * If the node is hidden inside a collapsed branch, falls back to its deepest visible
 * collapsed ancestor so connections never dangle in mid-air.
 */
function resolveVisibleEndpoint(
  nodeId: string,
  visibleByRealId: Map<string, PositionedNode>,
  fullRoot: MindNode,
  nodeIndex: Map<string, MindNode>,
): { node: PositionedNode; collapsed: boolean; originalLabel: string } | null {
  const original = nodeIndex.get(nodeId);
  const originalLabel = original?.text?.trim() || 'Idea';

  const direct = visibleByRealId.get(nodeId);
  if (direct) {
    return { node: direct, collapsed: false, originalLabel };
  }

  // Walk ancestor chain from fullRoot to nodeId to find the collapsed ancestor currently visible
  const trail = getPathToNode(fullRoot, nodeId);
  for (let i = trail.length - 2; i >= 0; i--) {
    const ancestor = visibleByRealId.get(trail[i].id);
    if (ancestor && ancestor.collapsed) {
      return { node: ancestor, collapsed: true, originalLabel };
    }
  }

  return null;
}

export function computeRoutedRelationships(
  relationships: NodeRelationship[] | undefined,
  layoutResult: LayoutResult,
  fullRoot: MindNode,
  layout: LayoutType,
  style: RelationshipStyle,
): RelationshipLayoutResult {
  const countsByNodeId = new Map<string, number>();
  const chipsByNodeId = new Map<string, PortalChipItem[]>();

  if (!Array.isArray(relationships) || relationships.length === 0) {
    return { items: [], countsByNodeId, chipsByNodeId, bounds: null };
  }

  // Map realNodeId -> primary visible PositionedNode (prefer non-mirrored over alias-descendant)
  const visibleByRealId = new Map<string, PositionedNode>();
  for (const n of layoutResult.nodes) {
    const existing = visibleByRealId.get(n.realNodeId);
    if (!existing || (existing.linkRole === 'alias-descendant' && n.linkRole !== 'alias-descendant')) {
      visibleByRealId.set(n.realNodeId, n);
    }
  }

  const nodeIndex = buildNodeIndex(fullRoot);

  interface ResolvedPair {
    rel: NodeRelationship;
    fromNode: PositionedNode;
    toNode: PositionedNode;
    fromCollapsed: boolean;
    toCollapsed: boolean;
    fromOriginalLabel: string;
    toOriginalLabel: string;
    fromColor: string;
    toColor: string;
    direction: RelationshipDirection;
    startClearance: number;
    endClearance: number;
  }

  const resolved: ResolvedPair[] = [];
  for (const rel of relationships) {
    const fromRes = resolveVisibleEndpoint(rel.fromId, visibleByRealId, fullRoot, nodeIndex);
    const toRes = resolveVisibleEndpoint(rel.toId, visibleByRealId, fullRoot, nodeIndex);
    if (!fromRes || !toRes) continue;
    // Both endpoints collapsed into the same ancestor -> cleanly hidden until expanded
    if (fromRes.node.id === toRes.node.id) continue;

    const direction: RelationshipDirection =
      rel.direction === 'backward' || rel.direction === 'both' || rel.direction === 'none'
        ? rel.direction
        : 'forward';
    const customColor = sanitiseHexColor(rel.color);
    const fromColor = customColor || fromRes.node.color;
    const toColor = customColor || toRes.node.color;
    const startClearance = direction === 'backward' || direction === 'both' ? 5 : 2;
    const endClearance = direction === 'forward' || direction === 'both' ? 5 : 2;

    resolved.push({
      rel,
      fromNode: fromRes.node,
      toNode: toRes.node,
      fromCollapsed: fromRes.collapsed,
      toCollapsed: toRes.collapsed,
      fromOriginalLabel: fromRes.originalLabel,
      toOriginalLabel: toRes.originalLabel,
      fromColor,
      toColor,
      direction,
      startClearance,
      endClearance,
    });

    countsByNodeId.set(fromRes.node.id, (countsByNodeId.get(fromRes.node.id) ?? 0) + 1);
    countsByNodeId.set(toRes.node.id, (countsByNodeId.get(toRes.node.id) ?? 0) + 1);

    // Populate portal chips for both endpoints
    const fromGlyph: PortalChipItem['arrowGlyph'] =
      direction === 'forward'
        ? '→'
        : direction === 'backward'
          ? '←'
          : direction === 'both'
            ? '↔'
            : '·';
    const toGlyph: PortalChipItem['arrowGlyph'] =
      direction === 'forward'
        ? '←'
        : direction === 'backward'
          ? '→'
          : direction === 'both'
            ? '↔'
            : '·';

    const fromList = chipsByNodeId.get(fromRes.node.id) ?? [];
    fromList.push({
      rel,
      hostNode: fromRes.node,
      partnerNode: toRes.node,
      partnerId: rel.toId,
      partnerLabel: toRes.originalLabel,
      partnerColor: toColor,
      arrowGlyph: fromGlyph,
      isCollapsedTarget: toRes.collapsed,
    });
    chipsByNodeId.set(fromRes.node.id, fromList);

    const toList = chipsByNodeId.get(toRes.node.id) ?? [];
    toList.push({
      rel,
      hostNode: toRes.node,
      partnerNode: fromRes.node,
      partnerId: rel.fromId,
      partnerLabel: fromRes.originalLabel,
      partnerColor: fromColor,
      arrowGlyph: toGlyph,
      isCollapsedTarget: fromRes.collapsed,
    });
    chipsByNodeId.set(toRes.node.id, toList);
  }

  const obstacles = layoutResult.nodes;
  const items: RoutedRelationship[] = [];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const includePoint = (x: number, y: number, padX = 0, padY = 0) => {
    if (x - padX < minX) minX = x - padX;
    if (x + padX > maxX) maxX = x + padX;
    if (y - padY < minY) minY = y - padY;
    if (y + padY > maxY) maxY = y + padY;
  };

  if (style === 'corridor') {
    // Assign staggered lane indices for corridor links so parallel rails sit neatly side-by-side
    const laneCounter = new Map<string, number>();
    for (const pair of resolved) {
      const sideBucket =
        layout === 'org-down' || layout === 'org-up'
          ? 'org'
          : pair.fromNode.side === 'left' && pair.toNode.side === 'left'
            ? 'left'
            : pair.fromNode.side !== pair.toNode.side && layout === 'mindmap'
              ? 'cross'
              : 'right';
      const laneIdx = laneCounter.get(sideBucket) ?? 0;
      laneCounter.set(sideBucket, laneIdx + 1);

      const routed = computeCorridorRoute(
        pair.fromNode,
        pair.toNode,
        obstacles,
        layoutResult.bounds,
        layout,
        laneIdx,
        pair.startClearance,
        pair.endClearance,
        pair.rel.curveOffset ?? 0,
      );
      includePoint(routed.start.x, routed.start.y, 12, 12);
      includePoint(routed.end.x, routed.end.y, 12, 12);
      includePoint(routed.labelPos.x, routed.labelPos.y, pair.rel.label ? 64 : 20, 20);
      items.push({
        rel: pair.rel,
        fromNode: pair.fromNode,
        toNode: pair.toNode,
        fromCollapsed: pair.fromCollapsed,
        toCollapsed: pair.toCollapsed,
        fromOriginalLabel: pair.fromOriginalLabel,
        toOriginalLabel: pair.toOriginalLabel,
        fromColor: pair.fromColor,
        toColor: pair.toColor,
        direction: pair.direction,
        ...routed,
      });
    }
    const relBounds = Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
    return { items, countsByNodeId, chipsByNodeId, bounds: relBounds };
  }

  // Arc routing (ghost, spotlight, and chips hover guide arcs)
  // Pass 1: select optimal faces for every pair
  const chosenFaces = resolved.map((pair) =>
    selectBestArcFaces(
      pair.fromNode,
      pair.toNode,
      obstacles,
      layout,
      pair.startClearance,
      pair.endClearance,
      pair.rel.curveOffset ?? 0,
    ),
  );

  // Count how many endpoints share the exact same (nodeId, face) so we can fan anchors subtly
  const faceTotals = new Map<string, number>();
  const faceUsed = new Map<string, number>();
  chosenFaces.forEach((cand, idx) => {
    const k1 = `${resolved[idx].fromNode.id}:${cand.fromFace}`;
    const k2 = `${resolved[idx].toNode.id}:${cand.toFace}`;
    faceTotals.set(k1, (faceTotals.get(k1) ?? 0) + 1);
    faceTotals.set(k2, (faceTotals.get(k2) ?? 0) + 1);
  });

  const nextSlotShift = (nodeId: string, face: NodeFace): number => {
    const key = `${nodeId}:${face}`;
    const total = faceTotals.get(key) ?? 1;
    const slot = faceUsed.get(key) ?? 0;
    faceUsed.set(key, slot + 1);
    if (total <= 1) return 0;
    return (slot - (total - 1) / 2) * 10;
  };

  for (let i = 0; i < resolved.length; i++) {
    const pair = resolved[i];
    const cand = chosenFaces[i];
    const sShift = nextSlotShift(pair.fromNode.id, cand.fromFace);
    const eShift = nextSlotShift(pair.toNode.id, cand.toFace);
    const p0 = getFacePoint(pair.fromNode, cand.fromFace, pair.startClearance, sShift);
    const p3 = getFacePoint(pair.toNode, cand.toFace, pair.endClearance, eShift);
    const { c1, c2 } = buildCubicControlPoints(
      pair.fromNode,
      pair.toNode,
      cand.fromFace,
      cand.toFace,
      p0,
      p3,
      obstacles,
      pair.rel.curveOffset ?? 0,
    );
    const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;
    const mid = evalCubic(p0, c1, c2, p3, 0.5);
    const q1 = evalCubic(p0, c1, c2, p3, 0.25);
    const q3 = evalCubic(p0, c1, c2, p3, 0.75);
    const dx = p3.x - p0.x;
    const dy = p3.y - p0.y;
    const dist = Math.hypot(dx, dy) || 1;
    // Normal perpendicular to chord (matches curveOffset sign cleanly for drag handles)
    const normal = { x: -dy / dist, y: dx / dist };

    if (style !== 'chips') {
      includePoint(p0.x, p0.y, 10, 10);
      includePoint(q1.x, q1.y, 12, 12);
      includePoint(mid.x, mid.y, pair.rel.label ? 64 : 18, 20);
      includePoint(q3.x, q3.y, 12, 12);
      includePoint(p3.x, p3.y, 10, 10);
    }

    items.push({
      rel: pair.rel,
      fromNode: pair.fromNode,
      toNode: pair.toNode,
      fromCollapsed: pair.fromCollapsed,
      toCollapsed: pair.toCollapsed,
      fromOriginalLabel: pair.fromOriginalLabel,
      toOriginalLabel: pair.toOriginalLabel,
      fromColor: pair.fromColor,
      toColor: pair.toColor,
      direction: pair.direction,
      path,
      start: p0,
      end: p3,
      labelPos: mid,
      normal,
    });
  }

  if (style === 'chips') {
    for (const [nodeId, chips] of chipsByNodeId.entries()) {
      const host = layoutResult.nodeMap.get(nodeId);
      if (!host) continue;
      const maxLabelChars = Math.min(
        18,
        Math.max(...chips.map((c) => c.partnerLabel.length), 6),
      );
      const chipWidth = Math.round(30 + maxLabelChars * 6.4);
      if (host.hasChildren) {
        includePoint(host.cx, host.y + host.h + 26, chipWidth / 2, 12);
      } else if (layout === 'org-down') {
        includePoint(host.cx, host.y + host.h + 24, chipWidth / 2, 12);
      } else if (layout === 'org-up') {
        includePoint(host.cx, host.y - 24, chipWidth / 2, 12);
      } else if (host.side === 'left' || layout === 'left-tree') {
        includePoint(host.x - 10 - chipWidth, host.cy, 8, 16);
      } else {
        includePoint(host.x + host.w + 10 + chipWidth, host.cy, 8, 16);
      }
    }
  }

  const relBounds = Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  return { items, countsByNodeId, chipsByNodeId, bounds: relBounds };
}

/**
 * Computes a smooth live preview arrow path while connecting from a source node
 * toward the cursor (or snapped onto a hovered target node).
 */
export function buildPreviewConnectionPath(
  fromNode: PositionedNode,
  cursorWorld: Point2D,
  targetNode?: PositionedNode | null,
): string {
  const destX = targetNode ? targetNode.cx : cursorWorld.x;
  const destY = targetNode ? targetNode.cy : cursorWorld.y;
  const dx = destX - fromNode.cx;
  const dy = destY - fromNode.cy;

  let startFace: NodeFace;
  if (Math.abs(dx) >= Math.abs(dy)) {
    startFace = dx >= 0 ? 'right' : 'left';
  } else {
    startFace = dy >= 0 ? 'bottom' : 'top';
  }
  const start = getFacePoint(fromNode, startFace, 2);

  let end: Point2D;
  let endNormal: Point2D;
  if (targetNode) {
    let endFace: NodeFace;
    if (Math.abs(dx) >= Math.abs(dy)) {
      endFace = dx >= 0 ? 'left' : 'right';
    } else {
      endFace = dy >= 0 ? 'top' : 'bottom';
    }
    end = getFacePoint(targetNode, endFace, 5);
    endNormal = FACE_NORMALS[endFace];
  } else {
    end = cursorWorld;
    const len = Math.hypot(dx, dy) || 1;
    endNormal = { x: -dx / len, y: -dy / len };
  }

  const dist = Math.hypot(end.x - start.x, end.y - start.y) || 1;
  const lead = clamp(dist * 0.35, 28, 120);
  const sNormal = FACE_NORMALS[startFace];
  const c1 = { x: start.x + sNormal.x * lead, y: start.y + sNormal.y * lead };
  const c2 = { x: end.x + endNormal.x * lead, y: end.y + endNormal.y * lead };
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}
