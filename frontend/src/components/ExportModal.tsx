import React, { useState } from 'react';
import { Code2, FileJson, FileText, Image as ImageIcon, X } from 'lucide-react';
import { errorMessage } from '../state/errors';
import { MAP_FILE_SUFFIX } from '../state/schemaVersion';
import type { MindMap } from '../types/mindmap';
import {
  exportAsJson,
  exportAsMarkdown,
  exportAsPng,
  exportAsSvg,
} from '../state/exportImport';

interface ExportModalProps {
  map: MindMap;
  isDark: boolean;
  onClose: () => void;
  onExported: (msg: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  map,
  isDark,
  onClose,
  onExported,
}) => {
  const [darkBg, setDarkBg] = useState(isDark);
  const [transparent, setTransparent] = useState(false);
  const [scale, setScale] = useState<1 | 2 | 3>(2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runExport = async (fileName: string, write: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await write();
      onExported(`Exported ${fileName}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, `Could not export ${fileName}`));
    } finally {
      setBusy(false);
    }
  };

  const handlePng = () =>
    runExport(`${map.title}.png (${scale}×)`, () =>
      exportAsPng(map, { dark: darkBg, transparent, scale }),
    );
  const handleSvg = () =>
    runExport(`${map.title}.svg`, () => exportAsSvg(map, { dark: darkBg, transparent }));
  const handleMarkdown = () => runExport(`${map.title}.md`, () => exportAsMarkdown(map));
  const handleJson = () => runExport(`${map.title}${MAP_FILE_SUFFIX}`, () => exportAsJson(map));

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Export mind map">
        <div className="modal-header">
          <h2 className="modal-title">Export “{map.title}”</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="error-banner">{error}</div>}

          {/* Visual options for PNG / SVG */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span className="section-label">Image & vector options</span>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="segmented">
                <button
                  type="button"
                  className={`segmented-btn ${!darkBg ? 'active' : ''}`}
                  disabled={busy}
                  onClick={() => setDarkBg(false)}
                >
                  Light
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${darkBg ? 'active' : ''}`}
                  disabled={busy}
                  onClick={() => setDarkBg(true)}
                >
                  Dark
                </button>
              </div>

              <div className="segmented">
                {([1, 2, 3] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`segmented-btn ${scale === s ? 'active' : ''}`}
                    disabled={busy}
                    onClick={() => setScale(s)}
                  >
                    {s}× PNG
                  </button>
                ))}
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={transparent}
                disabled={busy}
                onChange={(e) => setTransparent(e.target.checked)}
              />
              <span>Transparent background</span>
            </label>
          </div>

          <div className="export-grid">
            <button
              type="button"
              className="export-option"
              disabled={busy}
              onClick={() => void handlePng()}
            >
              <span className="export-option-title">
                <ImageIcon size={16} style={{ color: 'var(--accent-text)' }} />
                <span>{busy ? 'Exporting…' : 'PNG image'}</span>
              </span>
              <span className="export-option-desc">
                Crisp {scale}× raster image for slides and notes.
              </span>
            </button>

            <button
              type="button"
              className="export-option"
              disabled={busy}
              onClick={() => void handleSvg()}
            >
              <span className="export-option-title">
                <Code2 size={16} style={{ color: 'var(--accent-text)' }} />
                <span>SVG vector</span>
              </span>
              <span className="export-option-desc">
                Infinitely scalable vector graphics file.
              </span>
            </button>

            <button
              type="button"
              className="export-option"
              disabled={busy}
              onClick={() => void handleMarkdown()}
            >
              <span className="export-option-title">
                <FileText size={16} style={{ color: 'var(--accent-text)' }} />
                <span>Markdown (.md)</span>
              </span>
              <span className="export-option-desc">
                Clean nested headings and bullet outline.
              </span>
            </button>

            <button
              type="button"
              className="export-option"
              disabled={busy}
              onClick={() => void handleJson()}
            >
              <span className="export-option-title">
                <FileJson size={16} style={{ color: 'var(--accent-text)' }} />
                <span>YourMind (.ymind)</span>
              </span>
              <span className="export-option-desc">
                Full lossless .ymind backup file.
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
