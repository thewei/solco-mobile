import { describe, expect, it } from 'vitest';

import type { RdApp, RdWindow } from '@/contracts/host-v3';
import { allApps, appWindows, runningApps } from './apps-library';

const win = (id: string, app: string, bundleId: string, onScreen = true): RdWindow => ({ id, app, bundleId, x: 0, y: 0, width: 500, height: 400, onScreen });
const app = (name: string, extra: Partial<RdApp> = {}): RdApp => ({ bundleId: `com.x.${name}`, name, running: true, ...extra });

describe('runningApps', () => {
  it('groups the windows under their app, in the order the Mac listed them', () => {
    const list = runningApps([win('1', 'Notes', 'com.apple.Notes'), win('2', 'Safari', 'com.apple.Safari'), win('3', 'Notes', 'com.apple.Notes', false)]);
    expect(list.map((r) => r.app)).toEqual(['Notes', 'Safari']);
    expect(list[0]!.windows.map((w) => w.id)).toEqual(['1', '3']);
  });

  it('is empty when nothing is open', () => {
    expect(runningApps([])).toEqual([]);
  });

  it('keeps an app whose window name the list has no bundle id for, under its name', () => {
    const noBundle: RdWindow = { id: '9', app: 'Mystery', x: 0, y: 0, width: 100, height: 100, onScreen: true };
    expect(runningApps([win('1', 'Notes', 'com.apple.Notes'), noBundle]).map((r) => r.key)).toEqual(['com.apple.Notes', 'Mystery']);
  });
});

describe('allApps', () => {
  it('sorts by the Latin spelling, so a Chinese name falls where its pinyin does', () => {
    const list = allApps([app('备忘录', { pinyin: 'bei wang lu' }), app('Safari', { pinyin: 'safari' }), app('Chrome', { pinyin: 'chrome' })]);
    expect(list.map((a) => a.name)).toEqual(['备忘录', 'Chrome', 'Safari']);
  });

  it('falls back to the name when the Mac sent no spelling', () => {
    expect(allApps([app('Zed'), app('Arc')]).map((a) => a.name)).toEqual(['Arc', 'Zed']);
  });
});

describe('appWindows', () => {
  it('puts the window that is on screen first', () => {
    const [notes] = runningApps([win('1', 'Notes', 'com.apple.Notes', false), win('2', 'Notes', 'com.apple.Notes')]);
    expect(appWindows(notes!).map((w) => w.id)).toEqual(['2', '1']);
  });
});
