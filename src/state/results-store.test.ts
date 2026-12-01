import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateResultsSeen, useResultsStore } from './results-store';

const storage = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock('@/lib/results-seen-storage', () => ({ loadResultsSeen: storage.load, saveResultsSeen: storage.save }));

beforeEach(() => {
  storage.load.mockReset();
  storage.save.mockReset().mockResolvedValue(undefined);
  useResultsStore.setState({ seen: {} });
});

describe('result-card dismissal persistence', () => {
  it('adopts the stored entries at start without writing', async () => {
    storage.load.mockResolvedValue({ a_1: { watermark: 500, tasks: { t_1: 600 } } });
    await hydrateResultsSeen();
    expect(useResultsStore.getState().seen).toEqual({ a_1: { watermark: 500, tasks: { t_1: 600 } } });
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('records each dismissed taskId independently without advancing a global watermark', () => {
    useResultsStore.getState().dismiss('a_1', 't_new', 900);
    useResultsStore.getState().dismiss('a_1', 't_old', 400);
    useResultsStore.getState().dismiss('a_2', 't_1', 100);
    expect(useResultsStore.getState().seen).toEqual({
      a_1: { tasks: { t_new: 900, t_old: 400 } },
      a_2: { tasks: { t_1: 100 } },
    });
    expect(storage.save).toHaveBeenLastCalledWith({
      a_1: { tasks: { t_new: 900, t_old: 400 } },
      a_2: { tasks: { t_1: 100 } },
    });
  });

  it('merges a dismissal made before stored entries finished hydrating', async () => {
    storage.load.mockResolvedValue({ a_1: { watermark: 500, tasks: { t_old: 600 } }, a_2: { tasks: { t_2: 700 } } });
    const pending = hydrateResultsSeen();
    useResultsStore.getState().dismiss('a_1', 't_new', 900);
    await pending;
    expect(useResultsStore.getState().seen).toEqual({
      a_1: { watermark: 500, tasks: { t_new: 900, t_old: 600 } },
      a_2: { tasks: { t_2: 700 } },
    });
  });
});
