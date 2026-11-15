// [INPUT]: the Display Size the user picked, the phone's viewport, the window width the Mac reported on the Stage.
// [OUTPUT]: `DISPLAY_SIZES`, `DEFAULT_DISPLAY_SIZE`, `parseDisplaySize`, `stageWidthFor`, `stageScalePercent`.
// [POS]: Pure maths of Display Size (2026-11-15): on the Stage the Mac gives the window `stageWidth` points instead of the phone's
//        own width, so an app lays out as it does on a bigger screen and the picture is scaled down to the phone. The phone
//        shows the resulting percentage — the A−/A+ text zoom of 2026-11-13 was retired because a tap changed nothing visible.
// [PROTOCOL]: 变更时更新此头部
import type { RdViewport } from '@/contracts/host-v3';

export type DisplaySize = 'larger' | 'default' | 'more';

/** Logical width asked of the app per tier (points). The app's own minimum width may raise it on the Mac. */
export const DISPLAY_SIZES: Record<DisplaySize, number> = { larger: 480, default: 640, more: 960 };
export const DEFAULT_DISPLAY_SIZE: DisplaySize = 'default';
/** The Stage is this wide (points): nothing wider can be asked. */
export const MAX_STAGE_WIDTH = 1400;

export function parseDisplaySize(v: unknown): DisplaySize {
  return v === 'larger' || v === 'more' ? v : DEFAULT_DISPLAY_SIZE;
}

/** The usable width of the phone's screen (points). */
export function usableWidth(vp: RdViewport): number {
  return vp.w - vp.insets.left - vp.insets.right;
}

/** The window width to ask for on the Stage: the tier's, never narrower than the screen itself (a tablet is not zoomed in). */
export function stageWidthFor(size: DisplaySize, vp: RdViewport): number {
  return Math.min(MAX_STAGE_WIDTH, Math.max(DISPLAY_SIZES[size], Math.round(usableWidth(vp))));
}

/** How much of its natural size the Stage window is shown at, in percent (100 = one point per point). */
export function stageScalePercent(vp: RdViewport, stageWidth: number): number {
  if (!(stageWidth > 0)) return 100;
  return Math.max(1, Math.round((usableWidth(vp) / stageWidth) * 100));
}
