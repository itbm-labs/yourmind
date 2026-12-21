import { expect, it } from 'vitest';
import { zoomCameraAt } from './camera';

it.each([0.5, 1.5, 100, 0])('keeps the anchored point still when zooming to %s', (nextZoom) => {
  const camera = { x: 40, y: -25, zoom: 0.8 };
  const next = zoomCameraAt(camera, nextZoom, 300, 200);
  expect((300 - next.x) / next.zoom).toBeCloseTo((300 - camera.x) / camera.zoom);
  expect((200 - next.y) / next.zoom).toBeCloseTo((200 - camera.y) / camera.zoom);
  expect(next.zoom).toBeGreaterThanOrEqual(0.25);
  expect(next.zoom).toBeLessThanOrEqual(2.6);
});
