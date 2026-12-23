export type LayoutType =
  | 'mindmap'
  | 'right-tree'
  | 'left-tree'
  | 'org-down'
  | 'org-up'
  | 'radial';

export type LineStyle = 'curved' | 'elbow' | 'straight';

export type RelationshipStyle = 'ghost' | 'spotlight' | 'corridor' | 'chips';

export type RelationshipDirection = 'forward' | 'backward' | 'both' | 'none';

export type ThemeId =
  | 'mint'
  | 'ocean'
  | 'sunset'
  | 'forest'
  | 'grape'
  | 'mono'
  | 'custom';

export type FontFamily = 'inter' | 'serif' | 'mono';

export type CanvasBackground = 'dots' | 'grid' | 'plain';

export type NodeShape = 'auto' | 'pill' | 'round' | 'box' | 'text';

export type ColorMode = 'light' | 'dark' | 'system';

export interface MapSettings {
  layout: LayoutType;
  lineStyle: LineStyle;
  relationshipStyle?: RelationshipStyle;
  theme: ThemeId;
  customPalette?: string[];
  font: FontFamily;
  background: CanvasBackground;
}

export interface NodeRelationship {
  id: string;
  fromId: string;
  toId: string;
  label?: string;
  direction?: RelationshipDirection;
  color?: string;
  curveOffset?: number;
}

export interface NodeLink {
  id: string;
  url: string;
  title?: string;
}

export interface NodeAttachment {
  id: string;
  name: string;
  path: string;
  mimeType?: string;
  size?: number;
  addedAt?: string;
}

export interface AttachmentPreview {
  exists: boolean;
  mimeType?: string;
  size?: number;
  dataUrl?: string;
}

export type NodeDetailSection = 'note' | 'links' | 'attachments';

export interface MindNode {
  id: string;
  text: string;
  note?: string;
  links?: NodeLink[];
  attachments?: NodeAttachment[];
  side?: 'left' | 'right' | '';
  color?: string;
  shape?: NodeShape | '';
  collapsed?: boolean;
  linkTo?: string;
  children?: MindNode[];
}

export interface MindMap {
  version: number;
  appVersion?: string;
  minAppVersion?: string;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  settings: MapSettings;
  root: MindNode;
  relationships?: NodeRelationship[];
}

export type VersionCheckStatus =
  | 'ok'
  | 'migrated'
  | 'newer-app-version'
  | 'update-required';

export interface VersionCheck {
  status: VersionCheckStatus;
  fileSchemaVersion: number;
  supportedSchemaVersion: number;
  fileAppVersion?: string;
  requiredAppVersion?: string;
  currentAppVersion?: string;
  reason?: string;
}

export interface VaultInfo {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  lastOpened?: string;
}

export interface TreeEntry {
  name: string;
  fileName: string;
  path: string;
  isDir: boolean;
  updatedAt?: string;
  children?: TreeEntry[];
}

export interface AppState {
  vaults: VaultInfo[];
  activeVaultId: string;
  lastMapPath: string;
  colorMode: ColorMode;
  runtimeMode: 'desktop';
  homeDir: string;
  appVersion: string;
  autoCheckUpdates: boolean;
  skippedVersion?: string;
  dismissedObsidianVaults?: string[];
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'ready'
  | 'error';

export interface ReleaseNote {
  version: string;
  name?: string;
  /** Markdown */
  notes?: string;
  publishedAt?: string;
  url?: string;
}

export interface UpdateStatus {
  state: UpdateState;
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  /** Every release after currentVersion, newest first. */
  releases?: ReleaseNote[];
  releasesIncomplete?: boolean;
  publishedAt?: string;
  releaseUrl?: string;
  assetName?: string;
  assetSize?: number;
  canAutoInstall: boolean;
  downloaded?: number;
  total?: number;
  skippedVersion?: string;
  errorMessage?: string;
  checkedAt?: string;
}

export type ObsidianPluginStatus =
  | 'not-installed'
  | 'up-to-date'
  | 'upgrade-available'
  | 'newer-installed'
  | 'dev';

export interface ObsidianVaultInfo {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  isRegisteredInYourMind: boolean;
  yourMindVaultId?: string;
  pluginStatus: ObsidianPluginStatus;
  installedVersion?: string;
  bundledVersion: string;
  pluginEnabled: boolean;
  mapCount: number;
  legacyMapCount: number;
  outdatedSchemaCount: number;
  lastOpened?: number;
}

export interface ObsidianStatus {
  obsidianDetected: boolean;
  bundledVersion: string;
  bundleAvailable: boolean;
  configPath?: string;
  vaults: ObsidianVaultInfo[];
  activeVaultObsidian?: ObsidianVaultInfo | null;
  upgradeAvailableCount: number;
}

export interface VaultMigrationResult {
  vaultPath: string;
  renamedCount: number;
  migratedCount: number;
  skippedCount: number;
  errors?: string[];
}

export interface NodeClipboard {
  node: MindNode;
  sourceNodeId: string;
  sourceMapId: string;
  mode: 'copy' | 'cut';
  cutConsumed?: boolean;
  /** Content of the nodes outside the branch that its links point to, by ID. */
  linkedSources: Map<string, MindNode>;
  /** Connections that the cut removed from the map. */
  relationships?: NodeRelationship[];
}

export interface OpenMapResponse {
  path: string;
  map: MindMap;
  migratedFromVersion?: number;
  isLegacyExtension?: boolean;
  compatibility?: VersionCheck | null;
}

export type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error';
