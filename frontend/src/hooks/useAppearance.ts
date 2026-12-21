import { useCallback, useEffect, useState } from 'react';
import { backend } from '../api/backend';
import type { ColorMode } from '../types/mindmap';
import type { AppStateStore } from './useAppState';

function resolveIsDark(mode: ColorMode, systemDark: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemDark;
}

/** Light, dark, or system colour mode. */
export function useAppearance(store: AppStateStore) {
  const { appState, setAppState } = store;

  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const colorMode: ColorMode = appState?.colorMode ?? 'light';

  const isDark = resolveIsDark(colorMode, systemDark);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  const handleCycleColorMode = useCallback(async () => {
    const order: ColorMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(colorMode) + 1) % order.length];
    setAppState((prev) => (prev ? { ...prev, colorMode: next } : prev));
    try {
      await backend.setColorMode(next);
    } catch {
      // non-fatal preference error
    }
  }, [colorMode, setAppState]);

  return { colorMode, isDark, handleCycleColorMode };
}

export type Appearance = ReturnType<typeof useAppearance>;
