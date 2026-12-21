import { useEffect } from 'react';
import { backend } from '../api/backend';
import type { Toasts } from './useToast';
import type { AppStateStore } from './useAppState';
import type { MindMapEditor } from './useMindMapEditor';
import type { VaultFiles } from './useVaultFiles';
import type { Updates } from './useUpdates';

/** Loads the last vault on launch, then checks for updates in the background. */
export function useStartup({
  toasts,
  store,
  editor,
  files,
  updates,
}: {
  toasts: Toasts;
  store: AppStateStore;
  editor: MindMapEditor;
  files: VaultFiles;
  updates: Updates;
}) {
  const { showError } = toasts;
  const { setAppState } = store;
  const { latestVaultIdRef } = editor.session;
  const { loadVaultContents } = files;
  const { updateStatusRef, applyUpdateStatus } = updates;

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
        showError(err, 'Could not connect to YourMind backend');
      }
    })();

    return () => {
      cancelled = true;
      if (autoUpdateTimer !== null) window.clearTimeout(autoUpdateTimer);
    };
  }, [
    applyUpdateStatus,
    latestVaultIdRef,
    loadVaultContents,
    setAppState,
    showError,
    updateStatusRef,
  ]);
}
