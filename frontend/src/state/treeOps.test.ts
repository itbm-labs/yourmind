import { describe, expect, it } from 'vitest';
import type { MindNode, NodeRelationship } from '../types/mindmap';
import {
  addChildNode,
  deleteNode,
  findNode,
  nodeToMarkdownText,
  parseClipboardTextToNodes,
  pasteLinkedNodeAsChild,
  pasteSubtreeAsChild,
  reverseRelationship,
  toggleMarkdownTaskLine,
  unlinkNode,
  updateNode,
} from './treeOps';

const node = (id: string, children: MindNode[] = [], extra: Partial<MindNode> = {}): MindNode => ({
  id,
  text: id,
  children,
  ...extra,
});

/** Reduces a tree to its text, so that tests can ignore generated IDs. */
const shape = (n: MindNode): unknown => [n.text, (n.children ?? []).map(shape)];

describe('clipboard text', () => {
  it('keeps the hierarchy of a copied branch', () => {
    const branch = node('Plan', [node('Design', [node('Sketch')]), node('Build')]);
    const pasted = parseClipboardTextToNodes(nodeToMarkdownText(branch));
    expect(pasted.map(shape)).toEqual([shape(branch)]);
  });

  it('keeps lines at one level as separate nodes', () => {
    expect(parseClipboardTextToNodes('- a\n- b').map(shape)).toEqual([
      ['a', []],
      ['b', []],
    ]);
    expect(parseClipboardTextToNodes('a\r\nb').map((n) => n.text)).toEqual(['a', 'b']);
  });

  it('nests tab-indented lines', () => {
    expect(parseClipboardTextToNodes('a\n\tb\n\t\tc\nd').map(shape)).toEqual([
      ['a', [['b', [['c', []]]]]],
      ['d', []],
    ]);
  });
});

describe('reverseRelationship', () => {
  const rel = (direction: NodeRelationship['direction'], curveOffset?: number) =>
    ({ id: 'r', fromId: 'a', toId: 'b', direction, curveOffset }) as NodeRelationship;

  it.each(['forward', 'backward', 'both', 'none'] as const)(
    'swaps the ends of a %s link and keeps its direction value',
    (direction) => {
      expect(reverseRelationship([rel(direction)], 'r')?.[0]).toMatchObject({
        fromId: 'b',
        toId: 'a',
        direction,
      });
    },
  );

  it('restores the original link when used twice', () => {
    const start = [rel('backward', 40)];
    expect(reverseRelationship(reverseRelationship(start, 'r'), 'r')).toEqual(start);
  });
});

describe('linked nodes', () => {
  const withAlias = () => {
    const root = node('root', [node('source', [node('kid')], { note: 'n' }), node('other')]);
    const res = pasteLinkedNodeAsChild(root, 'other', 'source');
    expect(res.added).toBe(true);
    return res;
  };

  it('updates the text of an alias with its source', () => {
    const { root, newNodeId } = withAlias();
    const next = updateNode(root, 'source', { text: 'renamed' });
    expect(findNode(next, newNodeId)?.text).toBe('renamed');
  });

  it('moves the content to an alias when the source is deleted', () => {
    const { root, newNodeId } = withAlias();
    const { root: next, promotedFromTo } = deleteNode(root, 'source');
    const promoted = findNode(next, newNodeId);
    expect(findNode(next, 'source')).toBeNull();
    expect(promoted?.linkTo).toBeUndefined();
    expect(promoted).toMatchObject({ note: 'n', children: [{ id: 'kid' }] });
    expect(promotedFromTo?.get('source')).toBe(newNodeId);
  });

  it('gives an unlinked alias its own copy', () => {
    const { root, newNodeId } = withAlias();
    const copy = findNode(unlinkNode(root, newNodeId), newNodeId);
    expect(copy?.linkTo).toBeUndefined();
    expect(copy?.note).toBe('n');
    expect(copy?.children?.[0].text).toBe('kid');
    expect(copy?.children?.[0].id).not.toBe('kid');
  });

  it('refuses a circular link', () => {
    const root = node('root', [node('source', [node('kid')])]);
    expect(pasteLinkedNodeAsChild(root, 'kid', 'source').added).toBe(false);
  });
});

describe('adding nodes', () => {
  it('expands the parent and leaves the original tree unchanged', () => {
    const root = node('root', [node('a', [node('b')], { collapsed: true })]);
    const before = structuredClone(root);
    const res = addChildNode(root, 'a', 'new');
    expect(findNode(res.root, 'a')).toMatchObject({ collapsed: false });
    expect(findNode(res.root, res.newNodeId)?.text).toBe('new');
    expect(root).toEqual(before);
  });

  it('gives a pasted branch fresh IDs', () => {
    const root = node('root', [node('a', [node('b')])]);
    const res = pasteSubtreeAsChild(root, 'root', node('a', [node('b')]));
    expect(res.newNodeId).not.toBe('a');
    expect(findNode(res.root, res.newNodeId)?.children?.[0].id).not.toBe('b');
  });
});

describe('toggleMarkdownTaskLine', () => {
  it.each([
    ['- [ ] a', '- [x] a'],
    ['1. [X] a', '1. [ ] a'],
    ['> - [ ] quoted', '> - [x] quoted'],
  ])('toggles %s', (before, after) => {
    expect(toggleMarkdownTaskLine(before, 0)).toBe(after);
  });

  it('ignores lines that are not tasks', () => {
    expect(toggleMarkdownTaskLine('text [ ]', 0)).toBe('text [ ]');
  });
});
