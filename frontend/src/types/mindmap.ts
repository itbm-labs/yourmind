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
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  settings: MapSettings;
  root: MindNode;
  relationships?: NodeRelationship[];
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
}

export type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error';
