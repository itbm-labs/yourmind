import { useCallback } from 'react';
import type { EditorHost } from '../api/editorHost';
import type { AttachmentPreview, NodeAttachment } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';

/** Opens links and works with the attachments of the active vault. */
export function useAttachments({
  host,
  toasts,
  session,
}: {
  host: EditorHost;
  toasts: Toasts;
  session: MapSession;
}) {
  const { showError } = toasts;
  const { latestVaultIdRef } = session;

  const handleOpenExternalUrl = useCallback(
    async (rawUrl: string) => {
      if (!rawUrl) return;
      try {
        await host.openExternalUrl(rawUrl);
      } catch (err) {
        showError(err, 'Could not open link');
      }
    },
    [host, showError],
  );

  const handlePickAttachments = useCallback(async (): Promise<NodeAttachment[]> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return [];
    return host.pickAndAttachFiles(vaultId);
  }, [host, latestVaultIdRef]);

  const handleAttachFileBytes = useCallback(
    async (fileName: string, dataBase64: string): Promise<NodeAttachment | null> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return null;
      return host.attachFileBytes(vaultId, fileName, dataBase64);
    },
    [host, latestVaultIdRef],
  );

  const handleReadAttachmentPreview = useCallback(
    async (relPath: string): Promise<AttachmentPreview> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return { exists: false };
      return host.readAttachmentPreview(vaultId, relPath);
    },
    [host, latestVaultIdRef],
  );

  const handleOpenAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await host.openAttachment(vaultId, relPath);
      } catch (err) {
        showError(err, 'Could not open attachment');
      }
    },
    [host, latestVaultIdRef, showError],
  );

  const handleRevealAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await host.revealAttachment(vaultId, relPath);
      } catch (err) {
        showError(err, 'Could not reveal attachment');
      }
    },
    [host, latestVaultIdRef, showError],
  );

  return {
    handleOpenExternalUrl,
    handlePickAttachments,
    handleAttachFileBytes,
    handleReadAttachmentPreview,
    handleOpenAttachment,
    handleRevealAttachment,
  };
}

export type Attachments = ReturnType<typeof useAttachments>;
