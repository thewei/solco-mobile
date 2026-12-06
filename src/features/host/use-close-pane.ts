// [INPUT]: the paired HostClientV3 (`closePane`, `capabilities.paneClose`) and the shared tree/sessions caches.
// [OUTPUT]: useClosePane — `{ served, close(instance, paneId, onClosed?) }`: ask, then close one agent's pane on the Mac.
// [POS]: The one Close-agent path of the phone: the Chat page's ⋮ menu and the Chats row sheet share it, so both ask the same question,
//        refresh the same lists (the tree loses the pane, Sessions gains the ended conversation) and word a refusal the same way.
//        The Mac ends the agent process with the pane; the conversation stays in Sessions, so the only thing lost is the running process.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useHostInstance } from '@/features/host/queries-v3';
import { confirmAction, showNotice } from '@/lib/confirm-action';
import { useHostV3 } from '@/lib/host-v3-provider';

export function useClosePane() {
  const { client } = useHostV3();
  const { bootstrap } = useHostInstance();
  const queryClient = useQueryClient();
  const served = bootstrap.data?.capabilities.paneClose === true;

  const close = useCallback(
    (instance: string, paneId: string, onClosed?: () => void) => {
      if (!client) return;
      confirmAction({
        title: 'Close this agent?',
        message: 'The agent stops and its pane closes on your computer. The conversation stays in Sessions.',
        confirmLabel: 'Close',
        destructive: true,
        onConfirm: () => {
          void client
            .closePane(instance, paneId)
            .then(() => {
              void queryClient.invalidateQueries({ queryKey: ['v3', 'tree', instance] });
              void queryClient.invalidateQueries({ queryKey: ['v3', 'sessions'] });
              onClosed?.();
            })
            .catch((error: unknown) => showNotice('Couldn’t close the agent', error instanceof Error ? error.message : 'Try again.'));
        },
      });
    },
    [client, queryClient],
  );

  return { served, close };
}
