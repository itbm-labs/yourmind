import type { MindMap, MindNode } from '../types/mindmap';
import { computeLayout } from './layoutEngine';
import { getContrastTextColor, getFontCssStack } from './themes';
import { generateNodeId } from './treeOps';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface ExportVisualOptions {
  dark: boolean;
  transparent: boolean;
  scale?: number;
}

/**
 * Generates a standalone vector SVG document of the mind map suitable for
 * saving directly as .svg or rasterising onto a canvas for crisp PNG export.
 */
export function buildStandaloneSvg(map: MindMap, options: ExportVisualOptions): string {
  const layout = computeLayout(map.root, map.settings, options.dark);
  const pad = 56;
  const width = Math.max(320, Math.ceil(layout.bounds.width + pad * 2));
  const height = Math.max(220, Math.ceil(layout.bounds.height + pad * 2));
  const ox = -layout.bounds.minX + pad;
  const oy = -layout.bounds.minY + pad;

  const bg = options.dark ? '#111318' : '#f8fafc';
  const cardBg = options.dark ? '#1a1d24' : '#ffffff';
  const cardText = options.dark ? '#f1f5f9' : '#0f172a';
  const fontCss = getFontCssStack(map.settings.font);

  const edgesSvg = layout.edges
    .map(
      (e) =>
        `<path d="${e.path}" fill="none" stroke="${e.color}" stroke-width="${e.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`,
    )
    .join('\n    ');

  const nodesSvg = layout.nodes
    .map((n) => {
      const isFilled = n.depth <= 1 && n.resolvedShape !== 'text';
      const isTextOnly = n.resolvedShape === 'text';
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
        const fill = isFilled ? n.color : cardBg;
        const stroke = isFilled ? 'none' : n.color;
        const strokeW = isFilled ? 0 : 1.75;
        shapeEl = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" filter="url(#ym-shadow)" />`;
      }

      const textFill = isFilled ? getContrastTextColor(n.color) : cardText;
      const lineHeight = Math.round(n.fontSize * 1.38);
      const startY = n.cy - ((n.lines.length - 1) * lineHeight) / 2;

      const textLines = n.lines
        .map(
          (line, idx) =>
            `<tspan x="${n.cx}" y="${startY + idx * lineHeight}" dominant-baseline="central">${escapeXml(line)}</tspan>`,
        )
        .join('');

      const textEl = `<text text-anchor="middle" fill="${textFill}" font-family="${escapeXml(fontCss)}" font-size="${n.fontSize}" font-weight="${n.fontWeight}">${textLines}</text>`;
      return `<g>${shapeEl}${textEl}</g>`;
    })
    .join('\n    ');

  const bgRect = options.transparent
    ? ''
    : `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <filter id="ym-shadow" x="-12%" y="-12%" width="124%" height="132%">
      <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="${options.dark ? '#000000' : '#0f172a'}" flood-opacity="${options.dark ? '0.4' : '0.1'}" />
    </filter>
  </defs>
  ${bgRect}
  <g transform="translate(${ox}, ${oy})">
    ${edgesSvg}
    ${nodesSvg}
  </g>
</svg>`;
}

export function triggerFileDownload(blob: Blob, fileName: string): void {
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

export async function exportAsPng(map: MindMap, options: ExportVisualOptions): Promise<void> {
  const scale = options.scale ?? 2;
  const svg = buildStandaloneSvg(map, options);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to render SVG image for PNG export'));
      image.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(img.width * scale);
    canvas.height = Math.ceil(img.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('PNG encoding failed'));
      }, 'image/png');
    });
    triggerFileDownload(pngBlob, `${safeFilename(map.title)}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function exportAsMarkdown(map: MindMap): void {
  const lines: string[] = [];
  const walk = (node: MindNode, depth: number) => {
    const label = node.text.replace(/\n+/g, ' ').trim() || 'Untitled';
    if (depth === 0) {
      lines.push(`# ${label}`, '');
    } else if (depth === 1) {
      lines.push(`## ${label}`);
    } else {
      const indent = '  '.repeat(depth - 2);
      lines.push(`${indent}- ${label}`);
    }
    for (const child of node.children ?? []) {
      walk(child, depth + 1);
    }
    if (depth === 1) lines.push('');
  };
  walk(map.root, 0);
  const blob = new Blob([lines.join('\n').trimEnd() + '\n'], {
    type: 'text/markdown;charset=utf-8',
  });
  triggerFileDownload(blob, `${safeFilename(map.title)}.md`);
}

export function exportAsJson(map: MindMap): void {
  const blob = new Blob([JSON.stringify(map, null, 2) + '\n'], {
    type: 'application/json;charset=utf-8',
  });
  triggerFileDownload(blob, `${safeFilename(map.title)}.ymind.json`);
}

/**
 * Parses an imported Markdown file (# headings and indented -/* bullets)
 * into a MindMap document ready to save into the active vault folder.
 */
export function parseMarkdownToMap(markdown: string, fallbackTitle: string): MindMap {
  const rawLines = markdown.split(/\r?\n/);
  const now = new Date().toISOString();
  const root: MindNode = { id: 'root', text: fallbackTitle || 'Imported map', children: [] };

  const stack: Array<{ level: number; node: MindNode }> = [{ level: 0, node: root }];
  let rootSet = false;
  let lastHeadingLevel = 1;

  for (const raw of rawLines) {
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
      const level = hLevel;
      lastHeadingLevel = level;
      const node: MindNode = { id: generateNodeId(), text, children: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].node;
      parent.children = [...(parent.children ?? []), node];
      stack.push({ level, node });
      continue;
    }

    const listMatch = /^(\s*)[-*+]\s+(.+)$/.exec(raw);
    if (listMatch) {
      const indentSpaces = listMatch[1].replace(/\t/g, '  ').length;
      const listDepth = Math.floor(indentSpaces / 2) + 1;
      const level = lastHeadingLevel + listDepth;
      const text = listMatch[2].trim();
      const node: MindNode = { id: generateNodeId(), text, children: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].node;
      parent.children = [...(parent.children ?? []), node];
      stack.push({ level, node });
    }
  }

  // Assign alternating sides for Mind map both-sides readability.
  (root.children ?? []).forEach((child, idx) => {
    child.side = idx % 2 === 0 ? 'right' : 'left';
  });

  return {
    version: 1,
    id: 'map_' + Math.random().toString(36).slice(2, 10),
    title: root.text,
    createdAt: now,
    updatedAt: now,
    settings: {
      layout: 'mindmap',
      lineStyle: 'curved',
      theme: 'mint',
      font: 'inter',
      background: 'dots',
    },
    root,
  };
}

/**
 * Parses an imported .ymind.json / .json file into a normalised MindMap.
 */
export function parseJsonToMap(raw: string, fallbackTitle: string): MindMap {
  const parsed = JSON.parse(raw) as Partial<MindMap>;
  const now = new Date().toISOString();
  if (!parsed || typeof parsed !== 'object' || !parsed.root || typeof parsed.root.text !== 'string') {
    throw new Error('File does not appear to be a valid YourMind (.ymind.json) mind map');
  }
  return {
    version: parsed.version ?? 1,
    id: 'map_' + Math.random().toString(36).slice(2, 10),
    title: parsed.title || parsed.root.text || fallbackTitle,
    createdAt: parsed.createdAt || now,
    updatedAt: now,
    settings: {
      layout: parsed.settings?.layout || 'mindmap',
      lineStyle: parsed.settings?.lineStyle || 'curved',
      theme: parsed.settings?.theme || 'mint',
      customPalette: parsed.settings?.customPalette,
      font: parsed.settings?.font || 'inter',
      background: parsed.settings?.background || 'dots',
    },
    root: parsed.root,
  };
}

function safeFilename(title: string): string {
  return (title || 'yourmind-map').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'yourmind-map';
}
