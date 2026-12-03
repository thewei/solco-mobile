import { describe, expect, it } from 'vitest';

import { askToShow } from './ask-focus';

const a = (id: string, state: string) => ({ id, state });

describe('askToShow', () => {
  it('prefers the ask a notification named', () => {
    expect(askToShow([a('1', 'pending'), a('2', 'answered')], '2')).toBe('2');
  });
  it('ignores a named ask that is not in the thread', () => {
    expect(askToShow([a('1', 'answered'), a('2', 'pending')], 'gone')).toBe('2');
  });
  it('lands on the newest pending ask, not the first', () => {
    expect(askToShow([a('1', 'pending'), a('2', 'answered'), a('3', 'pending')])).toBe('3');
  });
  it('lands on the newest ask when none is pending', () => {
    expect(askToShow([a('1', 'answered'), a('2', 'expired')])).toBe('2');
  });
  it('has nothing to show for an empty thread', () => {
    expect(askToShow([])).toBeNull();
  });
});
