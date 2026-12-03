import { describe, expect, it } from 'vitest';

import { composeTyped, consumeMod, countDraftLines, cycleMod, encodeTerminalPaste, FN_ROW, hardwareKeyInput, ignoresMods, isMultilineDraft, isRepeatKey, KEY_ROW, keyInput, nextRecentIndex, nextScrollOffset, normalizePasteText } from './terminal-keys';

const none = { ctrl: false, alt: false };

describe('terminal key row', () => {
  it('sends the named keys Herdr knows and the xterm sequences it does not', () => {
    expect(keyInput('up', none)).toEqual({ keys: ['up'] });
    expect(keyInput('esc', none)).toEqual({ keys: ['esc'] });
    expect(keyInput('home', none)).toEqual({ text: '\u001b[H' });
    expect(keyInput('end', none)).toEqual({ text: '\u001b[F' });
    expect(keyInput('pgup', none)).toEqual({ text: '\u001b[5~' });
    expect(keyInput('pgdn', none)).toEqual({ text: '\u001b[6~' });
  });

  it('puts the arrows right after ^C so the first screen ends on half an arrow key', () => {
    const ids = KEY_ROW.map((key) => key.id);
    expect(ids.slice(ids.indexOf('ctrl+c') + 1, ids.indexOf('ctrl+c') + 5)).toEqual(['left', 'down', 'up', 'right']);
  });

  it('sends F1-F12 as Herdr key names and never spends the sticky modifiers on them', () => {
    expect(keyInput('f10', { ctrl: true, alt: true })).toEqual({ keys: ['f10'] });
    expect(FN_ROW.map((key) => key.id)).toEqual(['fn', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)]);
    expect(['f1', 'f12', 'esc', 'home', 'pgdn'].every(ignoresMods)).toBe(true);
    expect(['up', 'a', '|', 'ctrl'].some(ignoresMods)).toBe(false);
    expect(ignoresMods('f13')).toBe(false);
    expect(KEY_ROW.filter((key) => key.kind === 'toggle').map((key) => key.id)).toEqual(['fn']);
  });

  it('applies the sticky modifiers to arrows and symbols, never to Esc/Tab/^C', () => {
    expect(keyInput('left', { ctrl: true, alt: false })).toEqual({ keys: ['ctrl+left'] });
    expect(keyInput('left', { ctrl: false, alt: true })).toEqual({ keys: ['alt+left'] });
    expect(keyInput('left', { ctrl: true, alt: true })).toEqual({ keys: ['ctrl+left'] });
    expect(keyInput('|', none)).toEqual({ text: '|' });
    expect(keyInput('/', { ctrl: false, alt: true })).toEqual({ text: '\u001b/' });
    expect(keyInput('esc', { ctrl: true, alt: true })).toEqual({ keys: ['esc'] });
    expect(keyInput('ctrl+c', { ctrl: true, alt: false })).toEqual({ keys: ['ctrl+c'] });
  });

  it('turns a typed letter into a chord only while a modifier is armed', () => {
    expect(composeTyped('c', none)).toBeNull();
    expect(composeTyped('C', { ctrl: true, alt: false })).toEqual({ keys: ['ctrl+c'] });
    expect(composeTyped('b', { ctrl: false, alt: true })).toEqual({ text: '\u001bb' });
    expect(composeTyped('[', { ctrl: true, alt: false })).toEqual({ text: '\u001b' });
    expect(composeTyped(' ', { ctrl: true, alt: false })).toEqual({ text: '\u0000' });
    expect(composeTyped('d', { ctrl: true, alt: true })).toEqual({ text: '\u001b\u0004' });
  });

  it('never composes an IME phrase or an uncomposable character', () => {
    expect(composeTyped('你好', { ctrl: true, alt: false })).toBeNull();
    expect(composeTyped('1', { ctrl: true, alt: false })).toBeNull();
    expect(composeTyped('é', { ctrl: false, alt: false })).toBeNull();
  });

  it('repeats only arrows and paging, and the row carries the two sticky modifiers once', () => {
    expect(['up', 'down', 'left', 'right', 'pgup', 'pgdn'].every(isRepeatKey)).toBe(true);
    expect(['esc', 'tab', 'home', 'end', '|'].some(isRepeatKey)).toBe(false);
    expect(KEY_ROW.filter((key) => key.kind === 'mod').map((key) => key.id)).toEqual(['ctrl', 'alt']);
    expect(new Set(KEY_ROW.map((key) => key.id)).size).toBe(KEY_ROW.length);
  });

  it('normalizes CRLF/control chars for safe Host paste without client-side double bracketing', () => {
    expect(normalizePasteText('echo 1\r\necho 2\r\u001b[31mhi\u0000')).toBe('echo 1\necho 2\n[31mhi');
    expect(encodeTerminalPaste('ls -la')).toBe('ls -la');
    expect(encodeTerminalPaste('echo 1\r\necho 2')).toBe('echo 1\necho 2');
    expect(nextScrollOffset(0, 12)).toBe(12);
    expect(nextScrollOffset(12, -20)).toBe(0);
    expect(ignoresMods('ctrl+d')).toBe(true);
    expect(ignoresMods('ctrl+l')).toBe(true);
    expect(ignoresMods('ctrl+r')).toBe(true);
    expect(cycleMod('off')).toBe('armed');
    expect(cycleMod('armed')).toBe('locked');
    expect(cycleMod('locked')).toBe('off');
    expect(consumeMod('armed')).toBe('off');
    expect(consumeMod('locked')).toBe('locked');
    expect(hardwareKeyInput('Escape', none, false)).toEqual({ keys: ['esc'] });
    expect(hardwareKeyInput('ArrowUp', none, true)).toEqual({ keys: ['up'] });
    expect(hardwareKeyInput('ArrowUp', none, false)).toBeNull();
    expect(hardwareKeyInput('Tab', none, true)).toEqual({ keys: ['tab'] });
    expect(hardwareKeyInput('Tab', none, false)).toBeNull();
    expect(hardwareKeyInput('PageUp', none, true)).toEqual({ text: '\u001b[5~' });
    expect(hardwareKeyInput('a', none, true)).toBeNull();
  });

  it('counts draft lines, detects multiline drafts, and cycles recent command indices', () => {
    expect(countDraftLines('')).toBe(0);
    expect(countDraftLines('ls -la')).toBe(1);
    expect(countDraftLines('a\nb\nc')).toBe(3);
    expect(isMultilineDraft('')).toBe(false);
    expect(isMultilineDraft('ls -la')).toBe(false);
    expect(isMultilineDraft('a\nb')).toBe(true);
    expect(nextRecentIndex(-1, 0)).toBe(-1);
    expect(nextRecentIndex(-1, 3)).toBe(0);
    expect(nextRecentIndex(0, 3)).toBe(1);
    expect(nextRecentIndex(2, 3)).toBe(0);
  });
});
