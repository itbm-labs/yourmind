import type { LayoutType } from '../types/mindmap';

export const LAYOUT_OPTIONS: Array<{ id: LayoutType; label: string; shortLabel: string }> = [
  { id: 'mindmap', label: 'Mind map (both sides)', shortLabel: 'Mind map' },
  { id: 'right-tree', label: 'Right tree', shortLabel: 'Right tree' },
  { id: 'left-tree', label: 'Left tree', shortLabel: 'Left tree' },
  { id: 'org-down', label: 'Org chart (down)', shortLabel: 'Org chart' },
  { id: 'org-up', label: 'Org chart (up)', shortLabel: 'Org up' },
  { id: 'radial', label: 'Radial', shortLabel: 'Radial' },
];
