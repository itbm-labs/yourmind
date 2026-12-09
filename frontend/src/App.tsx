import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus, FolderOpen, GitBranch } from 'lucide-react';
import { backend } from './api/backend';
import { BottomBar } from './components/BottomBar';
import { Canvas, type CameraState } from './components/Canvas';
import { CommandPalette } from './components/CommandPalette';
import { ExportModal } from './components/ExportModal';
import { Inspector } from './components/Inspector';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TopBar } from './components/TopBar';
import { VaultModal } from './components/VaultModal';
import { VaultSidebar } from './components/VaultSidebar';
import { Minimap } from './components/Minimap';
import { parseJsonToMap, parseMarkdownToMap } from './state/exportImport';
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
  indentNode,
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
  SaveStatus,
  ThemeId,
  TreeEntry,
} from './types/mindmap';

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

  // Refs for reliable auto-save flushing
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const latestVaultIdRef = useRef<string>('');
  const latestMapPathRef = useRef<string | null>(null);
  const latestMapRef = useRef<MindMap | null>(null);

  latestVaultIdRef.current = appState?.activeVaultId ?? '';
  latestMapPathRef.current = activeMapPath;
  latestMapRef.current = activeMap;

  const flushSave = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    const vaultId = latestVaultIdRef.current;
    const mapPath = latestMapPathRef.current;
    const doc = latestMapRef.current;
    if (!vaultId || !mapPath || !doc) return;

    dirtyRef.current = false;
    setSaveStatus('saving');
    try {
      await backend.saveMap(vaultId, mapPath, doc);
      setSaveStatus('saved');
    } catch (err) {
      dirtyRef.current = true;
      setSaveStatus('error');
      showToast(err instanceof Error ? err.message : 'Failed to save map');
    }
  }, [showToast]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveStatus('dirty');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 420);
  }, [flushSave]);

  // Effective root respects Focus Mode
  const effectiveRoot = useMemo<MindNode | null>(() => {
    if (!activeMap) return null;
    if (focusNodeId) {
      return findNode(activeMap.root, focusNodeId) ?? activeMap.root;
    }
    return activeMap.root;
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

  // Auto-fit when opening a different map or toggling focus mode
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

  const loadMapFromVault = useCallback(
    async (vaultId: string, relPath: string) => {
      await flushSave();
      try {
        const res = await backend.readMap(vaultId, relPath);
        setActiveMapPath(res.path);
        setHistory(createHistory(res.map));
        setSelectedId(res.map.root.id);
        setEditingId(null);
        setFocusNodeId(null);
        setFindOpen(false);
        setFindQuery('');
        setSaveStatus('saved');
        dirtyRef.current = false;
        const slash = res.path.lastIndexOf('/');
        setSelectedFolderRel(slash > 0 ? res.path.slice(0, slash) : '');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to open map');
      }
    },
    [flushSave, showToast],
  );

  const loadVaultContents = useCallback(
    async (state: AppState, preferredMapPath?: string) => {
      if (!state.activeVaultId) {
        setTree([]);
        setActiveMapPath(null);
        setHistory(null);
        return;
      }
      try {
        const entries = await backend.listTree(state.activeVaultId);
        setTree(entries);
        const target =
          preferredMapPath || state.lastMapPath || findFirstMapPath(entries);
        if (target) {
          try {
            const res = await backend.readMap(state.activeVaultId, target);
            setActiveMapPath(res.path);
            setHistory(createHistory(res.map));
            setSelectedId(res.map.root.id);
            setEditingId(null);
            setFocusNodeId(null);
            setSaveStatus('saved');
            dirtyRef.current = false;
            return;
          } catch {
            // Fall through to first available map if lastMapPath no longer exists
            const fallback = findFirstMapPath(entries);
            if (fallback && fallback !== target) {
              await loadMapFromVault(state.activeVaultId, fallback);
              return;
            }
          }
        }
        setActiveMapPath(null);
        setHistory(null);
      } catch (err) {
        setTree([]);
        showToast(err instanceof Error ? err.message : 'Could not read vault folder');
      }
    },
    [loadMapFromVault, showToast],
  );

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const state = await backend.getState();
        if (cancelled) return;
        setAppState(state);
        if (state.activeVaultId) {
          await loadVaultContents(state);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not connect to YourMind backend');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadVaultContents, showToast]);

  const refreshTree = useCallback(async () => {
    if (!appState?.activeVaultId) return;
    try {
      const entries = await backend.listTree(appState.activeVaultId);
      setTree(entries);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Refresh failed');
    }
  }, [appState?.activeVaultId, showToast]);

  const handleAddVault = async (
    path: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ) => {
    await flushSave();
    await backend.addVault(path, name, createIfMissing, seedSample);
    const nextState = await backend.getState();
    setAppState(nextState);
    await loadVaultContents(nextState);
    showToast('Vault opened');
  };

  const handleSwitchVault = async (vaultId: string) => {
    await flushSave();
    const nextState = await backend.switchVault(vaultId);
    setAppState(nextState);
    await loadVaultContents(nextState);
  };

  const handleRemoveVault = async (vaultId: string) => {
    await flushSave();
    const nextState = await backend.removeVault(vaultId);
    setAppState(nextState);
    await loadVaultContents(nextState);
    showToast('Vault removed from list (files kept on disk)');
  };

  const handleCreateFolder = async (parentRel: string, name: string) => {
    if (!appState?.activeVaultId) return;
    try {
      const created = await backend.createFolder(appState.activeVaultId, parentRel, name);
      setSelectedFolderRel(created);
      await refreshTree();
      showToast(`Created folder “${name}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create folder');
    }
  };

  const handleCreateMap = async (folderRel: string, title: string, initial: MindMap | null = null) => {
    if (!appState?.activeVaultId) return;
    await flushSave();
    try {
      const created = await backend.createMap(appState.activeVaultId, folderRel, title, initial);
      await refreshTree();
      setActiveMapPath(created.path);
      setHistory(createHistory(created.map));
      setSelectedId(created.map.root.id);
      setEditingId(null);
      setFocusNodeId(null);
      setSaveStatus('saved');
      dirtyRef.current = false;
      setSelectedFolderRel(folderRel);
      showToast(`Saved in ${folderRel || 'vault root'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create map');
    }
  };

  const handleRenameEntry = async (relPath: string, newName: string) => {
    if (!appState?.activeVaultId) return;
    await flushSave();
    try {
      const newPath = await backend.renameEntry(appState.activeVaultId, relPath, newName);
      await refreshTree();
      if (activeMapPath === relPath) {
        setActiveMapPath(newPath);
        if (history) {
          const cleanTitle = newPath
            .slice(newPath.lastIndexOf('/') + 1)
            .replace(/\.ymind\.json$/i, '');
          setHistory({
            ...history,
            present: { ...history.present, title: cleanTitle },
          });
        }
      } else if (activeMapPath && activeMapPath.startsWith(relPath + '/')) {
        setActiveMapPath(newPath + activeMapPath.slice(relPath.length));
      }
      if (selectedFolderRel === relPath) {
        setSelectedFolderRel(newPath);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Rename failed');
    }
  };

  const handleMoveEntry = async (sourceRel: string, targetFolderRel: string) => {
    if (!appState?.activeVaultId) return;
    await flushSave();
    try {
      const newPath = await backend.moveEntry(
        appState.activeVaultId,
        sourceRel,
        targetFolderRel,
      );
      await refreshTree();
      if (activeMapPath === sourceRel) {
        setActiveMapPath(newPath);
      } else if (activeMapPath && activeMapPath.startsWith(sourceRel + '/')) {
        setActiveMapPath(newPath + activeMapPath.slice(sourceRel.length));
      }
      showToast(`Moved to ${targetFolderRel || 'vault root'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Move failed');
    }
  };

  const handleDuplicateMap = async (relPath: string) => {
    if (!appState?.activeVaultId) return;
    await flushSave();
    try {
      const dup = await backend.duplicateMap(appState.activeVaultId, relPath);
      await refreshTree();
      setActiveMapPath(dup.path);
      setHistory(createHistory(dup.map));
      setSelectedId(dup.map.root.id);
      setFocusNodeId(null);
      showToast(`Duplicated as “${dup.map.title}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Duplicate failed');
    }
  };

  const handleDeleteEntry = async (relPath: string, isDir: boolean, label: string) => {
    if (!appState?.activeVaultId) return;
    const confirmed = window.confirm(
      isDir
        ? `Delete folder “${label}” and all maps inside it from disk?`
        : `Delete mind map “${label}” from disk?`,
    );
    if (!confirmed) return;
    await flushSave();
    try {
      await backend.deleteEntry(appState.activeVaultId, relPath);
      const entries = await backend.listTree(appState.activeVaultId);
      setTree(entries);
      if (
        activeMapPath === relPath ||
        (activeMapPath && activeMapPath.startsWith(relPath + '/'))
      ) {
        const nextMap = findFirstMapPath(entries);
        if (nextMap) {
          await loadMapFromVault(appState.activeVaultId, nextMap);
        } else {
          setActiveMapPath(null);
          setHistory(null);
        }
      }
      showToast(`Deleted “${label}”`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleImportFile = async (file: File, folderRel: string) => {
    if (!appState?.activeVaultId) return;
    try {
      const text = await file.text();
      const baseTitle = file.name.replace(/\.(ymind\.json|json|md|markdown)$/i, '');
      const imported = file.name.toLowerCase().endsWith('.json')
        ? parseJsonToMap(text, baseTitle)
        : parseMarkdownToMap(text, baseTitle);
      await handleCreateMap(folderRel, imported.title || baseTitle, imported);
      showToast(`Imported “${imported.title}” into ${folderRel || 'vault root'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed');
    }
  };

  // --- Mind Map Mutation Helpers (with Undo/Redo & Auto-save) ---

  const commitMapMutation = useCallback(
    (mutator: (prev: MindMap) => MindMap) => {
      setHistory((prev) => {
        if (!prev) return prev;
        const next = mutator(prev.present);
        if (next === prev.present) return prev;
        return pushHistory(prev, next);
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  const handleUndo = useCallback(() => {
    setEditingId(null);
    setHistory((prev) => {
      if (!prev || prev.past.length === 0) return prev;
      return undoHistory(prev);
    });
    scheduleSave();
  }, [scheduleSave]);

  const handleRedo = useCallback(() => {
    setEditingId(null);
    setHistory((prev) => {
      if (!prev || prev.future.length === 0) return prev;
      return redoHistory(prev);
    });
    scheduleSave();
  }, [scheduleSave]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<MapSettings>) => {
      commitMapMutation((doc) => ({
        ...doc,
        settings: { ...doc.settings, ...patch },
      }));
    },
    [commitMapMutation],
  );

  const handleUpdateNode = useCallback(
    (nodeId: string, patch: Partial<MindNode>) => {
      commitMapMutation((doc) => ({
        ...doc,
        root: updateNode(doc.root, nodeId, patch),
      }));
    },
    [commitMapMutation],
  );

  const handleAddChild = useCallback(
    (parentId: string) => {
      if (!activeMap) return;
      const { root, newNodeId } = addChildNode(activeMap.root, parentId, '');
      setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root }) : prev));
      scheduleSave();
      setSelectedId(newNodeId);
      setEditingId(newNodeId);
      setEditingDraft('');
      setIsNewEditingNode(true);
    },
    [activeMap, scheduleSave],
  );

  const handleAddSibling = useCallback(
    (targetId: string, position: 'after' | 'before' = 'after') => {
      if (!activeMap) return;
      const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;
      if (targetId === rootBoundary) {
        handleAddChild(targetId);
        return;
      }
      const { root, newNodeId } = addSiblingNode(activeMap.root, targetId, position, '');
      setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root }) : prev));
      scheduleSave();
      setSelectedId(newNodeId);
      setEditingId(newNodeId);
      setEditingDraft('');
      setIsNewEditingNode(true);
    },
    [activeMap, effectiveRoot?.id, handleAddChild, scheduleSave],
  );

  const handleStartEdit = useCallback(
    (id: string, initialText?: string) => {
      if (!activeMap) return;
      const node = findNode(activeMap.root, id);
      if (!node) return;
      setSelectedId(id);
      setEditingId(id);
      setEditingDraft(initialText !== undefined ? initialText : node.text);
      setIsNewEditingNode(false);
    },
    [activeMap],
  );

  // Fluid inline Tab & Return commit choreography!
  const handleCommitEdit = useCallback(
    (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => {
      if (!activeMap || !editingId) return;
      const targetId = editingId;
      const trimmed = editingDraft.trim();
      const cleaned = editingDraft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
      const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;

      // Pressing Enter or Esc or clicking away on a brand-new empty placeholder discards it cleanly.
      if (trimmed === '' && isNewEditingNode) {
        const { root, fallbackSelectionId } = deleteNode(activeMap.root, targetId);
        setHistory((prev) => (prev ? { ...prev, present: { ...prev.present, root } } : prev));
        scheduleSave();
        setEditingId(null);
        setIsNewEditingNode(false);
        setSelectedId(fallbackSelectionId);
        return;
      }

      // Commit the edited text first (preserve existing text if cleared accidentally on non-new node)
      const currentNode = findNode(activeMap.root, targetId);
      const finalText = trimmed === '' ? currentNode?.text ?? 'Idea' : cleaned;
      let nextRoot = activeMap.root;
      if (currentNode && currentNode.text !== finalText) {
        nextRoot = updateNode(activeMap.root, targetId, { text: finalText });
      }

      if (action === 'tab-child') {
        const { root: withChild, newNodeId } = addChildNode(nextRoot, targetId, '');
        setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root: withChild }) : prev));
        scheduleSave();
        setSelectedId(newNodeId);
        setEditingId(newNodeId);
        setEditingDraft('');
        setIsNewEditingNode(true);
        return;
      }

      if (action === 'enter-sibling') {
        // On root node, pressing Return commits and finishes editing cleanly.
        if (targetId === rootBoundary) {
          if (nextRoot !== activeMap.root) {
            setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root: nextRoot }) : prev));
            scheduleSave();
          }
          setEditingId(null);
          setIsNewEditingNode(false);
          return;
        }
        const { root: withSibling, newNodeId } = addSiblingNode(nextRoot, targetId, 'after', '');
        setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root: withSibling }) : prev));
        scheduleSave();
        setSelectedId(newNodeId);
        setEditingId(newNodeId);
        setEditingDraft('');
        setIsNewEditingNode(true);
        return;
      }

      // 'stay' or 'cancel'
      if (nextRoot !== activeMap.root) {
        setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root: nextRoot }) : prev));
        scheduleSave();
      }
      setEditingId(null);
      setIsNewEditingNode(false);
    },
    [activeMap, editingId, editingDraft, isNewEditingNode, effectiveRoot?.id, scheduleSave],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (!activeMap) return;
      const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;
      if (nodeId === activeMap.root.id || nodeId === rootBoundary) return;
      const { root, fallbackSelectionId } = deleteNode(activeMap.root, nodeId);
      setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root }) : prev));
      scheduleSave();
      setSelectedId(fallbackSelectionId);
      setEditingId(null);
    },
    [activeMap, effectiveRoot?.id, scheduleSave],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      if (!activeMap || nodeId === activeMap.root.id) return;
      const { root, newNodeId } = duplicateBranch(activeMap.root, nodeId);
      setHistory((prev) => (prev ? pushHistory(prev, { ...prev.present, root }) : prev));
      scheduleSave();
      setSelectedId(newNodeId);
    },
    [activeMap, scheduleSave],
  );

  const handleToggleCollapse = useCallback(
    (nodeId: string) => {
      commitMapMutation((doc) => ({
        ...doc,
        root: toggleCollapseNode(doc.root, nodeId),
      }));
    },
    [commitMapMutation],
  );

  const handleReparentNode = useCallback(
    (dragId: string, targetParentId: string) => {
      commitMapMutation((doc) => ({
        ...doc,
        root: reparentNode(doc.root, dragId, targetParentId),
      }));
      setSelectedId(dragId);
    },
    [commitMapMutation],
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

  const jumpToMatch = useCallback(
    (index: number) => {
      if (!activeMap || findMatches.length === 0) return;
      const wrapped = ((index % findMatches.length) + findMatches.length) % findMatches.length;
      setFindIndex(wrapped);
      const id = findMatches[wrapped];
      // Expand collapsed ancestors if needed
      const expanded = expandPathToNode(activeMap.root, id);
      if (expanded !== activeMap.root) {
        setHistory((prev) => (prev ? { ...prev, present: { ...prev.present, root: expanded } } : prev));
      }
      setSelectedId(id);
    },
    [activeMap, findMatches],
  );

  useEffect(() => {
    if (findMatches.length > 0) {
      setFindIndex(0);
      setSelectedId(findMatches[0]);
    }
  }, [findMatches]);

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
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      // Global shortcuts that work even outside canvas
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flushSave();
        showToast('Saved to vault');
        return;
      }

      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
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

      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setInspectorOpen((v) => !v);
        return;
      }

      if (mod && e.key.toLowerCase() === 'e' && activeMap) {
        e.preventDefault();
        setExportOpen(true);
        return;
      }

      if (mod && e.key.toLowerCase() === 'f' && activeMap) {
        e.preventDefault();
        setFindOpen(true);
        return;
      }

      // Stop here if a modal is open or user is typing in any input/textarea
      if (
        vaultModalOpen ||
        paletteOpen ||
        exportOpen ||
        shortcutsOpen ||
        isInputFocused ||
        editingId !== null
      ) {
        if (e.key === 'Escape') {
          setVaultModalOpen(false);
          setPaletteOpen(false);
          setExportOpen(false);
          setShortcutsOpen(false);
        }
        return;
      }

      if (!activeMap || !layoutResult) return;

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
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      // Focus selected branch
      if (mod && e.key === '.') {
        e.preventDefault();
        if (focusNodeId === selectedId || selectedId === activeMap.root.id) {
          setFocusNodeId(null);
        } else {
          setFocusNodeId(selectedId);
        }
        return;
      }

      // Duplicate branch
      if (mod && e.key.toLowerCase() === 'd') {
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
        const rootId = effectiveRoot?.id ?? activeMap.root.id;
        setSelectedId(rootId);
        fitToScreen();
        return;
      }

      if (e.key === 'Escape' && focusNodeId) {
        e.preventDefault();
        setFocusNodeId(null);
        return;
      }

      // Alt + Arrows: restructure tree (reorder / indent / outdent)
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        commitMapMutation((doc) => ({
          ...doc,
          root: reorderSibling(doc.root, selectedId, e.key === 'ArrowUp' ? -1 : 1),
        }));
        return;
      }

      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        commitMapMutation((doc) => ({
          ...doc,
          root: indentNode(doc.root, selectedId),
        }));
        return;
      }

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        commitMapMutation((doc) => ({
          ...doc,
          root: outdentNode(doc.root, selectedId),
        }));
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
        if (nextId) setSelectedId(nextId);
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
    effectiveRoot?.id,
    sidebarOpen,
    sidebarTab,
    vaultModalOpen,
    paletteOpen,
    exportOpen,
    shortcutsOpen,
    flushSave,
    showToast,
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
        onRenameMapTitle={(newTitle) => {
          if (activeMapPath) {
            void handleRenameEntry(activeMapPath, newTitle);
          }
        }}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onChangeLayout={(layout: LayoutType) => handleUpdateSettings({ layout })}
        onOpenFind={() => setFindOpen(true)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onCycleColorMode={() => void handleCycleColorMode()}
        onOpenExport={() => setExportOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenVaultModal={() => setVaultModalOpen(true)}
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
          onOpenVaultModal={() => setVaultModalOpen(true)}
          onRefreshTree={() => void refreshTree()}
          onOpenMap={(p) => {
            if (appState?.activeVaultId) {
              void loadMapFromVault(appState.activeVaultId, p);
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
            if (activeMap) {
              const expanded = expandPathToNode(activeMap.root, id);
              if (expanded !== activeMap.root) {
                setHistory((prev) =>
                  prev ? { ...prev, present: { ...prev.present, root: expanded } } : prev,
                );
              }
            }
            setSelectedId(id);
          }}
          onDoubleClickNode={(id) => handleStartEdit(id)}
          onToggleNodeCollapse={handleToggleCollapse}
        />
      )}

      {/* Main Canvas or Empty Vault Screen */}
      {activeMap && layoutResult ? (
        <>
          <Canvas
            map={activeMap}
            layoutResult={layoutResult}
            isDark={isDark}
            camera={camera}
            onCameraChange={setCamera}
            selectedId={selectedId}
            editingId={editingId}
            editingDraft={editingDraft}
            isNewEditingNode={isNewEditingNode}
            focusNodeId={focusNodeId}
            findOpen={findOpen}
            findQuery={findQuery}
            findMatches={findMatches}
            findIndex={findIndex}
            onSelectNode={setSelectedId}
            onStartEdit={handleStartEdit}
            onEditingDraftChange={setEditingDraft}
            onCommitEdit={handleCommitEdit}
            onToggleCollapse={handleToggleCollapse}
            onReparentNode={handleReparentNode}
            onFocusNode={setFocusNodeId}
            onFindQueryChange={setFindQuery}
            onFindStep={(delta) => jumpToMatch(findIndex + delta)}
            onCloseFind={() => {
              setFindOpen(false);
              setFindQuery('');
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
            onAddChild={() => handleAddChild(selectedId)}
            onAddSibling={() => handleAddSibling(selectedId, 'after')}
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
              onUpdateNode={(patch) => handleUpdateNode(selectedId, patch)}
              onUpdateSettings={handleUpdateSettings}
              onFocusNode={setFocusNodeId}
              onToggleCollapse={handleToggleCollapse}
              onDuplicateNode={handleDuplicateNode}
              onDeleteNode={handleDeleteNode}
              onClose={() => setInspectorOpen(false)}
            />
          )}
        </>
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
                  onClick={() => setVaultModalOpen(true)}
                >
                  <FolderOpen size={15} />
                  <span>Open or create a vault folder</span>
                </button>
              )}
              {activeVault && (
                <button className="btn-secondary" onClick={() => setVaultModalOpen(true)}>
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
          onSwitchVault={handleSwitchVault}
          onRemoveVault={handleRemoveVault}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          tree={tree}
          hasOpenMap={Boolean(activeMap)}
          onClose={() => setPaletteOpen(false)}
          onOpenMap={(p) => {
            if (appState?.activeVaultId) void loadMapFromVault(appState.activeVaultId, p);
          }}
          onNewMap={() => void handleCreateMap(selectedFolderRel, 'New mind map')}
          onChangeLayout={(layout) => handleUpdateSettings({ layout })}
          onChangeTheme={(theme: ThemeId) => handleUpdateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => fitToScreen()}
          onToggleFocus={() => {
            if (!activeMap) return;
            setFocusNodeId((prev) =>
              prev === selectedId || selectedId === activeMap.root.id ? null : selectedId,
            );
          }}
          onToggleOutline={() => {
            setSidebarOpen(true);
            setSidebarTab((prev) => (prev === 'outline' ? 'vault' : 'outline'));
          }}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onOpenExport={() => setExportOpen(true)}
          onOpenVaultModal={() => setVaultModalOpen(true)}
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
