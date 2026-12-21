import { useCallback, useRef, useState } from 'react';
import type { ContextMenuState } from '../components/ContextMenu';
import type { NodeDetailsDrawerHandle } from '../components/NodeDetailsDrawer';
import type { NodeDetailSection } from '../types/mindmap';

/** Open or closed state of the sidebar, side panels, dialogs, and context menu. */
export function usePanels() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'vault' | 'outline'>('vault');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsFocusRequest, setDetailsFocusRequest] = useState<{
    section: NodeDetailSection;
    seq: number;
  } | null>(null);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const detailsDrawerRef = useRef<NodeDetailsDrawerHandle | null>(null);
  const detailsFocusSeqRef = useRef<number>(0);

  const handleToggleOutline = useCallback(() => {
    setSidebarOpen(true);
    setSidebarTab(sidebarOpen && sidebarTab === 'outline' ? 'vault' : 'outline');
  }, [sidebarOpen, sidebarTab]);

  const anyModalOpen =
    vaultModalOpen || paletteOpen || exportOpen || shortcutsOpen || updateModalOpen;

  return {
    sidebarOpen,
    setSidebarOpen,
    sidebarTab,
    setSidebarTab,
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    detailsFocusRequest,
    setDetailsFocusRequest,
    vaultModalOpen,
    setVaultModalOpen,
    paletteOpen,
    setPaletteOpen,
    exportOpen,
    setExportOpen,
    shortcutsOpen,
    setShortcutsOpen,
    updateModalOpen,
    setUpdateModalOpen,
    contextMenu,
    setContextMenu,
    detailsDrawerRef,
    detailsFocusSeqRef,
    handleToggleOutline,
    anyModalOpen,
  };
}

export type Panels = ReturnType<typeof usePanels>;
