import React from 'react';
import { AlertTriangle, ArrowUpCircle, Eye, Lock } from 'lucide-react';
import type { VersionCheck } from '../types/mindmap';

interface VersionGuardOverlayProps {
  mode: 'desktop' | 'obsidian';
  mapTitle: string;
  compatibility: VersionCheck;
  onOpenUpdates?: () => void;
  onPreviewReadOnly?: () => void;
}

function fmtVersion(v?: string): string {
  if (!v) return '';
  return v.startsWith('v') ? v : `v${v}`;
}

export const VersionGuardOverlay: React.FC<VersionGuardOverlayProps> = ({
  mode,
  mapTitle,
  compatibility,
  onOpenUpdates,
  onPreviewReadOnly,
}) => {
  const isHardSchemaBlock = compatibility.status === 'update-required';
  const canPreviewReadOnly =
    compatibility.status === 'newer-app-version' &&
    compatibility.fileSchemaVersion <= compatibility.supportedSchemaVersion &&
    Boolean(onPreviewReadOnly);

  const fileVerLabel = compatibility.fileAppVersion
    ? `YourMind ${fmtVersion(compatibility.fileAppVersion)}`
    : `schema v${compatibility.fileSchemaVersion}`;

  const currentVerLabel = compatibility.currentAppVersion
    ? `YourMind ${fmtVersion(compatibility.currentAppVersion)}`
    : `schema v${compatibility.supportedSchemaVersion}`;

  return (
    <div className="version-guard-backdrop" role="alertdialog" aria-modal="false">
      <div className="version-guard-card floating-chrome">
        <div className="version-guard-icon">
          {isHardSchemaBlock ? <Lock size={22} /> : <AlertTriangle size={22} />}
        </div>

        <h2 className="version-guard-title">
          {isHardSchemaBlock
            ? 'Update required to open this mind map'
            : 'Created with a newer version of YourMind'}
        </h2>

        <p className="version-guard-desc">
          {compatibility.reason ||
            `“${mapTitle}” was saved with ${fileVerLabel}, which is newer than ${currentVerLabel}. Editing is locked to prevent losing newer features or formatting.`}
        </p>

        <div className="version-guard-meta">
          <span className="badge-warn">
            File: {fileVerLabel} (schema v{compatibility.fileSchemaVersion})
          </span>
          <span className="badge-neutral">
            Installed: {currentVerLabel} (schema v{compatibility.supportedSchemaVersion})
          </span>
        </div>

        {mode === 'obsidian' && (
          <p className="section-hint" style={{ maxWidth: 400, margin: 0 }}>
            Open <strong>YourMind</strong> on desktop, click <strong>Obsidian</strong> in the top
            bar, and choose <strong>Upgrade</strong> to update this vault&rsquo;s plugin.
          </p>
        )}

        <div className="version-guard-actions">
          {mode === 'desktop' && onOpenUpdates && (
            <button type="button" className="btn-primary" onClick={onOpenUpdates}>
              <ArrowUpCircle size={15} />
              <span>Check for updates</span>
            </button>
          )}
          {canPreviewReadOnly && onPreviewReadOnly && (
            <button type="button" className="btn-secondary" onClick={onPreviewReadOnly}>
              <Eye size={15} />
              <span>Preview read-only</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
