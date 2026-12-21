import { useCallback } from 'react';
import { backend } from '../api/backend';
import type { AttachmentPreview, NodeAttachment } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';

/** Opens links and works with the attachments of the active vault. */
export function useAttachments({
  toasts,
  session,
}: {
  toasts: Toasts;
  session: MapSession;
}) {
  const { showError } = toasts;
  const { latestVaultIdRef } = session;

  const handleOpenExternalUrl = useCallback(
    async (rawUrl: string) => {
      if (!rawUrl) return;
      if (!backend.isDesktopRuntime()) {
        window.open(rawUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      try {
        await backend.openExternalUrl(rawUrl);
      } catch (err) {
        showError(err, 'Could not open link');
      }
    },
    [showError],
  );

  const handlePickAttachments = useCallback(async (): Promise<NodeAttachment[]> => {
    const vaultId = latestVaultIdRef.current;
    if (!vaultId) return [];
    return backend.pickAndAttachFiles(vaultId);
  }, [latestVaultIdRef]);

  const handleAttachFileBytes = useCallback(
    async (fileName: string, dataBase64: string): Promise<NodeAttachment | null> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return null;
      return backend.attachFileBytes(vaultId, fileName, dataBase64);
    },
    [latestVaultIdRef],
  );

  const handleReadAttachmentPreview = useCallback(
    async (relPath: string): Promise<AttachmentPreview> => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return { exists: false };
      return backend.readAttachmentPreview(vaultId, relPath);
    },
    [latestVaultIdRef],
  );

  const handleOpenAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await backend.openAttachment(vaultId, relPath);
      } catch (err) {
        showError(err, 'Could not open attachment');
      }
    },
    [latestVaultIdRef, showError],
  );

  const handleRevealAttachment = useCallback(
    async (relPath: string) => {
      const vaultId = latestVaultIdRef.current;
      if (!vaultId) return;
      try {
        await backend.revealAttachment(vaultId, relPath);
      } catch (err) {
        showError(err, 'Could not reveal attachment');
      }
    },
    [latestVaultIdRef, showError],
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
