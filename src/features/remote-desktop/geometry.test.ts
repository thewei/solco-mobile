import { describe, expect, it } from 'vitest';

import { toViewPoint, clampViewport, settleViewport, containRect, deltaToNormalized, fillHeightViewport, heightFill, IDENTITY_VIEWPORT, MAX_ZOOM, panBounds, pointsPerLayoutPixel, SHORT_FILL, toNormalized, toNormalizedClamped, zoomAt } from './geometry';

const view = { w: 800, h: 400 };
const content = { w: 1600, h: 1000 }; // 16:10 on a wide view → pillarboxed

describe('geometry', () => {
  it('letterboxes with contain', () => {
    expect(containRect(view, content)).toEqual({ x: 80, y: 0, w: 640, h: 400 });
    expect(containRect({ w: 400, h: 800 }, content)).toEqual({ x: 0, y: (800 - 250) / 2, w: 400, h: 250 });
  });

  it('maps view points into 0…1 and refuses the bars', () => {
    expect(toNormalized({ x: 400, y: 200 }, view, content)).toEqual({ x: 0.5, y: 0.5 });
    expect(toNormalized({ x: 50, y: 200 }, view, content)).toBeNull();
    expect(toNormalizedClamped({ x: 50, y: 500 }, view, content)).toEqual({ x: 0, y: 1 });
  });

  it('accounts for zoom and pan', () => {
    // 2× around the centre: the view centre still maps to the content centre
    expect(toNormalized({ x: 400, y: 200 }, view, content, { zoom: 2, panX: 0, panY: 0 })).toEqual({ x: 0.5, y: 0.5 });
    // panned right by 100 px → what was left of centre is now under the centre
    const p = toNormalized({ x: 400, y: 200 }, view, content, { zoom: 2, panX: 100, panY: 0 });
    expect(p!.x).toBeCloseTo(0.5 - 50 / 640, 6);
  });

  it('turns a pixel delta into a normalised one, shrunk by zoom', () => {
    expect(deltaToNormalized(64, 40, view, content)).toEqual({ x: 0.1, y: 0.1 });
    expect(deltaToNormalized(64, 40, view, content, { zoom: 2, panX: 0, panY: 0 })).toEqual({ x: 0.05, y: 0.05 });
  });

  it('clamps the pan so the picture keeps covering the view', () => {
    expect(clampViewport({ zoom: 2, panX: 9999, panY: -9999 }, view)).toEqual({ zoom: 2, panX: 400, panY: -200 });
    expect(clampViewport({ zoom: 0.5, panX: 30, panY: 30 }, view)).toEqual(IDENTITY_VIEWPORT);
    expect(clampViewport({ zoom: 99, panX: 0, panY: 0 }, view).zoom).toBe(MAX_ZOOM);
  });

  it('zooms about a focal point without moving the content under it', () => {
    const focal = { x: 600, y: 100 };
    const before = toNormalized(focal, view, content)!;
    const vp = zoomAt(IDENTITY_VIEWPORT, view, focal, 2);
    expect(vp.zoom).toBe(2);
    const after = toNormalized(focal, view, content, vp)!;
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('elastic zoom resists past its limits and settles back inside them', () => {
    const focal = { x: 400, y: 200 };
    // zooming out at 1×: it gives a little (resisting), never below the elastic floor
    let vp = zoomAt(IDENTITY_VIEWPORT, view, focal, 0.5, undefined, true);
    expect(vp.zoom).toBeGreaterThan(0.8);
    expect(vp.zoom).toBeLessThan(1);
    for (let i = 0; i < 20; i++) vp = zoomAt(vp, view, focal, 0.8, undefined, true);
    expect(vp.zoom).toBeGreaterThanOrEqual(0.8);
    expect(settleViewport(vp, view)).toEqual(IDENTITY_VIEWPORT);
    // a release a hair above 1× snaps to exactly 1×
    expect(settleViewport({ zoom: 1.04, panX: 5, panY: -5 }, view)).toEqual(IDENTITY_VIEWPORT);
    // a release past the maximum settles at the maximum
    const big = zoomAt({ zoom: MAX_ZOOM, panX: 0, panY: 0 }, view, focal, 1.5, undefined, true);
    expect(big.zoom).toBeGreaterThan(MAX_ZOOM);
    expect(settleViewport(big, view).zoom).toBe(MAX_ZOOM);
  });

  it('elastic pan stretches past the edge by a fraction of the travel and is capped', () => {
    const start = { zoom: 2, panX: 400, panY: 0 }; // already at the right edge (bound 400)
    const pushed = zoomAt(start, view, { x: 400, y: 200 }, 1, { x: 100, y: 0 }, true);
    expect(pushed.panX).toBeGreaterThan(400);
    expect(pushed.panX).toBeLessThan(400 + 100);
    let vp = start;
    for (let i = 0; i < 50; i++) vp = zoomAt(vp, view, { x: 400, y: 200 }, 1, { x: 100, y: 0 }, true);
    expect(vp.panX).toBeLessThanOrEqual(400 + view.w * 0.15 + 1e-6);
    // coming back moves freely
    const back = zoomAt(vp, view, { x: 400, y: 200 }, 1, { x: -30, y: 0 }, true);
    expect(back.panX).toBeCloseTo(vp.panX - 30, 6);
    expect(settleViewport(vp, view).panX).toBe(400);
  });

  it('toViewPoint inverts toNormalized, zoomed or not', () => {
    for (const vp of [IDENTITY_VIEWPORT, { zoom: 3, panX: 120, panY: -40 }]) {
      const n = { x: 0.37, y: 0.61 };
      const back = toNormalized(toViewPoint(n, view, content, vp), view, content, vp)!;
      expect(back.x).toBeCloseTo(n.x, 6);
      expect(back.y).toBeCloseTo(n.y, 6);
    }
  });

  describe('a short window (the app would not narrow to the phone)', () => {
    const phone = { w: 400, h: 800 };
    const win = { w: 640, h: 763 }; // 400 × 477 on the phone: bars above and below

    it('is short below SHORT_FILL, a full-height picture is not', () => {
      expect(heightFill(phone, win)).toBeLessThan(SHORT_FILL);
      expect(heightFill(phone, { w: 400, h: 800 })).toBe(1);
    });

    it('cannot pan along an axis it does not overflow', () => {
      expect(panBounds(1, phone, win)).toEqual({ x: 0, y: 0 });
      expect(panBounds(1.5, phone, win).y).toBe(0); // 477 × 1.5 = 715 < 800
      expect(clampViewport({ zoom: 1.5, panX: 50, panY: 200 }, phone, win).panY).toBe(0);
      // without the content the picture is taken to fill the view
      expect(panBounds(2, phone)).toEqual({ x: 200, y: 400 });
    });

    it('Fill height shows the full height from the left edge, and the pan runs along the width only', () => {
      const vp = fillHeightViewport(phone, win);
      expect(vp.zoom).toBeCloseTo(800 / (400 * (763 / 640)), 6);
      expect(vp.panY).toBe(0);
      expect(toNormalized({ x: 0, y: 400 }, phone, win, vp)!.x).toBeCloseTo(0, 6);
      expect(toNormalized({ x: 200, y: 0 }, phone, win, vp)!.y).toBeCloseTo(0, 6);
      expect(toNormalized({ x: 200, y: 799 }, phone, win, vp)!.y).toBeCloseTo(1, 2);
      // it rests where it was put (the left edge), and can be panned right to the other edge but not past it
      expect(settleViewport(vp, phone, win)).toEqual(vp);
      expect(clampViewport({ ...vp, panX: -1000 }, phone, win).panX).toBe(-vp.panX);
    });

    it('a picture that already fills the height stays at 1×', () => {
      expect(fillHeightViewport(phone, { w: 400, h: 800 })).toEqual(IDENTITY_VIEWPORT);
    });
  });
});

describe('pointsPerLayoutPixel', () => {
  it('is the picture width in Mac points over its width on screen, so a finger moves the content one to one', () => {
    const view = { w: 420, h: 900 };
    // a fitted app window 600 pt wide fills the 420 wide view: 600 / 420 points per layout pixel
    expect(pointsPerLayoutPixel(view, { w: 1200, h: 2554 }, 1, 600)).toBeCloseTo(600 / 420, 6);
    // zoomed in 2x the same finger travel covers half the points
    expect(pointsPerLayoutPixel(view, { w: 1200, h: 2554 }, 2, 600)).toBeCloseTo(600 / 840, 6);
    // the whole 1440 pt display letterboxed in the same view: 1440 / 420, not the window's scale
    expect(pointsPerLayoutPixel(view, { w: 1728, h: 1080 }, 1, 1440)).toBeCloseTo(1440 / 420, 6);
  });
});
