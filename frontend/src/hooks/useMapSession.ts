import { useCallback, useRef, useState } from 'react';
import type { HistoryState } from '../state/history';
import { isWriteBlocked } from '../state/schemaVersion';
import { resolveCanonicalNodeId } from '../state/treeOps';
import type { MindMap, VersionCheck } from '../types/mindmap';

export interface EditingSession {
  id: string;
  draft: string;
  /** For a node that is being created: the history to restore if it is discarded. */
  baseHistory: HistoryState<MindMap> | null;
  fallbackSelectionId: string;
}

interface EditingRelationshipSession {
  id: string;
  draft: string;
}

/**
 * State of the open map: its undo history, the selection, and the text being edited.
 *
 * Each value that event handlers read has a matching ref. The `apply*` functions update both, so
 * a handler that runs before the next render still sees the latest value.
 */
export function useMapSession() {
  const [history, setHistory] = useState<HistoryState<MindMap> | null>(null);
  const [activeMapPath, setActiveMapPath] = useState<string | null>(null);
  const [compatibility, setCompatibility] = useState<VersionCheck | null>(null);

  const [selectedId, setSelectedId] = useState<string>('root');
  const [selectedRelationshipId, setSelectedRelationshipId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [editingSelectAll, setEditingSelectAll] = useState<boolean>(false);
  const [editingRelationshipId, setEditingRelationshipId] = useState<string | null>(null);
  const [editingRelationshipDraft, setEditingRelationshipDraft] = useState<string>('');
  const [editingRelationshipSelectAll, setEditingRelationshipSelectAll] = useState<boolean>(false);
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);

  const historyRef = useRef<HistoryState<MindMap> | null>(null);
  const isReadOnlyRef = useRef<boolean>(false);
  const latestVaultIdRef = useRef<string>('');
  const latestMapPathRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string>('root');
  const selectedRelationshipIdRef = useRef<string | null>(null);
  const connectingFromIdRef = useRef<string | null>(null);
  const focusNodeIdRef = useRef<string | null>(null);
  const editingSessionRef = useRef<EditingSession | null>(null);
  const editingRelSessionRef = useRef<EditingRelationshipSession | null>(null);

  const applyHistory = useCallback((next: HistoryState<MindMap> | null) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const applyActiveMapPath = useCallback((nextPath: string | null) => {
    latestMapPathRef.current = nextPath;
    setActiveMapPath(nextPath);
  }, []);

  /** Records the version check of the open map. A map from a newer version is read-only. */
  const applyCompatibility = useCallback((next: VersionCheck | null) => {
    isReadOnlyRef.current = isWriteBlocked(next);
    setCompatibility(next);
  }, []);

  const applySelectedRelationshipId = useCallback((id: string | null) => {
    selectedRelationshipIdRef.current = id;
    setSelectedRelationshipId(id);
  }, []);

  const applyConnectingFromId = useCallback((id: string | null) => {
    connectingFromIdRef.current = id;
    setConnectingFromId(id);
  }, []);

  const applySelectedId = useCallback(
    (id: string) => {
      selectedIdRef.current = id;
      setSelectedId(id);
      if (selectedRelationshipIdRef.current !== null) {
        applySelectedRelationshipId(null);
      }
    },
    [applySelectedRelationshipId],
  );

  const applyFocusNodeId = useCallback((id: string | null) => {
    const doc = historyRef.current?.present;
    const resolved = id && doc ? resolveCanonicalNodeId(doc.root, id) : id;
    focusNodeIdRef.current = resolved;
    setFocusNodeId(resolved);
    if (resolved && selectedIdRef.current !== resolved) {
      selectedIdRef.current = resolved;
      setSelectedId(resolved);
    }
  }, []);

  const clearEditingRelationshipState = useCallback(() => {
    editingRelSessionRef.current = null;
    setEditingRelationshipId(null);
    setEditingRelationshipDraft('');
    setEditingRelationshipSelectAll(false);
  }, []);

  const clearEditingState = useCallback(() => {
    editingSessionRef.current = null;
    setEditingId(null);
    setEditingDraft('');
    setEditingSelectAll(false);
    clearEditingRelationshipState();
  }, [clearEditingRelationshipState]);

  const activeMap = history?.present ?? null;

  return {
    history,
    activeMapPath,
    compatibility,
    isReadOnly: isWriteBlocked(compatibility),
    selectedId,
    selectedRelationshipId,
    editingId,
    setEditingId,
    editingDraft,
    setEditingDraft,
    editingSelectAll,
    setEditingSelectAll,
    editingRelationshipId,
    setEditingRelationshipId,
    editingRelationshipDraft,
    setEditingRelationshipDraft,
    editingRelationshipSelectAll,
    setEditingRelationshipSelectAll,
    connectingFromId,
    focusNodeId,
    historyRef,
    isReadOnlyRef,
    latestVaultIdRef,
    latestMapPathRef,
    selectedIdRef,
    selectedRelationshipIdRef,
    connectingFromIdRef,
    focusNodeIdRef,
    editingSessionRef,
    editingRelSessionRef,
    applyHistory,
    applyActiveMapPath,
    applyCompatibility,
    applySelectedRelationshipId,
    applyConnectingFromId,
    applySelectedId,
    applyFocusNodeId,
    clearEditingRelationshipState,
    clearEditingState,
    activeMap,
  };
}

export type MapSession = ReturnType<typeof useMapSession>;
