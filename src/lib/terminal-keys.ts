// [INPUT]: a key-row press (a key id) or a typed IME chunk, plus the sticky Ctrl/Alt state.
// [OUTPUT]: `KEY_ROW` (the one key row's content), `FN_ROW`, `ignoresMods`, `keyInput` / `composeTyped` → a `TerminalInput` for the Host (null = send the typed text as is), `isRepeatKey`.
// [POS]: Pure core of the terminal's single key row (2026-11-07: the library's own row is hidden on Android, this one stays above the keyboard).
//        Herdr's send_keys knows esc/tab/arrows/f-keys/ctrl+x/alt+x but not Home/End/PgUp/PgDn, so those go as the xterm sequences.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { PAGE_DOWN, PAGE_UP } from '@/lib/page-keys';
import type { TerminalInput } from '@/lib/terminal-protocol-v3';

export interface Mods {
  ctrl: boolean;
  alt: boolean;
}

/**
 * Sticky modifier state for mobile Ctrl/Alt keys:
 * - 'off': inactive
 * - 'armed': active for the next key press, then resets to 'off'
 * - 'locked': stays active across multiple key presses until tapped again
 */
export type ModState = 'off' | 'armed' | 'locked';

export function cycleMod(state: ModState): ModState {
  if (state === 'off') return 'armed';
  if (state === 'armed') return 'locked';
  return 'off';
}

export function consumeMod(state: ModState): ModState {
  return state === 'locked' ? 'locked' : 'off';
}

/** `toggle` swaps the row between the main keys and the F-keys; it sends nothing itself. */
export type KeyKind = 'named' | 'literal' | 'symbol' | 'mod' | 'toggle';

export interface KeyDef {
  id: string;
  label: string;
  kind: KeyKind;
}

const ESC = '\u001b';
const LITERAL: Record<string, string> = { home: `${ESC}[H`, end: `${ESC}[F`, pgup: PAGE_UP, pgdn: PAGE_DOWN };
const NO_MODS = new Set(['esc', 'tab', 'ctrl+c', 'ctrl+d', 'ctrl+l', 'ctrl+r']);
const F_KEY = /^f([1-9]|1[0-2])$/;
const REPEAT = new Set(['up', 'down', 'left', 'right', 'pgup', 'pgdn']);

export const KEY_ROW: KeyDef[] = [
  { id: 'esc', label: 'Esc', kind: 'named' },
  { id: 'tab', label: 'Tab', kind: 'named' },
  { id: 'ctrl', label: 'Ctrl', kind: 'mod' },
  { id: 'alt', label: 'Alt', kind: 'mod' },
  { id: 'ctrl+c', label: '^C', kind: 'named' },
  // The arrows come right after ^C so the first screen ends on half an arrow key: the row visibly scrolls
  // (2026-12-03: with ^D ^L ^R in between, the arrows sat off-screen behind a 3px sliver of the next key).
  { id: 'left', label: '←', kind: 'named' },
  { id: 'down', label: '↓', kind: 'named' },
  { id: 'up', label: '↑', kind: 'named' },
  { id: 'right', label: '→', kind: 'named' },
  { id: 'home', label: 'Home', kind: 'literal' },
  { id: 'end', label: 'End', kind: 'literal' },
  { id: 'pgup', label: 'PgUp', kind: 'literal' },
  { id: 'pgdn', label: 'PgDn', kind: 'literal' },
  { id: 'ctrl+d', label: '^D', kind: 'named' },
  { id: 'ctrl+l', label: '^L', kind: 'named' },
  { id: 'ctrl+r', label: '^R', kind: 'named' },
  { id: 'fn', label: 'Fn', kind: 'toggle' },
  ...['|', '/', '~', '-', '_', '\\', '`'].map((ch): KeyDef => ({ id: ch, label: ch, kind: 'symbol' })),
];

/** The F-key page of the row (htop F10, mc, nano ...): F1-F12 behind a way back to the main keys. */
export const FN_ROW: KeyDef[] = [
  { id: 'fn', label: '‹ Keys', kind: 'toggle' },
  ...Array.from({ length: 12 }, (_, i): KeyDef => ({ id: `f${i + 1}`, label: `F${i + 1}`, kind: 'named' })),
];

/** Keys that neither use nor spend the sticky Ctrl/Alt (they stay armed for the next real key). */
export function ignoresMods(id: string): boolean {
  return NO_MODS.has(id) || id in LITERAL || F_KEY.test(id);
}

/** Held arrows and paging keys repeat; everything else fires once. */
export function isRepeatKey(id: string): boolean {
  return REPEAT.has(id);
}

/** What a key-row press sends. Sticky Ctrl wins over Alt for named keys (Herdr has no ctrl+alt+x); Alt prefixes ESC on symbols. */
export function keyInput(id: string, mods: Mods): TerminalInput {
  const literal = LITERAL[id];
  if (literal !== undefined) return { text: literal };
  if (id.length === 1 && !/[a-z]/i.test(id)) return { text: mods.alt ? ESC + id : id };
  if (NO_MODS.has(id) || F_KEY.test(id)) return { keys: [id] };
  if (mods.ctrl) return { keys: [`ctrl+${id}`] };
  if (mods.alt) return { keys: [`alt+${id}`] };
  return { keys: [id] };
}

/**
 * A chunk typed on the keyboard while Ctrl/Alt is armed becomes the chord. Only single characters compose (an IME
 * commit such as a CJK phrase is never a chord); null = nothing armed or not composable, send the text unchanged.
 */
export function composeTyped(data: string, mods: Mods): TerminalInput | null {
  if ((!mods.ctrl && !mods.alt) || [...data].length !== 1) return null;
  const lower = data.toLowerCase();
  if (mods.ctrl) {
    if (!mods.alt && lower >= 'a' && lower <= 'z') return { keys: [`ctrl+${lower}`] };
    const code = data === ' ' ? 0x40 : data === '/' ? 0x5f : data.toUpperCase().charCodeAt(0);
    if (code < 0x40 || code > 0x5f) return null;
    const control = String.fromCharCode(code - 0x40);
    return { text: mods.alt ? ESC + control : control };
  }
  return { text: ESC + data };
}

/**
 * Normalizes clipboard text for terminal paste: converts CRLF/CR to LF and
 * strips NUL/ESC control characters (keeping tab and newline) so pasted text
 * cannot inject stray escape sequences.
 */
export function normalizePasteText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/**
 * Prepares clipboard or multiline composer text for Host `input` messages:
 * normalizes CRLF/CR to LF and strips stray NUL/ESC control characters.
 * Bracketed-paste framing is intentionally left to Host/Herdr (`pane.send_input`
 * / `coreDeliverLine`) so multiline text is never double-bracketed or rejected
 * by herdr-core's ESC guard.
 */
export function encodeTerminalPaste(raw: string): string {
  return normalizePasteText(raw);
}

/** Tracks estimated scrollback offset (lines above live bottom) for takeover scrolling. */
export function nextScrollOffset(current: number, deltaLines: number): number {
  return Math.max(0, current + deltaLines);
}

/** Counts logical lines in a normalized composer draft (0 when empty). */
export function countDraftLines(draft: string): number {
  if (draft === '') return 0;
  return draft.split('\n').length;
}

/** True once the draft spans more than one line, so Return inserts a newline instead of submitting. */
export function isMultilineDraft(draft: string): boolean {
  return draft.includes('\n');
}

/** Cycles through recent command indices (-1 -> 0 -> 1 -> ... -> 0); returns -1 when empty. */
export function nextRecentIndex(current: number, count: number): number {
  if (count <= 0) return -1;
  return current < 0 || current + 1 >= count ? 0 : current + 1;
}

const HARDWARE_KEY_MAP: Record<string, string> = {
  Escape: 'esc',
  Tab: 'tab',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pgup',
  PageDown: 'pgdn',
};

/**
 * Maps a hardware/Bluetooth keyboard key press from the composer TextInput to a
 * terminal key sequence. Escape always forwards; Tab, arrows, and navigation
 * keys forward when the composer draft is empty so shell history and completion
 * work naturally with an external keyboard without breaking text editing.
 */
export function hardwareKeyInput(key: string, mods: Mods, draftEmpty: boolean): TerminalInput | null {
  const mapped = HARDWARE_KEY_MAP[key];
  if (!mapped) return null;
  if (mapped !== 'esc' && !draftEmpty) return null;
  return keyInput(mapped, mods);
}
