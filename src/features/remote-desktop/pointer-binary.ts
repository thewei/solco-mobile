// Compact binary encoder for high-frequency unreliable pointer frames (move / scroll).
// Mirrors Go internal/remotedesktop/protocol/pointer_binary.go byte-for-byte.
import type { RdPhoneMessage } from '@/contracts/host-v3';

export const POINTER_BINARY_MAGIC = 0x50; // 'P'
export const POINTER_BINARY_MOVE = 0x01;
export const POINTER_BINARY_SCROLL = 0x02;

const PHASE_CODE: Record<string, number> = {
  '': 0,
  began: 1,
  changed: 2,
  ended: 3,
};

const MOM_CODE: Record<string, number> = {
  '': 0,
  begin: 1,
  continue: 2,
  end: 3,
};

/**
 * Encodes eligible pointer.move (14 bytes) and pointer.scroll (16 bytes) messages to compact binary.
 * When activeDisplayId is provided, a matching displayId is omitted because the Mac defaults to the active display.
 * Returns null for messages carrying non-matching displayId or optional fling fields (vx, vy) so callers fall back to JSON.
 */
export function encodePointerBinary(msg: RdPhoneMessage, activeDisplayId?: string): Uint8Array | null {
  if (msg.type === 'pointer.move') {
    if (msg.displayId && msg.displayId !== activeDisplayId) return null;
    const buf = new ArrayBuffer(14);
    const view = new DataView(buf);
    view.setUint8(0, POINTER_BINARY_MAGIC);
    view.setUint8(1, POINTER_BINARY_MOVE);
    view.setFloat32(2, msg.x, false);
    view.setFloat32(6, msg.y, false);
    view.setUint32(10, msg.seq >>> 0, false);
    return new Uint8Array(buf);
  }
  if (msg.type === 'pointer.scroll') {
    if (msg.vx || msg.vy) return null;
    const phase = PHASE_CODE[msg.phase ?? ''];
    const mom = MOM_CODE[msg.momentum ?? ''];
    if (phase === undefined || mom === undefined) return null;
    const buf = new ArrayBuffer(16);
    const view = new DataView(buf);
    view.setUint8(0, POINTER_BINARY_MAGIC);
    view.setUint8(1, POINTER_BINARY_SCROLL);
    view.setFloat32(2, msg.dx, false);
    view.setFloat32(6, msg.dy, false);
    view.setUint8(10, phase);
    view.setUint8(11, mom);
    view.setUint32(12, msg.seq >>> 0, false);
    return new Uint8Array(buf);
  }
  return null;
}
