// [INPUT]: the Mac's window list, its installed-app list and what the user typed.
// [OUTPUT]: `searchCatalog` — the windows to show (all open ones, or those whose app name or title matches) and the
//           applications to offer to open (matching apps that have no window yet).
// [POS]: The pure model of the Apps page (window mode). Matching is case- and diacritic-insensitive and takes the
//        search keys the Mac sends (2026-11-16): a Chinese name typed on a Latin keyboard finds it — "bwl" for 备忘录,
//        "bei wang lu", "beiwanglu". A word that starts the name ranks above one inside it. Nothing here keeps or logs
//        a title.
// [PROTOCOL]: 变更时更新此头部
import type { RdApp, RdWindow } from '@/contracts/host-v3';

export interface CatalogResult {
  windows: RdWindow[];
  /** Apps with no window of their own in the list: running without one, or not running. */
  apps: RdApp[];
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const squash = (text: string): string => text.replace(/\s+/gu, '');

interface PrecomputedKey {
  squashed: string[];
  tokens: string[];
  initials: string;
}

/** Pre-computes normalized spellings, word tokens, and initials once per snapshot instead of per keystroke. */
function buildKey(name: string, pinyin?: string, initials?: string): PrecomputedKey {
  const words = [name, pinyin ?? ''].map(fold).filter(Boolean);
  const squashed = words.map(squash);
  const tokens: string[] = [];
  for (const w of words) {
    for (const part of w.split(/[\s\-_.]+/u)) {
      if (part) tokens.push(part);
    }
  }
  return { squashed, tokens, initials: squash(fold(initials ?? '')) };
}

/** 0 = the spelling starts with the query (or so do the initials), 1 = a word of it does, 2 = somewhere inside, null = no match. */
function rankPrecomputed(key: PrecomputedKey, query: string): number | null {
  if (key.initials && key.initials.startsWith(query)) return 0;
  for (const s of key.squashed) if (s.startsWith(query)) return 0;
  for (const part of key.tokens) if (part.startsWith(query)) return 1;
  for (const s of key.squashed) if (s.includes(query)) return 2;
  return null;
}

export interface CatalogSearchIndex {
  search(rawQuery: string, limitApps?: number): CatalogResult;
}

/**
 * Builds a pre-normalized search index for the current windows and apps snapshot.
 * Normalizing NFD/diacritics and splitting tokens once per snapshot makes every keystroke an O(N) string scan
 * with zero Unicode normalization overhead.
 */
export function createCatalogSearchIndex(windows: readonly RdWindow[], apps: readonly RdApp[]): CatalogSearchIndex {
  const withWindow = new Set<string>();
  for (const w of windows) if (w.bundleId) withWindow.add(w.bundleId);

  const byBundle = new Map<string, { app: RdApp; key: PrecomputedKey }>();
  const freeApps: { app: RdApp; key: PrecomputedKey }[] = [];
  for (const a of apps) {
    const entry = { app: a, key: buildKey(a.name, a.pinyin, a.initials) };
    byBundle.set(a.bundleId, entry);
    if (!withWindow.has(a.bundleId)) freeApps.push(entry);
  }

  const indexedWindows = windows.map((w) => {
    const appEntry = w.bundleId ? byBundle.get(w.bundleId) : undefined;
    const appKey = appEntry ? appEntry.key : buildKey(w.app);
    const titleKey = w.title ? buildKey(w.title) : null;
    return { w, appKey, titleKey };
  });

  return {
    search(rawQuery: string, limitApps = 30): CatalogResult {
      const query = squash(fold(rawQuery.trim()));
      if (!query) return { windows: [...windows], apps: [] };
      const winHits: { w: RdWindow; r: number }[] = [];
      for (const item of indexedWindows) {
        const rApp = rankPrecomputed(item.appKey, query);
        const rTitle = item.titleKey ? rankPrecomputed(item.titleKey, query) : null;
        const r = rApp !== null && rTitle !== null ? Math.min(rApp, rTitle) : (rApp ?? rTitle);
        if (r !== null) winHits.push({ w: item.w, r });
      }
      winHits.sort((a, b) => a.r - b.r);

      const appHits: { a: RdApp; r: number }[] = [];
      for (const item of freeApps) {
        const r = rankPrecomputed(item.key, query);
        if (r !== null) appHits.push({ a: item.app, r });
      }
      appHits.sort((x, y) => x.r - y.r || Number(y.a.running) - Number(x.a.running) || x.a.name.localeCompare(y.a.name));

      return {
        windows: winHits.map((x) => x.w),
        apps: appHits.slice(0, limitApps).map((x) => x.a),
      };
    },
  };
}

export function searchCatalog(windows: readonly RdWindow[], apps: readonly RdApp[], rawQuery: string, limitApps = 30): CatalogResult {
  return createCatalogSearchIndex(windows, apps).search(rawQuery, limitApps);
}

/** The tag a card carries when its window cannot be controlled right away. */
export function windowTag(w: Pick<RdWindow, 'onScreen' | 'minimized'>): string | null {
  if (w.minimized) return 'Minimized';
  return w.onScreen ? null : 'Other Space';
}

/** Why a launch ended without a window, in words a person can act on. */
export const OPEN_FAILURE_COPY: Record<string, { title: (app: string) => string; body: string }> = {
  no_window: { title: (a) => `${a} opened, but no window showed up`, body: 'It may be waiting for a sign-in or permission dialog on the Mac, or it lives in the menu bar only.' },
  not_found: { title: (a) => `${a} is not installed on the Mac`, body: 'It may have been moved or removed since the list was made.' },
  permission: { title: () => 'The Mac needs a permission first', body: 'Allow Screen Recording for Solco in System Settings ▸ Privacy & Security, then try again.' },
  launch: { title: (a) => `${a} would not start`, body: 'The Mac refused to launch it. Try opening it on the Mac once.' },
  no_new_window: { title: (a) => `${a} cannot open a new window`, body: 'Its menu bar has no New Window item, so the Mac has nothing to press. Open it on the Mac instead.' },
  failed: { title: (a) => `Could not open ${a}`, body: 'Something went wrong on the Mac. Try again.' },
};

export const GONE_COPY: Record<string, (app: string) => string> = {
  closed: (a) => `${a} was closed on the Mac`,
  app_quit: (a) => `${a} was quit on the Mac`,
  minimized: (a) => `${a} was minimized on the Mac`,
  hidden: (a) => `${a} was hidden on the Mac`,
};
