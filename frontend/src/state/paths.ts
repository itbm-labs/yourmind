import type { TreeEntry } from '../types/mindmap';

export function extractTitleFromPath(relPath: string): string {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  return base.replace(/\.ymind\.json$/i, '') || 'Untitled map';
}

export function getParentFolder(relPath: string): string {
  const slash = relPath.lastIndexOf('/');
  return slash > 0 ? relPath.slice(0, slash) : '';
}

/** True when `path` is `parent` itself or lies anywhere beneath it. */
export function isPathInside(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

export function remapPathPrefix(current: string, oldPrefix: string, newPrefix: string): string {
  return isPathInside(current, oldPrefix) ? newPrefix + current.slice(oldPrefix.length) : current;
}

export function findFirstMapPath(entries: TreeEntry[]): string | null {
  for (const e of entries) {
    if (!e.isDir) return e.path;
    const nested = findFirstMapPath(e.children ?? []);
    if (nested) return nested;
  }
  return null;
}
