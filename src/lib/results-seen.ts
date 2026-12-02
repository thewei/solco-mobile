// [INPUT]: the raw text a storage twin read back (anything, including nothing or garbage).
// [OUTPUT]: `ResultsSeen` (Assistant id → dismissed task ids), `parseResultsSeen`, `serializeResultsSeen`.
// [POS]: pure codec between `state/results-store` and `local-stores` (native file / web localStorage). A harmless UI dismissal map — opaque ids and epoch milliseconds, never a task title, a credential or anything sent to the Host.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
// Invariants: unreadable input is "nothing seen" (never throws); at most MAX_ASSISTANTS entries are kept, newest first.
import { z } from 'zod';

export interface AssistantResultsSeen {
  /** Per-task dismissals: taskId -> result timestamp (`at`) at dismissal. */
  tasks?: Record<string, number>;
}

export type ResultsSeen = Record<string, AssistantResultsSeen>;

const MAX_ASSISTANTS = 32;
const MAX_TASKS_PER_ASSISTANT = 64;

const timestampSchema = z.number().int().nonnegative();
const entrySchema = z
  .object({
    tasks: z.record(z.string().min(1).max(128), timestampSchema).optional(),
  })
  .strict();
const seenSchema = z.record(z.string().min(1).max(64), entrySchema);

function newestOf(entry: AssistantResultsSeen): number {
  let max = 0;
  if (entry.tasks) {
    for (const at of Object.values(entry.tasks)) if (at > max) max = at;
  }
  return max;
}

export function parseResultsSeen(raw: string | null | undefined): ResultsSeen {
  if (!raw) return {};
  try {
    const parsed = seenSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function serializeResultsSeen(seen: ResultsSeen): string {
  const newest = Object.entries(seen)
    .sort(([, a], [, b]) => newestOf(b) - newestOf(a))
    .slice(0, MAX_ASSISTANTS)
    .map(([id, entry]): [string, AssistantResultsSeen] => {
      const next: AssistantResultsSeen = {};
      if (entry.tasks) {
        const tasks = Object.entries(entry.tasks)
          .sort(([, a], [, b]) => b - a)
          .slice(0, MAX_TASKS_PER_ASSISTANT);
        if (tasks.length > 0) next.tasks = Object.fromEntries(tasks);
      }
      return [id, next];
    });
  return JSON.stringify(Object.fromEntries(newest));
}
