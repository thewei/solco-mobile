// [INPUT]: the typed control-channel vocabulary in contracts/host-v3.ts (pinned by the Go Host's goldens).
// [OUTPUT]: `createSender` — builders that stamp the session-wide `seq`, clamp coordinates and refuse
//           what the Mac would drop — and `parseMacMessage`.
// [POS]: The one place a control message is composed or decoded; screens and gestures never hand-write JSON.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md（如存在）与 contracts/host-v3.ts
import { RD_LIMITS, rdMacMessageSchema, type RdButton, type RdMacMessage, type RdPhoneMessage, type RdRegion, type RdTier, type RdTransferKind, type RdViewport } from '@/contracts/host-v3';

export type RdChannelName = 'control' | 'pointer';

/** A message with the channel it must travel on: moves/scroll are loss-tolerant (`pointer`), everything else must arrive (`control`). */
export type Outgoing = { channel: RdChannelName; message: RdPhoneMessage };

export interface NormPoint {
  x: number;
  y: number;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Unicode-safe truncation by code point (never splits a surrogate pair). */
export function truncateRunes(text: string, max: number): string {
  const runes = Array.from(text);
  return runes.length <= max ? text : runes.slice(0, max).join('');
}

export function createSender(emit: (out: Outgoing) => void, displayId?: () => string | undefined) {
  let seq = 0;
  const next = () => ++seq;
  const control = (message: RdPhoneMessage) => emit({ channel: 'control', message });
  const withDisplay = <T extends object>(m: T): T & { displayId?: string } => {
    const id = displayId?.();
    return id ? { ...m, displayId: id } : m;
  };
  return {
    pointerMove(p: NormPoint) {
      emit({ channel: 'pointer', message: withDisplay({ type: 'pointer.move' as const, seq: next(), x: clamp01(p.x), y: clamp01(p.y) }) });
    },
    pointerButton(p: NormPoint, button: RdButton, down: boolean, clickCount = 1) {
      // Buttons are reliable (a lost "up" would leave the Mac dragging) and carry their own position.
      control(withDisplay({ type: 'pointer.button' as const, seq: next(), x: clamp01(p.x), y: clamp01(p.y), button, down, clickCount: Math.min(3, Math.max(1, clickCount)) }));
    },
    /**
     * A scroll with the fingers' (or the glide's) phase: the Mac posts one trackpad-style continuous wheel gesture.
     * `fling` (Mac points per second) rides on the `ended` of a flick and the Mac runs the glide itself.
     * `ordered` (a Mac that applies the phone's sequence numbers to scroll, `Info.capabilities.scrollFling`): the
     * moments that must not be lost — a gesture's `began` and `ended`, the glide's stop — go on the reliable channel,
     * and a `changed` that arrives behind them is dropped on the Mac by its `seq`.
     */
    pointerScroll(dx: number, dy: number, phase?: 'began' | 'changed' | 'ended', momentum?: 'begin' | 'continue' | 'end', fling?: { x: number; y: number }, ordered = false) {
      const cap = (v: number) => Math.round(Math.max(-RD_LIMITS.maxScrollDelta, Math.min(RD_LIMITS.maxScrollDelta, Number.isFinite(v) ? v : 0)));
      const [cx, cy] = [cap(dx), cap(dy)];
      if (cx === 0 && cy === 0 && !phase && !momentum) return;
      const speed = (v: number) => Math.round(Math.max(-RD_LIMITS.maxFlingSpeed, Math.min(RD_LIMITS.maxFlingSpeed, Number.isFinite(v) ? v : 0)));
      const [vx, vy] = fling && phase === 'ended' ? [speed(fling.x), speed(fling.y)] : [0, 0];
      const message: RdPhoneMessage = {
        type: 'pointer.scroll',
        seq: next(),
        dx: cx,
        dy: cy,
        ...(phase ? { phase } : null),
        ...(momentum ? { momentum } : null),
        ...(vx !== 0 || vy !== 0 ? { vx, vy } : null),
      };
      const mustArrive = ordered && (phase === 'began' || phase === 'ended' || momentum === 'end');
      emit({ channel: mustArrive ? 'control' : 'pointer', message });
    },
    key(code: string, down: boolean) {
      control({ type: 'key', code, down });
    },
    /** A tap of one key (down then up) — the Mac keeps order on the reliable channel. */
    tapKey(code: string) {
      control({ type: 'key', code, down: true });
      control({ type: 'key', code, down: false });
    },
    textInsert(text: string) {
      const t = truncateRunes(text, RD_LIMITS.maxTextInsertRunes);
      if (t) control({ type: 'text.insert', text: t });
    },
    clipboardSet(text: string) {
      // The Mac refuses an oversized clipboard; cut on a code-point boundary under the byte cap.
      let t = text;
      while (new TextEncoder().encode(t).length > RD_LIMITS.maxClipboardBytes) t = Array.from(t).slice(0, Math.floor(Array.from(t).length * 0.9)).join('');
      control({ type: 'clipboard.set', text: t });
    },
    clipboardGet() {
      control({ type: 'clipboard.get' });
    },
    displaySelect(displayId: string) {
      control({ type: 'display.select', displayId });
    },
    /** The resolution tier, and the frame rate (30 | 60) when it is named; a Mac that predates `fps` keeps its 30. */
    qualitySet(tier: RdTier, fps?: 30 | 60) {
      control(fps ? { type: 'quality.set', tier, fps } : { type: 'quality.set', tier });
    },
    /** Zoomed in: capture just this block of the picture (null = the whole picture again). Only for a Mac that lists `capabilities.region`. */
    regionSet(region: RdRegion | null) {
      control({ type: 'view.region', region });
    },
    /** Zoomed in on a direct link: the whole picture at the Mac display's own pixels (`regionSet(null)` ends it). Only for a Mac that lists `capabilities.native`. */
    nativeSet() {
      control({ type: 'view.region', region: null, native: true });
    },
    cursorSet(visible: boolean) {
      control({ type: 'cursor.set', visible });
    },
    privacySet(on: boolean) {
      control({ type: 'privacy.set', on });
    },
    unlockRequest() {
      control({ type: 'unlock.request' });
    },
    keyframeRequest() {
      control({ type: 'keyframe.request' });
    },
    ping(t: number) {
      control({ type: 'ping', t });
    },
    sessionEnd() {
      control({ type: 'session.end' });
    },
    releaseAll() {
      control({ type: 'input.release_all' });
    },
    statsRequest() {
      control({ type: 'stats.request' });
    },
    windowsList() {
      control({ type: 'windows.list' });
    },
    appsList() {
      control({ type: 'apps.list' });
    },
    appIconGet(bundleId: string) {
      if (bundleId) control({ type: 'app.icon.get', bundleId: bundleId.slice(0, RD_LIMITS.maxBundleIdLength) });
    },
    windowThumbGet(windowId: string, maxWidth: number = RD_LIMITS.maxThumbWidth) {
      if (windowId) control({ type: 'window.thumb.get', windowId, maxWidth: Math.min(RD_LIMITS.maxThumbWidth, Math.max(1, Math.round(maxWidth))) });
    },
    /** What the video shows next: one window (`window`) or a display. The Mac answers with a new session.state. */
    targetSelect(kind: 'display' | 'window', id: string) {
      if (id) control({ type: 'target.select', kind, id });
    },
    /** Bring the shown window forward on the Mac (it was on another Space or minimized) — controlling it needs this. */
    targetActivate() {
      control({ type: 'target.activate' });
    },
    /** Resize the shown window to the phone's screen (the Mac journals the original frame first and gives it back later). */
    windowFit(viewport: RdViewport, stageWidth?: number) {
      control(stageWidth ? { type: 'window.fit', viewport, stageWidth } : { type: 'window.fit', viewport });
    },
    /** Give the shown window back its own size now (the session goes on). */
    windowFitOff() {
      control({ type: 'window.fit.off' });
    },
    /** Ask for the menu bar of the app that owns the shown window (reading is allowed without control). */
    windowMenuGet() {
      control({ type: 'window.menu.get' });
    },
    /** One step of the shown app's own text size (⌘+ / ⌘- posted into the app), or `reset` to its own size. */
    windowZoom(dir: 'in' | 'out' | 'reset', windowId?: string) {
      control(windowId ? { type: 'window.zoom', dir, windowId } : { type: 'window.zoom', dir });
    },
    /** Close one window through its own close button (the red one); a "save changes?" dialog still appears on the Mac. */
    windowClose(windowId: string) {
      if (windowId) control({ type: 'window.close', windowId });
    },
    /** A new window in an app through its own New Window menu item (it is opened first when it is not running). */
    appNewWindow(bundleId: string) {
      if (bundleId) control({ type: 'app.new_window', bundleId: bundleId.slice(0, RD_LIMITS.maxBundleIdLength) });
    },
    /** Ask an app to quit (force only after the person confirmed: unsaved work is lost). */
    appQuit(bundleId: string, force = false) {
      if (bundleId) control(force ? { type: 'app.quit', bundleId: bundleId.slice(0, RD_LIMITS.maxBundleIdLength), force } : { type: 'app.quit', bundleId: bundleId.slice(0, RD_LIMITS.maxBundleIdLength) });
    },
    /** Press one item: an index into the menus, then into each submenu (full control only). */
    windowMenuInvoke(path: number[]) {
      control({ type: 'window.menu.invoke', path });
    },
    /** Clipboard media (Full Control): offer one image or file for the Mac's clipboard; the bytes follow on the transfer channel. */
    transferSend(id: string, kind: RdTransferKind, size: number, meta?: { name?: string; mime?: string }) {
      control({ type: 'transfer.send', id, kind, size, ...(meta?.name ? { name: truncateRunes(meta.name, 255) } : null), ...(meta?.mime ? { mime: meta.mime.slice(0, 100) } : null) });
    },
    /** Ask for what the Mac's clipboard holds (an image or its first file). */
    transferPull(kind: RdTransferKind) {
      control({ type: 'transfer.pull', kind });
    },
    transferReady(id: string) {
      control({ type: 'transfer.ready', id });
    },
    transferEnd(id: string, bytes: number) {
      control({ type: 'transfer.end', id, bytes });
    },
    transferAck(id: string, bytes: number) {
      control({ type: 'transfer.ack', id, bytes });
    },
    transferDone(id: string) {
      control({ type: 'transfer.done', id });
    },
    transferCancel(id: string) {
      control({ type: 'transfer.cancel', id });
    },
    appOpen(bundleId: string) {
      if (bundleId) control({ type: 'app.open', bundleId: bundleId.slice(0, RD_LIMITS.maxBundleIdLength) });
    },
  };
}
export type Sender = ReturnType<typeof createSender>;

export const encode = (m: RdPhoneMessage): string => JSON.stringify(m);

/** Decode one control-channel text frame; anything unknown or malformed is ignored (null), never thrown. */
export function parseMacMessage(raw: unknown): RdMacMessage | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = rdMacMessageSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
