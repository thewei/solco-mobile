// [INPUT]: measured or estimated widths of a row of chips at each fidelity level, and the room the row has.
// [OUTPUT]: `fitChips` (which level every chip takes so the row fits), `estimateTextWidth` (text width without a native
//           measure pass), `chipRoom` (what a toolbar can give its chips) and the `ChipLevel` / `ChipWidths` types.
// [POS]: Pure responsive core shared by every phone toolbar that must not push its right-hand buttons off screen (the
//        Composer's Model / Thinking chips first). Twin of solco `internal/nativeui/responsive.go` fitChips: same
//        algorithm, same tests, so the phone and the desktop shed labels in the same order.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

/** How much of a chip is drawn: its label in full, a shortened label, or only its glyph. */
export type ChipLevel = 'full' | 'short' | 'icon';

export interface ChipWidths {
  full: number;
  short: number;
  icon: number;
}

const ORDER: readonly ChipLevel[] = ['full', 'short', 'icon'];

function widthAt(chip: ChipWidths, level: number): number {
  return chip[ORDER[Math.min(level, ORDER.length - 1)] ?? 'icon'];
}

/** The next level index that actually saves width, or -1 when the chip cannot shrink further. */
function nextLevel(chip: ChipWidths, from: number): number {
  const current = widthAt(chip, from);
  for (let i = from + 1; i < ORDER.length; i += 1) {
    if (widthAt(chip, i) < current) return i;
  }
  return -1;
}

/**
 * Choose a level per chip so the row, with `gap` between chips, fits `avail`. Everything starts `full`; the widest
 * chip that can still shrink steps down one level at a time until the row fits or every chip is an icon. Widest-first
 * keeps a long model name from starving the small chips; ties degrade left to right, so the result is deterministic.
 */
export function fitChips(avail: number, gap: number, chips: readonly ChipWidths[]): ChipLevel[] {
  const levels = chips.map(() => 0);
  const total = (): number =>
    chips.reduce((sum, chip, i) => sum + widthAt(chip, levels[i] ?? 0), 0) + gap * Math.max(chips.length - 1, 0);
  while (total() > avail) {
    let pick = -1;
    let widest = -1;
    chips.forEach((chip, i) => {
      if (nextLevel(chip, levels[i] ?? 0) < 0) return;
      const w = widthAt(chip, levels[i] ?? 0);
      if (w > widest) {
        pick = i;
        widest = w;
      }
    });
    const chip = chips[pick];
    if (pick < 0 || !chip) break;
    levels[pick] = nextLevel(chip, levels[pick] ?? 0);
  }
  return levels.map((l) => ORDER[l] ?? 'icon');
}

/** The room a toolbar can give its chips: its width less the clusters that stay put and the gaps between clusters. Never negative. */
export function chipRoom(barWidth: number, leadingWidth: number, trailingWidth: number, clusterGap: number): number {
  return Math.max(barWidth - leadingWidth - trailingWidth - 2 * clusterGap, 0);
}

/** Wide glyphs (CJK, full-width forms, emoji) take about a full em; Latin text in DM Sans about 0.58 em. */
function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0x1f300 && code <= 0x1faff)
  );
}

/** Text width at `fontSize` without a native measure pass: an estimate that errs slightly wide so chips never clip. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (isWide(code)) em += 1.02;
    else if (ch === ' ') em += 0.3;
    else if (/[A-Z0-9]/.test(ch)) em += 0.64;
    else em += 0.58;
  }
  return Math.ceil(em * fontSize);
}
