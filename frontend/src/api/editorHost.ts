import type { AttachmentPreview, MindMap, NodeAttachment } from '../types/mindmap';

/**
 * What the shared editor needs from the app around it. The desktop app and the Obsidian plugin
 * each supply one, so the editor itself never calls Wails or Obsidian.
 *
 * `vaultId` and `mapPath` name the map that the call is about. A save can finish after the user
 * opens another map, so a host must not assume that the map on screen is the one being saved.
 */
export interface EditorHost {
  mode: 'desktop' | 'obsidian';
  isDesktopRuntime: boolean;
  saveMap: (vaultId: string, mapPath: string, doc: MindMap) => Promise<unknown>;
  openExternalUrl: (rawUrl: string) => Promise<void>;
  pickAndAttachFiles: (vaultId: string) => Promise<NodeAttachment[]>;
  attachFileBytes: (
    vaultId: string,
    fileName: string,
    dataBase64: string,
  ) => Promise<NodeAttachment | null>;
  readAttachmentPreview: (vaultId: string, relPath: string) => Promise<AttachmentPreview>;
  openAttachment: (vaultId: string, relPath: string) => Promise<void>;
  revealAttachment: (vaultId: string, relPath: string) => Promise<void>;
}
