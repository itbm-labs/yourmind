import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { isTextInput } from '../state/dom';
import { formatShortLabel, resolveEffectiveRootNode } from '../state/mapHelpers';
import {
  cloneNode,
  findNode,
  getInstanceLeafNodeId,
  nodeToMarkdownText,
  parseClipboardTextToNodes,
  pasteLinkedNodeAsChild,
  pasteNodesAsChildren,
  pasteSubtreeAsChild,
  resolveCanonicalNodeId,
  restoreRelationships,
  snapshotLinkedSources,
  snapshotSubtreeForCopy,
  wouldCreateLinkCycle,
} from '../state/treeOps';
import type { NodeClipboard } from '../types/mindmap';
import type { Toasts } from './useToast';
import type { MapSession } from './useMapSession';
import type { Panels } from './usePanels';
import type { SavePipeline } from './useSavePipeline';
import type { InlineEditing } from './useInlineEditing';
import type { NodeActions } from './useNodeActions';

type ClipboardAction = 'copy' | 'cut' | 'paste';

function hasSelectedText(): boolean {
  return Boolean(window.getSelection()?.toString());
}

function writePlainTextToClipboard(text: string): void {
  void navigator.clipboard?.writeText?.(text).catch(() => {
    // Restricted webviews can deny clipboard access. The in-app copy still works.
  });
}

async function readPlainTextFromClipboard(): Promise<string> {
  try {
    return (await navigator.clipboard?.readText?.()) ?? '';
  } catch {
    return '';
  }
}

/** Copy, cut, paste, and paste as linked, from menus, shortcuts, and system clipboard events. */
export function useNodeClipboard({
  toasts,
  session,
  panels,
  saves,
  editing,
  nodes,
  ownsEvent,
}: {
  toasts: Toasts;
  session: MapSession;
  panels: Panels;
  saves: SavePipeline;
  editing: InlineEditing;
  nodes: NodeActions;
  ownsEvent: (e: Event) => boolean;
}) {
  const { showToast } = toasts;
  const {
    historyRef,
    isReadOnlyRef,
    selectedIdRef,
    focusNodeIdRef,
    editingSessionRef,
    editingRelSessionRef,
    applySelectedId,
    activeMap,
  } = session;
  const { contextMenu, anyModalOpen } = panels;
  const { commitDocument } = saves;
  const { commitActiveEditSync } = editing;
  const { handleDeleteNode } = nodes;

  const [clipboard, setClipboard] = useState<NodeClipboard | null>(null);

  const clipboardRef = useRef<NodeClipboard | null>(null);
  const lastCopiedPlainTextRef = useRef<string>('');
  const lastActionRef = useRef<{ type: ClipboardAction; at: number }>({ type: 'copy', at: 0 });
  const pasteFallbackTimerRef = useRef<number | null>(null);

  const applyClipboard = useCallback((next: NodeClipboard | null) => {
    clipboardRef.current = next;
    setClipboard(next);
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
        linkedSources: snapshotLinkedSources(doc.root, snapshot),
      });

      const mdText = nodeToMarkdownText(snapshot, doc.root);
      lastCopiedPlainTextRef.current = mdText;
      if (!opts?.skipSystemWrite) {
        writePlainTextToClipboard(mdText);
      }
      showToast(`Copied “${formatShortLabel(snapshot.text)}”`);
      return mdText;
    },
    [applyClipboard, commitActiveEditSync, historyRef, selectedIdRef, showToast],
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

      // Cutting a linked copy moves the link itself, and not the content that it shows.
      const target = findNode(doc.root, leafId);
      const snapshot = target?.linkTo
        ? cloneNode(target)
        : snapshotSubtreeForCopy(doc.root, instId);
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
        linkedSources: snapshotLinkedSources(doc.root, snapshot),
        relationships: doc.relationships?.filter(
          (rel) => findNode(snapshot, rel.fromId) ?? findNode(snapshot, rel.toId),
        ),
      });

      lastCopiedPlainTextRef.current = mdText;
      if (!opts?.skipSystemWrite) {
        writePlainTextToClipboard(mdText);
      }
      showToast(`Cut “${formatShortLabel(snapshot.text)}”`);
      return mdText;
    },
    [
      applyClipboard,
      commitActiveEditSync,
      focusNodeIdRef,
      handleDeleteNode,
      historyRef,
      isReadOnlyRef,
      selectedIdRef,
      showToast,
    ],
  );

  const handlePasteNormal = useCallback(
    async (targetInstanceId?: string, externalText?: string) => {
      if (isReadOnlyRef.current) return;
      commitActiveEditSync();
      if (!historyRef.current) return;
      const parentInstId = targetInstanceId ?? selectedIdRef.current;

      // Windows returns clipboard text with CRLF line endings, whatever was written.
      const sysText = (externalText ?? (await readPlainTextFromClipboard())).replace(/\r\n/g, '\n');

      // Another map can open while the clipboard is read.
      const prevHist = historyRef.current;
      if (!prevHist || isReadOnlyRef.current) return;
      const doc = prevHist.present;
      const clip = clipboardRef.current;

      if (clip && (!sysText || sysText === lastCopiedPlainTextRef.current)) {
        const preserveIds =
          clip.mode === 'cut' && !clip.cutConsumed && clip.sourceMapId === doc.id;
        const res = pasteSubtreeAsChild(doc.root, parentInstId, clip.node, {
          preserveIds,
          linkedSources: clip.linkedSources,
        });
        if (!res.added) return;

        const relationships = restoreRelationships(
          doc.relationships,
          clip.relationships ?? [],
          res.root,
          res.idMap,
        );
        commitDocument(prevHist, { ...doc, root: res.root, relationships });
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

        commitDocument(prevHist, { ...doc, root: res.root });
        if (res.firstInstanceId) applySelectedId(res.firstInstanceId);
        showToast(
          res.addedCount === 1 ? 'Pasted from clipboard' : `Pasted ${res.addedCount} nodes`,
        );
      }
    },
    [
      applyClipboard,
      applySelectedId,
      commitActiveEditSync,
      commitDocument,
      historyRef,
      isReadOnlyRef,
      selectedIdRef,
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

      commitDocument(prevHist, { ...doc, root: res.root });
      applySelectedId(res.newInstanceId);
      showToast(`Linked “${formatShortLabel(clip.node.text)}” (live-synced)`);
    },
    [
      applySelectedId,
      commitActiveEditSync,
      commitDocument,
      historyRef,
      isReadOnlyRef,
      selectedIdRef,
      showToast,
    ],
  );

  const markAction = (type: ClipboardAction) => {
    lastActionRef.current = { type, at: Date.now() };
  };

  /**
   * Claims a system clipboard event for the canvas. Returns false when text is being edited or
   * selected, or when `handleClipboardShortcut` has already dealt with the same key press.
   */
  const claimEvent = (e: ClipboardEvent, type: ClipboardAction): boolean => {
    if (!ownsEvent(e)) return false;
    const isEditing = editingSessionRef.current !== null || editingRelSessionRef.current !== null;
    if (anyModalOpen || isEditing || !historyRef.current) return false;
    if (isTextInput(e.target) || hasSelectedText()) return false;
    const last = lastActionRef.current;
    if (last.type === type && Date.now() - last.at < 100) return false;
    e.preventDefault();
    markAction(type);
    return true;
  };

  const onCopy = useEffectEvent((e: ClipboardEvent) => {
    if (!claimEvent(e, 'copy')) return;
    const text = handleCopyNode(undefined, { skipSystemWrite: true });
    if (text) e.clipboardData?.setData('text/plain', text);
  });
  const onCut = useEffectEvent((e: ClipboardEvent) => {
    if (!claimEvent(e, 'cut')) return;
    const text = handleCutNode(undefined, { skipSystemWrite: true });
    if (text) e.clipboardData?.setData('text/plain', text);
  });
  const onPaste = useEffectEvent((e: ClipboardEvent) => {
    if (!claimEvent(e, 'paste')) return;
    void handlePasteNormal(undefined, e.clipboardData?.getData('text/plain') ?? '');
  });

  // The macOS Edit menu sends these events without a key press.
  useEffect(() => {
    const copy = (e: ClipboardEvent) => onCopy(e);
    const cut = (e: ClipboardEvent) => onCut(e);
    const paste = (e: ClipboardEvent) => onPaste(e);
    document.addEventListener('copy', copy);
    document.addEventListener('cut', cut);
    document.addEventListener('paste', paste);
    return () => {
      document.removeEventListener('copy', copy);
      document.removeEventListener('cut', cut);
      document.removeEventListener('paste', paste);
      if (pasteFallbackTimerRef.current !== null) {
        window.clearTimeout(pasteFallbackTimerRef.current);
      }
    };
  }, []);

  /** Handles Ctrl/Cmd with C, X, or V. Returns false if the key is not a clipboard shortcut. */
  const handleClipboardShortcut = (e: KeyboardEvent): boolean => {
    if (e.altKey) return false;
    const key = e.key.toLowerCase();

    if (key === 'v' && e.shiftKey) {
      e.preventDefault();
      handlePasteLinked();
      return true;
    }
    if (e.shiftKey) return false;

    if (key === 'c' || key === 'x') {
      if (hasSelectedText()) return true;
      e.preventDefault();
      markAction(key === 'c' ? 'copy' : 'cut');
      if (key === 'c') handleCopyNode();
      else handleCutNode();
      return true;
    }

    if (key === 'v') {
      // The browser's own `paste` event carries the text without a permission prompt. Some
      // webviews do not send it outside a text field, so paste directly if it does not arrive.
      const pressedAt = Date.now();
      if (pasteFallbackTimerRef.current !== null) {
        window.clearTimeout(pasteFallbackTimerRef.current);
      }
      pasteFallbackTimerRef.current = window.setTimeout(() => {
        pasteFallbackTimerRef.current = null;
        const last = lastActionRef.current;
        if (last.type === 'paste' && last.at >= pressedAt) return;
        markAction('paste');
        void handlePasteNormal();
      }, 45);
      return true;
    }
    return false;
  };

  const contextMenuPasteState = useMemo(() => {
    const pasteLinkedBlocker = (): string | undefined => {
      if (!activeMap || contextMenu?.kind !== 'node') return undefined;
      if (!clipboard) return 'Copy a node first to paste a linked copy';
      const { mode, sourceMapId, sourceNodeId } = clipboard;
      if (sourceMapId !== activeMap.id) {
        return 'Linked copies must reference a node in the same map';
      }
      if (!findNode(activeMap.root, sourceNodeId)) {
        return mode === 'cut'
          ? 'Paste the cut node first before creating a linked copy'
          : 'Original node no longer exists in this map';
      }
      if (sourceNodeId === activeMap.root.id) return 'Cannot link the central root node';
      if (wouldCreateLinkCycle(activeMap.root, sourceNodeId, contextMenu.instanceId)) {
        return 'Cannot create a circular link';
      }
      return undefined;
    };

    const pasteLinkedHint = pasteLinkedBlocker();
    return {
      canPaste: Boolean(clipboard) || Boolean(navigator.clipboard?.readText),
      canPasteLinked: pasteLinkedHint === undefined,
      pasteLinkedHint,
      copiedLabel: clipboard ? formatShortLabel(clipboard.node.text, 22) : undefined,
    };
  }, [activeMap, clipboard, contextMenu]);

  return {
    handleCopyNode,
    handleCutNode,
    handlePasteNormal,
    handlePasteLinked,
    contextMenuPasteState,
    handleClipboardShortcut,
  };
}

export type NodeClipboardActions = ReturnType<typeof useNodeClipboard>;
