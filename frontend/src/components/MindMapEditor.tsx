import type React from 'react';
import { useMemo } from 'react';
import { Eye } from 'lucide-react';
import type { MindMapEditor as Editor } from '../hooks/useMindMapEditor';
import { getNodeDetailsSummary, resolveCanonicalNode } from '../state/treeOps';
import type { LayoutType, NodeRelationship } from '../types/mindmap';
import { BottomBar } from './BottomBar';
import { Canvas } from './Canvas';
import { ContextMenu } from './ContextMenu';
import { ErrorBoundary } from './ErrorBoundary';
import { ExportModal } from './ExportModal';
import { Inspector } from './Inspector';
import { Minimap } from './Minimap';
import { NodeDetailsDrawer } from './NodeDetailsDrawer';
import { ShortcutsModal } from './ShortcutsModal';
import { TopBar, type TopBarProps } from './TopBar';
import { VersionGuardOverlay } from './VersionGuardOverlay';

/** Top bar content that comes from the app around the editor. */
type HostTopBarProps = Pick<
  TopBarProps,
  | 'vaultName'
  | 'colorMode'
  | 'sidebarOpen'
  | 'sidebarTab'
  | 'updateStatus'
  | 'obsidianNeedsAttention'
  | 'obsidianTitle'
  | 'onToggleSidebar'
  | 'onToggleOutline'
  | 'onRenameMapTitle'
  | 'onOpenCommandPalette'
  | 'onCycleColorMode'
  | 'onOpenUpdates'
  | 'onOpenObsidian'
  | 'onOpenVaultModal'
>;

interface MindMapEditorProps {
  editor: Editor;
  vaultId: string;
  topBar: HostTopBarProps;
  /** Panel on the left of the canvas. */
  sidebar?: React.ReactNode;
  /** Fills the canvas area when no map is open. */
  emptyState?: React.ReactNode;
  onMouseDown?: React.MouseEventHandler<HTMLDivElement>;
  /** Closes a map that cannot be drawn. Without it, the error screen offers to try again. */
  onCloseProblematicMap?: () => void;
  /** Dialogs of the app around the editor. */
  children?: React.ReactNode;
}

/** Draws the editor from `useMindMapEditor`, for the desktop app and the Obsidian plugin. */
export function MindMapEditor({
  editor,
  vaultId,
  topBar,
  sidebar,
  emptyState,
  onMouseDown,
  onCloseProblematicMap,
  children,
}: MindMapEditorProps) {
  const { host, isDark, rootRef } = editor;
  const { toast, showToast } = editor.toasts;
  const {
    history,
    activeMapPath,
    compatibility,
    isReadOnly,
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
  } = editor.session;
  const {
    inspectorOpen,
    setInspectorOpen,
    detailsOpen,
    setDetailsOpen,
    detailsFocusRequest,
    exportOpen,
    setExportOpen,
    shortcutsOpen,
    setShortcutsOpen,
    contextMenu,
    setContextMenu,
    detailsDrawerRef,
  } = editor.panels;
  const { saveStatus } = editor.saves;
  const {
    handleEditingDraftChange,
    handleCommitEdit,
    handleEditingRelationshipDraftChange,
    handleCommitEditRelationship,
    handleStartEdit,
    handleStartEditRelationship,
  } = editor.editing;
  const { handleUndo, handleRedo, handleUpdateSettings } = editor.edits;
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
  } = editor.nodes;
  const {
    handleStartConnect,
    handleCancelConnect,
    handleCreateRelationship,
    handleUpdateRelationship,
    handleReverseRelationship,
    handleDeleteRelationship,
    handleToggleConnect,
  } = editor.connections;
  const {
    findOpen,
    findQuery,
    findMatches,
    clampedFindIndex,
    jumpToMatch,
    handleFindQueryChange,
    closeFind,
  } = editor.find;
  const { openCount, canPreview, isPreview, showVersionGuard, acceptPreview } = editor.document;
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
  } = editor.view;
  const {
    handleCopyNode,
    handleCutNode,
    handlePasteNormal,
    handlePasteLinked,
    contextMenuPasteState,
  } = editor.clipboardActions;
  const {
    handleOpenExternalUrl,
    handlePickAttachments,
    handleAttachFileBytes,
    handleReadAttachmentPreview,
    handleOpenAttachment,
    handleRevealAttachment,
  } = editor.attachments;
  const {
    handleOpenNodeContextMenu,
    handleOpenRelationshipContextMenu,
    handleOpenCanvasContextMenu,
  } = editor.contextMenus;
  const {
    handleOpenNodeDetails,
    handleToggleDetails,
    handleToggleInspector,
    handleManualSave,
    handleOpenExport,
    handleOpenFind,
    handleOpenShortcuts,
  } = editor.panelActions;

  const { sidebarOpen } = topBar;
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

  const renderCanvasArea = () => {
    if (!activeMap || !layoutResult) return emptyState;
    if (showVersionGuard && compatibility) {
      return (
        <VersionGuardOverlay
          mode={host.mode}
          mapTitle={activeMap.title}
          compatibility={compatibility}
          onOpenUpdates={topBar.onOpenUpdates}
          onPreviewReadOnly={canPreview ? acceptPreview : undefined}
        />
      );
    }
    return (
      <ErrorBoundary
        resetKey={`${activeMapPath}::${openCount}`}
        title="Unable to render mind map"
        description="This mind map triggered a rendering error. Your files on disk have not been affected."
        resetLabel={onCloseProblematicMap ? 'Close problematic map' : 'Try again'}
        onReset={onCloseProblematicMap ?? (() => {})}
      >
        {isPreview && compatibility && (
          <div className="readonly-pill">
            <span className="readonly-pill-badge">
              <Eye size={12} />
              Read-only preview
            </span>
            <span>Saved with YourMind v{compatibility.fileAppVersion} — update to edit</span>
            {topBar.onOpenUpdates && (
              <button
                type="button"
                className="btn-primary"
                style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
                onClick={topBar.onOpenUpdates}
              >
                Update
              </button>
            )}
          </div>
        )}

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
          readOnly={isReadOnly}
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
            vaultId={vaultId}
            node={selectedNode}
            positioned={selectedPositioned}
            focusRequest={detailsFocusRequest}
            isDesktopRuntime={host.isDesktopRuntime}
            readOnly={isReadOnly}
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

        {inspectorOpen && !isReadOnly && activeMapPath && (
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
            containerWidth={viewportSize.width}
            containerHeight={viewportSize.height}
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
            onOpenPalette={topBar.onOpenCommandPalette}
          />
        )}
      </ErrorBoundary>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`yourmind-root yourmind-${host.mode}`}
      data-theme={isDark ? 'dark' : 'light'}
      tabIndex={-1}
      onMouseDown={onMouseDown}
    >
      <div className="app-shell">
        <TopBar
          {...topBar}
          mode={host.mode}
          readOnly={isReadOnly}
          mapTitle={activeMap?.title ?? null}
          mapPath={activeMapPath}
          saveStatus={saveStatus}
          canUndo={(history?.past.length ?? 0) > 0}
          canRedo={(history?.future.length ?? 0) > 0}
          layout={activeMap?.settings.layout ?? 'mindmap'}
          inspectorOpen={inspectorOpen}
          detailsOpen={detailsOpen}
          selectedHasDetails={selectedHasDetails}
          hasOpenMap={Boolean(activeMap) && !showVersionGuard}
          onRetrySave={() => void handleManualSave()}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onChangeLayout={(layout: LayoutType) => handleUpdateSettings({ layout })}
          onOpenFind={handleOpenFind}
          onOpenExport={handleOpenExport}
          onOpenShortcuts={handleOpenShortcuts}
          onToggleDetails={handleToggleDetails}
          onToggleInspector={handleToggleInspector}
        />

        {sidebar}
        {renderCanvasArea()}

        {exportOpen && activeMap && (
          <ExportModal
            map={activeMap}
            isDark={isDark}
            onClose={() => setExportOpen(false)}
            onExported={showToast}
          />
        )}
        {shortcutsOpen && <ShortcutsModal mode={host.mode} onClose={() => setShortcutsOpen(false)} />}
        {children}
        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}
