// [INPUT]: the Display Size the user picked, the phone's viewport, the window width the Mac reported on the Stage.
// [OUTPUT]: `DISPLAY_SIZES`, `DISPLAY_SIZE_ORDER`, `DEFAULT_DISPLAY_SIZE`, `parseDisplaySize`, `phoneWidth`, `stageWidthFor`, `stageScalePercent`.
// [POS]: Pure maths of Display Size (2026-11-15, phone width first 2026-11-16): on the Stage the Mac gives the window
//        `stageWidth` points instead of the phone's own width. The default asks for the phone's own width — one point
//        per point, the largest text a phone can get — and only an app that refuses to go that narrow is laid out wider
//        (`appFloor`), so the picture is scaled down by as little as the app forces. The three fixed tiers are the
//        manual override. The phone prints the resulting percentage, so a shrunk picture always says so.
// [PROTOCOL]: 变更时更新此头部
import type { RdViewport } from '@/contracts/host-v3';

/** `phone` = the phone's own width; the rest are fixed logical widths, the manual override. */
export type DisplaySize = 'phone' | 'larger' | 'default' | 'more';

/** Logical width asked of the app per fixed tier (points). The app's own minimum width may raise it on the Mac. */
export const DISPLAY_SIZES = { larger: 480, default: 640, more: 960 } as const;
export const DEFAULT_DISPLAY_SIZE: DisplaySize = 'phone';
/** Every choice in the order the phone shows them: the phone's own width first, then the fixed widths. */
export const DISPLAY_SIZE_ORDER: readonly DisplaySize[] = ['phone', 'larger', 'default', 'more'];
/** The Stage is this wide (points): nothing wider can be asked. */
export const MAX_STAGE_WIDTH = 1400;

export function parseDisplaySize(v: unknown): DisplaySize {
  return v === 'larger' || v === 'default' || v === 'more' || v === 'phone' ? v : DEFAULT_DISPLAY_SIZE;
}

/** The usable width of the phone's screen (points). */
export function usableWidth(vp: RdViewport): number {
  return vp.w - vp.insets.left - vp.insets.right;
}

/** The width one point per point is shown at: the phone's own. */
export function phoneWidth(vp: RdViewport): number {
  return Math.min(MAX_STAGE_WIDTH, Math.max(1, Math.round(usableWidth(vp))));
}

/**
 * The window width to ask for on the Stage. `phone` is the phone's own width, raised to `appFloor` — the narrowest
 * width the app did accept — when the app refused to go that narrow; a tablet is never zoomed in. The fixed tiers are
 * taken as they are (the user asked for them), still never wider than the Stage.
 */
export function stageWidthFor(size: DisplaySize, vp: RdViewport, appFloor = 0): number {
  if (size === 'phone') return Math.min(MAX_STAGE_WIDTH, Math.max(phoneWidth(vp), Math.ceil(appFloor)));
  return Math.min(MAX_STAGE_WIDTH, Math.max(DISPLAY_SIZES[size], Math.round(usableWidth(vp))));
}

/** How much of its natural size the Stage window is shown at, in percent (100 = one point per point). */
export function stageScalePercent(vp: RdViewport, stageWidth: number): number {
  if (!(stageWidth > 0)) return 100;
  return Math.max(1, Math.round((usableWidth(vp) / stageWidth) * 100));
}
