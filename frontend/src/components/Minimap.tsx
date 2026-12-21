import React, { useRef } from 'react';
import type { LayoutResult } from '../state/layoutEngine';
import type { CameraState } from '../state/camera';

interface MinimapProps {
  layoutResult: LayoutResult;
  camera: CameraState;
  viewportWidth: number;
  viewportHeight: number;
  sidebarOpen: boolean;
  onPanToWorld: (worldX: number, worldY: number) => void;
}

export const Minimap: React.FC<MinimapProps> = ({
  layoutResult,
  camera,
  viewportWidth,
  viewportHeight,
  sidebarOpen,
  onPanToWorld,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  const pad = 120;
  const minX = layoutResult.bounds.minX - pad;
  const minY = layoutResult.bounds.minY - pad;
  const width = Math.max(300, layoutResult.bounds.width + pad * 2);
  const height = Math.max(200, layoutResult.bounds.height + pad * 2);

  // Current viewport box in world coordinates
  const vpLeft = -camera.x / camera.zoom;
  const vpTop = -camera.y / camera.zoom;
  const vpW = viewportWidth / camera.zoom;
  const vpH = viewportHeight / camera.zoom;

  const panFromClient = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;

    const ctm = svg.getScreenCTM?.();
    if (ctm) {
      try {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const worldPt = pt.matrixTransform(ctm.inverse());
        if (Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
          onPanToWorld(worldPt.x, worldPt.y);
          return;
        }
      } catch {
        // Fall through to uniform preserveAspectRatio="xMidYMid meet" calculation
      }
    }

    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scale = Math.min(rect.width / width, rect.height / height);
    const renderedW = width * scale;
    const renderedH = height * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;
    const worldX = minX + (clientX - rect.left - offsetX) / scale;
    const worldY = minY + (clientY - rect.top - offsetY) / scale;
    onPanToWorld(worldX, worldY);
  };

  return (
    <div className={`minimap-card floating-chrome ${sidebarOpen ? 'with-sidebar' : ''}`}>
      <svg
        ref={svgRef}
        className="minimap-svg"
        viewBox={`${minX} ${minY} ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        onMouseDown={(e) => {
          e.stopPropagation();
          draggingRef.current = true;
          panFromClient(e.clientX, e.clientY);
        }}
        onMouseMove={(e) => {
          if (draggingRef.current) panFromClient(e.clientX, e.clientY);
        }}
        onMouseUp={() => {
          draggingRef.current = false;
        }}
        onMouseLeave={() => {
          draggingRef.current = false;
        }}
      >
        {layoutResult.nodes.map((n) => (
          <rect
            key={n.id}
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx={n.depth === 1 ? n.h / 2 : 6}
            fill={n.color}
            opacity={n.depth <= 1 ? 0.92 : 0.6}
          />
        ))}
        <rect
          x={vpLeft}
          y={vpTop}
          width={vpW}
          height={vpH}
          rx={12}
          fill="rgba(13, 138, 120, 0.08)"
          stroke="var(--accent)"
          strokeWidth={Math.max(4, width * 0.008)}
        />
      </svg>
    </div>
  );
};
