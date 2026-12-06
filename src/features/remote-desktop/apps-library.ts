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
