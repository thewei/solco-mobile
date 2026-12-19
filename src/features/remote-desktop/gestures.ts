// [INPUT]: the full set of active touches after every native touch event (view-local points), a clock,
//          and an Env that answers the view/content sizes, zoom and mode.
// [OUTPUT]: GestureEngine — turns touches into Mac pointer actions on a GestureSink (move / button /
//           scroll / zoom / cursor / haptic). No React, no timers: the caller feeds `update` and `tick`.
// [POS]: The phone's gesture state machine for Remote Desktop, in two modes.
//        direct   — the finger *is* the pointer, and it works like a phone (2026-11-13): tap = click, double tap =
//                   double click, one-finger swipe = scroll (natural direction, keeps gliding after a flick),
//                   long press then drag = left drag (selects text, moves a window), long press then lift = right
//                   click — except while zoomed in, where a one-finger swipe moves the picture like a photo viewer
//                   (the engine hands over its release velocity for a fling; scroll is then the two-finger drag).
//        trackpad — the finger moves a virtual cursor (with acceleration): tap = click at the cursor,
//                   double tap = double click, long press = hold the left button (drag lock), move while
//                   held drags, lift releases.
//        both     — two-finger drag scrolls (and glides), pinch zooms/pans the view, two-finger tap = right click (held back
//                   for one double-tap window; a second two-finger tap then toggles zoom 1× ⇄ in at the
//                   fingers instead), three fingers abort (any held button is released) and, lifted after a
//                   clear swipe, become a macOS gesture (up Mission Control, down App Exposé, left/right
//                   the next/previous Space). Trackpad mode while zoomed: the picture follows the cursor
//                   when it nears the view's edge.
// [PROTOCOL]: 变更时更新此头部
import type { RdButton } from '@/contracts/host-v3';
import { deltaToNormalized, toNormalized, toNormalizedClamped, toViewPoint, type Pt, type Size, type Viewport } from './geometry';

export type GestureMode = 'direct' | 'trackpad';
/** kCGScrollWheelEventScrollPhase: the fingers' phase in one scroll. */
export type ScrollPhase = 'began' | 'changed' | 'ended';
/** kCGScrollWheelEventMomentumPhase: the glide after the fingers lifted. */
export type MomentumPhase = 'begin' | 'continue' | 'end';

export type Swipe3 = 'up' | 'down' | 'left' | 'right';

export interface GestureSink {
  move(p: Pt): void;
  button(button: RdButton, down: boolean, p: Pt, clickCount: number): void;
  /** Mac points; positive dy scrolls the Mac's view down. `phase` is the finger phase, `momentum` the glide after they
   *  lifted: the Mac posts a trackpad-style continuous wheel event from these, so an app treats the stream as one
   *  gesture (rubber band, its own physics) instead of a row of separate wheel ticks. `fling` rides on the `ended` of a
   *  flick: the speed the fingers lifted at (Mac points per second), from which the Mac runs the glide itself. */
  scroll(dx: number, dy: number, phase?: ScrollPhase, momentum?: MomentumPhase, fling?: Pt): void;
  /** `live` = fingers are driving it (limits resist and spring back); false = a hard clamp (cursor-follow). */
  zoom(focal: Pt, factor: number, pan: Pt, live?: boolean): void;
  /** Double two-finger tap: zoom in at the focal point, or back to 1× when already zoomed. */
  zoomToggle(focal: Pt): void;
  /** A three-finger swipe, for the Mac's own gestures. */
  swipe3(dir: Swipe3): void;
  /** Trackpad cursor (normalised), for drawing it. */
  cursor(p: Pt): void;
  /** Trackpad long-press drag-lock engaged or released (drives iPadOS magnetic ring & layered haptic). */
  dragLock?(active: boolean): void;
  /** Direct-mode long-press armed (lift = right click, drag = left drag) or cleared. */
  armed?(active: boolean, p?: Pt): void;
  haptic(kind: 'press' | 'right'): void;
}

export interface GestureEnv {
  view(): Size;
  content(): Size;
  viewport(): Viewport;
  mode(): GestureMode;
  /** Mac points one screen pixel of content stands for (scroll distance scale). */
  pointsPerPixel(): number;
  /** The Mac runs the glide after a flick (`Info.capabilities.scrollFling`); otherwise this engine glides by itself. */
  macFling?(): boolean;
}

export const GESTURE = {
  slop: 10,
  /** Strict max travel (px) allowed for a single tap / long-press: any slight swipe/micro-scroll past this never mis-clicks. */
  tapSlop: 6,
  tapMs: 300,
  doubleTapMs: 320,
  doubleTapDist: 32,
  longPressMs: 450,
  twoTapMs: 300,
  pinchStart: 10,
  /** A pinch wins while the finger spread moves at least this share of the centroid's travel. */
  pinchBias: 0.6,
  /** Zoom above this and a one-finger drag in direct mode pans the picture. */
  panZoom: 1.01,
  scrollStart: 8,
  /** A three-finger swipe counts past this travel (px) when one axis clearly leads. */
  swipe3Dist: 70,
  swipe3Lead: 1.4,
  /** Trackpad mode, zoomed: the picture follows the cursor once it is this close to the view's edge (share of the short side). */
  followMargin: 0.12,
  trackpadGain: 1.6,
  /** The page follows the finger one for one (2026-11-13: 1.15 felt too fast). */
  scrollGain: 1,
  /**
   * The release speed is the average over the last `flingWindowMs` before the lift (a finger that rested has fewer than
   * two samples in it and does not fling); a window shorter than `flingMinSpanMs` reaches back for more; the speed is
   * capped. Snug's numbers (TouchTranslator.swift), in Mac points per ms.
   */
  flingWindowMs: 100,
  flingMinSpanMs: 40,
  momentumMaxSpeed: 4,
  /** A flick glides on when it was at least this fast, every 1/60 s frame keeps 0.95 of the speed, and it stops under `momentumStop`. */
  momentumMinSpeed: 0.2,
  momentumDecayPerFrame: 0.95,
  momentumStop: 0.04,
} as const;

/** The same decay per millisecond, for the glide an older Mac leaves to the phone. */
const DECAY_PER_MS = Math.pow(GESTURE.momentumDecayPerFrame, 60 / 1000);

/** How long a Mac-run glide of this release speed (Mac points per ms) lasts: the frames until it slows under the stop speed. */
/** macOS-style non-linear pointer acceleration curve (input: px/ms, output: multiplier). */
export function trackpadCurve(speed: number): number {
  if (speed <= 0.12) return 0.72 + (speed / 0.12) * 0.28; // 0.72x..1.0x precision zone
  if (speed <= 0.9) {
    const t = (speed - 0.12) / 0.78;
    return 1.0 + t * t * 1.35; // 1.0x..2.35x smooth progressive ramp
  }
  return Math.min(3.5, 2.35 + (speed - 0.9) * 0.95); // up to 3.5x cross-screen flick
}

export function glideDurationMs(speed: number): number {
  if (speed <= GESTURE.momentumStop) return 0;
  return (Math.log(GESTURE.momentumStop / speed) / Math.log(GESTURE.momentumDecayPerFrame)) * (1000 / 60);
}

/** How long after the glide's computed end a finger still counts as landing on a gliding page (the link's latency). */
const COAST_MARGIN_MS = 150;

type Phase = 'idle' | 'one' | 'two' | 'cooldown';
type OneMode = 'pending' | 'armed' | 'scroll' | 'drag' | 'hold' | 'right' | 'cursor' | 'ignore' | 'panview';
type TwoKind = 'pending' | 'scroll' | 'pinch';

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const centroid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export class GestureEngine {
  private phase: Phase = 'idle';

  // one finger
  private oneMode: OneMode = 'pending';
  private start: Pt = { x: 0, y: 0 };
  private startT = 0;
  private last: Pt = { x: 0, y: 0 };
  private lastT = 0;
  private maxTravel = 0;
  private twoFromScroll = false;
  private pressed = false;
  private lastTap: { t: number; p: Pt } | null = null;
  private pos: Pt = { x: 0.5, y: 0.5 }; // last position the Mac was told about
  private panV: Pt = { x: 0, y: 0 }; // px/ms, smoothed, of a one-finger picture pan
  private fling: Pt | null = null;
  private pendingRight: { t: number; p: Pt | null; c: Pt } | null = null; // a two-finger tap waiting out the double-tap window
  private three: { c0: Pt; cLast: Pt } | null = null;
  private samples: { t: number; x: number; y: number }[] = []; // where the scrolled content stood (Mac points) when, for the release speed
  private posX = 0;
  private posY = 0;
  private coastUntil = 0; // a Mac-run glide is going until about this time
  private coastStopped = false; // this press stopped a glide: lifting it again is not a tap
  private scrolling = false; // a scroll gesture is under way: its `began` went out, its `ended` has not
  private mv: Pt | null = null; // the glide after a flick lifted
  private mvT = 0;
  private gliding = false; // the glide's `begin` went out

  // two fingers
  private twoKind: TwoKind = 'pending';
  private c0: Pt = { x: 0, y: 0 };
  private d0 = 0;
  private cLast: Pt = { x: 0, y: 0 };
  private dLast = 0;
  private twoT = 0;
  private twoLastT = 0;
  private remX = 0;
  private remY = 0;

  private cursorPos: Pt = { x: 0.5, y: 0.5 };

  constructor(private readonly env: GestureEnv, private readonly sink: GestureSink) {}

  /** Where the trackpad cursor is (normalised). */
  get cursor(): Pt {
    return this.cursorPos;
  }
  setCursor(p: Pt) {
    this.cursorPos = p;
    this.sink.cursor(p);
  }

  /** After a picture pan lifted: its release velocity (px/ms) once, else null. */
  takeFling(): Pt | null {
    const f = this.fling;
    this.fling = null;
    return f;
  }

  /** True while a flick is still gliding (the caller feeds `step`). */
  get momentum(): boolean {
    return this.mv !== null;
  }

  /** One frame of the glide: scrolls by the speed left over the time since the last frame, then slows. */
  step(now: number): void {
    const v = this.mv;
    if (!v) return;
    const dt = Math.min(50, Math.max(1, now - this.mvT));
    this.mvT = now;
    this.remX += v.x * dt;
    this.remY += v.y * dt;
    this.emitGlide(this.gliding ? 'continue' : 'begin');
    this.gliding = true;
    const f = Math.pow(DECAY_PER_MS, dt);
    this.mv = { x: v.x * f, y: v.y * f };
    if (Math.hypot(this.mv.x, this.mv.y) < GESTURE.momentumStop) {
      this.mv = null;
      this.endGlide();
    }
  }

  /** A glide frame: the whole-point part as a momentum scroll (its own accumulator, so the finger remainder stays put). */
  private emitGlide(momentum: MomentumPhase) {
    const ix = Math.trunc(this.remX);
    const iy = Math.trunc(this.remY);
    this.remX -= ix;
    this.remY -= iy;
    this.sink.scroll(ix, iy, undefined, momentum);
  }

  /** True while a button is held down on the Mac by this engine. */
  get holding(): boolean {
    return this.pressed;
  }

  update(touches: readonly Pt[], now: number): void {
    const [a, b, c3] = touches;
    if (touches.length > 0 && this.mv) {
      this.mv = null; // a finger on a gliding page stops it, and the Mac hears the glide end
      this.endGlide();
      this.coastStopped = true;
    }
    if (touches.length > 0 && this.coastUntil > 0) {
      const gliding = now < this.coastUntil;
      this.coastUntil = 0;
      if (gliding) {
        this.sink.scroll(0, 0, undefined, 'end'); // the Mac's glide ends at the touch, not at a lost frame's pace
        this.coastStopped = true;
      }
    }
    if (this.three && touches.length < 3) this.finishThree();
    if (touches.length >= 3) {
      const c = { x: (a!.x + b!.x + c3!.x) / 3, y: (a!.y + b!.y + c3!.y) / 3 };
      if (this.three) this.three.cLast = c;
      else {
        this.abort();
        this.three = { c0: c, cLast: c };
      }
      return;
    }
    if (!a) return this.lift(now);
    if (!b) {
      if (this.phase === 'idle') return this.beginOne(a, now);
      if (this.phase === 'one') return this.moveOne(a, now);
      if (this.phase === 'two') {
        this.finishTwo(now);
        this.phase = 'cooldown';
      }
      return;
    }
    // two fingers
    if (this.phase === 'idle') return this.beginTwo(a, b, now);
    if (this.phase === 'one') {
      if (this.pressed || this.oneMode === 'right' || this.oneMode === 'cursor' || this.oneMode === 'drag' || this.oneMode === 'armed') return; // a gesture already owns the finger
      const wasScrolling = this.oneMode === 'scroll' || this.oneMode === 'panview';
      if (this.oneMode === 'scroll') this.endScroll();
      return this.beginTwo(a, b, now, wasScrolling);
    }
    if (this.phase === 'two') this.moveTwo(a, b, now);
  }

  /** True while a finger is down or a deferred right-click is pending (so the host only runs the tick timer when needed). */
  get needsTick(): boolean {
    return (this.phase === 'one' && this.oneMode === 'pending') || this.pendingRight !== null;
  }

  /** Milliseconds until the next timer deadline (long-press or deferred right-click), or null if none pending. */
  nextTickDelay(now: number): number | null {
    let soonest: number | null = null;
    if (this.pendingRight) {
      soonest = Math.max(0, GESTURE.doubleTapMs - (now - this.pendingRight.t));
    }
    if (this.phase === 'one' && this.oneMode === 'pending') {
      const lp = Math.max(0, GESTURE.longPressMs - (now - this.startT));
      soonest = soonest === null ? lp : Math.min(soonest, lp);
    }
    return soonest;
  }

  /** Drive long-press; call every ~50 ms while any finger is down. */
  tick(now: number): void {
    if (this.pendingRight && now - this.pendingRight.t >= GESTURE.doubleTapMs) this.flushRight();
    if (this.phase !== 'one' || this.oneMode !== 'pending') return;
    if (now - this.startT < GESTURE.longPressMs) return;
    if (this.env.mode() === 'direct') {
      // Armed, like a phone's long press: lifting now is a right click, moving on drags with the left button.
      if (this.maxTravel > GESTURE.tapSlop || !toNormalized(this.start, this.env.view(), this.env.content(), this.env.viewport())) {
        this.oneMode = 'ignore';
        return;
      }
      this.lastTap = null;
      this.sink.haptic('press');
      this.sink.armed?.(true, toNormalized(this.start, this.env.view(), this.env.content(), this.env.viewport()) ?? undefined);
      this.oneMode = 'armed';
    } else {
      this.sink.button('left', true, this.cursorPos, 1);
      this.pressed = true;
      this.pos = this.cursorPos;
      this.sink.haptic('press');
      this.sink.dragLock?.(true);
      this.oneMode = 'hold';
    }
  }

  /** The touch stream was cut (cancel, mode switch, screen left): release anything held and forget the fingers. */
  reset(): void {
    this.pendingRight = null;
    this.three = null;
    this.mv = null;
    this.coastUntil = 0;
    this.releaseHeld();
    this.phase = 'idle';
    this.oneMode = 'pending';
    this.lastTap = null;
  }

  /** Three fingers: release anything held and ignore the rest of this touch sequence. */
  private abort(): void {
    this.releaseHeld();
    this.phase = 'cooldown';
    this.lastTap = null;
  }

  // ---- one finger ----

  private beginOne(p: Pt, now: number) {
    this.flushRight();
    this.phase = 'one';
    this.oneMode = 'pending';
    this.start = p;
    this.last = p;
    this.startT = now;
    this.lastT = now;
    this.maxTravel = 0;
    this.panV = { x: 0, y: 0 };
    this.fling = null;
    this.resetSamples();
    this.remX = 0;
    this.remY = 0;
    if (this.env.mode() === 'direct' && !toNormalized(p, this.env.view(), this.env.content(), this.env.viewport())) this.oneMode = 'ignore';
  }

  private moveOne(p: Pt, now: number) {
    const direct = this.env.mode() === 'direct';
    const { view, content, viewport } = this.envs();
    const dt = Math.max(1, now - this.lastT);
    const dx = p.x - this.last.x;
    const dy = p.y - this.last.y;
    this.last = p;
    this.lastT = now;
    const travel = dist(p, this.start);
    if (travel > this.maxTravel) this.maxTravel = travel;
    if (this.oneMode === 'ignore' || this.oneMode === 'right') return;

    if (this.oneMode === 'armed') {
      if (dist(p, this.start) <= GESTURE.slop) return;
      this.sink.armed?.(false);
      const p0 = toNormalizedClamped(this.start, view, content, viewport);
      this.sink.move(p0);
      this.sink.button('left', true, p0, 1);
      this.pressed = true;
      this.oneMode = 'drag';
    } else if (this.oneMode === 'pending') {
      const startThreshold = direct && viewport.zoom <= GESTURE.panZoom ? GESTURE.scrollStart : GESTURE.slop;
      if (travel <= startThreshold) return;
      this.lastTap = null;
      this.lastTap = null;
      if (direct && viewport.zoom > GESTURE.panZoom) {
        // Photo-viewer pan: the picture catches up with the slop it has not followed yet, then sticks to the finger.
        this.oneMode = 'panview';
        this.sink.zoom(p, 1, { x: p.x - this.start.x, y: p.y - this.start.y });
        return;
      }
      if (direct) {
        // A swipe scrolls what is under the finger: the Mac pointer goes there first (the wheel has no position).
        this.sink.move(toNormalizedClamped(this.start, view, content, viewport));
        this.oneMode = 'scroll';
        this.beginScroll();
        return; // no jump: the slop distance is not scrolled
      }
      this.oneMode = 'cursor';
    }

    if (this.oneMode === 'scroll') {
      this.scrollBy(dx, dy, dt, now);
      return;
    }

    if (this.oneMode === 'panview') {
      this.sink.zoom(p, 1, { x: dx, y: dy });
      const k = 0.5; // smooth the velocity over the last few events
      this.panV = { x: this.panV.x * (1 - k) + (dx / dt) * k, y: this.panV.y * (1 - k) + (dy / dt) * k };
      return;
    }
    if (direct) {
      const q = toNormalizedClamped(p, view, content, viewport);
      this.pos = q;
      this.sink.move(q);
      return;
    }
    // trackpad (cursor or hold): macOS-inspired non-linear S-curve acceleration
    // (precision damping at slow speeds for tiny targets, smooth progressive ramp, fast flick across screen)
    const speed = Math.hypot(dx, dy) / dt; // px per ms
    const gain = GESTURE.trackpadGain * trackpadCurve(speed);
    const d = deltaToNormalized(dx * gain, dy * gain, view, content, viewport);
    const c = { x: Math.min(1, Math.max(0, this.cursorPos.x + d.x)), y: Math.min(1, Math.max(0, this.cursorPos.y + d.y)) };
    this.cursorPos = c;
    this.pos = c;
    this.sink.cursor(c);
    this.sink.move(c);
    this.followCursor(c);
  }

  /** Zoomed trackpad: keep the cursor inside the view by moving the picture when it nears an edge. */
  private followCursor(c: Pt) {
    const { view, content, viewport } = this.envs();
    if (viewport.zoom <= GESTURE.panZoom) return;
    const s = toViewPoint(c, view, content, viewport);
    const m = Math.min(view.w, view.h) * GESTURE.followMargin;
    const dx = s.x < m ? m - s.x : s.x > view.w - m ? view.w - m - s.x : 0;
    const dy = s.y < m ? m - s.y : s.y > view.h - m ? view.h - m - s.y : 0;
    if (dx !== 0 || dy !== 0) this.sink.zoom(s, 1, { x: dx, y: dy }, false);
  }

  private finishOne(now: number) {
    const direct = this.env.mode() === 'direct';
    if (this.pressed) {
      this.sink.button('left', false, this.pos, 1);
      this.pressed = false;
      if (this.oneMode === 'hold') this.sink.dragLock?.(false);
      return;
    }
    if (this.oneMode === 'scroll') {
      this.startGlide(now);
      return;
    }
    if (this.oneMode === 'armed') {
      this.sink.armed?.(false);
      const p = toNormalized(this.start, this.env.view(), this.env.content(), this.env.viewport());
      if (!p) return;
      this.sink.move(p);
      this.sink.button('right', true, p, 1);
      this.sink.button('right', false, p, 1);
      this.sink.haptic('right');
      return;
    }
    if (this.oneMode === 'panview') {
      // A finger that rested before lifting does not fling.
      if (now - this.lastT < 80 && Math.hypot(this.panV.x, this.panV.y) > 0.15) this.fling = this.panV;
      return;
    }
    if (this.oneMode !== 'pending') return;
    if (this.coastStopped) return; // the press only stopped a gliding page: it is not a click on what lies under it
    if (this.maxTravel > GESTURE.tapSlop) return; // finger moved enough to be an aborted scroll, never mis-click
    if (now - this.startT > GESTURE.tapMs) return; // a held-still touch that was not a long press: nothing
    const { view, content, viewport } = this.envs();
    const p = direct ? toNormalized(this.start, view, content, viewport) : this.cursorPos;
    if (!p) return;
    const again = this.lastTap && now - this.lastTap.t <= GESTURE.doubleTapMs && dist(this.lastTap.p, this.start) <= GESTURE.doubleTapDist;
    const count = again ? 2 : 1;
    this.lastTap = again ? null : { t: now, p: this.start };
    if (direct) this.sink.move(p);
    this.sink.button('left', true, p, count);
    this.sink.button('left', false, p, count);
  }

  // ---- two fingers ----

  private beginTwo(a: Pt, b: Pt, now: number, fromScroll = false) {
    // a pending one-finger touch is dropped without a click
    this.phase = 'two';
    this.twoKind = 'pending';
    this.twoFromScroll = fromScroll;
    this.c0 = this.cLast = centroid(a, b);
    this.d0 = this.dLast = dist(a, b);
    this.twoT = now;
    this.twoLastT = now;
    this.resetSamples();
    this.remX = 0;
    this.remY = 0;
    this.lastTap = null;
  }

  private moveTwo(a: Pt, b: Pt, now: number) {
    const c = centroid(a, b);
    const d = dist(a, b);
    if (this.twoKind === 'pending') {
      const dd = Math.abs(d - this.d0);
      const dc = dist(c, this.c0);
      if (dd > GESTURE.pinchStart && dd >= dc * GESTURE.pinchBias) {
        this.twoKind = 'pinch';
        // Catch up with everything the fingers did while undecided, so the picture is under them from the start.
        if (this.d0 > 0) this.sink.zoom(c, d / this.d0, { x: c.x - this.c0.x, y: c.y - this.c0.y });
      } else if (dc > GESTURE.scrollStart) {
        this.twoKind = 'scroll'; // no jump: the slop distance is not scrolled
        this.beginScroll();
      } else return;
      this.cLast = c;
      this.dLast = d;
      return;
    }
    if (this.twoKind === 'pinch') {
      if (this.dLast > 0) this.sink.zoom(c, d / this.dLast, { x: c.x - this.cLast.x, y: c.y - this.cLast.y });
    } else {
      this.scrollBy(c.x - this.cLast.x, c.y - this.cLast.y, Math.max(1, now - this.twoLastT), now);
    }
    this.cLast = c;
    this.dLast = d;
    this.twoLastT = now;
  }

  /** The fingers started scrolling: the Mac hears `began` first, so the app sees one gesture, not a wheel tick. */
  private beginScroll() {
    if (this.scrolling) return;
    this.scrolling = true;
    this.sink.scroll(0, 0, 'began');
  }

  /** The fingers stopped: `ended`, once (with the release speed when the Mac runs the glide). A glide that follows is its own momentum phase (as on a trackpad). */
  private endScroll(fling?: Pt) {
    if (!this.scrolling) return;
    this.scrolling = false;
    this.sink.scroll(0, 0, 'ended', undefined, fling);
  }

  /** The glide is over: the last momentum event. */
  private endGlide() {
    if (!this.gliding) return;
    this.gliding = false;
    this.sink.scroll(0, 0, undefined, 'end');
  }

  /** Finger travel (px) → Mac scroll points, keeping the sub-point remainder and the speed for a glide. */
  private scrollBy(dx: number, dy: number, dt: number, now: number) {
    const k = this.env.pointsPerPixel() * GESTURE.scrollGain;
    // Natural direction: the picture follows the fingers, so fingers up = the Mac scrolls down.
    const mx = -dx * k;
    const my = -dy * k;
    this.remX += mx;
    this.remY += my;
    this.posX += mx;
    this.posY += my;
    this.samples.push({ t: now, x: this.posX, y: this.posY });
    if (this.samples.length > 64) this.samples.shift();
    this.emitScroll();
  }

  private resetSamples() {
    this.samples = [];
    this.posX = 0;
    this.posY = 0;
  }

  /** The speed (Mac points per ms) the content was moving at as the fingers lifted at `now`; 0 for fingers that rested. */
  private releaseVelocity(now: number): Pt {
    const recent = this.samples.filter((s) => now - s.t <= GESTURE.flingWindowMs);
    const b = recent.at(-1);
    let a = recent[0];
    if (!a || !b || b.t <= a.t) return { x: 0, y: 0 };
    if (b.t - a.t < GESTURE.flingMinSpanMs) {
      // too short a span to trust: reach back for the newest sample that is old enough, else the first one
      a = [...this.samples].reverse().find((s) => b.t - s.t >= GESTURE.flingMinSpanMs) ?? this.samples[0]!;
    }
    const span = b.t - a.t;
    if (span <= 0) return { x: 0, y: 0 };
    const v = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
    const speed = Math.hypot(v.x, v.y);
    return speed > GESTURE.momentumMaxSpeed ? { x: (v.x / speed) * GESTURE.momentumMaxSpeed, y: (v.y / speed) * GESTURE.momentumMaxSpeed } : v;
  }

  private emitScroll() {
    const ix = Math.trunc(this.remX);
    const iy = Math.trunc(this.remY);
    if (ix !== 0 || iy !== 0) {
      this.remX -= ix;
      this.remY -= iy;
      this.sink.scroll(ix, iy, 'changed');
    }
  }

  /** A scroll finger lifted: a flick that was still moving glides on, one that rested does not. */
  private startGlide(now: number) {
    const v = this.releaseVelocity(now);
    const speed = Math.hypot(v.x, v.y);
    const flick = speed > GESTURE.momentumMinSpeed;
    this.gliding = false;
    if (flick && this.env.macFling?.()) {
      // The Mac runs the glide from here: one reliable message with the release speed (points per second) instead of
      // frames timed on this side and lost at random on the way.
      this.endScroll({ x: v.x * 1000, y: v.y * 1000 });
      this.coastUntil = now + glideDurationMs(speed) + COAST_MARGIN_MS;
      return;
    }
    this.endScroll(); // the finger gesture closes first; the glide is what the Mac hears next
    if (!flick) return;
    this.mv = v;
    this.mvT = now;
  }

  private finishTwo(now: number) {
    if (this.twoKind === 'scroll') this.startGlide(now);
    else if (this.twoKind === 'pinch') this.endScroll();
    const fromScroll = this.twoFromScroll;
    this.twoFromScroll = false;
    if (fromScroll || this.twoKind !== 'pending' || now - this.twoT > GESTURE.twoTapMs) return;
    // Two-finger tap = right click: under the fingers (direct) or at the cursor (trackpad) — but only
    // after the double-tap window, because a second tap right behind it means "zoom", not "menu".
    const prev = this.pendingRight;
    if (prev && now - prev.t <= GESTURE.doubleTapMs && dist(prev.c, this.c0) <= GESTURE.doubleTapDist * 2) {
      this.pendingRight = null;
      this.sink.zoomToggle(this.c0);
      return;
    }
    this.flushRight();
    const direct = this.env.mode() === 'direct';
    const { view, content, viewport } = this.envs();
    const p = direct ? toNormalized(this.c0, view, content, viewport) : this.cursorPos;
    this.pendingRight = { t: now, p, c: this.c0 };
  }

  /** The held-back right click goes out now (the window passed, or another gesture starts). */
  private flushRight() {
    const r = this.pendingRight;
    this.pendingRight = null;
    if (!r || !r.p) return;
    if (this.env.mode() === 'direct') this.sink.move(r.p);
    this.sink.button('right', true, r.p, 1);
    this.sink.button('right', false, r.p, 1);
    this.sink.haptic('right');
  }

  private finishThree() {
    const t = this.three;
    this.three = null;
    if (!t) return;
    const dx = t.cLast.x - t.c0.x;
    const dy = t.cLast.y - t.c0.y;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (Math.max(ax, ay) < GESTURE.swipe3Dist) return;
    if (ay >= ax * GESTURE.swipe3Lead) this.sink.swipe3(dy < 0 ? 'up' : 'down');
    else if (ax >= ay * GESTURE.swipe3Lead) this.sink.swipe3(dx < 0 ? 'left' : 'right');
  }

  // ---- shared ----

  private lift(now: number) {
    if (this.phase === 'one') this.finishOne(now);
    else if (this.phase === 'two') this.finishTwo(now);
    this.phase = 'idle';
    this.oneMode = 'pending';
    this.coastStopped = false;
  }

  private releaseHeld() {
    if (this.oneMode === 'armed') this.sink.armed?.(false);
    if (this.pressed) {
      this.sink.button('left', false, this.pos, 1);
      this.pressed = false;
      if (this.oneMode === 'hold') this.sink.dragLock?.(false);
    }
  }

  private envs() {
    return { view: this.env.view(), content: this.env.content(), viewport: this.env.viewport() };
  }
}
