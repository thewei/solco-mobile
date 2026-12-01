// [INPUT]: pending hand-off flag, adopted/active pane id, and offline assistant id.
// [OUTPUT]: the operational routing mode (`pending` | `offline` | `pane`) for chat screen actions.
// [POS]: pure routing helper for `app/chat/[paneId].tsx` so an adopted pane always routes to live pane operations.

export type ChatOpMode = 'pending' | 'offline' | 'pane';

/**
 * Resolves which backend path `ChatScreen` operations should target.
 * Once a real `pane` has been adopted, live pane operations always take precedence
 * over `pending` or `offlineId` startup paths.
 */
export function chatOpMode(input: { pending: boolean; pane: string | null; offlineId: string }): ChatOpMode {
  if (input.pane) return 'pane';
  if (input.pending) return 'pending';
  if (input.offlineId) return 'offline';
  return 'pane';
}
