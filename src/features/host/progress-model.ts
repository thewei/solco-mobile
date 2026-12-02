// [INPUT]: the core's fact ledger (Host Personal Agent Activity).
// [OUTPUT]: factLabel/factTone — the phone's words for what the Mac's core derived.
// [POS]: Pure presentation helpers for Activity facts (`app/assistants/activity/[id].tsx`).
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import type { Fact } from '@/contracts/host-v3';

export type Tone = 'ok' | 'warn' | 'bad' | 'work' | 'muted';

const FACT_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  planned: 'Planned',
  replanned: 'Re-planned',
  delegated: 'Delegated',
  verifying: 'Verifying',
  verified: 'Verified',
  blocked: 'Blocked',
  ready: 'Needs you',
  done: 'Done',
  stale: 'No progress',
  held: 'Held',
  task_added: 'Task filed',
  run_finished: 'Run settled',
  pulse: 'Progress',
  routine: 'Routine',
  routine_done: 'Routine ran',
  routine_failed: 'Routine failed',
};
const FACT_TONE: Record<string, Tone> = {
  verified: 'ok',
  done: 'ok',
  blocked: 'bad',
  held: 'bad',
  stale: 'warn',
  ready: 'warn',
  verifying: 'work',
  delegated: 'work',
  task_added: 'work',
  run_finished: 'work',
  pulse: 'work',
  routine_done: 'ok',
  routine_failed: 'bad',
};

export const factLabel = (f: Pick<Fact, 'kind'>): string => FACT_LABEL[f.kind] ?? f.kind;
export const factTone = (f: Pick<Fact, 'kind'>): Tone => FACT_TONE[f.kind] ?? 'muted';
