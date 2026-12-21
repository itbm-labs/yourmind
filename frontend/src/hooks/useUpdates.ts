import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { backend } from '../api/backend';
import { errorMessage } from '../state/errors';
import type { UpdateStatus } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { AppStateStore } from './useAppState';
import type { MindMapEditor } from './useMindMapEditor';
import type { WindowPanels } from './useWindowPanels';

/** Self-update status, and the actions of the update dialog. */
export function useUpdates({
  toasts,
  store,
  windowPanels,
  editor,
}: {
  toasts: Toasts;
  store: AppStateStore;
  windowPanels: WindowPanels;
  editor: MindMapEditor;
}) {
  const { showToast, showError } = toasts;
  const { setAppState } = store;
  const { setUpdateModalOpen } = windowPanels;
  const { flushSave } = editor.saves;
  const { commitActiveEditSync } = editor.editing;
  const { prepareToOpen } = editor.panelActions;

  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    state: 'idle',
    currentVersion: '0.0.0-dev',
    canAutoInstall: false,
  });

  const updateStatusRef = useRef<UpdateStatus>(updateStatus);

  const applyUpdateStatus = useCallback((next: UpdateStatus) => {
    updateStatusRef.current = next;
    setUpdateStatus(next);
  }, []);

  const handleCheckForUpdates = useCallback(
    async (manual: boolean) => {
      try {
        const st = await backend.checkForUpdates(manual);
        applyUpdateStatus(st);
      } catch (err) {
        const message = errorMessage(err, 'Unable to check for updates');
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
    prepareToOpen();
    setUpdateModalOpen(true);
    if (updateStatusRef.current.state === 'idle') {
      void handleCheckForUpdates(true);
    }
  }, [handleCheckForUpdates, prepareToOpen, setUpdateModalOpen]);

  // Follow download progress, and the "Check for Updates…" item in the macOS app menu.
  const onOpenUpdates = useEffectEvent(handleOpenUpdates);
  useEffect(() => {
    const offStatus = backend.onUpdateStatus(applyUpdateStatus);
    const offOpen = backend.onOpenUpdates(() => onOpenUpdates());
    return () => {
      offStatus();
      offOpen();
    };
  }, [applyUpdateStatus]);

  const handleDownloadUpdate = useCallback(async () => {
    try {
      const st = await backend.downloadUpdate();
      applyUpdateStatus(st);
    } catch (err) {
      const message = errorMessage(err, 'Failed to download update');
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
      showError(err, 'Could not restart to apply update');
    }
  }, [commitActiveEditSync, flushSave, showError]);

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
        showError(err, 'Could not skip version');
      }
    },
    [applyUpdateStatus, setAppState, setUpdateModalOpen, showError, showToast],
  );

  const handleToggleAutoCheckUpdates = useCallback(async (enabled: boolean) => {
    setAppState((prev) => (prev ? { ...prev, autoCheckUpdates: enabled } : prev));
    try {
      await backend.setAutoCheckUpdates(enabled);
    } catch {
      // non-fatal preference error
    }
  }, [setAppState]);

  const handleOpenReleaseUrl = useCallback(
    async (url?: string) => {
      if (!url) return;
      try {
        await backend.openReleaseUrl(url);
      } catch (err) {
        showError(err, 'Could not open release page');
      }
    },
    [showError],
  );

  return {
    updateStatus,
    updateStatusRef,
    applyUpdateStatus,
    handleCheckForUpdates,
    handleOpenUpdates,
    handleDownloadUpdate,
    handleRestartToApplyUpdate,
    handleSkipUpdateVersion,
    handleToggleAutoCheckUpdates,
    handleOpenReleaseUrl,
  };
}

export type Updates = ReturnType<typeof useUpdates>;
