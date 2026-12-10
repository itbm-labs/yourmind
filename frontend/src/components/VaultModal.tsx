import React, { useEffect, useRef, useState } from 'react';
import { Check, FolderOpen, HardDrive, Trash2, X } from 'lucide-react';
import type { VaultInfo } from '../types/mindmap';
import { backend } from '../api/backend';

interface VaultModalProps {
  vaults: VaultInfo[];
  activeVaultId: string;
  homeDir: string;
  onClose: () => void;
  onAddVault: (
    path: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ) => Promise<boolean | void>;
  onSwitchVault: (vaultId: string) => Promise<boolean | void>;
  onRemoveVault: (vaultId: string) => Promise<boolean | void>;
}

function buildDefaultVaultPath(homeDir: string): string {
  if (!homeDir) return '';
  const isWindows = homeDir.includes('\\') && !homeDir.includes('/');
  const sep = isWindows ? '\\' : '/';
  const trimmed = homeDir.replace(/[\\/]+$/, '');
  if (!trimmed) return `${sep}YourMindVault`;
  return `${trimmed}${sep}YourMindVault`;
}

export const VaultModal: React.FC<VaultModalProps> = ({
  vaults,
  activeVaultId,
  homeDir,
  onClose,
  onAddVault,
  onSwitchVault,
  onRemoveVault,
}) => {
  const [folderPath, setFolderPath] = useState(() => buildDefaultVaultPath(homeDir));
  const [vaultName, setVaultName] = useState('');
  const [seedSample, setSeedSample] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  const mountedRef = useRef(true);
  const isDisabled = busy || picking;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleNativePick = async () => {
    if (isDisabled) return;
    try {
      setPicking(true);
      setError(null);
      const chosen = await backend.pickVaultFolder('Choose a folder to open as a vault');
      if (!mountedRef.current) return;
      if (chosen) {
        setFolderPath(chosen);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Folder picker failed');
    } finally {
      if (mountedRef.current) {
        setPicking(false);
      }
    }
  };

  const handleSwitch = async (vaultId: string) => {
    if (isDisabled) return;
    try {
      setBusy(true);
      setError(null);
      const switched = await onSwitchVault(vaultId);
      if (!mountedRef.current) return;
      if (switched !== false) {
        onClose();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to switch vault');
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const handleRemove = async (vaultId: string) => {
    if (isDisabled) return;
    try {
      setBusy(true);
      setError(null);
      await onRemoveVault(vaultId);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to remove vault');
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const handleOpenVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDisabled) return;
    const cleaned = folderPath.trim();
    if (!cleaned) {
      setError('Please choose or enter a folder path.');
      return;
    }
    try {
      setBusy(true);
      setError(null);
      const opened = await onAddVault(cleaned, vaultName.trim(), true, seedSample);
      if (!mountedRef.current) return;
      if (opened !== false) {
        onClose();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to open vault');
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isDisabled) onClose();
      }}
    >
      <div className="modal-card wide" role="dialog" aria-modal="true" aria-label="Manage vaults">
        <div className="modal-header">
          <h2 className="modal-title">Local Vaults</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={isDisabled}
            title="Close"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          {/* Registered Vaults List */}
          {vaults.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="section-label">Your vaults</span>
              <div className="vault-list">
                {vaults.map((v) => {
                  const isActive = v.id === activeVaultId;
                  return (
                    <div key={v.id} className={`vault-row ${isActive ? 'active' : ''}`}>
                      <div className="vault-row-meta">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <HardDrive size={14} style={{ color: 'var(--accent-text)' }} />
                          <span className="vault-row-name">{v.name}</span>
                          {!v.exists && (
                            <span
                              className="badge-soft"
                              style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                            >
                              Folder missing
                            </span>
                          )}
                        </div>
                        <span className="vault-row-path" title={v.path}>
                          {v.path}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {isActive ? (
                          <span className="badge-soft">
                            <Check size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                            Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ height: 30, fontSize: 12.5 }}
                            disabled={isDisabled}
                            onClick={() => void handleSwitch(v.id)}
                          >
                            Open
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          title="Remove from list (keeps files on disk)"
                          aria-label={`Remove ${v.name} from list`}
                          disabled={isDisabled}
                          onClick={() => void handleRemove(v.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Open or Create a Folder as Vault */}
          <form onSubmit={handleOpenVault} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <span className="section-label">Open or create a folder as a vault</span>

            <div className="form-field">
              <label className="form-label" htmlFor="vault-path-input">
                Folder path on disk
              </label>
              <div className="vault-path-row">
                <input
                  id="vault-path-input"
                  className="text-input"
                  style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}
                  placeholder="/path/to/your/vault"
                  disabled={isDisabled}
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                />
                <button
                  id="btn-choose-vault-folder"
                  type="button"
                  className="btn-primary"
                  style={{ height: 36, flexShrink: 0 }}
                  disabled={isDisabled}
                  onClick={() => void handleNativePick()}
                >
                  <FolderOpen size={14} />
                  <span>{picking ? 'Choosing…' : 'Choose folder…'}</span>
                </button>
              </div>
              <p className="section-hint">
                Select a folder using your system chooser, or type a path directly — missing folders
                are created automatically.
              </p>
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="vault-name-input">
                Vault name (optional)
              </label>
              <input
                id="vault-name-input"
                className="text-input"
                placeholder="e.g. Personal"
                disabled={isDisabled}
                value={vaultName}
                onChange={(e) => setVaultName(e.target.value)}
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={seedSample}
                disabled={isDisabled}
                onChange={(e) => setSeedSample(e.target.checked)}
              />
              <span>Create a starter Welcome map if this folder has no maps yet</span>
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={isDisabled}
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                id="btn-confirm-open-vault"
                type="submit"
                className="btn-primary"
                disabled={isDisabled}
              >
                <FolderOpen size={14} />
                <span>{busy ? 'Opening…' : 'Open folder as vault'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
