import { expect, it } from 'vitest';
import type { LayoutType, MindMap, MindNode } from '../types/mindmap';
import { normaliseMindMap } from './exportImport';
import { computeLayout } from './layoutEngine';
import { computeRoutedRelationships } from './relationshipLayout';

const leaf = (id: string, side: 'left' | 'right'): MindNode => ({ id, text: id, side, children: [] });

function routeLabel(map: MindMap, layout: LayoutType, curveOffset: number) {
  const result = computeLayout(map.root, { ...map.settings, layout }, false);
  const { items } = computeRoutedRelationships(
    [{ id: 'r', fromId: 'a', toId: 'b', direction: 'forward', curveOffset }],
    result,
    map.root,
    layout,
    'corridor',
  );
  return items[0];
}

// Dragging the handle adds the pointer movement along `normal` to `curveOffset`, so the line
// must move the same way as `normal` or it runs away from the pointer.
it.each([
  ['mindmap', 'left'],
  ['mindmap', 'right'],
  ['left-tree', 'left'],
  ['right-tree', 'right'],
  ['org-down', 'right'],
  ['org-up', 'right'],
] as Array<[LayoutType, 'left' | 'right']>)(
  'moves a corridor line along its normal in %s (%s)',
  (layout, side) => {
    const map = normaliseMindMap({
      title: 't',
      root: { id: 'root', text: 'root', children: [leaf('a', side), leaf('b', side)] },
    });
    const base = routeLabel(map, layout, 0);
    const moved = routeLabel(map, layout, 50);
    const travel =
      (moved.labelPos.x - base.labelPos.x) * base.normal.x +
      (moved.labelPos.y - base.labelPos.y) * base.normal.y;
    expect(travel).toBeGreaterThan(0);
  },
);
