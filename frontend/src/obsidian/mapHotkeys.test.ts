import { describe, expect, it } from 'vitest';
import { isMapHotkey } from './mapHotkeys';

const press = (key: string, modifiers: Partial<KeyboardEvent> = {}) =>
  isMapHotkey({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...modifiers } as KeyboardEvent);

describe('isMapHotkey', () => {
  it('claims the keys that the map uses', () => {
    expect(press('F2')).toBe(true);
    expect(press('e', { ctrlKey: true })).toBe(true);
    expect(press('Enter', { metaKey: true })).toBe(true);
    expect(press('L', { ctrlKey: true, shiftKey: true })).toBe(true);
  });

  it('leaves Obsidian its own keys', () => {
    expect(press('e')).toBe(false);
    expect(press('p', { ctrlKey: true })).toBe(false);
    expect(press('1', { ctrlKey: true })).toBe(false);
    expect(press('F', { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(press('Enter', { ctrlKey: true, altKey: true })).toBe(false);
  });
});
