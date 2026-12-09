import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FilePlus,
  Focus,
  FolderOpen,
  GitBranch,
  HelpCircle,
  ListTree,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
} from 'lucide-react';
import type { LayoutType, ThemeId, TreeEntry } from '../types/mindmap';
import { COLOR_THEMES } from '../state/themes';
import { LAYOUT_OPTIONS, LayoutIconSvg } from './TopBar';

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
  hasOpenMap: boolean;
  onClose: () => void;
  onOpenMap: (path: string) => void;
  onNewMap: () => void;
  onChangeLayout: (layout: LayoutType) => void;
  onChangeTheme: (theme: ThemeId) => void;
  onCycleColorMode: () => void;
  onFitToScreen: () => void;
  onToggleFocus: () => void;
  onToggleOutline: () => void;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
  onOpenExport: () => void;
  onOpenVaultModal: () => void;
  onOpenShortcuts: () => void;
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
  hasOpenMap,
  onClose,
  onOpenMap,
  onNewMap,
  onChangeLayout,
  onChangeTheme,
  onCycleColorMode,
  onFitToScreen,
  onToggleFocus,
  onToggleOutline,
  onToggleSidebar,
  onToggleInspector,
  onOpenExport,
  onOpenVaultModal,
  onOpenShortcuts,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
    actions.push(
      {
        id: 'cmd:new-map',
        group: 'Vault & files',
        label: 'New mind map in current folder',
        icon: <FilePlus size={14} />,
        run: onNewMap,
      },
      {
        id: 'cmd:vaults',
        group: 'Vault & files',
        label: 'Switch or manage local vaults',
        icon: <FolderOpen size={14} />,
        run: onOpenVaultModal,
      },
    );

    if (hasOpenMap) {
      actions.push(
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
    hasOpenMap,
    onOpenMap,
    onNewMap,
    onOpenVaultModal,
    onFitToScreen,
    onToggleFocus,
    onToggleOutline,
    onToggleSidebar,
    onToggleInspector,
    onOpenExport,
    onChangeLayout,
    onChangeTheme,
    onCycleColorMode,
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

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runSelected = (item?: PaletteAction) => {
    const target = item ?? filtered[activeIndex];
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
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runSelected();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        <div className="palette-list">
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
                    className={`palette-item ${flatIndex === activeIndex ? 'selected' : ''}`}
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
