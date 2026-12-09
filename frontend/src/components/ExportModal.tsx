import React, { useState } from 'react';
import { Code2, FileJson, FileText, Image as ImageIcon, X } from 'lucide-react';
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

  const handlePng = async () => {
    try {
      setError(null);
      await exportAsPng(map, { dark: darkBg, transparent, scale });
      onExported(`Exported ${map.title}.png (${scale}×)`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PNG export failed');
    }
  };

  const handleSvg = () => {
    exportAsSvg(map, { dark: darkBg, transparent });
    onExported(`Exported ${map.title}.svg`);
    onClose();
  };

  const handleMarkdown = () => {
    exportAsMarkdown(map);
    onExported(`Exported ${map.title}.md`);
    onClose();
  };

  const handleJson = () => {
    exportAsJson(map);
    onExported(`Exported ${map.title}.ymind.json`);
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Export mind map">
        <div className="modal-header">
          <h2 className="modal-title">Export “{map.title}”</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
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
                  className={`segmented-btn ${!darkBg ? 'active' : ''}`}
                  onClick={() => setDarkBg(false)}
                >
                  Light
                </button>
                <button
                  className={`segmented-btn ${darkBg ? 'active' : ''}`}
                  onClick={() => setDarkBg(true)}
                >
                  Dark
                </button>
              </div>

              <div className="segmented">
                {([1, 2, 3] as const).map((s) => (
                  <button
                    key={s}
                    className={`segmented-btn ${scale === s ? 'active' : ''}`}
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
                onChange={(e) => setTransparent(e.target.checked)}
              />
              <span>Transparent background</span>
            </label>
          </div>

          <div className="export-grid">
            <button className="export-option" onClick={() => void handlePng()}>
              <span className="export-option-title">
                <ImageIcon size={16} style={{ color: 'var(--accent-text)' }} />
                <span>PNG image</span>
              </span>
              <span className="export-option-desc">
                Crisp {scale}× raster image for slides and notes.
              </span>
            </button>

            <button className="export-option" onClick={handleSvg}>
              <span className="export-option-title">
                <Code2 size={16} style={{ color: 'var(--accent-text)' }} />
                <span>SVG vector</span>
              </span>
              <span className="export-option-desc">
                Infinitely scalable vector graphics file.
              </span>
            </button>

            <button className="export-option" onClick={handleMarkdown}>
              <span className="export-option-title">
                <FileText size={16} style={{ color: 'var(--accent-text)' }} />
                <span>Markdown (.md)</span>
              </span>
              <span className="export-option-desc">
                Clean nested headings and bullet outline.
              </span>
            </button>

            <button className="export-option" onClick={handleJson}>
              <span className="export-option-title">
                <FileJson size={16} style={{ color: 'var(--accent-text)' }} />
                <span>YourMind JSON</span>
              </span>
              <span className="export-option-desc">
                Full lossless .ymind.json backup file.
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
