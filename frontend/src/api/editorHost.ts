import type { AttachmentPreview, MindMap, NodeAttachment } from '../types/mindmap';

/**
 * Platform-agnostic host contract consumed by MindMapEditor so the exact same
 * React editor runs identically in the Wails v3 desktop app and the Obsidian plugin.
 */
export interface EditorHost {
  mode: 'desktop' | 'obsidian';
  appVersion: string;
  isDesktopRuntime: boolean;
  saveMap: (doc: MindMap) => Promise<MindMap | void>;
  confirm: (title: string, message: string, confirmLabel?: string) => Promise<boolean>;
  openExternalUrl: (rawUrl: string) => Promise<void>;
  pickAndAttachFiles: () => Promise<NodeAttachment[]>;
  attachFileBytes: (fileName: string, dataBase64: string) => Promise<NodeAttachment | null>;
  readAttachmentPreview: (relPath: string) => Promise<AttachmentPreview>;
  openAttachment: (relPath: string) => Promise<void>;
  revealAttachment: (relPath: string) => Promise<void>;
  /** Optional host hook to open the Desktop software updater modal. */
  onOpenUpdates?: () => void;
}
