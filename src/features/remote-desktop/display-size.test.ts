import { describe, expect, it } from 'vitest';

import type { RdViewport } from '@/contracts/host-v3';
import { DISPLAY_SIZES, MAX_STAGE_WIDTH, parseDisplaySize, phoneWidth, stageScalePercent, stageWidthFor } from './display-size';

const phone: RdViewport = { w: 390, h: 844, scale: 3, insets: { top: 47, bottom: 34, left: 0, right: 0 } };
const tablet: RdViewport = { w: 1194, h: 834, scale: 2, insets: { top: 24, bottom: 20, left: 0, right: 0 } };

describe('display size', () => {
  it('asks the phone\'s own width by default: one point per point is the largest text a phone can get', () => {
    expect(phoneWidth(phone)).toBe(390);
    expect(stageWidthFor('phone', phone)).toBe(390);
    expect(stageScalePercent(phone, stageWidthFor('phone', phone))).toBe(100);
  });

  it('widens only as far as the app forced, never narrower than the phone', () => {
    expect(stageWidthFor('phone', phone, 501)).toBe(501); // the app would not go below 501 pt
    expect(stageWidthFor('phone', phone, 200)).toBe(390); // narrower than the phone is not asked: text would be too big
    expect(stageWidthFor('phone', phone, 1500)).toBe(MAX_STAGE_WIDTH);
  });

  it('the fixed tiers are taken as they are — the manual override — up to the Stage', () => {
    expect(stageWidthFor('larger', phone)).toBe(DISPLAY_SIZES.larger);
    expect(stageWidthFor('default', phone)).toBe(DISPLAY_SIZES.default);
    expect(stageWidthFor('more', phone)).toBe(DISPLAY_SIZES.more);
    expect(stageWidthFor('larger', tablet)).toBe(1194);
    expect(stageWidthFor('more', { ...tablet, w: 3000 })).toBe(MAX_STAGE_WIDTH);
  });

  it('says what the picture is really shown at, the percentage the phone prints', () => {
    expect(stageScalePercent(phone, 640)).toBe(61);
    expect(stageScalePercent(phone, 390)).toBe(100);
    expect(stageScalePercent(phone, 0)).toBe(100);
  });

  it('an unknown stored value is the default; every tier parses back', () => {
    for (const size of ['phone', 'larger', 'default', 'more'] as const) expect(parseDisplaySize(size)).toBe(size);
    expect(parseDisplaySize('x')).toBe('phone');
    expect(parseDisplaySize(undefined)).toBe('phone');
  });
});
