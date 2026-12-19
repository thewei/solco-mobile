// [INPUT]: the active Mac's HostClientV3 (useHostV3) and the native peer factory (lib/rd-native).
// [OUTPUT]: useRemoteDesktop() → { session, snap, supported, start, end } — one RdSession per screen,
//           bound to whichever client is current when `start` runs.
// [POS]: The React edge of the connection state machine. Screens never construct a session or a peer.
//        Off the LAN (the relay, or the P2P link riding it) the STUN/TURN entries the Mac advertises are used —
//        one list for the whole stack, the same one the P2P DataChannel uses — so the video finds a direct
//        hole-punched path (P2P) or a TURN relay; on the LAN/Tailscale none are asked for, so a dead STUN
//        server can never delay a local connection (the Mac does the same, keyed on the offer's candidates).
//        A reconnect always asks (bounded 1.5 s): the route flag lags a Wi-Fi -> cellular switch.
// [PROTOCOL]: 变更时更新此头部
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import type { RdMode, RdTier } from '@/contracts/host-v3';
import { subscribeRdIce, useRemoteDesktopInfo } from '@/features/host/queries-v3';
import { useHostV3 } from '@/lib/host-v3-provider';
import { isOffLan, routeKeyOf } from '@/lib/route-optimizer';
import { getRdPeerFactory } from '@/lib/rd-native';
import { createUltraRdPeer, extractHostFromBaseUrl, isUltraStreamAvailable } from '@/lib/rd-ultra';
import { createIceSource, sharedIceCache } from './ice-source';
import { sharedIconCache } from './icon-cache';
import { RdSession } from './session';

export function useRemoteDesktop() {
  const { activeId, client, connection, p2pActive, route } = useHostV3();
  const info = useRemoteDesktopInfo(Boolean(client));
  const offLan = isOffLan(route, connection, p2pActive);
  const trickleCapable = info.data?.capabilities?.trickleIce === true;
  const binaryPointerCapable = info.data?.capabilities?.binaryPointer === true;
  const ultraCapable = info.data?.capabilities?.ultraStream === true;
  const ultraHost = extractHostFromBaseUrl(connection?.host);
  const ref = useRef({ activeId, client, offLan, trickleCapable, binaryPointerCapable, ultraCapable, ultraHost });
  ref.current = { activeId, client, offLan, trickleCapable, binaryPointerCapable, ultraCapable, ultraHost };
  // Shared per-host ICE cache across mounts: re-entering Remote Desktop off-LAN reuses the warm list in 0 ms.
  const iceSource = useRef(
    createIceSource({
      ask: () => ref.current.client?.p2pIce() ?? null,
      cacheKey: () => ref.current.activeId,
      cache: sharedIceCache,
    }),
  );

  const [factory] = useState(() => getRdPeerFactory());
  const [session] = useState(
    () =>
      new RdSession({
        host: {
          remoteDesktopSession: (offer) => {
            const c = ref.current.client;
            if (!c) return Promise.reject(new Error('not paired'));
            return c.remoteDesktopSession(offer);
          },
          remoteDesktopIce: (sessionId, candidates) => {
            const c = ref.current.client;
            if (!c) return Promise.resolve();
            return c.remoteDesktopIce(sessionId, candidates);
          },
        },
        createPeer: (ice, events) => {
          if (!factory) throw new Error('WebRTC is not available in this build');
          return factory(ice, events);
        },
        iconCache: sharedIconCache,
        // Enable Trickle ICE on LAN too whenever the Mac advertises support, avoiding host-gather wait.
        useTrickle: () => ref.current.trickleCapable,
        useBinaryPointer: () => ref.current.binaryPointerCapable,
        // Prefer Apple-native Ultra Stream (TLS 1.3 + VideoToolbox HEVC) on LAN when both sides support it.
        useUltra: () =>
          isUltraStreamAvailable() && !ref.current.offLan && ref.current.ultraCapable && ref.current.ultraHost
            ? { host: ref.current.ultraHost }
            : null,
        connectUltra: createUltraRdPeer,
        trace: (event) => console.info('[rd]', event),
        iceServers: (attempt) => iceSource.current(attempt, ref.current.offLan),
      }),
  );
  // Shield screen roots (DesktopSession, RemoteLive, DesktopApps) from 2 s pong/rttMs/stats churn;
  // components that display live rttMs or stats subscribe directly via useRdSelector.
  const snap = useRdSelector(
    session,
    (s) => s,
    (a, b) =>
      a === b ||
      (a.status === b.status &&
        a.mode === b.mode &&
        a.streamURL === b.streamURL &&
        a.state === b.state &&
        a.error === b.error &&
        a.notice === b.notice &&
        a.degraded === b.degraded &&
        a.reconnecting === b.reconnecting &&
        a.clipboardIn === b.clipboardIn &&
        a.transfer === b.transfer &&
        (a.windows === b.windows ||
          (a.windows.windows === b.windows.windows &&
            a.windows.apps === b.windows.apps &&
            a.windows.opening === b.windows.opening &&
            a.windows.openFailed === b.windows.openFailed &&
            a.windows.gone === b.windows.gone &&
            a.windows.quitting === b.windows.quitting &&
            a.windows.quitPending === b.windows.quitPending &&
            a.windows.noNewWindow === b.windows.noNewWindow &&
            a.windows.zoomUnavailable === b.windows.zoomUnavailable)) &&
        a.fit === b.fit &&
        a.menu === b.menu &&
        a.stats?.pathType === b.stats?.pathType),
  );

  // Route Mac-side Trickle ICE candidates from /api/v3/events into the live session.
  useEffect(() => subscribeRdIce((sid, cand) => session.onRemoteIceCandidate(sid, cand)), [session]);

  // Leaving the screen ends the session; the Mac releases everything it held either way.
  useEffect(() => () => session.end(), [session]);

  // The connection manager moved the Mac to another way in (LAN → relay/tunnel after a Wi-Fi → cellular switch): an
  // attempt still waiting on the old way is replaced. P2P overlays do not count (they swap `client`, not `connection`).
  const routeKey = routeKeyOf(route, connection);
  useEffect(() => session.routeChanged(), [routeKey, session]);

  // The phone's network changed or the app came back: a live link is probed, a reconnect skips its wait.
  useEffect(() => {
    const app = AppState.addEventListener('change', (state) => state === 'active' && session.nudge());
    let net: { remove(): void } | undefined;
    let stopped = false;
    void import('expo-network')
      .then((Network) => {
        if (stopped) return;
        net = Network.addNetworkStateListener((state) => state.isConnected !== false && session.nudge());
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      app.remove();
      net?.remove();
    };
  }, [session]);

  const start = useCallback(
    (mode: RdMode, tier?: RdTier, displayId?: string, idle?: boolean, fps?: 30 | 60) => session.start({ mode, tier, fps, displayId, idle }),
    [session],
  );
  const end = useCallback(() => session.end(), [session]);
  return { session, snap, supported: factory !== null || isUltraStreamAvailable(), start, end };
}

/**
 * Fine-grained selector over RdSession: only triggers a re-render when the selected slice changes
 * according to `isEqual` (default Object.is), shielding UI trees from 2 s pong/rttMs/stats churn.
 */
export function useRdSelector<T>(
  session: RdSession,
  selector: (snap: ReturnType<RdSession['getSnapshot']>) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ has: boolean; value: T }>({ has: false, value: undefined as T });
  const getSnapshot = useCallback(() => {
    const next = selector(session.getSnapshot());
    if (cache.current.has && isEqual(cache.current.value, next)) {
      return cache.current.value;
    }
    cache.current = { has: true, value: next };
    return next;
  }, [session, selector, isEqual]);
  return useSyncExternalStore(session.subscribe, getSnapshot);
}

/** Subscribes exclusively to one window's thumbnail so arriving thumbnails only re-render that WindowCard. */
export function useRdThumb(session: RdSession, windowId: string): string | undefined {
  const subscribe = useCallback((fn: () => void) => session.subscribeThumb(windowId, fn), [session, windowId]);
  const getSnapshot = useCallback(() => session.getThumb(windowId), [session, windowId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Subscribes exclusively to one app's icon so arriving icons only re-render that AppIcon. */
export function useRdIcon(session: RdSession, bundleId: string | undefined): string | undefined {
  const subscribe = useCallback(
    (fn: () => void) => (bundleId ? session.subscribeIcon(bundleId, fn) : () => undefined),
    [session, bundleId],
  );
  const getSnapshot = useCallback(() => (bundleId ? session.getIcon(bundleId) : undefined), [session, bundleId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
