import type React from 'react';
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { EditorHost } from '../api/editorHost';
import { MindMapEditor } from '../components/MindMapEditor';
import { OutlinePanel } from '../components/OutlinePanel';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useMindMapEditor } from '../hooks/useMindMapEditor';
import { useToast } from '../hooks/useToast';
import { isTextInput } from '../state/dom';
import type { MindMap, VersionCheck } from '../types/mindmap';

/** A map file that Obsidian has loaded into the view. */
export interface LoadedDocument {
  /** Changes each time that Obsidian loads content, also for the same file. */
  id: number;
  path: string;
  map: MindMap;
  compatibility: VersionCheck;
}

export interface ObsidianEditorHandle {
  /** Commits any open edit and waits for the save. */
  flush: () => Promise<void>;
  /** Current state of the document with this `id`, or null if the editor shows another one. */
  getMap: (id: number) => MindMap | null;
}

interface ObsidianEditorProps {
  ref: React.Ref<ObsidianEditorHandle>;
  host: EditorHost;
  vaultName: string;
  document: LoadedDocument | null;
  isDark: boolean;
  isActive: boolean;
}

/** The shared editor in an Obsidian tab. */
export function ObsidianEditor({
  ref,
  host,
  vaultName,
  document,
  isDark,
  isActive,
}: ObsidianEditorProps) {
  const [outlineOpen, setOutlineOpen] = useState(false);
  const toggleOutline = () => setOutlineOpen((open) => !open);

  const toasts = useToast();
  const editor = useMindMapEditor({ host, toasts, isDark, sidebarOpen: outlineOpen, isActive });
  useKeyboardShortcuts(editor, { onToggleOutline: toggleOutline });

  const { activeMap, historyRef, latestMapPathRef, selectedId } = editor.session;
  const { openDocument, closeDocument, showVersionGuard } = editor.document;
  const { followMovedMap, flushSave } = editor.saves;
  const { commitActiveEditSync, handleStartEdit } = editor.editing;
  const { handleJumpToNode, handleToggleCollapse } = editor.nodes;

  const openIdRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const openPath = latestMapPathRef.current;
    if (!document) {
      if (openIdRef.current !== null) closeDocument();
    } else if (document.id !== openIdRef.current) {
      openDocument(vaultName, document.path, document.map, document.compatibility);
    } else if (openPath !== null && openPath !== document.path) {
      followMovedMap(vaultName, openPath, document.path);
    }
    openIdRef.current = document?.id ?? null;
  });

  useImperativeHandle(ref, () => ({
    flush: async () => {
      commitActiveEditSync();
      await flushSave();
    },
    getMap: (id) => (openIdRef.current === id ? (historyRef.current?.present ?? null) : null),
  }));

  return (
    <MindMapEditor
      editor={editor}
      vaultId={vaultName}
      topBar={{
        vaultName: null,
        colorMode: isDark ? 'dark' : 'light',
        sidebarOpen: outlineOpen,
        sidebarTab: 'outline',
        updateStatus: null,
        onToggleOutline: toggleOutline,
      }}
      // Obsidian sends keys to the focused element, and the canvas does not take focus by itself.
      onMouseDown={(e) => {
        if (!isTextInput(e.target)) editor.rootRef.current?.focus({ preventScroll: true });
      }}
      sidebar={
        outlineOpen &&
        activeMap &&
        !showVersionGuard && (
          <aside className="obsidian-outline-sidebar floating-chrome" aria-label="Mind map outline">
            <div className="obsidian-outline-header">
              <span>Outline</span>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 24, padding: '0 6px' }}
                onClick={() => setOutlineOpen(false)}
                title="Close outline"
              >
                <X size={13} />
              </button>
            </div>
            <OutlinePanel
              activeMap={activeMap}
              isDark={isDark}
              selectedNodeId={selectedId}
              onSelectNode={handleJumpToNode}
              onDoubleClickNode={(id) => {
                handleJumpToNode(id);
                handleStartEdit(id);
              }}
              onToggleNodeCollapse={handleToggleCollapse}
              onNodeContextMenu={editor.contextMenus.handleOpenOutlineNodeContextMenu}
              onOpenNodeDetails={editor.panelActions.handleOpenNodeDetails}
            />
          </aside>
        )
      }
    />
  );
}
