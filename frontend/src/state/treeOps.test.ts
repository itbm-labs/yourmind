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
  pruneRelationships,
  restoreRelationships,
  reverseRelationship,
  snapshotLinkedSources,
  snapshotSubtreeForCopy,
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

describe('cut and paste', () => {
  const root = node('root', [node('a', [node('b')]), node('c')]);
  const rels: NodeRelationship[] = [
    { id: 'inside', fromId: 'a', toId: 'b' },
    { id: 'outside', fromId: 'c', toId: 'b', label: 'x' },
  ];
  const branch = snapshotSubtreeForCopy(root, 'a')!;
  const cutRoot = deleteNode(root, 'a').root;

  it('restores every connection when the branch keeps its IDs', () => {
    expect(pruneRelationships(rels, cutRoot)).toBeUndefined();
    const res = pasteSubtreeAsChild(cutRoot, 'c', branch, { preserveIds: true });
    expect(restoreRelationships(undefined, rels, res.root, res.idMap)).toEqual(rels);
    expect(restoreRelationships(rels, rels, res.root, res.idMap)).toBe(rels);
  });

  it('restores only the connections inside the branch for another copy', () => {
    const { root: next, idMap } = pasteSubtreeAsChild(root, 'c', branch, { preserveIds: true });
    const restored = restoreRelationships(rels, rels, next, idMap)!.slice(rels.length);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ fromId: idMap.get('a'), toId: idMap.get('b') });
    expect(restored[0].id).not.toBe('inside');
  });
});

describe('pasting links into another map', () => {
  const link = (id: string, linkTo: string) => node(id, [], { text: linkTo, linkTo });
  const other = node('root');
  const paste = (source: MindNode, id: string, target = other) => {
    const branch = snapshotSubtreeForCopy(source, id)!;
    const linkedSources = snapshotLinkedSources(source, branch);
    const res = pasteSubtreeAsChild(target, 'root', branch, { linkedSources, sameMap: false });
    return findNode(res.root, res.newNodeId)!;
  };
  const ids = (n: MindNode): string[] => [n.id, ...(n.children ?? []).flatMap(ids)];

  it('takes the linked content along and links the second copy to the first', () => {
    const source = node('root', [
      node('s', [node('kid')], { note: 'n' }),
      node('a', [link('l1', 's'), link('l2', 's')]),
    ]);
    const [first, second] = paste(source, 'a').children!;
    expect(first.linkTo).toBeUndefined();
    expect(first).toMatchObject({ note: 'n', children: [{ text: 'kid' }] });
    expect(second.linkTo).toBe(first.id);
  });

  it('follows links inside the linked content, with unique IDs', () => {
    const source = node('root', [
      node('s', [node('t', [node('kid')]), link('l3', 'u')]),
      node('u', [node('leaf')]),
      node('a', [link('l1', 't'), link('l2', 's')]),
    ]);
    const pasted = paste(source, 'a');
    expect(shape(pasted)).toEqual([
      'a',
      [
        ['t', [['kid', []]]],
        ['s', [['t', [['kid', []]]], ['u', [['leaf', []]]]]],
      ],
    ]);
    expect(new Set(ids(pasted)).size).toBe(ids(pasted).length);
  });

  it('does not link to an unrelated node that has the same ID', () => {
    const source = node('root', [node('s', [node('kid')]), node('a', [link('l', 's')])]);
    // A duplicate of the map keeps the node IDs, and its content can then change.
    const copy = node('root', [node('s', [node('new kid')], { text: 'edited' }), node('a')]);
    const [pasted] = paste(source, 'a', copy).children!;
    expect(pasted.linkTo).toBeUndefined();
    expect(shape(pasted)).toEqual(['s', [['kid', []]]]);
    // Pasting under the node with the same ID must not remove the content as a circular link.
    const branch = snapshotSubtreeForCopy(source, 'a')!;
    const res = pasteSubtreeAsChild(copy, 's', branch, {
      linkedSources: snapshotLinkedSources(source, branch),
      sameMap: false,
    });
    expect(shape(findNode(res.root, res.newNodeId)!)).toEqual(['a', [['s', [['kid', []]]]]]);
  });

  it('keeps a link whose source is in the map', () => {
    const source = node('root', [node('s', [node('kid')]), node('a', [link('l', 's')])]);
    const branch = snapshotSubtreeForCopy(source, 'a')!;
    const res = pasteSubtreeAsChild(source, 'root', branch, {
      linkedSources: snapshotLinkedSources(source, branch),
    });
    expect(findNode(res.root, res.newNodeId)?.children?.[0].linkTo).toBe('s');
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
