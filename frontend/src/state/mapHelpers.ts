import {
  composeChildInstanceId,
  findNode,
  findParent,
  getInstanceLeafNodeId,
  getInstanceParentPrefix,
  getInstanceSegments,
  isDescendant,
  isMirroredInstanceId,
  resolveCanonicalNode,
} from './treeOps';
import type { MapSettings, MindMap, MindNode } from '../types/mindmap';

export function resolveEffectiveRootNode(map: MindMap, focusId: string | null): MindNode {
  if (focusId) {
    return resolveCanonicalNode(map.root, focusId) ?? map.root;
  }
  return map.root;
}

export function isInstanceValidInRoot(
  root: MindNode,
  instanceId: string,
  effRoot: MindNode,
): boolean {
  const segments = getInstanceSegments(instanceId);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    if (!findNode(root, seg)) return false;
  }
  if (effRoot.id !== root.id) {
    return Boolean(findNode(effRoot, segments[0]));
  }
  return true;
}

/** Instance ID for a node placed next to `instanceId` under the same visible parent. */
export function composeSiblingInstanceId(instanceId: string, siblingId: string): string {
  return isMirroredInstanceId(instanceId)
    ? composeChildInstanceId(getInstanceParentPrefix(instanceId), siblingId, true)
    : siblingId;
}

/** Whether `instanceId` is somewhere below `node`, so that collapsing `node` hides it. */
export function isInstanceBelow(node: MindNode, instanceId: string): boolean {
  // The first segment is a node in the tree. The rest is the path through linked copies.
  const segments = getInstanceSegments(instanceId);
  return (
    segments.slice(0, -1).includes(node.id) ||
    (segments[0] !== node.id && isDescendant(node, segments[0]))
  );
}

/** Instance ID that `instanceId`, inside a linked copy, has once it moves into the sibling before it. */
export function composeIndentedInstanceId(root: MindNode, instanceId: string): string | null {
  const leafId = getInstanceLeafNodeId(instanceId);
  const found = findParent(root, leafId);
  const sibling = found?.parent.children?.[found.index - 1];
  if (!sibling) return null;
  return composeChildInstanceId(composeSiblingInstanceId(instanceId, sibling.id), leafId, true);
}

export function settingsPatchHasChanges(
  current: MapSettings,
  patch: Partial<MapSettings>,
): boolean {
  for (const key of Object.keys(patch) as Array<keyof MapSettings>) {
    if (key === 'customPalette') {
      const a = current.customPalette;
      const b = patch.customPalette;
      if (a === b) continue;
      if (!a || !b || a.length !== b.length) return true;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return true;
      }
      continue;
    }
    if (!Object.is(current[key], patch[key])) {
      return true;
    }
  }
  return false;
}

export function trimLabelDraft(draft: string): string {
  return draft.replace(/^\s*\n+/, '').trimEnd();
}

export function formatShortLabel(raw: string | undefined, maxLen = 28): string {
  const clean = (raw || 'Idea').replace(/\s+/g, ' ').trim() || 'Idea';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}
