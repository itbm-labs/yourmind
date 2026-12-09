import React, { useEffect, useState } from 'react';
import {
  ArrowUp,
  Check,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Trash2,
  X,
} from 'lucide-react';
import type { DirListing, VaultInfo } from '../types/mindmap';
import { backend, isDesktopWails } from '../api/backend';

interface VaultModalProps {
  vaults: VaultInfo[];
  activeVaultId: string;
  homeDir: string;
  onClose: () => void;
  onAddVault: (path: string, name: string, createIfMissing: boolean, seedSample: boolean) => Promise<void>;
  onSwitchVault: (vaultId: string) => Promise<void>;
  onRemoveVault: (vaultId: string) => Promise<void>;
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
  const [folderPath, setFolderPath] = useState(homeDir ? `${homeDir}/YourMindVault` : '');
  const [vaultName, setVaultName] = useState('');
  const [seedSample, setSeedSample] = useState(true);
  const [listing, setListing] = useState<DirListing | null>(null);
  const [newSubfolderName, setNewSubfolderName] = useState('');
  const [creatingSubdir, setCreatingSubdir] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const desktop = isDesktopWails();

  const loadDir = async (target: string) => {
    try {
      setError(null);
      const data = await backend.browseLocalDirs(target);
      setListing(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to browse folder');
    }
  };

  useEffect(() => {
    void loadDir(homeDir || '');
  }, [homeDir]);

  const handleNativePick = async () => {
    try {
      setError(null);
      const chosen = await backend.pickVaultFolder('Choose a folder to open as a vault');
      if (chosen) {
        setFolderPath(chosen);
        void loadDir(chosen);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Folder picker failed');
    }
  };

  const handleCreateLocalFolder = async () => {
    if (!listing || !newSubfolderName.trim()) return;
    try {
      setError(null);
      const created = await backend.createLocalDir(listing.path, newSubfolderName.trim());
      setNewSubfolderName('');
      setCreatingSubdir(false);
      setFolderPath(created);
      await loadDir(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create folder');
    }
  };

  const handleOpenVault = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = folderPath.trim();
    if (!cleaned) {
      setError('Please enter or select a folder path.');
      return;
    }
    try {
      setBusy(true);
      setError(null);
      await onAddVault(cleaned, vaultName.trim(), true, seedSample);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open vault');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card wide" role="dialog" aria-modal="true" aria-label="Manage vaults">
        <div className="modal-header">
          <h2 className="modal-title">Local Vaults</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="error-banner">{error}</div>}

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
                            <span className="badge-soft" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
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
                            className="btn-secondary"
                            style={{ height: 30, fontSize: 12.5 }}
                            onClick={async () => {
                              await onSwitchVault(v.id);
                              onClose();
                            }}
                          >
                            Open
                          </button>
                        )}
                        <button
                          className="icon-btn"
                          title="Remove from list (keeps files on disk)"
                          onClick={() => void onRemoveVault(v.id)}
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
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="section-label">Open or create a folder as a vault</span>
              {desktop && (
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ height: 30, fontSize: 12.5 }}
                  onClick={handleNativePick}
                >
                  <FolderOpen size={14} />
                  <span>Choose folder…</span>
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 10 }}>
              <div className="form-field">
                <label className="form-label" htmlFor="vault-path-input">
                  Folder path on disk
                </label>
                <input
                  id="vault-path-input"
                  className="text-input"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}
                  placeholder="/path/to/your/vault"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="vault-name-input">
                  Vault name (optional)
                </label>
                <input
                  id="vault-name-input"
                  className="text-input"
                  placeholder="e.g. Personal"
                  value={vaultName}
                  onChange={(e) => setVaultName(e.target.value)}
                />
              </div>
            </div>

            {/* Real Local Filesystem Browser */}
            {listing && (
              <div className="dir-browser">
                <div className="dir-browser-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {listing.parent && (
                      <button
                        type="button"
                        className="tree-mini-btn"
                        title="Go up one folder"
                        onClick={() => void loadDir(listing.parent)}
                      >
                        <ArrowUp size={13} />
                      </button>
                    )}
                    <span className="tree-label" title={listing.path}>
                      {listing.path}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ height: 26, fontSize: 11.5, padding: '0 8px' }}
                      onClick={() => setFolderPath(listing.path)}
                    >
                      Use this folder
                    </button>
                    <button
                      type="button"
                      className="tree-mini-btn"
                      title="Create new folder here"
                      onClick={() => setCreatingSubdir((v) => !v)}
                    >
                      <FolderPlus size={14} />
                    </button>
                  </div>
                </div>

                {creatingSubdir && (
                  <div style={{ display: 'flex', gap: 6, padding: 8, borderBottom: '1px solid var(--border)' }}>
                    <input
                      autoFocus
                      className="text-input"
                      style={{ flex: 1, height: 30, fontSize: 12.5 }}
                      placeholder="New folder name..."
                      value={newSubfolderName}
                      onChange={(e) => setNewSubfolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleCreateLocalFolder();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ height: 30, fontSize: 12 }}
                      onClick={() => void handleCreateLocalFolder()}
                    >
                      Create
                    </button>
                  </div>
                )}

                <div className="dir-browser-list">
                  {listing.entries.length === 0 ? (
                    <div style={{ padding: '14px 10px', fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
                      No subfolders here. Click “Use this folder” above to open it as a vault.
                    </div>
                  ) : (
                    listing.entries.map((entry) => (
                      <button
                        key={entry.path}
                        type="button"
                        className="dir-item"
                        onClick={() => setFolderPath(entry.path)}
                        onDoubleClick={() => {
                          setFolderPath(entry.path);
                          void loadDir(entry.path);
                        }}
                      >
                        <span className="dropdown-item-left">
                          <Folder size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                          <span className="tree-label">{entry.name}</span>
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {entry.hasMaps && <span className="badge-soft">Maps</span>}
                          <span
                            style={{ fontSize: 11, color: 'var(--text-muted)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setFolderPath(entry.path);
                              void loadDir(entry.path);
                            }}
                          >
                            Open →
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={seedSample}
                onChange={(e) => setSeedSample(e.target.checked)}
              />
              <span>Create a starter Welcome map if this folder has no maps yet</span>
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button id="btn-confirm-open-vault" type="submit" className="btn-primary" disabled={busy}>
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
