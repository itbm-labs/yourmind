import type { MindMap } from '../types/mindmap';
import { computeLayout, unionBounds } from './layoutEngine';
import { mapToMarkdown } from './markdownMap';
import { stripAsciiControlChars } from './normaliseMap';
import { computeRoutedRelationships, resolveRelationshipStyle } from './relationshipLayout';
import { MAP_FILE_SUFFIX } from './schemaVersion';
import { getContrastTextColor, getFontCssStack, sanitiseHexColor } from './themes';

const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 100_000_000;
const MIN_PNG_SCALE = 0.25;
const FALLBACK_COLOR = '#0d8a78';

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
  const blob = new Blob([mapToMarkdown(map)], { type: 'text/markdown;charset=utf-8' });
  triggerFileDownload(blob, `${safeFilename(map.title)}.md`);
}

export function exportAsJson(map: MindMap): void {
  const blob = new Blob([JSON.stringify(map, null, 2) + '\n'], {
    type: 'application/json;charset=utf-8',
  });
  triggerFileDownload(blob, `${safeFilename(map.title)}${MAP_FILE_SUFFIX}`);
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
