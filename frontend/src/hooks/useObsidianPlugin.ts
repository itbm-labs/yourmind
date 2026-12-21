import { useCallback, useEffect, useState } from 'react';
import { backend } from '../api/backend';
import type { ObsidianStatus } from '../types/mindmap';
import type { AppStateStore } from './useAppState';
import type { MindMapEditor } from './useMindMapEditor';
import type { Toasts } from './useToast';
import type { VaultFiles } from './useVaultFiles';
import type { WindowPanels } from './useWindowPanels';

function describeStatus(status: ObsidianStatus | null): string {
  if (status && status.upgradeAvailableCount > 0) {
    const vaults = status.upgradeAvailableCount === 1 ? 'vault' : 'vaults';
    return `Obsidian plugin upgrade available (${status.upgradeAvailableCount} ${vaults})`;
  }
  if (status?.activeVaultObsidian?.pluginStatus === 'not-installed') {
    return 'Obsidian vault detected — install YourMind plugin';
  }
  return 'Obsidian plugin integration';
}

/** Finds Obsidian vaults, and installs or updates the YourMind plugin in them. */
export function useObsidianPlugin({
  toasts,
  store,
  windowPanels,
  editor,
  files,
}: {
  toasts: Toasts;
  store: AppStateStore;
  windowPanels: WindowPanels;
  editor: MindMapEditor;
  files: VaultFiles;
}) {
  const { showToast } = toasts;
  const { appState, setAppState, activeVault } = store;
  const { setObsidianModalOpen } = windowPanels;
  const { prepareToOpen } = editor.panelActions;
  const { confirmFlushBeforeNavigation, loadVaultContents, handleAddVault } = files;

  const [status, setStatus] = useState<ObsidianStatus | null>(null);
  const [loading, setLoading] = useState(false);

  // The status describes the active vault, so read it again when the vaults change.
  const vaults = appState?.vaults;
  const activeVaultId = appState?.activeVaultId;
  useEffect(() => {
    if (!vaults) return;
    let cancelled = false;
    backend
      .getObsidianStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // Non-fatal in non-desktop environments
      });
    return () => {
      cancelled = true;
    };
  }, [vaults, activeVaultId]);

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await backend.getObsidianStatus());
    } catch {
      // Non-fatal in non-desktop environments
    } finally {
      setLoading(false);
    }
  }, []);

  const handleOpenObsidianModal = useCallback(() => {
    prepareToOpen();
    setObsidianModalOpen(true);
    void refreshStatus();
  }, [prepareToOpen, refreshStatus, setObsidianModalOpen]);

  const handleInstallPlugin = async (vaultPath: string, enableInObsidian: boolean) => {
    await backend.installObsidianPlugin(vaultPath, enableInObsidian);
    await refreshStatus();
  };

  const handleUninstallPlugin = async (vaultPath: string) => {
    await backend.uninstallObsidianPlugin(vaultPath);
    await refreshStatus();
  };

  const handleUpgradeAllPlugins = async () => {
    setStatus(await backend.upgradeAllObsidianPlugins());
  };

  const handleMigrateVaultMaps = async (vaultPath: string) => {
    const canProceed = await confirmFlushBeforeNavigation();
    if (!canProceed) return;
    const { renamedCount, migratedCount, skippedCount } =
      await backend.migrateObsidianVaultMaps(vaultPath);
    await refreshStatus();
    if (activeVault?.path === vaultPath) {
      const nextState = await backend.getState();
      setAppState(nextState);
      await loadVaultContents(nextState);
    }
    const parts: string[] = [];
    if (renamedCount > 0) parts.push(`converted ${renamedCount} .ymind.json`);
    if (migratedCount > 0) parts.push(`upgraded ${migratedCount} schema`);
    if (skippedCount > 0) parts.push(`skipped ${skippedCount}`);
    showToast(
      parts.length > 0 ? `Migration complete: ${parts.join(', ')}` : 'All maps already up to date',
    );
  };

  const handleOpenObsidianVault = async (vaultPath: string, vaultName: string) => {
    const opened = await handleAddVault(vaultPath, vaultName, false, false);
    if (opened) setObsidianModalOpen(false);
  };

  const handleDismissPrompt = async (vaultPath: string) => {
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
      // non-fatal preference error
    }
  };

  const activeObsidianVault = status?.activeVaultObsidian ?? null;
  const bundleAvailable = Boolean(status?.bundleAvailable);
  const pluginStatus = activeObsidianVault?.pluginStatus;
  const canInstallOrUpgrade =
    bundleAvailable && (pluginStatus === 'not-installed' || pluginStatus === 'upgrade-available');
  const isDismissed = Boolean(
    activeObsidianVault && appState?.dismissedObsidianVaults?.includes(activeObsidianVault.path),
  );
  const hasPrompt =
    activeObsidianVault !== null &&
    !isDismissed &&
    (canInstallOrUpgrade || activeObsidianVault.legacyMapCount > 0);

  return {
    status,
    loading,
    title: describeStatus(status),
    needsAttention:
      canInstallOrUpgrade || (bundleAvailable && (status?.upgradeAvailableCount ?? 0) > 0),
    /** The vault to show the sidebar prompt for, or null. */
    promptVault: hasPrompt ? activeObsidianVault : null,
    refreshStatus,
    handleOpenObsidianModal,
    handleInstallPlugin,
    handleUninstallPlugin,
    handleUpgradeAllPlugins,
    handleMigrateVaultMaps,
    handleOpenObsidianVault,
    handleDismissPrompt,
  };
}

export type ObsidianPlugin = ReturnType<typeof useObsidianPlugin>;
