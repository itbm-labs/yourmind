import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Blocks, FilePlus, FolderOpen, GitBranch, X } from 'lucide-react';
import { backend } from './api/backend';
import type { EditorHost } from './api/editorHost';
import { CommandPalette } from './components/CommandPalette';
import {
  MindMapEditor,
  type DesktopTopBarConfig,
  type MindMapEditorHandle,
} from './components/MindMapEditor';
import { ObsidianModal } from './components/ObsidianModal';
import { UpdateModal } from './components/UpdateModal';
import { VaultModal } from './components/VaultModal';
import { VaultSidebar } from './components/VaultSidebar';
import {
  normaliseMindMap,
  parseJsonToMap,
  parseMarkdownToMap,
} from './state/exportImport';
import { extractTitleFromPath } from './state/schemaVersion';
import type {
  AppState,
  ColorMode,
  MindMap,
  ObsidianStatus,
  OpenMapResponse,
  ThemeId,
  TreeEntry,
  UpdateStatus,
  VersionCheck,
} from './types/mindmap';

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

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

interface LoadedMapState {
  docKey: string;
  path: string;
  map: MindMap;
  compatibility: VersionCheck | null;
}

export default function App() {
  // Vault & backend state
  const [appState, setAppState] = useState<AppState | null>(null);
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [loadedMap, setLoadedMap] = useState<LoadedMapState | null>(null);
  const [liveOutlineMap, setLiveOutlineMap] = useState<MindMap | null>(null);
  const [liveSelectedId, setLiveSelectedId] = useState<string>('root');
  const [selectedFolderRel, setSelectedFolderRel] = useState<string>('');

  // Desktop UI chrome & modal state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'vault' | 'outline'>('vault');
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [obsidianModalOpen, setObsidianModalOpen] = useState(false);
  const [obsidianLoading, setObsidianLoading] = useState(false);
  const [obsidianStatus, setObsidianStatus] = useState<ObsidianStatus | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    state: 'idle',
    currentVersion: '0.0.0-dev',
    canAutoInstall: false,
  });
  const [toast, setToast] = useState<string | null>(null);

  // Refs
  const editorRef = useRef<MindMapEditorHandle | null>(null);
  const latestVaultIdRef = useRef<string>('');
  const latestMapPathRef = useRef<string | null>(null);
  const updateStatusRef = useRef<UpdateStatus>(updateStatus);
  const openUpdatesHandlerRef = useRef<() => void>(() => {});
  const vaultLoadSeqRef = useRef<number>(0);
  const mapLoadSeqRef = useRef<number>(0);
  const loadCounterRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);

  const applyUpdateStatus = useCallback((next: UpdateStatus) => {
    updateStatusRef.current = next;
    setUpdateStatus(next);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      vaultLoadSeqRef.current += 1;
      mapLoadSeqRef.current += 1;
    };
  }, []);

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

  const activeVault = useMemo(
    () => appState?.vaults.find((v) => v.id === appState.activeVaultId) ?? null,
    [appState],
  );

  const activeMapPath = loadedMap?.path ?? null;
  useEffect(() => {
    latestMapPathRef.current = activeMapPath;
  }, [activeMapPath]);

  const confirmFlushBeforeNavigation = useCallback(async (): Promise<boolean> => {
    editorRef.current?.commitActiveEditSync();
    const ok = (await editorRef.current?.flushSave()) ?? true;
    if (ok) return true;
    return backend.confirm(
      'Unsaved Changes',
      'Your latest changes could not be saved to disk. Discard unsaved changes and continue?',
      'Discard',
    );
  }, []);

  // Warn on window close / reload when dirty, saving, error, or mid-edit
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasUnsaved = editorRef.current?.attemptUnloadFlush() ?? false;
      if (hasUnsaved) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const handlePageHide = () => {
      editorRef.current?.attemptUnloadFlush();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, []);

  // Desktop modal Escape handler
  useEffect(() => {
    const anyDesktopModal = vaultModalOpen || paletteOpen || updateModalOpen || obsidianModalOpen;
    if (!anyDesktopModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setVaultModalOpen(false);
        setPaletteOpen(false);
        setObsidianModalOpen(false);
        if (updateStatusRef.current.state !== 'installing') {
          setUpdateModalOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [vaultModalOpen, paletteOpen, updateModalOpen, obsidianModalOpen]);

  // --- Obsidian Detection & Plugin Management ---

  const refreshObsidianStatus = useCallback(async () => {
    try {
      setObsidianLoading(true);
      const st = await backend.getObsidianStatus();
      setObsidianStatus(st);
    } catch {
      // Non-fatal in non-desktop environments
    } finally {
      setObsidianLoading(false);
    }
  }, []);

  // --- Vault & File Operations ---

  const clearActiveMapState = useCallback(() => {
    setLoadedMap(null);
    setLiveOutlineMap(null);
    setLiveSelectedId('root');
  }, []);

  const openNormalisedMap = useCallback(
    (vaultId: string, res: OpenMapResponse, overrideFolderRel?: string) => {
      const normalised = normaliseMindMap(res.map, extractTitleFromPath(res.path));
      if (res.map.version > normalised.version) {
        normalised.version = res.map.version;
      }
      const seq = ++loadCounterRef.current;
      const docKey = `${vaultId}::${res.path}::${seq}`;
      setLoadedMap({
        docKey,
        path: res.path,
        map: normalised,
        compatibility: res.compatibility ?? null,
      });
      setLiveOutlineMap(normalised);
      setLiveSelectedId(normalised.root.id);
      setSelectedFolderRel(
        overrideFolderRel !== undefined ? overrideFolderRel : getParentFolder(res.path),
      );
      if (res.migratedFromVersion && res.migratedFromVersion > 0) {
        showToast(
          `Migrated “${normalised.title}” from schema v${res.migratedFromVersion} → v${normalised.version}`,
        );
      }
    },
    [showToast],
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
        if (seq !== mapLoadSeqRef.current) return false;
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

        const target = preferredMapPath || state.lastMapPath || findFirstMapPath(entries);
        if (target) {
          try {
            const res = await backend.readMap(state.activeVaultId, target);
            if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) return;
            openNormalisedMap(state.activeVaultId, res);
            return;
          } catch {
            if (vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current) return;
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

  // Initial bootstrap + silent auto-update check + Obsidian detection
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

        void backend
          .getUpdateStatus()
          .then((st) => {
            if (!cancelled) applyUpdateStatus(st);
          })
          .catch(() => {});

        void backend
          .getObsidianStatus()
          .then((st) => {
            if (!cancelled) setObsidianStatus(st);
          })
          .catch(() => {});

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
              .catch(() => {});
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

  // Subscribe to Wails backend updater events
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
    void refreshObsidianStatus();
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
      void refreshObsidianStatus();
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
      void refreshObsidianStatus();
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
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) return false;
      await refreshTree();
      if (latestVaultIdRef.current !== vaultId || seq !== mapLoadSeqRef.current) return false;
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
        const cleanTitle = extractTitleFromPath(newPath);
        setLoadedMap((prev) => (prev ? { ...prev, path: newPath } : prev));
        editorRef.current?.syncTitle(cleanTitle);
      } else if (curPath && curPath.startsWith(relPath + '/')) {
        const remapped = remapPathPrefix(curPath, relPath, newPath);
        setLoadedMap((prev) => (prev ? { ...prev, path: remapped } : prev));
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
        setLoadedMap((prev) => (prev ? { ...prev, path: remapped } : prev));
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

    editorRef.current?.commitActiveEditSync();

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

    if (!isDeletingActiveMap) {
      await editorRef.current?.flushSave();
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
      const baseTitle = file.name.replace(/\.(ymind\.json|ymind|json|md|markdown)$/i, '');
      const lowerName = file.name.toLowerCase();
      const imported =
        lowerName.endsWith('.ymind') || lowerName.endsWith('.json')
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
    editorRef.current?.commitActiveEditSync();
    setUpdateModalOpen(true);
    if (updateStatusRef.current.state === 'idle') {
      void handleCheckForUpdates(true);
    }
  }, [handleCheckForUpdates]);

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
    editorRef.current?.commitActiveEditSync();
    const ok = (await editorRef.current?.flushSave()) ?? true;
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
  }, [showToast]);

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
      // non-fatal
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

  // --- Obsidian Modal Actions ---

  const handleOpenObsidianModal = useCallback(() => {
    editorRef.current?.commitActiveEditSync();
    setObsidianModalOpen(true);
    void refreshObsidianStatus();
  }, [refreshObsidianStatus]);

  const handleInstallObsidianPlugin = useCallback(
    async (vaultPath: string, enableInObsidian: boolean) => {
      await backend.installObsidianPlugin(vaultPath, enableInObsidian);
      await refreshObsidianStatus();
    },
    [refreshObsidianStatus],
  );

  const handleUninstallObsidianPlugin = useCallback(
    async (vaultPath: string) => {
      await backend.uninstallObsidianPlugin(vaultPath);
      await refreshObsidianStatus();
    },
    [refreshObsidianStatus],
  );

  const handleUpgradeAllObsidianPlugins = useCallback(async () => {
    const next = await backend.upgradeAllObsidianPlugins();
    setObsidianStatus(next);
  }, []);

  const handleMigrateObsidianVaultMaps = useCallback(
    async (vaultPath: string) => {
      const canProceed = await confirmFlushBeforeNavigation();
      if (!canProceed) return;
      const res = await backend.migrateObsidianVaultMaps(vaultPath);
      await refreshObsidianStatus();
      if (activeVault && activeVault.path === vaultPath) {
        const nextState = await backend.getState();
        setAppState(nextState);
        await loadVaultContents(nextState);
      }
      const parts: string[] = [];
      if (res.renamedCount > 0) parts.push(`converted ${res.renamedCount} .ymind.json`);
      if (res.migratedCount > 0) parts.push(`upgraded ${res.migratedCount} schema`);
      if (res.skippedCount > 0) parts.push(`skipped ${res.skippedCount}`);
      showToast(parts.length > 0 ? `Migration complete: ${parts.join(', ')}` : 'All maps already up to date');
    },
    [activeVault, confirmFlushBeforeNavigation, loadVaultContents, refreshObsidianStatus, showToast],
  );

  const handleDismissObsidianPrompt = useCallback(
    async (vaultPath: string) => {
      setAppState((prev) =>
        prev
          ? {
              ...prev,
              dismissedObsidianVaults: [...(prev.dismissedObsidianVaults ?? []), vaultPath],
            }
          : prev,
      );
      try {
        await backend.dismissObsidianPrompt(vaultPath);
      } catch {
        // non-fatal
      }
    },
    [],
  );

  // --- Appearance Cycle ---
  const handleCycleColorMode = useCallback(async () => {
    const order: ColorMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(colorMode) + 1) % order.length];
    setAppState((prev) => (prev ? { ...prev, colorMode: next } : prev));
    try {
      await backend.setColorMode(next);
    } catch {
      // non-fatal
    }
  }, [colorMode]);

  // --- Wails EditorHost Adapter ---
  const desktopHost = useMemo<EditorHost>(
    () => ({
      mode: 'desktop',
      appVersion: appState?.appVersion ?? '0.0.0-dev',
      isDesktopRuntime: backend.isDesktopRuntime(),
      saveMap: async (doc: MindMap) => {
        const vaultId = latestVaultIdRef.current;
        const relPath = latestMapPathRef.current;
        if (!vaultId || !relPath) return;
        return backend.saveMap(vaultId, relPath, doc);
      },
      confirm: (title, message, confirmLabel) => backend.confirm(title, message, confirmLabel),
      openExternalUrl: async (rawUrl: string) => {
        if (!backend.isDesktopRuntime()) {
          window.open(rawUrl, '_blank', 'noopener,noreferrer');
          return;
        }
        await backend.openExternalUrl(rawUrl);
      },
      pickAndAttachFiles: async () => {
        const vaultId = latestVaultIdRef.current;
        if (!vaultId) return [];
        return backend.pickAndAttachFiles(vaultId);
      },
      attachFileBytes: async (fileName: string, dataBase64: string) => {
        const vaultId = latestVaultIdRef.current;
        if (!vaultId) return null;
        return backend.attachFileBytes(vaultId, fileName, dataBase64);
      },
      readAttachmentPreview: async (relPath: string) => {
        const vaultId = latestVaultIdRef.current;
        if (!vaultId) return { exists: false };
        return backend.readAttachmentPreview(vaultId, relPath);
      },
      openAttachment: async (relPath: string) => {
        const vaultId = latestVaultIdRef.current;
        if (!vaultId) return;
        await backend.openAttachment(vaultId, relPath);
      },
      revealAttachment: async (relPath: string) => {
        const vaultId = latestVaultIdRef.current;
        if (!vaultId) return;
        await backend.revealAttachment(vaultId, relPath);
      },
      onOpenUpdates: handleOpenUpdates,
    }),
    [appState?.appVersion, handleOpenUpdates],
  );

  // Determine whether the inline Obsidian prompt banner should show for the active vault
  const activeObsVault = obsidianStatus?.activeVaultObsidian ?? null;
  const isPromptDismissed = Boolean(
    activeObsVault &&
      (appState?.dismissedObsidianVaults ?? []).some((p) => p === activeObsVault.path),
  );
  const activeVaultNeedsObsidianAction = Boolean(
    activeObsVault &&
      obsidianStatus?.bundleAvailable &&
      (activeObsVault.pluginStatus === 'not-installed' ||
        activeObsVault.pluginStatus === 'upgrade-available'),
  );
  const showObsidianBanner = Boolean(
    activeObsVault &&
      !isPromptDismissed &&
      (activeVaultNeedsObsidianAction || activeObsVault.legacyMapCount > 0),
  );

  const obsidianNeedsAttention = Boolean(
    obsidianStatus?.bundleAvailable &&
      ((obsidianStatus.upgradeAvailableCount ?? 0) > 0 || activeVaultNeedsObsidianAction),
  );

  const obsidianTopBarTitle = (() => {
    if (!obsidianStatus) return 'Obsidian plugin integration';
    if (obsidianStatus.upgradeAvailableCount > 0) {
      return `Obsidian plugin upgrade available (${obsidianStatus.upgradeAvailableCount} ${
        obsidianStatus.upgradeAvailableCount === 1 ? 'vault' : 'vaults'
      })`;
    }
    if (activeObsVault?.pluginStatus === 'not-installed') {
      return 'Obsidian vault detected — install YourMind plugin';
    }
    return 'Obsidian plugin integration';
  })();

  const handleOpenPalette = useCallback(() => {
    editorRef.current?.commitActiveEditSync();
    setPaletteOpen((v) => !v);
  }, []);

  const handleOpenVaultModal = useCallback(() => {
    editorRef.current?.commitActiveEditSync();
    setVaultModalOpen(true);
  }, []);

  const desktopTopBarConfig = useMemo<DesktopTopBarConfig>(
    () => ({
      vaultName: activeVault?.name ?? null,
      colorMode,
      sidebarOpen,
      sidebarTab,
      updateStatus,
      obsidianNeedsAttention,
      obsidianTitle: obsidianTopBarTitle,
      onToggleSidebar: () => setSidebarOpen((v) => !v),
      onToggleOutline: () => {
        if (!sidebarOpen) {
          setSidebarOpen(true);
          setSidebarTab('outline');
        } else if (sidebarTab === 'outline') {
          setSidebarTab('vault');
        } else {
          setSidebarTab('outline');
        }
      },
      onRenameMapTitle: (newTitle: string) =>
        activeMapPath ? handleRenameEntry(activeMapPath, newTitle) : Promise.resolve(false),
      onOpenCommandPalette: handleOpenPalette,
      onCycleColorMode: () => void handleCycleColorMode(),
      onOpenUpdates: handleOpenUpdates,
      onOpenObsidian: handleOpenObsidianModal,
      onOpenVaultModal: handleOpenVaultModal,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeVault?.name,
      colorMode,
      sidebarOpen,
      sidebarTab,
      updateStatus,
      obsidianNeedsAttention,
      obsidianTopBarTitle,
      activeMapPath,
      handleOpenPalette,
      handleCycleColorMode,
      handleOpenUpdates,
      handleOpenObsidianModal,
      handleOpenVaultModal,
    ],
  );

  const handleMapSnapshotChange = useCallback((doc: MindMap | null, selId: string) => {
    setLiveOutlineMap(doc);
    setLiveSelectedId(selId);
  }, []);

  const obsidianSidebarBanner = showObsidianBanner && activeObsVault ? (
    <div className="obsidian-prompt-banner" role="region" aria-label="Obsidian integration prompt">
      <div className="obsidian-prompt-header">
        <span className="obsidian-prompt-title">
          <Blocks size={13} style={{ color: 'var(--accent-text)' }} />
          <span>
            {activeObsVault.pluginStatus === 'upgrade-available'
              ? 'Obsidian plugin update'
              : activeObsVault.pluginStatus === 'not-installed'
                ? 'Obsidian vault detected'
                : 'Legacy .ymind.json maps'}
          </span>
        </span>
        <button
          type="button"
          className="icon-btn"
          style={{ height: 20, width: 20, padding: 0 }}
          title="Dismiss for this vault"
          aria-label="Dismiss Obsidian prompt"
          onClick={() => void handleDismissObsidianPrompt(activeObsVault.path)}
        >
          <X size={12} />
        </button>
      </div>
      <p className="obsidian-prompt-copy">
        {activeObsVault.pluginStatus === 'upgrade-available'
          ? `Upgrade YourMind in Obsidian from v${activeObsVault.installedVersion} → v${activeObsVault.bundledVersion}.`
          : activeObsVault.pluginStatus === 'not-installed'
            ? 'Install the portable YourMind plugin to edit .ymind maps directly inside Obsidian.'
            : `Convert ${activeObsVault.legacyMapCount} legacy .ymind.json file${activeObsVault.legacyMapCount === 1 ? '' : 's'} to .ymind so Obsidian recognises them natively.`}
      </p>
      <div className="obsidian-prompt-actions">
        <button
          type="button"
          className="btn-primary"
          style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
          onClick={handleOpenObsidianModal}
        >
          {activeObsVault.pluginStatus === 'upgrade-available'
            ? 'Upgrade plugin…'
            : activeObsVault.pluginStatus === 'not-installed'
              ? 'Install plugin…'
              : 'Migrate files…'}
        </button>
      </div>
    </div>
  ) : null;

  const emptyState = (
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
            ? 'This vault does not have a mind map open yet. Create your first .ymind map inside any folder and press Tab or Return to branch effortlessly.'
            : 'Fast, keyboard-first mind mapping stored directly inside your own local vault folders. Plain .ymind files — no AI, no cloud, no sync.'}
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
          {obsidianStatus && obsidianStatus.vaults.length > 0 && (
            <button className="btn-secondary" onClick={handleOpenObsidianModal}>
              <Blocks size={15} />
              <span>Obsidian vaults ({obsidianStatus.vaults.length})</span>
            </button>
          )}
        </div>
      </div>
    </main>
  );

  return (
    <MindMapEditor
      ref={editorRef}
      mode="desktop"
      host={desktopHost}
      docKey={loadedMap?.docKey ?? ''}
      vaultId={activeVault?.id ?? ''}
      mapPath={activeMapPath}
      initialMap={loadedMap?.map ?? null}
      compatibility={loadedMap?.compatibility ?? null}
      isDark={isDark}
      externalModalOpen={vaultModalOpen || paletteOpen || updateModalOpen || obsidianModalOpen}
      desktopTopBar={desktopTopBarConfig}
      onMapSnapshotChange={handleMapSnapshotChange}
      onCloseProblematicMap={handleCloseProblematicMap}
      onNotify={showToast}
      emptyState={emptyState}
    >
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
          activeMap={liveOutlineMap}
          isDark={isDark}
          selectedNodeId={liveSelectedId}
          onSelectNode={(id) => editorRef.current?.selectAndRevealNode(id)}
          onDoubleClickNode={(id) => editorRef.current?.startEditNode(id)}
          onToggleNodeCollapse={(id) => editorRef.current?.toggleNodeCollapse(id)}
          onOutlineNodeContextMenu={(e, id) =>
            editorRef.current?.openOutlineNodeContextMenu(e, id)
          }
          onOpenNodeDetails={(id, sec) => editorRef.current?.openNodeDetails(id, sec)}
          topBanner={obsidianSidebarBanner}
        />
      )}

      {/* Desktop Modals */}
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

      {obsidianModalOpen && (
        <ObsidianModal
          status={obsidianStatus}
          activeVaultPath={activeVault?.path ?? null}
          loading={obsidianLoading}
          onRefresh={refreshObsidianStatus}
          onInstallOrUpgrade={handleInstallObsidianPlugin}
          onUninstall={handleUninstallObsidianPlugin}
          onUpgradeAll={handleUpgradeAllObsidianPlugins}
          onMigrateVaultMaps={handleMigrateObsidianVaultMaps}
          onOpenVaultInYourMind={async (vaultPath, vaultName) => {
            const ok = await handleAddVault(vaultPath, vaultName, false, false);
            if (ok) setObsidianModalOpen(false);
          }}
          onClose={() => setObsidianModalOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          tree={tree}
          hasActiveVault={Boolean(activeVault)}
          hasOpenMap={Boolean(loadedMap)}
          onClose={() => setPaletteOpen(false)}
          onOpenMap={(p) => {
            if (latestVaultIdRef.current) void loadMapFromVault(latestVaultIdRef.current, p);
          }}
          onNewMap={() => void handleCreateMap(selectedFolderRel, 'New mind map')}
          onChangeLayout={(layout) => editorRef.current?.updateSettings({ layout })}
          onChangeTheme={(theme: ThemeId) => editorRef.current?.updateSettings({ theme })}
          onCycleColorMode={() => void handleCycleColorMode()}
          onFitToScreen={() => editorRef.current?.fitToScreen()}
          onToggleFocus={() => editorRef.current?.toggleFocusOnSelection()}
          onExpandAll={() => editorRef.current?.expandAll()}
          onCollapseAll={() => editorRef.current?.collapseAll()}
          onToggleOutline={() => {
            setSidebarOpen(true);
            setSidebarTab((prev) => (prev === 'outline' ? 'vault' : 'outline'));
          }}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleDetails={() => editorRef.current?.toggleDetails()}
          onToggleInspector={() => editorRef.current?.toggleInspector()}
          onOpenExport={() => editorRef.current?.openExport()}
          onOpenVaultModal={handleOpenVaultModal}
          onOpenShortcuts={() => editorRef.current?.openShortcuts()}
          onOpenUpdates={handleOpenUpdates}
          onOpenObsidian={handleOpenObsidianModal}
        />
      )}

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
    </MindMapEditor>
  );
}
