// [INPUT]: a Host seam (`remoteDesktopSession`, optional ICE servers), a peer factory (lib/rd-native.ts in
//          the app, a fake in tests) and the control-channel frames the Mac sends.
// [OUTPUT]: `RdSession` — one Remote Desktop connection as an observable store (`subscribe` /
//           `getSnapshot`): status requesting → connecting → live → ended | failed, the Mac's session
//           state, stream URL, stats, round-trip time, notices and incoming clipboard text; plus the
//           Sender the gestures/keys drive, already routed to the right data channel.
// [POS]: The connection state machine of the phone's Remote Desktop. It owns the 2 s ping, the
//        silence watchdog (degraded after 5 s, link lost after 10 s with no pong) and the rule that a
//        View-only session never sends input. A link that dies after it was live is not a failure: the
//        session stays `live` with `reconnecting` set, the last picture stays frozen on screen, and new
//        offers are made on a short ladder (the Mac swaps in the new link of the same phone at once) until
//        the first control message returns and the picture resumes — or two minutes pass and it fails.
//        `nudge()` (network changed, app foregrounded) probes a live link or skips the wait. Window fit
//        (`setViewport` / `setFit`, `reconcileFit`): the shown window is fitted to the phone's screen once per
//        window + viewport (rotation debounced 0.3 s), given back on Original, left alone when the Mac says it
//        cannot be resized or the person at the Mac put it back; a new link starts unfitted and is reconciled
//        after the window is chosen again. App menu (`menu`, `loadMenu` / `pressMenu`): the shown window's menu bar
//        is asked for once per window, forgotten with it; `menu_unavailable` hides the button. Clipboard media (`transferUpload` / `transferDownload`, snapshot `transfer`): one image or file at a time through `TransferClient` (transfer.ts), Full Control on a live link only, failed with `link` when the link goes. No React and no react-native-webrtc here.
// [PROTOCOL]: 变更时更新此头部
import { HostV3Error } from '@/lib/host-client-v3';
import { RD_PROTOCOL, type RdIceCandidate, type RdTransferKind, type P2PIceServer, type RdAnswer, type RdApp, type RdMenuItem, type RdMode, type RdOffer, type RdSessionState, type RdStats, type RdTier, type RdViewport, type RdWindow, type RD_APP_OPEN_FAILURES, type RD_GONE_REASONS } from '@/contracts/host-v3';
import { DEFAULT_DISPLAY_SIZE, MAX_STAGE_WIDTH, stageWidthFor, type DisplaySize } from './display-size';
import type { IconCache } from './icon-cache';
import { REFUSAL_COPY } from './quality';
import { ATTEMPT_TIMEOUT_MS, PROBE_MS, SIGNAL_TIMEOUT_MS, RECONNECT_TIER, RECONNECT_WINDOW_MS, RESTORE_AFTER_MS, reconnectDelay } from './reconnect';
import { encodePointerBinary } from './pointer-binary';
import { createSender, parseMacMessage, encode, type Outgoing, type Sender } from './protocol';
import { TransferClient, type DownloadOffer, type DownloadSink, type TransferSender, type TransferView, type UploadSource } from './transfer';

export type RdStatus = 'idle' | 'requesting' | 'connecting' | 'live' | 'ended' | 'failed';
export type PeerState = 'connected' | 'disconnected' | 'failed' | 'closed';

export interface PeerEvents {
  onStream(streamURL: string): void;
  onControlOpen(): void;
  onControlClose(): void;
  onPointerOpen(): void;
  onControlText(text: string): void;
  /** A binary chunk on the `transfer` channel (a Mac → phone clipboard transfer); optional so a peer without the channel stays valid. */
  onTransferData?(data: Uint8Array): void;
  onState(state: PeerState): void;
}
export interface RdPeer {
  /** Create a WebRTC offer (complete non-trickle by default, or immediate Trickle ICE when options.trickle is true). */
  createOffer(options?: { trickle?: boolean; onCandidate?: (cand: RdIceCandidate) => void }): Promise<string>;
  accept(answerSdp: string): Promise<void>;
  addIceCandidate?(cand: RdIceCandidate): Promise<void>;
  sendControl(text: string): boolean;
  sendPointer(text: string): boolean;
  /** Compact binary frame on the unreliable `pointer` channel (optional for test fakes). */
  sendPointerBinary?(data: Uint8Array): boolean;
  /** Zero-allocation native scalar pointer.move fast path (Apple Ultra Stream). */
  sendPointerMove?(x: number, y: number, seq: number): boolean;
  /** Zero-allocation native scalar pointer.scroll fast path (Apple Ultra Stream). */
  sendPointerScroll?(dx: number, dy: number, phase: number, momentum: number, seq: number): boolean;
  /** One binary chunk on the reliable `transfer` channel; false when it is not open (absent = no such channel). */
  sendTransfer?(data: Uint8Array): boolean;
  close(): void;
}
export type RdPeerFactory = (iceServers: P2PIceServer[], events: PeerEvents) => RdPeer;

export interface RdHost {
  remoteDesktopSession(offer: RdOffer): Promise<RdAnswer>;
  remoteDesktopIce?(sessionId: string, candidates: RdIceCandidate[]): Promise<void>;
}

/**
 * Window mode: what the Apps page shows. The Mac's window titles, app names, icons and thumbnails are its screen
 * content: they live here in memory for this session only and are never logged or written anywhere.
 */
export interface RdWindowCatalog {
  windows: RdWindow[] | null;
  apps: RdApp[] | null;
  /** bundleId → 64 px PNG (base64). */
  icons: Record<string, string>;
  /** windowId → small JPEG (base64), only for rows on screen (`forgetThumb` drops the rest). */
  thumbs: Record<string, string>;
  /** A launch is in flight (the Mac answered `app.open`, no window yet). */
  opening: string | null;
  openFailed: { bundleId: string; reason: (typeof RD_APP_OPEN_FAILURES)[number] } | null;
  /** The shown window left (closed, its app quit, minimized, hidden): the session waits for a new choice. */
  gone: { windowId: string; reason: (typeof RD_GONE_REASONS)[number]; /** the app it belonged to (named from the session state before it changed) */ app?: string } | null;
  /** The app being asked to quit (the row keeps its progress state). */
  quitting: string | null;
  /** An app that did not quit in time: usually a "save changes?" dialog is waiting on the Mac, so a force quit is offered. */
  quitPending: string | null;
  /** Apps whose menu bar has no New Window item (measured: an attempt was refused): the entry is not offered again. */
  noNewWindow: string[];
  /** The shown window's app has no text zoom we may press (the Mac's allow list): the control is not offered again. */
  zoomUnavailable: string | null;
}

const EMPTY_CATALOG: RdWindowCatalog = { windows: null, apps: null, icons: {}, thumbs: {}, opening: null, openFailed: null, gone: null, quitting: null, quitPending: null, noNewWindow: [], zoomUnavailable: null };
/** Thumbnails kept at once: a screenful and a little more (O(1) Map LRU). */
const THUMB_CACHE = 24;
/** Re-use a cached thumbnail without re-requesting from the Mac while it is this fresh. */
const THUMB_STALE_MS = 8_000;

/** The shown app's menu bar: asked for once per window; `unavailable` (the app has none we can read) hides the Menu button. */
export interface RdMenuState {
  windowId: string | null;
  items: RdMenuItem[] | null;
  unavailable: boolean;
}
const EMPTY_MENU: RdMenuState = { windowId: null, items: null, unavailable: false };

export interface RdSnapshot {
  status: RdStatus;
  /** What was granted (the Mac may downgrade Full to View). */
  mode: RdMode | null;
  state: RdSessionState | null;
  streamURL: string | null;
  stats: RdStats | null;
  rttMs: number | null;
  /** No pong for a while: the picture may be stale. */
  degraded: boolean;
  /** The link died after it was live: the picture is frozen while new links are tried (status stays `live`). */
  reconnecting: { attempt: number; /** why the previous attempt failed (a code, never text) */ last?: string; /** when the link was lost (ms, the session clock): a fitted window goes back after two minutes */ since: number } | null;
  error: { code: string; message: string } | null;
  /** A one-line transient remark (View only, capture failed …); cleared by the next one or `dismissNotice`. */
  notice: string | null;
  /** Bumped for each text the Mac's clipboard sent; `clipboardIn` is the latest. */
  clipboardIn: { text: string; n: number } | null;
  windows: RdWindowCatalog;
  /** Window fit: what the user wants (the top bar's Fit | Original) and whether the Mac said this window cannot be resized. */
  fit: { wanted: boolean; blocked: boolean; size: DisplaySize };
  menu: RdMenuState;
  /** The clipboard image or file moving to or from the Mac (null = none): kind, size and progress only, never names. */
  transfer: TransferView | null;
}

/**
 * How long a fitted window waits on the Mac after the link was lost before it goes back. Mirrors the Mac's own grace —
 * `FitGrace` in `internal/remotedesktop/session/fit.go`, 20 s since 2026-11-13 — so the countdown the phone shows while
 * reconnecting is the wait that really happens (it said 1:48 against a 20 s grace until 2026-11-16).
 */
export const FIT_GRACE_MS = 20_000;
/** A rotation re-fits once the phone has settled; a burst of layout changes is one fit. */
/** Two screens that differ by no more than this many points (size and insets) get the same fit. */
const FIT_SAME_SCREEN_PT = 4;
function viewportsClose(a: RdViewport, b: RdViewport): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= FIT_SAME_SCREEN_PT;
  return a.scale === b.scale && near(a.w, b.w) && near(a.h, b.h) && near(a.insets.top, b.insets.top) && near(a.insets.bottom, b.insets.bottom) && near(a.insets.left, b.insets.left) && near(a.insets.right, b.insets.right);
}

function sameWindows(a: RdWindow[] | null, b: RdWindow[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x.id !== y.id || x.app !== y.app || x.bundleId !== y.bundleId || x.title !== y.title || x.x !== y.x || x.y !== y.y || x.width !== y.width || x.height !== y.height || x.onScreen !== y.onScreen || x.minimized !== y.minimized) return false;
  }
  return true;
}

function sameApps(a: RdApp[] | null, b: RdApp[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x.bundleId !== y.bundleId || x.name !== y.name || x.running !== y.running || x.pinyin !== y.pinyin || x.initials !== y.initials) return false;
  }
  return true;
}

export const FIT_DEBOUNCE_MS = 300;
/** How long Fit waits for the Mac to say a window it was asked to give back is back. */
export const FIT_OFF_WAIT_MS = 3_000;

export const PING_MS = 2_000;
export const DEGRADED_MS = 5_000;
/** How long the peer stays open after `session.end` is sent, so the message is on the wire before the channel closes. */
export const END_LINGER_MS = 800;
export const DEAD_MS = 10_000;

const INITIAL: RdSnapshot = { status: 'idle', mode: null, state: null, streamURL: null, stats: null, rttMs: null, degraded: false, reconnecting: null, error: null, notice: null, clipboardIn: null, windows: EMPTY_CATALOG, fit: { wanted: true, blocked: false, size: DEFAULT_DISPLAY_SIZE }, menu: EMPTY_MENU, transfer: null };

/** Messages that still make sense without control (everything else would only earn a `view_only` error). */
const VIEW_SAFE = new Set(['ping', 'display.select', 'quality.set', 'view.region', 'keyframe.request', 'session.end', 'stats.request', 'clipboard.get', 'windows.list', 'apps.list', 'app.icon.get', 'window.thumb.get', 'target.select', 'window.menu.get']);

export interface RdSessionOptions {
  host: RdHost;
  createPeer: RdPeerFactory;
  /** STUN/TURN for off-LAN; absent on the LAN (host candidates suffice). */
  iceServers?: (attempt: number) => Promise<P2PIceServer[]>;
  now?: () => number;
  /** Optional in-memory icon cache shared across sessions so icons appear immediately on reconnect. */
  iconCache?: IconCache;
  /** Whether to negotiate Trickle ICE (enabled whenever the Mac advertises capabilities.trickleIce). */
  useTrickle?: () => boolean;
  /** Whether to send compact binary frames on the unreliable pointer channel (when Mac advertises capabilities.binaryPointer). */
  useBinaryPointer?: () => boolean;
  /** Optional direct Apple-native Ultra Stream host selector (returns { host } on LAN when Mac advertises ultraStream). */
  useUltra?: () => { host: string } | null;
  /** Optional factory to open an Apple-native Ultra Stream peer (TLS 1.3 + VideoToolbox HEVC/H.264). */
  connectUltra?: (endpoint: { host: string; port: number; tokenHex: string; certSha256: string; preferHEVC: boolean }, events: PeerEvents) => RdPeer | null;
  /** Phase names with codes and elapsed times only (never content); the app routes it to the device log. */
  trace?: (event: string) => void;
}

export class RdSession {
  private snap: RdSnapshot = INITIAL;
  private listeners = new Set<() => void>();
  private peer: RdPeer | null = null;
  private ultraActive = false;
  private ultraFallback = false;
  private generation = 0;
  private activeSessionId: string | null = null;
  private remoteDescriptionReady = false;
  private pendingRemoteIce: RdIceCandidate[] = [];
  private localIceQueue: RdIceCandidate[] = [];
  private localIceTimer: ReturnType<typeof setTimeout> | null = null;
  private controlOpen = false;
  private pointerOpen = false;
  private ping: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  private clipboardN = 0;
  private resume: { mode: RdMode; tier?: RdTier; fps?: 30 | 60; displayId?: string; idle?: boolean } | null = null;
  /** The window being shown (window mode): chosen again after a reconnect, because a new link starts idle. */
  private wantWindow: string | null = null;
  /** The phone's screen, as the UI last measured it (null until it has). */
  private viewport: RdViewport | null = null;
  private viewportTimer: ReturnType<typeof setTimeout> | null = null;
  /** The window + viewport the Mac was last asked to fit (not asked twice for the same). */
  private fitSent: string | null = null;
  /** The window, width and screen behind `fitSent`: a screen that moves by a few points (the status bar settling) is not a new fit. */
  private fitSentFor: { win: string; stageWidth: number | undefined; vp: RdViewport } | null = null;
  /** The frame rate the user chose; 0 = never chose (the Mac's own 30). */
  private fpsWanted: 0 | 30 | 60 = 0;
  private fitBlockedFor: string | null = null;
  /** The window a zoom request is out for, so its refusal is not read as anything else. */
  private zoomAwait: string | null = null;
  /** The narrowest width the shown window's app accepted on the Stage (phone width first, 2026-11-16): the next fit
   *  asks for that instead of the phone's width, so the picture is scaled down by as little as the app forces. */
  private appFloor: { windowId: string; width: number } | null = null;
  /** A `window.fit.off` is out and the Mac has not said the window is back yet: a fit sent now would be taken for "already fitted". */
  private fitOffAwait: ReturnType<typeof setTimeout> | null = null;
  /** The window whose menu bar was asked for (not asked twice for the same window). */
  private menuAsked: string | null = null;
  private iconAsked = new Set<string>();
  private thumbAsked = new Set<string>();
  private thumbLru = new Map<string, { jpeg: string; at: number }>();
  private thumbListeners = new Map<string, Set<() => void>>();
  private iconListeners = new Map<string, Set<() => void>>();
  private lostAt = 0;
  /** The link that just died was a direct LAN pair (`pathType: host`): it is likely to come straight back at full quality. */
  private lastLinkLocal = false;
  private attemptN = 0;
  private attemptStarted = 0;
  /** The Mac answered this attempt's offer (the rest is ICE); a route change then leaves it alone. */
  private attemptAnswered = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attemptTimer: ReturnType<typeof setTimeout> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStream: string | null = null;
  private restoreTier: RdTier | null = null;
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  /** Stable for the object's life; messages sent while not live are dropped. */
  readonly send: Sender;
  private readonly transfers: TransferClient;

  constructor(private readonly opts: RdSessionOptions) {
    this.now = opts.now ?? Date.now;
    this.send = createSender((out) => this.route(out), () => this.snap.state?.displayId);
    this.transfers = new TransferClient({
      send: this.send as TransferSender,
      sendChunk: (chunk) => this.peer?.sendTransfer?.(chunk) ?? false,
      onChange: (transfer) => this.set({ transfer }),
    });
  }

  /** Put an image or file on the Mac's clipboard (Full Control, live link). False when it cannot start now. */
  transferUpload(kind: RdTransferKind, source: UploadSource): boolean {
    if (!this.canTransfer()) {
      source.close?.();
      return false;
    }
    return this.transfers.upload(kind, source);
  }

  /** Take the Mac's clipboard image or file; `open` makes the sink once the Mac has offered. False when it cannot start now. */
  transferDownload(kind: RdTransferKind, open: (offer: DownloadOffer) => Promise<DownloadSink>): boolean {
    return this.canTransfer() && this.transfers.download(kind, open);
  }

  transferCancel(): void {
    this.transfers.cancel();
  }

  /** Clear a finished transfer (done or failed) from view. */
  transferDismiss(): void {
    this.transfers.dismiss();
  }

  private canTransfer(): boolean {
    return this.snap.status === 'live' && this.snap.mode === 'full' && !this.snap.reconnecting && this.controlOpen;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): RdSnapshot => this.snap;

  /** Ask the Mac for a session. Resolves when signalling is done; `status` then follows the link. */
  async start(opts: { mode: RdMode; tier?: RdTier; fps?: 30 | 60; displayId?: string; idle?: boolean }): Promise<void> {
    if (this.snap.status === 'requesting' || this.snap.status === 'connecting' || this.snap.status === 'live') return;
    const gen = ++this.generation;
    this.controlOpen = this.pointerOpen = false;
    this.resume = { mode: opts.mode, tier: opts.tier, fps: opts.fps, displayId: opts.displayId, idle: opts.idle };
    this.ultraActive = false;
    this.ultraFallback = false;
    this.wantWindow = null;
    this.fitSent = this.fitBlockedFor = null;
    this.appFloor = null;
    this.zoomAwait = null;
    if (this.fitOffAwait) clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
    this.menuAsked = null;
    this.iconAsked.clear();
    this.thumbAsked.clear();
    this.thumbLru.clear();
    this.transfers.abort('link');
    this.transfers.dismiss();
    const cachedIcons = this.opts.iconCache ? this.opts.iconCache.snapshot() : {};
    this.set({ ...INITIAL, status: 'requesting', windows: { ...EMPTY_CATALOG, icons: cachedIcons } });
    try {
      const answer = await this.negotiate(gen, this.resume);
      if (!answer) return;
      this.set({ status: 'connecting', mode: answer.state.mode, state: answer.state });
      await this.acceptAnswer(gen, answer.peer, answer.sdp);
    } catch (error) {
      if (gen !== this.generation) return;
      this.fail(error);
    }
  }

  /**
   * The phone's way to the Mac changed (the connection manager moved from the LAN to the relay): an attempt still
   * waiting for the Mac's answer was sent down the old way and is replaced at once. One the Mac answered is left alone.
   */
  routeChanged(): void {
    if (this.snap.status !== 'live' || !this.snap.reconnecting) return;
    this.opts.trace?.('route changed');
    if (!this.attemptAnswered && this.now() - this.attemptStarted > 300) void this.attempt();
    else if (this.retryTimer) void this.attempt();
  }

  /** The phone's network changed or the app came back: probe a live link, or skip the wait of a reconnect. */
  nudge(): void {
    if (this.snap.status !== 'live') return;
    this.opts.trace?.(this.snap.reconnecting ? 'nudge (reconnecting)' : 'nudge (live)');
    if (this.snap.reconnecting) {
      // an attempt that is already moving gets its chance; a stuck or waiting one is replaced now
      if (this.now() - this.attemptStarted > 2_000 || this.retryTimer) void this.attempt();
      return;
    }
    if (!this.controlOpen || this.probeTimer) return;
    const since = this.now();
    this.send.ping(since);
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.lastPong < since && this.snap.status === 'live' && !this.snap.reconnecting) this.lost();
    }, PROBE_MS);
  }

  /** Feed a Mac-side Trickle ICE candidate received from /api/v3/events. */
  onRemoteIceCandidate(sessionId: string, candidate: RdIceCandidate): void {
    if (!this.peer || !candidate.candidate) return;
    if (this.activeSessionId && sessionId !== this.activeSessionId) return;
    if (!this.remoteDescriptionReady || !this.activeSessionId) {
      if (this.pendingRemoteIce.length < 64) this.pendingRemoteIce.push(candidate);
      return;
    }
    void this.peer.addIceCandidate?.(candidate);
  }

  private flushLocalIce(gen: number): void {
    if (this.localIceTimer) {
      clearTimeout(this.localIceTimer);
      this.localIceTimer = null;
    }
    if (gen !== this.generation || !this.activeSessionId || this.localIceQueue.length === 0) return;
    const batch = this.localIceQueue.splice(0, this.localIceQueue.length);
    const sid = this.activeSessionId;
    void this.opts.host.remoteDesktopIce?.(sid, batch).catch(() => undefined);
  }

  private async acceptAnswer(gen: number, peer: RdPeer, sdp: string): Promise<void> {
    await peer.accept(sdp);
    if (gen !== this.generation) return;
    this.remoteDescriptionReady = true;
    if (this.pendingRemoteIce.length > 0) {
      const queued = this.pendingRemoteIce.splice(0, this.pendingRemoteIce.length);
      for (const c of queued) void peer.addIceCandidate?.(c);
    }
  }

  private async negotiate(gen: number, params: { mode: RdMode; tier?: RdTier; fps?: 30 | 60; displayId?: string; idle?: boolean; windowId?: string }): Promise<{ peer: RdPeer; sdp: string; state: RdSessionState; sessionId: string } | null> {
    const ice = this.opts.iceServers ? await this.opts.iceServers(this.attemptN).catch((): P2PIceServer[] => []) : [];
    if (gen !== this.generation) return null;
    this.activeSessionId = null;
    this.remoteDescriptionReady = false;
    this.pendingRemoteIce = [];
    this.localIceQueue = [];
    if (this.localIceTimer) {
      clearTimeout(this.localIceTimer);
      this.localIceTimer = null;
    }
    let sentViewport: RdViewport | null = null;
    let sentStageWidth: number | undefined;
    const attachWindowFit = (offer: RdOffer) => {
      if (!params.windowId) return;
      offer.windowId = params.windowId;
      if (this.snap.fit.wanted && this.viewport && params.mode === 'full') {
        const floor = this.appFloor?.windowId === params.windowId ? this.appFloor.width : 0;
        sentViewport = this.viewport;
        sentStageWidth = stageWidthFor(this.snap.fit.size, this.viewport, floor);
        offer.viewport = sentViewport;
        if (sentStageWidth !== undefined) offer.stageWidth = sentStageWidth;
      }
    };
    const recordWindowFit = (answer: RdAnswer) => {
      if (params.windowId && sentViewport && answer.state.target === 'window' && answer.state.window?.id === params.windowId && answer.state.fitted) {
        this.fitSent = `${params.windowId}|${JSON.stringify(sentViewport)}|${sentStageWidth}`;
        this.fitSentFor = { win: params.windowId, stageWidth: sentStageWidth, vp: sentViewport };
      }
    };

    const ultraTarget = !this.ultraFallback && this.opts.connectUltra ? (this.opts.useUltra?.() ?? null) : null;
    if (ultraTarget && this.opts.connectUltra) {
      const ultraOffer: RdOffer = { protocol: RD_PROTOCOL, ultra: true, mode: params.mode, tier: params.tier, displayId: params.displayId, idle: params.idle };
      if (params.fps === 60) ultraOffer.fps = 60;
      attachWindowFit(ultraOffer);
      const answer = await this.opts.host.remoteDesktopSession(ultraOffer);
      if (gen !== this.generation) return null;
      if (answer.ultra) {
        const peer = this.opts.connectUltra(
          { host: ultraTarget.host, port: answer.ultra.port, tokenHex: answer.ultra.token, certSha256: answer.ultra.certSha256, preferHEVC: answer.ultra.hevc },
          this.events(gen),
        );
        if (peer) {
          this.peer = peer;
          this.ultraActive = true;
          this.activeSessionId = answer.sessionId;
          recordWindowFit(answer);
          if (this.snap.reconnecting) this.t('ultra answer');
          return { peer, sdp: '', state: answer.state, sessionId: answer.sessionId };
        }
      }
      this.ultraFallback = true;
    }

    this.ultraActive = false;
    const peer = this.opts.createPeer(ice, this.events(gen));
    this.peer = peer;
    const trickle = Boolean(this.opts.useTrickle?.() && this.opts.host.remoteDesktopIce && peer.addIceCandidate);
    const sdp = await peer.createOffer(
      trickle
        ? {
            trickle: true,
            onCandidate: (cand) => {
              if (gen !== this.generation) return;
              this.localIceQueue.push(cand);
              if (this.activeSessionId && !this.localIceTimer) {
                this.localIceTimer = setTimeout(() => this.flushLocalIce(gen), 25);
              }
            },
          }
        : undefined,
    );
    if (this.snap.reconnecting) this.t(`offer ready ice=${ice.length}${trickle ? ' trickle' : ''}`);
    if (gen !== this.generation) return void peer.close(), null;
    const offer: RdOffer = { protocol: RD_PROTOCOL, sdp, mode: params.mode, tier: params.tier, displayId: params.displayId, idle: params.idle };
    if (params.fps === 60) offer.fps = 60;
    if (trickle) offer.trickle = true;
    attachWindowFit(offer);
    const answer = await this.opts.host.remoteDesktopSession(offer);
    if (gen !== this.generation) return void peer.close(), null;
    this.activeSessionId = answer.sessionId;
    if (trickle && this.localIceQueue.length > 0) this.flushLocalIce(gen);
    recordWindowFit(answer);
    if (this.snap.reconnecting) this.t('answer');
    return { peer, sdp: answer.sdp, state: answer.state, sessionId: answer.sessionId };
  }

  // ---- window mode ----

  /** Refresh both lists of the Apps page (the Mac answers with `windows.snapshot` and `apps.snapshot`). */
  refreshCatalog(): void {
    this.send.windowsList();
    this.send.appsList();
  }

  /** Subscribe to a single app icon so arriving icons only re-render that AppIcon. */
  subscribeIcon(bundleId: string, fn: () => void): () => void {
    let set = this.iconListeners.get(bundleId);
    if (!set) {
      set = new Set();
      this.iconListeners.set(bundleId, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) this.iconListeners.delete(bundleId);
    };
  }

  getIcon(bundleId: string): string | undefined {
    return this.snap.windows.icons[bundleId];
  }

  private notifyIcon(bundleId: string): void {
    const set = this.iconListeners.get(bundleId);
    if (!set) return;
    for (const fn of set) fn();
  }

  /** Subscribe to a single window thumbnail so arriving thumbnails only re-render that WindowCard. */
  subscribeThumb(windowId: string, fn: () => void): () => void {
    let set = this.thumbListeners.get(windowId);
    if (!set) {
      set = new Set();
      this.thumbListeners.set(windowId, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) this.thumbListeners.delete(windowId);
    };
  }

  getThumb(windowId: string): string | undefined {
    return this.snap.windows.thumbs[windowId];
  }

  private notifyThumb(windowId: string): void {
    const set = this.thumbListeners.get(windowId);
    if (!set) return;
    for (const fn of set) fn();
  }

  /** One app icon, asked for once per session (hits the cross-session in-memory cache first). */
  requestIcon(bundleId: string): void {
    if (this.iconAsked.has(bundleId) || bundleId in this.snap.windows.icons) return;
    const cached = this.opts.iconCache?.get(bundleId);
    if (cached !== undefined) {
      this.set({ windows: { ...this.snap.windows, icons: { ...this.snap.windows.icons, [bundleId]: cached } } });
      this.notifyIcon(bundleId);
      return;
    }
    this.iconAsked.add(bundleId);
    this.send.appIconGet(bundleId);
  }

  /**
   * One window thumbnail for a row now on screen.
   * Uses Stale-While-Revalidate over an O(1) LRU cache: fresh cached thumbnails return in 0 ms;
   * stale ones stay visible while a background refresh runs at the requested card pixel width.
   */
  requestThumb(windowId: string, maxWidth?: number): void {
    if (this.thumbAsked.has(windowId)) return;
    const cached = this.thumbLru.get(windowId);
    if (cached) {
      // Touch LRU order.
      this.thumbLru.delete(windowId);
      this.thumbLru.set(windowId, cached);
      if (this.now() - cached.at < THUMB_STALE_MS) return;
    }
    this.thumbAsked.add(windowId);
    this.send.windowThumbGet(windowId, maxWidth);
  }

  /** Stop waiting for an in-flight thumbnail when its row scrolls away, while keeping any cached JPEG for instant scroll-back. */
  cancelThumb(windowId: string): void {
    this.thumbAsked.delete(windowId);
  }

  /** Explicitly drop a thumbnail from both in-flight tracking and the LRU cache. */
  forgetThumb(windowId: string): void {
    this.thumbAsked.delete(windowId);
    this.thumbLru.delete(windowId);
    if (!(windowId in this.snap.windows.thumbs)) return;
    const { [windowId]: _drop, ...rest } = this.snap.windows.thumbs;
    void _drop;
    this.set({ windows: { ...this.snap.windows, thumbs: rest } });
    this.notifyThumb(windowId);
  }

  private setThumb(windowId: string, jpeg: string): void {
    this.thumbAsked.delete(windowId);
    if (this.thumbLru.has(windowId)) this.thumbLru.delete(windowId);
    this.thumbLru.set(windowId, { jpeg, at: this.now() });
    const evicted: string[] = [];
    while (this.thumbLru.size > THUMB_CACHE) {
      const oldest = this.thumbLru.keys().next().value;
      if (oldest === undefined) break;
      this.thumbLru.delete(oldest);
      evicted.push(oldest);
    }
    const next: Record<string, string> = {};
    for (const [k, v] of this.thumbLru) next[k] = v.jpeg;
    this.set({ windows: { ...this.snap.windows, thumbs: next } });
    this.notifyThumb(windowId);
    for (const k of evicted) this.notifyThumb(k);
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
    if (first) return this.reconcileFit();
    this.viewportTimer = setTimeout(() => {
      this.viewportTimer = null;
      this.reconcileFit();
    }, FIT_DEBOUNCE_MS);
  }

  /** The top bar's Fit | Original: Fit resizes the shown window to the phone, Original gives it back its own size. */
  setFit(wanted: boolean): void {
    if (this.snap.fit.wanted === wanted) return;
    this.set({ fit: { ...this.snap.fit, wanted } });
    this.reconcileFit();
  }

  /** The Display Size tier: how wide the Mac lays the app out on the Stage (a fitted window is re-fitted at the new width). */
  setDisplaySize(size: DisplaySize): void {
    if (this.snap.fit.size === size) return;
    this.set({ fit: { ...this.snap.fit, size } });
    this.reconcileFit();
  }

  /**
   * Make the Mac's window match what the user wants: fit it when it is not fitted for this viewport, hand it back when
   * Original is chosen. Idempotent — it is called after every state message and viewport change.
   */
  private reconcileFit(): void {
    const { state, mode, status, reconnecting } = this.snap;
    const win = state?.target === 'window' ? state.window : undefined;
    if (this.fitBlockedFor !== (win?.id ?? null)) this.fitBlockedFor = null; // the refusal was about another window
    if (this.snap.fit.blocked !== (this.fitBlockedFor !== null)) this.set({ fit: { ...this.snap.fit, blocked: this.fitBlockedFor !== null } });
    if (status !== 'live' || reconnecting || !this.controlOpen || mode !== 'full') return;
    if (!win) {
      this.fitSent = null;
      return;
    }
    if (this.snap.fit.wanted) {
      if (!this.viewport || this.fitBlockedFor === win.id || this.fitOffAwait) return; // Fit again goes out once the window is back
      const floor = this.appFloor?.windowId === win.id ? this.appFloor.width : 0;
      const stageWidth = stageWidthFor(this.snap.fit.size, this.viewport, floor); // ignored by a Mac that fits on a real screen
      const key = `${win.id}|${JSON.stringify(this.viewport)}|${stageWidth}`;
      if (this.fitSent === key) return;
      const was = this.fitSentFor;
      if (this.fitSent !== null && was && was.win === win.id && was.stageWidth === stageWidth && viewportsClose(was.vp, this.viewport)) {
        // 2026-12-03 real phone: the screen measured 764 then 766 pt a second later, and the second fit cost the Mac another resize
        // and capture restart (a second of black). A change this small is the same fit.
        this.fitSent = key;
        return;
      }
      this.fitSent = key;
      this.fitSentFor = { win: win.id, stageWidth, vp: this.viewport };
      this.send.windowFit(this.viewport, stageWidth);
    } else {
      this.fitSent = null;
      if (state?.fitted && !this.fitOffAwait) {
        this.send.windowFitOff();
        this.fitOffAwait = setTimeout(() => this.endFitOffAwait(), FIT_OFF_WAIT_MS); // a lost answer must not hold Fit back for ever
      }
    }
  }

  private endFitOffAwait(): void {
    if (!this.fitOffAwait) return;
    clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
    this.reconcileFit();
  }

  /** Read the shown app's menu bar again (opening the Menu sheet shows the last one at once and refreshes it). */
  loadMenu(): void {
    this.send.windowMenuGet();
  }

  /** Press one menu item by its index path (a menu, then items); the Mac refuses a disabled or changed one. */
  pressMenu(path: number[]): void {
    this.send.windowMenuInvoke(path);
  }

  /** Ask for the menu of a window the first time it is shown; forget the previous window's menu. */
  private reconcileMenu(): void {
    const state = this.snap.state;
    const id = state?.target === 'window' ? state.window?.id ?? null : null;
    if (id === this.snap.menu.windowId && (id === null || this.menuAsked === id)) return;
    this.menuAsked = id;
    this.set({ menu: { windowId: id, items: null, unavailable: false } });
    if (id) this.send.windowMenuGet();
  }

  /** Show this window (its picture replaces whatever the video showed). */
  selectWindow(windowId: string): void {
    this.send.targetSelect('window', windowId);
  }

  /** Back to the whole desktop (the display the Mac last showed, or its main one). */
  selectDesktop(): void {
    const id = this.snap.state?.displayId ?? this.snap.state?.displays[0]?.id;
    if (id) this.send.targetSelect('display', id);
  }

  /** One step of the shown app's own text size. `reset` puts it back at the size it had before the phone. */
  zoom(dir: 'in' | 'out' | 'reset'): void {
    const id = this.snap.state?.window?.id;
    if (!id || this.snap.state?.target !== 'window') return;
    this.zoomAwait = id;
    this.send.windowZoom(dir, id);
  }

  /** A new window in an app (through the app's own New Window item); the Mac shows it when it appears. */
  newWindow(bundleId: string): void {
    this.set({ windows: { ...this.snap.windows, openFailed: null, ...(this.snap.windows.noNewWindow.includes(bundleId) ? { noNewWindow: this.snap.windows.noNewWindow.filter((b) => b !== bundleId) } : null) } });
    this.send.appNewWindow(bundleId);
  }

  /** Close one window through its own close button; it leaves on its own (the Mac answers `window.closed`, then the window is gone). */
  closeWindow(windowId: string): void {
    this.send.windowClose(windowId);
  }

  /** Ask an app to quit. The answer says whether it went; `appQuitPending` holds the app a force quit may still be offered for. */
  quitApp(bundleId: string, force = false): void {
    this.set({ windows: { ...this.snap.windows, quitting: bundleId, quitPending: force ? this.snap.windows.quitPending : null } });
    this.send.appQuit(bundleId, force);
  }

  /** Not now: forget the offer to force quit. */
  dismissQuitPending(): void {
    if (this.snap.windows.quitPending) this.set({ windows: { ...this.snap.windows, quitPending: null } });
  }

  /** Open an app that is not running (or has no window); the Mac shows its first window when it appears. */
  openApp(bundleId: string): void {
    this.set({ windows: { ...this.snap.windows, openFailed: null } });
    this.send.appOpen(bundleId);
  }

  dismissOpenFailure(): void {
    if (this.snap.windows.openFailed || this.snap.windows.opening) this.set({ windows: { ...this.snap.windows, openFailed: null, opening: null } });
  }

  /** The user leaves: tell the Mac (it releases held input) and close. Also cancels a request in flight. */
  end(): void {
    if (this.snap.status === 'idle' || this.snap.status === 'ended' || this.snap.status === 'failed') return;
    this.send.sessionEnd();
    this.finish('ended', null, END_LINGER_MS);
  }

  /** Everything held on the Mac goes up (screen blurred, app backgrounded). */
  releaseAll(): void {
    this.send.releaseAll();
  }

  dismissNotice = (): void => {
    if (this.snap.notice) this.set({ notice: null });
  };

  /** Back to idle so a new `start` begins from a clean snapshot. */
  reset(): void {
    this.finish('idle', null);
  }

  // ---- internals ----

  private events(gen: number): PeerEvents {
    const live = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
      if (gen === this.generation) fn(...a);
    };
    return {
      onStream: live((streamURL) => {
        // while reconnecting the old picture stays until the new link is proven by its first control message
        if (this.snap.reconnecting) this.pendingStream = streamURL;
        else this.set({ streamURL });
      }),
      onControlOpen: live(() => {
        this.controlOpen = true;
        this.lastPong = this.now();
        if (this.snap.reconnecting) {
          this.t('resumed');
          this.clearAttemptTimers();
          this.set({ reconnecting: null, degraded: false, streamURL: this.pendingStream ?? this.snap.streamURL });
          this.pendingStream = null;
          this.scheduleRestore();
          // a new link of a window session starts idle on older Macs; skip target.select if the Mac already applied Offer.windowId
          const alreadyOnWindow = this.snap.state?.target === 'window' && this.snap.state.window?.id === this.wantWindow;
          if (this.wantWindow && !alreadyOnWindow) this.send.targetSelect('window', this.wantWindow);
        }
        if (this.snap.status === 'connecting' || this.snap.status === 'requesting') this.set({ status: 'live' });
        this.startPing();
        this.send.keyframeRequest();
        this.send.statsRequest(); // the first reading names the path (direct / P2P / relay)
      }),
      onControlClose: live(() => {
        this.controlOpen = false;
        if (this.snap.status === 'connecting' && this.ultraActive && !this.ultraFallback) {
          void this.fallbackFromUltra();
          return;
        }
        if (this.snap.status === 'live' || this.snap.status === 'connecting') this.lost();
      }),
      onPointerOpen: live(() => {
        this.pointerOpen = true;
      }),
      onControlText: live((text) => this.onMac(text)),
      onTransferData: live((data) => this.transfers.onData(data)),
      onState: live((state) => {
        if (state === 'connected') this.set({ degraded: false });
        else if (state === 'disconnected') this.set({ degraded: true });
        else if (this.snap.status === 'connecting' && this.ultraActive && !this.ultraFallback) {
          void this.fallbackFromUltra();
        }
        else if (this.snap.status === 'live' || this.snap.status === 'connecting') this.lost();
      }),
    };
  }

  /** Automatic fallback to WebRTC when an initial Ultra Stream TLS connection fails before going live. */
  private async fallbackFromUltra(): Promise<void> {
    const params = this.resume;
    if (!params) return;
    this.ultraFallback = true;
    const gen = ++this.generation;
    this.dropPeer();
    this.t('ultra fallback -> webrtc');
    try {
      const answer = await this.negotiate(gen, params);
      if (!answer) return;
      this.set({ status: 'connecting', mode: answer.state.mode, state: answer.state });
      await this.acceptAnswer(gen, answer.peer, answer.sdp);
    } catch (error) {
      if (gen !== this.generation) return;
      this.fail(error);
    }
  }

  private route(out: Outgoing): void {
    if (!this.controlOpen || !this.peer) return;
    if (this.snap.mode !== 'full' && !VIEW_SAFE.has(out.message.type)) return;
    if (out.message.type === 'quality.set') {
      this.restoreTier = null; // the user chose: nothing to restore
      this.clearRestore();
      if ('fps' in out.message && out.message.fps) this.fpsWanted = out.message.fps;
    }
    if (out.channel === 'pointer' && this.pointerOpen) {
      if (this.ultraActive) {
        const m = out.message;
        if (m.type === 'pointer.move' && this.peer.sendPointerMove && (!m.displayId || m.displayId === this.snap.state?.displayId)) {
          if (this.peer.sendPointerMove(m.x, m.y, m.seq)) return;
        } else if (m.type === 'pointer.scroll' && this.peer.sendPointerScroll && !m.vx && !m.vy) {
          const phase = m.phase === 'began' ? 1 : m.phase === 'changed' ? 2 : m.phase === 'ended' ? 3 : 0;
          const mom = m.momentum === 'begin' ? 1 : m.momentum === 'continue' ? 2 : m.momentum === 'end' ? 3 : 0;
          if (this.peer.sendPointerScroll(m.dx, m.dy, phase, mom, m.seq)) return;
        }
      }
      if (this.peer.sendPointerBinary && (this.ultraActive || this.opts.useBinaryPointer?.())) {
        const bin = encodePointerBinary(out.message, this.snap.state?.displayId);
        if (bin && this.peer.sendPointerBinary(bin)) return;
      }
      if (this.peer.sendPointer(encode(out.message))) return;
    }
    this.peer.sendControl(encode(out.message));
  }

  private onMac(text: string): void {
    const m = parseMacMessage(text);
    if (!m) return;
    switch (m.type) {
      case 'session.state': {
        const { type: _type, ...state } = m;
        void _type;
        if (state.target === 'window' && state.window) this.wantWindow = state.window.id;
        else if (state.target !== 'none') this.wantWindow = null;
        // a window is showing (or a display is back): a launch or an old "gone" no longer applies
        const w = this.snap.windows;
        // the person at the Mac put the window back (or it was moved there): Original is what the picture now is
        const prev = this.snap.state;
        const ownerRestored = this.fitSent !== null && prev?.fitted === true && state.fitted !== true && state.window?.id === prev.window?.id && state.target === 'window';
        if (ownerRestored) this.fitSent = null;
        // The app would not go as narrow as the phone: ask once more at the width it did accept (on the Stage only —
        // a real screen's clamp is handled by the fit itself, and `stageWidth` is absent there).
        if (state.stage && state.fitted && state.clamped && state.window && state.stageWidth) {
          const minW = Math.ceil(state.clamped.minW || 0);
          if (minW > state.stageWidth && minW <= MAX_STAGE_WIDTH && this.appFloor?.windowId !== state.window.id) {
            this.appFloor = { windowId: state.window.id, width: minW };
          }
        }
        this.set({ state, mode: state.mode, ...(ownerRestored ? { fit: { ...this.snap.fit, wanted: false } } : null), ...(state.target === 'window' || state.target === undefined || state.target === 'display' ? { windows: { ...w, opening: null, openFailed: null, gone: null } } : null) });
        if (state.fitted !== true && this.fitOffAwait) {
          // the Mac gave the window back (or it never was fitted): Fit may go out again
          clearTimeout(this.fitOffAwait);
          this.fitOffAwait = null;
        }
        this.reconcileFit();
        this.reconcileMenu();
        break;
      }
      case 'pong':
        this.lastPong = this.now();
        this.set({ rttMs: Math.max(0, this.now() - m.t), degraded: false });
        break;
      case 'stats':
        this.set({ stats: m });
        break;
      case 'clipboard.text':
        this.set({ clipboardIn: { text: m.text, n: ++this.clipboardN } });
        break;
      case 'windows.snapshot':
        if (!sameWindows(this.snap.windows.windows, m.windows)) {
          this.set({ windows: { ...this.snap.windows, windows: m.windows } });
        }
        break;
      case 'apps.snapshot':
        if (!sameApps(this.snap.windows.apps, m.apps)) {
          this.set({ windows: { ...this.snap.windows, apps: m.apps } });
        }
        break;
      case 'app.icon':
        this.opts.iconCache?.set(m.bundleId, m.png);
        this.set({ windows: { ...this.snap.windows, icons: { ...this.snap.windows.icons, [m.bundleId]: m.png } } });
        this.notifyIcon(m.bundleId);
        break;
      case 'window.thumb':
        if (this.thumbAsked.has(m.windowId)) this.setThumb(m.windowId, m.jpeg); // a row that scrolled away meanwhile is not wanted
        break;
      case 'app.opening':
        this.set({ windows: { ...this.snap.windows, opening: m.bundleId, openFailed: null } });
        break;
      case 'window.zoomed':
        this.zoomAwait = null;
        break;
      case 'window.closed':
        break; // the window itself is gone a moment later (`window.gone`); nothing to show before that
      case 'app.quit':
        this.set({ windows: { ...this.snap.windows, quitting: null, quitPending: m.quit || m.forced ? null : m.bundleId } });
        break;
      case 'app.open_failed': {
        // A refused New Window is final for that app (its menu lacks the item): stop offering it.
        const noNew = m.reason === 'no_new_window' ? [...new Set([...this.snap.windows.noNewWindow, m.bundleId])] : this.snap.windows.noNewWindow;
        this.set({ windows: { ...this.snap.windows, opening: null, noNewWindow: noNew, openFailed: { bundleId: m.bundleId, reason: m.reason } } });
        break;
      }
      case 'window.gone':
        this.wantWindow = null;
        this.set({ windows: { ...this.snap.windows, gone: { windowId: m.windowId, reason: m.reason, app: this.snap.state?.window?.app } } });
        break;
      case 'window.menu':
        if (m.windowId === this.snap.menu.windowId) this.set({ menu: { windowId: m.windowId, items: m.items, unavailable: false } });
        break;
      case 'transfer.offer':
      case 'transfer.ready':
      case 'transfer.ack':
      case 'transfer.end':
      case 'transfer.done':
      case 'transfer.refused':
        this.transfers.onMessage(m);
        break;
      case 'window.restored':
        if (m.outcome === 'restored') this.set({ notice: 'The window is back at its own size.' });
        else if (m.outcome === 'skipped') this.set({ notice: 'You moved that window on the Mac, so it was left where it is.' });
        break;
      case 'error':
        if (m.code === 'menu_unavailable') {
          // an answer about a window we have moved on from says nothing about this one
          if (this.snap.menu.windowId && (m.windowId === undefined || m.windowId === this.snap.menu.windowId)) this.set({ menu: { ...this.snap.menu, unavailable: true } }); // no notice: the button just is not there
        } else if (m.code === 'menu_item_unavailable') {
          if (m.windowId !== undefined && m.windowId !== this.snap.menu.windowId) break;
          this.set({ notice: 'That menu item is not available right now.' });
          this.loadMenu(); // the menu changed under the list: show the current one
        } else if (m.code === 'fit_unavailable') {
          this.fitBlockedFor = this.snap.state?.window?.id ?? null;
          this.fitSent = null;
          this.set({ fit: { ...this.snap.fit, blocked: this.fitBlockedFor !== null }, notice: 'This window cannot be resized, so it is shown at its own size.' });
        } else if (m.code === 'zoom_unavailable') {
          // Not an app whose text we may enlarge (the Mac keeps an allow list: ⌘= means something else in most apps).
          const id = this.zoomAwait;
          this.zoomAwait = null;
          this.set({ windows: { ...this.snap.windows, zoomUnavailable: id ?? this.snap.state?.window?.id ?? null }, notice: 'This app has no text size the phone can change.' });
        } else if (m.code === 'window_unresponsive' || m.code === 'app_unresponsive') {
          // The app is not answering, so nothing was moved and nothing was quit: the window is left exactly as it is on the
          // Mac (Snug's rule), and the phone says why rather than looking broken.
          this.set({ notice: 'That app is not responding on the Mac, so it was left as it is. Try again once it answers.' });
        } else if (m.code === 'session_ended') this.finish('ended', null);
        else if (m.code === 'view_only') this.set({ notice: 'View only — the Mac did not allow control.' });
        else if (m.code === 'window_offscreen') this.set({ notice: 'This window is not on the Mac’s screen — bring it forward first.' });
        else if (m.code === 'window_not_found') this.set({ notice: 'That window is gone.' });
        else if (m.code === 'capture_failed') this.set({ notice: 'The Mac could not capture its screen right now.' });
        else this.set({ notice: m.message ?? REFUSAL_COPY[m.code] ?? 'The Mac reported an error.' });
        break;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.ping = setInterval(() => {
      const silent = this.now() - this.lastPong;
      if (silent > DEAD_MS) return this.lost();
      if (silent > DEGRADED_MS && !this.snap.degraded) this.set({ degraded: true });
      this.send.ping(this.now());
    }, PING_MS);
  }

  private stopPing(): void {
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
  }

  private fail(error: unknown): void {
    let code = 'internal';
    let message = 'The connection failed.';
    if (error instanceof HostV3Error) {
      code = error.code ?? (error.kind === 'transport' ? 'unreachable' : 'internal');
      message = (error.code && REFUSAL_COPY[error.code]) || (error.kind === 'transport' ? 'The Mac did not answer. Check that it is awake and on the same network.' : message);
    } else if (error instanceof Error && error.message === 'connection_lost') {
      code = 'connection_lost';
      message = 'The connection to the Mac was lost.';
    }
    this.finish('failed', { code, message });
  }

  /**
   * The link is gone. Before it was ever live that is a failure; after, the picture is kept frozen and new
   * links are tried (a stopped Mac, a changed network and a sleeping phone all look like this).
   */
  private lost(): void {
    if (this.snap.reconnecting) return; // an attempt's own failure is handled by the attempt
    if (this.snap.status !== 'live' || !this.resume) return this.fail(new Error('connection_lost'));
    this.generation++; // late events from the dead peer are ignored
    this.stopPing();
    this.clearProbe();
    this.controlOpen = this.pointerOpen = false;
    this.dropPeer();
    this.lostAt = this.now();
    this.attemptN = 0;
    this.clearRestore();
    this.restoreTier = this.snap.state?.tier ?? this.resume.tier ?? null;
    this.lastLinkLocal = this.snap.stats?.pathType === 'host';
    this.fitSent = null; // the new link starts idle: what is fitted is settled again after the window is chosen
    this.set({ reconnecting: { attempt: 0, since: this.lostAt }, degraded: false });
    this.t('lost');
    void this.attempt(0);
  }

  /** One try at a new link; the wait before the next one is the ladder's. */
  private t(event: string): void {
    const at = this.lostAt ? this.now() - this.lostAt : 0;
    this.opts.trace?.(`${event} +${at}ms`);
  }

  private async attempt(wait = 0): Promise<void> {
    const params = this.resume;
    if (!params || this.snap.status !== 'live') return;
    this.clearAttemptTimers();
    if (this.now() - this.lostAt > RECONNECT_WINDOW_MS) return this.fail(new Error('connection_lost'));
    if (wait > 0) {
      this.retryTimer = setTimeout(() => void this.attempt(), wait);
      return;
    }
    const gen = ++this.generation;
    this.dropPeer();
    this.attemptStarted = this.now();
    this.attemptN += 1;
    this.pendingStream = null;
    this.set({ reconnecting: { attempt: this.attemptN, last: this.snap.reconnecting?.last, since: this.lostAt } });
    this.t(`attempt ${this.attemptN}`);
    this.attemptAnswered = false;
    this.armAttemptTimer(gen, SIGNAL_TIMEOUT_MS);
    try {
      // a fresh link starts light so it comes up first; the chosen tier returns once it has held. A first attempt after a
      // direct LAN link keeps the chosen tier instead: the same Wi-Fi is usually still there, and 4 s of 720p is the blur
      // the user sees. A second attempt means it was not that simple, and goes light.
      const keepTier = this.lastLinkLocal && this.attemptN === 1 && this.restoreTier !== null;
      const answer = await this.negotiate(gen, { ...params, tier: keepTier ? this.restoreTier ?? undefined : RECONNECT_TIER, idle: params.idle || this.wantWindow !== null, windowId: this.wantWindow ?? undefined });
      if (!answer) return;
      this.attemptAnswered = true;
      this.armAttemptTimer(gen, ATTEMPT_TIMEOUT_MS); // signalling is done: ICE gets the longer allowance
      this.set({ mode: answer.state.mode, state: answer.state });
      await this.acceptAnswer(gen, answer.peer, answer.sdp);
    } catch (error) {
      this.attemptFailed(gen, error);
    }
  }

  private armAttemptTimer(gen: number, ms: number): void {
    if (this.attemptTimer) clearTimeout(this.attemptTimer);
    this.attemptTimer = setTimeout(() => this.attemptFailed(gen, new Error('connection_lost')), ms);
  }

  private attemptFailed(gen: number, error: unknown): void {
    if (gen !== this.generation || !this.snap.reconnecting) return;
    if (this.ultraActive) {
      this.ultraFallback = true;
      this.ultraActive = false;
    }
    this.generation++;
    this.clearAttemptTimers();
    this.dropPeer();
    // only the Mac's own refusal code can stop an outage; a relay hiccup, a timeout or a bug is a bad moment
    const code = error instanceof HostV3Error && error.code ? error.code : 'unreachable';
    this.t(`attempt ${this.attemptN} failed ${code}`);
    this.set({ reconnecting: { attempt: this.attemptN, last: code, since: this.lostAt } });
    const delay = reconnectDelay(this.attemptN - 1, code);
    if (delay === null) return this.fail(error); // a refusal is the Mac's answer: stop and say so
    this.retryTimer = setTimeout(() => void this.attempt(), delay);
  }

  private dropPeer(): void {
    this.ultraActive = false;
    this.activeSessionId = null;
    this.remoteDescriptionReady = false;
    this.pendingRemoteIce = [];
    this.localIceQueue = [];
    if (this.localIceTimer) {
      clearTimeout(this.localIceTimer);
      this.localIceTimer = null;
    }
    this.transfers.abort('link'); // a transfer rides one link: it does not survive a new one
    const peer = this.peer;
    this.peer = null;
    try {
      peer?.close();
    } catch {
      // already closed
    }
  }

  private clearAttemptTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.attemptTimer) clearTimeout(this.attemptTimer);
    this.retryTimer = this.attemptTimer = null;
  }

  /** The frame rate the user chose (30 | 60); a reconnect comes back at the Mac's 30, so 60 is asked for again. */
  setFps(fps: 30 | 60): void {
    this.fpsWanted = fps;
    const tier = this.snap.state?.tier;
    if (tier && this.snap.status === 'live' && !this.snap.reconnecting) this.send.qualitySet(tier, fps);
  }

  /** Back to the tier and frame rate the user had, once the light link has held for a few seconds. */
  private scheduleRestore(): void {
    const want = this.restoreTier;
    const fps = this.fpsWanted;
    this.clearRestore();
    if ((!want || want === RECONNECT_TIER) && fps !== 60) return;
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = null;
      if (this.snap.status !== 'live' || this.snap.reconnecting) return;
      const tier = want ?? this.snap.state?.tier;
      if (!tier) return;
      if (this.snap.state?.tier !== tier || (fps === 60 && this.snap.state?.fps !== 60)) this.send.qualitySet(tier, fps === 60 ? 60 : undefined);
    }, RESTORE_AFTER_MS);
  }

  private clearRestore(): void {
    if (this.restoreTimer) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
  }

  private clearProbe(): void {
    if (this.probeTimer) clearTimeout(this.probeTimer);
    this.probeTimer = null;
  }

  private finish(status: RdStatus, error: RdSnapshot['error'], lingerMs = 0): void {
    this.generation++; // late events from the old peer are ignored
    this.stopPing();
    this.clearAttemptTimers();
    this.clearProbe();
    this.clearRestore();
    this.restoreTier = null;
    this.pendingStream = null;
    this.resume = null;
    this.wantWindow = null;
    this.thumbLru.clear();
    this.fitSent = this.fitBlockedFor = null;
    if (this.fitOffAwait) clearTimeout(this.fitOffAwait);
    this.fitOffAwait = null;
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = null;
    this.controlOpen = this.pointerOpen = false;
    const peer = this.peer;
    this.peer = null;
    // close after the snapshot is set so listeners see the end state first
    this.set(status === 'idle' ? { ...INITIAL } : { ...INITIAL, status, error, mode: this.snap.mode, state: this.snap.state, clipboardIn: this.snap.clipboardIn });
    // `linger`: a closing channel can drop the message sent a moment ago; session.end is what makes the Mac give the app window back at once
    const close = () => {
      try {
        peer?.close();
      } catch {
        // already closed
      }
    };
    if (peer && lingerMs > 0) setTimeout(close, lingerMs);
    else close();
  }

  private set(patch: Partial<RdSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }
}
