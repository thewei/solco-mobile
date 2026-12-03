// [INPUT]: a thread's asks in order (oldest first) and the ask a notification named, if any.
// [OUTPUT]: `askToShow` — the id of the ask a freshly opened thread should be scrolled to, or null.
// [POS]: Pure rule behind the Feedback thread screen's opening position: the thing that needs the user, not the task at the top.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

interface AskLike {
  id: string;
  state: string;
}

/**
 * The named ask when it is in the thread; otherwise the newest ask still waiting for an answer; otherwise the newest ask.
 * Several pending asks resolve to the last one: it is the agent's current question, the earlier ones are what it moved past.
 */
export function askToShow(asks: readonly AskLike[], named?: string): string | null {
  if (asks.length === 0) return null;
  if (named && asks.some((a) => a.id === named)) return named;
  for (let i = asks.length - 1; i >= 0; i -= 1) {
    if (asks[i]!.state === 'pending') return asks[i]!.id;
  }
  return asks[asks.length - 1]!.id;
}
