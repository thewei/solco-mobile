import { describe, expect, it } from 'vitest';

import type { RdViewport } from '@/contracts/host-v3';
import { DISPLAY_SIZES, MAX_STAGE_WIDTH, parseDisplaySize, stageScalePercent, stageWidthFor } from './display-size';

const phone: RdViewport = { w: 390, h: 844, scale: 3, insets: { top: 47, bottom: 34, left: 0, right: 0 } };
const tablet: RdViewport = { w: 1194, h: 834, scale: 2, insets: { top: 24, bottom: 20, left: 0, right: 0 } };

describe('display size', () => {
  it('asks the tier width on a phone, never narrower than the screen on a tablet, never wider than the Stage', () => {
    expect(stageWidthFor('larger', phone)).toBe(DISPLAY_SIZES.larger);
    expect(stageWidthFor('default', phone)).toBe(640);
    expect(stageWidthFor('more', phone)).toBe(960);
    expect(stageWidthFor('larger', tablet)).toBe(1194);
    expect(stageWidthFor('more', { ...tablet, w: 3000 })).toBe(MAX_STAGE_WIDTH);
  });

  it('says what the picture is really shown at, the percentage the phone prints', () => {
    expect(stageScalePercent(phone, 640)).toBe(61);
    expect(stageScalePercent(phone, 390)).toBe(100);
    expect(stageScalePercent(phone, 0)).toBe(100);
  });

  it('an unknown stored value is the default', () => {
    expect(parseDisplaySize('more')).toBe('more');
    expect(parseDisplaySize('x')).toBe('default');
    expect(parseDisplaySize(undefined)).toBe('default');
  });
});
