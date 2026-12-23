import React from 'react';
import { ArrowUpRight, CornerDownRight, Maximize2, Minus, Plus } from 'lucide-react';

interface BottomBarProps {
  zoom: number;
  readOnly?: boolean;
  canAddSibling: boolean;
  isConnecting: boolean;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  detailsOpen: boolean;
  onAddChild: () => void;
  onAddSibling: () => void;
  onStartConnect: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onFitToScreen: () => void;
}

export const BottomBar: React.FC<BottomBarProps> = ({
  zoom,
  readOnly = false,
  canAddSibling,
  isConnecting,
  sidebarOpen,
  inspectorOpen,
  detailsOpen,
  onAddChild,
  onAddSibling,
  onStartConnect,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFitToScreen,
}) => {
  const leftOffset = sidebarOpen ? 286 : 0;
  const rightOffset = detailsOpen ? 412 : inspectorOpen ? 298 : 0;
  const shiftX = (leftOffset - rightOffset) / 2;

  return (
    <div
      className="bottom-bar floating-chrome"
      role="toolbar"
      aria-label="Canvas quick controls"
      style={{ left: `calc(50% + ${shiftX}px)` }}
    >
      {!readOnly && (
        <>
          <button
            id="btn-add-child"
            className="icon-btn"
            title="Add child node (Tab)"
            onClick={onAddChild}
          >
            <CornerDownRight size={15} />
            <span>Child</span>
          </button>

          <button
            id="btn-add-sibling"
            className="icon-btn"
            title="Add sibling node (Return)"
            disabled={!canAddSibling}
            onClick={onAddSibling}
          >
            <Plus size={15} />
            <span>Sibling</span>
          </button>

          <button
            id="btn-connect-node"
            className={`icon-btn ${isConnecting ? 'active' : ''}`}
            title={isConnecting ? 'Cancel connect mode (Esc)' : 'Connect to another node (Ctrl+Shift+L)'}
            onClick={onStartConnect}
          >
            <ArrowUpRight size={15} />
            <span>Connect</span>
          </button>

          <div className="topbar-divider" />
        </>
      )}

      <button className="icon-btn" title="Zoom out (Ctrl+-)" onClick={onZoomOut}>
        <Minus size={14} />
      </button>

      <button className="zoom-label" title="Reset zoom to 100% (Ctrl+1)" onClick={onResetZoom}>
        {Math.round(zoom * 100)}%
      </button>

      <button className="icon-btn" title="Zoom in (Ctrl+=)" onClick={onZoomIn}>
        <Plus size={14} />
      </button>

      <button
        id="btn-fit-screen"
        className="icon-btn"
        title="Fit map to screen (Ctrl+0)"
        onClick={onFitToScreen}
      >
        <Maximize2 size={14} />
      </button>
    </div>
  );
};
