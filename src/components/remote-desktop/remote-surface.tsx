// [INPUT]: an RdSession, its snapshot, the gesture mode and the zoom/pan viewport (owned by the screen).
// [OUTPUT]: RemoteSurface — the Mac's picture (RdVideo) laid out at zoom × the view, a transparent touch
//           layer feeding the GestureEngine, and the trackpad cursor.
// [POS]: The only component that turns raw touches into Mac input. The video surface is laid out ONCE at the
//        encoded frame's pixel size (so its buffer equals the source: no resampling, sharp when zoomed) and
//        zoom/pan are a transform of that fixed box — the compositor scales the surface, nothing is relaid
//        or reallocated while fingers move (resizing the surface per frame was what made pinch lag). The
//        transform is a Reanimated shared value written straight from the touch handler, so a pinch never
//        waits for a React render (the screen only hears of the viewport in throttled reports).
//        A tap on the black bars around the picture is not a click: it asks the screen to toggle its menus.
//        View-only sessions still pan and zoom; every pointer/scroll sink is dropped.
// [PROTOCOL]: 变更时更新此头部
import * as Haptics from 'expo-haptics';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, PixelRatio, StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDecay, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Text } from 'tamagui';

import { FULL_REGION, nextNativeRequest, nextRegionRequest, regionRenderTerms, type Region } from '@/features/remote-desktop/region';
import { GestureEngine, type GestureMode, type Swipe3 } from '@/features/remote-desktop/gestures';
import { containRect, fillHeightViewport, heightFill, IDENTITY_VIEWPORT, panBounds, pointsPerLayoutPixel, settleViewport, SHORT_FILL, toNormalized, zoomAt, type Size, type Viewport } from '@/features/remote-desktop/geometry';
import type { RdSnapshot, RdSession } from '@/features/remote-desktop/session';
import { RdVideo } from '@/lib/rd-native';
import { RdUltraVideo, ULTRA_STREAM_URL } from '@/lib/rd-ultra';
import { colors } from '@/theme/tokens';

const MemoRdVideo = memo(function MemoRdVideo({ streamURL }: { streamURL: string }) {
  if (streamURL === ULTRA_STREAM_URL) {
    return <RdUltraVideo active style={StyleSheet.absoluteFill} />;
  }
  return <RdVideo streamURL={streamURL} style={StyleSheet.absoluteFill} />;
});

const RIPPLE_SIZE = 44;
/** A flicked scroll glides in frames of this length until it slows to a stop. */
const GLIDE_MS = 16;
/** The screen needs the zoom only for its reset chip, so reports are throttled (and flushed when the fingers lift). */
const REPORT_MS = 120;
const FALLBACK_CONTENT: Size = { w: 16, h: 9 };
/** Per-ms velocity decay of a picture fling (photo-viewer feel). */
const FLING_DECELERATION = 0.997;
/** Zoom a double two-finger tap goes to. */
const DOUBLE_TAP_ZOOM = 2.5;
const SPRING = { damping: 26, stiffness: 260, mass: 1 } as const;
const TAP_MS = 350;
const TAP_SLOP = 12;
/** A zoom/pan must rest this long before a block is asked for: every change restarts the Mac's capture. */
const REGION_SETTLE_MS = 280;
/** While a drag is moving, a re-aim of the block (view near its edge) is sent at most this often. */
const REGION_LEAD_GAP_MS = 300;
const sameRequest = (a: Region | null | undefined, b: Region | null | undefined): boolean =>
  a === b || (!!a && !!b && Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3 && Math.abs(a.w - b.w) < 1e-3 && Math.abs(a.h - b.h) < 1e-3);

function RemoteSurfaceInner({
  session,
  snap,
  gestureMode,
  viewport,
  onViewport,
  fill = 'width',
  onShort,
  onTouchBegan,
  onBackdropTap,
  onSwipe3,
  flingOk = false,
  regionOk = false,
  nativeOk = false,
}: {
  session: RdSession;
  snap: RdSnapshot;
  gestureMode: GestureMode;
  viewport: Viewport;
  onViewport: (next: Viewport) => void;
  /** Window mode: how the picture meets the view — whole width (bars above and below when it is short) or the full height from its left edge. */
  fill?: 'width' | 'height';
  /** Tells the screen whether a window's picture is short in this view (fills less of the height than SHORT_FILL). */
  onShort?: (short: boolean) => void;
  /** First finger down — the screen hides its toolbars. */
  onTouchBegan: () => void;
  /** A tap on the black bars around the picture — the screen toggles its menus. */
  onBackdropTap: () => void;
  /** Three fingers swiped — the screen sends the matching macOS shortcut. */
  onSwipe3: (dir: Swipe3) => void;
  /** The Mac runs the glide after a flick and keeps scroll in order (`Info.capabilities.scrollFling`). */
  flingOk?: boolean;
  /** The Mac captures just the zoomed-in block on request (`Info.capabilities.region`). */
  regionOk?: boolean;
  /** The Mac sends the whole picture at its display's own pixels on request (`Info.capabilities.native`); used while the link is a direct LAN pair. */
  nativeOk?: boolean;
}) {
  const [view, setView] = useState<Size>({ w: 0, h: 0 });
  // The viewport the touch handler works on; the `viewport` prop is only its (throttled) echo.
  const vp = useRef<Viewport>(viewport);
  const lastReport = useRef(0);
  const baseSV = useSharedValue(1);
  const zoomSV = useSharedValue(viewport.zoom);
  const panXSV = useSharedValue(viewport.panX);
  const panYSV = useSharedValue(viewport.panY);
  // The trackpad cursor is the normalised point + the picture's letterbox, mapped on the UI thread with the
  // very same zoom/pan the video uses, so it can never lag or drift from the picture (springs included).
  const curNX = useSharedValue(0.5);
  const curNY = useSharedValue(0.5);
  const curScale = useSharedValue(1);
  const curPressed = useSharedValue(0);
  const curDragLock = useSharedValue(0);
  const armedX = useSharedValue(-100);
  const armedY = useSharedValue(-100);
  const armedScale = useSharedValue(0.6);
  const armedOpacity = useSharedValue(0);
  const viewWSV = useSharedValue(0);
  const viewHSV = useSharedValue(0);
  const fitXSV = useSharedValue(0);
  const fitYSV = useSharedValue(0);
  const fitWSV = useSharedValue(1);
  const fitHSV = useSharedValue(1);
  // Region capture: the frame holds a block of the picture; these three numbers place it (see features/remote-desktop/region.ts).
  const kzSV = useSharedValue(1);
  const qxSV = useSharedValue(0);
  const qySV = useSharedValue(0);
  const content: Size = snap.state ? { w: snap.state.width, h: snap.state.height } : FALLBACK_CONTENT;
  const display = snap.state?.displays.find((d) => d.id === snap.state?.displayId);
  // The surface box: the frame's own pixel size in layout units, so its buffer is the source frame. The
  // transform below shrinks it to the letterbox at zoom 1.
  const fit = containRect(view, content);
  // The frame the video really is: the whole picture's size, or — while the Mac captures a block — that block's own pixels.
  const region: Region | null = snap.state?.region ?? null;
  const frame: Size = snap.state?.frameWidth && snap.state.frameHeight ? { w: snap.state.frameWidth, h: snap.state.frameHeight } : content;
  const frameFit = containRect(view, frame);
  const box: Size = snap.state ? { w: frame.w / PixelRatio.get(), h: frame.h / PixelRatio.get() } : { w: fit.w, h: fit.h };
  const baseScale = box.w > 0 ? frameFit.w / box.w : 1;
  const terms = regionRenderTerms(view, content, region ?? FULL_REGION, frame);
  // Sync SharedValues in useLayoutEffect before paint so native/region frame-size transitions never flash 1 frame at the old scale.
  useLayoutEffect(() => {
    kzSV.value = terms.kz;
    qxSV.value = terms.qx;
    qySV.value = terms.qy;
  }, [terms.kz, terms.qx, terms.qy, kzSV, qxSV, qySV]);
  useLayoutEffect(() => {
    baseSV.value = baseScale;
    viewWSV.value = view.w;
    viewHSV.value = view.h;
    fitXSV.value = fit.x;
    fitYSV.value = fit.y;
    fitWSV.value = fit.w;
    fitHSV.value = fit.h;
  }, [baseScale, baseSV, view.w, view.h, fit.x, fit.y, fit.w, fit.h, viewWSV, viewHSV, fitXSV, fitYSV, fitWSV, fitHSV]);
  // Zoomed in and at rest: ask the Mac for just the block on screen, so the pixels are real instead of stretched. What the Mac
  // confirms (`state.region`) decides the next ask; an answer that never comes is not asked again until the state changes.
  const lastAsked = useRef<Region | null | undefined>(undefined);
  const nativeAsked = useRef<boolean | undefined>(undefined);
  // Native whole picture beats a block that must be re-aimed on every pan, but costs bandwidth: enable on direct LAN
  // (both WebRTC host and Apple Ultra Stream) or while it already runs, so one stats blip does not tear it down.
  const native = snap.state?.native === true;
  const isDirectOrUltra = snap.streamURL === ULTRA_STREAM_URL || snap.stats?.pathType === 'ultra' || snap.stats?.pathType === 'host';
  const nativeOn = regionOk && nativeOk && (isDirectOrUltra || native);
  const confirmedKey = `${native}|${snap.state?.region?.x}|${snap.state?.region?.y}|${snap.state?.region?.w}|${snap.state?.region?.h}|${snap.state?.displayId}|${snap.state?.target}|${content.w}x${content.h}`;
  useEffect(() => {
    lastAsked.current = undefined;
    nativeAsked.current = undefined;
  }, [confirmedKey]);
  const lastSentAt = useRef(0);
  const lastPanSample = useRef<{ x: number; y: number; at: number } | null>(null);
  useEffect(() => {
    if (!regionOk || !snap.state || view.w <= 0 || content.w <= 0) return;
    if (nativeOn) {
      const timer = setTimeout(() => {
        const ask = nextNativeRequest(live.current.view, live.current.content, vp.current, PixelRatio.get(), live.current.native);
        if (ask === undefined || ask === nativeAsked.current) return;
        nativeAsked.current = ask;
        if (ask) session.send.nativeSet();
        else session.send.regionSet(null);
      }, REGION_SETTLE_MS);
      return () => clearTimeout(timer);
    }
    const now = Date.now();
    const prevPan = lastPanSample.current;
    const dt = prevPan ? Math.max(16, now - prevPan.at) : 0;
    const panVelocity = prevPan && dt > 0 && dt < 600 ? { x: (vp.current.panX - prevPan.x) / dt, y: (vp.current.panY - prevPan.y) / dt } : undefined;
    lastPanSample.current = { x: vp.current.panX, y: vp.current.panY, at: now };
    // Mid-gesture: re-aim the block before the view runs off it (a black edge otherwise), at a bounded rate.
    if (now - lastSentAt.current >= REGION_LEAD_GAP_MS) {
      const lead = nextRegionRequest(live.current.view, live.current.content, vp.current, live.current.region, true, panVelocity);
      if (lead && !sameRequest(lead, lastAsked.current)) {
        lastAsked.current = lead;
        lastSentAt.current = Date.now();
        session.send.regionSet(lead);
      }
    }
    const timer = setTimeout(() => {
      const next = nextRegionRequest(live.current.view, live.current.content, vp.current, live.current.region);
      if (next === undefined || sameRequest(next, lastAsked.current)) return;
      lastAsked.current = next;
      lastSentAt.current = Date.now();
      session.send.regionSet(next);
    }, REGION_SETTLE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the timer reads the latest layout through refs
  }, [regionOk, nativeOn, viewport.zoom, viewport.panX, viewport.panY, confirmedKey, view.w, view.h, session]);
  const swipe = useRef(onSwipe3);
  swipe.current = onSwipe3;

  // The engine reads the latest values through a ref, so it is built once per session.
  const live = useRef({ view, content, gestureMode, control: snap.mode === 'full', macWidth: snap.state?.pointWidth ?? display?.width ?? 1440, flingOk, region, native });
  live.current = { view, content, gestureMode, control: snap.mode === 'full', macWidth: snap.state?.pointWidth ?? display?.width ?? 1440, flingOk, region, native };
  const report = useRef(onViewport);
  report.current = onViewport;
  const echo = useRef(viewport);
  echo.current = viewport;

  // Zoom/pan: write the shared values now (UI thread paints the next frame), tell the screen a little later.
  function applyViewport(next: Viewport, flush = false) {
    vp.current = next;
    zoomSV.value = next.zoom;
    panXSV.value = next.panX;
    panYSV.value = next.panY;
    const now = Date.now();
    if (flush || now - lastReport.current >= REPORT_MS) {
      lastReport.current = now;
      report.current(next);
    }
  }

  // A fling is animated on the UI thread; the JS working copy catches up when it settles or a finger lands.
  const flinging = useRef(false);
  function syncFromAnimation(flush: boolean) {
    flinging.current = false;
    applyViewport({ zoom: zoomSV.value, panX: panXSV.value, panY: panYSV.value }, flush);
  }
  /** Spring the picture to a resting viewport (limits, snap to 1×, double-tap zoom); the UI thread owns it meanwhile. */
  function animateTo(target: Viewport) {
    flinging.current = true;
    const done = (finished?: boolean) => {
      'worklet';
      if (finished) scheduleOnRN(syncFromAnimation, true);
    };
    zoomSV.value = withSpring(target.zoom, SPRING, done);
    panXSV.value = withSpring(target.panX, SPRING);
    panYSV.value = withSpring(target.panY, SPRING);
  }
  function toggleZoom(focal: { x: number; y: number }) {
    const cur = vp.current;
    animateTo(cur.zoom > 1.2 ? IDENTITY_VIEWPORT : zoomAt(cur, live.current.view, focal, DOUBLE_TAP_ZOOM / cur.zoom, undefined, false, live.current.content));
  }
  function startFling(v: { x: number; y: number }) {
    const { view: vw, content: cs } = live.current;
    const { x: maxX, y: maxY } = panBounds(vp.current.zoom, vw, cs);
    flinging.current = true;
    const settled = (finished?: boolean) => {
      'worklet';
      if (finished) scheduleOnRN(syncFromAnimation, true);
    };
    panXSV.value = withDecay({ velocity: v.x * 1000, clamp: [-maxX, maxX], deceleration: FLING_DECELERATION }, settled);
    panYSV.value = withDecay({ velocity: v.y * 1000, clamp: [-maxY, maxY], deceleration: FLING_DECELERATION }, settled);
  }

  // Moving the trackpad cursor writes two numbers; nothing renders.
  function placeCursor() {
    curNX.value = engine.cursor.x;
    curNY.value = engine.cursor.y;
  }

  // UI-thread tap ripple for direct-mode tactile feedback (zero React state churn).
  const rippleX = useSharedValue(-100);
  const rippleY = useSharedValue(-100);
  const rippleScale = useSharedValue(0.4);
  const rippleOpacity = useSharedValue(0);
  const triggerRipple = (nx: number, ny: number) => {
    const vw = viewWSV.value;
    const vh = viewHSV.value;
    const ux = fitXSV.value + nx * fitWSV.value;
    const uy = fitYSV.value + ny * fitHSV.value;
    rippleX.value = (ux - vw / 2) * zoomSV.value + vw / 2 + panXSV.value - RIPPLE_SIZE / 2;
    rippleY.value = (uy - vh / 2) * zoomSV.value + vh / 2 + panYSV.value - RIPPLE_SIZE / 2;
    rippleScale.value = 0.45;
    rippleOpacity.value = 0.72;
    rippleScale.value = withTiming(1.15, { duration: 240, easing: Easing.out(Easing.cubic) });
    rippleOpacity.value = withTiming(0, { duration: 260, easing: Easing.out(Easing.quad) });
  };

  // Coalesce high-frequency 120Hz touch moves to at most one send per animation frame,
  // flushing immediately before any button/scroll event so clicks and drags stay strictly ordered.
  const pendingMove = useRef<{ x: number; y: number } | null>(null);
  const moveRaf = useRef<number | null>(null);
  const flushMove = () => {
    if (moveRaf.current !== null) {
      cancelAnimationFrame(moveRaf.current);
      moveRaf.current = null;
    }
    const p = pendingMove.current;
    if (p) {
      pendingMove.current = null;
      if (live.current.control) session.send.pointerMove(p);
    }
  };
  const scheduleMove = (p: { x: number; y: number }) => {
    pendingMove.current = p;
    if (moveRaf.current === null) {
      moveRaf.current = requestAnimationFrame(() => {
        moveRaf.current = null;
        const latest = pendingMove.current;
        if (latest) {
          pendingMove.current = null;
          if (live.current.control) session.send.pointerMove(latest);
        }
      });
    }
  };
  useEffect(
    () => () => {
      if (moveRaf.current !== null) cancelAnimationFrame(moveRaf.current);
      pendingMove.current = null;
    },
    [],
  );

  const engine = useMemo(
    () =>
      new GestureEngine(
        {
          view: () => live.current.view,
          content: () => live.current.content,
          viewport: () => vp.current,
          mode: () => live.current.gestureMode,
          macFling: () => live.current.flingOk,
          pointsPerPixel: () => {
            const { view: v, content: c, macWidth } = live.current;
            return pointsPerLayoutPixel(v, c, vp.current.zoom, macWidth);
          },
        },
        {
          move: (p) => scheduleMove(p),
          button: (b, down, p, count) => {
            flushMove();
            if (down && (live.current.gestureMode === 'direct' || b === 'right')) triggerRipple(p.x, p.y);
            if (live.current.gestureMode === 'trackpad') {
              if (down) {
                if (b === 'left' && curDragLock.value < 0.5) {
                  void Haptics.selectionAsync().catch(() => {});
                }
                curScale.value = withSpring(b === 'right' ? 1.24 : 0.78, { damping: 18, stiffness: 420 });
                curPressed.value = withTiming(1, { duration: 90 });
              } else {
                curScale.value = withSpring(1, { damping: 16, stiffness: 360 });
                curPressed.value = withTiming(0, { duration: 140 });
              }
            }
            if (live.current.control) session.send.pointerButton(p, b, down, count);
          },
          scroll: (dx, dy, phase, momentum, fling) => {
            flushMove();
            if (live.current.control) session.send.pointerScroll(dx, dy, phase, momentum, fling, live.current.flingOk);
          },
          zoom: (focal, factor, pan, liveFingers = true) => applyViewport(zoomAt(vp.current, live.current.view, focal, factor, pan, liveFingers, live.current.content)),
          zoomToggle: (focal) => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            toggleZoom(focal);
          },
          swipe3: (dir) => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            swipe.current(dir);
          },
          cursor: () => placeCursor(),
          dragLock: (active) => {
            if (active) {
              curDragLock.value = withSpring(1, { damping: 16, stiffness: 320 });
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
            } else {
              curDragLock.value = withTiming(0, { duration: 160, easing: Easing.out(Easing.quad) });
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            }
          },
          armed: (active, p) => {
            if (active && p) {
              const vw = viewWSV.value;
              const vh = viewHSV.value;
              const ux = fitXSV.value + p.x * fitWSV.value;
              const uy = fitYSV.value + p.y * fitHSV.value;
              armedX.value = (ux - vw / 2) * zoomSV.value + vw / 2 + panXSV.value - RIPPLE_SIZE / 2;
              armedY.value = (uy - vh / 2) * zoomSV.value + vh / 2 + panYSV.value - RIPPLE_SIZE / 2;
              armedScale.value = 0.65;
              armedOpacity.value = 0.9;
              armedScale.value = withSpring(1.12, { damping: 15, stiffness: 280 });
            } else {
              armedOpacity.value = withTiming(0, { duration: 140 });
              armedScale.value = withTiming(0.85, { duration: 140 });
            }
          },
          haptic: (kind) => void Haptics.impactAsync(kind === 'right' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light).catch(() => {}),
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sinks reach everything through refs and shared values
    [session],
  );

  // An outside change (Reset zoom, a display switch) wins over the working copy.
  useEffect(() => {
    const cur = vp.current;
    if (Math.abs(cur.zoom - viewport.zoom) > 1e-3 || Math.abs(cur.panX - viewport.panX) > 0.5 || Math.abs(cur.panY - viewport.panY) > 0.5) {
      applyViewport(viewport, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyViewport only touches refs and shared values
  }, [viewport]);

  // A window whose picture is short in this view can be shown by its full height instead; the pan then runs along the width.
  const short = snap.state?.target === 'window' && view.h > 0 && heightFill(view, content) < SHORT_FILL;
  useEffect(() => {
    onShort?.(short);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callback is the screen's setter
  }, [short]);
  const lastFill = useRef<'width' | 'height'>('width');
  useEffect(() => {
    if (view.w <= 0) return;
    if (fill === 'height') applyViewport(fillHeightViewport(view, content), true);
    else if (lastFill.current === 'height') applyViewport(IDENTITY_VIEWPORT, true);
    lastFill.current = fill;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyViewport only touches refs and shared values
  }, [fill, view.w, view.h, content.w, content.h]);

  // Schedule a single exact timeout for the next long-press / deferred right-click deadline (zero 50ms polling jitter).
  const tickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTick = () => {
    if (tickTimer.current) clearTimeout(tickTimer.current);
    tickTimer.current = null;
  };
  const syncTick = () => {
    stopTick();
    const delay = engine.nextTickDelay(Date.now());
    if (delay !== null) {
      tickTimer.current = setTimeout(() => {
        tickTimer.current = null;
        engine.tick(Date.now());
        syncTick();
      }, delay);
    }
  };
  useEffect(() => stopTick, []);

  // A flicked scroll keeps gliding after the finger lifts: frames run only while the engine says it is moving.
  const glide = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopGlide = () => {
    if (glide.current) clearInterval(glide.current);
    glide.current = null;
  };
  const startGlide = () => {
    if (glide.current) return;
    glide.current = setInterval(() => {
      engine.step(Date.now());
      if (!engine.momentum) stopGlide();
    }, GLIDE_MS);
  };
  useEffect(() => stopGlide, []);

  // A mode switch, link drop (Snug 5f386aa), or leaving the screen must not leave a gesture or button held on the Mac.
  useEffect(() => {
    stopGlide();
    stopTick();
    engine.reset();
    placeCursor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- placeCursor reads refs
  }, [engine, gestureMode]);
  const isReconnecting = snap.reconnecting !== null;
  useEffect(() => {
    if (!isReconnecting) return;
    stopGlide();
    stopTick();
    engine.reset();
    placeCursor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- placeCursor reads refs
  }, [engine, isReconnecting]);
  useEffect(
    () => () => {
      engine.reset();
      session.releaseAll();
    },
    [engine, session],
  );

  // A single finger that lands on the black bars is a menu gesture, not input.
  const pad = useRef({ ignore: false, t0: 0, x0: 0, y0: 0, moved: false });
  const touchStart = (e: GestureResponderEvent) => {
    const ts = e.nativeEvent.touches;
    const g = pad.current;
    if (flinging.current) {
      // A finger landing on a drifting picture stops it where it is.
      cancelAnimation(zoomSV);
      cancelAnimation(panXSV);
      cancelAnimation(panYSV);
      syncFromAnimation(false);
    }
    if (ts.length === 1) {
      const { view: v, content: c } = live.current;
      g.ignore = toNormalized({ x: ts[0]!.locationX, y: ts[0]!.locationY }, v, c, vp.current) === null;
      g.t0 = Date.now();
      g.x0 = ts[0]!.locationX;
      g.y0 = ts[0]!.locationY;
      g.moved = false;
    } else if (ts.length >= 2) {
      g.ignore = false;
    }
    if (g.ignore) return;
    onTouchBegan();
    touches(e);
  };
  const touchMove = (e: GestureResponderEvent) => {
    const g = pad.current;
    if (g.ignore) {
      const t = e.nativeEvent.touches[0];
      if (t && Math.hypot(t.locationX - g.x0, t.locationY - g.y0) > TAP_SLOP) g.moved = true;
      return;
    }
    touches(e);
  };
  const touchEnd = (e: GestureResponderEvent) => {
    const g = pad.current;
    if (g.ignore) {
      if (e.nativeEvent.touches.length === 0) {
        g.ignore = false;
        if (!g.moved && Date.now() - g.t0 < TAP_MS) onBackdropTap();
      }
      return;
    }
    touches(e);
  };

  const touches = (e: GestureResponderEvent) => {
    engine.update(e.nativeEvent.touches.map((t) => ({ x: t.locationX, y: t.locationY })), Date.now());
    syncTick();
    if (engine.momentum) startGlide();
    const cur = vp.current;
    const echoed = echo.current;
    if (e.nativeEvent.touches.length === 0) {
      const fling = engine.takeFling();
      // Past a limit (stretched, or hardly zoomed): spring to rest. Otherwise a quick release keeps gliding.
      const rest = settleViewport(cur, live.current.view, live.current.content);
      if (Math.abs(rest.zoom - cur.zoom) > 1e-3 || Math.abs(rest.panX - cur.panX) > 0.5 || Math.abs(rest.panY - cur.panY) > 0.5) {
        animateTo(rest);
        return;
      }
      if (fling) {
        startFling(fling);
        return;
      }
    }
    if (e.nativeEvent.touches.length === 0 && (cur.zoom !== echoed.zoom || cur.panX !== echoed.panX || cur.panY !== echoed.panY)) {
      lastReport.current = Date.now();
      report.current(cur); // the fingers lifted: the screen gets the final viewport
    }
  };

  const boxStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: panXSV.value + zoomSV.value * qxSV.value },
      { translateY: panYSV.value + zoomSV.value * qySV.value },
      { scale: baseSV.value * zoomSV.value * kzSV.value },
    ],
  }));
  const cursorStyle = useAnimatedStyle(() => {
    const vw = viewWSV.value;
    const vh = viewHSV.value;
    const ux = fitXSV.value + curNX.value * fitWSV.value;
    const uy = fitYSV.value + curNY.value * fitHSV.value;
    return {
      borderColor: curPressed.value > 0.5 ? 'rgba(10,132,255,0.95)' : 'rgba(255,255,255,0.95)',
      backgroundColor: curPressed.value > 0.5 ? 'rgba(10,132,255,0.34)' : 'rgba(255,255,255,0.28)',
      transform: [
        { translateX: (ux - vw / 2) * zoomSV.value + vw / 2 + panXSV.value - 9 },
        { translateY: (uy - vh / 2) * zoomSV.value + vh / 2 + panYSV.value - 9 },
        { scale: curScale.value },
      ],
    };
  });
  const dragRingStyle = useAnimatedStyle(() => {
    const vw = viewWSV.value;
    const vh = viewHSV.value;
    const ux = fitXSV.value + curNX.value * fitWSV.value;
    const uy = fitYSV.value + curNY.value * fitHSV.value;
    const active = curDragLock.value;
    return {
      opacity: active,
      transform: [
        { translateX: (ux - vw / 2) * zoomSV.value + vw / 2 + panXSV.value - 18 },
        { translateY: (uy - vh / 2) * zoomSV.value + vh / 2 + panYSV.value - 18 },
        { scale: 0.72 + active * 0.42 },
      ],
    };
  });
  const armedStyle = useAnimatedStyle(() => ({
    opacity: armedOpacity.value,
    transform: [{ translateX: armedX.value }, { translateY: armedY.value }, { scale: armedScale.value }],
  }));
  const rippleStyle = useAnimatedStyle(() => ({
    opacity: rippleOpacity.value,
    transform: [{ translateX: rippleX.value }, { translateY: rippleY.value }, { scale: rippleScale.value }],
  }));
  const showCursor = gestureMode === 'trackpad' && snap.mode === 'full';

  return (
    <View
      style={styles.root}
      onLayout={(e: LayoutChangeEvent) => {
        const { width, height } = e.nativeEvent.layout;
        setView({ w: width, h: height });
      }}
    >
      {snap.streamURL && view.w > 0 ? (
        <Animated.View
          style={[
            styles.video,
            { width: box.w, height: box.h, left: (view.w - box.w) / 2, top: (view.h - box.h) / 2, opacity: isReconnecting ? 0.72 : 1 },
            boxStyle,
          ]}
        >
          <MemoRdVideo streamURL={snap.streamURL} />
        </Animated.View>
      ) : null}
      {!snap.streamURL ? (
        <View style={styles.waiting} pointerEvents="none">
          <ActivityIndicator color={colors.textMuted} />
          <Text color={colors.textMuted} fontSize={13} marginTop="$2">Waiting for the Mac’s screen…</Text>
        </View>
      ) : null}
      <Animated.View pointerEvents="none" style={[styles.ripple, rippleStyle]} />
      <Animated.View pointerEvents="none" style={[styles.armedHalo, armedStyle]} />
      {showCursor ? (
        <>
          <Animated.View pointerEvents="none" style={[styles.dragRing, dragRingStyle]} />
          <Animated.View pointerEvents="none" style={[styles.cursor, cursorStyle]} />
        </>
      ) : null}
      <View
        style={StyleSheet.absoluteFill}
        onTouchStart={touchStart}
        onTouchMove={touchMove}
        onTouchEnd={touchEnd}
        onTouchCancel={() => (pad.current.ignore = false, stopTick(), flushMove(), engine.reset())}
        accessibilityLabel="Mac screen"
      />
    </View>
  );
}

/** Shield RemoteSurface from 2 s pong/rttMs/stats snapshot churn. */
export const RemoteSurface = memo(RemoteSurfaceInner, (prev, next) =>
  prev.session === next.session &&
  prev.gestureMode === next.gestureMode &&
  prev.viewport === next.viewport &&
  prev.fill === next.fill &&
  prev.flingOk === next.flingOk &&
  prev.regionOk === next.regionOk &&
  prev.nativeOk === next.nativeOk &&
  prev.snap.streamURL === next.snap.streamURL &&
  prev.snap.mode === next.snap.mode &&
  prev.snap.state === next.snap.state &&
  prev.snap.reconnecting === next.snap.reconnecting,
);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  video: { position: 'absolute' },
  waiting: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  ripple: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: RIPPLE_SIZE,
    height: RIPPLE_SIZE,
    borderRadius: RIPPLE_SIZE / 2,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.85)',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  dragRing: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: 'rgba(10,132,255,0.78)',
    backgroundColor: 'rgba(10,132,255,0.14)',
  },
  armedHalo: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: RIPPLE_SIZE,
    height: RIPPLE_SIZE,
    borderRadius: RIPPLE_SIZE / 2,
    borderWidth: 2,
    borderColor: 'rgba(10,132,255,0.9)',
    backgroundColor: 'rgba(10,132,255,0.16)',
  },
  cursor: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.95)',
    backgroundColor: 'rgba(255,255,255,0.28)',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
});
