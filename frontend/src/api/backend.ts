import type {
  AppState,
  ColorMode,
  DirListing,
  MindMap,
  OpenMapResponse,
  TreeEntry,
  VaultInfo,
} from '../types/mindmap';

interface WailsAppBinding {
  GetState(): Promise<AppState>;
  SetColorMode(mode: string): Promise<void>;
  PickVaultFolder(title: string): Promise<string>;
  AddVault(rawPath: string, name: string, createIfMissing: boolean, seedSample: boolean): Promise<VaultInfo>;
  SwitchVault(vaultID: string): Promise<AppState>;
  RenameVault(vaultID: string, newName: string): Promise<AppState>;
  RemoveVault(vaultID: string): Promise<AppState>;
  ListTree(vaultID: string): Promise<TreeEntry[]>;
  CreateFolder(vaultID: string, parentRel: string, folderName: string): Promise<string>;
  CreateMap(vaultID: string, folderRel: string, title: string, initial: MindMap | null): Promise<OpenMapResponse>;
  ReadMap(vaultID: string, relPath: string): Promise<OpenMapResponse>;
  SaveMap(vaultID: string, relPath: string, doc: MindMap): Promise<MindMap>;
  RenameEntry(vaultID: string, relPath: string, newName: string): Promise<string>;
  MoveEntry(vaultID: string, sourceRel: string, targetFolderRel: string): Promise<string>;
  DuplicateMap(vaultID: string, sourceRel: string): Promise<OpenMapResponse>;
  DeleteEntry(vaultID: string, relPath: string): Promise<void>;
  BrowseLocalDirs(rawPath: string): Promise<DirListing>;
  CreateLocalDir(parentPath: string, folderName: string): Promise<string>;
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

function getWails(): WailsAppBinding | null {
  return window.go?.main?.App ?? null;
}

export function isDesktopWails(): boolean {
  return getWails() !== null;
}

async function apiRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(text);
    }
  }
  if (!res.ok) {
    const msg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return parsed as T;
}

export const backend = {
  async getState(): Promise<AppState> {
    const w = getWails();
    if (w) return w.GetState();
    return apiRequest<AppState>('/api/state');
  },

  async setColorMode(mode: ColorMode): Promise<void> {
    const w = getWails();
    if (w) return w.SetColorMode(mode);
    await apiRequest('/api/preferences/color-mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
  },

  async pickVaultFolder(title = 'Choose a folder for your vault'): Promise<string> {
    const w = getWails();
    if (w) return w.PickVaultFolder(title);
    throw new Error('Native folder picker is only available in desktop mode');
  },

  async addVault(
    path: string,
    name: string,
    createIfMissing: boolean,
    seedSample: boolean,
  ): Promise<VaultInfo> {
    const w = getWails();
    if (w) return w.AddVault(path, name, createIfMissing, seedSample);
    return apiRequest<VaultInfo>('/api/vaults', {
      method: 'POST',
      body: JSON.stringify({ path, name, createIfMissing, seedSample }),
    });
  },

  async switchVault(vaultId: string): Promise<AppState> {
    const w = getWails();
    if (w) return w.SwitchVault(vaultId);
    return apiRequest<AppState>('/api/vaults/switch', {
      method: 'POST',
      body: JSON.stringify({ vaultId }),
    });
  },

  async renameVault(vaultId: string, name: string): Promise<AppState> {
    const w = getWails();
    if (w) return w.RenameVault(vaultId, name);
    return apiRequest<AppState>('/api/vaults/rename', {
      method: 'POST',
      body: JSON.stringify({ vaultId, name }),
    });
  },

  async removeVault(vaultId: string): Promise<AppState> {
    const w = getWails();
    if (w) return w.RemoveVault(vaultId);
    return apiRequest<AppState>('/api/vaults/remove', {
      method: 'POST',
      body: JSON.stringify({ vaultId }),
    });
  },

  async listTree(vaultId: string): Promise<TreeEntry[]> {
    const w = getWails();
    if (w) return (await w.ListTree(vaultId)) ?? [];
    const q = new URLSearchParams({ vaultId });
    return (await apiRequest<TreeEntry[]>(`/api/tree?${q.toString()}`)) ?? [];
  },

  async createFolder(vaultId: string, parentRel: string, name: string): Promise<string> {
    const w = getWails();
    if (w) return w.CreateFolder(vaultId, parentRel, name);
    const res = await apiRequest<{ path: string }>('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ vaultId, parentRel, name }),
    });
    return res.path;
  },

  async createMap(
    vaultId: string,
    folderRel: string,
    title: string,
    initial: MindMap | null = null,
  ): Promise<OpenMapResponse> {
    const w = getWails();
    if (w) return w.CreateMap(vaultId, folderRel, title, initial);
    return apiRequest<OpenMapResponse>('/api/maps', {
      method: 'POST',
      body: JSON.stringify({ vaultId, folderRel, title, initial }),
    });
  },

  async readMap(vaultId: string, path: string): Promise<OpenMapResponse> {
    const w = getWails();
    if (w) return w.ReadMap(vaultId, path);
    const q = new URLSearchParams({ vaultId, path });
    return apiRequest<OpenMapResponse>(`/api/map?${q.toString()}`);
  },

  async saveMap(vaultId: string, path: string, map: MindMap): Promise<MindMap> {
    const w = getWails();
    if (w) return w.SaveMap(vaultId, path, map);
    return apiRequest<MindMap>('/api/map', {
      method: 'PUT',
      body: JSON.stringify({ vaultId, path, map }),
    });
  },

  async renameEntry(vaultId: string, path: string, newName: string): Promise<string> {
    const w = getWails();
    if (w) return w.RenameEntry(vaultId, path, newName);
    const res = await apiRequest<{ path: string }>('/api/entries/rename', {
      method: 'POST',
      body: JSON.stringify({ vaultId, path, newName }),
    });
    return res.path;
  },

  async moveEntry(vaultId: string, sourcePath: string, targetFolderRel: string): Promise<string> {
    const w = getWails();
    if (w) return w.MoveEntry(vaultId, sourcePath, targetFolderRel);
    const res = await apiRequest<{ path: string }>('/api/entries/move', {
      method: 'POST',
      body: JSON.stringify({ vaultId, sourcePath, targetFolderRel }),
    });
    return res.path;
  },

  async duplicateMap(vaultId: string, path: string): Promise<OpenMapResponse> {
    const w = getWails();
    if (w) return w.DuplicateMap(vaultId, path);
    return apiRequest<OpenMapResponse>('/api/entries/duplicate', {
      method: 'POST',
      body: JSON.stringify({ vaultId, path }),
    });
  },

  async deleteEntry(vaultId: string, path: string): Promise<void> {
    const w = getWails();
    if (w) return w.DeleteEntry(vaultId, path);
    await apiRequest('/api/entries/delete', {
      method: 'POST',
      body: JSON.stringify({ vaultId, path }),
    });
  },

  async browseLocalDirs(path: string): Promise<DirListing> {
    const w = getWails();
    if (w) return w.BrowseLocalDirs(path);
    const q = new URLSearchParams({ path });
    return apiRequest<DirListing>(`/api/fs/browse?${q.toString()}`);
  },

  async createLocalDir(parentPath: string, name: string): Promise<string> {
    const w = getWails();
    if (w) return w.CreateLocalDir(parentPath, name);
    const res = await apiRequest<{ path: string }>('/api/fs/mkdir', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name }),
    });
    return res.path;
  },
};
