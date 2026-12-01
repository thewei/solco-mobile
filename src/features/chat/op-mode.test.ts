import { describe, expect, it } from 'vitest';

import { chatOpMode } from './op-mode';

describe('chatOpMode', () => {
  it('routes to pending before a hand-off launch adopts a real pane', () => {
    expect(chatOpMode({ pending: true, pane: null, offlineId: '' })).toBe('pending');
  });

  it('routes to pane once a pending hand-off adopts a real pane', () => {
    expect(chatOpMode({ pending: true, pane: 'w1:p9', offlineId: '' })).toBe('pane');
  });

  it('routes to offline for an assistant chat without a live pane', () => {
    expect(chatOpMode({ pending: false, pane: null, offlineId: 'asst-1' })).toBe('offline');
  });

  it('routes to pane once an offline assistant chat adopts a live pane', () => {
    expect(chatOpMode({ pending: false, pane: 'w1:p2', offlineId: 'asst-1' })).toBe('pane');
  });

  it('routes to pane for a direct pane chat', () => {
    expect(chatOpMode({ pending: false, pane: 'w1:p1', offlineId: '' })).toBe('pane');
  });
});
