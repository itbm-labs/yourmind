import { useCallback, useEffect, useRef, useState } from 'react';
import { backend } from '../api/backend';
import { parseMarkdownToMap } from '../state/markdownMap';
import { normaliseMindMap, parseJsonToMap } from '../state/normaliseMap';
import {
  findFirstMapPath,
  getParentFolder,
  isPathInside,
  remapPathPrefix,
} from '../state/paths';
import { extractTitleFromPath, hasMapSuffix } from '../state/schemaVersion';
import type { AppState, MindMap, OpenMapResponse, TreeEntry } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { AppStateStore } from './useAppState';
import type { MindMapEditor } from './useMindMapEditor';
import type { PendingSaveTarget } from './useSavePipeline';

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

/** Vaults, folders, and map files: loads them, and keeps the open map in step with them. */
export function useVaultFiles({
  toasts,
  store,
  editor,
}: {
  toasts: Toasts;
  store: AppStateStore;
  editor: MindMapEditor;
}) {
  const { showToast, showError } = toasts;
  const { setAppState } = store;
  const { historyRef, latestVaultIdRef, latestMapPathRef, applyHistory } = editor.session;
  const { flushSave, cancelQueuedSave, requeueSave, followMovedMap } = editor.saves;
  const { commitActiveEditSync } = editor.editing;
  const { openDocument, closeDocument } = editor.document;

  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [selectedFolderRel, setSelectedFolderRel] = useState<string>('');

  // Each load takes a new number, so that a slow response cannot replace a newer one.
  const vaultLoadSeqRef = useRef<number>(0);
  const mapLoadSeqRef = useRef<number>(0);

  // Ignore responses that arrive after the app closes.
  useEffect(() => {
    return () => {
      vaultLoadSeqRef.current += 1;
      mapLoadSeqRef.current += 1;
    };
  }, []);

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

  const openMapResponse = useCallback(
    (vaultId: string, res: OpenMapResponse, folderRel = getParentFolder(res.path)) => {
      const { path, map, compatibility, migratedFromVersion } = res;
      const normalised = normaliseMindMap(map, extractTitleFromPath(path));
      // Keep the version of a map from a newer YourMind, so that nothing can save it as older.
      normalised.version = Math.max(normalised.version, map.version);
      openDocument(vaultId, path, normalised, compatibility ?? null);
      setSelectedFolderRel(folderRel);
      if (migratedFromVersion) {
        showToast(
          `Migrated “${normalised.title}” from schema v${migratedFromVersion} → v${normalised.version}`,
        );
      }
    },
    [openDocument, showToast],
  );

  const handleCloseProblematicMap = useCallback(() => {
    closeDocument();
    showToast('Closed problematic map');
  }, [closeDocument, showToast]);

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
        openMapResponse(vaultId, res);
        return true;
      } catch (err) {
        if (seq !== mapLoadSeqRef.current) {
          return false;
        }
        showError(err, 'Unable to open map');
        return false;
      }
    },
    [confirmFlushBeforeNavigation, latestVaultIdRef, openMapResponse, showError],
  );

  const handleOpenMap = (relPath: string) => {
    if (latestVaultIdRef.current) void loadMapFromVault(latestVaultIdRef.current, relPath);
  };

  const loadVaultContents = useCallback(
    async (state: AppState) => {
      const vaultSeq = ++vaultLoadSeqRef.current;
      const mapSeq = ++mapLoadSeqRef.current;
      const isStale = () =>
        vaultSeq !== vaultLoadSeqRef.current || mapSeq !== mapLoadSeqRef.current;

      latestVaultIdRef.current = state.activeVaultId ?? '';

      // Immediately clear previous vault state so a slow or failing vault never leaks old map data
      setTree([]);
      closeDocument();
      setSelectedFolderRel('');

      if (!state.activeVaultId) {
        return;
      }

      try {
        const entries = await backend.listTree(state.activeVaultId);
        if (vaultSeq !== vaultLoadSeqRef.current) return;
        setTree(entries);

        // Fall back to the first map in the vault if the remembered one no longer opens.
        const firstMap = findFirstMapPath(entries);
        const candidates = new Set([state.lastMapPath || firstMap, firstMap]);
        let openError: unknown = null;
        for (const mapPath of candidates) {
          if (!mapPath) continue;
          try {
            const res = await backend.readMap(state.activeVaultId, mapPath);
            if (isStale()) return;
            openMapResponse(state.activeVaultId, res);
            return;
          } catch (err) {
            if (isStale()) return;
            openError = err;
          }
        }
        if (openError) showError(openError, 'Unable to open map');
      } catch (err) {
        if (vaultSeq !== vaultLoadSeqRef.current) return;
        setTree([]);
        closeDocument();
        setSelectedFolderRel('');
        showError(err, 'Could not read vault folder');
      }
    },
    [closeDocument, latestVaultIdRef, openMapResponse, showError],
  );

  const refreshTree = useCallback(async () => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return;
    try {
      const entries = await backend.listTree(vaultId);
      if (latestVaultIdRef.current !== vaultId) return;
      setTree(entries);
    } catch (err) {
      showError(err, 'Refresh failed');
    }
  }, [latestVaultIdRef, showError]);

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
      showError(err, 'Failed to switch vault');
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
      showError(err, 'Failed to remove vault');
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
      showError(err, 'Could not create folder');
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
      openMapResponse(vaultId, created, folderRel);
      if (!opts?.quiet) {
        showToast(`Saved in ${folderRel || 'vault root'}`);
      }
      return true;
    } catch (err) {
      showError(err, 'Could not create map');
      return false;
    }
  };

  const followMovedEntry = (vaultId: string, oldPath: string, newPath: string) => {
    followMovedMap(vaultId, oldPath, newPath);
    setSelectedFolderRel((prev) => remapPathPrefix(prev, oldPath, newPath));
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

      if (latestMapPathRef.current === relPath && historyRef.current) {
        const title = extractTitleFromPath(newPath);
        const { past, present, future } = historyRef.current;
        applyHistory({
          past: past.map((doc) => ({ ...doc, title })),
          present: { ...present, title },
          future: future.map((doc) => ({ ...doc, title })),
        });
      }
      followMovedEntry(vaultId, relPath, newPath);
      return true;
    } catch (err) {
      showError(err, 'Rename failed');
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

      followMovedEntry(vaultId, sourceRel, newPath);
      showToast(`Moved to ${targetFolderRel || 'vault root'}`);
    } catch (err) {
      showError(err, 'Move failed');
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
      openMapResponse(vaultId, dup);
      showToast(`Duplicated as “${extractTitleFromPath(dup.path)}”`);
    } catch (err) {
      showError(err, 'Duplicate failed');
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
    const isDeletingActiveMap = curPath !== null && isPathInside(curPath, relPath);

    let queuedSave: PendingSaveTarget | null = null;
    if (isDeletingActiveMap) {
      // The map is going away, so do not let a failing save block the delete.
      queuedSave = await cancelQueuedSave();
    } else {
      await flushSave();
    }

    try {
      await backend.deleteEntry(vaultId, relPath);
      if (latestVaultIdRef.current !== vaultId) return;
      const entries = await backend.listTree(vaultId);
      if (latestVaultIdRef.current !== vaultId) return;
      setTree(entries);

      setSelectedFolderRel((prev) =>
        isPathInside(prev, relPath) ? getParentFolder(relPath) : prev,
      );

      if (isDeletingActiveMap) {
        closeDocument();
        const nextMap = findFirstMapPath(entries);
        if (nextMap) {
          await loadMapFromVault(vaultId, nextMap, { skipFlush: true });
        }
      }
      showToast(`Deleted “${label}”`);
    } catch (err) {
      if (isDeletingActiveMap && latestMapPathRef.current === curPath) requeueSave(queuedSave);
      showError(err, 'Delete failed');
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
      const isMapFile = hasMapSuffix(file.name) || /\.json$/i.test(file.name);
      const imported = isMapFile
        ? parseJsonToMap(text, baseTitle)
        : parseMarkdownToMap(text, baseTitle);
      const created = await handleCreateMap(folderRel, imported.title || baseTitle, imported, {
        quiet: true,
      });
      if (created) {
        showToast(`Imported “${imported.title}” into ${folderRel || 'vault root'}`);
      }
    } catch (err) {
      showError(err, 'Import failed');
    }
  };

  return {
    tree,
    selectedFolderRel,
    setSelectedFolderRel,
    handleCloseProblematicMap,
    confirmFlushBeforeNavigation,
    loadVaultContents,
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
  };
}

export type VaultFiles = ReturnType<typeof useVaultFiles>;
