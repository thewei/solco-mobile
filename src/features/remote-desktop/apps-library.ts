// [INPUT]: the Mac's window list and installed-app list.
// [OUTPUT]: `runningApps` (each running app with every window of its own, in the Mac's front-to-back order) and
//           `allApps` (every app, sorted the way a phone sorts them: by the Latin spelling, so Chinese names fall in
//           alphabetically).
// [POS]: The pure model of the Apps page's two shelves, after Snug's App library (2026-11-16): "Running" is the phone's
//        home screen — a card per app, its windows under it — and "All" is the icon grid of everything installed.
//        Nothing here keeps or logs a title.
// [PROTOCOL]: 变更时更新此头部
import type { RdApp, RdWindow } from '@/contracts/host-v3';

export interface RunningApp {
  /** The bundle id, or the app name when the Mac did not send one (a window of an app missing from the list). */
  key: string;
  app: string;
  bundleId?: string;
  windows: RdWindow[];
}

/**
 * One entry per app that has at least one window, its windows in the order the Mac listed them (on-screen ones first,
 * front to back), so the app at the front of the screen is the first card. An app whose windows are all on another
 * Space still counts as running (Snug finds those too).
 */
export function runningApps(windows: readonly RdWindow[]): RunningApp[] {
  const byKey = new Map<string, RunningApp>();
  for (const w of windows) {
    const key = w.bundleId ?? w.app;
    const entry = byKey.get(key) ?? { key, app: w.app, bundleId: w.bundleId, windows: [] };
    entry.windows.push(w);
    if (!byKey.has(key)) byKey.set(key, entry);
  }
  return [...byKey.values()];
}

/** Every installed app, sorted by its Latin spelling then its name (the Mac sends `pinyin` for a Chinese name). */
export function allApps(apps: readonly RdApp[]): RdApp[] {
  const key = (a: RdApp) => (a.pinyin ?? a.name).toLowerCase();
  return [...apps].sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));
}

/** The windows of one app, front to back — the window that is on screen first. */
export function appWindows(running: RunningApp): RdWindow[] {
  return [...running.windows].sort((a, b) => Number(b.onScreen) - Number(a.onScreen));
}

/**
 * Keeps the running list in the order it is showing while a finger may be on it (Snug's rule): an app that is still there
 * keeps its place with its new windows, a new app joins at the end, one that closed leaves. The next time the page is
 * opened the list is sorted fresh — a card that jumps under a thumb is a wrong tap.
 */
export function keepRunningOrder(shown: readonly RunningApp[], fresh: readonly RunningApp[]): RunningApp[] {
  const latest = new Map(fresh.map((r) => [r.key, r] as const));
  const kept = shown.flatMap((old) => {
    const next = latest.get(old.key);
    return next ? [next] : [];
  });
  const known = new Set(shown.map((r) => r.key));
  return [...kept, ...fresh.filter((r) => !known.has(r.key))];
}

/**
 * Splits running apps into Snug-aligned sections: the currently active app (if any), pinned apps, and the rest.
 * Preserves the caller's relative order within each bucket.
 */
export function splitRunningApps(
  running: readonly RunningApp[],
  currentBundleId: string | undefined,
  pinnedApps: readonly string[],
): { current: RunningApp | null; pinned: RunningApp[]; others: RunningApp[] } {
  const pinSet = new Set(pinnedApps);
  let current: RunningApp | null = null;
  const pinned: RunningApp[] = [];
  const others: RunningApp[] = [];
  for (const r of running) {
    if (currentBundleId && r.bundleId === currentBundleId && current === null) {
      current = r;
    } else if (r.bundleId && pinSet.has(r.bundleId)) {
      pinned.push(r);
    } else {
      others.push(r);
    }
  }
  return { current, pinned, others };
}

/** Windows shown per app before collapsing behind an expand row (2 rows of 2 columns). */
export const DEFAULT_VISIBLE_WINDOWS = 4;
/** Window cards per horizontal row in Running and search-hit views. */
export const WINDOW_COLS = 2;
/** App icons per horizontal row in the All tab grid. */
export const GRID_COLS = 4;

/** Flattened, virtualizable row model for the Apps page FlatList. */
export type AppListRow =
  | { key: string; kind: 'shelf'; title: string; count: string }
  | { key: string; kind: 'appHeader'; running: RunningApp; firstWindowId: string; windowCount: number }
  | { key: string; kind: 'windowPair'; items: RdWindow[]; appKey: string }
  | { key: string; kind: 'appExpand'; appKey: string; appName: string; expanded: boolean; hiddenCount: number }
  | { key: string; kind: 'appOffscreen'; appKey: string; appName: string }
  | { key: string; kind: 'grid'; apps: RdApp[] }
  | { key: string; kind: 'hits'; items: RdWindow[] }
  | { key: string; kind: 'searchApp'; app: RdApp };

/** Fixed heights per row kind so FlatList can compute exact offsets via getItemLayout without layout thrash. */
export const APP_ROW_HEIGHT: Record<AppListRow['kind'], number> = {
  shelf: 24,
  appHeader: 40,
  windowPair: 168,
  appExpand: 36,
  appOffscreen: 38,
  grid: 88,
  hits: 168,
  searchApp: 56,
};

export interface RowLayout {
  length: number;
  offset: number;
}

/** Pre-computes O(1) getItemLayout offsets for every row in a flattened AppListRow array. */
export function computeRowLayouts(rows: readonly AppListRow[], gap: number, paddingTop: number): RowLayout[] {
  const out: RowLayout[] = new Array(rows.length);
  let offset = paddingTop;
  for (let i = 0; i < rows.length; i++) {
    const length = APP_ROW_HEIGHT[rows[i]!.kind];
    out[i] = { length, offset };
    offset += length + gap;
  }
  return out;
}

/** Emits a running app as a header row followed by 2-column windowPair rows (and optional collapse/offscreen rows). */
function pushRunningAppRows(rows: AppListRow[], r: RunningApp, expandedApps: ReadonlySet<string>, full: boolean): void {
  const wins = appWindows(r);
  if (wins.length === 0) return;
  rows.push({ key: `hdr-${r.key}`, kind: 'appHeader', running: r, firstWindowId: wins[0]!.id, windowCount: wins.length });
  const expanded = expandedApps.has(r.key);
  const shown = expanded || wins.length <= DEFAULT_VISIBLE_WINDOWS ? wins : wins.slice(0, DEFAULT_VISIBLE_WINDOWS);
  for (let i = 0; i < shown.length; i += WINDOW_COLS) {
    const pair = shown.slice(i, i + WINDOW_COLS);
    rows.push({ key: `wp-${r.key}-${pair.map((w) => w.id).join('_')}`, kind: 'windowPair', items: pair, appKey: r.key });
  }
  if (wins.length > DEFAULT_VISIBLE_WINDOWS) {
    rows.push({
      key: `exp-${r.key}`,
      kind: 'appExpand',
      appKey: r.key,
      appName: r.app,
      expanded,
      hiddenCount: wins.length - DEFAULT_VISIBLE_WINDOWS,
    });
  }
  if (full && wins.every((w) => !w.onScreen)) {
    rows.push({ key: `off-${r.key}`, kind: 'appOffscreen', appKey: r.key, appName: r.app });
  }
}

/**
 * Builds the flat virtualized row list for the Apps page:
 * - Running: app header + 2-column window pairs (collapsed after 4 windows unless expanded).
 * - All: 4-column installed-app icon grid.
 * - Searching: flat 2-column window hits + matching apps.
 */
export function buildAppRows(opts: {
  running: readonly RunningApp[];
  apps: readonly RdApp[];
  hits?: { windows: RdWindow[]; apps: RdApp[] } | null;
  tab: 'running' | 'all';
  currentBundleId: string | undefined;
  pinnedApps: readonly string[];
  expandedApps: ReadonlySet<string>;
  full: boolean;
}): AppListRow[] {
  const { running, apps, hits, tab, currentBundleId, pinnedApps, expandedApps, full } = opts;
  const rows: AppListRow[] = [];
  if (hits) {
    if (hits.windows.length > 0) {
      rows.push({ key: 'shelf-hits', kind: 'shelf', title: 'Windows', count: String(hits.windows.length) });
      for (let i = 0; i < hits.windows.length; i += WINDOW_COLS) {
        const pair = hits.windows.slice(i, i + WINDOW_COLS);
        rows.push({ key: `hits-${pair.map((w) => w.id).join('_')}`, kind: 'hits', items: pair });
      }
    }
    if (hits.apps.length > 0) {
      rows.push({ key: 'shelf-apps', kind: 'shelf', title: 'Applications', count: String(hits.apps.length) });
      for (const a of hits.apps) rows.push({ key: `a-${a.bundleId}`, kind: 'searchApp', app: a });
    }
    return rows;
  }
  if (tab === 'running') {
    const { current, pinned, others } = splitRunningApps(running, currentBundleId, pinnedApps);
    const hasGroups = current !== null || pinned.length > 0;
    if (current) {
      rows.push({ key: 'shelf-current', kind: 'shelf', title: 'Current app', count: '' });
      pushRunningAppRows(rows, current, expandedApps, full);
    }
    if (pinned.length > 0) {
      rows.push({ key: 'shelf-pinned', kind: 'shelf', title: 'Pinned', count: String(pinned.length) });
      for (const r of pinned) pushRunningAppRows(rows, r, expandedApps, full);
    }
    if (others.length > 0) {
      if (hasGroups) rows.push({ key: 'shelf-others', kind: 'shelf', title: 'Other apps', count: String(others.length) });
      for (const r of others) pushRunningAppRows(rows, r, expandedApps, full);
    }
    return rows;
  }
  rows.push({ key: 'shelf-all', kind: 'shelf', title: 'All applications', count: String(apps.length) });
  for (let i = 0; i < apps.length; i += GRID_COLS) {
    rows.push({ key: `grid-${i}`, kind: 'grid', apps: apps.slice(i, i + GRID_COLS) });
  }
  return rows;
}
