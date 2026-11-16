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

/** Spellings an app answers to: its name, the Latin spelling and the initials the Mac sent. */
function keys(name: string, pinyin?: string, initials?: string): { words: string[]; initials: string } {
  const words = [name, pinyin ?? ''].map(fold).filter(Boolean);
  return { words, initials: squash(fold(initials ?? '')) };
}

/** 0 = the spelling starts with the query (or so do the initials), 1 = a word of it does, 2 = somewhere inside, null = no match. */
function rank(key: ReturnType<typeof keys>, query: string): number | null {
  if (key.initials && key.initials.startsWith(query)) return 0;
  if (key.words.some((w) => squash(w).startsWith(query))) return 0;
  if (key.words.some((w) => w.split(/[\s\-_.]+/u).some((part) => part.startsWith(query)))) return 1;
  if (key.words.some((w) => squash(w).includes(query))) return 2;
  return null;
}

export function searchCatalog(windows: readonly RdWindow[], apps: readonly RdApp[], rawQuery: string, limitApps = 30): CatalogResult {
  const query = squash(fold(rawQuery.trim()));
  const withWindow = new Set(windows.map((w) => w.bundleId).filter((b): b is string => !!b));
  const free = apps.filter((a) => !withWindow.has(a.bundleId));
  if (!query) return { windows: [...windows], apps: [] };
  // A window carries no keys of its own; it answers to its app's name, spellings and initials.
  const byBundle = new Map(apps.map((a) => [a.bundleId, a]));
  const winRank = (w: RdWindow): number => {
    const a = w.bundleId ? byBundle.get(w.bundleId) : undefined;
    return Math.min(rank(keys(w.app, a?.pinyin, a?.initials), query) ?? 9, rank(keys(w.title ?? ''), query) ?? 9);
  };
  const wins = windows
    .map((w) => ({ w, r: winRank(w) }))
    .filter((x) => x.r < 9)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.w);
  const found = free
    .map((a) => ({ a, r: rank(keys(a.name, a.pinyin, a.initials), query) }))
    .filter((x): x is { a: RdApp; r: number } => x.r !== null)
    .sort((x, y) => x.r - y.r || Number(y.a.running) - Number(x.a.running) || x.a.name.localeCompare(y.a.name))
    .slice(0, limitApps)
    .map((x) => x.a);
  return { windows: wins, apps: found };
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
