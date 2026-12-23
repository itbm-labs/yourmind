import { backend } from './backend';
import type { EditorHost } from './editorHost';

/** Connects the shared editor to the Go backend of the desktop app. */
export const desktopHost: EditorHost = {
  mode: 'desktop',
  isDesktopRuntime: backend.isDesktopRuntime(),
  saveMap: (vaultId, mapPath, doc) => backend.saveMap(vaultId, mapPath, doc),
  openExternalUrl: async (rawUrl) => {
    if (backend.isDesktopRuntime()) await backend.openExternalUrl(rawUrl);
    else window.open(rawUrl, '_blank', 'noopener,noreferrer');
  },
  pickAndAttachFiles: (vaultId) => backend.pickAndAttachFiles(vaultId),
  attachFileBytes: (vaultId, fileName, dataBase64) =>
    backend.attachFileBytes(vaultId, fileName, dataBase64),
  readAttachmentPreview: (vaultId, relPath) => backend.readAttachmentPreview(vaultId, relPath),
  openAttachment: (vaultId, relPath) => backend.openAttachment(vaultId, relPath),
  revealAttachment: (vaultId, relPath) => backend.revealAttachment(vaultId, relPath),
};
