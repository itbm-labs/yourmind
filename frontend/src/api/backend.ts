import type {
  AppState,
  ColorMode,
  MindMap,
  OpenMapResponse,
  TreeEntry,
  VaultInfo,
} from '../types/mindmap';

interface WailsAppBinding {
  GetState(): Promise<AppState>;
  SetColorMode(mode: string): Promise<void>;
  PickVaultFolder(title: string): Promise<string>;
  AddVault(
    rawPath: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ): Promise<VaultInfo>;
  SwitchVault(vaultID: string): Promise<AppState>;
  RenameVault(vaultID: string, newName: string): Promise<AppState>;
  RemoveVault(vaultID: string): Promise<AppState>;
  ListTree(vaultID: string): Promise<TreeEntry[]>;
  CreateFolder(vaultID: string, parentRel: string, folderName: string): Promise<string>;
  CreateMap(
    vaultID: string,
    folderRel: string,
    title: string,
    initial: MindMap | null,
  ): Promise<OpenMapResponse>;
  ReadMap(vaultID: string, relPath: string): Promise<OpenMapResponse>;
  SaveMap(vaultID: string, relPath: string, doc: MindMap): Promise<MindMap>;
  RenameEntry(vaultID: string, relPath: string, newName: string): Promise<string>;
  MoveEntry(vaultID: string, sourceRel: string, targetFolderRel: string): Promise<string>;
  DuplicateMap(vaultID: string, sourceRel: string): Promise<OpenMapResponse>;
  DeleteEntry(vaultID: string, relPath: string): Promise<void>;
}

declare global {
  interface Window {
    go?: {
      main?: {
        App?: WailsAppBinding;
      };
    };
  }
}

function requireWails(): WailsAppBinding {
  const app = typeof window !== 'undefined' ? window.go?.main?.App : undefined;
  if (!app) {
    throw new Error(
      'YourMind desktop runtime is unavailable. Please run YourMind as a native Wails desktop application.',
    );
  }
  return app;
}

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err.trim() !== '') return new Error(err);
  return new Error(String(err));
}

async function invoke<T>(fn: (app: WailsAppBinding) => Promise<T>): Promise<T> {
  try {
    return await fn(requireWails());
  } catch (err) {
    throw toError(err);
  }
}

export const backend = {
  getState(): Promise<AppState> {
    return invoke((app) => app.GetState());
  },

  setColorMode(mode: ColorMode): Promise<void> {
    return invoke((app) => app.SetColorMode(mode));
  },

  pickVaultFolder(title = 'Choose a folder for your vault'): Promise<string> {
    return invoke((app) => app.PickVaultFolder(title));
  },

  addVault(
    rawPath: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ): Promise<VaultInfo> {
    return invoke((app) => app.AddVault(rawPath, name, createIfMissing, seedSample));
  },

  switchVault(vaultID: string): Promise<AppState> {
    return invoke((app) => app.SwitchVault(vaultID));
  },

  renameVault(vaultID: string, newName: string): Promise<AppState> {
    return invoke((app) => app.RenameVault(vaultID, newName));
  },

  removeVault(vaultID: string): Promise<AppState> {
    return invoke((app) => app.RemoveVault(vaultID));
  },

  async listTree(vaultID: string): Promise<TreeEntry[]> {
    return (await invoke((app) => app.ListTree(vaultID))) ?? [];
  },

  createFolder(vaultID: string, parentRel: string, folderName: string): Promise<string> {
    return invoke((app) => app.CreateFolder(vaultID, parentRel, folderName));
  },

  createMap(
    vaultID: string,
    folderRel: string,
    title: string,
    initial: MindMap | null = null,
  ): Promise<OpenMapResponse> {
    return invoke((app) => app.CreateMap(vaultID, folderRel, title, initial));
  },

  readMap(vaultID: string, relPath: string): Promise<OpenMapResponse> {
    return invoke((app) => app.ReadMap(vaultID, relPath));
  },

  saveMap(vaultID: string, relPath: string, doc: MindMap): Promise<MindMap> {
    return invoke((app) => app.SaveMap(vaultID, relPath, doc));
  },

  renameEntry(vaultID: string, relPath: string, newName: string): Promise<string> {
    return invoke((app) => app.RenameEntry(vaultID, relPath, newName));
  },

  moveEntry(vaultID: string, sourceRel: string, targetFolderRel: string): Promise<string> {
    return invoke((app) => app.MoveEntry(vaultID, sourceRel, targetFolderRel));
  },

  duplicateMap(vaultID: string, sourceRel: string): Promise<OpenMapResponse> {
    return invoke((app) => app.DuplicateMap(vaultID, sourceRel));
  },

  deleteEntry(vaultID: string, relPath: string): Promise<void> {
    return invoke((app) => app.DeleteEntry(vaultID, relPath));
  },
};
