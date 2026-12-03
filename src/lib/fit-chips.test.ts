import { describe, expect, it } from 'vitest';

import { chipRoom, estimateTextWidth, fitChips, type ChipWidths } from './fit-chips';

const model: ChipWidths = { full: 120, short: 70, icon: 30 };
const effort: ChipWidths = { full: 60, short: 60, icon: 24 }; // no short form

describe('fitChips', () => {
  it('keeps everything full when there is room', () => {
    expect(fitChips(400, 4, [model, effort])).toEqual(['full', 'full']);
  });

  it('degrades the widest chip first', () => {
    // 184 wanted, 150 available: the wide model gives first (full -> short).
    expect(fitChips(150, 4, [model, effort])).toEqual(['short', 'full']);
    // 70 + 4 + 60 = 134 > 100: model goes to icon (30 + 4 + 60 = 94 fits).
    expect(fitChips(100, 4, [model, effort])).toEqual(['icon', 'full']);
  });

  it('ends with icons rather than looping when nothing fits', () => {
    expect(fitChips(10, 4, [model, effort])).toEqual(['icon', 'icon']);
  });

  it('skips a level that saves nothing', () => {
    expect(fitChips(30, 4, [effort])).toEqual(['icon']);
  });

  it('handles a lone chip and an empty row', () => {
    expect(fitChips(40, 4, [model])).toEqual(['icon']);
    expect(fitChips(0, 4, [])).toEqual([]);
  });
});

describe('chipRoom', () => {
  it('subtracts the fixed clusters and never goes negative', () => {
    expect(chipRoom(300, 40, 120, 6)).toBe(128);
    expect(chipRoom(100, 60, 60, 6)).toBe(0);
  });
});

describe('estimateTextWidth', () => {
  it('counts CJK as a full em and Latin narrower', () => {
    expect(estimateTextWidth('思考', 12)).toBeGreaterThan(estimateTextWidth('ab', 12));
    expect(estimateTextWidth('', 12)).toBe(0);
  });

  it('errs wide, never narrow, for a typical model name', () => {
    // "claude-sonnet-4-5" at 12pt measures about 100pt in DM Sans.
    expect(estimateTextWidth('claude-sonnet-4-5', 12)).toBeGreaterThanOrEqual(100);
  });
});
