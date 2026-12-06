import { describe, expect, it } from 'vitest';

import { clampViewport, IDENTITY_VIEWPORT, toViewPoint, zoomAt, type Viewport } from './geometry';
import { FULL_REGION, nextNativeRequest, nextRegionRequest, regionCovers, regionNearEdge, regionRenderTerms, regionRenderViewport, REGION_MIN_ZOOM, requestRegion, visibleRegion, type Region } from './region';

/** The frame the Mac would encode for a block: the block's pixel aspect, any scale. */
const frameOf = (r: Region, k = 0.8) => ({ w: r.w * 1600 * k, h: r.h * 1000 * k });

const view = { w: 800, h: 400 };
const content = { w: 1600, h: 1000 }; // pillarboxed on this view
const tall = { w: 400, h: 800 }; // letterboxed (bars above and below)

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe('regionRenderViewport', () => {
  it('is the viewport itself for the full region', () => {
    const vp: Viewport = { zoom: 2.5, panX: -40, panY: 12 };
    expect(regionRenderViewport(vp, view, content, FULL_REGION, content)).toEqual(vp);
  });

  it('puts every point of the block where the full picture would put it', () => {
    const cases: [Viewport, Region][] = [
      [{ zoom: 3, panX: 0, panY: 0 }, { x: 0.3, y: 0.3, w: 0.4, h: 0.4 }],
      [{ zoom: 2, panX: 90, panY: -30 }, { x: 0.1, y: 0.2, w: 0.7, h: 0.5 }],
      [{ zoom: 5, panX: -200, panY: 60 }, { x: 0.55, y: 0.05, w: 0.25, h: 0.9 }],
    ];
    for (const size of [view, tall]) {
      for (const [vp, region] of cases) {
        const draw = regionRenderViewport(vp, size, content, region, frameOf(region));
        for (const f of [{ x: 0, y: 0 }, { x: 1, y: 0.25 }, { x: 0.5, y: 0.5 }, { x: 0.2, y: 1 }]) {
          // frame point f is the full-content point R + f·s
          const n = { x: region.x + f.x * region.w, y: region.y + f.y * region.h };
          const want = toViewPoint(n, size, content, vp);
          const got = toViewPoint(f, size, frameOf(region), draw);
          near(got.x, want.x);
          near(got.y, want.y);
        }
      }
    }
  });
});

describe('requestRegion', () => {
  it('asks for nothing below the zoom where it helps', () => {
    expect(requestRegion(view, content, IDENTITY_VIEWPORT)).toBeNull();
    expect(requestRegion(view, content, { zoom: REGION_MIN_ZOOM - 0.05, panX: 0, panY: 0 })).toBeNull();
  });

  it('asks for the block the view shows, with a margin, and that block covers the view', () => {
    const vp = clampViewport({ zoom: 3, panX: 0, panY: 0 }, view, content);
    const r = requestRegion(view, content, vp)!;
    expect(r).not.toBeNull();
    expect(r.w).toBeLessThanOrEqual(0.6 + 1e-9);
    expect(r.h).toBeLessThanOrEqual(0.6 + 1e-9);
    expect(r.w).toBeGreaterThan(visibleRegion(view, content, vp).w);
    expect(regionCovers(r, view, content, vp)).toBe(true);
    // a square inside the content
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(r.y + r.h).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('follows the pan and stays inside the content at the corners', () => {
    const base = { zoom: 4, panX: 0, panY: 0 };
    const left = requestRegion(view, content, clampViewport({ ...base, panX: 1e6, panY: 1e6 }, view, content))!;
    const right = requestRegion(view, content, clampViewport({ ...base, panX: -1e6, panY: -1e6 }, view, content))!;
    expect(left.x).toBe(0);
    expect(left.y).toBe(0);
    near(right.x + right.w, 1);
    near(right.y + right.h, 1);
    expect(regionCovers(left, view, content, clampViewport({ ...base, panX: 1e6, panY: 1e6 }, view, content))).toBe(true);
    expect(regionCovers(right, view, content, clampViewport({ ...base, panX: -1e6, panY: -1e6 }, view, content))).toBe(true);
  });

  it('works on a letterboxed view too', () => {
    const vp = clampViewport({ zoom: 3, panX: 0, panY: 0 }, tall, content);
    const r = requestRegion(tall, content, vp)!;
    expect(r).not.toBeNull();
    expect(regionCovers(r, tall, content, vp)).toBe(true);
  });

  it('keeps asking for the same block while a pinch stays inside one size step', () => {
    let vp: Viewport = clampViewport({ zoom: 3, panX: 0, panY: 0 }, view, content);
    const a = requestRegion(view, content, vp)!;
    vp = zoomAt(vp, view, { x: 400, y: 200 }, 1.01, { x: 0, y: 0 }, false, content);
    const b = requestRegion(view, content, vp)!;
    expect(b.w).toBe(a.w);
    expect(b.h).toBe(a.h);
  });

  it('biases the margin ahead of pan velocity while still covering the visible viewport', () => {
    const vp = clampViewport({ zoom: 3, panX: 0, panY: 0 }, view, content);
    const sym = requestRegion(view, content, vp)!;
    // Negative panX moves the picture left, revealing content to the right (+x).
    const aheadRight = requestRegion(view, content, vp, { x: -0.6, y: 0 })!;
    expect(aheadRight.x).toBeGreaterThan(sym.x);
    expect(regionCovers(aheadRight, view, content, vp)).toBe(true);
    const aheadLeft = requestRegion(view, content, vp, { x: 0.6, y: 0 })!;
    expect(aheadLeft.x).toBeLessThan(sym.x);
    expect(regionCovers(aheadLeft, view, content, vp)).toBe(true);
  });

  it('is null when the block (view plus margin) would be almost the whole picture, a real block once it is clearly smaller', () => {
    const sq = { w: 800, h: 800 };
    expect(requestRegion(sq, sq, { zoom: 1.3, panX: 0, panY: 0 })).toBeNull(); // 1/1.3 · 1.4 > 0.95
    const r = requestRegion(sq, sq, { zoom: 2, panX: 0, panY: 0 })!;
    expect(r).not.toBeNull();
    expect(r.w).toBeLessThan(0.95);
  });

  it('on a portrait phone a wide picture asks for a tall narrow block, not a square', () => {
    // the picture fills the width and is short; zoomed 4×, the view shows a quarter of the width and most of the height
    const vp = clampViewport({ zoom: 4, panX: 0, panY: 0 }, tall, content);
    const r = requestRegion(tall, content, vp)!;
    expect(r.w).toBeLessThan(0.4);
    expect(r.h).toBeGreaterThan(r.w * 1.5);
  });
});

describe('regionCovers', () => {
  it('turns false once a pan drags the view past the block', () => {
    const vp = clampViewport({ zoom: 4, panX: 0, panY: 0 }, view, content);
    const r = requestRegion(view, content, vp)!;
    expect(regionCovers(r, view, content, vp)).toBe(true);
    expect(regionCovers(r, view, content, clampViewport({ ...vp, panX: vp.panX + 250 }, view, content))).toBe(false);
  });

  it('is true for the full region at any zoom', () => {
    expect(regionCovers(FULL_REGION, view, content, { zoom: 5, panX: 100, panY: -50 })).toBe(true);
  });
});

describe('nextRegionRequest', () => {
  const zoomed = (z: number, panX = 0, panY = 0, size = view) => clampViewport({ zoom: z, panX, panY }, size, content);

  it('asks for a block when zoomed in on the whole picture, and leaves a zoomed-out picture alone', () => {
    expect(nextRegionRequest(view, content, IDENTITY_VIEWPORT, null)).toBeUndefined();
    const r = nextRegionRequest(view, content, zoomed(3), null);
    expect(r).not.toBeNull();
    expect(r).not.toBeUndefined();
  });

  it('asks for the whole picture again once the zoom falls below the threshold', () => {
    const confirmed = requestRegion(view, content, zoomed(3))!;
    expect(nextRegionRequest(view, content, IDENTITY_VIEWPORT, confirmed)).toBeNull();
  });

  it('keeps the confirmed block while it still covers the view and is about the right size', () => {
    const vp = zoomed(3);
    const confirmed = requestRegion(view, content, vp)!;
    expect(nextRegionRequest(view, content, vp, confirmed)).toBeUndefined();
    // a tiny pan inside the margin
    expect(nextRegionRequest(view, content, zoomed(3, 6, 0), confirmed)).toBeUndefined();
  });

  it('asks for a new block when a pan leaves the confirmed one', () => {
    const confirmed = requestRegion(view, content, zoomed(4))!;
    const next = nextRegionRequest(view, content, zoomed(4, 260, 0), confirmed);
    expect(next).toBeTruthy();
    expect(regionCovers(next!, view, content, zoomed(4, 260, 0))).toBe(true);
  });

  it('asks for a smaller block when the picture is zoomed in much further, but not for a slight zoom-out', () => {
    const confirmed = requestRegion(view, content, zoomed(2))!;
    const deeper = nextRegionRequest(view, content, zoomed(4), confirmed);
    expect(deeper).toBeTruthy();
    expect(deeper!.w).toBeLessThan(confirmed.w);
    expect(nextRegionRequest(view, content, zoomed(1.95), confirmed)).toBeUndefined();
  });

  it('turns a confirmed full-picture state into a request exactly like a missing one', () => {
    expect(nextRegionRequest(view, content, zoomed(3), FULL_REGION)).toEqual(nextRegionRequest(view, content, zoomed(3), null));
  });
});

describe('nextRegionRequest while the view is moving', () => {
  const zoomed = (z: number, panX = 0, panY = 0) => clampViewport({ zoom: z, panX, panY }, view, content);

  it('leaves the block alone while the view is well inside it', () => {
    const confirmed = requestRegion(view, content, zoomed(4))!;
    expect(regionNearEdge(confirmed, view, content, zoomed(4))).toBe(false);
    expect(nextRegionRequest(view, content, zoomed(4, 10, 0), confirmed, true)).toBeUndefined();
  });

  it('re-aims the block before the view runs off it, with the view still covered', () => {
    const confirmed = requestRegion(view, content, zoomed(4))!;
    // pan until the view is just short of the block's edge: still covered, but almost out of room
    let pan = 0;
    while (regionCovers(confirmed, view, content, zoomed(4, pan + 4, 0)) && !regionNearEdge(confirmed, view, content, zoomed(4, pan, 0))) pan += 4;
    const vp = zoomed(4, pan, 0);
    expect(regionCovers(confirmed, view, content, vp, -0.01)).toBe(true); // still strictly inside: the lead fires before the edge, not at it
    expect(regionNearEdge(confirmed, view, content, vp)).toBe(true);
    const next = nextRegionRequest(view, content, vp, confirmed, true);
    expect(next).toBeTruthy();
    expect(regionNearEdge(next!, view, content, vp)).toBe(false);
  });

  it('does not count the content border as an edge to run off', () => {
    const vp = zoomed(4, 100000, 0); // clamped onto the picture's left border
    const confirmed = requestRegion(view, content, vp)!;
    expect(confirmed.x).toBe(0);
    expect(regionNearEdge(confirmed, view, content, vp)).toBe(false);
  });

  it('never switches to or from the whole picture mid-gesture', () => {
    const confirmed = requestRegion(view, content, zoomed(3))!;
    expect(nextRegionRequest(view, content, IDENTITY_VIEWPORT, confirmed, true)).toBeUndefined();
    expect(nextRegionRequest(view, content, zoomed(3), null, true)).toBeUndefined();
  });
});

describe('regionRenderTerms', () => {
  it('is the identity for the full region and agrees with regionRenderViewport otherwise', () => {
    expect(regionRenderTerms(view, content, FULL_REGION, content)).toEqual({ kz: 1, qx: 0, qy: 0 });
    const region = { x: 0.2, y: 0.1, w: 0.5, h: 0.6 };
    const frame = frameOf(region);
    const vp = { zoom: 3, panX: 40, panY: -20 };
    const t = regionRenderTerms(view, content, region, frame);
    const v = regionRenderViewport(vp, view, content, region, frame);
    near(v.zoom, vp.zoom * t.kz);
    near(v.panX, vp.panX + vp.zoom * t.qx);
    near(v.panY, vp.panY + vp.zoom * t.qy);
  });
});

describe('nextNativeRequest', () => {
  const v = { w: 420, h: 900 }; // layout units
  const c = { w: 1728, h: 1080 }; // the tier's frame
  const ratio = 3;
  const fitW = 420; // the picture fills the width at zoom 1
  const at = (zoom: number): Viewport => ({ zoom, panX: 0, panY: 0 });
  // the picture spans fitW * ratio = 1260 screen pixels at zoom 1, against a 1728-wide frame: native pays from 1728 / 1260 = 1.37
  it('asks for native once the screen needs more pixels than the frame holds', () => {
    expect(nextNativeRequest(v, c, at(1), ratio, false)).toBeUndefined();
    expect(nextNativeRequest(v, c, at(1.3), ratio, false)).toBeUndefined();
    expect(nextNativeRequest(v, c, at(1.5), ratio, false)).toBe(true);
    expect(fitW * ratio * 1.5).toBeGreaterThan(c.w);
  });

  it('leaves native only well below the point it entered, so the edge of the zoom does not flip the capture', () => {
    expect(nextNativeRequest(v, c, at(1.5), ratio, true)).toBeUndefined();
    expect(nextNativeRequest(v, c, at(1.3), ratio, true)).toBeUndefined(); // between the two thresholds
    expect(nextNativeRequest(v, c, at(1.1), ratio, true)).toBe(false);
  });

  it('does nothing before the layout is known', () => {
    expect(nextNativeRequest({ w: 0, h: 0 }, c, at(3), ratio, false)).toBeUndefined();
    expect(nextNativeRequest(v, { w: 0, h: 0 }, at(3), ratio, false)).toBeUndefined();
  });
});
