import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { isSafeExternalUrl } from '../state/exportImport';

interface MarkdownViewProps {
  content: string;
  onOpenUrl: (url: string) => void;
  onToggleTask?: (lineIndex: number, nextChecked: boolean) => void;
}

type TableAlign = 'left' | 'center' | 'right';

interface ListItemNode {
  lineIndex: number;
  text: string;
  task?: boolean;
  children: ListBlockNode[];
}

interface ListBlockNode {
  type: 'list';
  ordered: boolean;
  start: number;
  items: ListItemNode[];
}

type BlockNode =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; blocks: BlockNode[] }
  | { type: 'hr' }
  | { type: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | ListBlockNode;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += trimmed[i];
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(line: string, expectedCols: number): TableAlign[] | null {
  if (!line.includes('|') && !/^\s*:?-{3,}:?\s*$/.test(line)) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0 || cells.length !== expectedCols) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function countIndent(raw: string): number {
  let n = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === ' ') n += 1;
    else if (raw[i] === '\t') n += 2;
    else break;
  }
  return n;
}

const LIST_ITEM_RE = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))[ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/;
const HR_RE = /^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^[ \t]{0,3}>/.test(line)) return true;
  if (LIST_ITEM_RE.test(line)) return true;
  if (idx + 1 < lines.length && line.includes('|')) {
    const headerCells = splitTableRow(line);
    if (headerCells.length >= 2 && parseTableSeparator(lines[idx + 1], headerCells.length)) {
      return true;
    }
  }
  return false;
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseOffset: number,
  depth: number,
): { block: ListBlockNode; nextIndex: number } {
  const firstMatch = LIST_ITEM_RE.exec(lines[startIdx]);
  const baseIndent = firstMatch ? countIndent(firstMatch[1]) : 0;
  const ordered = Boolean(firstMatch?.[3]);
  const startNum = firstMatch?.[3] ? Math.max(1, parseInt(firstMatch[3], 10) || 1) : 1;

  const items: ListItemNode[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      // Peek ahead to see if the list continues at the same indent and list kind.
      let peek = i + 1;
      while (peek < lines.length && lines[peek].trim() === '') peek++;
      if (peek >= lines.length) {
        i = peek;
        break;
      }
      const nextMatch = LIST_ITEM_RE.exec(lines[peek]);
      if (nextMatch && countIndent(nextMatch[1]) === baseIndent && Boolean(nextMatch[3]) === ordered) {
        i = peek;
        continue;
      }
      break;
    }

    const match = LIST_ITEM_RE.exec(line);
    if (!match) break;

    const indent = countIndent(match[1]);
    if (indent < baseIndent) break;

    if (indent > baseIndent) {
      if (items.length > 0 && depth < 12) {
        const sub = parseListBlock(lines, i, baseOffset, depth + 1);
        items[items.length - 1].children.push(sub.block);
        i = sub.nextIndex;
        continue;
      }
      break;
    }

    if (Boolean(match[3]) !== ordered) break;

    let body = match[5] ?? '';
    let task: boolean | undefined;
    const taskMatch = TASK_PREFIX_RE.exec(body);
    if (taskMatch) {
      task = taskMatch[1].toLowerCase() === 'x';
      body = taskMatch[2];
    }

    const itemLineIndex = baseOffset + i;
    const continuationLines: string[] = [body];
    i++;

    // Collect indented continuation lines that aren't nested list markers.
    while (i < lines.length) {
      const nextLine = lines[i];
      if (nextLine.trim() === '') break;
      if (LIST_ITEM_RE.test(nextLine)) break;
      if (FENCE_OPEN_RE.test(nextLine) || HEADING_RE.test(nextLine) || HR_RE.test(nextLine)) break;
      if (/^[ \t]{0,3}>/.test(nextLine)) break;
      if (countIndent(nextLine) >= baseIndent + 2) {
        continuationLines.push(nextLine.trim());
        i++;
      } else {
        break;
      }
    }

    const item: ListItemNode = {
      lineIndex: itemLineIndex,
      text: continuationLines.join('\n'),
      ...(task !== undefined ? { task } : {}),
      children: [],
    };
    items.push(item);

    // Attach immediately following indented nested lists.
    while (i < lines.length && depth < 12) {
      const subMatch = LIST_ITEM_RE.exec(lines[i]);
      if (subMatch && countIndent(subMatch[1]) > baseIndent) {
        const sub = parseListBlock(lines, i, baseOffset, depth + 1);
        item.children.push(sub.block);
        i = sub.nextIndex;
      } else {
        break;
      }
    }
  }

  return {
    block: { type: 'list', ordered, start: startNum, items },
    nextIndex: i,
  };
}

function parseBlocks(lines: string[], baseOffset = 0, depth = 0): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const marker = fence[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const info = fence[2].trim();
      if (!(fenceChar === '`' && info.includes('`'))) {
        const lang = info.split(/\s+/)[0] ?? '';
        const codeLines: string[] = [];
        i++;
        while (i < lines.length) {
          const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
          if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
        continue;
      }
    }

    // Horizontal rule (check before list since `- - -` could resemble list)
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        text: (heading[2] ?? '').trim(),
      });
      i++;
      continue;
    }

    // Blockquote
    if (/^[ \t]{0,3}>/.test(line) && depth < 8) {
      const quoteStart = i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^[ \t]{0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^[ \t]{0,3}>[ \t]?/, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseBlocks(quoteLines, baseOffset + quoteStart, depth + 1),
      });
      continue;
    }

    // GFM Table
    if (i + 1 < lines.length && line.includes('|')) {
      const headers = splitTableRow(line);
      const aligns = headers.length >= 2 ? parseTableSeparator(lines[i + 1], headers.length) : null;
      if (aligns) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          const rawRow = splitTableRow(lines[i]);
          const padded = Array.from({ length: headers.length }, (_, idx) => rawRow[idx] ?? '');
          rows.push(padded);
          i++;
        }
        blocks.push({ type: 'table', headers, aligns, rows });
        continue;
      }
    }

    // List (ordered, unordered, or task list)
    if (LIST_ITEM_RE.test(line)) {
      const { block, nextIndex } = parseListBlock(lines, i, baseOffset, 0);
      blocks.push(block);
      i = nextIndex;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(
  text: string,
  onOpenUrl: (url: string) => void,
  keyPrefix = 'in',
  depth = 0,
): React.ReactNode[] {
  if (!text) return [];
  if (depth > 8) return [text];

  const out: React.ReactNode[] = [];
  let buf = '';
  let i = 0;
  let tokenIdx = 0;

  const flushBuf = () => {
    if (buf) {
      out.push(buf);
      buf = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Hard line break (`  \n` or `\\\n`) or soft newline
    if (ch === '\n') {
      flushBuf();
      out.push(<br key={`${keyPrefix}-br-${tokenIdx++}`} />);
      i++;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '\n') {
      flushBuf();
      out.push(<br key={`${keyPrefix}-hbr-${tokenIdx++}`} />);
      i += 2;
      continue;
    }

    // Backslash escape for punctuation
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|<>]/.test(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code span (`...` or ``...``)
    if (ch === '`') {
      let tickCount = 0;
      while (i + tickCount < text.length && text[i + tickCount] === '`') tickCount++;
      const delim = '`'.repeat(tickCount);
      const closeIdx = text.indexOf(delim, i + tickCount);
      if (closeIdx !== -1) {
        flushBuf();
        let codeContent = text.slice(i + tickCount, closeIdx);
        if (codeContent.length >= 2 && codeContent.startsWith(' ') && codeContent.endsWith(' ')) {
          codeContent = codeContent.slice(1, -1);
        }
        out.push(
          <code key={`${keyPrefix}-c-${tokenIdx++}`} className="md-inline-code">
            {codeContent}
          </code>,
        );
        i = closeIdx + tickCount;
        continue;
      }
    }

    // Markdown link [label](url)
    if (ch === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const rawHref = text
            .slice(closeBracket + 2, closeParen)
            .trim()
            .replace(/^<(.+)>$/, '$1')
            .split(/\s+/)[0];
          if (isSafeExternalUrl(rawHref)) {
            flushBuf();
            const k = `${keyPrefix}-a-${tokenIdx++}`;
            out.push(
              <a
                key={k}
                href={rawHref}
                className="md-link"
                title={rawHref}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenUrl(rawHref);
                }}
              >
                {renderInline(label || rawHref, onOpenUrl, k, depth + 1)}
                <ExternalLink size={11} className="md-link-icon" aria-hidden="true" />
              </a>,
            );
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Angle-bracket autolink <https://...> or <mailto:...>
    if (ch === '<') {
      const closeAngle = text.indexOf('>', i + 1);
      if (closeAngle !== -1) {
        const candidate = text.slice(i + 1, closeAngle).trim();
        if (isSafeExternalUrl(candidate)) {
          flushBuf();
          out.push(
            <a
              key={`${keyPrefix}-auto-${tokenIdx++}`}
              href={candidate}
              className="md-link"
              title={candidate}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenUrl(candidate);
              }}
            >
              {candidate}
              <ExternalLink size={11} className="md-link-icon" aria-hidden="true" />
            </a>,
          );
          i = closeAngle + 1;
          continue;
        }
      }
    }

    // Bare URL autolink (http:// or https://)
    if (
      (text.startsWith('https://', i) || text.startsWith('http://', i)) &&
      (i === 0 || /[\s([{-]/.test(text[i - 1]))
    ) {
      const rest = text.slice(i);
      const urlMatch = /^https?:\/\/[^\s<>()]+/.exec(rest);
      if (urlMatch) {
        let rawUrl = urlMatch[0];
        while (/[.,;:!?]$/.test(rawUrl)) {
          rawUrl = rawUrl.slice(0, -1);
        }
        if (isSafeExternalUrl(rawUrl)) {
          flushBuf();
          out.push(
            <a
              key={`${keyPrefix}-bare-${tokenIdx++}`}
              href={rawUrl}
              className="md-link"
              title={rawUrl}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenUrl(rawUrl);
              }}
            >
              {rawUrl}
              <ExternalLink size={11} className="md-link-icon" aria-hidden="true" />
            </a>,
          );
          i += rawUrl.length;
          continue;
        }
      }
    }

    // Bold + Italic (***text*** or ___text___)
    if (text.startsWith('***', i) || text.startsWith('___', i)) {
      const marker = text.slice(i, i + 3);
      const closeIdx = text.indexOf(marker, i + 3);
      if (closeIdx > i + 3) {
        flushBuf();
        const k = `${keyPrefix}-bi-${tokenIdx++}`;
        out.push(
          <strong key={k}>
            <em>{renderInline(text.slice(i + 3, closeIdx), onOpenUrl, k, depth + 1)}</em>
          </strong>,
        );
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold (**text** or __text__)
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const marker = text.slice(i, i + 2);
      const closeIdx = text.indexOf(marker, i + 2);
      if (closeIdx > i + 2) {
        flushBuf();
        const k = `${keyPrefix}-b-${tokenIdx++}`;
        out.push(
          <strong key={k}>
            {renderInline(text.slice(i + 2, closeIdx), onOpenUrl, k, depth + 1)}
          </strong>,
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough (~~text~~)
    if (text.startsWith('~~', i)) {
      const closeIdx = text.indexOf('~~', i + 2);
      if (closeIdx > i + 2) {
        flushBuf();
        const k = `${keyPrefix}-s-${tokenIdx++}`;
        out.push(
          <del key={k}>{renderInline(text.slice(i + 2, closeIdx), onOpenUrl, k, depth + 1)}</del>,
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic (*text* or _text_)
    if (
      (ch === '*' && text[i + 1] !== ' ' && text[i + 1] !== '*') ||
      (ch === '_' &&
        text[i + 1] !== ' ' &&
        text[i + 1] !== '_' &&
        (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1])))
    ) {
      let closeIdx = i + 1;
      while (closeIdx < text.length) {
        if (
          text[closeIdx] === ch &&
          text[closeIdx - 1] !== '\\' &&
          text[closeIdx - 1] !== ' ' &&
          (ch === '*' || closeIdx + 1 >= text.length || !/[A-Za-z0-9]/.test(text[closeIdx + 1]))
        ) {
          break;
        }
        closeIdx++;
      }
      if (closeIdx < text.length && closeIdx > i + 1) {
        flushBuf();
        const k = `${keyPrefix}-em-${tokenIdx++}`;
        out.push(
          <em key={k}>{renderInline(text.slice(i + 1, closeIdx), onOpenUrl, k, depth + 1)}</em>,
        );
        i = closeIdx + 1;
        continue;
      }
    }

    buf += ch;
    i++;
  }

  flushBuf();
  return out;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      });
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className="md-code-copy"
          title="Copy code"
          onClick={handleCopy}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  onOpenUrl,
  onToggleTask,
}) => {
  const blocks = useMemo(() => {
    const normalised = (content ?? '').replace(/\r\n/g, '\n');
    return parseBlocks(normalised.split('\n'), 0, 0);
  }, [content]);

  const renderList = (list: ListBlockNode, key: string): React.ReactNode => {
    const hasTasks = list.items.some((it) => it.task !== undefined);
    const itemsEl = list.items.map((item, idx) => {
      const itemKey = `${key}-li-${idx}`;
      const isTask = item.task !== undefined;
      return (
        <li key={itemKey} className={isTask ? 'md-task-item' : undefined}>
          {isTask ? (
            <label
              className={`md-task-label ${item.task ? 'checked' : ''}`}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                className="md-task-checkbox"
                checked={Boolean(item.task)}
                disabled={!onToggleTask}
                onChange={(e) => {
                  e.stopPropagation();
                  onToggleTask?.(item.lineIndex, e.target.checked);
                }}
              />
              <span>{renderInline(item.text, onOpenUrl, itemKey)}</span>
            </label>
          ) : (
            renderInline(item.text, onOpenUrl, itemKey)
          )}
          {item.children.map((sub, sIdx) => renderList(sub, `${itemKey}-sub-${sIdx}`))}
        </li>
      );
    });

    if (list.ordered) {
      return (
        <ol key={key} start={list.start !== 1 ? list.start : undefined} className="md-list">
          {itemsEl}
        </ol>
      );
    }
    return (
      <ul key={key} className={`md-list ${hasTasks ? 'md-task-list' : ''}`}>
        {itemsEl}
      </ul>
    );
  };

  const renderBlocks = (list: BlockNode[], prefix: string): React.ReactNode =>
    list.map((block, idx) => {
      const key = `${prefix}-${idx}`;
      switch (block.type) {
        case 'heading': {
          const inner = renderInline(block.text, onOpenUrl, key);
          if (block.level === 1) return <h1 key={key} className="md-h1">{inner}</h1>;
          if (block.level === 2) return <h2 key={key} className="md-h2">{inner}</h2>;
          if (block.level === 3) return <h3 key={key} className="md-h3">{inner}</h3>;
          return <h4 key={key} className="md-h4">{inner}</h4>;
        }
        case 'paragraph':
          return (
            <p key={key} className="md-p">
              {renderInline(block.text, onOpenUrl, key)}
            </p>
          );
        case 'code':
          return <CodeBlock key={key} lang={block.lang} code={block.code} />;
        case 'blockquote':
          return (
            <blockquote key={key} className="md-quote">
              {renderBlocks(block.blocks, `${key}-q`)}
            </blockquote>
          );
        case 'hr':
          return <hr key={key} className="md-hr" />;
        case 'list':
          return renderList(block, key);
        case 'table':
          return (
            <div key={key} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {block.headers.map((h, ci) => (
                      <th key={ci} style={{ textAlign: block.aligns[ci] ?? 'left' }}>
                        {renderInline(h, onOpenUrl, `${key}-th-${ci}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (
                        <td key={ci} style={{ textAlign: block.aligns[ci] ?? 'left' }}>
                          {renderInline(cell, onOpenUrl, `${key}-td-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        default:
          return null;
      }
    });

  return <div className="md-content">{renderBlocks(blocks, 'b')}</div>;
};
