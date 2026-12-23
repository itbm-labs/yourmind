import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Command,
  Copy,
  CopyPlus,
  CornerDownRight,
  FileText,
  Focus,
  FoldVertical,
  Link2,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Scissors,
  Trash2,
  UnfoldVertical,
  Unlink,
} from 'lucide-react';
import type { NodeLinkRole } from '../state/layoutEngine';
import { relationshipArrow } from '../state/treeOps';
import type { RelationshipDirection } from '../types/mindmap';

export interface NodeContextMenuState {
  kind: 'node';
  x: number;
  y: number;
  instanceId: string;
  isRootBoundary: boolean;
  isMapRoot: boolean;
  hasChildren: boolean;
  isCollapsed: boolean;
  isFocused: boolean;
  hasDetails: boolean;
  linkRole: NodeLinkRole;
  linkCount: number;
}

export interface RelationshipContextMenuState {
  kind: 'relationship';
  x: number;
  y: number;
  relId: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  hasLabel: boolean;
  direction: RelationshipDirection;
  hasCurveOffset: boolean;
}

export interface CanvasContextMenuState {
  kind: 'canvas';
  x: number;
  y: number;
}

export type ContextMenuState =
  | NodeContextMenuState
  | RelationshipContextMenuState
  | CanvasContextMenuState;

interface MenuItemDef {
  id: string;
  label: string;
  shortcut?: string;
  icon: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  run: () => void;
}

type MenuRow = MenuItemDef | { sep: true; id: string };

interface ContextMenuProps {
  menu: ContextMenuState;
  containerWidth?: number;
  containerHeight?: number;
  canPaste: boolean;
  canPasteLinked: boolean;
  pasteLinkedHint?: string;
  copiedLabel?: string;
  onClose: () => void;
  onNewChild: (instanceId: string) => void;
  onNewSibling: (instanceId: string) => void;
  onRename: (instanceId: string) => void;
  onOpenDetails: (instanceId: string) => void;
  onConnectNode: (instanceId: string) => void;
  onCopy: (instanceId: string) => void;
  onCut: (instanceId: string) => void;
  onPaste: (targetInstanceId: string) => void;
  onPasteLinked: (targetInstanceId: string) => void;
  onDuplicate: (instanceId: string) => void;
  onToggleCollapse: (instanceId: string) => void;
  onFocusBranch: (instanceId: string) => void;
  onJumpToLinkedPeer: (instanceId: string) => void;
  onUnlinkNode: (instanceId: string) => void;
  onDelete: (instanceId: string) => void;
  // Relationship actions
  onEditRelationshipLabel: (relId: string) => void;
  onReverseRelationship: (relId: string) => void;
  onSetRelationshipDirection: (relId: string, dir: RelationshipDirection) => void;
  onResetRelationshipCurve: (relId: string) => void;
  onJumpToNode: (nodeId: string) => void;
  onDeleteRelationship: (relId: string) => void;
  // Canvas-level actions
  onFitToScreen: () => void;
  onResetZoom: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onOpenPalette?: () => void;
}

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MODIFIER_KEYS = ['Alt', 'Control', 'Meta', 'Shift'];

export const ContextMenu: React.FC<ContextMenuProps> = ({
  menu,
  containerWidth,
  containerHeight,
  canPaste,
  canPasteLinked,
  pasteLinkedHint,
  copiedLabel,
  onClose,
  onNewChild,
  onNewSibling,
  onRename,
  onOpenDetails,
  onConnectNode,
  onCopy,
  onCut,
  onPaste,
  onPasteLinked,
  onDuplicate,
  onToggleCollapse,
  onFocusBranch,
  onJumpToLinkedPeer,
  onUnlinkNode,
  onDelete,
  onEditRelationshipLabel,
  onReverseRelationship,
  onSetRelationshipDirection,
  onResetRelationshipCurve,
  onJumpToNode,
  onDeleteRelationship,
  onFitToScreen,
  onResetZoom,
  onExpandAll,
  onCollapseAll,
  onOpenPalette,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: menu.x, top: menu.y });
  const [activeIdx, setActiveIdx] = useState<number>(-1);

  const mod = IS_MAC ? '⌘' : 'Ctrl+';
  const shift = IS_MAC ? '⇧' : 'Shift+';
  const delKey = IS_MAC ? '⌫' : 'Del';
  const enterKey = IS_MAC ? '⏎' : 'Enter';

  const rows: MenuRow[] =
    menu.kind === 'node'
      ? [
          {
            id: 'new-child',
            label: 'New child',
            shortcut: 'Tab',
            icon: <Plus size={14} />,
            run: () => onNewChild(menu.instanceId),
          },
          {
            id: 'new-sibling',
            label: 'New sibling',
            shortcut: 'Return',
            icon: <CornerDownRight size={14} />,
            disabled: menu.isRootBoundary,
            run: () => onNewSibling(menu.instanceId),
          },
          {
            id: 'rename',
            label: 'Rename',
            shortcut: 'F2',
            icon: <Pencil size={14} />,
            run: () => onRename(menu.instanceId),
          },
          {
            id: 'details',
            label: menu.hasDetails ? 'Edit details…' : 'Add details (notes, links, files)…',
            shortcut: `${mod}${enterKey}`,
            icon: <FileText size={14} />,
            run: () => onOpenDetails(menu.instanceId),
          },
          {
            id: 'connect-node',
            label: 'Connect to node…',
            shortcut: `${mod}${shift}L`,
            icon: <ArrowUpRight size={14} />,
            run: () => onConnectNode(menu.instanceId),
          },
          { sep: true, id: 'sep-clip' },
          {
            id: 'copy',
            label: 'Copy',
            shortcut: `${mod}C`,
            icon: <Copy size={14} />,
            run: () => onCopy(menu.instanceId),
          },
          {
            id: 'cut',
            label: 'Cut',
            shortcut: `${mod}X`,
            icon: <Scissors size={14} />,
            disabled: menu.isRootBoundary,
            run: () => onCut(menu.instanceId),
          },
          {
            id: 'paste',
            label: copiedLabel ? `Paste “${copiedLabel}”` : 'Paste',
            shortcut: `${mod}V`,
            icon: <ClipboardPaste size={14} />,
            disabled: !canPaste,
            run: () => onPaste(menu.instanceId),
          },
          {
            id: 'paste-linked',
            label: copiedLabel ? `Paste linked “${copiedLabel}”` : 'Paste as linked',
            shortcut: `${mod}${shift}V`,
            icon: <Link2 size={14} />,
            disabled: !canPasteLinked,
            title: !canPasteLinked ? pasteLinkedHint : 'Insert a live symlink copy that stays in sync',
            run: () => onPasteLinked(menu.instanceId),
          },
          {
            id: 'duplicate',
            label: 'Duplicate',
            shortcut: `${mod}D`,
            icon: <CopyPlus size={14} />,
            disabled: menu.isRootBoundary,
            run: () => onDuplicate(menu.instanceId),
          },
          ...(menu.linkRole === 'alias' || menu.linkRole === 'source'
            ? [
                { sep: true as const, id: 'sep-link' },
                {
                  id: 'jump-link',
                  label: 'Jump to linked copy',
                  icon: <ArrowLeftRight size={14} />,
                  run: () => onJumpToLinkedPeer(menu.instanceId),
                },
                ...(menu.linkRole === 'alias'
                  ? [
                      {
                        id: 'unlink',
                        label: 'Unlink (make independent)',
                        icon: <Unlink size={14} />,
                        run: () => onUnlinkNode(menu.instanceId),
                      },
                    ]
                  : []),
              ]
            : []),
          { sep: true, id: 'sep-branch' },
          {
            id: 'toggle-collapse',
            label: menu.isCollapsed ? 'Expand branch' : 'Collapse branch',
            shortcut: 'Space',
            icon: menu.isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />,
            disabled: !menu.hasChildren,
            run: () => onToggleCollapse(menu.instanceId),
          },
          {
            id: 'focus-branch',
            label: menu.isFocused ? 'Exit focus mode' : 'Focus branch',
            shortcut: `${mod}.`,
            icon: <Focus size={14} />,
            disabled: menu.isMapRoot && !menu.isFocused,
            run: () => onFocusBranch(menu.instanceId),
          },
          { sep: true, id: 'sep-danger' },
          {
            id: 'delete',
            label: menu.linkRole === 'alias' ? 'Remove link' : 'Delete',
            shortcut: delKey,
            icon: <Trash2 size={14} />,
            danger: true,
            disabled: menu.isRootBoundary,
            run: () => onDelete(menu.instanceId),
          },
        ]
      : menu.kind === 'relationship'
        ? [
            {
              id: 'rel-edit-label',
              label: menu.hasLabel ? 'Edit label' : 'Add label',
              shortcut: 'F2',
              icon: <Pencil size={14} />,
              run: () => onEditRelationshipLabel(menu.relId),
            },
            {
              id: 'rel-reverse',
              label: 'Reverse direction',
              icon: <ArrowLeftRight size={14} />,
              run: () => onReverseRelationship(menu.relId),
            },
            { sep: true, id: 'sep-rel-dir' },
            {
              id: 'rel-dir-forward',
              label: 'Single arrow (→)',
              icon: <ArrowRight size={14} />,
              disabled: menu.direction === 'forward',
              run: () => onSetRelationshipDirection(menu.relId, 'forward'),
            },
            {
              id: 'rel-dir-both',
              label: 'Bidirectional (↔)',
              icon: <ArrowLeftRight size={14} />,
              disabled: menu.direction === 'both',
              run: () => onSetRelationshipDirection(menu.relId, 'both'),
            },
            {
              id: 'rel-dir-none',
              label: 'No arrowhead (—)',
              icon: <Minus size={14} />,
              disabled: menu.direction === 'none',
              run: () => onSetRelationshipDirection(menu.relId, 'none'),
            },
            ...(menu.hasCurveOffset
              ? [
                  {
                    id: 'rel-reset-curve',
                    label: 'Reset curve',
                    icon: <RotateCcw size={14} />,
                    run: () => onResetRelationshipCurve(menu.relId),
                  },
                ]
              : []),
            { sep: true, id: 'sep-rel-jump' },
            {
              id: 'rel-jump-from',
              label: `Jump to “${menu.fromLabel}”`,
              icon: <ArrowUpRight size={14} />,
              run: () => onJumpToNode(menu.fromId),
            },
            {
              id: 'rel-jump-to',
              label: `Jump to “${menu.toLabel}”`,
              icon: <ArrowUpRight size={14} />,
              run: () => onJumpToNode(menu.toId),
            },
            { sep: true, id: 'sep-rel-danger' },
            {
              id: 'rel-delete',
              label: 'Delete connection',
              shortcut: delKey,
              icon: <Trash2 size={14} />,
              danger: true,
              run: () => onDeleteRelationship(menu.relId),
            },
          ]
        : [
            {
              id: 'fit-screen',
              label: 'Fit map to screen',
              shortcut: `${mod}0`,
              icon: <Maximize2 size={14} />,
              run: onFitToScreen,
            },
            {
              id: 'reset-zoom',
              label: 'Reset zoom (100%)',
              shortcut: `${mod}1`,
              icon: <RotateCcw size={14} />,
              run: onResetZoom,
            },
            { sep: true, id: 'sep-all' },
            {
              id: 'expand-all',
              label: 'Expand all branches',
              icon: <UnfoldVertical size={14} />,
              run: onExpandAll,
            },
            {
              id: 'collapse-all',
              label: 'Collapse all branches',
              icon: <FoldVertical size={14} />,
              run: onCollapseAll,
            },
            ...(onOpenPalette
              ? [
                  { sep: true as const, id: 'sep-cmd' },
                  {
                    id: 'open-palette',
                    label: 'Command palette…',
                    shortcut: `${mod}K`,
                    icon: <Command size={14} />,
                    run: onOpenPalette,
                  },
                ]
              : []),
          ];

  const actionableItems = rows.filter((r): r is MenuItemDef => !('sep' in r) && !r.disabled);

  // Clamp position inside the active container (or viewport) once rendered.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const boundW = containerWidth ?? window.innerWidth;
    const boundH = containerHeight ?? window.innerHeight;
    const maxLeft = Math.max(pad, boundW - rect.width - pad);
    const maxTop = Math.max(pad, boundH - rect.height - pad);
    setPos({
      left: Math.min(Math.max(pad, menu.x), maxLeft),
      top: Math.min(Math.max(pad, menu.y), maxTop),
    });
  }, [menu.x, menu.y, menu.kind, containerWidth, containerHeight]);

  // Dismiss on outside click, wheel, blur, or keyboard navigation.
  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleWheel = () => onClose();
    const handleBlur = () => onClose();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) =>
          actionableItems.length === 0 ? -1 : (prev + 1) % actionableItems.length,
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) =>
          actionableItems.length === 0
            ? -1
            : prev <= 0
              ? actionableItems.length - 1
              : prev - 1,
        );
      } else if (e.key === 'Enter' && activeIdx >= 0 && activeIdx < actionableItems.length) {
        e.preventDefault();
        e.stopPropagation();
        const item = actionableItems[activeIdx];
        onClose();
        item.run();
      } else if (!MODIFIER_KEYS.includes(e.key)) {
        // Let the app handle the key, because the menu lists shortcuts for the same node.
        onClose();
      }
    };

    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('wheel', handleWheel, { passive: true });
    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose, actionableItems, activeIdx]);

  const activeItemId =
    activeIdx >= 0 && activeIdx < actionableItems.length ? actionableItems[activeIdx].id : null;

  return (
    <div
      ref={menuRef}
      id="node-context-menu"
      className="context-menu floating-chrome"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.kind === 'node' && menu.linkRole !== 'none' && (
        <div className="context-menu-header">
          <Link2 size={12} />
          <span>
            {menu.linkRole === 'alias'
              ? `Linked copy · ${menu.linkCount} synced`
              : menu.linkRole === 'source'
                ? `Linked source · ${menu.linkCount} synced`
                : 'Synced inside linked branch'}
          </span>
        </div>
      )}

      {menu.kind === 'relationship' && (
        <div className="context-menu-header">
          <ArrowUpRight size={12} />
          <span>
            {menu.fromLabel} {relationshipArrow(menu.direction)} {menu.toLabel}
          </span>
        </div>
      )}

      {rows.map((row) => {
        if ('sep' in row) {
          return <div key={row.id} className="dropdown-sep" role="separator" />;
        }
        const isHighlighted = activeItemId === row.id;
        return (
          <button
            key={row.id}
            type="button"
            role="menuitem"
            data-menu-action={row.id}
            disabled={row.disabled}
            title={row.title}
            className={[
              'context-menu-item',
              row.danger ? 'danger' : '',
              isHighlighted ? 'highlighted' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onMouseEnter={() => {
              if (!row.disabled) {
                const idx = actionableItems.findIndex((a) => a.id === row.id);
                setActiveIdx(idx);
              }
            }}
            onClick={() => {
              if (row.disabled) return;
              onClose();
              row.run();
            }}
          >
            <span className="context-menu-item-left">
              {row.icon}
              <span className="context-menu-label">{row.label}</span>
            </span>
            {row.shortcut && <span className="context-menu-shortcut">{row.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
};
