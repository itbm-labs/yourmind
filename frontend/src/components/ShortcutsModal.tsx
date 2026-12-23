import React from 'react';
import { X } from 'lucide-react';
import type { EditorHost } from '../api/editorHost';

interface ShortcutsModalProps {
  mode: EditorHost['mode'];
  onClose: () => void;
}

interface Shortcut {
  label: string;
  keys: string[];
  desktopOnly?: boolean;
}

const GROUPS: Array<{ title: string; items: Shortcut[] }> = [
  {
    title: 'Creating & editing',
    items: [
      { label: 'Add child node (or chain child whilst typing)', keys: ['Tab'] },
      { label: 'Add sibling below (or chain sibling whilst typing)', keys: ['Return'] },
      { label: 'Add sibling above', keys: ['Shift', 'Return'] },
      { label: 'New line whilst typing inside a node', keys: ['Shift', 'Return'] },
      { label: 'Edit / rename selected node', keys: ['F2'] },
      { label: 'Cancel editing / discard new node', keys: ['Esc'] },
      { label: 'Duplicate branch', keys: ['Ctrl', 'D'] },
      { label: 'Delete selected branch (or remove link)', keys: ['Del'] },
    ],
  },
  {
    title: 'Clipboard & connections',
    items: [
      { label: 'Copy selected node & subtree', keys: ['Ctrl', 'C'] },
      { label: 'Cut selected node & subtree', keys: ['Ctrl', 'X'] },
      { label: 'Paste as independent child copy', keys: ['Ctrl', 'V'] },
      { label: 'Paste as linked copy (live symlink)', keys: ['Ctrl', 'Shift', 'V'] },
      { label: 'Connect selected node to another node', keys: ['Ctrl', 'Shift', 'L'] },
      { label: 'Move between neighbours', keys: ['←', '↑', '↓', '→'] },
      { label: 'Collapse or expand branch', keys: ['Space'] },
      { label: 'Move node up / down among siblings', keys: ['Alt', '↑ / ↓'] },
      { label: 'Indent / outdent node', keys: ['Alt', '→ / ←'] },
    ],
  },
  {
    title: 'Views & canvas',
    items: [
      { label: 'Undo', keys: ['Ctrl', 'Z'] },
      { label: 'Redo', keys: ['Ctrl', 'Shift', 'Z'] },
      { label: 'Command palette (maps, layouts, updates)', keys: ['Ctrl', 'K'], desktopOnly: true },
      { label: 'Find in current map', keys: ['Ctrl', 'F'] },
      { label: 'Focus selected branch', keys: ['Ctrl', '.'] },
      { label: 'Toggle vault sidebar', keys: ['Ctrl', 'B'], desktopOnly: true },
      { label: 'Toggle outline panel', keys: ['Ctrl', 'Shift', 'O'] },
      { label: 'Toggle node details (Markdown, links, files)', keys: ['Ctrl', 'Return'] },
      { label: 'Toggle style inspector', keys: ['Ctrl', 'I'] },
    ],
  },
  {
    title: 'Zoom & files',
    items: [
      { label: 'Jump to central idea', keys: ['Home'] },
      { label: 'Fit map to screen', keys: ['Ctrl', '0'] },
      { label: 'Reset zoom to 100%', keys: ['Ctrl', '1'], desktopOnly: true },
      { label: 'Zoom in / out', keys: ['Ctrl', '+ / -'] },
      { label: 'Save immediately to vault', keys: ['Ctrl', 'S'] },
      { label: 'Export map', keys: ['Ctrl', 'E'] },
      { label: 'Open shortcuts sheet', keys: ['?'] },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ mode, onClose }) => {
  const isShown = (item: Shortcut) => mode === 'desktop' || !item.desktopOnly;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card wide" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <div className="modal-header">
          <h2 className="modal-title">Keyboard Shortcuts</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="shortcuts-grid">
            {GROUPS.map((g) => (
              <div key={g.title} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="section-label">{g.title}</span>
                {g.items.filter(isShown).map((item) => (
                  <div key={item.label} className="shortcut-row">
                    <span>{item.label}</span>
                    <span className="shortcut-keys">
                      {item.keys.map((k) => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <p className="section-hint" style={{ marginTop: 4 }}>
            Tip: On macOS, use <kbd>⌘</kbd> in place of <kbd>Ctrl</kbd>. Start typing whilst a node
            or connection arrow is selected to label it immediately, or press <kbd>Del</kbd> to
            remove it.
          </p>
        </div>
      </div>
    </div>
  );
};
