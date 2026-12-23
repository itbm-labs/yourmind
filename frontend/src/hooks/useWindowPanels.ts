import { useCallback, useState } from 'react';

/** Open or closed state of the desktop window's sidebar and dialogs. */
export function useWindowPanels() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'vault' | 'outline'>('vault');
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [obsidianModalOpen, setObsidianModalOpen] = useState(false);

  const handleToggleSidebar = useCallback(() => setSidebarOpen((open) => !open), []);

  const handleToggleOutline = useCallback(() => {
    setSidebarOpen(true);
    setSidebarTab(sidebarOpen && sidebarTab === 'outline' ? 'vault' : 'outline');
  }, [sidebarOpen, sidebarTab]);

  const dialogOpen = vaultModalOpen || paletteOpen || updateModalOpen || obsidianModalOpen;

  return {
    sidebarOpen,
    sidebarTab,
    setSidebarTab,
    vaultModalOpen,
    setVaultModalOpen,
    paletteOpen,
    setPaletteOpen,
    updateModalOpen,
    setUpdateModalOpen,
    obsidianModalOpen,
    setObsidianModalOpen,
    handleToggleSidebar,
    handleToggleOutline,
    dialogOpen,
  };
}

export type WindowPanels = ReturnType<typeof useWindowPanels>;
