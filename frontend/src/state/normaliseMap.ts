import type {
  CanvasBackground,
  FontFamily,
  LayoutType,
  LineStyle,
  MapSettings,
  MindMap,
  MindNode,
  NodeRelationship,
  NodeShape,
  RelationshipDirection,
  ThemeId,
  VersionCheck,
} from '../types/mindmap';
import { generateDetailId, generateMapId, generateNodeId, generateRelationshipId } from './ids';
import { VALID_RELATIONSHIP_STYLES } from './relationshipLayout';
import { CURRENT_SCHEMA_VERSION, checkMapCompatibility, migrateMindMap } from './schemaVersion';
import { DEFAULT_CUSTOM_PALETTE, sanitiseHexColor } from './themes';
import { buildNodeIndex, sanitiseLinksInTree } from './treeOps';

export const MAX_IMPORT_DEPTH = 256;
export const MAX_IMPORT_NODES = 25_000;

const VALID_LAYOUTS = new Set<LayoutType>([
  'mindmap',
  'right-tree',
  'left-tree',
  'org-down',
  'org-up',
  'radial',
]);
const VALID_LINE_STYLES = new Set<LineStyle>(['curved', 'elbow', 'straight']);
const VALID_RELATIONSHIP_DIRECTIONS = new Set<RelationshipDirection>([
  'forward',
  'backward',
  'both',
  'none',
]);
const VALID_THEMES = new Set<ThemeId>([
  'mint',
  'ocean',
  'sunset',
  'forest',
  'grape',
  'mono',
  'custom',
]);
const VALID_FONTS = new Set<FontFamily>(['inter', 'serif', 'mono']);
const VALID_BACKGROUNDS = new Set<CanvasBackground>(['dots', 'grid', 'plain']);
const VALID_SHAPES = new Set<NodeShape>(['auto', 'pill', 'round', 'box', 'text']);

function coerceNodeText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return '';
}

function hasAsciiControlChar(value: string, rejectWhitespace = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
    if (rejectWhitespace && /\s/.test(value[i])) return true;
  }
  return false;
}

export function stripAsciiControlChars(str: string): string {
  return Array.from(str, (c) => (hasAsciiControlChar(c) ? '' : c)).join('');
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  if (hasAsciiControlChar(trimmed, true)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.length > 0;
    }
    if (parsed.protocol === 'mailto:') {
      return parsed.pathname.trim().length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

export function isSafeAttachmentRelPath(relPath: string): boolean {
  const clean = relPath.trim().replace(/\\/g, '/');
  if (!clean.startsWith('.yourmind/attachments/')) return false;
  const fileName = clean.slice('.yourmind/attachments/'.length);
  if (!fileName || fileName.includes('/') || fileName.startsWith('.')) return false;
  if (fileName.toLowerCase().endsWith('.tmp')) return false;
  if (fileName.length > 180 || hasAsciiControlChar(fileName)) return false;
  return true;
}

function normaliseNodeLinks(raw: unknown): MindNode['links'] {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: NonNullable<MindNode['links']> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 100) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!isSafeExternalUrl(rawUrl)) continue;
    let id = typeof rec.id === 'string' ? stripAsciiControlChars(rec.id).trim() : '';
    if (!id || seen.has(id)) {
      id = generateDetailId('lnk');
    }
    seen.add(id);
    const title =
      typeof rec.title === 'string'
        ? stripAsciiControlChars(rec.title).trim().slice(0, 240)
        : '';
    out.push(title ? { id, url: rawUrl, title } : { id, url: rawUrl });
  }
  return out.length > 0 ? out : undefined;
}

function normaliseNodeAttachments(raw: unknown): MindNode['attachments'] {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: NonNullable<MindNode['attachments']> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 100) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawPath = typeof rec.path === 'string' ? rec.path.trim().replace(/\\/g, '/') : '';
    if (!isSafeAttachmentRelPath(rawPath)) continue;
    let id = typeof rec.id === 'string' ? stripAsciiControlChars(rec.id).trim() : '';
    if (!id || seen.has(id)) {
      id = generateDetailId('att');
    }
    seen.add(id);
    const fallbackName = rawPath.slice(rawPath.lastIndexOf('/') + 1);
    const name =
      (typeof rec.name === 'string' ? stripAsciiControlChars(rec.name).trim() : '') || fallbackName;
    const mimeType =
      typeof rec.mimeType === 'string'
        ? stripAsciiControlChars(rec.mimeType).trim().slice(0, 128)
        : undefined;
    const size =
      typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0
        ? Math.floor(rec.size)
        : undefined;
    const addedAt =
      typeof rec.addedAt === 'string'
        ? stripAsciiControlChars(rec.addedAt).trim().slice(0, 64)
        : undefined;
    out.push({
      id,
      name: name.slice(0, 180),
      path: rawPath,
      ...(mimeType ? { mimeType } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(addedAt ? { addedAt } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlySet<T>, fallback: T): T {
  return allowed.has(value as T) ? (value as T) : fallback;
}

function normaliseSettings(raw: unknown): MapSettings {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const layout = oneOf(src.layout, VALID_LAYOUTS, 'mindmap');
  const lineStyle = oneOf(src.lineStyle, VALID_LINE_STYLES, 'curved');
  const relationshipStyle = oneOf(src.relationshipStyle, VALID_RELATIONSHIP_STYLES, 'ghost');
  const theme = oneOf(src.theme, VALID_THEMES, 'mint');
  const font = oneOf(src.font, VALID_FONTS, 'inter');
  const background = oneOf(src.background, VALID_BACKGROUNDS, 'dots');

  let customPalette: string[] | undefined;
  if (Array.isArray(src.customPalette) && src.customPalette.length > 0) {
    const slice = src.customPalette.slice(0, 8);
    const hasAnyValid = slice.some((entry) => sanitiseHexColor(entry) !== '');
    if (hasAnyValid || theme === 'custom') {
      customPalette = Array.from({ length: 8 }, (_, idx) =>
        sanitiseHexColor(slice[idx], DEFAULT_CUSTOM_PALETTE[idx]),
      );
    }
  } else if (theme === 'custom') {
    customPalette = [...DEFAULT_CUSTOM_PALETTE];
  }

  return {
    layout,
    lineStyle,
    relationshipStyle,
    theme,
    ...(customPalette ? { customPalette } : {}),
    font,
    background,
  };
}

function normaliseRelationships(raw: unknown, root: MindNode): NodeRelationship[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const nodeIndex = buildNodeIndex(root);
  const out: NodeRelationship[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (out.length >= 2000) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const fromId = typeof rec.fromId === 'string' ? rec.fromId.trim() : '';
    const toId = typeof rec.toId === 'string' ? rec.toId.trim() : '';
    if (!fromId || !toId || fromId === toId) continue;
    if (!nodeIndex.has(fromId) || !nodeIndex.has(toId)) continue;

    let id = typeof rec.id === 'string' ? stripAsciiControlChars(rec.id).trim() : '';
    if (!id || seen.has(id)) {
      id = generateRelationshipId();
    }
    seen.add(id);

    const rawLabel =
      typeof rec.label === 'string' ? stripAsciiControlChars(rec.label).trim().slice(0, 160) : '';
    const direction = oneOf(rec.direction, VALID_RELATIONSHIP_DIRECTIONS, 'forward');
    const color = sanitiseHexColor(rec.color);
    const curveOffset =
      typeof rec.curveOffset === 'number' && Number.isFinite(rec.curveOffset)
        ? Math.round(Math.max(-600, Math.min(600, rec.curveOffset)) * 10) / 10
        : 0;

    out.push({
      id,
      fromId,
      toId,
      ...(rawLabel ? { label: rawLabel } : {}),
      direction,
      ...(color ? { color } : {}),
      ...(curveOffset !== 0 ? { curveOffset } : {}),
    });
  }

  return out.length > 0 ? out : undefined;
}

/**
 * Validates and normalises an arbitrary untrusted MindMap payload (from file
 * import or backend storage) into a safe, schema-conforming MindMap with
 * unique node IDs, bounded depth/size, valid settings, and sanitised colours.
 */
export function normaliseMindMap(raw: unknown, fallbackTitle = 'Untitled map'): MindMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('File does not appear to be a valid YourMind (.ymind) mind map');
  }

  const obj = raw as Record<string, unknown>;
  if (!obj.root || typeof obj.root !== 'object' || Array.isArray(obj.root)) {
    throw new Error('File does not appear to be a valid YourMind (.ymind) mind map');
  }

  const seenIds = new Set<string>();
  const ancestors = new Set<object>();
  let nodeCount = 0;

  const normaliseNode = (rawNode: unknown, depth: number): MindNode | null => {
    if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
      return null;
    }
    if (ancestors.has(rawNode) || nodeCount >= MAX_IMPORT_NODES) {
      return null;
    }
    nodeCount++;
    ancestors.add(rawNode);

    const rec = rawNode as Record<string, unknown>;
    let id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || id.includes('::') || seenIds.has(id)) {
      if (depth === 0 && !seenIds.has('root')) {
        id = 'root';
      } else {
        do {
          id = generateNodeId();
        } while (seenIds.has(id));
      }
    }
    seenIds.add(id);

    const text = coerceNodeText(rec.text);
    const rawNote =
      typeof rec.note === 'string' ? rec.note.split('\0').join('').replace(/\r\n/g, '\n') : '';
    const note = rawNote.trim().length > 0 ? rawNote.slice(0, 200_000) : undefined;
    const links = normaliseNodeLinks(rec.links);
    const attachments = normaliseNodeAttachments(rec.attachments);
    const side = rec.side === 'left' || rec.side === 'right' ? rec.side : undefined;
    const color = sanitiseHexColor(rec.color);
    const shape = VALID_SHAPES.has(rec.shape as NodeShape) ? (rec.shape as NodeShape) : undefined;
    const collapsed = rec.collapsed === true ? true : undefined;
    const rawLinkTo = typeof rec.linkTo === 'string' ? rec.linkTo.trim() : '';
    const linkTo = depth > 0 && rawLinkTo && !rawLinkTo.includes('::') ? rawLinkTo : undefined;

    const children: MindNode[] = [];
    if (depth < MAX_IMPORT_DEPTH && Array.isArray(rec.children)) {
      for (const rawChild of rec.children) {
        if (nodeCount >= MAX_IMPORT_NODES) break;
        const normChild = normaliseNode(rawChild, depth + 1);
        if (normChild) children.push(normChild);
      }
    }

    ancestors.delete(rawNode);

    return {
      id,
      text,
      ...(note ? { note } : {}),
      ...(links ? { links } : {}),
      ...(attachments ? { attachments } : {}),
      ...(side ? { side } : {}),
      ...(color ? { color } : {}),
      ...(shape ? { shape } : {}),
      ...(collapsed ? { collapsed } : {}),
      ...(linkTo ? { linkTo } : {}),
      children,
    };
  };

  const rawRoot = normaliseNode(obj.root, 0);
  if (!rawRoot) {
    throw new Error('File does not appear to be a valid YourMind (.ymind) mind map');
  }
  const root = sanitiseLinksInTree(rawRoot);
  const relationships = normaliseRelationships(obj.relationships, root);

  const now = new Date().toISOString();
  const safeFallback =
    typeof fallbackTitle === 'string' && fallbackTitle.trim().length > 0
      ? fallbackTitle.trim()
      : 'Untitled map';
  const rawTitle = typeof obj.title === 'string' && obj.title.trim().length > 0 ? obj.title : '';
  const title = rawTitle || (root.text.trim().length > 0 ? root.text : safeFallback);
  const version =
    typeof obj.version === 'number' && Number.isFinite(obj.version) && obj.version > 0
      ? Math.floor(obj.version)
      : 1;
  const appVersion =
    typeof obj.appVersion === 'string' && obj.appVersion.trim().length > 0
      ? stripAsciiControlChars(obj.appVersion).trim().replace(/^v/i, '').slice(0, 64)
      : undefined;
  const minAppVersion =
    typeof obj.minAppVersion === 'string' && obj.minAppVersion.trim().length > 0
      ? stripAsciiControlChars(obj.minAppVersion).trim().replace(/^v/i, '').slice(0, 64)
      : undefined;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0 ? obj.id.trim() : generateMapId();
  const createdAt =
    typeof obj.createdAt === 'string' && obj.createdAt.trim().length > 0 ? obj.createdAt : now;
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim().length > 0 ? obj.updatedAt : now;

  return {
    version,
    ...(appVersion ? { appVersion } : {}),
    ...(minAppVersion ? { minAppVersion } : {}),
    id,
    title,
    createdAt,
    updatedAt,
    settings: normaliseSettings(obj.settings),
    root,
    ...(relationships ? { relationships } : {}),
  };
}

/**
 * Parses a raw .ymind / .ymind.json string, runs version compatibility checks against
 * runningVersion, and auto-migrates older schemas (v1 -> v2) in memory.
 */
export function parseAndCheckMindMap(
  raw: string,
  fallbackTitle: string,
  runningVersion: string,
): { map: MindMap; compatibility: VersionCheck; migratedFromVersion: number } {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('File does not appear to be a valid YourMind (.ymind) mind map');
  }
  const obj = parsed as Record<string, unknown>;
  const rawVersion =
    typeof obj.version === 'number' && Number.isFinite(obj.version) && obj.version > 0
      ? Math.floor(obj.version)
      : 1;
  const rawAppVersion = typeof obj.appVersion === 'string' ? obj.appVersion : undefined;
  const rawMinAppVersion = typeof obj.minAppVersion === 'string' ? obj.minAppVersion : undefined;

  const compatibility = checkMapCompatibility(
    rawVersion,
    rawAppVersion,
    rawMinAppVersion,
    runningVersion,
  );

  let map = normaliseMindMap(parsed, fallbackTitle);
  let migratedFromVersion = 0;
  if (compatibility.status === 'migrated') {
    const mig = migrateMindMap(map);
    map = mig.map;
    migratedFromVersion = mig.migratedFromVersion;
  } else if (rawVersion > CURRENT_SCHEMA_VERSION) {
    map = { ...map, version: rawVersion };
  }

  return { map, compatibility, migratedFromVersion };
}

/**
 * Parses an imported .ymind / .ymind.json / .json file into a normalised MindMap.
 */
export function parseJsonToMap(raw: string, fallbackTitle: string): MindMap {
  const parsed: unknown = JSON.parse(raw);
  const normalised = normaliseMindMap(parsed, fallbackTitle);
  const migrated =
    normalised.version < CURRENT_SCHEMA_VERSION ? migrateMindMap(normalised).map : normalised;
  return {
    ...migrated,
    id: generateMapId(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Creates a brand-new MindMap document stamped with the current schema and app version.
 */
export function createEmptyMindMap(title: string, appVersion?: string): MindMap {
  const now = new Date().toISOString();
  const cleanTitle = title.trim() || 'Untitled map';
  return {
    version: CURRENT_SCHEMA_VERSION,
    ...(appVersion ? { appVersion: appVersion.replace(/^v/i, '') } : {}),
    id: generateMapId(),
    title: cleanTitle,
    createdAt: now,
    updatedAt: now,
    settings: {
      layout: 'mindmap',
      lineStyle: 'curved',
      theme: 'mint',
      font: 'inter',
      background: 'dots',
    },
    root: {
      id: 'root',
      text: cleanTitle,
      children: [],
    },
  };
}
