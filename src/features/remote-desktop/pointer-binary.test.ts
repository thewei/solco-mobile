import { describe, expect, it } from 'vitest';

import { encodePointerBinary, POINTER_BINARY_MAGIC, POINTER_BINARY_MOVE, POINTER_BINARY_SCROLL } from './pointer-binary';

describe('encodePointerBinary', () => {
  it('encodes pointer.move into 14-byte big-endian frame', () => {
    const out = encodePointerBinary({ type: 'pointer.move', seq: 42, x: 0.25, y: 0.75 });
    expect(out).not.toBeNull();
    expect(out!.byteLength).toBe(14);
    const view = new DataView(out!.buffer);
    expect(view.getUint8(0)).toBe(POINTER_BINARY_MAGIC);
    expect(view.getUint8(1)).toBe(POINTER_BINARY_MOVE);
    expect(view.getFloat32(2, false)).toBeCloseTo(0.25, 5);
    expect(view.getFloat32(6, false)).toBeCloseTo(0.75, 5);
    expect(view.getUint32(10, false)).toBe(42);
  });

  it('encodes pointer.scroll into 16-byte big-endian frame', () => {
    const out = encodePointerBinary({ type: 'pointer.scroll', seq: 99, dx: -12.5, dy: 36, phase: 'changed' });
    expect(out).not.toBeNull();
    expect(out!.byteLength).toBe(16);
    const view = new DataView(out!.buffer);
    expect(view.getUint8(0)).toBe(POINTER_BINARY_MAGIC);
    expect(view.getUint8(1)).toBe(POINTER_BINARY_SCROLL);
    expect(view.getFloat32(2, false)).toBeCloseTo(-12.5, 5);
    expect(view.getFloat32(6, false)).toBeCloseTo(36, 5);
    expect(view.getUint8(10)).toBe(2);
    expect(view.getUint8(11)).toBe(0);
    expect(view.getUint32(12, false)).toBe(99);
  });

  it('returns null when optional JSON-only fields are present', () => {
    expect(encodePointerBinary({ type: 'pointer.move', seq: 1, x: 0.5, y: 0.5, displayId: 'd1' })).toBeNull();
    expect(encodePointerBinary({ type: 'pointer.scroll', seq: 2, dx: 0, dy: 0, phase: 'ended', vx: 100, vy: -200 })).toBeNull();
  });
});
