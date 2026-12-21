import type React from 'react';
import type { LayoutType } from '../types/mindmap';

export const LayoutIconSvg: React.FC<{ layout: LayoutType; size?: number }> = ({
  layout,
  size = 16,
}) => {
  switch (layout) {
    case 'right-tree':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4 10h4M8 10V5.5h8M8 10h8M8 10v4.5h8" />
        </svg>
      );
    case 'left-tree':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M16 10h-4M12 10V5.5H4M12 10H4M12 10v4.5H4" />
        </svg>
      );
    case 'org-down':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M10 4v4M10 8H4.5v7M10 8v7M10 8h5.5v7" />
        </svg>
      );
    case 'org-up':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M10 16v-4M10 12H4.5V5M10 12V5M10 12h5.5V5" />
        </svg>
      );
    case 'radial':
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <circle cx="10" cy="10" r="2" fill="currentColor" />
          <path d="M10 8V3.5M11.8 11l4 2.8M8.2 11l-4 2.8" />
        </svg>
      );
    case 'mindmap':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M7.5 10h5M12.5 10c1.5 0 1.8-4 4-4M12.5 10c1.5 0 1.8 4 4 4M7.5 10c-1.5 0-1.8-4-4-4M7.5 10c-1.5 0-1.8 4-4 4" />
        </svg>
      );
  }
};
