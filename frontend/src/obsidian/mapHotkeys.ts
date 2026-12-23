/** Ctrl/Cmd keys that the map uses. */
const MOD_KEYS = new Set(['b', 'd', 'e', 'f', 'i', 'y', 'z', '.', '0', '-', '=', '+', 'enter']);
const MOD_SHIFT_KEYS = new Set(['l', 'o', 'z', '+']);

/**
 * True for a key that Obsidian must leave to the map. Obsidian gives a key to its own hotkeys
 * first, and those stop the event even if the command does nothing in a map: Ctrl+E, for example,
 * switches a note to its reading view. Keys that work across all tabs, such as Ctrl+1, stay with
 * Obsidian.
 */
export function isMapHotkey(e: KeyboardEvent): boolean {
  if (e.altKey) return false;
  if (!e.ctrlKey && !e.metaKey) return e.key === 'F2' && !e.shiftKey;
  return (e.shiftKey ? MOD_SHIFT_KEYS : MOD_KEYS).has(e.key.toLowerCase());
}
