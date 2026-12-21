import { useMemo, useState } from 'react';
import type { AppState } from '../types/mindmap';

/** Vault list and preferences, as last reported by the backend. */
export function useAppState() {
  const [appState, setAppState] = useState<AppState | null>(null);

  const activeVault = useMemo(
    () => appState?.vaults.find((v) => v.id === appState.activeVaultId) ?? null,
    [appState],
  );

  return { appState, setAppState, activeVault };
}

export type AppStateStore = ReturnType<typeof useAppState>;
