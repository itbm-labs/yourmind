import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  Bold,
  Check,
  CheckSquare,
  Code,
  Copy,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  Globe,
  Heading2,
  Italic,
  Link2,
  List,
  Loader2,
  Mail,
  Music,
  Paperclip,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AttachmentPreview,
  MindNode,
  NodeAttachment,
  NodeDetailSection,
  NodeLink,
} from '../types/mindmap';
import type { PositionedNode } from '../state/layoutEngine';
import { isSafeExternalUrl } from '../state/exportImport';
import { generateDetailId, toggleMarkdownTaskLine } from '../state/treeOps';
import { MarkdownView } from './MarkdownView';

export interface NodeDetailsDrawerHandle {
  flushPendingNote: () => void;
}

interface NodeDetailsDrawerProps {
  vaultId: string;
  node: MindNode;
  positioned: PositionedNode | null;
  focusRequest: { section: NodeDetailSection; seq: number } | null;
  isDesktopRuntime: boolean;
  readOnly?: boolean;
  onUpdateNode: (canonicalNodeId: string, patch: Partial<MindNode>) => void;
  onOpenExternalUrl: (url: string) => void;
  onPickAttachments: () => Promise<NodeAttachment[]>;
  onAttachFileBytes: (fileName: string, dataBase64: string) => Promise<NodeAttachment | null>;
  onReadAttachmentPreview: (relPath: string) => Promise<AttachmentPreview>;
  onOpenAttachment: (relPath: string) => void;
  onRevealAttachment: (relPath: string) => void;
  onSwitchToInspector: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const MAX_DROP_BYTES = 25 * 1024 * 1024;
const previewCache = new Map<string, AttachmentPreview>();

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function normaliseUserLinkInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return trimmed;
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return `mailto:${trimmed}`;
  }
  return `https://${trimmed}`;
}

function formatLinkDisplayHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'mailto:') return u.pathname || rawUrl;
    const host = u.hostname.replace(/^www\./i, '');
    const pathPart = u.pathname && u.pathname !== '/' ? u.pathname : '';
    const combined = `${host}${pathPart}`;
    return combined.length > 48 ? `${combined.slice(0, 47)}…` : combined;
  } catch {
    return rawUrl;
  }
}

function isImageAttachment(att: NodeAttachment): boolean {
  if (att.mimeType?.toLowerCase().startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(att.name || att.path);
}

function renderFileTypeIcon(att: NodeAttachment): React.ReactNode {
  const mime = (att.mimeType || '').toLowerCase();
  const name = (att.name || att.path).toLowerCase();
  if (isImageAttachment(att)) return <FileImage size={16} />;
  if (mime.includes('pdf') || name.endsWith('.pdf')) return <FileText size={16} />;
  if (
    mime.includes('spreadsheet') ||
    mime.includes('csv') ||
    /\.(csv|xlsx?|ods|numbers)$/.test(name)
  ) {
    return <FileSpreadsheet size={16} />;
  }
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    /\.(zip|tar|gz|tgz|7z|rar)$/.test(name)
  ) {
    return <FileArchive size={16} />;
  }
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi)$/.test(name)) {
    return <Film size={16} />;
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|flac|ogg)$/.test(name)) {
    return <Music size={16} />;
  }
  if (
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('xml') ||
    /\.(ts|tsx|js|jsx|go|py|rs|java|c|cpp|h|css|html|json|yaml|yml|toml|sql|md)$/.test(name)
  ) {
    return <FileCode size={16} />;
  }
  return <FileIcon size={16} />;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export const NodeDetailsDrawer = forwardRef<NodeDetailsDrawerHandle, NodeDetailsDrawerProps>(
  function NodeDetailsDrawer(
    {
      vaultId,
      node,
      positioned,
      focusRequest,
      isDesktopRuntime,
      readOnly = false,
      onUpdateNode,
      onOpenExternalUrl,
      onPickAttachments,
      onAttachFileBytes,
      onReadAttachmentPreview,
      onOpenAttachment,
      onRevealAttachment,
      onSwitchToInspector,
      onClose,
      onNotify,
    },
    ref,
  ) {
    const canonicalId = node.id;
    const savedNote = node.note ?? '';
    const links = useMemo(() => node.links ?? [], [node.links]);
    const attachments = useMemo(() => node.attachments ?? [], [node.attachments]);

    // Markdown note draft & Write/Preview mode
    const [draftNodeId, setDraftNodeId] = useState<string>(canonicalId);
    const [noteDraft, setNoteDraft] = useState<string>(savedNote);
    const [noteMode, setNoteMode] = useState<'write' | 'preview'>(
      readOnly || savedNote.trim().length > 0 ? 'preview' : 'write',
    );
    const draftRef = useRef<{ nodeId: string; text: string; dirty: boolean }>({
      nodeId: canonicalId,
      text: savedNote,
      dirty: false,
    });
    const noteDebounceRef = useRef<number | null>(null);
    const prevNodeIdRef = useRef<string>(canonicalId);
    const lastSavedNoteRef = useRef<string>(savedNote);

    // Link add/edit inline form state
    const [linkFormOpen, setLinkFormOpen] = useState(false);
    const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
    const [linkUrlInput, setLinkUrlInput] = useState('');
    const [linkTitleInput, setLinkTitleInput] = useState('');
    const [linkError, setLinkError] = useState<string | null>(null);
    const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
    const [handledFocusSeq, setHandledFocusSeq] = useState<number | null>(null);

    // Attachment upload, preview, drag-drop, and lightbox state
    const [uploadingAttachments, setUploadingAttachments] = useState(false);
    const [isDragOver, setIsDragOver] = useState(false);
    const [previews, setPreviews] = useState<Record<string, AttachmentPreview>>({});
    const [lightboxAtt, setLightboxAtt] = useState<{
      att: NodeAttachment;
      dataUrl: string;
    } | null>(null);

    // Refs for section scrolling & inputs
    const noteSectionRef = useRef<HTMLElement | null>(null);
    const linksSectionRef = useRef<HTMLElement | null>(null);
    const attachmentsSectionRef = useRef<HTMLElement | null>(null);
    const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
    const linkUrlInputRef = useRef<HTMLInputElement | null>(null);
    const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);

    // Adjust drawer sub-mode during render when a new explicit section focus request arrives.
    if (focusRequest && focusRequest.seq !== handledFocusSeq) {
      setHandledFocusSeq(focusRequest.seq);
      if (readOnly) {
        setNoteMode('preview');
      } else if (focusRequest.section === 'note') {
        const effectiveNote = draftNodeId === canonicalId ? noteDraft : savedNote;
        setNoteMode(effectiveNote.trim().length === 0 ? 'write' : 'preview');
      } else if (focusRequest.section === 'links' && links.length === 0) {
        setLinkFormOpen(true);
      }
    }

    const flushPendingNote = useCallback(() => {
      if (noteDebounceRef.current !== null) {
        window.clearTimeout(noteDebounceRef.current);
        noteDebounceRef.current = null;
      }
      const cur = draftRef.current;
      if (!cur.dirty) return;
      cur.dirty = false;
      const cleaned = cur.text.trim().length > 0 ? cur.text : '';
      onUpdateNode(cur.nodeId, { note: cleaned || undefined });
    }, [onUpdateNode]);

    useImperativeHandle(ref, () => ({ flushPendingNote }), [flushPendingNote]);

    // Sync local state when selected node switches or external undo/redo updates note.
    useEffect(() => {
      if (prevNodeIdRef.current !== canonicalId) {
        flushPendingNote();
        prevNodeIdRef.current = canonicalId;
        lastSavedNoteRef.current = savedNote;
        draftRef.current = { nodeId: canonicalId, text: savedNote, dirty: false };
        setDraftNodeId(canonicalId);
        setNoteDraft(savedNote);
        setNoteMode(savedNote.trim().length > 0 ? 'preview' : 'write');
        setLinkFormOpen(false);
        setEditingLinkId(null);
        setLinkUrlInput('');
        setLinkTitleInput('');
        setLinkError(null);
        setLightboxAtt(null);
        return;
      }

      if (savedNote !== lastSavedNoteRef.current) {
        lastSavedNoteRef.current = savedNote;
        if (!draftRef.current.dirty || draftRef.current.text === savedNote) {
          draftRef.current = { nodeId: canonicalId, text: savedNote, dirty: false };
          setDraftNodeId(canonicalId);
          setNoteDraft(savedNote);
        }
      }
    }, [canonicalId, savedNote, flushPendingNote]);

    // Flush any unsaved note draft cleanly on unmount.
    useEffect(() => {
      return () => {
        flushPendingNote();
      };
    }, [flushPendingNote]);

    // Scroll & focus DOM targets when an explicit section focus request arrives.
    useEffect(() => {
      if (!focusRequest) return;
      if (focusRequest.section === 'note') {
        noteSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (draftRef.current.text.trim().length === 0) {
          window.setTimeout(() => noteTextareaRef.current?.focus(), 60);
        }
      } else if (focusRequest.section === 'links') {
        linksSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (links.length === 0) {
          window.setTimeout(() => linkUrlInputRef.current?.focus(), 60);
        }
      } else if (focusRequest.section === 'attachments') {
        attachmentsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      // Only re-run when a new explicit request arrives
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focusRequest?.seq]);

    // Load attachment existence & image thumbnails from vault asynchronously.
    const attachmentKeyList = attachments.map((a) => a.path).join('|');
    useEffect(() => {
      if (!vaultId || attachments.length === 0) return;
      let cancelled = false;

      const missingPaths: string[] = [];
      for (const att of attachments) {
        if (!previewCache.has(`${vaultId}::${att.path}`)) {
          missingPaths.push(att.path);
        }
      }
      if (missingPaths.length === 0) return;

      (async () => {
        for (const relPath of missingPaths) {
          if (cancelled) return;
          try {
            const res = await onReadAttachmentPreview(relPath);
            if (cancelled) return;
            previewCache.set(`${vaultId}::${relPath}`, res);
            setPreviews((prev) => ({ ...prev, [relPath]: res }));
          } catch {
            // Non-fatal in non-desktop preview environments
          }
        }
      })();

      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vaultId, attachmentKeyList, onReadAttachmentPreview]);

    // Close lightbox on Escape before bubbling
    useEffect(() => {
      if (!lightboxAtt) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setLightboxAtt(null);
        }
      };
      window.addEventListener('keydown', onKey, true);
      return () => window.removeEventListener('keydown', onKey, true);
    }, [lightboxAtt]);

    const scheduleNoteCommit = useCallback(
      (nextText: string) => {
        setNoteDraft(nextText);
        draftRef.current = { nodeId: canonicalId, text: nextText, dirty: true };
        if (noteDebounceRef.current !== null) {
          window.clearTimeout(noteDebounceRef.current);
        }
        noteDebounceRef.current = window.setTimeout(() => {
          noteDebounceRef.current = null;
          flushPendingNote();
        }, 400);
      },
      [canonicalId, flushPendingNote],
    );

    const handleToggleTaskInPreview = useCallback(
      (lineIndex: number) => {
        const currentText = draftRef.current.text;
        const toggled = toggleMarkdownTaskLine(currentText, lineIndex);
        if (toggled === currentText) return;
        setNoteDraft(toggled);
        draftRef.current = { nodeId: canonicalId, text: toggled, dirty: false };
        if (noteDebounceRef.current !== null) {
          window.clearTimeout(noteDebounceRef.current);
          noteDebounceRef.current = null;
        }
        lastSavedNoteRef.current = toggled;
        onUpdateNode(canonicalId, { note: toggled || undefined });
      },
      [canonicalId, onUpdateNode],
    );

    const applyMarkdownFormat = useCallback(
      (kind: 'heading' | 'bold' | 'italic' | 'code' | 'bullet' | 'task' | 'link') => {
        const el = noteTextareaRef.current;
        const cur = draftRef.current.text;
        const start = el ? el.selectionStart : cur.length;
        const end = el ? el.selectionEnd : cur.length;
        const selected = cur.slice(start, end);

        let replacement = '';
        let cursorStart = start;
        let cursorEnd = end;

        switch (kind) {
          case 'heading': {
            const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
            const prefix = '### ';
            const next = cur.slice(0, lineStart) + prefix + cur.slice(lineStart);
            scheduleNoteCommit(next);
            window.requestAnimationFrame(() => {
              el?.focus();
              el?.setSelectionRange(start + prefix.length, end + prefix.length);
            });
            return;
          }
          case 'bold': {
            const inner = selected || 'bold text';
            replacement = `**${inner}**`;
            cursorStart = start + 2;
            cursorEnd = start + 2 + inner.length;
            break;
          }
          case 'italic': {
            const inner = selected || 'italic text';
            replacement = `*${inner}*`;
            cursorStart = start + 1;
            cursorEnd = start + 1 + inner.length;
            break;
          }
          case 'code': {
            if (selected.includes('\n')) {
              replacement = `\`\`\`\n${selected}\n\`\`\``;
              cursorStart = start + 4;
              cursorEnd = start + 4 + selected.length;
            } else {
              const inner = selected || 'code';
              replacement = `\`${inner}\``;
              cursorStart = start + 1;
              cursorEnd = start + 1 + inner.length;
            }
            break;
          }
          case 'bullet': {
            const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
            const prefix = '- ';
            const next = cur.slice(0, lineStart) + prefix + cur.slice(lineStart);
            scheduleNoteCommit(next);
            window.requestAnimationFrame(() => {
              el?.focus();
              el?.setSelectionRange(start + prefix.length, end + prefix.length);
            });
            return;
          }
          case 'task': {
            const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
            const prefix = '- [ ] ';
            const next = cur.slice(0, lineStart) + prefix + cur.slice(lineStart);
            scheduleNoteCommit(next);
            window.requestAnimationFrame(() => {
              el?.focus();
              el?.setSelectionRange(start + prefix.length, end + prefix.length);
            });
            return;
          }
          case 'link': {
            const inner = selected || 'link text';
            replacement = `[${inner}](https://)`;
            cursorStart = start + inner.length + 3;
            cursorEnd = cursorStart + 'https://'.length;
            break;
          }
        }

        const next = cur.slice(0, start) + replacement + cur.slice(end);
        scheduleNoteCommit(next);
        window.requestAnimationFrame(() => {
          el?.focus();
          el?.setSelectionRange(cursorStart, cursorEnd);
        });
      },
      [scheduleNoteCommit],
    );

    // --- Links CRUD ---

    const openAddLinkForm = () => {
      setEditingLinkId(null);
      setLinkUrlInput('');
      setLinkTitleInput('');
      setLinkError(null);
      setLinkFormOpen(true);
      window.setTimeout(() => linkUrlInputRef.current?.focus(), 20);
    };

    const openEditLinkForm = (link: NodeLink) => {
      setEditingLinkId(link.id);
      setLinkUrlInput(link.url);
      setLinkTitleInput(link.title ?? '');
      setLinkError(null);
      setLinkFormOpen(true);
      window.setTimeout(() => linkUrlInputRef.current?.focus(), 20);
    };

    const cancelLinkForm = () => {
      setLinkFormOpen(false);
      setEditingLinkId(null);
      setLinkUrlInput('');
      setLinkTitleInput('');
      setLinkError(null);
    };

    const handleSubmitLink = (e: React.FormEvent) => {
      e.preventDefault();
      const normalised = normaliseUserLinkInput(linkUrlInput);
      if (!normalised) {
        setLinkError('Please enter a URL (for example https://example.com)');
        return;
      }
      if (!isSafeExternalUrl(normalised)) {
        setLinkError('Only valid http://, https://, and mailto: links are supported');
        return;
      }
      const cleanTitle = linkTitleInput.trim();
      const nextLinks: NodeLink[] = editingLinkId
        ? links.map((l) =>
            l.id === editingLinkId
              ? { id: l.id, url: normalised, ...(cleanTitle ? { title: cleanTitle } : {}) }
              : l,
          )
        : [
            ...links,
            {
              id: generateDetailId('lnk'),
              url: normalised,
              ...(cleanTitle ? { title: cleanTitle } : {}),
            },
          ];
      onUpdateNode(canonicalId, { links: nextLinks });
      cancelLinkForm();
    };

    const handleDeleteLink = (linkId: string) => {
      const nextLinks = links.filter((l) => l.id !== linkId);
      onUpdateNode(canonicalId, { links: nextLinks.length > 0 ? nextLinks : undefined });
    };

    const handleCopyLinkUrl = (link: NodeLink) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(link.url).then(() => {
          setCopiedLinkId(link.id);
          window.setTimeout(() => setCopiedLinkId((cur) => (cur === link.id ? null : cur)), 1500);
        });
      }
    };

    // --- Attachments CRUD ---

    const appendAttachments = useCallback(
      (added: NodeAttachment[]) => {
        if (added.length === 0) return;
        const next = [...attachments, ...added];
        onUpdateNode(canonicalId, { attachments: next });
        onNotify(
          added.length === 1
            ? `Attached “${added[0].name}”`
            : `Attached ${added.length} files to node`,
        );
      },
      [attachments, canonicalId, onNotify, onUpdateNode],
    );

    const handleUploadBrowserFiles = useCallback(
      async (fileList: FileList | File[]) => {
        const files = Array.from(fileList);
        if (files.length === 0) return;
        setUploadingAttachments(true);
        const added: NodeAttachment[] = [];
        try {
          for (const file of files) {
            if (file.size > MAX_DROP_BYTES) {
              onNotify(`“${file.name}” exceeds the 25 MiB drag-and-drop limit (use Attach… instead)`);
              continue;
            }
            const b64 = await fileToBase64(file);
            const created = await onAttachFileBytes(file.name || 'attachment', b64);
            if (created) {
              added.push(created);
            }
          }
          appendAttachments(added);
        } catch (err) {
          onNotify(err instanceof Error ? err.message : 'Failed to attach file');
        } finally {
          setUploadingAttachments(false);
        }
      },
      [appendAttachments, onAttachFileBytes, onNotify],
    );

    const handleClickAttach = async () => {
      if (uploadingAttachments) return;
      if (!isDesktopRuntime) {
        fallbackFileInputRef.current?.click();
        return;
      }
      setUploadingAttachments(true);
      try {
        const added = await onPickAttachments();
        appendAttachments(added);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to attach files');
      } finally {
        setUploadingAttachments(false);
      }
    };

    const handleRemoveAttachment = (attId: string) => {
      const next = attachments.filter((a) => a.id !== attId);
      onUpdateNode(canonicalId, { attachments: next.length > 0 ? next : undefined });
    };

    const handleDrawerPaste = (e: React.ClipboardEvent<HTMLElement>) => {
      if (readOnly) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            const ext = item.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const named = new File([f], f.name && f.name !== 'image.png' ? f.name : `image-${stamp}.${ext}`, {
              type: f.type,
            });
            imageFiles.push(named);
          }
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        void handleUploadBrowserFiles(imageFiles);
      }
    };

    const nodeColor = positioned?.color || node.color || 'var(--accent)';
    const linkRole = positioned?.linkRole ?? 'none';

    return (
      <>
        <aside
          id="node-details-drawer"
          className="details-drawer floating-chrome"
          aria-label="Node details"
          onPaste={handleDrawerPaste}
        >
          {/* Drawer Header */}
          <div className="details-header">
            <div className="details-header-title">
              <span
                className="details-node-dot"
                style={{ backgroundColor: nodeColor }}
                aria-hidden="true"
              />
              <div className="details-title-stack">
                <h2 className="details-node-name" title={node.text || 'Untitled idea'}>
                  {node.text.trim() || 'Untitled idea'}
                </h2>
                {linkRole !== 'none' && (
                  <span className="details-sync-pill">
                    <Link2 size={10.5} />
                    <span>
                      Synced across {positioned?.linkCount ? `${positioned.linkCount} copies` : 'linked branch'}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="details-header-actions">
              {!readOnly && (
                <button
                  type="button"
                  className="icon-btn"
                  title="Switch to style & map inspector (Ctrl+I)"
                  onClick={() => {
                    flushPendingNote();
                    onSwitchToInspector();
                  }}
                >
                  <SlidersHorizontal size={15} />
                </button>
              )}
              <button
                type="button"
                id="btn-close-details"
                className="icon-btn"
                title="Close details (Esc)"
                onClick={() => {
                  flushPendingNote();
                  onClose();
                }}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          <div className="details-body">
            {/* Section 1: Markdown Notes */}
            <section ref={noteSectionRef} className="details-section" aria-label="Markdown notes">
              <div className="details-section-head">
                <div className="details-section-title">
                  <FileText size={13.5} />
                  <span className="section-label">Notes</span>
                  <span className="details-md-tag">Markdown</span>
                </div>
                {!readOnly && (
                  <div className="details-mode-tabs">
                    <button
                      type="button"
                      id="btn-note-write"
                      className={`details-mode-btn ${noteMode === 'write' ? 'active' : ''}`}
                      onClick={() => {
                        setNoteMode('write');
                        window.setTimeout(() => noteTextareaRef.current?.focus(), 20);
                      }}
                    >
                      <Pencil size={11.5} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      id="btn-note-preview"
                      className={`details-mode-btn ${noteMode === 'preview' ? 'active' : ''}`}
                      onClick={() => {
                        flushPendingNote();
                        setNoteMode('preview');
                      }}
                    >
                      <Eye size={11.5} />
                      <span>Preview</span>
                    </button>
                  </div>
                )}
              </div>

              {!readOnly && noteMode === 'write' ? (
                <div className="md-editor-shell">
                  <div className="md-toolbar" role="toolbar" aria-label="Markdown formatting">
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Heading"
                      onClick={() => applyMarkdownFormat('heading')}
                    >
                      <Heading2 size={13.5} />
                    </button>
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Bold (Ctrl+B)"
                      onClick={() => applyMarkdownFormat('bold')}
                    >
                      <Bold size={13.5} />
                    </button>
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Italic (Ctrl+I)"
                      onClick={() => applyMarkdownFormat('italic')}
                    >
                      <Italic size={13.5} />
                    </button>
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Inline code or code block"
                      onClick={() => applyMarkdownFormat('code')}
                    >
                      <Code size={13.5} />
                    </button>
                    <span className="md-toolbar-sep" />
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Bullet list"
                      onClick={() => applyMarkdownFormat('bullet')}
                    >
                      <List size={13.5} />
                    </button>
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Checklist item"
                      onClick={() => applyMarkdownFormat('task')}
                    >
                      <CheckSquare size={13.5} />
                    </button>
                    <button
                      type="button"
                      className="md-tool-btn"
                      title="Insert Markdown link"
                      onClick={() => applyMarkdownFormat('link')}
                    >
                      <Link2 size={13.5} />
                    </button>
                  </div>
                  <textarea
                    ref={noteTextareaRef}
                    id="node-note-textarea"
                    className="md-textarea"
                    rows={8}
                    placeholder="Write details in Markdown…&#10;&#10;Supports **bold**, *italic*, headings, tables, `code`, links, and `- [ ]` checklists."
                    value={noteDraft}
                    onChange={(e) => scheduleNoteCommit(e.target.value)}
                    onBlur={flushPendingNote}
                    onKeyDown={(e) => {
                      const mod = e.metaKey || e.ctrlKey;
                      const lower = e.key.toLowerCase();
                      if (mod && !e.altKey && (lower === 's' || lower === 'k' || lower === 'e')) {
                        return;
                      }
                      if (mod && !e.altKey && lower === 'b') {
                        e.preventDefault();
                        e.stopPropagation();
                        applyMarkdownFormat('bold');
                        return;
                      }
                      if (mod && !e.altKey && lower === 'i') {
                        e.preventDefault();
                        e.stopPropagation();
                        applyMarkdownFormat('italic');
                        return;
                      }
                      if (e.key === 'Tab' && !mod && !e.altKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        const el = e.currentTarget;
                        const s = el.selectionStart;
                        const endPos = el.selectionEnd;
                        const next = `${noteDraft.slice(0, s)}  ${noteDraft.slice(endPos)}`;
                        scheduleNoteCommit(next);
                        window.requestAnimationFrame(() => {
                          el.setSelectionRange(s + 2, s + 2);
                        });
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        flushPendingNote();
                        e.currentTarget.blur();
                        if (draftRef.current.text.trim().length > 0) {
                          setNoteMode('preview');
                        }
                      }
                    }}
                  />
                </div>
              ) : noteDraft.trim().length > 0 ? (
                <div
                  className="md-preview-card"
                  title={readOnly ? undefined : 'Double-click to edit Markdown'}
                  onDoubleClick={
                    readOnly
                      ? undefined
                      : () => {
                          setNoteMode('write');
                          window.setTimeout(() => noteTextareaRef.current?.focus(), 20);
                        }
                  }
                >
                  <MarkdownView
                    content={noteDraft}
                    onOpenUrl={onOpenExternalUrl}
                    onToggleTask={readOnly ? undefined : handleToggleTaskInPreview}
                  />
                </div>
              ) : readOnly ? (
                <p className="details-empty-hint">No notes on this node.</p>
              ) : (
                <button
                  type="button"
                  className="details-empty-btn"
                  onClick={() => {
                    setNoteMode('write');
                    window.setTimeout(() => noteTextareaRef.current?.focus(), 20);
                  }}
                >
                  <Pencil size={13} />
                  <span>Add Markdown notes to this node…</span>
                </button>
              )}
            </section>

            {/* Section 2: Links */}
            <section ref={linksSectionRef} className="details-section" aria-label="Attached links">
              <div className="details-section-head">
                <div className="details-section-title">
                  <Globe size={13.5} />
                  <span className="section-label">Links</span>
                  {links.length > 0 && <span className="details-count-pill">{links.length}</span>}
                </div>
                {!readOnly && !linkFormOpen && (
                  <button
                    type="button"
                    id="btn-add-node-link"
                    className="details-action-btn"
                    onClick={openAddLinkForm}
                  >
                    <Plus size={12.5} />
                    <span>Add</span>
                  </button>
                )}
              </div>

              {!readOnly && linkFormOpen && (
                <form className="link-form-card" onSubmit={handleSubmitLink}>
                  <input
                    ref={linkUrlInputRef}
                    id="input-node-link-url"
                    type="text"
                    className="text-input compact"
                    placeholder="https://example.com or email@domain.com"
                    value={linkUrlInput}
                    onChange={(e) => {
                      setLinkUrlInput(e.target.value);
                      if (linkError) setLinkError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelLinkForm();
                      }
                    }}
                  />
                  <input
                    id="input-node-link-title"
                    type="text"
                    className="text-input compact"
                    placeholder="Label (optional)"
                    value={linkTitleInput}
                    onChange={(e) => setLinkTitleInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelLinkForm();
                      }
                    }}
                  />
                  {linkError && <div className="details-inline-error">{linkError}</div>}
                  <div className="link-form-actions">
                    <button
                      type="button"
                      className="btn-secondary compact-btn"
                      onClick={cancelLinkForm}
                    >
                      Cancel
                    </button>
                    <button type="submit" id="btn-save-node-link" className="btn-primary compact-btn">
                      {editingLinkId ? 'Save link' : 'Add link'}
                    </button>
                  </div>
                </form>
              )}

              {links.length > 0 ? (
                <div className="details-item-list">
                  {links.map((link) => {
                    const isMail = link.url.toLowerCase().startsWith('mailto:');
                    const hostLabel = formatLinkDisplayHost(link.url);
                    return (
                      <div key={link.id} className="detail-link-card">
                        <button
                          type="button"
                          className="detail-link-main"
                          title={link.url}
                          onClick={() => onOpenExternalUrl(link.url)}
                        >
                          <span className="detail-link-icon">
                            {isMail ? <Mail size={14} /> : <Globe size={14} />}
                          </span>
                          <span className="detail-link-copy">
                            <span className="detail-link-title">
                              {link.title?.trim() || hostLabel}
                            </span>
                            <span className="detail-link-host">{hostLabel}</span>
                          </span>
                          <ExternalLink size={12.5} className="detail-link-ext" />
                        </button>
                        <div className="detail-card-actions">
                          <button
                            type="button"
                            className="tree-mini-btn"
                            title="Copy URL"
                            onClick={() => handleCopyLinkUrl(link)}
                          >
                            {copiedLinkId === link.id ? <Check size={12.5} /> : <Copy size={12.5} />}
                          </button>
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                className="tree-mini-btn"
                                title="Edit link"
                                onClick={() => openEditLinkForm(link)}
                              >
                                <Pencil size={12.5} />
                              </button>
                              <button
                                type="button"
                                className="tree-mini-btn danger"
                                title="Remove link"
                                onClick={() => handleDeleteLink(link.id)}
                              >
                                <Trash2 size={12.5} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                !linkFormOpen && (
                  <p className="details-empty-hint">No links attached yet.</p>
                )
              )}
            </section>

            {/* Section 3: Local Vault Attachments */}
            <section
              ref={attachmentsSectionRef}
              className={`details-section attachments-drop-area ${!readOnly && isDragOver ? 'drag-over' : ''}`}
              aria-label="File attachments"
              onDragOver={(e) => {
                if (readOnly) return;
                if (Array.from(e.dataTransfer.types).includes('Files')) {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragOver(true);
                }
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) {
                  setIsDragOver(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
                if (readOnly) return;
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  void handleUploadBrowserFiles(e.dataTransfer.files);
                }
              }}
            >
              <div className="details-section-head">
                <div className="details-section-title">
                  <Paperclip size={13.5} />
                  <span className="section-label">Attachments</span>
                  {attachments.length > 0 && (
                    <span className="details-count-pill">{attachments.length}</span>
                  )}
                </div>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      id="btn-attach-files"
                      className="details-action-btn"
                      disabled={uploadingAttachments}
                      onClick={() => void handleClickAttach()}
                    >
                      {uploadingAttachments ? (
                        <Loader2 size={12.5} style={{ animation: 'spin 1s linear infinite' }} />
                      ) : (
                        <Upload size={12.5} />
                      )}
                      <span>{uploadingAttachments ? 'Copying…' : 'Attach…'}</span>
                    </button>
                    <input
                      ref={fallbackFileInputRef}
                      type="file"
                      multiple
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void handleUploadBrowserFiles(e.target.files);
                          e.target.value = '';
                        }
                      }}
                    />
                  </>
                )}
              </div>

              {attachments.length > 0 ? (
                <div className="details-item-list">
                  {attachments.map((att) => {
                    const preview = previews[att.path] ?? previewCache.get(`${vaultId}::${att.path}`);
                    const isImg = isImageAttachment(att);
                    const missing = preview !== undefined && !preview.exists;
                    const thumbUrl = preview?.dataUrl;

                    return (
                      <div
                        key={att.id}
                        className={`detail-att-card ${thumbUrl ? 'has-thumb' : ''} ${missing ? 'missing' : ''}`}
                      >
                        {thumbUrl && (
                          <button
                            type="button"
                            className="detail-att-thumb-btn"
                            title="Preview image"
                            onClick={() => setLightboxAtt({ att, dataUrl: thumbUrl })}
                          >
                            <img
                              src={thumbUrl}
                              alt={att.name}
                              className="detail-att-thumb"
                            />
                          </button>
                        )}
                        <div className="detail-att-row">
                          <button
                            type="button"
                            className="detail-att-main"
                            disabled={missing}
                            title={
                              missing
                                ? 'File not found in vault'
                                : thumbUrl
                                  ? 'Preview image'
                                  : 'Open in default application'
                            }
                            onClick={() => {
                              if (missing) return;
                              if (thumbUrl) {
                                setLightboxAtt({ att, dataUrl: thumbUrl });
                              } else {
                                onOpenAttachment(att.path);
                              }
                            }}
                          >
                            <span className="detail-att-icon">
                              {missing ? <AlertTriangle size={15} /> : renderFileTypeIcon(att)}
                            </span>
                            <span className="detail-att-copy">
                              <span className="detail-att-name">{att.name}</span>
                              <span className="detail-att-meta">
                                {missing
                                  ? 'Missing in vault'
                                  : formatFileSize(preview?.size ?? att.size)}
                              </span>
                            </span>
                          </button>
                          <div className="detail-card-actions">
                            {!missing && (
                              <>
                                <button
                                  type="button"
                                  className="tree-mini-btn"
                                  title="Open with default app"
                                  onClick={() => onOpenAttachment(att.path)}
                                >
                                  <ExternalLink size={12.5} />
                                </button>
                                <button
                                  type="button"
                                  className="tree-mini-btn"
                                  title="Reveal in folder"
                                  onClick={() => onRevealAttachment(att.path)}
                                >
                                  <FolderOpen size={12.5} />
                                </button>
                              </>
                            )}
                            {!readOnly && (
                              <button
                                type="button"
                                className="tree-mini-btn danger"
                                title={isImg ? 'Remove image from node' : 'Remove attachment from node'}
                                onClick={() => handleRemoveAttachment(att.id)}
                              >
                                <Trash2 size={12.5} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : readOnly ? (
                <p className="details-empty-hint">No files attached to this node.</p>
              ) : (
                <button
                  type="button"
                  className="details-drop-placeholder"
                  disabled={uploadingAttachments}
                  onClick={() => void handleClickAttach()}
                >
                  <Paperclip size={14} />
                  <span>
                    Drop files here, paste an image, or click <strong>Attach…</strong>
                  </span>
                  <span className="details-drop-sub">
                    Copied locally inside your vault’s <code>.yourmind/attachments</code> folder
                  </span>
                </button>
              )}
            </section>
          </div>
        </aside>

        {/* Image Preview Lightbox */}
        {lightboxAtt && (
          <div
            className="modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setLightboxAtt(null);
            }}
          >
            <div
              className="lightbox-card"
              role="dialog"
              aria-modal="true"
              aria-label={`Preview ${lightboxAtt.att.name}`}
            >
              <div className="lightbox-header">
                <div className="lightbox-title-wrap">
                  <span className="lightbox-title">{lightboxAtt.att.name}</span>
                  {lightboxAtt.att.size ? (
                    <span className="lightbox-meta">{formatFileSize(lightboxAtt.att.size)}</span>
                  ) : null}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="btn-secondary compact-btn"
                    onClick={() => onOpenAttachment(lightboxAtt.att.path)}
                  >
                    <ExternalLink size={13} />
                    <span>Open in app</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary compact-btn"
                    onClick={() => onRevealAttachment(lightboxAtt.att.path)}
                  >
                    <FolderOpen size={13} />
                    <span>Reveal</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Close preview (Esc)"
                    onClick={() => setLightboxAtt(null)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
              <div className="lightbox-stage">
                <img src={lightboxAtt.dataUrl} alt={lightboxAtt.att.name} className="lightbox-img" />
              </div>
            </div>
          </div>
        )}
      </>
    );
  },
);
