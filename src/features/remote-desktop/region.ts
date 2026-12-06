// [INPUT]: geometry.ts (Viewport, Size, containRect), the view size and the full content's pixel size
// [OUTPUT]: Region, FULL_REGION, visibleRegion/requestRegion (what to ask the Mac for), regionCovers, regionRenderViewport (where the frame goes; the frame's own pixel size is the Mac's, the phone only reads it)
// [POS]: Pure maths for region capture (2026-12-03): zoomed in, the Mac captures only the block the phone shows, at the same encoded size,
//        so the pixels are real instead of stretched. The Viewport stays the one truth for taps and drags (it maps onto the FULL content);
//        only the drawing of the frame changes. No React, no RN; every mapping is unit-tested.
// [PROTOCOL]: 变更时更新此头部
import { containRect, type Pt, type Size, type Viewport } from './geometry';

/**
 * A block of the full content in 0…1 coordinates. The Mac encodes it at its own pixel aspect (so a tall block is a tall
 * frame, not a letterboxed one): the frame's size follows the block, within the tier's pixel budget.
 */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL_REGION: Region = { x: 0, y: 0, w: 1, h: 1 };

/** Below this zoom the whole picture is asked for: the encoded frame is already sharper than the screen can show. */
export const REGION_MIN_ZOOM = 1.3;
/** A block never shrinks below this share of the content on either axis. */
export const REGION_MIN_SIZE = 0.15;
/**
 * Extra block asked for around the visible area, so a pan does not expose an unfilled (black) edge before the Mac has
 * re-aimed. Free of sharpness while the block's own pixels stay within the tier's budget (the Mac never upscales); the
 * 2026-12-03 phone test showed 1.12 left a black edge on every drag.
 */
export const REGION_MARGIN = 1.4;
/** While a drag is still moving, the block is re-aimed once the view comes this close (share of the view) to an edge it can still extend. */
export const REGION_LEAD = 0.1;
/** Sizes snap up to this step so a pinch does not change the frame size (an encoder restart) on every frame. */
export const REGION_SIZE_STEP = 0.05;

export function isFullRegion(r: Region): boolean {
  return r.x === 0 && r.y === 0 && r.w >= 1 && r.h >= 1;
}

/** The block of the full content (0…1, un-clamped, may be non-square) the view shows at this viewport. */
export function visibleRect(view: Size, content: Size, vp: Viewport): { x0: number; y0: number; x1: number; y1: number } {
  const r = containRect(view, content);
  const cx = view.w / 2;
  const cy = view.h / 2;
  const toNorm = (px: number, py: number): Pt => ({
    x: ((px - cx - vp.panX) / vp.zoom + cx - r.x) / (r.w || 1),
    y: ((py - cy - vp.panY) / vp.zoom + cy - r.y) / (r.h || 1),
  });
  const a = toNorm(0, 0);
  const b = toNorm(view.w, view.h);
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

/** The viewport's visible block as a region (clamped onto the content), before margin and snapping. */
export function visibleRegion(view: Size, content: Size, vp: Viewport): Region {
  const v = visibleRect(view, content, vp);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  const x1 = Math.min(1, v.x1);
  const y1 = Math.min(1, v.y1);
  return fit({ x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) });
}

function fit(r: Region): Region {
  const w = Math.min(1, Math.max(REGION_MIN_SIZE, r.w));
  const h = Math.min(1, Math.max(REGION_MIN_SIZE, r.h));
  return { x: Math.min(1 - w, Math.max(0, r.x)), y: Math.min(1 - h, Math.max(0, r.y)), w, h };
}

const snapUp = (v: number) => Math.min(1, Math.ceil(v / REGION_SIZE_STEP - 1e-9) * REGION_SIZE_STEP);

/**
 * What to ask the Mac for at this viewport: null while the picture is not zoomed enough to gain from it (ask for the
 * whole picture), otherwise the visible block grown by the margin and snapped up to a coarse size step.
 */
/** Max share of the extra margin shifted toward the pan direction (0.25 => ~75% front / 25% back). */
export const REGION_LOOKAHEAD_BIAS = 0.25;
/** Pan speed (view px/ms) that saturates the asymmetric lookahead shift. */
const LOOKAHEAD_SPEED_SAT = 0.5;

export function requestRegion(view: Size, content: Size, vp: Viewport, panVelocity?: Pt): Region | null {
  if (vp.zoom < REGION_MIN_ZOOM || view.w <= 0 || view.h <= 0 || content.w <= 0 || content.h <= 0) return null;
  const vis = visibleRegion(view, content, vp);
  const w = snapUp(vis.w * REGION_MARGIN);
  const h = snapUp(vis.h * REGION_MARGIN);
  if (w >= 0.95 && h >= 0.95) return null; // nearly the whole picture: a region would only add a switch for no sharpness
  let cx = vis.x + vis.w / 2;
  let cy = vis.y + vis.h / 2;
  if (panVelocity) {
    // Positive panX drags the picture right, exposing content to the left (-x).
    const biasX = Math.max(-1, Math.min(1, -panVelocity.x / LOOKAHEAD_SPEED_SAT));
    const biasY = Math.max(-1, Math.min(1, -panVelocity.y / LOOKAHEAD_SPEED_SAT));
    cx += biasX * (w - vis.w) * REGION_LOOKAHEAD_BIAS;
    cy += biasY * (h - vis.h) * REGION_LOOKAHEAD_BIAS;
  }
  return fit({ x: cx - w / 2, y: cy - h / 2, w, h });
}

/** Whether the block the Mac sends still covers everything the view shows (allowing a small slack for rounding). */
export function regionCovers(region: Region, view: Size, content: Size, vp: Viewport, slack = 0.002): boolean {
  const v = visibleRect(view, content, vp);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  const x1 = Math.min(1, v.x1);
  const y1 = Math.min(1, v.y1);
  return x0 >= region.x - slack && y0 >= region.y - slack && x1 <= region.x + region.w + slack && y1 <= region.y + region.h + slack;
}

/**
 * The three numbers that turn a Viewport into the transform of the frame holding `region`: the zoom is multiplied by `kz`
 * and the pan moves by `zoom · (qx, qy)`. They depend on the layout and the block only, so the surface computes them once
 * per layout/block and the per-frame (UI thread) maths is two multiplications. The full region is (1, 0, 0).
 */
export function regionRenderTerms(view: Size, content: Size, region: Region, frame: Size): { kz: number; qx: number; qy: number } {
  if (isFullRegion(region) || frame.w <= 0 || frame.h <= 0) return { kz: 1, qx: 0, qy: 0 };
  const r = containRect(view, content);
  const f = containRect(view, frame);
  const cx = view.w / 2;
  const cy = view.h / 2;
  const kz = (region.w * r.w) / (f.w || 1);
  return { kz, qx: r.x - cx + region.x * r.w - kz * (f.x - cx), qy: r.y - cy + region.y * r.h - kz * (f.y - cy) };
}

/**
 * The viewport that draws the frame holding `region` (a `frame`-pixel picture, contain-fitted like the full content) so
 * that every point lands where the full content's `vp` would put it. With the full region it is `vp` itself. The frame's
 * pixel aspect is the block's, so one uniform scale serves both axes.
 */
export function regionRenderViewport(vp: Viewport, view: Size, content: Size, region: Region, frame: Size): Viewport {
  const { kz, qx, qy } = regionRenderTerms(view, content, region, frame);
  return { zoom: vp.zoom * kz, panX: vp.panX + vp.zoom * qx, panY: vp.panY + vp.zoom * qy };
}

/** How much smaller than the confirmed block a wanted one must be before it is worth another capture restart. */
export const REGION_RESHARPEN = 0.04;

/**
 * Whether the view is about to run off the confirmed block: on some axis the room left before the block's edge is under
 * `REGION_LEAD` of the view's own size, and that edge is not the content's own border (nothing more to reveal there).
 */
export function regionNearEdge(region: Region, view: Size, content: Size, vp: Viewport): boolean {
  const v = visibleRect(view, content, vp);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  const x1 = Math.min(1, v.x1);
  const y1 = Math.min(1, v.y1);
  const lead = (size: number) => size * REGION_LEAD;
  const near = (lo: number, hi: number, r0: number, r1: number) =>
    (r0 > 1e-9 && lo - r0 < lead(hi - lo)) || (r1 < 1 - 1e-9 && r1 - hi < lead(hi - lo));
  return near(x0, x1, region.x, region.x + region.w) || near(y0, y1, region.y, region.y + region.h);
}

/**
 * Whether to send a region request now, and which: `undefined` = leave things as they are, `null` = ask for the whole
 * picture, a Region = ask for that block. `confirmed` is the block the Mac says it is capturing (null = the whole picture).
 * A block that still covers the view and is not much larger than needed is kept: every change restarts the capture.
 */
export function nextRegionRequest(view: Size, content: Size, vp: Viewport, confirmed: Region | null, moving = false, panVelocity?: Pt): Region | null | undefined {
  const wanted = requestRegion(view, content, vp, panVelocity);
  if (moving) {
    // A drag or pinch in progress: only follow it with a new block when the view is about to leave the current one
    // (never switch to or from the whole picture mid-gesture; that waits for the hand to rest).
    if (!confirmed || isFullRegion(confirmed) || !wanted) return undefined;
    return regionNearEdge(confirmed, view, content, vp) || !regionCovers(confirmed, view, content, vp) ? wanted : undefined;
  }
  if (wanted === null) return confirmed && !isFullRegion(confirmed) ? null : undefined;
  if (!confirmed || isFullRegion(confirmed)) return wanted;
  const covers = regionCovers(confirmed, view, content, vp);
  const muchLarger = confirmed.w > wanted.w + REGION_RESHARPEN || confirmed.h > wanted.h + REGION_RESHARPEN;
  return covers && !muchLarger ? undefined : wanted;
}

/** The frame is asked to go native when the screen needs this share more pixels than it holds; below `NATIVE_LEAVE` it goes back. */
export const NATIVE_ENTER = 1.05;
export const NATIVE_LEAVE = 0.9;

/**
 * Native whole picture (2026-12-03): zoomed in on a fast link, ask the Mac for the picture at its display's own pixels
 * instead of re-aiming a block on every pan; the pan is then only the phone's own transform, nothing to wait for.
 * `framePx` is the picture's width in the tier's frame (what the Mac sends otherwise), `ratio` the screen's pixel ratio.
 * `true` = ask for native, `false` = back to the tier's frame, `undefined` = leave it. Only at rest; the thresholds differ
 * so the edge of the zoom does not flip the capture back and forth.
 */
export function nextNativeRequest(view: Size, content: Size, vp: Viewport, ratio: number, native: boolean): boolean | undefined {
  if (view.w <= 0 || content.w <= 0) return undefined;
  const need = vp.zoom * containRect(view, content).w * ratio; // the screen pixels the picture's width spans
  if (!native) return need > content.w * NATIVE_ENTER ? true : undefined;
  return need < content.w * NATIVE_LEAVE ? false : undefined;
}
