import type { MindMap, MindNode, NodeRelationship, RelationshipDirection } from '../types/mindmap';
import { generateDetailId, generateNodeId, generateRelationshipId } from './ids';
import {
  MAX_IMPORT_DEPTH,
  MAX_IMPORT_NODES,
  isSafeAttachmentRelPath,
  isSafeExternalUrl,
  normaliseMindMap,
} from './normaliseMap';
import { CURRENT_SCHEMA_VERSION } from './schemaVersion';
import { buildNodeIndex, relationshipArrow } from './treeOps';

const CONNECTIONS_HEADING = 'Connections';

function singleLineText(node: MindNode | undefined): string {
  const text = typeof node?.text === 'string' ? node.text : '';
  return text.replace(/\n+/g, ' ').trim() || 'Untitled';
}

/**
 * Writes a map as Markdown: headings for the first two levels, bullets below them, and quotes for
 * notes. `parseMarkdownToMap` reads all of this back.
 */
export function mapToMarkdown(map: MindMap): string {
  const lines: string[] = [];
  const index = buildNodeIndex(map.root);
  const activeCanonical = new Set<string>();

  const walk = (node: MindNode, depth: number) => {
    if (!node || typeof node !== 'object' || depth > MAX_IMPORT_DEPTH) {
      return;
    }
    const isAlias = Boolean(node.linkTo && index.has(node.linkTo));
    const canonical = isAlias ? index.get(node.linkTo!)! : node;
    const baseLabel = singleLineText(canonical);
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
      lines.push('', `## ${CONNECTIONS_HEADING}`);
      for (const rel of validRels) {
        const fromText = singleLineText(index.get(rel.fromId));
        const toText = singleLineText(index.get(rel.toId));
        const arrow = relationshipArrow(rel.direction);
        const labelSuffix = rel.label?.trim() ? ` *(${rel.label.trim()})*` : '';
        lines.push(`- **${fromText}** ${arrow} **${toText}**${labelSuffix}`);
      }
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

const ARROW_DIRECTIONS = new Map<string, RelationshipDirection>(
  (['forward', 'backward', 'both', 'none'] as const).map((d) => [relationshipArrow(d), d]),
);

/** Reads a link or attachment that `mapToMarkdown` wrote as a list item, and adds it to `node`. */
function readDetailItem(node: MindNode, text: string): boolean {
  const link = /^Link: \[(.*)\]\((\S+)\)$/.exec(text);
  if (link && isSafeExternalUrl(link[2])) {
    const [, title, url] = link;
    (node.links ??= []).push({
      id: generateDetailId('lnk'),
      url,
      ...(title && title !== url ? { title } : {}),
    });
    return true;
  }
  const attachment = /^Attachment: `(.+)` \(`(.+)`\)$/.exec(text);
  if (attachment && isSafeAttachmentRelPath(attachment[2])) {
    const [, name, path] = attachment;
    (node.attachments ??= []).push({ id: generateDetailId('att'), name, path });
    return true;
  }
  return false;
}

/**
 * Turns the "Connections" list that `mapToMarkdown` wrote back into connections. A line stays in
 * the map as a node if its names are missing or match more than one node.
 */
function takeConnections(root: MindNode): NodeRelationship[] {
  const section = root.children?.at(-1);
  if (section?.text !== CONNECTIONS_HEADING) return [];
  root.children?.pop();

  const idByName = new Map<string, string | null>();
  for (const node of buildNodeIndex(root).values()) {
    idByName.set(node.text, idByName.has(node.text) ? null : node.id);
  }

  const relationships: NodeRelationship[] = [];
  section.children = section.children?.filter((item) => {
    const match = /^\*\*(.+)\*\* ([←→↔—]) \*\*(.+?)\*\*(?: \*\((.+)\)\*)?$/.exec(item.text);
    const fromId = match && idByName.get(match[1]);
    const toId = match && idByName.get(match[3]);
    if (!match || !fromId || !toId || item.children?.length) return true;
    relationships.push({
      id: generateRelationshipId(),
      fromId,
      toId,
      direction: ARROW_DIRECTIONS.get(match[2]),
      ...(match[4] ? { label: match[4] } : {}),
    });
    return false;
  });
  if (relationships.length === 0 || section.children?.length || section.note) {
    root.children?.push(section);
  }
  return relationships;
}

/**
 * Parses Markdown into a map. Headings, bullets, and numbered items become nodes, and a quote
 * becomes the note of the node above it.
 */
export function parseMarkdownToMap(markdown: string, fallbackTitle: string): MindMap {
  const root: MindNode = {
    id: 'root',
    text: fallbackTitle.trim() || 'Imported map',
    children: [],
  };
  const stack: Array<{ level: number; node: MindNode }> = [{ level: 0, node: root }];
  let rootSet = false;
  let lastHeadingLevel = 1;
  let nodeCount = 1;
  let activeFence: { char: string; length: number } | null = null;
  let previousWasQuote = false;

  /** Closes the nodes at `level` and below, and returns the parent for a node at that level. */
  const openParentFor = (level: number): MindNode => {
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    while (stack.length > MAX_IMPORT_DEPTH) stack.pop();
    return stack[stack.length - 1].node;
  };

  const pushNode = (level: number, text: string): boolean => {
    if (nodeCount >= MAX_IMPORT_NODES) return false;
    const node: MindNode = { id: generateNodeId(), text, children: [] };
    (openParentFor(level).children ??= []).push(node);
    nodeCount++;
    stack.push({ level, node });
    return true;
  };

  for (const raw of markdown.split(/\r?\n/)) {
    const quote = activeFence ? null : /^\s*> ?(.*)$/.exec(raw);
    if (quote) {
      const { node } = stack[stack.length - 1];
      if (node.note === undefined) node.note = quote[1];
      else node.note += `${previousWasQuote ? '\n' : '\n\n'}${quote[1]}`;
      previousWasQuote = true;
      continue;
    }
    previousWasQuote = false;

    // Skip fenced code blocks, because a line of code can look like a heading or a bullet.
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (activeFence) {
      const closes =
        fence !== null &&
        fence[1][0] === activeFence.char &&
        fence[1].length >= activeFence.length &&
        fence[2].trim() === '';
      if (closes) activeFence = null;
      continue;
    }
    if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      activeFence = { char: fence[1][0], length: fence[1].length };
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(raw.trim());
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      lastHeadingLevel = level;
      if (level === 1 && !rootSet && root.children?.length === 0) {
        root.text = text;
        rootSet = true;
      } else if (!pushNode(level, text)) {
        break;
      }
      continue;
    }

    const item = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+(.+)$/.exec(raw);
    if (item) {
      const indent = item[1].replace(/\t/g, '  ').length;
      const depth = Math.min(Math.floor(indent / 2) + 1, MAX_IMPORT_DEPTH);
      const level = lastHeadingLevel + depth;
      const text = item[2].trim();
      if (readDetailItem(openParentFor(level), text)) continue;
      if (!pushNode(level, text)) break;
    }
  }

  const relationships = takeConnections(root);
  // Assign alternating sides so that the map is balanced around its centre.
  root.children?.forEach((child, idx) => {
    child.side = idx % 2 === 0 ? 'right' : 'left';
  });
  return normaliseMindMap({
    version: CURRENT_SCHEMA_VERSION,
    title: root.text,
    root,
    relationships,
  });
}
