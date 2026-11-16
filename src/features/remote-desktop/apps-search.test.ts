import { describe, expect, it } from 'vitest';

import type { RdApp, RdWindow } from '@/contracts/host-v3';
import { searchCatalog, windowTag } from './apps-search';

const win = (id: string, app: string, title = '', extra: Partial<RdWindow> = {}): RdWindow => ({ id, app, bundleId: `com.x.${app.toLowerCase()}`, title, x: 0, y: 0, width: 500, height: 400, onScreen: true, ...extra });
const app = (name: string, running = false): RdApp => ({ bundleId: `com.x.${name.toLowerCase()}`, name, running });

const windows = [win('1', 'Notes', 'Sprint 47'), win('2', 'Safari', 'Docs — Café'), win('3', 'Notes', 'Reading list')];
const apps = [app('Notes', true), app('Safari', true), app('Notion'), app('Keynote'), app('Maps', true), app('Numbers')];

describe('searchCatalog', () => {
  it('shows every open window and offers nothing to open while the box is empty', () => {
    const r = searchCatalog(windows, apps, '  ');
    expect(r.windows.map((w) => w.id)).toEqual(['1', '2', '3']);
    expect(r.apps).toEqual([]);
  });

  it('matches windows by app name or title, and apps that have no window yet', () => {
    const r = searchCatalog(windows, apps, 'no');
    expect(r.windows.map((w) => w.id)).toEqual(['1', '3']); // Notes
    expect(r.apps.map((a) => a.name)).toEqual(['Notion', 'Keynote']); // starts-with before inside
  });

  it('never offers an app that already has a window in the list', () => {
    expect(searchCatalog(windows, apps, 'notes').apps).toEqual([]);
  });

  it('finds a running app that has no window, running ones first among equals', () => {
    const r = searchCatalog(windows, apps, 'm');
    expect(r.apps.map((a) => a.name)).toEqual(['Maps', 'Numbers']);
  });

  it('ignores case and accents', () => {
    expect(searchCatalog(windows, apps, 'CAFE').windows.map((w) => w.id)).toEqual(['2']);
    expect(searchCatalog([win('9', 'Mail', 'Résumé')], [], 'resume').windows).toHaveLength(1);
  });

  it('matches the start of a later word before the middle of one', () => {
    const r = searchCatalog([], [app('Final Cut'), app('Cutter'), app('Scutwork')], 'cut');
    expect(r.apps.map((a) => a.name)).toEqual(['Cutter', 'Final Cut', 'Scutwork']);
  });

  it('caps the offered apps', () => {
    const many = Array.from({ length: 80 }, (_, i) => app(`Tool ${i}`));
    expect(searchCatalog([], many, 'tool', 30).apps).toHaveLength(30);
  });

  it('finds a Chinese app name typed in Latin letters: initials, full spelling, or run together', () => {
    const chinese: RdApp[] = [
      { bundleId: 'com.apple.Notes', name: '备忘录', running: true, pinyin: 'bei wang lu', initials: 'bwl' },
      { bundleId: 'com.tencent.xinWeChat', name: '微信', running: true, pinyin: 'wei xin', initials: 'wx' },
    ];
    expect(searchCatalog([], chinese, 'bwl').apps.map((a) => a.name)).toEqual(['备忘录']);
    expect(searchCatalog([], chinese, 'bei wang').apps.map((a) => a.name)).toEqual(['备忘录']);
    expect(searchCatalog([], chinese, 'beiwanglu').apps.map((a) => a.name)).toEqual(['备忘录']);
    expect(searchCatalog([], chinese, 'wx').apps.map((a) => a.name)).toEqual(['微信']);
    expect(searchCatalog([], chinese, 'bw').apps.map((a) => a.name)).toEqual(['备忘录']); // a prefix of the initials
  });

  it("finds a window of a Chinese app through its app's keys", () => {
    const w: RdWindow = { ...win('7', '备忘录', '购物清单'), bundleId: 'com.apple.Notes' };
    const listed: RdApp = { bundleId: 'com.apple.Notes', name: '备忘录', running: true, pinyin: 'bei wang lu', initials: 'bwl' };
    expect(searchCatalog([w], [listed], 'bwl').windows.map((x) => x.id)).toEqual(['7']);
    expect(searchCatalog([w], [listed], '购物').windows.map((x) => x.id)).toEqual(['7']);
    expect(searchCatalog([w], [listed], 'bwl').apps).toEqual([]); // it has a window: nothing to open
  });
});

describe('windowTag', () => {
  it('names a window that cannot be controlled yet', () => {
    expect(windowTag({ onScreen: true })).toBeNull();
    expect(windowTag({ onScreen: false })).toBe('Other Space');
    expect(windowTag({ onScreen: false, minimized: true })).toBe('Minimized');
  });
});
