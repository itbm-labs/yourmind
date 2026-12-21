function randomHex(byteCount: number): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Map and node IDs are used as file-wide keys, so they carry 128 random bits. */
export const generateMapId = (): string => `map_${randomHex(16)}`;
export const generateNodeId = (): string => `n_${randomHex(16)}`;

/** Detail and relationship IDs only need to be unique within a single map. */
export const generateDetailId = (prefix: 'lnk' | 'att'): string => `${prefix}_${randomHex(6)}`;
export const generateRelationshipId = (): string => `rel_${randomHex(6)}`;
