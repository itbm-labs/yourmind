import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus, FolderOpen, GitBranch } from 'lucide-react';
import { backend } from './api/backend';
import { BottomBar } from './components/BottomBar';
import { Canvas, type CameraState } from './components/Canvas';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExportModal } from './components/ExportModal';
import { Inspector } from './components/Inspector';
import { Minimap } from './components/Minimap';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TopBar } from './components/TopBar';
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
import { computeLayout, findSpatialNeighbor } from './state/layoutEngine';
import {
  addChildNode,
  addSiblingNode,
  deleteNode,
  duplicateBranch,
  expandPathToNode,
  findNode,
  findParent,
  indentNode,
  isDescendant,
  outdentNode,
  reparentNode,
  reorderSibling,
  searchNodes,
  toggleCollapseNode,
  updateNode,
} from './state/treeOps';
import type {
  AppState,
  ColorMode,
  LayoutType,
  MapSettings,
  MindMap,
  MindNode,
  OpenMapResponse,
  SaveStatus,
  ThemeId,
  TreeEntry,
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
    return findNode(map.root, focusId) ?? map.root;
  }
  return map.root;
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
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Canvas interaction state
  const [selectedId, setSelectedId] = useState<string>('root');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [editingSelectAll, setEditingSelectAll] = useState<boolean>(false);
  const [isNewEditingNode, setIsNewEditingNode] = useState(false);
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
  const focusNodeIdRef = useRef<string | null>(null);
  const editingSessionRef = useRef<EditingSession | null>(null);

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

  const applySelectedId = useCallback((id: string) => {
    selectedIdRef.current = id;
    setSelectedId(id);
  }, []);

  const applyFocusNodeId = useCallback((id: string | null) => {
    focusNodeIdRef.current = id;
    setFocusNodeId(id);
  }, []);

  const clearEditingState = useCallback(() => {
    editingSessionRef.current = null;
    setEditingId(null);
    setEditingDraft('');
    setEditingSelectAll(false);
    setIsNewEditingNode(false);
  }, []);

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
      const trimmed = session.draft.trim();
      const cleaned = session.draft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
      const effRoot = resolveEffectiveRootNode(activeDoc, focusNodeIdRef.current);
      const rootBoundary = effRoot.id;

      // Cancel: revert edits cleanly without pushing history, destroying redo future, or saving
      if (action === 'cancel') {
        if (session.isNew) {
          if (session.baseHistory) {
            applyHistory(session.baseHistory);
            const fallback = findNode(session.baseHistory.present.root, session.fallbackSelectionId)
              ? session.fallbackSelectionId
              : session.baseHistory.present.root.id;
            applySelectedId(fallback);
          } else {
            const { root, fallbackSelectionId } = deleteNode(
              activeDoc.root,
              targetId,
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
          const fallback = findNode(session.baseHistory.present.root, session.fallbackSelectionId)
            ? session.fallbackSelectionId
            : session.baseHistory.present.root.id;
          applySelectedId(fallback);
        } else {
          const { root, fallbackSelectionId } = deleteNode(
            activeDoc.root,
            targetId,
            activeDoc.settings.layout,
          );
          applyHistory({ ...prevHist, present: { ...activeDoc, root } });
          applySelectedId(fallbackSelectionId);
        }
        clearEditingState();
        return;
      }

      // Commit edited text (preserve existing text if cleared accidentally on an existing node)
      const currentNode = findNode(activeDoc.root, targetId);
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
          ? updateNode(activeDoc.root, targetId, { text: finalText })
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
        const childRes = addChildNode(committedHist.present.root, targetId, '');
        if (!childRes.added || !childRes.newNodeId) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        const placeholderDoc: MindMap = { ...committedHist.present, root: childRes.root };
        applyHistory({
          past: committedHist.past,
          present: placeholderDoc,
          future: committedHist.future,
        });
        editingSessionRef.current = {
          id: childRes.newNodeId,
          draft: '',
          isNew: true,
          baseHistory: committedHist,
          fallbackSelectionId: targetId,
        };
        applySelectedId(childRes.newNodeId);
        setEditingId(childRes.newNodeId);
        setEditingDraft('');
        setEditingSelectAll(false);
        setIsNewEditingNode(true);
        return;
      }

      if (action === 'enter-sibling') {
        // On root boundary, pressing Return commits and finishes editing cleanly.
        if (targetId === rootBoundary) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        const sibRes = addSiblingNode(
          committedHist.present.root,
          targetId,
          'after',
          '',
          committedHist.present.settings.layout,
        );
        if (sibRes.root === committedHist.present.root || !sibRes.newNodeId) {
          if (didMutate) applyHistory(committedHist);
          clearEditingState();
          return;
        }
        const placeholderDoc: MindMap = { ...committedHist.present, root: sibRes.root };
        applyHistory({
          past: committedHist.past,
          present: placeholderDoc,
          future: committedHist.future,
        });
        editingSessionRef.current = {
          id: sibRes.newNodeId,
          draft: '',
          isNew: true,
          baseHistory: committedHist,
          fallbackSelectionId: targetId,
        };
        applySelectedId(sibRes.newNodeId);
        setEditingId(sibRes.newNodeId);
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

  const commitActiveEditSync = useCallback(() => {
    if (editingSessionRef.current) {
      handleCommitEdit('stay');
    }
  }, [handleCommitEdit]);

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
      const vaultId = latestVaultIdRef.current;
      const mapPath = latestMapPathRef.current;
      const session = editingSessionRef.current;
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
        const node = findNode(curHist.present.root, session.id);
        if (node && trimmed !== '' && (session.isNew || node.text !== cleaned)) {
          unloadDoc = {
            ...curHist.present,
            root: updateNode(curHist.present.root, session.id, { text: cleaned }),
          };
          unloadKey = `edit::${vaultId}::${mapPath}::${session.id}::${cleaned}`;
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
    return computeLayout(effectiveRoot, activeMap.settings, isDark);
  }, [activeMap, effectiveRoot, isDark]);

  // Fit current map cleanly into available canvas area
  const fitToScreen = useCallback(
    (overrideLayout = layoutResult) => {
      if (!overrideLayout) return;
      const leftPad = sidebarOpen ? 304 : 36;
      const rightPad = inspectorOpen ? 316 : 36;
      const topPad = 82;
      const bottomPad = 82;

      const availW = Math.max(280, viewportSize.width - leftPad - rightPad);
      const availH = Math.max(220, viewportSize.height - topPad - bottomPad);

      const contentW = Math.max(120, overrideLayout.bounds.width + 80);
      const contentH = Math.max(90, overrideLayout.bounds.height + 80);

      const zoom = Math.min(1.25, Math.max(0.35, Math.min(availW / contentW, availH / contentH)));
      const contentMidX = (overrideLayout.bounds.minX + overrideLayout.bounds.maxX) / 2;
      const contentMidY = (overrideLayout.bounds.minY + overrideLayout.bounds.maxY) / 2;

      const targetCenterX = leftPad + availW / 2;
      const targetCenterY = topPad + availH / 2;

      setCamera({
        zoom,
        x: targetCenterX - contentMidX * zoom,
        y: targetCenterY - contentMidY * zoom,
      });
    },
    [layoutResult, sidebarOpen, inspectorOpen, viewportSize],
  );

  // Smoothly pan camera if a newly selected/edited node falls outside comfortable margins
  const ensureNodeVisible = useCallback(
    (nodeId: string, currentLayout = layoutResult) => {
      if (!currentLayout) return;
      const pos = currentLayout.nodeMap.get(nodeId);
      if (!pos) return;

      const leftMargin = sidebarOpen ? 304 : 44;
      const rightMargin = inspectorOpen ? 316 : 44;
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
    [layoutResult, sidebarOpen, inspectorOpen, viewportSize],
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
    clearEditingState();
    applyFocusNodeId(null);
    setFindOpen(false);
    setFindQuery('');
    setFindIndex(0);
    resetSaveState('', null);
  }, [
    applyActiveMapPath,
    applyFocusNodeId,
    applyHistory,
    applySelectedId,
    clearEditingState,
    resetSaveState,
  ]);

  const openNormalisedMap = useCallback(
    (vaultId: string, res: OpenMapResponse, overrideFolderRel?: string) => {
      const normalised = normaliseMindMap(res.map, extractTitleFromPath(res.path));
      applyActiveMapPath(res.path);
      applyHistory(createHistory(normalised));
      applySelectedId(normalised.root.id);
      clearEditingState();
      applyFocusNodeId(null);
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
      applyFocusNodeId,
      applyHistory,
      applySelectedId,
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

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const state = await backend.getState();
        if (cancelled) return;
        latestVaultIdRef.current = state.activeVaultId ?? '';
        setAppState(state);
        if (state.activeVaultId) {
          await loadVaultContents(state);
        }
      } catch (err) {
        if (cancelled) return;
        showToast(err instanceof Error ? err.message : 'Could not connect to YourMind backend');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadVaultContents, showToast]);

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
      if (editingSessionRef.current) {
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
      if (!findNode(nextEffRoot, selectedIdRef.current)) {
        applySelectedId(nextEffRoot.id);
      }
    },
    [applyFocusNodeId, applySelectedId],
  );

  const handleUndo = useCallback(() => {
    if (editingSessionRef.current) {
      commitActiveEditSync();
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
    if (editingSessionRef.current) {
      commitActiveEditSync();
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
    (nodeId: string, patch: Partial<MindNode>) => {
      commitMapMutation((doc) => {
        const nextRoot = updateNode(doc.root, nodeId, patch);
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
      const targetParentId = parentId ?? selectedIdRef.current;
      const currentDoc = prevHist.present;
      if (!findNode(currentDoc.root, targetParentId)) return;

      const res = addChildNode(currentDoc.root, targetParentId, '');
      if (!res.added || !res.newNodeId || res.root === currentDoc.root) return;

      const placeholderDoc: MindMap = { ...currentDoc, root: res.root };
      applyHistory({
        past: prevHist.past,
        present: placeholderDoc,
        future: prevHist.future,
      });
      editingSessionRef.current = {
        id: res.newNodeId,
        draft: '',
        isNew: true,
        baseHistory: prevHist,
        fallbackSelectionId: targetParentId,
      };
      applySelectedId(res.newNodeId);
      setEditingId(res.newNodeId);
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
      if (resolvedTargetId === effRoot.id) {
        handleAddChild(resolvedTargetId);
        return;
      }
      if (!findNode(currentDoc.root, resolvedTargetId)) return;

      const res = addSiblingNode(
        currentDoc.root,
        resolvedTargetId,
        position,
        '',
        currentDoc.settings.layout,
      );
      if (!res.newNodeId || res.root === currentDoc.root) return;

      const placeholderDoc: MindMap = { ...currentDoc, root: res.root };
      applyHistory({
        past: prevHist.past,
        present: placeholderDoc,
        future: prevHist.future,
      });
      editingSessionRef.current = {
        id: res.newNodeId,
        draft: '',
        isNew: true,
        baseHistory: prevHist,
        fallbackSelectionId: resolvedTargetId,
      };
      applySelectedId(res.newNodeId);
      setEditingId(res.newNodeId);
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
      const node = findNode(currentDoc.root, id);
      if (!node) return;
      const draft = initialText !== undefined ? initialText : node.text;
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
    (nodeId: string) => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      if (nodeId === currentDoc.root.id || nodeId === effRoot.id) return;

      const { root, fallbackSelectionId } = deleteNode(
        currentDoc.root,
        nodeId,
        currentDoc.settings.layout,
      );
      if (root === currentDoc.root) return;

      const nextHist = pushHistory(prevHist, { ...currentDoc, root });
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedId(fallbackSelectionId);
      clearEditingState();
    },
    [applyHistory, applySelectedId, clearEditingState, commitActiveEditSync, scheduleSave],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      commitActiveEditSync();
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;
      const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
      if (nodeId === currentDoc.root.id || nodeId === effRoot.id) return;

      const { root, newNodeId } = duplicateBranch(currentDoc.root, nodeId);
      if (root === currentDoc.root) return;

      const nextHist = pushHistory(prevHist, { ...currentDoc, root });
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
      applySelectedId(newNodeId);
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
      const toggled = findNode(nextDoc.root, nodeId);
      if (
        toggled?.collapsed &&
        selectedIdRef.current !== nodeId &&
        isDescendant(toggled, selectedIdRef.current)
      ) {
        const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
        if (findNode(effRoot, nodeId)) {
          applySelectedId(nodeId);
        }
      }
    },
    [applySelectedId, commitMapMutation],
  );

  const handleReparentNode = useCallback(
    (dragId: string, targetParentId: string) => {
      const changed = commitMapMutation((doc) => {
        const nextRoot = reparentNode(doc.root, dragId, targetParentId);
        if (nextRoot === doc.root) return doc;
        return {
          ...doc,
          root: nextRoot,
        };
      });
      if (changed) {
        applySelectedId(dragId);
      }
    },
    [applySelectedId, commitMapMutation],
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

  const selectAndRevealNode = useCallback(
    (id: string) => {
      const prevHist = historyRef.current;
      if (!prevHist) return;
      const currentDoc = prevHist.present;

      if (focusNodeIdRef.current) {
        const focusedNode = findNode(currentDoc.root, focusNodeIdRef.current);
        if (!focusedNode || !findNode(focusedNode, id)) {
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
    if (historyRef.current?.present) {
      setExportOpen(true);
    }
  }, [commitActiveEditSync]);

  const handleOpenFind = useCallback(() => {
    commitActiveEditSync();
    if (historyRef.current?.present) {
      setFindOpen(true);
    }
  }, [commitActiveEditSync]);

  const handleOpenPalette = useCallback(() => {
    commitActiveEditSync();
    setPaletteOpen(true);
  }, [commitActiveEditSync]);

  const handleOpenVaultModal = useCallback(() => {
    commitActiveEditSync();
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

  // --- Global Keyboard Shortcuts ---
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      const mod = e.metaKey || e.ctrlKey;
      const lowerKey = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      const anyModalOpen = vaultModalOpen || paletteOpen || exportOpen || shortcutsOpen;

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

      if (mod && !e.altKey && lowerKey === 'b' && !anyModalOpen) {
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

      if (mod && !e.altKey && lowerKey === 'i' && !anyModalOpen) {
        e.preventDefault();
        setInspectorOpen((v) => !v);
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
        if (anyModalOpen) {
          e.preventDefault();
          setVaultModalOpen(false);
          setPaletteOpen(false);
          setExportOpen(false);
          setShortcutsOpen(false);
          return;
        }
        if (editingId !== null || editingSessionRef.current !== null) {
          e.preventDefault();
          handleCommitEdit('cancel');
          clearEditingState();
          return;
        }
        if (findOpen) {
          e.preventDefault();
          setFindOpen(false);
          setFindQuery('');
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
      if (anyModalOpen || isInputFocused || editingId !== null) {
        return;
      }

      if (!activeMap || !layoutResult) return;

      const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;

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

      // Focus selected branch
      if (mod && e.key === '.') {
        e.preventDefault();
        if (focusNodeId === selectedId || selectedId === activeMap.root.id) {
          applyFocusNodeId(null);
        } else {
          applyFocusNodeId(selectedId);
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

      if (e.key === 'Enter') {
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
        if (selectedId === rootBoundary) return;
        const delta: -1 | 1 = e.key === 'ArrowUp' ? -1 : 1;
        commitMapMutation((doc) => {
          const nextRoot = reorderSibling(doc.root, selectedId, delta, doc.settings.layout);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        return;
      }

      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        if (selectedId === rootBoundary) return;
        commitMapMutation((doc) => {
          const nextRoot = indentNode(doc.root, selectedId, doc.settings.layout);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        return;
      }

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (selectedId === rootBoundary) return;
        if (focusNodeId && effectiveRoot) {
          const parentInfo = findParent(effectiveRoot, selectedId);
          if (!parentInfo || parentInfo.parent.id === rootBoundary) return;
        }
        commitMapMutation((doc) => {
          const nextRoot = outdentNode(doc.root, selectedId);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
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
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeMap,
    layoutResult,
    selectedId,
    editingId,
    focusNodeId,
    effectiveRoot,
    findOpen,
    sidebarOpen,
    sidebarTab,
    vaultModalOpen,
    paletteOpen,
    exportOpen,
    shortcutsOpen,
    handleManualSave,
    handleOpenExport,
    handleOpenFind,
    handleOpenPalette,
    handleCommitEdit,
    clearEditingState,
    applyFocusNodeId,
    applySelectedId,
    fitToScreen,
    handleUndo,
    handleRedo,
    handleDuplicateNode,
    handleAddChild,
    handleAddSibling,
    handleStartEdit,
    handleToggleCollapse,
    handleDeleteNode,
    commitMapMutation,
  ]);

  const selectedPositioned = layoutResult?.nodeMap.get(selectedId) ?? null;
  const selectedNode = useMemo(() => {
    if (!activeMap) return null;
    return findNode(activeMap.root, selectedId) ?? activeMap.root;
  }, [activeMap, selectedId]);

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
        hasOpenMap={Boolean(activeMap)}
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
          setShortcutsOpen(true);
        }}
        onOpenVaultModal={handleOpenVaultModal}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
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
            editingId={editingId}
            editingDraft={editingDraft}
            editingSelectAll={editingSelectAll}
            isNewEditingNode={isNewEditingNode}
            focusNodeId={focusNodeId}
            findOpen={findOpen}
            findQuery={findQuery}
            findMatches={findMatches}
            findIndex={clampedFindIndex}
            onSelectNode={applySelectedId}
            onStartEdit={handleStartEdit}
            onEditingDraftChange={handleEditingDraftChange}
            onCommitEdit={handleCommitEdit}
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
            sidebarOpen={sidebarOpen}
            inspectorOpen={inspectorOpen}
            onAddChild={() => handleAddChild()}
            onAddSibling={() => handleAddSibling(undefined, 'after')}
            onZoomIn={() => handleZoomBy(1.18)}
            onZoomOut={() => handleZoomBy(1 / 1.18)}
            onResetZoom={() => setCamera((prev) => ({ ...prev, zoom: 1 }))}
            onFitToScreen={() => fitToScreen()}
          />

          {inspectorOpen && activeMapPath && (
            <Inspector
              map={activeMap}
              mapPath={activeMapPath}
              selectedNode={selectedNode}
              selectedDepth={selectedPositioned?.depth ?? 0}
              isDark={isDark}
              focusNodeId={focusNodeId}
              rootBoundaryId={effectiveRoot?.id ?? activeMap.root.id}
              onUpdateNode={(patch) => handleUpdateNode(selectedIdRef.current, patch)}
              onUpdateSettings={handleUpdateSettings}
              onFocusNode={applyFocusNodeId}
              onToggleCollapse={handleToggleCollapse}
              onDuplicateNode={handleDuplicateNode}
              onDeleteNode={handleDeleteNode}
              onClose={() => setInspectorOpen(false)}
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
          onChangeTheme={(theme: ThemeId) => handleUpdateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => fitToScreen()}
          onToggleFocus={() => {
            const curDoc = historyRef.current?.present;
            if (!curDoc) return;
            const curSel = selectedIdRef.current;
            applyFocusNodeId(
              focusNodeIdRef.current === curSel || curSel === curDoc.root.id ? null : curSel,
            );
          }}
          onToggleOutline={() => {
            setSidebarOpen(true);
            setSidebarTab((prev) => (prev === 'outline' ? 'vault' : 'outline'));
          }}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onOpenExport={handleOpenExport}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenShortcuts={() => setShortcutsOpen(true)}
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

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
