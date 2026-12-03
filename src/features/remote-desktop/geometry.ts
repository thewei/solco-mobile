// [INPUT]: the view's size, the video content's pixel size and the user's zoom/pan.
// [OUTPUT]: letterbox rect, screen↔content mapping to 0…1 coordinates, viewport clamp/zoom helpers.
// [POS]: Pure maths shared by the gesture engine and the surface (no React, no RN), so every mapping is unit-tested.
// [PROTOCOL]: 变更时更新此头部
export interface Size {
  w: number;
  h: number;
}
export interface Pt {
  x: number;
  y: number;
}
export interface Rect extends Pt, Size {}

/** zoom ≥ 1 scales around the view centre; pan is a view-pixel offset applied after scaling. */
export interface Viewport {
  zoom: number;
  panX: number;
  panY: number;
}
export const IDENTITY_VIEWPORT: Viewport = { zoom: 1, panX: 0, panY: 0 };
export const MAX_ZOOM = 5;
/** While fingers are down the picture may stretch past its limits, with resistance, and springs back on release. */
export const MIN_ELASTIC_ZOOM = 0.8;
export const MAX_ELASTIC_ZOOM = MAX_ZOOM * 1.2;
/** Share of a finger's travel that still moves the picture once it is past a limit. */
export const RESISTANCE = 0.35;
/** Overshoot of the pan past an edge never exceeds this share of the view. */
export const MAX_OVERSCROLL = 0.15;
/** A release below this zoom snaps back to 1× (like a photo viewer). */
export const SNAP_ZOOM = 1.06;

/** Where `content` is drawn inside `view` with `objectFit: contain` (zoom 1). */
export function containRect(view: Size, content: Size): Rect {
  if (view.w <= 0 || view.h <= 0 || content.w <= 0 || content.h <= 0) return { x: 0, y: 0, w: Math.max(view.w, 0), h: Math.max(view.h, 0) };
  const k = Math.min(view.w / content.w, view.h / content.h);
  const w = content.w * k;
  const h = content.h * k;
  return { x: (view.w - w) / 2, y: (view.h - h) / 2, w, h };
}

/**
 * Mac points a finger's travel of one layout pixel stands for: the picture's width in Mac points over the width the picture
 * takes on screen at this zoom. Scrolling by it makes the content follow the finger one to one; the picture's width is the
 * display's only in whole-desktop mode (a fitted app window on the Stage is a few hundred points wide).
 */
export function pointsPerLayoutPixel(view: Size, content: Size, zoom: number, pointWidth: number): number {
  return pointWidth / ((containRect(view, content).w || 1) * (zoom || 1));
}

/** Screen (view-local) → un-zoomed view coordinates. */
export function unzoom(p: Pt, view: Size, vp: Viewport): Pt {
  const cx = view.w / 2;
  const cy = view.h / 2;
  return { x: (p.x - cx - vp.panX) / vp.zoom + cx, y: (p.y - cy - vp.panY) / vp.zoom + cy };
}

/** View point → normalised content coordinates, or null when it falls on the letterbox bars. */
export function toNormalized(p: Pt, view: Size, content: Size, vp: Viewport = IDENTITY_VIEWPORT): Pt | null {
  const r = containRect(view, content);
  const u = unzoom(p, view, vp);
  const x = (u.x - r.x) / r.w;
  const y = (u.y - r.y) / r.h;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return { x, y };
}

/** Like toNormalized but clamps onto the content edge (a drag that leaves the picture keeps going to the edge). */
export function toNormalizedClamped(p: Pt, view: Size, content: Size, vp: Viewport = IDENTITY_VIEWPORT): Pt {
  const r = containRect(view, content);
  const u = unzoom(p, view, vp);
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return { x: c((u.x - r.x) / (r.w || 1)), y: c((u.y - r.y) / (r.h || 1)) };
}

/** A screen-pixel delta → a normalised delta (what trackpad mode feeds the cursor). */
export function deltaToNormalized(dx: number, dy: number, view: Size, content: Size, vp: Viewport = IDENTITY_VIEWPORT): Pt {
  const r = containRect(view, content);
  return { x: dx / vp.zoom / (r.w || 1), y: dy / vp.zoom / (r.h || 1) };
}

/**
 * How far the zoomed picture may be panned either way. With the content known, the picture is the letterboxed one: an
 * axis along which it is still smaller than the view cannot be panned at all (it stays centred); without it the picture
 * is taken to fill the view.
 */
export function panBounds(zoom: number, view: Size, content?: Size): Pt {
  if (!content || content.w <= 0 || content.h <= 0) return { x: (view.w * (zoom - 1)) / 2, y: (view.h * (zoom - 1)) / 2 };
  const r = containRect(view, content);
  return { x: Math.max(0, (r.w * zoom - view.w) / 2), y: Math.max(0, (r.h * zoom - view.h) / 2) };
}

/** Keep the zoomed picture covering the view: pan may not drag an edge past the view's. */
export function clampViewport(vp: Viewport, view: Size, content?: Size): Viewport {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, vp.zoom));
  const b = panBounds(zoom, view, content);
  return { zoom, panX: Math.min(b.x, Math.max(-b.x, vp.panX)), panY: Math.min(b.y, Math.max(-b.y, vp.panY)) };
}

/** Share of the view's height the fitted picture fills below which a window is "short" (the phone offers Fill height). */
export const SHORT_FILL = 0.75;

/** How much of the view's height the picture fills at zoom 1 (1 = no bars above and below). */
export function heightFill(view: Size, content: Size): number {
  return view.h > 0 ? containRect(view, content).h / view.h : 1;
}

/** The viewport that fills the view's height with the picture, starting at its left edge; zoom 1 when it already fills. */
export function fillHeightViewport(view: Size, content: Size): Viewport {
  const r = containRect(view, content);
  if (view.w <= 0 || r.h <= 0 || r.h >= view.h - 1) return IDENTITY_VIEWPORT;
  const zoom = Math.min(MAX_ZOOM, view.h / r.h);
  return clampViewport({ zoom, panX: (view.w * (zoom - 1)) / 2, panY: 0 }, view, content);
}

/** Zoom by `factor` keeping the content under `focal` (a view point) fixed, then move by `pan`. */
export function zoomAt(vp: Viewport, view: Size, focal: Pt, factor: number, pan: Pt = { x: 0, y: 0 }, elastic = false, content?: Size): Viewport {
  if (elastic) return zoomAtElastic(vp, view, focal, factor, pan, content);
  const zoom = Math.min(MAX_ZOOM, Math.max(1, vp.zoom * factor));
  const k = zoom / vp.zoom;
  const cx = view.w / 2;
  const cy = view.h / 2;
  // screen = (u - c) * zoom + c + pan  ⇒ keep u fixed at `focal`.
  const panX = focal.x - cx - (focal.x - cx - vp.panX) * k + pan.x;
  const panY = focal.y - cy - (focal.y - cy - vp.panY) * k + pan.y;
  return clampViewport({ zoom, panX, panY }, view, content);
}

/** One axis of the rubber band: the overshoot grows with resistance going out and shrinks freely coming back. */
function elasticAxis(prev: number, raw: number, bound: number, limit: number): number {
  if (Math.abs(raw) <= bound) return raw;
  const sign = raw < 0 ? -1 : 1;
  const over = Math.abs(raw) - bound;
  const prevOver = Math.sign(prev) === sign ? Math.max(0, Math.abs(prev) - bound) : 0;
  const shown = over > prevOver ? prevOver + (over - prevOver) * RESISTANCE : over;
  return sign * (bound + Math.min(limit, shown));
}

/** zoomAt for live fingers: limits resist instead of stopping dead; `settleViewport` is where it ends up. */
function zoomAtElastic(vp: Viewport, view: Size, focal: Pt, factor: number, pan: Pt, content?: Size): Viewport {
  const out = (vp.zoom <= 1 && factor < 1) || (vp.zoom >= MAX_ZOOM && factor > 1);
  const f = out ? 1 + (factor - 1) * RESISTANCE : factor;
  const zoom = Math.min(MAX_ELASTIC_ZOOM, Math.max(MIN_ELASTIC_ZOOM, vp.zoom * f));
  const k = zoom / vp.zoom;
  const cx = view.w / 2;
  const cy = view.h / 2;
  const rawX = focal.x - cx - (focal.x - cx - vp.panX) * k + pan.x;
  const rawY = focal.y - cy - (focal.y - cy - vp.panY) * k + pan.y;
  const real = Math.min(MAX_ZOOM, Math.max(1, zoom));
  const { x: boundX, y: boundY } = panBounds(real, view, content);
  return {
    zoom,
    panX: elasticAxis(vp.panX, rawX, boundX, view.w * MAX_OVERSCROLL),
    panY: elasticAxis(vp.panY, rawY, boundY, view.h * MAX_OVERSCROLL),
  };
}

/** Where a released picture comes to rest: inside its limits, and exactly 1× when it was nearly there. */
export function settleViewport(vp: Viewport, view: Size, content?: Size): Viewport {
  return vp.zoom < SNAP_ZOOM ? IDENTITY_VIEWPORT : clampViewport(vp, view, content);
}

/** Normalised content coordinates → view-local screen point (the inverse of toNormalized), for drawing the trackpad cursor. */
export function toViewPoint(n: Pt, view: Size, content: Size, vp: Viewport = IDENTITY_VIEWPORT): Pt {
  const r = containRect(view, content);
  const ux = r.x + n.x * r.w;
  const uy = r.y + n.y * r.h;
  const cx = view.w / 2;
  const cy = view.h / 2;
  return { x: (ux - cx) * vp.zoom + cx + vp.panX, y: (uy - cy) * vp.zoom + cy + vp.panY };
}
