import { describe, expect, it } from 'vitest';

import { parsePairUrl } from '@/lib/pairing-v3';
import { createSender, parseMacMessage } from './protocol';

const VALID_FP = 'a'.repeat(64);
const VALID_CODE = 'A'.repeat(26);

describe('pairing & remote-desktop protocol invariants', () => {
  it('rejects malformed or half-specified solco://pair URLs', () => {
    expect(parsePairUrl('')).toBeNull();
    expect(parsePairUrl(`https://example.com/pair?h=1.2.3.4&p=8443&fp=${VALID_FP}&c=${VALID_CODE}`)).toBeNull();
    expect(parsePairUrl('solco://pair?h=192.168.1.10&p=8443&c=' + VALID_CODE)).toBeNull();
    expect(parsePairUrl(`solco://pair?h=192.168.1.10&p=notaport&fp=${VALID_FP}&c=${VALID_CODE}`)).toBeNull();
    expect(parsePairUrl(`solco://pair?h=192.168.1.10&p=8443&fp=${VALID_FP}&c=${VALID_CODE}&r=https://relay.example`)).toBeNull();
    expect(parsePairUrl(`solco://pair?h=192.168.1.10&p=8443&fp=${VALID_FP}&c=${VALID_CODE}&rt=tok_1234567890abcdef`)).toBeNull();

    const valid = parsePairUrl(`solco://pair?h=192.168.1.10&p=8443&fp=${VALID_FP}&c=${VALID_CODE}&n=MyMac`);
    expect(valid).not.toBeNull();
    expect(valid?.host).toBe('192.168.1.10');
    expect(valid?.port).toBe(8443);
  });

  it('parseMacMessage safely returns null for malformed remote-desktop messages', () => {
    expect(parseMacMessage(null)).toBeNull();
    expect(parseMacMessage('not-json{')).toBeNull();
    expect(parseMacMessage({})).toBeNull();
    expect(parseMacMessage({ type: 'nonexistent.msg' })).toBeNull();
  });

  it('createSender clamps normalized coordinates to [0, 1] and routes pointer vs control', () => {
    const sent: { channel: string; message: Record<string, unknown> }[] = [];
    const sender = createSender((out) => sent.push(out as never));

    sender.pointerMove({ x: -0.5, y: 1.8 });
    expect(sent[0]?.channel).toBe('pointer');
    expect(sent[0]?.message).toMatchObject({ type: 'pointer.move', x: 0, y: 1 });

    sender.key('Return', true);
    expect(sent[1]?.channel).toBe('control');
    expect(sent[1]?.message).toMatchObject({ type: 'key', code: 'Return', down: true });
  });
});
