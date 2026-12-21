import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  ArrowUpRight,
  Blocks,
  Download,
  FilePlus,
  FileText,
  Focus,
  FoldVertical,
  FolderOpen,
  GitBranch,
  HelpCircle,
  ListTree,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  UnfoldVertical,
} from 'lucide-react';
import type { LayoutType, RelationshipStyle, ThemeId, TreeEntry } from '../types/mindmap';
import { RELATIONSHIP_STYLE_OPTIONS } from '../state/relationshipLayout';
import { COLOR_THEMES } from '../state/themes';
import { LAYOUT_OPTIONS } from '../state/layoutOptions';
import { LayoutIconSvg } from './LayoutIconSvg';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  meta?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  tree: TreeEntry[];
  hasActiveVault: boolean;
  hasOpenMap: boolean;
  onClose: () => void;
  onOpenMap: (path: string) => void;
  onNewMap: () => void;
  onChangeLayout: (layout: LayoutType) => void;
  onChangeRelationshipStyle: (style: RelationshipStyle) => void;
  onStartConnect: () => void;
  onChangeTheme: (theme: ThemeId) => void;
  onCycleColorMode: () => void;
  onFitToScreen: () => void;
  onToggleFocus: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onToggleOutline: () => void;
  onToggleSidebar: () => void;
  onToggleDetails: () => void;
  onToggleInspector: () => void;
  onOpenExport: () => void;
  onOpenVaultModal: () => void;
  onOpenShortcuts: () => void;
  onOpenUpdates: () => void;
  onOpenObsidian?: () => void;
}

function flattenMaps(entries: TreeEntry[]): TreeEntry[] {
  const out: TreeEntry[] = [];
  for (const e of entries) {
    if (e.isDir) {
      out.push(...flattenMaps(e.children ?? []));
    } else {
      out.push(e);
    }
  }
  return out;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  tree,
  hasActiveVault,
  hasOpenMap,
  onClose,
  onOpenMap,
  onNewMap,
  onChangeLayout,
  onChangeRelationshipStyle,
  onStartConnect,
  onChangeTheme,
  onCycleColorMode,
  onFitToScreen,
  onToggleFocus,
  onExpandAll,
  onCollapseAll,
  onToggleOutline,
  onToggleSidebar,
  onToggleDetails,
  onToggleInspector,
  onOpenExport,
  onOpenVaultModal,
  onOpenShortcuts,
  onOpenUpdates,
  onOpenObsidian,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allActions = useMemo<PaletteAction[]>(() => {
    const actions: PaletteAction[] = [];

    // Maps in current vault
    for (const m of flattenMaps(tree)) {
      const folder = m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/')) : 'Vault root';
      actions.push({
        id: `map:${m.path}`,
        group: 'Maps in vault',
        label: m.name,
        meta: folder,
        icon: <GitBranch size={14} />,
        run: () => onOpenMap(m.path),
      });
    }

    // Core commands
    if (hasActiveVault) {
      actions.push({
        id: 'cmd:new-map',
        group: 'Vault & files',
        label: 'New mind map in current folder',
        icon: <FilePlus size={14} />,
        run: onNewMap,
      });
    }
    actions.push({
      id: 'cmd:vaults',
      group: 'Vault & files',
      label: 'Switch or manage local vaults',
      icon: <FolderOpen size={14} />,
      run: onOpenVaultModal,
    });

    if (hasOpenMap) {
      actions.push(
        {
          id: 'cmd:connect-node',
          group: 'View & navigation',
          label: 'Connect selected node to another node…',
          shortcut: 'Ctrl+Shift+L',
          icon: <ArrowUpRight size={14} />,
          run: onStartConnect,
        },
        {
          id: 'cmd:details',
          group: 'View & navigation',
          label: 'Toggle node details (notes, links, attachments)',
          shortcut: 'Ctrl+Enter',
          icon: <FileText size={14} />,
          run: onToggleDetails,
        },
        {
          id: 'cmd:fit',
          group: 'View & navigation',
          label: 'Fit map to screen',
          shortcut: 'Ctrl+0',
          icon: <Maximize2 size={14} />,
          run: onFitToScreen,
        },
        {
          id: 'cmd:focus',
          group: 'View & navigation',
          label: 'Focus selected branch',
          shortcut: 'Ctrl+.',
          icon: <Focus size={14} />,
          run: onToggleFocus,
        },
        {
          id: 'cmd:expand-all',
          group: 'View & navigation',
          label: 'Expand all branches',
          icon: <UnfoldVertical size={14} />,
          run: onExpandAll,
        },
        {
          id: 'cmd:collapse-all',
          group: 'View & navigation',
          label: 'Collapse all branches',
          icon: <FoldVertical size={14} />,
          run: onCollapseAll,
        },
        {
          id: 'cmd:outline',
          group: 'View & navigation',
          label: 'Toggle outline view',
          shortcut: 'Ctrl+Shift+O',
          icon: <ListTree size={14} />,
          run: onToggleOutline,
        },
        {
          id: 'cmd:sidebar',
          group: 'View & navigation',
          label: 'Toggle vault sidebar',
          shortcut: 'Ctrl+B',
          icon: <PanelLeft size={14} />,
          run: onToggleSidebar,
        },
        {
          id: 'cmd:inspector',
          group: 'View & navigation',
          label: 'Toggle inspector panel',
          shortcut: 'Ctrl+I',
          icon: <PanelRight size={14} />,
          run: onToggleInspector,
        },
        {
          id: 'cmd:export',
          group: 'Vault & files',
          label: 'Export map (PNG, SVG, Markdown, JSON)',
          shortcut: 'Ctrl+E',
          icon: <Download size={14} />,
          run: onOpenExport,
        },
      );

      for (const l of LAYOUT_OPTIONS) {
        actions.push({
          id: `layout:${l.id}`,
          group: 'Layouts',
          label: `Layout: ${l.label}`,
          icon: <LayoutIconSvg layout={l.id} size={14} />,
          run: () => onChangeLayout(l.id),
        });
      }

      for (const rs of RELATIONSHIP_STYLE_OPTIONS) {
        actions.push({
          id: `rel-style:${rs.id}`,
          group: 'Connection styles',
          label: `Connections: ${rs.label}`,
          icon: <ArrowUpRight size={14} />,
          run: () => onChangeRelationshipStyle(rs.id),
        });
      }

      for (const t of COLOR_THEMES) {
        actions.push({
          id: `theme:${t.id}`,
          group: 'Colour themes',
          label: `Colour theme: ${t.name}`,
          icon: (
            <span
              style={{
                width: 11,
                height: 11,
                borderRadius: '50%',
                background: t.light[0],
                display: 'inline-block',
              }}
            />
          ),
          run: () => onChangeTheme(t.id),
        });
      }
    }

    actions.push(
      {
        id: 'cmd:color-mode',
        group: 'Appearance',
        label: 'Cycle Light / Dark / System mode',
        icon: <Moon size={14} />,
        run: onCycleColorMode,
      },
      ...(onOpenObsidian
        ? [
            {
              id: 'cmd:obsidian',
              group: 'Integrations',
              label: 'Obsidian plugin integration…',
              meta: 'Install or upgrade .ymind plugin in Obsidian vaults',
              icon: <Blocks size={14} />,
              run: onOpenObsidian,
            },
          ]
        : []),
      {
        id: 'cmd:updates',
        group: 'Help',
        label: 'Check for updates…',
        icon: <ArrowUpCircle size={14} />,
        run: onOpenUpdates,
      },
      {
        id: 'cmd:shortcuts',
        group: 'Help',
        label: 'Show keyboard shortcuts',
        shortcut: '?',
        icon: <HelpCircle size={14} />,
        run: onOpenShortcuts,
      },
    );

    return actions;
  }, [
    tree,
    hasActiveVault,
    hasOpenMap,
    onOpenMap,
    onNewMap,
    onOpenVaultModal,
    onStartConnect,
    onToggleDetails,
    onFitToScreen,
    onToggleFocus,
    onExpandAll,
    onCollapseAll,
    onToggleOutline,
    onToggleSidebar,
    onToggleInspector,
    onOpenExport,
    onChangeLayout,
    onChangeRelationshipStyle,
    onChangeTheme,
    onCycleColorMode,
    onOpenObsidian,
    onOpenUpdates,
    onOpenShortcuts,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allActions;
    return allActions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.meta && a.meta.toLowerCase().includes(q)),
    );
  }, [allActions, query]);

  const clampedActiveIndex =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${clampedActiveIndex}"]`,
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [clampedActiveIndex, filtered.length]);

  const runSelected = (item?: PaletteAction) => {
    const target = item ?? filtered[clampedActiveIndex];
    if (!target) return;
    onClose();
    target.run();
  };

  // Group filtered items while maintaining flat keyboard indices
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ action: PaletteAction; flatIndex: number }>>();
    filtered.forEach((action, flatIndex) => {
      const list = map.get(action.group) ?? [];
      list.push({ action, flatIndex });
      map.set(action.group, list);
    });
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette-card" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input-row">
          <Search size={17} />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="Jump to a map, switch layout, or run a command..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => {
                  const base = filtered.length === 0 ? 0 : Math.min(i, filtered.length - 1);
                  return filtered.length === 0 ? 0 : Math.min(filtered.length - 1, base + 1);
                });
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => {
                  const base = filtered.length === 0 ? 0 : Math.min(i, filtered.length - 1);
                  return Math.max(0, base - 1);
                });
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runSelected();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        <div className="palette-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
              No matching maps or commands.
            </div>
          ) : (
            grouped.map(([groupName, entries]) => (
              <div key={groupName}>
                <div className="palette-group-title">{groupName}</div>
                {entries.map(({ action, flatIndex }) => (
                  <button
                    key={action.id}
                    type="button"
                    data-palette-index={flatIndex}
                    className={`palette-item ${flatIndex === clampedActiveIndex ? 'selected' : ''}`}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => runSelected(action)}
                  >
                    <span className="dropdown-item-left">
                      {action.icon}
                      <span>{action.label}</span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {action.meta && <span className="palette-item-meta">{action.meta}</span>}
                      {action.shortcut && <kbd>{action.shortcut}</kbd>}
                    </span>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
