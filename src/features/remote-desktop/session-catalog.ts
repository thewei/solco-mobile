// [INPUT]: Mac window/app catalog messages, optional cross-session IconCache, and a host sink for wire requests & snapshot updates.
// [OUTPUT]: sameWindows(), sameApps(), and SessionCatalogController (icon subscription/cache + thumbnail O(1) LRU/SWR cache).
// [POS]: Pure catalog & asset-cache module extracted from session.ts so RdSession stays focused on connection lifecycle.
// [PROTOCOL]: 变更时更新此头部
import type { RdApp, RdWindow } from '@/contracts/host-v3';
import type { IconCache } from './icon-cache';

/** Thumbnails kept at once: a screenful and a little more (O(1) Map LRU). */
export const THUMB_CACHE = 24;
/** Re-use a cached thumbnail without re-requesting from the Mac while it is this fresh. */
export const THUMB_STALE_MS = 8_000;

export function sameWindows(a: RdWindow[] | null, b: RdWindow[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    if (
      x.id !== y.id ||
      x.app !== y.app ||
      x.bundleId !== y.bundleId ||
      x.title !== y.title ||
      x.x !== y.x ||
      x.y !== y.y ||
      x.width !== y.width ||
      x.height !== y.height ||
      x.onScreen !== y.onScreen ||
      x.minimized !== y.minimized
    ) {
      return false;
    }
  }
  return true;
}

export function sameApps(a: RdApp[] | null, b: RdApp[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    if (x.bundleId !== y.bundleId || x.name !== y.name || x.running !== y.running || x.pinyin !== y.pinyin || x.initials !== y.initials) {
      return false;
    }
  }
  return true;
}

export interface SessionCatalogHost {
  now(): number;
  iconCache?: IconCache;
  getIcons(): Record<string, string>;
  setIcons(icons: Record<string, string>): void;
  getThumbs(): Record<string, string>;
  setThumbs(thumbs: Record<string, string>): void;
  sendAppIconGet(bundleId: string): void;
  sendWindowThumbGet(windowId: string, maxWidth?: number): void;
}

export class SessionCatalogController {
  private iconAsked = new Set<string>();
  private thumbAsked = new Set<string>();
  private thumbLru = new Map<string, { jpeg: string; at: number }>();
  private thumbListeners = new Map<string, Set<() => void>>();
  private iconListeners = new Map<string, Set<() => void>>();

  constructor(private readonly host: SessionCatalogHost) {}

  reset(): void {
    this.iconAsked.clear();
    this.thumbAsked.clear();
    this.thumbLru.clear();
  }

  clearThumbs(): void {
    this.thumbLru.clear();
  }

  subscribeIcon(bundleId: string, fn: () => void): () => void {
    let set = this.iconListeners.get(bundleId);
    if (!set) {
      set = new Set();
      this.iconListeners.set(bundleId, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) this.iconListeners.delete(bundleId);
    };
  }

  getIcon(bundleId: string): string | undefined {
    return this.host.getIcons()[bundleId];
  }

  private notifyIcon(bundleId: string): void {
    const set = this.iconListeners.get(bundleId);
    if (!set) return;
    for (const fn of set) fn();
  }

  subscribeThumb(windowId: string, fn: () => void): () => void {
    let set = this.thumbListeners.get(windowId);
    if (!set) {
      set = new Set();
      this.thumbListeners.set(windowId, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) this.thumbListeners.delete(windowId);
    };
  }

  getThumb(windowId: string): string | undefined {
    return this.host.getThumbs()[windowId];
  }

  private notifyThumb(windowId: string): void {
    const set = this.thumbListeners.get(windowId);
    if (!set) return;
    for (const fn of set) fn();
  }

  /** One app icon, asked for once per session (hits the cross-session in-memory cache first). */
  requestIcon(bundleId: string): void {
    const icons = this.host.getIcons();
    if (this.iconAsked.has(bundleId) || bundleId in icons) return;
    const cached = this.host.iconCache?.get(bundleId);
    if (cached !== undefined) {
      this.host.setIcons({ ...icons, [bundleId]: cached });
      this.notifyIcon(bundleId);
      return;
    }
    this.iconAsked.add(bundleId);
    this.host.sendAppIconGet(bundleId);
  }

  onIcon(bundleId: string, png: string): void {
    this.host.iconCache?.set(bundleId, png);
    this.host.setIcons({ ...this.host.getIcons(), [bundleId]: png });
    this.notifyIcon(bundleId);
  }

  /**
   * One window thumbnail for a row now on screen.
   * Uses Stale-While-Revalidate over an O(1) LRU cache: fresh cached thumbnails return in 0 ms;
   * stale ones stay visible while a background refresh runs at the requested card pixel width.
   */
  requestThumb(windowId: string, maxWidth?: number): void {
    if (this.thumbAsked.has(windowId)) return;
    const cached = this.thumbLru.get(windowId);
    if (cached) {
      this.thumbLru.delete(windowId);
      this.thumbLru.set(windowId, cached);
      if (this.host.now() - cached.at < THUMB_STALE_MS) return;
    }
    this.thumbAsked.add(windowId);
    this.host.sendWindowThumbGet(windowId, maxWidth);
  }

  /** Stop waiting for an in-flight thumbnail when its row scrolls away, while keeping any cached JPEG for instant scroll-back. */
  cancelThumb(windowId: string): void {
    this.thumbAsked.delete(windowId);
  }

  /** Explicitly drop a thumbnail from both in-flight tracking and the LRU cache. */
  forgetThumb(windowId: string): void {
    this.thumbAsked.delete(windowId);
    this.thumbLru.delete(windowId);
    const thumbs = this.host.getThumbs();
    if (!(windowId in thumbs)) return;
    const { [windowId]: _drop, ...rest } = thumbs;
    void _drop;
    this.host.setThumbs(rest);
    this.notifyThumb(windowId);
  }

  onThumb(windowId: string, jpeg: string): void {
    if (!this.thumbAsked.has(windowId)) return; // a row that scrolled away meanwhile is not wanted
    this.thumbAsked.delete(windowId);
    if (this.thumbLru.has(windowId)) this.thumbLru.delete(windowId);
    this.thumbLru.set(windowId, { jpeg, at: this.host.now() });
    const evicted: string[] = [];
    while (this.thumbLru.size > THUMB_CACHE) {
      const oldest = this.thumbLru.keys().next().value;
      if (oldest === undefined) break;
      this.thumbLru.delete(oldest);
      evicted.push(oldest);
    }
    const next: Record<string, string> = {};
    for (const [k, v] of this.thumbLru) next[k] = v.jpeg;
    this.host.setThumbs(next);
    this.notifyThumb(windowId);
    for (const k of evicted) this.notifyThumb(k);
  }
}
