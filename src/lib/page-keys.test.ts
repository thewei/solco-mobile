import { describe, expect, it } from 'vitest';

import { PAGE_DOWN, PAGE_UP } from './page-keys';

describe('page keys', () => {
  it('uses the xterm PgUp / PgDn sequences', () => {
    expect(PAGE_UP).toBe('\u001b[5~');
    expect(PAGE_DOWN).toBe('\u001b[6~');
  });
});
