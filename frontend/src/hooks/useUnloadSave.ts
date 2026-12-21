import { useEffect } from 'react';
import { backend } from '../api/backend';
import { trimLabelDraft } from '../state/mapHelpers';
import { findNode, resolveCanonicalNodeId, updateNode, updateRelationship } from '../state/treeOps';
import type { MindMap } from '../types/mindmap';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';

/** Warns about unsaved changes when the window closes, and tries to save them. */
export function useUnloadSave({
  session,
  panels,
  saves,
}: {
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
}) {
  const {
    historyRef,
    latestVaultIdRef,
    latestMapPathRef,
    editingSessionRef,
    editingRelSessionRef,
  } = session;
  const { detailsDrawerRef } = panels;
  const {
    saveRevisionRef,
    savedRevisionRef,
    activeDocKeyRef,
    pendingSaveRef,
    saveStatusRef,
    updateSaveStatus,
    clearSaveTimer,
  } = saves;

  useEffect(() => {
    let lastFlushedKey = '';

    const attemptUnloadFlush = (): boolean => {
      detailsDrawerRef.current?.flushPendingNote();
      const vaultId = latestVaultIdRef.current;
      const mapPath = latestMapPathRef.current;
      const session = editingSessionRef.current;
      const relSession = editingRelSessionRef.current;
      const curHist = historyRef.current;
      const pending = pendingSaveRef.current;

      let unloadDoc: MindMap | null = null;
      let unloadKey = '';
      let matchedPendingRevision: number | null = null;
      let hasUnsaved =
        pending !== null ||
        saveStatusRef.current === 'dirty' ||
        saveStatusRef.current === 'saving' ||
        saveStatusRef.current === 'error';

      if (session && curHist) {
        const cleaned = trimLabelDraft(session.draft);
        const canonicalId = resolveCanonicalNodeId(curHist.present.root, session.id);
        const node = findNode(curHist.present.root, canonicalId);
        if (node && cleaned !== '' && (session.baseHistory || node.text !== cleaned)) {
          unloadDoc = {
            ...curHist.present,
            root: updateNode(curHist.present.root, canonicalId, { text: cleaned }),
          };
          unloadKey = `edit::${vaultId}::${mapPath}::${canonicalId}::${cleaned}`;
          hasUnsaved = true;
        }
      }

      if (!unloadDoc && relSession && curHist) {
        const nextRels = updateRelationship(curHist.present.relationships, relSession.id, {
          label: relSession.draft,
        });
        if (nextRels !== curHist.present.relationships) {
          unloadDoc = {
            ...curHist.present,
            relationships: nextRels,
          };
          unloadKey = `rel-edit::${vaultId}::${mapPath}::${relSession.id}::${relSession.draft}`;
          hasUnsaved = true;
        }
      }

      if (!unloadDoc && pending) {
        unloadDoc = pending.doc;
        matchedPendingRevision = pending.revision;
        unloadKey = `rev::${pending.vaultId}::${pending.mapPath}::${pending.revision}`;
      }

      if (unloadDoc && vaultId && mapPath && unloadKey && unloadKey !== lastFlushedKey) {
        lastFlushedKey = unloadKey;
        const targetVault = pending?.vaultId ?? vaultId;
        const targetPath = pending?.mapPath ?? mapPath;
        const targetKey = `${targetVault}::${targetPath}`;
        clearSaveTimer();
        void backend
          .saveMap(targetVault, targetPath, unloadDoc)
          .then(() => {
            if (
              matchedPendingRevision !== null &&
              activeDocKeyRef.current === targetKey &&
              saveRevisionRef.current === matchedPendingRevision
            ) {
              pendingSaveRef.current = null;
              savedRevisionRef.current = matchedPendingRevision;
              updateSaveStatus('saved');
            }
          })
          .catch(() => {
            lastFlushedKey = '';
          });
      }

      return hasUnsaved;
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasUnsaved = attemptUnloadFlush();
      if (hasUnsaved) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const handlePageHide = () => {
      attemptUnloadFlush();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [
    activeDocKeyRef,
    clearSaveTimer,
    detailsDrawerRef,
    editingRelSessionRef,
    editingSessionRef,
    historyRef,
    latestMapPathRef,
    latestVaultIdRef,
    pendingSaveRef,
    savedRevisionRef,
    saveRevisionRef,
    saveStatusRef,
    updateSaveStatus,
  ]);
}
