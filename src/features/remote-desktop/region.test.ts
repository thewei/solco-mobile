import { describe, expect, it } from 'vitest';

import { clampViewport, IDENTITY_VIEWPORT, toViewPoint, zoomAt, type Viewport } from './geometry';
import { FULL_REGION, nextRegionRequest, regionCovers, regionRenderTerms, regionRenderViewport, REGION_MIN_ZOOM, requestRegion, visibleRegion, type Region } from './region';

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
    expect(r.w).toBeLessThan(0.6);
    expect(r.h).toBeLessThan(0.6);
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

  it('is null when the block would be almost the whole picture', () => {
    // 1.3× on a view that is only a little smaller than the content in both axes
    expect(requestRegion({ w: 800, h: 800 }, { w: 800, h: 800 }, { zoom: 1.3, panX: 0, panY: 0 })).not.toBeNull();
    expect(requestRegion({ w: 800, h: 800 }, { w: 800, h: 800 }, { zoom: 1.3, panX: 0, panY: 0 })!.w).toBeLessThan(1);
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
