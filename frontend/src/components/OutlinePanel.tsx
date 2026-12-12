import React, { useMemo } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Globe,
  Link2,
  Paperclip,
} from 'lucide-react';
import type { MindMap, MindNode, NodeDetailSection } from '../types/mindmap';
import { getActivePalette } from '../state/themes';
import {
  LINK_INSTANCE_SEP,
  buildNodeIndex,
  getLinkedSourceIds,
  getNodeDetailsSummary,
} from '../state/treeOps';

interface OutlinePanelProps {
  activeMap: MindMap | null;
  isDark: boolean;
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
  onDoubleClickNode: (id: string) => void;
  onToggleNodeCollapse: (id: string) => void;
  onNodeContextMenu?: (e: React.MouseEvent, instanceId: string) => void;
  onOpenNodeDetails?: (instanceId: string, section?: NodeDetailSection) => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({
  activeMap,
  isDark,
  selectedNodeId,
  onSelectNode,
  onDoubleClickNode,
  onToggleNodeCollapse,
  onNodeContextMenu,
  onOpenNodeDetails,
}) => {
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
            if (!onNodeContextMenu) return;
            e.preventDefault();
            e.stopPropagation();
            onNodeContextMenu(e, instanceId);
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
  );
};
