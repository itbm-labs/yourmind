import type React from 'react';
import { Blocks, FilePlus, FolderOpen, GitBranch } from 'lucide-react';

interface EmptyStateProps {
  /** Name of the open vault, or null if no vault is open. */
  vaultName: string | null;
  /** Number of Obsidian vaults found on this computer. */
  obsidianVaultCount: number;
  onCreateMap: () => void;
  onOpenVaultModal: () => void;
  onOpenObsidian: () => void;
}

/** Fills the canvas area when no map is open. */
export const EmptyState: React.FC<EmptyStateProps> = ({
  vaultName,
  obsidianVaultCount,
  onCreateMap,
  onOpenVaultModal,
  onOpenObsidian,
}) => (
  <main className="empty-state">
    <div className="empty-card floating-chrome">
      <div className="empty-logo">
        <GitBranch size={26} />
      </div>
      <h1 className="empty-title">
        {vaultName !== null ? `Welcome to ${vaultName}` : 'YourMind'}
      </h1>
      <p className="empty-desc">
        {vaultName !== null
          ? 'This vault does not have a mind map open yet. Create your first .ymind map inside any folder and press Tab or Return to branch effortlessly.'
          : 'Fast, keyboard-first mind mapping stored directly inside your own local vault folders. Plain .ymind files — no AI, no cloud, no sync.'}
      </p>
      <div className="empty-actions">
        {vaultName !== null ? (
          <button id="btn-create-first-map" className="btn-primary" onClick={onCreateMap}>
            <FilePlus size={15} />
            <span>Create mind map</span>
          </button>
        ) : (
          <button id="btn-open-first-vault" className="btn-primary" onClick={onOpenVaultModal}>
            <FolderOpen size={15} />
            <span>Open or create a vault folder</span>
          </button>
        )}
        {vaultName !== null && (
          <button className="btn-secondary" onClick={onOpenVaultModal}>
            <FolderOpen size={15} />
            <span>Switch vault</span>
          </button>
        )}
        {obsidianVaultCount > 0 && (
          <button className="btn-secondary" onClick={onOpenObsidian}>
            <Blocks size={15} />
            <span>Obsidian vaults ({obsidianVaultCount})</span>
          </button>
        )}
      </div>
    </div>
  </main>
);
