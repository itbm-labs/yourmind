export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.6;

/**
 * Zooms to `nextZoom` (clamped to the supported range) while keeping the world
 * point under the screen position (`anchorX`, `anchorY`) in place.
 */
export function zoomCameraAt(
  camera: CameraState,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
): CameraState {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
  const ratio = zoom / camera.zoom;
  return {
    zoom,
    x: anchorX - (anchorX - camera.x) * ratio,
    y: anchorY - (anchorY - camera.y) * ratio,
  };
}
