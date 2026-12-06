import { describe, expect, it } from 'vitest';

import { IconCache } from './icon-cache';

describe('IconCache', () => {
  it('stores, returns, and evicts least-recently-used icons', () => {
    const cache = new IconCache(2);
    cache.set('a', 'pngA');
    cache.set('b', 'pngB');
    expect(cache.get('a')).toBe('pngA'); // 'a' becomes most recently used
    cache.set('c', 'pngC'); // evicts 'b'
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe('pngA');
    expect(cache.get('c')).toBe('pngC');
    expect(cache.snapshot()).toEqual({ a: 'pngA', c: 'pngC' });
  });
});
