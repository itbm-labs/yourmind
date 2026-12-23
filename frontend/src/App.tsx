import { backend } from './api/backend';
import { desktopHost } from './api/desktopHost';
import { CommandPalette } from './components/CommandPalette';
import { EmptyState } from './components/EmptyState';
import { MindMapEditor } from './components/MindMapEditor';
import { ObsidianModal } from './components/ObsidianModal';
import { ObsidianPrompt } from './components/ObsidianPrompt';
import { UpdateModal } from './components/UpdateModal';
import { VaultModal } from './components/VaultModal';
import { VaultSidebar } from './components/VaultSidebar';
import { useAppearance } from './hooks/useAppearance';
import { useAppState } from './hooks/useAppState';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useMindMapEditor } from './hooks/useMindMapEditor';
import { useObsidianPlugin } from './hooks/useObsidianPlugin';
import { useStartup } from './hooks/useStartup';
import { useToast } from './hooks/useToast';
import { useUnloadSave } from './hooks/useUnloadSave';
import { useUpdates } from './hooks/useUpdates';
import { useVaultFiles } from './hooks/useVaultFiles';
import { useWindowPanels } from './hooks/useWindowPanels';
import type { RelationshipStyle, ThemeId } from './types/mindmap';

/** The desktop app: the shared editor, with vaults, updates, and the Obsidian plugin around it. */
export default function App() {
  const toasts = useToast();
  const store = useAppState();
  const { appState, activeVault } = store;
  const { colorMode, isDark, handleCycleColorMode } = useAppearance(store);
  const windowPanels = useWindowPanels();
  const {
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
  } = windowPanels;
  const editor = useMindMapEditor({
    host: desktopHost,
    toasts,
    isDark,
    sidebarOpen,
    hostDialogOpen: dialogOpen,
  });
  const { activeMap, activeMapPath, selectedId, selectedIdRef } = editor.session;
  const { handleUpdateSettings } = editor.edits;
  const { handleJumpToNode } = editor.nodes;
  const { prepareToOpen } = editor.panelActions;
  const files = useVaultFiles({ toasts, store, editor });
  const { tree, selectedFolderRel, handleCreateMap, handleOpenMap, handleRenameEntry } = files;
  const obsidian = useObsidianPlugin({ toasts, store, windowPanels, editor, files });
  const { handleOpenObsidianModal } = obsidian;
  const updates = useUpdates({ toasts, store, windowPanels, editor });
  const { updateStatus, updateStatusRef, handleOpenUpdates } = updates;
  useStartup({ toasts, store, editor, files, updates });
  useUnloadSave(editor);

  const handleOpenPalette = () => {
    prepareToOpen();
    setPaletteOpen(true);
  };
  const handleOpenVaultModal = () => {
    prepareToOpen();
    setVaultModalOpen(true);
  };
  const handleOpenAcknowledgements = async () => {
    prepareToOpen();
    try {
      await backend.openAcknowledgements();
    } catch (err) {
      toasts.showError(err, 'Unable to open the acknowledgements');
    }
  };

  useKeyboardShortcuts(editor, {
    onToggleOutline: handleToggleOutline,
    onShortcut: (key, typing) => {
      if (key === 'k') {
        if (paletteOpen) setPaletteOpen(false);
        else if (!editor.panels.anyModalOpen) handleOpenPalette();
        return true;
      }
      if (key === 'b' && !typing && !editor.panels.anyModalOpen) {
        handleToggleSidebar();
        return true;
      }
      return false;
    },
    onCloseDialogs: () => {
      setVaultModalOpen(false);
      setPaletteOpen(false);
      setObsidianModalOpen(false);
      // The app is about to restart, so keep the progress visible.
      if (updateStatusRef.current.state !== 'installing') setUpdateModalOpen(false);
    },
  });

  return (
    <MindMapEditor
      editor={editor}
      vaultId={activeVault?.id ?? ''}
      topBar={{
        vaultName: activeVault?.name ?? null,
        colorMode,
        sidebarOpen,
        sidebarTab,
        updateStatus,
        obsidianNeedsAttention: obsidian.needsAttention,
        obsidianTitle: obsidian.title,
        onToggleSidebar: handleToggleSidebar,
        onToggleOutline: handleToggleOutline,
        onRenameMapTitle: (newTitle) => {
          if (activeMapPath !== null) void handleRenameEntry(activeMapPath, newTitle);
        },
        onOpenCommandPalette: handleOpenPalette,
        onCycleColorMode: () => void handleCycleColorMode(),
        onOpenUpdates: handleOpenUpdates,
        onOpenObsidian: handleOpenObsidianModal,
        onOpenVaultModal: handleOpenVaultModal,
      }}
      sidebar={
        sidebarOpen && (
          <VaultSidebar
            key={appState?.activeVaultId}
            tab={sidebarTab}
            onTabChange={setSidebarTab}
            vaults={appState?.vaults ?? []}
            activeVault={activeVault}
            tree={tree}
            activeMapPath={activeMapPath}
            selectedFolderRel={selectedFolderRel}
            onSelectFolder={files.setSelectedFolderRel}
            onSwitchVault={(id) => void files.handleSwitchVault(id)}
            onOpenVaultModal={handleOpenVaultModal}
            onRefreshTree={() => void files.refreshTree()}
            onOpenMap={handleOpenMap}
            onCreateMap={(folder, title) => handleCreateMap(folder, title)}
            onCreateFolder={files.handleCreateFolder}
            onRenameEntry={handleRenameEntry}
            onMoveEntry={files.handleMoveEntry}
            onDuplicateMap={files.handleDuplicateMap}
            onDeleteEntry={files.handleDeleteEntry}
            onImportFile={files.handleImportFile}
            activeMap={activeMap}
            isDark={isDark}
            selectedNodeId={selectedId}
            onSelectNode={handleJumpToNode}
            onDoubleClickNode={(id) => {
              handleJumpToNode(id);
              editor.editing.handleStartEdit(id);
            }}
            onToggleNodeCollapse={editor.nodes.handleToggleCollapse}
            onOutlineNodeContextMenu={editor.contextMenus.handleOpenOutlineNodeContextMenu}
            onOpenNodeDetails={editor.panelActions.handleOpenNodeDetails}
            topBanner={
              obsidian.promptVault && (
                <ObsidianPrompt
                  vault={obsidian.promptVault}
                  onOpen={handleOpenObsidianModal}
                  onDismiss={() => {
                    if (obsidian.promptVault) {
                      void obsidian.handleDismissPrompt(obsidian.promptVault.path);
                    }
                  }}
                />
              )
            }
          />
        )
      }
      emptyState={
        <EmptyState
          vaultName={activeVault?.name ?? null}
          obsidianVaultCount={obsidian.status?.vaults.length ?? 0}
          onCreateMap={() => void handleCreateMap(selectedFolderRel, 'Central idea')}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenObsidian={handleOpenObsidianModal}
        />
      }
      onCloseProblematicMap={files.handleCloseProblematicMap}
    >
      {vaultModalOpen && (
        <VaultModal
          vaults={appState?.vaults ?? []}
          activeVaultId={appState?.activeVaultId ?? ''}
          homeDir={appState?.homeDir ?? ''}
          onClose={() => setVaultModalOpen(false)}
          onAddVault={files.handleAddVault}
          onSwitchVault={(id) => files.handleSwitchVault(id, { rethrow: true })}
          onRemoveVault={(id) => files.handleRemoveVault(id, { rethrow: true })}
        />
      )}

      {obsidianModalOpen && (
        <ObsidianModal
          status={obsidian.status}
          activeVaultPath={activeVault?.path ?? null}
          loading={obsidian.loading}
          onRefresh={obsidian.refreshStatus}
          onInstallOrUpgrade={obsidian.handleInstallPlugin}
          onUninstall={obsidian.handleUninstallPlugin}
          onUpgradeAll={obsidian.handleUpgradeAllPlugins}
          onMigrateVaultMaps={obsidian.handleMigrateVaultMaps}
          onOpenVaultInYourMind={obsidian.handleOpenObsidianVault}
          onClose={() => setObsidianModalOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          tree={tree}
          hasActiveVault={Boolean(activeVault)}
          hasOpenMap={Boolean(activeMap) && !editor.document.showVersionGuard}
          onClose={() => setPaletteOpen(false)}
          onOpenMap={handleOpenMap}
          onNewMap={() => void handleCreateMap(selectedFolderRel, 'New mind map')}
          onChangeLayout={(layout) => handleUpdateSettings({ layout })}
          onChangeRelationshipStyle={(relationshipStyle: RelationshipStyle) =>
            handleUpdateSettings({ relationshipStyle })
          }
          onStartConnect={() => editor.connections.handleStartConnect(selectedIdRef.current)}
          onChangeTheme={(theme: ThemeId) => handleUpdateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => editor.view.fitToScreen()}
          onToggleFocus={() => editor.nodes.handleToggleFocus(selectedIdRef.current)}
          onExpandAll={editor.nodes.handleExpandAll}
          onCollapseAll={editor.nodes.handleCollapseAll}
          onToggleOutline={handleToggleOutline}
          onToggleSidebar={handleToggleSidebar}
          onToggleDetails={editor.panelActions.handleToggleDetails}
          onToggleInspector={editor.panelActions.handleToggleInspector}
          onOpenExport={editor.panelActions.handleOpenExport}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenShortcuts={editor.panelActions.handleOpenShortcuts}
          onOpenUpdates={handleOpenUpdates}
          onOpenObsidian={handleOpenObsidianModal}
          onOpenAcknowledgements={() => void handleOpenAcknowledgements()}
        />
      )}

      {updateModalOpen && (
        <UpdateModal
          status={updateStatus}
          autoCheckUpdates={appState?.autoCheckUpdates ?? true}
          onCheckNow={() => void updates.handleCheckForUpdates()}
          onDownload={() => void updates.handleDownloadUpdate()}
          onRestart={() => void updates.handleRestartToApplyUpdate()}
          onSkipVersion={(ver) => void updates.handleSkipUpdateVersion(ver)}
          onOpenReleaseUrl={(url) => void updates.handleOpenReleaseUrl(url)}
          onOpenUrl={(url) => void editor.attachments.handleOpenExternalUrl(url)}
          onToggleAutoCheck={(enabled) => void updates.handleToggleAutoCheckUpdates(enabled)}
          onClose={() => setUpdateModalOpen(false)}
        />
      )}
    </MindMapEditor>
  );
}
