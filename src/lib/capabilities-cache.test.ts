import { describe, expect, it } from 'vitest';

import { parseCapsCache, rememberCaps, serializeCapsCache } from './capabilities-cache';

const caps = { terminal: true, chat: true, feedback: true, automations: false };

describe('capabilities cache', () => {
  it('round-trips what was remembered', () => {
    const cache = rememberCaps({}, 'host1|', caps)!;
    expect(parseCapsCache(serializeCapsCache(cache))).toEqual({ 'host1|': caps });
  });

  it('reads nothing or garbage as empty and never throws', () => {
    expect(parseCapsCache(null)).toEqual({});
    expect(parseCapsCache('')).toEqual({});
    expect(parseCapsCache('{nope')).toEqual({});
    expect(parseCapsCache('[1,2]')).toEqual({});
    expect(parseCapsCache('"x"')).toEqual({});
  });

  it('drops an entry that no longer matches the schema, keeps the rest', () => {
    const raw = JSON.stringify({ good: caps, bad: { terminal: 'yes' }, worse: 5 });
    expect(Object.keys(parseCapsCache(raw))).toEqual(['good']);
  });

  it('reports no change when the same answer is remembered again', () => {
    const cache = rememberCaps({}, 'h|', caps)!;
    expect(rememberCaps(cache, 'h|', { ...caps })).toBeNull();
    expect(rememberCaps(cache, 'h|', { ...caps, automations: true })).not.toBeNull();
  });

  it('ignores an empty key and caps the number of hosts kept', () => {
    expect(rememberCaps({}, '', caps)).toBeNull();
    let cache = {};
    for (let i = 0; i < 20; i += 1) cache = rememberCaps(cache, `h${i}|`, caps) ?? cache;
    expect(Object.keys(cache)).toHaveLength(16);
    expect(Object.keys(cache)).toContain('h19|');
    expect(Object.keys(cache)).not.toContain('h0|');
  });
});
