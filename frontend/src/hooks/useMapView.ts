import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type CameraState, zoomCameraAt } from '../state/camera';
import { computeLayout, unionBounds } from '../state/layoutEngine';
import { resolveEffectiveRootNode } from '../state/mapHelpers';
import { computeRoutedRelationships, resolveRelationshipStyle } from '../state/relationshipLayout';
import type { MindNode } from '../types/mindmap';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';

const ZOOM_STEP = 1.18;

/** Layout of the open map, and the camera that pans and zooms over it. */
export function useMapView({
  session,
  panels,
  isDark,
  sidebarOpen,
  rootRef,
}: {
  session: MapSession;
  panels: Panels;
  isDark: boolean;
  sidebarOpen: boolean;
  rootRef: React.RefObject<HTMLElement | null>;
}) {
  const { activeMapPath, selectedId, focusNodeId, activeMap } = session;
  const { inspectorOpen, detailsOpen } = panels;

  const [viewportSize, setViewportSize] = useState({ width: 1280, height: 800 });
  const [camera, setCamera] = useState<CameraState>({ x: 640, y: 400, zoom: 1 });

  // The editor can be one pane of a larger window, so measure the editor and not the window.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el;
      // A pane has no size while its tab is hidden. Keep the last size for when it returns.
      if (width === 0 || height === 0) return;
      setViewportSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [rootRef]);

  // Effective root respects Focus Mode
  const effectiveRoot = useMemo<MindNode | null>(() => {
    if (!activeMap) return null;
    return resolveEffectiveRootNode(activeMap, focusNodeId);
  }, [activeMap, focusNodeId]);

  const layoutResult = useMemo(() => {
    if (!activeMap || !effectiveRoot) return null;
    return computeLayout(effectiveRoot, activeMap.settings, isDark, activeMap.root);
  }, [activeMap, effectiveRoot, isDark]);

  // Fit current map cleanly into available canvas area
  const fitToScreen = useCallback(
    (overrideLayout = layoutResult) => {
      if (!overrideLayout) return;
      const leftPad = sidebarOpen ? 304 : 36;
      const rightPad = detailsOpen ? 426 : inspectorOpen ? 316 : 36;
      const topPad = 82;
      const bottomPad = 82;

      const availW = Math.max(280, viewportSize.width - leftPad - rightPad);
      const availH = Math.max(220, viewportSize.height - topPad - bottomPad);

      const relBounds = activeMap
        ? computeRoutedRelationships(
            activeMap.relationships,
            overrideLayout,
            activeMap.root,
            activeMap.settings.layout,
            resolveRelationshipStyle(activeMap.settings),
          ).bounds
        : null;
      const { minX, minY, maxX, maxY } = unionBounds(overrideLayout.bounds, relBounds);

      const contentW = Math.max(120, maxX - minX + 80);
      const contentH = Math.max(90, maxY - minY + 80);

      const zoom = Math.min(1.25, Math.max(0.35, Math.min(availW / contentW, availH / contentH)));
      const contentMidX = (minX + maxX) / 2;
      const contentMidY = (minY + maxY) / 2;

      const targetCenterX = leftPad + availW / 2;
      const targetCenterY = topPad + availH / 2;

      setCamera({
        zoom,
        x: targetCenterX - contentMidX * zoom,
        y: targetCenterY - contentMidY * zoom,
      });
    },
    [layoutResult, activeMap, sidebarOpen, inspectorOpen, detailsOpen, viewportSize],
  );

  /** Changes zoom around the centre of the editor. */
  const zoomTo = useCallback(
    (nextZoom: (current: number) => number) => {
      setCamera((prev) =>
        zoomCameraAt(prev, nextZoom(prev.zoom), viewportSize.width / 2, viewportSize.height / 2),
      );
    },
    [viewportSize],
  );

  const zoomIn = () => zoomTo((zoom) => zoom * ZOOM_STEP);
  const zoomOut = () => zoomTo((zoom) => zoom / ZOOM_STEP);
  const resetZoom = () => zoomTo(() => 1);

  /** Moves the camera so that a point on the map is in the centre of the editor. */
  const panToWorld = (worldX: number, worldY: number) => {
    setCamera((prev) => ({
      ...prev,
      x: viewportSize.width / 2 - worldX * prev.zoom,
      y: viewportSize.height / 2 - worldY * prev.zoom,
    }));
  };

  // Smoothly pan camera if a newly selected/edited node falls outside comfortable margins
  const ensureNodeVisible = useCallback(
    (nodeId: string, currentLayout = layoutResult) => {
      if (!currentLayout) return;
      const pos = currentLayout.nodeMap.get(nodeId);
      if (!pos) return;

      const leftMargin = sidebarOpen ? 304 : 44;
      const rightMargin = detailsOpen ? 426 : inspectorOpen ? 316 : 44;
      const topMargin = 84;
      const bottomMargin = 88;

      setCamera((prev) => {
        const sx1 = pos.x * prev.zoom + prev.x;
        const sx2 = (pos.x + pos.w) * prev.zoom + prev.x;
        const sy1 = pos.y * prev.zoom + prev.y;
        const sy2 = (pos.y + pos.h) * prev.zoom + prev.y;

        let nx = prev.x;
        let ny = prev.y;
        if (sx1 < leftMargin) nx += leftMargin - sx1 + 24;
        else if (sx2 > viewportSize.width - rightMargin) {
          nx -= sx2 - (viewportSize.width - rightMargin) + 24;
        }
        if (sy1 < topMargin) ny += topMargin - sy1 + 24;
        else if (sy2 > viewportSize.height - bottomMargin) {
          ny -= sy2 - (viewportSize.height - bottomMargin) + 24;
        }
        if (nx === prev.x && ny === prev.y) return prev;
        return { ...prev, x: nx, y: ny };
      });
    },
    [layoutResult, sidebarOpen, inspectorOpen, detailsOpen, viewportSize],
  );

  // Auto-fit when opening a different map or toggling focus mode / layout
  const fitTriggerRef = useRef<string>('');

  useEffect(() => {
    if (!layoutResult || !activeMapPath) return;
    const key = `${activeMapPath}::${focusNodeId ?? ''}::${activeMap?.settings.layout ?? ''}`;
    if (fitTriggerRef.current !== key) {
      fitTriggerRef.current = key;
      fitToScreen(layoutResult);
    }
  }, [layoutResult, activeMapPath, focusNodeId, activeMap?.settings.layout, fitToScreen]);

  // Auto-keep selected node visible when navigating or creating nodes
  useEffect(() => {
    if (selectedId && layoutResult) {
      ensureNodeVisible(selectedId, layoutResult);
    }
  }, [selectedId, layoutResult, ensureNodeVisible]);

  return {
    viewportSize,
    camera,
    setCamera,
    effectiveRoot,
    layoutResult,
    fitToScreen,
    zoomIn,
    zoomOut,
    resetZoom,
    panToWorld,
  };
}

export type MapView = ReturnType<typeof useMapView>;
