import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl, normaliseMindMap, parseJsonToMap, parseMarkdownToMap } from './exportImport';

describe('normaliseMindMap', () => {
  it('replaces unsupported settings and duplicate IDs', () => {
    const map = normaliseMindMap({
      title: 'T',
      settings: { layout: 'spiral', theme: 42 },
      root: { id: 'x', text: 'root', children: [{ id: 'x', text: 'a' }, { id: 'x', text: 'b' }] },
    });
    const ids = [map.root.id, ...(map.root.children ?? []).map((c) => c.id)];
    expect(new Set(ids).size).toBe(3);
    expect(map.settings.layout).toBe('mindmap');
    expect(typeof map.settings.theme).toBe('string');
  });

  it('drops connections to missing nodes', () => {
    const map = normaliseMindMap({
      title: 'T',
      root: { id: 'root', text: 'root', children: [{ id: 'a', text: 'a' }] },
      relationships: [
        { id: 'ok', fromId: 'root', toId: 'a' },
        { id: 'bad', fromId: 'a', toId: 'gone' },
      ],
    });
    expect(map.relationships?.map((r) => r.id)).toEqual(['ok']);
  });
});

it('reads headings and bullets from Markdown', () => {
  const map = parseMarkdownToMap('# Title\n\n## Part\n\n- one\n  - two\n', 'fallback');
  expect(map.root).toMatchObject({
    text: 'Title',
    children: [{ text: 'Part', children: [{ text: 'one', children: [{ text: 'two' }] }] }],
  });
});

it('rejects text that is not JSON', () => {
  expect(() => parseJsonToMap('not json', 'x')).toThrow();
});

it.each([
  ['https://example.com', true],
  ['mailto:a@example.com', true],
  ['javascript:alert(1)', false],
  ['file:///etc/passwd', false],
])('checks the link %s', (url, safe) => {
  expect(isSafeExternalUrl(url)).toBe(safe);
});
