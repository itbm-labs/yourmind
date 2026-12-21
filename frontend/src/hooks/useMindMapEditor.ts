import { useRef } from 'react';
import type { EditorHost } from '../api/editorHost';
import { useAttachments } from './useAttachments';
import { useConnections } from './useConnections';
import { useContextMenus } from './useContextMenus';
import { useFind } from './useFind';
import { useInlineEditing } from './useInlineEditing';
import { useMapDocument } from './useMapDocument';
import { useMapEdits } from './useMapEdits';
import { useMapSession } from './useMapSession';
import { useMapView } from './useMapView';
import { useNodeActions } from './useNodeActions';
import { useNodeClipboard } from './useNodeClipboard';
import { usePanelActions } from './usePanelActions';
import { usePanels } from './usePanels';
import { useSavePipeline } from './useSavePipeline';
import type { Toasts } from './useToast';

/**
 * The mind map editor that the desktop app and the Obsidian plugin share. Each hook owns one part
 * of it, and later hooks build on the ones above them. `MindMapEditor` draws the result.
 */
export function useMindMapEditor({
  host,
  toasts,
  isDark,
  sidebarOpen,
  hostDialogOpen = false,
  isActive = true,
}: {
  host: EditorHost;
  toasts: Toasts;
  isDark: boolean;
  /** True while a panel covers the left side of the canvas. */
  sidebarOpen: boolean;
  /** True while the app around the editor shows a dialog of its own. */
  hostDialogOpen?: boolean;
  /** False while another pane of the window has the focus. */
  isActive?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  const session = useMapSession();
  const panels = usePanels(hostDialogOpen);
  const saves = useSavePipeline({ host, toasts, session });
  const editing = useInlineEditing({ session, panels, saves });
  const edits = useMapEdits({ session, saves, editing });
  const nodes = useNodeActions({ toasts, session, saves, editing, edits });
  const connections = useConnections({ toasts, session, panels, saves, editing, edits });
  const find = useFind({ session, nodes });
  const document = useMapDocument({ session, panels, saves, find });
  const view = useMapView({ session, panels, isDark, sidebarOpen, rootRef });

  /** True when an event on the window or page is meant for this editor and not another pane. */
  const ownsEvent = (e: Event): boolean => {
    if (host.mode === 'desktop') return true;
    const root = rootRef.current;
    if (!isActive || !root) return false;
    const { activeElement, body, documentElement } = root.ownerDocument;
    return (
      root.contains(e.target as Node | null) ||
      root.contains(activeElement) ||
      activeElement === body ||
      activeElement === documentElement
    );
  };

  const clipboardActions = useNodeClipboard({
    toasts,
    session,
    panels,
    saves,
    editing,
    nodes,
    ownsEvent: (e) => !document.showVersionGuard && ownsEvent(e),
  });
  const attachments = useAttachments({ host, toasts, session });
  const contextMenus = useContextMenus({ session, panels, editing, nodes, view, rootRef });
  const panelActions = usePanelActions({ toasts, session, panels, saves, editing, nodes, find });

  return {
    host,
    toasts,
    isDark,
    rootRef,
    session,
    panels,
    saves,
    editing,
    edits,
    nodes,
    connections,
    find,
    document,
    view,
    ownsEvent,
    clipboardActions,
    attachments,
    contextMenus,
    panelActions,
  };
}

export type MindMapEditor = ReturnType<typeof useMindMapEditor>;
