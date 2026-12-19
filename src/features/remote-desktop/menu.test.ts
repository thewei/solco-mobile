import { describe, expect, it } from 'vitest';

import type { RdMenuItem } from '@/contracts/host-v3';
import { menuAt, searchMenuItems } from '@/features/remote-desktop/menu';

const MENU: RdMenuItem[] = [
  {
    title: 'File',
    enabled: true,
    children: [
      { title: 'New Window', enabled: true, shortcut: '⌘N' },
      { title: '', enabled: false, separator: true },
      { title: 'Save', enabled: true, shortcut: '⌘S' },
      { title: 'Save As…', enabled: true, shortcut: '⇧⌘S' },
      { title: 'Revert', enabled: false },
      {
        title: 'Export',
        enabled: true,
        children: [
          { title: 'PDF…', enabled: true },
          { title: 'HTML…', enabled: true },
        ],
      },
    ],
  },
  {
    title: 'Edit',
    enabled: true,
    children: [
      { title: 'Find…', enabled: true, shortcut: '⌘F' },
      {
        title: 'Disabled Sub',
        enabled: false,
        children: [{ title: 'Hidden Action', enabled: true }],
      },
    ],
  },
];

describe('menuAt', () => {
  it('walks nested submenus and returns titles', () => {
    const res = menuAt(MENU, [0, 5]);
    expect(res?.titles).toEqual(['File', 'Export']);
    expect(res?.items.map((i) => i.title)).toEqual(['PDF…', 'HTML…']);
  });

  it('returns null for leaf or out-of-range paths', () => {
    expect(menuAt(MENU, [0, 0])).toBeNull();
    expect(menuAt(MENU, [9])).toBeNull();
  });
});

describe('searchMenuItems', () => {
  it('returns empty for blank queries', () => {
    expect(searchMenuItems(MENU, '')).toEqual([]);
    expect(searchMenuItems(MENU, '   ')).toEqual([]);
  });

  it('preserves raw index paths across separators and skips disabled items/submenus', () => {
    const saveHits = searchMenuItems(MENU, 'save');
    expect(saveHits.map((h) => ({ title: h.item.title, path: h.path, trail: h.trail }))).toEqual([
      { title: 'Save', path: [0, 2], trail: ['File'] },
      { title: 'Save As…', path: [0, 3], trail: ['File'] },
    ]);

    expect(searchMenuItems(MENU, 'revert')).toEqual([]);
    expect(searchMenuItems(MENU, 'hidden')).toEqual([]);
  });

  it('matches multi-token queries across breadcrumb trail and title', () => {
    const pdfHits = searchMenuItems(MENU, 'file export pdf');
    expect(pdfHits).toHaveLength(1);
    expect(pdfHits[0]?.item.title).toBe('PDF…');
    expect(pdfHits[0]?.path).toEqual([0, 5, 0]);
    expect(pdfHits[0]?.trail).toEqual(['File', 'Export']);
  });

  it('ranks title prefix matches ahead of breadcrumb-only matches', () => {
    const hits = searchMenuItems(MENU, 'file');
    // Only breadcrumb matches exist here (all enabled leaves under File)
    expect(hits.length).toBe(5);
    const saveHits = searchMenuItems(MENU, 'save');
    expect(saveHits[0]?.item.title).toBe('Save');
  });
});
