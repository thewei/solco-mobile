import { describe, expect, it } from 'vitest';

import type { RdApp, RdWindow } from '@/contracts/host-v3';
import { APP_ROW_HEIGHT, allApps, appWindows, buildAppRows, computeRowLayouts, keepRunningOrder, runningApps, splitRunningApps } from './apps-library';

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

describe('keepRunningOrder', () => {
  const notes = { key: 'com.apple.Notes', app: 'Notes', bundleId: 'com.apple.Notes', windows: [win('1', 'Notes', 'com.apple.Notes')] };
  const safari = { key: 'com.apple.Safari', app: 'Safari', bundleId: 'com.apple.Safari', windows: [win('2', 'Safari', 'com.apple.Safari')] };
  const mail = { key: 'com.apple.mail', app: 'Mail', bundleId: 'com.apple.mail', windows: [win('3', 'Mail', 'com.apple.mail')] };

  it('keeps a card where it was, however the Mac now orders them', () => {
    const fresh = [{ ...mail, windows: [...mail.windows, win('4', 'Mail', 'com.apple.mail')] }, safari, notes];
    expect(keepRunningOrder([notes, safari], fresh).map((r) => r.app)).toEqual(['Notes', 'Safari', 'Mail']);
    expect(keepRunningOrder([notes, safari], fresh)[0]!.windows).toHaveLength(1);
  });

  it('drops an app that closed and puts a new one at the end', () => {
    expect(keepRunningOrder([notes, safari], [safari, mail]).map((r) => r.app)).toEqual(['Safari', 'Mail']);
  });
});

describe('splitRunningApps', () => {
  const notes = { key: 'com.apple.Notes', app: 'Notes', bundleId: 'com.apple.Notes', windows: [win('1', 'Notes', 'com.apple.Notes')] };
  const safari = { key: 'com.apple.Safari', app: 'Safari', bundleId: 'com.apple.Safari', windows: [win('2', 'Safari', 'com.apple.Safari')] };
  const mail = { key: 'com.apple.mail', app: 'Mail', bundleId: 'com.apple.mail', windows: [win('3', 'Mail', 'com.apple.mail')] };

  it('separates current app, pinned apps, and others without duplicating the current app', () => {
    const out = splitRunningApps([notes, safari, mail], 'com.apple.Safari', ['com.apple.Safari', 'com.apple.mail']);
    expect(out.current?.app).toBe('Safari');
    expect(out.pinned.map((r) => r.app)).toEqual(['Mail']);
    expect(out.others.map((r) => r.app)).toEqual(['Notes']);
  });
});

describe('buildAppRows', () => {
  it('chunks multi-window apps into 2-column windowPair rows instead of cramming into one row', () => {
    const chromeWins = [
      win('1', 'Chrome', 'com.google.Chrome'),
      win('2', 'Chrome', 'com.google.Chrome'),
      win('3', 'Chrome', 'com.google.Chrome'),
    ];
    const rows = buildAppRows({
      running: runningApps(chromeWins),
      apps: [],
      tab: 'running',
      currentBundleId: undefined,
      pinnedApps: [],
      expandedApps: new Set(),
      full: true,
    });
    expect(rows.map((r) => r.kind)).toEqual(['appHeader', 'windowPair', 'windowPair']);
    const pairs = rows.filter((r) => r.kind === 'windowPair');
    expect(pairs[0]!.items.map((w) => w.id)).toEqual(['1', '2']);
    expect(pairs[1]!.items.map((w) => w.id)).toEqual(['3']);
  });

  it('collapses apps with more than 4 windows by default and expands when requested', () => {
    const wins = Array.from({ length: 7 }, (_, i) => win(`w${i + 1}`, 'Code', 'com.microsoft.VSCode'));
    const running = runningApps(wins);
    const collapsed = buildAppRows({
      running,
      apps: [],
      tab: 'running',
      currentBundleId: undefined,
      pinnedApps: [],
      expandedApps: new Set(),
      full: true,
    });
    expect(collapsed.map((r) => r.kind)).toEqual(['appHeader', 'windowPair', 'windowPair', 'appExpand']);
    const expandRow = collapsed.find((r) => r.kind === 'appExpand');
    expect(expandRow?.hiddenCount).toBe(3);
    expect(expandRow?.expanded).toBe(false);

    const expanded = buildAppRows({
      running,
      apps: [],
      tab: 'running',
      currentBundleId: undefined,
      pinnedApps: [],
      expandedApps: new Set(['com.microsoft.VSCode']),
      full: true,
    });
    expect(expanded.map((r) => r.kind)).toEqual(['appHeader', 'windowPair', 'windowPair', 'windowPair', 'windowPair', 'appExpand']);
    expect(expanded.filter((r) => r.kind === 'windowPair').map((r) => r.items.length)).toEqual([2, 2, 2, 1]);
    expect(expanded.find((r) => r.kind === 'appExpand')?.expanded).toBe(true);
  });

  it('computes exact monotonic getItemLayout offsets', () => {
    const rows = buildAppRows({
      running: runningApps([win('1', 'Notes', 'com.apple.Notes'), win('2', 'Notes', 'com.apple.Notes'), win('3', 'Notes', 'com.apple.Notes')]),
      apps: [],
      tab: 'running',
      currentBundleId: undefined,
      pinnedApps: [],
      expandedApps: new Set(),
      full: true,
    });
    const layouts = computeRowLayouts(rows, 10, 12);
    expect(layouts).toEqual([
      { length: APP_ROW_HEIGHT.appHeader, offset: 12 },
      { length: APP_ROW_HEIGHT.windowPair, offset: 12 + APP_ROW_HEIGHT.appHeader + 10 },
      { length: APP_ROW_HEIGHT.windowPair, offset: 12 + APP_ROW_HEIGHT.appHeader + 10 + APP_ROW_HEIGHT.windowPair + 10 },
    ]);
  });
});
