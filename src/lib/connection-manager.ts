// [INPUT]: injected deps only — a clock, timers, the active Mac's view (current route, direct addresses, relay),
//          bootstrap probes per route, `apply` (adopt a route), `refresh` (rebuild the client) and optional
//          `resetDirectConnections` (evict stale idle sockets on the direct transport). No React, no sockets,
//          no storage: the whole policy runs under fake timers in vitest.
// [OUTPUT]: createConnectionManager(deps) → { signal, reset, launch, dispose } (`launch`: the app opened on a Mac —
//           race every direct address at once, now, and tell the first-read gate when it settled), plus the two pure pieces it is built
//           from: raceRoutes (probe routes at once with tier/context-aware windows) and chooseRoute (three-tier
//           selection: Tier-0 LAN/USB > Tier-1 Tailscale direct while usable > Tier-2 faster fallback of relay/tunnel).
// [POS]: The one owner of "which way in is the Mac reached, and is it still alive". Enforces strict direct-mesh
//        priority (healthy Tailscale never loses to a marginally faster cached relay), confirm-before-downgrade
//        after a single direct hiccup, universal fallback hysteresis (no relay ↔ tailcat ping-pong), and
//        BGP-style flap dampening when a freshly promoted direct link drops repeatedly.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: `refresh()` (route unchanged after a non-upgrade race) always leaves any P2P link; one race
// at a time (signals during a race fold into one follow-up); the race never changes the route unless a probe
// answered; healthy Tier-0 LAN/USB and Tier-1 Tailscale direct routes always outrank Tier-2 relay/tunnel
// up to DIRECT_USABLE_MS (or fallbackRtt × DIRECT_REL_TOLERANCE); nothing runs while backgrounded; no token,
// address or body is logged or passed through here except the address a probe dials.

import { classifyDirectHost } from '@/lib/route-optimizer';

export type RouteKind = 'direct' | 'relay' | 'tailcat';
export interface DirectAddress {
  host: string;
  port: number;
}

/** What the manager needs to know about the active Mac, read fresh before every race. */
export interface ManagerView {
  id: string;
  route: RouteKind;
  /** Direct addresses to try (empty when the phone has no pinned transport); first entry is current. */
  direct: DirectAddress[];
  hasRelay: boolean;
  /** The Mac advertises its built-in tunnel (and a native bridge exists to probe it). */
  hasTailcat: boolean;
  /** True while a P2P DataChannel overlay is live over the fallback route. */
  p2pActive?: boolean;
  /** Current phone network kind when known; 'cellular' prunes unreachable RFC1918 LAN probes. */
  phoneNetwork?: 'wifi' | 'cellular' | 'other' | 'unknown';
}

export type Reason = 'network' | 'failure' | 'foreground' | 'launch' | 'retry' | 'degrade' | 'upgrade';
export type Signal =
  | { t: 'network'; network?: 'wifi' | 'cellular' | 'other' | 'unknown' }
  | { t: 'failure' }
  | { t: 'alive' }
  | { t: 'foreground' }
  | { t: 'background' };
export type Decision = { route: 'direct'; address: DirectAddress } | { route: 'relay' } | { route: 'tailcat' };

export interface ManagerState {
  /** True while a user-visible connection / recovery / foreground / network race is in flight. */
  connecting: boolean;
  /** Latest measured RTT (ms) of the active/winning route, or null if not yet measured. */
  rttMs: number | null;
  /** Smoothed RTT jitter/fluctuation (ms) from consecutive samples, or null until 2+ samples. */
  jitterMs: number | null;
}

export interface ManagerDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  view(): ManagerView | null;
  probeDirect(address: DirectAddress, timeoutMs: number): Promise<void>;
  probeRelay(timeoutMs: number): Promise<void>;
  probeTailcat(timeoutMs: number): Promise<void>;
  /** Adopt the decision. Resolves true when the connection (route or address) really changed. */
  apply(id: string, decision: Decision, context: { reason: Reason; from: RouteKind; took: number }): Promise<boolean>;
  /** The route stayed but its sockets may be dead: leave any P2P link, rebuild the client and refetch. */
  refresh(): void;
  /** Evict idle pooled direct sockets before recovering from trouble so half-open connections are not reused. */
  resetDirectConnections?(): void;
  /** Notified whenever connecting state or RTT/jitter telemetry changes. */
  onStateChange?(state: ManagerState): void;
}

/** The phone's network flaps (several events per switch): act once, shortly after the last. */
export const NETWORK_DEBOUNCE_MS = 300;
/** Between two races started by trouble signals (a network change ignores it). */
export const MIN_GAP_MS = 1_500;
/** Pause before the next race while nothing answers: quick first, then settling at 10 s, then 30 s. */
export const RETRY_LADDER_MS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;
export const RETRY_IDLE_MS = 30_000;
export const RETRY_IDLE_AFTER = 8;
/** While on fallback or Tailscale-with-LAN, how long until the next check for a higher-tier path. */
export const UPGRADE_LADDER_MS = [10_000, 15_000, 30_000, 60_000] as const;
/** First look after the app starts on a non-optimal route. */
export const UPGRADE_FIRST_MS = 3_000;
export const PROBE_TIMEOUT_MS = 5_000;
/**
 * The launch race (the app opened on a Mac): LAN/USB answers in tens of ms or not at all, so a probe that has not
 * answered by now is a "not home"; a cold Tailscale path over 4G/5G needs WireGuard + DERP wakeup, so it gets the
 * full 5 s probe budget while Relay still settles the UI immediately (late Tailscale replies promote via onLateDirect).
 */
export const LAUNCH_LAN_PROBE_TIMEOUT_MS = 1_500;
export const LAUNCH_DIRECT_PROBE_TIMEOUT_MS = 5_000;
/** The most the first read waits for the launch race (the provider's gate); past it the stored route serves. */
export const LAUNCH_GATE_MS = 300;
/** The relay's TLS handshake through a proxy can take seconds (the desktop's dial cap is 8 s for the same reason): the probe gets the same headroom. */
export const RELAY_PROBE_TIMEOUT_MS = 8_000;
/** A cold tunnel needs its handshake (and often a DERP hop) before the first answer, so it gets longer than a LAN/relay probe. */
export const TAILCAT_PROBE_TIMEOUT_MS = 15_000;
/** The app has to have been away this long before coming back counts as a reason to re-check. */
export const FOREGROUND_AFTER_MS = 5_000;
/** Within direct tiers, LAN/USB outranks Tailscale unless LAN is slower than TS × 2 + 80 ms. */
export const DIRECT_FACTOR = 1.5;
export const DIRECT_SLACK_MS = 40;
/** A healthy direct (LAN/Tailscale) link always outranks fallback up to this RTT, or fallbackRtt × DIRECT_REL_TOLERANCE. */
export const DIRECT_USABLE_MS = 1_800;
export const DIRECT_REL_TOLERANCE = 4;
/** Direct wait budget after a fallback answers first (context-dependent). */
export const FALLBACK_DIRECT_WAIT_MS = 800;
export const ACTIVE_DIRECT_WAIT_MS = 1_500;
export const UPGRADE_DIRECT_WAIT_MS = 2_500;
/** Confirm-before-downgrade / confirm-before-promote budget on a recently bounced link. */
export const CONFIRM_DIRECT_TIMEOUT_MS = 1_200;
export const CONFIRM_PAUSE_MS = 150;
/** Staying on a promoted direct route this long clears bounce history; dropping sooner escalates cooldown. */
export const FLAP_STABLE_MS = 60_000;
export const FLAP_COOLDOWN_MS = [15_000, 30_000, 60_000, 120_000] as const;
/**
 * Sustained-degradation window before switching away from an active route (especially direct)
 * on a speed/packet-loss fluctuation: re-check after DEGRADE_RECHECK_MS, and only switch once
 * degradation persists across DEGRADE_WINDOW_MS with a faster verified alternative.
 */
export const DEGRADE_WINDOW_MS = 5_000;
export const DEGRADE_RECHECK_MS = 2_500;
/** A direct answer this quick ends the race at once (once Tier-0 siblings finish). */
const DIRECT_INSTANT_MS = 150;

export interface RouteProbe {
  kind: RouteKind;
  address?: DirectAddress;
  run(): Promise<void>;
}

export interface RaceResult {
  direct: { address: DirectAddress; rtt: number } | null;
  relay: { rtt: number } | null;
  tailcat: { rtt: number } | null;
  /** Wall time until the race settled. */
  took: number;
}

export interface RaceOptions {
  preferredDirectHost?: string;
  /** Wait budget for pending direct probes after a fallback (relay/tailcat) answers first. */
  directWaitMs?: number;
  /** Max extra wait for pending Tier-0 LAN/USB probes after a non-LAN direct probe answers quickly. */
  lanWaitMs?: number;
  /**
   * Called if a direct probe (e.g. cold Tailscale over 4G/5G) resolves AFTER the race already settled on a fallback.
   * Lets ConnectionManager promote immediately without waiting for the upgrade ladder.
   */
  onLateDirect?: (candidate: { address: DirectAddress; rtt: number }) => void;
}

interface RaceClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

function directTierRank(host: string): number {
  const tier = classifyDirectHost(host);
  if (tier === 'lan' || tier === 'usb') return 0;
  if (tier === 'tailscale') return 1;
  return 2;
}

function addressKey(address: DirectAddress): string {
  return `${address.host}:${address.port}`;
}

/**
 * Pick the winning direct candidate: LAN/USB (Tier 0) outranks Tailscale (Tier 1) as long as it is
 * not dramatically worse (≤ ×2 + 80 ms), and within the same tier the current address stays sticky
 * unless a sibling is substantially faster.
 */
function pickDirect(
  candidates: readonly { address: DirectAddress; rtt: number }[],
  preferredHost?: string,
): RaceResult['direct'] {
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const next = candidates[i]!;
    const bestRank = directTierRank(best.address.host);
    const nextRank = directTierRank(next.address.host);
    if (nextRank < bestRank) {
      if (next.rtt <= best.rtt * 2 + 80) best = next;
    } else if (bestRank < nextRank) {
      if (next.rtt * 2 + 80 < best.rtt) best = next;
    } else if (preferredHost && best.address.host === preferredHost) {
      if (next.rtt * 1.3 + 25 < best.rtt) best = next;
    } else if (preferredHost && next.address.host === preferredHost) {
      if (best.rtt > next.rtt * 1.3 + 25) best = next;
    } else if (next.rtt < best.rtt) {
      best = next;
    }
  }
  return best;
}

/**
 * Start probes together and measure each round trip. Settles immediately once a Tier-0 direct path
 * answers fast (with all Tier-0 siblings resolved), gives Tailscale a short look for pending LAN/USB,
 * and gives direct probes a context-sized window (`directWaitMs`) when fallback answers first so
 * Tailscale/WireGuard wakeups or DERP hops are never cut off prematurely.
 */
export function raceRoutes(
  probes: RouteProbe[],
  clock: RaceClock,
  preferredOrOptions?: string | RaceOptions,
): Promise<RaceResult> {
  const options: RaceOptions =
    typeof preferredOrOptions === 'string'
      ? { preferredDirectHost: preferredOrOptions }
      : (preferredOrOptions ?? {});
  const preferredDirectHost = options.preferredDirectHost;
  const directWaitMs = options.directWaitMs ?? FALLBACK_DIRECT_WAIT_MS;
  const lanWaitMs = options.lanWaitMs ?? 300;

  return new Promise((resolve) => {
    const start = clock.now();
    let pending = probes.length;
    let pendingDirect = probes.filter((p) => p.kind === 'direct').length;
    let pendingLan = probes.filter((p) => p.kind === 'direct' && p.address && directTierRank(p.address.host) === 0).length;
    let done = false;
    let timer: unknown = null;
    let fallbackAnsweredAt: number | null = null;
    let lateDirectNotified = false;
    const directCandidates: { address: DirectAddress; rtt: number }[] = [];
    let relay: RaceResult['relay'] = null;
    let tailcat: RaceResult['tailcat'] = null;

    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clock.clearTimer(timer);
        timer = null;
      }
      resolve({ direct: pickDirect(directCandidates, preferredDirectHost), relay, tailcat, took: clock.now() - start });
    };
    const scheduleSettle = (waitMs: number) => {
      if (done) return;
      if (timer !== null) clock.clearTimer(timer);
      timer = clock.setTimer(finish, Math.max(0, waitMs));
    };

    if (pending === 0) {
      finish();
      return;
    }

    const canFinishInstant = (best: RaceResult['direct']): boolean => {
      if (!best || best.rtt > DIRECT_INSTANT_MS) return false;
      if (pendingDirect === 0) return true;
      return directTierRank(best.address.host) === 0 && pendingLan === 0;
    };

    const answered = (probe: RouteProbe) => {
      if (done) {
        if (
          probe.kind === 'direct' &&
          probe.address &&
          directCandidates.length === 0 &&
          !lateDirectNotified
        ) {
          lateDirectNotified = true;
          options.onLateDirect?.({ address: probe.address, rtt: clock.now() - start });
        }
        return;
      }
      const rtt = clock.now() - start;
      if (probe.kind === 'direct') {
        directCandidates.push({ address: probe.address!, rtt });
      } else {
        if (fallbackAnsweredAt === null) fallbackAnsweredAt = clock.now();
        if (probe.kind === 'tailcat') {
          if (!tailcat || rtt < tailcat.rtt) tailcat = { rtt };
        } else if (!relay || rtt < relay.rtt) relay = { rtt };
      }

      const bestDirect = pickDirect(directCandidates, preferredDirectHost);
      if (canFinishInstant(bestDirect)) return finish();

      if (timer === null) {
        if (probe.kind === 'direct') {
          if (bestDirect && bestDirect.rtt <= DIRECT_INSTANT_MS) {
            const wait =
              directTierRank(bestDirect.address.host) > 0 && pendingLan > 0
                ? Math.min(Math.max(rtt + 80, 120), lanWaitMs)
                : Math.min(Math.max(rtt + 40, 60), DIRECT_INSTANT_MS);
            scheduleSettle(wait);
          } else {
            scheduleSettle(Math.min(Math.max(rtt, 200), 600));
          }
        } else if (pendingDirect > 0) {
          scheduleSettle(directWaitMs);
        } else {
          scheduleSettle(Math.min(Math.max(rtt, 120), 250));
        }
      } else if (bestDirect && bestDirect.rtt <= DIRECT_INSTANT_MS && pendingDirect === 0) {
        finish();
      }
    };

    const onDirectSettled = (succeeded: boolean) => {
      if (done) return;
      const bestDirect = pickDirect(directCandidates, preferredDirectHost);
      if (canFinishInstant(bestDirect)) {
        finish();
        return;
      }
      if (!succeeded && pendingDirect === 0 && bestDirect === null && fallbackAnsweredAt !== null) {
        // Every direct address already rejected: shrink any remaining directWaitMs to just a brief
        // window (≤ 250 ms from first fallback answer) so the other fallback can finish racing.
        const remaining = 250 - (clock.now() - fallbackAnsweredAt);
        if (remaining <= 0) finish();
        else scheduleSettle(remaining);
      }
    };

    for (const probe of probes) {
      const isDirect = probe.kind === 'direct';
      const isLan = isDirect && probe.address !== undefined && directTierRank(probe.address.host) === 0;
      probe
        .run()
        .then(
          () => {
            if (isDirect) pendingDirect -= 1;
            if (isLan) pendingLan -= 1;
            answered(probe);
            if (isDirect) onDirectSettled(true);
          },
          () => {
            if (isDirect) {
              pendingDirect -= 1;
              if (isLan) pendingLan -= 1;
              onDirectSettled(false);
            }
          },
        )
        .finally(() => {
          pending -= 1;
          if (pending === 0) finish();
        });
    }
  });
}

/**
 * Three-tier route selection:
 * - Tier 0 (LAN/USB) & Tier 1 (Tailscale direct) beat Tier 2 fallbacks whenever usable (≤ DIRECT_USABLE_MS
 *   or ≤ fallback × DIRECT_REL_TOLERANCE). Only genuinely stalled/broken direct links lose to a fast fallback.
 * - Within Tier 2, whichever of relay vs Mac built-in tunnel answered faster wins.
 */
export function chooseRoute(
  direct: RaceResult['direct'],
  relay: RaceResult['relay'],
  tailcat: RaceResult['tailcat'] = null,
): Decision | null {
  const fallback: Decision | null =
    relay !== null && (tailcat === null || relay.rtt <= tailcat.rtt)
      ? { route: 'relay' }
      : tailcat !== null
        ? { route: 'tailcat' }
        : null;
  const fallbackRtt = fallback?.route === 'relay' ? (relay?.rtt ?? null) : (tailcat?.rtt ?? null);
  if (direct && fallbackRtt !== null) {
    const usableCeiling = Math.max(DIRECT_USABLE_MS, fallbackRtt * DIRECT_REL_TOLERANCE);
    return direct.rtt <= usableCeiling ? { route: 'direct', address: direct.address } : fallback;
  }
  if (direct) return { route: 'direct', address: direct.address };
  return fallback;
}

const PRIORITY: Record<Reason, number> = { upgrade: 0, retry: 1, degrade: 2, launch: 3, foreground: 4, failure: 5, network: 6 };

export interface ConnectionManager {
  signal(signal: Signal): void;
  /**
   * The app opened on this Mac (or the active Mac changed): race the direct addresses now, not after the upgrade
   * ladder's first step. Resolves when the first race that follows has settled, at once when there is nothing to
   * race (no direct address, or the app is in the background) — the provider's first-read gate waits on it.
   */
  launch(): Promise<void>;
  /** The active Mac (or its route) changed: forget the ladders and schedule an upgrade look when off Tier-0. */
  reset(): void;
  /** Record an external RTT sample (e.g. from bootstrap) to keep latency/jitter telemetry fresh. */
  recordRtt(rttMs: number): void;
  /** Current connecting / latency / jitter snapshot. */
  state(): ManagerState;
  dispose(): void;
}

export function createConnectionManager(deps: ManagerDeps): ConnectionManager {
  let foreground = true;
  let backgroundedAt: number | null = null;
  let inflight = false;
  let queued: Reason | null = null;
  let raceGen = 0;
  let timer: unknown = null;
  let timerAt = Number.POSITIVE_INFINITY;
  let timerReason: Reason = 'upgrade';
  let lastRaceAt = Number.NEGATIVE_INFINITY;
  let failures = 0;
  let upgradeStep = 0;
  let disposed = false;
  // `launch()` callers waiting for a race to settle.
  let launchWaiters: (() => void)[] = [];
  const flushLaunchWaiters = () => {
    const waiters = launchWaiters;
    launchWaiters = [];
    for (const resolve of waiters) resolve();
  };

  // Flap dampening ledger: tracks recent promotions into direct addresses that collapsed within FLAP_STABLE_MS.
  let directPromotedAt: number | null = null;
  let directPromotedKey: string | null = null;
  const flaps = new Map<string, { bounces: number; holdUntil: number }>();

  // Sustained-degradation window: prevents switching routes on a single latency spike or transient hiccup.
  let degradedSince: number | null = null;

  // Per-(hostId, phoneNetwork) route history with EWMA RTT: remembers which route won on this network
  // so subsequent cold starts and network switches settle faster without sacrificing direct-first priority.
  const HISTORY_TTL_MS = 15 * 60_000;
  const HISTORY_FALLBACK_DIRECT_WAIT_MS = 350;
  const routeHistory = new Map<string, { route: RouteKind; host?: string; ewmaRttMs: number; updatedAt: number }>();
  const historyKey = (view: ManagerView) => `${view.id}|${view.phoneNetwork ?? 'unknown'}`;
  const readHistory = (view: ManagerView, now: number) => {
    const entry = routeHistory.get(historyKey(view));
    if (!entry) return null;
    if (now - entry.updatedAt > HISTORY_TTL_MS) {
      routeHistory.delete(historyKey(view));
      return null;
    }
    return entry;
  };
  const writeHistory = (view: ManagerView, decision: Decision, rtt: number | null, now: number) => {
    if (rtt === null || !Number.isFinite(rtt) || rtt < 0) return;
    const key = historyKey(view);
    const host = decision.route === 'direct' ? decision.address.host : undefined;
    const prev = routeHistory.get(key);
    const same = prev && prev.route === decision.route && prev.host === host && now - prev.updatedAt <= HISTORY_TTL_MS;
    const ewmaRttMs = same ? prev.ewmaRttMs * 0.7 + rtt * 0.3 : rtt;
    routeHistory.set(key, { route: decision.route, host, ewmaRttMs, updatedAt: now });
  };

  // Connection telemetry state exposed to the UI.
  let connecting = false;
  let rttMs: number | null = null;
  let jitterMs: number | null = null;

  const snapshot = (): ManagerState => ({ connecting, rttMs, jitterMs });
  const emitState = () => deps.onStateChange?.(snapshot());
  const setConnecting = (next: boolean) => {
    if (connecting === next) return;
    connecting = next;
    emitState();
  };
  const recordRtt = (rawMs: number) => {
    if (!Number.isFinite(rawMs) || rawMs < 0) return;
    const sample = Math.round(rawMs);
    if (rttMs !== null) {
      const delta = Math.abs(sample - rttMs);
      jitterMs = jitterMs === null ? delta : Math.round(jitterMs * 0.6 + delta * 0.4);
    }
    rttMs = sample;
    emitState();
  };

  const clear = () => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    timerAt = Number.POSITIVE_INFINITY;
  };

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      deps.setTimer(resolve, ms);
    });

  /** One pending run at a time: the earliest time wins, the strongest reason names it. */
  const schedule = (reason: Reason, delay: number) => {
    if (disposed) return;
    const at = deps.now() + delay;
    if (timer !== null) {
      if (PRIORITY[reason] > PRIORITY[timerReason]) timerReason = reason;
      if (at >= timerAt) return;
      deps.clearTimer(timer);
    } else timerReason = reason;
    timerAt = at;
    timer = deps.setTimer(() => {
      timer = null;
      timerAt = Number.POSITIVE_INFINITY;
      void run(timerReason);
    }, delay);
  };

  const retryDelay = (): number =>
    failures >= RETRY_IDLE_AFTER ? RETRY_IDLE_MS : (RETRY_LADDER_MS[Math.min(failures - 1, RETRY_LADDER_MS.length - 1)] ?? RETRY_IDLE_MS);

  /** Direct addresses worth probing on the current phone network (prunes unreachable RFC1918 LAN on cellular). */
  const reachableDirect = (view: ManagerView): DirectAddress[] =>
    view.phoneNetwork === 'cellular'
      ? view.direct.filter((a) => classifyDirectHost(a.host) !== 'lan')
      : view.direct;

  const hasLocalLanCandidate = (view: ManagerView): boolean =>
    reachableDirect(view).some((a) => directTierRank(a.host) === 0);

  const scheduleUpgrade = (view: ManagerView, decision: Decision, fastTailscaleRetry = false) => {
    const reachable = reachableDirect(view);
    const onFallback = decision.route === 'relay' || decision.route === 'tailcat';
    const onTailscaleWithLan =
      decision.route === 'direct' &&
      classifyDirectHost(decision.address.host) === 'tailscale' &&
      hasLocalLanCandidate(view);
    if ((onFallback || onTailscaleWithLan) && reachable.length > 0) {
      const hasTailscale = reachable.some((a) => directTierRank(a.host) === 1);
      const delay =
        fastTailscaleRetry && onFallback && hasTailscale && upgradeStep === 0
          ? UPGRADE_FIRST_MS
          : (UPGRADE_LADDER_MS[Math.min(upgradeStep, UPGRADE_LADDER_MS.length - 1)] ?? UPGRADE_LADDER_MS[0]);
      schedule('upgrade', delay);
      upgradeStep += 1;
    } else upgradeStep = 0;
  };

  const keepStickyFallback = (
    reason: Reason,
    view: ManagerView,
    decision: Decision,
    result: RaceResult,
  ): Decision => {
    if (reason === 'network') return decision;
    if ((view.route !== 'relay' && view.route !== 'tailcat') || decision.route === 'direct') return decision;
    const currentAnswered = view.route === 'relay' ? result.relay : result.tailcat;
    const otherAnswered = view.route === 'relay' ? result.tailcat : result.relay;
    if (currentAnswered === null) return decision;
    const dramaticallyFaster =
      !view.p2pActive &&
      otherAnswered !== null &&
      otherAnswered.rtt * 2 + 150 < currentAnswered.rtt;
    return dramaticallyFaster ? decision : { route: view.route };
  };

  const confirmDirect = async (address: DirectAddress): Promise<boolean> => {
    await pause(CONFIRM_PAUSE_MS);
    if (disposed) return false;
    deps.resetDirectConnections?.();
    try {
      await deps.probeDirect(address, CONFIRM_DIRECT_TIMEOUT_MS);
      return true;
    } catch {
      return false;
    }
  };

  const run = async (reason: Reason): Promise<void> => {
    if (disposed) return;
    if (!foreground && (reason === 'upgrade' || reason === 'retry' || reason === 'degrade' || reason === 'launch')) {
      flushLaunchWaiters();
      return; // resumed by the next foreground
    }
    if (inflight) {
      if (!queued || PRIORITY[reason] > PRIORITY[queued]) queued = reason;
      return;
    }
    const view = deps.view();
    if (!view) {
      flushLaunchWaiters();
      return;
    }
    inflight = true;
    if (reason !== 'upgrade') setConnecting(true);
    lastRaceAt = deps.now();
    try {
      const now = deps.now();
      // Evict pooled direct sockets upfront on any OS network change (old Wi-Fi/cellular sockets are dead
      // and would hang Tailscale probes until timeout), or when recovering off a non-direct route.
      if (reason === 'network' || (view.route !== 'direct' && (reason === 'failure' || reason === 'foreground'))) {
        deps.resetDirectConnections?.();
      }

      const directPool = reachableDirect(view);

      // While on direct (Tailscale) with LAN candidates, background upgrade scans ONLY Tier-0 LAN/USB
      // and never disturbs Tailscale or wastes fallback probes.
      if (reason === 'upgrade' && view.route === 'direct') {
        const lanCandidates = directPool.filter((a) => directTierRank(a.host) === 0);
        if (lanCandidates.length === 0) return;
        const result = await raceRoutes(
          lanCandidates.map((address): RouteProbe => ({ kind: 'direct', address, run: () => deps.probeDirect(address, PROBE_TIMEOUT_MS) })),
          deps,
          view.direct[0]?.host,
        );
        if (disposed) return;
        if (result.direct) {
          const decision: Decision = { route: 'direct', address: result.direct.address };
          failures = 0;
          await deps.apply(view.id, decision, { reason, from: view.route, took: result.took });
          scheduleUpgrade(view, decision);
        } else if (view.direct[0]) {
          scheduleUpgrade(view, { route: 'direct', address: view.direct[0] });
        }
        return;
      }

      // When upgrading from fallback, skip direct candidates currently inside flap cooldown.
      const candidateDirect =
        reason === 'upgrade'
          ? directPool.filter((a) => {
              const flap = flaps.get(addressKey(a));
              return !flap || now >= flap.holdUntil;
            })
          : directPool;

      if (reason === 'upgrade' && view.p2pActive && candidateDirect.length === 0) {
        if (view.route === 'relay' || view.route === 'tailcat') scheduleUpgrade(view, { route: view.route });
        return;
      }

      // The launch race asks "is the Mac reachable directly right now?" with every direct address at once (LAN and
      // Tailscale together, which also wakes the Tailscale path). While a fallback already serves, it probes nothing
      // else; a stored direct route that no longer answers needs the fallbacks in the same race.
      const launching = reason === 'launch';
      const fallbackServing = view.route === 'relay' || view.route === 'tailcat';
      const directProbeTimeout = (address: DirectAddress): number =>
        !launching ? PROBE_TIMEOUT_MS : directTierRank(address.host) === 0 ? LAUNCH_LAN_PROBE_TIMEOUT_MS : LAUNCH_DIRECT_PROBE_TIMEOUT_MS;
      const directProbes = candidateDirect.map(
        (address): RouteProbe => ({ kind: 'direct', address, run: () => deps.probeDirect(address, directProbeTimeout(address)) }),
      );

      const probes: RouteProbe[] =
        (reason === 'upgrade' && view.p2pActive) || (launching && fallbackServing)
          ? directProbes
          : [
              ...directProbes,
              ...(view.hasRelay ? [{ kind: 'relay', run: () => deps.probeRelay(RELAY_PROBE_TIMEOUT_MS) } satisfies RouteProbe] : []),
              ...(view.hasTailcat ? [{ kind: 'tailcat', run: () => deps.probeTailcat(TAILCAT_PROBE_TIMEOUT_MS) } satisfies RouteProbe] : []),
            ];

      const hist = readHistory(view, now);
      let directWaitMs =
        reason === 'upgrade'
          ? UPGRADE_DIRECT_WAIT_MS
          : (reason === 'failure' || reason === 'foreground' || reason === 'network' || reason === 'degrade' || launching) && view.route === 'direct'
            ? ACTIVE_DIRECT_WAIT_MS
            : FALLBACK_DIRECT_WAIT_MS;
      // When history on this (hostId, phoneNetwork) already showed fallback winning, trim the post-fallback
      // direct wait window on launch/network/foreground so unreachable direct probes settle faster.
      if (
        hist &&
        hist.route !== 'direct' &&
        (launching || reason === 'network' || reason === 'foreground') &&
        directWaitMs > HISTORY_FALLBACK_DIRECT_WAIT_MS
      ) {
        directWaitMs = HISTORY_FALLBACK_DIRECT_WAIT_MS;
      }
      const preferredDirectHost =
        hist?.route === 'direct' && hist.host && candidateDirect.some((a) => a.host === hist.host)
          ? hist.host
          : view.direct[0]?.host;

      const myRaceGen = ++raceGen;
      const lanWaitMs = view.phoneNetwork === 'other' ? 150 : 300;
      const promoteLateDirect = async (candidate: { address: DirectAddress; rtt: number }) => {
        if (disposed || !foreground || myRaceGen !== raceGen || inflight) return;
        const cur = deps.view();
        if (!cur || cur.id !== view.id || cur.route === 'direct') return;
        const flap = flaps.get(addressKey(candidate.address));
        if (flap && deps.now() < flap.holdUntil) return;
        const isTailscale = classifyDirectHost(candidate.address.host) === 'tailscale';
        if (!isTailscale && candidate.rtt > DIRECT_USABLE_MS) return;
        const decision: Decision = { route: 'direct', address: candidate.address };
        failures = 0;
        degradedSince = null;
        recordRtt(candidate.rtt);
        writeHistory(cur, decision, candidate.rtt, deps.now());
        await deps.apply(cur.id, decision, { reason: 'upgrade', from: cur.route, took: candidate.rtt });
        if (disposed) return;
        directPromotedAt = deps.now();
        directPromotedKey = addressKey(candidate.address);
        scheduleUpgrade(cur, decision);
      };

      const result = await raceRoutes(probes, deps, {
        preferredDirectHost,
        directWaitMs,
        lanWaitMs,
        onLateDirect: (candidate) => {
          void promoteLateDirect(candidate);
        },
      });
      if (disposed) return;

      // Nothing direct answered while a fallback serves: not a failure and nothing to change. Look again soon
      // (the first step of the upgrade ladder), as the app always has on a non-optimal start.
      if (launching && fallbackServing && !result.direct) {
        failures = 0;
        if (view.route === 'relay' && result.relay) recordRtt(result.relay.rtt);
        else if (view.route === 'tailcat' && result.tailcat) recordRtt(result.tailcat.rtt);
        schedule('upgrade', UPGRADE_FIRST_MS);
        return;
      }

      if (reason === 'upgrade' && view.p2pActive && (view.route === 'relay' || view.route === 'tailcat') && !result.direct) {
        failures = 0;
        const keep: Decision = { route: view.route };
        await deps.apply(view.id, keep, { reason, from: view.route, took: result.took });
        scheduleUpgrade(view, keep);
        return;
      }

      const rawDecision = chooseRoute(result.direct, result.relay, result.tailcat);
      if (!rawDecision) {
        failures += 1;
        schedule('retry', retryDelay());
        return;
      }

      let decision: Decision = rawDecision;
      const activeDirect = view.route === 'direct' ? view.direct[0] : undefined;
      const activeDirectPruned =
        activeDirect !== undefined &&
        view.phoneNetwork === 'cellular' &&
        classifyDirectHost(activeDirect.host) === 'lan';
      let directConfirmedAfterFailure = false;

      // Confirm-before-downgrade: on an active direct route, a single transient hiccup (e.g. Tailscale
      // wakeup or half-open socket) must pass a quick pool-evicted confirm probe before falling back.
      // Never re-probe an RFC1918 LAN address that was just pruned because the phone moved to cellular.
      if (
        (reason === 'failure' || reason === 'foreground' || reason === 'network' || reason === 'degrade') &&
        view.route === 'direct' &&
        activeDirect !== undefined &&
        !activeDirectPruned &&
        result.direct === null &&
        decision.route !== 'direct'
      ) {
        if (await confirmDirect(activeDirect)) {
          decision = { route: 'direct', address: activeDirect };
          directConfirmedAfterFailure = true;
        }
        if (disposed) return;
      }

      // Sustained-degradation guard: do NOT switch away from an active direct route on a single
      // latency spike or transient failure. Require degradation to persist across DEGRADE_WINDOW_MS
      // with a verified, already-connected faster alternative before switching.
      // (`launch` is cold-start discovery, `network` where confirmDirect also failed means OS network changed,
      // and an active LAN address pruned on cellular cannot possibly recover.)
      let heldByDegradeWindow = false;
      if (
        view.route === 'direct' &&
        activeDirect !== undefined &&
        !activeDirectPruned &&
        decision.route !== 'direct' &&
        reason !== 'launch' &&
        !(reason === 'network' && result.direct === null)
      ) {
        const checkAt = deps.now();
        if (degradedSince === null) {
          degradedSince = checkAt;
          heldByDegradeWindow = true;
        } else if (checkAt - degradedSince < DEGRADE_WINDOW_MS) {
          heldByDegradeWindow = true;
        }
        if (heldByDegradeWindow) {
          const remaining = Math.max(200, Math.min(DEGRADE_RECHECK_MS, DEGRADE_WINDOW_MS - (checkAt - degradedSince)));
          decision = { route: 'direct', address: result.direct?.address ?? activeDirect };
          schedule('degrade', remaining);
        } else {
          degradedSince = null;
        }
      } else if (decision.route === 'direct') {
        degradedSince = null;
      }

      // Confirm-before-promote: an address that previously flapped must pass two consecutive checks
      // before we move traffic back onto it.
      if (reason === 'upgrade' && decision.route === 'direct') {
        const key = addressKey(decision.address);
        const flap = flaps.get(key);
        if (flap && flap.bounces > 0) {
          await pause(CONFIRM_PAUSE_MS);
          if (disposed) return;
          let confirmed = false;
          try {
            await deps.probeDirect(decision.address, PROBE_TIMEOUT_MS);
            confirmed = true;
          } catch {
            confirmed = false;
          }
          if (!confirmed) {
            const bounces = flap.bounces + 1;
            const cooldown = FLAP_COOLDOWN_MS[Math.min(bounces - 1, FLAP_COOLDOWN_MS.length - 1)]!;
            flaps.set(key, { bounces, holdUntil: deps.now() + cooldown });
            decision = view.route === 'relay' || view.route === 'tailcat' ? { route: view.route } : decision;
          }
        }
      }

      decision = keepStickyFallback(reason, view, decision, result);
      failures = 0;

      // Record RTT telemetry and per-network route history for the winning/serving route.
      const winningRtt =
        decision.route === 'direct'
          ? (result.direct?.rtt ?? null)
          : decision.route === 'relay'
            ? (result.relay?.rtt ?? null)
            : (result.tailcat?.rtt ?? null);
      if (winningRtt !== null) {
        recordRtt(winningRtt);
        writeHistory(view, decision, winningRtt, deps.now());
      }

      const prevKey = activeDirect ? addressKey(activeDirect) : null;
      const changed = await deps.apply(view.id, decision, { reason, from: view.route, took: result.took });
      if (disposed) return;

      const settledAt = deps.now();
      if (decision.route === 'direct') {
        const nextKey = addressKey(decision.address);
        if (view.route !== 'direct' || prevKey !== nextKey) {
          directPromotedAt = settledAt;
          directPromotedKey = nextKey;
        } else if (directPromotedAt !== null && directPromotedKey === nextKey && settledAt - directPromotedAt >= FLAP_STABLE_MS) {
          flaps.delete(nextKey);
          directPromotedAt = null;
          directPromotedKey = null;
        }
      } else {
        if (
          view.route === 'direct' &&
          prevKey !== null &&
          reason !== 'network' &&
          directPromotedAt !== null &&
          directPromotedKey === prevKey &&
          settledAt - directPromotedAt < FLAP_STABLE_MS
        ) {
          const bounces = (flaps.get(prevKey)?.bounces ?? 0) + 1;
          const cooldown = FLAP_COOLDOWN_MS[Math.min(bounces - 1, FLAP_COOLDOWN_MS.length - 1)]!;
          flaps.set(prevKey, { bounces, holdUntil: settledAt + cooldown });
        }
        directPromotedAt = null;
        directPromotedKey = null;
      }

      // An upgrade look, launch race, or a direct route that answered cleanly without socket eviction
      // must not disturb active sockets/WebSockets. Only refresh on actual failure/eviction or non-direct paths.
      const shouldRefresh =
        !changed &&
        !heldByDegradeWindow &&
        reason !== 'upgrade' &&
        reason !== 'launch' &&
        (view.route !== 'direct' || reason === 'failure' || directConfirmedAfterFailure);
      if (shouldRefresh) deps.refresh();
      scheduleUpgrade(view, decision, reason === 'network');
    } catch {
      failures += 1;
      schedule('retry', retryDelay());
    } finally {
      inflight = false;
      setConnecting(false);
      flushLaunchWaiters();
      const next = queued;
      queued = null;
      if (next && failures === 0) schedule(next, Math.max(0, MIN_GAP_MS - (deps.now() - lastRaceAt)));
    }
  };

  return {
    signal(signal) {
      if (disposed) return;
      switch (signal.t) {
        case 'network':
          failures = 0;
          upgradeStep = 0;
          flaps.clear();
          directPromotedAt = null;
          directPromotedKey = null;
          schedule('network', NETWORK_DEBOUNCE_MS);
          return;
        case 'failure': {
          // Already recovering: the retry ladder owns the pace; every reconnect attempt failing must not add races.
          if (failures > 0) return;
          if (inflight) {
            if (!queued || PRIORITY.failure > PRIORITY[queued]) queued = 'failure';
            return;
          }
          schedule('failure', Math.max(0, MIN_GAP_MS - (deps.now() - lastRaceAt)));
          return;
        }
        case 'alive':
          failures = 0;
          degradedSince = null;
          if (directPromotedAt !== null && deps.now() - directPromotedAt >= FLAP_STABLE_MS) {
            if (directPromotedKey) flaps.delete(directPromotedKey);
            directPromotedAt = null;
            directPromotedKey = null;
          }
          if (timer !== null && (timerReason === 'retry' || timerReason === 'degrade')) clear();
          return;
        case 'background':
          foreground = false;
          backgroundedAt = deps.now();
          clear();
          return;
        case 'foreground': {
          const away = backgroundedAt === null ? 0 : deps.now() - backgroundedAt;
          foreground = true;
          backgroundedAt = null;
          if (away >= FOREGROUND_AFTER_MS || failures > 0) schedule('foreground', 0);
          return;
        }
      }
    },
    reset() {
      raceGen += 1;
      failures = 0;
      upgradeStep = 0;
      degradedSince = null;
      rttMs = null;
      jitterMs = null;
      emitState();
      clear();
      const view = deps.view();
      if (!view || !foreground || view.direct.length === 0) return;
      const onFallback = view.route === 'relay' || view.route === 'tailcat';
      const onTailscaleWithLan =
        view.route === 'direct' &&
        view.direct[0] !== undefined &&
        classifyDirectHost(view.direct[0].host) === 'tailscale' &&
        hasLocalLanCandidate(view);
      if (onFallback || onTailscaleWithLan) schedule('upgrade', UPGRADE_FIRST_MS);
    },
    launch() {
      if (disposed || !foreground) return Promise.resolve();
      const view = deps.view();
      if (!view || view.direct.length === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        launchWaiters.push(resolve);
        schedule('launch', 0);
      });
    },
    recordRtt,
    state: snapshot,
    dispose() {
      disposed = true;
      clear();
      flushLaunchWaiters();
    },
  };
}
