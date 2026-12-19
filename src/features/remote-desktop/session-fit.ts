// [INPUT]: Measured phone viewport, user Fit/DisplaySize choices, and Mac session.state updates.
// [OUTPUT]: FIT_GRACE_MS, FIT_DEBOUNCE_MS, FIT_OFF_WAIT_MS, viewportsClose(), and SessionFitController.
// [POS]: Pure Fit / Stage state machine and viewport debounce coordinator extracted from session.ts.
// [PROTOCOL]: 变更时更新此头部
import type { RdAnswer, RdMode, RdOffer, RdSessionState, RdViewport } from '@/contracts/host-v3';
import { MAX_STAGE_WIDTH, stageWidthFor, type DisplaySize } from './display-size';

/**
 * How long a fitted window waits on the Mac after the link was lost before it goes back. Mirrors the Mac's own grace —
 * `FitGrace` in `internal/remotedesktop/session/fit.go`, 20 s since 2026-11-13 — so the countdown the phone shows while
 * reconnecting is the wait that really happens.
 */
export const FIT_GRACE_MS = 20_000;
/** A rotation re-fits once the phone has settled; a burst of layout changes is one fit. */
export const FIT_DEBOUNCE_MS = 300;
/** How long Fit waits for the Mac to say a window it was asked to give back is back. */
export const FIT_OFF_WAIT_MS = 3_000;
/** Two screens that differ by no more than this many points (size and insets) get the same fit. */
const FIT_SAME_SCREEN_PT = 4;

export function viewportsClose(a: RdViewport, b: RdViewport): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= FIT_SAME_SCREEN_PT;
  return (
    a.scale === b.scale &&
    near(a.w, b.w) &&
    near(a.h, b.h) &&
    near(a.insets.top, b.insets.top) &&
    near(a.insets.bottom, b.insets.bottom) &&
    near(a.insets.left, b.insets.left) &&
    near(a.insets.right, b.insets.right)
  );
}

export interface FitSnapshotView {
  status: string;
  mode: RdMode | null;
  reconnecting: unknown;
  controlOpen: boolean;
  state: RdSessionState | null;
  fit: { wanted: boolean; blocked: boolean; size: DisplaySize };
}

export interface SessionFitHost {
  getState(): FitSnapshotView;
  setFitBlocked(blocked: boolean): void;
  sendWindowFit(viewport: RdViewport, stageWidth?: number): void;
  sendWindowFitOff(): void;
}

export class SessionFitController {
  /** The phone's screen, as the UI last measured it (null until it has). */
  private viewport: RdViewport | null = null;
  private viewportTimer: ReturnType<typeof setTimeout> | null = null;
  /** The window + viewport the Mac was last asked to fit (not asked twice for the same). */
  private fitSent: string | null = null;
  /** The window, width and screen behind `fitSent`: a screen that moves by a few points is not a new fit. */
  private fitSentFor: { win: string; stageWidth: number | undefined; vp: RdViewport } | null = null;
  private fitBlockedFor: string | null = null;
  /** The narrowest width the shown window's app accepted on the Stage. */
  private appFloor: { windowId: string; width: number } | null = null;
  /** A `window.fit.off` is out and the Mac has not said the window is back yet. */
  private fitOffAwait: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: SessionFitHost) {}

  resetOnStart(): void {
    this.fitSent = this.fitBlockedFor = null;
    this.appFloor = null;
    if (this.fitOffAwait) clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
  }

  resetOnLost(): void {
    this.fitSent = null;
  }

  dispose(): void {
    this.fitSent = this.fitBlockedFor = null;
    if (this.fitOffAwait) clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = null;
  }

  /** Attach viewport & stageWidth to a reconnect/start offer targeting a specific window. */
  prepareOfferFit(params: { mode: RdMode; windowId?: string }): {
    attach: (offer: RdOffer) => void;
    recordAnswer: (answer: RdAnswer) => void;
  } {
    let sentViewport: RdViewport | null = null;
    let sentStageWidth: number | undefined;
    const attach = (offer: RdOffer) => {
      if (!params.windowId) return;
      offer.windowId = params.windowId;
      const { fit } = this.host.getState();
      if (fit.wanted && this.viewport && params.mode === 'full') {
        const floor = this.appFloor?.windowId === params.windowId ? this.appFloor.width : 0;
        sentViewport = this.viewport;
        sentStageWidth = stageWidthFor(fit.size, this.viewport, floor);
        offer.viewport = sentViewport;
        if (sentStageWidth !== undefined) offer.stageWidth = sentStageWidth;
      }
    };
    const recordAnswer = (answer: RdAnswer) => {
      if (params.windowId && sentViewport && answer.state.target === 'window' && answer.state.window?.id === params.windowId && answer.state.fitted) {
        this.fitSent = `${params.windowId}|${JSON.stringify(sentViewport)}|${sentStageWidth}`;
        this.fitSentFor = { win: params.windowId, stageWidth: sentStageWidth, vp: sentViewport };
      }
    };
    return { attach, recordAnswer };
  }

  /** Update internal fit tracking when a `session.state` arrives; returns true if the user at the Mac restored the window. */
  onSessionState(prev: RdSessionState | null, state: RdSessionState): boolean {
    const ownerRestored =
      this.fitSent !== null &&
      prev?.fitted === true &&
      state.fitted !== true &&
      state.window?.id === prev.window?.id &&
      state.target === 'window';
    if (ownerRestored) this.fitSent = null;
    if (state.stage && state.fitted && state.clamped && state.window && state.stageWidth) {
      const minW = Math.ceil(state.clamped.minW || 0);
      if (minW > state.stageWidth && minW <= MAX_STAGE_WIDTH && this.appFloor?.windowId !== state.window.id) {
        this.appFloor = { windowId: state.window.id, width: minW };
      }
    }
    if (state.fitted !== true && this.fitOffAwait) {
      clearTimeout(this.fitOffAwait);
      this.fitOffAwait = null;
    }
    return ownerRestored;
  }

  onFitUnavailable(windowId: string | null): boolean {
    this.fitBlockedFor = windowId;
    this.fitSent = null;
    return this.fitBlockedFor !== null;
  }

  /**
   * The phone's screen as measured now (points, device pixel ratio, safe-area insets). The first measure fits at once; a
   * rotation or any later change waits for the layout to settle (0.3 s), so one turn is one fit.
   */
  setViewport(vp: RdViewport): void {
    if (this.viewport && JSON.stringify(this.viewport) === JSON.stringify(vp)) return;
    const first = this.viewport === null;
    this.viewport = vp;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = null;
    if (first) return this.reconcile();
    this.viewportTimer = setTimeout(() => {
      this.viewportTimer = null;
      this.reconcile();
    }, FIT_DEBOUNCE_MS);
  }

  /**
   * Make the Mac's window match what the user wants: fit it when it is not fitted for this viewport, hand it back when
   * Original is chosen. Idempotent — it is called after every state message and viewport change.
   */
  reconcile(): void {
    const { state, mode, status, reconnecting, controlOpen, fit } = this.host.getState();
    const win = state?.target === 'window' ? state.window : undefined;
    if (this.fitBlockedFor !== (win?.id ?? null)) this.fitBlockedFor = null;
    if (fit.blocked !== (this.fitBlockedFor !== null)) this.host.setFitBlocked(this.fitBlockedFor !== null);
    if (status !== 'live' || reconnecting || !controlOpen || mode !== 'full') return;
    if (!win) {
      this.fitSent = null;
      return;
    }
    if (fit.wanted) {
      if (!this.viewport || this.fitBlockedFor === win.id || this.fitOffAwait) return;
      const floor = this.appFloor?.windowId === win.id ? this.appFloor.width : 0;
      const stageWidth = stageWidthFor(fit.size, this.viewport, floor);
      const key = `${win.id}|${JSON.stringify(this.viewport)}|${stageWidth}`;
      if (this.fitSent === key) return;
      const was = this.fitSentFor;
      if (this.fitSent !== null && was && was.win === win.id && was.stageWidth === stageWidth && viewportsClose(was.vp, this.viewport)) {
        this.fitSent = key;
        return;
      }
      this.fitSent = key;
      this.fitSentFor = { win: win.id, stageWidth, vp: this.viewport };
      this.host.sendWindowFit(this.viewport, stageWidth);
    } else {
      this.fitSent = null;
      if (state?.fitted && !this.fitOffAwait) {
        this.host.sendWindowFitOff();
        this.fitOffAwait = setTimeout(() => this.endFitOffAwait(), FIT_OFF_WAIT_MS);
      }
    }
  }

  private endFitOffAwait(): void {
    if (!this.fitOffAwait) return;
    clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
    this.reconcile();
  }
}
