import { useRef, useState } from 'react';
import type { ContextMenuState } from '../components/ContextMenu';
import type { NodeDetailsDrawerHandle } from '../components/NodeDetailsDrawer';
import type { NodeDetailSection } from '../types/mindmap';

/**
 * Open or closed state of the editor's side panels, dialogs, and context menu.
 * `hostDialogOpen` is true while the app around the editor shows a dialog of its own.
 */
export function usePanels(hostDialogOpen: boolean) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsFocusRequest, setDetailsFocusRequest] = useState<{
    section: NodeDetailSection;
    seq: number;
  } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const detailsDrawerRef = useRef<NodeDetailsDrawerHandle | null>(null);
  const detailsFocusSeqRef = useRef<number>(0);

  const anyModalOpen = hostDialogOpen || exportOpen || shortcutsOpen;

  return {
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    detailsFocusRequest,
    setDetailsFocusRequest,
    exportOpen,
    setExportOpen,
    shortcutsOpen,
    setShortcutsOpen,
    contextMenu,
    setContextMenu,
    detailsDrawerRef,
    detailsFocusSeqRef,
    anyModalOpen,
  };
}

export type Panels = ReturnType<typeof usePanels>;
