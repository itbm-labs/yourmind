import { expect, it } from 'vitest';
import { formatFileSize } from './format';

it('formats file sizes', () => {
  expect([undefined, 0, 1023, 1536, 5 * 1024 * 1024].map((n) => formatFileSize(n))).toEqual([
    '0 B',
    '0 B',
    '1023 B',
    '1.5 KB',
    '5.0 MB',
  ]);
});
