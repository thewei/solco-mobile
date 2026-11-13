import type { RdMenuItem } from '@/contracts/host-v3';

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
