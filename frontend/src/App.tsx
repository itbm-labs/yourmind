import { useMemo } from 'react';
import { backend } from './api/backend';
import { BottomBar } from './components/BottomBar';
import { Canvas } from './components/Canvas';
import { CommandPalette } from './components/CommandPalette';
import { ContextMenu } from './components/ContextMenu';
import { EmptyState } from './components/EmptyState';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExportModal } from './components/ExportModal';
import { Inspector } from './components/Inspector';
import { Minimap } from './components/Minimap';
import { NodeDetailsDrawer } from './components/NodeDetailsDrawer';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TopBar } from './components/TopBar';
import { UpdateModal } from './components/UpdateModal';
import { VaultModal } from './components/VaultModal';
import { VaultSidebar } from './components/VaultSidebar';
import { useAppearance } from './hooks/useAppearance';
import { useAttachments } from './hooks/useAttachments';
import { useConnections } from './hooks/useConnections';
import { useContextMenus } from './hooks/useContextMenus';
import { useFind } from './hooks/useFind';
import { useInlineEditing } from './hooks/useInlineEditing';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useMapEdits } from './hooks/useMapEdits';
import { useMapSession } from './hooks/useMapSession';
import { useMapView } from './hooks/useMapView';
import { useNodeActions } from './hooks/useNodeActions';
import { useNodeClipboard } from './hooks/useNodeClipboard';
import { usePanelActions } from './hooks/usePanelActions';
import { usePanels } from './hooks/usePanels';
import { useSavePipeline } from './hooks/useSavePipeline';
import { useStartup } from './hooks/useStartup';
import { useToast } from './hooks/useToast';
import { useUnloadSave } from './hooks/useUnloadSave';
import { useUpdates } from './hooks/useUpdates';
import { useVaultFiles } from './hooks/useVaultFiles';
import { getNodeDetailsSummary, resolveCanonicalNode } from './state/treeOps';
import type { LayoutType, NodeRelationship, RelationshipStyle, ThemeId } from './types/mindmap';

export default function App() {
  // Each hook owns one part of the app. Later hooks build on the ones above them.
  const toasts = useToast();
  const { toast, showToast } = toasts;
  const session = useMapSession();
  const {
    history,
    activeMapPath,
    selectedId,
    selectedRelationshipId,
    editingId,
    editingDraft,
    editingSelectAll,
    editingRelationshipId,
    editingRelationshipDraft,
    editingRelationshipSelectAll,
    connectingFromId,
    focusNodeId,
    selectedIdRef,
    applySelectedRelationshipId,
    applySelectedId,
    applyFocusNodeId,
    activeMap,
  } = session;
  const panels = usePanels();
  const {
    sidebarOpen,
    setSidebarOpen,
    sidebarTab,
    setSidebarTab,
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    detailsFocusRequest,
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
    handleToggleOutline,
  } = panels;
  const saves = useSavePipeline({ toasts, session });
  const { saveStatus } = saves;
  const editing = useInlineEditing({ session, panels, saves });
  const {
    handleEditingDraftChange,
    handleCommitEdit,
    handleEditingRelationshipDraftChange,
    handleCommitEditRelationship,
    handleStartEdit,
    handleStartEditRelationship,
  } = editing;
  const edits = useMapEdits({ session, saves, editing });
  const { handleUndo, handleRedo, handleUpdateSettings } = edits;
  const nodes = useNodeActions({ toasts, session, saves, editing, edits });
  const {
    handleUpdateNode,
    handleAddChild,
    handleAddSibling,
    handleDeleteNode,
    handleDuplicateNode,
    handleToggleCollapse,
    handleReparentNode,
    handleExpandAll,
    handleCollapseAll,
    handleJumpToLinkedPeer,
    handleJumpToNode,
    handleUnlinkNode,
    handleToggleFocus,
    handleAddAttachments,
  } = nodes;
  const connections = useConnections({ toasts, session, panels, saves, editing, edits });
  const {
    handleStartConnect,
    handleCancelConnect,
    handleCreateRelationship,
    handleUpdateRelationship,
    handleReverseRelationship,
    handleDeleteRelationship,
    handleToggleConnect,
  } = connections;
  const find = useFind({ session, nodes });
  const {
    findOpen,
    findQuery,
    findMatches,
    clampedFindIndex,
    jumpToMatch,
    handleFindQueryChange,
    closeFind,
  } = find;
  const files = useVaultFiles({ toasts, session, panels, saves, editing, find });
  const {
    appState,
    tree,
    selectedFolderRel,
    setSelectedFolderRel,
    activeVault,
    handleCloseProblematicMap,
    refreshTree,
    handleAddVault,
    handleSwitchVault,
    handleRemoveVault,
    handleCreateFolder,
    handleCreateMap,
    handleRenameEntry,
    handleMoveEntry,
    handleDuplicateMap,
    handleImportFile,
    handleOpenMap,
    handleDeleteEntry,
  } = files;
  const appearance = useAppearance(files);
  const { colorMode, isDark, handleCycleColorMode } = appearance;
  const view = useMapView({ session, panels, appearance });
  const {
    viewportSize,
    camera,
    setCamera,
    effectiveRoot,
    layoutResult,
    fitToScreen,
    zoomIn,
    zoomOut,
    resetZoom,
    panToWorld,
  } = view;
  const clipboardActions = useNodeClipboard({ toasts, session, panels, saves, editing, nodes });
  const {
    handleCopyNode,
    handleCutNode,
    handlePasteNormal,
    handlePasteLinked,
    contextMenuPasteState,
  } = clipboardActions;
  const {
    handleOpenExternalUrl,
    handlePickAttachments,
    handleAttachFileBytes,
    handleReadAttachmentPreview,
    handleOpenAttachment,
    handleRevealAttachment,
  } = useAttachments({ toasts, session });
  const updates = useUpdates({ toasts, panels, saves, editing, files });
  const {
    updateStatus,
    handleCheckForUpdates,
    handleOpenUpdates,
    handleDownloadUpdate,
    handleRestartToApplyUpdate,
    handleSkipUpdateVersion,
    handleToggleAutoCheckUpdates,
    handleOpenReleaseUrl,
  } = updates;
  useStartup({ toasts, session, files, updates });
  const {
    handleOpenNodeContextMenu,
    handleOpenOutlineNodeContextMenu,
    handleOpenRelationshipContextMenu,
    handleOpenCanvasContextMenu,
  } = useContextMenus({ session, panels, editing, nodes, view });
  const panelActions = usePanelActions({ toasts, session, panels, saves, editing, nodes, find });
  const {
    handleOpenNodeDetails,
    handleToggleDetails,
    handleToggleInspector,
    handleManualSave,
    handleOpenAcknowledgements,
    handleOpenExport,
    handleOpenFind,
    handleOpenPalette,
    handleOpenShortcuts,
    handleOpenVaultModal,
  } = panelActions;
  useUnloadSave({ session, panels, saves });
  useKeyboardShortcuts({
    session,
    panels,
    editing,
    edits,
    nodes,
    connections,
    find,
    view,
    clipboardActions,
    updates,
    panelActions,
  });

  const selectedPositioned = layoutResult?.nodeMap.get(selectedId) ?? null;
  const selectedNode = useMemo(() => {
    if (!activeMap) return null;
    return resolveCanonicalNode(activeMap.root, selectedId) ?? activeMap.root;
  }, [activeMap, selectedId]);
  const selectedRelationship = useMemo<NodeRelationship | null>(() => {
    if (!activeMap || !selectedRelationshipId) return null;
    return activeMap.relationships?.find((r) => r.id === selectedRelationshipId) ?? null;
  }, [activeMap, selectedRelationshipId]);
  const selectedHasDetails = useMemo(
    () => getNodeDetailsSummary(selectedNode).hasAny,
    [selectedNode],
  );

  return (
    <div className="app-shell">
      {/* Top Floating Chrome Bar */}
      <TopBar
        vaultName={activeVault?.name ?? null}
        mapTitle={activeMap?.title ?? null}
        mapPath={activeMapPath}
        saveStatus={saveStatus}
        canUndo={(history?.past.length ?? 0) > 0}
        canRedo={(history?.future.length ?? 0) > 0}
        layout={activeMap?.settings.layout ?? 'mindmap'}
        colorMode={colorMode}
        sidebarOpen={sidebarOpen}
        sidebarTab={sidebarTab}
        inspectorOpen={inspectorOpen}
        detailsOpen={detailsOpen}
        selectedHasDetails={selectedHasDetails}
        hasOpenMap={Boolean(activeMap)}
        updateStatus={updateStatus}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleOutline={handleToggleOutline}
        onRenameMapTitle={(newTitle) => {
          if (activeMapPath) void handleRenameEntry(activeMapPath, newTitle);
        }}
        onRetrySave={() => void handleManualSave()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onChangeLayout={(layout: LayoutType) => handleUpdateSettings({ layout })}
        onOpenFind={handleOpenFind}
        onOpenCommandPalette={handleOpenPalette}
        onCycleColorMode={() => void handleCycleColorMode()}
        onOpenExport={handleOpenExport}
        onOpenShortcuts={handleOpenShortcuts}
        onOpenUpdates={handleOpenUpdates}
        onOpenVaultModal={handleOpenVaultModal}
        onToggleDetails={handleToggleDetails}
        onToggleInspector={handleToggleInspector}
      />

      {/* Left Floating Vault Explorer & Outline Sidebar */}
      {sidebarOpen && (
        <VaultSidebar
          key={appState?.activeVaultId}
          tab={sidebarTab}
          onTabChange={setSidebarTab}
          vaults={appState?.vaults ?? []}
          activeVault={activeVault}
          tree={tree}
          activeMapPath={activeMapPath}
          selectedFolderRel={selectedFolderRel}
          onSelectFolder={setSelectedFolderRel}
          onSwitchVault={(id) => void handleSwitchVault(id)}
          onOpenVaultModal={handleOpenVaultModal}
          onRefreshTree={() => void refreshTree()}
          onOpenMap={handleOpenMap}
          onCreateMap={(folder, title) => handleCreateMap(folder, title)}
          onCreateFolder={handleCreateFolder}
          onRenameEntry={handleRenameEntry}
          onMoveEntry={handleMoveEntry}
          onDuplicateMap={handleDuplicateMap}
          onDeleteEntry={handleDeleteEntry}
          onImportFile={handleImportFile}
          activeMap={activeMap}
          isDark={isDark}
          selectedNodeId={selectedId}
          onSelectNode={handleJumpToNode}
          onDoubleClickNode={(id) => {
            handleJumpToNode(id);
            handleStartEdit(id);
          }}
          onToggleNodeCollapse={handleToggleCollapse}
          onOutlineNodeContextMenu={handleOpenOutlineNodeContextMenu}
          onOpenNodeDetails={handleOpenNodeDetails}
        />
      )}

      {/* Main Canvas or Empty Vault Screen */}
      {activeMap && layoutResult ? (
        <ErrorBoundary
          resetKey={activeMapPath}
          title="Unable to render mind map"
          description="This mind map triggered a rendering error. You can close it to recover without losing your other vault files."
          resetLabel="Close problematic map"
          onReset={handleCloseProblematicMap}
        >
          <Canvas
            map={activeMap}
            layoutResult={layoutResult}
            isDark={isDark}
            camera={camera}
            onCameraChange={setCamera}
            selectedId={selectedId}
            selectedRelationshipId={selectedRelationshipId}
            editingId={editingId}
            editingDraft={editingDraft}
            editingSelectAll={editingSelectAll}
            editingRelationshipId={editingRelationshipId}
            editingRelationshipDraft={editingRelationshipDraft}
            editingRelationshipSelectAll={editingRelationshipSelectAll}
            connectingFromId={connectingFromId}
            focusNodeId={focusNodeId}
            findOpen={findOpen}
            findQuery={findQuery}
            findMatches={findMatches}
            findIndex={clampedFindIndex}
            onSelectNode={applySelectedId}
            onSelectRelationship={applySelectedRelationshipId}
            onStartEdit={handleStartEdit}
            onEditingDraftChange={handleEditingDraftChange}
            onCommitEdit={handleCommitEdit}
            onStartEditRelationship={handleStartEditRelationship}
            onEditingRelationshipDraftChange={handleEditingRelationshipDraftChange}
            onCommitEditRelationship={handleCommitEditRelationship}
            onStartConnect={handleStartConnect}
            onCreateRelationship={handleCreateRelationship}
            onCancelConnect={handleCancelConnect}
            onUpdateRelationshipCurve={(id, curveOffset) =>
              handleUpdateRelationship(id, { curveOffset })
            }
            onToggleCollapse={handleToggleCollapse}
            onReparentNode={handleReparentNode}
            onFocusNode={applyFocusNodeId}
            onFindQueryChange={handleFindQueryChange}
            onFindStep={(delta) => jumpToMatch(clampedFindIndex + delta)}
            onCloseFind={closeFind}
            onNodeContextMenu={handleOpenNodeContextMenu}
            onRelationshipContextMenu={handleOpenRelationshipContextMenu}
            onCanvasContextMenu={handleOpenCanvasContextMenu}
            onJumpToLinkedPeer={handleJumpToLinkedPeer}
            onJumpToNode={handleJumpToNode}
            onOpenNodeDetails={handleOpenNodeDetails}
          />

          <Minimap
            layoutResult={layoutResult}
            camera={camera}
            viewportWidth={viewportSize.width}
            viewportHeight={viewportSize.height}
            sidebarOpen={sidebarOpen}
            onPanToWorld={panToWorld}
          />

          <BottomBar
            zoom={camera.zoom}
            canAddSibling={selectedId !== (effectiveRoot?.id ?? activeMap.root.id)}
            isConnecting={Boolean(connectingFromId)}
            sidebarOpen={sidebarOpen}
            inspectorOpen={inspectorOpen}
            detailsOpen={detailsOpen}
            onAddChild={() => handleAddChild()}
            onAddSibling={() => handleAddSibling(undefined, 'after')}
            onStartConnect={() => handleToggleConnect(selectedIdRef.current)}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onResetZoom={resetZoom}
            onFitToScreen={() => fitToScreen()}
          />

          {detailsOpen && selectedNode && (
            <NodeDetailsDrawer
              key={activeMap.id}
              ref={detailsDrawerRef}
              vaultId={activeVault?.id ?? ''}
              node={selectedNode}
              positioned={selectedPositioned}
              focusRequest={detailsFocusRequest}
              isDesktopRuntime={backend.isDesktopRuntime()}
              onUpdateNode={handleUpdateNode}
              onAddAttachments={handleAddAttachments}
              onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
              onPickAttachments={handlePickAttachments}
              onAttachFileBytes={handleAttachFileBytes}
              onReadAttachmentPreview={handleReadAttachmentPreview}
              onOpenAttachment={(relPath) => void handleOpenAttachment(relPath)}
              onRevealAttachment={(relPath) => void handleRevealAttachment(relPath)}
              onSwitchToInspector={handleToggleInspector}
              onClose={() => setDetailsOpen(false)}
              onNotify={showToast}
            />
          )}

          {inspectorOpen && activeMapPath && (
            <Inspector
              map={activeMap}
              mapPath={activeMapPath}
              selectedNode={selectedNode}
              selectedPositioned={selectedPositioned}
              selectedDepth={selectedPositioned?.depth ?? 0}
              selectedRelationship={selectedRelationship}
              isDark={isDark}
              focusNodeId={focusNodeId}
              rootBoundaryId={effectiveRoot?.id ?? activeMap.root.id}
              onUpdateNode={(patch) => handleUpdateNode(selectedIdRef.current, patch)}
              onUpdateSettings={handleUpdateSettings}
              onFocusNode={applyFocusNodeId}
              onToggleCollapse={handleToggleCollapse}
              onDuplicateNode={handleDuplicateNode}
              onDeleteNode={(id) => void handleDeleteNode(id)}
              onJumpToLinkedPeer={handleJumpToLinkedPeer}
              onUnlinkNode={handleUnlinkNode}
              onOpenDetails={() => handleOpenNodeDetails(selectedIdRef.current)}
              onStartConnect={handleStartConnect}
              onSelectRelationship={applySelectedRelationshipId}
              onUpdateRelationship={handleUpdateRelationship}
              onReverseRelationship={handleReverseRelationship}
              onDeleteRelationship={handleDeleteRelationship}
              onJumpToNode={handleJumpToNode}
              onClose={() => setInspectorOpen(false)}
            />
          )}

          {contextMenu && (
            <ContextMenu
              menu={contextMenu}
              canPaste={contextMenuPasteState.canPaste}
              canPasteLinked={contextMenuPasteState.canPasteLinked}
              pasteLinkedHint={contextMenuPasteState.pasteLinkedHint}
              copiedLabel={contextMenuPasteState.copiedLabel}
              onClose={() => setContextMenu(null)}
              onNewChild={handleAddChild}
              onNewSibling={(id) => handleAddSibling(id, 'after')}
              onRename={(id) => handleStartEdit(id)}
              onOpenDetails={handleOpenNodeDetails}
              onConnectNode={handleStartConnect}
              onCopy={(id) => void handleCopyNode(id)}
              onCut={(id) => void handleCutNode(id)}
              onPaste={(id) => void handlePasteNormal(id)}
              onPasteLinked={handlePasteLinked}
              onDuplicate={handleDuplicateNode}
              onToggleCollapse={handleToggleCollapse}
              onFocusBranch={handleToggleFocus}
              onJumpToLinkedPeer={handleJumpToLinkedPeer}
              onUnlinkNode={handleUnlinkNode}
              onDelete={(id) => void handleDeleteNode(id)}
              onEditRelationshipLabel={handleStartEditRelationship}
              onReverseRelationship={handleReverseRelationship}
              onSetRelationshipDirection={(relId, dir) =>
                handleUpdateRelationship(relId, { direction: dir })
              }
              onResetRelationshipCurve={(relId) =>
                handleUpdateRelationship(relId, { curveOffset: 0 })
              }
              onJumpToNode={handleJumpToNode}
              onDeleteRelationship={handleDeleteRelationship}
              onFitToScreen={() => fitToScreen()}
              onResetZoom={resetZoom}
              onExpandAll={handleExpandAll}
              onCollapseAll={handleCollapseAll}
              onOpenPalette={handleOpenPalette}
            />
          )}
        </ErrorBoundary>
      ) : (
        <EmptyState
          vaultName={activeVault?.name ?? null}
          onCreateMap={() => void handleCreateMap(selectedFolderRel, 'Central idea')}
          onOpenVaultModal={handleOpenVaultModal}
        />
      )}

      {/* Modals */}
      {vaultModalOpen && (
        <VaultModal
          vaults={appState?.vaults ?? []}
          activeVaultId={appState?.activeVaultId ?? ''}
          homeDir={appState?.homeDir ?? ''}
          onClose={() => setVaultModalOpen(false)}
          onAddVault={handleAddVault}
          onSwitchVault={(id) => handleSwitchVault(id, { rethrow: true })}
          onRemoveVault={(id) => handleRemoveVault(id, { rethrow: true })}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          tree={tree}
          hasActiveVault={Boolean(activeVault)}
          hasOpenMap={Boolean(activeMap)}
          onClose={() => setPaletteOpen(false)}
          onOpenMap={handleOpenMap}
          onNewMap={() => void handleCreateMap(selectedFolderRel, 'New mind map')}
          onChangeLayout={(layout) => handleUpdateSettings({ layout })}
          onChangeRelationshipStyle={(relationshipStyle: RelationshipStyle) =>
            handleUpdateSettings({ relationshipStyle })
          }
          onStartConnect={() => handleStartConnect(selectedIdRef.current)}
          onChangeTheme={(theme: ThemeId) => handleUpdateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => fitToScreen()}
          onToggleFocus={() => handleToggleFocus(selectedIdRef.current)}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          onToggleOutline={handleToggleOutline}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleDetails={handleToggleDetails}
          onToggleInspector={handleToggleInspector}
          onOpenExport={handleOpenExport}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenShortcuts={handleOpenShortcuts}
          onOpenUpdates={handleOpenUpdates}
          onOpenAcknowledgements={() => void handleOpenAcknowledgements()}
        />
      )}

      {exportOpen && activeMap && (
        <ExportModal
          map={activeMap}
          isDark={isDark}
          onClose={() => setExportOpen(false)}
          onExported={showToast}
        />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {updateModalOpen && (
        <UpdateModal
          status={updateStatus}
          autoCheckUpdates={appState?.autoCheckUpdates ?? true}
          onCheckNow={() => void handleCheckForUpdates()}
          onDownload={() => void handleDownloadUpdate()}
          onRestart={() => void handleRestartToApplyUpdate()}
          onSkipVersion={(ver) => void handleSkipUpdateVersion(ver)}
          onOpenReleaseUrl={(url) => void handleOpenReleaseUrl(url)}
          onOpenUrl={(url) => void handleOpenExternalUrl(url)}
          onToggleAutoCheck={(enabled) => void handleToggleAutoCheckUpdates(enabled)}
          onClose={() => setUpdateModalOpen(false)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
