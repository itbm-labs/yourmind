import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Blocks,
  Check,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { backend } from '../api/backend';
import type { ObsidianStatus, ObsidianVaultInfo } from '../types/mindmap';

interface ObsidianModalProps {
  status: ObsidianStatus | null;
  activeVaultPath: string | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onInstallOrUpgrade: (vaultPath: string, enableInObsidian: boolean) => Promise<void>;
  onUninstall: (vaultPath: string) => Promise<void>;
  onUpgradeAll: () => Promise<void>;
  onMigrateVaultMaps: (vaultPath: string) => Promise<void>;
  onOpenVaultInYourMind: (vaultPath: string, vaultName: string) => Promise<void>;
  onClose: () => void;
}

function fmtVer(ver?: string): string {
  if (!ver) return '';
  return ver.startsWith('v') ? ver : `v${ver}`;
}

export const ObsidianModal: React.FC<ObsidianModalProps> = ({
  status,
  activeVaultPath,
  loading,
  onRefresh,
  onInstallOrUpgrade,
  onUninstall,
  onUpgradeAll,
  onMigrateVaultMaps,
  onOpenVaultInYourMind,
  onClose,
}) => {
  const [enableOnInstall, setEnableOnInstall] = useState(true);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [busyAll, setBusyAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isAnyBusy = loading || busyAll || busyPath !== null;
  const vaults = status?.vaults ?? [];
  const bundleAvailable = status?.bundleAvailable ?? false;

  const runForVault = async (vaultPath: string, fn: () => Promise<void>, successMsg?: string) => {
    if (isAnyBusy) return;
    try {
      setBusyPath(vaultPath);
      setError(null);
      setNotice(null);
      await fn();
      if (successMsg) setNotice(successMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusyPath(null);
    }
  };

  const handleUpgradeAll = async () => {
    if (isAnyBusy) return;
    try {
      setBusyAll(true);
      setError(null);
      setNotice(null);
      await onUpgradeAll();
      setNotice('Upgraded YourMind plugin in all outdated Obsidian vaults. Reload Obsidian to apply.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upgrade failed');
    } finally {
      setBusyAll(false);
    }
  };

  const handlePickCustomObsidianVault = async () => {
    if (isAnyBusy) return;
    try {
      setError(null);
      setNotice(null);
      const chosen = await backend.pickVaultFolder(
        'Choose an Obsidian vault folder (must contain .obsidian)',
      );
      if (!chosen) return;
      await runForVault(
        chosen,
        () => onInstallOrUpgrade(chosen, enableOnInstall),
        'Installed YourMind plugin into selected Obsidian vault. Reload Obsidian to activate.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not install into selected folder');
    }
  };

  const renderStatusBadge = (v: ObsidianVaultInfo) => {
    switch (v.pluginStatus) {
      case 'up-to-date':
        return (
          <span className="badge-soft">
            <Check size={11} style={{ marginRight: 3 }} />
            Installed {fmtVer(v.installedVersion)}
          </span>
        );
      case 'upgrade-available':
        return (
          <span className="badge-warn">
            <Sparkles size={11} />
            {fmtVer(v.installedVersion)} → {fmtVer(v.bundledVersion)}
          </span>
        );
      case 'newer-installed':
        return (
          <span className="badge-warn">
            Newer {fmtVer(v.installedVersion)} installed
          </span>
        );
      case 'dev':
        return (
          <span className="badge-neutral">
            Installed {fmtVer(v.installedVersion)}
          </span>
        );
      case 'not-installed':
      default:
        return <span className="badge-neutral">Not installed</span>;
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isAnyBusy) onClose();
      }}
    >
      <div
        id="obsidian-modal"
        className="modal-card wide"
        style={{ maxWidth: 660 }}
        role="dialog"
        aria-modal="true"
        aria-label="Obsidian plugin integration"
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Blocks size={18} style={{ color: 'var(--accent-text)' }} />
            <h2 className="modal-title">Obsidian Plugin Integration</h2>
            {status?.bundledVersion && (
              <span className="badge-soft">{fmtVer(status.bundledVersion)}</span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="icon-btn"
              title="Rescan Obsidian vaults"
              disabled={isAnyBusy}
              onClick={() => void onRefresh()}
            >
              <RefreshCw
                size={14}
                style={loading ? { animation: 'spin 1s linear infinite' } : undefined}
              />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              disabled={isAnyBusy}
              title="Close"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          <p className="section-hint" style={{ margin: 0, lineHeight: 1.5 }}>
            Copies the self-contained YourMind plugin (<code>main.js</code>,{' '}
            <code>styles.css</code>, <code>manifest.json</code>) directly into each vault&rsquo;s{' '}
            <code>.obsidian/plugins/yourmind/</code> folder so <code>.ymind</code> mind maps open
            natively inside Obsidian and stay portable across Obsidian Sync, iCloud, and Git.
          </p>

          {!bundleAvailable && status && (
            <div className="error-banner" role="alert">
              The embedded Obsidian plugin bundle is missing from this development build. Run{' '}
              <code>make build-frontend</code> and rebuild YourMind to embed it.
            </div>
          )}

          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          {notice && (
            <div
              className="update-status-card highlight"
              style={{ padding: '10px 12px', gap: 10 }}
              role="status"
            >
              <Check size={16} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
              <span style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{notice}</span>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={enableOnInstall}
                disabled={isAnyBusy}
                onChange={(e) => setEnableOnInstall(e.target.checked)}
              />
              <span>
                Enable plugin in <code>community-plugins.json</code> automatically
              </span>
            </label>

            {status && status.upgradeAvailableCount > 0 && bundleAvailable && (
              <button
                type="button"
                className="btn-primary"
                style={{ height: 30, fontSize: 12.5 }}
                disabled={isAnyBusy}
                onClick={() => void handleUpgradeAll()}
              >
                {busyAll ? (
                  <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                ) : (
                  <ArrowUpCircle size={13} />
                )}
                <span>Upgrade all ({status.upgradeAvailableCount})</span>
              </button>
            )}
          </div>

          {/* Detected Obsidian Vaults */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="section-label">
              Detected Obsidian vaults ({vaults.length})
            </span>

            {vaults.length === 0 ? (
              <div
                className="obsidian-vault-row"
                style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                  No Obsidian vaults found automatically
                </div>
                <p className="section-hint" style={{ margin: 0 }}>
                  YourMind checks Obsidian&rsquo;s configuration and your open vaults for{' '}
                  <code>.obsidian/</code> folders. You can also choose an Obsidian vault folder
                  manually below.
                </p>
              </div>
            ) : (
              <div className="obsidian-vault-list">
                {vaults.map((v) => {
                  const isCurrentActive =
                    Boolean(activeVaultPath) && activeVaultPath === v.path;
                  const rowBusy = busyPath === v.path;
                  const needsMigration = v.legacyMapCount > 0 || v.outdatedSchemaCount > 0;
                  const isInstalled = v.pluginStatus !== 'not-installed';
                  const isUpgrade =
                    v.pluginStatus === 'upgrade-available' || v.pluginStatus === 'dev';

                  return (
                    <div
                      key={v.id}
                      className={`obsidian-vault-row ${
                        v.pluginStatus === 'upgrade-available' ? 'upgrade' : ''
                      }`}
                    >
                      <div className="obsidian-vault-meta">
                        <div className="obsidian-vault-title-row">
                          <HardDrive size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                          <span className="vault-row-name">{v.name}</span>
                          {isCurrentActive && <span className="badge-soft">Active vault</span>}
                          {renderStatusBadge(v)}
                          {isInstalled && v.pluginEnabled && (
                            <span className="badge-neutral">Enabled</span>
                          )}
                        </div>

                        <span className="vault-row-path" title={v.path}>
                          {v.path}
                        </span>

                        <div className="obsidian-vault-badges">
                          {v.mapCount > 0 && (
                            <span className="badge-neutral">
                              {v.mapCount} .ymind {v.mapCount === 1 ? 'map' : 'maps'}
                            </span>
                          )}
                          {v.legacyMapCount > 0 && (
                            <span className="badge-warn">
                              <AlertTriangle size={10.5} />
                              {v.legacyMapCount} legacy .ymind.json
                            </span>
                          )}
                          {v.outdatedSchemaCount > 0 && v.legacyMapCount === 0 && (
                            <span className="badge-warn">
                              {v.outdatedSchemaCount} old schema {v.outdatedSchemaCount === 1 ? 'file' : 'files'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="obsidian-vault-actions">
                        {needsMigration && v.exists && (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ height: 30, fontSize: 12, padding: '0 9px' }}
                            disabled={isAnyBusy}
                            title="Convert .ymind.json files to .ymind and upgrade schema to v2"
                            onClick={() =>
                              void runForVault(
                                v.path,
                                () => onMigrateVaultMaps(v.path),
                                `Migrated legacy mind maps in “${v.name}” to .ymind (schema v2).`,
                              )
                            }
                          >
                            Migrate
                          </button>
                        )}

                        {!v.isRegisteredInYourMind && v.exists && (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ height: 30, fontSize: 12, padding: '0 9px' }}
                            disabled={isAnyBusy}
                            title="Open this Obsidian vault inside YourMind desktop too"
                            onClick={() =>
                              void runForVault(v.path, () =>
                                onOpenVaultInYourMind(v.path, v.name),
                              )
                            }
                          >
                            Open
                          </button>
                        )}

                        {v.exists && (
                          <button
                            type="button"
                            className={
                              !isInstalled || isUpgrade ? 'btn-primary' : 'btn-secondary'
                            }
                            style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                            disabled={isAnyBusy || !bundleAvailable}
                            onClick={() =>
                              void runForVault(
                                v.path,
                                () => onInstallOrUpgrade(v.path, enableOnInstall),
                                `${
                                  !isInstalled
                                    ? 'Installed'
                                    : isUpgrade
                                      ? 'Upgraded'
                                      : 'Reinstalled'
                                } YourMind plugin in “${v.name}”. Reload Obsidian to apply.`,
                              )
                            }
                          >
                            {rowBusy ? (
                              <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                            ) : !isInstalled ? (
                              <Download size={13} />
                            ) : (
                              <ArrowUpCircle size={13} />
                            )}
                            <span>
                              {!isInstalled
                                ? 'Install'
                                : isUpgrade
                                  ? 'Upgrade'
                                  : 'Reinstall'}
                            </span>
                          </button>
                        )}

                        {isInstalled && v.exists && (
                          <button
                            type="button"
                            className="icon-btn"
                            title="Remove YourMind plugin from this Obsidian vault (keeps all maps)"
                            aria-label={`Uninstall plugin from ${v.name}`}
                            disabled={isAnyBusy}
                            onClick={() =>
                              void runForVault(
                                v.path,
                                () => onUninstall(v.path),
                                `Removed YourMind plugin from “${v.name}” (all mind map files kept on disk).`,
                              )
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <p className="section-hint" style={{ margin: 0 }}>
            Tip: After installing or upgrading, reload Obsidian (or turn off{' '}
            <strong>Restricted Mode</strong> under Settings → Community Plugins) so Obsidian loads
            the plugin.
          </p>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button
            type="button"
            className="btn-secondary"
            disabled={isAnyBusy || !bundleAvailable}
            onClick={() => void handlePickCustomObsidianVault()}
          >
            <FolderOpen size={14} />
            <span>Install into another folder…</span>
          </button>

          <button
            type="button"
            className="btn-secondary"
            disabled={isAnyBusy}
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
