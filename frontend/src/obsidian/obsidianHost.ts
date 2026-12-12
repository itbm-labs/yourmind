import { App, Modal, Notice, Platform } from 'obsidian';
import type { EditorHost } from '../api/editorHost';
import { isSafeExternalUrl } from '../state/exportImport';
import { CURRENT_SCHEMA_VERSION } from '../state/schemaVersion';
import type { AttachmentPreview, MindMap, NodeAttachment } from '../types/mindmap';

const ATTACHMENTS_DIR = '.yourmind/attachments';
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_PREVIEW_IMAGE_BYTES = 10 * 1024 * 1024;

const BLOCKED_EXECUTABLE_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.cpl',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.ps1', '.hta', '.reg',
  '.command', '.action', '.workflow', '.app', '.pkg', '.dmg',
  '.lnk', '.url', '.desktop', '.sh', '.csh', '.zsh', '.fish', '.ksh', '.jar',
]);

function randomHex(bytesLen: number): string {
  const buf = new Uint8Array(bytesLen);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytesLen; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getFileExtension(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

function sanitiseAttachmentName(rawName: string): { displayName: string; storageName: string } {
  const withoutControls = Array.from(rawName)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('');
  const base = withoutControls.replace(/[\\/]/g, '_').trim() || 'attachment';
  const ext = getFileExtension(base);
  const stem = (ext ? base.slice(0, -ext.length) : base)
    .replace(/[^a-zA-Z0-9._ -]+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 80) || 'file';
  const safeExt = ext.replace(/[^a-z0-9.]/g, '').slice(0, 16);
  const unique = randomHex(6);
  return {
    displayName: base.slice(0, 180),
    storageName: `${unique}-${stem}${safeExt}`,
  };
}

function isSafeAttachmentRelPath(relPath: string): boolean {
  const clean = relPath.trim().replace(/\\/g, '/');
  if (!clean.startsWith(`${ATTACHMENTS_DIR}/`)) return false;
  const fileName = clean.slice(ATTACHMENTS_DIR.length + 1);
  if (!fileName || fileName.includes('/') || fileName.startsWith('.')) return false;
  if (fileName === '.' || fileName === '..' || fileName.toLowerCase().endsWith('.tmp')) return false;
  return true;
}

function guessMimeType(name: string): string {
  const ext = getFileExtension(name);
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.bmp':
      return 'image/bmp';
    case '.pdf':
      return 'application/pdf';
    case '.md':
      return 'text/markdown';
    case '.txt':
      return 'text/plain';
    case '.json':
      return 'application/json';
    case '.csv':
      return 'text/csv';
    default:
      return 'application/octet-stream';
  }
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

class ConfirmModal extends Modal {
  private readonly titleText: string;
  private readonly messageText: string;
  private readonly confirmLabel: string;
  private readonly resolveFn: (confirmed: boolean) => void;
  private settled = false;

  constructor(
    app: App,
    titleText: string,
    messageText: string,
    confirmLabel: string,
    resolveFn: (confirmed: boolean) => void,
  ) {
    super(app);
    this.titleText = titleText;
    this.messageText = messageText;
    this.confirmLabel = confirmLabel;
    this.resolveFn = resolveFn;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: this.titleText });
    contentEl.createEl('p', { text: this.messageText });

    const btnRow = contentEl.createDiv({ attr: { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;' } });
    const cancelBtn = btnRow.createEl('button', { text: 'Cancel' });
    cancelBtn.addEventListener('click', () => {
      this.finish(false);
    });
    const okBtn = btnRow.createEl('button', { text: this.confirmLabel, cls: 'mod-cta' });
    okBtn.addEventListener('click', () => {
      this.finish(true);
    });
  }

  onClose(): void {
    this.finish(false);
  }

  private finish(confirmed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.close();
    this.resolveFn(confirmed);
  }
}

interface ObsidianAppInternal extends App {
  openWithDefaultApp?: (path: string) => void;
  showInFolder?: (path: string) => void;
}

export function createObsidianEditorHost(
  app: App,
  pluginVersion: string,
  onSaveDocument: (doc: MindMap) => Promise<void>,
): EditorHost {
  const ensureAttachmentsDir = async () => {
    const adapter = app.vault.adapter;
    if (!(await adapter.exists('.yourmind'))) {
      await adapter.mkdir('.yourmind');
    }
    if (!(await adapter.exists(ATTACHMENTS_DIR))) {
      await adapter.mkdir(ATTACHMENTS_DIR);
    }
  };

  const writeAttachmentBuffer = async (
    fileName: string,
    buffer: ArrayBuffer,
    mimeHint?: string,
  ): Promise<NodeAttachment> => {
    if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error('Attachment exceeds the 25 MiB limit');
    }
    await ensureAttachmentsDir();
    const { displayName, storageName } = sanitiseAttachmentName(fileName);
    const relPath = `${ATTACHMENTS_DIR}/${storageName}`;
    await app.vault.adapter.writeBinary(relPath, buffer);
    return {
      id: `att_${randomHex(6)}`,
      name: displayName,
      path: relPath,
      mimeType: mimeHint || guessMimeType(displayName),
      size: buffer.byteLength,
      addedAt: new Date().toISOString(),
    };
  };

  return {
    mode: 'obsidian',
    appVersion: pluginVersion,
    isDesktopRuntime: !Platform.isMobileApp,

    async saveMap(doc: MindMap): Promise<MindMap> {
      const stamped: MindMap = {
        ...doc,
        version: CURRENT_SCHEMA_VERSION,
        appVersion: pluginVersion.replace(/^v/i, ''),
        updatedAt: new Date().toISOString(),
      };
      await onSaveDocument(stamped);
      return stamped;
    },

    confirm(title: string, message: string, confirmLabel = 'Confirm'): Promise<boolean> {
      return new Promise<boolean>((resolve) => {
        new ConfirmModal(app, title, message, confirmLabel, resolve).open();
      });
    },

    async openExternalUrl(rawUrl: string): Promise<void> {
      if (!isSafeExternalUrl(rawUrl)) {
        throw new Error('Only http, https, and mailto links are allowed');
      }
      window.open(rawUrl, '_blank', 'noopener,noreferrer');
    },

    pickAndAttachFiles(): Promise<NodeAttachment[]> {
      return new Promise<NodeAttachment[]>((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.style.display = 'none';
        document.body.appendChild(input);

        const cleanup = () => {
          input.remove();
        };

        input.addEventListener('cancel', () => {
          cleanup();
          resolve([]);
        });

        input.addEventListener('change', () => {
          const files = Array.from(input.files ?? []);
          cleanup();
          if (files.length === 0) {
            resolve([]);
            return;
          }
          void (async () => {
            try {
              const attached: NodeAttachment[] = [];
              for (const f of files) {
                const buf = await f.arrayBuffer();
                const item = await writeAttachmentBuffer(f.name, buf, f.type || undefined);
                attached.push(item);
              }
              resolve(attached);
            } catch (err) {
              reject(err);
            }
          })();
        });

        input.click();
      });
    },

    async attachFileBytes(fileName: string, dataBase64: string): Promise<NodeAttachment | null> {
      const buf = base64ToArrayBuffer(dataBase64);
      return writeAttachmentBuffer(fileName, buf);
    },

    async readAttachmentPreview(relPath: string): Promise<AttachmentPreview> {
      if (!isSafeAttachmentRelPath(relPath)) {
        return { exists: false };
      }
      const adapter = app.vault.adapter;
      const exists = await adapter.exists(relPath);
      if (!exists) {
        return { exists: false };
      }
      const stat = await adapter.stat(relPath);
      const mimeType = guessMimeType(relPath);
      const size = stat?.size ?? 0;

      if (mimeType.startsWith('image/') && size > 0 && size <= MAX_PREVIEW_IMAGE_BYTES) {
        try {
          const bin = await adapter.readBinary(relPath);
          const b64 = arrayBufferToBase64(bin);
          return {
            exists: true,
            mimeType,
            size,
            dataUrl: `data:${mimeType};base64,${b64}`,
          };
        } catch {
          return { exists: true, mimeType, size };
        }
      }
      return { exists: true, mimeType, size };
    },

    async openAttachment(relPath: string): Promise<void> {
      if (!isSafeAttachmentRelPath(relPath)) {
        throw new Error('Invalid attachment path');
      }
      if (BLOCKED_EXECUTABLE_EXTS.has(getFileExtension(relPath))) {
        throw new Error(
          'For safety, executable or script files cannot be launched directly; use Reveal in folder instead',
        );
      }
      const internalApp = app as ObsidianAppInternal;
      if (typeof internalApp.openWithDefaultApp === 'function') {
        internalApp.openWithDefaultApp(relPath);
        return;
      }
      new Notice('Opening attachments directly is only available on Obsidian desktop.');
    },

    async revealAttachment(relPath: string): Promise<void> {
      if (!isSafeAttachmentRelPath(relPath)) {
        throw new Error('Invalid attachment path');
      }
      const internalApp = app as ObsidianAppInternal;
      if (typeof internalApp.showInFolder === 'function') {
        internalApp.showInFolder(relPath);
        return;
      }
      new Notice('Revealing attachments in folder is only available on Obsidian desktop.');
    },
  };
}
