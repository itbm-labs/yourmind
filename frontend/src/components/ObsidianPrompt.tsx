import type React from 'react';
import { Blocks, X } from 'lucide-react';
import type { ObsidianVaultInfo } from '../types/mindmap';

interface ObsidianPromptProps {
  vault: ObsidianVaultInfo;
  onOpen: () => void;
  onDismiss: () => void;
}

function describePrompt(vault: ObsidianVaultInfo): { title: string; text: string; action: string } {
  switch (vault.pluginStatus) {
    case 'upgrade-available':
      return {
        title: 'Obsidian plugin update',
        text: `Upgrade YourMind in Obsidian from v${vault.installedVersion} → v${vault.bundledVersion}.`,
        action: 'Upgrade plugin…',
      };
    case 'not-installed':
      return {
        title: 'Obsidian vault detected',
        text: 'Install the portable YourMind plugin to edit .ymind maps directly inside Obsidian.',
        action: 'Install plugin…',
      };
    default:
      return {
        title: 'Legacy .ymind.json maps',
        text: `Convert ${vault.legacyMapCount} legacy .ymind.json file${vault.legacyMapCount === 1 ? '' : 's'} to .ymind so Obsidian recognises them natively.`,
        action: 'Migrate files…',
      };
  }
}

/** Sidebar banner that offers the next useful step for a vault that Obsidian also uses. */
export const ObsidianPrompt: React.FC<ObsidianPromptProps> = ({ vault, onOpen, onDismiss }) => {
  const { title, text, action } = describePrompt(vault);
  return (
    <div className="obsidian-prompt-banner" role="region" aria-label="Obsidian integration prompt">
      <div className="obsidian-prompt-header">
        <span className="obsidian-prompt-title">
          <Blocks size={13} style={{ color: 'var(--accent-text)' }} />
          <span>{title}</span>
        </span>
        <button
          type="button"
          className="icon-btn"
          style={{ height: 20, width: 20, padding: 0 }}
          title="Dismiss for this vault"
          aria-label="Dismiss Obsidian prompt"
          onClick={onDismiss}
        >
          <X size={12} />
        </button>
      </div>
      <p className="obsidian-prompt-copy">{text}</p>
      <div className="obsidian-prompt-actions">
        <button
          type="button"
          className="btn-primary"
          style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
          onClick={onOpen}
        >
          {action}
        </button>
      </div>
    </div>
  );
};
