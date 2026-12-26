import { describe, expect, it } from 'vitest';
import type { MindNode } from '../types/mindmap';
import { composeIndentedInstanceId, isInstanceBelow } from './mapHelpers';

const node = (id: string, children: MindNode[] = [], extra: Partial<MindNode> = {}): MindNode => ({
  id,
  text: id,
  children,
  ...extra,
});

const branch = node('b', [node('kid'), node('alias', [], { linkTo: 'source' })]);

describe('isInstanceBelow', () => {
  it.each([
    ['kid', true],
    ['alias', true],
    // Inside a linked copy that is below the node.
    ['alias::x', true],
    // Inside another linked copy of the node itself.
    ['other::b::kid', true],
    ['b', false],
    ['other::b', false],
    ['elsewhere', false],
    ['elsewhere::x', false],
  ])('%s: %s', (instanceId, expected) => {
    expect(isInstanceBelow(branch, instanceId)).toBe(expected);
  });
});

describe('composeIndentedInstanceId', () => {
  const root = node('root', [
    node('t', [node('c0'), node('c1', [], { linkTo: 'other' }), node('c2')]),
    node('other'),
    node('copy', [], { linkTo: 't' }),
  ]);

  it('goes through the linked sibling, and not through its original', () => {
    expect(composeIndentedInstanceId(root, 'copy::c2')).toBe('copy::c1::c2');
  });

  it('returns null for a first child', () => {
    expect(composeIndentedInstanceId(root, 'copy::c0')).toBeNull();
  });
});
