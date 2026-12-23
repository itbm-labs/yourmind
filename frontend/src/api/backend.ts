import { Call, Dialogs, Events } from '@wailsio/runtime';
import * as AppBinding from '../../bindings/github.com/itbm-labs/yourmind/app';
import type {
  AppState as BindingAppState,
  ObsidianStatus as BindingObsidianStatus,
  ObsidianVaultInfo as BindingObsidianVaultInfo,
  UpdateStatus as BindingUpdateStatus,
  VaultMigrationResult as BindingVaultMigrationResult,
} from '../../bindings/github.com/itbm-labs/yourmind/internal/model/models';
import type {
  AppState,
  AttachmentPreview,
  ColorMode,
  MindMap,
  NodeAttachment,
  ObsidianPluginStatus,
  ObsidianStatus,
  ObsidianVaultInfo,
  OpenMapResponse,
  TreeEntry,
  UpdateState,
  UpdateStatus,
  VaultInfo,
  VaultMigrationResult,
} from '../types/mindmap';

const EVENT_UPDATE_STATUS = 'yourmind:update-status';
const EVENT_OPEN_UPDATES = 'yourmind:open-updates';
const EVENT_COLOR_MODE = 'yourmind:color-mode';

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
    appVersion: state.appVersion || '0.0.0-dev',
    autoCheckUpdates: state.autoCheckUpdates ?? true,
    dismissedObsidianVaults: state.dismissedObsidianVaults ?? [],
  };
}

function normaliseUpdateStatus(status: BindingUpdateStatus): UpdateStatus {
  return {
    ...status,
    state: (status.state || 'idle') as UpdateState,
    currentVersion: status.currentVersion || '0.0.0-dev',
    canAutoInstall: Boolean(status.canAutoInstall),
    releases: status.releases ?? [],
  };
}

function normaliseObsidianVault(v: BindingObsidianVaultInfo): ObsidianVaultInfo {
  return {
    ...v,
    pluginStatus: (v.pluginStatus || 'not-installed') as ObsidianPluginStatus,
  };
}

function normaliseObsidianStatus(status: BindingObsidianStatus): ObsidianStatus {
  return {
    ...status,
    bundledVersion: status.bundledVersion || '0.0.0-dev',
    vaults: (status.vaults ?? []).map(normaliseObsidianVault),
    activeVaultObsidian: status.activeVaultObsidian
      ? normaliseObsidianVault(status.activeVaultObsidian)
      : null,
  };
}

function normaliseMigrationResult(res: BindingVaultMigrationResult): VaultMigrationResult {
  return {
    ...res,
    errors: res.errors ?? [],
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
  isDesktopRuntime(): boolean {
    return hasDesktopBridge();
  },

  async confirm(title: string, message: string, confirmLabel = 'Confirm'): Promise<boolean> {
    if (!hasDesktopBridge()) return window.confirm(message);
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

  onColorMode(listener: (mode: ColorMode) => void): () => void {
    if (!hasDesktopBridge()) return () => {};
    return Events.On(EVENT_COLOR_MODE, (ev: { data?: unknown }) => {
      const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
      if (raw === 'light' || raw === 'dark' || raw === 'system') listener(raw);
    });
  },

  openAcknowledgements(): Promise<void> {
    return invoke(() => AppBinding.OpenAcknowledgements());
  },

  async getUpdateStatus(): Promise<UpdateStatus> {
    return normaliseUpdateStatus(await invoke(() => AppBinding.GetUpdateStatus()));
  },

  async checkForUpdates(manual: boolean): Promise<UpdateStatus> {
    return normaliseUpdateStatus(await invoke(() => AppBinding.CheckForUpdates(manual)));
  },

  async downloadUpdate(): Promise<UpdateStatus> {
    return normaliseUpdateStatus(await invoke(() => AppBinding.DownloadUpdate()));
  },

  restartToApplyUpdate(): Promise<void> {
    return invoke(() => AppBinding.RestartToApplyUpdate());
  },

  skipUpdateVersion(ver: string): Promise<void> {
    return invoke(() => AppBinding.SkipUpdateVersion(ver));
  },

  setAutoCheckUpdates(enabled: boolean): Promise<void> {
    return invoke(() => AppBinding.SetAutoCheckUpdates(enabled));
  },

  openReleaseUrl(rawUrl: string): Promise<void> {
    return invoke(() => AppBinding.OpenReleaseURL(rawUrl));
  },

  openExternalUrl(rawUrl: string): Promise<void> {
    return invoke(() => AppBinding.OpenExternalURL(rawUrl));
  },

  async pickAndAttachFiles(vaultID: string): Promise<NodeAttachment[]> {
    return ((await invoke(() => AppBinding.PickAndAttachFiles(vaultID))) ?? []) as NodeAttachment[];
  },

  async attachFileBytes(
    vaultID: string,
    fileName: string,
    dataBase64: string,
  ): Promise<NodeAttachment> {
    return (await invoke(() =>
      AppBinding.AttachFileBytes(vaultID, fileName, dataBase64),
    )) as NodeAttachment;
  },

  async readAttachmentPreview(vaultID: string, relPath: string): Promise<AttachmentPreview> {
    return (await invoke(() =>
      AppBinding.ReadAttachmentPreview(vaultID, relPath),
    )) as AttachmentPreview;
  },

  openAttachment(vaultID: string, relPath: string): Promise<void> {
    return invoke(() => AppBinding.OpenAttachment(vaultID, relPath));
  },

  revealAttachment(vaultID: string, relPath: string): Promise<void> {
    return invoke(() => AppBinding.RevealAttachment(vaultID, relPath));
  },

  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void {
    if (!hasDesktopBridge()) return () => {};
    return Events.On(EVENT_UPDATE_STATUS, (ev: { data?: unknown }) => {
      const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
      if (raw && typeof raw === 'object') {
        listener(normaliseUpdateStatus(raw as BindingUpdateStatus));
      }
    });
  },

  onOpenUpdates(listener: () => void): () => void {
    if (!hasDesktopBridge()) return () => {};
    return Events.On(EVENT_OPEN_UPDATES, () => {
      listener();
    });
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

  async migrateVaultMaps(vaultID: string): Promise<VaultMigrationResult> {
    return normaliseMigrationResult(await invoke(() => AppBinding.MigrateVaultMaps(vaultID)));
  },

  dismissObsidianPrompt(vaultPath: string): Promise<void> {
    return invoke(() => AppBinding.DismissObsidianPrompt(vaultPath));
  },

  async getObsidianStatus(): Promise<ObsidianStatus> {
    return normaliseObsidianStatus(await invoke(() => AppBinding.GetObsidianStatus()));
  },

  async installObsidianPlugin(
    vaultPath: string,
    enableInObsidian: boolean,
  ): Promise<ObsidianVaultInfo> {
    return normaliseObsidianVault(
      await invoke(() => AppBinding.InstallObsidianPlugin(vaultPath, enableInObsidian)),
    );
  },

  async uninstallObsidianPlugin(vaultPath: string): Promise<ObsidianVaultInfo> {
    return normaliseObsidianVault(
      await invoke(() => AppBinding.UninstallObsidianPlugin(vaultPath)),
    );
  },

  async upgradeAllObsidianPlugins(): Promise<ObsidianStatus> {
    return normaliseObsidianStatus(await invoke(() => AppBinding.UpgradeAllObsidianPlugins()));
  },

  async migrateObsidianVaultMaps(vaultPath: string): Promise<VaultMigrationResult> {
    return normaliseMigrationResult(
      await invoke(() => AppBinding.MigrateObsidianVaultMaps(vaultPath)),
    );
  },
};
