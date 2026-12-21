import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { UpdateStatus } from '../types/mindmap';
import { MarkdownView } from './MarkdownView';

interface UpdateModalProps {
  status: UpdateStatus;
  autoCheckUpdates: boolean;
  onCheckNow: () => void;
  onDownload: () => void;
  onRestart: () => void;
  onSkipVersion: (ver: string) => void;
  onOpenReleaseUrl: (url?: string) => void;
  onOpenUrl: (url: string) => void;
  onToggleAutoCheck: (enabled: boolean) => void;
  onClose: () => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatVersion(ver?: string): string {
  if (!ver) return 'v0.0.0-dev';
  return ver.startsWith('v') ? ver : `v${ver}`;
}

function formatDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  status,
  autoCheckUpdates,
  onCheckNow,
  onDownload,
  onRestart,
  onSkipVersion,
  onOpenReleaseUrl,
  onOpenUrl,
  onToggleAutoCheck,
  onClose,
}) => {
  const isBusy =
    status.state === 'checking' ||
    status.state === 'downloading' ||
    status.state === 'verifying' ||
    status.state === 'installing';

  const progressPct =
    status.total && status.total > 0 && status.downloaded !== undefined
      ? Math.min(100, Math.max(0, Math.round((status.downloaded / status.total) * 100)))
      : null;

  const publishedDate = formatDate(status.publishedAt);
  const releases = status.releases ?? [];

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div
        id="update-modal"
        className="modal-card wide"
        role="dialog"
        aria-modal="true"
        aria-label="Software update"
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 className="modal-title">Software Update</h2>
            <span className="badge-soft">{formatVersion(status.currentVersion)}</span>
          </div>
          <button
            className="icon-btn"
            onClick={onClose}
            title="Close"
            disabled={status.state === 'installing'}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Checking */}
          {status.state === 'checking' && (
            <div className="update-status-card">
              <div className="update-status-icon accent">
                <Loader2 size={22} style={{ animation: 'spin 1s linear infinite' }} />
              </div>
              <div className="update-status-copy">
                <div className="update-status-title">Checking for updates…</div>
                <p className="section-hint">
                  Querying GitHub Releases for newer versions of YourMind.
                </p>
              </div>
            </div>
          )}

          {/* Idle / Up to date */}
          {(status.state === 'idle' || status.state === 'up-to-date') && (
            <div className="update-status-card">
              <div className="update-status-icon accent">
                <CheckCircle2 size={22} />
              </div>
              <div className="update-status-copy">
                <div className="update-status-title">
                  {status.state === 'up-to-date'
                    ? 'YourMind is up to date'
                    : 'Check for a newer release'}
                </div>
                <p className="section-hint">
                  Running {formatVersion(status.currentVersion)}.
                  {status.checkedAt
                    ? ` Last checked ${new Date(status.checkedAt).toLocaleTimeString()}.`
                    : ' Click below to check GitHub Releases.'}
                </p>
              </div>
            </div>
          )}

          {/* Available */}
          {status.state === 'available' && (
            <>
              <div className="update-status-card highlight">
                <div className="update-status-icon accent">
                  <Sparkles size={22} />
                </div>
                <div className="update-status-copy">
                  <div className="update-status-title">
                    {status.releaseName || `YourMind ${formatVersion(status.latestVersion)} is available`}
                  </div>
                  <div className="update-version-row">
                    <span className="update-version-pill">{formatVersion(status.currentVersion)}</span>
                    <span className="crumb-sep">→</span>
                    <span className="update-version-pill next">
                      {formatVersion(status.latestVersion)}
                    </span>
                    {publishedDate && <span className="section-hint">· {publishedDate}</span>}
                    {status.assetSize ? (
                      <span className="section-hint">· {formatBytes(status.assetSize)}</span>
                    ) : null}
                  </div>
                </div>
              </div>

              {releases.length > 0 && (
                <div
                  className="update-notes-box"
                  role="region"
                  aria-label="Release notes"
                  tabIndex={0}
                >
                  <div className="section-label">
                    {releases.length > 1
                      ? `Changes since ${formatVersion(status.currentVersion)} · ${releases.length} releases`
                      : `Changes since ${formatVersion(status.currentVersion)}`}
                  </div>
                  {releases.map((release) => (
                    <section key={release.version} className="update-release">
                      <div className="update-version-row">
                        <span className="update-version-pill">{formatVersion(release.version)}</span>
                        <span className="section-hint">{formatDate(release.publishedAt)}</span>
                      </div>
                      {release.notes ? (
                        <MarkdownView content={release.notes} onOpenUrl={onOpenUrl} />
                      ) : (
                        <p className="section-hint">This release has no notes.</p>
                      )}
                    </section>
                  ))}
                </div>
              )}

              {status.releasesIncomplete && (
                <p className="section-hint">
                  Some earlier release notes could not be loaded. See GitHub Releases for the full
                  list.
                </p>
              )}

              {!status.canAutoInstall && (
                <p className="section-hint">
                  This release does not contain an in-place update archive for your platform.
                  Download the installer directly from GitHub Releases.
                </p>
              )}
            </>
          )}

          {/* Downloading / Verifying / Installing */}
          {(status.state === 'downloading' ||
            status.state === 'verifying' ||
            status.state === 'installing') && (
            <div className="update-progress-panel">
              <div className="update-status-card">
                <div className="update-status-icon accent">
                  {status.state === 'verifying' ? (
                    <ShieldCheck size={22} />
                  ) : (
                    <Loader2 size={22} style={{ animation: 'spin 1s linear infinite' }} />
                  )}
                </div>
                <div className="update-status-copy">
                  <div className="update-status-title">
                    {status.state === 'downloading'
                      ? `Downloading ${formatVersion(status.latestVersion)}…`
                      : status.state === 'verifying'
                        ? 'Verifying SHA-256 checksum…'
                        : 'Staging update bundle…'}
                  </div>
                  <p className="section-hint">
                    {status.state === 'downloading' && status.total
                      ? `${formatBytes(status.downloaded)} of ${formatBytes(status.total)}${progressPct !== null ? ` (${progressPct}%)` : ''}`
                      : status.assetName || 'Validating integrity before swap.'}
                  </p>
                </div>
              </div>

              <div className="update-progress-track">
                <div
                  className={`update-progress-bar ${progressPct === null ? 'indeterminate' : ''}`}
                  style={progressPct !== null ? { width: `${progressPct}%` } : undefined}
                />
              </div>
            </div>
          )}

          {/* Ready to restart */}
          {status.state === 'ready' && (
            <div className="update-status-card highlight">
              <div className="update-status-icon accent">
                <CheckCircle2 size={22} />
              </div>
              <div className="update-status-copy">
                <div className="update-status-title">
                  Ready to install {formatVersion(status.latestVersion)}
                </div>
                <p className="section-hint">
                  The update has been verified and staged. Any unsaved mind map edits will be
                  flushed to disk before YourMind swaps the bundle and relaunches.
                </p>
              </div>
            </div>
          )}

          {/* Error */}
          {status.state === 'error' && (
            <div className="update-status-card error">
              <div className="update-status-icon danger">
                <AlertCircle size={22} />
              </div>
              <div className="update-status-copy">
                <div className="update-status-title">Update check failed</div>
                <p className="section-hint" style={{ color: 'var(--danger)' }}>
                  {status.errorMessage || 'Could not reach GitHub Releases.'}
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
          <label className="checkbox-row" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={autoCheckUpdates}
              onChange={(e) => onToggleAutoCheck(e.target.checked)}
            />
            <span>Check on launch</span>
          </label>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, whiteSpace: 'nowrap' }}>
            {status.state === 'available' && status.latestVersion && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => onSkipVersion(status.latestVersion!)}
              >
                Skip version
              </button>
            )}

            {(status.state === 'available' || status.state === 'error') && status.releaseUrl && (
              <button
                type="button"
                className={status.state === 'available' && !status.canAutoInstall ? 'btn-primary' : 'btn-secondary'}
                onClick={() => onOpenReleaseUrl(status.releaseUrl)}
              >
                <ExternalLink size={14} />
                <span>GitHub Release</span>
              </button>
            )}

            {status.state === 'available' && status.canAutoInstall && (
              <button
                id="btn-update-download"
                type="button"
                className="btn-primary"
                onClick={onDownload}
              >
                <Download size={14} />
                <span>Download &amp; Install</span>
              </button>
            )}

            {status.state === 'ready' && (
              <button
                id="btn-update-restart"
                type="button"
                className="btn-primary"
                onClick={onRestart}
              >
                <RotateCcw size={14} />
                <span>Restart &amp; Apply</span>
              </button>
            )}

            {(status.state === 'idle' || status.state === 'up-to-date' || status.state === 'error') && (
              <button
                id="btn-update-check-now"
                type="button"
                className="btn-primary"
                onClick={onCheckNow}
              >
                <RefreshCw size={14} />
                <span>{status.state === 'error' ? 'Try again' : 'Check for updates'}</span>
              </button>
            )}

            {status.state !== 'ready' && (
              <button
                type="button"
                className="btn-secondary"
                disabled={status.state === 'installing'}
                onClick={onClose}
              >
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
