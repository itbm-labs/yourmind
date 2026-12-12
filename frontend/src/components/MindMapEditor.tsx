import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Eye, X } from 'lucide-react';
import type { EditorHost } from '../api/editorHost';
import { BottomBar } from './BottomBar';
import { Canvas, type CameraState } from './Canvas';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { ErrorBoundary } from './ErrorBoundary';
import { ExportModal } from './ExportModal';
import { Inspector } from './Inspector';
import { Minimap } from './Minimap';
import {
  NodeDetailsDrawer,
  type NodeDetailsDrawerHandle,
} from './NodeDetailsDrawer';
import { OutlinePanel } from './OutlinePanel';
import { ShortcutsModal } from './ShortcutsModal';
import { TopBar } from './TopBar';
import { VersionGuardOverlay } from './VersionGuardOverlay';
import {
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
} from '../state/history';
import {
  computeLayout,
  findSpatialNeighbor,
  type NodeLinkRole,
  type PositionedNode,
} from '../state/layoutEngine';
import { isWriteBlocked } from '../state/schemaVersion';
import {
  LINK_INSTANCE_SEP,
  addChildNode,
  addSiblingNode,
  composeChildInstanceId,
  deleteNode,
  duplicateBranch,
  expandPathToNode,
  findLinkedAliases,
  findNode,
  findParent,
  getInstanceLeafNodeId,
  getInstanceParentPrefix,
  getInstanceSegments,
  getLinkedPeerIds,
  getNodeDetailsSummary,
  indentNode,
  isDescendant,
  isMirroredInstanceId,
  nodeToMarkdownText,
  outdentNode,
  parseClipboardTextToNodes,
  pasteLinkedNodeAsChild,
  pasteNodesAsChildren,
  pasteSubtreeAsChild,
  reparentNode,
  reorderSibling,
  resolveCanonicalNode,
  resolveCanonicalNodeId,
  searchNodes,
  setAllCollapsed,
  snapshotSubtreeForCopy,
  toggleCollapseNode,
  unlinkNode,
  updateNode,
  wouldCreateLinkCycle,
} from '../state/treeOps';
import type {
  AttachmentPreview,
  ColorMode,
  LayoutType,
  MapSettings,
  MindMap,
  MindNode,
  NodeAttachment,
  NodeClipboard,
  NodeDetailSection,
  SaveStatus,
  UpdateStatus,
  VersionCheck,
} from '../types/mindmap';

interface PendingSaveTarget {
  docKey: string;
  doc: MindMap;
  revision: number;
}

interface EditingSession {
  id: string;
  draft: string;
  isNew: boolean;
  baseHistory: HistoryState<MindMap> | null;
  fallbackSelectionId: string;
}

export interface DesktopTopBarConfig {
  vaultName: string | null;
  colorMode: ColorMode;
  sidebarOpen: boolean;
  sidebarTab: 'vault' | 'outline';
  updateStatus: UpdateStatus | null;
  obsidianNeedsAttention?: boolean;
  obsidianTitle?: string;
  onToggleSidebar: () => void;
  onToggleOutline: () => void;
  onRenameMapTitle: (newTitle: string) => Promise<boolean> | void;
  onOpenCommandPalette: () => void;
  onCycleColorMode: () => void;
  onOpenUpdates: () => void;
  onOpenObsidian: () => void;
  onOpenVaultModal: () => void;
}

export interface MindMapEditorHandle {
  flushSave: () => Promise<boolean>;
  commitActiveEditSync: () => void;
  attemptUnloadFlush: () => boolean;
  syncTitle: (newTitle: string) => void;
  updateSettings: (patch: Partial<MapSettings>) => void;
  fitToScreen: () => void;
  toggleFocusOnSelection: () => void;
  expandAll: () => void;
  collapseAll: () => void;
  toggleDetails: () => void;
  toggleInspector: () => void;
  openExport: () => void;
  openFind: () => void;
  openShortcuts: () => void;
  selectAndRevealNode: (id: string) => void;
  startEditNode: (id: string) => void;
  toggleNodeCollapse: (id: string) => void;
  openOutlineNodeContextMenu: (e: React.MouseEvent, instanceId: string) => void;
  openNodeDetails: (instanceId: string, section?: NodeDetailSection) => void;
  getCurrentMap: () => MindMap | null;
}

export interface MindMapEditorProps {
  mode: 'desktop' | 'obsidian';
  host: EditorHost;
  docKey: string;
  vaultId: string;
  mapPath: string | null;
  initialMap: MindMap | null;
  compatibility?: VersionCheck | null;
  isDark: boolean;
  isActive?: boolean;
  externalModalOpen?: boolean;
  desktopTopBar?: DesktopTopBarConfig;
  onMapSnapshotChange?: (doc: MindMap | null, selectedId: string) => void;
  onCloseProblematicMap?: () => void;
  onNotify?: (msg: string) => void;
  emptyState?: React.ReactNode;
  children?: React.ReactNode;
}

function settingsPatchHasChanges(current: MapSettings, patch: Partial<MapSettings>): boolean {
  for (const key of Object.keys(patch) as Array<keyof MapSettings>) {
    if (key === 'customPalette') {
      const a = current.customPalette;
      const b = patch.customPalette;
      if (a === b) continue;
      if (!a || !b || a.length !== b.length) return true;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return true;
      }
      continue;
    }
    if (!Object.is(current[key], patch[key])) {
      return true;
    }
  }
  return false;
}

function resolveEffectiveRootNode(map: MindMap, focusId: string | null): MindNode {
  if (focusId) {
    return resolveCanonicalNode(map.root, focusId) ?? map.root;
  }
  return map.root;
}

function isInstanceValidInRoot(root: MindNode, instanceId: string, effRoot: MindNode): boolean {
  const segments = getInstanceSegments(instanceId);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    if (!findNode(root, seg)) return false;
  }
  if (effRoot.id !== root.id) {
    return Boolean(findNode(effRoot, segments[0]));
  }
  return true;
}

function formatShortLabel(raw: string | undefined, maxLen = 28): string {
  const clean = (raw || 'Idea').replace(/\s+/g, ' ').trim() || 'Idea';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export const MindMapEditor = forwardRef<MindMapEditorHandle, MindMapEditorProps>(
  function MindMapEditor(
    {
      mode,
      host,
      docKey,
      vaultId,
      mapPath,
      initialMap,
      compatibility = null,
      isDark,
      isActive = true,
      externalModalOpen = false,
      desktopTopBar,
      onMapSnapshotChange,
      onCloseProblematicMap,
      onNotify,
      emptyState,
      children,
    },
    ref,
  ) {
    const isObsidian = mode === 'obsidian';

    // Map document history & save state
    const [history, setHistory] = useState<HistoryState<MindMap> | null>(() =>
      initialMap ? createHistory(initialMap) : null,
    );
    const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');

    // Read-only preview state when a file was saved by a newer appVersion (same schema)
    const [readOnlyPreviewKey, setReadOnlyPreviewKey] = useState<string | null>(null);
    const versionBlocked = isWriteBlocked(compatibility);
    const readOnlyPreviewActive =
      versionBlocked &&
      compatibility?.status === 'newer-app-version' &&
      readOnlyPreviewKey === docKey;
    const showVersionGuard = Boolean(initialMap && versionBlocked && !readOnlyPreviewActive);
    const isReadOnly = versionBlocked;

    // Editor chrome state
    const [obsidianOutlineOpen, setObsidianOutlineOpen] = useState(false);
    const [inspectorOpen, setInspectorOpen] = useState(false);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [detailsFocusRequest, setDetailsFocusRequest] = useState<{
      section: NodeDetailSection;
      seq: number;
    } | null>(null);
    const [exportOpen, setExportOpen] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [clipboard, setClipboard] = useState<NodeClipboard | null>(null);
    const [localToast, setLocalToast] = useState<string | null>(null);

    // Canvas interaction state
    const [selectedId, setSelectedId] = useState<string>(() => initialMap?.root.id ?? 'root');
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingDraft, setEditingDraft] = useState<string>('');
    const [editingSelectAll, setEditingSelectAll] = useState<boolean>(false);
    const [isNewEditingNode, setIsNewEditingNode] = useState(false);
    const [focusNodeId, setFocusNodeId] = useState<string | null>(null);

    // Find overlay state
    const [findOpen, setFindOpen] = useState(false);
    const [findQuery, setFindQuery] = useState('');
    const [findIndex, setFindIndex] = useState(0);

    // Container viewport & camera state (measured via ResizeObserver for split-pane support)
    const rootRef = useRef<HTMLDivElement | null>(null);
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const [viewportSize, setViewportSize] = useState({ width: 1200, height: 760 });
    const [camera, setCamera] = useState<CameraState>({ x: 600, y: 380, zoom: 1 });

    // Authoritative synchronous refs
    const hostRef = useRef<EditorHost>(host);
    const isReadOnlyRef = useRef<boolean>(isReadOnly);
    const isActiveRef = useRef<boolean>(isActive);
    useLayoutEffect(() => {
      hostRef.current = host;
      isReadOnlyRef.current = isReadOnly;
      isActiveRef.current = isActive;
    }, [host, isReadOnly, isActive]);

    const historyRef = useRef<HistoryState<MindMap> | null>(history);
    const selectedIdRef = useRef<string>(selectedId);
    const focusNodeIdRef = useRef<string | null>(null);
    const editingSessionRef = useRef<EditingSession | null>(null);
    const detailsDrawerRef = useRef<NodeDetailsDrawerHandle | null>(null);
    const detailsFocusSeqRef = useRef<number>(0);
    const clipboardRef = useRef<NodeClipboard | null>(null);
    const lastCopiedPlainTextRef = useRef<string>('');
    const lastClipboardActionRef = useRef<{ type: 'copy' | 'cut' | 'paste'; at: number }>({
      type: 'copy',
      at: 0,
    });

    // Save pipeline refs
    const saveTimerRef = useRef<number | null>(null);
    const saveRevisionRef = useRef<number>(0);
    const savedRevisionRef = useRef<number>(0);
    const activeDocKeyRef = useRef<string>(docKey);
    const pendingSaveRef = useRef<PendingSaveTarget | null>(null);
    const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
    const saveStatusRef = useRef<SaveStatus>('saved');
    const toastTimerRef = useRef<number | null>(null);
    const lastLoadedDocKeyRef = useRef<string>(docKey);

    const showToast = useCallback(
      (msg: string) => {
        if (onNotify) {
          onNotify(msg);
          return;
        }
        setLocalToast(msg);
        if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => setLocalToast(null), 2600);
      },
      [onNotify],
    );

    const applyHistory = useCallback((next: HistoryState<MindMap> | null) => {
      historyRef.current = next;
      setHistory(next);
    }, []);

    const applySelectedId = useCallback((id: string) => {
      selectedIdRef.current = id;
      setSelectedId(id);
    }, []);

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

    const applyClipboard = useCallback((next: NodeClipboard | null) => {
      clipboardRef.current = next;
      setClipboard(next);
    }, []);

    const clearEditingState = useCallback(() => {
      editingSessionRef.current = null;
      setEditingId(null);
      setEditingDraft('');
      setEditingSelectAll(false);
      setIsNewEditingNode(false);
    }, []);

    const updateSaveStatus = useCallback((status: SaveStatus) => {
      saveStatusRef.current = status;
      setSaveStatus(status);
    }, []);

    const resetSaveState = useCallback(
      (nextKey: string) => {
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        saveRevisionRef.current += 1;
        savedRevisionRef.current = saveRevisionRef.current;
        activeDocKeyRef.current = nextKey;
        pendingSaveRef.current = null;
        updateSaveStatus('saved');
      },
      [updateSaveStatus],
    );

    // Sync when docKey or initialMap changes (opening a different map or external reload)
    useEffect(() => {
      if (lastLoadedDocKeyRef.current === docKey) return;
      lastLoadedDocKeyRef.current = docKey;
      if (initialMap) {
        applyHistory(createHistory(initialMap));
        applySelectedId(initialMap.root.id);
      } else {
        applyHistory(null);
        applySelectedId('root');
      }
      clearEditingState();
      applyFocusNodeId(null);
      setContextMenu(null);
      setFindOpen(false);
      setFindQuery('');
      setFindIndex(0);
      setDetailsOpen(false);
      setInspectorOpen(false);
      resetSaveState(docKey);
    }, [
      docKey,
      initialMap,
      applyHistory,
      applySelectedId,
      applyFocusNodeId,
      clearEditingState,
      resetSaveState,
    ]);

    // Notify parent (e.g. Desktop VaultSidebar Outline tab) whenever active map or selection changes
    const activeMap = history?.present ?? null;
    useEffect(() => {
      onMapSnapshotChange?.(activeMap, selectedId);
    }, [activeMap, selectedId, onMapSnapshotChange]);

    // Clean up timers on unmount
    useEffect(() => {
      return () => {
        if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      };
    }, []);

    // Measure container dimensions with ResizeObserver so Desktop & Obsidian split panes both fit accurately
    useEffect(() => {
      const el = rootRef.current;
      if (!el) return;
      const measure = () => {
        const w = el.clientWidth || window.innerWidth;
        const h = el.clientHeight || window.innerHeight;
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      };
      measure();
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
      }
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }, []);

    // Effective left sidebar state (desktop vault sidebar vs obsidian outline drawer)
    const effectiveSidebarOpen = isObsidian
      ? obsidianOutlineOpen
      : Boolean(desktopTopBar?.sidebarOpen);

    // --- Serialised Auto-Save Pipeline ---

    const flushSave = useCallback(async (): Promise<boolean> => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      const next = saveChainRef.current.then(async (): Promise<boolean> => {
        while (pendingSaveRef.current) {
          const snapshot = pendingSaveRef.current;
          pendingSaveRef.current = null;
          if (isReadOnlyRef.current) continue;

          if (activeDocKeyRef.current === snapshot.docKey) {
            updateSaveStatus('saving');
          }

          try {
            await hostRef.current.saveMap(snapshot.doc);
            if (activeDocKeyRef.current === snapshot.docKey) {
              if (snapshot.revision > savedRevisionRef.current) {
                savedRevisionRef.current = snapshot.revision;
              }
              if (!pendingSaveRef.current && saveRevisionRef.current === snapshot.revision) {
                updateSaveStatus('saved');
              }
            }
          } catch (err) {
            if (activeDocKeyRef.current === snapshot.docKey) {
              if (!pendingSaveRef.current) {
                pendingSaveRef.current = snapshot;
              }
              updateSaveStatus('error');
            }
            showToast(err instanceof Error ? err.message : 'Failed to save map');
            return false;
          }
        }
        return saveStatusRef.current !== 'error';
      });

      saveChainRef.current = next.catch(() => false);
      return next;
    }, [showToast, updateSaveStatus]);

    const scheduleSave = useCallback(
      (docOverride?: MindMap) => {
        if (isReadOnlyRef.current) return;
        const currentKey = activeDocKeyRef.current;
        const doc = docOverride ?? historyRef.current?.present ?? null;
        if (!currentKey || !doc) return;

        const revision = ++saveRevisionRef.current;
        pendingSaveRef.current = { docKey: currentKey, doc, revision };
        updateSaveStatus('dirty');

        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void flushSave();
        }, 420);
      },
      [flushSave, updateSaveStatus],
    );

    // --- Inline Editing Commit Choreography ---

    const handleEditingDraftChange = useCallback((text: string) => {
      if (editingSessionRef.current) {
        editingSessionRef.current = {
          ...editingSessionRef.current,
          draft: text,
        };
      }
      setEditingDraft(text);
    }, []);

    const handleCommitEdit = useCallback(
      (action: 'stay' | 'tab-child' | 'enter-sibling' | 'cancel') => {
        const session = editingSessionRef.current;
        const prevHist = historyRef.current;
        if (!session || !prevHist) {
          if (editingSessionRef.current) clearEditingState();
          return;
        }
        if (isReadOnlyRef.current) {
          clearEditingState();
          return;
        }

        const activeDoc = prevHist.present;
        const targetId = session.id;
        const targetLeafId = getInstanceLeafNodeId(targetId);
        const canonicalTargetId = resolveCanonicalNodeId(activeDoc.root, targetId);
        const trimmed = session.draft.trim();
        const cleaned = session.draft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
        const effRoot = resolveEffectiveRootNode(activeDoc, focusNodeIdRef.current);
        const rootBoundary = effRoot.id;

        if (action === 'cancel') {
          if (session.isNew) {
            if (session.baseHistory) {
              applyHistory(session.baseHistory);
              const baseEff = resolveEffectiveRootNode(
                session.baseHistory.present,
                focusNodeIdRef.current,
              );
              const fallback = isInstanceValidInRoot(
                session.baseHistory.present.root,
                session.fallbackSelectionId,
                baseEff,
              )
                ? session.fallbackSelectionId
                : baseEff.id;
              applySelectedId(fallback);
            } else {
              const { root, fallbackSelectionId } = deleteNode(
                activeDoc.root,
                targetLeafId,
                activeDoc.settings.layout,
              );
              applyHistory({ ...prevHist, present: { ...activeDoc, root } });
              applySelectedId(fallbackSelectionId);
            }
          }
          clearEditingState();
          return;
        }

        if (trimmed === '' && session.isNew) {
          if (session.baseHistory) {
            applyHistory(session.baseHistory);
            const baseEff = resolveEffectiveRootNode(
              session.baseHistory.present,
              focusNodeIdRef.current,
            );
            const fallback = isInstanceValidInRoot(
              session.baseHistory.present.root,
              session.fallbackSelectionId,
              baseEff,
            )
              ? session.fallbackSelectionId
              : baseEff.id;
            applySelectedId(fallback);
          } else {
            const { root, fallbackSelectionId } = deleteNode(
              activeDoc.root,
              targetLeafId,
              activeDoc.settings.layout,
            );
            applyHistory({ ...prevHist, present: { ...activeDoc, root } });
            applySelectedId(fallbackSelectionId);
          }
          clearEditingState();
          return;
        }

        const currentNode = findNode(activeDoc.root, canonicalTargetId);
        if (!currentNode) {
          if (session.isNew && session.baseHistory) {
            applyHistory(session.baseHistory);
          }
          clearEditingState();
          return;
        }

        const finalText = trimmed === '' ? currentNode.text || 'Idea' : cleaned;
        const nextRoot =
          currentNode.text !== finalText
            ? updateNode(activeDoc.root, canonicalTargetId, { text: finalText })
            : activeDoc.root;

        let committedHist = prevHist;
        let didMutate = false;

        if (session.isNew) {
          const base = session.baseHistory ?? prevHist;
          const committedDoc: MindMap = { ...activeDoc, root: nextRoot };
          committedHist = pushHistory(base, committedDoc);
          didMutate = true;
        } else if (nextRoot !== activeDoc.root) {
          const committedDoc: MindMap = { ...activeDoc, root: nextRoot };
          committedHist = pushHistory(prevHist, committedDoc);
          didMutate = true;
        }

        if (didMutate) {
          scheduleSave(committedHist.present);
        }

        if (action === 'tab-child') {
          const childRes = addChildNode(committedHist.present.root, canonicalTargetId, '');
          if (!childRes.added || !childRes.newNodeId) {
            if (didMutate) applyHistory(committedHist);
            clearEditingState();
            return;
          }
          let nextChildRoot = childRes.root;
          const leafNode = findNode(nextChildRoot, targetLeafId);
          const parentIsAlias = Boolean(leafNode?.linkTo);
          if (parentIsAlias && leafNode?.collapsed) {
            nextChildRoot = updateNode(nextChildRoot, targetLeafId, { collapsed: false });
          }
          const newInstanceId = composeChildInstanceId(targetId, childRes.newNodeId, parentIsAlias);
          const placeholderDoc: MindMap = { ...committedHist.present, root: nextChildRoot };
          applyHistory({
            past: committedHist.past,
            present: placeholderDoc,
            future: committedHist.future,
          });
          editingSessionRef.current = {
            id: newInstanceId,
            draft: '',
            isNew: true,
            baseHistory: committedHist,
            fallbackSelectionId: targetId,
          };
          applySelectedId(newInstanceId);
          setEditingId(newInstanceId);
          setEditingDraft('');
          setEditingSelectAll(false);
          setIsNewEditingNode(true);
          return;
        }

        if (action === 'enter-sibling') {
          if (targetId === rootBoundary || targetLeafId === rootBoundary) {
            if (didMutate) applyHistory(committedHist);
            clearEditingState();
            return;
          }
          const sibRes = addSiblingNode(
            committedHist.present.root,
            targetLeafId,
            'after',
            '',
            committedHist.present.settings.layout,
          );
          if (sibRes.root === committedHist.present.root || !sibRes.newNodeId) {
            if (didMutate) applyHistory(committedHist);
            clearEditingState();
            return;
          }
          const newInstanceId = isMirroredInstanceId(targetId)
            ? composeChildInstanceId(getInstanceParentPrefix(targetId), sibRes.newNodeId, true)
            : sibRes.newNodeId;
          const placeholderDoc: MindMap = { ...committedHist.present, root: sibRes.root };
          applyHistory({
            past: committedHist.past,
            present: placeholderDoc,
            future: committedHist.future,
          });
          editingSessionRef.current = {
            id: newInstanceId,
            draft: '',
            isNew: true,
            baseHistory: committedHist,
            fallbackSelectionId: targetId,
          };
          applySelectedId(newInstanceId);
          setEditingId(newInstanceId);
          setEditingDraft('');
          setEditingSelectAll(false);
          setIsNewEditingNode(true);
          return;
        }

        if (didMutate) {
          applyHistory(committedHist);
        }
        clearEditingState();
      },
      [applyHistory, applySelectedId, clearEditingState, scheduleSave],
    );

    const commitActiveEditSync = useCallback(() => {
      if (editingSessionRef.current) {
        handleCommitEdit('stay');
      }
      detailsDrawerRef.current?.flushPendingNote();
    }, [handleCommitEdit]);

    const lastUnloadFlushedKeyRef = useRef<string>('');
    const attemptUnloadFlush = useCallback((): boolean => {
      if (isReadOnlyRef.current) return false;
      detailsDrawerRef.current?.flushPendingNote();
      const curKey = activeDocKeyRef.current;
      const session = editingSessionRef.current;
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
        const trimmed = session.draft.trim();
        const cleaned = session.draft.replace(/^\s*\n+/, '').replace(/\s+$/, '');
        const canonicalId = resolveCanonicalNodeId(curHist.present.root, session.id);
        const node = findNode(curHist.present.root, canonicalId);
        if (node && trimmed !== '' && (session.isNew || node.text !== cleaned)) {
          unloadDoc = {
            ...curHist.present,
            root: updateNode(curHist.present.root, canonicalId, { text: cleaned }),
          };
          unloadKey = `edit::${curKey}::${canonicalId}::${cleaned}`;
          hasUnsaved = true;
        }
      }

      if (!unloadDoc && pending) {
        unloadDoc = pending.doc;
        matchedPendingRevision = pending.revision;
        unloadKey = `rev::${pending.docKey}::${pending.revision}`;
      }

      if (unloadDoc && curKey && unloadKey && unloadKey !== lastUnloadFlushedKeyRef.current) {
        lastUnloadFlushedKeyRef.current = unloadKey;
        const targetKey = pending?.docKey ?? curKey;
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        void hostRef.current
          .saveMap(unloadDoc)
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
            lastUnloadFlushedKeyRef.current = '';
          });
      }

      return hasUnsaved;
    }, [updateSaveStatus]);

    // Effective root respects Focus Mode
    const effectiveRoot = useMemo<MindNode | null>(() => {
      if (!activeMap) return null;
      return resolveEffectiveRootNode(activeMap, focusNodeId);
    }, [activeMap, focusNodeId]);

    const layoutResult = useMemo(() => {
      if (!activeMap || !effectiveRoot) return null;
      return computeLayout(effectiveRoot, activeMap.settings, isDark, activeMap.root);
    }, [activeMap, effectiveRoot, isDark]);

    const fitToScreen = useCallback(
      (overrideLayout = layoutResult) => {
        if (!overrideLayout) return;
        const leftPad = effectiveSidebarOpen ? 296 : 36;
        const rightPad = detailsOpen ? 426 : inspectorOpen ? 316 : 36;
        const topPad = 82;
        const bottomPad = 82;

        const availW = Math.max(240, viewportSize.width - leftPad - rightPad);
        const availH = Math.max(200, viewportSize.height - topPad - bottomPad);

        const contentW = Math.max(120, overrideLayout.bounds.width + 80);
        const contentH = Math.max(90, overrideLayout.bounds.height + 80);

        const zoom = Math.min(1.25, Math.max(0.35, Math.min(availW / contentW, availH / contentH)));
        const contentMidX = (overrideLayout.bounds.minX + overrideLayout.bounds.maxX) / 2;
        const contentMidY = (overrideLayout.bounds.minY + overrideLayout.bounds.maxY) / 2;

        const targetCenterX = leftPad + availW / 2;
        const targetCenterY = topPad + availH / 2;

        setCamera({
          zoom,
          x: targetCenterX - contentMidX * zoom,
          y: targetCenterY - contentMidY * zoom,
        });
      },
      [layoutResult, effectiveSidebarOpen, inspectorOpen, detailsOpen, viewportSize],
    );

    const ensureNodeVisible = useCallback(
      (nodeId: string, currentLayout = layoutResult) => {
        if (!currentLayout) return;
        const pos = currentLayout.nodeMap.get(nodeId);
        if (!pos) return;

        const leftMargin = effectiveSidebarOpen ? 296 : 44;
        const rightMargin = detailsOpen ? 426 : inspectorOpen ? 316 : 44;
        const topMargin = 84;
        const bottomMargin = 88;

        setCamera((prev) => {
          const sx1 = pos.x * prev.zoom + prev.x;
          const sx2 = (pos.x + pos.w) * prev.zoom + prev.x;
          const sy1 = pos.y * prev.zoom + prev.y;
          const sy2 = (pos.y + pos.h) * prev.zoom + prev.y;

          let nx = prev.x;
          let ny = prev.y;
          if (sx1 < leftMargin) nx += leftMargin - sx1 + 24;
          else if (sx2 > viewportSize.width - rightMargin) {
            nx -= sx2 - (viewportSize.width - rightMargin) + 24;
          }
          if (sy1 < topMargin) ny += topMargin - sy1 + 24;
          else if (sy2 > viewportSize.height - bottomMargin) {
            ny -= sy2 - (viewportSize.height - bottomMargin) + 24;
          }
          if (nx === prev.x && ny === prev.y) return prev;
          return { ...prev, x: nx, y: ny };
        });
      },
      [layoutResult, effectiveSidebarOpen, inspectorOpen, detailsOpen, viewportSize],
    );

    const fitTriggerRef = useRef<string>('');
    useEffect(() => {
      if (!layoutResult || !docKey) return;
      const key = `${docKey}::${focusNodeId ?? ''}::${activeMap?.settings.layout ?? ''}`;
      if (fitTriggerRef.current !== key) {
        fitTriggerRef.current = key;
        fitToScreen(layoutResult);
      }
    }, [layoutResult, docKey, focusNodeId, activeMap?.settings.layout, fitToScreen]);

    // --- Mind Map Mutation Helpers ---

    const commitMapMutation = useCallback(
      (mutator: (prev: MindMap) => MindMap): boolean => {
        if (isReadOnlyRef.current) return false;
        if (editingSessionRef.current) {
          commitActiveEditSync();
        }
        const prev = historyRef.current;
        if (!prev) return false;
        const next = mutator(prev.present);
        if (next === prev.present) return false;
        const nextHist = pushHistory(prev, next);
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        return true;
      },
      [applyHistory, commitActiveEditSync, scheduleSave],
    );

    const revalidateSelectionAfterHistoryStep = useCallback(
      (nextPresent: MindMap) => {
        let nextFocus = focusNodeIdRef.current;
        if (nextFocus && !findNode(nextPresent.root, nextFocus)) {
          nextFocus = null;
          applyFocusNodeId(null);
        }
        const nextEffRoot = resolveEffectiveRootNode(nextPresent, nextFocus);
        if (!isInstanceValidInRoot(nextPresent.root, selectedIdRef.current, nextEffRoot)) {
          applySelectedId(nextEffRoot.id);
        }
      },
      [applyFocusNodeId, applySelectedId],
    );

    const handleUndo = useCallback(() => {
      if (isReadOnlyRef.current) return;
      if (editingSessionRef.current) {
        commitActiveEditSync();
      } else {
        detailsDrawerRef.current?.flushPendingNote();
      }
      const prev = historyRef.current;
      if (!prev || prev.past.length === 0) return;
      const next = undoHistory(prev);
      if (next === prev) return;
      applyHistory(next);
      revalidateSelectionAfterHistoryStep(next.present);
      scheduleSave(next.present);
    }, [applyHistory, commitActiveEditSync, revalidateSelectionAfterHistoryStep, scheduleSave]);

    const handleRedo = useCallback(() => {
      if (isReadOnlyRef.current) return;
      if (editingSessionRef.current) {
        commitActiveEditSync();
      } else {
        detailsDrawerRef.current?.flushPendingNote();
      }
      const prev = historyRef.current;
      if (!prev || prev.future.length === 0) return;
      const next = redoHistory(prev);
      if (next === prev) return;
      applyHistory(next);
      revalidateSelectionAfterHistoryStep(next.present);
      scheduleSave(next.present);
    }, [applyHistory, commitActiveEditSync, revalidateSelectionAfterHistoryStep, scheduleSave]);

    const handleUpdateSettings = useCallback(
      (patch: Partial<MapSettings>) => {
        commitMapMutation((doc) => {
          if (!settingsPatchHasChanges(doc.settings, patch)) return doc;
          return {
            ...doc,
            settings: { ...doc.settings, ...patch },
          };
        });
      },
      [commitMapMutation],
    );

    const handleUpdateNode = useCallback(
      (instanceId: string, patch: Partial<MindNode>) => {
        commitMapMutation((doc) => {
          const leafId = getInstanceLeafNodeId(instanceId);
          const canonicalId = resolveCanonicalNodeId(doc.root, instanceId);

          const instancePatch: Partial<MindNode> = {};
          const canonicalPatch: Partial<MindNode> = {};
          for (const key of Object.keys(patch) as Array<keyof MindNode>) {
            if (key === 'side' || key === 'collapsed') {
              (instancePatch as Record<string, unknown>)[key] = patch[key];
            } else {
              (canonicalPatch as Record<string, unknown>)[key] = patch[key];
            }
          }

          let nextRoot = doc.root;
          if (Object.keys(instancePatch).length > 0) {
            nextRoot = updateNode(nextRoot, leafId, instancePatch);
          }
          if (Object.keys(canonicalPatch).length > 0) {
            nextRoot = updateNode(nextRoot, canonicalId, canonicalPatch);
            if (leafId !== canonicalId) {
              const aliasClear: Partial<MindNode> = {};
              if (canonicalPatch.color !== undefined) aliasClear.color = '';
              if (canonicalPatch.shape !== undefined) aliasClear.shape = '';
              if (Object.keys(aliasClear).length > 0) {
                nextRoot = updateNode(nextRoot, leafId, aliasClear);
              }
            }
          }

          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
      },
      [commitMapMutation],
    );

    const handleAddChild = useCallback(
      (parentId?: string) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        const prevHist = historyRef.current;
        if (!prevHist) return;
        const targetParentInstanceId = parentId ?? selectedIdRef.current;
        const currentDoc = prevHist.present;
        const targetLeafId = getInstanceLeafNodeId(targetParentInstanceId);
        const targetCanonicalId = resolveCanonicalNodeId(currentDoc.root, targetParentInstanceId);
        if (!findNode(currentDoc.root, targetCanonicalId)) return;

        const res = addChildNode(currentDoc.root, targetCanonicalId, '');
        if (!res.added || !res.newNodeId || res.root === currentDoc.root) return;

        let nextRoot = res.root;
        const leafNode = findNode(nextRoot, targetLeafId);
        const parentIsAlias = Boolean(leafNode?.linkTo);
        if (parentIsAlias && leafNode?.collapsed) {
          nextRoot = updateNode(nextRoot, targetLeafId, { collapsed: false });
        }
        const newInstanceId = composeChildInstanceId(
          targetParentInstanceId,
          res.newNodeId,
          parentIsAlias,
        );

        const placeholderDoc: MindMap = { ...currentDoc, root: nextRoot };
        applyHistory({
          past: prevHist.past,
          present: placeholderDoc,
          future: prevHist.future,
        });
        editingSessionRef.current = {
          id: newInstanceId,
          draft: '',
          isNew: true,
          baseHistory: prevHist,
          fallbackSelectionId: targetParentInstanceId,
        };
        applySelectedId(newInstanceId);
        setEditingId(newInstanceId);
        setEditingDraft('');
        setEditingSelectAll(false);
        setIsNewEditingNode(true);
      },
      [applyHistory, applySelectedId, commitActiveEditSync],
    );

    const handleAddSibling = useCallback(
      (targetId?: string, position: 'after' | 'before' = 'after') => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        const prevHist = historyRef.current;
        if (!prevHist) return;
        const resolvedTargetId = targetId ?? selectedIdRef.current;
        const currentDoc = prevHist.present;
        const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
        const targetLeafId = getInstanceLeafNodeId(resolvedTargetId);
        if (resolvedTargetId === effRoot.id || targetLeafId === effRoot.id) {
          handleAddChild(resolvedTargetId);
          return;
        }
        if (!findNode(currentDoc.root, targetLeafId)) return;

        const res = addSiblingNode(
          currentDoc.root,
          targetLeafId,
          position,
          '',
          currentDoc.settings.layout,
        );
        if (!res.newNodeId || res.root === currentDoc.root) return;

        const newInstanceId = isMirroredInstanceId(resolvedTargetId)
          ? composeChildInstanceId(getInstanceParentPrefix(resolvedTargetId), res.newNodeId, true)
          : res.newNodeId;

        const placeholderDoc: MindMap = { ...currentDoc, root: res.root };
        applyHistory({
          past: prevHist.past,
          present: placeholderDoc,
          future: prevHist.future,
        });
        editingSessionRef.current = {
          id: newInstanceId,
          draft: '',
          isNew: true,
          baseHistory: prevHist,
          fallbackSelectionId: resolvedTargetId,
        };
        applySelectedId(newInstanceId);
        setEditingId(newInstanceId);
        setEditingDraft('');
        setEditingSelectAll(false);
        setIsNewEditingNode(true);
      },
      [applyHistory, applySelectedId, commitActiveEditSync, handleAddChild],
    );

    const handleStartEdit = useCallback(
      (id: string, initialText?: string) => {
        if (isReadOnlyRef.current) return;
        if (editingSessionRef.current?.id === id) return;
        if (editingSessionRef.current && editingSessionRef.current.id !== id) {
          commitActiveEditSync();
        }
        const currentDoc = historyRef.current?.present;
        if (!currentDoc) return;
        const canonical = resolveCanonicalNode(currentDoc.root, id);
        if (!canonical) return;
        const draft = initialText !== undefined ? initialText : canonical.text;
        const selectAll = initialText === undefined;

        editingSessionRef.current = {
          id,
          draft,
          isNew: false,
          baseHistory: null,
          fallbackSelectionId: id,
        };
        applySelectedId(id);
        setEditingId(id);
        setEditingDraft(draft);
        setEditingSelectAll(selectAll);
        setIsNewEditingNode(false);
      },
      [applySelectedId, commitActiveEditSync],
    );

    const handleDeleteNode = useCallback(
      (nodeId: string, opts?: { silent?: boolean }): boolean => {
        if (isReadOnlyRef.current) return false;
        commitActiveEditSync();
        const prevHist = historyRef.current;
        if (!prevHist) return false;
        const currentDoc = prevHist.present;
        const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
        const leafId = getInstanceLeafNodeId(nodeId);
        if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) {
          return false;
        }

        const targetLeaf = findNode(currentDoc.root, leafId);
        const wasAlias = Boolean(targetLeaf?.linkTo);
        const leafParent = findParent(currentDoc.root, leafId)?.parent ?? null;

        const { root, fallbackSelectionId, promotedAliasIds } = deleteNode(
          currentDoc.root,
          leafId,
          currentDoc.settings.layout,
        );
        if (root === currentDoc.root) return false;

        let nextSelection = fallbackSelectionId;
        if (isMirroredInstanceId(nodeId)) {
          const prefix = getInstanceParentPrefix(nodeId);
          if (leafParent && fallbackSelectionId === leafParent.id) {
            nextSelection = prefix;
          } else {
            nextSelection = composeChildInstanceId(prefix, fallbackSelectionId, true);
          }
        }

        const nextHist = pushHistory(prevHist, { ...currentDoc, root });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        applySelectedId(nextSelection);
        clearEditingState();

        if (!opts?.silent) {
          if (wasAlias) {
            showToast('Removed linked copy (original unchanged)');
          } else if (promotedAliasIds && promotedAliasIds.length > 0) {
            showToast('Deleted node — linked copy promoted to preserve branch');
          }
        }
        return true;
      },
      [
        applyHistory,
        applySelectedId,
        clearEditingState,
        commitActiveEditSync,
        scheduleSave,
        showToast,
      ],
    );

    const handleDuplicateNode = useCallback(
      (nodeId: string) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        const prevHist = historyRef.current;
        if (!prevHist) return;
        const currentDoc = prevHist.present;
        const effRoot = resolveEffectiveRootNode(currentDoc, focusNodeIdRef.current);
        const leafId = getInstanceLeafNodeId(nodeId);
        if (leafId === currentDoc.root.id || nodeId === effRoot.id || leafId === effRoot.id) return;

        const { root, newNodeId } = duplicateBranch(currentDoc.root, nodeId);
        if (root === currentDoc.root) return;

        const nextInstanceId = isMirroredInstanceId(nodeId)
          ? composeChildInstanceId(getInstanceParentPrefix(nodeId), newNodeId, true)
          : newNodeId;

        const nextHist = pushHistory(prevHist, { ...currentDoc, root });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        applySelectedId(nextInstanceId);
      },
      [applyHistory, applySelectedId, commitActiveEditSync, scheduleSave],
    );

    const handleToggleCollapse = useCallback(
      (nodeId: string) => {
        if (isReadOnlyRef.current) {
          // Allow folding/unfolding in read-only preview without saving to disk
          const prev = historyRef.current;
          if (!prev) return;
          const nextRoot = toggleCollapseNode(prev.present.root, nodeId);
          if (nextRoot === prev.present.root) return;
          applyHistory({ ...prev, present: { ...prev.present, root: nextRoot } });
          return;
        }
        const changed = commitMapMutation((doc) => {
          const nextRoot = toggleCollapseNode(doc.root, nodeId);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        if (!changed) return;
        const nextDoc = historyRef.current?.present;
        if (!nextDoc) return;
        const leafId = getInstanceLeafNodeId(nodeId);
        const toggled = findNode(nextDoc.root, leafId);
        const curSel = selectedIdRef.current;
        if (toggled?.collapsed && curSel !== nodeId) {
          const hiddenMirroredDescendant = curSel.startsWith(`${nodeId}${LINK_INSTANCE_SEP}`);
          const hiddenDirectDescendant =
            !isMirroredInstanceId(curSel) && isDescendant(toggled, curSel);
          if (hiddenMirroredDescendant || hiddenDirectDescendant) {
            const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
            if (isInstanceValidInRoot(nextDoc.root, nodeId, effRoot)) {
              applySelectedId(nodeId);
            }
          }
        }
      },
      [applyHistory, applySelectedId, commitMapMutation],
    );

    const handleReparentNode = useCallback(
      (dragId: string, targetParentId: string) => {
        if (isReadOnlyRef.current) return;
        const prevDoc = historyRef.current?.present;
        const dragLeafId = getInstanceLeafNodeId(dragId);
        const targetCanonicalId = prevDoc
          ? resolveCanonicalNodeId(prevDoc.root, targetParentId)
          : targetParentId;
        const prevParentId = prevDoc ? findParent(prevDoc.root, dragLeafId)?.parent.id : null;

        const changed = commitMapMutation((doc) => {
          const nextRoot = reparentNode(doc.root, dragId, targetParentId);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        if (changed) {
          const nextDoc = historyRef.current?.present;
          const targetLeaf = nextDoc
            ? findNode(nextDoc.root, getInstanceLeafNodeId(targetParentId))
            : null;
          const nextSelected = composeChildInstanceId(
            targetParentId,
            dragLeafId,
            Boolean(targetLeaf?.linkTo),
          );
          applySelectedId(nextSelected);
        } else if (
          prevDoc &&
          dragLeafId !== prevDoc.root.id &&
          dragLeafId !== targetCanonicalId &&
          prevParentId !== targetCanonicalId
        ) {
          showToast('Cannot move branch — would create a circular link');
        }
      },
      [applySelectedId, commitMapMutation, showToast],
    );

    const handleExpandAll = useCallback(() => {
      if (isReadOnlyRef.current) {
        const prev = historyRef.current;
        if (!prev) return;
        const nextRoot = setAllCollapsed(prev.present.root, false);
        if (nextRoot !== prev.present.root) {
          applyHistory({ ...prev, present: { ...prev.present, root: nextRoot } });
        }
        return;
      }
      const changed = commitMapMutation((doc) => {
        const nextRoot = setAllCollapsed(doc.root, false);
        if (nextRoot === doc.root) return doc;
        return { ...doc, root: nextRoot };
      });
      if (changed) showToast('Expanded all branches');
    }, [applyHistory, commitMapMutation, showToast]);

    const handleCollapseAll = useCallback(() => {
      if (isReadOnlyRef.current) {
        const prev = historyRef.current;
        if (!prev) return;
        const nextRoot = setAllCollapsed(prev.present.root, true);
        if (nextRoot !== prev.present.root) {
          applyHistory({ ...prev, present: { ...prev.present, root: nextRoot } });
          const effRoot = resolveEffectiveRootNode(prev.present, focusNodeIdRef.current);
          applySelectedId(effRoot.id);
        }
        return;
      }
      const changed = commitMapMutation((doc) => {
        const nextRoot = setAllCollapsed(doc.root, true);
        if (nextRoot === doc.root) return doc;
        return { ...doc, root: nextRoot };
      });
      if (changed) {
        const nextDoc = historyRef.current?.present;
        if (nextDoc) {
          const effRoot = resolveEffectiveRootNode(nextDoc, focusNodeIdRef.current);
          applySelectedId(effRoot.id);
        }
        showToast('Collapsed all branches');
      }
    }, [applyHistory, applySelectedId, commitMapMutation, showToast]);

    const selectAndRevealNode = useCallback(
      (id: string) => {
        const prevHist = historyRef.current;
        if (!prevHist) return;
        const currentDoc = prevHist.present;

        if (focusNodeIdRef.current) {
          const focusedNode = findNode(currentDoc.root, focusNodeIdRef.current);
          const primarySegment = getInstanceSegments(id)[0] ?? id;
          if (!focusedNode || !findNode(focusedNode, primarySegment)) {
            applyFocusNodeId(null);
          }
        }

        const expanded = expandPathToNode(currentDoc.root, id);
        if (expanded !== currentDoc.root) {
          applyHistory({
            ...prevHist,
            present: { ...currentDoc, root: expanded },
          });
        }
        applySelectedId(id);
      },
      [applyFocusNodeId, applyHistory, applySelectedId],
    );

    const handleJumpToLinkedPeer = useCallback(
      (instanceId: string) => {
        commitActiveEditSync();
        const doc = historyRef.current?.present;
        if (!doc) return;
        const peers = getLinkedPeerIds(doc.root, instanceId);
        if (peers.length < 2) return;
        const leafId = getInstanceLeafNodeId(instanceId);
        let idx = peers.indexOf(instanceId);
        if (idx < 0) idx = peers.indexOf(leafId);
        if (idx < 0) idx = 0;
        const nextPeerId = peers[(idx + 1) % peers.length];
        selectAndRevealNode(nextPeerId);
      },
      [commitActiveEditSync, selectAndRevealNode],
    );

    const handleUnlinkNode = useCallback(
      (instanceId: string) => {
        const changed = commitMapMutation((doc) => {
          const nextRoot = unlinkNode(doc.root, instanceId);
          if (nextRoot === doc.root) return doc;
          return { ...doc, root: nextRoot };
        });
        if (changed) {
          showToast('Unlinked — branch is now an independent copy');
        }
      },
      [commitMapMutation, showToast],
    );

    // --- Copy / Cut / Paste / Paste as Linked ---

    const writePlainTextToClipboard = useCallback((text: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => {
          // Ignore clipboard permission denials in restricted webviews
        });
      }
    }, []);

    const readPlainTextFromClipboard = useCallback(async (): Promise<string> => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        try {
          return await navigator.clipboard.readText();
        } catch {
          return '';
        }
      }
      return '';
    }, []);

    const handleCopyNode = useCallback(
      (targetInstanceId?: string, opts?: { skipSystemWrite?: boolean }): string | null => {
        commitActiveEditSync();
        const doc = historyRef.current?.present;
        if (!doc) return null;
        const instId = targetInstanceId ?? selectedIdRef.current;
        const snapshot = snapshotSubtreeForCopy(doc.root, instId);
        if (!snapshot) return null;
        const canonicalId = resolveCanonicalNodeId(doc.root, instId);

        applyClipboard({
          node: snapshot,
          sourceNodeId: canonicalId,
          sourceMapId: doc.id,
          mode: 'copy',
        });

        const mdText = nodeToMarkdownText(snapshot, doc.root);
        lastCopiedPlainTextRef.current = mdText;
        if (!opts?.skipSystemWrite) {
          writePlainTextToClipboard(mdText);
        }
        showToast(`Copied “${formatShortLabel(snapshot.text)}”`);
        return mdText;
      },
      [applyClipboard, commitActiveEditSync, showToast, writePlainTextToClipboard],
    );

    const handleCutNode = useCallback(
      (targetInstanceId?: string, opts?: { skipSystemWrite?: boolean }): string | null => {
        if (isReadOnlyRef.current) return null;
        commitActiveEditSync();
        const doc = historyRef.current?.present;
        if (!doc) return null;
        const instId = targetInstanceId ?? selectedIdRef.current;
        const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
        const leafId = getInstanceLeafNodeId(instId);
        if (leafId === doc.root.id || instId === effRoot.id || leafId === effRoot.id) {
          showToast('Cannot cut the central root node');
          return null;
        }

        const snapshot = snapshotSubtreeForCopy(doc.root, instId);
        if (!snapshot) return null;
        const canonicalId = resolveCanonicalNodeId(doc.root, instId);
        const mdText = nodeToMarkdownText(snapshot, doc.root);

        const deleted = handleDeleteNode(instId, { silent: true });
        if (!deleted) return null;

        applyClipboard({
          node: snapshot,
          sourceNodeId: canonicalId,
          sourceMapId: doc.id,
          mode: 'cut',
          cutConsumed: false,
        });

        lastCopiedPlainTextRef.current = mdText;
        if (!opts?.skipSystemWrite) {
          writePlainTextToClipboard(mdText);
        }
        showToast(`Cut “${formatShortLabel(snapshot.text)}”`);
        return mdText;
      },
      [applyClipboard, commitActiveEditSync, handleDeleteNode, showToast, writePlainTextToClipboard],
    );

    const handlePasteNormal = useCallback(
      async (targetInstanceId?: string, externalText?: string) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        if (!historyRef.current) return;
        const parentInstId = targetInstanceId ?? selectedIdRef.current;

        const sysText =
          externalText !== undefined ? externalText : await readPlainTextFromClipboard();

        const prevHist = historyRef.current;
        if (!prevHist || isReadOnlyRef.current) return;
        const doc = prevHist.present;
        const clip = clipboardRef.current;

        const useInternal =
          Boolean(clip) && (!sysText || sysText === lastCopiedPlainTextRef.current);

        if (useInternal && clip) {
          const preserveIds =
            clip.mode === 'cut' && !clip.cutConsumed && clip.sourceMapId === doc.id;
          const res = pasteSubtreeAsChild(doc.root, parentInstId, clip.node, preserveIds);
          if (!res.added) return;

          const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
          applyHistory(nextHist);
          scheduleSave(nextHist.present);
          applySelectedId(res.newInstanceId);
          if (preserveIds) {
            applyClipboard({ ...clip, cutConsumed: true });
          }
          showToast(`Pasted “${formatShortLabel(clip.node.text)}”`);
          return;
        }

        if (sysText && sysText.trim().length > 0) {
          const parsedNodes = parseClipboardTextToNodes(sysText);
          if (parsedNodes.length === 0) return;
          const res = pasteNodesAsChildren(doc.root, parentInstId, parsedNodes);
          if (res.addedCount === 0) return;

          const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
          applyHistory(nextHist);
          scheduleSave(nextHist.present);
          if (res.firstInstanceId) applySelectedId(res.firstInstanceId);
          showToast(
            res.addedCount === 1 ? 'Pasted from clipboard' : `Pasted ${res.addedCount} nodes`,
          );
        }
      },
      [
        applyClipboard,
        applyHistory,
        applySelectedId,
        commitActiveEditSync,
        readPlainTextFromClipboard,
        scheduleSave,
        showToast,
      ],
    );

    const handlePasteLinked = useCallback(
      (targetInstanceId?: string) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        const prevHist = historyRef.current;
        if (!prevHist) return;
        const doc = prevHist.present;
        const parentInstId = targetInstanceId ?? selectedIdRef.current;
        const clip = clipboardRef.current;

        if (!clip) {
          showToast('Copy a node first to paste a linked copy');
          return;
        }
        if (clip.sourceMapId !== doc.id) {
          showToast('Linked copies can only reference nodes within the same mind map');
          return;
        }
        if (clip.mode === 'cut' && !findNode(doc.root, clip.sourceNodeId)) {
          showToast('Paste the cut node first before creating a linked copy');
          return;
        }

        const res = pasteLinkedNodeAsChild(doc.root, parentInstId, clip.sourceNodeId);
        if (!res.added) {
          showToast(res.error || 'Cannot paste linked copy here');
          return;
        }

        const nextHist = pushHistory(prevHist, { ...doc, root: res.root });
        applyHistory(nextHist);
        scheduleSave(nextHist.present);
        applySelectedId(res.newInstanceId);
        showToast(`Linked “${formatShortLabel(clip.node.text)}” (live-synced)`);
      },
      [applyHistory, applySelectedId, commitActiveEditSync, scheduleSave, showToast],
    );

    // --- Node Details & Attachments ---

    const handleOpenNodeDetails = useCallback(
      (instanceId: string, section?: NodeDetailSection) => {
        commitActiveEditSync();
        setContextMenu(null);
        selectAndRevealNode(instanceId);
        setInspectorOpen(false);
        setDetailsOpen(true);
        if (section) {
          setDetailsFocusRequest({ section, seq: ++detailsFocusSeqRef.current });
        }
      },
      [commitActiveEditSync, selectAndRevealNode],
    );

    const handleToggleDetails = useCallback(() => {
      setContextMenu(null);
      setDetailsOpen((prev) => {
        if (prev) {
          detailsDrawerRef.current?.flushPendingNote();
          return false;
        }
        commitActiveEditSync();
        setInspectorOpen(false);
        return true;
      });
    }, [commitActiveEditSync]);

    const handleToggleInspector = useCallback(() => {
      if (isReadOnlyRef.current) return;
      setContextMenu(null);
      setInspectorOpen((prev) => {
        if (prev) return false;
        detailsDrawerRef.current?.flushPendingNote();
        setDetailsOpen(false);
        return true;
      });
    }, []);

    const handleOpenExternalUrl = useCallback(
      async (rawUrl: string) => {
        if (!rawUrl) return;
        try {
          await hostRef.current.openExternalUrl(rawUrl);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not open link');
        }
      },
      [showToast],
    );

    const handlePickAttachments = useCallback(async (): Promise<NodeAttachment[]> => {
      if (isReadOnlyRef.current) return [];
      return hostRef.current.pickAndAttachFiles();
    }, []);

    const handleAttachFileBytes = useCallback(
      async (fileName: string, dataBase64: string): Promise<NodeAttachment | null> => {
        if (isReadOnlyRef.current) return null;
        return hostRef.current.attachFileBytes(fileName, dataBase64);
      },
      [],
    );

    const handleReadAttachmentPreview = useCallback(
      async (relPath: string): Promise<AttachmentPreview> => {
        return hostRef.current.readAttachmentPreview(relPath);
      },
      [],
    );

    const handleOpenAttachment = useCallback(
      async (relPath: string) => {
        try {
          await hostRef.current.openAttachment(relPath);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not open attachment');
        }
      },
      [showToast],
    );

    const handleRevealAttachment = useCallback(
      async (relPath: string) => {
        try {
          await hostRef.current.revealAttachment(relPath);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not reveal attachment');
        }
      },
      [showToast],
    );

    // --- Context Menu Openers (container-relative coords for split-pane accuracy) ---

    const toRelativePoint = useCallback((clientX: number, clientY: number) => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return { x: clientX, y: clientY };
      return { x: clientX - rect.left, y: clientY - rect.top };
    }, []);

    const handleOpenNodeContextMenu = useCallback(
      (e: React.MouseEvent, node: PositionedNode) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        applySelectedId(node.id);
        const doc = historyRef.current?.present;
        if (!doc) return;
        const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
        const pt = toRelativePoint(e.clientX, e.clientY);
        setContextMenu({
          kind: 'node',
          x: pt.x,
          y: pt.y,
          instanceId: node.id,
          label: node.node.text || 'Idea',
          isRootBoundary: node.id === effRoot.id || node.realNodeId === doc.root.id,
          isMapRoot: node.realNodeId === doc.root.id,
          hasChildren: node.hasChildren,
          isCollapsed: node.collapsed,
          isFocused: focusNodeIdRef.current === node.canonicalId,
          hasDetails: node.details.hasAny,
          linkRole: node.linkRole,
          linkCount: node.linkCount,
        });
      },
      [applySelectedId, commitActiveEditSync, toRelativePoint],
    );

    const handleOpenOutlineNodeContextMenu = useCallback(
      (e: React.MouseEvent, instanceId: string) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        selectAndRevealNode(instanceId);
        const doc = historyRef.current?.present;
        if (!doc) return;
        const effRoot = resolveEffectiveRootNode(doc, focusNodeIdRef.current);
        const pt = toRelativePoint(e.clientX, e.clientY);
        const pos = layoutResult?.nodeMap.get(instanceId);
        if (pos) {
          setContextMenu({
            kind: 'node',
            x: pt.x,
            y: pt.y,
            instanceId: pos.id,
            label: pos.node.text || 'Idea',
            isRootBoundary: pos.id === effRoot.id || pos.realNodeId === doc.root.id,
            isMapRoot: pos.realNodeId === doc.root.id,
            hasChildren: pos.hasChildren,
            isCollapsed: pos.collapsed,
            isFocused: focusNodeIdRef.current === pos.canonicalId,
            hasDetails: pos.details.hasAny,
            linkRole: pos.linkRole,
            linkCount: pos.linkCount,
          });
          return;
        }

        const leafId = getInstanceLeafNodeId(instanceId);
        const leaf = findNode(doc.root, leafId);
        const canonical = resolveCanonicalNode(doc.root, instanceId);
        if (!leaf || !canonical) return;
        const aliases = findLinkedAliases(doc.root, canonical.id);
        let linkRole: NodeLinkRole = 'none';
        if (leaf.linkTo) linkRole = 'alias';
        else if (isMirroredInstanceId(instanceId)) linkRole = 'alias-descendant';
        else if (aliases.length > 0) linkRole = 'source';

        setContextMenu({
          kind: 'node',
          x: pt.x,
          y: pt.y,
          instanceId,
          label: canonical.text || 'Idea',
          isRootBoundary: instanceId === effRoot.id || leafId === doc.root.id,
          isMapRoot: leafId === doc.root.id,
          hasChildren: (canonical.children?.length ?? 0) > 0,
          isCollapsed: Boolean(leaf.collapsed),
          isFocused: focusNodeIdRef.current === canonical.id,
          hasDetails: getNodeDetailsSummary(canonical).hasAny,
          linkRole,
          linkCount: linkRole === 'alias' || linkRole === 'source' ? 1 + aliases.length : 0,
        });
      },
      [commitActiveEditSync, layoutResult, selectAndRevealNode, toRelativePoint],
    );

    const handleOpenCanvasContextMenu = useCallback(
      (e: React.MouseEvent) => {
        if (isReadOnlyRef.current) return;
        commitActiveEditSync();
        const pt = toRelativePoint(e.clientX, e.clientY);
        setContextMenu({
          kind: 'canvas',
          x: pt.x,
          y: pt.y,
        });
      },
      [commitActiveEditSync, toRelativePoint],
    );

    useEffect(() => {
      if (selectedId && layoutResult) {
        ensureNodeVisible(selectedId, layoutResult);
      }
    }, [selectedId, layoutResult, ensureNodeVisible]);

    // --- Find in Map ---
    const findMatches = useMemo(() => {
      if (!activeMap || !findQuery.trim()) return [];
      return searchNodes(activeMap.root, findQuery);
    }, [activeMap, findQuery]);

    const clampedFindIndex =
      findMatches.length === 0 ? 0 : Math.min(findIndex, findMatches.length - 1);

    const jumpToMatch = useCallback(
      (index: number) => {
        if (!historyRef.current?.present || findMatches.length === 0) return;
        const wrapped = ((index % findMatches.length) + findMatches.length) % findMatches.length;
        setFindIndex(wrapped);
        selectAndRevealNode(findMatches[wrapped]);
      },
      [findMatches, selectAndRevealNode],
    );

    const handleFindQueryChange = useCallback(
      (nextQuery: string) => {
        setFindQuery(nextQuery);
        setFindIndex(0);
        const currentDoc = historyRef.current?.present;
        if (!currentDoc || !nextQuery.trim()) return;
        const matches = searchNodes(currentDoc.root, nextQuery);
        if (matches.length > 0) {
          selectAndRevealNode(matches[0]);
        }
      },
      [selectAndRevealNode],
    );

    // --- Overlay Open Helpers ---
    const handleOpenExport = useCallback(() => {
      commitActiveEditSync();
      setContextMenu(null);
      if (historyRef.current?.present) {
        setExportOpen(true);
      }
    }, [commitActiveEditSync]);

    const handleOpenFind = useCallback(() => {
      commitActiveEditSync();
      setContextMenu(null);
      if (historyRef.current?.present) {
        setFindOpen(true);
      }
    }, [commitActiveEditSync]);

    const handleOpenShortcuts = useCallback(() => {
      commitActiveEditSync();
      setContextMenu(null);
      setShortcutsOpen(true);
    }, [commitActiveEditSync]);

    const handleManualSave = useCallback(async () => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      if (!historyRef.current?.present) return;
      const ok = await flushSave();
      if (ok) {
        showToast('Saved to vault');
      }
    }, [commitActiveEditSync, flushSave, showToast]);

    const toggleFocusOnSelection = useCallback(() => {
      const curDoc = historyRef.current?.present;
      if (!curDoc) return;
      const canonicalSel = resolveCanonicalNodeId(curDoc.root, selectedIdRef.current);
      applyFocusNodeId(
        focusNodeIdRef.current === canonicalSel || canonicalSel === curDoc.root.id
          ? null
          : canonicalSel,
      );
    }, [applyFocusNodeId]);

    const syncTitle = useCallback(
      (newTitle: string) => {
        const latestHist = historyRef.current;
        if (!latestHist) return;
        applyHistory({
          past: latestHist.past.map((doc) => ({ ...doc, title: newTitle })),
          present: { ...latestHist.present, title: newTitle },
          future: latestHist.future.map((doc) => ({ ...doc, title: newTitle })),
        });
      },
      [applyHistory],
    );

    useImperativeHandle(
      ref,
      () => ({
        flushSave,
        commitActiveEditSync,
        attemptUnloadFlush,
        syncTitle,
        updateSettings: handleUpdateSettings,
        fitToScreen: () => fitToScreen(),
        toggleFocusOnSelection,
        expandAll: handleExpandAll,
        collapseAll: handleCollapseAll,
        toggleDetails: handleToggleDetails,
        toggleInspector: handleToggleInspector,
        openExport: handleOpenExport,
        openFind: handleOpenFind,
        openShortcuts: handleOpenShortcuts,
        selectAndRevealNode: (id: string) => {
          commitActiveEditSync();
          selectAndRevealNode(id);
        },
        startEditNode: (id: string) => {
          commitActiveEditSync();
          selectAndRevealNode(id);
          handleStartEdit(id);
        },
        toggleNodeCollapse: handleToggleCollapse,
        openOutlineNodeContextMenu: handleOpenOutlineNodeContextMenu,
        openNodeDetails: handleOpenNodeDetails,
        getCurrentMap: () => historyRef.current?.present ?? null,
      }),
      [
        flushSave,
        commitActiveEditSync,
        attemptUnloadFlush,
        syncTitle,
        handleUpdateSettings,
        fitToScreen,
        toggleFocusOnSelection,
        handleExpandAll,
        handleCollapseAll,
        handleToggleDetails,
        handleToggleInspector,
        handleOpenExport,
        handleOpenFind,
        handleOpenShortcuts,
        selectAndRevealNode,
        handleStartEdit,
        handleToggleCollapse,
        handleOpenOutlineNodeContextMenu,
        handleOpenNodeDetails,
      ],
    );

    // Helper: determines whether a DOM event belongs to this editor instance (crucial for Obsidian split panes!)
    const isEventForThisEditor = useCallback(
      (target: EventTarget | null): boolean => {
        if (!isObsidian) return true;
        if (!isActiveRef.current) return false;
        const root = rootRef.current;
        if (!root) return false;
        const el = target instanceof Node ? target : null;
        if (el && root.contains(el)) return true;
        const active = document.activeElement;
        if (active && root.contains(active)) return true;
        // In Obsidian, when a leaf is active and no external input has focus, activeElement is often document.body.
        if (active === document.body || active === document.documentElement) {
          return true;
        }
        return false;
      },
      [isObsidian],
    );

    // --- Native DOM Copy / Cut / Paste Listeners ---
    useEffect(() => {
      const shouldIgnoreClipboardEvent = (target: EventTarget | null): boolean => {
        if (!isEventForThisEditor(target)) return true;
        if (externalModalOpen || exportOpen || shortcutsOpen || showVersionGuard) {
          return true;
        }
        if (editingId !== null || editingSessionRef.current !== null) return true;
        if (!historyRef.current?.present) return true;
        const el = target as HTMLElement | null;
        if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) {
          return true;
        }
        const selText = window.getSelection?.()?.toString() ?? '';
        return selText.length > 0;
      };

      const onCopy = (e: ClipboardEvent) => {
        if (shouldIgnoreClipboardEvent(e.target)) return;
        const now = Date.now();
        if (
          lastClipboardActionRef.current.type === 'copy' &&
          now - lastClipboardActionRef.current.at < 100
        ) {
          return;
        }
        e.preventDefault();
        lastClipboardActionRef.current = { type: 'copy', at: now };
        const md = handleCopyNode(undefined, { skipSystemWrite: true });
        if (md && e.clipboardData) {
          e.clipboardData.setData('text/plain', md);
        }
      };

      const onCut = (e: ClipboardEvent) => {
        if (isReadOnlyRef.current) return;
        if (shouldIgnoreClipboardEvent(e.target)) return;
        const now = Date.now();
        if (
          lastClipboardActionRef.current.type === 'cut' &&
          now - lastClipboardActionRef.current.at < 100
        ) {
          return;
        }
        e.preventDefault();
        lastClipboardActionRef.current = { type: 'cut', at: now };
        const md = handleCutNode(undefined, { skipSystemWrite: true });
        if (md && e.clipboardData) {
          e.clipboardData.setData('text/plain', md);
        }
      };

      const onPaste = (e: ClipboardEvent) => {
        if (isReadOnlyRef.current) return;
        if (shouldIgnoreClipboardEvent(e.target)) return;
        const now = Date.now();
        if (
          lastClipboardActionRef.current.type === 'paste' &&
          now - lastClipboardActionRef.current.at < 100
        ) {
          return;
        }
        e.preventDefault();
        lastClipboardActionRef.current = { type: 'paste', at: now };
        const text = e.clipboardData?.getData('text/plain') ?? '';
        void handlePasteNormal(undefined, text);
      };

      document.addEventListener('copy', onCopy);
      document.addEventListener('cut', onCut);
      document.addEventListener('paste', onPaste);
      return () => {
        document.removeEventListener('copy', onCopy);
        document.removeEventListener('cut', onCut);
        document.removeEventListener('paste', onPaste);
      };
    }, [
      editingId,
      exportOpen,
      externalModalOpen,
      handleCopyNode,
      handleCutNode,
      handlePasteNormal,
      isEventForThisEditor,
      shortcutsOpen,
      showVersionGuard,
    ]);

    // --- Keyboard Shortcuts (scoped to active container in Obsidian mode) ---
    useEffect(() => {
      let pasteFallbackTimer: number | null = null;

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (!isEventForThisEditor(e.target)) return;

        const mod = e.metaKey || e.ctrlKey;
        const lowerKey = e.key.toLowerCase();
        const target = e.target as HTMLElement | null;
        const isInputFocused =
          target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA' ||
          target?.isContentEditable;
        const anyModalOpen = externalModalOpen || exportOpen || shortcutsOpen;

        if (!isObsidian && desktopTopBar && mod && !e.altKey && lowerKey === 'k') {
          e.preventDefault();
          desktopTopBar.onOpenCommandPalette();
          return;
        }

        if (mod && !e.altKey && lowerKey === 's' && !isReadOnlyRef.current) {
          e.preventDefault();
          void handleManualSave();
          return;
        }

        if (!isObsidian && desktopTopBar && mod && !e.altKey && lowerKey === 'b' && !anyModalOpen && !isInputFocused) {
          e.preventDefault();
          desktopTopBar.onToggleSidebar();
          return;
        }

        if (mod && e.shiftKey && !e.altKey && lowerKey === 'o' && !anyModalOpen) {
          e.preventDefault();
          if (isObsidian) {
            setObsidianOutlineOpen((v) => !v);
          } else {
            desktopTopBar?.onToggleOutline();
          }
          return;
        }

        if (mod && !e.altKey && lowerKey === 'i' && !anyModalOpen && !isInputFocused && !isReadOnlyRef.current) {
          e.preventDefault();
          handleToggleInspector();
          return;
        }

        if (
          mod &&
          !e.altKey &&
          e.key === 'Enter' &&
          activeMap &&
          !anyModalOpen &&
          !isInputFocused &&
          editingId === null &&
          !showVersionGuard
        ) {
          e.preventDefault();
          handleToggleDetails();
          return;
        }

        if (mod && !e.altKey && lowerKey === 'e' && activeMap && !anyModalOpen && !showVersionGuard) {
          e.preventDefault();
          handleOpenExport();
          return;
        }

        if (mod && !e.altKey && lowerKey === 'f' && activeMap && !anyModalOpen && !showVersionGuard) {
          e.preventDefault();
          handleOpenFind();
          return;
        }

        if (e.key === 'Escape') {
          if (contextMenu) {
            e.preventDefault();
            setContextMenu(null);
            return;
          }
          if (exportOpen || shortcutsOpen) {
            e.preventDefault();
            setExportOpen(false);
            setShortcutsOpen(false);
            return;
          }
          if (externalModalOpen) {
            return;
          }
          if (editingId !== null || editingSessionRef.current !== null) {
            e.preventDefault();
            handleCommitEdit('cancel');
            clearEditingState();
            return;
          }
          if (findOpen) {
            e.preventDefault();
            setFindOpen(false);
            setFindQuery('');
            return;
          }
          if (detailsOpen) {
            e.preventDefault();
            detailsDrawerRef.current?.flushPendingNote();
            setDetailsOpen(false);
            return;
          }
          if (focusNodeId) {
            e.preventDefault();
            applyFocusNodeId(null);
            return;
          }
          return;
        }

        if (anyModalOpen || isInputFocused || editingId !== null || showVersionGuard) {
          return;
        }

        if (!activeMap || !layoutResult) return;

        const rootBoundary = effectiveRoot?.id ?? activeMap.root.id;
        const leafId = getInstanceLeafNodeId(selectedId);

        // Copy / Cut / Paste / Paste as Linked
        if (mod && !e.altKey && !e.shiftKey && lowerKey === 'c') {
          const selText = window.getSelection?.()?.toString() ?? '';
          if (!selText) {
            e.preventDefault();
            lastClipboardActionRef.current = { type: 'copy', at: Date.now() };
            handleCopyNode(selectedId);
          }
          return;
        }

        if (!isReadOnlyRef.current && mod && !e.altKey && !e.shiftKey && lowerKey === 'x') {
          const selText = window.getSelection?.()?.toString() ?? '';
          if (!selText) {
            e.preventDefault();
            lastClipboardActionRef.current = { type: 'cut', at: Date.now() };
            handleCutNode(selectedId);
          }
          return;
        }

        if (!isReadOnlyRef.current && mod && e.shiftKey && !e.altKey && lowerKey === 'v') {
          e.preventDefault();
          handlePasteLinked(selectedId);
          return;
        }

        if (!isReadOnlyRef.current && mod && !e.shiftKey && !e.altKey && lowerKey === 'v') {
          const pressedAt = Date.now();
          if (pasteFallbackTimer !== null) window.clearTimeout(pasteFallbackTimer);
          pasteFallbackTimer = window.setTimeout(() => {
            pasteFallbackTimer = null;
            if (
              lastClipboardActionRef.current.type === 'paste' &&
              lastClipboardActionRef.current.at >= pressedAt
            ) {
              return;
            }
            lastClipboardActionRef.current = { type: 'paste', at: Date.now() };
            void handlePasteNormal(selectedIdRef.current);
          }, 45);
          return;
        }

        // Zoom shortcuts
        if (mod && e.key === '0') {
          e.preventDefault();
          fitToScreen();
          return;
        }
        if (mod && e.key === '1') {
          e.preventDefault();
          setCamera((prev) => ({ ...prev, zoom: 1 }));
          return;
        }
        if (mod && (e.key === '=' || e.key === '+')) {
          e.preventDefault();
          setCamera((prev) => ({ ...prev, zoom: Math.min(2.6, prev.zoom * 1.15) }));
          return;
        }
        if (mod && e.key === '-') {
          e.preventDefault();
          setCamera((prev) => ({ ...prev, zoom: Math.max(0.25, prev.zoom / 1.15) }));
          return;
        }

        // Undo / Redo
        if (!isReadOnlyRef.current && mod && lowerKey === 'z') {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (!isReadOnlyRef.current && mod && lowerKey === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }

        // Focus selected branch
        if (mod && e.key === '.') {
          e.preventDefault();
          toggleFocusOnSelection();
          return;
        }

        // Duplicate branch
        if (!isReadOnlyRef.current && mod && lowerKey === 'd') {
          e.preventDefault();
          handleDuplicateNode(selectedId);
          return;
        }

        // Keyboard shortcuts cheat sheet
        if (e.key === '?') {
          e.preventDefault();
          setShortcutsOpen(true);
          return;
        }

        // Navigation & collapse work in read-only too
        if (e.key === ' ') {
          e.preventDefault();
          handleToggleCollapse(selectedId);
          return;
        }

        if (e.key === 'Home') {
          e.preventDefault();
          applySelectedId(rootBoundary);
          fitToScreen();
          return;
        }

        if (
          !mod &&
          !e.altKey &&
          (e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight')
        ) {
          e.preventDefault();
          const nextId = findSpatialNeighbor(
            layoutResult,
            selectedId,
            e.key,
            activeMap.settings.layout,
          );
          if (nextId) applySelectedId(nextId);
          return;
        }

        if (isReadOnlyRef.current) return;

        // Core Keyboard-First Creation & Restructuring
        if (e.key === 'Tab') {
          e.preventDefault();
          handleAddChild(selectedId);
          return;
        }

        if (e.key === 'Enter' && !mod && !e.altKey) {
          e.preventDefault();
          handleAddSibling(selectedId, e.shiftKey ? 'before' : 'after');
          return;
        }

        if (e.key === 'F2') {
          e.preventDefault();
          handleStartEdit(selectedId);
          return;
        }

        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          handleDeleteNode(selectedId);
          return;
        }

        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          if (selectedId === rootBoundary || leafId === rootBoundary) return;
          const delta: -1 | 1 = e.key === 'ArrowUp' ? -1 : 1;
          commitMapMutation((doc) => {
            const nextRoot = reorderSibling(doc.root, leafId, delta, doc.settings.layout);
            if (nextRoot === doc.root) return doc;
            return { ...doc, root: nextRoot };
          });
          return;
        }

        if (e.altKey && e.key === 'ArrowRight') {
          e.preventDefault();
          if (selectedId === rootBoundary || leafId === rootBoundary) return;
          const mirrored = isMirroredInstanceId(selectedId);
          const prefix = mirrored ? getInstanceParentPrefix(selectedId) : '';
          const changed = commitMapMutation((doc) => {
            const nextRoot = indentNode(doc.root, leafId, doc.settings.layout);
            if (nextRoot === doc.root) return doc;
            return { ...doc, root: nextRoot };
          });
          if (changed && mirrored) {
            const nextDoc = historyRef.current?.present;
            const newParent = nextDoc ? findParent(nextDoc.root, leafId)?.parent : null;
            if (newParent) {
              applySelectedId(`${prefix}${LINK_INSTANCE_SEP}${newParent.id}${LINK_INSTANCE_SEP}${leafId}`);
            }
          }
          return;
        }

        if (e.altKey && e.key === 'ArrowLeft') {
          e.preventDefault();
          if (selectedId === rootBoundary || leafId === rootBoundary) return;
          if (focusNodeId && effectiveRoot) {
            const parentInfo = findParent(effectiveRoot, leafId);
            if (!parentInfo || parentInfo.parent.id === rootBoundary) return;
          }
          const mirrored = isMirroredInstanceId(selectedId);
          const prefix = mirrored ? getInstanceParentPrefix(selectedId) : '';
          const changed = commitMapMutation((doc) => {
            const nextRoot = outdentNode(doc.root, leafId);
            if (nextRoot === doc.root) return doc;
            return { ...doc, root: nextRoot };
          });
          if (changed && mirrored) {
            if (isMirroredInstanceId(prefix)) {
              applySelectedId(composeChildInstanceId(getInstanceParentPrefix(prefix), leafId, true));
            } else {
              applySelectedId(leafId);
            }
          }
          return;
        }

        // Typing any printable character while a node is selected immediately edits it
        if (!mod && !e.altKey && e.key.length === 1) {
          e.preventDefault();
          handleStartEdit(selectedId, e.key);
        }
      };

      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        if (pasteFallbackTimer !== null) window.clearTimeout(pasteFallbackTimer);
      };
    }, [
      activeMap,
      layoutResult,
      selectedId,
      editingId,
      focusNodeId,
      effectiveRoot,
      findOpen,
      exportOpen,
      shortcutsOpen,
      externalModalOpen,
      contextMenu,
      detailsOpen,
      showVersionGuard,
      isObsidian,
      desktopTopBar,
      isEventForThisEditor,
      handleManualSave,
      handleOpenExport,
      handleOpenFind,
      handleToggleDetails,
      handleToggleInspector,
      handleCommitEdit,
      clearEditingState,
      applyFocusNodeId,
      applySelectedId,
      fitToScreen,
      handleUndo,
      handleRedo,
      handleDuplicateNode,
      handleAddChild,
      handleAddSibling,
      handleStartEdit,
      handleToggleCollapse,
      handleDeleteNode,
      handleCopyNode,
      handleCutNode,
      handlePasteNormal,
      handlePasteLinked,
      toggleFocusOnSelection,
      commitMapMutation,
    ]);

    const selectedPositioned = layoutResult?.nodeMap.get(selectedId) ?? null;
    const selectedNode = useMemo(() => {
      if (!activeMap) return null;
      return resolveCanonicalNode(activeMap.root, selectedId) ?? activeMap.root;
    }, [activeMap, selectedId]);
    const selectedHasDetails = useMemo(
      () => getNodeDetailsSummary(selectedNode).hasAny,
      [selectedNode],
    );

    const contextMenuPasteState = useMemo(() => {
      const copiedLabel = clipboard ? formatShortLabel(clipboard.node.text, 22) : undefined;
      const canPaste =
        Boolean(clipboard) ||
        (typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.readText));

      if (!contextMenu || contextMenu.kind !== 'node' || !activeMap) {
        return { canPaste, canPasteLinked: false, pasteLinkedHint: undefined, copiedLabel };
      }
      if (!clipboard) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Copy a node first to paste a linked copy',
          copiedLabel,
        };
      }
      if (clipboard.sourceMapId !== activeMap.id) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Linked copies must reference a node in the same map',
          copiedLabel,
        };
      }
      if (clipboard.mode === 'cut' && !findNode(activeMap.root, clipboard.sourceNodeId)) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Paste the cut node first before creating a linked copy',
          copiedLabel,
        };
      }
      if (!findNode(activeMap.root, clipboard.sourceNodeId)) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Original node no longer exists in this map',
          copiedLabel,
        };
      }
      if (clipboard.sourceNodeId === activeMap.root.id) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Cannot link the central root node',
          copiedLabel,
        };
      }
      if (wouldCreateLinkCycle(activeMap.root, clipboard.sourceNodeId, contextMenu.instanceId)) {
        return {
          canPaste,
          canPasteLinked: false,
          pasteLinkedHint: 'Cannot create a circular link',
          copiedLabel,
        };
      }
      return { canPaste, canPasteLinked: true, pasteLinkedHint: undefined, copiedLabel };
    }, [activeMap, clipboard, contextMenu]);

    const handleZoomBy = (factor: number) => {
      const cx = viewportSize.width / 2;
      const cy = viewportSize.height / 2;
      setCamera((prev) => {
        const nextZoom = Math.min(2.6, Math.max(0.25, prev.zoom * factor));
        const ratio = nextZoom / prev.zoom;
        return {
          zoom: nextZoom,
          x: cx - (cx - prev.x) * ratio,
          y: cy - (cy - prev.y) * ratio,
        };
      });
    };

    return (
      <div
        ref={rootRef}
        className={`yourmind-root ${isObsidian ? 'yourmind-obsidian' : 'yourmind-desktop'}`}
        data-theme={isDark ? 'dark' : 'light'}
        tabIndex={-1}
        onMouseDown={(e) => {
          // Ensure clicking the canvas focuses the container cleanly in Obsidian split panes
          const target = e.target as HTMLElement | null;
          if (
            isObsidian &&
            target &&
            target.tagName !== 'INPUT' &&
            target.tagName !== 'TEXTAREA' &&
            !target.isContentEditable
          ) {
            rootRef.current?.focus({ preventScroll: true });
          }
        }}
      >
        <div className="app-shell">
          {/* Top Floating Chrome Bar (shared across Desktop and Obsidian!) */}
          <TopBar
            mode={mode}
            readOnly={isReadOnly}
            vaultName={desktopTopBar?.vaultName ?? null}
            mapTitle={activeMap?.title ?? null}
            mapPath={mapPath}
            saveStatus={saveStatus}
            canUndo={(history?.past.length ?? 0) > 0}
            canRedo={(history?.future.length ?? 0) > 0}
            layout={activeMap?.settings.layout ?? 'mindmap'}
            colorMode={desktopTopBar?.colorMode ?? (isDark ? 'dark' : 'light')}
            sidebarOpen={effectiveSidebarOpen}
            sidebarTab={isObsidian ? 'outline' : (desktopTopBar?.sidebarTab ?? 'vault')}
            inspectorOpen={inspectorOpen}
            detailsOpen={detailsOpen}
            selectedHasDetails={selectedHasDetails}
            hasOpenMap={Boolean(activeMap) && !showVersionGuard}
            updateStatus={desktopTopBar?.updateStatus ?? null}
            obsidianNeedsAttention={desktopTopBar?.obsidianNeedsAttention}
            obsidianTitle={desktopTopBar?.obsidianTitle}
            onToggleSidebar={desktopTopBar?.onToggleSidebar}
            onToggleOutline={() => {
              if (isObsidian) {
                setObsidianOutlineOpen((v) => !v);
              } else {
                desktopTopBar?.onToggleOutline();
              }
            }}
            onRenameMapTitle={desktopTopBar?.onRenameMapTitle}
            onRetrySave={() => void handleManualSave()}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onChangeLayout={(layout: LayoutType) => handleUpdateSettings({ layout })}
            onOpenFind={handleOpenFind}
            onOpenCommandPalette={desktopTopBar?.onOpenCommandPalette}
            onCycleColorMode={desktopTopBar?.onCycleColorMode}
            onOpenExport={handleOpenExport}
            onOpenShortcuts={handleOpenShortcuts}
            onOpenUpdates={desktopTopBar?.onOpenUpdates}
            onOpenObsidian={desktopTopBar?.onOpenObsidian}
            onOpenVaultModal={desktopTopBar?.onOpenVaultModal}
            onToggleDetails={handleToggleDetails}
            onToggleInspector={handleToggleInspector}
          />

          {/* Obsidian Mode Floating Outline Drawer */}
          {isObsidian && obsidianOutlineOpen && activeMap && !showVersionGuard && (
            <aside
              className="obsidian-outline-sidebar floating-chrome"
              aria-label="Mind map outline"
            >
              <div className="obsidian-outline-header">
                <span>Outline</span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ height: 24, padding: '0 6px' }}
                  onClick={() => setObsidianOutlineOpen(false)}
                  title="Close outline"
                >
                  <X size={13} />
                </button>
              </div>
              <OutlinePanel
                activeMap={activeMap}
                isDark={isDark}
                selectedNodeId={selectedId}
                onSelectNode={(id) => {
                  commitActiveEditSync();
                  selectAndRevealNode(id);
                }}
                onDoubleClickNode={(id) => {
                  commitActiveEditSync();
                  selectAndRevealNode(id);
                  handleStartEdit(id);
                }}
                onToggleNodeCollapse={handleToggleCollapse}
                onNodeContextMenu={handleOpenOutlineNodeContextMenu}
                onOpenNodeDetails={handleOpenNodeDetails}
              />
            </aside>
          )}

          {/* Desktop-injected children (VaultSidebar, VaultModal, CommandPalette, UpdateModal, ObsidianModal) */}
          {children}

          {/* Main Canvas, Version Guard, or Empty State */}
          {activeMap && layoutResult ? (
            showVersionGuard && compatibility ? (
              <VersionGuardOverlay
                mode={mode}
                mapTitle={activeMap.title}
                compatibility={compatibility}
                onOpenUpdates={host.onOpenUpdates}
                onPreviewReadOnly={
                  compatibility.status === 'newer-app-version' &&
                  compatibility.fileSchemaVersion <= compatibility.supportedSchemaVersion
                    ? () => setReadOnlyPreviewKey(docKey)
                    : undefined
                }
              />
            ) : (
              <ErrorBoundary
                resetKey={docKey}
                title="Unable to render mind map"
                description="This mind map triggered a rendering error. Your files on disk have not been affected."
                resetLabel={onCloseProblematicMap ? 'Close problematic map' : 'Reload view'}
                onReset={onCloseProblematicMap}
              >
                {readOnlyPreviewActive && compatibility && (
                  <div className="readonly-pill">
                    <span className="readonly-pill-badge">
                      <Eye size={12} />
                      Read-only preview
                    </span>
                    <span>
                      Saved with YourMind v{compatibility.fileAppVersion} — update to edit
                    </span>
                    {mode === 'desktop' && host.onOpenUpdates && (
                      <button
                        type="button"
                        className="btn-primary"
                        style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
                        onClick={host.onOpenUpdates}
                      >
                        Update
                      </button>
                    )}
                  </div>
                )}

                <Canvas
                  map={activeMap}
                  layoutResult={layoutResult}
                  isDark={isDark}
                  camera={camera}
                  onCameraChange={setCamera}
                  selectedId={selectedId}
                  editingId={editingId}
                  editingDraft={editingDraft}
                  editingSelectAll={editingSelectAll}
                  isNewEditingNode={isNewEditingNode}
                  focusNodeId={focusNodeId}
                  findOpen={findOpen}
                  findQuery={findQuery}
                  findMatches={findMatches}
                  findIndex={clampedFindIndex}
                  onSelectNode={applySelectedId}
                  onStartEdit={handleStartEdit}
                  onEditingDraftChange={handleEditingDraftChange}
                  onCommitEdit={handleCommitEdit}
                  onToggleCollapse={handleToggleCollapse}
                  onReparentNode={handleReparentNode}
                  onFocusNode={applyFocusNodeId}
                  onFindQueryChange={handleFindQueryChange}
                  onFindStep={(delta) => jumpToMatch(clampedFindIndex + delta)}
                  onCloseFind={() => {
                    setFindOpen(false);
                    setFindQuery('');
                    setFindIndex(0);
                  }}
                  onNodeContextMenu={handleOpenNodeContextMenu}
                  onCanvasContextMenu={handleOpenCanvasContextMenu}
                  onJumpToLinkedPeer={handleJumpToLinkedPeer}
                  onOpenNodeDetails={handleOpenNodeDetails}
                  viewportRef={viewportRef}
                />

                <Minimap
                  layoutResult={layoutResult}
                  camera={camera}
                  viewportWidth={viewportSize.width}
                  viewportHeight={viewportSize.height}
                  sidebarOpen={effectiveSidebarOpen}
                  onPanToWorld={(wx, wy) => {
                    setCamera((prev) => ({
                      ...prev,
                      x: viewportSize.width / 2 - wx * prev.zoom,
                      y: viewportSize.height / 2 - wy * prev.zoom,
                    }));
                  }}
                />

                <BottomBar
                  zoom={camera.zoom}
                  readOnly={isReadOnly}
                  canAddSibling={!isReadOnly && selectedId !== (effectiveRoot?.id ?? activeMap.root.id)}
                  sidebarOpen={effectiveSidebarOpen}
                  inspectorOpen={inspectorOpen}
                  detailsOpen={detailsOpen}
                  onAddChild={() => handleAddChild()}
                  onAddSibling={() => handleAddSibling(undefined, 'after')}
                  onZoomIn={() => handleZoomBy(1.18)}
                  onZoomOut={() => handleZoomBy(1 / 1.18)}
                  onResetZoom={() => setCamera((prev) => ({ ...prev, zoom: 1 }))}
                  onFitToScreen={() => fitToScreen()}
                />

                {detailsOpen && selectedNode && (
                  <NodeDetailsDrawer
                    ref={detailsDrawerRef}
                    vaultId={vaultId}
                    node={selectedNode}
                    positioned={selectedPositioned}
                    focusRequest={detailsFocusRequest}
                    isDesktopRuntime={host.isDesktopRuntime}
                    readOnly={isReadOnly}
                    onUpdateNode={handleUpdateNode}
                    onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
                    onPickAttachments={handlePickAttachments}
                    onAttachFileBytes={handleAttachFileBytes}
                    onReadAttachmentPreview={handleReadAttachmentPreview}
                    onOpenAttachment={(relPath) => void handleOpenAttachment(relPath)}
                    onRevealAttachment={(relPath) => void handleRevealAttachment(relPath)}
                    onSwitchToInspector={handleToggleInspector}
                    onClose={() => setDetailsOpen(false)}
                    onNotify={showToast}
                  />
                )}

                {inspectorOpen && !isReadOnly && (
                  <Inspector
                    map={activeMap}
                    mapPath={mapPath || `${activeMap.title}.ymind`}
                    selectedNode={selectedNode}
                    selectedPositioned={selectedPositioned}
                    selectedDepth={selectedPositioned?.depth ?? 0}
                    isDark={isDark}
                    focusNodeId={focusNodeId}
                    rootBoundaryId={effectiveRoot?.id ?? activeMap.root.id}
                    onUpdateNode={(patch) => handleUpdateNode(selectedIdRef.current, patch)}
                    onUpdateSettings={handleUpdateSettings}
                    onFocusNode={applyFocusNodeId}
                    onToggleCollapse={handleToggleCollapse}
                    onDuplicateNode={handleDuplicateNode}
                    onDeleteNode={(id) => void handleDeleteNode(id)}
                    onJumpToLinkedPeer={handleJumpToLinkedPeer}
                    onUnlinkNode={handleUnlinkNode}
                    onOpenDetails={() => handleOpenNodeDetails(selectedIdRef.current)}
                    onClose={() => setInspectorOpen(false)}
                  />
                )}

                {contextMenu && !isReadOnly && (
                  <ContextMenu
                    menu={contextMenu}
                    containerWidth={viewportSize.width}
                    containerHeight={viewportSize.height}
                    canPaste={contextMenuPasteState.canPaste}
                    canPasteLinked={contextMenuPasteState.canPasteLinked}
                    pasteLinkedHint={contextMenuPasteState.pasteLinkedHint}
                    copiedLabel={contextMenuPasteState.copiedLabel}
                    onClose={() => setContextMenu(null)}
                    onNewChild={(id) => handleAddChild(id)}
                    onNewSibling={(id) => handleAddSibling(id, 'after')}
                    onRename={(id) => handleStartEdit(id)}
                    onOpenDetails={(id) => handleOpenNodeDetails(id)}
                    onCopy={(id) => {
                      handleCopyNode(id);
                    }}
                    onCut={(id) => {
                      handleCutNode(id);
                    }}
                    onPaste={(id) => {
                      void handlePasteNormal(id);
                    }}
                    onPasteLinked={(id) => handlePasteLinked(id)}
                    onDuplicate={(id) => handleDuplicateNode(id)}
                    onToggleCollapse={(id) => handleToggleCollapse(id)}
                    onFocusBranch={(id) => {
                      const doc = historyRef.current?.present;
                      if (!doc) return;
                      const canonicalId = resolveCanonicalNodeId(doc.root, id);
                      if (focusNodeIdRef.current === canonicalId || canonicalId === doc.root.id) {
                        applyFocusNodeId(null);
                      } else {
                        applyFocusNodeId(canonicalId);
                      }
                    }}
                    onJumpToLinkedPeer={handleJumpToLinkedPeer}
                    onUnlinkNode={handleUnlinkNode}
                    onDelete={(id) => {
                      handleDeleteNode(id);
                    }}
                    onFitToScreen={() => fitToScreen()}
                    onResetZoom={() => setCamera((prev) => ({ ...prev, zoom: 1 }))}
                    onExpandAll={handleExpandAll}
                    onCollapseAll={handleCollapseAll}
                    onOpenPalette={desktopTopBar?.onOpenCommandPalette}
                  />
                )}
              </ErrorBoundary>
            )
          ) : (
            emptyState ?? null
          )}

          {exportOpen && activeMap && (
            <ExportModal
              map={activeMap}
              isDark={isDark}
              onClose={() => setExportOpen(false)}
              onExported={showToast}
            />
          )}

          {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

          {!onNotify && localToast && <div className="toast">{localToast}</div>}
        </div>
      </div>
    );
  },
);
