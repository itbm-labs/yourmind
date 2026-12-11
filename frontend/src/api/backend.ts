import { Call, Dialogs } from '@wailsio/runtime';
import * as AppBinding from '../../bindings/github.com/itbm-labs/yourmind/app';
import type { AppState as BindingAppState } from '../../bindings/github.com/itbm-labs/yourmind/internal/model/models';
import type {
  AppState,
  ColorMode,
  MindMap,
  OpenMapResponse,
  TreeEntry,
  VaultInfo,
} from '../types/mindmap';

interface DesktopBridgeWindow extends Window {
  webkit?: {
    messageHandlers?: {
      external?: unknown;
    };
  };
  chrome?: {
    webview?: unknown;
  };
}

function hasDesktopBridge(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as DesktopBridgeWindow;
  return Boolean(w.webkit?.messageHandlers?.external || w.chrome?.webview);
}

function toError(err: unknown): Error {
  if (!(err instanceof Call.RuntimeError) && !hasDesktopBridge()) {
    return new Error(
      'YourMind desktop runtime is unavailable. Please run YourMind as a native Wails desktop application.',
    );
  }
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err.trim() !== '') return new Error(err);
  return new Error(String(err));
}

function normaliseAppState(state: BindingAppState): AppState {
  return {
    ...state,
    vaults: state.vaults ?? [],
    colorMode: state.colorMode as ColorMode,
    runtimeMode: 'desktop',
  };
}

async function invoke<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toError(err);
  }
}

export const backend = {
  async confirm(title: string, message: string, confirmLabel = 'Confirm'): Promise<boolean> {
    if (!hasDesktopBridge() && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return window.confirm(message);
    }
    const choice = await invoke(() =>
      Dialogs.Question({
        Title: title,
        Message: message,
        Buttons: [
          { Label: confirmLabel },
          { Label: 'Cancel', IsCancel: true },
        ],
      }),
    );
    return choice === confirmLabel;
  },

  async getState(): Promise<AppState> {
    return normaliseAppState(await invoke(() => AppBinding.GetState()));
  },

  setColorMode(mode: ColorMode): Promise<void> {
    return invoke(() => AppBinding.SetColorMode(mode));
  },

  pickVaultFolder(title = 'Choose a folder for your vault'): Promise<string> {
    return invoke(() => AppBinding.PickVaultFolder(title));
  },

  addVault(
    rawPath: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ): Promise<VaultInfo> {
    return invoke(() => AppBinding.AddVault(rawPath, name, createIfMissing, seedSample));
  },

  async switchVault(vaultID: string): Promise<AppState> {
    return normaliseAppState(await invoke(() => AppBinding.SwitchVault(vaultID)));
  },

  async renameVault(vaultID: string, newName: string): Promise<AppState> {
    return normaliseAppState(await invoke(() => AppBinding.RenameVault(vaultID, newName)));
  },

  async removeVault(vaultID: string): Promise<AppState> {
    return normaliseAppState(await invoke(() => AppBinding.RemoveVault(vaultID)));
  },

  async listTree(vaultID: string): Promise<TreeEntry[]> {
    return ((await invoke(() => AppBinding.ListTree(vaultID))) ?? []) as TreeEntry[];
  },

  createFolder(vaultID: string, parentRel: string, folderName: string): Promise<string> {
    return invoke(() => AppBinding.CreateFolder(vaultID, parentRel, folderName));
  },

  async createMap(
    vaultID: string,
    folderRel: string,
    title: string,
    initial: MindMap | null = null,
  ): Promise<OpenMapResponse> {
    return (await invoke(() =>
      AppBinding.CreateMap(vaultID, folderRel, title, initial),
    )) as OpenMapResponse;
  },

  async readMap(vaultID: string, relPath: string): Promise<OpenMapResponse> {
    return (await invoke(() => AppBinding.ReadMap(vaultID, relPath))) as OpenMapResponse;
  },

  async saveMap(vaultID: string, relPath: string, doc: MindMap): Promise<MindMap> {
    return (await invoke(() => AppBinding.SaveMap(vaultID, relPath, doc))) as MindMap;
  },

  renameEntry(vaultID: string, relPath: string, newName: string): Promise<string> {
    return invoke(() => AppBinding.RenameEntry(vaultID, relPath, newName));
  },

  moveEntry(vaultID: string, sourceRel: string, targetFolderRel: string): Promise<string> {
    return invoke(() => AppBinding.MoveEntry(vaultID, sourceRel, targetFolderRel));
  },

  async duplicateMap(vaultID: string, sourceRel: string): Promise<OpenMapResponse> {
    return (await invoke(() => AppBinding.DuplicateMap(vaultID, sourceRel))) as OpenMapResponse;
  },

  deleteEntry(vaultID: string, relPath: string): Promise<void> {
    return invoke(() => AppBinding.DeleteEntry(vaultID, relPath));
  },
};
