import type { RdMenuItem } from '@/contracts/host-v3';

export interface MenuSearchHit {
  item: RdMenuItem;
  /** Exact index path (separators included) accepted by `window.menu.invoke`. */
  path: number[];
  /** Ancestor submenu titles leading to this leaf item (e.g. `['File', 'Export']`). */
  trail: string[];
}

/** The submenu a path of indices points at, and the titles walked through ([] = the bar itself). */
export function menuAt(items: RdMenuItem[], path: number[]): { items: RdMenuItem[]; titles: string[] } | null {
  let level = items;
  const titles: string[] = [];
  for (const i of path) {
    const item = level[i];
    if (!item?.children) return null;
    titles.push(item.title);
    level = item.children;
  }
  return { items: level, titles };
}

/**
 * Flatten and search enabled leaf items across an app's menu tree.
 * Preserves raw array indices (including separators) so tapping a result invokes
 * the exact `window.menu.invoke` path in one tap. Titles stay in memory only.
 */
export function searchMenuItems(items: RdMenuItem[], query: string, limit = 40): MenuSearchHit[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [];

  const scored: { hit: MenuSearchHit; rank: number }[] = [];

  const walk = (level: RdMenuItem[], path: number[], trail: string[]) => {
    for (let i = 0; i < level.length; i++) {
      const item = level[i];
      if (!item || item.separator || !item.enabled) continue;
      const nextPath = [...path, i];
      if (item.children !== undefined) {
        walk(item.children, nextPath, [...trail, item.title]);
        continue;
      }
      const titleLower = item.title.toLowerCase();
      const fullLower = trail.length > 0 ? `${trail.join(' ').toLowerCase()} ${titleLower}` : titleLower;
      if (!tokens.every((t) => fullLower.includes(t))) continue;

      const joinedQuery = tokens.join(' ');
      let rank = 2;
      if (titleLower.startsWith(joinedQuery)) rank = 0;
      else if (tokens.every((t) => titleLower.includes(t))) rank = 1;
      scored.push({ hit: { item, path: nextPath, trail }, rank });
    }
  };

  walk(items, [], []);
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, limit).map((s) => s.hit);
}
