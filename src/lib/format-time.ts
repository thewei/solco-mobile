// [INPUT]: epoch millisecond timestamps and caller-provided `now` (pure, no ambient clock).
// [OUTPUT]: unified relative-time and short-duration formatters shared across host-card, quota, git, and pane models.
// [POS]: single source of truth for relative time formatting in solco-mobile.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Jan 2026" */
export function formatDateShort(ms: number): string {
  const date = new Date(ms);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Relative age with "ago" suffix: "just now", "5 min ago", "3 h ago", "2 d ago"
 * (falling back to `formatDateShort` when `dateAfterDays` is set and exceeded).
 */
export function formatAgo(
  thenMs: number,
  now: number,
  opts?: { dateAfterDays?: number; justNowSeconds?: number; round?: boolean },
): string {
  const justNowSeconds = opts?.justNowSeconds ?? 60;
  const seconds = Math.max(0, opts?.round ? Math.floor((now - thenMs) / 1000) : Math.round((now - thenMs) / 1000));
  if (seconds < justNowSeconds) return 'just now';
  const minutes = opts?.round ? Math.round(seconds / 60) : Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = opts?.round ? Math.round(minutes / 60) : Math.floor(minutes / 60);
  if (opts?.dateAfterDays === undefined || hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < opts.dateAfterDays) return `${days} d ago`;
  return formatDateShort(thenMs);
}

/** Compact age without suffix: `<1m`, `5m`, `3h` (under 48 h), `2d`; empty while unknown. */
export function formatAgoShort(thenMs: number | undefined, now: number): string {
  if (!thenMs) return '';
  const minutes = Math.floor(Math.max(0, now - thenMs) / MINUTE);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** "2h 14m", "45m", "3d 4h" — a short duration/countdown; "…" when unknown or non-positive. */
export function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '…';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(minutes, 1)}m`;
}

/** "12m ago" / "2h 14m ago" — how old a reading is; "just now" under a minute; null when absent. */
export function formatAge(atMs: number | undefined, now: number): string | null {
  if (!atMs) return null;
  const age = now - atMs;
  if (age < MINUTE) return 'just now';
  return `${formatDurationShort(age)} ago`;
}
