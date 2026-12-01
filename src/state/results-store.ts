// [PROTOCOL]: 客户端本地的「任务结果卡片已读水位」，每个 Assistant 一个时间戳，经 results-seen-storage 落在 App 私有文件 / localStorage，跨重启保留。
// Position: 只决定 Assistant 聊天窗口里哪些已结束任务的结果卡片不再显示；只存 Assistant id 与时间戳，不含任务内容、凭据，不动 Mac 状态。
import { create } from 'zustand';

import type { AssistantResultsSeen, ResultsSeen } from '@/lib/results-seen';
import { loadResultsSeen, saveResultsSeen } from '@/lib/results-seen-storage';

interface ResultsState {
  /** Assistant id → dismissed task ids (plus any legacy watermark migrated from older storage). */
  seen: ResultsSeen;
  dismiss: (assistantId: string, taskId: string, at: number) => void;
}

function mergeEntry(a: AssistantResultsSeen | undefined, b: AssistantResultsSeen | undefined): AssistantResultsSeen {
  const watermark = Math.max(a?.watermark ?? 0, b?.watermark ?? 0);
  const tasks: Record<string, number> = { ...(a?.tasks ?? {}) };
  for (const [taskId, at] of Object.entries(b?.tasks ?? {})) {
    tasks[taskId] = Math.max(tasks[taskId] ?? 0, at);
  }
  return {
    ...(watermark > 0 ? { watermark } : {}),
    ...(Object.keys(tasks).length > 0 ? { tasks } : {}),
  };
}

export const useResultsStore = create<ResultsState>((set, get) => ({
  seen: {},
  dismiss: (assistantId, taskId, at) => {
    set((state) => {
      const prev = state.seen[assistantId];
      const next = mergeEntry(prev, { tasks: { [taskId]: at } });
      return { seen: { ...state.seen, [assistantId]: next } };
    });
    void saveResultsSeen(get().seen);
  },
}));

/** Read the stored dismissals into the store (once, at app start); a dismissal made before the read finishes is kept (newest wins). */
export async function hydrateResultsSeen(): Promise<void> {
  const stored = await loadResultsSeen();
  useResultsStore.setState((state) => {
    const seen: ResultsSeen = { ...state.seen };
    for (const [id, entry] of Object.entries(stored)) seen[id] = mergeEntry(seen[id], entry);
    return { seen };
  });
}
