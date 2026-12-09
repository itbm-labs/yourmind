export type LayoutType =
  | 'mindmap'
  | 'right-tree'
  | 'left-tree'
  | 'org-down'
  | 'org-up'
  | 'radial';

export type LineStyle = 'curved' | 'elbow' | 'straight';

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
  theme: ThemeId;
  customPalette?: string[];
  font: FontFamily;
  background: CanvasBackground;
}

export interface MindNode {
  id: string;
  text: string;
  side?: 'left' | 'right' | '';
  color?: string;
  shape?: NodeShape | '';
  collapsed?: boolean;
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
  runtimeMode: 'desktop' | 'web';
  homeDir: string;
}

export interface OpenMapResponse {
  path: string;
  map: MindMap;
}

export interface DirEntry {
  name: string;
  path: string;
  hasMaps: boolean;
}

export interface DirListing {
  path: string;
  parent: string;
  entries: DirEntry[];
}

export type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error';
