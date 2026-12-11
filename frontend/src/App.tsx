import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus, FolderOpen, GitBranch } from 'lucide-react';
import { backend } from './api/backend';
import { BottomBar } from './components/BottomBar';
import { Canvas, type CameraState } from './components/Canvas';
import { CommandPalette } from './components/CommandPalette';
import { ContextMenu, type ContextMenuState } from './components/ContextMenu';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExportModal } from './components/ExportModal';
import { Inspector } from './components/Inspector';
import { Minimap } from './components/Minimap';
import {
  NodeDetailsDrawer,
  type NodeDetailsDrawerHandle,
} from './components/NodeDetailsDrawer';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TopBar } from './components/TopBar';
import { UpdateModal } from './components/UpdateModal';
import { VaultModal } from './components/VaultModal';
import { VaultSidebar } from './components/VaultSidebar';
import {
  normaliseMindMap,
  parseJsonToMap,
  parseMarkdownToMap,
} from './state/exportImport';
import {
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
} from './state/history';
import {
  computeLayout,
  findSpatialNeighbor,
  type NodeLinkRole,
  type PositionedNode,
} from './state/layoutEngine';
import {
  LINK_INSTANCE_SEP,
  addChildNode,
  addRelationship,
  addSiblingNode,
  composeChildInstanceId,
  deleteNode,
  deleteRelationship,
  duplicateBranch,
  expandPathToNode,
  findLinkedAliases,
  findNode,
  findParent,
  getInstanceLeafNodeId,
  getInstanceParentPrefix,
  getInstanceSegments,
  getLinkedPeerIds,
  getNodeDetailsSummary,
  indentNode,
  isDescendant,
  isMirroredInstanceId,
  nodeToMarkdownText,
  outdentNode,
  parseClipboardTextToNodes,
  pasteLinkedNodeAsChild,
  pasteNodesAsChildren,
  pasteSubtreeAsChild,
  pruneRelationships,
  reparentNode,
  reorderSibling,
  resolveCanonicalNode,
  resolveCanonicalNodeId,
  reverseRelationship,
  searchNodes,
  setAllCollapsed,
  snapshotSubtreeForCopy,
  toggleCollapseNode,
  unlinkNode,
  updateNode,
  updateRelationship,
  wouldCreateLinkCycle,
} from './state/treeOps';
import {
  computeRoutedRelationships,
  resolveRelationshipStyle,
} from './state/relationshipLayout';
import type {
  AppState,
  AttachmentPreview,
  ColorMode,
  LayoutType,
  MapSettings,
  MindMap,
  MindNode,
  NodeAttachment,
  NodeClipboard,
  NodeDetailSection,
  NodeRelationship,
  OpenMapResponse,
  RelationshipStyle,
  SaveStatus,
  ThemeId,
  TreeEntry,
  UpdateStatus,
} from './types/mindmap';

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

interface PendingSaveTarget {
  vaultId: string;
  mapPath: string;
  doc: MindMap;
  revision: number;
}

interface EditingSession {
  id: string;
  draft: string;
  isNew: boolean;
  baseHistory: HistoryState<MindMap> | null;
  fallbackSelectionId: string;
}

interface EditingRelationshipSession {
  id: string;
  draft: string;
}

function findFirstMapPath(entries: TreeEntry[]): string | null {
  for (const e of entries) {
    if (!e.isDir) return e.path;
    const nested = findFirstMapPath(e.children ?? []);
    if (nested) return nested;
  }
  return null;
}

function resolveIsDark(mode: ColorMode, systemDark: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemDark;
}

function extractTitleFromPath(relPath: string): string {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  return base.replace(/\.ymind\.json$/i, '') || 'Untitled map';
}

function getParentFolder(relPath: string): string {
  const slash = relPath.lastIndexOf('/');
  return slash > 0 ? relPath.slice(0, slash) : '';
}

function remapPathPrefix(current: string, oldPrefix: string, newPrefix: string): string {
  if (!current || !oldPrefix) return current;
  if (current === oldPrefix) return newPrefix;
  if (current.startsWith(oldPrefix + '/')) {
    return newPrefix + current.slice(oldPrefix.length);
  }
  return current;
}

function settingsPatchHasChanges(current: MapSettings, patch: Partial<MapSettings>): boolean {
  for (const key of Object.keys(patch) as Array<keyof MapSettings>) {
    if (key === 'customPalette') {
      const a = current.customPalette;
      const b = patch.customPalette;
      if (a === b) continue;
      if (!a || !b || a.length !== b.length) return true;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return true;
      }
      continue;
    }
    if (!Object.is(current[key], patch[key])) {
      return true;
    }
  }
  return false;
}

function resolveEffectiveRootNode(map: MindMap, focusId: string | null): MindNode {
  if (focusId) {
    return resolveCanonicalNode(map.root, focusId) ?? map.root;
  }
  return map.root;
}

function isInstanceValidInRoot(root: MindNode, instanceId: string, effRoot: MindNode): boolean {
  const segments = getInstanceSegments(instanceId);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    if (!findNode(root, seg)) return false;
  }
  if (effRoot.id !== root.id) {
    return Boolean(findNode(effRoot, segments[0]));
  }
  return true;
}

function formatShortLabel(raw: string | undefined, maxLen = 28): string {
  const clean = (raw || 'Idea').replace(/\s+/g, ' ').trim() || 'Idea';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export default function App() {
  // Vault & backend state
  const [appState, setAppState] = useState<AppState | null>(null);
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [activeMapPath, setActiveMapPath] = useState<string | null>(null);
  const [selectedFolderRel, setSelectedFolderRel] = useState<string>('');
  const [history, setHistory] = useState<HistoryState<MindMap> | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');

  // UI chrome state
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
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    state: 'idle',
    currentVersion: '0.0.0-dev',
    canAutoInstall: false,
  });
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [clipboard, setClipboard] = useState<NodeClipboard | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Canvas interaction state
  const [selectedId, setSelectedId] = useState<string>('root');
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [editingSelectAll, setEditingSelectAll] = useState<boolean>(false);
  const [isNewEditingNode, setIsNewEditingNode] = useState(false);
  const [editingRelationshipId, setEditingRelationshipId] = useState<string | null>(null);
  const [editingRelationshipDraft, setEditingRelationshipDraft] = useState<string>('');
  const [editingRelationshipSelectAll, setEditingRelationshipSelectAll] = useState<boolean>(false);
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);

  // Find overlay state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(0);

  // Viewport & camera state
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 1280, height: 800 });
  const [camera, setCamera] = useState<CameraState>({ x: 640, y: 400, zoom: 1 });

  // Authoritative synchronous refs (eliminates stale closures & race conditions)
  const historyRef = useRef<HistoryState<MindMap> | null>(null);
  const latestVaultIdRef = useRef<string>('');
  const latestMapPathRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string>('root');
  const selectedRelationshipIdRef = useRef<string | null>(null);
  const connectingFromIdRef = useRef<string | null>(null);
  const focusNodeIdRef = useRef<string | null>(null);
  const editingSessionRef = useRef<EditingSession | null>(null);
  const editingRelSessionRef = useRef<EditingRelationshipSession | null>(null);
  const detailsDrawerRef = useRef<NodeDetailsDrawerHandle | null>(null);
  const detailsFocusSeqRef = useRef<number>(0);
  const updateStatusRef = useRef<UpdateStatus>(updateStatus);
  const clipboardRef = useRef<NodeClipboard | null>(null);
  const lastCopiedPlainTextRef = useRef<string>('');
  const lastClipboardActionRef = useRef<{ type: 'copy' | 'cut' | 'paste'; at: number }>({
    type: 'copy',
    at: 0,
  });
  const openUpdatesHandlerRef = useRef<() => void>(() => {});

  // Save pipeline refs
  const saveTimerRef = useRef<number | null>(null);
  const saveRevisionRef = useRef<number>(0);
  const savedRevisionRef = useRef<number>(0);
  const activeDocKeyRef = useRef<string>('');
  const pendingSaveRef = useRef<PendingSaveTarget | null>(null);
  const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const saveStatusRef = useRef<SaveStatus>('saved');

  // Async request-sequence refs
  const vaultLoadSeqRef = useRef<number>(0);
  const mapLoadSeqRef = useRef<number>(0);

  // Synchronised state updaters
  const applyHistory = useCallback((next: HistoryState<MindMap> | null) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const applyActiveMapPath = useCallback((nextPath: string | null) => {
    latestMapPathRef.current = nextPath;
    setActiveMapPath(nextPath);
  }, []);

  const applySelectedRelationshipId = useCallback((id: string | null) => {
    selectedRelationshipIdRef.current = id;
    setSelectedRelationshipId(id);
  }, []);

  const applyConnectingFromId = useCallback((id: string | null) => {
    connectingFromIdRef.current = id;
    setConnectingFromId(id);
  }, []);

  const applySelectedId = useCallback(
    (id: string) => {
      selectedIdRef.current = id;
      setSelectedId(id);
      if (selectedRelationshipIdRef.current !== null) {
        applySelectedRelationshipId(null);
      }
    },
    [applySelectedRelationshipId],
  );

  const applyFocusNodeId = useCallback((id: string | null) => {
    const doc = historyRef.current?.present;
    const resolved = id && doc ? resolveCanonicalNodeId(doc.root, id) : id;
    focusNodeIdRef.current = resolved;
    setFocusNodeId(resolved);
    if (resolved && selectedIdRef.current !== resolved) {
      selectedIdRef.current = resolved;
      setSelectedId(resolved);
    }
  }, []);

  const applyUpdateStatus = useCallback((next: UpdateStatus) => {
    updateStatusRef.current = next;
    setUpdateStatus(next);
  }, []);

  const applyClipboard = useCallback((next: NodeClipboard | null) => {
    clipboardRef.current = next;
    setClipboard(next);
  }, []);

  const clearEditingRelationshipState = useCallback(() => {
    editingRelSessionRef.current = null;
    setEditingRelationshipId(null);
    setEditingRelationshipDraft('');
    setEditingRelationshipSelectAll(false);
  }, []);

  const clearEditingState = useCallback(() => {
    editingSessionRef.current = null;
    setEditingId(null);
    setEditingDraft('');
    setEditingSelectAll(false);
    setIsNewEditingNode(false);
    clearEditingRelationshipState();
  }, [clearEditingRelationshipState]);

  const updateSaveStatus = useCallback((status: SaveStatus) => {
    saveStatusRef.current = status;
    setSaveStatus(status);
  }, []);

  const resetSaveState = useCallback(
    (vaultId: string, mapPath: string | null) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveRevisionRef.current += 1;
      savedRevisionRef.current = saveRevisionRef.current;
      activeDocKeyRef.current = vaultId && mapPath ? `${vaultId}::${mapPath}` : '';
      pendingSaveRef.current = null;
      updateSaveStatus('saved');
    },
    [updateSaveStatus],
  );

  // System colour-scheme media listener
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const colorMode: ColorMode = appState?.colorMode ?? 'light';
  const isDark = resolveIsDark(colorMode, systemDark);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  // Toast helper
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      vaultLoadSeqRef.current += 1;
      mapLoadSeqRef.current += 1;
    };
  }, []);

  // Track viewport size cleanly
  useEffect(() => {
    const updateSize = () => {
      setViewportSize({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const activeMap = history?.present ?? null;
  const activeVault = useMemo(
    () => appState?.vaults.find((v) => v.id === appState.activeVaultId) ?? null,
    [appState],
  );

  // --- Serialised Auto-Save Pipeline ---

  const flushSave = useCallback(async (): Promise<boolean> => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    const next = saveChainRef.current.then(async (): Promise<boolean> => {
      while (pendingSaveRef.current) {
        const snapshot = pendingSaveRef.current;
        const targetKey = `${snapshot.vaultId}::${snapshot.mapPath}`;
        pendingSaveRef.current = null;

        if (activeDocKeyRef.current === targetKey) {
          updateSaveStatus('saving');
        }

        try {
          await backend.saveMap(snapshot.vaultId, snapshot.mapPath, snapshot.doc);
          if (activeDocKeyRef.current === targetKey) {
            if (snapshot.revision > savedRevisionRef.current) {
              savedRevisionRef.current = snapshot.revision;
            }
            if (!pendingSaveRef.current && saveRevisionRef.current === snapshot.revision) {
              updateSaveStatus('saved');
            }
          }
        } catch (err) {
          if (activeDocKeyRef.current === targetKey) {
            if (!pendingSaveRef.current) {
              pendingSaveRef.current = snapshot;
            }
            updateSaveStatus('error');
          }
          showToast(err instanceof Error ? err.message : 'Failed to save map');
          return false;
        }
      }
      return saveStatusRef.current !== 'error';
    });

    saveChainRef.current = next.catch(() => false);
    return next;
  }, [showToast, updateSaveStatus]);

  const scheduleSave = useCallback(
    (docOverride?: MindMap) => {
      const vaultId = latestVaultIdRef.current;
      const mapPath = latestMapPathRef.current;
      const doc = docOverride ?? historyRef.current?.present ?? null;
      if (!vaultId || !mapPath || !doc) return;

      const revision = ++saveRevisionRef.current;
      activeDocKeyRef.current = `${vaultId}::${mapPath}`;
      pendingSaveRef.current = { vaultId, mapPath, doc, revision };
      updateSaveStatus('dirty');

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave();
      }, 420);
    },
    [flushSave, updateSaveStatus],
  );

  // --- Inline Editing Commit Choreography ---

  const handleEditingDraftChange = useCallback((text: string) => {
    if (editingSessionRef.current) {
      editingSessionRef.current = {
        ...editingSessionRef.current,
        draft: text,
      };
    }
    setEditingDraft(text);
  }, []);

  const handleCommitEdit = useCallback(
    (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => {
      const session = editingSessionRef.current;
      const prevHist = historyRef.current;
      if (!session || !prevHist) {
        if (editingSessionRef.current) clearEditingState();
        return;
      }

      const activeDoc = prevHist.present;
      const targetId = session.id;
      const targetLeafId = getInstanceLeafNodeId(targetId);
      const canonicalTargetId = resolveCanonicalNodeId(activeDoc.root, targetId);
      const trimmed = session.draft.trim();
      const cleaned = session.draft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
      const effRoot = resolveEffectiveRootNode(activeDoc, focusNodeIdRef.current);
      const rootBoundary = effRoot.id;

      // Cancel: revert edits cleanly without pushing history, destroying redo future, or saving
      if (action === 'cancel') {
        if (session.isNew) {
          if (session.baseHistory) {
            applyHistory(session.baseHistory);
            const baseEff = resolveEffectiveRootNode(
              session.baseHistory.present,
              focusNodeIdRef.current,
            );
            const fallback = isInstanceValidInRoot(
              session.baseHistory.present.root,
              session.fallbackSelectionId,
              baseEff,
            )
              ? session.fallbackSelectionId
              : baseEff.id;
            applySelectedId(fallback);
          } else {
            const { root, fallbackSelectionId } = deleteNode(
              activeDoc.root,
              targetLeafId,
              activeDoc.settings.layout,
            );
            applyHistory({ ...prevHist, present: { ...activeDoc, root } });
            applySelectedId(fallbackSelectionId);
          }
        }
        clearEditingState();
        return;
      }

      // Discarding a brand-new empty placeholder restores pre-creation history without saving
      if (trimmed === '' && session.isNew) {
        if (session.baseHistory) {
          applyHistory(session.baseHistory);
          const baseEff = resolveEffectiveRootNode(
            session.baseHistory.present,
            focusNodeIdRef.current,
          );
          const fallback = isInstanceValidInRoot(
            session.baseHistory.present.root,
            session.fallbackSelectionId,
            baseEff,
          )
            ? session.fallbackSelectionId
            : baseEff.id;
          applySelectedId(fallback);
        } else {
          const { root, fallbackSelectionId } = deleteNode(
            activeDoc.root,
            targetLeafId,
            activeDoc.settings.layout,
          );
          applyHistory({ ...prevHist, present: { ...activeDoc, root } });
          applySelectedId(fallbackSelectionId);
        }
        clearEditingState();
        return;
      }

      // Commit edited text to the canonical node (updateNode syncs cached alias labels too)
      const currentNode = findNode(activeDoc.root, canonicalTargetId);
      if (!currentNode) {
        if (session.isNew && session.baseHistory) {
          applyHistory(session.baseHistory);
        }
        clearEditingState();
        return;
      }

      const finalText = trimmed === '' ? currentNode.text || 'Idea' : cleaned;
      const nextRoot =
        currentNode.text !== finalText
          ? updateNode(activeDoc.root, canonicalTargetId, { text: finalText })
          : activeDoc.root;

      let committedHist = prevHist;
      let didMutate = false;

      if (session.isNew) {
        // Creating a node + typing its initial label is ONE single undo step onto baseHistory
        const base = session.baseHistory ?? prevHist;
        const committedDoc: MindMap = { ...activeDoc, root: nextRoot };
        committedHist = pushHistory(base, committedDoc);
        didMutate = true;
      } else if (nextRoot !== activeDoc.root) {
        const committedDoc: MindMap = { ...activeDoc, root: nextRoot };
        committedHist = pushHistory(prevHist, committedDoc);
        didMutate = true;
      }

      if (didMutate) {
        scheduleSave(committedHist.present);
      }

      if (action === 'tab-child') {
        const childRes = addChildNode(committedHist.present.root, canonicalTargetId, '');
        if (!childRes.added || !childRes.newNodeId) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        let nextChildRoot = childRes.root;
        const leafNode = findNode(nextChildRoot, targetLeafId);
        const parentIsAlias = Boolean(leafNode?.linkTo);
        if (parentIsAlias && leafNode?.collapsed) {
          nextChildRoot = updateNode(nextChildRoot, targetLeafId, { collapsed: false });
        }
        const newInstanceId = composeChildInstanceId(targetId, childRes.newNodeId, parentIsAlias);
        const placeholderDoc: MindMap = { ...committedHist.present, root: nextChildRoot };
        applyHistory({
          past: committedHist.past,
          present: placeholderDoc,
          future: committedHist.future,
        });
        editingSessionRef.current = {
          id: newInstanceId,
          draft: '',
          isNew: true,
          baseHistory: committedHist,
          fallbackSelectionId: targetId,
        };
        applySelectedId(newInstanceId);
        setEditingId(newInstanceId);
        setEditingDraft('');
        setEditingSelectAll(false);
        setIsNewEditingNode(true);
        return;
      }

      if (action === 'enter-sibling') {
        // On root boundary, pressing Return commits and finishes editing cleanly.
        if (targetId === rootBoundary || targetLeafId === rootBoundary) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        const sibRes = addSiblingNode(
          committedHist.present.root,
          targetLeafId,
          'after',
          '',
          committedHist.present.settings.layout,
        );
        if (sibRes.root === committedHist.present.root || !sibRes.newNodeId) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        const newInstanceId = isMirroredInstanceId(targetId)
          ? composeChildInstanceId(getInstanceParentPrefix(targetId), sibRes.newNodeId, true)
          : sibRes.newNodeId;
        const placeholderDoc: MindMap = { ...committedHist.present, root: sibRes.root };
        applyHistory({
          past: committedHist.past,
          present: placeholderDoc,
          future: committedHist.future,
        });
        editingSessionRef.current = {
          id: newInstanceId,
          draft: '',
          isNew: true,
          baseHistory: committedHist,
          fallbackSelectionId: targetId,
        };
        applySelectedId(newInstanceId);
        setEditingId(newInstanceId);
        setEditingDraft('');
        setEditingSelectAll(false);
        setIsNewEditingNode(true);
        return;
      }

      // 'stay'
      if (didMutate) {
        applyHistory(committedHist);
      }
      clearEditingState();
    },
    [applyHistory, applySelectedId, clearEditingState, scheduleSave],
  );

  const handleEditingRelationshipDraftChange = useCallback((text: string) => {
    if (editingRelSessionRef.current) {
      editingRelSessionRef.current = {
        ...editingRelSessionRef.current,
        draft: text,
      };
    }
    setEditingRelationshipDraft(text);
  }, []);

  const handleCommitEditRelationship = useCallback(
    (action: 'stay' | 'cancel') => {
      const session = editingRelSessionRef.current;
      const prevHist = historyRef.current;
      if (!session || !prevHist) {
        if (editingRelSessionRef.current) clearEditingRelationshipState();
        return;
      }
      if (action === 'cancel') {
        clearEditingRelationshipState();
        return;
      }
      const activeDoc = prevHist.present;
      const nextRels = updateRelationship(activeDoc.relationships, session.id, {
        label: session.draft,
      });
      if (nextRels !== activeDoc.relationships) {
        const nextHist = pushHistory(prevHist, { ...activeDoc, relationships: nextRels });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
      }
      clearEditingRelationshipState();
    },
    [applyHistory, clearEditingRelationshipState, scheduleSave],
  );

  const commitActiveEditSync = useCallback(() => {
    if (editingSessionRef.current) {
      handleCommitEdit('stay');
    }
    if (editingRelSessionRef.current) {
      handleCommitEditRelationship('stay');
    }
    detailsDrawerRef.current?.flushPendingNote();
  }, [handleCommitEdit, handleCommitEditRelationship]);

  const confirmFlushBeforeNavigation = useCallback(async (): Promise<boolean> => {
    commitActiveEditSync();
    const ok = await flushSave();
    if (ok) return true;
    return backend.confirm(
      'Unsaved Changes',
      'Your latest changes could not be saved to disk. Discard unsaved changes and continue?',
      'Discard',
    );
  }, [commitActiveEditSync, flushSave]);

  // Warn on window close / reload when dirty, saving, error, or mid-edit, and attempt best-effort flush
  useEffect(() => {
    let lastFlushedKey = '';

    const attemptUnloadFlush = (): boolean => {
      detailsDrawerRef.current?.flushPendingNote();
      const vaultId = latestVaultIdRef.current;
      const mapPath = latestMapPathRef.current;
      const session = editingSessionRef.current;
      const relSession = editingRelSessionRef.current;
      const curHist = historyRef.current;
      const pending = pendingSaveRef.current;

      let unloadDoc: MindMap | null = null;
      let unloadKey = '';
      let matchedPendingRevision: number | null = null;
      let hasUnsaved =
        pending !== null ||
        saveStatusRef.current === 'dirty' ||
        saveStatusRef.current === 'saving' ||
        saveStatusRef.current === 'error';

      if (session && curHist) {
        const trimmed = session.draft.trim();
        const cleaned = session.draft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
        const canonicalId = resolveCanonicalNodeId(curHist.present.root, session.id);
        const node = findNode(curHist.present.root, canonicalId);
        if (node && trimmed !== '' && (session.isNew || node.text !== cleaned)) {
          unloadDoc = {
            ...curHist.present,
            root: updateNode(curHist.present.root, canonicalId, { text: cleaned }),
          };
          unloadKey = `edit::${vaultId}::${mapPath}::${canonicalId}::${cleaned}`;
          hasUnsaved = true;
        }
      }

      if (!unloadDoc && relSession && curHist) {
        const nextRels = updateRelationship(curHist.present.relationships, relSession.id, {
          label: relSession.draft,
        });
        if (nextRels !== curHist.present.relationships) {
          unloadDoc = {
            ...curHist.present,
            relationships: nextRels,
          };
          unloadKey = `rel-edit::${vaultId}::${mapPath}::${relSession.id}::${relSession.draft}`;
          hasUnsaved = true;
        }
      }

      if (!unloadDoc && pending) {
        unloadDoc = pending.doc;
        matchedPendingRevision = pending.revision;
        unloadKey = `rev::${pending.vaultId}::${pending.mapPath}::${pending.revision}`;
      }

      if (unloadDoc && vaultId && mapPath && unloadKey && unloadKey !== lastFlushedKey) {
        lastFlushedKey = unloadKey;
        const targetVault = pending?.vaultId ?? vaultId;
        const targetPath = pending?.mapPath ?? mapPath;
        const targetKey = `${targetVault}::${targetPath}`;
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        void backend
          .saveMap(targetVault, targetPath, unloadDoc)
          .then(() => {
            if (
              matchedPendingRevision !== null &&
              activeDocKeyRef.current === targetKey &&
              saveRevisionRef.current === matchedPendingRevision
            ) {
              pendingSaveRef.current = null;
              savedRevisionRef.current = matchedPendingRevision;
              updateSaveStatus('saved');
            }
          })
          .catch(() => {
            lastFlushedKey = '';
          });
      }

      return hasUnsaved;
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasUnsaved = attemptUnloadFlush();
      if (hasUnsaved) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const handlePageHide = () => {
      attemptUnloadFlush();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [updateSaveStatus]);

  // Effective root respects Focus Mode
  const effectiveRoot = useMemo<MindNode | null>(() => {
    if (!activeMap) return null;
    return resolveEffectiveRootNode(activeMap, focusNodeId);
  }, [activeMap, focusNodeId]);

  const layoutResult = useMemo(() => {
    if (!activeMap || !effectiveRoot) return null;
    return computeLayout(effectiveRoot, activeMap.settings, isDark, activeMap.root);
  }, [activeMap, effectiveRoot, isDark]);

  // Fit current map cleanly into available canvas area
  const fitToScreen = useCallback(
    (overrideLayout = layoutResult) => {
      if (!overrideLayout) return;
      const leftPad = sidebarOpen ? 304 : 36;
      const rightPad = detailsOpen ? 426 : inspectorOpen ? 316 : 36;
      const topPad = 82;
      const bottomPad = 82;

      const availW = Math.max(280, viewportSize.width - leftPad - rightPad);
      const availH = Math.max(220, viewportSize.height - topPad - bottomPad);

      let minX = overrideLayout.bounds.minX;
      let maxX = overrideLayout.bounds.maxX;
      let minY = overrideLayout.bounds.minY;
      let maxY = overrideLayout.bounds.maxY;

      if (activeMap?.relationships && activeMap.relationships.length > 0) {
        const relLayout = computeRoutedRelationships(
          activeMap.relationships,
          overrideLayout,
          activeMap.root,
          activeMap.settings.layout,
          resolveRelationshipStyle(activeMap.settings),
        );
        if (relLayout.bounds) {
          minX = Math.min(minX, relLayout.bounds.minX);
          maxX = Math.max(maxX, relLayout.bounds.maxX);
          minY = Math.min(minY, relLayout.bounds.minY);
          maxY = Math.max(maxY, relLayout.bounds.maxY);
        }
      }

      const contentW = Math.max(120, maxX - minX + 80);
      const contentH = Math.max(90, maxY - minY + 80);

      const zoom = Math.min(1.25, Math.max(0.35, Math.min(availW / contentW, availH / contentH)));
      const contentMidX = (minX + maxX) / 2;
      const contentMidY = (minY + maxY) / 2;

      const targetCenterX = leftPad + availW / 2;
      const targetCenterY = topPad + availH / 2;

      setCamera({
        zoom,
        x: targetCenterX - contentMidX * zoom,
        y: targetCenterY - contentMidY * zoom,
      });
    },
    [layoutResult, activeMap, sidebarOpen, inspectorOpen, detailsOpen, viewportSize],
  );

  // Smoothly pan camera if a newly selected/edited node falls outside comfortable margins
  const ensureNodeVisible = useCallback(
    (nodeId: string, currentLayout = layoutResult) => {
      if (!currentLayout) return;
      const pos = currentLayout.nodeMap.get(nodeId);
      if (!pos) return;

      const leftMargin = sidebarOpen ? 304 : 44;
      const rightMargin = detailsOpen ? 426 : inspectorOpen ? 316 : 44;
      const topMargin = 84;
      const bottomMargin = 88;

      setCamera((prev) => {
        const sx1 = pos.x * prev.zoom + prev.x;
        const sx2 = (pos.x + pos.w) * prev.zoom + prev.x;
        const sy1 = pos.y * prev.zoom + prev.y;
        const sy2 = (pos.y + pos.h) * prev.zoom + prev.y;

        let nx = prev.x;
        let ny = prev.y;
        if (sx1 < leftMargin) nx += leftMargin - sx1 + 24;
        else if (sx2 > viewportSize.width - rightMargin) {
          nx -= sx2 - (viewportSize.width - rightMargin) + 24;
        }
        if (sy1 < topMargin) ny += topMargin - sy1 + 24;
        else if (sy2 > viewportSize.height - bottomMargin) {
          ny -= sy2 - (viewportSize.height - bottomMargin) + 24;
        }
        if (nx === prev.x && ny === prev.y) return prev;
        return { ...prev, x: nx, y: ny };
      });
    },
    [layoutResult, sidebarOpen, inspectorOpen, detailsOpen, viewportSize],
  );

  // Auto-fit when opening a different map or toggling focus mode / layout
  const fitTriggerRef = useRef<string>('');
  useEffect(() => {
    if (!layoutResult || !activeMapPath) return;
    const key = `${activeMapPath}::${focusNodeId ?? ''}::${activeMap?.settings.layout ?? ''}`;
    if (fitTriggerRef.current !== key) {
      fitTriggerRef.current = key;
      fitToScreen(layoutResult);
    }
  }, [layoutResult, activeMapPath, focusNodeId, activeMap?.settings.layout, fitToScreen]);

  // --- Vault & File Operations ---

  const clearActiveMapState = useCallback(() => {
    applyActiveMapPath(null);
    applyHistory(null);
    applySelectedId('root');
    applySelectedRelationshipId(null);
    applyConnectingFromId(null);
    clearEditingState();
    applyFocusNodeId(null);
    setContextMenu(null);
    setDetailsOpen(false);
    setFindOpen(false);
    setFindQuery('');
    setFindIndex(0);
    resetSaveState('', null);
  }, [
    applyActiveMapPath,
    applyConnectingFromId,
    applyFocusNodeId,
    applyHistory,
    applySelectedId,
    applySelectedRelationshipId,
    clearEditingState,
    resetSaveState,
  ]);

  const openNormalisedMap = useCallback(
    (vaultId: string, res: OpenMapResponse, overrideFolderRel?: string) => {
      const normalised = normaliseMindMap(res.map, extractTitleFromPath(res.path));
      applyActiveMapPath(res.path);
      applyHistory(createHistory(normalised));
      applySelectedId(normalised.root.id);
      applySelectedRelationshipId(null);
      applyConnectingFromId(null);
      clearEditingState();
      applyFocusNodeId(null);
      setContextMenu(null);
      setFindOpen(false);
      setFindQuery('');
      setFindIndex(0);
      resetSaveState(vaultId, res.path);
      setSelectedFolderRel(
        overrideFolderRel !== undefined ? overrideFolderRel : getParentFolder(res.path),
      );
    },
    [
      applyActiveMapPath,
      applyConnectingFromId,
      applyFocusNodeId,
      applyHistory,
      applySelectedId,
      applySelectedRelationshipId,
      clearEditingState,
      resetSaveState,
    ],
  );

  const handleCloseProblematicMap = useCallback(() => {
    clearActiveMapState();
    showToast('Closed problematic map');
  }, [clearActiveMapState, showToast]);

  const loadMapFromVault = useCallback(
    async (vaultId: string, relPath: string, opts?: { skipFlush?: boolean }): Promise<boolean> => {
      if (!opts?.skipFlush) {
        const canProceed = await confirmFlushBeforeNavigation();
        if (!canProceed) return false;
      }

      const seq = ++mapLoadSeqRef.current;

      try {
        const res = await backend.readMap(vaultId, relPath);
        if (seq !== mapLoadSeqRef.current || latestVaultIdRef.current !== vaultId) {
          return false;
        }
        openNormalisedMap(vaultId, res);
        return true;
      } catch (err) {
        if (seq !== mapLoadSeqRef.current) {
          return false;
        }
        showToast(err instanceof Error ? err.message : 'Unable to open map');
        return false;
      }
    },
    [confirmFlushBeforeNavigation, openNormalisedMap, showToast],
  );

  const loadVaultContents = useCallback(
    async (state: AppState, preferredMapPath?: string) => {
      const vaultSeq = ++vaultLoadSeqRef.current;
      const mapSeq = ++mapLoadSeqRef.current;

      latestVaultIdRef.current = state.activeVaultId ?? '';

      // Immediately clear previous vault state so a slow or failing vault never leaks old map data
      setTree([]);
      clearActiveMapState();
      setSelectedFolderRel('');

      if (!state.activeVaultId) {
        return;
      }

      try {
        const entries = await backend.listTree(state.activeVaultId);
        if (vaultSeq !== vaultLoadSeqRef.current) return;
        setTree(entries);

        const target =
          preferredMapPath || state.lastMapPath || findFirstMapPath(entries);
        if (target) {
          try {
            const res = await backend.readMap(state.activeVaultId, target);
            if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) {
              return;
            }
            openNormalisedMap(state.activeVaultId, res);
            return;
          } catch {
            if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) {
              return;
            }
            // Fall through to first available map if lastMapPath no longer exists
            const fallback = findFirstMapPath(entries);
            if (fallback && fallback !== target) {
              try {
                const fallbackRes = await backend.readMap(state.activeVaultId, fallback);
                if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) {
                  return;
                }
                openNormalisedMap(state.activeVaultId, fallbackRes);
                return;
              } catch (fallbackErr) {
                if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) {
                  return;
                }
                showToast(
                  fallbackErr instanceof Error ? fallbackErr.message : 'Unable to open map',
                );
              }
            }
          }
        }
        if (vaultSeq === vaultLoadSeqRef.current && mapSeq === mapLoadSeqRef.current) {
          clearActiveMapState();
        }
      } catch (err) {
        if (vaultSeq !== vaultLoadSeqRef.current) return;
        setTree([]);
        clearActiveMapState();
        setSelectedFolderRel('');
        showToast(err instanceof Error ? err.message : 'Could not read vault folder');
      }
    },
    [clearActiveMapState, openNormalisedMap, showToast],
  );

  // Initial bootstrap + silent auto-update check on launch
  useEffect(() => {
    let cancelled = false;
    let autoUpdateTimer: number | null = null;

    (async () => {
      try {
        const state = await backend.getState();
        if (cancelled) return;
        latestVaultIdRef.current = state.activeVaultId ?? '';
        setAppState(state);
        applyUpdateStatus({
          ...updateStatusRef.current,
          currentVersion: state.appVersion || updateStatusRef.current.currentVersion,
          skippedVersion: state.skippedVersion || updateStatusRef.current.skippedVersion,
        });

        // Fetch authoritative updater snapshot in parallel with loading vault contents
        void backend
          .getUpdateStatus()
          .then((st) => {
            if (!cancelled) applyUpdateStatus(st);
          })
          .catch(() => {
            // Non-fatal in non-desktop environments
          });

        if (state.activeVaultId) {
          await loadVaultContents(state);
        }

        if (!cancelled && state.autoCheckUpdates && backend.isDesktopRuntime()) {
          autoUpdateTimer = window.setTimeout(() => {
            if (cancelled) return;
            if (updateStatusRef.current.state !== 'idle') return;
            void backend
              .checkForUpdates(false)
              .then((st) => {
                if (!cancelled) applyUpdateStatus(st);
              })
              .catch(() => {
                // Silent background checks swallow offline / network errors
              });
          }, 1800);
        }
      } catch (err) {
        if (cancelled) return;
        showToast(err instanceof Error ? err.message : 'Could not connect to YourMind backend');
      }
    })();

    return () => {
      cancelled = true;
      if (autoUpdateTimer !== null) window.clearTimeout(autoUpdateTimer);
    };
  }, [applyUpdateStatus, loadVaultContents, showToast]);

  // Subscribe to Wails backend updater events (progress & macOS app menu trigger)
  useEffect(() => {
    const offStatus = backend.onUpdateStatus((status) => {
      applyUpdateStatus(status);
    });
    const offOpen = backend.onOpenUpdates(() => {
      openUpdatesHandlerRef.current();
    });
    return () => {
      offStatus();
      offOpen();
    };
  }, [applyUpdateStatus]);

  const refreshTree = useCallback(async () => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return;
    try {
      const entries = await backend.listTree(vaultId);
      if (latestVaultIdRef.current !== vaultId) return;
      setTree(entries);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Refresh failed');
    }
  }, [showToast]);

  const handleAddVault = async (
    path: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ): Promise<boolean> => {
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return false;
    await backend.addVault(path, name, createIfMissing, seedSample);
    const nextState = await backend.getState();
    setAppState(nextState);
    await loadVaultContents(nextState);
    showToast('Vault opened');
    return true;
  };

  const handleSwitchVault = async (
    vaultId: string,
    opts?: { rethrow?: boolean },
  ): Promise<boolean> => {
    if (vaultId === latestVaultIdRef.current) return true;
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return false;
    try {
      const nextState = await backend.switchVault(vaultId);
      setAppState(nextState);
      await loadVaultContents(nextState);
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to switch vault');
      if (opts?.rethrow) throw err;
      return false;
    }
  };

  const handleRemoveVault = async (
    vaultId: string,
    opts?: { rethrow?: boolean },
  ): Promise<boolean> => {
    const prevActiveVaultId = latestVaultIdRef.current;
    if (vaultId === prevActiveVaultId) {
      const canProceed = await confirmFlushBeforeNavigation();
      if (!canProceed) return false;
    }
    try {
      const nextState = await backend.removeVault(vaultId);
      setAppState(nextState);
      if (vaultId === prevActiveVaultId || nextState.activeVaultId !== prevActiveVaultId) {
        await loadVaultContents(nextState);
      }
      showToast('Vault removed from list (files kept on disk)');
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove vault');
      if (opts?.rethrow) throw err;
      return false;
    }
  };

  const handleCreateFolder = async (
    parentRel: string,
    name: string,
  ): Promise<string | null> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return null;
    try {
      const created = await backend.createFolder(vaultId, parentRel, name);
      if (latestVaultIdRef.current !== vaultId) return null;
      setSelectedFolderRel(created);
      await refreshTree();
      showToast(`Created folder “${name}”`);
      return created;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create folder');
      return null;
    }
  };

  const handleCreateMap = async (
    folderRel: string,
    title: string,
    initial: MindMap | null = null,
    opts?: { quiet?: boolean },
  ): Promise<boolean> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return false;
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return false;

    const seq = ++mapLoadSeqRef.current;

    try {
      const created = await backend.createMap(vaultId, folderRel, title, initial);
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) {
        return false;
      }
      await refreshTree();
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) {
        return false;
      }
      openNormalisedMap(vaultId, created, folderRel);
      if (!opts?.quiet) {
        showToast(`Saved in ${folderRel || 'vault root'}`);
      }
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create map');
      return false;
    }
  };

  const handleRenameEntry = async (relPath: string, newName: string): Promise<boolean> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return false;
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return false;

    try {
      const newPath = await backend.renameEntry(vaultId, relPath, newName);
      if (latestVaultIdRef.current !== vaultId) return false;
      await refreshTree();
      if (latestVaultIdRef.current !== vaultId) return false;

      const curPath = latestMapPathRef.current;
      if (curPath === relPath) {
        applyActiveMapPath(newPath);
        activeDocKeyRef.current = `${vaultId}::${newPath}`;
        const cleanTitle = extractTitleFromPath(newPath);
        const latestHist = historyRef.current;
        if (latestHist) {
          applyHistory({
            past: latestHist.past.map((doc) => ({ ...doc, title: cleanTitle })),
            present: { ...latestHist.present, title: cleanTitle },
            future: latestHist.future.map((doc) => ({ ...doc, title: cleanTitle })),
          });
        }
      } else if (curPath && curPath.startsWith(relPath + '/')) {
        const remapped = remapPathPrefix(curPath, relPath, newPath);
        applyActiveMapPath(remapped);
        activeDocKeyRef.current = `${vaultId}::${remapped}`;
      }
      if (pendingSaveRef.current && pendingSaveRef.current.vaultId === vaultId) {
        const remappedPending = remapPathPrefix(pendingSaveRef.current.mapPath, relPath, newPath);
        if (remappedPending !== pendingSaveRef.current.mapPath) {
          pendingSaveRef.current = { ...pendingSaveRef.current, mapPath: remappedPending };
        }
      }

      setSelectedFolderRel((prev) => remapPathPrefix(prev, relPath, newPath));
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Rename failed');
      return false;
    }
  };

  const handleMoveEntry = async (sourceRel: string, targetFolderRel: string) => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return;
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return;

    try {
      const newPath = await backend.moveEntry(vaultId, sourceRel, targetFolderRel);
      if (latestVaultIdRef.current !== vaultId) return;
      await refreshTree();
      if (latestVaultIdRef.current !== vaultId) return;

      const curPath = latestMapPathRef.current;
      if (curPath === sourceRel || (curPath && curPath.startsWith(sourceRel + '/'))) {
        const remapped = remapPathPrefix(curPath, sourceRel, newPath);
        applyActiveMapPath(remapped);
        activeDocKeyRef.current = `${vaultId}::${remapped}`;
      }
      if (pendingSaveRef.current && pendingSaveRef.current.vaultId === vaultId) {
        const remappedPending = remapPathPrefix(pendingSaveRef.current.mapPath, sourceRel, newPath);
        if (remappedPending !== pendingSaveRef.current.mapPath) {
          pendingSaveRef.current = { ...pendingSaveRef.current, mapPath: remappedPending };
        }
      }
      setSelectedFolderRel((prev) => remapPathPrefix(prev, sourceRel, newPath));
      showToast(`Moved to ${targetFolderRel || 'vault root'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Move failed');
    }
  };

  const handleDuplicateMap = async (relPath: string) => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return;
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return;

    const seq = ++mapLoadSeqRef.current;

    try {
      const dup = await backend.duplicateMap(vaultId, relPath);
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) return;
      await refreshTree();
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) return;
      openNormalisedMap(vaultId, dup);
      showToast(`Duplicated as “${extractTitleFromPath(dup.path)}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Duplicate failed');
    }
  };

  const handleDeleteEntry = async (relPath: string, isDir: boolean, label: string) => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return;

    commitActiveEditSync();

    const confirmed = await backend.confirm(
      isDir ? 'Delete Folder' : 'Delete Mind Map',
      isDir
        ? `Delete folder “${label}” and all maps inside it from disk?`
        : `Delete mind map “${label}” from disk?`,
      'Delete',
    );
    if (!confirmed) return;

    const curPath = latestMapPathRef.current;
    const isDeletingActiveMap =
      curPath === relPath || Boolean(curPath && curPath.startsWith(relPath + '/'));

    let stashedPending: PendingSaveTarget | null = null;
    if (isDeletingActiveMap) {
      // Do not block on a failing save of the doomed map; cancel pending timer and drain in-flight save
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      stashedPending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      await saveChainRef.current;
    } else {
      await flushSave();
    }

    try {
      await backend.deleteEntry(vaultId, relPath);
      if (latestVaultIdRef.current !== vaultId) return;
      const entries = await backend.listTree(vaultId);
      if (latestVaultIdRef.current !== vaultId) return;
      setTree(entries);

      setSelectedFolderRel((prev) => {
        if (prev === relPath || prev.startsWith(relPath + '/')) {
          return getParentFolder(relPath);
        }
        return prev;
      });

      if (isDeletingActiveMap) {
        clearActiveMapState();
        const nextMap = findFirstMapPath(entries);
        if (nextMap) {
          await loadMapFromVault(vaultId, nextMap, { skipFlush: true });
        }
      }
      showToast(`Deleted “${label}”`);
    } catch (err) {
      if (
        isDeletingActiveMap &&
        stashedPending &&
        !pendingSaveRef.current &&
        latestMapPathRef.current === curPath
      ) {
        pendingSaveRef.current = stashedPending;
      }
      showToast(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleImportFile = async (file: File, folderRel: string) => {
    if (!latestVaultIdRef.current) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      showToast('Import file exceeds the 10 MiB limit');
      return;
    }
    try {
      const text = await file.text();
      const baseTitle = file.name.replace(/\.(ymind\.json|json|md|markdown)$/i, '');
      const imported = file.name.toLowerCase().endsWith('.json')
        ? parseJsonToMap(text, baseTitle)
        : parseMarkdownToMap(text, baseTitle);
      const created = await handleCreateMap(folderRel, imported.title || baseTitle, imported, {
        quiet: true,
      });
      if (created) {
        showToast(`Imported “${imported.title}” into ${folderRel || 'vault root'}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed');
    }
  };

  // --- Mind Map Mutation Helpers (with Undo/Redo & Auto-save) ---

  const commitMapMutation = useCallback(
    (mutator: (prev: MindMap) => MindMap): boolean => {
      if (editingSessionRef.current || editingRelSessionRef.current) {
        commitActiveEditSync();
      }
      const prev = historyRef.current;
      if (!prev) return false;
      const next = mutator(prev.present);
      if (next === prev.present) return false;
      const nextHist = pushHistory(prev, next);
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      return true;
    },
    [applyHistory, commitActiveEditSync, scheduleSave],
  );

  const revalidateSelectionAfterHistoryStep = useCallback(
    (nextPresent: MindMap) => {
      let nextFocus = focusNodeIdRef.current;
      if (nextFocus && !findNode(nextPresent.root, nextFocus)) {
        nextFocus = null;
        applyFocusNodeId(null);
      }
      const nextEffRoot = resolveEffectiveRootNode(nextPresent, nextFocus);
      if (!isInstanceValidInRoot(nextPresent.root, selectedIdRef.current, nextEffRoot)) {
        applySelectedId(nextEffRoot.id);
      }
      const selRel = selectedRelationshipIdRef.current;
      if (selRel && !nextPresent.relationships?.some((r) => r.id === selRel)) {
        applySelectedRelationshipId(null);
      }
      if (connectingFromIdRef.current) {
        applyConnectingFromId(null);
      }
    },
    [applyConnectingFromId, applyFocusNodeId, applySelectedId, applySelectedRelationshipId],
  );

  const handleUndo = useCallback(() => {
    if (editingSessionRef.current || editingRelSessionRef.current) {
      commitActiveEditSync();
    } else {
      detailsDrawerRef.current?.flushPendingNote();
    }
    const prev = historyRef.current;
    if (!prev || prev.past.length === 0) return;
    const next = undoHistory(prev);
    if (next === prev) return;
    applyHistory(next);
    revalidateSelectionAfterHistoryStep(next.present);
    scheduleSave(next.present);
  }, [applyHistory, commitActiveEditSync, revalidateSelectionAfterHistoryStep, scheduleSave]);

  const handleRedo = useCallback(() => {
    if (editingSessionRef.current || editingRelSessionRef.current) {
      commitActiveEditSync();
    } else {
      detailsDrawerRef.current?.flushPendingNote();
    }
    const prev = historyRef.current;
    if (!prev || prev.future.length === 0) return;
    const next = redoHistory(prev);
    if (next === prev) return;
    applyHistory(next);
    revalidateSelectionAfterHistoryStep(next.present);
    scheduleSave(next.present);
  }, [applyHistory, commitActiveEditSync, revalidateSelectionAfterHistoryStep, scheduleSave]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<MapSettings>) => {
      commitMapMutation((doc) => {
        if (!settingsPatchHasChanges(doc.settings, patch)) return doc;
        return {
          ...doc,
          settings: { ...doc.settings, ...patch },
        };
      });
    },
    [commitMapMutation],
  );

  const handleUpdateNode = useCallback(
    (instanceId: string, patch: Partial<MindNode>) => {
      commitMapMutation((doc) => {
        const leafId = getInstanceLeafNodeId(instanceId);
        const canonicalId = resolveCanonicalNodeId(doc.root, instanceId);

        // Placement (`side`) and `collapsed` belong to the specific node instance,
        // while visual/content properties (`text`, `color`, `shape`) apply to the
        // canonical node so every linked copy stays synchronised.
        const instancePatch: Partial<MindNode> = {};
        const canonicalPatch: Partial<MindNode> = {};
        for (const key of Object.keys(patch) as Array<keyof MindNode>) {
          if (key === 'side' || key === 'collapsed') {
            (instancePatch as Record<string, unknown>)[key] = patch[key];
          } else {
            (canonicalPatch as Record<string, unknown>)[key] = patch[key];
          }
        }

        let nextRoot = doc.root;
        if (Object.keys(instancePatch).length > 0) {
          nextRoot = updateNode(nextRoot, leafId, instancePatch);
        }
        if (Object.keys(canonicalPatch).length > 0) {
          nextRoot = updateNode(nextRoot, canonicalId, canonicalPatch);
          // Clear any legacy per-alias override on the alias node if updating colour/shape
          if (leafId !== canonicalId) {
            const aliasClear: Partial<MindNode> = {};
            if (canonicalPatch.color !== undefined) aliasClear.color = '';
            if (canonicalPatch.shape !== undefined) aliasClear.shape = '';
            if (Object.keys(aliasClear).length > 0) {
              nextRoot = updateNode(nextRoot, leafId, aliasClear);
            }
          }
        }

        if (nextRoot === doc.root) return doc;
        return {
          ...doc,
          root: nextRoot,
        };
      });
    },
    [commitMapMutation],
  );

  const handleAddChild = useCallback(
    (parentId?: string) => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const targetParentInstanceId = parentId ?? selectedIdRef.current;
      const currentDoc = prevHist.present;
      const targetLeafId = getInstanceLeafNodeId(targetParentInstanceId);
      const targetCanonicalId = resolveCanonicalNodeId(currentDoc.root, targetParentInstanceId);
      if (!findNode(currentDoc.root, targetCanonicalId)) return;

      const res = addChildNode(currentDoc.root, targetCanonicalId, '');
      if (!res.added || !res.newNodeId || res.root === currentDoc.root) return;

      let nextRoot = res.root;
      const leafNode = findNode(nextRoot, targetLeafId);
      const parentIsAlias = Boolean(leafNode?.linkTo);
      if (parentIsAlias && leafNode?.collapsed) {
        nextRoot = updateNode(nextRoot, targetLeafId, { collapsed: false });
      }
      const newInstanceId = composeChildInstanceId(
        targetParentInstanceId,
        res.newNodeId,
        parentIsAlias,
      );

      const placeholderDoc: MindMap = { ...currentDoc, root: nextRoot };
      applyHistory({
        past: prevHist.past,
        present: placeholderDoc,
        future: prevHist.future,
      });
      editingSessionRef.current = {
        id: newInstanceId,
        draft: '',
        isNew: true,
        baseHistory: prevHist,
        fallbackSelectionId: targetParentInstanceId,
      };
      applySelectedId(newInstanceId);
      setEditingId(newInstanceId);
      setEditingDraft('');
      setEditingSelectAll(false);
      setIsNewEditingNode(true);
    },
    [applyHistory, applySelectedId, commitActiveEditSync],
  );

  const handleAddSibling = useCallback(
    (targetId?: string, position: 'after' | 'before' = 'after') => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const resolvedTargetId = targetId ?? selectedIdRef.current;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      const targetLeafId = getInstanceLeafNodeId(resolvedTargetId);
      if (resolvedTargetId === effRoot.id || targetLeafId === effRoot.id) {
        handleAddChild(resolvedTargetId);
        return;
      }
      if (!findNode(currentDoc.root, targetLeafId)) return;

      const res = addSiblingNode(
        currentDoc.root,
        targetLeafId,
        position,
        '',
        currentDoc.settings.layout,
      );
      if (!res.newNodeId || res.root === currentDoc.root) return;

      const newInstanceId = isMirroredInstanceId(resolvedTargetId)
        ? composeChildInstanceId(getInstanceParentPrefix(resolvedTargetId), res.newNodeId, true)
        : res.newNodeId;

      const placeholderDoc: MindMap = { ...currentDoc, root: res.root };
      applyHistory({
        past: prevHist.past,
        present: placeholderDoc,
        future: prevHist.future,
      });
      editingSessionRef.current = {
        id: newInstanceId,
        draft: '',
        isNew: true,
        baseHistory: prevHist,
        fallbackSelectionId: resolvedTargetId,
      };
      applySelectedId(newInstanceId);
      setEditingId(newInstanceId);
      setEditingDraft('');
      setEditingSelectAll(false);
      setIsNewEditingNode(true);
    },
    [applyHistory, applySelectedId, commitActiveEditSync, handleAddChild],
  );

  const handleStartEdit = useCallback(
    (id: string, initialText?: string) => {
      if (editingSessionRef.current?.id === id) return;
      if (editingSessionRef.current && editingSessionRef.current.id !== id) {
        commitActiveEditSync();
      }
      const currentDoc = historyRef.current?.present;
      if (!currentDoc) return;
      const canonical = resolveCanonicalNode(currentDoc.root, id);
      if (!canonical) return;
      const draft = initialText !== undefined ? initialText : canonical.text;
      const selectAll = initialText === undefined;

      editingSessionRef.current = {
        id,
        draft,
        isNew: false,
        baseHistory: null,
        fallbackSelectionId: id,
      };
      applySelectedId(id);
      setEditingId(id);
      setEditingDraft(draft);
      setEditingSelectAll(selectAll);
      setIsNewEditingNode(false);
    },
    [applySelectedId, commitActiveEditSync],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string, opts?: { silent?: boolean }): boolean => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return false;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(nodeId);
      if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) {
        return false;
      }

      const targetLeaf = findNode(currentDoc.root, leafId);
      const wasAlias = Boolean(targetLeaf?.linkTo);
      const leafParent = findParent(currentDoc.root, leafId)?.parent ?? null;

      const { root, fallbackSelectionId, promotedAliasIds, promotedFromTo } = deleteNode(
        currentDoc.root,
        leafId,
        currentDoc.settings.layout,
      );
      if (root === currentDoc.root) return false;

      const nextRelationships = pruneRelationships(
        currentDoc.relationships,
        root,
        promotedFromTo,
      );

      let nextSelection = fallbackSelectionId;
      if (isMirroredInstanceId(nodeId)) {
        const prefix = getInstanceParentPrefix(nodeId);
        if (leafParent && fallbackSelectionId === leafParent.id) {
          nextSelection = prefix;
        } else {
          nextSelection = composeChildInstanceId(prefix, fallbackSelectionId, true);
        }
      }

      const nextDoc: MindMap = { ...currentDoc, root };
      if (nextRelationships) nextDoc.relationships = nextRelationships;
      else delete nextDoc.relationships;

      const nextHist = pushHistory(prevHist, nextDoc);
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedId(nextSelection);
      if (
        selectedRelationshipIdRef.current &&
        !nextRelationships?.some((r) => r.id === selectedRelationshipIdRef.current)
      ) {
        applySelectedRelationshipId(null);
      }
      clearEditingState();

      if (!opts?.silent) {
        if (wasAlias) {
          showToast('Removed linked copy (original unchanged)');
        } else if (promotedAliasIds && promotedAliasIds.length > 0) {
          showToast('Deleted node — linked copy promoted to preserve branch');
        }
      }
      return true;
    },
    [
      applyHistory,
      applySelectedId,
      applySelectedRelationshipId,
      clearEditingState,
      commitActiveEditSync,
      scheduleSave,
      showToast,
    ],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(nodeId);
      if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) return;

      const { root, newNodeId } = duplicateBranch(currentDoc.root, nodeId);
      if (root === currentDoc.root) return;

      const nextInstanceId = isMirroredInstanceId(nodeId)
        ? composeChildInstanceId(getInstanceParentPrefix(nodeId), newNodeId, true)
        : newNodeId;

      const nextHist = pushHistory(prevHist, { ...currentDoc, root });
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedId(nextInstanceId);
    },
    [applyHistory, applySelectedId, commitActiveEditSync, scheduleSave],
  );

  const handleToggleCollapse = useCallback(
    (nodeId: string) => {
      const changed = commitMapMutation((doc) => {
        const nextRoot = toggleCollapseNode(doc.root, nodeId);
        if (nextRoot === doc.root) return doc;
        return {
          ...doc,
          root: nextRoot,
        };
      });
      if (!changed) return;
      const nextDoc = historyRef.current?.present;
      if (!nextDoc) return;
      const leafId = getInstanceLeafNodeId(nodeId);
      const toggled = findNode(nextDoc.root, leafId);
      const curSel = selectedIdRef.current;
      if (toggled?.collapsed && curSel !== nodeId) {
        const hiddenMirroredDescendant = curSel.startsWith(`${nodeId}${LINK_INSTANCE_SEP}`);
        const hiddenDirectDescendant =
          !isMirroredInstanceId(curSel) && isDescendant(toggled, curSel);
        if (hiddenMirroredDescendant || hiddenDirectDescendant) {
          const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
          if (isInstanceValidInRoot(nextDoc.root, nodeId, effRoot)) {
            applySelectedId(nodeId);
          }
        }
      }
    },
    [applySelectedId, commitMapMutation],
  );

  const handleReparentNode = useCallback(
    (dragId: string, targetParentId: string) => {
      const prevDoc = historyRef.current?.present;
      const dragLeafId = getInstanceLeafNodeId(dragId);
      const targetCanonicalId = prevDoc
        ? resolveCanonicalNodeId(prevDoc.root, targetParentId)
        : targetParentId;
      const prevParentId = prevDoc ? findParent(prevDoc.root, dragLeafId)?.parent.id : null;

      const changed = commitMapMutation((doc) => {
        const nextRoot = reparentNode(doc.root, dragId, targetParentId);
        if (nextRoot === doc.root) return doc;
        return {
          ...doc,
          root: nextRoot,
        };
      });
      if (changed) {
        const nextDoc = historyRef.current?.present;
        const targetLeaf = nextDoc
          ? findNode(nextDoc.root, getInstanceLeafNodeId(targetParentId))
          : null;
        const nextSelected = composeChildInstanceId(
          targetParentId,
          dragLeafId,
          Boolean(targetLeaf?.linkTo),
        );
        applySelectedId(nextSelected);
      } else if (
        prevDoc &&
        dragLeafId !== prevDoc.root.id &&
        dragLeafId !== targetCanonicalId &&
        prevParentId !== targetCanonicalId
      ) {
        showToast('Cannot move branch — would create a circular link');
      }
    },
    [applySelectedId, commitMapMutation, showToast],
  );

  const handleExpandAll = useCallback(() => {
    const changed = commitMapMutation((doc) => {
      const nextRoot = setAllCollapsed(doc.root, false);
      if (nextRoot === doc.root) return doc;
      return { ...doc, root: nextRoot };
    });
    if (changed) showToast('Expanded all branches');
  }, [commitMapMutation, showToast]);

  const handleCollapseAll = useCallback(() => {
    const changed = commitMapMutation((doc) => {
      const nextRoot = setAllCollapsed(doc.root, true);
      if (nextRoot === doc.root) return doc;
      return { ...doc, root: nextRoot };
    });
    if (changed) {
      const nextDoc = historyRef.current?.present;
      if (nextDoc) {
        const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
        applySelectedId(effRoot.id);
      }
      showToast('Collapsed all branches');
    }
  }, [applySelectedId, commitMapMutation, showToast]);

  const selectAndRevealNode = useCallback(
    (id: string) => {
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;

      if (focusNodeIdRef.current) {
        const focusedNode = findNode(currentDoc.root, focusNodeIdRef.current);
        const primarySegment = getInstanceSegments(id)[0] ?? id;
        if (!focusedNode || !findNode(focusedNode, primarySegment)) {
          applyFocusNodeId(null);
        }
      }

      const expanded = expandPathToNode(currentDoc.root, id);
      if (expanded !== currentDoc.root) {
        applyHistory({
          ...prevHist,
          present: { ...currentDoc, root: expanded },
        });
      }
      applySelectedId(id);
    },
    [applyFocusNodeId, applyHistory, applySelectedId],
  );

  const handleJumpToLinkedPeer = useCallback(
    (instanceId: string) => {
      commitActiveEditSync();
      const doc = historyRef.current?.present;
      if (!doc) return;
      const peers = getLinkedPeerIds(doc.root, instanceId);
      if (peers.length < 2) return;
      const leafId = getInstanceLeafNodeId(instanceId);
      let idx = peers.indexOf(instanceId);
      if (idx < 0) idx = peers.indexOf(leafId);
      if (idx < 0) idx = 0;
      const nextPeerId = peers[(idx + 1) % peers.length];
      selectAndRevealNode(nextPeerId);
    },
    [commitActiveEditSync, selectAndRevealNode],
  );

  const handleUnlinkNode = useCallback(
    (instanceId: string) => {
      const changed = commitMapMutation((doc) => {
        const nextRoot = unlinkNode(doc.root, instanceId);
        if (nextRoot === doc.root) return doc;
        return { ...doc, root: nextRoot };
      });
      if (changed) {
        showToast('Unlinked — branch is now an independent copy');
      }
    },
    [commitMapMutation, showToast],
  );

  // --- Cross-Node Relationship (Connection) Handlers ---

  const handleStartConnect = useCallback(
    (fromId: string) => {
      commitActiveEditSync();
      setContextMenu(null);
      applySelectedRelationshipId(null);
      applyConnectingFromId(fromId);
    },
    [applyConnectingFromId, applySelectedRelationshipId, commitActiveEditSync],
  );

  const handleCancelConnect = useCallback(() => {
    applyConnectingFromId(null);
  }, [applyConnectingFromId]);

  const handleCreateRelationship = useCallback(
    (fromId: string, toId: string) => {
      commitActiveEditSync();
      applyConnectingFromId(null);
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const doc = prevHist.present;
      const res = addRelationship(doc.relationships, doc.root, fromId, toId);
      if (!res.relationship) return;
      if (res.existed) {
        applySelectedRelationshipId(res.relationship.id);
        showToast('Already connected — start typing to label or press Del to remove');
        return;
      }
      const nextHist = pushHistory(prevHist, {
        ...doc,
        relationships: res.relationships,
      });
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedRelationshipId(res.relationship.id);
      showToast('Connected — start typing to add a label');
    },
    [
      applyConnectingFromId,
      applyHistory,
      applySelectedRelationshipId,
      commitActiveEditSync,
      scheduleSave,
      showToast,
    ],
  );

  const handleStartEditRelationship = useCallback(
    (relId: string, initialText?: string) => {
      if (editingRelSessionRef.current?.id === relId) return;
      if (editingSessionRef.current || editingRelSessionRef.current) {
        commitActiveEditSync();
      }
      const currentDoc = historyRef.current?.present;
      if (!currentDoc) return;
      const rel = currentDoc.relationships?.find((r) => r.id === relId);
      if (!rel) return;
      const draft = initialText !== undefined ? initialText : rel.label ?? '';
      const selectAll = initialText === undefined;

      editingRelSessionRef.current = { id: relId, draft };
      applySelectedRelationshipId(relId);
      setEditingRelationshipId(relId);
      setEditingRelationshipDraft(draft);
      setEditingRelationshipSelectAll(selectAll);
    },
    [applySelectedRelationshipId, commitActiveEditSync],
  );

  const handleUpdateRelationship = useCallback(
    (
      relId: string,
      patch: Partial<Pick<NodeRelationship, 'label' | 'direction' | 'color' | 'curveOffset'>>,
    ) => {
      commitMapMutation((doc) => {
        const nextRels = updateRelationship(doc.relationships, relId, patch);
        if (nextRels === doc.relationships) return doc;
        return { ...doc, relationships: nextRels };
      });
    },
    [commitMapMutation],
  );

  const handleReverseRelationship = useCallback(
    (relId: string) => {
      const changed = commitMapMutation((doc) => {
        const nextRels = reverseRelationship(doc.relationships, relId);
        if (nextRels === doc.relationships) return doc;
        return { ...doc, relationships: nextRels };
      });
      if (changed) {
        showToast('Reversed connection direction');
      }
    },
    [commitMapMutation, showToast],
  );

  const handleDeleteRelationship = useCallback(
    (relId: string) => {
      commitActiveEditSync();
      const changed = commitMapMutation((doc) => {
        const nextRels = deleteRelationship(doc.relationships, relId);
        if (nextRels === doc.relationships) return doc;
        const nextDoc: MindMap = { ...doc };
        if (nextRels) nextDoc.relationships = nextRels;
        else delete nextDoc.relationships;
        return nextDoc;
      });
      if (changed) {
        if (selectedRelationshipIdRef.current === relId) {
          applySelectedRelationshipId(null);
        }
        clearEditingRelationshipState();
        showToast('Removed connection');
      }
    },
    [
      applySelectedRelationshipId,
      clearEditingRelationshipState,
      commitActiveEditSync,
      commitMapMutation,
      showToast,
    ],
  );

  // --- Copy / Cut / Paste / Paste as Linked ---

  const writePlainTextToClipboard = useCallback((text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {
        // Ignore clipboard permission denials in restricted webviews
      });
    }
  }, []);

  const readPlainTextFromClipboard = useCallback(async (): Promise<string> => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return '';
      }
    }
    return '';
  }, []);

  const handleCopyNode = useCallback(
    (targetInstanceId?: string, opts?: { skipSystemWrite?: boolean }): string | null => {
      commitActiveEditSync();
      const doc = historyRef.current?.present;
      if (!doc) return null;
      const instId = targetInstanceId ?? selectedIdRef.current;
      const snapshot = snapshotSubtreeForCopy(doc.root, instId);
      if (!snapshot) return null;
      const canonicalId = resolveCanonicalNodeId(doc.root, instId);

      applyClipboard({
        node: snapshot,
        sourceNodeId: canonicalId,
        sourceMapId: doc.id,
        mode: 'copy',
      });

      const mdText = nodeToMarkdownText(snapshot, doc.root);
      lastCopiedPlainTextRef.current = mdText;
      if (!opts?.skipSystemWrite) {
        writePlainTextToClipboard(mdText);
      }
      showToast(`Copied “${formatShortLabel(snapshot.text)}”`);
      return mdText;
    },
    [applyClipboard, commitActiveEditSync, showToast, writePlainTextToClipboard],
  );

  const handleCutNode = useCallback(
    (targetInstanceId?: string, opts?: { skipSystemWrite?: boolean }): string | null => {
      commitActiveEditSync();
      const doc = historyRef.current?.present;
      if (!doc) return null;
      const instId = targetInstanceId ?? selectedIdRef.current;
      const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
      const leafId = getInstanceLeafNodeId(instId);
      if (leafId === doc.root.id || instId === effRoot.id || leafId === effRoot.id) {
        showToast('Cannot cut the central root node');
        return null;
      }

      const snapshot = snapshotSubtreeForCopy(doc.root, instId);
      if (!snapshot) return null;
      const canonicalId = resolveCanonicalNodeId(doc.root, instId);
      const mdText = nodeToMarkdownText(snapshot, doc.root);

      const deleted = handleDeleteNode(instId, { silent: true });
      if (!deleted) return null;

      applyClipboard({
        node: snapshot,
        sourceNodeId: canonicalId,
        sourceMapId: doc.id,
        mode: 'cut',
        cutConsumed: false,
      });

      lastCopiedPlainTextRef.current = mdText;
      if (!opts?.skipSystemWrite) {
        writePlainTextToClipboard(mdText);
      }
      showToast(`Cut “${formatShortLabel(snapshot.text)}”`);
      return mdText;
    },
    [applyClipboard, commitActiveEditSync, handleDeleteNode, showToast, writePlainTextToClipboard],
  );

  const handlePasteNormal = useCallback(
    async (targetInstanceId?: string, externalText?: string) => {
      commitActiveEditSync();
      if (!historyRef.current) return;
      const parentInstId = targetInstanceId ?? selectedIdRef.current;

      const sysText =
        externalText !== undefined ? externalText : await readPlainTextFromClipboard();

      const prevHist = historyRef.current;
      if (!prevHist) return;
      const doc = prevHist.present;
      const clip = clipboardRef.current;

      const useInternal =
        Boolean(clip) && (!sysText || sysText === lastCopiedPlainTextRef.current);

      if (useInternal && clip) {
        const preserveIds =
          clip.mode === 'cut' && !clip.cutConsumed && clip.sourceMapId === doc.id;
        const res = pasteSubtreeAsChild(doc.root, parentInstId, clip.node, preserveIds);
        if (!res.added) return;

        const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        applySelectedId(res.newInstanceId);
        if (preserveIds) {
          applyClipboard({ ...clip, cutConsumed: true });
        }
        showToast(`Pasted “${formatShortLabel(clip.node.text)}”`);
        return;
      }

      if (sysText && sysText.trim().length > 0) {
        const parsedNodes = parseClipboardTextToNodes(sysText);
        if (parsedNodes.length === 0) return;
        const res = pasteNodesAsChildren(doc.root, parentInstId, parsedNodes);
        if (res.addedCount === 0) return;

        const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        if (res.firstInstanceId) applySelectedId(res.firstInstanceId);
        showToast(
          res.addedCount === 1 ? 'Pasted from clipboard' : `Pasted ${res.addedCount} nodes`,
        );
      }
    },
    [
      applyClipboard,
      applyHistory,
      applySelectedId,
      commitActiveEditSync,
      readPlainTextFromClipboard,
      scheduleSave,
      showToast,
    ],
  );

  const handlePasteLinked = useCallback(
    (targetInstanceId?: string) => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const doc = prevHist.present;
      const parentInstId = targetInstanceId ?? selectedIdRef.current;
      const clip = clipboardRef.current;

      if (!clip) {
        showToast('Copy a node first to paste a linked copy');
        return;
      }
      if (clip.sourceMapId !== doc.id) {
        showToast('Linked copies can only reference nodes within the same mind map');
        return;
      }
      if (clip.mode === 'cut' && !findNode(doc.root, clip.sourceNodeId)) {
        showToast('Paste the cut node first before creating a linked copy');
        return;
      }

      const res = pasteLinkedNodeAsChild(doc.root, parentInstId, clip.sourceNodeId);
      if (!res.added) {
        showToast(res.error || 'Cannot paste linked copy here');
        return;
      }

      const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedId(res.newInstanceId);
      showToast(`Linked “${formatShortLabel(clip.node.text)}” (live-synced)`);
    },
    [applyHistory, applySelectedId, commitActiveEditSync, scheduleSave, showToast],
  );

  // --- Self-Update Handlers ---

  const handleCheckForUpdates = useCallback(
    async (manual: boolean) => {
      try {
        const st = await backend.checkForUpdates(manual);
        applyUpdateStatus(st);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to check for updates';
        if (manual) {
          applyUpdateStatus({
            ...updateStatusRef.current,
            state: 'error',
            errorMessage: message,
          });
        }
      }
    },
    [applyUpdateStatus],
  );

  const handleOpenUpdates = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
    setUpdateModalOpen(true);
    if (updateStatusRef.current.state === 'idle') {
      void handleCheckForUpdates(true);
    }
  }, [commitActiveEditSync, handleCheckForUpdates]);

  useEffect(() => {
    openUpdatesHandlerRef.current = handleOpenUpdates;
  }, [handleOpenUpdates]);

  const handleDownloadUpdate = useCallback(async () => {
    try {
      const st = await backend.downloadUpdate();
      applyUpdateStatus(st);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to download update';
      applyUpdateStatus({
        ...updateStatusRef.current,
        state: 'error',
        errorMessage: message,
      });
    }
  }, [applyUpdateStatus]);

  const handleRestartToApplyUpdate = useCallback(async () => {
    commitActiveEditSync();
    const ok = await flushSave();
    if (!ok) {
      const proceed = await backend.confirm(
        'Unsaved Changes',
        'Your latest changes could not be saved to disk. Restart to apply the update anyway?',
        'Restart anyway',
      );
      if (!proceed) return;
    }
    try {
      await backend.restartToApplyUpdate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not restart to apply update');
    }
  }, [commitActiveEditSync, flushSave, showToast]);

  const handleSkipUpdateVersion = useCallback(
    async (ver: string) => {
      try {
        await backend.skipUpdateVersion(ver);
        setAppState((prev) => (prev ? { ...prev, skippedVersion: ver } : prev));
        const st = await backend.getUpdateStatus().catch(() => null);
        if (st) applyUpdateStatus(st);
        setUpdateModalOpen(false);
        showToast(`Skipped version v${ver.replace(/^v/, '')}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not skip version');
      }
    },
    [applyUpdateStatus, showToast],
  );

  const handleToggleAutoCheckUpdates = useCallback(async (enabled: boolean) => {
    setAppState((prev) => (prev ? { ...prev, autoCheckUpdates: enabled } : prev));
    try {
      await backend.setAutoCheckUpdates(enabled);
    } catch {
      // non-fatal preference error
    }
  }, []);

  const handleOpenReleaseUrl = useCallback(
    async (url?: string) => {
      if (!url) return;
      try {
        await backend.openReleaseUrl(url);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not open release page');
      }
    },
    [showToast],
  );

  // --- Node Details (Notes, Links, Local Vault Attachments) ---

  const handleOpenNodeDetails = useCallback(
    (instanceId: string, section?: NodeDetailSection) => {
      commitActiveEditSync();
      setContextMenu(null);
      selectAndRevealNode(instanceId);
      setInspectorOpen(false);
      setDetailsOpen(true);
      if (section) {
        setDetailsFocusRequest({ section, seq: ++detailsFocusSeqRef.current });
      }
    },
    [commitActiveEditSync, selectAndRevealNode],
  );

  const handleToggleDetails = useCallback(() => {
    setContextMenu(null);
    setDetailsOpen((prev) => {
      if (prev) {
        detailsDrawerRef.current?.flushPendingNote();
        return false;
      }
      commitActiveEditSync();
      setInspectorOpen(false);
      return true;
    });
  }, [commitActiveEditSync]);

  const handleToggleInspector = useCallback(() => {
    setContextMenu(null);
    setInspectorOpen((prev) => {
      if (prev) return false;
      detailsDrawerRef.current?.flushPendingNote();
      setDetailsOpen(false);
      return true;
    });
  }, []);

  const handleOpenExternalUrl = useCallback(
    async (rawUrl: string) => {
      if (!rawUrl) return;
      if (!backend.isDesktopRuntime()) {
        window.open(rawUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      try {
        await backend.openExternalUrl(rawUrl);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not open link');
      }
    },
    [showToast],
  );

  const handlePickAttachments = useCallback(async (): Promise<NodeAttachment[]> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return [];
    return backend.pickAndAttachFiles(vaultId);
  }, []);

  const handleAttachFileBytes = useCallback(
    async (fileName: string, dataBase64: string): Promise<NodeAttachment | null> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return null;
      return backend.attachFileBytes(vaultId, fileName, dataBase64);
    },
    [],
  );

  const handleReadAttachmentPreview = useCallback(
    async (relPath: string): Promise<AttachmentPreview> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return { exists: false };
      return backend.readAttachmentPreview(vaultId, relPath);
    },
    [],
  );

  const handleOpenAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await backend.openAttachment(vaultId, relPath);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not open attachment');
      }
    },
    [showToast],
  );

  const handleRevealAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await backend.revealAttachment(vaultId, relPath);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not reveal attachment');
      }
    },
    [showToast],
  );

  // --- Context Menu Openers ---

  const handleOpenNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: PositionedNode) => {
      commitActiveEditSync();
      applySelectedId(node.id);
      const doc = historyRef.current?.present;
      if (!doc) return;
      const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
      setContextMenu({
        kind: 'node',
        x: e.clientX,
        y: e.clientY,
        instanceId: node.id,
        label: node.node.text || 'Idea',
        isRootBoundary: node.id === effRoot.id || node.realNodeId === doc.root.id,
        isMapRoot: node.realNodeId === doc.root.id,
        hasChildren: node.hasChildren,
        isCollapsed: node.collapsed,
        isFocused: focusNodeIdRef.current === node.canonicalId,
        hasDetails: node.details.hasAny,
        linkRole: node.linkRole,
        linkCount: node.linkCount,
      });
    },
    [applySelectedId, commitActiveEditSync],
  );

  const handleOpenOutlineNodeContextMenu = useCallback(
    (e: React.MouseEvent, instanceId: string) => {
      commitActiveEditSync();
      selectAndRevealNode(instanceId);
      const doc = historyRef.current?.present;
      if (!doc) return;
      const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
      const pos = layoutResult?.nodeMap.get(instanceId);
      if (pos) {
        setContextMenu({
          kind: 'node',
          x: e.clientX,
          y: e.clientY,
          instanceId: pos.id,
          label: pos.node.text || 'Idea',
          isRootBoundary: pos.id === effRoot.id || pos.realNodeId === doc.root.id,
          isMapRoot: pos.realNodeId === doc.root.id,
          hasChildren: pos.hasChildren,
          isCollapsed: pos.collapsed,
          isFocused: focusNodeIdRef.current === pos.canonicalId,
          hasDetails: pos.details.hasAny,
          linkRole: pos.linkRole,
          linkCount: pos.linkCount,
        });
        return;
      }

      const leafId = getInstanceLeafNodeId(instanceId);
      const leaf = findNode(doc.root, leafId);
      const canonical = resolveCanonicalNode(doc.root, instanceId);
      if (!leaf || !canonical) return;
      const aliases = findLinkedAliases(doc.root, canonical.id);
      let linkRole: NodeLinkRole = 'none';
      if (leaf.linkTo) linkRole = 'alias';
      else if (isMirroredInstanceId(instanceId)) linkRole = 'alias-descendant';
      else if (aliases.length > 0) linkRole = 'source';

      setContextMenu({
        kind: 'node',
        x: e.clientX,
        y: e.clientY,
        instanceId,
        label: canonical.text || 'Idea',
        isRootBoundary: instanceId === effRoot.id || leafId === doc.root.id,
        isMapRoot: leafId === doc.root.id,
        hasChildren: (canonical.children?.length ?? 0) > 0,
        isCollapsed: Boolean(leaf.collapsed),
        isFocused: focusNodeIdRef.current === canonical.id,
        hasDetails: getNodeDetailsSummary(canonical).hasAny,
        linkRole,
        linkCount: linkRole === 'alias' || linkRole === 'source' ? 1 + aliases.length : 0,
      });
    },
    [commitActiveEditSync, layoutResult, selectAndRevealNode],
  );

  const handleOpenRelationshipContextMenu = useCallback(
    (e: React.MouseEvent, relId: string) => {
      commitActiveEditSync();
      applySelectedRelationshipId(relId);
      const doc = historyRef.current?.present;
      if (!doc) return;
      const rel = doc.relationships?.find((r) => r.id === relId);
      if (!rel) return;
      const fromNode = findNode(doc.root, rel.fromId);
      const toNode = findNode(doc.root, rel.toId);
      setContextMenu({
        kind: 'relationship',
        x: e.clientX,
        y: e.clientY,
        relId: rel.id,
        fromId: rel.fromId,
        toId: rel.toId,
        fromLabel: formatShortLabel(fromNode?.text, 20),
        toLabel: formatShortLabel(toNode?.text, 20),
        hasLabel: Boolean(rel.label && rel.label.trim().length > 0),
        direction: rel.direction ?? 'forward',
        hasCurveOffset: Boolean(rel.curveOffset && rel.curveOffset !== 0),
      });
    },
    [applySelectedRelationshipId, commitActiveEditSync],
  );

  const handleOpenCanvasContextMenu = useCallback(
    (e: React.MouseEvent) => {
      commitActiveEditSync();
      setContextMenu({
        kind: 'canvas',
        x: e.clientX,
        y: e.clientY,
      });
    },
    [commitActiveEditSync],
  );

  // Auto-keep selected node visible when navigating or creating nodes
  useEffect(() => {
    if (selectedId && layoutResult) {
      ensureNodeVisible(selectedId, layoutResult);
    }
  }, [selectedId, layoutResult, ensureNodeVisible]);

  // --- Find in Map ---
  const findMatches = useMemo(() => {
    if (!activeMap || !findQuery.trim()) return [];
    return searchNodes(activeMap.root, findQuery);
  }, [activeMap, findQuery]);

  const clampedFindIndex =
    findMatches.length === 0 ? 0 : Math.min(findIndex, findMatches.length - 1);

  const jumpToMatch = useCallback(
    (index: number) => {
      if (!historyRef.current?.present || findMatches.length === 0) return;
      const wrapped = ((index % findMatches.length) + findMatches.length) % findMatches.length;
      setFindIndex(wrapped);
      selectAndRevealNode(findMatches[wrapped]);
    },
    [findMatches, selectAndRevealNode],
  );

  const handleFindQueryChange = useCallback(
    (nextQuery: string) => {
      setFindQuery(nextQuery);
      setFindIndex(0);
      const currentDoc = historyRef.current?.present;
      if (!currentDoc || !nextQuery.trim()) return;
      const matches = searchNodes(currentDoc.root, nextQuery);
      if (matches.length > 0) {
        selectAndRevealNode(matches[0]);
      }
    },
    [selectAndRevealNode],
  );

  // --- Modal / Overlay Open Helpers (always commit active inline edit first) ---
  const handleOpenExport = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
    if (historyRef.current?.present) {
      setExportOpen(true);
    }
  }, [commitActiveEditSync]);

  const handleOpenFind = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
    if (historyRef.current?.present) {
      setFindOpen(true);
    }
  }, [commitActiveEditSync]);

  const handleOpenPalette = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
    setPaletteOpen(true);
  }, [commitActiveEditSync]);

  const handleOpenVaultModal = useCallback(() => {
    commitActiveEditSync();
    setContextMenu(null);
    setVaultModalOpen(true);
  }, [commitActiveEditSync]);

  const handleManualSave = useCallback(async () => {
    commitActiveEditSync();
    if (!historyRef.current?.present) return;
    const ok = await flushSave();
    if (ok) {
      showToast('Saved to vault');
    }
  }, [commitActiveEditSync, flushSave, showToast]);

  // --- Appearance Cycle ---
  const handleCycleColorMode = useCallback(async () => {
    const order: ColorMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(colorMode) + 1) % order.length];
    setAppState((prev) => (prev ? { ...prev, colorMode: next } : prev));
    try {
      await backend.setColorMode(next);
    } catch {
      // non-fatal preference error
    }
  }, [colorMode]);

  // --- Native DOM Copy / Cut / Paste Listeners (ensures macOS WKWebView Edit menu works cleanly) ---
  useEffect(() => {
    const shouldIgnoreClipboardEvent = (target: EventTarget | null): boolean => {
      if (vaultModalOpen || paletteOpen || exportOpen || shortcutsOpen || updateModalOpen) {
        return true;
      }
      if (
        editingId !== null ||
        editingSessionRef.current !== null ||
        editingRelationshipId !== null ||
        editingRelSessionRef.current !== null
      ) {
        return true;
      }
      if (!historyRef.current?.present) return true;
      const el = target as HTMLElement | null;
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) {
        return true;
      }
      const selText = window.getSelection?.()?.toString() ?? '';
      return selText.length > 0;
    };

    const onCopy = (e: ClipboardEvent) => {
      if (shouldIgnoreClipboardEvent(e.target)) return;
      const now = Date.now();
      if (
        lastClipboardActionRef.current.type === 'copy' &&
        now - lastClipboardActionRef.current.at < 100
      ) {
        return;
      }
      e.preventDefault();
      lastClipboardActionRef.current = { type: 'copy', at: now };
      const md = handleCopyNode(undefined, { skipSystemWrite: true });
      if (md && e.clipboardData) {
        e.clipboardData.setData('text/plain', md);
      }
    };

    const onCut = (e: ClipboardEvent) => {
      if (shouldIgnoreClipboardEvent(e.target)) return;
      const now = Date.now();
      if (
        lastClipboardActionRef.current.type === 'cut' &&
        now - lastClipboardActionRef.current.at < 100
      ) {
        return;
      }
      e.preventDefault();
      lastClipboardActionRef.current = { type: 'cut', at: now };
      const md = handleCutNode(undefined, { skipSystemWrite: true });
      if (md && e.clipboardData) {
        e.clipboardData.setData('text/plain', md);
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (shouldIgnoreClipboardEvent(e.target)) return;
      const now = Date.now();
      if (
        lastClipboardActionRef.current.type === 'paste' &&
        now - lastClipboardActionRef.current.at < 100
      ) {
        return;
      }
      e.preventDefault();
      lastClipboardActionRef.current = { type: 'paste', at: now };
      const text = e.clipboardData?.getData('text/plain') ?? '';
      void handlePasteNormal(undefined, text);
    };

    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
    };
  }, [
    editingId,
    editingRelationshipId,
    exportOpen,
    handleCopyNode,
    handleCutNode,
    handlePasteNormal,
    paletteOpen,
    shortcutsOpen,
    updateModalOpen,
    vaultModalOpen,
  ]);

  // --- Global Keyboard Shortcuts ---
  useEffect(() => {
    let pasteFallbackTimer: number | null = null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      const mod = e.metaKey || e.ctrlKey;
      const lowerKey = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      const anyModalOpen =
        vaultModalOpen || paletteOpen || exportOpen || shortcutsOpen || updateModalOpen;

      // Global shortcuts that work outside modal stacking
      if (mod && !e.altKey && lowerKey === 'k') {
        e.preventDefault();
        if (paletteOpen) {
          setPaletteOpen(false);
        } else if (!anyModalOpen) {
          handleOpenPalette();
        }
        return;
      }

      if (mod && !e.altKey && lowerKey === 's') {
        e.preventDefault();
        void handleManualSave();
        return;
      }

      if (mod && !e.altKey && lowerKey === 'b' && !anyModalOpen && !isInputFocused) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }

      if (mod && e.shiftKey && !e.altKey && lowerKey === 'o' && !anyModalOpen) {
        e.preventDefault();
        if (!sidebarOpen) {
          setSidebarOpen(true);
          setSidebarTab('outline');
        } else if (sidebarTab === 'outline') {
          setSidebarTab('vault');
        } else {
          setSidebarTab('outline');
        }
        return;
      }

      if (mod && !e.altKey && lowerKey === 'i' && !anyModalOpen && !isInputFocused) {
        e.preventDefault();
        handleToggleInspector();
        return;
      }

      if (mod && !e.altKey && e.key === 'Enter' && activeMap && !anyModalOpen && !isInputFocused && editingId === null) {
        e.preventDefault();
        handleToggleDetails();
        return;
      }

      if (mod && !e.altKey && lowerKey === 'e' && activeMap && !anyModalOpen) {
        e.preventDefault();
        handleOpenExport();
        return;
      }

      if (mod && !e.altKey && lowerKey === 'f' && activeMap && !anyModalOpen) {
        e.preventDefault();
        handleOpenFind();
        return;
      }

      // Escape cascade (works even if a modal is open, find is open with external focus, or editingId is stuck)
      if (e.key === 'Escape') {
        if (contextMenu) {
          e.preventDefault();
          setContextMenu(null);
          return;
        }
        if (anyModalOpen) {
          e.preventDefault();
          setVaultModalOpen(false);
          setPaletteOpen(false);
          setExportOpen(false);
          setShortcutsOpen(false);
          if (updateStatusRef.current.state !== 'installing') {
            setUpdateModalOpen(false);
          }
          return;
        }
        if (connectingFromIdRef.current !== null) {
          e.preventDefault();
          handleCancelConnect();
          return;
        }
        if (editingRelationshipId !== null || editingRelSessionRef.current !== null) {
          e.preventDefault();
          handleCommitEditRelationship('cancel');
          clearEditingRelationshipState();
          return;
        }
        if (editingId !== null || editingSessionRef.current !== null) {
          e.preventDefault();
          handleCommitEdit('cancel');
          clearEditingState();
          return;
        }
        if (selectedRelationshipIdRef.current !== null) {
          e.preventDefault();
          applySelectedRelationshipId(null);
          return;
        }
        if (findOpen) {
          e.preventDefault();
          setFindOpen(false);
          setFindQuery('');
          return;
        }
        if (detailsOpen) {
          e.preventDefault();
          detailsDrawerRef.current?.flushPendingNote();
          setDetailsOpen(false);
          return;
        }
        if (focusNodeId) {
          e.preventDefault();
          applyFocusNodeId(null);
          return;
        }
        return;
      }

      // Stop here if a modal is open or user is typing in any input/textarea
      if (anyModalOpen || isInputFocused || editingId !== null || editingRelationshipId !== null) {
        return;
      }

      if (!activeMap || !layoutResult) return;

      const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;
      const leafId = getInstanceLeafNodeId(selectedId);

      // Connect selected node to another node (Ctrl+Shift+L / Cmd+Shift+L)
      if (mod && e.shiftKey && !e.altKey && lowerKey === 'l') {
        e.preventDefault();
        if (connectingFromIdRef.current) {
          handleCancelConnect();
        } else {
          handleStartConnect(selectedId);
        }
        return;
      }

      // Zoom shortcuts
      if (mod && e.key === '0') {
        e.preventDefault();
        fitToScreen();
        return;
      }
      if (mod && e.key === '1') {
        e.preventDefault();
        setCamera((prev) => ({ ...prev, zoom: 1 }));
        return;
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setCamera((prev) => ({ ...prev, zoom: Math.min(2.6, prev.zoom * 1.15) }));
        return;
      }
      if (mod && e.key === '-') {
        e.preventDefault();
        setCamera((prev) => ({ ...prev, zoom: Math.max(0.25, prev.zoom / 1.15) }));
        return;
      }

      // Undo / Redo
      if (mod && lowerKey === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && lowerKey === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      // --- Selected Cross-Node Connection Actions ---
      // Clicking an arrow selects it: Delete/Backspace deletes it, F2/Enter edits label,
      // and typing ANY printable character immediately starts typing its label!
      const activeRelId = selectedRelationshipIdRef.current;
      if (activeRelId) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          handleDeleteRelationship(activeRelId);
          return;
        }
        if (e.key === 'F2' || (e.key === 'Enter' && !mod && !e.altKey)) {
          e.preventDefault();
          handleStartEditRelationship(activeRelId);
          return;
        }
        if (!mod && !e.altKey && e.key.length === 1 && e.key !== ' ') {
          e.preventDefault();
          handleStartEditRelationship(activeRelId, e.key);
          return;
        }
      }

      // Copy / Cut / Paste / Paste as Linked
      if (mod && !e.altKey && !e.shiftKey && lowerKey === 'c') {
        const selText = window.getSelection?.()?.toString() ?? '';
        if (!selText) {
          e.preventDefault();
          lastClipboardActionRef.current = { type: 'copy', at: Date.now() };
          handleCopyNode(selectedId);
        }
        return;
      }

      if (mod && !e.altKey && !e.shiftKey && lowerKey === 'x') {
        const selText = window.getSelection?.()?.toString() ?? '';
        if (!selText) {
          e.preventDefault();
          lastClipboardActionRef.current = { type: 'cut', at: Date.now() };
          handleCutNode(selectedId);
        }
        return;
      }

      if (mod && e.shiftKey && !e.altKey && lowerKey === 'v') {
        e.preventDefault();
        handlePasteLinked(selectedId);
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && lowerKey === 'v') {
        // Allow native `paste` event to deliver synchronous clipboardData without permission
        // prompts, with a short fallback for webviews that suppress `paste` on non-editable targets.
        const pressedAt = Date.now();
        if (pasteFallbackTimer !== null) window.clearTimeout(pasteFallbackTimer);
        pasteFallbackTimer = window.setTimeout(() => {
          pasteFallbackTimer = null;
          if (
            lastClipboardActionRef.current.type === 'paste' &&
            lastClipboardActionRef.current.at >= pressedAt
          ) {
            return;
          }
          lastClipboardActionRef.current = { type: 'paste', at: Date.now() };
          void handlePasteNormal(selectedIdRef.current);
        }, 45);
        return;
      }

      // Focus selected branch
      if (mod && e.key === '.') {
        e.preventDefault();
        const canonicalSel = resolveCanonicalNodeId(activeMap.root, selectedId);
        if (focusNodeId === canonicalSel || canonicalSel === activeMap.root.id) {
          applyFocusNodeId(null);
        } else {
          applyFocusNodeId(canonicalSel);
        }
        return;
      }

      // Duplicate branch
      if (mod && lowerKey === 'd') {
        e.preventDefault();
        handleDuplicateNode(selectedId);
        return;
      }

      // Keyboard shortcuts cheat sheet
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      // --- Core Keyboard-First Navigation & Creation ---

      if (e.key === 'Tab') {
        e.preventDefault();
        handleAddChild(selectedId);
        return;
      }

      if (e.key === 'Enter' && !mod && !e.altKey) {
        e.preventDefault();
        handleAddSibling(selectedId, e.shiftKey ? 'before' : 'after');
        return;
      }

      if (e.key === 'F2') {
        e.preventDefault();
        handleStartEdit(selectedId);
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        handleToggleCollapse(selectedId);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        handleDeleteNode(selectedId);
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        applySelectedId(rootBoundary);
        fitToScreen();
        return;
      }

      // Alt + Arrows: restructure tree (reorder / indent / outdent), respecting Focus Mode rootBoundary
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        if (selectedId === rootBoundary || leafId === rootBoundary) return;
        const delta: -1 | 1 = e.key === 'ArrowUp' ? -1 : 1;
        commitMapMutation((doc) => {
          const nextRoot = reorderSibling(doc.root, leafId, delta, doc.settings.layout);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        return;
      }

      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        if (selectedId === rootBoundary || leafId === rootBoundary) return;
        const mirrored = isMirroredInstanceId(selectedId);
        const prefix = mirrored ? getInstanceParentPrefix(selectedId) : '';
        const changed = commitMapMutation((doc) => {
          const nextRoot = indentNode(doc.root, leafId, doc.settings.layout);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        if (changed && mirrored) {
          const nextDoc = historyRef.current?.present;
          const newParent = nextDoc ? findParent(nextDoc.root, leafId)?.parent : null;
          if (newParent) {
            applySelectedId(`${prefix}${LINK_INSTANCE_SEP}${newParent.id}${LINK_INSTANCE_SEP}${leafId}`);
          }
        }
        return;
      }

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (selectedId === rootBoundary || leafId === rootBoundary) return;
        if (focusNodeId && effectiveRoot) {
          const parentInfo = findParent(effectiveRoot, leafId);
          if (!parentInfo || parentInfo.parent.id === rootBoundary) return;
        }
        const mirrored = isMirroredInstanceId(selectedId);
        const prefix = mirrored ? getInstanceParentPrefix(selectedId) : '';
        const changed = commitMapMutation((doc) => {
          const nextRoot = outdentNode(doc.root, leafId);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        if (changed && mirrored) {
          if (isMirroredInstanceId(prefix)) {
            applySelectedId(composeChildInstanceId(getInstanceParentPrefix(prefix), leafId, true));
          } else {
            applySelectedId(leafId);
          }
        }
        return;
      }

      // Plain Arrows: spatial navigation across layout
      if (
        !mod &&
        !e.altKey &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const nextId = findSpatialNeighbor(
          layoutResult,
          selectedId,
          e.key,
          activeMap.settings.layout,
        );
        if (nextId) applySelectedId(nextId);
        return;
      }

      // Typing any printable character while a node is selected immediately replaces/edits it!
      if (!mod && !e.altKey && e.key.length === 1) {
        e.preventDefault();
        handleStartEdit(selectedId, e.key);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (pasteFallbackTimer !== null) window.clearTimeout(pasteFallbackTimer);
    };
  }, [
    activeMap,
    layoutResult,
    selectedId,
    selectedRelationshipId,
    editingId,
    editingRelationshipId,
    focusNodeId,
    effectiveRoot,
    findOpen,
    sidebarOpen,
    sidebarTab,
    vaultModalOpen,
    paletteOpen,
    exportOpen,
    shortcutsOpen,
    updateModalOpen,
    contextMenu,
    detailsOpen,
    handleManualSave,
    handleOpenExport,
    handleOpenFind,
    handleOpenPalette,
    handleToggleDetails,
    handleToggleInspector,
    handleCommitEdit,
    handleCommitEditRelationship,
    clearEditingState,
    clearEditingRelationshipState,
    applyFocusNodeId,
    applySelectedId,
    applySelectedRelationshipId,
    fitToScreen,
    handleUndo,
    handleRedo,
    handleDuplicateNode,
    handleAddChild,
    handleAddSibling,
    handleStartEdit,
    handleStartEditRelationship,
    handleStartConnect,
    handleCancelConnect,
    handleDeleteRelationship,
    handleToggleCollapse,
    handleDeleteNode,
    handleCopyNode,
    handleCutNode,
    handlePasteNormal,
    handlePasteLinked,
    commitMapMutation,
  ]);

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

  const contextMenuPasteState = useMemo(() => {
    const copiedLabel = clipboard ? formatShortLabel(clipboard.node.text, 22) : undefined;
    const canPaste =
      Boolean(clipboard) ||
      (typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.readText));

    if (!contextMenu || contextMenu.kind !== 'node' || !activeMap) {
      return { canPaste, canPasteLinked: false, pasteLinkedHint: undefined, copiedLabel };
    }
    if (!clipboard) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Copy a node first to paste a linked copy',
        copiedLabel,
      };
    }
    if (clipboard.sourceMapId !== activeMap.id) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Linked copies must reference a node in the same map',
        copiedLabel,
      };
    }
    if (clipboard.mode === 'cut' && !findNode(activeMap.root, clipboard.sourceNodeId)) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Paste the cut node first before creating a linked copy',
        copiedLabel,
      };
    }
    if (!findNode(activeMap.root, clipboard.sourceNodeId)) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Original node no longer exists in this map',
        copiedLabel,
      };
    }
    if (clipboard.sourceNodeId === activeMap.root.id) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Cannot link the central root node',
        copiedLabel,
      };
    }
    if (wouldCreateLinkCycle(activeMap.root, clipboard.sourceNodeId, contextMenu.instanceId)) {
      return {
        canPaste,
        canPasteLinked: false,
        pasteLinkedHint: 'Cannot create a circular link',
        copiedLabel,
      };
    }
    return { canPaste, canPasteLinked: true, pasteLinkedHint: undefined, copiedLabel };
  }, [activeMap, clipboard, contextMenu]);

  const handleZoomBy = (factor: number) => {
    const cx = viewportSize.width / 2;
    const cy = viewportSize.height / 2;
    setCamera((prev) => {
      const nextZoom = Math.min(2.6, Math.max(0.25, prev.zoom * factor));
      const ratio = nextZoom / prev.zoom;
      return {
        zoom: nextZoom,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      };
    });
  };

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
        onToggleOutline={() => {
          if (!sidebarOpen) {
            setSidebarOpen(true);
            setSidebarTab('outline');
          } else if (sidebarTab === 'outline') {
            setSidebarTab('vault');
          } else {
            setSidebarTab('outline');
          }
        }}
        onRenameMapTitle={(newTitle) =>
          activeMapPath ? handleRenameEntry(activeMapPath, newTitle) : Promise.resolve(false)
        }
        onRetrySave={() => void handleManualSave()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onChangeLayout={(layout: LayoutType) => handleUpdateSettings({ layout })}
        onOpenFind={handleOpenFind}
        onOpenCommandPalette={handleOpenPalette}
        onCycleColorMode={() => void handleCycleColorMode()}
        onOpenExport={handleOpenExport}
        onOpenShortcuts={() => {
          commitActiveEditSync();
          setContextMenu(null);
          setShortcutsOpen(true);
        }}
        onOpenUpdates={handleOpenUpdates}
        onOpenVaultModal={handleOpenVaultModal}
        onToggleDetails={handleToggleDetails}
        onToggleInspector={handleToggleInspector}
      />

      {/* Left Floating Vault Explorer & Outline Sidebar */}
      {sidebarOpen && (
        <VaultSidebar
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
          onOpenMap={(p) => {
            if (latestVaultIdRef.current) {
              void loadMapFromVault(latestVaultIdRef.current, p);
            }
          }}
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
          onSelectNode={(id) => {
            commitActiveEditSync();
            selectAndRevealNode(id);
          }}
          onDoubleClickNode={(id) => {
            commitActiveEditSync();
            selectAndRevealNode(id);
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
            isNewEditingNode={isNewEditingNode}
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
            onCloseFind={() => {
              setFindOpen(false);
              setFindQuery('');
              setFindIndex(0);
            }}
            onNodeContextMenu={handleOpenNodeContextMenu}
            onRelationshipContextMenu={handleOpenRelationshipContextMenu}
            onCanvasContextMenu={handleOpenCanvasContextMenu}
            onJumpToLinkedPeer={handleJumpToLinkedPeer}
            onJumpToNode={(nodeId) => {
              commitActiveEditSync();
              selectAndRevealNode(nodeId);
            }}
            onOpenNodeDetails={handleOpenNodeDetails}
            viewportRef={viewportRef}
          />

          <Minimap
            layoutResult={layoutResult}
            camera={camera}
            viewportWidth={viewportSize.width}
            viewportHeight={viewportSize.height}
            sidebarOpen={sidebarOpen}
            onPanToWorld={(wx, wy) => {
              setCamera((prev) => ({
                ...prev,
                x: viewportSize.width / 2 - wx * prev.zoom,
                y: viewportSize.height / 2 - wy * prev.zoom,
              }));
            }}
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
            onStartConnect={() => {
              if (connectingFromIdRef.current) {
                handleCancelConnect();
              } else {
                handleStartConnect(selectedIdRef.current);
              }
            }}
            onZoomIn={() => handleZoomBy(1.18)}
            onZoomOut={() => handleZoomBy(1 / 1.18)}
            onResetZoom={() => setCamera((prev) => ({ ...prev, zoom: 1 }))}
            onFitToScreen={() => fitToScreen()}
          />

          {detailsOpen && selectedNode && (
            <NodeDetailsDrawer
              ref={detailsDrawerRef}
              vaultId={activeVault?.id ?? ''}
              node={selectedNode}
              positioned={selectedPositioned}
              focusRequest={detailsFocusRequest}
              isDesktopRuntime={backend.isDesktopRuntime()}
              onUpdateNode={handleUpdateNode}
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
              onJumpToNode={(nodeId) => {
                commitActiveEditSync();
                selectAndRevealNode(nodeId);
              }}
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
              onNewChild={(id) => handleAddChild(id)}
              onNewSibling={(id) => handleAddSibling(id, 'after')}
              onRename={(id) => handleStartEdit(id)}
              onOpenDetails={(id) => handleOpenNodeDetails(id)}
              onConnectNode={(id) => handleStartConnect(id)}
              onCopy={(id) => {
                handleCopyNode(id);
              }}
              onCut={(id) => {
                handleCutNode(id);
              }}
              onPaste={(id) => {
                void handlePasteNormal(id);
              }}
              onPasteLinked={(id) => handlePasteLinked(id)}
              onDuplicate={(id) => handleDuplicateNode(id)}
              onToggleCollapse={(id) => handleToggleCollapse(id)}
              onFocusBranch={(id) => {
                const doc = historyRef.current?.present;
                if (!doc) return;
                const canonicalId = resolveCanonicalNodeId(doc.root, id);
                if (focusNodeIdRef.current === canonicalId || canonicalId === doc.root.id) {
                  applyFocusNodeId(null);
                } else {
                  applyFocusNodeId(canonicalId);
                }
              }}
              onJumpToLinkedPeer={handleJumpToLinkedPeer}
              onUnlinkNode={handleUnlinkNode}
              onDelete={(id) => {
                handleDeleteNode(id);
              }}
              onEditRelationshipLabel={(relId) => handleStartEditRelationship(relId)}
              onReverseRelationship={(relId) => handleReverseRelationship(relId)}
              onSetRelationshipDirection={(relId, dir) =>
                handleUpdateRelationship(relId, { direction: dir })
              }
              onResetRelationshipCurve={(relId) =>
                handleUpdateRelationship(relId, { curveOffset: 0 })
              }
              onJumpToNode={(nodeId) => {
                commitActiveEditSync();
                selectAndRevealNode(nodeId);
              }}
              onDeleteRelationship={(relId) => handleDeleteRelationship(relId)}
              onFitToScreen={() => fitToScreen()}
              onResetZoom={() => setCamera((prev) => ({ ...prev, zoom: 1 }))}
              onExpandAll={handleExpandAll}
              onCollapseAll={handleCollapseAll}
              onOpenPalette={handleOpenPalette}
            />
          )}
        </ErrorBoundary>
      ) : (
        <main className="empty-state">
          <div className="empty-card floating-chrome">
            <div className="empty-logo">
              <GitBranch size={26} />
            </div>
            <h1 className="empty-title">
              {activeVault ? `Welcome to ${activeVault.name}` : 'YourMind'}
            </h1>
            <p className="empty-desc">
              {activeVault
                ? 'This vault does not have a mind map open yet. Create your first map inside any folder and press Tab or Return to branch effortlessly.'
                : 'Fast, keyboard-first mind mapping stored directly inside your own local vault folders. Plain .ymind.json files — no AI, no cloud, no sync.'}
            </p>
            <div className="empty-actions">
              {activeVault ? (
                <button
                  id="btn-create-first-map"
                  className="btn-primary"
                  onClick={() => void handleCreateMap(selectedFolderRel, 'Central idea')}
                >
                  <FilePlus size={15} />
                  <span>Create mind map</span>
                </button>
              ) : (
                <button
                  id="btn-open-first-vault"
                  className="btn-primary"
                  onClick={handleOpenVaultModal}
                >
                  <FolderOpen size={15} />
                  <span>Open or create a vault folder</span>
                </button>
              )}
              {activeVault && (
                <button className="btn-secondary" onClick={handleOpenVaultModal}>
                  <FolderOpen size={15} />
                  <span>Switch vault</span>
                </button>
              )}
            </div>
          </div>
        </main>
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
          onOpenMap={(p) => {
            if (latestVaultIdRef.current) void loadMapFromVault(latestVaultIdRef.current, p);
          }}
          onNewMap={() => void handleCreateMap(selectedFolderRel, 'New mind map')}
          onChangeLayout={(layout) => handleUpdateSettings({ layout })}
          onChangeRelationshipStyle={(relationshipStyle: RelationshipStyle) =>
            handleUpdateSettings({ relationshipStyle })
          }
          onStartConnect={() => handleStartConnect(selectedIdRef.current)}
          onChangeTheme={(theme: ThemeId) => handleUpdateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => fitToScreen()}
          onToggleFocus={() => {
            const curDoc = historyRef.current?.present;
            if (!curDoc) return;
            const canonicalSel = resolveCanonicalNodeId(curDoc.root, selectedIdRef.current);
            applyFocusNodeId(
              focusNodeIdRef.current === canonicalSel || canonicalSel === curDoc.root.id
                ? null
                : canonicalSel,
            );
          }}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          onToggleOutline={() => {
            setSidebarOpen(true);
            setSidebarTab((prev) => (prev === 'outline' ? 'vault' : 'outline'));
          }}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleDetails={handleToggleDetails}
          onToggleInspector={handleToggleInspector}
          onOpenExport={handleOpenExport}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenUpdates={handleOpenUpdates}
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
          onCheckNow={() => void handleCheckForUpdates(true)}
          onDownload={() => void handleDownloadUpdate()}
          onRestart={() => void handleRestartToApplyUpdate()}
          onSkipVersion={(ver) => void handleSkipUpdateVersion(ver)}
          onOpenReleaseUrl={(url) => void handleOpenReleaseUrl(url)}
          onToggleAutoCheck={(enabled) => void handleToggleAutoCheckUpdates(enabled)}
          onClose={() => setUpdateModalOpen(false)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
