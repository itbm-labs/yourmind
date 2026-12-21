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
import { computeLayout, unionBounds } from './layoutEngine';
import {
  VALID_RELATIONSHIP_STYLES,
  computeRoutedRelationships,
  resolveRelationshipStyle,
} from './relationshipLayout';
import {
  CURRENT_SCHEMA_VERSION,
  MAP_FILE_SUFFIX,
  checkMapCompatibility,
  migrateMindMap,
} from './schemaVersion';
import {
  DEFAULT_CUSTOM_PALETTE,
  getContrastTextColor,
  getFontCssStack,
  sanitiseHexColor,
} from './themes';
import {
  generateDetailId,
  generateMapId,
  generateNodeId,
  generateRelationshipId,
} from './ids';
import { buildNodeIndex, relationshipArrow, sanitiseLinksInTree } from './treeOps';

const MAX_IMPORT_DEPTH = 256;
const MAX_IMPORT_NODES = 25_000;
const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 100_000_000;
const MIN_PNG_SCALE = 0.25;
const FALLBACK_COLOR = '#0d8a78';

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

function isInvalidXmlCharCode(code: number): boolean {
  return (
    code <= 0x08 ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0xfffe ||
    code === 0xffff
  );
}

function stripInvalidXmlChars(str: string): string {
  return Array.from(str, (c) => (isInvalidXmlCharCode(c.charCodeAt(0)) ? '' : c)).join('');
}

function escapeXml(str: string): string {
  return stripInvalidXmlChars(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeNum(n: number): string {
  return escapeXml(String(Number.isFinite(n) ? n : 0));
}

interface ExportVisualOptions {
  dark: boolean;
  transparent: boolean;
  scale?: number;
}

function buildStandaloneSvgWithMetrics(
  map: MindMap,
  options: ExportVisualOptions,
): { svg: string; width: number; height: number } {
  const layout = computeLayout(map.root, map.settings, options.dark);
  const relStyle = resolveRelationshipStyle(map.settings);
  const relLayout = computeRoutedRelationships(
    map.relationships,
    layout,
    map.root,
    map.settings?.layout ?? 'mindmap',
    relStyle,
  );

  let { minX, minY, maxX, maxY } = unionBounds(layout.bounds, relLayout.bounds);
  for (const item of relLayout.items) {
    const labelHalfW = item.rel.label ? Math.max(36, item.rel.label.length * 4 + 14) : 16;
    minX = Math.min(minX, item.start.x - 12, item.end.x - 12, item.labelPos.x - labelHalfW);
    maxX = Math.max(maxX, item.start.x + 12, item.end.x + 12, item.labelPos.x + labelHalfW);
    minY = Math.min(minY, item.start.y - 12, item.end.y - 12, item.labelPos.y - 20);
    maxY = Math.max(maxY, item.start.y + 12, item.end.y + 12, item.labelPos.y + 20);
  }

  const pad = 56;
  const width = Math.max(320, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(220, Math.ceil(maxY - minY + pad * 2));
  const ox = -minX + pad;
  const oy = -minY + pad;

  const bg = options.dark ? '#111318' : '#f8fafc';
  const cardBg = options.dark ? '#1a1d24' : '#ffffff';
  const cardText = options.dark ? '#f1f5f9' : '#0f172a';
  const floodColor = options.dark ? '#000000' : '#0f172a';
  const floodOpacity = options.dark ? '0.4' : '0.1';
  const fontCss = getFontCssStack(map.settings?.font ?? 'inter');
  const escapedFontCss = escapeXml(fontCss);

  const relDefsSvg = relLayout.items
    .map((item, idx) => {
      const fromCol = sanitiseHexColor(item.fromColor, FALLBACK_COLOR);
      const toCol = sanitiseHexColor(item.toColor, FALLBACK_COLOR);
      return [
        `<linearGradient id="ym-rg-${idx}" gradientUnits="userSpaceOnUse" x1="${escapeNum(item.start.x)}" y1="${escapeNum(item.start.y)}" x2="${escapeNum(item.end.x)}" y2="${escapeNum(item.end.y)}">` +
          `<stop offset="0%" stop-color="${escapeXml(fromCol)}" />` +
          `<stop offset="100%" stop-color="${escapeXml(toCol)}" />` +
          `</linearGradient>`,
        `<marker id="ym-ra-end-${idx}" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill="${escapeXml(toCol)}" /></marker>`,
        `<marker id="ym-ra-start-${idx}" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5 z" fill="${escapeXml(fromCol)}" /></marker>`,
      ].join('\n    ');
    })
    .join('\n    ');

  const edgesSvg = layout.edges
    .map((e) => {
      const safeColor = sanitiseHexColor(e.color, FALLBACK_COLOR);
      const dashAttr = e.isLinked ? ' stroke-dasharray="5 3.5"' : '';
      return `<path d="${escapeXml(e.path)}" fill="none" stroke="${escapeXml(safeColor)}" stroke-width="${escapeNum(e.strokeWidth)}"${dashAttr} stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join('\n    ');

  const nodesSvg = layout.nodes
    .map((n) => {
      const safeColor = sanitiseHexColor(n.color, FALLBACK_COLOR);
      const isFilled = n.depth <= 1 && n.resolvedShape !== 'text';
      const isTextOnly = n.resolvedShape === 'text';
      const isLinked = n.linkRole !== 'none';
      const rx =
        n.resolvedShape === 'pill'
          ? n.h / 2
          : n.resolvedShape === 'box'
            ? 3
            : n.depth === 0
              ? 14
              : 10;

      let shapeEl = '';
      if (!isTextOnly) {
        const fill = isFilled ? safeColor : cardBg;
        const stroke = isFilled ? (isLinked ? getContrastTextColor(safeColor) : 'none') : safeColor;
        const strokeW = isFilled ? (isLinked ? 1.75 : 0) : isLinked ? 2 : 1.75;
        const dashAttr = isLinked ? ' stroke-dasharray="6 3.5"' : '';
        shapeEl = `<rect x="${escapeNum(n.x)}" y="${escapeNum(n.y)}" width="${escapeNum(n.w)}" height="${escapeNum(n.h)}" rx="${escapeNum(rx)}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${escapeNum(strokeW)}"${dashAttr} filter="url(#ym-shadow)" />`;
      } else if (isLinked) {
        shapeEl = `<rect x="${escapeNum(n.x)}" y="${escapeNum(n.y)}" width="${escapeNum(n.w)}" height="${escapeNum(n.h)}" rx="8" fill="none" stroke="${escapeXml(safeColor)}" stroke-width="1.5" stroke-dasharray="5 3.5" />`;
      }

      const textFill = isFilled ? getContrastTextColor(safeColor) : cardText;
      const lineHeight = Math.round(n.fontSize * 1.38);
      const startY = n.cy - ((n.lines.length - 1) * lineHeight) / 2;
      const textCenterX = n.details.hasAny ? n.cx - n.detailClusterWidth * 0.42 : n.cx;

      const textLines = n.lines
        .map(
          (line, idx) =>
            `<tspan x="${escapeNum(textCenterX)}" y="${escapeNum(startY + idx * lineHeight)}" dominant-baseline="central">${escapeXml(line)}</tspan>`,
        )
        .join('');

      const textEl = `<text text-anchor="middle" fill="${escapeXml(textFill)}" font-family="${escapedFontCss}" font-size="${escapeNum(n.fontSize)}" font-weight="${escapeNum(n.fontWeight)}">${textLines}</text>`;

      let detailSvg = '';
      if (n.details.hasAny) {
        const iconColor = isFilled ? textFill : safeColor;
        const glyphs: string[] = [];
        let cursorX = n.x + n.w - (n.depth === 0 ? 18 : n.depth === 1 ? 14 : 11);
        const iconY = n.cy;
        if (n.details.attachmentCount > 0) {
          cursorX -= 6;
          glyphs.push(
            `<circle cx="${escapeNum(cursorX)}" cy="${escapeNum(iconY)}" r="3.2" fill="${escapeXml(iconColor)}" opacity="0.72" />`,
          );
          cursorX -= 7;
        }
        if (n.details.linkCount > 0) {
          cursorX -= 6;
          glyphs.push(
            `<circle cx="${escapeNum(cursorX)}" cy="${escapeNum(iconY)}" r="3.2" fill="none" stroke="${escapeXml(iconColor)}" stroke-width="1.35" opacity="0.78" />`,
          );
          cursorX -= 7;
        }
        if (n.details.hasNote) {
          cursorX -= 8;
          glyphs.push(
            `<rect x="${escapeNum(cursorX)}" y="${escapeNum(iconY - 4)}" width="8" height="8" rx="1.5" fill="none" stroke="${escapeXml(iconColor)}" stroke-width="1.25" opacity="0.78" />` +
              `<line x1="${escapeNum(cursorX + 2)}" y1="${escapeNum(iconY - 1.2)}" x2="${escapeNum(cursorX + 6)}" y2="${escapeNum(iconY - 1.2)}" stroke="${escapeXml(iconColor)}" stroke-width="1.1" opacity="0.78" />` +
              `<line x1="${escapeNum(cursorX + 2)}" y1="${escapeNum(iconY + 1.5)}" x2="${escapeNum(cursorX + 5)}" y2="${escapeNum(iconY + 1.5)}" stroke="${escapeXml(iconColor)}" stroke-width="1.1" opacity="0.78" />`,
          );
        }
        detailSvg = glyphs.join('');
      }

      return `<g>${shapeEl}${textEl}${detailSvg}</g>`;
    })
    .join('\n    ');

  const relationshipsSvg = relLayout.items
    .map((item, idx) => {
      const toCol = sanitiseHexColor(item.toColor, FALLBACK_COLOR);
      const showEnd = item.direction === 'forward' || item.direction === 'both';
      const showStart = item.direction === 'backward' || item.direction === 'both';
      const mEnd = showEnd ? ` marker-end="url(#ym-ra-end-${idx})"` : '';
      const mStart = showStart ? ` marker-start="url(#ym-ra-start-${idx})"` : '';
      const lineEl = `<path d="${escapeXml(item.path)}" fill="none" stroke="url(#ym-rg-${idx})" stroke-width="1.9" stroke-dasharray="5 4" stroke-linecap="round" stroke-linejoin="round" opacity="0.88"${mStart}${mEnd} />`;

      let labelEl = '';
      if (item.rel.label) {
        const pillW = Math.max(46, Math.min(200, item.rel.label.length * 6.8 + 18));
        const pillH = 22;
        labelEl =
          `<rect x="${escapeNum(item.labelPos.x - pillW / 2)}" y="${escapeNum(item.labelPos.y - pillH / 2)}" width="${escapeNum(pillW)}" height="${escapeNum(pillH)}" rx="11" fill="${escapeXml(cardBg)}" stroke="${escapeXml(toCol)}" stroke-width="1.25" />` +
          `<text x="${escapeNum(item.labelPos.x)}" y="${escapeNum(item.labelPos.y + 0.5)}" text-anchor="middle" dominant-baseline="central" fill="${escapeXml(cardText)}" font-family="${escapedFontCss}" font-size="11.5" font-weight="550">${escapeXml(item.rel.label)}</text>`;
      }

      return `<g>${lineEl}${labelEl}</g>`;
    })
    .join('\n    ');

  const bgRect = options.transparent
    ? ''
    : `<rect x="0" y="0" width="${escapeNum(width)}" height="${escapeNum(height)}" fill="${escapeXml(bg)}" />`;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${escapeNum(width)}" height="${escapeNum(height)}" viewBox="0 0 ${escapeNum(width)} ${escapeNum(height)}">
  <defs>
    <filter id="ym-shadow" x="-12%" y="-12%" width="124%" height="132%">
      <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="${escapeXml(floodColor)}" flood-opacity="${escapeXml(floodOpacity)}" />
    </filter>
    ${relDefsSvg}
  </defs>
  ${bgRect}
  <g transform="translate(${escapeNum(ox)}, ${escapeNum(oy)})">
    ${edgesSvg}
    ${nodesSvg}
    ${relationshipsSvg}
  </g>
</svg>`;

  return { svg, width, height };
}

/**
 * Generates a standalone vector SVG document of the mind map suitable for
 * saving directly as .svg or rasterising onto a canvas for crisp PNG export.
 */
function buildStandaloneSvg(map: MindMap, options: ExportVisualOptions): string {
  return buildStandaloneSvgWithMetrics(map, options).svg;
}

function triggerFileDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportAsSvg(map: MindMap, options: ExportVisualOptions): void {
  const svg = buildStandaloneSvg(map, options);
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerFileDownload(blob, `${safeFilename(map.title)}.svg`);
}

function computeSafePngDimensions(
  srcWidth: number,
  srcHeight: number,
  requestedScale: number,
): { width: number; height: number } {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    throw new Error('Failed to measure SVG dimensions for PNG export');
  }

  const dimLimitScale = Math.min(MAX_PNG_DIMENSION / srcWidth, MAX_PNG_DIMENSION / srcHeight);
  const areaLimitScale = Math.sqrt(MAX_PNG_PIXELS / (srcWidth * srcHeight));
  const maxAllowedScale = Math.min(dimLimitScale, areaLimitScale);

  if (!Number.isFinite(maxAllowedScale) || maxAllowedScale < MIN_PNG_SCALE) {
    throw new Error(
      `Mind map (${Math.ceil(srcWidth)}×${Math.ceil(srcHeight)} px) is too large to export as PNG. Please export as SVG instead, or collapse some branches.`,
    );
  }

  const effectiveScale = Math.min(requestedScale, maxAllowedScale);
  const targetWidth = Math.min(MAX_PNG_DIMENSION, Math.max(1, Math.floor(srcWidth * effectiveScale)));
  const targetHeight = Math.min(MAX_PNG_DIMENSION, Math.max(1, Math.floor(srcHeight * effectiveScale)));

  if (targetWidth * targetHeight > MAX_PNG_PIXELS) {
    throw new Error(
      `Mind map (${Math.ceil(srcWidth)}×${Math.ceil(srcHeight)} px) exceeds maximum PNG pixel limit. Please export as SVG instead.`,
    );
  }

  return { width: targetWidth, height: targetHeight };
}

export async function exportAsPng(map: MindMap, options: ExportVisualOptions): Promise<void> {
  const requestedScale =
    typeof options.scale === 'number' && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : 2;

  const { svg, width: svgWidth, height: svgHeight } = buildStandaloneSvgWithMetrics(map, options);
  // Pre-validate dimensions before allocating an image or canvas.
  computeSafePngDimensions(svgWidth, svgHeight, requestedScale);

  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  let canvas: HTMLCanvasElement | null = null;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to render SVG image for PNG export'));
      image.src = url;
    });

    const imgW = img.naturalWidth || img.width || svgWidth;
    const imgH = img.naturalHeight || img.height || svgHeight;
    const { width: targetWidth, height: targetHeight } = computeSafePngDimensions(
      imgW,
      imgH,
      requestedScale,
    );

    canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas!.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('PNG encoding failed'));
      }, 'image/png');
    });
    triggerFileDownload(pngBlob, `${safeFilename(map.title)}.png`);
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    URL.revokeObjectURL(url);
  }
}

export function exportAsMarkdown(map: MindMap): void {
  const lines: string[] = [];
  const index = buildNodeIndex(map.root);
  const activeCanonical = new Set<string>();

  const walk = (node: MindNode, depth: number) => {
    if (!node || typeof node !== 'object' || depth > MAX_IMPORT_DEPTH) {
      return;
    }
    const isAlias = Boolean(node.linkTo && index.has(node.linkTo));
    const canonical = isAlias ? index.get(node.linkTo!)! : node;
    const rawText = typeof canonical.text === 'string' ? canonical.text : '';
    const baseLabel = rawText.replace(/\n+/g, ' ').trim() || 'Untitled';
    const label = isAlias ? `${baseLabel} (linked)` : baseLabel;
    const detailIndent = depth >= 2 ? '  '.repeat(depth - 1) : '';
    if (depth === 0) {
      lines.push(`# ${label}`, '');
    } else if (depth === 1) {
      lines.push(`## ${label}`);
    } else {
      const indent = '  '.repeat(depth - 2);
      lines.push(`${indent}- ${label}`);
    }

    if (typeof canonical.note === 'string' && canonical.note.trim().length > 0) {
      for (const noteLine of canonical.note.trim().split(/\r?\n/)) {
        lines.push(noteLine.trim().length > 0 ? `${detailIndent}> ${noteLine}` : `${detailIndent}>`);
      }
      if (depth <= 1) lines.push('');
    }
    if (Array.isArray(canonical.links) && canonical.links.length > 0) {
      for (const link of canonical.links) {
        const title = link.title?.trim() || link.url;
        lines.push(`${detailIndent}- Link: [${title}](${link.url})`);
      }
    }
    if (Array.isArray(canonical.attachments) && canonical.attachments.length > 0) {
      for (const att of canonical.attachments) {
        lines.push(`${detailIndent}- Attachment: \`${att.name}\` (\`${att.path}\`)`);
      }
    }

    if (!activeCanonical.has(canonical.id)) {
      activeCanonical.add(canonical.id);
      const children = Array.isArray(canonical.children) ? canonical.children : [];
      for (const child of children) {
        walk(child, depth + 1);
      }
      activeCanonical.delete(canonical.id);
    }
    if (depth === 1) lines.push('');
  };

  walk(map.root, 0);

  if (Array.isArray(map.relationships) && map.relationships.length > 0) {
    const validRels = map.relationships.filter(
      (r) => index.has(r.fromId) && index.has(r.toId) && r.fromId !== r.toId,
    );
    if (validRels.length > 0) {
      lines.push('', '## Connections');
      for (const rel of validRels) {
        const fromText =
          (index.get(rel.fromId)?.text || 'Untitled').replace(/\n+/g, ' ').trim() || 'Untitled';
        const toText =
          (index.get(rel.toId)?.text || 'Untitled').replace(/\n+/g, ' ').trim() || 'Untitled';
        const arrow = relationshipArrow(rel.direction);        const labelSuffix = rel.label?.trim() ? ` *(${rel.label.trim()})*` : '';
        lines.push(`- **${fromText}** ${arrow} **${toText}**${labelSuffix}`);
      }
    }
  }

  const blob = new Blob([lines.join('\n').trimEnd() + '\n'], {
    type: 'text/markdown;charset=utf-8',
  });
  triggerFileDownload(blob, `${safeFilename(map.title)}.md`);
}

export function exportAsJson(map: MindMap): void {
  const blob = new Blob([JSON.stringify(map, null, 2) + '\n'], {
    type: 'application/json;charset=utf-8',
  });
  triggerFileDownload(blob, `${safeFilename(map.title)}${MAP_FILE_SUFFIX}`);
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

/**
 * Parses an imported Markdown file (# headings and indented -/* bullets)
 * into a MindMap document ready to save into the active vault folder.
 */
export function parseMarkdownToMap(markdown: string, fallbackTitle: string): MindMap {
  const safeMarkdown = typeof markdown === 'string' ? markdown : '';
  const rawLines = safeMarkdown.split(/\r?\n/);
  const now = new Date().toISOString();
  const safeFallback =
    typeof fallbackTitle === 'string' && fallbackTitle.trim().length > 0
      ? fallbackTitle.trim()
      : 'Imported map';
  const root: MindNode = { id: 'root', text: safeFallback, children: [] };

  const stack: Array<{ level: number; node: MindNode }> = [{ level: 0, node: root }];
  let rootSet = false;
  let lastHeadingLevel = 1;
  let nodeCount = 1;
  let activeFence: { char: '`' | '~'; length: number } | null = null;

  const pushNodeAtLevel = (level: number, text: string): boolean => {
    if (nodeCount >= MAX_IMPORT_NODES) return false;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }
    while (stack.length > MAX_IMPORT_DEPTH) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].node;
    if (!Array.isArray(parent.children)) {
      parent.children = [];
    }
    const node: MindNode = { id: generateNodeId(), text, children: [] };
    parent.children.push(node);
    nodeCount++;
    stack.push({ level, node });
    return true;
  };

  for (const raw of rawLines) {
    if (activeFence) {
      const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(raw);
      if (
        closeMatch &&
        closeMatch[1][0] === activeFence.char &&
        closeMatch[1].length >= activeFence.length
      ) {
        activeFence = null;
      }
      continue;
    }

    const fenceOpen = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fenceOpen) {
      const marker = fenceOpen[1];
      const char = marker[0] as '`' | '~';
      const info = fenceOpen[2];
      if (!(char === '`' && info.includes('`'))) {
        activeFence = { char, length: marker.length };
        continue;
      }
    }

    const trimmed = raw.trim();
    if (!trimmed) continue;

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const hLevel = headingMatch[1].length;
      const text = headingMatch[2].trim();
      if (hLevel === 1 && !rootSet && (root.children?.length ?? 0) === 0) {
        root.text = text;
        rootSet = true;
        lastHeadingLevel = 1;
        continue;
      }
      lastHeadingLevel = hLevel;
      if (!pushNodeAtLevel(hLevel, text)) break;
      continue;
    }

    const listMatch = /^(\s*)[-*+]\s+(.+)$/.exec(raw);
    if (listMatch) {
      const indentRaw = listMatch[1];
      let indentSpaces = 0;
      const maxIndentChars = MAX_IMPORT_DEPTH * 2;
      for (let i = 0; i < indentRaw.length && indentSpaces < maxIndentChars; i++) {
        indentSpaces += indentRaw[i] === '\t' ? 2 : 1;
      }
      const listDepth = Math.min(Math.floor(indentSpaces / 2) + 1, MAX_IMPORT_DEPTH);
      const level = lastHeadingLevel + listDepth;
      const text = listMatch[2].trim();
      if (!pushNodeAtLevel(level, text)) break;
    }
  }

  // Assign alternating sides for Mind map both-sides readability.
  (root.children ?? []).forEach((child, idx) => {
    child.side = idx % 2 === 0 ? 'right' : 'left';
  });

  return {
    version: CURRENT_SCHEMA_VERSION,
    id: generateMapId(),
    title: root.text,
    createdAt: now,
    updatedAt: now,
    settings: {
      layout: 'mindmap',
      lineStyle: 'curved',
      relationshipStyle: 'ghost',
      theme: 'mint',
      font: 'inter',
      background: 'dots',
    },
    root,
  };
}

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

function isSafeAttachmentRelPath(relPath: string): boolean {
  const clean = relPath.trim().replace(/\\/g, '/');
  if (!clean.startsWith('.yourmind/attachments/')) return false;
  const fileName = clean.slice('.yourmind/attachments/'.length);
  if (!fileName || fileName.includes('/') || fileName.startsWith('.')) return false;
  if (fileName === '.' || fileName === '..' || fileName.toLowerCase().endsWith('.tmp')) return false;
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

function stripAsciiControlChars(str: string): string {
  return Array.from(str, (c) => (hasAsciiControlChar(c) ? '' : c)).join('');
}

function safeFilename(title: unknown): string {
  const raw = typeof title === 'string' ? title : '';
  const cleaned = stripAsciiControlChars(raw)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 120)
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || 'yourmind-map';
}
