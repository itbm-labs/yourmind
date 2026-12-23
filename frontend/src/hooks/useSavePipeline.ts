import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditorHost } from '../api/editorHost';
import { type HistoryState, pushHistory } from '../state/history';
import { remapPathPrefix } from '../state/paths';
import type { MindMap, SaveStatus } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';

const SAVE_DELAY_MS = 420;

export interface PendingSaveTarget {
  vaultId: string;
  mapPath: string;
  doc: MindMap;
  revision: number;
}

/** Saves the open map a moment after each change, one write at a time. */
export function useSavePipeline({
  host,
  toasts,
  session,
}: {
  host: EditorHost;
  toasts: Toasts;
  session: MapSession;
}) {
  const { showError } = toasts;
  const {
    historyRef,
    isReadOnlyRef,
    latestVaultIdRef,
    latestMapPathRef,
    applyHistory,
    applyActiveMapPath,
  } = session;

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');

  const saveTimerRef = useRef<number | null>(null);
  const saveRevisionRef = useRef<number>(0);
  const savedRevisionRef = useRef<number>(0);
  const activeDocKeyRef = useRef<string>('');
  const pendingSaveRef = useRef<PendingSaveTarget | null>(null);
  const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const saveStatusRef = useRef<SaveStatus>('saved');

  const updateSaveStatus = useCallback((status: SaveStatus) => {
    saveStatusRef.current = status;
    setSaveStatus(status);
  }, []);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearSaveTimer, [clearSaveTimer]);

  const resetSaveState = useCallback(
    (vaultId: string, mapPath: string | null) => {
      clearSaveTimer();
      saveRevisionRef.current += 1;
      savedRevisionRef.current = saveRevisionRef.current;
      activeDocKeyRef.current = vaultId && mapPath ? `${vaultId}::${mapPath}` : '';
      pendingSaveRef.current = null;
      updateSaveStatus('saved');
    },
    [clearSaveTimer, updateSaveStatus],
  );

  const flushSave = useCallback(async (): Promise<boolean> => {
    clearSaveTimer();

    const next = saveChainRef.current.then(async (): Promise<boolean> => {
      while (pendingSaveRef.current) {
        const snapshot = pendingSaveRef.current;
        const targetKey = `${snapshot.vaultId}::${snapshot.mapPath}`;
        pendingSaveRef.current = null;

        if (activeDocKeyRef.current === targetKey) {
          updateSaveStatus('saving');
        }

        try {
          await host.saveMap(snapshot.vaultId, snapshot.mapPath, snapshot.doc);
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
          showError(err, 'Failed to save map');
          return false;
        }
      }
      return saveStatusRef.current !== 'error';
    });

    saveChainRef.current = next.catch(() => false);
    return next;
  }, [clearSaveTimer, host, showError, updateSaveStatus]);

  const scheduleSave = useCallback(
    (docOverride?: MindMap) => {
      if (isReadOnlyRef.current) return;
      const vaultId = latestVaultIdRef.current;
      const mapPath = latestMapPathRef.current;
      const doc = docOverride ?? historyRef.current?.present ?? null;
      if (!vaultId || !mapPath || !doc) return;

      const revision = ++saveRevisionRef.current;
      activeDocKeyRef.current = `${vaultId}::${mapPath}`;
      pendingSaveRef.current = { vaultId, mapPath, doc, revision };
      updateSaveStatus('dirty');

      clearSaveTimer();
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave();
      }, SAVE_DELAY_MS);
    },
    [
      clearSaveTimer,
      flushSave,
      historyRef,
      isReadOnlyRef,
      latestMapPathRef,
      latestVaultIdRef,
      updateSaveStatus,
    ],
  );

  /** Records `next` as one undo step on top of `base` and queues a save. */
  const commitDocument = useCallback(
    (base: HistoryState<MindMap>, next: MindMap) => {
      const nextHist = pushHistory(base, next);
      applyHistory(nextHist);
      scheduleSave(nextHist.present);
    },
    [applyHistory, scheduleSave],
  );

  /** Drops the queued save, waits for one that is in progress, and returns what was queued. */
  const cancelQueuedSave = async (): Promise<PendingSaveTarget | null> => {
    clearSaveTimer();
    const queued = pendingSaveRef.current;
    pendingSaveRef.current = null;
    await saveChainRef.current;
    return queued;
  };

  const requeueSave = (target: PendingSaveTarget | null) => {
    pendingSaveRef.current ??= target;
  };

  /** Points the open map and any queued save at their new paths after a move or rename. */
  const followMovedMap = (vaultId: string, oldPath: string, newPath: string) => {
    const mapPath = latestMapPathRef.current;
    if (mapPath) {
      const nextMapPath = remapPathPrefix(mapPath, oldPath, newPath);
      applyActiveMapPath(nextMapPath);
      activeDocKeyRef.current = `${vaultId}::${nextMapPath}`;
    }
    const pending = pendingSaveRef.current;
    if (pending?.vaultId === vaultId) {
      pendingSaveRef.current = {
        ...pending,
        mapPath: remapPathPrefix(pending.mapPath, oldPath, newPath),
      };
    }
  };

  return {
    saveStatus,
    saveRevisionRef,
    savedRevisionRef,
    activeDocKeyRef,
    pendingSaveRef,
    saveStatusRef,
    updateSaveStatus,
    resetSaveState,
    flushSave,
    scheduleSave,
    commitDocument,
    clearSaveTimer,
    cancelQueuedSave,
    requeueSave,
    followMovedMap,
  };
}

export type SavePipeline = ReturnType<typeof useSavePipeline>;
