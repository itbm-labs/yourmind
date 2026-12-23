import { describe, expect, it } from 'vitest';
import type { TreeEntry } from '../types/mindmap';
import {
  findFirstMapPath,
  getParentFolder,
  isPathInside,
  remapPathPrefix,
} from './paths';
import { extractTitleFromPath } from './schemaVersion';

const entry = (path: string, children?: TreeEntry[]): TreeEntry => ({
  name: path,
  fileName: path,
  path,
  isDir: children !== undefined,
  children,
});

describe('vault paths', () => {
  it('does not treat a folder with the same prefix as a parent', () => {
    expect(isPathInside('Work/Plan.ymind.json', 'Work')).toBe(true);
    expect(isPathInside('Work', 'Work')).toBe(true);
    expect(isPathInside('Workshop/Plan.ymind.json', 'Work')).toBe(false);
  });

  it('follows a renamed folder', () => {
    expect(remapPathPrefix('Work/a/b.ymind.json', 'Work', 'Old/Work')).toBe(
      'Old/Work/a/b.ymind.json',
    );
    expect(remapPathPrefix('Workshop/b.ymind.json', 'Work', 'Old')).toBe('Workshop/b.ymind.json');
  });

  it('splits a map path into its folder and title', () => {
    expect(getParentFolder('a/b/Plan.ymind.json')).toBe('a/b');
    expect(getParentFolder('Plan.ymind.json')).toBe('');
    expect(extractTitleFromPath('a/Plan.YMIND.json')).toBe('Plan');
    expect(extractTitleFromPath('a/Plan.ymind')).toBe('Plan');
  });

  it('finds the first map in tree order', () => {
    const tree = [entry('empty', []), entry('a', [entry('a/x.ymind.json')]), entry('y.ymind.json')];
    expect(findFirstMapPath(tree)).toBe('a/x.ymind.json');
    expect(findFirstMapPath([entry('empty', [])])).toBeNull();
  });
});
