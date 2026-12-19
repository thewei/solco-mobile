import { describe, expect, it } from 'vitest';

import type { RdAnswer, RdOffer, RdSessionState } from '@/contracts/host-v3';
import { RdSession, type PeerEvents, type RdPeer } from '@/features/remote-desktop/session';
import { connectUltraPeer, extractHostFromBaseUrl, isUltraStreamAvailable, ULTRA_STREAM_URL } from './rd-ultra';

const BASE_STATE: RdSessionState = {
  mode: 'full',
  displayId: '1',
  displays: [{ id: '1', name: 'Main', x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, isMain: true }],
  tier: 'standard',
  width: 1440,
  height: 900,
  fps: 60,
  hardware: true,
  cursor: true,
};

describe('rd-ultra optional native bridge', () => {
  it('gracefully reports unavailable in non-iOS / JS test environments without crashing', () => {
    expect(isUltraStreamAvailable()).toBe(false);
    const handle = connectUltraPeer(
      { host: '127.0.0.1', port: 9000, tokenHex: '00'.repeat(32), certSha256: '11'.repeat(32) },
      { onControlOpen: () => {}, onControlClose: () => {}, onControlText: () => {}, onState: () => {} },
    );
    expect(handle).toBeNull();
  });

  it('extracts bare hostnames and IPs from host strings and base URLs', () => {
    expect(extractHostFromBaseUrl('http://192.168.1.42:8756')).toBe('192.168.1.42');
    expect(extractHostFromBaseUrl('192.168.1.42:8756')).toBe('192.168.1.42');
    expect(extractHostFromBaseUrl('macbook.local')).toBe('macbook.local');
    expect(extractHostFromBaseUrl('https://[fd7a:115c:a1e0::1]:8756/api')).toBe('fd7a:115c:a1e0::1');
    expect(extractHostFromBaseUrl('')).toBeNull();
    expect(extractHostFromBaseUrl(undefined)).toBeNull();
  });

  it('negotiates Ultra Stream without WebRTC SDP and routes binary pointers directly', async () => {
    const offers: RdOffer[] = [];
    const sentBin: Uint8Array[] = [];
    let ultraEvents: PeerEvents | null = null;
    const ultraPeer: RdPeer = {
      createOffer: () => Promise.resolve(''),
      accept: () => Promise.resolve(),
      sendControl: () => true,
      sendPointer: () => true,
      sendPointerBinary: (data) => {
        sentBin.push(data);
        return true;
      },
      close: () => {},
    };

    const sess = new RdSession({
      host: {
        remoteDesktopSession: async (offer): Promise<RdAnswer> => {
          offers.push(offer);
          return {
            sessionId: 'ultra-s1',
            sdp: '',
            state: BASE_STATE,
            ultra: { port: 54321, token: 'aa'.repeat(32), certSha256: 'bb'.repeat(32), hevc: true },
          };
        },
      },
      createPeer: () => {
        throw new Error('WebRTC peer should not be created when Ultra succeeds');
      },
      useUltra: () => ({ host: '192.168.1.42' }),
      connectUltra: (_ep, events) => {
        ultraEvents = events;
        return ultraPeer;
      },
    });

    await sess.start({ mode: 'full', tier: 'standard', fps: 60 });
    expect(offers).toHaveLength(1);
    expect(offers[0]?.ultra).toBe(true);
    expect(offers[0]?.sdp).toBeUndefined();

    ultraEvents!.onStream(ULTRA_STREAM_URL);
    ultraEvents!.onPointerOpen();
    ultraEvents!.onControlOpen();
    ultraEvents!.onState('connected');

    expect(sess.getSnapshot().status).toBe('live');
    expect(sess.getSnapshot().streamURL).toBe(ULTRA_STREAM_URL);

    sess.send.pointerMove({ x: 0.5, y: 0.5 });
    expect(sentBin.length).toBe(1);
    sess.end();
  });

  it('automatically falls back to WebRTC when initial Ultra TLS connect fails', async () => {
    const offers: RdOffer[] = [];
    let ultraEvents: PeerEvents | null = null;
    let rtcEvents: PeerEvents | null = null;
    const fakePeer: RdPeer = {
      createOffer: () => Promise.resolve('v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n'),
      accept: () => Promise.resolve(),
      sendControl: () => true,
      sendPointer: () => true,
      close: () => {},
    };

    const sess = new RdSession({
      host: {
        remoteDesktopSession: async (offer): Promise<RdAnswer> => {
          offers.push(offer);
          if (offer.ultra) {
            return {
              sessionId: 'ultra-s1',
              sdp: '',
              state: BASE_STATE,
              ultra: { port: 54321, token: 'aa'.repeat(32), certSha256: 'bb'.repeat(32), hevc: true },
            };
          }
          return { sessionId: 'rtc-s2', sdp: 'v=0\r\nanswer', state: BASE_STATE };
        },
      },
      createPeer: (_ice, events) => {
        rtcEvents = events;
        return fakePeer;
      },
      useUltra: () => ({ host: '192.168.1.42' }),
      connectUltra: (_ep, events) => {
        ultraEvents = events;
        return fakePeer;
      },
    });

    await sess.start({ mode: 'full', tier: 'standard' });
    expect(offers).toHaveLength(1);
    expect(offers[0]?.ultra).toBe(true);

    // Simulate Ultra TLS handshake failure before becoming live
    ultraEvents!.onState('failed');
    await new Promise((r) => setTimeout(r, 20));

    expect(offers).toHaveLength(2);
    expect(offers[1]?.ultra).toBeUndefined();
    expect(offers[1]?.sdp).toContain('v=0');

    rtcEvents!.onStream('webrtc://stream-1');
    rtcEvents!.onControlOpen();
    expect(sess.getSnapshot().status).toBe('live');
    expect(sess.getSnapshot().streamURL).toBe('webrtc://stream-1');
    sess.end();
  });
});
