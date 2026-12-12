import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  HardDrive,
  Link2,
  ListTree,
  MoreHorizontal,
  Paperclip,
  Pencil,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { MindMap, MindNode, NodeDetailSection, TreeEntry, VaultInfo } from '../types/mindmap';
import { getActivePalette } from '../state/themes';
import {
  LINK_INSTANCE_SEP,
  buildNodeIndex,
  countNodes,
  getLinkedSourceIds,
  getNodeDetailsSummary,
} from '../state/treeOps';

interface VaultSidebarProps {
  tab: 'vault' | 'outline';
  onTabChange: (tab: 'vault' | 'outline') => void;
  vaults: VaultInfo[];
  activeVault: VaultInfo | null;
  tree: TreeEntry[];
  activeMapPath: string | null;
  selectedFolderRel: string;
  onSelectFolder: (folderRel: string) => void;
  onSwitchVault: (vaultId: string) => void;
  onOpenVaultModal: () => void;
  onRefreshTree: () => void;
  onOpenMap: (relPath: string) => void;
  onCreateMap: (folderRel: string, title: string) => Promise<boolean | void>;
  onCreateFolder: (parentRel: string, name: string) => Promise<string | null>;
  onRenameEntry: (relPath: string, newName: string) => Promise<boolean | void>;
  onMoveEntry: (sourceRel: string, targetFolderRel: string) => Promise<void>;
  onDuplicateMap: (relPath: string) => Promise<void>;
  onDeleteEntry: (relPath: string, isDir: boolean, label: string) => Promise<void>;
  onImportFile: (file: File, folderRel: string) => Promise<void>;
  // Outline props
  activeMap: MindMap | null;
  isDark: boolean;
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
  onDoubleClickNode: (id: string) => void;
  onToggleNodeCollapse: (id: string) => void;
  onOutlineNodeContextMenu?: (e: React.MouseEvent, instanceId: string) => void;
  onOpenNodeDetails?: (instanceId: string, section?: NodeDetailSection) => void;
  topBanner?: React.ReactNode;
}

const YOURMIND_DRAG_MIME = 'application/x-yourmind-entry';

function filterTree(entries: TreeEntry[], query: string): TreeEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const out: TreeEntry[] = [];
  for (const e of entries) {
    if (e.isDir) {
      const filteredKids = filterTree(e.children ?? [], q);
      if (e.name.toLowerCase().includes(q) || filteredKids.length > 0) {
        out.push({ ...e, children: filteredKids });
      }
    } else if (e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)) {
      out.push(e);
    }
  }
  return out;
}

function collectFolderPaths(entries: TreeEntry[]): string[] {
  const paths: string[] = [];
  for (const e of entries) {
    if (e.isDir) {
      paths.push(e.path);
      paths.push(...collectFolderPaths(e.children ?? []));
    }
  }
  return paths;
}

export const VaultSidebar: React.FC<VaultSidebarProps> = ({
  tab,
  onTabChange,
  vaults,
  activeVault,
  tree,
  activeMapPath,
  selectedFolderRel,
  onSelectFolder,
  onSwitchVault,
  onOpenVaultModal,
  onRefreshTree,
  onOpenMap,
  onCreateMap,
  onCreateFolder,
  onRenameEntry,
  onMoveEntry,
  onDuplicateMap,
  onDeleteEntry,
  onImportFile,
  activeMap,
  isDark,
  selectedNodeId,
  onSelectNode,
  onDoubleClickNode,
  onToggleNodeCollapse,
  onOutlineNodeContextMenu,
  onOpenNodeDetails,
  topBanner,
}) => {
  const [vaultDropdownOpen, setVaultDropdownOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

  // Inline creation / rename state
  const [creating, setCreating] = useState<{
    kind: 'map' | 'folder';
    parentRel: string;
    draft: string;
  } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; draft: string } | null>(null);
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null);
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);

  const vaultMenuRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const createSubmittedRef = useRef(false);
  const renameSubmittedRef = useRef(false);

  // Reset folder expansion and inline state whenever the active vault changes
  const activeVaultId = activeVault?.id ?? '';
  const hasAutoExpandedRef = useRef(false);
  const lastAutoExpandedVaultRef = useRef<string | null>(null);

  useEffect(() => {
    hasAutoExpandedRef.current = false;
    lastAutoExpandedVaultRef.current = null;
    setExpandedFolders(new Set());
    setCreating(null);
    setRenaming(null);
    setOpenMenuPath(null);
    setFilterQuery('');
  }, [activeVaultId]);

  // Auto-expand folders on initial load for each vault and ensure ancestors of activeMapPath are open
  useEffect(() => {
    if (!activeVaultId) return;
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (
        (!hasAutoExpandedRef.current || lastAutoExpandedVaultRef.current !== activeVaultId) &&
        tree.length > 0
      ) {
        hasAutoExpandedRef.current = true;
        lastAutoExpandedVaultRef.current = activeVaultId;
        for (const fp of collectFolderPaths(tree)) {
          next.add(fp);
        }
      }
      if (activeMapPath) {
        const parts = activeMapPath.split('/');
        let acc = '';
        for (let i = 0; i < parts.length - 1; i++) {
          acc = acc ? `${acc}/${parts[i]}` : parts[i];
          next.add(acc);
        }
      }
      return next;
    });
  }, [activeVaultId, tree, activeMapPath]);

  useEffect(() => {
    const closeMenus = (e: MouseEvent) => {
      if (vaultMenuRef.current && !vaultMenuRef.current.contains(e.target as Node)) {
        setVaultDropdownOpen(false);
      }
      if (!(e.target as HTMLElement).closest('.entry-menu-anchor')) {
        setOpenMenuPath(null);
      }
    };
    window.addEventListener('mousedown', closeMenus);
    return () => window.removeEventListener('mousedown', closeMenus);
  }, []);

  const visibleTree = useMemo(() => filterTree(tree, filterQuery), [tree, filterQuery]);
  const allFolders = useMemo(() => collectFolderPaths(tree), [tree]);

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const beginCreate = (kind: 'map' | 'folder', parentRel: string) => {
    if (parentRel) {
      setExpandedFolders((prev) => new Set(prev).add(parentRel));
    }
    setOpenMenuPath(null);
    setRenaming(null);
    createSubmittedRef.current = false;
    setCreating({
      kind,
      parentRel,
      draft: '',
    });
  };

  const submitCreate = async () => {
    if (createSubmittedRef.current || !creating) return;
    createSubmittedRef.current = true;
    const name = creating.draft.trim();
    const { kind, parentRel } = creating;
    setCreating(null);
    if (!name) return;
    if (kind === 'map') {
      await onCreateMap(parentRel, name);
    } else {
      const createdPath = await onCreateFolder(parentRel, name);
      if (createdPath) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          const parts = createdPath.split('/');
          let acc = '';
          for (const part of parts) {
            if (!part) continue;
            acc = acc ? `${acc}/${part}` : part;
            next.add(acc);
          }
          return next;
        });
      }
    }
  };

  const submitRename = async () => {
    if (renameSubmittedRef.current || !renaming) return;
    renameSubmittedRef.current = true;
    const name = renaming.draft.trim();
    const targetPath = renaming.path;
    setRenaming(null);
    if (!name) return;
    await onRenameEntry(targetPath, name);
  };

  const renderInlineCreateRow = (parentRel: string, depth: number) => {
    if (!creating || creating.parentRel !== parentRel) return null;
    return (
      <div
        className="tree-row"
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tree-row-main">
          {creating.kind === 'folder' ? (
            <Folder size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
          ) : (
            <GitBranch size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
          )}
          <input
            autoFocus
            className="tree-inline-input"
            placeholder={creating.kind === 'folder' ? 'Folder name...' : 'Map title...'}
            value={creating.draft}
            onChange={(e) => setCreating({ ...creating, draft: e.target.value })}
            onBlur={() => void submitCreate()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                void submitCreate();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                createSubmittedRef.current = true;
                setCreating(null);
              }
            }}
          />
        </div>
      </div>
    );
  };

  const renderTreeEntries = (entries: TreeEntry[], depth: number): React.ReactNode => {
    return entries.map((entry) => {
      const isExpanded = filterQuery.trim().length > 0 || expandedFolders.has(entry.path);
      const isActive = !entry.isDir && activeMapPath === entry.path;
      const isSelectedDir = entry.isDir && selectedFolderRel === entry.path;
      const isRenaming = renaming?.path === entry.path;
      const isDragOver = entry.isDir && dragOverFolder === entry.path;
      const isMenuOpen = openMenuPath === entry.path;

      return (
        <React.Fragment key={entry.path}>
          <div
            className={[
              'tree-row',
              isActive ? 'active' : '',
              isDragOver ? 'drag-over' : '',
              isMenuOpen ? 'menu-open' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{
              paddingLeft: 8 + depth * 16,
              ...(isSelectedDir && !isActive
                ? { background: 'var(--surface-subtle)', color: 'var(--text-primary)' }
                : {}),
            }}
            draggable={!isRenaming}
            onDragStart={(e) => {
              e.stopPropagation();
              setDraggedPath(entry.path);
              e.dataTransfer.setData(YOURMIND_DRAG_MIME, entry.path);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => {
              setDraggedPath(null);
              setDragOverFolder(null);
            }}
            onDragOver={(e) => {
              if (!entry.isDir || !draggedPath || draggedPath === entry.path) return;
              if (entry.path.startsWith(draggedPath + '/')) return;
              e.preventDefault();
              e.stopPropagation();
              setDragOverFolder(entry.path);
            }}
            onDragLeave={() => {
              if (dragOverFolder === entry.path) setDragOverFolder(null);
            }}
            onDrop={(e) => {
              if (!entry.isDir) return;
              const src = e.dataTransfer.getData(YOURMIND_DRAG_MIME) || draggedPath;
              if (!src) return;
              e.preventDefault();
              e.stopPropagation();
              setDraggedPath(null);
              setDragOverFolder(null);
              if (src !== entry.path && !entry.path.startsWith(src + '/')) {
                void onMoveEntry(src, entry.path);
                setExpandedFolders((prev) => new Set(prev).add(entry.path));
              }
            }}
            onClick={() => {
              if (isRenaming) return;
              if (entry.isDir) {
                toggleFolder(entry.path);
                onSelectFolder(entry.path);
              } else {
                const parentIdx = entry.path.lastIndexOf('/');
                onSelectFolder(parentIdx > 0 ? entry.path.slice(0, parentIdx) : '');
                onOpenMap(entry.path);
              }
            }}
          >
            <div className="tree-row-main">
              {entry.isDir ? (
                <>
                  <span className="tree-chevron">
                    {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </span>
                  {isExpanded ? (
                    <FolderOpen size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                  ) : (
                    <Folder size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  )}
                </>
              ) : (
                <>
                  <span className="tree-chevron" />
                  <GitBranch
                    size={13.5}
                    style={{
                      color: isActive ? 'var(--accent-text)' : 'var(--text-muted)',
                      flexShrink: 0,
                    }}
                  />
                </>
              )}

              {isRenaming ? (
                <input
                  autoFocus
                  className="tree-inline-input"
                  value={renaming.draft}
                  onChange={(e) => setRenaming({ ...renaming, draft: e.target.value })}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => void submitRename()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void submitRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      renameSubmittedRef.current = true;
                      setRenaming(null);
                    }
                  }}
                />
              ) : (
                <span className="tree-label" title={entry.path}>
                  {entry.name}
                </span>
              )}
            </div>

            {!isRenaming && (
              <div className="tree-row-actions entry-menu-anchor">
                {entry.isDir && (
                  <button
                    className="tree-mini-btn"
                    title={`New map in ${entry.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      beginCreate('map', entry.path);
                    }}
                  >
                    <FilePlus size={13} />
                  </button>
                )}

                <div className="dropdown-anchor">
                  <button
                    className="tree-mini-btn"
                    title="Actions"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenMenuPath(isMenuOpen ? null : entry.path);
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>

                  {isMenuOpen && (
                    <div
                      className="dropdown-menu floating-chrome"
                      style={{ minWidth: 185, top: 'calc(100% + 4px)' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {entry.isDir && (
                        <>
                          <button
                            className="dropdown-item"
                            onClick={() => beginCreate('map', entry.path)}
                          >
                            <span className="dropdown-item-left">
                              <FilePlus size={14} />
                              <span>New map here</span>
                            </span>
                          </button>
                          <button
                            className="dropdown-item"
                            onClick={() => beginCreate('folder', entry.path)}
                          >
                            <span className="dropdown-item-left">
                              <FolderPlus size={14} />
                              <span>New subfolder</span>
                            </span>
                          </button>
                          <div className="dropdown-sep" />
                        </>
                      )}

                      <button
                        className="dropdown-item"
                        onClick={() => {
                          setOpenMenuPath(null);
                          setCreating(null);
                          renameSubmittedRef.current = false;
                          setRenaming({ path: entry.path, draft: entry.name });
                        }}
                      >
                        <span className="dropdown-item-left">
                          <Pencil size={14} />
                          <span>Rename</span>
                        </span>
                      </button>

                      {!entry.isDir && (
                        <button
                          className="dropdown-item"
                          onClick={() => {
                            setOpenMenuPath(null);
                            void onDuplicateMap(entry.path);
                          }}
                        >
                          <span className="dropdown-item-left">
                            <Copy size={14} />
                            <span>Duplicate</span>
                          </span>
                        </button>
                      )}

                      {entry.path.includes('/') && (
                        <button
                          className="dropdown-item"
                          onClick={() => {
                            setOpenMenuPath(null);
                            void onMoveEntry(entry.path, '');
                          }}
                        >
                          <span className="dropdown-item-left">
                            <Folder size={14} />
                            <span>Move to vault root</span>
                          </span>
                        </button>
                      )}

                      {allFolders.filter(
                        (f) =>
                          f !== entry.path &&
                          !f.startsWith(entry.path + '/') &&
                          entry.path !== `${f}/${entry.fileName}`,
                      ).length > 0 && (
                        <>
                          <div className="dropdown-sep" />
                          {allFolders
                            .filter(
                              (f) =>
                                f !== entry.path &&
                                !f.startsWith(entry.path + '/') &&
                                entry.path !== `${f}/${entry.fileName}`,
                            )
                            .slice(0, 5)
                            .map((folderTarget) => (
                              <button
                                key={folderTarget}
                                className="dropdown-item"
                                onClick={() => {
                                  setOpenMenuPath(null);
                                  void onMoveEntry(entry.path, folderTarget);
                                }}
                              >
                                <span className="dropdown-item-left">
                                  <Folder size={13} />
                                  <span className="tree-label">Move to {folderTarget}</span>
                                </span>
                              </button>
                            ))}
                        </>
                      )}

                      <div className="dropdown-sep" />
                      <button
                        className="dropdown-item danger"
                        onClick={() => {
                          setOpenMenuPath(null);
                          void onDeleteEntry(entry.path, entry.isDir, entry.name);
                        }}
                      >
                        <span className="dropdown-item-left">
                          <Trash2 size={14} />
                          <span>Delete</span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {entry.isDir && isExpanded && (
            <>
              {renderInlineCreateRow(entry.path, depth + 1)}
              {renderTreeEntries(entry.children ?? [], depth + 1)}
            </>
          )}
        </React.Fragment>
      );
    });
  };

  // --- Outline View Renderer ---
  const outlinePalette = activeMap ? getActivePalette(activeMap.settings, isDark) : [];
  const outlineNodeIndex = useMemo(
    () => (activeMap ? buildNodeIndex(activeMap.root) : new Map<string, MindNode>()),
    [activeMap],
  );
  const outlineLinkedSources = useMemo(
    () => (activeMap ? getLinkedSourceIds(activeMap.root) : new Set<string>()),
    [activeMap],
  );

  const renderOutlineNode = (
    node: MindNode,
    instanceId: string,
    depth: number,
    branchColor: string,
    branchIdx: number,
    insideAlias: boolean,
    activeCanonical: Set<string>,
  ): React.ReactNode => {
    const isAlias = Boolean(node.linkTo && outlineNodeIndex.has(node.linkTo));
    const canonical = isAlias ? outlineNodeIndex.get(node.linkTo!)! : node;
    const isSource = !isAlias && !insideAlias && outlineLinkedSources.has(canonical.id);
    const isLinkedVisual = isAlias || isSource || insideAlias;

    const effectiveColor = node.color || canonical.color;
    const color =
      depth === 0
        ? effectiveColor || outlinePalette[0] || '#0d8a78'
        : depth === 1
          ? effectiveColor || outlinePalette[branchIdx % outlinePalette.length] || branchColor
          : effectiveColor || branchColor;

    const isCycle = activeCanonical.has(canonical.id);
    const kids = isCycle ? [] : (canonical.children ?? []);
    const hasKids = kids.length > 0;
    const nextInsideAlias = insideAlias || isAlias;
    const nextActive = new Set(activeCanonical);
    nextActive.add(canonical.id);

    const details = getNodeDetailsSummary(canonical);

    return (
      <React.Fragment key={instanceId}>
        <div
          className={`outline-item ${instanceId === selectedNodeId ? 'selected' : ''}`}
          style={{ paddingLeft: 8 + depth * 15 }}
          onClick={() => onSelectNode(instanceId)}
          onDoubleClick={() => onDoubleClickNode(instanceId)}
          onContextMenu={(e) => {
            if (!onOutlineNodeContextMenu) return;
            e.preventDefault();
            e.stopPropagation();
            onOutlineNodeContextMenu(e, instanceId);
          }}
        >
          {hasKids ? (
            <span
              className="tree-chevron"
              onClick={(e) => {
                e.stopPropagation();
                onToggleNodeCollapse(instanceId);
              }}
            >
              {node.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </span>
          ) : (
            <span className="tree-chevron" />
          )}
          <span
            className={`outline-dot ${isLinkedVisual ? 'linked' : ''}`}
            style={isLinkedVisual ? { color } : { background: color }}
          />
          <span className="tree-label" style={{ fontWeight: depth === 0 ? 600 : undefined }}>
            {canonical.text.trim() || 'Untitled idea'}
          </span>
          {details.hasAny && (
            <span className="outline-detail-icons">
              {details.hasNote && (
                <button
                  type="button"
                  className="outline-detail-btn"
                  title={details.noteSnippet ? `Note: ${details.noteSnippet}` : 'View Markdown note'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNodeDetails?.(instanceId, 'note');
                  }}
                >
                  <FileText size={11} />
                </button>
              )}
              {details.linkCount > 0 && (
                <button
                  type="button"
                  className="outline-detail-btn"
                  title={`${details.linkCount} ${details.linkCount === 1 ? 'link' : 'links'} attached`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNodeDetails?.(instanceId, 'links');
                  }}
                >
                  <Globe size={11} />
                </button>
              )}
              {details.attachmentCount > 0 && (
                <button
                  type="button"
                  className="outline-detail-btn"
                  title={`${details.attachmentCount} ${details.attachmentCount === 1 ? 'file' : 'files'} attached`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNodeDetails?.(instanceId, 'attachments');
                  }}
                >
                  <Paperclip size={11} />
                </button>
              )}
            </span>
          )}
          {(isAlias || isSource) && (
            <span className="outline-link-chip" title={isAlias ? 'Linked copy' : 'Linked source'}>
              <Link2 size={9.5} />
            </span>
          )}
        </div>
        {!node.collapsed &&
          kids.map((child, idx) => {
            const childInstanceId = nextInsideAlias
              ? `${instanceId}${LINK_INSTANCE_SEP}${child.id}`
              : child.id;
            return renderOutlineNode(
              child,
              childInstanceId,
              depth + 1,
              color,
              depth === 0 ? idx : branchIdx,
              nextInsideAlias,
              nextActive,
            );
          })}
      </React.Fragment>
    );
  };

  return (
    <aside className="left-sidebar floating-chrome" aria-label="Vault explorer and outline">
      {/* Segmented Switcher: Vault | Outline */}
      <div className="sidebar-tabs">
        <div className="segmented">
          <button
            id="tab-sidebar-vault"
            className={`segmented-btn ${tab === 'vault' ? 'active' : ''}`}
            onClick={() => onTabChange('vault')}
          >
            <FolderOpen size={13.5} />
            <span>Vault</span>
          </button>
          <button
            id="tab-sidebar-outline"
            className={`segmented-btn ${tab === 'outline' ? 'active' : ''}`}
            disabled={!activeMap}
            onClick={() => onTabChange('outline')}
          >
            <ListTree size={13.5} />
            <span>
              Outline{activeMap ? ` · ${countNodes(activeMap.root)}` : ''}
            </span>
          </button>
        </div>
      </div>

      {tab === 'vault' ? (
        <>
          <div className="vault-header">
            {/* Vault Switcher Dropdown */}
            <div className="dropdown-anchor" ref={vaultMenuRef}>
              <button
                id="btn-vault-switcher"
                className="vault-switcher-btn"
                onClick={() => setVaultDropdownOpen((v) => !v)}
              >
                <span className="vault-switcher-info">
                  <HardDrive size={14} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                  <span className="vault-switcher-name">
                    {activeVault ? activeVault.name : 'Choose a vault'}
                  </span>
                </span>
                <ChevronDown size={14} style={{ opacity: 0.65, flexShrink: 0 }} />
              </button>

              {vaultDropdownOpen && (
                <div className="dropdown-menu align-left floating-chrome" style={{ width: '100%' }}>
                  {vaults.map((v) => (
                    <button
                      key={v.id}
                      className={`dropdown-item ${v.id === activeVault?.id ? 'selected' : ''}`}
                      onClick={() => {
                        setVaultDropdownOpen(false);
                        onSwitchVault(v.id);
                      }}
                    >
                      <span className="dropdown-item-left">
                        <HardDrive size={14} />
                        <span className="tree-label">{v.name}</span>
                      </span>
                      {v.id === activeVault?.id && <Check size={14} />}
                    </button>
                  ))}
                  {vaults.length > 0 && <div className="dropdown-sep" />}
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setVaultDropdownOpen(false);
                      onOpenVaultModal();
                    }}
                  >
                    <span className="dropdown-item-left">
                      <Settings2 size={14} />
                      <span>Manage vaults…</span>
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* Explorer Toolbar */}
            <div className="vault-toolbar">
              <div className="vault-toolbar-actions">
                <button
                  id="btn-new-map"
                  className="icon-btn"
                  title={
                    selectedFolderRel
                      ? `New map in ${selectedFolderRel}`
                      : 'New map in vault root'
                  }
                  disabled={!activeVault}
                  onClick={() => beginCreate('map', selectedFolderRel)}
                >
                  <FilePlus size={15} />
                </button>
                <button
                  id="btn-new-folder"
                  className="icon-btn"
                  title={
                    selectedFolderRel
                      ? `New folder in ${selectedFolderRel}`
                      : 'New folder in vault root'
                  }
                  disabled={!activeVault}
                  onClick={() => beginCreate('folder', selectedFolderRel)}
                >
                  <FolderPlus size={15} />
                </button>
                <button
                  id="btn-import-map"
                  className="icon-btn"
                  title="Import .ymind, .ymind.json, or Markdown (.md) into folder"
                  disabled={!activeVault}
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={14} />
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".ymind,.json,.ymind.json,.md,.markdown"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      void onImportFile(file, selectedFolderRel);
                    }
                    e.target.value = '';
                  }}
                />
              </div>

              <button
                className="icon-btn"
                title="Refresh vault files from disk"
                disabled={!activeVault}
                onClick={onRefreshTree}
              >
                <RefreshCw size={13.5} />
              </button>
            </div>

            {/* Search Filter */}
            <div className="vault-search-box">
              <Search size={13} />
              <input
                className="vault-search-input"
                placeholder="Filter folders & maps..."
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape' && filterQuery) {
                    e.stopPropagation();
                    setFilterQuery('');
                  }
                }}
              />
            </div>

            {selectedFolderRel && (
              <div className="folder-target-bar">
                <span className="tree-label" title={`New items save into: ${selectedFolderRel}`}>
                  Folder: <strong>{selectedFolderRel}</strong>
                </span>
                <button
                  type="button"
                  className="folder-target-reset"
                  onClick={() => onSelectFolder('')}
                >
                  Vault root
                </button>
              </div>
            )}
          </div>

          {topBanner}

          {/* Folder Tree */}
          <div
            className={`sidebar-scroll ${dragOverFolder === '__root__' ? 'drop-target-root' : ''}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                onSelectFolder('');
              }
            }}
            onDragOver={(e) => {
              if (!draggedPath) return;
              e.preventDefault();
              setDragOverFolder('__root__');
            }}
            onDragLeave={(e) => {
              if (e.target === e.currentTarget) setDragOverFolder(null);
            }}
            onDrop={(e) => {
              const src = e.dataTransfer.getData(YOURMIND_DRAG_MIME) || draggedPath;
              if (!src) return;
              e.preventDefault();
              setDraggedPath(null);
              setDragOverFolder(null);
              if (src.includes('/')) {
                void onMoveEntry(src, '');
              }
            }}
          >
            {renderInlineCreateRow('', 0)}
            {visibleTree.length === 0 && !creating ? (
              <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--text-muted)' }}>
                {filterQuery.trim()
                  ? 'No maps match your filter.'
                  : 'This vault is empty. Create a folder or new map above.'}
              </div>
            ) : (
              renderTreeEntries(visibleTree, 0)
            )}
          </div>

          {activeVault && (
            <div className="sidebar-footer" title={activeVault.path}>
              <span className="vault-path-chip">{activeVault.path}</span>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="sidebar-scroll">
            {activeMap ? (
              renderOutlineNode(
                activeMap.root,
                activeMap.root.id,
                0,
                outlinePalette[0] ?? '#0d8a78',
                0,
                false,
                new Set(),
              )
            ) : (
              <div style={{ padding: 16, fontSize: 13, color: 'var(--text-muted)' }}>
                Open a map to view its outline.
              </div>
            )}
          </div>
          <div className="outline-hints">
            <kbd>Tab</kbd> child · <kbd>Return</kbd> sibling · <kbd>Alt</kbd>+<kbd>↑↓</kbd> move · <kbd>Space</kbd> fold
          </div>
        </>
      )}
    </aside>
  );
};
