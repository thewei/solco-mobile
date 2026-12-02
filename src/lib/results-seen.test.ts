import { describe, expect, it } from 'vitest';

import { parseResultsSeen, serializeResultsSeen } from './results-seen';

describe('results-seen codec', () => {
  it('round-trips per-task dismissals', () => {
    expect(parseResultsSeen(serializeResultsSeen({ a_1: { tasks: { t_1: 1800000000000 } } }))).toEqual({
      a_1: { tasks: { t_1: 1800000000000 } },
    });
  });

  it('reads nothing, garbage, legacy numbers and the wrong shape as "nothing seen"', () => {
    for (const raw of [undefined, null, '', 'not json', '[]', '{"a":500}', '{"a":"x"}', '{"a":-1}', '{"a":1.5}', '{"a":{"unknown":1}}']) {
      expect(parseResultsSeen(raw)).toEqual({});
    }
  });

  it('keeps only the 32 newest assistant entries', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a_${i}`, { tasks: { t_1: i + 1 } }]));
    const kept = parseResultsSeen(serializeResultsSeen(many));
    expect(Object.keys(kept)).toHaveLength(32);
    expect(kept.a_39).toEqual({ tasks: { t_1: 40 } });
    expect(kept.a_7).toBeUndefined();
    expect(kept.a_8).toEqual({ tasks: { t_1: 9 } });
  });
});
