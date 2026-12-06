// [INPUT]: bundleId -> base64 PNG app icons returned by the Mac during Remote Desktop sessions.
// [OUTPUT]: IconCache (in-memory LRU, bounded) and sharedIconCache used across sessions of the same app run.
// [POS]: Keeps app icons instant when re-entering Remote Desktop or switching back to Apps, without ever
//        writing Mac screen/app metadata to disk or logging it.
// [PROTOCOL]: 变更时更新此头部
export const MAX_CACHED_ICONS = 96;

export class IconCache {
  private map = new Map<string, string>();
  constructor(private readonly maxEntries = MAX_CACHED_ICONS) {}

  get(bundleId: string): string | undefined {
    const hit = this.map.get(bundleId);
    if (hit === undefined) return undefined;
    // Touch LRU order.
    this.map.delete(bundleId);
    this.map.set(bundleId, hit);
    return hit;
  }

  set(bundleId: string, png: string): void {
    if (!bundleId || !png) return;
    if (this.map.has(bundleId)) this.map.delete(bundleId);
    else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(bundleId, png);
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.map) out[k] = v;
    return out;
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export const sharedIconCache = new IconCache();
