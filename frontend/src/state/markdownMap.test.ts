import { describe, expect, it } from 'vitest';
import type { MindNode } from '../types/mindmap';
import { mapToMarkdown, parseMarkdownToMap } from './markdownMap';
import { normaliseMindMap } from './normaliseMap';

/** Reduces a tree to its content, so that tests can ignore generated IDs. */
const content = (n: MindNode): unknown => ({
  text: n.text,
  note: n.note,
  links: n.links?.map((l) => [l.title, l.url]),
  attachments: n.attachments?.map((a) => [a.name, a.path]),
  children: (n.children ?? []).map(content),
});

const texts = (n: MindNode): unknown => [n.text, (n.children ?? []).map(texts)];

const parse = (lines: string[]) => parseMarkdownToMap(lines.join('\n'), 'fallback');

describe('parseMarkdownToMap', () => {
  it('reads headings, bullets, and numbered lists', () => {
    const map = parse(['# T', '## Part', '- one', '  - two', '1. first', '   - detail', '2) second']);
    expect(texts(map.root)).toEqual([
      'T',
      [['Part', [['one', [['two', []]]], ['first', [['detail', []]]], ['second', []]]]],
    ]);
  });

  it('uses the fallback title and skips fenced code', () => {
    const map = parse(['```', '# not a title', '```', '- a']);
    expect(texts(map.root)).toEqual(['fallback', [['a', []]]]);
  });

  it('adds quotes to the node above as its note', () => {
    const map = parse(['# T', '> a', '>', '> ```', '> # b', '> ```', '- item', '  > c', '', '  > d']);
    expect(map.root.note).toBe('a\n\n```\n# b\n```');
    expect(map.root.children?.[0].note).toBe('c\n\nd');
  });

  it('keeps an unsafe link as text', () => {
    const [child] = parse(['- Link: [x](javascript:alert)']).root.children ?? [];
    expect(child).toMatchObject({ text: 'Link: [x](javascript:alert)' });
  });
});

describe('Markdown round trip', () => {
  const details = (n: number) => ({
    note: `# Note ${n}\n\n- [ ] task\n  indented`,
    links: [
      { id: 'l1', url: 'https://example.com/a_(b)', title: 'A [title]' },
      { id: 'l2', url: 'https://example.com' },
    ],
    attachments: [{ id: 'a1', name: 'my file.pdf', path: '.yourmind/attachments/x-my.pdf' }],
  });
  const source = normaliseMindMap({
    title: 'Root',
    root: {
      id: 'root',
      text: 'Root',
      ...details(0),
      children: [
        {
          id: 'a',
          text: 'A',
          ...details(1),
          children: [
            {
              id: 'b',
              text: 'B',
              ...details(2),
              children: [{ id: 'c', text: 'C', ...details(3), children: [{ id: 'd', text: 'D' }] }],
            },
          ],
        },
        { id: 'e', text: 'Twin' },
        { id: 'f', text: 'Twin' },
      ],
    },
    relationships: [
      { id: 'r1', fromId: 'a', toId: 'd', direction: 'backward', label: 'needs (all)' },
      { id: 'r2', fromId: 'root', toId: 'c', direction: 'none' },
    ],
  });

  it('keeps notes, links, attachments, and connections', () => {
    const map = parseMarkdownToMap(mapToMarkdown(source), 'x');
    expect(content(map.root)).toEqual(content(source.root));
    const names = new Map<string, string>();
    const walk = (n: MindNode) => (names.set(n.id, n.text), n.children?.forEach(walk));
    walk(map.root);
    expect(
      map.relationships?.map((r) => [names.get(r.fromId), names.get(r.toId), r.direction, r.label]),
    ).toEqual([
      ['A', 'D', 'backward', 'needs (all)'],
      ['Root', 'C', 'none', undefined],
    ]);
  });

  it('keeps a connection as text when its name matches two nodes', () => {
    const relationships = [{ id: 'r', fromId: 'a', toId: 'e', direction: 'forward' as const }];
    const map = parseMarkdownToMap(mapToMarkdown({ ...source, relationships }), 'x');
    expect(map.relationships).toBeUndefined();
    expect(texts(map.root.children!.at(-1)!)).toEqual([
      'Connections',
      [['**A** → **Twin**', []]],
    ]);
  });
});
