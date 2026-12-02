import { describe, expect, it } from 'vitest';

import { factLabel, factTone } from './progress-model';

describe('progress-model', () => {
  it('words and tones for facts; unknown kinds stay readable', () => {
    expect(factLabel({ kind: 'ready' })).toBe('Needs you');
    expect(factLabel({ kind: 'task_added' })).toBe('Task filed');
    expect(factLabel({ kind: 'run_finished' })).toBe('Run settled');
    expect(factLabel({ kind: 'pulse' })).toBe('Progress');
    expect(factTone({ kind: 'blocked' })).toBe('bad');
    expect(factTone({ kind: 'verified' })).toBe('ok');
    expect(factTone({ kind: 'routine_failed' })).toBe('bad');
    expect(factLabel({ kind: 'newkind' })).toBe('newkind');
    expect(factTone({ kind: 'newkind' })).toBe('muted');
  });
});
