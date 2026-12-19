// [INPUT]: Optional Apple-native SolcoUltraStream Expo module (modules/solco-ultra-stream).
// [OUTPUT]: isUltraStreamAvailable(), createUltraPeer(), RdUltraVideo — zero-crash optional bridge
//           that unlocks native TLS 1.3 + VideoToolbox HEVC + AVSampleBufferDisplayLayer on iOS builds
//           while falling back transparently to WebRTC on older dev clients or Android.
// [PROTOCOL]: 变更时更新此头部
import { createElement, type ComponentType } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { PeerEvents, RdPeer } from '@/features/remote-desktop/session';

/** Sentinel streamURL identifying an active Apple-native Ultra Stream surface. */
export const ULTRA_STREAM_URL = 'ultra://native';

export interface UltraEndpoint {
  host: string;
  port: number;
  tokenHex: string;
  certSha256: string;
  preferHEVC?: boolean;
}

interface UltraNativeModule {
  connect(host: string, port: number, tokenHex: string, certSha256: string, preferHEVC: boolean): void;
  disconnect(): void;
  sendControl(text: string): boolean;
  sendPointerBinary(bytes: number[]): boolean;
  sendPointerMove?(x: number, y: number, seq: number): boolean;
  sendPointerScroll?(dx: number, dy: number, phase: number, momentum: number, seq: number): boolean;
  requestKeyframe(): void;
  startBonjourDiscovery?(serviceType?: string): void;
  stopBonjourDiscovery?(): void;
  addListener?(eventName: string, listener: (event: Record<string, unknown>) => void): { remove(): void };
}

function loadUltraModule(): UltraNativeModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const core = require('expo-modules-core') as { requireOptionalNativeModule?: <T>(name: string) => T | null };
    return core.requireOptionalNativeModule?.<UltraNativeModule>('SolcoUltraStream') ?? null;
  } catch {
    return null;
  }
}

function loadUltraView(): ComponentType<{ active?: boolean; style?: StyleProp<ViewStyle> }> | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const core = require('expo-modules-core') as { requireNativeViewManager?: <T>(name: string) => T | null };
    if (!loadUltraModule()) return null;
    return core.requireNativeViewManager?.<ComponentType<{ active?: boolean; style?: StyleProp<ViewStyle> }>>('SolcoUltraStream') ?? null;
  } catch {
    return null;
  }
}

/** True when the native iOS SolcoUltraStream module is compiled into this binary. */
export function isUltraStreamAvailable(): boolean {
  return loadUltraModule() !== null;
}

/** Extracts the bare hostname / IP address from a host string or http(s) base URL. */
export function extractHostFromBaseUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const withScheme = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
    const host = new URL(withScheme).hostname;
    return host ? host.replace(/^\[|\]$/g, '') : null;
  } catch {
    return null;
  }
}

export interface UltraPeerHandle {
  sendControl(text: string): boolean;
  sendPointerBinary(data: Uint8Array): boolean;
  sendPointerMove?(x: number, y: number, seq: number): boolean;
  sendPointerScroll?(dx: number, dy: number, phase: number, momentum: number, seq: number): boolean;
  requestKeyframe(): void;
  close(): void;
}

/** Opens a direct Apple-native Ultra Stream session (TLS 1.3 + VideoToolbox HEVC/H.264). */
export function connectUltraPeer(endpoint: UltraEndpoint, events: Pick<PeerEvents, 'onControlOpen' | 'onControlClose' | 'onControlText' | 'onState'>): UltraPeerHandle | null {
  const mod = loadUltraModule();
  if (!mod) return null;

  const subs: { remove(): void }[] = [];
  if (mod.addListener) {
    subs.push(
      mod.addListener('onControl', (e) => {
        if (typeof e.text === 'string') events.onControlText(e.text);
      }),
      mod.addListener('onState', (e) => {
        const s = e.state;
        if (s === 'connected') {
          events.onControlOpen();
          events.onState('connected');
        } else if (s === 'disconnected') {
          events.onState('disconnected');
        } else if (s === 'failed' || s === 'closed') {
          events.onControlClose();
          events.onState(s);
        }
      }),
    );
  }

  mod.connect(endpoint.host, endpoint.port, endpoint.tokenHex, endpoint.certSha256, endpoint.preferHEVC !== false);

  return {
    sendControl: (text) => mod.sendControl(text),
    sendPointerBinary: (data) => mod.sendPointerBinary(Array.from(data)),
    sendPointerMove: mod.sendPointerMove ? (x, y, seq) => mod.sendPointerMove!(x, y, seq) : undefined,
    sendPointerScroll: mod.sendPointerScroll ? (dx, dy, phase, momentum, seq) => mod.sendPointerScroll!(dx, dy, phase, momentum, seq) : undefined,
    requestKeyframe: () => mod.requestKeyframe(),
    close: () => {
      for (const s of subs) s.remove();
      mod.disconnect();
    },
  };
}

/** Opens an Apple-native Ultra Stream peer adapted to the RdPeer interface used by RdSession. */
export function createUltraRdPeer(endpoint: UltraEndpoint, events: PeerEvents): RdPeer | null {
  const handle = connectUltraPeer(endpoint, {
    onControlOpen: () => {
      events.onStream(ULTRA_STREAM_URL);
      events.onPointerOpen();
      events.onControlOpen();
    },
    onControlClose: () => events.onControlClose(),
    onControlText: (text) => events.onControlText(text),
    onState: (state) => events.onState(state),
  });
  if (!handle) return null;
  return {
    createOffer: () => Promise.resolve(''),
    accept: () => Promise.resolve(),
    sendControl: (text) => handle.sendControl(text),
    sendPointer: (text) => handle.sendControl(text),
    sendPointerBinary: (data) => handle.sendPointerBinary(data),
    sendPointerMove: handle.sendPointerMove,
    sendPointerScroll: handle.sendPointerScroll,
    close: () => handle.close(),
  };
}

let cachedUltraView: ComponentType<{ active?: boolean; style?: StyleProp<ViewStyle> }> | null | undefined;

/** Native AVSampleBufferDisplayLayer video surface for Ultra Stream (null when module is absent). */
export function RdUltraVideo({ active = true, style }: { active?: boolean; style?: StyleProp<ViewStyle> }) {
  if (cachedUltraView === undefined) cachedUltraView = loadUltraView();
  return cachedUltraView ? createElement(cachedUltraView, { active, style }) : null;
}
