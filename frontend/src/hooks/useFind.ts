import { useCallback, useMemo, useState } from 'react';
import { searchNodes } from '../state/treeOps';
import type { MapSession } from './useMapSession';
import type { NodeActions } from './useNodeActions';

/** Find in map: the query, its matches, and movement between them. */
export function useFind({
  session,
  nodes,
}: {
  session: MapSession;
  nodes: NodeActions;
}) {
  const { historyRef, activeMap } = session;
  const { selectAndRevealNode } = nodes;

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(0);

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
    [findMatches, historyRef, selectAndRevealNode],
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
    [historyRef, selectAndRevealNode],
  );

  const openFind = useCallback(() => setFindOpen(true), []);
  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindIndex(0);
  }, []);

  return {
    findOpen,
    findQuery,
    findMatches,
    clampedFindIndex,
    jumpToMatch,
    handleFindQueryChange,
    openFind,
    closeFind,
  };
}

export type Find = ReturnType<typeof useFind>;
