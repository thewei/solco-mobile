// [INPUT]: none.
// [OUTPUT]: PAGE_UP / PAGE_DOWN (the xterm key sequences Herdr has no named key for).
// [POS]: Literal PgUp / PgDn input for the terminal key row (Herdr `send_keys` has no named PageUp/PageDown).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
export const PAGE_UP = '\x1b[5~';
export const PAGE_DOWN = '\x1b[6~';
